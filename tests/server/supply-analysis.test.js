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

test('suprimentos: programados primeiro, com média, pedido, sugestão e origem', () => {
  const plan = (sku, description, responsible) => ({ sku, description, unit: 'PÇ', responsible });
  const program = { target_months: 3, items: [plan('A', 'Vela - RV', 'ALBERTO'), plan('b  1', 'Mangueira', 'SHEILA'), plan('C', 'Kit', 'ALBERTO')], averages: { A: 10, 'B 1': 20.3, D: 5 }, kits: {} };
  const rows = buildSupplyRows([item('D', '0', 0), item('A', '30', 25), item('B 1', '10', 4), item('C', null, 0)], { program, lines: [{ sku: 'A', kit: null, pending: 100, stock_used: 0 }] });
  assert.deepEqual(rows.map(row => [row.sku, row.origin, row.free, row.on_order, row.buy, row.suggested, row.rank]),
    [['B 1', 'produzido', 6, 0, 54.9, 55, 1], ['A', 'revenda', 5, 100, 0, 0, 2], ['C', 'revenda', null, 0, null, 0, 3], ['D', null, 0, 0, null, 0, null]]);
});

test('suprimentos: prioridade começa pelo que falta em maior quantidade, depois menor cobertura e menor estoque', () => {
  // [sku, físico, vendido, média]: pedidos em aberto e sugestão de compra não mudam a ordem.
  const data = [['GRANDE', 390, 0, 200], ['MANGUEIRA', 224, 0, 233], ['EIXO', 1, 0, 0.1], ['PARADO 5', 5, 0, 0], ['PARADO 0', 0, 0, 0], ['NEGATIVO PARADO', -3, 0, 0], ['VENDIDO SEM MEDIA', 0, 2, 0], ['ZERADO', 0, 0, 20], ['ZERADO POUCO', 0, 0, 0.5], ['FALTA 4', 0, 4, 1], ['FALTA 90', 50, 140, 57], ['SEM DADO', null, null, 99]];
  const program = { target_months: 3, items: data.map(([sku]) => ({ sku, description: sku, unit: 'PÇ', responsible: 'SHEILA' })), averages: Object.fromEntries(data.map(([sku, , , monthly]) => [sku, monthly])), kits: {} };
  const rows = buildSupplyRows(data.map(([sku, physical, sold]) => item(sku, physical, sold)), { program, lines: [{ sku: 'FALTA 90', kit: null, pending: 300, stock_used: 0 }] });
  assert.deepEqual(rows.map(row => row.sku), ['FALTA 90', 'FALTA 4', 'VENDIDO SEM MEDIA', 'ZERADO', 'ZERADO POUCO', 'MANGUEIRA', 'GRANDE', 'EIXO', 'PARADO 5', 'NEGATIVO PARADO', 'PARADO 0', 'SEM DADO']);
  // FALTA 90 tem 300 a caminho: manda 204 para completar 2 meses.
  assert.deepEqual(rows.filter(row => row.send).map(row => [row.sku, row.send]), [['FALTA 90', 204]]);
  // Urgente: não chega a 1 mês nem com os pedidos em aberto (FALTA 90 tem 300 a caminho).
  assert.deepEqual(rows.filter(row => row.urgent).map(row => [row.sku, row.urgent]), [['FALTA 4', 5], ['VENDIDO SEM MEDIA', 2], ['ZERADO', 20], ['ZERADO POUCO', 1], ['MANGUEIRA', 9]]);
  assert.deepEqual(rows.map(row => row.rank), rows.map((_, index) => index + 1));
});
