/* ============================================================================
 * VOITH TURBO — UX PRO (v1.0)
 * Camada de experiência de uso 100% local:
 *  - Aparência: tema claro/escuro/sistema, modo noturno (baixo brilho),
 *    modo fábrica (alto contraste) e modo quiosque; densidade da interface
 *  - Busca unificada no painel: câmera/QR, voz (Web Speech), atalhos "/" e "?"
 *  - Ajuda de atalhos de teclado e Central de Diagnóstico Técnico
 *  - Blindagem de formulários: dupla submissão, datas tolerantes, rascunhos,
 *    aviso de duplicidade canônica
 *  - Pílula de sincronização, barra de progresso, estados de carregamento,
 *    tabelas fixas, acessibilidade de status (ícone + texto) e CSS de impressão
 *  - Ações rápidas de laboratório/inventário (copiar/exportar/etiquetas)
 * Depende de: VoithDB, VoithSearch, VoithFieldOps (opcional) e funções globais.
 * ============================================================================ */
(function () {
  'use strict';
  if (typeof window === 'undefined' || window.VoithUxPro) return;

  var KEYS = {
    themeMode: 'voith_theme_mode_v1',
    density: 'voith_density_v1',
    night: 'voith_night_mode_v1',
    kiosk: 'voith_kiosk_mode_v1',
    drafts: 'voith_drafts_insp_v1'
  };
  var VALID_THEMES = ['light', 'dark', 'system'];
  var VALID_DENSITIES = ['compact', 'cozy', 'spacious'];
  var mql = null;
  var draftTimer = null;
  var inspBaseline = '';
  var inspOpening = false;
  var inspSaving = false;
  var custSaving = false;
  var returnSaving = false;
  var voiceRec = null;
  var voiceActive = false;
  var progressCount = 0;

  function $(id) { return document.getElementById(id); }
  function g(fn) { return typeof window[fn] === 'function' ? window[fn] : null; }
  function toast(msg, tone) { var f = g('showToast'); if (f) f(msg, tone || 'ok'); }
  function esc(v) {
    var f = g('escHtml');
    if (f) return f(v);
    return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) {
      return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c];
    });
  }
  function readLS(key, fallback) {
    try { var raw = localStorage.getItem(key); return raw == null ? fallback : raw; } catch (e) { return fallback; }
  }
  function writeLS(key, value) {
    try { localStorage.setItem(key, value); return true; } catch (e) { return false; }
  }
  function removeLS(key) { try { localStorage.removeItem(key); } catch (e) {} }
  function isModalOpen() {
    var list = document.querySelectorAll('.vp-modal-overlay:not(.hidden), #inspectorOverlay:not(.hidden), #cmdPaletteModal:not(.hidden)');
    for (var i = 0; i < list.length; i++) {
      var el = list[i];
      if (el.style.display === 'none') continue;
      return true;
    }
    return false;
  }
  function isTypingTarget(el) {
    if (!el) return false;
    var tag = String(el.tagName || '').toUpperCase();
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
    return Boolean(el.isContentEditable);
  }
  function fmtDateTime(v) {
    try {
      var d = new Date(v);
      if (isNaN(d.getTime())) return String(v || '');
      return d.toLocaleString('pt-BR');
    } catch (e) { return String(v || ''); }
  }

  /* ===================== PREFERÊNCIAS DE APARÊNCIA ===================== */
  function getThemeMode() {
    var m = readLS(KEYS.themeMode, '');
    if (VALID_THEMES.indexOf(m) !== -1) return m;
    // Migra a preferência antiga (dark booleano) para o novo modelo
    return readLS('voith_dark_mode_v312', '') === 'true' ? 'dark' : 'light';
  }
  function getDensity() {
    var d = readLS(KEYS.density, 'cozy');
    return VALID_DENSITIES.indexOf(d) !== -1 ? d : 'cozy';
  }
  function isNight() { return readLS(KEYS.night, '0') === '1'; }
  function isKiosk() { return readLS(KEYS.kiosk, '0') === '1'; }
  function isFactory() {
    try {
      if (window.VoithDB && VoithDB.KEYS && VoithDB.KEYS.FACTORY_KEY) return readLS(VoithDB.KEYS.FACTORY_KEY, '0') === '1';
    } catch (e) {}
    return document.body.classList.contains('vp-factory-mode');
  }
  function getPrefs() {
    return {
      themeMode: getThemeMode(),
      density: getDensity(),
      night: isNight(),
      kiosk: isKiosk(),
      factory: isFactory()
    };
  }

  function systemPrefersDark() {
    try { return !!(window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches); } catch (e) { return false; }
  }

  function applyThemeMode(mode, persist) {
    if (VALID_THEMES.indexOf(mode) === -1) mode = 'light';
    var wantsDark = mode === 'dark' || (mode === 'system' && systemPrefersDark());
    document.documentElement.classList.toggle('dark', wantsDark);
    var darkKey = (window.VoithDB && VoithDB.KEYS && VoithDB.KEYS.DARK_KEY) || 'voith_dark_mode_v312';
    writeLS(darkKey, wantsDark ? 'true' : 'false');
    writeLS(KEYS.themeMode, mode);
    if (persist) writeLS(KEYS.themeMode, mode);
    if (g('syncThemeIcons')) { try { window.syncThemeIcons(); } catch (e) {} }
    updateMetaThemeColor(wantsDark);
    refreshAppearancePanel();
  }

  function updateMetaThemeColor(wantsDark) {
    try {
      var meta = document.querySelector('meta[name="theme-color"]');
      if (meta) meta.setAttribute('content', (wantsDark || isNight()) ? '#00101f' : '#001833');
    } catch (e) {}
  }

  function applyDensity(d) {
    if (VALID_DENSITIES.indexOf(d) === -1) d = 'cozy';
    var b = document.body.classList;
    b.remove('vp-density-compact', 'vp-density-cozy', 'vp-density-spacious');
    b.add('vp-density-' + d);
    writeLS(KEYS.density, d);
    refreshAppearancePanel();
  }

  function applyNight(on) {
    document.documentElement.classList.toggle('vp-night-mode', !!on);
    writeLS(KEYS.night, on ? '1' : '0');
    updateMetaThemeColor(document.documentElement.classList.contains('dark'));
    refreshAppearancePanel();
  }

  function applyKiosk(on) {
    document.body.classList.toggle('vp-kiosk-mode', !!on);
    writeLS(KEYS.kiosk, on ? '1' : '0');
    refreshAppearancePanel();
  }

  function applyFactoryClass(on) {
    document.body.classList.toggle('vp-factory-mode', !!on);
    var key = (window.VoithDB && VoithDB.KEYS && VoithDB.KEYS.FACTORY_KEY) || 'voith_factory_mode_v16';
    writeLS(key, on ? '1' : '0');
    refreshAppearancePanel();
  }

  function applyAppearance() {
    var mode = getThemeMode();
    applyThemeMode(mode, false);
    applyDensity(getDensity());
    document.documentElement.classList.toggle('vp-night-mode', isNight());
    document.body.classList.toggle('vp-kiosk-mode', isKiosk());
    document.body.classList.toggle('vp-factory-mode', isFactory());
    backgroundRoles();
  }

  function backgroundRoles() {
    // Pequenos reforços de acessibilidade: botão de fechar modais dinâmicos
    try {
      var buttons = document.querySelectorAll('.vfo-x, [data-vp-close]');
      for (var i = 0; i < buttons.length; i++) {
        if (!buttons[i].getAttribute('aria-label')) buttons[i].setAttribute('aria-label', 'Fechar');
      }
    } catch (e) {}
  }

  function setThemeMode(mode) { applyThemeMode(mode, true); toast('Tema: ' + ({ light: 'Claro', dark: 'Escuro', system: 'Automático (sistema)' })[mode] + '.', 'ok'); }
  function setDensity(d) { applyDensity(d); toast('Densidade: ' + ({ compact: 'Compacta', cozy: 'Padrão', spacious: 'Confortável' })[d] + '.', 'ok'); }
  function toggleNight() { var on = !isNight(); applyNight(on); toast(on ? 'Modo Noturno (baixo brilho) ativado.' : 'Modo Noturno desativado.', 'ok'); }
  function toggleFactory() {
    var on = !isFactory();
    if (g('toggleFactoryMode')) { try { window.toggleFactoryMode(); on = isFactory(); } catch (e) { applyFactoryClass(on); } }
    else applyFactoryClass(on);
    refreshAppearancePanel();
  }
  function toggleKiosk() { var on = !isKiosk(); applyKiosk(on); toast(on ? 'Modo Quiosque ativado — toque ampliado para tela fixa.' : 'Modo Quiosque desativado.', 'ok'); }
  function resetAppearance() {
    removeLS(KEYS.themeMode);
    applyThemeMode('light', true);
    applyDensity('cozy');
    applyNight(false);
    applyKiosk(false);
    applyFactoryClass(false);
    toast('Aparência restaurada para o padrão.', 'ok');
  }

  /* ===================== CSS ===================== */
  function injectCss() {
    if ($('voith-ux-pro-css')) return;
    var st = document.createElement('style');
    st.id = 'voith-ux-pro-css';
    st.textContent = [
      /* ===== Tokens e densidades ===== */
      ':root{--vp-space-y:1;--vp-row-pad-y:.55rem;--vp-row-pad-x:.75rem;--vp-font-scale:1;}',
      'body.vp-density-compact{--vp-space-y:.78;--vp-row-pad-y:.35rem;--vp-row-pad-x:.55rem;--vp-font-scale:.95;}',
      'body.vp-density-spacious{--vp-space-y:1.22;--vp-row-pad-y:.75rem;--vp-row-pad-x:.9rem;--vp-font-scale:1.04;}',
      'body.vp-density-compact table td,body.vp-density-compact table th{padding-top:.38rem !important;padding-bottom:.38rem !important;}',
      'body.vp-density-spacious table td,body.vp-density-spacious table th{padding-top:.85rem !important;padding-bottom:.85rem !important;}',
      'body.vp-density-compact .vp-card{padding:1rem !important;}',
      'body.vp-density-compact .space-y-4>*+*,body.vp-density-compact .space-y-5>*+*,body.vp-density-compact .space-y-6>*+*{margin-top:calc(.75rem * var(--vp-space-y)) !important;}',
      'body.vp-density-compact .vp-card input,body.vp-density-compact .vp-card select,body.vp-density-compact .vp-card button{font-size:11.5px;}',
      'body.vp-density-spacious .vp-card{padding:1.6rem !important;}',
      'body.vp-density-spacious input,body.vp-density-spacious select,body.vp-density-spacious textarea{min-height:42px;}',
      /* ===== Modo noturno (baixo brilho) ===== */
      'html.vp-night-mode{background:#080b10;}',
      'html.vp-night-mode body{background:#0b0f16;color:#d6dde6;}',
      'html.vp-night-mode body::before{content:"";position:fixed;inset:0;z-index:9998;pointer-events:none;background:rgba(255,140,40,.10);mix-blend-mode:multiply;}',
      'html.vp-night-mode.dark body::before{background:rgba(255,170,80,.09);mix-blend-mode:soft-light;}',
      'html.vp-night-mode .vp-card,html.vp-night-mode .ck-topbar,html.vp-night-mode .ck-sidebar{filter:brightness(.94) contrast(.96);}',
      /* ===== Modo fábrica (já existente) + reforço ===== */
      'body.vp-factory-mode{--vp-focus:#FFD400;}',
      'body.vp-factory-mode :focus-visible{outline:3px solid var(--vp-focus) !important;outline-offset:2px !important;}',
      /* ===== Modo quiosque ===== */
      'body.vp-kiosk-mode{font-size:105%;}',
      'body.vp-kiosk-mode .ck-sb-tool,body.vp-kiosk-mode .ck-sb-item,body.vp-kiosk-mode .vfo-btn,body.vp-kiosk-mode .vfo-action-btn,body.vp-kiosk-mode button{min-height:44px;}',
      'body.vp-kiosk-mode .ck-topbar{position:sticky;top:0;z-index:45;}',
      'body.vp-kiosk-mode .ck-sidebar{display:none !important;}',
      'body.vp-kiosk-mode #mainContent{margin-left:0 !important;width:100% !important;}',
      'body.vp-kiosk-mode .editor-only:not(.vfo-btn):not(.vfo-action-btn){min-height:40px;}',
      'body.vp-kiosk-mode input,body.vp-kiosk-mode select{font-size:15px !important;min-height:44px;}',
      'body.vp-kiosk-mode .vp-card{padding:1.35rem !important;}',
      'body.vp-kiosk-mode #batchDock{bottom:14px;}',
      /* ===== Tabelas fixas ===== */
      '.vp-card table thead th,#view-inventory table thead th,#view-lab table thead th,#view-custody table thead th{position:sticky;top:0;z-index:3;background:#F7F9FC;}',
      '.dark .vp-card table thead th,.dark #view-inventory table thead th,.dark #view-lab table thead th,.dark #view-custody table thead th{background:#0D1D34;}',
      '.vp-card table tbody tr:hover{background:rgba(0,168,232,.06);}',
      /* ===== Badge de status com ícone ===== */
      '.vp-status-ico{width:11px;height:11px;flex-shrink:0;margin-right:3px;}',
      'span[data-vp-status]{gap:0;white-space:nowrap;}',
      /* ===== Pílula de sincronização e barra de progresso ===== */
      '#cloudPillBtn{width:38px !important;min-width:38px !important;height:38px !important;padding:0 !important;gap:0 !important;border-radius:11px !important;justify-content:center;}',
      '#cloudPillBtn #vpuSyncPillText,#cloudPillBtn #cloudText{display:none !important;}',
      '#cloudPillBtn #cloudDot{background-color:#00A8E8 !important;box-shadow:0 0 0 3px rgba(0,168,232,.16);}',
      'html.dark #cloudPillBtn #cloudDot{background-color:#38BDF8 !important;box-shadow:0 0 0 3px rgba(56,189,248,.18);}',
      '@media(max-width:640px){#cloudPillBtn{padding:0 !important;min-width:34px !important;width:34px !important;height:34px !important;}}',
      '#cloudPillBtn[data-vp-mode="warn"] #cloudDot{animation:vpuPulse 1s ease-in-out infinite;}',
      '@keyframes vpuPulse{0%,100%{opacity:1;transform:scale(1);}50%{opacity:.45;transform:scale(.82);}}',
      '#vpuTopProgress{position:fixed;top:0;left:0;height:3px;width:100%;z-index:140;pointer-events:none;background:transparent;opacity:0;transition:opacity .15s ease;}',
      '#vpuTopProgress.is-active{opacity:1;}',
      '#vpuTopProgress::after{content:"";display:block;height:100%;width:35%;background:linear-gradient(90deg,transparent,#00A8E8,#004C97,#00A8E8,transparent);animation:vpuSlide 1.1s linear infinite;}',
      '@keyframes vpuSlide{from{transform:translateX(-100%);}to{transform:translateX(320%);}}',
      /* ===== Esqueleto / carregamento de view ===== */
      '.vp-view.vpu-view-loading{position:relative;min-height:180px;}',
      '.vp-view.vpu-view-loading::after{content:"";position:absolute;inset:0;z-index:4;border-radius:14px;background:linear-gradient(100deg,rgba(241,245,249,0) 20%,rgba(255,255,255,.55) 45%,rgba(241,245,249,0) 70%),rgba(241,245,249,.55);background-size:200% 100%;animation:vpuShimmer 1s linear infinite;}',
      '.dark .vp-view.vpu-view-loading::after{background:linear-gradient(100deg,rgba(15,23,42,0) 20%,rgba(30,58,95,.6) 45%,rgba(15,23,42,0) 70%),rgba(9,21,39,.4);background-size:200% 100%;}',
      '@keyframes vpuShimmer{from{background-position:180% 0;}to{background-position:-40% 0;}}',
      '.vpu-skeleton{display:inline-block;height:.85rem;border-radius:6px;background:linear-gradient(90deg,#e2e8f0 25%,#f1f5f9 37%,#e2e8f0 63%);background-size:400% 100%;animation:vpuShimmer 1.3s ease infinite;}',
      '.dark .vpu-skeleton{background:linear-gradient(90deg,#132846 25%,#1b3557 37%,#132846 63%);background-size:400% 100%;}',
      /* ===== Shell de busca unificada ===== */
      '.vp-search-shell{position:relative;}',
      '.vp-search-shell .vp-search-bar{display:flex;align-items:center;gap:8px;background:rgba(0,22,48,.92);border:1px solid rgba(255,255,255,.22);border-radius:14px;padding:7px 10px 7px 13px;box-shadow:inset 0 2px 8px rgba(0,0,0,.25);transition:border-color .15s ease,box-shadow .15s ease;}',
      '.vp-search-shell .vp-search-bar:focus-within{border-color:#00A8E8;box-shadow:0 0 0 3px rgba(0,168,232,.2),inset 0 2px 8px rgba(0,0,0,.25);}',
      '.vp-search-icon-btn{width:32px;height:32px;border-radius:9px;border:1px solid rgba(255,255,255,.16);background:rgba(255,255,255,.08);color:#e0f2fe;display:inline-flex;align-items:center;justify-content:center;cursor:pointer;flex-shrink:0;transition:all .15s ease;}',
      '.vp-search-icon-btn:hover{background:rgba(0,168,232,.28);border-color:rgba(0,168,232,.65);color:#fff;}',
      '.vp-search-icon-btn.is-listening{background:#e11d48;border-color:#fb7185;color:#fff;animation:vpuPulse .9s ease-in-out infinite;}',
      '.vp-search-icon-btn:disabled{opacity:.35;cursor:not-allowed;}',
      '.vp-kbd-hint{font-family:"JetBrains Mono",Consolas,monospace;font-size:10px;font-weight:800;padding:2px 6px;border-radius:5px;border:1px solid rgba(255,255,255,.22);background:rgba(255,255,255,.08);color:#bae6fd;flex-shrink:0;line-height:1.2;}',
      '.vp-search-group-label{padding:6px 14px 4px;font-size:9.5px;font-weight:800;letter-spacing:.13em;text-transform:uppercase;color:#7dd3fc;background:rgba(0,168,232,.07);border-bottom:1px solid rgba(255,255,255,.08);}',
      '.vp-search-quick-row{display:flex;flex-wrap:wrap;gap:6px;padding:8px 12px;background:rgba(0,12,28,.6);border-top:1px solid rgba(255,255,255,.08);}',
      '.vp-search-quick-btn{display:inline-flex;align-items:center;gap:4px;padding:4px 9px;border-radius:999px;font-size:10px;font-weight:800;background:rgba(0,168,232,.16);color:#bae6fd;border:1px solid rgba(0,168,232,.35);cursor:pointer;}',
      '.vp-search-quick-btn:hover{background:rgba(0,168,232,.32);color:#fff;}',
      'mark.vp-hl{background:rgba(0,168,232,.28);color:inherit;padding:0 1px;border-radius:3px;font-weight:800;}',
      /* ===== Modais UX (aparência, atalhos, diagnóstico) ===== */
      '.vpu-overlay{position:fixed;inset:0;z-index:132;background:rgba(0,18,41,.74);display:flex;align-items:center;justify-content:center;padding:12px;}',
      '.vpu-overlay.hidden{display:none !important;}',
      '.vpu-modal{width:100%;max-width:620px;max-height:92vh;overflow:hidden;display:flex;flex-direction:column;background:#fff;color:#0f172a;border-radius:18px;box-shadow:0 24px 70px rgba(0,0,0,.45);border:1px solid #dce4ee;font-family:"Plus Jakarta Sans",system-ui,sans-serif;}',
      'html.dark .vpu-modal{background:#091527;color:#f1f5f9;border-color:#23426b;}',
      '.vpu-modal.vpu-wide{max-width:790px;}',
      '.vpu-head{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:14px 18px;background:#001833;color:#fff;flex-shrink:0;}',
      '.vpu-head h3{margin:0;font-family:"Space Grotesk","Plus Jakarta Sans",sans-serif;font-size:16px;font-weight:700;display:flex;align-items:center;gap:8px;}',
      '.vpu-head p{margin:2px 0 0;font-size:11px;color:#7dd3fc;font-family:"JetBrains Mono",monospace;}',
      '.vpu-x{width:34px;height:34px;border-radius:10px;border:0;background:rgba(255,255,255,.12);color:#fff;font-size:20px;line-height:1;cursor:pointer;flex-shrink:0;}',
      '.vpu-x:hover{background:rgba(255,255,255,.24);}',
      '.vpu-body{padding:16px 18px;overflow-y:auto;flex:1;min-height:0;display:flex;flex-direction:column;gap:14px;}',
      '.vpu-foot{padding:12px 18px;border-top:1px solid #dce4ee;display:flex;flex-wrap:wrap;gap:8px;align-items:center;justify-content:space-between;background:#f7f9fc;flex-shrink:0;}',
      'html.dark .vpu-foot{background:#061121;border-color:#172e4e;}',
      '.vpu-btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;min-height:36px;padding:8px 13px;border-radius:10px;border:1px solid transparent;font-size:12px;font-weight:800;cursor:pointer;transition:all .15s ease;text-decoration:none;}',
      '.vpu-btn-primary{background:#004c97;color:#fff;}',
      '.vpu-btn-primary:hover{background:#003a75;}',
      '.vpu-btn-ghost{background:#eaf0f6;color:#334155;}',
      'html.dark .vpu-btn-ghost{background:#132846;color:#e2e8f0;}',
      '.vpu-btn-danger{background:#e11d48;color:#fff;}',
      '.vpu-btn-sm{min-height:30px;padding:5px 10px;font-size:11px;border-radius:8px;}',
      '.vpu-section-title{font-size:10px;font-weight:800;letter-spacing:.14em;text-transform:uppercase;color:#64748b;}',
      'html.dark .vpu-section-title{color:#94a3b8;}',
      '.vpu-option-grid{display:grid;grid-template-columns:repeat(3,1fr);gap:8px;}',
      '@media(max-width:520px){.vpu-option-grid{grid-template-columns:1fr;}}',
      '.vpu-option{display:flex;flex-direction:column;align-items:flex-start;gap:4px;padding:10px 12px;border-radius:12px;border:1.5px solid #dce4ee;background:#f7f9fc;color:#0f172a;font-weight:800;font-size:12px;cursor:pointer;text-align:left;min-height:58px;}',
      'html.dark .vpu-option{background:#0d1d34;border-color:#23426b;color:#f1f5f9;}',
      '.vpu-option small{font-weight:600;font-size:10px;color:#64748b;}',
      'html.dark .vpu-option small{color:#94a3b8;}',
      '.vpu-option.is-active{border-color:#00a8e8;background:rgba(0,168,232,.12);box-shadow:0 0 0 2px rgba(0,168,232,.16);}',
      '.vpu-toggle-row{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:10px 12px;border:1px solid #dce4ee;border-radius:12px;background:#f7f9fc;}',
      'html.dark .vpu-toggle-row{background:#0d1d34;border-color:#23426b;}',
      '.vpu-toggle-row strong{display:block;font-size:12px;}',
      '.vpu-toggle-row small{display:block;font-size:10.5px;color:#64748b;margin-top:2px;}',
      'html.dark .vpu-toggle-row small{color:#94a3b8;}',
      '.vpu-switch{position:relative;width:44px;height:24px;border-radius:999px;border:0;background:#cbd5e1;cursor:pointer;flex-shrink:0;transition:background .15s ease;}',
      '.vpu-switch::after{content:"";position:absolute;top:3px;left:3px;width:18px;height:18px;border-radius:50%;background:#fff;box-shadow:0 1px 3px rgba(0,0,0,.3);transition:transform .15s ease;}',
      '.vpu-switch[aria-checked="true"]{background:#00a8e8;}',
      '.vpu-switch[aria-checked="true"]::after{transform:translateX(20px);}',
      /* Atalhos */
      '.vpu-shortcut-grid{display:grid;grid-template-columns:1fr 1fr;gap:8px;}',
      '@media(max-width:560px){.vpu-shortcut-grid{grid-template-columns:1fr;}}',
      '.vpu-shortcut{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:8px 10px;border:1px solid #dce4ee;border-radius:10px;font-size:11.5px;font-weight:700;background:#f7f9fc;}',
      'html.dark .vpu-shortcut{background:#0d1d34;border-color:#23426b;}',
      '.vpu-shortcut kbd{font-family:"JetBrains Mono",Consolas,monospace;font-size:10px;font-weight:800;padding:2px 7px;border-radius:6px;background:#fff;border:1px solid #cbd5e1;color:#0f172a;white-space:nowrap;box-shadow:0 1px 0 #cbd5e1;}',
      'html.dark .vpu-shortcut kbd{background:#091527;border-color:#23426b;color:#e2e8f0;box-shadow:0 1px 0 #0b1a2e;}',
      /* Diagnóstico */
      '.vpu-diag-cards{display:grid;grid-template-columns:repeat(4,1fr);gap:8px;}',
      '@media(max-width:620px){.vpu-diag-cards{grid-template-columns:1fr 1fr;}}',
      '.vpu-diag-card{padding:10px 12px;border-radius:12px;border:1px solid #dce4ee;background:#f7f9fc;}',
      'html.dark .vpu-diag-card{background:#0d1d34;border-color:#23426b;}',
      '.vpu-diag-card span{display:block;font-size:9.5px;font-weight:800;text-transform:uppercase;letter-spacing:.1em;color:#64748b;}',
      '.vpu-diag-card strong{display:block;font-size:15px;font-family:"JetBrains Mono",monospace;margin-top:3px;}',
      '.vpu-diag-list{display:flex;flex-direction:column;gap:6px;max-height:300px;overflow-y:auto;padding-right:2px;}',
      '.vpu-diag-entry{display:flex;align-items:flex-start;gap:8px;padding:8px 10px;border-radius:10px;border:1px solid #dce4ee;background:#fff;font-size:11px;line-height:1.35;}',
      'html.dark .vpu-diag-entry{background:#0d1d34;border-color:#172e4e;}',
      '.vpu-diag-tag{font-family:"JetBrains Mono",monospace;font-size:9px;font-weight:800;text-transform:uppercase;padding:2px 6px;border-radius:999px;flex-shrink:0;background:#e2e8f0;color:#334155;}',
      'html.dark .vpu-diag-tag{background:#132846;color:#cbd5e1;}',
      '.vpu-diag-tag.error{background:#ffe4e6;color:#9f1239;}',
      '.vpu-diag-tag.network{background:#dbeafe;color:#1e40af;}',
      '.vpu-diag-tag.scanner{background:#fef3c7;color:#92400e;}',
      '.vpu-diag-msg{flex:1;min-width:0;word-break:break-word;}',
      '.vpu-diag-meta{font-family:"JetBrains Mono",monospace;font-size:9.5px;color:#64748b;white-space:nowrap;}',
      '.vpu-empty{padding:22px 12px;text-align:center;font-size:12px;color:#64748b;border:1px dashed #cbd5e1;border-radius:12px;}',
      /* ===== Acessibilidade e alvos de toque ===== */
      '@media (pointer:coarse){.vp-search-icon-btn{width:40px;height:40px;}button,select,input[type="checkbox"]{touch-action:manipulation;}}',
      '.vp-action-badge{display:inline-flex;align-items:center;gap:3px;font-size:9px;font-weight:800;padding:1px 6px;border-radius:999px;background:rgba(0,168,232,.14);color:#bae6fd;border:1px solid rgba(0,168,232,.35);}',
      /* ===== Impressão ===== */
      '@media print{',
      '  .ck-sidebar,.ck-topbar,.ck-mob-nav,#batchDock,#vpToastContainer,#offlineQueueBanner,#voithSwUpdateBanner,.vpu-overlay,.vfo-overlay,#systemMenuDropdown,.ck-mob-strip{display:none !important;}',
      '  html,body{background:#fff !important;color:#000 !important;}',
      '  #mainContent,.vp-view{width:100% !important;max-width:none !important;margin:0 !important;}',
      '  .vp-card{box-shadow:none !important;border-color:#cbd5e1 !important;break-inside:avoid;}',
      '  table{page-break-inside:auto;}tr{page-break-inside:avoid;page-break-after:auto;}',
      '}'
    ].join('\n');
    document.head.appendChild(st);
  }

  /* ===================== MODAIS AUXILIARES ===================== */
  function ensureOverlay(id, innerHtml, wide) {
    var el = $(id);
    if (el) return el;
    el = document.createElement('div');
    el.id = id;
    el.className = 'vpu-overlay vp-modal-overlay hidden';
    el.addEventListener('click', function (ev) { if (ev.target === el) closeOverlay(id); });
    el.innerHTML = '<div class="vpu-modal' + (wide ? ' vpu-wide' : '') + '" role="document">' + innerHtml + '</div>';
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
    if (g('pushVoithBackGuard')) { try { window.pushVoithBackGuard('vpu-' + id, false); } catch (e) {} }
    var focusable = el.querySelector('button, input, [tabindex]');
    if (focusable) setTimeout(function () { try { focusable.focus({ preventScroll: true }); } catch (e) { try { focusable.focus(); } catch (e2) {} } }, 60);
  }
  function closeOverlay(id) {
    var el = $(id);
    if (el) el.classList.add('hidden');
  }

  /* ===================== PAINEL DE APARÊNCIA ===================== */
  function refreshAppearancePanel() {
    var el = $('vpuAppearanceModal');
    if (!el || el.classList.contains('hidden')) return;
    var prefs = getPrefs();
    var themes = el.querySelectorAll('[data-vpu-theme]');
    for (var i = 0; i < themes.length; i++) {
      themes[i].classList.toggle('is-active', themes[i].getAttribute('data-vpu-theme') === prefs.themeMode);
      themes[i].setAttribute('aria-pressed', themes[i].getAttribute('data-vpu-theme') === prefs.themeMode ? 'true' : 'false');
    }
    var dens = el.querySelectorAll('[data-vpu-density]');
    for (var j = 0; j < dens.length; j++) {
      dens[j].classList.toggle('is-active', dens[j].getAttribute('data-vpu-density') === prefs.density);
      dens[j].setAttribute('aria-pressed', dens[j].getAttribute('data-vpu-density') === prefs.density ? 'true' : 'false');
    }
    setSwitchState(el.querySelector('#vpuSwNight'), prefs.night);
    setSwitchState(el.querySelector('#vpuSwFactory'), prefs.factory);
    setSwitchState(el.querySelector('#vpuSwKiosk'), prefs.kiosk);
  }
  function setSwitchState(btn, on) {
    if (!btn) return;
    btn.setAttribute('aria-checked', on ? 'true' : 'false');
    btn.setAttribute('aria-label', btn.getAttribute('aria-label').replace(/ (ativado|desativado)$/i, '') + (on ? ' ativado' : ' desativado'));
  }

  function ensureAppearanceModal() {
    return ensureOverlay('vpuAppearanceModal',
      '<div class="vpu-head">' +
        '<div><h3><svg class="vp-ico" aria-hidden="true"><use href="#i-palette"/></svg> Aparência & Densidade</h3><p>Preferências salvas localmente neste dispositivo</p></div>' +
        '<button type="button" class="vpu-x" onclick="closeAppearancePanel()" aria-label="Fechar aparência">&times;</button>' +
      '</div>' +
      '<div class="vpu-body">' +
        '<div><div class="vpu-section-title" style="margin-bottom:6px">Tema de cores</div>' +
          '<div class="vpu-option-grid">' +
            '<button type="button" class="vpu-option" data-vpu-theme="light" onclick="vpuSetThemeMode(\'light\')" aria-pressed="false"><span>☀ Claro</span><small>Ambiente iluminado / escritório</small></button>' +
            '<button type="button" class="vpu-option" data-vpu-theme="dark" onclick="vpuSetThemeMode(\'dark\')" aria-pressed="false"><span>☾ Escuro</span><small>Baixa luz / uso noturno</small></button>' +
            '<button type="button" class="vpu-option" data-vpu-theme="system" onclick="vpuSetThemeMode(\'system\')" aria-pressed="false"><span>◐ Automático</span><small>Acompanha o sistema operacional</small></button>' +
          '</div></div>' +
        '<div><div class="vpu-section-title" style="margin-bottom:6px">Densidade das tabelas e cartões</div>' +
          '<div class="vpu-option-grid">' +
            '<button type="button" class="vpu-option" data-vpu-density="compact" onclick="vpuSetDensity(\'compact\')" aria-pressed="false"><span>Compacta</span><small>Mais linhas visíveis na tela</small></button>' +
            '<button type="button" class="vpu-option" data-vpu-density="cozy" onclick="vpuSetDensity(\'cozy\')" aria-pressed="false"><span>Padrão</span><small>Equilíbrio recomendado</small></button>' +
            '<button type="button" class="vpu-option" data-vpu-density="spacious" onclick="vpuSetDensity(\'spacious\')" aria-pressed="false"><span>Confortável</span><small>Toque mais folgado em tablets</small></button>' +
          '</div></div>' +
        '<div><div class="vpu-section-title" style="margin-bottom:6px">Modos especiais de chão de fábrica</div>' +
          '<div style="display:flex;flex-direction:column;gap:8px">' +
            '<div class="vpu-toggle-row"><div><strong>Modo Fábrica (alto contraste / sol)</strong><small>Reforça bordas, textos e áreas de toque para uso externo</small></div><button type="button" id="vpuSwFactory" class="vpu-switch" role="switch" aria-checked="false" aria-label="Modo Fábrica" onclick="vpuToggleFactory()"></button></div>' +
            '<div class="vpu-toggle-row"><div><strong>Modo Noturno (baixo brilho)</strong><small>Reduz o brilho e aplica tom quente para ambientes escuros</small></div><button type="button" id="vpuSwNight" class="vpu-switch" role="switch" aria-checked="false" aria-label="Modo Noturno" onclick="vpuToggleNight()"></button></div>' +
            '<div class="vpu-toggle-row"><div><strong>Modo Quiosque (tela fixa)</strong><small>Amplia toque e campos, oculta a barra lateral e fixa o topo</small></div><button type="button" id="vpuSwKiosk" class="vpu-switch" role="switch" aria-checked="false" aria-label="Modo Quiosque" onclick="vpuToggleKiosk()"></button></div>' +
          '</div></div>' +
      '</div>' +
      '<div class="vpu-foot">' +
        '<button type="button" class="vpu-btn vpu-btn-ghost vpu-btn-sm" onclick="vpuResetAppearance()">Restaurar padrão</button>' +
        '<button type="button" class="vpu-btn vpu-btn-primary vpu-btn-sm" onclick="closeAppearancePanel()">Concluir</button>' +
      '</div>');
  }

  window.openAppearancePanel = function () {
    injectCss();
    ensureAppearanceModal();
    refreshAppearancePanel();
    showOverlay('vpuAppearanceModal');
  };
  window.closeAppearancePanel = function () { closeOverlay('vpuAppearanceModal'); };
  window.vpuSetThemeMode = setThemeMode;
  window.vpuSetDensity = setDensity;
  window.vpuToggleNight = toggleNight;
  window.vpuToggleFactory = toggleFactory;
  window.vpuToggleKiosk = toggleKiosk;
  window.vpuResetAppearance = resetAppearance;

  /* ===================== AJUDA DE ATALHOS ===================== */
  function ensureShortcutsModal() {
    var groups = [
      { title: 'Busca & Navegação', items: [
        { k: 'Ctrl + K', d: 'Abrir busca global (Spotlight)' },
        { k: '/', d: 'Focar a busca do painel' },
        { k: '?', d: 'Abrir esta ajuda de atalhos' },
        { k: 'Esc', d: 'Fechar modais e menus abertos' }
      ]},
      { title: 'Chão de Fábrica', items: [
        { k: 'Alt + E', d: 'Escanear código / QR Code' },
        { k: 'Alt + P', d: 'Central de Pendências' },
        { k: 'Alt + R', d: 'Abrir Ronda de Recolhimento' },
        { k: 'Alt + L', d: 'Imprimir etiquetas em lote' },
        { k: 'Alt + N', d: 'Cadastrar novo instrumento' },
        { k: 'Alt + C', d: 'Cautela em lote dos selecionados' }
      ]},
      { title: 'Edição & Sistema', items: [
        { k: 'Ctrl + Z', d: 'Desfazer última ação' },
        { k: 'Alt + T', d: 'Alternar tema claro / escuro' },
        { k: 'Alt + A', d: 'Abrir Voith IA (copiloto)' },
        { k: 'Alt + I', d: 'Importar imagem / planilha' },
        { k: 'Alt + S', d: 'Saneamento de cadastros' },
        { k: 'Alt + H', d: 'Resumo rápido de atalhos' }
      ]}
    ];
    var html = groups.map(function (gr) {
      return '<div><div class="vpu-section-title" style="margin-bottom:6px">' + esc(gr.title) + '</div>' +
        '<div class="vpu-shortcut-grid">' + gr.items.map(function (it) {
          return '<div class="vpu-shortcut"><span>' + esc(it.d) + '</span><kbd>' + esc(it.k) + '</kbd></div>';
        }).join('') + '</div></div>';
    }).join('');
    return ensureOverlay('vpuShortcutsModal',
      '<div class="vpu-head">' +
        '<div><h3><svg class="vp-ico" aria-hidden="true"><use href="#i-keyboard"/></svg> Atalhos de Teclado</h3><p>Produtividade no desktop e com leitor USB</p></div>' +
        '<button type="button" class="vpu-x" onclick="closeShortcutsHelp()" aria-label="Fechar atalhos">&times;</button>' +
      '</div>' +
      '<div class="vpu-body">' + html +
        '<div class="vpu-empty" style="padding:12px;text-align:left">Dica: leitores USB de código de barras funcionam como teclado. Com o foco fora de um campo de texto, basta escanear para abrir as ações do instrumento.</div>' +
      '</div>' +
      '<div class="vpu-foot"><span style="font-size:11px;color:#64748b">Atalhos com Alt não disparam enquanto você digita em campos de texto.</span><button type="button" class="vpu-btn vpu-btn-primary vpu-btn-sm" onclick="closeShortcutsHelp()">Fechar</button></div>');
  }
  window.openShortcutsHelp = function () {
    injectCss();
    ensureShortcutsModal();
    showOverlay('vpuShortcutsModal');
  };
  window.closeShortcutsHelp = function () { closeOverlay('vpuShortcutsModal'); };

  /* ===================== DIAGNÓSTICO TÉCNICO ===================== */
  function collectDiagSummary() {
    var st = (window.VoithDB && VoithDB.state) || {};
    var pending = 0;
    try { pending = (st.outbox && st.outbox.length) || 0; } catch (e) {}
    var entries = [];
    try { entries = window.VoithDiagnostics ? window.VoithDiagnostics.getEntries() : []; } catch (e) {}
    var swReg = null;
    try {
      if (navigator.serviceWorker && navigator.serviceWorker.controller) swReg = 'Ativo';
      else if (navigator.serviceWorker) swReg = 'Suportado';
      else swReg = 'Indisponível';
    } catch (e) { swReg = 'Desconhecido'; }
    return {
      entries: entries,
      pending: pending,
      cloudStatus: st.cloudStatus || '-',
      lastSync: st.lastSyncLabel || '-',
      online: navigator.onLine !== false,
      platform: window.VOITH_PLATFORM || 'WEB',
      version: (window.VOITH_CONFIG && window.VOITH_CONFIG.APP_VERSION) || '',
      sw: swReg
    };
  }

  function diagEntryHtml(e) {
    var kind = String(e.kind || 'info').toLowerCase();
    var cls = (kind === 'error' || kind === 'exception') ? ' error' : (kind.indexOf('net') === 0 || kind === 'network' ? ' network' : (kind === 'scanner' ? ' scanner' : ''));
    var meta = [fmtDateTime(e.ts)];
    if (e.view) meta.push(e.view);
    if (e.online === false) meta.push('offline');
    return '<div class="vpu-diag-entry">' +
      '<span class="vpu-diag-tag' + cls + '">' + esc(kind) + '</span>' +
      '<div class="vpu-diag-msg">' + esc(e.message || '') +
        (e.meta ? '<div class="vpu-diag-meta" style="white-space:normal;margin-top:2px">' + esc(JSON.stringify(e.meta)) + '</div>' : '') + '</div>' +
      '<span class="vpu-diag-meta">' + esc(meta.join(' • ')) + '</span></div>';
  }

  function ensureDiagnosticsModal() {
    return ensureOverlay('vpuDiagnosticsModal',
      '<div class="vpu-head">' +
        '<div><h3><svg class="vp-ico" aria-hidden="true"><use href="#i-stethoscope"/></svg> Diagnóstico Técnico</h3><p>Eventos locais — nada é enviado automaticamente</p></div>' +
        '<button type="button" class="vpu-x" onclick="closeDiagnosticsModal()" aria-label="Fechar diagnóstico">&times;</button>' +
      '</div>' +
      '<div class="vpu-body" id="vpuDiagBody"></div>' +
      '<div class="vpu-foot">' +
        '<div style="display:flex;flex-wrap:wrap;gap:6px">' +
          '<button type="button" class="vpu-btn vpu-btn-ghost vpu-btn-sm" onclick="vpuRefreshDiagnostics()">Atualizar</button>' +
          '<button type="button" class="vpu-btn vpu-btn-ghost vpu-btn-sm" onclick="vpuClearDiagnostics()">Limpar eventos</button>' +
        '</div>' +
        '<div style="display:flex;flex-wrap:wrap;gap:6px">' +
          '<button type="button" class="vpu-btn vpu-btn-ghost vpu-btn-sm" onclick="vpuCopyDiagnostics()">Copiar JSON</button>' +
          '<button type="button" class="vpu-btn vpu-btn-primary vpu-btn-sm" onclick="vpuDownloadDiagnostics()">Baixar diagnóstico</button>' +
        '</div>' +
      '</div>', true);
  }

  function renderDiagnosticsBody() {
    var body = $('vpuDiagBody');
    if (!body) return;
    var sum = collectDiagSummary();
    var entries = sum.entries.slice().reverse();
    body.innerHTML =
      '<div class="vpu-diag-cards">' +
        '<div class="vpu-diag-card"><span>Conexão</span><strong style="color:' + (sum.online ? '#059669' : '#e11d48') + '">' + (sum.online ? 'Online' : 'Offline') + '</strong></div>' +
        '<div class="vpu-diag-card"><span>Banco SQL</span><strong style="font-size:11px">' + esc(sum.cloudStatus) + '</strong></div>' +
        '<div class="vpu-diag-card"><span>Fila offline</span><strong>' + sum.pending + '</strong></div>' +
        '<div class="vpu-diag-card"><span>Última sync</span><strong style="font-size:12px">' + esc(sum.lastSync) + '</strong></div>' +
      '</div>' +
      '<div style="display:flex;flex-wrap:wrap;gap:6px;font-size:10.5px;color:#64748b">' +
        '<span class="vp-action-badge">Versão ' + esc(sum.version || '-') + '</span>' +
        '<span class="vp-action-badge">Plataforma ' + esc(sum.platform) + '</span>' +
        '<span class="vp-action-badge">Service Worker: ' + esc(sum.sw) + '</span>' +
        '<span class="vp-action-badge">' + entries.length + ' evento(s)</span>' +
      '</div>' +
      '<div><div class="vpu-section-title" style="margin-bottom:6px">Eventos recentes (mais novos primeiro)</div>' +
        '<div class="vpu-diag-list">' + (entries.length ? entries.map(diagEntryHtml).join('') : '<div class="vpu-empty">Nenhum evento registrado nesta sessão/dispositivo.</div>') + '</div></div>';
  }

  window.openDiagnosticsModal = function () {
    injectCss();
    ensureDiagnosticsModal();
    renderDiagnosticsBody();
    showOverlay('vpuDiagnosticsModal');
  };
  window.closeDiagnosticsModal = function () { closeOverlay('vpuDiagnosticsModal'); };
  window.vpuRefreshDiagnostics = function () { renderDiagnosticsBody(); toast('Diagnóstico atualizado.', 'ok'); };
  window.vpuCopyDiagnostics = function () {
    var txt = window.VoithDiagnostics ? window.VoithDiagnostics.exportText() : '{}';
    if (g('copyTextToClipboard')) window.copyTextToClipboard(txt, 'Diagnóstico copiado!');
  };
  window.vpuClearDiagnostics = function () {
    if (window.VoithDiagnostics && window.VoithDiagnostics.clear) window.VoithDiagnostics.clear();
    renderDiagnosticsBody();
    toast('Eventos de diagnóstico limpos.', 'ok');
  };
  window.vpuDownloadDiagnostics = function () {
    if (window.VoithDiagnostics && window.VoithDiagnostics.download()) toast('Diagnóstico exportado!', 'ok');
    else toast('Não foi possível exportar o diagnóstico.', 'err');
  };

  /* ===================== BARRA DE PROGRESSO / PÍLULA DE SYNC ===================== */
  function ensureTopProgress() {
    var el = $('vpuTopProgress');
    if (!el) {
      el = document.createElement('div');
      el.id = 'vpuTopProgress';
      el.setAttribute('aria-hidden', 'true');
      document.body.appendChild(el);
    }
    return el;
  }
  function showProgress(on) {
    progressCount = Math.max(0, progressCount + (on ? 1 : -1));
    var el = ensureTopProgress();
    el.classList.toggle('is-active', progressCount > 0);
  }

  function enhanceSyncPill() {
    var btn = $('cloudPillBtn');
    if (btn && !$('vpuSyncPillText')) {
      var span = document.createElement('span');
      span.id = 'vpuSyncPillText';
      span.textContent = 'Sincronizando';
      var txt = $('cloudText');
      if (txt && txt.parentNode === btn) btn.insertBefore(span, txt);
      else btn.appendChild(span);
    }
    injectCss();
  }

  function updateSyncPill(statusText, mode) {
    injectCss();
    var btn = $('cloudPillBtn');
    if (!btn) return;
    var span = $('vpuSyncPillText');
    var shortTxt = String(statusText || '');
    if (shortTxt.length > 18) shortTxt = shortTxt.slice(0, 17) + '…';
    if (span) span.textContent = shortTxt;
    var m = mode || 'ok';
    btn.setAttribute('data-vp-mode', m);
    var dot = $('cloudDot');
    if (dot) {
      dot.className = 'w-2.5 h-2.5 rounded-full ' + (m === 'ok' ? 'bg-emerald-500' : m === 'warn' ? 'bg-amber-400' : 'bg-rose-500');
      if (m === 'warn') dot.classList.add('is-syncing');
    }
    var prog = ensureTopProgress();
    if (m === 'warn') prog.classList.add('is-active');
    else if (progressCount <= 0) prog.classList.remove('is-active');
  }

  function wrapCloud() {
    if (!window.VoithCloud || window.VoithCloud.setCloudPill.__vpuWrapped) return;
    var orig = window.VoithCloud.setCloudPill;
    if (typeof orig !== 'function') return;
    var wrapped = function (statusText, mode, errText) {
      var r = orig.apply(this, arguments);
      try { updateSyncPill(statusText, mode); } catch (e) {}
      return r;
    };
    wrapped.__vpuWrapped = true;
    window.VoithCloud.setCloudPill = wrapped;
  }

  /* ===================== BUSCA UNIFICADA / VOZ ===================== */
  function enhanceHeroSearch() {
    var inp = $('heroQuickSearchInput');
    if (!inp) return;
    var bar = inp.closest('.flex.items-center');
    if (!bar) return;
    var shell = bar.parentElement;
    if (shell) shell.classList.add('vp-search-shell');
    bar.classList.add('vp-search-bar');
    if (!$('vpuHeroKbdHint')) {
      var kbd = document.createElement('span');
      kbd.id = 'vpuHeroKbdHint';
      kbd.className = 'vp-kbd-hint hidden sm:inline-flex';
      kbd.title = 'Pressione / para focar a busca';
      kbd.textContent = '/';
      var clearBtn = $('heroQuickSearchClear');
      if (clearBtn && clearBtn.parentNode === bar) bar.insertBefore(kbd, clearBtn);
      else bar.appendChild(kbd);
    }
    if (!$('vpuHeroMicBtn')) {
      var mic = document.createElement('button');
      mic.type = 'button';
      mic.id = 'vpuHeroMicBtn';
      mic.className = 'vp-search-icon-btn';
      mic.title = 'Buscar por voz';
      mic.setAttribute('aria-label', 'Buscar por voz');
      mic.innerHTML = '<svg class="vp-ico text-xs" aria-hidden="true"><use href="#i-microphone"/></svg>';
      mic.addEventListener('click', function () { startVoiceSearch('heroQuickSearchInput'); });
      bar.appendChild(mic);
    }
    if (!$('vpuHeroCamBtn')) {
      var cam = document.createElement('button');
      cam.type = 'button';
      cam.id = 'vpuHeroCamBtn';
      cam.className = 'vp-search-icon-btn';
      cam.title = 'Escanear código / QR';
      cam.setAttribute('aria-label', 'Escanear código ou QR Code');
      cam.innerHTML = '<svg class="vp-ico text-xs" aria-hidden="true"><use href="#i-camera"/></svg>';
      cam.addEventListener('click', function () {
        if (g('openScannerModal')) window.openScannerModal({});
        else toast('Leitor de código indisponível.', 'warn');
      });
      bar.appendChild(cam);
    }
  }

  function enhanceCommandPaletteDom() {
    var modal = $('cmdPaletteModal');
    if (!modal) return;
    var header = modal.querySelector('.px-4.py-3\\.5') || (modal.firstElementChild && modal.firstElementChild.firstElementChild);
    if (!header || header.dataset.vpuEnhanced === '1') return;
    header.dataset.vpuEnhanced = '1';
    var escKbd = header.querySelector('kbd');
    var btnWrap = document.createElement('div');
    btnWrap.className = 'flex items-center gap-1.5 shrink-0';
    var mkBtn = function (id, icon, title, handler) {
      var b = document.createElement('button');
      b.type = 'button';
      b.id = id;
      b.className = 'w-8 h-8 rounded-lg border border-[#DCE4EE] dark:border-[#23426B] bg-[#F7F9FC] dark:bg-[#0D1D34] text-[#004C97] dark:text-[#00A8E8] flex items-center justify-center cursor-pointer hover:border-[#00A8E8]';
      b.title = title;
      b.setAttribute('aria-label', title);
      b.innerHTML = '<svg class="vp-ico text-xs" aria-hidden="true"><use href="#' + icon + '"/></svg>';
      b.addEventListener('click', handler);
      return b;
    };
    btnWrap.appendChild(mkBtn('vpuCmdCamBtn', 'i-camera', 'Escanear código / QR', function () {
      closeCommandPalette();
      if (g('openScannerModal')) window.openScannerModal({});
    }));
    btnWrap.appendChild(mkBtn('vpuCmdMicBtn', 'i-microphone', 'Buscar por voz', function () {
      startVoiceSearch('cmdSearchInput', 'cmd');
    }));
    if (escKbd && escKbd.parentNode === header) header.insertBefore(btnWrap, escKbd);
    else header.appendChild(btnWrap);
  }

  function wrapHeroQuickSearch() {
    var orig = g('renderHeroQuickSearch');
    if (!orig || orig.__vpuWrapped) return;
    var wrapped = function () {
      var r = orig.apply(this, arguments);
      try {
        var box = $('heroQuickSearchResults');
        var inp = $('heroQuickSearchInput');
        var raw = inp ? String(inp.value || '').trim() : '';
        if (box && !box.classList.contains('hidden') && box.children.length && raw) {
          if (!box.querySelector('.vp-search-group-label')) {
            var lbl = document.createElement('div');
            lbl.className = 'vp-search-group-label';
            lbl.textContent = 'Instrumentos';
            box.insertBefore(lbl, box.firstChild);
          }
          if (!box.querySelector('.vp-search-quick-row')) {
            var quick = document.createElement('div');
            quick.className = 'vp-search-quick-row';
            quick.innerHTML =
              '<button type="button" class="vp-search-quick-btn" onclick="clearHeroQuickSearch(); ' + (g('openPendenciesCenter') ? 'openPendenciesCenter()' : '') + '"><svg class="vp-ico text-[10px]" aria-hidden="true"><use href="#i-bell"/></svg> Pendências</button>' +
              '<button type="button" class="vp-search-quick-btn" onclick="clearHeroQuickSearch(); ' + (g('openScannerModal') ? 'openScannerModal()' : '') + '"><svg class="vp-ico text-[10px]" aria-hidden="true"><use href="#i-scan"/></svg> Escanear</button>' +
              '<button type="button" class="vp-search-quick-btn" onclick="clearHeroQuickSearch(); ' + (g('vfoOpenLabelModal') ? 'vfoOpenLabelModal([])' : '') + '"><svg class="vp-ico text-[10px]" aria-hidden="true"><use href="#i-qr-code"/></svg> Etiquetas</button>';
            box.appendChild(quick);
          }
        }
      } catch (e) {}
      return r;
    };
    wrapped.__vpuWrapped = true;
    window.renderHeroQuickSearch = wrapped;
  }

  function startVoiceSearch(targetInputId, mode) {
    var SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SR) {
      toast('Busca por voz não é suportada neste navegador. Use digitação, câmera ou leitor USB.', 'warn');
      return;
    }
    if (voiceActive) {
      try { if (voiceRec) voiceRec.stop(); } catch (e) {}
      voiceActive = false;
      setMicListening(false);
      return;
    }
    var target = $(targetInputId);
    if (!target) return;
    try {
      voiceRec = new SR();
      voiceRec.lang = 'pt-BR';
      voiceRec.interimResults = false;
      voiceRec.continuous = false;
      voiceRec.maxAlternatives = 1;
      voiceActive = true;
      setMicListening(true);
      toast('Ouvindo… fale o código, descrição ou local.', 'ok');
      voiceRec.onresult = function (ev) {
        var txt = '';
        try { txt = String(ev.results[0][0].transcript || '').trim(); } catch (e) {}
        if (txt) {
          target.value = txt;
          if (mode === 'cmd' && g('renderCommandPalette')) window.renderCommandPalette();
          else if (target.id === 'heroQuickSearchInput' && g('renderHeroQuickSearch')) window.renderHeroQuickSearch();
          else if (target.id === 'labSearchInput' && g('renderLabTables')) window.renderLabTables();
          else if (target.id === 'custodySearchInput' && g('renderCustodyBoard')) window.renderCustodyBoard();
          else target.dispatchEvent(new Event('input', { bubbles: true }));
          toast('Busca por voz: "' + txt + '"', 'ok');
        }
      };
      voiceRec.onerror = function (ev) {
        var code = ev && ev.error;
        if (code !== 'aborted' && code !== 'no-speech') toast('Não foi possível capturar a voz (' + (code || 'erro') + ').', 'warn');
        voiceActive = false;
        setMicListening(false);
      };
      voiceRec.onend = function () {
        voiceActive = false;
        setMicListening(false);
      };
      voiceRec.start();
    } catch (e) {
      voiceActive = false;
      setMicListening(false);
      toast('Microfone indisponível ou permissão negada.', 'warn');
    }
  }
  function setMicListening(on) {
    var ids = ['vpuHeroMicBtn', 'vpuCmdMicBtn'];
    for (var i = 0; i < ids.length; i++) {
      var b = $(ids[i]);
      if (b) b.classList.toggle('is-listening', !!on);
    }
  }

  function wrapCommandPaletteOpen() {
    var orig = g('openCommandPalette');
    if (!orig || orig.__vpuWrapped) return;
    var wrapped = function () {
      var r = orig.apply(this, arguments);
      try { enhanceCommandPaletteDom(); } catch (e) {}
      return r;
    };
    wrapped.__vpuWrapped = true;
    window.openCommandPalette = wrapped;
  }

  /* ===================== BLINDAGEM DE FORMULÁRIOS ===================== */
  function normalizeDateValue(el) {
    if (!el) return;
    var raw = String(el.value || '').trim();
    if (!raw) return;
    var d = null;
    try { d = window.VoithSearch && window.VoithSearch.parseDateInput ? window.VoithSearch.parseDateInput(raw) : null; } catch (e) {}
    if (!d) return;
    var br = g('formatDateBR') ? window.formatDateBR(d) : (String(d.getDate()).padStart(2, '0') + '/' + String(d.getMonth() + 1).padStart(2, '0') + '/' + d.getFullYear());
    if (br && br !== raw) el.value = br;
  }
  function normalizeMeasure(el) {
    if (!el) return;
    var raw = String(el.value || '').trim();
    if (!raw) return;
    // Mantém o padrão pt-BR (vírgula decimal) e remove ruídos de digitação
    var normVal = '';
    try {
      if (window.VoithSearch && window.VoithSearch.normalizeMeasureInput) normVal = window.VoithSearch.normalizeMeasureInput(raw);
    } catch (e) {}
    if (normVal && normVal !== raw) el.value = normVal;
  }
  function setBusyButtons(selector, busy, labelBusy) {
    var btns = document.querySelectorAll(selector);
    for (var i = 0; i < btns.length; i++) {
      var b = btns[i];
      if (!b) continue;
      if (busy) {
        if (!b.dataset.vpuOrigText) b.dataset.vpuOrigText = b.textContent;
        b.disabled = true;
        b.style.opacity = '.65';
        if (labelBusy) b.textContent = labelBusy;
      } else {
        b.disabled = false;
        b.style.opacity = '';
        if (b.dataset.vpuOrigText && labelBusy) b.textContent = b.dataset.vpuOrigText;
      }
    }
  }

  var DRAFT_FIELDS = ['inspCode', 'inspCC', 'inspDesc', 'inspMin', 'inspMax', 'inspSetor', 'inspResp', 'inspLocal', 'inspDate', 'inspObs', 'inspCustHolder', 'inspCustReturn', 'inspCustDate', 'inspCustReason', 'inspStatus', 'inspCycle', 'inspCycleCustom'];

  function collectInspectorFields() {
    var out = {};
    for (var i = 0; i < DRAFT_FIELDS.length; i++) {
      var el = $(DRAFT_FIELDS[i]);
      if (el) out[DRAFT_FIELDS[i]] = String(el.value == null ? '' : el.value);
    }
    return out;
  }
  function getDrafts() {
    try {
      var raw = readLS(KEYS.drafts, '');
      if (!raw) return {};
      var obj = JSON.parse(raw);
      return obj && typeof obj === 'object' ? obj : {};
    } catch (e) { return {}; }
  }
  function saveDrafts(map) {
    try {
      var keys = Object.keys(map);
      // Mantém no máximo 12 rascunhos e descarta os com mais de 7 dias
      var cutoff = Date.now() - 7 * 86400000;
      keys.forEach(function (k) { if (!map[k] || !map[k].ts || map[k].ts < cutoff) delete map[k]; });
      var ordered = Object.keys(map).sort(function (a, b) { return (map[b].ts || 0) - (map[a].ts || 0); });
      ordered.slice(12).forEach(function (k) { delete map[k]; });
      writeLS(KEYS.drafts, JSON.stringify(map));
    } catch (e) {}
  }
  function draftKeyForInspector() {
    var idInp = $('inspId');
    return idInp ? String(idInp.value || '-1') : '-1';
  }
  function flushInspectorDraft(force) {
    if (!$('inspectorOverlay') || $('inspectorOverlay').classList.contains('hidden')) return;
    if (inspOpening || inspSaving) return;
    var vals = collectInspectorFields();
    var snap = JSON.stringify(vals);
    var key = draftKeyForInspector();
    var map = getDrafts();
    var isDirty = snap !== inspBaseline;
    // Para item novo, qualquer preenchimento relevante conta como rascunho
    var hasContent = vals.inspCode || vals.inspDesc || vals.inspLocal || vals.inspSetor || vals.inspDate;
    if ((isDirty && hasContent) || force) {
      map[key] = { ts: Date.now(), values: vals };
      saveDrafts(map);
    } else if (!force && !isDirty) {
      if (map[key]) { delete map[key]; saveDrafts(map); }
    }
  }
  function clearInspectorDraft(key) {
    var map = getDrafts();
    if (map[key]) { delete map[key]; saveDrafts(map); }
  }
  function scheduleDraftFlush() {
    if (inspOpening || inspSaving) return;
    clearTimeout(draftTimer);
    draftTimer = setTimeout(function () { flushInspectorDraft(false); }, 350);
  }
  function restoreInspectorDraft() {
    var key = draftKeyForInspector();
    var map = getDrafts();
    var entry = map[key];
    if (!entry || !entry.values) return false;
    if (entry.ts && Date.now() - entry.ts > 7 * 86400000) { delete map[key]; saveDrafts(map); return false; }
    var current = collectInspectorFields();
    var same = true;
    for (var i = 0; i < DRAFT_FIELDS.length; i++) {
      var f = DRAFT_FIELDS[i];
      if (entry.values[f] != null && String(entry.values[f]) !== String(current[f] == null ? '' : current[f])) { same = false; break; }
    }
    if (same) return false;
    // Não sobrescreve item existente que já tenha dados se o rascunho estiver vazio
    var anyVal = false;
    for (var j = 0; j < DRAFT_FIELDS.length; j++) { if (String(entry.values[DRAFT_FIELDS[j]] || '').trim()) { anyVal = true; break; } }
    if (!anyVal) return false;
    for (var k = 0; k < DRAFT_FIELDS.length; k++) {
      var fld = DRAFT_FIELDS[k];
      if (entry.values[fld] == null) continue;
      var el = $(fld);
      if (!el) continue;
      // Evita sobrescrever status/ciclo com valores inválidos
      if (fld === 'inspStatus') {
        var okSt = false;
        for (var o = 0; o < el.options.length; o++) if (el.options[o].value === entry.values[fld]) okSt = true;
        if (!okSt) continue;
      }
      el.value = entry.values[fld];
    }
    if (g('onInspCycleChange')) { try { window.onInspCycleChange(); } catch (e) {} }
    if (g('checkInspectorDuplicate')) { try { window.checkInspectorDuplicate(); } catch (e) {} }
    toast('Rascunho restaurado para este formulário.', 'ok');
    return true;
  }

  function wrapInspector() {
    var origOpen = g('openInspectorModal');
    if (origOpen && !origOpen.__vpuWrapped) {
      var wrappedOpen = function (id) {
        var r = origOpen.apply(this, arguments);
        try {
          inspOpening = true;
          var restored = restoreInspectorDraft();
          inspBaseline = JSON.stringify(collectInspectorFields());
          if (!restored) inspBaseline = inspBaseline; // baseline após preenchimento original
          // Normaliza datas visivelmente inválidas? Mantém rascunho até salvar
          var panel = $('inspScrollBody');
          if (panel && panel.dataset.vpuBound !== '1') {
            panel.dataset.vpuBound = '1';
            panel.addEventListener('input', scheduleDraftFlush);
            panel.addEventListener('change', scheduleDraftFlush);
          }
        } catch (e) {}
        finally { setTimeout(function () { inspOpening = false; }, 30); }
        return r;
      };
      wrappedOpen.__vpuWrapped = true;
      window.openInspectorModal = wrappedOpen;
    }

    var origClose = g('closeInspectorModal');
    if (origClose && !origClose.__vpuWrapped) {
      var wrappedClose = function () {
        try { if (!inspSaving) flushInspectorDraft(false); } catch (e) {}
        return origClose.apply(this, arguments);
      };
      wrappedClose.__vpuWrapped = true;
      window.closeInspectorModal = wrappedClose;
    }

    var origSave = g('saveInspector');
    if (origSave && !origSave.__vpuWrapped) {
      var wrappedSave = async function (openNext) {
        if (inspSaving) return;
        if (!window.VoithDB || !VoithDB.isEditor || !VoithDB.isEditor()) { if (g('openLoginModal')) window.openLoginModal(); return; }
        var codeEl = $('inspCode');
        var descEl = $('inspDesc');
        var code = codeEl ? String(codeEl.value || '').trim().toUpperCase() : '';
        var desc = descEl ? String(descEl.value || '').trim() : '';
        if (codeEl && codeEl.value !== code) codeEl.value = code;
        if (!code || !desc) {
          toast('Preencha Código e Descrição.', 'err');
          if (!code && codeEl) codeEl.focus(); else if (descEl) descEl.focus();
          return;
        }
        // Normalizações tolerantes antes de salvar
        normalizeDateValue($('inspDate'));
        normalizeDateValue($('inspCustDate'));
        normalizeMeasure($('inspMin'));
        normalizeMeasure($('inspMax'));
        if (codeEl) codeEl.value = code;
        var savedKey = draftKeyForInspector();
        // Garante código canônico sem espaços duplicados
        var codeClean = code.replace(/\s+/g, ' ');
        if (codeEl && codeEl.value !== codeClean) { codeEl.value = codeClean; code = codeClean; }
        inspSaving = true;
        setBusyButtons('#inspectorOverlay button[onclick*="saveInspector"]', true, 'Salvando...');
        showProgress(true);
        try {
          await origSave.apply(this, arguments);
          var overlayEl = $('inspectorOverlay');
          var savedOk = Boolean(openNext || !overlayEl || overlayEl.classList.contains('hidden'));
          if (savedOk) {
            clearInspectorDraft(savedKey);
            inspBaseline = JSON.stringify(collectInspectorFields());
          }
        } catch (e) {
          if (window.VoithDiagnostics) { try { VoithDiagnostics.capture('error', 'Falha ao salvar ficha', { message: String(e && e.message || e) }); } catch (e2) {} }
          toast('Não foi possível salvar a ficha. Tente novamente.', 'err');
        } finally {
          inspSaving = false;
          setBusyButtons('#inspectorOverlay button[onclick*="saveInspector"]', false, '');
          // Restaura rótulos originais
          var btns = document.querySelectorAll('#inspectorOverlay button[onclick*="saveInspector"]');
          for (var i = 0; i < btns.length; i++) {
            var b = btns[i];
            if (b.dataset.vpuOrigText) { b.textContent = b.dataset.vpuOrigText; delete b.dataset.vpuOrigText; }
          }
          showProgress(false);
        }
      };
      wrappedSave.__vpuWrapped = true;
      window.saveInspector = wrappedSave;
    }

    // Aviso de duplicidade tolerante (canônico: ignora hífens, espaços e caixa)
    var origDup = g('checkInspectorDuplicate');
    if (origDup && !origDup.__vpuWrapped) {
      var wrappedDup = function () {
        var r = origDup.apply(this, arguments);
        try {
          var warn = $('inspDupWarn');
          if (!warn || !warn.classList.contains('hidden')) return r;
          var codeRaw = String(($('inspCode') || {}).value || '').trim();
          if (!codeRaw || !window.VoithSearch || !window.VoithSearch.canonicalCode) return r;
          var curId = Number(($('inspId') || {}).value || -1);
          var c = window.VoithSearch.canonicalCode(codeRaw);
          if (!c) return r;
          var list = (VoithDB.state && VoithDB.state.instruments) || [];
          var dup = list.find(function (x) { return x.id !== curId && window.VoithSearch.canonicalCode(x.code) === c; });
          if (dup) {
            warn.textContent = '⚠ Código semelhante já cadastrado: ' + dup.code + ' — ' + dup.desc;
            warn.className = 'text-[11px] font-bold mt-1 text-amber-600 dark:text-amber-400';
          }
        } catch (e) {}
        return r;
      };
      wrappedDup.__vpuWrapped = true;
      window.checkInspectorDuplicate = wrappedDup;
    }

    // Datas tolerantes ao sair do campo
    var overlay = $('inspectorOverlay');
    if (overlay && overlay.dataset.vpuDateBound !== '1') {
      overlay.dataset.vpuDateBound = '1';
      overlay.addEventListener('blur', function (ev) {
        var t = ev.target;
        if (!t || t.tagName !== 'INPUT') return;
        if (t.id === 'inspDate' || t.id === 'inspCustDate') normalizeDateValue(t);
        if (t.id === 'inspMin' || t.id === 'inspMax') normalizeMeasure(t);
      }, true);
    }
  }

  function wrapCustodyForms() {
    var origSaveCust = g('saveCustodyModal');
    if (origSaveCust && !origSaveCust.__vpuWrapped) {
      var wrappedSaveCust = async function () {
        if (custSaving) return;
        var holderEl = $('custHolderInp');
        var holder = holderEl ? String(holderEl.value || '').replace(/\s+/g, ' ').trim() : '';
        if (holderEl) holderEl.value = holder;
        normalizeDateValue($('custDateInp'));
        custSaving = true;
        setBusyButtons('#custodyModal button[onclick*="saveCustodyModal"]', true, 'Salvando...');
        showProgress(true);
        try {
          await origSaveCust.apply(this, arguments);
        } catch (e) {
          toast('Não foi possível salvar a cautela. Tente novamente.', 'err');
        } finally {
          custSaving = false;
          setBusyButtons('#custodyModal button[onclick*="saveCustodyModal"]', false, '');
          var btns = document.querySelectorAll('#custodyModal button[onclick*="saveCustodyModal"]');
          for (var i = 0; i < btns.length; i++) {
            if (btns[i].dataset.vpuOrigText) { btns[i].textContent = btns[i].dataset.vpuOrigText; delete btns[i].dataset.vpuOrigText; }
          }
          showProgress(false);
        }
      };
      wrappedSaveCust.__vpuWrapped = true;
      window.saveCustodyModal = wrappedSaveCust;
    }

    var origReturn = g('confirmCustodyReturn');
    if (origReturn && !origReturn.__vpuWrapped) {
      var wrappedReturn = async function () {
        if (returnSaving) return;
        returnSaving = true;
        setBusyButtons('#custodyModal button[onclick*="confirmCustodyReturn"]', true, 'Registrando...');
        showProgress(true);
        try {
          await origReturn.apply(this, arguments);
        } catch (e) {
          toast('Não foi possível registrar a devolução. Tente novamente.', 'err');
        } finally {
          returnSaving = false;
          setBusyButtons('#custodyModal button[onclick*="confirmCustodyReturn"]', false, '');
          var btns = document.querySelectorAll('#custodyModal button[onclick*="confirmCustodyReturn"]');
          for (var i = 0; i < btns.length; i++) {
            if (btns[i].dataset.vpuOrigText) { btns[i].textContent = btns[i].dataset.vpuOrigText; delete btns[i].dataset.vpuOrigText; }
          }
          showProgress(false);
        }
      };
      wrappedReturn.__vpuWrapped = true;
      window.confirmCustodyReturn = wrappedReturn;
    }

    var modal = $('custodyModal');
    if (modal && modal.dataset.vpuDateBound !== '1') {
      modal.dataset.vpuDateBound = '1';
      modal.addEventListener('blur', function (ev) {
        if (ev.target && ev.target.id === 'custDateInp') normalizeDateValue(ev.target);
      }, true);
    }

    // Aviso de saída com alterações não salvas na ficha do instrumento
    if (!window.__vpuBeforeUnloadBound) {
      window.__vpuBeforeUnloadBound = true;
      window.addEventListener('beforeunload', function (ev) {
        try {
          var ov = $('inspectorOverlay');
          if (!ov || ov.classList.contains('hidden') || inspSaving) return;
          if (JSON.stringify(collectInspectorFields()) === inspBaseline) return;
          ev.preventDefault();
          ev.returnValue = '';
        } catch (e) {}
      });
    }
  }

  /* ===================== STATUS SEMÂNTICO (ÍCONE + TEXTO) ===================== */
  function wrapStatusBadge() {
    var orig = g('getStatusBadgeHtml');
    if (!orig || orig.__vpuWrapped) return;
    var iconByStatus = {
      'VENCIDA': 'i-triangle-exclamation',
      'PRÓXIMA DO VENCIMENTO': 'i-clock',
      'AGUARDANDO CALIBRAÇÃO': 'i-hourglass-half',
      'EM REPARO': 'i-wrench',
      'PENDÊNCIA DE DATA': 'i-calendar',
      'EM DIA': 'i-circle-check'
    };
    var wrapped = function (st) {
      var html = orig.apply(this, arguments);
      try {
        if (typeof html !== 'string' || html.indexOf('data-vp-status=') !== -1) return html;
        var key = String(st || 'EM DIA').toUpperCase();
        var icon = iconByStatus[key] || 'i-circle-check';
        return html.replace(/^(\s*<span\b[^>]*?)(>)/, '$1 data-vp-status="' + esc(key) + '"$2<svg class="vp-status-ico" aria-hidden="true"><use href="#' + icon + '"/></svg>');
      } catch (e) { return html; }
    };
    wrapped.__vpuWrapped = true;
    window.getStatusBadgeHtml = wrapped;
  }

  /* ===================== VIEWS: CARREGAMENTO, AÇÕES RÁPIDAS, LAB ===================== */
  function wrapNavigation() {
    var origNav = g('navigateTo');
    if (origNav && !origNav.__vpuWrapped) {
      var wrappedNav = function (view) {
        var r = origNav.apply(this, arguments);
        try {
          var target = $('view-' + String(view || (VoithDB.state && VoithDB.state.view) || 'command'));
          if (target) {
            target.classList.add('vpu-view-loading');
            setTimeout(function () { target.classList.remove('vpu-view-loading'); }, 220);
          }
        } catch (e) {}
        return r;
      };
      wrappedNav.__vpuWrapped = true;
      window.navigateTo = wrappedNav;
    }
  }

  function enhanceInventoryToolbar() {
    var viewInv = $('view-inventory');
    if (!viewInv) return;
    var actionsRow = viewInv.querySelector('.flex.flex-wrap.items-center.justify-between.gap-3 > div:last-child');
    if (!actionsRow || actionsRow.dataset.vpuEnhanced === '1') return;
    actionsRow.dataset.vpuEnhanced = '1';
    var mk = function (id, icon, label, onclick, title) {
      var b = document.createElement('button');
      b.type = 'button';
      b.id = id;
      b.className = 'px-3 py-1.5 bg-white dark:bg-[#091527] hover:border-[#004C97] border border-[#DCE4EE] dark:border-[#23426B] font-bold rounded-lg transition cursor-pointer inline-flex items-center gap-1.5';
      b.title = title || label;
      b.setAttribute('onclick', onclick);
      b.innerHTML = '<svg class="vp-ico text-[#004C97] dark:text-[#00A8E8]" aria-hidden="true"><use href="#' + icon + '"/></svg> ' + esc(label);
      return b;
    };
    // Insere após "Folha Armário" se existir, senão no fim
    var refBtn = actionsRow.querySelector('button[onclick*="openPrintModalFromInventory"]');
    var labelsBtn = mk('vpuInvLabelsBtn', 'i-qr-code', 'Etiquetas', "vfoOpenLabelModal([])", 'Imprimir etiquetas QR / Code 128 do filtro atual');
    var csvBtn = mk('vpuInvCsvBtn', 'i-file-csv', 'Exportar CSV', "exportCSV()", 'Exportar base completa em CSV');
    if (refBtn && refBtn.parentNode === actionsRow) {
      actionsRow.insertBefore(labelsBtn, refBtn.nextSibling);
      actionsRow.insertBefore(csvBtn, labelsBtn.nextSibling);
    } else {
      actionsRow.appendChild(labelsBtn);
      actionsRow.appendChild(csvBtn);
    }
  }

  function enhanceBatchDock() {
    var dock = $('batchDock');
    if (!dock || dock.dataset.vpuEnhanced === '1') return;
    dock.dataset.vpuEnhanced = '1';
    var inner = dock.querySelector('.flex.flex-wrap.items-center.gap-2') || dock.lastElementChild;
    if (!inner) return;
    var mk = function (id, icon, label, onclick, cls) {
      var b = document.createElement('button');
      b.type = 'button';
      b.id = id;
      b.className = 'px-3 py-1.5 rounded-lg font-extrabold cursor-pointer inline-flex items-center gap-1.5 ' + cls;
      b.setAttribute('onclick', onclick);
      b.innerHTML = '<svg class="vp-ico" aria-hidden="true"><use href="#' + icon + '"/></svg> ' + esc(label);
      return b;
    };
    inner.insertBefore(mk('vpuBatchLabelsBtn', 'i-qr-code', 'Etiquetas', "vfoOpenLabelModal(Array.from(VoithDB.state.selectedIds))", 'bg-emerald-500 hover:bg-emerald-400 text-slate-950'), inner.firstChild);
    inner.insertBefore(mk('vpuBatchCopyBtn', 'i-copy', 'Copiar', "vpuCopySelectedItems()", 'bg-white/10 hover:bg-white/20 text-white border border-white/15'), inner.firstChild);
  }

  window.vpuCopySelectedItems = function () {
    var ids = (window.VoithDB && VoithDB.state && VoithDB.state.selectedIds) ? Array.from(VoithDB.state.selectedIds) : [];
    var list = ((window.VoithDB && VoithDB.state && VoithDB.state.instruments) || []).filter(function (it) { return ids.indexOf(it.id) !== -1; });
    if (!list.length) { toast('Nenhum instrumento selecionado.', 'warn'); return; }
    var lines = ['*VOITH TURBO — SELEÇÃO (' + list.length + ')*'].concat(list.map(function (it) {
      var val = g('toBRDateStr') ? window.toBRDateStr(it.proxCal) : (it.proxCal || '-');
      return '• ' + it.code + ' — ' + it.desc + ' | ' + (it.local || 'S/Local') + ' | Val.: ' + (val || '-');
    }));
    if (g('copyTextToClipboard')) window.copyTextToClipboard(lines.join('\n'), list.length + ' item(ns) copiado(s)!');
  };

  function enhanceLabToolbar() {
    var viewLab = $('view-lab');
    if (!viewLab) return;
    var actionsRow = viewLab.querySelector('.flex.flex-wrap.items-center.justify-between.gap-3 > div:last-child');
    if (!actionsRow || actionsRow.dataset.vpuEnhanced === '1') return;
    actionsRow.dataset.vpuEnhanced = '1';
    var b1 = document.createElement('button');
    b1.type = 'button';
    b1.id = 'vpuLabCopyBtn';
    b1.className = 'px-3 py-2 bg-white dark:bg-[#091527] hover:border-[#004C97] border border-[#DCE4EE] dark:border-[#23426B] font-bold rounded-lg transition cursor-pointer inline-flex items-center gap-1.5';
    b1.title = 'Copiar linhas externas visíveis na tabela';
    b1.setAttribute('onclick', 'vpuCopyLabRows()');
    b1.innerHTML = '<svg class="vp-ico text-[#004C97] dark:text-[#00A8E8]" aria-hidden="true"><use href="#i-copy"/></svg> Copiar Lista';
    var b2 = document.createElement('button');
    b2.type = 'button';
    b2.id = 'vpuLabCsvBtn';
    b2.className = 'px-3 py-2 bg-white dark:bg-[#091527] hover:border-[#004C97] border border-[#DCE4EE] dark:border-[#23426B] font-bold rounded-lg transition cursor-pointer inline-flex items-center gap-1.5';
    b2.title = 'Exportar histórico externo visível em CSV';
    b2.setAttribute('onclick', 'vpuExportLabCsv()');
    b2.innerHTML = '<svg class="vp-ico text-emerald-600" aria-hidden="true"><use href="#i-file-csv"/></svg> Exportar CSV';
    actionsRow.appendChild(b1);
    actionsRow.appendChild(b2);
  }

  function collectLabTableRows() {
    var tbody = $('labHistoryTbody');
    if (!tbody) return [];
    var rows = tbody.querySelectorAll('tr');
    var out = [];
    for (var i = 0; i < rows.length; i++) {
      var cells = rows[i].querySelectorAll('td');
      if (cells.length < 6) continue;
      var txt = [];
      for (var c = 0; c < cells.length; c++) {
        var val = String(cells[c].textContent || '').replace(/\s+/g, ' ').trim();
        if (val) txt.push(val);
      }
      if (txt.length) out.push(txt);
    }
    return out;
  }
  window.vpuCopyLabRows = function () {
    var rows = collectLabTableRows();
    if (!rows.length) { toast('Nenhuma linha de laboratório para copiar.', 'warn'); return; }
    var lines = ['*VOITH TURBO — LABORATÓRIO EXTERNO (' + rows.length + ')*'].concat(rows.map(function (r) { return '• ' + r.join(' | '); }));
    if (g('copyTextToClipboard')) window.copyTextToClipboard(lines.join('\n'), rows.length + ' linha(s) copiada(s)!');
  };
  window.vpuExportLabCsv = function () {
    var rows = collectLabTableRows();
    if (!rows.length) { toast('Nenhuma linha de laboratório para exportar.', 'warn'); return; }
    var escCsv = function (v) { return '"' + String(v == null ? '' : v).replace(/"/g, '""') + '"'; };
    var csv = rows.map(function (r) { return r.map(escCsv).join(';'); }).join('\n');
    try {
      var blob = new Blob(['\uFEFF' + csv], { type: 'text/csv;charset=utf-8;' });
      var a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = 'voith-laboratorio-' + new Date().toISOString().slice(0, 10) + '.csv';
      a.click();
      setTimeout(function () { URL.revokeObjectURL(a.href); }, 1500);
      toast('CSV do laboratório exportado!', 'ok');
    } catch (e) { toast('Não foi possível exportar o CSV.', 'err'); }
  };

  function wrapLabTables() {
    var orig = g('renderLabTables');
    if (!orig || orig.__vpuWrapped) return;
    var wrapped = function () {
      var r = orig.apply(this, arguments);
      try {
        // Reforça dica de SLA nas linhas da tabela (dias em atraso ou restantes)
        var tbody = $('labHistoryTbody');
        var st = window.VoithDB && VoithDB.state;
        if (tbody && st && Array.isArray(st.history)) {
          var ref = VoithDB.getRefDate ? VoithDB.getRefDate() : new Date();
          var rows = tbody.querySelectorAll('tr');
          var hist = st.history;
          for (var i = 0; i < rows.length; i++) {
            var codeCell = rows[i].querySelector('td:nth-child(4) strong');
            if (!codeCell) continue;
            var code = String(codeCell.textContent || '').trim();
            var dateCellTxt = String((rows[i].querySelector('td:nth-child(2)') || {}).textContent || '');
            var dateMatch = dateCellTxt.match(/Prev:\s*([0-9]{2}\/[0-9]{2}\/[0-9]{4})/);
            var target = null;
            for (var h = 0; h < hist.length; h++) {
              if (String(hist[h].code || '').trim() !== code || hist[h].status === 'CONCLUÍDO') continue;
              if (!dateMatch) { target = hist[h]; break; }
              var dp = g('parseDateBR') ? window.parseDateBR(dateMatch[1]) : null;
              if (dp && hist[h].datePrev && g('parseDateBR')) {
                var hp = window.parseDateBR(hist[h].datePrev);
                if (hp && hp.getTime() === dp.getTime()) { target = hist[h]; break; }
              }
              if (!target) target = hist[h];
            }
            if (!target) continue;
            var dp2 = g('parseDateBR') ? window.parseDateBR(target.datePrev) : null;
            var de = g('parseDateBR') ? window.parseDateBR(target.dateEnvio) : null;
            var badgeCell = rows[i].querySelector('td:nth-child(7)');
            if (badgeCell && dp2 && g('daysBetween')) {
              var diff = window.daysBetween(ref, dp2);
              var extra = '';
              if (diff < 0) extra = '<div class="text-[9.5px] font-bold text-rose-600 dark:text-rose-400 mt-0.5">' + Math.abs(diff) + 'd em atraso</div>';
              else extra = '<div class="text-[9.5px] font-bold text-slate-500 mt-0.5">SLA: ' + diff + 'd</div>';
              if (!badgeCell.querySelector('.vpu-sla-extra')) {
                var sp = document.createElement('div');
                sp.className = 'vpu-sla-extra';
                sp.innerHTML = extra;
                badgeCell.appendChild(sp);
              }
            }
          }
        }
      } catch (e) {}
      return r;
    };
    wrapped.__vpuWrapped = true;
    window.renderLabTables = wrapped;
  }

  function wrapRenderAll() {
    var orig = g('renderAllViews');
    if (!orig || orig.__vpuWrapped) return;
    var wrapped = function () {
      var r = orig.apply(this, arguments);
      try {
        enhanceInventoryToolbar();
        enhanceBatchDock();
        enhanceLabToolbar();
        backgroundRoles();
      } catch (e) {}
      return r;
    };
    wrapped.__vpuWrapped = true;
    window.renderAllViews = wrapped;
  }

  function wrapBatchSelectionUI() {
    var orig = g('updateBatchDockUI');
    if (!orig || orig.__vpuWrapped) return;
    var wrapped = function () {
      var r = orig.apply(this, arguments);
      try { enhanceBatchDock(); } catch (e) {}
      return r;
    };
    wrapped.__vpuWrapped = true;
    window.updateBatchDockUI = wrapped;
  }

  /* ===================== TEMA / FÁBRICA WRAPPERS ===================== */
  function wrapThemeFunctions() {
    var origTheme = g('toggleTheme');
    if (origTheme && !origTheme.__vpuWrapped) {
      var wrappedTheme = function () {
        var r = origTheme.apply(this, arguments);
        try {
          var isDark = document.documentElement.classList.contains('dark');
          writeLS(KEYS.themeMode, isDark ? 'dark' : 'light');
          refreshAppearancePanel();
        } catch (e) {}
        return r;
      };
      wrappedTheme.__vpuWrapped = true;
      window.toggleTheme = wrappedTheme;
    }
    var origFactory = g('toggleFactoryMode');
    if (origFactory && !origFactory.__vpuWrapped) {
      var wrappedFactory = function () {
        var r = origFactory.apply(this, arguments);
        try { refreshAppearancePanel(); } catch (e) {}
        return r;
      };
      wrappedFactory.__vpuWrapped = true;
      window.toggleFactoryMode = wrappedFactory;
    }
  }

  /* ===================== ATALHOS GLOBAIS ===================== */
  function focusSearch() {
    if ($('vpScannerModal') && !$('vpScannerModal').classList.contains('hidden')) return;
    var view = (window.VoithDB && VoithDB.state && VoithDB.state.view) || 'command';
    var hero = $('heroQuickSearchInput');
    if (view === 'command' && hero && hero.offsetParent !== null) {
      hero.focus();
      try { hero.select(); } catch (e) {}
      return;
    }
    if (view === 'inventory') {
      var inv = $('invSearchInput');
      if (inv && inv.offsetParent !== null) { inv.focus(); try { inv.select(); } catch (e) {} return; }
    }
    if (view === 'custody') {
      var cus = $('custodySearchInput');
      if (cus && cus.offsetParent !== null) { cus.focus(); try { cus.select(); } catch (e) {} return; }
    }
    if (view === 'lab') {
      var lab = $('labSearchInput');
      if (lab && lab.offsetParent !== null) { lab.focus(); try { lab.select(); } catch (e) {} return; }
    }
    if (g('openCommandPalette')) window.openCommandPalette();
  }

  function attachShortcuts() {
    if (attachShortcuts.__bound) return;
    attachShortcuts.__bound = true;
    document.addEventListener('keydown', function (ev) {
      if (ev.defaultPrevented) return;
      var typing = isTypingTarget(ev.target);
      // "/" foca a busca quando não está digitando
      if (!typing && !ev.ctrlKey && !ev.metaKey && !ev.altKey && ev.key === '/') {
        if (isModalOpen()) return;
        ev.preventDefault();
        focusSearch();
        return;
      }
      // "?" abre a ajuda
      if (!typing && !ev.ctrlKey && !ev.metaKey && !ev.altKey && (ev.key === '?' || (ev.key === '/' && ev.shiftKey))) {
        if (isModalOpen()) return;
        ev.preventDefault();
        window.openShortcutsHelp();
        return;
      }
      if (!ev.altKey || ev.ctrlKey || ev.metaKey) return;
      if (typing) return;
      if (isModalOpen() && ev.key.toLowerCase() !== 'e' && ev.key.toLowerCase() !== 'p') return;
      var k = String(ev.key || '').toLowerCase();
      if (k === 'e') { ev.preventDefault(); if (g('openScannerModal')) window.openScannerModal({}); }
      else if (k === 'p') { ev.preventDefault(); if (g('openPendenciesCenter')) window.openPendenciesCenter(); }
      else if (k === 'r') { ev.preventDefault(); if (g('openRondaModal')) window.openRondaModal(); }
      else if (k === 'l') { ev.preventDefault(); if (g('vfoOpenLabelModal')) window.vfoOpenLabelModal([]); }
      else if (k === 't') { ev.preventDefault(); if (g('toggleTheme')) window.toggleTheme(); }
      else if (k === 'd') { ev.preventDefault(); if (g('openDiagnosticsModal')) window.openDiagnosticsModal(); }
      else if (k === 'j') { ev.preventDefault(); window.openAppearancePanel(); }
    }, true);
  }

  /* ===================== MENU / NAVEGAÇÃO ===================== */
  function enhanceMenus() {
    var dd = $('systemMenuDropdown');
    if (dd && !$('vpuMenuAppearance')) {
      var exportDiag = null;
      var btns = dd.querySelectorAll('button[onclick*="VoithDiagnostics"]');
      if (btns.length) exportDiag = btns[btns.length - 1];
      var mkItem = function (id, icon, label, fn, color) {
        var b = document.createElement('button');
        b.type = 'button';
        b.id = id;
        b.className = 'w-full px-3.5 py-2 text-left hover:bg-[#F3F6FA] dark:hover:bg-[#132846] flex items-center gap-2.5 font-semibold cursor-pointer';
        b.setAttribute('onclick', fn);
        b.innerHTML = '<svg class="vp-ico ' + color + ' w-4 text-center" aria-hidden="true"><use href="#' + icon + '"/></svg> ' + label;
        return b;
      };
      var divider = document.createElement('div');
      divider.className = 'border-t border-[#DCE4EE] dark:border-[#172E4E] my-1.5';
      var title = document.createElement('div');
      title.className = 'px-3.5 py-1 text-[10px] font-extrabold uppercase tracking-widest text-slate-400';
      title.textContent = 'Interface & Suporte';
      var appBtn = mkItem('vpuMenuAppearance', 'i-palette', 'Aparência & Densidade', 'closeSystemMenu(); openAppearancePanel();', 'text-sky-500');
      var keyBtn = mkItem('vpuMenuShortcuts', 'i-keyboard', 'Atalhos de Teclado', 'closeSystemMenu(); openShortcutsHelp();', 'text-indigo-500');
      var diagBtn = mkItem('vpuMenuDiagnostics', 'i-stethoscope', 'Central de Diagnóstico', 'closeSystemMenu(); openDiagnosticsModal();', 'text-rose-500');
      if (exportDiag && exportDiag.parentNode === dd) {
        dd.insertBefore(divider, exportDiag);
        dd.insertBefore(title, exportDiag);
        dd.insertBefore(appBtn, exportDiag);
        dd.insertBefore(keyBtn, exportDiag);
        dd.insertBefore(diagBtn, exportDiag);
      } else {
        dd.appendChild(divider);
        dd.appendChild(title);
        dd.appendChild(appBtn);
        dd.appendChild(keyBtn);
        dd.appendChild(diagBtn);
      }
    }
    // Botão de aparência na barra lateral, se houver área de ferramentas
    var sbTools = document.querySelector('#vpSidebar .ck-sb-tool');
    if (sbTools && !$('vpuSbAppearance')) {
      var wrap = sbTools.parentElement;
      var b = document.createElement('button');
      b.type = 'button';
      b.id = 'vpuSbAppearance';
      b.className = 'ck-sb-tool';
      b.title = 'Aparência e densidade';
      b.setAttribute('aria-label', 'Aparência e densidade');
      b.setAttribute('onclick', 'closeMobileSidebar(); openAppearancePanel();');
      b.innerHTML = '<svg class="vp-ico w-5 text-center text-fuchsia-400 shrink-0" aria-hidden="true"><use href="#i-palette"/></svg><span class="ck-sb-label truncate">Aparência</span>';
      wrap.insertBefore(b, sbTools);
    }
  }

  /* ===================== EVENTOS GLOBAIS ===================== */
  function listenSystemTheme() {
    try {
      if (!window.matchMedia) return;
      mql = window.matchMedia('(prefers-color-scheme: dark)');
      var handler = function () {
        if (getThemeMode() === 'system') applyThemeMode('system', false);
      };
      if (mql.addEventListener) mql.addEventListener('change', handler);
      else if (mql.addListener) mql.addListener(handler);
    } catch (e) {}
  }

  function enhanceExistingDom() {
    enhanceHeroSearch();
    enhanceSyncPill();
    enhanceMenus();
    enhanceInventoryToolbar();
    enhanceBatchDock();
    enhanceLabToolbar();
    backgroundRoles();
    var dd = $('systemMenuDropdown');
    if (dd) {
      // Reforça o atalho visual "/" no botão de busca do topo (desktop)
      var topSearchBtn = document.querySelector('.ck-topbar button[onclick="openCommandPalette()"]');
      if (topSearchBtn && !topSearchBtn.querySelector('.vpu-top-kbd')) {
        var kb = document.createElement('kbd');
        kb.className = 'vpu-top-kbd hidden lg:inline-block font-mono text-[10px] font-bold px-1.5 py-0.5 rounded bg-white dark:bg-[#091527] border border-[#DCE4EE] dark:border-[#23426B] text-slate-500 shrink-0';
        kb.textContent = '/';
        topSearchBtn.appendChild(kb);
      }
    }
    // Botão de voz nas buscas internas de inventário, cautelas e laboratório
    var addMic = function (inputId, micId) {
      var inp = $(inputId);
      if (!inp || $(micId)) return;
      var wrap = inp.parentElement;
      if (!wrap) return;
      var b = document.createElement('button');
      b.type = 'button';
      b.id = micId;
      b.className = 'absolute right-2 top-1/2 -translate-y-1/2 w-7 h-7 rounded-md text-slate-400 hover:text-[#004C97] dark:hover:text-[#00A8E8] flex items-center justify-center cursor-pointer';
      b.title = 'Buscar por voz';
      b.setAttribute('aria-label', 'Buscar por voz');
      b.innerHTML = '<svg class="vp-ico text-xs" aria-hidden="true"><use href="#i-microphone"/></svg>';
      b.addEventListener('click', function () { startVoiceSearch(inputId); });
      inp.style.paddingRight = '2.2rem';
      wrap.appendChild(b);
    };
    addMic('invSearchInput', 'vpuInvMicBtn');
    addMic('custodySearchInput', 'vpuCustodyMicBtn');
    addMic('labSearchInput', 'vpuLabMicBtn');
  }

  function init() {
    injectCss();
    applyAppearance();
    wrapThemeFunctions();
    wrapCloud();
    enhanceSyncPill();
    wrapStatusBadge();
    wrapNavigation();
    wrapHeroQuickSearch();
    wrapCommandPaletteOpen();
    wrapInspector();
    wrapCustodyForms();
    wrapLabTables();
    wrapRenderAll();
    wrapBatchSelectionUI();
    listenSystemTheme();
    attachShortcuts();
    enhanceExistingDom();
    // Os wrappers já são instalados antes do bootApp; não força um render duplicado aqui.
    enhanceExistingDom();

    // Atualizações leves conforme o DOM dinâmico é renderizado
    var domTimer = null;
    try {
      var mo = new MutationObserver(function () {
        if (domTimer) return;
        domTimer = setTimeout(function () {
          domTimer = null;
          if (document.hidden) return;
          try {
            enhanceSyncPill();
            enhanceMenus();
            enhanceInventoryToolbar();
            enhanceBatchDock();
            enhanceLabToolbar();
            enhanceCommandPaletteDom();
          } catch (e) {}
        }, 400);
      });
      mo.observe(document.body, { childList: true, subtree: true });
    } catch (e) {}
    setInterval(function () {
      if (document.hidden) return;
      try {
        enhanceMenus();
        enhanceSyncPill();
        // Se o pill estiver oculto, mantém estado inicial
        if ($('vpuSyncPillText') && !$('vpuSyncPillText').textContent) {
          var txt = $('cloudText') ? $('cloudText').textContent : '';
          if (txt) $('vpuSyncPillText').textContent = txt.length > 18 ? txt.slice(0, 17) + '…' : txt;
        }
      } catch (e) {}
    }, 5000);
    document.addEventListener('visibilitychange', function () {
      if (document.hidden) return;
      try { enhanceMenus(); enhanceSyncPill(); } catch (e) {}
    });
  }

  window.VoithUxPro = {
    keys: KEYS,
    getPrefs: getPrefs,
    applyAppearance: applyAppearance,
    setThemeMode: setThemeMode,
    setDensity: setDensity,
    toggleNight: toggleNight,
    toggleFactory: toggleFactory,
    toggleKiosk: toggleKiosk,
    resetAppearance: resetAppearance,
    openAppearancePanel: function () { window.openAppearancePanel(); },
    openShortcutsHelp: function () { window.openShortcutsHelp(); },
    openDiagnosticsModal: function () { window.openDiagnosticsModal(); },
    startVoiceSearch: startVoiceSearch,
    focusSearch: focusSearch,
    showProgress: showProgress
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
