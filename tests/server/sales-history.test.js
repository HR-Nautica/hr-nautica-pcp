import test from 'node:test';
import assert from 'node:assert/strict';
import XLSX from 'xlsx';
import { addMonths, averageWindow, correctedAverage, correctedMonths, monthOfHeader, parseMonthlySales, reviewMonths, supplyPace } from '../../server/sales-history.js';
import { idleHelice } from '../../server/idle-helices.js';
import { isPrivateStateKey } from '../../server/state-write-policy.js';

const file = rows => { const book = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet(rows), 'Planilha1'); return XLSX.write(book, { type: 'buffer', bookType: 'xlsx' }); };
const months = Array.from({ length: 24 }, (_, at) => addMonths('2025-01', at)), now = new Date('2026-12-31T15:00:00Z');
const head = ['SKU', 'Produto', 'jan/25', 'fev/25', 'mar/25', 'abr/25', 'mai/25', 'jun/25'];

test('lê os meses do cabeçalho e soma o SKU repetido', () => {
  assert.deepEqual(['jan/25', 'Fev-2025', '03/2025', 45748, 'Total', 'xyz/25', 10].map(monthOfHeader), ['2025-01', '2025-02', '2025-03', '2025-04', null, null, null]);
  const parsed = parseMonthlySales(file([[...head, 'Total'], ['hr a', 'A', 1, 2, 3, 4, 5, 6, 21], ['HR A ', 'A', 1, null, 0, 0, 0, 0, 1], [null, 'Boné', 1, 0, 0, 0, 0, 0, 1]]));
  assert.deepEqual([parsed.items, parsed.uncoded, parsed.months.length], [{ 'HR A': [2, 2, 3, 4, 5, 6] }, 1, 6]);
});

test('recusa planilha com mês faltando, repetido, poucos meses ou quantidade inválida', () => {
  assert.throws(() => parseMonthlySales(file([[...head.slice(0, 7), 'jul/25'], ['A', 'A', 1, 1, 1, 1, 1, 1]])), /Falta o mês 2025-06/);
  assert.throws(() => parseMonthlySales(file([[...head.slice(0, 7), '05/2025'], ['A', 'A', 1, 1, 1, 1, 1, 1]])), /duas vezes/);
  assert.throws(() => parseMonthlySales(file([head.slice(0, 5), ['A', 'A', 1, 1, 1]])), /Envie de 6/);
  for (const value of [-1, 'dez']) assert.throws(() => parseMonthlySales(file([head, ['A', 'A', 1, 1, 1, 1, 1, value]])), /linha 2/);
  assert.throws(() => parseMonthlySales(file([['Código', 'Quantidade'], ['A', 1]])), /coluna SKU/);
});

test('sugere deixar de fora mês aberto, acerto de estoque e mês incompleto', () => {
  const items = Object.fromEntries(Array.from({ length: 40 }, (_, at) => ['S' + at, months.map((_, month) => at < 12 ? (month === 22 && at < 4 ? 0 : 50) : month === 4 ? 9 : 0)]));
  const review = reviewMonths({ months, items }, { now });
  assert.deepEqual(review.filter(entry => entry.use !== 'usar').map(entry => [entry.month, entry.use]), [['2025-05', 'fora'], ['2026-08', 'antecipada'], ['2026-11', 'fora'], ['2026-12', 'fora']]);
});

test('compra antecipada é dividida com os 2 meses seguintes até o ritmo normal', () => {
  const uses = months.map((_, at) => at === 19 ? 'antecipada' : at >= 22 ? 'fora' : 'usar'), row = (aug, sep, oct, base = 100) => [...Array(19).fill(base), aug, sep, oct, 0, 0];
  // Setembro e outubro caíram porque o cliente já tinha comprado: a média volta ao normal, não abaixo dele.
  assert.deepEqual(correctedMonths(row(260, 20, 20), uses).slice(18, 23), [100, 100, 100, 100, 0]);
  assert.deepEqual(correctedMonths(row(900, 100, 100), uses).slice(19, 22), [100, 100, 100]);
  // Cresceu de verdade depois: vale o ritmo novo. Sem pico: nada muda.
  assert.deepEqual(correctedMonths(row(600, 200, 200), uses).slice(19, 22), [200, 200, 200]);
  assert.deepEqual(correctedMonths(row(140, 100, 90), uses).slice(19, 22), [140, 100, 90]);
  // Só vendeu na antecipação: divide, não apaga.
  assert.deepEqual(correctedMonths(row(30, 0, 0, 0), uses).slice(19, 22), [10, 10, 10]);
  const history = { months, uses };
  assert.deepEqual(averageWindow(history), [12, 13, 14, 15, 16, 17, 18, 19, 20, 21]);
  assert.equal(correctedAverage(row(900, 100, 100), history), 100);
});

