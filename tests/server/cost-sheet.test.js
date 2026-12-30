import test from 'node:test';
import assert from 'node:assert/strict';
import { mergeCosts, monthFromName, parseCostSheet, rawCost } from '../../server/cost-sheet.js';
import { isPrivateStateKey } from '../../server/state-write-policy.js';
import { costSheet } from '../helpers/cost-sheet.js';

test('mês da planilha: vem da data no nome do arquivo e nunca passa do mês atual', () => {
  const month = name => monthFromName(name, '2026-12');
  assert.deepEqual(['Visao_Financeira_estoque_ 01.12.26.xlsx', 'custos 30-11-2026.xlsx', 'x_01.13.26.xlsx', 'x_01.01.27.xlsx', 'planilha.xlsx', null].map(month), ['2026-12', '2026-11', '2026-12', '2026-12', '2026-12', '2026-12']);
});

test('custos: hélice pronta usa a vis>fin.ATUAL e guarda o do bruto à parte; bucha usa a custos+Helices; coquilha não vem da planilha', () => {
  const { items, raw, listed, total } = parseCostSheet(costSheet({ general: [['HR HJ 014', 'HÉLICE', 2, 90], ['con  1', 'CONECTOR', 10, 4], ['HR BH 018', 'BUCHA', 1, 44], ['HR BH 001', 'BUCHA', 0, 26], ['HR MP 173', 'ABRAÇADEIRA', 5, 0]], helices: [['HR HJ 014', 'HÉLICE J/E', 30], ['HR HM 804', 'HÉLICE MERCURY', 40], ['HR HY 912', 'HÉLICE YAMAHA INOX SPEED', 800], ['HR BH 001', 'BUCHA PARA HÉLICE', 13], ['HR BH 018', 'BUCHA', 0], ['COQUILHA 05', 'COQUILHA 05', 25]] }));
  assert.deepEqual(items, { 'HR HJ 014': { cost: 90, unit: 'PÇ', tab: 'geral' }, 'HR BH 001': { cost: 13, unit: 'PC', tab: 'helices' }, 'HR HY 912': { cost: 800, unit: 'PC', tab: 'helices' }, 'CON 1': { cost: 4, unit: 'PÇ', tab: 'geral' }, 'HR BH 018': { cost: 44, unit: 'PÇ', tab: 'geral' } });
  // Hélice que só tem o custo do bruto não usa esse valor como se estivesse pronta.
  assert.deepEqual([raw, listed.has('HR HM 804')], [{ 'HR HJ 014': 30, 'HR HM 804': 40 }, true]);
  assert.deepEqual([listed.has('HR MP 173'), total], [true, 264]);
  assert.throws(() => parseCostSheet(costSheet({ drop: 'custos+Helices' })), /custos\+Helices/);
  assert.throws(() => parseCostSheet(costSheet({ general: [['A', 'A', 1, 0]] })), /nenhum custo/);
});

test('item com estoque negativo usa o custo da aba Visão Financeira do Estoque, sem mudar os outros nem o total', () => {
  const { items, total } = parseCostSheet(costSheet({ general: [['A', 'A', 2, 10]], helices: [['B', 'B', 3]], stock: [['A', 'A', 2, 99], ['B', 'B', -1, 99], ['NEG', 'NEGATIVO', -5, 7]] }));
  assert.deepEqual([items.A.cost, items.B.cost, items.NEG, total], [10, 3, { cost: 7, unit: 'PÇ', tab: 'estoque' }, 20]);
});

test('o custo do Tiny cobre só o que não está na planilha', () => {
  assert.deepEqual(mergeCosts({ items: { A: { cost: 5, unit: 'PÇ', tab: 'geral' } } }, { A: { cost: 9, unit: 'PÇ' }, B: { cost: 2, unit: 'MT' } }), { A: { cost: 5, unit: 'PÇ', source: 'geral' }, B: { cost: 2, unit: 'MT', source: 'tiny' } });
});

test('coquilha: alumínio pago × peso; NR usa a linha da planilha e inox não tem bruto', () => {
  const weights = { 'COQUILHA 22': 3, 'COQUILHA 23': null, INJETADA: 0.5 }, current = mergeCosts({ items: {}, aluminum: 10 }, { A: { cost: 1, unit: 'PÇ' } }, weights);
  assert.deepEqual([current['COQUILHA 22'], current.INJETADA.cost, mergeCosts({ items: {} }, {}, weights)['COQUILHA 22']], [{ cost: 30, unit: 'PÇ', source: 'aluminio' }, 5, undefined]);
  const raw = (description, brutos) => rawCost({ sku: 'H', description, brutos, raw: { H: 77 }, current, weights });
  assert.deepEqual(raw('HÉLICE YAMAHA', ['COQUILHA 22']), { raw: 30, rawFrom: 'COQUILHA 22 · 3 kg' });
  assert.deepEqual(raw('HÉLICE YAMAHA', ['COQUILHA 23']), { raw: null, rawFrom: 'COQUILHA 23 sem peso' });
  assert.deepEqual(raw('HÉLICE SUZUKI', ['NR 22']), { raw: 77, rawFrom: 'NR 22 · comprado' });
  assert.equal(raw('HÉLICE MERCURY INOX', ['NR 22']).raw, null);
  assert.equal(raw('BUCHA PARA HÉLICE', []).raw, null);
});

test('custos e dados da Diretoria não saem pelo estado geral', () => {
  assert.deepEqual(['hrn_custos_v1', 'hrn_custos_balanco_2026_12', 'hrn_diretoria_v1', 'hrn_tiny_conexao_v1', 'hrn_modelos', 'hrn_tiny_comparacao_v1'].map(isPrivateStateKey), [true, true, true, true, false, false]);
});
