import test from 'node:test';
import assert from 'node:assert/strict';
import VoithRequestPicker from '../modules/voith-request-picker.js';

const ref = new Date(2026, 11, 29, 12, 0, 0);
const opts = {
  refDate: ref,
  getStatus: (it) => it.status
};

const instruments = [
  { id: 1, code: 'AC300LOC', desc: 'Paquímetro digital 300 mm', setor: 'Ferroviária', local: 'Armário Ferroviária 1', min: 0, max: 300, proxCal: '01/07/2027', status: 'EM DIA' },
  { id: 2, code: 'AC500LOC', desc: 'Paquímetro digital 500 mm', setor: 'Ferroviária', local: 'Armário Ferroviária 2', min: 0, max: 500, proxCal: '01/07/2027', status: 'EM DIA' },
  { id: 3, code: 'AC300NOLOC', desc: 'Paquímetro digital 300 mm', setor: 'Ferroviária', local: '', min: 0, max: 300, proxCal: '01/07/2027', status: 'EM DIA' },
  { id: 4, code: 'AC150', desc: 'Paquímetro digital 150 mm', setor: 'Ferroviária', local: 'Armário F3', min: 0, max: 150, proxCal: '01/07/2027', status: 'EM DIA' },
  { id: 5, code: 'AC300CUST', desc: 'Paquímetro digital 300 mm', setor: 'Ferroviária', local: 'Armário F4', min: 0, max: 300, proxCal: '01/07/2027', status: 'EM DIA', custodyHolder: 'Pablo' },
  { id: 6, code: 'AC300VEN', desc: 'Paquímetro digital 300 mm', setor: 'Ferroviária', local: 'Armário F5', min: 0, max: 300, proxCal: '01/01/2020', status: 'VENCIDA' },
  { id: 7, code: 'AC300PROX', desc: 'Paquímetro digital 300 mm', setor: 'Ferroviária', local: 'Armário F6', min: 0, max: 300, proxCal: '15/01/2027', status: 'PRÓXIMA DO VENCIMENTO' },
  { id: 8, code: 'AC300REP', desc: 'Paquímetro digital 300 mm', setor: 'Ferroviária', local: 'Armário F7', min: 0, max: 300, proxCal: '01/07/2027', status: 'EM REPARO' },
  { id: 9, code: 'AC300AG', desc: 'Paquímetro digital 300 mm', setor: 'Ferroviária', local: 'Armário F8', min: 0, max: 300, proxCal: '01/07/2027', status: 'AGUARDANDO CALIBRAÇÃO' },
  { id: 10, code: 'AC300PEND', desc: 'Paquímetro digital 300 mm', setor: 'Ferroviária', local: 'Armário F9', min: 0, max: 300, proxCal: '', status: 'PENDÊNCIA DE DATA' },
  { id: 11, code: 'AC300USI', desc: 'Paquímetro digital 300 mm', setor: 'Usinagem', local: 'Armário U1', min: 0, max: 300, proxCal: '01/07/2027', status: 'EM DIA' },
  { id: 12, code: 'MIC300', desc: 'Micrômetro digital 300 mm', setor: 'Ferroviária', local: 'Armário F10', min: 0, max: 300, proxCal: '01/07/2027', status: 'EM DIA' },
  { id: 13, code: 'TQ200', desc: 'Torquímetro digital 200 Nm', setor: 'Ferroviária', local: 'Armário F11', min: 0, max: 200, proxCal: '01/07/2027', status: 'EM DIA' }
];

test('lê tipo, faixa com unidade e área/setor da solicitação', () => {
  const spec = VoithRequestPicker.buildSpec({
    instrument: 'Paquímetro Digital 300',
    range: '0 - 300 mm',
    area: 'Área da Ferroviária'
  });
  assert.deepEqual(Array.from(spec.typeTokens), ['paquimetro']);
  assert.equal(spec.codeQuery, '');
  assert.equal(spec.range.mode, 'range');
  assert.equal(spec.range.min, 0);
  assert.equal(spec.range.max, 300);
  assert.equal(spec.range.unit, 'mm');
  assert.deepEqual(Array.from(spec.areaTokens), ['ferroviaria']);
  assert.equal(spec.ready, true);

  const torque = VoithRequestPicker.buildSpec({ instrument: 'Torquímetro', range: '20 - 200 Nm' });
  assert.equal(torque.range.min, 20);
  assert.equal(torque.range.max, 200);
  assert.equal(torque.range.unit, 'nm');

  const single = VoithRequestPicker.buildSpec({ instrument: 'Paquímetro', range: '300 mm' });
  assert.equal(single.range.mode, 'value');
  assert.equal(single.range.value, 300);
  assert.equal(single.range.unit, 'mm');

  const meters = VoithRequestPicker.buildSpec({ instrument: 'Paquímetro', range: '0 - 0,3 m' });
  assert.equal(meters.range.min, 0);
  assert.equal(meters.range.max, 0.3);
  assert.equal(meters.range.unit, 'm');

  const codeSpec = VoithRequestPicker.buildSpec({ instrument: 'AC 422-294', range: '300 mm' });
  assert.equal(codeSpec.codeQuery, 'AC422294');
});

