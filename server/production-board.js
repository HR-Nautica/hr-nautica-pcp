import { createHash, randomUUID } from 'node:crypto';
import XLSX from 'xlsx';
import { transaction, withConnection } from './database.js';
import { CatalogError } from './product-catalog.js';
import { HELICE_ORDER_PREFIX, openedOrders, readHeliceOrders } from './helice-order-store.js';
import { refuseIfOpenedAfter } from './open-guard.js';
import { getHeliceAnalysis } from './helice-analysis.js';
import { prio2FromStock } from './helice-coverage.js';
import { FLOW_GATES, FLOW_RULE, flowPlan } from './stage-flow.js';
import { CAPACITY_DEFAULTS, forecastLots, readCapacity } from './production-forecast.js';
import { readBrutoSettings } from './bruto-settings.js';
import { readBrutoDemand } from './bruto-analysis.js';
import { BRUTO_LAST_STAGE, FINISHED_STAGE, PRODUCTION_STAGES, brutoRouting, standardRouting } from './production-stages.js';

export { FINISHED_STAGE, PRODUCTION_STAGES, standardRouting, brutoRouting };
export const BRUTO_TARGET_MONTHS = 2;
export const BRUTO_STOCK_STAGE = 3;
export const IMPORT_KEY = 'hrn_production_import_v1';
export const BRUTO_LOT_PREFIX = 'hrn_bruto_lot_v1:';
const SHEET_NAME = 'prod-comp helices';
const COMPLETED_VISIBLE_DAYS = 7;

