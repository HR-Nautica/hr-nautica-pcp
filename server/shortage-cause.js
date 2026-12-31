import { readHeliceOrders } from './helice-order-store.js';
import { kitOrders, lineOrigin, supplySku } from './supply-program.js';

// Por que o item faltou (regra do responsável em 31/12/2026). Só leitura.
//   venda: vendeu em 30 dias mais que 2 × a média. Está ok.
//   compras / producao: a OC ou OP já estava aberta e passou do prazo.
//   cobertura: não havia pedido, ele não cobria a falta, ou foi aberto quando o estoque já não durava o prazo dele.
//   semdata: há pedido, mas o sistema não sabe quando foi aberto (carga inicial).
// Pode haver mais de um: OC aberta com estoque curto e que ainda atrasou é cobertura e compras.
export const SHORTAGE_RULE = Object.freeze({ days: 30, averages: 2, oc: 20, month: 30 });
const round = (value, places = 2) => Math.round(value * 10 ** places) / 10 ** places;
const zone = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' });
export const dayOf = value => value === null || value === undefined ? null : /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : zone.format(new Date(value));
const daysBetween = (from, to) => Math.round((Date.parse(to) - Date.parse(from)) / 86400000);

// orders: { type: 'OC'|'OP', number, opened, exact, quantity, closed, arrived }. closed = quando chegou inteiro (null = em aberto).
// states: saldo livre em ordem de data, { at, free }, pelo Atualizar PCP. at: dia da falta já resolvida (null = falta agora).
export function shortageCause({ missing, month = 0, average = 0, orders = [], states = [], at = null, limits, now = new Date() }) {
  if (average > 0 && month > average * SHORTAGE_RULE.averages) return { reasons: ['venda'], order: null, others: 0 };
  const today = dayOf(now), when = dayOf(at) ?? today;
  const merged = new Map();
  for (const order of orders) {
    const opened = dayOf(order.opened), closed = dayOf(order.closed), key = order.type + '|' + (order.number ?? '') + '|' + opened, before = merged.get(key);
    // O que já tinha chegado antes da falta não explica nada.
    if (!(order.quantity > 0) || closed && (!at || closed < when)) continue;
    merged.set(key, { ...order, opened, quantity: (before?.quantity ?? 0) + order.quantity, arrived: Boolean(before?.arrived || order.arrived),
      closed: before ? before.closed && closed ? [before.closed, closed].sort()[1] : null : closed });
  }
  const known = [...merged.values()].map(order => {
    const days = order.opened ? daysBetween(order.opened, order.closed ?? today) : null, limit = limits[order.type];
    // Cobertura no dia da abertura: o último saldo do Atualizar PCP até aquele dia.
    const state = order.opened && order.exact ? states.findLast(entry => dayOf(entry.at) <= order.opened) : null, coverage = state && average > 0 ? round(state.free / average) : null;
    return { type: order.type, number: order.number ?? null, opened: order.exact ? order.opened : null, since: order.exact ? null : order.opened, days, limit, closed: order.closed, arrived: order.arrived, quantity: round(order.quantity, 3), coverage,
      late: days !== null && days > limit, unknown: !order.exact && !(days > limit), start: order.opened };
  }).sort((a, b) => b.late - a.late || String(a.start ?? '').localeCompare(String(b.start ?? '')));
  // Falta já resolvida: só conta como aberto o que já existia no dia. O que veio depois explica a demora, mas é cobertura.
  const open = known.filter(order => order.start === null || order.start <= when), late = open.filter(order => order.late), first = late[0] ?? open[0] ?? known[0] ?? null;
  const sum = list => list.reduce((total, order) => total + order.quantity, 0), reasons = [];
  if (!late.length && open.some(order => order.unknown) && sum(open) >= missing) reasons.push('semdata');
  else {
    if (sum(late) < missing || late.some(order => order.coverage !== null && order.coverage * SHORTAGE_RULE.month < order.limit)) reasons.push('cobertura');
    if (late.some(order => order.type === 'OC')) reasons.push('compras');
    if (late.some(order => order.type === 'OP')) reasons.push('producao');
  }
  const { start: _start, unknown: _unknown, ...order } = first ?? {};
  return { reasons, order: first ? { ...order, after: !open.includes(first) } : null, others: Math.max(0, open.length - 1) };
}

