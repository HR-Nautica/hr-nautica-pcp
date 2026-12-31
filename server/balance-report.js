import XLSX from 'xlsx';
import { CatalogError } from './product-catalog.js';
import { COST_TABS } from './cost-sheet.js';
import { supplySku } from './supply-program.js';

// Relatório "Visão Financeira do Estoque" do Tiny, gerado todo dia 1º para o balanço patrimonial (pedido do responsável em 31/12/2026).
// Traz quantidade, valor unitário e valor total de todos os itens na data escolhida, inclusive zerados e negativos.
const headerKey = value => String(value ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/\s+/g, ' ').trim().toLowerCase();
const COLUMNS = { sku: 'codigo (sku)', product: 'produto', quantity: 'quantidade', um: 'unidade', unit: 'valor unitario', total: 'valor total' };
const round = value => Math.round(value * 100) / 100, number = value => value === null ? 0 : value, blank = value => value === null || String(value).trim() === '';

// { stock: { SKU: [quantidade, descrição] }, units: { SKU: [valor unitário exato, unidade] }, total, items, negative, uncoded }.
export function parseStockReport(buffer) {
  let workbook;
  try { workbook = XLSX.read(buffer, { type: 'buffer', cellFormula: false, cellHTML: false, bookVBA: false }); } catch { throw new CatalogError('Não foi possível ler a planilha. Envie o arquivo como o Tiny gerou.'); }
  if (workbook.SheetNames.some(name => name.trim() === COST_TABS.geral)) throw new CatalogError('Esta é a planilha do balanço completa: envie em Custos. Aqui vai o relatório Visão Financeira do Estoque, como o Tiny gera.');
  const found = workbook.SheetNames.map(name => XLSX.utils.sheet_to_json(workbook.Sheets[name], { header: 1, defval: null, blankrows: true })).map(rows => ({ rows, at: Object.fromEntries(Object.entries(COLUMNS).map(([key, name]) => [key, (rows[0] ?? []).map(headerKey).indexOf(name)])) }))
    .filter(({ at }) => Object.values(at).every(index => index >= 0));
  if (found.length !== 1) throw new CatalogError('Este não é o relatório Visão Financeira do Estoque do Tiny: faltam colunas como Quantidade, Valor unitário e Valor total.');
  const [{ rows, at }] = found, merged = new Map(), uncoded = [];
  let total = 0;
  for (const [index, row] of rows.entries()) {
    if (!index || row.every(blank)) continue;
    const quantity = number(row[at.quantity]), unit = number(row[at.unit]), value = number(row[at.total]), description = String(row[at.product] ?? '').trim().slice(0, 200);
    if (![quantity, unit, value].every(entry => typeof entry === 'number' && Number.isFinite(entry) && Math.abs(entry) < 1e12)) throw new CatalogError(`Planilha do Tiny, linha ${index + 1}: quantidade ou valor inválido. Nada foi alterado.`);
    const counted = quantity > 0 ? value : 0;
    total += counted;
    if (blank(row[at.sku])) { if (quantity > 0) uncoded.push({ sku: '(sem código)', description, quantity, value }); continue; }
    // O Tiny pode ter dois cadastros com o mesmo código, mudando só um espaço: somam, e vale o valor de quem tem estoque.
    const sku = supplySku(row[at.sku]), item = merged.get(sku), entry = { quantity, value: counted, unit, description, um: String(row[at.um] ?? '').trim().slice(0, 20).toUpperCase() || null };
    if (!item) merged.set(sku, entry);
    else if (quantity > 0) merged.set(sku, item.quantity > 0 ? { ...item, quantity: item.quantity + quantity, value: item.value + counted } : entry);
  }
  if (!merged.size) throw new CatalogError('A planilha não tem nenhum item.');
  const entries = [...merged];
  return { stock: Object.fromEntries(entries.map(([sku, item]) => [sku, [item.quantity, item.description]])),
    // O valor unitário vem com 2 casas; total ÷ quantidade devolve o exato.
    units: Object.fromEntries(entries.map(([sku, item]) => [sku, [item.quantity > 0 && item.value > 0 ? item.value / item.quantity : item.unit, item.um]])),
    total: round(total), items: entries.filter(([, item]) => item.quantity > 0).length, negative: entries.filter(([, item]) => item.quantity < 0).length, uncoded };
}

const dayOf = date => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit' }).format(date);
const nextDay = day => { const date = new Date(day + 'T12:00:00Z'); date.setUTCDate(date.getUTCDate() + 1); return date.toISOString().slice(0, 10); };
// Posição do último dia do mês é o balanço do mês que começa: 31/12 vale para janeiro. Sem data no nome do arquivo, usa hoje.
export function reportMonth(fileName, now = new Date()) {
  const today = dayOf(now), found = /(?:^|\D)(\d{1,2})[.\-_/ ](\d{1,2})[.\-_/ ](20\d{2}|\d{2})(?!\d)/.exec(String(fileName ?? '')), limit = nextDay(today).slice(0, 7);
  const day = found ? `${found[3].length === 2 ? '20' + found[3] : found[3]}-${found[2].padStart(2, '0')}-${found[1].padStart(2, '0')}` : '';
  const valid = day && day <= today && !Number.isNaN(Date.parse(day + 'T12:00:00Z')) && new Date(day + 'T12:00:00Z').toISOString().slice(0, 10) === day;
  return { month: nextDay(valid ? day : today).slice(0, 7), limit };
}
