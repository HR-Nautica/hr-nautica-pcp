import { readHeliceOrders } from './helice-order-store.js';
import { keepReceiptsOutsideTiny, readLeavingReceipts } from './supply-program.js';
import { outsideTiny } from './tiny-position.js';

// Hélice finalizada e suprimento recebido contam no estoque livre até a próxima posição do Tiny. Quando ela chega, o Atualizar PCP
// pergunta se já foram lançados: sem isso, a peça lançada só depois da exportação sumia da conta e a sugestão pedia tudo de novo.
// `moves`: itens com físico nesta planilha: { productId, sku, itemType, from: posição atual, to: posição da planilha }.
export async function readPosting(client, moves) {
  const known = moves.filter(move => move.from), helices = new Map(known.filter(move => move.itemType === 'Hélice usinada').map(move => [move.productId, move]));
  const orders = helices.size ? (await readHeliceOrders(client, [...helices.keys()])).filter(order => {
    const move = helices.get(order.product_id), entry = { at: order.finished_at, in_tiny: order.in_tiny, not_in_tiny_at: order.not_in_tiny_at };
    return move && !order.kind && order.status === 'completed' && order.finished_quantity > 0 && outsideTiny(entry, move.from) && !outsideTiny(entry, move.to);
  }) : [];
  const receipts = await readLeavingReceipts(client, known.filter(move => !['Hélice usinada', 'Hélice bruta', 'Bucha'].includes(move.itemType)));
  const rows = [
    ...orders.map(order => ({ key: 'op:' + order.id, product_id: order.product_id, sku: order.sku, description: order.description, source: order.number, quantity: order.finished_quantity, at: order.finished_at })),
    ...receipts.rows
  ].sort((a, b) => a.sku.localeCompare(b.sku, 'pt-BR') || a.key.localeCompare(b.key));
  return { rows, orders, receipts };
}

// Grava as que ainda não estão no Tiny: continuam contando até a próxima posição.
export async function keepOutsideTiny(client, posting, keys, position, actor) {
  const kept = new Set(keys);
  for (const order of posting.orders.filter(item => kept.has('op:' + item.id))) {
    const saved = { ...order, not_in_tiny_at: position, version: order.version + 1 };
    const row = (await client.query(`UPDATE public.app_state SET value=$2,version=$3,updated_at=clock_timestamp()
      WHERE key LIKE 'hrn_helice_order_v1:%' AND value::jsonb->>'id'=$1 RETURNING key`, [order.id, JSON.stringify(saved), saved.version])).rows[0];
    await client.query('INSERT INTO public.audit_log(state_key,action,version,payload,actor,created_at) VALUES($1,$2,$3,$4,$5,clock_timestamp())',
      [row.key, 'FORA_TINY', saved.version, JSON.stringify({ number: order.number, quantity: order.finished_quantity, position }), actor]);
  }
  await keepReceiptsOutsideTiny(client, posting.receipts, kept, position, actor);
}
