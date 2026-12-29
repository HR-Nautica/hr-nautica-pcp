import { transaction, withConnection } from './database.js';
import { CatalogError } from './product-catalog.js';
import { boardStageOf } from './production-board.js';
import { BUCHA_STAGES, BUSHING_STAGE, HELICE_FIRST_STAGE } from './production-stages.js';
import { readBuchaDebit } from './bucha-stock.js';
import { LATAO_STOCK_KEY, returnLatao } from './latao-stock.js';
import { LIGA_STOCK_KEY, returnLiga } from './liga-stock.js';
import { planHeliceReturn, returnConsumo } from './consumo-stock.js';
import { outsideTiny } from './tiny-position.js';

// Estorno do último registro de etapa (autorizado pelo responsável em 27/12/2026, auditoria A8): só administrador, com motivo, e só
// enquanto as peças não avançaram. O lote volta à etapa com todas as peças; o que foi separado no registro volta para ele; a entrada
// no estoque é desfeita e liga, latão e buchas voltam. Nada é apagado: o registro fica marcado como estornado.
const ORDERS = "SELECT key,value FROM public.app_state WHERE key LIKE 'hrn_helice_order_v1:%' AND value::jsonb->>'id'=$1";
const validId = id => { if (!/^[0-9a-f-]{36}$/.test(String(id))) throw new CatalogError('Ordem inválida.'); };
const refuse = (message, code = 'ORDER_NOT_REVERTIBLE') => { throw new CatalogError(message, code, 409); };
const counted = name => refuse(`O estoque de ${name} foi contado depois deste registro, e a contagem já corrigiu o saldo. Estornar agora deixaria o saldo errado.`, 'STOCK_COUNTED');
const readOrder = async (client, id, lock = '') => { const row = (await client.query(ORDERS + lock, [id])).rows[0]; return row ? { key: row.key, order: JSON.parse(row.value) } : null; };
// Registros que valem: sem os estornados e sem os próprios estornos.
export const standingEvents = order => (order.events ?? []).filter(event => event.action !== 'revert' && !event.reverted_at);

// Contagem do saldo pela tela de buchas, pela carga inicial ou pelo Estoque Geral, depois de `at`.
async function countedSince(client, productId, at) {
  return (await client.query(`SELECT 1 FROM public.audit_log WHERE state_key='product_stock:'||$1::text AND action IN ('BUCHA_INVENTORY','INIT_BUCHA_STOCK') AND created_at>$2::timestamptz
    UNION ALL SELECT 1 FROM public.product_catalog_imports WHERE source_schema='stock_inventory_v1' AND imported_at>$2::timestamptz
      AND (result->'changes' @> $3::jsonb OR result->'confirmed' @> $3::jsonb) LIMIT 1`, [productId, at, JSON.stringify([{ productId }])])).rowCount > 0;
}

// Ajuste manual de latão ou liga depois de `at`. Pela auditoria: a lista de movimentações guarda só as últimas.
const adjustedSince = async (client, key, action, at, diameter = null) => (await client.query(`SELECT 1 FROM public.audit_log WHERE state_key=$1 AND action=$2 AND created_at>$3::timestamptz
  AND ($4::jsonb IS NULL OR payload::jsonb @> $4::jsonb) LIMIT 1`, [key, action, at, diameter && JSON.stringify([{ diameter }])])).rowCount > 0;

