import test from 'node:test';
import assert from 'node:assert/strict';
import { buildDiretoria, classifyAbc, latestCounts, monthSales, shortageReason } from '../../server/diretoria.js';

const item = (id, extra) => ({ id, sku: id, description: id, family: 'suprimento', unit: 'PÇ', physical: 0, awaiting: 0, sold: 0, free: (extra.physical ?? 0) - (extra.sold ?? 0), monthly: 0, sale_monthly: extra.monthly ?? 0, on_order: 0, cost: 1, ...extra });

test('motivo da falta: venda acima de 2 médias está ok; o resto é atraso ou planejamento', () => {
  assert.equal(shortageReason({ missing: 5, month: 21, average: 10, on_order: 0 }), 'venda');
  assert.equal(shortageReason({ missing: 5, month: 20, average: 10, on_order: 5 }), 'atraso');
  assert.equal(shortageReason({ missing: 5, month: 20, average: 10, on_order: 4 }), 'planejamento');
  assert.equal(shortageReason({ missing: 5, month: 50, average: 0, on_order: 0 }), 'planejamento');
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
  const data = buildDiretoria({ items, counts, sales: new Map([['b', { month: 6, worst: 9, worst_at: 'x' }], ['a', { month: 30, worst: 4, worst_at: 'dia' }]]) });
  // Estoque 100 + 8 + 100 + 100; saída só da venda: 100 + 20 por mês.
  assert.deepEqual([data.total.stock_value, data.total.month_value, data.total.turnover], [308, 120, 4.7]);
  assert.deepEqual([data.total.ruptures, data.total.rupture, data.total.no_balance, data.uncounted], [1, 0.3333, 1, 1]);
  assert.deepEqual([data.total.counted, data.total.right, data.total.accuracy, data.total.difference_value], [2, 1, 0.5, 20]);
  const short = Object.fromEntries(data.items.filter(row => row.shortage).map(row => [row.id, [row.shortage.now, row.shortage.quantity, row.shortage.reason]]));
  assert.deepEqual(short, { a: [false, 4, 'venda'], b: [true, 3, 'atraso'] });
  assert.deepEqual(data.families.map(family => family.key), ['suprimento', 'material', 'sem']);
});
