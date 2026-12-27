import test from 'node:test';
import assert from 'node:assert/strict';
import { CAPACITY_DEFAULTS, DEFAULT_STOP, forecastLots, validateCapacity, validateStop, workDate } from '../../server/production-forecast.js';
import { flowPlan } from '../../server/stage-flow.js';
import { markBuchaShortage } from '../../server/bucha-stock.js';
import { buildProductionBoard, standardRouting } from '../../server/production-board.js';

const now = new Date('2026-12-22T15:00:00Z'); // terça-feira
const card = (id, stage, pieces, extra = {}) => ({ kind: 'helice', id, product_id: id, stage, pieces, status: 'open', stage_priority: 0, stage_rank: 1, stock_one_quantity: 0, monthly_average: 1000, flow: null, ...extra });
const path = (from, to = 8) => Array.from({ length: to - from + 1 }, (_, index) => from + index);
const run = (cards, stages = CAPACITY_DEFAULTS, paths = new Map(cards.map(item => [item.id, path(item.stage)]))) => forecastLots({ cards, paths, stages, productionMonths: 3, now });

test('datas contam só segunda a sexta, sem os feriados nacionais fixos', () => {
  assert.equal(workDate(now, 0.9), '2026-12-22');
  assert.equal(workDate(now, 3), '2026-12-28');
  assert.equal(workDate(now, 8), '2027-01-05');
  assert.equal(workDate(new Date('2026-12-26T15:00:00Z'), 0), '2026-12-28');
  assert.equal(workDate(new Date('2026-12-23T01:00:00Z'), 0), '2026-12-22'); // ainda dia 22 em São Paulo
});

test('operações juntas: lote pequeno sai no mesmo dia; só a Pintura acrescenta 2 dias', () => {
  assert.deepEqual(run([card('A', 7, 50)]).get('A'), { status: 'dated', date: '2026-12-22', pieces: 50, hold: 0 });
  assert.equal(run([card('A', 6, 50)]).get('A').date, '2026-12-24');
  assert.equal(run([card('A', 1, 50)]).get('A').date, '2026-12-24');
  // 1.000 peças a 4.000/mês = 5,25 dias. As etapas correm juntas: não soma 5,25 de novo em cada uma.
  assert.equal(run([card('A', 1, 1000)]).get('A').date, '2027-01-04');
});

test('fila: o mais prioritário passa antes; quem chega depois usa a máquina livre', () => {
  const result = run([card('B', 8, 600, { stage_priority: 2, stage_rank: 2 }), card('A', 8, 600, { stage_priority: 1 })]);
  assert.deepEqual([result.get('A').date, result.get('B').date], ['2026-12-24', '2026-12-29']);
  // B ainda está na Pintura: mesmo mais prioritário, não trava a Gravação para quem já está lá.
  const mixed = run([card('B', 6, 50, { stage_priority: -1 }), card('A', 8, 50, { stage_priority: 1 })]);
  assert.deepEqual([mixed.get('A').date, mixed.get('B').date], ['2026-12-22', '2026-12-24']);
  // Lote inteiro na Usinagem sai hoje; o urgente grande que ainda está no Polimento não toma a vez dele.
  const flowing = run([card('B', 2, 1000, { stage_priority: -1 }), card('A', 4, 20, { stage_priority: 1 })]);
  assert.deepEqual([flowing.get('A').date, flowing.get('B').date], ['2026-12-24', '2027-01-04']);
});

test('espera: só o que deve seguir ganha data', () => {
  const stocked = { stock_one_quantity: 210, monthly_average: 100 };
  const held = card('A', 5, 100, { ...stocked, flow: flowPlan({ stage: 5, available: 210, monthly: 100, pieces: 100 }) });
  assert.deepEqual(run([held]).get('A'), { status: 'hold', stage: 5 });
  // Ainda na usinagem: vai parar no Estoque usinado.
  assert.deepEqual(run([card('A', 4, 100, stocked)]).get('A'), { status: 'hold', stage: 5 });
  const partial = card('A', 5, 400, { stock_one_quantity: 100, monthly_average: 100, flow: flowPlan({ stage: 5, available: 100, monthly: 100, pieces: 400 }) });
  assert.deepEqual((({ status, pieces, hold }) => [status, pieces, hold])(run([partial]).get('A')), ['dated', 200, 200]);
  // Dois lotes do mesmo item dividem a necessidade: o primeiro já completa os 3 meses.
  const twin = id => card(id, 4, 200, { product_id: 'P', stock_one_quantity: 100, monthly_average: 100, stage_rank: id === 'A' ? 1 : 2 });
  const pair = run([twin('A'), twin('B')]);
  assert.deepEqual([pair.get('A').status, pair.get('B')], ['dated', { status: 'hold', stage: 5 }]);
});

test('sem data: OP em espera ou roteiro fora das etapas oficiais; bruto termina no polimento', () => {
  const cards = [card('W', 7, 5000, { status: 'waiting' }), card('U', 7, 10), card('A', 7, 10), card('B', 1, 100, { kind: 'bruto' })];
  const result = run(cards, CAPACITY_DEFAULTS, new Map([['W', path(7)], ['U', [7, null]], ['A', path(7)], ['B', path(1, 2)]]));
  assert.deepEqual([result.get('W').status, result.get('U').status, result.get('A').date, result.get('B').date], ['waiting', 'unknown', '2026-12-22', '2026-12-22']);
});