async function loadPlan(client, id, lock = '') {
  const found = await readOrder(client, id, lock);
  if (!found) throw new CatalogError('OP não encontrada.', 'ORDER_NOT_FOUND', 404);
  const { order } = found, event = standingEvents(order).at(-1);
  if (order.status === 'cancelled') refuse('Este lote foi cancelado: não há registro para estornar.');
  if (event?.action !== 'report') refuse(event ? 'A última ação deste lote não foi um registro de etapa.' : 'Este lote não tem registro de etapa para estornar.');
  const index = event.stage_index;
  if (order.completed_stage_count !== index + 1 || order.routing[index]?.code !== event.step?.code) refuse('O roteiro deste lote mudou depois do registro. Não é possível estornar.');
  const lots = [];
  for (const [field, name] of [['held_id', 'held_number'], ['child_id', 'child_number'], ['rework_id', 'rework_number']]) {
    if (!event[field]) continue;
    const child = await readOrder(client, event[field], lock);
    if (!child || child.order.version !== 1) refuse(`O lote ${event[name]}, separado neste registro, já foi movimentado. Não é possível estornar.`);
    lots.push(child);
  }
  // Tudo o que o registro mexeu no estoque, com o sinal do que o estorno fará.
  const returns = [], lastStage = !order.routing[index + 1], own = ['bruto', 'bucha'].includes(order.kind);
  if (own && lastStage && await countedSince(client, order.product_id, event.at)) counted(order.sku);
  if (event.stock_credit) {
    const { product_id, sku, quantity } = event.stock_credit;
    const balance = (await client.query("SELECT physical_quantity FROM public.product_stock_balances WHERE product_id=$1 AND stock_authority='erp'", [product_id])).rows[0];
    if (!balance || Number(balance.physical_quantity) < quantity) refuse(`As peças já saíram do estoque: ${sku} tem ${Number(balance?.physical_quantity ?? 0)}, e este registro colocou ${quantity}.`);
    returns.push({ type: 'product', product_id, sku, unit: 'pç', quantity: -quantity });
  }
  if (!order.kind && order.status === 'completed' && order.finished_quantity > 0) {
    const position = (await client.query('SELECT source_position_at FROM public.product_stock_balances WHERE product_id=$1', [order.product_id])).rows[0]?.source_position_at ?? null;
    if (order.in_tiny || (position && !outsideTiny({ at: order.finished_at, not_in_tiny_at: order.not_in_tiny_at }, position))) refuse('Estas hélices já entraram no estoque pelo Tiny. Corrija o saldo no Tiny e atualize o PCP.');
  }
  const here = { ...order, status: 'open', completed_stage_count: index };
  if (order.kind === 'bruto' && boardStageOf(here) === 1) {
    if (await adjustedSince(client, LIGA_STOCK_KEY, 'LIGA_ADJUST', event.at)) counted('liga');
    if (event.liga?.kg && event.liga.current_kg !== null) returns.push({ type: 'liga', sku: 'Liga', unit: 'kg', quantity: event.liga.kg });
  }
  for (const item of event.latao ?? []) {
    if (await adjustedSince(client, LATAO_STOCK_KEY, 'LATAO_ADJUST', event.at, item.diameter)) counted('latão ' + (item.sku ?? item.diameter));
    if (item.current !== null && item.meters) returns.push({ type: 'latao', diameter: item.diameter, sku: item.sku ?? item.diameter, unit: 'm', quantity: item.meters });
  }
  if (!order.kind && boardStageOf(here) === BUSHING_STAGE) {
    // Registrado antes de a baixa de buchas ser ligada: o inventário já não tinha estas buchas, e registrar de novo as baixaria outra vez.
    if (!event.buchas && (await readBuchaDebit(client))?.enabled_at > event.at) counted('buchas');
    for (const item of event.buchas ?? []) {
      if (!item.product_id) continue;
      if (await countedSince(client, item.product_id, event.at)) counted(item.sku);
      returns.push({ type: 'product', product_id: item.product_id, sku: item.sku, unit: 'pç', quantity: item.quantity });
    }
  }
  if (!order.kind) {
    const materials = await planHeliceReturn(client, order, event, { machining: boardStageOf(here) === HELICE_FIRST_STAGE, finished: lastStage });
    if (materials.counted) counted(materials.counted);
    returns.push(...materials.returns);
  }
  const pieces = event.approved + event.scrap + event.waiting + (event.rework ?? 0) + (event.held ?? 0) - (event.extra ?? 0);
  return { ...found, event, lots, returns, pieces };
}

export async function previewRevert(id) {
  validId(id);
  return withConnection(async client => {
    const { order, event, lots, returns, pieces } = await loadPlan(client, id);
    return { id: order.id, number: order.number, version: order.version, stage: event.step.name, actor: event.actor, at: event.at, pieces, approved: event.approved, scrap: event.scrap,
      lots: lots.map(({ order: lot }) => ({ number: lot.number, pieces: lot.quantity })), returns: returns.map(({ sku, unit, quantity }) => ({ sku, unit, quantity })) };
  });
}