test('hélice parada: produz a que volta a vender, segura a que tem estoque e deixa sob pedido a que quase não vende', () => {
  const uses = months.map((_, at) => at >= 22 ? 'fora' : 'usar'), sales = entries => months.map(month => entries[month] ?? 0);
  const check = (entries, virtual) => { const result = idleHelice({ values: sales(entries), months, uses, virtual, now }); return [result.idle, result.decision, result.quantity]; };
  const season = { '2025-02': 20, '2025-03': 30, '2026-01': 5, '2026-02': 21, '2026-03': 9 };
  assert.deepEqual(check(season, 10), [7, 'produzir', 30]);
  assert.deepEqual(check(season, 35), [7, 'nao', 0]);
  assert.deepEqual(check(season, -4), [7, 'produzir', 40]);
  assert.deepEqual(check({ '2025-04': 6 }, 0), [18, 'pedido', 0]);
  assert.deepEqual(check({ '2025-04': 6 }, 3), [18, 'nao', 0]);
  // Quase não vende, mas já foi vendida e falta: produz só o que falta.
  assert.deepEqual(check({ '2025-04': 6 }, -3), [18, 'produzir', 10]);
  assert.deepEqual(check({}, null), [22, 'conferir', 0]);
  const late = idleHelice({ values: sales({ '2026-09': 3, '2026-11': 25 }), months, uses, virtual: 0, now });
  assert.deepEqual([late.idle, late.last, late.later], [1, '2026-09', [{ month: '2026-11', quantity: 25 }]]);
});

test('célula com erro ou com a data do cabeçalho somada não é venda nem zero', () => {
  const book = XLSX.utils.book_new(), sheet = XLSX.utils.aoa_to_sheet([head, ['A', 'A', 10, 20, 30, 45748 + 12, 40, 0], ['B', 'B', 6, 6, 6, 6, 6, 0], ['C', 'C', 45000, 1, 1, 1, 1, 1]]);
  sheet.H3 = { t: 'e', v: 23, w: '#REF!' };
  XLSX.utils.book_append_sheet(book, sheet, 'Planilha1');
  const parsed = parseMonthlySales(XLSX.write(book, { type: 'buffer', bookType: 'xlsx' })), history = { ...parsed, uses: Array(6).fill('usar') };
  assert.deepEqual([parsed.items.A, parsed.items.B], [[10, 20, 30, null, 40, 0], [6, 6, 6, 6, 6, null]]);
  // 45.000 em janeiro/2025 é a venda informada: só o número da data daquele mês (45.658) em diante é descartado.
  assert.equal(parsed.items.C[0], 45000);
  assert.deepEqual([correctedAverage(parsed.items.A, history), correctedAverage(parsed.items.B, history)], [20, 6]);
  assert.deepEqual(correctedMonths([5, null, 5], ['usar', 'antecipada', 'usar']), [5, null, 5]);
});

test('suprimentos: média das vendas, mais a saída que não é venda e que só a média anterior mostra', () => {
  const uses = months.map((_, at) => at >= 22 ? 'fora' : 'usar'), flat = value => months.map((_, at) => at >= 22 ? 0 : value);
  const history = { months, uses, items: { 'VENDE': flat(30), 'HR  MG 1': flat(100), 'HR MG 1': flat(20), 'PARECIDO': flat(100), 'CRESCEU': months.map((_, at) => at < 12 ? 0 : at < 22 ? 50 : 0) } };
  const before = { 'VENDE': 12, 'HR MG 1': 300, 'PARECIDO': 105, 'FORA DO ARQUIVO': 7 }, pace = supplyPace(history, key => key in before ? { monthly: before[key], at: '2026-12-23T12:00:00Z' } : null);
  assert.deepEqual(['VENDE', 'HR MG 1', 'PARECIDO', 'CRESCEU', 'FORA DO ARQUIVO', 'NADA'].map(key => { const item = pace(key); return [item.monthly, item.sales, item.other]; }),
    [[30, 30, 0], [300, 120, 180], [100, 100, 0], [50, 50, 0], [7, 0, 0], [0, 0, 0]]);
});

test('vendas por item não saem na leitura geral de estado', () => assert.equal(isPrivateStateKey('hrn_vendas_mensais_v1'), true));
