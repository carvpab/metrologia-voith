/* ============================================================================
 * VOITH TURBO — FIELD OPS (v1.0)
 * Operações de chão de fábrica 100% offline:
 *  - Leitor de código/QR por câmera (BarcodeDetector) + leitor USB (keyboard wedge)
 *  - Ações expressas por leitura (ficha, cautela, devolução, transferência)
 *  - Etiquetas QR + Code 128 (lote, reimpressão, folha de armário)
 *  - Ronda: leitura contínua, progresso, "não encontrado", pausa/retomada, Wake Lock
 *  - Central de Pendências acionável
 *  - Deep link ?q=CODIGO
 * Depende de: VoithDB, VoithSearch, VoithCodes (window.*) e funções globais do app.
 * ============================================================================ */
(function () {
  'use strict';
  if (window.VoithFieldOps) return;

  var KEYS = {
    lastLabels: 'voith_last_labels_v1',
    rondaMissing: 'voith_ronda_missing_v1',
    rondaSession: 'voith_ronda_session_v1'
  };
  var scanState = { stream: null, running: false, detector: null, timer: null, opts: null, lastCode: '', lastAt: 0, starting: false };
  var wedge = { buf: '', first: 0, last: 0, timer: null };
  var wakeLock = null;
  var lastPendencyGroups = [];

  function $(id) { return document.getElementById(id); }
  function g(fn) { return typeof window[fn] === 'function' ? window[fn] : null; }
  function toast(msg, tone) { var f = g('showToast'); if (f) f(msg, tone || 'ok'); }
  function esc(v) { var f = g('escHtml'); if (f) return f(v); return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) { return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]; }); }
  function norm(v) { return window.VoithSearch ? window.VoithSearch.norm(v) : String(v == null ? '' : v).toLowerCase().trim(); }
  function canon(v) { return window.VoithSearch ? window.VoithSearch.canonicalCode(v) : String(v == null ? '' : v).toUpperCase().replace(/[^A-Z0-9]/g, ''); }
  function refDate() { return (window.VoithDB && VoithDB.getRefDate) ? VoithDB.getRefDate() : new Date(); }
  function instruments() { return (window.VoithDB && VoithDB.state && VoithDB.state.instruments) || []; }
  function isEditor() { return !!(window.VoithDB && VoithDB.isEditor && VoithDB.isEditor()); }

  function storageGet(key, fallback) {
    try { var raw = localStorage.getItem(key); return raw ? JSON.parse(raw) : fallback; } catch (e) { return fallback; }
  }
  function storageSet(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); return true; } catch (e) { return false; }
  }

  /* ===================== ESTILOS ===================== */
  function injectCss() {
    if ($('voith-field-ops-css')) return;
    var st = document.createElement('style');
    st.id = 'voith-field-ops-css';
    st.textContent = [
      '.vfo-overlay{position:fixed;inset:0;z-index:130;background:rgba(0,18,41,.74);display:flex;align-items:center;justify-content:center;padding:12px;}',
      '.vfo-overlay.hidden{display:none !important;}',
      '.vfo-modal{width:100%;max-width:640px;max-height:92vh;overflow:hidden;display:flex;flex-direction:column;background:#fff;color:#0f172a;border-radius:18px;box-shadow:0 24px 70px rgba(0,0,0,.45);border:1px solid #dce4ee;font-family:"Plus Jakarta Sans",system-ui,sans-serif;}',
      'html.dark .vfo-modal{background:#091527;color:#f1f5f9;border-color:#23426b;}',
      '.vfo-modal.vfo-wide{max-width:820px;}',
      '.vfo-head{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:14px 18px;background:#001833;color:#fff;flex-shrink:0;}',
      '.vfo-head h3{margin:0;font-family:"Space Grotesk","Plus Jakarta Sans",sans-serif;font-size:16px;font-weight:700;display:flex;align-items:center;gap:8px;}',
      '.vfo-head p{margin:2px 0 0;font-size:11px;color:#7dd3fc;font-family:"JetBrains Mono",monospace;}',
      '.vfo-x{width:34px;height:34px;border-radius:10px;border:0;background:rgba(255,255,255,.12);color:#fff;font-size:20px;line-height:1;cursor:pointer;flex-shrink:0;}',
      '.vfo-x:hover{background:rgba(255,255,255,.24);}',
      '.vfo-body{padding:16px 18px;overflow-y:auto;flex:1;min-height:0;display:flex;flex-direction:column;gap:12px;}',
      '.vfo-foot{padding:12px 18px;border-top:1px solid #dce4ee;display:flex;flex-wrap:wrap;gap:8px;align-items:center;justify-content:space-between;background:#f7f9fc;flex-shrink:0;}',
      'html.dark .vfo-foot{background:#061121;border-color:#172e4e;}',
      '.vfo-btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;min-height:38px;padding:8px 14px;border-radius:10px;border:1px solid transparent;font-size:12px;font-weight:800;cursor:pointer;transition:all .15s ease;text-decoration:none;}',
      '.vfo-btn:disabled{opacity:.45;cursor:not-allowed;}',
      '.vfo-btn-primary{background:#004c97;color:#fff;}',
      '.vfo-btn-primary:hover{background:#003a75;}',
      '.vfo-btn-accent{background:#00a8e8;color:#001429;}',
      '.vfo-btn-ok{background:#059669;color:#fff;}',
      '.vfo-btn-warn{background:#f59e0b;color:#1c1917;}',
      '.vfo-btn-danger{background:#e11d48;color:#fff;}',
      '.vfo-btn-ghost{background:#eaf0f6;color:#334155;}',
      'html.dark .vfo-btn-ghost{background:#132846;color:#e2e8f0;}',
      '.vfo-btn-sm{min-height:32px;padding:5px 10px;font-size:11px;border-radius:8px;}',
      '.vfo-input{width:100%;padding:10px 12px;border-radius:10px;border:1px solid #cbd5e1;background:#f7f9fc;color:#0f172a;font-size:13px;font-weight:600;outline:none;}',
      'html.dark .vfo-input{background:#061121;border-color:#23426b;color:#f1f5f9;}',
      '.vfo-input:focus{border-color:#00a8e8;box-shadow:0 0 0 3px rgba(0,168,232,.18);}',
      '.vfo-row{display:flex;flex-wrap:wrap;gap:8px;align-items:center;}',
      '.vfo-col{display:flex;flex-direction:column;gap:8px;flex:1;min-width:0;}',
      '.vfo-muted{font-size:11px;color:#64748b;}',
      'html.dark .vfo-muted{color:#94a3b8;}',
      '.vfo-chip{display:inline-flex;align-items:center;gap:4px;padding:2px 8px;border-radius:999px;font-size:10px;font-weight:800;border:1px solid transparent;}',
      '.vfo-chip-red{background:#ffe4e6;color:#9f1239;border-color:#fecdd3;}',
      '.vfo-chip-amber{background:#fef3c7;color:#92400e;border-color:#fde68a;}',
      '.vfo-chip-green{background:#d1fae5;color:#065f46;border-color:#a7f3d0;}',
      '.vfo-chip-blue{background:#dbeafe;color:#1e40af;border-color:#bfdbfe;}',
      '.vfo-chip-slate{background:#e2e8f0;color:#334155;border-color:#cbd5e1;}',
      'html.dark .vfo-chip-red{background:rgba(244,63,94,.2);color:#fecdd3;border-color:rgba(244,63,94,.4);}',
      'html.dark .vfo-chip-amber{background:rgba(245,158,11,.2);color:#fde68a;border-color:rgba(245,158,11,.4);}',
      'html.dark .vfo-chip-green{background:rgba(16,185,129,.2);color:#a7f3d0;border-color:rgba(16,185,129,.4);}',
      'html.dark .vfo-chip-blue{background:rgba(59,130,246,.2);color:#bfdbfe;border-color:rgba(59,130,246,.4);}',
      'html.dark .vfo-chip-slate{background:#132846;color:#cbd5e1;border-color:#23426b;}',
      /* Scanner */
      '.vfo-cam{position:relative;width:100%;aspect-ratio:4/3;background:#020617;border-radius:14px;overflow:hidden;border:2px solid #0f2a4a;}',
      '.vfo-cam video{width:100%;height:100%;object-fit:cover;display:block;}',
      '.vfo-cam-frame{position:absolute;inset:12%;border:2.5px solid rgba(0,168,232,.9);border-radius:14px;box-shadow:0 0 0 999px rgba(2,6,23,.32);pointer-events:none;}',
      '.vfo-cam-hint{position:absolute;left:0;right:0;bottom:8px;text-align:center;color:#e0f2fe;font-size:11px;font-weight:700;text-shadow:0 1px 4px #000;pointer-events:none;}',
      '.vfo-scan-status{min-height:42px;padding:10px 12px;border-radius:10px;font-size:12px;font-weight:700;background:#f1f5f9;border:1px solid #dce4ee;}',
      'html.dark .vfo-scan-status{background:#061121;border-color:#172e4e;}',
      '.vfo-scan-status.ok{background:#ecfdf5;border-color:#6ee7b7;color:#065f46;}',
      'html.dark .vfo-scan-status.ok{background:rgba(16,185,129,.14);border-color:rgba(52,211,153,.4);color:#a7f3d0;}',
      '.vfo-scan-status.err{background:#fff1f2;border-color:#fda4af;color:#9f1239;}',
      'html.dark .vfo-scan-status.err{background:rgba(244,63,94,.16);border-color:rgba(251,113,133,.4);color:#fecdd3;}',
      /* Ações de scan */
      '.vfo-action-grid{display:grid;grid-template-columns:1fr 1fr;gap:8px;}',
      '@media(max-width:520px){.vfo-action-grid{grid-template-columns:1fr;}}',
      '.vfo-action-btn{display:flex;align-items:center;gap:10px;padding:12px;border-radius:12px;border:1px solid #dce4ee;background:#f7f9fc;color:#0f172a;font-weight:800;font-size:12px;cursor:pointer;text-align:left;min-height:52px;}',
      'html.dark .vfo-action-btn{background:#0d1d34;border-color:#23426b;color:#f1f5f9;}',
      '.vfo-action-btn:hover{border-color:#00a8e8;transform:translateY(-1px);}',
      '.vfo-action-btn small{display:block;font-weight:600;font-size:10px;color:#64748b;margin-top:2px;}',
      /* Pendências */
      '.vfo-pend-grid{display:grid;grid-template-columns:1fr;gap:10px;}',
      '.vfo-pend-card{border:1px solid #dce4ee;border-radius:14px;overflow:hidden;background:#fff;}',
      'html.dark .vfo-pend-card{border-color:#172e4e;background:#0d1d34;}',
      '.vfo-pend-head{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:10px 12px;background:#f7f9fc;border-bottom:1px solid #dce4ee;}',
      'html.dark .vfo-pend-head{background:#061121;border-color:#172e4e;}',
      '.vfo-pend-item{display:flex;align-items:center;justify-content:space-between;gap:8px;width:100%;padding:8px 12px;border:0;border-bottom:1px solid #eef2f7;background:transparent;text-align:left;cursor:pointer;color:inherit;font-size:12px;}',
      'html.dark .vfo-pend-item{border-color:#172e4e;}',
      '.vfo-pend-item:hover{background:#f1f5f9;}',
      'html.dark .vfo-pend-item:hover{background:#132846;}',
      /* Etiquetas */
      '.vfo-label-grid{display:grid;grid-template-columns:repeat(3,1fr);gap:10px;}',
      '@media(max-width:560px){.vfo-label-grid{grid-template-columns:1fr 1fr;}}',
      '.vfo-label{border:1px dashed #cbd5e1;border-radius:10px;padding:8px;text-align:center;background:#fff;color:#0f172a;}',
      '.vfo-label svg{max-width:100%;height:auto;display:block;margin:0 auto;}',
      '.vfo-label-code{font-family:"JetBrains Mono",monospace;font-weight:800;font-size:12px;margin-top:4px;}',
      '.vfo-label-desc{font-size:9px;color:#475569;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}',
      /* Ronda melhorias */
      '.vfo-ronda-missing{font-size:10px;font-weight:800;padding:2px 7px;border-radius:999px;background:#ffe4e6;color:#9f1239;border:1px solid #fecdd3;white-space:nowrap;}',
      'html.dark .vfo-ronda-missing{background:rgba(244,63,94,.2);color:#fecdd3;border-color:rgba(244,63,94,.4);}',
      '.ck-ronda-row.is-missing{opacity:.85;border-color:#fda4af !important;}',
      '.vfo-ronda-tools{display:flex;flex-wrap:wrap;gap:6px;align-items:center;}',
      /* Quiosque / Modo Fábrica extras */
      '.ck-sb-tool.vfo-sb-btn{width:100%;}',
      '@media (pointer:coarse){.ck-sb-tool,.ck-sb-item,.vfo-btn,.vfo-action-btn{min-height:44px;}}'
    ].join('\n');
    document.head.appendChild(st);
  }

  /* ===================== HELPERS DE MODAL ===================== */
  function ensureOverlay(id, innerHtml, wide) {
    var el = $(id);
    if (el) return el;
    el = document.createElement('div');
    el.id = id;
    el.className = 'vfo-overlay vp-modal-overlay hidden' + (wide ? ' vfo-wide' : '');
    el.addEventListener('click', function (ev) { if (ev.target === el) closeOverlay(id); });
    el.innerHTML = innerHtml;
    document.body.appendChild(el);
    if (window._voithModalA11y && typeof window._voithModalA11y.scan === 'function') {
      try { window._voithModalA11y.scan(el); } catch (e) {}
    }
    return el;
  }

  function showOverlay(id) {
    var el = $(id);
    if (!el) return;
    el.classList.remove('hidden');
    if (g('pushVoithBackGuard')) { try { g('pushVoithBackGuard')('vfo-' + id, false); } catch (e) {} }
    var focusable = el.querySelector('[autofocus], input, button');
    if (focusable) setTimeout(function () { try { focusable.focus({ preventScroll: true }); } catch (e) { try { focusable.focus(); } catch (e2) {} } }, 60);
  }

  function closeOverlay(id) {
    var el = $(id);
    if (el) el.classList.add('hidden');
  }

  /* ===================== RESOLUÇÃO DE CÓDIGO ===================== */
  function extractCodeFromScan(raw) {
    var s = String(raw == null ? '' : raw).trim();
    if (!s) return '';
    if (/^https?:\/\//i.test(s)) {
      try {
        var u = new URL(s);
        var params = ['q', 'code', 'c', 'tag', 'id', 'codigo'];
        for (var i = 0; i < params.length; i++) {
          var v = u.searchParams.get(params[i]);
          if (v) return v.trim();
        }
        var segs = u.pathname.split('/').filter(Boolean);
        if (segs.length) return decodeURIComponent(segs[segs.length - 1]).trim();
      } catch (e) {}
    }
    if (/^voith:\/\//i.test(s)) {
      var parts = s.split(/[\/?=]/).filter(Boolean);
      if (parts.length) return parts[parts.length - 1];
    }
    return s;
  }

  function findItemByScan(raw) {
    var code = extractCodeFromScan(raw);
    var list = instruments();
    if (!code || !list.length) return { code: code, item: null, approx: false };
    var c = canon(code);
    var exact = null;
    for (var i = 0; i < list.length; i++) {
      if (canon(list[i].code) === c || String(list[i].id) === String(code)) { exact = list[i]; break; }
    }
    if (exact) return { code: code, item: exact, approx: false };
    if (window.VoithSearch) {
      try {
        var res = VoithSearch.search(list, code, {
          refDate: refDate(),
          getStatus: function (it, r) { return g('getEffectiveStatus') ? window.getEffectiveStatus(it, r || refDate()) : it.status; },
          fields: g('vsFieldAdapter') || undefined,
          primaryFields: ['code', 'desc'],
          limit: 3
        });
        if (res && res.items && res.items.length) {
          var best = res.items[0];
          // Aceita aproximado apenas se a semelhança for alta (evita abrir item errado)
          var sim = VoithSearch.similarity ? VoithSearch.similarity(code, best.code) : 0;
          if (res.matches && res.matches[0] && res.matches[0].exactCode) return { code: code, item: best, approx: false };
          if (sim >= 0.72 || (res.fuzzyUsed && sim >= 0.6)) return { code: code, item: best, approx: true };
        }
      } catch (e) {}
    }
    return { code: code, item: null, approx: false };
  }

  /* ===================== SCANNER ===================== */
  function ensureScannerModal() {
    return ensureOverlay('vpScannerModal',
      '<div class="vfo-modal" role="document">' +
        '<div class="vfo-head">' +
          '<div><h3><svg class="vp-ico" aria-hidden="true"><use href="#i-scan"/></svg> Leitor de Código / QR</h3><p id="vpScanSub">Câmera, leitor USB ou digitação manual</p></div>' +
          '<button type="button" class="vfo-x" onclick="closeScannerModal()" aria-label="Fechar leitor">&times;</button>' +
        '</div>' +
        '<div class="vfo-body">' +
          '<div class="vfo-cam" id="vpScanCamWrap">' +
            '<video id="vpScanVideo" playsinline muted aria-label="Pré-visualização da câmera"></video>' +
            '<div class="vfo-cam-frame" aria-hidden="true"></div>' +
            '<div class="vfo-cam-hint" id="vpScanCamHint">Aponte para o QR Code ou código de barras do instrumento</div>' +
          '</div>' +
          '<div id="vpScanStatus" class="vfo-scan-status" role="status" aria-live="polite">Iniciando câmera…</div>' +
          '<form id="vpScanManualForm" class="vfo-row" autocomplete="off">' +
            '<input id="vpScanManualInput" class="vfo-input" style="flex:1;min-width:160px" type="text" inputmode="text" autocomplete="off" autocapitalize="characters" placeholder="Digite ou use leitor USB (ex.: AC422294) e Enter" aria-label="Código do instrumento">' +
            '<button type="submit" class="vfo-btn vfo-btn-accent">Localizar</button>' +
          '</form>' +
          '<div class="vfo-muted">Dica: leitores USB de código de barras funcionam como teclado — basta escanear com esta janela aberta (ou em qualquer tela, sem campo em foco).</div>' +
        '</div>' +
        '<div class="vfo-foot">' +
          '<button type="button" class="vfo-btn vfo-btn-ghost vfo-btn-sm" onclick="closeScannerModal()">Fechar</button>' +
          '<span class="vfo-muted" id="vpScanModeHint"></span>' +
        '</div>' +
      '</div>');
  }

  function setScanStatus(msg, kind) {
    var el = $('vpScanStatus');
    if (!el) return;
    el.textContent = msg;
    el.className = 'vfo-scan-status' + (kind ? ' ' + kind : '');
  }

  function stopScannerCamera() {
    scanState.running = false;
    if (scanState.timer) { clearTimeout(scanState.timer); scanState.timer = null; }
    if (scanState.stream) {
      try { scanState.stream.getTracks().forEach(function (t) { t.stop(); }); } catch (e) {}
      scanState.stream = null;
    }
    var v = $('vpScanVideo');
    if (v) { try { v.pause(); v.srcObject = null; } catch (e) {} }
    scanState.detector = null;
  }

  async function scanLoop() {
    if (!scanState.running) return;
    var v = $('vpScanVideo');
    if (v && scanState.detector && v.readyState >= 2 && v.videoWidth > 0) {
      try {
        var codes = await scanState.detector.detect(v);
        if (codes && codes.length) {
          await handleScanDetected(codes[0].rawValue);
        }
      } catch (e) {}
    }
    if (scanState.running) scanState.timer = setTimeout(scanLoop, 200);
  }

  async function startScannerCamera() {
    if (scanState.starting || scanState.running) return;
    scanState.starting = true;
    var video = $('vpScanVideo');
    var wrap = $('vpScanCamWrap');
    var hint = $('vpScanCamHint');
    try {
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        throw new Error('Câmera não disponível neste dispositivo/navegador.');
      }
      if (typeof window.BarcodeDetector !== 'function') {
        if (hint) hint.textContent = 'Leitura por câmera não suportada neste navegador';
        if (wrap) wrap.style.display = 'none';
        setScanStatus('Este navegador não suporta leitura por câmera. Use o leitor USB ou digite o código abaixo.', '');
        return;
      }
      var formats = [];
      if (typeof window.BarcodeDetector.getSupportedFormats === 'function') {
        try {
          var supported = await window.BarcodeDetector.getSupportedFormats();
          formats = ['qr_code', 'code_128', 'code_39', 'ean_13', 'data_matrix'].filter(function (f) { return supported.indexOf(f) !== -1; });
        } catch (e) {}
      }
      scanState.detector = formats.length ? new window.BarcodeDetector({ formats: formats }) : new window.BarcodeDetector();
      setScanStatus('Solicitando acesso à câmera…', '');
      scanState.stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 960 } },
        audio: false
      });
      if (video) {
        video.srcObject = scanState.stream;
        try { await video.play(); } catch (e) {}
      }
      if (hint) hint.textContent = 'Aponte para o QR Code ou código de barras do instrumento';
      scanState.running = true;
      setScanStatus('Câmera ativa — aponte para o código do instrumento.', '');
      scanLoop();
    } catch (err) {
      if (wrap) wrap.style.display = 'none';
      setScanStatus('Câmera indisponível ou permissão negada. Use o leitor USB ou digite o código abaixo.', 'err');
      try { if (window.VoithDiagnostics) VoithDiagnostics.capture('scanner', 'Falha ao abrir câmera', { message: String(err && err.message || err) }); } catch (e) {}
    } finally {
      scanState.starting = false;
    }
  }

  function openScannerModal(opts) {
    opts = opts || {};
    injectCss();
    var el = ensureScannerModal();
    scanState.opts = Object.assign({ mode: 'lookup', continuous: false }, opts);
    scanState.lastCode = '';
    scanState.lastAt = 0;
    var wrap = $('vpScanCamWrap');
    if (wrap) wrap.style.display = '';
    var hint = $('vpScanModeHint');
    if (hint) {
      hint.textContent = scanState.opts.mode === 'ronda'
        ? 'Modo Ronda • leitura contínua: cada item lido é marcado automaticamente.'
        : (scanState.opts.mode === 'custody' ? 'Modo Cautela expressa' : (scanState.opts.mode === 'return' ? 'Modo Devolução' : 'Leitura única'));
    }
    var sub = $('vpScanSub');
    if (sub) sub.textContent = scanState.opts.mode === 'ronda' ? 'Ronda de recolhimento — leitura contínua' : 'Câmera, leitor USB ou digitação manual';
    var inp = $('vpScanManualInput');
    if (inp) inp.value = '';
    setScanStatus('Iniciando câmera…', '');
    showOverlay('vpScannerModal');
    startScannerCamera();
  }

  function closeScannerModal() {
    stopScannerCamera();
    closeOverlay('vpScannerModal');
  }

  async function handleScanDetected(raw) {
    var s = String(raw == null ? '' : raw).trim();
    if (!s) return;
    var now = Date.now();
    if (s === scanState.lastCode && (now - scanState.lastAt) < 1800) return;
    scanState.lastCode = s;
    scanState.lastAt = now;
    await processScanCode(s, { source: 'camera' });
  }

  async function processScanCode(raw, info) {
    info = info || {};
    var opts = scanState.opts || {};
    var found = findItemByScan(raw);
    if (!found.item) {
      setScanStatus('Código "' + (found.code || raw) + '" não encontrado no inventário.', 'err');
      if (info.source !== 'camera') toast('Código não encontrado: ' + (found.code || raw), 'err');
      return false;
    }
    var item = found.item;
    var label = item.code + ' — ' + item.desc;
    var approxNote = found.approx ? ' (≈ aproximado)' : '';

    if (opts.mode === 'ronda') {
      markItemForRonda(item);
      setScanStatus('✓ ' + label + approxNote + ' marcado na ronda.', 'ok');
      if (info.source === 'manual') { var inp = $('vpScanManualInput'); if (inp) inp.value = ''; }
      return true;
    }

    setScanStatus('✓ ' + label + approxNote, 'ok');
    stopScannerCamera();
    closeOverlay('vpScannerModal');

    if (opts.mode === 'custody') {
      beginExpressCustody(item);
      return true;
    }
    if (opts.mode === 'return') {
      await beginExpressReturn(item);
      return true;
    }
    if (typeof opts.onFound === 'function') {
      try { opts.onFound(item, found); } catch (e) {}
      return true;
    }
    openScanActionModal(item, found);
    return true;
  }

  function markItemForRonda(item) {
    if (!window.VoithDB) return;
    var eligible = g('getRondaEligibleItems') ? window.getRondaEligibleItems() : instruments();
    var inScope = eligible.some(function (x) { return Number(x.id) === Number(item.id); });
    if (!inScope) {
      toast(item.code + ' está fora do escopo/filtro atual da ronda.', 'warn');
      return;
    }
    if (window.VoithDB.state.rondaMissing) window.VoithDB.state.rondaMissing.delete(Number(item.id));
    persistRondaMissing();
    if (g('toggleRondaItem')) window.toggleRondaItem(item.id, true);
    else if (VoithDB.state.rondaChecked) { VoithDB.state.rondaChecked.add(Number(item.id)); if (VoithDB.persistRondaChecked) VoithDB.persistRondaChecked(); }
  }

  function ensureRondaMissing() {
    if (!window.VoithDB || !VoithDB.state) return new Set();
    if (!VoithDB.state.rondaMissing || typeof VoithDB.state.rondaMissing.has !== 'function') {
      var arr = storageGet(KEYS.rondaMissing, []);
      VoithDB.state.rondaMissing = new Set((Array.isArray(arr) ? arr : []).map(Number).filter(Boolean));
    }
    return VoithDB.state.rondaMissing;
  }
  function persistRondaMissing() {
    var set = ensureRondaMissing();
    storageSet(KEYS.rondaMissing, Array.from(set));
  }

  /* ===================== AÇÕES EXPRESSAS ===================== */
  function ensureScanActionModal() {
    return ensureOverlay('vpScanActionModal',
      '<div class="vfo-modal">' +
        '<div class="vfo-head">' +
          '<div><h3><svg class="vp-ico" aria-hidden="true"><use href="#i-bolt"/></svg> Ações do Instrumento</h3><p id="vpScanActionSub">Selecione uma ação rápida</p></div>' +
          '<button type="button" class="vfo-x" onclick="closeScanActionModal()" aria-label="Fechar ações">&times;</button>' +
        '</div>' +
        '<div class="vfo-body" id="vpScanActionBody"></div>' +
      '</div>');
  }

  function openScanActionModal(item, found) {
    if (!item) return;
    injectCss();
    ensureScanActionModal();
    var body = $('vpScanActionBody');
    var sub = $('vpScanActionSub');
    if (sub) sub.textContent = item.code + (found && found.approx ? ' (≈ código aproximado)' : '');
    var eff = g('getEffectiveStatus') ? window.getEffectiveStatus(item) : item.status;
    var hasCust = Boolean(String(item.custodyHolder || '').trim());
    var isEd = isEditor();
    var html = '' +
      '<div class="vfo-row" style="justify-content:space-between;align-items:flex-start">' +
        '<div><div style="font-family:JetBrains Mono,monospace;font-weight:800;font-size:18px;color:#004c97">' + esc(item.code) + '</div>' +
        '<div style="font-weight:700;font-size:14px;margin-top:2px">' + esc(item.desc || '') + '</div>' +
        '<div class="vfo-muted" style="margin-top:4px">' + esc(item.setor || '-') + ' • ' + esc(item.local || 'Sem local') + ' • Val.: ' + esc(g('toBRDateStr') ? window.toBRDateStr(item.proxCal) || '-' : (item.proxCal || '-')) + '</div></div>' +
        '<div class="vfo-col" style="align-items:flex-end;flex:0 0 auto"><span class="vfo-chip ' + (eff === 'VENCIDA' ? 'vfo-chip-red' : (eff === 'PRÓXIMA DO VENCIMENTO' ? 'vfo-chip-amber' : 'vfo-chip-green')) + '">' + esc(eff || '-') + '</span>' +
        (hasCust ? '<span class="vfo-chip vfo-chip-amber">Em posse: ' + esc(item.custodyHolder) + '</span>' : '') + '</div>' +
      '</div>' +
      '<div class="vfo-action-grid">' +
        '<button type="button" class="vfo-action-btn" onclick="closeScanActionModal(); openInspectorModal(' + Number(item.id) + ')"><span>📋</span><span>Abrir ficha completa<small>Ver histórico e editar dados</small></span></button>' +
        '<button type="button" class="vfo-action-btn" onclick="closeScanActionModal(); openCustodyForItem(' + Number(item.id) + ')"><span>🤝</span><span>' + (hasCust ? 'Registrar devolução<small>Encerrar cautela ativa</small>' : 'Dar cautela<small>Retirada expressa de campo</small>') + '</span></button>' +
        (isEd ? '<button type="button" class="vfo-action-btn" onclick="vfoTransferItem(' + Number(item.id) + ')"><span>🔁</span><span>Transferir posse<small>Trocar responsável pela guarda</small></span></button>' : '') +
        '<button type="button" class="vfo-action-btn" onclick="closeScanActionModal(); vfoPrintItemLabel(' + Number(item.id) + ')"><span>🏷️</span><span>Imprimir etiqueta<small>QR Code + Code 128</small></span></button>' +
        '<button type="button" class="vfo-action-btn" onclick="closeScanActionModal(); vfoOpenLabelModal([], { local: ' + JSON.stringify(item.local || '').replace(/"/g, '&quot;') + ' })"><span>🗂️</span><span>Folha do armário<small>' + esc(item.local || 'Sem localização') + '</small></span></button>' +
      '</div>' +
      (g('copyTextToClipboard') ? '<button type="button" class="vfo-btn vfo-btn-ghost vfo-btn-sm" onclick="vfoCopyItem(' + Number(item.id) + ')">Copiar dados do instrumento</button>' : '');
    body.innerHTML = html;
    showOverlay('vpScanActionModal');
  }

  function closeScanActionModal() { closeOverlay('vpScanActionModal'); }

  function beginExpressCustody(item) {
    if (!isEditor()) { if (g('openLoginModal')) window.openLoginModal(); return; }
    if (g('openCustodyForItem')) {
      window.openCustodyForItem(item.id);
      setTimeout(function () {
        var holder = $('custHolderInp');
        if (holder && !holder.value.trim() && window.VoithDB && VoithDB.state.session) {
          holder.value = VoithDB.state.session.displayName || VoithDB.state.session.username || '';
        }
        var reason = $('custReasonInp');
        if (reason && !reason.value.trim()) reason.value = 'Retirada expressa via leitura de código';
      }, 90);
    }
  }

  async function beginExpressReturn(item) {
    if (!isEditor()) { if (g('openLoginModal')) window.openLoginModal(); return; }
    var hasCust = Boolean(String(item.custodyHolder || '').trim());
    if (!hasCust) { toast(item.code + ' não está em cautela.', 'warn'); return; }
    var doReturn = function () {
      if (g('openCustodyForItem')) window.openCustodyForItem(item.id);
      setTimeout(function () {
        if (g('confirmCustodyReturn')) { try { window.confirmCustodyReturn(); } catch (e) {} }
        else toast('Confirme a devolução na janela de cautela.', 'warn');
      }, 90);
    };
    if (g('openConfirmModal')) {
      window.openConfirmModal('Registrar devolução', 'Confirmar devolução de ' + item.code + ' (' + item.desc + ')? Em posse de: ' + item.custodyHolder + '.', doReturn);
    } else doReturn();
  }

  window.vfoTransferItem = function (id) {
    var item = instruments().find(function (x) { return Number(x.id) === Number(id); });
    if (!item) return;
    if (!isEditor()) { if (g('openLoginModal')) window.openLoginModal(); return; }
    if (g('openCustodyForItem')) {
      window.openCustodyForItem(item.id);
      setTimeout(function () {
        var holder = $('custHolderInp');
        if (holder) holder.value = '';
        var reason = $('custReasonInp');
        if (reason) reason.value = 'Transferência de posse';
        if (holder) holder.focus();
      }, 90);
    }
  };

  window.vfoCopyItem = function (id) {
    var item = instruments().find(function (x) { return Number(x.id) === Number(id); });
    if (!item || !g('copyTextToClipboard')) return;
    var lines = [item.code + ' — ' + item.desc, 'Setor: ' + (item.setor || '-'), 'Local: ' + (item.local || 'Sem local'), 'Resp.: ' + (item.resp || '-'), 'Próx. calibração: ' + (g('toBRDateStr') ? window.toBRDateStr(item.proxCal) || '-' : item.proxCal || '-')];
    if (item.custodyHolder) lines.push('Em posse: ' + item.custodyHolder + (item.custodyDate ? ' desde ' + item.custodyDate : ''));
    window.copyTextToClipboard(lines.join('\n'), 'Dados de ' + item.code + ' copiados!');
  };

  /* ===================== ETIQUETAS ===================== */
  function normalizeLabelItems(itemsOrIds) {
    if (!itemsOrIds) return [];
    var all = instruments();
    var out = [];
    itemsOrIds.forEach(function (x) {
      if (x && typeof x === 'object' && x.code) out.push(x);
      else {
        var f = all.find(function (i) { return Number(i.id) === Number(x); });
        if (f) out.push(f);
      }
    });
    return out;
  }

  function buildLabelHtml(item, opts) {
    opts = opts || {};
    var code = String(item.code || '').trim() || ('ID-' + item.id);
    var desc = String(item.desc || '').slice(0, 46);
    var local = String(item.local || '').slice(0, 32);
    var mode = opts.mode || 'both';
    var qr = '';
    var bc = '';
    try {
      if (mode === 'qr' || mode === 'both') qr = window.VoithCodes ? window.VoithCodes.qrSvg(code, { ecc: 'M', margin: 2, title: code }) : '';
      if (mode === 'code128' || mode === 'both') bc = window.VoithCodes ? window.VoithCodes.code128Svg(code, { height: opts.barHeight || 38, moduleWidth: 1.6, showText: false, margin: 6 }) : '';
    } catch (e) {}
    return '<div class="print-label">' +
      (qr ? '<div class="label-qr">' + qr + '</div>' : '') +
      '<div class="label-info">' +
        (bc ? '<div class="label-barcode">' + bc + '</div>' : '') +
        '<div class="label-code">' + esc(code) + '</div>' +
        (desc ? '<div class="label-desc">' + esc(desc) + '</div>' : '') +
        (local ? '<div class="label-local">' + esc(local) + '</div>' : '') +
      '</div>' +
    '</div>';
  }

  function labelPrintCss(sizeKey) {
    var dims = {
      small: { w: '50mm', h: '24mm', qr: '15mm', cols: 4, font: '7.5pt' },
      medium: { w: '64mm', h: '32mm', qr: '20mm', cols: 3, font: '8.5pt' },
      large: { w: '78mm', h: '42mm', qr: '26mm', cols: 2, font: '9.5pt' }
    };
    var d = dims[sizeKey] || dims.medium;
    return '@page{size:A4;margin:7mm}' +
      '*{box-sizing:border-box}' +
      'body{font-family:Segoe UI,Arial,sans-serif;margin:0;color:#0f172a;background:#fff}' +
      '.toolbar{position:sticky;top:0;background:#001833;color:#fff;padding:10px 14px;display:flex;align-items:center;justify-content:space-between;gap:10px;z-index:5}' +
      '.toolbar h1{font-size:13px;margin:0;letter-spacing:.04em}' +
      '.toolbar button{padding:8px 18px;border-radius:8px;border:0;background:#00a8e8;color:#001429;font-weight:800;cursor:pointer}' +
      '.sheet{padding:8mm 6mm;display:grid;grid-template-columns:repeat(' + d.cols + ',1fr);gap:3mm}' +
      '.print-label{width:' + d.w + ';height:' + d.h + ';border:1px solid #94a3b8;border-radius:2mm;padding:1.5mm;display:flex;gap:1.5mm;align-items:center;overflow:hidden;page-break-inside:avoid;break-inside:avoid;background:#fff;font-size:' + d.font + '}' +
      '.label-qr{flex:0 0 auto;width:' + d.qr + ';height:' + d.qr + '}' +
      '.label-qr svg{width:100%;height:100%;display:block}' +
      '.label-info{flex:1;min-width:0;display:flex;flex-direction:column;justify-content:center;gap:.6mm}' +
      '.label-barcode svg{width:100%;height:8mm;display:block}' +
      '.label-code{font-family:Consolas,monospace;font-weight:800;font-size:1.15em;line-height:1.1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}' +
      '.label-desc{font-size:.86em;line-height:1.15;overflow:hidden;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical}' +
      '.label-local{font-size:.8em;color:#475569;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}' +
      '.cabinet-head{grid-column:1/-1;border-bottom:2px solid #004c97;padding:2mm 0;margin-bottom:1mm;display:flex;justify-content:space-between;align-items:flex-end}' +
      '.cabinet-head strong{font-size:13pt}' +
      '.cabinet-head span{font-size:9pt;color:#475569}' +
      '@media print{.toolbar{display:none}.sheet{padding:0}}';
  }

  function openLabelPrintWindow(items, opts) {
    opts = opts || {};
    if (!items.length) { toast('Nenhum instrumento para imprimir etiquetas.', 'warn'); return; }
    var copies = Math.max(1, Math.min(20, Number(opts.copies) || 1));
    var w = window.open('', '_blank', 'width=1020,height=780');
    if (!w) {
      toast('Bloqueador de pop-up impediu abrir a impressão. Libere pop-ups para este site.', 'err');
      return;
    }
    var labelsHtml = '';
    items.forEach(function (it) {
      for (var c = 0; c < copies; c++) labelsHtml += buildLabelHtml(it, opts);
    });
    var header = opts.cabinet ? '<div class="cabinet-head"><strong>Folha de Armário — ' + esc(opts.cabinet) + '</strong><span>' + items.length + ' item(ns) • ' + new Date().toLocaleString('pt-BR') + '</span></div>' : '';
    var title = opts.cabinet ? ('Etiquetas — ' + opts.cabinet) : ('Etiquetas — ' + items.length + ' item(ns)');
    w.document.write('<!DOCTYPE html><html lang="pt-BR"><head><meta charset="UTF-8"><title>' + esc(title) + '</title><style>' + labelPrintCss(opts.size) + '</style></head><body>' +
      '<div class="toolbar"><h1>VOITH TURBO • ' + esc(title) + '</h1><button onclick="window.print()">Imprimir / Salvar PDF</button></div>' +
      '<div class="sheet">' + header + labelsHtml + '</div></body></html>');
    w.document.close();
    setTimeout(function () { try { w.focus(); w.print(); } catch (e) {} }, 500);
    storageSet(KEYS.lastLabels, { ids: items.map(function (x) { return x.id; }), opts: { mode: opts.mode || 'both', size: opts.size || 'medium', copies: copies, cabinet: opts.cabinet || '' }, ts: Date.now() });
  }

  function ensureLabelModal() {
    return ensureOverlay('vpLabelModal',
      '<div class="vfo-modal vfo-wide">' +
        '<div class="vfo-head">' +
          '<div><h3><svg class="vp-ico" aria-hidden="true"><use href="#i-print"/></svg> Etiquetas QR + Code 128</h3><p id="vpLabelSub">Impressão em lote • 100% local/offline</p></div>' +
          '<button type="button" class="vfo-x" onclick="closeLabelModal()" aria-label="Fechar etiquetas">&times;</button>' +
        '</div>' +
        '<div class="vfo-body" id="vpLabelBody"></div>' +
        '<div class="vfo-foot">' +
          '<div class="vfo-row">' +
            '<button type="button" class="vfo-btn vfo-btn-ghost vfo-btn-sm" onclick="vfoReprintLastLabels()">Reimprimir últimas</button>' +
            '<button type="button" class="vfo-btn vfo-btn-ghost vfo-btn-sm" onclick="closeLabelModal()">Fechar</button>' +
          '</div>' +
          '<button type="button" class="vfo-btn vfo-btn-primary" id="vpLabelPrintBtn" onclick="vfoExecuteLabelPrint()">Imprimir etiquetas</button>' +
        '</div>' +
      '</div>');
  }

  window.vfoOpenLabelModal = function (itemsOrIds, defaults) {
    injectCss();
    ensureLabelModal();
    defaults = defaults || {};
    var items = itemsOrIds && itemsOrIds.length ? normalizeLabelItems(itemsOrIds) : null;
    var presetLocal = defaults.local || '';
    var body = $('vpLabelBody');
    var locals = Array.from(new Set(instruments().map(function (i) { return String(i.local || '').trim(); }).filter(Boolean))).sort(function (a, b) { return a.localeCompare(b, 'pt-BR', { numeric: true }); });
    var last = storageGet(KEYS.lastLabels, null);
    var sourceOptions = '';
    if (!items) {
      sourceOptions =
        '<div class="vfo-col"><label class="vfo-muted" for="vpLabelSource">Origem dos itens</label>' +
        '<select id="vpLabelSource" class="vfo-input" onchange="vfoLabelSourceChanged()">' +
          '<option value="filtered">Inventário filtrado atual</option>' +
          '<option value="selected">Selecionados no inventário</option>' +
          '<option value="all">Toda a frota (' + instruments().length + ')</option>' +
          '<option value="local">Por armário / local…</option>' +
        '</select></div>' +
        '<div class="vfo-col" id="vpLabelLocalWrap" style="display:none"><label class="vfo-muted" for="vpLabelLocalSel">Armário / local</label>' +
        '<select id="vpLabelLocalSel" class="vfo-input">' + locals.map(function (l) { return '<option value="' + esc(l) + '"' + (l === presetLocal ? ' selected' : '') + '>' + esc(l) + '</option>'; }).join('') + '</select></div>';
    }
    body.innerHTML =
      '<div id="vpLabelSummary" class="vfo-scan-status"></div>' +
      (items ? '<div class="vfo-label-grid">' + items.slice(0, 6).map(function (it) { return buildLabelHtml(it, {}); }).join('') + '</div>' + (items.length > 6 ? '<div class="vfo-muted">Pré-visualização dos 6 primeiros itens.</div>' : '') :
        '<div class="vfo-row" style="align-items:flex-end">' + sourceOptions + '</div>') +
      '<div class="vfo-row" style="align-items:flex-end">' +
        '<div class="vfo-col"><label class="vfo-muted" for="vpLabelMode">Conteúdo</label><select id="vpLabelMode" class="vfo-input"><option value="both">QR Code + Code 128</option><option value="qr">Somente QR Code</option><option value="code128">Somente Code 128</option></select></div>' +
        '<div class="vfo-col"><label class="vfo-muted" for="vpLabelSize">Tamanho</label><select id="vpLabelSize" class="vfo-input"><option value="small">Pequena 50×24 mm</option><option value="medium" selected>Média 64×32 mm</option><option value="large">Grande 78×42 mm</option></select></div>' +
        '<div class="vfo-col" style="max-width:110px"><label class="vfo-muted" for="vpLabelCopies">Cópias</label><input id="vpLabelCopies" class="vfo-input" type="number" min="1" max="20" value="1"></div>' +
      '</div>' +
      '<div class="vfo-muted">' + (last && last.ids && last.ids.length ? ('Última impressão: ' + new Date(last.ts).toLocaleString('pt-BR') + ' • ' + last.ids.length + ' item(ns).') : 'Cada etiqueta contém QR Code e código de barras para leitura por câmera ou leitor USB.') + '</div>';
    ensureLabelsModalState = { fixedItems: items, presetLocal: presetLocal };
    if (!items && presetLocal) {
      var sel = $('vpLabelSource');
      if (sel) sel.value = 'local';
      var wrap = $('vpLabelLocalWrap');
      if (wrap) wrap.style.display = '';
    }
    updateLabelSummary();
    showOverlay('vpLabelModal');
  };

  var ensureLabelsModalState = { fixedItems: null, presetLocal: '' };

  function getLabelModalItems() {
    if (ensureLabelsModalState.fixedItems) return ensureLabelsModalState.fixedItems.slice();
    var src = $('vpLabelSource') ? $('vpLabelSource').value : 'filtered';
    var all = instruments();
    if (src === 'all') return all.slice();
    if (src === 'selected') {
      var ids = (window.VoithDB && VoithDB.state.selectedIds) ? VoithDB.state.selectedIds : new Set();
      return all.filter(function (i) { return ids.has(i.id); });
    }
    if (src === 'local') {
      var loc = $('vpLabelLocalSel') ? $('vpLabelLocalSel').value : ensureLabelsModalState.presetLocal;
      return all.filter(function (i) { return String(i.local || '').trim() === loc; });
    }
    if (g('getFilteredInventory')) { try { return window.getFilteredInventory() || []; } catch (e) {} }
    return all.slice();
  }

  window.vfoLabelSourceChanged = function () {
    var src = $('vpLabelSource') ? $('vpLabelSource').value : '';
    var wrap = $('vpLabelLocalWrap');
    if (wrap) wrap.style.display = src === 'local' ? '' : 'none';
    updateLabelSummary();
  };

  function updateLabelSummary() {
    var el = $('vpLabelSummary');
    if (!el) return;
    var items = getLabelModalItems();
    el.textContent = items.length ? (items.length + ' instrumento(s) pronto(s) para etiquetar.') : 'Nenhum instrumento na origem selecionada.';
    el.className = 'vfo-scan-status' + (items.length ? ' ok' : ' err');
  }

  window.vfoExecuteLabelPrint = function () {
    var items = getLabelModalItems();
    if (!items.length) { toast('Nenhum instrumento selecionado para etiquetas.', 'warn'); return; }
    var opts = {
      mode: $('vpLabelMode') ? $('vpLabelMode').value : 'both',
      size: $('vpLabelSize') ? $('vpLabelSize').value : 'medium',
      copies: $('vpLabelCopies') ? $('vpLabelCopies').value : 1
    };
    var src = $('vpLabelSource') ? $('vpLabelSource').value : '';
    if (src === 'local' && $('vpLabelLocalSel')) opts.cabinet = $('vpLabelLocalSel').value;
    else if (ensureLabelsModalState.presetLocal) opts.cabinet = ensureLabelsModalState.presetLocal;
    openLabelPrintWindow(items, opts);
    closeLabelModal();
  };

  window.closeLabelModal = function () { closeOverlay('vpLabelModal'); };

  window.vfoReprintLastLabels = function () {
    var last = storageGet(KEYS.lastLabels, null);
    if (!last || !last.ids || !last.ids.length) { toast('Nenhuma etiqueta impressa anteriormente.', 'warn'); return; }
    var items = normalizeLabelItems(last.ids);
    if (!items.length) { toast('Os instrumentos da última impressão não estão mais no inventário.', 'warn'); return; }
    var opts = Object.assign({}, last.opts || {});
    openLabelPrintWindow(items, opts);
    closeLabelModal();
  };

  window.vfoPrintItemLabel = function (id) {
    var item = instruments().find(function (x) { return Number(x.id) === Number(id); });
    if (!item) return;
    var opts = { mode: 'both', size: 'medium', copies: 1 };
    openLabelPrintWindow([item], opts);
  };

  function openLabelsForCurrentFilter() {
    window.vfoOpenLabelModal([]);
  }

  /* ===================== CENTRAL DE PENDÊNCIAS ===================== */
  function parseDateFlexible(v) {
    if (window.VoithSearch && window.VoithSearch.parseDateInput) {
      try { return window.VoithSearch.parseDateInput(String(v || '').split(' ')[0]); } catch (e) {}
    }
    if (g('parseDateBR')) return window.parseDateBR(v);
    return null;
  }
  function daysDiff(a, b) {
    if (g('daysBetween')) return window.daysBetween(a, b);
    return Math.round((b - a) / 86400000);
  }

  function computePendencies(state, ref, helpers) {
    helpers = helpers || {};
    var list = (state && state.instruments) || [];
    var history = (state && state.history) || [];
    var getStatus = helpers.getStatus || function (it) {
      if (g('getEffectiveStatus')) return window.getEffectiveStatus(it, ref);
      return it.status || 'EM DIA';
    };
    var parseD = helpers.parseDate || parseDateFlexible;
    var diff = helpers.daysBetween || daysDiff;

    var groups = [];
    function pushGroup(key, title, tone, icon, desc, items, actions) {
      if (!items || !items.length) return;
      groups.push({ key: key, title: title, tone: tone, icon: icon, desc: desc, items: items, actions: actions || [] });
    }

    var overdue = [], soon = [], noLoc = [], noDate = [], custodyLate = [], inCustody = [], labLate = [], repair = [];
    list.forEach(function (it) {
      var st = getStatus(it);
      if (st === 'VENCIDA') overdue.push(it);
      else if (st === 'PRÓXIMA DO VENCIMENTO') soon.push(it);
      if (!String(it.local || '').trim()) noLoc.push(it);
      if (!parseD(it.proxCal)) noDate.push(it);
      if (String(it.custodyHolder || '').trim()) {
        inCustody.push(it);
        var cd = parseD(String(it.custodyDate || '').split(' ')[0]);
        if (cd && diff(cd, ref) > 7) custodyLate.push(it);
      }
      if (st === 'EM REPARO' || st === 'AGUARDANDO CALIBRAÇÃO') repair.push(it);
    });
    history.forEach(function (h) {
      if (!h || h.status === 'CONCLUÍDO') return;
      var dp = parseD(h.datePrev);
      var de = parseD(h.dateEnvio);
      var late = dp ? diff(ref, dp) < 0 : false;
      if (!late && de) late = diff(de, ref) > 30;
      if (late) labLate.push(h);
    });

    pushGroup('overdue', 'Vencidos', 'red', 'i-triangle-exclamation', 'Instrumentos com calibração vencida — prioridade máxima.', overdue, ['ronda', 'inventory', 'copy']);
    pushGroup('soon', 'Vencem em até 30 dias', 'amber', 'i-clock', 'Planeje a recolha antes do vencimento.', soon, ['ronda', 'inventory', 'copy']);
    pushGroup('noLoc', 'Sem localização', 'amber', 'i-location-dot', 'Itens sem armário/bancada definidos — regularize o cadastro.', noLoc, ['inventory', 'copy']);
    pushGroup('noDate', 'Pendência de data', 'slate', 'i-calendar', 'Sem próxima data de calibração válida.', noDate, ['inventory', 'copy']);
    pushGroup('custodyLate', 'Cautelas com mais de 7 dias', 'amber', 'i-handshake', 'Instrumentos fora do armário há mais de uma semana.', custodyLate, ['inventory', 'copy']);
    pushGroup('labLate', 'Laboratório atrasado / acima do SLA (30 dias)', 'red', 'i-flask-vial', 'Envios externos sem retorno na data prevista.', labLate, ['lab', 'copy']);
    pushGroup('repair', 'Em reparo / aguardando calibração', 'blue', 'i-wrench', 'Itens parados aguardando manutenção ou calibração.', repair, ['inventory', 'copy']);
    pushGroup('inCustody', 'Em cautela (ativos)', 'blue', 'i-handshake', 'Todos os instrumentos atualmente em posse de alguém.', inCustody, ['inventory', 'copy']);

    return groups;
  }

  function pendencyCount() {
    try {
      var groups = computePendencies(window.VoithDB ? VoithDB.state : {}, refDate());
      var keys = { overdue: 1, noLoc: 1, noDate: 1, labLate: 1 };
      var total = 0;
      groups.forEach(function (gr) { if (keys[gr.key]) total += gr.items.length; });
      return total;
    } catch (e) { return 0; }
  }

  function ensurePendenciesModal() {
    return ensureOverlay('vpPendenciesModal',
      '<div class="vfo-modal vfo-wide">' +
        '<div class="vfo-head">' +
          '<div><h3><svg class="vp-ico" aria-hidden="true"><use href="#i-bell"/></svg> Central de Pendências</h3><p id="vpPendSub">Atrasos, cadastros incompletos, cautelas e laboratório</p></div>' +
          '<button type="button" class="vfo-x" onclick="closePendenciesCenter()" aria-label="Fechar pendências">&times;</button>' +
        '</div>' +
        '<div class="vfo-body" id="vpPendBody"></div>' +
        '<div class="vfo-foot">' +
          '<span class="vfo-muted" id="vpPendFoot"></span>' +
          '<button type="button" class="vfo-btn vfo-btn-ghost vfo-btn-sm" onclick="closePendenciesCenter()">Fechar</button>' +
        '</div>' +
      '</div>', true);
  }

  function toneChip(tone) {
    return tone === 'red' ? 'vfo-chip-red' : (tone === 'amber' ? 'vfo-chip-amber' : (tone === 'blue' ? 'vfo-chip-blue' : (tone === 'green' ? 'vfo-chip-green' : 'vfo-chip-slate')));
  }

  window.openPendenciesCenter = function () {
    injectCss();
    ensurePendenciesModal();
    var groups = computePendencies(window.VoithDB ? VoithDB.state : {}, refDate());
    lastPendencyGroups = groups;
    window.__vfoPendencyGroups = groups;
    var body = $('vpPendBody');
    var total = groups.reduce(function (s, gr) { return s + gr.items.length; }, 0);
    var sub = $('vpPendSub');
    if (sub) sub.textContent = total + ' pendência(s) em ' + groups.length + ' categoria(s) • Ref.: ' + (g('formatDateBR') ? window.formatDateBR(refDate()) : refDate().toLocaleDateString('pt-BR'));
    if (!groups.length) {
      body.innerHTML = '<div class="vfo-scan-status ok">Tudo em ordem! Nenhuma pendência encontrada na referência atual.</div>';
      showOverlay('vpPendenciesModal');
      return;
    }
    body.innerHTML = '<div class="vfo-pend-grid">' + groups.map(function (gr) {
      var visible = gr.items.slice(0, 6);
      var actionBtns = '';
      if (gr.actions.indexOf('ronda') !== -1) actionBtns += '<button type="button" class="vfo-btn vfo-btn-warn vfo-btn-sm" onclick="vfoPendGo(\'' + gr.key + '\',\'ronda\')">Abrir Ronda</button>';
      if (gr.actions.indexOf('inventory') !== -1) actionBtns += '<button type="button" class="vfo-btn vfo-btn-ghost vfo-btn-sm" onclick="vfoPendGo(\'' + gr.key + '\',\'inventory\')">Ver no Inventário</button>';
      if (gr.actions.indexOf('lab') !== -1) actionBtns += '<button type="button" class="vfo-btn vfo-btn-ghost vfo-btn-sm" onclick="vfoPendGo(\'' + gr.key + '\',\'lab\')">Abrir Lab</button>';
      actionBtns += '<button type="button" class="vfo-btn vfo-btn-ghost vfo-btn-sm" onclick="vfoPendCopy(\'' + gr.key + '\')">Copiar</button>';
      var rows = visible.map(function (it) {
        if (gr.key === 'labLate') {
          return '<button type="button" class="vfo-pend-item" onclick="closePendenciesCenter(); navigateTo(\'lab\');">' +
            '<span><strong style="font-family:JetBrains Mono,monospace;color:#004c97">' + esc(it.code || '-') + '</strong> ' + esc(it.desc || '') + '</span>' +
            '<span class="vfo-chip vfo-chip-red">Prev.: ' + esc(g('toBRDateStr') ? window.toBRDateStr(it.datePrev) || '-' : (it.datePrev || '-')) + '</span></button>';
        }
        var st = g('getEffectiveStatus') ? window.getEffectiveStatus(it, refDate()) : it.status;
        var meta = [it.local || 'Sem local', it.setor].filter(Boolean).join(' • ');
        return '<button type="button" class="vfo-pend-item" onclick="closePendenciesCenter(); openInspectorModal(' + Number(it.id) + ')">' +
          '<span><strong style="font-family:JetBrains Mono,monospace;color:#004c97">' + esc(it.code) + '</strong> ' + esc(it.desc || '') + '<br><span class="vfo-muted">' + esc(meta) + '</span></span>' +
          '<span class="vfo-chip ' + (st === 'VENCIDA' ? 'vfo-chip-red' : (st === 'PRÓXIMA DO VENCIMENTO' ? 'vfo-chip-amber' : 'vfo-chip-slate')) + '">' + esc(st || '-') + '</span></button>';
      }).join('');
      return '<div class="vfo-pend-card">' +
        '<div class="vfo-pend-head">' +
          '<div><div style="font-weight:800;font-size:12px;display:flex;align-items:center;gap:6px"><span class="vfo-chip ' + toneChip(gr.tone) + '">' + (gr.items.length) + '</span> ' + esc(gr.title) + '</div><div class="vfo-muted" style="margin-top:2px">' + esc(gr.desc) + '</div></div>' +
          '<div class="vfo-row" style="gap:4px">' + actionBtns + '</div>' +
        '</div>' +
        rows +
        (gr.items.length > visible.length ? '<div class="vfo-muted" style="padding:6px 12px">+ ' + (gr.items.length - visible.length) + ' outro(s) item(ns)</div>' : '') +
      '</div>';
    }).join('') + '</div>';
    var foot = $('vpPendFoot');
    if (foot) foot.textContent = total + ' item(ns) no total • Clique para abrir a ficha ou usar as ações rápidas.';
    showOverlay('vpPendenciesModal');
  };

  window.closePendenciesCenter = function () { closeOverlay('vpPendenciesModal'); };

  window.vfoPendCopy = function (key) {
    var gr = (window.__vfoPendencyGroups || []).find(function (x) { return x.key === key; });
    if (!gr) return;
    var lines = ['*VOITH TURBO — ' + gr.title.toUpperCase() + ' (' + gr.items.length + ')*'];
    gr.items.forEach(function (it) {
      if (key === 'labLate') lines.push('• ' + (it.code || '-') + ' — ' + (it.desc || '') + ' | Prev.: ' + (g('toBRDateStr') ? window.toBRDateStr(it.datePrev) || '-' : (it.datePrev || '-')));
      else lines.push('• ' + it.code + ' — ' + it.desc + ' | ' + (it.local || 'S/Local') + ' | Val.: ' + (g('toBRDateStr') ? window.toBRDateStr(it.proxCal) || '-' : (it.proxCal || '-')));
    });
    if (g('copyTextToClipboard')) window.copyTextToClipboard(lines.join('\n'), 'Lista copiada!');
  };

  window.vfoPendGo = function (key, dest) {
    var gr = (window.__vfoPendencyGroups || []).find(function (x) { return x.key === key; });
    if (!gr) return;
    closePendenciesCenter();
    if (dest === 'ronda') {
      if (g('openRondaModal')) window.openRondaModal();
      var scope = (key === 'overdue') ? 'VENCIDA' : (key === 'soon' ? 'SOON' : 'URGENT');
      if (g('setRondaScope')) setTimeout(function () { window.setRondaScope(scope); }, 40);
      return;
    }
    if (dest === 'lab') {
      if (g('navigateTo')) window.navigateTo('lab');
      return;
    }
    // Inventário: tenta aplicar filtro direto
    var ids = new Set(gr.items.map(function (x) { return Number(x.id); }));
    if (g('navigateTo')) window.navigateTo('inventory');
    if (key === 'overdue' && g('jumpToInventoryFilter')) { try { window.jumpToInventoryFilter({ status: 'VENCIDA' }); return; } catch (e) {} }
    if (key === 'noLoc' && g('jumpToInventoryFilter')) { try { window.jumpToInventoryFilter({ local: '__NONE__' }); return; } catch (e) {} }
    // Fallback: filtra por código no inventário
    if (gr.items.length === 1 && gr.items[0].code) {
      var inp = $('invSearchInput');
      if (inp) { inp.value = gr.items[0].code; if (g('renderInventoryView')) window.renderInventoryView(); }
    } else if (g('jumpToInventoryFilter')) {
      try { window.jumpToInventoryFilter({ status: key === 'noLoc' ? '' : '' }); } catch (e) {}
    }
  };

  /* ===================== RONDA: INTEGRAÇÃO ===================== */
  async function requestWakeLock() {
    try {
      if (!navigator.wakeLock || wakeLock) return;
      wakeLock = await navigator.wakeLock.request('screen');
      wakeLock.addEventListener('release', function () { wakeLock = null; });
    } catch (e) { wakeLock = null; }
  }
  function releaseWakeLock() {
    try { if (wakeLock && wakeLock.release) wakeLock.release(); } catch (e) {}
    wakeLock = null;
  }

  function enhanceRondaModalDom() {
    var modal = $('rondaModal');
    if (!modal || modal.dataset.vfoEnhanced === '1') return;
    modal.dataset.vfoEnhanced = '1';
    // Botão de leitura na barra de filtros
    var filterInput = $('rondaSearchInp');
    var filterWrap = filterInput ? filterInput.parentElement && filterInput.parentElement.parentElement : null;
    if (filterWrap) {
      var scanWrap = document.createElement('div');
      scanWrap.className = 'vfo-row';
      scanWrap.style.marginTop = '2px';
      scanWrap.style.gridColumn = '1 / -1';
      scanWrap.innerHTML = '<button type="button" class="vfo-btn vfo-btn-primary vfo-btn-sm" onclick="openRondaScanner()"><svg class="vp-ico" aria-hidden="true"><use href="#i-scan"/></svg> Escanear código (contínuo)</button>' +
        '<span class="vfo-muted">Aponte para cada instrumento; a marcação é automática.</span>';
      filterWrap.appendChild(scanWrap);
    }
    // Botão pausar/retomar no rodapé
    var footer = modal.querySelector('.vfo-foot, .px-4.sm\\:px-6.py-3\\.5');
    var clearBtn = footer ? footer.querySelector('button[onclick="clearRondaChecks()"]') : null;
    if (clearBtn && !$('rondaPauseBtn')) {
      var pause = document.createElement('button');
      pause.type = 'button';
      pause.id = 'rondaPauseBtn';
      pause.className = 'px-3 py-2 rounded-lg bg-[#EAF0F6] dark:bg-[#132846] font-bold cursor-pointer ml-1';
      pause.textContent = 'Pausar e sair';
      pause.setAttribute('onclick', 'pauseRondaAndExit()');
      clearBtn.parentNode.appendChild(pause);
    }
  }

  window.openRondaScanner = function () {
    if (!g('openRondaModal')) return;
    openScannerModal({ mode: 'ronda', continuous: true });
  };

  window.pauseRondaAndExit = function () {
    var st = window.VoithDB && VoithDB.state;
    if (st) storageSet(KEYS.rondaSession, { scope: st.rondaScope || 'URGENT', setor: st.rondaSetor || '', ts: Date.now() });
    persistRondaMissing();
    if (g('closeRondaModal')) window.closeRondaModal();
    var n = st && st.rondaChecked ? st.rondaChecked.size : 0;
    toast('Ronda pausada — ' + n + ' marcação(ões) salvas localmente. Retome abrindo a Ronda novamente.', 'ok');
  };

  window.vfoToggleRondaMissing = function (id, missing) {
    id = Number(id);
    if (!id) return;
    var set = ensureRondaMissing();
    if (missing) {
      set.add(id);
      if (window.VoithDB.state.rondaChecked) { window.VoithDB.state.rondaChecked.delete(id); if (VoithDB.persistRondaChecked) VoithDB.persistRondaChecked(); }
    } else {
      set.delete(id);
    }
    persistRondaMissing();
    if (g('renderRondaList')) window.renderRondaList();
  };

  function wrapRonda() {
    var origOpen = g('openRondaModal');
    var origClose = g('closeRondaModal');
    if (origOpen && !origOpen.__vfoWrapped) {
      var wrappedOpen = function () {
        ensureRondaMissing();
        enhanceRondaModalDom();
        try {
          var saved = storageGet(KEYS.rondaSession, null);
          var fresh = saved && (!saved.ts || (Date.now() - saved.ts) < 7 * 86400000);
          if (fresh && window.VoithDB && VoithDB.state && !wrappedOpen.__vfoRestoredSaved) {
            wrappedOpen.__vfoRestoredSaved = true;
            if (saved.setor && !VoithDB.state.rondaSetor) VoithDB.state.rondaSetor = saved.setor;
            if (saved.scope) VoithDB.state.rondaScope = saved.scope;
          }
        } catch (e) {}
        var r = origOpen.apply(this, arguments);
        requestWakeLock();
        return r;
      };
      wrappedOpen.__vfoWrapped = true;
      window.openRondaModal = wrappedOpen;
    }
    if (origClose && !origClose.__vfoWrapped) {
      var wrappedClose = function () {
        stopScannerCamera();
        closeOverlay('vpScannerModal');
        releaseWakeLock();
        return origClose.apply(this, arguments);
      };
      wrappedClose.__vfoWrapped = true;
      window.closeRondaModal = wrappedClose;
    }
    document.addEventListener('visibilitychange', function () {
      if (!document.hidden && $('rondaModal') && !$('rondaModal').classList.contains('hidden')) requestWakeLock();
    });
  }

  /* ===================== KEYBOARD WEDGE ===================== */
  function isTypingTarget(el) {
    if (!el) return false;
    var tag = el.tagName || '';
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
    if (el.isContentEditable) return true;
    return false;
  }

  function attachWedgeListener() {
    document.addEventListener('keydown', function (ev) {
      if (ev.ctrlKey || ev.metaKey || ev.altKey) return;
      var scannerOpen = $('vpScannerModal') && !$('vpScannerModal').classList.contains('hidden');
      if (isTypingTarget(ev.target)) return;
      if (scannerOpen) return;
      // Se há modal aberto de outro tipo, não sequestra digitação
      if (document.body.classList.contains('vp-modal-open')) return;
      var now = Date.now();
      if (ev.key === 'Enter') {
        if (wedge.buf && wedge.buf.length >= 4 && (now - wedge.first) <= 1600) {
          var code = wedge.buf;
          resetWedge();
          ev.preventDefault();
          scanState.opts = Object.assign({ mode: 'lookup', continuous: false }, scanState.opts || {});
          processScanCode(code, { source: 'wedge' }).then(function (ok) {
            if (!ok && g('openCommandPalette')) { /* silencioso */ }
          });
        } else resetWedge();
        return;
      }
      if (ev.key === 'Tab') { resetWedge(); return; }
      if (ev.key && ev.key.length === 1) {
        if (!wedge.buf) wedge.first = now;
        wedge.buf += ev.key;
        wedge.last = now;
        clearTimeout(wedge.timer);
        wedge.timer = setTimeout(resetWedge, 400);
      }
    }, true);
  }
  function resetWedge() {
    wedge.buf = '';
    wedge.first = 0;
    wedge.last = 0;
    if (wedge.timer) { clearTimeout(wedge.timer); wedge.timer = null; }
  }

  /* ===================== DEEP LINK ?q= ===================== */
  function consumeDeepLink() {
    try {
      var url = new URL(window.location.href);
      var q = url.searchParams.get('q') || url.searchParams.get('code') || '';
      var wantScan = url.searchParams.get('scan') === '1';
      if (wantScan) { setTimeout(function () { openScannerModal({}); }, 500); }
      if (!q) return;
      var tryOpen = function (attempt) {
        var list = instruments();
        if (!list.length && attempt < 24) { setTimeout(function () { tryOpen(attempt + 1); }, 250); return; }
        var found = findItemByScan(q);
        if (found.item) {
          if (g('openInspectorModal')) window.openInspectorModal(found.item.id);
          if (found.approx) toast('Código aproximado: abrindo ' + found.item.code, 'warn');
        } else if (g('navigateTo')) {
          window.navigateTo('inventory');
          var inp = $('invSearchInput');
          if (inp) { inp.value = q; if (g('renderInventoryView')) window.renderInventoryView(); inp.dispatchEvent(new Event('input')); }
          toast('Nenhum código exato para "' + q + '" — filtrando o inventário.', 'warn');
        }
        // Limpa parâmetros para não reabrir ao recarregar
        try {
          url.searchParams.delete('q');
          url.searchParams.delete('code');
          url.searchParams.delete('scan');
          window.history.replaceState(window.history.state, '', url.pathname + (url.search || '') + url.hash);
        } catch (e) {}
      };
      setTimeout(function () { tryOpen(0); }, 450);
    } catch (e) {}
  }

  /* ===================== ENTRY POINTS NA INTERFACE ===================== */
  function injectMenuItems() {
    var dd = $('systemMenuDropdown');
    if (dd && !$('vfoMenuScanner')) {
      var divider = document.createElement('div');
      divider.className = 'border-t border-[#DCE4EE] dark:border-[#172E4E] my-1.5';
      dd.appendChild(divider);
      var title = document.createElement('div');
      title.className = 'px-3.5 py-1 text-[10px] font-extrabold uppercase tracking-widest text-slate-400';
      title.textContent = 'Chão de Fábrica & Etiquetas';
      dd.appendChild(title);
      var items = [
        { id: 'vfoMenuScanner', icon: 'i-scan', color: 'text-[#004C97] dark:text-[#00A8E8]', label: 'Escanear Código / QR', fn: "closeSystemMenu(); openScannerModal();" },
        { id: 'vfoMenuPend', icon: 'i-bell', color: 'text-rose-600', label: 'Central de Pendências', fn: "closeSystemMenu(); openPendenciesCenter();" },
        { id: 'vfoMenuLabels', icon: 'i-print', color: 'text-emerald-600', label: 'Imprimir Etiquetas (lote)', fn: "closeSystemMenu(); vfoOpenLabelModal([]);" },
        { id: 'vfoMenuRonda', icon: 'i-clipboard-list', color: 'text-amber-600', label: 'Ronda de Recolhimento', fn: "closeSystemMenu(); openRondaModal();" }
      ];
      items.forEach(function (it) {
        var b = document.createElement('button');
        b.type = 'button';
        b.id = it.id;
        b.className = 'w-full px-3.5 py-2 text-left hover:bg-[#F3F6FA] dark:hover:bg-[#132846] flex items-center gap-2.5 font-semibold cursor-pointer';
        b.setAttribute('onclick', it.fn);
        b.innerHTML = '<svg class="vp-ico ' + it.color + ' w-4 text-center" aria-hidden="true"><use href="#' + it.icon + '"/></svg> ' + it.label;
        dd.appendChild(b);
      });
    }
    var sbOps = document.querySelector('#vpSidebar .ck-sb-tool');
    if (sbOps && !$('vfoSbScanner')) {
      var wrap = sbOps.parentElement;
      var mk = function (id, icon, label, fn, color) {
        var b = document.createElement('button');
        b.type = 'button'; b.id = id; b.className = 'ck-sb-tool vfo-sb-btn';
        b.setAttribute('onclick', fn);
        b.title = label;
        b.innerHTML = '<svg class="vp-ico w-5 text-center ' + color + ' shrink-0" aria-hidden="true"><use href="#' + icon + '"/></svg><span class="ck-sb-label truncate">' + label + '</span>';
        return b;
      };
      wrap.insertBefore(mk('vfoSbScanner', 'i-scan', 'Escanear Código', "closeMobileSidebar(); openScannerModal();", 'text-sky-400'), sbOps);
      var pendBtn = mk('vfoSbPend', 'i-bell', 'Pendências', "closeMobileSidebar(); openPendenciesCenter();", 'text-rose-400');
      wrap.insertBefore(pendBtn, sbOps);
      wrap.insertBefore(mk('vfoSbLabels', 'i-print', 'Etiquetas QR / Barras', "closeMobileSidebar(); vfoOpenLabelModal([]);", 'text-emerald-400'), sbOps);
    }
    // Botão de leitura na topbar ao lado do tema
    var themeBtn = $('themeToggleBtn');
    if (themeBtn && !$('vfoTopScanBtn')) {
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.id = 'vfoTopScanBtn';
      btn.className = 'flex sm:flex w-9 h-9 rounded-lg border border-[#DCE4EE] dark:border-[#23426B] bg-white dark:bg-[#0D1D34] hover:border-[#004C97] dark:hover:border-[#00A8E8] text-[#004C97] dark:text-[#00A8E8] items-center justify-center cursor-pointer transition shrink-0';
      btn.title = 'Escanear código / QR';
      btn.setAttribute('aria-label', 'Escanear código ou QR');
      btn.innerHTML = '<svg class="vp-ico text-xs" aria-hidden="true"><use href="#i-scan"/></svg>';
      btn.addEventListener('click', function () { openScannerModal({}); });
      themeBtn.parentNode.insertBefore(btn, themeBtn.nextSibling);
    }
    // Indicador de pendências no menu
    var pendMenu = $('vfoMenuPend');
    if (pendMenu) {
      var n = pendencyCount();
      if (n > 0 && !pendMenu.querySelector('.vfo-pend-badge')) {
        var badge = document.createElement('span');
        badge.className = 'vfo-pend-badge ml-auto font-mono text-[10px] font-extrabold px-1.5 py-0.5 rounded-full bg-rose-100 text-rose-700';
        badge.textContent = String(n);
        pendMenu.appendChild(badge);
      }
    }
  }

  /* ===================== INIT ===================== */
  function init() {
    injectCss();
    ensureRondaMissing();
    injectMenuItems();
    wrapRonda();
    attachWedgeListener();
    consumeDeepLink();
    var refresh = function () {
      if (document.hidden) return;
      try {
        injectMenuItems();
        var pendMenu = $('vfoMenuPend');
        if (pendMenu) {
          var n = pendencyCount();
          var b = pendMenu.querySelector('.vfo-pend-badge');
          if (n > 0) {
            if (!b) { b = document.createElement('span'); b.className = 'vfo-pend-badge ml-auto font-mono text-[10px] font-extrabold px-1.5 py-0.5 rounded-full bg-rose-100 text-rose-700'; pendMenu.appendChild(b); }
            b.textContent = String(n);
          } else if (b) b.remove();
        }
      } catch (e) {}
    };
    window.addEventListener('voith:render-all', refresh);
    document.addEventListener('visibilitychange', function () { if (!document.hidden) refresh(); });
    refresh();
  }

  window.VoithFieldOps = {
    openScanner: openScannerModal,
    closeScanner: closeScannerModal,
    extractCodeFromScan: extractCodeFromScan,
    findItemByScan: findItemByScan,
    computePendencies: computePendencies,
    printLabels: openLabelPrintWindow,
    openLabelModal: function (items) { window.vfoOpenLabelModal(items || []); },
    reprintLast: function () { window.vfoReprintLastLabels(); },
    buildLabelHtml: buildLabelHtml,
    openPendencies: function () { window.openPendenciesCenter(); },
    _keys: KEYS
  };
  window.openLabelModal = function (items) { window.vfoOpenLabelModal(items || []); };
  window.openScannerModal = openScannerModal;
  window.closeScannerModal = closeScannerModal;
  window.closeScanActionModal = closeScanActionModal;

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
