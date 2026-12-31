import XLSX from 'xlsx';
import { createHash } from 'node:crypto';
import { transaction, withConnection } from './database.js';
import { CatalogError } from './product-catalog.js';
import { readCurrentCosts } from './cost-sheet.js';
import { OWN_RULE, isTinyRaw, outsideBrass, readOwnStock, valueOwnStock } from './balance-stock.js';
import { parseStockReport, reportMonth } from './balance-report.js';

// Resumo do estoque por categoria para o balanço patrimonial (pedido do responsável em 30/12/2026): valor, itens e % de cada categoria no início do mês.
// Um fechamento por mês. A planilha do balanço, quando enviada, é o fechamento do mês dela. Sem ela, o primeiro Atualizar PCP do mês fecha sozinho:
// estoque acabado e buchas finalizadas do Tiny + brutos, peças em processo, buchas já usinadas, liga e materiais do PCP (balance-stock.js), com o valor unitário e a categoria da
// última planilha. Item novo usa o custo médio do Tiny e a categoria da regra abaixo.
// O relatório Visão Financeira do Estoque, enviado na própria tela (importStockReport), fecha o mês com a quantidade e o valor do Tiny naquela data.
export const CLOSING_PREFIX = 'hrn_custos_fechamento_', POSITION_KEY = 'hrn_custos_posicao_v1', BOOK_KEY = 'hrn_custos_categorias_v1';
export const CATEGORIES = Object.freeze({ EM: 'Embalagem', IMOBILIZADO: 'Máquinas, moldes e ferramentas', MP: 'Matéria-prima e semiacabado', OK: 'Produto para venda' });
const round = value => Math.round(value * 100) / 100, round4 = value => Math.round(value * 1e4) / 1e4, keyOf = month => CLOSING_PREFIX + month.replace('-', '_');
export const OWN_KINDS = Object.freeze({ processo: 'Peças em processo', bruto: 'Brutos em estoque', bucha: 'Buchas já usinadas', latao: 'Latão, em kg', liga: 'Liga de alumínio', material: 'Materiais contados no PCP', pronta: 'Prontas, ainda fora do Tiny' });
export const monthOf = at => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit' }).format(new Date(at)).slice(0, 7);

// Regra tirada da planilha de 01/12/2026: acerta 1.878 dos 1.882 itens. Só vale para item que ainda não tem categoria na planilha.
export function categoryOf(sku, description) {
  const text = String(description ?? '').trim().toUpperCase();
  if (/^HR0{3,}\d+$/.test(sku)) return 'IMOBILIZADO';
  if (/^(HR|GG) (CXA|CAT)\b/.test(sku)) return 'EM';
  if (/-\s*MP$/.test(text) || /\bMP\b/.test(sku) || /^(HR BH |B |NR \d|COQUILHA |INJETADA$)/.test(sku) || /^H[ÉE]LICE (BRUTA|COQUILHADA)/.test(text)
    || /^(ALUM[ÍI]NIO|ANEL ALUM|BARRA DE|LAT[ÃA]O|TUBO ALUM|TUBO REDONDO ALUM)/.test(text)) return 'MP';
  return 'OK';
}

