import { createHash, randomUUID } from 'node:crypto';
import XLSX from 'xlsx';
import { transaction, withConnection } from './database.js';
import { CatalogError } from './product-catalog.js';
import { refuseIfOpenedAfter } from './open-guard.js';
import { outsideTiny } from './tiny-position.js';
import { controlUnits, postSupplyReceipt } from './consumo-stock.js';

// Programação de suprimentos (23/12/2026), com as regras da planilha "Necessidade PCP … Suprimentos":
// itens programados, responsável, média mensal, kits de juntas e pedidos em aberto. O estoque físico continua vindo só do Atualizar PCP.
export const SUPPLY_PROGRAM_KEY = 'hrn_suprimentos_programa_v1', SUPPLY_ORDERS_KEY = 'hrn_suprimentos_pedidos_v1', SUPPLY_AVERAGES_KEY = 'hrn_suprimentos_medias_v1', SUPPLY_UNITS_KEY = 'hrn_suprimentos_unidades_v1';
export const HELICE_LINE_TYPES = Object.freeze(['Hélice usinada', 'Hélice bruta', 'Bucha']);
const LOCK = "SELECT pg_advisory_xact_lock(hashtext('suprimentos-v1'))";
const MAX_HISTORY = 3000, MAX_QUANTITY = 1e6, DEFAULT_MONTHS = 3;
const round = value => Math.round(Number(value) * 1000) / 1000;
export const supplySku = value => String(value ?? '').trim().replace(/\s+/g, ' ').toUpperCase();
// Revenda (compra, embala e revende): nome terminado em "- RV" ou item do Alberto, que só compra (ex.: capas de capô; decisão do responsável em 23/12/2026).
// Exceção: no KIT BB (UN4996) o Alberto compra os insumos e a produção é própria.
const BUYERS = Object.freeze(['ALBERTO']), MADE_SKUS = Object.freeze(['UN4996']);
export const supplyOrigin = ({ sku, description, responsible }) => !MADE_SKUS.includes(supplySku(sku)) && (/-\s*RV\s*$/i.test(String(description ?? '')) || BUYERS.includes(responsible)) ? 'revenda' : 'produzido';
// Material pedido pela BOM guarda a própria origem: "material" (compra) ou "produzido" (componente fabricado aqui).
export const lineOrigin = line => line.origin ?? supplyOrigin(line);
export const isPieceUnit = unit => /^(|PÇ|PC|PÇS|PCS|UN|UND|UNID|PEÇA|PECA|PEÇAS|PECAS)$/.test(String(unit ?? '').trim().toUpperCase());

// ---------- Leitura da planilha ----------
const label = value => String(value ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/\s+/g, ' ').trim().toLowerCase();
const amount = value => typeof value === 'number' && Number.isFinite(value) ? value : null;
const words = (value, max = 200) => String(value ?? '').trim().slice(0, max);
function serialDate(value) {
  const date = typeof value === 'number' && value > 0 ? XLSX.SSF.parse_date_code(value) : null;
  return date ? `${date.y}-${String(date.m).padStart(2, '0')}-${String(date.d).padStart(2, '0')}` : null;
}
export const hasSheet = (book, sheet) => book.SheetNames.some(item => label(item) === label(sheet));
export function readTable(book, sheet, required) {
  const name = book.SheetNames.find(item => label(item) === label(sheet));
  if (!name) throw new CatalogError(`A planilha precisa da aba "${sheet}".`);
  const rows = XLSX.utils.sheet_to_json(book.Sheets[name], { header: 1, defval: null, raw: true });
  const start = rows.slice(0, 15).findIndex(row => required.every(title => row.some(cell => label(cell) === label(title))));
  if (start < 0) throw new CatalogError(`Aba "${name}": não encontrei as colunas ${required.join(', ')}.`);
  const header = rows[start].map(label);
  return { rows: rows.slice(start + 1), top: rows.slice(0, start), get: (row, title) => { const at = header.indexOf(label(title)); return at < 0 ? null : row[at] ?? null; } };
}

