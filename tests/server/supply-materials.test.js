import test from 'node:test';
import assert from 'node:assert/strict';
import { buildMaterials } from '../../server/supply-materials.js';
import { buildBomGraph, unitFactor } from '../../server/supply-bom.js';
import { consumableGroup } from '../../server/consumo-stock.js';
import { monthlyUse, suggestPurchase, supplyUse } from '../../server/supply-monthly.js';

let next = 0;
const line = (parent, child, quantity, extra = {}) => ({ id: 'l' + ++next, version: 1, parent_product_id: parent, child_product_id: child, quantity, unit: 'UN', link_status: quantity === null ? 'pending' : 'active', family: 'F1', ...extra });
const item = (id, free, extra = {}) => ({ sku: id, description: id, unit: 'PÇ', free, on_order: 0, resale: false, available: Math.max(0, free ?? 0) + (extra.on_order ?? 0), ...extra });
const book = (...list) => new Map(list.map(entry => [entry.sku, entry]));
const pick = (result, ...keys) => Object.fromEntries(result.items.map(row => [row.id, keys.map(key => row[key])]));

test('materiais: conector pede mola e esfera, e latão só para o corpo que falta', () => {
  const graph = buildBomGraph([line('CON', 'CORPO', '1'), line('CON', 'MOLA', '1'), line('CON', 'ESFERA', '3'), line('CORPO', 'LATAO', '50', { unit: 'G' })]);
  const items = book(item('CON', 0), item('CORPO', 40), item('MOLA', 500), item('ESFERA', 100), item('LATAO', 1, { unit: 'KG' }));
  const result = buildMaterials({ entries: [{ id: 'CON', quantity: 100 }], open: [], graph, items });
  assert.deepEqual(pick(result, 'kind', 'need', 'missing'), { CORPO: ['produzir', 100, 60], MOLA: ['comprar', 100, 0], ESFERA: ['comprar', 300, 200], LATAO: ['comprar', 3, 2] });
  assert.deepEqual([result.undefined, result.without], [[], []]);
});

test('materiais: OPs em aberto usam o estoque antes do novo pedido', () => {
  const graph = buildBomGraph([line('CON', 'MOLA', '2')]), items = book(item('CON', 0), item('MOLA', 100));
  const open = [{ id: 'CON', quantity: 45 }], now = buildMaterials({ entries: [{ id: 'CON', quantity: 10 }], open, graph, items });
  assert.deepEqual(pick(now, 'need', 'reserved', 'missing'), { MOLA: [20, 90, 10] });
  assert.deepEqual(pick(buildMaterials({ entries: [], open, graph, items }), 'need', 'missing'), { MOLA: [90, 0] });
});

test('materiais: componente pedido junto, compartilhado, comprado pronto e com saldo negativo', () => {
  const graph = buildBomGraph([line('MANG', 'BULBO', '1'), line('MANG', 'CON', '2'), line('CON', 'MOLA', '1'), line('BULBO', 'MOLA', '1'), line('MANG', 'RV', '1'), line('RV', 'MOLA', '9')]);
  const items = book(item('MANG', 0), item('BULBO', 0), item('CON', -500), item('RV', 0, { resale: true }), item('MOLA', null));
  const result = buildMaterials({ entries: [{ id: 'MANG', quantity: 10 }, { id: 'BULBO', quantity: 10 }], open: [], graph, items });
  // 10 bulbos do próprio pedido + 20 conectores; a revenda não abre a lista dela e o saldo negativo conta como zero.
  assert.deepEqual(pick(result, 'kind', 'need', 'missing'), { BULBO: ['produzir', 10, 0], CON: ['produzir', 20, 20], RV: ['comprar', 10, 10], MOLA: ['comprar', 30, 30] });
});

