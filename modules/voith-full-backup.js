/* ============================================================================
 * VOITH TURBO — FULL SYSTEM BACKUP VAULT (v1.0)
 * - Gatilho oculto (Exclusivo Admin):
 *   1) 5 cliques no texto "Turbo Precision Metrology OS — Industrial Cockpit" (rodapé)
 *   2) Atalho Ctrl + Shift + Alt + B
 * - Empacota em 1 único .ZIP: Código-fonte (GitHub) + Dados completos (Supabase)
 * ============================================================================ */
(function () {
  'use strict';
  if (window.VoithFullBackup) return;

  var REPO = 'carvpab/metrologia-voith';
  var BRANCH = 'main';
  var MAX_FILE_BYTES = 5 * 1024 * 1024; // pula binários > 5 MB (.apk/.exe)
  var _running = false;
  var _taps = 0;
  var _tapTimer = null;

  /* -------------------- GERADOR ZIP PURO (ZERO DEPENDÊNCIAS) -------------------- */
  var crcTable = new Uint32Array(256);
  for (var i = 0; i < 256; i++) {
    var c = i;
    for (var k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
    crcTable[i] = c >>> 0;
  }

  function crc32(bytes) {
    var c = 0xFFFFFFFF;
    for (var j = 0; j < bytes.length; j++) {
      c = crcTable[(c ^ bytes[j]) & 0xFF] ^ (c >>> 8);
    }
    return (c ^ 0xFFFFFFFF) >>> 0;
  }

  function buildZipBlob(files) {
    var enc = new TextEncoder();
    var now = new Date();
    var dosTime = ((now.getHours() & 0x1F) << 11) | ((now.getMinutes() & 0x3F) << 5) | ((now.getSeconds() >> 1) & 0x1F);
    var dosDate = (((Math.max(1980, now.getFullYear()) - 1980) & 0x7F) << 9) | (((now.getMonth() + 1) & 0x0F) << 5) | (now.getDate() & 0x1F);

    var localParts = [];
    var cdParts = [];
    var offset = 0;

    for (var idx = 0; idx < files.length; idx++) {
      var f = files[idx];
      var nameBytes = enc.encode(String(f.name || 'arquivo.txt').replace(/^\/+/, ''));
      var dataBytes = f.bytes instanceof Uint8Array ? f.bytes : enc.encode(String(f.text || ''));
      var crc = crc32(dataBytes);
      var size = dataBytes.length;

      // Local File Header (30 bytes + nome)
      var lh = new Uint8Array(30 + nameBytes.length);
      var lv = new DataView(lh.buffer);
      lv.setUint32(0, 0x04034b50, true);
      lv.setUint16(4, 20, true);
      lv.setUint16(6, 0x0800, true); // UTF-8
      lv.setUint16(8, 0, true);      // STORE (sem compressão)
      lv.setUint16(10, dosTime, true);
      lv.setUint16(12, dosDate, true);
      lv.setUint32(14, crc, true);
      lv.setUint32(18, size, true);
      lv.setUint32(22, size, true);
      lv.setUint16(26, nameBytes.length, true);
      lv.setUint16(28, 0, true);
      lh.set(nameBytes, 30);

      localParts.push(lh, dataBytes);

      // Central Directory Header (46 bytes + nome)
      var ch = new Uint8Array(46 + nameBytes.length);
      var cv = new DataView(ch.buffer);
      cv.setUint32(0, 0x02014b50, true);
      cv.setUint16(4, 20, true);
      cv.setUint16(6, 20, true);
      cv.setUint16(8, 0x0800, true);
      cv.setUint16(10, 0, true);
      cv.setUint16(12, dosTime, true);
      cv.setUint16(14, dosDate, true);
      cv.setUint32(16, crc, true);
      cv.setUint32(20, size, true);
      cv.setUint32(24, size, true);
      cv.setUint16(28, nameBytes.length, true);
      cv.setUint16(30, 0, true);
      cv.setUint16(32, 0, true);
      cv.setUint16(34, 0, true);
      cv.setUint16(36, 0, true);
      cv.setUint32(38, 0, true);
      cv.setUint32(42, offset, true);
      ch.set(nameBytes, 46);

      cdParts.push(ch);
      offset += lh.length + size;
    }

    var cdSize = cdParts.reduce(function (sum, part) { return sum + part.length; }, 0);
    var eocd = new Uint8Array(22);
    var ev = new DataView(eocd.buffer);
    ev.setUint32(0, 0x06054b50, true);
    ev.setUint16(4, 0, true);
    ev.setUint16(6, 0, true);
    ev.setUint16(8, files.length, true);
    ev.setUint16(10, files.length, true);
    ev.setUint32(12, cdSize, true);
    ev.setUint32(16, offset, true);
    ev.setUint16(20, 0, true);

    return new Blob(localParts.concat(cdParts, [eocd]), { type: 'application/zip' });
  }

  /* -------------------- INDICADOR DISCRETO DE PROGRESSO -------------------- */
  function setProgressUI(msg, done, isErr) {
    var box = document.getElementById('vp-full-bkp-progress');
    if (!msg) {
      if (box) box.remove();
      return;
    }
    if (!box) {
      box = document.createElement('div');
      box.id = 'vp-full-bkp-progress';
      box.style.cssText = 'position:fixed;bottom:20px;left:20px;z-index:2147483645;padding:10px 15px;border-radius:12px;background:#001833;color:#F8FAFC;border:1px solid #00A8E8;box-shadow:0 16px 40px rgba(0,0,0,0.45);font-family:Inter,system-ui,sans-serif;font-size:12px;font-weight:700;display:flex;align-items:center;gap:9px;max-width:90vw;';
      document.body.appendChild(box);
    }
    if (isErr) {
      box.style.background = '#7F1D1D';
      box.style.borderColor = '#F87171';
    } else if (done) {
      box.style.background = '#064E3B';
      box.style.borderColor = '#34D399';
    }
    box.textContent = msg;
    if (done || isErr) {
      setTimeout(function () { if (box && box.isConnected) box.remove(); }, 4500);
    }
  }

  /* -------------------- COLETA DE DADOS & CÓDIGO -------------------- */
  function getSbHeaders() {
    var cfg = window.VOITH_CONFIG || {};
    var key = String(cfg.SUPABASE_KEY || '');
    var h = { 'Content-Type': 'application/json', 'apikey': key };
    if (key.indexOf('eyJ') === 0) h['Authorization'] = 'Bearer ' + key;
    return h;
  }

  function getSbUrl() {
    var cfg = window.VOITH_CONFIG || {};
    return String(cfg.SUPABASE_URL || 'https://sowiybqammlsiyyqtvyt.supabase.co').replace(/\/+$/, '');
  }

  async function safeRestGet(path) {
    try {
      var r = await fetch(getSbUrl() + path, { headers: getSbHeaders(), cache: 'no-store' });
      if (!r.ok) return { ok: false, status: r.status };
      return { ok: true, data: await r.json() };
    } catch (e) {
      return { ok: false, error: e.message };
    }
  }

  async function safeRpc(payload) {
    try {
      if (!window.VoithCloud || typeof VoithCloud.callRpc !== 'function') return { ok: false };
      return await VoithCloud.callRpc(payload, false);
    } catch (e) {
      return { ok: false, error: e.message };
    }
  }

  function collectLocalStorageMeta() {
    var out = {};
    try {
      for (var i = 0; i < localStorage.length; i++) {
        var k = localStorage.key(i);
        if (!k || k.indexOf('voith') === -1) continue;
        // Não exporta tokens de sessão nem chave API local por segurança
        if (/session|token|gemini_api_key/i.test(k)) continue;
        var raw = localStorage.getItem(k);
        try { out[k] = JSON.parse(raw); } catch (e) { out[k] = raw; }
      }
    } catch (e) {}
    return out;
  }

  async function runFullSystemBackup() {
    if (_running) return;
    if (!window.VoithDB || !VoithDB.isAdmin()) {
      if (typeof showToast === 'function') showToast('Backup completo restrito ao Administrador.', 'warn');
      return;
    }

    _running = true;
    var zipFiles = [];
    var skippedFiles = [];
    var errorsLog = [];

    try {
      setProgressUI('Backup Total: coletando banco de dados no Supabase...');

      // 1. Coleta paralela de todo o banco de dados acessível via RPC + REST
      var dbResults = await Promise.all([
        safeRpc({ action: 'export_full_snapshot' }),
        safeRpc({ action: 'list_users' }),
        safeRpc({ action: 'list_audit', limit: 2000 }),
        safeRpc({ action: 'list_custody_receipts', limit: 2000 }),
        safeRpc({ action: 'list_telemetry', limit: 500 }),
        safeRpc({ action: 'list_domain_events', limit: 500 }),
        safeRestGet('/rest/v1/voith_instrument_requests?select=*&order=created_at.desc&limit=2000'),
        safeRestGet('/rest/v1/voith_panel_settings?select=*')
      ]);

      var snapshot = dbResults[0];
      var usersRes = dbResults[1];
      var auditRes = dbResults[2];
      var receiptsRes = dbResults[3];
      var telRes = dbResults[4];
      var domRes = dbResults[5];
      var reqsRes = dbResults[6];
      var settingsRes = dbResults[7];

      // Estado principal + Snapshot SHA-256
      var mainState = {
        exportedAt: new Date().toISOString(),
        appVersion: (window.VOITH_CONFIG && window.VOITH_CONFIG.APP_VERSION) || '',
        instrumentsData: VoithDB.state.instruments || [],
        calibrationHistory: VoithDB.state.history || [],
        lostInstrumentsData: VoithDB.state.lost || [],
        controlledLists: VoithDB.state.controlledLists || {},
        updatedAt: VoithDB.state.updatedAt || ''
      };
      zipFiles.push({ name: 'banco-de-dados/01-base-principal.json', text: JSON.stringify(mainState, null, 2) });
      if (snapshot && snapshot.ok) {
        zipFiles.push({ name: 'banco-de-dados/02-snapshot-servidor-sha256.json', text: JSON.stringify(snapshot, null, 2) });
      }
      zipFiles.push({ name: 'banco-de-dados/03-usuarios.json', text: JSON.stringify(usersRes, null, 2) });
      zipFiles.push({ name: 'banco-de-dados/04-auditoria-imutavel.json', text: JSON.stringify(auditRes, null, 2) });
      zipFiles.push({ name: 'banco-de-dados/05-comprovantes-cautela-sha256.json', text: JSON.stringify(receiptsRes, null, 2) });
      zipFiles.push({ name: 'banco-de-dados/06-solicitacoes-qr.json', text: JSON.stringify(reqsRes, null, 2) });
      zipFiles.push({ name: 'banco-de-dados/07-hierarquia-e-rbac.json', text: JSON.stringify(settingsRes, null, 2) });
      zipFiles.push({ name: 'banco-de-dados/08-telemetria-e-eventos-erp.json', text: JSON.stringify({ telemetry: telRes, domainEvents: domRes }, null, 2) });
      zipFiles.push({ name: 'banco-de-dados/09-metadados-locais-navegador.json', text: JSON.stringify(collectLocalStorageMeta(), null, 2) });

      // 2. Coleta da árvore completa de código-fonte no GitHub
      setProgressUI('Backup Total: listando arquivos do repositório GitHub...');
      var treeResp = await fetch('https://api.github.com/repos/' + REPO + '/git/trees/' + BRANCH + '?recursive=1', { cache: 'no-store' });
      var blobs = [];
      if (treeResp.ok) {
        var treeJson = await treeResp.json();
        blobs = (treeJson.tree || []).filter(function (n) { return n.type === 'blob' && n.path; });
      } else {
        errorsLog.push('Falha ao listar árvore GitHub (HTTP ' + treeResp.status + '). Usando lista básica.');
        blobs = ['index.html', 'solicitar.html', 'sw.js', 'manifest.json', 'version.json', 'modules/voith-upgrade-suite.js', 'modules/voith-visual-pro.js', 'modules/voith-inventory-pro.js', 'modules/voith-full-backup.js'].map(function (p) {
          return { path: p, size: 0 };
        });
      }

      var rawBase = 'https://raw.githubusercontent.com/' + REPO + '/' + BRANCH + '/';
      var doneCount = 0;

      // Baixa em lotes de 5 arquivos por vez para não sobrecarregar a rede
      for (var i = 0; i < blobs.length; i += 5) {
        var batch = blobs.slice(i, i + 5);
        await Promise.all(batch.map(async function (item) {
          var p = item.path;
          if ((item.size && item.size > MAX_FILE_BYTES) || /\.(apk|exe|msi|zip)$/i.test(p)) {
            skippedFiles.push(p + ' (' + ((item.size || 0) / 1048576).toFixed(2) + ' MB — binário grande ignorado)');
            doneCount++;
            return;
          }
          try {
            var r = await fetch(rawBase + encodeURI(p) + '?t=' + Date.now(), { cache: 'no-store' });
            if (!r.ok) {
              // Fallback mesma origem
              r = await fetch('./' + encodeURI(p) + '?t=' + Date.now(), { cache: 'no-store' });
            }
            if (!r.ok) throw new Error('HTTP ' + r.status);
            var buf = await r.arrayBuffer();
            zipFiles.push({ name: 'codigo/' + p, bytes: new Uint8Array(buf) });
          } catch (err) {
            errorsLog.push('Erro ao baixar ' + p + ': ' + err.message);
          } finally {
            doneCount++;
            setProgressUI('Backup Total: baixando código (' + doneCount + '/' + blobs.length + ')...');
          }
        }));
      }

      // 3. Manifesto e instruções de restauração
      var readme = [
        'VOITH TURBO — BACKUP TOTAL DO SISTEMA (CÓDIGO + BANCO DE DADOS)',
        '================================================================',
        'Data/Hora: ' + new Date().toLocaleString('pt-BR'),
        'Versão do App: ' + ((window.VOITH_CONFIG && window.VOITH_CONFIG.APP_VERSION) || '-'),
        'Repositório: https://github.com/' + REPO + ' (branch: ' + BRANCH + ')',
        'Instrumentos Ativos: ' + (VoithDB.state.instruments || []).length,
        'Histórico Lab: ' + (VoithDB.state.history || []).length,
        'Perdidos: ' + (VoithDB.state.lost || []).length,
        'Total de arquivos no ZIP: ' + (zipFiles.length + 1),
        '',
        'ESTRUTURA DO PACOTE:',
        '- codigo/           -> Todos os arquivos HTML, JS, CSS, PWA, ícones e workflows GitHub Actions.',
        '- banco-de-dados/   -> Dados completos em JSON (frota, usuários, auditoria, comprovantes SHA-256, solicitações QR, hierarquia/RBAC e telemetria).',
        '',
        'ATENÇÃO (ITENS PROTEGIDOS NO SERVIDOR SUPABASE):',
        'Por segurança do navegador, este backup NÃO contém:',
        '1. Código SQL da estrutura das tabelas, políticas RLS e funções RPC (voith_rpc / voith_load_state).',
        '2. Código da Edge Function (voith-ai-proxy) e Secrets (chave Gemini).',
        '3. Hashes de senha dos usuários.',
        'Dica: mantenha uma cópia do seu schema.sql e da Edge Function (sem a chave secreta) em uma pasta supabase/ no repositório para que entrem automaticamente neste ZIP.',
        '',
        skippedFiles.length ? ('ARQUIVOS IGNORADOS (>5 MB ou instaladores):\n- ' + skippedFiles.join('\n- ')) : 'Nenhum arquivo ignorado.',
        errorsLog.length ? ('\nAVISOS DURANTE A COLETA:\n- ' + errorsLog.join('\n- ')) : ''
      ].join('\n');

      zipFiles.push({ name: 'LEIA-ME-BACKUP.txt', text: readme });

      // 4. Gera e dispara download do .ZIP
      setProgressUI('Backup Total: montando arquivo .ZIP...');
      var blob = buildZipBlob(zipFiles);
      var d = new Date();
      var stamp = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0') + '_' + String(d.getHours()).padStart(2, '0') + '-' + String(d.getMinutes()).padStart(2, '0');
      var a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = 'voith-backup-total-' + stamp + '.zip';
      document.body.appendChild(a);
      a.click();
      setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 3000);

      var mb = (blob.size / 1048576).toFixed(2);
      setProgressUI('Backup completo baixado! (' + zipFiles.length + ' arquivos • ' + mb + ' MB)', true, false);
      if (typeof showToast === 'function') {
        showToast('Backup total (.ZIP) gerado com ' + zipFiles.length + ' arquivos!', 'ok');
      }
    } catch (err) {
      setProgressUI('Erro no backup completo: ' + err.message, false, true);
    } finally {
      _running = false;
    }
  }

  /* -------------------- GATILHOS OCULTOS -------------------- */
  function bindHiddenTriggers() {
    // Gatilho 1: 5 cliques no texto "Turbo Precision Metrology OS — Industrial Cockpit" no rodapé
    var footerSpans = document.querySelectorAll('footer span');
    footerSpans.forEach(function (sp) {
      if (sp.textContent && sp.textContent.indexOf('Turbo Precision Metrology OS') !== -1 && !sp.dataset.vpBkpBound) {
        sp.dataset.vpBkpBound = '1';
        sp.style.userSelect = 'none';
        sp.addEventListener('click', function () {
          _taps++;
          clearTimeout(_tapTimer);
          _tapTimer = setTimeout(function () { _taps = 0; }, 1800);
          if (_taps >= 5) {
            _taps = 0;
            runFullSystemBackup();
          }
        });
      }
    });

    // Gatilho 2: Atalho de teclado Ctrl + Shift + Alt + B
    window.addEventListener('keydown', function (e) {
      if (e.ctrlKey && e.shiftKey && e.altKey && String(e.key || '').toLowerCase() === 'b') {
        e.preventDefault();
        runFullSystemBackup();
      }
    });
  }

  window.VoithFullBackup = { run: runFullSystemBackup };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', bindHiddenTriggers);
  else bindHiddenTriggers();
})();