export function parseSupplySheet(buffer) {
  let book;
  try { book = XLSX.read(buffer, { type: 'buffer', cellFormula: false }); }
  catch { throw new CatalogError('Não foi possível ler a planilha. Envie o arquivo .xlsx ou .xlsm original.'); }
  const need = readTable(book, 'NECESSIDADE PCP', ['Produto', 'Código (SKU)', 'Fornecedor Padrão']);
  const items = [], seen = new Set();
  for (const row of need.rows) {
    if (row.some(cell => label(cell) === 'itens para inativar')) break;
    const sku = words(need.get(row, 'Código (SKU)')), key = supplySku(sku), description = words(need.get(row, 'Produto'));
    if (!key || !description || seen.has(key)) continue;
    seen.add(key);
    items.push({ sku, description, unit: words(need.get(row, 'Un'), 20).toUpperCase() || null, responsible: words(need.get(row, 'Fornecedor Padrão'), 60).toUpperCase() || null });
  }
  if (!items.length) throw new CatalogError('A aba "NECESSIDADE PCP" não tem itens.');
  const months = need.top.flatMap(row => row.map((cell, at) => label(cell).startsWith('cobertura') ? amount(row.slice(at + 1).find(value => amount(value) !== null)) : null)).find(value => value > 0) ?? DEFAULT_MONTHS;

  const averageSheet = book.SheetNames.find(item => label(item).startsWith('media mensal'));
  if (!averageSheet) throw new CatalogError('A planilha precisa da aba "media mensal".');
  const average = readTable(book, averageSheet, ['Código (SKU)', 'Média mensal']), averages = {};
  for (const row of average.rows) {
    const key = supplySku(average.get(row, 'Código (SKU)')), value = amount(average.get(row, 'Média mensal'));
    if (key && value > 0 && !Object.hasOwn(averages, key)) averages[key] = round(value);
  }

  // Kit = código com mais de uma peça na aba Juntas, como a coluna "É kit?". O pedido do kit vira o pedido das peças.
  const kitTable = readTable(book, 'Juntas', ['KIT', 'Código (SKU)', 'Qtde por kit']), kits = {}, secondary = {};
  for (const row of kitTable.rows) {
    const kit = supplySku(kitTable.get(row, 'KIT')), sku = words(kitTable.get(row, 'Código (SKU)'));
    if (!kit || !sku) continue;
    (kits[kit] ??= []).push({ sku, description: words(kitTable.get(row, 'Produto')), per_kit: Math.max(1, amount(kitTable.get(row, 'Qtde por kit')) ?? 1) });
    const spare = amount(kitTable.get(row, 'Estoque secundario'));
    if (spare > 0) secondary[supplySku(sku)] = spare;
  }
  for (const kit of Object.keys(kits)) if (kits[kit].length < 2) delete kits[kit];
  const parts = new Set(Object.values(kits).flat().map(part => supplySku(part.sku)));
  for (const key of Object.keys(secondary)) if (!parts.has(key)) delete secondary[key];

  const open = readTable(book, 'EntradasPrevistas', ['Código (SKU)', 'Qtde', 'Local/Forn.']), lines = [];
  for (const row of open.rows) {
    const sku = words(open.get(row, 'Código (SKU)')), pending = amount(open.get(row, 'QTDE PENDENTE')) ?? amount(open.get(row, 'Qtde'));
    if (!sku || !(pending > 0)) continue;
    lines.push({ order: words(open.get(row, 'Nº PEDIDO'), 20) || null, sku, description: words(open.get(row, 'Descrição')), unit: words(open.get(row, 'UN'), 20).toUpperCase() || null,
      responsible: words(open.get(row, 'Local/Forn.'), 60).toUpperCase() || null, kit: supplySku(open.get(row, 'KIT ORIGEM')) || null, stock_used: Math.max(0, amount(open.get(row, 'ESTOQUE USADO')) ?? 0),
      ordered: Math.max(pending, amount(open.get(row, 'QTDE PEDIDA')) ?? 0), pending, date: serialDate(open.get(row, 'DATA PEDIDO')), due: serialDate(open.get(row, 'DATA ENTREGA')) });
  }
  // Entradas OK: o que já chegou, com as datas da planilha.
  const received = [], done = hasSheet(book, 'Entradas OK') ? readTable(book, 'Entradas OK', ['Código (SKU)', 'QTDE RECEBIDA', 'DATA ENTREGA']) : { rows: [] };
  for (const row of done.rows) {
    const sku = words(done.get(row, 'Código (SKU)')), quantity = amount(done.get(row, 'QTDE RECEBIDA')), day = serialDate(done.get(row, 'DATA ENTREGA'));
    if (!sku || !(quantity > 0) || !day) continue;
    received.push({ type: 'recebido', sheet: true, day, order: words(done.get(row, 'Nº PEDIDO'), 20) || null, sku, description: words(done.get(row, 'Descrição')), responsible: words(done.get(row, 'Local/Forn.'), 60).toUpperCase() || null,
      kit: supplySku(done.get(row, 'KIT ORIGEM')) || null, date: serialDate(done.get(row, 'DATA PEDIDO')), due: serialDate(done.get(row, 'PREVISÃO ENTREGA')), ordered: amount(done.get(row, 'QTDE PEDIDA')), quantity, left: Math.max(0, amount(done.get(row, 'SALDO PENDENTE')) ?? 0) });
  }
  const sequence = lines.reduce((last, line) => { const match = /^(\d{1,6})\/(\d{2})$/.exec(line.order ?? ''); return match && (match[2] > last.year || match[2] === last.year && Number(match[1]) > last.last) ? { year: match[2], last: Number(match[1]) } : last; }, { year: '', last: 0 });
  const config = book.SheetNames.find(item => label(item) === 'config');
  for (const row of config ? XLSX.utils.sheet_to_json(book.Sheets[config], { header: 1, defval: null }) : []) {
    const match = label(row[0]).startsWith('ultimo no pedido') || label(row[0]).startsWith('ultimo nº pedido') ? /^(\d{1,6})\/(\d{2})$/.exec(String(row[1] ?? '').trim()) : null;
    if (match && (match[2] > sequence.year || match[2] === sequence.year && Number(match[1]) > sequence.last)) Object.assign(sequence, { year: match[2], last: Number(match[1]) });
  }
  return { items, averages, months, kits, secondary, lines, received, sequence };
}