export async function revertLastReport(id, input, actor) {
  validId(id);
  if (typeof actor !== 'string' || !actor.trim() || actor.length > 100) throw new CatalogError('Usuário inválido.');
  const { requestId, version } = input ?? {}, reason = String(input?.reason ?? '').trim();
  if (typeof requestId !== 'string' || !/^[0-9a-f]{32}$/.test(requestId) || !Number.isSafeInteger(version) || version < 1) throw new CatalogError('Ação ou versão da OP inválida.');
  if (reason.length < 3 || reason.length > 300) throw new CatalogError('Informe o motivo do estorno, com até 300 caracteres.');
  const command = JSON.stringify({ action: 'revert', version, reason });
  return transaction(async client => {
    // Mesmos bloqueios do registro de etapa; os saldos de latão e liga ficam presos antes de conferir se houve contagem.
    await client.query('LOCK TABLE public.master_items IN SHARE ROW EXCLUSIVE MODE');
    const current = (await readOrder(client, id, ' FOR UPDATE'))?.order;
    if (!current) throw new CatalogError('OP não encontrada.', 'ORDER_NOT_FOUND', 404);
    const previous = (current.events ?? []).find(event => event.request_id === requestId);
    if (previous) {
      if (previous.actor !== actor || previous.command !== command) refuse('Identificador de ação já utilizado.', 'ORDER_REQUEST_CONFLICT');
      return { order: current, idempotent: true };
    }
    if (current.version !== version) refuse('A OP mudou. Reabra os detalhes antes de tentar novamente.', 'ORDER_STALE');
    await client.query("SELECT pg_advisory_xact_lock(hashtext('latao-stock-v1'))");
    await client.query("SELECT pg_advisory_xact_lock(hashtext('liga-stock-v1'))");
    const { key, order, event, lots, returns, pieces } = await loadPlan(client, id, ' FOR UPDATE');
    const at = new Date().toISOString(), applied = [];
    const note = `Registro de ${event.step.name} estornado`;
    for (const item of returns.filter(entry => entry.type === 'product').sort((a, b) => a.product_id.localeCompare(b.product_id))) {
      const saved = (await client.query(`UPDATE public.product_stock_balances SET physical_quantity=COALESCE(physical_quantity,0)+$2::numeric,
        version=version+1,updated_at=clock_timestamp(),source_position_at=clock_timestamp(),updated_by=$3
        WHERE product_id=$1 AND stock_authority='erp' AND ($2::numeric>0 OR physical_quantity+$2::numeric>=0) RETURNING physical_quantity`, [item.product_id, item.quantity, actor])).rows[0];
      if (!saved) refuse(`O saldo de ${item.sku} mudou ou não é mais controlado pelo ERP. Nada foi estornado.`, 'STOCK_CONFLICT');
      const balance = Number(saved.physical_quantity);
      applied.push({ sku: item.sku, product_id: item.product_id, unit: item.unit, quantity: item.quantity, previous: balance - item.quantity, current: balance });
    }
    const goods = returns.filter(entry => entry.type === 'consumo');
    if (goods.length) applied.push(...await returnConsumo(client, goods, { actor, reference: order.number, notes: note }));
    const brass = returns.filter(entry => entry.type === 'latao');
    if (brass.length) for (const item of await returnLatao(client, brass, { actor, reference: order.number, notes: note })) applied.push({ sku: item.sku ?? item.diameter, unit: 'm', quantity: item.meters, previous: item.previous, current: item.current });
    for (const item of returns.filter(entry => entry.type === 'liga')) {
      const moved = await returnLiga(client, item.quantity, { actor, reference: order.number, notes: note });
      if (moved) applied.push({ sku: 'Liga', unit: 'kg', quantity: moved.kg, previous: moved.previous_kg, current: moved.current_kg });
    }

    const { finished_at, finished_quantity, in_tiny, not_in_tiny_at, ...rest } = order;
    // Vulcanização do fornecedor acrescentou a etapa de recebimento a este lote: ela sai junto com o registro.
    const received = event.step.code === BUCHA_STAGES.vulcanizacao.code && order.routing[event.stage_index + 1]?.code === BUCHA_STAGES.recebimento.code;
    const routing = received ? order.routing.slice(0, event.stage_index + 1) : order.routing;
    const revert = { action: 'revert', request_id: requestId, command, actor, at, notes: reason, stage_index: event.stage_index, step: event.step, reverts: event.request_id, pieces,
      ...(lots.length ? { lots: lots.map(({ order: lot }) => lot.number) } : {}), ...(applied.length ? { returns: applied } : {}) };
    const saved = { ...rest, status: 'open', routing, completed_stage_count: event.stage_index, current_stage: routing[event.stage_index], remaining_quantity: pieces, version: order.version + 1,
      events: [...order.events.map(entry => entry === event ? { ...entry, reverted_at: at, reverted_by: actor } : entry), revert] };
    const write = async (stateKey, value, action, payload) => {
      await client.query('UPDATE public.app_state SET value=$2,version=$3,updated_at=clock_timestamp() WHERE key=$1', [stateKey, JSON.stringify(value), value.version]);
      await client.query('INSERT INTO public.audit_log(state_key,action,version,payload,actor,created_at) VALUES($1,$2,$3,$4,$5,clock_timestamp())', [stateKey, action, value.version, JSON.stringify(payload), actor]);
    };
    await write(key, saved, 'REVERT_OP_STAGE', { number: order.number, ...revert, report: event });
    for (const { key: lotKey, order: lot } of lots) {
      const undone = { ...lot, previous_status: lot.status, status: 'cancelled', reverted: true, cancelled_at: at, cancelled_by: actor, cancel_reason: 'Registro estornado: ' + reason, version: lot.version + 1 };
      await write(lotKey, undone, 'REVERT_SPLIT', { number: lot.number, pieces: lot.quantity, parent: order.number });
    }
    return { order: saved, idempotent: false };
  });
}
