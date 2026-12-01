/* VOITH_UPGRADE_SUITE_V5_CORE */
(() => {
  "use strict";

  if (window.VoithCore && window.VoithCore.__v5) return;

  const SCRIPT_EL = document.currentScript || document.querySelector('script[src*="voith-upgrade-suite"]');
  const BASE_MODULE_URL = SCRIPT_EL && SCRIPT_EL.src ? new URL(".", SCRIPT_EL.src).href : new URL("./modules/", window.location.href).href;

  /* -------------------- 1. UTILITARIOS CENTRALIZADOS (SEM DUPLICACAO) -------------------- */
  const norm = (s) => String(s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();
  const compact = (s) => norm(s).replace(/[^a-z0-9]/g, "");
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const escHtml = (s) => String(s || "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

  // Checagem O(1) sem forced reflow (zero Layout Thrashing)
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
    const parts = [el.id, el.name, el.placeholder, el.getAttribute("aria-label"), el.dataset.vuOrigList];
    if (el.id) {
      const lbl = document.querySelector(`label[for="${el.id}"]`);
      if (lbl) parts.push(lbl.textContent);
    }
    const closestLbl = el.closest("label");
    if (closestLbl) parts.push(closestLbl.textContent);
    if (el.previousElementSibling && String(el.previousElementSibling.textContent || "").length < 70) {
      parts.push(el.previousElementSibling.textContent);
    }
    if (el.parentElement) {
      const sib = el.parentElement.querySelector("label, span, p");
      if (sib && sib !== el && String(sib.textContent || "").length < 70) parts.push(sib.textContent);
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
        curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      }
      const tmp = prev; prev = curr; curr = tmp;
    }
    return prev[n];
  };

  const similarity = (a, b) => {
    const maxL = Math.max(a.length, b.length);
    return maxL ? 1 - levenshtein(a, b) / maxL : 1;
  };

  const parseDateInfo = (raw) => {
    if (raw == null || raw === "") return { valid: false, exempt: false, str: "", ym: "", date: null, daysLeft: null };
    if (raw instanceof Date && !isNaN(raw.getTime())) {
      return parseDateInfo(`${String(raw.getDate()).padStart(2, "0")}/${String(raw.getMonth() + 1).padStart(2, "0")}/${raw.getFullYear()}`);
    }
    if (typeof raw === "number" && Number.isFinite(raw)) {
      if (raw > 1e11) return parseDateInfo(new Date(raw));
      if (raw >= 30000 && raw <= 75000) return parseDateInfo(new Date(Date.UTC(1899, 11, 30) + Math.round(raw) * 86400000));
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
    else if ((hit = s.match(/^(\d{1,2})[\/.-](\d{4})$/))) { m = Number(hit[1]); y = Number(hit[2]); d = new Date(y, m, 0).getDate(); }
    if (!hit || m < 1 || m > 12 || d < 1 || d > 31 || y < 2000 || y > 2100) {
      return { valid: false, exempt: false, str: s, ym: "", date: null, daysLeft: null };
    }
    const dt = new Date(y, m - 1, d, 23, 59, 59);
    if (dt.getFullYear() !== y || dt.getMonth() !== m - 1 || dt.getDate() !== d) {
      return { valid: false, exempt: false, str: s, ym: "", date: null, daysLeft: null };
    }
    const today = new Date(); today.setHours(0, 0, 0, 0);
    const daysLeft = Math.floor((dt.getTime() - today.getTime()) / 86400000);
    const br = `${String(d).padStart(2, "0")}/${String(m).padStart(2, "0")}/${y}`;
    return { valid: true, exempt: false, str: br, ym: `${y}-${String(m).padStart(2, "0")}`, date: dt, daysLeft };
  };

  const addMonthsToDateBR = (months, baseDate = new Date()) => {
    const dt = new Date(baseDate.getFullYear(), baseDate.getMonth() + months, baseDate.getDate());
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

  const isMeaningfulRange = (val) => {
    if (val == null) return false;
    const s = String(val).trim();
    if (!s || /^(n\/a|na|s\/f|sem faixa|nao informad[oa]|indefinid[oa]|nenhum[a]?|null|undefined|-+|_+)$/.test(norm(s))) return false;
    return /[a-zA-Z0-9]/.test(s.replace(/[-–—~\s/|.:,;]+/g, ""));
  };

  const parseRange = (ini, fim, faixaRaw) => {
    const iS = ini == null ? "" : String(ini).trim();
    const fS = fim == null ? "" : String(fim).trim();
    const rS = faixaRaw == null ? "" : String(faixaRaw).trim();
    const display = (isMeaningfulRange(iS) && isMeaningfulRange(fS)) ? `${iS} ~ ${fS}` : (isMeaningfulRange(iS) ? iS : (isMeaningfulRange(fS) ? fS : (isMeaningfulRange(rS) ? rS : "")));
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
      stack.style.cssText = "position:fixed;bottom:20px;left:50%;transform:translateX(-50%);z-index:2147483350;display:flex;flex-direction:column;gap:8px;align-items:center;pointer-events:none;max-width:92vw;font-family:Inter,system-ui,-apple-system,sans-serif;";
      document.body.appendChild(stack);
    }
    const item = document.createElement("div");
    item.style.cssText = `background:${pal.bg};color:${pal.col};border:1px solid ${pal.bd};border-radius:11px;padding:9px 15px;font-size:12.5px;font-weight:700;box-shadow:0 14px 36px rgba(0,0,0,.42);pointer-events:auto;display:flex;align-items:center;gap:10px;animation:vuPopIn .18s ease-out;`;
    item.innerHTML = `<span>${escHtml(msg)}</span><button type="button" style="border:none;background:transparent;color:inherit;opacity:.75;font-size:15px;line-height:1;cursor:pointer;padding:0;">&times;</button>`;
    item.querySelector("button").onclick = () => item.remove();
    stack.appendChild(item);
    setTimeout(() => { if (item && item.isConnected) item.remove(); }, duration);
  };

  if (!window.__vuStyledAlertV5) {
    window.__vuStyledAlertV5 = true;
    window.alert = (msg) => {
      const txt = String(msg == null ? "" : msg).trim();
      if (!txt) return;
      toast(txt, /erro|falha|inval|bloquead/i.test(norm(txt)) ? "error" : (/sucesso|salvo|concluido|copiado/i.test(norm(txt)) ? "success" : "info"), 4200);
    };
  }

  /* -------------------- 2. INDEXEDDB (SWR COM TTL 24H + FILA OFFLINE) -------------------- */
  const IDB_NAME = "voith_metrologia_engine_v5";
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

  const pruneExpiredSwr = async () => {
    const all = await idbOp(STORE_SWR, "readonly", (s) => s.getAll());
    if (!Array.isArray(all)) return;
    const cutoff = Date.now() - SWR_TTL_MS;
    for (let i = 0; i < all.length; i++) {
      if (all[i] && all[i].ts && all[i].ts < cutoff) {
        await idbOp(STORE_SWR, "readwrite", (s) => s.delete(all[i].url));
      }
    }
  };
  setTimeout(pruneExpiredSwr, 4000);

  /* -------------------- 3. FLEETSTORE UNICO (PRE-NORMALIZADO EM RAM) -------------------- */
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
    { id: "espessura", label: "Medidor de Espessura", re: /espessura/i },
    { id: "camada", label: "Medidor de Camada", re: /camada/i },
    { id: "brilho", label: "Medidor de Brilho", re: /brilho/i },
    { id: "balanca", label: "Balan\u00e7a", re: /balanca/i },
    { id: "bloco", label: "Bloco Padr\u00e3o", re: /\bbloco\b/i },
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
    raw: [],
    list: [],
    map: new Map(),
    dupGroups: new Map(),
    custody: [],
    custodyCodes: new Set(),
    lab: [],
    labCodes: new Set(),
    buckets: { local: [], setor: [], resp: [], desc: [], cc: [] },
    version: 0,

    ingest(rawArr) {
      if (!Array.isArray(rawArr) || !rawArr.length) return;
      const map = new Map();
      const dupGroups = new Map();
      const rawItems = [];
      const bLocal = new Set(), bSetor = new Set(), bResp = new Set(), bDesc = new Set(), bCc = new Set();

      for (let i = 0; i < rawArr.length; i++) {
        const o = rawArr[i];
        if (!o || typeof o !== "object" || Array.isArray(o)) continue;
        let rawCode = o.code || o.codigo || o.cod || o.tag || o.patrimonio || o.instrument_code || "";
        if (!rawCode && typeof o.id === "string" && /^[A-Z]{1,4}[-]?\d{4,8}[A-Z0-9-]*$/i.test(o.id.trim())) rawCode = o.id;
        const code = String(rawCode || "").trim().toUpperCase();
        if (!code || code.length < 3 || code.length > 32) continue;

        const statusRaw = String(o.status || o.situacao || "").trim();
        const stN = norm(statusRaw);
        if (o.deleted === true || o.isLost === true || o.lost === true) continue;
        if (stN === "perdido" || stN === "desativado" || stN === "baixado") continue;

        const desc = String(o.desc || o.descricao || o.description || o.name || o.instrumento || o.equipamento || o.nome || o.tipo || "").trim();
        const setor = String(o.setor || o.sector || o.setor_oficial || o.sec || o.area || "").trim();
        const local = String(o.local || o.loc || o.localizacao || o.location || o.armario || o.posse || "").trim();
        const resp = String(o.responsavel || o.responsible || o.resp || o.tecnico || o.owner || o.holder || "").trim();
        const cc = String(o.cc || o.c_custo || o.centro_custo || o.centroCusto || "").trim();
        const obs = String(o.obs || o.observacao || o.observacoes || o.notes || "").trim();

        let dateVal = o.validade || o.val || o.next_cal || o.nextCal || o.proxima_calibracao || o.prox_calibracao || o.cal || o.dueDate || o.vencimento || "";
        if (!dateVal) {
          const ks = Object.keys(o);
          for (let k = 0; k < ks.length; k++) {
            const v = o[ks[k]];
            if (typeof v === "string" && /^\s*(\d{1,2}[\/.-]\d{1,2}[\/.-]\d{4}|\d{4}-\d{2}-\d{2})/.test(v) && !/creat|updat|ultim|last/i.test(ks[k])) {
              dateVal = v.trim();
              break;
            }
          }
        }

        const fIni = o.faixa_min ?? o.faixaMin ?? o.faixa_inicial ?? o.min ?? "";
        const fFim = o.faixa_max ?? o.faixaMax ?? o.faixa_final ?? o.max ?? "";
        const fRaw = o.faixa || o.range || o.capacidade || o.escala || "";
        const range = parseRange(fIni, fFim, fRaw);
        const dateInfo = parseDateInfo(dateVal);
        const typeInfo = classifyType(desc);

        const item = {
          code, desc, setor, local, resp, cc, obs, statusRaw,
          validade: dateInfo.str || String(dateVal || "").trim(),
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

        rawItems.push(item);
        if (!dupGroups.has(code)) dupGroups.set(code, []);
        dupGroups.get(code).push(item);
        if (!map.has(code)) map.set(code, item);

        if (local && local !== "-" && norm(local) !== "sem local") bLocal.add(local);
        if (setor && setor !== "-") bSetor.add(setor);
        if (resp && resp !== "-") bResp.add(resp);
        if (desc) bDesc.add(desc);
        if (cc) bCc.add(cc);

        const stFull = norm(statusRaw + " " + local);
        if (/(em posse|cautela|emprestad)/.test(stFull)) this.custodyCodes.add(code);
        if (/(aguardando|laborat|calib.*ext|reparo|manutenc)/.test(stFull)) this.labCodes.add(code);
      }

      if (map.size > 0) {
        this.raw = rawItems;
        this.map = map;
        this.dupGroups = dupGroups;
        this.list = Array.from(map.values()).sort((a, b) => a.code.localeCompare(b.code));
        this.buckets = {
          local: Array.from(bLocal).sort(),
          setor: Array.from(bSetor).sort(),
          resp: Array.from(bResp).sort(),
          desc: Array.from(bDesc).sort(),
          cc: Array.from(bCc).sort()
        };
        this.version++;
      }
    },

    ingestCustody(arr) {
      if (!Array.isArray(arr)) return;
      this.custody = arr;
      this.custodyCodes.clear();
      arr.forEach((o) => {
        if (!o || typeof o !== "object") return;
        const c = String(o.code || o.codigo || o.instrument_code || o.tag || "").trim().toUpperCase();
        const ret = Boolean(o.returned || o.devolvido || o.return_date || o.data_retorno || norm(o.status).includes("devolv"));
        if (c && !ret) this.custodyCodes.add(c);
      });
      this.version++;
    },

    ingestLab(arr) {
      if (!Array.isArray(arr)) return;
      this.lab = arr;
      this.labCodes.clear();
      arr.forEach((o) => {
        if (!o || typeof o !== "object") return;
        const c = String(o.code || o.codigo || o.instrument_code || o.tag || "").trim().toUpperCase();
        const ret = Boolean(o.returned || o.devolvido || o.return_date || o.data_retorno || norm(o.status).includes("devolv"));
        if (c && !ret) this.labCodes.add(c);
      });
      this.version++;
    },

    bootstrapFromMemory() {
      const candidates = [window.instruments, window.ITEMS, window.allInstruments, window.DATA, window.state && window.state.instruments];
      for (let i = 0; i < candidates.length; i++) {
        if (Array.isArray(candidates[i]) && candidates[i].length >= 5) {
          this.ingest(candidates[i]);
          if (this.list.length >= 5) return;
        }
      }
      // Leitura seletiva apenas da chave principal do app no localStorage
      try {
        for (let i = 0; i < localStorage.length; i++) {
          const k = localStorage.key(i) || "";
          if (!/voith.*(inst|data|state|db|frota|items)/i.test(k)) continue;
          const raw = localStorage.getItem(k);
          if (!raw || raw.length < 80) continue;
          const p = JSON.parse(raw);
          const arr = Array.isArray(p) ? p : (p && (p.instruments || p.items || p.data));
          if (Array.isArray(arr) && arr.length >= 5) { this.ingest(arr); break; }
        }
      } catch (_) {}
    }
  };

  /* -------------------- 4. FETCH UNIFICADO + SWR + FILA OFFLINE + SYNC METADADOS -------------------- */
  let cloudCfg = null;
  let metaSyncDisabled = false;
  let inFlightWrites = 0;
  let pendingQueueCount = 0;
  let flushingQueue = false;
  let lastWriteTs = 0;
  const bootTime = Date.now();
  const nativeFetch = typeof window.fetch === "function" ? window.fetch.bind(window) : null;

  const updateCloudPill = (justFinished = false) => {
    let pill = document.getElementById("vu-cloud-sync-pill");
    const hasBatch = Boolean(document.querySelector("#vu-batch-progress"));

    if (pendingQueueCount > 0) {
      if (!pill) {
        pill = document.createElement("button");
        pill.type = "button";
        pill.id = "vu-cloud-sync-pill";
        document.body.appendChild(pill);
      }
      const isOff = !navigator.onLine;
      pill.style.cssText = `position:fixed;top:12px;right:14px;z-index:2147483340;padding:7px 13px;border-radius:999px;background:${isOff ? "#78350f" : "#92400e"};color:#fef3c7;border:1px solid #fbbf24;font-size:11.5px;font-weight:800;font-family:Inter,system-ui,sans-serif;display:inline-flex;align-items:center;gap:8px;box-shadow:0 10px 28px rgba(0,0,0,.38);cursor:pointer;`;
      pill.innerHTML = `<span style="width:9px;height:9px;border-radius:50%;background:${isOff ? "#f87171" : "#fbbf24"};display:inline-block;"></span><span>Pendente de envio (${pendingQueueCount})${isOff ? " \u2022 Offline" : " \u2022 Enviar"}</span>`;
      pill.onclick = () => flushOfflineQueue(true);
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
    } else if (justFinished && pill && !hasBatch) {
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
    const plainHdrs = {};
    if (headers) {
      if (typeof headers.forEach === "function") headers.forEach((v, k) => { plainHdrs[k] = v; });
      else Object.assign(plainHdrs, headers);
    }
    await idbOp(STORE_QUEUE, "readwrite", (s) => s.put({ url, method, headers: plainHdrs, body: typeof body === "string" ? body : "", ts: Date.now() }));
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
  }, 900);

  // Sincronizacao dos metadados extras (Timeline, Lixeira, Perdidos, RBAC, Favoritos) no Supabase
  const SYNC_STORAGE_KEYS = [
    "voith_instrument_timeline_v1",
    "voith_trash_bin_v1",
    "voith_lost_categories_v1",
    "voith_detailed_user_profiles_v1",
    "voith_fav_filters_v1"
  ];

  const syncExtraMetaWithCloud = async (pushLocal = false) => {
    if (!cloudCfg || metaSyncDisabled || !nativeFetch || !navigator.onLine) return;
    const endpoint = `${cloudCfg.baseUrl}/rest/v1/voith_suite_meta`;
    try {
      if (!pushLocal) {
        const res = await nativeFetch(`${endpoint}?id=eq.global_meta&select=payload,updated_at`, { headers: cloudCfg.headers });
        if (res.status === 404) { metaSyncDisabled = true; return; }
        if (!res.ok) return;
        const rows = await res.json();
        if (Array.isArray(rows) && rows[0] && rows[0].payload) {
          const remote = rows[0].payload;
          SYNC_STORAGE_KEYS.forEach((k) => {
            if (remote[k] && !localStorage.getItem(k)) {
              localStorage.setItem(k, JSON.stringify(remote[k]));
            } else if (remote[k] && localStorage.getItem(k)) {
              try {
                const loc = JSON.parse(localStorage.getItem(k));
                const rem = remote[k];
                if (Array.isArray(loc) && Array.isArray(rem)) {
                  const byCode = new Map([...rem, ...loc].map((x) => [x.code || JSON.stringify(x), x]));
                  localStorage.setItem(k, JSON.stringify(Array.from(byCode.values())));
                } else if (loc && rem && typeof loc === "object" && typeof rem === "object") {
                  localStorage.setItem(k, JSON.stringify(Object.assign({}, rem, loc)));
                }
              } catch (_) {}
            }
          });
        }
      } else {
        const payload = {};
        SYNC_STORAGE_KEYS.forEach((k) => {
          try { const raw = localStorage.getItem(k); if (raw) payload[k] = JSON.parse(raw); } catch (_) {}
        });
        const res = await nativeFetch(endpoint, {
          method: "POST",
          headers: Object.assign({}, cloudCfg.headers, { "Content-Type": "application/json", Prefer: "resolution=merge-duplicates" }),
          body: JSON.stringify([{ id: "global_meta", payload, updated_at: new Date().toISOString() }])
        });
        if (res.status === 404) metaSyncDisabled = true;
      }
    } catch (_) {}
  };

  if (nativeFetch) {
    window.fetch = async function (...args) {
      const reqUrl = typeof args[0] === "string" ? args[0] : (args[0] && args[0].url) || "";
      const initObj = args[1] || {};
      const method = String(initObj.method || (args[0] && args[0].method) || "GET").toUpperCase();
      const isCloud = reqUrl.includes("/rest/v1/") || reqUrl.includes("script.google.com");
      const isMetaCall = reqUrl.includes("/voith_suite_meta");
      const isWrite = isCloud && !isMetaCall && ["POST", "PUT", "PATCH", "DELETE"].includes(method);
      const isGet = isCloud && !isMetaCall && method === "GET" && !/audit|log/i.test(reqUrl);

      if (!cloudCfg && reqUrl.includes("/rest/v1/")) {
        try {
          const baseUrl = reqUrl.split("/rest/v1/")[0];
          const hdrs = {};
          const rawH = initObj.headers || (args[0] && args[0].headers);
          if (rawH) {
            if (typeof rawH.forEach === "function") rawH.forEach((v, k) => { hdrs[k] = v; });
            else Object.assign(hdrs, rawH);
          }
          if (baseUrl && (hdrs.apikey || hdrs.Apikey)) {
            cloudCfg = { baseUrl, headers: { apikey: hdrs.apikey || hdrs.Apikey, Authorization: hdrs.Authorization || hdrs.authorization || `Bearer ${hdrs.apikey || hdrs.Apikey}` } };
            setTimeout(() => syncExtraMetaWithCloud(false), 1200);
          }
        } catch (_) {}
      }

      if (isWrite) {
        lastWriteTs = Date.now();
        if (!navigator.onLine) {
          await enqueueOfflineWrite(reqUrl, method, initObj.headers || (args[0] && args[0].headers), initObj.body);
          return new Response(JSON.stringify([{ offlineQueued: true }]), { status: 200, headers: { "content-type": "application/json" } });
        }
        inFlightWrites++;
        updateCloudPill(false);
        try {
          const res = await nativeFetch(...args);
          inFlightWrites = Math.max(0, inFlightWrites - 1);
          updateCloudPill(inFlightWrites === 0);
          return res;
        } catch (_) {
          inFlightWrites = Math.max(0, inFlightWrites - 1);
          await enqueueOfflineWrite(reqUrl, method, initObj.headers || (args[0] && args[0].headers), initObj.body);
          return new Response(JSON.stringify([{ offlineQueued: true }]), { status: 200, headers: { "content-type": "application/json" } });
        }
      }

      const handleJson = (txt) => {
        try {
          const data = JSON.parse(txt);
          const arr = Array.isArray(data) ? data : (data && (data.instruments || data.items || data.data));
          if (!Array.isArray(arr) || !arr.length) return;
          if (/cautela|custody|emprest/i.test(reqUrl)) FleetStore.ingestCustody(arr);
          else if (/lab|calib|extern|envio/i.test(reqUrl)) FleetStore.ingestLab(arr);
          else if (!/perdido|lost/i.test(reqUrl) && arr.length >= 5) FleetStore.ingest(arr);
        } catch (_) {}
      };

      if (isGet) {
        const useSwr = (!navigator.onLine) || ((Date.now() - bootTime) < 12000 && (Date.now() - lastWriteTs) > 4000);
        if (useSwr) {
          const cached = await idbOp(STORE_SWR, "readonly", (s) => s.get(reqUrl));
          if (cached && cached.body && (!cached.ts || (Date.now() - cached.ts) < SWR_TTL_MS)) {
            handleJson(cached.body);
            if (navigator.onLine) {
              nativeFetch(...args).then(async (fresh) => {
                if (!fresh || !fresh.ok) return;
                const txt = await fresh.clone().text();
                if (!txt) return;
                await idbOp(STORE_SWR, "readwrite", (s) => s.put({ url: reqUrl, body: txt, status: fresh.status, ts: Date.now() }));
                handleJson(txt);
              }).catch(() => {});
            }
            return new Response(cached.body, { status: cached.status || 200, headers: { "content-type": "application/json" } });
          }
        }
        try {
          const res = await nativeFetch(...args);
          if (res && res.ok && String((res.headers && res.headers.get("content-type")) || "").includes("json")) {
            res.clone().text().then(async (txt) => {
              if (!txt) return;
              await idbOp(STORE_SWR, "readwrite", (s) => s.put({ url: reqUrl, body: txt, status: res.status, ts: Date.now() }));
              handleJson(txt);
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

  /* -------------------- 5. LAZY LOADER PARA MODULOS PESADOS -------------------- */
  const loadedModules = new Map();
  const loadModule = async (modName) => {
    if (loadedModules.has(modName)) return loadedModules.get(modName);
    const url = new URL(`./voith-mod-${modName}.js?v=5.0`, BASE_MODULE_URL).href;
    const p = import(url).catch((err) => {
      loadedModules.delete(modName);
      toast(`Erro ao carregar m\u00f3dulo ${modName}. Verifique se voith-mod-${modName}.js est\u00e1 na pasta modules/.`, "error");
      throw err;
    });
    loadedModules.set(modName, p);
    return p;
  };

  /* -------------------- 6. TIMELINE + BARRA DE PROGRESSO UNIFICADA -------------------- */
  const pushTimelineEvent = (code, kind, title, detail) => {
    const c = String(code || "").trim().toUpperCase();
    if (!c) return;
    try {
      const store = JSON.parse(localStorage.getItem("voith_instrument_timeline_v1") || "{}");
      if (!Array.isArray(store[c])) store[c] = [];
      const last = store[c][0];
      if (last && last.title === title && last.detail === detail && (Date.now() - new Date(last.ts).getTime()) < 40000) return;
      store[c].unshift({ ts: new Date().toISOString(), kind: kind || "edit", title, detail: String(detail || "").trim() });
      if (store[c].length > 60) store[c] = store[c].slice(0, 60);
      localStorage.setItem("voith_instrument_timeline_v1", JSON.stringify(store));
      syncExtraMetaWithCloud(true);
    } catch (_) {}
  };

  const createProgressHud = (title, accent = "#004899") => {
    const old = document.getElementById("vu-batch-progress");
    if (old) old.remove();
    const el = document.createElement("div");
    el.id = "vu-batch-progress";
    el.style.cssText = `position:fixed;top:16px;left:50%;transform:translateX(-50%);z-index:2147483320;width:min(480px,93vw);background:#0b1f44;color:#ffffff;border:1px solid ${accent};border-radius:14px;padding:15px 18px;box-shadow:0 22px 55px rgba(0,0,0,.48);font-family:Inter,system-ui,sans-serif;`;
    document.body.appendChild(el);
    return {
      update(idx, total, code, msg) {
        const pct = total ? Math.round((idx / total) * 100) : 100;
        el.innerHTML =
          `<div style="display:flex;justify-content:space-between;font-size:13px;font-weight:800;"><span>${escHtml(title)} (${idx}/${total})</span><span style="color:#7dd3fc;">${pct}%</span></div>` +
          `<div style="font-size:12px;color:#cbd5e1;margin:6px 0 8px;">${escHtml(msg)}${code ? " \u2014 <strong>" + escHtml(code) + "</strong>" : ""}</div>` +
          `<div style="height:7px;background:rgba(255,255,255,.16);border-radius:999px;overflow:hidden;"><div style="height:100%;width:${pct}%;background:#38bdf8;transition:width .2s;"></div></div>`;
      },
      done(summaryHtml, autoClose = true) {
        el.innerHTML =
          `<div style="display:flex;justify-content:space-between;align-items:center;gap:10px;">` +
            `<div style="font-size:13px;font-weight:800;">${summaryHtml}</div>` +
            `<button type="button" style="padding:4px 10px;border-radius:6px;border:1px solid rgba(255,255,255,.35);background:transparent;color:#fff;font-weight:700;font-size:11.5px;cursor:pointer;">Fechar</button>` +
          `</div>`;
        el.querySelector("button").onclick = () => el.remove();
        if (autoClose) setTimeout(() => { if (el && el.isConnected) el.remove(); }, 6500);
      }
    };
  };

  /* -------------------- 7. CSS UNICO EXECUTIVO VOITH (CLARO + ESCURO + MOBILE CARDS + STICKY) -------------------- */
  const injectUnifiedStyles = () => {
    if (document.getElementById("vu-master-css-v5")) return;
    const link = document.createElement("link");
    link.rel = "stylesheet";
    link.href = "https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700;800&display=swap";
    (document.head || document.documentElement).appendChild(link);

    const stripe = document.createElement("div");
    stripe.id = "vu-exec-topstripe";
    stripe.style.cssText = "position:fixed;top:0;left:0;right:0;height:3px;z-index:2147483400;pointer-events:none;background:linear-gradient(90deg,#001d52 0%,#004899 58%,#009fe3 100%);";
    document.body.appendChild(stripe);

    const st = document.createElement("style");
    st.id = "vu-master-css-v5";
    st.textContent = `
      @keyframes vuSpin { to { transform: rotate(360deg); } }
      @keyframes vuPopIn { from { opacity: 0; transform: translateY(7px) scale(.985); } to { opacity: 1; transform: translateY(0) scale(1); } }
      @keyframes vuShimmer { 0% { background-position: -400px 0; } 100% { background-position: 400px 0; } }

      :root {
        --voith-navy: #002466;
        --voith-blue: #004899;
        --voith-cyan: #009fe3;
        --voith-canvas: #f2f5fa;
        --voith-surface: #ffffff;
        --voith-surface-2: #f8fafc;
        --voith-border: #dce4f0;
        --voith-border-strong: #c3d1e6;
        --voith-text: #0f172a;
        --voith-muted: #52637a;
      }

      html.vu-dark, html.dark, body.dark {
        --voith-canvas: #080f1e;
        --voith-surface: #0f1a2e;
        --voith-surface-2: #15233b;
        --voith-border: #1e2f4d;
        --voith-border-strong: #2c436b;
        --voith-text: #f1f5f9;
        --voith-muted: #94a3b8;
      }

      body {
        font-family: "Inter", system-ui, -apple-system, "Segoe UI", Roboto, sans-serif !important;
        -webkit-font-smoothing: antialiased;
        background-color: var(--voith-canvas) !important;
        color: var(--voith-text);
      }

      table, th, td, #vu-top-count-badge, .vu-num { font-variant-numeric: tabular-nums !important; }

      /* Virtualizacao nativa 60 FPS para tabelas grandes */
      table tbody tr {
        content-visibility: auto;
        contain-intrinsic-size: auto 54px;
        transition: background-color 0.12s ease;
      }

      table thead th {
        position: sticky !important;
        top: 0 !important;
        z-index: 4 !important;
        font-size: 11px !important;
        font-weight: 800 !important;
        letter-spacing: 0.055em !important;
        text-transform: uppercase !important;
      }

      html:not(.vu-dark):not(.dark) header { background: rgba(255,255,255,.94) !important; backdrop-filter: blur(10px); border-bottom: 1px solid var(--voith-border) !important; }
      html:not(.vu-dark):not(.dark) table thead th { background: #eef3f9 !important; color: #334a6b !important; border-bottom: 1px solid var(--voith-border-strong) !important; }
      html:not(.vu-dark):not(.dark) table tbody tr:hover td { background-color: #f4f8ff !important; }

      /* Modo Escuro completo (nativo + modais extras) */
      html.vu-dark header, html.dark header, body.dark header { background: rgba(12,22,41,.94) !important; backdrop-filter: blur(10px); border-bottom: 1px solid var(--voith-border) !important; color: #f1f5f9 !important; }
      html.vu-dark main .bg-white, html.dark main .bg-white, body.dark main .bg-white { background-color: var(--voith-surface) !important; border-color: var(--voith-border) !important; color: #f1f5f9 !important; }
      html.vu-dark main .bg-white .bg-white, html.dark main .bg-white .bg-white, html.vu-dark main .bg-slate-50, html.dark main .bg-slate-50, html.vu-dark main .bg-slate-100, html.dark main .bg-slate-100 { background-color: var(--voith-surface-2) !important; border-color: #243759 !important; color: #f1f5f9 !important; }
      html.vu-dark main .text-slate-900, html.dark main .text-slate-900, html.vu-dark main .text-slate-800, html.dark main .text-slate-800 { color: #f1f5f9 !important; }
      html.vu-dark main .text-slate-700, html.dark main .text-slate-700 { color: #cbd5e1 !important; }
      html.vu-dark main .text-slate-600, html.dark main .text-slate-600, html.vu-dark main .text-slate-500, html.dark main .text-slate-500 { color: #94a3b8 !important; }
      html.vu-dark main button.bg-slate-900, html.dark main button.bg-slate-900 { background-color: #1e3a5f !important; border: 1px solid #355a8a !important; color: #fff !important; }
      html.vu-dark header .bg-white, html.dark header .bg-white, html.vu-dark header .bg-slate-100, html.dark header .bg-slate-100, html.vu-dark header input, html.dark header input { background-color: #15233b !important; border-color: #263a5e !important; color: #f1f5f9 !important; }
      html.vu-dark footer, html.dark footer { background-color: #0b1426 !important; border-top-color: var(--voith-border) !important; color: #94a3b8 !important; }
      html.vu-dark table thead th, html.dark table thead th { background: #13213a !important; color: #93b4dc !important; border-bottom: 1px solid var(--voith-border-strong) !important; }
      html.vu-dark table tbody tr:hover td, html.dark table tbody tr:hover td { background-color: rgba(0,159,227,.08) !important; }

      /* Modais e dropdowns da suite no Modo Escuro */
      html.vu-dark .vu-modal-card, html.dark .vu-modal-card { background: #0f172a !important; color: #f1f5f9 !important; border: 1px solid #334155 !important; }
      html.vu-dark .vu-modal-sub, html.dark .vu-modal-sub { background: #0b1220 !important; color: #cbd5e1 !important; border-color: #1e293b !important; }
      html.vu-dark .vu-modal-box, html.dark .vu-modal-box { background: #1e293b !important; color: #f1f5f9 !important; border-color: #334155 !important; }
      html.vu-dark .vu-modal-card input, html.vu-dark .vu-modal-card select, html.vu-dark .vu-modal-card textarea,
      html.dark .vu-modal-card input, html.dark .vu-modal-card select, html.dark .vu-modal-card textarea { background: #0f172a !important; color: #f8fafc !important; border-color: #475569 !important; }
      html.vu-dark #vu-dd-box, html.dark #vu-dd-box { background: #0f172a !important; border-color: #38bdf8 !important; color: #f1f5f9 !important; }
      html.vu-dark #vu-dd-box button, html.dark #vu-dd-box button { background: #0f172a !important; color: #f1f5f9 !important; border-bottom-color: #1e293b !important; }
      html.vu-dark #vu-dd-box button:hover, html.dark #vu-dd-box button:hover { background: #1e293b !important; }

      /* Barras da suite */
      .vu-strip { margin: 8px 0; padding: 7px 10px; border-radius: 11px; border: 1px solid var(--voith-border); background: var(--voith-surface); display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
      .vu-pill { padding: 5px 10px; border-radius: 999px; font-size: 11.5px; font-weight: 700; cursor: pointer; border: 1px solid var(--voith-border-strong); background: var(--voith-surface-2); color: var(--voith-text); white-space: nowrap; }
      .vu-pill.active { background: var(--voith-blue) !important; border-color: var(--voith-blue) !important; color: #ffffff !important; }
      .vu-btn-sm { padding: 5px 10px; border-radius: 8px; font-size: 11.5px; font-weight: 800; cursor: pointer; border: 1px solid var(--voith-border-strong); background: var(--voith-surface); color: var(--voith-blue); white-space: nowrap; }
      html.vu-dark .vu-btn-sm, html.dark .vu-btn-sm { color: #7dd3fc; }

      /* Botao Baixar App oculto quando logado ou no APK/EXE */
      body.vu-hide-dl-fab #vu-dl-btn { display: none !important; }
      aside #vu-menu-dl-item { color: #cbd5e1 !important; font-weight: 600 !important; font-size: 12.5px !important; padding: 7px 10px !important; }
      aside #vu-menu-dl-item:hover { background: rgba(255,255,255,.08) !important; color: #7dd3fc !important; }

      /* Skeleton Loader */
      .vu-skel-bar { background: linear-gradient(90deg,#e2e8f0 25%,#f1f5f9 50%,#e2e8f0 75%); background-size: 800px 100%; animation: vuShimmer 1.3s infinite linear; border-radius: 8px; }
      html.vu-dark .vu-skel-bar, html.dark .vu-skel-bar { background: linear-gradient(90deg,#1e293b 25%,#334155 50%,#1e293b 75%); background-size: 800px 100%; }

      /* Cards de 1 toque no celular */
      @media (max-width: 768px) {
        body.vu-mobile-cards table:not(.vu-no-card) { display: block !important; width: 100% !important; }
        body.vu-mobile-cards table:not(.vu-no-card) thead { display: none !important; }
        body.vu-mobile-cards table:not(.vu-no-card) tbody { display: grid !important; gap: 9px !important; }
        body.vu-mobile-cards table:not(.vu-no-card) tbody tr { display: flex !important; flex-wrap: wrap !important; align-items: center !important; gap: 6px 10px !important; padding: 11px 12px !important; border-radius: 12px !important; border: 1px solid var(--voith-border) !important; background: var(--voith-surface) !important; contain-intrinsic-size: auto 106px !important; }
        body.vu-mobile-cards table:not(.vu-no-card) tbody td { display: inline-flex !important; align-items: center !important; padding: 2px 0 !important; border: none !important; font-size: 12.5px !important; }
        body.vu-mobile-cards table:not(.vu-no-card) tbody td:nth-child(2) { font-weight: 800 !important; flex: 1 1 55% !important; }
        body.vu-mobile-cards table:not(.vu-no-card) tbody td:last-child { flex: 1 0 100% !important; justify-content: flex-end !important; gap: 6px !important; padding-top: 7px !important; margin-top: 3px !important; border-top: 1px dashed rgba(148,163,184,.28) !important; }
      }
    `;
    (document.head || document.documentElement).appendChild(st);
  };

  /* -------------------- 8. ROTEADOR POR TELA + UNICO MUTATION OBSERVER -------------------- */
  let currentScreen = "painel";
  const detectActiveScreen = () => {
    const pass = document.querySelector("input[type='password']");
    const hasNav = Array.from(document.querySelectorAll("aside, nav")).some((el) => isVisible(el) && /inventario|cautela|command center/i.test(norm(el.textContent || "")));
    if (pass && isVisible(pass) && !hasNav) return "login";

    const h = norm(window.location.hash || "");
    if (h.includes("cautela")) return "cautela";
    if (h.includes("lab") || h.includes("baixa")) return "lab";
    if (h.includes("inv") || h.includes("frota")) return "inventario";

    // Detecta pela aba/header visivel
    const mainTxt = norm(((document.querySelector("main") || document.body).textContent || "").slice(0, 600));
    if (mainTxt.includes("cautela & campo") || mainTxt.includes("por pessoa")) return "cautela";
    if (mainTxt.includes("lab & baixas") || mainTxt.includes("perdidos")) return "lab";
    if (mainTxt.includes("por pagina:")) return "inventario";
    return "painel";
  };

  /* -------------------- 9. DROPDOWN COMPACTO COMPARTILHADO (BUSCA POR MEDIDA + AUTOCOMPLETE) -------------------- */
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
    const w = Math.min(window.innerWidth - 16, Math.max(260, r.width));
    ddBox.style.left = Math.max(8, Math.min(r.left, window.innerWidth - w - 8)) + "px";
    ddBox.style.width = w + "px";
    const below = window.innerHeight - r.bottom - 10;
    if (below >= 130) { ddBox.style.top = (r.bottom + 4) + "px"; ddBox.style.bottom = "auto"; }
    else { ddBox.style.top = "auto"; ddBox.style.bottom = (window.innerHeight - r.top + 4) + "px"; }
    ddBox.style.display = "block";
    if (onBind) onBind(ddBox);
  };

  const handleSmartSearchInput = (inp) => {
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
        if (it.min <= rMin && it.max >= rMax) hits.push({ it, tag: "Atende faixa", diff: (it.max - it.min) - (rMax - rMin) });
      } else {
        if (it.min <= rVal && it.max >= rVal) hits.push({ it, tag: "Atende medida", diff: it.max - rVal });
      }
    }
    hits.sort((a, b) => a.diff - b.diff || a.it.code.localeCompare(b.it.code));

    const header = `<div style="padding:7px 11px;background:rgba(2,132,199,.1);border-bottom:1px solid rgba(148,163,184,.25);font-size:11.5px;font-weight:800;">Busca por Medida (${hits.length} encontrado(s))</div>`;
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

  /* -------------------- 10. INVENTARIO: FAVORITOS + FAMILIAS + EDICAO EM MASSA + EXPORTAR -------------------- */
  const FAV_KEY = "voith_fav_filters_v1";
  let activeFam = null, activeSub = null;

  const FAMILIES = [
    { id: "dimensional", label: "Dimensional", subs: ["Paqu\u00edmetro", "Micr\u00f4metro", "Rel\u00f3gio", "S\u00fabito", "Imicro", "Folga", "Chaveta", "Rosca", "Tamp\u00e3o", "Anel", "Trena", "R\u00e9gua", "Esquadro", "N\u00edvel", "Goni\u00f4metro", "Tra\u00e7ador", "Rugos\u00edmetro", "Dur\u00f4metro"] },
    { id: "torque", label: "Torque & For\u00e7a", subs: ["Torqu\u00edmetro", "Dinam\u00f4metro", "Multiplicador", "Balan\u00e7a"] },
    { id: "press_temp", label: "Press\u00e3o & Temp.", subs: ["Man\u00f4metro", "Vacu\u00f4metro", "Term\u00f4metro", "Termohigr\u00f4metro"] },
    { id: "eletrica", label: "El\u00e9trica & Ensaios", subs: ["Mult\u00edmetro", "Alicate", "Meg\u00f4hmetro", "Tac\u00f4metro", "Brilho"] }
  ];

  const getInvSearchInput = () => Array.from(document.querySelectorAll("main input")).find((el) => isVisible(el) && !el.closest("[id^='vu-']") && /buscar|pesquis|codigo/.test(norm(el.placeholder)));

  const exportVisibleTable = (asPrint = false) => {
    const table = Array.from(document.querySelectorAll("main table")).find(isVisible);
    if (!table) return;
    const ths = Array.from(table.querySelectorAll("thead th"));
    const keep = [], headers = [];
    ths.forEach((th, idx) => {
      const t = String(th.textContent || "").replace(/[\u2195\u2191\u2193\u25b2\u25bc]/g, "").trim();
      if (!t && th.querySelector("input")) return;
      if (/^aco(es|ao)$/i.test(norm(t))) return;
      keep.push(idx); headers.push(t || `Col ${idx + 1}`);
    });
    const rows = Array.from(table.querySelectorAll("tbody tr")).filter((tr) => isVisible(tr) && !/nenhum (item|instrumento)/.test(norm(tr.textContent))).map((tr) => {
      const tds = Array.from(tr.querySelectorAll("td"));
      return keep.map((i) => {
        if (!tds[i]) return "";
        const c = tds[i].cloneNode(true);
        c.querySelectorAll("input,button,svg").forEach((x) => x.remove());
        return String(c.textContent || "").replace(/\s+/g, " ").trim();
      });
    }).filter((r) => r.some(Boolean));

    if (!rows.length) { toast("Nenhuma linha vis\u00edvel para exportar.", "warn"); return; }

    if (asPrint) {
      const w = window.open("", "_blank");
      if (!w) { toast("Permita pop-ups para imprimir.", "warn"); return; }
      w.document.write(`<!DOCTYPE html><html><head><meta charset="utf-8"><title>Voith Metrologia</title><style>body{font-family:Inter,sans-serif;margin:20px}table{width:100%;border-collapse:collapse;font-size:11.5px}th,td{border:1px solid #cbd5e1;padding:6px 8px;text-align:left}th{background:#f1f5f9}</style></head><body><h3>VOITH TURBO &mdash; Listagem Filtrada (${rows.length} itens)</h3><table><thead><tr>${headers.map((h) => `<th>${escHtml(h)}</th>`).join("")}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${escHtml(c)}</td>`).join("")}</tr>`).join("")}</tbody></table><script>setTimeout(()=>window.print(),200);<\/script></body></html>`);
      w.document.close();
    } else {
      const csv = "\uFEFF" + [headers, ...rows].map((r) => r.map((v) => `"${String(v).replace(/"/g, '""')}"`).join(";")).join("\r\n");
      const a = document.createElement("a");
      a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8;" }));
      a.download = `voith-metrologia-${new Date().toISOString().slice(0, 10)}.csv`;
      a.click();
      toast(`CSV exportado (${rows.length} linhas)!`, "success");
    }
  };

  const renderInventoryEnhancements = () => {
    const main = document.querySelector("main") || document.body;
    const perPageLbl = Array.from(main.querySelectorAll("span, div")).find((el) => isVisible(el) && el.children.length === 0 && /^por pagina/i.test(norm(el.textContent)));
    if (!perPageLbl) return;

    // 1. Contador superior + botoes CSV e Imprimir
    const rowBar = perPageLbl.parentElement && perPageLbl.parentElement.parentElement ? perPageLbl.parentElement.parentElement : perPageLbl.parentElement;
    if (rowBar && !document.getElementById("vu-top-count-badge")) {
      const foot = Array.from(main.querySelectorAll("div, span")).find((el) => isVisible(el) && el.children.length <= 1 && /mostrando\s+\d+.*instrumento/i.test(norm(el.textContent)));
      const totalM = foot ? norm(foot.textContent).match(/de\s+(\d+)\s+instrumento/) : null;
      const total = totalM ? Number(totalM[1]) : FleetStore.list.length;

      const wrap = document.createElement("div");
      wrap.id = "vu-top-count-badge";
      wrap.style.cssText = "display:inline-flex;align-items:center;gap:6px;margin-left:10px;flex-wrap:wrap;";
      wrap.innerHTML =
        `<span style="padding:4px 10px;border-radius:999px;background:#eaf2fc;border:1px solid #bfd6f6;color:#002466;font-size:12px;font-weight:800;">${total} instrumentos</span>` +
        `<button type="button" class="vu-btn-sm" data-exp="csv" title="Exportar filtro em CSV (Alt+E)">CSV</button>` +
        `<button type="button" class="vu-btn-sm" data-exp="print" title="Imprimir filtro (Alt+P)">Imprimir</button>`;
      wrap.querySelector("[data-exp='csv']").onclick = () => exportVisibleTable(false);
      wrap.querySelector("[data-exp='print']").onclick = () => exportVisibleTable(true);
      rowBar.appendChild(wrap);
    }

    // 2. Botoes topo: Ler Imagem + Saneamento + Lixeira (carregam modulos sob demanda)
    const newItemBtn = Array.from(main.querySelectorAll("button")).find((b) => isVisible(b) && !b.closest("[id^='vu-']") && /novo item|novo instrumento/.test(norm(b.textContent)));
    if (newItemBtn && newItemBtn.parentElement && !document.getElementById("vu-open-img-import")) {
      const bImg = document.createElement("button");
      bImg.id = "vu-open-img-import"; bImg.type = "button"; bImg.className = "vu-btn-sm"; bImg.textContent = "Ler Imagem / Excel";
      bImg.onclick = async () => { const m = await loadModule("importer"); m.openImporterModal("inventory"); };

      const bSan = document.createElement("button");
      bSan.id = "vu-saneamento-btn"; bSan.type = "button"; bSan.className = "vu-btn-sm"; bSan.textContent = "Saneamento";
      bSan.onclick = async () => { const m = await loadModule("ops"); m.openSanitationModal(); };

      const trashArr = JSON.parse(localStorage.getItem("voith_trash_bin_v1") || "[]");
      const bTrash = document.createElement("button");
      bTrash.id = "vu-trash-btn"; bTrash.type = "button"; bTrash.className = "vu-btn-sm";
      bTrash.textContent = trashArr.length ? `Lixeira (${trashArr.length})` : "Lixeira";
      bTrash.onclick = async () => { const m = await loadModule("ops"); m.openTrashModal(); };

      newItemBtn.insertAdjacentElement("afterend", bTrash);
      newItemBtn.insertAdjacentElement("afterend", bSan);
      newItemBtn.insertAdjacentElement("afterend", bImg);
    }

    // 3. Filtros Favoritos (1 clique) + Barra de Familias
    const statusBar = Array.from(main.querySelectorAll("button")).find((b) => isVisible(b) && norm(b.textContent) === "em dia")?.parentElement;
    if (statusBar && !document.getElementById("vu-family-bar")) {
      const box = document.createElement("div");
      box.id = "vu-family-bar";
      box.style.cssText = "display:grid;gap:6px;margin:8px 0;";

      const drawBars = () => {
        let favs = [];
        try { favs = JSON.parse(localStorage.getItem(FAV_KEY) || "[]"); } catch (_) {}

        const favHtml =
          `<div class="vu-strip">` +
            `<span style="font-size:10.5px;font-weight:800;text-transform:uppercase;color:var(--voith-muted);">Favoritos:</span>` +
            favs.map((f, i) =>
              `<span style="display:inline-flex;align-items:center;border-radius:999px;border:1px solid #93c5fd;background:rgba(2,132,199,.1);overflow:hidden;">` +
                `<button type="button" data-fav-apply="${i}" style="border:none;background:transparent;padding:4px 9px;font-size:11.5px;font-weight:700;color:var(--voith-blue);cursor:pointer;">${escHtml(f.name)}</button>` +
                `<button type="button" data-fav-del="${i}" style="border:none;background:transparent;padding:4px 7px 4px 2px;font-size:12px;color:#dc2626;cursor:pointer;">&times;</button>` +
              `</span>`
            ).join("") +
            `<button type="button" id="vu-fav-save" class="vu-btn-sm" style="padding:4px 9px;">+ Salvar filtro atual</button>` +
          `</div>`;

        const famObj = FAMILIES.find((x) => x.id === activeFam);
        const famHtml =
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

        box.innerHTML = favHtml + famHtml;

        box.querySelector("#vu-fav-save").onclick = () => {
          const inp = getInvSearchInput();
          const qVal = inp ? inp.value.trim() : "";
          const activeStatusBtn = Array.from(statusBar.querySelectorAll("button")).find((b) => /bg-(blue|slate-9|red|amber|emerald|green)|text-white/.test(b.className));
          const statusTxt = activeStatusBtn ? activeStatusBtn.textContent.trim() : "";
          const name = prompt("Nome para este atalho de filtro (ex: Torqu\u00edmetros Em Dia):", [qVal, activeSub || activeFam, statusTxt].filter(Boolean).join(" \u2022 ") || "Filtro R\u00e1pido");
          if (!name) return;
          favs.push({ name: name.trim(), query: qVal, status: statusTxt, fam: activeFam, sub: activeSub });
          localStorage.setItem(FAV_KEY, JSON.stringify(favs.slice(0, 12)));
          syncExtraMetaWithCloud(true);
          drawBars();
          toast(`Favorito "${name.trim()}" salvo!`, "success");
        };

        box.querySelectorAll("[data-fav-apply]").forEach((b) => {
          b.onclick = () => {
            const f = favs[Number(b.getAttribute("data-fav-apply"))];
            if (!f) return;
            activeFam = f.fam || null;
            activeSub = f.sub || null;
            if (f.status) {
              const stBtn = Array.from(statusBar.querySelectorAll("button")).find((x) => norm(x.textContent) === norm(f.status));
              if (stBtn) stBtn.click();
            }
            const inp = getInvSearchInput();
            if (inp) setControlValue(inp, f.query || f.sub || "");
            drawBars();
          };
        });

        box.querySelectorAll("[data-fav-del]").forEach((b) => {
          b.onclick = () => {
            favs.splice(Number(b.getAttribute("data-fav-del")), 1);
            localStorage.setItem(FAV_KEY, JSON.stringify(favs));
            syncExtraMetaWithCloud(true);
            drawBars();
          };
        });

        box.querySelectorAll("[data-fam]").forEach((b) => {
          b.onclick = () => {
            const id = b.getAttribute("data-fam") || null;
            activeFam = activeFam === id ? null : id;
            activeSub = null;
            const inp = getInvSearchInput();
            if (inp) setControlValue(inp, "");
            drawBars();
          };
        });

        box.querySelectorAll("[data-sub]").forEach((b) => {
          b.onclick = () => {
            const s = b.getAttribute("data-sub");
            activeSub = activeSub === s ? null : s;
            const inp = getInvSearchInput();
            if (inp) setControlValue(inp, activeSub || "");
            drawBars();
          };
        });
      };

      statusBar.insertAdjacentElement("afterend", box);
      drawBars();
    }

    // 4. Barra de Acoes em Massa no Inventario (Cautela em Massa + Edicao em Massa)
    const checkedRows = Array.from(main.querySelectorAll("table tbody tr")).filter((tr) => isVisible(tr) && tr.querySelector("input[type='checkbox']:checked"));
    let bulkBar = document.getElementById("vu-inv-bulk-bar");
    if (!checkedRows.length) {
      if (bulkBar) bulkBar.remove();
      return;
    }

    const codes = checkedRows.map((tr) => {
      const m = String(tr.textContent || "").match(/\b([A-Z]{2,4}[-]?\d{4,7}[A-Z0-9-]*)\b/);
      return m ? m[1].toUpperCase() : "";
    }).filter(Boolean);

    if (!bulkBar) {
      bulkBar = document.createElement("div");
      bulkBar.id = "vu-inv-bulk-bar";
      bulkBar.style.cssText = "position:fixed;bottom:18px;left:50%;transform:translateX(-50%);z-index:9940;background:#0b1f44;color:#ffffff;padding:10px 14px;border-radius:12px;border:1px solid #38bdf8;box-shadow:0 14px 36px rgba(0,0,0,.38);display:flex;align-items:center;gap:8px;flex-wrap:wrap;font-family:Inter,sans-serif;";
      document.body.appendChild(bulkBar);
    }
    bulkBar.innerHTML =
      `<span style="font-size:12px;font-weight:800;">${codes.length} selecionado(s)</span>` +
      `<button type="button" id="vu-bulk-edit-btn" style="padding:6px 12px;border-radius:8px;border:none;background:#38bdf8;color:#0f172a;font-weight:800;font-size:12px;cursor:pointer;">Editar em Massa</button>` +
      `<button type="button" id="vu-bulk-caut-btn" style="padding:6px 12px;border-radius:8px;border:none;background:#facc15;color:#0f172a;font-weight:800;font-size:12px;cursor:pointer;">Cautela em Massa</button>` +
      `<button type="button" id="vu-bulk-clr-btn" style="padding:5px 9px;border-radius:8px;border:1px solid rgba(255,255,255,.35);background:transparent;color:#e2e8f0;font-size:11.5px;font-weight:700;cursor:pointer;">Limpar</button>`;

    bulkBar.querySelector("#vu-bulk-edit-btn").onclick = async () => { const m = await loadModule("ops"); m.openBatchEditModal(codes); };
    bulkBar.querySelector("#vu-bulk-caut-btn").onclick = async () => { const m = await loadModule("ops"); m.openBulkCustodyModal(codes); };
    bulkBar.querySelector("#vu-bulk-clr-btn").onclick = () => {
      main.querySelectorAll("table input[type='checkbox']:checked").forEach((cb) => cb.click());
      bulkBar.remove();
    };
  };

  /* -------------------- 11. DRAWER DO INSTRUMENTO: RENOVACAO RAPIDA (+6M/+1A/+2A) + SUBSTITUTO -------------------- */
  const renderInstrumentDrawerEnhancements = () => {
    const moveBtn = Array.from(document.querySelectorAll("button")).find((b) => isVisible(b) && !b.closest("[id^='vu-']") && norm(b.textContent).includes("mover p/ perdidos"));
    if (!moveBtn) return;

    let drawer = moveBtn.parentElement;
    for (let i = 0; i < 8 && drawer && drawer !== document.body; i++) {
      if (drawer.querySelectorAll("input, select").length >= 4 && !String(drawer.textContent || "").includes("Monitoramento de Frota")) break;
      drawer = drawer.parentElement;
    }
    if (!drawer || drawer === document.body) return;

    const cm = String(drawer.textContent || "").match(/\b([A-Z]{2,4}[-]?\d{4,7}[A-Z0-9-]*)\b/);
    const code = cm ? cm[1].toUpperCase() : "";

    // 1. Botao "Substituto"
    const cautBtn = Array.from(drawer.querySelectorAll("button")).find((b) => isVisible(b) && norm(b.textContent) === "cautela");
    if (cautBtn && !drawer.querySelector("#vu-find-sub-btn") && code) {
      const sb = document.createElement("button");
      sb.id = "vu-find-sub-btn"; sb.type = "button"; sb.className = "vu-btn-sm"; sb.textContent = "Substituto";
      sb.onclick = async () => { const m = await loadModule("ops"); m.openSubstituteModal(code); };
      cautBtn.insertAdjacentElement("afterend", sb);
    }

    // 2. Botoes rapidos de renovacao de validade (+6m, +1 ano, +2 anos)
    const dateInp = Array.from(drawer.querySelectorAll("input")).find((el) => isVisible(el) && /(calibr|valid|prox)/.test(getFieldHint(el)) && !/(ultima|status)/.test(getFieldHint(el)));
    if (dateInp && !drawer.querySelector("#vu-quick-cal-bar")) {
      const bar = document.createElement("div");
      bar.id = "vu-quick-cal-bar";
      bar.style.cssText = "display:flex;align-items:center;gap:5px;flex-wrap:wrap;margin-top:5px;";
      bar.innerHTML =
        `<span style="font-size:10.5px;font-weight:800;color:var(--voith-muted);">Renovar:</span>` +
        `<button type="button" data-addm="6" class="vu-btn-sm" style="padding:3px 8px;font-size:11px;">+6m</button>` +
        `<button type="button" data-addm="12" class="vu-btn-sm" style="padding:3px 8px;font-size:11px;">+1 ano</button>` +
        `<button type="button" data-addm="24" class="vu-btn-sm" style="padding:3px 8px;font-size:11px;">+2 anos</button>`;
      bar.querySelectorAll("[data-addm]").forEach((btn) => {
        btn.onclick = () => {
          const months = Number(btn.getAttribute("data-addm"));
          const nextBr = addMonthsToDateBR(months, new Date());
          setControlValue(dateInp, nextBr);
          if (code) pushTimelineEvent(code, "lab", `Validade renovada (+${months}m)`, `Nova validade definida para ${nextBr}`);
          toast(`Validade definida para ${nextBr}`, "success");
        };
      });
      dateInp.insertAdjacentElement("afterend", bar);
    }
  };

  /* -------------------- 12. CAUTELA & LAB & COMMAND CENTER -------------------- */
  let activeCustodyCat = "all";

  const renderCustodyEnhancements = () => {
    const main = document.querySelector("main") || document.body;
    const todosBtn = Array.from(main.querySelectorAll("button")).find((b) => isVisible(b) && norm(b.textContent) === "todos os itens");
    if (!todosBtn || !todosBtn.parentElement) return;

    let bar = document.getElementById("vu-custody-reason-bar");
    if (!bar) {
      bar = document.createElement("div");
      bar.id = "vu-custody-reason-bar";
      bar.className = "vu-strip";
      todosBtn.parentElement.insertAdjacentElement("afterend", bar);
    }

    const table = Array.from(main.querySelectorAll("table")).find(isVisible);
    const rows = table ? Array.from(table.querySelectorAll("tbody tr")).filter((tr) => !/nenhum (item|instrumento)/.test(norm(tr.textContent))) : [];
    const counts = { all: 0, bancada: 0, reparo: 0, calibracao: 0 };

    rows.forEach((tr) => {
      const tds = Array.from(tr.querySelectorAll("td"));
      const mot = norm((tds[tds.length - 1] && tds[tds.length - 1].textContent) || "");
      const cat = /(reparo|manutenc|defeito)/.test(mot) ? "reparo" : (/(calibrac|laborat)/.test(mot) ? "calibracao" : "bancada");
      counts.all++; counts[cat]++;
      tr.style.display = (activeCustodyCat === "all" || activeCustodyCat === cat) ? "" : "none";

      if (tds[0] && !tds[0].querySelector(".vu-ret-chk")) {
        const chk = document.createElement("input");
        chk.type = "checkbox"; chk.className = "vu-ret-chk";
        chk.style.cssText = "width:15px;height:15px;accent-color:#059669;margin-right:7px;cursor:pointer;";
        chk.onclick = (e) => e.stopPropagation();
        chk.onchange = () => renderCustodyEnhancements();
        tds[0].insertBefore(chk, tds[0].firstChild);
      }
    });

    const checkedCount = rows.filter((r) => r.querySelector(".vu-ret-chk:checked")).length;
    bar.innerHTML =
      `<span style="font-size:10.5px;font-weight:800;text-transform:uppercase;color:var(--voith-muted);">Tipo:</span>` +
      [
        ["all", `Todos (${counts.all})`],
        ["bancada", `Bancada (${counts.bancada})`],
        ["reparo", `Reparo (${counts.reparo})`],
        ["calibracao", `Calibra\u00e7\u00e3o (${counts.calibracao})`]
      ].map(([id, lbl]) => `<button type="button" data-ccat="${id}" class="vu-pill ${activeCustodyCat === id ? "active" : ""}">${lbl}</button>`).join("") +
      `<button type="button" id="vu-ret-bulk-go" class="vu-btn-sm" style="margin-left:auto;background:#059669;color:#fff;border-color:#059669;">Devolver Selecionados (${checkedCount})</button>` +
      `<button type="button" id="vu-cust-csv" class="vu-btn-sm">CSV</button>`;

    bar.querySelectorAll("[data-ccat]").forEach((b) => {
      b.onclick = () => { activeCustodyCat = b.getAttribute("data-ccat"); renderCustodyEnhancements(); };
    });
    bar.querySelector("#vu-cust-csv").onclick = () => exportVisibleTable(false);
    bar.querySelector("#vu-ret-bulk-go").onclick = async () => {
      const selRows = rows.filter((r) => r.querySelector(".vu-ret-chk:checked"));
      if (!selRows.length) { toast("Marque ao menos um item na tabela para devolver em massa.", "warn"); return; }
      const m = await loadModule("ops");
      m.openBulkReturnModal(selRows);
    };
  };

  const renderLabAndLostEnhancements = () => {
    const main = document.querySelector("main") || document.body;
    const table = Array.from(main.querySelectorAll("table")).find(isVisible);
    if (!table) return;

    const headTxt = norm(Array.from(table.querySelectorAll("thead th")).map((x) => x.textContent).join(" "));
    if (!/(envio|laborat|lote|rps)/.test(headTxt)) return;

    const today = new Date(); today.setHours(0, 0, 0, 0);
    const rows = Array.from(table.querySelectorAll("tbody tr")).filter((tr) => isVisible(tr));

    rows.forEach((tr) => {
      const tds = Array.from(tr.querySelectorAll("td"));
      if (tds[0] && !tds[0].querySelector(".vu-lab-chk")) {
        const chk = document.createElement("input");
        chk.type = "checkbox"; chk.className = "vu-lab-chk";
        chk.style.cssText = "width:15px;height:15px;accent-color:#0284c7;margin-right:7px;cursor:pointer;";
        chk.onclick = (e) => e.stopPropagation();
        chk.onchange = () => renderLabAndLostEnhancements();
        tds[0].insertBefore(chk, tds[0].firstChild);
      }

      if (!tr.querySelector(".vu-sla-badge")) {
        const dm = String(tr.textContent || "").match(/\b(\d{2}\/\d{2}\/\d{4})\b/);
        if (dm) {
          const di = parseDateInfo(dm[1]);
          if (di.valid && di.date) {
            const daysOut = Math.max(0, Math.floor((today.getTime() - di.date.getTime()) / 86400000));
            const late = daysOut > 15;
            const badge = document.createElement("span");
            badge.className = "vu-sla-badge";
            badge.style.cssText = `display:inline-block;margin-left:6px;padding:2px 7px;border-radius:999px;font-size:10.5px;font-weight:800;background:${late ? "#fee2e2" : "#e0f2fe"};color:${late ? "#b91c1c" : "#0369a1"};`;
            badge.textContent = late ? `${daysOut}d • SLA >15d` : `${daysOut}d fora`;
            (tds[tds.length - 1] || tr).appendChild(badge);
          }
        }
      }
    });

    const checkedLab = rows.filter((r) => r.querySelector(".vu-lab-chk:checked"));
    let labBar = document.getElementById("vu-lab-bulk-bar");
    if (!labBar) {
      labBar = document.createElement("div");
      labBar.id = "vu-lab-bulk-bar";
      labBar.className = "vu-strip";
      table.parentElement.insertAdjacentElement("beforebegin", labBar);
    }
    labBar.innerHTML =
      `<span style="font-size:11px;font-weight:800;color:var(--voith-muted);">Laborat\u00f3rio Externo:</span>` +
      `<button type="button" id="vu-lab-sel-all" class="vu-btn-sm">Marcar todos</button>` +
      `<button type="button" id="vu-lab-ret-go" class="vu-btn-sm" style="background:#0284c7;color:#fff;border-color:#0284c7;">Dar Baixa em Lote (${checkedLab.length})</button>`;

    labBar.querySelector("#vu-lab-sel-all").onclick = () => {
      const target = checkedLab.length < rows.length;
      rows.forEach((r) => { const c = r.querySelector(".vu-lab-chk"); if (c) c.checked = target; });
      renderLabAndLostEnhancements();
    };
    labBar.querySelector("#vu-lab-ret-go").onclick = async () => {
      if (!checkedLab.length) { toast("Selecione ao menos um envio de laborat\u00f3rio.", "warn"); return; }
      const m = await loadModule("ops");
      m.openBulkLabReturnModal(checkedLab);
    };
  };

  const renderCommandCenterEnhancements = () => {
    const main = document.querySelector("main") || document.body;
    if (!FleetStore.list.length || document.getElementById("vu-cc-analytics")) return;
    if (!norm(main.textContent || "").includes("command center")) return;

    const now = new Date();
    const mNames = ["Jan", "Fev", "Mar", "Abr", "Mai", "Jun", "Jul", "Ago", "Set", "Out", "Nov", "Dez"];
    const buckets = Array.from({ length: 6 }, (_, i) => {
      const d = new Date(now.getFullYear(), now.getMonth() + i, 1);
      return { ym: `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`, lbl: `${mNames[d.getMonth()]}/${String(d.getFullYear()).slice(-2)}`, count: 0 };
    });
    const bMap = new Map(buckets.map((b) => [b.ym, b]));
    FleetStore.list.forEach((it) => { if (it.dateInfo && bMap.has(it.dateInfo.ym)) bMap.get(it.dateInfo.ym).count++; });
    const maxC = Math.max(1, ...buckets.map((b) => b.count));

    const sec = document.createElement("section");
    sec.id = "vu-cc-analytics";
    sec.style.cssText = "max-width:1280px;margin:16px auto 24px;display:grid;grid-template-columns:repeat(auto-fit,minmax(300px,1fr));gap:14px;";
    sec.innerHTML =
      `<div class="vu-modal-box" style="background:#fff;border:1px solid #dce4f0;border-radius:14px;padding:16px 18px;display:grid;gap:10px;">` +
        `<div style="font-size:14px;font-weight:800;">Previs\u00e3o de Calibra\u00e7\u00f5es (Pr\u00f3ximos 6 Meses)</div>` +
        `<div style="display:grid;grid-template-columns:repeat(6,1fr);gap:8px;align-items:end;height:130px;padding-top:10px;">` +
          buckets.map((b) => {
            const pct = Math.max(8, Math.round((b.count / maxC) * 100));
            return `<div style="display:flex;flex-direction:column;align-items:center;justify-content:flex-end;height:100%;gap:4px;"><span class="vu-num" style="font-size:11.5px;font-weight:800;color:#0284c7;">${b.count}</span><div style="width:100%;max-width:38px;height:${pct}%;border-radius:6px 6px 2px 2px;background:linear-gradient(180deg,#009fe3,#004899);"></div><span style="font-size:11px;color:#64748b;">${b.lbl}</span></div>`;
          }).join("") +
        `</div>` +
      `</div>`;
    main.appendChild(sec);
  };

  /* -------------------- 13. DESPACHANTE CENTRAL UNIFICADO + ATALHOS + DEBOUNCE -------------------- */
  let rafScheduled = false;
  const runActiveScreenPass = () => {
    rafScheduled = false;
    const isDark = document.documentElement.classList.contains("dark") || document.body.classList.contains("dark");
    document.documentElement.classList.toggle("vu-dark", isDark);

    currentScreen = detectActiveScreen();
    const isNativeApp = Boolean(window.Capacitor || /Electron/i.test(navigator.userAgent) || (window.matchMedia && window.matchMedia("(display-mode: standalone)").matches));
    document.body.classList.toggle("vu-hide-dl-fab", isNativeApp || currentScreen !== "login");
    document.body.classList.toggle("vu-mobile-cards", window.innerWidth <= 768 && localStorage.getItem("voith_mobile_cards_v1") !== "0");

    if (currentScreen === "inventario") renderInventoryEnhancements();
    else if (currentScreen === "cautela") renderCustodyEnhancements();
    else if (currentScreen === "lab") renderLabAndLostEnhancements();
    else if (currentScreen === "painel") renderCommandCenterEnhancements();

    renderInstrumentDrawerEnhancements();
  };

  const schedulePass = () => {
    if (rafScheduled || document.hidden) return;
    rafScheduled = true;
    requestAnimationFrame(runActiveScreenPass);
  };

  // Unico MutationObserver para toda a aplicacao
  const initObserver = () => {
    if (!document.body) return;
    const obs = new MutationObserver((muts) => {
      for (let i = 0; i < muts.length; i++) {
        const t = muts[i].target;
        if (t && t.nodeType === 1 && ((t.id && t.id.startsWith("vu-")) || (t.closest && t.closest("[id^='vu-']")))) continue;
        schedulePass();
        break;
      }
    });
    obs.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["class", "hidden"] });
  };

  // Unico listener de clique delegado
  document.addEventListener("click", (ev) => {
    const target = ev.target && ev.target.closest ? ev.target.closest("button, a, [role='menuitem']") : null;
    if (!target) {
      if (ddBox && ddBox.style.display !== "none" && !ddBox.contains(ev.target)) closeDd();
      return;
    }
    const t = norm(target.textContent);

    // Intercepta Painel Administrativo -> carrega modulo sob demanda
    if (!target.closest("[id^='vu-']") && (t === "admin" || t.includes("painel administrativo") || t.includes("usuarios"))) {
      setTimeout(async () => {
        if (document.body.textContent.includes("Painel Administrativo (Voith)")) {
          const m = await loadModule("admin");
          m.upgradeAdminModal();
        }
      }, 60);
    }

    // Intercepta "Colar do Excel (c/ Previa)" -> abre Importador com Modo Diff
    if (!target.closest("[id^='vu-']") && t.includes("colar do excel") && target.children.length <= 2) {
      ev.preventDefault();
      ev.stopPropagation();
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      loadModule("importer").then((m) => m.openImporterModal("inventory", { focusExcel: true }));
      return;
    }

    setTimeout(schedulePass, 90);
  }, true);

  // Unico listener de input com debounce de 180ms
  const searchTimers = new WeakMap();
  document.addEventListener("input", (ev) => {
    const el = ev.target;
    if (!el || el.tagName !== "INPUT" || el.closest("[id^='vu-']")) return;
    const sig = norm([el.placeholder, el.id, el.name].filter(Boolean).join(" "));
    if (!/(buscar|pesquis|filtrar|search|codigo)/.test(sig)) return;

    clearTimeout(searchTimers.get(el));
    const delay = String(el.value || "").trim() === "" ? 10 : 180;
    searchTimers.set(el, setTimeout(() => handleSmartSearchInput(el), delay));
  }, true);

  // Unico listener de teclado (Atalhos PC + Esc)
  document.addEventListener("keydown", async (ev) => {
    if (ev.key === "Escape") {
      if (ddBox && ddBox.style.display !== "none") { closeDd(); return; }
      const topModal = Array.from(document.querySelectorAll("[id^='vu-'][id$='-modal']")).pop();
      if (topModal) { topModal.remove(); ev.preventDefault(); }
      return;
    }
    if (!ev.altKey || ev.ctrlKey || ev.metaKey) return;
    const active = document.activeElement;
    if (active && (active.tagName === "INPUT" || active.tagName === "TEXTAREA" || active.tagName === "SELECT")) return;

    const k = String(ev.key || "").toLowerCase();
    if (k === "n") {
      ev.preventDefault();
      const b = Array.from(document.querySelectorAll("button")).find((x) => isVisible(x) && /novo item|novo instrumento/.test(norm(x.textContent)));
      if (b) b.click();
    } else if (k === "i") {
      ev.preventDefault();
      const m = await loadModule("importer"); m.openImporterModal("inventory");
    } else if (k === "s") {
      ev.preventDefault();
      const m = await loadModule("ops"); m.openSanitationModal();
    } else if (k === "c") {
      ev.preventDefault();
      const m = await loadModule("ops"); m.openBulkCustodyModal([]);
    } else if (k === "e") {
      ev.preventDefault(); exportVisibleTable(false);
    } else if (k === "p") {
      ev.preventDefault(); exportVisibleTable(true);
    } else if (k === "h") {
      ev.preventDefault();
      const m = await loadModule("ops"); m.openShortcutsModal();
    }
  }, true);

  window.addEventListener("hashchange", schedulePass);
  window.addEventListener("resize", schedulePass);

  const boot = () => {
    injectUnifiedStyles();
    FleetStore.bootstrapFromMemory();
    initObserver();
    schedulePass();
  };

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot, { once: true });
  else boot();

  window.VoithCore = {
    __v5: true,
    fleet: FleetStore,
    utils: { norm, compact, sleep, escHtml, isVisible, setControlValue, getFieldHint, levenshtein, similarity, parseDateInfo, addMonthsToDateBR, parseRange, copyText, toast },
    ui: { createProgressHud, closeDd, openDd, exportVisibleTable },
    cloud: { syncExtraMetaWithCloud, pushTimelineEvent, flushOfflineQueue },
    loadModule
  };

  window.VoithUpgrade = Object.assign({ loadSessionProfile: () => {}, setPendingMutations: () => {} }, window.VoithUpgrade || {}, {
    openImageImportModal: (tab) => loadModule("importer").then((m) => m.openImporterModal(tab)),
    openSanitationModal: () => loadModule("ops").then((m) => m.openSanitationModal()),
    openTrashModal: () => loadModule("ops").then((m) => m.openTrashModal()),
    openDownloadPage: () => loadModule("admin").then((m) => m.openDownloadPage()),
    pushTimelineEvent
  });
})();

/* VOITH_CUSTODY_RETURN_VALIDITY_V1 */
(() => {
  "use strict";
  const norm = (s) => String(s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();
  const addMonths = (m) => {
    const d = new Date();
    const dt = new Date(d.getFullYear(), d.getMonth() + Number(m || 12), d.getDate());
    return `${String(dt.getDate()).padStart(2, "0")}/${String(dt.getMonth() + 1).padStart(2, "0")}/${dt.getFullYear()}`;
  };
  const getTargetItems = () => {
    const db = window.VoithDB && window.VoithDB.state;
    const ids = Array.isArray(window._custTargetIds) ? window._custTargetIds : [];
    if (!db || !Array.isArray(db.instruments)) return [];
    return ids.map((id) => db.instruments.find((x) => Number(x.id) === Number(id))).filter(Boolean);
  };
  const isWaitingCalibrationMode = (items) => {
    const modal = document.getElementById("custodyModal");
    if (!modal) return false;

    const statusSel = document.getElementById("custStatusSel");
    const reasonInp = document.getElementById("custReasonInp");
    const banner = document.getElementById("custReturnBanner");

    const selVal = norm(statusSel ? statusSel.value : "");
    const reasonVal = norm(reasonInp ? reasonInp.value : "");
    const bannerVal = norm(banner ? banner.textContent : "");

    if (selVal.includes("aguardando calibr") || reasonVal.includes("calibr")) return true;

    const hasCalReason =
      reasonVal.includes("calibr") ||
      reasonVal.includes("recolhid") ||
      bannerVal.includes("calibr");

    if (!hasCalReason) return false;

    return items.some((it) => {
      const st = norm((typeof window.getEffectiveStatus === "function" ? window.getEffectiveStatus(it) : "") || it.status || "");
      const cReason = norm(it.custodyReason || "");
      return st.includes("aguardando calibr") || cReason.includes("calibr");
    });
  };
  const ensureReturnValidityUI = () => {
    const modal = document.getElementById("custodyModal");
    const banner = document.getElementById("custReturnBanner");
    const existingBox = document.getElementById("vu-ret-val-box");

    if (!modal || !banner || banner.classList.contains("hidden")) {
      if (existingBox) existingBox.remove();
      return;
    }

    const items = getTargetItems();
    if (!isWaitingCalibrationMode(items)) {
      if (existingBox) existingBox.remove();
      return;
    }

    if (existingBox) return;

    const first = items[0] || {};
    const cyc = Number(first.cycleMonths || 12);
    const sugDate = cyc > 0 ? addMonths(cyc) : (typeof window.toBRDateStr === "function" ? window.toBRDateStr(first.proxCal || "") : "");

    const box = document.createElement("div");
    box.id = "vu-ret-val-box";
    box.style.cssText = "padding:9px 11px;border-radius:10px;background:rgba(255,255,255,.78);border:1px solid #a7f3d0;display:grid;gap:7px;";
    box.innerHTML =
      `<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">` +
        `<label for="vu-ret-new-valid" style="font-size:10.5px;font-weight:800;text-transform:uppercase;color:#065f46;">Atualizar Validade na Volta (Aguardando Calibração)</label>` +
        `<div style="display:flex;gap:4px;">` +
          `<button type="button" data-rm="6" style="padding:2px 7px;border-radius:6px;border:1px solid #6ee7b7;background:#ecfdf5;color:#065f46;font-size:10.5px;font-weight:800;cursor:pointer;">+6m</button>` +
          `<button type="button" data-rm="12" style="padding:2px 7px;border-radius:6px;border:1px solid #6ee7b7;background:#ecfdf5;color:#065f46;font-size:10.5px;font-weight:800;cursor:pointer;">+1a</button>` +
          `<button type="button" data-rm="24" style="padding:2px 7px;border-radius:6px;border:1px solid #6ee7b7;background:#ecfdf5;color:#065f46;font-size:10.5px;font-weight:800;cursor:pointer;">+2a</button>` +
        `</div>` +
      `</div>` +
      `<input id="vu-ret-new-valid" type="text" maxlength="10" value="${sugDate}" placeholder="DD/MM/AAAA (deixe vazio p/ manter)" style="width:100%;padding:7px 10px;border-radius:8px;border:1px solid #34d399;background:#ffffff;color:#0f172a;font-family:monospace;font-size:12.5px;font-weight:700;box-sizing:border-box;">`;

    const retBtn = Array.from(banner.querySelectorAll("button")).find((b) => /confirmar devolu/i.test(norm(b.textContent)));
    if (retBtn) banner.insertBefore(box, retBtn);
    else banner.appendChild(box);

    const inp = box.querySelector("#vu-ret-new-valid");
    inp.addEventListener("input", () => { if (typeof window.maskBRDate === "function") window.maskBRDate(inp); });
    box.querySelectorAll("[data-rm]").forEach((b) => {
      b.onclick = () => { inp.value = addMonths(b.getAttribute("data-rm")); };
    });

    if (retBtn && !retBtn.dataset.vuValHook) {
      retBtn.dataset.vuValHook = "1";
      retBtn.addEventListener("click", () => {
        const curInp = document.getElementById("vu-ret-new-valid");
        const newVal = curInp ? curInp.value.trim() : "";
        if (!newVal || newVal.length < 8) return;
        const db = window.VoithDB;
        if (!db || !db.state || !Array.isArray(db.state.instruments)) return;
        const targets = getTargetItems();
        const upserts = [];
        targets.forEach((it) => {
          it.proxCal = newVal;
          it.status = "AUTO";
          upserts.push(it);
          if (window.VoithUpgrade && typeof window.VoithUpgrade.pushTimelineEvent === "function") {
            window.VoithUpgrade.pushTimelineEvent(it.code, "lab", "Validade atualizada na devolução", `Nova validade: ${newVal}`);
          }
        });
        if (upserts.length && window.VoithCloud && typeof window.VoithCloud.saveDelta === "function") {
          setTimeout(() => {
            window.VoithCloud.saveDelta({ instUpsert: upserts }, [{
              module: "Cautela", action: "Validade na Devolução", target: upserts.map((x) => x.code).join(", "),
              field: "ProxCal", before: "-", after: newVal, details: "Atualizou validade ao devolver: " + newVal
            }]);
            if (typeof window.renderAllViews === "function") window.renderAllViews();
          }, 120);
        }
      }, true);
    }
  };

  const obs = new MutationObserver(() => {
    ensureReturnValidityUI();
  });
  obs.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["class", "value"] });
})();
/* VOITH_CUSTODY_RETURN_VALIDITY_V1 */
