import test from 'node:test';
import assert from 'node:assert/strict';
import { buildSupplyOrder, incomingBySku, kitOrders, parseSupplySheet, splitSupplyLines, supplyMonths, supplyNeed, supplyOrigin } from '../../server/supply-program.js';
import { supplySheet } from '../helpers/supply-sheet.js';

const kits = [['KIT 1', 'CABEÇOTE - RV', 'P1', 1, 7], ['KIT 1', 'JOGO - RV', 'KIT 1.', 2, null], ['SO 1', 'REPARO - RV', 'SO 1.', 1, 3]];
const buffer = supplySheet({ items: [['KIT 1', 'KIT DE JUNTAS - RV', 'ALBERTO'], ['HR  M 1', 'MANGUEIRA', 'SHEILA', 'mt'], ['P1', 'CABEÇOTE - RV', 'ALBERTO']], averages: [['HR M 1', 57.2], ['P1', 0]], kits,
  open: [{ sku: 'P1', description: 'CABEÇOTE - RV', pending: 30, responsible: 'ALBERTO', order: '008/26', kit: 'KIT 1' }, { sku: 'HR M 1', description: 'MANGUEIRA', pending: 3, ordered: 80, responsible: 'SHEILA' }] });

test('planilha: itens até a lista de inativar, médias, kits de mais de uma peça, pedidos e sequência', () => {
  const sheet = parseSupplySheet(buffer);
  assert.deepEqual(sheet.items.map(item => [item.sku, item.unit, item.responsible]), [['KIT 1', 'PÇ', 'ALBERTO'], ['HR  M 1', 'MT', 'SHEILA'], ['P1', 'PÇ', 'ALBERTO']]);
  assert.deepEqual([sheet.averages, sheet.months, Object.keys(sheet.kits), sheet.secondary, sheet.sequence], [{ 'HR M 1': 57.2 }, 3, ['KIT 1'], { P1: 7 }, { year: '26', last: 9 }]);
  assert.deepEqual(sheet.lines.map(line => [line.sku, line.order, line.kit, line.ordered, line.pending, line.date]), [['P1', '008/26', 'KIT 1', 30, 30, '2026-12-15'], ['HR M 1', null, null, 80, 3, '2026-12-15']]);
  assert.throws(() => parseSupplySheet(Buffer.from('x')), /aba|planilha/i);
});
test('origem: marca RV no fim do nome ou item do Alberto é revenda', () => {
  assert.deepEqual([['HR CPY 010', 'CAPA P/ CAPÔ', 'ALBERTO'], ['HR TCJ 002', 'TAMPA - RV', 'SHEILA'], ['HR MG 007', 'MANGUEIRA', 'SHEILA'], ['UN4996', 'KIT BB', 'ALBERTO']].map(([sku, description, responsible]) => supplyOrigin({ sku, description, responsible })), ['revenda', 'revenda', 'produzido', 'produzido']);
  assert.deepEqual(['VELA B8HS - RV', 'VELA -RV ', 'CAPA P/ CAPÔ', 'MARVEL', null].map(description => supplyOrigin({ description })), ['revenda', 'revenda', 'produzido', 'produzido', 'produzido']);
});
test('contas da planilha: comprar e coberturas', () => {
  const need = (physical, sold, incoming, monthly) => { const row = supplyNeed({ physical, sold, incoming, monthly, months: 3 }); return [row.free, row.virtual, row.buy, row.coverage]; };
  assert.deepEqual(need(658, 268, 50, 202.3), [390, 440, 166.9, 1.928]);
  assert.deepEqual(need(0, 91, 303, 57.2), [-91, 212, 0, -1.591]);
  assert.deepEqual(need(0, 0, 0, 0.9), [0, 0, 2.7, 0]);
  assert.deepEqual(need(null, 0, 0, 5), [null, null, null, null]);
});
test('OP dividida como nas hélices: urgente até 1 mês, estoque até 2 e o resto pré-pronto', () => {
  const line = (sku, pending, date, extra) => ({ sku, pending, date, unit: 'PÇ', kit: null, stock_used: 0, ...extra }), row = (sku, free, monthly, sold = 0) => ({ sku, free, monthly, sold });
  const rows = [row('M', -90, 57.2), row('BOM', 300, 100), row('PARADO', 5, 0), row('VENDIDO', -4, 0, 4), row('SEM', null, 9), row('K', 2, 10), row('KG', 0, 1.25)];
  const lines = [line('M', 120, '2026-11-25'), line('M', 183, '2026-10-01'), line('BOM', 50, null), line('PARADO', 9, null), line('VENDIDO', 6, null), line('SEM', 9, null), line('P', 30, null, { kit: 'K', stock_used: 4 }), line('KG', 4, null, { unit: 'KG' }), line('M', 5, null, { origin: 'material' })];
  const split = splitSupplyLines(lines, rows, { target_months: 3, kits: { K: [{ sku: 'P', per_kit: 2 }] } }), read = at => { const item = split.get(lines[at]); return item ? [item.urgent, item.stock, item.ready, item.extra] : null; };
  // Faltam 148 para 1 mês e 205 para 2 meses: o pedido mais antigo cobre primeiro.
  assert.deepEqual([read(1), read(0)], [[148, 35, 0, 0], [0, 22, 57, 41]]);
  assert.deepEqual([2, 3, 4, 5, 6, 7, 8].map(read), [[0, 0, 0, 50], null, [4, 0, 0, 2], null, [12, 18, 0, 0], [1.25, 1.25, 1.25, 0.25], null]);
  // Outros meses escolhidos na tela: 1 no estoque e 0,5 em produção.
  const other = splitSupplyLines(lines, rows, { target_months: 1.5, stock_months: 1 });
  assert.deepEqual([other.get(lines[1]), other.get(lines[0])], [{ urgent: 148, stock: 0, ready: 28, extra: 7 }, { urgent: 0, stock: 0, ready: 0, extra: 120 }]);
  assert.deepEqual([supplyMonths({ target_months: 3 }), supplyMonths({ target_months: 1 }), supplyMonths({ target_months: 4.5, stock_months: 3 })].map(item => [item.stock, item.production, item.total]), [[2, 1, 3], [1, 0, 1], [3, 1.5, 4.5]]);
});
test('kit em pedido conta só o que as peças completam', () => {
  const list = { K: [{ sku: 'A', per_kit: 1 }, { sku: 'B', per_kit: 2 }] };
  const incoming = incomingBySku([{ sku: 'A', kit: 'K', pending: 10, stock_used: 5 }, { sku: 'B', kit: 'K', pending: 21, stock_used: 0 }, { sku: 'A', kit: null, pending: 4 }], list);
  assert.deepEqual([...incoming], [['A', 4], ['K', 10]]);
});
test('kit recebido em parte: o pedido continua inteiro até o Tiny mostrar kits completos', () => {
  const kits = { K: [{ sku: 'A', per_kit: 1 }, { sku: 'B', per_kit: 1 }] }, line = (sku, pending, extra) => ({ order: 'OCS-000001', sku, kit: 'K', ordered: 100, pending, stock_used: 0, ...extra });
  const got = (sku, quantity, hour, extra) => ({ type: 'recebido', order: 'OCS-000001', sku, kit: 'K', ordered: 100, quantity, left: 0, at: '2026-12-27T' + hour + ':00:00Z', ...extra });
  const read = (lines, history, position = '2026-12-28T00:00:00Z') => { const [order] = kitOrders({ lines, history, kits, positions: new Map([['K', Date.parse(position)]]) }); return [order.quantity, order.done, order.possible, order.incoming]; };
  // Chegaram 90 de A: antes a conta caía para 10 e sugeria mais 90 kits.
  assert.deepEqual(read([line('A', 10), line('B', 100)], [got('A', 90, 10, { left: 10 })]), [100, 0, 100, 100]);
  assert.deepEqual(read([line('B', 100)], [got('A', 10, 11), got('A', 90, 10, { left: 10 })]), [100, 0, 100, 100]);
  // Com 60 de B fecham 60 kits: saem do pedido só quando a posição do Tiny é posterior.
  const partial = [got('B', 60, 12, { left: 40 }), got('A', 100, 10)];
  assert.deepEqual([read([line('B', 40)], partial), read([line('B', 40)], partial, '2026-12-27T11:00:00Z')], [[100, 60, 100, 40], [100, 60, 100, 100]]);
  // B cancelada: nenhum kit fecha, mesmo com A em aberto.
  const cancelled = { type: 'cancelado', order: 'OCS-000001', sku: 'B', kit: 'K', ordered: 100, pending: 100, quantity: 0, left: 0, stock_used: 0, released: [], at: '2026-12-27T13:00:00Z' };
  assert.deepEqual(read([line('A', 10)], [cancelled, got('A', 90, 10, { left: 10 })]), [100, 0, 0, 0]);
  assert.deepEqual([...incomingBySku([line('A', 10)], kits, { history: [cancelled] })], [['K', 0]]);
  // Planilha: recebido antes da carga já está no Tiny; peça sem linha veio do estoque secundário. Cada número é um pedido.
  assert.deepEqual(read([line('A', 40), line('B', 40)], []), [100, 60, 100, 40]);
  assert.deepEqual(read([line('A', 100)], []), [100, 0, 100, 100]);
  assert.equal(incomingBySku([line('A', 10), line('B', 100), line('A', 30, { order: '009/26', ordered: 30 })], kits).get('K'), 130);
  // As peças que já chegaram atendem antes: dos 10 que faltam de A, nada é urgente se 90 já estão aqui e a meta de 1 mês é 80.
  const split = splitSupplyLines([line('A', 10), line('B', 100)], [{ sku: 'K', free: 0, monthly: 80, sold: 0 }], { target_months: 3, kits }, { history: [got('A', 90, 10, { left: 10 })], positions: new Map([['K', 0]]) });
  assert.deepEqual([...split.values()], [{ urgent: 0, stock: 10, ready: 0, extra: 0 }, { urgent: 80, stock: 20, ready: 0, extra: 0 }]);
});
test('kit coberto pelo estoque secundário conta como pedido até o Tiny mostrar', () => {
  const at = '2026-12-27T12:00:00Z', program = parseSupplySheet(buffer), order = buildSupplyOrder({ program, orders: { secondary: { P1: 12, 'KIT 1.': 30 } }, entries: [{ sku: 'KIT 1', quantity: 10 }], at });
  assert.deepEqual([order.lines, order.ops, order.oc, order.secondary, order.whole.map(item => [item.sku, item.kit, item.quantity])], [[], [], null, { P1: 2, 'KIT 1.': 10 }, [['KIT 1', 'KIT 1', 10]]]);
  const history = order.whole.map(item => ({ type: 'recebido', whole_kit: true, at, order: null, ...item })), read = position => incomingBySku([], program.kits, { history, positions: new Map([['KIT 1', Date.parse(position)]]) }).get('KIT 1');
  assert.deepEqual([read('2026-12-27T10:00:00Z'), read('2026-12-28T10:00:00Z')], [10, 0]);
});
test('pedido: numeração por ano e kit aberto em peças, usando antes o estoque secundário', () => {
  const at = '2026-12-23T12:00:00Z', program = parseSupplySheet(buffer);
  const order = buildSupplyOrder({ program, orders: { sequence: program.sequence, secondary: program.secondary }, entries: [{ sku: 'KIT 1', quantity: 10 }, { sku: 'HR M 1', quantity: 5 }], at });
  // Kit de revenda: uma OC; mangueira produzida: uma OP. Cada tipo segue a própria sequência.
  assert.deepEqual([order.ops, order.oc, order.numbers], [['OPS-000001'], 'OCS-000001', { op: 1, oc: 1 }]);
  assert.deepEqual(order.lines.map(line => line.order), ['OCS-000001', 'OCS-000001', 'OPS-000001']);
  assert.deepEqual(order.lines.map(line => [line.sku, line.kit, line.pending, line.stock_used, line.responsible, line.date]), [['P1', 'KIT 1', 3, 7, 'ALBERTO', '2026-12-23'], ['KIT 1.', 'KIT 1', 20, 0, 'ALBERTO', '2026-12-23'], ['HR  M 1', null, 5, 0, 'SHEILA', '2026-12-23']]);
  assert.deepEqual([order.secondary, order.used], [{ P1: 0 }, [{ sku: 'P1', quantity: 7 }]]);
  const made = { ...program, items: [...program.items, { sku: 'M 2', description: 'BULBO', responsible: 'SHEILA' }, { sku: 'V 1', description: 'VELA - RV', responsible: 'ALBERTO' }, { sku: 'V 2', description: 'CABO - RV', responsible: 'ALBERTO' }] };
  const next = buildSupplyOrder({ program: made, orders: { numbers: { op: 41, oc: 7 }, secondary: {} }, entries: ['HR M 1', 'V 1', 'M 2', 'V 2'].map(sku => ({ sku, quantity: 1 })), at });
  assert.deepEqual([next.lines.map(line => line.order), next.ops, next.oc, next.numbers], [['OPS-000042', 'OCS-000008', 'OPS-000043', 'OCS-000008'], ['OPS-000042', 'OPS-000043'], 'OCS-000008', { op: 43, oc: 8 }]);
  assert.throws(() => buildSupplyOrder({ program, orders: { sequence: program.sequence, secondary: {} }, entries: [{ sku: 'X', quantity: 1 }], at }), /fora da programação/);
});

