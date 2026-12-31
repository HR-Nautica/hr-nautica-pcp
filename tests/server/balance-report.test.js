import test from 'node:test';
import assert from 'node:assert/strict';
import { parseStockReport, reportMonth } from '../../server/balance-report.js';
import { stockReport, costSheet } from '../helpers/cost-sheet.js';

test('Visão Financeira do Estoque: valor exato, código repetido somado, negativo fora do total e item sem código à parte', () => {
  const report = parseStockReport(stockReport([['A  1', 'A', 0, 'PC', 70, 0], ['A 1', 'A NOVO', 41, 'PC', 53.15, 2179.22], ['A 1', 'A', 2, 'PC', 50, 100], ['N', 'NEGATIVO', -5, 'Kg', 7, 0], [null, 'INSUMO', 3, 'PÇ', 10, 30], ['Z', 'SEM CUSTO', 4, null, 0, 0], [null, null, null, null, null, null]]));
  assert.deepEqual(report, { stock: { 'A 1': [43, 'A NOVO'], N: [-5, 'NEGATIVO'], Z: [4, 'SEM CUSTO'] }, units: { 'A 1': [2279.22 / 43, 'PC'], N: [7, 'KG'], Z: [0, null] }, total: 2309.22, items: 2, negative: 1, uncoded: [{ sku: '(sem código)', description: 'INSUMO', quantity: 3, value: 30 }] });
  assert.throws(() => parseStockReport(stockReport([['A', 'A', 'dois', 'PC', 1, 2]])), /linha 2/);
  assert.throws(() => parseStockReport(costSheet({ general: [['A', 'A', 1, 1]] })), /envie em Custos/);
  assert.throws(() => parseStockReport(Buffer.from('texto')), /não é o relatório|Não foi possível/);
});

test('posição do último dia do mês vale para o mês que começa', () => {
  const at = new Date('2026-12-31T15:00:00Z'), name = date => 'relatorio-visao-financeira-estoque_' + date + '-12-10-52.xls';
  assert.deepEqual(reportMonth(name('31-12-2026'), at), { month: '2027-01', limit: '2027-01' });
  assert.deepEqual(reportMonth(name('01-12-2026'), at), { month: '2026-12', limit: '2027-01' });
  assert.deepEqual(reportMonth(name('01-01-2027'), new Date('2027-01-01T12:00:00Z')), { month: '2027-01', limit: '2027-01' });
  assert.deepEqual([reportMonth('sem data.xls', new Date('2027-01-10T12:00:00Z')).month, reportMonth(name('31-02-2027'), new Date('2027-03-10T12:00:00Z')).month, reportMonth(name('31-12-2027'), new Date('2027-03-10T12:00:00Z')).month], ['2027-01', '2027-03', '2027-03']);
});
