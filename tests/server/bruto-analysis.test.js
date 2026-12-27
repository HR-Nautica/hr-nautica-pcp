import test from 'node:test';
import { linkBrutos } from '../../server/sku-links.js';
import assert from 'node:assert/strict';
import XLSX from 'xlsx';
import { buildBrutoPriorities, buildBrutoRows, mergePlanilhaAverages, parseBrutoSheet, parseCoverageSheet } from '../../server/bruto-analysis.js';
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
  assert.deepEqual([target['NR 10'].supplier, target['NR 10'].need, target['NR 10'].monthly, target['NR 10'].coverage], [true, 0, 50, 0]);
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
  const { items } = mergePlanilhaAverages(system, planilha), { links } = linkBrutos({ items, sheet: planilha.helices, activeBrutos: new Set() });
  assert.deepEqual(items.map(item => [item.primary_sku, item.monthly_average, item.average_source]), [['HR A', 25, 'tiny'], ['HR B', 829.2, 'planilha'], ['HR C', 2.8, 'planilha']]);
  const rows = buildBrutoRows({ items, bruteLinks: links, codes: planilha.codes, targetMonths: 2 });
  const injetada = rows.find(row => row.sku === 'INJETADA');
  assert.deepEqual([injetada.monthly, injetada.average_source, injetada.need], [832, 'planilha', 1700]);
  assert.equal(rows.find(row => row.sku === 'NR 10').average_source, 'tiny');
  assert.equal(rows.length, 24);
});

test('NR: compra só para hélices abaixo de 2 meses; quantidade = média delas × meses − estoque − em pedido', () => {
  const items = [
    { id: 'H', primary_sku: 'HR H', monthly_average: 120, coverage_months: 0.5, raw_products: [] },
    { id: 'K', primary_sku: 'HR K', monthly_average: 80, coverage_months: 2.4, raw_products: [] }
  ];
  const base = { items, bruteLinks: { 'NR 10': ['HR H', 'HR K'], 'NR 44': ['HR K'] }, codes: ['NR 10', 'NR 44'], targetMonths: 2,
    brutoProducts: [{ id: 'N', primary_sku: 'NR 10', description: 'NR 10', physical_quantity: '30', status: 'active', item_type: 'Hélice bruta', stock_authority: 'erp' }] };
  const row = (context, sku = 'NR 10') => buildBrutoRows(context).find(item => item.sku === sku);
  assert.deepEqual([row(base).need, row(base).on_order, row(base).coverage, row(base).virtual_coverage, row(base).purchase_triggers.map(item => item.sku)], [210, 0, 0.1, 0.1, ['HR H']]);
  const ordered = { ...base, onOrder: new Map([['p:N', 200]]) };
  assert.deepEqual([row(ordered).need, row(ordered).on_order, row(ordered).virtual_coverage], [10, 200, 1.1]);
  assert.equal(row({ ...base, onOrder: new Map([['p:N', 500]]) }).need, 0);
  assert.deepEqual([row(base, 'NR 44').need, row(base, 'NR 44').purchase_triggers.length], [0, 0]);
  // 1 mês no fornecedor + 1 mês interno: com 1,9 mês já compra; com 2 meses exatos, não.
  const at = coverage => row({ ...base, items: [items[0], { ...items[1], coverage_months: coverage }] }, 'NR 44').need;
  assert.deepEqual([at(1), at(1.9), at(2), at(null)], [160, 160, 0, 0]);
});

test('produção própria: Produzir = média × meses + Colocar OP das hélices − estoque − em fundição; cobertura virtual', () => {
  const items = [{ id: 'A', primary_sku: 'HR A', monthly_average: 100, suggested_op: 90, raw_products: [{ id: 'C' }] }, { id: 'B', primary_sku: 'HR B', monthly_average: 50, suggested_op: null, raw_products: [{ id: 'C' }] }];
  const rows = buildBrutoRows({ items, targetMonths: 2,
    brutoProducts: [{ id: 'C', primary_sku: 'COQUILHA 02', description: 'C2', physical_quantity: '40', status: 'active', item_type: 'Hélice bruta', stock_authority: 'erp' }],
    orders: [{ order: { id: 'o', kind: 'bruto', number: 'OPB-1', product_id: 'C', sku: 'COQUILHA 02', status: 'open', remaining_quantity: 60 }, stage: 1, pieces: 60 }] });
  const row = rows.find(item => item.sku === 'COQUILHA 02');
  assert.deepEqual([row.helice_op, row.stock, row.casting, row.coverage, row.virtual_coverage, row.need], [90, 40, 60, 0.2, 0.6, 300]);
});

test('aba Cobertura: célula vazia de cobertura ou Colocar OP fica sem valor, não zero', () => {
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([[], [], [], [], [],
    ['Prioridade GERAL', 'Produto', 'prio', 'Código (SKU)', 'Código Bruto', 'Média mensal', 'Cobertura Est. Virtual', 'Colocar OP'],
    [1, 'A', 1, 'HR A', 'nr 10', 20.8], [2, 'B', 2, 'HR B', 'nr 10', 5, 0, 30]]), 'Cobertura');
  const { helices } = parseCoverageSheet(XLSX.write(book, { type: 'buffer', bookType: 'xlsx' }));
  assert.deepEqual(helices.map(item => [item.sku, item.monthly, item.coverage, item.colocar_op]), [['HR A', 20.8, null, null], ['HR B', 5, 0, 30]]);
});