test('kit: comprar mais de uma peça não aumenta os kits do pedido; comprar menos reduz os que fecham', () => {
  const kits = { 'KIT 1': [{ sku: 'A', per_kit: 1 }, { sku: 'B', per_kit: 1 }] }, part = (sku, extra) => ({ sku, kit: 'KIT 1', order: 'OCS-1', ordered: 100, pending: 100, stock_used: 0, ...extra });
  const [more] = kitOrders({ lines: [part('A', { requested: 100, ordered: 150, pending: 150 }), part('B')], kits });
  assert.deepEqual([more.quantity, more.possible], [100, 100]);
  // A peça B já entrou inteira: a compra maior da A não pode criar B que não existe.
  const got = { type: 'recebido', sku: 'B', kit: 'KIT 1', order: 'OCS-1', ordered: 100, pending: 100, quantity: 100, left: 0, at: '2026-12-29T12:00:00Z' };
  assert.deepEqual([kitOrders({ lines: [part('A', { requested: 100, ordered: 150, pending: 150 })], history: [got], kits })[0].possible], [100]);
  const [less] = kitOrders({ lines: [part('A', { requested: 100, ordered: 60, pending: 60 }), part('B')], kits });
  assert.deepEqual([less.quantity, less.possible], [100, 60]);
});
