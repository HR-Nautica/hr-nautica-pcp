import { createHash } from 'node:crypto';
import XLSX from 'xlsx';
import { transaction } from './database.js';
import { CatalogError } from './product-catalog.js';
import { normalizeIdentifier } from './production-board.js';
import { supplySku } from './supply-program.js';

// Vendas mês a mês por item (pedido do responsável em 31/12/2026): dão a média corrigida das hélices e mostram o que parou de vender.
export const SALES_HISTORY_KEY = 'hrn_vendas_mensais_v1', AVERAGE_SOURCE_KEY = 'hrn_helice_average_source_v1';
export const SALES_RULE = Object.freeze({ window: 12, before: 7, after: 2, rush: 1.5, minimum: 6, other: 1.1 });
export const MONTH_USES = Object.freeze(['usar', 'antecipada', 'fora']);
// Agosto/2026: os clientes compraram antes do aumento de preço de setembro (responsável, 31/12/2026).
const KNOWN_RUSH = Object.freeze(['2026-08']);
const NAMES = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez'];
const sum = list => list.reduce((total, value) => total + value, 0), mean = list => list.length ? sum(list) / list.length : 0;
export const median = list => { if (!list.length) return 0; const sorted = [...list].sort((a, b) => a - b), half = sorted.length >> 1; return sorted.length % 2 ? sorted[half] : (sorted[half - 1] + sorted[half]) / 2; };
const headerKey = value => String(value ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/\s+/g, ' ').trim().toLowerCase();
export const currentMonth = (now = new Date()) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit' }).format(now).slice(0, 7);
export const addMonths = (month, count) => { const [year, number] = month.split('-').map(Number); return new Date(Date.UTC(year, number - 1 + count, 1)).toISOString().slice(0, 7); };

// "jan/25", "01/2025" ou uma data do Excel.
export function monthOfHeader(value) {
  let year, month;
  if (typeof value === 'number') { if (value < 36526 || value > 73050) return null; const date = XLSX.SSF.parse_date_code(value); year = date.y; month = date.m; }
  else {
    const found = /^([a-z]{3})[a-z]*[ /.-]+(\d{4}|\d{2})$/.exec(headerKey(value)), digits = /^(\d{1,2})[/.-](\d{4})$/.exec(headerKey(value));
    if (found) { month = NAMES.indexOf(found[1]) + 1; year = Number(found[2]); } else if (digits) { month = Number(digits[1]); year = Number(digits[2]); } else return null;
    if (year < 100) year += 2000;
  }
  return month >= 1 && month <= 12 && year >= 2000 && year < 2100 ? `${year}-${String(month).padStart(2, '0')}` : null;
}

// Fórmula que somou a data do cabeçalho: 1º de julho/2026 é 46.204 no Excel, e a célula mostra 46.216 para 12 peças. O valor não é venda.
const dateSerial = month => Date.UTC(...month.split('-').map((part, at) => Number(part) - at), 1) / 86400000 + 25569;
const isDate = (value, month) => value >= dateSerial(month) && value < dateSerial(month) + 1000;
const readable = (values, months) => values.map((value, at) => value === null || isDate(value, months[at]) ? null : value);