// ---------- Estado ----------
export async function readSupplyState(client) {
  const rows = (await client.query('SELECT key,value,version FROM public.app_state WHERE key=ANY($1::text[])', [[SUPPLY_PROGRAM_KEY, SUPPLY_ORDERS_KEY, SUPPLY_AVERAGES_KEY, SUPPLY_UNITS_KEY]])).rows;
  const read = key => { const row = rows.find(item => item.key === key); return row ? { ...JSON.parse(row.value), version: Number(row.version) } : null; };
  return { program: read(SUPPLY_PROGRAM_KEY), averages: read(SUPPLY_AVERAGES_KEY), units: read(SUPPLY_UNITS_KEY)?.units ?? {}, orders: read(SUPPLY_ORDERS_KEY) ?? { version: 0, native: false, sequence: { year: '', last: 0 }, secondary: {}, lines: [], history: [], requests: [] } };
}
const validActor = actor => { if (typeof actor !== 'string' || !actor.trim() || actor.length > 100) throw new CatalogError('Usuário inválido.'); };
const validRequest = value => { if (!/^[a-f0-9]{32}$/.test(String(value ?? ''))) throw new CatalogError('Identificador da solicitação inválido.'); return String(value); };
export const validQuantity = (value, name) => { if (!Number.isSafeInteger(value) || value <= 0 || value > MAX_QUANTITY) throw new CatalogError(`${name}: informe uma quantidade inteira, de 1 a 1.000.000.`); return value; };
// Material em kg ou metro aceita fração; peça continua inteira.
export const validAmount = (value, name) => { if (typeof value !== 'number' || !(value >= 0.001) || value > MAX_QUANTITY) throw new CatalogError(`${name}: informe uma quantidade maior que zero, até 1.000.000.`); return round(value); };
async function save(client, key, value, action, payload, actor) {
  const { version: _version, ...data } = value;
  const { version } = (await client.query('INSERT INTO public.app_state(key,value,version,updated_at) VALUES($1,$2,1,clock_timestamp()) ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value,version=app_state.version+1,updated_at=clock_timestamp() RETURNING version', [key, JSON.stringify(data)])).rows[0];
  await client.query('INSERT INTO public.audit_log(state_key,action,version,payload,actor,created_at) VALUES($1,$2,$3,$4,$5,clock_timestamp())', [key, action, version, JSON.stringify(payload), actor]);
}
// Média mensal vinda do Atualizar PCP, na mesma transação do estoque. SKU fora do arquivo mantém a média anterior.
export async function saveSupplyAverages(client, averages, { fileName }, actor) {
  await client.query(LOCK);
  const { averages: previous } = await readSupplyState(client), source = { file_name: fileName, updated_by: actor, updated_at: new Date().toISOString() };
  const values = Object.fromEntries(Object.entries(averages).map(([sku, value]) => [supplySku(sku), round(value)]));
  await save(client, SUPPLY_AVERAGES_KEY, { ...source, averages: { ...(previous?.averages ?? {}), ...values } }, 'SUP_MEDIAS', { ...source, items: Object.keys(values).length }, actor);
}
// Unidade do estoque no Tiny (latão em kg, por exemplo): compara o consumo da BOM com o saldo. Só grava quando muda.
export async function saveSupplyUnits(client, units, actor) {
  await client.query(LOCK);
  const { units: previous } = await readSupplyState(client), changed = Object.entries(units).map(([sku, unit]) => [supplySku(sku), unit]).filter(([sku, unit]) => previous[sku] !== unit);
  if (changed.length) await save(client, SUPPLY_UNITS_KEY, { units: { ...previous, ...Object.fromEntries(changed) } }, 'SUP_UNIDADES', { items: changed.length }, actor);
}
// Atualizar PCP: recebidos e kits prontos que a nova posição do Tiny tira da conta, por item (tiny-posting.js).
export async function readLeavingReceipts(client, moves) {
  if (!moves.length) return { rows: [], entries: new Map() };
  await client.query(LOCK);
  const { program, orders } = await readSupplyState(client), bySku = new Map(moves.map(move => [supplySku(move.sku), move])), rows = new Map(), entries = new Map();
  const leave = (sku, entry, step, quantity, source) => {
    const move = bySku.get(sku);
    if (!move || !(quantity > 0) || !outsideTiny(step, move.from) || outsideTiny(step, move.to)) return;
    const key = 'sup:' + sku, row = rows.get(key) ?? { key, product_id: move.productId, sku: move.sku, description: move.description, source, quantity: 0, at: step.at };
    row.quantity = round(row.quantity + quantity); if (Date.parse(step.at) > Date.parse(row.at)) row.at = step.at;
    rows.set(key, row); entries.set(key, [...(entries.get(key) ?? []), entry]);
  };
  for (const entry of orders.history) if (entry.type === 'recebido' && !entry.kit && entry.at) leave(supplySku(entry.sku), entry, entry, entry.quantity, 'Recebido');
  kitOrders({ lines: orders.lines, history: orders.history, kits: program?.kits ?? {}, onStep: (kit, step) => leave(supplySku(kit), step.entry, step, step.kits, 'Kit completo') });
  return { rows: [...rows.values()], entries, orders };
}
export async function keepReceiptsOutsideTiny(client, { rows, entries, orders }, keys, position, actor) {
  const kept = rows.filter(row => keys.has(row.key));
  if (!kept.length) return;
  for (const row of kept) for (const entry of entries.get(row.key)) entry.not_in_tiny_at = position;
  await save(client, SUPPLY_ORDERS_KEY, orders, 'SUP_FORA_TINY', { position, items: kept.map(row => ({ sku: row.sku, quantity: row.quantity })) }, actor);
}
// Toda gravação de pedido: uma por vez, idempotente pelo requestId, com o histórico completo no audit_log.
// after: o que o registro move no estoque, na mesma transação. O cadastro é bloqueado antes, na ordem das outras movimentações.
export async function changeOrders(input, actor, action, apply, after = null) {
  validActor(actor);
  const requestId = validRequest(input?.requestId), hash = createHash('sha256').update(JSON.stringify([action, actor, { ...input, requestId: null }])).digest('hex');
  return transaction(async client => {
    if (after) await client.query('LOCK TABLE public.master_items IN SHARE ROW EXCLUSIVE MODE');
    await client.query(LOCK);
    const { program, orders } = await readSupplyState(client), previous = orders.requests.find(item => item.id === requestId);
    if (previous) {
      if (previous.hash !== hash) throw new CatalogError('Identificador já usado em outro registro.', 'SUPPLY_REQUEST_CONFLICT', 409);
      return { ...previous.result, idempotent: true };
    }
    const known = new Set(orders.history), applied = apply({ program, orders, at: new Date().toISOString() });
    const result = after ? { ...applied, ...await after(client, orders.history.filter(entry => !known.has(entry))) } : applied;
    orders.native = true;
    orders.requests = [{ id: requestId, hash, result }, ...orders.requests].slice(0, 100);
    orders.history = orders.history.slice(0, MAX_HISTORY);
    await save(client, SUPPLY_ORDERS_KEY, orders, action, { ...input, result }, actor);
    return { ...result, idempotent: false };
  });
}

