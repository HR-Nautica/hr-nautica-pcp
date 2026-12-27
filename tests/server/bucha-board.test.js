import test from 'node:test';
import assert from 'node:assert/strict';
import { buildBuchaBoard } from '../../server/bucha-board.js';
import { buchaRouting, withReceipt, withRework } from '../../server/production-stages.js';

const row = (code, extra) => ({ code, product_id: code, registered: true, description: code, finalizada: 0, consumption: 100, critical: 0, coverage: 0, priority: 1, latao: [{ diameter: '1"', per_piece_mm: 100 }], ...extra });
const op = (id, code, count, quantity, extra) => ({ id, kind: 'bucha', number: 'OPBU-' + id, product_id: code, sku: code, status: 'open', routing: buchaRouting(), completed_stage_count: count, quantity, remaining_quantity: quantity, events: [], ...extra });
const latao = (stock, order = 0) => [{ diameter: '1"', sku: 'HR LR 006', stock_m: stock, on_order_m: order }];
const column = (board, key) => board.stages.find(stage => stage.key === key);

test('quadro das buchas: colunas, fila por urgência e cobertura considerando o que está à frente', () => {
  const rows = [row('A', { finalizada: 50, coverage: 0.5, priority: 2 }), row('B', { finalizada: 80, coverage: 0.8, critical: 200, priority: 1 }), row('C', { consumption: 0, coverage: null, priority: 3 })];
  const orders = [op('1', 'A', 1, 10), op('2', 'B', 1, 10), op('3', 'A', 2, 300), op('4', 'C', 1, 10),
    op('5', 'B', 3, 7, { routing: withRework(buchaRouting(), 2) }), op('6', 'X', 1, 5), op('7', 'A', 1, 5, { status: 'completed' })];
  const board = buildBuchaBoard({ rows, latao: latao(null), orders });
  assert.deepEqual(board.stages.map(stage => stage.name), ['Aguardando matéria-prima', 'Usinagem', 'Vulcanização', 'Aguardando recebimento', 'Estoque', 'Em retrabalho']);
  // B é urgente (80 + 7 em retrabalho < 200); A tem 300 na vulcanização à frente; C não tem consumo.
  assert.deepEqual(column(board, 'usinagem').cards.map(card => [card.sku, card.stage_rank, card.ahead, card.stage_priority, card.urgent]), [['B', 1, 7, 0.8, true], ['A', 2, 300, 3.5, false], ['C', 3, 0, null, false]]);
  assert.deepEqual(column(board, 'retrabalho').cards.map(card => [card.sku, card.next_stage]), [['B', 'Estoque']]);
  assert.deepEqual([column(board, 'estoque').pieces, column(board, 'estoque').cards[0].sku], [130, 'B']);
  assert.deepEqual(board.unmapped.map(order => order.number), ['OPBU-6']);
});

test('retrabalho vindo da usinagem ainda passa pela vulcanização e não conta à frente dela', () => {
  const board = buildBuchaBoard({ rows: [row('A')], latao: latao(null), orders: [op('1', 'A', 2, 10), op('2', 'A', 2, 40, { routing: withRework(buchaRouting(), 1) })] });
  assert.deepEqual([column(board, 'vulcanizacao').cards[0].ahead, column(board, 'retrabalho').cards[0].ahead, column(board, 'retrabalho').cards[0].next_stage], [0, 10, 'Vulcanização']);
});

test('aguardando recebimento: fora do estoque, mas conta à frente da vulcanização', () => {
  const board = buildBuchaBoard({ rows: [row('A', { finalizada: 5 })], latao: latao(null), orders: [op('1', 'A', 2, 10), op('2', 'A', 3, 40, { routing: withReceipt(buchaRouting()) })] });
  assert.deepEqual([column(board, 'recebimento').pieces, column(board, 'recebimento').cards[0].ahead, column(board, 'vulcanizacao').cards[0].ahead, column(board, 'estoque').pieces], [40, 0, 40, 5]);
});

