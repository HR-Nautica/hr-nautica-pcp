import test from 'node:test';
import assert from 'node:assert/strict';
import XLSX from 'xlsx';
import { boardStageOf, brutoRouting, buildProductionBoard, parseProductionWorkbook, standardRouting, PRODUCTION_STAGES } from '../../server/production-board.js';
import { prio2FromStock } from '../../server/helice-coverage.js';
import { flowPlan } from '../../server/stage-flow.js';

const STAGE_HEADERS = ['1 - Produzindo Fundido', '2 - Polimento', '3 -Estoque Bruto (CODAN)', '4 - CODAN \nUsinagem', '5 - Estoque Usinado', '6 - Pintura', '7 - Embuchamento', '8 - Gravação', '9 - Finalizado'];
function workbook(rows, coverage = null) {
  const book = XLSX.utils.book_new();
  const header = ['Data de entrada', 'Descrição', 'Prioridade', 'Código (SKU)', 'Bruto', ...STAGE_HEADERS, 'Data de Finalização', 'Localização'];
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([[], header, ...rows]), 'prod-comp helices');
  if (coverage) XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([[], [], [], [], [], ['Prioridade GERAL', 'Produto', 'prio', 'Código (SKU)', 'Código Bruto'], ...coverage]), 'Cobertura');
  return XLSX.write(book, { type: 'buffer', bookType: 'xlsx' });
}
const stages = values => Array.from({ length: 9 }, (_, index) => values[index + 1] ?? null);

test('parser usa a etapa mais avançada preenchida e separa hélices, coquilhas e finalizados', () => {
  const parsed = parseProductionWorkbook(workbook([
    [46000, 'HÉLICE A', null, 'HR HY 001', 'COQUILHA 01', ...stages({ 1: 34, 2: 34, 4: 34, 5: 34, 6: 32, 7: 9 })],
    [null, 'HÉLICE B', null, 'HR HY 002', 'nr 1', ...stages({ 2: 10, 3: 12 })],
    [null, 'COQUILHA 01', null, 'COQUILHA 01', 'COQUILHA 01', ...stages({ 2: 300 })],
    [null, 'HÉLICE C', null, 'HR HY 003', null, ...stages({ 8: 5, 9: 5 })],
    [null, 'HÉLICE D', null, 'HR HY 004', null, ...stages({})],
    [null, 'HÉLICE E', null, 'HR HY 005', null, ...stages({ 4: 2.5 })]
  ], [[1, 'HÉLICE A', 1, 'HR HY 001', 'coquilha 01'], [2, 'HÉLICE Z', 2, 'HR HY 009', 'COQUILHA 01']]));
  assert.deepEqual(parsed.lots.map(lot => [lot.kind, lot.sku, lot.stage, lot.quantity]), [
    ['helice', 'HR HY 001', 7, 9], ['helice', 'HR HY 002', 3, 12], ['bruto', 'COQUILHA 01', 2, 300]
  ]);
  assert.equal(parsed.lots[0].entry_date, '2025-12-09');
  assert.equal(parsed.finished, 1);
  assert.deepEqual(parsed.skipped.map(row => row.reason), ['Nenhuma etapa preenchida', 'Quantidade inválida na etapa 4']);
  assert.deepEqual(parsed.bruteLinks, { 'COQUILHA 01': ['HR HY 001', 'HR HY 009'] });
});

test('parser recusa planilha sem a aba ou sem as 9 etapas', () => {
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([['x']]), 'Outra');
  assert.throws(() => parseProductionWorkbook(XLSX.write(book, { type: 'buffer', bookType: 'xlsx' })), /prod-comp helices/);
  const partial = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(partial, XLSX.utils.aoa_to_sheet([['Descrição', 'Código (SKU)', '1 - Fundido']]), 'prod-comp helices');
  assert.throws(() => parseProductionWorkbook(XLSX.write(partial, { type: 'buffer', bookType: 'xlsx' })), /9 colunas/);
});

