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
export const PAINT_STAGE = 6;
// Embuchamento: a etapa em que a hélice usa a bucha.
export const BUSHING_STAGE = 7;
// Desde quando o lote está parado. Lote em espera nasce de um apontamento (abertura = início da espera) e, liberado, não volta a esperar.
export const waitingSince = order => order.status === 'waiting' ? order.created_at ?? null : null;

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

// OP de bucha (decisão do responsável em 22/12/2026): Aguardando matéria-prima → Usinagem → Vulcanização → Estoque.
// Estoque é o saldo físico (Finalizada): apontar a última etapa credita as aprovadas.
// Retrabalho não é etapa obrigatória: só as peças com problema viram um lote à parte, que depois segue o roteiro.
export const BUCHA_STAGES = Object.freeze({
  aguardando: { code: 'BUC-00', name: 'Aguardando matéria-prima' },
  usinagem: { code: 'BUC-01', name: 'Usinagem' },
  vulcanizacao: { code: 'BUC-02', name: 'Vulcanização' },
  retrabalho: { code: 'BUC-03', name: 'Em retrabalho' },
  recebimento: { code: 'BUC-04', name: 'Aguardando recebimento' }
});
const buchaSteps = stages => stages.map((stage, index) => ({ id: null, ...BUCHA_STAGES[stage], sequence: index + 1, instructions: null }));
const resequence = routing => routing.map((item, index) => ({ ...item, sequence: index + 1 }));
export const buchaRouting = () => buchaSteps(['aguardando', 'usinagem', 'vulcanizacao']);
// Roteiro com um retrabalho encaixado logo após a etapa em que o problema apareceu.
export const withRework = (routing, stageIndex) => resequence([...routing.slice(0, stageIndex + 1), ...buchaSteps(['retrabalho']), ...routing.slice(stageIndex + 1)]);
// Vulcanização registrada pelo fornecedor (decisão do responsável em 23/12/2026): as peças só entram no estoque
// quando a HR confirma o recebimento. Registrada pela própria HR, continua entrando direto.
export const withReceipt = routing => resequence([...routing, ...buchaSteps(['recebimento'])]);
export const withWaitingMaterial = routing => resequence([...buchaSteps(['aguardando']), ...routing]);
export function buchaStageOf(order) {
  if (!['open', 'waiting'].includes(order.status)) return null;
  const code = order.routing?.[order.completed_stage_count]?.code;
  return Object.keys(BUCHA_STAGES).find(stage => BUCHA_STAGES[stage].code === code) ?? null;
}
// OPs abertas até 22/12/2026 terminavam em "Em retrabalho" obrigatório: quem ainda não chegou lá passa a terminar na Vulcanização.
export function currentBuchaOrder(order) {
  if (order.kind !== 'bucha' || !['open', 'waiting'].includes(order.status)) return order;
  const last = order.routing.length - 1;
  return order.routing[last]?.code === BUCHA_STAGES.retrabalho.code && order.completed_stage_count < last ? { ...order, routing: order.routing.slice(0, last) } : order;
}