test('matéria-prima: distribui latão livre e comprado na ordem da fila', () => {
  const rows = [row('A', { coverage: 0.1, finalizada: 10 }), row('B', { coverage: 0.5, finalizada: 50 }), row('C', { coverage: 0.9, finalizada: 90 })];
  const waiting = [op('1', 'A', 0, 100), op('2', 'B', 0, 100), op('3', 'C', 0, 100)];
  const status = (stock, order, extra = []) => column(buildBuchaBoard({ rows, latao: latao(stock, order), orders: [...waiting, ...extra] }), 'aguardando').cards.map(card => [card.sku, card.materials[0].status, card.materials[0].missing_m]);
  assert.deepEqual(status(12, 9), [['A', 'DISPONIVEL', 0], ['B', 'COMPRADO', 9], ['C', 'COMPRAR', 9]]);
  assert.deepEqual(status(null, 10), [['A', 'COMPRADO', 12], ['B', 'INFORMAR', 0], ['C', 'INFORMAR', 0]]);
  // O que está em usinagem ainda vai baixar 10 m; o que já está na vulcanização, não.
  assert.equal(status(12, 0, [op('4', 'A', 1, 100)])[0][1], 'COMPRAR');
  assert.equal(status(12, 0, [op('4', 'A', 2, 100)])[0][1], 'DISPONIVEL');
  // Falta das OPs em usinagem consome primeiro o que está em pedido (15 − 10): faltam 50 pç, 2 barras; com 100 pç à frente, A cede a vez a B.
  assert.deepEqual(status(0, 15, [op('4', 'A', 1, 100)])[0], ['B', 'COMPRAR', 6]);
});

test('OCs de latão em aberto: só o que falta chegar, com as buchas', () => {
  const purchases = [{ id: 'p', number: 'OC-000001', created_at: '2026-12-22T12:00:00Z', status: 'partial', supplier: { name: 'Fornecedor a definir' },
    lines: [{ sku: 'HR LR 006', description: 'LATÃO', quantity: 12, received_quantity: 4.5, bar_note: '4 barras de 3 metros', buchas: [{ code: 'A' }] }, { sku: 'X', quantity: 3, received_quantity: 3, buchas: [] }] }];
  const board = buildBuchaBoard({ rows: [row('A')], latao: latao(null), orders: [], purchases });
  assert.deepEqual(board.purchases.map(line => [line.number, line.sku, line.pending_m, line.buchas]), [['OC-000001', 'HR LR 006', 7.5, ['A']]]);
});

test('latão em barras inteiras, como na Análise: os metros bastam, as peças não cabem', () => {
  // 1 barra de 3 m rende 2 peças de 1.400 mm; 3 peças pedem 4,2 m. Com 4,5 m em estoque (barra + ponta de 1,5) cabem; com 4,2 m, não.
  const rows = [row('A', { latao: [{ diameter: '1"', per_piece_mm: 1400 }] }), row('B', { coverage: 5, finalizada: 500, latao: [{ diameter: '1"', per_piece_mm: 100 }] })];
  const materials = (stock, orders, options = {}) => column(buildBuchaBoard({ rows, latao: latao(stock), orders, ...options }), 'aguardando').cards.map(card => [card.materials[0].status, card.materials[0].missing_m]);
  assert.deepEqual(materials(4.5, [op('1', 'A', 0, 3)]), [['DISPONIVEL', 0]]);
  assert.deepEqual(materials(4.2, [op('1', 'A', 0, 3)]), [['COMPRAR', 3]]);
  assert.deepEqual(materials(4.2, [op('1', 'A', 0, 3)], { barMeters: 6 }), [['DISPONIVEL', 0]]);
  // A segunda OP cabe na sobra da barra que a primeira já pede.
  assert.deepEqual(materials(0, [op('1', 'A', 0, 1), op('2', 'B', 0, 10)]), [['COMPRAR', 3], ['COMPRAR', 0]]);
});

test('lote em espera não conta à frente e leva a data em que parou', () => {
  const board = buildBuchaBoard({ rows: [row('A')], latao: latao(null), orders: [op('1', 'A', 1, 10), op('2', 'A', 2, 40, { status: 'waiting', created_at: '2026-12-20T12:00:00Z' })] });
  assert.deepEqual([column(board, 'usinagem').cards[0].ahead, column(board, 'vulcanizacao').cards[0].waiting_since], [0, '2026-12-20T12:00:00Z']);
});
