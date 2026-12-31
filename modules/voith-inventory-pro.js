/* ============================================================================
 * VOITH TURBO — INVENTORY PRO ENGINE (v1.1)
 * - Tabela Virtualizada (60fps para 100 / Todos os instrumentos)
 * ============================================================================ */
(function () {
  'use strict';
  if (window.VoithInventoryPro) return;

  var _vItems = [];
  var _vActive = false;
  var _vRowH = 60;
  var _vLastRange = '';
  var _vScrollBound = false;
  var _vRaf = false;

  function buildRowHtml(it, ref, st, padCls) {
    var eff = getEffectiveStatus(it, ref);
    var fam = familyMeta(classifyFamily(it.desc));
    var valInfo = getValidityCountdownInfo(it, ref);
    var checked = st.selectedIds.has(it.id);
    var rangeStr = [it.min, it.max].filter(Boolean).join(' ~ ');
    var hasCust = Boolean(String(it.custodyHolder || '').trim());
    var shortSec = shortSectorLabel(it.setor);

    return '<tr data-vpid="' + it.id + '" class="ck-inv-row border-b border-[#DCE4EE] dark:border-[#172E4E] hover:bg-[#F3F6FA] dark:hover:bg-[#0D1D34]' +
      (checked ? ' bg-sky-50/70 dark:bg-sky-500/10' : '') + '">' +
      '<td class="editor-only ' + padCls + ' text-center"><input type="checkbox" ' + (checked ? 'checked' : '') + ' onchange="toggleRowSelect(' + it.id + ', this.checked)" class="rounded cursor-pointer"></td>' +
      '<td class="' + padCls + '"><button type="button" onclick="openInspectorModal(' + it.id + ')" class="font-mono font-extrabold text-[#004C97] dark:text-[#00A8E8] hover:underline cursor-pointer text-left">' + escHtml(it.code) + '</button><div class="text-[10px] text-slate-400 truncate">' + escHtml(it.resp || '-') + '</div></td>' +
      '<td class="' + padCls + '"><div class="flex items-start gap-2"><span class="w-6 h-6 rounded-md flex items-center justify-center shrink-0 text-[11px]" style="background:' + fam.color + '18;color:' + fam.color + '"><svg class="vp-ico" aria-hidden="true"><use href="#' + fam.icon + '"/></svg></span><div class="min-w-0"><button type="button" onclick="openInspectorModal(' + it.id + ')" class="font-bold text-left hover:text-[#004C97] dark:hover:text-[#00A8E8] cursor-pointer">' + escHtml(it.desc) + '</button>' + (rangeStr ? '<div class="font-mono text-[10px] text-slate-400">Faixa: ' + escHtml(rangeStr) + '</div>' : '') + '</div></div></td>' +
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
        '<button type="button" onclick="openInspectorModal(' + it.id + ')" class="w-7 h-7 rounded-lg bg-[#F3F6FA] dark:bg-[#132846] hover:bg-[#004C97] hover:text-white text-slate-600 dark:text-slate-300 inline-flex items-center justify-center cursor-pointer mr-1" title="Abrir Ficha Técnica"><svg class="vp-ico text-[11px]" aria-hidden="true"><use href="#i-eye"/></svg></button>' +
        '<button type="button" onclick="openCustodyForItem(' + it.id + ')" class="editor-only-inline w-7 h-7 rounded-lg ' + (hasCust ? 'bg-emerald-100 text-emerald-700 hover:bg-emerald-600 hover:text-white' : 'bg-amber-100 text-amber-800 hover:bg-amber-400') + ' inline-flex items-center justify-center cursor-pointer" title="' + (hasCust ? 'Devolver Cautela' : 'Registrar Cautela') + '"><svg class="vp-ico text-[11px]" aria-hidden="true"><use href="#i-handshake"/></svg></button>' +
      '</td>' +
    '</tr>';
  }

  function paintVirtualWindow(force) {
    if (!_vActive) return;
    var wrap = document.getElementById('inventoryTableWrap');
    var tbody = document.getElementById('inventoryTableBody');
    if (!wrap || !tbody) return;
    if (tbody.querySelector('input[type="text"]')) return;

    var total = _vItems.length;
    var viewH = wrap.clientHeight || 560;
    var scrollTop = wrap.scrollTop || 0;
    var overscan = 7;
    var startIdx = Math.max(0, Math.floor(scrollTop / _vRowH) - overscan);
    var visibleCount = Math.ceil(viewH / _vRowH) + overscan * 2;
    var endIdx = Math.min(total, startIdx + visibleCount);

    var rangeKey = startIdx + ':' + endIdx + ':' + (VoithDB.state.compactTable ? '1' : '0') + ':' + VoithDB.state.selectedIds.size;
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
    bindVirtualScrollOnce();

    var st = VoithDB.state;
    var pageItems = window.__voithInventoryPageItems;
    if (!Array.isArray(pageItems)) {
      var all = typeof getFilteredInventory === 'function' ? getFilteredInventory() : [];
      var start = (st.page - 1) * st.pageSize;
      pageItems = all.slice(start, start + st.pageSize);
    }
    _vItems = pageItems.slice();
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
    }
  }

  function bootInventoryPro() {
    try { localStorage.removeItem('voith_inv_split_view_v1'); } catch (e) {}

    if (typeof window.renderInventoryView === 'function' && !window.renderInventoryView.__vpInvProWrapped) {
      var origRenderInv = window.renderInventoryView;
      window.renderInventoryView = function () {
        origRenderInv.apply(this, arguments);
        enhanceInventoryAfterRender();
      };
      window.renderInventoryView.__vpInvProWrapped = true;
    }
  }

  window.VoithInventoryPro = { version: '1.1' };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', bootInventoryPro);
  else bootInventoryPro();
})();
