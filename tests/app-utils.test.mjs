import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');

function extractFunction(name) {
  const re = new RegExp(`function\\s+${name}\\s*\\([^)]*\\)\\s*\\{[\\s\\S]*?\\n\\}`);
  const match = html.match(re);
  if (!match) throw new Error(`Função não encontrada em index.html: ${name}`);
  return match[0];
}

const functionNames = [
  'escHtml', 'normStr', 'formatPercent', 'parseDateBR', 'formatDateBR', 'formatDateISO',
  'addMonthsToDate', 'daysBetween', 'classifyFamily', 'familyMeta', 'getEffectiveStatus',
  'getInitials', 'csvCell', 'shortSectorLabel', 'getValidityCountdownInfo',
  'validateBackupData', 'sanitizeControlledLists', 'parseVoithViewToken'
];
const source = "var VOITH_VIEW_IDS = ['command', 'inventory', 'custody', 'lab'];\n" + functionNames.map(extractFunction).join('\n');
const context = vm.createContext({ window: {} });
new vm.Script(source, { filename: 'index-utils-extracted.js' }).runInNewContext(context);
const fn = (name) => context[name];

test('formatPercent usa vírgula decimal em pt-BR', () => {
  assert.equal(fn('formatPercent')(12.34), '12,3%');
  assert.equal(fn('formatPercent')(12.345, 2), '12,35%');
  assert.equal(fn('formatPercent')(0.5, 0), '1%');
  assert.equal(fn('formatPercent')(NaN), '—');
  assert.equal(fn('formatPercent')(Infinity), '—');
});

test('parseDateBR aceita DD/MM/AAAA, ISO e compacto sem aceitar datas impossíveis', () => {
  const parse = fn('parseDateBR');
  assert.equal(parse('31/12/2025').getFullYear(), 2025);
  assert.equal(parse('31/12/2025').getMonth(), 11);
  assert.equal(parse('2026-01-15').getDate(), 15);
  assert.equal(parse('15012026').getMonth(), 0);
  assert.equal(parse('29/02/2023'), null);
  assert.equal(parse('31/02/2025'), null);
  assert.equal(parse('32/01/2025'), null);
  assert.equal(parse(''), null);
  assert.equal(parse('S/D'), null);
});

test('daysBetween ignora horário e calcula diferença em dias', () => {
  const days = fn('daysBetween');
  const a = new Date(2026, 0, 10, 23, 59);
  const b = new Date(2026, 0, 15, 0, 1);
  assert.equal(days(a, b), 5);
  assert.equal(days(a, a), 0);
  assert.equal(days(null, b), null);
});

test('classifyFamily separa torque, temperatura/pressão, elétrica e dimensional', () => {
  const classify = fn('classifyFamily');
  assert.equal(classify('Torquímetro digital 200 Nm'), 'TORQUE');
  assert.equal(classify('Manômetro de pressão'), 'TEMP_PRESSAO');
  assert.equal(classify('Multímetro digital'), 'ELETRICA');
  assert.equal(classify('Paquímetro digital 300 mm'), 'DIMENSIONAL');
});

test('getEffectiveStatus respeita status especiais e vencimento', () => {
  const status = fn('getEffectiveStatus');
  const ref = new Date(2026, 0, 10, 12, 0);
  assert.equal(status({ status: 'Em reparo', proxCal: '10/01/2026' }, ref), 'EM REPARO');
  assert.equal(status({ status: 'Aguardando calibração', proxCal: '10/01/2026' }, ref), 'AGUARDANDO CALIBRAÇÃO');
  assert.equal(status({ status: 'auto', proxCal: '09/01/2026' }, ref), 'VENCIDA');
  assert.equal(status({ status: 'auto', proxCal: '10/01/2026' }, ref), 'PRÓXIMA DO VENCIMENTO');
  assert.equal(status({ status: 'auto', proxCal: '09/02/2026' }, ref), 'PRÓXIMA DO VENCIMENTO');
  assert.equal(status({ status: 'auto', proxCal: '10/02/2026' }, ref), 'EM DIA');
  assert.equal(status({ status: 'auto', proxCal: '10/03/2026' }, ref), 'EM DIA');
  assert.equal(status({ status: 'auto', proxCal: '' }, ref), 'PENDÊNCIA DE DATA');
  assert.equal(status({ status: 'CALIBRADO', proxCal: '' }, ref), 'CALIBRADO');
});

