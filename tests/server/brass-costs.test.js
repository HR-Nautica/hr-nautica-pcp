import test from 'node:test';
import assert from 'node:assert/strict';
import { averageCost, inchesIn, parseNfe, suggestItems } from '../../server/brass-costs.js';
import { mergeCosts } from '../../server/cost-sheet.js';
import { rowsFromStock } from '../../server/balance-closing.js';
import { isPrivateStateKey } from '../../server/state-write-policy.js';
import { nfeXml } from '../helpers/nfe.js';

test('nota: custo com frete, desconto, IPI e ICMS-ST, lotes somados, demais impostos guardados e unidade em kg', () => {
  const tax = '<ICMS><ICMS00><vICMS>18.00</vICMS></ICMS00></ICMS><IPI><IPITrib><vIPI>5.00</vIPI></IPITrib></IPI><PIS><PISAliq><vPIS>1.65</vPIS></PISAliq></PIS><COFINS><COFINSAliq><vCOFINS>7.60</vCOFINS></COFINSAliq></COFINS>';
  const nota = parseNfe(nfeXml({ items: [{ name: 'LATAO RED 7/8&quot;', quantity: '10.0000', value: '500.00', extra: '<vFrete>20.00</vFrete><vDesc>10.00</vDesc><vOutro>1.00</vOutro><vSeg>2.00</vSeg>', tax }, { name: 'LATAO RED 7/8&quot;', quantity: '5', value: '250.00', tax },
    { code: '2', name: 'LATAO RED 1.1/8', unit: 'BR', quantity: '4', value: '1000', extra: '<uTrib>KG</uTrib><qTrib>65.4</qTrib>', tax: '<ICMS><ICMS10><vICMS>180.00</vICMS><vICMSST>30.00</vICMSST><vFCPST>2.00</vFCPST></ICMS10></ICMS>' }, { code: '3', name: 'LATAO RED 1/2', unit: 'M', quantity: '6', value: '300' }] }));
  assert.deepEqual([nota.key, nota.number, nota.supplier], ['3'.repeat(44), '900', 'METAIS A & B']);
  assert.deepEqual(nota.items.map(item => [item.index, item.description, item.quantity, item.kg, item.value, item.cost_kg]), [[0, 'LATAO RED 7/8"', 15, 15, 773, 51.5333], [1, 'LATAO RED 1.1/8', 4, 65.4, 1032, 15.7798], [2, 'LATAO RED 1/2', 6, null, 300, null]]);
  assert.deepEqual(nota.items[0].tax, { icms: 36, ipi: 10, pis: 3.3, cofins: 15.2, st: 0, fcp_st: 0 });
  assert.throws(() => parseNfe(Buffer.from('%PDF-1.7')), /DANFE/);
  assert.throws(() => parseNfe(nfeXml({ mod: '65', items: [] })), /não é o XML/);
  assert.throws(() => parseNfe(Buffer.from('<procEventoNFe/>')), /não é o XML/);
  assert.throws(() => parseNfe(nfeXml({ items: [{ name: 'X', quantity: '1,5', value: '10' }] })), /qCom/);
});

test('nota: diâmetro lido da descrição e item sugerido só sem dúvida', () => {
  assert.deepEqual(['LATAO RED 360 7/8', 'BARRA 1.1/8"', 'VERG 1 1/2 X 3000', 'LATAO 1"', 'LATAO 2" 1/4', 'LATAO CLA 360', 'NCM 7407/21'].map(inchesIn), [[0.875], [1.125], [1.5], [1], [2.25], [], []]);
  const items = ['LATAO 7/8', 'LATAO 22,22 MM', 'LATAO 1.1/8', 'LATAO SEM MEDIDA'].map((description, index) => ({ index, description }));
  assert.deepEqual(suggestItems(['7/8"', '1.1/8"', '1"'], items), { '7/8"': null, '1.1/8"': 2, '1"': null });
  assert.deepEqual([suggestItems(['1"'], [{ index: 0, description: 'BARRA DE LATAO' }]), suggestItems(['1"'], [{ index: 0, description: 'LATAO 7/8' }])], [{ '1"': 0 }, { '1"': null }]);
});

test('custo médio: pondera pelo estoque, e estoque zerado, negativo ou sem custo usa o da nota', () => {
  assert.equal(averageCost({ meters: 10, cost: 60, before: 30, known: 50 }), 52.5);
  for (const [before, known] of [[0, 50], [-4, 50], [null, 50], [30, null], [30, 0]]) assert.equal(averageCost({ meters: 10, cost: 60, before, known }), 60);
});

test('custo da nota vale no balanço antes do Tiny; diâmetro sem nota continua com o do Tiny', () => {
  const costs = mergeCosts({ items: { 'HR LR 1': { cost: 40, unit: 'KG', tab: 'geral' } } }, {}, {}, { '1"': { sku: 'HR LR 1', cost: 70 }, '2"': { sku: 'LATÃO 2"', cost: 80 } });
  assert.deepEqual(costs['HR LR 1'], { cost: 70, unit: 'KG', source: 'nota' });
  const stock = { 'HR LR 1': [9, 'LATÃO REDONDO 1"'], 'HR LR 2': [9, 'LATÃO REDONDO 7/8"'], 'HR LR 3': [9, 'LATÃO REDONDO 2"'] }, book = { 'HR LR 1': [40, 'MP', 'KG'], 'HR LR 2': [48, 'MP', 'KG'], 'HR LR 3': [60, 'MP', 'KG'] };
  const rows = rowsFromStock(stock, book, costs, { lines: [], replaced: {}, alloy: null, brass: [{ diameter: '1"', sku: 'HR LR 1', meters: 2 }, { diameter: '7/8"', sku: 'HR LR 2', meters: 2 }, { diameter: '2"', sku: null, meters: 2 }] });
  assert.deepEqual(rows.map(row => [row[0], row[3], row[1].split(' · ')[2]]), [['HR LR 1', 70, 'custo médio das notas'], ['HR LR 2', 48, 'custo do Tiny, ainda sem nota'], ['HR LR 3', 80, 'custo médio das notas']]);
  assert.ok(isPrivateStateKey('hrn_custos_latao_v1'));
});
