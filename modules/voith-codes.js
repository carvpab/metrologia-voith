/* ============================================================================
 * VOITH TURBO — VOITH CODES (v1.0)
 * Geradores locais/offline de QR Code (Modelo 2, modo Byte) e Code 128.
 * Sem dependências externas, sem CDN, funciona em Node (testes) e navegador.
 * Expõe: window.VoithCodes (navegador) e module.exports (Node).
 * ============================================================================ */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module && module.exports) module.exports = api;
  if (typeof window !== 'undefined') window.VoithCodes = api;
  else if (root) root.VoithCodes = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  /* ===================== QR CODE (ISO/IEC 18004) ===================== */

  // [ecCodewordsPerBlock, [[count, dataCodewords], ...]]
  var QR_TABLE = {
    1: { L: [7, [[1, 19]]], M: [10, [[1, 16]]], Q: [13, [[1, 13]]], H: [17, [[1, 9]]] },
    2: { L: [10, [[1, 34]]], M: [16, [[1, 28]]], Q: [22, [[1, 22]]], H: [28, [[1, 16]]] },
    3: { L: [15, [[1, 55]]], M: [26, [[1, 44]]], Q: [18, [[2, 17]]], H: [22, [[2, 13]]] },
    4: { L: [20, [[1, 80]]], M: [18, [[2, 32]]], Q: [26, [[2, 24]]], H: [16, [[4, 9]]] },
    5: { L: [26, [[1, 108]]], M: [24, [[2, 43]]], Q: [18, [[2, 15], [2, 16]]], H: [22, [[2, 11], [2, 12]]] },
    6: { L: [18, [[2, 68]]], M: [16, [[4, 27]]], Q: [24, [[4, 19]]], H: [28, [[4, 15]]] },
    7: { L: [20, [[2, 78]]], M: [18, [[4, 31]]], Q: [18, [[2, 14], [4, 15]]], H: [26, [[4, 13], [1, 14]]] },
    8: { L: [24, [[2, 97]]], M: [22, [[2, 38], [2, 39]]], Q: [22, [[4, 18], [2, 19]]], H: [26, [[4, 14], [2, 15]]] },
    9: { L: [30, [[2, 116]]], M: [22, [[3, 36], [2, 37]]], Q: [20, [[4, 16], [4, 17]]], H: [24, [[4, 12], [4, 13]]] },
    10: { L: [18, [[2, 68], [2, 69]]], M: [26, [[4, 43], [1, 44]]], Q: [24, [[6, 19], [2, 20]]], H: [28, [[6, 15], [2, 16]]] }
  };
  var QR_ECC_FORMAT = { L: 1, M: 0, Q: 3, H: 2 };

  // Galois Field GF(256) com polinômio primitivo 0x11D
  var GF_EXP = new Uint8Array(512);
  var GF_LOG = new Uint8Array(256);
  (function () {
    var x = 1;
    for (var i = 0; i < 255; i++) {
      GF_EXP[i] = x;
      GF_LOG[x] = i;
      x <<= 1;
      if (x & 0x100) x ^= 0x11d;
    }
    for (var j = 255; j < 512; j++) GF_EXP[j] = GF_EXP[j - 255];
  })();

  function gfMul(a, b) {
    if (a === 0 || b === 0) return 0;
    return GF_EXP[GF_LOG[a] + GF_LOG[b]];
  }

  var _genCache = {};
  function rsGenerator(degree) {
    if (_genCache[degree]) return _genCache[degree];
    var poly = [1];
    for (var i = 0; i < degree; i++) {
      var next = new Array(poly.length + 1);
      for (var k = 0; k < next.length; k++) next[k] = 0;
      var root = GF_EXP[i];
      for (var j = 0; j < poly.length; j++) {
        next[j] ^= poly[j];
        next[j + 1] ^= gfMul(poly[j], root);
      }
      poly = next;
    }
    _genCache[degree] = poly;
    return poly;
  }

  function rsRemainder(data, ecLen) {
    var gen = rsGenerator(ecLen);
    var rem = new Array(ecLen);
    for (var i = 0; i < ecLen; i++) rem[i] = 0;
    for (var d = 0; d < data.length; d++) {
      var factor = data[d] ^ rem[0];
      for (var j = 0; j < ecLen - 1; j++) rem[j] = rem[j + 1];
      rem[ecLen - 1] = 0;
      if (factor !== 0) {
        for (var k = 0; k < ecLen; k++) rem[k] ^= gfMul(gen[k + 1], factor);
      }
    }
    return rem;
  }

  function utf8Bytes(str) {
    if (typeof TextEncoder !== 'undefined') {
      return Array.prototype.slice.call(new TextEncoder().encode(String(str)));
    }
    var out = [];
    var s = unescape(encodeURIComponent(String(str)));
    for (var i = 0; i < s.length; i++) out.push(s.charCodeAt(i));
    return out;
  }

  function qrDataCapacity(version, ecc) {
    var spec = QR_TABLE[version] && QR_TABLE[version][ecc];
    if (!spec) return 0;
    var total = 0;
    spec[1].forEach(function (g) { total += g[0] * g[1]; });
    return total;
  }

  function pickQrVersion(bytesLen, ecc, requestedVersion) {
    var start = requestedVersion ? requestedVersion : 1;
    var end = requestedVersion ? requestedVersion : 10;
    for (var v = start; v <= end; v++) {
      if (!QR_TABLE[v] || !QR_TABLE[v][ecc]) continue;
      var dataBits = qrDataCapacity(v, ecc) * 8;
      var countBits = v <= 9 ? 8 : 16;
      var needed = 4 + countBits + bytesLen * 8;
      if (needed <= dataBits) return v;
    }
    return 0;
  }

  function buildQrCodewords(bytes, version, ecc) {
    var spec = QR_TABLE[version][ecc];
    var ecLen = spec[0];
    var groups = spec[1];
    var totalData = qrDataCapacity(version, ecc);

    var bits = [];
    function appendBits(val, len) {
      for (var i = len - 1; i >= 0; i--) bits.push((val >>> i) & 1);
    }
    appendBits(4, 4); // modo Byte
    appendBits(bytes.length, version <= 9 ? 8 : 16);
    for (var i = 0; i < bytes.length; i++) appendBits(bytes[i], 8);

    var maxBits = totalData * 8;
    var term = Math.min(4, maxBits - bits.length);
    for (var t = 0; t < term; t++) bits.push(0);
    while (bits.length % 8 !== 0) bits.push(0);

    var dataCw = [];
    for (var p = 0; p < bits.length; p += 8) {
      var b = 0;
      for (var q = 0; q < 8; q++) b = (b << 1) | bits[p + q];
      dataCw.push(b);
    }
    var padByte = 0xec;
    while (dataCw.length < totalData) {
      dataCw.push(padByte);
      padByte = padByte === 0xec ? 0x11 : 0xec;
    }

    // Divide em blocos conforme a tabela
    var blocks = [];
    var offset = 0;
    for (var g = 0; g < groups.length; g++) {
      var count = groups[g][0];
      var dlen = groups[g][1];
      for (var c = 0; c < count; c++) {
        var dat = dataCw.slice(offset, offset + dlen);
        offset += dlen;
        blocks.push({ data: dat, ec: rsRemainder(dat, ecLen) });
      }
    }

    // Intercalação
    var out = [];
    var maxD = 0;
    blocks.forEach(function (bl) { if (bl.data.length > maxD) maxD = bl.data.length; });
    for (var di = 0; di < maxD; di++) {
      for (var bi = 0; bi < blocks.length; bi++) {
        if (di < blocks[bi].data.length) out.push(blocks[bi].data[di]);
      }
    }
    for (var ei = 0; ei < ecLen; ei++) {
      for (var bj = 0; bj < blocks.length; bj++) out.push(blocks[bj].ec[ei]);
    }
    return out;
  }

  function qrAlignmentPositions(version, size) {
    if (version === 1) return [];
    var numAlign = Math.floor(version / 7) + 2;
    var step = Math.ceil((version * 4 + 4) / (numAlign * 2 - 2)) * 2;
    var result = [6];
    for (var pos = size - 7; result.length < numAlign; pos -= step) {
      result.splice(1, 0, pos);
    }
    return result;
  }

  function maskBit(mask, x, y) {
    switch (mask) {
      case 0: return (x + y) % 2 === 0;
      case 1: return y % 2 === 0;
      case 2: return x % 3 === 0;
      case 3: return (x + y) % 3 === 0;
      case 4: return (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0;
      case 5: return (x * y) % 2 + (x * y) % 3 === 0;
      case 6: return ((x * y) % 2 + (x * y) % 3) % 2 === 0;
      case 7: return ((x + y) % 2 + (x * y) % 3) % 2 === 0;
      default: return false;
    }
  }

  function qrPenaltyScore(modules, size) {
    var score = 0;
    var x, y, run, color;

    // Regra 1: 5+ módulos consecutivos da mesma cor
    for (y = 0; y < size; y++) {
      run = 1; color = modules[y][0];
      for (x = 1; x < size; x++) {
        if (modules[y][x] === color) {
          run++;
          if (run === 5) score += 3;
          else if (run > 5) score += 1;
        } else { color = modules[y][x]; run = 1; }
      }
    }
    for (x = 0; x < size; x++) {
      run = 1; color = modules[0][x];
      for (y = 1; y < size; y++) {
        if (modules[y][x] === color) {
          run++;
          if (run === 5) score += 3;
          else if (run > 5) score += 1;
        } else { color = modules[y][x]; run = 1; }
      }
    }

    // Regra 2: blocos 2x2 da mesma cor
    for (y = 0; y < size - 1; y++) {
      for (x = 0; x < size - 1; x++) {
        var c = modules[y][x];
        if (c === modules[y][x + 1] && c === modules[y + 1][x] && c === modules[y + 1][x + 1]) score += 3;
      }
    }

    // Regra 3: padrão semelhante ao localizador (1:1:3:1:1 com 4 claros)
    function matchFinderLine(line) {
      var count = 0;
      var s = line.join('');
      var pats = ['10111010000', '00001011101'];
      for (var i = 0; i < s.length; i++) {
        for (var k = 0; k < pats.length; k++) {
          if (s.substr(i, 11) === pats[k]) count++;
        }
      }
      return count;
    }
    for (y = 0; y < size; y++) score += matchFinderLine(modules[y]) * 40;
    for (x = 0; x < size; x++) {
      var col = [];
      for (y = 0; y < size; y++) col.push(modules[y][x]);
      score += matchFinderLine(col) * 40;
    }

    // Regra 4: equilíbrio claro/escuro
    var dark = 0;
    for (y = 0; y < size; y++) for (x = 0; x < size; x++) if (modules[y][x]) dark++;
    var total = size * size;
    var pct = (dark * 100) / total;
    var k = Math.floor(Math.abs(pct - 50) / 5);
    score += k * 10;
    return score;
  }

  function encodeQR(text, opts) {
    opts = opts || {};
    var ecc = String(opts.ecc || 'M').toUpperCase();
    if (!QR_ECC_FORMAT.hasOwnProperty(ecc)) ecc = 'M';
    var bytes = utf8Bytes(text == null ? '' : text);
    var requested = opts.version ? Math.max(1, Math.min(10, Number(opts.version) || 0)) : 0;
    var version = pickQrVersion(bytes.length, ecc, requested);
    if (!version) throw new Error('Conteúdo muito longo para QR (máx. versão 10 / ' + ecc + ').');
    var size = version * 4 + 17;

    var modules = [];
    var isFn = [];
    for (var r = 0; r < size; r++) {
      modules.push(new Array(size).fill(0));
      isFn.push(new Array(size).fill(false));
    }
    function setFn(x, y, dark) {
      if (x < 0 || y < 0 || x >= size || y >= size) return;
      modules[y][x] = dark ? 1 : 0;
      isFn[y][x] = true;
    }

    // Localizadores + separadores
    function placeFinder(cx, cy) {
      for (var dy = -1; dy <= 7; dy++) {
        for (var dx = -1; dx <= 7; dx++) {
          var x = cx + dx, y = cy + dy;
          if (x < 0 || y < 0 || x >= size || y >= size) continue;
          var dark = false;
          if (dx >= 0 && dx <= 6 && dy >= 0 && dy <= 6) {
            dark = (dx === 0 || dx === 6 || dy === 0 || dy === 6 ||
              (dx >= 2 && dx <= 4 && dy >= 2 && dy <= 4));
          }
          setFn(x, y, dark);
        }
      }
    }
    placeFinder(0, 0);
    placeFinder(size - 7, 0);
    placeFinder(0, size - 7);

    // Tempo (timing)
    for (var ti = 8; ti < size - 8; ti++) {
      if (!isFn[6][ti]) setFn(ti, 6, ti % 2 === 0);
      if (!isFn[ti][6]) setFn(6, ti, ti % 2 === 0);
    }

    // Alinhamento
    var align = qrAlignmentPositions(version, size);
    for (var ai = 0; ai < align.length; ai++) {
      for (var aj = 0; aj < align.length; aj++) {
        var ax = align[ai], ay = align[aj];
        if ((ax === 6 && ay === 6) || (ax === 6 && ay === size - 7) || (ax === size - 7 && ay === 6)) continue;
        for (var ddy = -2; ddy <= 2; ddy++) {
          for (var ddx = -2; ddx <= 2; ddx++) {
            var dist = Math.max(Math.abs(ddx), Math.abs(ddy));
            setFn(ax + ddx, ay + ddy, dist !== 1);
          }
        }
      }
    }

    // Reserva de format info (será preenchida após a escolha da máscara)
    for (var fi = 0; fi <= 5; fi++) setFn(8, fi, false);
    setFn(8, 7, false); setFn(8, 8, false); setFn(7, 8, false);
    for (var fj = 9; fj < 15; fj++) setFn(14 - fj, 8, false);
    for (var fk = 0; fk < 8; fk++) setFn(size - 1 - fk, 8, false);
    for (var fl = 8; fl < 15; fl++) setFn(8, size - 15 + fl, false);
    setFn(8, size - 8, true); // módulo escuro fixo

    // Info de versão (>= 7)
    if (version >= 7) {
      var rem = version;
      for (var vi = 0; vi < 12; vi++) rem = (rem << 1) ^ ((rem >>> 11) * 0x1f25);
      var vbits = (version << 12) | rem;
      for (var vb = 0; vb < 18; vb++) {
        var bit = (vbits >>> vb) & 1;
        var a = size - 11 + (vb % 3);
        var b = Math.floor(vb / 3);
        setFn(a, b, bit === 1);
        setFn(b, a, bit === 1);
      }
    }

    // Colocação dos dados (zigzag)
    var codewords = buildQrCodewords(bytes, version, ecc);
    var allBits = [];
    for (var ci = 0; ci < codewords.length; ci++) {
      for (var bitIdx = 7; bitIdx >= 0; bitIdx--) allBits.push((codewords[ci] >>> bitIdx) & 1);
    }
    var bitPos = 0;
    for (var right = size - 1; right >= 1; right -= 2) {
      if (right === 6) right = 5;
      for (var vert = 0; vert < size; vert++) {
        for (var j = 0; j < 2; j++) {
          var x2 = right - j;
          var upward = ((right + 1) & 2) === 0;
          var y2 = upward ? size - 1 - vert : vert;
          if (!isFn[y2][x2]) {
            var v = 0;
            if (bitPos < allBits.length) { v = allBits[bitPos]; bitPos++; }
            modules[y2][x2] = v;
          }
        }
      }
    }

    function applyMask(mask) {
      var copy = modules.map(function (row) { return row.slice(); });
      for (var y = 0; y < size; y++) {
        for (var x = 0; x < size; x++) {
          if (!isFn[y][x] && maskBit(mask, x, y)) copy[y][x] ^= 1;
        }
      }
      // Formatação (2 bits ECC + 3 bits máscara + BCH 10 + XOR)
      var data = (QR_ECC_FORMAT[ecc] << 3) | mask;
      var rem2 = data;
      for (var i = 0; i < 10; i++) rem2 = (rem2 << 1) ^ ((rem2 >>> 9) * 0x537);
      var fbits = ((data << 10) | (rem2 & 0x3ff)) ^ 0x5412;
      function bitAt(idx) { return (fbits >>> idx) & 1; }
      function put(x, y, val) { copy[y][x] = val ? 1 : 0; }
      for (var p1 = 0; p1 <= 5; p1++) put(8, p1, bitAt(p1));
      put(8, 7, bitAt(6)); put(8, 8, bitAt(7)); put(7, 8, bitAt(8));
      for (var p2 = 9; p2 < 15; p2++) put(14 - p2, 8, bitAt(p2));
      for (var p3 = 0; p3 < 8; p3++) put(size - 1 - p3, 8, bitAt(p3));
      for (var p4 = 8; p4 < 15; p4++) put(8, size - 15 + p4, bitAt(p4));
      put(8, size - 8, 1);
      return copy;
    }

    var bestMask = 0, bestScore = Infinity, bestModules = null;
    if (opts.mask != null && opts.mask >= 0 && opts.mask <= 7 && opts.mask !== '') {
      bestMask = Number(opts.mask);
      bestModules = applyMask(bestMask);
    } else {
      for (var m = 0; m < 8; m++) {
        var cand = applyMask(m);
        var sc = qrPenaltyScore(cand, size);
        if (sc < bestScore) { bestScore = sc; bestMask = m; bestModules = cand; }
      }
    }
    return { size: size, version: version, ecc: ecc, mask: bestMask, modules: bestModules };
  }

  function xmlEscape(v) {
    return String(v == null ? '' : v)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function qrSvg(text, opts) {
    opts = opts || {};
    var qr = encodeQR(text, opts);
    var margin = opts.margin == null ? 4 : Math.max(0, Number(opts.margin) || 0);
    var dim = qr.size + margin * 2;
    var dark = opts.dark || '#000000';
    var light = opts.light || '#FFFFFF';
    var path = '';
    for (var y = 0; y < qr.size; y++) {
      var x = 0;
      while (x < qr.size) {
        if (qr.modules[y][x]) {
          var start = x;
          while (x < qr.size && qr.modules[y][x]) x++;
          path += 'M' + (start + margin) + ' ' + (y + margin) + 'h' + (x - start) + 'v1h' + (x - start) + 'z';
        } else x++;
      }
    }
    var sizeAttr = opts.size ? (' width="' + Number(opts.size) + '" height="' + Number(opts.size) + '"') : '';
    var title = opts.title ? '<title>' + xmlEscape(opts.title) + '</title>' : '';
    return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + dim + ' ' + dim + '"' + sizeAttr +
      ' shape-rendering="crispEdges" role="img" aria-label="QR Code"' + (opts.className ? ' class="' + xmlEscape(opts.className) + '"' : '') + '>' +
      title +
      '<rect width="' + dim + '" height="' + dim + '" fill="' + light + '"/>' +
      '<path d="' + path + '" fill="' + dark + '"/>' +
      '</svg>';
  }

  function qrDataUrl(text, size, ecc) {
    try {
      if (typeof document === 'undefined') return '';
      var px = Math.max(64, Number(size) || 300);
      var qr = encodeQR(text, { ecc: ecc || 'M' });
      var margin = 4;
      var total = qr.size + margin * 2;
      var scale = Math.max(1, Math.floor(px / total));
      var dim = total * scale;
      var canvas = document.createElement('canvas');
      canvas.width = dim;
      canvas.height = dim;
      var ctx = canvas.getContext('2d');
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, dim, dim);
      ctx.fillStyle = '#000000';
      for (var y = 0; y < qr.size; y++) {
        for (var x = 0; x < qr.size; x++) {
          if (qr.modules[y][x]) ctx.fillRect((x + margin) * scale, (y + margin) * scale, scale, scale);
        }
      }
      return canvas.toDataURL('image/png');
    } catch (e) { return ''; }
  }

  /* ===================== CODE 128 (AUTO B/C) ===================== */
  // Larguras (barra, espaço, barra, ...) de cada símbolo 0..106
  var C128_PATTERNS = [
    '212222', '222122', '222221', '121223', '121322', '131222', '122213', '122312', '132212', '221213',
    '221312', '231212', '112232', '122132', '122231', '113222', '123122', '123221', '223211', '221132',
    '221231', '213212', '223112', '312131', '311222', '321122', '321221', '312212', '322112', '322211',
    '212123', '212321', '232121', '111323', '131123', '131321', '112313', '132113', '132311', '211313',
    '231113', '231311', '112133', '112331', '132131', '113123', '113321', '133121', '313121', '211331',
    '231131', '213113', '213311', '213131', '311123', '311321', '331121', '312113', '312311', '332111',
    '314111', '221411', '431111', '111224', '111422', '121124', '121421', '141122', '141221', '112214',
    '112412', '122114', '122411', '142112', '142211', '241211', '221114', '413111', '241112', '134111',
    '111242', '121142', '121241', '114212', '124112', '124211', '411212', '421112', '421211', '212141',
    '214121', '412121', '111143', '111341', '131141', '114113', '114311', '411113', '411311', '113141',
    '114131', '311141', '411131', '211412', '211214', '211232', '2331112'
  ];
  var C128_START_B = 104, C128_START_C = 105, C128_STOP = 106;

  function sanitizeC128Text(text) {
    var s = String(text == null ? '' : text);
    var out = '';
    for (var i = 0; i < s.length; i++) {
      var code = s.charCodeAt(i);
      if (code >= 32 && code <= 126) out += s.charAt(i);
      else if (code === 9 || code === 10 || code === 13) out += ' ';
      else out += '?';
    }
    return out;
  }

  function isDigitCh(ch) { return ch >= '0' && ch <= '9'; }

  function encodeCode128Values(text) {
    var s = sanitizeC128Text(text);
    if (!s.length) s = '-';
    // Decide conjunto inicial: C se começar com bloco de dígitos (par) vantajoso
    function digitRun(i) {
      var n = 0;
      while (i + n < s.length && isDigitCh(s.charAt(i + n))) n++;
      return n;
    }
    var startC = false;
    var firstRun = digitRun(0);
    if (firstRun >= 4 || (firstRun >= 2 && firstRun === s.length)) startC = true;

    var values = [startC ? C128_START_C : C128_START_B];
    var i = 0;
    var mode = startC ? 'C' : 'B';
    while (i < s.length) {
      if (mode === 'C') {
        var nextRun = digitRun(i);
        if (nextRun >= 2) {
          var pair = parseInt(s.substr(i, 2), 10);
          values.push(pair);
          i += 2;
        } else {
          values.push(100); // Code B
          mode = 'B';
        }
      } else {
        var run = digitRun(i);
        var atEnd = (i + run === s.length);
        if (run >= 4 || (run >= 2 && atEnd && run % 2 === 0)) {
          values.push(99); // Code C
          mode = 'C';
        } else {
          values.push(s.charCodeAt(i) - 32);
          i++;
        }
      }
    }
    // Checksum
    var sum = values[0];
    for (var k = 1; k < values.length; k++) sum += values[k] * k;
    values.push(sum % 103);
    values.push(C128_STOP);
    return values;
  }

  function code128Svg(text, opts) {
    opts = opts || {};
    var values = encodeCode128Values(text);
    var moduleW = opts.moduleWidth == null ? 2 : Math.max(1, Number(opts.moduleWidth));
    var height = opts.height == null ? 64 : Math.max(24, Number(opts.height));
    var margin = opts.margin == null ? 10 : Math.max(0, Number(opts.margin));
    var bars = [];
    var x = 0;
    values.forEach(function (val) {
      var pat = C128_PATTERNS[val];
      for (var i = 0; i < pat.length; i++) {
        var w = Number(pat.charAt(i));
        if (i % 2 === 0) bars.push({ x: x, w: w });
        x += w;
      }
    });
    var totalModules = x;
    var quiet = Math.max(10, margin);
    var fullW = (totalModules + quiet * 2) * moduleW;
    var textH = opts.showText === false ? 0 : Math.round(height * 0.28);
    var fullH = height + textH + (textH ? 6 : 0);
    var rects = '';
    for (var b = 0; b < bars.length; b++) {
      rects += '<rect x="' + ((bars[b].x + quiet) * moduleW) + '" y="0" width="' + (bars[b].w * moduleW) +
        '" height="' + height + '" fill="' + (opts.dark || '#000000') + '"/>';
    }
    var label = opts.text != null ? opts.text : sanitizeC128Text(text);
    var txt = opts.showText === false ? '' :
      '<text x="' + (fullW / 2) + '" y="' + (height + textH) + '" text-anchor="middle" font-family="JetBrains Mono, Consolas, monospace" font-size="' +
      Math.max(9, Math.round(height * 0.22)) + '" font-weight="700" fill="' + (opts.dark || '#000000') + '">' + xmlEscape(label) + '</text>';
    var sizeAttr = opts.size ? ' width="' + Number(opts.size) + '"' : '';
    return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + fullW + ' ' + fullH + '"' + sizeAttr +
      ' preserveAspectRatio="xMidYMid meet" role="img" aria-label="Código de barras Code 128: ' + xmlEscape(label) + '">' +
      '<rect width="' + fullW + '" height="' + fullH + '" fill="' + (opts.light || '#FFFFFF') + '"/>' +
      rects + txt + '</svg>';
  }

  return {
    // QR
    encodeQR: encodeQR,
    qrSvg: qrSvg,
    qrDataUrl: qrDataUrl,
    qrCapacity: qrDataCapacity,
    // Code128
    encodeCode128Values: encodeCode128Values,
    code128Svg: code128Svg,
    sanitizeCode128Text: sanitizeC128Text,
    // auxiliares (testes)
    _patterns: C128_PATTERNS,
    _rsRemainder: rsRemainder
  };
});
