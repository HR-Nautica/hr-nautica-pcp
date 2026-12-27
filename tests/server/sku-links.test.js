import test from 'node:test';
import assert from 'node:assert/strict';
import { followHelices, linkBrutos, readSkuNames, renameHelices } from '../../server/sku-links.js';
import { outsideTiny } from '../../server/tiny-position.js';

const names = rows => readSkuNames({ query: async () => ({ rows }) }, ['x']);

test('planilha segue o cadastro: SKU trocado, inativo e nunca cadastrado', async () => {
  const found = await names([{ asked: 'HR A', sku: 'HR A2', status: 'active' }, { asked: 'HR I', sku: 'HR I', status: 'inactive' }, { asked: 'HR V', sku: 'HR V2', status: 'inactive' }, { asked: 'HR B', sku: 'HR B', status: 'active' }]);
  const line = (sku, average) => ({ sku, bruto_code: 'NR 10', monthly_average: average });
  assert.deepEqual(followHelices(found, [line('hr a', 10), line('HR I', 20), line('HR V', 30), line('HR B', 40), line('HR Z', 50)]).map(item => [item.sku, item.monthly_average]), [['HR A2', 10], ['HR B', 40], ['HR Z', 50]]);
  // A planilha já traz o SKU novo: a linha antiga não soma de novo.
  assert.deepEqual(followHelices(found, [line('HR A', 10), line('HR A2', 12)]).map(item => [item.sku, item.monthly_average]), [['HR A2', 12]]);
  // Hélice inativa com OP em andamento ainda baixa a bucha dela, uma vez só.
  assert.deepEqual(renameHelices(found, [line('HR A', 1), line('HR A2', 1), line('HR I', 1)]).map(item => item.sku), ['HR A2', 'HR I']);
});

test('um bruto por hélice: cadastro, depois planilha, depois carga inicial', () => {
  const item = (sku, ...raws) => ({ primary_sku: sku, raw_products: raws.map(raw => ({ id: raw, sku: raw })) });
  const { links, conflicts } = linkBrutos({
    items: [item('HR A', 'COQUILHA 05'), item('HR B', 'INATIVO'), item('HR C'), item('HR D', 'NR 10')],
    sheet: [{ sku: 'HR A', bruto_code: 'COQUILHA 04' }, { sku: 'HR B', bruto_code: 'NR 02' }, { sku: 'HR D', bruto_code: 'NR 10' }],
    initial: { 'COQUILHA 03': ['HR A', 'HR B', 'HR C'] }, activeBrutos: new Set(['COQUILHA 05', 'NR 10'])
  });
  assert.deepEqual(links, { 'NR 02': ['HR B'], 'COQUILHA 03': ['HR C'] });
  assert.deepEqual(conflicts, [{ sku: 'HR A', catalog: ['COQUILHA 05'], sheet: 'COQUILHA 04' }]);
});

test('fora do Tiny: pronta depois da posição ou confirmada na última atualização', () => {
  const at = '2026-12-22T12:00:00.000Z', first = '2026-12-22T20:00:00.000Z', next = '2026-12-23T20:00:00.000Z';
  assert.equal(outsideTiny({ at: first }, at), true);
  assert.equal(outsideTiny({ at }, first), false);
  assert.equal(outsideTiny({ at, not_in_tiny_at: first }, new Date(first)), true);
  assert.equal(outsideTiny({ at, not_in_tiny_at: first }, next), false);
  assert.equal(outsideTiny({ at: next, in_tiny: true }, at), false);
  for (const position of [null, undefined]) assert.equal(outsideTiny({ at }, position), false);
});