// ---------- Importação ----------
// Médias, itens, responsáveis e kits são atualizados sempre. Os pedidos em aberto só vêm da planilha enquanto nada foi registrado aqui.
export async function importSupplySheet(buffer, { actor, fileName, preview = true, expectedPlan } = {}) {
  validActor(actor);
  if (!Buffer.isBuffer(buffer) || !buffer.length) throw new CatalogError('Arquivo vazio.');
  const parsed = parseSupplySheet(buffer), fileHash = createHash('sha256').update(buffer).digest('hex'), name = words(fileName) || 'planilha';
  return transaction(async client => {
    await client.query(LOCK);
    const { program, orders } = await readSupplyState(client), withOrders = !orders.native, withReceived = parsed.received.length > 0 && (withOrders || !orders.history.some(item => item.sheet));
    const planToken = createHash('sha256').update([fileHash, program?.version ?? 0, orders.version].join('|')).digest('hex');
    const known = new Set((await client.query('SELECT primary_sku FROM public.master_items')).rows.map(row => supplySku(row.primary_sku)));
    const summary = { fileName: name, planToken, items: parsed.items.length, made: parsed.items.filter(item => supplyOrigin(item) === 'produzido').length,
      resale: parsed.items.filter(item => supplyOrigin(item) === 'revenda').length, averages: Object.keys(parsed.averages).length, months: program?.target_months ?? parsed.months, kits: Object.keys(parsed.kits).length,
      openLines: parsed.lines.length, withOrders, received: withReceived ? parsed.received.length : 0, unknown: parsed.items.filter(item => !known.has(supplySku(item.sku))).map(item => ({ sku: item.sku, description: item.description })) };
    if (preview) return summary;
    if (planToken !== expectedPlan) throw new CatalogError('Os dados mudaram desde a conferência. Analise a planilha novamente.', 'SUPPLY_IMPORT_STALE', 409);
    const source = { file_name: name, file_hash: fileHash, imported_by: actor, imported_at: new Date().toISOString() };
    await save(client, SUPPLY_PROGRAM_KEY, { ...source, target_months: summary.months, ...(program?.stock_months ? { stock_months: program.stock_months } : {}), items: parsed.items, averages: parsed.averages, kits: parsed.kits }, 'SUP_PLANILHA', { ...source, items: summary.items, averages: summary.averages }, actor);
    const history = withReceived ? [...orders.history.filter(item => !item.sheet), ...parsed.received.toSorted((a, b) => b.day.localeCompare(a.day))].slice(0, MAX_HISTORY) : orders.history;
    if (withOrders) await save(client, SUPPLY_ORDERS_KEY, { ...orders, history, sequence: parsed.sequence, secondary: parsed.secondary, lines: parsed.lines.map(line => ({ id: randomUUID(), ...line })) }, 'SUP_CARGA', { ...source, lines: parsed.lines, secondary: parsed.secondary, received: history.length }, actor);
    else if (withReceived) await save(client, SUPPLY_ORDERS_KEY, { ...orders, history }, 'SUP_CARGA', { ...source, received: parsed.received.length }, actor);
    return summary;
  });
}

