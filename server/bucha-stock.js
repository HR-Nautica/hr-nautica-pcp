import { normalizeIdentifier } from './production-board.js';
import { readSkuNames, renameHelices } from './sku-links.js';

// Baixa das buchas (autorizada pelo responsável em 27/12/2026): ao registrar o Embuchamento saem do estoque as buchas das
// hélices aprovadas e do refugo; as em espera saem quando forem registradas. Mesma transação, uma única vez por apontamento.
// Só vale depois do primeiro inventário das buchas (saveBuchaInventory, em bucha-analysis.js), que grava esta chave.
export const BUCHA_DEBIT_KEY = 'hrn_bucha_baixa_v1';
const PLANILHA_KEY = 'hrn_bucha_planilha_v1';

export async function readBuchaDebit(client) {
  const row = (await client.query('SELECT value FROM public.app_state WHERE key=$1', [BUCHA_DEBIT_KEY])).rows[0];
  return row ? JSON.parse(row.value) : null;
}

// Mesmo vínculo hélice → bucha do consumo mensal (aba Estoque Buchas). null = baixa desligada; [] = hélice sem bucha.
// O saldo pode ficar negativo: a peça já foi montada, então o apontamento não é barrado e o inventário mostra a diferença.
export async function consumeBuchas(client, order, pieces, actor) {
  if (!pieces || !await readBuchaDebit(client)) return null;
  const row = (await client.query('SELECT value FROM public.app_state WHERE key=$1', [PLANILHA_KEY])).rows[0];
  const links = (row ? JSON.parse(row.value).helices : null) ?? [];
  // SKU trocado depois da planilha ou da abertura da OP: os dois lados são levados ao nome de hoje.
  const needs = new Map(), names = await readSkuNames(client, [order.sku, ...links.map(link => link.sku)]), sku = normalizeIdentifier(names.current(order.sku));
  for (const link of renameHelices(names, links)) {
    if (normalizeIdentifier(link.sku) === sku && link.per_helice > 0) needs.set(link.bucha_code, (needs.get(link.bucha_code) ?? 0) + link.per_helice * pieces);
  }
  const moved = [];
  for (const [code, quantity] of [...needs].sort(([a], [b]) => a.localeCompare(b))) {
    const saved = (await client.query(`UPDATE public.product_stock_balances s SET physical_quantity=COALESCE(s.physical_quantity,0)-$2::numeric,
      version=s.version+1,updated_at=clock_timestamp(),source_position_at=clock_timestamp(),updated_by=$3
      FROM public.master_items i WHERE i.id=s.product_id AND i.primary_sku_normalized=$1 AND i.item_type='Bucha' AND s.stock_authority='erp'
      RETURNING s.product_id,s.physical_quantity`, [code, quantity, actor])).rows[0];
    const current = saved ? Number(saved.physical_quantity) : null;
    moved.push({ sku: code, product_id: saved?.product_id ?? null, quantity, previous: saved ? current + quantity : null, current });
  }
  return moved;
}