test('getValidityCountdownInfo retorna vencido, próximo e válido', () => {
  const info = fn('getValidityCountdownInfo');
  const ref = new Date(2026, 0, 10, 12, 0);
  assert.equal(info({ proxCal: '09/01/2026', cycleMonths: 12 }, ref).label, '-1d vencido');
  assert.equal(info({ proxCal: '10/01/2026', cycleMonths: 12 }, ref).label, 'Vence hoje');
  assert.equal(info({ proxCal: '20/01/2026', cycleMonths: 12 }, ref).label, '+10d restantes');
  assert.equal(info({ proxCal: '10/07/2026', cycleMonths: 12 }, ref).textCls, 'text-emerald-600 dark:text-emerald-400');
});

test('validateBackupData rejeita estruturas inválidas e aceita backup consistente', () => {
  const validate = fn('validateBackupData');
  assert.equal(validate({ instrumentsData: [] }), true);
  assert.equal(validate({
    instrumentsData: [{ id: 1, code: 'PAQ-001' }],
    calibrationHistory: [],
    lostInstrumentsData: [],
    controlledLists: { locals: [], sectors: [], aliases: {} }
  }), true);
  assert.throws(() => validate(null), /inválida/i);
  assert.throws(() => validate([]), /inválida/i);
  assert.throws(() => validate({}), /ausente/i);
  assert.throws(() => validate({ instrumentsData: [null] }), /posição 1/i);
  assert.throws(() => validate({ instrumentsData: [], calibrationHistory: 'x' }), /Histórico/i);
  assert.throws(() => validate({ instrumentsData: [], lostInstrumentsData: {} }), /perdidos/i);
  assert.throws(() => validate({ instrumentsData: [], controlledLists: [] }), /controladas/i);
});

test('sanitizeControlledLists normaliza campos e mantém fallback seguro', () => {
  const sanitize = fn('sanitizeControlledLists');
  const plain = (value) => JSON.parse(JSON.stringify(value));
  const fallback = { locals: ['Armário A'], sectors: ['Qualidade'], aliases: { 'Q': 'Qualidade' } };
  assert.deepEqual(plain(sanitize({ locals: ['A', 2, 'B'], sectors: ['S1'], aliases: { X: 'Y' } }, fallback)), {
    locals: ['A', 'B'], sectors: ['S1'], aliases: { X: 'Y' }
  });
  assert.deepEqual(plain(sanitize(null, fallback)), fallback);
  assert.deepEqual(plain(sanitize({ locals: 'errado' }, fallback)), {
    locals: ['Armário A'], sectors: ['Qualidade'], aliases: { 'Q': 'Qualidade' }
  });
});

test('parseVoithViewToken aceita deep links válidos e rejeita desconhecidos', () => {
  const parse = fn('parseVoithViewToken');
  assert.equal(parse('command'), 'command');
  assert.equal(parse('inventory'), 'inventory');
  assert.equal(parse(' CUSTODY '), 'custody');
  assert.equal(parse('#inventory'), 'inventory');
  assert.equal(parse('#view=lab'), 'lab');
  assert.equal(parse('view=custody'), 'custody');
  assert.equal(parse('#/lab?x=1'), 'lab');
  assert.equal(parse(''), '');
  assert.equal(parse('#view-inventory-123'), '');
  assert.equal(parse('desconhecida'), '');
});

test('utilitários de texto e CSV', () => {
  assert.equal(fn('escHtml')('<b>"x" & \'y\'</b>'), '&lt;b&gt;&quot;x&quot; &amp; &#39;y&#39;&lt;/b&gt;');
  assert.equal(fn('normStr')('  Calibração  '), 'calibracao');
  assert.equal(fn('getInitials')('Carlos Silva'), 'CS');
  assert.equal(fn('getInitials')('Pablo'), 'PA');
  assert.equal(fn('getInitials')(''), 'VO');
  assert.equal(fn('csvCell')('a"b'), '"a""b"');
  assert.equal(fn('shortSectorLabel')('Voith Turbo (Qualidade)'), '(Qualidade)');
  assert.equal(fn('shortSectorLabel')('Voith Turbo - Usinagem'), 'Usinagem');
});