const plain = value => String(value ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/\s+/g, ' ').trim().toLowerCase();
export const normalizeIdentifier = value => String(value ?? '').trim().replace(/[a-z]/g, letter => letter.toUpperCase());
// Posição de uma OP no quadro: etapa pendente do roteiro; concluídas ficam em Finalizado
// (bruto concluído vira saldo do Estoque bruto, mostrado pelo saldo do produto).
export function boardStageOf(order) {
  if (order.status === 'completed') return order.kind === 'bruto' ? null : FINISHED_STAGE;
  return stageOfStep(order.routing?.[order.completed_stage_count]);
}
function stageOfStep(step) {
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

async function matchProducts(client, codes, itemType) {
  const normalized = [...new Set(codes.map(normalizeIdentifier))];
  if (!normalized.length) return new Map();
  const rows = (await client.query(`SELECT DISTINCT ON (code) code,id,primary_sku,description,unit FROM (
      SELECT i.primary_sku_normalized AS code,i.id,i.primary_sku,i.description,i.unit,0 AS rank FROM public.master_items i
        WHERE i.status='active' AND i.item_type=$2 AND i.primary_sku_normalized=ANY($1::text[])
      UNION ALL
      SELECT a.normalized_code,i.id,i.primary_sku,i.description,i.unit,1 FROM public.item_aliases a
        JOIN public.master_items i ON i.id=a.item_id
        WHERE a.status='active' AND i.status='active' AND i.item_type=$2 AND a.normalized_code=ANY($1::text[])
    ) found ORDER BY code,rank,primary_sku`, [normalized, itemType])).rows;
  return new Map(rows.map(row => [row.code, row]));
}
const matchHelices = (client, skus) => matchProducts(client, skus, 'Hélice usinada');

export async function readImport(client) {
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

// Prioridade do bruto, única para as OPs de bruto e para o quadro (pedido do responsável em 22/12/2026):
// estoque (saldo + polimento em diante) menos o que as hélices ainda vão consumir (Colocar OP), em meses de venda.
// As OPs de hélice já abertas não entram: baixaram o bruto na abertura.
const LOW_SALES = 2; // média abaixo de 2/mês não gera urgência, como na Prio2 da planilha
export function brutoPriority(group, targetMonths) {
  const demand = group.users.reduce((sum, item) => sum + Math.max(0, Number(item.suggested_op ?? 0) || 0), 0);
  const balance = group.brute_stock - demand;
  const monthsAfter = group.monthly ? Math.trunc(balance / group.monthly * 10) / 10 : null;
  const lowSales = balance >= 0 && group.monthly !== null && group.monthly < LOW_SALES;
  // Falta sem média de venda vale -1, como "em falta" na Prio2; quase sem venda nunca passa à frente da meta.
  const value = lowSales ? Math.max(targetMonths, monthsAfter ?? 0) : monthsAfter ?? (balance < 0 ? -1 : null);
  return { value, level: value === null ? 'sem_dados' : balance < 0 || value < 1 ? 'alta' : value < targetMonths ? 'media' : 'baixa',
    helice_demand: demand, missing: Math.max(0, Math.ceil(-balance)), months_after: monthsAfter, low_sales: lowSales };
}
// Mesma ordem nas duas telas: menor sobra, maior falta, maior média.
export const compareBrutos = (a, b) => (a.stage_priority ?? Infinity) - (b.stage_priority ?? Infinity) || b.missing - a.missing
  || (b.monthly_average ?? 0) - (a.monthly_average ?? 0) || a.sku.localeCompare(b.sku, 'pt-BR', { numeric: true });

function rankStage(cards) {
  return cards.sort((a, b) => {
    if ((a.stage_priority === null) !== (b.stage_priority === null)) return a.stage_priority === null ? 1 : -1;
    const brutes = (a.kind !== 'helice') + (b.kind !== 'helice');
    return (a.stage_priority ?? 0) - (b.stage_priority ?? 0) ||
      (brutes === 1 ? (a.kind === 'helice' ? -1 : 1) : brutes === 2 ? compareBrutos(a, b) : 0) ||
      (a.general_priority ?? Infinity) - (b.general_priority ?? Infinity) ||
      a.sku.localeCompare(b.sku, 'pt-BR') || a.number.localeCompare(b.number, 'pt-BR');
  }).map((card, index) => ({ ...card, stage_rank: index + 1 }));
}

const pieceCount = order => order.status === 'completed' ? order.finished_quantity ?? 0 : order.remaining_quantity;
export const sumAverages = list => {
  const known = list.filter(item => item?.monthly_average !== null && item?.monthly_average !== undefined);
  return known.length ? known.reduce((sum, item) => sum + Number(item.monthly_average), 0) : null;
};

// Agrupa por bruto (produto cadastrado ou, sem cadastro, código da planilha) o saldo físico, as peças em
// fundição/polimento (OPs e lotes) e a média das hélices que usam o bruto (BOM ou vínculo da aba Cobertura).
// Necessidade = arredondar para cima em centenas(média × meses − estoque − produzindo), como a aba BRUTO (coluna F).
export function groupBrutos({ items, orders = [], brutoLots = [], brutoProducts = [], bruteLinks = {}, codes = [], targetMonths = BRUTO_TARGET_MONTHS }) {
  const bySku = new Map(items.map(item => [normalizeIdentifier(item.primary_sku), item]));
  const productById = new Map(brutoProducts.map(product => [product.id, product]));
  const productByCode = new Map(brutoProducts.map(product => [normalizeIdentifier(product.primary_sku), product]));
  const entries = [
    ...orders.map(({ order, stage, pieces }) => ({
      key: 'p:' + order.product_id, product: productById.get(order.product_id), code: normalizeIdentifier(order.origin?.code ?? order.sku),
      card: { kind: 'bruto', id: order.id, number: order.number, product_id: order.product_id, sku: order.sku, description: order.description,
        stage, pieces, status: order.status, waiting_location: order.waiting_location ?? null, origin: order.origin?.type ?? 'sistema' }
    })),
    ...brutoLots.map(lot => {
      const product = productByCode.get(lot.code);
      return { key: product ? 'p:' + product.id : 'c:' + lot.code, product, code: lot.code,
        card: { kind: 'bruto_lot', id: lot.id, number: lot.number, product_id: product?.id ?? null, sku: lot.code, description: lot.description,
          stage: lot.stage, pieces: lot.quantity, status: lot.status, origin: 'planilha' } };
    }),
    ...brutoProducts.filter(product => Number(product.physical_quantity) > 0).map(product => ({
      key: 'p:' + product.id, product, code: normalizeIdentifier(product.primary_sku),
      card: { kind: 'bruto_stock', id: 'stock:' + product.id, number: 'Estoque', product_id: product.id, sku: product.primary_sku,
        description: product.description, stage: BRUTO_STOCK_STAGE, pieces: Number(product.physical_quantity), status: 'stock', origin: 'estoque' }
    }))
  ];
  const groups = new Map();
  const touch = (key, product, code) => {
    const group = groups.get(key) ?? { key, product: null, codes: new Set(), casting: 0, polishing: 0 };
    group.product ??= product ?? null;
    if (code) group.codes.add(code);
    groups.set(key, group);
    return group;
  };
  for (const product of brutoProducts) touch('p:' + product.id, product, normalizeIdentifier(product.primary_sku));
  for (const code of codes.map(normalizeIdentifier)) {
    const product = productByCode.get(code);
    touch(product ? 'p:' + product.id : 'c:' + code, product, code);
  }
  for (const entry of entries) {
    const group = touch(entry.key, entry.product, entry.code);
    if (entry.card.kind === 'bruto_stock') continue;
    if (entry.card.stage <= 1) group.casting += entry.card.pieces; else group.polishing += entry.card.pieces;
  }
  for (const group of groups.values()) {
    const users = new Map();
    if (group.product) for (const item of items) if ((item.raw_products ?? []).some(raw => raw.id === group.product.id)) users.set(item.id, item);
    for (const code of group.codes) for (const sku of bruteLinks[code] ?? []) {
      const item = bySku.get(normalizeIdentifier(sku));
      if (item) users.set(item.id, item);
    }
    group.code = group.product ? group.product.primary_sku : [...group.codes][0];
    group.users = [...users.values()].sort((x, y) => x.primary_sku.localeCompare(y.primary_sku, 'pt-BR'));
    group.monthly = sumAverages(group.users);
    group.physical = group.product ? Math.max(0, Number(group.product.physical_quantity ?? 0)) : 0;
    group.inProduction = group.casting + group.polishing;
    group.stock = group.physical + group.inProduction;
    // Estoque de bruto = saldo físico + o que já foi fundido (polimento em diante); fundição é bruto em produção.
    // Cobertura (meta de 2 meses) considera só o estoque, como "Cobertura Bruto (meses)" da aba BRUTO;
    // Produzir desconta estoque e fundição, como a coluna F.
    group.brute_stock = group.physical + group.polishing;
    group.coverage = group.monthly ? Math.trunc(group.brute_stock / group.monthly * 10) / 10 : null;
    group.need = group.monthly === null ? null : Math.ceil(Math.max(0, group.monthly * targetMonths - group.stock) / 100) * 100;
  }
  return { entries, groups };
}

// Estoque bruto e Estoque usinado: quanto de cada lote pode seguir. Saldo de bruto: o que as hélices pedem em Colocar OP. Lotes do mesmo item dividem a mesma necessidade,
// pela ordem da fila (os em espera por último); quem pode seguir fica no topo da coluna.
function planFlowStage(ranked, stage, productionMonths) {
  const sent = new Map(), plans = new Map();
  for (const card of [...ranked].sort((a, b) => (a.status === 'waiting') - (b.status === 'waiting'))) {
    if (card.kind === 'bruto_stock') {
      const send = Math.min(card.pieces, card.helice_demand);
      plans.set(card.id, { stage, send, hold: card.pieces - send });
    }
    if (card.kind !== 'helice' || card.stock_one_quantity === null) continue;
    const before = sent.get(card.product_id) ?? 0;
    const plan = flowPlan({ stage, productionMonths, available: Number(card.stock_one_quantity) + card.ahead + before, monthly: card.monthly_average, pieces: card.pieces });
    plans.set(card.id, plan);
    sent.set(card.product_id, before + (plan?.send ?? 0));
  }
  const cards = ranked.map(card => ({ ...card, flow: plans.get(card.id) ?? null }));
  return [...cards.filter(card => card.flow?.send > 0), ...cards.filter(card => !(card.flow?.send > 0))].map((card, index) => ({ ...card, stage_rank: index + 1 }));
}

// Prioridade na etapa: a Prio2 da Cobertura recalculada como se as peças do mesmo item em etapas
// mais avançadas já tivessem entrado no estoque (decisão de 21/12/2026).
// Brutos: cobertura = (estoque físico do bruto + peças em OP/lote de bruto) ÷ média mensal das hélices
// que usam o bruto, como as colunas D/E da aba BRUTO; meta de 2 meses.
export function buildProductionBoard({ items, brutoItems = items, orders, brutoLots = [], brutoProducts = [], bruteLinks = {}, targetMonths = BRUTO_TARGET_MONTHS, productionMonths, capacity = CAPACITY_DEFAULTS, stop = null, now = new Date() }) {
  const byId = new Map(items.map(item => [item.id, item]));
  const bySku = new Map(items.map(item => [normalizeIdentifier(item.primary_sku), item]));
  const cutoff = now.getTime() - COMPLETED_VISIBLE_DAYS * 86400000;
  const active = [], unmapped = [];
  for (const order of orders) {
    if (order.kind === 'bucha') continue; // buchas têm análise e OPs próprias
    if (order.kind === 'bruto' && order.status === 'completed') continue;
    if (order.status === 'completed' && !(Date.parse(order.finished_at) >= cutoff)) continue;
    const stage = boardStageOf(order);
    if (stage === null) { unmapped.push(order); continue; }
    active.push({ order, stage, pieces: pieceCount(order) });
  }

  const helices = active.filter(entry => entry.order.kind !== 'bruto').map(({ order, stage, pieces }) => {
    const item = byId.get(order.product_id);
    const ahead = stage === FINISHED_STAGE ? 0 : active
      .filter(other => other.order.kind !== 'bruto' && other.order.product_id === order.product_id && other.stage > stage && other.stage < FINISHED_STAGE)
      .reduce((sum, other) => sum + other.pieces, 0);
    const stockOne = item?.stock_one_quantity ?? null;
    const priority = stage === FINISHED_STAGE || stockOne === null ? null
      : prio2FromStock(stockOne + ahead, item.monthly_average, item.description);
    return {
      kind: 'helice', id: order.id, number: order.number, product_id: order.product_id, sku: order.sku,
      description: order.description, stage, pieces, status: order.status, waiting_location: order.waiting_location ?? null,
      ahead, physical_quantity: item?.physical_quantity ?? null, stock_one_quantity: stockOne, monthly_average: item?.monthly_average ?? null,
      general_priority: item?.general_priority ?? null, prio2: item?.prio2 ?? null, stage_priority: priority,
      origin: order.origin?.type ?? 'sistema', finished_at: order.finished_at ?? null
    };
  });

  const { entries, groups } = groupBrutos({ items: brutoItems, orders: active.filter(entry => entry.order.kind === 'bruto'), brutoLots, brutoProducts, bruteLinks, targetMonths });
  const brutos = entries.map(({ key, card }) => {
    const group = groups.get(key), { value, helice_demand, missing, level } = brutoPriority(group, targetMonths);
    return { ...card, helice_demand, missing, level, ahead: 0, monthly_average: group.monthly, brute_stock: group.stock, physical_stock: group.physical,
      coverage_months: group.coverage, target_months: targetMonths, missing_for_target: group.need,
      used_by: group.users.map(item => item.primary_sku), general_priority: null, stage_priority: value };
  });

  const stages = PRODUCTION_STAGES.map((name, index) => {
    const stage = index + 1;
    const ranked = rankStage([...helices, ...brutos].filter(card => card.stage === stage)), cards = FLOW_GATES[stage] ? planFlowStage(ranked, stage, productionMonths) : ranked;
    return { stage, name, cards, lots: cards.length, pieces: cards.reduce((sum, card) => sum + card.pieces, 0) };
  });
  // Entrada prevista de cada lote. Hélice: no estoque; bruto: polido, no Estoque bruto.
  const paths = new Map([
    ...active.filter(({ stage }) => stage < FINISHED_STAGE).map(({ order }) => [order.id, order.routing.slice(order.completed_stage_count).map(stageOfStep)]),
    ...brutoLots.map(lot => [lot.id, Array.from({ length: Math.max(0, BRUTO_LAST_STAGE - lot.stage + 1) }, (_, index) => lot.stage + index)])
  ]);
  const forecasts = forecastLots({ cards: stages.slice(0, FINISHED_STAGE - 1).flatMap(({ cards }) => cards), paths, stages: capacity, stop, productionMonths, now });
  for (const { cards } of stages) for (const card of cards) card.forecast = forecasts.get(card.id) ?? null;
  return { stages, unmapped: unmapped.map(order => ({ id: order.id, number: order.number, sku: order.sku, stage: order.routing?.[order.completed_stage_count]?.name ?? null })) };
}

const tinyControlsPhysical = item => {
  const fields = item.source_metadata?.tinyImportFields;
  return Array.isArray(fields) ? fields.includes('physical_quantity') : Boolean(item.tiny_import_enabled);
};
export function brutoStockIssue(product) {
  if (!product) return 'Bruto não encontrado.';
  if (product.status !== 'active') return `${product.primary_sku}: bruto inativo.`;
  if (product.item_type !== 'Hélice bruta') return `${product.primary_sku}: o produto não é do tipo Hélice bruta.`;
  if (product.stock_authority !== 'erp' || tinyControlsPhysical(product)) {
    return `${product.primary_sku}: estoque físico controlado pelo Tiny. Configure o bruto para controle interno antes de produzir.`;
  }
  return null;
}
export async function readBrutoProducts(client, ids = null) {
  return (await client.query(`SELECT i.id,i.primary_sku,i.description,i.unit,i.status,i.item_type,i.source_metadata,i.tiny_import_enabled,
      s.physical_quantity,s.stock_authority FROM public.master_items i LEFT JOIN public.product_stock_balances s ON s.product_id=i.id
      WHERE i.item_type='Hélice bruta' ${ids ? 'AND i.id=ANY($1::uuid[])' : "AND i.status='active'"} ORDER BY i.primary_sku_normalized`, ids ? [ids] : [])).rows;
}
export async function listBrutoProducts() {
  return withConnection(async client => (await readBrutoProducts(client)).map(product => ({
    id: product.id, primary_sku: product.primary_sku, description: product.description, unit: product.unit,
    physical_quantity: product.physical_quantity, issue: brutoStockIssue(product)
  })));
}
export async function readOpenBrutoLots(client, lock = false) {
  return (await client.query(`SELECT key,value FROM public.app_state WHERE key LIKE '${BRUTO_LOT_PREFIX}%' ORDER BY key${lock ? ' FOR UPDATE' : ''}`)).rows
    .map(row => ({ key: row.key, ...JSON.parse(row.value) })).filter(lot => lot.status === 'open');
}

const BRUTO_COUNTER_KEY = 'hrn_bruto_order_counter_v1';
async function nextBrutoNumbers(client, count) {
  const row = (await client.query('SELECT value FROM public.app_state WHERE key=$1 FOR UPDATE', [BRUTO_COUNTER_KEY])).rows[0];
  const first = Number(row ? JSON.parse(row.value) : 0) + 1;
  await client.query('INSERT INTO public.app_state(key,value,version,updated_at) VALUES($1,$2,1,clock_timestamp()) ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value,version=app_state.version+1,updated_at=clock_timestamp()',
    [BRUTO_COUNTER_KEY, JSON.stringify(first + count - 1)]);
  return Array.from({ length: count }, (_, index) => 'OPB-' + String(first + index).padStart(6, '0'));
}
function brutoOrder({ number, product, quantity, stage, actor, at, requestId, origin = null }) {
  const routing = brutoRouting();
  return {
    id: randomUUID(), kind: 'bruto', number, product_id: product.id, sku: product.primary_sku, description: product.description,
    unit: product.unit, quantity, remaining_quantity: quantity, status: 'open', completed_stage_count: stage - 1,
    current_stage: routing[stage - 1], routing, consumption: [], suggested_quantity: null, created_by: actor, created_at: at,
    version: 1, request_id: requestId, events: [], ...(origin ? { origin } : {})
  };
}
const validActor = actor => { if (typeof actor !== 'string' || !actor.trim() || actor.length > 100) throw new CatalogError('Usuário inválido.'); };
const auditRow = (client, key, action, payload, actor) => client.query(
  'INSERT INTO public.audit_log(state_key,action,version,payload,actor,created_at) VALUES($1,$2,1,$3,$4,clock_timestamp())',
  [key, action, JSON.stringify(payload), actor]);

// Nova OP de bruto (coquilha): começa em "Produzindo fundido"; não consome insumos (regra ainda não definida).
export async function openBrutoOrder(productId, input, actor) {
  validActor(actor);
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(String(productId))) throw new CatalogError('Bruto inválido.');
  const quantity = input?.quantity, requestId = String(input?.requestId ?? '');
  if (!Number.isSafeInteger(quantity) || quantity <= 0 || quantity > 1e9) throw new CatalogError('Informe uma quantidade inteira de peças entre 1 e 1 bilhão.');
  if (!/^[a-f0-9]{32}$/.test(requestId)) throw new CatalogError('Identificador da solicitação inválido.');
  const id = productId.toLowerCase();
  return transaction(async client => {
    await client.query("SELECT pg_advisory_xact_lock(hashtext('helice-orders-v1'))");
    const key = HELICE_ORDER_PREFIX + 'bruto:' + requestId;
    const previous = (await client.query('SELECT value FROM public.app_state WHERE key=$1', [key])).rows[0];
    if (previous) {
      const order = JSON.parse(previous.value);
      if (order.product_id !== id || order.quantity !== quantity || order.created_by !== actor) throw new CatalogError('Identificador de abertura já usado com outros dados.', 'OP_REQUEST_CONFLICT', 409);
      return { order, idempotent: true };
    }
    await client.query('LOCK TABLE public.master_items IN SHARE ROW EXCLUSIVE MODE');
    refuseIfOpenedAfter(input.seenAt, await openedOrders(client, 'bruto', id));
    const [product] = await readBrutoProducts(client, [id]);
    const issue = brutoStockIssue(product);
    if (issue) throw new CatalogError(issue, 'BRUTO_NOT_PRODUCIBLE', 409);
    const [number] = await nextBrutoNumbers(client, 1);
    const order = brutoOrder({ number, product, quantity, stage: 1, actor, at: new Date().toISOString(), requestId });
    await client.query('INSERT INTO public.app_state(key,value,version,updated_at) VALUES($1,$2,1,clock_timestamp())', [key, JSON.stringify(order)]);
    await auditRow(client, key, 'OPEN_BRUTO_OP', order, actor);
    return { order, idempotent: false };
  });
}

async function planLotConversion(client) {
  const lots = await readOpenBrutoLots(client);
  const matches = await matchProducts(client, lots.map(lot => lot.code), 'Hélice bruta');
  const ids = [...new Set([...matches.values()].map(match => match.id))];
  const products = new Map((ids.length ? await readBrutoProducts(client, ids) : []).map(product => [product.id, product]));
  const convert = [], blocked = [], unmatched = [];
  for (const lot of lots) {
    const match = matches.get(normalizeIdentifier(lot.code));
    const summary = { id: lot.id, number: lot.number, code: lot.code, stage: lot.stage, quantity: lot.quantity };
    if (!match) { unmatched.push(summary); continue; }
    const product = products.get(match.id);
    const issue = lot.stage > BRUTO_LAST_STAGE ? `${lot.code}: lote já em estoque bruto; lance o saldo pelo inventário.` : brutoStockIssue(product);
    if (issue) blocked.push({ ...summary, sku: product.primary_sku, reason: issue });
    else convert.push({ lot, product, summary: { ...summary, sku: product.primary_sku, product_id: product.id } });
  }
  const planToken = createHash('sha256').update(JSON.stringify({
    convert: convert.map(entry => [entry.lot.id, entry.lot.version, entry.product.id]), blocked: blocked.map(entry => entry.id), unmatched: unmatched.map(entry => entry.id)
  })).digest('hex');
  return { convert, blocked, unmatched, planToken };
}
const conversionSummary = plan => ({
  planToken: plan.planToken, convert: plan.convert.map(entry => entry.summary), blocked: plan.blocked, unmatched: plan.unmatched,
  totals: { convert: plan.convert.length, pieces: plan.convert.reduce((sum, entry) => sum + entry.lot.quantity, 0), blocked: plan.blocked.length, unmatched: plan.unmatched.length }
});

// Lotes de bruto da carga inicial → OPs de bruto na mesma etapa, ligadas ao produto bruto cadastrado.
export async function convertBrutoLots({ preview = true, expectedPlan } = {}, actor) {
  validActor(actor);
  if (preview) return withConnection(async client => conversionSummary(await planLotConversion(client)));
  if (!/^[0-9a-f]{64}$/.test(String(expectedPlan ?? ''))) throw new CatalogError('Confira os lotes antes de confirmar.');
  return transaction(async client => {
    await client.query("SELECT pg_advisory_xact_lock(hashtext('helice-orders-v1'))");
    await client.query('LOCK TABLE public.master_items IN SHARE ROW EXCLUSIVE MODE');
    await readOpenBrutoLots(client, true);
    const plan = await planLotConversion(client);
    if (plan.planToken !== expectedPlan) throw new CatalogError('Os lotes ou cadastros mudaram. Confira novamente.', 'BRUTO_CONVERSION_STALE', 409);
    if (!plan.convert.length) throw new CatalogError('Nenhum lote pronto para gerar OP.');
    const numbers = await nextBrutoNumbers(client, plan.convert.length), at = new Date().toISOString(), orders = [];
    for (const [index, { lot, product }] of plan.convert.entries()) {
      const requestId = createHash('sha256').update('lot:' + lot.id).digest('hex').slice(0, 32);
      const order = brutoOrder({ number: numbers[index], product, quantity: lot.quantity, stage: lot.stage, actor, at, requestId,
        origin: { type: 'lote_bruto', lot_id: lot.id, lot_number: lot.number, code: lot.code, ...(lot.origin ? { planilha: lot.origin } : {}) } });
      const key = HELICE_ORDER_PREFIX + 'bruto:' + requestId;
      await client.query('INSERT INTO public.app_state(key,value,version,updated_at) VALUES($1,$2,1,clock_timestamp())', [key, JSON.stringify(order)]);
      await auditRow(client, key, 'OPEN_BRUTO_OP', order, actor);
      const { key: lotKey, ...stored } = lot;
      const converted = { ...stored, status: 'converted', order_id: order.id, order_number: order.number, converted_at: at, converted_by: actor, version: lot.version + 1 };
      await client.query('UPDATE public.app_state SET value=$2,version=version+1,updated_at=clock_timestamp() WHERE key=$1', [lotKey, JSON.stringify(converted)]);
      await auditRow(client, lotKey, 'CONVERT_BRUTO', converted, actor);
      orders.push(order);
    }
    return { ...conversionSummary(plan), orders: orders.map(order => ({ id: order.id, number: order.number, sku: order.sku, quantity: order.quantity })) };
  });
}

export async function getProductionBoard() {
  const analysis = await getHeliceAnalysis();
  return withConnection(async client => {
    const orders = (await readHeliceOrders(client)).filter(order => ['open', 'waiting', 'completed'].includes(order.status));
    const brutoLots = await readOpenBrutoLots(client);
    const brutoProducts = await readBrutoProducts(client);
    const record = await readImport(client);
    const { parameters } = await readBrutoSettings(client), capacity = await readCapacity(client);
    // Médias, Colocar OP e vínculos hélice → bruto da mesma fonte da Análise e das OPs de bruto.
    const { items: brutoItems, bruteLinks } = await readBrutoDemand(client, analysis.items, record);
    const board = buildProductionBoard({ items: analysis.items, brutoItems, orders, brutoLots, brutoProducts, bruteLinks, targetMonths: parameters.targetMonths, productionMonths: analysis.parameters.productionMonths, capacity: capacity.stages, stop: capacity.stop });
    return {
      ...board, generatedAt: new Date().toISOString(), bruteTargetMonths: parameters.targetMonths, heliceTargetMonths: analysis.parameters.targetMonths, completedVisibleDays: COMPLETED_VISIBLE_DAYS, flowRule: FLOW_RULE, productionMonths: analysis.parameters.productionMonths,
      capacity, pendingBrutoLots: brutoLots.length,
      initialImport: record ? { fileName: record.file_name, importedAt: record.imported_at, importedBy: record.imported_by, totals: record.totals, unmatched: record.unmatched } : null
    };
  });
}

// Previsão por OP, para a Análise e as listas: mesmo cálculo do quadro.
export async function getProductionForecast() {
  const { stages, generatedAt } = await getProductionBoard();
  return { generatedAt, orders: Object.fromEntries(stages.flatMap(({ cards }) => cards).filter(card => card.forecast).map(card => [card.id, card.forecast])) };
}

// Cancelamento das OPs abertas na tela (sem origem de planilha) e zeragem do saldo físico dos brutos —
// pedido do responsável em 21/12/2026. Nada é apagado: a OP fica com status "cancelled" e auditoria
// CANCEL_OP; o saldo zerado registra ZERO_BRUTO_STOCK. OPs da carga da planilha e as geradas de lotes de bruto ficam.
async function planManualReset(client, lock = false) {
  const rows = (await client.query(`SELECT key,value,version FROM public.app_state WHERE key LIKE 'hrn_helice_order_v1:%' ORDER BY key${lock ? ' FOR UPDATE' : ''}`)).rows
    .map(row => ({ key: row.key, rowVersion: Number(row.version), order: JSON.parse(row.value) }));
  const byId = new Map(rows.map(row => [row.order.id, row.order]));
  const rootOf = order => { let current = order; const seen = new Set(); while (current?.parent_id && byId.has(current.parent_id) && !seen.has(current.id)) { seen.add(current.id); current = byId.get(current.parent_id); } return current; };
  // Só hélices e brutos: OP de bucha (e seus lotes) tem quadro próprio e nunca é cancelada por aqui.
  const orders = rows.filter(row => row.order.status !== 'cancelled' && !rootOf(row.order).origin && rootOf(row.order).kind !== 'bucha');
  const balances = (await client.query(`SELECT i.id,i.primary_sku,i.description,i.source_metadata,i.tiny_import_enabled,s.physical_quantity,s.version,s.stock_authority
      FROM public.master_items i JOIN public.product_stock_balances s ON s.product_id=i.id
      WHERE i.item_type='Hélice bruta' AND s.physical_quantity IS NOT NULL AND s.physical_quantity<>0 ORDER BY i.primary_sku_normalized${lock ? ' FOR UPDATE OF s' : ''}`)).rows;
  const zero = balances.filter(row => row.stock_authority === 'erp' && !tinyControlsPhysical(row));
  const kept = balances.filter(row => !zero.includes(row));
  const planToken = createHash('sha256').update(JSON.stringify({ orders: orders.map(row => [row.key, row.order.version]), zero: zero.map(row => [row.id, String(row.version)]) })).digest('hex');
  return { orders, zero, kept, planToken };
}
const resetSummary = plan => ({
  planToken: plan.planToken,
  orders: plan.orders.map(({ order }) => ({ id: order.id, number: order.number, kind: order.kind === 'bruto' ? 'bruto' : 'helice', sku: order.sku, description: order.description,
    status: order.status, pieces: order.status === 'completed' ? order.finished_quantity ?? 0 : order.remaining_quantity, created_by: order.created_by, created_at: order.created_at })),
  zero: plan.zero.map(row => ({ id: row.id, sku: row.primary_sku, description: row.description, physical_quantity: Number(row.physical_quantity) })),
  kept: plan.kept.map(row => ({ id: row.id, sku: row.primary_sku, physical_quantity: Number(row.physical_quantity), reason: 'Estoque controlado pelo Tiny' }))
});

export async function resetManualProduction({ preview = true, expectedPlan, reason } = {}, actor) {
  validActor(actor);
  if (preview) return withConnection(async client => resetSummary(await planManualReset(client)));
  if (!/^[0-9a-f]{64}$/.test(String(expectedPlan ?? ''))) throw new CatalogError('Confira a lista antes de confirmar.');
  const note = String(reason ?? '').trim().slice(0, 300) || 'Cancelada para manter a produção conforme a planilha.';
  return transaction(async client => {
    await client.query("SELECT pg_advisory_xact_lock(hashtext('helice-orders-v1'))");
    const plan = await planManualReset(client, true);
    if (plan.planToken !== expectedPlan) throw new CatalogError('As OPs ou os saldos mudaram desde a conferência. Confira novamente.', 'RESET_STALE', 409);
    const at = new Date().toISOString();
    for (const { key, order } of plan.orders) {
      const cancelled = { ...order, previous_status: order.status, status: 'cancelled', cancelled_at: at, cancelled_by: actor, cancel_reason: note, version: order.version + 1,
        events: [...(order.events ?? []), { action: 'cancel', actor, at, notes: note, previous_status: order.status }] };
      await client.query('UPDATE public.app_state SET value=$2,version=version+1,updated_at=clock_timestamp() WHERE key=$1', [key, JSON.stringify(cancelled)]);
      await client.query('INSERT INTO public.audit_log(state_key,action,version,payload,actor,created_at) VALUES($1,$2,$3,$4,$5,clock_timestamp())',
        [key, 'CANCEL_OP', cancelled.version, JSON.stringify({ number: order.number, previous_status: order.status, reason: note }), actor]);
    }
    for (const row of plan.zero) {
      const changed = await client.query(`UPDATE public.product_stock_balances SET physical_quantity=0,version=version+1,updated_at=clock_timestamp(),source_position_at=clock_timestamp(),updated_by=$3
        WHERE product_id=$1 AND version=$2 AND stock_authority='erp' RETURNING version`, [row.id, row.version, actor]);
      if (!changed.rowCount) throw new CatalogError('O saldo de um bruto mudou. Confira novamente.', 'RESET_STALE', 409);
      await client.query('INSERT INTO public.audit_log(state_key,action,version,payload,actor,created_at) VALUES($1,$2,$3,$4,$5,clock_timestamp())',
        ['product_stock:' + row.id, 'ZERO_BRUTO_STOCK', Number(changed.rows[0].version), JSON.stringify({ sku: row.primary_sku, previous: Number(row.physical_quantity), current: 0, reason: note }), actor]);
    }
    return { ...resetSummary(plan), cancelledAt: at };
  });
}
