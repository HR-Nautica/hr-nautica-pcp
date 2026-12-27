import test from 'node:test';
import assert from 'node:assert/strict';
import XLSX from 'xlsx';
import { barsToBuy, buildBuchaRows, parseBuchaSheet, validateBuchaSettings } from '../../server/bucha-analysis.js';
import { buchaRouting, buchaStageOf, currentBuchaOrder, withRework } from '../../server/production-stages.js';

export function buchaWorkbook() {
  const head = ['Cód', 'Descrição', 'Retrabalho', 'Para Vulcanizar', 'Finalizada', 'Total', 'OP em aberto', 'Total + OP', 'Consumo mensal', 'Sugestão OP', 'Qtd. OP', 'Nec. crítica', 'Urgente?', 'Cobertura', 'Chave', 'Ordem', null,
    'Código hélice', 'Hélice', 'Bucha', 'Buchas por hélice', 'Média', 'Consumo', 'Cobertura hélice', 'Nec', null,
    'Cód bucha', 'Descrição', 'Diâmetro latão', 'Comp. bucha (mm)', 'Consumo/peça (mm)', 'Peças/barra', 'OP em aberto (pç)', 'Necessidade (m)', null,
    'Diâmetro', 'SKU Tiny', 'Estoque (m)', 'Necessidade OP (m)', 'Saldo (m)', 'Barras a comprar', 'Status'];
  const line = (left, helice = [], latao = [], resumo = []) => {
    const row = Array(42).fill(null);
    left.forEach((value, index) => { row[index] = value; });
    helice.forEach((value, index) => { row[17 + index] = value; });
    latao.forEach((value, index) => { row[26 + index] = value; });
    resumo.forEach((value, index) => { row[35 + index] = value; });
    return row;
  };
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([
    ['ESTOQUE DE BUCHAS POR PROCESSO'],
    ['Data inventário:', 46373, null, 'Cobertura (meses):', 2, ...Array(22).fill(null), 'Comp. barra (m):', 3, 'Sobremetal corte (mm):', 4],
    [],
    head,
    line(['HR BH 001', 'BUCHA (3/4 x 78) PARA HÉLICE YAMAHA 15 HP', 0, 1034, 117], ['HR HY 008', 'HÉLICE YAMAHA 15', 'BUCHA (3/4 x 78) PARA HÉLICE YAMAHA 15 HP', 1], ['HR BH 001', 'B1', '3/4"', 78], ['3/4"', 'HR LR 007', null]),
    line(['HR BH 008', 'BUCHA (7/8 x 80) PARA HÉLICE MERCURY 15 HP', 5, 0, 231], ['HR HM 005', 'HÉLICE MERCURY 15', 'BUCHA (7/8 x 80) PARA HÉLICE MERCURY 15 HP', 1], ['HR BH 008', 'B8', '7/8"', 80], ['7/8"', 'HR LR 001', 10]),
    line(['Total'], ['HR HY 001', 'SEM', 'N/A', 1], ['Total']),
    [], ['ORDENS DE PRODUÇÃO DE BUCHA'], [],
    ['Data Pedido', 'OP', 'Prio', 'Decrição', 'Código (SKU)', 'ENTREGUE', 'Qtde', 'Data Entrega'],
    [46337, '002/26_01', 6, 'B1', 'HR BH 001', null, 681, null],
    [46337, '001/26', null, 'B1', 'HR BH 001', 46343, 500, 46343],
    [46364, '019/26', 1, 'B8', 'HR BH 008', '', 250, null]
  ]), 'Estoque Buchas');
  return XLSX.write(book, { type: 'buffer', bookType: 'xlsx' });
}

test('aba Estoque Buchas: buchas por situação, hélice → bucha, latão e OPs em aberto', () => {
  const parsed = parseBuchaSheet(buchaWorkbook());
  assert.deepEqual(parsed.params, { targetMonths: 2, barMeters: 3, allowanceMm: 4 });
  assert.deepEqual(parsed.buchas.map(item => [item.code, item.retrabalho, item.para_vulcanizar, item.finalizada]), [['HR BH 001', 0, 1034, 117], ['HR BH 008', 5, 0, 231]]);
  assert.deepEqual(parsed.helices, [{ sku: 'HR HY 008', bucha_code: 'HR BH 001', per_helice: 1 }, { sku: 'HR HM 005', bucha_code: 'HR BH 008', per_helice: 1 }]);
  assert.deepEqual(parsed.pieces.map(item => [item.bucha_code, item.diameter, item.length_mm]), [['HR BH 001', '3/4"', 78], ['HR BH 008', '7/8"', 80]]);
  assert.deepEqual(parsed.latao.map(item => [item.diameter, item.sku, item.stock_m]), [['3/4"', 'HR LR 007', null], ['7/8"', 'HR LR 001', 10]]);
  assert.deepEqual(parsed.openOps.map(op => [op.number, op.code, op.quantity, op.ordered_at]), [['002/26_01', 'HR BH 001', 681, '2026-11-11'], ['019/26', 'HR BH 008', 250, '2026-12-08']]);
  assert.equal(parsed.deliveredOps, 1);
});

