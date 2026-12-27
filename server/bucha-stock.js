import { normalizeIdentifier } from './production-board.js';
import { readSkuNames, renameHelices } from './sku-links.js';
import { BUSHING_STAGE } from './production-stages.js';

// Baixa das buchas (autorizada pelo responsável em 27/12/2026): ao registrar o Embuchamento saem do estoque as buchas das
// hélices aprovadas e do refugo; as em espera saem quando forem registradas. Mesma transação, uma única vez por apontamento.
// Só vale depois do primeiro inventário das buchas (saveBuchaInventory, em bucha-analysis.js), que grava esta chave.
export const BUCHA_DEBIT_KEY = 'hrn_bucha_baixa_v1';
const PLANILHA_KEY = 'hrn_bucha_planilha_v1';

export async function readBuchaDebit(client) {
  const row = (await client.query('SELECT value FROM public.app_state WHERE key=$1', [BUCHA_DEBIT_KEY])).rows[0];
  return row ? JSON.parse(row.value) : null;
}

// Buchas por peça de cada hélice (Map SKU → Map bucha → quantidade) e saldo pronto de cada bucha. Só leitura.
export async function readBuchaSupply(client, skus) {
  const row = (await client.query('SELECT value FROM public.app_state WHERE key=$1', [PLANILHA_KEY])).rows[0];
  const links = (row ? JSON.parse(row.value).helices : null) ?? [], names = await readSkuNames(client, [...skus, ...links.map(link => link.sku)]), needs = new Map();
  const bySku = new Map();
  for (const link of renameHelices(names, links)) if (link.per_helice > 0) bySku.set(normalizeIdentifier(link.sku), [...bySku.get(normalizeIdentifier(link.sku)) ?? [], link]);
  for (const sku of new Set(skus)) {
    const pieces = new Map();
    for (const link of bySku.get(normalizeIdentifier(names.current(sku))) ?? []) pieces.set(link.bucha_code, (pieces.get(link.bucha_code) ?? 0) + link.per_helice);
    needs.set(sku, pieces);
  }
  const codes = [...new Set([...needs.values()].flatMap(pieces => [...pieces.keys()]))];
  const rows = codes.length ? (await client.query(`SELECT i.primary_sku_normalized AS code,s.physical_quantity FROM public.master_items i JOIN public.product_stock_balances s ON s.product_id=i.id
    WHERE i.item_type='Bucha' AND i.status='active' AND s.physical_quantity IS NOT NULL AND i.primary_sku_normalized=ANY($1::text[])`, [codes])).rows : [];
  return { needs, stock: new Map(rows.map(entry => [entry.code, Number(entry.physical_quantity)])) };
}

// Aviso ao lado da data prevista (auditoria de 27/12/2026, A12): peças do lote sem bucha pronta hoje. As buchas em estoque atendem os
// lotes na ordem das datas. Não muda a data nem a sugestão de OP de bucha. Bucha sem saldo informado não gera aviso.
export function markBuchaShortage({ cards, paths, forecasts, needs, stock }) {
  const left = new Map(stock), forecastOf = card => forecasts.get(card.id);
  const lots = cards.filter(card => card.kind === 'helice' && forecastOf(card)?.status === 'dated' && paths.get(card.id)?.includes(BUSHING_STAGE))
    .sort((a, b) => forecastOf(a).date.localeCompare(forecastOf(b).date) || b.stage - a.stage || a.stage_rank - b.stage_rank);
  for (const card of lots) {
    const forecast = forecastOf(card), pieces = [...needs.get(card.sku) ?? []].filter(([code]) => left.has(code));
    const covered = Math.min(forecast.pieces, ...pieces.map(([code, each]) => Math.max(0, Math.floor(left.get(code) / each + 1e-9))));
    for (const [code, each] of pieces) left.set(code, left.get(code) - covered * each);
    if (covered < forecast.pieces) forecast.bucha_missing = forecast.pieces - covered;
  }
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
