import { withConnection } from './database.js';
import { CatalogError } from './product-catalog.js';
import { readHeliceOrders } from './helice-order-store.js';
import { boardStageOf, getProductionBoard } from './production-board.js';
import { getBuchaBoard } from './bucha-board.js';
import { buchaStageOf, waitingSince } from './production-stages.js';
import { FLOW_RULE, flowPlan } from './stage-flow.js';
import { executeHeliceOrder } from './helice-order-execution.js';
import { OPERATOR_PROFILES } from './operator-access.js';
import { countUncounted, listUncounted } from './consumo-stock.js';
import { readSupplies } from './supply-analysis.js';
import { receiveSupplyItem, splitSupplyLines, supplyPlace, supplySku } from './supply-program.js';

// Tela da operação: todos os lotes das etapas do perfil, urgentes ou não (decisão do responsável em 23/12/2026). Estoque, venda, cobertura e demais etapas não saem do servidor.
// Urgente: a hélice cobre menos de 1 mês com o que já está pronto ou mais adiantado (mesmo prazo do "Gerar OP urgente").
export const URGENT_MONTHS = 1;
const SECTIONS = {
  3: { title: 'Próximos para usinar', next: 'Usinagem', here: 'Estoque bruto' },
  4: { title: 'Usinar', next: 'Estoque usinado' },
  5: { title: 'Enviar para a pintura', next: 'Pintura', here: 'Estoque usinado', minLot: FLOW_RULE.paintMinLot },
  vulcanizacao: { title: 'Vulcanizar', next: 'Recebimento da HR' }
};
const stageOf = order => order.kind === 'bucha' ? buchaStageOf(order) : boardStageOf(order);
const allowed = (profile, order) => (order.kind ?? 'helice') === profile.kind && profile.stages.includes(stageOf(order));

// Cada lote dividido em: segue para a pintura (paint), fica parado no Estoque usinado (park) ou nem usina agora (pieces − send).
// O lote que ainda vai ser usinado segue a mesma regra de envio, contando o que o item já tem mais adiantado.
function heliceSection(stage, cards) {
  const painted = new Map(); // peças do mesmo item já destinadas à pintura nesta etapa, na ordem da fila
  return cards.filter(card => card.kind === 'helice').map(card => {
    const send = card.flow ? card.flow.send : card.pieces;
    if (card.status === 'waiting') return { card, send, urgent: 0, paint: 0, park: 0 };
    const before = painted.get(card.product_id) ?? 0;
    const plan = stage === 5 ? card.flow : card.stock_one_quantity === null ? null
      : flowPlan({ stage: 5, available: Number(card.stock_one_quantity) + card.ahead + before, monthly: card.monthly_average, pieces: send });
    const paint = plan ? plan.send : send;
    painted.set(card.product_id, before + paint);
    return { card, send, paint, park: (stage === 5 ? card.pieces : send) - paint, urgent: plan && (plan.coverage === null || plan.coverage < URGENT_MONTHS) ? paint : 0 };
  });
}

// Lista única do CODAN (decisão do responsável em 23/12/2026): um item por linha, urgentes primeiro, com os lotes de todas as etapas.
function heliceItems(sections, ranks) {
  const items = new Map();
  for (const { stage, cards } of sections) for (const card of cards) {
    const { product, coverage, general } = ranks.get(card.id);
    const item = items.get(product) ?? { sku: card.sku, description: card.description, urgent: 0, later: 0, parked: 0, raw: 0, waiting: 0, lots: [], coverage: Infinity, general };
    if (card.waiting) item.waiting += card.pieces;
    else {
      item.urgent += card.urgent;
      item.later += card.paint - card.urgent;
      item.parked += card.park;
      if (stage === 3) item.raw += card.hold;
      item.coverage = Math.min(item.coverage, coverage);
    }
    item.lots.push({ id: card.id, stage });
    items.set(product, item);
  }
  const group = item => item.urgent ? 0 : item.later ? 1 : item.parked || item.raw ? 2 : 3;
  return [...items.values()].sort((a, b) => group(a) - group(b) || (a.coverage === b.coverage ? 0 : a.coverage - b.coverage) || (a.general === b.general ? 0 : a.general - b.general) || a.sku.localeCompare(b.sku, 'pt-BR'))
    .map(({ coverage, general, ...item }, index) => ({ priority: index + 1, ...item }));
}