test('análise de bucha reproduz a planilha: sugestão em dezenas, necessidade crítica, urgência e latão', () => {
  const parsed = parseBuchaSheet(buchaWorkbook());
  const products = [{ id: 'B1', primary_sku: 'HR BH 001', primary_sku_normalized: 'HR BH 001', status: 'active', item_type: 'Bucha', stock_authority: 'erp', physical_quantity: '117' },
    { id: 'B8', primary_sku: 'HR BH 008', primary_sku_normalized: 'HR BH 008', status: 'active', item_type: 'Bucha', stock_authority: 'erp', physical_quantity: '231' }];
  const order = (id, product, stage, quantity) => ({ id, kind: 'bucha', product_id: product, status: 'open', completed_stage_count: stage, routing: stage === 3 ? withRework(buchaRouting(), 2) : buchaRouting(), remaining_quantity: quantity, quantity, origin: { type: stage === 1 ? 'planilha_op' : 'planilha_estoque' } });
  const items = [{ primary_sku: 'HR HY 008', monthly_average: 829.2, prio2: 0, stock_one_quantity: 73 }, { primary_sku: 'HR HM 005', monthly_average: 395.3, prio2: 0.2, stock_one_quantity: 104 }];
  const { rows, latao } = buildBuchaRows({ buchas: parsed.buchas, products, items, links: parsed.helices, pieces: parsed.pieces, latao: parsed.latao,
    orders: [order('a', 'B1', 2, 1034), order('b', 'B1', 1, 681), order('c', 'B8', 1, 708), order('d', 'B8', 3, 5)], settings: { targetMonths: 2, barMeters: 3, allowanceMm: 4, latao: { '3/4"': 20 } } });
  const b1 = rows.find(row => row.code === 'HR BH 001'), b8 = rows.find(row => row.code === 'HR BH 008');
  assert.deepEqual([b1.finalizada, b1.open_orders, b1.vulcanizacao, b1.in_production, b1.need, b1.coverage, b1.virtual_coverage, b1.critical, b1.urgent], [117, 681, 1034, 1715, 0, 0.1, 2.2, 756.2, false]);
  assert.deepEqual([b8.need, b8.critical, b8.urgent, b8.priority], [0, 291.3, true, 1]);
  const l34 = latao.find(row => row.diameter === '3/4"'), l78 = latao.find(row => row.diameter === '7/8"');
  assert.deepEqual([l34.stock_m, l34.need_m, l34.balance_m, l34.bars, l34.status], [20, 55.842, -35.842, 13, 'COMPRAR']); // 681 pç, 36 por barra: 20 m dão 240 e faltam 441
  assert.deepEqual([l78.need_m, l78.balance_m, l78.bars], [59.472, -49.472, 17]);
  assert.equal(rows.find(row => row.code === 'HR BH 001').latao[0].pieces_per_bar, 36);
});

test('roteiro e parâmetros da bucha', () => {
  assert.deepEqual(buchaRouting().map(step => step.name), ['Aguardando matéria-prima', 'Usinagem', 'Vulcanização']);
  assert.deepEqual(withRework(buchaRouting(), 1).map(step => [step.sequence, step.name]), [[1, 'Aguardando matéria-prima'], [2, 'Usinagem'], [3, 'Em retrabalho'], [4, 'Vulcanização']]);
  // OP no formato anterior (retrabalho obrigatório no fim): só continua em retrabalho quem já estava lá.
  const legacy = count => currentBuchaOrder({ kind: 'bucha', status: 'open', completed_stage_count: count, routing: [{ code: 'BUC-01' }, { code: 'BUC-02' }, { code: 'BUC-03' }] });
  assert.deepEqual([0, 1, 2].map(count => [legacy(count).routing.length, buchaStageOf(legacy(count))]), [[2, 'usinagem'], [2, 'vulcanizacao'], [3, 'retrabalho']]);
  assert.throws(() => validateBuchaSettings({ targetMonths: 0 }));
  assert.throws(() => validateBuchaSettings({ targetMonths: 2, latao: { '3/4"': -1 } }));
  assert.deepEqual(validateBuchaSettings({ targetMonths: 2, latao: { '3/4"': 12.5, '7/8"': null } }).latao, { '3/4"': 12.5 });
});

test('bucha sem hélice vinculada: consumo 0 e sugestão 0, como a planilha', () => {
  const { rows } = buildBuchaRows({ buchas: [{ code: 'HR BH 015', description: 'B15' }], products: [], orders: [], items: [], links: [], pieces: [], latao: [],
    settings: { targetMonths: 2, barMeters: 3, allowanceMm: 4, latao: {} } });
  assert.deepEqual([rows[0].consumption, rows[0].need, rows[0].coverage], [0, 0, null]);
});

