import { withConnection } from './database.js';
import { attachTinyStockMetrics } from './tiny-stock-metrics.js';

// Suprimentos → Análise de Produção (23/12/2026): todo produto ativo que não é hélice, bruto nem bucha. Só leitura.
// Livre = físico − vendido, como o Estoque 1 das hélices. Sem média mensal desses itens não há cobertura nem sugestão de OP.
export const HELICE_LINE_TYPES = Object.freeze(['Hélice usinada', 'Hélice bruta', 'Bucha']);
const numeric = value => value === null || value === undefined || value === '' || !Number.isFinite(Number(value)) ? null : Number(value);

// Primeiro o vendido sem saldo; depois o físico negativo sem venda, que é acerto de saldo na origem e não falta de produção.
const rank = row => row.free === null || row.free >= 0 ? 2 : row.sold > 0 ? 0 : 1;
export function buildSupplyRows(items) {
  return items.filter(item => !HELICE_LINE_TYPES.includes(item.item_type)).map(item => {
    const physical = numeric(item.physical_quantity), sold = numeric(item.expected_outgoing_quantity);
    return { id: item.id, sku: item.primary_sku, description: item.description, type: item.item_type ?? 'Sem tipo', unit: item.unit, physical, sold,
      free: physical === null || sold === null ? null : Math.round((physical - sold) * 1000) / 1000, has_bom: Boolean(item.has_bom), has_routing: Boolean(item.has_routing) };
  }).sort((a, b) => rank(a) - rank(b) || (rank(a) < 2 ? a.free - b.free : 0) || (b.sold ?? 0) - (a.sold ?? 0) || a.description.localeCompare(b.description, 'pt-BR'));
}

export async function getSupplyAnalysis() {
  return withConnection(async client => {
    const items = (await client.query(`SELECT i.id,i.primary_sku,i.description,i.item_type,i.unit,s.physical_quantity,s.stock_authority,
      EXISTS(SELECT 1 FROM public.product_bom_lines b WHERE b.parent_product_id=i.id) AS has_bom,
      EXISTS(SELECT 1 FROM public.product_routing_steps r WHERE r.product_id=i.id) AS has_routing
      FROM public.master_items i LEFT JOIN public.product_stock_balances s ON s.product_id=i.id
      WHERE i.status='active' AND (i.item_type IS NULL OR i.item_type<>ALL($1::text[]))`, [HELICE_LINE_TYPES])).rows;
    await attachTinyStockMetrics(client, items);
    return { rows: buildSupplyRows(items) };
  });
}