// { months: ['2025-01', …], items: { SKU: [quantidade por mês] }, uncoded }. O mesmo SKU em mais de uma linha soma. null = célula com erro: não é zero, fica fora da conta daquele item.
export function parseMonthlySales(buffer) {
  let workbook;
  try { workbook = XLSX.read(buffer, { type: 'buffer', cellFormula: false, cellHTML: false, bookVBA: false }); } catch { throw new CatalogError('Não foi possível ler a planilha.'); }
  const found = workbook.SheetNames.map(name => {
    const sheet = workbook.Sheets[name], rows = XLSX.utils.sheet_to_json(sheet, { header: 1, defval: null, blankrows: true }), header = rows[0] ?? [], start = sheet['!ref'] ? XLSX.utils.decode_range(sheet['!ref']).s : { r: 0, c: 0 };
    return { rows, broken: (row, column) => sheet[XLSX.utils.encode_cell({ r: start.r + row, c: start.c + column })]?.t === 'e', sku: header.findIndex(value => ['sku', 'codigo', 'codigo (sku)'].includes(headerKey(value))), columns: header.map((value, at) => ({ at, month: monthOfHeader(value) })).filter(entry => entry.month) };
  }).filter(sheet => sheet.sku >= 0 && sheet.columns.length);
  if (found.length !== 1) throw new CatalogError('A planilha precisa de uma aba com a coluna SKU e uma coluna por mês (jan/25, fev/25…) na primeira linha.');
  const [{ rows, broken, sku, columns }] = found, sorted = [...columns].sort((a, b) => a.month.localeCompare(b.month)), months = sorted.map(entry => entry.month);
  for (const [index, month] of months.entries()) if (index && month !== addMonths(months[index - 1], 1)) throw new CatalogError(month === months[index - 1] ? `O mês ${month} aparece duas vezes na planilha.` : `Falta o mês ${addMonths(months[index - 1], 1)} na planilha.`);
  if (months.length < SALES_RULE.minimum || months.length > 60) throw new CatalogError(`Envie de ${SALES_RULE.minimum} a 60 meses de vendas.`);
  const items = new Map();
  let uncoded = 0;
  for (const [index, row] of rows.entries()) {
    if (!index) continue;
    const values = readable(sorted.map(({ at }) => broken(index, at) ? null : row[at] === null || row[at] === undefined || String(row[at]).trim() === '' ? 0 : row[at]), months);
    if (!values.every(value => value === null || typeof value === 'number' && Number.isFinite(value) && value >= 0 && value < 1e9)) throw new CatalogError(`Vendas, linha ${index + 1}: quantidade inválida. Nada foi alterado.`);
    const code = normalizeIdentifier(row[sku]);
    if (!code) { if (sum(values) > 0) uncoded += 1; continue; }
    const before = items.get(code);
    items.set(code, before ? before.map((value, at) => value === null || values[at] === null ? null : value + values[at]) : values);
  }
  if (!items.size) throw new CatalogError('A planilha não tem nenhum item.');
  return { months, items: Object.fromEntries(items), uncoded };
}

// Situação sugerida de cada mês; quem envia confere e muda. `fora` não entra em conta nenhuma.
export function reviewMonths({ months, items }, { now = new Date(), rush = KNOWN_RUSH } = {}) {
  const lists = Object.values(items), counts = months.map((_, at) => lists.filter(values => values[at] > 0).length), usual = median(counts);
  // Item de giro: vende em quase todo mês. Se muitos zeram juntos, o mês está incompleto.
  const regular = lists.filter(values => median(values) >= 20), zero = months.map((_, at) => regular.length ? regular.filter(values => !values[at]).length / regular.length : 0), expected = median(zero);
  return months.map((month, at) => {
    const base = { month, items: counts[at] };
    if (month >= currentMonth(now)) return { ...base, use: 'fora', reason: 'Mês ainda não fechado' };
    if (counts[at] > usual * 2) return { ...base, use: 'fora', reason: 'Quase todos os itens saltaram: parece acerto de estoque' };
    if (regular.length >= 10 && zero[at] > 0.2 && zero[at] > expected * 3) return { ...base, use: 'fora', reason: `${Math.round(zero[at] * 100)}% dos itens de giro sem venda: parece incompleto` };
    return rush.includes(month) ? { ...base, use: 'antecipada', reason: null } : { ...base, use: 'usar', reason: null };
  });
}

// Meses que valem na média: os últimos 12 do arquivo, menos os que ficaram fora.
export const averageWindow = history => history.months.map((_, at) => at).filter(at => at >= history.months.length - SALES_RULE.window && history.uses[at] !== 'fora');