test('BOM: vínculo repetido por família conta uma vez; sem quantidade, divergente ou em revisão vira consumo não informado', () => {
  const graph = buildBomGraph([line('A', 'X', '2'), line('A', 'X', '2.0000', { family: 'F2' }), line('A', 'Y', null), line('A', 'Z', '1'), line('A', 'Z', '3', { family: 'F2' }), line('A', 'W', '4', { link_status: 'review' }), line('A', 'V', '1'), line('A', 'V', '2'), line('A', 'N', '7', { link_status: 'inactive' })]);
  const result = buildMaterials({ entries: [{ id: 'A', quantity: 5 }, { id: 'SEM', quantity: 1 }], open: [], graph, items: book(...['A', 'X', 'Y', 'Z', 'W', 'V', 'N', 'SEM'].map(id => item(id, 0))) });
  assert.deepEqual(pick(result, 'need'), { X: [10], V: [15] });
  assert.deepEqual(result.undefined.map(edge => [edge.childId, edge.hint, edge.conflict]), [['Y', null, false], ['Z', 1, true], ['W', 4, false]]);
  assert.deepEqual(result.without.map(entry => entry.id), ['SEM']);
});

test('BOM: unidade diferente não é comparada e ciclo não trava', () => {
  assert.deepEqual([unitFactor('UN', 'PÇ'), unitFactor('g', 'Kg'), unitFactor('MM', 'MT'), unitFactor('M', 'KG'), unitFactor(null, 'KG')], [1, 0.001, 0.001, null, 1]);
  const graph = buildBomGraph([line('A', 'B', '2', { unit: 'M' }), line('B', 'A', '1')]);
  const [row] = buildMaterials({ entries: [{ id: 'A', quantity: 3 }], open: [], graph, items: book(item('A', 0), item('B', 9, { unit: 'KG' })) }).items;
  assert.deepEqual([row.id, row.need, row.unit, row.comparable, row.missing], ['B', 6, 'M', false, null]);
});

test('materiais: peça já recebida não gasta de novo o material controlado no sistema', () => {
  const graph = buildBomGraph([line('CON', 'MOLA', '2'), line('CON', 'ORING', '2')]);
  const items = book(item('CON', 0), item('MOLA', 100, { controlled: true }), item('ORING', 100));
  const open = [{ id: 'CON', quantity: 20 }, { id: 'CON', quantity: 10, settled: true }];
  assert.deepEqual(pick(buildMaterials({ entries: [], open, graph, items }), 'need'), { MOLA: [40], ORING: [60] });
});

test('materiais de consumo: grupos pelo SKU ou pelo nome', () => {
  const group = (primary_sku, description, item_type = 'Componente') => consumableGroup({ primary_sku, description, item_type });
  assert.deepEqual([group('HR MP 028', 'LÂMPADA - RV'), group('HR BFR 006', 'BARRA DE FERRO - MP'), group('HR CXA 002', 'CAIXA PARDA'), group('HR TUBO A0', 'TUBO ALUMINIO 10'), group('HR CLA 17,46', 'LATÃO SEXTAVADO 11/16')], ['material', 'material', 'caixa', 'tubo', 'latao']);
  assert.deepEqual([group('HR 3B2', 'JUNTA DO TUBO DE ESCAPAMENTO - RV'), group('HR CPM 1', 'CABEÇA DE LATÃO'), group('HR MP 1', 'X', 'Bucha')], [null, null, null]);
});

