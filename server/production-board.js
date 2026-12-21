import { createHash, randomUUID } from 'node:crypto';
import XLSX from 'xlsx';
import { transaction, withConnection } from './database.js';
import { CatalogError } from './product-catalog.js';
import { HELICE_ORDER_PREFIX, readHeliceOrders } from './helice-order-store.js';
import { getHeliceAnalysis } from './helice-analysis.js';
import { prio2FromStock } from './helice-coverage.js';

// Etapas oficiais do PCP de hélices (sequência única definida pelo responsável em 21/12/2026).
// "Finalizado" não é uma operação: é a conclusão do lote após a gravação.
export const PRODUCTION_STAGES = Object.freeze([
  'Produzindo fundido', 'Polimento', 'Estoque bruto (CODAN)', 'CODAN usinagem', 'Estoque usinado',
  'Pintura', 'Embuchamento', 'Gravação', 'Finalizado'
]);
export const FINISHED_STAGE = PRODUCTION_STAGES.length;
export const BRUTO_TARGET_MONTHS = 2;
export const IMPORT_KEY = 'hrn_production_import_v1';
export const BRUTO_LOT_PREFIX = 'hrn_bruto_lot_v1:';
const SHEET_NAME = 'prod-comp helices';
const COMPLETED_VISIBLE_DAYS = 7;

const plain = value => String(value ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/\s+/g, ' ').trim().toLowerCase();
export const normalizeIdentifier = value => String(value ?? '').trim().replace(/[a-z]/g, letter => letter.toUpperCase());
const stageCode = number => `PCP-${String(number).padStart(2, '0')}`;

export function standardRouting() {
  return PRODUCTION_STAGES.slice(0, FINISHED_STAGE - 1).map((name, index) => ({
    id: null, sequence: index + 1, code: stageCode(index + 1), name, instructions: null
  }));
}

// Posição de uma OP no quadro: etapa pendente do roteiro; concluídas ficam em Finalizado.
export function boardStageOf(order) {
  if (order.status === 'completed') return FINISHED_STAGE;
  const step = order.routing?.[order.completed_stage_count];
  if (!step) return null;
  const byCode = /^PCP-0([1-9])$/.exec(String(step.code ?? '').trim().toUpperCase());
  if (byCode) return Number(byCode[1]);
  const index = PRODUCTION_STAGES.findIndex(name => plain(name) === plain(step.name));
  return index < 0 ? null : index + 1;
}

function excelDate(value) {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value === 'number') {
    const date = XLSX.SSF.parse_date_code(value);
    if (!date) return null;
    return `${date.y}-${String(date.m).padStart(2, '0')}-${String(date.d).padStart(2, '0')}`;
  }
  return String(value).trim().slice(0, 40) || null;
}

function findHeader(rows, required) {
  for (let index = 0; index < Math.min(rows.length, 30); index++) {
    const cells = (rows[index] ?? []).map(plain);
    if (required.every(label => cells.includes(label))) return { index, cells };
  }
  return null;
}

