/* ============================================================================
 * VOITH TURBO — UPGRADE SUITE v5.1 (CONSOLIDADO & OTIMIZADO)
 * Núcleo unificado: 1 MutationObserver, FleetStore em RAM, IndexedDB SWR,
 * Fila Offline, Tema Executivo + Dark Mode, Diff Excel + Gemini Vision IA,
 * Edição em Massa, Lixeira 30d, Saneamento, Substituto, Command Center e
 * Validade na Devolução da Cautela (exclusivo para Aguardando Calibração).
 * ============================================================================ */
(() => {
  "use strict";

  if (window.VoithCore && window.VoithCore.__v51) return;

  /* ==================== 1. UTILITÁRIOS CENTRALIZADOS ==================== */
  const norm = (s) => String(s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const escHtml = (s) => String(s || "")
    .replace(/&/g, "&amp;").replace(/</g, "&lt;")
    .replace(/>/g, "&gt;").replace(/"/g, "&quot;");

  // Checagem O(1) sem forced reflow
  const isVisible = (el) => {
    if (!el || !el.isConnected) return false;
    if (el.offsetParent === null && el.tagName !== "BODY" && el.tagName !== "HTML") {
      return window.getComputedStyle(el).position === "fixed";
    }
    return el.offsetWidth > 0 || el.offsetHeight > 0 || el.getClientRects().length > 0;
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
      if (sib && sib !== el && String(sib.textContent || "").length < 70) parts.push(sib.textContent);
    }
    return norm(parts.filter(Boolean).join(" "));
  };

  const parseDateInfo = (raw) => {
    if (raw == null || raw === "") return { valid: false, exempt: false, str: "", ym: "", date: null, daysLeft: null };
    if (raw instanceof Date && !isNaN(raw.getTime())) {
      return parseDateInfo(`${String(raw.getDate()).padStart(2, "0")}/${String(raw.getMonth() + 1).padStart(2, "0")}/${raw.getFullYear()}`);
    }
    const s = String(raw).trim();
    if (!s || /^[-–—]+$/.test(s)) return { valid: false, exempt: false, str: "", ym: "", date: null, daysLeft: null };
    if (/^(isento|n\/a|na|nao aplicavel|sem calibracao|referencia)$/i.test(norm(s))) {
      return { valid: true, exempt: true, str: s, ym: "", date: null, daysLeft: 9999 };
    }
    let d = 0, m = 0, y = 0;
    let hit = s.match(/^(\d{1,2})[\/.-](\d{1,2})[\/.-](\d{4})/);
    if (hit) { d = Number(hit[1]); m = Number(hit[2]); y = Number(hit[3]); }
    else if ((hit = s.match(/^(\d{4})[\/.-](\d{1,2})[\/.-](\d{1,2})/))) { y = Number(hit[1]); m = Number(hit[2]); d = Number(hit[3]); }
    else if ((hit = s.match(/^(\d{1,2})[\/.-](\d{1,2})[\/.-](\d{2})(?:\D|$)/))) { d = Number(hit[1]); m = Number(hit[2]); y = 2000 + Number(hit[3]); }
    if (!hit || m < 1 || m > 12 || d < 1 || d > 31 || y < 2000 || y > 2100) {
      return { valid: false, exempt: false, str: s, ym: "", date: null, daysLeft: null };
    }
    const dt = new Date(y, m - 1, d, 23, 59, 59);
    const today = new Date(); today.setHours(0, 0, 0, 0);
    const daysLeft = Math.floor((dt.getTime() - today.getTime()) / 86400000);
    const br = `${String(d).padStart(2, "0")}/${String(m).padStart(2, "0")}/${y}`;
    return { valid: true, exempt: false, str: br, ym: `${y}-${String(m).padStart(2, "0")}`, date: dt, daysLeft };
  };

  const addMonthsToDateBR = (months, baseDate = new Date()) => {
    const dt = new Date(baseDate.getFullYear(), baseDate.getMonth() + Number(months || 12), baseDate.getDate());
    return `${String(dt.getDate()).padStart(2, "0")}/${String(dt.getMonth() + 1).padStart(2, "0")}/${dt.getFullYear()}`;
  };

  const toNum = (s) => {
    if (s == null || s === "") return null;
    const cleaned = String(s).trim().replace(/\.(?=\d{3}(?:[^\d]|$))/g, "").replace(",", ".");
    const m = cleaned.match(/-?\d+(?:\.\d+)?/);
    if (!m) return null;
    const n = parseFloat(m[0]);
    return Number.isFinite(n) ? n : null;
  };

  const parseRange = (ini, fim, faixaRaw) => {
    const clean = (v) => {
      const s = v == null ? "" : String(v).trim();
      return (!s || /^(n\/a|na|s\/f|sem faixa|-+)$/.test(norm(s))) ? "" : s;
    };
    const iS = clean(ini), fS = clean(fim), rS = clean(faixaRaw);
    const display = (iS && fS) ? `${iS} ~ ${fS}` : (iS || fS || rS);
    if (!display) return { hasFaixa: false, display: "", min: null, max: null };
    const noDates = display.replace(/\b\d{1,2}\/\d{1,2}\/\d{2,4}\b/g, " ");
    const m = noDates.match(/(-?\d+(?:[.,]\d+)?)\s*(?:[a-zA-Z\u00b0"'.\/]{0,6})\s*(?:~|\ba\b|\bat[e\u00e9]\b|\u2013|\u2014|-|\.{2})\s*(-?\d+(?:[.,]\d+)?)/i);
    if (m) {
      const a = toNum(m[1]), b = toNum(m[2]);
      if (a !== null && b !== null) return { hasFaixa: true, display, min: Math.min(a, b), max: Math.max(a, b) };
    }
    const single = noDates.match(/(-?\d+(?:[.,]\d+)?)/);
    if (single) {
      const v = toNum(single[1]);
      if (v !== null) return { hasFaixa: true, display, min: 0, max: v };
    }
    return { hasFaixa: true, display, min: null, max: null };
  };

  const copyText = async (text) => {
    try { await navigator.clipboard.writeText(text); return true; }
    catch (_) {
      const ta = document.createElement("textarea");
      ta.value = text; ta.style.cssText = "position:fixed;left:-9999px;";
      document.body.appendChild(ta); ta.select();
      const ok = document.execCommand("copy"); ta.remove();
      return ok;
    }
  };

  const toast = (msg, kind = "info", duration = 3600) => {
    const pal = {
      success: { bg: "#064e3b", bd: "#34d399", col: "#ecfdf5" },
      warn:    { bg: "#78350f", bd: "#fbbf24", col: "#fef3c7" },
      error:   { bg: "#7f1d1d", bd: "#f87171", col: "#fee2e2" },
      info:    { bg: "#0b1f44", bd: "#38bdf8", col: "#f0f9ff" }
    }[kind] || { bg: "#0b1f44", bd: "#38bdf8", col: "#f0f9ff" };
    let stack = document.getElementById("vu-toast-stack");
    if (!stack) {
      stack = document.createElement("div");
      stack.id = "vu-toast-stack";
      stack.style.cssText = "position:fixed;bottom:20px;left:50%;transform:translateX(-50%);z-index:2147483360;display:flex;flex-direction:column;gap:8px;align-items:center;pointer-events:none;max-width:92vw;font-family:Inter,system-ui,sans-serif;";
      document.body.appendChild(stack);
    }
    const item = document.createElement("div");
    item.style.cssText = `background:${pal.bg};color:${pal.col};border:1px solid ${pal.bd};border-radius:11px;padding:9px 15px;font-size:12.5px;font-weight:700;box-shadow:0 14px 36px rgba(0,0,0,.42);pointer-events:auto;display:flex;align-items:center;gap:10px;animation:vuPopIn .18s ease-out;`;
    item.innerHTML = `<span>${escHtml(msg)}</span><button type="button" style="border:none;background:transparent;color:inherit;opacity:.75;font-size:15px;line-height:1;cursor:pointer;padding:0;">&times;</button>`;
    item.querySelector("button").onclick = () => item.remove();
    stack.appendChild(item);
    setTimeout(() => { if (item && item.isConnected) item.remove(); }, duration);
  };

  if (!window.__vuStyledAlertV51) {
    window.__vuStyledAlertV51 = true;
    window.alert = (msg) => {
      const txt = String(msg == null ? "" : msg).trim();
      if (!txt) return;
      toast(txt, /erro|falha|inval|bloquead/i.test(norm(txt)) ? "error" : (/sucesso|salvo|concluido|copiado/i.test(norm(txt)) ? "success" : "info"), 4200);
    };
  }

  /* ==================== 2. INDEXEDDB (SWR 24H + FILA OFFLINE) & FETCH ==================== */
  const IDB_NAME = "voith_metrologia_engine_v51";
  const STORE_SWR = "swr_cache";
  const STORE_QUEUE = "offline_queue";
  const SWR_TTL_MS = 24 * 3600 * 1000;
  let dbPromise = null;

  const openDb = () => {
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

  const idbOp = async (storeName, mode, fn) => {
    const db = await openDb();
    if (!db) return null;
    return new Promise((resolve) => {
      try {
        const tx = db.transaction(storeName, mode);
        const req = fn(tx.objectStore(storeName));
        if (req && typeof req.onsuccess !== "undefined") {
          req.onsuccess = () => resolve(req.result);
          req.onerror = () => resolve(null);
        } else {
          tx.oncomplete = () => resolve(true);
          tx.onerror = () => resolve(false);
        }
      } catch (_) { resolve(null); }
    });
  };

  setTimeout(async () => {
    const all = await idbOp(STORE_SWR, "readonly", (s) => s.getAll());
    if (!Array.isArray(all)) return;
    const cutoff = Date.now() - SWR_TTL_MS;
    for (let i = 0; i < all.length; i++) {
      if (all[i] && all[i].ts && all[i].ts < cutoff) {
        await idbOp(STORE_SWR, "readwrite", (s) => s.delete(all[i].url));
      }
    }
  }, 4500);

  /* ==================== 3. FLEETSTORE ÚNICO (DIRETO DO VOITHDB) ==================== */
  const TYPE_RULES = [
    { id: "paquimetro", label: "Paqu\u00edmetro", re: /paquim/i },
    { id: "micrometro", label: "Micr\u00f4metro", re: /microm/i },
    { id: "torquimetro", label: "Torqu\u00edmetro", re: /torquim/i },
    { id: "relogio", label: "Rel\u00f3gio", re: /relogio/i },
    { id: "subito", label: "S\u00fabito", re: /subito/i },
    { id: "imicro", label: "Imicro", re: /imicro/i },
    { id: "cal_folga", label: "Calibrador de Folga", re: /folga/i },
    { id: "cal_chaveta", label: "Calibrador de Chaveta", re: /chaveta/i },
    { id: "cal_rosca", label: "Calibrador de Rosca", re: /rosca/i },
    { id: "cal_tampao", label: "Calibrador Tamp\u00e3o", re: /tampao/i },
    { id: "cal_anel", label: "Calibrador Anel", re: /\banel\b/i },
    { id: "dinamometro", label: "Dinam\u00f4metro", re: /dinamom/i },
    { id: "manometro", label: "Man\u00f4metro", re: /manom/i },
    { id: "vacuometro", label: "Vacu\u00f4metro", re: /vacuom/i },
    { id: "termometro", label: "Term\u00f4metro", re: /termom|pirom/i },
    { id: "termohigrometro", label: "Termohigr\u00f4metro", re: /termohigr|higrom/i },
    { id: "multimetro", label: "Mult\u00edmetro", re: /multim/i },
    { id: "alicate_amp", label: "Alicate Amper\u00edmetro", re: /alicate|amperim/i },
    { id: "megohmetro", label: "Meg\u00f4hmetro", re: /megoh|megom/i },
    { id: "tacometro", label: "Tac\u00f4metro", re: /tacom/i },
    { id: "trena", label: "Trena", re: /\btrena\b/i },
    { id: "regua", label: "R\u00e9gua", re: /\bregua\b/i },
    { id: "esquadro", label: "Esquadro", re: /esquadro/i },
    { id: "nivel", label: "N\u00edvel", re: /\bnivel\b/i },
    { id: "goniometro", label: "Goni\u00f4metro", re: /goniom|transferidor/i },
    { id: "tracador", label: "Tra\u00e7ador / Alt\u00edmetro", re: /tracador|altimetro/i },
    { id: "rugosimetro", label: "Rugos\u00edmetro", re: /rugos/i },
    { id: "durometro", label: "Dur\u00f4metro", re: /durom/i },
    { id: "balanca", label: "Balan\u00e7a", re: /balanca/i },
    { id: "multiplicador", label: "Multiplicador de Torque", re: /multiplicador/i }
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

  const FleetStore = {
    list: [],
    map: new Map(),
    dupGroups: new Map(),
    custodyCodes: new Set(),
    labCodes: new Set(),
    lastDataVer: -1,

    syncFromHost(force = false) {
      const db = window.VoithDB && window.VoithDB.state;
      if (!db || !Array.isArray(db.instruments)) return;
      const ver = (db.dataVersion || 0) * 10000 + db.instruments.length;
      if (!force && ver === this.lastDataVer && this.list.length) return;
      this.lastDataVer = ver;

      const map = new Map();
      const dupGroups = new Map();
      this.custodyCodes.clear();
      this.labCodes.clear();

      if (Array.isArray(db.history)) {
        db.history.forEach((h) => {
          if (h && h.status !== "CONCLU\u00cdDO" && h.code) {
            this.labCodes.add(String(h.code).trim().toUpperCase());
          }
        });
      }

      for (let i = 0; i < db.instruments.length; i++) {
        const o = db.instruments[i];
        if (!o || !o.code) continue;
        const code = String(o.code).trim().toUpperCase();
        const desc = String(o.desc || "").trim();
        const setor = String(o.setor || "").trim();
        const local = String(o.local || "").trim();
        const resp = String(o.resp || "").trim();
        const cc = String(o.cc || "").trim();
        const obs = String(o.obs || "").trim();
        const range = parseRange(o.min, o.max, o.faixa);
        const dateInfo = parseDateInfo(o.proxCal);
        const typeInfo = classifyType(desc);

        if (String(o.custodyHolder || "").trim()) this.custodyCodes.add(code);
        if (/aguardando|reparo|laborat/i.test(norm(o.status))) this.labCodes.add(code);

        const item = {
          id: o.id, raw: o, code, desc, setor, local, resp, cc, obs,
          validade: dateInfo.str || String(o.proxCal || "").trim(),
          dateInfo,
          faixa: range.display,
          hasFaixa: range.hasFaixa,
          min: range.min,
          max: range.max,
          typeId: typeInfo.id,
          typeLabel: typeInfo.label,
          _search: norm(`${code} ${desc} ${setor} ${local} ${resp} ${cc} ${range.display}`),
          _codeNorm: norm(code)
        };

        if (!dupGroups.has(code)) dupGroups.set(code, []);
        dupGroups.get(code).push(item);
        if (!map.has(code)) map.set(code, item);
      }

      this.map = map;
      this.dupGroups = dupGroups;
      this.list = Array.from(map.values()).sort((a, b) => a.code.localeCompare(b.code));
    }
  };

  /* -------------------- FETCH UNIFICADO + SYNC METADADOS + FILA OFFLINE -------------------- */
  let inFlightWrites = 0;
  let pendingQueueCount = 0;
  let flushingQueue = false;
  let metaSyncDisabled = false;
  let hostPendingMutations = 0;
  const nativeFetch = typeof window.fetch === "function" ? window.fetch.bind(window) : null;

  const SYNC_STORAGE_KEYS = [
    "voith_instrument_timeline_v1",
    "voith_trash_bin_v1",
    "voith_fav_filters_v1"
  ];

  const getSupabaseCfg = () => {
    const cfg = window.VOITH_CONFIG || {};
    if (!cfg.SUPABASE_URL || !cfg.SUPABASE_KEY) return null;
    const baseUrl = String(cfg.SUPABASE_URL).replace(/\/+$/, "");
    const headers = { apikey: cfg.SUPABASE_KEY };
    if (String(cfg.SUPABASE_KEY).startsWith("eyJ")) headers.Authorization = `Bearer ${cfg.SUPABASE_KEY}`;
    return { baseUrl, headers };
  };

  const syncExtraMetaWithCloud = async (pushLocal = false) => {
    const cfg = getSupabaseCfg();
    if (!cfg || metaSyncDisabled || !nativeFetch || !navigator.onLine) return;
    const endpoint = `${cfg.baseUrl}/rest/v1/voith_suite_meta`;
    try {
      if (!pushLocal) {
        const res = await nativeFetch(`${endpoint}?id=eq.global_meta&select=payload,updated_at`, { headers: cfg.headers });
        if (res.status === 404) { metaSyncDisabled = true; return; }
        if (!res.ok) return;
        const rows = await res.json();
        if (Array.isArray(rows) && rows[0] && rows[0].payload) {
          const remote = rows[0].payload;
          SYNC_STORAGE_KEYS.forEach((k) => {
            if (!remote[k]) return;
            try {
              const curRaw = localStorage.getItem(k);
              if (!curRaw) { localStorage.setItem(k, JSON.stringify(remote[k])); return; }
              const loc = JSON.parse(curRaw), rem = remote[k];
              if (Array.isArray(loc) && Array.isArray(rem)) {
                const byK = new Map([...rem, ...loc].map((x) => [x.code || x.name || JSON.stringify(x), x]));
                localStorage.setItem(k, JSON.stringify(Array.from(byK.values())));
              } else if (loc && rem && typeof loc === "object" && typeof rem === "object") {
                localStorage.setItem(k, JSON.stringify(Object.assign({}, rem, loc)));
              }
            } catch (_) {}
          });
        }
      } else {
        const payload = {};
        SYNC_STORAGE_KEYS.forEach((k) => {
          try { const raw = localStorage.getItem(k); if (raw) payload[k] = JSON.parse(raw); } catch (_) {}
        });
        const res = await nativeFetch(endpoint, {
          method: "POST",
          headers: Object.assign({}, cfg.headers, { "Content-Type": "application/json", Prefer: "resolution=merge-duplicates" }),
          body: JSON.stringify([{ id: "global_meta", payload, updated_at: new Date().toISOString() }])
        });
        if (res.status === 404) metaSyncDisabled = true;
      }
    } catch (_) {}
  };

  const updateCloudPill = (justFinished = false) => {
    let pill = document.getElementById("vu-cloud-sync-pill");
    const totalPending = pendingQueueCount + hostPendingMutations;

    if (totalPending > 0) {
      if (!pill) {
        pill = document.createElement("button");
        pill.type = "button";
        pill.id = "vu-cloud-sync-pill";
        document.body.appendChild(pill);
      }
      const isOff = !navigator.onLine;
      pill.style.cssText = `position:fixed;top:12px;right:14px;z-index:2147483340;padding:7px 13px;border-radius:999px;background:${isOff ? "#78350f" : "#92400e"};color:#fef3c7;border:1px solid #fbbf24;font-size:11.5px;font-weight:800;font-family:Inter,system-ui,sans-serif;display:inline-flex;align-items:center;gap:8px;box-shadow:0 10px 28px rgba(0,0,0,.38);cursor:pointer;`;
      pill.innerHTML = `<span style="width:9px;height:9px;border-radius:50%;background:${isOff ? "#f87171" : "#fbbf24"};display:inline-block;"></span><span>Pendente de envio (${totalPending})${isOff ? " \u2022 Offline" : " \u2022 Enviar"}</span>`;
      pill.onclick = () => {
        flushOfflineQueue(true);
        if (typeof window.retryOfflineSyncNow === "function") window.retryOfflineSyncNow();
      };
      return;
    }

    if (inFlightWrites > 0) {
      if (!pill) {
        pill = document.createElement("div");
        pill.id = "vu-cloud-sync-pill";
        document.body.appendChild(pill);
      }
      pill.onclick = null;
      pill.style.cssText = "position:fixed;top:12px;right:14px;z-index:2147483340;padding:7px 12px;border-radius:999px;background:#0b1f44;color:#e0f2fe;border:1px solid #38bdf8;font-size:11.5px;font-weight:800;font-family:Inter,system-ui,sans-serif;display:inline-flex;align-items:center;gap:8px;box-shadow:0 10px 28px rgba(0,0,0,.35);pointer-events:none;";
      pill.innerHTML = `<span style="width:11px;height:11px;border-radius:50%;border:2px solid rgba(125,211,252,.3);border-top-color:#38bdf8;display:inline-block;animation:vuSpin .75s linear infinite;"></span><span>Salvando na nuvem (${inFlightWrites})...</span>`;
    } else if (justFinished && pill) {
      pill.onclick = null;
      pill.style.background = "#064e3b";
      pill.style.borderColor = "#34d399";
      pill.style.color = "#d1fae5";
      pill.innerHTML = `<span>\u2713 Salvo na nuvem</span>`;
      setTimeout(() => { if (pill && pill.isConnected && inFlightWrites === 0 && pendingQueueCount === 0) pill.remove(); }, 1800);
    } else if (pill && !justFinished) {
      pill.remove();
    }
  };

  const enqueueOfflineWrite = async (url, method, headers, body) => {
    const plain = {};
    if (headers) {
      if (typeof headers.forEach === "function") headers.forEach((v, k) => { plain[k] = v; });
      else Object.assign(plain, headers);
    }
    await idbOp(STORE_QUEUE, "readwrite", (s) => s.put({ url, method, headers: plain, body: typeof body === "string" ? body : "", ts: Date.now() }));
    const all = await idbOp(STORE_QUEUE, "readonly", (s) => s.getAll());
    pendingQueueCount = Array.isArray(all) ? all.length : 0;
    updateCloudPill(false);
  };

  const flushOfflineQueue = async (manual = false) => {
    if (flushingQueue || !nativeFetch) return;
    if (!navigator.onLine) {
      if (manual) toast("Sem conex\u00e3o no momento. A fila ser\u00e1 enviada assim que o sinal voltar.", "warn");
      return;
    }
    const items = await idbOp(STORE_QUEUE, "readonly", (s) => s.getAll());
    pendingQueueCount = Array.isArray(items) ? items.length : 0;
    if (!pendingQueueCount) { updateCloudPill(false); return; }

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
            await idbOp(STORE_QUEUE, "readwrite", (s) => s.delete(job.id));
            sent++;
          } else break;
        } catch (_) { break; }
      }
    } finally {
      flushingQueue = false;
      const rem = await idbOp(STORE_QUEUE, "readonly", (s) => s.getAll());
      pendingQueueCount = Array.isArray(rem) ? rem.length : 0;
      updateCloudPill(sent > 0 && pendingQueueCount === 0);
      if (sent > 0) toast(`\u2713 Fila offline sincronizada (${sent} envio(s))!`, "success");
    }
  };

  window.addEventListener("online", () => flushOfflineQueue(false));
  window.addEventListener("offline", () => updateCloudPill(false));
  setTimeout(async () => {
    const all = await idbOp(STORE_QUEUE, "readonly", (s) => s.getAll());
    pendingQueueCount = Array.isArray(all) ? all.length : 0;
    if (pendingQueueCount > 0) { updateCloudPill(false); if (navigator.onLine) flushOfflineQueue(false); }
    syncExtraMetaWithCloud(false);
  }, 1100);

  if (nativeFetch) {
    window.fetch = async function (...args) {
      const reqUrl = typeof args[0] === "string" ? args[0] : (args[0] && args[0].url) || "";
      const initObj = args[1] || {};
      const method = String(initObj.method || (args[0] && args[0].method) || "GET").toUpperCase();
      const isCloud = reqUrl.includes("/rest/v1/");
      const isMeta = reqUrl.includes("/voith_suite_meta");
      const isReadRpc = reqUrl.includes("voith_load_state") || reqUrl.includes("voith_get_sync_meta") || reqUrl.includes("get_release_channel");
      const isWrite = isCloud && !isMeta && !isReadRpc && ["POST", "PUT", "PATCH", "DELETE"].includes(method);

      if (isWrite) {
        let isActualMutation = true;
        if (typeof initObj.body === "string" && /"action"\s*:\s*"(validate_token|list_|get_|log_telemetry|login|logout)/.test(initObj.body)) {
          isActualMutation = false;
        }
        if (isActualMutation) {
          inFlightWrites++;
          updateCloudPill(false);
          try {
            const res = await nativeFetch(...args);
            inFlightWrites = Math.max(0, inFlightWrites - 1);
            updateCloudPill(inFlightWrites === 0);
            return res;
          } catch (err) {
            inFlightWrites = Math.max(0, inFlightWrites - 1);
            updateCloudPill(false);
            if (!reqUrl.includes("/rpc/voith_rpc")) {
              await enqueueOfflineWrite(reqUrl, method, initObj.headers, initObj.body);
              return new Response(JSON.stringify([{ offlineQueued: true }]), { status: 200, headers: { "content-type": "application/json" } });
            }
            throw err;
          }
        }
      }

      if (isCloud && reqUrl.includes("voith_load_state")) {
        try {
          const res = await nativeFetch(...args);
          if (res && res.ok) {
            res.clone().text().then((txt) => {
              if (txt) idbOp(STORE_SWR, "readwrite", (s) => s.put({ url: reqUrl, body: txt, status: res.status, ts: Date.now() }));
            }).catch(() => {});
          }
          return res;
        } catch (err) {
          const fb = await idbOp(STORE_SWR, "readonly", (s) => s.get(reqUrl));
          if (fb && fb.body) return new Response(fb.body, { status: fb.status || 200, headers: { "content-type": "application/json" } });
          throw err;
        }
      }

      return nativeFetch(...args);
    };
  }

  window.addEventListener("beforeunload", (ev) => {
    if (inFlightWrites > 0 || document.getElementById("vu-batch-progress")) {
      ev.preventDefault();
      ev.returnValue = "H\u00e1 altera\u00e7\u00f5es sendo salvas na nuvem. Aguarde a confirma\u00e7\u00e3o antes de sair.";
      return ev.returnValue;
    }
  });

  /* ==================== 4. TIMELINE & LIXEIRA 30 DIAS (SOFT DELETE) ==================== */
  const TIMELINE_KEY = "voith_instrument_timeline_v1";
  const TRASH_KEY = "voith_trash_bin_v1";
  const FAV_KEY = "voith_fav_filters_v1";
  const TRASH_DAYS = 30;

  const pushTimelineEvent = (code, kind, title, detail) => {
    const c = String(code || "").trim().toUpperCase();
    if (!c) return;
    try {
      const store = JSON.parse(localStorage.getItem(TIMELINE_KEY) || "{}");
      if (!Array.isArray(store[c])) store[c] = [];
      const last = store[c][0];
      if (last && last.title === title && last.detail === detail && (Date.now() - new Date(last.ts).getTime()) < 30000) return;
      store[c].unshift({ ts: new Date().toISOString(), kind: kind || "edit", title, detail: String(detail || "").trim() });
      if (store[c].length > 60) store[c] = store[c].slice(0, 60);
      localStorage.setItem(TIMELINE_KEY, JSON.stringify(store));
      syncExtraMetaWithCloud(true);
    } catch (_) {}
  };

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
    try {
      localStorage.setItem(TRASH_KEY, JSON.stringify(arr.slice(0, 200)));
      syncExtraMetaWithCloud(true);
    } catch (_) {}
  };

  const archiveToTrash = (item) => {
    if (!item || !item.code) return;
    const list = loadTrash().filter((x) => x.code !== item.code);
    const now = Date.now();
    list.unshift({
      code: String(item.code).toUpperCase(),
      desc: item.desc || "",
      cc: item.cc || "",
      setor: item.setor || "",
      local: item.local || "",
      resp: item.resp || "",
      min: item.min || "",
      max: item.max || "",
      proxCal: item.proxCal || "",
      obs: item.obs || "",
      cycleMonths: item.cycleMonths || 12,
      deletedAt: now,
      expiresAt: now + TRASH_DAYS * 86400000
    });
    saveTrash(list);
  };

  // Intercepta exclusão no Inspector para guardar cópia na Lixeira de 30 dias
  const hookSoftDelete = () => {
    if (window.__vuSoftDelV51) return;
    window.__vuSoftDelV51 = true;
    const origConfirmProceed = () => {
      const title = norm((document.getElementById("confirmTitle") || {}).textContent);
      const msg = String((document.getElementById("confirmMessage") || {}).textContent || "");
      if (!title.includes("excluir")) return;
      const db = window.VoithDB && window.VoithDB.state;
      if (!db || !Array.isArray(db.instruments)) return;
      if (title.includes("em lote") && db.selectedIds && db.selectedIds.size) {
        db.selectedIds.forEach((id) => {
          const hit = db.instruments.find((x) => x.id === id);
          if (hit) archiveToTrash(hit);
        });
        toast(`${db.selectedIds.size} item(ns) guardado(s) na Lixeira (30 dias).`, "warn");
      } else {
        const cm = msg.match(/\b([A-Z]{2,4}[-]?\d{4,7}[A-Z0-9-]*)\b/);
        if (cm) {
          const hit = db.instruments.find((x) => String(x.code || "").toUpperCase() === cm[1].toUpperCase());
          if (hit) {
            archiveToTrash(hit);
            toast(`${hit.code} guardado na Lixeira (recuper\u00e1vel por ${TRASH_DAYS} dias).`, "warn");
          }
        }
      }
    };
    document.addEventListener("click", (ev) => {
      if (ev.target && ev.target.closest && ev.target.closest("#confirmProceedBtn")) origConfirmProceed();
    }, true);
  };

  /* ==================== 5. CSS UNIFICADO EXECUTIVO VOITH ==================== */
  const injectUnifiedStyles = () => {
    if (document.getElementById("vu-master-css-v51")) return;
    if (!document.getElementById("vu-exec-topstripe")) {
      const stripe = document.createElement("div");
      stripe.id = "vu-exec-topstripe";
      stripe.setAttribute("aria-hidden", "true");
      stripe.style.cssText = "position:fixed;top:0;left:0;right:0;height:3px;z-index:2147483400;pointer-events:none;background:linear-gradient(90deg,#001d52 0%,#004899 58%,#009fe3 100%);";
      document.body.appendChild(stripe);
    }

    const st = document.createElement("style");
    st.id = "vu-master-css-v51";
    st.textContent = `
      @keyframes vuSpin { to { transform: rotate(360deg); } }
      @keyframes vuPopIn { from { opacity: 0; transform: translateY(7px) scale(.985); } to { opacity: 1; transform: translateY(0) scale(1); } }
      @keyframes vuShimmer { 0% { background-position: -400px 0; } 100% { background-position: 400px 0; } }

      :root {
        --voith-navy: #002466;
        --voith-blue: #004899;
        --voith-cyan: #009fe3;
        --voith-surface: #ffffff;
        --voith-surface-2: #f8fafc;
        --voith-border: #dce4f0;
        --voith-border-strong: #c3d1e6;
        --voith-text: #0f172a;
        --voith-muted: #52637a;
      }

      html.vu-dark, html.dark {
        --voith-surface: #0f1a2e;
        --voith-surface-2: #15233b;
        --voith-border: #1e2f4d;
        --voith-border-strong: #2c436b;
        --voith-text: #f1f5f9;
        --voith-muted: #94a3b8;
      }

      table, th, td, #vu-top-count-badge, .vu-num { font-variant-numeric: tabular-nums !important; }

      /* Virtualização nativa 60 FPS para listas grandes (446+ itens) */
      table tbody tr {
        content-visibility: auto;
        contain-intrinsic-size: auto 54px;
      }

      /* Cabeçalho fixo (sticky) nas tabelas */
      #inventoryTableWrap table thead th,
      #subpanel-external table thead th,
      #subpanel-lost table thead th {
        position: sticky !important;
        top: 0 !important;
        z-index: 4 !important;
      }

      /* Barras compactas da suite */
      .vu-strip {
        margin: 8px 0; padding: 7px 10px; border-radius: 11px;
        border: 1px solid var(--voith-border); background: var(--voith-surface);
        display: flex; align-items: center; gap: 6px; flex-wrap: wrap;
        font-family: Inter, system-ui, sans-serif;
      }
      .vu-pill {
        padding: 4px 10px; border-radius: 999px; font-size: 11.5px; font-weight: 700;
        cursor: pointer; border: 1px solid var(--voith-border-strong);
        background: var(--voith-surface-2); color: var(--voith-text); white-space: nowrap;
      }
      .vu-pill.active { background: var(--voith-blue) !important; border-color: var(--voith-blue) !important; color: #ffffff !important; }
      .vu-btn-sm {
        padding: 5px 10px; border-radius: 8px; font-size: 11.5px; font-weight: 800;
        cursor: pointer; border: 1px solid var(--voith-border-strong);
        background: var(--voith-surface); color: var(--voith-blue); white-space: nowrap;
        display: inline-flex; align-items: center; gap: 5px;
      }
      html.vu-dark .vu-btn-sm, html.dark .vu-btn-sm { color: #7dd3fc; }

      /* Modais e dropdowns da suite no Tema Escuro */
      .vu-modal-card { animation: vuPopIn 0.18s cubic-bezier(0.16, 1, 0.3, 1); }
      html.vu-dark .vu-modal-card, html.dark .vu-modal-card { background: #0f172a !important; color: #f1f5f9 !important; border: 1px solid #334155 !important; }
      html.vu-dark .vu-modal-sub, html.dark .vu-modal-sub { background: #0b1220 !important; color: #cbd5e1 !important; border-color: #1e293b !important; }
      html.vu-dark .vu-modal-box, html.dark .vu-modal-box { background: #15233b !important; color: #f1f5f9 !important; border-color: #243759 !important; }
      html.vu-dark .vu-modal-card input, html.vu-dark .vu-modal-card select, html.vu-dark .vu-modal-card textarea,
      html.dark .vu-modal-card input, html.dark .vu-modal-card select, html.dark .vu-modal-card textarea { background: #0f172a !important; color: #f8fafc !important; border-color: #475569 !important; }
      html.vu-dark #vu-dd-box, html.dark #vu-dd-box { background: #0f172a !important; border-color: #38bdf8 !important; color: #f1f5f9 !important; }
      html.vu-dark #vu-dd-box button, html.dark #vu-dd-box button { background: #0f172a !important; color: #f1f5f9 !important; border-bottom-color: #1e293b !important; }
      html.vu-dark #vu-dd-box button:hover, html.dark #vu-dd-box button:hover { background: #1e293b !important; }

      /* Command Center Analytics (Claro + Escuro) */
      #vu-cc-analytics { max-width: 1400px; margin: 0 auto 24px; padding: 0 12px; display: grid; grid-template-columns: repeat(auto-fit, minmax(300px, 1fr)); gap: 16px; }
      @media (min-width: 640px) { #vu-cc-analytics { padding: 0 24px; } }
      @media (min-width: 1024px) { #vu-cc-analytics { padding: 0 28px; } }
      #vu-cc-analytics .vu-cc-card { background: var(--voith-surface); border: 1px solid var(--voith-border); border-radius: 16px; padding: 18px 20px; color: var(--voith-text); display: grid; gap: 12px; align-content: start; }
      #vu-cc-analytics .vu-cc-bar-num { font-size: 12px; font-weight: 800; color: #004899; }
      html.dark #vu-cc-analytics .vu-cc-bar-num, html.vu-dark #vu-cc-analytics .vu-cc-bar-num { color: #7dd3fc; }

      /* Validade na devolução da Cautela (Dark Mode) */
      html.dark #vu-ret-val-box, html.vu-dark #vu-ret-val-box { background: rgba(6, 78, 59, 0.25) !important; border-color: rgba(52, 211, 153, 0.4) !important; }
      html.dark #vu-ret-val-box label, html.vu-dark #vu-ret-val-box label { color: #6ee7b7 !important; }
      html.dark #vu-ret-new-valid, html.vu-dark #vu-ret-new-valid { background: #091527 !important; color: #f8fafc !important; border-color: #10b981 !important; }

      /* Barras de rolagem finas */
      ::-webkit-scrollbar { width: 7px; height: 7px; }
      ::-webkit-scrollbar-track { background: transparent; }
      ::-webkit-scrollbar-thumb { background: rgba(100, 116, 139, 0.34); border-radius: 999px; }
      ::-webkit-scrollbar-thumb:hover { background: rgba(0, 72, 153, 0.58); }
    `;
    (document.head || document.documentElement).appendChild(st);
  };

  /* ==================== 6. CAUTELA RÁPIDA: ATUALIZAR VALIDADE (SÓ AGUARDANDO CALIBRAÇÃO) ==================== */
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

  const renderCustodyReturnValidityUI = () => {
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
    const sugDate = cyc > 0 ? addMonthsToDateBR(cyc) : (typeof window.toBRDateStr === "function" ? window.toBRDateStr(first.proxCal || "") : "");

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
      b.onclick = () => { inp.value = addMonthsToDateBR(b.getAttribute("data-rm")); };
    });

    if (retBtn && !retBtn.dataset.vuValHook) {
      retBtn.dataset.vuValHook = "1";
      // Executa na fase de captura (antes do confirmCustodyReturn) para incluir proxCal no mesmo saveDelta
      retBtn.addEventListener("click", () => {
        const curInp = document.getElementById("vu-ret-new-valid");
        const newVal = curInp ? curInp.value.trim() : "";
        if (!newVal || newVal.length < 8) return;
        const resetChk = document.getElementById("custResetStatusChk");
        if (resetChk) resetChk.checked = true;
        getCustodyTargetItems().forEach((it) => {
          it.proxCal = newVal;
          it.status = "AUTO";
          pushTimelineEvent(it.code, "lab", "Validade atualizada na devolu\u00e7\u00e3o", `Nova validade: ${newVal}`);
        });
      }, true);
    }
  };

  /* ==================== 7. PROGRESS HUD & EXPORTAR FILTRO ATUAL ==================== */
  const createProgressHud = (title, accent = "#004899") => {
    const old = document.getElementById("vu-batch-progress");
    if (old) old.remove();
    const el = document.createElement("div");
    el.id = "vu-batch-progress";
    el.style.cssText = `position:fixed;top:16px;left:50%;transform:translateX(-50%);z-index:2147483350;width:min(480px,93vw);background:#0b1f44;color:#ffffff;border:1px solid ${accent};border-radius:14px;padding:15px 18px;box-shadow:0 22px 55px rgba(0,0,0,.48);font-family:Inter,system-ui,sans-serif;`;
    document.body.appendChild(el);
    return {
      update(idx, total, code, msg) {
        const pct = total ? Math.round((idx / total) * 100) : 100;
        el.innerHTML =
          `<div style="display:flex;justify-content:space-between;font-size:13px;font-weight:800;"><span>${escHtml(title)} (${idx}/${total})</span><span style="color:#7dd3fc;">${pct}%</span></div>` +
          `<div style="font-size:12px;color:#cbd5e1;margin:6px 0 8px;">${escHtml(msg)}${code ? " \u2014 <strong>" + escHtml(code) + "</strong>" : ""}</div>` +
          `<div style="height:7px;background:rgba(255,255,255,.16);border-radius:999px;overflow:hidden;"><div style="height:100%;width:${pct}%;background:#38bdf8;transition:width .2s;"></div></div>`;
      },
      done(summaryHtml) {
        el.innerHTML =
          `<div style="display:flex;justify-content:space-between;align-items:center;gap:10px;">` +
            `<div style="font-size:13px;font-weight:800;">${summaryHtml}</div>` +
            `<button type="button" style="padding:4px 10px;border-radius:6px;border:1px solid rgba(255,255,255,.35);background:transparent;color:#fff;font-weight:700;font-size:11.5px;cursor:pointer;">Fechar</button>` +
          `</div>`;
        el.querySelector("button").onclick = () => el.remove();
        setTimeout(() => { if (el && el.isConnected) el.remove(); }, 6000);
      }
    };
  };

  const exportCurrentFilter = (asPrint = false) => {
    const items = typeof window.getFilteredInventory === "function" && getActiveScreen() === "inventory"
      ? window.getFilteredInventory()
      : null;

    let headers = [], rows = [];
    if (items && items.length) {
      headers = ["C\u00f3digo", "Instrumento", "Faixa", "Setor", "Local", "Respons\u00e1vel", "Validade", "Status", "Posse", "Obs"];
      rows = items.map((it) => [
        it.code || "",
        it.desc || "",
        [it.min, it.max].filter(Boolean).join(" ~ "),
        it.setor || "",
        it.local || "",
        it.resp || "",
        typeof window.toBRDateStr === "function" ? window.toBRDateStr(it.proxCal) : (it.proxCal || ""),
        typeof window.getEffectiveStatus === "function" ? window.getEffectiveStatus(it) : (it.status || ""),
        it.custodyHolder || "",
        it.obs || ""
      ]);
    } else {
      const table = Array.from(document.querySelectorAll("main table")).find(isVisible);
      if (!table) { toast("Nenhuma tabela vis\u00edvel para exportar.", "warn"); return; }
      const ths = Array.from(table.querySelectorAll("thead th"));
      const keep = [];
      ths.forEach((th, idx) => {
        const t = String(th.textContent || "").trim();
        if ((!t && th.querySelector("input")) || /^aco(es|ao)$/i.test(norm(t))) return;
        keep.push(idx); headers.push(t || `Col ${idx + 1}`);
      });
      rows = Array.from(table.querySelectorAll("tbody tr")).filter((tr) => isVisible(tr) && !/nenhum /.test(norm(tr.textContent))).map((tr) => {
        const tds = Array.from(tr.querySelectorAll("td"));
        return keep.map((i) => {
          if (!tds[i]) return "";
          const c = tds[i].cloneNode(true);
          c.querySelectorAll("input,button,svg").forEach((x) => x.remove());
          return String(c.textContent || "").replace(/\s+/g, " ").trim();
        });
      }).filter((r) => r.some(Boolean));
    }

    if (!rows.length) { toast("Nenhuma linha encontrada no filtro atual.", "warn"); return; }

    if (asPrint) {
      const w = window.open("", "_blank");
      if (!w) { toast("Permita pop-ups para imprimir.", "warn"); return; }
      w.document.write(
        `<!DOCTYPE html><html lang="pt-BR"><head><meta charset="utf-8"><title>Voith Metrologia</title>` +
        `<style>body{font-family:Inter,Segoe UI,sans-serif;margin:20px;color:#0f172a}h3{margin:0 0 12px;border-bottom:3px solid #004899;padding-bottom:8px}table{width:100%;border-collapse:collapse;font-size:11px}th,td{border:1px solid #cbd5e1;padding:6px 7px;text-align:left}th{background:#f1f5f9}</style>` +
        `</head><body><h3>VOITH TURBO &mdash; Recorte Filtrado (${rows.length} itens)</h3>` +
        `<table><thead><tr>${headers.map((h) => `<th>${escHtml(h)}</th>`).join("")}</tr></thead>` +
        `<tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${escHtml(c)}</td>`).join("")}</tr>`).join("")}</tbody></table>` +
        `<script>setTimeout(()=>window.print(),200);<\/script></body></html>`
      );
      w.document.close();
    } else {
      const csv = "\uFEFF" + [headers, ...rows].map((r) => r.map((v) => `"${String(v).replace(/"/g, '""')}"`).join(";")).join("\r\n");
      const a = document.createElement("a");
      a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8;" }));
      a.download = `voith-metrologia-filtro-${new Date().toISOString().slice(0, 10)}.csv`;
      a.click();
      toast(`CSV exportado com ${rows.length} instrumento(s)!`, "success");
    }
  };

  /* ==================== 8. BUSCA POR MEDIDA (DROPDOWN COMPARTILHADO) ==================== */
  let ddBox = null, ddAnchor = null;
  const closeDd = () => { if (ddBox) ddBox.style.display = "none"; ddAnchor = null; };
  const openDd = (inp, html, onBind) => {
    if (!ddBox || !ddBox.isConnected) {
      ddBox = document.createElement("div");
      ddBox.id = "vu-dd-box";
      ddBox.style.cssText = "position:fixed;display:none;z-index:2147482700;background:#ffffff;border:1px solid #0284c7;border-radius:11px;box-shadow:0 18px 42px rgba(15,23,42,.26);max-height:250px;overflow-y:auto;font-family:Inter,system-ui,sans-serif;color:#0f172a;";
      document.body.appendChild(ddBox);
    }
    ddAnchor = inp;
    ddBox.innerHTML = html;
    const r = inp.getBoundingClientRect();
    const w = Math.min(window.innerWidth - 16, Math.max(270, r.width));
    ddBox.style.left = Math.max(8, Math.min(r.left, window.innerWidth - w - 8)) + "px";
    ddBox.style.width = w + "px";
    ddBox.style.top = (r.bottom + 4) + "px";
    ddBox.style.display = "block";
    if (onBind) onBind(ddBox);
  };

  const handleSmartRangeSearch = (inp) => {
    FleetStore.syncFromHost();
    const raw = String(inp.value || "").trim();
    if (raw.length < 3 || /^[a-z]{0,4}\d{3,}$/i.test(raw.replace(/\s+/g, ""))) {
      if (ddAnchor === inp) closeDd();
      return;
    }
    const q = norm(raw).replace(/\b\d{1,2}\/\d{1,2}\/\d{2,4}\b/g, " ");
    const rm = q.match(/(?:^|[\s(])(-?\d+(?:[.,]\d+)?)\s*(?:a|ate|~|-|\u2013|\be\b)\s*(-?\d+(?:[.,]\d+)?)/i);
    const sm = !rm ? q.match(/(?:^|[\s(])(-?\d+(?:[.,]\d+)?)(?=$|[\s),.;a-z])/) : null;
    if (!rm && !sm) { if (ddAnchor === inp) closeDd(); return; }

    const isRange = Boolean(rm);
    const rMin = isRange ? Math.min(toNum(rm[1]), toNum(rm[2])) : null;
    const rMax = isRange ? Math.max(toNum(rm[1]), toNum(rm[2])) : null;
    const rVal = !isRange ? toNum(sm[1]) : null;
    if ((isRange && (rMin === null || rMax === null)) || (!isRange && rVal === null)) return;

    const cleaned = q.replace(rm ? rm[0] : sm[0], " ").replace(/\b(mm|cm|pol|nm|n\.?m|kgf|bar|psi|meca|medir|mede|de|da|do|que|com|ate|entre|faixa)\b/g, " ");
    const kws = cleaned.split(/\s+/).filter((w) => w.length >= 3 && !/^\d+$/.test(w)).map((w) => (w.length > 5 && w.endsWith("s") ? w.slice(0, -1) : w));
    if (!isRange && kws.length === 0 && !/\b(mm|cm|pol|nm|kgf|bar|psi|meca|medir)\b/.test(q)) return;

    const hits = [];
    for (let i = 0; i < FleetStore.list.length; i++) {
      const it = FleetStore.list[i];
      if (it.min === null || it.max === null) continue;
      if (kws.length && !kws.every((k) => it._search.includes(k))) continue;
      if (isRange) {
        if (it.min <= rMin && it.max >= rMax) hits.push({ it, diff: (it.max - it.min) - (rMax - rMin) });
      } else if (it.min <= rVal && it.max >= rVal) {
        hits.push({ it, diff: it.max - rVal });
      }
    }
    hits.sort((a, b) => a.diff - b.diff || a.it.code.localeCompare(b.it.code));

    const header = `<div style="padding:7px 11px;background:rgba(2,132,199,.1);border-bottom:1px solid rgba(148,163,184,.25);font-size:11.5px;font-weight:800;">Busca por Medida (${hits.length} compat\u00edvel(is))</div>`;
    const body = hits.length
      ? hits.slice(0, 25).map((h, i) =>
          `<button type="button" data-sidx="${i}" style="display:flex;justify-content:space-between;align-items:center;gap:8px;width:100%;padding:8px 11px;border:none;border-bottom:1px solid #f1f5f9;background:#fff;text-align:left;cursor:pointer;font-size:12px;">` +
            `<span><strong style="color:#004899;">${escHtml(h.it.code)}</strong> \u2014 ${escHtml(h.it.desc)}<br><small style="color:#64748b;">${escHtml(h.it.local || "Sem local")} &bull; ${escHtml(h.it.setor || "-")}</small></span>` +
            `<span style="padding:2px 7px;border-radius:999px;background:#dcfce7;color:#166534;font-size:10.5px;font-weight:800;white-space:nowrap;">${escHtml(h.it.faixa)}</span>` +
          `</button>`
        ).join("")
      : `<div style="padding:12px;font-size:12px;color:#64748b;">Nenhum instrumento compat\u00edvel encontrado.</div>`;

    openDd(inp, header + body, (box) => {
      box.querySelectorAll("[data-sidx]").forEach((btn) => {
        btn.onmousedown = (ev) => {
          ev.preventDefault();
          const picked = hits[Number(btn.getAttribute("data-sidx"))];
          if (picked) { setControlValue(inp, picked.it.code); closeDd(); }
        };
      });
    });
  };

  /* ==================== 9. MODAIS OPERACIONAIS (DIFF EXCEL + IA, EDIÇÃO EM MASSA, SANEAMENTO, LIXEIRA, SUBSTITUTO) ==================== */
  const activeOcrWorkers = new Set();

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
      "Regras: preserve exatamente os c\u00f3digos (ex: AC424767), acentos corretos em portugu\u00eas, datas em DD/MM/AAAA, e deixe vazio se alguma coluna n\u00e3o existir na imagem.";

    const models = isVertexKey
      ? ["gemini-2.5-flash", "gemini-2.5-flash-lite", "gemini-2.0-flash"]
      : ["gemini-2.5-flash", "gemini-2.0-flash"];
    let lastErr = "Erro na API Gemini.";

    for (let i = 0; i < models.length; i++) {
      const model = models[i];
      const url = isVertexKey
        ? `https://aiplatform.googleapis.com/v1/publishers/google/models/${model}:generateContent?key=${encodeURIComponent(cleanKey)}`
        : `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(cleanKey)}`;
      let res;
      try {
        res = await nativeFetch(url, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            contents: [{ role: "user", parts: [{ text: prompt }, { inlineData: { mimeType: mime, data: b64 } }] }],
            generationConfig: { temperature: 0.1 }
          })
        });
      } catch (netErr) {
        if (isVertexKey) throw new Error("Chave AQ. (Vertex AI) bloqueada por CORS no navegador. Gere uma chave AIza... em aistudio.google.com/apikey.");
        throw netErr;
      }
      if (!res.ok) {
        let detail = `HTTP ${res.status}`;
        try { const j = await res.json(); if (j && j.error && j.error.message) detail = j.error.message; } catch (_) {}
        lastErr = detail;
        if ((res.status === 404 || res.status === 400) && i < models.length - 1) continue;
        throw new Error(detail);
      }
      const json = await res.json();
      const raw = json?.candidates?.[0]?.content?.parts?.map((p) => p.text || "").join("\n") || "";
      const cleaned = raw.replace(/^```[a-z]*\s*/i, "").replace(/```\s*$/i, "").trim();
      if (cleaned) return cleaned;
      throw new Error("A IA n\u00e3o retornou linhas leg\u00edveis.");
    }
    throw new Error(lastErr);
  };

  const runTesseractFallback = async (blob, onStatus) => {
    onStatus("Carregando OCR local sob demanda...");
    if (!window.Tesseract) {
      await new Promise((resolve, reject) => {
        const s = document.createElement("script");
        s.src = "https://cdn.jsdelivr.net/npm/tesseract.js@5/dist/tesseract.min.js";
        s.onload = resolve;
        s.onerror = () => reject(new Error("N\u00e3o foi poss\u00edvel carregar Tesseract.js."));
        document.head.appendChild(s);
      });
    }
    const worker = await window.Tesseract.createWorker("por");
    activeOcrWorkers.add(worker);
    try {
      onStatus("Lendo texto da imagem (OCR local)...");
      const { data } = await worker.recognize(blob);
      return String(data && data.text || "");
    } finally {
      activeOcrWorkers.delete(worker);
      try { await worker.terminate(); } catch (_) {}
    }
  };

  const openImporterModal = (initialTab = "inventory") => {
    FleetStore.syncFromHost(true);
    const old = document.getElementById("vu-imp-modal");
    if (old) old.remove();

    const ac = new AbortController();
    const GEMINI_KEY = "voith_gemini_api_key_v1";
    let activeTab = initialTab; // "inventory" | "diff" | "lost"
    let parsedRows = [];

    const parseText = (rawText) => {
      const lines = String(rawText || "").split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
      const out = [], seen = new Set();
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        if (line.includes("\t")) {
          const cols = line.split("\t").map((c) => c.trim());
          while (cols.length && !cols[0]) cols.shift();
          if (cols.length < 2 || /^(instrumento|codigo|cod|patrimonio|tag|total)$/i.test(norm(cols[0]))) continue;
          const code = String(cols[0] || "").toUpperCase().replace(/[^A-Z0-9-]/g, "");
          if (!code || code.length < 3 || seen.has(code)) continue;
          seen.add(code);
          const vi = parseDateInfo(cols[2] || "");
          out.push({
            code, desc: cols[1] || "", validade: vi.valid ? vi.str : (cols[2] || ""),
            cc: cols[3] || "", setor: cols[4] || "", responsavel: cols[5] || "",
            min: cols[6] || "", max: cols[7] || "",
            faixa: (cols[6] && cols[7]) ? `${cols[6]} ~ ${cols[7]}` : (cols[6] || cols[7] || "")
          });
        } else {
          const cm = line.match(/\b([A-Z]{2,4}[-]?\d{4,7}[A-Z0-9-]*)\b/i);
          if (!cm) continue;
          const code = cm[1].toUpperCase();
          if (seen.has(code)) continue;
          seen.add(code);
          const rest = line.slice(cm.index + cm[0].length).trim();
          const dm = rest.match(/\b(\d{2}[\/.-]\d{2}[\/.-]\d{4})\b/);
          out.push({
            code, desc: dm ? rest.slice(0, dm.index).trim() : rest,
            validade: dm ? parseDateInfo(dm[1]).str : "",
            cc: "", setor: "", responsavel: "", min: "", max: "", faixa: ""
          });
        }
      }
      return out;
    };

    const computeDiff = (row) => {
      const ex = FleetStore.map.get(row.code);
      if (!ex) return { status: "new", ex: null, changes: [] };
      const changes = [];
      const cmp = (field, label, oldV, newV) => {
        const nv = String(newV || "").trim(), ov = String(oldV || "").trim();
        if (!nv || norm(nv) === norm(ov)) return;
        changes.push({ field, label, oldVal: ov || "Vazio", newVal: nv });
      };
      cmp("proxCal", "Validade", ex.validade, row.validade);
      cmp("resp", "Respons\u00e1vel", ex.resp, row.responsavel);
      cmp("setor", "Setor", ex.setor, row.setor);
      cmp("cc", "C. Custo", ex.cc, row.cc);
      cmp("desc", "Descri\u00e7\u00e3o", ex.desc, row.desc);
      if (row.min) cmp("min", "Faixa M\u00edn.", ex.raw.min, row.min);
      if (row.max) cmp("max", "Faixa M\u00e1x.", ex.raw.max, row.max);
      return { status: changes.length ? "changed" : "equal", ex, changes };
    };

    const ov = document.createElement("div");
    ov.id = "vu-imp-modal";
    ov.style.cssText = "position:fixed;inset:0;z-index:2147482900;background:rgba(15,23,42,.68);display:flex;align-items:center;justify-content:center;padding:12px;font-family:Inter,system-ui,sans-serif;";
    ov.innerHTML =
      `<div class="vu-modal-card" style="width:min(1040px,97vw);max-height:92vh;background:#ffffff;color:#0f172a;border-radius:16px;overflow:hidden;box-shadow:0 28px 70px rgba(0,0,0,.48);display:flex;flex-direction:column;">` +
        `<div style="background:linear-gradient(90deg,#002466,#004899);color:#fff;padding:14px 20px;display:flex;justify-content:space-between;align-items:center;">` +
          `<div><div style="font-size:15.5px;font-weight:800;">Importador &amp; Atualizador Inteligente (Excel Diff / Imagem / IA)</div><div style="font-size:11.5px;color:#bfdbfe;">Cadastre novos itens, atualize validades/respons\u00e1veis em lote (Modo Diff) ou lance Perdidos.</div></div>` +
          `<button type="button" id="vu-imp-x" style="width:32px;height:32px;border-radius:8px;border:1px solid rgba(255,255,255,.35);background:rgba(255,255,255,.15);color:#fff;font-size:18px;cursor:pointer;">&times;</button>` +
        `</div>` +
        `<div class="vu-modal-sub" style="display:flex;gap:8px;padding:10px 20px;background:#f1f5f9;border-bottom:1px solid #cbd5e1;flex-wrap:wrap;">` +
          `<button type="button" data-itab="inventory" class="vu-pill ${activeTab === "inventory" ? "active" : ""}">1. Cadastrar Novos</button>` +
          `<button type="button" data-itab="diff" class="vu-pill ${activeTab === "diff" ? "active" : ""}">2. Atualizar Existentes (Modo Diff Excel)</button>` +
          `<button type="button" data-itab="lost" class="vu-pill ${activeTab === "lost" ? "active" : ""}">3. Perdidos / Desativados</button>` +
        `</div>` +
        `<div style="padding:15px 20px;overflow-y:auto;display:grid;gap:12px;flex:1;">` +
          `<div class="vu-modal-box" id="vu-ai-bar" style="padding:9px 12px;border-radius:10px;border:1px solid #bae6fd;background:#f0f9ff;display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;font-size:12px;">` +
            `<label style="display:inline-flex;align-items:center;gap:7px;font-weight:800;color:#0369a1;cursor:pointer;"><input id="vu-ai-on" type="checkbox" ${localStorage.getItem(GEMINI_KEY) ? "checked" : ""} style="accent-color:#0284c7;"><span>Vis\u00e3o por IA (Gemini / Vertex)</span></label>` +
            `<div style="display:flex;gap:6px;flex:1;min-width:220px;justify-content:flex-end;">` +
              `<input id="vu-ai-k" type="password" value="${escHtml(localStorage.getItem(GEMINI_KEY) || "")}" placeholder="Chave API (AIza... ou AQ.)..." style="max-width:260px;flex:1;padding:5px 8px;border-radius:7px;border:1px solid #7dd3fc;font-size:11.5px;">` +
              `<button type="button" id="vu-ai-save" class="vu-btn-sm">Salvar Chave</button>` +
            `</div>` +
          `</div>` +
          `<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:12px;">` +
            `<div class="vu-modal-box" style="border:1px solid #cbd5e1;border-radius:11px;padding:10px;display:grid;gap:6px;">` +
              `<div style="display:flex;justify-content:space-between;align-items:center;"><strong style="font-size:12px;">Colar linhas do Excel (Ctrl+C &rarr; Ctrl+V):</strong><button type="button" id="vu-imp-parse" class="vu-btn-sm">Analisar</button></div>` +
              `<textarea id="vu-imp-raw" rows="3" placeholder="Cole as linhas copiadas do Excel aqui..." style="width:100%;padding:7px;border-radius:7px;border:1px solid #cbd5e1;font-size:12px;font-family:monospace;box-sizing:border-box;"></textarea>` +
            `</div>` +
            `<label id="vu-imp-drop" class="vu-modal-box" style="border:2px dashed #60a5fa;border-radius:11px;padding:14px;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:4px;text-align:center;cursor:pointer;">` +
              `<input id="vu-imp-file" type="file" accept="image/*" style="display:none;">` +
              `<strong style="font-size:13px;color:#004899;">Enviar Print ou Foto da Tabela</strong>` +
              `<span style="font-size:11.5px;color:#64748b;">Tamb\u00e9m aceita Ctrl + V de imagem (Gemini IA ou OCR offline)</span>` +
            `</label>` +
          `</div>` +
          `<div id="vu-imp-status" style="font-size:12.5px;font-weight:700;color:#0369a1;"></div>` +
          `<div id="vu-imp-table-wrap" style="display:none;overflow-x:auto;border:1px solid #cbd5e1;border-radius:10px;">` +
            `<table style="width:100%;border-collapse:collapse;font-size:12px;min-width:760px;"><thead id="vu-imp-th"></thead><tbody id="vu-imp-tb"></tbody></table>` +
          `</div>` +
        `</div>` +
        `<div class="vu-modal-sub" style="padding:12px 20px;border-top:1px solid #e2e8f0;background:#f8fafc;display:flex;justify-content:flex-end;gap:10px;">` +
          `<button type="button" id="vu-imp-cancel" class="vu-btn-sm">Cancelar</button>` +
          `<button type="button" id="vu-imp-run" disabled style="padding:8px 16px;border-radius:8px;border:none;background:#16a34a;color:#fff;font-weight:800;font-size:12.5px;cursor:pointer;opacity:.55;">Executar (0)</button>` +
        `</div>` +
      `</div>`;

    document.body.appendChild(ov);

    const close = () => {
      ac.abort();
      activeOcrWorkers.forEach((w) => { try { w.terminate(); } catch (_) {} });
      activeOcrWorkers.clear();
      ov.remove();
    };
    ov.querySelector("#vu-imp-x").onclick = close;
    ov.querySelector("#vu-imp-cancel").onclick = close;
    ov.onclick = (e) => { if (e.target === ov) close(); };

    const rawInp = ov.querySelector("#vu-imp-raw");
    const statusEl = ov.querySelector("#vu-imp-status");
    const wrapEl = ov.querySelector("#vu-imp-table-wrap");
    const thEl = ov.querySelector("#vu-imp-th");
    const tbEl = ov.querySelector("#vu-imp-tb");
    const runBtn = ov.querySelector("#vu-imp-run");
    const keyInp = ov.querySelector("#vu-ai-k");
    const aiOn = ov.querySelector("#vu-ai-on");

    // Impede qualquer interceptação ao colar a chave no campo da API
    keyInp.addEventListener("paste", (ev) => ev.stopPropagation());

    ov.querySelector("#vu-ai-save").onclick = () => {
      const k = keyInp.value.trim();
      if (k) { localStorage.setItem(GEMINI_KEY, k); aiOn.checked = true; toast("Chave IA salva neste dispositivo!", "success"); }
      else { localStorage.removeItem(GEMINI_KEY); aiOn.checked = false; toast("Chave removida (usando OCR local).", "info"); }
    };

    const handleImageBlob = async (blob) => {
      try {
        statusEl.style.color = "#0284c7";
        const key = keyInp.value.trim();
        const text = (aiOn.checked && key)
          ? await extractWithGeminiVision(blob, key, (m) => { statusEl.textContent = m; })
          : await runTesseractFallback(blob, (m) => { statusEl.textContent = m; });
        rawInp.value = text;
        parsedRows = parseText(text);
        renderPreview();
        statusEl.style.color = "#15803d";
        statusEl.textContent = `\u2713 Leitura conclu\u00edda (${parsedRows.length} linha(s) identificada(s))!`;
      } catch (err) {
        statusEl.style.color = "#dc2626";
        statusEl.textContent = "Erro na leitura: " + (err && err.message ? err.message : err);
      }
    };

    ov.querySelector("#vu-imp-file").onchange = (ev) => {
      const f = ev.target.files && ev.target.files[0];
      if (f) handleImageBlob(f);
    };

    const renderPreview = () => {
      wrapEl.style.display = parsedRows.length ? "block" : "none";
      if (!parsedRows.length) { runBtn.disabled = true; runBtn.style.opacity = ".55"; return; }

      if (activeTab === "diff") {
        let cVal = 0, cResp = 0, cOther = 0, cNew = 0;
        const evals = parsedRows.map((r) => {
          const d = computeDiff(r);
          if (d.status === "new") cNew++;
          d.changes.forEach((ch) => {
            if (ch.field === "proxCal") cVal++;
            else if (ch.field === "resp") cResp++;
            else cOther++;
          });
          return { row: r, diff: d };
        });
        const actionable = evals.filter((x) => x.diff.status === "changed").length;
        statusEl.style.color = "#004899";
        statusEl.textContent = `Resumo Diff: ${actionable} instrumento(s) com altera\u00e7\u00f5es (${cVal} validade(s), ${cResp} respons\u00e1vel(is), ${cOther} outro(s)) \u2022 ${cNew} novo(s).`;

        thEl.innerHTML = `<tr style="background:#eff6ff;text-align:left;"><th style="padding:8px;width:30px;"></th><th style="padding:8px;width:110px;">C\u00f3digo</th><th style="padding:8px;">Instrumento</th><th style="padding:8px;">Altera\u00e7\u00f5es Detectadas (Antes &rarr; Depois)</th></tr>`;
        tbEl.innerHTML = evals.map(({ row, diff }, i) => {
          const canUp = diff.status === "changed";
          const badge = diff.status === "new"
            ? `<span style="padding:2px 8px;border-radius:999px;background:#fef3c7;color:#92400e;font-weight:800;font-size:11px;">Novo (use aba Cadastrar Novos)</span>`
            : diff.status === "equal"
            ? `<span style="color:#64748b;font-size:11.5px;">Igual ao banco</span>`
            : diff.changes.map((c) => `<span style="display:inline-block;margin:2px 4px 2px 0;padding:3px 8px;border-radius:7px;background:#dbeafe;color:#1e3a8a;font-size:11.5px;"><strong>${c.label}:</strong> ${escHtml(c.oldVal)} &rarr; <strong>${escHtml(c.newVal)}</strong></span>`).join("");
          return `<tr style="border-top:1px solid #e2e8f0;opacity:${canUp ? "1" : ".6"};"><td style="padding:7px 8px;"><input type="checkbox" class="vu-imp-chk" ${canUp ? "checked" : "disabled"}></td><td style="padding:7px 8px;font-weight:800;color:#004899;">${escHtml(row.code)}</td><td style="padding:7px 8px;">${escHtml((diff.ex && diff.ex.desc) || row.desc || "-")}</td><td style="padding:7px 8px;">${badge}</td></tr>`;
        }).join("");

        runBtn.textContent = `Aplicar Atualiza\u00e7\u00f5es (${actionable})`;
        runBtn.disabled = actionable === 0;
        runBtn.style.opacity = actionable ? "1" : ".55";
        runBtn.onclick = async () => {
          const chks = tbEl.querySelectorAll(".vu-imp-chk");
          const chosen = evals.filter((x, i) => chks[i] && chks[i].checked && x.diff.status === "changed");
          if (!chosen.length || !window.VoithDB || !window.VoithCloud) return;
          if (!window.VoithDB.isEditor()) { toast("Entre no Modo Editor para gravar altera\u00e7\u00f5es.", "warn"); return; }
          close();
          window.VoithDB.pushUndo("Atualiza\u00e7\u00e3o Diff Excel");
          const upserts = [], audits = [];
          chosen.forEach(({ row, diff }) => {
            const it = diff.ex.raw;
            it._baseRev = it.rev || 1;
            it._baseSnapshot = window.VoithDB.makeItemSnapshot(it);
            diff.changes.forEach((c) => { it[c.field] = c.newVal; });
            upserts.push(it);
            const sum = diff.changes.map((c) => `${c.label}: ${c.oldVal} \u2192 ${c.newVal}`).join(" | ");
            audits.push({ module: "Invent\u00e1rio", action: "Atualiza\u00e7\u00e3o Diff", target: it.code, field: "Lote", before: "-", after: sum.slice(0, 120), details: sum });
            pushTimelineEvent(it.code, "edit", "Atualizado via Excel (Diff)", sum);
          });
          if (typeof window.renderAllViews === "function") window.renderAllViews();
          const res = await window.VoithCloud.saveDelta({ instUpsert: upserts }, audits);
          if (res && res.ok) toast(`\u2713 ${upserts.length} instrumento(s) atualizado(s) no banco SQL!`, "success");
          else toast((res && res.error) || "Erro ao gravar altera\u00e7\u00f5es.", "error");
        };
      } else {
        thEl.innerHTML = `<tr style="background:#f1f5f9;text-align:left;"><th style="padding:8px;width:30px;"></th><th style="padding:8px;width:120px;">C\u00f3digo</th><th style="padding:8px;">Descri\u00e7\u00e3o</th><th style="padding:8px;width:110px;">Validade</th><th style="padding:8px;">Setor</th><th style="padding:8px;">Respons\u00e1vel</th><th style="padding:8px;width:105px;">Faixa</th></tr>`;
        let readyCount = 0;
        tbEl.innerHTML = parsedRows.map((r) => {
          const dup = activeTab === "inventory" && FleetStore.map.has(r.code);
          if (!dup) readyCount++;
          return `<tr style="border-top:1px solid #e2e8f0;background:${dup ? "rgba(220,38,38,.08)" : "transparent"};"><td style="padding:7px 8px;"><input type="checkbox" class="vu-imp-chk" ${dup ? "disabled" : "checked"}></td><td style="padding:7px 8px;font-weight:800;">${escHtml(r.code)}${dup ? '<div style="font-size:10px;color:#dc2626;">J\u00e1 cadastrado</div>' : ""}</td><td style="padding:7px 8px;">${escHtml(r.desc)}</td><td style="padding:7px 8px;">${escHtml(r.validade)}</td><td style="padding:7px 8px;">${escHtml(r.setor)}</td><td style="padding:7px 8px;">${escHtml(r.responsavel)}</td><td style="padding:7px 8px;">${escHtml(r.faixa)}</td></tr>`;
        }).join("");
        statusEl.textContent = `${parsedRows.length} linha(s) lida(s) \u2022 ${readyCount} pronta(s) para gravar.`;
        runBtn.textContent = activeTab === "lost" ? `Gravar Perdidos (${readyCount})` : `Gravar Novos (${readyCount})`;
        runBtn.disabled = readyCount === 0;
        runBtn.style.opacity = readyCount ? "1" : ".55";
        runBtn.onclick = async () => {
          const chks = tbEl.querySelectorAll(".vu-imp-chk");
          const chosen = parsedRows.filter((_, i) => chks[i] && chks[i].checked);
          if (!chosen.length || !window.VoithDB || !window.VoithCloud) return;
          if (!window.VoithDB.isEditor()) { toast("Entre no Modo Editor para cadastrar.", "warn"); return; }
          close();
          window.VoithDB.pushUndo("Importa\u00e7\u00e3o em Lote");
          const nowId = Date.now();
          if (activeTab === "lost") {
            const lostUp = chosen.map((r, i) => ({ id: nowId + i, code: r.code, desc: r.desc || "Instrumento", cc: r.cc, setor: r.setor, lastCal: r.validade, obs: "Importado em lote", rev: 1 }));
            lostUp.forEach((x) => window.VoithDB.state.lost.unshift(x));
            if (typeof window.renderAllViews === "function") window.renderAllViews();
            const res = await window.VoithCloud.saveDelta({ lostUpsert: lostUp }, []);
            if (res && res.ok) toast(`\u2713 ${lostUp.length} item(ns) gravado(s) em Perdidos!`, "success");
          } else {
            const instUp = chosen.map((r, i) => ({
              id: nowId + i, code: r.code, desc: r.desc || "Instrumento", cc: r.cc,
              setor: r.setor || "Voith Turbo (Industrial)", local: "", resp: r.responsavel,
              min: r.min, max: r.max, proxCal: r.validade, status: "AUTO", obs: "",
              custodyHolder: "", custodyReturnTo: "", custodyDate: "", custodyReason: "", cycleMonths: 12, rev: 1
            }));
            instUp.forEach((x) => window.VoithDB.state.instruments.unshift(x));
            if (typeof window.renderAllViews === "function") window.renderAllViews();
            const res = await window.VoithCloud.saveDelta({ instUpsert: instUp }, []);
            if (res && res.ok) toast(`\u2713 ${instUp.length} novo(s) instrumento(s) gravado(s) no banco SQL!`, "success");
          }
        };
      }
    };

    ov.querySelectorAll("[data-itab]").forEach((b) => {
      b.onclick = () => {
        activeTab = b.getAttribute("data-itab");
        ov.querySelectorAll("[data-itab]").forEach((x) => x.classList.toggle("active", x === b));
        renderPreview();
      };
    });

    ov.querySelector("#vu-imp-parse").onclick = () => {
      parsedRows = parseText(rawInp.value);
      renderPreview();
    };

    document.addEventListener("paste", (ev) => {
      const act = document.activeElement;
      if (act && (act.id === "vu-ai-k" || act.closest("#vu-ai-bar"))) return;
      const items = ev.clipboardData && ev.clipboardData.items;
      if (items) {
        for (let i = 0; i < items.length; i++) {
          if (items[i].type && items[i].type.startsWith("image/")) {
            ev.preventDefault();
            handleImageBlob(items[i].getAsFile());
            return;
          }
        }
      }
      const txt = String(ev.clipboardData?.getData("text/plain") || "").trim();
      if (txt) {
        if (act !== rawInp) { ev.preventDefault(); rawInp.value = txt; }
        setTimeout(() => { parsedRows = parseText(rawInp.value); renderPreview(); }, 30);
      }
    }, { signal: ac.signal });
  };

  const openBatchEditModal = () => {
    const db = window.VoithDB && window.VoithDB.state;
    if (!db || !db.selectedIds || !db.selectedIds.size) { toast("Selecione ao menos um instrumento na tabela.", "warn"); return; }
    const ids = Array.from(db.selectedIds);
    const old = document.getElementById("vu-bedit-modal");
    if (old) old.remove();

    const ov = document.createElement("div");
    ov.id = "vu-bedit-modal";
    ov.style.cssText = "position:fixed;inset:0;z-index:2147482920;background:rgba(15,23,42,.66);display:flex;align-items:center;justify-content:center;padding:14px;font-family:Inter,sans-serif;";
    ov.innerHTML =
      `<div class="vu-modal-card" style="width:min(460px,95vw);background:#fff;border-radius:16px;overflow:hidden;box-shadow:0 24px 60px rgba(0,0,0,.45);">` +
        `<div style="background:linear-gradient(90deg,#002466,#0284c7);color:#fff;padding:14px 18px;display:flex;justify-content:space-between;align-items:center;">` +
          `<strong style="font-size:15px;">Edi\u00e7\u00e3o em Massa (${ids.length} itens)</strong>` +
          `<button type="button" id="vu-be-x" style="border:none;background:transparent;color:#fff;font-size:20px;cursor:pointer;">&times;</button>` +
        `</div>` +
        `<div style="padding:16px 18px;display:grid;gap:11px;font-size:12.5px;">` +
          `<label style="display:grid;gap:4px;font-weight:700;">Campo a alterar:` +
            `<select id="vu-be-field" style="padding:8px;border-radius:8px;border:1px solid #cbd5e1;">` +
              `<option value="proxCal">Pr\u00f3xima Calibra\u00e7\u00e3o (DD/MM/AAAA)</option>` +
              `<option value="local">Local F\u00edsico / Arm\u00e1rio</option>` +
              `<option value="setor">Setor Oficial</option>` +
              `<option value="resp">Respons\u00e1vel / T\u00e9cnico</option>` +
            `</select>` +
          `</label>` +
          `<label style="display:grid;gap:4px;font-weight:700;">Novo valor:` +
            `<input id="vu-be-val" type="text" placeholder="Ex: 30/11/2027 ou Armario T1" style="padding:8px;border-radius:8px;border:1px solid #cbd5e1;">` +
          `</label>` +
        `</div>` +
        `<div class="vu-modal-sub" style="padding:12px 18px;border-top:1px solid #e2e8f0;display:flex;justify-content:flex-end;gap:8px;">` +
          `<button type="button" id="vu-be-cancel" class="vu-btn-sm">Cancelar</button>` +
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
        pushTimelineEvent(it.code, "edit", "Edi\u00e7\u00e3o em Massa", `${field} \u2192 ${val}`);
      });
      if (typeof window.clearBatchSelection === "function") window.clearBatchSelection();
      if (typeof window.renderAllViews === "function") window.renderAllViews();
      const res = await window.VoithCloud.saveDelta({ instUpsert: upserts }, [{ module: "Invent\u00e1rio", action: "Edi\u00e7\u00e3o em Massa", target: `${upserts.length} itens`, field, before: "-", after: val, details: `Aplicou ${field} = ${val}` }]);
      if (res && res.ok) toast(`\u2713 ${upserts.length} instrumento(s) atualizado(s)!`, "success");
    };
  };

  const openSanitationModal = () => {
    FleetStore.syncFromHost(true);
    const old = document.getElementById("vu-san-modal");
    if (old) old.remove();

    const dups = Array.from(FleetStore.dupGroups.entries()).filter(([, a]) => a.length > 1).map(([code, a]) => ({ id: a[0].id, code, desc: a[0].desc, info: `${a.length}x no cadastro`, tag: "Duplicado" }));
    const badDate = FleetStore.list.filter((x) => !x.dateInfo.valid).map((d) => ({ id: d.id, code: d.code, desc: d.desc, info: `Data: ${d.validade || "Vazia"}`, tag: "Data Inv\u00e1lida" }));
    const noLocal = FleetStore.list.filter((x) => !x.local || x.local === "-" || norm(x.local) === "sem local").map((d) => ({ id: d.id, code: d.code, desc: d.desc, info: "Sem local f\u00edsico", tag: "Sem Local" }));
    const noRange = FleetStore.list.filter((x) => !x.hasFaixa).map((d) => ({ id: d.id, code: d.code, desc: d.desc, info: "Sem faixa de medi\u00e7\u00e3o", tag: "Sem Faixa" }));
    const combined = [...dups, ...badDate, ...noLocal.slice(0, 40), ...noRange.slice(0, 40)];

    const ov = document.createElement("div");
    ov.id = "vu-san-modal";
    ov.style.cssText = "position:fixed;inset:0;z-index:2147482920;background:rgba(15,23,42,.68);display:flex;align-items:center;justify-content:center;padding:12px;font-family:Inter,sans-serif;";
    ov.innerHTML =
      `<div class="vu-modal-card" style="width:min(860px,96vw);max-height:88vh;background:#fff;border-radius:16px;overflow:hidden;box-shadow:0 26px 70px rgba(0,0,0,.48);display:flex;flex-direction:column;">` +
        `<div style="background:linear-gradient(90deg,#1e1b4b,#4338ca);color:#fff;padding:14px 20px;display:flex;justify-content:space-between;align-items:center;">` +
          `<div><strong style="font-size:15.5px;">Painel de Saneamento (${FleetStore.list.length} instrumentos)</strong><div style="font-size:11.5px;color:#c7d2fe;">Duplicados: ${dups.length} &bull; Datas Inv\u00e1lidas: ${badDate.length} &bull; Sem Local: ${noLocal.length} &bull; Sem Faixa: ${noRange.length}</div></div>` +
          `<button type="button" id="vu-san-x" style="border:none;background:transparent;color:#fff;font-size:20px;cursor:pointer;">&times;</button>` +
        `</div>` +
        `<div style="padding:15px 18px;overflow-y:auto;display:grid;gap:8px;flex:1;">` +
          (combined.length
            ? combined.map((it) =>
                `<div class="vu-modal-box" style="padding:9px 12px;border-radius:10px;border:1px solid #cbd5e1;display:flex;justify-content:space-between;align-items:center;gap:10px;font-size:12px;">` +
                  `<span><strong style="color:#004899;">${escHtml(it.code)}</strong> \u2014 ${escHtml(it.desc)} <small style="color:#64748b;">(${escHtml(it.info)})</small></span>` +
                  `<div style="display:flex;align-items:center;gap:6px;"><span style="padding:2px 8px;border-radius:999px;background:#eef2ff;color:#3730a3;font-weight:800;font-size:10.5px;">${it.tag}</span>` +
                  `<button type="button" data-san-open="${it.id}" class="vu-btn-sm" style="padding:3px 8px;font-size:11px;">Abrir</button></div>` +
                `</div>`
              ).join("")
            : `<div style="padding:24px;text-align:center;color:#15803d;font-weight:700;">Base 100% saneada!</div>`) +
        `</div>` +
      `</div>`;

    document.body.appendChild(ov);
    ov.querySelector("#vu-san-x").onclick = () => ov.remove();
    ov.onclick = (e) => { if (e.target === ov) ov.remove(); };
    ov.querySelectorAll("[data-san-open]").forEach((b) => {
      b.onclick = () => {
        const id = Number(b.getAttribute("data-san-open"));
        ov.remove();
        if (typeof window.openInspectorModal === "function") window.openInspectorModal(id);
      };
    });
  };

  const openTrashModal = () => {
    const old = document.getElementById("vu-trash-modal");
    if (old) old.remove();

    const ov = document.createElement("div");
    ov.id = "vu-trash-modal";
    ov.style.cssText = "position:fixed;inset:0;z-index:2147482920;background:rgba(15,23,42,.66);display:flex;align-items:center;justify-content:center;padding:14px;font-family:Inter,sans-serif;";

    const draw = () => {
      const items = loadTrash();
      ov.innerHTML =
        `<div class="vu-modal-card" style="width:min(740px,96vw);max-height:86vh;background:#fff;border-radius:16px;overflow:hidden;box-shadow:0 26px 68px rgba(0,0,0,.48);display:flex;flex-direction:column;">` +
          `<div style="background:linear-gradient(90deg,#7f1d1d,#b91c1c);color:#fff;padding:14px 18px;display:flex;justify-content:space-between;align-items:center;">` +
            `<div><strong style="font-size:15.5px;">Lixeira de Instrumentos (${items.length})</strong><div style="font-size:11.5px;color:#fecaca;">Registros exclu\u00eddos ficam protegidos por ${TRASH_DAYS} dias para restaura\u00e7\u00e3o em 1 clique.</div></div>` +
            `<button type="button" id="vu-tr-x" style="border:none;background:transparent;color:#fff;font-size:20px;cursor:pointer;">&times;</button>` +
          `</div>` +
          `<div style="padding:15px 18px;overflow-y:auto;display:grid;gap:9px;flex:1;">` +
            (items.length
              ? items.map((it) => {
                  const daysLeft = Math.max(1, Math.ceil(((it.expiresAt || Date.now()) - Date.now()) / 86400000));
                  return `<div class="vu-modal-box" style="padding:10px 12px;border-radius:10px;border:1px solid #cbd5e1;display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;font-size:12px;">` +
                    `<div><strong style="color:#004899;">${escHtml(it.code)}</strong> \u2014 ${escHtml(it.desc || "Sem descri\u00e7\u00e3o")} <span style="padding:2px 7px;border-radius:999px;background:#fef3c7;color:#92400e;font-size:10.5px;font-weight:800;">Expira em ${daysLeft}d</span><div style="font-size:11px;color:#64748b;margin-top:2px;">Setor: ${escHtml(it.setor || "-")} &bull; Local: ${escHtml(it.local || "-")} &bull; Val: ${escHtml(it.proxCal || "-")}</div></div>` +
                    `<div style="display:flex;gap:6px;"><button type="button" data-tr-res="${escHtml(it.code)}" style="padding:5px 11px;border-radius:8px;border:none;background:#16a34a;color:#fff;font-size:11.5px;font-weight:800;cursor:pointer;">Restaurar</button><button type="button" data-tr-del="${escHtml(it.code)}" class="vu-btn-sm" style="color:#dc2626;">Apagar</button></div>` +
                  `</div>`;
                }).join("")
              : `<div style="padding:26px;text-align:center;color:#64748b;font-size:13px;">A Lixeira est\u00e1 vazia.</div>`) +
          `</div>` +
        `</div>`;

      ov.querySelector("#vu-tr-x").onclick = () => ov.remove();
      ov.querySelectorAll("[data-tr-res]").forEach((b) => {
        b.onclick = async () => {
          const item = items.find((x) => x.code === b.getAttribute("data-tr-res"));
          if (!item || !window.VoithDB || !window.VoithCloud) return;
          if (!window.VoithDB.isEditor()) { toast("Entre no Modo Editor para restaurar.", "warn"); return; }
          const restored = Object.assign({
            id: Date.now(), status: "AUTO", custodyHolder: "", custodyReturnTo: "", custodyDate: "", custodyReason: "", rev: 1
          }, item);
          delete restored.deletedAt; delete restored.expiresAt;
          window.VoithDB.state.instruments.unshift(restored);
          saveTrash(items.filter((x) => x.code !== item.code));
          if (typeof window.renderAllViews === "function") window.renderAllViews();
          await window.VoithCloud.saveDelta({ instUpsert: [restored] }, [{ module: "Lixeira", action: "Restaura\u00e7\u00e3o", target: restored.code, field: "Status", before: "Lixeira", after: "Ativo", details: "Restaurado da Lixeira 30d" }]);
          toast(`\u2713 ${restored.code} restaurado ao Invent\u00e1rio!`, "success");
          draw();
        };
      });
      ov.querySelectorAll("[data-tr-del]").forEach((b) => {
        b.onclick = () => { saveTrash(items.filter((x) => x.code !== b.getAttribute("data-tr-del"))); draw(); };
      });
    };

    document.body.appendChild(ov);
    ov.onclick = (e) => { if (e.target === ov) ov.remove(); };
    draw();
  };

  const openSubstituteModal = (code) => {
    FleetStore.syncFromHost(true);
    const target = FleetStore.map.get(String(code || "").toUpperCase());
    if (!target) { toast("Instrumento n\u00e3o encontrado na base.", "warn"); return; }
    const cands = FleetStore.list.filter((c) =>
      c.code !== target.code && c.typeId === target.typeId &&
      c.dateInfo.valid && c.dateInfo.daysLeft >= 0 &&
      !FleetStore.custodyCodes.has(c.code) && !FleetStore.labCodes.has(c.code) &&
      (target.min === null || c.min === null || (c.min <= target.min && c.max >= target.max))
    );

    const old = document.getElementById("vu-sub-modal");
    if (old) old.remove();
    const ov = document.createElement("div");
    ov.id = "vu-sub-modal";
    ov.style.cssText = "position:fixed;inset:0;z-index:2147482920;background:rgba(15,23,42,.66);display:flex;align-items:center;justify-content:center;padding:14px;font-family:Inter,sans-serif;";
    ov.innerHTML =
      `<div class="vu-modal-card" style="width:min(680px,95vw);max-height:86vh;background:#fff;border-radius:16px;overflow:hidden;box-shadow:0 24px 60px rgba(0,0,0,.45);display:flex;flex-direction:column;">` +
        `<div style="background:linear-gradient(90deg,#002466,#0284c7);color:#fff;padding:14px 18px;display:flex;justify-content:space-between;align-items:center;">` +
          `<strong style="font-size:15px;">Substitutos Dispon\u00edveis para ${escHtml(target.code)} (${cands.length})</strong>` +
          `<button type="button" id="vu-sub-x" style="border:none;background:transparent;color:#fff;font-size:20px;cursor:pointer;">&times;</button>` +
        `</div>` +
        `<div style="padding:14px 18px;overflow-y:auto;display:grid;gap:8px;font-size:12px;">` +
          (cands.length
            ? cands.slice(0, 25).map((c) => `<div class="vu-modal-box" style="padding:10px 12px;border-radius:10px;border:1px solid #bbf7d0;background:#f0fdf4;display:flex;justify-content:space-between;align-items:center;"><span><strong>${escHtml(c.code)}</strong> \u2014 ${escHtml(c.desc)}<br><small>Faixa: ${escHtml(c.faixa || "-")} &bull; Local: <strong>${escHtml(c.local || "Sem local")}</strong> &bull; Val: ${escHtml(c.validade)}</small></span><button type="button" data-sub-open="${c.id}" style="padding:4px 9px;border-radius:8px;border:none;background:#16a34a;color:#fff;font-weight:800;font-size:11px;cursor:pointer;">Abrir</button></div>`).join("")
            : `<div style="padding:18px;text-align:center;color:#64748b;">Nenhum substituto Em Dia e livre encontrado para esta faixa.</div>`) +
        `</div>` +
      `</div>`;
    document.body.appendChild(ov);
    ov.querySelector("#vu-sub-x").onclick = () => ov.remove();
    ov.onclick = (e) => { if (e.target === ov) ov.remove(); };
    ov.querySelectorAll("[data-sub-open]").forEach((b) => {
      b.onclick = () => {
        const id = Number(b.getAttribute("data-sub-open"));
        ov.remove();
        if (typeof window.openInspectorModal === "function") window.openInspectorModal(id);
      };
    });
  };

  const openShortcutsModal = () => {
    const old = document.getElementById("vu-shortcuts-modal");
    if (old) { old.remove(); return; }
    const rows = [
      ["Ctrl + K", "Busca global r\u00e1pida (Spotlight)"],
      ["Alt + N", "Cadastrar Novo Instrumento"],
      ["Alt + I", "Importador / Atualizador Diff Excel / IA"],
      ["Alt + S", "Abrir Painel de Saneamento"],
      ["Alt + E", "Exportar filtro atual em CSV (Excel)"],
      ["Alt + P", "Imprimir / PDF do filtro atual"],
      ["Alt + H", "Mostrar / ocultar atalhos"],
      ["Esc", "Fechar qualquer janela aberta"]
    ];
    const ov = document.createElement("div");
    ov.id = "vu-shortcuts-modal";
    ov.style.cssText = "position:fixed;inset:0;z-index:2147483220;background:rgba(15,23,42,.62);display:flex;align-items:center;justify-content:center;padding:14px;font-family:Inter,sans-serif;";
    ov.innerHTML =
      `<div class="vu-modal-card" style="width:min(440px,94vw);background:#fff;border-radius:16px;overflow:hidden;box-shadow:0 24px 60px rgba(0,0,0,.45);">` +
        `<div style="background:linear-gradient(90deg,#002466,#0055b8);color:#fff;padding:13px 18px;display:flex;justify-content:space-between;align-items:center;"><strong style="font-size:14.5px;">Atalhos de Teclado (PC)</strong><button type="button" id="vu-sc-x" style="border:none;background:transparent;color:#fff;font-size:18px;cursor:pointer;">&times;</button></div>` +
        `<div style="padding:14px 18px;display:grid;gap:7px;">${rows.map(([k, d]) => `<div style="display:flex;justify-content:space-between;align-items:center;gap:12px;padding:6px 0;border-bottom:1px solid rgba(148,163,184,.25);font-size:12.5px;"><span>${d}</span><kbd style="padding:3px 8px;border-radius:6px;background:rgba(148,163,184,.16);font-size:11.5px;font-weight:800;font-family:monospace;">${k}</kbd></div>`).join("")}</div>` +
      `</div>`;
    document.body.appendChild(ov);
    ov.querySelector("#vu-sc-x").onclick = () => ov.remove();
    ov.onclick = (e) => { if (e.target === ov) ov.remove(); };
  };

  /* ==================== 10. MELHORIAS POR ECRÃ (INVENTÁRIO, INSPECTOR, CAUTELA, COMMAND CENTER, ADMIN) ==================== */
  let activeFam = null, activeSub = null;
  const FAMILIES = [
    { id: "dimensional", label: "Dimensional", subs: ["Paqu\u00edmetro", "Micr\u00f4metro", "Rel\u00f3gio", "S\u00fabito", "Imicro", "Folga", "Chaveta", "Rosca", "Tamp\u00e3o", "Anel", "Trena", "R\u00e9gua", "Esquadro", "N\u00edvel", "Goni\u00f4metro"] },
    { id: "torque", label: "Torque & For\u00e7a", subs: ["Torqu\u00edmetro", "Dinam\u00f4metro", "Multiplicador", "Balan\u00e7a"] },
    { id: "press_temp", label: "Press\u00e3o & Temp.", subs: ["Man\u00f4metro", "Vacu\u00f4metro", "Term\u00f4metro", "Termohigr\u00f4metro"] },
    { id: "eletrica", label: "El\u00e9trica", subs: ["Mult\u00edmetro", "Alicate", "Meg\u00f4hmetro", "Tac\u00f4metro"] }
  ];

  const getActiveScreen = () => {
    const active = document.querySelector(".vp-view:not([data-hidden='true'])");
    if (!active) return "command";
    return active.id.replace("view-", "");
  };

  const renderInventoryExtras = () => {
    const invSec = document.getElementById("view-inventory");
    if (!invSec || invSec.getAttribute("data-hidden") === "true") return;

    // 1. Botões no topo do Inventário (Ler Imagem/Diff, Saneamento, Lixeira, CSV, Imprimir)
    const actionBar = invSec.querySelector("button[onclick*='openRondaModal']")?.parentElement;
    if (actionBar && !document.getElementById("vu-inv-tools-added")) {
      const marker = document.createElement("span");
      marker.id = "vu-inv-tools-added";
      marker.style.display = "contents";
      marker.innerHTML =
        `<button type="button" id="vu-open-img-import" class="editor-only vu-btn-sm">Ler Imagem / Excel Diff</button>` +
        `<button type="button" id="vu-saneamento-btn" class="vu-btn-sm">Saneamento</button>` +
        `<button type="button" id="vu-trash-btn" class="editor-only vu-btn-sm">Lixeira (${loadTrash().length})</button>` +
        `<button type="button" id="vu-exp-csv" class="vu-btn-sm" title="Exportar filtro em CSV (Alt+E)">CSV Filtro</button>` +
        `<button type="button" id="vu-exp-print" class="vu-btn-sm" title="Imprimir filtro (Alt+P)">Imprimir</button>`;
      actionBar.appendChild(marker);
      marker.querySelector("#vu-open-img-import").onclick = () => openImporterModal("diff");
      marker.querySelector("#vu-saneamento-btn").onclick = openSanitationModal;
      marker.querySelector("#vu-trash-btn").onclick = openTrashModal;
      marker.querySelector("#vu-exp-csv").onclick = () => exportCurrentFilter(false);
      marker.querySelector("#vu-exp-print").onclick = () => exportCurrentFilter(true);
    } else {
      const trBtn = document.getElementById("vu-trash-btn");
      if (trBtn) trBtn.textContent = `Lixeira (${loadTrash().length})`;
    }

    // 2. Barra de Famílias + Subfiltros
    const qbar = invSec.querySelector(".ck-hscroll");
    if (qbar && !document.getElementById("vu-family-bar")) {
      const box = document.createElement("div");
      box.id = "vu-family-bar";
      box.style.cssText = "display:grid;gap:6px;";

      const draw = () => {
        const famObj = FAMILIES.find((x) => x.id === activeFam);
        box.innerHTML =
          `<div class="vu-strip">` +
            `<span style="font-size:10.5px;font-weight:800;text-transform:uppercase;color:var(--voith-muted);">Fam\u00edlias:</span>` +
            `<button type="button" data-fam="" class="vu-pill ${!activeFam ? "active" : ""}">Todas</button>` +
            FAMILIES.map((f) => `<button type="button" data-fam="${f.id}" class="vu-pill ${activeFam === f.id ? "active" : ""}">${f.label}</button>`).join("") +
          `</div>` +
          (famObj
            ? `<div class="vu-strip" style="background:rgba(2,132,199,.06);">` +
                famObj.subs.map((s) => `<button type="button" data-sub="${escHtml(s)}" class="vu-pill ${activeSub === s ? "active" : ""}">${escHtml(s)}</button>`).join("") +
              `</div>`
            : "");
        const inp = document.getElementById("invSearchInput");
        box.querySelectorAll("[data-fam]").forEach((b) => {
          b.onclick = () => {
            const id = b.getAttribute("data-fam") || null;
            activeFam = activeFam === id ? null : id;
            activeSub = null;
            if (inp) setControlValue(inp, "");
            draw();
          };
        });
        box.querySelectorAll("[data-sub]").forEach((b) => {
          b.onclick = () => {
            const s = b.getAttribute("data-sub");
            activeSub = activeSub === s ? null : s;
            if (inp) setControlValue(inp, activeSub || "");
            draw();
          };
        });
      };
      qbar.insertAdjacentElement("afterend", box);
      draw();
    }

    // 3. Botão "Editar em Massa" dentro do Batch Dock nativo
    const dock = document.getElementById("batchDock");
    if (dock && !dock.querySelector("#vu-dock-bedit")) {
      const custBtn = dock.querySelector("button[onclick*='openBatchCustody']");
      if (custBtn) {
        const btn = document.createElement("button");
        btn.id = "vu-dock-bedit";
        btn.type = "button";
        btn.style.cssText = "padding:6px 12px;border-radius:8px;border:none;background:#38bdf8;color:#0f172a;font-weight:800;font-size:12px;cursor:pointer;";
        btn.textContent = "Editar em Massa";
        btn.onclick = openBatchEditModal;
        custBtn.insertAdjacentElement("beforebegin", btn);
      }
    }
  };

  const renderInspectorExtras = () => {
    const ov = document.getElementById("inspectorOverlay");
    if (!ov || ov.classList.contains("hidden")) return;

    const codeInp = document.getElementById("inspCode");
    const code = codeInp ? String(codeInp.value || "").trim().toUpperCase() : "";

    // 1. Botão Substituto no topo do Inspector
    const custBtn = document.getElementById("inspCustodyQuickBtn");
    if (custBtn && !document.getElementById("vu-find-sub-btn")) {
      const sb = document.createElement("button");
      sb.id = "vu-find-sub-btn"; sb.type = "button"; sb.className = "vu-btn-sm";
      sb.style.padding = "4px 9px";
      sb.textContent = "Substituto";
      sb.onclick = () => {
        const c = String((document.getElementById("inspCode") || {}).value || "").trim().toUpperCase();
        if (c) openSubstituteModal(c);
      };
      custBtn.insertAdjacentElement("afterend", sb);
    }

    // 2. Botões rápidos de renovação (+6m / +1 ano / +2 anos) ao lado de Próx. Calibração
    const dateInp = document.getElementById("inspDate");
    if (dateInp && dateInp.parentElement && !document.getElementById("vu-quick-cal-bar")) {
      const bar = document.createElement("div");
      bar.id = "vu-quick-cal-bar";
      bar.className = "editor-only";
      bar.style.cssText = "display:flex;align-items:center;gap:5px;flex-wrap:wrap;margin-top:5px;";
      bar.innerHTML =
        `<span style="font-size:10.5px;font-weight:800;color:var(--voith-muted);">Renovar:</span>` +
        `<button type="button" data-addm="6" class="vu-btn-sm" style="padding:2px 7px;font-size:10.5px;">+6m</button>` +
        `<button type="button" data-addm="12" class="vu-btn-sm" style="padding:2px 7px;font-size:10.5px;">+1 ano</button>` +
        `<button type="button" data-addm="24" class="vu-btn-sm" style="padding:2px 7px;font-size:10.5px;">+2 anos</button>`;
      bar.querySelectorAll("[data-addm]").forEach((btn) => {
        btn.onclick = () => {
          const months = Number(btn.getAttribute("data-addm"));
          const nextBr = addMonthsToDateBR(months, new Date());
          setControlValue(dateInp, nextBr);
          const curCode = String((document.getElementById("inspCode") || {}).value || "").trim().toUpperCase();
          if (curCode) pushTimelineEvent(curCode, "lab", `Validade renovada (+${months}m)`, `Nova validade: ${nextBr}`);
          toast(`Validade definida para ${nextBr}`, "success");
        };
      });
      dateInp.parentElement.insertAdjacentElement("afterend", bar);
    }
  };

  let activeCustCat = "all";
  const renderCustodyExtras = () => {
    const sec = document.getElementById("view-custody");
    if (!sec || sec.getAttribute("data-hidden") === "true") return;
    const board = document.getElementById("custodyBoardContainer");
    if (!board) return;

    let bar = document.getElementById("vu-custody-reason-bar");
    if (!bar) {
      bar = document.createElement("div");
      bar.id = "vu-custody-reason-bar";
      bar.className = "vu-strip";
      board.insertAdjacentElement("beforebegin", bar);
    }

    const db = window.VoithDB && window.VoithDB.state;
    const inCust = (db && db.instruments || []).filter((i) => String(i.custodyHolder || "").trim());
    const c = { all: inCust.length, bancada: 0, reparo: 0, calibracao: 0 };
    inCust.forEach((it) => {
      const m = norm((it.custodyReason || "") + " " + (it.status || ""));
      if (/(reparo|manutenc|defeito)/.test(m)) c.reparo++;
      else if (/(calibrac|laborat)/.test(m)) c.calibracao++;
      else c.bancada++;
    });

    bar.innerHTML =
      `<span style="font-size:10.5px;font-weight:800;text-transform:uppercase;color:var(--voith-muted);">Tipo:</span>` +
      [["all", `Todos (${c.all})`], ["bancada", `Bancada (${c.bancada})`], ["reparo", `Reparo (${c.reparo})`], ["calibracao", `Calibra\u00e7\u00e3o (${c.calibracao})`]]
        .map(([id, lbl]) => `<button type="button" data-ccat="${id}" class="vu-pill ${activeCustCat === id ? "active" : ""}">${lbl}</button>`).join("") +
      `<button type="button" id="vu-cust-csv" class="vu-btn-sm" style="margin-left:auto;">CSV</button>`;

    bar.querySelectorAll("[data-ccat]").forEach((b) => {
      b.onclick = () => {
        activeCustCat = b.getAttribute("data-ccat");
        const inp = document.getElementById("custodySearchInput");
        if (inp) {
          setControlValue(inp, activeCustCat === "all" ? "" : (activeCustCat === "reparo" ? "reparo" : (activeCustCat === "calibracao" ? "calibr" : "bancada")));
        }
        renderCustodyExtras();
      };
    });
    bar.querySelector("#vu-cust-csv").onclick = () => exportCurrentFilter(false);
  };

  const renderCommandCenterExtras = () => {
    const sec = document.getElementById("view-command");
    if (!sec || sec.getAttribute("data-hidden") === "true") return;
    FleetStore.syncFromHost();
    if (!FleetStore.list.length) return;

    const now = new Date();
    const mNames = ["Jan", "Fev", "Mar", "Abr", "Mai", "Jun", "Jul", "Ago", "Set", "Out", "Nov", "Dez"];
    const buckets = Array.from({ length: 6 }, (_, i) => {
      const d = new Date(now.getFullYear(), now.getMonth() + i, 1);
      return { ym: `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`, lbl: `${mNames[d.getMonth()]}/${String(d.getFullYear()).slice(-2)}`, count: 0 };
    });
    const bMap = new Map(buckets.map((b) => [b.ym, b]));
    let overdue = 0;
    const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    const repByCode = new Map(), repBySec = new Map();

    FleetStore.list.forEach((it) => {
      if (it.dateInfo && it.dateInfo.valid && it.dateInfo.date) {
        if (it.dateInfo.date.getTime() < todayStart) overdue++;
        if (bMap.has(it.dateInfo.ym)) bMap.get(it.dateInfo.ym).count++;
      }
      if (/reparo|manutenc|defeito/i.test(norm(it.obs + " " + it.raw.status + " " + it.raw.custodyReason))) {
        repByCode.set(it.code, (repByCode.get(it.code) || 0) + 1);
        if (it.setor) repBySec.set(it.setor, (repBySec.get(it.setor) || 0) + 1);
      }
    });

    const topItems = Array.from(repByCode.entries()).sort((a, b) => b[1] - a[1]).slice(0, 5);
    const sig = `${FleetStore.list.length}|${overdue}|${buckets.map((b) => b.count).join(",")}|${topItems.length}`;
    let wrap = document.getElementById("vu-cc-analytics");
    if (wrap && wrap.dataset.vuSig === sig) return;
    if (!wrap) {
      wrap = document.createElement("div");
      wrap.id = "vu-cc-analytics";
      sec.appendChild(wrap);
    }
    wrap.dataset.vuSig = sig;

    const maxC = Math.max(1, ...buckets.map((b) => b.count));
    const total6m = buckets.reduce((a, b) => a + b.count, 0);

    wrap.innerHTML =
      `<div class="vu-cc-card">` +
        `<div style="display:flex;justify-content:space-between;align-items:flex-start;gap:10px;flex-wrap:wrap;">` +
          `<div><div style="font-size:10.5px;font-weight:800;letter-spacing:.06em;text-transform:uppercase;color:#0284c7;">Planejamento Metrol\u00f3gico</div><div style="font-size:15px;font-weight:800;margin-top:2px;">Previs\u00e3o de Calibra\u00e7\u00f5es (Pr\u00f3ximos 6 Meses)</div></div>` +
          `<div style="display:flex;gap:6px;"><span style="padding:3px 9px;border-radius:999px;background:rgba(2,132,199,.14);color:#0284c7;font-size:11px;font-weight:800;">6m: ${total6m}</span>${overdue ? `<span style="padding:3px 9px;border-radius:999px;background:rgba(225,29,72,.15);color:#e11d48;font-size:11px;font-weight:800;">Vencidos: ${overdue}</span>` : ""}</div>` +
        `</div>` +
        `<div style="display:grid;grid-template-columns:repeat(6,1fr);gap:8px;align-items:end;height:132px;padding-top:10px;">` +
          buckets.map((b, idx) => {
            const pct = Math.max(8, Math.round((b.count / maxC) * 100));
            return `<button type="button" data-cc-ym="${b.ym}" style="display:flex;flex-direction:column;align-items:center;justify-content:flex-end;height:100%;border:none;background:transparent;cursor:pointer;padding:0;gap:5px;"><span class="vu-cc-bar-num vu-num">${b.count}</span><div style="width:100%;max-width:40px;height:${pct}%;min-height:8px;border-radius:7px 7px 3px 3px;background:${b.count ? (idx === 0 ? "linear-gradient(180deg,#009fe3,#004899)" : "linear-gradient(180deg,#38bdf8,#0284c7)") : "rgba(148,163,184,.25)"};"></div><span style="font-size:11px;font-weight:700;color:var(--voith-muted);">${b.lbl}</span></button>`;
          }).join("") +
        `</div>` +
      `</div>` +
      `<div class="vu-cc-card">` +
        `<div><div style="font-size:10.5px;font-weight:800;letter-spacing:.06em;text-transform:uppercase;color:#e11d48;">Confiabilidade &amp; Manuten\u00e7\u00e3o</div><div style="font-size:15px;font-weight:800;margin-top:2px;">Ranking de Reparos Recorrentes</div></div>` +
        (topItems.length
          ? `<div style="display:grid;gap:6px;">${topItems.map(([code, cnt], i) => {
              const ref = FleetStore.map.get(code);
              return `<div class="vu-modal-box" style="display:flex;justify-content:space-between;align-items:center;padding:8px 10px;border-radius:9px;border:1px solid var(--voith-border);font-size:12px;"><span><strong>#${i + 1} ${escHtml(code)}</strong>${ref ? ` \u2014 ${escHtml(ref.desc)}` : ""}</span><span style="padding:2px 8px;border-radius:999px;background:rgba(225,29,72,.15);color:#e11d48;font-size:11px;font-weight:800;">${cnt}x</span></div>`;
            }).join("")}</div>`
          : `<div style="padding:14px;border-radius:10px;border:1px dashed var(--voith-border-strong);font-size:12px;color:var(--voith-muted);">Nenhum reparo recorrente no momento.</div>`) +
      `</div>`;

    wrap.querySelectorAll("[data-cc-ym]").forEach((btn) => {
      btn.onclick = () => {
        if (typeof window.jumpToInventoryFilter === "function") {
          window.jumpToInventoryFilter({ month: btn.getAttribute("data-cc-ym") });
        }
      };
    });
  };

  const renderAdminSyncBar = () => {
    const adm = document.getElementById("adminUsersModal");
    if (!adm || adm.classList.contains("hidden") || adm.querySelector("#vu-adm-sync-bar")) return;
    const pane = document.getElementById("admPaneUsers");
    if (!pane) return;
    const sql = `create table if not exists public.voith_suite_meta (id text primary key, payload jsonb not null default '{}'::jsonb, updated_at timestamptz default now()); alter table public.voith_suite_meta enable row level security; create policy "allow_all" on public.voith_suite_meta for all using (true) with check (true);`;
    const bar = document.createElement("div");
    bar.id = "vu-adm-sync-bar";
    bar.style.cssText = "padding:10px 12px;border-radius:10px;background:rgba(2,132,199,.1);border:1px solid rgba(2,132,199,.3);display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;font-size:11.5px;";
    bar.innerHTML =
      `<span><strong>Sincroniza\u00e7\u00e3o PC &harr; Celular (Hist\u00f3rico &amp; Lixeira):</strong></span>` +
      `<div style="display:flex;gap:6px;"><button type="button" id="vu-copy-sql" class="vu-btn-sm">Copiar SQL Supabase</button><button type="button" id="vu-sync-now" class="vu-btn-sm">Sincronizar Agora</button></div>`;
    bar.querySelector("#vu-copy-sql").onclick = async () => { await copyText(sql); toast("SQL copiado! Cole no SQL Editor do Supabase e clique em Run.", "success", 4500); };
    bar.querySelector("#vu-sync-now").onclick = async () => { await syncExtraMetaWithCloud(true); toast("Sincroniza\u00e7\u00e3o enviada para a nuvem!", "success"); };
    pane.appendChild(bar);
  };

  /* ==================== 11. MOTOR UNIFICADO (1 OBSERVER + ROTEADOR + ATALHOS) ==================== */
  let rafScheduled = false;
  const runPass = () => {
    rafScheduled = false;
    const isDark = document.documentElement.classList.contains("dark") || document.body.classList.contains("dark");
    document.documentElement.classList.toggle("vu-dark", isDark);

    const screen = getActiveScreen();
    if (screen === "inventory") renderInventoryExtras();
    else if (screen === "custody") renderCustodyExtras();
    else if (screen === "command") renderCommandCenterExtras();

    renderInspectorExtras();
    renderCustodyReturnValidityUI();
    renderAdminSyncBar();
  };

  const schedulePass = () => {
    if (rafScheduled || document.hidden) return;
    rafScheduled = true;
    requestAnimationFrame(runPass);
  };

  const initEngine = () => {
    injectUnifiedStyles();
    hookSoftDelete();
    FleetStore.syncFromHost(true);
    schedulePass();

    const obs = new MutationObserver((muts) => {
      for (let i = 0; i < muts.length; i++) {
        const t = muts[i].target;
        if (t && t.nodeType === 1 && ((t.id && t.id.startsWith("vu-")) || (t.closest && t.closest("[id^='vu-']")))) continue;
        schedulePass();
        break;
      }
    });
    obs.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["class", "data-hidden", "hidden"] });

    // Atualiza o bloco de validade imediatamente ao mudar o select de status da Cautela
    document.addEventListener("change", (ev) => {
      if (ev.target && ev.target.id === "custStatusSel") renderCustodyReturnValidityUI();
    }, true);

    // Debounce de 180ms para Busca por Medida no Inventário
    let rangeTimer = null;
    document.addEventListener("input", (ev) => {
      if (ev.target && ev.target.id === "invSearchInput") {
        clearTimeout(rangeTimer);
        rangeTimer = setTimeout(() => handleSmartRangeSearch(ev.target), 180);
      }
    }, true);

    // Clique delegado único
    document.addEventListener("click", (ev) => {
      if (ddBox && ddBox.style.display !== "none" && !ddBox.contains(ev.target) && ev.target !== ddAnchor) closeDd();
      setTimeout(schedulePass, 80);
    }, true);

    // Atalhos de teclado no PC + Esc
    document.addEventListener("keydown", (ev) => {
      if (ev.key === "Escape") {
        if (ddBox && ddBox.style.display !== "none") { closeDd(); return; }
        const top = Array.from(document.querySelectorAll("[id^='vu-'][id$='-modal']")).pop();
        if (top) { top.remove(); ev.preventDefault(); }
        return;
      }
      if (!ev.altKey || ev.ctrlKey || ev.metaKey) return;
      const act = document.activeElement;
      if (act && (act.tagName === "INPUT" || act.tagName === "TEXTAREA" || act.tagName === "SELECT")) return;
      const k = String(ev.key || "").toLowerCase();
      if (k === "n" && typeof window.openInspectorModal === "function") { ev.preventDefault(); window.openInspectorModal(-1); }
      else if (k === "i") { ev.preventDefault(); openImporterModal("diff"); }
      else if (k === "s") { ev.preventDefault(); openSanitationModal(); }
      else if (k === "c" && typeof window.openBatchCustody === "function") { ev.preventDefault(); window.openBatchCustody(); }
      else if (k === "e") { ev.preventDefault(); exportCurrentFilter(false); }
      else if (k === "p") { ev.preventDefault(); exportCurrentFilter(true); }
      else if (k === "h") { ev.preventDefault(); openShortcutsModal(); }
    }, true);
  };

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", initEngine, { once: true });
  else initEngine();

  /* ==================== 12. API PÚBLICA COMPATÍVEL COM INDEX.HTML ==================== */
  window.VoithCore = {
    __v51: true,
    fleet: FleetStore,
    utils: { norm, sleep, escHtml, isVisible, setControlValue, getFieldHint, parseDateInfo, addMonthsToDateBR, parseRange, copyText, toast },
    cloud: { syncExtraMetaWithCloud, pushTimelineEvent, flushOfflineQueue }
  };

  window.VoithUpgrade = Object.assign({}, window.VoithUpgrade || {}, {
    init: () => { FleetStore.syncFromHost(true); schedulePass(); },
    loadSessionProfile: () => { schedulePass(); },
    setPendingMutations: (count) => { hostPendingMutations = Number(count || 0); updateCloudPill(false); },
    openRbacAdminModal: () => { toast("Perfis ativos via Painel Administrativo (Usu\u00e1rios & Logins).", "info"); },
    openImageImportModal: (tab) => openImporterModal(tab || "diff"),
    openSanitationModal,
    openTrashModal,
    openBatchEditModal,
    openSubstituteModal,
    openShortcutsModal,
    exportCurrentFilter,
    pushTimelineEvent,
    showToast: toast
  });
})();