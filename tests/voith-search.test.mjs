import test from 'node:test';
import assert from 'node:assert/strict';
import VoithSearch from '../modules/voith-search.js';

const ref = new Date(2026, 11, 29, 12, 0, 0);

const items = [
  { id: 1, code: 'AC422294', desc: 'Paquímetro digital 300 mm', setor: 'Qualidade', local: 'Armário A', resp: 'Ana', cc: 'CC-10', min: 0, max: 300, proxCal: '01/07/2027', status: 'EM DIA' },
  { id: 2, code: 'TQ-9001', desc: 'Torquímetro digital 200 Nm', setor: 'Usinagem', local: 'Bancada 2', resp: 'Bruno', cc: 'CC-20', min: 10, max: 200, proxCal: '01/01/2020', status: 'VENCIDA' },
  { id: 3, code: 'MAN-100', desc: 'Manômetro de pressão 10 bar', setor: 'Utilidades', local: '', resp: 'Carla', cc: 'CC-30', min: 0, max: 10, proxCal: '15/01/2027', custodyHolder: 'Diego', custodyReturnTo: 'Armário C', custodyDate: '20/12/2026', custodyReason: 'Medição de linha', status: 'PRÓXIMA DO VENCIMENTO' },
  { id: 4, code: 'MIC-200', desc: 'Micrômetro digital 0-25 mm', setor: 'Qualidade', local: 'Armário B', resp: 'Ana', cc: 'CC-10', min: 0, max: 25, proxCal: '01/09/2027', status: 'EM DIA' }
];

const opts = {
  refDate: ref,
  primaryFields: ['code', 'desc'],
  getStatus: (it) => it.status
};

test('normalização canônica remove acentos, caixa e pontuação', () => {
  assert.equal(VoithSearch.norm('Calibração  ÁRVORE'), 'calibracao arvore');
  assert.equal(VoithSearch.canonicalCode('AC 422-294'), 'AC422294');
  assert.equal(VoithSearch.compact('Armário A-1'), 'armarioa1');
  assert.deepEqual(VoithSearch.tokenize('Paquímetro Digital, 300 mm!'), ['paquimetro', 'digital', '300', 'mm']);
});

test('parseDecimalBR e normalizeMeasureInput aceitam formatos pt-BR', () => {
  assert.equal(VoithSearch.parseDecimalBR('1.234,56'), 1234.56);
  assert.equal(VoithSearch.parseDecimalBR('12,5'), 12.5);
  assert.equal(VoithSearch.parseDecimalBR('0.300'), 0.3);
  assert.equal(VoithSearch.parseDecimalBR('1.234'), 1234);
  assert.equal(VoithSearch.parseDecimalBR('abc'), null);
  assert.equal(VoithSearch.normalizeMeasureInput('12,50'), '12,5');
});

test('parser tolerante de datas aceita formatos e atalhos relativos', () => {
  const d1 = VoithSearch.parseDateInput('1/7/27', ref);
  assert.equal(d1.getDate(), 1);
  assert.equal(d1.getMonth(), 6);
  assert.equal(d1.getFullYear(), 2027);
  assert.equal(VoithSearch.parseDateField('01-07-2027', ref), '01/07/2027');
  assert.equal(VoithSearch.parseDateField('2027-07-01', ref), '01/07/2027');
  assert.equal(VoithSearch.parseDateField('01072027', ref), '01/07/2027');
  assert.equal(VoithSearch.parseDateField('hoje', ref), '29/12/2026');
  assert.equal(VoithSearch.parseDateField('amanha', ref), '30/12/2026');
  assert.equal(VoithSearch.parseDateField('+30d', ref), '28/01/2027');
  assert.equal(VoithSearch.parseDateField('+1m', ref), '29/01/2027');
  assert.equal(VoithSearch.parseDateField('29/02/2023', ref), null);
});

test('parseQuery interpreta filtros, intenções, frases, faixas e negação', () => {
  const q = VoithSearch.parseQuery('vencido setor:qualidade -local:armario "paquimetro digital" 0-300 mm');
  assert.equal(q.intents.over, true);
  assert.equal(q.filters.length, 2);
  assert.equal(q.filters[0].field, 'setor');
  assert.equal(q.filters[1].neg, true);
  assert.deepEqual(q.phrases, ['paquimetro digital']);
  assert.equal(q.measures.length, 1);
  assert.equal(q.measures[0].type, 'range');
  assert.equal(q.measures[0].min, 0);
  assert.equal(q.measures[0].max, 300);
  assert.equal(q.looksLikeCode, false);
  assert.equal(q.hasQuery, true);

  const q2 = VoithSearch.parseQuery('AC 422-294');
  assert.equal(q2.codeQuery, 'AC422294');
  assert.equal(q2.looksLikeCode, true);

  const q3 = VoithSearch.parseQuery('sem local');
  assert.equal(q3.intents.noLoc, true);
  assert.equal(q3.tokens.length, 0);
});