// ---------- Contas da planilha ----------
// Pedido de kit (auditoria de 27/12/2026, item 7): o controle é por kit, com o que chegou e o que falta de cada peça.
// Pedido = mesmo kit no mesmo número (sem número, na mesma data). Sai das linhas em aberto e das Entradas OK; nada a mais é guardado.
//   possible: kits que o pedido ainda completa (chegou + falta, pela peça mais curta; peça cancelada reduz).
//   done: kits com todas as peças aqui. incoming = possible − os prontos que o Tiny já mostra.
// Peça sem linha e sem registro no pedido foi atendida pelo estoque secundário.
const kitOrderKey = item => item.kit + '|' + (item.order ?? item.date ?? '');
const wholeKits = value => Math.floor(round(value));
export function kitOrders({ lines = [], history = [], kits = {}, positions = new Map(), onStep = null }) {
  const groups = new Map(), log = history.filter(entry => entry.kit && kits[entry.kit]).reverse();
  const open = item => { const key = kitOrderKey(item); if (!groups.has(key)) groups.set(key, { key, kit: item.kit, lines: [], log: [] }); return groups.get(key); };
  for (const line of lines) if (line.kit && kits[line.kit]) open(line).lines.push(line);
  for (const entry of log) if (entry.at && !entry.whole_kit) open(entry);
  for (const entry of log) if (!entry.whole_kit) groups.get(kitOrderKey(entry))?.log.push(entry);
  const inTiny = (kit, step) => !step.at || !outsideTiny(step, positions.get(kit));
  const finish = (order, steps) => { for (const step of steps) if (step.entry) onStep?.(order.kit, step); const delivered = steps.filter(step => inTiny(order.kit, step)).reduce((sum, step) => sum + step.kits, 0); return { ...order, delivered, incoming: Math.max(0, order.possible - delivered) }; };
  const orders = [...groups.values()].map(group => {
    const parts = kits[group.kit].map(({ sku: name, per_kit: per }) => {
      const sku = supplySku(name), same = item => supplySku(item.sku) === sku, own = group.lines.filter(same), entries = group.log.filter(same), sum = (list, value) => list.reduce((total, item) => total + (value(item) ?? 0), 0);
      const asked = item => (item.requested ?? item.ordered ?? item.pending ?? 0) + (item.stock_used ?? 0), pending = sum(own, line => line.pending);
      return { sku, per, pending, own, entries, sum, need: own.length ? sum(own, asked) : Math.max(0, ...entries.map(asked)) };
    });
    const quantity = Math.max(...parts.map(part => part.need / part.per)), steps = [];
    let before = 0, early = false;
    // O que já estava aqui antes do primeiro recebimento registrado no sistema: estoque secundário usado e recebidos da planilha.
    for (const part of parts) {
      const receipts = part.entries.filter(entry => entry.type === 'recebido'), dated = part.sum(receipts.filter(entry => entry.at), entry => entry.quantity), sheet = part.sum(receipts.filter(entry => !entry.at), entry => entry.quantity);
      const cancelled = part.entries.find(entry => entry.type === 'cancelado'), used = receipts.findLast(entry => entry.stock_used)?.stock_used ?? (cancelled?.released ? cancelled.stock_used : 0) ?? 0;
      if (part.own.length) { const got = Math.max(0, round(part.sum(part.own, line => (line.ordered ?? line.pending) - line.pending) - dated)); early ||= got > 0; part.arrived = round(got + part.sum(part.own, line => line.stock_used)); }
      else if (!part.entries.length) part.arrived = round(quantity * part.per);
      else { early ||= sheet > 0; part.arrived = !cancelled && receipts.some(entry => entry.left === 0) ? Math.max(round(sheet + used), round(quantity * part.per - dated)) : round(sheet + used); }
    }
    const done = () => Math.min(...parts.map(part => wholeKits(part.arrived / part.per)));
    if (early && done() > 0) steps.push({ kits: before = done(), at: null });
    for (const entry of group.log) {
      if (!entry.at) continue;
      const part = parts.find(item => item.sku === supplySku(entry.sku));
      if (part && entry.type === 'recebido') part.arrived = round(part.arrived + entry.quantity);
      if (done() > before) { steps.push({ kits: done() - before, at: entry.at, in_tiny: entry.in_tiny, not_in_tiny_at: entry.not_in_tiny_at, entry }); before = done(); }
      for (const back of entry.released ?? []) { const from = parts.find(item => item.sku === supplySku(back.sku)); if (from) from.arrived = round(from.arrived - back.quantity); }
    }
    const possible = Math.max(before, Math.min(...parts.map(part => wholeKits((part.arrived + part.pending) / part.per))));
    return finish({ key: group.key, kit: group.kit, quantity: wholeKits(quantity), possible, done: before, parts: parts.map(({ sku, per, pending, arrived }) => ({ sku, per, pending, arrived })) }, steps);
  });
  // Kit atendido inteiro pelo estoque secundário: não gera pedido, mas conta até o Tiny mostrar o kit.
  for (const entry of log) if (entry.whole_kit) orders.push(finish({ key: null, kit: entry.kit, quantity: entry.quantity, possible: entry.quantity, done: entry.quantity,
    parts: kits[entry.kit].map(part => ({ sku: supplySku(part.sku), per: part.per_kit, pending: 0, arrived: round(entry.quantity * part.per_kit) })) }, [{ kits: entry.quantity, at: entry.at, not_in_tiny_at: entry.not_in_tiny_at, entry }]));
  return orders;
}
export const kitOrderOf = (orders, line) => line.kit ? orders.find(order => order.key === kitOrderKey(line)) ?? null : null;
export function incomingBySku(lines, kits = {}, receipts = {}) {
  const incoming = new Map(), add = (key, quantity) => incoming.set(key, round((incoming.get(key) ?? 0) + quantity));
  for (const line of lines) if (!line.kit) add(supplySku(line.sku), line.pending);
  for (const order of kitOrders({ lines, kits, ...receipts })) add(order.kit, order.incoming);
  return incoming;
}
// Recebido depois da última posição do Tiny: já chegou, mas o físico importado ainda não o contém. Conta como estoque livre até a próxima posição.
// Peça de kit não vira kit pronto sozinha: fica no pedido do kit (kitOrders).
export const tinyPositions = items => new Map(items.filter(item => item.source_position_at).map(item => [supplySku(item.primary_sku), new Date(item.source_position_at).getTime()]));
export function awaitingTiny(history, positions) {
  const loose = new Map();
  for (const entry of history ?? []) {
    const key = supplySku(entry.sku);
    if (entry.type !== 'recebido' || entry.kit || !entry.at || !outsideTiny(entry, positions.get(key))) continue;
    loose.set(key, round((loose.get(key) ?? 0) + entry.quantity));
  }
  return loose;
}
// Quanto o item precisa para tantos meses: meses × média + o que as OPs em aberto vão usar dele. Quando a média já traz uso em montagem
// (other_use, com as vendas mês a mês), as OPs só somam o que passa desse uso: a mesma peça não conta duas vezes (31/12/2026).
export const supplyDemand = (months, { monthly, other_use = 0, used = 0 }) => round(months * monthly + Math.max(0, used - months * other_use));
// Quantos meses a quantidade dura, pela mesma conta. Repetida na tela em supplyCoverage (public/js/supply-ui.js).
export function supplyDuration(quantity, { monthly, other_use = 0, used = 0 }) {
  if (!monthly) return null;
  if (quantity * other_use >= used * monthly) return round(quantity / monthly);
  return round((quantity - used) / (quantity > used && monthly > other_use ? monthly - other_use : monthly));
}
// Comprar = o que precisa para os meses − (físico − vendido + pedidos), arredondado para cima.
export function supplyNeed({ physical, sold, incoming, monthly, months, used = 0, other_use = 0 }) {
  if (physical === null || sold === null) return { free: null, virtual: null, coverage: null, coverage_incoming: null, buy: null };
  const free = round(physical - sold), virtual = round(free + incoming - used), pace = { monthly, other_use, used }, buy = Math.max(0, round(supplyDemand(months, pace) - free - incoming));
  return { free, virtual, coverage: monthly ? round(free / monthly) : null, coverage_incoming: supplyDuration(round(free + incoming), pace), buy };
}

