import test from 'node:test';
import assert from 'node:assert/strict';
import XLSX from 'xlsx';
import { buildBrutoRows, mergePlanilhaAverages, parseBrutoSheet, parseCoverageSheet } from '../../server/bruto-analysis.js';
import { validateBrutoSettings } from '../../server/bruto-settings.js';

function brutoWorkbook() {
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([
    [null, 'Cobertura (meses)', 1.2],
    ['Prioridade', 'Código Bruto', 'Status', 'Estoque Bruto Físico (prod-comp)', 'Média Mensal', 'Produzir', 'OP'],
    [null, 'COQUILHA 02', 'OK', 305, 177.2, 0, 0],
    [null, 'injetada', 'OK', 0, 832, 1000, 0],
    [null, null, null, 305, 1009.2, 1000, 0],
    [],
    ['Controle de OPs'],
    ['Prioridade', 'Código OP', 'Data Geração', 'Coquilha', 'Qtd OP', 'Qtd Produzida', 'Status'],
    [1, 'OP-0012', 46345, 'COQUILHA 12', 200, null, 'Aberta'],
    [null, 'OP-0001', 46336, 'COQUILHA 06', 300, 311, 'Enviada p/ Polimento'],
    [2, 'OP-0013', 46345, 'COQUILHA 13', 0, null, 'Aberta']
  ]), 'BRUTO');
  return XLSX.write(book, { type: 'buffer', bookType: 'xlsx' });
}

test('aba BRUTO: lista de códigos e somente OPs de fundição abertas', () => {
  const parsed = parseBrutoSheet(brutoWorkbook());
  assert.deepEqual(parsed.codes, ['COQUILHA 02', 'INJETADA']);
  assert.deepEqual(parsed.open.map(op => [op.number, op.code, op.quantity, op.entry_date]), [['OP-0012', 'COQUILHA 12', 200, '2026-11-19']]);
  assert.equal(parsed.others, 1);
  assert.equal(parsed.skipped.length, 1);
});

test('necessidade reproduz a coluna Produzir: média × meses − estoque − produzindo, em centenas', () => {
  const items = [
    { id: 'A', primary_sku: 'HR A', monthly_average: 395.3, raw_products: [{ id: 'B6' }] },
    { id: 'I', primary_sku: 'HR HY 008', monthly_average: 832, raw_products: [] },
    { id: 'S', primary_sku: 'HR S', monthly_average: 50, raw_products: [] }
  ];
  const context = {
    items,
    orders: [{ order: { id: 'o', kind: 'bruto', number: 'OPB-1', product_id: 'B6', sku: 'COQUILHA 06', description: 'C6', status: 'open', remaining_quantity: 200 }, stage: 1, pieces: 200 }],
    brutoLots: [{ id: 'l', number: 'LB-0001', code: 'COQUILHA 06', description: 'COQUILHA 06', stage: 2, quantity: 311, status: 'open' }],
    brutoProducts: [{ id: 'B6', primary_sku: 'COQUILHA 06', description: 'Coquilha 06', physical_quantity: '0', status: 'active', item_type: 'Hélice bruta', stock_authority: 'erp' }],
    bruteLinks: { INJETADA: ['HR HY 008'], 'NR 10': ['HR S'] },
    codes: ['INJETADA', 'NR 10']
  };
  const at = months => Object.fromEntries(buildBrutoRows({ ...context, targetMonths: months }).map(row => [row.sku, row]));
  const short = at(1.2), target = at(2);
  assert.deepEqual([short.INJETADA.need, target.INJETADA.need], [1000, 1700]);
  assert.deepEqual([short['COQUILHA 06'].need, target['COQUILHA 06'].need], [0, 300]);
  const coquilha = target['COQUILHA 06'];
  assert.deepEqual([coquilha.casting, coquilha.polishing, coquilha.stock, coquilha.in_production, coquilha.coverage, coquilha.issue], [200, 311, 311, 511, 0.7, null]);
  assert.equal(target.INJETADA.registered, false);
  assert.deepEqual([target['NR 10'].supplier, target['NR 10'].need, target['NR 10'].monthly, target['NR 10'].coverage], [true, 100, 50, 0]);
  assert.equal(Object.keys(target).length, 24);
  assert.equal(target['COQUILHA 23'].registered, false);
  assert.deepEqual(buildBrutoRows({ ...context, targetMonths: 2 }).map(row => row.sku).slice(0, 2), ['INJETADA', 'COQUILHA 06']);
});

test('meses de cobertura: maior que zero e até 120', () => {
  assert.deepEqual(validateBrutoSettings({ targetMonths: 1.2 }), { targetMonths: 1.2 });
  for (const value of [0, -1, 121, '2', null, NaN]) assert.throws(() => validateBrutoSettings({ targetMonths: value }));
});

test('aba Cobertura: hélice, código bruto e média; sistema sem média usa a da planilha', () => {
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([[], [], [], [], [],
    ['Prioridade GERAL', 'Produto', 'prio', 'Código (SKU)', 'Código Bruto', 'Média mensal'],
    [1, 'HÉLICE A', 1, 'HR A', 'nr 10', 20.8], [2, 'HÉLICE B', 2, 'HR B', 'INJETADA', 829.2], [3, 'HÉLICE C', 3, 'HR C', 'injetada', 2.8], [4, 'SEM', 4, 'HR D', '#N/A', 1]]), 'Cobertura');
  const planilha = parseCoverageSheet(XLSX.write(book, { type: 'buffer', bookType: 'xlsx' }));
  assert.deepEqual(planilha.codes, ['NR 10', 'INJETADA']);
  const system = [{ id: 'a', primary_sku: 'HR A', monthly_average: 25, raw_products: [] }, { id: 'b', primary_sku: 'HR B', monthly_average: null, raw_products: [] }];
  const { items, links } = mergePlanilhaAverages(system, planilha);
  assert.deepEqual(items.map(item => [item.primary_sku, item.monthly_average, item.average_source]), [['HR A', 25, 'tiny'], ['HR B', 829.2, 'planilha'], ['HR C', 2.8, 'planilha']]);
  const rows = buildBrutoRows({ items, bruteLinks: links, codes: planilha.codes, targetMonths: 2 });
  const injetada = rows.find(row => row.sku === 'INJETADA');
  assert.deepEqual([injetada.monthly, injetada.average_source, injetada.need], [832, 'planilha', 1700]);
  assert.equal(rows.find(row => row.sku === 'NR 10').average_source, 'tiny');
  assert.equal(rows.length, 24);
});

test('bruto de fornecedor: Comprar = média × meses − estoque − em pedido, em centenas', () => {
  const items = [{ id: 'H', primary_sku: 'HR H', monthly_average: 120, raw_products: [] }];
  const base = { items, bruteLinks: { 'NR 10': ['HR H'] }, codes: ['NR 10'], targetMonths: 2,
    brutoProducts: [{ id: 'N', primary_sku: 'NR 10', description: 'NR 10', physical_quantity: '30', status: 'active', item_type: 'Hélice bruta', stock_authority: 'erp' }] };
  const row = context => buildBrutoRows(context).find(item => item.sku === 'NR 10');
  assert.deepEqual([row(base).need, row(base).on_order, row(base).coverage, row(base).issue], [300, 0, 0.2, null]);
  assert.deepEqual([row({ ...base, onOrder: new Map([['p:N', 200]]) }).need, row({ ...base, onOrder: new Map([['p:N', 200]]) }).on_order], [100, 200]);
  assert.equal(row({ ...base, onOrder: new Map([['p:N', 500]]) }).need, 0);
});