test('roteiro padrão tem 8 operações; finalizado é a conclusão do lote', () => {
  const routing = standardRouting();
  assert.equal(routing.length, 8);
  assert.equal(PRODUCTION_STAGES.length, 9);
  assert.equal(boardStageOf({ status: 'open', completed_stage_count: 3, routing }), 4);
  assert.equal(boardStageOf({ status: 'completed', completed_stage_count: 8, routing }), 9);
  assert.equal(boardStageOf({ status: 'open', completed_stage_count: 0, routing: [{ code: 'X', name: 'pintura' }] }), 6);
  assert.equal(boardStageOf({ status: 'open', completed_stage_count: 0, routing: [{ code: 'X', name: 'Inspeção' }] }), null);
});

test('prioridade na etapa considera as peças do mesmo item nas etapas mais avançadas', () => {
  const routing = standardRouting();
  const order = (id, product, stage, pieces, extra = {}) => ({ id, number: id, product_id: product, sku: product, description: product,
    status: 'open', completed_stage_count: stage - 1, routing, remaining_quantity: pieces, ...extra });
  const items = [
    { id: 'A', primary_sku: 'HR A', description: 'A', physical_quantity: 85, stock_one_quantity: 73, monthly_average: 829.2, general_priority: 2, prio2: 0 },
    { id: 'B', primary_sku: 'HR B', description: 'B', stock_one_quantity: -18, monthly_average: 20.8, general_priority: 1, prio2: -1.18 }
  ];
  const now = new Date('2026-12-21T12:00:00Z');
  const board = buildProductionBoard({
    items, now,
    orders: [order('A8', 'A', 8, 220), order('A5', 'A', 5, 348), order('A2', 'A', 2, 2009), order('B2', 'B', 2, 50),
      order('AW', 'A', 5, 10, { status: 'waiting', waiting_location: 'Bancada' }),
      order('OLD', 'A', 9, 0, { status: 'completed', finished_at: '2026-12-01T00:00:00Z', finished_quantity: 5 }),
      order('NEW', 'A', 9, 0, { status: 'completed', finished_at: '2026-12-20T00:00:00Z', finished_quantity: 7 })],
    brutoLots: [{ id: 'L1', number: 'LB-0001', code: 'COQUILHA 01', description: 'COQUILHA 01', stage: 2, quantity: 300, status: 'open' }],
    bruteLinks: { 'COQUILHA 01': ['hr a'] }
  });
  const polishing = board.stages[1].cards;
  assert.deepEqual(polishing.map(card => [card.number, card.stage_rank]), [['B2', 1], ['LB-0001', 2], ['A2', 3]]);
  const late = polishing.find(card => card.number === 'A2');
  assert.equal(late.ahead, 220 + 348); // o lote em espera (10) está parado: não conta à frente
  assert.deepEqual([late.physical_quantity, late.stock_one_quantity, late.monthly_average], [85, 73, 829.2]);
  assert.equal(late.stage_priority, prio2FromStock(73 + 568, 829.2, 'A'));
  const brute = polishing.find(card => card.kind === 'bruto_lot');
  assert.equal(brute.coverage_months, 0.3);
  assert.equal(brute.missing_for_target, 1400);
  assert.equal(board.stages[7].cards[0].stage_priority, 0);
  assert.deepEqual(board.stages[8].cards.map(card => [card.number, card.pieces]), [['NEW', 7]]);
  assert.equal(board.stages[4].cards.find(card => card.number === 'AW').waiting_location, 'Bancada');
});

