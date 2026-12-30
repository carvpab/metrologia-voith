import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import VoithSearch from '../modules/voith-search.js';
import VoithCodes from '../modules/voith-codes.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const fieldOpsSource = fs.readFileSync(path.join(ROOT, 'modules', 'voith-field-ops.js'), 'utf8');
const ref = new Date(2026, 11, 29, 12, 0, 0);

function createFieldOpsSandbox(instruments = []) {
  const sandbox = {
    console,
    URL,
    Date,
    Set,
    Map,
    JSON,
    Math,
    Number,
    String,
    Array,
    Object,
    Boolean,
    RegExp,
    Error,
    setTimeout: () => 0,
    clearTimeout: () => {},
    document: {
      readyState: 'loading',
      addEventListener: () => {}
    },
    navigator: {},
    VoithSearch,
    VoithCodes,
    VoithDB: {
      state: { instruments, history: [], selectedIds: new Set(), rondaChecked: new Set() },
      KEYS: {},
      getRefDate: () => ref,
      isEditor: () => true
    }
  };
  sandbox.window = sandbox;
  vm.runInNewContext(fieldOpsSource, sandbox, { filename: 'modules/voith-field-ops.js' });
  return sandbox;
}

test('extração de código aceita QR com URL, esquema voith e texto puro', () => {
  const { VoithFieldOps } = createFieldOpsSandbox();
  assert.equal(VoithFieldOps.extractCodeFromScan('https://app.example/inv?q=AC422294'), 'AC422294');
  assert.equal(VoithFieldOps.extractCodeFromScan('https://app.example/i/AC422294'), 'AC422294');
  assert.equal(VoithFieldOps.extractCodeFromScan('voith://instrumento/AC422294'), 'AC422294');
  assert.equal(VoithFieldOps.extractCodeFromScan('  AC422294  '), 'AC422294');
  assert.equal(VoithFieldOps.extractCodeFromScan(''), '');
});

test('busca por leitura encontra código canônico exato e aproximado com segurança', () => {
  const items = [
    { id: 1, code: 'AC422294', desc: 'Paquímetro digital 300 mm', local: 'Armário A', setor: 'Qualidade', proxCal: '01/07/2027', status: 'EM DIA' },
    { id: 2, code: 'TQ-9001', desc: 'Torquímetro digital 200 Nm', local: 'Bancada 2', setor: 'Usinagem', proxCal: '01/01/2027', status: 'EM DIA' }
  ];
  const { VoithFieldOps } = createFieldOpsSandbox(items);
  const exact = VoithFieldOps.findItemByScan('ac 422-294');
  assert.equal(exact.item.id, 1);
  assert.equal(exact.approx, false);

  const approx = VoithFieldOps.findItemByScan('AC42229');
  assert.equal(approx.item.id, 1);
  assert.equal(approx.approx, true);

  const missing = VoithFieldOps.findItemByScan('ZZ999999');
  assert.equal(missing.item, null);
});

test('central de pendências agrupa vencidos, sem local, sem data, cautela e laboratório', () => {
  const state = {
    instruments: [
      { id: 1, code: 'A1', desc: 'Vencido sem local', local: '', proxCal: '', status: 'VENCIDA', custodyHolder: 'Ana', custodyDate: '01/12/2026' },
      { id: 2, code: 'A2', desc: 'Próximo', local: 'Armário A', proxCal: '15/01/2027', status: 'PRÓXIMA DO VENCIMENTO' },
      { id: 3, code: 'A3', desc: 'Reparo', local: 'Bancada 1', proxCal: '10/06/2027', status: 'EM REPARO' }
    ],
    history: [
      { id: 10, code: 'A2', desc: 'Envio atrasado', status: 'EM TRÂNSITO', dateEnvio: '01/11/2026', datePrev: '20/12/2026' },
      { id: 11, code: 'A3', desc: 'Envio concluído', status: 'CONCLUÍDO', dateEnvio: '01/10/2026', datePrev: '01/11/2026' }
    ]
  };
  const helpers = {
    getStatus: (it) => it.status,
    parseDate: (v) => VoithSearch.parseDateInput(v, ref),
    daysBetween: (a, b) => Math.round((b - a) / 86400000)
  };
  const { VoithFieldOps } = createFieldOpsSandbox();
  const groups = VoithFieldOps.computePendencies(state, ref, helpers);
  const byKey = Object.fromEntries(Array.from(groups, (g) => [g.key, g]));
  const codes = (g) => Array.from(g.items, (x) => x.code);
  assert.deepEqual(codes(byKey.overdue), ['A1']);
  assert.deepEqual(codes(byKey.soon), ['A2']);
  assert.deepEqual(codes(byKey.noLoc), ['A1']);
  assert.deepEqual(codes(byKey.noDate), ['A1']);
  assert.deepEqual(codes(byKey.custodyLate), ['A1']);
  assert.deepEqual(codes(byKey.inCustody), ['A1']);
  assert.deepEqual(codes(byKey.labLate), ['A2']);
  assert.deepEqual(codes(byKey.repair), ['A3']);
  assert.equal(Array.from(byKey.labLate.items).some((h) => h.status === 'CONCLUÍDO'), false);
});

test('etiqueta local combina QR e Code 128 e escapa dados do instrumento', () => {
  const { VoithFieldOps } = createFieldOpsSandbox();
  const html = VoithFieldOps.buildLabelHtml({
    id: 7,
    code: 'AC422294',
    desc: 'Paquímetro <b>digital</b> & 300 mm',
    local: 'Armário "A"'
  }, { mode: 'both', height: 38 });
  assert.match(html, /class="label-qr"[\s\S]*<svg /);
  assert.match(html, /class="label-barcode"[\s\S]*<svg /);
  assert.match(html, /&lt;b&gt;digital&lt;\/b&gt; &amp; 300 mm/);
  assert.match(html, /Armário &quot;A&quot;/);

  const qrOnly = VoithFieldOps.buildLabelHtml({ id: 7, code: 'AC422294', desc: 'Teste' }, { mode: 'qr' });
  assert.match(qrOnly, /class="label-qr"/);
  assert.doesNotMatch(qrOnly, /class="label-barcode"/);
});