// Mesma lógica das hélices (decisão do responsável em 23/12/2026): 2 meses no estoque e de 1 a 1,5 mês em produção.
// Os meses no estoque e em produção são escolhidos na Necessidade PCP. Do que está em aberto: `urgent` completa 1 mês de estoque, `stock` completa os meses
// de estoque, `ready` fica pré-pronto até os meses de produção e `extra` passa disso: não precisa agora.
export const SUPPLY_FLOW = Object.freeze({ urgent: 1, stock: 2 });
export function supplyMonths(program) {
  const total = program?.target_months ?? 0, stock = Math.min(program?.stock_months ?? SUPPLY_FLOW.stock, total);
  return { total, stock, production: round(total - stock), urgent: Math.min(SUPPLY_FLOW.urgent, stock) };
}
// O pedido mais antigo do item atende primeiro. Sem saldo, ou sem média e sem falta, não há regra; material segue as OPs, não a venda.
// Componente: o que as OPs em aberto vão usar dele soma à venda. Só a parte das OPs urgentes conta como urgente.
// Peça de kit que já chegou, e o Tiny ainda não mostra no kit, atende antes do que falta chegar.
export function splitSupplyLines(lines, rows, program, receipts = {}) {
  const bySku = new Map(rows.map(row => [supplySku(row.sku), row])), taken = new Map(), split = new Map(), months = supplyMonths(program), kits = program?.kits ?? {};
  for (const order of kitOrders({ lines, kits, ...receipts })) for (const part of order.parts) { const key = order.kit + '|' + part.sku; taken.set(key, round((taken.get(key) ?? 0) + Math.max(0, part.arrived - order.delivered * part.per))); }
  for (const line of lines.toSorted((a, b) => String(a.date ?? '').localeCompare(String(b.date ?? '')))) {
    const sku = supplySku(line.sku), row = line.kit ? bySku.get(line.kit) : bySku.get(sku) ?? bySku.get(sku.replace(/\.$/, ''));
    if (!row || row.free === null || !(row.monthly > 0) && !(row.sold > 0 && row.free < 0) && !(row.used > 0) || lineOrigin(line) === 'material') continue;
    const per = line.kit ? kits[line.kit]?.find(part => supplySku(part.sku) === sku)?.per_kit ?? 1 : 1, up = value => line.kit || isPieceUnit(line.unit) ? Math.ceil(value) : value;
    const key = (line.kit ?? '') + '|' + sku, before = taken.get(key) ?? 0;
    const reach = (target, used = 0) => Math.min(line.pending, Math.max(0, round(up(round(supplyDemand(target, { ...row, used }) - row.free)) * per - before)));
    const urgent = reach(months.urgent, row.used_urgent), stock = reach(months.stock, row.used), total = reach(months.total, row.used);
    split.set(line, { urgent, stock: round(stock - urgent), ready: round(total - stock), extra: round(line.pending - total) });
    taken.set(key, round(before + line.pending));
  }
  return split;
}

// ---------- Pedidos ----------
// Onde o item comprado é conferido: escolhido na compra e lembrado por item. Sem escolha, o que é da Sheila é conferido por ela, em outro endereço.
export const SUPPLY_PLACES = Object.freeze({ fabrica: 'Fábrica', sheila: 'Sheila' });
export const supplyPlace = (line, orders) => lineOrigin(line) === 'produzido' ? null : line.place ?? orders?.places?.[supplySku(line.sku)] ?? (line.responsible === 'SHEILA' ? 'sheila' : 'fabrica');
// Como nos brutos (decisão do responsável em 23/12/2026): produzido gera uma OP por item (OPS-000001) e o que se compra vai junto em uma OC (OCS-000001).
// Cada tipo tem sequência própria. Os pedidos vindos da planilha mantêm o número dela.
const orderNumber = (prefix, value) => prefix + '-' + String(value).padStart(6, '0');
const today = at => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date(at));

export function buildSupplyOrder({ program, orders, entries, materials = [], catalog = new Map(), at }) {
  if (!program) throw new CatalogError('Envie primeiro a planilha de suprimentos.');
  const items = new Map(program.items.map(item => [supplySku(item.sku), item])), numbers = { op: orders.numbers?.op ?? 0, oc: orders.numbers?.oc ?? 0 }, ops = [];
  let oc = null;
  const numberFor = origin => { if (origin !== 'produzido') return oc ??= orderNumber('OCS', ++numbers.oc); ops.push(orderNumber('OPS', ++numbers.op)); return ops.at(-1); };
  const secondary = { ...orders.secondary }, lines = [], used = [], whole = [];
  for (const { sku, quantity } of entries) {
    const key = supplySku(sku), item = items.get(key), kit = program.kits[key];
    if (!item) throw new CatalogError(`${sku}: item fora da programação de suprimentos.`);
    const base = { date: today(at), due: null }, origin = supplyOrigin(item);
    if (!kit) { lines.push({ id: randomUUID(), order: numberFor(origin), ...base, sku: item.sku, description: item.description, unit: item.unit, responsible: item.responsible, kit: null, stock_used: 0, ordered: quantity, pending: quantity }); continue; }
    // Kit: usa primeiro o estoque secundário de cada peça e pede só o que falta, tudo no número do kit.
    let number = null;
    const before = lines.length;
    for (const part of kit) {
      const partKey = supplySku(part.sku), need = quantity * part.per_kit, take = Math.min(secondary[partKey] ?? 0, need), owner = items.get(partKey) ?? items.get(partKey.replace(/\.$/, '')) ?? item;
      if (take > 0) { secondary[partKey] = round(secondary[partKey] - take); used.push({ sku: part.sku, quantity: take }); }
      if (need - take > 0) lines.push({ id: randomUUID(), order: number ??= numberFor(origin), ...base, sku: part.sku, description: part.description, unit: owner.unit, responsible: owner.responsible, origin, kit: key, stock_used: take, ordered: round(need - take), pending: round(need - take) });
    }
    // Nada a pedir: o kit inteiro saiu do estoque secundário. Fica nas Entradas OK e conta como kit a caminho até o Tiny mostrar.
    if (lines.length === before) whole.push({ sku: item.sku, description: item.description, unit: item.unit, responsible: item.responsible, origin, kit: key, quantity });
  }
  for (const { sku, quantity } of materials) {
    const found = catalog.get(supplySku(sku)), item = items.get(supplySku(sku));
    if (!found) throw new CatalogError(`${sku}: material sem cadastro ativo.`);
    if (isPieceUnit(found.unit) && !Number.isSafeInteger(quantity)) throw new CatalogError(`${found.description}: informe uma quantidade inteira.`);
    const origin = item ? supplyOrigin(item) : found.made ? 'produzido' : 'material';
    lines.push({ id: randomUUID(), order: numberFor(origin), date: today(at), due: null, sku: found.sku, description: found.description, unit: found.unit, responsible: item?.responsible ?? null, origin,
      kit: null, stock_used: 0, ordered: quantity, pending: quantity });
  }
  return { ops, oc, numbers, secondary, lines, used, whole };
}
async function readMaterialCatalog(client, materials) {
  const units = { ...(await readSupplyState(client)).units, ...await controlUnits(client) }, wanted = new Set(materials.map(entry => supplySku(entry.sku)));
  const rows = (await client.query("SELECT i.primary_sku,i.description,i.unit,EXISTS(SELECT 1 FROM public.product_bom_lines b WHERE b.parent_product_id=i.id AND b.link_status<>'inactive') AS made FROM public.master_items i WHERE i.status='active' AND (i.item_type IS NULL OR i.item_type<>ALL($1::text[]))", [HELICE_LINE_TYPES])).rows;
  return new Map(rows.filter(row => wanted.has(supplySku(row.primary_sku))).map(row => [supplySku(row.primary_sku), { sku: row.primary_sku, description: row.description, unit: units[supplySku(row.primary_sku)] ?? row.unit, made: row.made }]));
}
export async function sendSupplyOrder(input, actor) {
  const list = Array.isArray(input?.lines) ? input.lines : [], extra = Array.isArray(input?.materials) ? input.materials : [];
  if (!list.length && !extra.length || list.length > 700 || extra.length > 700) throw new CatalogError('Marque ao menos um item para enviar.');
  const materials = extra.map(line => ({ sku: words(line?.sku), quantity: validAmount(line?.quantity, words(line?.sku) || 'Material') }));
  if (new Set(materials.map(entry => supplySku(entry.sku))).size !== materials.length) throw new CatalogError('Material repetido no pedido.');
  const entries = list.map(line => ({ sku: words(line?.sku), quantity: validQuantity(line?.quantity, words(line?.sku) || 'Item') }));
  if (new Set(entries.map(entry => supplySku(entry.sku))).size !== entries.length) throw new CatalogError('Item repetido no pedido.');
  const catalog = materials.length ? await withConnection(client => readMaterialCatalog(client, materials)) : new Map();
  return changeOrders({ requestId: input.requestId, lines: entries, ...(materials.length ? { materials } : {}) }, actor, 'SUP_ENVIAR', ({ program, orders, at }) => {
    const wanted = new Set([...entries, ...materials].map(entry => supplySku(entry.sku)));
    refuseIfOpenedAfter(input.seenAt, [...orders.lines, ...orders.history.filter(entry => entry.whole_kit)].filter(line => wanted.has(supplySku(line.kit || line.sku))).map(line => ({ number: line.order, sku: line.sku, quantity: line.ordered, by: line.by, at: line.at })));
    const order = buildSupplyOrder({ program, orders, entries, materials, catalog, at });
    Object.assign(orders, { numbers: order.numbers, secondary: order.secondary, lines: [...orders.lines, ...order.lines.map(line => ({ ...line, by: actor, at }))] });
    orders.history = [...order.whole.map(item => ({ type: 'recebido', whole_kit: true, day: today(at), due: null, date: null, at, by: actor, order: null, ...item, ordered: item.quantity, pending: item.quantity, left: 0 })), ...orders.history];
    return { ops: order.ops, oc: order.oc, lines: order.lines.length, used: order.used, whole: order.whole.map(({ sku, quantity }) => ({ sku, quantity })) };
  });
}

