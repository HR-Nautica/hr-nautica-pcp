import test from 'node:test';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { averageReview } from '../../server/average-review.js';
import { buildSupplyRows } from '../../server/supply-analysis.js';
import { buildBomGraph } from '../../server/supply-bom.js';
import { supplyDemand, supplyDuration } from '../../server/supply-program.js';

const item = (id, physical, sold, extra) => ({ id, primary_sku: id, description: id, item_type: 'Componente', unit: 'UN', physical_quantity: physical, expected_outgoing_quantity: sold, ...extra });
test('suprimentos: sem hélice, bruto e bucha; falta primeiro; não informado não vira zero', () => {
  const rows = buildSupplyRows([item('A', '10', 0), item('B', '5', 8), item('C', null, 3), item('D', '4', null), item('N', '-50', 0), item('E', '1', 20, { item_type: 'Caixa' }),
    item('H', '1', 9, { item_type: 'Hélice usinada' }), item('I', '1', 9, { item_type: 'Hélice bruta' }), item('J', '1', 9, { item_type: 'Bucha' }), item('K', '2', 0, { item_type: null })]);
  assert.deepEqual(rows.map(row => [row.id, row.free]), [['E', -19], ['B', -3], ['N', -50], ['C', null], ['A', 10], ['D', null], ['K', 2]]);
  assert.deepEqual([rows[0].programmed, rows[0].buy, rows[6].type], [false, null, 'Sem tipo']);
});

test('suprimentos: programados primeiro, com média, pedido, sugestão e origem', () => {
  const plan = (sku, description, responsible) => ({ sku, description, unit: 'PÇ', responsible });
  const program = { target_months: 3, items: [plan('A', 'Vela - RV', 'ALBERTO'), plan('b  1', 'Mangueira', 'SHEILA'), plan('C', 'Kit', 'ALBERTO')], averages: { A: 10, 'B 1': 20.3, D: 5 }, kits: {} };
  const rows = buildSupplyRows([item('D', '0', 0), item('A', '30', 25), item('B 1', '10', 4), item('C', null, 0)], { program, lines: [{ sku: 'A', kit: null, pending: 100, stock_used: 0 }] });
  assert.deepEqual(rows.map(row => [row.sku, row.origin, row.free, row.on_order, row.buy, row.suggested, row.rank]),
    [['B 1', 'produzido', 6, 0, 54.9, 55, 1], ['A', 'revenda', 5, 100, 0, 0, 2], ['C', 'revenda', null, 0, null, 0, 3], ['D', null, 0, 0, null, 0, null]]);
});

test('suprimentos: prioridade começa pelo que falta em maior quantidade, depois menor cobertura e menor estoque', () => {
  // [sku, físico, vendido, média]: pedidos em aberto e sugestão de compra não mudam a ordem.
  const data = [['GRANDE', 390, 0, 200], ['MANGUEIRA', 224, 0, 233], ['EIXO', 1, 0, 0.1], ['PARADO 5', 5, 0, 0], ['PARADO 0', 0, 0, 0], ['NEGATIVO PARADO', -3, 0, 0], ['VENDIDO SEM MEDIA', 0, 2, 0], ['ZERADO', 0, 0, 20], ['ZERADO POUCO', 0, 0, 0.5], ['FALTA 4', 0, 4, 1], ['FALTA 90', 50, 140, 57], ['SEM DADO', null, null, 99]];
  const program = { target_months: 3, items: data.map(([sku]) => ({ sku, description: sku, unit: 'PÇ', responsible: 'SHEILA' })), averages: Object.fromEntries(data.map(([sku, , , monthly]) => [sku, monthly])), kits: {} };
  const rows = buildSupplyRows(data.map(([sku, physical, sold]) => item(sku, physical, sold)), { program, lines: [{ sku: 'FALTA 90', kit: null, pending: 300, stock_used: 0 }] });
  assert.deepEqual(rows.map(row => row.sku), ['FALTA 90', 'FALTA 4', 'VENDIDO SEM MEDIA', 'ZERADO', 'ZERADO POUCO', 'MANGUEIRA', 'GRANDE', 'EIXO', 'PARADO 5', 'NEGATIVO PARADO', 'PARADO 0', 'SEM DADO']);
  // FALTA 90 tem 300 a caminho: manda 204 para completar 2 meses.
  assert.deepEqual(rows.filter(row => row.send).map(row => [row.sku, row.send]), [['FALTA 90', 204]]);
  // Urgente: não chega a 1 mês nem com os pedidos em aberto (FALTA 90 tem 300 a caminho).
  assert.deepEqual(rows.filter(row => row.urgent).map(row => [row.sku, row.urgent]), [['FALTA 4', 5], ['VENDIDO SEM MEDIA', 2], ['ZERADO', 20], ['ZERADO POUCO', 1], ['MANGUEIRA', 9]]);
  assert.deepEqual(rows.map(row => row.rank), rows.map((_, index) => index + 1));
});

