import test from 'node:test';
import assert from 'node:assert/strict';
import { buildLigaPlan, LIGA_DEFAULT_WEIGHTS } from '../../server/liga-stock.js';

const row = (sku, casting, need, extra) => ({ sku, casting, need, own_production: true, registered: true, issue: null, product_id: sku, ...extra });
const liga = (balance_kg, weights = LIGA_DEFAULT_WEIGHTS) => ({ balance_kg, weights, movements: [], version: 0, weightsVersion: 0 });

test('consumo das OPs abertas da PCP_18.12.26 igual ao da planilha', () => {
  const open = { '12': 200, '11': 200, '18': 200, '13': 200, '19': 200, '08': 200, '04': 253, '15': 136, '06': 200, '14': 200, '07': 85, '21': 214, 20: 240 };
  const plan = buildLigaPlan({ rows: Object.entries(open).map(([code, pieces]) => row('COQUILHA ' + code, pieces, 0)), liga: liga(2500) });
  assert.equal(plan.production_kg, 3087.42);
  assert.deepEqual([plan.after_production_kg, plan.buy_now_kg, plan.buy_kg], [-587.42, 587.42, 587.42]);
});

test('produção e OPs a abrir separadas; compra é só o que falta; NR fica fora', () => {
  const rows = [row('COQUILHA 03', 100, 200), row('INJETADA', 0, 1000), row('NR 45', 0, 500, { own_production: false })];
  const plan = buildLigaPlan({ rows, liga: liga(500) });
  assert.deepEqual([plan.production_kg, plan.planned_kg, plan.after_production_kg, plan.buy_now_kg, plan.buy_kg], [77.2, 911.4, 422.8, 0, 488.6]);
  assert.deepEqual(plan.items.map(item => item.sku), ['COQUILHA 03', 'INJETADA']);
  assert.equal(buildLigaPlan({ rows, liga: liga(5000) }).buy_kg, 0);
});

test('estoque não informado e bruto sem peso não viram zero', () => {
  const plan = buildLigaPlan({ rows: [row('COQUILHA 23', 50, 100), row('COQUILHA 02', 10, null)], liga: liga(null) });
  assert.deepEqual([plan.stock_kg, plan.after_production_kg, plan.buy_now_kg, plan.buy_kg, plan.production_kg], [null, null, null, null, 7.62]);
  assert.deepEqual(plan.without_weight, ['COQUILHA 23']);
  assert.equal(plan.items.find(item => item.sku === 'COQUILHA 23').need_kg, null);
});
