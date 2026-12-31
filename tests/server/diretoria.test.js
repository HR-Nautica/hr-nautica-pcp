import test from 'node:test';
import assert from 'node:assert/strict';
import { buildDiretoria, classifyAbc, latestCounts, monthSales } from '../../server/diretoria.js';
import { readHeliceShortageOrders, shortageCause, supplyShortageOrders } from '../../server/shortage-cause.js';

const item = (id, extra) => ({ id, sku: id, description: id, family: 'suprimento', unit: 'PÇ', physical: 0, awaiting: 0, sold: 0, free: (extra.physical ?? 0) - (extra.sold ?? 0), monthly: 0, sale_monthly: extra.monthly ?? 0, on_order: 0, cost: 1, ...extra });

const now = new Date('2026-12-31T15:00:00Z'), limits = { OC: 20, OP: 30 };
const order = (type, opened, extra) => ({ type, number: type + '-1', opened, exact: true, quantity: 50, closed: null, ...extra });
const cause = extra => shortageCause({ missing: 40, month: 20, average: 20, limits, now, ...extra }), reasons = extra => cause(extra).reasons;
test('motivo da falta: venda acima de 2 médias está ok; sem pedido é cobertura; fora do prazo é de compras ou produção', () => {
  assert.deepEqual([reasons({ month: 41 }), reasons({ month: 40 }), reasons({ month: 41, average: 0 })], [['venda'], ['cobertura'], ['cobertura']]);
  // 20 dias é o prazo da OC; a OP tem 30.
  assert.deepEqual([reasons({ orders: [order('OC', '2026-12-11')] }), reasons({ orders: [order('OC', '2026-12-10')] }), reasons({ orders: [order('OP', '2026-12-10')] }), reasons({ orders: [order('OP', '2026-11-30')] })],
    [['cobertura'], ['compras'], ['cobertura'], ['producao']]);
  // Atrasado, mas menor que a falta: os dois. Duas linhas da mesma OC somam.
  assert.deepEqual([reasons({ orders: [order('OC', '2026-11-01', { quantity: 10 })] }), reasons({ orders: [order('OC', '2026-11-01', { quantity: 20 }), order('OC', '2026-11-01', { quantity: 20 })] })], [['cobertura', 'compras'], ['compras']]);
});

test('motivo da falta: cobertura do dia em que o pedido foi aberto', () => {
  const orders = [order('OC', '2026-11-01')], states = free => [{ at: '2026-10-20T12:00:00Z', free: 999 }, { at: '2026-11-01T13:00:00Z', free }, { at: '2026-11-20T12:00:00Z', free: -5 }];
  // 30 peças com média 20 = 1,5 mês, mais que os 20 dias: só compras. 10 peças = 15 dias: já faltaria, e ainda atrasou.
  let result = cause({ orders, states: states(30) });
  assert.deepEqual([result.reasons, result.order.coverage, result.order.days, result.order.limit], [['compras'], 1.5, 60, 20]);
  assert.deepEqual(reasons({ orders, states: states(10) }), ['cobertura', 'compras']);
  // OC antiga, sem posição do estoque naquele dia: não inventa cobertura.
  result = cause({ orders, states: [{ at: '2026-12-20T12:00:00Z', free: 1 }] });
  assert.deepEqual([result.reasons, result.order.coverage], [['compras'], null]);
});

test('motivo da falta: carga inicial sem data e falta já resolvida', () => {
  const old = order('OP', '2026-12-21', { exact: false });
  assert.deepEqual([reasons({ orders: [old] }), reasons({ orders: [{ ...old, opened: null }] }), reasons({ orders: [{ ...old, opened: '2026-11-01' }] }), reasons({ orders: [{ ...old, quantity: 5 }] })], [['semdata'], ['semdata'], ['producao'], ['cobertura']]);
  // Faltou em 10/12: a OC que levou 34 dias era atraso; a que chegou antes ou abriu depois não cobre.
  const at = '2026-12-10T12:00:00Z', result = cause({ at, orders: [order('OC', '2026-11-11', { closed: '2026-12-15' })] });
  assert.deepEqual([result.reasons, result.order.days, result.order.after], [['compras'], 34, false]);
  assert.deepEqual([cause({ at, orders: [order('OC', '2026-11-01', { closed: '2026-12-05' })] }).order, reasons({ at, orders: [order('OC', '2026-11-25', { closed: '2026-12-12' })] })], [null, ['cobertura']]);
  const later = cause({ at, orders: [order('OC', '2026-12-11')] });
  assert.deepEqual([later.reasons, later.order.after], [['cobertura'], true]);
});

test('OPs de hélice que explicam a falta: lote separado usa a data da OP de origem; carga inicial não tem data certa', async () => {
  const row = (id, extra) => ({ value: JSON.stringify({ id, number: id, product_id: 'h', status: 'open', completed_stage_count: 1, routing: [], remaining_quantity: 5, created_at: '2026-11-01T12:00:00Z', ...extra }) });
  const client = { query: async () => ({ rows: [row('OPH-1'), row('OPH-1.1', { parent_id: 'OPH-1', created_at: '2026-12-20T12:00:00Z' }), row('OPH-2', { origin: { type: 'planilha' } }), row('OPH-3', { status: 'completed', finished_quantity: 7, finished_at: '2026-12-12T12:00:00Z' }), row('OPH-4', { status: 'cancelled' }), row('OPB-1', { kind: 'bruto' })] }) };
  assert.deepEqual((await readHeliceShortageOrders(client, ['h'])).get('h').map(entry => [entry.number, entry.opened.slice(5, 10), entry.exact, entry.quantity, Boolean(entry.closed)]).sort(),
    [['OPH-1', '11-01', true, 5, false], ['OPH-1', '11-01', true, 5, false], ['OPH-2', '11-01', false, 5, false], ['OPH-3', '11-01', true, 7, true]]);
});