test('sugestão de compra: soma a mesma esfera dos cinco conectores e completa um mês', () => {
  const conectores = ['C1', 'C2', 'C3', 'C4', 'C5'], graph = buildBomGraph([...conectores.map(id => line(id, 'ESFERA', '3')), line('MANG', 'C1', '2')]);
  const items = book(...[...conectores, 'MANG'].map(id => item(id, 900)), item('ESFERA', 1000));
  const monthly = monthlyUse({ demand: new Map([...conectores.map(id => [id, 100]), ['MANG', 50]]), graph, items });
  // 5 × 100 conectores vendidos + 100 que vão nas mangueiras; o estoque de conector pronto não reduz o ritmo.
  assert.deepEqual([monthly.get('ESFERA'), monthly.get('C1')], [1800, 100]);
  const row = (quantity, extra = {}) => buildMaterials({ entries: [{ id: 'C1', quantity }], open: [], graph, items, monthly, ...extra }).items[0];
  // Sobram 700 depois da OP: compra 1.100 para completar o mês. Falta maior que um mês manda.
  assert.deepEqual([row(100).missing, row(100).suggested, row(1000).missing, row(1000).suggested], [0, 1100, 2000, 2000]);
  assert.deepEqual([row(100, { lots: new Map([['ESFERA', 5000]]) }).suggested, row(100, { lots: new Map([['ESFERA', 5000]]) }).lot], [5000, 5000]);
  items.set('ESFERA', item('ESFERA', 0, { uncounted: true }));
  assert.deepEqual([row(100).monthly, row(100).suggested], [1800, null]);
});

test('consumo do mês: uso em montagem que já está na média conta uma vez', () => {
  // MANG leva 1 CON e 2 de TUBO; CON leva 1 MOLA. CAIXA vai nas hélices.
  const graph = buildBomGraph([line('MANG', 'CON', '1'), line('MANG', 'TUBO', '2'), line('CON', 'MOLA', '1')]), items = book(...['MANG', 'CON', 'TUBO', 'MOLA', 'CAIXA'].map(id => item(id, 0)));
  const run = (list, helice) => { const rows = Object.entries(list).map(([id, [sales, other_use]]) => ({ id, monthly: sales + other_use, other_use })); return Object.fromEntries(supplyUse({ rows, made: rows.filter(row => graph.has(row.id)), graph, items, helice })); };
  // A lista explica todo o uso: não soma de novo. MOLA segue o conector: 20 vendidos + 100 nas mangueiras.
  assert.deepEqual(run({ MANG: [100, 0], CON: [20, 100], TUBO: [30, 200], MOLA: [0, 120] }), { MANG: 100, CON: 120, TUBO: 230, MOLA: 120 });
  // Saiu mais do que a lista explica: a sobra continua contando, também para o material da peça. Saiu menos: vale a lista.
  assert.deepEqual(run({ MANG: [100, 0], CON: [20, 150], TUBO: [30, 50] }), { MANG: 100, CON: 170, TUBO: 230, MOLA: 170 });
  assert.deepEqual(run({ CAIXA: [5, 60] }, new Map([['CAIXA', 50]])), { CAIXA: 65 });
  // Sem separar venda e uso (Planilha ou Tiny), a conta é a de antes.
  assert.deepEqual(run({ MANG: [100, 0], CON: [120, 0] }), { MANG: 100, CON: 220, TUBO: 200, MOLA: 220 });
  const loop = buildBomGraph([line('A', 'B', '1'), line('B', 'A', '1')]), rows = ['A', 'B'].map(id => ({ id, monthly: 10, other_use: 5 }));
  assert.equal(supplyUse({ rows, made: rows, graph: loop, items: book(item('A', 0), item('B', 0)) }).size, 2);
});

test('sugestão de compra: lote mínimo só quando há o que comprar; fabricado aqui segue a falta', () => {
  const base = { monthly: 30, left: 0, missing: 0, unit: 'KG' };
  assert.deepEqual([suggestPurchase(base), suggestPurchase({ ...base, lot: 100 }), suggestPurchase({ ...base, left: 30, lot: 100 }), suggestPurchase({ ...base, missing: 140.02, lot: 100 })], [30, 100, 0, 140.1]);
  assert.deepEqual([suggestPurchase({ ...base, made: true, missing: 4, lot: 100 }), suggestPurchase({ ...base, monthly: 10.2, unit: 'PÇ' }), suggestPurchase({ ...base, left: null, missing: 7 }), suggestPurchase({ ...base, monthly: null })], [4, 11, 7, 0]);
});