test('quadro: cada cartão leva a previsão e a capacidade informada muda a data', () => {
  const item = { id: 'H', primary_sku: 'H', description: 'H', stock_one_quantity: 0, monthly_average: 1000, raw_products: [] };
  const order = { id: 'O', number: 'O', product_id: 'H', sku: 'H', description: 'H', status: 'open', completed_stage_count: 3, routing: standardRouting(), remaining_quantity: 380 };
  const date = capacity => buildProductionBoard({ items: [item], orders: [order], brutoProducts: [], now, ...(capacity ? { capacity } : {}) }).stages[3].cards[0].forecast.date;
  assert.equal(date(), '2026-12-28');
  assert.equal(date({ ...CAPACITY_DEFAULTS, 4: { monthly: 1000, days: 0 } }), '2027-01-06');
});

test('capacidade: exige peças por mês e dias válidos em todas as etapas', () => {
  assert.deepEqual(validateCapacity(CAPACITY_DEFAULTS)[6], { monthly: 4000, days: 2 });
  for (const bad of [{ monthly: 0, days: 1 }, { monthly: 10.5, days: 1 }, { monthly: 10, days: -1 }, { monthly: 10, days: '1' }, undefined]) {
    assert.throws(() => validateCapacity({ ...CAPACITY_DEFAULTS, 4: bad }), /CODAN usinagem/);
  }
});

test('parada geral: a contagem recomeça no retorno, em 06/01/2027', () => {
  assert.equal(workDate(now, 0, DEFAULT_STOP), '2027-01-06');
  assert.equal(workDate(now, 3, DEFAULT_STOP), '2027-01-11');
  assert.equal(workDate(new Date('2026-12-18T15:00:00Z'), 0, DEFAULT_STOP), '2026-12-18');
  assert.equal(workDate(new Date('2026-12-18T15:00:00Z'), 1, DEFAULT_STOP), '2027-01-06');
  assert.equal(workDate(new Date('2027-01-06T15:00:00Z'), 1, DEFAULT_STOP), '2027-01-07');
  const cards = [card('A', 6, 50)];
  assert.equal(forecastLots({ cards, paths: new Map([['A', path(6)]]), stages: CAPACITY_DEFAULTS, stop: DEFAULT_STOP, now }).get('A').date, '2027-01-08');
  assert.deepEqual([validateStop(), validateStop(null)], [{ ...DEFAULT_STOP }, null]);
  for (const bad of [{ from: '2027-01-05', to: '2026-12-19' }, { from: '2026-12-19', to: '' }, { from: '2026-02-30', to: '2026-03-02' }, { from: '2026-01-01', to: '2028-01-01' }]) assert.throws(() => validateStop(bad), /parada/);
});

test('lote em espera não conta como peça a caminho de quem ainda vai chegar na espera', () => {
  // 500 parados na Gravação e 0 livres: os 200 da usinagem ainda são necessários na Pintura.
  const cards = [card('A', 4, 200, { product_id: 'A', monthly_average: 100 }), card('W', 8, 500, { product_id: 'A', status: 'waiting' })];
  assert.equal(run(cards).get('A').status, 'dated');
  assert.equal(run([cards[0], { ...cards[1], status: 'open' }]).get('A').status, 'hold');
});

test('falta bucha: o estoque atende os lotes na ordem das datas; sem saldo informado não há aviso', () => {
  const cards = [card('2', 5, 100, { sku: 'A' }), card('1', 7, 60, { sku: 'A' }), card('3', 8, 40, { sku: 'A' }), card('4', 7, 30, { sku: 'B' }), card('5', 7, 30, { sku: 'C' }), card('6', 7, 50, { sku: 'A', status: 'waiting' })];
  const paths = new Map(cards.map(item => [item.id, path(item.stage)])), dated = (date, pieces) => ({ status: 'dated', date, pieces });
  const forecasts = new Map([['1', dated('2027-01-05', 60)], ['2', dated('2027-01-07', 100)], ['3', dated('2027-01-04', 40)], ['4', dated('2027-01-05', 30)], ['5', dated('2027-01-05', 30)], ['6', { status: 'waiting' }]]);
  // A usa 2 buchas X por peça; B usa Y, sem saldo informado; C não tem bucha na planilha.
  markBuchaShortage({ cards, paths, forecasts, needs: new Map([['A', new Map([['X', 2]])], ['B', new Map([['Y', 1]])], ['C', new Map()]]), stock: new Map([['X', 160]]) });
  // 160 ÷ 2 = 80 peças: 60 do lote 1 e 20 do lote 2. O lote 3 já passou do Embuchamento.
  assert.deepEqual(['1', '2', '3', '4', '5', '6'].map(id => forecasts.get(id).bucha_missing), [undefined, 80, undefined, undefined, undefined, undefined]);
});