// OPs das hélices, por produto. O lote separado conta a data da OP de origem; lote da carga inicial só tem a data da carga.
export async function readHeliceShortageOrders(client, ids) {
  const orders = (await readHeliceOrders(client, ids)).filter(order => !order.kind), byId = new Map(orders.map(order => [order.id, order])), result = new Map();
  const rootOf = order => { const seen = new Set(); while (order.parent_id && byId.has(order.parent_id) && !seen.has(order.id)) { seen.add(order.id); order = byId.get(order.parent_id); } return order; };
  for (const order of orders) {
    const active = ['open', 'waiting'].includes(order.status);
    if (!active && !(order.status === 'completed' && order.finished_at)) continue;
    const root = rootOf(order);
    result.set(order.product_id, [...(result.get(order.product_id) ?? []), { type: 'OP', number: root.number, opened: root.created_at, exact: !root.origin, quantity: active ? order.remaining_quantity : order.finished_quantity ?? 0, closed: active ? null : order.finished_at }]);
  }
  return result;
}

// OPs e OCs de suprimentos, por SKU: linhas em aberto e o que já chegou (Entradas OK). Kit conta pelo kit que o pedido ainda completa.
export function supplyShortageOrders({ lines = [], history = [], kits = {}, positions }) {
  const result = new Map(), add = (sku, order) => result.set(sku, [...(result.get(sku) ?? []), { ...order, exact: Boolean(order.opened) }]);
  const typeOf = line => lineOrigin(line) === 'produzido' ? 'OP' : 'OC';
  for (const line of lines) if (!line.kit) add(supplySku(line.sku), { type: typeOf(line), number: line.order, opened: line.date, quantity: line.pending, closed: null, arrived: Boolean(line.arrived) });
  for (const entry of history) if (!entry.kit && entry.type === 'recebido') add(supplySku(entry.sku), { type: typeOf(entry), number: entry.order, opened: entry.date, quantity: entry.quantity, closed: entry.at ?? entry.day });
  for (const order of kitOrders({ lines, history, kits, positions })) {
    if (!order.key) continue;
    const mine = item => item.kit && !item.whole_kit && item.kit + '|' + (item.order ?? item.date ?? '') === order.key, own = lines.filter(mine), log = history.filter(mine), any = own[0] ?? log[0];
    if (!any) continue;
    const opened = [...own, ...log].map(item => item.date).filter(Boolean).sort()[0] ?? null, closed = own.length ? null : log.map(entry => dayOf(entry.at ?? entry.day)).filter(Boolean).sort().at(-1) ?? null;
    add(order.kit, { type: typeOf(any), number: any.order, opened, quantity: own.length ? order.possible - order.done : order.possible, closed, arrived: own.length > 0 && own.every(line => line.arrived) });
  }
  return result;
}

// Saldo livre de cada item em cada Atualizar PCP, só dos itens pedidos e até 180 dias atrás.
export async function readFreeStates(client, ids, now = new Date()) {
  const states = new Map();
  if (!ids.length) return states;
  const rows = (await client.query(`SELECT i.imported_at AS at,line->>'productId' AS product_id,line->>'current' AS current,line->'metrics'->>'expected_outgoing_quantity' AS sold
    FROM public.product_catalog_imports i CROSS JOIN LATERAL jsonb_array_elements(i.result->'changes') AS line
    WHERE i.source_schema='tiny_stock_v1' AND i.status='completed' AND i.imported_at>=$1 AND line->>'productId'=ANY($2::text[]) ORDER BY i.imported_at,i.id`, [new Date(now.getTime() - 180 * 86400000), ids])).rows;
  for (const { product_id, at, current, sold } of rows) if (current !== null) states.set(product_id, [...(states.get(product_id) ?? []), { at, free: Number(current) - Number(sold ?? 0) }]);
  return states;
}
