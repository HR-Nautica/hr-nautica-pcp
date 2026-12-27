import test from 'node:test';
import assert from 'node:assert/strict';
import { effectiveAccess, requireAdmin } from '../../server/operator-access.js';
import { buildOperatorBoard, buildOperatorSupplies } from '../../server/operator-board.js';

const versions = new Map([['A', 3], ['B', 1], ['C', 1], ['D', 1], ['E', 1], ['F', 1]]);
const card = (id, extra) => ({ kind: 'helice', id, number: 'OPH-' + id, product_id: id, sku: 'HR ' + id, description: 'Hélice ' + id, status: 'open', pieces: 100, ahead: 0, flow: null,
  stock_one_quantity: 0, physical_quantity: 7, monthly_average: 100, coverage_months: 1, used_by: [], ...extra });

test('suprimentos: cada um vê as próprias ordens, um item por linha, urgente primeiro e sem dados de estoque', () => {
  const line = (sku, responsible, pending, extra = {}) => ({ id: sku + pending, sku, description: 'Item ' + sku, unit: 'PÇ', responsible, order: '009/26', date: '2026-12-15', due: null, ordered: pending, pending, ...extra });
  const row = (sku, rank, free, sold) => ({ sku, rank, free, sold, physical: 77777, monthly: 88.88 });
  const lines = [line('A', 'SHEILA', 230, { order: '009/26' }), line('A', 'SHEILA', 5, { order: '006/26', date: '2026-11-25', ordered: 40 }), line('B', 'DANILO E MONTAGEM', 10), line('C', 'DANILO E EMBALAGEM', 7), line('D', 'ALBERTO', 9), line('E', null, 3), line('F', 'SHEILA', 2)];
  const rows = [row('A', 1, 10, 0), row('B', 2, 100, 1), row('C', 9, -4, 6), row('F', null, -50, 0)];
  const see = key => buildOperatorSupplies({ profile: key, lines, rows, program: { target_months: 2.5 } });
  assert.deepEqual(see('sheila').map(item => [item.priority, item.sku, item.pending, item.urgent, item.orders.map(order => order.number)]), [[1, 'A', 235, 79, ['006/26', '009/26']], [2, 'F', 2, 2, ['009/26']], [3, 'B', 10, 0, ['009/26']]]);
  // 1 mês = 88,88: faltam 79 para o urgente e mais 89 para 2 meses, 45 para o meio mês em produção; o resto não precisa agora.
  assert.deepEqual((({ urgent, stock, ready, extra }) => [urgent, stock, ready, extra])(see('sheila')[0]), [79, 89, 45, 22]);
  assert.deepEqual(see('danilo').map(item => [item.priority, item.sku, item.urgent]), [[1, 'C', 7], [2, 'B', 0]]);
  assert.equal(see('codan'), null);
  assert.equal(/77777|88.88|free|sold|physical|monthly|rank/.test(JSON.stringify([see('sheila'), see('danilo')])), false);
  assert.deepEqual(buildOperatorBoard({ profile: 'sheila', stages: [], versions: new Map() }).sections, []);
});