export function parseProductionWorkbook(buffer) {
  let workbook;
  try { workbook = XLSX.read(buffer, { type: 'buffer', cellFormula: false, cellHTML: false, bookVBA: false }); }
  catch { throw new CatalogError('Não foi possível ler a planilha. Envie o arquivo .xlsx ou .xlsm original.'); }
  const sheetName = workbook.SheetNames.find(name => plain(name) === SHEET_NAME);
  if (!sheetName) throw new CatalogError(`A planilha precisa da aba "${SHEET_NAME}".`);
  const rows = XLSX.utils.sheet_to_json(workbook.Sheets[sheetName], { header: 1, defval: null, raw: true, blankrows: true });
  const header = findHeader(rows, ['descricao', 'codigo (sku)']);
  if (!header) throw new CatalogError('Cabeçalho da aba de acompanhamento não encontrado (Descrição e Código (SKU)).');
  const column = label => header.cells.indexOf(label);
  const stageColumns = new Map();
  header.cells.forEach((label, index) => {
    const match = /^([1-9])\s*-/.exec(label);
    if (match) stageColumns.set(Number(match[1]), index);
  });
  if (stageColumns.size !== FINISHED_STAGE) throw new CatalogError('A aba precisa das 9 colunas de etapa (1 - Produzindo Fundido … 9 - Finalizado).');

  const lots = [], skipped = [];
  let finished = 0;
  for (let index = header.index + 1; index < rows.length; index++) {
    const row = rows[index] ?? [], line = index + 1;
    const description = String(row[column('descricao')] ?? '').trim();
    if (!description) continue;
    let stage = null;
    for (const [number, position] of stageColumns) {
      const value = row[position];
      if (value !== null && value !== '' && Number.isFinite(Number(value)) && (stage === null || number > stage)) stage = number;
    }
    if (stage === null) { skipped.push({ row: line, description, reason: 'Nenhuma etapa preenchida' }); continue; }
    if (stage === FINISHED_STAGE) { finished++; continue; }
    const quantity = Number(row[stageColumns.get(stage)]);
    if (!Number.isSafeInteger(quantity) || quantity <= 0) {
      skipped.push({ row: line, description, reason: `Quantidade inválida na etapa ${stage}` });
      continue;
    }
    const kind = /^H/i.test(description) ? 'helice' : 'bruto';
    const sku = kind === 'helice' ? String(row[column('codigo (sku)')] ?? '').trim() : description;
    if (!sku) { skipped.push({ row: line, description, reason: 'SKU não identificado' }); continue; }
    lots.push({ row: line, kind, sku, description, stage, quantity, entry_date: excelDate(row[column('data de entrada')]) });
  }

  // Coquilha/código bruto → hélices que o utilizam, conforme a aba Cobertura.
  const bruteLinks = {};
  const coverageName = workbook.SheetNames.find(name => plain(name) === 'cobertura');
  if (coverageName) {
    const coverage = XLSX.utils.sheet_to_json(workbook.Sheets[coverageName], { header: 1, defval: null, raw: true });
    const head = findHeader(coverage, ['codigo (sku)', 'codigo bruto']);
    if (head) {
      const skuAt = head.cells.indexOf('codigo (sku)'), bruteAt = head.cells.indexOf('codigo bruto');
      for (const row of coverage.slice(head.index + 1)) {
        const sku = String(row?.[skuAt] ?? '').trim(), brute = normalizeIdentifier(row?.[bruteAt]);
        if (!sku || !brute || brute.startsWith('#')) continue;
        (bruteLinks[brute] ??= []).includes(sku) || bruteLinks[brute].push(sku);
      }
    }
  }
  return { sheetName, lots, skipped, finished, bruteLinks };
}

async function matchHelices(client, skus) {
  const normalized = [...new Set(skus.map(normalizeIdentifier))];
  if (!normalized.length) return new Map();
  const rows = (await client.query(`SELECT DISTINCT ON (code) code,id,primary_sku,description,unit FROM (
      SELECT i.primary_sku_normalized AS code,i.id,i.primary_sku,i.description,i.unit,0 AS rank FROM public.master_items i
        WHERE i.status='active' AND i.item_type='Hélice usinada' AND i.primary_sku_normalized=ANY($1::text[])
      UNION ALL
      SELECT a.normalized_code,i.id,i.primary_sku,i.description,i.unit,1 FROM public.item_aliases a
        JOIN public.master_items i ON i.id=a.item_id
        WHERE a.status='active' AND i.status='active' AND i.item_type='Hélice usinada' AND a.normalized_code=ANY($1::text[])
    ) found ORDER BY code,rank,primary_sku`, [normalized])).rows;
  return new Map(rows.map(row => [row.code, row]));
}

async function readImport(client) {
  const row = (await client.query('SELECT value FROM public.app_state WHERE key=$1', [IMPORT_KEY])).rows[0];
  return row ? JSON.parse(row.value) : null;
}