// Linhas do fechamento: [sku, descrição, quantidade, valor unitário, valor total, categoria, marca, origem]. marca: 'nova' = categoria pela regra.
// origem: o tipo da linha do PCP (balance-stock.js); vazia = Tiny ou planilha.
// Estoque zero ou negativo fica fora, como na planilha.
export function rowsFromStock(stock, book = {}, costs = {}, own = null, raw = {}) {
  const system = own && valueOwnStock(own, { stock, book, costs, raw, categoryOf });
  const tiny = Object.entries(stock).filter(([sku, [quantity, description]]) => quantity > 0 && !system?.skip(sku, description)).map(([sku, [quantity, description]]) => {
    const known = book[sku], unit = known?.[0] ?? costs[sku]?.cost ?? 0;
    return [sku, description, quantity, round4(unit), round(quantity * unit), known?.[1] ?? categoryOf(sku, description), known?.[1] ? null : 'nova'];
  });
  return [...tiny, ...(system?.rows ?? []).map(row => [row.sku, row.description, round4(row.quantity), round4(row.unit), round(row.quantity * row.unit), row.category, null, row.kind])];
}
export function summarize(rows) {
  const groups = new Map(Object.keys(CATEGORIES).map(name => [name, { name, value: 0, skus: new Set() }]));
  // Um item conta uma vez, mesmo com linha de estoque e de processo.
  for (const [sku, , , , value, category] of rows) { const group = groups.get(category) ?? { name: category, value: 0, skus: new Set() }; group.value += value; group.skus.add(sku); groups.set(category, group); }
  const total = rows.reduce((sum, row) => sum + row[4], 0);
  return { categories: [...groups.values()].map(({ name, value, skus }) => ({ name, value: round(value), items: skus.size, share: total ? value / total : 0 })), total: round(total), items: [...groups.values()].reduce((sum, group) => sum + group.skus.size, 0) };
}

// O valor unitário da planilha vem com 2 casas; valor total ÷ quantidade devolve o exato. Com as mesmas quantidades, o fechamento dá o total da planilha.
export function exactBook(book, rows) {
  const exact = { ...book };
  for (const [sku, , quantity, , value] of rows) if (quantity > 0 && value > 0 && exact[sku]) exact[sku] = [value / quantity, exact[sku][1]];
  return exact;
}

const read = async (client, key) => { const row = (await client.query('SELECT value FROM public.app_state WHERE key=$1', [key])).rows[0]; return row ? JSON.parse(row.value) : null; };
const save = async (client, key, value) => (await client.query('INSERT INTO public.app_state(key,value,version,updated_at) VALUES($1,$2,1,clock_timestamp()) ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value,version=app_state.version+1,updated_at=clock_timestamp() RETURNING version', [key, JSON.stringify(value)])).rows[0].version;
const LOCK = "SELECT pg_advisory_xact_lock(hashtext('balanco-fechamento-v1'))";
async function saveClosing(client, month, { rows, outside = [], at, source, fileName }, actor) {
  const key = keyOf(month), version = await save(client, key, { month, at, source, file_name: fileName, updated_by: actor, updated_at: new Date().toISOString(), rows, outside });
  await client.query('INSERT INTO public.audit_log(state_key,action,version,payload,actor,created_at) VALUES($1,$2,$3,$4,$5,clock_timestamp())', [key, 'BALANCO_FECHA', version, JSON.stringify({ month, source, file_name: fileName, items: rows.length }), actor]);
}
// Posição gravada por uma regra anterior: a parte do PCP é lida agora.
async function positionRows(client, position) {
  const { items, raw } = await readCurrentCosts(client), book = await read(client, BOOK_KEY), sheet = book && await read(client, keyOf(book.month));
  const own = position.own?.rule === OWN_RULE ? position.own : await readOwnStock(client), values = sheet?.source === 'planilha' ? exactBook(book.items, sheet.rows) : book?.items, rows = rowsFromStock(position.stock, values, items, own, raw);
  return { rows, outside: outsideBrass(own, position.stock, rows, values) };
}

// Fecha o mês da última posição do Tiny, se ele ainda não tiver fechamento. Antes da primeira planilha não há valor unitário nem categoria: nada é fechado.
async function closeMissing(client, actor) {
  const position = await read(client, POSITION_KEY), book = await read(client, BOOK_KEY);
  if (!position || !book) return;
  const month = monthOf(position.at);
  if (month < book.month || await read(client, keyOf(month))) return;
  await saveClosing(client, month, { ...await positionRows(client, position), at: position.at, source: 'tiny', fileName: position.file_name }, actor);
}