test('CODAN: urgente primeiro, quantidade a enviar e a segurar, sem dados de estoque ou venda', () => {
  const flow = (send, hold, coverage) => ({ stage: 5, send, hold, coverage });
  const board = buildOperatorBoard({ profile: 'codan', versions, stages: [
    { stage: 3, cards: [{ kind: 'bruto_lot', id: 'l', sku: 'NR 10', description: 'NR', pieces: 20, level: 'baixa' }, { kind: 'bruto_stock', id: 'stock:1', sku: 'NR 45', description: 'NR', pieces: 160, helice_demand: 130, level: 'alta' }] },
    { stage: 4, cards: [card('A', { product_id: 'P', stock_one_quantity: 40 }), card('B', { product_id: 'P', stock_one_quantity: 40 }), card('C', { stock_one_quantity: 300 })] },
    { stage: 5, cards: [card('D', { flow: flow(100, 0, 1.6) }), card('E', { flow: flow(60, 40, 0.4) }), card('F', { flow: flow(0, 100, 5) })] },
    { stage: 6, cards: [card('X', {})] }] });
  assert.deepEqual(board.sections.map(section => section.stage), [5, 4, 3]);
  const [paint, machine] = board.sections;
  assert.deepEqual(paint.cards.map(item => [item.id, item.priority, item.send, item.hold, item.urgent]), [['E', 1, 60, 40, 60], ['D', 2, 100, 0, 0], ['F', 3, 0, 100, 0]]);
  assert.deepEqual([paint.urgent, paint.send], [60, 160]);
  // Dois lotes do mesmo item: 40 livres + 100 do primeiro já passam de 1 mês, então só o primeiro é urgente.
  assert.deepEqual(machine.cards.map(item => [item.id, item.urgent]), [['A', 100], ['B', 0], ['C', 0]]);
  assert.deepEqual(board.raws, [{ sku: 'NR 45', description: 'NR', priority: 1, pieces: 160 }, { sku: 'NR 10', description: 'NR', priority: 2, pieces: 20 }]);
  assert.deepEqual(Object.keys(paint.cards[0]).sort(), ['description', 'hold', 'id', 'location', 'number', 'paint', 'park', 'pieces', 'priority', 'send', 'since', 'sku', 'urgent', 'version', 'waiting']);
  assert.equal(JSON.stringify(board).includes('HR X'), false);
  // Lista única: urgentes, depois o que segue para a pintura, por fim o que fica parado. C já tem 3 meses: usina e não envia.
  assert.deepEqual(board.items.map(item => [item.priority, item.sku, item.urgent, item.later, item.parked, item.lots.map(lot => lot.id)]),
    [[1, 'HR A', 100, 100, 0, ['A', 'B']], [2, 'HR E', 60, 0, 40, ['E']], [3, 'HR D', 0, 100, 0, ['D']], [4, 'HR C', 0, 0, 100, ['C']], [5, 'HR F', 0, 0, 100, ['F']]]);
  assert.equal(board.items.reduce((sum, item) => sum + item.urgent + item.later + item.parked + item.raw + item.waiting, 0), 600);
  assert.equal(/stock|monthly|coverage/.test(JSON.stringify(board)), false);
});

test('Danilo: só as buchas em vulcanização; lote em espera vai para o fim e não conta como urgente', () => {
  const bucha = (id, extra) => ({ kind: 'op', id, number: 'OPU-' + id, sku: 'BU ' + id, description: 'Bucha', pieces: 50, status: 'open', urgent: false, finalizada: 12, ...extra });
  const board = buildOperatorBoard({ profile: 'danilo', versions, stages: [
    { key: 'usinagem', cards: [bucha('C')] }, { key: 'vulcanizacao', cards: [bucha('A', { status: 'waiting', urgent: true, waiting_location: 'Prensa' }), bucha('B', { urgent: true })] }, { key: 'recebimento', cards: [bucha('E', { urgent: true })] }, { key: 'estoque', cards: [{ kind: 'estoque', sku: 'BU Z', pieces: 900 }] }] });
  assert.equal(board.sections.length, 1);
  assert.deepEqual(board.sections[0].cards.map(item => [item.id, item.urgent, item.waiting]), [['B', 50, false], ['A', 0, true]]);
  assert.equal(board.sections[0].urgent, 50);
  assert.deepEqual(board.raws, []);
  // O que já registrou aparece só para acompanhar, sem identificação que permita registrar.
  assert.deepEqual(board.sent, [{ sku: 'BU E', number: 'OPU-E', pieces: 50 }]);
});

test('lista única: um item por linha com lotes de todas as etapas, bruto parado e em espera', () => {
  const same = { product_id: 'P', sku: 'HR P', monthly_average: 100, stage_priority: 0.5 };
  const board = buildOperatorBoard({ profile: 'codan', versions, stages: [
    { stage: 3, cards: [card('A', { ...same, stock_one_quantity: 50, ahead: 200, flow: { send: 50, hold: 30, coverage: 2.5 }, pieces: 80 })] },
    { stage: 4, cards: [card('B', { ...same, stock_one_quantity: 50, ahead: 100 }), card('C', { ...same, status: 'waiting', waiting_location: 'Mesa', pieces: 7 })] },
    { stage: 5, cards: [card('D', { ...same, flow: { send: 100, hold: 0, coverage: 0.5 } })] }] });
  // 50 em estoque: D é urgente; com D a cobertura vai a 1,5 e B segue depois; com os dois passa de 2 meses e A fica parado.
  assert.deepEqual(board.items.map(({ sku, urgent, later, parked, raw, waiting, lots }) => [sku, urgent, later, parked, raw, waiting, lots.map(lot => lot.stage)]), [['HR P', 100, 100, 50, 30, 7, [5, 4, 4, 3]]]);
});

