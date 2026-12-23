import { withConnection } from './database.js';
import { CatalogError } from './product-catalog.js';
import { readHeliceOrders } from './helice-order-store.js';
import { boardStageOf, getProductionBoard } from './production-board.js';
import { getBuchaBoard } from './bucha-board.js';
import { buchaStageOf } from './production-stages.js';
import { executeHeliceOrder } from './helice-order-execution.js';
import { OPERATOR_PROFILES } from './operator-access.js';

// Tela da operação: todos os lotes das etapas do perfil, urgentes ou não (decisão do responsável em 23/12/2026). Estoque, venda, cobertura e demais etapas não saem do servidor.
// Urgente: a hélice cobre menos de 1 mês com o que já está pronto ou mais adiantado (mesmo prazo do "Gerar OP urgente").
export const URGENT_MONTHS = 1;
const SECTIONS = {
  3: { title: 'Próximos para usinar', next: 'Usinagem', here: 'Estoque bruto' },
  4: { title: 'Usinar', next: 'Estoque usinado' },
  5: { title: 'Enviar para a pintura', next: 'Pintura', here: 'Estoque usinado' },
  vulcanizacao: { title: 'Vulcanizar', next: 'Recebimento da HR' }
};
const stageOf = order => order.kind === 'bucha' ? buchaStageOf(order) : boardStageOf(order);
const allowed = (profile, order) => (order.kind ?? 'helice') === profile.kind && profile.stages.includes(stageOf(order));

function heliceSection(stage, cards) {
  const done = new Map(); // peças urgentes já contadas do mesmo item, na ordem da fila
  return cards.filter(card => card.kind === 'helice').map(card => {
    const send = card.flow ? card.flow.send : card.pieces;
    let urgent = false;
    if (card.status === 'waiting') urgent = false;
    else if (card.flow) urgent = send > 0 && (card.flow.coverage === null || card.flow.coverage < URGENT_MONTHS);
    else if (card.stock_one_quantity !== null) {
      const covered = Number(card.stock_one_quantity) + card.ahead + (done.get(card.product_id) ?? 0);
      urgent = covered < 0 || (card.monthly_average > 0 && covered / card.monthly_average < URGENT_MONTHS);
      done.set(card.product_id, (done.get(card.product_id) ?? 0) + card.pieces);
    }
    return { card, send, urgent: urgent ? send : 0 };
  });
}

export function buildOperatorBoard({ profile: key, stages, versions, orders = [] }) {
  const profile = OPERATOR_PROFILES[key];
  // Lote que o quadro não classifica (item inativo ou fora da planilha) também está com o operador: entra no fim da fila.
  const known = new Set(stages.flatMap(entry => entry.cards.map(card => card.id)));
  const missing = orders.filter(order => ['open', 'waiting'].includes(order.status) && (order.kind ?? 'helice') === profile.kind && !known.has(order.id));
  const cardsOf = stage => [...(stages.find(entry => (entry.stage ?? entry.key) === stage)?.cards ?? []), ...missing.filter(order => stageOf(order) === stage).map(order => ({
    kind: profile.kind === 'bucha' ? 'op' : 'helice', id: order.id, number: order.number, product_id: order.product_id, sku: order.sku, description: order.description,
    pieces: order.remaining_quantity, status: order.status, waiting_location: order.waiting_location ?? null, ahead: 0, flow: null, stock_one_quantity: null, urgent: false }))];
  const sections = profile.stages.map(stage => {
    const cards = cardsOf(stage);
    const rows = profile.kind === 'helice' ? heliceSection(stage, cards)
      : cards.filter(card => card.kind === 'op').map(card => ({ card, send: card.pieces, urgent: card.urgent && card.status !== 'waiting' ? card.pieces : 0 }));
    // Urgentes no topo; dentro de cada grupo, a prioridade do quadro. Em espera e o que deve segurar ficam no fim.
    const order = row => row.card.status === 'waiting' ? 3 : !row.send ? 2 : row.urgent ? 0 : 1;
    const list = rows.map((row, index) => ({ ...row, index })).sort((a, b) => order(a) - order(b) || a.index - b.index).map(({ card, send, urgent }, index) => ({
      id: card.id, number: card.number, version: versions.get(card.id) ?? null, sku: card.sku, description: card.description,
      priority: index + 1, pieces: card.pieces, send, hold: card.pieces - send, urgent, waiting: card.status === 'waiting', location: card.waiting_location ?? null
    }));
    const ready = list.filter(card => !card.waiting), sum = (items, field) => items.reduce((total, card) => total + card[field], 0);
    return { stage, ...SECTIONS[stage], kind: profile.kind, lots: list.length, pieces: sum(list, 'pieces'), send: sum(ready, 'send'), urgent: sum(ready, 'urgent'), cards: list };
  });
  // Bruto polido no CODAN, urgentes primeiro e depois a prioridade do quadro: só consulta; vira lote para usinar quando a HR abre a OP.
  const raws = profile.stages.includes(3) ? cardsOf(3).filter(card => ['bruto_stock', 'bruto_lot'].includes(card.kind))
    .sort((a, b) => (b.level === 'alta') - (a.level === 'alta')).map((card, index) => ({ sku: card.sku, description: card.description, priority: index + 1, pieces: card.pieces, urgent: card.level === 'alta' })) : [];
  // Já registrado e ainda não confirmado pela HR: só acompanha.
  const sent = profile.follow ? cardsOf(profile.follow).map(card => ({ sku: card.sku, number: card.number, pieces: card.pieces })) : [];
  return { profile: { key, label: profile.label, summary: profile.summary }, sections, raws, sent };
}

function profileOf(key) {
  if (!Object.hasOwn(OPERATOR_PROFILES, key ?? '')) throw new CatalogError('Perfil de acesso inválido.', 'OPERATOR_FORBIDDEN', 403);
  return OPERATOR_PROFILES[key];
}

export async function getOperatorBoard(key) {
  const profile = profileOf(key);
  // Versões lidas antes do quadro: se a OP mudar no meio, o registro é recusado e a tela recarrega.
  const orders = await withConnection(client => readHeliceOrders(client)), versions = new Map(orders.map(order => [order.id, order.version]));
  const { stages } = profile.kind === 'bucha' ? await getBuchaBoard() : await getProductionBoard();
  return { ...buildOperatorBoard({ profile: key, stages, versions, orders }), generatedAt: new Date().toISOString() };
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
    if (profile.kind === 'bucha') command.rework = input.rework ?? 0; else command.held = input.held ?? 0;
  }
  try {
    const { idempotent = false } = await executeHeliceOrder(orderId, command, actor, { receipt: profile.kind === 'bucha' });
    return { idempotent };
  } catch (error) {
    if (error.code === 'STAGE_LIMIT') throw new CatalogError(error.message.replace(/ ou informe o motivo\.$/, '. Para enviar mais, fale com a HR.'), error.code, error.status);
    throw error;
  }
}
