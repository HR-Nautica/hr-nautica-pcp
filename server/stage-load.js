import { FINISHED_STAGE, HELICE_FIRST_STAGE, PAINT_STAGE, PRODUCTION_STAGES } from './production-stages.js';

// Carga por etapa e lotes que podem esperar (auditoria de 27/12/2026, item 10). Só leitura: não muda OP, prioridade nem sugestão.
// A lista segue o Quadro (M9 e A10): no Estoque bruto e no Estoque usinado só espera o que ele manda segurar; da Pintura em diante o lote
// já foi enviado e segue; lote em espera está parado e não conta como peça a caminho.
const round = value => Math.round(value * 100) / 100;
// Sobra menor que uma dezena é o arredondamento do Colocar OP, não excesso.
const LEAST_SURPLUS = 10;
export const NEW_ORDER_STAGES = Object.freeze(Array.from({ length: FINISHED_STAGE - HELICE_FIRST_STAGE }, (_, index) => HELICE_FIRST_STAGE + index));

// `cards`: cartões das etapas 1 a 8; `paths`: etapas que faltam a cada lote, por id; `stages`: capacidade por etapa.
export function buildStageLoad({ cards, paths, stages, items }) {
  const lots = cards.filter(card => card.kind !== 'bruto_stock'), byId = new Map(items.map(item => [item.id, item])), waiting = [], spare = new Map();
  const helices = new Map();
  for (const card of lots) if (card.kind === 'helice' && card.status !== 'waiting') helices.set(card.product_id, [...(helices.get(card.product_id) ?? []), card]);
  for (const [id, list] of helices) {
    const item = byId.get(id), monthly = item?.monthly_average ?? null, stock = item?.stock_one_quantity ?? null, months = item?.production_months ?? null;
    if (monthly === null || stock === null || months === null) continue;
    // A conta do Colocar OP ao contrário: estoque livre + em produção − média × meses.
    const virtual = stock + list.reduce((sum, card) => sum + card.pieces, 0);
    let left = Math.floor(virtual - monthly * months + 1e-6);
    if (left < LEAST_SURPLUS) continue;
    // Espera primeiro o lote mais atrasado no roteiro; na mesma etapa, o último da fila.
    for (const card of list.filter(card => card.stage < PAINT_STAGE).sort((a, b) => a.stage - b.stage || b.stage_rank - a.stage_rank)) {
      const pieces = Math.min(card.flow?.hold ?? card.pieces, left);
      if (!(pieces > 0)) continue;
      left -= pieces;
      spare.set(card.id, pieces);
      waiting.push({ id: card.id, number: card.number, sku: card.sku, description: card.description, product_id: id, stage: card.stage, pieces: card.pieces, can_wait: pieces,
        monthly_average: monthly, coverage_months: monthly > 0 ? round(virtual / monthly) : null, target_months: months });
    }
  }
  // Quem tem cobertura maior espera mais; sem venda vem primeiro.
  waiting.sort((a, b) => (b.coverage_months ?? Infinity) - (a.coverage_months ?? Infinity) || b.can_wait - a.can_wait || a.sku.localeCompare(b.sku, 'pt-BR') || a.stage - b.stage);
  return {
    stages: Object.entries(stages).map(([key, { monthly }]) => {
      const stage = Number(key), here = lots.filter(card => (paths.get(card.id) ?? [card.stage]).includes(stage));
      const pieces = here.reduce((sum, card) => sum + card.pieces, 0), canWait = here.reduce((sum, card) => sum + (spare.get(card.id) ?? 0), 0);
      return { stage, name: PRODUCTION_STAGES[stage - 1], monthly, pieces, can_wait: canWait };
    }),
    waiting
  };
}
