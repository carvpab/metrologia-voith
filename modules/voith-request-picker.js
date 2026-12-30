/* ============================================================================
 * VOITH TURBO — SUGESTÃO DE INSTRUMENTOS PARA SOLICITAÇÃO (voith-request-picker.js)
 * Utilitários puros, offline, sem dependências:
 * - lê tipo de instrumento, faixa/medida e área/setor digitados na solicitação
 * - reutiliza normalização, números pt-BR, similaridade e códigos de VoithSearch
 * - considera apenas instrumentos EM DIA e livres de cautela
 * - aplica tipo + faixa (com unidade/unidades compatíveis) + setor, com fallback
 *   para outros setores apenas quando o setor solicitado não tem nenhuma opção
 * - prioriza instrumentos com localização cadastrada
 * Expõe: window.VoithRequestPicker (navegador) e module.exports (Node).
 * ========================================================================== */
(function (root, factory) {
  var VS = root && root.VoithSearch;
  if (!VS && typeof require === 'function') {
    try { VS = require('./voith-search.js'); } catch (_) { VS = null; }
  }
  var api = factory(VS);
  if (typeof module === 'object' && module && module.exports) module.exports = api;
  if (typeof window !== 'undefined') window.VoithRequestPicker = api;
  else if (root) root.VoithRequestPicker = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function (VS) {
  'use strict';

  function norm(s) {
    if (VS && typeof VS.norm === 'function') return VS.norm(s);
    return String(s == null ? '' : s).normalize('NFD').replace(/[\u0300-\u036f]/g, '')
      .toLowerCase().replace(/[^a-z0-9]+/g, ' ').replace(/\s+/g, ' ').trim();
  }

  function stripAccents(s) {
    if (VS && typeof VS.stripAccents === 'function') return VS.stripAccents(s);
    return String(s == null ? '' : s).normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  }

  function canonicalCode(s) {
    if (VS && typeof VS.canonicalCode === 'function') return VS.canonicalCode(s);
    return stripAccents(s).toUpperCase().replace(/[^A-Z0-9]+/g, '');
  }

  function parseNumber(raw) {
    if (VS && typeof VS.parseDecimalBR === 'function') return VS.parseDecimalBR(raw);
    var n = Number(String(raw == null ? '' : raw).replace(',', '.'));
    return isFinite(n) ? n : null;
  }

  function similarity(a, b) {
    if (VS && typeof VS.similarity === 'function') return VS.similarity(a, b);
    return norm(a) === norm(b) ? 1 : 0;
  }

  var STOP_WORDS = {
    de: 1, da: 1, do: 1, dos: 1, das: 1, em: 1, no: 1, na: 1, nos: 1, nas: 1,
    com: 1, sem: 1, para: 1, pra: 1, pro: 1, por: 1, que: 1, um: 1, uma: 1,
    uns: 1, umas: 1, o: 1, a: 1, os: 1, as: 1, e: 1, ou: 1, ate: 1, entre: 1
  };

  var UNIT_WORDS = {
    mm: 1, cm: 1, m: 1, pol: 1, nm: 1, kgf: 1, kgfm: 1, bar: 1, psi: 1,
    kg: 1, g: 1, n: 1, kn: 1, in: 1
  };

  // Palavras que descrevem o instrumento mas não definem a família dele.
  var TYPE_GENERIC = {
    digital: 1, analogico: 1, analogica: 1, eletronico: 1, eletronica: 1,
    manual: 1, mecanico: 1, mecanica: 1, comum: 1, padrao: 1, novo: 1, nova: 1,
    precisao: 1, precisa: 1, uso: 1, geral: 1, tipo: 1, modelo: 1, serie: 1,
    tipo: 1, calibrar: 1, calibrado: 1, calibrada: 1, metrologia: 1, medicao: 1
  };

  var AREA_STOP = {
    area: 1, setor: 1, sector: 1, secao: 1, departamento: 1, unidade: 1,
    divisao: 1, gerencia: 1, coordenacao: 1, planta: 1, fabril: 1, equipe: 1,
    grupo: 1, time: 1, local: 1, localizacao: 1
  };

  var UNIT_DIM = {
    mm: { dim: 'length', f: 1 },
    cm: { dim: 'length', f: 10 },
    m: { dim: 'length', f: 1000 },
    pol: { dim: 'length', f: 25.4 },
    bar: { dim: 'pressure', f: 1 },
    psi: { dim: 'pressure', f: 0.0689475729 },
    n: { dim: 'force', f: 1 },
    kn: { dim: 'force', f: 1000 },
    kgf: { dim: 'force', f: 9.80665 },
    g: { dim: 'mass', f: 1 },
    kg: { dim: 'mass', f: 1000 },
    nm: { dim: 'torque', f: 1 },
    kgfm: { dim: 'torque', f: 9.80665 }
  };

  var UNIT_RE = /(^|[^a-z])(kgf\.?m|kgf|kg|kn|mm|cm|pol|polegadas?|polegada|in|n\.?m|nm|bar|psi|m|g|n)(?=$|[^a-z])/i;

  function detectUnit(text) {
    var m = String(text == null ? '' : text).match(UNIT_RE);
    if (!m || !m[2]) return '';
    var raw = m[2].toLowerCase();
    if (raw === 'in' || raw === 'polegada' || raw === 'polegadas') return 'pol';
    if (raw === 'n.m' || raw === 'nm') return 'nm';
    if (raw === 'kgf.m' || raw === 'kgfm') return 'kgfm';
    return raw;
  }

  function convertValue(value, fromUnit, toUnit) {
    if (value == null || !isFinite(value)) return null;
    if (!fromUnit || !toUnit) return value;
    if (fromUnit === toUnit) return value;
    var a = UNIT_DIM[fromUnit], b = UNIT_DIM[toUnit];
    if (!a || !b || a.dim !== b.dim) return null;
    return value * (a.f / b.f);
  }

  function parseRange(raw) {
    var text = String(raw == null ? '' : raw).trim();
    var out = {
      raw: text, min: null, max: null, value: null, unit: detectUnit(text),
      hasRange: false, mode: 'none', tolerance: null
    };
    if (!text) return out;
    var plain = stripAccents(text).toLowerCase();

    var tolMatch = plain.match(/(-?\d+(?:[.,]\d+)?)\s*(?:±|\+-|\+\/-|\+\s*\/\s*-)\s*(\d+(?:[.,]\d+)?)/);
    if (tolMatch) {
      var nominal = parseNumber(tolMatch[1]);
      var tol = parseNumber(tolMatch[2]);
      if (nominal != null && tol != null) {
        tol = Math.abs(tol);
        out.value = nominal;
        out.tolerance = tol;
        out.min = nominal - tol;
        out.max = nominal + tol;
        out.mode = 'range';
        out.hasRange = true;
        return out;
      }
    }

    var rangeMatch = plain.match(/(-?\d+(?:[.,]\d+)?)\s*(?:~|\u2013|\u2014|\bate\b|\ba\b|-)\s*(-?\d+(?:[.,]\d+)?)/);
    if (rangeMatch) {
      var r1 = parseNumber(rangeMatch[1]);
      var r2 = parseNumber(rangeMatch[2]);
      if (r1 != null && r2 != null) {
        out.min = Math.min(r1, r2);
        out.max = Math.max(r1, r2);
        if (out.min === out.max) out.value = out.min;
        out.mode = 'range';
        out.hasRange = true;
        return out;
      }
    }

    var single = plain.match(/-?\d+(?:[.,]\d+)?/);
    if (single) {
      var v = parseNumber(single[0]);
      if (v != null) {
        if (/\bate\b/.test(plain)) {
          out.min = Math.min(0, v);
          out.max = Math.max(0, v);
          out.mode = 'range';
        } else {
          out.value = v;
          out.mode = 'value';
        }
        out.hasRange = true;
      }
    }
    return out;
  }

  function stemToken(tk) {
    if (tk.length > 4 && /s$/.test(tk)) return tk.slice(0, -1);
    return tk;
  }

  function tokenScore(token, words) {
    if (!token || !words || !words.length) return 0;
    var tk = stemToken(token);
    var best = 0;
    for (var i = 0; i < words.length; i++) {
      var w = words[i];
      if (!w) continue;
      var ws = stemToken(w);
      if (w === token || ws === tk) return 100;
      if (w.indexOf(token) === 0 || ws.indexOf(tk) === 0) {
        if (best < 88) best = 88;
        continue;
      }
      if (token.length >= 4 && w.length >= 4 && (w.indexOf(token) !== -1 || token.indexOf(w) !== -1)) {
        if (best < 76) best = 76;
      }
    }
    if (!best && token.length >= 4) {
      for (var j = 0; j < words.length; j++) {
        var w2 = words[j];
        if (!w2 || w2.length < 4 || /\d/.test(w2)) continue;
        var sim = similarity(token, w2);
        if (sim >= 0.78) best = Math.max(best, Math.round(sim * 70));
      }
    }
    return best;
  }

  function buildAreaTokens(raw) {
    var n = norm(raw);
    if (!n) return [];
    var seen = {};
    var out = [];
    n.split(' ').forEach(function (tk) {
      if (tk.length < 2 || STOP_WORDS[tk] || AREA_STOP[tk] || UNIT_WORDS[tk] || seen[tk]) return;
      seen[tk] = true;
      out.push(tk);
    });
    return out;
  }

  function buildSpec(input) {
    input = input || {};
    var instrumentText = String(input.instrument != null ? input.instrument : (input.instrumentText || '')).trim();
    var rangeText = String(input.range != null ? input.range : (input.rangeText || '')).trim();
    var areaText = String(input.area != null ? input.area : (input.areaText || '')).trim();

    var instNorm = norm(instrumentText);
    var rawTokens = instNorm ? instNorm.split(' ').filter(Boolean) : [];
    var tokens = [];
    var seen = {};
    rawTokens.forEach(function (tk) {
      if (tk.length < 2 || /\d/.test(tk) || STOP_WORDS[tk] || UNIT_WORDS[tk] || seen[tk]) return;
      seen[tk] = true;
      tokens.push(tk);
    });
    var core = tokens.filter(function (tk) { return !TYPE_GENERIC[tk]; });
    var typeTokens = core.length ? core : tokens;

    var codeMatch = instrumentText.match(/\b[A-Z]{1,5}[- ]?\d{2,}[A-Z0-9-]*\b/i);
    var codeQuery = codeMatch ? canonicalCode(codeMatch[0]) : '';
    if (codeQuery.length < 3) codeQuery = '';

    var range = parseRange(rangeText);
    var areaTokens = buildAreaTokens(areaText);

    return {
      instrumentText: instrumentText,
      rangeText: rangeText,
      areaText: areaText,
      typeTokens: typeTokens,
      codeQuery: codeQuery,
      range: range,
      areaTokens: areaTokens,
      areaNorm: areaTokens.join(' '),
      ready: Boolean(typeTokens.length || codeQuery || range.hasRange || areaTokens.length)
    };
  }

  function effectiveStatus(it, opts) {
    var ref = opts && opts.refDate ? opts.refDate : new Date();
    if (opts && typeof opts.getStatus === 'function') {
      try { return opts.getStatus(it, ref); } catch (_) {}
    }
    return it && it.status ? it.status : '';
  }

  function isEligible(it, opts) {
    if (!it) return false;
    if (String(it.custodyHolder || '').trim()) return false;
    return norm(effectiveStatus(it, opts)) === 'em dia';
  }

  function extractItemRange(it) {
    var min = it ? parseNumber(it.min) : null;
    var max = it ? parseNumber(it.max) : null;
    var unit = detectUnit([
      it && it.unit, it && it.min, it && it.max, it && it.desc
    ].filter(function (v) { return v != null && String(v).trim() !== ''; }).join(' '));
    if ((min == null || max == null) && it && it.desc) {
      var parsed = parseRange(it.desc);
      if (parsed.hasRange && parsed.mode === 'range') {
        if (min == null) min = parsed.min;
        if (max == null) max = parsed.max;
      }
      if (!unit && parsed.unit) unit = parsed.unit;
    }
    if (min != null && max != null && min > max) {
      var t = min; min = max; max = t;
    }
    if (min == null && max != null && max >= 0) min = 0;
    return { min: min, max: max, unit: unit };
  }

  function matchRange(specRange, itemRange) {
    if (!specRange || !specRange.hasRange) return { match: true, score: 0 };
    if (itemRange.min == null || itemRange.max == null) return { match: false, score: 0 };

    var reqMin = specRange.mode === 'value' ? specRange.value : specRange.min;
    var reqMax = specRange.mode === 'value' ? specRange.value : specRange.max;
    if (reqMin == null || reqMax == null) return { match: true, score: 0 };

    var cMin = itemRange.min;
    var cMax = itemRange.max;
    if (specRange.unit && itemRange.unit && specRange.unit !== itemRange.unit) {
      var convMin = convertValue(cMin, itemRange.unit, specRange.unit);
      var convMax = convertValue(cMax, itemRange.unit, specRange.unit);
      if (convMin == null || convMax == null) return { match: false, score: 0 };
      cMin = convMin;
      cMax = convMax;
    }

    var eps = 1e-9;
    if (cMin - eps > reqMin || cMax + eps < reqMax) return { match: false, score: 0 };

    var score = 80;
    if (specRange.mode === 'value') {
      if (Math.abs(cMax - specRange.value) < eps) score = 130;
      else if (Math.abs(cMin - specRange.value) < eps) score = 100;
      else score = 70;
    } else {
      if (Math.abs(cMin - reqMin) < eps && Math.abs(cMax - reqMax) < eps) score = 140;
      else if (Math.abs(cMax - reqMax) < eps) score = 110;
      else if (cMax - cMin <= (reqMax - reqMin) * 1.5) score = 95;
      else score = 70;
    }
    return { match: true, score: score };
  }

  function matchType(spec, it) {
    var desc = norm([
      it && it.desc, it && it.familia, it && it.family, it && it.tipo, it && it.categoria
    ].filter(function (v) { return v != null && String(v).trim() !== ''; }).join(' '));
    var words = desc ? desc.split(' ').filter(Boolean) : [];
    var candCode = canonicalCode(it && it.code ? it.code : '');
    var codeMatch = false;
    if (spec.codeQuery && candCode) {
      if (candCode === spec.codeQuery) codeMatch = true;
      else if (spec.codeQuery.length >= 3 && candCode.indexOf(spec.codeQuery) === 0) codeMatch = 'prefix';
    }

    if (!spec.typeTokens.length) {
      if (spec.codeQuery) {
        if (!codeMatch) return { match: false, score: 0, codeMatch: false };
        return { match: true, score: codeMatch === true ? 300 : 180, codeMatch: codeMatch };
      }
      return { match: true, score: 0, codeMatch: false };
    }

    var total = spec.typeTokens.length;
    var matched = 0;
    var sum = 0;
    spec.typeTokens.forEach(function (tk) {
      var s = tokenScore(tk, words);
      if (s > 0) { matched++; sum += s; }
    });
    var typeScore = Math.round((sum / (total * 100)) * 180) + matched * 18;
    if (!matched) {
      if (codeMatch) return { match: true, score: 300 + typeScore, codeMatch: codeMatch };
      return { match: false, score: 0, codeMatch: false };
    }
    if (codeMatch) typeScore += codeMatch === true ? 220 : 100;
    return { match: true, score: typeScore, codeMatch: codeMatch };
  }

  function matchArea(spec, it) {
    if (!spec.areaTokens.length) return { match: true, score: 0 };
    var hay = norm([
      it && it.setor, it && it.area, it && it.sector
    ].filter(function (v) { return v != null && String(v).trim() !== ''; }).join(' '));
    if (!hay) return { match: false, score: 0 };
    if (hay.indexOf(spec.areaNorm) !== -1 || spec.areaNorm.indexOf(hay) !== -1) {
      return { match: true, score: 100 };
    }
    var words = hay.split(' ').filter(Boolean);
    var matched = 0;
    var sum = 0;
    spec.areaTokens.forEach(function (tk) {
      var s = tokenScore(tk, words);
      if (s > 0) { matched++; sum += s; }
    });
    if (!matched) return { match: false, score: 0 };
    var score = Math.round(45 + 55 * (matched / spec.areaTokens.length)) + Math.round((sum / matched) * 0.1);
    return { match: true, score: Math.min(120, score) };
  }

  function localAreaBonus(spec, localText) {
    if (!spec.areaTokens.length) return 0;
    var localNorm = norm(localText);
    if (!localNorm) return 0;
    if (localNorm.indexOf(spec.areaNorm) !== -1 || spec.areaNorm.indexOf(localNorm) !== -1) return 60;
    var words = localNorm.split(' ').filter(Boolean);
    var matched = 0;
    spec.areaTokens.forEach(function (tk) { if (tokenScore(tk, words) > 0) matched++; });
    return matched ? 30 : 0;
  }

  function suggest(instruments, input, opts) {
    opts = opts || {};
    var spec = buildSpec(input);
    var list = Array.isArray(instruments) ? instruments : [];
    var limit = opts.limit > 0 ? opts.limit : 12;
    if (!spec.ready) {
      return {
        spec: spec, matches: [], total: 0, strictCount: 0,
        otherSectorCount: 0, relaxedSector: false
      };
    }

    var matched = [];
    list.forEach(function (it) {
      if (!isEligible(it, opts)) return;
      var tm = matchType(spec, it);
      if (!tm.match) return;
      var rm = matchRange(spec.range, extractItemRange(it));
      if (!rm.match) return;
      var sm = matchArea(spec, it);
      var located = Boolean(String(it && it.local || '').trim());
      var score = (located ? 1000 : 0) + (sm.match ? 350 : 0) + tm.score + rm.score +
        (located ? localAreaBonus(spec, it.local) : 0);
      matched.push({
        instrument: it,
        score: score,
        located: located,
        sectorMatch: sm.match,
        sectorScore: sm.score,
        typeScore: tm.score,
        rangeScore: rm.score,
        outsideSector: Boolean(spec.areaTokens.length && !sm.match)
      });
    });

    var strict = matched.filter(function (m) { return m.sectorMatch; });
    var others = matched.filter(function (m) { return !m.sectorMatch; });
    var finalList = matched;
    var relaxedSector = false;
    if (spec.areaTokens.length) {
      if (strict.length) {
        finalList = strict;
      } else if (others.length && opts.allowOtherSectors !== false) {
        finalList = others;
        relaxedSector = true;
      } else {
        finalList = [];
      }
    }

    finalList.sort(function (a, b) {
      if (a.located !== b.located) return a.located ? -1 : 1;
      if (b.score !== a.score) return b.score - a.score;
      var ca = String(a.instrument && a.instrument.code || '');
      var cb = String(b.instrument && b.instrument.code || '');
      return ca.localeCompare(cb, 'pt-BR', { numeric: true, sensitivity: 'base' });
    });

    return {
      spec: spec,
      matches: finalList.slice(0, limit),
      total: finalList.length,
      strictCount: strict.length,
      otherSectorCount: others.length,
      relaxedSector: relaxedSector
    };
  }

  return {
    version: '1.0.0',
    buildSpec: buildSpec,
    parseRange: parseRange,
    detectUnit: detectUnit,
    isEligible: isEligible,
    suggest: suggest
  };
});
