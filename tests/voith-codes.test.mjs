import test from 'node:test';
import assert from 'node:assert/strict';
import VoithCodes from '../modules/voith-codes.js';

test('QR local gera matriz válida e SVG offline', () => {
  const qr = VoithCodes.encodeQR('AC422294', { ecc: 'M' });
  assert.equal(qr.version, 1);
  assert.equal(qr.size, 21);
  assert.equal(qr.modules.length, 21);
  assert.equal(qr.modules[0].length, 21);
  assert.ok(qr.modules[0][0], 'finder pattern no canto superior esquerdo');
  assert.ok(qr.modules[3][3], 'módulo escuro central do finder');
  assert.ok(!qr.modules[1][3], 'anel claro do finder');

  const svg = VoithCodes.qrSvg('AC422294', { ecc: 'H', margin: 2, title: 'AC422294' });
  assert.match(svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);
  assert.match(svg, /<title>AC422294<\/title>/);
  assert.match(svg, /<path d="M\d+ \d+h\d+v1h\d+z/);
  assert.match(svg, /fill="#FFFFFF"/);
});

test('QR aceita ECCs L/M/Q/H e codifica URL de solicitação', () => {
  const url = 'https://carvpab.github.io/metrologia-voith/solicitar.html';
  for (const ecc of ['L', 'M', 'Q', 'H']) {
    const qr = VoithCodes.encodeQR(url, { ecc });
    assert.ok(qr.version >= 1 && qr.version <= 10);
    assert.equal(qr.size, 17 + qr.version * 4);
  }
  const svg = VoithCodes.qrSvg(url, { ecc: 'H', title: '<Solicitação & "QR">' });
  assert.match(svg, /&lt;Solicitação &amp; &quot;QR&quot;&gt;/);
});

test('QR rejeita texto acima da capacidade suportada', () => {
  assert.throws(() => VoithCodes.encodeQR('X'.repeat(400), { ecc: 'H' }), /capacidade|longo|grande/i);
  assert.ok(VoithCodes.qrCapacity(1, 'H') > 0);
  assert.equal(VoithCodes.qrCapacity(10, 'H'), 122);
});

test('Code 128 gera início, dados, checksum e stop corretos', () => {
  const vals = VoithCodes.encodeCode128Values('AB12');
  assert.equal(vals[0], 104, 'inicia no conjunto B para texto');
  assert.equal(vals[vals.length - 1], 106, 'stop');
  const data = vals.slice(0, -2);
  let sum = data[0];
  for (let i = 1; i < data.length; i++) sum += data[i] * i;
  assert.equal(vals[vals.length - 2], sum % 103);

  const digits = VoithCodes.encodeCode128Values('12345678');
  assert.equal(digits[0], 105, 'inicia no conjunto C para bloco par de dígitos');
  assert.equal(digits[1], 12);
  assert.equal(digits[2], 34);
});

test('Code 128 sanitiza caracteres fora do ASCII e escapa SVG', () => {
  assert.equal(VoithCodes.sanitizeCode128Text('A\tB\nC'), 'A B C');
  assert.equal(VoithCodes.sanitizeCode128Text('Ação'), 'A??o');
  const svg = VoithCodes.code128Svg('AC<422>&', { height: 42, moduleWidth: 2, showText: true });
  assert.match(svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);
  assert.match(svg, /aria-label="Código de barras Code 128: AC&lt;422&gt;&amp;"/);
  assert.match(svg, /<text /);
  assert.match(svg, /height="42"/);
});
