import { normalizeIdentifier } from './production-board.js';

// A planilha PCP liga hélice, bruto e bucha pelo texto do SKU. Aqui o texto é levado ao cadastro atual (auditoria de 27/12/2026, A2):
// SKU trocado segue o histórico; SKU que ainda existe vale como está, mesmo que já tenha sido de outro item.
export async function readSkuNames(client, skus) {
  const wanted = [...new Set(skus.map(normalizeIdentifier))].filter(Boolean);
  const rows = wanted.length ? (await client.query(`SELECT i.primary_sku_normalized AS asked,i.primary_sku AS sku,i.status FROM public.master_items i WHERE i.primary_sku_normalized=ANY($1::text[])
    UNION ALL SELECT * FROM (SELECT DISTINCT ON (h.old_primary_sku_normalized) h.old_primary_sku_normalized,i.primary_sku,i.status
      FROM public.master_item_sku_history h JOIN public.master_items i ON i.id=h.item_id
      WHERE h.old_primary_sku_normalized=ANY($1::text[]) AND NOT EXISTS (SELECT 1 FROM public.master_items m WHERE m.primary_sku_normalized=h.old_primary_sku_normalized)
      ORDER BY h.old_primary_sku_normalized,h.changed_at DESC) renamed`, [wanted])).rows : [];
  const found = new Map(rows.map(row => [row.asked, row]));
  return { current: sku => found.get(normalizeIdentifier(sku))?.sku ?? sku, inactive: sku => found.get(normalizeIdentifier(sku))?.status === 'inactive' };
}

// Linhas da planilha com o SKU de hoje.
export function renameHelices(names, helices) {
  const literal = new Set(helices.map(entry => normalizeIdentifier(entry.sku)));
  return helices.map(entry => ({ ...entry, sku: names.current(entry.sku), renamed: normalizeIdentifier(names.current(entry.sku)) !== normalizeIdentifier(entry.sku) }))
    // SKU novo já escrito na planilha: vale a linha dele.
    .filter(entry => !entry.renamed || !literal.has(normalizeIdentifier(entry.sku))).map(({ renamed: _renamed, ...entry }) => entry);
}
// Inativa sai da conta: não pede mais bruto nem bucha.
export const followHelices = (names, helices) => renameHelices(names, helices.filter(entry => !names.inactive(entry.sku)));

// Um vínculo por hélice (auditoria, A3): o cadastro (BOM) manda, porque é ele que a OP baixa; sem bruto ativo na BOM, vale a planilha
// atual; sem ela, a carga inicial. `conflicts`: cadastro e planilha com brutos diferentes.
export function linkBrutos({ items, sheet = [], initial = {}, activeBrutos }) {
  const own = new Map(items.map(item => [normalizeIdentifier(item.primary_sku), (item.raw_products ?? []).filter(raw => activeBrutos.has(raw.id))]).filter(([, raws]) => raws.length));
  const listed = new Set(sheet.map(entry => normalizeIdentifier(entry.sku))), links = {}, conflicts = [];
  const add = (code, sku) => { const list = links[code] ??= []; if (!list.includes(sku)) list.push(sku); };
  for (const entry of sheet) {
    const raws = own.get(normalizeIdentifier(entry.sku));
    if (!raws) add(entry.bruto_code, entry.sku);
    else if (!raws.some(raw => normalizeIdentifier(raw.sku) === normalizeIdentifier(entry.bruto_code))) conflicts.push({ sku: entry.sku, catalog: raws.map(raw => raw.sku), sheet: entry.bruto_code });
  }
  for (const [code, skus] of Object.entries(initial)) for (const sku of skus) if (!own.has(normalizeIdentifier(sku)) && !listed.has(normalizeIdentifier(sku))) add(code, sku);
  return { links, conflicts };
}