export function buildOperatorBoard({ profile: key, stages, versions, orders = [] }) {
  const profile = OPERATOR_PROFILES[key];
  // Lote que o quadro não classifica (item inativo ou fora da planilha) também está com o operador: entra no fim da fila.
  const known = new Set(stages.flatMap(entry => entry.cards.map(card => card.id)));
  const missing = orders.filter(order => ['open', 'waiting'].includes(order.status) && (order.kind ?? 'helice') === profile.kind && !known.has(order.id));
  const cardsOf = stage => [...(stages.find(entry => (entry.stage ?? entry.key) === stage)?.cards ?? []), ...missing.filter(order => stageOf(order) === stage).map(order => ({
    kind: profile.kind === 'bucha' ? 'op' : 'helice', id: order.id, number: order.number, product_id: order.product_id, sku: order.sku, description: order.description,
    pieces: order.remaining_quantity, status: order.status, waiting_location: order.waiting_location ?? null, waiting_since: waitingSince(order), ahead: 0, flow: null, stock_one_quantity: null, urgent: false }))];
  const ranks = new Map();
  const sections = profile.stages.map(stage => {
    const cards = cardsOf(stage);
    for (const card of cards) ranks.set(card.id, { product: card.product_id ?? card.sku, coverage: card.stage_priority ?? Infinity, general: card.general_priority ?? Infinity });
    const rows = profile.kind === 'helice' ? heliceSection(stage, cards)
      : cards.filter(card => card.kind === 'op').map(card => ({ card, send: card.pieces, urgent: card.urgent && card.status !== 'waiting' ? card.pieces : 0 }));
    // Urgentes no topo; dentro de cada grupo, a prioridade do quadro. Em espera e o que deve segurar ficam no fim.
    const order = row => row.card.status === 'waiting' ? 3 : !row.send ? 2 : row.urgent ? 0 : 1;
    const list = rows.map((row, index) => ({ ...row, index })).sort((a, b) => order(a) - order(b) || a.index - b.index).map(({ card, send, urgent, paint, park }, index) => ({
      id: card.id, number: card.number, version: versions.get(card.id) ?? null, sku: card.sku, description: card.description,
      priority: index + 1, pieces: card.pieces, send, hold: card.pieces - send, urgent, ...(profile.kind === 'helice' ? { paint, park } : {}), waiting: card.status === 'waiting', location: card.waiting_location ?? null, since: card.waiting_since ?? null
    }));
    const ready = list.filter(card => !card.waiting), sum = (items, field) => items.reduce((total, card) => total + card[field], 0);
    return { stage, ...SECTIONS[stage], kind: profile.kind, lots: list.length, pieces: sum(list, 'pieces'), send: sum(ready, 'send'), urgent: sum(ready, 'urgent'), cards: list };
  });
  // Bruto polido no CODAN, o mais necessário primeiro e depois a prioridade do quadro: só consulta; vira lote para usinar quando a HR abre a OP.
  const raws = profile.stages.includes(3) ? cardsOf(3).filter(card => ['bruto_stock', 'bruto_lot'].includes(card.kind))
    .sort((a, b) => (b.level === 'alta') - (a.level === 'alta')).map((card, index) => ({ sku: card.sku, description: card.description, priority: index + 1, pieces: card.pieces })) : [];
  // Já registrado e ainda não confirmado pela HR: só acompanha.
  const sent = profile.follow ? cardsOf(profile.follow).map(card => ({ sku: card.sku, number: card.number, pieces: card.pieces })) : [];
  return { profile: { key, label: profile.label, summary: profile.summary }, sections, items: profile.kind === 'helice' ? heliceItems(sections, ranks) : null, raws, sent };
}

// Entradas Previstas de quem faz: um item por linha, com os pedidos em aberto. Só consulta; estoque, venda e média não saem do servidor.
// Mesma divisão das Entradas Previstas: urgente para 1 mês de estoque, os meses de estoque, pré-pronto e o que não precisa agora. Urgentes primeiro; depois, a prioridade da Necessidade PCP.
export function buildOperatorSupplies({ profile: key, lines, rows, program, receipts, places }) {
  const { supplies: works, receives } = OPERATOR_PROFILES[key];
  if (!works) return null;
  const bySku = new Map(rows.map(row => [supplySku(row.sku), row])), items = new Map(), splits = splitSupplyLines(lines, rows, program, receipts), add = (a, b) => Math.round((a + b) * 1000) / 1000;
  for (const line of lines) {
    const mine = Boolean(receives) && supplyPlace(line, { places }) === receives;
    if (!mine && !works(line.responsible ?? '')) continue;
    const sku = supplySku(line.sku), row = bySku.get(sku), split = splits.get(line);
    const item = items.get(sku) ?? { sku: line.sku, description: line.description, unit: line.unit, responsible: line.responsible, urgent: 0, stock: 0, ready: 0, extra: 0, planned: false, rank: row?.rank ?? Infinity, pending: 0, orders: [] };
    item.pending = add(item.pending, line.pending);
    if (split) { item.planned = true; for (const part of ['urgent', 'stock', 'ready', 'extra']) item[part] = add(item[part], split[part]); }
    item.orders.push({ number: line.order, date: line.date, due: line.due, ordered: line.ordered, pending: line.pending, ...(mine ? { id: line.id } : {}) });
    items.set(sku, item);
  }
  return [...items.values()].sort((a, b) => (b.urgent > 0) - (a.urgent > 0) || (a.rank === b.rank ? 0 : a.rank - b.rank) || a.description.localeCompare(b.description, 'pt-BR'))
    .map(({ rank, ...item }, index) => ({ priority: index + 1, ...item, orders: item.orders.sort((a, b) => String(a.date ?? '').localeCompare(String(b.date ?? ''))) }));
}