test('filtra apenas EM DIA e livres, aplica setor e prioriza localizados', () => {
  const res = VoithRequestPicker.suggest(instruments, {
    instrument: 'Paquímetro',
    range: '0 - 300 mm',
    area: 'Ferroviária'
  }, { ...opts, limit: 12 });

  assert.equal(res.relaxedSector, false);
  assert.equal(res.strictCount, 3);
  assert.equal(res.otherSectorCount, 1);
  assert.deepEqual(res.matches.map((m) => m.instrument.code), ['AC300LOC', 'AC500LOC', 'AC300NOLOC']);
  assert.equal(res.matches[0].located, true);
  assert.equal(res.matches[1].located, true);
  assert.equal(res.matches[2].located, false);
  assert.ok(res.matches.every((m) => !String(m.instrument.custodyHolder || '').trim()));
  assert.ok(res.matches.every((m) => m.instrument.status === 'EM DIA'));
});

test('tolera plurais/acentos e erros de digitação sem confundir famílias', () => {
  const plural = VoithRequestPicker.suggest(instruments, {
    instrument: 'paquimetros digitais',
    range: '300 mm',
    area: 'ferroviaria'
  }, opts);
  assert.ok(plural.matches.some((m) => m.instrument.code === 'AC300LOC'));
  assert.ok(plural.matches.every((m) => m.instrument.desc.toLowerCase().includes('paqu') && m.instrument.desc.toLowerCase().includes('metro')));

  const typo = VoithRequestPicker.suggest(instruments, { instrument: 'paquimetru' }, opts);
  assert.ok(typo.matches.some((m) => m.instrument.code === 'AC300LOC'));
  assert.ok(!typo.matches.some((m) => m.instrument.code === 'MIC300'));

  const metric = VoithRequestPicker.suggest(instruments, { instrument: 'micrometro' }, opts);
  assert.equal(metric.matches[0].instrument.code, 'MIC300');
  assert.ok(!metric.matches.some((m) => m.instrument.code === 'AC300LOC'));
});

test('converte unidades compatíveis e bloqueia unidades incompatíveis', () => {
  const list = [
    { id: 20, code: 'PAQ30CM', desc: 'Paquímetro digital 30 cm', setor: 'Ferroviária', local: 'Armário A', min: 0, max: 30, status: 'EM DIA' },
    { id: 21, code: 'TQ200NM', desc: 'Torquímetro digital 200 Nm', setor: 'Ferroviária', local: 'Armário B', min: 0, max: 200, status: 'EM DIA' }
  ];
  const meters = VoithRequestPicker.suggest(list, {
    instrument: 'Paquímetro', range: '0 - 0,3 m', area: 'Ferroviária'
  }, opts);
  assert.deepEqual(meters.matches.map((m) => m.instrument.code), ['PAQ30CM']);

  const wrongUnit = VoithRequestPicker.suggest(list, {
    instrument: 'Paquímetro', range: '0 - 200 Nm', area: 'Ferroviária'
  }, opts);
  assert.equal(wrongUnit.matches.length, 0);

  const torque = VoithRequestPicker.suggest(list, {
    instrument: 'Torquímetro', range: '0 - 200 Nm', area: 'Ferroviária'
  }, opts);
  assert.deepEqual(torque.matches.map((m) => m.instrument.code), ['TQ200NM']);
});

test('quando o setor não tem opção, mostra outros setores apenas como fallback', () => {
  const strict = VoithRequestPicker.suggest(instruments, {
    instrument: 'Paquímetro', range: '0 - 300 mm', area: 'Fundição'
  }, opts);
  assert.equal(strict.strictCount, 0);
  assert.equal(strict.relaxedSector, true);
  assert.ok(strict.matches.length >= 3);
  assert.ok(strict.matches.every((m) => m.outsideSector === true));
  assert.equal(strict.matches[0].instrument.code, 'AC300LOC');

  const disabled = VoithRequestPicker.suggest(instruments, {
    instrument: 'Paquímetro', range: '0 - 300 mm', area: 'Fundição'
  }, { ...opts, allowOtherSectors: false });
  assert.equal(disabled.matches.length, 0);
});

test('sem dados suficientes não sugere e respeita getStatus com data de referência', () => {
  const empty = VoithRequestPicker.suggest(instruments, { instrument: '', range: '', area: '' }, opts);
  assert.equal(empty.matches.length, 0);
  assert.equal(empty.spec.ready, false);

  assert.equal(VoithRequestPicker.isEligible({ status: 'EM DIA' }, opts), true);
  assert.equal(VoithRequestPicker.isEligible({ status: 'EM DIA', custodyHolder: 'Ana' }, opts), false);
  assert.equal(VoithRequestPicker.isEligible({ status: 'PRÓXIMA DO VENCIMENTO' }, opts), false);

  let seenRef = null;
  const expired = VoithRequestPicker.suggest([
    { id: 30, code: 'OLD1', desc: 'Paquímetro 300 mm', setor: 'Ferroviária', local: 'Armário', min: 0, max: 300, proxCal: '01/01/2020', status: 'auto' }
  ], { instrument: 'Paquímetro' }, {
    refDate: ref,
    getStatus: (it, d) => { seenRef = d; return 'VENCIDA'; }
  });
  assert.equal(expired.matches.length, 0);
  assert.equal(seenRef, ref);
});
