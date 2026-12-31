import test from 'node:test';
import assert from 'node:assert/strict';
import { categoryOf, exactBook, monthOf, rowsFromStock, summarize } from '../../server/balance-closing.js';
import { parseCostSheet } from '../../server/cost-sheet.js';
import { isPrivateStateKey } from '../../server/state-write-policy.js';
import { costSheet } from '../helpers/cost-sheet.js';

test('categoria de item novo segue a regra da planilha', () => {
  const rows = [['HR000012', 'POLI CORTE', 'IMOBILIZADO'], ['GG CXA 001', 'CAIXA NR 01', 'EM'], ['HR CAT 001', 'CATALOGO', 'EM'], ['HR MP 173', 'ABRAÇADEIRA', 'MP'], ['X 1', 'ANEL - MP', 'MP'], ['HR BH 001', 'BUCHA', 'MP'], ['COQUILHA 22', 'COQUILHA 22', 'MP'],
    ['B HR HJ 003', 'HÉLICE BRUTA J/E', 'MP'], ['HR ALU 001', 'ALUMÍNIO - LIGA', 'MP'], ['HR HY 032', 'HÉLICE YAMAHA', 'OK'], ['HRY 1', 'TUBO DO TANQUE', 'OK']];
  assert.deepEqual(rows.map(([sku, name]) => categoryOf(sku, name)), rows.map(row => row[2]));
});

test('fechamento pelo Tiny: valor e categoria da planilha, custo do Tiny no que falta, sem estoque negativo', () => {
  const rows = rowsFromStock({ A: [2, 'A'], B: [3, 'B - MP'], C: [-1, 'C'], D: [0, 'D'], E: [4, 'E'] }, { A: [10, 'EM'], E: [null, 'OK'] }, { B: { cost: 5 }, E: { cost: 1.5 } });
  assert.deepEqual(rows, [['A', 'A', 2, 10, 20, 'EM', null], ['B', 'B - MP', 3, 5, 15, 'MP', 'nova'], ['E', 'E', 4, 1.5, 6, 'OK', null]]);
  const { categories, total, items } = summarize(rows);
  assert.deepEqual([total, items, categories.map(({ name, value, items: count }) => [name, value, count])], [41, 3, [['EM', 20, 1], ['IMOBILIZADO', 0, 0], ['MP', 15, 1], ['OK', 6, 1]]]);
  assert.equal(summarize([]).categories[0].share, 0);
});

test('com as mesmas quantidades da planilha, o fechamento dá o mesmo total', () => {
  const rows = [['A', 'A', 300, 7.59, 2275.5, 'OK', null], ['B', 'B - MP', 3, 1.33, 4, 'MP', null], ['C', 'C', 5, 0, 0, 'OK', null]], book = { A: [7.59, 'OK'], B: [1.33, 'MP'], C: [null, 'OK'], D: [2, 'EM'] };
  const stock = Object.fromEntries(rows.map(([sku, name, quantity]) => [sku, [quantity, name]]));
  assert.deepEqual(summarize(rowsFromStock(stock, exactBook(book, rows))), summarize(rows));
  assert.deepEqual([exactBook(book, rows).D, book.A], [[2, 'EM'], [7.59, 'OK']]);
});

test('fechamento pela planilha: usa o valor total e a categoria dela', () => {
  const { rows, book } = parseCostSheet(costSheet({ general: [['A', 'A', 2, 10], ['Z', 'SEM CUSTO', 5, 0]], stock: [['A', 'A', 2, 10], ['NEG', 'NEGATIVO', -5, 7]] }));
  assert.deepEqual(rows, [['A', 'A', 2, 10, 20, 'OK', null], ['Z', 'SEM CUSTO', 5, 0, 0, 'OK', null]]);
  assert.deepEqual(book, { A: [10, 'OK'], NEG: [7, null], Z: [null, 'OK'] });
});

test('mês segue o horário de São Paulo e as chaves do balanço são privadas', () => {
  assert.deepEqual([monthOf('2027-01-01T02:00:00Z'), monthOf('2027-01-01T04:00:00Z')], ['2026-12', '2027-01']);
  assert.ok(['hrn_custos_fechamento_2026_12', 'hrn_custos_posicao_v1', 'hrn_custos_categorias_v1'].every(isPrivateStateKey));
});