function profileOf(key) {
  if (!Object.hasOwn(OPERATOR_PROFILES, key ?? '')) throw new CatalogError('Perfil de acesso inválido.', 'OPERATOR_FORBIDDEN', 403);
  return OPERATOR_PROFILES[key];
}

export async function getOperatorBoard(key) {
  const profile = profileOf(key);
  const supplies = profile.supplies ? await withConnection(async client => { const { program, orders, rows, receipts } = await readSupplies(client); return buildOperatorSupplies({ profile: key, lines: orders.lines, rows, program, receipts, places: orders.places }); }) : null;
  const counts = profile.counts ? await withConnection(listUncounted) : null;
  if (!profile.stages.length) return { ...buildOperatorBoard({ profile: key, stages: [], versions: new Map() }), supplies, counts, generatedAt: new Date().toISOString() };
  // Versões lidas antes do quadro: se a OP mudar no meio, o registro é recusado e a tela recarrega.
  const orders = await withConnection(client => readHeliceOrders(client)), versions = new Map(orders.map(order => [order.id, order.version]));
  const { stages } = profile.kind === 'bucha' ? await getBuchaBoard() : await getProductionBoard();
  return { ...buildOperatorBoard({ profile: key, stages, versions, orders }), supplies, generatedAt: new Date().toISOString() };
}

// Contagem de materiais: só o perfil liberado, e só o que está aguardando a primeira contagem.
export async function saveOperatorCounts(key, input, actor) {
  if (!profileOf(key).counts) throw new CatalogError('A contagem não faz parte da sua operação.', 'OPERATOR_FORBIDDEN', 403);
  return countUncounted(input, actor);
}

// Entrada do que é conferido onde a conta trabalha (Sheila): a contagem dela já é a conferência e soma no estoque. O saldo não volta na resposta.
export async function receiveOperatorSupply(key, orderId, input, actor) {
  const { receives } = profileOf(key);
  if (!receives) throw new CatalogError('A entrada não faz parte da sua operação.', 'OPERATOR_FORBIDDEN', 403);
  const { quantity, left, idempotent } = await receiveSupplyItem({ requestId: input?.requestId, quantity: input?.quantity, lines: [{ id: orderId, pending: input?.pending }] }, actor, { place: receives });
  return { quantity, left, idempotent };
}

// Registro da própria etapa. O operador não pode passar do limite de envio (sem motivo) nem mexer em lote de outra etapa.
export async function executeOperatorAction(key, orderId, input, actor) {
  const profile = profileOf(key);
  const order = (await withConnection(client => readHeliceOrders(client))).find(entry => entry.id === orderId);
  const repeated = order?.events?.some(event => event.request_id === input?.requestId && event.actor === actor);
  if (!order || (!repeated && !allowed(profile, order))) throw new CatalogError('Este lote não está na sua operação. Atualize a tela.', 'OPERATOR_FORBIDDEN', 403);
  if (!repeated && order.version !== input?.version) throw new CatalogError('Este lote mudou. Atualize a tela antes de registrar.', 'ORDER_STALE', 409);
  const { action, requestId, version, notes } = input ?? {};
  if (!['report', 'release'].includes(action)) throw new CatalogError('Ação inválida.');
  const command = { action, requestId, version, notes };
  if (action === 'report') {
    for (const field of ['approved', 'scrap', 'waiting', 'location']) command[field] = input[field];
    if (profile.kind === 'bucha') command.rework = input.rework ?? 0;
    command.held = input.held ?? 0;
  }
  try {
    const { idempotent = false } = await executeHeliceOrder(orderId, command, actor, { receipt: profile.kind === 'bucha' });
    return { idempotent };
  } catch (error) {
    if (error.code === 'PAINT_MIN_LOT') throw new CatalogError(error.message.replace(/informe o motivo\.$/, 'fale com a HR.'), error.code, error.status);
    if (error.code === 'STAGE_LIMIT') throw new CatalogError(error.message.replace(/ ou informe o motivo\.$/, '. Para enviar mais, fale com a HR.'), error.code, error.status);
    throw error;
  }
}
