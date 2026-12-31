/* ============================================================================
 * VOITH TURBO — BUSCA TOLERANTE E ENTRADAS INTELIGENTES (voith-search.js)
 * Utilitários puros, offline, sem dependências:
 * - normalização canônica (acentos, caixa, pontuação e códigos)
 * - consulta estruturada: filtros (setor:, local:, status:...), frases, negação,
 *   intenções (vencido, sem local, em cautela...), datas e medidas/faixas
 * - ranking com correspondência exata/prefixo/subcadeia + aproximação (fuzzy)
 *   Damerau-Levenshtein, fonética pt-BR e trigramas (somente 2ª passada)
 * - destaque seguro (HTML escapado), sugestões "Você quis dizer" e parser
 *   tolerante de datas/números para formulários.
 * ========================================================================== */
(function (root) {
  'use strict';

  var STOP_WORDS = {};
  ('de da do dos das em no na nos nas com sem para pra pro por que um uma uns umas o a os as e ou ate entre ' +
   'ao aos daquele desta deste disso disto entao como onde qual quais quando').split(' ').forEach(function (w) {
    if (w) STOP_WORDS[w] = true;
  });

  var FILTER_ALIASES = {
    setor: 'setor', sector: 'setor', area: 'setor',
    local: 'local', localizacao: 'local', armario: 'local', bancada: 'local',
    status: 'status', situacao: 'status',
    familia: 'familia', family: 'familia', tipo: 'familia', categoria: 'familia',
    resp: 'resp', responsavel: 'resp', tecnico: 'resp', responsavel_tecnico: 'resp',
    cc: 'cc', centro: 'cc', centro_custo: 'cc', centrodecusto: 'cc',
    lab: 'lab', laboratorio: 'lab',
    tag: 'code', codigo: 'code', code: 'code',
    obs: 'obs', observacao: 'obs', motivo: 'obs',
    portador: 'custodyHolder', holder: 'custodyHolder', posse: 'custodyHolder',
    cautela: 'custodyHolder', custodia: 'custodyHolder'
  };

  var _ptCollator = (typeof Intl !== 'undefined' && Intl.Collator)
    ? new Intl.Collator('pt-BR', { numeric: true, sensitivity: 'base' })
    : null;
  function PT_COLLATOR_COPY() {
    return _ptCollator || { compare: function (a, b) { return String(a).localeCompare(String(b), 'pt-BR', { numeric: true, sensitivity: 'base' }); } };
  }

  var STATUS_ALIASES = {
    vencido: 'VENCIDA', vencida: 'VENCIDA', vencidos: 'VENCIDA', vencidas: 'VENCIDA', atrasado: 'VENCIDA', atrasada: 'VENCIDA',
    proximo: 'PRÓXIMA DO VENCIMENTO', proxima: 'PRÓXIMA DO VENCIMENTO', 'proximo do vencimento': 'PRÓXIMA DO VENCIMENTO',
    'proxima do vencimento': 'PRÓXIMA DO VENCIMENTO', 'a vencer': 'PRÓXIMA DO VENCIMENTO', 'quase vencido': 'PRÓXIMA DO VENCIMENTO',
    'em dia': 'EM DIA', ok: 'EM DIA', valido: 'EM DIA', valida: 'EM DIA', regular: 'EM DIA',
    'aguardando calibracao': 'AGUARDANDO CALIBRAÇÃO', aguardando: 'AGUARDANDO CALIBRAÇÃO', calibrando: 'AGUARDANDO CALIBRAÇÃO',
    'em reparo': 'EM REPARO', reparo: 'EM REPARO', manutencao: 'EM REPARO',
    'pendencia de data': 'PENDÊNCIA DE DATA', 'sem data': 'PENDÊNCIA DE DATA', pendencia: 'PENDÊNCIA DE DATA',
    calibrado: 'CALIBRADO'
  };

  var FIELD_KEYS = [
    'code', 'desc', 'setor', 'local', 'resp', 'cc', 'obs', 'status', 'familia',
    'custodyHolder', 'custodyReturnTo', 'custodyReason', 'lab', 'rps', 'nf',
    'supplier', 'fornecedor', 'details', 'before', 'after', 'target', 'module', 'action',
    'username', 'displayName', 'dateText'
  ];

  function stripAccents(s) {
    return String(s == null ? '' : s).normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  }

  function norm(s) {
    return stripAccents(s).toLowerCase().replace(/[’']/g, '').replace(/[^a-z0-9]+/g, ' ').replace(/\s+/g, ' ').trim();
  }

  function compact(s) {
    return stripAccents(s).toLowerCase().replace(/[^a-z0-9]+/g, '');
  }

  function canonicalCode(s) {
    return stripAccents(s).toUpperCase().replace(/[^A-Z0-9]+/g, '');
  }

  function tokenize(s) {
    var n = norm(s);
    return n ? n.split(' ').filter(Boolean) : [];
  }

  function isNumericToken(tk) {
    return /^\d+([.,]\d+)?$/.test(String(tk || ''));
  }

  function parseDecimalBR(raw) {
    if (typeof raw === 'number') return isFinite(raw) ? raw : null;
    var s = String(raw == null ? '' : raw).trim();
    if (!s) return null;
    s = stripAccents(s).replace(/[^0-9,+.\-]/g, '');
    if (!s || s === '-' || s === '+' || s === '.' || s === ',') return null;
    var neg = /^-/.test(s);
    s = s.replace(/^[+-]/, '');
    var hasC = s.indexOf(',') !== -1;
    var hasD = s.indexOf('.') !== -1;
    if (hasC && hasD) {
      if (s.lastIndexOf(',') > s.lastIndexOf('.')) s = s.replace(/\./g, '').replace(',', '.');
      else s = s.replace(/,/g, '');
    } else if (hasC) {
      s = s.replace(/,/g, '.');
    } else if (hasD) {
      var parts = s.split('.');
      if (parts.length > 2 || (parts[parts.length - 1].length === 3 && parts[0].length >= 1 && parts[0].length <= 3 && !/^0$/.test(parts[0]))) {
        s = parts.join('');
      }
    }
    var n = Number(s);
    if (!isFinite(n)) return null;
    return neg ? -n : n;
  }

  function formatDecimalBR(n, decimals) {
    var v = Number(n);
    if (!isFinite(v)) return '';
    if (decimals == null) return v.toLocaleString('pt-BR', { maximumFractionDigits: 4 }).replace(/\u00a0/g, ' ');
    return v.toLocaleString('pt-BR', { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
  }

  function startOfDay(d) {
    return new Date(d.getFullYear(), d.getMonth(), d.getDate(), 12, 0, 0, 0);
  }

  function addMonthsClamped(d, months) {
    var day = d.getDate();
    var out = new Date(d.getFullYear(), d.getMonth() + months, 1, 12, 0, 0, 0);
    var last = new Date(out.getFullYear(), out.getMonth() + 1, 0, 12, 0, 0, 0).getDate();
    out.setDate(Math.min(day, last));
    return out;
  }

  function validDateParts(y, m, d) {
    if (!(y >= 1900 && y <= 2200) || !(m >= 1 && m <= 12) || !(d >= 1 && d <= 31)) return null;
    var dt = new Date(y, m - 1, d, 12, 0, 0, 0);
    if (dt.getFullYear() !== y || dt.getMonth() !== m - 1 || dt.getDate() !== d) return null;
    return dt;
  }

  /**
   * Parser tolerante de datas para formulários e busca.
   * Aceita: 1/7/27, 01-07-2027, 01.07.2027, 01072027, 2027-07-01,
   * hoje, amanha, ontem, +30d, -7d, +6m, +1a, +2s (semanas) e ano de 2 dígitos.
   */
  function parseDateInput(raw, refDate) {
    var ref = refDate instanceof Date && !isNaN(refDate.getTime()) ? refDate : new Date();
    var s = stripAccents(String(raw == null ? '' : raw)).trim().toLowerCase();
    if (!s) return null;
    var today = startOfDay(ref);
    if (s === 'hoje' || s === 'agora') return today;
    if (s === 'amanha') { var a = new Date(today); a.setDate(a.getDate() + 1); return a; }
    if (s === 'ontem') { var o = new Date(today); o.setDate(o.getDate() - 1); return o; }

    var rel = s.match(/^([+-])\s*(\d+)\s*(d|dia|dias|m|mes|meses|a|ano|anos|s|sem|semana|semanas)$/);
    if (rel) {
      var n = Number(rel[2]) * (rel[1] === '-' ? -1 : 1);
      var u = rel[3].charAt(0);
      if (u === 'd') { var dd = new Date(today); dd.setDate(dd.getDate() + n); return dd; }
      if (u === 's') { var ds = new Date(today); ds.setDate(ds.getDate() + n * 7); return ds; }
      if (u === 'm') return addMonthsClamped(today, n);
      if (u === 'a') return addMonthsClamped(today, n * 12);
    }

    var iso = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/);
    if (iso) return validDateParts(Number(iso[1]), Number(iso[2]), Number(iso[3]));

    var br = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})$/);
    if (br) {
      var yy = Number(br[3]);
      if (br[3].length === 2) yy = yy >= 70 ? 1900 + yy : 2000 + yy;
      return validDateParts(yy, Number(br[2]), Number(br[1]));
    }

    var compact8 = s.match(/^(\d{2})(\d{2})(\d{4})$/);
    if (compact8) return validDateParts(Number(compact8[3]), Number(compact8[2]), Number(compact8[1]));
    var compactIso = s.match(/^(\d{4})(\d{2})(\d{2})$/);
    if (compactIso) return validDateParts(Number(compactIso[1]), Number(compactIso[2]), Number(compactIso[3]));
    return null;
  }

  function sameDay(a, b) {
    return a && b && a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
  }

  function damerauLevenshtein(a, b, maxDist) {
    a = String(a || ''); b = String(b || '');
    var m = a.length, n = b.length;
    if (!m) return n;
    if (!n) return m;
    if (maxDist != null && Math.abs(m - n) > maxDist) return maxDist + 1;
    var d = [];
    for (var i = 0; i <= m; i++) { d[i] = [i]; }
    for (var j = 0; j <= n; j++) { d[0][j] = j; }
    for (i = 1; i <= m; i++) {
      var rowMin = Infinity;
      for (j = 1; j <= n; j++) {
        var cost = a.charAt(i - 1) === b.charAt(j - 1) ? 0 : 1;
        var v = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost);
        if (i > 1 && j > 1 && a.charAt(i - 1) === b.charAt(j - 2) && a.charAt(i - 2) === b.charAt(j - 1)) {
          v = Math.min(v, d[i - 2][j - 2] + 1);
        }
        d[i][j] = v;
        if (v < rowMin) rowMin = v;
      }
      if (maxDist != null && rowMin > maxDist) return maxDist + 1;
    }
    return d[m][n];
  }

  function phonetic(s) {
    var t = norm(s);
    if (!t || /\d/.test(t) || t.length < 4) return t;
    t = t.replace(/ch/g, 'x').replace(/lh/g, 'l').replace(/nh/g, 'n').replace(/ph/g, 'f')
      .replace(/qu(?=[ei])/g, 'k').replace(/qu/g, 'k').replace(/gu(?=[ei])/g, 'g')
      .replace(/[wy]/g, function (c) { return c === 'w' ? 'v' : 'i'; })
      .replace(/h/g, '').replace(/k/g, 'c').replace(/z/g, 's').replace(/\u00e7/g, 's')
      .replace(/ss/g, 's').replace(/sc(?=[ei])/g, 's').replace(/s(?=[ei])/g, 's')
      .replace(/ge/g, 'je').replace(/gi/g, 'ji').replace(/ce/g, 'se').replace(/ci/g, 'si')
      .replace(/([a-z])\1+/g, '$1').replace(/[aeiou]/g, function (c) { return c === 'e' ? 'i' : (c === 'o' ? 'u' : c); });
    return t;
  }

  function trigrams(s) {
    var t = ' ' + norm(s) + ' ';
    var out = {};
    for (var i = 0; i < t.length - 2; i++) {
      var g = t.slice(i, i + 3);
      out[g] = (out[g] || 0) + 1;
    }
    return out;
  }

  function diceTrigram(a, b) {
    var ta = trigrams(a), tb = trigrams(b);
    var ka = Object.keys(ta), kb = Object.keys(tb);
    if (!ka.length || !kb.length) return 0;
    var overlap = 0;
    for (var i = 0; i < ka.length; i++) {
      var k = ka[i];
      if (tb[k]) overlap += Math.min(ta[k], tb[k]);
    }
    return (2 * overlap) / (ka.length + kb.length);
  }

  function stemToken(tk) {
    if (tk.length > 4 && /s$/.test(tk)) return tk.slice(0, -1);
    return tk;
  }

  function fieldLabelToCanonical(k) {
    var lk = compact(k);
    return FILTER_ALIASES[lk] || k;
  }

  function parseQuery(raw, opts) {
    opts = opts || {};
    var original = String(raw == null ? '' : raw).trim();
    var q = { raw: original, norm: norm(original), tokens: [], phrases: [], filters: [], negated: [], intents: { over: false, soon: false, ok: false, noLoc: false, custody: false, pending: false, repair: false, waiting: false }, dates: [], measures: [], hasQuery: false, codeQuery: '', looksLikeCode: false, orders: [] };
    if (!original) return q;

    var text = stripAccents(original).replace(/[“”]/g, '"').replace(/[‘’]/g, "'");

    // Frases entre aspas
    text = text.replace(/"([^"]+)"/g, function (_, phrase) {
      var p = String(phrase || '').trim();
      if (p) q.phrases.push(norm(p));
      return ' ';
    });

    // Ordenação explícita: "ordenar:validade", "sort:code desc" (extraída antes dos filtros)
    var ordRe = /\b(ordenar|order|sort):([a-z_]+)(?:(?::|\s+)(asc|desc))?(?=\s|$)/gi;
    var om;
    while ((om = ordRe.exec(original)) !== null) {
      q.orders.push({ field: compact(om[2]), dir: (om[3] || 'asc').toLowerCase() });
    }
    text = text.replace(/\b(?:ordenar|order|sort):[a-z_]+(?:(?::|\s+)(?:asc|desc))?(?=\s|$)/gi, ' ');

    // Filtros campo:valor (com suporte a negação -campo:valor)
    var reFilter = /(^|\s)(-?)([a-z_]+):("([^"]+)"|([^\s]+))/gi;
    text = text.replace(reFilter, function (_, pre, neg, key, all, quoted, plain) {
      var ck = fieldLabelToCanonical(key);
      var val = String(quoted != null ? quoted : plain || '').trim();
      if (!val) return ' ';
      if (ck === 'status') {
        var nv = norm(val);
        if (STATUS_ALIASES[nv]) val = STATUS_ALIASES[nv];
      }
      var f = { field: ck, value: val, norm: norm(val), neg: neg === '-', raw: all };
      q.filters.push(f);
      if (f.neg) q.negated.push(f);
      return pre + ' ';
    });

    // Tokens negados (-palavra), preservando hífens de faixas numéricas
    var negRe = /(^|\s)-(?![\d.,]+\b)([a-z0-9\u00c0-\u00ff_]{2,})/gi;
    text = text.replace(negRe, function (_, pre, term) {
      q.negated.push({ term: norm(term), raw: term });
      return pre + ' ';
    });

    // Intenções de status / posse / local (texto preserva pontuação para datas e faixas)
    var ntext = stripAccents(text).toLowerCase();
    if (/\bvencid/.test(ntext)) { q.intents.over = true; ntext = ntext.replace(/\bvencid\w*/g, ' ').replace(/\b(atrasad\w*)/g, ' '); }
    if (/\b(proxim\w*|a vencer|quase vencid\w*|vencem)\b/.test(ntext)) {
      q.intents.soon = true; ntext = ntext.replace(/\bproxim\w*( do vencimento)?/g, ' ').replace(/\ba vencer\b/g, ' ').replace(/\bquase vencid\w*/g, ' ').replace(/\bvencem\b/g, ' ');
    }
    if (/\bem dia\b/.test(ntext)) { q.intents.ok = true; ntext = ntext.replace(/\bem dia\b/g, ' '); }
    if (/\bsem local(izacao)?\b/.test(ntext)) { q.intents.noLoc = true; ntext = ntext.replace(/\bsem local(izacao)?\b/g, ' '); }
    if (/\b(em posse|cautelad\w*|com cautela|em cautela|cautela)\b/.test(ntext)) {
      q.intents.custody = true; ntext = ntext.replace(/\bem posse\b/g, ' ').replace(/\bcautelad\w*/g, ' ').replace(/\bcom cautela\b/g, ' ').replace(/\bem cautela\b/g, ' ').replace(/\bcautela\b/g, ' ');
    }
    if (/\bem reparo\b/.test(ntext)) { q.intents.repair = true; ntext = ntext.replace(/\bem reparo\b/g, ' '); }
    if (/\baguardando calibracao\b/.test(ntext)) { q.intents.waiting = true; ntext = ntext.replace(/\baguardando calibracao\b/g, ' '); }
    if (/\bpendencia(s)?( de data)?\b/.test(ntext)) { q.intents.pending = true; ntext = ntext.replace(/\bpendencia(s)?( de data)?\b/g, ' '); }

    var ref = opts.refDate instanceof Date && !isNaN(opts.refDate.getTime()) ? opts.refDate : (opts.refDate ? parseDateInput(opts.refDate) : null) || new Date();

    // Datas e medidas são extraídas do texto restante
    var work = ntext;
    // Faixa/medida: "0-300 mm", "0 a 300", "10 ~ 20", "300 mm", "0,02 mm", "±0,02"
    var rangeRe = /(^|[\s(])([+-]?\d+(?:[.,]\d+)?)\s*(?:mm|cm|m|pol|nm|kgf|bar|psi|kg|g)?\s*(?:~|\bate\b|\ba\b|\u2013|\u2014|-)\s*([+-]?\d+(?:[.,]\d+)?)\s*(mm|cm|pol|nm|kgf|bar|psi|kg|g)?(?=$|[\s),.;])/i;
    var rm = work.match(rangeRe);
    if (rm) {
      // Evita confundir código numérico (ex.: 422-294) com faixa quando não há unidade
      var codeLikeRange = !rm[4] && (rm[2] + rm[3]).length >= 6 && /^\d{3,}$/.test(rm[2]) && /^\d{3,}$/.test(rm[3]);
      if (!codeLikeRange) {
        var r1 = parseDecimalBR(rm[2]), r2 = parseDecimalBR(rm[3]);
        if (r1 != null && r2 != null) {
          q.measures.push({ type: 'range', min: Math.min(r1, r2), max: Math.max(r1, r2), unit: (rm[4] || '').toLowerCase(), raw: rm[0].trim() });
          work = work.replace(rm[0], rm[1] + ' ');
        }
      }
    }
    var plusMinus = work.match(/(?:^|[\s(])(?:\+|\/-|\+-|mais ou menos)\s*([+-]?\d+(?:[.,]\d+)?)\s*(mm|cm|pol|nm|kgf|bar|psi|kg|g)?(?=$|[\s),.;])/i);
    if (plusMinus) {
      var pv = parseDecimalBR(plusMinus[1]);
      if (pv != null) {
        q.measures.push({ type: 'tolerance', value: pv, min: -Math.abs(pv), max: Math.abs(pv), unit: (plusMinus[2] || '').toLowerCase(), raw: plusMinus[0].trim() });
        work = work.replace(plusMinus[0], ' ');
      }
    }
    var singleMeasureRe = /(^|[\s(])([+-]?\d+(?:[.,]\d+)?)\s*(mm|cm|pol|nm|kgf|bar|psi|kg|g)(?=$|[\s),.;])/gi;
    var sm;
    while ((sm = singleMeasureRe.exec(work)) !== null) {
      var sv = parseDecimalBR(sm[2]);
      if (sv != null) {
        q.measures.push({ type: 'value', value: sv, min: null, max: null, unit: sm[3].toLowerCase(), raw: sm[0].trim() });
      }
      work = work.replace(sm[0], sm[1] + ' ');
      singleMeasureRe.lastIndex = 0;
    }
    // Datas por extenso/numéricas no texto restante
    var tokensBefore = work.split(/[^a-z0-9\/.,+-]+/i).map(function (x) { return x.replace(/^[,.;]+|[,.;]+$/g, ''); }).filter(Boolean);
    tokensBefore.forEach(function (tok) {
      var lc = stripAccents(tok).toLowerCase();
      var absolute = /^(hoje|amanha|ontem)$/.test(lc);
      var relative = /^[+-]\d+[dmsa]$/.test(lc);
      var numericDate = /^(\d{1,2}[\/.-]\d{1,2}[\/.-]\d{2,4}|\d{8}|\d{4}-\d{2}-\d{2})$/.test(lc);
      if (absolute || relative || numericDate) {
        var dt = parseDateInput(lc, ref);
        if (dt) {
          q.dates.push({ date: dt, raw: tok });
          work = work.replace(tok, ' ');
        }
      }
    });

    // Tokens de texto restantes
    var rawTokens = work.split(/[^a-z0-9]+/i).filter(Boolean);
    for (var i = 0; i < rawTokens.length; i++) {
      var tk = rawTokens[i].toLowerCase();
      if (tk.length < 2) continue;
      if (STOP_WORDS[tk] && rawTokens.length > 1) continue;
      q.tokens.push(tk);
    }

    // Código canônico: se a consulta inteira (sem filtros) parece um código
    var compactAll = canonicalCode(original.replace(/(^|\s)-?[a-z_]+:\S+/gi, ' '));
    q.codeQuery = compactAll;
    q.looksLikeCode = /^[A-Z]{1,6}\d{2,}[A-Z0-9]*$/.test(compactAll) || /^\d{4,}$/.test(compactAll) || /^[A-Z]{2,5}$/.test(compactAll);

    q.hasQuery = q.tokens.length > 0 || q.phrases.length > 0 || q.filters.length > 0 || q.negated.length > 0 || q.dates.length > 0 || q.measures.length > 0 || q.intents.over || q.intents.soon || q.intents.ok || q.intents.noLoc || q.intents.custody || q.intents.repair || q.intents.waiting || q.intents.pending || q.orders.length > 0;
    if (!q.hasQuery && q.codeQuery) { q.tokens.push(q.codeQuery.toLowerCase()); q.hasQuery = true; }
    return q;
  }

  function getFieldMap(item, opts) {
    if (typeof opts.fields === 'function') {
      var res = opts.fields(item);
      if (res && typeof res === 'object' && !Array.isArray(res)) {
        var out = {};
        Object.keys(res).forEach(function (k) {
          if (res[k] != null) out[k] = res[k];
          var ck = fieldLabelToCanonical(k);
          if (ck !== k && res[k] != null && out[ck] == null) out[ck] = res[k];
        });
        return out;
      }
      return { text: String(res == null ? '' : res) };
    }
    if (Array.isArray(opts.fields)) {
      var map = {};
      opts.fields.forEach(function (k) { if (item && item[k] != null) map[k] = item[k]; });
      return map;
    }
    var def = {};
    FIELD_KEYS.forEach(function (k) { if (item && item[k] != null) def[k] = item[k]; });
    return def;
  }

  function mapText(map) {
    var parts = [];
    Object.keys(map).forEach(function (k) {
      var v = map[k];
      if (v == null || typeof v === 'object' || typeof v === 'function') return;
      if (k === 'min' || k === 'max' || /Url$|^id$|^rev$/.test(k)) return;
      parts.push(String(v));
    });
    return parts.join(' ');
  }

  var _hayCache = (typeof WeakMap === 'function') ? new WeakMap() : null;
  var _fieldsFnIds = (typeof WeakMap === 'function') ? new WeakMap() : null;
  var _fieldsFnSeq = 0;
  function fieldsCacheKey(opts) {
    var f = opts && opts.fields;
    if (typeof f === 'function') {
      if (!_fieldsFnIds) return 'fn';
      var id = _fieldsFnIds.get(f);
      if (!id) { id = 'f' + (++_fieldsFnSeq); _fieldsFnIds.set(f, id); }
      return id;
    }
    if (Array.isArray(f)) return 'arr:' + f.join(',');
    return 'default';
  }

  function buildHay(item, opts) {
    var codeField = opts.codeField || 'code';
    var map = getFieldMap(item, opts);
    if (map.status == null && typeof opts.getStatus === 'function') {
      try {
        var stVal = opts.getStatus(item, opts.refDate || new Date());
        if (stVal != null) map.status = stVal;
      } catch (e) {}
    }
    var text = mapText(map);
    var codeRaw = map[codeField] != null ? map[codeField] : (item && item[codeField] != null ? item[codeField] : '');
    var cacheKey = fieldsCacheKey(opts) + '|' + codeField + '|' + (map.status == null ? '' : map.status) + '|' + codeRaw + '|' + text;
    var cached = (_hayCache && item && typeof item === 'object') ? _hayCache.get(item) : null;
    if (cached && cached.key === cacheKey) return cached.hay;
    var n = norm(text);
    var words = n ? n.split(' ') : [];
    var phon = {};
    words.forEach(function (w) { if (w.length >= 4 && !/\d/.test(w)) phon[w] = phonetic(w); });
    var hay = {
      map: map,
      text: text,
      norm: n,
      compact: compact(text),
      words: words,
      wordSet: (function () { var s = {}; words.forEach(function (w) { s[w] = true; }); return s; })(),
      phon: phon,
      code: canonicalCode(codeRaw),
      codeNorm: norm(codeRaw),
      nums: itemNumbers(map, item)
    };
    if (_hayCache && item && typeof item === 'object') _hayCache.set(item, { key: cacheKey, hay: hay });
    return hay;
  }

  function tokenAgainstHay(tk, hay, opts, fuzzy, primaryOnly) {
    if (!tk) return null;
    var words = hay.words;
    var numeric = isNumericToken(tk);
    var tkNorm = numeric ? String(tk).replace(',', '.') : tk;
    var stem = numeric ? tkNorm : stemToken(tkNorm);
    var best = null;
    var consider = function (score, approx, kind, word) {
      if (!best || score > best.score) best = { score: score, approx: !!approx, kind: kind || 'text', word: word || '' };
    };
    var numericText = numeric ? String(tkNorm).replace('.', ',') : '';
    // Código exato/prefixo/subcadeia no campo código
    if (hay.code) {
      var cq = canonicalCode(tk);
      if (cq && hay.code === cq) consider(1600, false, 'code-exact', hay.code);
      else if (cq && cq.length >= 2 && hay.code.indexOf(cq) === 0) consider(1100, false, 'code-prefix', hay.code);
      else if (cq && cq.length >= 3 && hay.code.indexOf(cq) !== -1) consider(800, false, 'code-part', hay.code);
    }
    for (var i = 0; i < words.length; i++) {
      var w = words[i];
      if (w === tkNorm || (numeric && numericText && w === numericText)) { consider(130, false, 'exact', w); break; }
    }
    // Número isolado dentro da faixa de medição do instrumento (ex.: "200" acha 0-300 mm)
    if (numeric && hay.nums && hay.nums.min != null && hay.nums.max != null) {
      var nv = parseDecimalBR(tk);
      if (nv != null && nv >= hay.nums.min && nv <= hay.nums.max) consider(92, false, 'range', String(tk));
    }
    if (!best || best.score < 700) {
      for (var j = 0; j < words.length; j++) {
        var w2 = words[j];
        if (w2.indexOf(tkNorm) === 0) { consider(105, false, 'prefix', w2); break; }
      }
      if ((!best || best.score < 100) && (numeric ? tkNorm.length >= 2 : tkNorm.length >= 3)) {
        for (var k = 0; k < words.length; k++) {
          if (words[k].indexOf(tkNorm) !== -1) { consider(82, false, 'part', words[k]); break; }
        }
      }
      if ((!best || best.score < 82) && stem !== tkNorm && !numeric) {
        for (var s = 0; s < words.length; s++) {
          if (stemToken(words[s]) === stem) { consider(112, false, 'stem', words[s]); break; }
        }
      }
    }
    // Fallback para texto corrido (campos com pontuação/descrições longas)
    if (!best && !numeric && tkNorm.length >= 3 && hay.norm.indexOf(tkNorm) !== -1) {
      consider(70, false, 'contains', '');
    }
    if (fuzzy && !numeric && tkNorm.length >= 4) {
      var maxDist = tkNorm.length <= 5 ? 1 : (tkNorm.length <= 9 ? 2 : 3);
      var qphon = phonetic(tkNorm);
      for (var f = 0; f < words.length; f++) {
        var fw = words[f];
        if (fw.length < 3 || /\d/.test(fw)) continue;
        if (Math.abs(fw.length - tkNorm.length) > maxDist) {
          if (!(fw.indexOf(tkNorm) === 0 || tkNorm.indexOf(fw) === 0)) continue;
        }
        // prefixo comum longo (ex.: calibracao/calibrado)
        var minLen = Math.min(fw.length, tkNorm.length);
        var common = 0;
        while (common < minLen && fw.charAt(common) === tkNorm.charAt(common)) common++;
        if (minLen >= 5 && common >= Math.max(5, Math.ceil(minLen * 0.72))) {
          consider(60 - Math.abs(fw.length - tkNorm.length), true, 'prefix-approx', fw);
          continue;
        }
        var ph = hay.phon[fw];
        if (qphon.length >= 4 && ph && (ph === qphon || (ph.length >= 4 && (ph.indexOf(qphon) === 0 || qphon.indexOf(ph) === 0)))) {
          consider(56, true, 'phonetic', fw);
        }
        var dist = damerauLevenshtein(tkNorm, fw, maxDist);
        if (dist <= maxDist) consider(58 - dist * 8, true, 'fuzzy', fw);
        if (tkNorm.length >= 5 && fw.length >= 5) {
          var dice = diceTrigram(tkNorm, fw);
          if (dice >= 0.56) consider(36 + Math.round(dice * 22), true, 'trigram', fw);
        }
      }
    }
    return best;
  }

  function getMapValue(map, key) {
    if (map[key] != null) return map[key];
    var ck = fieldLabelToCanonical(key);
    if (map[ck] != null) return map[ck];
    var keys = Object.keys(map);
    for (var i = 0; i < keys.length; i++) {
      if (fieldLabelToCanonical(keys[i]) === ck) return map[keys[i]];
    }
    return null;
  }

  function fieldText(map, key) {
    var v = getMapValue(map, key);
    if (v == null) return '';
    if (typeof v === 'object') { try { return String(v.label || v.name || v.value || ''); } catch (e) { return ''; } }
    return String(v);
  }

  function matchFilter(f, hay) {
    var value = '';
    if (f.field === 'any' || f.field === '*') value = hay.text;
    else {
      var v = getMapValue(hay.map, f.field);
      if (v != null && typeof v !== 'object') value = String(v);
      else if (f.field === 'resp') {
        value = fieldText(hay.map, 'resp') + ' ' + fieldText(hay.map, 'responsavel') + ' ' + fieldText(hay.map, 'tecnico');
      }
    }
    if (!value) return false;
    var nv = norm(value);
    var target = f.norm || norm(f.value);
    if (!target) return true;
    if (nv === target) return true;
    if (nv.indexOf(target) !== -1) return true;
    var targetTokens = target.split(' ').filter(Boolean);
    var valWords = nv.split(' ').filter(Boolean);
    for (var i = 0; i < targetTokens.length; i++) {
      var tt = targetTokens[i];
      var ok = false;
      for (var j = 0; j < valWords.length; j++) {
        if (valWords[j] === tt || valWords[j].indexOf(tt) !== -1 || tt.indexOf(valWords[j]) === 0) { ok = true; break; }
        if (tt.length >= 4 && valWords[j].length >= 4) {
          var md = tt.length <= 5 ? 1 : 2;
          if (damerauLevenshtein(tt, valWords[j], md) <= md) { ok = true; break; }
          if (diceTrigram(tt, valWords[j]) >= 0.62) { ok = true; break; }
        }
      }
      if (!ok) return false;
    }
    return true;
  }

  function matchIntent(intent, hay) {
    var status = fieldText(hay.map, 'status');
    var statusHay = status ? norm(status) : hay.norm;
    if (intent === 'over') return /vencid|atrasad/.test(statusHay);
    if (intent === 'soon') return /proxima|proximo|a vencer/.test(statusHay);
    if (intent === 'ok') return /em dia/.test(statusHay);
    if (intent === 'waiting') return /aguardando calibracao/.test(statusHay);
    if (intent === 'repair') return /em reparo/.test(statusHay);
    if (intent === 'pending') return /pendencia de data|pendencia/.test(statusHay);
    if (intent === 'noLoc') return !String(fieldText(hay.map, 'local')).trim();
    if (intent === 'custody') {
      var hasCust = getMapValue(hay.map, 'hasCustody');
      if (typeof hasCust === 'boolean') return hasCust;
      var ch = fieldText(hay.map, 'custodyHolder') || fieldText(hay.map, 'custodia') || fieldText(hay.map, 'posse');
      return Boolean(String(ch || '').trim());
    }
    return true;
  }

  function itemNumbers(map, item) {
    var minRaw = getMapValue(map, 'min');
    var maxRaw = getMapValue(map, 'max');
    if ((minRaw == null || minRaw === '') && item) minRaw = item.min;
    if ((maxRaw == null || maxRaw === '') && item) maxRaw = item.max;
    var min = parseDecimalBR(minRaw), max = parseDecimalBR(maxRaw);
    if (min != null && max != null && min > max) { var t = min; min = max; max = t; }
    return { min: min, max: max };
  }

  var KNOWN_UNITS = { mm: 1, cm: 1, m: 1, pol: 1, nm: 1, kgf: 1, bar: 1, psi: 1, kg: 1, g: 1, n: 1 };

  function measureUnitCompatible(unit, hay) {
    if (!unit) return true;
    var wanted = norm(unit);
    if (!wanted) return true;
    var words = hay.words || [];
    var hayUnits = [];
    for (var i = 0; i < words.length; i++) {
      if (KNOWN_UNITS[words[i]]) hayUnits.push(words[i]);
    }
    if (!hayUnits.length) return true;
    for (var j = 0; j < hayUnits.length; j++) {
      if (hayUnits[j] === wanted) return true;
    }
    return false;
  }

  function matchMeasure(m, hay, item) {
    var map = hay.map;
    if (m.unit && !measureUnitCompatible(m.unit, hay)) return false;
    var nums = itemNumbers(map, item);
    if (m.type === 'range') {
      if (nums.min == null || nums.max == null) return false;
      return nums.min <= m.min && nums.max >= m.max;
    }
    if (m.type === 'tolerance') {
      if (nums.min == null || nums.max == null) {
        var txt = mapText(map);
        return norm(txt).indexOf(norm(formatDecimalBR(m.value))) !== -1;
      }
      return nums.min <= m.max && nums.max >= m.min;
    }
    if (m.type === 'value') {
      if (nums.min != null && nums.max != null) return nums.min <= m.value && nums.max >= m.value;
      var t = mapText(map).replace(/,/g, '.');
      var needle = String(m.value);
      return t.indexOf(needle) !== -1;
    }
    return true;
  }

  function matchDates(dates, map, item) {
    if (!dates || !dates.length) return true;
    var dateVals = [];
    var keys = Object.keys(map);
    for (var i = 0; i < keys.length; i++) {
      if (!/(date|data|cal|validade|venc|created|updated|ts)/i.test(keys[i])) continue;
      var v = map[keys[i]];
      if (v == null) continue;
      if (v instanceof Date) dateVals.push(v);
      else {
        var s = String(v);
        if (/\d{4}-\d{2}-\d{2}T/.test(s) || s.length >= 6) {
          var parsed = parseDateInput(s, null);
          if (parsed) dateVals.push(parsed);
        }
      }
    }
    if (!dateVals.length && item) {
      ['proxCal', 'custodyDate', 'lastCal', 'datePrev', 'dateEnvio', 'dateRetorno', 'newCalDate'].forEach(function (k) {
        var p = parseDateInput(item[k], null);
        if (p) dateVals.push(p);
      });
    }
    if (!dateVals.length) return false;
    return dates.every(function (d) { return dateVals.some(function (v) { return sameDay(v, d.date); }); });
  }

  function scoreOne(item, parsed, opts, fuzzyEnabled, index) {
    var hay = buildHay(item, opts);
    if (!hay.norm && !hay.code) {
      if (!parsed.hasQuery) return { item: item, score: 0, exactCode: false, approx: false, index: index, hay: hay };
      return null;
    }
    var approx = false;
    var score = 0;
    var exactCode = false;
    var codeQ = parsed.codeQuery;

    // Código exato: prioridade máxima
    if (codeQ && hay.code && hay.code === canonicalCode(codeQ) && codeQ.length >= 2) {
      exactCode = true;
      score += 10000;
    }

    // Intenções
    for (var ik in parsed.intents) {
      if (parsed.intents[ik] && !matchIntent(ik, hay)) return null;
    }
    if (parsed.intents.over || parsed.intents.soon || parsed.intents.ok || parsed.intents.waiting || parsed.intents.repair || parsed.intents.pending) score += 45;
    if (parsed.intents.custody || parsed.intents.noLoc) score += 35;

    // Filtros de campo
    for (var fi = 0; fi < parsed.filters.length; fi++) {
      var f = parsed.filters[fi];
      var mf = matchFilter(f, hay);
      if (f.neg ? mf : !mf) return null;
      if (!f.neg) score += 150;
    }
    // Termos negados
    for (var ni = 0; ni < parsed.negated.length; ni++) {
      var neg = parsed.negated[ni];
      if (!neg.term) continue;
      var h = tokenAgainstHay(neg.term, hay, opts, false, false);
      if (h && h.score >= 70) return null;
    }

    // Frases
    for (var pi = 0; pi < parsed.phrases.length; pi++) {
      var ph = parsed.phrases[pi];
      if (!ph) continue;
      if (hay.norm.indexOf(ph) === -1) {
        var phTokens = ph.split(' ').filter(Boolean);
        var phOk = phTokens.length > 0;
        for (var pt = 0; pt < phTokens.length && phOk; pt++) {
          var pr = tokenAgainstHay(phTokens[pt], hay, opts, fuzzyEnabled, false);
          if (!pr) phOk = false;
        }
        if (!phOk) return null;
        score += 40;
        approx = true;
      } else {
        score += 180;
      }
    }

    // Medidas / faixas
    for (var mi = 0; mi < parsed.measures.length; mi++) {
      if (!matchMeasure(parsed.measures[mi], hay, item)) return null;
      score += 170;
    }

    // Datas
    if (parsed.dates.length && !matchDates(parsed.dates, hay.map, item)) return null;
    if (parsed.dates.length) score += 160;

    // Tokens de texto (AND em qualquer ordem)
    var primaryKeys = opts.primaryFields || ['code', 'desc'];
    var primaryText = '';
    for (var pk = 0; pk < primaryKeys.length; pk++) primaryText += ' ' + fieldText(hay.map, primaryKeys[pk]);
    var primaryNorm = norm(primaryText);
    var primaryWords = primaryNorm ? primaryNorm.split(' ') : [];
    var primaryHay = { code: hay.code, words: primaryWords, norm: primaryNorm, phon: hay.phon };
    var textScore = 0;
    for (var ti = 0; ti < parsed.tokens.length; ti++) {
      var tk = parsed.tokens[ti];
      var hit = tokenAgainstHay(tk, hay, opts, fuzzyEnabled, false);
      if (!hit) return null;
      score += hit.score;
      textScore += hit.score;
      if (hit.approx) approx = true;
      if (primaryNorm) {
        var hitP = tokenAgainstHay(tk, primaryHay, opts, false, true);
        if (hitP) score += Math.min(80, Math.round(hitP.score * 0.35));
      }
    }

    if (!parsed.tokens.length && score === 0 && !exactCode) {
      if (!parsed.hasQuery) return { item: item, score: 0, exactCode: false, approx: false, index: index, hay: hay };
      score += 100;
    }
    if (score <= 0) return null;
    return { item: item, score: score, exactCode: exactCode, approx: approx, index: index, hay: hay, textScore: textScore };
  }

  function defaultCompare(a, b) {
    if (b.exactCode !== a.exactCode) return (b.exactCode ? 1 : 0) - (a.exactCode ? 1 : 0);
    if (b.score !== a.score) return b.score - a.score;
    return a.index - b.index;
  }

  function sortMatches(matches, parsed, opts) {
    var order = parsed && parsed.orders && parsed.orders.length ? parsed.orders[0] : null;
    if (!order) { matches.sort(defaultCompare); return matches; }
    var dir = order.dir === 'desc' ? -1 : 1;
    var field = order.field;
    var valOf = function (it) {
      if (!it) return '';
      if (field === 'validade' || field === 'proxcal' || field === 'proxCal') {
        var d = parseDateInput(it.proxCal || it.validade, null);
        return d ? d.getTime() : 9e15;
      }
      if (field === 'status') {
        var ref = opts && opts.refDate instanceof Date ? opts.refDate : new Date();
        return typeof opts.getStatus === 'function' ? opts.getStatus(it, ref) : String(it.status || '');
      }
      if (field === 'local') return String(it.local || '');
      if (field === 'setor') return String(it.setor || '');
      if (field === 'desc' || field === 'descricao') return String(it.desc || '');
      if (field === 'codigo') return String(it.code || '');
      return String(it[field] || '');
    };
    matches.sort(function (a, b) {
      var va = valOf(a.item), vb = valOf(b.item);
      if (typeof va === 'number' && typeof vb === 'number') return ((va - vb) || (a.index - b.index)) * dir;
      return PT_COLLATOR_COPY().compare(String(va), String(vb)) * dir || (a.index - b.index);
    });
    return matches;
  }

  /**
   * Executa busca tolerante em uma lista.
   * opts: { fields, codeField, refDate, getStatus, exactOnly, allowFuzzy, limit,
   *         filter(item, parsed), compare }
   */
  function search(items, raw, opts) {
    opts = opts || {};
    var list = Array.isArray(items) ? items : [];
    var parsed = parseQuery(raw, opts);
    if (!parsed.hasQuery) {
      var all = list.map(function (it, idx) { return { item: it, score: 0, exactCode: false, approx: false, index: idx }; });
      var totalAll = list.length;
      if (opts.limit && opts.limit > 0) all = all.slice(0, opts.limit);
      return { matches: all, items: all.map(function (m) { return m.item; }), total: totalAll, fuzzyUsed: false, exactCount: totalAll, parsed: parsed, hasQuery: false };
    }
    var pool = list;
    if (typeof opts.filter === 'function') {
      pool = [];
      for (var fi = 0; fi < list.length; fi++) {
        try { if (opts.filter(list[fi], parsed)) pool.push(list[fi]); } catch (e) {}
      }
    }
    var exactMatches = [];
    for (var i = 0; i < pool.length; i++) {
      var r = scoreOne(pool[i], parsed, opts, false, i);
      if (r) exactMatches.push(r);
    }
    var fuzzyUsed = false;
    var matches = exactMatches;
    if (!exactMatches.length && !opts.exactOnly && opts.allowFuzzy !== false) {
      var tokenHasFuzzyCandidate = parsed.tokens.some(function (t) { return !isNumericToken(t) && t.length >= 4; }) || (parsed.codeQuery.length >= 5 && !parsed.measures.length && !parsed.dates.length);
      if (tokenHasFuzzyCandidate) {
        var fuzzyMatches = [];
        for (var j = 0; j < pool.length; j++) {
          var rf = scoreOne(pool[j], parsed, opts, true, j);
          if (rf && rf.approx) fuzzyMatches.push(rf);
        }
        if (fuzzyMatches.length) { matches = fuzzyMatches; fuzzyUsed = true; }
      }
    }
    if (typeof opts.compare === 'function') matches.sort(opts.compare);
    else sortMatches(matches, parsed, opts);
    var total = matches.length;
    if (opts.limit && opts.limit > 0) matches = matches.slice(0, opts.limit);
    return {
      matches: matches,
      items: matches.map(function (m) { return m.item; }),
      total: total,
      fuzzyUsed: fuzzyUsed,
      exactCount: exactMatches.length,
      parsed: parsed,
      hasQuery: true
    };
  }

  function escapeHtml(v) {
    return String(v == null ? '' : v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function foldChar(ch) {
    var n = ch.normalize('NFD');
    return (n.charAt(0) || ch).toLowerCase();
  }

  function highlight(text, raw, opts) {
    var str = String(text == null ? '' : text);
    var pq = typeof raw === 'string' ? parseQuery(raw, opts) : (raw || {});
    var terms = [];
    (pq.tokens || []).forEach(function (t) { if (t && t.length >= 2) terms.push(t); });
    (pq.phrases || []).forEach(function (p) { p.split(' ').forEach(function (t) { if (t && t.length >= 2) terms.push(t); }); });
    var seen = {};
    terms = terms.filter(function (t) { t = t.toLowerCase(); if (seen[t]) return false; seen[t] = true; return true; });
    if (!terms.length) return escapeHtml(str);
    var folded = '';
    for (var i = 0; i < str.length; i++) folded += foldChar(str.charAt(i));
    var ranges = [];
    terms.forEach(function (tk) {
      var needle = stripAccents(tk).toLowerCase();
      if (!needle) return;
      var from = 0, pos;
      var found = 0;
      while ((pos = folded.indexOf(needle, from)) !== -1 && found < 8) {
        ranges.push([pos, pos + needle.length]);
        from = pos + Math.max(1, needle.length);
        found++;
      }
    });
    if (!ranges.length) return escapeHtml(str);
    ranges.sort(function (a, b) { return a[0] - b[0] || b[1] - a[1]; });
    var merged = [];
    ranges.forEach(function (r) {
      var last = merged[merged.length - 1];
      if (last && r[0] <= last[1]) last[1] = Math.max(last[1], r[1]);
      else merged.push([r[0], r[1]]);
    });
    var out = '';
    var cursor = 0;
    merged.forEach(function (r) {
      out += escapeHtml(str.slice(cursor, r[0]));
      out += '<mark class="vs-hl">' + escapeHtml(str.slice(r[0], r[1])) + '</mark>';
      cursor = r[1];
    });
    out += escapeHtml(str.slice(cursor));
    return out;
  }

  function similarity(a, b) {
    var na = norm(a), nb = norm(b);
    if (!na || !nb) return 0;
    if (na === nb) return 1;
    if (na.indexOf(nb) === 0 || nb.indexOf(na) === 0) return 0.92;
    if (na.indexOf(nb) !== -1 || nb.indexOf(na) !== -1) return 0.84;
    var maxLen = Math.max(na.length, nb.length);
    var dl = 1 - Math.min(1, damerauLevenshtein(na, nb) / maxLen);
    var dice = diceTrigram(na, nb);
    var ph = (na.length >= 4 && nb.length >= 4 && phonetic(na) === phonetic(nb)) ? 0.88 : 0;
    return Math.max(dl, dice, ph);
  }

  function suggest(raw, options, opts) {
    opts = opts || {};
    var list = Array.isArray(options) ? options : [];
    var limit = opts.limit || 3;
    var threshold = opts.threshold == null ? 0.56 : opts.threshold;
    var q = norm(raw);
    if (!q) return [];
    var out = [];
    for (var i = 0; i < list.length; i++) {
      var val = list[i];
      var label = typeof val === 'string' ? val : String(val && (val.label || val.value || val.code || val.name) || '');
      var sim = similarity(raw, label);
      if (typeof val === 'object' && val.aliases) {
        val.aliases.forEach(function (a) { sim = Math.max(sim, similarity(raw, a) * 0.96); });
      }
      if (sim >= threshold) out.push({ value: val, label: label, similarity: sim, score: sim });
    }
    out.sort(function (a, b) { return b.score - a.score || a.label.localeCompare(b.label, 'pt-BR'); });
    return out.slice(0, limit);
  }

  function bestMatch(raw, options) {
    var s = suggest(raw, options, { limit: 1, threshold: 0.6 });
    return s.length ? s[0] : null;
  }

  function canonicalKey(s) {
    return norm(s);
  }

  /**
   * Atualiza uma região aria-live de status de busca e sinaliza modo aproximado.
   */
  function announce(inputEl, result, extra) {
    if (!inputEl || !inputEl.id) return;
    try {
      var id = 'vs-status-' + inputEl.id;
      var el = document.getElementById(id);
      if (!el) {
        el = document.createElement('div');
        el.id = id;
        el.className = 'vs-search-status sr-only';
        el.setAttribute('role', 'status');
        el.setAttribute('aria-live', 'polite');
        el.setAttribute('data-vs-for', inputEl.id);
        if (inputEl.parentNode) inputEl.parentNode.appendChild(el);
      }
      var hasQ = Boolean(result && result.hasQuery);
      var msg = '';
      if (hasQ) {
        msg = (result.total || 0) + ' resultado(s)' + (extra ? ' — ' + extra : '') + (result.fuzzyUsed ? ' — correspondência aproximada' : '');
      }
      el.textContent = msg;
      inputEl.setAttribute('aria-describedby', id);
      inputEl.classList.toggle('vs-approx', Boolean(result && result.fuzzyUsed));
      var wrap = inputEl.closest ? inputEl.closest('.vs-search-wrap') : null;
      if (wrap) wrap.classList.toggle('is-approx', Boolean(result && result.fuzzyUsed));
    } catch (e) {}
  }

  function parseDateField(raw, refDate) {
    var d = parseDateInput(raw, refDate);
    if (!d) return null;
    return String(d.getDate()).padStart(2, '0') + '/' + String(d.getMonth() + 1).padStart(2, '0') + '/' + d.getFullYear();
  }

  function normalizeMeasureInput(raw) {
    var s = String(raw == null ? '' : raw).trim();
    if (!s) return '';
    var n = parseDecimalBR(s);
    return n == null ? s : formatDecimalBR(n);
  }

  var api = {
    version: '1.0.0',
    norm: norm,
    stripAccents: stripAccents,
    compact: compact,
    canonicalCode: canonicalCode,
    canonicalKey: canonicalKey,
    tokenize: tokenize,
    parseDecimalBR: parseDecimalBR,
    formatDecimalBR: formatDecimalBR,
    parseDateInput: parseDateInput,
    parseDateField: parseDateField,
    normalizeMeasureInput: normalizeMeasureInput,
    parseQuery: parseQuery,
    search: search,
    highlight: highlight,
    similarity: similarity,
    suggest: suggest,
    bestMatch: bestMatch,
    announce: announce,
    damerauLevenshtein: damerauLevenshtein,
    phonetic: phonetic,
    diceTrigram: diceTrigram,
    STATUS_ALIASES: STATUS_ALIASES,
    STOP_WORDS: STOP_WORDS
  };

  root.VoithSearch = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
