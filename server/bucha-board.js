import { readBuchaAnalysis } from './bucha-analysis.js';
import { alreadyMachined, lotPieces, rootOrder, roundMeters } from './latao-stock.js';
import { BUCHA_STAGES, buchaStageOf } from './production-stages.js';

// Quadro das buchas (decisão do responsável em 22/12/2026): Aguardando matéria-prima → Usinagem → Vulcanização → Estoque,
// com Em retrabalho à parte. Somente leitura: os apontamentos continuam na OP.
const STAGE_KEYS = ['aguardando', 'usinagem', 'vulcanizacao', 'retrabalho'];
const POSITION = { aguardando: 1, usinagem: 2, vulcanizacao: 3 };
// Retrabalho volta ao roteiro: vindo da usinagem ainda passa pela vulcanização; vindo da vulcanização vai ao estoque.
const positionOf = (order, stage) => POSITION[stage] ?? (order.routing[order.completed_stage_count + 1] ? 2.5 : 3.5);

// Mesma regra do quadro de hélices: a fila de cada etapa considera o estoque e o que já está mais adiante.
const byNeed = (a, b) => (a.urgent === b.urgent ? 0 : a.urgent ? -1 : 1)
  || (a.stage_priority ?? Infinity) - (b.stage_priority ?? Infinity)
  || (a.general_priority ?? Infinity) - (b.general_priority ?? Infinity)
  || a.sku.localeCompare(b.sku, 'pt-BR') || String(a.number ?? '').localeCompare(String(b.number ?? ''), 'pt-BR');
const rank = cards => cards.sort(byNeed).map((card, index) => ({ ...card, stage_rank: index + 1 }));
const months = (pieces, consumption) => consumption ? Math.trunc(pieces / consumption * 10) / 10 : null;

export function buildBuchaBoard({ rows, latao, orders, purchases = [] }) {
  const byProduct = new Map(rows.filter(row => row.product_id).map(row => [row.product_id, row]));
  const orderById = new Map(orders.map(order => [order.id, order]));
  const active = [], unmapped = [];
  for (const order of orders) {
    if (!['open', 'waiting'].includes(order.status)) continue;
    const stage = buchaStageOf(order), row = byProduct.get(order.product_id);
    if (!stage || !row) unmapped.push({ id: order.id, number: order.number, sku: order.sku });
    else active.push({ order, stage, row, position: positionOf(order, stage) });
  }
  const cards = active.map(({ order, stage, row, position }) => {
    const ahead = active.filter(other => other.row === row && other.position > position).reduce((sum, other) => sum + other.order.remaining_quantity, 0);
    return { kind: 'op', id: order.id, number: order.number, sku: order.sku, description: row.description ?? order.description, stage, pieces: order.remaining_quantity,
      status: order.status, waiting_location: order.waiting_location ?? null, ahead, finalizada: row.finalizada, general_priority: row.priority,
      stage_priority: months(row.finalizada + ahead, row.consumption), urgent: row.critical > 0 && row.finalizada + ahead < row.critical,
      next_stage: order.routing[order.completed_stage_count + 1]?.name ?? 'Estoque' };
  });
  const columns = Object.fromEntries(STAGE_KEYS.map(stage => [stage, rank(cards.filter(card => card.stage === stage))]));

  // Latão livre = estoque − o que as OPs já iniciadas ainda vão baixar ao finalizar. Distribuído na ordem da fila.
  const free = new Map(latao.map(entry => [entry.diameter, entry.stock_m])), incoming = new Map(latao.map(entry => [entry.diameter, entry.on_order_m]));
  const skuOf = new Map(latao.map(entry => [entry.diameter, entry.sku]));
  for (const { order, stage, row } of active) {
    if (stage === 'aguardando' || alreadyMachined(rootOrder(order, orderById))) continue;
    for (const piece of row.latao ?? []) if (free.get(piece.diameter) !== null) free.set(piece.diameter, free.get(piece.diameter) - lotPieces(order) * piece.per_piece_mm / 1000);
  }
  // Falta das OPs já iniciadas consome primeiro o que está em pedido.
  for (const [diameter, meters] of free) if (meters !== null && meters < 0) { incoming.set(diameter, Math.max(0, incoming.get(diameter) + meters)); free.set(diameter, 0); }
  for (const card of columns.aguardando) {
    const pieces = active.find(entry => entry.order.id === card.id).row.latao ?? [];
    card.materials = pieces.map(piece => {
      const need = roundMeters(card.pieces * piece.per_piece_mm / 1000), stock = free.get(piece.diameter) ?? null;
      const material = { diameter: piece.diameter, sku: skuOf.get(piece.diameter) ?? null, need_m: need, missing_m: 0 };
      if (stock !== null && roundMeters(stock) >= need) { free.set(piece.diameter, stock - need); return { ...material, status: 'DISPONIVEL' }; }
      const missing = roundMeters(need - Math.max(0, stock ?? 0)), ordered = incoming.get(piece.diameter) ?? 0;
      if (roundMeters(ordered) >= missing) {
        if (stock > 0) free.set(piece.diameter, 0);
        incoming.set(piece.diameter, ordered - missing);
        return { ...material, missing_m: missing, status: 'COMPRADO' };
      }
      if (stock === null) return { ...material, status: 'INFORMAR' };
      if (stock > 0) free.set(piece.diameter, 0);
      incoming.set(piece.diameter, 0);
      return { ...material, missing_m: roundMeters(missing - ordered), status: 'COMPRAR' };
    });
  }

  const stock = rank(rows.filter(row => row.registered).map(row => ({ kind: 'estoque', id: null, number: null, sku: row.code, description: row.description, stage: 'estoque',
    pieces: row.finalizada, status: null, consumption: row.consumption, general_priority: row.priority, stage_priority: row.coverage,
    urgent: row.critical > 0 && row.finalizada < row.critical })));
  const column = (key, name, list) => ({ key, name, cards: list, lots: list.length, pieces: list.reduce((sum, card) => sum + card.pieces, 0) });
  return {
    stages: [...['aguardando', 'usinagem', 'vulcanizacao'].map(key => column(key, BUCHA_STAGES[key].name, columns[key])), column('estoque', 'Estoque', stock),
      column('retrabalho', BUCHA_STAGES.retrabalho.name, columns.retrabalho)],
    purchases: purchases.flatMap(order => order.lines.map(line => ({ id: order.id, number: order.number, created_at: order.created_at, supplier: order.supplier?.name ?? null, status: order.status,
      sku: line.sku, description: line.description, pending_m: roundMeters(line.quantity - line.received_quantity), ordered_m: line.quantity, bar_note: line.bar_note,
      buchas: (line.buchas ?? []).map(item => item.code) })).filter(line => line.pending_m > 0)),
    unmapped
  };
}

export async function getBuchaBoard() {
  const { analysis, orders, purchases } = await readBuchaAnalysis();
  return { ...buildBuchaBoard({ rows: analysis.rows, latao: analysis.latao, orders, purchases }), planilha: analysis.planilha, generatedAt: new Date().toISOString() };
}