const program = (list, averages) => ({ target_months: 3, items: list.map(sku => ({ sku, description: sku, unit: 'PÇ', responsible: 'SHEILA' })), averages, kits: {} });
const bom = (...list) => buildBomGraph(list.map(([parent, child, quantity, unit = 'UN'], index) => ({ id: 'b' + index, version: 1, parent_product_id: parent, child_product_id: child, quantity, unit, link_status: 'active', family: 'F' })));
const order = (sku, pending) => ({ sku, kit: null, pending, ordered: pending, stock_used: 0, order: 'OPS-1', origin: 'produzido' });

test('componente vendido avulso e usado em montagem: soma a venda e o que as OPs vão usar', () => {
  const graph = bom(['MANG', 'BULBO', '1']), items = [item('BULBO', '150', 0), item('MANG', '0', 0)], plan = program(['BULBO', 'MANG'], { BULBO: 50, MANG: 50 });
  const read = lines => buildSupplyRows(items, { program: plan, lines, graph }).find(row => row.sku === 'BULBO');
  assert.deepEqual([read([]).used, read([]).suggested, read([]).available], [0, 0, 0]);
  // 3 meses de venda (150) + 150 mangueiras em OP = 300; há 150.
  const used = read([order('MANG', 150)]);
  assert.deepEqual([used.used, used.suggested, used.coverage, used.coverage_incoming], [150, 150, 3, 0]);
  // OP do próprio bulbo cobre a montagem e a sugestão some.
  assert.deepEqual([read([order('MANG', 150), order('BULBO', 150)]).suggested, read([order('MANG', 150), order('BULBO', 150)]).urgent], [0, 0]);
});

test('componente sem média: a sugestão é o que falta para as OPs; unidade que não converte fica de fora', () => {
  const graph = bom(['MANG', 'MOLA', '2'], ['MANG', 'FITA', '3', 'M']), items = [item('MOLA', '10', 0), item('FITA', '0', 0, { unit: 'KG' }), item('MANG', '0', 0)];
  const rows = Object.fromEntries(buildSupplyRows(items, { program: program(['MOLA', 'FITA', 'MANG'], { MANG: 50 }), lines: [order('MANG', 40)], graph }).map(row => [row.sku, row]));
  assert.deepEqual([rows.MOLA.used, rows.MOLA.suggested, rows.MOLA.no_average, rows.MANG.no_average], [80, 70, true, false]);
  assert.deepEqual([rows.FITA.used, rows.FITA.suggested], [0, 0]);
});

