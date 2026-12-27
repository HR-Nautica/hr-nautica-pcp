import { randomUUID } from 'node:crypto';
import { calculateStockPlanning } from './stock-planning.js';
import { currentBuchaOrder } from './production-stages.js';
import { outsideTiny } from './tiny-position.js';

// Registros versionados no PostgreSQL existente. Esta chave não admite escrita pela API genérica.
export const HELICE_ORDER_PREFIX = 'hrn_helice_order_v1:';
export async function readHeliceOrders(client, productIds = null) {
  const result = await client.query(`SELECT value FROM public.app_state WHERE key LIKE 'hrn_helice_order_v1:%'
    ${productIds ? "AND value::jsonb->>'product_id'=ANY($1::text[])" : ''} ORDER BY key`, productIds ? [productIds] : []);
  return result.rows.map(row => currentBuchaOrder(typeof row.value === 'string' ? JSON.parse(row.value) : row.value))
    .sort((a,b)=>(b.completed_stage_count||0)-(a.completed_stage_count||0)||a.number.localeCompare(b.number));
}
// Hélice finalizada depois da última posição do Tiny: já está pronta, mas o físico importado ainda não a contém.
// Sai da conta quando o Atualizar PCP (ou o inventário) trouxer uma posição mais nova. `in_tiny`: já lançada no Tiny ao finalizar.
// `not_in_tiny_at`: confirmada fora do Tiny no Atualizar PCP (tiny-posting.js); continua contando.
const awaitingTiny = (orders, position) => orders.filter(order => !order.kind && order.status === 'completed' && outsideTiny({ at: order.finished_at, in_tiny: order.in_tiny, not_in_tiny_at: order.not_in_tiny_at }, position))
  .reduce((sum, order) => sum + (order.finished_quantity ?? 0), 0);

export async function attachHeliceOrders(client, items) {
  if(!items.length)return items;
  const ids=items.map(item=>item.id),orders=await readHeliceOrders(client,ids);
  const positions=new Map((await client.query('SELECT product_id,source_position_at FROM public.product_stock_balances WHERE product_id=ANY($1::uuid[])',[ids])).rows.map(row=>[row.product_id,row.source_position_at]));
  for(const item of items){
    item.open_orders = orders.filter(order => order.product_id === item.id && ['open', 'waiting'].includes(order.status));
    // Lote em espera continua sendo peça desta OP: fora da soma, a sugestão pediria tudo de novo.
    const pending = item.open_orders.reduce((sum, order) => sum + order.remaining_quantity, 0);
    item.awaiting_tiny_quantity = awaitingTiny(orders.filter(order => order.product_id === item.id), positions.get(item.id));
    calculateStockPlanning(item, pending);
    item.incoming_quantity = item.open_orders.length ? pending : null;
  }
  return items;
}
// OPs de bruto ou bucha abertas pela tela para um produto (sem carga de planilha, lote separado ou cancelada), para open-guard.js.
export const openedOrders = async (client, kind, productId) => (await readHeliceOrders(client, [productId]))
  .filter(order => order.kind === kind && !order.parent_id && !order.origin && order.status !== 'cancelled')
  .map(order => ({ number: order.number, sku: order.sku, quantity: order.quantity, by: order.created_by, at: order.created_at }));
export async function recordHeliceOrder(client, {requestId,product,quantity,routing,consumption,suggestedQuantity,startStage=0,batch=null},actor){
  const counterKey='hrn_helice_order_counter_v1';
  const counter=(await client.query('SELECT value FROM public.app_state WHERE key=$1 FOR UPDATE',[counterKey])).rows[0];
  const number=Number(counter?JSON.parse(counter.value):0)+1;
  await client.query('INSERT INTO public.app_state(key,value,version,updated_at) VALUES($1,$2,1,clock_timestamp()) ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value,version=app_state.version+1,updated_at=clock_timestamp()',[counterKey,JSON.stringify(number)]);
  const order={id:randomUUID(),number:'OPH-'+String(number).padStart(6,'0'),product_id:product.id,sku:product.primary_sku,description:product.description,unit:product.unit,quantity,remaining_quantity:quantity,status:'open',completed_stage_count:startStage,current_stage:startStage?routing[startStage]:null,...(startStage?{start_stage_count:startStage}:{}),routing,consumption,suggested_quantity:suggestedQuantity,created_by:actor,created_at:new Date().toISOString(),version:1,request_id:requestId,...(batch?{batch}:{})};
  const key=HELICE_ORDER_PREFIX+requestId,payload=JSON.stringify(order);
  await client.query('INSERT INTO public.app_state(key,value,version,updated_at) VALUES($1,$2,1,clock_timestamp())',[key,payload]);
  await client.query("INSERT INTO public.audit_log(state_key,action,version,payload,actor,created_at) VALUES($1,'OPEN_OP',1,$2,$3,clock_timestamp())",[key,payload,actor]);
  return order;
}
