import test from 'node:test';
import assert from 'node:assert/strict';
import { buildSupplyRows } from '../../server/supply-analysis.js';

const item = (id, physical, sold, extra) => ({ id, primary_sku: id, description: id, item_type: 'Componente', unit: 'UN', physical_quantity: physical, expected_outgoing_quantity: sold, ...extra });
test('suprimentos: sem hélice, bruto e bucha; falta primeiro; não informado não vira zero', () => {
  const rows = buildSupplyRows([item('A', '10', 0), item('B', '5', 8), item('C', null, 3), item('D', '4', null), item('N', '-50', 0), item('E', '1', 20, { has_bom: true, item_type: 'Caixa' }),
    item('H', '1', 9, { item_type: 'Hélice usinada' }), item('I', '1', 9, { item_type: 'Hélice bruta' }), item('J', '1', 9, { item_type: 'Bucha' }), item('K', '2', 0, { item_type: null })]);
  assert.deepEqual(rows.map(row => [row.id, row.free]), [['E', -19], ['B', -3], ['N', -50], ['C', null], ['A', 10], ['D', null], ['K', 2]]);
  assert.deepEqual([rows[0].has_bom, rows[0].has_routing, rows[6].type], [true, false, 'Sem tipo']);
});
