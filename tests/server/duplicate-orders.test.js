import test from 'node:test';
import assert from 'node:assert/strict';
import { refuseIfOpenedAfter, requireSeenAt } from '../../server/open-guard.js';
import { attachHeliceOrders } from '../../server/helice-order-store.js';
import { calculateHeliceCoverage } from '../../server/helice-coverage.js';
import { exportedAt } from '../../server/tiny-stock-sync.js';
import { buildSupplyRows } from '../../server/supply-analysis.js';

const POSITION = '2026-12-22T20:00:00.000Z', AFTER = '2026-12-23T12:00:00.000Z', BEFORE = '2026-12-22T12:00:00.000Z';

test('segunda abertura depois que a tela foi lida é recusada; anterior e outra tela recarregada passam', () => {
  const opened = [{ number: 'OPB-000001', sku: 'COQUILHA 02', quantity: 1500, by: 'ana', at: AFTER }];
  assert.throws(() => refuseIfOpenedAfter(POSITION, opened), error => error.code === 'ALREADY_OPENED' && error.status === 409 && /COQUILHA 02: ana já gerou OPB-000001 de 1\.500/.test(error.message));
  assert.throws(() => refuseIfOpenedAfter(AFTER, opened), { code: 'ALREADY_OPENED' });
  refuseIfOpenedAfter('2026-12-23T12:00:00.001Z', opened);
  refuseIfOpenedAfter(POSITION, [{ ...opened[0], at: undefined }]);
  for (const seenAt of [undefined, null, '', 'ontem', 5]) assert.throws(() => requireSeenAt({ seenAt }), { code: 'SEEN_REQUIRED' });
  assert.equal(requireSeenAt({ seenAt: AFTER }).seenAt, AFTER);
});

async function coverage(orders, position = POSITION) {
  const client = { query: async sql => ({ rows: sql.includes('hrn_helice_order_v1') ? orders.map((order, index) => ({ value: { id: String(index), number: 'OPH-' + index, product_id: 'h', ...order } })) : [{ product_id: 'h', source_position_at: position && new Date(position) }] }) };
  const [item] = await attachHeliceOrders(client, [{ id: 'h', physical_quantity: 20, expected_outgoing_quantity: 70 }]);
  const row = calculateHeliceCoverage({ ...item, monthly_average: 100 });
  assert.equal(item.stock_one_quantity, row.stock_one_quantity); assert.equal(item.virtual_quantity ?? row.virtual_quantity, row.virtual_quantity);
  return [row.stock_one_quantity, row.incoming_quantity, row.virtual_quantity, row.suggested_op];
}
test('hélice: lote em espera continua contando como produção', async () => {
  assert.deepEqual(await coverage([{ status: 'open', remaining_quantity: 150 }, { status: 'waiting', remaining_quantity: 200 }]), [-50, 350, 300, 0]);
  assert.deepEqual(await coverage([]), [-50, null, -50, 350]);
});
test('hélice finalizada conta no estoque livre até a próxima posição do Tiny', async () => {
  const done = { status: 'completed', remaining_quantity: 0, finished_quantity: 350, finished_at: AFTER };
  assert.deepEqual(await coverage([done]), [300, null, 300, 0]);
  assert.deepEqual(await coverage([{ ...done, finished_at: BEFORE }]), [-50, null, -50, 350]);
  assert.deepEqual(await coverage([{ ...done, in_tiny: true }, { ...done, status: 'cancelled' }, { ...done, kind: 'bruto' }]), [-50, null, -50, 350]);
  assert.deepEqual(await coverage([done], null), [-50, null, -50, 350]);
  assert.deepEqual(await coverage([{ ...done, finished_at: BEFORE, not_in_tiny_at: POSITION }]), [300, null, 300, 0]);
});

test('posição do Tiny: hora da exportação no nome do arquivo', () => {
  const now = new Date('2026-12-23T00:00:00Z');
  assert.equal(exportedAt('necessidade-compra_22-12-2026-17-14-04.xlsx', now), '2026-12-22T20:14:04.000Z');
  assert.equal(exportedAt('necessidade-compra_22-12-2026-17-14-04 (1).xlsx', now), '2026-12-22T20:14:04.000Z');
  // Arquivo renomeado: vale a data em qualquer lugar do nome, igual à tela.
  assert.equal(exportedAt('estoque 22-12-2026-17-14-04.xlsx', now), '2026-12-22T20:14:04.000Z');
  for (const name of ['tiny.xlsx', '', null, 'x_24-12-2026-10-00-00.xlsx', 'x_45-13-2026-10-00-00.xlsx']) assert.equal(exportedAt(name, now), null);
});

test('suprimento recebido não volta para a sugestão antes do Tiny; kit espera todas as peças', () => {
  const plan = sku => ({ sku, description: sku, unit: 'PÇ', responsible: 'SHEILA' }), item = (sku, physical, sold) => ({ id: sku, primary_sku: sku, description: sku, unit: 'UN', physical_quantity: physical, expected_outgoing_quantity: sold, source_position_at: POSITION });
  const program = { target_months: 3, items: [plan('MANG'), plan('KIT')], averages: { MANG: 57.2, KIT: 50 }, kits: { KIT: [{ sku: 'A', per_kit: 1 }, { sku: 'B', per_kit: 1 }] } };
  const got = (sku, quantity, extra) => ({ type: 'recebido', sku, kit: null, quantity, left: 0, at: AFTER, ...extra });
  const run = (history, lines = []) => Object.fromEntries(buildSupplyRows([item('MANG', 50, 140), item('KIT', 50, 0)], { program, lines, history }).map(row => [row.sku, [row.free, row.awaiting, row.on_order, row.suggested]]));
  assert.deepEqual(run([]).MANG, [-90, 0, 0, 262]);
  assert.deepEqual(run([got('MANG', 303)]).MANG, [213, 303, 0, 0]);
  for (const extra of [{ at: BEFORE }, { in_tiny: true }, { type: 'cancelado' }, { at: undefined }]) assert.deepEqual(run([got('MANG', 303, extra)]).MANG, [-90, 0, 0, 262]);
  const line = (sku, pending) => ({ sku, kit: 'KIT', pending, stock_used: 0 });
  assert.deepEqual(run([got('A', 90, { kit: 'KIT', left: 10 })], [line('A', 10), line('B', 100)]).KIT, [50, 0, 100, 0]);
  assert.deepEqual(run([got('A', 80, { kit: 'KIT', stock_used: 20 })], [line('B', 100)]).KIT, [50, 0, 100, 0]);
});