test('revisão da média: vence 3 meses depois da última carga ou confirmação', () => {
  const at = value => new Date(value + 'T15:00:00Z');
  assert.deepEqual(averageReview(['2026-12-21T12:00:00Z'], at('2027-03-20')), { since: '2026-12-21T12:00:00.000Z', reviewAt: '2027-03-21', overdue: false });
  assert.equal(averageReview(['2026-12-21T12:00:00Z'], at('2027-03-21')).overdue, true);
  assert.equal(averageReview(['2026-12-21T12:00:00Z', '2027-03-21T12:00:00Z', null], at('2027-03-22')).reviewAt, '2027-06-21');
  assert.equal(averageReview(['2026-11-30T12:00:00Z'], at('2027-01-01')).reviewAt, '2027-02-28');
  assert.deepEqual(averageReview([null, undefined]), { since: null, reviewAt: null, overdue: false });
});

test('suprimentos: com as vendas mês a mês, a reserva para montagem não conta o uso que as OPs já descontam', () => {
  const months = Array.from({ length: 6 }, (_, at) => '2026-0' + (at + 1)), sales = { months, uses: months.map(() => 'usar'), items: { CON: Array(6).fill(20) } };
  const plan = { ...program(['CON'], { CON: 120 }), imported_at: '2026-07-10T12:00:00Z' }, read = extra => { const [row] = buildSupplyRows([item('CON', 500, 0)], { program: plan, ...extra }); return [row.monthly, row.other_use, row.sale_reserve, row.available]; };
  assert.deepEqual(read({ sales }), [120, 100, 60, 440]);
  assert.deepEqual(read({}), [120, 0, 360, 140]);
});

test('necessidade: OP em aberto só soma o que passa do uso em montagem que já está na média', () => {
  const pace = { monthly: 120, other_use: 100, used: 150 };
  // 1 mês: 20 de venda + 150 das OPs (mais que os 100 de uso). 3 meses: 360, porque o uso de 3 meses já cobre as OPs.
  assert.deepEqual([1, 2, 3].map(months => supplyDemand(months, pace)), [170, 240, 360]);
  assert.deepEqual([supplyDemand(3, { monthly: 120, used: 150 }), supplyDemand(3, { monthly: 0, used: 80 })], [510, 80]);
  // A duração desfaz a mesma conta, sem degrau, e a tela usa a fórmula igual.
  const screen = new Function(readFileSync(new URL('../../public/js/supply-ui.js', import.meta.url), 'utf8').match(/function supplyCoverage[\s\S]*?\n}/)[0] + 'return supplyCoverage;')();
  for (const months of [0.5, 1, 2, 3]) assert.equal(supplyDuration(supplyDemand(months, pace), pace), months);
  for (const row of [pace, { monthly: 120, used: 150 }, { monthly: 50, other_use: 50, used: 80 }]) for (const quantity of [-40, 0, 100, 150, 170, 400]) assert.ok(Math.abs(screen(row, quantity) - supplyDuration(quantity, row)) < 0.001);
  assert.deepEqual([supplyDuration(0, pace), supplyDuration(150, pace), supplyDuration(90, { monthly: 0, used: 10 })], [-1.25, 0, null]);
  const months = Array.from({ length: 6 }, (_, at) => '2026-0' + (at + 1)), sales = { months, uses: months.map(() => 'usar'), items: { BULBO: Array(6).fill(20), MANG: Array(6).fill(100) } };
  const plan = { ...program(['BULBO', 'MANG'], { BULBO: 120, MANG: 100 }), imported_at: '2026-07-10T12:00:00Z' }, lines = [order('MANG', 150), order('BULBO', 200)];
  const read = extra => { const row = buildSupplyRows([item('BULBO', '50', 0), item('MANG', '0', 0)], { program: plan, lines, graph: bom(['MANG', 'BULBO', '1']), ...extra }).find(entry => entry.sku === 'BULBO'); return [row.used, row.suggested, row.urgent, row.send, row.coverage_incoming]; };
  assert.deepEqual(read({ sales }), [150, 110, 0, 190, 2.083]);
  assert.deepEqual(read({}), [150, 260, 0, 200, 0.833]);
});