test('item sem dados do Tiny fica sem prioridade e vai para o fim da fila', () => {
  const routing = standardRouting();
  const board = buildProductionBoard({
    items: [{ id: 'A', primary_sku: 'A', stock_one_quantity: 5, monthly_average: 10 }, { id: 'N', primary_sku: 'N', stock_one_quantity: null, monthly_average: null }],
    orders: ['N', 'A'].map(id => ({ id, number: id, product_id: id, sku: id, description: id, status: 'open', completed_stage_count: 0, routing, remaining_quantity: 1 })),
    brutoLots: []
  });
  assert.deepEqual(board.stages[0].cards.map(card => [card.number, card.stage_priority]), [['A', 0.5], ['N', null]]);
});

test('OP de bruto, lote sem OP e saldo de bruto compartilham a mesma cobertura', () => {
  const routing = standardRouting();
  const bruteRouting = brutoRouting();
  const items = [{ id: 'H', primary_sku: 'HR H', description: 'H', stock_one_quantity: 10, monthly_average: 100, raw_products: [{ id: 'B', sku: 'INJETADA' }] }];
  const board = buildProductionBoard({
    items,
    orders: [
      { id: 'OB', kind: 'bruto', number: 'OPB-000001', product_id: 'B', sku: 'INJETADA', description: 'Injetada', status: 'open', completed_stage_count: 0, routing: bruteRouting, remaining_quantity: 50 },
      { id: 'OBC', kind: 'bruto', number: 'OPB-000002', product_id: 'B', sku: 'INJETADA', description: 'Injetada', status: 'completed', finished_at: new Date().toISOString(), finished_quantity: 30, completed_stage_count: 2, routing: bruteRouting, remaining_quantity: 0 },
      { id: 'OH', number: 'OPH-1', product_id: 'H', sku: 'HR H', description: 'H', status: 'open', completed_stage_count: 3, start_stage_count: 3, routing, remaining_quantity: 5 }
    ],
    brutoLots: [{ id: 'L', number: 'LB-0001', code: 'INJETADA', description: 'INJETADA', stage: 2, quantity: 20, status: 'open' }],
    brutoProducts: [{ id: 'B', primary_sku: 'Injetada', description: 'Injetada', physical_quantity: '80' }]
  });
  const [fundido, polimento, estoque, usinagem] = board.stages;
  assert.deepEqual(fundido.cards.map(card => [card.kind, card.number]), [['bruto', 'OPB-000001']]);
  assert.deepEqual(polimento.cards.map(card => card.kind), ['bruto_lot']);
  assert.deepEqual(estoque.cards.map(card => [card.kind, card.pieces]), [['bruto_stock', 80]]);
  assert.equal(usinagem.cards[0].number, 'OPH-1');
  for (const card of [fundido.cards[0], polimento.cards[0], estoque.cards[0]]) {
    assert.equal(card.brute_stock, 80 + 50 + 20);
    assert.equal(card.coverage_months, 1);
    assert.equal(card.missing_for_target, 100);
    assert.deepEqual(card.used_by, ['HR H']);
  }
  assert.equal(board.unmapped.length, 0);
});

test('roteiro de bruto termina no polimento', () => {
  assert.deepEqual(brutoRouting().map(step => [step.code, step.name]), [['PCP-01', 'Produzindo fundido'], ['PCP-02', 'Polimento']]);
  assert.equal(boardStageOf({ kind: 'bruto', status: 'completed', completed_stage_count: 2, routing: brutoRouting() }), null);
});

