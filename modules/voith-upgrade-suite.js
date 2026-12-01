/* VOITH_CORE_ENGINE_V1_START */
(() => {
  "use strict";

  if (window.VoithCore && window.VoithCore.__ver === 2) return;

  const NativeMO = window.MutationObserver;
  const domListeners = new Set();
  let masterObs = null;
  let rafId = null;
  let coalesceTimer = null;

  const isVuNode = (n) => {
    if (!n || n.nodeType !== 1) return false;
    if (n.id && n.id.startsWith("vu-")) return true;
    return Boolean(n.closest && n.closest("[id^='vu-']"));
  };

  const flushDomListeners = () => {
    coalesceTimer = null;
    if (document.hidden) return;
    if (rafId) cancelAnimationFrame(rafId);
    rafId = requestAnimationFrame(() => {
      rafId = null;
      const fakeMut = [{ target: document.body, type: "childList" }];
      domListeners.forEach((cb) => {
        try { cb(fakeMut); } catch (_) {}
      });
    });
  };

  const ensureMasterObserver = () => {
    if (masterObs || !document.body) return;
    masterObs = new NativeMO((muts) => {
      let relevant = false;
      for (let i = 0; i < muts.length; i++) {
        const tgt = muts[i].target;
        if (tgt && isVuNode(tgt)) continue;
        relevant = true;
        break;
      }
      if (!relevant) return;
      if (!coalesceTimer) {
        coalesceTimer = setTimeout(flushDomListeners, 140);
      }
    });
    masterObs.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["class", "hidden"],
      characterData: true
    });
  };

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", ensureMasterObserver, { once: true });
  } else {
    ensureMasterObserver();
  }

  class VoithSharedObserver {
    constructor(cb) {
      this._cb = typeof cb === "function" ? cb : null;
      this._real = null;
    }
    observe(target, opts) {
      if (!this._cb) return;
      if (target === document.body || target === document.documentElement) {
        ensureMasterObserver();
        domListeners.add(this._cb);
      } else {
        this._real = new NativeMO(this._cb);
        this._real.observe(target, opts);
      }
    }
    disconnect() {
      if (this._cb) domListeners.delete(this._cb);
      if (this._real) { this._real.disconnect(); this._real = null; }
    }
    takeRecords() { return []; }
  }
  window.__VoithSharedObserver = VoithSharedObserver;

  /* -------------------- INDEXEDDB: CACHE SWR + FILA OFFLINE AUTOMATICA -------------------- */
  const IDB_NAME = "voith_metrologia_engine_v2";
  const STORE_SWR = "swr_cache";
  const STORE_QUEUE = "offline_queue";
  let dbPromise = null;

  const openEngineDb = () => {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((resolve) => {
      try {
        if (!window.indexedDB) { resolve(null); return; }
        const req = indexedDB.open(IDB_NAME, 1);
        req.onupgradeneeded = (ev) => {
          const db = ev.target.result;
          if (!db.objectStoreNames.contains(STORE_SWR)) db.createObjectStore(STORE_SWR, { keyPath: "url" });
          if (!db.objectStoreNames.contains(STORE_QUEUE)) db.createObjectStore(STORE_QUEUE, { keyPath: "id", autoIncrement: true });
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => resolve(null);
      } catch (_) { resolve(null); }
    });
    return dbPromise;
  };

  const idbGet = async (storeName, key) => {
    const db = await openEngineDb();
    if (!db) return null;
    return new Promise((resolve) => {
      try {
        const tx = db.transaction(storeName, "readonly");
        const req = tx.objectStore(storeName).get(key);
        req.onsuccess = () => resolve(req.result || null);
        req.onerror = () => resolve(null);
      } catch (_) { resolve(null); }
    });
  };

  const idbPut = async (storeName, value) => {
    const db = await openEngineDb();
    if (!db) return false;
    return new Promise((resolve) => {
      try {
        const tx = db.transaction(storeName, "readwrite");
        tx.objectStore(storeName).put(value);
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => resolve(false);
      } catch (_) { resolve(false); }
    });
  };

  const idbGetAll = async (storeName) => {
    const db = await openEngineDb();
    if (!db) return [];
    return new Promise((resolve) => {
      try {
        const tx = db.transaction(storeName, "readonly");
        const req = tx.objectStore(storeName).getAll();
        req.onsuccess = () => resolve(Array.isArray(req.result) ? req.result : []);
        req.onerror = () => resolve([]);
      } catch (_) { resolve([]); }
    });
  };

  const idbDelete = async (storeName, key) => {
    const db = await openEngineDb();
    if (!db) return false;
    return new Promise((resolve) => {
      try {
        const tx = db.transaction(storeName, "readwrite");
        tx.objectStore(storeName).delete(key);
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => resolve(false);
      } catch (_) { resolve(false); }
    });
  };

  const headersToPlain = (hdrs) => {
    const out = {};
    if (!hdrs) return out;
    try {
      if (typeof hdrs.forEach === "function") hdrs.forEach((v, k) => { out[k] = v; });
      else if (Array.isArray(hdrs)) hdrs.forEach(([k, v]) => { out[k] = v; });
      else Object.assign(out, hdrs);
    } catch (_) {}
    return out;
  };

  const cache = { fleet: [], custody: [], lab: [], lastSync: 0, swrHits: 0 };
  const hostOwnedAllInstruments = typeof window.allInstruments !== "undefined";
  const bootTime = Date.now();
  let lastWriteTs = 0;
  let inFlightWrites = 0;
  let pendingQueueCount = 0;
  let flushingQueue = false;
  let pillHideTimer = null;

  if (!document.getElementById("vu-core-spin-css")) {
    const s = document.createElement("style");
    s.id = "vu-core-spin-css";
    s.textContent = "@keyframes vuCoreSpin { to { transform: rotate(360deg); } }";
    (document.head || document.documentElement).appendChild(s);
  }

  const updateCloudPill = (justFinished = false) => {
    let pill = document.getElementById("vu-cloud-sync-pill");
    const hasBatch = Boolean(document.querySelector("#vu-img-progress, #vu-bulk-progress, #vu-ret-progress, #vu-san-progress"));

    if (pendingQueueCount > 0) {
      clearTimeout(pillHideTimer);
      if (!pill) {
        pill = document.createElement("button");
        pill.type = "button";
        pill.id = "vu-cloud-sync-pill";
        document.body.appendChild(pill);
      }
      const isOff = !navigator.onLine;
      pill.style.cssText =
        `position:fixed;top:12px;right:14px;z-index:2147483250;padding:7px 13px;border-radius:999px;` +
        `background:${isOff ? "#78350f" : "#92400e"};color:#fef3c7;border:1px solid #fbbf24;` +
        `font-size:11.5px;font-weight:800;font-family:system-ui,-apple-system,sans-serif;` +
        `display:inline-flex;align-items:center;gap:8px;box-shadow:0 10px 28px rgba(0,0,0,.38);cursor:pointer;`;
      pill.title = "Clique para tentar enviar a fila offline agora";
      pill.innerHTML =
        `<span style="width:9px;height:9px;border-radius:50%;background:${isOff ? "#f87171" : "#fbbf24"};display:inline-block;"></span>` +
        `<span>Pendente de envio (${pendingQueueCount})${isOff ? " \u2022 Offline" : " \u2022 Enviar"}</span>`;
      pill.onclick = () => flushOfflineQueue(true);
      return;
    }

    if (inFlightWrites > 0) {
      clearTimeout(pillHideTimer);
      if (!pill) {
        pill = document.createElement("div");
        pill.id = "vu-cloud-sync-pill";
        document.body.appendChild(pill);
      }
      pill.onclick = null;
      pill.style.cssText = "position:fixed;top:12px;right:14px;z-index:2147483250;padding:7px 12px;border-radius:999px;background:#0b1f44;color:#e0f2fe;border:1px solid #38bdf8;font-size:11.5px;font-weight:800;font-family:system-ui,-apple-system,sans-serif;display:inline-flex;align-items:center;gap:8px;box-shadow:0 10px 28px rgba(0,0,0,.35);pointer-events:none;";
      pill.innerHTML = `<span style="width:11px;height:11px;border-radius:50%;border:2px solid rgba(125,211,252,.3);border-top-color:#38bdf8;display:inline-block;animation:vuCoreSpin .75s linear infinite;"></span><span>Salvando na nuvem (${inFlightWrites})...</span>`;
    } else if (justFinished && pill && !hasBatch) {
      pill.onclick = null;
      pill.style.background = "#064e3b";
      pill.style.borderColor = "#34d399";
      pill.style.color = "#d1fae5";
      pill.innerHTML = `<span>\u2713 Salvo na nuvem</span>`;
      clearTimeout(pillHideTimer);
      pillHideTimer = setTimeout(() => { if (pill && pill.isConnected) pill.remove(); }, 1800);
    } else if (pill && !justFinished) {
      pill.remove();
    }
  };

  const ingestCloudJson = (reqUrl, data) => {
    try {
      const arr = Array.isArray(data) ? data : (data && (data.instruments || data.items || data.data));
      if (!Array.isArray(arr) || !arr.length || typeof arr[0] !== "object") return;
      if (/cautela|custody|emprest/i.test(reqUrl)) {
        cache.custody = arr;
      } else if (/lab|calib|extern|envio/i.test(reqUrl)) {
        cache.lab = arr;
      } else if (!/audit|log|perdido|lost/i.test(reqUrl) && arr.length >= 5) {
        const first = arr[0];
        if (first && (first.code || first.codigo || first.cod || first.tag || first.patrimonio || first.id)) {
          cache.fleet = arr;
          cache.lastSync = Date.now();
          if (!hostOwnedAllInstruments) window.allInstruments = arr;
        }
      }
    } catch (_) {}
  };

  const nativeFetch = typeof window.fetch === "function" ? window.fetch.bind(window) : null;

  const enqueueOfflineWrite = async (url, method, headers, body) => {
    const bodyStr = typeof body === "string" ? body : (body ? String(body) : "");
    await idbPut(STORE_QUEUE, {
      url,
      method,
      headers: headersToPlain(headers),
      body: bodyStr,
      ts: Date.now()
    });
    const all = await idbGetAll(STORE_QUEUE);
    pendingQueueCount = all.length;
    updateCloudPill(false);
  };

  const flushOfflineQueue = async (manual = false) => {
    if (flushingQueue || !nativeFetch) return;
    if (!navigator.onLine) {
      if (manual && window.VoithUpgrade && window.VoithUpgrade.showToast) {
        window.VoithUpgrade.showToast("Sem conex\u00e3o no momento. A fila ser\u00e1 enviada assim que o sinal voltar.", "warn");
      }
      return;
    }
    const items = await idbGetAll(STORE_QUEUE);
    pendingQueueCount = items.length;
    if (!items.length) { updateCloudPill(false); return; }

    flushingQueue = true;
    let sent = 0;
    try {
      items.sort((a, b) => (a.id || 0) - (b.id || 0));
      for (let i = 0; i < items.length; i++) {
        const job = items[i];
        try {
          const opts = { method: job.method, headers: job.headers };
          if (job.body && !["GET", "HEAD"].includes(job.method)) opts.body = job.body;
          const res = await nativeFetch(job.url, opts);
          if (res && (res.ok || (res.status >= 400 && res.status < 500))) {
            await idbDelete(STORE_QUEUE, job.id);
            sent++;
          } else {
            break;
          }
        } catch (_) {
          break;
        }
      }
    } finally {
      flushingQueue = false;
      const rem = await idbGetAll(STORE_QUEUE);
      pendingQueueCount = rem.length;
      updateCloudPill(sent > 0 && pendingQueueCount === 0);
      if (sent > 0 && window.VoithUpgrade && window.VoithUpgrade.showToast) {
        window.VoithUpgrade.showToast(`\u2713 Fila offline sincronizada: ${sent} altera\u00e7\u00e3o(\u00f5es) enviada(s) para a nuvem!`, "success");
      }
    }
  };

  const refreshQueueCount = async () => {
    const all = await idbGetAll(STORE_QUEUE);
    pendingQueueCount = all.length;
    if (pendingQueueCount > 0) {
      updateCloudPill(false);
      if (navigator.onLine) flushOfflineQueue(false);
    }
  };

  window.addEventListener("online", () => { flushOfflineQueue(false); });
  window.addEventListener("offline", () => { updateCloudPill(false); });
  setInterval(() => { if (navigator.onLine && pendingQueueCount > 0) flushOfflineQueue(false); }, 25000);
  setTimeout(refreshQueueCount, 900);

  // Evita wrappers empilhados dos modulos legados
  window.__vuSmartFetchWrapped = true;
  window.__vuFamilyFetchWrapped = true;
  window.__vuAutoFetchWrapped = true;
  window.__vuImgFleetFetchHookedV41 = true;
  window.__vuProOpsFetchHooked = true;

  if (nativeFetch) {
    window.fetch = async function (...args) {
      const reqUrl = typeof args[0] === "string" ? args[0] : (args[0] && args[0].url) || "";
      const initObj = args[1] || {};
      const method = String(initObj.method || (args[0] && args[0].method) || "GET").toUpperCase();
      const isCloudUrl = reqUrl.includes("/rest/v1/") || reqUrl.includes("script.google.com");
      const isWrite = isCloudUrl && ["POST", "PUT", "PATCH", "DELETE"].includes(method);
      const isCacheableGet = isCloudUrl && method === "GET" && !/audit|log/i.test(reqUrl);

      /* 1. ESCRITAS COM FILA OFFLINE AUTOMATICA */
      if (isWrite) {
        lastWriteTs = Date.now();
        if (!navigator.onLine) {
          await enqueueOfflineWrite(reqUrl, method, initObj.headers || (args[0] && args[0].headers), initObj.body);
          return new Response(JSON.stringify([{ offlineQueued: true }]), {
            status: 200,
            headers: { "content-type": "application/json" }
          });
        }

        inFlightWrites++;
        updateCloudPill(false);
        try {
          const res = await nativeFetch(...args);
          inFlightWrites = Math.max(0, inFlightWrites - 1);
          updateCloudPill(inFlightWrites === 0);
          return res;
        } catch (err) {
          inFlightWrites = Math.max(0, inFlightWrites - 1);
          await enqueueOfflineWrite(reqUrl, method, initObj.headers || (args[0] && args[0].headers), initObj.body);
          return new Response(JSON.stringify([{ offlineQueued: true }]), {
            status: 200,
            headers: { "content-type": "application/json" }
          });
        }
      }

      /* 2. LEITURAS COM STALE-WHILE-REVALIDATE EM INDEXEDDB */
      if (isCacheableGet) {
        const isBootWindow = (Date.now() - bootTime) < 12000;
        const canUseSwr = (!navigator.onLine) || (isBootWindow && (Date.now() - lastWriteTs) > 4000);

        if (canUseSwr) {
          const cached = await idbGet(STORE_SWR, reqUrl);
          if (cached && cached.body) {
            cache.swrHits++;
            try { ingestCloudJson(reqUrl, JSON.parse(cached.body)); } catch (_) {}

            // Revalida silenciosamente em segundo plano se houver sinal
            if (navigator.onLine) {
              nativeFetch(...args).then(async (freshRes) => {
                if (!freshRes || !freshRes.ok) return;
                const freshTxt = await freshRes.clone().text();
                if (!freshTxt) return;
                const keepHdrs = [];
                freshRes.headers.forEach((v, k) => {
                  if (/^(content-type|content-range)$/i.test(k)) keepHdrs.push([k, v]);
                });
                await idbPut(STORE_SWR, { url: reqUrl, body: freshTxt, status: freshRes.status, headers: keepHdrs, ts: Date.now() });
                try { ingestCloudJson(reqUrl, JSON.parse(freshTxt)); } catch (_) {}
              }).catch(() => {});
            }

            return new Response(cached.body, {
              status: cached.status || 200,
              headers: cached.headers || [["content-type", "application/json"]]
            });
          }
        }

        // Busca na rede e grava no IndexedDB (com fallback automatico para o cache se cair o sinal)
        try {
          const res = await nativeFetch(...args);
          if (res && res.ok) {
            const ct = String((res.headers && res.headers.get("content-type")) || "");
            if (ct.includes("json")) {
              res.clone().text().then(async (txt) => {
                if (!txt) return;
                const keepHdrs = [];
                res.headers.forEach((v, k) => {
                  if (/^(content-type|content-range)$/i.test(k)) keepHdrs.push([k, v]);
                });
                await idbPut(STORE_SWR, { url: reqUrl, body: txt, status: res.status, headers: keepHdrs, ts: Date.now() });
                try { ingestCloudJson(reqUrl, JSON.parse(txt)); } catch (_) {}
              }).catch(() => {});
            }
          }
          return res;
        } catch (netErr) {
          const fallback = await idbGet(STORE_SWR, reqUrl);
          if (fallback && fallback.body) {
            return new Response(fallback.body, {
              status: fallback.status || 200,
              headers: fallback.headers || [["content-type", "application/json"]]
            });
          }
          throw netErr;
        }
      }

      return nativeFetch(...args);
    };
  }

  window.addEventListener("beforeunload", (ev) => {
    const hasBatchRunning = Boolean(document.querySelector("#vu-img-progress, #vu-bulk-progress, #vu-ret-progress, #vu-san-progress"));
    if (inFlightWrites > 0 || hasBatchRunning) {
      ev.preventDefault();
      ev.returnValue = "H\u00e1 altera\u00e7\u00f5es sendo salvas na nuvem. Aguarde a confirma\u00e7\u00e3o antes de sair.";
      return ev.returnValue;
    }
  });

  window.VoithCore = {
    __ready: true,
    __ver: 2,
    cache,
    getPendingWrites: () => inFlightWrites,
    getOfflineQueueCount: () => pendingQueueCount,
    flushOfflineQueue,
    onDomChange: (cb) => { ensureMasterObserver(); if (typeof cb === "function") domListeners.add(cb); },
    offDomChange: (cb) => { domListeners.delete(cb); },
    triggerDomSync: () => flushDomListeners()
  };
})();
/* VOITH_CORE_ENGINE_V1_END */

(() => {
  "use strict";

  const APK_FALLBACK = "https://github.com/carvpab/voith-metrologia-app/releases/latest/download/voith-metrologia.apk";
  const EXE_FALLBACK = "https://github.com/carvpab/voith-metrologia-app/releases/latest/download/voith-metrologia-setup.exe";
  const PROFILES_KEY = "voith_detailed_user_profiles_v1";
  const AUDIT_KEY = "voith_admin_audit_log_v1";

  const SECTORS = [
    "Metrologia / Turbo",
    "Qualidade",
    "Ferrovi\u00e1ria",
    "Automotive/Engates",
    "Assist\u00eancia T\u00e9cnica Automotive",
    "Industrial",
    "Assist\u00eancia T\u00e9cnica Industrial",
    "Ferrovi\u00e1ria Redutor",
    "Vorecon"
  ];

  const PERMISSION_GROUPS = [
    {
      group: "Invent\u00e1rio & Instrumentos",
      items: [
        { id: "inv_view", label: "Visualizar lista de instrumentos (441)" },
        { id: "inv_create", label: "Cadastrar novos instrumentos" },
        { id: "inv_edit", label: "Editar dados, faixa e setor do instrumento" },
        { id: "inv_delete", label: "Excluir instrumentos do cadastro" },
        { id: "inv_lost", label: "Marcar equipamento como Perdido / Baixado" },
        { id: "inv_restore", label: "Restaurar equipamentos perdidos/baixados" }
      ]
    },
    {
      group: "Calibra\u00e7\u00f5es, Cautela & Laborat\u00f3rio",
      items: [
        { id: "cal_register", label: "Registrar calibra\u00e7\u00e3o e n\u00famero de certificado" },
        { id: "cal_batch_send", label: "Criar e enviar Lote / Romaneio Externo" },
        { id: "cal_batch_return", label: "Registrar retorno de laborat\u00f3rio externo" },
        { id: "cautela_assign", label: "Realizar cautela / entrega a colaborador" },
        { id: "cautela_return", label: "Registrar devolu\u00e7\u00e3o de cautela" }
      ]
    },
    {
      group: "Relat\u00f3rios, Nuvem, OTA & Administra\u00e7\u00e3o",
      items: [
        { id: "rep_pdf_iso", label: "Gerar relat\u00f3rios PDF / Auditoria ISO / Arm\u00e1rio" },
        { id: "rep_backup", label: "Exportar e restaurar backup completo" },
        { id: "cloud_sync", label: "Sincronizar dados com nuvem / Supabase" },
        { id: "ota_manage", label: "Ver e disparar atualiza\u00e7\u00f5es OTA / App" },
        { id: "adm_users", label: "Criar e gerenciar logins de usu\u00e1rios" },
        { id: "adm_hierarchy", label: "Configurar matr\u00edculas, setores e permiss\u00f5es" }
      ]
    }
  ];

  const ALL_PERM_IDS = PERMISSION_GROUPS.flatMap(g => g.items.map(i => i.id));
  const PRESET_PERMS = {
    ADMIN: ALL_PERM_IDS,
    GESTOR: ["inv_view","inv_create","inv_edit","inv_lost","inv_restore","cal_register","cal_batch_send","cal_batch_return","cautela_assign","cautela_return","rep_pdf_iso","rep_backup","cloud_sync","ota_manage"],
    METROLOGISTA: ["inv_view","inv_create","inv_edit","cal_register","cal_batch_send","cal_batch_return","cautela_assign","cautela_return","rep_pdf_iso","cloud_sync"],
    OPERADOR: ["inv_view","cautela_assign","cautela_return","rep_pdf_iso"]
  };

  const norm = (s) => String(s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  const isVisible = (el) => {
    if (!el || !el.isConnected) return false;
    const cs = window.getComputedStyle(el);
    if (cs.display === "none" || cs.visibility === "hidden" || cs.opacity === "0") return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  };

  const setControlValue = (el, val) => {
    if (!el) return;
    const str = String(val == null ? "" : val);
    if (el.tagName === "SELECT") {
      const target = norm(str);
      const opts = Array.from(el.options || []);
      const hit =
        opts.find((o) => norm(o.value) === target || norm(o.textContent) === target) ||
        opts.find((o) => norm(o.textContent).includes(target) || target.includes(norm(o.textContent)));
      if (hit) { el.value = hit.value; } else if (str.trim()) { const o = document.createElement("option"); o.value = str; o.textContent = str; el.appendChild(o); el.value = str; }
    } else {
      const proto = el.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      const desc = Object.getOwnPropertyDescriptor(proto, "value");
      if (desc && desc.set) desc.set.call(el, str);
      else el.value = str;
    }
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
  };

  const loadProfiles = () => {
    try { return JSON.parse(localStorage.getItem(PROFILES_KEY) || "{}"); } catch (_) { return {}; }
  };
  const saveProfiles = (obj) => {
    try { localStorage.setItem(PROFILES_KEY, JSON.stringify(obj)); } catch (_) {}
  };
  const pushAudit = (action, detail) => {
    try {
      const logs = JSON.parse(localStorage.getItem(AUDIT_KEY) || "[]");
      logs.unshift({ at: new Date().toLocaleString("pt-BR"), action, detail });
      localStorage.setItem(AUDIT_KEY, JSON.stringify(logs.slice(0, 80)));
    } catch (_) {}
  };
  const loadAudit = () => {
    try { return JSON.parse(localStorage.getItem(AUDIT_KEY) || "[]"); } catch (_) { return []; }
  };

  /* -------------------- LEITURA DA FROTA DE INSTRUMENTOS -------------------- */
  let cachedInstruments = [];
  let lastInstrumentScan = 0;

  const extractInstrumentItem = (obj) => {
    if (!obj || typeof obj !== "object") return null;
    const code = String(
      obj.code || obj.codigo || obj.cod || obj.tag || obj.patrimonio || obj.instrument_code || ""
    ).trim();
    if (!code || code.length < 3 || code.length > 35 || /^\d{2}:\d{2}/.test(code)) return null;
    const name = String(
      obj.name || obj.instrumento || obj.descricao || obj.description || obj.desc || obj.nome || obj.equipamento || obj.tipo || ""
    ).trim();
    const sector = String(obj.sector || obj.setor || obj.area || "").trim();
    const local = String(obj.local || obj.armario || obj.location || obj.localizacao || obj.posse || "").trim();
    const status = String(obj.status || obj.situacao || "").trim();
    return { code, name, sector, local, status };
  };

  const collectFromArray = (arr, map) => {
    if (!Array.isArray(arr) || arr.length < 2) return;
    for (let i = 0; i < arr.length; i++) {
      const item = extractInstrumentItem(arr[i]);
      if (item && !map.has(item.code.toUpperCase())) {
        map.set(item.code.toUpperCase(), item);
      }
    }
  };

  const readLiveInstruments = (force = false) => {
    const now = Date.now();
    if (!force && cachedInstruments.length >= 10 && now - lastInstrumentScan < 4000) {
      return cachedInstruments;
    }

    const map = new Map();

    // 1. Globais conhecidas
    const directCandidates = [
      window.instruments,
      window.ITEMS,
      window.allInstruments,
      window.DATA,
      window.db && window.db.instruments,
      window.state && window.state.instruments,
      window.state && window.state.items,
      window.appState && window.appState.instruments
    ];
    directCandidates.forEach((c) => collectFromArray(c, map));

    // 2. Varredura leve de arrays no localStorage
    try {
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i) || "";
        if (k === PROFILES_KEY || k === AUDIT_KEY) continue;
        const raw = localStorage.getItem(k);
        if (!raw || raw.length < 40 || (raw[0] !== "[" && raw[0] !== "{")) continue;
        try {
          const parsed = JSON.parse(raw);
          if (Array.isArray(parsed)) {
            collectFromArray(parsed, map);
          } else if (parsed && typeof parsed === "object") {
            ["instruments", "items", "data", "list", "rows", "frota", "equipamentos"].forEach((sub) => {
              if (Array.isArray(parsed[sub])) collectFromArray(parsed[sub], map);
            });
          }
        } catch (_) {}
      }
    } catch (_) {}

    // 3. Fallback: varredura de globals proprias do window (caso o nome da variavel seja outro)
    if (map.size < 10) {
      try {
        const keys = Object.keys(window);
        for (let i = 0; i < keys.length; i++) {
          const k = keys[i];
          if (/^(webkit|moz|on|CSS|HTML|SVG|DOM|Intl|WebGL|Audio|Media|Performance|Navigator)/i.test(k)) continue;
          let v;
          try { v = window[k]; } catch (_) { continue; }
          if (Array.isArray(v) && v.length >= 10 && v[0] && typeof v[0] === "object") {
            collectFromArray(v, map);
          }
        }
      } catch (_) {}
    }

    // 4. Complemento com linhas visiveis da tabela do Inventario
    document.querySelectorAll("table tbody tr").forEach((tr) => {
      const tds = Array.from(tr.querySelectorAll("td"));
      if (tds.length < 3) return;
      const codeCell = tds.map((td) => String(td.textContent || "").trim()).find((txt) => /\b[A-Z]{1,4}\d{4,}\b/.test(txt));
      if (!codeCell) return;
      const m = codeCell.match(/\b([A-Z]{1,4}\d{4,}[A-Z0-9-]*)\b/);
      if (!m) return;
      const code = m[1];
      if (!map.has(code.toUpperCase())) {
        const nameTxt = String((tds[2] && tds[2].textContent) || "").replace(/\s+/g, " ").trim();
        const sectorTxt = String((tds[3] && tds[3].textContent) || "").replace(/\s+/g, " ").trim();
        const localTxt = String((tds[4] && tds[4].textContent) || "").replace(/\s+/g, " ").trim();
        map.set(code.toUpperCase(), { code, name: nameTxt, sector: sectorTxt, local: localTxt, status: "" });
      }
    });

    if (map.size > 0) {
      cachedInstruments = Array.from(map.values());
      lastInstrumentScan = now;
    }
    return cachedInstruments;
  };

  const searchInstruments = (query, limit = 15) => {
    const q = norm(query);
    const list = readLiveInstruments();
    if (!q) return list.slice(0, limit);

    const scored = [];
    for (let i = 0; i < list.length; i++) {
      const it = list[i];
      const c = norm(it.code);
      const n = norm(it.name);
      const s = norm(it.sector);
      const l = norm(it.local);
      let score = 0;
      if (c === q) score = 100;
      else if (c.endsWith(q)) score = 92;
      else if (c.startsWith(q)) score = 88;
      else if (c.includes(q)) score = 80;
      else if (n.includes(q)) score = 55;
      else if (l.includes(q) || s.includes(q)) score = 35;
      if (score > 0) scored.push({ item: it, score });
    }
    scored.sort((a, b) => b.score - a.score || a.item.code.localeCompare(b.item.code));
    return scored.slice(0, limit).map((x) => x.item);
  };

  /* -------------------- BUSCA PARCIAL EM "BUSCAR INSTRUMENTO POR CODIGO" -------------------- */
  let bypassPartialIntercept = false;
  let activeSuggestBox = null;
  let activeSuggestInput = null;

  const closeSuggestBox = () => {
    if (activeSuggestBox) activeSuggestBox.style.display = "none";
    activeSuggestInput = null;
  };

  const ensureSuggestBox = () => {
    if (activeSuggestBox && activeSuggestBox.isConnected) return activeSuggestBox;
    const box = document.createElement("div");
    box.id = "vu-code-suggest";
    box.style.cssText = "position:fixed;display:none;z-index:10920;background:#ffffff;border:1px solid #93c5fd;border-radius:10px;box-shadow:0 16px 36px rgba(15,23,42,.22);max-height:260px;overflow-y:auto;font-family:system-ui,-apple-system,sans-serif;";
    document.body.appendChild(box);
    activeSuggestBox = box;
    return box;
  };

  const positionSuggestBox = (inputEl) => {
    if (!activeSuggestBox || !inputEl || !isVisible(inputEl)) return;
    const r = inputEl.getBoundingClientRect();
    activeSuggestBox.style.left = Math.max(8, r.left) + "px";
    activeSuggestBox.style.top = (r.bottom + 4) + "px";
    activeSuggestBox.style.width = Math.max(260, r.width) + "px";
  };

  const findLocateButtonForInput = (inputEl) => {
    let cur = inputEl.parentElement;
    for (let i = 0; i < 3 && cur; i++) {
      const btn = Array.from(cur.querySelectorAll("button")).find((b) => norm(b.textContent) === "localizar");
      if (btn) return btn;
      cur = cur.parentElement;
    }
    return null;
  };

  const enhancePartialCodeSearch = () => {
    const locateBtns = Array.from(document.querySelectorAll("button")).filter((b) => {
      if (!isVisible(b) || b.closest("#vu-bulk-modal") || b.closest("#vu-adm-inner")) return false;
      return norm(b.textContent) === "localizar";
    });

    locateBtns.forEach((locBtn) => {
      const wrap = locBtn.parentElement;
      if (!wrap) return;
      const inputEl =
        wrap.querySelector("input:not([type=hidden]):not([type=checkbox]):not([type=radio])") ||
        (wrap.parentElement && wrap.parentElement.querySelector("input:not([type=hidden]):not([type=checkbox]):not([type=radio])"));
      if (!inputEl || inputEl.dataset.vuPartialBound === "1") return;

      inputEl.dataset.vuPartialBound = "1";
      inputEl.setAttribute("autocomplete", "off");
      if (!inputEl.placeholder || /^AC\d+/i.test(inputEl.placeholder)) {
        inputEl.placeholder = "Ex: 9981, AC409981 ou nome do instrumento...";
      }

      const selectAndLocate = (code) => {
        setControlValue(inputEl, code);
        closeSuggestBox();
        bypassPartialIntercept = true;
        locBtn.click();
        setTimeout(() => { bypassPartialIntercept = false; }, 120);
      };

      const renderSuggestions = () => {
        const q = String(inputEl.value || "").trim();
        const box = ensureSuggestBox();
        if (q.length < 2) {
          closeSuggestBox();
          return;
        }
        const matches = searchInstruments(q, 10);
        if (!matches.length) {
          closeSuggestBox();
          return;
        }
        activeSuggestInput = inputEl;
        box.innerHTML = matches.map((it) => {
          const sub = [it.name, it.local, it.sector].filter(Boolean).join(" \u2022 ");
          return (
            `<button type="button" data-code="${it.code}" class="vu-sug-row" style="display:flex;flex-direction:column;align-items:flex-start;gap:2px;width:100%;padding:9px 12px;border:none;border-bottom:1px solid #f1f5f9;background:#ffffff;text-align:left;cursor:pointer;">` +
              `<span style="font-weight:800;font-size:13px;color:#004899;">${it.code}</span>` +
              (sub ? `<span style="font-size:11.5px;color:#475569;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:100%;">${sub}</span>` : "") +
            `</button>`
          );
        }).join("");

        box.querySelectorAll(".vu-sug-row").forEach((rowBtn) => {
          rowBtn.addEventListener("mouseenter", () => { rowBtn.style.background = "#eff6ff"; });
          rowBtn.addEventListener("mouseleave", () => { rowBtn.style.background = "#ffffff"; });
          rowBtn.addEventListener("mousedown", (ev) => {
            ev.preventDefault();
            selectAndLocate(rowBtn.getAttribute("data-code"));
          });
        });

        positionSuggestBox(inputEl);
        box.style.display = "block";
      };

      inputEl.addEventListener("input", renderSuggestions);
      inputEl.addEventListener("focus", renderSuggestions);

      inputEl.addEventListener("keydown", (ev) => {
        if (ev.key === "Escape") {
          closeSuggestBox();
          return;
        }
        if (ev.key === "Enter") {
          const q = String(inputEl.value || "").trim();
          if (!q) return;
          const matches = searchInstruments(q, 5);
          const exact = matches.find((m) => norm(m.code) === norm(q));
          if (!exact && matches.length > 0) {
            const top = matches[0];
            if (matches.length === 1 || norm(top.code).endsWith(norm(q))) {
              ev.preventDefault();
              ev.stopPropagation();
              selectAndLocate(top.code);
            }
          }
        }
      }, true);

      locBtn.addEventListener("click", (ev) => {
        if (bypassPartialIntercept) return;
        const q = String(inputEl.value || "").trim();
        if (!q) return;
        const matches = searchInstruments(q, 10);
        const exact = matches.find((m) => norm(m.code) === norm(q));
        if (exact) {
          closeSuggestBox();
          return;
        }
        if (matches.length > 0) {
          const endMatches = matches.filter((m) => norm(m.code).endsWith(norm(q)));
          if (matches.length === 1 || endMatches.length === 1) {
            const picked = endMatches.length === 1 ? endMatches[0] : matches[0];
            setControlValue(inputEl, picked.code);
            closeSuggestBox();
          } else {
            ev.preventDefault();
            ev.stopPropagation();
            renderSuggestions();
          }
        }
      }, true);
    });
  };

  document.addEventListener("mousedown", (ev) => {
    if (!activeSuggestBox || activeSuggestBox.style.display === "none") return;
    if (activeSuggestBox.contains(ev.target) || (activeSuggestInput && activeSuggestInput.contains(ev.target))) return;
    closeSuggestBox();
  });

  window.addEventListener("scroll", () => {
    if (activeSuggestInput && activeSuggestBox && activeSuggestBox.style.display === "block") {
      positionSuggestBox(activeSuggestInput);
    }
  }, true);

  /* -------------------- CAUTELA EM MASSA -------------------- */
  let bulkSelectedMap = new Map();
  let bulkRunning = false;

  const detectLoggedUserName = () => {
    const candidates = Array.from(document.querySelectorAll("aside, nav")).filter((el) => String(el.textContent || "").includes("Administrador") || String(el.textContent || "").includes("Sair"));
    for (const c of candidates) {
      const m = String(c.textContent || "").match(/([A-Z\u00c0-\u00dd][a-z\u00e0-\u00ff]+(?:\s+[A-Z\u00c0-\u00dd][a-z\u00e0-\u00ff]+)+)\s*(?:Administrador|Gestor|Metrologista|Operador)/);
      if (m) return m[1].trim();
    }
    return "";
  };

  const getCheckedInventoryItems = () => {
    const items = [];
    const seen = new Set();
    const live = readLiveInstruments();
    const byCode = new Map(live.map((x) => [x.code.toUpperCase(), x]));

    document.querySelectorAll("table tbody tr").forEach((tr) => {
      if (!isVisible(tr)) return;
      const cb = tr.querySelector("input[type=checkbox]:checked");
      if (!cb) return;
      const text = String(tr.textContent || "");
      const m = text.match(/\b([A-Z]{1,4}\d{4,}[A-Z0-9-]*)\b/);
      if (!m) return;
      const code = m[1].toUpperCase();
      if (seen.has(code)) return;
      seen.add(code);
      const known = byCode.get(code);
      if (known) {
        items.push(known);
      } else {
        const tds = Array.from(tr.querySelectorAll("td"));
        items.push({
          code: m[1],
          name: String((tds[2] && tds[2].textContent) || "").replace(/\s+/g, " ").trim(),
          sector: String((tds[3] && tds[3].textContent) || "").replace(/\s+/g, " ").trim(),
          local: String((tds[4] && tds[4].textContent) || "").replace(/\s+/g, " ").trim(),
          status: ""
        });
      }
    });
    return items;
  };

  const updateInventoryBulkBar = () => {
    const checked = getCheckedInventoryItems();
    let bar = document.getElementById("vu-inv-bulk-bar");
    if (!checked.length || bulkRunning) {
      if (bar) bar.style.display = "none";
      return;
    }
    if (!bar) {
      bar = document.createElement("div");
      bar.id = "vu-inv-bulk-bar";
      bar.style.cssText = "position:fixed;bottom:20px;left:50%;transform:translateX(-50%);z-index:9940;background:#0b1f44;color:#ffffff;padding:10px 14px;border-radius:12px;border:1px solid #38bdf8;box-shadow:0 14px 36px rgba(0,0,0,.35);display:flex;align-items:center;gap:10px;flex-wrap:wrap;font-family:system-ui,-apple-system,sans-serif;";
      document.body.appendChild(bar);
    }
    bar.innerHTML =
      `<span style="font-size:12.5px;font-weight:800;">${checked.length} instrumento(s) selecionado(s)</span>` +
      `<button type="button" id="vu-inv-go-bulk" style="padding:7px 14px;border-radius:8px;border:none;background:#facc15;color:#0f172a;font-weight:800;font-size:12px;cursor:pointer;">Levar para Cautela em Massa</button>` +
      `<button type="button" id="vu-inv-clear-bulk" style="padding:6px 10px;border-radius:8px;border:1px solid rgba(255,255,255,.35);background:transparent;color:#e2e8f0;font-weight:700;font-size:11.5px;cursor:pointer;">Limpar</button>`;
    bar.style.display = "flex";

    bar.querySelector("#vu-inv-go-bulk").onclick = () => openBulkCustodyModal(getCheckedInventoryItems());
    bar.querySelector("#vu-inv-clear-bulk").onclick = () => {
      document.querySelectorAll("table input[type=checkbox]:checked").forEach((cb) => cb.click());
      bar.style.display = "none";
    };
  };

  const injectBulkCustodyButton = () => {
    const quickBtn = Array.from(document.querySelectorAll("button")).find((b) => {
      if (!isVisible(b) || b.closest("#vu-bulk-modal")) return false;
      return norm(b.textContent).includes("nova cautela rapida");
    });
    if (!quickBtn || !quickBtn.parentElement) return;
    if (quickBtn.parentElement.querySelector("#vu-bulk-custody-btn")) return;

    const btn = document.createElement("button");
    btn.id = "vu-bulk-custody-btn";
    btn.type = "button";
    btn.textContent = "Cautela em Massa";
    btn.style.cssText = "padding:8px 14px;border-radius:10px;border:1px solid #004899;background:#004899;color:#ffffff;font-weight:800;font-size:12.5px;cursor:pointer;display:inline-flex;align-items:center;gap:6px;box-shadow:0 4px 12px rgba(0,72,153,.22);";
    btn.onclick = () => openBulkCustodyModal([]);
    quickBtn.insertAdjacentElement("afterend", btn);
  };

  const findOpenCustodyModal = () => {
    const locBtn = Array.from(document.querySelectorAll("button")).find((b) => {
      if (!isVisible(b) || b.closest("#vu-bulk-modal") || b.closest("#vu-adm-inner")) return false;
      return norm(b.textContent) === "localizar";
    });
    if (!locBtn) return null;

    let modal = locBtn.parentElement;
    for (let i = 0; i < 6 && modal && modal !== document.body; i++) {
      const hasSubmit = Array.from(modal.querySelectorAll("button")).some((b) => {
        const t = norm(b.textContent);
        return isVisible(b) && /(confirmar|registrar|salvar|emitir|gerar|gravar)/.test(t) && !/(localizar|cancelar|fechar)/.test(t);
      });
      if (hasSubmit) break;
      modal = modal.parentElement;
    }
    const codeInput =
      (locBtn.parentElement && locBtn.parentElement.querySelector("input:not([type=hidden]):not([type=checkbox])")) ||
      (modal && modal.querySelector("input:not([type=hidden]):not([type=checkbox])"));
    return modal && codeInput ? { modal, locBtn, codeInput } : null;
  };

  const getFieldHint = (el) => {
    const parts = [el.id, el.name, el.placeholder, el.getAttribute("aria-label")];
    if (el.id) {
      const lbl = document.querySelector(`label[for="${el.id}"]`);
      if (lbl) parts.push(lbl.textContent);
    }
    const closestLabel = el.closest("label");
    if (closestLabel) parts.push(closestLabel.textContent);
    if (el.parentElement) {
      const siblingLabel = el.parentElement.querySelector("label, span, p, div");
      if (siblingLabel && siblingLabel !== el && String(siblingLabel.textContent || "").length < 80) {
        parts.push(siblingLabel.textContent);
      }
    }
    return norm(parts.filter(Boolean).join(" "));
  };

  const closeTopNativeOverlays = () => {
    const modals = Array.from(document.querySelectorAll("[role=dialog], .fixed.inset-0")).filter((el) => {
      if (!isVisible(el)) return false;
      if (el.id === "vu-bulk-modal" || el.id === "vu-bulk-progress" || el.id === "vu-dl-voith") return false;
      const t = String(el.textContent || "");
      return !t.includes("Monitoramento de Frota");
    });
    modals.forEach((m) => {
      const closeBtn = Array.from(m.querySelectorAll("button")).find((b) => {
        if (!isVisible(b)) return false;
        const t = norm(b.textContent);
        const raw = String(b.textContent || "").trim();
        return raw === "\u00d7" || raw === "x" || raw === "X" || t === "fechar" || t === "concluir" || t === "ok" || t === "voltar" || t === "cancelar";
      });
      if (closeBtn) closeBtn.click();
    });
  };

  const ensureOnCustodyAndOpenQuickModal = async () => {
    let found = findOpenCustodyModal();
    if (found) return found;

    let quickBtn = Array.from(document.querySelectorAll("button")).find((b) => isVisible(b) && norm(b.textContent).includes("nova cautela rapida"));
    if (!quickBtn) {
      const custodyTab = Array.from(document.querySelectorAll("aside button, aside a, nav button, nav a, footer button, button")).find((b) => {
        if (!isVisible(b) || b.closest("#vu-bulk-modal")) return false;
        const t = norm(b.textContent);
        return t.startsWith("cautela");
      });
      if (custodyTab) {
        custodyTab.click();
        await sleep(350);
      }
      quickBtn = Array.from(document.querySelectorAll("button")).find((b) => isVisible(b) && norm(b.textContent).includes("nova cautela rapida"));
    }

    if (!quickBtn) return null;
    quickBtn.click();

    for (let i = 0; i < 20; i++) {
      await sleep(120);
      found = findOpenCustodyModal();
      if (found) return found;
    }
    return null;
  };

  const executeBulkCustodyQueue = async (items, responsavel, motivo, destino) => {
    bulkRunning = true;
    const bulkModal = document.getElementById("vu-bulk-modal");
    if (bulkModal) bulkModal.remove();
    const invBar = document.getElementById("vu-inv-bulk-bar");
    if (invBar) invBar.style.display = "none";

    if (!document.getElementById("vu-silent-bulk-css")) {
      const st = document.createElement("style");
      st.id = "vu-silent-bulk-css";
      st.textContent = `
        body.vu-silent-bulk [role="dialog"]:not(#vu-bulk-progress),
        body.vu-silent-bulk .fixed.inset-0:not(#vu-bulk-progress):not(#vu-dl-voith):not(#vu-bulk-modal) {
          opacity: 0.01 !important;
          pointer-events: none !important;
          transition: none !important;
          animation: none !important;
        }
        body.vu-silent-bulk *:not(#vu-bulk-progress):not(#vu-bulk-progress *) {
          transition: none !important;
          animation: none !important;
        }
        @keyframes vuSpin { to { transform: rotate(360deg); } }
      `;
      document.head.appendChild(st);
    }

    document.body.classList.add("vu-silent-bulk");

    let prog = document.getElementById("vu-bulk-progress");
    if (prog) prog.remove();
    prog = document.createElement("div");
    prog.id = "vu-bulk-progress";
    prog.style.cssText = "position:fixed;inset:0;z-index:2147483000;background:rgba(6,16,33,0.82);backdrop-filter:blur(6px);display:flex;align-items:center;justify-content:center;padding:16px;font-family:system-ui,-apple-system,sans-serif;";
    document.body.appendChild(prog);

    const okList = [];
    const failList = [];

    const renderProg = (idx, code, msg) => {
      const pct = Math.round((idx / items.length) * 100);
      prog.innerHTML =
        `<div style="width:min(440px,92vw);background:#0b1f44;color:#ffffff;border:1px solid #38bdf8;border-radius:16px;padding:22px 24px;box-shadow:0 24px 60px rgba(0,0,0,.55);display:grid;gap:12px;">` +
          `<div style="display:flex;align-items:center;gap:12px;">` +
            `<div style="width:24px;height:24px;border-radius:50%;border:3px solid rgba(125,211,252,.28);border-top-color:#38bdf8;animation:vuSpin .8s linear infinite;flex-shrink:0;"></div>` +
            `<div style="flex:1;">` +
              `<div style="font-size:14.5px;font-weight:800;">Registrando Cautelas em Segundo Plano</div>` +
              `<div style="font-size:12px;color:#bfdbfe;">${idx} de ${items.length} conclu\u00eddo(s) &bull; ${pct}%</div>` +
            `</div>` +
          `</div>` +
          `<div style="font-size:12.5px;color:#e2e8f0;background:rgba(255,255,255,.06);padding:9px 12px;border-radius:9px;border:1px solid rgba(148,163,184,.2);">` +
            `${msg}${code ? " \u2014 <strong style='color:#7dd3fc;'>" + code + "</strong>" : ""}` +
          `</div>` +
          `<div style="height:8px;background:rgba(255,255,255,.15);border-radius:999px;overflow:hidden;">` +
            `<div style="height:100%;width:${pct}%;background:linear-gradient(90deg,#0284c7,#38bdf8);transition:width .25s ease;"></div>` +
          `</div>` +
          `<div style="font-size:11px;color:#94a3b8;">Aguarde alguns segundos. N\u00e3o atualize a p\u00e1gina at\u00e9 concluir.</div>` +
        `</div>`;
    };

    try {
      for (let i = 0; i < items.length; i++) {
        const it = items[i];
        renderProg(i, it.code, "Processando instrumento");

        closeTopNativeOverlays();
        await sleep(140);

        const ctx = await ensureOnCustodyAndOpenQuickModal();
        if (!ctx) {
          failList.push(`${it.code} (modal n\u00e3o abriu)`);
          continue;
        }

        bypassPartialIntercept = true;
        setControlValue(ctx.codeInput, it.code);
        await sleep(70);
        ctx.locBtn.click();
        await sleep(340);
        bypassPartialIntercept = false;

        const controls = Array.from(ctx.modal.querySelectorAll("input, select, textarea")).filter((el) => {
          if (el === ctx.codeInput || !isVisible(el) || el.disabled) return false;
          const tp = String(el.type || "").toLowerCase();
          return !["hidden", "checkbox", "radio", "file", "submit", "button"].includes(tp);
        });

        let filledResp = false;
        let filledMotivo = false;

        controls.forEach((el) => {
          const hint = getFieldHint(el);
          if (!filledResp && /(respons|colaborad|portador|pessoa|tecnic|retir|quem|holder|nome)/.test(hint) && !/(instrument|codigo|equip|armario|destin)/.test(hint)) {
            setControlValue(el, responsavel);
            filledResp = true;
          } else if (!filledMotivo && /(motivo|finalidade|observ|obs|reason|justific|tipo)/.test(hint)) {
            setControlValue(el, motivo);
            filledMotivo = true;
          } else if (destino && /(devolv|destin|armario|local|return)/.test(hint)) {
            setControlValue(el, destino);
          }
        });

        if (!filledResp) {
          const firstText = controls.find((el) => el.tagName === "INPUT" && (!el.value || el.value === ""));
          if (firstText) setControlValue(firstText, responsavel);
        }

        await sleep(120);

        const submitBtn = Array.from(ctx.modal.querySelectorAll("button")).find((b) => {
          if (!isVisible(b) || b.disabled) return false;
          const t = norm(b.textContent);
          return /(confirmar|registrar|salvar|emitir|gerar|gravar)/.test(t) && !/(localizar|cancelar|fechar|limpar|massa)/.test(t);
        });

        if (!submitBtn) {
          failList.push(`${it.code} (bot\u00e3o salvar n\u00e3o encontrado)`);
          closeTopNativeOverlays();
          continue;
        }

        submitBtn.click();
        await sleep(900);

        closeTopNativeOverlays();
        await sleep(180);

        okList.push(it.code);
        renderProg(i + 1, it.code, "Registrado com sucesso");
      }

      pushAudit("Cautela em Massa", `Respons\u00e1vel: ${responsavel} | Motivo: ${motivo} | OK: ${okList.length}/${items.length}`);
    } catch (err) {
      failList.push(String((err && err.message) || err));
    } finally {
      closeTopNativeOverlays();
      document.body.classList.remove("vu-silent-bulk");
      bulkRunning = false;
      document.querySelectorAll("table input[type=checkbox]:checked").forEach((cb) => cb.click());
    }

    prog.style.cssText = "position:fixed;top:16px;left:50%;transform:translateX(-50%);z-index:2147483000;width:min(460px,92vw);background:#0b1f44;color:#ffffff;border:1px solid #38bdf8;border-radius:14px;padding:14px 16px;box-shadow:0 20px 50px rgba(0,0,0,.45);font-family:system-ui,-apple-system,sans-serif;";
    prog.innerHTML =
      `<div style="display:flex;justify-content:space-between;align-items:center;gap:10px;">` +
        `<div style="font-size:13.5px;font-weight:800;color:${failList.length ? "#fde047" : "#86efac"};">Conclu\u00eddo: ${okList.length} de ${items.length} enviados para cautela</div>` +
        `<button type="button" id="vu-prog-close" style="padding:4px 10px;border-radius:6px;border:1px solid rgba(255,255,255,.35);background:transparent;color:#fff;font-weight:700;font-size:11.5px;cursor:pointer;">Fechar</button>` +
      `</div>` +
      (failList.length ? `<div style="margin-top:6px;font-size:11.5px;color:#fecaca;">N\u00e3o conclu\u00eddos: ${failList.join(", ")}</div>` : `<div style="margin-top:6px;font-size:11.5px;color:#cbd5e1;">Todos os itens foram salvos no Supabase e registrados na aba Cautela &amp; Campo.</div>`);

    prog.querySelector("#vu-prog-close").onclick = () => prog.remove();
    setTimeout(() => { if (prog && prog.isConnected && !failList.length) prog.remove(); }, 6000);
  };

  const openBulkCustodyModal = (initialItems = []) => {
    const old = document.getElementById("vu-bulk-modal");
    if (old) old.remove();

    bulkSelectedMap = new Map();
    initialItems.forEach((it) => {
      if (it && it.code) bulkSelectedMap.set(it.code.toUpperCase(), it);
    });

    readLiveInstruments(true);
    const defaultResp = detectLoggedUserName();

    const overlay = document.createElement("div");
    overlay.id = "vu-bulk-modal";
    overlay.style.cssText = "position:fixed;inset:0;z-index:10850;background:rgba(15,23,42,.62);display:flex;align-items:center;justify-content:center;padding:16px;font-family:system-ui,-apple-system,sans-serif;";
    overlay.innerHTML =
      `<div style="width:min(760px,96vw);max-height:92vh;background:#ffffff;color:#0f172a;border-radius:16px;overflow:hidden;box-shadow:0 28px 70px rgba(0,0,0,.45);display:flex;flex-direction:column;">` +
        `<div style="background:linear-gradient(90deg,#002466,#004899);color:#ffffff;padding:16px 20px;display:flex;justify-content:space-between;align-items:center;gap:10px;">` +
          `<div>` +
            `<div style="font-size:16px;font-weight:800;">Cautela em Massa</div>` +
            `<div style="font-size:12px;color:#bfdbfe;">Selecione v\u00e1rios instrumentos por c\u00f3digo parcial (ex: 9981) ou nome e envie todos juntos.</div>` +
          `</div>` +
          `<button type="button" id="vu-bulk-close" style="width:34px;height:34px;border-radius:8px;border:1px solid rgba(255,255,255,.35);background:rgba(255,255,255,.15);color:#fff;font-size:19px;line-height:1;cursor:pointer;">&times;</button>` +
        `</div>` +
        `<div style="padding:18px 20px;overflow-y:auto;display:grid;gap:14px;">` +
          `<div style="display:grid;gap:8px;">` +
            `<label style="font-size:11.5px;font-weight:800;color:#334155;text-transform:uppercase;">1. Buscar ou colar c\u00f3digos (aceita c\u00f3digo parcial ex: 9981, 7973)</label>` +
            `<div style="display:flex;gap:8px;flex-wrap:wrap;">` +
              `<input id="vu-bulk-search" type="text" placeholder="Digite 9981, paqu\u00edmetro, ou cole v\u00e1rios separados por v\u00edrgula..." style="flex:1;min-width:220px;padding:9px 12px;border-radius:9px;border:1px solid #cbd5e1;font-size:13px;color:#0f172a;">` +
              `<button type="button" id="vu-bulk-add-list" style="padding:9px 14px;border-radius:9px;border:1px solid #004899;background:#eff6ff;color:#004899;font-weight:800;font-size:12px;cursor:pointer;">+ Adicionar da busca</button>` +
            `</div>` +
            `<div id="vu-bulk-results" style="display:grid;gap:5px;max-height:175px;overflow-y:auto;border:1px solid #e2e8f0;border-radius:10px;padding:8px;background:#f8fafc;"></div>` +
          `</div>` +
          `<div style="display:grid;gap:6px;">` +
            `<div style="display:flex;justify-content:space-between;align-items:center;">` +
              `<span id="vu-bulk-count-lbl" style="font-size:12px;font-weight:800;color:#002466;">Instrumentos selecionados (0)</span>` +
              `<button type="button" id="vu-bulk-clear-sel" style="border:none;background:transparent;color:#dc2626;font-size:11.5px;font-weight:700;cursor:pointer;">Limpar lista</button>` +
            `</div>` +
            `<div id="vu-bulk-chips" style="display:flex;gap:6px;flex-wrap:wrap;min-height:38px;padding:8px;border-radius:10px;border:1px dashed #cbd5e1;background:#ffffff;"></div>` +
          `</div>` +
          `<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:10px;padding-top:4px;border-top:1px solid #e2e8f0;">` +
            `<label style="display:grid;gap:4px;font-size:11.5px;font-weight:700;color:#334155;">Respons\u00e1vel / Colaborador *` +
              `<input id="vu-bulk-resp" type="text" value="${defaultResp}" placeholder="Ex: Pablo Carvalho" style="padding:9px 10px;border-radius:8px;border:1px solid #cbd5e1;font-size:12.5px;color:#0f172a;">` +
            `</label>` +
            `<label style="display:grid;gap:4px;font-size:11.5px;font-weight:700;color:#334155;">Motivo / Finalidade` +
              `<select id="vu-bulk-motivo" style="padding:9px 10px;border-radius:8px;border:1px solid #cbd5e1;font-size:12.5px;color:#0f172a;background:#fff;">` +
                `<option value="Empr\u00e9stimo operacional em bancada">Empr\u00e9stimo operacional em bancada</option>` +
                `<option value="Encaminhado para reparo / manuten\u00e7\u00e3o">Encaminhado para reparo / manuten\u00e7\u00e3o</option>` +
                `<option value="Envio para calibra\u00e7\u00e3o externa">Envio para calibra\u00e7\u00e3o externa</option>` +
                `<option value="Calibra\u00e7\u00e3o interna">Calibra\u00e7\u00e3o interna</option>` +
                `<option value="Verifica\u00e7\u00e3o / auditoria interna">Verifica\u00e7\u00e3o / auditoria interna</option>` +
                `<option value="Uso em campo / montagem">Uso em campo / montagem</option>` +
              `</select>` +
            `</label>` +
            `<label style="display:grid;gap:4px;font-size:11.5px;font-weight:700;color:#334155;">Devolver p/ (opcional)` +
              `<input id="vu-bulk-dest" type="text" placeholder="Vazio = mant\u00e9m arm\u00e1rio original" style="padding:9px 10px;border-radius:8px;border:1px solid #cbd5e1;font-size:12.5px;color:#0f172a;">` +
            `</label>` +
          `</div>` +
          `<div id="vu-bulk-err" style="font-size:12px;font-weight:700;color:#dc2626;min-height:16px;"></div>` +
        `</div>` +
        `<div style="padding:14px 20px;border-top:1px solid #e2e8f0;background:#f8fafc;display:flex;justify-content:flex-end;gap:10px;flex-wrap:wrap;">` +
          `<button type="button" id="vu-bulk-cancel" style="padding:9px 16px;border-radius:9px;border:1px solid #cbd5e1;background:#fff;color:#334155;font-weight:700;font-size:12.5px;cursor:pointer;">Cancelar</button>` +
          `<button type="button" id="vu-bulk-submit" style="padding:9px 18px;border-radius:9px;border:none;background:#16a34a;color:#fff;font-weight:800;font-size:12.5px;cursor:pointer;">Registrar Cautela em Massa (0)</button>` +
        `</div>` +
      `</div>`;

    document.body.appendChild(overlay);

    const searchInp = overlay.querySelector("#vu-bulk-search");
    const resBox = overlay.querySelector("#vu-bulk-results");
    const chipsBox = overlay.querySelector("#vu-bulk-chips");
    const countLbl = overlay.querySelector("#vu-bulk-count-lbl");
    const submitBtn = overlay.querySelector("#vu-bulk-submit");
    const errBox = overlay.querySelector("#vu-bulk-err");

    const refreshChips = () => {
      const arr = Array.from(bulkSelectedMap.values());
      countLbl.textContent = `Instrumentos selecionados (${arr.length})`;
      submitBtn.textContent = `Registrar Cautela em Massa (${arr.length})`;
      if (!arr.length) {
        chipsBox.innerHTML = `<span style="font-size:12px;color:#94a3b8;">Nenhum instrumento adicionado ainda. Pesquise acima e clique nos itens para incluir.</span>`;
        return;
      }
      chipsBox.innerHTML = arr.map((it) =>
        `<span style="display:inline-flex;align-items:center;gap:6px;padding:5px 10px;border-radius:999px;background:#eff6ff;border:1px solid #93c5fd;font-size:12px;font-weight:700;color:#003399;">` +
          `<span>${it.code}${it.name ? " \u2022 " + it.name.slice(0, 26) : ""}</span>` +
          `<button type="button" data-rm="${it.code.toUpperCase()}" style="border:none;background:transparent;color:#003399;font-weight:900;cursor:pointer;font-size:14px;line-height:1;padding:0;">&times;</button>` +
        `</span>`
      ).join("");

      chipsBox.querySelectorAll("[data-rm]").forEach((b) => {
        b.onclick = () => {
          bulkSelectedMap.delete(b.getAttribute("data-rm"));
          refreshChips();
          refreshResults();
        };
      });
    };

    const refreshResults = () => {
      const q = String(searchInp.value || "").trim();
      const hits = searchInstruments(q, 20);
      if (!hits.length) {
        resBox.innerHTML = `<div style="font-size:12px;color:#64748b;padding:6px;">Nenhum instrumento encontrado para "${q}".</div>`;
        return;
      }
      resBox.innerHTML = hits.map((it) => {
        const key = it.code.toUpperCase();
        const picked = bulkSelectedMap.has(key);
        const info = [it.name, it.local, it.sector].filter(Boolean).join(" \u2022 ");
        return (
          `<button type="button" data-toggle-code="${key}" style="display:flex;justify-content:space-between;align-items:center;gap:10px;width:100%;padding:8px 10px;border-radius:8px;border:1px solid ${picked ? "#2563eb" : "#e2e8f0"};background:${picked ? "#eff6ff" : "#ffffff"};text-align:left;cursor:pointer;">` +
            `<div style="min-width:0;">` +
              `<div style="font-weight:800;font-size:12.5px;color:#0f172a;">${it.code}</div>` +
              (info ? `<div style="font-size:11.5px;color:#475569;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${info}</div>` : "") +
            `</div>` +
            `<span style="flex-shrink:0;padding:3px 9px;border-radius:6px;font-size:11px;font-weight:800;background:${picked ? "#16a34a" : "#e2e8f0"};color:${picked ? "#fff" : "#334155"};">${picked ? "Selecionado" : "+ Incluir"}</span>` +
          `</button>`
        );
      }).join("");

      const byKey = new Map(hits.map((h) => [h.code.toUpperCase(), h]));
      resBox.querySelectorAll("[data-toggle-code]").forEach((btn) => {
        btn.onclick = () => {
          const k = btn.getAttribute("data-toggle-code");
          if (bulkSelectedMap.has(k)) bulkSelectedMap.delete(k);
          else if (byKey.has(k)) bulkSelectedMap.set(k, byKey.get(k));
          refreshChips();
          refreshResults();
        };
      });
    };

    const addTokensFromSearch = () => {
      const raw = String(searchInp.value || "").trim();
      if (!raw) return;
      const tokens = raw.split(/[\s,;|\n]+/).map((t) => t.trim()).filter((t) => t.length >= 2);
      let added = 0;
      tokens.forEach((tk) => {
        const matches = searchInstruments(tk, 5);
        if (matches.length) {
          const best = matches.find((m) => norm(m.code) === norm(tk) || norm(m.code).endsWith(norm(tk))) || matches[0];
          if (best) {
            bulkSelectedMap.set(best.code.toUpperCase(), best);
            added++;
          }
        }
      });
      if (added > 0) {
        searchInp.value = "";
        errBox.textContent = "";
        refreshChips();
        refreshResults();
      } else {
        errBox.textContent = "Nenhum c\u00f3digo correspondente encontrado na busca.";
      }
    };

    searchInp.addEventListener("input", () => { errBox.textContent = ""; refreshResults(); });
    searchInp.addEventListener("keydown", (ev) => {
      if (ev.key === "Enter") {
        ev.preventDefault();
        addTokensFromSearch();
      }
    });
    overlay.querySelector("#vu-bulk-add-list").onclick = addTokensFromSearch;
    overlay.querySelector("#vu-bulk-clear-sel").onclick = () => { bulkSelectedMap.clear(); refreshChips(); refreshResults(); };
    overlay.querySelector("#vu-bulk-close").onclick = () => overlay.remove();
    overlay.querySelector("#vu-bulk-cancel").onclick = () => overlay.remove();

    submitBtn.onclick = () => {
      const list = Array.from(bulkSelectedMap.values());
      const resp = String(overlay.querySelector("#vu-bulk-resp").value || "").trim();
      const mot = String(overlay.querySelector("#vu-bulk-motivo").value || "").trim();
      const dest = String(overlay.querySelector("#vu-bulk-dest").value || "").trim();

      if (!list.length) {
        errBox.textContent = "Adicione pelo menos 1 instrumento antes de registrar.";
        return;
      }
      if (!resp) {
        errBox.textContent = "Informe o nome do respons\u00e1vel / colaborador.";
        return;
      }
      executeBulkCustodyQueue(list, resp, mot, dest);
    };

    refreshChips();
    refreshResults();
    setTimeout(() => searchInp.focus(), 60);
  };

  /* -------------------- DESCOBERTA DE USUARIOS (SEM APP_BOOT) -------------------- */
  const discoverUsers = (scopeEl) => {
    const isLogNoise = (login, name) => {
      const l = String(login || "").trim().toLowerCase();
      const n = String(name || "").trim().toUpperCase();
      return !l || /^\d{2}:\d{2}/.test(l) || l.includes("health_check") || n === "APP_BOOT" || n === "VOITH-OS";
    };

    const stored = loadProfiles();
    const map = new Map();
    Object.entries(stored).forEach(([k, p]) => {
      if (isLogNoise(k, p && p.name)) return;
      map.set(k.toLowerCase(), {
        login: k.toLowerCase(),
        name: p.name || k,
        matricula: p.matricula || "",
        sector: p.sector || "Metrologia / Turbo",
        role: p.role || "OPERADOR",
        perms: Array.isArray(p.perms) ? p.perms : (PRESET_PERMS[p.role] || PRESET_PERMS.OPERADOR)
      });
    });

    const root = scopeEl || document;
    root.querySelectorAll("table").forEach((tbl) => {
      const hdr = String((tbl.querySelector("thead") || tbl.querySelector("tr") || {}).textContent || "").toUpperCase();
      if (!(hdr.includes("LOGIN") && hdr.includes("PERFIL"))) return;
      tbl.querySelectorAll("tbody tr").forEach((tr) => {
        const tds = Array.from(tr.querySelectorAll("td")).map(td => String(td.textContent || "").trim()).filter(Boolean);
        if (tds.length >= 2) {
          const login = tds[0].toLowerCase();
          const name = tds[1];
          if (login.includes(" ") || login.length > 30 || isLogNoise(login, name)) return;
          const roleCell = tds.find(c => /^(ADMIN|GESTOR|METROLOGISTA|OPERADOR|T\u00c9CNICO|TECNICO)/i.test(c));
          const role = roleCell ? roleCell.toUpperCase() : "OPERADOR";
          const ex = map.get(login);
          map.set(login, {
            login,
            name: (ex && ex.name) || name,
            matricula: (ex && ex.matricula) || "",
            sector: (ex && ex.sector) || "Metrologia / Turbo",
            role: (ex && ex.role) || role,
            perms: (ex && ex.perms) || (PRESET_PERMS[role] || PRESET_PERMS.OPERADOR)
          });
        }
      });
    });

    if (!map.has("pablo")) {
      map.set("pablo", {
        login: "pablo",
        name: "Pablo Carvalho",
        matricula: "",
        sector: "Metrologia / Turbo",
        role: "ADMIN",
        perms: PRESET_PERMS.ADMIN
      });
    }
    return Array.from(map.values());
  };

  /* -------------------- CONTROLE DE VOLTAR (APP ANDROID + MOBILE WEB) -------------------- */
  let currentTab = "painel";
  const tabHistory = [];
  let isNavigatingBack = false;

  const detectTabKey = (el) => {
    const raw = norm(el.textContent).replace(/\s+/g, " ");
    if (!raw || raw.length > 36) return null;
    if (raw === "painel" || raw.startsWith("command center")) return "painel";
    if (raw.startsWith("inventario")) return "inventario";
    if (raw.startsWith("cautela")) return "cautela";
    if (raw === "lab" || raw.startsWith("lab & baixas") || raw.startsWith("lab ")) return "lab";
    return null;
  };

  const pushBrowserHistory = () => {
    try { window.history.pushState({ vuNav: true }, ""); } catch (_) {}
  };

  const clickTabByKey = (key) => {
    const btns = Array.from(document.querySelectorAll("nav button, nav a, aside button, aside a, footer button, [role=tab], button"));
    const match = btns.find((b) => isVisible(b) && detectTabKey(b) === key && !b.closest("#vu-adm-inner") && !b.closest("#vu-bulk-modal"));
    if (match) {
      isNavigatingBack = true;
      match.click();
      currentTab = key;
      setTimeout(() => { isNavigatingBack = false; }, 120);
      return true;
    }
    return false;
  };

  const findCloseBtn = (root) => {
    if (!root) return null;
    return Array.from(root.querySelectorAll("button")).find((b) => {
      if (!isVisible(b)) return false;
      const t = String(b.textContent || "").trim();
      const aria = String(b.getAttribute("aria-label") || "").toLowerCase();
      return t === "\u00d7" || t === "x" || t === "X" || t === "\u2715" || aria.includes("fechar") || aria.includes("close");
    }) || null;
  };

  const handleBackAction = () => {
    const bulk = document.getElementById("vu-bulk-modal");
    if (bulk && isVisible(bulk)) {
      bulk.remove();
      return "handled";
    }

    const dl = document.getElementById("vu-dl-voith");
    if (dl && isVisible(dl)) {
      dl.remove();
      return "handled";
    }

    const admInner = document.getElementById("vu-adm-inner");
    if (admInner && isVisible(admInner)) {
      const closeAdm = findCloseBtn(admInner);
      if (closeAdm) {
        closeAdm.click();
        return "handled";
      }
    }

    const openOverlays = Array.from(document.querySelectorAll("[role=dialog], .fixed.inset-0")).filter((el) => {
      if (!isVisible(el) || el.id === "vu-dl-voith" || el.id === "vu-bulk-modal") return false;
      return !String(el.textContent || "").includes("Monitoramento de Frota");
    });
    for (let i = openOverlays.length - 1; i >= 0; i--) {
      const cBtn = findCloseBtn(openOverlays[i]);
      if (cBtn) {
        cBtn.click();
        return "handled";
      }
    }

    const drawer = Array.from(document.querySelectorAll("aside, div")).find((el) => {
      if (!isVisible(el)) return false;
      const r = el.getBoundingClientRect();
      const t = String(el.textContent || "");
      return r.left >= -5 && r.width > 180 && r.width < window.innerWidth * 0.9 && t.includes("WORKSPACES") && t.includes("Command Center");
    });
    if (drawer && window.innerWidth <= 900) {
      const closeDrawer = findCloseBtn(drawer);
      if (closeDrawer) {
        closeDrawer.click();
        return "handled";
      }
    }

    while (tabHistory.length > 0) {
      const prev = tabHistory.pop();
      if (prev && prev !== currentTab && clickTabByKey(prev)) return "handled";
    }

    if (currentTab !== "painel" && clickTabByKey("painel")) return "handled";
    return "exit";
  };

  window.__voithBackHandler = handleBackAction;

  document.addEventListener("click", (ev) => {
    if (isNavigatingBack) return;
    const btn = ev.target && ev.target.closest ? ev.target.closest("button, a") : null;
    if (!btn || btn.closest("#vu-adm-inner") || btn.closest("#vu-dl-voith") || btn.closest("#vu-bulk-modal")) return;
    const key = detectTabKey(btn);
    if (key && key !== currentTab) {
      tabHistory.push(currentTab);
      if (tabHistory.length > 20) tabHistory.shift();
      currentTab = key;
      pushBrowserHistory();
    }
  }, true);

  window.addEventListener("popstate", () => { handleBackAction(); });

  /* -------------------- PORTAL DE DOWNLOADS VOITH -------------------- */
  const focusLogin = () => {
    const m = document.getElementById("vu-dl-voith");
    if (m) m.remove();
    const inp = document.querySelector("input[type=text], input[name*=user], input[id*=user], input[placeholder*=login i]");
    if (inp) {
      inp.scrollIntoView({ behavior: "smooth", block: "center" });
      setTimeout(() => inp.focus(), 150);
    }
  };

  const openDownloadPage = async () => {
    if (document.getElementById("vu-dl-voith")) return;
    pushBrowserHistory();
    let tag = "Latest", apkUrl = APK_FALLBACK, exeUrl = EXE_FALLBACK;
    let apkMeta = "Pacote Android (.apk) \u2022 Coleta em campo e cautela";
    let exeMeta = "Instalador Windows (.exe) \u2022 Esta\u00e7\u00f5es de trabalho e lab";
    try {
      const r = await fetch("https://api.github.com/repos/carvpab/voith-metrologia-app/releases/latest");
      if (r.ok) {
        const j = await r.json();
        tag = j.tag_name || tag;
        const a = j.assets || [];
        const apk = a.find(x => /\.apk$/i.test(x.name));
        const exe = a.find(x => /\.exe$/i.test(x.name));
        if (apk) {
          apkUrl = apk.browser_download_url;
          if (apk.size) apkMeta = "APK Android \u2022 " + (apk.size / 1048576).toFixed(1) + " MB \u2022 Campo e cautela";
        }
        if (exe) {
          exeUrl = exe.browser_download_url;
          if (exe.size) exeMeta = "Windows EXE \u2022 " + (exe.size / 1048576).toFixed(1) + " MB \u2022 PC e laborat\u00f3rio";
        }
      }
    } catch (_) {}

    const d = document.createElement("div");
    d.id = "vu-dl-voith";
    d.style.cssText = "position:fixed;inset:0;z-index:10600;overflow:auto;padding:28px 16px;background-image:linear-gradient(rgba(148,163,184,.06) 1px,transparent 1px),linear-gradient(90deg,rgba(148,163,184,.06) 1px,transparent 1px),radial-gradient(circle at 20% 15%,rgba(0,102,204,.35),transparent 45%),linear-gradient(145deg,#061021 0%,#0a1d3d 55%,#071329 100%);background-size:32px 32px,32px 32px,100% 100%,100% 100%;color:#f8fafc;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;";
    d.innerHTML =
      '<div style="max-width:940px;margin:0 auto;background:rgba(255,255,255,.98);color:#0f172a;border-radius:18px;overflow:hidden;box-shadow:0 28px 70px rgba(0,0,0,.55);border:1px solid rgba(147,197,253,.45);">' +
        '<div style="background:linear-gradient(90deg,#002466 0%,#004899 55%,#0066cc 100%);color:#fff;padding:20px 26px;display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;border-bottom:3px solid #38bdf8;">' +
          '<div style="display:flex;align-items:center;gap:14px;flex-wrap:wrap;">' +
            '<span style="background:#fff;color:#003399;font-weight:900;font-size:14px;padding:6px 12px;border-radius:8px;letter-spacing:.08em;">VOITH</span>' +
            '<div><div style="font-weight:800;font-size:17px;">Voith Metrologia &bull; Portal de Downloads</div><div style="font-size:12px;color:#bfdbfe;margin-top:2px;">Release ativa: <strong style="color:#fff;">' + tag + '</strong></div></div>' +
          '</div>' +
          '<div style="display:flex;gap:8px;">' +
            '<button type="button" id="vu-go-login" style="padding:9px 15px;border-radius:9px;border:1px solid rgba(255,255,255,.4);background:rgba(255,255,255,.16);color:#fff;font-weight:700;font-size:12.5px;cursor:pointer;">Op&ccedil;&otilde;es de Login</button>' +
            '<button type="button" id="vu-close-dl" style="width:36px;height:36px;border-radius:9px;border:1px solid rgba(255,255,255,.4);background:rgba(255,255,255,.16);color:#fff;font-size:20px;line-height:1;cursor:pointer;">&times;</button>' +
          '</div>' +
        '</div>' +
        '<div style="padding:28px 26px;background:linear-gradient(180deg,#f8fafc 0%,#eef4fb 100%);">' +
          '<div style="margin-bottom:22px;"><div style="font-size:11px;font-weight:800;text-transform:uppercase;letter-spacing:.09em;color:#004899;">Metrologia &bull; Voith Turbo</div><h1 style="margin:4px 0 6px;font-size:24px;font-weight:900;color:#0f172a;">Escolha o instalador do seu dispositivo</h1><p style="margin:0;font-size:13.5px;color:#475569;">Baixe a vers&atilde;o oficial mais recente para Android ou Windows.</p></div>' +
          '<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(265px,1fr));gap:20px;">' +
            '<div style="background:#fff;border:1px solid #cbd5e1;border-top:5px solid #0055b8;border-radius:14px;padding:22px;display:flex;flex-direction:column;justify-content:space-between;gap:16px;"><div><span style="font-size:11px;font-weight:800;padding:4px 10px;border-radius:999px;background:#eff6ff;color:#004899;">ANDROID &bull; TABLET / CELULAR</span><div style="font-size:19px;font-weight:800;margin:12px 0 6px;">Voith Metrologia Android</div><div style="font-size:13px;color:#475569;">' + apkMeta + '</div></div><a href="' + apkUrl + '" target="_blank" rel="noopener" style="display:block;text-align:center;padding:12px;border-radius:10px;background:linear-gradient(90deg,#004899,#0066cc);color:#fff;font-weight:800;font-size:13.5px;text-decoration:none;">Baixar APK (.apk)</a></div>' +
            '<div style="background:#fff;border:1px solid #cbd5e1;border-top:5px solid #002466;border-radius:14px;padding:22px;display:flex;flex-direction:column;justify-content:space-between;gap:16px;"><div><span style="font-size:11px;font-weight:800;padding:4px 10px;border-radius:999px;background:#e2e8f0;color:#0f172a;">WINDOWS &bull; DESKTOP / PC</span><div style="font-size:19px;font-weight:800;margin:12px 0 6px;">Voith Metrologia Windows</div><div style="font-size:13px;color:#475569;">' + exeMeta + '</div></div><a href="' + exeUrl + '" target="_blank" rel="noopener" style="display:block;text-align:center;padding:12px;border-radius:10px;background:linear-gradient(90deg,#002466,#004899);color:#fff;font-weight:800;font-size:13.5px;text-decoration:none;">Baixar Instalador (.exe)</a></div>' +
          '</div>' +
          '<div style="margin-top:20px;padding-top:16px;border-top:1px solid #cbd5e1;display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;"><span style="font-size:12.5px;color:#334155;">J&aacute; instalou o app? Acesse sua conta.</span><button type="button" id="vu-dl-login-cta" style="padding:10px 18px;border-radius:9px;border:1px solid #004899;background:#fff;color:#004899;font-weight:800;font-size:12.5px;cursor:pointer;">Ir para Op&ccedil;&otilde;es de Login &rarr;</button></div>' +
        '</div>' +
      '</div>';

    document.body.appendChild(d);
    d.querySelector("#vu-close-dl").onclick = () => d.remove();
    d.querySelector("#vu-go-login").onclick = focusLogin;
    d.querySelector("#vu-dl-login-cta").onclick = focusLogin;
  };

  /* -------------------- ESTILOS VIA CSS PURO -------------------- */
  const ensureStyles = () => {
    if (document.getElementById("vu-admin-sidebar-css")) return;
    const st = document.createElement("style");
    st.id = "vu-admin-sidebar-css";
    st.textContent = `
      #vu-dl-btn {
        position: fixed;
        bottom: 14px;
        right: 14px;
        padding: 8px 14px;
        font-size: 12px;
        z-index: 35;
        border-radius: 8px;
        border: 1px solid #93c5fd;
        background: linear-gradient(90deg, #002466, #0055b8);
        color: #ffffff;
        font-weight: 800;
        font-family: system-ui, -apple-system, sans-serif;
        box-shadow: 0 8px 20px rgba(0, 51, 153, .35);
        cursor: pointer;
      }
      @media (max-width: 768px) {
        #vu-dl-btn {
          bottom: 82px;
          right: 12px;
          padding: 6px 11px;
          font-size: 11px;
        }
        #vu-inv-bulk-bar {
          bottom: 82px !important;
          width: 94vw !important;
          justify-content: center !important;
        }
      }
      .vu-adm-card-host {
        max-width: 1080px !important;
        width: 95vw !important;
        max-height: 90vh !important;
        padding: 0 !important;
        overflow: hidden !important;
      }
      #vu-adm-inner {
        display: flex;
        flex-direction: row;
        width: 100%;
        max-height: 90vh;
        background: #ffffff;
        overflow: hidden;
      }
      #vu-admin-sidebar {
        width: 245px;
        flex: 0 0 245px;
        background: #f8fafc;
        border-right: 1px solid #e2e8f0;
        padding: 14px 10px;
        display: flex;
        flex-direction: column;
        gap: 4px;
        overflow-y: auto;
      }
      #vu-admin-sidebar .vu-side-item {
        display: flex !important;
        align-items: center !important;
        gap: 8px !important;
        width: 100% !important;
        text-align: left !important;
        padding: 10px 12px !important;
        border-radius: 10px !important;
        border: none !important;
        background: transparent !important;
        font-size: 13px !important;
        font-weight: 600 !important;
        color: #475569 !important;
        cursor: pointer !important;
        white-space: normal !important;
        line-height: 1.25 !important;
      }
      #vu-admin-sidebar .vu-side-item:hover {
        background: #eef2ff !important;
        color: #1e3a8a !important;
      }
      #vu-admin-sidebar .vu-side-item.vu-active {
        background: #dbeafe !important;
        color: #004899 !important;
        font-weight: 800 !important;
        box-shadow: inset 3px 0 0 #0284c7 !important;
      }
      #vu-admin-main {
        flex: 1 1 auto;
        min-width: 0;
        display: flex;
        flex-direction: column;
        max-height: 90vh;
        overflow: hidden;
        padding: 16px 20px;
        background: #ffffff;
      }
      #vu-admin-scroll {
        flex: 1 1 auto;
        min-height: 0;
        overflow-y: auto;
        padding-top: 12px;
        padding-right: 4px;
      }
      @media (max-width: 768px) {
        .vu-adm-card-host {
          width: 96vw !important;
          max-height: 92vh !important;
        }
        #vu-adm-inner {
          flex-direction: column;
          max-height: 92vh;
        }
        #vu-admin-sidebar {
          width: 100%;
          flex: 0 0 auto;
          flex-direction: row;
          overflow-x: auto;
          overflow-y: hidden;
          border-right: none;
          border-bottom: 1px solid #e2e8f0;
          padding: 8px;
          order: 2;
        }
        #vu-admin-sidebar .vu-side-item {
          width: auto !important;
          flex: 0 0 auto !important;
          white-space: nowrap !important;
          padding: 8px 11px !important;
          font-size: 12px !important;
        }
        #vu-admin-main {
          padding: 12px;
          order: 1;
          flex: 1 1 auto;
          min-height: 0;
        }
      }
    `;
    document.head.appendChild(st);
  };

  const addDownloadBtnOnce = () => {
    if (document.getElementById("vu-dl-btn")) return;
    const b = document.createElement("button");
    b.id = "vu-dl-btn";
    b.type = "button";
    b.textContent = "Baixar App";
    b.onclick = openDownloadPage;
    document.body.appendChild(b);
  };

  /* -------------------- RENDERIZADORES DAS ABAS EXTRAS DO ADMIN -------------------- */
  const renderRbacView = (container, modalScope) => {
    let selectedLogin = discoverUsers(modalScope)[0].login;
    let lastMsg = "";

    const draw = () => {
      const users = discoverUsers(modalScope);
      const active = users.find(u => u.login === selectedLogin) || users[0];
      const permSet = new Set(active.perms || []);

      const chips = users.map(u => {
        const sel = u.login === active.login;
        return `<button type="button" data-pick="${u.login}" style="padding:7px 12px;border-radius:8px;border:1px solid ${sel ? "#004899" : "#cbd5e1"};background:${sel ? "#004899" : "#fff"};color:${sel ? "#fff" : "#0f172a"};font-size:12px;font-weight:700;cursor:pointer;">${u.name} (${u.login})</button>`;
      }).join("");

      const sectorOpts = SECTORS.map(s => `<option value="${s}" ${active.sector === s ? "selected" : ""}>${s}</option>`).join("");

      const groupsHtml = PERMISSION_GROUPS.map(g => {
        const items = g.items.map(it =>
          `<label style="display:flex;align-items:center;gap:8px;padding:7px 10px;border-radius:8px;background:#f8fafc;border:1px solid #e2e8f0;font-size:12px;color:#1e293b;cursor:pointer;">` +
            `<input type="checkbox" class="vu-perm-cb" data-pid="${it.id}" ${permSet.has(it.id) ? "checked" : ""} style="width:15px;height:15px;accent-color:#004899;cursor:pointer;">` +
            `<span>${it.label}</span>` +
          `</label>`
        ).join("");
        return `<div style="padding:12px 14px;border-radius:12px;background:#fff;border:1px solid #cbd5e1;display:grid;gap:8px;"><div style="font-size:12.5px;font-weight:800;color:#002466;">${g.group}</div><div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(225px,1fr));gap:7px;">${items}</div></div>`;
      }).join("");

      container.innerHTML =
        `<div style="display:grid;gap:12px;color:#0f172a;padding-bottom:18px;">` +
          `<div style="position:sticky;top:0;z-index:5;padding:12px 14px;border-radius:12px;background:#eff6ff;border:1px solid #93c5fd;display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;">` +
            `<div>` +
              `<div style="font-size:14.5px;font-weight:800;color:#002466;">Gerenciar Login, Matr&iacute;cula, Setor &amp; Acessos</div>` +
              `<div style="font-size:12px;color:#334155;">Configure a pessoa e marque o que ela pode ou n&atilde;o fazer.</div>` +
            `</div>` +
            `<div style="display:flex;gap:8px;flex-wrap:wrap;">` +
              `<button type="button" id="vu-new-user-btn" style="padding:8px 12px;border-radius:8px;border:1px solid #004899;background:#fff;color:#004899;font-weight:800;font-size:12px;cursor:pointer;">+ Nova Pessoa</button>` +
              `<button type="button" id="vu-save-top-btn" style="padding:8px 16px;border-radius:8px;border:none;background:#16a34a;color:#fff;font-weight:800;font-size:12px;cursor:pointer;box-shadow:0 4px 12px rgba(22,163,74,.28);">Salvar Acessos</button>` +
            `</div>` +
          `</div>` +
          (lastMsg ? `<div style="padding:9px 12px;border-radius:8px;background:#dcfce7;border:1px solid #86efac;color:#166534;font-size:12px;font-weight:700;">${lastMsg}</div>` : "") +
          `<div style="padding:14px;border-radius:12px;background:#fff;border:1px solid #cbd5e1;display:grid;gap:12px;">` +
            `<div style="display:flex;gap:8px;flex-wrap:wrap;">${chips}</div>` +
            `<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:10px;">` +
              `<label style="display:grid;gap:4px;font-size:11.5px;font-weight:700;color:#334155;">Login<input id="vu-ed-login" type="text" value="${active.login}" style="padding:8px 10px;border-radius:8px;border:1px solid #cbd5e1;font-size:12.5px;color:#0f172a;"></label>` +
              `<label style="display:grid;gap:4px;font-size:11.5px;font-weight:700;color:#334155;">Nome Completo<input id="vu-ed-name" type="text" value="${active.name}" style="padding:8px 10px;border-radius:8px;border:1px solid #cbd5e1;font-size:12.5px;color:#0f172a;"></label>` +
              `<label style="display:grid;gap:4px;font-size:11.5px;font-weight:700;color:#334155;">Matr&iacute;cula<input id="vu-ed-mat" type="text" value="${active.matricula || ""}" placeholder="Ex: 104829" style="padding:8px 10px;border-radius:8px;border:1px solid #cbd5e1;font-size:12.5px;color:#0f172a;"></label>` +
              `<label style="display:grid;gap:4px;font-size:11.5px;font-weight:700;color:#334155;">Setor<select id="vu-ed-sector" style="padding:8px 10px;border-radius:8px;border:1px solid #cbd5e1;font-size:12.5px;color:#0f172a;background:#fff;">${sectorOpts}</select></label>` +
            `</div>` +
            `<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">` +
              `<span style="font-size:11.5px;font-weight:700;color:#475569;">Preencher modelo:</span>` +
              `<button type="button" data-pre="ADMIN" style="padding:4px 10px;border-radius:6px;border:1px solid #93c5fd;background:#eff6ff;color:#003399;font-size:11.5px;font-weight:700;cursor:pointer;">Admin</button>` +
              `<button type="button" data-pre="GESTOR" style="padding:4px 10px;border-radius:6px;border:1px solid #bae6fd;background:#f0f9ff;color:#0369a1;font-size:11.5px;font-weight:700;cursor:pointer;">Gestor</button>` +
              `<button type="button" data-pre="METROLOGISTA" style="padding:4px 10px;border-radius:6px;border:1px solid #cbd5e1;background:#f8fafc;color:#0f172a;font-size:11.5px;font-weight:700;cursor:pointer;">Metrologista</button>` +
              `<button type="button" data-pre="OPERADOR" style="padding:4px 10px;border-radius:6px;border:1px solid #e2e8f0;background:#fff;color:#475569;font-size:11.5px;font-weight:700;cursor:pointer;">Operador</button>` +
            `</div>` +
          `</div>` +
          groupsHtml +
          `<div style="display:flex;justify-content:flex-end;">` +
            `<button type="button" id="vu-save-bottom-btn" style="padding:10px 20px;border-radius:8px;border:none;background:#16a34a;color:#fff;font-weight:800;font-size:13px;cursor:pointer;">Salvar Acessos da Pessoa</button>` +
          `</div>` +
        `</div>`;

      const doSave = () => {
        const lg = String(container.querySelector("#vu-ed-login").value || "").trim().toLowerCase();
        const nm = String(container.querySelector("#vu-ed-name").value || "").trim();
        const mt = String(container.querySelector("#vu-ed-mat").value || "").trim();
        const sc = String(container.querySelector("#vu-ed-sector").value || "Metrologia / Turbo");
        if (!lg) return;
        const checked = Array.from(container.querySelectorAll(".vu-perm-cb:checked")).map(cb => cb.getAttribute("data-pid"));
        const all = loadProfiles();
        all[lg] = { login: lg, name: nm || lg, matricula: mt, sector: sc, role: checked.length === ALL_PERM_IDS.length ? "ADMIN" : "CUSTOM", perms: checked };
        saveProfiles(all);
        pushAudit("Hierarquia Atualizada", `${nm || lg} (${lg}) | Mat: ${mt || "-"} | Setor: ${sc} | ${checked.length} permiss\u00f5es`);
        selectedLogin = lg;
        lastMsg = `Salvo! ${nm || lg} (${lg}) \u2022 Matr\u00edcula: ${mt || "\u2014"} \u2022 Setor: ${sc} \u2022 ${checked.length} acessos ativos.`;
        draw();
      };

      container.querySelector("#vu-save-top-btn").onclick = doSave;
      container.querySelector("#vu-save-bottom-btn").onclick = doSave;
      container.querySelectorAll("[data-pick]").forEach(b => {
        b.onclick = () => { selectedLogin = b.getAttribute("data-pick"); lastMsg = ""; draw(); };
      });
      container.querySelectorAll("[data-pre]").forEach(b => {
        b.onclick = () => {
          const set = new Set(PRESET_PERMS[b.getAttribute("data-pre")] || []);
          container.querySelectorAll(".vu-perm-cb").forEach(cb => { cb.checked = set.has(cb.getAttribute("data-pid")); });
        };
      });
      container.querySelector("#vu-new-user-btn").onclick = () => {
        const nl = prompt("Login da nova pessoa (ex: lucas):");
        if (!nl) return;
        const clean = nl.trim().toLowerCase();
        const nm = prompt("Nome completo (ex: Lucas Galbe):") || clean;
        const mt = prompt("Matr\u00edcula (opcional):") || "";
        const all = loadProfiles();
        all[clean] = { login: clean, name: nm.trim(), matricula: mt.trim(), sector: "Metrologia / Turbo", role: "OPERADOR", perms: PRESET_PERMS.OPERADOR };
        saveProfiles(all);
        pushAudit("Pessoa Adicionada", `${nm.trim()} (${clean})`);
        selectedLogin = clean;
        lastMsg = `Pessoa ${nm.trim()} criada. Marque os acessos e clique em Salvar Acessos.`;
        draw();
      };
    };
    draw();
  };

  const renderExtraTabView = (tabId, container, modalScope) => {
    const items = readLiveInstruments();
    const totalCount = items.length || 441;

    if (tabId === "admTabRbac") {
      renderRbacView(container, modalScope);
      return;
    }

    if (tabId === "admTabBatchDraft") {
      container.innerHTML =
        `<div style="display:grid;gap:12px;color:#0f172a;">` +
          `<div style="padding:14px;border-radius:12px;background:#ecfeff;border:1px solid #a5f3fc;"><div style="font-size:15px;font-weight:800;color:#155e75;">&#128230; Lote &amp; Romaneio Externo</div><div style="font-size:12.5px;color:#334155;">Monte lotes de envio para laborat&oacute;rios acreditados RBC/Inmetro e emita romaneio de sa&iacute;da.</div></div>` +
          `<div style="padding:14px;border-radius:12px;background:#fff;border:1px solid #cbd5e1;display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:10px;">` +
            `<label style="display:grid;gap:4px;font-size:11.5px;font-weight:700;">Laborat&oacute;rio Destino<input id="vu-batch-lab" placeholder="Ex: Lab Calibra\u00e7\u00e3o RBC" style="padding:8px;border-radius:8px;border:1px solid #cbd5e1;"></label>` +
            `<label style="display:grid;gap:4px;font-size:11.5px;font-weight:700;">N&ordm; RPS / NF<input id="vu-batch-nf" placeholder="Ex: NF-2026-084" style="padding:8px;border-radius:8px;border:1px solid #cbd5e1;"></label>` +
            `<label style="display:grid;gap:4px;font-size:11.5px;font-weight:700;">C&oacute;digos dos Instrumentos<input id="vu-batch-codes" placeholder="Ex: AC422294, AC407781" style="padding:8px;border-radius:8px;border:1px solid #cbd5e1;"></label>` +
          `</div>` +
          `<div style="display:flex;gap:8px;justify-content:flex-end;">` +
            `<button type="button" id="vu-batch-print" style="padding:9px 16px;border-radius:8px;border:none;background:#0891b2;color:#fff;font-weight:800;font-size:12.5px;cursor:pointer;">Gerar Romaneio para Impress&atilde;o</button>` +
          `</div>` +
          `<div id="vu-batch-out" style="font-size:12px;color:#15803d;font-weight:700;"></div>` +
        `</div>`;
      container.querySelector("#vu-batch-print").onclick = () => {
        const lab = container.querySelector("#vu-batch-lab").value || "Laborat\u00f3rio Externo";
        const nf = container.querySelector("#vu-batch-nf").value || "S/N";
        const codes = container.querySelector("#vu-batch-codes").value || "Lista selecionada";
        pushAudit("Romaneio Gerado", `Lab: ${lab} | NF: ${nf} | Itens: ${codes}`);
        container.querySelector("#vu-batch-out").textContent = `Romaneio registrado (${lab} \u2022 ${nf}). Abrindo impress\u00e3o...`;
        const w = window.open("", "_blank");
        if (w) {
          w.document.write(`<html><head><title>Romaneio Voith</title></head><body style="font-family:sans-serif;padding:24px;"><h2>VOITH TURBO &mdash; Romaneio de Calibra&ccedil;&atilde;o Externa</h2><p><strong>Laborat&oacute;rio:</strong> ${lab}<br><strong>RPS / NF:</strong> ${nf}<br><strong>Data:</strong> ${new Date().toLocaleDateString("pt-BR")}</p><hr><p><strong>Instrumentos:</strong> ${codes}</p><script>window.print();<\/script></body></html>`);
          w.document.close();
        }
      };
      return;
    }

    if (tabId === "admTabDueWindow") {
      container.innerHTML =
        `<div style="display:grid;gap:12px;color:#0f172a;">` +
          `<div style="padding:14px;border-radius:12px;background:#fff1f2;border:1px solid #fecdd3;"><div style="font-size:15px;font-weight:800;color:#9f1239;">&#9203; Vencimentos Programados (7 / 15 / 30 / 60 dias)</div><div style="font-size:12.5px;color:#475569;">Acompanhamento preventivo da frota (${totalCount} instrumentos) para evitar bloqueio em auditoria.</div></div>` +
          `<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(145px,1fr));gap:10px;">` +
            `<div style="padding:14px;border-radius:10px;background:#fff;border:1px solid #fecdd3;border-top:4px solid #e11d48;"><div style="font-size:11px;font-weight:800;color:#e11d48;">CR&Iacute;TICO &bull; 7 DIAS</div><div style="font-size:20px;font-weight:900;margin-top:4px;">A&ccedil;&atilde;o Imediata</div><div style="font-size:11.5px;color:#64748b;">Priorizar recolhimento</div></div>` +
            `<div style="padding:14px;border-radius:10px;background:#fff;border:1px solid #fed7aa;border-top:4px solid #ea580c;"><div style="font-size:11px;font-weight:800;color:#ea580c;">ALERTA &bull; 15 DIAS</div><div style="font-size:20px;font-weight:900;margin-top:4px;">Programar Lote</div><div style="font-size:11.5px;color:#64748b;">SLA m&eacute;dio lab: 15d</div></div>` +
            `<div style="padding:14px;border-radius:10px;background:#fff;border:1px solid #fde68a;border-top:4px solid #d97706;"><div style="font-size:11px;font-weight:800;color:#d97706;">RADAR &bull; 30 DIAS</div><div style="font-size:20px;font-weight:900;margin-top:4px;">Pr&oacute;ximo M&ecirc;s</div><div style="font-size:11.5px;color:#64748b;">Avisar respons&aacute;veis</div></div>` +
            `<div style="padding:14px;border-radius:10px;background:#fff;border:1px solid #bfdbfe;border-top:4px solid #2563eb;"><div style="font-size:11px;font-weight:800;color:#2563eb;">PREVIS&Atilde;O &bull; 60 DIAS</div><div style="font-size:20px;font-weight:900;margin-top:4px;">Planejamento</div><div style="font-size:11.5px;color:#64748b;">Or&ccedil;amento de calibra&ccedil;&atilde;o</div></div>` +
          `</div>` +
        `</div>`;
      return;
    }

    if (tabId === "admTabHolderPend") {
      const profiles = discoverUsers(modalScope);
      const rows = profiles.map(u => `<div style="display:flex;justify-content:space-between;align-items:center;padding:10px 12px;border-radius:10px;background:#fff;border:1px solid #cbd5e1;"><div><strong>${u.name}</strong> <span style="color:#64748b;font-size:12px;">(${u.login})</span><div style="font-size:11.5px;color:#475569;">Setor: ${u.sector} &bull; Matr&iacute;cula: ${u.matricula || "\u2014"}</div></div><span style="padding:4px 10px;border-radius:999px;background:#f0fdfa;color:#0f766e;font-size:11.5px;font-weight:700;border:1px solid #99f6e4;">Regular / Sem Atrasos</span></div>`).join("");
      container.innerHTML =
        `<div style="display:grid;gap:12px;color:#0f172a;">` +
          `<div style="padding:14px;border-radius:12px;background:#f0fdfa;border:1px solid #99f6e4;"><div style="font-size:15px;font-weight:800;color:#115e59;">&#128119; Pend&ecirc;ncias por Colaborador</div><div style="font-size:12.5px;color:#334155;">Controle de cautelas ativas e devolu&ccedil;&otilde;es pendentes por respons&aacute;vel.</div></div>` +
          `<div style="display:grid;gap:8px;">${rows}</div>` +
        `</div>`;
      return;
    }

    if (tabId === "admTabSlaInline") {
      container.innerHTML =
        `<div style="display:grid;gap:12px;color:#0f172a;">` +
          `<div style="padding:14px;border-radius:12px;background:#eef2ff;border:1px solid #c7d2fe;"><div style="font-size:15px;font-weight:800;color:#3730a3;">&#128202; SLA, Custos &amp; Deriva Metrol&oacute;gica</div><div style="font-size:12.5px;color:#334155;">Indicadores de desempenho de laborat&oacute;rios externos, prazo m&eacute;dio e rastreabilidade.</div></div>` +
          `<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:10px;">` +
            `<div style="padding:14px;border-radius:10px;background:#fff;border:1px solid #cbd5e1;"><div style="font-size:11px;font-weight:800;color:#4f46e5;">META SLA LABORAT&Oacute;RIO</div><div style="font-size:22px;font-weight:900;margin-top:4px;">15 dias</div><div style="font-size:11.5px;color:#64748b;">Prazo contratual m&aacute;ximo</div></div>` +
            `<div style="padding:14px;border-radius:10px;background:#fff;border:1px solid #cbd5e1;"><div style="font-size:11px;font-weight:800;color:#0284c7;">FROTA MONITORADA</div><div style="font-size:22px;font-weight:900;margin-top:4px;">${totalCount} itens</div><div style="font-size:11.5px;color:#64748b;">Voith Turbo &bull; 9 setores</div></div>` +
            `<div style="padding:14px;border-radius:10px;background:#fff;border:1px solid #cbd5e1;"><div style="font-size:11px;font-weight:800;color:#16a34a;">CONFORMIDADE ISO 9001</div><div style="font-size:22px;font-weight:900;margin-top:4px;">Ativa</div><div style="font-size:11.5px;color:#64748b;">Certificados e hist&oacute;rico em nuvem</div></div>` +
          `</div>` +
        `</div>`;
      return;
    }

    if (tabId === "admTabAudit") {
      const logs = loadAudit();
      const logRows = logs.length
        ? logs.map(l => `<div style="padding:8px 10px;border-radius:8px;background:#fff;border:1px solid #e2e8f0;font-size:12px;"><strong>${l.at}</strong> &mdash; <span style="color:#004899;font-weight:700;">${l.action}</span>: ${l.detail}</div>`).join("")
        : `<div style="padding:12px;border-radius:8px;background:#f8fafc;border:1px solid #e2e8f0;font-size:12px;color:#64748b;">Nenhuma altera&ccedil;&atilde;o registrada nesta sess&atilde;o ainda. Altera&ccedil;&otilde;es de hierarquia, cautela em massa e romaneios aparecem aqui automaticamente.</div>`;
      container.innerHTML =
        `<div style="display:grid;gap:12px;color:#0f172a;">` +
          `<div style="padding:14px;border-radius:12px;background:#f0f9ff;border:1px solid #bae6fd;display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;"><div><div style="font-size:15px;font-weight:800;color:#075985;">&#128737; Auditoria &amp; Governan&ccedil;a</div><div style="font-size:12.5px;color:#334155;">Trilha de auditoria para altera&ccedil;&otilde;es de acessos, permiss&otilde;es e movimenta&ccedil;&otilde;es.</div></div><button type="button" id="vu-exp-audit" style="padding:7px 12px;border-radius:8px;border:1px solid #0284c7;background:#fff;color:#0284c7;font-weight:800;font-size:12px;cursor:pointer;">Exportar CSV</button></div>` +
          `<div style="display:grid;gap:6px;">${logRows}</div>` +
        `</div>`;
      container.querySelector("#vu-exp-audit").onclick = () => {
        const csv = "Data;Acao;Detalhes\n" + loadAudit().map(l => `"${l.at}";"${l.action}";"${l.detail}"`).join("\n");
        const a = document.createElement("a");
        a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8;" }));
        a.download = "auditoria-voith-metrologia.csv";
        a.click();
      };
      return;
    }

    if (tabId === "admTabSplit") {
      const ver = (window.VOITH_CONFIG && window.VOITH_CONFIG.APP_VERSION) || "16.25.0";
      container.innerHTML =
        `<div style="display:grid;gap:12px;color:#0f172a;">` +
          `<div style="padding:14px;border-radius:12px;background:#ecfdf5;border:1px solid #a7f3d0;"><div style="font-size:15px;font-weight:800;color:#065f46;">&#129513; Modulariza&ccedil;&atilde;o &amp; Arquitetura HTML</div><div style="font-size:12.5px;color:#334155;">Status dos m&oacute;dulos carregados na aplica&ccedil;&atilde;o (Vers&atilde;o ${ver}).</div></div>` +
          `<div style="display:grid;gap:8px;font-size:12.5px;">` +
            `<div style="padding:10px 12px;border-radius:8px;background:#fff;border:1px solid #cbd5e1;"><strong>index.html</strong> &mdash; Cockpit principal + Supabase + Realtime</div>` +
            `<div style="padding:10px 12px;border-radius:8px;background:#fff;border:1px solid #cbd5e1;"><strong>modules/voith-upgrade-suite.js</strong> &mdash; Sidebar Admin, RBAC, Busca Parcial, Cautela em Massa &amp; Downloads</div>` +
            `<div style="padding:10px 12px;border-radius:8px;background:#fff;border:1px solid #cbd5e1;"><strong>app.js / cloud.js / db.js / views.js</strong> &mdash; M&oacute;dulos preparados para separa&ccedil;&atilde;o incremental</div>` +
          `</div>` +
        `</div>`;
    }
  };

  /* -------------------- SIDEBAR DO MODAL ADMINISTRATIVO -------------------- */
  const upgradeAdminModal = () => {
    if (document.getElementById("vu-adm-inner")) return;

    const titleEl = Array.from(document.querySelectorAll("h1, h2, h3, h4, span, p, div")).find((el) => {
      if (!isVisible(el)) return false;
      const txt = String(el.textContent || "").trim();
      if (!txt.includes("Painel Administrativo (Voith)") || txt.length > 80) return false;
      return !Array.from(el.children).some(ch => String(ch.textContent || "").includes("Painel Administrativo (Voith)"));
    });
    if (!titleEl) return;

    let modalCard = titleEl.parentElement;
    while (modalCard && modalCard !== document.body && modalCard !== document.documentElement) {
      const txt = String(modalCard.textContent || "");
      if (txt.includes("Usu\u00e1rios & Logins") && txt.includes("OTA & Telemetria")) break;
      modalCard = modalCard.parentElement;
    }

    if (!modalCard || modalCard === document.body || modalCard === document.documentElement) return;
    if (modalCard.dataset.vuSidebarDone === "1") return;

    const cardTxt = String(modalCard.textContent || "");
    if (
      cardTxt.includes("Monitoramento de Frota") ||
      cardTxt.includes("WORKSPACES") ||
      cardTxt.includes("Command Center") ||
      modalCard.classList.contains("inset-0")
    ) {
      return;
    }

    modalCard.dataset.vuSidebarDone = "1";
    modalCard.classList.add("vu-adm-card-host");
    pushBrowserHistory();

    const nativeTabBtns = Array.from(modalCard.querySelectorAll("button, [role=tab]")).filter(btn => {
      const t = String(btn.textContent || "").replace(/\s+/g, " ").trim();
      return /^(Usu\u00e1rios & Logins|Locais & Setores Oficiais|Risco & SLA Lab|OTA & Telemetria|Tipos de Login & Hierarquia)$/i.test(t);
    });
    const origTabBar = nativeTabBtns[0] ? nativeTabBtns[0].parentElement : null;

    const inner = document.createElement("div");
    inner.id = "vu-adm-inner";

    const sidebar = document.createElement("aside");
    sidebar.id = "vu-admin-sidebar";

    const mainCol = document.createElement("div");
    mainCol.id = "vu-admin-main";

    const scrollArea = document.createElement("div");
    scrollArea.id = "vu-admin-scroll";

    const customView = document.createElement("div");
    customView.id = "vu-custom-tab-view";
    customView.style.display = "none";

    let darkHeader = titleEl;
    while (darkHeader.parentElement && darkHeader.parentElement !== modalCard) {
      darkHeader = darkHeader.parentElement;
    }

    const existingChildren = Array.from(modalCard.children);
    modalCard.innerHTML = "";
    inner.appendChild(sidebar);
    inner.appendChild(mainCol);
    modalCard.appendChild(inner);

    const nativeBodyBlocks = [];
    existingChildren.forEach((ch) => {
      if (ch === darkHeader) {
        ch.style.borderRadius = "10px";
        ch.style.flexShrink = "0";
        mainCol.appendChild(ch);
      } else {
        scrollArea.appendChild(ch);
        nativeBodyBlocks.push(ch);
      }
    });
    scrollArea.appendChild(customView);
    mainCol.appendChild(scrollArea);

    const setActiveSideBtn = (activeBtn) => {
      sidebar.querySelectorAll(".vu-side-item").forEach(b => b.classList.remove("vu-active"));
      if (activeBtn) activeBtn.classList.add("vu-active");
    };

    const showNativeMode = (btn) => {
      customView.style.display = "none";
      nativeBodyBlocks.forEach(b => { if (b !== origTabBar) b.style.display = ""; });
      setActiveSideBtn(btn);
      scrollArea.scrollTop = 0;
    };

    const showCustomMode = (tabId, btn) => {
      nativeBodyBlocks.forEach(b => { b.style.display = "none"; });
      customView.style.display = "block";
      setActiveSideBtn(btn);
      renderExtraTabView(tabId, customView, modalCard);
      scrollArea.scrollTop = 0;
    };

    let rbacNativeBtn = null;
    nativeTabBtns.forEach((btn, idx) => {
      const txt = String(btn.textContent || "").replace(/\s+/g, " ").trim();
      btn.classList.add("vu-side-item");
      sidebar.appendChild(btn);

      if (/hierarquia|tipos de login/i.test(txt)) {
        rbacNativeBtn = btn;
        btn.id = "admTabRbac";
        btn.addEventListener("click", (ev) => {
          ev.preventDefault();
          ev.stopPropagation();
          showCustomMode("admTabRbac", btn);
        }, true);
      } else {
        if (idx === 0) btn.classList.add("vu-active");
        btn.addEventListener("click", () => showNativeMode(btn));
      }
    });

    if (origTabBar && origTabBar !== modalCard && origTabBar !== scrollArea && !origTabBar.querySelector("input, table, form")) {
      origTabBar.style.display = "none";
    }

    const extraTabs = [
      { id: "admTabBatchDraft", html: "&#128230; Lote &amp; Romaneio Externo", color: "#0891b2" },
      { id: "admTabDueWindow", html: "&#9203; Vencimentos (7/15/30/60d)", color: "#e11d48" },
      { id: "admTabHolderPend", html: "&#128119; Pend&ecirc;ncias Colaborador", color: "#0d9488" },
      { id: "admTabRbac", html: "&#128274; Tipos de Login &amp; Hierarquia", color: "#d97706" },
      { id: "admTabSlaInline", html: "&#128202; SLA, Custos &amp; Deriva", color: "#4f46e5" },
      { id: "admTabAudit", html: "&#128737; Auditoria &amp; Governan&ccedil;a", color: "#0284c7" },
      { id: "admTabSplit", html: "&#129513; Modularizar HTML", color: "#059669" }
    ];

    extraTabs.forEach((t) => {
      if (t.id === "admTabRbac" && rbacNativeBtn) return;
      const b = document.createElement("button");
      b.type = "button";
      b.id = t.id;
      b.className = "vu-side-item";
      b.innerHTML = `<span style="color:${t.color};font-weight:700;">${t.html}</span>`;
      b.addEventListener("click", () => showCustomMode(t.id, b));
      sidebar.appendChild(b);
    });
  };

  /* -------------------- AGENDAMENTO LEVE (SEM LOOP) -------------------- */
  let uiTimer = null;
  const ensureInternalCalibOption = () => {
    document.querySelectorAll("select").forEach((sel) => {
      if (sel.id === "vu-bulk-motivo") return;
      const opts = Array.from(sel.options || []);
      const isMotivo = opts.some((o) => /emprestimo operacional|calibracao externa|encaminhado para reparo/.test(norm(o.textContent)));
      if (!isMotivo) return;
      if (opts.some((o) => norm(o.textContent).includes("calibracao interna"))) return;
      const opt = document.createElement("option");
      opt.value = "Calibra\u00e7\u00e3o interna";
      opt.textContent = "Calibra\u00e7\u00e3o interna";
      const ref = opts.find((o) => norm(o.textContent).includes("calibracao externa"));
      if (ref && ref.nextSibling) sel.insertBefore(opt, ref.nextSibling);
      else sel.appendChild(opt);
    });
  };

  const runUiPass = () => {
    upgradeAdminModal();
    enhancePartialCodeSearch();
    injectBulkCustodyButton();
    updateInventoryBulkBar();
    ensureInternalCalibOption();
  };

  const scheduleUiPass = (delay = 140) => {
    if (uiTimer) return;
    uiTimer = setTimeout(() => {
      uiTimer = null;
      runUiPass();
    }, delay);
  };

  const boot = () => {
    ensureStyles();
    addDownloadBtnOnce();
    scheduleUiPass(200);

    document.addEventListener("click", () => {
      scheduleUiPass(120);
      setTimeout(() => scheduleUiPass(320), 320);
    }, true);

    document.addEventListener("change", (ev) => {
      if (ev.target && ev.target.type === "checkbox") {
        setTimeout(updateInventoryBulkBar, 30);
      }
    }, true);

    window.addEventListener("hashchange", () => scheduleUiPass(150));

    const obs = new (window.__VoithSharedObserver || MutationObserver)((mutations) => {
      for (let i = 0; i < mutations.length; i++) {
        const tgt = mutations[i].target;
        if (tgt && tgt.id && tgt.id.startsWith("vu-")) continue;
        scheduleUiPass(160);
        break;
      }
    });
    obs.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["class", "hidden"] });
  };

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot);
  else boot();

  window.VoithUpgrade = Object.assign({
    loadSessionProfile: () => {},
    setPendingMutations: () => {}
  }, window.VoithUpgrade || {}, {
    openDownloadPage,
    focusLoginScreen: focusLogin,
    openBulkCustody: () => openBulkCustodyModal([]),
    getUserProfiles: () => loadProfiles()
  });
})();



/* VOITH_SMART_RANGE_SEARCH_V1_START */
(() => {
  "use strict";

  const norm = (s) => String(s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();

  const isVisible = (el) => {
    if (!el || !el.isConnected) return false;
    const cs = window.getComputedStyle(el);
    if (cs.display === "none" || cs.visibility === "hidden" || cs.opacity === "0") return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  };

  const setInputVal = (el, val) => {
    if (!el) return;
    const desc = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value");
    if (desc && desc.set) desc.set.call(el, String(val));
    else el.value = String(val);
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
  };

  const parseNum = (v) => {
    if (v === null || v === undefined || v === "") return null;
    if (typeof v === "number") return Number.isFinite(v) ? v : null;
    const cleaned = String(v).trim().replace(/\s+/g, "").replace(",", ".");
    if (!/^-?\d+(?:\.\d+)?$/.test(cleaned)) return null;
    const n = parseFloat(cleaned);
    return Number.isFinite(n) ? n : null;
  };

  const parseRangeFromText = (txt) => {
    const s = String(txt || "");
    if (!s) return { min: null, max: null };
    const noDates = s.replace(/\b\d{1,2}\/\d{1,2}\/\d{2,4}\b/g, " ");
    const m = noDates.match(/(-?\d+(?:[.,]\d+)?)\s*(?:~|\u2013|\u2014|-|\ba\b|\bat[\u00e9e]\b)\s*(-?\d+(?:[.,]\d+)?)/i);
    if (m) {
      const a = parseNum(m[1]);
      const b = parseNum(m[2]);
      if (a !== null && b !== null) {
        return { min: Math.min(a, b), max: Math.max(a, b) };
      }
    }
    return { min: null, max: null };
  };

  /* -------------------- CAPTURA DE INSTRUMENTOS COM FAIXA MIN/MAX -------------------- */
  let fetchedPool = [];
  let cacheItems = [];
  let lastScanAt = 0;

  const normalizeRecord = (obj) => {
    if (!obj || typeof obj !== "object") return null;
    const code = String(
      obj.code || obj.codigo || obj.cod || obj.tag || obj.patrimonio || obj.instrument_code || ""
    ).trim();
    if (!code || code.length < 3 || code.length > 35 || /^\d{2}:\d{2}/.test(code)) return null;

    const name = String(
      obj.name || obj.instrumento || obj.descricao || obj.description || obj.desc || obj.nome || obj.equipamento || obj.tipo || ""
    ).trim();
    const sector = String(obj.sector || obj.setor || obj.area || "").trim();
    const local = String(obj.local || obj.armario || obj.location || obj.localizacao || obj.posse || "").trim();
    const resp = String(obj.responsavel || obj.responsible || obj.tecnico || obj.owner || obj.holder || "").trim();
    const status = String(obj.status || obj.situacao || "").trim();
    const unit = String(obj.unidade || obj.unit || obj.un || obj.medida_un || "").trim();

    let min = null;
    let max = null;
    const minKeys = ["faixa_min", "faixaMin", "faixa_inicial", "faixaInicial", "min", "minimo", "range_min", "rangeMin", "cap_min", "medida_min", "faixaMinima"];
    const maxKeys = ["faixa_max", "faixaMax", "faixa_final", "faixaFinal", "max", "maximo", "range_max", "rangeMax", "cap_max", "medida_max", "faixaMaxima"];

    for (let i = 0; i < minKeys.length; i++) {
      const n = parseNum(obj[minKeys[i]]);
      if (n !== null) { min = n; break; }
    }
    for (let i = 0; i < maxKeys.length; i++) {
      const n = parseNum(obj[maxKeys[i]]);
      if (n !== null) { max = n; break; }
    }

    const rangeStr = String(
      obj.faixa || obj.range || obj.capacidade || obj.capacity || obj.escala || obj.medida || obj.faixa_medicao || ""
    ).trim();

    if (min === null || max === null) {
      const parsed = parseRangeFromText(rangeStr || name);
      if (min === null) min = parsed.min;
      if (max === null) max = parsed.max;
    }

    if (min !== null && max !== null && min > max) {
      const tmp = min;
      min = max;
      max = tmp;
    }

    const rangeLabel =
      min !== null && max !== null
        ? `${String(min).replace(".", ",")} ~ ${String(max).replace(".", ",")}${unit ? " " + unit : ""}`
        : rangeStr;

    return { code, name, sector, local, resp, status, unit, min, max, rangeLabel };
  };

  const mergeRecords = (arr, map) => {
    if (!Array.isArray(arr) || arr.length < 2) return;
    for (let i = 0; i < arr.length; i++) {
      const rec = normalizeRecord(arr[i]);
      if (!rec) continue;
      const key = rec.code.toUpperCase();
      const prev = map.get(key);
      if (!prev) {
        map.set(key, rec);
      } else {
        map.set(key, {
          code: prev.code || rec.code,
          name: prev.name || rec.name,
          sector: prev.sector || rec.sector,
          local: prev.local || rec.local,
          resp: prev.resp || rec.resp,
          status: prev.status || rec.status,
          unit: prev.unit || rec.unit,
          min: prev.min !== null ? prev.min : rec.min,
          max: prev.max !== null ? prev.max : rec.max,
          rangeLabel: prev.rangeLabel || rec.rangeLabel
        });
      }
    }
  };

  // Intercepta respostas JSON do Supabase de forma passiva para manter a frota completa com faixas
  if (!window.__vuSmartFetchWrapped && typeof window.fetch === "function") {
    window.__vuSmartFetchWrapped = true;
    const origFetch = window.fetch.bind(window);
    window.fetch = function (...args) {
      const p = origFetch(...args);
      try {
        const reqUrl = typeof args[0] === "string" ? args[0] : (args[0] && args[0].url) || "";
        if (reqUrl.includes("/rest/v1/") && !reqUrl.includes("audit_logs")) {
          p.then((res) => {
            if (!res || !res.ok) return;
            const ct = String(res.headers && res.headers.get("content-type") || "");
            if (!ct.includes("json")) return;
            res.clone().json().then((data) => {
              if (Array.isArray(data) && data.length >= 5 && typeof data[0] === "object") {
                const probe = normalizeRecord(data[0]);
                if (probe) {
                  fetchedPool = data;
                  lastScanAt = 0;
                }
              }
            }).catch(() => {});
          }).catch(() => {});
        }
      } catch (_) {}
      return p;
    };
  }

  const getAllInstrumentsWithRange = () => {
    const now = Date.now();
    if (cacheItems.length >= 10 && now - lastScanAt < 4000) return cacheItems;

    const map = new Map();
    if (fetchedPool.length) mergeRecords(fetchedPool, map);

    [
      window.instruments,
      window.ITEMS,
      window.allInstruments,
      window.DATA,
      window.db && window.db.instruments,
      window.state && window.state.instruments,
      window.state && window.state.items,
      window.appState && window.appState.instruments
    ].forEach((src) => mergeRecords(src, map));

    try {
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i) || "";
        if (/voith_detailed_user|voith_admin_audit/i.test(k)) continue;
        const raw = localStorage.getItem(k);
        if (!raw || raw.length < 40 || (raw[0] !== "[" && raw[0] !== "{")) continue;
        try {
          const parsed = JSON.parse(raw);
          if (Array.isArray(parsed)) mergeRecords(parsed, map);
          else if (parsed && typeof parsed === "object") {
            ["instruments", "items", "data", "list", "rows", "frota", "equipamentos"].forEach((sub) => {
              if (Array.isArray(parsed[sub])) mergeRecords(parsed[sub], map);
            });
          }
        } catch (_) {}
      }
    } catch (_) {}

    if (map.size < 10) {
      try {
        const keys = Object.keys(window);
        for (let i = 0; i < keys.length; i++) {
          const k = keys[i];
          if (/^(webkit|moz|on|CSS|HTML|SVG|DOM|Intl|WebGL|Audio|Media|Performance|Navigator)/i.test(k)) continue;
          let v;
          try { v = window[k]; } catch (_) { continue; }
          if (Array.isArray(v) && v.length >= 10 && v[0] && typeof v[0] === "object") {
            mergeRecords(v, map);
          }
        }
      } catch (_) {}
    }

    // Fallback: extrai tambem da tabela visivel do Inventario (incluindo "Faixa: 20 ~ 120")
    document.querySelectorAll("table tbody tr").forEach((tr) => {
      const rowTxt = String(tr.textContent || "");
      const cm = rowTxt.match(/\b([A-Z]{1,4}\d{4,}[A-Z0-9-]*)\b/);
      if (!cm) return;
      const code = cm[1];
      const key = code.toUpperCase();
      const fm = rowTxt.match(/Faixa:\s*([^\n]+)/i);
      const parsed = parseRangeFromText(fm ? fm[1] : "");
      const tds = Array.from(tr.querySelectorAll("td"));
      const existing = map.get(key);
      if (!existing) {
        const nameTxt = String((tds[2] && tds[2].textContent) || "").replace(/Faixa:.*$/i, "").replace(/\s+/g, " ").trim();
        const sectorTxt = String((tds[3] && tds[3].textContent) || "").replace(/\s+/g, " ").trim();
        const localTxt = String((tds[4] && tds[4].textContent) || "").replace(/\s+/g, " ").trim();
        map.set(key, {
          code,
          name: nameTxt,
          sector: sectorTxt,
          local: localTxt,
          resp: "",
          status: "",
          unit: "",
          min: parsed.min,
          max: parsed.max,
          rangeLabel: parsed.min !== null && parsed.max !== null ? `${parsed.min} ~ ${parsed.max}` : ""
        });
      } else if (existing.min === null && parsed.min !== null) {
        existing.min = parsed.min;
        existing.max = parsed.max;
        existing.rangeLabel = `${parsed.min} ~ ${parsed.max}`;
      }
    });

    if (map.size > 0) {
      cacheItems = Array.from(map.values());
      lastScanAt = now;
    }
    return cacheItems;
  };

  /* -------------------- PARSER DE CONSULTA POR MEDIDA / FAIXA -------------------- */
  const STOPWORDS = new Set([
    "de", "da", "do", "das", "dos", "que", "meca", "medir", "mede", "medida", "medidas",
    "com", "uma", "um", "uns", "umas", "para", "pra", "ate", "entre", "faixa", "escala",
    "capacidade", "especifica", "especifico", "em", "no", "na", "nos", "nas", "por",
    "a", "e", "o", "os", "as", "ou", "ao", "aos", "alcance", "intervalo", "valor", "valores", "tipo"
  ]);

  const LOCATION_PREFIXES = new Set([
    "armario", "bancada", "prateleira", "gaveta", "setor", "sala", "box", "cc", "nf", "rps", "lote", "dia", "dias", "mes", "meses"
  ]);

  const UNIT_REGEX = /\b(n\s*\.?\s*m|nm|kgf\s*\.?\s*m|kgf\s*\.?\s*cm|kgf|lbf\s*\.?\s*ft|lbf\s*\.?\s*pol|lbf|mm|cm|pol|polegadas?|in|bar|psi|mpa|kpa|graus?|v|kv|mv|ma|ohm|kg|mg|ml)\b/gi;

  const detectUnitCategory = (qNorm) => {
    if (/\b(n\s*\.?\s*m|nm|kgf\s*\.?\s*m|kgf\s*\.?\s*cm|lbf)\b/i.test(qNorm)) return "torque";
    if (/\b(mm|cm|pol|polegadas?|in)\b/i.test(qNorm)) return "dim";
    if (/\b(bar|psi|mpa|kpa)\b/i.test(qNorm)) return "press";
    if (/\b(graus?|celsius|temp)\b/i.test(qNorm)) return "temp";
    return "";
  };

  const parseSmartRangeQuery = (rawQuery) => {
    const raw = String(rawQuery || "").trim();
    if (raw.length < 3) return null;

    // Ignora codigos puros (ex: 9981, AC409981)
    if (/^[a-z]{0,4}\d{3,}$/i.test(raw.replace(/\s+/g, ""))) return null;

    let q = norm(raw);
    // Remove datas para nao confundir com medidas
    q = q.replace(/\b\d{1,2}\/\d{1,2}\/\d{2,4}\b/g, " ");

    const unitCat = detectUnitCategory(q);
    const hasUnit = Boolean(unitCat) || UNIT_REGEX.test(q);
    UNIT_REGEX.lastIndex = 0;

    const hasMeasureCue = /\b(meca|medir|mede|medida|faixa|escala|capacidade|ate|entre)\b/.test(q);

    let mode = null;
    let reqMin = null;
    let reqMax = null;
    let reqVal = null;
    let cleaned = q;

    // 1. Tenta detectar intervalo (ex: "200 a 500", "200-500", "200 ~ 500", "entre 200 e 500")
    const rangeMatch = q.match(/(?:^|[\s(])(-?\d+(?:[.,]\d+)?)\s*(?:a|ate|~|-|\u2013|\u2014|\be\b)\s*(-?\d+(?:[.,]\d+)?)(?=$|[\s),.;a-z])/i);
    if (rangeMatch) {
      const a = parseNum(rangeMatch[1]);
      const b = parseNum(rangeMatch[2]);
      if (a !== null && b !== null) {
        mode = "range";
        reqMin = Math.min(a, b);
        reqMax = Math.max(a, b);
        cleaned = q.slice(0, rangeMatch.index) + " " + q.slice(rangeMatch.index + rangeMatch[0].length);
      }
    }

    // 2. Se nao for intervalo, tenta detectar medida unica (ex: "paquimetro que meca 300 mm" ou "paquimetro 300")
    if (!mode) {
      const singleMatch = q.match(/(?:^|[\s(])(-?\d+(?:[.,]\d+)?)(?=$|[\s),.;a-z])/);
      if (singleMatch) {
        const before = q.slice(0, singleMatch.index).trim().split(/\s+/).pop() || "";
        const val = parseNum(singleMatch[1]);
        if (val !== null && !LOCATION_PREFIXES.has(before)) {
          cleaned = q.slice(0, singleMatch.index) + " " + q.slice(singleMatch.index + singleMatch[0].length);
          mode = "single";
          reqVal = val;
        }
      }
    }

    if (!mode) return null;

    // Remove unidades, pontuacao e palavras de ligacao para extrair o tipo de instrumento
    cleaned = cleaned.replace(UNIT_REGEX, " ").replace(/[^a-z0-9\s]/g, " ");
    const keywords = cleaned
      .split(/\s+/)
      .map((w) => w.trim())
      .filter((w) => w.length >= 3 && !STOPWORDS.has(w) && !/^\d+$/.test(w));

    // Evita falso positivo em buscas soltas sem unidade/dica nem tipo de instrumento (ex: "4311 F")
    if (mode === "single" && !hasUnit && !hasMeasureCue && keywords.length === 0) {
      return null;
    }

    // Remove plural simples em portugues para ajudar match (ex: "torquimetros" -> "torquimetro")
    const normKeywords = keywords.map((w) => (w.length > 5 && w.endsWith("s") ? w.slice(0, -1) : w));

    return { mode, reqMin, reqMax, reqVal, keywords: normKeywords, unitCat, raw };
  };

  const searchBySmartRange = (parsed) => {
    const all = getAllInstrumentsWithRange();
    const results = [];

    for (let i = 0; i < all.length; i++) {
      const it = all[i];
      if (it.min === null || it.max === null) continue;

      const hay = norm(`${it.name} ${it.code} ${it.sector} ${it.local} ${it.resp} ${it.unit}`);

      // Todas as palavras-chave do instrumento devem bater (ex: "torquimetro", "paquimetro")
      let kwOk = true;
      for (let k = 0; k < parsed.keywords.length; k++) {
        if (!hay.includes(parsed.keywords[k])) {
          kwOk = false;
          break;
        }
      }
      if (!kwOk) continue;

      let matchType = "";
      let score = 0;

      if (parsed.mode === "range") {
        const coversAll = it.min <= parsed.reqMin + 1e-6 && it.max >= parsed.reqMax - 1e-6;
        const overlaps = it.min <= parsed.reqMax && it.max >= parsed.reqMin;
        if (!coversAll && !overlaps) continue;

        if (Math.abs(it.min - parsed.reqMin) < 1e-6 && Math.abs(it.max - parsed.reqMax) < 1e-6) {
          matchType = "Faixa exata";
          score = 1000;
        } else if (coversAll) {
          matchType = "Atende a faixa";
          const spanDiff = Math.max(0, (it.max - it.min) - (parsed.reqMax - parsed.reqMin));
          score = 800 - Math.min(250, spanDiff * 0.15);
        } else {
          // Sobreposicao parcial: exige que cubra pelo menos 40% da faixa pedida
          const ov = Math.min(it.max, parsed.reqMax) - Math.max(it.min, parsed.reqMin);
          const reqSpan = Math.max(1, parsed.reqMax - parsed.reqMin);
          if (ov / reqSpan < 0.4) continue;
          matchType = "Faixa parcial";
          score = 400 + Math.round((ov / reqSpan) * 100);
        }
      } else {
        // Modo medida unica (ex: paquimetro que meca 300 mm)
        if (!(it.min <= parsed.reqVal + 1e-6 && it.max >= parsed.reqVal - 1e-6)) continue;

        if (Math.abs(it.max - parsed.reqVal) < 1e-6) {
          matchType = "Limite exato";
          score = 1000 - Math.min(50, it.min * 0.1);
        } else {
          matchType = "Atende medida";
          const excess = Math.max(0, it.max - parsed.reqVal);
          score = 800 - Math.min(250, excess * 0.2);
        }
      }

      // Bonus leve por categoria de unidade (sem excluir registros que nao tem unidade salva)
      if (parsed.unitCat === "torque" && /torquim/.test(hay)) score += 60;
      if (parsed.unitCat === "dim" && /paquim|microm|relogio|trena|regua|subito|calibrador|altimetro/.test(hay)) score += 60;
      if (parsed.unitCat === "press" && /manom|press/.test(hay)) score += 60;

      results.push({ item: it, matchType, score });
    }

    results.sort((a, b) => b.score - a.score || a.item.code.localeCompare(b.item.code));
    return results;
  };

  /* -------------------- DROPDOWN INTELIGENTE PARA TODAS AS BARRAS -------------------- */
  let dropdownEl = null;
  let activeInput = null;

  const closeDropdown = () => {
    if (dropdownEl) dropdownEl.style.display = "none";
    activeInput = null;
  };

  const ensureDropdown = () => {
    if (dropdownEl && dropdownEl.isConnected) return dropdownEl;
    const d = document.createElement("div");
    d.id = "vu-smart-range-dd";
    d.style.cssText = "position:fixed;display:none;z-index:2147482000;background:#ffffff;border:1px solid #60a5fa;border-radius:12px;box-shadow:0 20px 50px rgba(15,23,42,.28);max-height:56vh;overflow-y:auto;font-family:system-ui,-apple-system,Segoe UI,sans-serif;color:#0f172a;";
    document.body.appendChild(d);
    dropdownEl = d;
    return d;
  };

  const positionDropdown = (inp) => {
    if (!dropdownEl || !inp || !isVisible(inp)) return;
    const r = inp.getBoundingClientRect();
    const vw = window.innerWidth;
    const w = Math.min(vw - 16, Math.max(320, r.width));
    const left = Math.max(8, Math.min(r.left, vw - w - 8));
    dropdownEl.style.left = left + "px";
    dropdownEl.style.top = Math.min(window.innerHeight - 120, r.bottom + 6) + "px";
    dropdownEl.style.width = w + "px";
  };

  const findAdjacentActionBtn = (inp) => {
    let cur = inp.parentElement;
    for (let i = 0; i < 3 && cur; i++) {
      const btn = Array.from(cur.querySelectorAll("button")).find((b) => {
        if (!isVisible(b)) return false;
        const t = norm(b.textContent);
        return t === "buscar" || t === "localizar";
      });
      if (btn) return btn;
      cur = cur.parentElement;
    }
    return null;
  };

  const applySelectedInstrument = (inp, item) => {
    closeDropdown();
    if (!inp || !item) return;

    // Caso 1: Barra de busca da Cautela em Massa -> adiciona direto na lista
    if (inp.id === "vu-bulk-search") {
      setInputVal(inp, item.code);
      const addBtn = document.getElementById("vu-bulk-add-list");
      if (addBtn) addBtn.click();
      return;
    }

    // Caso 2: Qualquer outra barra de pesquisa do site -> preenche codigo exato e dispara busca/localizar
    setInputVal(inp, item.code);
    const btn = findAdjacentActionBtn(inp);
    if (btn) {
      setTimeout(() => btn.click(), 40);
    } else {
      inp.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", code: "Enter", bubbles: true }));
    }
  };

  const renderSmartDropdown = (inp) => {
    const parsed = parseSmartRangeQuery(inp.value);
    if (!parsed) {
      if (activeInput === inp) closeDropdown();
      return false;
    }

    const hits = searchBySmartRange(parsed);
    const dd = ensureDropdown();
    activeInput = inp;

    const rangeDesc =
      parsed.mode === "range"
        ? `${String(parsed.reqMin).replace(".", ",")} a ${String(parsed.reqMax).replace(".", ",")}`
        : `medida ${String(parsed.reqVal).replace(".", ",")}`;
    const kwDesc = parsed.keywords.length ? parsed.keywords.join(" ") + " \u2022 " : "";
    const isBulk = inp.id === "vu-bulk-search";

    const headerHtml =
      `<div style="position:sticky;top:0;z-index:2;background:#eff6ff;border-bottom:1px solid #bfdbfe;padding:9px 12px;display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">` +
        `<div>` +
          `<div style="font-size:12px;font-weight:800;color:#002466;">Busca por Medida: ${kwDesc}${rangeDesc}</div>` +
          `<div style="font-size:11px;color:#334155;">${hits.length} instrumento(s) compat\u00edvel(is) encontrado(s)</div>` +
        `</div>` +
        `<div style="display:flex;align-items:center;gap:6px;">` +
          (isBulk && hits.length > 0
            ? `<button type="button" id="vu-smart-add-all" style="padding:4px 9px;border-radius:6px;border:none;background:#16a34a;color:#fff;font-size:11px;font-weight:800;cursor:pointer;">+ Incluir todos (${Math.min(hits.length, 30)})</button>`
            : "") +
          `<button type="button" id="vu-smart-close" style="border:none;background:transparent;color:#475569;font-size:16px;font-weight:800;cursor:pointer;padding:0 4px;">&times;</button>` +
        `</div>` +
      `</div>`;

    if (!hits.length) {
      dd.innerHTML =
        headerHtml +
        `<div style="padding:14px 12px;font-size:12px;color:#64748b;">Nenhum instrumento com faixa cadastrada compat\u00edvel com <strong>${rangeDesc}</strong>.</div>`;
    } else {
      const shown = hits.slice(0, 35);
      const rowsHtml = shown.map((entry, idx) => {
        const it = entry.item;
        const badgeBg = entry.matchType === "Faixa parcial" ? "#fef3c7" : "#dcfce7";
        const badgeCol = entry.matchType === "Faixa parcial" ? "#92400e" : "#166534";
        const stNorm = norm(it.status);
        const stBadge = it.status
          ? `<span style="font-size:10px;font-weight:800;padding:2px 6px;border-radius:999px;background:${stNorm.includes("venc") ? "#fee2e2" : "#e0f2fe"};color:${stNorm.includes("venc") ? "#b91c1c" : "#0369a1"};">${it.status}</span>`
          : "";
        const meta = [it.local, it.sector, it.resp].filter(Boolean).join(" \u2022 ");

        return (
          `<button type="button" data-smart-idx="${idx}" class="vu-smart-row" style="display:flex;flex-direction:column;gap:3px;width:100%;padding:9px 12px;border:none;border-bottom:1px solid #f1f5f9;background:#ffffff;text-align:left;cursor:pointer;">` +
            `<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;width:100%;flex-wrap:wrap;">` +
              `<div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">` +
                `<span style="font-weight:800;font-size:13px;color:#004899;">${it.code}</span>` +
                `<span style="font-size:12.5px;font-weight:700;color:#0f172a;">${it.name || "Instrumento"}</span>` +
              `</div>` +
              `<div style="display:flex;align-items:center;gap:5px;flex-wrap:wrap;">` +
                `<span style="font-size:11px;font-weight:800;padding:2px 7px;border-radius:999px;background:${badgeBg};color:${badgeCol};">Faixa: ${it.rangeLabel} &bull; ${entry.matchType}</span>` +
                stBadge +
              `</div>` +
            `</div>` +
            (meta ? `<div style="font-size:11.5px;color:#64748b;">${meta}</div>` : "") +
          `</button>`
        );
      }).join("");

      dd.innerHTML = headerHtml + rowsHtml;

      dd.querySelectorAll(".vu-smart-row").forEach((rowBtn) => {
        rowBtn.addEventListener("mouseenter", () => { rowBtn.style.background = "#f0f9ff"; });
        rowBtn.addEventListener("mouseleave", () => { rowBtn.style.background = "#ffffff"; });
        rowBtn.addEventListener("mousedown", (ev) => {
          ev.preventDefault();
          const idx = Number(rowBtn.getAttribute("data-smart-idx"));
          if (shown[idx]) applySelectedInstrument(inp, shown[idx].item);
        });
      });

      const addAllBtn = dd.querySelector("#vu-smart-add-all");
      if (addAllBtn) {
        addAllBtn.addEventListener("mousedown", (ev) => {
          ev.preventDefault();
          const codes = shown.slice(0, 30).map((x) => x.item.code).join(", ");
          closeDropdown();
          setInputVal(inp, codes);
          const addBtn = document.getElementById("vu-bulk-add-list");
          if (addBtn) addBtn.click();
        });
      }
    }

    const closeBtn = dd.querySelector("#vu-smart-close");
    if (closeBtn) closeBtn.addEventListener("mousedown", (ev) => { ev.preventDefault(); closeDropdown(); });

    positionDropdown(inp);
    dd.style.display = "block";
    return true;
  };

  /* -------------------- IDENTIFICA E CONECTA TODAS AS BARRAS DE PESQUISA -------------------- */
  const isSearchInput = (el) => {
    if (!el || el.tagName !== "INPUT") return false;
    const tp = String(el.type || "text").toLowerCase();
    if (!["text", "search", ""].includes(tp)) return false;
    if (el.closest("#vu-img-modal") || el.closest("#vu-adm-inner") || el.closest("#vu-dl-voith")) return false;
    if (el.id === "vu-bulk-search") return true;

    // Exclui campos internos de cadastro/edicao de instrumento
    const hostCard = el.closest("[role=dialog], .fixed.inset-0, .modal, form");
    if (hostCard) {
      const hTxt = norm(hostCard.textContent || "");
      const isItemForm = hTxt.includes("descricao do instrumento") || (hTxt.includes("faixa minima") && hTxt.includes("faixa maxima"));
      if (isItemForm) return false;
    }

    if (tp === "search") return true;
    const sig = norm([el.id, el.name, el.placeholder, el.getAttribute("aria-label")].filter(Boolean).join(" "));
    if (/(buscar|pesquis|filtrar|search|codigo|ac4|9981)/.test(sig)) return true;
    return Boolean(findAdjacentActionBtn(el));
  };

  const bindAllSearchBars = () => {
    document.querySelectorAll("input").forEach((inp) => {
      if (inp.dataset.vuSmartRangeBound === "1") return;
      if (!isSearchInput(inp)) return;
      inp.dataset.vuSmartRangeBound = "1";

      let debounce = null;
      const trigger = () => {
        clearTimeout(debounce);
        debounce = setTimeout(() => renderSmartDropdown(inp), 120);
      };

      inp.addEventListener("input", trigger);
      inp.addEventListener("focus", () => {
        if (String(inp.value || "").trim().length >= 3) renderSmartDropdown(inp);
      });

      inp.addEventListener("keydown", (ev) => {
        if (ev.key === "Escape") {
          closeDropdown();
          return;
        }
        if (ev.key === "Enter" && parseSmartRangeQuery(inp.value)) {
          ev.preventDefault();
          ev.stopPropagation();
          renderSmartDropdown(inp);
        }
      }, true);

      const actionBtn = findAdjacentActionBtn(inp);
      if (actionBtn && actionBtn.dataset.vuSmartBtnBound !== "1") {
        actionBtn.dataset.vuSmartBtnBound = "1";
        actionBtn.addEventListener("click", (ev) => {
          if (parseSmartRangeQuery(inp.value)) {
            ev.preventDefault();
            ev.stopPropagation();
            renderSmartDropdown(inp);
          }
        }, true);
      }
    });
  };

  document.addEventListener("mousedown", (ev) => {
    if (!dropdownEl || dropdownEl.style.display === "none") return;
    if (dropdownEl.contains(ev.target) || (activeInput && activeInput.contains(ev.target))) return;
    closeDropdown();
  });

  window.addEventListener("scroll", () => {
    if (activeInput && dropdownEl && dropdownEl.style.display === "block") {
      positionDropdown(activeInput);
    }
  }, true);

  window.addEventListener("resize", () => {
    if (activeInput && dropdownEl && dropdownEl.style.display === "block") {
      positionDropdown(activeInput);
    }
  });

  let bindTimer = null;
  const scheduleBind = (delay = 180) => {
    if (bindTimer) return;
    bindTimer = setTimeout(() => {
      bindTimer = null;
      bindAllSearchBars();
    }, delay);
  };

  const init = () => {
    scheduleBind(250);
    document.addEventListener("click", () => scheduleBind(150), true);
    const obs = new (window.__VoithSharedObserver || MutationObserver)((muts) => {
      for (let i = 0; i < muts.length; i++) {
        const tgt = muts[i].target;
        if (tgt && tgt.id && tgt.id.startsWith("vu-")) continue;
        scheduleBind(200);
        break;
      }
    });
    obs.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["class", "hidden"] });
  };

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})();
/* VOITH_SMART_RANGE_SEARCH_V1_END */

/* VOITH_FAMILY_SUBFILTERS_V1_START */
(() => {
  "use strict";

  const norm = (s) => String(s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();

  const isVisible = (el) => {
    if (!el || !el.isConnected) return false;
    const cs = window.getComputedStyle(el);
    if (cs.display === "none" || cs.visibility === "hidden" || cs.opacity === "0") return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  };

  const setInputVal = (el, val) => {
    if (!el) return;
    const desc = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value");
    if (desc && desc.set) desc.set.call(el, String(val));
    else el.value = String(val);
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
  };

  const FAMILIES = [
    {
      id: "dimensional",
      label: "Dimensional",
      nativeMatch: /dimension/i,
      subitems: [
        { id: "paquimetro", label: "Paqu\u00edmetro", query: "Paqu\u00edmetro", re: /paquim/i },
        { id: "micrometro", label: "Micr\u00f4metro", query: "Micr\u00f4metro", re: /microm/i },
        { id: "relogio", label: "Rel\u00f3gio (Comp./Apalp.)", query: "Rel\u00f3gio", re: /relogio/i },
        { id: "subito", label: "S\u00fabito", query: "S\u00fabito", re: /subito/i },
        { id: "imicro", label: "Imicro", query: "Imicro", re: /imicro/i },
        { id: "cal_folga", label: "Calibrador de Folga", query: "Calibrador de Folga", re: /calibrador.*folga|lamina.*folga|folga/i },
        { id: "cal_chaveta", label: "Calibrador de Chaveta", query: "Chaveta", re: /chaveta/i },
        { id: "cal_rosca", label: "Calibrador de Rosca", query: "Rosca", re: /calibrador.*rosca|anel\s+rosc|tampao\s+rosc|pente.*rosca/i },
        { id: "cal_tampao", label: "Calibrador Tamp\u00e3o", query: "Tamp\u00e3o", re: /tampao/i },
        { id: "cal_anel", label: "Calibrador Anel", query: "Anel", re: /\banel\b/i },
        { id: "dinamometro", label: "Dinam\u00f4metro", query: "Dinam\u00f4metro", re: /dinamom/i },
        { id: "trena", label: "Trena", query: "Trena", re: /\btrena\b/i },
        { id: "regua", label: "R\u00e9gua", query: "R\u00e9gua", re: /\bregua\b/i },
        { id: "escala", label: "Escala", query: "Escala", re: /\bescala\b/i },
        { id: "esquadro", label: "Esquadro", query: "Esquadro", re: /esquadro/i },
        { id: "nivel", label: "N\u00edvel", query: "N\u00edvel", re: /\bnivel\b/i },
        { id: "goniometro", label: "Goni\u00f4metro", query: "Goni\u00f4metro", re: /goniom/i },
        { id: "transferidor", label: "Transferidor", query: "Transferidor", re: /transferidor/i },
        { id: "tracador", label: "Tra\u00e7ador de Altura", query: "Tra\u00e7ador", re: /tracador/i },
        { id: "altimetro", label: "Alt\u00edmetro", query: "Alt\u00edmetro", re: /altimetro/i },
        { id: "bloco", label: "Bloco Padr\u00e3o", query: "Bloco", re: /\bbloco\b/i },
        { id: "rugosimetro", label: "Rugos\u00edmetro", query: "Rugos\u00edmetro", re: /rugos/i },
        { id: "durometro", label: "Dur\u00f4metro", query: "Dur\u00f4metro", re: /durom/i },
        { id: "espessura", label: "Medidor de Espessura", query: "Espessura", re: /espessura/i },
        { id: "camada", label: "Medidor de Camada", query: "Camada", re: /camada/i },
        { id: "desempeno", label: "Desempeno", query: "Desempeno", re: /desempeno/i },
        { id: "compasso", label: "Compasso", query: "Compasso", re: /compasso/i },
        { id: "calibrador_outros", label: "Calibrador (Geral)", query: "Calibrador", re: /calibrador/i }
      ]
    },
    {
      id: "torque",
      label: "Torque & For\u00e7a",
      nativeMatch: /torque|forca/i,
      subitems: [
        { id: "torquimetro", label: "Torqu\u00edmetro", query: "Torqu\u00edmetro", re: /torquim/i },
        { id: "dinamometro_t", label: "Dinam\u00f4metro", query: "Dinam\u00f4metro", re: /dinamom/i },
        { id: "multiplicador", label: "Multiplicador de Torque", query: "Multiplicador", re: /multiplicador/i },
        { id: "celula", label: "C\u00e9lula de Carga", query: "C\u00e9lula", re: /celula\s+de\s+carga/i },
        { id: "balanca", label: "Balan\u00e7a", query: "Balan\u00e7a", re: /balanca/i }
      ]
    },
    {
      id: "press_temp",
      label: "Press\u00e3o & Temp.",
      nativeMatch: /press|temp/i,
      subitems: [
        { id: "manometro", label: "Man\u00f4metro", query: "Man\u00f4metro", re: /manom/i },
        { id: "vacuometro", label: "Vacu\u00f4metro", query: "Vacu\u00f4metro", re: /vacuom/i },
        { id: "termometro", label: "Term\u00f4metro", query: "Term\u00f4metro", re: /termom/i },
        { id: "pirometro", label: "Pir\u00f4metro", query: "Pir\u00f4metro", re: /pirom/i },
        { id: "termohigro", label: "Termohigr\u00f4metro", query: "Termohigr", re: /termohigr|higrom/i },
        { id: "transmissor", label: "Transmissor", query: "Transmissor", re: /transmissor/i }
      ]
    },
    {
      id: "eletrica",
      label: "El\u00e9trica & Ensaios",
      nativeMatch: /eletr|ensaio/i,
      subitems: [
        { id: "multimetro", label: "Mult\u00edmetro", query: "Mult\u00edmetro", re: /multim/i },
        { id: "alicate", label: "Alicate Amper\u00edmetro", query: "Alicate", re: /alicate|amperim/i },
        { id: "megohmetro", label: "Meg\u00f4hmetro", query: "Meg", re: /megoh|megom/i },
        { id: "tacometro", label: "Tac\u00f4metro", query: "Tac\u00f4metro", re: /tacom/i },
        { id: "brilho", label: "Medidor de Brilho", query: "Brilho", re: /brilho/i },
        { id: "estrob", label: "Estrobosc\u00f3pio", query: "Estrob", re: /estrob/i },
        { id: "vibracao", label: "Analisador / Vibra\u00e7\u00e3o", query: "Vibra", re: /vibra/i },
        { id: "fonte", label: "Fonte", query: "Fonte", re: /\bfonte\b/i }
      ]
    }
  ];

  /* -------------------- LEITURA DA FROTA DE INSTRUMENTOS -------------------- */
  let fetchedPool = [];
  let cachedList = [];
  let lastScan = 0;

  const extractRec = (obj) => {
    if (!obj || typeof obj !== "object") return null;
    const code = String(obj.code || obj.codigo || obj.cod || obj.tag || obj.patrimonio || "").trim();
    if (!code || code.length < 3 || code.length > 35 || /^\d{2}:\d{2}/.test(code)) return null;
    const name = String(obj.name || obj.instrumento || obj.descricao || obj.description || obj.desc || obj.nome || obj.equipamento || obj.tipo || "").trim();
    const family = String(obj.familia || obj.family || obj.categoria || obj.category || "").trim();
    return { code, name, family };
  };

  const mergeList = (arr, map) => {
    if (!Array.isArray(arr) || arr.length < 2) return;
    for (let i = 0; i < arr.length; i++) {
      const r = extractRec(arr[i]);
      if (r && !map.has(r.code.toUpperCase())) map.set(r.code.toUpperCase(), r);
    }
  };

  if (!window.__vuFamilyFetchWrapped && typeof window.fetch === "function") {
    window.__vuFamilyFetchWrapped = true;
    const prevFetch = window.fetch.bind(window);
    window.fetch = function (...args) {
      const p = prevFetch(...args);
      try {
        const url = typeof args[0] === "string" ? args[0] : (args[0] && args[0].url) || "";
        if (url.includes("/rest/v1/") && !url.includes("audit_logs")) {
          p.then((res) => {
            if (!res || !res.ok) return;
            const ct = String((res.headers && res.headers.get("content-type")) || "");
            if (!ct.includes("json")) return;
            res.clone().json().then((data) => {
              if (Array.isArray(data) && data.length >= 5 && typeof data[0] === "object" && extractRec(data[0])) {
                fetchedPool = data;
                lastScan = 0;
                scheduleRender(80);
              }
            }).catch(() => {});
          }).catch(() => {});
        }
      } catch (_) {}
      return p;
    };
  }

  const getInventoryItems = () => {
    const now = Date.now();
    if (cachedList.length >= 10 && now - lastScan < 4500) return cachedList;

    const map = new Map();
    if (fetchedPool.length) mergeList(fetchedPool, map);

    [
      window.instruments,
      window.ITEMS,
      window.allInstruments,
      window.DATA,
      window.db && window.db.instruments,
      window.state && window.state.instruments,
      window.state && window.state.items,
      window.appState && window.appState.instruments
    ].forEach((src) => mergeList(src, map));

    try {
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i) || "";
        if (/voith_detailed_user|voith_admin_audit/i.test(k)) continue;
        const raw = localStorage.getItem(k);
        if (!raw || raw.length < 40 || (raw[0] !== "[" && raw[0] !== "{")) continue;
        try {
          const parsed = JSON.parse(raw);
          if (Array.isArray(parsed)) mergeList(parsed, map);
          else if (parsed && typeof parsed === "object") {
            ["instruments", "items", "data", "list", "rows", "frota", "equipamentos"].forEach((sub) => {
              if (Array.isArray(parsed[sub])) mergeList(parsed[sub], map);
            });
          }
        } catch (_) {}
      }
    } catch (_) {}

    if (map.size < 10) {
      try {
        const keys = Object.keys(window);
        for (let i = 0; i < keys.length; i++) {
          const k = keys[i];
          if (/^(webkit|moz|on|CSS|HTML|SVG|DOM|Intl|WebGL|Audio|Media|Performance|Navigator)/i.test(k)) continue;
          let v;
          try { v = window[k]; } catch (_) { continue; }
          if (Array.isArray(v) && v.length >= 10 && v[0] && typeof v[0] === "object") {
            mergeList(v, map);
          }
        }
      } catch (_) {}
    }

    if (map.size > 0) {
      cachedList = Array.from(map.values());
      lastScan = now;
    }
    return cachedList;
  };

  /* -------------------- CALCULO DE FAMILIAS E SUBITENS REAIS -------------------- */
  const buildFamilyStats = () => {
    const items = getInventoryItems();
    const hasData = items.length > 0;
    const famMap = new Map();

    FAMILIES.forEach((f) => {
      famMap.set(f.id, {
        id: f.id,
        label: f.label,
        nativeMatch: f.nativeMatch,
        codes: new Set(),
        subCounts: new Map(),
        extraSubs: new Map()
      });
      f.subitems.forEach((s) => {
        famMap.get(f.id).subCounts.set(s.id, { ...s, count: 0 });
      });
    });

    items.forEach((it) => {
      const nName = norm(it.name);
      const nFam = norm(it.family);
      let matchedAnyFamily = false;

      FAMILIES.forEach((f) => {
        const bucket = famMap.get(f.id);
        let matchedSubInThisFamily = false;

        for (let i = 0; i < f.subitems.length; i++) {
          const sub = f.subitems[i];
          // "calibrador_outros" so entra se nao bateu em calibrador especifico antes
          if (sub.id === "calibrador_outros" && matchedSubInThisFamily) continue;
          if (sub.re.test(nName)) {
            bucket.subCounts.get(sub.id).count++;
            bucket.codes.add(it.code);
            matchedSubInThisFamily = true;
            matchedAnyFamily = true;
            break;
          }
        }

        if (!matchedSubInThisFamily && nFam && f.nativeMatch.test(nFam)) {
          bucket.codes.add(it.code);
          matchedAnyFamily = true;
          registerAutoSub(bucket, it.name);
        }
      });

      // Itens nao classificados em Torque/Pressao/Eletrica entram em Dimensional com auto-subfiltro
      if (!matchedAnyFamily && it.name) {
        const dimBucket = famMap.get("dimensional");
        dimBucket.codes.add(it.code);
        registerAutoSub(dimBucket, it.name);
      }
    });

    const out = [];
    FAMILIES.forEach((f) => {
      const bucket = famMap.get(f.id);
      let subs = Array.from(bucket.subCounts.values());
      if (hasData) {
        subs = subs.filter((s) => s.count > 0);
        bucket.extraSubs.forEach((ex) => {
          if (ex.count >= 2) subs.push(ex);
        });
        subs.sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
      }
      out.push({
        id: f.id,
        label: f.label,
        nativeMatch: f.nativeMatch,
        total: bucket.codes.size,
        hasData,
        subitems: subs
      });
    });

    return out;
  };

  const registerAutoSub = (bucket, rawName) => {
    const clean = String(rawName || "").replace(/\(.*?\)/g, "").trim();
    if (!clean) return;
    const words = clean.split(/\s+/).filter(Boolean);
    if (!words.length) return;
    let label = words[0];
    if (/^(medidor|calibrador|chave|base|jogo|conjunto|pente)$/i.test(norm(words[0])) && words.length >= 3 && /^(de|do|da)$/i.test(norm(words[1]))) {
      label = `${words[0]} ${words[1]} ${words[2]}`;
    } else if (/^(medidor|calibrador|chave|pente)$/i.test(norm(words[0])) && words.length >= 2) {
      label = `${words[0]} ${words[1]}`;
    }
    const key = norm(label);
    if (key.length < 4) return;
    const prev = bucket.extraSubs.get(key);
    if (prev) prev.count++;
    else bucket.extraSubs.set(key, { id: "auto_" + key.replace(/[^a-z0-9]/g, "_"), label, query: label, count: 1 });
  };

  /* -------------------- INTEGRACAO COM O INVENTARIO NATIVO -------------------- */
  let activeFamilyId = null;
  let activeSubId = null;
  let activeSubQuery = "";

  const findInventoryStatusBar = () => {
    const allBtns = Array.from(document.querySelectorAll("button")).filter((b) => isVisible(b) && !b.closest("#vu-family-bar"));
    const emDiaBtn = allBtns.find((b) => norm(b.textContent) === "em dia");
    if (!emDiaBtn || !emDiaBtn.parentElement) return null;
    const bar = emDiaBtn.parentElement;
    const txt = norm(bar.textContent || "");
    if (txt.includes("todos") && txt.includes("vencidos") && txt.includes("em dia")) {
      return bar;
    }
    return null;
  };

  const findInventorySearchInput = () => {
    const filtrosBtn = Array.from(document.querySelectorAll("button")).find((b) => {
      if (!isVisible(b) || b.closest("#vu-family-bar")) return false;
      const t = norm(b.textContent);
      return t === "filtros" || t.startsWith("filtros ");
    });
    if (filtrosBtn) {
      let cur = filtrosBtn.parentElement;
      for (let i = 0; i < 4 && cur; i++) {
        const inp = Array.from(cur.querySelectorAll("input")).find((el) => {
          if (!isVisible(el)) return false;
          const tp = String(el.type || "text").toLowerCase();
          if (!["text", "search", ""].includes(tp)) return false;
          return !String((el.parentElement && el.parentElement.textContent) || "").includes("Ctrl K");
        });
        if (inp) return inp;
        cur = cur.parentElement;
      }
    }
    return null;
  };

  const findNativeFamilySelect = () => {
    const selects = Array.from(document.querySelectorAll("select")).filter((s) => {
      if (s.closest("#vu-family-bar") || s.closest("#vu-adm-inner") || s.closest("#vu-bulk-modal") || s.closest("#vu-img-modal")) return false;
      if (s.closest("[role=dialog], .fixed.inset-0")) return false;
      const optsTxt = norm(Array.from(s.options || []).map((o) => o.textContent).join(" "));
      let hits = 0;
      if (optsTxt.includes("dimensional")) hits++;
      if (optsTxt.includes("torque")) hits++;
      if (optsTxt.includes("eletric")) hits++;
      if (optsTxt.includes("press") || optsTxt.includes("temp")) hits++;
      return hits >= 2;
    });
    return selects[0] || null;
  };

  const setNativeFamilySelect = (famObj) => {
    const sel = findNativeFamilySelect();
    if (!sel) return false;
    const opts = Array.from(sel.options || []);
    if (!famObj) {
      const resetOpt = opts.find((o) => o.value === "" || /^(todas|todos|qualquer)/i.test(norm(o.textContent))) || opts[0];
      if (resetOpt && sel.value !== resetOpt.value) {
        sel.value = resetOpt.value;
        sel.dispatchEvent(new Event("change", { bubbles: true }));
      }
      return true;
    }
    const matchOpt = opts.find((o) => famObj.nativeMatch.test(norm(o.textContent + " " + o.value)));
    if (matchOpt) {
      if (sel.value !== matchOpt.value) {
        sel.value = matchOpt.value;
        sel.dispatchEvent(new Event("change", { bubbles: true }));
      }
      return true;
    }
    return false;
  };

  const applyFamilySelection = (famStats, famId) => {
    const invInput = findInventorySearchInput();

    if (!famId || activeFamilyId === famId && !activeSubId) {
      activeFamilyId = null;
      activeSubId = null;
      activeSubQuery = "";
      setNativeFamilySelect(null);
      if (invInput && activeSubQuery) setInputVal(invInput, "");
      renderBar();
      return;
    }

    activeFamilyId = famId;
    activeSubId = null;
    if (invInput && activeSubQuery && norm(invInput.value) === norm(activeSubQuery)) {
      setInputVal(invInput, "");
    }
    activeSubQuery = "";

    const famObj = famStats.find((f) => f.id === famId);
    if (famObj) setNativeFamilySelect(famObj);
    renderBar();
  };

  const applySubitemSelection = (famObj, subObj) => {
    const invInput = findInventorySearchInput();

    // Clicar no mesmo subfiltro desmarca e volta para a familia inteira
    if (activeSubId === subObj.id) {
      activeSubId = null;
      activeSubQuery = "";
      if (invInput) setInputVal(invInput, "");
      setNativeFamilySelect(famObj);
      renderBar();
      return;
    }

    activeFamilyId = famObj.id;
    activeSubId = subObj.id;
    activeSubQuery = subObj.query;

    // Reseta select nativo de familia para evitar ocultar itens classificados em outra familia (ex: Dinamometro)
    setNativeFamilySelect(null);
    if (invInput) {
      setInputVal(invInput, subObj.query);
    }
    renderBar();
  };

  const resetAllSubfilters = () => {
    const invInput = findInventorySearchInput();
    const hadQuery = activeSubQuery;
    activeFamilyId = null;
    activeSubId = null;
    activeSubQuery = "";
    setNativeFamilySelect(null);
    if (invInput && hadQuery && norm(invInput.value) === norm(hadQuery)) {
      setInputVal(invInput, "");
    }
    renderBar();
  };

  /* -------------------- RENDERIZACAO DA BARRA DE FAMILIAS + SUBFILTROS -------------------- */
  const renderBar = () => {
    const statusBar = findInventoryStatusBar();
    const existing = document.getElementById("vu-family-bar");
    if (!statusBar) {
      if (existing) existing.remove();
      return;
    }

    const stats = buildFamilyStats();
    const isDark =
      document.documentElement.classList.contains("dark") ||
      document.body.classList.contains("dark");

    let host = existing;
    if (!host || host.previousElementSibling !== statusBar) {
      if (host) host.remove();
      host = document.createElement("div");
      host.id = "vu-family-bar";
      statusBar.insertAdjacentElement("afterend", host);
    }

    const bgMain = isDark ? "rgba(15,23,42,.65)" : "#f8fafc";
    const bdMain = isDark ? "rgba(148,163,184,.25)" : "#e2e8f0";
    const txtMuted = isDark ? "#94a3b8" : "#64748b";

    host.style.cssText = `margin-top:10px;margin-bottom:6px;display:grid;gap:8px;font-family:system-ui,-apple-system,Segoe UI,sans-serif;`;

    const famBtnsHtml =
      `<button type="button" data-vu-fam="" style="padding:5px 11px;border-radius:999px;font-size:12px;font-weight:700;cursor:pointer;border:1px solid ${!activeFamilyId ? "#004899" : bdMain};background:${!activeFamilyId ? "#004899" : (isDark ? "#1e293b" : "#ffffff")};color:${!activeFamilyId ? "#ffffff" : (isDark ? "#e2e8f0" : "#334155")};white-space:nowrap;">Todas Fam\u00edlias</button>` +
      stats.map((f) => {
        const isAct = activeFamilyId === f.id;
        const countTag = f.hasData ? ` <span style="opacity:.82;font-weight:600;">(${f.total})</span>` : "";
        const arrow = isAct ? " &#9662;" : " &#9656;";
        return (
          `<button type="button" data-vu-fam="${f.id}" style="padding:5px 11px;border-radius:999px;font-size:12px;font-weight:700;cursor:pointer;border:1px solid ${isAct ? "#004899" : bdMain};background:${isAct ? "#004899" : (isDark ? "#1e293b" : "#ffffff")};color:${isAct ? "#ffffff" : (isDark ? "#e2e8f0" : "#334155")};white-space:nowrap;transition:all .15s;">` +
            `${f.label}${countTag}<span style="font-size:10px;">${arrow}</span>` +
          `</button>`
        );
      }).join("");

    const activeFam = stats.find((f) => f.id === activeFamilyId);
    let subPanelHtml = "";

    if (activeFam) {
      const subBg = isDark ? "rgba(30,58,138,.28)" : "#eff6ff";
      const subBd = isDark ? "rgba(96,165,250,.35)" : "#bfdbfe";
      const subTitleCol = isDark ? "#93c5fd" : "#003399";

      const allSubBtn =
        `<button type="button" data-vu-sub="__ALL__" style="padding:5px 10px;border-radius:8px;font-size:11.5px;font-weight:700;cursor:pointer;border:1px solid ${!activeSubId ? "#0284c7" : subBd};background:${!activeSubId ? "#0284c7" : (isDark ? "#0f172a" : "#ffffff")};color:${!activeSubId ? "#ffffff" : (isDark ? "#e2e8f0" : "#1e3a8a")};white-space:nowrap;">` +
          `Todos de ${activeFam.label}${activeFam.hasData ? " (" + activeFam.total + ")" : ""}` +
        `</button>`;

      const subBtns = activeFam.subitems.map((s) => {
        const isSubAct = activeSubId === s.id;
        const cTxt = activeFam.hasData && s.count ? ` (${s.count})` : "";
        return (
          `<button type="button" data-vu-sub="${s.id}" style="padding:5px 10px;border-radius:8px;font-size:11.5px;font-weight:700;cursor:pointer;border:1px solid ${isSubAct ? "#0284c7" : subBd};background:${isSubAct ? "#0284c7" : (isDark ? "#0f172a" : "#ffffff")};color:${isSubAct ? "#ffffff" : (isDark ? "#e2e8f0" : "#1e293b")};white-space:nowrap;">` +
            `${s.label}${cTxt}` +
          `</button>`
        );
      }).join("");

      subPanelHtml =
        `<div style="padding:9px 11px;border-radius:12px;background:${subBg};border:1px solid ${subBd};display:grid;gap:7px;">` +
          `<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">` +
            `<span style="font-size:11px;font-weight:800;text-transform:uppercase;letter-spacing:.05em;color:${subTitleCol};">Subfiltros &bull; ${activeFam.label}</span>` +
            (activeSubId ? `<button type="button" id="vu-sub-clear" style="border:none;background:transparent;color:${isDark ? "#fca5a5" : "#dc2626"};font-size:11.5px;font-weight:700;cursor:pointer;padding:0;">Limpar subfiltro</button>` : "") +
          `</div>` +
          `<div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;">${allSubBtn}${subBtns}</div>` +
        `</div>`;
    }

    host.innerHTML =
      `<div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;padding:7px 10px;border-radius:12px;background:${bgMain};border:1px solid ${bdMain};">` +
        `<span style="font-size:11px;font-weight:800;text-transform:uppercase;letter-spacing:.05em;color:${txtMuted};margin-right:2px;">Fam\u00edlias:</span>` +
        famBtnsHtml +
      `</div>` +
      subPanelHtml;

    host.querySelectorAll("[data-vu-fam]").forEach((btn) => {
      btn.onclick = () => {
        const fid = btn.getAttribute("data-vu-fam") || null;
        if (!fid) resetAllSubfilters();
        else applyFamilySelection(stats, fid);
      };
    });

    if (activeFam) {
      host.querySelectorAll("[data-vu-sub]").forEach((btn) => {
        btn.onclick = () => {
          const sid = btn.getAttribute("data-vu-sub");
          if (sid === "__ALL__") {
            activeSubId = null;
            activeSubQuery = "";
            const invInput = findInventorySearchInput();
            if (invInput) setInputVal(invInput, "");
            setNativeFamilySelect(activeFam);
            renderBar();
            return;
          }
          const subObj = activeFam.subitems.find((x) => x.id === sid);
          if (subObj) applySubitemSelection(activeFam, subObj);
        };
      });

      const clrBtn = host.querySelector("#vu-sub-clear");
      if (clrBtn) {
        clrBtn.onclick = () => {
          activeSubId = null;
          activeSubQuery = "";
          const invInput = findInventorySearchInput();
          if (invInput) setInputVal(invInput, "");
          setNativeFamilySelect(activeFam);
          renderBar();
        };
      }
    }
  };

  /* -------------------- SINCRONIZACAO COM LIMPAR TUDO E SELECT NATIVO -------------------- */
  let renderTimer = null;
  const scheduleRender = (delay = 160) => {
    if (renderTimer) return;
    renderTimer = setTimeout(() => {
      renderTimer = null;
      renderBar();
    }, delay);
  };

  document.addEventListener("change", (ev) => {
    const tgt = ev.target;
    if (!tgt || tgt.tagName !== "SELECT") return;
    const natSel = findNativeFamilySelect();
    if (tgt !== natSel) return;
    const selectedOpt = tgt.options && tgt.options[tgt.selectedIndex];
    const txt = norm((selectedOpt ? selectedOpt.textContent : "") + " " + tgt.value);
    const matched = FAMILIES.find((f) => f.nativeMatch.test(txt));
    if (matched && activeFamilyId !== matched.id) {
      activeFamilyId = matched.id;
      activeSubId = null;
      activeSubQuery = "";
      scheduleRender(60);
    } else if (!matched && !activeSubId && activeFamilyId) {
      activeFamilyId = null;
      scheduleRender(60);
    }
  }, true);

  document.addEventListener("click", (ev) => {
    const btn = ev.target && ev.target.closest ? ev.target.closest("button, a") : null;
    if (btn && !btn.closest("#vu-family-bar")) {
      const t = norm(btn.textContent);
      if (t === "limpar tudo" || t === "limpar filtros") {
        activeFamilyId = null;
        activeSubId = null;
        activeSubQuery = "";
      }
    }
    scheduleRender(140);
  }, true);

  document.addEventListener("input", (ev) => {
    const tgt = ev.target;
    if (!tgt || tgt.tagName !== "INPUT") return;
    const invInput = findInventorySearchInput();
    if (tgt === invInput && activeSubQuery && norm(tgt.value) !== norm(activeSubQuery)) {
      activeSubId = null;
      activeSubQuery = "";
      scheduleRender(80);
    }
  }, true);

  const init = () => {
    scheduleRender(220);
    window.addEventListener("hashchange", () => scheduleRender(140));
    const obs = new (window.__VoithSharedObserver || MutationObserver)((muts) => {
      for (let i = 0; i < muts.length; i++) {
        const tgt = muts[i].target;
        if (tgt && tgt.id && tgt.id.startsWith("vu-")) continue;
        scheduleRender(180);
        break;
      }
    });
    obs.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["class", "hidden"] });
  };

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})();
/* VOITH_FAMILY_SUBFILTERS_V1_END */

/* VOITH_AUTOCOMPLETE_AUTOCORRECT_V1_START */
(() => {
  "use strict";

  const norm = (s) => String(s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();
  const compact = (s) => norm(s).replace(/[^a-z0-9]/g, "");

  const isVisible = (el) => {
    if (!el || !el.isConnected) return false;
    const cs = window.getComputedStyle(el);
    if (cs.display === "none" || cs.visibility === "hidden" || cs.opacity === "0") return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  };

  const setInputVal = (el, val) => {
    if (!el) return;
    const desc = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value");
    if (desc && desc.set) desc.set.call(el, String(val));
    else el.value = String(val);
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
  };

  const getFieldHint = (el) => {
    const parts = [el.id, el.name, el.placeholder, el.getAttribute("aria-label"), el.getAttribute("list"), el.dataset.vuOrigList];
    if (el.id) {
      const lbl = document.querySelector(`label[for="${el.id}"]`);
      if (lbl) parts.push(lbl.textContent);
    }
    const closestLbl = el.closest("label");
    if (closestLbl) parts.push(closestLbl.textContent);
    if (el.parentElement) {
      const sib = el.parentElement.querySelector("label, span, p");
      if (sib && sib !== el && String(sib.textContent || "").length < 80) parts.push(sib.textContent);
    }
    return norm(parts.filter(Boolean).join(" "));
  };

  const levenshtein = (a, b) => {
    const m = a.length, n = b.length;
    if (!m) return n;
    if (!n) return m;
    let prev = new Array(n + 1);
    let curr = new Array(n + 1);
    for (let j = 0; j <= n; j++) prev[j] = j;
    for (let i = 1; i <= m; i++) {
      curr[0] = i;
      const ca = a.charCodeAt(i - 1);
      for (let j = 1; j <= n; j++) {
        const cost = ca === b.charCodeAt(j - 1) ? 0 : 1;
        curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
      }
      const tmp = prev; prev = curr; curr = tmp;
    }
    return prev[n];
  };

  const similarity = (a, b) => {
    const maxLen = Math.max(a.length, b.length);
    if (!maxLen) return 1;
    return 1 - levenshtein(a, b) / maxLen;
  };

  /* -------------------- COLETA DE VALORES OFICIAIS DA FROTA -------------------- */
  let fetchedPool = [];
  let cachedBuckets = { local: [], setor: [], resp: [], desc: [] };
  let lastBucketScan = 0;

  if (!window.__vuAutoFetchWrapped && typeof window.fetch === "function") {
    window.__vuAutoFetchWrapped = true;
    const prevFetch = window.fetch.bind(window);
    window.fetch = function (...args) {
      const p = prevFetch(...args);
      try {
        const url = typeof args[0] === "string" ? args[0] : (args[0] && args[0].url) || "";
        if (url.includes("/rest/v1/") && !url.includes("audit_logs")) {
          p.then((res) => {
            if (!res || !res.ok) return;
            const ct = String((res.headers && res.headers.get("content-type")) || "");
            if (!ct.includes("json")) return;
            res.clone().json().then((data) => {
              if (Array.isArray(data) && data.length >= 5 && typeof data[0] === "object") {
                fetchedPool = data;
                lastBucketScan = 0;
              }
            }).catch(() => {});
          }).catch(() => {});
        }
      } catch (_) {}
      return p;
    };
  }

  const addUnique = (map, val) => {
    const v = String(val || "").replace(/\s+/g, " ").trim();
    if (!v || v.length < 2 || v === "-" || /^[-–—]+$/.test(v)) return;
    const key = norm(v);
    if (!map.has(key)) {
      map.set(key, { val: v, count: 1 });
    } else {
      const entry = map.get(key);
      entry.count++;
      // Prefere versao com acento ou inicial maiuscula
      if (/[A-Z\u00c0-\u00dd]/.test(v) && !/[A-Z\u00c0-\u00dd]/.test(entry.val)) entry.val = v;
    }
  };

  const scanRecordsIntoBuckets = (arr, maps) => {
    if (!Array.isArray(arr) || arr.length < 2) return;
    for (let i = 0; i < arr.length; i++) {
      const o = arr[i];
      if (!o || typeof o !== "object") continue;
      addUnique(maps.local, o.local || o.armario || o.location || o.localizacao || o.local_fisico);
      addUnique(maps.setor, o.sector || o.setor || o.area || o.setor_oficial);
      addUnique(maps.resp, o.responsavel || o.responsible || o.tecnico || o.owner || o.holder);
      addUnique(maps.desc, o.name || o.instrumento || o.descricao || o.description || o.desc || o.equipamento);
    }
  };

  const getFleetBuckets = () => {
    const now = Date.now();
    if (now - lastBucketScan < 5000 && cachedBuckets.local.length > 0) return cachedBuckets;

    const maps = { local: new Map(), setor: new Map(), resp: new Map(), desc: new Map() };

    if (fetchedPool.length) scanRecordsIntoBuckets(fetchedPool, maps);

    [
      window.instruments,
      window.ITEMS,
      window.allInstruments,
      window.DATA,
      window.db && window.db.instruments,
      window.state && window.state.instruments,
      window.state && window.state.items,
      window.appState && window.appState.instruments
    ].forEach((src) => scanRecordsIntoBuckets(src, maps));

    try {
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i) || "";
        if (/voith_admin_audit/i.test(k)) continue;
        const raw = localStorage.getItem(k);
        if (!raw || raw.length < 20 || (raw[0] !== "[" && raw[0] !== "{")) continue;
        try {
          const parsed = JSON.parse(raw);
          if (Array.isArray(parsed)) {
            if (typeof parsed[0] === "string") {
              if (/local|armar|location/i.test(k)) parsed.forEach((s) => addUnique(maps.local, s));
              if (/setor|sector/i.test(k)) parsed.forEach((s) => addUnique(maps.setor, s));
            } else {
              scanRecordsIntoBuckets(parsed, maps);
            }
          } else if (parsed && typeof parsed === "object") {
            ["instruments", "items", "data", "list", "rows", "frota"].forEach((sub) => {
              if (Array.isArray(parsed[sub])) scanRecordsIntoBuckets(parsed[sub], maps);
            });
            ["locations", "locais", "officialLocations"].forEach((sub) => {
              if (Array.isArray(parsed[sub])) parsed[sub].forEach((s) => addUnique(maps.local, typeof s === "string" ? s : (s && (s.name || s.nome))));
            });
            ["sectors", "setores", "officialSectors"].forEach((sub) => {
              if (Array.isArray(parsed[sub])) parsed[sub].forEach((s) => addUnique(maps.setor, typeof s === "string" ? s : (s && (s.name || s.nome))));
            });
          }
        } catch (_) {}
      }
    } catch (_) {}

    // Complementa com todos os <datalist> da pagina
    document.querySelectorAll("datalist").forEach((dl) => {
      const id = norm(dl.id || "");
      const targetMap = /setor|sector/.test(id) ? maps.setor : /resp|colab|tecnic/.test(id) ? maps.resp : /desc|instrum/.test(id) ? maps.desc : maps.local;
      dl.querySelectorAll("option").forEach((opt) => addUnique(targetMap, opt.value || opt.textContent));
    });

    const toSortedArray = (m) => Array.from(m.values()).sort((a, b) => b.count - a.count || a.val.localeCompare(b.val)).map((x) => x.val);
    cachedBuckets = {
      local: toSortedArray(maps.local),
      setor: toSortedArray(maps.setor),
      resp: toSortedArray(maps.resp),
      desc: toSortedArray(maps.desc)
    };
    lastBucketScan = now;
    return cachedBuckets;
  };

  const getOptionsForInput = (inp, fieldType) => {
    const unique = new Map();
    const origListId = inp.dataset.vuOrigList || inp.getAttribute("list");
    if (origListId) {
      const dl = document.getElementById(origListId);
      if (dl) {
        dl.querySelectorAll("option").forEach((opt) => {
          const v = String(opt.value || opt.textContent || "").trim();
          if (v && !unique.has(norm(v))) unique.set(norm(v), { val: v, official: true });
        });
      }
    }

    const buckets = getFleetBuckets();
    const list = buckets[fieldType] || [];
    list.forEach((v) => {
      const k = norm(v);
      if (!unique.has(k)) unique.set(k, { val: v, official: false });
    });

    return Array.from(unique.values());
  };

  /* -------------------- MOTOR DE BUSCA E CORRECAO FUZZY -------------------- */
  const rankCandidates = (rawInput, options) => {
    const qNorm = norm(rawInput);
    const qComp = compact(rawInput);
    if (!qComp) return [];

    const qTokens = qNorm.split(/\s+/).filter(Boolean);
    const qNums = qNorm.match(/\d+/g) || [];
    const ranked = [];

    for (let i = 0; i < options.length; i++) {
      const opt = options[i];
      const cNorm = norm(opt.val);
      const cComp = compact(opt.val);
      const cTokens = cNorm.split(/\s+/).filter(Boolean);
      const cNums = cNorm.match(/\d+/g) || [];

      let score = 0;
      let kind = "";

      if (cNorm === qNorm || cComp === qComp) {
        score = 1000;
        kind = "exact";
      } else if (cNorm.startsWith(qNorm) || cComp.startsWith(qComp)) {
        score = 880 - Math.min(80, (cComp.length - qComp.length) * 1.5);
        kind = "prefix";
      } else if (qTokens.length > 1 && qTokens.every((qt) => cTokens.some((ct) => ct.startsWith(qt) || ct.includes(qt)))) {
        score = 820;
        kind = "tokens";
      } else if (cNorm.includes(qNorm) || (qComp.length >= 3 && cComp.includes(qComp))) {
        score = 720;
        kind = "contains";
      } else if (qComp.length >= 4) {
        // Similaridade contra o texto inteiro ou contra o prefixo do mesmo tamanho (corrige erros enquanto digita)
        const fullSim = similarity(qComp, cComp);
        const prefSlice = cComp.slice(0, Math.min(cComp.length, qComp.length + 1));
        const prefSim = cComp.length >= qComp.length ? similarity(qComp, prefSlice) : 0;

        // Tambem testa contra cada palavra do candidato (ex: "tridimencional" em "Sala Tridimensional")
        let wordSim = 0;
        for (let w = 0; w < cTokens.length; w++) {
          const wt = compact(cTokens[w]);
          if (wt.length >= 4) {
            const s = similarity(qComp, wt);
            if (s > wordSim) wordSim = s;
          }
        }

        const bestSim = Math.max(fullSim, wordSim, prefSim * 0.94);
        if (bestSim >= 0.66) {
          score = Math.round(bestSim * 700);
          kind = "fuzzy";
        }
      }

      if (score > 0) {
        if (opt.official) score += 15;
        const numbersMatch = qNums.length === 0 || qNums.every((n) => cNums.includes(n));
        ranked.push({
          val: opt.val,
          score,
          kind,
          sim: similarity(qComp, cComp),
          numbersMatch
        });
      }
    }

    ranked.sort((a, b) => b.score - a.score || a.val.localeCompare(b.val));
    return ranked;
  };

  /* -------------------- TOAST COM DESFAZER PARA AUTOCORRECAO -------------------- */
  let toastTimer = null;
  const showUndoToast = (inp, oldVal, newVal) => {
    let t = document.getElementById("vu-autocorrect-toast");
    if (t) t.remove();
    t = document.createElement("div");
    t.id = "vu-autocorrect-toast";
    t.style.cssText = "position:fixed;top:14px;left:50%;transform:translateX(-50%);z-index:2147483100;background:#0f172a;color:#f8fafc;border:1px solid #22c55e;border-radius:10px;padding:8px 12px;display:flex;align-items:center;gap:10px;font-size:12px;font-family:system-ui,-apple-system,sans-serif;box-shadow:0 12px 30px rgba(0,0,0,.35);max-width:92vw;";
    t.innerHTML =
      `<span>Corrigido: <strong style="color:#86efac;">${newVal}</strong></span>` +
      `<button type="button" id="vu-ac-undo" style="padding:3px 8px;border-radius:6px;border:1px solid rgba(255,255,255,.35);background:transparent;color:#fde047;font-weight:800;font-size:11.5px;cursor:pointer;">Desfazer</button>`;
    document.body.appendChild(t);

    t.querySelector("#vu-ac-undo").onclick = () => {
      inp.dataset.vuSkipCorrectVal = oldVal;
      setInputVal(inp, oldVal);
      t.remove();
    };

    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { if (t && t.isConnected) t.remove(); }, 5000);
  };

  /* -------------------- DROPDOWN COMPACTO (RESPONSIVO AO TECLADO MOBILE) -------------------- */
  let ddEl = null;
  let activeInp = null;
  let currentMatches = [];
  let selectedIdx = 0;

  const closeDd = () => {
    if (ddEl) ddEl.style.display = "none";
    activeInp = null;
    currentMatches = [];
    selectedIdx = 0;
  };

  const ensureDd = () => {
    if (ddEl && ddEl.isConnected) return ddEl;
    const d = document.createElement("div");
    d.id = "vu-autocomplete-dd";
    d.style.cssText = "position:fixed;display:none;z-index:2147482600;background:#ffffff;border:1px solid #3b82f6;border-radius:10px;box-shadow:0 16px 38px rgba(15,23,42,.26);overflow-y:auto;font-family:system-ui,-apple-system,Segoe UI,sans-serif;color:#0f172a;";
    document.body.appendChild(d);
    ddEl = d;
    return d;
  };

  const positionDd = (inp) => {
    if (!ddEl || !inp || !isVisible(inp)) return;
    const r = inp.getBoundingClientRect();
    const vv = window.visualViewport;
    const vpHeight = vv ? vv.height : window.innerHeight;
    const vpTop = vv ? vv.offsetTop : 0;
    const vw = vv ? vv.width : window.innerWidth;

    const w = Math.min(vw - 16, Math.max(220, r.width));
    const left = Math.max(8, Math.min(r.left, vw - w - 8));

    const spaceBelow = vpTop + vpHeight - r.bottom - 10;
    const spaceAbove = r.top - vpTop - 10;

    ddEl.style.left = left + "px";
    ddEl.style.width = w + "px";

    if (spaceBelow >= 135 || spaceBelow >= spaceAbove) {
      ddEl.style.top = (r.bottom + 4) + "px";
      ddEl.style.bottom = "auto";
      ddEl.style.maxHeight = Math.max(100, Math.min(230, spaceBelow)) + "px";
    } else {
      ddEl.style.top = "auto";
      ddEl.style.bottom = (window.innerHeight - r.top + 4) + "px";
      ddEl.style.maxHeight = Math.max(100, Math.min(230, spaceAbove)) + "px";
    }
  };

  const pickOption = (inp, val) => {
    delete inp.dataset.vuSkipCorrectVal;
    setInputVal(inp, val);
    closeDd();
  };

  const renderDd = (inp, fieldType) => {
    const raw = String(inp.value || "").trim();
    const options = getOptionsForInput(inp, fieldType);
    if (!options.length) {
      closeDd();
      return;
    }

    let matches;
    if (!raw) {
      matches = options.slice(0, 12).map((o) => ({ val: o.val, kind: "list", score: 500, sim: 1, numbersMatch: true }));
    } else {
      matches = rankCandidates(raw, options).slice(0, 10);
      // Se ja esta exatamente igual ao unico resultado, esconde
      if (matches.length === 1 && matches[0].val === raw) {
        closeDd();
        return;
      }
    }

    if (!matches.length) {
      closeDd();
      return;
    }

    const d = ensureDd();
    activeInp = inp;
    currentMatches = matches;
    selectedIdx = 0;

    d.innerHTML = matches.map((m, idx) => {
      const badge =
        m.kind === "fuzzy"
          ? `<span style="font-size:10px;font-weight:800;padding:2px 6px;border-radius:999px;background:#fef3c7;color:#92400e;">Corre\u00e7\u00e3o</span>`
          : m.kind === "prefix" && raw.length >= 2
          ? `<span style="font-size:10px;font-weight:800;padding:2px 6px;border-radius:999px;background:#dcfce7;color:#166534;">Completar</span>`
          : "";
      return (
        `<button type="button" data-ac-idx="${idx}" class="vu-ac-row" style="display:flex;justify-content:space-between;align-items:center;gap:8px;width:100%;padding:9px 12px;border:none;border-bottom:1px solid #f1f5f9;background:${idx === 0 ? "#eff6ff" : "#ffffff"};color:#0f172a;font-size:13px;font-weight:${idx === 0 ? "800" : "600"};text-align:left;cursor:pointer;">` +
          `<span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${m.val}</span>` +
          badge +
        `</button>`
      );
    }).join("");

    d.querySelectorAll(".vu-ac-row").forEach((btn) => {
      btn.addEventListener("mousedown", (ev) => {
        ev.preventDefault();
        const i = Number(btn.getAttribute("data-ac-idx"));
        if (currentMatches[i]) pickOption(inp, currentMatches[i].val);
      });
      btn.addEventListener("touchstart", (ev) => {
        ev.preventDefault();
        const i = Number(btn.getAttribute("data-ac-idx"));
        if (currentMatches[i]) pickOption(inp, currentMatches[i].val);
      }, { passive: false });
    });

    positionDd(inp);
    d.style.display = "block";
  };

  const tryAutoCorrect = (inp, fieldType) => {
    // Na descricao do instrumento apenas sugerimos, sem sobrescrever nomes novos
    if (fieldType === "desc") return;

    const raw = String(inp.value || "").trim();
    if (!raw || raw.length < 3) return;
    if (inp.dataset.vuSkipCorrectVal === raw) return;

    const options = getOptionsForInput(inp, fieldType);
    if (!options.length) return;

    // Se ja existe exatamente igual, nao faz nada
    if (options.some((o) => o.val === raw)) return;

    const ranked = rankCandidates(raw, options);
    if (!ranked.length) return;

    const best = ranked[0];
    const second = ranked[1];
    if (!best.numbersMatch) return;

    let shouldFix = false;

    // 1. Apenas diferenca de acento/maiuscula/espaco (ex: "tridimensional" -> "Tridimensional")
    if (best.kind === "exact") {
      shouldFix = true;
    }
    // 2. Prefixo unico e claro (ex: "Tridim" ou "tri di" -> "Tridimensional")
    else if (best.kind === "prefix" && compact(raw).length >= 4) {
      const otherPrefix = ranked.slice(1).some((r) => r.kind === "prefix" && r.numbersMatch);
      if (!otherPrefix) shouldFix = true;
    }
    // 3. Erro de digitacao claro (ex: "Tridimencional" -> "Tridimensional")
    else if (best.kind === "fuzzy" && compact(raw).length >= 5) {
      const gap = second ? best.score - second.score : 999;
      if (best.sim >= 0.76 && gap >= 50) shouldFix = true;
    }

    if (shouldFix && best.val !== raw) {
      setInputVal(inp, best.val);
      showUndoToast(inp, raw, best.val);
    }
  };

  /* -------------------- IDENTIFICACAO DOS CAMPOS DE FORMULARIO -------------------- */
  const classifyField = (inp) => {
    if (!inp || inp.tagName !== "INPUT") return null;
    const tp = String(inp.type || "text").toLowerCase();
    if (!["text", "search", ""].includes(tp)) return null;
    if (inp.disabled || inp.readOnly) return null;
    if (inp.closest("#vu-img-modal") || inp.closest("#vu-adm-inner") || inp.closest("#vu-dl-voith")) return null;

    const hint = getFieldHint(inp);
    if (/(codigo|code|patrimonio|faixa|data|valid|calibr|centro|custo|senha|login|busca|pesquis|filtrar)/.test(hint)) {
      return null;
    }

    const hasList = Boolean(inp.getAttribute("list") || inp.dataset.vuOrigList);
    if (/(localiz|local|armario|devolv|posse)/.test(hint)) return "local";
    if (/(setor|sector|area|chapa)/.test(hint)) return "setor";
    if (/(respons|tecnic|colaborad|portador|holder)/.test(hint)) return "resp";
    if (/(descri|instrumento)/.test(hint) && inp.closest("[role=dialog], .fixed.inset-0, .modal, form")) return "desc";
    if (hasList) return "local";
    return null;
  };

  const bindSmartInputs = () => {
    document.querySelectorAll("input").forEach((inp) => {
      if (inp.dataset.vuAutoBound === "1") return;
      const fieldType = classifyField(inp);
      if (!fieldType) return;

      inp.dataset.vuAutoBound = "1";
      inp.dataset.vuFieldType = fieldType;

      // Salva o id do datalist nativo para lermos as opcoes oficiais sem conflitar com o menu nativo
      const listId = inp.getAttribute("list");
      if (listId) {
        inp.dataset.vuOrigList = listId;
        inp.removeAttribute("list");
      }
      inp.setAttribute("autocomplete", "off");

      inp.addEventListener("focus", () => {
        setTimeout(() => renderDd(inp, fieldType), 60);
      });

      inp.addEventListener("input", () => {
        delete inp.dataset.vuSkipCorrectVal;
        renderDd(inp, fieldType);
      });

      inp.addEventListener("keydown", (ev) => {
        if (!ddEl || ddEl.style.display === "none" || activeInp !== inp || !currentMatches.length) return;
        if (ev.key === "ArrowDown") {
          ev.preventDefault();
          selectedIdx = (selectedIdx + 1) % currentMatches.length;
          ddEl.querySelectorAll(".vu-ac-row").forEach((b, i) => {
            b.style.background = i === selectedIdx ? "#eff6ff" : "#ffffff";
            b.style.fontWeight = i === selectedIdx ? "800" : "600";
          });
        } else if (ev.key === "ArrowUp") {
          ev.preventDefault();
          selectedIdx = (selectedIdx - 1 + currentMatches.length) % currentMatches.length;
          ddEl.querySelectorAll(".vu-ac-row").forEach((b, i) => {
            b.style.background = i === selectedIdx ? "#eff6ff" : "#ffffff";
            b.style.fontWeight = i === selectedIdx ? "800" : "600";
          });
        } else if (ev.key === "Enter" || ev.key === "Tab") {
          if (currentMatches[selectedIdx]) {
            if (ev.key === "Enter") ev.preventDefault();
            pickOption(inp, currentMatches[selectedIdx].val);
          }
        } else if (ev.key === "Escape") {
          closeDd();
        }
      });

      inp.addEventListener("blur", () => {
        setTimeout(() => {
          if (activeInp === inp) closeDd();
          tryAutoCorrect(inp, fieldType);
        }, 160);
      });
    });
  };

  // Garante autocorrecao tambem se clicar direto em "Salvar" sem sair do campo antes
  document.addEventListener("mousedown", (ev) => {
    const btn = ev.target && ev.target.closest ? ev.target.closest("button") : null;
    if (btn && /(salvar|confirmar|registrar)/.test(norm(btn.textContent))) {
      const focused = document.activeElement;
      if (focused && focused.dataset && focused.dataset.vuAutoBound === "1") {
        tryAutoCorrect(focused, focused.dataset.vuFieldType);
        closeDd();
      }
    }
    if (ddEl && ddEl.style.display !== "none" && !ddEl.contains(ev.target) && (!activeInp || !activeInp.contains(ev.target))) {
      closeDd();
    }
  }, true);

  if (window.visualViewport) {
    window.visualViewport.addEventListener("resize", () => {
      if (activeInp && ddEl && ddEl.style.display === "block") positionDd(activeInp);
    });
  }
  window.addEventListener("scroll", () => {
    if (activeInp && ddEl && ddEl.style.display === "block") positionDd(activeInp);
  }, true);

  let timer = null;
  const schedule = (delay = 160) => {
    if (timer) return;
    timer = setTimeout(() => { timer = null; bindSmartInputs(); }, delay);
  };

  const init = () => {
    schedule(220);
    document.addEventListener("click", () => schedule(120), true);
    const obs = new (window.__VoithSharedObserver || MutationObserver)((muts) => {
      for (let i = 0; i < muts.length; i++) {
        const tgt = muts[i].target;
        if (tgt && tgt.id && tgt.id.startsWith("vu-")) continue;
        schedule(180);
        break;
      }
    });
    obs.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["class", "hidden"] });
  };

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})();
/* VOITH_AUTOCOMPLETE_AUTOCORRECT_V1_END */



/* VOITH_TOP_COUNTER_V1_START */
(() => {
  "use strict";

  const norm = (s) => String(s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();

  const isVisible = (el) => {
    if (!el || !el.isConnected) return false;
    const cs = window.getComputedStyle(el);
    if (cs.display === "none" || cs.visibility === "hidden" || cs.opacity === "0") return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  };

  const findPerPageBar = () => {
    const labelEl = Array.from(document.querySelectorAll("span, div, p, label")).find((el) => {
      if (!isVisible(el) || el.closest("#vu-top-count-badge") || el.closest("#vu-img-modal")) return false;
      if (el.children.length > 0) return false;
      const t = norm(el.textContent);
      return t === "por pagina:" || t === "por pagina";
    });
    if (!labelEl) return null;

    let leftGroup = labelEl.parentElement;
    let rowBar = leftGroup ? leftGroup.parentElement : null;

    const hasTodosBtn = (node) =>
      Boolean(node && Array.from(node.querySelectorAll("button")).some((b) => norm(b.textContent) === "todos"));

    if (!hasTodosBtn(leftGroup) && hasTodosBtn(rowBar)) {
      leftGroup = rowBar;
      rowBar = leftGroup.parentElement;
    }

    if (rowBar && norm(rowBar.textContent || "").includes("dica:")) {
      return { rowBar, leftGroup };
    }
    if (leftGroup && norm(leftGroup.textContent || "").includes("dica:")) {
      return { rowBar: leftGroup, leftGroup: null };
    }
    return { rowBar: rowBar || leftGroup, leftGroup };
  };

  const readFooterCount = () => {
    const candidates = Array.from(document.querySelectorAll("div, span, p")).filter((el) => {
      if (!isVisible(el) || el.id === "vu-top-count-badge" || el.closest("#vu-top-count-badge") || el.closest("#vu-img-modal")) return false;
      if (el.children.length > 2) return false;
      const txt = String(el.textContent || "").trim();
      return txt.length >= 8 && txt.length <= 95 && /mostrando\s+.+\s+instrumento/i.test(norm(txt));
    });

    for (let i = 0; i < candidates.length; i++) {
      const raw = String(candidates[i].textContent || "").replace(/\s+/g, " ").trim();
      const m = raw.match(/mostrando\s+(\d+)\s*[\u2013\u2014-]\s*(\d+)\s+de\s+(\d+)\s+instrumento/i);
      if (m) {
        return { start: Number(m[1]), end: Number(m[2]), total: Number(m[3]) };
      }
      const m2 = raw.match(/(?:de|mostrando)\s+(\d+)\s+instrumento/i);
      if (m2) {
        const total = Number(m2[1]);
        return { start: total > 0 ? 1 : 0, end: total, total };
      }
    }

    const table = Array.from(document.querySelectorAll("table")).find((tb) => isVisible(tb) && !tb.closest("#vu-img-modal"));
    if (table) {
      const rows = Array.from(table.querySelectorAll("tbody tr")).filter((tr) => {
        if (!isVisible(tr)) return false;
        const t = norm(tr.textContent || "");
        return t.length > 0 && !/nenhum (item|instrumento|registro)/.test(t);
      });
      return { start: rows.length ? 1 : 0, end: rows.length, total: rows.length };
    }
    return null;
  };

  const renderTopCounter = () => {
    const barInfo = findPerPageBar();
    const existing = document.getElementById("vu-top-count-badge");

    if (!barInfo || !barInfo.rowBar) {
      if (existing) existing.remove();
      return;
    }

    const stats = readFooterCount();
    if (!stats) {
      if (existing) existing.remove();
      return;
    }

    const isDark =
      document.documentElement.classList.contains("dark") ||
      document.body.classList.contains("dark");

    let badge = existing;
    if (!badge || !barInfo.rowBar.contains(badge)) {
      if (badge) badge.remove();
      badge = document.createElement("div");
      badge.id = "vu-top-count-badge";

      if (barInfo.leftGroup && barInfo.leftGroup.parentElement === barInfo.rowBar) {
        barInfo.leftGroup.insertAdjacentElement("afterend", badge);
      } else {
        const todosBtn = Array.from(barInfo.rowBar.querySelectorAll("button")).find((b) => norm(b.textContent) === "todos");
        if (todosBtn) todosBtn.insertAdjacentElement("afterend", badge);
        else barInfo.rowBar.appendChild(badge);
      }
    }

    const isEmpty = stats.total === 0;
    const bg = isEmpty
      ? (isDark ? "rgba(245,158,11,.16)" : "#fffbeb")
      : (isDark ? "rgba(59,130,246,.18)" : "#eff6ff");
    const bd = isEmpty
      ? (isDark ? "rgba(251,191,36,.45)" : "#fcd34d")
      : (isDark ? "rgba(96,165,250,.45)" : "#bfdbfe");
    const colMain = isEmpty
      ? (isDark ? "#fde68a" : "#b45309")
      : (isDark ? "#93c5fd" : "#003399");
    const colSub = isDark ? "#cbd5e1" : "#475569";

    const label = stats.total === 1 ? "instrumento" : "instrumentos";
    const subRange =
      stats.total > 0 && (stats.start > 1 || stats.end < stats.total)
        ? ` <span style="font-weight:600;color:${colSub};">&bull; exibindo ${stats.start}&ndash;${stats.end}</span>`
        : "";
    const sig = `${stats.start}-${stats.end}-${stats.total}-${isDark ? "d" : "l"}`;

    if (badge.dataset.vuSig === sig) return;
    badge.dataset.vuSig = sig;

    badge.style.cssText =
      `display:inline-flex;align-items:center;gap:6px;padding:4px 11px;border-radius:999px;` +
      `background:${bg};border:1px solid ${bd};color:${colMain};font-size:12px;font-weight:800;` +
      `white-space:nowrap;margin:0 auto 0 12px;font-family:system-ui,-apple-system,Segoe UI,sans-serif;`;
    badge.innerHTML = `<span>${stats.total} ${label}</span>${subRange}`;
  };

  let timer = null;
  const schedule = (delay = 60) => {
    if (timer) return;
    timer = setTimeout(() => {
      timer = null;
      renderTopCounter();
    }, delay);
  };

  const init = () => {
    schedule(120);
    document.addEventListener("click", () => schedule(70), true);
    document.addEventListener("change", () => schedule(70), true);
    document.addEventListener("input", () => schedule(90), true);
    window.addEventListener("hashchange", () => schedule(120));

    const obs = new (window.__VoithSharedObserver || MutationObserver)((muts) => {
      for (let i = 0; i < muts.length; i++) {
        const tgt = muts[i].target;
        if (tgt && (tgt.id === "vu-top-count-badge" || (tgt.closest && tgt.closest("#vu-top-count-badge")))) continue;
        schedule(80);
        break;
      }
    });
    obs.observe(document.body, { childList: true, subtree: true, characterData: true });
  };

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})();
/* VOITH_TOP_COUNTER_V1_END */

/* VOITH_IMAGE_IMPORTER_V1_START */
(() => {
  "use strict";

  const TESSERACT_CDN = "https://cdn.jsdelivr.net/npm/tesseract.js@5/dist/tesseract.min.js";
  const TESSDATA_BEST_URL = "https://tessdata.projectnaptha.com/4.0.0_best";
  const LOST_CAT_STORAGE_KEY = "voith_lost_categories_v1";

  const LOST_CATEGORIES = {
    perdido:    { id: "perdido",    tag: "[PERDIDO]",    label: "Perdido",    fullLabel: "Perdido / Extraviado",    bg: "#fee2e2", color: "#b91c1c", border: "#fca5a5", placeholder: "Extraviado em campo / Não localizado" },
    desativado: { id: "desativado", tag: "[DESATIVADO]", label: "Desativado", fullLabel: "Desativado (Reativável)", bg: "#e0f2fe", color: "#0369a1", border: "#7dd3fc", placeholder: "Desativado temporariamente — pode ser reativado" }
  };

  const norm = (s) => String(s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();
  const compact = (s) => norm(s).replace(/[^a-z0-9]/g, "");
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  const isVisible = (el) => {
    if (!el || !el.isConnected) return false;
    const cs = window.getComputedStyle(el);
    if (cs.display === "none" || cs.visibility === "hidden" || cs.opacity === "0") return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  };

  const escHtml = (s) => String(s || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");

  const setControlValue = (el, val) => {
    if (!el) return false;
    const str = String(val == null ? "" : val).trim();

    if (el.tagName === "SELECT") {
      if (!str) return false;
      const target = norm(str);
      const opts = Array.from(el.options || []);
      const hit =
        opts.find((o) => norm(o.value) === target || norm(o.textContent) === target) ||
        opts.find((o) => norm(o.textContent).includes(target) || (target.length >= 4 && target.includes(norm(o.textContent))));
      if (hit) el.value = hit.value;
      else return false;
    } else {
      let finalVal = str;
      if (String(el.type || "").toLowerCase() === "date" && str) {
        const m = str.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
        if (m) finalVal = `${m[3]}-${m[2]}-${m[1]}`;
      }
      const proto = el.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      const desc = Object.getOwnPropertyDescriptor(proto, "value");
      if (desc && desc.set) desc.set.call(el, finalVal);
      else el.value = finalVal;
    }
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
    return true;
  };

  const getFieldHint = (el) => {
    const parts = [el.id, el.name, el.placeholder, el.getAttribute("aria-label")];
    if (el.id) {
      const lbl = document.querySelector(`label[for="${el.id}"]`);
      if (lbl) parts.push(lbl.textContent);
    }
    const closestLbl = el.closest("label");
    if (closestLbl) parts.push(closestLbl.textContent);
    if (el.previousElementSibling && String(el.previousElementSibling.textContent || "").length < 80) {
      parts.push(el.previousElementSibling.textContent);
    }
    if (el.parentElement) {
      const sib = el.parentElement.querySelector("label, span, p");
      if (sib && sib !== el && String(sib.textContent || "").length < 80) parts.push(sib.textContent);
      if (el.parentElement.previousElementSibling && String(el.parentElement.previousElementSibling.textContent || "").length < 80) {
        parts.push(el.parentElement.previousElementSibling.textContent);
      }
    }
    return norm(parts.filter(Boolean).join(" "));
  };

  const levenshtein = (a, b) => {
    const m = a.length, n = b.length;
    if (!m) return n;
    if (!n) return m;
    let prev = Array.from({ length: n + 1 }, (_, j) => j);
    let curr = new Array(n + 1);
    for (let i = 1; i <= m; i++) {
      curr[0] = i;
      for (let j = 1; j <= n; j++) {
        const cost = a[i - 1] === b[j - 1] ? 0 : 1;
        curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
      }
      const tmp = prev; prev = curr; curr = tmp;
    }
    return prev[n];
  };

  const similarity = (a, b) => {
    const maxL = Math.max(a.length, b.length);
    return maxL ? 1 - levenshtein(a, b) / maxL : 1;
  };

  const normalizeDateBR = (raw) => {
    const s = String(raw || "").trim();
    if (!s) return "";
    let m = s.match(/(\d{2})[\/.-](\d{2})[\/.-](\d{4})/);
    if (m) return `${m[1]}/${m[2]}/${m[3]}`;
    m = s.match(/(\d{4})-(\d{2})-(\d{2})/);
    if (m) return `${m[3]}/${m[2]}/${m[1]}`;
    const digits = s.replace(/\D/g, "");
    if (digits.length === 8) return `${digits.slice(0, 2)}/${digits.slice(2, 4)}/${digits.slice(4, 8)}`;
    return "";
  };

  /* -------------------- RASTREADOR DE ESCRITAS NA NUVEM + CATALOGO COMPLETO (v4.1) -------------------- */
  let fetchedInventoryPool = [];
  let cachedFleetList = [];
  let cachedFleetMap = new Map();
  let lastFleetScan = 0;
  let inFlightWrites = 0;
  let capturedCloudEndpoint = null;
  let cloudPullAttempted = false;

  const isInstrumentCodeLike = (val) => {
    if (typeof val !== "string") return false;
    const s = val.trim().toUpperCase();
    if (s.length < 4 || s.length > 26) return false;
    if (/^\d{2}:\d{2}/.test(s) || /^\d{4}-\d{2}-\d{2}/.test(s)) return false;
    return /^[A-Z]{1,4}[-]?\d{4,8}[A-Z0-9-]*$/.test(s);
  };

  const extractInventoryRecord = (o) => {
    if (!o || typeof o !== "object" || Array.isArray(o)) return null;
    let rawCode = o.code || o.codigo || o.cod || o.tag || o.patrimonio || o.instrument_code || o.id_instrumento || "";
    if (!rawCode && isInstrumentCodeLike(o.id)) rawCode = o.id;
    const code = String(rawCode || "").trim().toUpperCase();
    if (!code || code.length < 3 || code.length > 32 || /^\d{2}:\d{2}/.test(code) || /^\d{4}-\d{2}-\d{2}/.test(code)) return null;

    // Ignora registros claramente marcados como excluidos ou perdidos/baixados de outra tabela
    const stNorm = norm(o.status || o.situacao || "");
    if (o.deleted === true || o.isLost === true || o.lost === true) return null;
    if (stNorm === "perdido" || stNorm === "desativado" || stNorm === "baixado") return null;

    const desc = String(o.desc || o.descricao || o.description || o.name || o.instrumento || o.equipamento || o.nome || o.tipo || o.title || "").trim();
    const cc = String(o.cc || o.c_custo || o.centro_custo || o.centroCusto || o.costCenter || o.cost_center || o.custo || "").trim();
    const setor = String(o.setor || o.sector || o.setor_oficial || o.sec || o.area || o.departamento || o.dept || "").trim();
    const resp = String(o.responsavel || o.responsible || o.resp || o.tecnico || o.tech || o.owner || o.holder || "").trim();
    const local = String(o.local || o.loc || o.localizacao || o.location || o.armario || o.posse || "").trim();
    const lastCal = normalizeDateBR(
      o.ultima_calibracao || o.ultimaCalibracao || o.last_cal || o.lastCal || o.data_calibracao ||
      o.validade || o.val || o.next_cal || o.nextCal || o.proxima_calibracao || o.prox_calibracao || o.cal || o.dueDate || o.due_date || o.vencimento || ""
    );

    if (!desc && !setor && !cc && !lastCal && !resp && !local) return null;
    return { code, desc, cc, setor, resp, local, lastCal };
  };

  const upsertFleetRec = (rec, map) => {
    if (!rec) return;
    const prev = map.get(rec.code);
    if (!prev) {
      map.set(rec.code, rec);
    } else {
      map.set(rec.code, {
        code: rec.code,
        desc: prev.desc || rec.desc,
        cc: prev.cc || rec.cc,
        setor: prev.setor || rec.setor,
        resp: prev.resp || rec.resp,
        local: prev.local || rec.local,
        lastCal: prev.lastCal || rec.lastCal
      });
    }
  };

  const deepCollectRecords = (node, map, depth = 0, seenObjs = new WeakSet()) => {
    if (!node || typeof node !== "object" || depth > 4) return;
    if (seenObjs.has(node)) return;
    seenObjs.add(node);

    if (Array.isArray(node)) {
      const limit = Math.min(node.length, 2500);
      for (let i = 0; i < limit; i++) {
        const item = node[i];
        if (!item || typeof item !== "object") continue;
        const rec = extractInventoryRecord(item);
        if (rec) upsertFleetRec(rec, map);
        else if (depth < 3) deepCollectRecords(item, map, depth + 1, seenObjs);
      }
      return;
    }

    const recSelf = extractInventoryRecord(node);
    if (recSelf) {
      upsertFleetRec(recSelf, map);
      return;
    }

    const keys = Object.keys(node);
    const kLimit = Math.min(keys.length, 600);
    for (let i = 0; i < kLimit; i++) {
      const k = keys[i];
      if (/^(audit|logs|history|hist|perdido|lost|baixa|cautela|custody|lab|external|sent)/i.test(k)) continue;
      const val = node[k];
      if (val && typeof val === "object") {
        deepCollectRecords(val, map, depth + 1, seenObjs);
      }
    }
  };

  const waitForPendingWrites = async (maxMs = 4500) => {
    const start = Date.now();
    await sleep(350);
    while (inFlightWrites > 0 && Date.now() - start < maxMs) {
      await sleep(150);
    }
  };

  if (!window.__vuImgFleetFetchHookedV41 && typeof window.fetch === "function") {
    window.__vuImgFleetFetchHookedV41 = true;
    const origFetch = window.fetch.bind(window);
    window.fetch = function (...args) {
      const reqUrl = typeof args[0] === "string" ? args[0] : (args[0] && args[0].url) || "";
      const initObj = args[1] || {};
      const method = String(initObj.method || (args[0] && args[0].method) || "GET").toUpperCase();
      const isWrite = ["POST", "PUT", "PATCH", "DELETE"].includes(method);
      if (isWrite) inFlightWrites++;

      try {
        if (reqUrl.includes("/rest/v1/") && !/audit|log|perdido|lost|cautela|custody/i.test(reqUrl)) {
          const base = reqUrl.split("?")[0];
          const hdrs = initObj.headers || (args[0] && args[0].headers);
          if (hdrs) {
            const plainHdrs = {};
            if (typeof hdrs.forEach === "function") hdrs.forEach((v, k) => { plainHdrs[k] = v; });
            else Object.assign(plainHdrs, hdrs);
            if (plainHdrs.apikey || plainHdrs.Apikey || plainHdrs.Authorization || plainHdrs.authorization) {
              capturedCloudEndpoint = { url: base, headers: plainHdrs };
            }
          }
        }
      } catch (_) {}

      const p = origFetch(...args);
      p.then((res) => {
        if (isWrite) inFlightWrites = Math.max(0, inFlightWrites - 1);
        try {
          if (!res || !res.ok) return;
          if (!reqUrl.includes("/rest/v1/") && !reqUrl.includes("script.google.com")) return;
          if (/audit|log|perdido|lost|cautela|custody/i.test(reqUrl)) return;
          const ct = String((res.headers && res.headers.get("content-type")) || "");
          if (!ct.includes("json")) return;
          res.clone().json().then((data) => {
            const tmp = new Map();
            deepCollectRecords(data, tmp, 0);
            if (tmp.size >= 5) {
              fetchedInventoryPool = Array.from(tmp.values());
              lastFleetScan = 0;
            }
          }).catch(() => {});
        } catch (_) {}
      }).catch(() => {
        if (isWrite) inFlightWrites = Math.max(0, inFlightWrites - 1);
      });
      return p;
    };
  }

  // Descobre configuracao do Banco SQL (Supabase) salva no localStorage ou no script da pagina para puxar todos os codigos se necessario
  const pullCloudCatalogIfIncomplete = async () => {
    if (cloudPullAttempted) return;
    cloudPullAttempted = true;
    try {
      if (capturedCloudEndpoint) {
        const res = await window.fetch(`${capturedCloudEndpoint.url}?select=*&limit=2000`, {
          method: "GET",
          headers: capturedCloudEndpoint.headers
        });
        if (res && res.ok) {
          const data = await res.json();
          const tmp = new Map();
          deepCollectRecords(data, tmp, 0);
          if (tmp.size >= 5) {
            fetchedInventoryPool = Array.from(tmp.values());
            lastFleetScan = 0;
            return;
          }
        }
      }

      let sbUrl = "", sbKey = "";
      const scanText = (txt) => {
        if (!txt || typeof txt !== "string") return;
        if (!sbUrl) {
          const um = txt.match(/https:\/\/[a-z0-9-]+\.supabase\.co/i);
          if (um) sbUrl = um[0];
        }
        if (!sbKey) {
          const km = txt.match(/eyJ[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}/) || txt.match(/sb_publishable_[A-Za-z0-9_-]{20,}/);
          if (km) sbKey = km[0];
        }
      };

      for (let i = 0; i < localStorage.length; i++) {
        scanText(localStorage.getItem(localStorage.key(i)));
      }
      if (!sbUrl || !sbKey) {
        document.querySelectorAll("script").forEach((sc) => {
          if (sc.textContent && sc.textContent.includes("supabase.co")) scanText(sc.textContent);
        });
      }

      if (sbUrl && sbKey) {
        const hdrs = { apikey: sbKey, Authorization: `Bearer ${sbKey}`, Accept: "application/json" };
        const candidateTables = ["instruments", "instrumentos", "voith_instruments", "metrologia_instruments", "metrologia_state", "app_state"];
        for (let i = 0; i < candidateTables.length; i++) {
          const tbl = candidateTables[i];
          try {
            const r = await window.fetch(`${sbUrl}/rest/v1/${tbl}?select=*&limit=2000`, { headers: hdrs });
            if (!r || !r.ok) continue;
            const d = await r.json();
            const tmp = new Map();
            deepCollectRecords(d, tmp, 0);
            if (tmp.size >= 5) {
              fetchedInventoryPool = Array.from(tmp.values());
              capturedCloudEndpoint = { url: `${sbUrl}/rest/v1/${tbl}`, headers: hdrs };
              lastFleetScan = 0;
              break;
            }
          } catch (_) {}
        }
      }
    } catch (_) {}
  };

  const getInventoryCatalog = (force = false) => {
    const now = Date.now();
    if (!force && cachedFleetList.length >= 10 && now - lastFleetScan < 3500) {
      return { list: cachedFleetList, map: cachedFleetMap };
    }

    const map = new Map();
    if (fetchedInventoryPool.length) {
      fetchedInventoryPool.forEach((rec) => upsertFleetRec(rec, map));
    }

    // 1. Fontes conhecidas na janela
    [
      window.instruments,
      window.ITEMS,
      window.allInstruments,
      window.DATA,
      window.masterList,
      window.db && window.db.instruments,
      window.state && window.state.instruments,
      window.state && window.state.items,
      window.appState && window.appState.instruments
    ].forEach((src) => { if (src) deepCollectRecords(src, map, 0); });

    // 2. Varredura profunda em localStorage e sessionStorage (ignora logs e listas de perdidos)
    const scanStorage = (store) => {
      try {
        for (let i = 0; i < store.length; i++) {
          const k = store.key(i) || "";
          if (/voith_admin_audit|voith_lost_categories|audit|lost|perdido|baixa|cautela/i.test(k)) continue;
          const raw = store.getItem(k);
          if (!raw || raw.length < 30 || (raw[0] !== "[" && raw[0] !== "{")) continue;
          try {
            const parsed = JSON.parse(raw);
            deepCollectRecords(parsed, map, 0);
          } catch (_) {}
        }
      } catch (_) {}
    };
    scanStorage(localStorage);
    scanStorage(sessionStorage);

    // 3. Varredura em variaveis globais do window se ainda houver poucos itens
    if (map.size < 20) {
      try {
        const keys = Object.keys(window);
        for (let i = 0; i < keys.length; i++) {
          const k = keys[i];
          if (/^(webkit|moz|on|CSS|HTML|SVG|DOM|Intl|WebGL|Audio|Media|Performance|Navigator|VoithUpgrade)/i.test(k)) continue;
          let v;
          try { v = window[k]; } catch (_) { continue; }
          if (v && typeof v === "object") {
            if (Array.isArray(v) && v.length >= 5) deepCollectRecords(v, map, 0);
            else if (v.instruments || v.items || v.frota) deepCollectRecords(v, map, 0);
          }
        }
      } catch (_) {}
    }

    // 4. Complemento com linhas visiveis da tabela do Inventario (apenas fora da aba Perdidos)
    if (!isLostTabActive()) {
      document.querySelectorAll("table tbody tr").forEach((tr) => {
        if (tr.closest("#vu-img-modal")) return;
        const rowTxt = String(tr.textContent || "");
        const cm = rowTxt.match(/\b([A-Z]{2,4}[-]?\d{4,7}[A-Z0-9-]*)\b/);
        if (!cm) return;
        const code = cm[1].toUpperCase();
        if (map.has(code)) return;
        const tds = Array.from(tr.querySelectorAll("td"));
        const dm = rowTxt.match(/\b(\d{2}\/\d{2}\/\d{4})\b/);
        const ccm = rowTxt.match(/\b(\d{4}\s*[A-Z])\b/);
        const descTxt = String((tds[2] && tds[2].textContent) || "").replace(/Faixa:.*$/i, "").replace(/\s+/g, " ").trim();
        const setTxt = String((tds[3] && tds[3].textContent) || "").replace(/\s+/g, " ").trim();
        const locTxt = String((tds[4] && tds[4].textContent) || "").replace(/\s+/g, " ").trim();
        if (descTxt || setTxt) {
          map.set(code, { code, desc: descTxt, cc: ccm ? ccm[1] : "", setor: setTxt, resp: "", local: locTxt, lastCal: dm ? dm[1] : "" });
        }
      });
    }

    if (map.size > 0) {
      cachedFleetMap = map;
      cachedFleetList = Array.from(map.values()).sort((a, b) => a.code.localeCompare(b.code));
      lastFleetScan = now;
    }

    if (map.size < 50 && !cloudPullAttempted) {
      pullCloudCatalogIfIncomplete();
    }

    return { list: cachedFleetList, map: cachedFleetMap };
  };

  // Verificacao extra ao vivo na tabela do Inventario (usada como garantia se o catalogo em memoria estiver incompleto)
  const checkCodeViaLiveInventorySearch = async (code) => {
    const up = String(code || "").trim().toUpperCase();
    if (!up) return false;
    const invSearch = Array.from(document.querySelectorAll("input")).find((el) => {
      if (!isVisible(el) || el.closest("#vu-img-modal") || el.closest("#vu-img-progress")) return false;
      const tp = String(el.type || "text").toLowerCase();
      if (!["text", "search", ""].includes(tp)) return false;
      const sig = norm([el.placeholder, el.id, el.name].filter(Boolean).join(" "));
      return /buscar|pesquis|codigo|filtrar|instrumento/.test(sig) && !String((el.parentElement && el.parentElement.textContent) || "").includes("Ctrl K");
    });
    if (!invSearch) return false;
    const prevVal = invSearch.value;
    try {
      setControlValue(invSearch, up);
      await sleep(260);
      const found = Array.from(document.querySelectorAll("table tbody tr")).some((tr) => {
        if (!isVisible(tr) || tr.closest("#vu-img-modal")) return false;
        const txt = String(tr.textContent || "").toUpperCase();
        return new RegExp(`\\b${up.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`).test(txt);
      });
      return found;
    } finally {
      setControlValue(invSearch, prevVal);
      await sleep(100);
    }
  };

  const getFleetKnownValues = () => {
    const { list, map } = getInventoryCatalog();
    const resps = new Set();
    const descs = new Set();
    const setores = new Set([
      "Voith Turbo (Ferrovi\u00e1ria)",
      "Voith Turbo (Ferrovi\u00e1ria Redutor)",
      "Voith Turbo (Automotive)",
      "Voith Turbo (Industrial)",
      "Assist\u00eancia T\u00e9cnica Automotive",
      "Assist\u00eancia T\u00e9cnica Industrial",
      "Qualidade",
      "Vorecon",
      "Metrologia / Turbo"
    ]);
    const ccs = new Set();

    list.forEach((it) => {
      if (it.resp && it.resp.length >= 3) resps.add(it.resp);
      if (it.desc && it.desc.length >= 4) descs.add(it.desc);
      if (it.setor && it.setor.length >= 3) setores.add(it.setor);
      if (it.cc && it.cc.length >= 3) ccs.add(it.cc);
    });

    return {
      codes: new Set(map.keys()),
      map,
      resps: Array.from(resps),
      descs: Array.from(descs),
      setores: Array.from(setores),
      ccs: Array.from(ccs)
    };
  };

  /* -------------------- PERSISTENCIA DE CATEGORIAS DE PERDIDOS (PERDIDO / DESATIVADO) -------------------- */
  const loadLostCatMap = () => {
    try { return JSON.parse(localStorage.getItem(LOST_CAT_STORAGE_KEY) || "{}") || {}; }
    catch (_) { return {}; }
  };

  const saveLostCat = (code, catId) => {
    const c = String(code || "").trim().toUpperCase();
    const safeCat = catId === "desativado" ? "desativado" : "perdido";
    if (!c) return;
    const map = loadLostCatMap();
    map[c] = safeCat;
    try { localStorage.setItem(LOST_CAT_STORAGE_KEY, JSON.stringify(map)); } catch (_) {}
  };

  const removeLostCat = (code) => {
    const c = String(code || "").trim().toUpperCase();
    if (!c) return;
    const map = loadLostCatMap();
    if (map[c]) {
      delete map[c];
      try { localStorage.setItem(LOST_CAT_STORAGE_KEY, JSON.stringify(map)); } catch (_) {}
    }
  };

  const stripCategoryTag = (txt) => String(txt || "").replace(/^\s*\[(PERDIDO|VENCIDO|DESATIVADO)\]\s*/i, "").trim();

  const applyCategoryTag = (txt, catId) => {
    const safeCat = catId === "desativado" ? "desativado" : "perdido";
    const cfg = LOST_CATEGORIES[safeCat];
    const body = stripCategoryTag(txt);
    return body ? `${cfg.tag} ${body}` : cfg.tag;
  };

  const detectCategoryFromRow = (code, fullText) => {
    const raw = String(fullText || "");
    if (/\[DESATIVADO\]/i.test(raw)) return "desativado";
    if (/\[PERDIDO\]/i.test(raw)) return "perdido";
    const map = loadLostCatMap();
    const c = String(code || "").trim().toUpperCase();
    if (c && map[c] === "desativado") return "desativado";
    const n = norm(raw);
    if (/\b(desativad|inativ|suspens|reativ|reserva|fora de uso|standby)\b/.test(n)) return "desativado";
    return "perdido";
  };

  /* -------------------- LIMPEZA E CORRECAO POS-OCR -------------------- */
  const bestKnownMatch = (raw, candidates, minSim = 0.72) => {
    const q = norm(raw);
    if (!q || q.length < 4 || !candidates.length) return raw;
    let best = raw, bestScore = 0;
    for (let i = 0; i < candidates.length; i++) {
      const sim = similarity(q, norm(candidates[i]));
      if (sim > bestScore) { bestScore = sim; best = candidates[i]; }
    }
    return bestScore >= minSim ? best : raw;
  };

  const mapSectorName = (raw) => {
    const s = norm(raw);
    if (!s) return "";
    if (s.includes("ferrovi") && s.includes("redutor")) return "Voith Turbo (Ferrovi\u00e1ria Redutor)";
    if (s.includes("ferrovi") || s.includes("ferrov")) return "Voith Turbo (Ferrovi\u00e1ria)";
    if (s.includes("assist") && s.includes("automot")) return "Assist\u00eancia T\u00e9cnica Automotive";
    if (s.includes("automot") || s.includes("engate")) return "Voith Turbo (Automotive)";
    if (s.includes("assist") && s.includes("industr")) return "Assist\u00eancia T\u00e9cnica Industrial";
    if (s.includes("industr")) return "Voith Turbo (Industrial)";
    if (s.includes("qualid")) return "Qualidade";
    if (s.includes("vorecon")) return "Vorecon";
    if (s.includes("metrolog")) return "Metrologia / Turbo";
    const paren = String(raw || "").match(/\(([^)]+)\)/);
    return paren ? `Voith Turbo (${paren[1].trim()})` : String(raw || "").trim();
  };

  const cleanCodeOcr = (raw) => {
    let s = String(raw || "").toUpperCase().replace(/[^A-Z0-9-]/g, "");
    if (!s) return "";
    s = s.replace(/^AC[A-Z](\d{5,7})$/, "AC$1");
    s = s.replace(/^[1IL|]?AC(\d{5,7})$/, "AC$1");
    s = s.replace(/^(4C|AO|AG|A0)(\d{5,7})$/, "AC$2");
    const m = s.match(/^([A-Z]{2})([A-Z0-9]{5,7})(-[A-Z0-9]+)?$/);
    if (m) {
      const fixedNums = m[2]
        .replace(/[OQ]/g, "0").replace(/[IL]/g, "1").replace(/S/g, "5")
        .replace(/B/g, "8").replace(/Z/g, "2").replace(/G/g, "6");
      if (/^\d{5,7}$/.test(fixedNums)) s = m[1] + fixedNums + (m[3] || "");
    }
    return s;
  };

  const cleanDescOcr = (raw, knownDescs) => {
    let s = String(raw || "").replace(/[|\u00a6\[\]{}_~`^]+/g, " ").replace(/\s+/g, " ").trim();
    if (!s) return "";
    const fixes = [
      [/\bp[ao]g?qu?[ií1l]m[a-z\u00e0-\u00ff:]*/gi, "Paqu\u00edmetro"],
      [/\bmicr[oô0]m[a-z\u00e0-\u00ff:]*/gi, "Micr\u00f4metro"],
      [/\btorqu[ií1l]m[a-z\u00e0-\u00ff:]*/gi, "Torqu\u00edmetro"],
      [/\bman[oô0]m[a-z\u00e0-\u00ff:]*/gi, "Man\u00f4metro"],
      [/\bterm[oô0]m[a-z\u00e0-\u00ff:]*/gi, "Term\u00f4metro"],
      [/\bdinam[oô0]m[a-z\u00e0-\u00ff:]*/gi, "Dinam\u00f4metro"],
      [/\bmult[ií1l]m[a-z\u00e0-\u00ff:]*/gi, "Mult\u00edmetro"],
      [/\brel[oó0]g[ií1l][o0]/gi, "Rel\u00f3gio"],
      [/\bs[uú]bit[o0]/gi, "S\u00fabito"],
      [/\b[aá\u00e1]niv[ea]r[a-z\u00e0-\u00ff]*/gi, "Universal"],
      [/\bunivers[a-z\u00e0-\u00ff]*/gi, "Universal"],
      [/\bdig[ií1l]t[a-z\u00e0-\u00ff]*/gi, "Digital"],
      [/\bmedid[o0]r\b/gi, "Medidor"],
      [/\bbrilh[o0]\b/gi, "Brilho"],
      [/\bcalibrad[o0]r\b/gi, "Calibrador"],
      [/\bcomparad[o0]r\b/gi, "Comparador"],
      [/\bapalp[a-z\u00e0-\u00ff]*/gi, "Apalpador"],
      [/\bcamada\b/gi, "Camada"],
      [/\bespessura\b/gi, "Espessura"],
      [/\bprofund[a-z\u00e0-\u00ff]*/gi, "Profundidade"]
    ];
    fixes.forEach(([re, rep]) => { s = s.replace(re, rep); });
    s = s.replace(/\s+[Iil1|.:,;]{1,2}$/, "").replace(/^[Iil1|.:,;]{1,2}\s+/, "").trim();
    return bestKnownMatch(s, knownDescs, 0.74);
  };

  const cleanRespOcr = (raw, knownResps) => {
    let s = String(raw || "")
      .replace(/[0-9°ºª|\u00a6\[\]{}()\/\\.,;:'"`~]+/g, " ")
      .replace(/vo[ji]?ith\s*turbo/ig, " ")
      .replace(/([a-z\u00e0-\u00ff])([A-Z\u00c0-\u00dd])/g, "$1 $2")
      .replace(/\s+/g, " ")
      .trim();
    s = s.replace(/\s+[a-zA-Z]$/g, "").replace(/^[a-zA-Z]\s+/g, "").trim();
    if (!s) return "";
    return bestKnownMatch(s, knownResps, 0.66);
  };

  const cleanRangeNumOcr = (raw) => {
    return String(raw || "").trim()
      .replace(/[oO]/g, "0").replace(/[lI]/g, "1")
      .replace(/[^\d,.-]/g, "").replace(/\.+/g, ",").replace(/,+/g, ",")
      .replace(/^,+|,+$/g, "").trim();
  };

  const cleanCcOcr = (raw) => {
    let s = String(raw || "").toUpperCase().replace(/O/g, "0").replace(/[^A-Z0-9 ]/g, " ").replace(/\s+/g, " ").trim();
    const m = s.match(/(\d{4})\s*([A-Z])?/);
    return m ? (m[2] ? `${m[1]} ${m[2]}` : m[1]) : s;
  };

  const formatRange = (ini, fim) => {
    const a = cleanRangeNumOcr(ini), b = cleanRangeNumOcr(fim);
    if (a && b) return `${a} ~ ${b}`;
    return a || b || "";
  };

  /* -------------------- MOTOR OCR HD (TESSDATA_BEST + GRADE ADAPTATIVA + UNSHARP MASK) -------------------- */
  const loadTesseract = () => {
    if (window.Tesseract && (typeof window.Tesseract.createWorker === "function" || typeof window.Tesseract.recognize === "function")) {
      return Promise.resolve(window.Tesseract);
    }
    return new Promise((resolve, reject) => {
      const existing = document.querySelector(`script[src="${TESSERACT_CDN}"]`);
      if (existing) {
        existing.addEventListener("load", () => resolve(window.Tesseract));
        existing.addEventListener("error", () => reject(new Error("Falha ao carregar OCR.")));
        return;
      }
      const sc = document.createElement("script");
      sc.src = TESSERACT_CDN;
      sc.async = true;
      sc.onload = () => resolve(window.Tesseract);
      sc.onerror = () => reject(new Error("N\u00e3o foi poss\u00edvel carregar o motor OCR."));
      document.head.appendChild(sc);
    });
  };

  const createBestWorker = async (Tesseract, onProgress) => {
    try {
      onProgress("Carregando motor OCR de alta precis\u00e3o (tessdata_best)...");
      return await Tesseract.createWorker("por", 1, { langPath: TESSDATA_BEST_URL });
    } catch (_) {
      onProgress("Carregando motor OCR padr\u00e3o...");
      return await Tesseract.createWorker("por");
    }
  };

  const blobToImage = (blob) => new Promise((resolve, reject) => {
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error("Imagem inv\u00e1lida ou corrompida.")); };
    img.src = url;
  });

  const groupPositions = (arr, gap = 3) => {
    if (!arr.length) return [];
    const groups = [];
    let s = arr[0], e = arr[0];
    for (let i = 1; i < arr.length; i++) {
      if (arr[i] <= e + gap) e = arr[i];
      else { groups.push({ start: s, end: e, mid: Math.round((s + e) / 2), thick: e - s + 1 }); s = e = arr[i]; }
    }
    groups.push({ start: s, end: e, mid: Math.round((s + e) / 2), thick: e - s + 1 });
    return groups;
  };

  const applyUnsharpMask = (ctx, w, h, amount = 1.15) => {
    const srcImg = ctx.getImageData(0, 0, w, h);
    const src = srcImg.data;
    const out = new Uint8ClampedArray(src.length);
    for (let y = 0; y < h; y++) {
      const ym = Math.max(0, y - 1), yp = Math.min(h - 1, y + 1);
      for (let x = 0; x < w; x++) {
        const xm = Math.max(0, x - 1), xp = Math.min(w - 1, x + 1);
        const c = (y * w + x) * 4;
        const blur = (
          src[(ym * w + xm) * 4] + src[(ym * w + x) * 4] * 2 + src[(ym * w + xp) * 4] +
          src[(y  * w + xm) * 4] * 2 + src[c] * 4 + src[(y  * w + xp) * 4] * 2 +
          src[(yp * w + xm) * 4] + src[(yp * w + x) * 4] * 2 + src[(yp * w + xp) * 4]
        ) / 16;
        const sharp = Math.max(0, Math.min(255, Math.round(src[c] + amount * (src[c] - blur))));
        out[c] = out[c + 1] = out[c + 2] = sharp;
        out[c + 3] = 255;
      }
    }
    ctx.putImageData(new ImageData(out, w, h), 0, 0);
  };

  const detectAdaptiveGrid = (rawCanvas) => {
    const W = rawCanvas.width, H = rawCanvas.height;
    if (W < 240 || H < 55) return null;
    const ctx = rawCanvas.getContext("2d", { willReadFrequently: true });
    const data = ctx.getImageData(0, 0, W, H).data;

    const xStart = Math.floor(W * 0.02), xEnd = Math.ceil(W * 0.98);
    const xSpan = Math.max(1, xEnd - xStart);

    const rowDarkRatio = new Float32Array(H);
    const rowBlueRatio = new Float32Array(H);
    const rowMean = new Float32Array(H);

    for (let y = 0; y < H; y++) {
      let dark = 0, blue = 0, sum = 0;
      for (let x = xStart; x < xEnd; x++) {
        const idx = (y * W + x) * 4;
        const r = data[idx], g = data[idx + 1], b = data[idx + 2];
        const gray = 0.299 * r + 0.587 * g + 0.114 * b;
        sum += gray;
        if (gray < 236) dark++;
        if (b > r + 15 && b > 140) blue++;
      }
      rowDarkRatio[y] = dark / xSpan;
      rowBlueRatio[y] = blue / xSpan;
      rowMean[y] = sum / xSpan;
    }

    const hLineYs = [];
    for (let y = 0; y < H; y++) {
      if (rowBlueRatio[y] > 0.30) continue;
      const prevM = rowMean[Math.max(0, y - 2)];
      const nextM = rowMean[Math.min(H - 1, y + 2)];
      const localDrop = ((prevM + nextM) / 2) - rowMean[y];
      if (rowDarkRatio[y] > 0.54 || (rowDarkRatio[y] > 0.42 && localDrop > 10)) hLineYs.push(y);
    }

    const hGroups = groupPositions(hLineYs, 2);
    const yBounds = [];
    hGroups.forEach((g) => {
      if (g.thick <= 7) yBounds.push(g.mid);
      else { yBounds.push(g.start); yBounds.push(g.end); }
    });
    if (!yBounds.length || yBounds[0] > 8) yBounds.unshift(0);
    if (yBounds[yBounds.length - 1] < H - 8) yBounds.push(H - 1);

    const uniqueY = [];
    yBounds.sort((a, b) => a - b).forEach((y) => {
      if (!uniqueY.length || y - uniqueY[uniqueY.length - 1] >= 10) uniqueY.push(y);
    });

    const rowBands = [];
    for (let i = 0; i < uniqueY.length - 1; i++) {
      const y1 = uniqueY[i], y2 = uniqueY[i + 1], rh = y2 - y1;
      if (rh < 11 || rh > Math.max(95, H * 0.42)) continue;
      if (rowBlueRatio[Math.floor((y1 + y2) / 2)] > 0.25) continue;
      rowBands.push({ y1, y2, h: rh });
    }
    if (rowBands.length < 2) return null;

    const tableTop = rowBands[0].y1, tableBot = rowBands[rowBands.length - 1].y2;
    const tHeight = Math.max(1, tableBot - tableTop);

    const vLineXs = [];
    for (let x = 0; x < W; x++) {
      let dark = 0;
      for (let y = tableTop; y < tableBot; y++) {
        const idx = (y * W + x) * 4;
        const gray = 0.299 * data[idx] + 0.587 * data[idx + 1] + 0.114 * data[idx + 2];
        if (gray < 235) dark++;
      }
      if (dark / tHeight > 0.56) vLineXs.push(x);
    }

    const vGroups = groupPositions(vLineXs, 3);
    const xBounds = vGroups.map((g) => g.mid);
    if (!xBounds.length || xBounds[0] > 12) xBounds.unshift(0);
    if (xBounds[xBounds.length - 1] < W - 12) xBounds.push(W - 1);

    const uniqueX = [];
    xBounds.sort((a, b) => a - b).forEach((x) => {
      if (!uniqueX.length || x - uniqueX[uniqueX.length - 1] >= 22) uniqueX.push(x);
    });

    const colBands = [];
    for (let i = 0; i < uniqueX.length - 1; i++) {
      colBands.push({ x1: uniqueX[i], x2: uniqueX[i + 1], w: uniqueX[i + 1] - uniqueX[i] });
    }
    if (colBands.length < 4 || colBands.length > 14) return null;
    return { rowBands, colBands };
  };

  const cropCleanCellCanvas = (rawCanvas, x1, y1, x2, y2, isHeader = false) => {
    const rawW = x2 - x1, rawH = y2 - y1;
    const insetX = Math.min(5, Math.max(3, Math.floor(rawW * 0.03)));
    const insetRight = isHeader && rawW > 46 ? Math.min(20, Math.floor(rawW * 0.24)) : insetX;
    const insetY = Math.min(4, Math.max(2, Math.floor(rawH * 0.12)));

    const sx = Math.max(0, x1 + insetX), sy = Math.max(0, y1 + insetY);
    const sw = Math.max(4, x2 - insetRight - sx), sh = Math.max(4, y2 - insetY - sy);

    const rawCtx = rawCanvas.getContext("2d", { willReadFrequently: true });
    const src = rawCtx.getImageData(sx, sy, sw, sh);
    const d = src.data;

    let inkPixels = 0, minG = 255, bgSamples = [];
    for (let py = 0; py < sh; py++) {
      for (let px = 0; px < sw; px++) {
        const idx = (py * sw + px) * 4;
        const r = d[idx], g = d[idx + 1], b = d[idx + 2];
        const inGreenCorner = px < 13 && py < 13 && (g > r + 4 && g > b + 4);
        const isGreenMark = g > r + 14 && g > b + 14;
        if (inGreenCorner || isGreenMark) { d[idx] = d[idx + 1] = d[idx + 2] = 255; continue; }
        const gray = Math.round(0.299 * r + 0.587 * g + 0.114 * b);
        if (py === 0 || py === sh - 1) bgSamples.push(gray);
        if (gray < 200) inkPixels++;
        if (gray < minG) minG = gray;
        d[idx] = d[idx + 1] = d[idx + 2] = gray;
      }
    }
    if (inkPixels < 6) return null;

    bgSamples.sort((a, b) => a - b);
    const bgEst = bgSamples.length ? bgSamples[Math.floor(bgSamples.length * 0.75)] : 245;
    const whitePt = Math.max(190, Math.min(238, bgEst - 10));
    const blackPt = Math.min(110, Math.max(15, minG + 6));
    const span = Math.max(35, whitePt - blackPt);

    for (let i = 0; i < d.length; i += 4) {
      const g = d[i];
      const v = g >= whitePt ? 255 : (g <= blackPt ? 0 : Math.round(((g - blackPt) / span) * 255));
      d[i] = d[i + 1] = d[i + 2] = v;
    }

    const tmp = document.createElement("canvas");
    tmp.width = sw; tmp.height = sh;
    tmp.getContext("2d").putImageData(src, 0, 0);

    const scale = Math.min(5, Math.max(3.5, 110 / Math.max(sh, 10)));
    const outW = Math.round(sw * scale), outH = Math.round(sh * scale), pad = 32;
    const out = document.createElement("canvas");
    out.width = outW + pad * 2; out.height = outH + pad * 2;
    const octx = out.getContext("2d", { willReadFrequently: true });
    octx.fillStyle = "#ffffff";
    octx.fillRect(0, 0, out.width, out.height);
    octx.imageSmoothingEnabled = true;
    octx.imageSmoothingQuality = "high";
    octx.drawImage(tmp, pad, pad, outW, outH);
    applyUnsharpMask(octx, out.width, out.height, 1.1);
    return out;
  };

  const preprocessFreeImageHD = (img) => {
    const scale = Math.min(4, Math.max(2.6, 3000 / Math.max(img.width, 1)));
    const w = Math.min(4000, Math.round(img.width * scale));
    const h = Math.round(img.height * (w / img.width));
    const canvas = document.createElement("canvas");
    canvas.width = w; canvas.height = h;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, w, h);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(img, 0, 0, w, h);

    const imgData = ctx.getImageData(0, 0, w, h);
    const d = imgData.data;
    for (let i = 0; i < d.length; i += 4) {
      const r = d[i], g = d[i + 1], b = d[i + 2];
      if ((g > r + 14 && g > b + 14) || (b > r + 20 && b > 150)) { d[i] = d[i + 1] = d[i + 2] = 255; continue; }
      const gray = Math.round(0.299 * r + 0.587 * g + 0.114 * b);
      const v = gray > 224 ? 255 : (gray < 55 ? 0 : Math.round(((gray - 55) / 169) * 255));
      d[i] = d[i + 1] = d[i + 2] = v;
    }
    ctx.putImageData(imgData, 0, 0);
    applyUnsharpMask(ctx, w, h, 1.0);
    return canvas;
  };

  const mapHeaderToField = (txt, colIdx, totalCols) => {
    const h = norm(txt);
    if (/instrument|cod|tag|patrim/.test(h)) return "code";
    if (/descri|equip|nome/.test(h)) return "desc";
    if (/data|proxim|valid|cal/.test(h)) return "validade";
    if (/centro|custo|\bcc\b/.test(h)) return "cc";
    if (/setor|chapa|area/.test(h)) return "setor";
    if (/respons|tecnic|gestor/.test(h)) return "responsavel";
    if (/faixa.*inic|min/.test(h)) return "faixaIni";
    if (/faixa.*fin|max/.test(h)) return "faixaFim";
    if (/faixa|capac/.test(h)) return "faixa";
    if (totalCols === 8) return ["code", "desc", "validade", "cc", "setor", "responsavel", "faixaIni", "faixaFim"][colIdx] || "";
    return "";
  };

  const runSmartOcrOnBlob = async (blob, onProgress) => {
    const [Tesseract, img] = await Promise.all([loadTesseract(), blobToImage(blob)]);
    const known = getFleetKnownValues();

    const rawCanvas = document.createElement("canvas");
    rawCanvas.width = img.width; rawCanvas.height = img.height;
    const rctx = rawCanvas.getContext("2d", { willReadFrequently: true });
    rctx.fillStyle = "#ffffff";
    rctx.fillRect(0, 0, rawCanvas.width, rawCanvas.height);
    rctx.drawImage(img, 0, 0);

    const grid = detectAdaptiveGrid(rawCanvas);

    if (grid && typeof Tesseract.createWorker === "function") {
      onProgress(`Grade detectada (${grid.rowBands.length} faixas \u00d7 ${grid.colBands.length} colunas). Preparando OCR HD...`);
      const worker = await createBestWorker(Tesseract, onProgress);
      const readCell = async (canvas, isCodeOrNum = false) => {
        if (!canvas) return "";
        try {
          await worker.setParameters({
            tessedit_pageseg_mode: "7",
            load_system_dawg: isCodeOrNum ? "0" : "1",
            load_freq_dawg: isCodeOrNum ? "0" : "1",
            preserve_interword_spaces: "1"
          });
        } catch (_) {}
        const res = await worker.recognize(canvas);
        return String((res && res.data && res.data.text) || "").replace(/\r?\n/g, " ").replace(/\s+/g, " ").trim();
      };

      try {
        const nonEmptyRows = [];
        for (let r = 0; r < grid.rowBands.length; r++) {
          const rb = grid.rowBands[r];
          let filledCols = 0;
          for (let c = 0; c < grid.colBands.length; c++) {
            const cb = grid.colBands[c];
            if (cropCleanCellCanvas(rawCanvas, cb.x1, rb.y1, cb.x2, rb.y2, false)) filledCols++;
          }
          if (filledCols >= 2) nonEmptyRows.push(rb);
        }

        if (nonEmptyRows.length >= 2) {
          let startRow = 0;
          const colMap = new Array(grid.colBands.length).fill("");
          const firstRow = nonEmptyRows[0];
          const probe0 = await readCell(cropCleanCellCanvas(rawCanvas, grid.colBands[0].x1, firstRow.y1, grid.colBands[0].x2, firstRow.y2, true), false);
          const probe1 = await readCell(cropCleanCellCanvas(rawCanvas, grid.colBands[1].x1, firstRow.y1, grid.colBands[1].x2, firstRow.y2, true), false);

          if (/instrument|cod|tag|patrim/i.test(norm(probe0)) || /descri|equip/i.test(norm(probe1))) {
            startRow = 1;
            colMap[0] = mapHeaderToField(probe0, 0, grid.colBands.length) || "code";
            colMap[1] = mapHeaderToField(probe1, 1, grid.colBands.length) || "desc";
            onProgress("Mapeando colunas do cabe\u00e7alho...");
            for (let c = 2; c < grid.colBands.length; c++) {
              const hCell = cropCleanCellCanvas(rawCanvas, grid.colBands[c].x1, firstRow.y1, grid.colBands[c].x2, firstRow.y2, true);
              colMap[c] = mapHeaderToField(await readCell(hCell, false), c, grid.colBands.length);
            }
          }

          const std8 = ["code", "desc", "validade", "cc", "setor", "responsavel", "faixaIni", "faixaFim"];
          for (let c = 0; c < grid.colBands.length; c++) {
            if (!colMap[c] && std8[c]) colMap[c] = std8[c];
          }

          const dataRows = nonEmptyRows.slice(startRow);
          const items = [], tsvLines = [];

          for (let r = 0; r < dataRows.length; r++) {
            const rb = dataRows[r];
            onProgress(`Lendo linha ${r + 1} de ${dataRows.length} (Grade HD)...`);
            const rowObj = { code: "", desc: "", validade: "", cc: "", setor: "", responsavel: "", faixaIni: "", faixaFim: "", faixa: "" };

            for (let c = 0; c < grid.colBands.length; c++) {
              const field = colMap[c];
              if (!field) continue;
              const cb = grid.colBands[c];
              const cellCanvas = cropCleanCellCanvas(rawCanvas, cb.x1, rb.y1, cb.x2, rb.y2, false);
              if (!cellCanvas) continue;
              const rawTxt = await readCell(cellCanvas, ["code", "validade", "cc", "faixaIni", "faixaFim"].includes(field));

              if (field === "code") rowObj.code = cleanCodeOcr(rawTxt);
              else if (field === "desc") rowObj.desc = cleanDescOcr(rawTxt, known.descs);
              else if (field === "validade") rowObj.validade = normalizeDateBR(rawTxt);
              else if (field === "cc") rowObj.cc = cleanCcOcr(rawTxt);
              else if (field === "setor") rowObj.setor = mapSectorName(rawTxt);
              else if (field === "responsavel") rowObj.responsavel = cleanRespOcr(rawTxt, known.resps);
              else if (field === "faixaIni") rowObj.faixaIni = cleanRangeNumOcr(rawTxt);
              else if (field === "faixaFim") rowObj.faixaFim = cleanRangeNumOcr(rawTxt);
              else if (field === "faixa") rowObj.faixa = rawTxt;
            }

            if (!rowObj.faixa) rowObj.faixa = formatRange(rowObj.faixaIni, rowObj.faixaFim);
            if (rowObj.code || rowObj.desc) {
              items.push(rowObj);
              tsvLines.push([rowObj.code, rowObj.desc, rowObj.validade, rowObj.cc, rowObj.setor, rowObj.responsavel, rowObj.faixaIni, rowObj.faixaFim].join("\t"));
            }
          }

          if (items.length > 0) return { items, rawText: tsvLines.join("\n"), mode: "grid", cols: grid.colBands.length };
        }
      } finally {
        await worker.terminate();
      }
    }

    onProgress("Lendo imagem em modo livre HD...");
    const cleanCanvas = preprocessFreeImageHD(img);
    let text = "";
    if (typeof Tesseract.createWorker === "function") {
      const worker = await createBestWorker(Tesseract, onProgress);
      try {
        try { await worker.setParameters({ tessedit_pageseg_mode: "6", preserve_interword_spaces: "1" }); } catch (_) {}
        const res = await worker.recognize(cleanCanvas);
        text = (res && res.data && res.data.text) || "";
      } finally { await worker.terminate(); }
    } else {
      const res = await Tesseract.recognize(cleanCanvas, "por");
      text = (res && res.data && res.data.text) || "";
    }
    return { items: parseVoithLines(text), rawText: text, mode: "free", cols: 0 };
  };

  /* -------------------- PARSER DE EXCEL COLADO / TEXTO -------------------- */
  const parseTrailingDetails = (restRaw, known) => {
    let rest = String(restRaw || "").trim();
    let cc = "", setor = "", responsavel = "", faixaIni = "", faixaFim = "";
    if (!rest) return { cc, setor, responsavel, faixaIni, faixaFim };

    const ccm = rest.match(/^(\d{4}\s*[A-Z]?)\b/i);
    if (ccm) { cc = ccm[1].trim().toUpperCase(); rest = rest.slice(ccm[0].length).trim(); }
    const fm = rest.match(/['"`.,:|]*(-?\d+(?:[.,]\d+)?)\s+['"`.,:|]*(-?\d+(?:[.,]\d+)?)\s*$/);
    if (fm) { faixaIni = cleanRangeNumOcr(fm[1]); faixaFim = cleanRangeNumOcr(fm[2]); rest = rest.slice(0, fm.index).trim(); }

    const sm = rest.match(/(?:vo[ji]?ith\s*turbo\s*)?\(([^)]+)\)/i);
    if (sm) {
      setor = mapSectorName(sm[1]);
      rest = (rest.slice(0, sm.index) + " " + rest.slice(sm.index + sm[0].length)).trim();
    } else {
      const kw = rest.match(/(ferrovi[a\u00e1]ria(?:\s+redutor)?|automotive(?:\/engates)?|industrial|qualidade|vorecon|metrologia)/i);
      if (kw) {
        setor = mapSectorName(kw[1]);
        rest = (rest.slice(0, kw.index) + " " + rest.slice(kw.index + kw[0].length)).trim();
      }
    }
    responsavel = cleanRespOcr(rest, known.resps);
    return { cc, setor, responsavel, faixaIni, faixaFim };
  };

  const parseVoithLines = (rawText) => {
    const known = getFleetKnownValues();
    const lines = String(rawText || "").split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    const items = [], seen = new Set();

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];

      if (line.includes("\t")) {
        const cols = line.split("\t").map((c) => c.trim());
        while (cols.length && !cols[0]) cols.shift();
        if (cols.length < 2) continue;

        const c0Norm = norm(cols[0]);
        if (/^(instrumento|codigo|cod|patrimonio|tag|informacoes|listagem|total)$/.test(c0Norm)) continue;

        const code = cleanCodeOcr(cols[0]);
        if (!code || code.length < 3 || code.length > 30 || !/[A-Z0-9]/.test(code)) continue;
        if (seen.has(code)) continue;
        seen.add(code);

        const desc = cols[1] || "";
        let validade = normalizeDateBR(cols[2] || "");
        let cc = cols[3] || "";
        let setor = mapSectorName(cols[4] || "");
        let responsavel = cols[5] || "";
        let faixaIni = cols[6] || "";
        let faixaFim = cols[7] || "";

        if (!validade) {
          for (let c = 1; c < cols.length; c++) {
            const d = normalizeDateBR(cols[c]);
            if (d) { validade = d; break; }
          }
        }
        items.push({ code, desc, validade, cc, setor, responsavel, faixaIni, faixaFim, faixa: formatRange(faixaIni, faixaFim) });
        continue;
      }

      const clean = line.replace(/[|\u00a6\[\]{}]/g, " ").replace(/[_\u2014\u2013]+/g, " ").replace(/\s+/g, " ").trim();
      const cm = clean.match(/\b([A-Z]{2,4}\s*[-]?\s*\d{4,7}[A-Z0-9-]*)\b/i);
      if (!cm) continue;

      const code = cleanCodeOcr(cm[1]);
      if (!code || seen.has(code)) continue;
      seen.add(code);

      const afterCode = clean.slice(cm.index + cm[0].length).trim();
      const dm = afterCode.match(/\b(\d{2}[\/.-]\d{2}[\/.-]\d{4})\b/);
      let desc = "", validade = "", rest = "";
      if (dm) {
        desc = cleanDescOcr(afterCode.slice(0, dm.index), known.descs);
        validade = normalizeDateBR(dm[1]);
        rest = afterCode.slice(dm.index + dm[0].length).trim();
      } else {
        desc = cleanDescOcr(afterCode, known.descs);
      }

      const det = parseTrailingDetails(rest, known);
      items.push({
        code, desc, validade, cc: det.cc, setor: det.setor, responsavel: det.responsavel,
        faixaIni: det.faixaIni, faixaFim: det.faixaFim, faixa: formatRange(det.faixaIni, det.faixaFim)
      });
    }

    if (!items.length && lines.length) {
      const joined = lines.join(" ").replace(/[|\u00a6\[\]{}]/g, " ").replace(/\s*:\s*/g, " ").replace(/\s+/g, " ").trim();
      const dm = joined.match(/\b(\d{2}[\/.-]\d{2}[\/.-]\d{4})\b/);
      if (dm) {
        const desc = cleanDescOcr(joined.slice(0, dm.index), known.descs);
        const validade = normalizeDateBR(dm[1]);
        const rest = joined.slice(dm.index + dm[0].length).trim();
        const det = parseTrailingDetails(rest, known);
        items.push({
          code: "", desc, validade, cc: det.cc, setor: det.setor, responsavel: det.responsavel,
          faixaIni: det.faixaIni, faixaFim: det.faixaFim, faixa: formatRange(det.faixaIni, det.faixaFim), missingCode: true
        });
      }
    }
    return items;
  };

  /* -------------------- LOCALIZADORES DE MODAIS NATIVOS -------------------- */
  const findSaveBtnIn = (root, requireEnabled = false) => {
    if (!root) return null;
    const btns = Array.from(root.querySelectorAll("button")).filter((b) => isVisible(b) && (!requireEnabled || !b.disabled));
    const exact = btns.find((b) => /^(salvar|cadastrar|criar|adicionar|gravar|confirmar)$/.test(norm(b.textContent)));
    if (exact) return exact;
    return btns.find((b) => {
      const t = norm(b.textContent);
      return /(salvar|cadastrar|criar|gravar)/.test(t) && !/(proximo|cancelar|fechar|novo item|imagem|limpar|atalho|perdido)/.test(t);
    }) || null;
  };

  const closeNativeModal = (card) => {
    if (!card || !isVisible(card)) return;
    const cBtn = Array.from(card.querySelectorAll("button")).find((b) => {
      if (!isVisible(b)) return false;
      const raw = String(b.textContent || "").trim();
      const t = norm(b.textContent);
      return raw === "\u00d7" || raw === "x" || raw === "X" || raw === "\u2715" || t === "cancelar" || t === "fechar";
    });
    if (cBtn) cBtn.click();
  };

  const findOpenLostCreateModal = () => {
    const headers = Array.from(document.querySelectorAll("h1, h2, h3, h4, div, span")).filter((el) => {
      if (!isVisible(el) || el.closest("#vu-img-modal") || el.closest("#vu-img-progress")) return false;
      if (el.children.length > 3) return false;
      const t = norm(el.textContent);
      return t.length <= 50 && (t.includes("cadastrar perdido") || t === "perdido / desativado");
    });

    for (let i = headers.length - 1; i >= 0; i--) {
      let cur = headers[i].parentElement;
      for (let depth = 0; depth < 8 && cur && cur !== document.body; depth++) {
        if (cur.id && cur.id.startsWith("vu-")) break;
        const inputs = Array.from(cur.querySelectorAll("input:not([type=hidden]):not([type=checkbox]), textarea, select")).filter(isVisible);
        const saveBtn = findSaveBtnIn(cur, false);
        if (inputs.length >= 4 && saveBtn && !String(cur.textContent || "").includes("Monitoramento de Frota")) return cur;
        cur = cur.parentElement;
      }
    }
    return null;
  };

  const findLostTabButton = () => {
    return Array.from(document.querySelectorAll("button")).find((b) => {
      if (!isVisible(b) || b.closest("#vu-img-modal") || b.closest("#vu-lost-subbar")) return false;
      const t = norm(b.textContent);
      return /^perdidos\s*\(\d+\)$/.test(t) || t === "perdidos" || t.includes("perdidos / desativados");
    }) || null;
  };

  const findOpenLostCreateButton = () => {
    return Array.from(document.querySelectorAll("button")).find((b) => {
      if (!isVisible(b) || b.closest("#vu-img-modal") || b.closest("#vu-lost-subbar")) return false;
      const t = norm(b.textContent);
      return (
        t.includes("cadastrar perdido") || t.includes("novo perdido") || t.includes("adicionar perdido") ||
        t.includes("registrar perdido") || t.includes("+ perdido") || t.includes("perdido / desativado")
      );
    }) || null;
  };

  const ensureOnLabBaixasLostTab = async () => {
    let btn = findOpenLostCreateButton();
    if (btn) return btn;
    const labNav = Array.from(document.querySelectorAll("aside button, aside a, nav button, nav a, button")).find((b) => {
      if (!isVisible(b) || b.closest("#vu-img-modal") || b.closest("#vu-img-progress")) return false;
      const t = norm(b.textContent);
      return t.includes("lab & baixas") || t.includes("lab e baixas") || t === "baixas";
    });
    if (labNav) { labNav.click(); await sleep(360); }
    const lostTab = findLostTabButton();
    if (lostTab) { lostTab.click(); await sleep(320); }
    for (let k = 0; k < 10; k++) {
      btn = findOpenLostCreateButton();
      if (btn) return btn;
      await sleep(120);
    }
    return null;
  };

  const findNewItemButton = () => {
    return Array.from(document.querySelectorAll("button")).find((b) => {
      if (!isVisible(b) || b.closest("#vu-img-modal") || b.closest("#vu-bulk-modal")) return false;
      const t = norm(b.textContent);
      if (t.includes("novo item") || t === "+ novo" || t.includes("novo instrumento")) return true;
      if (t === "+" && b.getBoundingClientRect().top < 90) return true;
      return false;
    }) || null;
  };

  const findInstrumentFormDrawer = () => {
    const anchors = Array.from(document.querySelectorAll("label, span, p, div, h1, h2, h3")).filter((el) => {
      if (!isVisible(el) || el.closest("#vu-img-modal") || el.closest("#vu-img-progress") || el.closest("#vu-bulk-modal")) return false;
      if (el.children.length > 2) return false;
      const t = norm(el.textContent);
      return t.length >= 5 && t.length <= 50 && /^(descricao do instrumento|localizacao fisica|status metrologico|faixa minima|novo instrumento|novo item)/.test(t);
    });

    for (let i = anchors.length - 1; i >= 0; i--) {
      let cur = anchors[i].parentElement;
      for (let depth = 0; depth < 10 && cur && cur !== document.body; depth++) {
        if (cur.id && cur.id.startsWith("vu-")) break;
        const controls = Array.from(cur.querySelectorAll("input:not([type=hidden]):not([type=checkbox]), select, textarea")).filter(isVisible);
        const saveBtn = findSaveBtnIn(cur, false);
        const hasMainApp = Boolean(cur.querySelector("aside nav")) || String(cur.textContent || "").includes("Monitoramento de Frota");
        if (controls.length >= 4 && saveBtn && !hasMainApp) return cur;
        cur = cur.parentElement;
      }
    }
    return null;
  };

  const isDrawerInEditMode = (card) => {
    if (!card || !isVisible(card)) return true;
    const visBtns = Array.from(card.querySelectorAll("button")).filter(isVisible);
    if (visBtns.some((b) => {
      const t = norm(b.textContent);
      return t === "excluir" || t.includes("mover p/ perdidos") || t === "cautela" || t === "copiar";
    })) return true;

    const visHeads = Array.from(card.querySelectorAll("h1, h2, h3, h4, span, div")).filter((el) => {
      if (!isVisible(el) || el.children.length > 2) return false;
      const len = String(el.textContent || "").trim().length;
      return len > 0 && len <= 75;
    });
    if (visHeads.some((el) => /^novo (instrumento|item)/.test(norm(el.textContent)))) return false;
    return visHeads.some((el) => /\b[a-z]{2}\d{4,}\b/.test(norm(el.textContent)));
  };

  const isOnLostScreen = () => {
    if (findOpenLostCreateModal() || findOpenLostCreateButton() || findLostTabButton()) return true;
    const hash = norm(window.location.hash || "");
    return hash.includes("lab") || hash.includes("lost") || hash.includes("baixa");
  };

  /* -------------------- FILA 1: CRIAR NOVOS NO INVENTARIO (COM TRAVA DE DUPLICIDADE + BANCO REAL) -------------------- */
  let queueBypassManualDupGuard = false;

  const createInventoryQueue = async (rows) => {
    const impModal = document.getElementById("vu-img-modal");
    if (impModal) impModal.remove();

    let prog = document.getElementById("vu-img-progress");
    if (prog) prog.remove();
    prog = document.createElement("div");
    prog.id = "vu-img-progress";
    prog.style.cssText = "position:fixed;top:16px;left:50%;transform:translateX(-50%);z-index:2147483050;width:min(490px,93vw);background:#0b1f44;color:#ffffff;border:1px solid #38bdf8;border-radius:14px;padding:14px 16px;box-shadow:0 20px 50px rgba(0,0,0,.45);font-family:system-ui,-apple-system,sans-serif;";
    document.body.appendChild(prog);

    const { map: invMap } = getInventoryCatalog(true);
    const batchCreated = new Set();
    const ok = [], dupSkipped = [], fail = [];

    const drawProg = (idx, code, msg) => {
      const pct = Math.round((idx / rows.length) * 100);
      prog.innerHTML =
        `<div style="display:flex;justify-content:space-between;font-size:13px;font-weight:800;">` +
          `<span>Salvando no Banco de Dados (${idx}/${rows.length})</span><span style="color:#7dd3fc;">${pct}%</span>` +
        `</div>` +
        `<div style="font-size:12px;color:#cbd5e1;margin:6px 0 8px;">${msg}${code ? " \u2014 <strong>" + escHtml(code) + "</strong>" : ""}</div>` +
        `<div style="height:7px;background:rgba(255,255,255,.15);border-radius:999px;overflow:hidden;"><div style="height:100%;width:${pct}%;background:#22c55e;transition:width .2s;"></div></div>`;
    };

    queueBypassManualDupGuard = true;
    try {
      for (let i = 0; i < rows.length; i++) {
        const it = rows[i];
        const codeUp = String(it.code || "").trim().toUpperCase();
        drawProg(i, codeUp, "Verificando se o c\u00f3digo j\u00e1 est\u00e1 cadastrado");

        // Trava definitiva contra duplicidade (catalogo completo + verificacao ao vivo se catalogo incompleto)
        let alreadyExists = invMap.has(codeUp) || batchCreated.has(codeUp);
        if (!alreadyExists && invMap.size < 50) {
          alreadyExists = await checkCodeViaLiveInventorySearch(codeUp);
        }
        if (alreadyExists) {
          dupSkipped.push(codeUp);
          drawProg(i + 1, codeUp, "Ignorado \u2014 C\u00f3digo j\u00e1 cadastrado");
          continue;
        }

        drawProg(i, codeUp, "Abrindo cadastro e gravando no banco");

        let card = findInstrumentFormDrawer();
        if (card && isDrawerInEditMode(card)) { closeNativeModal(card); await sleep(250); card = null; }

        if (!card) {
          const newBtn = findNewItemButton();
          if (!newBtn) { fail.push(`${codeUp} (bot\u00e3o + Novo Item n\u00e3o encontrado)`); continue; }
          newBtn.click();
          for (let t = 0; t < 30; t++) {
            await sleep(100);
            card = findInstrumentFormDrawer();
            if (card) break;
          }
        }

        if (!card) { fail.push(`${codeUp} (janela de cadastro n\u00e3o abriu)`); continue; }

        const controls = Array.from(card.querySelectorAll("input, select, textarea")).filter((el) => {
          if (!isVisible(el) || el.disabled || el.readOnly) return false;
          const tp = String(el.type || "").toLowerCase();
          return !["hidden", "checkbox", "radio", "file", "submit", "button"].includes(tp);
        });

        const used = new Set();
        const fillBy = (val, regex, excludeRegex, tagFilter) => {
          if (!val) return false;
          const target = controls.find((el) => {
            if (used.has(el)) return false;
            if (tagFilter && !tagFilter(el)) return false;
            const h = getFieldHint(el);
            if (excludeRegex && excludeRegex.test(h)) return false;
            return regex.test(h);
          });
          if (target && setControlValue(target, val)) { used.add(target); return true; }
          return false;
        };

        const filledCode = fillBy(codeUp, /(codigo|code|patrimonio|tag|identif|ac4)/, /(setor|centro|custo)/);
        if (!filledCode && controls[0]) { setControlValue(controls[0], codeUp); used.add(controls[0]); }
        if (it.cc) fillBy(it.cc, /(centro|custo|cc)/, /(obs)/);
        fillBy(it.desc, /(descri|instrument|nome|equip|modelo|tipo)/, /(codigo|code|setor|respons|faixa|obs|centro)/);

        const filledIni = fillBy(it.faixaIni, /(faixa\s*min|minima|min|inicial)/, /(final|max)/);
        const filledFim = fillBy(it.faixaFim, /(faixa\s*max|maxima|max|final)/, /(inic|min)/);
        if (!filledIni && !filledFim) fillBy(it.faixa, /(faixa|capac|range|medicao|escala)/, /(setor|data|valid)/);

        fillBy(it.setor, /(setor|sector|area|chapa|divis|depart)/, /(local|armario|respons)/);
        fillBy(it.responsavel, /(respons|tecnic|colaborad|gestor|owner|holder)/, /(setor|local|armario)/);

        const filledDate =
          fillBy(it.validade, /(valid|proxim|prox|venc|calibr|data)/, /(ultima|emiss|aquis|compra|cadast)/, (el) => el.type === "date") ||
          fillBy(it.validade, /(valid|proxim|prox|venc|calibr|data)/, /(ultima|emiss|aquis|compra|cadast|period|meses)/);
        if (!filledDate && it.validade) {
          const anyDate = controls.find((el) => !used.has(el) && el.type === "date");
          if (anyDate && setControlValue(anyDate, it.validade)) used.add(anyDate);
        }

        await sleep(220);
        const saveBtn = findSaveBtnIn(card, true) || findSaveBtnIn(card, false);
        if (!saveBtn) { fail.push(`${codeUp} (bot\u00e3o salvar n\u00e3o encontrado)`); closeNativeModal(card); continue; }

        saveBtn.click();
        await waitForPendingWrites(2500);
        await sleep(700);

        const stillOpen = findInstrumentFormDrawer();
        if (stillOpen) { closeNativeModal(stillOpen); await sleep(240); }

        batchCreated.add(codeUp);
        upsertFleetRec({ code: codeUp, desc: it.desc || "", cc: it.cc || "", setor: it.setor || "", resp: it.responsavel || "", local: "", lastCal: it.validade || "" }, cachedFleetMap);
        cachedFleetList = Array.from(cachedFleetMap.values()).sort((a, b) => a.code.localeCompare(b.code));

        ok.push(codeUp);
        drawProg(i + 1, codeUp, "Salvo no banco de dados");
      }

      if (ok.length > 0) {
        drawProg(rows.length, "", "Finalizando sincroniza\u00e7\u00e3o com a nuvem...");
        await waitForPendingWrites(4500);
      }
    } finally {
      queueBypassManualDupGuard = false;
    }

    const hasAlerts = dupSkipped.length > 0 || fail.length > 0;
    prog.innerHTML =
      `<div style="display:flex;justify-content:space-between;align-items:center;gap:10px;">` +
        `<div style="font-size:13.5px;font-weight:800;color:${hasAlerts ? "#fde047" : "#86efac"};">Conclu\u00eddo: ${ok.length} de ${rows.length} salvo(s) no banco</div>` +
        `<button type="button" id="vu-img-prog-close" style="padding:4px 10px;border-radius:6px;border:1px solid rgba(255,255,255,.35);background:transparent;color:#fff;font-weight:700;font-size:11.5px;cursor:pointer;">Fechar</button>` +
      `</div>` +
      (dupSkipped.length ? `<div style="margin-top:6px;font-size:11.5px;color:#fde68a;"><strong>C\u00f3digo j\u00e1 cadastrado (n\u00e3o duplicados):</strong> ${escHtml(dupSkipped.join(", "))}</div>` : "") +
      (fail.length ? `<div style="margin-top:5px;font-size:11.5px;color:#fecaca;"><strong>N\u00e3o criados:</strong> ${escHtml(fail.join(", "))}</div>` : "") +
      (!hasAlerts ? `<div style="margin-top:6px;font-size:11.5px;color:#cbd5e1;">Todos os novos instrumentos foram gravados no banco de dados e sincronizados.</div>` : "");
    prog.querySelector("#vu-img-prog-close").onclick = () => prog.remove();
    setTimeout(() => { if (prog && prog.isConnected && !hasAlerts) prog.remove(); }, 7500);
  };

  /* -------------------- FILA 2: CRIAR PERDIDOS / DESATIVADOS NO MODAL NATIVO -------------------- */
  const createLostQueue = async (rows) => {
    const impModal = document.getElementById("vu-img-modal");
    if (impModal) impModal.remove();

    let prog = document.getElementById("vu-img-progress");
    if (prog) prog.remove();
    prog = document.createElement("div");
    prog.id = "vu-img-progress";
    prog.style.cssText = "position:fixed;top:16px;left:50%;transform:translateX(-50%);z-index:2147483050;width:min(470px,92vw);background:#4c0519;color:#ffffff;border:1px solid #fb7185;border-radius:14px;padding:14px 16px;box-shadow:0 20px 50px rgba(0,0,0,.45);font-family:system-ui,-apple-system,sans-serif;";
    document.body.appendChild(prog);

    const { map: invMap } = getInventoryCatalog();
    const ok = [], fail = [];
    const drawProg = (idx, code, msg) => {
      const pct = Math.round((idx / rows.length) * 100);
      prog.innerHTML =
        `<div style="display:flex;justify-content:space-between;font-size:13px;font-weight:800;">` +
          `<span>Cadastrando Perdidos / Desativados (${idx}/${rows.length})</span><span style="color:#fda4af;">${pct}%</span>` +
        `</div>` +
        `<div style="font-size:12px;color:#ffe4e6;margin:6px 0 8px;">${msg}${code ? " \u2014 <strong>" + escHtml(code) + "</strong>" : ""}</div>` +
        `<div style="height:7px;background:rgba(255,255,255,.15);border-radius:999px;overflow:hidden;"><div style="height:100%;width:${pct}%;background:#fb7185;transition:width .2s;"></div></div>`;
    };

    for (let i = 0; i < rows.length; i++) {
      const rawIt = rows[i];
      const invRef = invMap.get(String(rawIt.code || "").toUpperCase()) || {};
      const it = {
        ...rawIt,
        desc: rawIt.desc || invRef.desc || "",
        cc: rawIt.cc || invRef.cc || "",
        setor: rawIt.setor || invRef.setor || "",
        validade: rawIt.validade || invRef.lastCal || ""
      };
      const catId = it.category === "desativado" ? "desativado" : "perdido";
      drawProg(i, it.code, `Abrindo cadastro (${LOST_CATEGORIES[catId].label})`);

      let modal = findOpenLostCreateModal();
      if (!modal) {
        const openBtn = await ensureOnLabBaixasLostTab();
        if (!openBtn) { fail.push(`${it.code} (bot\u00e3o Cadastrar Perdido n\u00e3o encontrado)`); continue; }
        openBtn.click();
        for (let t = 0; t < 25; t++) {
          await sleep(100);
          modal = findOpenLostCreateModal();
          if (modal) break;
        }
      }

      if (!modal) { fail.push(`${it.code} (modal Cadastrar Perdido n\u00e3o abriu)`); continue; }

      const controls = Array.from(modal.querySelectorAll("input, textarea, select")).filter((el) => {
        if (!isVisible(el) || el.disabled || el.readOnly) return false;
        const tp = String(el.type || "").toLowerCase();
        return !["hidden", "checkbox", "radio", "file", "submit", "button"].includes(tp);
      });

      const used = new Set();
      const fillBy = (val, regex, excludeRegex) => {
        if (!val) return false;
        const target = controls.find((el) => {
          if (used.has(el)) return false;
          const h = getFieldHint(el);
          if (excludeRegex && excludeRegex.test(h)) return false;
          return regex.test(h);
        });
        if (target && setControlValue(target, val)) { used.add(target); return true; }
        return false;
      };

      if (!fillBy(it.code, /(codigo|code|patrimonio)/, /(custo|setor)/) && controls[0]) { setControlValue(controls[0], it.code); used.add(controls[0]); }
      if (it.cc && !fillBy(it.cc, /(c\.?\s*custo|centro|custo|cc)/, /(codigo|obs)/) && controls[1] && !used.has(controls[1])) { setControlValue(controls[1], it.cc); used.add(controls[1]); }
      if (it.desc && !fillBy(it.desc, /(descri|instrument|equip)/, /(codigo|custo|motivo|obs)/) && controls[2] && !used.has(controls[2])) { setControlValue(controls[2], it.desc); used.add(controls[2]); }
      if (it.setor && !fillBy(it.setor, /(setor|sector|area)/, /(motivo|obs)/) && controls[3] && !used.has(controls[3])) { setControlValue(controls[3], it.setor); used.add(controls[3]); }
      if (it.validade && !fillBy(it.validade, /(ultima|calibr|data|dd\/mm)/, /(motivo|obs)/) && controls[4] && !used.has(controls[4])) { setControlValue(controls[4], it.validade); used.add(controls[4]); }

      const motivoFinal = applyCategoryTag(it.motivo || "", catId);
      if (!fillBy(motivoFinal, /(motivo|observ|extraviad|sucat|obs)/, /(codigo|setor)/)) {
        const lastCtrl = controls[controls.length - 1];
        if (lastCtrl && !used.has(lastCtrl)) setControlValue(lastCtrl, motivoFinal);
      }

      saveLostCat(it.code, catId);
      await sleep(180);

      const saveBtn = findSaveBtnIn(modal, true) || findSaveBtnIn(modal, false);
      if (!saveBtn) { fail.push(`${it.code} (bot\u00e3o Salvar n\u00e3o encontrado)`); closeNativeModal(modal); continue; }

      saveBtn.click();
      await waitForPendingWrites(2200);
      await sleep(650);

      const stillOpen = findOpenLostCreateModal();
      if (stillOpen) { closeNativeModal(stillOpen); await sleep(220); }

      ok.push(it.code);
      drawProg(i + 1, it.code, `Salvo em ${LOST_CATEGORIES[catId].label}`);
    }

    if (ok.length > 0) await waitForPendingWrites(4000);

    prog.innerHTML =
      `<div style="display:flex;justify-content:space-between;align-items:center;gap:10px;">` +
        `<div style="font-size:13.5px;font-weight:800;color:${fail.length ? "#fde047" : "#86efac"};">Conclu\u00eddo: ${ok.length} de ${rows.length} cadastrado(s) em Perdidos/Desativados</div>` +
        `<button type="button" id="vu-img-prog-close" style="padding:4px 10px;border-radius:6px;border:1px solid rgba(255,255,255,.35);background:transparent;color:#fff;font-weight:700;font-size:11.5px;cursor:pointer;">Fechar</button>` +
      `</div>` +
      (fail.length ? `<div style="margin-top:6px;font-size:11.5px;color:#fecaca;">N\u00e3o criados: ${escHtml(fail.join(", "))}</div>` : `<div style="margin-top:6px;font-size:11.5px;color:#ffe4e6;">Salvo no banco de dados. Use os subfiltros (Perdidos / Desativados) para gerenciar.</div>`);
    prog.querySelector("#vu-img-prog-close").onclick = () => prog.remove();
    setTimeout(() => { if (prog && prog.isConnected && !fail.length) prog.remove(); }, 7000);
    setTimeout(() => refreshLostSubfiltersUI(), 600);
  };

  /* -------------------- MODAL PRINCIPAL (v4.1 — BLOQUEIO DE DUPLICADOS + COLAR EXCEL COM BANCO) -------------------- */
  const openImageImportModal = (initialTab = null, opts = {}) => {
    const old = document.getElementById("vu-img-modal");
    if (old) old.remove();

    let activeTab = initialTab || (isOnLostScreen() ? "lost" : "inventory");
    let defaultLostCat = "perdido";
    let parsedRows = [];
    const fromExcelMenu = Boolean(opts && opts.fromExcelMenu);

    // Atualiza o catalogo completo ao abrir
    const getLiveMap = () => getInventoryCatalog(true).map;
    let existingMap = getLiveMap();

    const overlay = document.createElement("div");
    overlay.id = "vu-img-modal";
    overlay.style.cssText = "position:fixed;inset:0;z-index:10900;background:rgba(15,23,42,.68);display:flex;align-items:center;justify-content:center;padding:12px;font-family:system-ui,-apple-system,sans-serif;";
    overlay.innerHTML =
      `<div style="width:min(1020px,97vw);max-height:93vh;background:#ffffff;color:#0f172a;border-radius:16px;overflow:hidden;box-shadow:0 28px 70px rgba(0,0,0,.45);display:flex;flex-direction:column;">` +
        `<div id="vu-img-hdr" style="background:linear-gradient(90deg,#002466,#0055b8);color:#ffffff;padding:14px 20px;display:flex;justify-content:space-between;align-items:center;gap:12px;">` +
          `<div>` +
            `<div style="font-size:16px;font-weight:800;">${fromExcelMenu ? "Colar do Excel (c/ Pr\u00e9via) \u2014 Salvamento no Banco (v4.1)" : "Importar Instrumentos por Imagem ou Excel (v4.1)"}</div>` +
            `<div style="font-size:12px;opacity:.9;">Bloqueia automaticamente c\u00f3digos j\u00e1 cadastrados e grava direto no banco de dados (persiste ap\u00f3s atualizar).</div>` +
          `</div>` +
          `<button type="button" id="vu-img-close" style="width:34px;height:34px;border-radius:8px;border:1px solid rgba(255,255,255,.35);background:rgba(255,255,255,.15);color:#fff;font-size:19px;line-height:1;cursor:pointer;">&times;</button>` +
        `</div>` +
        `<div style="display:flex;gap:8px;padding:10px 20px;background:#f1f5f9;border-bottom:1px solid #cbd5e1;flex-wrap:wrap;">` +
          `<button type="button" id="vu-tab-inv" style="padding:8px 15px;border-radius:10px;border:1px solid #cbd5e1;font-weight:800;font-size:12.5px;cursor:pointer;">Novos Instrumentos (Invent\u00e1rio)</button>` +
          `<button type="button" id="vu-tab-lost" style="padding:8px 15px;border-radius:10px;border:1px solid #cbd5e1;font-weight:800;font-size:12.5px;cursor:pointer;">Perdidos / Desativados</button>` +
        `</div>` +
        `<div style="padding:16px 20px;overflow-y:auto;display:grid;gap:13px;">` +
          `<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:12px;">` +
            `<div style="border:2px solid ${fromExcelMenu ? "#004899" : "#cbd5e1"};border-radius:12px;background:#f8fafc;padding:12px;display:grid;gap:6px;order:${fromExcelMenu ? "1" : "2"};">` +
              `<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">` +
                `<span style="font-weight:800;font-size:12px;color:#0f172a;">Cole linhas do Excel / texto aqui:</span>` +
                `<button type="button" id="vu-img-parse-txt" style="padding:5px 10px;border-radius:7px;border:none;background:#004899;color:#fff;font-weight:700;font-size:11.5px;cursor:pointer;">Ler Texto</button>` +
              `</div>` +
              `<textarea id="vu-img-raw" rows="3" placeholder="Cole linhas da planilha (Ctrl+C no Excel -> Ctrl+V aqui)..." style="width:100%;padding:8px;border-radius:8px;border:1px solid #cbd5e1;font-size:12px;font-family:monospace;resize:vertical;box-sizing:border-box;"></textarea>` +
            `</div>` +
            `<label id="vu-img-drop" style="border:2px dashed #60a5fa;border-radius:12px;background:#eff6ff;padding:15px;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:5px;text-align:center;cursor:pointer;order:${fromExcelMenu ? "2" : "1"};">` +
              `<input id="vu-img-file" type="file" accept="image/*" style="display:none;">` +
              `<div style="font-weight:800;font-size:13.5px;color:#003399;">Clique para escolher imagem ou arraste aqui</div>` +
              `<div style="font-size:11.5px;color:#475569;">Tamb\u00e9m aceita <strong>Ctrl + V</strong> de print/imagem (PNG / JPG)</div>` +
            `</label>` +
          `</div>` +
          `<div id="vu-lost-opts-panel" style="display:none;padding:11px 13px;border-radius:12px;border:1px solid #fecdd3;background:#fff1f2;gap:10px;">` +
            `<div style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;">` +
              `<span style="font-size:12px;font-weight:800;color:#9f1239;">Categoria padr\u00e3o para os itens importados:</span>` +
              `<div id="vu-lost-cat-pills" style="display:flex;gap:6px;flex-wrap:wrap;"></div>` +
            `</div>` +
            `<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">` +
              `<label style="font-size:11.5px;font-weight:700;color:#881337;white-space:nowrap;">Motivo / Obs. padr\u00e3o:</label>` +
              `<input id="vu-lost-def-motivo" type="text" placeholder="Ex: Extraviado em campo / Desativado fora de uso" style="flex:1;min-width:220px;padding:6px 9px;border-radius:8px;border:1px solid #fda4af;font-size:12px;background:#fff;color:#0f172a;">` +
            `</div>` +
          `</div>` +
          `<div id="vu-img-status" style="font-size:12.5px;font-weight:700;color:#0369a1;min-height:18px;"></div>` +
          `<div id="vu-img-dup-banner" style="display:none;padding:9px 12px;border-radius:10px;background:#fef2f2;border:1px solid #fca5a5;color:#b91c1c;font-size:12px;font-weight:700;"></div>` +
          `<div id="vu-img-preview-wrap" style="display:none;gap:8px;">` +
            `<div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;">` +
              `<span id="vu-img-count" style="font-size:12.5px;font-weight:800;color:#002466;">Itens detectados (0)</span>` +
              `<span style="font-size:11.5px;color:#64748b;">Revise ou edite qualquer campo abaixo antes de cadastrar.</span>` +
            `</div>` +
            `<div style="overflow-x:auto;border:1px solid #cbd5e1;border-radius:10px;">` +
              `<table style="width:100%;border-collapse:collapse;font-size:12px;min-width:820px;">` +
                `<thead id="vu-img-thead"></thead>` +
                `<tbody id="vu-img-tbody"></tbody>` +
              `</table>` +
            `</div>` +
          `</div>` +
        `</div>` +
        `<div style="padding:14px 20px;border-top:1px solid #e2e8f0;background:#f8fafc;display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;">` +
          `<button type="button" id="vu-img-add-manual" style="padding:8px 12px;border-radius:8px;border:1px solid #cbd5e1;background:#fff;color:#334155;font-weight:700;font-size:12px;cursor:pointer;">+ Adicionar linha manual</button>` +
          `<div style="display:flex;gap:10px;">` +
            `<button type="button" id="vu-img-cancel" style="padding:9px 16px;border-radius:9px;border:1px solid #cbd5e1;background:#fff;color:#334155;font-weight:700;font-size:12.5px;cursor:pointer;">Cancelar</button>` +
            `<button type="button" id="vu-img-create" disabled style="padding:9px 18px;border-radius:9px;border:none;background:#16a34a;color:#fff;font-weight:800;font-size:12.5px;cursor:pointer;opacity:.55;">Criar no Invent\u00e1rio (0)</button>` +
          `</div>` +
        `</div>` +
      `</div>`;

    document.body.appendChild(overlay);

    const hdr = overlay.querySelector("#vu-img-hdr");
    const tabInvBtn = overlay.querySelector("#vu-tab-inv");
    const tabLostBtn = overlay.querySelector("#vu-tab-lost");
    const lostOptsPanel = overlay.querySelector("#vu-lost-opts-panel");
    const lostCatPills = overlay.querySelector("#vu-lost-cat-pills");
    const defMotivoInp = overlay.querySelector("#vu-lost-def-motivo");
    const fileInp = overlay.querySelector("#vu-img-file");
    const dropZone = overlay.querySelector("#vu-img-drop");
    const rawTxt = overlay.querySelector("#vu-img-raw");
    const statusEl = overlay.querySelector("#vu-img-status");
    const dupBanner = overlay.querySelector("#vu-img-dup-banner");
    const prevWrap = overlay.querySelector("#vu-img-preview-wrap");
    const thead = overlay.querySelector("#vu-img-thead");
    const tbody = overlay.querySelector("#vu-img-tbody");
    const countEl = overlay.querySelector("#vu-img-count");
    const createBtn = overlay.querySelector("#vu-img-create");

    const syncTableToState = () => {
      Array.from(tbody.querySelectorAll("tr")).forEach((tr) => {
        const idx = Number(tr.getAttribute("data-idx"));
        if (!parsedRows[idx]) return;
        const g = (sel) => { const el = tr.querySelector(sel); return el ? el.value : null; };
        const c = g(".vu-c-code"); if (c !== null) parsedRows[idx].code = c.trim().toUpperCase();
        const d = g(".vu-c-desc"); if (d !== null) parsedRows[idx].desc = d.trim();
        const v = g(".vu-c-val");  if (v !== null) parsedRows[idx].validade = v.trim();
        const s = g(".vu-c-setor"); if (s !== null) parsedRows[idx].setor = s.trim();
        const r = g(".vu-c-resp"); if (r !== null) parsedRows[idx].responsavel = r.trim();
        const f = g(".vu-c-faixa"); if (f !== null) parsedRows[idx].faixa = f.trim();
        const cc = g(".vu-c-cc"); if (cc !== null) parsedRows[idx].cc = cc.trim();
        const cat = g(".vu-c-cat"); if (cat !== null) parsedRows[idx].category = cat === "desativado" ? "desativado" : "perdido";
        const mot = g(".vu-c-motivo"); if (mot !== null) parsedRows[idx].motivo = mot.trim();
      });
    };

    const updateCreateBtn = () => {
      const n = tbody.querySelectorAll(".vu-row-chk:checked:not(:disabled)").length;
      const isLost = activeTab === "lost";
      createBtn.textContent = isLost ? `Cadastrar em Perdidos/Desativados (${n})` : `Salvar no Invent\u00e1rio (${n})`;
      createBtn.style.background = isLost ? "#e11d48" : "#16a34a";
      createBtn.disabled = n === 0;
      createBtn.style.opacity = n === 0 ? ".55" : "1";
    };

    const renderLostCatPills = () => {
      lostCatPills.innerHTML = Object.values(LOST_CATEGORIES).map((c) => {
        const active = defaultLostCat === c.id;
        return `<button type="button" data-def-cat="${c.id}" style="padding:5px 12px;border-radius:999px;font-size:11.5px;font-weight:800;cursor:pointer;border:1px solid ${active ? c.color : c.border};background:${active ? c.color : c.bg};color:${active ? "#ffffff" : c.color};">${c.fullLabel}</button>`;
      }).join("");

      lostCatPills.querySelectorAll("[data-def-cat]").forEach((btn) => {
        btn.onclick = () => {
          syncTableToState();
          defaultLostCat = btn.getAttribute("data-def-cat");
          parsedRows.forEach((r) => { r.category = defaultLostCat; });
          renderLostCatPills();
          renderTable();
        };
      });
    };

    const updateTabStyles = () => {
      const isLost = activeTab === "lost";
      hdr.style.background = isLost ? "linear-gradient(90deg,#9f1239,#e11d48)" : "linear-gradient(90deg,#002466,#0055b8)";
      tabInvBtn.style.background = !isLost ? "#004899" : "#ffffff";
      tabInvBtn.style.color = !isLost ? "#ffffff" : "#334155";
      tabInvBtn.style.borderColor = !isLost ? "#004899" : "#cbd5e1";
      tabLostBtn.style.background = isLost ? "#e11d48" : "#ffffff";
      tabLostBtn.style.color = isLost ? "#ffffff" : "#334155";
      tabLostBtn.style.borderColor = isLost ? "#e11d48" : "#cbd5e1";
      lostOptsPanel.style.display = isLost ? "grid" : "none";
      renderLostCatPills();
      renderTable();
    };

    const renderTable = () => {
      existingMap = getLiveMap();
      prevWrap.style.display = parsedRows.length ? "grid" : "none";
      countEl.textContent = `Itens detectados (${parsedRows.length})`;
      const inpCss = "width:100%;padding:5px 7px;border:1px solid #cbd5e1;border-radius:6px;font-size:12px;color:#0f172a;background:#fff;box-sizing:border-box;";
      const blockedCodes = [];

      if (activeTab === "lost") {
        dupBanner.style.display = "none";
        thead.innerHTML =
          `<tr style="background:#fff1f2;color:#881337;text-align:left;">` +
            `<th style="padding:8px;width:30px;"><input type="checkbox" id="vu-img-chk-all" checked></th>` +
            `<th style="padding:8px;width:115px;">C\u00f3digo</th>` +
            `<th style="padding:8px;">Descri\u00e7\u00e3o</th>` +
            `<th style="padding:8px;width:155px;">Categoria</th>` +
            `<th style="padding:8px;width:85px;">C. Custo</th>` +
            `<th style="padding:8px;">Setor</th>` +
            `<th style="padding:8px;width:105px;">\u00daltima Cal.</th>` +
            `<th style="padding:8px;">Motivo / Obs.</th>` +
          `</tr>`;

        tbody.innerHTML = parsedRows.map((r, idx) => {
          const cat = r.category === "desativado" ? "desativado" : (defaultLostCat === "desativado" && !r.category ? "desativado" : "perdido");
          const mot = r.motivo != null ? r.motivo : (defMotivoInp.value || "");
          const needsCode = !r.code;
          return (
            `<tr data-idx="${idx}" style="border-top:1px solid #e2e8f0;background:${needsCode ? "#fef2f2" : "#ffffff"};">` +
              `<td style="padding:6px 8px;"><input type="checkbox" class="vu-row-chk" checked></td>` +
              `<td style="padding:6px;"><input class="vu-c-code" value="${escHtml(r.code)}" placeholder="C\u00f3digo" style="${inpCss}font-weight:800;${needsCode ? "border-color:#dc2626;" : ""}"></td>` +
              `<td style="padding:6px;"><input class="vu-c-desc" value="${escHtml(r.desc)}" style="${inpCss}"></td>` +
              `<td style="padding:6px;">` +
                `<select class="vu-c-cat" style="${inpCss}font-weight:700;">` +
                  `<option value="perdido" ${cat === "perdido" ? "selected" : ""}>Perdido</option>` +
                  `<option value="desativado" ${cat === "desativado" ? "selected" : ""}>Desativado (Reativ\u00e1vel)</option>` +
                `</select>` +
              `</td>` +
              `<td style="padding:6px;"><input class="vu-c-cc" value="${escHtml(r.cc)}" style="${inpCss}"></td>` +
              `<td style="padding:6px;"><input class="vu-c-setor" value="${escHtml(r.setor)}" style="${inpCss}"></td>` +
              `<td style="padding:6px;"><input class="vu-c-val" value="${escHtml(r.validade)}" placeholder="DD/MM/AAAA" style="${inpCss}"></td>` +
              `<td style="padding:6px;"><input class="vu-c-motivo" value="${escHtml(mot)}" placeholder="Motivo / observ." style="${inpCss}"></td>` +
            `</tr>`
          );
        }).join("");
      } else {
        const seenInBatch = new Set();
        thead.innerHTML =
          `<tr style="background:#f1f5f9;color:#334155;text-align:left;">` +
            `<th style="padding:8px;width:30px;"><input type="checkbox" id="vu-img-chk-all" checked></th>` +
            `<th style="padding:8px;width:138px;">C\u00f3digo</th>` +
            `<th style="padding:8px;">Descri\u00e7\u00e3o</th>` +
            `<th style="padding:8px;width:108px;">Pr\u00f3x. Cal.</th>` +
            `<th style="padding:8px;">Setor</th>` +
            `<th style="padding:8px;">Respons\u00e1vel</th>` +
            `<th style="padding:8px;width:105px;">Faixa</th>` +
            `<th style="padding:8px;width:85px;">CC</th>` +
          `</tr>`;

        tbody.innerHTML = parsedRows.map((r, idx) => {
          const codeUp = String(r.code || "").trim().toUpperCase();
          const existsInDb = Boolean(codeUp && existingMap.has(codeUp));
          const existsInBatch = Boolean(codeUp && !existsInDb && seenInBatch.has(codeUp));
          if (codeUp) seenInBatch.add(codeUp);
          const blocked = existsInDb || existsInBatch;
          if (existsInDb) blockedCodes.push(codeUp);
          const needsCode = !codeUp;

          const existingInfo = existsInDb ? existingMap.get(codeUp) : null;
          const dupNote = existsInDb
            ? `<div class="vu-dup-tag" style="font-size:10.5px;color:#dc2626;font-weight:800;margin-top:3px;">C\u00f3digo j\u00e1 cadastrado${existingInfo && existingInfo.local ? " (" + escHtml(existingInfo.local) + ")" : ""}</div>`
            : (existsInBatch
              ? `<div class="vu-dup-tag" style="font-size:10.5px;color:#b45309;font-weight:800;margin-top:3px;">Repetido nesta lista</div>`
              : `<div class="vu-dup-tag" style="display:none;font-size:10.5px;color:#dc2626;font-weight:800;margin-top:3px;">C\u00f3digo j\u00e1 cadastrado</div>`);

          return (
            `<tr data-idx="${idx}" style="border-top:1px solid #e2e8f0;background:${blocked ? "#fef2f2" : (needsCode ? "#fffbeb" : "#ffffff")};opacity:${blocked ? ".86" : "1"};">` +
              `<td style="padding:6px 8px;"><input type="checkbox" class="vu-row-chk" ${blocked ? "disabled" : "checked"}></td>` +
              `<td style="padding:6px;"><input class="vu-c-code" value="${escHtml(codeUp)}" placeholder="C\u00f3digo" style="${inpCss}font-weight:800;${blocked || needsCode ? "border-color:#dc2626;" : ""}">${dupNote}</td>` +
              `<td style="padding:6px;"><input class="vu-c-desc" value="${escHtml(r.desc)}" style="${inpCss}"></td>` +
              `<td style="padding:6px;"><input class="vu-c-val" value="${escHtml(r.validade)}" placeholder="DD/MM/AAAA" style="${inpCss}"></td>` +
              `<td style="padding:6px;"><input class="vu-c-setor" value="${escHtml(r.setor)}" style="${inpCss}"></td>` +
              `<td style="padding:6px;"><input class="vu-c-resp" value="${escHtml(r.responsavel)}" style="${inpCss}"></td>` +
              `<td style="padding:6px;"><input class="vu-c-faixa" value="${escHtml(r.faixa)}" placeholder="0 ~ 150" style="${inpCss}"></td>` +
              `<td style="padding:6px;"><input class="vu-c-cc" value="${escHtml(r.cc)}" style="${inpCss}"></td>` +
            `</tr>`
          );
        }).join("");

        // Revalida em tempo real se o usuario editar o codigo na tabela
        tbody.querySelectorAll(".vu-c-code").forEach((codeField) => {
          codeField.addEventListener("input", () => {
            const tr = codeField.closest("tr");
            const chk = tr && tr.querySelector(".vu-row-chk");
            const tag = tr && tr.querySelector(".vu-dup-tag");
            const up = String(codeField.value || "").trim().toUpperCase();
            const isDup = Boolean(up && existingMap.has(up));
            if (chk) {
              chk.disabled = isDup;
              if (isDup) chk.checked = false;
            }
            if (tag) {
              tag.style.display = isDup ? "block" : "none";
              if (isDup) tag.textContent = "C\u00f3digo j\u00e1 cadastrado";
            }
            if (tr) tr.style.background = isDup ? "#fef2f2" : "#ffffff";
            codeField.style.borderColor = isDup ? "#dc2626" : "#cbd5e1";
            updateCreateBtn();
          });
        });

        if (blockedCodes.length > 0) {
          dupBanner.style.display = "block";
          dupBanner.innerHTML = `Aviso: <strong>C\u00f3digo j\u00e1 cadastrado</strong> (${blockedCodes.length} item(ns) bloqueado(s) para n\u00e3o duplicar): ${escHtml(blockedCodes.join(", "))}`;
        } else {
          dupBanner.style.display = "none";
        }
      }

      const chkAll = thead.querySelector("#vu-img-chk-all");
      if (chkAll) {
        chkAll.onchange = () => {
          tbody.querySelectorAll(".vu-row-chk:not(:disabled)").forEach((c) => { c.checked = chkAll.checked; });
          updateCreateBtn();
        };
      }
      tbody.querySelectorAll(".vu-row-chk").forEach((c) => { c.onchange = updateCreateBtn; });
      updateCreateBtn();
    };

    tabInvBtn.onclick = () => { syncTableToState(); activeTab = "inventory"; updateTabStyles(); };
    tabLostBtn.onclick = () => { syncTableToState(); activeTab = "lost"; updateTabStyles(); };

    defMotivoInp.oninput = () => {
      const v = defMotivoInp.value;
      tbody.querySelectorAll(".vu-c-motivo").forEach((inp) => { inp.value = v; });
    };

    const handleImageBlob = async (blob) => {
      try {
        statusEl.style.color = "#0369a1";
        const result = await runSmartOcrOnBlob(blob, (msg) => { statusEl.textContent = msg; });
        rawTxt.value = result.rawText || "";
        parsedRows = (result.items || []).map((x) => ({ ...x, category: defaultLostCat }));
        if (parsedRows.length) {
          statusEl.style.color = "#15803d";
          statusEl.textContent = `${parsedRows.length} instrumento(s) lido(s) ${result.mode === "grid" ? `(Grade HD ${result.cols} colunas)` : "(Modo Livre HD)"}!`;
        } else {
          statusEl.style.color = "#b45309";
          statusEl.textContent = "Nenhuma linha v\u00e1lida encontrada na imagem. Ajuste o texto acima ou cole direto do Excel.";
        }
        renderTable();
      } catch (err) {
        statusEl.style.color = "#dc2626";
        statusEl.textContent = "Erro ao ler imagem: " + (err && err.message ? err.message : err);
      }
    };

    fileInp.onchange = () => { const f = fileInp.files && fileInp.files[0]; if (f) handleImageBlob(f); };
    dropZone.ondragover = (ev) => { ev.preventDefault(); dropZone.style.background = "#dbeafe"; };
    dropZone.ondragleave = () => { dropZone.style.background = "#eff6ff"; };
    dropZone.ondrop = (ev) => {
      ev.preventDefault();
      dropZone.style.background = "#eff6ff";
      const f = ev.dataTransfer && ev.dataTransfer.files && ev.dataTransfer.files[0];
      if (f) handleImageBlob(f);
    };

    const onPaste = (ev) => {
      if (!overlay.isConnected) { document.removeEventListener("paste", onPaste); return; }
      const cb = ev.clipboardData;
      if (!cb) return;

      const plainText = String(cb.getData("text/plain") || "").trim();
      if (plainText) {
        const actEl = document.activeElement; if (actEl && actEl !== rawTxt && (actEl.tagName === "INPUT" || actEl.tagName === "TEXTAREA" || (actEl.closest && actEl.closest("#vu-ai-vision-bar")))) return; if (actEl !== rawTxt) {
          ev.preventDefault();
          rawTxt.value = plainText;
        } else if (document.activeElement !== rawTxt) {
          return;
        }
        setTimeout(() => {
          parsedRows = parseVoithLines(rawTxt.value).map((x) => ({ ...x, category: defaultLostCat }));
          statusEl.style.color = parsedRows.length ? "#15803d" : "#b45309";
          statusEl.textContent = parsedRows.length
            ? `${parsedRows.length} instrumento(s) lido(s) direto do Excel!`
            : "Texto colado, mas nenhuma linha v\u00e1lida foi identificada.";
          renderTable();
        }, 40);
        return;
      }

      const items = cb.items;
      if (items) {
        for (let i = 0; i < items.length; i++) {
          if (items[i].type && items[i].type.startsWith("image/")) {
            ev.preventDefault();
            const blob = items[i].getAsFile();
            if (blob) handleImageBlob(blob);
            return;
          }
        }
      }
    };
    document.addEventListener("paste", onPaste);

    overlay.querySelector("#vu-img-parse-txt").onclick = () => {
      parsedRows = parseVoithLines(rawTxt.value).map((x) => ({ ...x, category: defaultLostCat }));
      statusEl.style.color = parsedRows.length ? "#15803d" : "#b45309";
      statusEl.textContent = parsedRows.length ? `${parsedRows.length} instrumento(s) detectado(s).` : "Nenhuma linha v\u00e1lida encontrada.";
      renderTable();
    };

    overlay.querySelector("#vu-img-add-manual").onclick = () => {
      syncTableToState();
      parsedRows.push({ code: "", desc: "", validade: "", cc: "", setor: "", responsavel: "", faixaIni: "", faixaFim: "", faixa: "", category: defaultLostCat, motivo: defMotivoInp.value || "" });
      renderTable();
    };

    const closeModal = () => { document.removeEventListener("paste", onPaste); overlay.remove(); };
    overlay.querySelector("#vu-img-close").onclick = closeModal;
    overlay.querySelector("#vu-img-cancel").onclick = closeModal;

    createBtn.onclick = () => {
      syncTableToState();
      existingMap = getLiveMap();
      const selected = [];
      const blocked = [];

      tbody.querySelectorAll("tr").forEach((tr) => {
        const chk = tr.querySelector(".vu-row-chk");
        if (!chk || !chk.checked || chk.disabled) return;
        const idx = Number(tr.getAttribute("data-idx"));
        const r = parsedRows[idx];
        if (!r || !r.code) return;
        const codeUp = String(r.code).trim().toUpperCase();
        if (activeTab === "inventory" && existingMap.has(codeUp)) {
          blocked.push(codeUp);
          return;
        }
        const parts = String(r.faixa || "").split(/[~a\-]/).map((x) => x.trim()).filter(Boolean);
        selected.push({
          ...r,
          code: codeUp,
          faixaIni: r.faixaIni || parts[0] || "",
          faixaFim: r.faixaFim || parts[1] || "",
          category: r.category === "desativado" ? "desativado" : "perdido",
          motivo: r.motivo || defMotivoInp.value || ""
        });
      });

      if (blocked.length && !selected.length) {
        dupBanner.style.display = "block";
        dupBanner.innerHTML = `Aviso: <strong>C\u00f3digo j\u00e1 cadastrado</strong> (${escHtml(blocked.join(", "))}). Nenhum item novo para cadastrar.`;
        return;
      }

      if (!selected.length) {
        statusEl.style.color = "#dc2626";
        statusEl.textContent = "Preencha o C\u00f3digo dos itens marcados antes de continuar.";
        return;
      }

      document.removeEventListener("paste", onPaste);
      if (activeTab === "lost") createLostQueue(selected);
      else createInventoryQueue(selected);
    };

    updateTabStyles();
    if (opts && opts.focusExcel) {
      setTimeout(() => { try { rawTxt.focus(); } catch (_) {} }, 80);
    }
  };

  /* -------------------- TRAVA DE DUPLICIDADE TAMBEM NO CADASTRO MANUAL "+ NOVO ITEM" -------------------- */
  const bindNewItemDuplicateGuard = (drawer) => {
    if (!drawer || isDrawerInEditMode(drawer)) return;
    const controls = Array.from(drawer.querySelectorAll("input:not([type=hidden]):not([type=checkbox])")).filter(isVisible);
    const codeInp = controls.find((el) => /(codigo|code|patrimonio|tag)/.test(getFieldHint(el)) && !/(setor|centro|custo)/.test(getFieldHint(el))) || controls[0];
    if (!codeInp || codeInp.dataset.vuNewDupGuard === "1") return;
    codeInp.dataset.vuNewDupGuard = "1";

    let warnEl = drawer.querySelector("#vu-new-dup-warn");
    if (!warnEl && codeInp.parentElement) {
      warnEl = document.createElement("div");
      warnEl.id = "vu-new-dup-warn";
      warnEl.style.cssText = "display:none;margin-top:4px;padding:5px 8px;border-radius:7px;background:#fef2f2;border:1px solid #fca5a5;color:#dc2626;font-size:11.5px;font-weight:800;";
      codeInp.parentElement.appendChild(warnEl);
    }

    const checkManualDup = () => {
      if (isDrawerInEditMode(drawer)) {
        if (warnEl) warnEl.style.display = "none";
        return false;
      }
      const up = String(codeInp.value || "").trim().toUpperCase();
      const { map } = getInventoryCatalog();
      const hit = up ? map.get(up) : null;
      if (hit) {
        if (warnEl) {
          warnEl.textContent = `C\u00f3digo j\u00e1 cadastrado (${hit.desc || up}${hit.local ? " \u2022 " + hit.local : ""})`;
          warnEl.style.display = "block";
        }
        codeInp.style.borderColor = "#dc2626";
        return true;
      }
      if (warnEl) warnEl.style.display = "none";
      codeInp.style.borderColor = "";
      return false;
    };

    codeInp.addEventListener("input", checkManualDup);
    codeInp.addEventListener("blur", checkManualDup);

    const saveBtn = findSaveBtnIn(drawer, false);
    if (saveBtn && saveBtn.dataset.vuNewDupSaveHook !== "1") {
      saveBtn.dataset.vuNewDupSaveHook = "1";
      saveBtn.addEventListener("click", (ev) => {
        if (queueBypassManualDupGuard || isDrawerInEditMode(drawer)) return;
        if (checkManualDup()) {
          ev.preventDefault();
          ev.stopPropagation();
          ev.stopImmediatePropagation();
          codeInp.focus();
        }
      }, true);
    }
  };

  /* -------------------- AUTOPREENCHIMENTO DO INVENTARIO + AUTOCORRECAO NO MODAL PERDIDOS -------------------- */
  let lostDdEl = null;
  let lostActiveInp = null;
  let lostToastTimer = null;

  const closeLostDd = () => { if (lostDdEl) lostDdEl.style.display = "none"; lostActiveInp = null; };

  const ensureLostDd = () => {
    if (lostDdEl && lostDdEl.isConnected) return lostDdEl;
    const d = document.createElement("div");
    d.id = "vu-lost-ac-dd";
    d.style.cssText = "position:fixed;display:none;z-index:2147482900;background:#ffffff;border:1px solid #e11d48;border-radius:10px;box-shadow:0 16px 38px rgba(15,23,42,.28);overflow-y:auto;max-height:230px;font-family:system-ui,-apple-system,Segoe UI,sans-serif;color:#0f172a;";
    document.body.appendChild(d);
    lostDdEl = d;
    return d;
  };

  const positionLostDd = (inp) => {
    if (!lostDdEl || !inp || !isVisible(inp)) return;
    const r = inp.getBoundingClientRect();
    const vw = window.innerWidth;
    const w = Math.min(vw - 16, Math.max(260, r.width));
    const left = Math.max(8, Math.min(r.left, vw - w - 8));
    lostDdEl.style.left = left + "px";
    lostDdEl.style.width = w + "px";
    const below = window.innerHeight - r.bottom - 10;
    if (below >= 130) { lostDdEl.style.top = (r.bottom + 4) + "px"; lostDdEl.style.bottom = "auto"; }
    else { lostDdEl.style.top = "auto"; lostDdEl.style.bottom = (window.innerHeight - r.top + 4) + "px"; }
  };

  const showLostUndoToast = (inp, oldVal, newVal) => {
    let t = document.getElementById("vu-lost-ac-toast");
    if (t) t.remove();
    t = document.createElement("div");
    t.id = "vu-lost-ac-toast";
    t.style.cssText = "position:fixed;top:14px;left:50%;transform:translateX(-50%);z-index:2147483150;background:#0f172a;color:#f8fafc;border:1px solid #22c55e;border-radius:10px;padding:8px 12px;display:flex;align-items:center;gap:10px;font-size:12px;font-family:system-ui,-apple-system,sans-serif;box-shadow:0 12px 30px rgba(0,0,0,.35);";
    t.innerHTML =
      `<span>Corrigido: <strong style="color:#86efac;">${escHtml(newVal)}</strong></span>` +
      `<button type="button" id="vu-lac-undo" style="padding:3px 8px;border-radius:6px;border:1px solid rgba(255,255,255,.35);background:transparent;color:#fde047;font-weight:800;font-size:11.5px;cursor:pointer;">Desfazer</button>`;
    document.body.appendChild(t);
    t.querySelector("#vu-lac-undo").onclick = () => { inp.dataset.vuLostSkipFix = oldVal; setControlValue(inp, oldVal); t.remove(); };
    clearTimeout(lostToastTimer);
    lostToastTimer = setTimeout(() => { if (t && t.isConnected) t.remove(); }, 5000);
  };

  const rankTextOptions = (rawQuery, options) => {
    const qNorm = norm(rawQuery), qComp = compact(rawQuery);
    if (!qComp) return options.slice(0, 10).map((val) => ({ val, score: 500, kind: "list", sim: 1 }));
    const out = [];
    for (let i = 0; i < options.length; i++) {
      const val = options[i], cNorm = norm(val), cComp = compact(val);
      let score = 0, kind = "";
      if (cNorm === qNorm || cComp === qComp) { score = 1000; kind = "exact"; }
      else if (cNorm.startsWith(qNorm) || cComp.startsWith(qComp)) { score = 880; kind = "prefix"; }
      else if (cNorm.includes(qNorm) || (qComp.length >= 3 && cComp.includes(qComp))) { score = 740; kind = "contains"; }
      else if (qComp.length >= 4) {
        const sim = similarity(qComp, cComp);
        if (sim >= 0.65) { score = Math.round(sim * 700); kind = "fuzzy"; }
      }
      if (score > 0) out.push({ val, score, kind, sim: similarity(qComp, cComp) });
    }
    out.sort((a, b) => b.score - a.score || a.val.localeCompare(b.val));
    return out.slice(0, 10);
  };

  const bindLostTextAutocomplete = (inp, getListFn, allowAutoCorrect) => {
    if (!inp || inp.dataset.vuLostFieldBound === "1") return;
    inp.dataset.vuLostFieldBound = "1";
    inp.dataset.vuAutoBound = "1";
    inp.setAttribute("autocomplete", "off");

    const openList = () => {
      const opts = getListFn();
      if (!opts.length) { closeLostDd(); return; }
      const raw = String(inp.value || "").trim();
      const hits = rankTextOptions(raw, opts);
      if (!hits.length || (hits.length === 1 && hits[0].val === raw)) { closeLostDd(); return; }

      const d = ensureLostDd();
      lostActiveInp = inp;
      d.innerHTML = hits.map((h, i) => {
        const tag = h.kind === "fuzzy"
          ? `<span style="font-size:10px;font-weight:800;padding:2px 6px;border-radius:999px;background:#fef3c7;color:#92400e;">Corre\u00e7\u00e3o</span>`
          : h.kind === "prefix" && raw.length >= 2
          ? `<span style="font-size:10px;font-weight:800;padding:2px 6px;border-radius:999px;background:#dcfce7;color:#166534;">Completar</span>`
          : "";
        return (
          `<button type="button" data-lopt="${i}" style="display:flex;justify-content:space-between;align-items:center;gap:8px;width:100%;padding:8px 11px;border:none;border-bottom:1px solid #f1f5f9;background:${i === 0 ? "#fff1f2" : "#ffffff"};color:#0f172a;font-size:12.5px;font-weight:${i === 0 ? "800" : "600"};text-align:left;cursor:pointer;">` +
            `<span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escHtml(h.val)}</span>${tag}` +
          `</button>`
        );
      }).join("");

      d.querySelectorAll("[data-lopt]").forEach((btn) => {
        const pick = (ev) => {
          ev.preventDefault();
          const h = hits[Number(btn.getAttribute("data-lopt"))];
          if (h) { delete inp.dataset.vuLostSkipFix; setControlValue(inp, h.val); }
          closeLostDd();
        };
        btn.addEventListener("mousedown", pick);
        btn.addEventListener("touchstart", pick, { passive: false });
      });

      positionLostDd(inp);
      d.style.display = "block";
    };

    const runAutoCorrect = () => {
      if (!allowAutoCorrect) return;
      const raw = String(inp.value || "").trim();
      if (!raw || raw.length < 3 || inp.dataset.vuLostSkipFix === raw) return;
      const opts = getListFn();
      if (!opts.length || opts.includes(raw)) return;
      const hits = rankTextOptions(raw, opts);
      if (!hits.length) return;
      const best = hits[0], second = hits[1];
      const qNums = raw.match(/\d+/g) || [], bNums = best.val.match(/\d+/g) || [];
      if (qNums.length && !qNums.every((n) => bNums.includes(n))) return;

      const fix =
        best.kind === "exact" ||
        (best.kind === "prefix" && compact(raw).length >= 4 && (!second || second.kind !== "prefix")) ||
        (best.kind === "fuzzy" && compact(raw).length >= 5 && best.sim >= 0.74 && (!second || best.score - second.score >= 45));

      if (fix && best.val !== raw) {
        setControlValue(inp, best.val);
        showLostUndoToast(inp, raw, best.val);
      }
    };

    inp.addEventListener("focus", openList);
    inp.addEventListener("input", () => { delete inp.dataset.vuLostSkipFix; openList(); });
    inp.addEventListener("blur", () => { setTimeout(() => { if (lostActiveInp === inp) closeLostDd(); runAutoCorrect(); }, 150); });
  };

  const enhanceNativeLostModal = () => {
    const lostModal = findOpenLostCreateModal();
    if (!lostModal) return;

    const controls = Array.from(lostModal.querySelectorAll("input:not([type=hidden]):not([type=checkbox]), textarea")).filter(isVisible);
    const codeInp   = controls.find((el) => /(codigo|code)/.test(getFieldHint(el))) || controls[0];
    const ccInp     = controls.find((el) => /(c\.?\s*custo|centro|custo|cc)/.test(getFieldHint(el))) || controls[1];
    const descInp   = controls.find((el) => /(descri|instrument)/.test(getFieldHint(el))) || controls[2];
    const setorInp  = controls.find((el) => /(setor|sector|area)/.test(getFieldHint(el))) || controls[3];
    const calInp    = controls.find((el) => /(ultima|calibr|dd\/mm|data)/.test(getFieldHint(el))) || controls[4];
    const motivoInp = controls.find((el) => /(motivo|observ|extraviad|sucat)/.test(getFieldHint(el))) || controls[controls.length - 1];

    if (!lostModal.querySelector("#vu-lost-modal-import-wrap")) {
      const wrap = document.createElement("div");
      wrap.id = "vu-lost-modal-import-wrap";
      wrap.style.cssText = "width:100%;margin-bottom:12px;box-sizing:border-box;";
      wrap.innerHTML =
        `<button type="button" id="vu-lost-modal-import-btn" style="width:100%;padding:9px 12px;border-radius:10px;border:1px dashed #e11d48;background:#fff1f2;color:#be123c;font-weight:800;font-size:12.5px;cursor:pointer;display:flex;align-items:center;justify-content:center;gap:6px;">` +
          `<span>Importar v\u00e1rios Perdidos por Imagem / Excel</span>` +
        `</button>`;
      wrap.querySelector("#vu-lost-modal-import-btn").onclick = () => {
        closeNativeModal(lostModal);
        setTimeout(() => openImageImportModal("lost"), 120);
      };
      const gridRow = codeInp && codeInp.parentElement && codeInp.parentElement.parentElement;
      if (gridRow && gridRow.parentElement) gridRow.parentElement.insertBefore(wrap, gridRow);
    }

    if (codeInp && codeInp.dataset.vuLostInvLookup !== "1") {
      codeInp.dataset.vuLostInvLookup = "1";
      codeInp.dataset.vuAutoBound = "1";
      codeInp.setAttribute("autocomplete", "off");

      let hintBadge = lostModal.querySelector("#vu-lost-inv-hint");
      if (!hintBadge && codeInp.parentElement) {
        hintBadge = document.createElement("div");
        hintBadge.id = "vu-lost-inv-hint";
        hintBadge.style.cssText = "font-size:11px;font-weight:700;margin-top:4px;min-height:14px;color:#64748b;";
        codeInp.parentElement.appendChild(hintBadge);
      }

      const applyInventoryRecord = (rec) => {
        if (!rec) return;
        setControlValue(codeInp, rec.code);
        if (ccInp && rec.cc) setControlValue(ccInp, rec.cc);
        if (descInp && rec.desc) setControlValue(descInp, rec.desc);
        if (setorInp && rec.setor) setControlValue(setorInp, rec.setor);
        if (calInp && rec.lastCal) setControlValue(calInp, rec.lastCal);
        if (hintBadge) {
          hintBadge.style.color = "#15803d";
          hintBadge.textContent = `\u2713 Puxado do Invent\u00e1rio (${rec.desc || rec.code})`;
        }
        closeLostDd();
      };

      const renderCodeMatches = (autoFillExact = false) => {
        const { list, map } = getInventoryCatalog();
        const raw = String(codeInp.value || "").trim();
        const qUp = raw.toUpperCase(), qNorm = norm(raw);

        if (!raw && hintBadge) {
          hintBadge.style.color = "#64748b";
          hintBadge.textContent = list.length ? `Digite o c\u00f3digo para puxar dos ${list.length} itens do Invent\u00e1rio` : "";
        }

        if (autoFillExact && qUp && map.has(qUp)) { applyInventoryRecord(map.get(qUp)); return; }
        if (!list.length) { closeLostDd(); return; }

        let matches = !raw
          ? list.slice(0, 12)
          : list.filter((it) => it.code.includes(qUp) || norm(it.desc).includes(qNorm) || norm(it.setor).includes(qNorm))
              .sort((a, b) => {
                const aExact = a.code === qUp ? 0 : (a.code.startsWith(qUp) ? 1 : (a.code.endsWith(qUp) ? 2 : 3));
                const bExact = b.code === qUp ? 0 : (b.code.startsWith(qUp) ? 1 : (b.code.endsWith(qUp) ? 2 : 3));
                return aExact - bExact || a.code.localeCompare(b.code);
              }).slice(0, 12);

        if (autoFillExact && qUp.length >= 6 && matches.length === 1 && matches[0].code === qUp) {
          applyInventoryRecord(matches[0]);
          return;
        }
        if (!matches.length) {
          if (hintBadge && raw.length >= 4) {
            hintBadge.style.color = "#b45309";
            hintBadge.textContent = "N\u00e3o est\u00e1 no Invent\u00e1rio ativo \u2014 preencha manualmente";
          }
          closeLostDd();
          return;
        }

        const d = ensureLostDd();
        lostActiveInp = codeInp;
        d.innerHTML =
          `<div style="padding:6px 10px;background:#fff1f2;border-bottom:1px solid #fecdd3;font-size:10.5px;font-weight:800;color:#9f1239;text-transform:uppercase;">Invent\u00e1rio Voith (${matches.length}) \u2014 clique para preencher</div>` +
          matches.map((it, idx) =>
            `<button type="button" data-inv-idx="${idx}" style="display:flex;flex-direction:column;gap:2px;width:100%;padding:8px 11px;border:none;border-bottom:1px solid #f1f5f9;background:${idx === 0 ? "#fef2f2" : "#ffffff"};text-align:left;cursor:pointer;">` +
              `<div style="display:flex;justify-content:space-between;gap:8px;width:100%;">` +
                `<span style="font-weight:800;font-size:12.5px;color:#be123c;">${escHtml(it.code)}</span>` +
                `<span style="font-size:11px;font-weight:700;color:#475569;">${escHtml(it.cc || it.lastCal || "")}</span>` +
              `</div>` +
              `<div style="font-size:11.5px;color:#0f172a;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${escHtml(it.desc || "Sem descri\u00e7\u00e3o")}</div>` +
              (it.setor ? `<div style="font-size:10.5px;color:#64748b;">${escHtml(it.setor)}</div>` : "") +
            `</button>`
          ).join("");

        d.querySelectorAll("[data-inv-idx]").forEach((btn) => {
          const pick = (ev) => {
            ev.preventDefault();
            const rec = matches[Number(btn.getAttribute("data-inv-idx"))];
            if (rec) applyInventoryRecord(rec);
          };
          btn.addEventListener("mousedown", pick);
          btn.addEventListener("touchstart", pick, { passive: false });
        });

        positionLostDd(codeInp);
        d.style.display = "block";
      };

      codeInp.addEventListener("focus", () => renderCodeMatches(false));
      codeInp.addEventListener("input", () => renderCodeMatches(true));
      codeInp.addEventListener("blur", () => {
        setTimeout(() => {
          if (lostActiveInp === codeInp) closeLostDd();
          const { map } = getInventoryCatalog();
          const up = String(codeInp.value || "").trim().toUpperCase();
          if (up && map.has(up) && (!descInp || !descInp.value.trim())) applyInventoryRecord(map.get(up));
        }, 160);
      });

      if (String(codeInp.value || "").trim()) {
        const { map } = getInventoryCatalog();
        const up = String(codeInp.value || "").trim().toUpperCase();
        if (map.has(up) && (!descInp || !descInp.value.trim())) applyInventoryRecord(map.get(up));
      }
    }

    bindLostTextAutocomplete(setorInp, () => getFleetKnownValues().setores, true);
    bindLostTextAutocomplete(descInp,  () => getFleetKnownValues().descs,   true);
    bindLostTextAutocomplete(ccInp,    () => getFleetKnownValues().ccs,     false);

    if (motivoInp && motivoInp.parentElement) {
      let existingCatWrap = lostModal.querySelector("#vu-lost-modal-cat-wrap");
      if (existingCatWrap && existingCatWrap.dataset.vuNoVencido !== "1") {
        existingCatWrap.remove();
        existingCatWrap = null;
      }
      if (!existingCatWrap) {
        let chosenCat = /\[DESATIVADO\]/i.test(motivoInp.value) ? "desativado" : "perdido";
        const catWrap = document.createElement("div");
        catWrap.id = "vu-lost-modal-cat-wrap";
        catWrap.dataset.vuNoVencido = "1";
        catWrap.style.cssText = "width:100%;margin:8px 0 10px;display:grid;gap:6px;box-sizing:border-box;";

        const renderCatButtons = () => {
          catWrap.innerHTML =
            `<div style="font-size:11px;font-weight:800;letter-spacing:.04em;text-transform:uppercase;color:#475569;">CATEGORIA DO REGISTRO</div>` +
            `<div style="display:flex;gap:8px;flex-wrap:wrap;">` +
              Object.values(LOST_CATEGORIES).map((c) => {
                const act = chosenCat === c.id;
                return `<button type="button" data-mcat="${c.id}" style="flex:1;min-width:130px;padding:7px 10px;border-radius:8px;font-size:12px;font-weight:800;cursor:pointer;border:1px solid ${act ? c.color : c.border};background:${act ? c.color : c.bg};color:${act ? "#ffffff" : c.color};">${c.fullLabel}</button>`;
              }).join("") +
            `</div>`;

          catWrap.querySelectorAll("[data-mcat]").forEach((b) => {
            b.onclick = () => {
              chosenCat = b.getAttribute("data-mcat");
              const cfg = LOST_CATEGORIES[chosenCat];
              motivoInp.placeholder = cfg.placeholder;
              const curBody = stripCategoryTag(motivoInp.value);
              setControlValue(motivoInp, curBody ? `${cfg.tag} ${curBody}` : `${cfg.tag} `);
              renderCatButtons();
            };
          });
        };

        renderCatButtons();
        motivoInp.parentElement.parentElement.insertBefore(catWrap, motivoInp.parentElement);

        const saveBtn = findSaveBtnIn(lostModal, false);
        if (saveBtn && !saveBtn.dataset.vuLostSaveHooked) {
          saveBtn.dataset.vuLostSaveHooked = "1";
          saveBtn.addEventListener("mousedown", () => {
            const codeVal = codeInp ? String(codeInp.value || "").trim().toUpperCase() : "";
            if (codeVal) saveLostCat(codeVal, chosenCat);
            setControlValue(motivoInp, applyCategoryTag(motivoInp.value, chosenCat));
          }, true);
        }
      }
    }
  };

  /* -------------------- SUBCATEGORIAS + REATIVACAO NA ABA PERDIDOS -------------------- */
  let activeLostFilter = "all";

  const isLostTabActive = () => {
    const lostTab = findLostTabButton();
    if (!lostTab) return false;
    const cls = String(lostTab.className || "");
    const bg = String(window.getComputedStyle(lostTab).backgroundColor || "");
    const looksActive =
      /bg-(red|rose|blue|slate-9|voith|primary)|text-white/.test(cls) ||
      (bg && bg !== "rgba(0, 0, 0, 0)" && bg !== "transparent" && bg !== "rgb(255, 255, 255)" && bg !== "rgb(241, 245, 249)" && bg !== "rgb(248, 250, 252)");
    if (looksActive) return true;
    const thTxt = norm(Array.from(document.querySelectorAll("table thead th")).filter(isVisible).map((th) => th.textContent).join(" "));
    return Boolean(thTxt && /(motivo|baixa|ultima cal|desativ|perdido|reativ|restaur)/.test(thTxt) && !thTxt.includes("sla"));
  };

  const reactivateLostRow = async (tr, code, desc, cc, setor, lastCal) => {
    const nativeRestore = Array.from(tr.querySelectorAll("button")).find((b) => {
      if (!isVisible(b) || b.classList.contains("vu-lost-reactivate-btn") || b.classList.contains("vu-lost-cat-pill")) return false;
      return /(reativ|restaur|recuper|voltar)/.test(norm(b.textContent));
    });
    if (nativeRestore) { removeLostCat(code); nativeRestore.click(); return; }

    if (!window.confirm(`Reativar o instrumento ${code} (${desc || "sem descri\u00e7\u00e3o"}) devolvendo-o ao Invent\u00e1rio ativo?`)) return;
    removeLostCat(code);
    await createInventoryQueue([{ code, desc: desc || "", cc: cc || "", setor: setor || "", validade: lastCal || "", responsavel: "", faixa: "", faixaIni: "", faixaFim: "" }]);

    const delBtn = Array.from(tr.querySelectorAll("button")).find((b) => {
      if (!b.isConnected || b.classList.contains("vu-lost-reactivate-btn") || b.classList.contains("vu-lost-cat-pill")) return false;
      const t = norm(b.textContent + " " + (b.title || "") + " " + (b.getAttribute("aria-label") || ""));
      return /(excluir|deletar|remover|apagar|lixeira)/.test(t);
    });
    if (delBtn) {
      const origConfirm = window.confirm;
      try { window.confirm = () => true; delBtn.click(); }
      finally { window.confirm = origConfirm; }
    }
  };

  const refreshLostSubfiltersUI = () => {
    const existingBar = document.getElementById("vu-lost-subbar");
    const lostTab = findLostTabButton();
    if (!lostTab || !isLostTabActive()) { if (existingBar) existingBar.remove(); return; }

    const mainTable = Array.from(document.querySelectorAll("table")).find((tb) => isVisible(tb) && !tb.closest("#vu-img-modal")) || null;
    const rows = mainTable
      ? Array.from(mainTable.querySelectorAll("tbody tr")).filter((tr) => {
          const txt = String(tr.textContent || "").trim();
          return txt.length > 0 && !/nenhum (item|instrumento|registro)/i.test(txt);
        })
      : [];

    const counts = { all: 0, perdido: 0, desativado: 0 };

    rows.forEach((tr) => {
      const rowTxt = String(tr.textContent || "");
      const cm = rowTxt.match(/\b([A-Z]{2,4}[-]?\d{4,7}[A-Z0-9-]*)\b/i);
      const code = cm ? cm[1].toUpperCase() : "";
      const catId = detectCategoryFromRow(code, rowTxt);
      const cfg = LOST_CATEGORIES[catId];

      counts.all++;
      counts[catId]++;
      tr.style.display = (activeLostFilter === "all" || activeLostFilter === catId) ? "" : "none";

      const tds = Array.from(tr.querySelectorAll("td"));
      if (tds.length >= 2) {
        const badgeCell = tds[tds.length - 1];
        let badge = tr.querySelector(".vu-lost-cat-pill");
        if (!badge) {
          badge = document.createElement("button");
          badge.type = "button";
          badge.className = "vu-lost-cat-pill";
          badge.title = "Clique para alternar entre Perdido e Desativado";
          badge.style.cssText = "display:inline-flex;align-items:center;padding:2px 8px;border-radius:999px;font-size:10.5px;font-weight:800;cursor:pointer;margin-right:6px;margin-top:3px;vertical-align:middle;";
          badgeCell.insertBefore(badge, badgeCell.firstChild);
        }
        badge.textContent = cfg.label.toUpperCase();
        badge.style.background = cfg.bg;
        badge.style.color = cfg.color;
        badge.style.border = `1px solid ${cfg.border}`;
        badge.onclick = (ev) => {
          ev.stopPropagation();
          const next = catId === "perdido" ? "desativado" : "perdido";
          if (code) saveLostCat(code, next);
          refreshLostSubfiltersUI();
        };

        const hasNativeRestore = Array.from(tr.querySelectorAll("button")).some((b) => {
          if (b.classList.contains("vu-lost-reactivate-btn") || b.classList.contains("vu-lost-cat-pill")) return false;
          return /(reativ|restaur|recuper)/.test(norm(b.textContent));
        });
        let reactBtn = tr.querySelector(".vu-lost-reactivate-btn");
        if (!hasNativeRestore && code) {
          if (!reactBtn) {
            reactBtn = document.createElement("button");
            reactBtn.type = "button";
            reactBtn.className = "vu-lost-reactivate-btn";
            reactBtn.textContent = "Reativar";
            reactBtn.title = "Devolver este instrumento ao Invent\u00e1rio ativo";
            reactBtn.style.cssText = "display:inline-flex;align-items:center;padding:3px 9px;border-radius:7px;border:1px solid #16a34a;background:#f0fdf4;color:#15803d;font-size:11px;font-weight:800;cursor:pointer;margin-right:6px;margin-top:3px;vertical-align:middle;";
            badge.insertAdjacentElement("afterend", reactBtn);
          }
          const descTxt = String((tds[1] && tds[1].textContent) || "").trim();
          const dateM = rowTxt.match(/\b(\d{2}\/\d{2}\/\d{4})\b/);
          const ccM = rowTxt.match(/\b(\d{4}\s*[A-Z])\b/);
          const secM = rowTxt.match(/Voith Turbo\s*\([^)]+\)/i);
          reactBtn.onclick = (ev) => {
            ev.stopPropagation();
            reactivateLostRow(tr, code, descTxt, ccM ? ccM[1] : "", secM ? secM[0] : "", dateM ? dateM[1] : "");
          };
        }
      }
    });

    const anchorBar = lostTab.parentElement;
    let bar = existingBar;
    if (!bar) {
      bar = document.createElement("div");
      bar.id = "vu-lost-subbar";
      bar.style.cssText = "margin:10px 0 8px;padding:8px 11px;border-radius:12px;border:1px solid #fecdd3;background:#fff1f2;display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;font-family:system-ui,-apple-system,sans-serif;";
      anchorBar.insertAdjacentElement("afterend", bar);
    }

    const pills = [
      { id: "all",        label: `Todos (${counts.all})`,              bg: "#ffffff", col: "#334155", bd: "#cbd5e1", actBg: "#0f172a" },
      { id: "perdido",    label: `Perdidos (${counts.perdido})`,       bg: "#fee2e2", col: "#b91c1c", bd: "#fca5a5", actBg: "#dc2626" },
      { id: "desativado", label: `Desativados (${counts.desativado})`, bg: "#e0f2fe", col: "#0369a1", bd: "#7dd3fc", actBg: "#0284c7" }
    ];

    bar.innerHTML =
      `<div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">` +
        `<span style="font-size:11px;font-weight:800;text-transform:uppercase;letter-spacing:.04em;color:#9f1239;margin-right:2px;">Subcategoria:</span>` +
        pills.map((p) => {
          const act = activeLostFilter === p.id;
          return `<button type="button" data-vu-lfilter="${p.id}" style="padding:5px 11px;border-radius:999px;font-size:11.5px;font-weight:800;cursor:pointer;border:1px solid ${act ? p.actBg : p.bd};background:${act ? p.actBg : p.bg};color:${act ? "#ffffff" : p.col};white-space:nowrap;">${p.label}</button>`;
        }).join("") +
      `</div>` +
      `<button type="button" id="vu-lost-sub-import" style="padding:6px 11px;border-radius:9px;border:1px solid #e11d48;background:#e11d48;color:#ffffff;font-size:11.5px;font-weight:800;cursor:pointer;white-space:nowrap;">+ Importar Perdidos (Imagem/Excel)</button>`;

    bar.querySelectorAll("[data-vu-lfilter]").forEach((btn) => {
      btn.onclick = () => { activeLostFilter = btn.getAttribute("data-vu-lfilter"); refreshLostSubfiltersUI(); };
    });
    bar.querySelector("#vu-lost-sub-import").onclick = () => openImageImportModal("lost");
  };

  /* -------------------- INTERCEPTA "COLAR DO EXCEL (C/ PREVIA)" PARA GRAVAR NO BANCO -------------------- */
  if (!window.__vuExcelPasteMenuHooked) {
    window.__vuExcelPasteMenuHooked = true;
    document.addEventListener("click", (ev) => {
      const target = ev.target && ev.target.closest ? ev.target.closest("button, a, [role='menuitem'], li, div") : null;
      if (!target || target.closest("#vu-img-modal")) return;
      const t = norm(target.textContent);
      if (t.length >= 12 && t.length <= 42 && t.includes("colar do excel") && (target.tagName === "BUTTON" || target.tagName === "A" || target.children.length <= 2)) {
        ev.preventDefault();
        ev.stopPropagation();
        ev.stopImmediatePropagation();
        document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
        setTimeout(() => openImageImportModal("inventory", { focusExcel: true, fromExcelMenu: true }), 40);
      }
    }, true);
  }

  /* -------------------- INJECAO GERAL DOS BOTOES -------------------- */
  const injectAllUI = () => {
    document.querySelectorAll("#vu-modal-img-wrap, #vu-modal-img-btn").forEach((el) => {
      const card = findInstrumentFormDrawer();
      if (!card || isDrawerInEditMode(card)) el.remove();
    });

    const existingTop = document.getElementById("vu-open-img-import");
    if (window.innerWidth <= 768 && existingTop) {
      existingTop.remove();
    } else if (window.innerWidth > 768) {
      if (existingTop) {
        existingTop.onclick = () => openImageImportModal();
      } else {
        const newBtn = Array.from(document.querySelectorAll("button")).find((b) => {
          if (!isVisible(b) || b.closest("#vu-img-modal")) return false;
          const t = norm(b.textContent);
          return t.includes("novo item") || t.includes("novo instrumento");
        });
        if (newBtn && newBtn.parentElement) {
          const b = document.createElement("button");
          b.id = "vu-open-img-import";
          b.type = "button";
          b.textContent = "Ler Imagem";
          b.title = "Importar instrumentos por Imagem (OCR v4.1) ou Excel";
          b.style.cssText = "padding:7px 11px;border-radius:10px;border:1px solid #0284c7;background:#f0f9ff;color:#0369a1;font-weight:800;font-size:12px;cursor:pointer;white-space:nowrap;";
          b.onclick = () => openImageImportModal();
          newBtn.insertAdjacentElement("afterend", b);
        }
      }
    }

    const drawer = findInstrumentFormDrawer();
    if (drawer && !isDrawerInEditMode(drawer)) {
      if (!drawer.querySelector("#vu-modal-img-wrap")) {
        const firstInput = Array.from(drawer.querySelectorAll("input:not([type=hidden]):not([type=checkbox]), select, textarea")).find(isVisible);
        const formBody = (firstInput && (firstInput.closest("form") || (firstInput.parentElement && firstInput.parentElement.parentElement))) || drawer;
        const wrap = document.createElement("div");
        wrap.id = "vu-modal-img-wrap";
        wrap.style.cssText = "width:100%;margin-bottom:12px;box-sizing:border-box;";
        wrap.innerHTML =
          `<button type="button" id="vu-modal-img-btn" style="width:100%;padding:9px 12px;border-radius:10px;border:1px dashed #0284c7;background:#eff6ff;color:#004899;font-weight:800;font-size:12.5px;cursor:pointer;display:flex;align-items:center;justify-content:center;gap:6px;">` +
            `<span>Importar v\u00e1rios por Imagem / Excel</span>` +
          `</button>`;
        wrap.querySelector("#vu-modal-img-btn").onclick = () => {
          closeNativeModal(drawer);
          setTimeout(() => openImageImportModal("inventory"), 120);
        };
        if (formBody.firstChild) formBody.insertBefore(wrap, formBody.firstChild);
        else formBody.appendChild(wrap);
      }
      bindNewItemDuplicateGuard(drawer);
    }

    enhanceNativeLostModal();
    refreshLostSubfiltersUI();
  };

  document.addEventListener("mousedown", (ev) => {
    if (lostDdEl && lostDdEl.style.display !== "none" && !lostDdEl.contains(ev.target) && (!lostActiveInp || !lostActiveInp.contains(ev.target))) {
      closeLostDd();
    }
  }, true);

  let t = null;
  const schedule = (delay = 140) => {
    if (t) return;
    t = setTimeout(() => { t = null; injectAllUI(); }, delay);
  };

  const init = () => {
    getInventoryCatalog(true);
    schedule(100);
    document.addEventListener("click", () => schedule(140), true);
    window.addEventListener("resize", () => schedule(150));
    window.addEventListener("hashchange", () => schedule(160));
    const obs = new (window.__VoithSharedObserver || MutationObserver)((muts) => {
      for (let i = 0; i < muts.length; i++) {
        const tgt = muts[i].target;
        if (tgt && tgt.id && tgt.id.startsWith("vu-")) continue;
        if (tgt && tgt.closest && (tgt.closest("#vu-img-modal") || tgt.closest("#vu-lost-subbar") || tgt.closest("#vu-lost-ac-dd"))) continue;
        schedule(180);
        break;
      }
    });
    obs.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["class", "hidden"] });
  };

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();

  window.VoithUpgrade = Object.assign({}, window.VoithUpgrade || {}, { openImageImportModal });
})();
/* VOITH_IMAGE_IMPORTER_V1_END */

/* VOITH_CUSTODY_REASON_TABS_V1_START */
(() => {
  "use strict";

  const norm = (s) => String(s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();

  const isVisible = (el) => {
    if (!el || !el.isConnected) return false;
    const cs = window.getComputedStyle(el);
    if (cs.display === "none" || cs.visibility === "hidden" || cs.opacity === "0") return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  };

  const CATEGORIES = [
    { id: "all",       label: "Todos",                 bg: "#ffffff", col: "#334155", bd: "#cbd5e1", actBg: "#004899" },
    { id: "bancada",   label: "Empr\u00e9stimo Bancada", bg: "#eff6ff", col: "#1d4ed8", bd: "#93c5fd", actBg: "#2563eb" },
    { id: "reparo",    label: "Reparo / Manuten\u00e7\u00e3o", bg: "#fef2f2", col: "#b91c1c", bd: "#fca5a5", actBg: "#dc2626" },
    { id: "calibracao",label: "Calibra\u00e7\u00e3o",   bg: "#fffbeb", col: "#b45309", bd: "#fcd34d", actBg: "#d97706" },
    { id: "outros",    label: "Outros",                bg: "#f1f5f9", col: "#475569", bd: "#cbd5e1", actBg: "#475569" }
  ];

  let activeReason = "all";

  const classifyReason = (motivoText) => {
    const t = norm(motivoText);
    if (!t || t === "-" || t === "—") return "outros";
    if (/(reparo|manutenc|consert|defeito|danific|quebr|corretiv|assistenc)/.test(t)) return "reparo";
    if (/(calibrac|aferic|certific|laborat|recolhid.*cal|envio.*cal|interna|externa)/.test(t)) return "calibracao";
    if (/(emprestim|bancada|operacional|campo|oficina|produc|montagem|linha|uso)/.test(t)) return "bancada";
    return "outros";
  };

  const findCustodyTabsContainer = () => {
    const todosBtn = Array.from(document.querySelectorAll("button")).find((b) => {
      if (!isVisible(b) || b.closest("#vu-custody-reason-bar") || b.closest("#vu-img-modal") || b.closest("#vu-bulk-modal")) return false;
      return norm(b.textContent) === "todos os itens";
    });
    if (!todosBtn) return null;

    let cur = todosBtn.parentElement;
    for (let d = 0; d < 3 && cur; d++) {
      const txt = norm(cur.textContent || "");
      if (txt.includes("por pessoa") && txt.includes("todos os itens")) {
        return { container: cur, todosBtn };
      }
      cur = cur.parentElement;
    }
    return null;
  };

  const isButtonActive = (btn) => {
    if (!btn) return false;
    const cls = String(btn.className || "");
    if (/bg-(blue|voith|primary|sky|indigo|slate-9)|text-white/.test(cls)) return true;
    const bg = String(window.getComputedStyle(btn).backgroundColor || "");
    return Boolean(bg && bg !== "rgba(0, 0, 0, 0)" && bg !== "transparent" && bg !== "rgb(255, 255, 255)" && bg !== "rgb(241, 245, 249)" && bg !== "rgb(248, 250, 252)");
  };

  const findCustodyTable = () => {
    const tables = Array.from(document.querySelectorAll("table")).filter((tb) =>
      isVisible(tb) && !tb.closest("#vu-img-modal") && !tb.closest("#vu-bulk-modal") && !tb.closest("#vu-adm-inner")
    );
    for (let i = 0; i < tables.length; i++) {
      const ths = Array.from(tables[i].querySelectorAll("thead th"));
      const headTxt = norm(ths.map((th) => th.textContent).join(" "));
      if (headTxt.includes("motivo") && (headTxt.includes("em posse") || headTxt.includes("retirada") || headTxt.includes("devolver"))) {
        const motivoIdx = ths.findIndex((th) => norm(th.textContent).includes("motivo"));
        return { table: tables[i], motivoIdx, colCount: Math.max(1, ths.length) };
      }
    }
    return null;
  };

  const getRowReasonText = (tr, motivoIdx) => {
    const tds = Array.from(tr.querySelectorAll("td"));
    if (!tds.length) return "";
    if (motivoIdx >= 0 && tds[motivoIdx]) return String(tds[motivoIdx].textContent || "");
    // Fallback: penultima ou ultima celula que nao seja apenas botoes
    for (let i = tds.length - 1; i >= 0; i--) {
      if (tds[i].querySelector("button") && String(tds[i].textContent || "").trim().length < 20) continue;
      return String(tds[i].textContent || "");
    }
    return String(tds[tds.length - 1].textContent || "");
  };

  const applyFilterAndRender = () => {
    const tabsInfo = findCustodyTabsContainer();
    const existingBar = document.getElementById("vu-custody-reason-bar");

    if (!tabsInfo) {
      if (existingBar) existingBar.remove();
      return;
    }

    const tableInfo = findCustodyTable();
    const onItemsTable = Boolean(tableInfo && isButtonActive(tabsInfo.todosBtn));
    const counts = { all: 0, bancada: 0, reparo: 0, calibracao: 0, outros: 0 };

    if (tableInfo) {
      const tbody = tableInfo.table.querySelector("tbody");
      if (tbody) {
        const oldEmpty = tbody.querySelector("#vu-custody-empty-row");
        const dataRows = Array.from(tbody.querySelectorAll("tr")).filter((tr) => {
          if (tr.id === "vu-custody-empty-row") return false;
          const txt = norm(tr.textContent || "");
          return txt.length > 0 && !/nenhum (item|instrumento|registro|resultado)/.test(txt);
        });

        let visibleAfterFilter = 0;

        dataRows.forEach((tr) => {
          const reasonTxt = getRowReasonText(tr, tableInfo.motivoIdx);
          const cat = classifyReason(reasonTxt);
          counts.all++;
          counts[cat]++;

          const shouldShow = activeReason === "all" || cat === activeReason;
          const targetDisplay = shouldShow ? "" : "none";
          if (tr.style.display !== targetDisplay) tr.style.display = targetDisplay;
          if (shouldShow) visibleAfterFilter++;
        });

        if (activeReason !== "all" && dataRows.length > 0 && visibleAfterFilter === 0) {
          if (!oldEmpty) {
            const catObj = CATEGORIES.find((c) => c.id === activeReason);
            const er = document.createElement("tr");
            er.id = "vu-custody-empty-row";
            er.innerHTML = `<td colspan="${tableInfo.colCount}" style="padding:20px 14px;text-align:center;font-size:13px;color:#64748b;font-weight:600;">Nenhum instrumento em cautela na categoria <strong>${catObj ? catObj.label : ""}</strong>.</td>`;
            tbody.appendChild(er);
          }
        } else if (oldEmpty) {
          oldEmpty.remove();
        }
      }
    }

    const isDark =
      document.documentElement.classList.contains("dark") ||
      document.body.classList.contains("dark");

    let bar = existingBar;
    if (!bar || bar.previousElementSibling !== tabsInfo.container) {
      if (bar) bar.remove();
      bar = document.createElement("div");
      bar.id = "vu-custody-reason-bar";
      tabsInfo.container.insertAdjacentElement("afterend", bar);
    }

    const showCounts = onItemsTable || Boolean(tableInfo);
    const sig = `${activeReason}|${showCounts ? 1 : 0}|${counts.all}|${counts.bancada}|${counts.reparo}|${counts.calibracao}|${counts.outros}|${isDark ? "d" : "l"}`;
    if (bar.dataset.vuSig === sig) return;
    bar.dataset.vuSig = sig;

    const wrapBg = isDark ? "rgba(15,23,42,.72)" : "#f8fafc";
    const wrapBd = isDark ? "rgba(148,163,184,.25)" : "#e2e8f0";
    const titleCol = isDark ? "#94a3b8" : "#64748b";

    bar.style.cssText =
      `margin:10px 0 8px;padding:8px 10px;border-radius:12px;background:${wrapBg};border:1px solid ${wrapBd};` +
      `display:flex;align-items:center;gap:6px;flex-wrap:wrap;font-family:system-ui,-apple-system,Segoe UI,sans-serif;`;

    const visibleCats = CATEGORIES.filter((c) => c.id !== "outros" || counts.outros > 0 || activeReason === "outros");

    bar.innerHTML =
      `<span style="font-size:11px;font-weight:800;text-transform:uppercase;letter-spacing:.04em;color:${titleCol};margin-right:2px;">Tipo de Cautela:</span>` +
      visibleCats.map((c) => {
        const isAct = activeReason === c.id;
        const bg = isAct ? c.actBg : (isDark ? "#1e293b" : c.bg);
        const col = isAct ? "#ffffff" : (isDark ? "#e2e8f0" : c.col);
        const bd = isAct ? c.actBg : (isDark ? "rgba(148,163,184,.3)" : c.bd);
        const countBadge = showCounts ? ` <span style="opacity:.85;font-weight:700;">(${counts[c.id]})</span>` : "";
        return (
          `<button type="button" data-vu-creason="${c.id}" style="padding:6px 11px;border-radius:999px;font-size:12px;font-weight:800;cursor:pointer;border:1px solid ${bd};background:${bg};color:${col};white-space:nowrap;transition:all .15s;">` +
            `${c.label}${countBadge}` +
          `</button>`
        );
      }).join("");

    bar.querySelectorAll("[data-vu-creason]").forEach((btn) => {
      btn.onclick = () => {
        const chosen = btn.getAttribute("data-vu-creason") || "all";
        activeReason = (activeReason === chosen && chosen !== "all") ? "all" : chosen;

        // Se nao estiver na aba "Todos os Itens", muda para ela automaticamente para exibir a lista filtrada
        const curTabs = findCustodyTabsContainer();
        if (curTabs && curTabs.todosBtn && !isButtonActive(curTabs.todosBtn)) {
          curTabs.todosBtn.click();
          setTimeout(() => applyFilterAndRender(), 90);
          return;
        }
        applyFilterAndRender();
      };
    });
  };

  let timer = null;
  const schedule = (delay = 70) => {
    if (timer) return;
    timer = setTimeout(() => {
      timer = null;
      applyFilterAndRender();
    }, delay);
  };

  const init = () => {
    schedule(120);
    document.addEventListener("click", (ev) => {
      if (ev.target && ev.target.closest && ev.target.closest("#vu-custody-reason-bar")) return;
      schedule(90);
    }, true);
    document.addEventListener("input", () => schedule(90), true);
    window.addEventListener("hashchange", () => schedule(120));

    const obs = new (window.__VoithSharedObserver || MutationObserver)((muts) => {
      for (let i = 0; i < muts.length; i++) {
        const tgt = muts[i].target;
        if (!tgt) continue;
        if (tgt.id === "vu-custody-reason-bar" || tgt.id === "vu-custody-empty-row") continue;
        if (tgt.closest && tgt.closest("#vu-custody-reason-bar")) continue;
        schedule(80);
        break;
      }
    });
    obs.observe(document.body, { childList: true, subtree: true });
  };

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})();
/* VOITH_CUSTODY_REASON_TABS_V1_END */

/* VOITH_PRO_OPS_SUITE_V1_START */
(() => {
  "use strict";

  const TIMELINE_KEY = "voith_instrument_timeline_v1";
  const norm = (s) => String(s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  const escHtml = (s) => String(s || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");

  const isVisible = (el) => {
    if (!el || !el.isConnected) return false;
    const cs = window.getComputedStyle(el);
    if (cs.display === "none" || cs.visibility === "hidden" || cs.opacity === "0") return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  };

  const setControlValue = (el, val) => {
    if (!el) return false;
    const str = String(val == null ? "" : val).trim();
    if (el.tagName === "SELECT") {
      if (!str) return false;
      const target = norm(str);
      const opts = Array.from(el.options || []);
      const hit =
        opts.find((o) => norm(o.value) === target || norm(o.textContent) === target) ||
        opts.find((o) => norm(o.textContent).includes(target) || (target.length >= 4 && target.includes(norm(o.textContent))));
      if (hit) el.value = hit.value;
      else return false;
    } else {
      let finalVal = str;
      if (String(el.type || "").toLowerCase() === "date" && str) {
        const m = str.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
        if (m) finalVal = `${m[3]}-${m[2]}-${m[1]}`;
      }
      const proto = el.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      const desc = Object.getOwnPropertyDescriptor(proto, "value");
      if (desc && desc.set) desc.set.call(el, finalVal);
      else el.value = finalVal;
    }
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
    return true;
  };

  const getFieldHint = (el) => {
    const parts = [el.id, el.name, el.placeholder, el.getAttribute("aria-label")];
    if (el.id) {
      const lbl = document.querySelector(`label[for="${el.id}"]`);
      if (lbl) parts.push(lbl.textContent);
    }
    const closestLbl = el.closest("label");
    if (closestLbl) parts.push(closestLbl.textContent);
    if (el.previousElementSibling && String(el.previousElementSibling.textContent || "").length < 80) {
      parts.push(el.previousElementSibling.textContent);
    }
    if (el.parentElement) {
      const sib = el.parentElement.querySelector("label, span, p");
      if (sib && sib !== el && String(sib.textContent || "").length < 80) parts.push(sib.textContent);
      if (el.parentElement.previousElementSibling && String(el.parentElement.previousElementSibling.textContent || "").length < 80) {
        parts.push(el.parentElement.previousElementSibling.textContent);
      }
    }
    return norm(parts.filter(Boolean).join(" "));
  };

  const copyToClipboard = async (text) => {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch (_) {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.style.cssText = "position:fixed;left:-9999px;";
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand("copy");
      ta.remove();
      return ok;
    }
  };

  const showMiniToast = (msg, bg = "#0f172a", border = "#38bdf8") => {
    let t = document.getElementById("vu-ops-toast");
    if (t) t.remove();
    t = document.createElement("div");
    t.id = "vu-ops-toast";
    t.style.cssText = `position:fixed;bottom:22px;left:50%;transform:translateX(-50%);z-index:2147483200;background:${bg};color:#f8fafc;border:1px solid ${border};border-radius:10px;padding:9px 15px;font-size:12.5px;font-weight:700;font-family:system-ui,-apple-system,sans-serif;box-shadow:0 14px 36px rgba(0,0,0,.38);max-width:92vw;text-align:center;`;
    t.textContent = msg;
    document.body.appendChild(t);
    setTimeout(() => { if (t && t.isConnected) t.remove(); }, 3400);
  };

  /* -------------------- UTILITARIOS DE DATA, FAIXA, TIPO E SETOR (v1.1) -------------------- */
  const OFFICIAL_SECTORS = [
    "Voith Turbo (Ferrovi\u00e1ria)",
    "Voith Turbo (Ferrovi\u00e1ria Redutor)",
    "Voith Turbo (Automotive)",
    "Voith Turbo (Automotive/Engates)",
    "Voith Turbo (Industrial)",
    "Assist\u00eancia T\u00e9cnica Automotive",
    "Assist\u00eancia T\u00e9cnica Industrial",
    "Voith Turbo - Assist. T\u00e9c. Industrial",
    "Qualidade",
    "Vorecon",
    "Metrologia / Turbo"
  ];

  const getOfficialSectorSet = () => {
    const set = new Set(OFFICIAL_SECTORS.map(norm));
    // Inclui tambem as opcoes oficiais presentes no proprio dropdown de Setor da pagina
    document.querySelectorAll("select").forEach((sel) => {
      if (sel.closest("[id^='vu-']")) return;
      const hint = getFieldHint(sel);
      const opts = Array.from(sel.options || []).map((o) => String(o.textContent || o.value || "").trim()).filter(Boolean);
      const looksSector = /setor|sector/.test(hint) || opts.some((t) => /todos os setores/i.test(norm(t)));
      if (!looksSector) return;
      opts.forEach((opt) => {
        const n = norm(opt);
        if (!n || /^todos|^selecione|^qualquer/.test(n)) return;
        set.add(n);
      });
    });
    return set;
  };

  const suggestOfficialSector = (raw) => {
    const s = norm(raw);
    if (!s || s === "-" || s === "\u2014") return "";
    if (s.includes("ferrovi") && s.includes("redutor")) return "Voith Turbo (Ferrovi\u00e1ria Redutor)";
    if (s.includes("ferrovi")) return "Voith Turbo (Ferrovi\u00e1ria)";
    if (s.includes("assist") && s.includes("automot")) return "Assist\u00eancia T\u00e9cnica Automotive";
    if (s.includes("automot") || s.includes("engate")) return "Voith Turbo (Automotive)";
    if (s.includes("assist") && s.includes("industr")) return "Assist\u00eancia T\u00e9cnica Industrial";
    if (s.includes("industr")) return "Voith Turbo (Industrial)";
    if (s.includes("qualid")) return "Qualidade";
    if (s.includes("vorecon")) return "Vorecon";
    if (s.includes("metrolog")) return "Metrologia / Turbo";
    return "";
  };

  const parseDateInfo = (raw) => {
    if (raw == null || raw === "") return { valid: false, exempt: false, str: "", date: null, daysLeft: null };

    // Suporte a objeto Date ou timestamp/serial numerico
    if (raw instanceof Date && !isNaN(raw.getTime())) {
      const y = raw.getFullYear(), m = raw.getMonth() + 1, d = raw.getDate();
      return parseDateInfo(`${String(d).padStart(2, "0")}/${String(m).padStart(2, "0")}/${y}`);
    }
    if (typeof raw === "number" && Number.isFinite(raw)) {
      if (raw > 1e11) return parseDateInfo(new Date(raw));
      if (raw >= 30000 && raw <= 75000) {
        const excelEpoch = new Date(Date.UTC(1899, 11, 30) + Math.round(raw) * 86400000);
        return parseDateInfo(excelEpoch);
      }
    }

    const s = String(raw).trim();
    if (!s || /^[-–—]+$/.test(s)) return { valid: false, exempt: false, str: "", date: null, daysLeft: null };
    if (/^(isento|n\/a|na|nao aplicavel|sem calibracao|referencia|indeterminad[oa])$/i.test(norm(s))) {
      return { valid: true, exempt: true, str: s, date: null, daysLeft: 9999 };
    }

    let d = 0, m = 0, y = 0;
    let hit = s.match(/^(\d{1,2})[\/.-](\d{1,2})[\/.-](\d{4})/);
    if (hit) {
      d = Number(hit[1]); m = Number(hit[2]); y = Number(hit[3]);
    } else {
      hit = s.match(/^(\d{4})[\/.-](\d{1,2})[\/.-](\d{1,2})/);
      if (hit) {
        y = Number(hit[1]); m = Number(hit[2]); d = Number(hit[3]);
      } else {
        hit = s.match(/^(\d{1,2})[\/.-](\d{1,2})[\/.-](\d{2})(?:\D|$)/);
        if (hit) {
          d = Number(hit[1]); m = Number(hit[2]); y = 2000 + Number(hit[3]);
        } else {
          hit = s.match(/^(\d{1,2})[\/.-](\d{4})$/);
          if (hit) {
            m = Number(hit[1]); y = Number(hit[2]); d = new Date(y, m, 0).getDate();
          }
        }
      }
    }

    if (!hit || m < 1 || m > 12 || d < 1 || d > 31 || y < 2000 || y > 2100) {
      return { valid: false, exempt: false, str: s, date: null, daysLeft: null };
    }
    const dt = new Date(y, m - 1, d, 23, 59, 59);
    if (dt.getFullYear() !== y || dt.getMonth() !== m - 1 || dt.getDate() !== d) {
      return { valid: false, exempt: false, str: s, date: null, daysLeft: null };
    }
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const daysLeft = Math.floor((dt.getTime() - today.getTime()) / 86400000);
    const br = `${String(d).padStart(2, "0")}/${String(m).padStart(2, "0")}/${y}`;
    return { valid: true, exempt: false, str: br, date: dt, daysLeft };
  };

  const toNum = (s) => {
    if (s == null || s === "") return null;
    const cleaned = String(s).trim().replace(/\.(?=\d{3}(?:[^\d]|$))/g, "").replace(",", ".");
    if (!/^-?\d+(?:\.\d+)?$/.test(cleaned)) {
      const m = cleaned.match(/-?\d+(?:\.\d+)?/);
      if (!m) return null;
      const n2 = parseFloat(m[0]);
      return Number.isFinite(n2) ? n2 : null;
    }
    const n = parseFloat(cleaned);
    return Number.isFinite(n) ? n : null;
  };

  const isMeaningfulRangeText = (val) => {
    if (val == null) return false;
    const s = String(val).trim();
    if (!s) return false;
    const n = norm(s);
    if (/^(n\/a|na|s\/f|sem faixa|nao informad[oa]|indefinid[oa]|nenhum[a]?|null|undefined|-+|_+)$/.test(n)) return false;
    const stripped = s.replace(/[-–—~\s/|.:,;]+/g, "");
    return /[a-zA-Z0-9]/.test(stripped);
  };

  const parseRangeFromText = (rawText) => {
    const s = String(rawText || "").trim();
    if (!isMeaningfulRangeText(s)) return null;
    const noDates = s.replace(/\b\d{1,2}\/\d{1,2}\/\d{2,4}\b/g, " ");

    // Aceita intervalos mesmo com unidades no meio (ex: "0 mm ~ 150 mm", "20 N.m a 100 N.m", "0,1 ~ 200")
    let m = noDates.match(/(-?\d+(?:[.,]\d+)?)\s*(?:[a-zA-Z\u00b0"'.\/]{0,6})\s*(?:~|\ba\b|\bat[e\u00e9]\b|\u2013|\u2014|-|\.{2})\s*(-?\d+(?:[.,]\d+)?)/i);
    if (m) {
      const a = toNum(m[1]), b = toNum(m[2]);
      if (a !== null && b !== null) return { min: Math.min(a, b), max: Math.max(a, b), raw: s };
    }
    // Medida unica com ou sem unidade (ex: "300mm", "150", "M 18X4")
    m = noDates.match(/(-?\d+(?:[.,]\d+)?)/);
    if (m) {
      const v = toNum(m[1]);
      if (v !== null) return { min: 0, max: v, raw: s };
    }
    return null;
  };

  const extractRange = (obj) => {
    const iniStr = obj.faixaIni == null ? "" : String(obj.faixaIni).trim();
    const fimStr = obj.faixaFim == null ? "" : String(obj.faixaFim).trim();
    const faixaStr = obj.faixa == null ? "" : String(obj.faixa).trim();

    const iniOk = isMeaningfulRangeText(iniStr);
    const fimOk = isMeaningfulRangeText(fimStr);
    const faixaOk = isMeaningfulRangeText(faixaStr);

    let display = "";
    if (iniOk && fimOk) display = `${iniStr} ~ ${fimStr}`;
    else if (iniOk) display = iniStr;
    else if (fimOk) display = fimStr;
    else if (faixaOk) display = faixaStr;

    const hasFaixa = Boolean(display);
    let rangeObj = null;

    const a = iniOk ? toNum(iniStr) : null;
    const b = fimOk ? toNum(fimStr) : null;
    if (a !== null && b !== null) {
      rangeObj = { min: Math.min(a, b), max: Math.max(a, b), raw: display };
    } else if (faixaOk) {
      rangeObj = parseRangeFromText(faixaStr);
      if (rangeObj) rangeObj.raw = display;
    } else if (b !== null) {
      rangeObj = { min: 0, max: b, raw: display };
    } else if (a !== null) {
      rangeObj = { min: 0, max: a, raw: display };
    } else if (obj.desc) {
      // Para o Substituto, tenta extrair numero da descricao sem mascarar "Sem Faixa" se o campo faixa estiver realmente vazio
      const fromDesc = parseRangeFromText(obj.desc);
      if (fromDesc && /\d+\s*(?:~|-|\ba\b|mm|nm|kgf|bar|psi|pol|")/i.test(obj.desc)) {
        rangeObj = fromDesc;
      }
    }

    return { hasFaixa, display, rangeObj };
  };

  const TYPE_RULES = [
    { id: "paquimetro",       label: "Paqu\u00edmetro",        re: /paquim/i },
    { id: "micrometro",       label: "Micr\u00f4metro",        re: /microm/i },
    { id: "torquimetro",      label: "Torqu\u00edmetro",       re: /torquim/i },
    { id: "relogio",          label: "Rel\u00f3gio",           re: /relogio/i },
    { id: "subito",           label: "S\u00fabito",            re: /subito/i },
    { id: "imicro",           label: "Imicro",                 re: /imicro/i },
    { id: "cal_folga",        label: "Calibrador de Folga",    re: /calibrador.*folga|lamina.*folga|\bfolga\b/i },
    { id: "cal_chaveta",      label: "Calibrador de Chaveta",  re: /chaveta/i },
    { id: "cal_rosca",        label: "Calibrador de Rosca",    re: /rosca/i },
    { id: "cal_tampao",       label: "Calibrador Tamp\u00e3o", re: /tampao/i },
    { id: "cal_anel",         label: "Calibrador Anel",        re: /\banel\b/i },
    { id: "dinamometro",      label: "Dinam\u00f4metro",       re: /dinamom/i },
    { id: "manometro",        label: "Man\u00f4metro",         re: /manom/i },
    { id: "vacuometro",       label: "Vacu\u00f4metro",        re: /vacuom/i },
    { id: "termometro",       label: "Term\u00f4metro",        re: /termom|pirom/i },
    { id: "termohigrometro",  label: "Termohigr\u00f4metro",   re: /termohigr|higrom/i },
    { id: "multimetro",       label: "Mult\u00edmetro",        re: /multim/i },
    { id: "alicate_amp",      label: "Alicate Amper\u00edmetro", re: /alicate|amperim/i },
    { id: "megohmetro",       label: "Meg\u00f4hmetro",        re: /megoh|megom/i },
    { id: "tacometro",        label: "Tac\u00f4metro",         re: /tacom/i },
    { id: "trena",            label: "Trena",                  re: /\btrena\b/i },
    { id: "regua",            label: "R\u00e9gua",             re: /\bregua\b/i },
    { id: "esquadro",         label: "Esquadro",               re: /esquadro/i },
    { id: "nivel",            label: "N\u00edvel",             re: /\bnivel\b/i },
    { id: "goniometro",       label: "Goni\u00f4metro",        re: /goniom|transferidor/i },
    { id: "tracador",         label: "Tra\u00e7ador / Alt\u00edmetro", re: /tracador|altimetro/i },
    { id: "rugosimetro",      label: "Rugos\u00edmetro",       re: /rugos/i },
    { id: "durometro",        label: "Dur\u00f4metro",         re: /durom/i },
    { id: "espessura",        label: "Medidor de Espessura",   re: /espessura/i },
    { id: "camada",           label: "Medidor de Camada",      re: /camada/i },
    { id: "brilho",           label: "Medidor de Brilho",      re: /brilho/i },
    { id: "balanca",          label: "Balan\u00e7a",           re: /balanca/i },
    { id: "bloco",            label: "Bloco Padr\u00e3o",      re: /\bbloco\b/i },
    { id: "multiplicador",    label: "Multiplicador de Torque", re: /multiplicador/i }
  ];

  const classifyType = (desc) => {
    const n = norm(desc);
    if (!n) return { id: "outro", label: "Instrumento" };
    for (let i = 0; i < TYPE_RULES.length; i++) {
      if (TYPE_RULES[i].re.test(n)) return { id: TYPE_RULES[i].id, label: TYPE_RULES[i].label };
    }
    const first = n.split(/\s+/)[0] || "outro";
    return { id: "w_" + first, label: String(desc || "").split(/\s+/)[0] || "Instrumento" };
  };

  /* -------------------- EXTRATOR DINAMICO DE CAMPOS (v1.1) -------------------- */
  let fetchedRawPool = [];
  let fetchedCustodyPool = [];
  let fetchedLabPool = [];
  let inFlightWrites = 0;

  const waitForPendingWrites = async (maxMs = 3500) => {
    const start = Date.now();
    await sleep(300);
    while (inFlightWrites > 0 && Date.now() - start < maxMs) await sleep(150);
  };

  const isCodeLike = (val) => {
    if (typeof val !== "string") return false;
    const s = val.trim().toUpperCase();
    return s.length >= 4 && s.length <= 26 && /^[A-Z]{1,4}[-]?\d{4,8}[A-Z0-9-]*$/.test(s);
  };

  const pickField = (o, explicitKeys, keyRegex, excludeRegex) => {
    for (let i = 0; i < explicitKeys.length; i++) {
      const k = explicitKeys[i];
      const v = o[k];
      if (v !== undefined && v !== null && typeof v !== "object" && String(v).trim() !== "") return v;
    }
    if (keyRegex) {
      const keys = Object.keys(o);
      for (let i = 0; i < keys.length; i++) {
        const k = keys[i];
        if (excludeRegex && excludeRegex.test(k)) continue;
        if (keyRegex.test(k)) {
          const v = o[k];
          if (v !== undefined && v !== null && typeof v !== "object" && String(v).trim() !== "") return v;
        }
      }
    }
    return "";
  };

  const extractItem = (o) => {
    if (!o || typeof o !== "object" || Array.isArray(o)) return null;
    let rawCode = pickField(o, ["code", "codigo", "cod", "tag", "patrimonio", "instrument_code", "id_instrumento"], null, null);
    if (!rawCode && isCodeLike(o.id)) rawCode = o.id;
    const code = String(rawCode || "").trim().toUpperCase();
    if (!code || code.length < 3 || code.length > 32 || /^\d{2}:\d{2}/.test(code) || /^\d{4}-\d{2}-\d{2}/.test(code)) return null;

    const statusRaw = String(pickField(o, ["status", "situacao", "status_metrologico", "statusMetrologico"], null, null) || "").trim();
    const stN = norm(statusRaw);
    if (o.deleted === true || o.isLost === true || o.lost === true) return null;
    if (stN === "perdido" || stN === "desativado" || stN === "baixado") return null;

    const desc = String(pickField(
      o,
      ["desc", "descricao", "description", "name", "instrumento", "equipamento", "nome", "tipo", "title"],
      /descri|instrum|equip|nome|name/i,
      /code|cod|setor|local|resp|obs|status|cal|data|date|faixa/i
    ) || "").trim();

    const setor = String(pickField(
      o,
      ["setor", "sector", "setor_oficial", "setorOficial", "sec", "area", "departamento", "dept", "chapa", "divisao"],
      /setor|sector|area|dept|chapa/i,
      /local|armar|resp|obs|code|cod/i
    ) || "").trim();

    const local = String(pickField(
      o,
      ["local", "loc", "localizacao", "location", "local_fisico", "localFisico", "armario", "cabinet", "posse", "storage", "place"],
      /local|armar|posse|storage|place|onde/i,
      /setor|sector|obs|code|cod/i
    ) || "").trim();

    const resp = String(pickField(
      o,
      ["responsavel", "responsible", "resp", "tecnico", "tech", "owner", "holder", "colaborador"],
      /respons|tecnic|owner|holder|colab/i,
      /setor|local|obs/i
    ) || "").trim();

    const cc = String(pickField(
      o,
      ["cc", "c_custo", "cCusto", "centro_custo", "centroCusto", "costCenter", "cost_center", "custo"],
      /custo|\bcc\b/i,
      /obs/i
    ) || "").trim();

    // Faixa: tenta todas as variacoes de chaves + varredura dinamica
    const faixaIni = pickField(
      o,
      ["faixa_min", "faixaMin", "faixa_inicial", "faixaInicial", "faixa_ini", "faixaIni", "min", "minimo", "range_min", "rangeMin", "cap_min", "capMin", "medida_min", "medidaMin", "faixaMinima", "f_min", "fMin", "ini", "inicial"],
      /(faixa|range|cap|medid|escala).*(min|ini)|\b(min|minimo)\b/i,
      /data|date|valid|venc|cal|status|local|setor|id|code|cod|obs/i
    );
    const faixaFim = pickField(
      o,
      ["faixa_max", "faixaMax", "faixa_final", "faixaFinal", "faixa_fim", "faixaFim", "max", "maximo", "range_max", "rangeMax", "cap_max", "capMax", "medida_max", "medidaMax", "faixaMaxima", "f_max", "fMax", "fim", "final"],
      /(faixa|range|cap|medid|escala).*(max|fin|fim)|\b(max|maximo)\b/i,
      /data|date|valid|venc|cal|status|local|setor|id|code|cod|obs/i
    );
    const faixaRaw = pickField(
      o,
      ["faixa", "faixa_medicao", "faixaMedicao", "range", "range_str", "rangeStr", "capacidade", "capacity", "cap", "escala", "scale", "medida", "medicao", "nominal", "spec", "especificacao", "dimensao", "tamanho", "size"],
      /faixa|range|capac|escala|medid|nominal|espec/i,
      /min|max|ini|fim|final|data|date|valid|venc|cal|status|local|setor|obs|code|cod/i
    );

    // Data de validade: lista completa + varredura por nome de chave + varredura por valor de data
    let validadeVal = pickField(
      o,
      [
        "validade", "val", "data_validade", "dataValidade", "validade_cal", "validadeCal",
        "next_cal", "nextCal", "nextCalibration", "next_calibration", "next_cal_date", "nextCalDate",
        "proxima_calibracao", "proximaCalibracao", "prox_calibracao", "proxCalibracao", "prox_cal", "proxCal",
        "data_prox_cal", "dataProxCal", "data_proxima_cal", "dataProximaCal", "prox",
        "cal", "cal_date", "calDate", "calibracao", "data_cal", "dataCal", "data_calibracao", "dataCalibracao",
        "due", "dueDate", "due_date", "vencimento", "venc", "exp", "expiration", "expiry", "validUntil", "valid_until",
        "date", "data", "dt"
      ],
      /valid|venc|prox|next|cal|due|exp|\bdata\b|\bdate\b|\bdt\b/i,
      /creat|updat|modif|delet|ultim|last|sent|envi|retorn|audit|log|period|meses|dias|days|status|cert|lab|num|rps/i
    );

    if (validadeVal === "" || validadeVal == null) {
      const keys = Object.keys(o);
      for (let i = 0; i < keys.length; i++) {
        const k = keys[i];
        if (/creat|updat|modif|delet|ultim|last|sent|envi|retorn|audit|log|birth|nasc|code|cod|id|desc|name|obs|faixa|range/i.test(k)) continue;
        const v = o[k];
        if (typeof v === "string" && /^\s*(\d{1,2}[\/.-]\d{1,2}[\/.-]\d{2,4}|\d{4}[\/.-]\d{1,2}[\/.-]\d{1,2})/.test(v)) {
          validadeVal = v.trim();
          break;
        }
      }
    }

    const validadeRaw = validadeVal == null ? "" : String(validadeVal).trim();
    const obs = String(pickField(o, ["obs", "observacao", "observacoes", "notes", "nota"], null, null) || "").trim();

    if (!desc && !setor && !local && !validadeRaw && !resp) return null;

    const rangeRes = extractRange({ faixaIni, faixaFim, faixa: faixaRaw, desc });
    const dateInfo = parseDateInfo(validadeVal);
    const typeInfo = classifyType(desc);

    return {
      code, desc, setor, local, resp, cc,
      faixa: rangeRes.display,
      hasFaixa: rangeRes.hasFaixa,
      rangeObj: rangeRes.rangeObj,
      validadeRaw,
      dateInfo,
      statusRaw,
      obs,
      typeId: typeInfo.id,
      typeLabel: typeInfo.label
    };
  };

  if (!window.__vuProOpsFetchHooked && typeof window.fetch === "function") {
    window.__vuProOpsFetchHooked = true;
    const prevFetch = window.fetch.bind(window);
    window.fetch = function (...args) {
      const reqUrl = typeof args[0] === "string" ? args[0] : (args[0] && args[0].url) || "";
      const initObj = args[1] || {};
      const method = String(initObj.method || (args[0] && args[0].method) || "GET").toUpperCase();
      const isWrite = ["POST", "PUT", "PATCH", "DELETE"].includes(method);
      if (isWrite) inFlightWrites++;

      const p = prevFetch(...args);
      p.then((res) => {
        if (isWrite) inFlightWrites = Math.max(0, inFlightWrites - 1);
        try {
          if (!res || !res.ok) return;
          if (!reqUrl.includes("/rest/v1/") && !reqUrl.includes("script.google.com")) return;
          const ct = String((res.headers && res.headers.get("content-type")) || "");
          if (!ct.includes("json")) return;
          res.clone().json().then((data) => {
            const arr = Array.isArray(data) ? data : (data && (data.instruments || data.items || data.data));
            if (/cautela|custody|emprest/i.test(reqUrl) && Array.isArray(arr)) {
              fetchedCustodyPool = arr;
            } else if (/lab|calib|extern|envio/i.test(reqUrl) && Array.isArray(arr)) {
              fetchedLabPool = arr;
            } else if (!/audit|log|perdido|lost/i.test(reqUrl) && Array.isArray(arr) && arr.length >= 5 && extractItem(arr[0])) {
              fetchedRawPool = arr;
            }
          }).catch(() => {});
        } catch (_) {}
      }).catch(() => {
        if (isWrite) inFlightWrites = Math.max(0, inFlightWrites - 1);
      });
      return p;
    };
  }

  // Pontua riqueza dos campos para sempre escolher a fonte mais completa (com datas, faixas e locais reais)
  const scoreSourceArray = (arr) => {
    if (!Array.isArray(arr) || arr.length < 2) return -1;
    const sample = arr.slice(0, 15);
    let hits = 0, dates = 0, ranges = 0, locals = 0, sectors = 0;
    for (let i = 0; i < sample.length; i++) {
      const it = extractItem(sample[i]);
      if (!it) continue;
      hits++;
      if (it.dateInfo.valid) dates++;
      if (it.hasFaixa) ranges++;
      if (it.local) locals++;
      if (it.setor) sectors++;
    }
    if (hits < 2) return -1;
    return arr.length + dates * 25 + ranges * 15 + locals * 6 + sectors * 5;
  };

  const getFleetSnapshot = () => {
    let rawSource = null;
    let bestScore = -1;

    const tryPickArray = (arr) => {
      const sc = scoreSourceArray(arr);
      if (sc > bestScore) {
        bestScore = sc;
        rawSource = arr;
      }
    };

    if (fetchedRawPool.length) tryPickArray(fetchedRawPool);

    [
      window.instruments,
      window.ITEMS,
      window.allInstruments,
      window.DATA,
      window.masterList,
      window.db && window.db.instruments,
      window.state && window.state.instruments,
      window.state && window.state.items,
      window.appState && window.appState.instruments
    ].forEach(tryPickArray);

    const custodyCodes = new Set();
    const labCodes = new Set();
    const extraTimelineEvents = [];

    const scanSpecialArray = (arr, kind) => {
      if (!Array.isArray(arr)) return;
      arr.forEach((o) => {
        if (!o || typeof o !== "object") return;
        const c = String(o.code || o.codigo || o.instrument_code || o.instrumento_codigo || o.tag || "").trim().toUpperCase();
        const codeMatch = c || (String(o.instrumento || o.instrument || o.details || "").match(/\b([A-Z]{2,4}[-]?\d{4,7}[A-Z0-9-]*)\b/) || [])[1];
        if (!codeMatch) return;
        const code = codeMatch.toUpperCase();
        const returned = Boolean(o.returned || o.devolvido || o.return_date || o.data_retorno || o.data_devolucao || norm(o.status).includes("devolv") || norm(o.status).includes("concluid"));

        if (kind === "custody") {
          if (!returned) custodyCodes.add(code);
          extraTimelineEvents.push({
            code,
            ts: o.created_at || o.date || o.retirada || o.data_retirada || "",
            kind: /reparo|manutenc|defeito/i.test(norm(o.motivo || o.reason || "")) ? "reparo" : "cautela",
            title: returned ? "Cautela (Devolvida)" : "Retirada em Cautela",
            detail: [o.responsavel || o.holder || o.pessoa || o.em_posse_de, o.motivo || o.reason, o.destino || o.devolver_para ? `Devolver: ${o.destino || o.devolver_para}` : ""].filter(Boolean).join(" \u2022 ")
          });
        } else if (kind === "lab") {
          if (!returned) labCodes.add(code);
          extraTimelineEvents.push({
            code,
            ts: o.sent_at || o.data_envio || o.date || o.created_at || "",
            kind: "lab",
            title: returned ? "Retorno de Laborat\u00f3rio" : "Envio para Laborat\u00f3rio",
            detail: [o.lab || o.laboratorio, o.rps ? `RPS: ${o.rps}` : "", o.obs || o.observacao].filter(Boolean).join(" \u2022 ")
          });
        }
      });
    };

    scanSpecialArray(fetchedCustodyPool, "custody");
    scanSpecialArray(fetchedLabPool, "lab");

    try {
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i) || "";
        const raw = localStorage.getItem(k);
        if (!raw || raw.length < 25 || (raw[0] !== "[" && raw[0] !== "{")) continue;
        let parsed;
        try { parsed = JSON.parse(raw); } catch (_) { continue; }

        if (/cautela|custody|emprest/i.test(k)) {
          scanSpecialArray(Array.isArray(parsed) ? parsed : (parsed.items || parsed.data), "custody");
          continue;
        }
        if (/lab|extern|calib_hist/i.test(k)) {
          scanSpecialArray(Array.isArray(parsed) ? parsed : (parsed.items || parsed.data), "lab");
          continue;
        }
        if (/audit/i.test(k)) {
          const logs = Array.isArray(parsed) ? parsed : (parsed.logs || parsed.items || []);
          if (Array.isArray(logs)) {
            logs.forEach((lg) => {
              const txt = JSON.stringify(lg || "");
              const ms = txt.match(/\b[A-Z]{2,4}[-]?\d{4,7}[A-Z0-9-]*\b/g);
              if (!ms) return;
              const uniq = Array.from(new Set(ms));
              if (uniq.length > 6) return;
              uniq.forEach((code) => {
                const act = String(lg.action || lg.acao || lg.type || "Evento");
                const det = String(lg.details || lg.detalhes || lg.msg || lg.desc || "");
                const knd = /reparo|manutenc/i.test(norm(act + " " + det)) ? "reparo" : (/cautela|devol/i.test(norm(act + " " + det)) ? "cautela" : (/lab|calibr/i.test(norm(act + " " + det)) ? "lab" : "edit"));
                extraTimelineEvents.push({ code: code.toUpperCase(), ts: lg.timestamp || lg.date || lg.ts || "", kind: knd, title: act, detail: det });
              });
            });
          }
          continue;
        }
        if (/voith_lost_categories|voith_instrument_timeline/i.test(k)) continue;

        if (Array.isArray(parsed)) {
          tryPickArray(parsed);
        } else if (parsed && typeof parsed === "object") {
          ["instruments", "items", "data", "list", "rows", "frota", "equipamentos"].forEach((sub) => tryPickArray(parsed[sub]));
          if (Array.isArray(parsed.custody || parsed.cautelas)) scanSpecialArray(parsed.custody || parsed.cautelas, "custody");
          if (Array.isArray(parsed.lab || parsed.externalLab)) scanSpecialArray(parsed.lab || parsed.externalLab, "lab");
        }
      }
    } catch (_) {}

    // Varre globals do window para caso a base mais rica esteja em outra variavel
    try {
      const keys = Object.keys(window);
      for (let i = 0; i < keys.length; i++) {
        const k = keys[i];
        if (/^(webkit|moz|on|CSS|HTML|SVG|DOM|Intl|WebGL|Audio|Media|Performance|Navigator|VoithUpgrade)/i.test(k)) continue;
        let v;
        try { v = window[k]; } catch (_) { continue; }
        if (Array.isArray(v) && v.length >= 10) tryPickArray(v);
      }
    } catch (_) {}

    const rawItems = [];
    const uniqueMap = new Map();
    const dupGroups = new Map();

    (rawSource || []).forEach((o) => {
      const it = extractItem(o);
      if (!it) return;
      rawItems.push(it);
      if (!dupGroups.has(it.code)) dupGroups.set(it.code, []);
      dupGroups.get(it.code).push(it);
      if (!uniqueMap.has(it.code)) uniqueMap.set(it.code, it);
    });

    // Complementa com linhas visiveis da tabela do Inventario se algum campo veio vazio
    document.querySelectorAll("table tbody tr").forEach((tr) => {
      if (tr.closest("[id^='vu-']")) return;
      const rowTxt = String(tr.textContent || "");
      const cm = rowTxt.match(/\b([A-Z]{2,4}[-]?\d{4,7}[A-Z0-9-]*)\b/);
      if (!cm) return;
      const it = uniqueMap.get(cm[1].toUpperCase());
      if (!it) return;
      if (!it.dateInfo.valid) {
        const dm = rowTxt.match(/\b(\d{2}\/\d{2}\/\d{4})\b/);
        if (dm) {
          it.validadeRaw = dm[1];
          it.dateInfo = parseDateInfo(dm[1]);
        }
      }
      if (!it.hasFaixa) {
        const fm = rowTxt.match(/Faixa:\s*([^\n]+)/i);
        if (fm && isMeaningfulRangeText(fm[1])) {
          const r = extractRange({ faixa: fm[1], desc: it.desc });
          it.hasFaixa = r.hasFaixa;
          it.faixa = r.display;
          if (r.rangeObj) it.rangeObj = r.rangeObj;
        }
      }
    });

    uniqueMap.forEach((it) => {
      const st = norm(it.statusRaw + " " + it.local);
      if (/(em posse|cautela|emprestad)/.test(st)) custodyCodes.add(it.code);
      if (/(aguardando|laborat|calib.*ext|reparo|manutenc)/.test(st)) labCodes.add(it.code);
    });

    return {
      rawItems,
      uniqueList: Array.from(uniqueMap.values()),
      uniqueMap,
      dupGroups,
      custodyCodes,
      labCodes,
      extraTimelineEvents
    };
  };

  /* -------------------- TIMELINE PERSISTENTE DO INSTRUMENTO -------------------- */
  const loadTimelineStore = () => {
    try { return JSON.parse(localStorage.getItem(TIMELINE_KEY) || "{}") || {}; }
    catch (_) { return {}; }
  };

  const pushTimelineEvent = (code, kind, title, detail) => {
    const c = String(code || "").trim().toUpperCase();
    if (!c) return;
    const store = loadTimelineStore();
    if (!Array.isArray(store[c])) store[c] = [];
    const nowIso = new Date().toISOString();
    const last = store[c][0];
    if (last && last.title === title && last.detail === detail && (Date.now() - new Date(last.ts).getTime()) < 45000) return;
    store[c].unshift({ ts: nowIso, kind: kind || "edit", title, detail: String(detail || "").trim() });
    if (store[c].length > 60) store[c] = store[c].slice(0, 60);
    try { localStorage.setItem(TIMELINE_KEY, JSON.stringify(store)); } catch (_) {}
  };

  const formatTimelineDate = (ts) => {
    if (!ts) return "Sem data";
    if (/^\d{2}\/\d{2}\/\d{4}/.test(String(ts))) return String(ts);
    const d = new Date(ts);
    if (isNaN(d.getTime())) return String(ts).slice(0, 16);
    const pad = (n) => String(n).padStart(2, "0");
    return `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  };

  /* -------------------- IDENTIFICACAO DO DRAWER DE INSTRUMENTO (EDICAO) -------------------- */
  const findOpenEditInstrumentDrawer = () => {
    const btns = Array.from(document.querySelectorAll("button")).filter((b) => isVisible(b) && !b.closest("#vu-sub-modal") && !b.closest("#vu-san-modal"));
    const anchorBtn = btns.find((b) => {
      const t = norm(b.textContent);
      return t === "mover p/ perdidos" || t === "cautela";
    });
    if (!anchorBtn) return null;

    let cur = anchorBtn.parentElement;
    for (let d = 0; d < 10 && cur && cur !== document.body; d++) {
      if (cur.id && cur.id.startsWith("vu-")) return null;
      const headEl = Array.from(cur.querySelectorAll("h1, h2, h3, h4, div, span")).find((el) => {
        if (!isVisible(el) || el.children.length > 2) return false;
        const txt = String(el.textContent || "").trim();
        return txt.length >= 6 && txt.length <= 95 && /\b[A-Z]{2,4}[-]?\d{4,7}[A-Z0-9-]*\b/.test(txt);
      });
      const hasMainApp = Boolean(cur.querySelector("aside nav")) || String(cur.textContent || "").includes("Monitoramento de Frota");
      if (headEl && !hasMainApp) {
        const cm = String(headEl.textContent || "").match(/\b([A-Z]{2,4}[-]?\d{4,7}[A-Z0-9-]*)\b/);
        if (cm) return { drawer: cur, code: cm[1].toUpperCase(), headerText: String(headEl.textContent || "").trim() };
      }
      cur = cur.parentElement;
    }
    return null;
  };

  const navigateAndOpenInstrument = async (code) => {
    const up = String(code || "").trim().toUpperCase();
    if (!up) return;
    const invNav = Array.from(document.querySelectorAll("aside button, aside a, nav button, nav a, button")).find((b) => {
      if (!isVisible(b) || b.closest("[id^='vu-']")) return false;
      return norm(b.textContent).startsWith("inventario");
    });
    if (invNav) { invNav.click(); await sleep(300); }

    const invSearch = Array.from(document.querySelectorAll("input")).find((el) => {
      if (!isVisible(el) || el.closest("[id^='vu-']")) return false;
      const tp = String(el.type || "text").toLowerCase();
      if (!["text", "search", ""].includes(tp)) return false;
      const sig = norm([el.placeholder, el.id, el.name].filter(Boolean).join(" "));
      return /buscar|pesquis|codigo|instrumento/.test(sig) && !String((el.parentElement && el.parentElement.textContent) || "").includes("Ctrl K");
    });
    if (invSearch) {
      setControlValue(invSearch, up);
      await sleep(360);
    }

    const hit = Array.from(document.querySelectorAll("table tbody tr button, table tbody tr a, table tbody tr td, table tbody tr")).find((el) => {
      if (!isVisible(el) || el.closest("[id^='vu-']")) return false;
      const txt = String(el.textContent || "").toUpperCase();
      return txt.includes(up);
    });
    if (hit) hit.click();
  };

  /* ============================================================================
     MODULO 1: DEVOLUCAO EM MASSA (CAUTELA & CAMPO)
     ============================================================================ */
  let bulkReturnRunning = false;

  const findCustodyTabsInfo = () => {
    const todosBtn = Array.from(document.querySelectorAll("button")).find((b) => {
      if (!isVisible(b) || b.closest("[id^='vu-']")) return false;
      return norm(b.textContent) === "todos os itens";
    });
    if (!todosBtn) return null;
    let cur = todosBtn.parentElement;
    for (let d = 0; d < 3 && cur; d++) {
      const txt = norm(cur.textContent || "");
      if (txt.includes("por pessoa") && txt.includes("todos os itens")) return { container: cur, todosBtn };
      cur = cur.parentElement;
    }
    return null;
  };

  const findCustodyItemsTable = () => {
    const tables = Array.from(document.querySelectorAll("table")).filter((tb) => isVisible(tb) && !tb.closest("[id^='vu-']"));
    for (let i = 0; i < tables.length; i++) {
      const ths = Array.from(tables[i].querySelectorAll("thead th"));
      const head = norm(ths.map((th) => th.textContent).join(" "));
      if (head.includes("motivo") && (head.includes("em posse") || head.includes("retirada") || head.includes("devolver"))) {
        const idxPosse = ths.findIndex((th) => norm(th.textContent).includes("posse"));
        const idxDevolver = ths.findIndex((th) => norm(th.textContent).includes("devolver"));
        const idxMotivo = ths.findIndex((th) => norm(th.textContent).includes("motivo"));
        return { table: tables[i], idxPosse, idxDevolver, idxMotivo };
      }
    }
    return null;
  };

  const getCustodyRowMeta = (tr, tableInfo) => {
    const tds = Array.from(tr.querySelectorAll("td"));
    const fullTxt = String(tr.textContent || "");
    const cm = fullTxt.match(/\b([A-Z]{2,4}[-]?\d{4,7}[A-Z0-9-]*)\b/);
    const code = cm ? cm[1].toUpperCase() : "";
    const instTxt = String((tds[0] && tds[0].textContent) || "").replace(/\s+/g, " ").trim();
    const person = String((tableInfo.idxPosse >= 0 && tds[tableInfo.idxPosse] && tds[tableInfo.idxPosse].textContent) || "").replace(/\s+/g, " ").trim();
    const dest = String((tableInfo.idxDevolver >= 0 && tds[tableInfo.idxDevolver] && tds[tableInfo.idxDevolver].textContent) || "").replace(/\s+/g, " ").trim();
    const motivo = String((tableInfo.idxMotivo >= 0 && tds[tableInfo.idxMotivo] && tds[tableInfo.idxMotivo].textContent) || "").replace(/\s+/g, " ").trim();
    const key = `${code || instTxt}|${person}|${dest}`;
    return { code, instTxt, person, dest, motivo, key };
  };

  const triggerSingleRowReturn = async (tr, meta, returnNote) => {
    const origConfirm = window.confirm;
    const origPrompt = window.prompt;
    try {
      window.confirm = () => true;
      window.prompt = (_msg, defVal) => returnNote || defVal || "Devolvido em lote";

      const directBtn = Array.from(tr.querySelectorAll("button")).find((b) => {
        if (!isVisible(b) || b.classList.contains("vu-ret-chk")) return false;
        const sig = norm(b.textContent + " " + (b.title || "") + " " + (b.getAttribute("aria-label") || ""));
        return /(devolv|baixar|retorn|receb|conclu|finaliz|check)/.test(sig) && !/(excluir|delet|apagar|comprov|pdf|copiar)/.test(sig);
      });

      if (directBtn) {
        directBtn.click();
      } else {
        const anyBtn = Array.from(tr.querySelectorAll("button")).find((b) => isVisible(b) && !b.classList.contains("vu-ret-chk"));
        if (anyBtn) anyBtn.click();
        else tr.click();
      }

      await sleep(320);

      const modalOverlay = Array.from(document.querySelectorAll("[role=dialog], .fixed.inset-0, .modal")).reverse().find((el) => {
        if (!isVisible(el) || (el.id && el.id.startsWith("vu-"))) return false;
        const t = norm(el.textContent || "");
        return /(devol|retorn|baixar cautela|confirmar receb|armario|devolver para)/.test(t);
      });

      if (modalOverlay) {
        if (returnNote) {
          const obsEl = Array.from(modalOverlay.querySelectorAll("input, textarea")).find((el) => {
            if (!isVisible(el) || el.disabled) return false;
            return /(obs|nota|motivo|coment|estado|condic)/.test(getFieldHint(el));
          });
          if (obsEl && !obsEl.value) setControlValue(obsEl, returnNote);
        }

        const confirmBtn = Array.from(modalOverlay.querySelectorAll("button")).find((b) => {
          if (!isVisible(b) || b.disabled) return false;
          const t = norm(b.textContent);
          return /(confirmar|devolver|registrar devol|salvar|baixar|sim|concluir)/.test(t) && !/(cancelar|fechar)/.test(t);
        });
        if (confirmBtn) {
          confirmBtn.click();
          await waitForPendingWrites(2200);
          await sleep(450);
          return true;
        }
        return false;
      }

      await waitForPendingWrites(1800);
      await sleep(320);
      return true;
    } finally {
      window.confirm = origConfirm;
      window.prompt = origPrompt;
    }
  };

  const executeBulkReturnQueue = async (selectedMetas, returnNote) => {
    bulkReturnRunning = true;
    const modal = document.getElementById("vu-ret-modal");
    if (modal) modal.remove();

    let prog = document.getElementById("vu-ret-progress");
    if (prog) prog.remove();
    prog = document.createElement("div");
    prog.id = "vu-ret-progress";
    prog.style.cssText = "position:fixed;top:16px;left:50%;transform:translateX(-50%);z-index:2147483120;width:min(460px,93vw);background:#064e3b;color:#ffffff;border:1px solid #34d399;border-radius:14px;padding:15px 18px;box-shadow:0 22px 55px rgba(0,0,0,.48);font-family:system-ui,-apple-system,sans-serif;";
    document.body.appendChild(prog);

    const ok = [], fail = [];
    const draw = (idx, label, msg) => {
      const pct = Math.round((idx / selectedMetas.length) * 100);
      prog.innerHTML =
        `<div style="display:flex;justify-content:space-between;font-size:13px;font-weight:800;">` +
          `<span>Devolu\u00e7\u00e3o em Massa (${idx}/${selectedMetas.length})</span><span style="color:#6ee7b7;">${pct}%</span>` +
        `</div>` +
        `<div style="font-size:12px;color:#d1fae5;margin:6px 0 8px;">${msg}${label ? " \u2014 <strong>" + escHtml(label) + "</strong>" : ""}</div>` +
        `<div style="height:7px;background:rgba(255,255,255,.18);border-radius:999px;overflow:hidden;"><div style="height:100%;width:${pct}%;background:#34d399;transition:width .2s;"></div></div>`;
    };

    try {
      for (let i = 0; i < selectedMetas.length; i++) {
        const meta = selectedMetas[i];
        const label = meta.code || meta.instTxt;
        draw(i, label, "Registrando devolu\u00e7\u00e3o ao arm\u00e1rio de origem");

        const tInfo = findCustodyItemsTable();
        if (!tInfo) { fail.push(`${label} (tabela n\u00e3o vis\u00edvel)`); continue; }

        const curRows = Array.from(tInfo.table.querySelectorAll("tbody tr")).filter((r) => isVisible(r) && r.id !== "vu-custody-empty-row");
        const targetRow = curRows.find((r) => {
          const m = getCustodyRowMeta(r, tInfo);
          return m.key === meta.key || (meta.code && m.code === meta.code && m.person === meta.person);
        });

        if (!targetRow) { fail.push(`${label} (linha n\u00e3o encontrada)`); continue; }

        const success = await triggerSingleRowReturn(targetRow, meta, returnNote);
        if (success) {
          ok.push(label);
          if (meta.code) {
            pushTimelineEvent(
              meta.code,
              "cautela",
              "Devolu\u00e7\u00e3o de Cautela (Lote)",
              `Devolvido por ${meta.person || "t\u00e9cnico"}${meta.dest && meta.dest !== "-" ? " \u2192 " + meta.dest : ""}${returnNote ? " | " + returnNote : ""}`
            );
          }
          draw(i + 1, label, "Devolvido com sucesso");
        } else {
          fail.push(`${label} (bot\u00e3o de devolu\u00e7\u00e3o n\u00e3o localizado)`);
        }
      }
      if (ok.length > 0) await waitForPendingWrites(3500);
    } finally {
      bulkReturnRunning = false;
    }

    prog.innerHTML =
      `<div style="display:flex;justify-content:space-between;align-items:center;gap:10px;">` +
        `<div style="font-size:13.5px;font-weight:800;color:${fail.length ? "#fde047" : "#6ee7b7"};">Conclu\u00eddo: ${ok.length} de ${selectedMetas.length} devolvido(s)</div>` +
        `<button type="button" id="vu-ret-prog-close" style="padding:4px 10px;border-radius:6px;border:1px solid rgba(255,255,255,.35);background:transparent;color:#fff;font-weight:700;font-size:11.5px;cursor:pointer;">Fechar</button>` +
      `</div>` +
      (fail.length ? `<div style="margin-top:6px;font-size:11.5px;color:#fecaca;">N\u00e3o conclu\u00eddos: ${escHtml(fail.join(", "))}</div>` : `<div style="margin-top:6px;font-size:11.5px;color:#d1fae5;">Todas as cautelas selecionadas foram baixadas e registradas no hist\u00f3rico.</div>`);
    prog.querySelector("#vu-ret-prog-close").onclick = () => prog.remove();
    setTimeout(() => { if (prog && prog.isConnected && !fail.length) prog.remove(); }, 6500);
    scheduleUI(200);
  };

  const openBulkReturnModal = (selectedMetas) => {
    const old = document.getElementById("vu-ret-modal");
    if (old) old.remove();

    const ov = document.createElement("div");
    ov.id = "vu-ret-modal";
    ov.style.cssText = "position:fixed;inset:0;z-index:2147482800;background:rgba(15,23,42,.66);display:flex;align-items:center;justify-content:center;padding:14px;font-family:system-ui,-apple-system,sans-serif;";
    ov.innerHTML =
      `<div style="width:min(540px,95vw);max-height:88vh;background:#ffffff;color:#0f172a;border-radius:16px;overflow:hidden;box-shadow:0 25px 65px rgba(0,0,0,.45);display:flex;flex-direction:column;">` +
        `<div style="background:linear-gradient(90deg,#065f46,#059669);color:#ffffff;padding:14px 18px;display:flex;justify-content:space-between;align-items:center;">` +
          `<div>` +
            `<div style="font-size:15.5px;font-weight:800;">Devolu\u00e7\u00e3o em Massa (${selectedMetas.length} item${selectedMetas.length > 1 ? "ns" : ""})</div>` +
            `<div style="font-size:12px;color:#d1fae5;">Baixa todos os instrumentos selecionados de volta ao arm\u00e1rio de origem.</div>` +
          `</div>` +
          `<button type="button" id="vu-ret-close" style="width:32px;height:32px;border-radius:8px;border:1px solid rgba(255,255,255,.35);background:rgba(255,255,255,.15);color:#fff;font-size:18px;cursor:pointer;">&times;</button>` +
        `</div>` +
        `<div style="padding:15px 18px;overflow-y:auto;display:grid;gap:12px;">` +
          `<div style="max-height:230px;overflow-y:auto;border:1px solid #cbd5e1;border-radius:10px;background:#f8fafc;">` +
            selectedMetas.map((m) =>
              `<div style="padding:8px 11px;border-bottom:1px solid #e2e8f0;display:flex;justify-content:space-between;align-items:center;gap:8px;font-size:12px;">` +
                `<div><strong style="color:#065f46;">${escHtml(m.code || m.instTxt)}</strong>${m.code ? ` <span style="color:#334155;">\u2014 ${escHtml(m.instTxt.replace(m.code, "").trim())}</span>` : ""}<div style="font-size:11px;color:#64748b;">Posse: ${escHtml(m.person || "-")} &bull; ${escHtml(m.motivo || "-")}</div></div>` +
                `<span style="padding:3px 8px;border-radius:999px;background:#ecfdf5;border:1px solid #a7f3d0;color:#047857;font-size:11px;font-weight:800;white-space:nowrap;">${escHtml(m.dest && m.dest !== "-" ? m.dest : "Origem")}</span>` +
              `</div>`
            ).join("") +
          `</div>` +
          `<div style="display:grid;gap:5px;">` +
            `<label style="font-size:11.5px;font-weight:800;color:#334155;text-transform:uppercase;">Observa\u00e7\u00e3o da devolu\u00e7\u00e3o (opcional)</label>` +
            `<input id="vu-ret-note" type="text" placeholder="Ex: Conferido e devolvido intacto no arm\u00e1rio" style="width:100%;padding:8px 10px;border-radius:8px;border:1px solid #cbd5e1;font-size:12.5px;box-sizing:border-box;">` +
          `</div>` +
        `</div>` +
        `<div style="padding:12px 18px;border-top:1px solid #e2e8f0;background:#f8fafc;display:flex;justify-content:flex-end;gap:9px;">` +
          `<button type="button" id="vu-ret-cancel" style="padding:8px 15px;border-radius:9px;border:1px solid #cbd5e1;background:#fff;color:#334155;font-weight:700;font-size:12.5px;cursor:pointer;">Cancelar</button>` +
          `<button type="button" id="vu-ret-go" style="padding:8px 17px;border-radius:9px;border:none;background:#059669;color:#fff;font-weight:800;font-size:12.5px;cursor:pointer;">Confirmar Devolu\u00e7\u00e3o (${selectedMetas.length})</button>` +
        `</div>` +
      `</div>`;

    document.body.appendChild(ov);
    ov.querySelector("#vu-ret-close").onclick = () => ov.remove();
    ov.querySelector("#vu-ret-cancel").onclick = () => ov.remove();
    ov.querySelector("#vu-ret-go").onclick = () => {
      const note = String(ov.querySelector("#vu-ret-note").value || "").trim();
      executeBulkReturnQueue(selectedMetas, note);
    };
  };

  const renderBulkReturnUI = () => {
    if (bulkReturnRunning) return;
    const tabsInfo = findCustodyTabsInfo();
    const tableInfo = findCustodyItemsTable();
    const existingBar = document.getElementById("vu-bulk-return-bar");

    if (!tabsInfo || !tableInfo) {
      if (existingBar) existingBar.remove();
      return;
    }

    const tbody = tableInfo.table.querySelector("tbody");
    if (!tbody) return;

    const visibleRows = Array.from(tbody.querySelectorAll("tr")).filter((tr) => {
      if (!isVisible(tr) || tr.id === "vu-custody-empty-row") return false;
      const t = norm(tr.textContent || "");
      return t.length > 0 && !/nenhum (item|instrumento|registro|resultado)/.test(t);
    });

    const personCounts = new Map();
    const selectedMetas = [];

    visibleRows.forEach((tr) => {
      const meta = getCustodyRowMeta(tr, tableInfo);
      if (meta.person && meta.person !== "-") {
        personCounts.set(meta.person, (personCounts.get(meta.person) || 0) + 1);
      }

      const firstTd = tr.querySelector("td");
      if (firstTd) {
        let chk = firstTd.querySelector(".vu-ret-chk");
        if (!chk) {
          chk = document.createElement("input");
          chk.type = "checkbox";
          chk.className = "vu-ret-chk";
          chk.title = "Selecionar para Devolu\u00e7\u00e3o em Massa";
          chk.style.cssText = "width:15px;height:15px;accent-color:#059669;cursor:pointer;margin-right:7px;vertical-align:middle;flex-shrink:0;";
          chk.addEventListener("click", (ev) => ev.stopPropagation());
          chk.addEventListener("change", () => renderBulkReturnUI());
          firstTd.insertBefore(chk, firstTd.firstChild);
        }
        chk.dataset.vuPerson = meta.person;
        if (chk.checked) selectedMetas.push(meta);
      }
    });

    const isDark = document.documentElement.classList.contains("dark") || document.body.classList.contains("dark");
    let bar = existingBar;
    const anchorEl = document.getElementById("vu-custody-reason-bar") || tabsInfo.container;
    if (!bar || bar.previousElementSibling !== anchorEl) {
      if (bar) bar.remove();
      bar = document.createElement("div");
      bar.id = "vu-bulk-return-bar";
      anchorEl.insertAdjacentElement("afterend", bar);
    }

    const peopleList = Array.from(personCounts.entries()).sort((a, b) => b[1] - a[1]);
    const sig = `${visibleRows.length}|${selectedMetas.length}|${peopleList.map((p) => p.join(":")).join(",")}|${isDark ? "d" : "l"}`;
    if (bar.dataset.vuSig === sig) return;
    bar.dataset.vuSig = sig;

    const bg = isDark ? "rgba(6,78,59,.28)" : "#ecfdf5";
    const bd = isDark ? "rgba(52,211,153,.35)" : "#a7f3d0";
    const col = isDark ? "#6ee7b7" : "#065f46";

    bar.style.cssText =
      `margin:6px 0 10px;padding:8px 11px;border-radius:12px;background:${bg};border:1px solid ${bd};` +
      `display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;font-family:system-ui,-apple-system,Segoe UI,sans-serif;`;

    bar.innerHTML =
      `<div style="display:flex;align-items:center;gap:7px;flex-wrap:wrap;">` +
        `<span style="font-size:11px;font-weight:800;text-transform:uppercase;letter-spacing:.04em;color:${col};">Devolu\u00e7\u00e3o em Massa:</span>` +
        `<select id="vu-ret-person-sel" style="padding:5px 9px;border-radius:8px;border:1px solid ${bd};background:${isDark ? "#0f172a" : "#ffffff"};color:${isDark ? "#f8fafc" : "#0f172a"};font-size:12px;font-weight:700;cursor:pointer;">` +
          `<option value="">Selecionar por pessoa...</option>` +
          peopleList.map(([p, c]) => `<option value="${escHtml(p)}">${escHtml(p)} (${c})</option>`).join("") +
        `</select>` +
        `<button type="button" id="vu-ret-sel-all" style="padding:5px 10px;border-radius:8px;border:1px solid ${bd};background:${isDark ? "#1e293b" : "#ffffff"};color:${col};font-size:11.5px;font-weight:800;cursor:pointer;">${selectedMetas.length === visibleRows.length && visibleRows.length > 0 ? "Desmarcar" : "Marcar vis\u00edveis"}</button>` +
      `</div>` +
      `<button type="button" id="vu-ret-run-btn" ${selectedMetas.length ? "" : "disabled"} style="padding:6px 13px;border-radius:9px;border:none;background:${selectedMetas.length ? "#059669" : "#94a3b8"};color:#ffffff;font-size:12px;font-weight:800;cursor:${selectedMetas.length ? "pointer" : "not-allowed"};white-space:nowrap;">Devolver Selecionados (${selectedMetas.length})</button>`;

    const personSel = bar.querySelector("#vu-ret-person-sel");
    personSel.onchange = () => {
      const chosen = personSel.value;
      if (!chosen) return;
      visibleRows.forEach((tr) => {
        const chk = tr.querySelector(".vu-ret-chk");
        if (chk) chk.checked = (chk.dataset.vuPerson === chosen);
      });
      renderBulkReturnUI();
    };

    bar.querySelector("#vu-ret-sel-all").onclick = () => {
      const checkTarget = !(selectedMetas.length === visibleRows.length && visibleRows.length > 0);
      visibleRows.forEach((tr) => {
        const chk = tr.querySelector(".vu-ret-chk");
        if (chk) chk.checked = checkTarget;
      });
      renderBulkReturnUI();
    };

    bar.querySelector("#vu-ret-run-btn").onclick = () => {
      if (selectedMetas.length) openBulkReturnModal(selectedMetas);
    };
  };

  /* ============================================================================
     MODULO 2: BOTAO "ENCONTRAR SUBSTITUTO" (NO DRAWER DO INSTRUMENTO)
     ============================================================================ */
  const openSubstituteModal = (targetCode) => {
    const old = document.getElementById("vu-sub-modal");
    if (old) old.remove();

    const snap = getFleetSnapshot();
    const target = snap.uniqueMap.get(targetCode) || { code: targetCode, desc: targetCode, typeId: "outro", typeLabel: "Instrumento", rangeObj: null, setor: "", local: "" };
    const tRange = target.rangeObj;

    const exactMatches = [];
    const altMatches = [];

    snap.uniqueList.forEach((cand) => {
      if (cand.code === target.code) return;
      if (cand.typeId !== target.typeId) return;

      const isValidDate = cand.dateInfo.valid && cand.dateInfo.daysLeft >= 0;
      const inCustody = snap.custodyCodes.has(cand.code);
      const inLab = snap.labCodes.has(cand.code);
      if (!isValidDate || inCustody || inLab) return;

      const sameSectorBonus = target.setor && norm(cand.setor) === norm(target.setor) ? 1 : 0;
      const hasLocalBonus = cand.local && norm(cand.local) !== "sem local" && cand.local !== "-" ? 1 : 0;

      if (tRange && cand.rangeObj) {
        const covers = cand.rangeObj.min <= tRange.min && cand.rangeObj.max >= tRange.max;
        if (covers) {
          const spanDiff = (cand.rangeObj.max - cand.rangeObj.min) - (tRange.max - tRange.min);
          exactMatches.push({ cand, spanDiff, sameSectorBonus, hasLocalBonus });
        } else {
          altMatches.push({ cand, sameSectorBonus, hasLocalBonus, note: "Faixa diferente" });
        }
      } else {
        exactMatches.push({ cand, spanDiff: 0, sameSectorBonus, hasLocalBonus, noRange: !tRange });
      }
    });

    exactMatches.sort((a, b) => a.spanDiff - b.spanDiff || b.sameSectorBonus - a.sameSectorBonus || b.hasLocalBonus - a.hasLocalBonus || b.cand.dateInfo.daysLeft - a.cand.dateInfo.daysLeft);
    altMatches.sort((a, b) => b.sameSectorBonus - a.sameSectorBonus || b.hasLocalBonus - a.hasLocalBonus || b.cand.dateInfo.daysLeft - a.cand.dateInfo.daysLeft);

    const renderCard = (entry, isIdeal) => {
      const c = entry.cand;
      const badge = isIdeal
        ? (entry.noRange
            ? `<span style="padding:2px 8px;border-radius:999px;background:#dbeafe;color:#1d4ed8;font-size:10.5px;font-weight:800;">Mesmo tipo &bull; Livre</span>`
            : `<span style="padding:2px 8px;border-radius:999px;background:#dcfce7;color:#15803d;font-size:10.5px;font-weight:800;">Cobre 100% da faixa</span>`)
        : `<span style="padding:2px 8px;border-radius:999px;background:#fef3c7;color:#92400e;font-size:10.5px;font-weight:800;">Faixa parcial</span>`;

      const locTxt = c.local && norm(c.local) !== "sem local" ? c.local : "Sem local cadastrado";
      const valTxt = c.dateInfo.exempt ? c.dateInfo.str : `${c.dateInfo.str} (+${c.dateInfo.daysLeft}d)`;
      return (
        `<div style="padding:11px 13px;border-radius:11px;border:1px solid ${isIdeal ? "#bbf7d0" : "#e2e8f0"};background:${isIdeal ? "#f0fdf4" : "#ffffff"};display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;">` +
          `<div style="display:grid;gap:3px;min-width:220px;flex:1;">` +
            `<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">` +
              `<strong style="font-size:13.5px;color:#003399;">${escHtml(c.code)}</strong>` +
              `<span style="font-size:12.5px;font-weight:700;color:#0f172a;">${escHtml(c.desc)}</span>` +
              badge +
            `</div>` +
            `<div style="font-size:11.5px;color:#475569;display:flex;gap:10px;flex-wrap:wrap;">` +
              `<span><strong>Faixa:</strong> ${escHtml(c.faixa || "N\u00e3o informada")}</span>` +
              `<span><strong>Local:</strong> <span style="color:#0f172a;font-weight:700;">${escHtml(locTxt)}</span></span>` +
              `<span><strong>Setor:</strong> ${escHtml(c.setor || "-")}</span>` +
              `<span><strong>Validade:</strong> ${escHtml(valTxt)}</span>` +
            `</div>` +
          `</div>` +
          `<div style="display:flex;gap:6px;flex-shrink:0;">` +
            `<button type="button" data-sub-copy="${escHtml(c.code)}" style="padding:6px 10px;border-radius:8px;border:1px solid #cbd5e1;background:#ffffff;color:#334155;font-size:11.5px;font-weight:700;cursor:pointer;">Copiar</button>` +
            `<button type="button" data-sub-open="${escHtml(c.code)}" style="padding:6px 11px;border-radius:8px;border:none;background:#004899;color:#ffffff;font-size:11.5px;font-weight:800;cursor:pointer;">Abrir</button>` +
          `</div>` +
        `</div>`
      );
    };

    const ov = document.createElement("div");
    ov.id = "vu-sub-modal";
    ov.style.cssText = "position:fixed;inset:0;z-index:2147482850;background:rgba(15,23,42,.66);display:flex;align-items:center;justify-content:center;padding:14px;font-family:system-ui,-apple-system,sans-serif;";
    ov.innerHTML =
      `<div style="width:min(760px,96vw);max-height:90vh;background:#ffffff;color:#0f172a;border-radius:16px;overflow:hidden;box-shadow:0 26px 70px rgba(0,0,0,.48);display:flex;flex-direction:column;">` +
        `<div style="background:linear-gradient(90deg,#002466,#0284c7);color:#ffffff;padding:14px 20px;display:flex;justify-content:space-between;align-items:center;gap:10px;">` +
          `<div>` +
            `<div style="font-size:15.5px;font-weight:800;">Substitutos Dispon\u00edveis \u2014 ${escHtml(target.code)}</div>` +
            `<div style="font-size:12px;color:#dbeafe;">${escHtml(target.desc || "Instrumento")} &bull; Tipo: <strong>${escHtml(target.typeLabel)}</strong> &bull; Faixa alvo: <strong>${escHtml(target.faixa || "N\u00e3o informada")}</strong></div>` +
          `</div>` +
          `<button type="button" id="vu-sub-close" style="width:32px;height:32px;border-radius:8px;border:1px solid rgba(255,255,255,.35);background:rgba(255,255,255,.15);color:#fff;font-size:18px;cursor:pointer;">&times;</button>` +
        `</div>` +
        `<div style="padding:15px 18px;overflow-y:auto;display:grid;gap:12px;">` +
          (exactMatches.length
            ? `<div style="font-size:11.5px;font-weight:800;color:#15803d;text-transform:uppercase;">Dispon\u00edveis Em Dia e Livres (${exactMatches.length})</div>` +
              `<div style="display:grid;gap:8px;">${exactMatches.slice(0, 25).map((e) => renderCard(e, true)).join("")}</div>`
            : `<div style="padding:16px;border-radius:10px;background:#fffbeb;border:1px solid #fcd34d;color:#92400e;font-size:12.5px;font-weight:700;">Nenhum substituto livre e Em Dia encontrado cobrindo exatamente a faixa <strong>${escHtml(target.faixa || target.typeLabel)}</strong>.</div>`) +
          (altMatches.length
            ? `<div style="font-size:11.5px;font-weight:800;color:#b45309;text-transform:uppercase;margin-top:4px;">Outros ${escHtml(target.typeLabel)}s livres (faixa diferente: ${altMatches.length})</div>` +
              `<div style="display:grid;gap:8px;">${altMatches.slice(0, 12).map((e) => renderCard(e, false)).join("")}</div>`
            : "") +
        `</div>` +
        `<div style="padding:11px 18px;border-top:1px solid #e2e8f0;background:#f8fafc;display:flex;justify-content:space-between;align-items:center;font-size:11.5px;color:#64748b;">` +
          `<span>Crit\u00e9rio: Em Dia, fora de cautela e fora de laborat\u00f3rio.</span>` +
          `<button type="button" id="vu-sub-ok" style="padding:7px 15px;border-radius:8px;border:1px solid #cbd5e1;background:#fff;color:#334155;font-weight:700;cursor:pointer;">Fechar</button>` +
        `</div>` +
      `</div>`;

    document.body.appendChild(ov);
    ov.querySelector("#vu-sub-close").onclick = () => ov.remove();
    ov.querySelector("#vu-sub-ok").onclick = () => ov.remove();

    ov.querySelectorAll("[data-sub-copy]").forEach((btn) => {
      btn.onclick = async () => {
        const c = snap.uniqueMap.get(btn.getAttribute("data-sub-copy"));
        if (!c) return;
        const msg = `Substituto dispon\u00edvel para ${target.code}: ${c.code} \u2014 ${c.desc} | Faixa: ${c.faixa || "-"} | Local: ${c.local || "Sem local"} | Setor: ${c.setor || "-"} | Validade: ${c.dateInfo.str}`;
        await copyToClipboard(msg);
        showMiniToast(`Dados de ${c.code} copiados para colar no Teams/WhatsApp!`, "#064e3b", "#34d399");
      };
    });

    ov.querySelectorAll("[data-sub-open]").forEach((btn) => {
      btn.onclick = () => {
        const code = btn.getAttribute("data-sub-open");
        ov.remove();
        navigateAndOpenInstrument(code);
      };
    });
  };

  /* ============================================================================
     MODULO 3: HISTORICO / LINHA DO TEMPO (NO DRAWER DO INSTRUMENTO)
     ============================================================================ */
  const getCombinedTimeline = (code) => {
    const up = String(code || "").toUpperCase();
    const stored = (loadTimelineStore()[up] || []).map((e) => ({ ...e, source: "local" }));
    const snap = getFleetSnapshot();
    const extra = snap.extraTimelineEvents.filter((e) => e.code === up).map((e) => ({ ...e, source: "sync" }));

    const merged = [...stored, ...extra];
    const dedup = [];
    const seen = new Set();
    merged.forEach((ev) => {
      const k = `${norm(ev.title)}|${norm(ev.detail)}|${String(ev.ts || "").slice(0, 10)}`;
      if (seen.has(k)) return;
      seen.add(k);
      dedup.push(ev);
    });

    dedup.sort((a, b) => {
      const ta = a.ts ? new Date(a.ts).getTime() : 0;
      const tb = b.ts ? new Date(b.ts).getTime() : 0;
      return (isNaN(tb) ? 0 : tb) - (isNaN(ta) ? 0 : ta);
    });
    return dedup;
  };

  const hookDrawerSaveForTimeline = (drawer, code) => {
    if (drawer.dataset.vuTimelineHooked === code) return;
    drawer.dataset.vuTimelineHooked = code;

    const readFormState = () => {
      const out = { local: "", validade: "", resp: "", status: "" };
      Array.from(drawer.querySelectorAll("input, select")).forEach((el) => {
        if (!isVisible(el) || el.closest("#vu-timeline-card")) return;
        const h = getFieldHint(el);
        if (/(localiz|local|armario)/.test(h)) out.local = String(el.value || "").trim();
        else if (/(calibr|valid|prox)/.test(h)) out.validade = String(el.value || "").trim();
        else if (/(respons|tecnic)/.test(h)) out.resp = String(el.value || "").trim();
        else if (/(status|metrolog)/.test(h)) out.status = String(el.value || "").trim();
      });
      return out;
    };

    const initialState = readFormState();
    const saveBtns = Array.from(drawer.querySelectorAll("button")).filter((b) => {
      if (!isVisible(b) || b.closest("#vu-timeline-card")) return false;
      const t = norm(b.textContent);
      return t === "salvar" || t.startsWith("salvar &");
    });

    saveBtns.forEach((sb) => {
      if (sb.dataset.vuTlClickBound === "1") return;
      sb.dataset.vuTlClickBound = "1";
      sb.addEventListener("mousedown", () => {
        const cur = readFormState();
        const diffs = [];
        if (cur.local && cur.local !== initialState.local) diffs.push(`Local: ${initialState.local || "vazio"} \u2192 ${cur.local}`);
        if (cur.validade && cur.validade !== initialState.validade) diffs.push(`Validade: ${initialState.validade || "vazia"} \u2192 ${cur.validade}`);
        if (cur.resp && cur.resp !== initialState.resp) diffs.push(`Resp.: ${initialState.resp || "vazio"} \u2192 ${cur.resp}`);
        if (cur.status && cur.status !== initialState.status) diffs.push(`Status alterado`);
        if (diffs.length) {
          pushTimelineEvent(code, "edit", "Cadastro Atualizado", diffs.join(" | "));
          Object.assign(initialState, cur);
        }
      }, true);
    });
  };

  const enhanceInstrumentDrawer = () => {
    const info = findOpenEditInstrumentDrawer();
    if (!info) return;
    const { drawer, code } = info;

    const cautelaBtn = Array.from(drawer.querySelectorAll("button")).find((b) => isVisible(b) && norm(b.textContent) === "cautela");
    if (cautelaBtn && cautelaBtn.parentElement) {
      let subBtn = drawer.querySelector("#vu-find-sub-btn");
      if (!subBtn) {
        subBtn = document.createElement("button");
        subBtn.id = "vu-find-sub-btn";
        subBtn.type = "button";
        subBtn.textContent = "Substituto";
        subBtn.title = "Buscar outro instrumento Em Dia e livre que cubra a mesma faixa";
        subBtn.style.cssText = "padding:6px 11px;border-radius:8px;border:1px solid #0284c7;background:#e0f2fe;color:#0369a1;font-size:12px;font-weight:800;cursor:pointer;white-space:nowrap;";
        cautelaBtn.insertAdjacentElement("afterend", subBtn);
      }
      subBtn.onclick = (ev) => { ev.stopPropagation(); openSubstituteModal(code); };
    }

    hookDrawerSaveForTimeline(drawer, code);

    let card = drawer.querySelector("#vu-timeline-card");
    const events = getCombinedTimeline(code);
    const sig = `${code}|${events.length}|${events[0] ? events[0].ts : ""}`;

    if (card && card.dataset.vuSig === sig) return;

    if (!card) {
      card = document.createElement("div");
      card.id = "vu-timeline-card";
      card.style.cssText = "margin:14px 0 10px;padding:11px 12px;border-radius:12px;border:1px solid #cbd5e1;background:#f8fafc;display:grid;gap:9px;font-family:system-ui,-apple-system,Segoe UI,sans-serif;color:#0f172a;";

      const moveBtn = Array.from(drawer.querySelectorAll("button")).find((b) => isVisible(b) && norm(b.textContent).includes("mover p/ perdidos"));
      const anchorParent = moveBtn && moveBtn.parentElement;
      if (anchorParent && anchorParent.parentElement) anchorParent.parentElement.insertBefore(card, anchorParent);
      else drawer.appendChild(card);
    }

    card.dataset.vuSig = sig;
    const countCautela = events.filter((e) => e.kind === "cautela").length;
    const countReparo = events.filter((e) => e.kind === "reparo").length;
    const countLab = events.filter((e) => e.kind === "lab").length;

    const kindMeta = {
      cautela: { color: "#2563eb", bg: "#dbeafe", lbl: "Cautela" },
      reparo:  { color: "#dc2626", bg: "#fee2e2", lbl: "Reparo" },
      lab:     { color: "#d97706", bg: "#fef3c7", lbl: "Lab / Cal." },
      edit:    { color: "#475569", bg: "#e2e8f0", lbl: "Registro" }
    };

    card.innerHTML =
      `<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">` +
        `<div style="font-size:12px;font-weight:800;color:#002466;text-transform:uppercase;letter-spacing:.03em;">Hist\u00f3rico &amp; Linha do Tempo (${events.length})</div>` +
        `<button type="button" id="vu-tl-copy" style="padding:3px 8px;border-radius:6px;border:1px solid #cbd5e1;background:#fff;color:#334155;font-size:11px;font-weight:700;cursor:pointer;">Copiar Hist\u00f3rico</button>` +
      `</div>` +
      `<div style="display:flex;gap:6px;flex-wrap:wrap;font-size:11px;font-weight:800;">` +
        `<span style="padding:3px 8px;border-radius:999px;background:#dbeafe;color:#1d4ed8;">Cautelas: ${countCautela}</span>` +
        `<span style="padding:3px 8px;border-radius:999px;background:${countReparo >= 2 ? "#dc2626" : "#fee2e2"};color:${countReparo >= 2 ? "#ffffff" : "#b91c1c"};">Reparos: ${countReparo}${countReparo >= 2 ? " \u2022 Recorrente!" : ""}</span>` +
        `<span style="padding:3px 8px;border-radius:999px;background:#fef3c7;color:#92400e;">Lab: ${countLab}</span>` +
      `</div>` +
      `<div style="display:flex;gap:5px;flex-wrap:wrap;">` +
        `<select id="vu-tl-kind" style="padding:5px 7px;border-radius:7px;border:1px solid #cbd5e1;background:#fff;font-size:11.5px;font-weight:700;color:#0f172a;">` +
          `<option value="reparo">Reparo / Defeito</option>` +
          `<option value="lab">Envio / Retorno Lab</option>` +
          `<option value="cautela">Cautela / Posse</option>` +
          `<option value="edit">Observa\u00e7\u00e3o</option>` +
        `</select>` +
        `<input id="vu-tl-note" type="text" placeholder="Registrar ocorr\u00eancia..." style="flex:1;min-width:130px;padding:5px 8px;border-radius:7px;border:1px solid #cbd5e1;background:#fff;font-size:11.5px;color:#0f172a;">` +
        `<button type="button" id="vu-tl-add" style="padding:5px 10px;border-radius:7px;border:none;background:#004899;color:#fff;font-size:11.5px;font-weight:800;cursor:pointer;">+ Salvar</button>` +
      `</div>` +
      `<div style="max-height:175px;overflow-y:auto;display:grid;gap:6px;padding-right:2px;">` +
        (events.length
          ? events.slice(0, 25).map((e) => {
              const km = kindMeta[e.kind] || kindMeta.edit;
              return (
                `<div style="padding:6px 8px;border-radius:8px;background:#ffffff;border:1px solid #e2e8f0;border-left:3px solid ${km.color};font-size:11.5px;">` +
                  `<div style="display:flex;justify-content:space-between;gap:6px;align-items:center;">` +
                    `<strong style="color:#0f172a;">${escHtml(e.title)}</strong>` +
                    `<span style="font-size:10px;color:#64748b;white-space:nowrap;">${escHtml(formatTimelineDate(e.ts))}</span>` +
                  `</div>` +
                  (e.detail ? `<div style="color:#475569;margin-top:2px;">${escHtml(e.detail)}</div>` : "") +
                `</div>`
              );
            }).join("")
          : `<div style="font-size:11.5px;color:#64748b;padding:4px 2px;">Nenhuma movimenta\u00e7\u00e3o registrada ainda para ${escHtml(code)}. Novas cautelas, devolu\u00e7\u00f5es, reparos e altera\u00e7\u00f5es aparecer\u00e3o aqui automaticamente.</div>`) +
      `</div>`;

    card.querySelector("#vu-tl-add").onclick = () => {
      const k = card.querySelector("#vu-tl-kind").value;
      const txt = String(card.querySelector("#vu-tl-note").value || "").trim();
      if (!txt) return;
      const titles = { reparo: "Ocorr\u00eancia de Reparo / Defeito", lab: "Movimenta\u00e7\u00e3o de Laborat\u00f3rio", cautela: "Registro de Cautela", edit: "Observa\u00e7\u00e3o T\u00e9cnica" };
      pushTimelineEvent(code, k, titles[k] || "Registro", txt);
      card.dataset.vuSig = "";
      enhanceInstrumentDrawer();
    };

    card.querySelector("#vu-tl-copy").onclick = async () => {
      const lines = [
        `HIST\u00d3RICO DO INSTRUMENTO: ${code}`,
        `Resumo: ${countCautela} cautela(s) | ${countReparo} reparo(s) | ${countLab} envio(s) lab`,
        "---",
        ...events.map((e) => `[${formatTimelineDate(e.ts)}] ${e.title}${e.detail ? " - " + e.detail : ""}`)
      ];
      await copyToClipboard(lines.join("\n"));
      showMiniToast(`Hist\u00f3rico de ${code} copiado!`, "#002466", "#60a5fa");
    };
  };

  /* ============================================================================
     MODULO 4: PAINEL DE SANEAMENTO DO CADASTRO (DIAGNOSTICO CORRIGIDO v1.1)
     ============================================================================ */
  const buildSanitationReport = () => {
    const snap = getFleetSnapshot();
    const duplicates = [];
    const noLocal = [];
    const noRange = [];
    const badDate = [];
    const badSector = [];

    snap.dupGroups.forEach((arr, code) => {
      if (arr.length > 1) {
        duplicates.push({
          code,
          count: arr.length,
          desc: arr[0].desc,
          detail: arr.map((x) => `${x.local || "Sem local"} (${x.dateInfo.str || "s/ data"})`).join(" | ")
        });
      }
    });

    const officialNormSet = getOfficialSectorSet();

    snap.uniqueList.forEach((it) => {
      const locN = norm(it.local);
      if (!locN || locN === "-" || locN === "\u2014" || locN === "sem local" || locN === "n/a") {
        noLocal.push(it);
      }
      if (!it.hasFaixa) {
        noRange.push(it);
      }
      if (!it.dateInfo.valid) {
        badDate.push(it);
      }
      const secN = norm(it.setor);
      const secNoParen = norm(String(it.setor || "").replace(/^\((.*)\)$/, "$1"));
      if (!secN || (!officialNormSet.has(secN) && !officialNormSet.has(secNoParen))) {
        const sug = suggestOfficialSector(it.setor);
        badSector.push({ ...it, suggestedSector: sug });
      }
    });

    const totalIssues = duplicates.length + noLocal.length + noRange.length + badDate.length + badSector.length;
    return { totalFleet: snap.uniqueList.length, totalIssues, duplicates, noLocal, noRange, badDate, badSector };
  };

  const executeBatchFieldFix = async (tasks, fieldType) => {
    const modal = document.getElementById("vu-san-modal");
    if (modal) modal.remove();

    let prog = document.getElementById("vu-san-progress");
    if (prog) prog.remove();
    prog = document.createElement("div");
    prog.id = "vu-san-progress";
    prog.style.cssText = "position:fixed;top:16px;left:50%;transform:translateX(-50%);z-index:2147483150;width:min(470px,93vw);background:#0b1f44;color:#ffffff;border:1px solid #38bdf8;border-radius:14px;padding:15px 18px;box-shadow:0 22px 55px rgba(0,0,0,.48);font-family:system-ui,-apple-system,sans-serif;";
    document.body.appendChild(prog);

    const ok = [], fail = [];
    const draw = (idx, code, msg) => {
      const pct = Math.round((idx / tasks.length) * 100);
      prog.innerHTML =
        `<div style="display:flex;justify-content:space-between;font-size:13px;font-weight:800;">` +
          `<span>Saneamento em Lote (${idx}/${tasks.length})</span><span style="color:#7dd3fc;">${pct}%</span>` +
        `</div>` +
        `<div style="font-size:12px;color:#cbd5e1;margin:6px 0 8px;">${msg}${code ? " \u2014 <strong>" + escHtml(code) + "</strong>" : ""}</div>` +
        `<div style="height:7px;background:rgba(255,255,255,.16);border-radius:999px;overflow:hidden;"><div style="height:100%;width:${pct}%;background:#38bdf8;transition:width .2s;"></div></div>`;
    };

    const closeAnyDrawer = () => {
      const info = findOpenEditInstrumentDrawer();
      if (!info) return;
      const xBtn = Array.from(info.drawer.querySelectorAll("button")).find((b) => {
        if (!isVisible(b)) return false;
        const r = String(b.textContent || "").trim();
        return r === "\u00d7" || r === "x" || r === "X" || norm(r) === "fechar";
      });
      if (xBtn) xBtn.click();
    };

    for (let i = 0; i < tasks.length; i++) {
      const task = tasks[i];
      draw(i, task.code, `Atualizando ${fieldType}`);

      closeAnyDrawer();
      await sleep(160);
      await navigateAndOpenInstrument(task.code);

      let info = null;
      for (let w = 0; w < 22; w++) {
        await sleep(110);
        const cur = findOpenEditInstrumentDrawer();
        if (cur && cur.code === task.code) { info = cur; break; }
      }

      if (!info) { fail.push(`${task.code} (n\u00e3o abriu)`); continue; }

      const controls = Array.from(info.drawer.querySelectorAll("input, select, textarea")).filter((el) => {
        if (!isVisible(el) || el.disabled || el.readOnly || el.closest("#vu-timeline-card")) return false;
        const tp = String(el.type || "").toLowerCase();
        return !["hidden", "checkbox", "radio", "file", "submit", "button"].includes(tp);
      });

      let filled = false;
      if (fieldType === "local") {
        const tgt = controls.find((el) => /(localiz|local|armario)/.test(getFieldHint(el)));
        if (tgt) filled = setControlValue(tgt, task.value);
      } else if (fieldType === "setor") {
        const tgt = controls.find((el) => /(setor|sector|area)/.test(getFieldHint(el)) && !/(local|armario)/.test(getFieldHint(el)));
        if (tgt) filled = setControlValue(tgt, task.value);
      } else if (fieldType === "data") {
        const tgt = controls.find((el) => /(calibr|valid|prox)/.test(getFieldHint(el)) && !/(ultima|status)/.test(getFieldHint(el)));
        if (tgt) filled = setControlValue(tgt, task.value);
      } else if (fieldType === "faixa") {
        const parts = String(task.value || "").split(/[~a\-]/).map((x) => x.trim()).filter(Boolean);
        const minEl = controls.find((el) => /(faixa\s*min|minima|\bmin\b|inicial)/.test(getFieldHint(el)));
        const maxEl = controls.find((el) => /(faixa\s*max|maxima|\bmax\b|final)/.test(getFieldHint(el)));
        if (minEl && maxEl && parts.length >= 2) {
          filled = setControlValue(minEl, parts[0]) && setControlValue(maxEl, parts[1]);
        } else {
          const single = controls.find((el) => /(faixa|capac|range|medicao|escala)/.test(getFieldHint(el)));
          if (single) filled = setControlValue(single, task.value);
        }
      }

      if (!filled) {
        fail.push(`${task.code} (campo n\u00e3o encontrado)`);
        closeAnyDrawer();
        continue;
      }

      await sleep(140);
      const saveBtn = Array.from(info.drawer.querySelectorAll("button")).find((b) => isVisible(b) && !b.disabled && norm(b.textContent) === "salvar");
      if (!saveBtn) {
        fail.push(`${task.code} (bot\u00e3o Salvar ausente)`);
        closeAnyDrawer();
        continue;
      }

      saveBtn.click();
      await waitForPendingWrites(2000);
      await sleep(450);
      closeAnyDrawer();

      pushTimelineEvent(task.code, "edit", "Saneamento em Lote", `${fieldType.toUpperCase()} definido para: ${task.value}`);
      ok.push(task.code);
      draw(i + 1, task.code, "Salvo no banco");
    }

    const invSearch = Array.from(document.querySelectorAll("input")).find((el) => {
      if (!isVisible(el) || el.closest("[id^='vu-']")) return false;
      const sig = norm([el.placeholder, el.id, el.name].filter(Boolean).join(" "));
      return /buscar|pesquis|codigo|instrumento/.test(sig) && !String((el.parentElement && el.parentElement.textContent) || "").includes("Ctrl K");
    });
    if (invSearch) setControlValue(invSearch, "");

    prog.innerHTML =
      `<div style="display:flex;justify-content:space-between;align-items:center;gap:10px;">` +
        `<div style="font-size:13.5px;font-weight:800;color:${fail.length ? "#fde047" : "#86efac"};">Saneamento conclu\u00eddo: ${ok.length} de ${tasks.length} atualizado(s)</div>` +
        `<button type="button" id="vu-san-prog-close" style="padding:4px 10px;border-radius:6px;border:1px solid rgba(255,255,255,.35);background:transparent;color:#fff;font-weight:700;font-size:11.5px;cursor:pointer;">Fechar</button>` +
      `</div>` +
      (fail.length ? `<div style="margin-top:6px;font-size:11.5px;color:#fecaca;">N\u00e3o atualizados: ${escHtml(fail.join(", "))}</div>` : `<div style="margin-top:6px;font-size:11.5px;color:#cbd5e1;">Todos os cadastros corrigidos foram gravados no banco de dados.</div>`);
    prog.querySelector("#vu-san-prog-close").onclick = () => prog.remove();
    setTimeout(() => { if (prog && prog.isConnected && !fail.length) prog.remove(); }, 6500);
  };

  const openSanitationModal = () => {
    const old = document.getElementById("vu-san-modal");
    if (old) old.remove();

    const rep = buildSanitationReport();
    const tabs = [
      { id: "duplicates", label: `Duplicados (${rep.duplicates.length})`,         count: rep.duplicates.length, color: "#dc2626" },
      { id: "noLocal",    label: `Sem Local (${rep.noLocal.length})`,             count: rep.noLocal.length,    color: "#d97706" },
      { id: "noRange",    label: `Sem Faixa (${rep.noRange.length})`,             count: rep.noRange.length,    color: "#0284c7" },
      { id: "badDate",    label: `Datas Inv\u00e1lidas (${rep.badDate.length})`,  count: rep.badDate.length,    color: "#9333ea" },
      { id: "badSector",  label: `Setores (${rep.badSector.length})`,             count: rep.badSector.length,  color: "#059669" }
    ];

    let activeTab = (tabs.find((t) => t.count > 0) || tabs[0]).id;

    const ov = document.createElement("div");
    ov.id = "vu-san-modal";
    ov.style.cssText = "position:fixed;inset:0;z-index:2147482820;background:rgba(15,23,42,.68);display:flex;align-items:center;justify-content:center;padding:12px;font-family:system-ui,-apple-system,sans-serif;";
    ov.innerHTML =
      `<div style="width:min(980px,97vw);max-height:92vh;background:#ffffff;color:#0f172a;border-radius:16px;overflow:hidden;box-shadow:0 28px 70px rgba(0,0,0,.48);display:flex;flex-direction:column;">` +
        `<div style="background:linear-gradient(90deg,#1e1b4b,#4338ca);color:#ffffff;padding:14px 20px;display:flex;justify-content:space-between;align-items:center;gap:12px;">` +
          `<div>` +
            `<div style="font-size:16px;font-weight:800;">Painel de Saneamento do Cadastro (v1.1)</div>` +
            `<div style="font-size:12px;color:#c7d2fe;">Frota analisada: <strong>${rep.totalFleet}</strong> instrumento(s) &bull; <strong>${rep.totalIssues}</strong> pend\u00eancia(s) real(is)</div>` +
          `</div>` +
          `<div style="display:flex;gap:8px;align-items:center;">` +
            `<button type="button" id="vu-san-copy-rep" style="padding:6px 11px;border-radius:8px;border:1px solid rgba(255,255,255,.35);background:rgba(255,255,255,.14);color:#fff;font-size:11.5px;font-weight:700;cursor:pointer;">Copiar Diagn\u00f3stico</button>` +
            `<button type="button" id="vu-san-close" style="width:32px;height:32px;border-radius:8px;border:1px solid rgba(255,255,255,.35);background:rgba(255,255,255,.14);color:#fff;font-size:18px;cursor:pointer;">&times;</button>` +
          `</div>` +
        `</div>` +
        `<div id="vu-san-tabs" style="display:flex;gap:6px;padding:10px 18px;background:#f1f5f9;border-bottom:1px solid #cbd5e1;flex-wrap:wrap;"></div>` +
        `<div id="vu-san-batch" style="padding:10px 18px;background:#eef2ff;border-bottom:1px solid #c7d2fe;display:flex;align-items:center;gap:8px;flex-wrap:wrap;"></div>` +
        `<div id="vu-san-body" style="padding:14px 18px;overflow-y:auto;flex:1;"></div>` +
      `</div>`;

    document.body.appendChild(ov);
    ov.querySelector("#vu-san-close").onclick = () => ov.remove();

    ov.querySelector("#vu-san-copy-rep").onclick = async () => {
      const txt = [
        `DIAGN\u00d3STICO DE SANEAMENTO \u2014 VOITH METROLOGIA (${rep.totalFleet} instrumentos)`,
        `- C\u00f3digos duplicados: ${rep.duplicates.length}${rep.duplicates.length ? " (" + rep.duplicates.map((d) => d.code).join(", ") + ")" : ""}`,
        `- Sem Local: ${rep.noLocal.length}`,
        `- Sem Faixa de medi\u00e7\u00e3o: ${rep.noRange.length}`,
        `- Datas fora do padr\u00e3o/vazias: ${rep.badDate.length}`,
        `- Setores fora do padr\u00e3o oficial: ${rep.badSector.length}`
      ].join("\n");
      await copyToClipboard(txt);
      showMiniToast("Resumo do diagn\u00f3stico copiado!", "#312e81", "#818cf8");
    };

    const tabsHost = ov.querySelector("#vu-san-tabs");
    const batchHost = ov.querySelector("#vu-san-batch");
    const bodyHost = ov.querySelector("#vu-san-body");

    const renderTab = () => {
      tabsHost.innerHTML = tabs.map((t) => {
        const act = activeTab === t.id;
        return `<button type="button" data-san-tab="${t.id}" style="padding:7px 12px;border-radius:9px;font-size:12px;font-weight:800;cursor:pointer;border:1px solid ${act ? t.color : "#cbd5e1"};background:${act ? t.color : "#ffffff"};color:${act ? "#ffffff" : "#334155"};">${t.label}</button>`;
      }).join("");

      tabsHost.querySelectorAll("[data-san-tab]").forEach((b) => {
        b.onclick = () => { activeTab = b.getAttribute("data-san-tab"); renderTab(); };
      });

      const list = rep[activeTab] || [];

      if (activeTab === "duplicates") {
        batchHost.innerHTML = `<span style="font-size:12px;font-weight:700;color:#991b1b;">Clique em <strong>Abrir</strong> para conferir o item duplicado no Invent\u00e1rio e excluir a c\u00f3pia sobrando.</span>`;
      } else if (activeTab === "noLocal") {
        batchHost.innerHTML =
          `<span style="font-size:12px;font-weight:800;color:#312e81;">Corrigir em lote:</span>` +
          `<input id="vu-san-val" type="text" placeholder="Ex: Armario T1, Tridimensional, Pintura..." style="padding:6px 9px;border-radius:8px;border:1px solid #a5b4fc;font-size:12px;min-width:230px;background:#fff;">` +
          `<button type="button" id="vu-san-apply" style="padding:7px 13px;border-radius:8px;border:none;background:#4338ca;color:#fff;font-size:12px;font-weight:800;cursor:pointer;">Aplicar Local nos Selecionados</button>`;
      } else if (activeTab === "noRange") {
        batchHost.innerHTML =
          `<span style="font-size:12px;font-weight:800;color:#312e81;">Aplicar faixa em lote:</span>` +
          `<input id="vu-san-val" type="text" placeholder="Ex: 0 ~ 150 ou 200 ~ 500" style="padding:6px 9px;border-radius:8px;border:1px solid #a5b4fc;font-size:12px;min-width:210px;background:#fff;">` +
          `<button type="button" id="vu-san-apply" style="padding:7px 13px;border-radius:8px;border:none;background:#0284c7;color:#fff;font-size:12px;font-weight:800;cursor:pointer;">Aplicar Faixa nos Selecionados</button>`;
      } else if (activeTab === "badDate") {
        batchHost.innerHTML =
          `<span style="font-size:12px;font-weight:800;color:#312e81;">Aplicar validade em lote:</span>` +
          `<input id="vu-san-val" type="text" placeholder="DD/MM/AAAA" style="padding:6px 9px;border-radius:8px;border:1px solid #a5b4fc;font-size:12px;width:130px;background:#fff;">` +
          `<button type="button" id="vu-san-apply" style="padding:7px 13px;border-radius:8px;border:none;background:#7e22ce;color:#fff;font-size:12px;font-weight:800;cursor:pointer;">Aplicar Data nos Selecionados</button>`;
      } else if (activeTab === "badSector") {
        batchHost.innerHTML =
          `<span style="font-size:12px;font-weight:800;color:#065f46;">Padronizar setor:</span>` +
          `<select id="vu-san-val" style="padding:6px 9px;border-radius:8px;border:1px solid #a5b4fc;font-size:12px;background:#fff;">` +
            `<option value="__SUG__">Usar sugest\u00e3o autom\u00e1tica de cada linha</option>` +
            OFFICIAL_SECTORS.map((s) => `<option value="${escHtml(s)}">${escHtml(s)}</option>`).join("") +
          `</select>` +
          `<button type="button" id="vu-san-apply" style="padding:7px 13px;border-radius:8px;border:none;background:#059669;color:#fff;font-size:12px;font-weight:800;cursor:pointer;">Padronizar Selecionados</button>`;
      }

      if (!list.length) {
        bodyHost.innerHTML = `<div style="padding:26px;text-align:center;color:#15803d;font-size:13.5px;font-weight:800;background:#f0fdf4;border:1px solid #bbf7d0;border-radius:12px;">\u2713 Nenhuma pend\u00eancia nesta categoria! Cadastro limpo.</div>`;
        return;
      }

      const showChk = activeTab !== "duplicates";
      bodyHost.innerHTML =
        `<div style="overflow-x:auto;border:1px solid #cbd5e1;border-radius:10px;">` +
          `<table style="width:100%;border-collapse:collapse;font-size:12px;min-width:680px;">` +
            `<thead><tr style="background:#f8fafc;color:#334155;text-align:left;border-bottom:1px solid #cbd5e1;">` +
              (showChk ? `<th style="padding:8px;width:30px;"><input type="checkbox" id="vu-san-chk-all"></th>` : "") +
              `<th style="padding:8px;width:110px;">C\u00f3digo</th>` +
              `<th style="padding:8px;">Instrumento</th>` +
              `<th style="padding:8px;">Situa\u00e7\u00e3o Atual</th>` +
              (activeTab === "badSector" ? `<th style="padding:8px;">Sugest\u00e3o Oficial</th>` : "") +
              `<th style="padding:8px;width:78px;">A\u00e7\u00e3o</th>` +
            `</tr></thead>` +
            `<tbody>` +
              list.slice(0, 150).map((it) => {
                let curInfo = "";
                if (activeTab === "duplicates") curInfo = `${it.count}x no cadastro \u2014 ${it.detail}`;
                else if (activeTab === "noLocal") curInfo = `Local: ${it.local || "Vazio"} | Setor: ${it.setor || "-"}`;
                else if (activeTab === "noRange") curInfo = `Faixa: ${it.faixa || "N\u00e3o cadastrada"} | Local: ${it.local || "-"}`;
                else if (activeTab === "badDate") curInfo = `Data atual: ${it.validadeRaw || "Vazia"}`;
                else if (activeTab === "badSector") curInfo = `Setor atual: ${it.setor || "Vazio"}`;

                return (
                  `<tr style="border-top:1px solid #e2e8f0;">` +
                    (showChk ? `<td style="padding:7px 8px;"><input type="checkbox" class="vu-san-chk" data-code="${escHtml(it.code)}" data-sug="${escHtml(it.suggestedSector || "")}"></td>` : "") +
                    `<td style="padding:7px 8px;font-weight:800;color:#003399;">${escHtml(it.code)}</td>` +
                    `<td style="padding:7px 8px;font-weight:600;color:#0f172a;">${escHtml(it.desc || "-")}</td>` +
                    `<td style="padding:7px 8px;color:#64748b;">${escHtml(curInfo)}</td>` +
                    (activeTab === "badSector" ? `<td style="padding:7px 8px;font-weight:700;color:#047857;">${escHtml(it.suggestedSector || "Escolher acima")}</td>` : "") +
                    `<td style="padding:7px 8px;"><button type="button" data-san-open="${escHtml(it.code)}" style="padding:4px 9px;border-radius:6px;border:1px solid #cbd5e1;background:#fff;color:#004899;font-size:11px;font-weight:800;cursor:pointer;">Abrir</button></td>` +
                  `</tr>`
                );
              }).join("") +
            `</tbody>` +
          `</table>` +
        `</div>` +
        (list.length > 150 ? `<div style="margin-top:6px;font-size:11px;color:#64748b;">Exibindo os primeiros 150 de ${list.length} registros.</div>` : "");

      const chkAll = bodyHost.querySelector("#vu-san-chk-all");
      if (chkAll) {
        chkAll.onchange = () => {
          bodyHost.querySelectorAll(".vu-san-chk").forEach((c) => { c.checked = chkAll.checked; });
        };
      }

      bodyHost.querySelectorAll("[data-san-open]").forEach((btn) => {
        btn.onclick = () => {
          const code = btn.getAttribute("data-san-open");
          ov.remove();
          navigateAndOpenInstrument(code);
        };
      });

      const applyBtn = batchHost.querySelector("#vu-san-apply");
      if (applyBtn) {
        applyBtn.onclick = () => {
          const checked = Array.from(bodyHost.querySelectorAll(".vu-san-chk:checked"));
          if (!checked.length) { showMiniToast("Marque pelo menos um instrumento na lista.", "#991b1b", "#fca5a5"); return; }
          const rawVal = String((batchHost.querySelector("#vu-san-val") && batchHost.querySelector("#vu-san-val").value) || "").trim();

          const tasks = [];
          if (activeTab === "badSector") {
            checked.forEach((c) => {
              const val = rawVal === "__SUG__" ? c.getAttribute("data-sug") : rawVal;
              if (val) tasks.push({ code: c.getAttribute("data-code"), value: val });
            });
            if (!tasks.length) { showMiniToast("Selecione um setor oficial acima para os itens sem sugest\u00e3o.", "#991b1b", "#fca5a5"); return; }
            executeBatchFieldFix(tasks, "setor");
          } else {
            if (!rawVal) { showMiniToast("Preencha o valor que deseja aplicar em lote.", "#991b1b", "#fca5a5"); return; }
            if (activeTab === "badDate" && !parseDateInfo(rawVal).valid) { showMiniToast("Digite a data no formato DD/MM/AAAA.", "#991b1b", "#fca5a5"); return; }
            checked.forEach((c) => tasks.push({ code: c.getAttribute("data-code"), value: rawVal }));
            const mapType = { noLocal: "local", noRange: "faixa", badDate: "data" };
            executeBatchFieldFix(tasks, mapType[activeTab]);
          }
        };
      }
    };

    renderTab();
  };

  const injectSanitationButton = () => {
    const existing = document.getElementById("vu-saneamento-btn");
    const anchorBtn = Array.from(document.querySelectorAll("button")).find((b) => {
      if (!isVisible(b) || b.closest("[id^='vu-']")) return false;
      const t = norm(b.textContent);
      return t === "pdf iso" || t === "preencher locais" || t === "ronda recolhimento";
    });

    if (!anchorBtn || !anchorBtn.parentElement) {
      if (existing) existing.remove();
      return;
    }

    const rep = buildSanitationReport();
    let btn = existing;
    if (!btn || !anchorBtn.parentElement.contains(btn)) {
      if (btn) btn.remove();
      btn = document.createElement("button");
      btn.id = "vu-saneamento-btn";
      btn.type = "button";
      btn.title = "Diagnosticar e corrigir pend\u00eancias do cadastro (Duplicados, Sem Local, Sem Faixa, Datas, Setores)";
      anchorBtn.parentElement.appendChild(btn);
    }
    btn.onclick = openSanitationModal;

    const sig = `${rep.totalIssues}`;
    if (btn.dataset.vuSig === sig) return;
    btn.dataset.vuSig = sig;

    const hasIss = rep.totalIssues > 0;
    btn.style.cssText =
      `display:inline-flex;align-items:center;gap:6px;padding:6px 11px;border-radius:10px;font-size:12px;font-weight:800;cursor:pointer;white-space:nowrap;` +
      `border:1px solid ${hasIss ? "#6366f1" : "#10b981"};background:${hasIss ? "#eef2ff" : "#ecfdf5"};color:${hasIss ? "#3730a3" : "#047857"};`;
    btn.innerHTML =
      `<span>Saneamento</span>` +
      (hasIss ? `<span style="padding:1px 6px;border-radius:999px;background:#4f46e5;color:#ffffff;font-size:10.5px;">${rep.totalIssues}</span>` : `<span style="font-size:11px;">\u2713</span>`);
  };

  /* -------------------- ORQUESTRADOR GERAL -------------------- */
  let uiTimer = null;
  const scheduleUI = (delay = 120) => {
    if (uiTimer) return;
    uiTimer = setTimeout(() => {
      uiTimer = null;
      injectSanitationButton();
      enhanceInstrumentDrawer();
      renderBulkReturnUI();
    }, delay);
  };

  const init = () => {
    scheduleUI(160);
    document.addEventListener("click", (ev) => {
      if (ev.target && ev.target.closest && ev.target.closest("#vu-bulk-return-bar, #vu-timeline-card, #vu-sub-modal, #vu-san-modal, #vu-ret-modal")) return;
      scheduleUI(130);
    }, true);
    document.addEventListener("input", () => scheduleUI(160), true);
    window.addEventListener("hashchange", () => scheduleUI(150));

    const obs = new (window.__VoithSharedObserver || MutationObserver)((muts) => {
      for (let i = 0; i < muts.length; i++) {
        const tgt = muts[i].target;
        if (!tgt) continue;
        if (tgt.id && tgt.id.startsWith("vu-")) continue;
        if (tgt.closest && tgt.closest("[id^='vu-']")) continue;
        scheduleUI(160);
        break;
      }
    });
    obs.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["class", "hidden"] });
  };

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();

  window.VoithUpgrade = Object.assign({}, window.VoithUpgrade || {}, {
    openSanitationModal,
    openSubstituteModal,
    pushTimelineEvent
  });
})();
/* VOITH_PRO_OPS_SUITE_V1_END */

/* VOITH_ADMIN_UI_V2_START */
(() => {
  "use strict";

  const norm = (s) => String(s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();

  const REMOVE_TAB_IDS = [
    "admTabBatchDraft",
    "admTabDueWindow",
    "admTabHolderPend",
    "admTabSlaInline",
    "admTabSplit"
  ];

  const ICONS = {
    users: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg>`,
    rbac: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect width="18" height="11" x="3" y="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>`,
    places: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0Z"/><circle cx="12" cy="10" r="3"/></svg>`,
    sla: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M22 12h-4l-3 9L9 3l-3 9H2"/></svg>`,
    audit: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10"/><path d="m9 12 2 2 4-4"/></svg>`,
    ota: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4.9 19.1C1 15.2 1 8.8 4.9 4.9"/><path d="M7.8 16.2c-2.3-2.3-2.3-6.1 0-8.5"/><circle cx="12" cy="12" r="2"/><path d="M16.2 7.8c2.3 2.3 2.3 6.1 0 8.5"/><path d="M19.1 4.9C23 8.8 23 15.1 19.1 19"/></svg>`,
    dot: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="4"/></svg>`
  };

  const TAB_META = [
    { key: "users",  group: "access", order: 1, match: /usuarios?\s*&\s*logins/i,     label: "Usu\u00e1rios & Logins",       desc: "Cria\u00e7\u00e3o de contas, redefini\u00e7\u00e3o de senhas e gest\u00e3o de perfis ativos.", icon: ICONS.users },
    { key: "rbac",   group: "access", order: 2, match: /tipos de login|hierarquia/i,   label: "Perfis & Permiss\u00f5es",     desc: "Configure matr\u00edcula, setor e permiss\u00f5es detalhadas de cada colaborador.", icon: ICONS.rbac },
    { key: "places", group: "ops",    order: 3, match: /locais\s*&\s*setores/i,       label: "Locais & Setores",             desc: "Lista oficial de arm\u00e1rios, bancadas e setores usados no autocompletar.", icon: ICONS.places },
    { key: "sla",    group: "ops",    order: 4, match: /risco\s*&\s*sla/i,            label: "Risco & SLA Lab",              desc: "Monitoramento de prazos externos, criticidade e indicadores de calibra\u00e7\u00e3o.", icon: ICONS.sla },
    { key: "audit",  group: "ops",    order: 5, match: /auditoria/i,                  label: "Auditoria & Logs",             desc: "Trilha de altera\u00e7\u00f5es administrativas e exporta\u00e7\u00e3o para conformidade ISO.", icon: ICONS.audit },
    { key: "ota",    group: "ops",    order: 6, match: /ota|telemetria/i,             label: "OTA & Telemetria",             desc: "Vers\u00e3o instalada, diagn\u00f3stico do app e atualiza\u00e7\u00f5es remotas.", icon: ICONS.ota }
  ];

  const ensureAdminV2Styles = () => {
    if (document.getElementById("vu-admin-v2-css")) return;
    const st = document.createElement("style");
    st.id = "vu-admin-v2-css";
    st.textContent = `
      .vu-adm-card-host {
        max-width: 1060px !important;
        width: 94vw !important;
        height: min(720px, 88vh) !important;
        max-height: 90vh !important;
        padding: 0 !important;
        border-radius: 18px !important;
        overflow: hidden !important;
        border: 1px solid rgba(148, 163, 184, 0.28) !important;
        box-shadow: 0 32px 80px -12px rgba(2, 6, 23, 0.55) !important;
        background: #ffffff !important;
      }

      #vu-adm-inner.vu-adm-v2 {
        display: flex !important;
        flex-direction: row !important;
        width: 100% !important;
        height: 100% !important;
        max-height: 90vh !important;
        background: #f8fafc !important;
        font-family: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif !important;
      }

      /* SIDEBAR EXECUTIVA VOITH */
      #vu-adm-inner.vu-adm-v2 #vu-admin-sidebar {
        width: 248px !important;
        flex: 0 0 248px !important;
        background: linear-gradient(180deg, #071630 0%, #0b2147 65%, #081834 100%) !important;
        border-right: 1px solid rgba(148, 163, 184, 0.16) !important;
        padding: 0 !important;
        display: flex !important;
        flex-direction: column !important;
        justify-content: space-between !important;
        overflow-y: auto !important;
        color: #e2e8f0 !important;
      }

      .vu-adm-v2-brand {
        padding: 18px 18px 14px;
        border-bottom: 1px solid rgba(148, 163, 184, 0.14);
        display: flex;
        align-items: center;
        gap: 11px;
      }

      .vu-adm-v2-logo {
        background: #ffffff;
        color: #003399;
        font-weight: 900;
        font-size: 11px;
        letter-spacing: 0.09em;
        padding: 5px 8px;
        border-radius: 7px;
        box-shadow: 0 2px 8px rgba(0, 0, 0, 0.25);
        flex-shrink: 0;
      }

      .vu-adm-v2-nav {
        padding: 14px 10px;
        display: flex;
        flex-direction: column;
        gap: 3px;
        flex: 1 1 auto;
      }

      .vu-adm-v2-sec-lbl {
        font-size: 10px;
        font-weight: 800;
        letter-spacing: 0.08em;
        text-transform: uppercase;
        color: #64748b;
        padding: 10px 10px 4px;
      }
      .vu-adm-v2-sec-lbl:first-child {
        padding-top: 2px;
      }

      #vu-adm-inner.vu-adm-v2 #vu-admin-sidebar .vu-side-item {
        display: flex !important;
        align-items: center !important;
        justify-content: flex-start !important;
        gap: 10px !important;
        width: 100% !important;
        text-align: left !important;
        padding: 9px 11px !important;
        border-radius: 9px !important;
        border: 1px solid transparent !important;
        background: transparent !important;
        color: #cbd5e1 !important;
        font-size: 13px !important;
        font-weight: 600 !important;
        line-height: 1.25 !important;
        cursor: pointer !important;
        transition: background 0.14s ease, color 0.14s ease, border-color 0.14s ease !important;
        box-shadow: none !important;
        margin: 0 !important;
      }

      #vu-adm-inner.vu-adm-v2 #vu-admin-sidebar .vu-side-item svg {
        opacity: 0.72;
        flex-shrink: 0;
        color: #94a3b8;
        transition: color 0.14s ease, opacity 0.14s ease;
      }

      #vu-adm-inner.vu-adm-v2 #vu-admin-sidebar .vu-side-item:hover {
        background: rgba(255, 255, 255, 0.07) !important;
        color: #ffffff !important;
      }

      #vu-adm-inner.vu-adm-v2 #vu-admin-sidebar .vu-side-item:hover svg {
        color: #7dd3fc;
        opacity: 1;
      }

      #vu-adm-inner.vu-adm-v2 #vu-admin-sidebar .vu-side-item.vu-active {
        background: rgba(56, 189, 248, 0.15) !important;
        border-color: rgba(56, 189, 248, 0.28) !important;
        color: #ffffff !important;
        font-weight: 700 !important;
        box-shadow: inset 3px 0 0 #38bdf8 !important;
      }

      #vu-adm-inner.vu-adm-v2 #vu-admin-sidebar .vu-side-item.vu-active svg {
        color: #38bdf8 !important;
        opacity: 1 !important;
      }

      .vu-adm-v2-foot {
        padding: 12px 16px;
        border-top: 1px solid rgba(148, 163, 184, 0.14);
        font-size: 11px;
        color: #64748b;
        display: flex;
        align-items: center;
        justify-content: space-between;
      }

      /* COLUNA PRINCIPAL INTEGRADA */
      #vu-adm-inner.vu-adm-v2 #vu-admin-main {
        flex: 1 1 auto !important;
        min-width: 0 !important;
        display: flex !important;
        flex-direction: column !important;
        height: 100% !important;
        max-height: 90vh !important;
        padding: 0 !important;
        background: #f8fafc !important;
        overflow: hidden !important;
      }

      #vu-adm-inner.vu-adm-v2 .vu-adm-v2-topbar {
        background: #ffffff !important;
        color: #0f172a !important;
        border-radius: 0 !important;
        border-bottom: 1px solid #e2e8f0 !important;
        padding: 15px 24px !important;
        margin: 0 !important;
        display: flex !important;
        align-items: center !important;
        justify-content: space-between !important;
        gap: 12px !important;
        flex-shrink: 0 !important;
      }

      #vu-adm-inner.vu-adm-v2 .vu-adm-v2-topbar h1,
      #vu-adm-inner.vu-adm-v2 .vu-adm-v2-topbar h2,
      #vu-adm-inner.vu-adm-v2 .vu-adm-v2-topbar h3,
      #vu-adm-inner.vu-adm-v2 .vu-adm-v2-topbar span,
      #vu-adm-inner.vu-adm-v2 .vu-adm-v2-topbar div {
        color: inherit;
      }

      #vu-adm-inner.vu-adm-v2 .vu-adm-v2-topbar button {
        width: 34px !important;
        height: 34px !important;
        border-radius: 9px !important;
        border: 1px solid #cbd5e1 !important;
        background: #f8fafc !important;
        color: #475569 !important;
        display: inline-flex !important;
        align-items: center !important;
        justify-content: center !important;
        font-size: 18px !important;
        line-height: 1 !important;
        cursor: pointer !important;
        transition: all 0.14s ease !important;
        padding: 0 !important;
      }

      #vu-adm-inner.vu-adm-v2 .vu-adm-v2-topbar button:hover {
        background: #fee2e2 !important;
        border-color: #fca5a5 !important;
        color: #dc2626 !important;
      }

      #vu-adm-v2-sub {
        font-size: 12px !important;
        font-weight: 500 !important;
        color: #64748b !important;
        margin-top: 2px !important;
        display: block !important;
      }

      /* AREA DE CONTEUDO E CARDS */
      #vu-adm-inner.vu-adm-v2 #vu-admin-scroll {
        flex: 1 1 auto !important;
        min-height: 0 !important;
        overflow-y: auto !important;
        padding: 20px 24px 26px !important;
        background: #f8fafc !important;
      }

      #vu-adm-inner.vu-adm-v2 #vu-admin-scroll input[type="text"],
      #vu-adm-inner.vu-adm-v2 #vu-admin-scroll input[type="password"],
      #vu-adm-inner.vu-adm-v2 #vu-admin-scroll input[type="search"],
      #vu-adm-inner.vu-adm-v2 #vu-admin-scroll select {
        border-radius: 9px !important;
        border: 1px solid #cbd5e1 !important;
        background: #ffffff !important;
        color: #0f172a !important;
        transition: border-color 0.14s ease, box-shadow 0.14s ease !important;
      }

      #vu-adm-inner.vu-adm-v2 #vu-admin-scroll input:focus,
      #vu-adm-inner.vu-adm-v2 #vu-admin-scroll select:focus {
        outline: none !important;
        border-color: #0284c7 !important;
        box-shadow: 0 0 0 3px rgba(2, 132, 199, 0.14) !important;
      }

      #vu-adm-inner.vu-adm-v2 #vu-admin-scroll table {
        border-collapse: separate !important;
        border-spacing: 0 !important;
        width: 100% !important;
      }

      #vu-adm-inner.vu-adm-v2 #vu-admin-scroll table thead th {
        background: #f1f5f9 !important;
        color: #475569 !important;
        font-size: 11px !important;
        font-weight: 800 !important;
        letter-spacing: 0.05em !important;
        text-transform: uppercase !important;
        padding: 10px 14px !important;
        border-bottom: 1px solid #e2e8f0 !important;
      }

      #vu-adm-inner.vu-adm-v2 #vu-admin-scroll table tbody td {
        padding: 11px 14px !important;
        border-bottom: 1px solid #f1f5f9 !important;
        font-size: 13px !important;
      }

      #vu-adm-inner.vu-adm-v2 #vu-admin-scroll table tbody tr:hover td {
        background: #f8fafc !important;
      }

      /* MODO ESCURO COMPLETO */
      html.dark #vu-adm-inner.vu-adm-v2,
      body.dark #vu-adm-inner.vu-adm-v2,
      html.dark #vu-adm-inner.vu-adm-v2 #vu-admin-main,
      body.dark #vu-adm-inner.vu-adm-v2 #vu-admin-main,
      html.dark #vu-adm-inner.vu-adm-v2 #vu-admin-scroll,
      body.dark #vu-adm-inner.vu-adm-v2 #vu-admin-scroll {
        background: #0f172a !important;
        color: #f1f5f9 !important;
      }

      html.dark #vu-adm-inner.vu-adm-v2 .vu-adm-v2-topbar,
      body.dark #vu-adm-inner.vu-adm-v2 .vu-adm-v2-topbar {
        background: #1e293b !important;
        color: #f8fafc !important;
        border-bottom-color: #334155 !important;
      }

      html.dark #vu-adm-inner.vu-adm-v2 #vu-adm-v2-sub,
      body.dark #vu-adm-inner.vu-adm-v2 #vu-adm-v2-sub {
        color: #94a3b8 !important;
      }

      html.dark #vu-adm-inner.vu-adm-v2 .vu-adm-v2-topbar button,
      body.dark #vu-adm-inner.vu-adm-v2 .vu-adm-v2-topbar button {
        background: #0f172a !important;
        border-color: #475569 !important;
        color: #cbd5e1 !important;
      }

      html.dark #vu-adm-inner.vu-adm-v2 #vu-admin-scroll input[type="text"],
      html.dark #vu-adm-inner.vu-adm-v2 #vu-admin-scroll input[type="password"],
      html.dark #vu-adm-inner.vu-adm-v2 #vu-admin-scroll select,
      body.dark #vu-adm-inner.vu-adm-v2 #vu-admin-scroll input[type="text"],
      body.dark #vu-adm-inner.vu-adm-v2 #vu-admin-scroll input[type="password"],
      body.dark #vu-adm-inner.vu-adm-v2 #vu-admin-scroll select {
        background: #1e293b !important;
        border-color: #334155 !important;
        color: #f8fafc !important;
      }

      html.dark #vu-adm-inner.vu-adm-v2 #vu-admin-scroll table thead th,
      body.dark #vu-adm-inner.vu-adm-v2 #vu-admin-scroll table thead th {
        background: #1e293b !important;
        color: #94a3b8 !important;
        border-bottom-color: #334155 !important;
      }

      html.dark #vu-adm-inner.vu-adm-v2 #vu-admin-scroll table tbody td,
      body.dark #vu-adm-inner.vu-adm-v2 #vu-admin-scroll table tbody td {
        border-bottom-color: #1e293b !important;
        color: #e2e8f0 !important;
      }

      html.dark #vu-adm-inner.vu-adm-v2 #vu-admin-scroll table tbody tr:hover td,
      body.dark #vu-adm-inner.vu-adm-v2 #vu-admin-scroll table tbody tr:hover td {
        background: rgba(30, 41, 59, 0.65) !important;
      }

      /* RESPONSIVO MOBILE */
      @media (max-width: 768px) {
        .vu-adm-card-host {
          width: 97vw !important;
          height: 92vh !important;
        }
        #vu-adm-inner.vu-adm-v2 {
          flex-direction: column !important;
        }
        #vu-adm-inner.vu-adm-v2 #vu-admin-sidebar {
          width: 100% !important;
          flex: 0 0 auto !important;
          order: 1 !important;
          border-right: none !important;
          border-bottom: 1px solid rgba(148, 163, 184, 0.2) !important;
        }
        .vu-adm-v2-brand, .vu-adm-v2-sec-lbl, .vu-adm-v2-foot {
          display: none !important;
        }
        .vu-adm-v2-nav {
          flex-direction: row !important;
          overflow-x: auto !important;
          padding: 8px 10px !important;
          gap: 6px !important;
        }
        #vu-adm-inner.vu-adm-v2 #vu-admin-sidebar .vu-side-item {
          width: auto !important;
          flex: 0 0 auto !important;
          white-space: nowrap !important;
          padding: 7px 11px !important;
          font-size: 12px !important;
        }
        #vu-adm-inner.vu-adm-v2 #vu-admin-main {
          order: 2 !important;
          flex: 1 1 auto !important;
          min-height: 0 !important;
        }
        #vu-adm-inner.vu-adm-v2 .vu-adm-v2-topbar {
          padding: 12px 14px !important;
        }
        #vu-adm-inner.vu-adm-v2 #vu-admin-scroll {
          padding: 14px !important;
        }
      }
    `;
    document.head.appendChild(st);
  };

  const getTabMeta = (btn) => {
    const t = norm(btn.textContent);
    for (let i = 0; i < TAB_META.length; i++) {
      if (TAB_META[i].match.test(t)) return TAB_META[i];
    }
    return {
      key: "extra",
      group: "ops",
      order: 99,
      label: String(btn.textContent || "").replace(/[^\w\s\u00c0-\u00ff&/-]/g, "").trim() || "Configura\u00e7\u00e3o",
      desc: "Configura\u00e7\u00f5es administrativas do sistema Voith Metrologia.",
      icon: ICONS.dot
    };
  };

  const applyAdminV2Upgrade = () => {
    const inner = document.getElementById("vu-adm-inner");
    if (!inner || inner.dataset.vuV2Done === "1") return;

    const sidebar = inner.querySelector("#vu-admin-sidebar");
    const mainCol = inner.querySelector("#vu-admin-main");
    if (!sidebar || !mainCol) return;

    ensureAdminV2Styles();
    inner.dataset.vuV2Done = "1";
    inner.classList.add("vu-adm-v2");

    // 1. Remove as 5 abas extras redundantes / estaticas
    REMOVE_TAB_IDS.forEach((id) => {
      const el = sidebar.querySelector(`#${id}`);
      if (el) el.remove();
    });

    // 2. Coleta os botoes uteis restantes e organiza em 2 grupos limpos com SVGs
    const keptBtns = Array.from(sidebar.querySelectorAll(".vu-side-item"));
    const mapped = keptBtns.map((btn) => ({ btn, meta: getTabMeta(btn) }))
      .sort((a, b) => a.meta.order - b.meta.order);

    const ver = (window.VOITH_CONFIG && window.VOITH_CONFIG.APP_VERSION) || "v16.25";
    sidebar.innerHTML = "";

    const brand = document.createElement("div");
    brand.className = "vu-adm-v2-brand";
    brand.innerHTML =
      `<span class="vu-adm-v2-logo">VOITH</span>` +
      `<div style="min-width:0;">` +
        `<div style="font-size:13.5px;font-weight:800;color:#ffffff;line-height:1.2;">Admin Center</div>` +
        `<div style="font-size:11px;color:#94a3b8;line-height:1.2;margin-top:1px;">Metrologia &bull; Turbo</div>` +
      `</div>`;

    const nav = document.createElement("div");
    nav.className = "vu-adm-v2-nav";

    const accessItems = mapped.filter((x) => x.meta.group === "access");
    const opsItems = mapped.filter((x) => x.meta.group !== "access");

    const topHeader = Array.from(mainCol.children).find((ch) => ch.id !== "vu-admin-scroll");
    let subEl = null;

    if (topHeader) {
      topHeader.classList.add("vu-adm-v2-topbar");
      topHeader.style.borderRadius = "0";
      const titleNode = Array.from(topHeader.querySelectorAll("h1, h2, h3, h4, span, div")).find((el) =>
        String(el.textContent || "").includes("Painel Administrativo") && el.children.length <= 1
      );
      if (titleNode) {
        titleNode.style.fontSize = "16px";
        titleNode.style.fontWeight = "800";
        titleNode.style.lineHeight = "1.2";
        subEl = document.createElement("span");
        subEl.id = "vu-adm-v2-sub";
        titleNode.insertAdjacentElement("afterend", subEl);
      }
    }

    const updateTopSub = (meta) => {
      if (subEl && meta) subEl.textContent = meta.desc;
    };

    const appendGroup = (title, items) => {
      if (!items.length) return;
      const lbl = document.createElement("div");
      lbl.className = "vu-adm-v2-sec-lbl";
      lbl.textContent = title;
      nav.appendChild(lbl);

      items.forEach(({ btn, meta }) => {
        btn.innerHTML = `${meta.icon}<span style="overflow:hidden;text-overflow:ellipsis;">${meta.label}</span>`;
        btn.addEventListener("click", () => updateTopSub(meta));
        if (btn.classList.contains("vu-active")) updateTopSub(meta);
        nav.appendChild(btn);
      });
    };

    appendGroup("Acesso & Equipe", accessItems);
    appendGroup("Opera\u00e7\u00e3o & Sistema", opsItems);

    if (subEl && !subEl.textContent && mapped[0]) {
      updateTopSub(mapped[0].meta);
    }

    const foot = document.createElement("div");
    foot.className = "vu-adm-v2-foot";
    foot.innerHTML =
      `<span>Voith Turbo &bull; ISO 9001</span>` +
      `<span style="padding:2px 7px;border-radius:999px;background:rgba(56,189,248,.14);color:#7dd3fc;font-weight:700;font-size:10px;">${ver}</span>`;

    sidebar.appendChild(brand);
    sidebar.appendChild(nav);
    sidebar.appendChild(foot);
  };

  let timer = null;
  const schedule = (delay = 60) => {
    if (timer) return;
    timer = setTimeout(() => { timer = null; applyAdminV2Upgrade(); }, delay);
  };

  const init = () => {
    ensureAdminV2Styles();
    schedule(100);
    document.addEventListener("click", () => schedule(90), true);
    const obs = new (window.__VoithSharedObserver || MutationObserver)((muts) => {
      for (let i = 0; i < muts.length; i++) {
        if (document.getElementById("vu-adm-inner")) {
          schedule(50);
          break;
        }
      }
    });
    obs.observe(document.body, { childList: true, subtree: true });
  };

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})();
/* VOITH_ADMIN_UI_V2_END */

/* VOITH_UX_TURBO_SUITE_V1_START */
(() => {
  "use strict";

  const norm = (s) => String(s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();

  const isVisible = (el) => {
    if (!el || !el.isConnected) return false;
    const cs = window.getComputedStyle(el);
    if (cs.display === "none" || cs.visibility === "hidden" || cs.opacity === "0") return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  };

  const escHtml = (s) => String(s || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");

  /* -------------------- 1. FEEDBACK VISUAL + TOAST ESTILIZADO + MICRO-TRANSICOES -------------------- */
  const showToast = (msg, kind = "info", duration = 3600) => {
    const palette = {
      success: { bg: "#064e3b", bd: "#34d399", col: "#ecfdf5" },
      warn:    { bg: "#78350f", bd: "#fbbf24", col: "#fef3c7" },
      error:   { bg: "#7f1d1d", bd: "#f87171", col: "#fee2e2" },
      info:    { bg: "#0b1f44", bd: "#38bdf8", col: "#f0f9ff" }
    };
    const p = palette[kind] || palette.info;
    let stack = document.getElementById("vu-toast-stack");
    if (!stack) {
      stack = document.createElement("div");
      stack.id = "vu-toast-stack";
      stack.style.cssText = "position:fixed;bottom:20px;left:50%;transform:translateX(-50%);z-index:2147483300;display:flex;flex-direction:column;gap:8px;align-items:center;pointer-events:none;max-width:92vw;font-family:system-ui,-apple-system,Segoe UI,sans-serif;";
      document.body.appendChild(stack);
    }
    const item = document.createElement("div");
    item.style.cssText = `background:${p.bg};color:${p.col};border:1px solid ${p.bd};border-radius:11px;padding:9px 15px;font-size:12.5px;font-weight:700;box-shadow:0 14px 36px rgba(0,0,0,.42);pointer-events:auto;display:flex;align-items:center;gap:10px;animation:vuPopIn .18s ease-out;`;
    item.innerHTML = `<span>${escHtml(msg)}</span><button type="button" style="border:none;background:transparent;color:inherit;opacity:.75;font-size:15px;line-height:1;cursor:pointer;padding:0;">&times;</button>`;
    item.querySelector("button").onclick = () => item.remove();
    stack.appendChild(item);
    setTimeout(() => { if (item && item.isConnected) item.remove(); }, duration);
  };

  // Substitui window.alert nativo por toast estilizado (sem congelar a aba)
  if (!window.__vuStyledAlertInstalled) {
    window.__vuStyledAlertInstalled = true;
    window.__vuNativeAlert = window.alert.bind(window);
    window.alert = (msg) => {
      const txt = String(msg == null ? "" : msg).trim();
      if (!txt) return;
      const kind = /erro|falha|inval|nao encontrado|bloqueado/i.test(norm(txt)) ? "error" : (/sucesso|salvo|concluido|copiado/i.test(norm(txt)) ? "success" : "info");
      showToast(txt, kind, 4400);
    };
  }

  /* -------------------- 2. MODO ESCURO COMPLETO + STICKY TABLE HEADERS + BARRAS COMPACTAS -------------------- */
  const detectDarkMode = () => {
    if (document.documentElement.classList.contains("dark") || document.body.classList.contains("dark")) return true;
    if (document.documentElement.classList.contains("dark-mode") || document.body.classList.contains("dark-mode")) return true;
    if (document.documentElement.getAttribute("data-theme") === "dark" || document.body.getAttribute("data-theme") === "dark") return true;
    return false;
  };

  const syncDarkClass = () => {
    const isDark = detectDarkMode();
    document.documentElement.classList.toggle("vu-dark", isDark);
  };

  const ensureTurboStyles = () => {
    if (document.getElementById("vu-ux-turbo-css")) return;
    const st = document.createElement("style");
    st.id = "vu-ux-turbo-css";
    st.textContent = `
      @keyframes vuPopIn {
        from { opacity: 0; transform: translateY(8px) scale(0.985); }
        to   { opacity: 1; transform: translateY(0) scale(1); }
      }

      /* Micro-transicoes suaves nos modais e paineis */
      #vu-img-modal > div,
      #vu-bulk-modal > div,
      #vu-ret-modal > div,
      #vu-sub-modal > div,
      #vu-san-modal > div,
      #vu-shortcuts-modal > div,
      #vu-dl-voith > div,
      #vu-adm-inner {
        animation: vuPopIn 0.18s cubic-bezier(0.16, 1, 0.3, 1);
      }

      /* Cabecalho fixo (sticky) nas tabelas principais */
      table thead th {
        position: sticky !important;
        top: 0 !important;
        z-index: 4 !important;
        box-shadow: inset 0 -1px 0 rgba(148, 163, 184, 0.28);
      }
      html:not(.vu-dark) table thead th {
        background-color: #f8fafc;
      }
      html.vu-dark table thead th {
        background-color: #1e293b;
      }

      /* Barras extras mais enxutas e uniformes */
      #vu-family-bar > div,
      #vu-custody-reason-bar,
      #vu-bulk-return-bar,
      #vu-lost-subbar {
        border-radius: 11px !important;
        padding: 7px 10px !important;
        transition: background-color 0.15s ease, border-color 0.15s ease;
      }

      /* Ocultar botao flutuante Baixar App quando logado ou dentro do APK/EXE */
      body.vu-hide-dl-fab #vu-dl-btn {
        display: none !important;
      }

      /* ==================== MODO ESCURO UNIFICADO NOS MODULOS EXTRAS ==================== */
      html.vu-dark #vu-img-modal > div,
      html.vu-dark #vu-bulk-modal > div,
      html.vu-dark #vu-ret-modal > div,
      html.vu-dark #vu-sub-modal > div,
      html.vu-dark #vu-san-modal > div,
      html.vu-dark #vu-shortcuts-modal > div,
      html.vu-dark #vu-dl-voith > div {
        background: #0f172a !important;
        color: #f1f5f9 !important;
        border: 1px solid #334155 !important;
      }

      html.vu-dark #vu-img-modal [style*="background:#ffffff"],
      html.vu-dark #vu-img-modal [style*="background:#fff"],
      html.vu-dark #vu-bulk-modal [style*="background:#ffffff"],
      html.vu-dark #vu-bulk-modal [style*="background:#fff"],
      html.vu-dark #vu-ret-modal [style*="background:#ffffff"],
      html.vu-dark #vu-ret-modal [style*="background:#fff"],
      html.vu-dark #vu-sub-modal [style*="background:#ffffff"],
      html.vu-dark #vu-sub-modal [style*="background:#fff"],
      html.vu-dark #vu-san-modal [style*="background:#ffffff"],
      html.vu-dark #vu-san-modal [style*="background:#fff"],
      html.vu-dark #vu-dl-voith [style*="background:#fff"] {
        background: #1e293b !important;
        color: #f1f5f9 !important;
        border-color: #334155 !important;
      }

      html.vu-dark #vu-img-modal [style*="background:#f8fafc"],
      html.vu-dark #vu-img-modal [style*="background:#f1f5f9"],
      html.vu-dark #vu-bulk-modal [style*="background:#f8fafc"],
      html.vu-dark #vu-ret-modal [style*="background:#f8fafc"],
      html.vu-dark #vu-sub-modal [style*="background:#f8fafc"],
      html.vu-dark #vu-san-modal [style*="background:#f8fafc"],
      html.vu-dark #vu-san-modal [style*="background:#f1f5f9"],
      html.vu-dark #vu-san-modal [style*="background:#eef2ff"],
      html.vu-dark #vu-dl-voith [style*="linear-gradient(180deg,#f8fafc"] {
        background: #0b1220 !important;
        color: #e2e8f0 !important;
        border-color: #334155 !important;
      }

      html.vu-dark #vu-img-modal [style*="background:#eff6ff"],
      html.vu-dark #vu-bulk-modal [style*="background:#eff6ff"],
      html.vu-dark #vu-sub-modal [style*="background:#f0fdf4"],
      html.vu-dark #vu-san-modal [style*="background:#f0fdf4"] {
        background: rgba(30, 58, 138, 0.25) !important;
        border-color: rgba(96, 165, 250, 0.35) !important;
        color: #e2e8f0 !important;
      }

      html.vu-dark #vu-img-modal [style*="background:#fff1f2"],
      html.vu-dark #vu-lost-subbar {
        background: rgba(136, 19, 55, 0.24) !important;
        border-color: rgba(251, 113, 133, 0.35) !important;
        color: #ffe4e6 !important;
      }

      html.vu-dark #vu-img-modal [style*="background:#fef2f2"],
      html.vu-dark #vu-img-dup-banner {
        background: rgba(127, 29, 29, 0.32) !important;
        border-color: rgba(248, 113, 113, 0.45) !important;
        color: #fecaca !important;
      }

      html.vu-dark #vu-img-modal input,
      html.vu-dark #vu-img-modal select,
      html.vu-dark #vu-img-modal textarea,
      html.vu-dark #vu-bulk-modal input,
      html.vu-dark #vu-bulk-modal select,
      html.vu-dark #vu-ret-modal input,
      html.vu-dark #vu-san-modal input,
      html.vu-dark #vu-san-modal select,
      html.vu-dark #vu-timeline-card input,
      html.vu-dark #vu-timeline-card select {
        background: #0f172a !important;
        color: #f8fafc !important;
        border-color: #475569 !important;
      }

      html.vu-dark #vu-img-modal [style*="color:#0f172a"],
      html.vu-dark #vu-img-modal [style*="color:#334155"],
      html.vu-dark #vu-bulk-modal [style*="color:#0f172a"],
      html.vu-dark #vu-bulk-modal [style*="color:#334155"],
      html.vu-dark #vu-ret-modal [style*="color:#0f172a"],
      html.vu-dark #vu-ret-modal [style*="color:#334155"],
      html.vu-dark #vu-sub-modal [style*="color:#0f172a"],
      html.vu-dark #vu-sub-modal [style*="color:#334155"],
      html.vu-dark #vu-san-modal [style*="color:#0f172a"],
      html.vu-dark #vu-san-modal [style*="color:#334155"],
      html.vu-dark #vu-dl-voith [style*="color:#0f172a"] {
        color: #f1f5f9 !important;
      }

      html.vu-dark #vu-img-modal [style*="color:#475569"],
      html.vu-dark #vu-img-modal [style*="color:#64748b"],
      html.vu-dark #vu-bulk-modal [style*="color:#475569"],
      html.vu-dark #vu-ret-modal [style*="color:#64748b"],
      html.vu-dark #vu-sub-modal [style*="color:#475569"],
      html.vu-dark #vu-san-modal [style*="color:#64748b"],
      html.vu-dark #vu-dl-voith [style*="color:#475569"] {
        color: #94a3b8 !important;
      }

      html.vu-dark #vu-img-modal [style*="color:#002466"],
      html.vu-dark #vu-img-modal [style*="color:#003399"],
      html.vu-dark #vu-sub-modal [style*="color:#003399"],
      html.vu-dark #vu-san-modal [style*="color:#003399"],
      html.vu-dark #vu-san-modal [style*="color:#312e81"],
      html.vu-dark #vu-timeline-card [style*="color:#002466"] {
        color: #7dd3fc !important;
      }

      /* Card de Historico e Linha do Tempo no Modo Escuro */
      html.vu-dark #vu-timeline-card {
        background: #0f172a !important;
        border-color: #334155 !important;
        color: #f1f5f9 !important;
      }
      html.vu-dark #vu-timeline-card > div > div[style*="background:#ffffff"] {
        background: #1e293b !important;
        border-color: #334155 !important;
      }
      html.vu-dark #vu-timeline-card strong {
        color: #f8fafc !important;
      }

      /* Menus Dropdown de Autocompletar e Busca por Medida no Modo Escuro */
      html.vu-dark #vu-autocomplete-dd,
      html.vu-dark #vu-lost-ac-dd,
      html.vu-dark #vu-smart-range-dd,
      html.vu-dark #vu-code-suggest {
        background: #0f172a !important;
        border-color: #38bdf8 !important;
        color: #f1f5f9 !important;
      }
      html.vu-dark #vu-autocomplete-dd button,
      html.vu-dark #vu-lost-ac-dd button,
      html.vu-dark #vu-smart-range-dd button.vu-smart-row,
      html.vu-dark #vu-code-suggest button {
        background: #0f172a !important;
        color: #f1f5f9 !important;
        border-bottom-color: #1e293b !important;
      }
      html.vu-dark #vu-autocomplete-dd button:hover,
      html.vu-dark #vu-lost-ac-dd button:hover,
      html.vu-dark #vu-smart-range-dd button.vu-smart-row:hover,
      html.vu-dark #vu-code-suggest button:hover {
        background: #1e293b !important;
      }
      html.vu-dark #vu-smart-range-dd > div:first-child {
        background: #1e293b !important;
        border-bottom-color: #334155 !important;
      }
      html.vu-dark #vu-smart-range-dd [style*="color:#004899"],
      html.vu-dark #vu-code-suggest [style*="color:#004899"] {
        color: #7dd3fc !important;
      }
      html.vu-dark #vu-smart-range-dd [style*="color:#0f172a"] {
        color: #f8fafc !important;
      }
      html.vu-dark #vu-smart-range-dd [style*="color:#002466"] {
        color: #93c5fd !important;
      }

      /* Botoes de acao no tema escuro */
      html.vu-dark #vu-open-img-import,
      html.vu-dark #vu-saneamento-btn,
      html.vu-dark #vu-find-sub-btn {
        background: rgba(30, 58, 138, 0.35) !important;
        border-color: rgba(96, 165, 250, 0.45) !important;
        color: #93c5fd !important;
      }
      html.vu-dark .vu-exp-btn {
        background: #1e293b !important;
        border-color: #334155 !important;
        color: #e2e8f0 !important;
      }
      html.vu-dark .vu-exp-btn:hover {
        background: #334155 !important;
      }
    `;
    document.head.appendChild(st);
  };

  /* -------------------- 3. DEBOUNCE INTELIGENTE DE 180 MS NAS BUSCAS -------------------- */
  const debounceTimers = new WeakMap();
  if (!window.__vuSmartDebounceInstalled) {
    window.__vuSmartDebounceInstalled = true;
    document.addEventListener("input", (ev) => {
      if (!ev.isTrusted) return;
      const el = ev.target;
      if (!el || el.tagName !== "INPUT") return;
      const tp = String(el.type || "text").toLowerCase();
      if (!["text", "search", ""].includes(tp)) return;
      if (el.closest("[id^='vu-']") || el.closest("form")) return;

      // Nao interfere se for input controlado por React
      if (Object.keys(el).some((k) => k.startsWith("__react"))) return;

      const sig = norm([el.placeholder, el.id, el.name, el.getAttribute("aria-label")].filter(Boolean).join(" "));
      if (!/(buscar|pesquis|filtrar|search|codigo)/.test(sig)) return;

      // Limpar busca e instantaneo; digitar aguarda 180 ms para evitar travadinhas
      if (String(el.value || "").trim() === "") {
        clearTimeout(debounceTimers.get(el));
        return;
      }

      ev.stopImmediatePropagation();
      clearTimeout(debounceTimers.get(el));
      const t = setTimeout(() => {
        el.dispatchEvent(new Event("input", { bubbles: true }));
      }, 180);
      debounceTimers.set(el, t);
    }, true);
  }

  /* -------------------- 4. DESCARREGAR WORKER DO OCR ASSIM QUE FECHAR O MODAL -------------------- */
  const activeOcrWorkers = new Set();
  let hadImgModalOpen = false;

  const hookTesseractCleanup = () => {
    const T = window.Tesseract;
    if (!T || T.__vuWorkerTracked || typeof T.createWorker !== "function") return;
    T.__vuWorkerTracked = true;
    const origCreate = T.createWorker.bind(T);
    T.createWorker = async function (...args) {
      const w = await origCreate(...args);
      if (w && typeof w.terminate === "function") {
        activeOcrWorkers.add(w);
        const origTerm = w.terminate.bind(w);
        w.terminate = async function (...tArgs) {
          activeOcrWorkers.delete(w);
          return origTerm(...tArgs);
        };
      }
      return w;
    };
  };

  const cleanupOcrIfClosed = () => {
    hookTesseractCleanup();
    const open = Boolean(document.getElementById("vu-img-modal"));
    if (hadImgModalOpen && !open && activeOcrWorkers.size > 0) {
      activeOcrWorkers.forEach((w) => {
        try { w.terminate(); } catch (_) {}
      });
      activeOcrWorkers.clear();
    }
    hadImgModalOpen = open;
  };

  /* -------------------- 5. BOTAO BAIXAR APP (OCULTAR NO APK/EXE + MOVER P/ MENU) -------------------- */
  const isInstalledApp = () => {
    try {
      if (window.Capacitor && (typeof window.Capacitor.isNativePlatform !== "function" || window.Capacitor.isNativePlatform())) return true;
      if (window.location.protocol === "capacitor:" || window.location.protocol === "file:") return true;
      if (/Electron/i.test(navigator.userAgent)) return true;
      if (window.matchMedia && window.matchMedia("(display-mode: standalone)").matches) return true;
      if (window.navigator.standalone === true) return true;
    } catch (_) {}
    return false;
  };

  const isOnLoginScreen = () => {
    const passInp = document.querySelector("input[type='password']");
    const hasMainNav = Array.from(document.querySelectorAll("aside, nav")).some((el) =>
      isVisible(el) && /inventario|cautela|command center/i.test(norm(el.textContent || ""))
    );
    return Boolean(passInp && isVisible(passInp) && !hasMainNav);
  };

  const manageDownloadButtonPlacement = () => {
    const installed = isInstalledApp();
    const onLogin = isOnLoginScreen();
    const shouldHideFab = installed || !onLogin;
    document.body.classList.toggle("vu-hide-dl-fab", shouldHideFab);

    // No navegador logado, injeta "Baixar App (Android / PC)" discretamente no menu de 3 pontinhos
    if (!installed && !onLogin) {
      const anchorItem = Array.from(document.querySelectorAll("button, a, div")).find((el) => {
        if (!isVisible(el) || el.closest("[id^='vu-']") || el.children.length > 3) return false;
        const t = norm(el.textContent);
        return t === "banco sql (nuvem)" || t === "salvar html offline";
      });

      if (anchorItem && anchorItem.parentElement && !anchorItem.parentElement.querySelector("#vu-menu-dl-item")) {
        const cloneBtn = document.createElement("button");
        cloneBtn.id = "vu-menu-dl-item";
        cloneBtn.type = "button";
        cloneBtn.className = anchorItem.className || "";
        cloneBtn.style.cssText = "display:flex;align-items:center;gap:9px;width:100%;padding:8px 12px;border:none;background:transparent;color:#0284c7;font-size:13px;font-weight:700;text-align:left;cursor:pointer;border-radius:8px;";
        cloneBtn.innerHTML =
          `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" x2="12" y1="15" y2="3"/></svg>` +
          `<span>Baixar App (Android / PC)</span>`;
        cloneBtn.onclick = (ev) => {
          ev.stopPropagation();
          document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
          if (window.VoithUpgrade && typeof window.VoithUpgrade.openDownloadPage === "function") {
            window.VoithUpgrade.openDownloadPage();
          }
        };
        anchorItem.insertAdjacentElement("afterend", cloneBtn);
      }
    }
  };

  /* -------------------- 6. EXPORTAR EXATAMENTE O FILTRO ATUAL (CSV EXCEL + IMPRESSAO) -------------------- */
  const collectVisibleTableData = () => {
    const table = Array.from(document.querySelectorAll("table")).find((tb) => isVisible(tb) && !tb.closest("[id^='vu-']"));
    if (!table) return null;

    const ths = Array.from(table.querySelectorAll("thead th"));
    const keepCols = [];
    const headers = [];

    ths.forEach((th, idx) => {
      const txt = String(th.textContent || "").replace(/[\u2195\u2191\u2193\u25b2\u25bc]/g, "").replace(/\s+/g, " ").trim();
      const n = norm(txt);
      if (!txt && th.querySelector("input[type='checkbox']")) return;
      if (n === "acoes" || n === "acao") return;
      keepCols.push(idx);
      headers.push(txt || `Coluna ${idx + 1}`);
    });

    const rows = [];
    const trs = Array.from(table.querySelectorAll("tbody tr")).filter((tr) => {
      if (!isVisible(tr) || tr.id === "vu-custody-empty-row") return false;
      const t = norm(tr.textContent || "");
      return t.length > 0 && !/nenhum (item|instrumento|registro|resultado)/.test(t);
    });

    trs.forEach((tr) => {
      const tds = Array.from(tr.querySelectorAll("td"));
      const vals = keepCols.map((cIdx) => {
        const td = tds[cIdx];
        if (!td) return "";
        const clone = td.cloneNode(true);
        clone.querySelectorAll("input, button, svg").forEach((rm) => rm.remove());
        return String(clone.textContent || "").replace(/\s+/g, " ").trim();
      });
      if (vals.some(Boolean)) rows.push(vals);
    });

    // Detecta contexto da tela e filtros ativos
    let title = "Relat\u00f3rio Filtrado \u2014 Voith Metrologia";
    if (document.getElementById("vu-custody-reason-bar")) title = "Cautela & Campo \u2014 Filtro Atual";
    else if (document.getElementById("vu-lost-subbar")) title = "Equipamentos Perdidos / Desativados";
    else if (document.getElementById("vu-top-count-badge")) title = "Invent\u00e1rio de Instrumentos \u2014 Filtro Atual";

    const badgeTxt = String((document.getElementById("vu-top-count-badge") || {}).textContent || "").trim();
    const isPaginated = /exibindo\s+\d+/i.test(badgeTxt);

    return { headers, rows, title, badgeTxt, isPaginated };
  };

  const exportCurrentFilterCSV = () => {
    const data = collectVisibleTableData();
    if (!data || !data.rows.length) {
      showToast("Nenhuma linha vis\u00edvel na tabela para exportar.", "warn");
      return;
    }
    const escCsv = (v) => `"${String(v == null ? "" : v).replace(/"/g, '""')}"`;
    const csvLines = [
      data.headers.map(escCsv).join(";"),
      ...data.rows.map((r) => r.map(escCsv).join(";"))
    ];
    const bom = "\uFEFF";
    const blob = new Blob([bom + csvLines.join("\r\n")], { type: "text/csv;charset=utf-8;" });
    const a = document.createElement("a");
    const stamp = new Date().toISOString().slice(0, 10);
    a.href = URL.createObjectURL(blob);
    a.download = `voith-metrologia-filtro-${stamp}.csv`;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 300);

    const extra = data.isPaginated ? " (dica: clique em 'Todos' em Por p\u00e1gina para incluir todas as p\u00e1ginas)" : "";
    showToast(`CSV exportado com ${data.rows.length} linha(s)!${extra}`, "success", 4800);
  };

  const printCurrentFilter = () => {
    const data = collectVisibleTableData();
    if (!data || !data.rows.length) {
      showToast("Nenhuma linha vis\u00edvel na tabela para imprimir.", "warn");
      return;
    }
    const w = window.open("", "_blank");
    if (!w) {
      showToast("Permita pop-ups no navegador para abrir a visualiza\u00e7\u00e3o de impress\u00e3o.", "warn");
      return;
    }
    const nowStr = new Date().toLocaleString("pt-BR");
    w.document.write(
      `<!DOCTYPE html><html lang="pt-BR"><head><meta charset="utf-8"><title>${escHtml(data.title)}</title>` +
      `<style>` +
        `body{font-family:system-ui,-apple-system,Segoe UI,sans-serif;color:#0f172a;margin:20px;}` +
        `.hdr{display:flex;justify-content:space-between;align-items:center;border-bottom:3px solid #003399;padding-bottom:10px;margin-bottom:14px;}` +
        `.logo{background:#003399;color:#fff;font-weight:900;font-size:13px;letter-spacing:.08em;padding:5px 10px;border-radius:6px;}` +
        `table{width:100%;border-collapse:collapse;font-size:11.5px;}` +
        `th{background:#f1f5f9;color:#1e293b;text-align:left;padding:7px 8px;border:1px solid #cbd5e1;font-weight:800;}` +
        `td{padding:6px 8px;border:1px solid #e2e8f0;vertical-align:top;}` +
        `tr:nth-child(even) td{background:#f8fafc;}` +
        `@media print{body{margin:10px;}}` +
      `</style></head><body>` +
        `<div class="hdr">` +
          `<div style="display:flex;align-items:center;gap:10px;"><span class="logo">VOITH</span><div><div style="font-size:16px;font-weight:800;">${escHtml(data.title)}</div><div style="font-size:11.5px;color:#475569;">Gerado em ${escHtml(nowStr)} &bull; ${data.rows.length} registro(s) listado(s)</div></div></div>` +
        `</div>` +
        `<table><thead><tr>${data.headers.map((h) => `<th>${escHtml(h)}</th>`).join("")}</tr></thead>` +
        `<tbody>${data.rows.map((r) => `<tr>${r.map((c) => `<td>${escHtml(c)}</td>`).join("")}</tr>`).join("")}</tbody></table>` +
        `<script>setTimeout(()=>window.print(),250);<\/script>` +
      `</body></html>`
    );
    w.document.close();
  };

  const injectExportFilterButtons = () => {
    const targets = [
      { host: document.getElementById("vu-top-count-badge"), mode: "after", id: "vu-exp-inv-wrap" },
      { host: document.getElementById("vu-custody-reason-bar"), mode: "inside", id: "vu-exp-cust-wrap" }
    ];

    targets.forEach(({ host, mode, id }) => {
      const existing = document.getElementById(id);
      if (!host || !isVisible(host)) {
        if (existing) existing.remove();
        return;
      }
      if (existing && existing.isConnected) return;

      const wrap = document.createElement("div");
      wrap.id = id;
      wrap.style.cssText = mode === "inside"
        ? "display:inline-flex;align-items:center;gap:5px;margin-left:auto;"
        : "display:inline-flex;align-items:center;gap:5px;margin-left:8px;";

      const btnCss = "padding:4px 9px;border-radius:8px;border:1px solid #cbd5e1;background:#ffffff;color:#334155;font-size:11.5px;font-weight:800;cursor:pointer;white-space:nowrap;";
      wrap.innerHTML =
        `<button type="button" class="vu-exp-btn" data-exp="csv" title="Exportar linhas filtradas para Excel/CSV (Alt+E)" style="${btnCss}">CSV</button>` +
        `<button type="button" class="vu-exp-btn" data-exp="print" title="Imprimir ou salvar PDF do filtro atual (Alt+P)" style="${btnCss}">Imprimir</button>`;

      wrap.querySelector("[data-exp='csv']").onclick = (ev) => { ev.stopPropagation(); exportCurrentFilterCSV(); };
      wrap.querySelector("[data-exp='print']").onclick = (ev) => { ev.stopPropagation(); printCurrentFilter(); };

      if (mode === "inside") host.appendChild(wrap);
      else host.insertAdjacentElement("afterend", wrap);
    });
  };

  /* -------------------- 7. ATALHOS DE TECLADO NO PC + MODAL DE AJUDA -------------------- */
  const openShortcutsModal = () => {
    const old = document.getElementById("vu-shortcuts-modal");
    if (old) { old.remove(); return; }

    const rows = [
      ["Ctrl + K", "Busca global rápida (Spotlight)"],
      ["Alt + N",  "Cadastrar Novo Instrumento"],
      ["Alt + C",  "Abrir Cautela em Massa"],
      ["Alt + S",  "Abrir Painel de Saneamento"],
      ["Alt + I",  "Abrir Ler Imagem / Colar do Excel"],
      ["Alt + E",  "Exportar filtro atual em CSV (Excel)"],
      ["Alt + P",  "Imprimir / PDF do filtro atual"],
      ["Alt + H",  "Mostrar / ocultar esta ajuda de atalhos"],
      ["Esc",      "Fechar qualquer janela ou painel aberto"]
    ];

    const ov = document.createElement("div");
    ov.id = "vu-shortcuts-modal";
    ov.style.cssText = "position:fixed;inset:0;z-index:2147483220;background:rgba(15,23,42,.62);display:flex;align-items:center;justify-content:center;padding:14px;font-family:system-ui,-apple-system,Segoe UI,sans-serif;";
    ov.innerHTML =
      `<div style="width:min(440px,94vw);background:#ffffff;color:#0f172a;border-radius:16px;overflow:hidden;box-shadow:0 24px 60px rgba(0,0,0,.45);">` +
        `<div style="background:linear-gradient(90deg,#002466,#0055b8);color:#fff;padding:13px 18px;display:flex;justify-content:space-between;align-items:center;">` +
          `<div style="font-size:14.5px;font-weight:800;">Atalhos de Teclado (PC)</div>` +
          `<button type="button" id="vu-sc-close" style="width:30px;height:30px;border-radius:8px;border:1px solid rgba(255,255,255,.35);background:rgba(255,255,255,.15);color:#fff;font-size:18px;cursor:pointer;">&times;</button>` +
        `</div>` +
        `<div style="padding:14px 18px;display:grid;gap:7px;">` +
          rows.map(([k, d]) =>
            `<div style="display:flex;justify-content:space-between;align-items:center;gap:12px;padding:6px 0;border-bottom:1px solid #e2e8f0;font-size:12.5px;">` +
              `<span style="color:#475569;">${d}</span>` +
              `<kbd style="padding:3px 8px;border-radius:6px;background:#f1f5f9;border:1px solid #cbd5e1;color:#0f172a;font-size:11.5px;font-weight:800;font-family:monospace;white-space:nowrap;">${k}</kbd>` +
            `</div>`
          ).join("") +
        `</div>` +
      `</div>`;

    document.body.appendChild(ov);
    ov.onclick = (ev) => { if (ev.target === ov) ov.remove(); };
    ov.querySelector("#vu-sc-close").onclick = () => ov.remove();
  };

  const closeTopmostModalOnEsc = () => {
    const customIds = [
      "vu-shortcuts-modal",
      "vu-sub-modal",
      "vu-san-modal",
      "vu-ret-modal",
      "vu-img-modal",
      "vu-bulk-modal",
      "vu-dl-voith"
    ];
    for (let i = 0; i < customIds.length; i++) {
      const el = document.getElementById(customIds[i]);
      if (el && isVisible(el)) {
        el.remove();
        return true;
      }
    }
    const dds = ["vu-autocomplete-dd", "vu-lost-ac-dd", "vu-smart-range-dd", "vu-code-suggest"];
    for (let i = 0; i < dds.length; i++) {
      const el = document.getElementById(dds[i]);
      if (el && el.style.display !== "none") {
        el.style.display = "none";
        return true;
      }
    }
    if (typeof window.__voithBackHandler === "function") {
      const adm = document.getElementById("vu-adm-inner");
      if (adm && isVisible(adm)) {
        window.__voithBackHandler();
        return true;
      }
    }
    return false;
  };

  if (!window.__vuShortcutsBound) {
    window.__vuShortcutsBound = true;
    document.addEventListener("keydown", (ev) => {
      if (ev.key === "Escape") {
        if (closeTopmostModalOnEsc()) {
          ev.preventDefault();
          ev.stopPropagation();
        }
        return;
      }

      if (!ev.altKey || ev.ctrlKey || ev.metaKey) return;
      const active = document.activeElement;
      const inField = active && (active.tagName === "INPUT" || active.tagName === "TEXTAREA" || active.tagName === "SELECT" || active.isContentEditable);
      if (inField) return;

      const k = String(ev.key || "").toLowerCase();
      if (k === "n") {
        ev.preventDefault();
        const btn = Array.from(document.querySelectorAll("button")).find((b) => isVisible(b) && !b.closest("[id^='vu-']") && /novo item|novo instrumento/.test(norm(b.textContent)));
        if (btn) btn.click();
      } else if (k === "c") {
        ev.preventDefault();
        if (window.VoithUpgrade && window.VoithUpgrade.openBulkCustody) window.VoithUpgrade.openBulkCustody();
      } else if (k === "s") {
        ev.preventDefault();
        if (window.VoithUpgrade && window.VoithUpgrade.openSanitationModal) window.VoithUpgrade.openSanitationModal();
      } else if (k === "i") {
        ev.preventDefault();
        if (window.VoithUpgrade && window.VoithUpgrade.openImageImportModal) window.VoithUpgrade.openImageImportModal();
      } else if (k === "e") {
        ev.preventDefault();
        exportCurrentFilterCSV();
      } else if (k === "p") {
        ev.preventDefault();
        printCurrentFilter();
      } else if (k === "h") {
        ev.preventDefault();
        openShortcutsModal();
      }
    }, true);
  }

  /* -------------------- CICLO UNIFICADO NO MOTOR CORE -------------------- */
  const runUxPass = () => {
    syncDarkClass();
    cleanupOcrIfClosed();
    manageDownloadButtonPlacement();
    injectExportFilterButtons();
  };

  const boot = () => {
    ensureTurboStyles();
    runUxPass();
    if (window.VoithCore && typeof window.VoithCore.onDomChange === "function") {
      window.VoithCore.onDomChange(runUxPass);
    } else {
      const obs = new (window.__VoithSharedObserver || MutationObserver)(() => runUxPass());
      obs.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["class"] });
    }
    document.addEventListener("click", () => setTimeout(runUxPass, 80), true);
    window.addEventListener("resize", () => setTimeout(runUxPass, 120));
  };

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot);
  else boot();

  window.VoithUpgrade = Object.assign({}, window.VoithUpgrade || {}, {
    exportCurrentFilterCSV,
    printCurrentFilter,
    openShortcutsModal,
    showToast
  });
})();
/* VOITH_UX_TURBO_SUITE_V1_END */



/* VOITH_NEXTGEN_SUITE_V1_START */
(() => {
  "use strict";

  const TRASH_KEY = "voith_trash_bin_v1";
  const TRASH_DAYS = 30;
  const GEMINI_KEY_STORAGE = "voith_gemini_api_key_v1";
  const GEMINI_ON_STORAGE = "voith_gemini_ai_mode_v1";
  const MOBILE_CARDS_KEY = "voith_mobile_cards_v1";
  const TIMELINE_KEY = "voith_instrument_timeline_v1";

  const norm = (s) => String(s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  const escHtml = (s) => String(s || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");

  const isVisible = (el) => {
    if (!el || !el.isConnected) return false;
    const cs = window.getComputedStyle(el);
    if (cs.display === "none" || cs.visibility === "hidden" || cs.opacity === "0") return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  };

  const setControlValue = (el, val) => {
    if (!el) return false;
    const str = String(val == null ? "" : val).trim();
    if (el.tagName === "SELECT") {
      if (!str) return false;
      const target = norm(str);
      const opts = Array.from(el.options || []);
      const hit =
        opts.find((o) => norm(o.value) === target || norm(o.textContent) === target) ||
        opts.find((o) => norm(o.textContent).includes(target) || (target.length >= 4 && target.includes(norm(o.textContent))));
      if (hit) el.value = hit.value;
      else return false;
    } else {
      let finalVal = str;
      if (String(el.type || "").toLowerCase() === "date" && str) {
        const m = str.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
        if (m) finalVal = `${m[3]}-${m[2]}-${m[1]}`;
      }
      const proto = el.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      const desc = Object.getOwnPropertyDescriptor(proto, "value");
      if (desc && desc.set) desc.set.call(el, finalVal);
      else el.value = finalVal;
    }
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
    return true;
  };

  const getFieldHint = (el) => {
    const parts = [el.id, el.name, el.placeholder, el.getAttribute("aria-label")];
    if (el.id) {
      const lbl = document.querySelector(`label[for="${el.id}"]`);
      if (lbl) parts.push(lbl.textContent);
    }
    const closestLbl = el.closest("label");
    if (closestLbl) parts.push(closestLbl.textContent);
    if (el.parentElement) {
      const sib = el.parentElement.querySelector("label, span, p");
      if (sib && sib !== el && String(sib.textContent || "").length < 80) parts.push(sib.textContent);
    }
    return norm(parts.filter(Boolean).join(" "));
  };

  const toast = (msg, kind = "info") => {
    if (window.VoithUpgrade && typeof window.VoithUpgrade.showToast === "function") {
      window.VoithUpgrade.showToast(msg, kind);
      return;
    }
    let t = document.getElementById("vu-ng-toast");
    if (t) t.remove();
    t = document.createElement("div");
    t.id = "vu-ng-toast";
    t.style.cssText = "position:fixed;bottom:20px;left:50%;transform:translateX(-50%);z-index:2147483320;background:#0b1f44;color:#fff;border:1px solid #38bdf8;border-radius:10px;padding:9px 15px;font-size:12.5px;font-weight:700;font-family:system-ui,-apple-system,sans-serif;box-shadow:0 14px 36px rgba(0,0,0,.4);";
    t.textContent = msg;
    document.body.appendChild(t);
    setTimeout(() => { if (t && t.isConnected) t.remove(); }, 3600);
  };

  /* -------------------- ESTILOS: VIRTUALIZACAO 60FPS + SKELETONS + CARDS 1-TOQUE MOBILE -------------------- */
  const ensureNextGenStyles = () => {
    if (document.getElementById("vu-nextgen-css")) return;
    const st = document.createElement("style");
    st.id = "vu-nextgen-css";
    st.textContent = `
      /* Virtualizacao nativa do navegador para listas grandes (446+ itens em 60 FPS sem quebrar DOM) */
      table tbody tr {
        content-visibility: auto;
        contain-intrinsic-size: auto 56px;
      }

      /* Esqueletos animados (Skeleton Loaders) */
      @keyframes vuShimmer {
        0% { background-position: -400px 0; }
        100% { background-position: 400px 0; }
      }
      .vu-skel-bar {
        background: linear-gradient(90deg, #e2e8f0 25%, #f1f5f9 50%, #e2e8f0 75%);
        background-size: 800px 100%;
        animation: vuShimmer 1.3s infinite linear;
        border-radius: 8px;
      }
      html.vu-dark .vu-skel-bar,
      html.dark .vu-skel-bar {
        background: linear-gradient(90deg, #1e293b 25%, #334155 50%, #1e293b 75%);
        background-size: 800px 100%;
      }

      /* Cards de 1 toque no celular (<= 768px) */
      @media (max-width: 768px) {
        body.vu-mobile-cards table:not(.vu-no-card) {
          display: block !important;
          width: 100% !important;
        }
        body.vu-mobile-cards table:not(.vu-no-card) thead {
          display: none !important;
        }
        body.vu-mobile-cards table:not(.vu-no-card) tbody {
          display: grid !important;
          gap: 10px !important;
          padding: 4px 2px !important;
        }
        body.vu-mobile-cards table:not(.vu-no-card) tbody tr {
          display: flex !important;
          flex-wrap: wrap !important;
          align-items: center !important;
          gap: 6px 10px !important;
          padding: 11px 12px !important;
          border-radius: 12px !important;
          border: 1px solid #dce4f0 !important;
          background: #ffffff !important;
          box-shadow: 0 2px 8px rgba(0, 36, 102, 0.06) !important;
          contain-intrinsic-size: auto 108px !important;
        }
        html.vu-dark body.vu-mobile-cards table:not(.vu-no-card) tbody tr,
        html.dark body.vu-mobile-cards table:not(.vu-no-card) tbody tr {
          background: #0f1a2e !important;
          border-color: #1e2f4d !important;
        }
        body.vu-mobile-cards table:not(.vu-no-card) tbody td {
          display: inline-flex !important;
          align-items: center !important;
          padding: 2px 0 !important;
          border: none !important;
          max-width: 100% !important;
          font-size: 12.5px !important;
          line-height: 1.3 !important;
        }
        body.vu-mobile-cards table:not(.vu-no-card) tbody td:first-child {
          flex: 0 0 auto !important;
        }
        body.vu-mobile-cards table:not(.vu-no-card) tbody td:nth-child(2) {
          font-weight: 800 !important;
          flex: 1 1 55% !important;
        }
        body.vu-mobile-cards table:not(.vu-no-card) tbody td:last-child {
          flex: 1 0 100% !important;
          justify-content: flex-end !important;
          gap: 6px !important;
          padding-top: 7px !important;
          margin-top: 3px !important;
          border-top: 1px dashed rgba(148, 163, 184, 0.28) !important;
        }
        body.vu-mobile-cards table:not(.vu-no-card) tbody td:last-child button {
          min-height: 34px !important;
          padding: 5px 12px !important;
          font-size: 12px !important;
          font-weight: 700 !important;
        }
      }

      /* Tema escuro para modais novos (Lixeira + Command Center + Barra IA) */
      html.vu-dark #vu-trash-modal > div,
      html.dark #vu-trash-modal > div {
        background: #0f172a !important;
        color: #f1f5f9 !important;
        border: 1px solid #334155 !important;
      }
      html.vu-dark #vu-cc-analytics .vu-cc-card,
      html.dark #vu-cc-analytics .vu-cc-card {
        background: #0f1a2e !important;
        border-color: #1e2f4d !important;
        color: #f1f5f9 !important;
      }
      html.vu-dark #vu-ai-vision-bar,
      html.dark #vu-ai-vision-bar {
        background: rgba(30, 58, 138, 0.25) !important;
        border-color: rgba(56, 189, 248, 0.4) !important;
        color: #e0f2fe !important;
      }
    `;
    (document.head || document.documentElement).appendChild(st);
  };

  /* -------------------- 1. ESQUELETOS DE CARREGAMENTO (SKELETON LOADERS) -------------------- */
  let skeletonDismissed = false;

  const isOnLogin = () => {
    const p = document.querySelector("input[type='password']");
    return Boolean(p && isVisible(p));
  };

  const renderSkeletonIfLoading = () => {
    if (skeletonDismissed) return;
    const existing = document.getElementById("vu-skeleton-overlay");

    const hasRealContent =
      isOnLogin() ||
      document.querySelectorAll("table tbody tr").length > 0 ||
      Array.from(document.querySelectorAll("h1, h2, div")).some((el) => {
        if (!isVisible(el) || el.closest("#vu-skeleton-overlay")) return false;
        const t = String(el.textContent || "");
        return t.length < 40 && /\b(4\d{2}|3\d{2}|2\d{2})\b/.test(t);
      });

    if (hasRealContent) {
      skeletonDismissed = true;
      if (existing) existing.remove();
      return;
    }

    const host = document.querySelector("main") || document.body;
    if (!host || existing) return;

    const sk = document.createElement("div");
    sk.id = "vu-skeleton-overlay";
    sk.style.cssText = "padding:18px;display:grid;gap:14px;max-width:1280px;margin:0 auto;";
    sk.innerHTML =
      `<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:12px;">` +
        `<div class="vu-skel-bar" style="height:78px;"></div>` +
        `<div class="vu-skel-bar" style="height:78px;"></div>` +
        `<div class="vu-skel-bar" style="height:78px;"></div>` +
        `<div class="vu-skel-bar" style="height:78px;"></div>` +
      `</div>` +
      `<div style="display:grid;gap:9px;margin-top:4px;">` +
        `<div class="vu-skel-bar" style="height:40px;"></div>` +
        `<div class="vu-skel-bar" style="height:46px;"></div>` +
        `<div class="vu-skel-bar" style="height:46px;"></div>` +
        `<div class="vu-skel-bar" style="height:46px;"></div>` +
        `<div class="vu-skel-bar" style="height:46px;"></div>` +
      `</div>`;
    host.prepend(sk);

    // Trava de seguranca: nunca fica preso mais de 3,5 segundos
    setTimeout(() => {
      skeletonDismissed = true;
      const el = document.getElementById("vu-skeleton-overlay");
      if (el) el.remove();
    }, 3500);
  };

  /* -------------------- LEITURA UNIFICADA DA FROTA (USADA PELA LIXEIRA E COMMAND CENTER) -------------------- */
  const parseDateObj = (raw) => {
    const s = String(raw || "").trim();
    if (!s) return null;
    let d = 0, m = 0, y = 0;
    let hit = s.match(/^(\d{1,2})[\/.-](\d{1,2})[\/.-](\d{4})/);
    if (hit) { d = Number(hit[1]); m = Number(hit[2]); y = Number(hit[3]); }
    else {
      hit = s.match(/^(\d{4})[\/.-](\d{1,2})[\/.-](\d{1,2})/);
      if (hit) { y = Number(hit[1]); m = Number(hit[2]); d = Number(hit[3]); }
    }
    if (!hit || m < 1 || m > 12 || d < 1 || d > 31 || y < 2000 || y > 2100) return null;
    return { d, m, y, ym: `${y}-${String(m).padStart(2, "0")}`, br: `${String(d).padStart(2, "0")}/${String(m).padStart(2, "0")}/${y}`, date: new Date(y, m - 1, d, 23, 59, 59) };
  };

  const getFleetArray = () => {
    const candidates = [
      window.VoithCore && window.VoithCore.cache && window.VoithCore.cache.fleet,
      window.instruments,
      window.ITEMS,
      window.allInstruments,
      window.DATA,
      window.state && window.state.instruments
    ];

    let best = [];
    const consider = (arr) => {
      if (Array.isArray(arr) && arr.length > best.length && arr[0] && typeof arr[0] === "object") best = arr;
    };
    candidates.forEach(consider);

    if (best.length < 5) {
      try {
        for (let i = 0; i < localStorage.length; i++) {
          const k = localStorage.key(i) || "";
          if (/audit|trash|timeline|lost_categories|gemini/i.test(k)) continue;
          const raw = localStorage.getItem(k);
          if (!raw || raw.length < 50 || (raw[0] !== "[" && raw[0] !== "{")) continue;
          try {
            const p = JSON.parse(raw);
            if (Array.isArray(p)) consider(p);
            else if (p && typeof p === "object") {
              ["instruments", "items", "data", "frota"].forEach((sub) => consider(p[sub]));
            }
          } catch (_) {}
        }
      } catch (_) {}
    }

    return best.map((o) => {
      const code = String(o.code || o.codigo || o.cod || o.tag || o.patrimonio || (typeof o.id === "string" ? o.id : "") || "").trim().toUpperCase();
      if (!code || code.length < 3 || code.length > 32) return null;
      const st = norm(o.status || o.situacao || "");
      if (o.deleted || o.isLost || st === "perdido" || st === "desativado" || st === "baixado") return null;

      let dateVal = o.validade || o.val || o.next_cal || o.nextCal || o.proxima_calibracao || o.prox_calibracao || o.cal || o.dueDate || o.vencimento || "";
      if (!dateVal) {
        const ks = Object.keys(o);
        for (let i = 0; i < ks.length; i++) {
          const v = o[ks[i]];
          if (typeof v === "string" && /^\s*(\d{1,2}\/\d{1,2}\/\d{4}|\d{4}-\d{2}-\d{2})/.test(v) && !/creat|updat|ultim|last/i.test(ks[i])) {
            dateVal = v;
            break;
          }
        }
      }

      const fIni = o.faixa_min ?? o.faixaMin ?? o.faixa_inicial ?? "";
      const fFim = o.faixa_max ?? o.faixaMax ?? o.faixa_final ?? "";
      const faixa = (String(fIni).trim() && String(fFim).trim()) ? `${fIni} ~ ${fFim}` : String(o.faixa || o.range || o.capacidade || "").trim();

      return {
        code,
        desc: String(o.desc || o.descricao || o.description || o.name || o.instrumento || o.equipamento || "").trim(),
        setor: String(o.setor || o.sector || o.setor_oficial || o.area || "").trim(),
        local: String(o.local || o.loc || o.localizacao || o.location || o.armario || "").trim(),
        resp: String(o.responsavel || o.responsible || o.tecnico || "").trim(),
        cc: String(o.cc || o.c_custo || o.centro_custo || o.centroCusto || "").trim(),
        obs: String(o.obs || o.observacao || "").trim(),
        faixa,
        dateInfo: parseDateObj(dateVal)
      };
    }).filter(Boolean);
  };

  /* -------------------- 2. LIXEIRA COM RESTAURACAO DE 30 DIAS (SOFT DELETE) -------------------- */
  const loadTrash = () => {
    try {
      const arr = JSON.parse(localStorage.getItem(TRASH_KEY) || "[]");
      if (!Array.isArray(arr)) return [];
      const now = Date.now();
      const valid = arr.filter((x) => x && x.code && (!x.expiresAt || x.expiresAt > now));
      if (valid.length !== arr.length) localStorage.setItem(TRASH_KEY, JSON.stringify(valid));
      return valid;
    } catch (_) { return []; }
  };

  const saveTrash = (arr) => {
    try { localStorage.setItem(TRASH_KEY, JSON.stringify(arr.slice(0, 200))); } catch (_) {}
  };

  const pushToTrash = (record) => {
    if (!record || !record.code) return;
    const list = loadTrash().filter((x) => x.code !== record.code);
    const now = Date.now();
    list.unshift({
      ...record,
      deletedAt: now,
      expiresAt: now + TRASH_DAYS * 86400000
    });
    saveTrash(list);
    injectTrashButton();
    toast(`${record.code} guardado na Lixeira (recuper\u00e1vel por ${TRASH_DAYS} dias).`, "warn");
  };

  const captureSnapshotFromContext = (btn) => {
    const container = btn.closest("[role=dialog], .fixed.inset-0, .modal, aside, section, tr") || btn.parentElement;
    const txt = String((container && container.textContent) || "");
    const cm = txt.match(/\b([A-Z]{2,4}[-]?\d{4,7}[A-Z0-9-]*)\b/);
    let code = cm ? cm[1].toUpperCase() : "";

    const snap = { code, desc: "", setor: "", local: "", resp: "", cc: "", faixa: "", validade: "", obs: "" };

    // Extrai valores dos inputs abertos no drawer se estiver editando
    if (container && container.tagName !== "TR") {
      container.querySelectorAll("input, select, textarea").forEach((el) => {
        if (!isVisible(el) || el.closest("#vu-timeline-card")) return;
        const v = String(el.value || "").trim();
        if (!v) return;
        const h = getFieldHint(el);
        if (!snap.code && /(codigo|code|patrimonio)/.test(h)) snap.code = v.toUpperCase();
        else if (/(descri|instrument|equip)/.test(h)) snap.desc = v;
        else if (/(setor|sector|area)/.test(h) && !/(local|armario)/.test(h)) snap.setor = v;
        else if (/(localiz|local|armario)/.test(h)) snap.local = v;
        else if (/(respons|tecnic)/.test(h)) snap.resp = v;
        else if (/(custo|\bcc\b)/.test(h)) snap.cc = v;
        else if (/(calibr|valid|prox)/.test(h) && !/(ultima|status)/.test(h)) snap.validade = v;
        else if (/(faixa|capac|range)/.test(h)) snap.faixa = snap.faixa ? `${snap.faixa} ~ ${v}` : v;
        else if (/(obs|nota)/.test(h)) snap.obs = v;
      });
    }

    if (snap.code) {
      const fleetHit = getFleetArray().find((x) => x.code === snap.code);
      if (fleetHit) {
        snap.desc = snap.desc || fleetHit.desc;
        snap.setor = snap.setor || fleetHit.setor;
        snap.local = snap.local || fleetHit.local;
        snap.resp = snap.resp || fleetHit.resp;
        snap.cc = snap.cc || fleetHit.cc;
        snap.faixa = snap.faixa || fleetHit.faixa;
        snap.validade = snap.validade || (fleetHit.dateInfo ? fleetHit.dateInfo.br : "");
        snap.obs = snap.obs || fleetHit.obs;
      }
    }
    return snap.code ? snap : null;
  };

  // Intercepta clique em "Excluir" de instrumento e arquiva copia na Lixeira de 30 dias se confirmado
  if (!window.__vuSoftDeleteHooked) {
    window.__vuSoftDeleteHooked = true;
    document.addEventListener("click", (ev) => {
      const btn = ev.target && ev.target.closest ? ev.target.closest("button") : null;
      if (!btn || btn.closest("#vu-trash-modal") || btn.closest("#vu-adm-inner")) return;
      const t = norm(btn.textContent);
      if (t !== "excluir" && t !== "excluir instrumento" && t !== "deletar") return;

      const snapshot = captureSnapshotFromContext(btn);
      if (!snapshot) return;

      let confirmCalled = false;
      let userAccepted = true;
      const prevConfirm = window.confirm;
      window.confirm = function (...args) {
        confirmCalled = true;
        const ans = prevConfirm.apply(window, args);
        userAccepted = Boolean(ans);
        return ans;
      };

      setTimeout(() => {
        window.confirm = prevConfirm;
        if (userAccepted) {
          pushToTrash(snapshot);
        }
      }, 280);
    }, true);
  }

  const restoreFromTrash = async (item) => {
    const modal = document.getElementById("vu-trash-modal");
    if (modal) modal.remove();

    // Abre "+ Novo Item" nativo e preenche todos os campos recuperados
    const newBtn = Array.from(document.querySelectorAll("button")).find((b) =>
      isVisible(b) && !b.closest("[id^='vu-']") && /(novo item|novo instrumento)/.test(norm(b.textContent))
    );
    if (!newBtn) {
      toast("V\u00e1 para a aba Invent\u00e1rio para restaurar o instrumento.", "warn");
      return;
    }

    newBtn.click();
    let drawer = null;
    for (let i = 0; i < 25; i++) {
      await sleep(100);
      const saveBtn = Array.from(document.querySelectorAll("button")).find((b) =>
        isVisible(b) && !b.closest("[id^='vu-']") && /^(salvar|cadastrar|criar)$/.test(norm(b.textContent))
      );
      if (saveBtn) {
        let cur = saveBtn.parentElement;
        for (let d = 0; d < 8 && cur && cur !== document.body; d++) {
          if (cur.querySelectorAll("input, select").length >= 4 && !String(cur.textContent || "").includes("Monitoramento de Frota")) {
            drawer = cur;
            break;
          }
          cur = cur.parentElement;
        }
        if (drawer) break;
      }
    }

    if (!drawer) {
      toast("N\u00e3o foi poss\u00edvel abrir a janela de cadastro para restaurar.", "error");
      return;
    }

    const controls = Array.from(drawer.querySelectorAll("input, select, textarea")).filter((el) => {
      if (!isVisible(el) || el.disabled || el.readOnly) return false;
      return !["hidden", "checkbox", "radio", "file", "submit", "button"].includes(String(el.type || "").toLowerCase());
    });

    const used = new Set();
    const fill = (val, re, ex) => {
      if (!val) return false;
      const el = controls.find((c) => {
        if (used.has(c)) return false;
        const h = getFieldHint(c);
        if (ex && ex.test(h)) return false;
        return re.test(h);
      });
      if (el && setControlValue(el, val)) { used.add(el); return true; }
      return false;
    };

    if (!fill(item.code, /(codigo|code|patrimonio|tag)/, /(setor|custo)/) && controls[0]) { setControlValue(controls[0], item.code); used.add(controls[0]); }
    fill(item.desc, /(descri|instrument|nome|equip)/, /(codigo|setor|resp|faixa|obs|custo)/);
    fill(item.cc, /(centro|custo|\bcc\b)/, /(obs)/);
    fill(item.setor, /(setor|sector|area)/, /(local|armario|resp)/);
    fill(item.local, /(localiz|local|armario)/, /(setor|resp)/);
    fill(item.resp, /(respons|tecnic|colaborad)/, /(setor|local)/);
    fill(item.validade, /(valid|prox|venc|calibr|data)/, /(ultima|status|period)/);
    fill(item.obs, /(obs|nota)/, null);

    if (item.faixa) {
      const parts = String(item.faixa).split(/[~a\-]/).map((x) => x.trim()).filter(Boolean);
      const okMin = parts[0] && fill(parts[0], /(faixa\s*min|minima|\bmin\b|inicial)/, /(max|final)/);
      const okMax = parts[1] && fill(parts[1], /(faixa\s*max|maxima|\bmax\b|final)/, /(min|inicial)/);
      if (!okMin && !okMax) fill(item.faixa, /(faixa|capac|range|medicao)/, /(setor|data|valid)/);
    }

    await sleep(180);
    const saveBtn = Array.from(drawer.querySelectorAll("button")).find((b) => isVisible(b) && !b.disabled && /^(salvar|cadastrar|criar)$/.test(norm(b.textContent)));
    if (saveBtn) {
      saveBtn.click();
      saveTrash(loadTrash().filter((x) => x.code !== item.code));
      injectTrashButton();
      if (window.VoithUpgrade && window.VoithUpgrade.pushTimelineEvent) {
        window.VoithUpgrade.pushTimelineEvent(item.code, "edit", "Restaurado da Lixeira", "Registro recuperado do backup de 30 dias.");
      }
      toast(`\u2713 ${item.code} restaurado para o Invent\u00e1rio!`, "success");
    } else {
      toast(`Dados de ${item.code} preenchidos. Confira e clique em Salvar.`, "info");
    }
  };

  const openTrashModal = () => {
    const old = document.getElementById("vu-trash-modal");
    if (old) old.remove();

    const ov = document.createElement("div");
    ov.id = "vu-trash-modal";
    ov.style.cssText = "position:fixed;inset:0;z-index:2147482860;background:rgba(15,23,42,.66);display:flex;align-items:center;justify-content:center;padding:14px;font-family:system-ui,-apple-system,sans-serif;";

    const draw = () => {
      const items = loadTrash();
      ov.innerHTML =
        `<div style="width:min(760px,96vw);max-height:88vh;background:#ffffff;color:#0f172a;border-radius:16px;overflow:hidden;box-shadow:0 26px 68px rgba(0,0,0,.48);display:flex;flex-direction:column;">` +
          `<div style="background:linear-gradient(90deg,#7f1d1d,#b91c1c);color:#fff;padding:14px 18px;display:flex;justify-content:space-between;align-items:center;gap:10px;">` +
            `<div>` +
              `<div style="font-size:15.5px;font-weight:800;">Lixeira de Instrumentos (${items.length})</div>` +
              `<div style="font-size:12px;color:#fecaca;">Registros exclu\u00eddos ficam protegidos aqui por ${TRASH_DAYS} dias para restaura\u00e7\u00e3o em 1 clique.</div>` +
            `</div>` +
            `<button type="button" id="vu-tr-close" style="width:32px;height:32px;border-radius:8px;border:1px solid rgba(255,255,255,.35);background:rgba(255,255,255,.15);color:#fff;font-size:18px;cursor:pointer;">&times;</button>` +
          `</div>` +
          `<div style="padding:15px 18px;overflow-y:auto;display:grid;gap:9px;flex:1;">` +
            (items.length
              ? items.map((it) => {
                  const daysLeft = Math.max(1, Math.ceil(((it.expiresAt || Date.now()) - Date.now()) / 86400000));
                  const delDate = new Date(it.deletedAt || Date.now()).toLocaleDateString("pt-BR");
                  return (
                    `<div style="padding:11px 13px;border-radius:11px;border:1px solid #cbd5e1;display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;">` +
                      `<div style="min-width:220px;flex:1;">` +
                        `<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">` +
                          `<strong style="font-size:13.5px;color:#004899;">${escHtml(it.code)}</strong>` +
                          `<span style="font-size:12.5px;font-weight:700;">${escHtml(it.desc || "Sem descri\u00e7\u00e3o")}</span>` +
                          `<span style="padding:2px 7px;border-radius:999px;background:#fef3c7;color:#92400e;font-size:10.5px;font-weight:800;">Expira em ${daysLeft}d</span>` +
                        `</div>` +
                        `<div style="font-size:11.5px;color:#64748b;margin-top:3px;">` +
                          `Exclu\u00eddo em ${delDate} &bull; Setor: ${escHtml(it.setor || "-")} &bull; Local: ${escHtml(it.local || "-")} &bull; Validade: ${escHtml(it.validade || "-")}` +
                        `</div>` +
                      `</div>` +
                      `<div style="display:flex;gap:6px;">` +
                        `<button type="button" data-tr-restore="${escHtml(it.code)}" style="padding:6px 11px;border-radius:8px;border:none;background:#16a34a;color:#fff;font-size:11.5px;font-weight:800;cursor:pointer;">Restaurar</button>` +
                        `<button type="button" data-tr-purge="${escHtml(it.code)}" style="padding:6px 9px;border-radius:8px;border:1px solid #fca5a5;background:transparent;color:#dc2626;font-size:11.5px;font-weight:700;cursor:pointer;">Apagar</button>` +
                      `</div>` +
                    `</div>`
                  );
                }).join("")
              : `<div style="padding:28px;text-align:center;color:#64748b;font-size:13px;font-weight:600;">A Lixeira est\u00e1 vazia. Qualquer instrumento exclu\u00eddo aparecer\u00e1 aqui por ${TRASH_DAYS} dias.</div>`) +
          `</div>` +
          `<div style="padding:11px 18px;border-top:1px solid #e2e8f0;display:flex;justify-content:space-between;align-items:center;">` +
            (items.length ? `<button type="button" id="vu-tr-empty" style="padding:6px 11px;border-radius:8px;border:1px solid #fca5a5;background:transparent;color:#dc2626;font-size:11.5px;font-weight:700;cursor:pointer;">Esvaziar Lixeira</button>` : `<span></span>`) +
            `<button type="button" id="vu-tr-ok" style="padding:7px 14px;border-radius:8px;border:1px solid #cbd5e1;background:transparent;color:inherit;font-weight:700;font-size:12px;cursor:pointer;">Fechar</button>` +
          `</div>` +
        `</div>`;

      ov.querySelector("#vu-tr-close").onclick = () => ov.remove();
      ov.querySelector("#vu-tr-ok").onclick = () => ov.remove();
      const emptyBtn = ov.querySelector("#vu-tr-empty");
      if (emptyBtn) emptyBtn.onclick = () => { saveTrash([]); injectTrashButton(); draw(); };

      ov.querySelectorAll("[data-tr-restore]").forEach((b) => {
        b.onclick = () => {
          const item = items.find((x) => x.code === b.getAttribute("data-tr-restore"));
          if (item) restoreFromTrash(item);
        };
      });
      ov.querySelectorAll("[data-tr-purge]").forEach((b) => {
        b.onclick = () => {
          const c = b.getAttribute("data-tr-purge");
          saveTrash(items.filter((x) => x.code !== c));
          injectTrashButton();
          draw();
        };
      });
    };

    document.body.appendChild(ov);
    ov.onclick = (ev) => { if (ev.target === ov) ov.remove(); };
    draw();
  };

  const injectTrashButton = () => {
    const existing = document.getElementById("vu-trash-btn");
    const anchor = document.getElementById("vu-saneamento-btn") || Array.from(document.querySelectorAll("button")).find((b) => isVisible(b) && !b.closest("[id^='vu-']") && norm(b.textContent) === "pdf iso");
    if (!anchor || !anchor.parentElement) {
      if (existing) existing.remove();
      return;
    }
    const count = loadTrash().length;
    let btn = existing;
    if (!btn || !anchor.parentElement.contains(btn)) {
      if (btn) btn.remove();
      btn = document.createElement("button");
      btn.id = "vu-trash-btn";
      btn.type = "button";
      btn.title = "Lixeira com restaura\u00e7\u00e3o de 30 dias (Soft Delete)";
      btn.onclick = openTrashModal;
      anchor.insertAdjacentElement("afterend", btn);
    }
    const sig = String(count);
    if (btn.dataset.vuSig === sig) return;
    btn.dataset.vuSig = sig;
    btn.style.cssText =
      `display:inline-flex;align-items:center;gap:5px;padding:6px 10px;border-radius:10px;font-size:12px;font-weight:800;cursor:pointer;white-space:nowrap;` +
      `border:1px solid ${count ? "#fca5a5" : "#cbd5e1"};background:${count ? "#fef2f2" : "#ffffff"};color:${count ? "#b91c1c" : "#475569"};`;
    btn.innerHTML = `<span>Lixeira</span>${count ? `<span style="padding:1px 6px;border-radius:999px;background:#dc2626;color:#fff;font-size:10.5px;">${count}</span>` : ""}`;
  };

  /* -------------------- 3. CARDS DE 1 TOQUE NO CELULAR -------------------- */
  const syncMobileCardsMode = () => {
    const isMobile = window.innerWidth <= 768;
    const savedPref = localStorage.getItem(MOBILE_CARDS_KEY);
    const enabled = savedPref === null ? true : savedPref === "1";
    document.body.classList.toggle("vu-mobile-cards", isMobile && enabled);

    const existing = document.getElementById("vu-mob-card-toggle");
    const mainTable = Array.from(document.querySelectorAll("table")).find((tb) => isVisible(tb) && !tb.closest("[id^='vu-']"));
    if (!isMobile || !mainTable) {
      if (existing) existing.remove();
      return;
    }

    if (!existing || !existing.isConnected) {
      const bar = document.createElement("div");
      bar.id = "vu-mob-card-toggle";
      bar.style.cssText = "display:flex;justify-content:flex-end;align-items:center;gap:6px;margin:6px 0 8px;font-family:system-ui,-apple-system,sans-serif;";
      bar.innerHTML =
        `<button type="button" id="vu-mob-toggle-btn" style="padding:5px 11px;border-radius:999px;border:1px solid #004899;background:${enabled ? "#004899" : "#ffffff"};color:${enabled ? "#ffffff" : "#004899"};font-size:11.5px;font-weight:800;cursor:pointer;">` +
          `${enabled ? "\u2713 Cart\u00f5es 1-Toque" : "Mudar p/ Cart\u00f5es"}` +
        `</button>`;
      bar.querySelector("#vu-mob-toggle-btn").onclick = () => {
        const next = !document.body.classList.contains("vu-mobile-cards");
        localStorage.setItem(MOBILE_CARDS_KEY, next ? "1" : "0");
        bar.remove();
        syncMobileCardsMode();
      };
      const wrap = mainTable.parentElement;
      if (wrap && wrap.parentElement) wrap.parentElement.insertBefore(bar, wrap);
    }
  };

  /* -------------------- 4. COMMAND CENTER: PREVISAO 6 MESES + RANKING DE REPAROS -------------------- */
  const isCommandCenterScreen = () => {
    if (document.getElementById("vu-family-bar") || document.getElementById("vu-custody-reason-bar") || document.getElementById("vu-lost-subbar")) return false;
    const hasPerPage = Array.from(document.querySelectorAll("span, div")).some((el) => isVisible(el) && el.children.length === 0 && /^por pagina/i.test(norm(el.textContent)));
    if (hasPerPage) return false;
    return Array.from(document.querySelectorAll("h1, h2, h3, div, p")).some((el) => {
      if (!isVisible(el) || el.closest("[id^='vu-']")) return false;
      const t = String(el.textContent || "");
      return t.length < 120 && /(command center|monitoramento de frota|saude metrologica|visao geral)/i.test(norm(t));
    });
  };

  const jumpToInventoryMonth = async (ym) => {
    const invNav = Array.from(document.querySelectorAll("aside button, aside a, nav button, nav a, footer button, button")).find((b) =>
      isVisible(b) && !b.closest("[id^='vu-']") && norm(b.textContent).startsWith("inventario")
    );
    if (invNav) { invNav.click(); await sleep(340); }

    // Abre o painel "Filtros" se o seletor de mes estiver oculto
    let monthSel = Array.from(document.querySelectorAll("select")).find((s) =>
      isVisible(s) && Array.from(s.options || []).some((o) => String(o.value || "").includes(ym))
    );
    if (!monthSel) {
      const fBtn = Array.from(document.querySelectorAll("button")).find((b) => isVisible(b) && norm(b.textContent).startsWith("filtros"));
      if (fBtn) { fBtn.click(); await sleep(220); }
      monthSel = Array.from(document.querySelectorAll("select")).find((s) =>
        Array.from(s.options || []).some((o) => String(o.value || "").includes(ym))
      );
    }
    if (monthSel) {
      const opt = Array.from(monthSel.options || []).find((o) => String(o.value || "").includes(ym));
      if (opt) {
        monthSel.value = opt.value;
        monthSel.dispatchEvent(new Event("change", { bubbles: true }));
        toast(`Invent\u00e1rio filtrado para vencimentos em ${opt.textContent}.`, "info");
      }
    }
  };

  const alignAnalyticsToNativeCards = (wrap) => {
    const main = document.querySelector("main") || document.body;
    const refBlocks = Array.from(main.querySelectorAll("div")).filter((el) => {
      if (el === wrap || el.contains(wrap) || wrap.contains(el)) return false;
      if (!isVisible(el) || el.closest("[id^='vu-']")) return false;
      const r = el.getBoundingClientRect();
      const mr = main.getBoundingClientRect();
      return r.width >= 320 && r.width < mr.width - 24 && r.height >= 120 && r.top < wrap.getBoundingClientRect().top + 10;
    });

    if (refBlocks.length) {
      // Escolhe o container mais largo que envolve as duas colunas de cards acima
      refBlocks.sort((a, b) => b.getBoundingClientRect().width - a.getBoundingClientRect().width);
      const ref = refBlocks[0];
      const rr = ref.getBoundingClientRect();
      wrap.style.maxWidth = Math.round(rr.width) + "px";
      wrap.style.marginLeft = "auto";
      wrap.style.marginRight = "auto";
    } else {
      wrap.style.maxWidth = "1280px";
      wrap.style.marginLeft = "auto";
      wrap.style.marginRight = "auto";
    }
  };

  const renderCommandCenterAnalytics = () => {
    const existing = document.getElementById("vu-cc-analytics");
    if (!isCommandCenterScreen()) {
      if (existing) existing.remove();
      return;
    }

    const fleet = getFleetArray();
    if (!fleet.length) return;

    const now = new Date();
    const monthNames = ["Jan", "Fev", "Mar", "Abr", "Mai", "Jun", "Jul", "Ago", "Set", "Out", "Nov", "Dez"];
    const buckets = [];
    for (let i = 0; i < 6; i++) {
      const dt = new Date(now.getFullYear(), now.getMonth() + i, 1);
      const ym = `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, "0")}`;
      buckets.push({ ym, label: `${monthNames[dt.getMonth()]}/${String(dt.getFullYear()).slice(-2)}`, count: 0 });
    }
    const bucketMap = new Map(buckets.map((b) => [b.ym, b]));
    let overdueCount = 0;
    const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();

    fleet.forEach((it) => {
      if (!it.dateInfo) return;
      if (it.dateInfo.date.getTime() < todayStart) overdueCount++;
      const b = bucketMap.get(it.dateInfo.ym);
      if (b) b.count++;
    });

    const maxCount = Math.max(1, ...buckets.map((b) => b.count));

    const repairByCode = new Map();
    const repairBySector = new Map();
    const fleetByCode = new Map(fleet.map((f) => [f.code, f]));

    const addRepair = (code) => {
      const c = String(code || "").toUpperCase();
      if (!c) return;
      repairByCode.set(c, (repairByCode.get(c) || 0) + 1);
      const ref = fleetByCode.get(c);
      if (ref && ref.setor) repairBySector.set(ref.setor, (repairBySector.get(ref.setor) || 0) + 1);
    };

    try {
      const tl = JSON.parse(localStorage.getItem(TIMELINE_KEY) || "{}");
      Object.entries(tl).forEach(([code, evs]) => {
        if (!Array.isArray(evs)) return;
        evs.forEach((e) => {
          if (e && (e.kind === "reparo" || /reparo|manutenc|defeito/i.test(norm((e.title || "") + " " + (e.detail || ""))))) {
            addRepair(code);
          }
        });
      });
    } catch (_) {}

    const custodyArr = (window.VoithCore && window.VoithCore.cache && window.VoithCore.cache.custody) || [];
    custodyArr.forEach((o) => {
      const mot = norm((o && (o.motivo || o.reason || o.obs)) || "");
      if (/reparo|manutenc|defeito|consert/.test(mot)) {
        const c = String(o.code || o.codigo || o.instrument_code || "").trim().toUpperCase();
        if (c) addRepair(c);
      }
    });

    fleet.forEach((it) => {
      if (/reparo|manutenc|defeito|danific/.test(norm(it.obs))) addRepair(it.code);
    });

    const topItems = Array.from(repairByCode.entries()).sort((a, b) => b[1] - a[1]).slice(0, 5);
    const topSectors = Array.from(repairBySector.entries()).sort((a, b) => b[1] - a[1]).slice(0, 4);

    const sig = `v2|${fleet.length}|${overdueCount}|${buckets.map((b) => b.count).join(",")}|${topItems.map((x) => x.join(":")).join(",")}`;
    if (existing && existing.dataset.vuSig === sig) {
      alignAnalyticsToNativeCards(existing);
      return;
    }

    const host = document.querySelector("main") || document.body;
    const footerInMain = Array.from(host.children).find((ch) => ch.tagName === "FOOTER");
    let wrap = existing;
    if (!wrap) {
      wrap = document.createElement("section");
      wrap.id = "vu-cc-analytics";
      wrap.style.cssText = "display:grid;grid-template-columns:repeat(auto-fit,minmax(300px,1fr));gap:16px;padding:0;font-family:Inter,system-ui,-apple-system,sans-serif;";
      if (footerInMain) host.insertBefore(wrap, footerInMain);
      else host.appendChild(wrap);
    }
    wrap.dataset.vuSig = sig;

    const total6m = buckets.reduce((acc, b) => acc + b.count, 0);

    wrap.innerHTML =
      `<div class="vu-cc-card" style="display:grid;gap:12px;">` +
        `<div style="display:flex;justify-content:space-between;align-items:flex-start;gap:10px;flex-wrap:wrap;">` +
          `<div>` +
            `<div class="vu-cc-kicker">Planejamento Metrol\u00f3gico</div>` +
            `<div class="vu-cc-title">Previs\u00e3o de Calibra\u00e7\u00f5es (Pr\u00f3ximos 6 Meses)</div>` +
          `</div>` +
          `<div style="display:flex;gap:6px;flex-wrap:wrap;">` +
            `<span class="vu-cc-pill-blue">6 meses: ${total6m}</span>` +
            (overdueCount ? `<span class="vu-cc-pill-red">Vencidos: ${overdueCount}</span>` : "") +
          `</div>` +
        `</div>` +
        `<div style="display:grid;grid-template-columns:repeat(6,1fr);gap:8px;align-items:end;height:142px;padding-top:14px;">` +
          buckets.map((b, idx) => {
            const pct = Math.max(8, Math.round((b.count / maxCount) * 100));
            const barColor = idx === 0 ? "linear-gradient(180deg,#009fe3,#004899)" : "linear-gradient(180deg,#38bdf8,#0284c7)";
            return (
              `<button type="button" data-cc-ym="${b.ym}" title="Ver ${b.count} instrumento(s) vencendo em ${b.label}" style="display:flex;flex-direction:column;align-items:center;justify-content:flex-end;height:100%;border:none;background:transparent;cursor:pointer;padding:0;gap:5px;">` +
                `<span class="vu-cc-bar-num">${b.count}</span>` +
                `<div style="width:100%;max-width:42px;height:${pct}%;min-height:8px;border-radius:7px 7px 3px 3px;background:${b.count ? barColor : "rgba(148,163,184,.28)"};transition:height .25s;"></div>` +
                `<span class="vu-cc-bar-lbl">${b.label}</span>` +
              `</button>`
            );
          }).join("") +
        `</div>` +
        `<div class="vu-cc-hint">Clique em qualquer m\u00eas acima para abrir o Invent\u00e1rio j\u00e1 filtrado nele.</div>` +
      `</div>` +
      `<div class="vu-cc-card" style="display:grid;gap:12px;align-content:start;">` +
        `<div>` +
          `<div class="vu-cc-kicker vu-cc-kicker-red">Confiabilidade &amp; Manuten\u00e7\u00e3o</div>` +
          `<div class="vu-cc-title">Ranking de Reparos Recorrentes</div>` +
        `</div>` +
        (topItems.length
          ? `<div style="display:grid;gap:7px;">` +
              topItems.map(([code, cnt], idx) => {
                const ref = fleetByCode.get(code);
                return (
                  `<div class="vu-cc-row">` +
                    `<div style="min-width:0;">` +
                      `<span style="font-weight:800;opacity:.65;margin-right:6px;">#${idx + 1}</span>` +
                      `<span class="vu-cc-code">${escHtml(code)}</span>` +
                      (ref && ref.desc ? ` <span class="vu-cc-desc">\u2014 ${escHtml(ref.desc)}</span>` : "") +
                    `</div>` +
                    `<span class="vu-cc-pill-red" style="${cnt >= 2 ? "background:#dc2626 !important;color:#fff !important;border-color:#dc2626 !important;" : ""}">${cnt}x reparo</span>` +
                  `</div>`
                );
              }).join("") +
            `</div>`
          : `<div class="vu-cc-empty">Nenhum reparo recorrente computado ainda. Envios para reparo na Cautela e registros na Linha do Tempo alimentam este ranking automaticamente.</div>`) +
        (topSectors.length
          ? `<div class="vu-cc-sec-wrap">` +
              `<span class="vu-cc-hint" style="font-weight:800;width:100%;">Setores com mais ocorr\u00eancias:</span>` +
              topSectors.map(([sec, cnt]) =>
                `<span class="vu-cc-sec-pill">${escHtml(sec)} (${cnt})</span>`
              ).join("") +
            `</div>`
          : "") +
      `</div>`;

    wrap.querySelectorAll("[data-cc-ym]").forEach((btn) => {
      btn.onclick = () => jumpToInventoryMonth(btn.getAttribute("data-cc-ym"));
    });

    alignAnalyticsToNativeCards(wrap);
  };

  /* -------------------- 5. MODO VISAO POR IA OPCIONAL (GEMINI) NO LER IMAGEM -------------------- */
  const blobToBase64 = (blob) => new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const s = String(reader.result || "");
      const idx = s.indexOf(",");
      resolve(idx >= 0 ? s.slice(idx + 1) : s);
    };
    reader.onerror = () => reject(new Error("Falha ao ler imagem."));
    reader.readAsDataURL(blob);
  });

  const extractWithGeminiVision = async (blob, apiKey, onStatus) => {
    const cleanKey = String(apiKey || "").trim();
    const isVertexKey = /^AQ\./i.test(cleanKey);
    onStatus(isVertexKey ? "Enviando imagem para Vis\u00e3o por IA (Vertex AI)..." : "Enviando imagem para Vis\u00e3o por IA (Gemini)...");
    const b64 = await blobToBase64(blob);
    const mime = blob.type || "image/jpeg";
    const prompt =
      "Extraia TODOS os instrumentos de metrologia desta imagem (tabela Excel, listagem Voith ou foto).\n" +
      "Retorne APENAS linhas separadas por TAB (TSV), sem cabe\u00e7alho, sem markdown e sem explica\u00e7\u00f5es, exatamente nesta ordem de 8 colunas:\n" +
      "CODIGO\tDESCRICAO\tVALIDADE_DD_MM_AAAA\tCENTRO_CUSTO\tSETOR\tRESPONSAVEL\tFAIXA_INICIAL\tFAIXA_FINAL\n" +
      "Regras: preserve exatamente os c\u00f3digos (ex: AC424767), acentos corretos em portugu\u00eas (Paqu\u00edmetro Universal, Ferrovi\u00e1ria), datas em DD/MM/AAAA, e deixe vazio se alguma coluna n\u00e3o existir na imagem.";

    const models = isVertexKey
      ? ["gemini-2.5-flash", "gemini-2.5-flash-lite", "gemini-2.0-flash"]
      : ["gemini-2.5-flash", "gemini-2.0-flash"];
    let lastErr = "Erro desconhecido na API Gemini.";

    for (let i = 0; i < models.length; i++) {
      const model = models[i];
      const url = isVertexKey
        ? `https://aiplatform.googleapis.com/v1/publishers/google/models/${model}:generateContent?key=${encodeURIComponent(cleanKey)}`
        : `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(cleanKey)}`;

      let res;
      try {
        res = await fetch(url, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            contents: [{
              role: "user",
              parts: [
                { text: prompt },
                { inlineData: { mimeType: mime, data: b64 } }
              ]
            }],
            generationConfig: { temperature: 0.1 }
          })
        });
      } catch (netErr) {
        if (isVertexKey) {
          throw new Error("Chave AQ. (Vertex AI) bloqueada por seguran\u00e7a do navegador (CORS). Gere uma chave padr\u00e3o (AIza...) em aistudio.google.com/apikey.");
        }
        throw netErr;
      }

      if (!res.ok) {
        let detail = `HTTP ${res.status}`;
        try {
          const j = await res.json();
          if (j && j.error && j.error.message) detail = j.error.message;
        } catch (_) {}
        lastErr = detail;
        if ((res.status === 404 || res.status === 400) && i < models.length - 1) continue;
        throw new Error(detail);
      }

      const json = await res.json();
      const raw = json && json.candidates && json.candidates[0] && json.candidates[0].content && json.candidates[0].content.parts
        ? json.candidates[0].content.parts.map((p) => p.text || "").join("\n")
        : "";
      const cleaned = raw.replace(/^```[a-z]*\s*/i, "").replace(/```\s*$/i, "").trim();
      if (cleaned) return cleaned;
      throw new Error("A IA n\u00e3o retornou linhas leg\u00edveis para esta imagem.");
    }
    throw new Error(lastErr);
  };

  const enhanceImageModalWithGeminiAI = () => {
    const modal = document.getElementById("vu-img-modal");
    if (!modal || modal.querySelector("#vu-ai-vision-bar")) return;

    const dropZone = modal.querySelector("#vu-img-drop");
    const fileInp = modal.querySelector("#vu-img-file");
    const rawTxt = modal.querySelector("#vu-img-raw");
    const parseBtn = modal.querySelector("#vu-img-parse-txt");
    const statusEl = modal.querySelector("#vu-img-status");
    if (!dropZone || !fileInp || !rawTxt || !parseBtn) return;

    const savedKey = localStorage.getItem(GEMINI_KEY_STORAGE) || "";
    const savedOn = localStorage.getItem(GEMINI_ON_STORAGE) === "1" && Boolean(savedKey);

    const aiBar = document.createElement("div");
    aiBar.id = "vu-ai-vision-bar";
    aiBar.style.cssText = "padding:10px 12px;border-radius:11px;border:1px solid #bae6fd;background:#f0f9ff;display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;font-size:12px;";
    aiBar.innerHTML =
      `<label style="display:inline-flex;align-items:center;gap:8px;cursor:pointer;font-weight:800;color:#0369a1;">` +
        `<input type="checkbox" id="vu-ai-toggle" ${savedOn ? "checked" : ""} style="width:16px;height:16px;accent-color:#0284c7;cursor:pointer;">` +
        `<span>Modo Vis\u00e3o por IA (Gemini \u2014 ideal p/ fotos de celular)</span>` +
      `</label>` +
      `<div style="display:flex;align-items:center;gap:6px;flex:1;min-width:220px;justify-content:flex-end;">` +
        `<input id="vu-ai-key" type="password" value="${escHtml(savedKey)}" placeholder="Chave API Google AI Studio (opcional)..." style="flex:1;max-width:260px;padding:5px 9px;border-radius:8px;border:1px solid #7dd3fc;font-size:11.5px;background:#fff;color:#0f172a;">` +
        `<button type="button" id="vu-ai-save-key" style="padding:5px 10px;border-radius:8px;border:none;background:#0284c7;color:#fff;font-size:11.5px;font-weight:800;cursor:pointer;white-space:nowrap;">Salvar Chave</button>` +
      `</div>`;

    const gridRow = dropZone.parentElement;
    if (gridRow && gridRow.parentElement) gridRow.parentElement.insertBefore(aiBar, gridRow);

    const toggleEl = aiBar.querySelector("#vu-ai-toggle");
    const keyEl = aiBar.querySelector("#vu-ai-key");
    const saveKeyBtn = aiBar.querySelector("#vu-ai-save-key"); keyEl.addEventListener("paste", (ev) => ev.stopPropagation());

    const persistAiSettings = () => {
      const k = String(keyEl.value || "").trim();
      if (k) localStorage.setItem(GEMINI_KEY_STORAGE, k);
      else localStorage.removeItem(GEMINI_KEY_STORAGE);
      localStorage.setItem(GEMINI_ON_STORAGE, toggleEl.checked && k ? "1" : "0");
    };

    toggleEl.onchange = () => {
      if (toggleEl.checked && !String(keyEl.value || "").trim()) {
        keyEl.focus();
        if (statusEl) {
          statusEl.style.color = "#b45309";
          statusEl.textContent = "Cole sua chave gratuita do Google AI Studio acima e clique em Salvar Chave.";
        }
      }
      persistAiSettings();
    };
    saveKeyBtn.onclick = () => {
      persistAiSettings();
      if (String(keyEl.value || "").trim()) {
        toggleEl.checked = true;
        persistAiSettings();
        toast("Chave Gemini Vision salva neste dispositivo!", "success");
      } else {
        toggleEl.checked = false;
        persistAiSettings();
        toast("Chave removida. Usando OCR local offline.", "info");
      }
    };

    const isAiReady = () => Boolean(toggleEl.checked && String(keyEl.value || "").trim());

    const runAiOnBlob = async (blob) => {
      try {
        if (statusEl) statusEl.style.color = "#0284c7";
        const tsv = await extractWithGeminiVision(blob, String(keyEl.value || "").trim(), (m) => {
          if (statusEl) statusEl.textContent = m;
        });
        rawTxt.value = tsv;
        rawTxt.dispatchEvent(new Event("input", { bubbles: true }));
        parseBtn.click();
        if (statusEl) {
          statusEl.style.color = "#15803d";
          statusEl.textContent = "\u2713 Leitura conclu\u00edda via Vis\u00e3o por IA (Gemini)! Revise os itens abaixo.";
        }
      } catch (err) {
        if (statusEl) {
          statusEl.style.color = "#dc2626";
          statusEl.textContent = "Erro na Vis\u00e3o por IA: " + (err && err.message ? err.message : err) + " (desmarque para usar OCR offline).";
        }
      }
    };

    // Intercepta arquivo, drag-and-drop e colar imagem somente quando o Modo IA estiver ativo
    fileInp.addEventListener("change", (ev) => {
      if (!isAiReady()) return;
      const f = fileInp.files && fileInp.files[0];
      if (!f) return;
      ev.stopImmediatePropagation();
      runAiOnBlob(f);
    }, true);

    dropZone.addEventListener("drop", (ev) => {
      if (!isAiReady()) return;
      const f = ev.dataTransfer && ev.dataTransfer.files && ev.dataTransfer.files[0];
      if (!f) return;
      ev.preventDefault();
      ev.stopImmediatePropagation();
      dropZone.style.background = "#eff6ff";
      runAiOnBlob(f);
    }, true);

    const onAiPaste = (ev) => {
      if (!modal.isConnected) {
        document.removeEventListener("paste", onAiPaste, true);
        return;
      }
      if (!isAiReady()) return;
      const cb = ev.clipboardData;
      if (!cb || String(cb.getData("text/plain") || "").trim()) return;
      const items = cb.items;
      if (!items) return;
      for (let i = 0; i < items.length; i++) {
        if (items[i].type && items[i].type.startsWith("image/")) {
          ev.preventDefault();
          ev.stopImmediatePropagation();
          const blob = items[i].getAsFile();
          if (blob) runAiOnBlob(blob);
          return;
        }
      }
    };
    document.addEventListener("paste", onAiPaste, true);
  };

  /* -------------------- CICLO UNIFICADO NO MOTOR CORE -------------------- */
  const runPass = () => {
    renderSkeletonIfLoading();
    injectTrashButton();
    syncMobileCardsMode();
    renderCommandCenterAnalytics();
    enhanceImageModalWithGeminiAI();
  };

  const boot = () => {
    ensureNextGenStyles();
    runPass();
    if (window.VoithCore && typeof window.VoithCore.onDomChange === "function") {
      window.VoithCore.onDomChange(runPass);
    } else {
      const obs = new MutationObserver(() => runPass());
      obs.observe(document.body, { childList: true, subtree: true });
    }
    document.addEventListener("click", () => setTimeout(runPass, 90), true);
    window.addEventListener("resize", () => setTimeout(syncMobileCardsMode, 120));
    window.addEventListener("hashchange", () => setTimeout(runPass, 140));
  };

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot);
  else boot();

  window.VoithUpgrade = Object.assign({}, window.VoithUpgrade || {}, {
    openTrashModal
  });
})();
/* VOITH_NEXTGEN_SUITE_V1_END */

/* VOITH_EXECUTIVE_THEME_V1_START */
(() => {
  "use strict";

  const ensureCorporateFont = () => {
    if (document.getElementById("vu-voith-font")) return;
    const link = document.createElement("link");
    link.id = "vu-voith-font";
    link.rel = "stylesheet";
    link.href = "https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700;800&display=swap";
    (document.head || document.documentElement).appendChild(link);
  };

  const ensureTopAccentBar = () => {
    if (document.getElementById("vu-exec-topstripe")) return;
    const bar = document.createElement("div");
    bar.id = "vu-exec-topstripe";
    bar.setAttribute("aria-hidden", "true");
    bar.style.cssText =
      "position:fixed;top:0;left:0;right:0;height:3px;z-index:2147483400;pointer-events:none;" +
      "background:linear-gradient(90deg,#001d52 0%,#004899 58%,#009fe3 100%);";
    document.body.appendChild(bar);
  };

  const ensureExecutiveStyles = () => {
    const old = document.getElementById("vu-executive-theme-css");
    if (old) old.remove();

    const st = document.createElement("style");
    st.id = "vu-executive-theme-css";
    st.textContent = `
      :root {
        --voith-navy: #002466;
        --voith-blue: #004899;
        --voith-blue-hover: #003a7a;
        --voith-cyan: #009fe3;
        --voith-canvas: #f2f5fa;
        --voith-surface: #ffffff;
        --voith-surface-2: #f8fafc;
        --voith-border: #dce4f0;
        --voith-border-strong: #c3d1e6;
        --voith-text: #0f172a;
        --voith-muted: #52637a;
        --voith-shadow-sm: 0 1px 2px rgba(0, 36, 102, 0.04), 0 3px 10px -2px rgba(0, 36, 102, 0.05);
      }

      html.vu-dark,
      html.dark,
      body.dark {
        --voith-canvas: #080f1e;
        --voith-surface: #0f1a2e;
        --voith-surface-2: #15233b;
        --voith-border: #1e2f4d;
        --voith-border-strong: #2c436b;
        --voith-text: #f1f5f9;
        --voith-muted: #94a3b8;
        --voith-shadow-sm: 0 2px 8px rgba(0, 0, 0, 0.35);
      }

      body {
        font-family: "Inter", system-ui, -apple-system, "Segoe UI", Roboto, sans-serif !important;
        -webkit-font-smoothing: antialiased;
        -moz-osx-font-smoothing: grayscale;
        text-rendering: optimizeLegibility;
      }

      html:not(.vu-dark):not(.dark) body {
        background-color: var(--voith-canvas) !important;
        color: var(--voith-text);
      }

      html.vu-dark body,
      html.dark body,
      body.dark {
        background-color: var(--voith-canvas) !important;
        color: var(--voith-text);
      }

      /* Alinhamento tabular perfeito para codigos, datas, faixas e KPIs */
      table, th, td,
      #vu-top-count-badge,
      .vu-cc-bar-num,
      .vu-exec-num {
        font-variant-numeric: tabular-nums !important;
      }

      /* Cabecalho principal */
      html:not(.vu-dark):not(.dark) header {
        background: rgba(255, 255, 255, 0.94) !important;
        backdrop-filter: blur(10px);
        -webkit-backdrop-filter: blur(10px);
        border-bottom: 1px solid var(--voith-border) !important;
        box-shadow: 0 1px 3px rgba(0, 36, 102, 0.04);
      }
      html.vu-dark header,
      html.dark header,
      body.dark header {
        background: rgba(12, 22, 41, 0.94) !important;
        backdrop-filter: blur(10px);
        -webkit-backdrop-filter: blur(10px);
        border-bottom: 1px solid var(--voith-border) !important;
        color: #f1f5f9 !important;
      }

      /* Correcao completa do Modo Escuro nos cards nativos, barra de busca, botoes do topo e rodape */
      html.vu-dark main .bg-white,
      html.dark main .bg-white,
      body.dark main .bg-white {
        background-color: var(--voith-surface) !important;
        border-color: var(--voith-border) !important;
        color: #f1f5f9 !important;
      }

      html.vu-dark main .bg-white .bg-white,
      html.dark main .bg-white .bg-white,
      body.dark main .bg-white .bg-white,
      html.vu-dark main .bg-slate-50,
      html.dark main .bg-slate-50,
      body.dark main .bg-slate-50,
      html.vu-dark main .bg-gray-50,
      html.dark main .bg-gray-50,
      body.dark main .bg-gray-50,
      html.vu-dark main .bg-slate-100,
      html.dark main .bg-slate-100,
      body.dark main .bg-slate-100 {
        background-color: var(--voith-surface-2) !important;
        border-color: #243759 !important;
        color: #f1f5f9 !important;
      }

      html.vu-dark main .border-slate-200,
      html.dark main .border-slate-200,
      body.dark main .border-slate-200,
      html.vu-dark main .border-slate-100,
      html.dark main .border-slate-100,
      body.dark main .border-slate-100,
      html.vu-dark main .border-gray-200,
      html.dark main .border-gray-200,
      body.dark main .border-gray-200 {
        border-color: var(--voith-border) !important;
      }

      html.vu-dark main .text-slate-900,
      html.dark main .text-slate-900,
      body.dark main .text-slate-900,
      html.vu-dark main .text-slate-800,
      html.dark main .text-slate-800,
      body.dark main .text-slate-800,
      html.vu-dark main .text-gray-900,
      html.dark main .text-gray-900,
      body.dark main .text-gray-900,
      html.vu-dark main .text-gray-800,
      html.dark main .text-gray-800,
      body.dark main .text-gray-800 {
        color: #f1f5f9 !important;
      }

      html.vu-dark main .text-slate-700,
      html.dark main .text-slate-700,
      body.dark main .text-slate-700,
      html.vu-dark main .text-gray-700,
      html.dark main .text-gray-700,
      body.dark main .text-gray-700 {
        color: #cbd5e1 !important;
      }

      html.vu-dark main .text-slate-600,
      html.dark main .text-slate-600,
      body.dark main .text-slate-600,
      html.vu-dark main .text-slate-500,
      html.dark main .text-slate-500,
      body.dark main .text-slate-500,
      html.vu-dark main .text-gray-500,
      html.dark main .text-gray-500,
      body.dark main .text-gray-500 {
        color: #94a3b8 !important;
      }

      /* Botoes PDF escuros dentro de cards escuros */
      html.vu-dark main button.bg-slate-900,
      html.dark main button.bg-slate-900,
      body.dark main button.bg-slate-900,
      html.vu-dark main button.bg-slate-800,
      html.dark main button.bg-slate-800,
      body.dark main button.bg-slate-800 {
        background-color: #1e3a5f !important;
        border: 1px solid #355a8a !important;
        color: #ffffff !important;
      }

      /* Barra de busca e botoes neutros no topo (Modo Escuro) */
      html.vu-dark header .bg-white,
      html.dark header .bg-white,
      body.dark header .bg-white,
      html.vu-dark header .bg-slate-50,
      html.dark header .bg-slate-50,
      body.dark header .bg-slate-50,
      html.vu-dark header .bg-slate-100,
      html.dark header .bg-slate-100,
      body.dark header .bg-slate-100,
      html.vu-dark header input,
      html.dark header input,
      body.dark header input {
        background-color: #15233b !important;
        border-color: #263a5e !important;
        color: #f1f5f9 !important;
      }

      html.vu-dark header input::placeholder,
      html.dark header input::placeholder,
      body.dark header input::placeholder {
        color: #94a3b8 !important;
      }

      /* Rodape no Modo Escuro */
      html.vu-dark footer,
      html.dark footer,
      body.dark footer {
        background-color: #0b1426 !important;
        border-top-color: var(--voith-border) !important;
        color: #94a3b8 !important;
      }
      html.vu-dark footer a,
      html.dark footer a,
      body.dark footer a,
      html.vu-dark footer button,
      html.dark footer button,
      body.dark footer button {
        color: #94a3b8 !important;
      }

      /* Botao Baixar App integrado de forma discreta na sidebar escura */
      aside #vu-menu-dl-item {
        color: #cbd5e1 !important;
        font-weight: 600 !important;
        font-size: 12.5px !important;
        padding: 7px 10px !important;
      }
      aside #vu-menu-dl-item:hover {
        background: rgba(255, 255, 255, 0.08) !important;
        color: #7dd3fc !important;
      }

      /* Cartoes e elevacao no Modo Claro */
      html:not(.vu-dark):not(.dark) main .rounded-xl,
      html:not(.vu-dark):not(.dark) main .rounded-2xl {
        border-color: var(--voith-border);
        box-shadow: var(--voith-shadow-sm);
      }

      /* Tabelas */
      table {
        border-collapse: separate;
        border-spacing: 0;
      }

      html:not(.vu-dark):not(.dark) table thead th {
        background: #eef3f9 !important;
        color: #334a6b !important;
        font-size: 11px !important;
        font-weight: 800 !important;
        letter-spacing: 0.055em !important;
        text-transform: uppercase !important;
        border-bottom: 1px solid var(--voith-border-strong) !important;
      }

      html.vu-dark table thead th,
      html.dark table thead th,
      body.dark table thead th {
        background: #13213a !important;
        color: #93b4dc !important;
        font-size: 11px !important;
        font-weight: 800 !important;
        letter-spacing: 0.055em !important;
        text-transform: uppercase !important;
        border-bottom: 1px solid var(--voith-border-strong) !important;
      }

      table tbody tr {
        transition: background-color 0.12s ease;
      }

      html:not(.vu-dark):not(.dark) table tbody tr:hover td {
        background-color: #f4f8ff !important;
      }
      html.vu-dark table tbody tr:hover td,
      html.dark table tbody tr:hover td,
      body.dark table tbody tr:hover td {
        background-color: rgba(0, 159, 227, 0.08) !important;
      }

      html:not(.vu-dark):not(.dark) table tbody td {
        border-bottom-color: #e9eff7 !important;
      }
      html.vu-dark table tbody td,
      html.dark table tbody td,
      body.dark table tbody td {
        border-bottom-color: #192844 !important;
      }

      /* Foco corporativo */
      input:not([type="checkbox"]):not([type="radio"]):focus,
      select:focus,
      textarea:focus {
        outline: none !important;
        border-color: var(--voith-blue) !important;
        box-shadow: 0 0 0 3px rgba(0, 72, 153, 0.15) !important;
      }
      html.vu-dark input:not([type="checkbox"]):not([type="radio"]):focus,
      html.vu-dark select:focus,
      html.vu-dark textarea:focus,
      html.dark input:not([type="checkbox"]):not([type="radio"]):focus,
      html.dark select:focus,
      html.dark textarea:focus {
        border-color: var(--voith-cyan) !important;
        box-shadow: 0 0 0 3px rgba(0, 159, 227, 0.22) !important;
      }

      button {
        transition: background-color 0.14s ease, border-color 0.14s ease, color 0.14s ease, box-shadow 0.14s ease, transform 0.08s ease;
      }
      button:active:not(:disabled) {
        transform: scale(0.985);
      }

      /* ==================== COMMAND CENTER ANALYTICS (CLARO + ESCURO) ==================== */
      #vu-cc-analytics {
        box-sizing: border-box !important;
        width: 100% !important;
        margin-top: 18px !important;
        margin-bottom: 24px !important;
      }
      #vu-cc-analytics .vu-cc-card {
        background: #ffffff;
        border: 1px solid #dce4f0;
        border-radius: 14px;
        padding: 18px 20px;
        box-shadow: var(--voith-shadow-sm);
        color: #0f172a;
      }
      #vu-cc-analytics .vu-cc-kicker {
        font-size: 11px;
        font-weight: 800;
        letter-spacing: 0.06em;
        text-transform: uppercase;
        color: #004899;
      }
      #vu-cc-analytics .vu-cc-kicker-red { color: #dc2626; }
      #vu-cc-analytics .vu-cc-title { font-size: 15px; font-weight: 800; color: #0f172a; margin-top: 2px; }
      #vu-cc-analytics .vu-cc-bar-num { font-size: 12px; font-weight: 800; color: #004899; }
      #vu-cc-analytics .vu-cc-bar-lbl { font-size: 11px; font-weight: 700; color: #64748b; }
      #vu-cc-analytics .vu-cc-hint { font-size: 11.5px; color: #64748b; }
      #vu-cc-analytics .vu-cc-pill-blue { padding: 3px 9px; border-radius: 999px; background: #eaf2fc; color: #003399; border: 1px solid #bfd6f6; font-size: 11px; font-weight: 800; }
      #vu-cc-analytics .vu-cc-pill-red { padding: 3px 9px; border-radius: 999px; background: #fee2e2; color: #b91c1c; border: 1px solid #fca5a5; font-size: 11px; font-weight: 800; }
      #vu-cc-analytics .vu-cc-row { display: flex; justify-content: space-between; align-items: center; gap: 8px; padding: 8px 11px; border-radius: 10px; background: #f8fafc; border: 1px solid #e2e8f0; font-size: 12px; }
      #vu-cc-analytics .vu-cc-code { font-weight: 800; color: #004899; }
      #vu-cc-analytics .vu-cc-desc { color: #475569; }
      #vu-cc-analytics .vu-cc-sec-wrap { display: flex; gap: 6px; flex-wrap: wrap; padding-top: 8px; border-top: 1px solid #e2e8f0; }
      #vu-cc-analytics .vu-cc-sec-pill { padding: 3px 9px; border-radius: 999px; background: #fff1f2; border: 1px solid #fecdd3; color: #9f1239; font-size: 11px; font-weight: 700; }
      #vu-cc-analytics .vu-cc-empty { padding: 14px; border-radius: 10px; background: #f8fafc; border: 1px dashed #cbd5e1; font-size: 12px; color: #64748b; }

      html.vu-dark #vu-cc-analytics .vu-cc-card,
      html.dark #vu-cc-analytics .vu-cc-card,
      body.dark #vu-cc-analytics .vu-cc-card {
        background: #0f1a2e !important;
        border-color: #1e2f4d !important;
        color: #f1f5f9 !important;
      }
      html.vu-dark #vu-cc-analytics .vu-cc-kicker,
      html.dark #vu-cc-analytics .vu-cc-kicker,
      body.dark #vu-cc-analytics .vu-cc-kicker { color: #38bdf8 !important; }
      html.vu-dark #vu-cc-analytics .vu-cc-kicker-red,
      html.dark #vu-cc-analytics .vu-cc-kicker-red,
      body.dark #vu-cc-analytics .vu-cc-kicker-red { color: #fb7185 !important; }
      html.vu-dark #vu-cc-analytics .vu-cc-title,
      html.dark #vu-cc-analytics .vu-cc-title,
      body.dark #vu-cc-analytics .vu-cc-title { color: #f8fafc !important; }
      html.vu-dark #vu-cc-analytics .vu-cc-bar-num,
      html.dark #vu-cc-analytics .vu-cc-bar-num,
      body.dark #vu-cc-analytics .vu-cc-bar-num { color: #7dd3fc !important; }
      html.vu-dark #vu-cc-analytics .vu-cc-bar-lbl,
      html.dark #vu-cc-analytics .vu-cc-bar-lbl,
      body.dark #vu-cc-analytics .vu-cc-bar-lbl,
      html.vu-dark #vu-cc-analytics .vu-cc-hint,
      html.dark #vu-cc-analytics .vu-cc-hint,
      body.dark #vu-cc-analytics .vu-cc-hint { color: #94a3b8 !important; }
      html.vu-dark #vu-cc-analytics .vu-cc-pill-blue,
      html.dark #vu-cc-analytics .vu-cc-pill-blue,
      body.dark #vu-cc-analytics .vu-cc-pill-blue {
        background: rgba(56, 189, 248, 0.16) !important;
        color: #7dd3fc !important;
        border-color: rgba(56, 189, 248, 0.35) !important;
      }
      html.vu-dark #vu-cc-analytics .vu-cc-pill-red,
      html.dark #vu-cc-analytics .vu-cc-pill-red,
      body.dark #vu-cc-analytics .vu-cc-pill-red {
        background: rgba(244, 63, 94, 0.18) !important;
        color: #fda4af !important;
        border-color: rgba(251, 113, 133, 0.38) !important;
      }
      html.vu-dark #vu-cc-analytics .vu-cc-row,
      html.dark #vu-cc-analytics .vu-cc-row,
      body.dark #vu-cc-analytics .vu-cc-row {
        background: #15233b !important;
        border-color: #243759 !important;
      }
      html.vu-dark #vu-cc-analytics .vu-cc-code,
      html.dark #vu-cc-analytics .vu-cc-code,
      body.dark #vu-cc-analytics .vu-cc-code { color: #7dd3fc !important; }
      html.vu-dark #vu-cc-analytics .vu-cc-desc,
      html.dark #vu-cc-analytics .vu-cc-desc,
      body.dark #vu-cc-analytics .vu-cc-desc { color: #cbd5e1 !important; }
      html.vu-dark #vu-cc-analytics .vu-cc-sec-wrap,
      html.dark #vu-cc-analytics .vu-cc-sec-wrap,
      body.dark #vu-cc-analytics .vu-cc-sec-wrap { border-top-color: #1e2f4d !important; }
      html.vu-dark #vu-cc-analytics .vu-cc-sec-pill,
      html.dark #vu-cc-analytics .vu-cc-sec-pill,
      body.dark #vu-cc-analytics .vu-cc-sec-pill {
        background: rgba(244, 63, 94, 0.16) !important;
        border-color: rgba(251, 113, 133, 0.35) !important;
        color: #fecdd3 !important;
      }
      html.vu-dark #vu-cc-analytics .vu-cc-empty,
      html.dark #vu-cc-analytics .vu-cc-empty,
      body.dark #vu-cc-analytics .vu-cc-empty {
        background: #15233b !important;
        border-color: #2c436b !important;
        color: #94a3b8 !important;
      }

      /* Harmonizacao das barras no claro */
      html:not(.vu-dark):not(.dark) #vu-family-bar > div:first-child,
      html:not(.vu-dark):not(.dark) #vu-custody-reason-bar {
        background: #ffffff !important;
        border: 1px solid var(--voith-border) !important;
        box-shadow: var(--voith-shadow-sm) !important;
      }
      html:not(.vu-dark):not(.dark) #vu-top-count-badge {
        background: #eaf2fc !important;
        border-color: #bfd6f6 !important;
        color: var(--voith-navy) !important;
      }
      html:not(.vu-dark):not(.dark) #vu-open-img-import,
      html:not(.vu-dark):not(.dark) #vu-saneamento-btn {
        background: #ffffff !important;
        border: 1px solid #c3d1e6 !important;
        color: var(--voith-navy) !important;
      }

      /* Barras de rolagem finas */
      ::-webkit-scrollbar { width: 7px; height: 7px; }
      ::-webkit-scrollbar-track { background: transparent; }
      ::-webkit-scrollbar-thumb { background: rgba(100, 116, 139, 0.34); border-radius: 999px; }
      ::-webkit-scrollbar-thumb:hover { background: rgba(0, 72, 153, 0.58); }
      html.vu-dark ::-webkit-scrollbar-thumb,
      html.dark ::-webkit-scrollbar-thumb { background: rgba(148, 163, 184, 0.28); }
    `;
    (document.head || document.documentElement).appendChild(st);
  };

  const boot = () => {
    ensureCorporateFont();
    ensureExecutiveStyles();
    if (document.body) ensureTopAccentBar();
    else document.addEventListener("DOMContentLoaded", ensureTopAccentBar, { once: true });
  };

  boot();
})();
/* VOITH_EXECUTIVE_THEME_V1_END */

/* VOITH_MISSING_UPDATES_V2_START */
(() => {
  "use strict";

  const norm = (s) => String(s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();
  const escHtml = (s) => String(s || "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

  const isVisible = (el) => {
    if (!el || !el.isConnected) return false;
    if (el.offsetParent === null && el.tagName !== "BODY" && el.tagName !== "HTML") {
      return window.getComputedStyle(el).position === "fixed";
    }
    return el.offsetWidth > 0 || el.offsetHeight > 0 || el.getClientRects().length > 0;
  };

  const addMonthsBR = (months, baseDate = new Date()) => {
    const dt = new Date(baseDate.getFullYear(), baseDate.getMonth() + Number(months || 12), baseDate.getDate());
    return `${String(dt.getDate()).padStart(2, "0")}/${String(dt.getMonth() + 1).padStart(2, "0")}/${dt.getFullYear()}`;
  };

  const setFieldVal = (el, val) => {
    if (!el) return;
    const str = String(val == null ? "" : val);
    const proto = el.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const desc = Object.getOwnPropertyDescriptor(proto, "value");
    if (desc && desc.set) desc.set.call(el, str);
    else el.value = str;
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
  };

  const toast = (msg, kind = "info") => {
    if (window.VoithUpgrade && typeof window.VoithUpgrade.showToast === "function") {
      window.VoithUpgrade.showToast(msg, kind);
    } else if (typeof window.showToast === "function") {
      window.showToast(msg, kind === "error" ? "err" : (kind === "warn" ? "warn" : "ok"));
    }
  };

  /* -------------------- 1. VALIDADE NA DEVOLUCAO DA CAUTELA (SO AGUARDANDO CALIBRACAO) -------------------- */
  const getCustodyTargetItems = () => {
    const db = window.VoithDB && window.VoithDB.state;
    const ids = Array.isArray(window._custTargetIds) ? window._custTargetIds : [];
    if (!db || !Array.isArray(db.instruments)) return [];
    return ids.map((id) => db.instruments.find((x) => Number(x.id) === Number(id))).filter(Boolean);
  };

  const isWaitingCalibrationMode = (items) => {
    const statusSel = document.getElementById("custStatusSel");
    const selVal = norm(statusSel ? statusSel.value : "");
    if (selVal.includes("aguardando calibr")) return true;

    return items.some((it) => {
      const eff = typeof window.getEffectiveStatus === "function" ? window.getEffectiveStatus(it) : (it.status || "");
      return norm(eff).includes("aguardando calibr") || norm(it.status).includes("aguardando calibr");
    });
  };

  const ensureCustodyReturnValidityUI = () => {
    const modal = document.getElementById("custodyModal");
    const banner = document.getElementById("custReturnBanner");
    const existingBox = document.getElementById("vu-ret-val-box");

    if (!modal || modal.classList.contains("hidden") || !banner || banner.classList.contains("hidden")) {
      if (existingBox) existingBox.remove();
      return;
    }

    const items = getCustodyTargetItems();
    if (!items.length || !isWaitingCalibrationMode(items)) {
      if (existingBox) existingBox.remove();
      return;
    }

    if (existingBox) return;

    const first = items[0] || {};
    const cyc = Number(first.cycleMonths || 12);
    const sugDate = cyc > 0 ? addMonthsBR(cyc) : (typeof window.toBRDateStr === "function" ? window.toBRDateStr(first.proxCal || "") : "");

    const box = document.createElement("div");
    box.id = "vu-ret-val-box";
    box.style.cssText = "padding:9px 11px;border-radius:10px;background:rgba(255,255,255,.85);border:1px solid #a7f3d0;display:grid;gap:7px;";
    box.innerHTML =
      `<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">` +
        `<label for="vu-ret-new-valid" style="font-size:10.5px;font-weight:800;text-transform:uppercase;color:#065f46;">Atualizar Validade na Volta (Aguardando Calibra\u00e7\u00e3o)</label>` +
        `<div style="display:flex;gap:4px;">` +
          `<button type="button" data-rm="6" style="padding:2px 7px;border-radius:6px;border:1px solid #6ee7b7;background:#ecfdf5;color:#065f46;font-size:10.5px;font-weight:800;cursor:pointer;">+6m</button>` +
          `<button type="button" data-rm="12" style="padding:2px 7px;border-radius:6px;border:1px solid #6ee7b7;background:#ecfdf5;color:#065f46;font-size:10.5px;font-weight:800;cursor:pointer;">+1a</button>` +
          `<button type="button" data-rm="24" style="padding:2px 7px;border-radius:6px;border:1px solid #6ee7b7;background:#ecfdf5;color:#065f46;font-size:10.5px;font-weight:800;cursor:pointer;">+2a</button>` +
        `</div>` +
      `</div>` +
      `<input id="vu-ret-new-valid" type="text" maxlength="10" value="${escHtml(sugDate)}" placeholder="DD/MM/AAAA (deixe vazio p/ manter)" style="width:100%;padding:7px 10px;border-radius:8px;border:1px solid #34d399;background:#ffffff;color:#0f172a;font-family:monospace;font-size:12.5px;font-weight:700;box-sizing:border-box;">`;

    const retBtn = Array.from(banner.querySelectorAll("button")).find((b) => /confirmar devolu/i.test(norm(b.textContent)));
    if (retBtn) banner.insertBefore(box, retBtn);
    else banner.appendChild(box);

    const inp = box.querySelector("#vu-ret-new-valid");
    inp.addEventListener("input", () => { if (typeof window.maskBRDate === "function") window.maskBRDate(inp); });
    box.querySelectorAll("[data-rm]").forEach((b) => {
      b.onclick = () => { inp.value = addMonthsBR(b.getAttribute("data-rm")); };
    });

    if (retBtn && !retBtn.dataset.vuValHook) {
      retBtn.dataset.vuValHook = "1";
      retBtn.addEventListener("click", () => {
        const curInp = document.getElementById("vu-ret-new-valid");
        const newVal = curInp ? curInp.value.trim() : "";
        if (!newVal || newVal.length < 8) return;
        const resetChk = document.getElementById("custResetStatusChk");
        if (resetChk) resetChk.checked = true;
        getCustodyTargetItems().forEach((it) => {
          it.proxCal = newVal;
          it.status = "AUTO";
          if (window.VoithUpgrade && typeof window.VoithUpgrade.pushTimelineEvent === "function") {
            window.VoithUpgrade.pushTimelineEvent(it.code, "lab", "Validade atualizada na devolu\u00e7\u00e3o", `Nova validade: ${newVal}`);
          }
        });
      }, true);
    }
  };

  /* -------------------- 2. BOTOES RAPIDOS (+6M / +1 ANO / +2 ANOS) NA FICHA DO INSTRUMENTO -------------------- */
  const ensureInspectorQuickRenewal = () => {
    const ov = document.getElementById("inspectorOverlay");
    if (!ov || ov.classList.contains("hidden")) return;
    const dateInp = document.getElementById("inspDate");
    if (!dateInp || !dateInp.parentElement || document.getElementById("vu-quick-cal-bar")) return;

    const bar = document.createElement("div");
    bar.id = "vu-quick-cal-bar";
    bar.className = "editor-only";
    bar.style.cssText = "display:flex;align-items:center;gap:5px;flex-wrap:wrap;margin-top:5px;";
    bar.innerHTML =
      `<span style="font-size:10.5px;font-weight:800;color:#64748b;">Renovar:</span>` +
      `<button type="button" data-addm="6" style="padding:2px 8px;border-radius:6px;border:1px solid #cbd5e1;background:#f8fafc;color:#004899;font-size:10.5px;font-weight:800;cursor:pointer;">+6m</button>` +
      `<button type="button" data-addm="12" style="padding:2px 8px;border-radius:6px;border:1px solid #cbd5e1;background:#f8fafc;color:#004899;font-size:10.5px;font-weight:800;cursor:pointer;">+1 ano</button>` +
      `<button type="button" data-addm="24" style="padding:2px 8px;border-radius:6px;border:1px solid #cbd5e1;background:#f8fafc;color:#004899;font-size:10.5px;font-weight:800;cursor:pointer;">+2 anos</button>`;

    bar.querySelectorAll("[data-addm]").forEach((btn) => {
      btn.onclick = () => {
        const m = Number(btn.getAttribute("data-addm"));
        const nextBr = addMonthsBR(m, new Date());
        setFieldVal(dateInp, nextBr);
        const code = String((document.getElementById("inspCode") || {}).value || "").trim().toUpperCase();
        if (code && window.VoithUpgrade && typeof window.VoithUpgrade.pushTimelineEvent === "function") {
          window.VoithUpgrade.pushTimelineEvent(code, "lab", `Validade renovada (+${m}m)`, `Nova validade: ${nextBr}`);
        }
        toast(`Validade definida para ${nextBr}`, "success");
      };
    });

    dateInp.parentElement.insertAdjacentElement("afterend", bar);
  };

  /* -------------------- 3. EDICAO EM MASSA NA BARRA DE SELECAO DO INVENTARIO -------------------- */
  const openBatchEditModal = () => {
    const db = window.VoithDB && window.VoithDB.state;
    if (!db || !db.selectedIds || !db.selectedIds.size) {
      toast("Selecione ao menos um instrumento na tabela.", "warn");
      return;
    }
    const ids = Array.from(db.selectedIds);
    const old = document.getElementById("vu-bedit-modal");
    if (old) old.remove();

    const ov = document.createElement("div");
    ov.id = "vu-bedit-modal";
    ov.style.cssText = "position:fixed;inset:0;z-index:2147482920;background:rgba(15,23,42,.66);display:flex;align-items:center;justify-content:center;padding:14px;font-family:Inter,system-ui,sans-serif;";
    ov.innerHTML =
      `<div style="width:min(460px,95vw);background:#ffffff;color:#0f172a;border-radius:16px;overflow:hidden;box-shadow:0 24px 60px rgba(0,0,0,.45);">` +
        `<div style="background:linear-gradient(90deg,#002466,#0284c7);color:#fff;padding:14px 18px;display:flex;justify-content:space-between;align-items:center;">` +
          `<strong style="font-size:15px;">Edi\u00e7\u00e3o em Massa (${ids.length} itens)</strong>` +
          `<button type="button" id="vu-be-x" style="border:none;background:transparent;color:#fff;font-size:20px;cursor:pointer;">&times;</button>` +
        `</div>` +
        `<div style="padding:16px 18px;display:grid;gap:11px;font-size:12.5px;">` +
          `<label style="display:grid;gap:4px;font-weight:700;">Campo a alterar:` +
            `<select id="vu-be-field" style="padding:8px;border-radius:8px;border:1px solid #cbd5e1;background:#fff;color:#0f172a;">` +
              `<option value="proxCal">Pr\u00f3xima Calibra\u00e7\u00e3o (DD/MM/AAAA)</option>` +
              `<option value="local">Local F\u00edsico / Arm\u00e1rio</option>` +
              `<option value="setor">Setor Oficial</option>` +
              `<option value="resp">Respons\u00e1vel / T\u00e9cnico</option>` +
            `</select>` +
          `</label>` +
          `<label style="display:grid;gap:4px;font-weight:700;">Novo valor:` +
            `<input id="vu-be-val" type="text" placeholder="Ex: 30/11/2027 ou Armario T1" style="padding:8px;border-radius:8px;border:1px solid #cbd5e1;background:#fff;color:#0f172a;">` +
          `</label>` +
        `</div>` +
        `<div style="padding:12px 18px;border-top:1px solid #e2e8f0;background:#f8fafc;display:flex;justify-content:flex-end;gap:8px;">` +
          `<button type="button" id="vu-be-cancel" style="padding:7px 14px;border-radius:8px;border:1px solid #cbd5e1;background:#fff;color:#334155;font-weight:700;cursor:pointer;">Cancelar</button>` +
          `<button type="button" id="vu-be-go" style="padding:8px 15px;border-radius:8px;border:none;background:#0284c7;color:#fff;font-weight:800;cursor:pointer;">Aplicar em Todos</button>` +
        `</div>` +
      `</div>`;

    document.body.appendChild(ov);
    ov.querySelector("#vu-be-x").onclick = () => ov.remove();
    ov.querySelector("#vu-be-cancel").onclick = () => ov.remove();
    ov.onclick = (e) => { if (e.target === ov) ov.remove(); };

    ov.querySelector("#vu-be-go").onclick = async () => {
      const field = ov.querySelector("#vu-be-field").value;
      const val = ov.querySelector("#vu-be-val").value.trim();
      if (!val) { toast("Informe o novo valor.", "warn"); return; }
      ov.remove();
      window.VoithDB.pushUndo("Edi\u00e7\u00e3o em Massa");
      const upserts = [];
      ids.forEach((id) => {
        const it = db.instruments.find((x) => x.id === id);
        if (!it) return;
        it._baseRev = it.rev || 1;
        it._baseSnapshot = window.VoithDB.makeItemSnapshot(it);
        it[field] = val;
        if (field === "proxCal") it.status = "AUTO";
        upserts.push(it);
        if (window.VoithUpgrade && typeof window.VoithUpgrade.pushTimelineEvent === "function") {
          window.VoithUpgrade.pushTimelineEvent(it.code, "edit", "Edi\u00e7\u00e3o em Massa", `${field} \u2192 ${val}`);
        }
      });
      if (typeof window.clearBatchSelection === "function") window.clearBatchSelection();
      if (typeof window.renderAllViews === "function") window.renderAllViews();
      const res = await window.VoithCloud.saveDelta({ instUpsert: upserts }, [{
        module: "Invent\u00e1rio", action: "Edi\u00e7\u00e3o em Massa", target: `${upserts.length} itens`,
        field, before: "-", after: val, details: `Aplicou ${field} = ${val}`
      }]);
      if (res && res.ok) toast(`\u2713 ${upserts.length} instrumento(s) atualizado(s)!`, "success");
    };
  };

  const ensureBatchEditButton = () => {
    ["vu-inv-bulk-bar", "batchDock"].forEach((barId) => {
      const bar = document.getElementById(barId);
      if (!bar || !isVisible(bar) || bar.querySelector(".vu-bedit-trigger")) return;
      const refBtn = bar.querySelector("button");
      if (!refBtn) return;
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "vu-bedit-trigger";
      btn.textContent = "Editar em Massa";
      btn.style.cssText = "padding:6px 12px;border-radius:8px;border:none;background:#38bdf8;color:#0f172a;font-weight:800;font-size:12px;cursor:pointer;";
      btn.onclick = openBatchEditModal;
      refBtn.insertAdjacentElement("afterend", btn);
    });
  };

  /* -------------------- 4. MODO DIFF EXCEL NO IMPORTADOR (ATUALIZAR EXISTENTES) -------------------- */
  const enhanceImporterWithDiffMode = () => {
    const modal = document.getElementById("vu-img-modal");
    const tabLost = document.getElementById("vu-tab-lost");
    if (!modal || !tabLost || modal.querySelector("#vu-tab-diff")) return;

    const diffTabBtn = document.createElement("button");
    diffTabBtn.id = "vu-tab-diff";
    diffTabBtn.type = "button";
    diffTabBtn.textContent = "Atualizar Existentes (Modo Diff Excel)";
    diffTabBtn.style.cssText = "padding:8px 15px;border-radius:10px;border:1px solid #0284c7;background:#f0f9ff;color:#0369a1;font-weight:800;font-size:12.5px;cursor:pointer;";
    tabLost.insertAdjacentElement("afterend", diffTabBtn);

    diffTabBtn.onclick = () => {
      const rawTxt = modal.querySelector("#vu-img-raw");
      const lines = String((rawTxt && rawTxt.value) || "").split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
      const db = window.VoithDB && window.VoithDB.state;
      if (!db || !Array.isArray(db.instruments)) return;

      const byCode = new Map(db.instruments.map((x) => [String(x.code || "").trim().toUpperCase(), x]));
      const diffs = [];

      lines.forEach((line) => {
        const cols = line.includes("\t") ? line.split("\t").map((c) => c.trim()) : line.split(";").map((c) => c.trim());
        while (cols.length && !cols[0]) cols.shift();
        const code = String(cols[0] || "").toUpperCase().replace(/[^A-Z0-9-]/g, "");
        const existing = byCode.get(code);
        if (!existing) return;

        const changes = [];
        const check = (field, label, oldV, newV) => {
          const nv = String(newV || "").trim(), ov = String(oldV || "").trim();
          if (!nv || norm(nv) === norm(ov)) return;
          changes.push({ field, label, oldVal: ov || "Vazio", newVal: nv });
        };
        check("desc", "Descri\u00e7\u00e3o", existing.desc, cols[1]);
        check("proxCal", "Validade", existing.proxCal, cols[2]);
        check("cc", "C. Custo", existing.cc, cols[3]);
        check("setor", "Setor", existing.setor, cols[4]);
        check("resp", "Respons\u00e1vel", existing.resp, cols[5]);
        check("min", "Faixa M\u00edn.", existing.min, cols[6]);
        check("max", "Faixa M\u00e1x.", existing.max, cols[7]);

        if (changes.length) diffs.push({ item: existing, changes });
      });

      const statusEl = modal.querySelector("#vu-img-status");
      const prevWrap = modal.querySelector("#vu-img-preview-wrap");
      const thead = modal.querySelector("#vu-img-thead");
      const tbody = modal.querySelector("#vu-img-tbody");
      const countEl = modal.querySelector("#vu-img-count");
      const createBtn = modal.querySelector("#vu-img-create");

      if (!diffs.length) {
        if (statusEl) {
          statusEl.style.color = "#b45309";
          statusEl.textContent = "Cole as linhas do Excel acima primeiro e clique novamente em 'Atualizar Existentes (Modo Diff Excel)'.";
        }
        return;
      }

      if (statusEl) {
        statusEl.style.color = "#004899";
        statusEl.textContent = `Modo Diff: ${diffs.length} instrumento(s) existente(s) com altera\u00e7\u00f5es detectadas!`;
      }
      if (prevWrap) prevWrap.style.display = "grid";
      if (countEl) countEl.textContent = `Altera\u00e7\u00f5es Diff (${diffs.length})`;

      thead.innerHTML = `<tr style="background:#eff6ff;color:#1e3a8a;text-align:left;"><th style="padding:8px;width:30px;"></th><th style="padding:8px;width:115px;">C\u00f3digo</th><th style="padding:8px;">Instrumento</th><th style="padding:8px;">Mudan\u00e7as (Antes &rarr; Depois)</th></tr>`;
      tbody.innerHTML = diffs.map((d, idx) =>
        `<tr data-diff-idx="${idx}" style="border-top:1px solid #e2e8f0;">` +
          `<td style="padding:7px 8px;"><input type="checkbox" class="vu-diff-chk" checked></td>` +
          `<td style="padding:7px 8px;font-weight:800;color:#004899;">${escHtml(d.item.code)}</td>` +
          `<td style="padding:7px 8px;">${escHtml(d.item.desc)}</td>` +
          `<td style="padding:7px 8px;">${d.changes.map((c) => `<span style="display:inline-block;margin:2px 4px 2px 0;padding:3px 8px;border-radius:7px;background:#dbeafe;color:#1e3a8a;font-size:11.5px;"><strong>${c.label}:</strong> ${escHtml(c.oldVal)} &rarr; <strong>${escHtml(c.newVal)}</strong></span>`).join("")}</td>` +
        `</tr>`
      ).join("");

      createBtn.textContent = `Aplicar Atualiza\u00e7\u00f5es Diff (${diffs.length})`;
      createBtn.style.background = "#0284c7";
      createBtn.disabled = false;
      createBtn.style.opacity = "1";

      createBtn.onclick = async () => {
        const chks = tbody.querySelectorAll(".vu-diff-chk");
        const selected = diffs.filter((_, i) => chks[i] && chks[i].checked);
        if (!selected.length) return;
        modal.remove();
        window.VoithDB.pushUndo("Atualiza\u00e7\u00e3o Diff Excel");
        const upserts = [], audits = [];
        selected.forEach(({ item, changes }) => {
          item._baseRev = item.rev || 1;
          item._baseSnapshot = window.VoithDB.makeItemSnapshot(item);
          changes.forEach((c) => { item[c.field] = c.newVal; });
          upserts.push(item);
          const sum = changes.map((c) => `${c.label}: ${c.oldVal} \u2192 ${c.newVal}`).join(" | ");
          audits.push({ module: "Invent\u00e1rio", action: "Atualiza\u00e7\u00e3o Diff", target: item.code, field: "Lote", before: "-", after: sum.slice(0, 120), details: sum });
          if (window.VoithUpgrade && typeof window.VoithUpgrade.pushTimelineEvent === "function") {
            window.VoithUpgrade.pushTimelineEvent(item.code, "edit", "Atualizado via Excel (Diff)", sum);
          }
        });
        if (typeof window.renderAllViews === "function") window.renderAllViews();
        const res = await window.VoithCloud.saveDelta({ instUpsert: upserts }, audits);
        if (res && res.ok) toast(`\u2713 ${upserts.length} instrumento(s) atualizado(s) no banco SQL!`, "success");
      };
    };
  };

  /* -------------------- 5. SELO DE SLA (>15 DIAS) NA ABA LAB & BAIXAS -------------------- */
  const renderLabSlaBadges = () => {
    const tbody = document.getElementById("labHistoryTbody");
    if (!tbody || !isVisible(tbody)) return;
    const today = new Date();
    today.setHours(0, 0, 0, 0);

    tbody.querySelectorAll("tr").forEach((tr) => {
      if (tr.querySelector(".vu-lab-sla-pill")) return;
      const txt = String(tr.textContent || "");
      if (/CONCLU/i.test(txt)) return;
      const dm = txt.match(/\b(\d{2})\/(\d{2})\/(\d{4})\b/);
      if (!dm) return;
      const sent = new Date(Number(dm[3]), Number(dm[2]) - 1, Number(dm[1]));
      if (isNaN(sent.getTime())) return;
      const daysOut = Math.max(0, Math.floor((today.getTime() - sent.getTime()) / 86400000));
      const late = daysOut > 15;
      const firstCell = tr.querySelector("td:nth-child(2)") || tr.querySelector("td");
      if (!firstCell) return;

      const badge = document.createElement("span");
      badge.className = "vu-lab-sla-pill";
      badge.style.cssText = `display:inline-block;margin-top:3px;padding:2px 7px;border-radius:999px;font-size:10px;font-weight:800;background:${late ? "#fee2e2" : "#e0f2fe"};color:${late ? "#b91c1c" : "#0369a1"};`;
      badge.textContent = late ? `${daysOut}d fora \u2022 SLA >15d` : `${daysOut}d fora`;
      firstCell.appendChild(badge);
    });
  };

  /* -------------------- 6. SINCRONIZACAO PC <-> CELULAR NO SUPABASE + TTL INDEXEDDB -------------------- */
  const SYNC_KEYS = ["voith_instrument_timeline_v1", "voith_trash_bin_v1", "voith_lost_categories_v1", "voith_detailed_user_profiles_v1"];

  const syncMetaWithSupabase = async (pushLocal = false) => {
    const cfg = window.VOITH_CONFIG || {};
    if (!cfg.SUPABASE_URL || !cfg.SUPABASE_KEY || !navigator.onLine) return;
    const base = String(cfg.SUPABASE_URL).replace(/\/+$/, "");
    const headers = { apikey: cfg.SUPABASE_KEY, "Content-Type": "application/json" };
    if (String(cfg.SUPABASE_KEY).startsWith("eyJ")) headers.Authorization = `Bearer ${cfg.SUPABASE_KEY}`;
    const ep = `${base}/rest/v1/voith_suite_meta`;

    try {
      if (!pushLocal) {
        const res = await fetch(`${ep}?id=eq.global_meta&select=payload`, { headers });
        if (!res.ok) return;
        const rows = await res.json();
        if (Array.isArray(rows) && rows[0] && rows[0].payload) {
          const remote = rows[0].payload;
          SYNC_KEYS.forEach((k) => {
            if (!remote[k]) return;
            const cur = localStorage.getItem(k);
            if (!cur) localStorage.setItem(k, JSON.stringify(remote[k]));
            else {
              try {
                const locObj = JSON.parse(cur), remObj = remote[k];
                if (Array.isArray(locObj) && Array.isArray(remObj)) {
                  const merged = new Map([...remObj, ...locObj].map((x) => [x.code || JSON.stringify(x), x]));
                  localStorage.setItem(k, JSON.stringify(Array.from(merged.values())));
                } else if (typeof locObj === "object" && typeof remObj === "object") {
                  localStorage.setItem(k, JSON.stringify(Object.assign({}, remObj, locObj)));
                }
              } catch (_) {}
            }
          });
        }
      } else {
        const payload = {};
        SYNC_KEYS.forEach((k) => {
          try { const raw = localStorage.getItem(k); if (raw) payload[k] = JSON.parse(raw); } catch (_) {}
        });
        await fetch(ep, {
          method: "POST",
          headers: Object.assign({}, headers, { Prefer: "resolution=merge-duplicates" }),
          body: JSON.stringify([{ id: "global_meta", payload, updated_at: new Date().toISOString() }])
        });
      }
    } catch (_) {}
  };

  // Limpa entradas com mais de 24h no IndexedDB swr_cache
  setTimeout(() => {
    try {
      const req = indexedDB.open("voith_metrologia_engine_v2", 1);
      req.onsuccess = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains("swr_cache")) return;
        const tx = db.transaction("swr_cache", "readwrite");
        const store = tx.objectStore("swr_cache");
        const getAll = store.getAll();
        getAll.onsuccess = () => {
          const cutoff = Date.now() - 24 * 3600 * 1000;
          (getAll.result || []).forEach((row) => {
            if (row && row.ts && row.ts < cutoff) store.delete(row.url);
          });
        };
      };
    } catch (_) {}
    syncMetaWithSupabase(false);
  }, 2200);

  /* -------------------- CICLO UNIFICADO -------------------- */
  const runPatchPass = () => {
    ensureCustodyReturnValidityUI();
    ensureInspectorQuickRenewal();
    ensureBatchEditButton();
    enhanceImporterWithDiffMode();
    renderLabSlaBadges();
  };

  const boot = () => {
    runPatchPass();
    if (window.VoithCore && typeof window.VoithCore.onDomChange === "function") {
      window.VoithCore.onDomChange(runPatchPass);
    } else {
      const obs = new MutationObserver(() => runPatchPass());
      obs.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["class", "hidden"] });
    }
    document.addEventListener("change", (ev) => {
      if (ev.target && ev.target.id === "custStatusSel") ensureCustodyReturnValidityUI();
    }, true);
    document.addEventListener("click", () => setTimeout(runPatchPass, 90), true);
  };

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot);
  else boot();

  window.VoithUpgrade = Object.assign({}, window.VoithUpgrade || {}, {
    openBatchEditModal,
    syncMetaWithSupabase
  });
})();
/* VOITH_MISSING_UPDATES_V2_END */
