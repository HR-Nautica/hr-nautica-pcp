import test from 'node:test';
import assert from 'node:assert/strict';
import { CAPACITY_DEFAULTS } from '../../server/production-forecast.js';
import { buildStageLoad } from '../../server/stage-load.js';
import { buildProductionBoard, standardRouting } from '../../server/production-board.js';

const card = (id, product_id, stage, pieces, extra = {}) => ({ kind: 'helice', id, number: 'OPH-' + id, product_id, sku: product_id, description: product_id, stage, stage_rank: 1, pieces, status: 'open', ...extra });
const item = (id, stock, monthly, months = 3) => ({ id, stock_one_quantity: stock, monthly_average: monthly, production_months: months });
const run = (cards, items) => buildStageLoad({ cards, items, stages: CAPACITY_DEFAULTS, paths: new Map(cards.map(lot => [lot.id, Array.from({ length: 9 - lot.stage }, (_, index) => lot.stage + index)])) });

test('carga: cada etapa soma o que ainda vai passar por ela; saldo de bruto não conta', () => {
  const { stages, waiting } = run([card('1', 'A', 4, 1000), card('2', 'A', 7, 500), card('b', 'X', 3, 900, { kind: 'bruto_stock' })], [item('A', 0, 1000)]);
  assert.deepEqual(stages.map(({ stage, pieces, monthly }) => [stage, pieces, monthly]), [[1, 0, 4000], [2, 0, 4000], [4, 1000, 4000], [6, 1000, 4000], [7, 1500, 5000], [8, 1500, 6000]]);
  assert.deepEqual(waiting, []);
});

test('podem esperar: o que passa do total sai primeiro do lote mais no começo; sem dado fica de fora', () => {
  const { stages, waiting } = run([
    card('1', 'A', 4, 100), card('2', 'A', 5, 200), // 50 + 300 − 3 × 50 = 200 a mais: 100 do lote 1 e 100 do lote 2
    card('3', 'B', 5, 40), // sem venda: tudo
    card('4', 'C', 4, 109), // 109 − 100 = 9: arredondamento do Colocar OP
    card('5', 'D', 4, 500), card('6', 'E', 4, 500), card('7', 'F', 4, 500) // sem saldo, sem média e em falta
  ], [item('A', 50, 50), item('B', 0, 0, 5), item('C', 0, 20, 5), item('D', null, 10), { ...item('E', 10, null), production_months: null }, item('F', -600, 10)]);
  assert.deepEqual(waiting.map(lot => [lot.id, lot.can_wait, lot.coverage_months, lot.target_months]), [['3', 40, null, 5], ['1', 100, 7, 3], ['2', 100, 7, 3]]);
  assert.deepEqual(stages.map(({ stage, can_wait: spare }) => [stage, spare]), [[1, 0], [2, 0], [4, 100], [6, 240], [7, 240], [8, 240]]);
});

test('mesma etapa: espera o último da fila', () => {
  const { waiting } = run([card('1', 'A', 4, 100, { stage_rank: 1 }), card('2', 'A', 4, 100, { stage_rank: 2 })], [item('A', 50, 50)]);
  assert.deepEqual(waiting.map(lot => [lot.id, lot.can_wait]), [['2', 100]]);
});

test('quadro: devolve a carga com a capacidade salva e as etapas da OP nova', () => {
  const order = { id: 'O', number: 'OPH-1', product_id: 'H', sku: 'H', description: 'H', status: 'open', completed_stage_count: 3, routing: standardRouting(), remaining_quantity: 380 };
  const { load } = buildProductionBoard({ items: [{ ...item('H', 0, 100), primary_sku: 'H', description: 'H', raw_products: [] }], orders: [order], brutoProducts: [], capacity: { ...CAPACITY_DEFAULTS, 4: { monthly: 1000, days: 0 } } });
  assert.deepEqual([load.stages.find(row => row.stage === 4), load.new_order], [{ stage: 4, name: 'CODAN usinagem', monthly: 1000, pieces: 380, can_wait: 80 }, [4, 5, 6, 7, 8]]);
});

test('podem esperar segue o Quadro: só o que ele manda segurar; da Pintura em diante segue; parado não conta', () => {
  const flow = (send, hold) => ({ stage: 5, send, hold });
  const list = (cards, stock = 0) => run(cards, [item('A', stock, 10)]).waiting.map(lot => [lot.id, lot.can_wait]);
  // 100 − 30 = 70 a mais, mas o Quadro manda pintar o lote todo, ou 50 dele.
  assert.deepEqual(list([card('1', 'A', 5, 100, { flow: flow(100, 0) })]), []);
  assert.deepEqual(list([card('1', 'A', 5, 100, { flow: flow(50, 50) })]), [['1', 50]]);
  assert.deepEqual(list([card('1', 'A', 7, 100), card('2', 'A', 5, 40, { flow: flow(0, 40) })]), [['2', 40]]);
  // 70 na mesa em espera: só os 30 que andam contam, e completam o total.
  assert.deepEqual(list([card('1', 'A', 5, 70, { status: 'waiting', flow: flow(0, 70) }), card('2', 'A', 4, 30)]), []);
});