test('brutos no quadro: a demanda das hélices passa à frente mesmo com estoque; hélices mantêm a própria regra', () => {
  const product = (id, physical) => ({ id, primary_sku: 'COQUILHA ' + id, description: id, physical_quantity: physical });
  const op = (id, raw) => ({ id, kind: 'bruto', number: id, product_id: raw, sku: 'COQUILHA ' + raw, description: raw, status: 'open', completed_stage_count: 0, routing: brutoRouting(), remaining_quantity: 10 });
  const helix = (id, raw, monthly, suggested) => ({ id, primary_sku: 'HR ' + id, description: id, stock_one_quantity: 50, monthly_average: monthly, suggested_op: suggested, raw_products: [{ id: raw }] });
  const board = buildProductionBoard({
    items: [helix('H1', '02', 100, 350), helix('H2', '03', 100, 0), helix('H3', '04', 0.2, 0), helix('H4', '05', 100, 0)],
    brutoProducts: [product('02', '300'), product('03', '50'), product('04', '0'), product('05', '150')],
    orders: [op('OPB-1', '05'), op('OPB-2', '04'), op('OPB-3', '03'), op('OPB-4', '02'),
      { id: 'OH', number: 'OPH-1', product_id: 'H2', sku: 'HR H2', description: 'H2', status: 'open', completed_stage_count: 0, routing: standardRouting(), remaining_quantity: 5 }]
  });
  const cards = board.stages[0].cards;
  assert.deepEqual(cards.map(card => [card.number, card.level ?? null, card.stage_priority]), [['OPB-4', 'alta', -0.5], ['OPH-1', null, 0.5], ['OPB-3', 'alta', 0.5], ['OPB-1', 'media', 1.5], ['OPB-2', 'baixa', 2]]);
  assert.deepEqual([cards[0].helice_demand, cards[0].missing, cards[0].coverage_months], [350, 50, 3]);
});

test('envio para a Pintura: mínimo e máximo por giro, em dezenas', () => {
  const plan = (available, monthly, pieces) => { const result = flowPlan({ stage: 5, available, monthly, pieces }); return result && [result.send, result.hold, result.coverage]; };
  // Giro normal: 2 meses ou menos envia, repõe até 3 e o lote segue inteiro até 3,5.
  assert.deepEqual(plan(200, 100, 150), [150, 0, 2]);
  assert.deepEqual(plan(200, 100, 151), [100, 51, 2]);
  assert.deepEqual(plan(210, 100, 20), [0, 20, 2.1]);
  assert.deepEqual(plan(350, 100, 20), [0, 20, 3.5]);
  assert.deepEqual(plan(-30, 100, 1000), [330, 670, -0.3]);
  // Giro baixo: envia com 3 meses ou menos, repõe até 5 e aceita o lote inteiro até 6.
  assert.deepEqual(plan(120, 49, 170), [170, 0, 2.4]);
  assert.deepEqual(plan(30, 10, 48), [48, 0, 3]);
  assert.deepEqual(plan(31, 10, 48), [0, 48, 3.1]);
  assert.deepEqual(plan(0, 0.2, 40), [40, 0, 0]);
  assert.deepEqual(plan(150, 50, 40), [0, 40, 3]);
  // Sem dados não há regra; sem venda média segura, a não ser que falte peça.
  assert.equal(plan(null, 100, 10), null);
  assert.equal(plan(5, null, 10), null);
  assert.deepEqual(plan(5, 0, 10), [0, 10, null]);
  assert.deepEqual(plan(-12, null, 50), [50, 0, null]);
  // Lote mínimo da Pintura: 50 para ir e 50 para ficar; senão, vai inteiro.
  assert.deepEqual(plan(30, 10, 100), [50, 50, 3]);
  assert.deepEqual(plan(30, 10, 99), [99, 0, 3]);
  assert.deepEqual(plan(100, 60, 129), [129, 0, 1.6]);
  assert.deepEqual(plan(100, 60, 130), [80, 50, 1.6]);
});

