/* ============================================================================
 * VOITH TURBO — UPGRADE SUITE v6.1 (CLEAN CORE + EXECUTIVE VOITH IA)
 * - 1 único MutationObserver + 1 único FleetStore direto do VoithDB
 * - Voith IA Executivo conectado à Edge Function Supabase (voith-ai-proxy)
 *   com respostas em tabela estruturada, Cautela por Frase/Voz, Resumos/Lab
 *   e aba + botões "Ler Imagem" restaurados (sem autofill de senha)
 * - Mantém: Clonar, Busca Fuzzy (Inventário + Ctrl+K), Painel de Saúde do
 *   Sistema, Validade na volta da Cautela (só Aguardando Calibração), Diff
 *   Excel, Edição em Massa, Lixeira 30d, Saneamento, Substituto e Atalhos.
 * ============================================================================ */
(() => {
  "use strict";

  if (window.VoithCore && window.VoithCore.__v61) return;

  /* ==================== 1. UTILITÁRIOS ÚNICOS ==================== */
  const norm = (s) => String(s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const escHtml = (s) => String(s || "")
    .replace(/&/g, "&amp;").replace(/</g, "&lt;")
    .replace(/>/g, "&gt;").replace(/"/g, "&quot;");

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
      const t = norm(str);
      const opts = Array.from(el.options || []);
      const hit =
        opts.find((o) => norm(o.value) === t || norm(o.textContent) === t) ||
        opts.find((o) => norm(o.textContent).includes(t) || (t.length >= 4 && t.includes(norm(o.textContent))));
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

  const damerauLevenshtein = (a, b) => {
    const m = a.length, n = b.length;
    if (!m) return n;
    if (!n) return m;
    const d = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0));
    for (let i = 0; i <= m; i++) d[i][0] = i;
    for (let j = 0; j <= n; j++) d[0][j] = j;
    for (let i = 1; i <= m; i++) {
      for (let j = 1; j <= n; j++) {
        const cost = a[i - 1] === b[j - 1] ? 0 : 1;
        d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost);
        if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
          d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
        }
      }
    }
    return d[m][n];
  };

  const _phonCache = new Map();
  const phoneticNorm = (s) => {
    const k = String(s || "");
    if (_phonCache.has(k)) return _phonCache.get(k);
    let t = norm(k);
    if (!t || /\d/.test(t) || t.length < 4) {
      _phonCache.set(k, t);
      return t;
    }
    t = t
      .replace(/ch/g, "#1").replace(/lh/g, "#2").replace(/nh/g, "#3")
      .replace(/ph/g, "f")
      .replace(/h/g, "")
      .replace(/#1/g, "x").replace(/#2/g, "lh").replace(/#3/g, "nh")
      .replace(/qu(?=[ei])/g, "k").replace(/qu/g, "ku")
      .replace(/c(?=[ei])/g, "s").replace(/c/g, "k")
      .replace(/g(?=[ei])/g, "j")
      .replace(/z/g, "s")
      .replace(/y/g, "i")
      .replace(/w/g, "v")
      .replace(/([a-z])\1+/g, "$1");
    if (_phonCache.size > 4000) _phonCache.clear();
    _phonCache.set(k, t);
    return t;
  };

  const fuzzyTokenScore = (queryToken, haystackWords, haystackPhonWords) => {
    if (!queryToken) return 10;
    const qt = norm(queryToken);
    const qPhon = phoneticNorm(qt);
    const qHasDigit = /\d/.test(qt);
    let best = 0;

    for (let i = 0; i < haystackWords.length; i++) {
      const w = haystackWords[i];
      if (!w) continue;
      if (w === qt) return 100;
      if (w.startsWith(qt)) { best = Math.max(best, 90); continue; }
      if (qt.length >= 3 && w.includes(qt)) { best = Math.max(best, 78); continue; }
      // Bloqueia falso positivo com palavras curtas (ex: "meghometro" casando com "m" de "M 180X4")
      if (w.length >= 4 && w.length >= qt.length - 2 && qt.includes(w)) { best = Math.max(best, 72); continue; }

      if (qHasDigit || qt.length < 4 || w.length < 4) continue;

      const wPhon = haystackPhonWords ? haystackPhonWords[i] : phoneticNorm(w);
      if (wPhon === qPhon) { best = Math.max(best, 94); continue; }
      if (qPhon.length >= 4 && wPhon.startsWith(qPhon)) { best = Math.max(best, 84); continue; }

      const maxDist = qt.length >= 8 ? 2 : 1;
      if (Math.abs(w.length - qt.length) <= maxDist) {
        const dist = damerauLevenshtein(qt, w);
        if (dist <= maxDist) { best = Math.max(best, dist === 1 ? 70 : 52); continue; }
      }
      if (Math.abs(wPhon.length - qPhon.length) <= maxDist) {
        const pDist = damerauLevenshtein(qPhon, wPhon);
        if (pDist <= maxDist) { best = Math.max(best, pDist === 1 ? 66 : 48); continue; }
      }
      if (w.length > qt.length && qt.length >= 5) {
        const prefDist = damerauLevenshtein(qt, w.slice(0, qt.length));
        if (prefDist <= 1) best = Math.max(best, 60);
      }
    }
    return best;
  };

  const fuzzyWordMatch = (queryToken, haystackWords) => fuzzyTokenScore(queryToken, haystackWords) > 0;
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

  const addMonthsBR = (months, baseDate = new Date()) => {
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

  /* ==================== 2. INDEXEDDB (SWR 24H + STATS) ==================== */
  const IDB_NAME = "voith_metrologia_engine_v6";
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

  const getIdbStats = async () => {
    const swr = (await idbOp(STORE_SWR, "readonly", (s) => s.getAll())) || [];
    const queue = (await idbOp(STORE_QUEUE, "readonly", (s) => s.getAll())) || [];
    let bytes = 0;
    swr.forEach((x) => { bytes += (x && x.body ? x.body.length : 0) * 2; });
    return { swrCount: swr.length, queueCount: queue.length, swrKb: (bytes / 1024).toFixed(1) };
  };

  const clearLocalCacheSafely = async () => {
    await idbOp(STORE_SWR, "readwrite", (s) => s.clear());
    try {
      localStorage.removeItem("voith_state_cache_v16");
      localStorage.removeItem("voith_cached_release_v16");
    } catch (_) {}
    toast("Cache local limpo com seguran\u00e7a! Recarregando do Supabase...", "success");
    if (window.VoithCloud && typeof window.VoithCloud.loadState === "function") {
      await window.VoithCloud.loadState(true, false);
    }
    renderSystemHealthCard(true);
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
  }, 4000);

  /* ==================== 3. FLEETSTORE ÚNICO (DIRETO DO VOITHDB) ==================== */
  const TYPE_RULES = [
    { id: "paquimetro", label: "Paqu\u00edmetro", re: /paquim/i },
    { id: "micrometro", label: "Micr\u00f4metro", re: /microm/i },
    { id: "torquimetro", label: "Torqu\u00edmetro", re: /torquim|torquead/i },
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
    lastSig: "",

    sync(force = false) {
      const db = window.VoithDB && window.VoithDB.state;
      if (!db || !Array.isArray(db.instruments)) return;
      const sig = `${db.dataVersion || 0}|${db.instruments.length}|${(db.history || []).length}`;
      if (!force && sig === this.lastSig && this.list.length) return;
      this.lastSig = sig;

      const map = new Map();
      const dupGroups = new Map();
      this.custodyCodes.clear();
      this.labCodes.clear();

      (db.history || []).forEach((h) => {
        if (h && h.status !== "CONCLU\u00cdDO" && h.code) {
          this.labCodes.add(String(h.code).trim().toUpperCase());
        }
      });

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
        const effStatus = typeof window.getEffectiveStatus === "function" ? window.getEffectiveStatus(o) : (o.status || "");

        if (String(o.custodyHolder || "").trim()) this.custodyCodes.add(code);
        if (/aguardando|reparo|laborat/i.test(norm(effStatus))) this.labCodes.add(code);

        const searchStr = norm(`${code} ${desc} ${setor} ${local} ${resp} ${cc} ${o.custodyHolder || ""} ${range.display} ${effStatus}`);
        const wordsArr = searchStr.split(/[^a-z0-9]+/).filter(Boolean);
        const primaryArr = norm(`${code} ${desc}`).split(/[^a-z0-9]+/).filter(Boolean);
        const item = {
          id: o.id, raw: o, code, desc, setor, local, resp, cc, obs, effStatus,
          validade: dateInfo.str || String(o.proxCal || "").trim(),
          dateInfo, faixa: range.display, hasFaixa: range.hasFaixa, min: range.min, max: range.max,
          typeId: typeInfo.id, typeLabel: typeInfo.label,
          _search: searchStr,
          _words: wordsArr,
          _phonWords: wordsArr.map((w) => phoneticNorm(w)),
          _primaryWords: primaryArr,
          _primaryPhonWords: primaryArr.map((w) => phoneticNorm(w))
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

  /* ==================== 4. FETCH UNIFICADO + SYNC METADADOS ==================== */
  const TIMELINE_KEY = "voith_instrument_timeline_v1";
  const TRASH_KEY = "voith_trash_bin_v1";
  const LOST_META_KEY = "voith_lost_meta_v1";
  const RBAC_META_KEY = "voith_rbac_policy_v1";
  const GEMINI_KEY_STORAGE = "voith_gemini_api_key_v1";
  const TRASH_DAYS = 30;
  const nativeFetch = typeof window.fetch === "function" ? window.fetch.bind(window) : null;
  let inFlightWrites = 0;
  let hostPendingMutations = 0;
  let metaSyncDisabled = false;

  // Limpa qualquer senha preenchida acidentalmente pelo autofill no localStorage
  try {
    const savedK = String(localStorage.getItem(GEMINI_KEY_STORAGE) || "").trim();
    if (savedK && !/^(AIza|AQ\.)/.test(savedK)) localStorage.removeItem(GEMINI_KEY_STORAGE);
  } catch (_) {}

  const updateCloudPill = (justFinished = false) => {
    let pill = document.getElementById("vu-cloud-sync-pill");
    if (hostPendingMutations > 0) {
      if (!pill) {
        pill = document.createElement("button");
        pill.type = "button";
        pill.id = "vu-cloud-sync-pill";
        document.body.appendChild(pill);
      }
      pill.style.cssText = "position:fixed;top:12px;right:14px;z-index:2147483340;padding:7px 13px;border-radius:999px;background:#92400e;color:#fef3c7;border:1px solid #fbbf24;font-size:11.5px;font-weight:800;font-family:Inter,system-ui,sans-serif;display:inline-flex;align-items:center;gap:8px;box-shadow:0 10px 28px rgba(0,0,0,.38);cursor:pointer;";
      pill.innerHTML = `<span style="width:8px;height:8px;border-radius:50%;background:#fbbf24;display:inline-block;"></span><span>Pendente (${hostPendingMutations}) \u2022 Enviar</span>`;
      pill.onclick = () => { if (typeof window.retryOfflineSyncNow === "function") window.retryOfflineSyncNow(); };
      return;
    }
    if (inFlightWrites > 0) {
      if (!pill) { pill = document.createElement("div"); pill.id = "vu-cloud-sync-pill"; document.body.appendChild(pill); }
      pill.onclick = null;
      pill.style.cssText = "position:fixed;top:12px;right:14px;z-index:2147483340;padding:7px 12px;border-radius:999px;background:#0b1f44;color:#e0f2fe;border:1px solid #38bdf8;font-size:11.5px;font-weight:800;font-family:Inter,system-ui,sans-serif;display:inline-flex;align-items:center;gap:8px;pointer-events:none;";
      pill.innerHTML = `<span style="width:11px;height:11px;border-radius:50%;border:2px solid rgba(125,211,252,.3);border-top-color:#38bdf8;display:inline-block;animation:vuSpin .75s linear infinite;"></span><span>Salvando na nuvem...</span>`;
    } else if (justFinished && pill) {
      pill.style.background = "#064e3b"; pill.style.borderColor = "#34d399"; pill.style.color = "#d1fae5";
      pill.innerHTML = `<span>\u2713 Salvo na nuvem</span>`;
      setTimeout(() => { if (pill && pill.isConnected && inFlightWrites === 0 && hostPendingMutations === 0) pill.remove(); }, 1600);
    } else if (pill && !justFinished) {
      pill.remove();
    }
  };

  const syncExtraMetaWithCloud = async (pushLocal = false) => {
  const cfg = window.VOITH_CONFIG || {};
  if (!cfg.SUPABASE_URL || !cfg.SUPABASE_KEY || metaSyncDisabled || !nativeFetch || !navigator.onLine) return;
  // Desativa chamadas diretas ao endpoint inexistente /rest/v1/voith_suite_meta para evitar 404 na rede
  metaSyncDisabled = true;
  return;
};

  if (nativeFetch) {
    window.fetch = async function (...args) {
      const reqUrl = typeof args[0] === "string" ? args[0] : (args[0] && args[0].url) || "";
      const initObj = args[1] || {};
      const method = String(initObj.method || (args[0] && args[0].method) || "GET").toUpperCase();
      const isLoad = reqUrl.includes("voith_load_state");
      const isMutRpc = reqUrl.includes("/rpc/voith_rpc") && method === "POST" &&
        typeof initObj.body === "string" &&
        !/"action"\s*:\s*"(validate_token|list_|get_|log_telemetry|login|logout)/.test(initObj.body);

      if (isMutRpc) {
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
          throw err;
        }
      }

      if (isLoad) {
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
    if (inFlightWrites > 0) {
      ev.preventDefault();
      ev.returnValue = "H\u00e1 altera\u00e7\u00f5es sendo gravadas na nuvem.";
      return ev.returnValue;
    }
  });

  /* ==================== 5. MOTOR VOITH IA (EDGE FUNCTION SUPABASE + FALLBACK) ==================== */
  const hasAiBackend = () => Boolean((window.VOITH_CONFIG && window.VOITH_CONFIG.SUPABASE_URL) || localStorage.getItem(GEMINI_KEY_STORAGE));

  const callGeminiApi = async (parts, opts = {}) => {
    const cfg = window.VOITH_CONFIG || {};
    const localKey = String(localStorage.getItem(GEMINI_KEY_STORAGE) || "").trim();
    let proxyErr = "";

    if (cfg.SUPABASE_URL) {
      const proxyUrl = `${String(cfg.SUPABASE_URL).replace(/\/+$/, "")}/functions/v1/voith-ai-proxy`;
      const hdrs = { "Content-Type": "application/json" };
      if (cfg.SUPABASE_KEY) {
        hdrs.apikey = cfg.SUPABASE_KEY;
        if (String(cfg.SUPABASE_KEY).startsWith("eyJ")) hdrs.Authorization = `Bearer ${cfg.SUPABASE_KEY}`;
      }
      try {
        const res = await nativeFetch(proxyUrl, {
          method: "POST",
          headers: hdrs,
          body: JSON.stringify({
            parts,
            temperature: opts.temperature != null ? opts.temperature : 0.15,
            jsonMode: Boolean(opts.jsonMode)
          })
        });
        const data = await res.json().catch(() => ({}));
        if (res.ok && data && data.text) return String(data.text).trim();
        proxyErr = (data && data.error) ? data.error : `Proxy HTTP ${res.status}`;
      } catch (e) {
        proxyErr = e && e.message ? e.message : "Falha ao conectar no proxy Supabase.";
      }
    }

    if (!localKey) throw new Error(proxyErr || "NO_KEY");

    const models = ["gemini-3.5-flash-lite", "gemini-3.5-flash", "gemini-2.5-flash"];
    let lastErr = proxyErr || "Erro ao chamar Gemini API.";
    for (let i = 0; i < models.length; i++) {
      try {
        const res = await nativeFetch(`https://generativelanguage.googleapis.com/v1beta/models/${models[i]}:generateContent?key=${encodeURIComponent(localKey)}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            contents: [{ role: "user", parts }],
            generationConfig: {
              temperature: opts.temperature != null ? opts.temperature : 0.15,
              ...(opts.jsonMode ? { responseMimeType: "application/json" } : {})
            }
          })
        });
        if (!res.ok) {
          let detail = `HTTP ${res.status}`;
          try { const j = await res.json(); if (j?.error?.message) detail = j.error.message; } catch (_) {}
          lastErr = detail;
          continue;
        }
        const json = await res.json();
        const text = json?.candidates?.[0]?.content?.parts?.map((p) => p.text || "").join("\n") || "";
        if (text.trim()) return text.trim();
      } catch (e) { lastErr = e?.message || "Erro de rede."; }
    }
    throw new Error(lastErr);
  };

  const buildCompactFleetContext = () => {
    FleetStore.sync();
    const db = window.VoithDB && window.VoithDB.state;
    const todayStr = new Date().toLocaleDateString("pt-BR");
    const instLines = FleetStore.list.map((it) =>
      `${it.code}|${it.desc}|${it.faixa || "-"}|${it.setor || "-"}|${it.local || "-"}|${it.validade || "-"}|${it.effStatus}|${it.raw.custodyHolder || ""}`
    );
    const today = new Date(); today.setHours(0, 0, 0, 0);
    const labOpen = (db?.history || []).filter((h) => h.status !== "CONCLU\u00cdDO").map((h) => {
      const di = parseDateInfo(h.dateEnvio);
      const daysOut = di.valid && di.date ? Math.max(0, Math.floor((today.getTime() - di.date.getTime()) / 86400000)) : "?";
      return `${h.code}|${h.desc || ""}|Lab:${h.lab || "-"}|Envio:${h.dateEnvio || "-"}|DiasFora:${daysOut}|Prev:${h.datePrev || "-"}|Obs:${h.obs || ""}`;
    });
    return {
      todayStr,
      total: FleetStore.list.length,
      instText: `DATA_HOJE: ${todayStr}\nFORMATO_FROTA: CODIGO|DESCRICAO|FAIXA|SETOR|LOCAL|VALIDADE|STATUS|EM_POSSE\n` + instLines.join("\n"),
      labText: labOpen.length ? (`\nLABORATORIO_ABERTO (${labOpen.length}):\n` + labOpen.join("\n")) : "\nLABORATORIO_ABERTO: nenhum."
    };
  };

  const resolveInstrumentByHint = (hint) => {
    FleetStore.sync();
    const clean = String(hint || "").trim().toUpperCase().replace(/\s+/g, "").replace(/[^A-Z0-9-]/g, "");
    if (!clean || clean.length < 3) return null;
    if (FleetStore.map.has(clean)) return FleetStore.map.get(clean);
    const byEnd = FleetStore.list.filter((it) => it.code.endsWith(clean));
    if (byEnd.length === 1) return byEnd[0];
    const byInc = FleetStore.list.filter((it) => it.code.includes(clean));
    return byInc.length === 1 ? byInc[0] : (byInc[0] || null);
  };

  const extractSpokenDateBR = (raw) => {
    const s = String(raw || "").trim();
    const numHit = s.match(/\b(\d{1,2})[\/.-](\d{1,2})[\/.-](\d{2,4})\b/);
    if (numHit) {
      const pi = parseDateInfo(`${numHit[1]}/${numHit[2]}/${numHit[3]}`);
      if (pi.valid) return pi.str;
    }
    const months = { janeiro: 1, fevereiro: 2, marco: 3, abril: 4, maio: 5, junho: 6, julho: 7, agosto: 8, setembro: 9, outubro: 10, novembro: 11, dezembro: 12 };
    const extHit = norm(s).match(/\b(\d{1,2})\s+de\s+([a-z]+)\s+de\s+(\d{4})\b/);
    if (extHit && months[extHit[2]]) {
      const pi = parseDateInfo(`${extHit[1]}/${months[extHit[2]]}/${extHit[3]}`);
      if (pi.valid) return pi.str;
    }
    return "";
  };

  const localParseCustodyPhrase = (phrase) => {
    const raw = String(phrase || "").trim();
    const n = norm(raw);
    const isReturn = /\b(voltou|voltaram|retornou|retornaram|devolv|chegou|chegaram|encerrar)\b/.test(n);

    // Captura multiplos codigos mesmo quando o ditado por voz separa numeros com espaco (ex: "AC 409 982")
    const joined = raw.replace(/\b([A-Z]{2,4})\s+(\d{3})\s+(\d{3})\b/gi, "$1$2$3")
                      .replace(/\b([A-Z]{2,4})\s+(\d{4,7})\b/gi, "$1$2")
                      .replace(/\b(\d{3})\s+(\d{3})\b/g, "$1$2");
    const withoutDates = joined.replace(/\b\d{1,2}[\/.-]\d{1,2}[\/.-]\d{2,4}\b/g, " ");
    const matches = withoutDates.match(/\b([A-Z]{2,4}[-]?\d{4,7}[A-Z0-9-]*|\d{4,7})\b/gi) || [];
    const codes = Array.from(new Set(matches.map((c) => c.toUpperCase())));

    const holderM = raw.match(/\b(?:pro|para o|para a|para|com o|com a|com|pelo|pela|p\/)\s+([A-Z\u00c0-\u00dd][a-z\u00e0-\u00ff]+(?:\s+[A-Z\u00c0-\u00dd][a-z\u00e0-\u00ff]+)?)/i);
    const retM = raw.match(/\b(?:devolver(?:\s+no|\s+na|\s+em|\s+para|\s+p\/)?|guard[ao]r?(?:\s+no|\s+na|\s+em)?|armario|setor|local)\s+([^,.;]+)/i);
    const motM = raw.match(/\b(?:motivo)\s+([^,.;]+)/i);
    const newValidDate = extractSpokenDateBR(raw);

    let status = "__KEEP__";
    if (!isReturn) {
      if (/calibr/.test(n)) status = "AGUARDANDO CALIBRA\u00c7\u00c3O";
      else if (/reparo|manutenc|defeito|consert/.test(n)) status = "EM REPARO";
    }

    return {
      action: isReturn ? "return" : "checkout",
      codes,
      holder: holderM ? holderM[1].trim() : (status === "AGUARDANDO CALIBRA\u00c7\u00c3O" ? "Laborat\u00f3rio / Calibra\u00e7\u00e3o" : ""),
      returnTo: retM ? retM[1].trim() : "",
      reason: motM ? motM[1].trim() : (status === "AGUARDANDO CALIBRA\u00c7\u00c3O" ? "Levado para calibra\u00e7\u00e3o" : (status === "EM REPARO" ? "Encaminhado para reparo" : "Empr\u00e9stimo operacional")),
      status,
      newValidDate
    };
  };

  const commitBatchVoiceCustody = async (items, opts) => {
    if (!window.VoithDB?.isEditor()) {
      toast("Entre no Modo Editor para atualizar cautelas.", "warn");
      if (typeof window.openLoginModal === "function") window.openLoginModal();
      return false;
    }
    if (!items.length) {
      toast("Selecione ao menos um instrumento.", "warn");
      return false;
    }

    window.VoithDB.pushUndo(opts.action === "return" ? "Devolu\u00e7\u00e3o por Voz/IA" : "Cautela por Voz/IA");
    const todayBr = new Date().toLocaleDateString("pt-BR");
    const upserts = [];
    const audits = [];

    items.forEach((it) => {
      const raw = it.raw;
      raw._baseRev = raw.rev || 1;
      raw._baseSnapshot = window.VoithDB.makeItemSnapshot(raw);

      if (opts.action === "return") {
        const prevValid = raw.proxCal || "-";
        if (opts.newValidDate) raw.proxCal = opts.newValidDate;
        raw.status = "AUTO";
        if (opts.returnTo) raw.local = opts.returnTo;
        else if (raw.custodyReturnTo) raw.local = raw.custodyReturnTo;
        raw.custodyHolder = "";
        raw.custodyReturnTo = "";
        raw.custodyDate = "";
        raw.custodyReason = "";
        pushTimelineEvent(it.code, "lab", "Volta da calibra\u00e7\u00e3o (Voith IA)", opts.newValidDate ? `Nova validade: ${opts.newValidDate}` : "Cautela encerrada");
        audits.push({
          module: "Cautela", action: "Devolu\u00e7\u00e3o IA", target: it.code,
          field: "Validade / Cautela", before: prevValid,
          after: opts.newValidDate ? `Val: ${opts.newValidDate} (Livre)` : "Livre",
          details: "Registrado via Voith IA (Voz/Texto)"
        });
      } else {
        const holder = String(opts.holder || "").trim() || "Calibra\u00e7\u00e3o / Campo";
        raw.custodyHolder = holder;
        if (opts.returnTo) raw.custodyReturnTo = opts.returnTo;
        else if (!raw.custodyReturnTo && raw.local) raw.custodyReturnTo = raw.local;
        raw.custodyDate = todayBr;
        raw.custodyReason = String(opts.reason || "Levado para calibra\u00e7\u00e3o").trim();
        if (opts.status && opts.status !== "__KEEP__") raw.status = opts.status;
        pushTimelineEvent(it.code, "custody", "Cautela registrada (Voith IA)", `${holder} \u2022 ${raw.custodyReason}`);
        audits.push({
          module: "Cautela", action: "Cautela IA", target: it.code,
          field: "Cautela / Status", before: it.effStatus || "-",
          after: `${holder} (${opts.status && opts.status !== "__KEEP__" ? opts.status : it.effStatus})`,
          details: raw.custodyReason
        });
      }
      upserts.push(raw);
    });

    if (typeof window.renderAllViews === "function") window.renderAllViews();
    const res = await window.VoithCloud.saveDelta({ instUpsert: upserts }, audits);
    if (res?.ok) {
      toast(
        opts.action === "return"
          ? `\u2713 ${upserts.length} instrumento(s) devolvido(s)${opts.newValidDate ? " com validade " + opts.newValidDate : ""}!`
          : `\u2713 Cautela atualizada para ${upserts.length} instrumento(s)!`,
        "success",
        4800
      );
      return true;
    }
    toast("Salvo localmente; sincronizando com o servidor...", "warn");
    return true;
  };
  const buildExecutiveSummaryLocal = () => {
    FleetStore.sync();
    const db = window.VoithDB && window.VoithDB.state;
    const ref = window.VoithDB ? window.VoithDB.getRefDate() : new Date();
    const total = FleetStore.list.length;
    let ok = 0, soon = 0, over = 0, wait = 0, rep = 0, inCust = 0;
    const overBySec = new Map();
    const next2m = new Map();
    const mNames = ["Jan", "Fev", "Mar", "Abr", "Mai", "Jun", "Jul", "Ago", "Set", "Out", "Nov", "Dez"];
    for (let i = 0; i < 2; i++) {
      const d = new Date(ref.getFullYear(), ref.getMonth() + i, 1);
      next2m.set(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`, { lbl: `${mNames[d.getMonth()]}/${String(d.getFullYear()).slice(-2)}`, cnt: 0 });
    }
    FleetStore.list.forEach((it) => {
      const ef = it.effStatus;
      if (ef === "EM DIA") ok++;
      else if (ef === "PR\u00d3XIMA DO VENCIMENTO") soon++;
      else if (ef === "VENCIDA") { over++; const s = it.setor || "Sem Setor"; overBySec.set(s, (overBySec.get(s) || 0) + 1); }
      else if (ef === "AGUARDANDO CALIBRA\u00c7\u00c3O") wait++;
      else if (ef === "EM REPARO") rep++;
      if (String(it.raw.custodyHolder || "").trim()) inCust++;
      if (it.dateInfo.valid && next2m.has(it.dateInfo.ym)) next2m.get(it.dateInfo.ym).cnt++;
    });
    const denom = ok + soon + over;
    const pct = denom ? (ok / denom) * 100 : 0;
    const pctTxt = window.formatPercent(pct, 1);
    const labOpen = (db?.history || []).filter((h) => h.status !== "CONCLU\u00cdDO").length;
    const topSecs = Array.from(overBySec.entries()).sort((a, b) => b[1] - a[1]).slice(0, 5);
    const monthsTxt = Array.from(next2m.values()).map((x) => `${x.lbl}: ${x.cnt}`).join(" | ");
    return [
      `VOITH TURBO \u2014 RESUMO EXECUTIVO DE METROLOGIA (${new Date().toLocaleDateString("pt-BR")})`,
      `\u2022 Frota Ativa: ${total} instrumentos | Conformidade Global: ${pctTxt}`,
      `\u2022 Em Dia: ${ok} | Pr\u00f3x. 30 dias: ${soon} | Vencidos: ${over} | Aguardando Cal.: ${wait} | Em Reparo: ${rep}`,
      `\u2022 Em Cautela (campo): ${inCust} | Em Laborat\u00f3rio Externo: ${labOpen}`,
      `\u2022 Previs\u00e3o de vencimentos (pr\u00f3x. 2 meses): ${monthsTxt}`,
      topSecs.length ? `\u2022 Vencidos por setor: ${topSecs.map(([s, c]) => `${s} (${c})`).join(", ")}` : `\u2022 Nenhum setor com vencidos cr\u00edticos.`
    ].join("\n");
  };

  const getOverdueLabGroups = () => {
    const db = window.VoithDB && window.VoithDB.state;
    const today = new Date(); today.setHours(0, 0, 0, 0);
    const groups = new Map();
    (db?.history || []).forEach((h) => {
      if (!h || h.status === "CONCLU\u00cdDO") return;
      const env = parseDateInfo(h.dateEnvio);
      const prev = parseDateInfo(h.datePrev);
      const daysOut = env.valid && env.date ? Math.max(0, Math.floor((today.getTime() - env.date.getTime()) / 86400000)) : 0;
      const isLate = daysOut > 15 || (prev.valid && prev.date && prev.date.getTime() < today.getTime());
      const lab = String(h.lab || "Laborat\u00f3rio Externo").trim();
      if (!groups.has(lab)) groups.set(lab, { lab, all: [], late: [] });
      const rec = { ...h, daysOut, isLate };
      groups.get(lab).all.push(rec);
      if (isLate) groups.get(lab).late.push(rec);
    });
    return Array.from(groups.values());
  };

  const statusBadgeHtml = (st) => {
    const n = norm(st);
    let bg = "#e2e8f0", col = "#334155";
    if (n.includes("em dia")) { bg = "rgba(16,185,129,.15)"; col = "#047857"; }
    else if (n.includes("vencid")) { bg = "rgba(225,29,72,.14)"; col = "#be123c"; }
    else if (n.includes("proxim")) { bg = "rgba(245,158,11,.16)"; col = "#b45309"; }
    else if (n.includes("aguard")) { bg = "rgba(2,132,199,.15)"; col = "#0369a1"; }
    else if (n.includes("reparo")) { bg = "rgba(147,51,234,.15)"; col = "#7e22ce"; }
    return `<span style="display:inline-flex;align-items:center;padding:2px 8px;border-radius:999px;font-size:10.5px;font-weight:800;white-space:nowrap;background:${bg};color:${col};">${escHtml(st || "-")}</span>`;
  };

  /* -------------------- MODAL EXECUTIVO VOITH IA (SEM AUTOFILL DE SENHA + RESPOSTA EM TABELA) -------------------- */
  const ICONS = {
    spark: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3l1.9 5.8L20 11l-6.1 2.2L12 19l-1.9-5.8L4 11l6.1-2.2z"/></svg>`,
    search: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/></svg>`,
    mic: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/><line x1="12" x2="12" y1="19" y2="22"/></svg>`,
    doc: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" x2="8" y1="13" y2="13"/><line x1="16" x2="8" y1="17" y2="17"/></svg>`,
    cam: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3l-2.5-3z"/><circle cx="12" cy="13" r="3"/></svg>`,
    gear: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>`
  };

  const openAiCopilotModal = (initialTab = "general") => {
    const old = document.getElementById("vu-ai-modal");
    if (old) old.remove();

    FleetStore.sync();
    let tab = initialTab;
    const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition || null;
    let activeRec = null;
    const cloudConnected = Boolean(window.VOITH_CONFIG && window.VOITH_CONFIG.SUPABASE_URL);

    const ov = document.createElement("div");
    ov.id = "vu-ai-modal";
    ov.style.cssText = "position:fixed;inset:0;z-index:2147482940;background:rgba(6,15,32,.74);backdrop-filter:blur(6px);display:flex;align-items:center;justify-content:center;padding:12px;font-family:Inter,system-ui,sans-serif;";
    ov.innerHTML =
      `<div class="vu-modal-card vu-ai-shell" style="width:min(940px,97vw);max-height:91vh;background:#ffffff;color:#0f172a;border-radius:20px;overflow:hidden;box-shadow:0 32px 84px rgba(2,10,28,.58);display:flex;flex-direction:column;">` +
        `<div style="background:linear-gradient(110deg,#001833 0%,#003575 56%,#0068b8 100%);color:#fff;padding:16px 22px;display:flex;justify-content:space-between;align-items:center;gap:12px;border-bottom:2px solid #009fe3;">` +
          `<div style="display:flex;align-items:center;gap:13px;min-width:0;">` +
            `<div style="background:#ffffff;color:#002466;font-weight:900;font-size:11px;letter-spacing:.09em;padding:6px 10px;border-radius:9px;box-shadow:0 4px 12px rgba(0,0,0,.22);flex-shrink:0;">VOITH</div>` +
            `<div style="min-width:0;">` +
              `<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">` +
                `<span style="font-size:16px;font-weight:800;letter-spacing:-.01em;">Voith IA</span>` +
                `<span style="padding:2px 8px;border-radius:999px;background:rgba(56,189,248,.18);border:1px solid rgba(125,211,252,.35);color:#bae6fd;font-size:10px;font-weight:800;letter-spacing:.05em;text-transform:uppercase;">Precision Copilot</span>` +
              `</div>` +
              `<div style="font-size:11.5px;color:#cbd5e1;margin-top:2px;">Frota ativa: <strong style="color:#fff;">${FleetStore.list.length}</strong> instrumentos &bull; Consulta real, Cautela por voz, Resumos &amp; Leitura de Imagem</div>` +
            `</div>` +
          `</div>` +
          `<div style="display:flex;align-items:center;gap:8px;flex-shrink:0;">` +
            `<span title="Chave protegida no servidor Supabase para toda a equipe" style="display:inline-flex;align-items:center;gap:6px;padding:5px 10px;border-radius:999px;background:rgba(16,185,129,.16);border:1px solid rgba(52,211,153,.38);color:#a7f3d0;font-size:11px;font-weight:700;white-space:nowrap;">` +
              `<span style="width:7px;height:7px;border-radius:50%;background:#34d399;display:inline-block;"></span>` +
              `${cloudConnected ? "Nuvem Ativa" : "Chave Local"}` +
            `</span>` +
            `<button type="button" id="vu-ai-cfg" title="Configurar chave reserva local (opcional)" style="width:32px;height:32px;border-radius:9px;border:1px solid rgba(255,255,255,.22);background:rgba(255,255,255,.08);color:#e2e8f0;display:inline-flex;align-items:center;justify-content:center;cursor:pointer;">${ICONS.gear}</button>` +
            `<button type="button" id="vu-ai-x" title="Fechar (Esc)" style="width:32px;height:32px;border-radius:9px;border:1px solid rgba(255,255,255,.28);background:rgba(255,255,255,.12);color:#fff;font-size:19px;line-height:1;cursor:pointer;">&times;</button>` +
          `</div>` +
        `</div>` +
        `<div class="vu-modal-sub" style="padding:10px 22px;background:#f4f7fb;border-bottom:1px solid #dce4f0;display:flex;gap:8px;overflow-x:auto;flex-shrink:0;">` +
          `<button type="button" data-atab="general" class="vu-ai-tab">${ICONS.spark}<span>Geral</span></button>` +
          `<button type="button" data-atab="ask" class="vu-ai-tab">${ICONS.search}<span>Consultar Frota</span></button>` +
          `<button type="button" data-atab="custody" class="vu-ai-tab">${ICONS.mic}<span>Cautela (Frase / Voz)</span></button>` +
          `<button type="button" data-atab="summary" class="vu-ai-tab">${ICONS.doc}<span>Resumos &amp; Cobran\u00e7a Lab</span></button>` +
          `<button type="button" data-atab="vision" class="vu-ai-tab">${ICONS.cam}<span>Ler Imagem / Excel</span></button>` +
        `</div>` +
        `<div id="vu-ai-body" style="padding:18px 22px 22px;overflow-y:auto;display:grid;gap:14px;flex:1;align-content:start;"></div>` +
      `</div>`;

    document.body.appendChild(ov);
    pushVuModalHistory("vu-ai-modal", ov); const close = (opts = {}) => { if (!ov.isConnected) return; if (activeRec) { try { activeRec.stop(); } catch (_) {} activeRec = null; } ov.remove(); popVuModalHistory("vu-ai-modal", opts); }; ov._vuClose = close;
    ov.querySelector("#vu-ai-x").onclick = close;
    ov.onclick = (e) => { if (e.target === ov) close(); };

    ov.querySelector("#vu-ai-cfg").onclick = () => {
      const cur = localStorage.getItem(GEMINI_KEY_STORAGE) || "";
      const val = window.prompt("Chave reserva local Gemini (OPCIONAL \u2014 deixe vazio para usar apenas a Nuvem Voith no Supabase):", cur);
      if (val === null) return;
      const clean = val.trim();
      if (!clean) { localStorage.removeItem(GEMINI_KEY_STORAGE); toast("Usando exclusivamente a Nuvem Voith (Supabase).", "success"); }
      else if (!/^(AIza|AQ\.)/.test(clean)) { toast("Chave inv\u00e1lida (deve come\u00e7ar com AIza ou AQ.).", "warn"); }
      else { localStorage.setItem(GEMINI_KEY_STORAGE, clean); toast("Chave reserva salva neste aparelho.", "success"); }
    };

    const bodyEl = ov.querySelector("#vu-ai-body");

    const bindMicButton = (btn, targetInput, onResultCb) => {
      if (!btn || !targetInput) return;
      btn.onclick = () => {
        if (!SpeechRec) {
          toast("Use o microfone do teclado do celular ou Win+H no Windows para ditar.", "info", 4200);
          return;
        }
        if (activeRec) { try { activeRec.stop(); } catch (_) {} activeRec = null; btn.innerHTML = `${ICONS.mic}<span>Ditar</span>`; return; }
        activeRec = new SpeechRec();
        activeRec.lang = "pt-BR";
        activeRec.interimResults = false;
        btn.innerHTML = `<span style="color:#e11d48;">&#9679; Ouvindo...</span>`;
        activeRec.onresult = (ev) => {
          const transcript = ev.results?.[0]?.[0]?.transcript || "";
          if (transcript) { setControlValue(targetInput, transcript); if (typeof onResultCb === "function") setTimeout(() => onResultCb(transcript), 120); }
        };
        activeRec.onend = () => { activeRec = null; btn.innerHTML = `${ICONS.mic}<span>Ditar</span>`; };
        activeRec.onerror = () => { activeRec = null; btn.innerHTML = `${ICONS.mic}<span>Ditar</span>`; toast("N\u00e3o foi poss\u00edvel captar o \u00e1udio.", "warn"); };
        activeRec.start();
      };
    };

    const linkifyPlainHtml = (rawText) => {
      FleetStore.sync();
      const escaped = escHtml(rawText).replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>").replace(/\n/g, "<br>");
      return escaped.replace(/\b([A-Z]{2,4}[-]?\d{4,7}[A-Z0-9-]*)\b/g, (m) => {
        const hit = FleetStore.map.get(m.toUpperCase());
        if (!hit) return `<strong>${m}</strong>`;
        return `<button type="button" data-ai-open="${hit.id}" class="vu-ai-code-btn">${m}</button>`;
      });
    };

    const renderStructuredAnswer = (ansEl, dataObj) => {
      FleetStore.sync();
      const seen = new Set();
      const matched = [];
      (Array.isArray(dataObj.codes) ? dataObj.codes : []).forEach((c) => {
        const up = String(c || "").trim().toUpperCase();
        if (!up || seen.has(up)) return;
        const hit = FleetStore.map.get(up);
        if (hit) { seen.add(up); matched.push(hit); }
      });

      const headline = String(dataObj.headline || "Resultado da Consulta Metrol\u00f3gica").trim();
      const analysis = String(dataObj.analysis || "").trim();
      const notes = String(dataObj.notes || "").trim();

      const rowsHtml = matched.map((it) => {
        const posse = String(it.raw.custodyHolder || "").trim();
        const locTxt = posse
          ? `<span style="color:#b45309;font-weight:700;">Posse: ${escHtml(posse)}</span>`
          : escHtml(it.local || "Sem local");
        return (
          `<tr class="vu-ai-tr">` +
            `<td style="padding:9px 10px;white-space:nowrap;"><button type="button" data-ai-open="${it.id}" class="vu-ai-code-btn">${escHtml(it.code)}</button></td>` +
            `<td style="padding:9px 10px;"><div style="font-weight:700;font-size:12.5px;">${escHtml(it.desc || "-")}</div><div style="font-size:11px;color:var(--voith-muted);margin-top:1px;">${escHtml(it.setor || "-")}</div></td>` +
            `<td style="padding:9px 10px;font-family:monospace;font-size:12px;white-space:nowrap;">${escHtml(it.faixa || "-")}</td>` +
            `<td style="padding:9px 10px;font-size:12px;">${locTxt}</td>` +
            `<td style="padding:9px 10px;font-family:monospace;font-size:12px;white-space:nowrap;">${escHtml(it.validade || "-")}</td>` +
            `<td style="padding:9px 10px;text-align:right;">${statusBadgeHtml(it.effStatus)}</td>` +
          `</tr>`
        );
      }).join("");

      ansEl.innerHTML =
        `<div style="display:grid;gap:12px;">` +
          `<div style="display:flex;justify-content:space-between;align-items:flex-start;gap:10px;flex-wrap:wrap;padding-bottom:10px;border-bottom:1px solid var(--voith-border);">` +
            `<div style="display:grid;gap:4px;">` +
              `<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">` +
                `<strong style="font-size:14.5px;color:var(--voith-text);">${escHtml(headline)}</strong>` +
                (matched.length ? `<span style="padding:2px 9px;border-radius:999px;background:rgba(0,72,153,.12);color:#004899;font-size:11px;font-weight:800;" class="vu-num">${matched.length} instrumento${matched.length > 1 ? "s" : ""}</span>` : "") +
              `</div>` +
              (analysis ? `<div style="font-size:12.5px;color:var(--voith-muted);line-height:1.5;">${linkifyPlainHtml(analysis)}</div>` : "") +
            `</div>` +
            (matched.length
              ? `<div style="display:flex;gap:6px;flex-shrink:0;">` +
                  `<button type="button" id="vu-ai-copy-res" class="vu-btn-sm">Copiar Lista</button>` +
                  `<button type="button" id="vu-ai-csv-res" class="vu-btn-sm">CSV</button>` +
                `</div>`
              : "") +
          `</div>` +
          (matched.length
            ? `<div style="overflow-x:auto;border:1px solid var(--voith-border);border-radius:12px;max-height:340px;overflow-y:auto;">` +
                `<table style="width:100%;border-collapse:collapse;text-align:left;min-width:640px;">` +
                  `<thead><tr style="background:var(--voith-surface-2);font-size:10.5px;font-weight:800;text-transform:uppercase;letter-spacing:.05em;color:var(--voith-muted);border-bottom:1px solid var(--voith-border);">` +
                    `<th style="padding:8px 10px;">C\u00f3digo</th><th style="padding:8px 10px;">Instrumento / Setor</th><th style="padding:8px 10px;">Faixa</th><th style="padding:8px 10px;">Local / Posse</th><th style="padding:8px 10px;">Validade</th><th style="padding:8px 10px;text-align:right;">Status</th>` +
                  `</tr></thead>` +
                  `<tbody>${rowsHtml}</tbody>` +
                `</table>` +
              `</div>`
            : "") +
          (notes ? `<div style="padding:9px 12px;border-radius:10px;background:rgba(2,132,199,.07);border-left:3px solid #0284c7;font-size:12px;color:var(--voith-text);">${linkifyPlainHtml(notes)}</div>` : "") +
        `</div>`;

      ansEl.querySelectorAll("[data-ai-open]").forEach((b) => {
        b.onclick = () => {
          close();
          if (typeof window.openInspectorModal === "function") window.openInspectorModal(Number(b.getAttribute("data-ai-open")));
        };
      });

      const copyBtn = ansEl.querySelector("#vu-ai-copy-res");
      if (copyBtn) {
        copyBtn.onclick = async () => {
          const txt = `${headline} (${matched.length} itens)\n` + matched.map((it, i) => `${i + 1}. ${it.code} | ${it.desc} | Faixa: ${it.faixa || "-"} | Local: ${it.local || "-"} | Validade: ${it.validade || "-"} | ${it.effStatus}`).join("\n");
          await copyText(txt);
          toast(`Lista com ${matched.length} item(ns) copiada!`, "success");
        };
      }
      const csvBtn = ansEl.querySelector("#vu-ai-csv-res");
      if (csvBtn) {
        csvBtn.onclick = () => {
          const hdr = ["C\u00f3digo", "Instrumento", "Setor", "Faixa", "Local", "Posse", "Validade", "Status"];
          const rows = matched.map((it) => [it.code, it.desc, it.setor, it.faixa, it.local, it.raw.custodyHolder || "", it.validade, it.effStatus]);
          const csv = "\uFEFF" + [hdr, ...rows].map((r) => r.map((v) => `"${String(v || "").replace(/"/g, '""')}"`).join(";")).join("\r\n");
          const a = document.createElement("a");
          a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8;" }));
          a.download = `voith-ia-consulta-${new Date().toISOString().slice(0, 10)}.csv`;
          a.click();
          toast("CSV da consulta exportado!", "success");
        };
      }
    };

    const renderCustodyActionCard = (targetEl, parsed) => {
      const isRet = parsed.action === "return";
      const meName = typeof getLoggedInUserName === "function" ? getLoggedInUserName() : "Pablo Carvalho";
      const rawCodes = Array.isArray(parsed.codes) && parsed.codes.length ? parsed.codes : (parsed.codeHint ? [parsed.codeHint] : []);
      const resolved = [];
      const notFound = [];
      const seen = new Set();

      rawCodes.forEach((hint) => {
        const hit = resolveInstrumentByHint(hint);
        if (hit) {
          if (!seen.has(hit.code)) { seen.add(hit.code); resolved.push(hit); }
        } else if (String(hint || "").trim()) {
          notFound.push(String(hint).trim().toUpperCase());
        }
      });

      if (!resolved.length) {
        targetEl.innerHTML = `<div style="padding:10px 12px;border-radius:10px;background:rgba(225,29,72,.1);border:1px solid rgba(225,29,72,.35);color:#be123c;font-size:12px;font-weight:700;">Nenhum c\u00f3digo da frota foi identificado${notFound.length ? " (" + escHtml(notFound.join(", ")) + ")" : ""}. Informe os c\u00f3digos dos instrumentos desejados.</div>`;
        return;
      }

      const rawHolder = String(parsed.holder || "").trim();
      const finalHolder = (!rawHolder || /^(eu|meu nome|mim|pr[o\u00f3]prio)$/i.test(norm(rawHolder))) ? meName : rawHolder;
      const finalStatus = parsed.status || "AGUARDANDO CALIBRA\u00c7\u00c3O";

      targetEl.innerHTML =
        `<div class="vu-modal-card" style="padding:14px 15px;border-radius:13px;border:1px solid ${isRet ? "#34d399" : "#38bdf8"};background:${isRet ? "rgba(16,185,129,.08)" : "rgba(2,132,199,.08)"};display:grid;gap:10px;">` +
          `<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">` +
            `<strong style="font-size:13.5px;color:${isRet ? "#047857" : "#0369a1"};">${isRet ? "A\u00e7\u00e3o identificada: Volta da Calibra\u00e7\u00e3o" : "A\u00e7\u00e3o identificada: Abrir Cautela"} (${resolved.length})</strong>` +
            (notFound.length ? `<span style="font-size:11px;color:#be123c;font-weight:700;">N\u00e3o achados: ${escHtml(notFound.join(", "))}</span>` : "") +
          `</div>` +
          `<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:8px;font-size:11.5px;">` +
            (isRet
              ? `<label style="display:grid;gap:3px;font-weight:700;">Nova Validade (DD/MM/AAAA):<input class="vu-gc-valid" type="text" maxlength="10" value="${escHtml(parsed.newValidDate || "")}" placeholder="Ex: 15/12/2027" style="padding:7px 9px;border-radius:8px;border:1px solid var(--voith-border-strong);font-family:monospace;font-weight:700;"></label>` +
                `<label style="display:grid;gap:3px;font-weight:700;">Local de Guarda (opcional):<input class="vu-gc-ret" type="text" value="${escHtml(parsed.returnTo || "")}" placeholder="Mant\u00e9m origem se vazio" style="padding:7px 9px;border-radius:8px;border:1px solid var(--voith-border-strong);"></label>`
              : `<label style="display:grid;gap:3px;font-weight:700;">Respons\u00e1vel / Posse:<input class="vu-gc-holder" type="text" value="${escHtml(finalHolder)}" style="padding:7px 9px;border-radius:8px;border:1px solid var(--voith-border-strong);"></label>` +
                `<label style="display:grid;gap:3px;font-weight:700;">Novo Status:<select class="vu-gc-status" style="padding:7px 9px;border-radius:8px;border:1px solid var(--voith-border-strong);"><option value="AGUARDANDO CALIBRA\u00c7\u00c3O" ${finalStatus === "AGUARDANDO CALIBRA\u00c7\u00c3O" ? "selected" : ""}>AGUARDANDO CALIBRA\u00c7\u00c3O</option><option value="EM REPARO" ${finalStatus === "EM REPARO" ? "selected" : ""}>EM REPARO</option><option value="__KEEP__" ${finalStatus === "__KEEP__" ? "selected" : ""}>Manter status atual</option></select></label>` +
                `<label style="display:grid;gap:3px;font-weight:700;">Motivo:<input class="vu-gc-reason" type="text" value="${escHtml(parsed.reason || "Levado para calibra\u00e7\u00e3o")}" style="padding:7px 9px;border-radius:8px;border:1px solid var(--voith-border-strong);"></label>`) +
          `</div>` +
          `<div style="max-height:185px;overflow-y:auto;border:1px solid var(--voith-border);border-radius:9px;background:var(--voith-surface);">` +
            resolved.map((it, idx) =>
              `<label style="display:flex;align-items:center;justify-content:space-between;gap:8px;padding:8px 10px;border-bottom:1px solid var(--voith-border);font-size:12px;cursor:pointer;">` +
                `<span style="display:flex;align-items:center;gap:8px;min-width:0;">` +
                  `<input type="checkbox" class="vu-gc-chk" data-idx="${idx}" checked>` +
                  `<strong style="color:#004899;font-family:monospace;">${escHtml(it.code)}</strong>` +
                  `<span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escHtml(it.desc)}</span>` +
                `</span>` +
                `<span style="font-size:11px;color:var(--voith-muted);white-space:nowrap;">Val: ${escHtml(it.validade || "-")}</span>` +
              `</label>`
            ).join("") +
          `</div>` +
          `<div style="display:flex;justify-content:flex-end;gap:8px;">` +
            `<button type="button" class="vu-gc-apply" style="padding:9px 17px;border-radius:10px;border:none;background:${isRet ? "#059669" : "#004899"};color:#fff;font-weight:800;font-size:12.5px;cursor:pointer;">${isRet ? "Confirmar Volta & Salvar" : "Confirmar Cautela & Salvar"}</button>` +
          `</div>` +
        `</div>`;

      const validInp = targetEl.querySelector(".vu-gc-valid");
      if (validInp) validInp.addEventListener("input", () => { if (typeof window.maskBRDate === "function") window.maskBRDate(validInp); });

      targetEl.querySelector(".vu-gc-apply").onclick = async () => {
        const chosen = Array.from(targetEl.querySelectorAll(".vu-gc-chk"))
          .filter((c) => c.checked)
          .map((c) => resolved[Number(c.getAttribute("data-idx"))]);

        const opts = isRet
          ? {
              action: "return",
              newValidDate: (targetEl.querySelector(".vu-gc-valid")?.value || "").trim(),
              returnTo: (targetEl.querySelector(".vu-gc-ret")?.value || "").trim()
            }
          : {
              action: "checkout",
              holder: (targetEl.querySelector(".vu-gc-holder")?.value || "").trim(),
              status: targetEl.querySelector(".vu-gc-status")?.value || "AGUARDANDO CALIBRA\u00c7\u00c3O",
              reason: (targetEl.querySelector(".vu-gc-reason")?.value || "").trim()
            };

        if (isRet && opts.newValidDate && !parseDateInfo(opts.newValidDate).valid) {
          toast("Data de validade inv\u00e1lida. Use DD/MM/AAAA.", "warn");
          return;
        }
        const ok = await commitBatchVoiceCustody(chosen, opts);
        if (ok) close();
      };
    };

    const localRouteGeneralCommand = (phrase) => {
      const n = norm(phrase);
      if (/\b(ler imagem|importar imagem|foto|print|planilha|excel|diff)\b/.test(n)) {
        return { intent: "open_vision", visionTab: /diff|atualizar/.test(n) ? "diff" : (/perdid|desativ/.test(n) ? "lost" : "inventory") };
      }
      if (/\b(resumo|relatorio|panorama|status geral|conformidade)\b/.test(n)) {
        return { intent: "summary", headline: "Resumo Executivo da Frota", analysis: buildExecutiveSummaryLocal() };
      }
      if (/\b(cobrar|cobranca|email|e-mail)\b/.test(n) && /\b(lab|laborat|calibr)\b/.test(n)) {
        return { intent: "lab_email" };
      }
      const cParsed = localParseCustodyPhrase(phrase);
      if (/\b(substitut|reserva|similar|equivalente)\b/.test(n) && cParsed.codes.length) {
        return { intent: "substitute", codes: cParsed.codes };
      }
      if (/\b(cautel|emprest|levand|levad|levei|levar|retir|recolh|voltou|voltaram|retornou|retornaram|devolv|encerrar)\b/.test(n) && cParsed.codes.length) {
        return { intent: cParsed.action === "return" ? "custody_return" : "custody_checkout", codes: cParsed.codes, custody: cParsed };
      }
      if (/\b(abrir|abre|editar|edita|ficha|detalhe)\b/.test(n) && cParsed.codes.length === 1) {
        return { intent: "open_item", codes: cParsed.codes };
      }
      return { intent: "query", headline: "Consulta Metrol\u00f3gica", analysis: "N\u00e3o foi poss\u00edvel conectar \u00e0 IA agora. Tente novamente em instantes.", codes: cParsed.codes };
    };

    const renderTab = () => {
      ov.querySelectorAll("[data-atab]").forEach((b) => b.classList.toggle("active", b.getAttribute("data-atab") === tab));

      if (tab === "general") {
        bodyEl.innerHTML =
          `<div style="display:grid;gap:12px;">` +
            `<div style="display:flex;gap:7px;flex-wrap:wrap;align-items:center;">` +
              `<span style="font-size:10.5px;font-weight:800;text-transform:uppercase;letter-spacing:.05em;color:var(--voith-muted);">Sugest\u00f5es:</span>` +
              `<button type="button" data-gex="Quais torqu\u00edmetros est\u00e3o vencidos?" class="vu-pill">Torqu\u00edmetros vencidos</button>` +
              `<button type="button" data-gex="Faz um resumo executivo da frota" class="vu-pill">Resumo executivo</button>` +
              `<button type="button" data-gex="Redigir cobran\u00e7a para o laborat\u00f3rio atrasado" class="vu-pill">Cobrar lab atrasado</button>` +
              `<button type="button" data-gex="Preciso medir 240 mm, quais instrumentos livres eu tenho?" class="vu-pill">Medir 240 mm</button>` +
            `</div>` +
            `<div style="display:flex;gap:8px;flex-wrap:wrap;">` +
              `<input id="vu-ai-gen-q" type="text" autocomplete="off" placeholder='Fale ou digite qualquer comando: "Levei AC409982 p/ calibra\u00e7\u00e3o", "AC409982 voltou c/ data 15/12/2027", "Quais vencem?"...' style="flex:1;min-width:230px;padding:12px 14px;border-radius:12px;border:1px solid var(--voith-border-strong);font-size:13.5px;box-shadow:inset 0 1px 2px rgba(0,0,0,.04);">` +
              `<button type="button" id="vu-ai-gen-mic" class="vu-btn-sm" style="padding:0 14px;border-radius:12px;border-color:#0284c7;">${ICONS.mic}<span>Ditar</span></button>` +
              `<button type="button" id="vu-ai-gen-go" style="padding:10px 20px;border-radius:12px;border:none;background:linear-gradient(90deg,#002466,#004899);color:#fff;font-weight:800;font-size:13px;cursor:pointer;box-shadow:0 6px 18px rgba(0,72,153,.28);">Executar</button>` +
            `</div>` +
            `<div id="vu-ai-gen-out" class="vu-modal-box" style="padding:16px 18px;border-radius:14px;border:1px solid var(--voith-border);background:var(--voith-surface-2);font-size:13px;line-height:1.55;min-height:150px;">` +
              `<div style="display:grid;gap:7px;color:var(--voith-muted);">` +
                `<strong style="color:var(--voith-text);font-size:13.5px;">Assistente Geral Inteligente (Voz &amp; Texto)</strong>` +
                `<span>N\u00e3o precisa trocar de aba. Basta falar ou digitar o que precisa e o <strong>Voith IA</strong> identifica sozinho se \u00e9 <strong>cautela</strong> (sa\u00edda ou volta com data), <strong>consulta \u00e0 frota</strong>, <strong>resumo executivo</strong>, <strong>cobran\u00e7a de laborat\u00f3rio</strong>, <strong>substituto</strong>, <strong>abertura de ficha</strong> ou <strong>leitura de imagem</strong>.</span>` +
              `</div>` +
            `</div>` +
          `</div>`;

        const qInp = bodyEl.querySelector("#vu-ai-gen-q");
        const outEl = bodyEl.querySelector("#vu-ai-gen-out");

        const executeGeneralIntent = (dataObj, rawPhrase) => {
          const intent = String(dataObj?.intent || "query").trim().toLowerCase();

          if (intent === "custody_checkout" || intent === "custody_return") {
            const c = dataObj.custody || {};
            const spokenDt = typeof extractSpokenDateBR === "function" ? extractSpokenDateBR(rawPhrase) : "";
            renderCustodyActionCard(outEl, {
              action: intent === "custody_return" ? "return" : "checkout",
              codes: Array.isArray(dataObj.codes) && dataObj.codes.length ? dataObj.codes : (Array.isArray(c.codes) ? c.codes : localParseCustodyPhrase(rawPhrase).codes),
              holder: c.holder || "",
              returnTo: c.returnTo || "",
              reason: c.reason || "",
              status: c.status || (intent === "custody_return" ? "__KEEP__" : "AGUARDANDO CALIBRA\u00c7\u00c3O"),
              newValidDate: c.newValidDate || spokenDt
            });
            return;
          }

          if (intent === "open_vision") {
            const vt = ["inventory", "diff", "lost"].includes(dataObj.visionTab) ? dataObj.visionTab : "inventory";
            close({ keepHash: true });
            openImporterModal(vt);
            return;
          }

          if (intent === "substitute") {
            const c = Array.isArray(dataObj.codes) ? dataObj.codes[0] : "";
            const hit = resolveInstrumentByHint(c);
            if (hit) { close(); openSubstituteModal(hit.code); return; }
          }

          if (intent === "open_item") {
            const codes = Array.isArray(dataObj.codes) ? dataObj.codes : [];
            if (codes.length === 1) {
              const hit = resolveInstrumentByHint(codes[0]);
              if (hit && typeof window.openInspectorModal === "function") {
                close();
                toast(`Abrindo ficha de ${hit.code}...`, "info", 2200);
                window.openInspectorModal(hit.id);
                return;
              }
            }
          }

          if (intent === "summary") {
            const txt = String(dataObj.analysis || "").trim() || buildExecutiveSummaryLocal();
            outEl.innerHTML =
              `<div style="display:grid;gap:10px;">` +
                `<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">` +
                  `<strong style="font-size:14px;color:var(--voith-text);">${escHtml(dataObj.headline || "Resumo Executivo de Metrologia")}</strong>` +
                  `<button type="button" id="vu-gen-cp-txt" class="vu-btn-sm">Copiar Resumo</button>` +
                `</div>` +
                `<textarea id="vu-gen-ta" rows="8" style="width:100%;padding:11px;border-radius:10px;border:1px solid var(--voith-border-strong);font-size:12.5px;line-height:1.55;box-sizing:border-box;">${escHtml(txt)}</textarea>` +
              `</div>`;
            outEl.querySelector("#vu-gen-cp-txt").onclick = async () => { await copyText(outEl.querySelector("#vu-gen-ta").value); toast("Resumo copiado!", "success"); };
            return;
          }

          if (intent === "lab_email") {
            const groups = getOverdueLabGroups();
            let draft = String(dataObj.analysis || "").trim();
            if (!draft) {
              const grp = groups[0];
              if (!grp) {
                outEl.innerHTML = `<div style="font-size:13px;color:var(--voith-muted);">Nenhum instrumento em aberto no laborat\u00f3rio externo no momento.</div>`;
                return;
              }
              const list = grp.late.length ? grp.late : grp.all;
              const lines = list.map((x) => `- ${x.code} (${x.desc || "Instrumento"}) | Enviado: ${x.dateEnvio || "-"} (${x.daysOut}d fora) | Prev.: ${x.datePrev || "-"}`).join("\n");
              draft = `Assunto: Posicionamento de Calibra\u00e7\u00e3o \u2014 Voith Turbo (${list.length} instrumento(s))\n\nPrezados (${grp.lab}),\n\nSolicitamos posicionamento sobre o status e previs\u00e3o de entrega dos instrumentos abaixo:\n\n${lines}\n\nAtenciosamente,\nMetrologia \u2014 Voith Turbo Brasil`;
            }
            outEl.innerHTML =
              `<div style="display:grid;gap:10px;">` +
                `<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">` +
                  `<strong style="font-size:14px;color:var(--voith-text);">${escHtml(dataObj.headline || "E-mail de Cobran\u00e7a \u2014 Laborat\u00f3rio Externo")}</strong>` +
                  `<button type="button" id="vu-gen-cp-mail" class="vu-btn-sm">Copiar E-mail</button>` +
                `</div>` +
                `<textarea id="vu-gen-mail-ta" rows="8" style="width:100%;padding:11px;border-radius:10px;border:1px solid var(--voith-border-strong);font-size:12.5px;line-height:1.55;box-sizing:border-box;">${escHtml(draft)}</textarea>` +
              `</div>`;
            outEl.querySelector("#vu-gen-cp-mail").onclick = async () => { await copyText(outEl.querySelector("#vu-gen-mail-ta").value); toast("E-mail copiado!", "success"); };
            return;
          }

          renderStructuredAnswer(outEl, dataObj || {});
        };

        const runGeneral = async () => {
          const phrase = qInp.value.trim();
          if (!phrase) return;
          outEl.innerHTML =
            `<div style="display:grid;gap:10px;">` +
              `<div style="display:flex;align-items:center;gap:9px;color:#0284c7;font-weight:700;font-size:12.5px;"><span style="width:14px;height:14px;border-radius:50%;border:2px solid rgba(2,132,199,.25);border-top-color:#0284c7;display:inline-block;animation:vuSpin .7s linear infinite;"></span><span>Identificando comando e consultando a frota...</span></div>` +
              `<div class="vu-skel" style="height:24px;width:52%;"></div><div class="vu-skel" style="height:38px;"></div><div class="vu-skel" style="height:38px;"></div>` +
            `</div>`;

          if (!hasAiBackend()) {
            executeGeneralIntent(localRouteGeneralCommand(phrase), phrase);
            return;
          }

          try {
            const ctx = buildCompactFleetContext();
            const meName = typeof getLoggedInUserName === "function" ? getLoggedInUserName() : "Pablo Carvalho";
            const kpiSnap = buildExecutiveSummaryLocal();
            const prompt =
              `Voc\u00ea \u00e9 o Assistente Geral do sistema Voith Turbo Metrologia. Usu\u00e1rio atual: ${meName}.\n` +
              `Identifique automaticamente a inten\u00e7\u00e3o do comando do usu\u00e1rio e retorne EXCLUSIVAMENTE um JSON v\u00e1lido (sem markdown):\n` +
              `{\n` +
              `  "intent": "query | custody_checkout | custody_return | summary | lab_email | open_item | substitute | open_vision",\n` +
              `  "headline": "T\u00edtulo curto e executivo",\n` +
              `  "analysis": "Resposta objetiva (para summary ou lab_email, coloque aqui o texto completo pronto para copiar)",\n` +
              `  "codes": ["AC409982"],\n` +
              `  "notes": "Observa\u00e7\u00e3o t\u00e9cnica relevante ou vazio",\n` +
              `  "custody": {"holder": "", "returnTo": "", "reason": "", "status": "AGUARDANDO CALIBRA\u00c7\u00c3O | EM REPARO | __KEEP__", "newValidDate": "DD/MM/AAAA ou vazio"},\n` +
              `  "visionTab": "inventory | diff | lost"\n` +
              `}\n` +
              `REGRAS DE CLASSIFICA\u00c7\u00c3O:\n` +
              `- "custody_checkout": quando falar em abrir cautela, emprestar, retirar, recolher ou levar instrumentos para calibra\u00e7\u00e3o/reparo/bancada. Se n\u00e3o citar nome da pessoa ou disser "eu/meu nome", use "${meName}" em custody.holder. Junte d\u00edgitos separados pelo ditado de voz (ex: "AC 409 982" -> "AC409982").\n` +
              `- "custody_return": quando disser que instrumento(s) voltaram/retornaram/foram devolvidos da calibra\u00e7\u00e3o ou encerrar cautela. Extraia custody.newValidDate em DD/MM/AAAA.\n` +
              `- "query": perguntas, buscas ou listagens sobre a frota (vencidos, faixas, setores, cautelas ativas, itens no lab). Liste em "codes" TODOS os c\u00f3digos reais que atendem.\n` +
              `- "summary": pedido de resumo executivo, panorama ou relat\u00f3rio geral (preserve exatamente os n\u00fameros do RESUMO_KPI).\n` +
              `- "lab_email": pedido para redigir cobran\u00e7a ou e-mail para laborat\u00f3rio externo.\n` +
              `- "open_item": somente quando pedir explicitamente para abrir/editar a ficha de 1 instrumento espec\u00edfico (sem pedir cautela).\n` +
              `- "substitute": quando pedir um substituto livre para um c\u00f3digo espec\u00edfico.\n` +
              `- "open_vision": quando pedir para ler imagem, foto, print ou importar planilha Excel.\n` +
              `- NUNCA invente c\u00f3digos, datas ou n\u00fameros fora dos dados abaixo.\n\n` +
              `COMANDO DO USU\u00c1RIO: ${phrase}\n\nRESUMO_KPI:\n${kpiSnap}\n\n${ctx.instText}${ctx.labText}`;

            const rawReply = await callGeminiApi([{ text: prompt }], { temperature: 0.05, jsonMode: true });
            const cleanJson = rawReply.replace(/^```json\s*/i, "").replace(/^```\s*/i, "").replace(/```\s*$/i, "").trim();
            try {
              const parsed = JSON.parse(cleanJson);
              executeGeneralIntent(parsed, phrase);
            } catch (_) {
              outEl.innerHTML = `<div style="line-height:1.65;">${linkifyPlainHtml(rawReply)}</div>`;
              outEl.querySelectorAll("[data-ai-open]").forEach((b) => {
                b.onclick = () => { close(); if (typeof window.openInspectorModal === "function") window.openInspectorModal(Number(b.getAttribute("data-ai-open"))); };
              });
            }
          } catch (err) {
            const fb = localRouteGeneralCommand(phrase);
            if (fb.intent !== "query") {
              executeGeneralIntent(fb, phrase);
            } else {
              outEl.innerHTML = `<div style="padding:10px 12px;border-radius:10px;background:rgba(225,29,72,.1);border:1px solid rgba(225,29,72,.35);color:#be123c;font-weight:700;font-size:12.5px;">Erro ao processar comando: ${escHtml(err?.message || err)}</div>`;
            }
          }
        };

        bindMicButton(bodyEl.querySelector("#vu-ai-gen-mic"), qInp, runGeneral);
        bodyEl.querySelector("#vu-ai-gen-go").onclick = runGeneral;
        qInp.onkeydown = (e) => { if (e.key === "Enter") { e.preventDefault(); runGeneral(); } };
        bodyEl.querySelectorAll("[data-gex]").forEach((b) => {
          b.onclick = () => { qInp.value = b.getAttribute("data-gex"); runGeneral(); };
        });
        setTimeout(() => qInp.focus(), 60);

      } else if (tab === "ask") {
        bodyEl.innerHTML =
          `<div style="display:flex;gap:7px;flex-wrap:wrap;align-items:center;">` +
            `<span style="font-size:10.5px;font-weight:800;text-transform:uppercase;letter-spacing:.05em;color:var(--voith-muted);">Consultas r\u00e1pidas:</span>` +
            `<button type="button" data-qex="Quais torqu\u00edmetros est\u00e3o vencidos?" class="vu-pill">Torqu\u00edmetros vencidos</button>` +
            `<button type="button" data-qex="Quais torqu\u00edmetros vencem nos pr\u00f3ximos 45 dias e n\u00e3o est\u00e3o em cautela?" class="vu-pill">Torqu\u00edmetros (45d livres)</button>` +
            `<button type="button" data-qex="Preciso medir 240 mm, quais instrumentos livres e em dia eu tenho?" class="vu-pill">Medir 240 mm (livres)</button>` +
            `<button type="button" data-qex="Quais itens est\u00e3o no laborat\u00f3rio h\u00e1 mais de 15 dias?" class="vu-pill">Lab atrasados (&gt;15d)</button>` +
          `</div>` +
          `<div style="display:flex;gap:8px;flex-wrap:wrap;">` +
            `<input id="vu-ai-q" type="text" autocomplete="off" placeholder="Pergunte sobre vencimentos, faixas, setores, cautelas ou laborat\u00f3rio..." style="flex:1;min-width:240px;padding:11px 14px;border-radius:12px;border:1px solid var(--voith-border-strong);font-size:13.5px;box-shadow:inset 0 1px 2px rgba(0,0,0,.04);">` +
            `<button type="button" id="vu-ai-mic" class="vu-btn-sm" style="padding:0 13px;border-radius:12px;">${ICONS.mic}<span>Ditar</span></button>` +
            `<button type="button" id="vu-ai-send" style="padding:10px 20px;border-radius:12px;border:none;background:linear-gradient(90deg,#002466,#004899);color:#fff;font-weight:800;font-size:13px;cursor:pointer;box-shadow:0 6px 18px rgba(0,72,153,.28);">Consultar</button>` +
          `</div>` +
          `<div id="vu-ai-ans" class="vu-modal-box" style="padding:16px 18px;border-radius:14px;border:1px solid var(--voith-border);background:var(--voith-surface-2);font-size:13px;line-height:1.6;min-height:150px;">` +
            `<div style="display:grid;gap:6px;color:var(--voith-muted);">` +
              `<strong style="color:var(--voith-text);font-size:13.5px;">Pronto para consultar a frota Voith em tempo real</strong>` +
              `<span>Selecione uma consulta r\u00e1pida acima ou digite sua pergunta. Os resultados voltam em <strong>tabela executiva</strong> com contagem exata conferida direto no banco e c\u00f3digos clic\u00e1veis para abrir a ficha.</span>` +
            `</div>` +
          `</div>`;

        const qInp = bodyEl.querySelector("#vu-ai-q");
        const ansEl = bodyEl.querySelector("#vu-ai-ans");
        bindMicButton(bodyEl.querySelector("#vu-ai-mic"), qInp);

        const runQuery = async () => {
          const q = qInp.value.trim();
          if (!q) return;
          ansEl.innerHTML =
            `<div style="display:grid;gap:10px;">` +
              `<div style="display:flex;align-items:center;gap:9px;color:#0284c7;font-weight:700;font-size:12.5px;"><span style="width:14px;height:14px;border-radius:50%;border:2px solid rgba(2,132,199,.25);border-top-color:#0284c7;display:inline-block;animation:vuSpin .7s linear infinite;"></span><span>Consultando ${FleetStore.list.length} instrumentos da frota...</span></div>` +
              `<div class="vu-skel" style="height:26px;width:55%;"></div><div class="vu-skel" style="height:36px;"></div><div class="vu-skel" style="height:36px;"></div><div class="vu-skel" style="height:36px;"></div>` +
            `</div>`;
          try {
            const ctx = buildCompactFleetContext();
            const prompt =
              `Voc\u00ea \u00e9 o copiloto executivo de metrologia da Voith Turbo. Analise APENAS os dados reais abaixo (NUNCA invente c\u00f3digos, datas ou itens).\n` +
              `Retorne EXCLUSIVAMENTE um JSON v\u00e1lido (sem markdown) no formato:\n` +
              `{"headline":"T\u00edtulo curto e executivo sem citar contagem num\u00e9rica aproximada","analysis":"S\u00edntese objetiva de 1 a 2 frases respondendo diretamente \u00e0 pergunta","codes":["AC409982"],"notes":"Observa\u00e7\u00e3o t\u00e9cnica relevante ou string vazia"}\n` +
              `Regras:\n` +
              `- Inclua em "codes" TODOS os c\u00f3digos exatos da frota que atendem integralmente ao crit\u00e9rio da pergunta (sem omitir nenhum).\n` +
              `- Se a pergunta for sobre laborat\u00f3rio aberto, inclua os c\u00f3digos correspondentes em "codes" e detalhe laborat\u00f3rio/dias fora em "notes".\n\n` +
              `PERGUNTA: ${q}\n\n${ctx.instText}${ctx.labText}`;
            const rawReply = await callGeminiApi([{ text: prompt }], { temperature: 0.05, jsonMode: true });
            const cleanJson = rawReply.replace(/^```json\s*/i, "").replace(/^```\s*/i, "").replace(/```\s*$/i, "").trim();
            try {
              const parsed = JSON.parse(cleanJson);
              renderStructuredAnswer(ansEl, parsed);
            } catch (_) {
              ansEl.innerHTML = `<div style="line-height:1.65;">${linkifyPlainHtml(rawReply)}</div>`;
              ansEl.querySelectorAll("[data-ai-open]").forEach((b) => {
                b.onclick = () => { close(); if (typeof window.openInspectorModal === "function") window.openInspectorModal(Number(b.getAttribute("data-ai-open"))); };
              });
            }
          } catch (err) {
            ansEl.innerHTML = `<div style="padding:10px 12px;border-radius:10px;background:rgba(225,29,72,.1);border:1px solid rgba(225,29,72,.35);color:#be123c;font-weight:700;font-size:12.5px;">Erro na consulta: ${escHtml(err?.message || err)}</div>`;
          }
        };

        bodyEl.querySelector("#vu-ai-send").onclick = runQuery;
        qInp.onkeydown = (e) => { if (e.key === "Enter") { e.preventDefault(); runQuery(); } };
        bodyEl.querySelectorAll("[data-qex]").forEach((b) => {
          b.onclick = () => { qInp.value = b.getAttribute("data-qex"); runQuery(); };
        });
        setTimeout(() => qInp.focus(), 60);

      } else if (tab === "custody") {
        bodyEl.innerHTML =
          `<div class="vu-modal-box" style="padding:14px 16px;border-radius:13px;border:1px solid var(--voith-border);background:var(--voith-surface-2);display:grid;gap:10px;">` +
            `<div style="font-size:12.5px;color:var(--voith-muted);line-height:1.45;">Fale ou digite <strong>um ou v\u00e1rios c\u00f3digos</strong> para registrar <strong>sa\u00edda para calibra\u00e7\u00e3o</strong> ou <strong>volta com nova data</strong>. Nada \u00e9 gravado antes da sua confirma\u00e7\u00e3o.</div>` +
            `<div style="display:flex;gap:6px;flex-wrap:wrap;">` +
              `<button type="button" data-cex="Os c\u00f3digos AC409982 e AC410693 foram levados para calibra\u00e7\u00e3o pelo Lucas" class="vu-pill">Ex: Sa\u00edda (2 c\u00f3digos)</button>` +
              `<button type="button" data-cex="O instrumento AC409982 voltou da calibra\u00e7\u00e3o com a data 15/12/2027" class="vu-pill">Ex: Volta c/ data</button>` +
            `</div>` +
            `<textarea id="vu-ai-cphrase" rows="3" placeholder='Ex: "Os c\u00f3digos 409982 e 410693 foram levados para calibra\u00e7\u00e3o" ou "AC409982 voltou da calibra\u00e7\u00e3o com a data 15/12/2027"' style="width:100%;padding:11px 13px;border-radius:11px;border:1px solid var(--voith-border-strong);font-size:13px;box-sizing:border-box;"></textarea>` +
            `<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">` +
              `<button type="button" id="vu-ai-cmic" class="vu-btn-sm">${ICONS.mic}<span>Ditar pelo Microfone</span></button>` +
              `<button type="button" id="vu-ai-cgo" style="padding:9px 18px;border-radius:10px;border:none;background:linear-gradient(90deg,#002466,#004899);color:#fff;font-weight:800;font-size:12.5px;cursor:pointer;">Analisar Comando</button>` +
            `</div>` +
            `<div id="vu-ai-cpreview"></div>` +
          `</div>`;

        const inp = bodyEl.querySelector("#vu-ai-cphrase");
        const prevEl = bodyEl.querySelector("#vu-ai-cpreview");

        const runAnalyze = async () => {
          const phrase = inp.value.trim();
          if (!phrase) { toast("Digite ou dite a frase primeiro.", "warn"); return; }
          prevEl.innerHTML = `<div style="font-size:12px;font-weight:700;color:#0284c7;padding:6px 0;">Interpretando c\u00f3digos e a\u00e7\u00e3o com Voith IA...</div>`;
          let parsed = null;
          if (hasAiBackend()) {
            try {
              const prompt =
                `Analise esta frase de movimenta\u00e7\u00e3o de instrumentos de metrologia e retorne APENAS JSON v\u00e1lido:\n` +
                `{"action":"checkout ou return","codes":["AC409982"],"holder":"pessoa ou vazio","returnTo":"local se citado","reason":"motivo","status":"AGUARDANDO CALIBRA\u00c7\u00c3O ou EM REPARO ou __KEEP__","newValidDate":"DD/MM/AAAA se citada ou vazio"}\n` +
                `Frase: "${phrase}"`;
              const raw = await callGeminiApi([{ text: prompt }], { temperature: 0, jsonMode: true });
              parsed = JSON.parse(raw.replace(/^```json\s*/i, "").replace(/```\s*$/i, "").trim());
            } catch (_) {
              parsed = localParseCustodyPhrase(phrase);
            }
          } else {
            parsed = localParseCustodyPhrase(phrase);
          }
          renderCustodyActionCard(prevEl, parsed);
        };

        bindMicButton(bodyEl.querySelector("#vu-ai-cmic"), inp, runAnalyze);
        bodyEl.querySelector("#vu-ai-cgo").onclick = runAnalyze;
        bodyEl.querySelectorAll("[data-cex]").forEach((b) => {
          b.onclick = () => { inp.value = b.getAttribute("data-cex"); runAnalyze(); };
        });
      } else if (tab === "summary") {
        const labGroups = getOverdueLabGroups();
        bodyEl.innerHTML =
          `<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(320px,1fr));gap:14px;">` +
            `<div class="vu-modal-box" style="padding:14px 16px;border-radius:14px;border:1px solid var(--voith-border);background:var(--voith-surface-2);display:grid;gap:9px;">` +
              `<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">` +
                `<strong style="font-size:13px;">Resumo Executivo (Teams / Reuni\u00e3o)</strong>` +
                `<div style="display:flex;gap:6px;"><button type="button" id="vu-sum-fast" class="vu-btn-sm">Padr\u00e3o</button><button type="button" id="vu-sum-ai" style="padding:5px 11px;border-radius:8px;border:none;background:#004899;color:#fff;font-weight:800;font-size:11.5px;cursor:pointer;">Refinar com IA</button></div>` +
              `</div>` +
              `<textarea id="vu-sum-out" rows="8" style="width:100%;padding:10px;border-radius:10px;border:1px solid var(--voith-border-strong);font-size:12px;line-height:1.5;box-sizing:border-box;">${escHtml(buildExecutiveSummaryLocal())}</textarea>` +
              `<div style="display:flex;justify-content:flex-end;"><button type="button" id="vu-sum-copy" class="vu-btn-sm">Copiar Resumo</button></div>` +
            `</div>` +
            `<div class="vu-modal-box" style="padding:14px 16px;border-radius:14px;border:1px solid var(--voith-border);background:var(--voith-surface-2);display:grid;gap:9px;">` +
              `<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">` +
                `<strong style="font-size:13px;">Cobran\u00e7a de Laborat\u00f3rio Externo</strong>` +
                `<button type="button" id="vu-lab-draft" style="padding:5px 11px;border-radius:8px;border:none;background:#e11d48;color:#fff;font-weight:800;font-size:11.5px;cursor:pointer;">Redigir E-mail</button>` +
              `</div>` +
              `<select id="vu-lab-pick" style="padding:7px 9px;border-radius:9px;border:1px solid var(--voith-border-strong);font-size:12px;">` +
                (labGroups.length ? labGroups.map((g, i) => `<option value="${i}">${escHtml(g.lab)} (${g.late.length} atrasado(s) / ${g.all.length} aberto(s))</option>`).join("") : `<option value="">Nenhum envio aberto no laborat\u00f3rio</option>`) +
              `</select>` +
              `<textarea id="vu-lab-out" rows="6" placeholder="Clique em Redigir E-mail para gerar a cobran\u00e7a apenas com os lotes atrasados..." style="width:100%;padding:10px;border-radius:10px;border:1px solid var(--voith-border-strong);font-size:12px;line-height:1.5;box-sizing:border-box;"></textarea>` +
              `<div style="display:flex;justify-content:flex-end;"><button type="button" id="vu-lab-copy" class="vu-btn-sm">Copiar E-mail</button></div>` +
            `</div>` +
          `</div>`;

        const sumOut = bodyEl.querySelector("#vu-sum-out");
        bodyEl.querySelector("#vu-sum-fast").onclick = () => { sumOut.value = buildExecutiveSummaryLocal(); };
        bodyEl.querySelector("#vu-sum-copy").onclick = async () => { await copyText(sumOut.value); toast("Resumo copiado!", "success"); };
        bodyEl.querySelector("#vu-sum-ai").onclick = async () => {
          const base = buildExecutiveSummaryLocal();
          sumOut.value = "Refinando resumo executivo com Voith IA...";
          try {
            sumOut.value = await callGeminiApi([{ text: `Reescreva os dados reais abaixo como um informe executivo conciso e elegante da Metrologia Voith Turbo para Teams ou e-mail \u00e0 supervis\u00e3o. Preserve exatamente todos os n\u00fameros:\n\n${base}` }], { temperature: 0.25 });
          } catch (e) { sumOut.value = base; toast(e?.message || "Erro na IA", "warn"); }
        };

        const labOut = bodyEl.querySelector("#vu-lab-out");
        bodyEl.querySelector("#vu-lab-copy").onclick = async () => { if (labOut.value) { await copyText(labOut.value); toast("E-mail de cobran\u00e7a copiado!", "success"); } };
        bodyEl.querySelector("#vu-lab-draft").onclick = async () => {
          const grp = labGroups[Number(bodyEl.querySelector("#vu-lab-pick").value)];
          if (!grp) { toast("N\u00e3o h\u00e1 envios abertos para cobrar.", "warn"); return; }
          const targetList = grp.late.length ? grp.late : grp.all;
          const lines = targetList.map((x) => `- ${x.code} (${x.desc || "Instrumento"}) | Enviado: ${x.dateEnvio || "-"} (${x.daysOut}d fora) | Prev.: ${x.datePrev || "-"} | Ref/RPS: ${x.obs || "-"}`).join("\n");
          const fallbackEmail = `Assunto: Posicionamento de Calibra\u00e7\u00e3o \u2014 Voith Turbo (${targetList.length} instrumento(s))\n\nPrezados (${grp.lab}),\n\nSolicitamos posicionamento urgente sobre o status e previs\u00e3o de entrega dos instrumentos abaixo:\n\n${lines}\n\nAtenciosamente,\nMetrologia \u2014 Voith Turbo Brasil`;
          if (!hasAiBackend()) { labOut.value = fallbackEmail; return; }
          labOut.value = "Redigindo cobran\u00e7a formal com Voith IA...";
          try {
            labOut.value = await callGeminiApi([{ text: `Redija um e-mail formal, cordial e objetivo da Metrologia Voith Turbo cobrando o laborat\u00f3rio "${grp.lab}" pelos itens abaixo (preserve exatamente todos os c\u00f3digos, datas e RPS):\n\n${lines}` }], { temperature: 0.25 });
          } catch (_) { labOut.value = fallbackEmail; }
        };

      } else {
        bodyEl.innerHTML =
          `<div class="vu-modal-box" style="padding:18px;border-radius:14px;border:1px solid var(--voith-border);background:var(--voith-surface-2);display:grid;gap:12px;text-align:center;">` +
            `<div style="font-size:14px;font-weight:800;">Leitor Inteligente de Imagem &amp; Planilha (Excel Diff)</div>` +
            `<div style="font-size:12.5px;color:var(--voith-muted);">Extraia tabelas de prints ou fotos de celular via <strong>Voith IA</strong> na nuvem para cadastrar novos itens, atualizar validades existentes (Modo Diff) ou lan\u00e7ar Perdidos.</div>` +
            `<div style="display:flex;justify-content:center;gap:10px;flex-wrap:wrap;margin-top:4px;">` +
              `<button type="button" id="vu-v-new" style="padding:10px 18px;border-radius:11px;border:none;background:linear-gradient(90deg,#002466,#004899);color:#fff;font-weight:800;font-size:12.5px;cursor:pointer;">Abrir Ler Imagem (Cadastrar Novos)</button>` +
              `<button type="button" id="vu-v-diff" class="vu-btn-sm" style="padding:10px 16px;border-radius:11px;">Abrir Atualizador Excel (Modo Diff)</button>` +
              `<button type="button" id="vu-v-lost" class="vu-btn-sm" style="padding:10px 16px;border-radius:11px;color:#be123c;border-color:#fda4af;">Importar Perdidos</button>` +
            `</div>` +
          `</div>`;
        bodyEl.querySelector("#vu-v-new").onclick = () => { close({ keepHash: true }); openImporterModal("inventory"); };
        bodyEl.querySelector("#vu-v-diff").onclick = () => { close({ keepHash: true }); openImporterModal("diff"); };
        bodyEl.querySelector("#vu-v-lost").onclick = () => { close({ keepHash: true }); openImporterModal("lost"); };
      }
    };

    ov.querySelectorAll("[data-atab]").forEach((b) => {
      b.onclick = () => { tab = b.getAttribute("data-atab"); renderTab(); };
    });
    renderTab();
  };

  /* ==================== 6. BUSCA INTELIGENTE: FUZZY + MEDIDA (HERO, INVENTÁRIO E CTRL+K) ==================== */
  const installFuzzySearch = () => {
    // A busca nativa (modules/voith-search.js) já cobre fuzzy, faixas, filtros e intenções.
    if (window.VoithSearch || window.__vsSearchNative) return;
    const STOP_WORDS = new Set([
      "de", "da", "do", "dos", "das", "em", "no", "na", "nos", "nas",
      "com", "sem", "para", "pra", "pro", "por", "que", "um", "uma",
      "uns", "umas", "o", "a", "os", "as", "e", "ou", "ate", "entre",
      "meca", "medir", "mede", "medida", "faixa", "capacidade",
      "mm", "cm", "pol", "nm", "kgf", "bar", "psi"
    ]);

    const parseSmartQuery = (rawQuery) => {
      const q = norm(rawQuery);
      const wantsOver = /\bvencid/.test(q);
      const wantsNoLoc = /\bsem local\b/.test(q);
      const wantsCust = /\b(cautel|em posse)\b/.test(q);

      const compact = q.replace(/\s+/g, "");
      const looksLikeCode = /^[a-z]{1,4}[-]?\d{3,}[a-z0-9-]*$/i.test(compact) || /^\d{5,}$/.test(compact);

      let work = q
        .replace(/\b(vencidos?|vencidas?|sem local|cautelas?|em posse)\b/g, " ")
        .replace(/\b\d{1,2}\/\d{1,2}\/\d{2,4}\b/g, " ");

      let rangeFilter = null;
      if (!looksLikeCode) {
        const rm = work.match(/(?:^|[\s(])(-?\d+(?:[.,]\d+)?)\s*(?:mm|cm|m|pol|nm|kgf|bar|psi)?\s*(?:~|\ba\b|\bate\b|\u2013|\u2014|-)\s*(-?\d+(?:[.,]\d+)?)\s*(?:mm|cm|m|pol|nm|kgf|bar|psi)?(?=$|[\s),.;])/i);
        if (rm) {
          const a = toNum(rm[1]), b = toNum(rm[2]);
          if (a !== null && b !== null) {
            rangeFilter = { isRange: true, min: Math.min(a, b), max: Math.max(a, b), rawTokens: [rm[1], rm[2]] };
            work = work.replace(rm[0], " ");
          }
        } else {
          const sm = work.match(/(?:^|[\s(])(-?\d+(?:[.,]\d+)?)(?:\s*(?:mm|cm|pol|nm|kgf|bar|psi|kg|g))?(?=$|[\s),.;])/i);
          if (sm) {
            const v = toNum(sm[1]);
            if (v !== null) {
              rangeFilter = { isRange: false, val: v, rawTokens: [sm[1]] };
              work = work.replace(sm[0], " ");
            }
          }
        }
      }

      const textTokens = work
        .split(/[^a-z0-9]+/)
        .filter((w) => w.length >= 2 && !STOP_WORDS.has(w));

      return { q, wantsOver, wantsNoLoc, wantsCust, looksLikeCode, rangeFilter, textTokens };
    };

    const getItemRange = (it, cached) => {
      if (cached && cached.min !== null && cached.max !== null) {
        return { min: cached.min, max: cached.max, display: cached.faixa || "" };
      }
      const descStr = String(it.desc || "");
      const mR = descStr.match(/(-?\d+(?:[.,]\d+)?)\s*(?:mm|cm|m|pol|"|'|nm|kgf|bar|psi)?\s*(?:~|\ba\b|\bat[e\u00e9]\b|\u2013|\u2014|-)\s*(-?\d+(?:[.,]\d+)?)\s*(?:mm|cm|m|pol|"|'|nm|kgf|bar|psi)?/i);
      const mU = !mR ? descStr.match(/\b(\d+(?:[.,]\d+)?)\s*(mm|cm|pol|nm|kgf|bar|psi)\b/i) : null;
      const fallbackFaixa = mR ? mR[0] : (mU ? `0 ~ ${mU[1]} ${mU[2]}` : "");
      return parseRange(it.min, it.max, it.faixa || fallbackFaixa);
    };

    const scoreInstrument = (it, pq, ref) => {
      const eff = typeof window.getEffectiveStatus === "function" ? window.getEffectiveStatus(it, ref) : String(it.status || "");
      const hasCust = Boolean(String(it.custodyHolder || "").trim());
      const loc = String(it.local || "").trim();

      if (pq.wantsOver && eff !== "VENCIDA") return 0;
      if (pq.wantsNoLoc && loc) return 0;
      if (pq.wantsCust && !hasCust) return 0;

      const cached = FleetStore.map.get(String(it.code || "").toUpperCase());
      const rng = getItemRange(it, cached);
      const hayStr = cached ? cached._search : norm(`${it.code} ${it.desc} ${it.setor} ${it.local} ${it.resp} ${it.cc} ${it.obs} ${it.custodyHolder || ""} ${rng.display} ${eff}`);
      const words = cached ? cached._words : hayStr.split(/[^a-z0-9]+/).filter(Boolean);
      const phonWords = cached ? cached._phonWords : null;
      const primaryWords = cached ? cached._primaryWords : norm(`${it.code} ${it.desc}`).split(/[^a-z0-9]+/).filter(Boolean);
      const primaryPhonWords = cached ? cached._primaryPhonWords : null;

      let textScore = 0;
      for (let i = 0; i < pq.textTokens.length; i++) {
        const tk = pq.textTokens[i];
        const stem = tk.length > 4 && tk.endsWith("s") ? tk.slice(0, -1) : tk;
        const scMain = fuzzyTokenScore(tk, words, phonWords);
        const scStem = stem !== tk ? fuzzyTokenScore(stem, words, phonWords) : 0;
        const bestSc = Math.max(scMain, scStem);
        if (bestSc <= 0) return 0;
        const inPrimary = fuzzyTokenScore(tk, primaryWords, primaryPhonWords) > 0 || (stem !== tk && fuzzyTokenScore(stem, primaryWords, primaryPhonWords) > 0);
        textScore += bestSc + (inPrimary ? 25 : 0);
      }

      if (!pq.rangeFilter) return textScore || 10;

      const rf = pq.rangeFilter;
      if (rf.isRange) {
        if (rng.min !== null && rng.max !== null && rng.min <= rf.min && rng.max >= rf.max) {
          const exact = rng.min === rf.min && rng.max === rf.max ? 100 : 0;
          const tightness = Math.max(0, 50 - Math.log10(Math.max(1, (rng.max - rng.min) - (rf.max - rf.min) + 1)) * 10);
          return textScore + 60 + exact + tightness;
        }
        return 0;
      }

      const v = rf.val;
      if (rng.min !== null && rng.max !== null && rng.min <= v && rng.max >= v) {
        if (rng.max === v) return textScore + 200;
        if (rng.min === v) return textScore + 160;
        const span = Math.max(1, rng.max - rng.min);
        return textScore + 80 + Math.max(0, 40 - Math.log10(span) * 8);
      }

      const numTok = String(rf.rawTokens[0] || "").replace(",", ".");
      if (numTok && (rng.min === null || rng.max === null || pq.textTokens.length === 0)) {
        if (words.some((w) => w === numTok || (numTok.length >= 4 && w.includes(numTok)))) return textScore + 40;
      }
      return 0;
    };

    const runSmartFilter = (pool, rawQuery) => {
      FleetStore.sync();
      const pq = parseSmartQuery(rawQuery);
      const ref = window.VoithDB ? window.VoithDB.getRefDate() : new Date();
      const scored = [];
      for (let i = 0; i < pool.length; i++) {
        const sc = scoreInstrument(pool[i], pq, ref);
        if (sc > 0) scored.push({ it: pool[i], sc, idx: i });
      }
      if (pq.rangeFilter || pq.textTokens.length > 0) {
        scored.sort((a, b) => (b.sc - a.sc) || (a.idx - b.idx));
      }
      return scored.map((x) => x.it);
    };

    // 1. Inventário (tabela e cartões)
    if (!window.__vuFuzzyInvWrapped && typeof window.getFilteredInventory === "function") {
      window.__vuFuzzyInvWrapped = true;
      const origGetFiltered = window.getFilteredInventory;
      window.getFilteredInventory = function () {
        const res = origGetFiltered.apply(this, arguments);
        const st = window.VoithDB && window.VoithDB.state;
        const qRaw = st && st.filters && String(st.filters.search || "").trim();
        if (!qRaw || qRaw.length < 2) return res;

        const pq = parseSmartQuery(qRaw);
        if (res.length > 0 && !pq.rangeFilter) return res;

        const savedSearch = st.filters.search;
        st.filters.search = "";
        let pool = [];
        try { pool = origGetFiltered.apply(this, arguments); }
        finally { st.filters.search = savedSearch; }

        const smart = runSmartFilter(pool, qRaw);
        return smart.length ? smart : res;
      };
    }

    // 2. Busca Rápida da Tela Inicial (Hero Banner)
    if (!window.__vuFuzzyHeroWrapped && typeof window.renderHeroQuickSearch === "function") {
      window.__vuFuzzyHeroWrapped = true;
      const origHero = window.renderHeroQuickSearch;
      window.renderHeroQuickSearch = function () {
        const inp = document.getElementById("heroQuickSearchInput");
        const box = document.getElementById("heroQuickSearchResults");
        const clr = document.getElementById("heroQuickSearchClear");
        if (!inp || !box) return origHero.apply(this, arguments);
        const raw = String(inp.value || "").trim();
        if (clr) clr.classList.toggle("hidden", !raw);
        if (!raw) {
          box.classList.add("hidden");
          box.style.display = "none";
          box.innerHTML = "";
          return;
        }

        const list = (window.VoithDB && window.VoithDB.state && window.VoithDB.state.instruments) || [];
        const matches = runSmartFilter(list, raw);
        const top = matches.slice(0, 6);
        if (!top.length) {
          box.innerHTML = `<div class="px-4 py-3 text-xs text-slate-300">Nenhum instrumento encontrado para "${escHtml(raw)}".</div>`;
          box.classList.remove("hidden");
          box.style.display = "block";
          return;
        }

        const ref = window.VoithDB ? window.VoithDB.getRefDate() : new Date();
        let rowsHtml = top.map((it) => {
          const eff = typeof window.getEffectiveStatus === "function" ? window.getEffectiveStatus(it, ref) : (it.status || "");
          const hasCust = Boolean(String(it.custodyHolder || "").trim());
          const cached = FleetStore.map.get(String(it.code || "").toUpperCase());
          const rng = getItemRange(it, cached);
          const dateTxt = typeof window.toBRDateStr === "function" ? (window.toBRDateStr(it.proxCal) || "-") : (it.proxCal || "-");
          const badgeHtml = typeof window.getStatusBadgeHtml === "function" ? window.getStatusBadgeHtml(eff) : statusBadgeHtml(eff);
          return `<button type="button" onclick="clearHeroQuickSearch(); ${hasCust ? `openCustodyItemDetail(${it.id})` : `openInspectorModal(${it.id})`}" class="w-full px-4 py-2.5 text-left hover:bg-white/10 flex items-center justify-between gap-3 cursor-pointer transition">` +
            `<div class="min-w-0">` +
              `<div class="flex items-center gap-2">` +
                `<span class="font-mono font-extrabold text-xs text-[#00A8E8]">${escHtml(it.code)}</span>` +
                `<span class="text-xs font-bold text-white truncate">${escHtml(it.desc)}</span>` +
              `</div>` +
              `<div class="text-[11px] text-slate-300 truncate mt-0.5">${rng.display ? `Faixa: <span class="font-mono text-sky-300">${escHtml(rng.display)}</span> &bull; ` : ""}${escHtml(it.local || "Sem local")} &bull; Val.: ${escHtml(dateTxt)}${hasCust ? ` &bull; <span class="text-amber-300 font-bold">Em posse: ${escHtml(it.custodyHolder)}</span>` : ""}</div>` +
            `</div>` +
            `<div class="shrink-0">${badgeHtml}</div>` +
          `</button>`;
        }).join("");

        rowsHtml += `<button type="button" onclick="submitHeroQuickSearch()" class="w-full px-4 py-2 text-center text-[11px] font-extrabold text-[#00A8E8] hover:bg-white/10 cursor-pointer">Ver todos os ${matches.length} resultado(s) no Invent\u00e1rio &rarr;</button>`;
        box.innerHTML = rowsHtml;
        box.classList.remove("hidden");
        box.style.display = "block";
      };
    }

    // 3. Spotlight Global (Ctrl + K)
    if (!window.__vuFuzzyCmdWrapped && typeof window.renderCommandPalette === "function") {
      window.__vuFuzzyCmdWrapped = true;
      const origCmd = window.renderCommandPalette;
      window.renderCommandPalette = function () {
        origCmd.apply(this, arguments);
        const inp = document.getElementById("cmdSearchInput");
        const listEl = document.getElementById("cmdResultsList");
        if (!inp || !listEl) return;
        const raw = String(inp.value || "").trim();
        if (raw.length < 2) return;

        const pq = parseSmartQuery(raw);
        if (!listEl.textContent.includes("Nenhum resultado") && !pq.rangeFilter) return;

        const list = (window.VoithDB && window.VoithDB.state && window.VoithDB.state.instruments) || [];
        const hits = runSmartFilter(list, raw).slice(0, 10);
        if (!hits.length) return;

        const ref = window.VoithDB ? window.VoithDB.getRefDate() : new Date();
        listEl.innerHTML =
          `<div style="padding:5px 10px;font-size:10.5px;font-weight:800;color:#0284c7;text-transform:uppercase;">Resultados Inteligentes (${hits.length})</div>` +
          hits.map((it) => {
            const eff = typeof window.getEffectiveStatus === "function" ? window.getEffectiveStatus(it, ref) : (it.status || "");
            const cached = FleetStore.map.get(String(it.code || "").toUpperCase());
            const rng = getItemRange(it, cached);
            return `<button type="button" data-fcmd="${it.id}" class="w-full text-left px-3.5 py-2.5 rounded-xl flex items-center justify-between gap-3 cursor-pointer hover:bg-[#F3F6FA] dark:hover:bg-[#132846]">` +
              `<div class="min-w-0"><div class="text-xs font-bold truncate">${escHtml(it.code)} \u2014 ${escHtml(it.desc)}</div><div class="text-[11px] truncate text-slate-400">${rng.display ? `Faixa: ${escHtml(rng.display)} &bull; ` : ""}${escHtml(eff)} &bull; ${escHtml(it.local || "Sem local")}</div></div>` +
              `<span class="text-[10px] font-extrabold uppercase text-sky-600">${pq.rangeFilter ? "FAIXA" : "FUZZY"}</span>` +
            `</button>`;
          }).join("");

        listEl.querySelectorAll("[data-fcmd]").forEach((b) => {
          b.onclick = () => {
            if (typeof window.closeCommandPalette === "function") window.closeCommandPalette();
            if (typeof window.openInspectorModal === "function") window.openInspectorModal(Number(b.getAttribute("data-fcmd")));
          };
        });
      };
    }
  };
  
  /* ==================== 7. BOTÃO CLONAR + RENOVAÇÃO RÁPIDA + SUBSTITUTO + LER IMAGEM NO INSPECTOR ==================== */
  const cloneCurrentInspectorItem = async () => {
    const idVal = Number((document.getElementById("inspId") || {}).value || -1);
    if (idVal === -1 || typeof window.openInspectorModal !== "function") return;
    const snap = {
      cc: (document.getElementById("inspCC") || {}).value || "",
      desc: (document.getElementById("inspDesc") || {}).value || "",
      min: (document.getElementById("inspMin") || {}).value || "",
      max: (document.getElementById("inspMax") || {}).value || "",
      setor: (document.getElementById("inspSetor") || {}).value || "",
      resp: (document.getElementById("inspResp") || {}).value || "",
      local: (document.getElementById("inspLocal") || {}).value || "",
      date: (document.getElementById("inspDate") || {}).value || "",
      status: (document.getElementById("inspStatus") || {}).value || "AUTO",
      cycle: (document.getElementById("inspCycle") || {}).value || "12",
      cycleCustom: (document.getElementById("inspCycleCustom") || {}).value || "",
      obs: (document.getElementById("inspObs") || {}).value || ""
    };
    window.openInspectorModal(-1);
    await sleep(60);
    setControlValue(document.getElementById("inspCC"), snap.cc);
    setControlValue(document.getElementById("inspDesc"), snap.desc);
    setControlValue(document.getElementById("inspMin"), snap.min);
    setControlValue(document.getElementById("inspMax"), snap.max);
    setControlValue(document.getElementById("inspSetor"), snap.setor);
    setControlValue(document.getElementById("inspResp"), snap.resp);
    setControlValue(document.getElementById("inspLocal"), snap.local);
    setControlValue(document.getElementById("inspDate"), snap.date);
    setControlValue(document.getElementById("inspStatus"), snap.status);
    setControlValue(document.getElementById("inspCycle"), snap.cycle);
    if (snap.cycle === "CUSTOM") setControlValue(document.getElementById("inspCycleCustom"), snap.cycleCustom);
    setControlValue(document.getElementById("inspObs"), snap.obs);
    const codeEl = document.getElementById("inspCode");
    if (codeEl) { setControlValue(codeEl, ""); codeEl.focus(); }
    toast("Instrumento clonado! Digite apenas o novo C\u00f3digo e salve.", "success", 4200);
  };

  const pushTimelineEvent = (code, kind, title, detail) => {
    const c = String(code || "").trim().toUpperCase();
    if (!c) return;
    try {
      const store = JSON.parse(localStorage.getItem(TIMELINE_KEY) || "{}");
      if (!Array.isArray(store[c])) store[c] = [];
      store[c].unshift({ ts: new Date().toISOString(), kind: kind || "edit", title, detail: String(detail || "").trim() });
      if (store[c].length > 50) store[c] = store[c].slice(0, 50);
      localStorage.setItem(TIMELINE_KEY, JSON.stringify(store));
      syncExtraMetaWithCloud(true);
    } catch (_) {}
  };

  const openSubstituteModal = (code) => {
    FleetStore.sync(true);
    const target = FleetStore.map.get(String(code || "").toUpperCase());
    if (!target) { toast("Instrumento n\u00e3o encontrado.", "warn"); return; }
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
        `<div style="background:linear-gradient(90deg,#002466,#0284c7);color:#fff;padding:14px 18px;display:flex;justify-content:space-between;align-items:center;"><strong style="font-size:15px;">Substitutos Livres para ${escHtml(target.code)} (${cands.length})</strong><button type="button" id="vu-sub-x" style="border:none;background:transparent;color:#fff;font-size:20px;cursor:pointer;">&times;</button></div>` +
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
      b.onclick = () => { ov.remove(); if (typeof window.openInspectorModal === "function") window.openInspectorModal(Number(b.getAttribute("data-sub-open"))); };
    });
  };

  const getLoggedInUserName = () => {
    try {
      const st = window.VoithDB && window.VoithDB.state;
      const candObjs = [st?.currentUser, st?.user, st?.session, st?.auth, st?.profile, window.VOITH_USER];
      for (let i = 0; i < candObjs.length; i++) {
        const u = candObjs[i];
        const nm = u && (u.name || u.nome || u.fullName || u.displayName);
        if (nm && String(nm).trim().length >= 2) return String(nm).trim();
      }
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i) || "";
        if (!/(user|session|auth|login|profile)/i.test(k)) continue;
        try {
          const obj = JSON.parse(localStorage.getItem(k) || "null");
          const nm = obj && (obj.name || obj.nome || obj.user?.name || obj.user?.nome);
          if (nm && String(nm).trim().length >= 2) return String(nm).trim();
        } catch (_) {}
      }
      const roleNodes = Array.from(document.querySelectorAll("aside *, nav *")).filter((el) =>
        el.children.length === 0 && /^(administrador|editor|t[e\u00e9]cnico|metrologista|operador|visualizador)$/i.test(String(el.textContent || "").trim())
      );
      if (roleNodes.length && roleNodes[0].previousElementSibling) {
        const txt = String(roleNodes[0].previousElementSibling.textContent || "").trim();
        if (txt.length >= 2 && txt.length <= 45) return txt;
      }
    } catch (_) {}
    return localStorage.getItem("voith_quick_cust_name") || "Pablo Carvalho";
  };

  const fillQuickCalibrationCustodyFields = (originLocal = "") => {
    const modal = document.getElementById("custodyModal");
    if (!modal) return;
    const holderName = getLoggedInUserName();
    const todayBr = new Date().toLocaleDateString("pt-BR");

    setControlValue(document.getElementById("custHolderInp"), holderName);

    const dateInp =
      document.getElementById("custDateInp") ||
      document.getElementById("custodyDateInp") ||
      document.getElementById("custDate") ||
      modal.querySelector("input[type='date'], input[id*='date' i], input[placeholder*='DD/MM' i]");
    if (dateInp) setControlValue(dateInp, todayBr);

    const retInp = document.getElementById("custReturnInp");
    if (retInp && !String(retInp.value || "").trim() && originLocal) {
      setControlValue(retInp, originLocal);
    }

    setControlValue(document.getElementById("custReasonInp"), "Levado para calibra\u00e7\u00e3o");
    setControlValue(document.getElementById("custStatusSel"), "AGUARDANDO CALIBRA\u00c7\u00c3O");
    toast(`\u2713 Cautela preenchida (${holderName} \u2022 ${todayBr} \u2022 Calibra\u00e7\u00e3o). Confira e salve!`, "success", 4200);
  };

  const openQuickCalibrationCustodyFromInspector = async () => {
    if (!window.VoithDB?.isEditor()) {
      toast("Entre no Modo Editor para registrar cautela.", "warn");
      if (typeof window.openLoginModal === "function") window.openLoginModal();
      return;
    }
    const idVal = Number((document.getElementById("inspId") || {}).value || -1);
    if (idVal === -1 || typeof window.openCustodyForItem !== "function") return;
    const originLocal = String((document.getElementById("inspLocal") || {}).value || "").trim();
    window.openCustodyForItem(idVal);
    await sleep(160);
    fillQuickCalibrationCustodyFields(originLocal);
  };

  const renderQuickCalBtnInCustodyModal = () => {
    const modal = document.getElementById("custodyModal");
    if (!modal || modal.classList.contains("hidden")) return;
    const holderInp = document.getElementById("custHolderInp");
    if (!holderInp) return;
    const fieldBlock = holderInp.closest("div") && holderInp.closest("div").parentElement;
    if (!fieldBlock || document.getElementById("vu-cust-autofill-cal")) return;

    const btn = document.createElement("button");
    btn.id = "vu-cust-autofill-cal";
    btn.type = "button";
    btn.className = "editor-only";
    btn.style.cssText = "width:100%;margin-bottom:10px;padding:9px 12px;border-radius:10px;border:1px solid #0284c7;background:rgba(2,132,199,.10);color:#0369a1;font-weight:800;font-size:12px;cursor:pointer;display:flex;align-items:center;justify-content:center;gap:6px;touch-action:manipulation;";
    btn.textContent = "Preencher R\u00e1pido: Meu Nome + Hoje + Levando p/ Calibra\u00e7\u00e3o";
    btn.onclick = () => {
      const items = getCustodyTargetItems();
      const orig = items[0] && items[0].local ? String(items[0].local).trim() : "";
      fillQuickCalibrationCustodyFields(orig);
    };
    fieldBlock.insertBefore(btn, holderInp.closest("div"));
  };

  /* -------------------- AUTOCOMPLETAR + SETINHA TOUCH (SUBSTITUI DATALIST QUEBRADO NO MOBILE) -------------------- */
  let acMenuEl = null;
  let acActiveInp = null;
  let acShowAllMode = false;

  const closeAcMenu = () => {
    if (acMenuEl) acMenuEl.style.display = "none";
    acActiveInp = null;
    acShowAllMode = false;
  };

  const getAutocompleteOptions = (inp) => {
    const set = new Set();
    const dlId = inp.dataset.vuDatalist || inp.getAttribute("list") || "";
    if (dlId) {
      const dl = document.getElementById(dlId);
      if (dl) {
        dl.querySelectorAll("option").forEach((o) => {
          const v = String(o.value || o.textContent || "").trim();
          if (v) set.add(v);
        });
      }
    }
    FleetStore.sync();
    const id = String(inp.id || "");
    if (id === "inspLocal" || id === "custReturnInp") {
      FleetStore.list.forEach((it) => { if (it.local && it.local !== "-") set.add(it.local); });
    } else if (id === "inspSetor") {
      FleetStore.list.forEach((it) => { if (it.setor) set.add(it.setor); });
    } else if (id === "inspResp") {
      FleetStore.list.forEach((it) => { if (it.resp) set.add(it.resp); });
    } else if (id === "inspDesc") {
      FleetStore.list.forEach((it) => { if (it.desc) set.add(it.desc); });
    } else if (id === "custHolderInp") {
      FleetStore.list.forEach((it) => {
        if (it.resp) set.add(it.resp);
        if (it.raw && it.raw.custodyHolder) set.add(String(it.raw.custodyHolder).trim());
      });
      const me = getLoggedInUserName();
      if (me) set.add(me);
    }
    return Array.from(set).filter(Boolean).sort((a, b) => a.localeCompare(b, "pt-BR"));
  };

  const positionAcMenu = () => {
    if (!acMenuEl || acMenuEl.style.display === "none" || !acActiveInp || !isVisible(acActiveInp)) {
      closeAcMenu();
      return;
    }
    const r = acActiveInp.getBoundingClientRect();
    const vv = window.visualViewport;
    const vvTop = vv ? vv.offsetTop : 0;
    const vvHeight = vv ? vv.height : window.innerHeight;
    const vvWidth = vv ? vv.width : window.innerWidth;

    const spaceBelow = (vvTop + vvHeight) - r.bottom - 8;
    const spaceAbove = r.top - vvTop - 8;
    const openAbove = spaceBelow < 165 && spaceAbove > spaceBelow;

    acMenuEl.style.left = Math.max(8, Math.min(r.left, vvWidth - Math.max(220, r.width) - 8)) + "px";
    acMenuEl.style.width = Math.min(vvWidth - 16, Math.max(220, r.width)) + "px";

    if (openAbove) {
      const mh = Math.min(240, Math.max(110, spaceAbove));
      acMenuEl.style.maxHeight = mh + "px";
      acMenuEl.style.top = "auto";
      acMenuEl.style.bottom = (window.innerHeight - r.top + 4) + "px";
    } else {
      const mh = Math.min(240, Math.max(110, spaceBelow));
      acMenuEl.style.maxHeight = mh + "px";
      acMenuEl.style.bottom = "auto";
      acMenuEl.style.top = (r.bottom + 4) + "px";
    }
  };

  const openAcMenu = (inp, showAll = false) => {
    const allOpts = getAutocompleteOptions(inp);
    if (!allOpts.length) { closeAcMenu(); return; }

    const curRaw = String(inp.value || "").trim();
    const curNorm = norm(curRaw);
    let list = allOpts;

    if (!showAll && curNorm) {
      const starts = [];
      const includes = [];
      const fuzzy = [];
      allOpts.forEach((opt) => {
        const no = norm(opt);
        if (no.startsWith(curNorm)) starts.push(opt);
        else if (no.includes(curNorm)) includes.push(opt);
        else if (curNorm.length >= 3 && fuzzyWordMatch(curNorm, no.split(/[^a-z0-9]+/))) fuzzy.push(opt);
      });
      list = [...starts, ...includes, ...fuzzy];
    }

    if (!acMenuEl || !acMenuEl.isConnected) {
      acMenuEl = document.createElement("div");
      acMenuEl.id = "vu-ac-menu";
      document.body.appendChild(acMenuEl);
    }

    acActiveInp = inp;
    acShowAllMode = showAll;

    if (!list.length) {
      acMenuEl.innerHTML = `<div style="padding:11px 13px;font-size:12.5px;color:var(--voith-muted);">Nenhuma op\u00e7\u00e3o encontrada para "${escHtml(curRaw)}"</div>`;
    } else {
      acMenuEl.innerHTML = list.slice(0, 80).map((opt) => {
        const isCur = curNorm && norm(opt) === curNorm;
        return `<button type="button" class="vu-ac-opt ${isCur ? "is-cur" : ""}" data-ac-val="${escHtml(opt)}"><span>${escHtml(opt)}</span>${isCur ? `<span style="font-size:12px;">\u2713</span>` : ""}</button>`;
      }).join("");

      acMenuEl.querySelectorAll(".vu-ac-opt").forEach((btn) => {
        const pick = (e) => {
          e.preventDefault();
          e.stopPropagation();
          setControlValue(inp, btn.getAttribute("data-ac-val"));
          closeAcMenu();
        };
        btn.addEventListener("pointerdown", pick);
        btn.addEventListener("mousedown", pick);
      });
    }

    acMenuEl.style.display = "block";
    positionAcMenu();
    const curBtn = acMenuEl.querySelector(".is-cur");
    if (curBtn) curBtn.scrollIntoView({ block: "nearest" });
  };

  const enhanceDatalistInputs = () => {
    if (acActiveInp && !isVisible(acActiveInp)) closeAcMenu();

    const targets = new Set();
    document.querySelectorAll("#inspectorOverlay input[list], #custodyModal input[list], #externalModal input[list]").forEach((el) => targets.add(el));
    ["inspLocal", "inspSetor", "inspResp", "inspDesc", "custReturnInp", "custHolderInp"].forEach((id) => {
      const el = document.getElementById(id);
      if (el && el.tagName === "INPUT") targets.add(el);
    });

    targets.forEach((inp) => {
      if (!isVisible(inp)) return;
      if (inp.hasAttribute("list")) {
        inp.dataset.vuDatalist = inp.getAttribute("list");
        inp.removeAttribute("list");
      }
      if (inp.dataset.vuAcReady === "1") return;
      inp.dataset.vuAcReady = "1";
      inp.setAttribute("autocomplete", "off");

      const parent = inp.parentNode;
      if (!parent) return;
      const wrap = document.createElement("div");
      wrap.className = "vu-ac-wrap";
      parent.insertBefore(wrap, inp);
      wrap.appendChild(inp);

      const arrow = document.createElement("button");
      arrow.type = "button";
      arrow.className = "vu-ac-arrow";
      arrow.tabIndex = -1;
      arrow.setAttribute("aria-label", "Mostrar op\u00e7\u00f5es");
      arrow.innerHTML = `<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><path d="M7 10l5 5 5-5z"/></svg>`;
      wrap.appendChild(arrow);

      const toggleList = (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (acActiveInp === inp && acMenuEl && acMenuEl.style.display !== "none" && acShowAllMode) {
          closeAcMenu();
        } else {
          openAcMenu(inp, true);
        }
      };
      arrow.addEventListener("pointerdown", toggleList);

      inp.addEventListener("input", () => openAcMenu(inp, false));
      inp.addEventListener("focus", () => {
        const opts = getAutocompleteOptions(inp);
        const valNorm = norm(inp.value);
        const exactMatch = !valNorm || opts.some((o) => norm(o) === valNorm);
        openAcMenu(inp, exactMatch);
      });
    });

    if (!window.__vuAcGlobalHooks) {
      window.__vuAcGlobalHooks = true;
      document.addEventListener("pointerdown", (ev) => {
        if (!acMenuEl || acMenuEl.style.display === "none") return;
        if (acMenuEl.contains(ev.target)) return;
        if (acActiveInp && acActiveInp.closest(".vu-ac-wrap")?.contains(ev.target)) return;
        closeAcMenu();
      }, true);
      window.addEventListener("resize", positionAcMenu);
      document.addEventListener("scroll", positionAcMenu, true);
      if (window.visualViewport) {
        window.visualViewport.addEventListener("resize", positionAcMenu);
        window.visualViewport.addEventListener("scroll", positionAcMenu);
      }
    }
  };
  const renderInspectorExtras = () => {
    const ov = document.getElementById("inspectorOverlay");
    if (!ov || ov.classList.contains("hidden")) return;
    const isNew = Number((document.getElementById("inspId") || {}).value || -1) === -1;

    const custBtn = document.getElementById("inspCustodyQuickBtn");
    if (custBtn && custBtn.parentElement) {
      let cloneBtn = document.getElementById("vu-clone-item-btn");
      if (!cloneBtn) {
        cloneBtn = document.createElement("button");
        cloneBtn.id = "vu-clone-item-btn"; cloneBtn.type = "button"; cloneBtn.className = "editor-only vu-btn-sm";
        cloneBtn.style.padding = "4px 9px"; cloneBtn.textContent = "Clonar";
        cloneBtn.onclick = cloneCurrentInspectorItem;
        custBtn.insertAdjacentElement("beforebegin", cloneBtn);
      }
      cloneBtn.style.display = isNew ? "none" : "inline-flex";

      let subBtn = document.getElementById("vu-find-sub-btn");
      if (!subBtn) {
        subBtn = document.createElement("button");
        subBtn.id = "vu-find-sub-btn"; subBtn.type = "button"; subBtn.className = "vu-btn-sm";
        subBtn.style.padding = "4px 9px"; subBtn.textContent = "Substituto";
        subBtn.onclick = () => { const c = String((document.getElementById("inspCode") || {}).value || "").trim().toUpperCase(); if (c) openSubstituteModal(c); };
        custBtn.insertAdjacentElement("afterend", subBtn);
      }
      subBtn.style.display = isNew ? "none" : "inline-flex";

      let quickCalBtn = document.getElementById("vu-quick-cal-cust-btn");
      if (!quickCalBtn) {
        quickCalBtn = document.createElement("button");
        quickCalBtn.id = "vu-quick-cal-cust-btn";
        quickCalBtn.type = "button";
        quickCalBtn.className = "editor-only";
        quickCalBtn.style.cssText = "padding:5px 10px;border-radius:8px;border:1px solid #0284c7;background:rgba(2,132,199,.12);color:#0369a1;font-weight:800;font-size:11.5px;cursor:pointer;display:inline-flex;align-items:center;gap:4px;white-space:nowrap;touch-action:manipulation;";
        quickCalBtn.textContent = "Levar p/ Calib.";
        quickCalBtn.onclick = openQuickCalibrationCustodyFromInspector;
        custBtn.insertAdjacentElement("afterend", quickCalBtn);
      }
      quickCalBtn.style.display = isNew ? "none" : "inline-flex";
    }

    // Atalho "Ler Imagem / Excel" dentro do "+ Novo Item"
    const codeEl = document.getElementById("inspCode");
    const formWrap = codeEl && codeEl.closest("form, .space-y-4, .p-5, .p-6");
    let imgNewBtn = document.getElementById("vu-insp-img-shortcut");
    if (isNew && formWrap && !imgNewBtn) {
      imgNewBtn = document.createElement("button");
      imgNewBtn.id = "vu-insp-img-shortcut";
      imgNewBtn.type = "button";
      imgNewBtn.className = "editor-only";
      imgNewBtn.style.cssText = "width:100%;margin-bottom:10px;padding:9px 12px;border-radius:10px;border:1px dashed #0284c7;background:rgba(2,132,199,.08);color:#0284c7;font-weight:800;font-size:12px;cursor:pointer;display:flex;align-items:center;justify-content:center;gap:7px;";
      imgNewBtn.innerHTML = `${ICONS.cam}<span>Importar v\u00e1rios por Imagem (IA) ou Excel</span>`;
      imgNewBtn.onclick = () => {
        if (typeof window.closeInspectorModal === "function") window.closeInspectorModal();
        setTimeout(() => openImporterModal("inventory"), 100);
      };
      formWrap.prepend(imgNewBtn);
    } else if (imgNewBtn) {
      imgNewBtn.style.display = isNew ? "flex" : "none";
    }

    const dateInp = document.getElementById("inspDate");
    if (dateInp && dateInp.parentElement && !document.getElementById("vu-quick-cal-bar")) {
      const bar = document.createElement("div");
      bar.id = "vu-quick-cal-bar"; bar.className = "editor-only";
      bar.style.cssText = "display:flex;align-items:center;gap:5px;flex-wrap:wrap;margin-top:5px;";
      bar.innerHTML =
        `<span style="font-size:10.5px;font-weight:800;color:var(--voith-muted);">Renovar:</span>` +
        `<button type="button" data-addm="6" class="vu-btn-sm" style="padding:2px 7px;font-size:10.5px;">+6m</button>` +
        `<button type="button" data-addm="12" class="vu-btn-sm" style="padding:2px 7px;font-size:10.5px;">+1 ano</button>` +
        `<button type="button" data-addm="24" class="vu-btn-sm" style="padding:2px 7px;font-size:10.5px;">+2 anos</button>`;
      bar.querySelectorAll("[data-addm]").forEach((btn) => {
        btn.onclick = () => {
          const m = Number(btn.getAttribute("data-addm"));
          const nextBr = addMonthsBR(m);
          setControlValue(dateInp, nextBr);
          const curCode = String((document.getElementById("inspCode") || {}).value || "").trim().toUpperCase();
          if (curCode) pushTimelineEvent(curCode, "lab", `Validade renovada (+${m}m)`, `Nova validade: ${nextBr}`);
          toast(`Validade definida para ${nextBr}`, "success");
        };
      });
      dateInp.parentElement.insertAdjacentElement("afterend", bar);
    }
  };

  /* ==================== 8. CAUTELA: ATUALIZAR VALIDADE (SÓ AGUARDANDO CALIBRAÇÃO) ==================== */
  const getCustodyTargetItems = () => {
    const db = window.VoithDB && window.VoithDB.state;
    const ids = Array.isArray(window._custTargetIds) ? window._custTargetIds : [];
    if (!db || !Array.isArray(db.instruments)) return [];
    return ids.map((id) => db.instruments.find((x) => Number(x.id) === Number(id))).filter(Boolean);
  };

  const isWaitingCalibrationMode = (items) => {
    if (norm((document.getElementById("custStatusSel") || {}).value).includes("aguardando calibr")) return true;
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
    const sugDate = cyc > 0 ? addMonthsBR(cyc) : (typeof window.toBRDateStr === "function" ? window.toBRDateStr(first.proxCal || "") : "");

    const box = document.createElement("div");
    box.id = "vu-ret-val-box";
    box.style.cssText = "padding:9px 11px;border-radius:10px;background:rgba(255,255,255,.85);border:1px solid #a7f3d0;display:grid;gap:7px;";
    box.innerHTML =
      `<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">` +
        `<label for="vu-ret-new-valid" style="font-size:10.5px;font-weight:800;text-transform:uppercase;color:#065f46;">Atualizar Validade na Volta (Aguardando Calibra\u00e7\u00e3o)</label>` +
        `<div style="display:flex;gap:4px;"><button type="button" data-rm="6" style="padding:2px 7px;border-radius:6px;border:1px solid #6ee7b7;background:#ecfdf5;color:#065f46;font-size:10.5px;font-weight:800;cursor:pointer;">+6m</button><button type="button" data-rm="12" style="padding:2px 7px;border-radius:6px;border:1px solid #6ee7b7;background:#ecfdf5;color:#065f46;font-size:10.5px;font-weight:800;cursor:pointer;">+1a</button><button type="button" data-rm="24" style="padding:2px 7px;border-radius:6px;border:1px solid #6ee7b7;background:#ecfdf5;color:#065f46;font-size:10.5px;font-weight:800;cursor:pointer;">+2a</button></div>` +
      `</div>` +
      `<input id="vu-ret-new-valid" type="text" maxlength="10" value="${escHtml(sugDate)}" placeholder="DD/MM/AAAA" style="width:100%;padding:7px 10px;border-radius:8px;border:1px solid #34d399;background:#ffffff;color:#0f172a;font-family:monospace;font-size:12.5px;font-weight:700;box-sizing:border-box;">`;

    const retBtn = Array.from(banner.querySelectorAll("button")).find((b) => /confirmar devolu/i.test(norm(b.textContent)));
    if (retBtn) banner.insertBefore(box, retBtn);
    else banner.appendChild(box);

    const inp = box.querySelector("#vu-ret-new-valid");
    inp.addEventListener("input", () => { if (typeof window.maskBRDate === "function") window.maskBRDate(inp); });
    box.querySelectorAll("[data-rm]").forEach((b) => { b.onclick = () => { inp.value = addMonthsBR(b.getAttribute("data-rm")); }; });

    if (retBtn && !retBtn.dataset.vuValHook) {
      retBtn.dataset.vuValHook = "1";
      retBtn.addEventListener("click", () => {
        const curInp = document.getElementById("vu-ret-new-valid");
        const newVal = curInp ? curInp.value.trim() : "";
        if (!newVal || newVal.length < 8) return;
        const resetChk = document.getElementById("custResetStatusChk");
        if (resetChk) resetChk.checked = true;
        getCustodyTargetItems().forEach((it) => {
          it.proxCal = newVal; it.status = "AUTO";
          pushTimelineEvent(it.code, "lab", "Validade atualizada na devolu\u00e7\u00e3o", `Nova validade: ${newVal}`);
        });
      }, true);
    }
  };

  /* ==================== 9. PAINEL DE SAÚDE DO SISTEMA (ADMIN -> OTA & TELEMETRIA) ==================== */
  const renderSystemHealthCard = async (force = false) => {
    const otaPane = document.getElementById("admPaneOta");
    const admModal = document.getElementById("adminUsersModal");
    if (!otaPane || !admModal || admModal.classList.contains("hidden") || otaPane.classList.contains("hidden")) return;
    let card = document.getElementById("vu-health-card");
    if (card && !force) return;

    const stats = await getIdbStats();
    const db = window.VoithDB && window.VoithDB.state;
    const outboxCnt = (db?.outbox?.length || 0) + stats.queueCount;
    const tel = (db?.telemetry || []).filter((t) => Number(t.latencyMs) > 0).slice(0, 20);
    const avgMs = tel.length ? Math.round(tel.reduce((a, b) => a + Number(b.latencyMs || 0), 0) / tel.length) : 0;

    if (!card) {
      card = document.createElement("div");
      card.id = "vu-health-card"; card.className = "vu-modal-box";
      card.style.cssText = "padding:13px 15px;border-radius:12px;border:1px solid #bae6fd;background:rgba(2,132,199,.07);display:grid;gap:10px;";
      otaPane.prepend(card);
    }
    card.innerHTML =
      `<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;"><strong style="font-size:13px;color:#0284c7;">Sa\u00fade do Sistema (Tempo Real)</strong><div style="display:flex;gap:6px;"><button type="button" id="vu-hc-ref" class="vu-btn-sm">Atualizar</button><button type="button" id="vu-hc-ota" class="vu-btn-sm">Checar Vers\u00e3o</button><button type="button" id="vu-hc-clear" class="vu-btn-sm" style="color:#dc2626;border-color:#fca5a5;">Limpar Cache Local</button></div></div>` +
      `<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr));gap:8px;font-size:11.5px;">` +
        `<div class="vu-modal-card" style="padding:8px 10px;border-radius:9px;border:1px solid var(--voith-border);"><div style="font-size:10px;color:var(--voith-muted);font-weight:700;">CACHE INDEXEDDB</div><strong class="vu-num" style="font-size:14px;">${stats.swrKb} KB</strong> <span style="opacity:.7;">(${stats.swrCount} reg.)</span></div>` +
        `<div class="vu-modal-card" style="padding:8px 10px;border-radius:9px;border:1px solid var(--voith-border);"><div style="font-size:10px;color:var(--voith-muted);font-weight:700;">FILA OFFLINE</div><strong class="vu-num" style="font-size:14px;color:${outboxCnt ? "#d97706" : "#16a34a"};">${outboxCnt} pend.</strong></div>` +
        `<div class="vu-modal-card" style="padding:8px 10px;border-radius:9px;border:1px solid var(--voith-border);"><div style="font-size:10px;color:var(--voith-muted);font-weight:700;">LAT\u00caNCIA SUPABASE</div><strong class="vu-num" style="font-size:14px;">${avgMs ? avgMs + " ms" : "OK"}</strong></div>` +
        `<div class="vu-modal-card" style="padding:8px 10px;border-radius:9px;border:1px solid var(--voith-border);"><div style="font-size:10px;color:var(--voith-muted);font-weight:700;">FROTA EM RAM</div><strong class="vu-num" style="font-size:14px;">${db?.instruments?.length || 0} ativos</strong></div>` +
      `</div>`;
    card.querySelector("#vu-hc-ref").onclick = () => renderSystemHealthCard(true);
    const otaChkBtn = card.querySelector("#vu-hc-ota"); if (otaChkBtn) otaChkBtn.onclick = () => checkAppUpdates(true);
    card.querySelector("#vu-hc-clear").onclick = clearLocalCacheSafely;
  };

  /* ==================== 10. LIXEIRA 30D, SANEAMENTO, EDIÇÃO EM MASSA, IMPORTADOR LER IMAGEM / DIFF ==================== */
  const loadTrash = () => {
    try { const a = JSON.parse(localStorage.getItem(TRASH_KEY) || "[]"); return Array.isArray(a) ? a.filter((x) => x && x.code && (!x.expiresAt || x.expiresAt > Date.now())) : []; }
    catch (_) { return []; }
  };
  const saveTrash = (a) => { try { localStorage.setItem(TRASH_KEY, JSON.stringify(a.slice(0, 200))); syncExtraMetaWithCloud(true); } catch (_) {} };

  const hookSoftDelete = () => {
    if (window.__vuSoftDelV61) return;
    window.__vuSoftDelV61 = true;
    document.addEventListener("click", (ev) => {
      
      if (!ev.target?.closest?.("#confirmProceedBtn")) return;
      const title = norm((document.getElementById("confirmTitle") || {}).textContent);
      const msg = String((document.getElementById("confirmMessage") || {}).textContent || "");
      if (!title.includes("excluir")) return;
      const db = window.VoithDB?.state;
      if (!db?.instruments) return;
      const archive = (it) => {
        if (!it?.code) return;
        const list = loadTrash().filter((x) => x.code !== it.code);
        list.unshift({ ...it, deletedAt: Date.now(), expiresAt: Date.now() + TRASH_DAYS * 86400000 });
        saveTrash(list);
      };
      if (title.includes("em lote") && db.selectedIds?.size) db.selectedIds.forEach((id) => archive(db.instruments.find((x) => x.id === id)));
      else { const cm = msg.match(/\b([A-Z]{2,4}[-]?\d{4,7}[A-Z0-9-]*)\b/); if (cm) archive(db.instruments.find((x) => String(x.code || "").toUpperCase() === cm[1].toUpperCase())); }
    }, true);
  };

  const openTrashModal = () => {
    const old = document.getElementById("vu-trash-modal"); if (old) old.remove();
    const ov = document.createElement("div"); ov.id = "vu-trash-modal";
    ov.style.cssText = "position:fixed;inset:0;z-index:2147482920;background:rgba(15,23,42,.66);display:flex;align-items:center;justify-content:center;padding:14px;font-family:Inter,sans-serif;";
    const draw = () => {
      const items = loadTrash();
      ov.innerHTML =
        `<div class="vu-modal-card" style="width:min(740px,96vw);max-height:86vh;background:#fff;border-radius:16px;overflow:hidden;box-shadow:0 26px 68px rgba(0,0,0,.48);display:flex;flex-direction:column;">` +
          `<div style="background:linear-gradient(90deg,#7f1d1d,#b91c1c);color:#fff;padding:14px 18px;display:flex;justify-content:space-between;align-items:center;"><div><strong style="font-size:15px;">Lixeira (${items.length})</strong><div style="font-size:11.5px;color:#fecaca;">Protegidos por ${TRASH_DAYS} dias.</div></div><button type="button" id="vu-tr-x" style="border:none;background:transparent;color:#fff;font-size:20px;cursor:pointer;">&times;</button></div>` +
          `<div style="padding:14px 18px;overflow-y:auto;display:grid;gap:8px;flex:1;">` +
            (items.length
              ? items.map((it) => `<div class="vu-modal-box" style="padding:10px 12px;border-radius:10px;border:1px solid #cbd5e1;display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;font-size:12px;"><span><strong style="color:#004899;">${escHtml(it.code)}</strong> \u2014 ${escHtml(it.desc || "")}<br><small style="color:#64748b;">Setor: ${escHtml(it.setor || "-")} &bull; Local: ${escHtml(it.local || "-")} &bull; Val: ${escHtml(it.proxCal || "-")}</small></span><div style="display:flex;gap:6px;"><button type="button" data-res="${escHtml(it.code)}" style="padding:5px 10px;border-radius:8px;border:none;background:#16a34a;color:#fff;font-weight:800;font-size:11.5px;cursor:pointer;">Restaurar</button><button type="button" data-del="${escHtml(it.code)}" class="vu-btn-sm" style="color:#dc2626;">Apagar</button></div></div>`).join("")
              : `<div style="padding:24px;text-align:center;color:#64748b;font-size:13px;">Lixeira vazia.</div>`) +
          `</div>` +
        `</div>`;
      ov.querySelector("#vu-tr-x").onclick = () => ov.remove();
      ov.querySelectorAll("[data-res]").forEach((b) => {
        b.onclick = async () => {
          const it = items.find((x) => x.code === b.getAttribute("data-res"));
          if (!it || !window.VoithDB?.isEditor()) { toast("Entre no Modo Editor.", "warn"); return; }
          const rec = Object.assign({ id: Date.now(), status: "AUTO", rev: 1 }, it);
          delete rec.deletedAt; delete rec.expiresAt;
          window.VoithDB.state.instruments.unshift(rec);
          saveTrash(items.filter((x) => x.code !== it.code));
          if (typeof window.renderAllViews === "function") window.renderAllViews();
          await window.VoithCloud.saveDelta({ instUpsert: [rec] }, [{ module: "Lixeira", action: "Restaura\u00e7\u00e3o", target: rec.code, field: "Status", before: "Lixeira", after: "Ativo", details: "Restaurado da Lixeira 30d" }]);
          toast(`\u2713 ${rec.code} restaurado!`, "success"); draw();
        };
      });
      ov.querySelectorAll("[data-del]").forEach((b) => { b.onclick = () => { saveTrash(items.filter((x) => x.code !== b.getAttribute("data-del"))); draw(); }; });
    };
    document.body.appendChild(ov);
    ov.onclick = (e) => { if (e.target === ov) ov.remove(); };
    draw();
  };

  const openSanitationModal = () => {
    FleetStore.sync(true);
    const old = document.getElementById("vu-san-modal"); if (old) old.remove();
    const dups = Array.from(FleetStore.dupGroups.entries()).filter(([, a]) => a.length > 1).map(([code, a]) => ({ id: a[0].id, code, desc: a[0].desc, info: `${a.length}x no cadastro`, tag: "Duplicado" }));
    const badDate = FleetStore.list.filter((x) => !x.dateInfo.valid).map((d) => ({ id: d.id, code: d.code, desc: d.desc, info: `Data: ${d.validade || "Vazia"}`, tag: "Data Inv\u00e1lida" }));
    const noLocal = FleetStore.list.filter((x) => !x.local || x.local === "-" || norm(x.local) === "sem local").map((d) => ({ id: d.id, code: d.code, desc: d.desc, info: "Sem local f\u00edsico", tag: "Sem Local" }));
    const noRange = FleetStore.list.filter((x) => !x.hasFaixa).map((d) => ({ id: d.id, code: d.code, desc: d.desc, info: "Sem faixa", tag: "Sem Faixa" }));
    const all = [...dups, ...badDate, ...noLocal.slice(0, 50), ...noRange.slice(0, 50)];
    const ov = document.createElement("div"); ov.id = "vu-san-modal";
    ov.style.cssText = "position:fixed;inset:0;z-index:2147482920;background:rgba(15,23,42,.68);display:flex;align-items:center;justify-content:center;padding:12px;font-family:Inter,sans-serif;";
    ov.innerHTML =
      `<div class="vu-modal-card" style="width:min(860px,96vw);max-height:88vh;background:#fff;border-radius:16px;overflow:hidden;box-shadow:0 26px 70px rgba(0,0,0,.48);display:flex;flex-direction:column;">` +
        `<div style="background:linear-gradient(90deg,#1e1b4b,#4338ca);color:#fff;padding:14px 20px;display:flex;justify-content:space-between;align-items:center;"><div><strong style="font-size:15.5px;">Painel de Saneamento (${FleetStore.list.length} instrumentos)</strong><div style="font-size:11.5px;color:#c7d2fe;">Duplicados: ${dups.length} &bull; Datas Inv\u00e1lidas: ${badDate.length} &bull; Sem Local: ${noLocal.length} &bull; Sem Faixa: ${noRange.length}</div></div><button type="button" id="vu-san-x" style="border:none;background:transparent;color:#fff;font-size:20px;cursor:pointer;">&times;</button></div>` +
        `<div style="padding:14px 18px;overflow-y:auto;display:grid;gap:7px;flex:1;">${all.length ? all.map((it) => `<div class="vu-modal-box" style="padding:8px 12px;border-radius:10px;border:1px solid #cbd5e1;display:flex;justify-content:space-between;align-items:center;gap:10px;font-size:12px;"><span><strong style="color:#004899;">${escHtml(it.code)}</strong> \u2014 ${escHtml(it.desc)} <small style="color:#64748b;">(${escHtml(it.info)})</small></span><div style="display:flex;gap:6px;align-items:center;"><span style="padding:2px 8px;border-radius:999px;background:#eef2ff;color:#3730a3;font-weight:800;font-size:10.5px;">${it.tag}</span><button type="button" data-so="${it.id}" class="vu-btn-sm" style="padding:3px 8px;font-size:11px;">Abrir</button></div></div>`).join("") : `<div style="padding:24px;text-align:center;color:#15803d;font-weight:700;">Cadastro 100% saneado!</div>`}</div>` +
      `</div>`;
    document.body.appendChild(ov);
    ov.querySelector("#vu-san-x").onclick = () => ov.remove();
    ov.onclick = (e) => { if (e.target === ov) ov.remove(); };
    ov.querySelectorAll("[data-so]").forEach((b) => { b.onclick = () => { ov.remove(); if (typeof window.openInspectorModal === "function") window.openInspectorModal(Number(b.getAttribute("data-so"))); }; });
  };

  const openBatchEditModal = () => {
    const db = window.VoithDB?.state;
    if (!db?.selectedIds?.size) { toast("Selecione ao menos um item na tabela.", "warn"); return; }
    const ids = Array.from(db.selectedIds);
    const old = document.getElementById("vu-bedit-modal"); if (old) old.remove();
    const ov = document.createElement("div"); ov.id = "vu-bedit-modal";
    ov.style.cssText = "position:fixed;inset:0;z-index:2147482920;background:rgba(15,23,42,.66);display:flex;align-items:center;justify-content:center;padding:14px;font-family:Inter,sans-serif;";
    ov.innerHTML =
      `<div class="vu-modal-card" style="width:min(460px,95vw);background:#fff;border-radius:16px;overflow:hidden;box-shadow:0 24px 60px rgba(0,0,0,.45);">` +
        `<div style="background:linear-gradient(90deg,#002466,#0284c7);color:#fff;padding:14px 18px;display:flex;justify-content:space-between;align-items:center;"><strong style="font-size:15px;">Edi\u00e7\u00e3o em Massa (${ids.length} itens)</strong><button type="button" id="vu-be-x" style="border:none;background:transparent;color:#fff;font-size:20px;cursor:pointer;">&times;</button></div>` +
        `<div style="padding:16px 18px;display:grid;gap:11px;font-size:12.5px;"><label style="display:grid;gap:4px;font-weight:700;">Campo:<select id="vu-be-field" style="padding:8px;border-radius:8px;border:1px solid #cbd5e1;"><option value="proxCal">Pr\u00f3xima Calibra\u00e7\u00e3o (DD/MM/AAAA)</option><option value="local">Local F\u00edsico / Arm\u00e1rio</option><option value="setor">Setor Oficial</option><option value="resp">Respons\u00e1vel / T\u00e9cnico</option></select></label><label style="display:grid;gap:4px;font-weight:700;">Novo valor:<input id="vu-be-val" type="text" placeholder="Ex: 30/11/2027 ou Armario T1" style="padding:8px;border-radius:8px;border:1px solid #cbd5e1;"></label></div>` +
        `<div class="vu-modal-sub" style="padding:12px 18px;border-top:1px solid #e2e8f0;display:flex;justify-content:flex-end;gap:8px;"><button type="button" id="vu-be-c" class="vu-btn-sm">Cancelar</button><button type="button" id="vu-be-go" style="padding:8px 15px;border-radius:8px;border:none;background:#0284c7;color:#fff;font-weight:800;cursor:pointer;">Aplicar em Todos</button></div>` +
      `</div>`;
    document.body.appendChild(ov);
    ov.querySelector("#vu-be-x").onclick = () => ov.remove();
    ov.querySelector("#vu-be-c").onclick = () => ov.remove();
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
        it._baseRev = it.rev || 1; it._baseSnapshot = window.VoithDB.makeItemSnapshot(it);
        it[field] = val; if (field === "proxCal") it.status = "AUTO";
        upserts.push(it);
      });
      if (typeof window.clearBatchSelection === "function") window.clearBatchSelection();
      if (typeof window.renderAllViews === "function") window.renderAllViews();
      const res = await window.VoithCloud.saveDelta({ instUpsert: upserts }, [{ module: "Invent\u00e1rio", action: "Edi\u00e7\u00e3o em Massa", target: `${upserts.length} itens`, field, before: "-", after: val, details: `${field} = ${val}` }]);
      if (res?.ok) toast(`\u2713 ${upserts.length} instrumento(s) atualizado(s)!`, "success");
    };
  };

  const blobToBase64 = (blob) => new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onloadend = () => { const s = String(r.result || ""); resolve(s.slice(s.indexOf(",") + 1)); };
    r.onerror = () => reject(new Error("Falha ao ler imagem."));
    r.readAsDataURL(blob);
  });

  const openImporterModal = (initialTab = "inventory") => {
    FleetStore.sync(true);
    const old = document.getElementById("vu-imp-modal"); if (old) old.remove();
    const ac = new AbortController();
    let activeTab = initialTab;
    let parsedRows = [];

    const parseText = (rawText) => {
      const lines = String(rawText || "").split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
      const out = [], seen = new Set();
      lines.forEach((line) => {
        const cols = line.includes("\t") ? line.split("\t").map((c) => c.trim()) : line.split(";").map((c) => c.trim());
        while (cols.length && !cols[0]) cols.shift();
        if (cols.length < 2 || /^(instrumento|codigo|cod|patrimonio|tag|total)$/i.test(norm(cols[0]))) return;
        const code = String(cols[0] || "").toUpperCase().replace(/[^A-Z0-9-]/g, "");
        if (!code || code.length < 3 || seen.has(code)) return;
        seen.add(code);
        const vi = parseDateInfo(cols[2] || "");
        out.push({ code, desc: cols[1] || "", validade: vi.valid ? vi.str : (cols[2] || ""), cc: cols[3] || "", setor: cols[4] || "", resp: cols[5] || "", min: cols[6] || "", max: cols[7] || "" });
      });
      return out;
    };

    const ov = document.createElement("div"); ov.id = "vu-imp-modal";
    ov.style.cssText = "position:fixed;inset:0;z-index:2147482900;background:rgba(6,15,32,.72);backdrop-filter:blur(5px);display:flex;align-items:center;justify-content:center;padding:12px;font-family:Inter,sans-serif;";
    ov.innerHTML =
      `<div class="vu-modal-card" style="width:min(1000px,97vw);max-height:92vh;background:#fff;border-radius:18px;overflow:hidden;box-shadow:0 28px 70px rgba(0,0,0,.48);display:flex;flex-direction:column;">` +
        `<div style="background:linear-gradient(100deg,#001833,#004899);color:#fff;padding:15px 20px;display:flex;justify-content:space-between;align-items:center;border-bottom:2px solid #009fe3;">` +
          `<div><strong style="font-size:15.5px;">Ler Imagem (Voith IA) &amp; Atualizador Excel Diff</strong><div style="font-size:11.5px;color:#bfdbfe;">Envie print/foto (Ctrl+V) ou cole do Excel para cadastrar novos, atualizar existentes ou lan\u00e7ar Perdidos.</div></div>` +
          `<button type="button" id="vu-imp-x" style="border:none;background:transparent;color:#fff;font-size:20px;cursor:pointer;">&times;</button>` +
        `</div>` +
        `<div class="vu-modal-sub" style="display:flex;gap:8px;padding:10px 20px;background:#f4f7fb;border-bottom:1px solid #dce4f0;flex-wrap:wrap;">` +
          `<button type="button" data-it="inventory" class="vu-pill ${activeTab === "inventory" ? "active" : ""}">1. Cadastrar Novos</button>` +
          `<button type="button" data-it="diff" class="vu-pill ${activeTab === "diff" ? "active" : ""}">2. Atualizar Existentes (Diff)</button>` +
          `<button type="button" data-it="lost" class="vu-pill ${activeTab === "lost" ? "active" : ""}">3. Perdidos / Desativados</button>` +
        `</div>` +
        `<div style="padding:15px 20px;overflow-y:auto;display:grid;gap:12px;flex:1;">` +
          `<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:12px;">` +
            `<label class="vu-modal-box" style="border:2px dashed #0284c7;border-radius:13px;padding:16px;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:5px;text-align:center;cursor:pointer;background:rgba(2,132,199,.05);"><input id="vu-imp-file" type="file" accept="image/*" style="display:none;"><div style="color:#0284c7;">${ICONS.cam}</div><strong style="font-size:13px;color:#004899;">Enviar Print ou Foto (Voith IA)</strong><span style="font-size:11.5px;color:var(--voith-muted);">Clique para escolher ou pressione <strong>Ctrl + V</strong> com a imagem copiada</span></label>` +
            `<div class="vu-modal-box" style="border:1px solid var(--voith-border-strong);border-radius:13px;padding:11px;display:grid;gap:6px;"><div style="display:flex;justify-content:space-between;align-items:center;"><strong style="font-size:12px;">Colar linhas do Excel:</strong><button type="button" id="vu-imp-parse" class="vu-btn-sm">Analisar</button></div><textarea id="vu-imp-raw" rows="3" placeholder="Ctrl+C no Excel -> Ctrl+V aqui..." style="width:100%;padding:7px;border-radius:8px;border:1px solid var(--voith-border-strong);font-size:12px;font-family:monospace;box-sizing:border-box;"></textarea></div>` +
          `</div>` +
          `<div id="vu-imp-st" style="font-size:12.5px;font-weight:700;color:#0284c7;"></div>` +
          `<div id="vu-imp-wrap" style="display:none;overflow-x:auto;border:1px solid var(--voith-border);border-radius:11px;"><table style="width:100%;border-collapse:collapse;font-size:12px;min-width:740px;"><thead id="vu-imp-th"></thead><tbody id="vu-imp-tb"></tbody></table></div>` +
        `</div>` +
        `<div class="vu-modal-sub" style="padding:12px 20px;border-top:1px solid #e2e8f0;display:flex;justify-content:flex-end;gap:10px;"><button type="button" id="vu-imp-c" class="vu-btn-sm">Cancelar</button><button type="button" id="vu-imp-run" disabled style="padding:8px 16px;border-radius:9px;border:none;background:#16a34a;color:#fff;font-weight:800;font-size:12.5px;cursor:pointer;opacity:.55;">Executar (0)</button></div>` +
      `</div>`;

    document.body.appendChild(ov);
    pushVuModalHistory("vu-imp-modal", ov); const close = (opts = {}) => { if (!ov.isConnected) return; ac.abort(); ov.remove(); popVuModalHistory("vu-imp-modal", opts); }; ov._vuClose = close;
    ov.querySelector("#vu-imp-x").onclick = close;
    ov.querySelector("#vu-imp-c").onclick = close;
    ov.onclick = (e) => { if (e.target === ov) close(); };

    const rawInp = ov.querySelector("#vu-imp-raw");
    const stEl = ov.querySelector("#vu-imp-st");
    const wrapEl = ov.querySelector("#vu-imp-wrap");
    const thEl = ov.querySelector("#vu-imp-th");
    const tbEl = ov.querySelector("#vu-imp-tb");
    const runBtn = ov.querySelector("#vu-imp-run");

    const renderPreview = () => {
      wrapEl.style.display = parsedRows.length ? "block" : "none";
      if (!parsedRows.length) { runBtn.disabled = true; runBtn.style.opacity = ".55"; return; }
      if (activeTab === "diff") {
        const evals = parsedRows.map((r) => {
          const ex = FleetStore.map.get(r.code);
          if (!ex) return { r, status: "new", changes: [] };
          const changes = [];
          const cmp = (f, lbl, o, n) => { if (n && norm(n) !== norm(o)) changes.push({ f, lbl, o: o || "Vazio", n }); };
          cmp("proxCal", "Validade", ex.validade, r.validade);
          cmp("resp", "Resp.", ex.resp, r.resp);
          cmp("setor", "Setor", ex.setor, r.setor);
          cmp("cc", "CC", ex.cc, r.cc);
          cmp("desc", "Desc.", ex.desc, r.desc);
          return { r, ex, status: changes.length ? "changed" : "equal", changes };
        });
        const act = evals.filter((x) => x.status === "changed").length;
        stEl.textContent = `Modo Diff: ${act} instrumento(s) com altera\u00e7\u00f5es detectadas.`;
        thEl.innerHTML = `<tr style="background:rgba(2,132,199,.1);text-align:left;"><th style="padding:8px;width:30px;"></th><th style="padding:8px;">C\u00f3digo</th><th style="padding:8px;">Altera\u00e7\u00f5es (Antes &rarr; Depois)</th></tr>`;
        tbEl.innerHTML = evals.map((x) =>
          `<tr style="border-top:1px solid var(--voith-border);"><td style="padding:7px 8px;"><input type="checkbox" class="vu-ichk" ${x.status === "changed" ? "checked" : "disabled"}></td><td style="padding:7px 8px;font-weight:800;color:#004899;">${escHtml(x.r.code)}</td><td style="padding:7px 8px;">${x.status === "changed" ? x.changes.map((c) => `<span style="display:inline-block;margin:2px 4px 2px 0;padding:2px 7px;border-radius:6px;background:#dbeafe;color:#1e3a8a;font-size:11.5px;"><strong>${c.lbl}:</strong> ${escHtml(c.o)} &rarr; <strong>${escHtml(c.n)}</strong></span>`).join("") : (x.status === "new" ? "N\u00e3o cadastrado (use aba Cadastrar Novos)" : "Sem altera\u00e7\u00f5es")}</td></tr>`
        ).join("");
        runBtn.textContent = `Aplicar Atualiza\u00e7\u00f5es (${act})`;
        runBtn.disabled = act === 0; runBtn.style.opacity = act ? "1" : ".55";
        runBtn.onclick = async () => {
          if (!window.VoithDB?.isEditor()) { toast("Entre no Modo Editor.", "warn"); return; }
          const chks = tbEl.querySelectorAll(".vu-ichk");
          const chosen = evals.filter((x, i) => chks[i]?.checked && x.status === "changed");
          close();
          window.VoithDB.pushUndo("Diff Excel");
          const upserts = [];
          chosen.forEach((x) => {
            const it = x.ex.raw; it._baseRev = it.rev || 1; it._baseSnapshot = window.VoithDB.makeItemSnapshot(it);
            x.changes.forEach((c) => { it[c.f] = c.n; }); upserts.push(it);
          });
          if (typeof window.renderAllViews === "function") window.renderAllViews();
          const res = await window.VoithCloud.saveDelta({ instUpsert: upserts }, [{ module: "Invent\u00e1rio", action: "Diff Excel", target: `${upserts.length} itens`, field: "Lote", before: "-", after: "Atualizado", details: "Atualizado em lote" }]);
          if (res?.ok) toast(`\u2713 ${upserts.length} instrumento(s) atualizado(s)!`, "success");
        };
      } else {
        const lostList = Array.isArray(window.VoithDB?.state?.lost) ? window.VoithDB.state.lost : [];
        const lostMap = new Map(lostList.map((x) => [String(x.code || "").trim().toUpperCase(), x]));
        let ready = 0;
        thEl.innerHTML = `<tr style="background:var(--voith-surface-2);text-align:left;"><th style="padding:8px;width:30px;"></th><th style="padding:8px;">C\u00f3digo</th><th style="padding:8px;">Descri\u00e7\u00e3o</th><th style="padding:8px;">Validade</th><th style="padding:8px;">Setor</th><th style="padding:8px;">Respons\u00e1vel</th><th style="padding:8px;">Faixa</th></tr>`;
        tbEl.innerHTML = parsedRows.map((r) => {
          const dupInv = activeTab === "inventory" && FleetStore.map.has(r.code);
          const updLost = activeTab === "lost" && lostMap.has(r.code);
          const faixaTxt = parseRange(r.min, r.max, "").display;
          if (!dupInv) ready++;
          return `<tr style="border-top:1px solid var(--voith-border);background:${dupInv ? "rgba(220,38,38,.08)" : (updLost ? "rgba(2,132,199,.07)" : "transparent")};">` +
            `<td style="padding:7px 8px;"><input type="checkbox" class="vu-ichk" ${dupInv ? "disabled" : "checked"}></td>` +
            `<td style="padding:7px 8px;font-weight:800;">${escHtml(r.code)}${dupInv ? '<div style="font-size:10px;color:#dc2626;">J\u00e1 cadastrado</div>' : (updLost ? '<div style="font-size:10px;color:#0284c7;">Atualizar em Perdidos</div>' : "")}</td>` +
            `<td style="padding:7px 8px;">${escHtml(r.desc)}</td>` +
            `<td style="padding:7px 8px;white-space:nowrap;">${escHtml(r.validade)}</td>` +
            `<td style="padding:7px 8px;">${escHtml(r.setor)}</td>` +
            `<td style="padding:7px 8px;">${escHtml(r.resp || "-")}</td>` +
            `<td style="padding:7px 8px;font-family:monospace;white-space:nowrap;">${escHtml(faixaTxt || "-")}</td>` +
          `</tr>`;
        }).join("");
        stEl.textContent = `${ready} item(ns) pronto(s) para gravar.`;
        runBtn.textContent = `Gravar (${ready})`;
        runBtn.disabled = ready === 0; runBtn.style.opacity = ready ? "1" : ".55";
        runBtn.onclick = async () => {
          if (!window.VoithDB?.isEditor()) { toast("Entre no Modo Editor.", "warn"); return; }
          const chks = tbEl.querySelectorAll(".vu-ichk");
          const chosen = parsedRows.filter((_, i) => chks[i]?.checked);
          close();
          window.VoithDB.pushUndo("Importa\u00e7\u00e3o Lote");
          const nowId = Date.now();
          if (activeTab === "lost") {
            let meta = {};
            try { meta = JSON.parse(localStorage.getItem(LOST_META_KEY) || "{}"); } catch (_) { meta = {}; }
            const lostUp = [];
            chosen.forEach((r, i) => {
              const faixaDisp = parseRange(r.min, r.max, "").display;
              const respClean = String(r.resp || "").trim();
              if (respClean || faixaDisp) meta[r.code] = { resp: respClean, faixa: faixaDisp, min: r.min || "", max: r.max || "" };
              const obsParts = []; if (r.obs && !/^Resp\.?:/i.test(String(r.obs).trim())) obsParts.push(String(r.obs).trim());
              if (respClean) obsParts.push(`Resp.: ${respClean}`);
              if (faixaDisp) obsParts.push(`Faixa: ${faixaDisp}`);
              const obsTxt = obsParts.length ? obsParts.join(" | ") : "Importado";
              const existing = lostMap.get(r.code);
              if (existing) {
                existing.desc = r.desc || existing.desc;
                existing.cc = r.cc || existing.cc;
                existing.setor = r.setor || existing.setor;
                existing.lastCal = r.validade || existing.lastCal;
                existing.resp = respClean || existing.resp || "";
                existing.min = r.min || existing.min || "";
                existing.max = r.max || existing.max || "";
                existing.faixa = faixaDisp || existing.faixa || "";
                existing.obs = obsTxt;
                lostUp.push(existing);
              } else {
                const rec = {
                  id: nowId + i, code: r.code, desc: r.desc || "Instrumento",
                  cc: r.cc, setor: r.setor, lastCal: r.validade,
                  resp: respClean, min: r.min || "", max: r.max || "", faixa: faixaDisp,
                  obs: obsTxt, rev: 1
                };
                window.VoithDB.state.lost.unshift(rec);
                lostUp.push(rec);
              }
            });
            try { localStorage.setItem(LOST_META_KEY, JSON.stringify(meta)); syncExtraMetaWithCloud(true); } catch (_) {}
            if (typeof window.renderAllViews === "function") window.renderAllViews();
            await window.VoithCloud.saveDelta({ lostUpsert: lostUp }, []);
            toast(`\u2713 ${lostUp.length} item(ns) salvo(s) em Perdidos com Respons\u00e1vel e Faixa!`, "success");
          } else {
            const instUp = chosen.map((r, i) => ({ id: nowId + i, code: r.code, desc: r.desc || "Instrumento", cc: r.cc, setor: r.setor || "Voith Turbo (Industrial)", local: "", resp: r.resp, min: r.min, max: r.max, proxCal: r.validade, status: "AUTO", obs: "", custodyHolder: "", custodyReturnTo: "", custodyDate: "", custodyReason: "", cycleMonths: 12, rev: 1 }));
            instUp.forEach((x) => window.VoithDB.state.instruments.unshift(x));
            if (typeof window.renderAllViews === "function") window.renderAllViews();
            await window.VoithCloud.saveDelta({ instUpsert: instUp }, []);
            toast(`\u2713 ${instUp.length} instrumento(s) cadastrado(s)!`, "success");
          }
        };
      }
    };

    const handleImg = async (blob) => {
      stEl.style.color = "#0284c7";
      stEl.textContent = "Lendo imagem com Voith IA na nuvem...";
      try {
        const b64 = await blobToBase64(blob);
        const prompt = "Extraia TODOS os instrumentos de metrologia desta imagem em linhas separadas por TAB (TSV), sem cabe\u00e7alho e sem markdown, exatamente nesta ordem de 8 colunas:\nCODIGO\tDESCRICAO\tVALIDADE_DD_MM_AAAA\tCENTRO_CUSTO\tSETOR\tRESPONSAVEL\tFAIXA_MIN\tFAIXA_MAX\nSe alguma coluna n\u00e3o existir, deixe vazia.";
        const tsv = await callGeminiApi([{ text: prompt }, { inlineData: { mimeType: blob.type || "image/jpeg", data: b64 } }], { temperature: 0.1 });
        rawInp.value = tsv.replace(/^```[a-z]*\s*/i, "").replace(/```\s*$/i, "").trim();
        parsedRows = parseText(rawInp.value);
        stEl.style.color = "#15803d";
        renderPreview();
      } catch (err) {
        stEl.style.color = "#dc2626";
        stEl.textContent = "Erro na leitura: " + (err?.message || err);
      }
    };

    ov.querySelector("#vu-imp-file").onchange = (e) => { if (e.target.files?.[0]) handleImg(e.target.files[0]); };
    ov.querySelector("#vu-imp-parse").onclick = () => { parsedRows = parseText(rawInp.value); renderPreview(); };
    ov.querySelectorAll("[data-it]").forEach((b) => {
      b.onclick = () => { activeTab = b.getAttribute("data-it"); ov.querySelectorAll("[data-it]").forEach((x) => x.classList.toggle("active", x === b)); renderPreview(); };
    });
    document.addEventListener("paste", (ev) => {
      const items = ev.clipboardData?.items;
      if (items) {
        for (let i = 0; i < items.length; i++) {
          if (items[i].type?.startsWith("image/")) { ev.preventDefault(); handleImg(items[i].getAsFile()); return; }
        }
      }
      const txt = String(ev.clipboardData?.getData("text/plain") || "").trim();
      if (txt && document.activeElement !== rawInp) {
        ev.preventDefault(); rawInp.value = txt; parsedRows = parseText(txt); renderPreview();
      }
    }, { signal: ac.signal });
  };

  /* ==================== 11. BUSCA POR MEDIDA + BARRA SUPERIOR + TELAS ==================== */
  let ddBox = null, ddAnchor = null;
  const closeDd = () => { if (ddBox) ddBox.style.display = "none"; ddAnchor = null; };
  const handleSmartRangeSearch = (inp) => {
    FleetStore.sync();
    const raw = String(inp.value || "").trim();
    if (raw.length < 3 || /^[a-z]{0,4}\d{3,}$/i.test(raw.replace(/\s+/g, ""))) { if (ddAnchor === inp) closeDd(); return; }
    const q = norm(raw).replace(/\b\d{1,2}\/\d{1,2}\/\d{2,4}\b/g, " ");
    const rm = q.match(/(?:^|[\s(])(-?\d+(?:[.,]\d+)?)\s*(?:a|ate|~|-|\u2013|\be\b)\s*(-?\d+(?:[.,]\d+)?)/i);
    const sm = !rm ? q.match(/(?:^|[\s(])(-?\d+(?:[.,]\d+)?)(?=$|[\s),.;a-z])/) : null;
    if (!rm && !sm) { if (ddAnchor === inp) closeDd(); return; }
    const isR = Boolean(rm);
    const rMin = isR ? Math.min(toNum(rm[1]), toNum(rm[2])) : null;
    const rMax = isR ? Math.max(toNum(rm[1]), toNum(rm[2])) : null;
    const rVal = !isR ? toNum(sm[1]) : null;
    const kws = q.replace(rm ? rm[0] : sm[0], " ").replace(/\b(mm|cm|pol|nm|kgf|bar|psi|meca|medir|mede|de|da|do|que|com|ate|entre|faixa)\b/g, " ")
      .split(/\s+/).filter((w) => w.length >= 3 && !/^\d+$/.test(w)).map((w) => (w.length > 5 && w.endsWith("s") ? w.slice(0, -1) : w));
    if (!isR && !kws.length && !/\b(mm|cm|pol|nm|kgf|bar|psi|meca|medir)\b/.test(q)) return;

    const hits = FleetStore.list.filter((it) => {
      if (it.min === null || it.max === null) return false;
      if (kws.length && !kws.every((k) => fuzzyWordMatch(k, it._words))) return false;
      return isR ? (it.min <= rMin && it.max >= rMax) : (it.min <= rVal && it.max >= rVal);
    }).slice(0, 20);

    if (!ddBox || !ddBox.isConnected) {
      ddBox = document.createElement("div"); ddBox.id = "vu-dd-box";
      ddBox.style.cssText = "position:fixed;display:none;z-index:2147482700;background:#fff;border:1px solid #0284c7;border-radius:11px;box-shadow:0 18px 42px rgba(15,23,42,.26);max-height:240px;overflow-y:auto;font-family:Inter,sans-serif;color:#0f172a;";
      document.body.appendChild(ddBox);
    }
    ddAnchor = inp;
    const r = inp.getBoundingClientRect();
    ddBox.style.left = Math.max(8, r.left) + "px";
    ddBox.style.top = (r.bottom + 4) + "px";
    ddBox.style.width = Math.min(window.innerWidth - 16, Math.max(280, r.width)) + "px";
    ddBox.innerHTML =
      `<div style="padding:7px 11px;background:rgba(2,132,199,.1);font-size:11.5px;font-weight:800;">Busca por Medida (${hits.length})</div>` +
      (hits.length ? hits.map((it) => `<button type="button" data-sc="${escHtml(it.code)}" style="display:flex;justify-content:space-between;width:100%;padding:8px 11px;border:none;border-bottom:1px solid #f1f5f9;background:#fff;text-align:left;cursor:pointer;font-size:12px;"><span><strong style="color:#004899;">${escHtml(it.code)}</strong> \u2014 ${escHtml(it.desc)}</span><span style="padding:2px 7px;border-radius:999px;background:#dcfce7;color:#166534;font-size:10.5px;font-weight:800;">${escHtml(it.faixa)}</span></button>`).join("") : `<div style="padding:10px;font-size:12px;color:#64748b;">Nenhum instrumento compat\u00edvel.</div>`);
    ddBox.style.display = "block";
    ddBox.querySelectorAll("[data-sc]").forEach((b) => { b.onmousedown = (e) => { e.preventDefault(); setControlValue(inp, b.getAttribute("data-sc")); closeDd(); }; });
  };

  let activeFam = null, activeSub = null;
  const FAMILIES = [
    { id: "dim", label: "Dimensional", subs: ["Paqu\u00edmetro", "Micr\u00f4metro", "Rel\u00f3gio", "S\u00fabito", "Imicro", "Folga", "Chaveta", "Rosca", "Tamp\u00e3o", "Anel", "Trena", "R\u00e9gua", "Esquadro", "N\u00edvel"] },
    { id: "tor", label: "Torque & For\u00e7a", subs: ["Torqu\u00edmetro", "Dinam\u00f4metro", "Multiplicador", "Balan\u00e7a"] },
    { id: "pt",  label: "Press\u00e3o & Temp.", subs: ["Man\u00f4metro", "Vacu\u00f4metro", "Term\u00f4metro", "Termohigr\u00f4metro"] },
    { id: "el",  label: "El\u00e9trica", subs: ["Mult\u00edmetro", "Alicate", "Meg\u00f4hmetro", "Tac\u00f4metro"] }
  ];

  let deferredPwaPrompt = null;
  window.addEventListener("beforeinstallprompt", (ev) => {
    ev.preventDefault();
    deferredPwaPrompt = ev;
  });

  const ICON_DL = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" x2="12" y1="15" y2="3"/></svg>`;

  const openAppDownloadModal = async () => {
    const old = document.getElementById("vu-app-dl-modal");
    if (old) old.remove();

    const DIRECT_APK_URL = "";
    const DIRECT_EXE_URL = "";
    const REPO = "carvpab/metrologia-voith";
    const PAGES_BASE = "https://carvpab.github.io/metrologia-voith/";
    const RELEASES_PAGE = `https://github.com/${REPO}/releases`;
    const fmtMB = (bytes) => (Number(bytes) > 0 ? `${(Number(bytes) / 1048576).toFixed(1)} MB` : "");
    const fmtDate = (iso) => {
      if (!iso) return "";
      const d = new Date(iso);
      return isNaN(d.getTime()) ? "" : d.toLocaleDateString("pt-BR");
    };

    const ov = document.createElement("div");
    ov.id = "vu-app-dl-modal";
    ov.style.cssText = "position:fixed;inset:0;z-index:2147482935;background:rgba(6,15,32,.74);backdrop-filter:blur(6px);display:flex;align-items:center;justify-content:center;padding:12px;font-family:Inter,system-ui,sans-serif;";
    ov.innerHTML =
      `<div class="vu-modal-card" style="width:min(680px,96vw);max-height:90vh;background:#ffffff;color:#0f172a;border-radius:18px;overflow:hidden;box-shadow:0 28px 75px rgba(2,10,28,.55);display:flex;flex-direction:column;">` +
        `<div style="background:linear-gradient(110deg,#001833 0%,#003575 58%,#0068b8 100%);color:#fff;padding:15px 20px;display:flex;justify-content:space-between;align-items:center;gap:12px;border-bottom:2px solid #009fe3;">` +
          `<div>` +
            `<div style="font-size:15.5px;font-weight:800;">Baixar Aplicativo Voith Metrologia</div>` +
            `<div style="font-size:11.5px;color:#cbd5e1;margin-top:2px;">Download direto dos instaladores Android (.APK) e Windows (.EXE).</div>` +
          `</div>` +
          `<button type="button" id="vu-dl-x" style="width:32px;height:32px;border-radius:9px;border:1px solid rgba(255,255,255,.28);background:rgba(255,255,255,.12);color:#fff;font-size:19px;line-height:1;cursor:pointer;">&times;</button>` +
        `</div>` +
        `<div id="vu-dl-body" style="padding:18px 20px;overflow-y:auto;display:grid;gap:12px;">` +
          `<div style="display:flex;align-items:center;gap:9px;color:#0284c7;font-size:12.5px;font-weight:700;"><span style="width:14px;height:14px;border-radius:50%;border:2px solid rgba(2,132,199,.25);border-top-color:#0284c7;display:inline-block;animation:vuSpin .7s linear infinite;"></span><span>Localizando links diretos de download...</span></div>` +
        `</div>` +
        `<div class="vu-modal-sub" style="padding:11px 20px;background:#f4f7fb;border-top:1px solid #dce4f0;display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;font-size:11.5px;">` +
          `<span style="color:var(--voith-muted);">Download direto sem passar por p\u00e1ginas intermedi\u00e1rias.</span>` +
          `<div style="display:flex;gap:8px;">` +
            (deferredPwaPrompt ? `<button type="button" id="vu-dl-pwa" class="vu-btn-sm">Instalar Web App (PWA)</button>` : "") +
            `<button type="button" id="vu-dl-close" class="vu-btn-sm">Fechar</button>` +
          `</div>` +
        `</div>` +
      `</div>`;

    document.body.appendChild(ov);
    pushVuModalHistory("vu-app-dl-modal", ov); const close = (opts = {}) => { if (!ov.isConnected) return; ov.remove(); popVuModalHistory("vu-app-dl-modal", opts); }; ov._vuClose = close;
    ov.querySelector("#vu-dl-x").onclick = close;
    ov.querySelector("#vu-dl-close").onclick = close;
    ov.onclick = (e) => { if (e.target === ov) close(); };
    const pwaBtn = ov.querySelector("#vu-dl-pwa");
    if (pwaBtn && deferredPwaPrompt) {
      pwaBtn.onclick = async () => {
        try { deferredPwaPrompt.prompt(); await deferredPwaPrompt.userChoice; deferredPwaPrompt = null; pwaBtn.remove(); } catch (_) {}
      };
    }

    let apk = DIRECT_APK_URL ? { name: "Voith-Metrologia.apk", url: DIRECT_APK_URL, tag: "Download direto", size: 0, date: "" } : null;
    let exe = DIRECT_EXE_URL ? { name: "Voith-Metrologia.exe", url: DIRECT_EXE_URL, tag: "Download direto", size: 0, date: "" } : null;

    // 0. Le links diretos configurados no version.json (central de atualizacoes)
    if (!apk || !exe) {
      try {
        const mf = await fetchUpdateManifest();
        if (mf) {
          if (!apk && mf.apkUrl) apk = { name: decodeURIComponent(mf.apkUrl.split("/").pop().split("?")[0] || "Voith-Metrologia.apk"), url: mf.apkUrl, tag: mf.nativeVersion ? "v" + mf.nativeVersion : "Oficial", size: 0, date: mf.releasedAt || "" };
          if (!exe && mf.exeUrl) exe = { name: decodeURIComponent(mf.exeUrl.split("/").pop().split("?")[0] || "Voith-Metrologia.exe"), url: mf.exeUrl, tag: mf.nativeVersion ? "v" + mf.nativeVersion : "Oficial", size: 0, date: mf.releasedAt || "" };
        }
      } catch (_) {}
    }
    // 1. Varre recursivamente VoithDB.state e VOITH_CONFIG em busca de links diretos .apk / .exe (OTA)
    if (!apk || !exe) {
      const seen = new WeakSet();
      const scanObj = (obj, depth = 0) => {
        if (!obj || typeof obj !== "object" || depth > 4 || seen.has(obj)) return;
        seen.add(obj);
        const vals = Array.isArray(obj) ? obj : Object.values(obj);
        for (let i = 0; i < vals.length; i++) {
          const v = vals[i];
          if (typeof v === "string" && /^https?:\/\//i.test(v)) {
            if (!apk && /\.apk(\?|$)/i.test(v)) apk = { name: decodeURIComponent(v.split("/").pop().split("?")[0] || "Voith-Metrologia.apk"), url: v, tag: "OTA Voith", size: 0, date: "" };
            if (!exe && /\.(exe|msi)(\?|$)/i.test(v)) exe = { name: decodeURIComponent(v.split("/").pop().split("?")[0] || "Voith-Metrologia.exe"), url: v, tag: "OTA Voith", size: 0, date: "" };
          } else if (v && typeof v === "object") {
            scanObj(v, depth + 1);
          }
          if (apk && exe) return;
        }
      };
      try { scanObj(window.VOITH_CONFIG); scanObj(window.VoithDB?.state); } catch (_) {}
    }

    // 2. Busca arquivos .apk / .exe salvos em qualquer pasta do repositorio (download direto pelo GitHub Pages)
    if (!apk || !exe) {
      try {
        const res = await nativeFetch(`https://api.github.com/repos/${REPO}/git/trees/main?recursive=1`);
        if (res && res.ok) {
          const data = await res.json();
          const tree = Array.isArray(data?.tree) ? data.tree : [];
          if (!apk) {
            const hit = tree.find((t) => t.type === "blob" && /\.apk$/i.test(t.path || ""));
            if (hit) apk = { name: hit.path.split("/").pop(), url: PAGES_BASE + encodeURI(hit.path), tag: "Instalador oficial", size: hit.size || 0, date: "" };
          }
          if (!exe) {
            const hit = tree.find((t) => t.type === "blob" && /\.(exe|msi)$/i.test(t.path || ""));
            if (hit) exe = { name: hit.path.split("/").pop(), url: PAGES_BASE + encodeURI(hit.path), tag: "Instalador oficial", size: hit.size || 0, date: "" };
          }
        }
      } catch (_) {}
    }

    // 3. Busca anexos de Releases no GitHub (browser_download_url ja dispara download direto)
    if (!apk || !exe) {
      try {
        const res = await nativeFetch(`https://api.github.com/repos/${REPO}/releases?per_page=5`);
        if (res && res.ok) {
          const rels = await res.json();
          if (Array.isArray(rels)) {
            for (let i = 0; i < rels.length; i++) {
              const rel = rels[i];
              const assets = Array.isArray(rel?.assets) ? rel.assets : [];
              if (!apk) {
                const hit = assets.find((a) => /\.apk$/i.test(a.name || ""));
                if (hit) apk = { name: hit.name, url: hit.browser_download_url, tag: rel.tag_name || rel.name || "", size: hit.size, date: rel.published_at };
              }
              if (!exe) {
                const hit = assets.find((a) => /\.(exe|msi)$/i.test(a.name || "")) || assets.find((a) => /(win|windows|setup|portable).*\.zip$/i.test(a.name || ""));
                if (hit) exe = { name: hit.name, url: hit.browser_download_url, tag: rel.tag_name || rel.name || "", size: hit.size, date: rel.published_at };
              }
              if (apk && exe) break;
            }
          }
        }
      } catch (_) {}
    }

    const bodyEl = ov.querySelector("#vu-dl-body");
    if (!bodyEl) return;

    const cardHtml = (title, accent, bgTint, item, hint, fallbackExt) => {
      const meta = item
        ? [item.tag, fmtMB(item.size), fmtDate(item.date)].filter(Boolean).join(" \u2022 ")
        : `Nenhum arquivo ${fallbackExt} encontrado no OTA ou reposit\u00f3rio`;
      const actionHtml = item
        ? `<a href="${escHtml(item.url)}" download="${escHtml(item.name)}" style="display:inline-flex;align-items:center;justify-content:center;gap:7px;padding:10px 14px;border-radius:10px;background:${accent};color:#ffffff;font-weight:800;font-size:12.5px;text-decoration:none;word-break:break-all;">${ICON_DL}<span>Baixar ${escHtml(item.name)}</span></a>`
        : `<a href="${RELEASES_PAGE}" target="_blank" rel="noopener noreferrer" style="display:inline-flex;align-items:center;justify-content:center;gap:7px;padding:10px 14px;border-radius:10px;background:#64748b;color:#ffffff;font-weight:800;font-size:12.5px;text-decoration:none;">${ICON_DL}<span>Publicar ${fallbackExt} no GitHub</span></a>`;
      return (
        `<div class="vu-modal-box" style="padding:15px 16px;border-radius:14px;border:1px solid var(--voith-border);background:var(--voith-surface-2);display:grid;gap:10px;">` +
          `<div style="display:flex;justify-content:space-between;align-items:flex-start;gap:8px;flex-wrap:wrap;">` +
            `<div>` +
              `<div style="font-size:14px;font-weight:800;color:var(--voith-text);">${title}</div>` +
              `<div style="font-size:11.5px;color:var(--voith-muted);margin-top:2px;">${escHtml(meta)}</div>` +
            `</div>` +
            `<span style="padding:2px 8px;border-radius:999px;background:${bgTint};color:${accent};font-size:10.5px;font-weight:800;">${item ? "Download Direto" : "Pendente"}</span>` +
          `</div>` +
          `<div style="font-size:11.5px;color:var(--voith-muted);line-height:1.45;">${hint}</div>` +
          actionHtml +
        `</div>`
      );
    };

    bodyEl.innerHTML =
      `<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(270px,1fr));gap:12px;">` +
        cardHtml("Android (.APK)", "#059669", "rgba(16,185,129,.15)", apk, "Ideal para uso no ch\u00e3o de f\u00e1brica (c\u00e2mera, ditado por voz e cautela r\u00e1pida). Se solicitado, permita instala\u00e7\u00e3o de fontes desconhecidas.", ".APK") +
        cardHtml("Windows (.EXE)", "#004899", "rgba(0,72,153,.14)", exe, "Aplicativo desktop dedicado para PCs da Metrologia. Caso o Windows SmartScreen exiba aviso, clique em <strong>Mais informa\u00e7\u00f5es &rarr; Executar assim mesmo</strong>.", ".EXE") +
      `</div>`;
  };
  const renderTopbarButtons = () => {
    const newItemBtn = document.querySelector("header button[onclick*='openInspectorModal(-1)']");
    if (!newItemBtn || !newItemBtn.parentElement) return;

    if (!document.getElementById("vu-ai-top-btn")) {
      const btn = document.createElement("button");
      btn.id = "vu-ai-top-btn"; btn.type = "button"; btn.className = "ck-icon-btn"; btn.title = "Assistente Voith IA (Alt+A)";
      btn.style.cssText = "padding:6px 12px;border-radius:9px;border:1px solid #38bdf8;background:linear-gradient(90deg,#001d4a,#0052a3);color:#ffffff;font-weight:800;font-size:12px;cursor:pointer;display:inline-flex;align-items:center;gap:6px;white-space:nowrap;box-shadow:0 4px 14px rgba(0,72,153,.28);";
      btn.innerHTML = `${ICONS.spark}<span>Voith IA</span>`;
      btn.onclick = () => openAiCopilotModal("general");
      newItemBtn.insertAdjacentElement("beforebegin", btn);
    }

    if (!document.getElementById("vu-top-img-btn")) {
      const ib = document.createElement("button");
      ib.id = "vu-top-img-btn"; ib.type = "button"; ib.className = "editor-only ck-label-btn";
      ib.title = "Ler Imagem (Voith IA) / Importar Excel (Alt+I)";
      ib.style.cssText = "padding:6px 11px;border-radius:9px;border:1px solid #0284c7;background:rgba(2,132,199,.1);color:#0369a1;font-weight:800;font-size:12px;cursor:pointer;display:inline-flex;align-items:center;gap:5px;white-space:nowrap;";
      ib.innerHTML = `${ICONS.cam}<span>Ler Imagem</span>`;
      ib.onclick = () => openImporterModal("inventory");
      newItemBtn.insertAdjacentElement("afterend", ib);
    }
    const isRunningInsideApp = () => {
      try {
        const ua = navigator.userAgent || "";
        const standalone = (window.matchMedia && (window.matchMedia("(display-mode: standalone)").matches || window.matchMedia("(display-mode: fullscreen)").matches)) || window.navigator.standalone === true;
        const androidApp = Boolean(window.Capacitor || window.cordova || (document.referrer && document.referrer.startsWith("android-app://")) || /;\s*wv\)/i.test(ua));
        const desktopApp = Boolean(/Electron/i.test(ua) || window.__TAURI__ || window.pywebview || (window.chrome && window.chrome.webview) || location.protocol === "file:" || location.protocol === "capacitor:");
        return Boolean(standalone || androidApp || desktopApp);
      } catch (_) { return false; }
    };

    if (!isRunningInsideApp() && !document.getElementById("vu-top-app-btn")) {
      const ab = document.createElement("button");
      ab.id = "vu-top-app-btn"; ab.type = "button"; ab.className = "ck-icon-btn";
      ab.title = "Baixar aplicativo Android (.APK) ou Windows (.EXE)";
      ab.style.cssText = "padding:6px 11px;border-radius:9px;border:1px solid #059669;background:rgba(16,185,129,.1);color:#047857;font-weight:800;font-size:12px;cursor:pointer;display:inline-flex;align-items:center;gap:5px;white-space:nowrap;";
      ab.innerHTML = `${ICON_DL}<span>App APK/EXE</span>`;
      ab.onclick = openAppDownloadModal;
      const aiBtn = document.getElementById("vu-ai-top-btn");
      (aiBtn || newItemBtn).insertAdjacentElement("beforebegin", ab);
    }
  };

  const enhanceLostTableUI = () => {
    const lostArr = Array.isArray(window.VoithDB?.state?.lost) ? window.VoithDB.state.lost : [];
    if (!lostArr.length) return;
    let meta = {};
    try { meta = JSON.parse(localStorage.getItem(LOST_META_KEY) || "{}"); } catch (_) { meta = {}; }
    const lostByCode = new Map(lostArr.map((x) => [String(x.code || "").trim().toUpperCase(), x]));

    // Remove colunas extras antigas caso tenham sido criadas antes
    document.querySelectorAll(".vu-lost-col, .vu-lost-td-resp, .vu-lost-td-faixa").forEach((el) => el.remove());

    const tables = Array.from(document.querySelectorAll("#view-lab table, [id*='lost'] table")).filter((t) => isVisible(t) && !t.querySelector("#labHistoryTbody"));
    tables.forEach((table) => {
      const tbody = table.querySelector("tbody");
      if (!tbody) return;
      const rows = Array.from(tbody.querySelectorAll("tr"));
      if (!rows.length) return;

      const looksLikeLost = Boolean(table.closest("[id*='lost'], [data-panel*='lost']")) ||
        rows.some((tr) => {
          const m = String(tr.textContent || "").match(/\b([A-Z]{2,4}[-]?\d{4,7}[A-Z0-9-]*)\b/);
          return m && lostByCode.has(m[1].toUpperCase());
        });
      if (!looksLikeLost) return;

      rows.forEach((tr) => {
        const tds = Array.from(tr.children);
        if (tds.length < 2) return;
        const cm = String(tr.textContent || "").match(/\b([A-Z]{2,4}[-]?\d{4,7}[A-Z0-9-]*)\b/);
        const code = cm ? cm[1].toUpperCase() : "";
        const rec = code ? lostByCode.get(code) : null;
        const mInfo = code ? (meta[code] || {}) : {};
        const obsStr = String(rec?.obs || "");
        const obsResp = (obsStr.match(/Resp\.?:\s*([^|;\n]+)/i) || [])[1] || "";
        const obsFaixa = (obsStr.match(/Faixa:\s*([^|;\n]+)/i) || [])[1] || "";

        const respVal = String(rec?.resp || mInfo.resp || obsResp || "").trim();
        const faixaVal = String(parseRange(rec?.min || mInfo.min, rec?.max || mInfo.max, rec?.faixa || mInfo.faixa || obsFaixa).display || "").trim();

        // Limpa "Resp.: ... | Faixa: ..." da coluna Motivo/Observacao se tiver ficado salvo la
        const lastTd = tds[tds.length - 1];
        if (lastTd && /^Resp\.?:\s*.*\|\s*Faixa:/i.test(String(lastTd.textContent || "").trim())) {
          lastTd.textContent = "-";
          if (rec && /^Resp\.?:\s*.*\|\s*Faixa:/i.test(String(rec.obs || "").trim())) rec.obs = "-";
        }

        // Responsavel embaixo do Codigo (igual ao Inventario)
        if (respVal && !tds[0].querySelector(".vu-lost-sub-resp")) {
          const subR = document.createElement("div");
          subR.className = "vu-lost-sub-resp";
          subR.style.cssText = "font-size:11px;font-weight:500;color:var(--voith-muted);margin-top:2px;line-height:1.25;";
          subR.textContent = respVal;
          tds[0].appendChild(subR);
        }

        // Faixa embaixo da Descricao (igual ao Inventario)
        if (faixaVal && tds[1] && !tds[1].querySelector(".vu-lost-sub-faixa")) {
          const subF = document.createElement("div");
          subF.className = "vu-lost-sub-faixa";
          subF.style.cssText = "font-size:11px;font-weight:600;color:var(--voith-muted);font-family:monospace;margin-top:2px;line-height:1.25;";
          subF.textContent = `Faixa: ${faixaVal}`;
          tds[1].appendChild(subF);
        }
      });
    });
  };
  const renderScreenExtras = () => {
    const active = document.querySelector(".vp-view:not([data-hidden='true'])");
    const screen = active ? active.id.replace("view-", "") : "command";

    if (screen === "inventory") {
      const invSec = document.getElementById("view-inventory");
      const actionBar = invSec?.querySelector("button[onclick*='openRondaModal']")?.parentElement;
      if (actionBar && !document.getElementById("vu-inv-tools-v61")) {
        const sp = document.createElement("span");
        sp.id = "vu-inv-tools-v61"; sp.style.display = "contents";
        sp.innerHTML =
          `<button type="button" id="vu-open-img-import" class="editor-only vu-btn-sm">${ICONS.cam}<span>Ler Imagem / Diff</span></button>` +
          `<button type="button" id="vu-saneamento-btn" class="vu-btn-sm">Saneamento</button>` +
          `<button type="button" id="vu-trash-btn" class="editor-only vu-btn-sm">Lixeira (${loadTrash().length})</button>`;
        actionBar.appendChild(sp);
        sp.querySelector("#vu-open-img-import").onclick = () => openImporterModal("inventory");
        sp.querySelector("#vu-saneamento-btn").onclick = openSanitationModal;
        sp.querySelector("#vu-trash-btn").onclick = openTrashModal;
      } else {
        const tr = document.getElementById("vu-trash-btn");
        if (tr) tr.textContent = `Lixeira (${loadTrash().length})`;
      }

      const qbar = invSec?.querySelector(".ck-hscroll");
      if (qbar && !document.getElementById("vu-family-bar")) {
        const box = document.createElement("div"); box.id = "vu-family-bar"; box.style.cssText = "display:grid;gap:6px;";
        const draw = () => {
          const fam = FAMILIES.find((x) => x.id === activeFam);
          box.innerHTML =
            `<div class="vu-strip"><span style="font-size:10.5px;font-weight:800;text-transform:uppercase;color:var(--voith-muted);">Fam\u00edlias:</span>` +
            `<button type="button" data-fam="" class="vu-pill ${!activeFam ? "active" : ""}">Todas</button>` +
            FAMILIES.map((f) => `<button type="button" data-fam="${f.id}" class="vu-pill ${activeFam === f.id ? "active" : ""}">${f.label}</button>`).join("") + `</div>` +
            (fam ? `<div class="vu-strip" style="background:rgba(2,132,199,.06);">${fam.subs.map((s) => `<button type="button" data-sub="${escHtml(s)}" class="vu-pill ${activeSub === s ? "active" : ""}">${escHtml(s)}</button>`).join("")}</div>` : "");
          const inp = document.getElementById("invSearchInput");
          box.querySelectorAll("[data-fam]").forEach((b) => { b.onclick = () => { activeFam = activeFam === (b.getAttribute("data-fam") || null) ? null : (b.getAttribute("data-fam") || null); activeSub = null; if (inp) setControlValue(inp, ""); draw(); }; });
          box.querySelectorAll("[data-sub]").forEach((b) => { b.onclick = () => { const s = b.getAttribute("data-sub"); activeSub = activeSub === s ? null : s; if (inp) setControlValue(inp, activeSub || ""); draw(); }; });
        };
        qbar.insertAdjacentElement("afterend", box); draw();
      }

      const dock = document.getElementById("batchDock");
      if (dock && !dock.querySelector("#vu-dock-bedit")) {
        const cb = dock.querySelector("button[onclick*='openBatchCustody']");
        if (cb) {
          const btn = document.createElement("button");
          btn.id = "vu-dock-bedit"; btn.type = "button"; btn.textContent = "Editar em Massa";
          btn.style.cssText = "padding:6px 12px;border-radius:8px;border:none;background:#38bdf8;color:#0f172a;font-weight:800;font-size:12px;cursor:pointer;";
          btn.onclick = openBatchEditModal;
          cb.insertAdjacentElement("beforebegin", btn);
        }
      }
    } else if (screen === "custody") {
      const custSec = document.getElementById("view-custody");
      const newCustBtn = custSec?.querySelector("button[onclick*='openNewCustodyPickerModal']");
      if (newCustBtn && newCustBtn.parentElement && !document.getElementById("vu-cust-voice-btn")) {
        const vb = document.createElement("button");
        vb.id = "vu-cust-voice-btn"; vb.type = "button"; vb.className = "editor-only vu-btn-sm";
        vb.style.cssText = "padding:7px 12px;border-radius:9px;border:1px solid #0284c7;background:rgba(2,132,199,.12);color:#0284c7;font-weight:800;font-size:12px;cursor:pointer;display:inline-flex;align-items:center;gap:5px;";
        vb.innerHTML = `${ICONS.mic}<span>Lan\u00e7ar por Frase / Voz (IA)</span>`;
        vb.onclick = () => openAiCopilotModal("custody");
        newCustBtn.insertAdjacentElement("afterend", vb);
      }
    } else if (screen === "lab") {
      enhanceLostTableUI();
      const labSec = document.getElementById("view-lab");
      const extBtn = labSec?.querySelector("button[onclick*='openExternalModal']");
      if (extBtn && extBtn.parentElement && !document.getElementById("vu-lab-mail-btn")) {
        const mb = document.createElement("button");
        mb.id = "vu-lab-mail-btn"; mb.type = "button"; mb.className = "vu-btn-sm";
        mb.style.cssText = "padding:7px 12px;border-radius:9px;border:1px solid #e11d48;background:rgba(225,29,72,.1);color:#e11d48;font-weight:800;font-size:12px;cursor:pointer;";
        mb.textContent = "Cobrar Lab Atrasado (E-mail IA)";
        mb.onclick = () => openAiCopilotModal("summary");
        extBtn.insertAdjacentElement("afterend", mb);
      }
      const tbody = document.getElementById("labHistoryTbody");
      if (tbody && isVisible(tbody)) {
        const today = new Date(); today.setHours(0, 0, 0, 0);
        tbody.querySelectorAll("tr").forEach((tr) => {
          if (tr.querySelector(".vu-lab-sla-pill") || /CONCLU/i.test(tr.textContent || "")) return;
          const dm = String(tr.textContent || "").match(/\b(\d{2}\/\d{2}\/\d{4})\b/);
          if (!dm) return;
          const di = parseDateInfo(dm[1]);
          if (!di.valid || !di.date) return;
          const daysOut = Math.max(0, Math.floor((today.getTime() - di.date.getTime()) / 86400000));
          const late = daysOut > 15;
          const td = tr.querySelector("td:nth-child(2)") || tr.querySelector("td");
          if (td) {
            const sp = document.createElement("span"); sp.className = "vu-lab-sla-pill";
            sp.style.cssText = `display:inline-block;margin-top:3px;padding:2px 7px;border-radius:999px;font-size:10px;font-weight:800;background:${late ? "#fee2e2" : "#e0f2fe"};color:${late ? "#b91c1c" : "#0369a1"};`;
            sp.textContent = late ? `${daysOut}d fora \u2022 SLA >15d` : `${daysOut}d fora`;
            td.appendChild(sp);
          }
        });
      }
    } else if (screen === "command") {
      const sec = document.getElementById("view-command");
      FleetStore.sync();
      if (!sec || !FleetStore.list.length) return;
      const db = window.VoithDB && window.VoithDB.state;
      const sig = `${FleetStore.list.length}|${(db?.history || []).length}|${db?.dataVersion || 0}`;
      let wrap = document.getElementById("vu-cc-analytics");
      if (wrap && wrap.dataset.vuSig === sig) return;
      if (!wrap) {
        wrap = document.createElement("div");
        wrap.id = "vu-cc-analytics";
        const anchor = document.getElementById("cardSectorHealth");
        if (anchor && anchor.parentElement) anchor.insertAdjacentElement("afterend", wrap);
        else (document.getElementById("ckCommandMasonry") || sec).appendChild(wrap);
      }
      wrap.dataset.vuSig = sig;

      const today = new Date(); today.setHours(0, 0, 0, 0);
      const labStats = new Map();
      (db?.history || []).forEach((h) => {
        if (!h) return;
        const name = String(h.lab || "Laborat\u00f3rio Externo").trim();
        if (!labStats.has(name)) labStats.set(name, { name, open: 0, late: 0, done: 0, daysSum: 0, daysCnt: 0 });
        const s = labStats.get(name);
        const dEnv = parseDateInfo(h.dateEnvio);
        if (h.status === "CONCLU\u00cdDO") {
          s.done++;
          const dRet = parseDateInfo(h.dateRetorno);
          if (dEnv.valid && dRet.valid && dEnv.date && dRet.date) {
            const diff = Math.max(0, Math.round((dRet.date.getTime() - dEnv.date.getTime()) / 86400000));
            s.daysSum += diff; s.daysCnt++;
          }
        } else {
          s.open++;
          const dPrev = parseDateInfo(h.datePrev);
          const daysOut = dEnv.valid && dEnv.date ? Math.max(0, Math.floor((today.getTime() - dEnv.date.getTime()) / 86400000)) : 0;
          if (daysOut > 15 || (dPrev.valid && dPrev.date && dPrev.date.getTime() < today.getTime())) s.late++;
        }
      });
      const labRows = Array.from(labStats.values()).sort((a, b) => (b.late - a.late) || (b.open - a.open) || (b.done - a.done)).slice(0, 5);

      const repMap = new Map();
      FleetStore.list.forEach((it) => {
        if (/reparo|manutenc|defeito/i.test(norm(it.obs + " " + it.effStatus + " " + (it.raw.custodyReason || "")))) {
          repMap.set(it.code, (repMap.get(it.code) || 0) + 1);
        }
      });
      const topRep = Array.from(repMap.entries()).sort((a, b) => b[1] - a[1]).slice(0, 5);

      wrap.innerHTML =
        `<div class="vu-cc-card">` +
          `<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">` +
            `<div><div style="font-size:10.5px;font-weight:800;text-transform:uppercase;color:#0284c7;">Desempenho de Fornecedores</div><div style="font-size:15px;font-weight:800;">SLA M\u00e9dio por Laborat\u00f3rio</div></div>` +
            `<button type="button" id="vu-cc-sum-btn" class="vu-btn-sm">Resumo / Cobrar IA</button>` +
          `</div>` +
          (labRows.length
            ? `<div style="display:grid;gap:7px;">${labRows.map((l) => {
                const avg = l.daysCnt ? `${Math.round(l.daysSum / l.daysCnt)}d m\u00e9dio` : `${l.done} concl.`;
                const badgeBg = l.late > 0 ? "rgba(225,29,72,.14)" : (l.open > 0 ? "rgba(245,158,11,.15)" : "rgba(16,185,129,.14)");
                const badgeCol = l.late > 0 ? "#be123c" : (l.open > 0 ? "#b45309" : "#047857");
                const badgeTxt = l.late > 0 ? `${l.late} atrasado(s)` : (l.open > 0 ? `${l.open} em tr\u00e2nsito` : "SLA OK");
                return `<div class="vu-modal-box" style="display:flex;justify-content:space-between;align-items:center;gap:8px;padding:8px 10px;border-radius:9px;border:1px solid var(--voith-border);font-size:12px;">` +
                  `<div style="min-width:0;"><strong style="display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escHtml(l.name)}</strong><span style="font-size:11px;color:var(--voith-muted);" class="vu-num">${avg} &bull; ${l.open} aberto(s) / ${l.done} conclu\u00eddo(s)</span></div>` +
                  `<span style="padding:2px 8px;border-radius:999px;background:${badgeBg};color:${badgeCol};font-size:10.5px;font-weight:800;white-space:nowrap;">${badgeTxt}</span>` +
                `</div>`;
              }).join("")}</div>`
            : `<div style="padding:14px;border-radius:10px;border:1px dashed var(--voith-border-strong);font-size:12px;color:var(--voith-muted);">Nenhum envio a laborat\u00f3rio externo registrado ainda.</div>`) +
        `</div>` +
        `<div class="vu-cc-card">` +
          `<div><div style="font-size:10.5px;font-weight:800;text-transform:uppercase;color:#e11d48;">Confiabilidade</div><div style="font-size:15px;font-weight:800;">Ranking de Reparos Recorrentes</div></div>` +
          (topRep.length
            ? `<div style="display:grid;gap:6px;">${topRep.map(([code, cnt], i) => `<div class="vu-modal-box" style="display:flex;justify-content:space-between;align-items:center;padding:8px 10px;border-radius:9px;border:1px solid var(--voith-border);font-size:12px;"><span><strong>#${i + 1} ${escHtml(code)}</strong> \u2014 ${escHtml(FleetStore.map.get(code)?.desc || "")}</span><span style="padding:2px 8px;border-radius:999px;background:rgba(225,29,72,.15);color:#e11d48;font-size:11px;font-weight:800;">${cnt}x</span></div>`).join("")}</div>`
            : `<div style="padding:14px;border-radius:10px;border:1px dashed var(--voith-border-strong);font-size:12px;color:var(--voith-muted);">Nenhum reparo recorrente no momento.</div>`) +
        `</div>`;

      wrap.querySelector("#vu-cc-sum-btn").onclick = () => openAiCopilotModal("summary");
    }
  };


  /* ==================== 12. CSS EXECUTIVO ÚNICO & MOTOR CENTRAL ==================== */
  const injectStyles = () => {
    if (document.getElementById("vu-master-css-v61")) return;
    if (!document.getElementById("vu-exec-topstripe")) {
      const stripe = document.createElement("div"); stripe.id = "vu-exec-topstripe";
      stripe.style.cssText = "position:fixed;top:0;left:0;right:0;height:3px;z-index:2147483400;pointer-events:none;background:linear-gradient(90deg,#001d52 0%,#004899 58%,#009fe3 100%);";
      document.body.appendChild(stripe);
    }
    const st = document.createElement("style");
    st.id = "vu-master-css-v61";
    st.textContent = `
      @keyframes vuSpin { to { transform: rotate(360deg); } }
      @keyframes vuPopIn { from { opacity: 0; transform: translateY(7px) scale(.985); } to { opacity: 1; transform: translateY(0) scale(1); } }
      @keyframes vuShimmer { 0% { background-position: -400px 0; } 100% { background-position: 400px 0; } }
      :root { --voith-blue: #004899; --voith-surface: #ffffff; --voith-surface-2: #f8fafc; --voith-border: #dce4f0; --voith-border-strong: #c3d1e6; --voith-text: #0f172a; --voith-muted: #52637a; }
      html.dark, html.vu-dark { --voith-surface: #0f1a2e; --voith-surface-2: #15233b; --voith-border: #1e2f4d; --voith-border-strong: #2c436b; --voith-text: #f1f5f9; --voith-muted: #94a3b8; }
      table, th, td, .vu-num { font-variant-numeric: tabular-nums !important; }
      table tbody tr { content-visibility: auto; contain-intrinsic-size: auto 54px; }
      #inventoryTableWrap table thead th, #subpanel-external table thead th { position: sticky !important; top: 0 !important; z-index: 4 !important; }
      .vu-skel { background: linear-gradient(90deg,#e2e8f0 25%,#f1f5f9 50%,#e2e8f0 75%); background-size: 800px 100%; animation: vuShimmer 1.25s infinite linear; border-radius: 8px; }
      html.dark .vu-skel { background: linear-gradient(90deg,#1e2f4d 25%,#283e63 50%,#1e2f4d 75%); background-size: 800px 100%; }
      .vu-strip { margin: 8px 0; padding: 7px 10px; border-radius: 11px; border: 1px solid var(--voith-border); background: var(--voith-surface); display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
      .vu-pill { padding: 5px 11px; border-radius: 999px; font-size: 11.5px; font-weight: 700; cursor: pointer; border: 1px solid var(--voith-border-strong); background: var(--voith-surface); color: var(--voith-text); white-space: nowrap; transition: all .14s; }
      .vu-pill:hover { border-color: #0284c7; color: #0284c7; }
      .vu-pill.active { background: var(--voith-blue) !important; border-color: var(--voith-blue) !important; color: #fff !important; }
      .vu-btn-sm { padding: 5px 10px; border-radius: 8px; font-size: 11.5px; font-weight: 800; cursor: pointer; border: 1px solid var(--voith-border-strong); background: var(--voith-surface); color: var(--voith-blue); white-space: nowrap; display: inline-flex; align-items: center; gap: 5px; transition: all .14s; }
      .vu-btn-sm:hover { border-color: #0284c7; }
      html.dark .vu-btn-sm { color: #7dd3fc; }
      .vu-ai-tab { display: inline-flex; align-items: center; gap: 6px; padding: 7px 13px; border-radius: 10px; font-size: 12px; font-weight: 700; cursor: pointer; border: 1px solid transparent; background: transparent; color: var(--voith-muted); white-space: nowrap; transition: all .14s; }
      .vu-ai-tab:hover { background: rgba(0,72,153,.07); color: var(--voith-text); }
      .vu-ai-tab.active { background: #004899; color: #ffffff !important; box-shadow: 0 4px 12px rgba(0,72,153,.24); }
      html.dark .vu-ai-tab.active { background: #0284c7; }
      .vu-ai-code-btn { display: inline-flex; align-items: center; padding: 3px 9px; border-radius: 7px; border: 1px solid rgba(2,132,199,.38); background: rgba(2,132,199,.1); color: #004899; font-family: monospace; font-weight: 800; font-size: 12px; cursor: pointer; transition: all .12s; }
      .vu-ai-code-btn:hover { background: #004899; color: #ffffff; border-color: #004899; }
      html.dark .vu-ai-code-btn { color: #7dd3fc; background: rgba(56,189,248,.14); border-color: rgba(56,189,248,.4); }
      html.dark .vu-ai-code-btn:hover { background: #0284c7; color: #ffffff; }
      .vu-ai-tr { border-top: 1px solid var(--voith-border); transition: background .12s; }
      .vu-ai-tr:hover { background: rgba(0,72,153,.04); }
      html.dark .vu-ai-tr:hover { background: rgba(56,189,248,.07); }
      .vu-modal-card { animation: vuPopIn 0.16s ease-out; }
      html.dark .vu-modal-card { background: #0f172a !important; color: #f1f5f9 !important; border: 1px solid #334155 !important; }
      html.dark .vu-modal-sub { background: #0b1220 !important; color: #cbd5e1 !important; border-color: #1e293b !important; }
      html.dark .vu-modal-box { background: #15233b !important; color: #f1f5f9 !important; border-color: #243759 !important; }
      html.dark .vu-modal-card input, html.dark .vu-modal-card select, html.dark .vu-modal-card textarea { background: #0b1526 !important; color: #f8fafc !important; border-color: #334155 !important; }
      html.dark #vu-top-img-btn { color: #7dd3fc !important; border-color: rgba(56,189,248,.45) !important; background: rgba(2,132,199,.16) !important; }
      html.dark #vu-top-app-btn { color: #6ee7b7 !important; border-color: rgba(52,211,153,.45) !important; background: rgba(16,185,129,.16) !important; }
      html.dark #vu-dd-box { background: #0f172a !important; border-color: #38bdf8 !important; color: #f1f5f9 !important; }
      html.dark #vu-dd-box button { background: #0f172a !important; color: #f1f5f9 !important; border-bottom-color: #1e293b !important; }
      html.dark #vu-ret-val-box { background: rgba(6, 78, 59, 0.28) !important; border-color: rgba(52, 211, 153, 0.4) !important; }
      html.dark #vu-ret-val-box label { color: #6ee7b7 !important; }
      html.dark #vu-ret-new-valid { background: #091527 !important; color: #f8fafc !important; border-color: #10b981 !important; }
      .vu-ac-wrap { position: relative; display: flex; align-items: center; width: 100%; }
      .vu-ac-wrap > input { width: 100% !important; padding-right: 38px !important; }
      .vu-ac-arrow {
        position: absolute; right: 4px; top: 50%; transform: translateY(-50%);
        width: 32px; height: 32px; border: none; border-radius: 8px;
        background: transparent; color: #334155; cursor: pointer;
        display: inline-flex; align-items: center; justify-content: center;
        z-index: 2; touch-action: manipulation; padding: 0;
      }
      .vu-ac-arrow:active { background: rgba(2, 132, 199, .14); }
      html.dark .vu-ac-arrow { color: #cbd5e1; }
      #vu-ac-menu {
        position: fixed; display: none; z-index: 2147483320;
        background: #ffffff; color: #0f172a; border: 1px solid #0284c7;
        border-radius: 12px; box-shadow: 0 18px 44px rgba(15, 23, 42, .32);
        overflow-y: auto; -webkit-overflow-scrolling: touch;
        font-family: Inter, system-ui, sans-serif;
      }
      html.dark #vu-ac-menu { background: #0f172a; color: #f1f5f9; border-color: #38bdf8; }
      .vu-ac-opt {
        display: flex; align-items: center; justify-content: space-between; gap: 8px;
        width: 100%; padding: 11px 13px; border: none; border-bottom: 1px solid #f1f5f9;
        background: transparent; color: inherit; text-align: left; font-size: 13.5px;
        font-weight: 600; cursor: pointer; touch-action: manipulation;
      }
      .vu-ac-opt:last-child { border-bottom: none; }
      .vu-ac-opt:hover, .vu-ac-opt:active { background: rgba(2, 132, 199, .12); }
      .vu-ac-opt.is-cur { background: rgba(0, 72, 153, .10); color: #004899; font-weight: 800; }
      html.dark .vu-ac-opt { border-bottom-color: #1e293b; }
      html.dark .vu-ac-opt.is-cur { background: rgba(56, 189, 248, .16); color: #7dd3fc; }
      #vu-cc-analytics { display: contents !important; }
      #vu-cc-analytics .vu-cc-card { background: var(--voith-surface); border: 1px solid var(--voith-border); border-radius: 16px; padding: 18px 20px; color: var(--voith-text); display: grid; gap: 12px; align-content: start; }
      #vu-cc-analytics .vu-cc-bar-num { font-size: 12px; font-weight: 800; color: #004899; }
      html.dark #vu-cc-analytics .vu-cc-bar-num { color: #7dd3fc; }
      @media (min-width: 768px) {
        #adminUsersModal { z-index: 2147482850 !important; }
        .vu-adm-side-card { max-width: min(1040px, 95vw) !important; width: min(1040px, 95vw) !important; margin: auto !important; }
        .vu-adm-side-layout { display: flex !important; flex-direction: row !important; flex: 1 1 auto !important; min-height: 0 !important; overflow: hidden !important; }
        .vu-adm-side-nav {
          display: flex !important; flex-direction: column !important; align-items: stretch !important;
          width: 228px !important; min-width: 228px !important; max-width: 228px !important; flex-shrink: 0 !important;
          border-bottom: none !important; border-right: 1px solid var(--voith-border) !important;
          background: var(--voith-surface-2) !important; padding: 12px 10px !important; gap: 6px !important;
          overflow-y: auto !important; overflow-x: hidden !important;
        }
        .vu-adm-side-nav > div { display: flex !important; flex-direction: column !important; align-items: stretch !important; gap: 6px !important; width: 100% !important; }
        .vu-adm-side-nav button {
          width: 100% !important; text-align: left !important; justify-content: flex-start !important;
          padding: 10px 12px !important; border-radius: 10px !important; border: 1px solid transparent !important;
          white-space: normal !important; line-height: 1.3 !important; transition: all .14s !important;
        }
        .vu-adm-side-nav button:hover { background: rgba(0, 72, 153, .08) !important; }
        .vu-adm-side-nav button[class*="bg-white"],
        .vu-adm-side-nav button[class*="border-b-2"],
        .vu-adm-side-nav button[aria-selected="true"] {
          background: var(--voith-surface) !important;
          border-color: var(--voith-border-strong) !important;
          border-left: 3px solid #004899 !important;
          box-shadow: 0 2px 8px rgba(0, 72, 153, .10) !important;
        }
        html.dark .vu-adm-side-nav button[class*="bg-white"],
        html.dark .vu-adm-side-nav button[class*="border-b-2"],
        html.dark .vu-adm-side-nav button[aria-selected="true"] {
          border-left-color: #38bdf8 !important;
        }
        .vu-adm-side-body { flex: 1 1 auto !important; min-width: 0 !important; overflow-y: auto !important; }
      }
    `;
    (document.head || document.documentElement).appendChild(st);
  };

  let rafScheduled = false;
  const runPass = () => {
    rafScheduled = false;
    document.documentElement.classList.toggle("vu-dark", document.documentElement.classList.contains("dark"));
    renderTopbarButtons();
    renderScreenExtras();
    renderInspectorExtras();
    renderCustodyReturnValidityUI();
    renderQuickCalBtnInCustodyModal();
    enhanceDatalistInputs();
    renderSystemHealthCard(false);
    applyAdminSidebarLayout();
  };

  const schedulePass = () => {
    if (rafScheduled || document.hidden) return;
    rafScheduled = true;
    requestAnimationFrame(runPass);
  };

  /* ==================== 12B. MOTOR AUTO-UPDATER (OTA WEB + REDIRECIONAMENTO NATIVO) ==================== */
  const WEB_VER_KEY = "voith_web_version_v6";
  const DEPLOY_TS_KEY = "voith_deploy_ts_v6";
  const NATIVE_VER_KEY = "voith_installed_native_ver";
  const MANIFEST_URL = "https://carvpab.github.io/metrologia-voith/version.json";
  const SUITE_CHECK_URL = "https://carvpab.github.io/metrologia-voith/modules/voith-upgrade-suite.js";
  const INDEX_CHECK_URL = "https://carvpab.github.io/metrologia-voith/index.html";
  const UPDATE_PAGE_FALLBACK = "https://carvpab.github.io/metrologia-voith/atualizar.html";
  let lastUpdateCheckAt = 0;

  const compareSemver = (a, b) => {
    const pa = String(a || "0").replace(/^v/i, "").split(".").map((n) => parseInt(n, 10) || 0);
    const pb = String(b || "0").replace(/^v/i, "").split(".").map((n) => parseInt(n, 10) || 0);
    for (let i = 0; i < Math.max(pa.length, pb.length, 3); i++) {
      const diff = (pa[i] || 0) - (pb[i] || 0);
      if (diff !== 0) return diff > 0 ? 1 : -1;
    }
    return 0;
  };

  const detectNativeShell = () => {
    try {
      const ua = navigator.userAgent || "";
      const standalone = (window.matchMedia && (window.matchMedia("(display-mode: standalone)").matches || window.matchMedia("(display-mode: fullscreen)").matches)) || window.navigator.standalone === true;
      const androidApp = Boolean(window.Capacitor || window.cordova || (document.referrer && document.referrer.startsWith("android-app://")) || /;\s*wv\)/i.test(ua));
      const desktopApp = Boolean(/Electron/i.test(ua) || window.__TAURI__ || window.pywebview || (window.chrome && window.chrome.webview) || location.protocol === "file:" || location.protocol === "capacitor:");
      return Boolean(standalone || androidApp || desktopApp);
    } catch (_) { return false; }
  };

  const fetchUpdateManifest = async () => {
    const urls = [MANIFEST_URL + "?t=" + Date.now(), "./version.json?t=" + Date.now()];
    for (let i = 0; i < urls.length; i++) {
      try {
        const res = await nativeFetch(urls[i], { cache: "no-store" });
        if (res && res.ok) return await res.json();
      } catch (_) {}
    }
    return null;
  };

  const getRemoteDeployTimestamp = async () => {
    const bust = "?t=" + Date.now();
    const urls = [SUITE_CHECK_URL + bust, INDEX_CHECK_URL + bust];
    let maxTs = 0;
    for (let i = 0; i < urls.length; i++) {
      try {
        const res = await nativeFetch(urls[i], { method: "HEAD", cache: "no-store" });
        if (res && res.ok) {
          const lm = res.headers.get("last-modified");
          const ts = lm ? Date.parse(lm) : 0;
          if (Number.isFinite(ts) && ts > maxTs) maxTs = ts;
        }
      } catch (_) {}
    }
    return maxTs;
  };

  const applyWebHotUpdate = async (newVer, deployTs = 0) => {
    try {
      if (newVer) localStorage.setItem(WEB_VER_KEY, String(newVer));
      if (deployTs > 0) localStorage.setItem(DEPLOY_TS_KEY, String(deployTs));
    } catch (_) {}
    try { await idbOp(STORE_SWR, "readwrite", (s) => s.clear()); } catch (_) {}
    try {
      if ("caches" in window) {
        const ks = await caches.keys();
        await Promise.all(ks.map((k) => caches.delete(k)));
      }
      if ("serviceWorker" in navigator) {
        const regs = await navigator.serviceWorker.getRegistrations();
        await Promise.all(regs.map((r) => r.update()));
      }
      await Promise.allSettled([
        nativeFetch("./index.html", { cache: "reload" }),
        nativeFetch("./modules/voith-upgrade-suite.js", { cache: "reload" })
      ]);
    } catch (_) {}
    const u = new URL(window.location.href);
    u.searchParams.set("v", String(deployTs || newVer || Date.now()));
    window.location.replace(u.toString());
  };

  const showUpdateBanner = (opts) => {
    const old = document.getElementById("vu-ota-banner");
    if (old) old.remove();
    const div = document.createElement("div");
    div.id = "vu-ota-banner";
    div.style.cssText = "position:fixed;bottom:18px;right:18px;z-index:2147483350;width:min(360px,92vw);background:#001d4a;color:#f8fafc;border:1px solid #38bdf8;border-radius:14px;padding:13px 15px;box-shadow:0 18px 46px rgba(0,0,0,.48);font-family:Inter,system-ui,sans-serif;display:grid;gap:8px;animation:vuPopIn .2s ease-out;";
    div.innerHTML =
      `<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">` +
        `<strong style="font-size:13px;color:#7dd3fc;">${escHtml(opts.title)}</strong>` +
        (opts.dismissible ? `<button type="button" id="vu-ota-x" style="border:none;background:transparent;color:#94a3b8;font-size:18px;line-height:1;cursor:pointer;">&times;</button>` : "") +
      `</div>` +
      `<div style="font-size:12px;color:#dbeafe;line-height:1.45;">${escHtml(opts.desc)}</div>` +
      `<div style="display:flex;justify-content:flex-end;gap:8px;">` +
        `<button type="button" id="vu-ota-go" style="padding:7px 13px;border-radius:9px;border:none;background:#0ea5e9;color:#082f49;font-weight:800;font-size:12px;cursor:pointer;">${escHtml(opts.btnLabel)}</button>` +
      `</div>`;
    document.body.appendChild(div);
    const xBtn = div.querySelector("#vu-ota-x");
    if (xBtn) xBtn.onclick = () => div.remove();
    div.querySelector("#vu-ota-go").onclick = () => { div.remove(); opts.onAction(); };
  };

  const checkAppUpdates = async (manual = false) => {
    const now = Date.now();
    if (!manual && now - lastUpdateCheckAt < 60000) return;
    lastUpdateCheckAt = now;
    if (!navigator.onLine) { if (manual) toast("Sem conex\u00e3o para verificar atualiza\u00e7\u00f5es.", "warn"); return; }

    const [remote, remoteDeployTs] = await Promise.all([
      fetchUpdateManifest(),
      getRemoteDeployTimestamp()
    ]);

    const inNative = detectNativeShell();

    // 1. Atualizacao de instalador (APK/EXE) via version.json
    if (remote && inNative && remote.nativeVersion) {
      const updatePage = (remote.updatePageUrl || UPDATE_PAGE_FALLBACK) + "?auto=1&v=" + encodeURIComponent(remote.nativeVersion || "");
      const urlVer = new URLSearchParams(window.location.search).get("appVersion");
      const currentNative = window.VOITH_NATIVE_VERSION || urlVer || localStorage.getItem(NATIVE_VER_KEY);
      if (!currentNative) {
        try { localStorage.setItem(NATIVE_VER_KEY, String(remote.nativeVersion)); } catch (_) {}
      } else if (compareSemver(remote.nativeVersion, currentNative) > 0) {
        const mustForce = Boolean(remote.forceNativeUpdate) || (remote.minNativeVersion && compareSemver(remote.minNativeVersion, currentNative) > 0);
        const summary = Array.isArray(remote.changelog) && remote.changelog[0] ? remote.changelog[0] : "Nova vers\u00e3o do aplicativo dispon\u00edvel.";
        if (mustForce) {
          toast(`Atualiza\u00e7\u00e3o obrigat\u00f3ria v${remote.nativeVersion} detectada. Redirecionando...`, "info", 4000);
          setTimeout(() => { window.location.href = updatePage; }, 2200);
        } else {
          showUpdateBanner({
            title: `Nova vers\u00e3o do App (v${remote.nativeVersion})`,
            desc: summary,
            btnLabel: "Ir para Atualiza\u00e7\u00e3o",
            dismissible: true,
            onAction: () => { window.location.href = updatePage; }
          });
        }
        return;
      }
    }

    // 2. Atualizacao Web 100% automatica pelo horario de deploy do GitHub Pages (sem precisar mexer no version.json)
    const localDeployTs = Number(localStorage.getItem(DEPLOY_TS_KEY) || 0);
    const localWeb = localStorage.getItem(WEB_VER_KEY);
    const remoteWeb = remote && remote.webVersion ? String(remote.webVersion) : "";

    let hasNewDeploy = false;
    if (remoteDeployTs > 0) {
      if (!localDeployTs) {
        try { localStorage.setItem(DEPLOY_TS_KEY, String(remoteDeployTs)); } catch (_) {}
      } else if (remoteDeployTs > localDeployTs + 2000) {
        hasNewDeploy = true;
      }
    }

    let hasNewWebVer = false;
    if (remoteWeb) {
      if (!localWeb) {
        try { localStorage.setItem(WEB_VER_KEY, remoteWeb); } catch (_) {}
      } else if (compareSemver(remoteWeb, localWeb) > 0) {
        hasNewWebVer = true;
      }
    }

    if (hasNewDeploy || hasNewWebVer) {
      const label = hasNewWebVer ? `v${remoteWeb}` : new Date(remoteDeployTs).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
      const busyModal = Boolean(document.querySelector("#inspectorOverlay:not(.hidden), #custodyModal:not(.hidden), #externalModal:not(.hidden)"));
      if (inFlightWrites === 0 && !busyModal) {
        toast(`Nova atualiza\u00e7\u00e3o (${label}) detectada! Aplicando automaticamente...`, "info", 3200);
        setTimeout(() => applyWebHotUpdate(remoteWeb || localWeb || "", remoteDeployTs), 1200);
      } else {
        showUpdateBanner({
          title: `Nova atualiza\u00e7\u00e3o pronta (${label})`,
          desc: "Uma modifica\u00e7\u00e3o recente foi publicada no Voith Metrologia. Termine sua edi\u00e7\u00e3o e clique para atualizar.",
          btnLabel: "Atualizar Agora",
          dismissible: true,
          onAction: () => applyWebHotUpdate(remoteWeb || localWeb || "", remoteDeployTs)
        });
      }
      return;
    }

    if (manual) {
      const dtStr = remoteDeployTs ? new Date(remoteDeployTs).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }) : (remoteWeb || "atual");
      toast(`Tudo atualizado! \u00daltimo deploy: ${dtStr}`, "success");
    }
  };
  const initAutoUpdater = () => {
    window.__VOITH_UNIFIED_OTA__ = true;
    setTimeout(() => checkAppUpdates(false), 2600);
    setInterval(() => { if (!document.hidden) checkAppUpdates(false); }, 10 * 60 * 1000);
    document.addEventListener("visibilitychange", () => {
      if (!document.hidden) checkAppUpdates(false);
    });
  };
  /* ==================== 12C. CENTRAL DE PERMISSÕES POR CARGO (RBAC UNIFICADO + NUVEM) ==================== */
  const RBAC_CLOUD_ROW_KEY = "rbac_permissions_matrix";
  const USER_HIER_LS_KEY = "voith_user_hierarchies_v1";

  const RBAC_TIERS = [
    { level: 100, code: "ADMIN_PANEL", label: "Administrador de Painel",  color: "#d97706", bg: "#fef3c7", fg: "#b45309", desc: "Controle total e irrestrito do sistema, usuários, hierarquia, OTA e exclusões." },
    { level: 85,  code: "GERENTE",     label: "Gerente / Engenharia",     color: "#e11d48", bg: "#ffe4e6", fg: "#be123c", desc: "Visão gerencial completa, aprovações, relatórios e gestão da frota." },
    { level: 70,  code: "SUPERVISOR",  label: "Supervisor / Coordenador", color: "#9333ea", bg: "#f3e8ff", fg: "#7e22ce", desc: "Coordenação operacional, aprovação de solicitações, edição e exclusões." },
    { level: 60,  code: "LIDER",       label: "Inspetor Líder / Espec.",  color: "#4f46e5", bg: "#e0e7ff", fg: "#4338ca", desc: "Acompanhamento técnico, aprovações, calibrações externas e cadastros." },
    { level: 50,  code: "EDITOR",      label: "Editor / Qualidade",       color: "#004c97", bg: "#dbeafe", fg: "#1d4ed8", desc: "Rotina completa da metrologia: cadastros, cautelas, laboratório e leitura por IA." },
    { level: 40,  code: "TECNICO",     label: "Técnico de Metrologia",    color: "#0d9488", bg: "#ccfbf1", fg: "#0f766e", desc: "Movimentação de cautelas, envios ao laboratório e atualização de fichas." },
    { level: 30,  code: "AUXILIAR",    label: "Estagiário / Auxiliar",    color: "#0284c7", bg: "#e0f2fe", fg: "#0369a1", desc: "Apoio operacional em cautelas, rondas e consultas assistidas." },
    { level: 20,  code: "OPERADOR",    label: "Operador de Fábrica",      color: "#475569", bg: "#f1f5f9", fg: "#334155", desc: "Consulta à frota, busca por medida e movimentação básica de cautela." },
    { level: 10,  code: "CONSULTA",    label: "Consulta / Visitante",     color: "#64748b", bg: "#f1f5f9", fg: "#475569", desc: "Acesso somente leitura aos indicadores, inventário e busca por faixa." }
  ];

  const RBAC_PERM_GROUPS = [
    {
      title: "Consulta & Inteligência",
      items: [
        { id: "view",    lbl: "Consultar Frota & Indicadores", desc: "Visualizar Command Center, Inventário, Cautelas e buscar por medida.", locked: true },
        { id: "ai",      lbl: "Assistente Voith IA",           desc: "Fazer perguntas sobre a frota, gerar resumos e ditar comandos por voz." }
      ]
    },
    {
      title: "Operação & Chão de Fábrica",
      items: [
        { id: "custody", lbl: "Cautelas & Campo",              desc: "Registrar retiradas, devoluções e empréstimos de instrumentos." },
        { id: "approve", lbl: "Aprovar Solicitações (QR)",     desc: "Aprovar, separar ou recusar pedidos enviados pela fábrica via QR Code." },
        { id: "lab",     lbl: "Laboratório & Perdidos",        desc: "Enviar lotes para calibração externa, dar retorno e lançar baixas." }
      ]
    },
    {
      title: "Cadastro & Gestão",
      items: [
        { id: "edit",    lbl: "Criar & Editar Instrumentos",   desc: "Cadastrar novos itens, clonar fichas e fazer edição em massa." },
        { id: "import",  lbl: "Ler Imagem & Excel Diff",       desc: "Importar instrumentos por foto/print (Voith IA) ou planilha Excel." },
        { id: "del",     lbl: "Excluir Itens & Lixeira",       desc: "Excluir registros da frota e restaurar ou apagar itens da Lixeira 30d." }
      ]
    }
  ];

  const DEFAULT_RBAC_MATRIX = {
    "100": { view: true, ai: true,  custody: true,  approve: true,  lab: true,  edit: true,  import: true,  del: true  },
    "85":  { view: true, ai: true,  custody: true,  approve: true,  lab: true,  edit: true,  import: true,  del: true  },
    "70":  { view: true, ai: true,  custody: true,  approve: true,  lab: true,  edit: true,  import: true,  del: true  },
    "60":  { view: true, ai: true,  custody: true,  approve: true,  lab: true,  edit: true,  import: true,  del: false },
    "50":  { view: true, ai: true,  custody: true,  approve: true,  lab: true,  edit: true,  import: true,  del: false },
    "40":  { view: true, ai: true,  custody: true,  approve: false, lab: true,  edit: true,  import: false, del: false },
    "30":  { view: true, ai: true,  custody: true,  approve: false, lab: false, edit: false, import: false, del: false },
    "20":  { view: true, ai: false, custody: true,  approve: false, lab: false, edit: false, import: false, del: false },
    "10":  { view: true, ai: true,  custody: false, approve: false, lab: false, edit: false, import: false, del: false }
  };

  let rbacSyncStatus = "Cache local";

  const injectRbacStyles = () => {
    if (document.getElementById("vu-rbac-css-v2")) return;
    const st = document.createElement("style");
    st.id = "vu-rbac-css-v2";
    st.textContent = `
      /* Aplicação real das permissões RBAC na interface (Admin N100 nunca é bloqueado) */
      html.vu-rbac-no-ai #vu-ai-top-btn,
      html.vu-rbac-no-ai #vu-cust-voice-btn,
      html.vu-rbac-no-ai #vu-lab-mail-btn,
      html.vu-rbac-no-ai #vu-cc-sum-btn { display: none !important; }
      html.vu-rbac-no-import #vu-top-img-btn,
      html.vu-rbac-no-import #vu-open-img-import,
      html.vu-rbac-no-import #vu-insp-img-shortcut { display: none !important; }
      html.vu-rbac-no-del #inspBtnDel,
      html.vu-rbac-no-del #vu-trash-btn,
      html.vu-rbac-no-del #batchDock button[onclick*="openBatchDeleteConfirm"] { display: none !important; }
      html.vu-rbac-no-edit header button[onclick*="openInspectorModal(-1)"],
      html.vu-rbac-no-edit #vu-clone-item-btn,
      html.vu-rbac-no-edit #vu-dock-bedit,
      html.vu-rbac-no-edit #vu-quick-cal-bar,
      html.vu-rbac-no-edit #inspBtnLost { display: none !important; }
      html.vu-rbac-no-custody #inspCustodyQuickBtn,
      html.vu-rbac-no-custody #vu-quick-cal-cust-btn,
      html.vu-rbac-no-custody #view-custody button[onclick*="openNewCustodyPickerModal"],
      html.vu-rbac-no-custody #batchDock button[onclick*="openBatchCustody"] { display: none !important; }
      html.vu-rbac-no-lab #view-lab button[onclick*="openExternalModal"],
      html.vu-rbac-no-lab #view-lab button[onclick*="openLostModal"],
      html.vu-rbac-no-lab #batchDock button[onclick*="openBatchExternalModal"] { display: none !important; }
      html.vu-rbac-no-approve #view-requests button[onclick*="approveAndCustody"],
      html.vu-rbac-no-approve #view-requests button[onclick*="setStatus"] { display: none !important; }

      /* Central RBAC em 2 Colunas (Modal e Embutido) */
      .vu-rbac-grid { display: grid; grid-template-columns: 1fr; grid-template-rows: auto minmax(0, 1fr); flex: 1; min-height: 0; overflow: hidden; }
      @media (min-width: 760px) {
        .vu-rbac-grid { grid-template-columns: 250px minmax(0, 1fr); grid-template-rows: minmax(0, 1fr); }
      }
      .vu-rbac-list {
        border-bottom: 1px solid var(--voith-border); background: var(--voith-surface-2);
        padding: 12px 10px; overflow-y: auto; max-height: 185px; display: flex; flex-direction: column; gap: 5px;
      }
      @media (min-width: 760px) {
        .vu-rbac-list { border-bottom: none; border-right: 1px solid var(--voith-border); max-height: none; }
      }
      .vu-rbac-grid.vu-rbac-inline {
        flex: none; grid-template-rows: auto; overflow: visible; align-items: start;
      }
      .vu-rbac-grid.vu-rbac-inline .vu-rbac-list,
      .vu-rbac-grid.vu-rbac-inline .vu-rbac-detail {
        overflow: visible; max-height: none;
      }
      .vu-rbac-role-btn {
        width: 100%; text-align: left; padding: 9px 11px; border-radius: 11px;
        border: 1.5px solid transparent; background: transparent; color: var(--voith-text);
        cursor: pointer; display: flex; flex-direction: column; gap: 4px; transition: all .14s;
      }
      .vu-rbac-role-btn:hover { background: rgba(0, 72, 153, .06); }
      .vu-rbac-role-btn.is-active {
        background: var(--voith-surface); border-color: #0284c7;
        box-shadow: 0 4px 14px rgba(0, 72, 153, .12);
      }
      .vu-rbac-detail { padding: 18px 20px; overflow-y: auto; display: flex; flex-direction: column; gap: 14px; }
      .vu-rbac-group {
        border: 1px solid var(--voith-border); border-radius: 13px; overflow: hidden;
        background: var(--voith-surface);
      }
      .vu-rbac-group-hdr {
        padding: 8px 14px; background: var(--voith-surface-2); border-bottom: 1px solid var(--voith-border);
        font-size: 10.5px; font-weight: 800; text-transform: uppercase; letter-spacing: .06em; color: var(--voith-muted);
      }
      .vu-rbac-perm-row {
        display: flex; align-items: center; justify-content: space-between; gap: 12px;
        padding: 10px 14px; border-top: 1px solid var(--voith-border); cursor: pointer;
      }
      .vu-rbac-perm-row:first-of-type { border-top: none; }
      .vu-rbac-perm-row:hover { background: rgba(0, 72, 153, .03); }
      .vu-rbac-perm-row.is-locked { opacity: .68; cursor: not-allowed; }
      .vu-switch { position: relative; display: inline-block; width: 42px; height: 24px; flex-shrink: 0; }
      .vu-switch input { opacity: 0; width: 0; height: 0; position: absolute; }
      .vu-switch-track {
        position: absolute; inset: 0; border-radius: 999px; background: #cbd5e1; transition: background-color .16s;
      }
      html.dark .vu-switch-track { background: #334155; }
      .vu-switch-track::after {
        content: ""; position: absolute; left: 3px; top: 3px; width: 18px; height: 18px;
        border-radius: 50%; background: #ffffff; box-shadow: 0 1px 3px rgba(0,0,0,.28); transition: transform .16s;
      }
      .vu-switch input:checked + .vu-switch-track { background: #004c97; }
      html.dark .vu-switch input:checked + .vu-switch-track { background: #0284c7; }
      .vu-switch input:checked + .vu-switch-track::after { transform: translateX(18px); }
    `;
    (document.head || document.documentElement).appendChild(st);
  };

  const loadRbacPolicy = () => {
    const out = JSON.parse(JSON.stringify(DEFAULT_RBAC_MATRIX));
    try {
      const saved = JSON.parse(localStorage.getItem(RBAC_META_KEY) || "null");
      if (saved && typeof saved === "object") {
        Object.keys(out).forEach((lvl) => {
          if (saved[lvl] && typeof saved[lvl] === "object") {
            out[lvl] = Object.assign({}, out[lvl], saved[lvl], { view: true });
          }
        });
      }
    } catch (_) {}
    out["100"] = { view: true, ai: true, custody: true, approve: true, lab: true, edit: true, import: true, del: true };
    return out;
  };

  const getRbacSupabaseCfg = () => {
    const cfg = window.VOITH_CONFIG || {};
    const url = String(cfg.SUPABASE_URL || "https://sowiybqammlsiyyqtvyt.supabase.co").replace(/\/+$/, "");
    const key = String(cfg.SUPABASE_KEY || "");
    const hdrs = { "Content-Type": "application/json", apikey: key };
    if (key.startsWith("eyJ")) hdrs.Authorization = "Bearer " + key;
    return { url, key, hdrs };
  };

  const getCurrentUserLevel = () => {
    const db = window.VoithDB && window.VoithDB.state;
    const sess = db && db.session;
    if (!sess || !sess.token) return 0;
    if (sess.isAdmin || String(sess.username || "").toLowerCase() === "pablo") return 100;
    try {
      const hMap = JSON.parse(localStorage.getItem(USER_HIER_LS_KEY) || "{}");
      const entry = hMap[String(sess.username || "").trim().toLowerCase()];
      if (entry && typeof entry.level === "number") return entry.level;
    } catch (_) {}
    return 50;
  };

  const applyRbacToCurrentSession = () => {
    injectRbacStyles();
    const root = document.documentElement;
    const flags = ["ai", "import", "del", "edit", "custody", "lab", "approve"];
    const lvl = getCurrentUserLevel();
    if (!lvl || lvl >= 100) {
      flags.forEach((f) => root.classList.remove("vu-rbac-no-" + f));
      return;
    }
    const matrix = loadRbacPolicy();
    const perms = matrix[String(lvl)] || matrix["50"] || DEFAULT_RBAC_MATRIX["50"];
    flags.forEach((f) => {
      root.classList.toggle("vu-rbac-no-" + f, perms[f] === false);
    });
  };

const hasRbacPerm = (permKey) => {
    const lvl = getCurrentUserLevel();
    if (!lvl || lvl >= 100) return true;
    const matrix = loadRbacPolicy();
    const perms = matrix[String(lvl)] || matrix["50"] || DEFAULT_RBAC_MATRIX["50"];
    return perms[permKey] !== false;
  };

  const loadRbacMatrixFromCloud = async () => {
    if (!nativeFetch || !navigator.onLine) return false;
    const { url, key, hdrs } = getRbacSupabaseCfg();
    if (!key) return false;
    try {
      const r = await nativeFetch(`${url}/rest/v1/voith_panel_settings?key=eq.${RBAC_CLOUD_ROW_KEY}&select=value`, {
        headers: hdrs, cache: "no-store"
      });
      if (!r.ok) return false;
      const rows = await r.json();
      if (Array.isArray(rows) && rows[0] && rows[0].value && typeof rows[0].value === "object") {
        localStorage.setItem(RBAC_META_KEY, JSON.stringify(rows[0].value));
        rbacSyncStatus = "Sincronizado na nuvem";
        applyRbacToCurrentSession();
        return true;
      }
    } catch (_) {}
    return false;
  };

  const saveRbacMatrixToCloud = async (matrixObj) => {
    localStorage.setItem(RBAC_META_KEY, JSON.stringify(matrixObj));
    applyRbacToCurrentSession();
    const { url, key, hdrs } = getRbacSupabaseCfg();
    const tok = window.VoithDB?.state?.session?.token || "";
    if (!nativeFetch || !key || !tok) return { ok: false, error: "Sessão Admin necessária." };
    try {
      const r = await nativeFetch(`${url}/rest/v1/rpc/voith_save_panel_setting`, {
        method: "POST",
        headers: hdrs,
        body: JSON.stringify({ p_token: tok, p_key: RBAC_CLOUD_ROW_KEY, p_value: matrixObj })
      });
      if (r.ok) {
        const data = await r.json();
        if (data && data.ok) { rbacSyncStatus = "Sincronizado na nuvem"; return { ok: true }; }
        return { ok: false, error: (data && data.error) || "Permissão negada" };
      }
      return { ok: false, error: "HTTP " + r.status };
    } catch (e) {
      return { ok: false, error: e?.message || "Erro de rede" };
    }
  };

  const fetchUsersWithHierarchy = async () => {
    let hMap = {};
    try { hMap = JSON.parse(localStorage.getItem(USER_HIER_LS_KEY) || "{}"); } catch (_) {}
    let list = [];
    try {
      if (window.VoithCloud && typeof window.VoithCloud.callRpc === "function" && window.VoithDB?.isAdmin?.()) {
        const res = await window.VoithCloud.callRpc({ action: "list_users" }, false);
        if (res && res.ok && Array.isArray(res.users)) {
          list = res.users.map((u) => {
            const un = String(u.username || "").trim().toLowerCase();
            const isRoot = u.role === "ADMIN" || un === "pablo";
            const lvl = isRoot ? 100 : (hMap[un] && typeof hMap[un].level === "number" ? hMap[un].level : 50);
            return { username: un, name: u.displayName || u.username || un, level: lvl };
          });
        }
      }
    } catch (_) {}
    if (!list.length) {
      document.querySelectorAll("#adminUsersModal #auTbody tr").forEach((tr) => {
        const tds = Array.from(tr.children).map((td) => String(td.textContent || "").trim());
        if (tds.length >= 2 && tds[0]) {
          const un = tds[0].toLowerCase();
          const isRoot = un === "pablo" || /admin/i.test(tds[2] || "");
          const lvl = isRoot ? 100 : (hMap[un] && typeof hMap[un].level === "number" ? hMap[un].level : 50);
          list.push({ username: un, name: tds[1] || un, level: lvl });
        }
      });
    }
    return list;
  };

  const openRbacAdminModal = async () => {
    injectRbacStyles();
    const old = document.getElementById("vu-rbac-modal");
    if (old) old.remove();

    await loadRbacMatrixFromCloud();
    const matrix = loadRbacPolicy();
    const users = await fetchUsersWithHierarchy();
    let selectedLevel = 85;
    let hasUnsaved = false;

    const usersByLevel = (lvl) => users.filter((u) => Number(u.level) === Number(lvl));
    const countPerms = (lvl) => {
      const p = matrix[String(lvl)] || {};
      return Object.values(p).filter(Boolean).length;
    };

    const ov = document.createElement("div");
    ov.id = "vu-rbac-modal";
    ov.style.cssText = "position:fixed;inset:0;z-index:2147482960;background:rgba(6,15,32,.76);backdrop-filter:blur(6px);display:flex;align-items:center;justify-content:center;padding:12px;font-family:Inter,system-ui,sans-serif;";
    ov.innerHTML =
      `<div class="vu-modal-card" style="width:min(940px,97vw);max-height:90vh;background:var(--voith-surface);color:var(--voith-text);border-radius:18px;overflow:hidden;box-shadow:0 30px 80px rgba(2,10,28,.58);display:flex;flex-direction:column;">` +
        `<div style="background:linear-gradient(110deg,#001833 0%,#003575 58%,#0068b8 100%);color:#fff;padding:15px 20px;display:flex;justify-content:space-between;align-items:center;gap:12px;border-bottom:2px solid #00a8e8;flex-shrink:0;">` +
          `<div style="min-width:0;">` +
            `<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">` +
              `<span style="font-size:15.5px;font-weight:800;">Permiss\u00f5es por Cargo (RBAC)</span>` +
              `<span id="vu-rbac-sync-pill" style="padding:2px 9px;border-radius:999px;background:rgba(16,185,129,.2);border:1px solid rgba(52,211,153,.4);color:#a7f3d0;font-size:10px;font-weight:800;">${escHtml(rbacSyncStatus)}</span>` +
            `</div>` +
            `<div style="font-size:11.5px;color:#cbd5e1;margin-top:2px;">Selecione um cargo \u00e0 esquerda para ligar ou desligar o que ele pode fazer no sistema.</div>` +
          `</div>` +
          `<button type="button" id="vu-rbac-x" style="width:32px;height:32px;border-radius:9px;border:1px solid rgba(255,255,255,.28);background:rgba(255,255,255,.12);color:#fff;font-size:19px;line-height:1;cursor:pointer;flex-shrink:0;">&times;</button>` +
        `</div>` +
        `<div class="vu-rbac-grid">` +
          `<div id="vu-rbac-list" class="vu-rbac-list"></div>` +
          `<div id="vu-rbac-detail" class="vu-rbac-detail"></div>` +
        `</div>` +
        `<div class="vu-modal-sub" style="padding:12px 20px;background:var(--voith-surface-2);border-top:1px solid var(--voith-border);display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;flex-shrink:0;">` +
          `<div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">` +
            `<button type="button" id="vu-rbac-reset" class="vu-btn-sm">Restaurar Padr\u00e3o</button>` +
            `<span id="vu-rbac-dirty" style="font-size:11px;font-weight:700;color:#d97706;display:none;">\u25cf Altera\u00e7\u00f5es n\u00e3o salvas</span>` +
          `</div>` +
          `<div style="display:flex;gap:8px;">` +
            `<button type="button" id="vu-rbac-cancel" class="vu-btn-sm">Fechar</button>` +
            `<button type="button" id="vu-rbac-save" style="padding:8px 18px;border-radius:9px;border:none;background:linear-gradient(90deg,#002466,#004899);color:#fff;font-weight:800;font-size:12.5px;cursor:pointer;">Salvar Permiss\u00f5es na Nuvem</button>` +
          `</div>` +
        `</div>` +
      `</div>`;

    document.body.appendChild(ov);
    pushVuModalHistory("vu-rbac-modal", ov);
    const close = (opts = {}) => { if (!ov.isConnected) return; ov.remove(); popVuModalHistory("vu-rbac-modal", opts); };
    ov._vuClose = close;
    ov.querySelector("#vu-rbac-x").onclick = close;
    ov.querySelector("#vu-rbac-cancel").onclick = close;
    ov.onclick = (e) => { if (e.target === ov) close(); };

    const listEl = ov.querySelector("#vu-rbac-list");
    const detailEl = ov.querySelector("#vu-rbac-detail");
    const dirtyEl = ov.querySelector("#vu-rbac-dirty");

    const markDirty = () => {
      hasUnsaved = true;
      if (dirtyEl) dirtyEl.style.display = "inline";
    };

    const renderModal = () => {
      listEl.innerHTML =
        `<div style="padding:2px 6px 6px;font-size:10px;font-weight:800;text-transform:uppercase;letter-spacing:.08em;color:var(--voith-muted);">Cargos da Hierarquia (N100 \u2013 N10)</div>` +
        RBAC_TIERS.map((t) => {
          const isAct = t.level === selectedLevel;
          const uCnt = usersByLevel(t.level).length;
          const pCnt = countPerms(t.level);
          return `<button type="button" data-sel-lvl="${t.level}" class="vu-rbac-role-btn ${isAct ? "is-active" : ""}">` +
            `<div style="display:flex;align-items:center;justify-content:space-between;gap:6px;">` +
              `<span style="display:inline-flex;align-items:center;gap:6px;min-width:0;">` +
                `<span style="padding:2px 6px;border-radius:6px;background:${t.bg};color:${t.fg};font-family:monospace;font-size:10px;font-weight:800;flex-shrink:0;">N${t.level}</span>` +
                `<strong style="font-size:12px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escHtml(t.label)}</strong>` +
              `</span>` +
            `</div>` +
            `<div style="display:flex;align-items:center;justify-content:space-between;font-size:10.5px;color:var(--voith-muted);padding-left:2px;">` +
              `<span>${pCnt}/8 permiss\u00f5es</span>` +
              (uCnt ? `<span style="padding:1px 6px;border-radius:999px;background:rgba(0,72,153,.12);color:#004899;font-weight:800;font-size:10px;">${uCnt} usu\u00e1rio${uCnt > 1 ? "s" : ""}</span>` : `<span>\u2014</span>`) +
            `</div>` +
          `</button>`;
        }).join("");

      listEl.querySelectorAll("[data-sel-lvl]").forEach((b) => {
        b.onclick = () => { selectedLevel = Number(b.getAttribute("data-sel-lvl")); renderModal(); };
      });

      const tier = RBAC_TIERS.find((x) => x.level === selectedLevel) || RBAC_TIERS[0];
      const perms = matrix[String(tier.level)] || DEFAULT_RBAC_MATRIX[String(tier.level)];
      const isRoot = tier.level === 100;
      const roleUsers = usersByLevel(tier.level);

      const usersChips = roleUsers.length
        ? roleUsers.map((u) => `<span style="display:inline-flex;align-items:center;gap:5px;padding:3px 9px;border-radius:999px;background:var(--voith-surface);border:1px solid var(--voith-border-strong);font-size:11px;font-weight:700;"><span>${escHtml(u.name)}</span><span style="font-family:monospace;color:var(--voith-muted);font-weight:500;">@${escHtml(u.username)}</span></span>`).join("")
        : `<span style="font-size:11.5px;color:var(--voith-muted);">Nenhum login atribu\u00eddo a este cargo ainda.</span>`;

      const presetsHtml = isRoot
        ? `<div style="padding:9px 12px;border-radius:10px;background:rgba(245,158,11,.12);border:1px solid rgba(245,158,11,.35);color:#b45309;font-size:11.5px;font-weight:700;">Cargo protegido: o Administrador de Painel (N100) mant\u00e9m todas as permiss\u00f5es sempre ativas para evitar bloqueio acidental.</div>`
        : `<div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">` +
            `<span style="font-size:10.5px;font-weight:800;text-transform:uppercase;color:var(--voith-muted);">Modelos r\u00e1pidos:</span>` +
            `<button type="button" data-preset="readonly" class="vu-pill" style="padding:3px 9px;font-size:11px;">Somente Consulta</button>` +
            `<button type="button" data-preset="field" class="vu-pill" style="padding:3px 9px;font-size:11px;">Opera\u00e7\u00e3o Campo</button>` +
            `<button type="button" data-preset="metrology" class="vu-pill" style="padding:3px 9px;font-size:11px;">Metrologia</button>` +
            `<button type="button" data-preset="full" class="vu-pill" style="padding:3px 9px;font-size:11px;">Gest\u00e3o Completa</button>` +
          `</div>`;

      const groupsHtml = RBAC_PERM_GROUPS.map((grp) =>
        `<div class="vu-rbac-group">` +
          `<div class="vu-rbac-group-hdr">${escHtml(grp.title)}</div>` +
          grp.items.map((it) => {
            const locked = isRoot || it.locked;
            const checked = Boolean(perms[it.id]);
            return `<label class="vu-rbac-perm-row ${locked ? "is-locked" : ""}">` +
              `<div style="min-width:0;">` +
                `<div style="font-size:12.5px;font-weight:700;color:var(--voith-text);">${escHtml(it.lbl)}</div>` +
                `<div style="font-size:11px;color:var(--voith-muted);margin-top:1px;">${escHtml(it.desc)}</div>` +
              `</div>` +
              `<span class="vu-switch">` +
                `<input type="checkbox" data-perm="${it.id}" ${checked ? "checked" : ""} ${locked ? "disabled" : ""}>` +
                `<span class="vu-switch-track"></span>` +
              `</span>` +
            `</label>`;
          }).join("") +
        `</div>`
      ).join("");

      detailEl.innerHTML =
        `<div class="vu-modal-box" style="padding:14px 16px;border-radius:14px;border:1px solid var(--voith-border);border-left:4px solid ${tier.color};background:var(--voith-surface-2);display:grid;gap:8px;">` +
          `<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">` +
            `<div style="display:flex;align-items:center;gap:8px;">` +
              `<span style="padding:3px 9px;border-radius:999px;background:${tier.bg};color:${tier.fg};font-family:monospace;font-size:11px;font-weight:800;">N${tier.level} \u2022 ${escHtml(tier.code)}</span>` +
              `<strong style="font-size:15px;">${escHtml(tier.label)}</strong>` +
            `</div>` +
            `<span style="font-size:11px;font-weight:700;color:var(--voith-muted);">${countPerms(tier.level)} de 8 ativas</span>` +
          `</div>` +
          `<div style="font-size:12px;color:var(--voith-muted);">${escHtml(tier.desc)}</div>` +
          `<div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;padding-top:4px;border-top:1px solid var(--voith-border);">` +
            `<span style="font-size:10.5px;font-weight:800;text-transform:uppercase;color:var(--voith-muted);">Logins neste cargo:</span>` +
            usersChips +
          `</div>` +
        `</div>` +
        presetsHtml +
        `<div style="display:grid;gap:11px;">${groupsHtml}</div>`;

      detailEl.querySelectorAll("input[data-perm]").forEach((chk) => {
        chk.onchange = () => {
          matrix[String(tier.level)][chk.getAttribute("data-perm")] = chk.checked;
          markDirty();
          renderModal();
        };
      });

      const presetMap = {
        readonly:  { view: true, ai: true,  custody: false, approve: false, lab: false, edit: false, import: false, del: false },
        field:     { view: true, ai: true,  custody: true,  approve: false, lab: false, edit: false, import: false, del: false },
        metrology: { view: true, ai: true,  custody: true,  approve: true,  lab: true,  edit: true,  import: true,  del: false },
        full:      { view: true, ai: true,  custody: true,  approve: true,  lab: true,  edit: true,  import: true,  del: true  }
      };
      detailEl.querySelectorAll("[data-preset]").forEach((btn) => {
        btn.onclick = () => {
          const p = presetMap[btn.getAttribute("data-preset")];
          if (!p) return;
          matrix[String(tier.level)] = Object.assign({}, p);
          markDirty();
          renderModal();
        };
      });
    };

    ov.querySelector("#vu-rbac-reset").onclick = () => {
      Object.assign(matrix, JSON.parse(JSON.stringify(DEFAULT_RBAC_MATRIX)));
      markDirty();
      renderModal();
      toast("Padr\u00e3o restaurado. Clique em Salvar para enviar \u00e0 nuvem.", "info");
    };

    ov.querySelector("#vu-rbac-save").onclick = async () => {
      const btn = ov.querySelector("#vu-rbac-save");
      btn.disabled = true;
      btn.textContent = "Salvando...";
      const res = await saveRbacMatrixToCloud(matrix);
      btn.disabled = false;
      btn.textContent = "Salvar Permiss\u00f5es na Nuvem";
      if (res.ok) {
        hasUnsaved = false;
        if (dirtyEl) dirtyEl.style.display = "none";
        const pill = ov.querySelector("#vu-rbac-sync-pill");
        if (pill) pill.textContent = "Sincronizado na nuvem";
        toast("\u2713 Permiss\u00f5es salvas e sincronizadas para todos os aparelhos!", "success");
        close();
      } else {
        toast("Salvo localmente (nuvem: " + res.error + ").", "warn");
      }
    };

    renderModal();
  };
const mountRbacInline = async (containerEl) => {
    if (!containerEl) return;
    injectRbacStyles();
    containerEl.innerHTML = `<div style="padding:18px;text-align:center;color:var(--voith-muted);">Carregando matriz de permissões...</div>`;
    await loadRbacMatrixFromCloud();
    const matrix = loadRbacPolicy();
    const users = await fetchUsersWithHierarchy();
    let selectedLevel = 85;
    let hasUnsaved = false;

    const usersByLevel = (lvl) => users.filter((u) => Number(u.level) === Number(lvl));
    const countPerms = (lvl) => Object.values(matrix[String(lvl)] || {}).filter(Boolean).length;

    containerEl.innerHTML =
     `<div class="vu-rbac-grid vu-rbac-inline">` +
        `<div class="vu-rbac-list" data-in-list></div>` +
        `<div class="vu-rbac-detail" data-in-detail></div>` +
      `</div>` +
      `<div class="vh-card-foot">` +
        `<div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">` +
          `<button type="button" data-in-reset class="vu-btn-sm">Restaurar Padr\u00e3o</button>` +
          `<span data-in-dirty style="font-size:11px;font-weight:700;color:#d97706;display:none;">\u25cf Altera\u00e7\u00f5es n\u00e3o salvas</span>` +
        `</div>` +
        `<button type="button" data-in-save style="padding:8px 16px;border-radius:9px;border:none;background:linear-gradient(90deg,#002466,#004899);color:#fff;font-weight:800;font-size:12px;cursor:pointer;">Salvar Permiss\u00f5es na Nuvem</button>` +
      `</div>`;

    const listEl = containerEl.querySelector("[data-in-list]");
    const detailEl = containerEl.querySelector("[data-in-detail]");
    const dirtyEl = containerEl.querySelector("[data-in-dirty]");

    const markDirty = () => { hasUnsaved = true; if (dirtyEl) dirtyEl.style.display = "inline"; };

    const draw = () => {
      listEl.innerHTML = RBAC_TIERS.map((t) => {
        const isAct = t.level === selectedLevel;
        const uCnt = usersByLevel(t.level).length;
        return `<button type="button" data-sel-lvl="${t.level}" class="vu-rbac-role-btn ${isAct ? "is-active" : ""}">` +
          `<div style="display:flex;align-items:center;gap:6px;"><span style="padding:2px 6px;border-radius:6px;background:${t.bg};color:${t.fg};font-family:monospace;font-size:10px;font-weight:800;flex-shrink:0;">N${t.level}</span><strong style="font-size:11.5px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escHtml(t.label)}</strong></div>` +
          `<div style="display:flex;justify-content:space-between;font-size:10px;color:var(--voith-muted);"><span>${countPerms(t.level)}/8 ativas</span>${uCnt ? `<span style="color:#004899;font-weight:800;">${uCnt} login${uCnt > 1 ? "s" : ""}</span>` : `<span>\u2014</span>`}</div>` +
        `</button>`;
      }).join("");
      listEl.querySelectorAll("[data-sel-lvl]").forEach((b) => {
        b.onclick = () => { selectedLevel = Number(b.getAttribute("data-sel-lvl")); draw(); };
      });

      const tier = RBAC_TIERS.find((x) => x.level === selectedLevel) || RBAC_TIERS[0];
      const perms = matrix[String(tier.level)] || DEFAULT_RBAC_MATRIX[String(tier.level)];
      const isRoot = tier.level === 100;
      const roleUsers = usersByLevel(tier.level);
      const usersChips = roleUsers.length
        ? roleUsers.map((u) => `<span style="display:inline-flex;align-items:center;gap:5px;padding:2px 8px;border-radius:999px;background:var(--voith-surface);border:1px solid var(--voith-border-strong);font-size:11px;font-weight:700;">${escHtml(u.name)} <span style="font-family:monospace;color:var(--voith-muted);font-weight:500;">@${escHtml(u.username)}</span></span>`).join("")
        : `<span style="font-size:11px;color:var(--voith-muted);">Nenhum login neste cargo.</span>`;

      const presetsHtml = isRoot
        ? `<div style="padding:8px 11px;border-radius:9px;background:rgba(245,158,11,.12);border:1px solid rgba(245,158,11,.35);color:#b45309;font-size:11px;font-weight:700;">Administrador (N100) mant\u00e9m todas as permiss\u00f5es protegidas.</div>`
        : `<div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;"><span style="font-size:10px;font-weight:800;text-transform:uppercase;color:var(--voith-muted);">Modelos:</span>` +
          `<button type="button" data-preset="readonly" class="vu-pill" style="padding:3px 8px;font-size:10.5px;">Consulta</button>` +
          `<button type="button" data-preset="field" class="vu-pill" style="padding:3px 8px;font-size:10.5px;">Campo</button>` +
          `<button type="button" data-preset="metrology" class="vu-pill" style="padding:3px 8px;font-size:10.5px;">Metrologia</button>` +
          `<button type="button" data-preset="full" class="vu-pill" style="padding:3px 8px;font-size:10.5px;">Gest\u00e3o</button></div>`;

      detailEl.innerHTML =
        `<div class="vu-modal-box" style="padding:11px 13px;border-radius:11px;border:1px solid var(--voith-border);border-left:4px solid ${tier.color};background:var(--voith-surface-2);display:grid;gap:6px;">` +
          `<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;"><span style="font-weight:800;font-size:13px;">N${tier.level} \u2022 ${escHtml(tier.label)}</span><span style="font-size:10.5px;color:var(--voith-muted);">${countPerms(tier.level)}/8 ativas</span></div>` +
          `<div style="display:flex;align-items:center;gap:5px;flex-wrap:wrap;">${usersChips}</div>` +
        `</div>` +
        presetsHtml +
        `<div style="display:grid;gap:9px;">${RBAC_PERM_GROUPS.map((grp) =>
          `<div class="vu-rbac-group"><div class="vu-rbac-group-hdr">${escHtml(grp.title)}</div>` +
          grp.items.map((it) => {
            const locked = isRoot || it.locked;
            return `<label class="vu-rbac-perm-row ${locked ? "is-locked" : ""}"><div><div style="font-size:12px;font-weight:700;">${escHtml(it.lbl)}</div><div style="font-size:10.5px;color:var(--voith-muted);">${escHtml(it.desc)}</div></div><span class="vu-switch"><input type="checkbox" data-perm="${it.id}" ${perms[it.id] ? "checked" : ""} ${locked ? "disabled" : ""}><span class="vu-switch-track"></span></span></label>`;
          }).join("") + `</div>`
        ).join("")}</div>`;

      detailEl.querySelectorAll("input[data-perm]").forEach((chk) => {
        chk.onchange = () => { matrix[String(tier.level)][chk.getAttribute("data-perm")] = chk.checked; markDirty(); draw(); };
      });
      const pMap = {
        readonly:  { view: true, ai: true,  custody: false, approve: false, lab: false, edit: false, import: false, del: false },
        field:     { view: true, ai: true,  custody: true,  approve: false, lab: false, edit: false, import: false, del: false },
        metrology: { view: true, ai: true,  custody: true,  approve: true,  lab: true,  edit: true,  import: true,  del: false },
        full:      { view: true, ai: true,  custody: true,  approve: true,  lab: true,  edit: true,  import: true,  del: true  }
      };
      detailEl.querySelectorAll("[data-preset]").forEach((btn) => {
        btn.onclick = () => { matrix[String(tier.level)] = Object.assign({}, pMap[btn.getAttribute("data-preset")]); markDirty(); draw(); };
      });
    };

    containerEl.querySelector("[data-in-reset]").onclick = () => {
      Object.assign(matrix, JSON.parse(JSON.stringify(DEFAULT_RBAC_MATRIX)));
      markDirty(); draw();
      toast("Padr\u00e3o restaurado. Clique em Salvar Permiss\u00f5es na Nuvem.", "info");
    };
    containerEl.querySelector("[data-in-save]").onclick = async (ev) => {
      const btn = ev.currentTarget;
      btn.disabled = true; btn.textContent = "Salvando...";
      const res = await saveRbacMatrixToCloud(matrix);
      btn.disabled = false; btn.textContent = "Salvar Permiss\u00f5es na Nuvem";
      if (res.ok) { hasUnsaved = false; if (dirtyEl) dirtyEl.style.display = "none"; toast("\u2713 Permiss\u00f5es salvas na nuvem!", "success"); }
      else toast("Erro ao salvar na nuvem: " + res.error, "warn");
    };

    draw();
  };

  // Carrega a matriz da nuvem e aplica automaticamente na sessão atual
  setTimeout(() => {
    applyRbacToCurrentSession();
    loadRbacMatrixFromCloud();
  }, 900);
  if (typeof window.applyAuthBodyClasses === "function" && !window.applyAuthBodyClasses.__vuRbacHooked) {
    const origAuthFn = window.applyAuthBodyClasses;
    window.applyAuthBodyClasses = function () {
      const out = origAuthFn.apply(this, arguments);
      applyRbacToCurrentSession();
      return out;
    };
    window.applyAuthBodyClasses.__vuRbacHooked = true;
  }

  const applyAdminSidebarLayout = () => {
    const modal = document.getElementById("adminUsersModal");
    if (!modal || modal.classList.contains("hidden")) return;
    modal.style.zIndex = "2147482850";
    const otaPane = document.getElementById("admPaneOta");
    if (!otaPane) return;

    const card = otaPane.closest(".bg-white, .rounded-2xl, .rounded-xl, [class*='max-w-']") || modal.firstElementChild;
    if (!card || card.dataset.vuAdmSideReady === "1") return;

    const tabBtn = Array.from(card.querySelectorAll("button")).find((b) => /ota\s*&\s*telemetria/i.test(b.textContent || ""));
    if (!tabBtn) return;

    const anc = new Set();
    let p = tabBtn.parentElement;
    while (p && p !== modal) { anc.add(p); p = p.parentElement; }
    let common = otaPane.parentElement;
    while (common && !anc.has(common) && common !== modal) common = common.parentElement;
    if (!common || common === modal) return;

    let tabBar = tabBtn;
    while (tabBar.parentElement && tabBar.parentElement !== common) tabBar = tabBar.parentElement;
    if (!tabBar || tabBar.parentElement !== common) return;

    const paneNodes = Array.from(common.children).filter((ch) =>
      ch !== tabBar && (
        (ch.id && ch.id.startsWith("admPane")) ||
        Boolean(ch.querySelector && ch.querySelector("[id^='admPane']"))
      )
    );
    if (!paneNodes.length) return;

    const wrap = document.createElement("div");
    wrap.className = "vu-adm-side-layout";
    common.insertBefore(wrap, tabBar);
    wrap.appendChild(tabBar);
    tabBar.classList.add("vu-adm-side-nav");

    if (paneNodes.length === 1 && !paneNodes[0].id?.startsWith("admPane")) {
      paneNodes[0].classList.add("vu-adm-side-body");
      wrap.appendChild(paneNodes[0]);
    } else {
      const bodyWrap = document.createElement("div");
      bodyWrap.className = "vu-adm-side-body";
      paneNodes.forEach((n) => bodyWrap.appendChild(n));
      wrap.appendChild(bodyWrap);
    }

    card.classList.add("vu-adm-side-card");
    card.dataset.vuAdmSideReady = "1";
  };

  const vuModalStack = [];
  let vuIgnorePopUntil = 0;
  let vuLastBackTs = 0;

  const isMobileTouchDevice = () => {
    try {
      const ua = navigator.userAgent || "";
      const mobileUa = /Android|iPhone|iPad|iPod|Mobile|Windows Phone/i.test(ua);
      const coarse = Boolean(window.matchMedia && window.matchMedia("(pointer: coarse)").matches);
      return mobileUa || (coarse && window.innerWidth <= 1024);
    } catch (_) { return false; }
  };

  const getOpenVuModals = () =>
    Array.from(document.querySelectorAll("[id^='vu-'][id$='-modal']")).filter((el) => el.isConnected);

  const attachEdgeSwipeClose = (ov) => {
    if (!ov || !isMobileTouchDevice() || ov.dataset.vuSwipeReady === "1") return;
    ov.dataset.vuSwipeReady = "1";
    let sx = 0, sy = 0, fromEdge = false;
    ov.addEventListener("touchstart", (e) => {
      if (!e.touches || e.touches.length !== 1) return;
      sx = e.touches[0].clientX;
      sy = e.touches[0].clientY;
      fromEdge = sx <= 38 || sx >= window.innerWidth - 38;
    }, { passive: true });
    ov.addEventListener("touchend", (e) => {
      if (!fromEdge || !e.changedTouches || !e.changedTouches.length) return;
      const dx = e.changedTouches[0].clientX - sx;
      const dy = Math.abs(e.changedTouches[0].clientY - sy);
      if (Math.abs(dx) >= 65 && dy < 75) {
        if (typeof ov._vuClose === "function") ov._vuClose();
        else {
          const id = ov.id;
          ov.remove();
          popVuModalHistory(id);
        }
      }
      fromEdge = false;
    }, { passive: true });
  };

  const pushVuModalHistory = (modalId, ov) => {
    if (!isMobileTouchDevice()) return;
    if (ov) attachEdgeSwipeClose(ov);
    if (!vuModalStack.includes(modalId)) vuModalStack.push(modalId);
    try {
      const base = window.location.href.split("#")[0];
      const tag = "#vu-m-" + String(modalId || "modal").replace(/[^a-z0-9]/gi, "");
      if (window.location.hash.startsWith("#vu-m-") && vuModalStack.length === 1) {
        window.history.replaceState({ vuModal: modalId }, "", base + tag);
      } else {
        window.history.pushState({ vuModal: modalId }, "", base + tag);
      }
    } catch (_) {}
  };

  const popVuModalHistory = (modalId, opts = {}) => {
    const idx = vuModalStack.lastIndexOf(modalId);
    if (idx !== -1) vuModalStack.splice(idx, 1);
    if (!isMobileTouchDevice()) return;
    if (!opts.fromBack && !opts.keepHash && window.location.hash.startsWith("#vu-m-")) {
      vuIgnorePopUntil = Date.now() + 600;
      try { window.history.back(); } catch (_) {}
    }
  };

  const closeTopVuModalFromBack = (ev) => {
    const now = Date.now();
    if (now < vuIgnorePopUntil) {
      if (ev && typeof ev.stopImmediatePropagation === "function") ev.stopImmediatePropagation();
      return;
    }
    if (now - vuLastBackTs < 120) return;
    const list = getOpenVuModals();
    const top = list[list.length - 1];
    if (!top) return;
    vuLastBackTs = now;
    if (typeof top._vuClose === "function") {
      top._vuClose({ fromBack: true });
    } else {
      const id = top.id;
      top.remove();
      popVuModalHistory(id, { fromBack: true });
    }
    if (ev && typeof ev.stopImmediatePropagation === "function") ev.stopImmediatePropagation();
  };

  const initMobileBackGesture = () => {
    if (window.__vuMobileBackReady) return;
    window.__vuMobileBackReady = true;

    // No PC, oculta qualquer aviso "Deslize Voltar novamente para sair" caso disparado pelo app principal
    if (!isMobileTouchDevice()) {
      const hideBackExitToastOnDesktop = (node) => {
        if (!node || node.nodeType !== 1 || node.tagName === "TR" || node.tagName === "TD") return;
        if (node.children && node.children.length > 5) return;
        const txt = String(node.textContent || "");
        if (/deslize\s+voltar\s+novamente\s+para\s+sair/i.test(txt)) {
          node.style.display = "none";
        }
      };
      const pcGuard = new MutationObserver((muts) => {
        for (let i = 0; i < muts.length; i++) {
          const m = muts[i];
          if (m.type === "childList") {
            for (let j = 0; j < m.addedNodes.length; j++) hideBackExitToastOnDesktop(m.addedNodes[j]);
          } else {
            hideBackExitToastOnDesktop(m.target);
          }
        }
      });
      pcGuard.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["class", "style"] });
      return;
    }

    window.addEventListener("popstate", closeTopVuModalFromBack, true);
    window.addEventListener("hashchange", closeTopVuModalFromBack, true);

    document.addEventListener("backbutton", (ev) => {
      if (getOpenVuModals().length > 0) {
        ev.preventDefault();
        closeTopVuModalFromBack(ev);
      }
    }, true);

    try {
      const capApp = window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.App;
      if (capApp && typeof capApp.addListener === "function") {
        capApp.addListener("backButton", () => {
          if (getOpenVuModals().length > 0) closeTopVuModalFromBack();
        });
      }
    } catch (_) {}
  };
  const boot = () => {
    injectStyles();
    hookSoftDelete();
    initMobileBackGesture();
    installFuzzySearch();
    FleetStore.sync(true);
    schedulePass();
    setTimeout(() => syncExtraMetaWithCloud(false), 1500);
    initAutoUpdater();

    const obs = new MutationObserver((muts) => {
      for (let i = 0; i < muts.length; i++) {
        const t = muts[i].target;
        if (!t || t.nodeType !== 1) continue;
        if ((t.id && (t.id.startsWith("vu-") || t.id === "inventoryTableBody" || t.id === "inventoryCardsWrap" || t.id === "vpToastContainer" || t.id === "vp-full-bkp-progress" || t.id === "vpFactoryMapWrap"))) continue;
        if (t.closest && t.closest("[id^='vu-'], #inventoryTableBody, #inventoryCardsWrap, #vpToastContainer")) continue;
        schedulePass();
        break;
      }
    });
    obs.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["class", "data-hidden", "hidden"] });

    let rangeTimer = null;
    document.addEventListener("input", (ev) => {
      if (ev.target && ev.target.id === "invSearchInput") {
        clearTimeout(rangeTimer);
        rangeTimer = setTimeout(() => handleSmartRangeSearch(ev.target), 180);
      }
    }, true);

    document.addEventListener("change", (ev) => {
      if (ev.target && ev.target.id === "custStatusSel") renderCustodyReturnValidityUI();
    }, true);

    let clickPassTimer = null;
    document.addEventListener("click", (ev) => {
      if (ddBox && ddBox.style.display !== "none" && !ddBox.contains(ev.target) && ev.target !== ddAnchor) closeDd();
      if (clickPassTimer) clearTimeout(clickPassTimer);
      clickPassTimer = setTimeout(function () { clickPassTimer = null; schedulePass(); }, 100);
    }, true);

    document.addEventListener("keydown", (ev) => {
      if (ev.key === "Escape") {
        if (ddBox && ddBox.style.display !== "none") { closeDd(); return; }
        const top = Array.from(document.querySelectorAll("[id^='vu-'][id$='-modal']")).pop();
        if (top) {
          if (typeof top._vuClose === "function") top._vuClose();
          else top.remove();
          ev.preventDefault();
        }
        return;
      }
      if (!ev.altKey || ev.ctrlKey || ev.metaKey) return;
      const act = document.activeElement;
      if (act && ["INPUT", "TEXTAREA", "SELECT"].includes(act.tagName)) return;
      const k = String(ev.key || "").toLowerCase();
      const deny = (msg) => { ev.preventDefault(); toast(msg || "Seu cargo não possui permissão para esta ação.", "warn"); };
      if (k === "a") { if (!hasRbacPerm("ai")) return deny(); ev.preventDefault(); openAiCopilotModal("general"); }
      else if (k === "n" && typeof window.openInspectorModal === "function") { if (!hasRbacPerm("edit")) return deny(); ev.preventDefault(); window.openInspectorModal(-1); }
      else if (k === "i") { if (!hasRbacPerm("import")) return deny(); ev.preventDefault(); openImporterModal("inventory"); }
      else if (k === "s") { ev.preventDefault(); openSanitationModal(); }
      else if (k === "c" && typeof window.openBatchCustody === "function") { if (!hasRbacPerm("custody")) return deny(); ev.preventDefault(); window.openBatchCustody(); }
      else if (k === "h") { ev.preventDefault(); toast("Atalhos: Alt+A (Voith IA) | Alt+N (Novo) | Alt+I (Ler Imagem) | Alt+S (Saneamento) | Esc (Fechar)", "info", 5500); }
    }, true);
  };

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot, { once: true });
  else boot();

  /* ==================== 13. API PÚBLICA COMPATÍVEL ==================== */
  window.VoithCore = { __v61: true, fleet: FleetStore, clearLocalCacheSafely, getIdbStats };
 window.VoithUpgrade = Object.assign({}, window.VoithUpgrade || {}, {
    init: () => { FleetStore.sync(true); installFuzzySearch(); schedulePass(); },
    loadSessionProfile: () => { applyRbacToCurrentSession(); schedulePass(); },
    setPendingMutations: (c) => { hostPendingMutations = Number(c || 0); updateCloudPill(false); },
    openRbacAdminModal,
    mountRbacInline,
    hasPerm: hasRbacPerm,
    reloadRbac: loadRbacMatrixFromCloud,
    openAiCopilotModal,
    openAppDownloadModal,
    checkForUpdates: checkAppUpdates,
    openImageImportModal: openImporterModal,
    openSanitationModal,
    openTrashModal,
    openBatchEditModal,
    openSubstituteModal,
    pushTimelineEvent,
    showToast: toast
  });
})();
