import { createHash } from 'node:crypto';
import XLSX from 'xlsx';
import { transaction, withConnection } from './database.js';
import { readCosts } from './item-costs.js';
import { CatalogError } from './product-catalog.js';
import { hasSheet, readTable, supplySku } from './supply-program.js';

// Custos da planilha do balanço patrimonial, enviada todo mês na aba Diretoria (pedido do responsável em 30/12/2026).
// Cada mês fica em uma chave própria; vale o mês mais recente, e o custo médio do Tiny cobre só o que não estiver nele.
export const COST_SHEET_PREFIX = 'hrn_custos_balanco_';
export const COST_TABS = Object.freeze({ helices: 'custos+Helices', geral: 'vis>fin.ATUAL', estoque: 'Visão Financeira do Estoque' });
const LOCK = "SELECT pg_advisory_xact_lock(hashtext('custos-balanco-v1'))", MONTH = /^20\d{2}-(0[1-9]|1[0-2])$/;
const text = (value, max = 200) => String(value ?? '').trim().slice(0, max), positive = value => typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null;
const isHelice = description => /^h[ée]lice\b(?!\s+bruta)/i.test(description);
const keyOf = month => COST_SHEET_PREFIX + month.replace('-', '_');
const thisMonth = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit' }).format(new Date()).slice(0, 7);

// O nome do arquivo traz a data: "Visao_Financeira_estoque_ 01.12.26.xlsx" é dezembro de 2026.
export function monthFromName(name, fallback = thisMonth()) {
  const found = /(?:^|\D)(\d{1,2})[.\-_/ ](\d{1,2})[.\-_/ ](20\d{2}|\d{2})(?!\d)/.exec(String(name ?? ''));
  const month = found ? `${found[3].length === 2 ? '20' + found[3] : found[3]}-${found[2].padStart(2, '0')}` : '';
  return MONTH.test(month) && month <= fallback ? month : fallback;
}

// A hélice tem dois custos (regra do responsável em 30/12/2026). Bruta: o alumínio, na aba custos+Helices. Pronta, no estoque: o da vis>fin.ATUAL,
// que já inclui o alumínio, a bucha, a caixa e a pintura. O da bruta fica à parte, em `raw`, e nunca vale como custo da hélice pronta.
// Coquilhas, buchas e os outros itens da custos+Helices usam o custo dela, como o Resumo SKU da planilha; o resto usa a vis>fin.ATUAL.
// A vis>fin.ATUAL não lista item com estoque negativo: o custo dele vem da aba Visão Financeira do Estoque, quando ela existe.
export function parseCostSheet(buffer) {
  let book;
  try { book = XLSX.read(buffer, { type: 'buffer', cellFormula: false, cellHTML: false, bookVBA: false }); }
  catch { throw new CatalogError('Não foi possível ler a planilha. Envie o arquivo .xlsx ou .xlsm original.'); }
  const general = readTable(book, COST_TABS.geral, ['Código (SKU)', 'Valor unitário', 'Valor total']), helices = readTable(book, COST_TABS.helices, ['Código (SKU)', 'Custo']);
  const items = {}, raw = {}, listed = new Map();
  let total = 0;
  const add = (table, tab, column, name) => {
    for (const row of table.rows) {
      const sku = supplySku(table.get(row, 'Código (SKU)'));
      if (!sku) continue;
      if (tab === 'geral') { const value = table.get(row, 'Valor total'); if (typeof value === 'number' && Number.isFinite(value)) total += value; }
      const description = text(table.get(row, name)), cost = positive(table.get(row, column));
      if (!listed.get(sku)) listed.set(sku, description);
      if (cost && tab === 'helices' && isHelice(description)) raw[sku] ??= cost;
      else if (cost && !Object.hasOwn(items, sku)) items[sku] = { cost, unit: text(table.get(row, 'Unidade'), 20).toUpperCase() || null, tab };
    }
  };
  add(helices, 'helices', 'Custo', 'Descrição');
  add(general, 'geral', 'Valor unitário', 'Produto');
  if (hasSheet(book, COST_TABS.estoque)) add(readTable(book, COST_TABS.estoque, ['Código (SKU)', 'Valor unitário']), 'estoque', 'Valor unitário', 'Produto');
  if (!Object.keys(items).length) throw new CatalogError('A planilha não tem nenhum custo. Abra no Excel, salve de novo e envie.');
  return { items, raw, listed, total: Math.round(total * 100) / 100 };
}

