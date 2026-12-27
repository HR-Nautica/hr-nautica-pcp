import { barsToBuy, readBuchaAnalysis } from './bucha-analysis.js';
import { roundMeters } from './latao-stock.js';
import { BUCHA_STAGES, buchaStageOf, waitingSince } from './production-stages.js';

// Quadro das buchas (decisão do responsável em 22/12/2026): Aguardando matéria-prima → Usinagem → Vulcanização → Estoque,
// com Em retrabalho à parte. O que o fornecedor registra como vulcanizado passa por Aguardando recebimento antes do Estoque. Somente leitura: os apontamentos continuam na OP.
const STAGE_KEYS = ['aguardando', 'usinagem', 'vulcanizacao', 'recebimento', 'retrabalho'];
const POSITION = { aguardando: 1, usinagem: 2, vulcanizacao: 3, recebimento: 4 };
// Retrabalho volta ao roteiro: vindo da usinagem ainda passa pela vulcanização; vindo da vulcanização vai ao estoque.
const positionOf = (order, stage) => POSITION[stage] ?? (order.routing[order.completed_stage_count + 1] ? 2.5 : 3.5);

// Mesma regra do quadro de hélices: a fila de cada etapa considera o estoque e o que já está mais adiante, sem os lotes em espera.
const byNeed = (a, b) => (a.urgent === b.urgent ? 0 : a.urgent ? -1 : 1)
  || (a.stage_priority ?? Infinity) - (b.stage_priority ?? Infinity)
  || (a.general_priority ?? Infinity) - (b.general_priority ?? Infinity)
  || a.sku.localeCompare(b.sku, 'pt-BR') || String(a.number ?? '').localeCompare(String(b.number ?? ''), 'pt-BR');
const rank = cards => cards.sort(byNeed).map((card, index) => ({ ...card, stage_rank: index + 1 }));
const months = (pieces, consumption) => consumption ? Math.trunc(pieces / consumption * 10) / 10 : null;

export function buildBuchaBoard({ rows, latao, orders, purchases = [], barMeters = 3 }) {
  const byProduct = new Map(rows.filter(row => row.product_id).map(row => [row.product_id, row]));
  const active = [], unmapped = [];
  for (const order of orders) {
    if (!['open', 'waiting'].includes(order.status)) continue;
    const stage = buchaStageOf(order), row = byProduct.get(order.product_id);
    if (!stage || !row) unmapped.push({ id: order.id, number: order.number, sku: order.sku });
    else active.push({ order, stage, row, position: positionOf(order, stage) });
  }
  const cards = active.map(({ order, stage, row, position }) => {
    const ahead = active.filter(other => other.row === row && other.position > position && other.order.status === 'open').reduce((sum, other) => sum + other.order.remaining_quantity, 0);
    return { kind: 'op', id: order.id, number: order.number, sku: order.sku, description: row.description ?? order.description, stage, pieces: order.remaining_quantity,
      status: order.status, waiting_location: order.waiting_location ?? null, waiting_since: waitingSince(order), ahead, finalizada: row.finalizada, general_priority: row.priority,
      stage_priority: months(row.finalizada + ahead, row.consumption), urgent: row.critical > 0 && row.finalizada + ahead < row.critical,
      next_stage: order.routing[order.completed_stage_count + 1]?.name ?? 'Estoque' };
  });
  const columns = Object.fromEntries(STAGE_KEYS.map(stage => [stage, rank(cards.filter(card => card.stage === stage))]));

  // Latão na ordem da fila, pela mesma conta em barras inteiras da Análise de Buchas (auditoria de 27/12/2026, M3): os metros podem
  // bastar e as peças não caberem. Primeiro os cortes das OPs em Usinagem, que ainda vão baixar o latão; depois os de quem aguarda.
  const bars = new Map(latao.map(entry => [entry.diameter, { sku: entry.sku, stock: entry.stock_m, incoming: entry.on_order_m, cuts: [] }]));
  const barsShort = (cuts, meters) => Math.max(0, barsToBuy(cuts, meters, barMeters), Math.ceil(roundMeters((cuts.reduce((sum, cut) => sum + cut.pieces * cut.mm / 1000, 0) - meters) / barMeters)));
  for (const { order, stage, row } of active) {
    if (stage !== 'usinagem') continue;
    for (const piece of row.latao ?? []) if ((bars.get(piece.diameter)?.stock ?? null) !== null) bars.get(piece.diameter).cuts.push({ mm: piece.per_piece_mm, pieces: order.remaining_quantity });
  }
  for (const card of columns.aguardando) {
    const pieces = active.find(entry => entry.order.id === card.id).row.latao ?? [];
    card.materials = pieces.map(piece => {
      const { sku, stock, incoming, cuts } = bars.get(piece.diameter) ?? { sku: null, stock: null, incoming: 0, cuts: [] };
      const material = { diameter: piece.diameter, sku, need_m: roundMeters(card.pieces * piece.per_piece_mm / 1000), missing_m: 0 };
      const all = Math.max(0, stock ?? 0) + incoming, before = barsShort(cuts, all);
      cuts.push({ mm: piece.per_piece_mm, pieces: card.pieces });
      if (stock !== null && !barsShort(cuts, stock)) return { ...material, status: 'DISPONIVEL' };
      const after = barsShort(cuts, all);
      if (!after) return { ...material, missing_m: roundMeters(barsShort(cuts, stock ?? 0) * barMeters), status: 'COMPRADO' };
      if (stock === null) return { ...material, status: 'INFORMAR' };
      // Zero: cabe na sobra das barras que a OP anterior já pede para comprar.
      return { ...material, missing_m: roundMeters(Math.max(0, after - before) * barMeters), status: 'COMPRAR' };
    });
  }

  const stock = rank(rows.filter(row => row.registered).map(row => ({ kind: 'estoque', id: null, number: null, sku: row.code, description: row.description, stage: 'estoque',
    pieces: row.finalizada, status: null, consumption: row.consumption, general_priority: row.priority, stage_priority: row.coverage,
    urgent: row.critical > 0 && row.finalizada < row.critical })));
  const column = (key, name, list) => ({ key, name, cards: list, lots: list.length, pieces: list.reduce((sum, card) => sum + card.pieces, 0) });
  return {
    stages: [...['aguardando', 'usinagem', 'vulcanizacao', 'recebimento'].map(key => column(key, BUCHA_STAGES[key].name, columns[key])), column('estoque', 'Estoque', stock),
      column('retrabalho', BUCHA_STAGES.retrabalho.name, columns.retrabalho)],
    purchases: purchases.flatMap(order => order.lines.map(line => ({ id: order.id, number: order.number, created_at: order.created_at, supplier: order.supplier?.name ?? null, status: order.status,
      sku: line.sku, description: line.description, pending_m: roundMeters(line.quantity - line.received_quantity), ordered_m: line.quantity, bar_note: line.bar_note,
      buchas: (line.buchas ?? []).map(item => item.code) })).filter(line => line.pending_m > 0)),
    unmapped
  };
}

export async function getBuchaBoard() {
  const { analysis, orders, purchases } = await readBuchaAnalysis();
  return { ...buildBuchaBoard({ rows: analysis.rows, latao: analysis.latao, orders, purchases, barMeters: analysis.parameters.barMeters }), planilha: analysis.planilha, generatedAt: new Date().toISOString() };
}
