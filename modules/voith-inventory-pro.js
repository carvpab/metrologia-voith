/* ============================================================================
 * VOITH TURBO — INVENTORY PRO ENGINE (v1.0)
 * - Navegação Split-View (Desktop >= 1200px) com setas ↑ / ↓ e Enter
 * - Tabela Virtualizada (60fps para 100 / Todos os instrumentos)
 * ============================================================================ */
(function () {
  'use strict';
  if (window.VoithInventoryPro) return;

  var SPLIT_KEY = 'voith_inv_split_view_v1';
  var _splitEnabled = (function () {
    try { return localStorage.getItem(SPLIT_KEY) === '1'; } catch (e) { return false; }
  })();
  var _selectedSplitId = null;

  // Estado da virtualização
  var _vItems = [];
  var _vActive = false;
  var _vRowH = 60;
  var _vLastRange = '';
  var _vScrollBound = false;
  var _vRaf = false;

  function injectInventoryProStyles() {
    if (document.getElementById('vp-inv-pro-css')) return;
    var st = document.createElement('style');
    st.id = 'vp-inv-pro-css';
    st.textContent = [
      '.vp-split-shell{display:block;}',
      '@media(min-width:1200px){',
      '  .vp-split-shell.is-split{display:grid;grid-template-columns:minmax(0,1fr) 360px;gap:14px;align-items:start;}',
      '}',
      '#vpSplitPane{background:#F8FAFC;border:1px solid #DCE4EE;border-radius:12px;overflow:hidden;position:sticky;top:0;max-height:70vh;display:flex;flex-direction:column;}',
      'html.dark #vpSplitPane{background:#061121;border-color:#172E4E;}',
      '#vpSplitPane.hidden{display:none!important;}',
      'tr.vp-row-selected{background:rgba(0,168,232,0.13)!important;box-shadow:inset 3px 0 0 #004C97;}',
      'html.dark tr.vp-row-selected{background:rgba(0,168,232,0.18)!important;box-shadow:inset 3px 0 0 #00A8E8;}',
      '#vpSplitToggleBtn{display:none;}',
      '@media(min-width:1200px){#vpSplitToggleBtn{display:inline-flex;}}'
    ].join('\n');
    (document.head || document.documentElement).appendChild(st);
  }

  function isDesktopSplitAllowed() {
    return _splitEnabled && window.innerWidth >= 1200;
  }

  function ensureSplitDOM() {
    var tableWrap = document.getElementById('inventoryTableWrap');
    if (!tableWrap) return;

    // 1. Botão Split-View na barra do Inventário
    var viewBtn = document.getElementById('btnViewToggle');
    if (viewBtn && viewBtn.parentElement && !document.getElementById('vpSplitToggleBtn')) {
      var btn = document.createElement('button');
      btn.id = 'vpSplitToggleBtn';
      btn.type = 'button';
      btn.onclick = toggleSplitView;
      btn.className = 'px-3 py-2 rounded-lg text-xs font-bold border border-[#DCE4EE] dark:border-[#23426B] cursor-pointer transition items-center gap-1.5';
      btn.title = 'Painel lateral fixo com navegação pelas setas ↑ / ↓';
      btn.innerHTML = '<svg class="vp-ico" viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="2"/><line x1="14" y1="3" x2="14" y2="21"/></svg><span>Split-View</span>';
      viewBtn.insertAdjacentElement('afterend', btn);
    }

    // 2. Shell envolvendo #inventoryTableWrap + #vpSplitPane
    if (!document.getElementById('vpSplitShell')) {
      var shell = document.createElement('div');
      shell.id = 'vpSplitShell';
      shell.className = 'vp-split-shell';
      tableWrap.parentNode.insertBefore(shell, tableWrap);
      shell.appendChild(tableWrap);

      var pane = document.createElement('aside');
      pane.id = 'vpSplitPane';
      pane.className = 'hidden';
      shell.appendChild(pane);
    }
    syncSplitToggleUI();
  }

  function syncSplitToggleUI() {
    var btn = document.getElementById('vpSplitToggleBtn');
    var shell = document.getElementById('vpSplitShell');
    var pane = document.getElementById('vpSplitPane');
    var tableWrap = document.getElementById('inventoryTableWrap');
    var tableVisible = tableWrap && !tableWrap.classList.contains('hidden');
    var on = isDesktopSplitAllowed() && tableVisible;

    if (btn) {
      btn.className = _splitEnabled
        ? 'px-3 py-2 rounded-lg text-xs font-extrabold bg-[#004C97] text-white border border-[#004C97] cursor-pointer transition items-center gap-1.5 shadow'
        : 'px-3 py-2 rounded-lg text-xs font-bold bg-[#F3F6FA] dark:bg-[#0D1D34] text-slate-600 dark:text-slate-300 border border-[#DCE4EE] dark:border-[#23426B] hover:border-[#004C97] cursor-pointer transition items-center gap-1.5';
    }
    if (shell) shell.classList.toggle('is-split', on);
    if (pane) pane.classList.toggle('hidden', !on);
  }

  function toggleSplitView() {
    _splitEnabled = !_splitEnabled;
    try { localStorage.setItem(SPLIT_KEY, _splitEnabled ? '1' : '0'); } catch (e) {}
    if (_splitEnabled && VoithDB.state.invViewMode === 'cards') {
      VoithDB.state.invViewMode = 'table';
    }
    if (typeof renderInventoryView === 'function') renderInventoryView();
    if (typeof showToast === 'function') {
      showToast(_splitEnabled ? 'Split-View ativo — use as setas ↑ / ↓ para navegar na tabela.' : 'Split-View desativado.', 'ok');
    }
  }

  function renderSplitPane() {
    var pane = document.getElementById('vpSplitPane');
    if (!pane || !isDesktopSplitAllowed()) return;

    var it = _vItems.find(function (x) { return Number(x.id) === Number(_selectedSplitId); }) || _vItems[0];
    if (!it) {
      pane.innerHTML = '<div class="p-6 text-center text-xs text-slate-400">Nenhum instrumento listado.</div>';
      return;
    }
    _selectedSplitId = it.id;

    var ref = VoithDB.getRefDate();
    var eff = getEffectiveStatus(it, ref);
    var valInfo = getValidityCountdownInfo(it, ref);
    var fam = familyMeta(classifyFamily(it.desc));
    var rangeStr = [it.min, it.max].map(function (v) { return String(v == null ? '' : v).trim(); }).filter(Boolean).join(' ~ ');
    var hasCust = Boolean(String(it.custodyHolder || '').trim());
    var idx = _vItems.findIndex(function (x) { return x.id === it.id; });

    pane.innerHTML =
      '<div class="bg-[#001833] text-white px-4 py-3.5 shrink-0 space-y-1.5">' +
        '<div class="flex items-center justify-between gap-2">' +
          '<span class="font-mono text-xs font-extrabold text-[#00A8E8]">' + escHtml(it.code) + '</span>' +
          '<span class="font-mono text-[10px] text-slate-300">' + (idx + 1) + ' / ' + _vItems.length + ' • ↑↓</span>' +
        '</div>' +
        '<div class="font-display font-bold text-sm leading-snug">' + escHtml(it.desc) + '</div>' +
        '<div class="flex items-center gap-2 pt-0.5">' + getStatusBadgeHtml(eff) + '<span class="text-[10px] text-sky-200 font-semibold">' + escHtml(fam.label) + '</span></div>' +
      '</div>' +
      '<div class="p-4 space-y-3 overflow-y-auto flex-1 text-xs">' +
        '<div class="p-3 rounded-xl bg-white dark:bg-[#091527] border border-[#DCE4EE] dark:border-[#172E4E] space-y-1.5">' +
          '<div class="flex items-center justify-between"><span class="text-[10px] font-bold uppercase text-slate-400">Validade</span><span class="font-mono font-bold ' + valInfo.textCls + '">' + escHtml(valInfo.label) + '</span></div>' +
          '<div class="font-mono text-base font-extrabold">' + escHtml(valInfo.dateBr) + '</div>' +
          '<div class="ck-card-val-track"><div class="ck-val-fill" style="width:' + valInfo.pct + '%;background:' + valInfo.color + '"></div></div>' +
        '</div>' +
        (hasCust
          ? '<div class="p-3 rounded-xl bg-amber-50 dark:bg-amber-500/15 border border-amber-200 dark:border-amber-400/30 space-y-1">' +
              '<div class="text-[10px] font-extrabold uppercase text-amber-800 dark:text-amber-300">Em Cautela Ativa</div>' +
              '<div class="font-bold text-xs">' + escHtml(it.custodyHolder) + '</div>' +
              '<div class="text-[11px] text-slate-600 dark:text-slate-300">Desde: <span class="font-mono">' + escHtml(toBRDateStr(it.custodyDate) || '-') + '</span> • Devolver p/: <strong>' + escHtml(it.custodyReturnTo || it.local || '-') + '</strong></div>' +
            '</div>'
          : '') +
        '<div class="grid grid-cols-2 gap-2.5 p-3 rounded-xl bg-white dark:bg-[#091527] border border-[#DCE4EE] dark:border-[#172E4E]">' +
          '<div><div class="text-[10px] font-bold uppercase text-slate-400">Faixa</div><div class="font-mono font-bold mt-0.5">' + escHtml(rangeStr || '-') + '</div></div>' +
          '<div><div class="text-[10px] font-bold uppercase text-slate-400">C. Custo</div><div class="font-mono font-bold mt-0.5">' + escHtml(it.cc || '-') + '</div></div>' +
          '<div class="col-span-2"><div class="text-[10px] font-bold uppercase text-slate-400">Setor Oficial</div><div class="font-semibold mt-0.5">' + escHtml(it.setor || '-') + '</div></div>' +
          '<div><div class="text-[10px] font-bold uppercase text-slate-400">Localização</div><div class="font-bold mt-0.5 text-[#004C97] dark:text-[#00A8E8]">' + escHtml(it.local || 'Sem local') + '</div></div>' +
          '<div><div class="text-[10px] font-bold uppercase text-slate-400">Responsável</div><div class="font-semibold mt-0.5">' + escHtml(it.resp || '-') + '</div></div>' +
        '</div>' +
        '<div class="p-3 rounded-xl bg-white dark:bg-[#091527] border border-[#DCE4EE] dark:border-[#172E4E]">' +
          '<div class="text-[10px] font-bold uppercase text-slate-400">Observações</div>' +
          '<div class="text-slate-600 dark:text-slate-300 mt-0.5">' + escHtml(it.obs || 'Sem observações registradas.') + '</div>' +
        '</div>' +
      '</div>' +
      '<div class="p-3 bg-white dark:bg-[#091527] border-t border-[#DCE4EE] dark:border-[#172E4E] flex items-center gap-2 shrink-0 text-xs">' +
        '<button type="button" onclick="openInspectorModal(' + it.id + ')" class="flex-1 py-2 rounded-lg bg-[#004C97] hover:bg-[#003A75] text-white font-extrabold cursor-pointer transition">Abrir / Editar (Enter)</button>' +
        '<button type="button" onclick="openCustodyForItem(' + it.id + ')" class="editor-only px-3 py-2 rounded-lg ' + (hasCust ? 'bg-emerald-600 text-white' : 'bg-amber-400 text-slate-950') + ' font-extrabold cursor-pointer transition">' + (hasCust ? 'Devolver' : 'Cautela') + '</button>' +
      '</div>';

    highlightSelectedRow();
  }

  function highlightSelectedRow() {
    var tbody = document.getElementById('inventoryTableBody');
    if (!tbody) return;
    tbody.querySelectorAll('tr[data-vpid]').forEach(function (tr) {
      tr.classList.toggle('vp-row-selected', Number(tr.getAttribute('data-vpid')) === Number(_selectedSplitId));
    });
  }

  /* ==================== VIRTUALIZAÇÃO DE LINHAS (60FPS) ==================== */
  function buildRowHtml(it, ref, st, padCls) {
    var eff = getEffectiveStatus(it, ref);
    var fam = familyMeta(classifyFamily(it.desc));
    var valInfo = getValidityCountdownInfo(it, ref);
    var checked = st.selectedIds.has(it.id);
    var selectedSplit = isDesktopSplitAllowed() && Number(_selectedSplitId) === Number(it.id);
    var rangeStr = [it.min, it.max].filter(Boolean).join(' ~ ');
    var hasCust = Boolean(String(it.custodyHolder || '').trim());
    var shortSec = shortSectorLabel(it.setor);

    return '<tr data-vpid="' + it.id + '" onclick="window.VoithInventoryPro.onRowClick(event,' + it.id + ')" class="ck-inv-row border-b border-[#DCE4EE] dark:border-[#172E4E] hover:bg-[#F3F6FA] dark:hover:bg-[#0D1D34]' +
      (checked ? ' bg-sky-50/70 dark:bg-sky-500/10' : '') +
      (selectedSplit ? ' vp-row-selected' : '') + '">' +
      '<td class="editor-only ' + padCls + ' text-center"><input type="checkbox" ' + (checked ? 'checked' : '') + ' onclick="event.stopPropagation()" onchange="toggleRowSelect(' + it.id + ', this.checked)" class="rounded cursor-pointer"></td>' +
      '<td class="' + padCls + '"><button type="button" onclick="event.stopPropagation(); openInspectorModal(' + it.id + ')" class="font-mono font-extrabold text-[#004C97] dark:text-[#00A8E8] hover:underline cursor-pointer text-left">' + escHtml(it.code) + '</button><div class="text-[10px] text-slate-400 truncate">' + escHtml(it.resp || '-') + '</div></td>' +
      '<td class="' + padCls + '"><div class="flex items-start gap-2"><span class="w-6 h-6 rounded-md flex items-center justify-center shrink-0 text-[11px]" style="background:' + fam.color + '18;color:' + fam.color + '"><svg class="vp-ico" aria-hidden="true"><use href="#' + fam.icon + '"/></svg></span><div class="min-w-0"><button type="button" onclick="event.stopPropagation(); window.VoithInventoryPro.onTitleClick(' + it.id + ')" class="font-bold text-left hover:text-[#004C97] dark:hover:text-[#00A8E8] cursor-pointer">' + escHtml(it.desc) + '</button>' + (rangeStr ? '<div class="font-mono text-[10px] text-slate-400">Faixa: ' + escHtml(rangeStr) + '</div>' : '') + '</div></div></td>' +
      '<td class="' + padCls + '"><span class="ck-chip-sec" title="' + escHtml(it.setor || '-') + '">' + escHtml(shortSec) + '</span></td>' +
      '<td class="' + padCls + '" ondblclick="inlineEditCell(' + it.id + ', \'local\', this)" title="2 cliques para editar local">' +
        (it.local
          ? '<span class="ck-chip-loc"><svg class="vp-ico text-[#004C97] dark:text-[#00A8E8] text-[11px]" aria-hidden="true"><use href="#i-location-dot"/></svg><span class="truncate">' + escHtml(it.local) + '</span></span>'
          : '<span class="text-orange-500 text-[11px] font-semibold">Sem local</span>') +
        (hasCust ? '<div class="inline-flex items-center gap-1 mt-1 px-1.5 py-0.5 rounded bg-amber-100 dark:bg-amber-500/20 text-amber-800 dark:text-amber-300 text-[10px] font-bold"><svg class="vp-ico text-[9px]" aria-hidden="true"><use href="#i-handshake"/></svg>' + escHtml(it.custodyHolder) + '</div>' : '') +
      '</td>' +
      '<td class="' + padCls + '" ondblclick="inlineEditCell(' + it.id + ', \'proxCal\', this)" title="2 cliques para editar validade">' +
        '<div class="font-mono font-bold text-xs leading-tight">' + escHtml(valInfo.dateBr) + '</div>' +
        '<div class="text-[10px] font-semibold mt-0.5 ' + valInfo.textCls + '">' + escHtml(valInfo.label) + '</div>' +
        '<div class="ck-val-track"><div class="ck-val-fill" style="width:' + valInfo.pct + '%;background:' + valInfo.color + '"></div></div>' +
      '</td>' +
      '<td class="' + padCls + '">' + getStatusBadgeHtml(eff) + '</td>' +
      '<td class="' + padCls + ' text-[11px] text-slate-500 max-w-[140px] truncate" ondblclick="inlineEditCell(' + it.id + ', \'obs\', this)" title="' + escHtml(it.obs || '2 cliques para editar') + '">' + escHtml(it.obs || '-') + '</td>' +
      '<td class="' + padCls + ' text-center whitespace-nowrap">' +
        '<button type="button" onclick="event.stopPropagation(); openInspectorModal(' + it.id + ')" class="w-7 h-7 rounded-lg bg-[#F3F6FA] dark:bg-[#132846] hover:bg-[#004C97] hover:text-white text-slate-600 dark:text-slate-300 inline-flex items-center justify-center cursor-pointer mr-1" title="Abrir Ficha Técnica"><svg class="vp-ico text-[11px]" aria-hidden="true"><use href="#i-eye"/></svg></button>' +
        '<button type="button" onclick="event.stopPropagation(); openCustodyForItem(' + it.id + ')" class="editor-only-inline w-7 h-7 rounded-lg ' + (hasCust ? 'bg-emerald-100 text-emerald-700 hover:bg-emerald-600 hover:text-white' : 'bg-amber-100 text-amber-800 hover:bg-amber-400') + ' inline-flex items-center justify-center cursor-pointer" title="' + (hasCust ? 'Devolver Cautela' : 'Registrar Cautela') + '"><svg class="vp-ico text-[11px]" aria-hidden="true"><use href="#i-handshake"/></svg></button>' +
      '</td>' +
    '</tr>';
  }

  function paintVirtualWindow(force) {
    if (!_vActive) return;
    var wrap = document.getElementById('inventoryTableWrap');
    var tbody = document.getElementById('inventoryTableBody');
    if (!wrap || !tbody) return;
    // Não re-renderiza se usuário estiver editando inline
    if (tbody.querySelector('input[type="text"]')) return;

    var total = _vItems.length;
    var viewH = wrap.clientHeight || 560;
    var scrollTop = wrap.scrollTop || 0;
    var overscan = 7;
    var startIdx = Math.max(0, Math.floor(scrollTop / _vRowH) - overscan);
    var visibleCount = Math.ceil(viewH / _vRowH) + overscan * 2;
    var endIdx = Math.min(total, startIdx + visibleCount);

    var rangeKey = startIdx + ':' + endIdx + ':' + _selectedSplitId + ':' + (VoithDB.state.compactTable ? '1' : '0') + ':' + VoithDB.state.selectedIds.size;
    if (!force && rangeKey === _vLastRange) return;
    _vLastRange = rangeKey;

    var st = VoithDB.state;
    var ref = VoithDB.getRefDate();
    var padCls = st.compactTable ? 'py-1.5 px-2.5 text-xs' : 'p-3 text-xs';
    var topH = startIdx * _vRowH;
    var botH = Math.max(0, (total - endIdx) * _vRowH);

    var html = '';
    if (topH > 0) html += '<tr class="vp-vspacer"><td colspan="9" style="height:' + topH + 'px;padding:0;border:0"></td></tr>';
    for (var i = startIdx; i < endIdx; i++) {
      html += buildRowHtml(_vItems[i], ref, st, padCls);
    }
    if (botH > 0) html += '<tr class="vp-vspacer"><td colspan="9" style="height:' + botH + 'px;padding:0;border:0"></td></tr>';
    tbody.innerHTML = html;
  }

  function bindVirtualScrollOnce() {
    if (_vScrollBound) return;
    var wrap = document.getElementById('inventoryTableWrap');
    if (!wrap) return;
    _vScrollBound = true;
    wrap.addEventListener('scroll', function () {
      if (!_vActive || _vRaf) return;
      _vRaf = true;
      requestAnimationFrame(function () {
        _vRaf = false;
        paintVirtualWindow(false);
      });
    }, { passive: true });
  }

  function enhanceInventoryAfterRender() {
    ensureSplitDOM();
    bindVirtualScrollOnce();

    var st = VoithDB.state;
    var all = typeof getFilteredInventory === 'function' ? getFilteredInventory() : [];
    var start = (st.page - 1) * st.pageSize;
    _vItems = all.slice(start, start + st.pageSize);
    _vRowH = st.compactTable ? 44 : 62;

    var tableWrap = document.getElementById('inventoryTableWrap');
    var tbody = document.getElementById('inventoryTableBody');
    var tableVisible = tableWrap && !tableWrap.classList.contains('hidden');

    if (tableVisible && tbody && _vItems.length > 60) {
      _vActive = true;
      _vLastRange = '';
      paintVirtualWindow(true);
    } else {
      _vActive = false;
      // Anexa data-vpid e clique Split-View nas linhas normais
      if (tableVisible && tbody) {
        var rows = tbody.querySelectorAll('tr.ck-inv-row');
        for (var i = 0; i < rows.length && i < _vItems.length; i++) {
          var itemId = _vItems[i].id;
          rows[i].setAttribute('data-vpid', itemId);
          (function (id) {
            rows[i].onclick = function (ev) { window.VoithInventoryPro.onRowClick(ev, id); };
          })(itemId);
        }
      }
    }

    syncSplitToggleUI();
    if (isDesktopSplitAllowed() && tableVisible) {
      if (!_vItems.some(function (x) { return Number(x.id) === Number(_selectedSplitId); })) {
        _selectedSplitId = _vItems[0] ? _vItems[0].id : null;
      }
      renderSplitPane();
    }
  }

  function stepSplitSelection(delta) {
    if (!isDesktopSplitAllowed() || !_vItems.length) return;
    var idx = _vItems.findIndex(function (x) { return Number(x.id) === Number(_selectedSplitId); });
    var next = idx === -1 ? 0 : Math.max(0, Math.min(_vItems.length - 1, idx + delta));
    _selectedSplitId = _vItems[next].id;
    renderSplitPane();

    var wrap = document.getElementById('inventoryTableWrap');
    if (!wrap) return;
    if (_vActive) {
      var targetTop = next * _vRowH;
      if (targetTop < wrap.scrollTop || targetTop + _vRowH > wrap.scrollTop + wrap.clientHeight) {
        wrap.scrollTop = Math.max(0, targetTop - Math.floor(wrap.clientHeight / 3));
      }
      paintVirtualWindow(true);
    } else {
      var tr = document.querySelector('#inventoryTableBody tr[data-vpid="' + _selectedSplitId + '"]');
      if (tr) tr.scrollIntoView({ block: 'nearest' });
    }
  }

  function hasAnyModalOpen() {
    var insp = document.getElementById('inspectorOverlay');
    if (insp && !insp.classList.contains('hidden')) return true;
    var overlays = document.querySelectorAll('.vp-modal-overlay:not(.hidden), [id^="vu-"][id$="-modal"]');
    return overlays.length > 0;
  }

  function bootInventoryPro() {
    injectInventoryProStyles();
    ensureSplitDOM();

    if (typeof window.renderInventoryView === 'function' && !window.renderInventoryView.__vpInvProWrapped) {
      var origRenderInv = window.renderInventoryView;
      window.renderInventoryView = function () {
        origRenderInv.apply(this, arguments);
        enhanceInventoryAfterRender();
      };
      window.renderInventoryView.__vpInvProWrapped = true;
    }

    window.addEventListener('keydown', function (e) {
      if (!VoithDB || VoithDB.state.view !== 'inventory' || !isDesktopSplitAllowed()) return;
      if (hasAnyModalOpen()) return;
      var tag = (document.activeElement && document.activeElement.tagName) || '';
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;

      if (e.key === 'ArrowDown') {
        e.preventDefault();
        stepSplitSelection(1);
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        stepSplitSelection(-1);
      } else if (e.key === 'Enter' && _selectedSplitId != null) {
        e.preventDefault();
        openInspectorModal(_selectedSplitId);
      }
    });

    window.addEventListener('resize', function () {
      if (VoithDB && VoithDB.state.view === 'inventory') syncSplitToggleUI();
    });
  }

  window.VoithInventoryPro = {
    toggleSplitView: toggleSplitView,
    onRowClick: function (ev, id) {
      if (!isDesktopSplitAllowed()) return;
      if (ev && ev.target && ev.target.closest('button, input, a, select')) return;
      _selectedSplitId = Number(id);
      renderSplitPane();
    },
    onTitleClick: function (id) {
      if (isDesktopSplitAllowed()) {
        _selectedSplitId = Number(id);
        renderSplitPane();
      } else {
        openInspectorModal(id);
      }
    }
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', bootInventoryPro);
  else bootInventoryPro();
})();