// Compra antecipada: o mês e os 2 seguintes dividem o que venderam, até o ritmo normal (o maior entre os 7 meses antes e os 2 depois).
// Só cortar o pico deixaria a média baixa, porque a venda de setembro e outubro já tinha saído em agosto.
export function correctedMonths(values, uses) {
  const result = [...values], used = at => at >= 0 && at < values.length && uses[at] !== 'fora' && values[at] !== null;
  for (const [at, use] of uses.entries()) {
    if (use !== 'antecipada' || !used(at)) continue;
    const before = [], after = [at + 1, at + 2].slice(0, SALES_RULE.after).filter(used);
    for (let index = at - 1; index >= 0 && before.length < SALES_RULE.before; index -= 1) if (used(index)) before.push(index);
    const pace = mean(before.map(index => values[index])), next = mean(after.map(index => values[index]));
    if (!(values[at] > SALES_RULE.rush * Math.max(pace, 1) && values[at] > SALES_RULE.rush * next)) continue;
    const block = [at, ...after], shared = mean(block.map(index => values[index])), limit = Math.max(pace, next);
    for (const index of block) result[index] = limit > 0 ? Math.min(shared, limit) : shared;
  }
  return result;
}
export function correctedAverage(values, history) {
  const fixed = correctedMonths(values, history.uses), window = averageWindow(history).filter(at => values[at] !== null);
  return Math.round(mean(window.map(at => fixed[at])) * 100) / 100;
}

// Suprimentos (31/12/2026): a média vira a das vendas. Peça que também entra em montagem sai mais do que vende; essa outra saída só aparece
// na média anterior do Tiny (Saídas do período), então o que ela tem acima da venda dos mesmos meses continua somando, para não faltar.
// previous(chave) = { monthly, at }: média anterior e quando foi carregada. Devolve chave => { monthly, sales, other }.
export function supplyPace(history, previous) {
  const items = new Map(), window = averageWindow(history);
  for (const [sku, values] of Object.entries(history.items)) { const key = supplySku(sku), before = items.get(key); items.set(key, before ? before.map((value, at) => value === null || values[at] === null ? null : value + values[at]) : values); }
  const periodOf = at => { const until = currentMonth(new Date(at)), year = addMonths(until, -1).slice(0, 4), found = history.months.map((_, index) => index).filter(index => history.uses[index] !== 'fora' && history.months[index] < until && history.months[index].startsWith(year)); return found.length ? found : window; };
  return key => {
    const values = items.get(key), before = previous(key);
    // Item que não está no arquivo: segue com a média anterior.
    if (!values) return { monthly: before?.monthly ?? 0, sales: 0, other: 0 };
    const sales = correctedAverage(values, history), sold = before ? mean(periodOf(before.at).map(at => values[at]).filter(value => value !== null)) : 0;
    const other = before && before.monthly > sold * SALES_RULE.other + 0.5 ? before.monthly - sold : 0;
    return { monthly: Math.round((sales + other) * 100) / 100, sales, other: Math.round(other * 100) / 100 };
  };
}

export async function readSalesHistory(client) {
  const row = (await client.query('SELECT value,version FROM public.app_state WHERE key=$1', [SALES_HISTORY_KEY])).rows[0];
  if (!row) return null;
  const history = JSON.parse(row.value);
  return { ...history, items: Object.fromEntries(Object.entries(history.items).map(([sku, values]) => [sku, readable(values, history.months)])), version: Number(row.version) };
}
// As vendas só valem quando são a fonte escolhida em Análise de Produção → Hélices.
export async function readActiveSales(client) {
  const row = (await client.query('SELECT value FROM public.app_state WHERE key=$1', [AVERAGE_SOURCE_KEY])).rows[0];
  return row && JSON.parse(row.value).source === 'vendas' ? readSalesHistory(client) : null;
}

