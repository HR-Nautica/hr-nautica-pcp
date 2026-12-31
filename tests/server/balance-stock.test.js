import test from 'node:test';
import assert from 'node:assert/strict';
import { isTinyRaw, outsideBrass } from '../../server/balance-stock.js';
import { brassKgPerMeter } from '../../server/latao-stock.js';
import { rowsFromStock, summarize } from '../../server/balance-closing.js';

test('cadastros do Tiny para bruto são reconhecidos; hélice pronta e bucha não', () => {
  const rows = [['B HR HJ 003', 'HÉLICE BRUTA J/E', true], ['HR-HC-009', 'HÉLICE COQUILHADA DA COQUILHA 09', true], ['HR-HI-001', 'HÉLICE INJETADA', true], ['COQUILHA 22', '', true], ['NR 22', '', true], ['HR HY 032', 'HÉLICE YAMAHA', false], ['HR BH 001', 'BUCHA', false], ['BR 1', 'BRAÇO', false]];
  assert.deepEqual(rows.map(([sku, name]) => isTinyRaw(sku, name)), rows.map(row => row[2]));
});

const costs = { 'COQUILHA 22': { cost: 60, unit: 'PÇ', source: 'aluminio' }, 'HR BH 1': { cost: 4, unit: 'PC', source: 'helices' }, 'HR MP 1': { cost: 9, unit: 'KG', source: 'helices' }, 'HR LR 1': { cost: 50, unit: 'KG', source: 'geral' } };
const book = { 'HR HY 1': [100, 'OK'], 'HR BH 1': [8, 'MP'], 'HR MP 1': [10, 'MP'], 'HR LR 1': [50, 'MP'], 'HR ALU 001': [15, 'MP'], 'HR ALU 309': [12, 'MP'], 'SUP 1': [7, 'OK'], 'HR-HC-022': [28, 'MP'], 'HR CXA 1': [2, 'EM'] };
const stock = { 'HR HY 1': [3, 'HÉLICE'], 'HR BH 1': [50, 'BUCHA'], 'HR MP 1': [5, 'COLA - MP'], 'HR LR 1': [6, 'LATÃO'], 'HR ALU 001': [900, 'ALUMÍNIO'], 'HR ALU 309': [90, 'ALUMÍNIO'], 'SUP 1': [4, 'CONECTOR'], 'HR-HC-022': [500, 'HÉLICE COQUILHADA DA COQUILHA 22'], 'B HR HY 1': [70, 'HÉLICE BRUTA'], 'HR CXA 1': [10, 'CAIXA'] };
const own = { alloy: 100, lines: [
  { kind: 'bruto', sku: 'COQUILHA 22', description: 'Bruto em estoque', quantity: 2, helices: ['HR HY 1'] }, { kind: 'processo', sku: 'COQUILHA 22', description: 'Hélice em processo', quantity: 5, helices: [] },
  { kind: 'bruto', sku: 'COQUILHA 23', description: 'Bruto em estoque', quantity: 1, helices: ['HR HY 1'] }, { kind: 'bruto', sku: 'NR 22', description: 'Bruto em estoque', quantity: 2, helices: ['HR HY 2', 'HR HY 3', 'HR HY 4'] },
  { kind: 'pronta', sku: 'HR HY 1', description: 'Pronta, ainda fora do Tiny', quantity: 1 },
  { kind: 'bucha', sku: 'HR BH 1', description: 'Vulcanização', quantity: 1034 }
], replaced: { 'HR MP 1': { kind: 'material', quantity: 3000, unit: 'G', description: 'COLA - MP' }, 'HR LR 1': { kind: 'material', quantity: 12, unit: 'M', description: 'LATÃO' }, 'SUP 1': { kind: 'material', quantity: 999, unit: 'PÇ', description: 'CONECTOR' }, 'HR MP 2': { kind: 'material', quantity: 0, unit: 'PÇ', description: 'X - MP' } } };

