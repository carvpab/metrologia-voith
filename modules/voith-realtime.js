/* ============================================================================
 * VOITH TURBO — SUPABASE REALTIME ENGINE (v1.0)
 * - WebSocket nativo (<200ms de propagação entre PC e celular, zero CDN)
 * - Fallback automático para polling caso o WebSocket caia
 * ============================================================================ */
(function () {
  'use strict';
  if (window.VoithRealtime) return;

  var _ws = null;
  var _connected = false;
  var _ref = 0;
  var _hbTimer = null;
  var _reconnectTimer = null;
  var _retryMs = 2000;
  var _timers = { state: null, requests: null, settings: null };

  function getWsUrl() {
    var cfg = window.VOITH_CONFIG || {};
    if (cfg.REALTIME === false || !cfg.SUPABASE_URL || !cfg.SUPABASE_KEY) return '';
    var base = String(cfg.SUPABASE_URL).replace(/\/+$/, '').replace(/^https:/i, 'wss:').replace(/^http:/i, 'ws:');
    return base + '/realtime/v1/websocket?apikey=' + encodeURIComponent(cfg.SUPABASE_KEY) + '&vsn=1.0.0';
  }

  function sendJson(obj) {
    if (!_ws || _ws.readyState !== 1) return;
    try { _ws.send(JSON.stringify(obj)); } catch (e) {}
  }

  function stopHeartbeat() {
    if (_hbTimer) { clearInterval(_hbTimer); _hbTimer = null; }
  }

  function startHeartbeat() {
    stopHeartbeat();
    _hbTimer = setInterval(function () {
      if (document.hidden) return;
      sendJson({ topic: 'phoenix', event: 'heartbeat', payload: {}, ref: String(++_ref) });
    }, 25000);
  }

  function scheduleSync(kind) {
    if (document.hidden) return;
    clearTimeout(_timers[kind]);
    _timers[kind] = setTimeout(function () {
      if (kind === 'requests') {
        if (window.VoithRequests && typeof window.VoithRequests.load === 'function') {
          window.VoithRequests.load(false);
        }
      } else if (kind === 'settings') {
        if (window.VoithRequests && typeof window.VoithRequests.reloadSettings === 'function') {
          window.VoithRequests.reloadSettings();
        }
        if (window.VoithUpgrade && typeof window.VoithUpgrade.reloadRbac === 'function') {
          window.VoithUpgrade.reloadRbac();
        }
      } else {
        if (window.VoithCloud && typeof window.VoithCloud.loadState === 'function' && !(window.VoithDB && VoithDB.state.pendingConflict)) {
          window.VoithCloud.loadState(false, true);
        }
      }
    }, 320);
  }

  function handleMessage(ev) {
    var msg;
    try { msg = JSON.parse(ev.data); } catch (e) { return; }
    if (!msg) return;

    if (msg.event === 'phx_reply' && msg.topic === 'realtime:public' && msg.payload && msg.payload.status === 'ok') {
      _connected = true;
      _retryMs = 2000;
      if (window.VoithCloud && window.VoithDB) {
        VoithCloud.setCloudPill('Supabase SQL v' + VoithDB.state.apiVersion + ' • Realtime WS', 'ok');
      }
      return;
    }

    if (msg.event === 'postgres_changes' || msg.event === 'INSERT' || msg.event === 'UPDATE' || msg.event === 'DELETE') {
      var data = (msg.payload && msg.payload.data) || msg.payload || {};
      var tbl = String(data.table || '').toLowerCase();
      if (tbl === 'voith_instrument_requests') scheduleSync('requests');
      else if (tbl === 'voith_panel_settings') scheduleSync('settings');
      else if (tbl) scheduleSync('state');
    }
  }

  function scheduleReconnect() {
    if (_reconnectTimer || document.hidden || navigator.onLine === false) return;
    _reconnectTimer = setTimeout(function () {
      _reconnectTimer = null;
      connect();
    }, _retryMs);
    _retryMs = Math.min(30000, _retryMs * 2);
  }

  function disconnect() {
    _connected = false;
    stopHeartbeat();
    if (_reconnectTimer) { clearTimeout(_reconnectTimer); _reconnectTimer = null; }
    if (_ws) {
      try { _ws.onclose = null; _ws.onerror = null; _ws.close(); } catch (e) {}
      _ws = null;
    }
  }

  function connect() {
    var url = getWsUrl();
    if (!url || typeof WebSocket !== 'function' || navigator.onLine === false) return;
    if (_ws && (_ws.readyState === 0 || _ws.readyState === 1)) return;

    try {
      _ws = new WebSocket(url);
      _ws.onopen = function () {
        sendJson({
          topic: 'realtime:public',
          event: 'phx_join',
          payload: {
            config: {
              broadcast: { self: false },
              presence: { key: '' },
              postgres_changes: [{ event: '*', schema: 'public' }]
            }
          },
          ref: String(++_ref)
        });
        startHeartbeat();
      };
      _ws.onmessage = handleMessage;
      _ws.onerror = function () { _connected = false; };
      _ws.onclose = function () {
        _connected = false;
        stopHeartbeat();
        _ws = null;
        scheduleReconnect();
      };
    } catch (e) {
      _connected = false;
      scheduleReconnect();
    }
  }

  function bootRealtime() {
    var hiddenAt = 0;
    connect();
    window.addEventListener('online', function () { _retryMs = 2000; connect(); });
    window.addEventListener('offline', disconnect);
    document.addEventListener('visibilitychange', function () {
      if (document.hidden) { hiddenAt = Date.now(); return; }
      if (!_connected) { _retryMs = 2000; connect(); return; }
      // Ao voltar de um período oculto, ressincroniza o que pode ter sido perdido.
      if (hiddenAt && (Date.now() - hiddenAt) > 30000) {
        scheduleSync('requests');
        scheduleSync('settings');
        scheduleSync('state');
      }
      hiddenAt = 0;
    });
  }

  window.VoithRealtime = {
    isConnected: function () { return _connected; },
    reconnect: function () { disconnect(); _retryMs = 2000; connect(); }
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', bootRealtime);
  else bootRealtime();
})();