test('coluna Estoque usinado divide a necessidade entre os lotes do item e põe no topo quem pode seguir', () => {
  const op = (id, product_id, stage, remaining_quantity, status = 'open') => ({ id, number: id, product_id, sku: product_id, description: product_id, status, completed_stage_count: stage - 1, routing: standardRouting(), remaining_quantity });
  const item = (id, stock_one_quantity, monthly_average) => ({ id, primary_sku: id, description: id, stock_one_quantity, monthly_average });
  const board = buildProductionBoard({ items: [item('A', 100, 100), item('B', 250, 100), item('C', 5, 1)],
    orders: [op('A0', 'A', 5, 90, 'waiting'), op('A1', 'A', 5, 100), op('A2', 'A', 5, 100), op('A3', 'A', 7, 50), op('B1', 'B', 5, 60), op('C1', 'C', 5, 10), op('D1', 'D', 5, 10)] });
  const cards = board.stages[4].cards;
  // A: 100 livres + 50 à frente = 1,5 mês; o primeiro lote leva a 2,5 meses e os outros esperam.
  assert.deepEqual(cards.map(card => [card.number, card.stage_rank, card.flow && card.flow.send]), [['A1', 1, 100], ['A0', 2, 0], ['A2', 3, 0], ['B1', 4, 0], ['C1', 5, 0], ['D1', 6, null]]);
  assert.equal(board.stages[6].cards[0].flow, undefined);
});

test('Estoque bruto: só segue para a Usinagem o que completa o total de meses', () => {
  const plan = (available, monthly, pieces, productionMonths) => { const result = flowPlan({ stage: 3, available, monthly, pieces, productionMonths }); return result && [result.send, result.hold]; };
  assert.deepEqual(plan(210, 100, 200), [90, 110]);
  assert.deepEqual(plan(210, 100, 140), [140, 0]);
  assert.deepEqual(plan(300, 100, 50), [0, 50]);
  assert.deepEqual(plan(210, 100, 500, 4), [190, 310]);
  assert.deepEqual(plan(22, 10, 200), [30, 170]);
  assert.deepEqual(plan(50, 10, 5), [0, 5]);
  assert.deepEqual(plan(64, 1.2, 257), [0, 257]);
  assert.equal(plan(null, 10, 5), null);
  const item = { id: 'H', primary_sku: 'H', description: 'H', stock_one_quantity: 100, monthly_average: 100, suggested_op: 50, raw_products: [{ id: 'B', sku: 'COQUILHA 02' }] };
  const op = (id, stage, remaining_quantity) => ({ id, number: id, product_id: 'H', sku: 'H', description: 'H', status: 'open', completed_stage_count: stage - 1, routing: standardRouting(), remaining_quantity });
  const board = buildProductionBoard({ items: [item], orders: [op('O2', 2, 40), op('O3', 3, 400), op('O5', 5, 120)], brutoProducts: [{ id: 'B', primary_sku: 'COQUILHA 02', description: 'B', physical_quantity: '80' }] });
  // 100 livres + 120 no usinado = 2,2 meses: faltam 80. O saldo de bruto atende o Colocar OP (50).
  assert.deepEqual(board.stages[2].cards.map(card => [card.kind, card.flow.send, card.flow.hold]).sort(), [['bruto_stock', 50, 30], ['helice', 80, 320]]);
  assert.equal(board.stages[1].cards[0].flow, undefined);
});

test('lote parado no Embuchamento não segura o que está andando nem esconde a falta', () => {
  const op = (id, stage, remaining_quantity, extra = {}) => ({ id, number: id, product_id: 'A', sku: 'A', description: 'A', status: 'open', completed_stage_count: stage - 1, routing: standardRouting(), remaining_quantity, ...extra });
  const item = { id: 'A', primary_sku: 'A', description: 'A', stock_one_quantity: -20, monthly_average: 100, production_months: 3, raw_products: [] };
  const board = buildProductionBoard({ items: [item], now: new Date('2026-12-28T12:00:00Z'), orders: [op('P', 7, 350, { status: 'waiting', created_at: '2026-12-20T12:00:00Z' }), op('L', 5, 150)] });
  const [moving] = board.stages[4].cards, [stopped] = board.stages[6].cards;
  assert.deepEqual([moving.ahead, moving.flow.send, moving.flow.hold, moving.forecast.status], [0, 150, 0, 'dated']);
  assert.deepEqual([stopped.waiting_since, stopped.forecast.status], ['2026-12-20T12:00:00Z', 'waiting']);
  assert.deepEqual(board.load.waiting, []);
});