async function planImport(client, buffer, fileName) {
  const fileHash = createHash('sha256').update(buffer).digest('hex');
  const parsed = parseProductionWorkbook(buffer);
  const products = await matchHelices(client, parsed.lots.filter(lot => lot.kind === 'helice').map(lot => lot.sku));
  const helices = [], unmatched = [], brutos = [];
  for (const lot of parsed.lots) {
    if (lot.kind === 'bruto') { brutos.push({ ...lot, code: normalizeIdentifier(lot.sku) }); continue; }
    const product = products.get(normalizeIdentifier(lot.sku));
    if (product) helices.push({ ...lot, product_id: product.id, primary_sku: product.primary_sku, product_description: product.description, unit: product.unit });
    else unmatched.push(lot);
  }
  const previous = await readImport(client);
  const planToken = createHash('sha256').update(JSON.stringify({
    fileHash, helices: helices.map(lot => [lot.row, lot.product_id, lot.stage, lot.quantity]),
    brutos: brutos.map(lot => [lot.row, lot.code, lot.stage, lot.quantity]), previous: previous?.file_hash ?? null
  })).digest('hex');
  return {
    fileHash, fileName: String(fileName || 'planilha').slice(0, 200), sheetName: parsed.sheetName, planToken,
    helices, unmatched, brutos, skipped: parsed.skipped, finished: parsed.finished, bruteLinks: parsed.bruteLinks,
    previousImport: previous ? { fileName: previous.file_name, importedAt: previous.imported_at, importedBy: previous.imported_by, sameFile: previous.file_hash === fileHash } : null
  };
}

const summarize = plan => ({
  fileName: plan.fileName, sheetName: plan.sheetName, planToken: plan.planToken, previousImport: plan.previousImport,
  totals: {
    helices: plan.helices.length, helicePieces: plan.helices.reduce((sum, lot) => sum + lot.quantity, 0),
    brutos: plan.brutos.length, brutoPieces: plan.brutos.reduce((sum, lot) => sum + lot.quantity, 0),
    unmatched: plan.unmatched.length, skipped: plan.skipped.length, finished: plan.finished
  },
  byStage: PRODUCTION_STAGES.slice(0, FINISHED_STAGE - 1).map((name, index) => {
    const stage = index + 1, lots = [...plan.helices, ...plan.brutos].filter(lot => lot.stage === stage);
    return { stage, name, lots: lots.length, pieces: lots.reduce((sum, lot) => sum + lot.quantity, 0) };
  }),
  unmatched: plan.unmatched.map(({ row, sku, description, stage, quantity }) => ({ row, sku, description, stage, quantity })),
  skipped: plan.skipped
});

const rowKey = (fileHash, row) => createHash('sha256').update(`${fileHash}:${row}`).digest('hex').slice(0, 32);

