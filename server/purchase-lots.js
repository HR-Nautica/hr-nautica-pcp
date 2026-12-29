import { transaction } from './database.js';
import { CatalogError } from './product-catalog.js';
import { consumableGroup, controlUnits, tinyUnits } from './consumo-stock.js';
import { unitFactor } from './supply-bom.js';
import { HELICE_LINE_TYPES, supplySku } from './supply-program.js';

// Lote mínimo de compra de cada material (decisão do responsável em 29/12/2026). Guarda a unidade informada: se a do estoque mudar, converte ou deixa de valer.
export const LOTS_KEY = 'hrn_compra_lotes_v1';
// Latão: 100 kg para todos, até alguém informar outro no item.
const DEFAULTS = { latao: { quantity: 100, unit: 'KG' } };

const readState = async client => { const row = (await client.query('SELECT value FROM public.app_state WHERE key=$1', [LOTS_KEY])).rows[0]; return row ? JSON.parse(row.value) : { items: {} }; };
const groupOf = row => consumableGroup({ primary_sku: row.sku, description: row.description, item_type: row.type });

// (linha de suprimento, unidade do estoque) → lote mínimo nessa unidade, ou null.
export async function readLots(client) {
  const { items } = await readState(client);
  return (row, unit) => {
    const lot = items[row.id] ?? DEFAULTS[groupOf(row)], factor = lot && String(unit ?? '').trim() ? unitFactor(lot.unit, unit) : null;
    return factor && lot.quantity > 0 ? Math.round(lot.quantity * factor * 1e4) / 1e4 : null;
  };
}

// quantity null apaga o informado e volta ao padrão do grupo; zero é "sem lote mínimo".
// Usada também na compra pelo volume mínimo (supply-purchase.js): a unidade é a do pedido.
export async function writeLot(client, { sku: wanted, id = null, quantity, unit = null }, actor) {
  await client.query("SELECT pg_advisory_xact_lock(hashtext('compra-lotes-v1'))");
  const items = (await client.query("SELECT id,primary_sku,description,item_type,unit FROM public.master_items WHERE status='active' AND ($1::uuid IS NULL OR id=$1)", [id])).rows, item = id ? items[0] : items.find(row => supplySku(row.primary_sku) === supplySku(wanted));
  if (!item || HELICE_LINE_TYPES.includes(item.item_type)) throw new CatalogError('Material não encontrado.', 'LOT_ITEM_INVALID', 404);
  const sku = supplySku(item.primary_sku), tube = consumableGroup(item) === 'tubo';
  unit ??= (await controlUnits(client))[sku] ?? (tube ? 'M' : (await tinyUnits(client))[sku] ?? item.unit);
  const state = await readState(client), previous = state.items[item.id] ?? null;
  if (quantity === null) delete state.items[item.id];
  else state.items[item.id] = { quantity, unit, by: actor, at: new Date().toISOString() };
  const { version } = (await client.query('INSERT INTO public.app_state(key,value,version,updated_at) VALUES($1,$2,1,clock_timestamp()) ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value,version=app_state.version+1,updated_at=clock_timestamp() RETURNING version', [LOTS_KEY, JSON.stringify(state)])).rows[0];
  await client.query('INSERT INTO public.audit_log(state_key,action,version,payload,actor,created_at) VALUES($1,$2,$3,$4,$5,clock_timestamp())', [LOTS_KEY, 'COMPRA_LOTE', version, JSON.stringify({ product_id: item.id, sku, quantity, unit, previous }), actor]);
  return { sku: item.primary_sku, quantity, unit };
}
export async function saveLot(input, actor) {
  const { productId, quantity } = input ?? {};
  if (typeof actor !== 'string' || !actor.trim() || actor.length > 100) throw new CatalogError('Usuário inválido.');
  if (!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(String(productId))) throw new CatalogError('Item inválido.');
  if (quantity !== null && (typeof quantity !== 'number' || !Number.isFinite(quantity) || quantity < 0 || quantity > 1e6)) throw new CatalogError('Lote mínimo: informe um número a partir de zero.');
  return transaction(client => writeLot(client, { id: productId, quantity }, actor));
}