export const findLine = (orders, id, pending) => {
  const line = orders.lines.find(item => item.id === id);
  if (!line) throw new CatalogError('Este pedido já foi concluído ou cancelado. Recarregue a tela.', 'SUPPLY_LINE_GONE', 409);
  if (line.pending !== pending) throw new CatalogError('A quantidade pendente mudou. Recarregue a tela.', 'SUPPLY_LINE_STALE', 409);
  return line;
};
// Peça que chegou e não completa mais nenhum kit do pedido (outra peça cancelada, ou veio a mais) volta para o estoque secundário.
function releaseSurplus(orders, program, line) {
  const kits = program?.kits ?? {}, order = kitOrderOf(kitOrders({ lines: orders.lines, history: orders.history, kits }), line);
  const released = (order?.parts ?? []).map(part => ({ sku: part.sku, quantity: round(part.arrived - order.possible * part.per) })).filter(part => part.quantity > 0);
  for (const part of released) orders.secondary[part.sku] = round((orders.secondary[part.sku] ?? 0) + part.quantity);
  if (released.length) orders.history[0].released = released;
  return released;
}
// O que a compra guardou na linha segue para o histórico. A quantidade pedida é a base das contas do kit.
const purchaseOf = line => ({ ...(line.requested === undefined ? {} : { requested: line.requested }), ...(line.purchase ? { purchase: line.purchase } : {}) });
function settleLine(orders, program, line, quantity, at, actor, inTiny) {
  const gap = line.arrived ? round(quantity - line.arrived.quantity) : 0;
  const left = Math.max(0, round(line.pending - quantity));
  orders.history = [{ type: 'recebido', day: today(at), due: line.due, ordered: line.ordered, unit: line.unit, origin: line.origin, at, by: actor, order: line.order, sku: line.sku, description: line.description, responsible: line.responsible, kit: line.kit, date: line.date, pending: line.pending, quantity, left, ...purchaseOf(line), ...(line.arrived ? { arrived: line.arrived } : {}), ...(gap ? { difference: { id: randomUUID(), quantity: gap } } : {}), ...(line.stock_used ? { stock_used: line.stock_used } : {}), ...(inTiny ? { in_tiny: true } : {}) }, ...orders.history];
  delete line.arrived;
  if (left) line.pending = left; else orders.lines = orders.lines.filter(item => item !== line);
  releaseSurplus(orders, program, line);
  return left;
}
// Material de consumo contado no sistema (consumo-stock.js): a entrada soma no estoque daqui e a peça montada baixa os componentes.
// Nos demais, o recebimento não mexe no físico, que vem do Tiny no Atualizar PCP; até lá conta no estoque livre (awaitingTiny), salvo se já lançado no Tiny. Menos que o pendente mantém o restante em aberto; mais encerra.
// A entrada é do item: baixa as OPs em aberto dele, da mais antiga para a mais nova. O que passar do total fica na última.
// place: quem confere em outro endereço só dá entrada no que é conferido lá.
export async function receiveSupplyItem(input, actor, { place = null } = {}) {
  const quantity = validAmount(input?.quantity, 'Recebido'), wanted = Array.isArray(input?.lines) ? input.lines.map(line => ({ id: String(line?.id ?? ''), pending: line?.pending })) : [];
  if (!wanted.length || wanted.length > 200 || new Set(wanted.map(line => line.id)).size !== wanted.length) throw new CatalogError('Escolha o que está recebendo.');
  const inTiny = input?.inTiny === true;
  return changeOrders({ requestId: input.requestId, lines: wanted, quantity, ...(inTiny ? { inTiny } : {}) }, actor, 'SUP_RECEBER', ({ program, orders, at }) => {
    const lines = wanted.map(({ id, pending }) => findLine(orders, id, pending)).sort((a, b) => String(a.date ?? '').localeCompare(String(b.date ?? '')));
    if (place && lines.some(line => supplyPlace(line, orders) !== place)) throw new CatalogError('Este item não é conferido por você. Atualize a tela.', 'OPERATOR_FORBIDDEN', 403);
    if (lines.length > 1 && lines.some(line => line.arrived)) throw new CatalogError('Confira um pedido por vez: há itens que já chegaram.', 'SUPPLY_CHECK_ONE', 409);
    if (lines.some(line => supplySku(line.sku) !== supplySku(lines[0].sku) || line.kit !== lines[0].kit)) throw new CatalogError('A entrada junta só OPs do mesmo item.');
    if (lines.some(line => isPieceUnit(line.unit))) validQuantity(quantity, 'Recebido');
    let rest = quantity, left = 0;
    lines.forEach((line, index) => {
      const take = index === lines.length - 1 ? rest : Math.min(line.pending, rest);
      rest = round(rest - take);
      left = round(left + (take > 0 ? settleLine(orders, program, line, take, at, actor, inTiny) : line.pending));
    });
    return { sku: lines[0].sku, quantity, left };
  }, async (client, entries) => {
    const moved = [], skipped = new Map();
    for (const entry of entries) {
      if (entry.type !== 'recebido' || entry.kit) continue;
      const stock = await postSupplyReceipt(client, { sku: entry.sku, unit: entry.unit, quantity: entry.quantity, made: lineOrigin(entry) === 'produzido', reference: entry.order, actor });
      if (stock.controlled) entry.in_stock = true;
      moved.push(...stock.moved);
      for (const item of stock.skipped) skipped.set(item.sku, item);
    }
    return moved.length || skipped.size ? { stock: { moved, skipped: [...skipped.values()] } } : {};
  });
}
export async function cancelSupplyLine(id, input, actor) {
  return changeOrders({ requestId: input?.requestId, id, pending: input?.pending }, actor, 'SUP_CANCELAR', ({ program, orders, at }) => {
    const line = findLine(orders, id, input.pending);
    if (line.arrived) throw new CatalogError('Este item já chegou e falta conferir. Dê a entrada ou desfaça a chegada antes de cancelar.', 'SUPPLY_ARRIVED', 409);
    orders.history = [{ type: 'cancelado', day: today(at), due: line.due, ordered: line.ordered, unit: line.unit, origin: line.origin, at, by: actor, order: line.order, sku: line.sku, description: line.description, responsible: line.responsible, kit: line.kit, date: line.date, pending: line.pending, quantity: 0, left: 0, ...purchaseOf(line), ...(line.kit ? { stock_used: line.stock_used ?? 0, released: [] } : {}) }, ...orders.history];
    orders.lines = orders.lines.filter(item => item !== line);
    return { sku: line.sku, cancelled: line.pending, released: releaseSurplus(orders, program, line) };
  });
}
// Previsão de entrega: base do "no prazo" das Entradas OK. Vazia = sem previsão.
export async function saveSupplyDue(id, input, actor) {
  const due = input?.due || null;
  if (due !== null && (!/^20\d{2}-\d{2}-\d{2}$/.test(due) || Number.isNaN(Date.parse(due)) || new Date(due).toISOString().slice(0, 10) !== due)) throw new CatalogError('Data de previsão inválida.');
  return changeOrders({ requestId: input?.requestId, id, pending: input?.pending, due }, actor, 'SUP_PREVISAO', ({ orders }) => { findLine(orders, id, input.pending).due = due; return { due }; });
}
export async function saveSupplySecondary(input, actor) {
  const entries = Object.entries(input?.stock ?? {}).map(([sku, value]) => [supplySku(sku), value]);
  if (!entries.length || entries.some(([, value]) => !Number.isSafeInteger(value) || value < 0 || value > MAX_QUANTITY)) throw new CatalogError('Informe quantidades inteiras, a partir de zero.');
  return changeOrders({ requestId: input.requestId, stock: Object.fromEntries(entries) }, actor, 'SUP_JUNTAS', ({ program, orders }) => {
    const parts = new Set(Object.values(program?.kits ?? {}).flat().map(part => supplySku(part.sku)));
    if (entries.some(([sku]) => !parts.has(sku))) throw new CatalogError('Peça fora dos kits de juntas.');
    orders.secondary = { ...orders.secondary, ...Object.fromEntries(entries) };
    return { saved: entries.length };
  });
}
export async function saveSupplyMonths(input, actor) {
  validActor(actor);
  const { stock, production } = input ?? {}, valid = (value, least) => typeof value === 'number' && value >= least && value <= 12;
  if (!valid(stock, 0.5)) throw new CatalogError('Meses no estoque: informe de 0,5 a 12.');
  if (!valid(production, 0)) throw new CatalogError('Meses em produção: informe de 0 a 12.');
  return transaction(async client => {
    await client.query(LOCK);
    const { program } = await readSupplyState(client);
    if (!program) throw new CatalogError('Envie primeiro a planilha de suprimentos.');
    await save(client, SUPPLY_PROGRAM_KEY, { ...program, stock_months: stock, target_months: round(stock + production) }, 'SUP_COBERTURA', { previous: supplyMonths(program), stock, production }, actor);
    return { stock, production };
  });
}
