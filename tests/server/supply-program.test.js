import test from 'node:test';
import assert from 'node:assert/strict';
import { buildSupplyOrder, incomingBySku, parseSupplySheet, supplyNeed, supplyOrigin } from '../../server/supply-program.js';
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
test('kit em pedido conta só o que as peças completam', () => {
  const list = { K: [{ sku: 'A', per_kit: 1 }, { sku: 'B', per_kit: 2 }] };
  const incoming = incomingBySku([{ sku: 'A', kit: 'K', pending: 10, stock_used: 5 }, { sku: 'B', kit: 'K', pending: 21, stock_used: 0 }, { sku: 'A', kit: null, pending: 4 }], list);
  assert.deepEqual([...incoming], [['A', 4], ['K', 10]]);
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
