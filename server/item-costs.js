import { supplySku } from './supply-program.js';

// Custo médio de cada item, lido da planilha do Tiny no Atualizar PCP. Usado só na aba Diretoria; nenhuma conta do PCP depende dele.
export const COSTS_KEY = 'hrn_custos_v1';
export async function readCosts(client) {
  const row = (await client.query('SELECT value FROM public.app_state WHERE key=$1', [COSTS_KEY])).rows[0];
  return row ? JSON.parse(row.value) : { items: {}, file_name: null, updated_at: null };
}
// costs: Map(SKU → { cost, unit }). Item listado sem custo perde o antigo; item fora da planilha mantém o último.
export async function saveCosts(client, costs, { fileName }, actor) {
  const previous = await readCosts(client), items = { ...previous.items };
  for (const [sku, { cost, unit }] of costs) { if (cost > 0) items[supplySku(sku)] = { cost, unit }; else delete items[supplySku(sku)]; }
  const source = { file_name: fileName, updated_by: actor, updated_at: new Date().toISOString() };
  const { version } = (await client.query('INSERT INTO public.app_state(key,value,version,updated_at) VALUES($1,$2,1,clock_timestamp()) ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value,version=app_state.version+1,updated_at=clock_timestamp() RETURNING version', [COSTS_KEY, JSON.stringify({ ...source, items })])).rows[0];
  await client.query('INSERT INTO public.audit_log(state_key,action,version,payload,actor,created_at) VALUES($1,$2,$3,$4,$5,clock_timestamp())', [COSTS_KEY, 'CUSTO_MEDIO', version, JSON.stringify({ ...source, items: costs.size }), actor]);
}