test('lote que o quadro não classifica também aparece, no fim da fila', () => {
  const order = (id, code, extra) => ({ id, number: 'OP-' + id, sku: 'BU ' + id, description: 'Bucha', kind: 'bucha', status: 'open', remaining_quantity: 30, version: 1, completed_stage_count: 0, routing: [{ code }], ...extra });
  const orders = [order('A', 'BUC-02'), order('B', 'BUC-02'), order('C', 'BUC-04'), order('D', 'BUC-01'), order('E', 'BUC-02', { status: 'completed' }), order('F', 'PCP-05', { kind: undefined })];
  const stages = [{ key: 'vulcanizacao', cards: [{ kind: 'op', id: 'B', number: 'OP-B', sku: 'BU B', description: 'Bucha', pieces: 30, status: 'open', urgent: false }] }, { key: 'recebimento', cards: [] }];
  const board = buildOperatorBoard({ profile: 'danilo', versions, orders, stages });
  assert.deepEqual([board.sections[0].cards.map(item => [item.id, item.priority, item.version]), board.sent.map(item => item.sku)], [[['B', 1, 1], ['A', 2, 3]], ['BU C']]);
  const codan = buildOperatorBoard({ profile: 'codan', versions, orders, stages: [] });
  assert.deepEqual(codan.sections.map(section => section.cards.map(item => [item.id, item.send, item.urgent])), [[['F', 30, 0]], [], []]);
});

test('acesso restrito: sem registro válido ninguém entra e nunca vira administrador', () => {
  const row = access => effectiveAccess({ username: 'codan', role: 'admin', active: false, operator_access: access });
  assert.deepEqual((({ role, profile, active }) => [role, profile, active])(row('{"profile":"codan","enabled":true}')), ['operator', 'codan', true]);
  for (const access of ['{"profile":"codan","enabled":false}', '{"profile":"outro","enabled":true}', '{"profile":"toString","enabled":true}', '{}', 'null', 'x']) assert.deepEqual([row(access).role, row(access).active], ['operator', false]);
  // Mesmo que a conta estivesse ativa, o registro restringe.
  assert.equal(effectiveAccess({ role: 'admin', active: true, operator_access: '{"profile":"danilo","enabled":true}' }).role, 'operator');
  assert.deepEqual(effectiveAccess({ role: 'admin', active: true, operator_access: null }).role, 'admin');
  assert.equal(effectiveAccess(null), null);
  const status = auth => { let code = 200; requireAdmin({ auth }, { status(value) { code = value; return { json() {} }; } }, () => {}); return code; };
  assert.deepEqual([status({ role: 'admin' }), status({ role: 'operator' }), status(undefined)], [200, 403, 403]);
});

test('servidor: a trava de administrador vem antes de todas as rotas do sistema', async () => {
  const { readFileSync } = await import('node:fs');
  const source = readFileSync(new URL('../../server/index.js', import.meta.url), 'utf8');
  const guard = source.indexOf('app.use("/api", requireAdmin);');
  assert.ok(guard > source.indexOf('app.use("/api", ...authSystem.protectBusiness);'));
  const routes = [...source.matchAll(/app\.(?:get|use|post|put|delete)\("(\/api[^"]*)"/g)].filter(match => match.index > guard).map(match => match[1]);
  assert.ok(routes.includes('/api/catalog') && routes.includes('/api/product-foundation') && routes.includes('/api/users') && routes.includes('/api/status'));
  const before = [...source.matchAll(/app\.(?:get|use|post|put|delete)\("(\/api[^"]*)"/g)].filter(match => match.index < guard).map(match => match[1]);
  assert.deepEqual(before.filter(route => route !== '/api'), ['/api/auth', '/api/operator']);
});
