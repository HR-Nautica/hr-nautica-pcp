import { transaction, withConnection } from './database.js';
import { CatalogError } from './product-catalog.js';
import { boardStageOf } from './production-board.js';
import { HELICE_FIRST_STAGE } from './production-stages.js';

// Cancelamento de um lote de OP (autorizado pelo responsável em 27/12/2026), no lugar do antigo "Cancelar OPs do sistema",
// que cancelava todas e zerava os brutos. A OP continua gravada, com status "cancelled", motivo, autor e auditoria.
// Hélice que ainda não passou da Usinagem devolve o bruto baixado na abertura; liga e latão já consumidos não voltam.
const ORDERS = "SELECT key,value FROM public.app_state WHERE key LIKE 'hrn_helice_order_v1:%' AND value::jsonb->>'id'=$1";
const round = value => Math.round(value * 1e8) / 1e8;
const validId = id => { if (!/^[0-9a-f-]{36}$/.test(String(id))) throw new CatalogError('Ordem inválida.'); };

async function readOrder(client, id, lock = '') {
  const row = (await client.query(ORDERS + lock, [id])).rows[0];
  return row ? { key: row.key, order: JSON.parse(row.value) } : null;
}
// O bruto é baixado na OP de origem; os lotes separados dela usam a mesma proporção por peça.
async function loadPlan(client, id, lock) {
  const found = await readOrder(client, id, lock);
  if (!found) throw new CatalogError('OP não encontrada.', 'ORDER_NOT_FOUND', 404);
  const { order } = found, seen = new Set([order.id]);
  let root = order;
  while (root.parent_id && !seen.has(root.parent_id)) {
    seen.add(root.parent_id);
    const parent = await readOrder(client, root.parent_id);
    if (!parent) break;
    root = parent.order;
  }
  const raws = order.kind ? [] : (root.consumption ?? []).map(({ product_id, sku, unit, quantity }) => ({ product_id, sku, unit, per_piece: Number(quantity) / root.quantity }));
  const stage = boardStageOf(order), untouched = order.completed_stage_count <= (root.start_stage_count ?? 0) || (stage !== null && stage <= HELICE_FIRST_STAGE);
  return { ...found, raws, returnable: raws.length && untouched ? order.remaining_quantity : 0 };
}

export async function previewOrderCancel(id) {
  validId(id);
  return withConnection(async client => {
    const { order, raws, returnable } = await loadPlan(client, id);
    return { id: order.id, number: order.number, version: order.version, status: order.status, pieces: order.remaining_quantity, raws, returnable };
  });
}

export async function cancelOrder(id, input, actor) {
  validId(id);
  if (typeof actor !== 'string' || !actor.trim() || actor.length > 100) throw new CatalogError('Usuário inválido.');
  const { requestId, version, returned = 0 } = input ?? {}, reason = String(input?.reason ?? '').trim();
  if (typeof requestId !== 'string' || !/^[0-9a-f]{32}$/.test(requestId) || !Number.isSafeInteger(version) || version < 1) throw new CatalogError('Ação ou versão da OP inválida.');
  if (reason.length < 3 || reason.length > 300) throw new CatalogError('Informe o motivo do cancelamento, com até 300 caracteres.');
  if (!Number.isSafeInteger(returned) || returned < 0) throw new CatalogError('Informe quantas peças ainda não foram usinadas: zero ou mais.');
  const command = JSON.stringify({ action: 'cancel', version, returned, reason });
  return transaction(async client => {
    // Mesma ordem de bloqueios da abertura: numeração das OPs, cadastro, OP e saldos.
    await client.query("SELECT pg_advisory_xact_lock(hashtext('helice-orders-v1'))");
    await client.query('LOCK TABLE public.master_items IN SHARE ROW EXCLUSIVE MODE');
    const { key, order, raws, returnable } = await loadPlan(client, id, ' FOR UPDATE');
    const previous = (order.events ?? []).find(event => event.request_id === requestId);
    if (previous) {
      if (previous.actor !== actor || previous.command !== command) throw new CatalogError('Identificador de ação já utilizado.', 'ORDER_REQUEST_CONFLICT', 409);
      return { order, idempotent: true };
    }
    if (order.version !== version) throw new CatalogError('A OP mudou. Reabra os detalhes antes de tentar novamente.', 'ORDER_STALE', 409);
    if (!['open', 'waiting'].includes(order.status)) throw new CatalogError('Só é possível cancelar OP em aberto ou em espera.', 'ORDER_NOT_CANCELLABLE', 409);
    if (returned > returnable) throw new CatalogError(returnable ? `Este lote tem ${returnable} peças: não é possível devolver mais do que isso.` : 'Este lote não tem bruto para devolver.');
    const at = new Date().toISOString(), rawReturn = [];
    for (const raw of returned ? [...raws].sort((a, b) => a.product_id.localeCompare(b.product_id)) : []) {
      const quantity = round(raw.per_piece * returned);
      const saved = (await client.query(`UPDATE public.product_stock_balances SET physical_quantity=COALESCE(physical_quantity,0)+$2::numeric,
        version=version+1,updated_at=clock_timestamp(),source_position_at=clock_timestamp(),updated_by=$3
        WHERE product_id=$1 AND stock_authority='erp' RETURNING physical_quantity`, [raw.product_id, quantity, actor])).rows[0];
      if (!saved) throw new CatalogError(`O estoque de ${raw.sku} não é controlado pelo ERP. Cancele sem devolver e ajuste o saldo na origem.`, 'BRUTO_STOCK_UNAVAILABLE', 409);
      const current = Number(saved.physical_quantity);
      rawReturn.push({ product_id: raw.product_id, sku: raw.sku, unit: raw.unit, quantity, previous: round(current - quantity), current });
    }
    const event = { action: 'cancel', request_id: requestId, command, actor, at, notes: reason, previous_status: order.status, pieces: order.remaining_quantity, ...(rawReturn.length ? { raw_return: rawReturn } : {}) };
    const cancelled = { ...order, previous_status: order.status, status: 'cancelled', cancelled_at: at, cancelled_by: actor, cancel_reason: reason, version: order.version + 1, events: [...(order.events ?? []), event] };
    await client.query('UPDATE public.app_state SET value=$2,version=$3,updated_at=clock_timestamp() WHERE key=$1', [key, JSON.stringify(cancelled), cancelled.version]);
    await client.query("INSERT INTO public.audit_log(state_key,action,version,payload,actor,created_at) VALUES($1,'CANCEL_OP',$2,$3,$4,clock_timestamp())",
      [key, cancelled.version, JSON.stringify({ number: order.number, ...event }), actor]);
    return { order: cancelled, idempotent: false };
  });
}