test('busca ignora acentos e ordem dos termos', () => {
  const r = VoithSearch.search(items, 'digital paquimetro', opts);
  assert.deepEqual(r.items.map((x) => x.code), ['AC422294']);
  assert.equal(r.fuzzyUsed, false);
  assert.equal(VoithSearch.search(items, 'pressao manometro', opts).items[0].code, 'MAN-100');
});

test('código exato tem prioridade mesmo com pontuação diferente', () => {
  const r = VoithSearch.search(items, 'AC 422-294', opts);
  assert.equal(r.items[0].code, 'AC422294');
  assert.equal(r.matches[0].exactCode, true);
  const r2 = VoithSearch.search(items, 'tq9001', opts);
  assert.equal(r2.items[0].code, 'TQ-9001');
  assert.equal(r2.matches[0].exactCode, true);
});

test('fuzzy só é usado quando não há resultado exato', () => {
  const exact = VoithSearch.search(items, 'torquimetro', opts);
  assert.equal(exact.fuzzyUsed, false);
  assert.equal(exact.items[0].code, 'TQ-9001');

  const approx = VoithSearch.search(items, 'torquimetr', opts);
  assert.equal(approx.fuzzyUsed, false, 'prefixo já é correspondência exata');
  assert.equal(approx.items[0].code, 'TQ-9001');

  const typo = VoithSearch.search(items, 'paquimetru', opts);
  assert.equal(typo.fuzzyUsed, true);
  assert.ok(typo.items.some((x) => x.code === 'AC422294'));
  assert.ok(typo.matches[0].approx);
});

test('intenções e status efetivo filtram corretamente', () => {
  assert.deepEqual(VoithSearch.search(items, 'vencido', opts).items.map((x) => x.code), ['TQ-9001']);
  assert.deepEqual(VoithSearch.search(items, 'sem local', opts).items.map((x) => x.code), ['MAN-100']);
  assert.deepEqual(VoithSearch.search(items, 'em cautela', opts).items.map((x) => x.code), ['MAN-100']);
  assert.deepEqual(VoithSearch.search(items, 'em dia setor:qualidade', opts).items.map((x) => x.code).sort(), ['AC422294', 'MIC-200']);
  assert.deepEqual(VoithSearch.search(items, 'proximo', opts).items.map((x) => x.code), ['MAN-100']);
});

test('medidas, faixas e números isolados usam min/max do instrumento', () => {
  assert.deepEqual(VoithSearch.search(items, '0-300 mm', opts).items.map((x) => x.code), ['AC422294']);
  assert.deepEqual(VoithSearch.search(items, '10 bar', opts).items.map((x) => x.code), ['MAN-100']);
  const r = VoithSearch.search(items, '200', opts);
  assert.ok(r.items.some((x) => x.code === 'TQ-9001'));
  assert.ok(r.items.some((x) => x.code === 'AC422294'));
});

test('filtros de campo, negação e frases funcionam', () => {
  assert.deepEqual(VoithSearch.search(items, 'local:armario', opts).items.map((x) => x.code), ['AC422294', 'MIC-200']);
  assert.deepEqual(VoithSearch.search(items, 'setor:qualidade -armario', opts).items, []);
  assert.deepEqual(VoithSearch.search(items, 'resp:ana -paquimetro', opts).items.map((x) => x.code), ['MIC-200']);
  assert.deepEqual(VoithSearch.search(items, '"paquimetro digital"', opts).items.map((x) => x.code), ['AC422294']);
  assert.deepEqual(VoithSearch.search(items, 'resp:ana local:armario', opts).items.map((x) => x.code).sort(), ['AC422294', 'MIC-200']);
});

test('ordenação explícita e limite são respeitados', () => {
  const r = VoithSearch.search(items, 'ordenar:code desc', opts);
  assert.equal(r.items[0].code, 'TQ-9001');
  const lim = VoithSearch.search(items, 'digital', { ...opts, limit: 1 });
  assert.equal(lim.items.length, 1);
  assert.equal(lim.total, 3);
});

test('highlight escapa HTML e marca termos sem quebrar acentos', () => {
  const html = VoithSearch.highlight('Paquímetro <digital>', 'paquimetro');
  assert.ok(html.includes('<mark class="vs-hl">Paquímetro</mark>'));
  assert.ok(html.includes('&lt;digital&gt;'));
  assert.equal(VoithSearch.highlight('<script>', ''), '&lt;script&gt;');
});

test('suggest e bestMatch sugerem opções parecidas', () => {
  const optsList = ['Paquímetro', 'Torquímetro', 'Micrômetro', 'Manômetro'];
  const s = VoithSearch.suggest('paquimetro', optsList);
  assert.equal(s[0].label, 'Paquímetro');
  assert.equal(VoithSearch.bestMatch('torquimetr', optsList).label, 'Torquímetro');
  assert.equal(VoithSearch.similarity('paquimetro', 'Paquímetro'), 1);
});