// Chamado na confirmação da planilha do balanço. book: { SKU: [valor unitário, categoria] }; item que saiu da planilha mantém o último.
export async function saveSheetClosing(client, month, { rows, book, fileName }, actor) {
  await client.query(LOCK);
  const saved = await read(client, BOOK_KEY);
  // Planilha de mês antigo não troca os valores de uma mais nova.
  if (!saved || month >= saved.month) await save(client, BOOK_KEY, { month, items: { ...saved?.items, ...book } });
  await saveClosing(client, month, { rows, at: null, source: 'planilha', fileName }, actor);
  await closeMissing(client, actor);
}
// Chamado a cada Atualizar PCP: guarda a posição do Tiny e fecha o mês, se ele ainda não tiver fechamento. stock: { SKU: [quantidade, descrição] }.
export async function recordPosition(client, stock, { fileName, at }, actor) {
  await client.query(LOCK);
  const last = await read(client, POSITION_KEY);
  if (last && new Date(last.at) > new Date(at)) return;
  await save(client, POSITION_KEY, { at, file_name: fileName, stock, own: await readOwnStock(client) });
  await closeMissing(client, actor);
}
// Troca o fechamento do mês da última posição do Tiny por ela.
export const redoClosing = actor => transaction(async client => {
  await client.query(LOCK);
  const position = await read(client, POSITION_KEY);
  if (!position) throw new CatalogError('Envie as planilhas em Atualizar PCP antes de refazer o fechamento.', 'BALANCE_NO_POSITION', 409);
  const month = monthOf(position.at);
  await saveClosing(client, month, { ...await positionRows(client, position), at: position.at, source: 'tiny', fileName: position.file_name }, actor);
  return { month };
});

// Visão Financeira do Estoque do Tiny: quantidade e valor do relatório, categoria da última planilha do balanço e o que é do PCP como está agora.
export async function importStockReport(buffer, { actor, fileName, preview = true, month, expectedPlan } = {}) {
  if (!Buffer.isBuffer(buffer) || !buffer.length) throw new CatalogError('Arquivo vazio.');
  const report = parseStockReport(buffer), name = String(fileName ?? '').trim().slice(0, 200) || 'planilha', { month: suggested, limit } = reportMonth(name);
  return transaction(async client => {
    await client.query(LOCK);
    const saved = await read(client, BOOK_KEY);
    if (!saved) throw new CatalogError('Envie primeiro a planilha do balanço em Custos: é dela que vêm as categorias.', 'BALANCE_NO_BOOK', 409);
    const closed = (await client.query('SELECT value,version FROM public.app_state WHERE left(key,length($1))=$1 ORDER BY key DESC', [CLOSING_PREFIX])).rows.map(row => ({ version: row.version, ...(({ month: closedMonth, source }) => ({ month: closedMonth, source }))(JSON.parse(row.value)) }));
    const planToken = createHash('sha256').update([createHash('sha256').update(buffer).digest('hex'), saved.month, ...closed.map(item => item.month + ':' + item.version)].join('|')).digest('hex');
    if (!preview) {
      if (!/^20\d{2}-(0[1-9]|1[0-2])$/.test(String(month ?? '')) || month > limit) throw new CatalogError('Escolha o mês do balanço.');
      if (planToken !== expectedPlan) throw new CatalogError('O balanço mudou desde a conferência. Envie a planilha novamente.', 'BALANCE_STALE', 409);
    }
    const book = { ...saved.items };
    for (const [sku, [unit, um]] of Object.entries(report.units)) book[sku] = [unit, book[sku]?.[1] ?? null, um];
    const { items, raw } = await readCurrentCosts(client), own = await readOwnStock(client), rows = rowsFromStock(report.stock, book, items, own, raw), outside = outsideBrass(own, report.stock, rows, book);
    const closing = { rows, outside: [...outside, ...report.uncoded], at: new Date().toISOString(), source: 'visao', fileName: name };
    if (!preview) { await saveClosing(client, month, closing, actor); return { month }; }
    const left = Object.entries(report.stock).filter(([sku, [quantity, description]]) => quantity > 0 && isTinyRaw(sku, description)).reduce((sum, [sku, [quantity]]) => sum + quantity * report.units[sku][0], 0);
    return { fileName: name, planToken, month: suggested, limit, saved: closed.map(({ month: closedMonth, source }) => ({ month: closedMonth, source })), tiny: { total: report.total, items: report.items, negative: report.negative, brutos: round(left) },
      closing: view({ month: suggested, ...closing, file_name: name, updated_at: closing.at }) };
  });
}

