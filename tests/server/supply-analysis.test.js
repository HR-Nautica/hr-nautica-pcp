import test from 'node:test';
import assert from 'node:assert/strict';
import { buildSupplyRows } from '../../server/supply-analysis.js';

const item = (id, physical, sold, extra) => ({ id, primary_sku: id, description: id, item_type: 'Componente', unit: 'UN', physical_quantity: physical, expected_outgoing_quantity: sold, ...extra });
test('suprimentos: sem hélice, bruto e bucha; falta primeiro; não informado não vira zero', () => {
  const rows = buildSupplyRows([item('A', '10', 0), item('B', '5', 8), item('C', null, 3), item('D', '4', null), item('N', '-50', 0), item('E', '1', 20, { item_type: 'Caixa' }),
    item('H', '1', 9, { item_type: 'Hélice usinada' }), item('I', '1', 9, { item_type: 'Hélice bruta' }), item('J', '1', 9, { item_type: 'Bucha' }), item('K', '2', 0, { item_type: null })]);
  assert.deepEqual(rows.map(row => [row.id, row.free]), [['E', -19], ['B', -3], ['N', -50], ['C', null], ['A', 10], ['D', null], ['K', 2]]);
  assert.deepEqual([rows[0].programmed, rows[0].buy, rows[6].type], [false, null, 'Sem tipo']);
});

test('suprimentos: programados primeiro, na ordem da planilha, com média, pedido, sugestão e origem', () => {
  const plan = (sku, description, responsible) => ({ sku, description, unit: 'PÇ', responsible });
  const program = { target_months: 3, items: [plan('A', 'Vela - RV', 'ALBERTO'), plan('b  1', 'Mangueira', 'SHEILA'), plan('C', 'Kit', 'ALBERTO')], averages: { A: 10, 'B 1': 20.3, D: 5 }, kits: {} };
  const rows = buildSupplyRows([item('D', '0', 0), item('A', '30', 25), item('B 1', '10', 4), item('C', null, 0)], { program, lines: [{ sku: 'A', kit: null, pending: 100, stock_used: 0 }] });
  assert.deepEqual(rows.map(row => [row.sku, row.origin, row.free, row.on_order, row.buy, row.suggested, row.priority]),
    [['B 1', 'produzido', 6, 0, 54.9, 55, 0.2], ['A', 'revenda', 5, 100, 0, 0, 0.5], ['C', 'produzido', null, 0, null, 0, null], ['D', null, 0, 0, null, 0, 0]]);
});
