import test from 'node:test';
import assert from 'node:assert/strict';
import { mergeCosts, monthFromName, parseCostSheet } from '../../server/cost-sheet.js';
import { isPrivateStateKey } from '../../server/state-write-policy.js';
import { costSheet } from '../helpers/cost-sheet.js';

test('mês da planilha: vem da data no nome do arquivo e nunca passa do mês atual', () => {
  const month = name => monthFromName(name, '2026-12');
  assert.deepEqual(['Visao_Financeira_estoque_ 01.12.26.xlsx', 'custos 30-11-2026.xlsx', 'x_01.13.26.xlsx', 'x_01.01.27.xlsx', 'planilha.xlsx', null].map(month), ['2026-12', '2026-11', '2026-12', '2026-12', '2026-12', '2026-12']);
});

test('custos: a aba custos+Helices prevalece, o resto vem da vis>fin.ATUAL e item sem custo fica de fora', () => {
  const { items, listed, total } = parseCostSheet(costSheet({ general: [['HR HJ 014', 'HÉLICE', 2, 90], ['con  1', 'CONECTOR', 10, 4], ['HR BH 018', 'BUCHA', 1, 44], ['HR MP 173', 'ABRAÇADEIRA', 5, 0]], helices: [['HR HJ 014', 'HÉLICE', 30], ['HR BH 018', 'BUCHA', 0], ['COQUILHA 05', 'COQUILHA 05', 25]] }));
  assert.deepEqual(items, { 'HR HJ 014': { cost: 30, unit: 'PC', tab: 'helices' }, 'COQUILHA 05': { cost: 25, unit: 'PC', tab: 'helices' }, 'CON 1': { cost: 4, unit: 'PÇ', tab: 'geral' }, 'HR BH 018': { cost: 44, unit: 'PÇ', tab: 'geral' } });
  assert.deepEqual([listed.has('HR MP 173'), total], [true, 264]);
  assert.throws(() => parseCostSheet(costSheet({ drop: 'custos+Helices' })), /custos\+Helices/);
  assert.throws(() => parseCostSheet(costSheet({ general: [['A', 'A', 1, 0]] })), /nenhum custo/);
});

test('o custo do Tiny cobre só o que não está na planilha', () => {
  assert.deepEqual(mergeCosts({ A: { cost: 5, unit: 'PÇ', tab: 'geral' } }, { A: { cost: 9, unit: 'PÇ' }, B: { cost: 2, unit: 'MT' } }), { A: { cost: 5, unit: 'PÇ', source: 'geral' }, B: { cost: 2, unit: 'MT', source: 'tiny' } });
});

test('custos e dados da Diretoria não saem pelo estado geral', () => {
  assert.deepEqual(['hrn_custos_v1', 'hrn_custos_balanco_2026_12', 'hrn_diretoria_v1', 'hrn_tiny_conexao_v1', 'hrn_modelos', 'hrn_tiny_comparacao_v1'].map(isPrivateStateKey), [true, true, true, true, false, false]);
});
