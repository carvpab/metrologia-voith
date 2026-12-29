/* ============================================================================
 * VOITH TURBO — VISUAL PRO ENGINE (v1.1)
 * - Mapa Visual Interativo da Fábrica (Armários & Bancadas por Zona)
 * - Tendência nos KPIs (Sparklines SVG + Delta Histórico)
 * - Transição Fluida de Números no Simulador de Horizonte
 * ============================================================================ */
(function () {
  'use strict';
  if (window.VoithVisualPro) return;

  var KPI_HIST_KEY = 'voith_kpi_snapshots_v1';
  var FLOOR_MODE_KEY = 'voith_floor_view_mode_v1';
  var _floorViewMode = (function () {
    try { return localStorage.getItem(FLOOR_MODE_KEY) || 'map'; } catch (e) { return 'map'; }
  })();
  var _animFrames = {};

  function injectVisualStyles() {
    if (document.getElementById('vp-visual-pro-css')) return;
    var st = document.createElement('style');
    st.id = 'vp-visual-pro-css';
    st.textContent = [
      /* Planta Visual Interativa da Fábrica */
      '.vp-map-blueprint{background-image:linear-gradient(rgba(0,76,151,0.055) 1px,transparent 1px),linear-gradient(90deg,rgba(0,76,151,0.055) 1px,transparent 1px);background-size:20px 20px;background-color:#F8FAFD;border:1px solid #DCE4EE;border-radius:14px;padding:14px;}',
      'html.dark .vp-map-blueprint{background-image:linear-gradient(rgba(56,189,248,0.06) 1px,transparent 1px),linear-gradient(90deg,rgba(56,189,248,0.06) 1px,transparent 1px);background-color:#050F1E;border-color:#172E4E;}',
      '.vp-map-grid{display:grid;grid-template-columns:1fr;gap:12px;}',
      '@media(min-width:640px){.vp-map-grid{grid-template-columns:1fr 1fr;}}',
      '.vp-zone-box{border-radius:12px;border:1.5px dashed #CBD5E1;background:rgba(255,255,255,0.72);padding:10px 11px;display:flex;flex-direction:column;gap:8px;}',
      'html.dark .vp-zone-box{border-color:#1E3A5F;background:rgba(9,21,39,0.72);}',
      '.vp-zone-hdr{display:flex;align-items:center;justify-content:space-between;gap:6px;font-size:10px;font-weight:800;text-transform:uppercase;letter-spacing:0.12em;color:#475569;}',
      'html.dark .vp-zone-hdr{color:#7DD3FC;}',
      '.vp-zone-blocks{display:flex;flex-wrap:wrap;gap:7px;}',
      '.vp-cab-node{position:relative;flex:1 1 112px;min-width:106px;padding:8px 10px;border-radius:10px;border:1.5px solid transparent;text-align:left;cursor:pointer;transition:transform 140ms cubic-bezier(0.22,1,0.36,1),box-shadow 140ms ease,border-color 140ms ease;}',
      '.vp-cab-node:hover{transform:translate3d(0,-2px,0);box-shadow:0 8px 18px rgba(0,24,51,0.12);}',
      '.vp-cab-ok{background:#ECFDF5;border-color:#6EE7B7;color:#065F46;}',
      '.vp-cab-warn{background:#FFFBEB;border-color:#FCD34D;color:#92400E;}',
      '.vp-cab-crit{background:#FFF1F2;border-color:#FDA4AF;color:#9F1239;}',
      'html.dark .vp-cab-ok{background:rgba(16,185,129,0.14);border-color:rgba(52,211,153,0.42);color:#A7F3D0;}',
      'html.dark .vp-cab-warn{background:rgba(245,158,11,0.15);border-color:rgba(251,191,36,0.45);color:#FDE68A;}',
      'html.dark .vp-cab-crit{background:rgba(244,63,94,0.16);border-color:rgba(251,113,133,0.48);color:#FECDD3;}',
      '.vp-cab-led{width:7px;height:7px;border-radius:999px;flex-shrink:0;}',
      '.vp-cab-ok .vp-cab-led{background:#10B981;box-shadow:0 0 6px #10B981;}',
      '.vp-cab-warn .vp-cab-led{background:#F59E0B;box-shadow:0 0 6px #F59E0B;}',
      '.vp-cab-crit .vp-cab-led{background:#F43F5E;box-shadow:0 0 7px #F43F5E;animation:ckSoftPulse 1.5s infinite;}',

      /* Sparklines & Deltas nos KPIs */
      '.vp-kpi-trend{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-top:4px;}',
      '.vp-delta-pill{display:inline-flex;align-items:center;gap:3px;padding:1px 6px;border-radius:6px;font-family:"JetBrains Mono",monospace;font-size:10px;font-weight:800;white-space:nowrap;}',
      '.vp-delta-good{background:rgba(16,185,129,0.14);color:#047857;}',
      '.vp-delta-bad{background:rgba(244,63,94,0.14);color:#BE123C;}',
      '.vp-delta-flat{background:rgba(148,163,184,0.16);color:#64748B;}',
      'html.dark .vp-delta-good{color:#6EE7B7;}',
      'html.dark .vp-delta-bad{color:#FDA4AF;}',
      'html.dark .vp-delta-flat{color:#94A3B8;}'
    ].join('\n');
    (document.head || document.documentElement).appendChild(st);
  }

  /* ==================== 1. TRANSIÇÃO FLUIDA DE NÚMEROS ==================== */
  function parseLocaleNumber(value) {
    if (typeof value === 'number') return value;
    var s = String(value == null ? '' : value).trim();
    if (!s) return NaN;
    if (s.indexOf(',') !== -1) s = s.replace(/\./g, '').replace(',', '.');
    return parseFloat(s);
  }

  function animateNumericText(id, targetVal, opts) {
    var el = document.getElementById(id);
    if (!el) return;
    opts = opts || {};
    var decimals = opts.decimals || 0;
    var suffix = opts.suffix || '';
    var target = parseLocaleNumber(targetVal);
    if (!isFinite(target)) { el.textContent = String(targetVal); return; }

    var reduceMotion = (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) ||
      document.body.classList.contains('vp-factory-mode');

    var prev = el.dataset.vpNum !== undefined ? parseLocaleNumber(el.dataset.vpNum) : NaN;
    el.dataset.vpNum = String(target);

    function formatAnimated(value) {
      if (suffix === '%') return window.formatPercent(value, decimals);
      return value.toFixed(decimals) + suffix;
    }

    if (reduceMotion || isNaN(prev) || prev === target) {
      el.textContent = formatAnimated(target);
      return;
    }

    if (_animFrames[id]) cancelAnimationFrame(_animFrames[id]);
    var startTs = performance.now();
    var dur = 320;
    var step = function (now) {
      var p = Math.min(1, (now - startTs) / dur);
      var eased = 1 - Math.pow(1 - p, 3);
      var cur = prev + (target - prev) * eased;
      el.textContent = formatAnimated(cur);
      if (p < 1) {
        _animFrames[id] = requestAnimationFrame(step);
      } else {
        el.textContent = formatAnimated(target);
        delete _animFrames[id];
      }
    };
    _animFrames[id] = requestAnimationFrame(step);
  }

  /* ==================== 2. TENDÊNCIA NOS KPIs (SPARKLINES + DELTA) ==================== */
  function computeFleetSnapshotForDate(instList, refDate) {
    var total = instList.length;
    var ok = 0, soon = 0, overdue = 0, cust = 0, mapped = 0;
    for (var i = 0; i < instList.length; i++) {
      var it = instList[i];
      var ef = getEffectiveStatus(it, refDate);
      if (ef === 'EM DIA') ok++;
      else if (ef === 'PRÓXIMA DO VENCIMENTO') soon++;
      else if (ef === 'VENCIDA') overdue++;
      if (String(it.custodyHolder || '').trim()) cust++;
      if (String(it.local || '').trim()) mapped++;
    }
    var denom = ok + soon + overdue;
    var pct = denom > 0 ? (ok / denom) * 100 : (total > 0 ? (ok / total) * 100 : 0);
    return {
      pct: Number(pct.toFixed(1)),
      overdue: overdue,
      soon: soon,
      custody: cust,
      mappedPct: total ? Math.round((mapped / total) * 100) : 0
    };
  }

  function recordDailyKpiSnapshot(snap) {
    if (!VoithDB || !VoithDB.state.instruments.length || VoithDB.isSimulatingDate()) return;
    try {
      var todayKey = formatDateISO(new Date());
      var hist = JSON.parse(localStorage.getItem(KPI_HIST_KEY) || '{}');
      hist[todayKey] = {
        pct: snap.pct,
        overdue: snap.overdue,
        soon: snap.soon,
        custody: snap.custody,
        mappedPct: snap.mappedPct
      };
      var keys = Object.keys(hist).sort();
      if (keys.length > 45) {
        keys.slice(0, keys.length - 45).forEach(function (k) { delete hist[k]; });
      }
      localStorage.setItem(KPI_HIST_KEY, JSON.stringify(hist));
    } catch (e) {}
  }

  function buildSparklineSvg(values, strokeColor) {
    if (!values || values.length < 2) return '';
    var w = 68, h = 20, pad = 2.5;
    var min = Math.min.apply(null, values);
    var max = Math.max.apply(null, values);
    var span = max - min || 1;
    var pts = values.map(function (v, idx) {
      var x = pad + (idx / (values.length - 1)) * (w - pad * 2);
      var y = (h - pad) - ((v - min) / span) * (h - pad * 2);
      return x.toFixed(1) + ',' + y.toFixed(1);
    });
    var lastPt = pts[pts.length - 1].split(',');
    return '<svg width="' + w + '" height="' + h + '" viewBox="0 0 ' + w + ' ' + h + '" aria-hidden="true" style="overflow:visible;flex-shrink:0">' +
      '<polyline fill="none" stroke="' + strokeColor + '" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" points="' + pts.join(' ') + '"/>' +
      '<circle cx="' + lastPt[0] + '" cy="' + lastPt[1] + '" r="2.6" fill="' + strokeColor + '"/>' +
    '</svg>';
  }

  function renderKpiTrendsAndAnimations() {
    var inst = (VoithDB && VoithDB.state && VoithDB.state.instruments) || [];
    if (!inst.length) return;
    var ref = VoithDB.getRefDate();
    var isSim = VoithDB.isSimulatingDate();
    var cur = computeFleetSnapshotForDate(inst, ref);
    recordDailyKpiSnapshot(cur);

    animateNumericText('heroCompliancePct', cur.pct, { decimals: 1, suffix: '%' });
    animateNumericText('kpiOverdue', cur.overdue, { decimals: 0 });
    animateNumericText('kpiSoon', cur.soon, { decimals: 0 });
    animateNumericText('kpiCustody', cur.custody, { decimals: 0 });
    animateNumericText('kpiMappedPct', cur.mappedPct, { decimals: 0, suffix: '%' });

    var offsets = [-60, -45, -30, -15, 0];
    var series = offsets.map(function (dOff) {
      var d = new Date(ref.getFullYear(), ref.getMonth(), ref.getDate() + dOff, 12, 0, 0);
      return computeFleetSnapshotForDate(inst, d);
    });
    var baseSnap = isSim ? computeFleetSnapshotForDate(inst, new Date()) : series[2];
    var refLabel = isSim ? 'vs Hoje' : 'vs 30d';

    var gaugeEl = document.getElementById('heroCompliancePct');
    if (gaugeEl && gaugeEl.parentElement) {
      var gDeltaEl = document.getElementById('vpHeroDeltaTag');
      if (!gDeltaEl) {
        gDeltaEl = document.createElement('span');
        gDeltaEl.id = 'vpHeroDeltaTag';
        gDeltaEl.style.cssText = 'margin-top:4px;font-family:"JetBrains Mono",monospace;font-size:10px;font-weight:800;padding:1px 6px;border-radius:999px;';
        gaugeEl.parentElement.appendChild(gDeltaEl);
      }
      var dPct = Number((cur.pct - baseSnap.pct).toFixed(1));
      var gArrow = dPct > 0 ? '▲ +' : (dPct < 0 ? '▼ ' : '• ');
      gDeltaEl.textContent = gArrow + window.formatPercent(dPct, 1) + ' ' + refLabel;
      gDeltaEl.style.background = dPct >= 0 ? 'rgba(16,185,129,0.22)' : 'rgba(244,63,94,0.25)';
      gDeltaEl.style.color = dPct >= 0 ? '#6EE7B7' : '#FDA4AF';
    }

    function mountCardTrend(numId, sparkVals, deltaNum, suffix, lowerIsBetter, color) {
      var numEl = document.getElementById(numId);
      if (!numEl) return;
      var card = numEl.closest('.vp-card');
      if (!card) return;
      var foot = card.querySelector('.space-y-2, .space-y-1\\.5');
      if (!foot) return;
      var slotId = 'vpTrend_' + numId;
      var slot = document.getElementById(slotId);
      if (!slot) {
        slot = document.createElement('div');
        slot.id = slotId;
        slot.className = 'vp-kpi-trend';
        foot.insertBefore(slot, foot.firstChild);
      }
      var isGood = deltaNum === 0 ? null : (lowerIsBetter ? deltaNum < 0 : deltaNum > 0);
      var cls = isGood === null ? 'vp-delta-flat' : (isGood ? 'vp-delta-good' : 'vp-delta-bad');
      var sign = deltaNum > 0 ? '▲ +' : (deltaNum < 0 ? '▼ ' : '• ');
      var deltaTxt = suffix === '%' ? window.formatPercent(deltaNum, null) : (deltaNum + suffix);
      slot.innerHTML =
        '<span class="vp-delta-pill ' + cls + '" title="Variação ' + escHtml(refLabel) + '">' + sign + deltaTxt + ' <span style="opacity:0.75;font-weight:600">' + escHtml(refLabel) + '</span></span>' +
        buildSparklineSvg(sparkVals, color);
    }

    mountCardTrend('kpiOverdue', series.map(function (x) { return x.overdue; }), cur.overdue - baseSnap.overdue, '', true, '#E11D48');
    mountCardTrend('kpiSoon', series.map(function (x) { return x.soon; }), cur.soon - baseSnap.soon, '', true, '#F59E0B');

    var storedHist = {};
    try { storedHist = JSON.parse(localStorage.getItem(KPI_HIST_KEY) || '{}'); } catch (e) {}
    var hKeys = Object.keys(storedHist).sort();
    var firstHist = hKeys.length > 1 ? storedHist[hKeys[0]] : null;
    var custSeries = hKeys.slice(-6).map(function (k) { return storedHist[k].custody; });
    if (custSeries.length < 2) custSeries = [cur.custody, cur.custody];
    var mapSeries = hKeys.slice(-6).map(function (k) { return storedHist[k].mappedPct; });
    if (mapSeries.length < 2) mapSeries = [cur.mappedPct, cur.mappedPct];

    mountCardTrend('kpiCustody', custSeries, firstHist ? (cur.custody - firstHist.custody) : 0, '', true, '#00A8E8');
    mountCardTrend('kpiMappedPct', mapSeries, firstHist ? (cur.mappedPct - firstHist.mappedPct) : 0, '%', false, '#004C97');
  }

  /* ==================== 3. MAPA VISUAL DA FÁBRICA (PLANTA INTERATIVA) ==================== */
  function classifyFactoryZone(locName, setorHint) {
    var hay = normStr(locName + ' ' + (setorHint || ''));
    if (/tridimensional|qualidade|metrolog|laborat|armario\s*q|\bq[0-9]\b|calibr/.test(hay)) return 'QUALIDADE';
    if (/ferrov|\bfr\s*[0-9]|\btrem\b/.test(hay)) return 'FERROVIARIA';
    if (/armario\s*[tev]|industr|usinag|montag|\bt[0-9]\b|\be[0-9]\b|\bv[0-9]\b/.test(hay)) return 'INDUSTRIAL';
    return 'BANCADAS';
  }

  function renderFactoryFloorMap() {
    var grid = document.getElementById('factoryFloorGrid');
    if (!grid || !grid.parentElement) return;
    var card = grid.parentElement;

    var hdrRow = grid.previousElementSibling;
    if (hdrRow && !document.getElementById('vpFloorModeToggle')) {
      var rightWrap = document.createElement('div');
      rightWrap.id = 'vpFloorModeToggle';
      rightWrap.className = 'flex items-center gap-2';
      var printBtn = hdrRow.querySelector('button');
      rightWrap.innerHTML =
        '<div class="inline-flex items-center p-0.5 rounded-lg bg-[#EAF0F6] dark:bg-[#132846] border border-[#DCE4EE] dark:border-[#23426B] text-[11px] font-bold">' +
          '<button type="button" id="vpBtnFloorMap" onclick="window.VoithVisualPro.setFloorMode(\'map\')" class="px-2.5 py-1 rounded-md cursor-pointer transition">Mapa Visual</button>' +
          '<button type="button" id="vpBtnFloorCards" onclick="window.VoithVisualPro.setFloorMode(\'cards\')" class="px-2.5 py-1 rounded-md cursor-pointer transition">Cartões</button>' +
        '</div>';
      if (printBtn) {
        hdrRow.insertBefore(rightWrap, printBtn);
        rightWrap.appendChild(printBtn);
      } else {
        hdrRow.appendChild(rightWrap);
      }
    }

    var mapWrap = document.getElementById('vpFactoryMapWrap');
    if (!mapWrap) {
      mapWrap = document.createElement('div');
      mapWrap.id = 'vpFactoryMapWrap';
      card.insertBefore(mapWrap, grid);
    }

    var isMap = _floorViewMode === 'map';
    var bMap = document.getElementById('vpBtnFloorMap');
    var bCards = document.getElementById('vpBtnFloorCards');
    if (bMap && bCards) {
      bMap.className = isMap ? 'px-2.5 py-1 rounded-md bg-[#004C97] text-white cursor-pointer transition' : 'px-2.5 py-1 rounded-md text-slate-600 dark:text-slate-300 cursor-pointer transition';
      bCards.className = !isMap ? 'px-2.5 py-1 rounded-md bg-[#004C97] text-white cursor-pointer transition' : 'px-2.5 py-1 rounded-md text-slate-600 dark:text-slate-300 cursor-pointer transition';
    }

    grid.classList.toggle('hidden', isMap);
    mapWrap.classList.toggle('hidden', !isMap);
    if (!isMap) return;

    var inst = (VoithDB && VoithDB.state && VoithDB.state.instruments) || [];
    var ref = VoithDB.getRefDate();
    var locData = {};
    var unmappedCnt = 0;

    inst.forEach(function (it) {
      var loc = String(it.local || '').trim();
      if (!loc) { unmappedCnt++; return; }
      if (!locData[loc]) locData[loc] = { name: loc, total: 0, ok: 0, soon: 0, overdue: 0, sectors: {} };
      var d = locData[loc];
      d.total++;
      var ef = getEffectiveStatus(it, ref);
      if (ef === 'VENCIDA') d.overdue++;
      else if (ef === 'PRÓXIMA DO VENCIMENTO') d.soon++;
      else d.ok++;
      if (it.setor) d.sectors[it.setor] = (d.sectors[it.setor] || 0) + 1;
    });

    var zones = {
      QUALIDADE:   { title: 'Qualidade & Tridimensional', code: 'ZONA Q', items: [] },
      INDUSTRIAL:  { title: 'Industrial & Usinagem',      code: 'ZONA I', items: [] },
      FERROVIARIA: { title: 'Divisão Ferroviária',        code: 'ZONA F', items: [] },
      BANCADAS:    { title: 'Bancadas & Demais Áreas',    code: 'ZONA B', items: [] }
    };

    Object.values(locData).sort(function (a, b) {
      return (b.overdue - a.overdue) || (b.total - a.total);
    }).forEach(function (locObj) {
      var mainSec = Object.entries(locObj.sectors).sort(function (a, b) { return b[1] - a[1]; })[0];
      var zKey = classifyFactoryZone(locObj.name, mainSec ? mainSec[0] : '');
      zones[zKey].items.push(locObj);
    });

    var zoneKeys = ['QUALIDADE', 'INDUSTRIAL', 'FERROVIARIA', 'BANCADAS'].filter(function (k) {
      return zones[k].items.length > 0;
    });

    if (!zoneKeys.length) {
      mapWrap.innerHTML = '<div class="p-6 text-center text-xs text-slate-400">Nenhum armário ou bancada mapeado ainda.</div>';
      return;
    }

    var zonesHtml = zoneKeys.map(function (zk) {
      var z = zones[zk];
      var zOver = z.items.reduce(function (s, x) { return s + x.overdue; }, 0);
      var zTot = z.items.reduce(function (s, x) { return s + x.total; }, 0);

      var blocksHtml = z.items.map(function (b) {
        var stCls = b.overdue > 0 ? 'vp-cab-crit' : (b.soon > 0 ? 'vp-cab-warn' : 'vp-cab-ok');
        var locJson = JSON.stringify(b.name).replace(/"/g, '&quot;');
        var tip = b.name + ': ' + b.total + ' total | ' + b.ok + ' em dia | ' + b.soon + ' próx. 30d | ' + b.overdue + ' vencido(s)';
        return '<button type="button" onclick="jumpToInventoryFilter({local:' + locJson + '})" class="vp-cab-node ' + stCls + '" title="' + escHtml(tip) + '">' +
          '<div class="flex items-center justify-between gap-1.5">' +
            '<span class="font-extrabold text-[11px] truncate">' + escHtml(b.name) + '</span>' +
            '<span class="vp-cab-led"></span>' +
          '</div>' +
          '<div class="flex items-center justify-between gap-1 mt-1.5 font-mono text-[10px]">' +
            '<span><strong>' + b.total + '</strong> it.</span>' +
            '<span>' + (b.overdue > 0 ? ('<strong>' + b.overdue + ' venc</strong>') : (b.soon > 0 ? (b.soon + ' 30d') : '100% OK')) + '</span>' +
          '</div>' +
        '</button>';
      }).join('');

      return '<div class="vp-zone-box">' +
        '<div class="vp-zone-hdr">' +
          '<span>' + escHtml(z.title) + '</span>' +
          '<span class="font-mono text-[9.5px] px-1.5 py-0.5 rounded bg-slate-200/70 dark:bg-white/10">' + z.code + ' • ' + zTot + (zOver ? (' (' + zOver + ' venc)') : '') + '</span>' +
        '</div>' +
        '<div class="vp-zone-blocks">' + blocksHtml + '</div>' +
      '</div>';
    }).join('');

    mapWrap.innerHTML =
      '<div class="vp-map-blueprint space-y-3">' +
        '<div class="flex flex-wrap items-center justify-between gap-2 text-[10.5px] font-bold text-slate-500 dark:text-slate-400">' +
          '<div class="flex flex-wrap items-center gap-3">' +
            '<span class="inline-flex items-center gap-1.5"><span class="w-2.5 h-2.5 rounded-full bg-emerald-500"></span>100% Em Dia</span>' +
            '<span class="inline-flex items-center gap-1.5"><span class="w-2.5 h-2.5 rounded-full bg-amber-500"></span>Vence em 30d</span>' +
            '<span class="inline-flex items-center gap-1.5"><span class="w-2.5 h-2.5 rounded-full bg-rose-500"></span>Crítico / Vencidos</span>' +
          '</div>' +
          (unmappedCnt > 0
            ? '<button type="button" onclick="openUnmappedModal()" class="text-orange-600 dark:text-orange-400 hover:underline cursor-pointer font-mono">' + unmappedCnt + ' sem local no mapa &rarr;</button>'
            : '<span class="text-emerald-600 dark:text-emerald-400">100% Mapeado</span>') +
        '</div>' +
        '<div class="vp-map-grid">' + zonesHtml + '</div>' +
      '</div>';
  }

  /* ==================== 4. HOOKS & BOOT ==================== */
  function installHooks() {
    if (typeof window.renderCommandCenter === 'function' && !window.renderCommandCenter.__vpVisualWrapped) {
      var origCC = window.renderCommandCenter;
      window.renderCommandCenter = function () {
        origCC.apply(this, arguments);
        renderKpiTrendsAndAnimations();
        renderFactoryFloorMap();
      };
      window.renderCommandCenter.__vpVisualWrapped = true;
    }
  }

  function bootVisualPro() {
    injectVisualStyles();
    installHooks();

    if (window.VoithDB && VoithDB.state.instruments.length && VoithDB.state.view === 'command') {
      renderKpiTrendsAndAnimations();
      renderFactoryFloorMap();
    }
  }

  window.VoithVisualPro = {
    setFloorMode: function (mode) {
      _floorViewMode = mode === 'cards' ? 'cards' : 'map';
      try { localStorage.setItem(FLOOR_MODE_KEY, _floorViewMode); } catch (e) {}
      renderFactoryFloorMap();
    }
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', bootVisualPro);
  else bootVisualPro();
})();