test('prioridade das OPs de bruto: demanda das hélices passa na frente mesmo com estoque', () => {
  const product = (id, sku, physical = '0') => ({ id, primary_sku: sku, description: sku, physical_quantity: physical, status: 'active', item_type: 'Hélice bruta', stock_authority: 'erp' });
  const item = (id, raw, monthly, suggested) => ({ id, primary_sku: id, monthly_average: monthly, suggested_op: suggested, raw_products: [{ id: raw }] });
  const op = (id, raw, stage, pieces) => ({ order: { id, kind: 'bruto', number: id, product_id: raw, sku: raw, status: 'open', remaining_quantity: pieces }, stage, pieces });
  const { rows, without_order: missing } = buildBrutoPriorities({ targetMonths: 2,
    brutoProducts: [product('A', 'COQUILHA 02', '300'), product('B', 'COQUILHA 03', '50'), product('C', 'COQUILHA 04', '900'), product('D', 'COQUILHA 05'), product('E', 'COQUILHA 06'), product('F', 'COQUILHA 07', '150'), product('G', 'COQUILHA 08')],
    items: [item('H1', 'A', 100, 350), item('H2', 'B', 100, 0), item('H3', 'C', 100, 100), item('H4', 'D', 0.2, 0), item('H5', 'E', 80, 0), item('H6', 'F', 100, null)],
    orders: [op('1', 'A', 1, 20), op('2', 'A', 2, 10), op('3', 'B', 1, 200), op('4', 'C', 1, 200), op('5', 'D', 1, 200), op('6', 'F', 1, 10), op('7', 'G', 1, 5)] });
  // O número é o da Análise: COQUILHA 06 é a 2 lá e não aparece aqui porque está sem OP.
  // A tem 310 em estoque (3 meses), mas as hélices vão usar 350: falta 40 e passa à frente de B, com 0,5 mês.
  assert.deepEqual(rows.map(row => [row.priority, row.sku, row.level, row.months_after]), [[1, 'COQUILHA 02', 'alta', -0.4], [3, 'COQUILHA 03', 'alta', 0.5], [4, 'COQUILHA 07', 'media', 1.5], [5, 'COQUILHA 05', 'baixa', 0], [6, 'COQUILHA 04', 'baixa', 8], [7, 'COQUILHA 08', 'sem_dados', null]]);
  assert.deepEqual([rows[0].in_production, rows[0].stock, rows[0].helice_demand, rows[0].missing, rows[0].missing_after_casting, rows[0].helices], [30, 310, 350, 40, 20, [{ sku: 'H1', quantity: 350 }]]);
  assert.deepEqual(missing.map(row => row.sku), ['COQUILHA 06']);
});

test('a Análise de Brutos e as OPs dão a mesma prioridade ao mesmo bruto; NR vem depois', () => {
  const product = (id, sku, physical) => ({ id, primary_sku: sku, description: sku, physical_quantity: physical, status: 'active', item_type: 'Hélice bruta', stock_authority: 'erp' });
  const op = (id, sku) => ({ order: { id: 'o' + id, kind: 'bruto', number: id, product_id: id, sku, status: 'open', remaining_quantity: 10 }, stage: 1, pieces: 10 });
  // A 06 tem menos cobertura (1 mês), mas as hélices não vão usar nada; a 15 tem 2 meses e as hélices vão usar tudo.
  const context = { targetMonths: 2, bruteLinks: { 'NR 10': ['H3'] }, codes: ['NR 10'], orders: [op('A', 'COQUILHA 06'), op('B', 'COQUILHA 15')],
    brutoProducts: [product('A', 'COQUILHA 06', '100'), product('B', 'COQUILHA 15', '200')],
    items: [{ id: 'H1', primary_sku: 'H1', monthly_average: 100, suggested_op: 0, raw_products: [{ id: 'A' }] }, { id: 'H2', primary_sku: 'H2', monthly_average: 100, suggested_op: 200, raw_products: [{ id: 'B' }] },
      { id: 'H3', primary_sku: 'H3', monthly_average: 100, suggested_op: 0, raw_products: [] }] };
  const analysis = buildBrutoRows(context), orders = buildBrutoPriorities(context).rows;
  assert.deepEqual(orders.map(row => [row.sku, row.priority]), [['COQUILHA 15', 1], ['COQUILHA 06', 2]]);
  assert.deepEqual(analysis.filter(row => ['COQUILHA 06', 'COQUILHA 15'].includes(row.sku)).map(row => [row.sku, row.priority, row.level, row.coverage]), [['COQUILHA 15', 1, 'alta', 2], ['COQUILHA 06', 2, 'media', 1]]);
  const supplier = analysis.findIndex(row => row.supplier);
  assert.ok(analysis.slice(supplier).every(row => row.supplier));
});