test('latão: barras por peças inteiras, sem contar a sobra do corte', () => {
  const cut = (mm, pieces) => ({ mm, pieces });
  // 118 pç de 254 mm = 29,97 m, mas cabem 11 por barra: 10 barras dariam 110.
  assert.deepEqual([barsToBuy([cut(254, 118)], 0, 3), barsToBuy([cut(254, 118)], 30, 3), barsToBuy([cut(254, 118)], 33, 3), barsToBuy([cut(254, 121)], 0, 3), barsToBuy([cut(100, 30)], 0, 3)], [11, 1, 0, 11, 1]);
  // Ponta no estoque só serve se a peça couber; a sobra da barra atende a bucha menor.
  assert.deepEqual([barsToBuy([cut(254, 1)], 0.25, 3), barsToBuy([cut(254, 1)], 0.254, 3), barsToBuy([cut(1600, 2), cut(1400, 2)], 0, 3), barsToBuy([cut(1600, 2)], 0, 3), barsToBuy([], 0, 3)], [1, 0, 2, 2, 0]);
  const run = (stock, length = 250) => buildBuchaRows({ buchas: [{ code: 'B1', description: 'Bucha 1' }], items: [], links: [], pieces: [{ bucha_code: 'B1', diameter: '1"', length_mm: length }], latao: [{ diameter: '1"', sku: 'L', stock_m: stock }],
    products: [{ id: 'P', primary_sku: 'B1', primary_sku_normalized: 'B1', status: 'active', physical_quantity: '0' }], settings: { targetMonths: 2, barMeters: 3, allowanceMm: 4, latao: {} },
    orders: [{ id: 'a', kind: 'bucha', product_id: 'P', status: 'open', routing: buchaRouting(), completed_stage_count: 1, quantity: 118, remaining_quantity: 118, events: [] }] }).latao[0];
  // Os metros bastam (30 > 29,972) e mesmo assim falta uma barra.
  assert.deepEqual([run(30), run(33)].map(row => [row.balance_m, row.bars, row.status]), [[0.028, 1, 'COMPRAR'], [3.028, 0, 'OK']]);
  assert.equal(run(30).buchas[0].pieces_per_bar, 11);
  // Peça maior que a barra continua com a conta em metros.
  assert.deepEqual([run(0, 3496).bars, run(0, 3496).status], [138, 'COMPRAR']);
});

test('latão: em branco não sugere compra; desconta o pedido; só peças ainda não usinadas entram na necessidade', () => {
  const base = { buchas: [{ code: 'B1', description: 'Bucha 1' }], items: [], links: [], pieces: [{ bucha_code: 'B1', diameter: '1"', length_mm: 96 }], latao: [{ diameter: '1"', sku: 'HR LR 006', stock_m: null }],
    products: [{ id: 'P', primary_sku: 'B1', primary_sku_normalized: 'B1', status: 'active', item_type: 'Bucha', stock_authority: 'erp', physical_quantity: '0' }],
    settings: { targetMonths: 2, barMeters: 3, allowanceMm: 4, latao: {} } };
  const lot = (id, stage, quantity, extra) => ({ id, kind: 'bucha', product_id: 'P', status: 'open', routing: stage === 3 ? withRework(buchaRouting(), 2) : buchaRouting(), completed_stage_count: stage, quantity, remaining_quantity: quantity, events: [], ...extra });
  const run = extra => buildBuchaRows({ ...base, orders: [lot('a', 1, 100)], ...extra }).latao[0];
  assert.deepEqual([run({}).need_m, run({}).balance_m, run({}).bars, run({}).status], [10, null, 0, 'INFORMAR']);
  assert.deepEqual([run({ lataoStock: { '1"': 4 } }).balance_m, run({ lataoStock: { '1"': 4 } }).bars], [-6, 2]);
  const ordered = run({ lataoStock: { '1"': 4 }, onOrder: { '1"': 6 } });
  assert.deepEqual([ordered.balance_m, ordered.bars, ordered.status], [0, 0, 'OK']);
  assert.equal(run({ lataoStock: { '1"': -1 } }).status, 'NEGATIVO');
  // Aguardando (50) + usinagem (100) + em espera na usinagem (30); vulcanização e retrabalho já consumiram.
  assert.equal(run({ orders: [lot('a', 0, 50), lot('b', 1, 100), lot('c', 1, 30, { status: 'waiting' }), lot('d', 2, 500), lot('e', 3, 500)] }).need_m, 18);
  assert.deepEqual([run({ orders: [lot('d', 2, 500)] }).need_m, run({ orders: [lot('d', 2, 500)] }).status], [0, 'Sem OP']);
});