export async function importMonthlySales(buffer, { actor, fileName, preview = true, uses, expectedPlan, now = new Date() } = {}) {
  if (!Buffer.isBuffer(buffer) || !buffer.length) throw new CatalogError('Arquivo vazio.');
  if (typeof actor !== 'string' || !actor.trim() || actor.length > 100) throw new CatalogError('Usuário inválido.');
  const parsed = parseMonthlySales(buffer), name = String(fileName || 'planilha').slice(0, 200), hash = createHash('sha256').update(buffer).digest('hex');
  return transaction(async client => {
    await client.query("SELECT pg_advisory_xact_lock(hashtext('hrn_vendas_mensais'))");
    const saved = await readSalesHistory(client), rush = [...KNOWN_RUSH, ...(saved?.months ?? []).filter((_, at) => saved.uses[at] === 'antecipada')];
    const review = reviewMonths(parsed, { now, rush }), chosen = uses === undefined ? review.map(entry => entry.use) : uses;
    if (!Array.isArray(chosen) || chosen.length !== parsed.months.length || !chosen.every(use => MONTH_USES.includes(use))) throw new CatalogError('Escolha a situação de cada mês.');
    const history = { file_name: name, imported_at: now.toISOString(), imported_by: actor, months: parsed.months, uses: chosen, items: parsed.items }, window = averageWindow(history);
    if (window.length < SALES_RULE.minimum) throw new CatalogError(`Deixe pelo menos ${SALES_RULE.minimum} dos últimos ${SALES_RULE.window} meses valendo para a média.`);
    const helices = (await client.query("SELECT i.primary_sku_normalized AS sku FROM public.master_items i WHERE i.item_type='Hélice usinada' AND i.status='active'")).rows.map(row => normalizeIdentifier(row.sku));
    const planToken = createHash('sha256').update([hash, saved?.version ?? 0].join('|')).digest('hex');
    if (preview) {
      const known = helices.filter(sku => parsed.items[sku]);
      return { fileName: name, planToken, items: Object.keys(parsed.items).length, uncoded: parsed.uncoded, helices: known.length, without: helices.filter(sku => !parsed.items[sku]).sort(), window: window.map(at => parsed.months[at]),
        broken: Object.entries(parsed.items).map(([sku, values]) => ({ sku, months: parsed.months.filter((_, at) => values[at] === null) })).filter(item => item.months.length),
        months: review.map((entry, at) => ({ ...entry, use: chosen[at], pieces: sum(known.map(sku => parsed.items[sku][at])) })), average: Math.round(sum(known.map(sku => correctedAverage(parsed.items[sku], history)))) };
    }
    if (expectedPlan !== planToken) throw new CatalogError('As vendas mudaram desde a conferência. Envie a planilha novamente.', 'SALES_STALE', 409);
    const write = async (key, value, action, audit = value) => {
      const version = (await client.query('INSERT INTO public.app_state(key,value,version,updated_at) VALUES($1,$2,1,clock_timestamp()) ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value,version=app_state.version+1,updated_at=clock_timestamp() RETURNING version', [key, JSON.stringify(value)])).rows[0].version;
      await client.query('INSERT INTO public.audit_log(state_key,action,version,payload,actor,created_at) VALUES($1,$2,$3,$4,$5,clock_timestamp())', [key, action, version, JSON.stringify(audit), actor]);
    };
    const { items, ...rest } = history;
    await write(SALES_HISTORY_KEY, history, 'VENDAS_MENSAIS', { ...rest, file_hash: hash, items: Object.keys(items).length });
    // Aprovado pelo responsável em 31/12/2026: enviou as vendas, a média das hélices passa a ser a corrigida.
    await write(AVERAGE_SOURCE_KEY, { source: 'vendas', changedAt: history.imported_at, changedBy: actor }, 'AVERAGE_SOURCE');
    return { fileName: name, items: Object.keys(items).length, window: window.map(at => parsed.months[at]) };
  });
}
