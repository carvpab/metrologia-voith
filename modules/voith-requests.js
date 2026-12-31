/* ============================================================================
 * VOITH TURBO — REQUESTS & HIERARCHY MODULE (v2.0)
 * - Solicitações QR + Cautela Automática (via RPC autenticada voith_manage_request)
 * - Hierarquia N10-N100 + Políticas (via RPC autenticada voith_save_panel_setting)
 * - Painel RBAC de 2 colunas embutido direto na aba (zero sobreposição de modais)
 * ============================================================================ */
(function () {
  'use strict';
  if (window.VoithRequests && window.VoithRequests.__v2) return;

  var REQ_POLICY_KEY = 'voith_requests_access_policy_v1';
  var USER_HIER_KEY = 'voith_user_hierarchies_v1';
  var SETTINGS_TABLE = 'voith_panel_settings';
  var POLICY_ROW_KEY = 'requests_access_policy';
  var USER_HIER_ROW_KEY = 'user_hierarchies';
  var PUBLIC_QR_URL = 'https://carvpab.github.io/metrologia-voith/solicitar.html';

  var _reqItems = [];
  var _reqLoaded = false;
  var _settingsCloudMissing = false;
  var _policySyncLabel = 'Cache local';
  var _approvingBusy = false;
  var _approveCtx = { req: null, selectedInstId: null };
  var _newReqUrgency = 'Normal';
  var _newReqSelectedId = null;
  var _newReqSuggestTimer = null;

  var HIERARCHY_TIERS = [
    { level: 10,  code: 'CONSULTA',    label: 'Consulta / Visitante',      bg: '#F1F5F9', fg: '#475569', bd: '#CBD5E1', av: '#64748B' },
    { level: 20,  code: 'OPERADOR',    label: 'Operador de Fábrica',       bg: '#F1F5F9', fg: '#334155', bd: '#CBD5E1', av: '#475569' },
    { level: 30,  code: 'AUXILIAR',    label: 'Estagiário / Auxiliar',     bg: '#E0F2FE', fg: '#0369A1', bd: '#BAE6FD', av: '#0284C7' },
    { level: 40,  code: 'TECNICO',     label: 'Técnico de Metrologia',     bg: '#CCFBF1', fg: '#0F766E', bd: '#99F6E4', av: '#0D9488' },
    { level: 50,  code: 'EDITOR',      label: 'Editor / Qualidade',        bg: '#DBEAFE', fg: '#1D4ED8', bd: '#BFDBFE', av: '#004C97' },
    { level: 60,  code: 'LIDER',       label: 'Inspetor Líder / Espec.',   bg: '#E0E7FF', fg: '#4338CA', bd: '#C7D2FE', av: '#4F46E5' },
    { level: 70,  code: 'SUPERVISOR',  label: 'Supervisor / Coordenador',  bg: '#F3E8FF', fg: '#7E22CE', bd: '#E9D5FF', av: '#9333EA' },
    { level: 85,  code: 'GERENTE',     label: 'Gerente / Engenharia',      bg: '#FFE4E6', fg: '#BE123C', bd: '#FECDD3', av: '#E11D48' },
    { level: 100, code: 'ADMIN_PANEL', label: 'Administrador de Painel',   bg: '#FEF3C7', fg: '#B45309', bd: '#FDE68A', av: '#D97706' }
  ];

  function injectStyles() {
    if (document.getElementById('voith-requests-panel-css')) return;
    var st = document.createElement('style');
    st.id = 'voith-requests-panel-css';
    st.textContent = [
      '#resetPassModal{z-index:2147483640!important;}',
      '#confirmModal{z-index:2147483642!important;}',
      '#vrApproveModal,#vrNewRequestModal{z-index:2147483639!important;}',
      '#qrPosterModal{z-index:2147483638!important;}',
      '.vr-urg-btn{padding:8px 10px;border-radius:9px;border:1.5px solid #DCE4EE;background:#F7F9FC;color:#0F172A;font-size:12px;font-weight:700;cursor:pointer;transition:all 140ms ease;}',
      'html.dark .vr-urg-btn{border-color:#23426B;background:#061121;color:#E2E8F0;}',
      '.vr-urg-btn.is-baixa{border-color:#10B981;background:rgba(16,185,129,.14);color:#047857;}',
      '.vr-urg-btn.is-normal{border-color:#004C97;background:rgba(0,76,151,.12);color:#004C97;}',
      '.vr-urg-btn.is-alta{border-color:#F59E0B;background:rgba(245,158,11,.16);color:#B45309;}',
      '.vr-urg-btn.is-critica{border-color:#E11D48;background:rgba(225,29,72,.15);color:#BE123C;}',
      'html.dark .vr-urg-btn.is-baixa{color:#6EE7B7;} html.dark .vr-urg-btn.is-normal{border-color:#00A8E8;color:#7DD3FC;} html.dark .vr-urg-btn.is-alta{color:#FCD34D;} html.dark .vr-urg-btn.is-critica{color:#FDA4AF;}',
      '#navBtnRequests.hidden,#mobNavBtnRequests.hidden,#mobNavRequests.hidden{display:none!important;}',
      '.ck-mob-nav.has-requests-tab{grid-template-columns:repeat(5,1fr)!important;}',
      '.ck-mob-nav.has-requests-tab .ck-mob-tab{font-size:9px;letter-spacing:-0.02em;white-space:nowrap;}',
      '.ck-mob-nav.has-requests-tab .ck-mob-badge{right:12%;}',
      '.vp-req-card{border-left-width:4px;transition:border-color 140ms ease,transform 140ms cubic-bezier(0.22,1,0.36,1);}',
      '.vp-req-card:hover{transform:translate3d(0,-1px,0);}',
      '.vp-req-st-PENDENTE{border-left-color:#F59E0B;} .vp-req-st-SEPARADO{border-left-color:#00A8E8;} .vp-req-st-ENTREGUE{border-left-color:#10B981;} .vp-req-st-RECUSADO{border-left-color:#E11D48;}',
      '.vp-req-meta{display:flex;flex-wrap:wrap;gap:6px 14px;align-items:center;}',
      '.vp-req-meta-chip{display:inline-flex;align-items:center;gap:5px;padding:3px 9px;border-radius:7px;background:rgba(148,163,184,0.12);font-size:11.5px;}',
      '.vp-prio-badge{display:inline-flex;align-items:center;padding:2px 8px;border-radius:999px;font-size:10px;font-weight:800;text-transform:uppercase;letter-spacing:0.04em;}',
      '.vp-prio-baixa{background:rgba(16,185,129,0.14);color:#047857;border:1px solid rgba(16,185,129,0.3);}',
      '.vp-prio-normal{background:rgba(0,76,151,0.12);color:#004C97;border:1px solid rgba(0,76,151,0.25);}',
      '.vp-prio-alta{background:rgba(245,158,11,0.16);color:#B45309;border:1px solid rgba(245,158,11,0.35);}',
      '.vp-prio-critica{background:rgba(225,29,72,0.16);color:#BE123C;border:1px solid rgba(225,29,72,0.35);}',
      'html.dark .vp-prio-baixa{color:#6EE7B7;} html.dark .vp-prio-normal{color:#7DD3FC;} html.dark .vp-prio-alta{color:#FCD34D;} html.dark .vp-prio-critica{color:#FDA4AF;}',
      '.vr-pick-item{width:100%;text-align:left;padding:9px 11px;border-radius:10px;border:1.5px solid #DCE4EE;background:#FFFFFF;cursor:pointer;transition:border-color 140ms ease,background-color 140ms ease;}',
      '.vr-pick-item:hover{border-color:#00A8E8;} .vr-pick-item.is-selected{border-color:#004C97;background:#EFF6FF;box-shadow:0 0 0 2px rgba(0,168,232,0.25);}',
      'html.dark .vr-pick-item{background:#091527;border-color:#172E4E;} html.dark .vr-pick-item:hover{border-color:#38BDF8;} html.dark .vr-pick-item.is-selected{border-color:#00A8E8;background:#0D2342;}',
      '.vr-suggest-box{background:#F7F9FC;border:1px solid #DCE4EE;border-radius:12px;padding:10px;} html.dark .vr-suggest-box{background:#0D1D34;border-color:#172E4E;}',
      '.vr-suggest-list{display:flex;flex-direction:column;gap:6px;max-height:190px;overflow-y:auto;padding-right:2px;}',
      '.vr-suggest-list:empty{display:none;}',
      '.vr-suggest-hint.is-empty{margin-top:6px;padding:8px 10px;border-radius:9px;border:1px dashed rgba(245,158,11,.45);background:rgba(245,158,11,.14);color:#B45309;font-weight:700;} html.dark .vr-suggest-hint.is-empty{color:#FCD34D;}',
      '.vr-suggest-count.is-empty{padding:1px 7px;border-radius:999px;border:1px solid rgba(245,158,11,.4);background:rgba(245,158,11,.14);color:#B45309;} html.dark .vr-suggest-count.is-empty{color:#FCD34D;}',
      '.vr-pick-item .vr-pick-code{font-family:"JetBrains Mono",ui-monospace,monospace;font-weight:800;color:#004C97;} html.dark .vr-pick-item .vr-pick-code{color:#00A8E8;}',
      '.vr-pick-badges{display:flex;flex-wrap:wrap;align-items:center;gap:4px;flex-shrink:0;}',
      '.vr-pick-badge{display:inline-flex;align-items:center;padding:1px 6px;border-radius:999px;font-size:9.5px;font-weight:800;line-height:1.5;border:1px solid transparent;white-space:nowrap;}',
      '.vr-pick-badge.is-ok{background:rgba(16,185,129,.12);color:#047857;border-color:rgba(16,185,129,.28);} html.dark .vr-pick-badge.is-ok{color:#6EE7B7;}',
      '.vr-pick-badge.is-loc{background:rgba(0,168,232,.12);color:#0369A1;border-color:rgba(0,168,232,.3);} html.dark .vr-pick-badge.is-loc{color:#7DD3FC;}',
      '.vr-pick-badge.is-noloc{background:rgba(245,158,11,.14);color:#B45309;border-color:rgba(245,158,11,.32);} html.dark .vr-pick-badge.is-noloc{color:#FCD34D;}',
      '.vr-pick-badge.is-out{background:rgba(124,58,237,.12);color:#6D28D9;border-color:rgba(124,58,237,.28);} html.dark .vr-pick-badge.is-out{color:#C4B5FD;}',
      '.vr-pick-meta{display:flex;flex-wrap:wrap;align-items:center;gap:1px 12px;font-size:11px;color:#64748B;margin-top:4px;} html.dark .vr-pick-meta{color:#94A3B8;}',
      '.vr-sel-chip{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:8px 10px;border-radius:10px;border:1.5px solid #004C97;background:#EFF6FF;} html.dark .vr-sel-chip{background:#0D2342;border-color:#00A8E8;}',
      '.vh-wrap{display:flex;flex-direction:column;gap:16px;}',
      '.vh-card{background:#FFFFFF;border:1px solid #DCE4EE;border-radius:14px;overflow:hidden;box-shadow:0 2px 10px rgba(15,23,42,0.03);}',
      'html.dark .vh-card{background:#091527;border-color:#172E4E;box-shadow:0 4px 16px rgba(0,0,0,0.25);}',
      '.vh-card-head{padding:14px 18px;background:#F7F9FC;border-bottom:1px solid #DCE4EE;display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:10px;}',
      'html.dark .vh-card-head{background:#0D1D34;border-bottom-color:#172E4E;}',
      '.vh-card-title{font-size:13px;font-weight:800;color:#004C97;display:inline-flex;align-items:center;gap:7px;} html.dark .vh-card-title{color:#38BDF8;}',
      '.vh-card-sub{font-size:11.5px;color:#64748B;margin-top:2px;} html.dark .vh-card-sub{color:#94A3B8;}',
      '.vh-card-body{padding:16px 18px;display:flex;flex-direction:column;gap:12px;}',
      '.vh-card-foot{padding:12px 18px;background:#F7F9FC;border-top:1px solid #DCE4EE;display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:10px;}',
      'html.dark .vh-card-foot{background:#061121;border-top-color:#172E4E;}',
      '.vh-ladder{display:flex;flex-wrap:wrap;gap:6px;}',
      '.vh-tier-chip{display:inline-flex;align-items:center;gap:5px;padding:4px 9px;border-radius:8px;font-size:10.5px;font-weight:700;border:1px solid transparent;}',
      '.vh-tier-num{font-family:"JetBrains Mono",ui-monospace,monospace;font-size:9.5px;font-weight:800;padding:1px 5px;border-radius:5px;background:rgba(15,23,42,0.08);}',
      'html.dark .vh-tier-num{background:rgba(255,255,255,0.12);}',
      '.vh-user-list{display:flex;flex-direction:column;gap:8px;}',
      '.vh-user-row{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:12px;padding:11px 14px;border-radius:11px;background:#F7F9FC;border:1px solid #DCE4EE;transition:border-color 140ms ease;}',
      '.vh-user-row:hover{border-color:#93C5FD;} html.dark .vh-user-row{background:#061121;border-color:#172E4E;} html.dark .vh-user-row:hover{border-color:#00A8E8;}',
      '.vh-user-info{display:flex;align-items:center;gap:11px;min-width:190px;flex:1;}',
      '.vh-avatar{width:36px;height:36px;border-radius:10px;display:flex;align-items:center;justify-content:center;font-family:"Space Grotesk",sans-serif;font-weight:700;font-size:12px;color:#FFFFFF;flex-shrink:0;}',
      '.vh-user-controls{display:flex;flex-wrap:wrap;align-items:center;gap:8px;}',
      '.vh-select{padding:7px 11px;border-radius:9px;border:1.5px solid #CBD5E1;background:#FFFFFF;color:#0F172A;font-size:12px;font-weight:700;outline:none;cursor:pointer;min-width:225px;}',
      'html.dark .vh-select{background:#0D1D34;border-color:#23426B;color:#F1F5F9;}',
      '.vh-input{width:100%;padding:8px 11px;border-radius:9px;border:1.5px solid #CBD5E1;background:#FFFFFF;color:#0F172A;font-family:"JetBrains Mono",ui-monospace,monospace;font-size:12px;outline:none;}',
      'html.dark .vh-input{background:#0D1D34;border-color:#23426B;color:#F1F5F9;}',
      '.vh-rules-grid{display:grid;grid-template-columns:1fr;gap:12px;} @media(min-width:640px){.vh-rules-grid{grid-template-columns:1fr 1fr;}}',
      '.vh-field-lbl{display:block;font-size:10.5px;font-weight:800;text-transform:uppercase;letter-spacing:0.05em;color:#64748B;margin-bottom:5px;} html.dark .vh-field-lbl{color:#94A3B8;}',
      '.vh-lvl-badge{display:inline-flex;align-items:center;gap:5px;padding:3px 9px;border-radius:999px;font-size:10.5px;font-weight:800;white-space:nowrap;}'
    ].join('\n');
    (document.head || document.documentElement).appendChild(st);
  }

  function getTierMeta(level) {
    var num = Number(level || 50);
    for (var i = 0; i < HIERARCHY_TIERS.length; i++) {
      if (HIERARCHY_TIERS[i].level === num) return HIERARCHY_TIERS[i];
    }
    var best = HIERARCHY_TIERS[4];
    for (var j = 0; j < HIERARCHY_TIERS.length; j++) {
      if (num >= HIERARCHY_TIERS[j].level) best = HIERARCHY_TIERS[j];
    }
    return best;
  }

  function getSupabaseHeaders(extra) {
    var cfg = window.VOITH_CONFIG || {};
    var key = cfg.SUPABASE_KEY || '';
    var h = Object.assign({ 'Content-Type': 'application/json', 'apikey': key }, extra || {});
    if (key.indexOf('eyJ') === 0) h['Authorization'] = 'Bearer ' + key;
    return h;
  }

  function getSupabaseUrl() {
    var cfg = window.VOITH_CONFIG || {};
    return String(cfg.SUPABASE_URL || 'https://sowiybqammlsiyyqtvyt.supabase.co').replace(/\/+$/, '');
  }

  function getSessionToken() {
    return (window.VoithDB && VoithDB.state && VoithDB.state.session && VoithDB.state.session.token) || '';
  }

  function getAccessPolicy() {
    try {
      var raw = JSON.parse(localStorage.getItem(REQ_POLICY_KEY) || 'null');
      if (raw && raw.mode) {
        if (typeof raw.deleteMinLevel !== 'number') raw.deleteMinLevel = 70;
        return raw;
      }
    } catch (e) {}
    return { mode: 'EDITOR_ADMIN', allowedLogins: [], deleteMinLevel: 70 };
  }

  function setLocalAccessPolicy(policy) {
    try { localStorage.setItem(REQ_POLICY_KEY, JSON.stringify(policy)); } catch (e) {}
    syncPolicyControls();
    syncRequestsNavVisibility();
    renderRequests();
  }

  function getUserHierarchies() {
    try {
      var raw = JSON.parse(localStorage.getItem(USER_HIER_KEY) || 'null');
      if (raw && typeof raw === 'object') return raw;
    } catch (e) {}
    return {};
  }

  function syncSidebarUserRole() {
    if (!window.VoithDB || !VoithDB.isEditor() || !VoithDB.state.session) return;
    var rl = document.getElementById('sbUserRole');
    if (!rl) return;
    if (VoithDB.isAdmin()) {
      rl.textContent = 'Administrador';
      rl.title = 'Nível 100 • ADMIN';
      return;
    }
    var uname = String(VoithDB.state.session.username || '').trim().toLowerCase();
    var tier = getTierMeta(getUserHierarchyLevel(uname));
    rl.textContent = tier.label;
    rl.title = 'Nível ' + tier.level + ' • ' + tier.code;
    rl.classList.add('truncate');
  }

  function setLocalUserHierarchies(mapObj) {
    try { localStorage.setItem(USER_HIER_KEY, JSON.stringify(mapObj || {})); } catch (e) {}
    syncRequestsNavVisibility();
    syncSidebarUserRole();
    renderRequests();
  }

  function updatePolicySyncTag(text, ok) {
    _policySyncLabel = text;
    var el = document.getElementById('reqPolicySyncTag');
    if (!el) return;
    el.textContent = text;
    el.className = 'font-mono text-[10px] font-bold px-2.5 py-0.5 rounded-full ' + (ok
      ? 'bg-emerald-100 dark:bg-emerald-500/20 text-emerald-700 dark:text-emerald-300'
      : 'bg-amber-100 dark:bg-amber-500/20 text-amber-800 dark:text-amber-300');
  }

  async function loadSettingsFromCloud() {
    if (_settingsCloudMissing) return;
    try {
      var url = getSupabaseUrl() + '/rest/v1/' + SETTINGS_TABLE + '?key=in.(' + POLICY_ROW_KEY + ',' + USER_HIER_ROW_KEY + ')&select=key,value,updated_at';
      var r = await fetch(url, { headers: getSupabaseHeaders(), cache: 'no-store' });
      if (r.status === 404) {
        _settingsCloudMissing = true;
        updatePolicySyncTag('Local (tabela ausente)', false);
        return;
      }
      if (!r.ok) return;
      var rows = await r.json();
      if (!Array.isArray(rows)) return;
      var foundAny = false;
      rows.forEach(function (row) {
        if (!row || !row.value) return;
        if (row.key === POLICY_ROW_KEY && row.value.mode) {
          foundAny = true;
          var cloudPol = {
            mode: String(row.value.mode),
            allowedLogins: Array.isArray(row.value.allowedLogins)
              ? row.value.allowedLogins.map(function (x) { return String(x).trim().toLowerCase(); }).filter(Boolean)
              : [],
            deleteMinLevel: typeof row.value.deleteMinLevel === 'number' ? row.value.deleteMinLevel : 70
          };
          if (JSON.stringify(getAccessPolicy()) !== JSON.stringify(cloudPol)) setLocalAccessPolicy(cloudPol);
        } else if (row.key === USER_HIER_ROW_KEY && typeof row.value === 'object') {
          foundAny = true;
          if (JSON.stringify(getUserHierarchies()) !== JSON.stringify(row.value)) setLocalUserHierarchies(row.value);
        }
      });
      if (foundAny) updatePolicySyncTag('Sincronizado na nuvem', true);
    } catch (e) {}
  }

  // Gravação autenticada via RPC voith_save_panel_setting (com fallback temporário se SQL ainda não foi aplicado)
  async function upsertSettingCloud(rowKey, valueObj) {
    _settingsCloudMissing = false;
    var tok = getSessionToken();
    if (!tok) throw new Error('Faça login como Administrador.');

    var rpcResp = await fetch(getSupabaseUrl() + '/rest/v1/rpc/voith_save_panel_setting', {
      method: 'POST',
      headers: getSupabaseHeaders(),
      body: JSON.stringify({ p_token: tok, p_key: rowKey, p_value: valueObj })
    });

    if (rpcResp.ok) {
      var resJson = await rpcResp.json();
      if (resJson && resJson.ok) return resJson;
      throw new Error((resJson && resJson.error) || 'Permissão negada no servidor.');
    }

    if (rpcResp.status === 404) {
      var uname = (window.VoithDB && VoithDB.state && VoithDB.state.session && VoithDB.state.session.username) || 'admin';
      var r = await fetch(getSupabaseUrl() + '/rest/v1/' + SETTINGS_TABLE + '?on_conflict=key', {
        method: 'POST',
        headers: getSupabaseHeaders({ 'Prefer': 'resolution=merge-duplicates,return=representation' }),
        body: JSON.stringify({ key: rowKey, value: valueObj, updated_by: uname, updated_at: new Date().toISOString() })
      });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return await r.json();
    }

    throw new Error('HTTP ' + rpcResp.status);
  }

  // Atualização/Exclusão autenticada de solicitações via RPC voith_manage_request
  async function manageRequestCloud(action, id, fields) {
    var tok = getSessionToken();
    if (!tok) throw new Error('Faça login para gerenciar solicitações.');

    var body = {
      p_token: tok,
      p_action: action,
      p_id: Number(id),
      p_status: fields && fields.status ? fields.status : null,
      p_instrument_code: fields && fields.instrument_code ? fields.instrument_code : null,
      p_quality_notes: fields && fields.quality_notes ? fields.quality_notes : null
    };

    var rpcResp = await fetch(getSupabaseUrl() + '/rest/v1/rpc/voith_manage_request', {
      method: 'POST',
      headers: getSupabaseHeaders(),
      body: JSON.stringify(body)
    });

    if (rpcResp.ok) {
      var data = await rpcResp.json();
      if (data && data.ok) return data;
      throw new Error((data && data.error) || 'Ação bloqueada pelo servidor.');
    }

    if (rpcResp.status === 404) {
      if (action === 'delete') {
        var delR = await fetch(getSupabaseUrl() + '/rest/v1/voith_instrument_requests?id=eq.' + encodeURIComponent(id), {
          method: 'DELETE',
          headers: getSupabaseHeaders({ 'Prefer': 'return=representation' })
        });
        if (!delR.ok) throw new Error('HTTP ' + delR.status);
        return { ok: true };
      }
      var patchR = await fetch(getSupabaseUrl() + '/rest/v1/voith_instrument_requests?id=eq.' + encodeURIComponent(id), {
        method: 'PATCH',
        headers: getSupabaseHeaders(),
        body: JSON.stringify(Object.assign({}, fields || {}, { updated_at: new Date().toISOString() }))
      });
      if (!patchR.ok) throw new Error('HTTP ' + patchR.status);
      return { ok: true };
    }

    throw new Error('HTTP ' + rpcResp.status);
  }

  async function saveAccessPolicyToCloud(policy) {
    setLocalAccessPolicy(policy);
    try {
      await upsertSettingCloud(POLICY_ROW_KEY, policy);
      updatePolicySyncTag('Sincronizado na nuvem', true);
      if (typeof showToast === 'function') showToast('Regras de hierarquia salvas na nuvem!', 'ok');
    } catch (err) {
      updatePolicySyncTag('Salvo apenas localmente', false);
      if (typeof showToast === 'function') showToast('Erro na nuvem: ' + err.message, 'warn');
    }
  }

  function getUserHierarchyLevel(username) {
    var s = window.VoithDB && VoithDB.state && VoithDB.state.session;
    var uname = String(username || (s && s.username) || '').trim().toLowerCase();
    if (!uname) return 0;
    if (s && String(s.username || '').trim().toLowerCase() === uname && s.isAdmin) return 100;
    var map = getUserHierarchies();
    var entry = map[uname];
    if (entry && typeof entry.level === 'number') return entry.level;
    return 50;
  }

  function getMinLevelForMode(mode) {
    var m = String(mode || 'EDITOR_ADMIN');
    if (m === 'ADMIN_ONLY') return 100;
    if (m === 'LEVEL_85') return 85;
    if (m === 'HIGH_HIERARCHY' || m === 'LEVEL_70') return 70;
    if (m === 'LEVEL_60') return 60;
    if (m === 'EDITOR_ADMIN' || m === 'LEVEL_50') return 50;
    if (m === 'LEVEL_40') return 40;
    if (m === 'LEVEL_30') return 30;
    if (m === 'LEVEL_20') return 20;
    if (m === 'LEVEL_10') return 10;
    return 100;
  }

  function canAccessRequestsPanel() {
    if (!window.VoithDB || !VoithDB.isEditor()) return false;
    if (VoithDB.isAdmin()) return true;
    var policy = getAccessPolicy();
    var uname = String((VoithDB.state.session && VoithDB.state.session.username) || '').trim().toLowerCase();
    var lvl = getUserHierarchyLevel(uname);
    var inCustom = (policy.allowedLogins || []).indexOf(uname) !== -1;
    if (policy.mode === 'CUSTOM_LOGINS') return lvl >= 100 || inCustom;
    return lvl >= getMinLevelForMode(policy.mode) || inCustom;
  }

  function canDeleteRequests() {
    if (!canAccessRequestsPanel()) return false;
    if (VoithDB.isAdmin()) return true;
    var policy = getAccessPolicy();
    var reqMin = typeof policy.deleteMinLevel === 'number' ? policy.deleteMinLevel : 70;
    if (reqMin <= 0) return true;
    return getUserHierarchyLevel() >= reqMin;
  }

  function normalizePrioKey(p) {
    var s = String(p || 'Normal').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
    if (s.indexOf('crit') !== -1) return 'critica';
    if (s.indexOf('alt') !== -1) return 'alta';
    if (s.indexOf('baix') !== -1) return 'baixa';
    return 'normal';
  }

  function getPrioLabel(p) {
    var k = normalizePrioKey(p);
    if (k === 'critica') return 'Crítica';
    if (k === 'alta') return 'Alta';
    if (k === 'baixa') return 'Baixa';
    return 'Normal';
  }

  function buildTierLadderHtml() {
    return HIERARCHY_TIERS.map(function (t) {
      return '<span class="vh-tier-chip" style="background:' + t.bg + ';color:' + t.fg + ';border-color:' + t.bd + '">' +
        '<span class="vh-tier-num">N' + t.level + '</span><span>' + escHtml(t.label) + '</span></span>';
    }).join('');
  }

  /* ==================== MOTOR DE APROVAÇÃO + CAUTELA AUTOMÁTICA ==================== */
  function findExactInstrumentForRequest(req) {
    var list = (window.VoithDB && VoithDB.state && VoithDB.state.instruments) || [];
    var code = String(req.instrument_code || '').trim().toUpperCase();
    if (!code && req.instrument_name) {
      var m = String(req.instrument_name).match(/^([A-Z]{1,4}\d{3,8})/i);
      if (m) code = m[1].toUpperCase();
    }
    if (!code) return null;
    return list.find(function (i) { return String(i.code || '').trim().toUpperCase() === code; }) || null;
  }

  function isInstrumentIrregular(it) {
    if (!it) return false;
    var eff = typeof getEffectiveStatus === 'function' ? getEffectiveStatus(it) : String(it.status || '');
    return eff === 'VENCIDA' || eff === 'EM REPARO' || eff === 'AGUARDANDO CALIBRAÇÃO';
  }

  function findSuggestedInstruments(req, searchText) {
    var list = (window.VoithDB && VoithDB.state && VoithDB.state.instruments) || [];
    var q = typeof normStr === 'function' ? normStr(searchText || '') : String(searchText || '').toLowerCase();
    var reqNameNorm = typeof normStr === 'function' ? normStr(req.instrument_name || '') : '';
    var reqRangeNorm = typeof normStr === 'function' ? normStr(req.measurement_range || '') : '';
    var stopW = { de: 1, da: 1, do: 1, para: 1, com: 1, mm: 1, cm: 1, pol: 1, nm: 1 };
    var reqTokens = reqNameNorm.split(/[^a-z0-9]+/).filter(function (w) { return w.length >= 3 && !stopW[w]; });
    var rangeNums = (reqRangeNorm.match(/\d+(?:[.,]\d+)?/g) || []).map(function (n) { return parseFloat(n.replace(',', '.')); }).filter(function (n) { return !isNaN(n); });
    var targetMax = rangeNums.length ? Math.max.apply(null, rangeNums) : null;

    var scored = [];
    list.forEach(function (it) {
      var hay = typeof normStr === 'function' ? normStr([it.code, it.desc, it.min, it.max, it.local, it.setor].join(' ')) : '';
      if (q) {
        var qWords = q.split(/\s+/).filter(Boolean);
        for (var i = 0; i < qWords.length; i++) {
          if (hay.indexOf(qWords[i]) === -1) return;
        }
      }
      var sc = 0;
      if (req.instrument_code && String(it.code || '').toUpperCase() === String(req.instrument_code).toUpperCase()) sc += 500;
      var descNorm = typeof normStr === 'function' ? normStr(it.desc || '') : '';
      var matchedTokens = 0;
      reqTokens.forEach(function (tk) {
        var stem = tk.length > 4 && tk.charAt(tk.length - 1) === 's' ? tk.slice(0, -1) : tk;
        if (descNorm.indexOf(stem) !== -1 || hay.indexOf(stem) !== -1) matchedTokens++;
      });
      if (!q && reqTokens.length && matchedTokens === 0 && sc === 0) return;
      sc += matchedTokens * 45;

      if (targetMax !== null) {
        var maxVal = parseFloat(String(it.max || '').replace(',', '.').replace(/[^0-9.-]/g, ''));
        var minVal = parseFloat(String(it.min || '0').replace(',', '.').replace(/[^0-9.-]/g, ''));
        if (!isNaN(maxVal) && !isNaN(minVal) && minVal <= targetMax && maxVal >= targetMax) {
          sc += maxVal === targetMax ? 60 : 35;
        }
      }

      var isFree = !String(it.custodyHolder || '').trim();
      var eff = typeof getEffectiveStatus === 'function' ? getEffectiveStatus(it) : '';
      if (isFree) sc += 40;
      if (eff === 'EM DIA') sc += 30;
      else if (eff === 'PRÓXIMA DO VENCIMENTO') sc += 15;
      if (q) sc += 10;

      if (sc > 0) scored.push({ it: it, sc: sc });
    });

    scored.sort(function (a, b) { return b.sc - a.sc; });
    return scored.slice(0, 12).map(function (x) { return x.it; });
  }

  async function executeApproveAndOpenCustody(req, it, formOpts) {
    if (_approvingBusy) return false;
    if (window.VoithUpgrade && typeof window.VoithUpgrade.hasPerm === 'function' && !window.VoithUpgrade.hasPerm('approve')) {
      if (typeof showToast === 'function') showToast('Seu cargo não tem permissão para aprovar solicitações.', 'warn');
      return false;
    }
    if (!window.VoithDB || !VoithDB.isEditor()) {
      if (typeof openLoginModal === 'function') openLoginModal();
      return false;
    }
    if (!req || !it) return false;

    _approvingBusy = true;
    try {
      var nowObj = new Date();
      var nowHm = nowObj.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
      var holder = String((formOpts && formOpts.holder) || req.requester_name || '').trim();
      var badge = String((formOpts && formOpts.badge != null ? formOpts.badge : req.requester_badge) || '').trim();
      var sector = String((formOpts && formOpts.sector) || req.area_sector || it.setor || '').trim();
      var returnTo = String((formOpts && formOpts.returnTo) || it.local || 'Qualidade / Metrologia').trim();
      var dateOnly = toBRDateStr((formOpts && formOpts.dateBr) || todayBR()) || todayBR();
      var timeHm = String((formOpts && formOpts.timeHm) || nowHm).trim() || nowHm;
      var rawReason = String((formOpts && formOpts.reason) || req.reason || 'Solicitação via QR Code').trim();
      var overrideWarn = String((formOpts && formOpts.overrideWarn) || '').trim();

      var prefix = '[' + req.protocol + (badge ? ' • Matr. ' + badge : '') + '] ';
      var reasonFull = rawReason.indexOf(req.protocol) === -1 ? (prefix + rawReason) : rawReason;

      VoithDB.pushUndo('Aprovar Solicitação ' + req.protocol);

      var snap = VoithDB.makeItemSnapshot(it);
      it._baseRev = it.rev || 1;
      it._baseSnapshot = snap;
      it.custodyHolder = holder;
      it.custodyReturnTo = returnTo;
      it.custodyDate = dateOnly + ' ' + timeHm;
      it.custodyTime = timeHm;
      it.custodyReason = reasonFull;

      var eff = typeof getEffectiveStatus === 'function' ? getEffectiveStatus(it) : String(it.status || '');
      var auditEv = {
        module: 'Cautela', action: 'Aprovação QR', target: it.code, field: 'Posse',
        before: snap.custodyHolder || 'Livre',
        after: holder + (badge ? ' (Matr. ' + badge + ')' : ''),
        details: 'Solicitação ' + req.protocol + ' aprovada • ' + dateOnly + ' ' + timeHm + (overrideWarn ? ' | ' + overrideWarn : '')
      };

      var receipt = {
        id: Date.now(), eventType: 'RETIRADA',
        instrumentId: it.id, instrumentCode: it.code, instrumentDesc: it.desc,
        instrumentStatus: eff, holderName: holder, holderBadge: badge,
        holderSector: sector, returnTo: returnTo, reason: reasonFull,
        overrideWarning: overrideWarn, signatureData: '',
        clientPlatform: window.VOITH_PLATFORM || 'WEB'
      };

      var opName = (VoithDB.state.session && (VoithDB.state.session.displayName || VoithDB.state.session.username)) || '';
      var results = await Promise.all([
        VoithCloud.saveDelta({ instUpsert: [it] }, [auditEv]),
        VoithCloud.callRpc({ action: 'save_custody_receipt', receipt: receipt }, true)
      ]);

      var rRes = results[1];
      receipt.receiptCode = (rRes && rRes.receiptCode) || ('CT-' + String(receipt.id).slice(-5));
      receipt.integrityHash = (rRes && rRes.integrityHash) || 'OFFLINE-QUEUED';
      receipt.createdAt = nowObj.toISOString();
      receipt.operatorName = opName;
      if (Array.isArray(VoithDB.state.receipts)) VoithDB.state.receipts.unshift(receipt);

      var noteSummary = 'Cautela ' + receipt.receiptCode + ' aberta em ' + dateOnly + ' às ' + timeHm + ' (' + it.code + ' • ' + holder + (badge ? ' • Matr. ' + badge : '') + ')';
      await manageRequestCloud('update', req.id, { status: 'ENTREGUE', instrument_code: it.code, quality_notes: noteSummary });

      closeApproveModal();
      if (typeof renderAllViews === 'function') renderAllViews();
      if (typeof updateSidebarCounts === 'function') updateSidebarCounts();
      await loadRequests(false);
      if (typeof showToast === 'function') showToast('Aprovado! Cautela aberta para ' + holder + ' (' + it.code + ').', 'ok');
      return true;
    } catch (err) {
      if (typeof showToast === 'function') showToast('Erro ao aprovar: ' + err.message, 'err');
      return false;
    } finally {
      _approvingBusy = false;
    }
  }

  function handleApproveClick(reqId) {
    if (!canAccessRequestsPanel()) return;
    var req = _reqItems.find(function (x) { return Number(x.id) === Number(reqId); });
    if (!req) return;
    var exactInst = findExactInstrumentForRequest(req);
    var isFree = exactInst && !String(exactInst.custodyHolder || '').trim();
    var isIrreg = exactInst && isInstrumentIrregular(exactInst);
    if (exactInst && isFree && !isIrreg) {
      executeApproveAndOpenCustody(req, exactInst, null);
      return;
    }
    openApproveModal(req, exactInst);
  }

  function openApproveModal(req, preMatchedInst) {
    var m = document.getElementById('vrApproveModal');
    if (!m) return;
    _approveCtx.req = req;
    _approveCtx.selectedInstId = preMatchedInst ? preMatchedInst.id : null;
    var nowHm = new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });

    document.getElementById('vrApProto').textContent = req.protocol || 'SOL';
    document.getElementById('vrApReqSummary').innerHTML =
      '<strong>' + escHtml(req.instrument_name) + '</strong>' + (req.instrument_code ? ' • Código indicado: <span class="font-mono">' + escHtml(req.instrument_code) + '</span>' : '') + ' • Medidas: <span class="font-mono">' + escHtml(req.measurement_range || '-') + '</span> • Área: <strong>' + escHtml(req.area_sector || '-') + '</strong>';

    var warnEl = document.getElementById('vrApAlertBox');
    if (!preMatchedInst) {
      warnEl.textContent = 'Selecione abaixo qual unidade física você está entregando para abrir a cautela automaticamente.';
      warnEl.className = 'p-3 rounded-xl bg-sky-50 dark:bg-sky-500/15 border border-sky-200 dark:border-sky-400/30 text-sky-800 dark:text-sky-200 text-xs font-semibold';
    } else if (String(preMatchedInst.custodyHolder || '').trim()) {
      warnEl.textContent = 'Atenção: ' + preMatchedInst.code + ' consta em posse de "' + preMatchedInst.custodyHolder + '". Escolha outro instrumento livre abaixo ou confirme a transferência.';
      warnEl.className = 'p-3 rounded-xl bg-amber-50 dark:bg-amber-500/15 border border-amber-200 dark:border-amber-400/30 text-amber-800 dark:text-amber-200 text-xs font-semibold';
    } else {
      var effW = typeof getEffectiveStatus === 'function' ? getEffectiveStatus(preMatchedInst) : '';
      warnEl.textContent = 'Trava Metrológica: ' + preMatchedInst.code + ' está com status "' + effW + '". Escolha outro instrumento em dia ou justifique.';
      warnEl.className = 'p-3 rounded-xl bg-rose-50 dark:bg-rose-500/15 border border-rose-200 dark:border-rose-400/30 text-rose-700 dark:text-rose-200 text-xs font-semibold';
    }

    document.getElementById('vrApSearchInp').value = '';
    document.getElementById('vrApHolderInp').value = req.requester_name || '';
    document.getElementById('vrApBadgeInp').value = req.requester_badge || '';
    document.getElementById('vrApSectorInp').value = req.area_sector || '';
    document.getElementById('vrApDateInp').value = todayBR();
    document.getElementById('vrApTimeInp').value = nowHm;
    document.getElementById('vrApReturnInp').value = (preMatchedInst && preMatchedInst.local) ? preMatchedInst.local : 'Qualidade / Metrologia';
    document.getElementById('vrApReasonInp').value = req.reason || '';

    renderApprovePickerList();
    syncApproveSelectionState();
    m.classList.remove('hidden');
  }

  function closeApproveModal() {
    var m = document.getElementById('vrApproveModal');
    if (m) m.classList.add('hidden');
    _approveCtx.req = null;
    _approveCtx.selectedInstId = null;
  }

  function renderApprovePickerList() {
    var cont = document.getElementById('vrApPickList');
    if (!cont || !_approveCtx.req) return;
    var q = (document.getElementById('vrApSearchInp') || {}).value || '';
    var items = findSuggestedInstruments(_approveCtx.req, q);
    if (!items.length) {
      cont.innerHTML = '<div class="p-4 text-center text-xs text-slate-400">Nenhum instrumento encontrado. Digite o código ou nome acima.</div>';
      return;
    }
    cont.innerHTML = items.map(function (it) {
      var sel = Number(_approveCtx.selectedInstId) === Number(it.id);
      var eff = typeof getEffectiveStatus === 'function' ? getEffectiveStatus(it) : '';
      var hasCust = Boolean(String(it.custodyHolder || '').trim());
      var rangeTxt = [it.min, it.max].filter(Boolean).join(' ~ ');
      return '<button type="button" onclick="window.VoithRequests.pickApproveInst(' + it.id + ')" class="vr-pick-item' + (sel ? ' is-selected' : '') + '">' +
        '<div class="flex items-center justify-between gap-2"><div class="min-w-0 flex items-center gap-2"><span class="font-mono font-extrabold text-xs text-[#004C97] dark:text-[#00A8E8]">' + escHtml(it.code) + '</span><span class="font-bold text-xs truncate">' + escHtml(it.desc) + '</span></div><div class="shrink-0">' + (typeof getStatusBadgeHtml === 'function' ? getStatusBadgeHtml(eff) : escHtml(eff)) + '</div></div>' +
        '<div class="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] text-slate-500 dark:text-slate-400 mt-1">' +
          (rangeTxt ? '<span class="font-mono">Faixa: ' + escHtml(rangeTxt) + '</span>' : '') +
          '<span>Local: <strong>' + escHtml(it.local || 'Sem local') + '</strong></span>' +
          (hasCust ? '<span class="text-amber-700 dark:text-amber-300 font-bold">Em posse: ' + escHtml(it.custodyHolder) + '</span>' : '<span class="text-emerald-600 dark:text-emerald-400 font-bold">Livre</span>') +
        '</div></button>';
    }).join('');
  }

  function pickApproveInst(instId) {
    _approveCtx.selectedInstId = Number(instId);
    var it = (VoithDB.state.instruments || []).find(function (x) { return Number(x.id) === Number(instId); });
    if (it) {
      var retInp = document.getElementById('vrApReturnInp');
      if (retInp) retInp.value = it.local || 'Qualidade / Metrologia';
    }
    renderApprovePickerList();
    syncApproveSelectionState();
  }

  function syncApproveSelectionState() {
    var it = (VoithDB.state.instruments || []).find(function (x) { return Number(x.id) === Number(_approveCtx.selectedInstId); });
    var btn = document.getElementById('vrApConfirmBtn');
    var lockBox = document.getElementById('vrApLockBox');
    var selLbl = document.getElementById('vrApSelectedLbl');
    if (!it) {
      if (btn) { btn.disabled = true; btn.textContent = 'Selecione um Instrumento'; }
      if (lockBox) lockBox.classList.add('hidden');
      if (selLbl) selLbl.textContent = 'Nenhum instrumento selecionado';
      return;
    }
    if (selLbl) selLbl.textContent = 'Selecionado: ' + it.code + ' — ' + it.desc;
    if (btn) { btn.disabled = false; btn.textContent = 'Aprovar & Abrir Cautela (' + it.code + ')'; }
    var irreg = isInstrumentIrregular(it);
    if (lockBox) {
      lockBox.classList.toggle('hidden', !irreg);
      if (irreg) {
        var eff = typeof getEffectiveStatus === 'function' ? getEffectiveStatus(it) : '';
        document.getElementById('vrApLockTitle').textContent = 'TRAVA METROLÓGICA (' + eff + ')';
        document.getElementById('vrApLockChk').checked = false;
        document.getElementById('vrApLockJust').value = '';
      }
    }
  }

  function submitApproveModal() {
    if (!_approveCtx.req) return;
    var it = (VoithDB.state.instruments || []).find(function (x) { return Number(x.id) === Number(_approveCtx.selectedInstId); });
    if (!it) { showToast('Selecione o instrumento que será entregue.', 'warn'); return; }
    var holder = (document.getElementById('vrApHolderInp').value || '').trim();
    if (!holder) { showToast('Informe quem está retirando o instrumento.', 'err'); return; }

    var overrideWarn = '';
    var lockBox = document.getElementById('vrApLockBox');
    if (lockBox && !lockBox.classList.contains('hidden')) {
      var ack = document.getElementById('vrApLockChk').checked;
      var just = (document.getElementById('vrApLockJust').value || '').trim();
      if (!ack || !just) { showToast('Trava Metrológica: marque ciência e informe a justificativa.', 'err'); return; }
      overrideWarn = document.getElementById('vrApLockTitle').textContent + ': ' + just;
    }

    executeApproveAndOpenCustody(_approveCtx.req, it, {
      holder: holder,
      badge: (document.getElementById('vrApBadgeInp').value || '').trim(),
      sector: (document.getElementById('vrApSectorInp').value || '').trim(),
      dateBr: (document.getElementById('vrApDateInp').value || '').trim(),
      timeHm: (document.getElementById('vrApTimeInp').value || '').trim(),
      returnTo: (document.getElementById('vrApReturnInp').value || '').trim(),
      reason: (document.getElementById('vrApReasonInp').value || '').trim(),
      overrideWarn: overrideWarn
    });
  }

  /* ==================== FORMULÁRIO NOVA SOLICITAÇÃO ==================== */
  function setNewReqUrgency(level) {
    _newReqUrgency = level || 'Normal';
    var keyMap = { 'Baixa': 'is-baixa', 'Normal': 'is-normal', 'Alta': 'is-alta', 'Crítica': 'is-critica' };
    document.querySelectorAll('#vrNewRequestModal [data-vrurg]').forEach(function (b) {
      b.className = 'vr-urg-btn';
      if (b.getAttribute('data-vrurg') === _newReqUrgency && keyMap[_newReqUrgency]) b.classList.add(keyMap[_newReqUrgency]);
    });
  }

  function populateNewReqDatalist() {
    var dl = document.getElementById('vrDlQualityInsts');
    if (!dl) return;
    var list = (window.VoithDB && VoithDB.state && VoithDB.state.instruments) || [];
    var qualItems = list.filter(function (i) {
      var hay = (String(i.setor || '') + ' ' + String(i.local || '') + ' ' + String(i.custodyHolder || '')).toLowerCase();
      return hay.indexOf('qualidade') !== -1 || hay.indexOf('metrolog') !== -1 || hay.indexOf('lab') !== -1;
    });
    var source = qualItems.length ? qualItems : list;
    dl.innerHTML = source.map(function (i) {
      var faixa = [i.min, i.max].filter(Boolean).join(' ~ ');
      return '<option value="' + escHtml(i.code + ' — ' + i.desc + (faixa ? ' (' + faixa + ')' : '')) + '">';
    }).join('');
  }

  function openNewRequestModal() {
    var m = document.getElementById('vrNewRequestModal');
    var form = document.getElementById('vrNewReqForm');
    var err = document.getElementById('vrNrErr');
    if (!m) return;
    if (form) form.reset();
    if (err) { err.textContent = ''; err.classList.add('hidden'); }
    _newReqSelectedId = null;
    if (_newReqSuggestTimer) { clearTimeout(_newReqSuggestTimer); _newReqSuggestTimer = null; }
    setNewReqUrgency('Normal');
    populateNewReqDatalist();
    m.classList.remove('hidden');
    renderNewReqSuggestions();
    var nameInp = document.getElementById('vrNrName');
    if (nameInp) setTimeout(function () { nameInp.focus(); }, 50);
  }

  function closeNewRequestModal() {
    if (_newReqSuggestTimer) { clearTimeout(_newReqSuggestTimer); _newReqSuggestTimer = null; }
    var m = document.getElementById('vrNewRequestModal');
    if (m) m.classList.add('hidden');
  }

  function fillNewReqMe() {
    var dn = (window.VoithDB && VoithDB.state && VoithDB.state.session && (VoithDB.state.session.displayName || VoithDB.state.session.username)) || '';
    var el = document.getElementById('vrNrName');
    if (el && dn) el.value = dn;
  }

  function onNewReqInstInput(val) {
    var rangeInp = document.getElementById('vrNrRange');
    if (rangeInp && !String(rangeInp.value || '').trim()) {
      var m = String(val || '').match(/\(([^()]+)\)\s*$/);
      if (m && m[1]) rangeInp.value = m[1].trim();
    }
    scheduleNewReqSuggestions();
  }

  function onNewReqFilterInput() {
    scheduleNewReqSuggestions();
  }

  function getNewReqInstruments() {
    return (window.VoithDB && VoithDB.state && VoithDB.state.instruments) || [];
  }

  function findNewReqInstrument(id) {
    if (id == null) return null;
    return getNewReqInstruments().find(function (it) { return it && String(it.id) === String(id); }) || null;
  }

  function scheduleNewReqSuggestions() {
    if (_newReqSuggestTimer) { clearTimeout(_newReqSuggestTimer); _newReqSuggestTimer = null; }
    _newReqSuggestTimer = setTimeout(function () {
      _newReqSuggestTimer = null;
      renderNewReqSuggestions();
    }, 160);
  }

  function renderSelectedNewReq(inst) {
    var box = document.getElementById('vrNrSelectedBox');
    if (!box) return;
    if (!inst) {
      box.classList.add('hidden');
      box.innerHTML = '';
      return;
    }
    var local = String(inst.local || '').trim();
    var rangeTxt = [inst.min, inst.max].filter(function (v) { return v != null && String(v).trim() !== ''; }).join(' ~ ');
    box.classList.remove('hidden');
    box.innerHTML =
      '<div class="vr-sel-chip">' +
        '<div class="min-w-0">' +
          '<div class="text-[10px] font-extrabold uppercase tracking-wider text-[#004C97] dark:text-[#00A8E8]">Instrumento selecionado</div>' +
          '<div class="text-xs font-bold truncate"><span class="font-mono">' + escHtml(inst.code || '') + '</span> — ' + escHtml(inst.desc || '') + '</div>' +
          '<div class="text-[11px] text-slate-500 dark:text-slate-400">' + (rangeTxt ? 'Faixa ' + escHtml(rangeTxt) + ' • ' : '') + (local ? 'Local: ' + escHtml(local) : 'Sem local') + '</div>' +
        '</div>' +
        '<button type="button" onclick="window.VoithRequests.clearNewReqInst()" class="shrink-0 px-2.5 py-1.5 rounded-lg bg-white dark:bg-[#091527] border border-[#DCE4EE] dark:border-[#23426B] text-[11px] font-bold cursor-pointer">Remover</button>' +
      '</div>';
  }

  function pickNewReqInst(id) {
    var it = findNewReqInstrument(id);
    if (!it) return;
    _newReqSelectedId = String(it.id);
    renderNewReqSuggestions();
  }

  function clearNewReqInst() {
    _newReqSelectedId = null;
    renderNewReqSuggestions();
  }

  function setNewReqSuggestHint(text, isEmpty) {
    var hintEl = document.getElementById('vrNrSuggestHint');
    var countEl = document.getElementById('vrNrSuggestCount');
    if (hintEl) {
      hintEl.textContent = text || '';
      hintEl.classList.remove('hidden');
      hintEl.classList.toggle('is-empty', Boolean(isEmpty));
    }
    if (countEl) countEl.classList.toggle('is-empty', Boolean(isEmpty));
  }

  function renderNewReqSuggestions() {
    var listEl = document.getElementById('vrNrSuggestList');
    if (!listEl) return;
    var countEl = document.getElementById('vrNrSuggestCount');
    var instInp = document.getElementById('vrNrInst');
    var rangeInp = document.getElementById('vrNrRange');
    var areaInp = document.getElementById('vrNrArea');
    var input = {
      instrument: instInp ? instInp.value : '',
      range: rangeInp ? rangeInp.value : '',
      area: areaInp ? areaInp.value : ''
    };
    var picker = window.VoithRequestPicker;
    if (!picker || typeof picker.suggest !== 'function') {
      setNewReqSuggestHint('Nenhum instrumento disponível para consulta automática no momento. Você ainda pode digitar o instrumento e enviar a solicitação.', true);
      if (countEl) countEl.textContent = '0 disponíveis';
      listEl.innerHTML = '';
      renderSelectedNewReq(null);
      return;
    }
    var spec = typeof picker.buildSpec === 'function' ? picker.buildSpec(input) : null;
    if (spec && !spec.ready) {
      _newReqSelectedId = null;
      setNewReqSuggestHint('Preencha o instrumento, as medidas ou o setor para ver instrumentos em dia, livres e localizados.', false);
      if (countEl) countEl.textContent = '';
      listEl.innerHTML = '';
      renderSelectedNewReq(null);
      return;
    }
    var instruments = getNewReqInstruments();
    if (!instruments.length) {
      _newReqSelectedId = null;
      setNewReqSuggestHint('Nenhum instrumento disponível na base de Metrologia no momento. Você ainda pode enviar a solicitação; a equipe indicará outra unidade.', true);
      if (countEl) countEl.textContent = '0 disponíveis';
      listEl.innerHTML = '';
      renderSelectedNewReq(null);
      return;
    }
    var refDate = (window.VoithDB && typeof VoithDB.getRefDate === 'function') ? VoithDB.getRefDate() : new Date();
    var result = picker.suggest(instruments, input, {
      refDate: refDate,
      getStatus: typeof getEffectiveStatus === 'function' ? getEffectiveStatus : null,
      limit: 12
    });
    var matches = (result && result.matches) || [];
    var selectedEntry = null;
    if (_newReqSelectedId != null) {
      selectedEntry = matches.find(function (m) { return m && m.instrument && String(m.instrument.id) === String(_newReqSelectedId); }) || null;
      if (!selectedEntry) _newReqSelectedId = null;
    }
    renderSelectedNewReq(selectedEntry ? selectedEntry.instrument : null);

    if (!matches.length) {
      setNewReqSuggestHint('Nenhum instrumento disponível: não há instrumento em dia e livre compatível com os filtros informados. Você ainda pode enviar a solicitação; a equipe de metrologia indicará outra unidade.', true);
      if (countEl) countEl.textContent = '0 disponíveis';
      listEl.innerHTML = '';
      return;
    }
    if (result.relaxedSector) {
      setNewReqSuggestHint('Nenhum instrumento disponível no setor informado. Exibindo ' + matches.length + ' opção(ões) em outros setores — confira antes de selecionar.', false);
    } else {
      setNewReqSuggestHint('Instrumentos em dia e livres compatíveis. Os localizados aparecem primeiro; selecione um para vincular o código à solicitação.', false);
    }
    if (countEl) countEl.textContent = matches.length + ' de ' + (result.total || matches.length);

    listEl.innerHTML = matches.map(function (entry) {
      var it = entry.instrument || {};
      var sel = _newReqSelectedId != null && String(it.id) === String(_newReqSelectedId);
      var eff = typeof getEffectiveStatus === 'function' ? getEffectiveStatus(it) : String(it.status || 'EM DIA');
      var local = String(it.local || '').trim();
      var rangeTxt = [it.min, it.max].filter(function (v) { return v != null && String(v).trim() !== ''; }).join(' ~ ');
      var badges = typeof getStatusBadgeHtml === 'function'
        ? getStatusBadgeHtml(eff)
        : '<span class="vr-pick-badge is-ok">' + escHtml(eff) + '</span>';
      badges += entry.located
        ? '<span class="vr-pick-badge is-loc">Localizado</span>'
        : '<span class="vr-pick-badge is-noloc">Sem local</span>';
      if (entry.outsideSector) badges += '<span class="vr-pick-badge is-out">Outro setor</span>';
      return '<button type="button" onclick="window.VoithRequests.pickNewReqInst(' + escHtml(JSON.stringify(String(it.id))) + ')" class="vr-pick-item' + (sel ? ' is-selected' : '') + '">' +
        '<div class="flex items-center justify-between gap-2">' +
          '<div class="min-w-0 flex items-center gap-2"><span class="vr-pick-code text-xs">' + escHtml(it.code || '') + '</span><span class="font-bold text-xs truncate">' + escHtml(it.desc || '') + '</span></div>' +
          '<div class="vr-pick-badges">' + badges + '</div>' +
        '</div>' +
        '<div class="vr-pick-meta">' +
          (rangeTxt ? '<span style="font-family:JetBrains Mono,ui-monospace,monospace">Faixa: ' + escHtml(rangeTxt) + '</span>' : '') +
          (it.setor ? '<span>Setor: <strong>' + escHtml(it.setor) + '</strong></span>' : '') +
          '<span>Local: <strong>' + escHtml(local || 'Sem local') + '</strong></span>' +
          (it.proxCal ? '<span>Validade: <strong style="font-family:JetBrains Mono,ui-monospace,monospace">' + escHtml(it.proxCal) + '</strong></span>' : '') +
        '</div>' +
      '</button>';
    }).join('');
  }

  async function submitNewRequestModal(ev) {
    if (ev) ev.preventDefault();
    var err = document.getElementById('vrNrErr');
    var btn = document.getElementById('vrNrSubmitBtn');
    if (err) err.classList.add('hidden');

    var name = (document.getElementById('vrNrName').value || '').trim();
    var badge = (document.getElementById('vrNrBadge').value || '').trim();
    var instRaw = (document.getElementById('vrNrInst').value || '').trim();
    var range = (document.getElementById('vrNrRange').value || '').trim();
    var area = (document.getElementById('vrNrArea').value || '').trim();
    var reason = (document.getElementById('vrNrReason').value || '').trim();

    if (!name || !badge || !instRaw || !range || !area || !reason) {
      if (err) { err.textContent = 'Preencha todos os campos obrigatórios (*).'; err.classList.remove('hidden'); }
      return;
    }

    var selectedInst = findNewReqInstrument(_newReqSelectedId);
    if (selectedInst && window.VoithRequestPicker && typeof window.VoithRequestPicker.isEligible === 'function') {
      var stillOk = false;
      try {
        var refDateSel = (window.VoithDB && typeof VoithDB.getRefDate === 'function') ? VoithDB.getRefDate() : new Date();
        stillOk = window.VoithRequestPicker.isEligible(selectedInst, {
          refDate: refDateSel,
          getStatus: typeof getEffectiveStatus === 'function' ? getEffectiveStatus : null
        });
      } catch (_) { stillOk = false; }
      if (!stillOk) {
        _newReqSelectedId = null;
        renderNewReqSuggestions();
        if (err) {
          err.textContent = 'O instrumento selecionado não está mais disponível (precisa estar em dia e sem cautela). Selecione outra opção ou envie sem vínculo.';
          err.classList.remove('hidden');
        }
        return;
      }
    }

    var d = new Date();
    var ymd = d.getFullYear() + String(d.getMonth() + 1).padStart(2, '0') + String(d.getDate()).padStart(2, '0');
    var proto = 'SOL-' + ymd + '-' + String(Math.floor(1000 + Math.random() * 9000));
    var codeMatch = instRaw.match(/^([A-Z]{1,4}\d{3,8})/i);
    var selectedCode = selectedInst ? String(selectedInst.code || '').trim().toUpperCase() : '';
    var codeToSend = selectedCode || (codeMatch ? codeMatch[1].toUpperCase() : '');

    if (btn) { btn.disabled = true; btn.textContent = 'Enviando...'; }
    try {
      var r = await fetch(getSupabaseUrl() + '/rest/v1/voith_instrument_requests', {
        method: 'POST',
        headers: getSupabaseHeaders({ 'Prefer': 'return=representation' }),
        body: JSON.stringify({
          protocol: proto, requester_name: name, requester_badge: badge,
          instrument_name: instRaw, instrument_code: codeToSend,
          measurement_range: range, area_sector: area, reason: reason,
          urgency: _newReqUrgency, status: 'PENDENTE'
        })
      });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      _newReqSelectedId = null;
      closeNewRequestModal();
      await loadRequests(false);
      showToast('Solicitação ' + proto + ' registrada na fila!' + (codeToSend ? ' Código: ' + codeToSend + '.' : ''), 'ok');
    } catch (e) {
      if (err) { err.textContent = 'Erro ao enviar (' + e.message + ').'; err.classList.remove('hidden'); }
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = 'Enviar solicitação de instrumento'; }
    }
  }

  /* ==================== ABA HIERARQUIA & RBAC EMBUTIDO (SEM MODAL SOBREPOSTO) ==================== */
  function ensureRbacAdminTab() {
    var otaPane = document.getElementById('admPaneOta');
    if (!otaPane) return;
    var pane = document.getElementById('admPaneRbac');
    if (!pane) {
      pane = document.createElement('div');
      pane.id = 'admPaneRbac';
      pane.className = 'hidden p-5 sm:p-6 overflow-y-auto flex-1 text-xs';
      pane.innerHTML =
        '<div class="vh-wrap">' +
          '<div class="vh-card">' +
            '<div class="vh-card-head">' +
              '<div>' +
                '<div class="flex flex-wrap items-center gap-2">' +
                  '<span class="vh-card-title"><svg class="vp-ico" aria-hidden="true"><use href="#i-users-gear"/></svg> Hierarquia por Usuário</span>' +
                  '<span id="reqPolicySyncTag" class="font-mono text-[10px] font-bold px-2.5 py-0.5 rounded-full bg-amber-100 dark:bg-amber-500/20 text-amber-800 dark:text-amber-300">' + _policySyncLabel + '</span>' +
                '</div>' +
                '<div class="vh-card-sub">Atribua o nível de cargo/acesso para cada login. Sincronizado na nuvem via RPC autenticada.</div>' +
              '</div>' +
              '<button type="button" onclick="window.VoithRequests.loadHierarchyUsers()" class="px-3 py-1.5 rounded-lg bg-white dark:bg-[#091527] border border-[#DCE4EE] dark:border-[#23426B] hover:border-[#004C97] font-bold cursor-pointer transition">Atualizar Lista</button>' +
            '</div>' +
            '<div class="vh-card-body">' +
              '<div class="vh-ladder">' + buildTierLadderHtml() + '</div>' +
              '<div id="vrUserHierList" class="vh-user-list"><div class="p-4 text-center text-slate-400">Carregando usuários...</div></div>' +
            '</div>' +
            '<div class="vh-card-foot">' +
              '<span id="vrHierUnsavedHint" class="text-[11px] text-slate-500 dark:text-slate-400">Selecione o nível desejado e clique em salvar.</span>' +
              '<button type="button" onclick="window.VoithRequests.saveUserHierarchies()" class="px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-extrabold cursor-pointer transition shadow">Salvar Hierarquias na Nuvem</button>' +
            '</div>' +
          '</div>' +

          '<div class="vh-card">' +
            '<div class="vh-card-head">' +
              '<div>' +
                '<div class="vh-card-title"><svg class="vp-ico" aria-hidden="true"><use href="#i-shield-halved"/></svg> Permissões por Cargo (RBAC Unificado N100 – N10)</div>' +
                '<div class="vh-card-sub">Selecione um cargo à esquerda para ligar ou desligar permissões reais na interface e nos atalhos de teclado.</div>' +
              '</div>' +
            '</div>' +
            '<div id="vrInlineRbacMount" style="min-height:360px;display:flex;flex-direction:column;"></div>' +
          '</div>' +

          '<div id="reqHierarchyBox" class="vh-card">' +
            '<div class="vh-card-head">' +
              '<div>' +
                '<div class="vh-card-title"><svg class="vp-ico" aria-hidden="true"><use href="#i-paste"/></svg> Controle de Acesso — Painel de Solicitações (QR Code)</div>' +
                '<div class="vh-card-sub">Configure quem pode visualizar e excluir pedidos vindos da fábrica.</div>' +
              '</div>' +
            '</div>' +
            '<div class="vh-card-body">' +
              '<div class="vh-rules-grid">' +
                '<div>' +
                  '<label class="vh-field-lbl" for="reqPolicyModeSel">Nível mínimo para acessar a aba</label>' +
                  '<select id="reqPolicyModeSel" onchange="window.VoithRequests.onPolicyModeChange()" class="vh-select w-full">' +
                    '<option value="ADMIN_ONLY">Somente Administradores (Nível 100)</option>' +
                    '<option value="LEVEL_85">Gerente / Engenharia ou superior (Nível 85+)</option>' +
                    '<option value="HIGH_HIERARCHY">Supervisor / Coordenador ou superior (Nível 70+)</option>' +
                    '<option value="LEVEL_60">Inspetor Líder / Especialista ou superior (Nível 60+)</option>' +
                    '<option value="EDITOR_ADMIN">Editor / Qualidade ou superior (Nível 50+)</option>' +
                    '<option value="LEVEL_40">Técnico de Metrologia ou superior (Nível 40+)</option>' +
                    '<option value="LEVEL_30">Estagiário / Auxiliar ou superior (Nível 30+)</option>' +
                    '<option value="LEVEL_20">Operador de Fábrica ou superior (Nível 20+)</option>' +
                    '<option value="CUSTOM_LOGINS">Somente Logins Autorizados + Admin</option>' +
                  '</select>' +
                '</div>' +
                '<div>' +
                  '<label class="vh-field-lbl" for="reqPolicyDelSel">Quem pode excluir solicitações</label>' +
                  '<select id="reqPolicyDelSel" class="vh-select w-full">' +
                    '<option value="100">Somente Administradores (Nível 100)</option>' +
                    '<option value="85">Gerente / Engenharia ou superior (Nível 85+)</option>' +
                    '<option value="70">Supervisor / Coordenador ou superior (Nível 70+)</option>' +
                    '<option value="50">Editor / Qualidade ou superior (Nível 50+)</option>' +
                    '<option value="0">Todos com acesso à aba Solicitações</option>' +
                  '</select>' +
                '</div>' +
              '</div>' +
              '<div>' +
                '<label class="vh-field-lbl" for="reqPolicyLoginsInp">Exceções — Logins extras liberados (opcional)</label>' +
                '<input type="text" id="reqPolicyLoginsInp" placeholder="Ex: julio, lucas (separados por vírgula)" class="vh-input">' +
              '</div>' +
            '</div>' +
            '<div class="vh-card-foot">' +
              '<span class="text-[11px] text-slate-500">Aplicado imediatamente após salvar.</span>' +
              '<button type="button" onclick="window.VoithRequests.savePolicyFromUI()" class="px-4 py-2 rounded-lg bg-[#004C97] hover:bg-[#003A75] text-white font-extrabold cursor-pointer transition shadow">Salvar Regras na Nuvem</button>' +
            '</div>' +
          '</div>' +
        '</div>';
    }
    if (pane.parentNode !== otaPane.parentNode) otaPane.insertAdjacentElement('afterend', pane);
    var rbacBtn = document.getElementById('admTabRbac');
    if (rbacBtn) rbacBtn.removeAttribute('onclick');
    syncPolicyControls();
  }

  async function loadAdminHierarchyUsers() {
    var listEl = document.getElementById('vrUserHierList');
    if (!listEl || !window.VoithCloud) return;
    listEl.innerHTML = '<div class="p-4 text-center text-slate-400">Consultando logins no servidor...</div>';
    var r = await VoithCloud.callRpc({ action: 'list_users' }, false);
    if (!r || !r.ok) {
      listEl.innerHTML = '<div class="p-4 text-rose-600 font-bold">' + escHtml((r && r.error) || 'Erro ao carregar usuários.') + '</div>';
      return;
    }
    var hMap = getUserHierarchies();
    var users = r.users || [];
    listEl.innerHTML = users.map(function (u) {
      var uname = String(u.username || '').trim().toLowerCase();
      var initials = typeof getInitials === 'function' ? getInitials(u.displayName || u.username) : uname.slice(0, 2).toUpperCase();
      var isRootAdmin = u.role === 'ADMIN' || uname === 'pablo';
      if (isRootAdmin) {
        return '<div class="vh-user-row"><div class="vh-user-info"><div class="vh-avatar" style="background:linear-gradient(135deg,#004C97,#00A8E8)">' + escHtml(initials) + '</div><div class="min-w-0"><div class="font-extrabold text-sm leading-tight truncate">' + escHtml(u.displayName) + '</div><div class="font-mono text-[11px] text-[#004C97] dark:text-[#00A8E8] mt-0.5">@' + escHtml(u.username) + '</div></div></div><div class="vh-user-controls"><span class="vh-lvl-badge" style="background:#FEF3C7;color:#B45309;border:1px solid #FDE68A">N100 • Administrador Raiz (Protegido)</span></div></div>';
      }
      var curLvl = (hMap[uname] && typeof hMap[uname].level === 'number') ? hMap[uname].level : 50;
      var tier = getTierMeta(curLvl);
      var optsHtml = HIERARCHY_TIERS.map(function (t) {
        return '<option value="' + t.level + '"' + (curLvl === t.level ? ' selected' : '') + '>' + escHtml(t.label) + ' (Nível ' + t.level + ')</option>';
      }).join('');
      return '<div class="vh-user-row"><div class="vh-user-info"><div class="vh-avatar" data-hier-av="' + escHtml(uname) + '" style="background:' + tier.av + '">' + escHtml(initials) + '</div><div class="min-w-0"><div class="font-extrabold text-sm leading-tight truncate">' + escHtml(u.displayName) + '</div><div class="font-mono text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">@' + escHtml(u.username) + '</div></div></div><div class="vh-user-controls"><span class="vh-lvl-badge" data-hier-badge="' + escHtml(uname) + '" style="background:' + tier.bg + ';color:' + tier.fg + ';border:1px solid ' + tier.bd + '">N' + tier.level + ' • ' + escHtml(tier.code) + '</span><select data-hier-user="' + escHtml(uname) + '" onchange="window.VoithRequests.onUserHierSelectChange(this)" class="vh-select">' + optsHtml + '</select></div></div>';
    }).join('') || '<div class="p-4 text-center text-slate-400">Nenhum usuário encontrado.</div>';

    var rbacMount = document.getElementById('vrInlineRbacMount');
    if (rbacMount && window.VoithUpgrade && typeof window.VoithUpgrade.mountRbacInline === 'function') {
      window.VoithUpgrade.mountRbacInline(rbacMount);
    }
  }

  async function saveUserHierarchiesFromUI() {
    if (!window.VoithDB || !VoithDB.isAdmin()) return;
    var map = Object.assign({}, getUserHierarchies());
    document.querySelectorAll('#vrUserHierList select[data-hier-user]').forEach(function (sel) {
      var u = String(sel.getAttribute('data-hier-user') || '').trim().toLowerCase();
      var lvl = parseInt(sel.value, 10) || 50;
      var tier = getTierMeta(lvl);
      if (u) map[u] = { level: lvl, role: tier.code, label: tier.label };
    });
    setLocalUserHierarchies(map);
    var hint = document.getElementById('vrHierUnsavedHint');
    try {
      await upsertSettingCloud(USER_HIER_ROW_KEY, map);
      updatePolicySyncTag('Sincronizado na nuvem', true);
      if (hint) hint.textContent = 'Hierarquias salvas na nuvem com sucesso.';
      showToast('Hierarquias dos usuários salvas na nuvem!', 'ok');
      var rbacMount = document.getElementById('vrInlineRbacMount');
      if (rbacMount && window.VoithUpgrade && typeof window.VoithUpgrade.mountRbacInline === 'function') {
        window.VoithUpgrade.mountRbacInline(rbacMount);
      }
    } catch (err) {
      updatePolicySyncTag('Salvo apenas localmente', false);
      showToast('Erro na nuvem: ' + err.message, 'warn');
    }
  }

  /* ==================== INJEÇÃO DE INTERFACE ==================== */
  function injectRequestsUI() {
    injectStyles();

    var labNav = document.querySelector('#vpSidebar [data-nav="lab"]');
    if (labNav && !document.getElementById('navBtnRequests')) {
      var btn = document.createElement('button');
      btn.id = 'navBtnRequests';
      btn.type = 'button';
      btn.setAttribute('data-nav', 'requests');
      btn.className = 'ck-sb-item';
      btn.title = 'Solicitações da Fábrica (QR Code)';
      btn.onclick = function () { navigateTo('requests'); if (typeof closeMobileSidebar === 'function') closeMobileSidebar(); };
      btn.innerHTML = '<svg class="vp-ico w-5 text-center text-sm shrink-0" aria-hidden="true"><use href="#i-paste"/></svg><span class="ck-sb-label truncate flex-1">Solicitações</span><span id="navCountRequests" class="ck-sb-badge font-mono text-[10px] font-extrabold px-1.5 py-0.5 rounded bg-rose-500/25 text-rose-300 border border-rose-400/35">0</span>';
      labNav.insertAdjacentElement('afterend', btn);
    }

    var mobNav = document.querySelector('.ck-mob-nav');
    if (mobNav && !document.getElementById('mobNavBtnRequests')) {
      var mBtn = document.createElement('button');
      mBtn.id = 'mobNavBtnRequests';
      mBtn.type = 'button';
      mBtn.setAttribute('data-nav', 'requests');
      mBtn.className = 'ck-mob-tab';
      mBtn.onclick = function () { navigateTo('requests'); };
      mBtn.innerHTML = '<svg class="vp-ico" aria-hidden="true"><use href="#i-paste"/></svg><span>Solicitações</span><span id="mobNavRequests" class="ck-mob-badge hidden bg-rose-500 text-white">0</span>';
      mobNav.appendChild(mBtn);
    }

    var mainEl = document.querySelector('.ck-main main');
    if (mainEl && !document.getElementById('view-requests')) {
      var sec = document.createElement('section');
      sec.id = 'view-requests';
      sec.className = 'vp-view';
      sec.setAttribute('data-hidden', 'true');
      sec.innerHTML =
        '<div class="max-w-[1400px] mx-auto px-4 sm:px-6 lg:px-7 py-5 space-y-5">' +
          '<div class="flex flex-wrap items-center justify-between gap-3">' +
            '<div class="text-xs text-slate-500 dark:text-slate-400 font-semibold">Aprove solicitações da fábrica (QR Code) para abrir a cautela automaticamente com data, hora e matrícula.</div>' +
            '<div class="flex flex-wrap items-center gap-2 text-xs">' +
              '<button type="button" onclick="window.VoithRequests.openNewRequestModal()" class="px-3.5 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-extrabold cursor-pointer transition inline-flex items-center gap-1.5 shadow"><svg class="vp-ico" aria-hidden="true"><use href="#i-plus"/></svg> Solicitar Instrumento</button>' +
              '<button type="button" onclick="window.VoithRequests.openQrPosterModal()" class="px-3.5 py-2 rounded-lg bg-[#004C97] hover:bg-[#003A75] text-white font-extrabold cursor-pointer transition inline-flex items-center gap-1.5 shadow"><svg class="vp-ico" aria-hidden="true"><use href="#i-print"/></svg> Cartaz QR Code</button>' +
              '<button type="button" onclick="window.VoithRequests.load(true)" class="px-3 py-2 rounded-lg bg-white dark:bg-[#091527] border border-[#DCE4EE] dark:border-[#23426B] hover:border-[#004C97] font-bold cursor-pointer transition">Atualizar</button>' +
            '</div>' +
          '</div>' +
          '<div class="grid grid-cols-2 lg:grid-cols-4 gap-3">' +
            '<div class="vp-card rounded-xl p-4 border-l-4 border-l-amber-500"><div class="text-[10px] font-extrabold uppercase tracking-wider text-amber-600 dark:text-amber-400">Pendentes</div><div id="vrKpiPend" class="font-display text-3xl font-bold mt-1">0</div></div>' +
            '<div class="vp-card rounded-xl p-4 border-l-4 border-l-rose-500"><div class="text-[10px] font-extrabold uppercase tracking-wider text-rose-600 dark:text-rose-400">Prioridade Crítica</div><div id="vrKpiCrit" class="font-display text-3xl font-bold text-rose-600 dark:text-rose-400 mt-1">0</div></div>' +
            '<div class="vp-card rounded-xl p-4 border-l-4 border-l-sky-500"><div class="text-[10px] font-extrabold uppercase tracking-wider text-sky-600 dark:text-sky-400">Em Separação</div><div id="vrKpiSep" class="font-display text-3xl font-bold text-sky-600 dark:text-sky-400 mt-1">0</div></div>' +
            '<div class="vp-card rounded-xl p-4 border-l-4 border-l-emerald-500"><div class="text-[10px] font-extrabold uppercase tracking-wider text-emerald-600 dark:text-emerald-400">Entregues</div><div id="vrKpiEnt" class="font-display text-3xl font-bold text-emerald-600 dark:text-emerald-400 mt-1">0</div></div>' +
          '</div>' +
          '<div class="vp-card rounded-xl p-4 sm:p-5 space-y-4">' +
            '<div class="flex flex-col md:flex-row items-stretch md:items-center justify-between gap-2.5">' +
              '<div class="relative flex-1 max-w-md"><svg class="vp-ico absolute left-3.5 top-3 text-slate-400 text-sm" aria-hidden="true"><use href="#i-magnifying-glass"/></svg><input type="text" id="vrSearchInp" oninput="window.VoithRequests.render()" placeholder="Buscar solicitante, matrícula, instrumento, área ou protocolo..." class="w-full pl-9 pr-3 py-2 bg-[#F7F9FC] dark:bg-[#061121] border border-[#DCE4EE] dark:border-[#23426B] rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-[#004C97]"></div>' +
              '<div class="flex flex-wrap items-center gap-2 text-xs">' +
                '<select id="vrStatusSel" onchange="window.VoithRequests.render()" class="px-3 py-2 bg-[#F7F9FC] dark:bg-[#061121] border border-[#DCE4EE] dark:border-[#23426B] rounded-lg font-bold"><option value="" selected>Todos os Status</option><option value="PENDENTE">Somente Pendentes</option><option value="SEPARADO">Em Separação</option><option value="ENTREGUE">Entregues</option><option value="RECUSADO">Recusados</option></select>' +
                '<select id="vrPrioSel" onchange="window.VoithRequests.render()" class="px-3 py-2 bg-[#F7F9FC] dark:bg-[#061121] border border-[#DCE4EE] dark:border-[#23426B] rounded-lg font-bold"><option value="">Todas as Prioridades</option><option value="critica">Crítica</option><option value="alta">Alta</option><option value="normal">Normal</option><option value="baixa">Baixa</option></select>' +
              '</div>' +
            '</div>' +
            '<div id="vrListContainer" class="space-y-2.5"></div>' +
          '</div>' +
        '</div>';
      mainEl.appendChild(sec);
    }

    if (!document.getElementById('qrPosterModal')) {
      var m = document.createElement('div');
      m.id = 'qrPosterModal';
      m.className = 'fixed inset-0 bg-[#001229]/75 vp-modal-overlay hidden flex items-center justify-center p-4';
      m.onclick = function (e) { if (e.target === m) closeQrPosterModal(); };
      m.innerHTML =
        '<div class="bg-white dark:bg-[#091527] border border-[#DCE4EE] dark:border-[#23426B] rounded-2xl shadow-2xl w-full max-w-md overflow-hidden">' +
          '<div class="bg-[#001833] text-white px-5 py-3.5 flex items-center justify-between"><h3 class="font-display font-bold text-sm">Cartaz para Impressão (QR Code)</h3><button type="button" onclick="window.VoithRequests.closeQrPosterModal()" class="text-white/80 hover:text-white text-lg font-bold cursor-pointer">&times;</button></div>' +
          '<div class="p-6 text-center space-y-4 bg-white text-slate-900"><div class="text-[11px] font-extrabold uppercase tracking-[0.16em] text-[#004C97]">VOITH TURBO BRASIL • QUALIDADE &amp; METROLOGIA</div><h2 class="font-display text-2xl font-bold text-[#001833] leading-tight">Solicitação de Instrumentos</h2><p class="text-xs text-slate-600 max-w-xs mx-auto">Aponte a câmera do celular para o QR Code abaixo e informe o <strong>instrumento</strong>, as <strong>medidas</strong>, sua <strong>área</strong> e o <strong>motivo</strong>.</p><div class="inline-block p-3.5 bg-white border-2 border-[#001833] rounded-2xl"><img id="vrModalQrImg" alt="QR Code Solicitação de Instrumentos" style="width:220px;height:220px;display:block;"></div></div>' +
          '<div class="px-5 py-3.5 bg-[#F7F9FC] dark:bg-[#061121] border-t border-[#DCE4EE] dark:border-[#172E4E] flex justify-end gap-2"><button type="button" onclick="window.VoithRequests.closeQrPosterModal()" class="px-4 py-2 rounded-lg bg-[#EAF0F6] dark:bg-[#132846] text-xs font-bold cursor-pointer">Fechar</button><button type="button" onclick="window.VoithRequests.printQrPoster()" class="px-4 py-2 rounded-lg bg-[#004C97] hover:bg-[#003A75] text-white text-xs font-extrabold cursor-pointer inline-flex items-center gap-1.5"><svg class="vp-ico" aria-hidden="true"><use href="#i-print"/></svg> Imprimir Cartaz (A4)</button></div>' +
        '</div>';
      document.body.appendChild(m);
    }

    if (!document.getElementById('vrApproveModal')) {
      var am = document.createElement('div');
      am.id = 'vrApproveModal';
      am.className = 'fixed inset-0 bg-[#001229]/75 vp-modal-overlay hidden flex items-center justify-center p-3 sm:p-4';
      am.onclick = function (e) { if (e.target === am) closeApproveModal(); };
      am.innerHTML =
        '<div class="bg-white dark:bg-[#091527] border border-[#DCE4EE] dark:border-[#23426B] rounded-2xl shadow-2xl w-full max-w-xl overflow-hidden max-h-[92vh] flex flex-col">' +
          '<div class="bg-[#001833] text-white px-5 py-4 flex items-center justify-between shrink-0"><div><div class="flex items-center gap-2"><span id="vrApProto" class="font-mono text-[10px] font-extrabold px-2 py-0.5 rounded bg-[#00A8E8] text-[#001429]">SOL</span><span class="text-[11px] text-sky-300 font-bold uppercase tracking-wider">Aprovar &amp; Abrir Cautela</span></div><div id="vrApReqSummary" class="text-xs text-slate-200 mt-1">-</div></div><button type="button" onclick="window.VoithRequests.closeApproveModal()" class="text-white/80 hover:text-white text-lg font-bold cursor-pointer">&times;</button></div>' +
          '<div class="p-5 space-y-4 overflow-y-auto flex-1 text-xs">' +
            '<div id="vrApAlertBox"></div>' +
            '<div class="space-y-2"><div class="flex items-center justify-between gap-2"><label class="text-[10px] font-extrabold uppercase tracking-wider text-slate-500">1. Escolha o Instrumento da Frota *</label><span id="vrApSelectedLbl" class="font-mono text-[10px] font-bold text-[#004C97] dark:text-[#00A8E8] truncate"></span></div><input type="text" id="vrApSearchInp" oninput="window.VoithRequests.filterApproveList()" placeholder="Buscar código (ex: AC401573) ou nome do instrumento..." class="w-full px-3 py-2 bg-[#F7F9FC] dark:bg-[#061121] border border-[#DCE4EE] dark:border-[#23426B] rounded-lg text-xs font-semibold"><div id="vrApPickList" class="space-y-1.5 max-h-48 overflow-y-auto pr-1"></div></div>' +
            '<div id="vrApLockBox" class="hidden bg-rose-50 dark:bg-rose-500/15 border border-rose-300 dark:border-rose-500/40 rounded-xl p-3 space-y-2"><div id="vrApLockTitle" class="font-extrabold text-rose-700 dark:text-rose-300">TRAVA METROLÓGICA</div><label class="flex items-center gap-2 cursor-pointer text-rose-800 dark:text-rose-200"><input type="checkbox" id="vrApLockChk" class="rounded"><span>Confirmo ciência do status irregular para esta entrega.</span></label><input type="text" id="vrApLockJust" placeholder="Justificativa obrigatória para auditoria..." class="w-full px-3 py-1.5 bg-white dark:bg-[#091527] border border-rose-300 dark:border-rose-500/40 rounded-lg text-xs"></div>' +
            '<div class="pt-3 border-t border-[#DCE4EE] dark:border-[#172E4E] space-y-3">' +
              '<div class="text-[10px] font-extrabold uppercase tracking-wider text-slate-500">2. Dados da Cautela (Preenchidos Automaticamente)</div>' +
              '<div class="grid grid-cols-1 sm:grid-cols-2 gap-2.5"><div><label class="block text-[10px] font-bold uppercase text-slate-500 mb-1">Quem Pegou *</label><input type="text" id="vrApHolderInp" class="w-full px-3 py-1.5 bg-[#F7F9FC] dark:bg-[#061121] border border-[#DCE4EE] dark:border-[#23426B] rounded-lg font-bold text-xs"></div><div><label class="block text-[10px] font-bold uppercase text-slate-500 mb-1">Matrícula</label><input type="text" id="vrApBadgeInp" class="w-full px-3 py-1.5 bg-[#F7F9FC] dark:bg-[#061121] border border-[#DCE4EE] dark:border-[#23426B] rounded-lg font-mono text-xs"></div></div>' +
              '<div class="grid grid-cols-2 sm:grid-cols-3 gap-2.5"><div><label class="block text-[10px] font-bold uppercase text-slate-500 mb-1">Data</label><input type="text" id="vrApDateInp" oninput="maskBRDate(this)" maxlength="10" class="w-full px-3 py-1.5 bg-[#F7F9FC] dark:bg-[#061121] border border-[#DCE4EE] dark:border-[#23426B] rounded-lg font-mono text-xs font-bold"></div><div><label class="block text-[10px] font-bold uppercase text-slate-500 mb-1">Horário</label><input type="text" id="vrApTimeInp" maxlength="5" class="w-full px-3 py-1.5 bg-[#F7F9FC] dark:bg-[#061121] border border-[#DCE4EE] dark:border-[#23426B] rounded-lg font-mono text-xs font-bold"></div><div class="col-span-2 sm:col-span-1"><label class="block text-[10px] font-bold uppercase text-slate-500 mb-1">Área / Setor</label><input type="text" id="vrApSectorInp" class="w-full px-3 py-1.5 bg-[#F7F9FC] dark:bg-[#061121] border border-[#DCE4EE] dark:border-[#23426B] rounded-lg text-xs"></div></div>' +
              '<div class="grid grid-cols-1 sm:grid-cols-2 gap-2.5"><div><label class="block text-[10px] font-bold uppercase text-slate-500 mb-1">Devolver Para</label><input type="text" id="vrApReturnInp" list="dlDestinos" class="w-full px-3 py-1.5 bg-[#F7F9FC] dark:bg-[#061121] border border-[#DCE4EE] dark:border-[#23426B] rounded-lg text-xs font-semibold"></div><div><label class="block text-[10px] font-bold uppercase text-slate-500 mb-1">Motivo</label><input type="text" id="vrApReasonInp" class="w-full px-3 py-1.5 bg-[#F7F9FC] dark:bg-[#061121] border border-[#DCE4EE] dark:border-[#23426B] rounded-lg text-xs"></div></div>' +
            '</div>' +
          '</div>' +
          '<div class="px-5 py-3.5 bg-[#F7F9FC] dark:bg-[#061121] border-t border-[#DCE4EE] dark:border-[#172E4E] flex justify-end gap-2 shrink-0"><button type="button" onclick="window.VoithRequests.closeApproveModal()" class="px-4 py-2 rounded-lg bg-[#EAF0F6] dark:bg-[#132846] text-xs font-bold cursor-pointer">Cancelar</button><button type="button" id="vrApConfirmBtn" onclick="window.VoithRequests.submitApproveModal()" disabled class="px-5 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-40 text-white text-xs font-extrabold cursor-pointer">Aprovar &amp; Abrir Cautela</button></div>' +
        '</div>';
      document.body.appendChild(am);
    }

    if (!document.getElementById('vrNewRequestModal')) {
      var nm = document.createElement('div');
      nm.id = 'vrNewRequestModal';
      nm.className = 'fixed inset-0 bg-[#001229]/75 vp-modal-overlay hidden flex items-center justify-center p-3 sm:p-4';
      nm.onclick = function (e) { if (e.target === nm) closeNewRequestModal(); };
      nm.innerHTML =
        '<div class="bg-white dark:bg-[#091527] border border-[#DCE4EE] dark:border-[#23426B] rounded-2xl shadow-2xl w-full max-w-lg overflow-hidden max-h-[92vh] flex flex-col">' +
          '<div class="bg-[#001833] text-white px-5 py-4 flex items-center justify-between shrink-0"><div><div class="text-[10px] font-extrabold uppercase tracking-[0.16em] text-[#00A8E8]">Qualidade &amp; Metrologia</div><h3 class="font-display font-bold text-base mt-0.5">Solicitação de Instrumentos</h3></div><button type="button" onclick="window.VoithRequests.closeNewRequestModal()" class="text-white/80 hover:text-white text-lg font-bold cursor-pointer">&times;</button></div>' +
          '<form id="vrNewReqForm" onsubmit="window.VoithRequests.submitNewRequestModal(event)" class="p-5 space-y-3.5 overflow-y-auto flex-1 text-xs">' +
            '<div id="vrNrErr" class="hidden p-2.5 rounded-lg bg-rose-50 dark:bg-rose-500/15 border border-rose-200 dark:border-rose-500/35 text-rose-700 dark:text-rose-300 font-bold"></div>' +
            '<div class="grid grid-cols-1 sm:grid-cols-2 gap-3"><div><div class="flex items-center justify-between mb-1"><label class="text-[10px] font-bold uppercase text-slate-500">Solicitante *</label><button type="button" onclick="window.VoithRequests.fillNewReqMe()" class="text-[10px] font-bold text-[#004C97] dark:text-[#00A8E8] hover:underline cursor-pointer">Usar meu nome</button></div><input type="text" id="vrNrName" required placeholder="Ex: Carlos Silva" class="w-full px-3 py-2 bg-[#F7F9FC] dark:bg-[#061121] border border-[#DCE4EE] dark:border-[#23426B] rounded-lg text-xs font-semibold"></div><div><label class="block text-[10px] font-bold uppercase text-slate-500 mb-1">Matrícula / Registro *</label><input type="text" id="vrNrBadge" required inputmode="numeric" placeholder="Ex: 10452" class="w-full px-3 py-2 bg-[#F7F9FC] dark:bg-[#061121] border border-[#DCE4EE] dark:border-[#23426B] rounded-lg font-mono text-xs font-semibold"></div></div>' +
            '<div><label class="block text-[10px] font-bold uppercase text-slate-500 mb-1">Instrumento Solicitado *</label><input type="text" id="vrNrInst" list="vrDlQualityInsts" oninput="window.VoithRequests.onNewReqInstInput(this.value)" required placeholder="Ex: Paquímetro Digital, Micrômetro, Torquímetro..." class="w-full px-3 py-2 bg-[#F7F9FC] dark:bg-[#061121] border border-[#DCE4EE] dark:border-[#23426B] rounded-lg text-xs font-semibold"><datalist id="vrDlQualityInsts"></datalist></div>' +
            '<div class="grid grid-cols-1 sm:grid-cols-2 gap-3"><div><label class="block text-[10px] font-bold uppercase text-slate-500 mb-1">Medidas / Faixa Necessária *</label><input type="text" id="vrNrRange" oninput="window.VoithRequests.onNewReqFilterInput()" required placeholder="Ex: 0 - 300 mm, 20 - 200 Nm" class="w-full px-3 py-2 bg-[#F7F9FC] dark:bg-[#061121] border border-[#DCE4EE] dark:border-[#23426B] rounded-lg text-xs"></div><div><label class="block text-[10px] font-bold uppercase text-slate-500 mb-1">Área / Setor *</label><input type="text" id="vrNrArea" list="dlSetores" oninput="window.VoithRequests.onNewReqFilterInput()" required placeholder="Ex: Industrial, Ferroviária..." class="w-full px-3 py-2 bg-[#F7F9FC] dark:bg-[#061121] border border-[#DCE4EE] dark:border-[#23426B] rounded-lg text-xs"></div></div>' +
            '<div id="vrNrSuggestBox" class="vr-suggest-box space-y-2">' +
              '<div class="flex flex-wrap items-center justify-between gap-2"><div class="text-[10px] font-extrabold uppercase tracking-wider text-slate-500">Instrumentos disponíveis compatíveis</div><span id="vrNrSuggestCount" class="vr-suggest-count font-mono text-[10px] font-bold text-emerald-700 dark:text-emerald-400"></span></div>' +
              '<div id="vrNrSuggestHint" aria-live="polite" class="vr-suggest-hint text-[11px] text-slate-500 dark:text-slate-400">Preencha o instrumento, as medidas ou o setor para ver instrumentos em dia, livres e localizados.</div>' +
              '<div id="vrNrSuggestList" class="vr-suggest-list"></div>' +
              '<div id="vrNrSelectedBox" class="hidden"></div>' +
            '</div>' +
            '<div><label class="block text-[10px] font-bold uppercase text-slate-500 mb-1">Motivo da Solicitação *</label><textarea id="vrNrReason" required rows="3" placeholder="Ex: Medição de eixo da ordem 45812..." class="w-full px-3 py-2 bg-[#F7F9FC] dark:bg-[#061121] border border-[#DCE4EE] dark:border-[#23426B] rounded-lg text-xs"></textarea></div>' +
            '<div><label class="block text-[10px] font-bold uppercase text-slate-500 mb-1.5">Prioridade</label><div class="grid grid-cols-2 sm:grid-cols-4 gap-2"><button type="button" data-vrurg="Baixa" onclick="window.VoithRequests.setNewReqUrgency(\'Baixa\')" class="vr-urg-btn">Baixa</button><button type="button" data-vrurg="Normal" onclick="window.VoithRequests.setNewReqUrgency(\'Normal\')" class="vr-urg-btn is-normal">Normal</button><button type="button" data-vrurg="Alta" onclick="window.VoithRequests.setNewReqUrgency(\'Alta\')" class="vr-urg-btn">Alta</button><button type="button" data-vrurg="Crítica" onclick="window.VoithRequests.setNewReqUrgency(\'Crítica\')" class="vr-urg-btn">Crítica</button></div></div>' +
            '<div class="flex justify-end gap-2 pt-3 border-t border-[#DCE4EE] dark:border-[#172E4E]"><button type="button" onclick="window.VoithRequests.closeNewRequestModal()" class="px-4 py-2 rounded-lg bg-[#EAF0F6] dark:bg-[#132846] text-xs font-bold cursor-pointer">Cancelar</button><button type="submit" id="vrNrSubmitBtn" class="px-5 py-2 rounded-lg bg-[#004C97] hover:bg-[#003A75] text-white text-xs font-extrabold cursor-pointer">Enviar solicitação de instrumento</button></div>' +
          '</form>' +
        '</div>';
      document.body.appendChild(nm);
    }

    ensureRbacAdminTab();
    syncRequestsNavVisibility();
    syncSidebarUserRole();
    loadSettingsFromCloud();
  }

  function syncPolicyControls() {
    var pol = getAccessPolicy();
    var sel = document.getElementById('reqPolicyModeSel');
    var delSel = document.getElementById('reqPolicyDelSel');
    var inp = document.getElementById('reqPolicyLoginsInp');
    if (sel) sel.value = pol.mode || 'EDITOR_ADMIN';
    if (delSel) delSel.value = String(typeof pol.deleteMinLevel === 'number' ? pol.deleteMinLevel : 70);
    if (inp) inp.value = (pol.allowedLogins || []).join(', ');
  }

  function syncRequestsNavVisibility() {
    var allowed = canAccessRequestsPanel();
    // O item "Solicitações" fica sempre visível (sidebar e mobile); o acesso ao
    // painel continua protegido em navigateTo('requests'), que abre o login
    // para visitantes ou aplica a política de hierarquia para editores.
    var navBtn = document.getElementById('navBtnRequests');
    if (navBtn) navBtn.classList.remove('hidden');
    var mobBtn = document.getElementById('mobNavBtnRequests');
    var mobNav = document.querySelector('.ck-mob-nav');
    if (mobBtn) mobBtn.classList.remove('hidden');
    if (mobNav) mobNav.classList.add('has-requests-tab');
    if (!allowed && window.VoithDB && VoithDB.state.view === 'requests') navigateTo('command');
    if (allowed && !_reqLoaded) loadRequests(false);
  }

  function updatePendingBadge(pendCount) {
    var pend = typeof pendCount === 'number' ? pendCount : _reqItems.filter(function (x) { return x.status === 'PENDENTE'; }).length;
    var b = document.getElementById('navCountRequests');
    if (b) { b.textContent = pend; b.style.opacity = pend > 0 ? '1' : '0.45'; }
    var mb = document.getElementById('mobNavRequests');
    if (mb) { mb.textContent = pend; mb.classList.toggle('hidden', pend === 0); }
  }

  async function loadRequests(manual) {
    if (!canAccessRequestsPanel()) return;
    var cont = document.getElementById('vrListContainer');
    if (manual && cont) cont.innerHTML = '<div class="p-6 text-center text-xs text-slate-400">Atualizando fila de solicitações...</div>';
    try {
      var r = await fetch(getSupabaseUrl() + '/rest/v1/voith_instrument_requests?select=*&order=created_at.desc&limit=150', {
        headers: getSupabaseHeaders(), cache: 'no-store'
      });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      _reqItems = await r.json();
      _reqLoaded = true;
      renderRequests();
      if (manual && typeof showToast === 'function') showToast('Solicitações atualizadas (' + _reqItems.length + ').', 'ok');
    } catch (err) {
      if (cont) cont.innerHTML = '<div class="p-4 rounded-lg bg-rose-50 dark:bg-rose-500/15 text-rose-700 dark:text-rose-300 text-xs font-bold">Erro ao carregar solicitações (' + escHtml(err.message) + ').</div>';
    }
  }

  function renderRequests() {
    var rawReqQ = String(((document.getElementById('vrSearchInp') || {}).value) || '').trim();
    var q = typeof normStr === 'function' ? normStr(rawReqQ) : rawReqQ.toLowerCase();
    var fSt = (document.getElementById('vrStatusSel') || {}).value || '';
    var fPr = (document.getElementById('vrPrioSel') || {}).value || '';
    var allowDel = canDeleteRequests();
    var prioWeight = { critica: 4, alta: 3, normal: 2, baixa: 1 };
    var VS = window.VoithSearch || null;
    var pend = 0, crit = 0, sep = 0, ent = 0;
    var filtered = [];
    // Passagem única: KPIs + filtros de status/prioridade/busca textual simples
    _reqItems.forEach(function (x) {
      if (x.status === 'PENDENTE') { pend++; if (normalizePrioKey(x.urgency) === 'critica') crit++; }
      else if (x.status === 'SEPARADO') sep++;
      else if (x.status === 'ENTREGUE') ent++;
      if (fSt && x.status !== fSt) return;
      if (fPr && normalizePrioKey(x.urgency) !== fPr) return;
      if (rawReqQ && !VS) {
        var hay = normStr([x.protocol, x.requester_name, x.requester_badge, x.instrument_name, x.instrument_code, x.measurement_range, x.area_sector, x.reason, x.urgency, x.quality_notes].join(' '));
        if (hay.indexOf(q) === -1) return;
      }
      filtered.push(x);
    });
    var setT = function (id, v) { var el = document.getElementById(id); if (el) el.textContent = v; };
    setT('vrKpiPend', pend); setT('vrKpiCrit', crit); setT('vrKpiSep', sep); setT('vrKpiEnt', ent);
    updatePendingBadge(pend);

    var cont = document.getElementById('vrListContainer');
    if (!cont) return;
    var reqFuzzy = false;
    if (rawReqQ && VS) {
      try {
        var reqRes = VS.search(filtered, rawReqQ, {
          primaryFields: ['protocol', 'instrument_name', 'requester_name', 'instrument_code'],
          fields: function (x) {
            return {
              code: x.protocol, protocol: x.protocol, desc: x.instrument_name, instrument_name: x.instrument_name,
              instrument_code: x.instrument_code, requester_name: x.requester_name, requester_badge: x.requester_badge,
              measurement_range: x.measurement_range, area_sector: x.area_sector, setor: x.area_sector,
              reason: x.reason, obs: x.quality_notes, quality_notes: x.quality_notes, status: x.status,
              urgency: x.urgency, dateText: x.created_at ? new Date(x.created_at).toLocaleString('pt-BR') : ''
            };
          },
          codeField: 'protocol'
        });
        filtered = reqRes ? reqRes.items : filtered;
        reqFuzzy = Boolean(reqRes && reqRes.fuzzyUsed);
        var reqInp = document.getElementById('vrSearchInp');
        if (reqInp && typeof VS.announce === 'function') VS.announce(reqInp, reqRes);
      } catch (_) {}
    }

    filtered.sort(function (a, b) {
      if (a.status === 'PENDENTE' && b.status === 'PENDENTE') {
        var dw = (prioWeight[normalizePrioKey(b.urgency)] || 2) - (prioWeight[normalizePrioKey(a.urgency)] || 2);
        if (dw !== 0) return dw;
      }
      return new Date(b.created_at || 0).getTime() - new Date(a.created_at || 0).getTime();
    });

    if (!filtered.length) {
      cont.innerHTML = '<div class="p-8 text-center text-xs text-slate-400">Nenhuma solicitação encontrada com os filtros atuais.</div>';
      return;
    }

    var instByCode = Object.create(null);
    var instList = (window.VoithDB && VoithDB.state && VoithDB.state.instruments) || [];
    for (var ii = 0; ii < instList.length; ii++) {
      var ic = String(instList[ii].code || '').trim().toUpperCase();
      if (ic && !instByCode[ic]) instByCode[ic] = instList[ii];
    }
    var findInstCached = function (req) {
      var code = String(req.instrument_code || '').trim().toUpperCase();
      if (!code && req.instrument_name) {
        var m = String(req.instrument_name).match(/^([A-Z]{1,4}\d{3,8})/i);
        if (m) code = m[1].toUpperCase();
      }
      return code ? (instByCode[code] || null) : null;
    };

    cont.innerHTML = (reqFuzzy ? '<div class="px-1 pb-1 text-[10.5px] font-bold text-amber-600 dark:text-amber-400">≈ Correspondência aproximada para "' + escHtml(rawReqQ) + '"</div>' : '') + filtered.map(function (req) {
      var dt = req.created_at ? new Date(req.created_at).toLocaleString('pt-BR') : '-';
      var pKey = normalizePrioKey(req.urgency);
      var pLbl = getPrioLabel(req.urgency);
      var isDelivered = req.status === 'ENTREGUE';
      var stCls = isDelivered ? 'bg-emerald-100 dark:bg-emerald-500/20 text-emerald-700 dark:text-emerald-300'
        : (req.status === 'SEPARADO' ? 'bg-sky-100 dark:bg-sky-500/20 text-sky-700 dark:text-sky-300'
        : (req.status === 'RECUSADO' ? 'bg-rose-100 dark:bg-rose-500/20 text-rose-700 dark:text-rose-300'
        : 'bg-amber-100 dark:bg-amber-500/20 text-amber-800 dark:text-amber-300'));

      var matchedInst = findInstCached(req);
      var instInCustody = matchedInst && Boolean(String(matchedInst.custodyHolder || '').trim());
      var actionsHtml = isDelivered
        ? (matchedInst
            ? '<button type="button" onclick="' + (instInCustody ? ('openCustodyItemDetail(' + matchedInst.id + ')') : ('openInspectorModal(' + matchedInst.id + ')')) + '" class="px-3 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-bold cursor-pointer inline-flex items-center gap-1.5">' + (instInCustody ? 'Ver Cautela Ativa (' + escHtml(matchedInst.code) + ')' : 'Abrir Ficha (' + escHtml(matchedInst.code) + ')') + '</button>'
            : '<span class="text-[11px] font-bold text-emerald-700 dark:text-emerald-400">Solicitação entregue</span>')
        : '<button type="button" onclick="window.VoithRequests.approveAndCustody(' + req.id + ')" class="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-extrabold cursor-pointer inline-flex items-center gap-1.5 shadow"><svg class="vp-ico text-[11px]" aria-hidden="true"><use href="#i-handshake"/></svg><span>Aprovar &amp; Abrir Cautela</span></button>' +
          '<button type="button" onclick="window.VoithRequests.setStatus(' + req.id + ', \'SEPARADO\')" class="px-2.5 py-1.5 rounded-lg bg-sky-50 dark:bg-sky-500/15 border border-sky-200 dark:border-sky-400/30 text-sky-700 dark:text-sky-300 font-bold cursor-pointer">Em Separação</button>' +
          '<button type="button" onclick="window.VoithRequests.setStatus(' + req.id + ', \'RECUSADO\')" class="px-2.5 py-1.5 rounded-lg bg-rose-50 dark:bg-rose-500/15 border border-rose-200 dark:border-rose-400/30 text-rose-700 dark:text-rose-300 font-bold cursor-pointer">Recusar</button>';

      return '<div class="vp-req-card vp-req-st-' + escHtml(req.status) + ' p-4 rounded-xl bg-[#F7F9FC] dark:bg-[#0D1D34] border border-[#DCE4EE] dark:border-[#172E4E] space-y-2.5 text-xs">' +
        '<div class="flex flex-wrap items-center justify-between gap-2"><div class="flex flex-wrap items-center gap-2"><span class="font-mono font-extrabold text-[#004C97] dark:text-[#00A8E8]">' + escHtml(req.protocol) + '</span><span class="font-bold text-sm">' + escHtml(req.requester_name) + '</span>' + (req.requester_badge ? '<span class="font-mono text-[11px] text-slate-500 dark:text-slate-400">(Matr. ' + escHtml(req.requester_badge) + ')</span>' : '') + '</div><div class="flex flex-wrap items-center gap-1.5"><span class="vp-prio-badge vp-prio-' + pKey + '">' + escHtml(pLbl) + '</span><span class="px-2 py-0.5 rounded-full text-[10px] font-extrabold uppercase ' + stCls + '">' + escHtml(req.status) + '</span><span class="font-mono text-[10px] text-slate-400">' + escHtml(dt) + '</span></div></div>' +
        '<div class="flex flex-wrap items-center gap-2"><div class="font-extrabold text-sm text-slate-900 dark:text-white">' + escHtml(req.instrument_name) + '</div>' + (req.instrument_code ? '<span class="font-mono text-[10px] font-extrabold px-2 py-0.5 rounded bg-sky-50 dark:bg-sky-500/15 text-[#004C97] dark:text-[#00A8E8] border border-sky-200 dark:border-sky-400/30">Código: ' + escHtml(req.instrument_code) + '</span>' : '') + '</div>' +
        '<div class="vp-req-meta text-slate-600 dark:text-slate-300"><span class="vp-req-meta-chip"><strong>Medidas:</strong> ' + escHtml(req.measurement_range) + '</span><span class="vp-req-meta-chip"><strong>Área:</strong> ' + escHtml(req.area_sector) + '</span></div>' +
        '<div class="text-slate-600 dark:text-slate-300"><strong>Motivo:</strong> ' + escHtml(req.reason) + '</div>' +
        (req.quality_notes ? '<div class="px-2.5 py-1.5 rounded-lg bg-emerald-50 dark:bg-emerald-500/15 border border-emerald-200 dark:border-emerald-400/30 text-emerald-800 dark:text-emerald-300 font-semibold text-[11px]">✓ ' + escHtml(req.quality_notes) + '</div>' : '') +
        '<div class="flex flex-wrap items-center gap-1.5 pt-2 border-t border-[#DCE4EE] dark:border-[#172E4E]">' + actionsHtml + '<div class="ml-auto flex items-center gap-1.5">' + (allowDel ? '<button type="button" onclick="window.VoithRequests.confirmDelete(' + req.id + ')" class="px-2.5 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-700 text-white font-bold cursor-pointer inline-flex items-center gap-1" title="Excluir solicitação permanentemente"><svg class="vp-ico text-[11px]" aria-hidden="true"><use href="#i-trash"/></svg><span>Excluir</span></button>' : '') + '</div></div>' +
      '</div>';
    }).join('');
  }

  async function updateStatus(id, newStatus) {
    if (!canAccessRequestsPanel()) return;
    if (window.VoithUpgrade && typeof window.VoithUpgrade.hasPerm === 'function' && !window.VoithUpgrade.hasPerm('approve')) {
      showToast('Seu cargo não tem permissão para alterar status de solicitações.', 'warn');
      return;
    }
    try {
      await manageRequestCloud('update', id, { status: newStatus });
      showToast('Status atualizado para ' + newStatus + '.', 'ok');
      await loadRequests(false);
    } catch (err) {
      showToast('Erro ao atualizar: ' + err.message, 'err');
    }
  }

  async function deleteRequestById(id) {
    if (!canDeleteRequests()) {
      showToast('Seu nível de hierarquia não permite excluir solicitações.', 'warn');
      return;
    }
    try {
      await manageRequestCloud('delete', id, null);
      _reqItems = _reqItems.filter(function (x) { return Number(x.id) !== Number(id); });
      updatePendingBadge();
      renderRequests();
      showToast('Solicitação excluída permanentemente.', 'ok');
    } catch (err) {
      showToast('Erro ao excluir: ' + err.message, 'err');
    }
  }

  function confirmDeleteRequest(id) {
    var req = _reqItems.find(function (x) { return Number(x.id) === Number(id); });
    var label = req ? (req.protocol + ' (' + req.instrument_name + ' — ' + req.requester_name + ')') : ('#' + id);
    if (typeof window.openConfirmModal === 'function') {
      window.openConfirmModal('Excluir Solicitação', 'Deseja excluir permanentemente a solicitação ' + label + '? Esta ação não pode ser desfeita.', function () { deleteRequestById(id); });
    } else {
      deleteRequestById(id);
    }
  }

  function getQrSrc() {
    try {
      if (window.VoithCodes && typeof window.VoithCodes.qrDataUrl === 'function') {
        return window.VoithCodes.qrDataUrl(PUBLIC_QR_URL, 920, 'H') || '';
      }
    } catch (e) {}
    return '';
  }
  function getQrFallbackSrc() {
    try {
      if (window.VoithCodes && typeof window.VoithCodes.qrSvg === 'function') {
        return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(window.VoithCodes.qrSvg(PUBLIC_QR_URL, {
          ecc: 'H', margin: 6, size: 460, title: 'QR Code Solicitação de Instrumentos'
        }));
      }
    } catch (e) {}
    return '';
  }

  function openQrPosterModal() {
    var m = document.getElementById('qrPosterModal');
    var img = document.getElementById('vrModalQrImg');
    if (img) {
      var fb = getQrFallbackSrc();
      img.onerror = function () { if (fb && img.src !== fb) img.src = fb; };
      img.src = getQrSrc() || fb;
    }
    if (m) m.classList.remove('hidden');
  }

  function closeQrPosterModal() { var m = document.getElementById('qrPosterModal'); if (m) m.classList.add('hidden'); }

  function printQrPoster() {
    var w = window.open('', '_blank', 'width=820,height=960');
    if (!w) { window.print(); return; }
    var fbUrl = getQrFallbackSrc();
    var qrUrl = getQrSrc() || fbUrl;
    var cssText = 'body{font-family:Segoe UI,Arial,sans-serif;margin:0;padding:36px;background:#fff;color:#0F172A;display:flex;align-items:center;justify-content:center;min-height:100vh;box-sizing:border-box}.poster{width:100%;max-width:640px;border:3px solid #001833;border-radius:24px;padding:44px 36px;text-align:center}.kicker{font-size:13px;font-weight:800;letter-spacing:0.18em;color:#004C97;text-transform:uppercase;margin-bottom:14px}h1{font-size:34px;font-weight:800;color:#001833;margin:0 0 14px;line-height:1.15}p{font-size:16px;color:#475569;margin:0 auto 28px;max-width:460px;line-height:1.5}.frame{display:inline-block;padding:18px;border:4px solid #001833;border-radius:22px;background:#fff}.frame img{display:block;width:320px;height:320px}.no-p{margin-top:26px}.btn{padding:10px 22px;background:#004C97;color:#fff;border:none;border-radius:10px;font-size:14px;font-weight:700;cursor:pointer}@media print{.no-p{display:none}body{padding:0;min-height:auto}}';
    w.document.write('<!DOCTYPE html><html lang="pt-BR"><head><meta charset="UTF-8"><title>Solicitação de Instrumentos — Voith Turbo</title><style>' + cssText + '</style></head><body><div class="poster"><div class="kicker">VOITH TURBO BRASIL • QUALIDADE &amp; METROLOGIA</div><h1>Solicitação de Instrumentos</h1><p>Aponte a câmera do celular para o QR Code abaixo e informe o <strong>instrumento</strong>, as <strong>medidas</strong>, sua <strong>área</strong> e o <strong>motivo</strong>.</p><div class="frame"><img id="pQrImg" src="' + qrUrl + '" alt="QR Code Solicitação de Instrumentos"></div><div class="no-p"><button class="btn" onclick="window.print()">Imprimir / Salvar PDF</button></div></div></body></html>');
    w.document.close();
    var pImg = w.document.getElementById('pQrImg');
    if (pImg) pImg.onerror = function () { if (fbUrl && pImg.src !== fbUrl) pImg.src = fbUrl; };
  }

  /* ==================== HOOKS LIMPOS ==================== */
  document.addEventListener('click', function (e) {
    var btn = e.target && e.target.closest ? e.target.closest('#admTabRbac') : null;
    if (!btn) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    if (typeof window.setAdminTab === 'function') window.setAdminTab('rbac');
  }, true);

  window.addEventListener('keydown', function (e) {
    if (e.key === 'Escape') { closeApproveModal(); closeNewRequestModal(); closeQrPosterModal(); }
  });

  var _origSetAdminTab = window.setAdminTab;
  window.setAdminTab = function (tab) {
    ensureRbacAdminTab();
    if (typeof _origSetAdminTab === 'function') _origSetAdminTab(tab);
    var rbacBtn = document.getElementById('admTabRbac');
    var rbacPane = document.getElementById('admPaneRbac');
    var isRbac = tab === 'rbac';
    if (rbacPane) rbacPane.classList.toggle('hidden', !isRbac);
    if (rbacBtn) {
      rbacBtn.className = isRbac
        ? 'px-3.5 py-2 rounded-t-lg font-extrabold bg-white dark:bg-[#091527] text-[#004C97] dark:text-[#00A8E8] border-t border-l border-r border-[#DCE4EE] dark:border-[#172E4E] cursor-pointer'
        : 'px-3.5 py-2 rounded-t-lg font-bold text-amber-600 dark:text-amber-300 hover:underline cursor-pointer';
    }
    if (isRbac) {
      syncPolicyControls();
      loadSettingsFromCloud().then(function () { loadAdminHierarchyUsers(); });
    }
  };

  var _origOpenResetPass = window.openResetPassModal;
  window.openResetPassModal = function (username) {
    if (typeof _origOpenResetPass === 'function') _origOpenResetPass(username);
    var m = document.getElementById('resetPassModal');
    if (m) { document.body.appendChild(m); m.style.zIndex = '2147483640'; }
  };

  var _origOpenConfirm = window.openConfirmModal;
  window.openConfirmModal = function (title, msg, onConfirm) {
    if (typeof _origOpenConfirm === 'function') _origOpenConfirm(title, msg, onConfirm);
    var m = document.getElementById('confirmModal');
    if (m) { document.body.appendChild(m); m.style.zIndex = '2147483642'; }
  };

  var _origNavigateTo = window.navigateTo;
  window.navigateTo = function (view, fromBack) {
    if (view === 'requests') {
      if (!canAccessRequestsPanel()) {
        if (!window.VoithDB || !VoithDB.isEditor()) {
          if (typeof openLoginModal === 'function') openLoginModal();
          return;
        }
        showToast('Acesso restrito ao nível de hierarquia autorizado.', 'warn');
        if (typeof _origNavigateTo === 'function') _origNavigateTo('command', fromBack);
        return;
      }
      VoithDB.state.view = 'requests';
      if (!fromBack && typeof pushVoithBackGuard === 'function') pushVoithBackGuard('view-requests', false);
      ['command', 'inventory', 'custody', 'lab', 'requests'].forEach(function (v) {
        var el = document.getElementById('view-' + v);
        if (el) el.setAttribute('data-hidden', v === 'requests' ? 'false' : 'true');
      });
      document.querySelectorAll('[data-nav]').forEach(function (b) { b.classList.toggle('is-active', b.dataset.nav === 'requests'); });
      var tEl = document.getElementById('topbarViewTitle');
      var sEl = document.getElementById('topbarViewSub');
      if (tEl) tEl.textContent = 'Solicitações';
      if (sEl) sEl.textContent = 'Pedidos de instrumentos via QR Code e abertura automática de cautela';
      loadSettingsFromCloud();
      loadRequests(false);
      return;
    }
    var reqSec = document.getElementById('view-requests');
    if (reqSec) reqSec.setAttribute('data-hidden', 'true');
    if (typeof _origNavigateTo === 'function') _origNavigateTo(view, fromBack);
  };

  var _origApplyAuth = window.applyAuthBodyClasses;
  window.applyAuthBodyClasses = function () {
    if (typeof _origApplyAuth === 'function') _origApplyAuth();
    syncRequestsNavVisibility();
    syncSidebarUserRole();
    loadSettingsFromCloud();
    if (window.VoithUpgrade && typeof window.VoithUpgrade.loadSessionProfile === 'function') {
      window.VoithUpgrade.loadSessionProfile();
    }
  };

  window.loadAdminUsersList = async function () {
    var tb = document.getElementById('auTbody');
    if (!tb) return;
    tb.innerHTML = '<tr><td colspan="4" class="p-4 text-center text-slate-400">Carregando usuários...</td></tr>';
    var results = await Promise.all([loadSettingsFromCloud(), VoithCloud.callRpc({ action: 'list_users' }, false)]);
    var r = results[1];
    if (!r || !r.ok) {
      tb.innerHTML = '<tr><td colspan="4" class="p-4 text-rose-600">' + escHtml((r && r.error) || 'Erro') + '</td></tr>';
      return;
    }
    var hMap = getUserHierarchies();
    tb.innerHTML = (r.users || []).map(function (u) {
      var uname = String(u.username || '').trim().toLowerCase();
      var isRootAdmin = u.role === 'ADMIN' || uname === 'pablo';
      var roleHtml = isRootAdmin
        ? '<span class="px-2 py-0.5 rounded font-extrabold text-[10px] bg-amber-100 dark:bg-amber-500/20 text-amber-800 dark:text-amber-300">ADMIN (N100)</span>'
        : (function () {
            var tier = getTierMeta((hMap[uname] && typeof hMap[uname].level === 'number') ? hMap[uname].level : 50);
            return '<span class="inline-flex items-center px-2 py-0.5 rounded font-extrabold text-[10px]" style="background:' + tier.bg + ';color:' + tier.fg + ';border:1px solid ' + tier.bd + '" title="' + escHtml(tier.label) + '">N' + tier.level + ' • ' + escHtml(tier.code) + '</span>';
          })();
      return '<tr><td class="p-3 font-mono font-bold text-[#004C97] dark:text-[#00A8E8]">' + escHtml(u.username) + '</td><td class="p-3 font-semibold">' + escHtml(u.displayName) + '</td><td class="p-3">' + roleHtml + '</td><td class="p-3 text-center">' +
        (u.username !== 'pablo'
          ? '<button type="button" onclick="openResetPassModal(' + JSON.stringify(u.username).replace(/"/g, '&quot;') + ')" class="px-2 py-1 rounded bg-amber-100 text-amber-800 font-bold mr-1 cursor-pointer">Senha</button><button type="button" onclick="deleteAdminUser(' + JSON.stringify(u.username).replace(/"/g, '&quot;') + ')" class="px-2 py-1 rounded bg-rose-100 text-rose-700 font-bold cursor-pointer">Excluir</button>'
          : '<span class="text-slate-400">Protegido</span>') +
      '</td></tr>';
    }).join('');
  };

  window.VoithRequests = {
    __v2: true,
    load: loadRequests,
    reloadSettings: loadSettingsFromCloud,
    render: renderRequests,
    setStatus: updateStatus,
    openNewRequestModal: openNewRequestModal,
    closeNewRequestModal: closeNewRequestModal,
    setNewReqUrgency: setNewReqUrgency,
    submitNewRequestModal: submitNewRequestModal,
    fillNewReqMe: fillNewReqMe,
    onNewReqInstInput: onNewReqInstInput,
    onNewReqFilterInput: onNewReqFilterInput,
    pickNewReqInst: pickNewReqInst,
    clearNewReqInst: clearNewReqInst,
    approveAndCustody: handleApproveClick,
    closeApproveModal: closeApproveModal,
    filterApproveList: renderApprovePickerList,
    pickApproveInst: pickApproveInst,
    submitApproveModal: submitApproveModal,
    confirmDelete: confirmDeleteRequest,
    openQrPosterModal: openQrPosterModal,
    closeQrPosterModal: closeQrPosterModal,
    printQrPoster: printQrPoster,
    loadHierarchyUsers: loadAdminHierarchyUsers,
    saveUserHierarchies: saveUserHierarchiesFromUI,
    onUserHierSelectChange: function (sel) {
      var u = sel.getAttribute('data-hier-user');
      var tier = getTierMeta(parseInt(sel.value, 10) || 50);
      var badge = document.querySelector('[data-hier-badge="' + u + '"]');
      var av = document.querySelector('[data-hier-av="' + u + '"]');
      if (badge) { badge.textContent = 'N' + tier.level + ' • ' + tier.code; badge.style.background = tier.bg; badge.style.color = tier.fg; badge.style.borderColor = tier.bd; }
      if (av) av.style.background = tier.av;
      var hint = document.getElementById('vrHierUnsavedHint');
      if (hint) hint.textContent = 'Alteração pendente — clique em "Salvar Hierarquias na Nuvem".';
    },
    onPolicyModeChange: function () {
      var sel = document.getElementById('reqPolicyModeSel');
      var inp = document.getElementById('reqPolicyLoginsInp');
      if (sel && inp) {
        inp.placeholder = sel.value === 'CUSTOM_LOGINS' ? 'Obrigatório: logins autorizados (ex: julio, lucas)' : 'Ex: julio, lucas (separados por vírgula)';
      }
    },
    savePolicyFromUI: function () {
      if (!VoithDB.isAdmin()) return;
      var mode = (document.getElementById('reqPolicyModeSel') || {}).value || 'EDITOR_ADMIN';
      var delLvl = parseInt((document.getElementById('reqPolicyDelSel') || {}).value, 10);
      if (isNaN(delLvl)) delLvl = 70;
      var rawLogins = ((document.getElementById('reqPolicyLoginsInp') || {}).value || '').split(/[,;\s]+/).map(function (s) { return s.trim().toLowerCase(); }).filter(Boolean);
      saveAccessPolicyToCloud({ mode: mode, allowedLogins: rawLogins, deleteMinLevel: delLvl });
    }
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', injectRequestsUI);
  else injectRequestsUI();

  // Polling de fallback: só roda se o Realtime WebSocket NÃO estiver conectado
  setInterval(function () {
    if (document.hidden) return;
    if (window.VoithRealtime && window.VoithRealtime.isConnected()) return;
    loadSettingsFromCloud();
    if (canAccessRequestsPanel()) loadRequests(false);
  }, 45000);
})();
