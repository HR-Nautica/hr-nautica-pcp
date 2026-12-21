// Etapas oficiais do PCP de hélices (sequência única definida pelo responsável em 21/12/2026).
// "Finalizado" não é uma operação: é a conclusão do lote após a gravação.
export const PRODUCTION_STAGES = Object.freeze([
  'Produzindo fundido', 'Polimento', 'Estoque bruto (CODAN)', 'CODAN usinagem', 'Estoque usinado',
  'Pintura', 'Embuchamento', 'Gravação', 'Finalizado'
]);
export const FINISHED_STAGE = PRODUCTION_STAGES.length;
// OP de bruto (coquilha): fundição e polimento; concluir o polimento credita o estoque do bruto (etapa 3).
export const BRUTO_LAST_STAGE = 2;
// OP de hélice usinada: o bruto sai do estoque na abertura e o lote começa na usinagem (etapa 4).
export const HELICE_FIRST_STAGE = 4;

const stageCode = number => `PCP-${String(number).padStart(2, '0')}`;
const step = number => ({ id: null, sequence: number, code: stageCode(number), name: PRODUCTION_STAGES[number - 1], instructions: null });

// Roteiro padrão das hélices: operações 1 a 8 (sequências iguais ao número da etapa).
export function standardRouting() {
  return Array.from({ length: FINISHED_STAGE - 1 }, (_, index) => step(index + 1));
}
export function brutoRouting() {
  return Array.from({ length: BRUTO_LAST_STAGE }, (_, index) => step(index + 1));
}

// Modelos de bruto de produção própria (aba BRUTO da planilha PCP; lista confirmada pelo responsável em 21/12/2026).
// Códigos "nr" são brutos de fornecedor e não entram na análise de produção de bruto.
export const BRUTO_MODEL_CODES = Object.freeze([
  ...Array.from({ length: 22 }, (_, index) => `COQUILHA ${String(index + 2).padStart(2, '0')}`),
  'INJETADA'
]);

// OP de bucha (decisão do responsável em 21/12/2026): Usinagem → Vulcanização → Em retrabalho → Finalizada.
// Finalizada é o estoque físico: apontar "Em retrabalho" credita as aprovadas no saldo da bucha.
export const BUCHA_STAGES = Object.freeze(['Usinagem', 'Vulcanização', 'Em retrabalho']);
export function buchaRouting() {
  return BUCHA_STAGES.map((name, index) => ({ id: null, sequence: index + 1, code: `BUC-${String(index + 1).padStart(2, '0')}`, name, instructions: null }));
}