// Do mês mais recente para o mais antigo.
async function readSheets(client, limit = null) {
  const rows = (await client.query("SELECT value,version FROM public.app_state WHERE left(key,length($1))=$1 ORDER BY key DESC LIMIT $2", [COST_SHEET_PREFIX, limit])).rows;
  return rows.map(row => ({ ...JSON.parse(row.value), version: row.version }));
}
// Custo que vale para cada item: { cost, unit, source: 'helices' | 'geral' | 'estoque' | 'tiny' }.
export function mergeCosts(sheet, tiny) {
  const items = {};
  for (const [sku, { cost, unit }] of Object.entries(tiny ?? {})) items[sku] = { cost, unit, source: 'tiny' };
  for (const [sku, { cost, unit, tab }] of Object.entries(sheet ?? {})) items[sku] = { cost, unit, source: tab };
  return items;
}
export async function readCurrentCosts(client) {
  const [sheet] = await readSheets(client, 1), tiny = await readCosts(client);
  return { items: mergeCosts(sheet?.items, tiny.items), month: sheet?.month ?? null, file_name: sheet?.file_name ?? null, updated_at: sheet?.updated_at ?? null, tiny_at: tiny.updated_at };
}

const products = async client => new Map((await client.query('SELECT primary_sku,description FROM public.master_items')).rows.map(row => [supplySku(row.primary_sku), row.description]));

export async function importCostSheet(buffer, { actor, fileName, preview = true, month, expectedPlan } = {}) {
  if (typeof actor !== 'string' || !actor.trim()) throw new CatalogError('Usuário inválido.');
  if (!Buffer.isBuffer(buffer) || !buffer.length) throw new CatalogError('Arquivo vazio.');
  const parsed = parseCostSheet(buffer), name = text(fileName) || 'planilha', hash = createHash('sha256').update(buffer).digest('hex');
  return transaction(async client => {
    await client.query(LOCK);
    const sheets = await readSheets(client), tiny = await readCosts(client);
    const planToken = createHash('sha256').update([hash, tiny.updated_at, ...sheets.map(sheet => sheet.month + ':' + sheet.version)].join('|')).digest('hex');
    if (!preview) {
      if (!MONTH.test(String(month ?? '')) || month > thisMonth()) throw new CatalogError('Escolha o mês da planilha, até o mês atual.');
      if (planToken !== expectedPlan) throw new CatalogError('Os custos mudaram desde a conferência. Envie a planilha novamente.', 'COST_SHEET_STALE', 409);
      const source = { month, file_name: name, file_hash: hash, updated_by: actor, updated_at: new Date().toISOString(), total: parsed.total }, key = keyOf(month);
      const { version } = (await client.query('INSERT INTO public.app_state(key,value,version,updated_at) VALUES($1,$2,1,clock_timestamp()) ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value,version=app_state.version+1,updated_at=clock_timestamp() RETURNING version', [key, JSON.stringify({ ...source, items: parsed.items, raw: parsed.raw })])).rows[0];
      await client.query('INSERT INTO public.audit_log(state_key,action,version,payload,actor,created_at) VALUES($1,$2,$3,$4,$5,clock_timestamp())', [key, 'CUSTO_BALANCO', version, JSON.stringify({ month, file_name: name, file_hash: hash, items: Object.keys(parsed.items).length }), actor]);
      return { month, items: Object.keys(parsed.items).length };
    }
    const known = await products(client), current = mergeCosts(sheets[0]?.items, tiny.items), entries = Object.entries(parsed.items), describe = sku => ({ sku, description: known.get(sku) ?? parsed.listed.get(sku) ?? '' });
    const changes = entries.flatMap(([sku, { cost }]) => { const before = current[sku]?.cost; return before && Math.abs(cost - before) / before >= 0.01 ? [{ ...describe(sku), before, after: cost, ratio: Math.max(cost / before, before / cost) }] : []; }).sort((a, b) => b.ratio - a.ratio || a.sku.localeCompare(b.sku));
    return { fileName: name, planToken, month: monthFromName(name), limit: thisMonth(), saved: sheets.map(sheet => sheet.month), items: entries.length, raw: Object.keys(parsed.raw).length, total: parsed.total,
      created: entries.filter(([sku]) => !current[sku]).length, changed: changes.length, changes: changes.slice(0, 100).map(({ ratio: _ratio, ...item }) => item),
      without: [...parsed.listed.keys()].filter(sku => !parsed.items[sku]).map(sku => ({ ...describe(sku), tiny: Boolean(tiny.items[sku]) })), unknown: entries.filter(([sku]) => !known.has(sku)).map(([sku]) => describe(sku)) };
  });
}

export const getCostSheets = () => withConnection(async client => {
  const sheets = await readSheets(client), tiny = await readCosts(client), known = await products(client), [last, before] = sheets;
  const items = Object.entries(mergeCosts(last?.items, tiny.items)).filter(([sku]) => known.has(sku)).map(([sku, item]) => ({ sku, description: known.get(sku), ...item, tiny: tiny.items[sku]?.cost ?? null, previous: before?.items[sku]?.cost ?? null, raw: last?.raw?.[sku] ?? null }));
  return { items, tinyAt: tiny.updated_at, months: sheets.map(({ month, file_name, updated_at, total, items: list }) => ({ month, fileName: file_name, updatedAt: updated_at, total, items: Object.keys(list).length })) };
});