test('pedidos de suprimentos que explicam a falta: linhas, recebidos e kit', () => {
  const kits = { K: [{ sku: 'P1', per_kit: 1 }, { sku: 'P2', per_kit: 2 }] }, base = { order: 'OCS-000002', date: '2026-11-01', stock_used: 0, responsible: 'ALBERTO', description: 'PEÇA - RV' };
  const lines = [{ ...base, sku: 'a', kit: null, pending: 30, ordered: 50, arrived: { quantity: 30 } }, { ...base, order: 'OPS-000001', sku: 'B', kit: null, pending: 9, ordered: 9, date: null, origin: 'produzido' }, { ...base, sku: 'P2', kit: 'K', pending: 20, ordered: 20 }];
  const history = [{ ...base, type: 'recebido', sku: 'A', kit: null, quantity: 20, left: 30, at: '2026-11-20T12:00:00Z' }, { ...base, type: 'recebido', sku: 'P1', kit: 'K', ordered: 10, pending: 10, quantity: 10, left: 0, at: '2026-11-20T12:00:00Z' }];
  const found = supplyShortageOrders({ lines, history, kits, positions: new Map() }), pick = sku => found.get(sku).map(entry => [entry.type, entry.number, entry.opened, entry.exact, entry.quantity, Boolean(entry.closed), Boolean(entry.arrived)]);
  assert.deepEqual(pick('A'), [['OC', 'OCS-000002', '2026-11-01', true, 30, false, true], ['OC', 'OCS-000002', '2026-11-01', true, 20, true, false]]);
  assert.deepEqual([pick('B'), pick('K')], [[['OP', 'OPS-000001', null, false, 9, false, false]], [['OC', 'OCS-000002', '2026-11-01', true, 10, false, false]]]);
});

test('venda do mês: pedidos novos mais o que saiu, com as entradas de volta na conta', () => {
  const step = (previous, current, sold_before, sold, entered = 0, at = 'x') => ({ product_id: 'p', previous, current, sold_before, sold, entered, at });
  // 10 vendidas antes do período não contam; 30 saíram e 5 novas ficaram pendentes.
  assert.equal(monthSales([step(100, 70, 10, 15)]).get('p').month, 35);
  // Entraram 50 e o saldo só subiu 20: saíram 30.
  assert.equal(monthSales([step(100, 120, 0, 0, 50)]).get('p').month, 30);
  // Planilha de vendidos incompleta no meio não cria venda.
  assert.equal(monthSales([step(10, 10, 8, 0), step(10, 10, 0, 8)]).get('p').month, 0);
  const past = monthSales([step(5, 5, 0, 12, 0, 'dia 1'), step(5, 40, 12, 12, 0, 'dia 2')]).get('p');
  assert.deepEqual([past.worst, past.worst_at], [7, 'dia 1']);
});

test('curva ABC: 80% do valor da saída é A, até 95% é B; sem custo ou sem saída fica sem classe', () => {
  const classes = classifyAbc([item('a', { monthly: 80 }), item('b', { monthly: 15 }), item('c', { monthly: 5 }), item('d', { monthly: 500, cost: null }), item('e', { monthly: 0 })]);
  assert.deepEqual([...classes], [['a', 'A'], ['b', 'B'], ['c', 'C']]);
  // Um item que sozinho passa de 80% continua A.
  assert.equal(classifyAbc([item('x', { monthly: 99 }), item('y', { monthly: 1 })]).get('x'), 'A');
});

test('indicadores: giro, ruptura, acuracidade e faltas', () => {
  const items = [item('a', { physical: 10, monthly: 10, cost: 10 }), item('b', { physical: 2, sold: 5, monthly: 5, cost: 4, on_order: 3 }), item('m', { family: 'material', physical: 50, monthly: 50, sale_monthly: 0, cost: 2 }), item('u', { family: 'material', physical: null, free: null, monthly: 9, sale_monthly: 0, uncounted: true }), item('s', { family: 'sem', physical: 100, cost: 1 })];
  const counts = latestCounts([{ product_id: 'a', previous: 8, current: 10, at: 1 }, { product_id: 'a', previous: 10, current: 10, at: 2 }, { product_id: 'm', previous: 40, current: 50, at: 1 }, { product_id: 's', previous: null, current: 100, at: 1 }]);
  const data = buildDiretoria({ items, counts, now, orders: new Map([['b', [order('OC', '2026-11-01', { quantity: 3 })]]]), sales: new Map([['b', { month: 6, worst: 9, worst_at: 'x' }], ['a', { month: 30, worst: 4, worst_at: 'dia' }]]) });
  // Estoque 100 + 8 + 100 + 100; saída só da venda: 100 + 20 por mês.
  assert.deepEqual([data.total.stock_value, data.total.month_value, data.total.turnover], [308, 120, 4.7]);
  assert.deepEqual([data.total.ruptures, data.total.rupture, data.total.no_balance, data.uncounted], [1, 0.3333, 1, 1]);
  assert.deepEqual([data.total.counted, data.total.right, data.total.accuracy, data.total.difference_value], [2, 1, 0.5, 20]);
  const short = Object.fromEntries(data.items.filter(row => row.shortage).map(row => [row.id, [row.shortage.now, row.shortage.quantity, row.shortage.reasons]]));
  assert.deepEqual(short, { a: [false, 4, ['venda']], b: [true, 3, ['compras']] });
  assert.deepEqual(data.families.map(family => family.key), ['suprimento', 'material', 'sem']);
});