export async function importProductionLots(buffer, { actor, fileName, preview = true, expectedPlan } = {}) {
  if (!Buffer.isBuffer(buffer) || !buffer.length) throw new CatalogError('Arquivo vazio.');
  if (typeof actor !== 'string' || !actor.trim() || actor.length > 100) throw new CatalogError('Usuário inválido.');
  if (preview) return withConnection(async client => summarize(await planImport(client, buffer, fileName)));
  if (!/^[0-9a-f]{64}$/.test(String(expectedPlan ?? ''))) throw new CatalogError('Analise a planilha antes de confirmar.');

  return transaction(async client => {
    // Mesmo bloqueio da abertura de OP: serializa a numeração OPH.
    await client.query("SELECT pg_advisory_xact_lock(hashtext('helice-orders-v1'))");
    await client.query('LOCK TABLE public.master_items IN SHARE ROW EXCLUSIVE MODE');
    const plan = await planImport(client, buffer, fileName);
    if (plan.previousImport?.sameFile) return { ...summarize(plan), idempotent: true };
    if (plan.previousImport) {
      throw new CatalogError(`A carga inicial já foi feita com ${plan.previousImport.fileName}. A produção agora é apontada no sistema.`, 'PRODUCTION_IMPORT_DONE', 409);
    }
    if (plan.planToken !== expectedPlan) throw new CatalogError('Os cadastros mudaram desde a conferência. Analise a planilha novamente.', 'PRODUCTION_IMPORT_STALE', 409);
    if (!plan.helices.length && !plan.brutos.length) throw new CatalogError('Nenhum lote em produção encontrado para importar.');

    const at = new Date().toISOString(), routing = standardRouting();
    const origin = lot => ({ type: 'planilha', file_name: plan.fileName, file_hash: plan.fileHash, sheet: plan.sheetName, row: lot.row, entry_date: lot.entry_date });
    const counterKey = 'hrn_helice_order_counter_v1';
    const counter = (await client.query('SELECT value FROM public.app_state WHERE key=$1 FOR UPDATE', [counterKey])).rows[0];
    let number = Number(counter ? JSON.parse(counter.value) : 0);
    const audit = (key, action, payload) => client.query(
      'INSERT INTO public.audit_log(state_key,action,version,payload,actor,created_at) VALUES($1,$2,1,$3,$4,clock_timestamp())',
      [key, action, JSON.stringify(payload), actor]);
    const insert = (key, value) => client.query(
      'INSERT INTO public.app_state(key,value,version,updated_at) VALUES($1,$2,1,clock_timestamp())', [key, JSON.stringify(value)]);

    for (const lot of plan.helices) {
      number++;
      const requestId = rowKey(plan.fileHash, lot.row);
      // Lote já em produção: o bruto foi consumido fisicamente antes do ERP (decisão de 21/12/2026), sem baixa.
      const order = {
        id: randomUUID(), number: 'OPH-' + String(number).padStart(6, '0'), product_id: lot.product_id, sku: lot.primary_sku,
        description: lot.product_description, unit: lot.unit, quantity: lot.quantity, remaining_quantity: lot.quantity,
        status: 'open', completed_stage_count: lot.stage - 1, current_stage: routing[lot.stage - 1], routing, consumption: [],
        suggested_quantity: null, created_by: actor, created_at: at, version: 1, request_id: requestId, events: [], origin: origin(lot)
      };
      const key = HELICE_ORDER_PREFIX + 'import:' + requestId;
      await insert(key, order);
      await audit(key, 'IMPORT_OP', order);
    }
    await client.query('INSERT INTO public.app_state(key,value,version,updated_at) VALUES($1,$2,1,clock_timestamp()) ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value,version=app_state.version+1,updated_at=clock_timestamp()',
      [counterKey, JSON.stringify(number)]);

    let brutoNumber = 0;
    for (const lot of plan.brutos) {
      brutoNumber++;
      const key = BRUTO_LOT_PREFIX + 'import:' + rowKey(plan.fileHash, lot.row);
      const value = {
        id: randomUUID(), number: 'LB-' + String(brutoNumber).padStart(4, '0'), code: lot.code, description: lot.description,
        stage: lot.stage, quantity: lot.quantity, status: 'open', created_by: actor, created_at: at, version: 1, origin: origin(lot)
      };
      await insert(key, value);
      await audit(key, 'IMPORT_BRUTO_LOT', value);
    }

    const record = {
      file_name: plan.fileName, file_hash: plan.fileHash, sheet: plan.sheetName, imported_by: actor, imported_at: at,
      brute_links: plan.bruteLinks, totals: summarize(plan).totals,
      unmatched: plan.unmatched.map(({ row, sku, description, stage, quantity }) => ({ row, sku, description, stage, quantity }))
    };
    await insert(IMPORT_KEY, record);
    await audit(IMPORT_KEY, 'IMPORT_PCP_LOTS', record);
    return { ...summarize(plan), idempotent: false, importedAt: at };
  });
}

function rankStage(cards) {
  return cards.sort((a, b) => {
    if ((a.stage_priority === null) !== (b.stage_priority === null)) return a.stage_priority === null ? 1 : -1;
    return (a.stage_priority ?? 0) - (b.stage_priority ?? 0) ||
      (a.general_priority ?? Infinity) - (b.general_priority ?? Infinity) ||
      a.sku.localeCompare(b.sku, 'pt-BR') || a.number.localeCompare(b.number, 'pt-BR');
  }).map((card, index) => ({ ...card, stage_rank: index + 1 }));
}