test('balanço: acabado do Tiny; bruto, processo, bucha, liga e material contado do PCP', () => {
  const rows = rowsFromStock(stock, book, costs, own, { 'HR HY 1': 99, 'HR HY 2': 30, 'HR HY 3': 50 }), brief = rows.map(row => [row[0], row[2], row[3], row[4], row[5], row[7] ?? 'tiny']);
  assert.deepEqual(brief, [
    ['HR HY 1', 3, 100, 300, 'OK', 'tiny'],
    // Bucha finalizada: a do Tiny, pelo valor da planilha do balanço.
    ['HR BH 1', 50, 8, 400, 'MP', 'tiny'],
    // Custo em kg e saldo em metros: continua o do Tiny.
    ['HR LR 1', 6, 50, 300, 'MP', 'tiny'],
    ['SUP 1', 4, 7, 28, 'OK', 'tiny'], ['HR CXA 1', 10, 2, 20, 'EM', 'tiny'],
    ['COQUILHA 22', 2, 60, 120, 'MP', 'bruto'], ['COQUILHA 22', 5, 60, 300, 'MP', 'processo'],
    // Sem peso não usa o custo da hélice; NR usa a média das hélices com custo.
    ['COQUILHA 23', 1, 0, 0, 'MP', 'bruto'], ['NR 22', 2, 40, 80, 'MP', 'bruto'],
    ['HR HY 1', 1, 100, 100, 'OK', 'pronta'], ['HR BH 1', 1034, 4, 4136, 'MP', 'bucha'], ['HR MP 1', 3000, 0.01, 30, 'MP', 'material'], ['HR ALU 001', 100, 15, 1500, 'MP', 'liga']
  ]);
  const { total, categories, items } = summarize(rows);
  assert.deepEqual([total, items, categories.map(item => [item.name, item.items])], [7314, 10, [['EM', 1], ['IMOBILIZADO', 0], ['MP', 7], ['OK', 2]]]);
});

test('balanço: latão vem dos metros do PCP; sem saldo no PCP não entra e é listado', () => {
  assert.deepEqual(['7/8"', '1"', '1.1/8"', '2.1/4"', '3/4', 'x', null].map(diameter => Math.round(brassKgPerMeter(diameter) * 1000) / 1000), [3.298, 4.307, 5.451, 21.804, 2.423, 0, 0]);
  const tiny = { 'HR LR 1': [449, 'LATÃO REDONDO 1"'], 'HR LR 2': [30, 'LATÃO REDONDO 7/8"'], 'HR LR 3': [20, 'LATÃO REDONDO 2"'], 'HR LR 4': [9, 'LATÃO REDONDO 3/4"'], 'HR LS 1': [6, 'LATÃO SEXTAVADO 1/2"'], 'HR LS 2': [5, 'LATÃO SEXTAVADO 5/8"'], 'HR MP 9': [7, 'CABEÇA DO PESCADOR LATÃO - MP'] };
  const brass = [{ diameter: '1"', sku: 'HR LR 1', meters: 10 }, { diameter: '7/8"', sku: 'HR LR 2', meters: null }, { diameter: '2"', sku: null, meters: 2 }, { diameter: '3/4"', sku: 'HR LR 4', meters: 0 }];
  const values = { 'HR LR 1': [50, 'MP', 'KG'], 'HR LR 2': [48, 'MP', 'KG'], 'HR LR 3': [60, 'MP', 'KG'], 'HR MP 9': [1, 'MP', 'PÇ'], 'HR LS 1': [58, 'MP', 'KG'], 'HR LS 2': [40, 'MP', 'KG'] };
  const system = { lines: [], alloy: null, brass, replaced: { 'HR LS 2': { kind: 'material', quantity: 3, unit: 'KG', description: 'LATÃO SEXTAVADO 5/8"' } } }, rows = rowsFromStock(tiny, values, {}, system);
  assert.deepEqual(rows.map(row => [row[0], row[1], row[2], row[4], row[7] ?? 'tiny']), [['HR MP 9', 'CABEÇA DO PESCADOR LATÃO - MP', 7, 7, 'tiny'], ['HR LS 2', 'LATÃO SEXTAVADO 5/8"', 3, 120, 'material'], ['HR LR 1', 'Latão redondo 1" · 10 m · custo do Tiny, ainda sem nota', 43.0701, 2153.51, 'latao'], ['HR LR 3', 'Latão redondo 2" · 2 m · custo do Tiny, ainda sem nota', 34.4561, 2067.37, 'latao']]);
  assert.deepEqual(outsideBrass(system, tiny, rows, values).map(item => [item.sku, item.quantity, item.value]), [['HR LR 2', 30, 1440], ['HR LS 1', 6, 348]]);
});

test('balanço: liga não informada no PCP continua com a do Tiny', () => {
  const rows = rowsFromStock(stock, book, costs, { lines: [], replaced: {}, alloy: null });
  assert.deepEqual(rows.filter(row => /ALU/.test(row[0])).map(row => [row[0], row[4], row[7]]), [['HR ALU 001', 13500, undefined], ['HR ALU 309', 1080, undefined]]);
  assert.ok(!rows.some(row => /^(B |HR-HC)/.test(row[0])));
});