const view = ({ month, at, source, file_name, updated_at, rows, outside = [] }) => {
  const item = ([sku, description, quantity, unit, value, category]) => ({ sku, description, quantity, unit, value, category }), system = rows.filter(row => row[7]);
  return { month, at, source, fileName: file_name, updatedAt: updated_at, ...summarize(rows), guessed: rows.filter(row => row[6] === 'nova').map(item), system: Object.entries(OWN_KINDS).map(([kind, name]) => { const list = system.filter(row => row[7] === kind); return { kind, name, value: round(list.reduce((sum, row) => sum + row[4], 0)), items: list.map(item).sort((a, b) => b.value - a.value || a.sku.localeCompare(b.sku)) }; }).filter(group => group.items.length),
    pending: system.length ? rows.filter(row => !row[7] && ['MP', 'EM'].includes(row[5])).map(item) : [], outside, without: rows.filter(row => !(row[3] > 0) && row[5] !== 'IMOBILIZADO').map(item) };
};
export const getBalance = () => withConnection(async client => {
  const closings = (await client.query('SELECT value FROM public.app_state WHERE left(key,length($1))=$1 ORDER BY key DESC', [CLOSING_PREFIX])).rows.map(row => view(JSON.parse(row.value))), position = await read(client, POSITION_KEY);
  const today = position && summarize((await positionRows(client, position)).rows);
  return { names: CATEGORIES, closings, position: position && { at: position.at, month: monthOf(position.at), total: today.total } };
});

export const exportBalance = month => withConnection(async client => {
  const closing = /^20\d{2}-\d{2}$/.test(String(month)) ? await read(client, keyOf(month)) : null;
  if (!closing) throw new CatalogError('Este mês ainda não tem fechamento.', 'BALANCE_NOT_FOUND', 404);
  const { categories, total, items } = summarize(closing.rows), book = XLSX.utils.book_new(), money = '#,##0.00', percent = '0.0%';
  const top = XLSX.utils.aoa_to_sheet([['Categoria', 'Valor total (R$)', 'Qtd. itens (SKUs)', '% do total'], ...categories.map(row => [row.name, row.value, row.items, row.share]), [], ['TOTAL', total, items, total ? 1 : 0]]);
  for (const [cell, value] of Object.entries(top)) if (value?.t === 'n') { if (cell[0] === 'B') value.z = money; if (cell[0] === 'D') value.z = percent; }
  top['!cols'] = [16, 18, 18, 12].map(wch => ({ wch }));
  // Texto vindo de cadastro entra sempre como texto, nunca como fórmula.
  const list = XLSX.utils.aoa_to_sheet([['Código (SKU)', 'Produto', 'Quantidade', 'Valor unitário', 'Valor total', 'Categoria', 'Origem'], ...closing.rows.map(row => [...row.slice(0, 6), row[7] ? 'PCP' : closing.source === 'planilha' ? 'Planilha' : 'Tiny'])]);
  list['!cols'] = [20, 60, 12, 14, 16, 14, 10].map(wch => ({ wch }));
  XLSX.utils.book_append_sheet(book, top, 'Resumo'); XLSX.utils.book_append_sheet(book, list, 'Itens');
  return { fileName: `Balanco_estoque_${month}.xlsx`, buffer: XLSX.write(book, { type: 'buffer', bookType: 'xlsx', compression: true }) };
});