// Prioridade na etapa: a Prio2 da Cobertura recalculada como se as peças do mesmo item em etapas
// mais avançadas já tivessem entrado no estoque (decisão de 21/12/2026).
export function buildProductionBoard({ items, orders, brutoLots, bruteLinks = {}, now = new Date() }) {
  const byId = new Map(items.map(item => [item.id, item]));
  const bySku = new Map(items.map(item => [normalizeIdentifier(item.primary_sku), item]));
  const cutoff = now.getTime() - COMPLETED_VISIBLE_DAYS * 86400000;
  const active = [], unmapped = [];
  for (const order of orders) {
    const stage = boardStageOf(order);
    if (order.status === 'completed' && !(Date.parse(order.finished_at) >= cutoff)) continue;
    if (stage === null) { unmapped.push(order); continue; }
    active.push({ order, stage, pieces: order.status === 'completed' ? order.finished_quantity ?? 0 : order.remaining_quantity });
  }
  const helices = active.map(({ order, stage, pieces }) => {
    const item = byId.get(order.product_id);
    const ahead = stage === FINISHED_STAGE ? 0 : active
      .filter(other => other.order.product_id === order.product_id && other.stage > stage && other.stage < FINISHED_STAGE)
      .reduce((sum, other) => sum + other.pieces, 0);
    const stockOne = item?.stock_one_quantity ?? null;
    const priority = stage === FINISHED_STAGE || stockOne === null ? null
      : prio2FromStock(stockOne + ahead, item.monthly_average, item.description);
    return {
      kind: 'helice', id: order.id, number: order.number, product_id: order.product_id, sku: order.sku,
      description: order.description, stage, pieces, status: order.status, waiting_location: order.waiting_location ?? null,
      ahead, stock_one_quantity: stockOne, monthly_average: item?.monthly_average ?? null,
      general_priority: item?.general_priority ?? null, prio2: item?.prio2 ?? null, stage_priority: priority,
      origin: order.origin?.type ?? 'sistema', finished_at: order.finished_at ?? null
    };
  });

  // Brutos: cobertura = peças do código em produção de bruto ÷ média mensal das hélices que o usam (meta: 2 meses).
  const bruteTotals = new Map();
  for (const lot of brutoLots) bruteTotals.set(lot.code, (bruteTotals.get(lot.code) ?? 0) + lot.quantity);
  const brutos = brutoLots.map(lot => {
    const users = (bruteLinks[lot.code] ?? []).map(sku => bySku.get(normalizeIdentifier(sku))).filter(Boolean);
    const known = users.filter(item => item.monthly_average !== null && item.monthly_average !== undefined);
    const monthly = known.length ? known.reduce((sum, item) => sum + Number(item.monthly_average), 0) : null;
    const stock = bruteTotals.get(lot.code);
    const coverage = monthly ? Math.trunc(stock / monthly * 10) / 10 : null;
    return {
      kind: 'bruto', id: lot.id, number: lot.number, sku: lot.code, description: lot.description, stage: lot.stage,
      pieces: lot.quantity, status: lot.status, ahead: 0, monthly_average: monthly, brute_stock: stock,
      coverage_months: coverage, target_months: BRUTO_TARGET_MONTHS,
      missing_for_target: monthly === null ? null : Math.max(0, Math.ceil(monthly * BRUTO_TARGET_MONTHS - stock)),
      used_by: users.map(item => item.primary_sku), general_priority: null, stage_priority: coverage, origin: 'planilha'
    };
  });

  const stages = PRODUCTION_STAGES.map((name, index) => {
    const stage = index + 1;
    const cards = rankStage([...helices, ...brutos].filter(card => card.stage === stage));
    return { stage, name, cards, lots: cards.length, pieces: cards.reduce((sum, card) => sum + card.pieces, 0) };
  });
  return { stages, unmapped: unmapped.map(order => ({ id: order.id, number: order.number, sku: order.sku, stage: order.routing?.[order.completed_stage_count]?.name ?? null })) };
}

export async function getProductionBoard() {
  const analysis = await getHeliceAnalysis();
  return withConnection(async client => {
    const orders = (await readHeliceOrders(client)).filter(order => ['open', 'waiting', 'completed'].includes(order.status));
    const brutoLots = (await client.query(`SELECT value FROM public.app_state WHERE key LIKE '${BRUTO_LOT_PREFIX}%' ORDER BY key`)).rows
      .map(row => JSON.parse(row.value)).filter(lot => lot.status === 'open');
    const record = await readImport(client);
    const board = buildProductionBoard({ items: analysis.items, orders, brutoLots, bruteLinks: record?.brute_links ?? {} });
    return {
      ...board, generatedAt: new Date().toISOString(), bruteTargetMonths: BRUTO_TARGET_MONTHS, completedVisibleDays: COMPLETED_VISIBLE_DAYS,
      initialImport: record ? { fileName: record.file_name, importedAt: record.imported_at, importedBy: record.imported_by, totals: record.totals, unmatched: record.unmatched } : null
    };
  });
}
