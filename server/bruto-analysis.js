import { createHash, randomUUID } from 'node:crypto';
import XLSX from 'xlsx';
import { transaction, withConnection } from './database.js';
import { CatalogError } from './product-catalog.js';
import { getHeliceAnalysis } from './helice-analysis.js';
import { readHeliceOrders } from './helice-order-store.js';
import { readBrutoSettings } from './bruto-settings.js';
import { BRUTO_MODEL_CODES } from './production-stages.js';
import { buildLigaPlan, readLiga } from './liga-stock.js';
import { followHelices, linkBrutos, readSkuNames } from './sku-links.js';
import {
  BRUTO_LOT_PREFIX, boardStageOf, brutoPriority, brutoStockIssue, compareBrutos, groupBrutos, normalizeIdentifier,
  readBrutoProducts, readImport, readOpenBrutoLots, sumAverages
} from './production-board.js';

// Análise de Produção → Brutos: reproduz a tabela da aba BRUTO (estoque, produzindo, média, cobertura, produzir)
// com os dados do ERP. A necessidade não cria OP sozinha: o usuário abre a OP de bruto a partir da sugestão.
export const BRUTO_OPS_IMPORT_KEY = 'hrn_bruto_ops_import_v1';
const plain = value => String(value ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/\s+/g, ' ').trim().toLowerCase();

function headerAt(rows, labels, from = 0) {
  for (let index = from; index < rows.length; index++) {
    const cells = (rows[index] ?? []).map(plain);
    if (labels.every(label => cells.includes(label))) return { index, cells };
  }
  return null;
}
const excelDate = value => {
  if (typeof value !== 'number') return value ? String(value).slice(0, 40) : null;
  const date = XLSX.SSF.parse_date_code(value);
  return date ? `${date.y}-${String(date.m).padStart(2, '0')}-${String(date.d).padStart(2, '0')}` : null;
};

// Aba BRUTO: lista de códigos (tabela do topo) e OPs de fundição com status "Aberta" (tabela Controle de OPs).
export function parseBrutoSheet(buffer) {
  let workbook;
  try { workbook = XLSX.read(buffer, { type: 'buffer', cellFormula: false, cellHTML: false, bookVBA: false }); }
  catch { throw new CatalogError('Não foi possível ler a planilha. Envie o arquivo .xlsx ou .xlsm original.'); }
  const sheetName = workbook.SheetNames.find(name => plain(name) === 'bruto');
  if (!sheetName) throw new CatalogError('A planilha precisa da aba "BRUTO".');
  const rows = XLSX.utils.sheet_to_json(workbook.Sheets[sheetName], { header: 1, defval: null, raw: true, blankrows: true });
  const codes = [];
  const summary = headerAt(rows, ['codigo bruto', 'media mensal']);
  if (summary) {
    const at = summary.cells.indexOf('codigo bruto');
    for (const row of rows.slice(summary.index + 1)) {
      const code = String(row?.[at] ?? '').trim();
      if (!code) break;
      codes.push(normalizeIdentifier(code));
    }
  }
  const control = headerAt(rows, ['codigo op', 'coquilha', 'qtd op', 'status']);
  if (!control) throw new CatalogError('Tabela "Controle de OPs" não encontrada na aba BRUTO (Código OP, Coquilha, Qtd OP, Status).');
  const col = label => control.cells.indexOf(label);
  const open = [], skipped = [];
  let others = 0;
  for (let index = control.index + 1; index < rows.length; index++) {
    const row = rows[index] ?? [], line = index + 1;
    const number = String(row[col('codigo op')] ?? '').trim(), code = normalizeIdentifier(row[col('coquilha')]);
    if (!number && !code) continue;
    if (plain(row[col('status')]) !== 'aberta') { others++; continue; }
    const quantity = Number(row[col('qtd op')]);
    if (!code || !Number.isSafeInteger(quantity) || quantity <= 0) { skipped.push({ row: line, number, reason: 'Coquilha ou quantidade inválida' }); continue; }
    open.push({ row: line, number, code, quantity, entry_date: excelDate(row[col('data geracao')]) });
  }
  return { sheetName, codes: [...new Set(codes)], open, others, skipped };
}

export async function readOpsImport(client) {
  const row = (await client.query('SELECT value FROM public.app_state WHERE key=$1', [BRUTO_OPS_IMPORT_KEY])).rows[0];
  return row ? JSON.parse(row.value) : null;
}

async function planOpsImport(client, buffer, fileName) {
  const fileHash = createHash('sha256').update(buffer).digest('hex');
  const parsed = parseBrutoSheet(buffer);
  const previous = await readOpsImport(client);
  const planToken = createHash('sha256').update(JSON.stringify({ fileHash, open: parsed.open.map(op => [op.row, op.code, op.quantity]), previous: previous?.file_hash ?? null })).digest('hex');
  return { ...parsed, fileHash, fileName: String(fileName || 'planilha').slice(0, 200), planToken, previous };
}
const opsSummary = plan => ({
  fileName: plan.fileName, sheetName: plan.sheetName, planToken: plan.planToken,
  previousImport: plan.previous ? { fileName: plan.previous.file_name, importedAt: plan.previous.imported_at, importedBy: plan.previous.imported_by, sameFile: plan.previous.file_hash === plan.fileHash } : null,
  open: plan.open.map(({ row, number, code, quantity, entry_date }) => ({ row, number, code, quantity, entry_date })),
  totals: { open: plan.open.length, pieces: plan.open.reduce((sum, op) => sum + op.quantity, 0), codes: plan.codes.length, others: plan.others, skipped: plan.skipped.length },
  skipped: plan.skipped
});

// Carga única das OPs de fundição abertas: viram lotes de bruto em "Produzindo fundido", sem alterar estoque.
// Depois, "Gerar OPs dos lotes de bruto" as transforma em OPs de bruto ligadas ao cadastro.
export async function importBrutoOps(buffer, { actor, fileName, preview = true, expectedPlan } = {}) {
  if (!Buffer.isBuffer(buffer) || !buffer.length) throw new CatalogError('Arquivo vazio.');
  if (typeof actor !== 'string' || !actor.trim() || actor.length > 100) throw new CatalogError('Usuário inválido.');
  if (preview) return withConnection(async client => opsSummary(await planOpsImport(client, buffer, fileName)));
  if (!/^[0-9a-f]{64}$/.test(String(expectedPlan ?? ''))) throw new CatalogError('Analise a planilha antes de confirmar.');
  return transaction(async client => {
    await client.query("SELECT pg_advisory_xact_lock(hashtext('helice-orders-v1'))");
    const plan = await planOpsImport(client, buffer, fileName);
    const summary = opsSummary(plan);
    if (summary.previousImport?.sameFile) return { ...summary, idempotent: true };
    if (plan.previous) throw new CatalogError(`As OPs de fundição já foram carregadas de ${plan.previous.file_name}. Novas OPs são abertas no sistema.`, 'BRUTO_OPS_IMPORT_DONE', 409);
    if (plan.planToken !== expectedPlan) throw new CatalogError('A planilha mudou desde a conferência. Analise novamente.', 'BRUTO_OPS_IMPORT_STALE', 409);
    const numbers = (await client.query(`SELECT value::jsonb->>'number' AS number FROM public.app_state WHERE key LIKE '${BRUTO_LOT_PREFIX}%'`)).rows
      .map(row => Number(/^LB-(\d+)$/.exec(row.number ?? '')?.[1] ?? 0));
    let next = Math.max(0, ...numbers);
    const at = new Date().toISOString();
    const audit = (key, action, payload) => client.query('INSERT INTO public.audit_log(state_key,action,version,payload,actor,created_at) VALUES($1,$2,1,$3,$4,clock_timestamp())', [key, action, JSON.stringify(payload), actor]);
    for (const op of plan.open) {
      next++;
      const key = BRUTO_LOT_PREFIX + 'op:' + createHash('sha256').update(`${plan.fileHash}:${op.row}`).digest('hex').slice(0, 32);
      const lot = { id: randomUUID(), number: 'LB-' + String(next).padStart(4, '0'), code: op.code, description: op.code, stage: 1, quantity: op.quantity,
        status: 'open', created_by: actor, created_at: at, version: 1,
        origin: { type: 'planilha_op', op_number: op.number, file_name: plan.fileName, file_hash: plan.fileHash, sheet: plan.sheetName, row: op.row, entry_date: op.entry_date } };
      await client.query('INSERT INTO public.app_state(key,value,version,updated_at) VALUES($1,$2,1,clock_timestamp())', [key, JSON.stringify(lot)]);
      await audit(key, 'IMPORT_BRUTO_LOT', lot);
    }
    const record = { file_name: plan.fileName, file_hash: plan.fileHash, sheet: plan.sheetName, imported_by: actor, imported_at: at, codes: plan.codes, totals: summary.totals };
    await client.query('INSERT INTO public.app_state(key,value,version,updated_at) VALUES($1,$2,1,clock_timestamp())', [BRUTO_OPS_IMPORT_KEY, JSON.stringify(record)]);
    await audit(BRUTO_OPS_IMPORT_KEY, 'IMPORT_BRUTO_OPS', record);
    return { ...summary, idempotent: false, importedAt: at };
  });
}

// Prioridade única do bruto (auditoria de 27/12/2026, item 15): produção própria segue a regra das OPs e do Quadro (compareBrutos).
export function rankBrutoRows(rows) {
  return [...rows].sort((a, b) => {
    // Brutos de fornecedor (NR) não geram OP de fundição: ficam depois da produção própria.
    if (a.supplier !== b.supplier) return a.supplier ? 1 : -1;
    if (!a.supplier) return compareBrutos(a, b);
    const needA = (a.need ?? 0) > 0, needB = (b.need ?? 0) > 0;
    if (needA !== needB) return needA ? -1 : 1;
    if ((a.coverage === null) !== (b.coverage === null)) return a.coverage === null ? 1 : -1;
    return (a.coverage ?? 0) - (b.coverage ?? 0) || (b.monthly ?? 0) - (a.monthly ?? 0) || a.sku.localeCompare(b.sku, 'pt-BR');
  }).map((row, index) => ({ ...row, priority: index + 1 }));
}

// Linhas = todos os códigos de bruto da planilha (aba Cobertura, coluna Código Bruto: 40 na PCP_18.12.26)
// mais os 23 modelos de produção própria. Colunas como a aba BRUTO:
// Estoque = saldo físico + coquilhas em polimento (coluna D); Em fundição = OPs de bruto/lotes na etapa 1 (coluna G).
// Prazo do NR até virar hélice em estoque: 1 mês no fornecedor + 1 mês de produção interna (responsável, 22/12/2026).
export const SUPPLIER_LEAD_MONTHS = 2;
export function buildBrutoRows(context) {
  const models = new Set(BRUTO_MODEL_CODES);
  const listed = new Set([...BRUTO_MODEL_CODES, ...(context.codes ?? []).map(normalizeIdentifier)]);
  const { groups } = groupBrutos({ ...context, codes: [...listed] });
  // Bruto inativo marcado como oculto não aparece (sem cadastro ativo com o mesmo código).
  const hidden = context.hiddenCodes ?? new Set();
  return rankBrutoRows([...groups.values()].filter(group => listed.has(normalizeIdentifier(group.code)) && (group.product || !hidden.has(normalizeIdentifier(group.code)))).map(group => {
    const own = models.has(normalizeIdentifier(group.code));
    const months = context.targetMonths ?? 2;
    // Regras do responsável (21/12/2026):
    // - Próprio: Produzir = média × meses + Colocar OP das hélices que usam o bruto − estoque − em fundição, em centenas.
    // - NR: comprar só para hélices com cobertura < SUPPLIER_LEAD_MONTHS na Análise de Hélices; quantidade = média dessas hélices × meses
    //   − estoque − em pedido, arredondada para a peça inteira.
    const onOrder = own ? 0 : Number(context.onOrder?.get(group.key) ?? 0);
    const heliceOp = group.users.reduce((sum, item) => sum + Math.max(0, Number(item.suggested_op ?? 0) || 0), 0);
    const triggers = own ? [] : group.users.filter(item => item.coverage_months !== null && item.coverage_months !== undefined && Number(item.coverage_months) < SUPPLIER_LEAD_MONTHS);
    const triggerAverage = sumAverages(triggers);
    const produce = !own || group.monthly === null ? null
      : Math.ceil(Math.max(0, group.monthly * months + heliceOp - group.stock) / 100) * 100;
    const purchase = own ? null : !triggers.length ? 0
      : Math.ceil(Math.max(0, (triggerAverage ?? 0) * months - group.physical - onOrder));
    const virtualBase = own ? group.stock : group.physical + onOrder;
    const virtualCoverage = group.monthly ? Math.trunc(virtualBase / group.monthly * 10) / 10 : null;
    const { value, ...priority } = brutoPriority(group, months);
    const sources = new Set(group.users.filter(item => item.monthly_average !== null && item.monthly_average !== undefined).map(item => item.average_source ?? 'tiny'));
    return {
      key: group.key, product_id: group.product?.id ?? null, sku: group.code, description: group.product?.description ?? null,
      registered: Boolean(group.product), own_production: own, supplier: !own,
      issue: group.product ? brutoStockIssue(group.product) : 'Bruto sem cadastro como Hélice bruta.',
      physical: group.physical, polishing: group.polishing, stock: group.physical + group.polishing, casting: group.casting,
      in_production: group.inProduction, monthly: group.monthly, monthly_average: group.monthly, stage_priority: value, ...priority, missing_after_casting: Math.max(0, priority.missing - group.casting), coverage: group.coverage, virtual_coverage: virtualCoverage, need: own ? produce : purchase, on_order: onOrder, helice_op: own ? heliceOp : null,
      purchase_triggers: triggers.map(item => ({ sku: item.primary_sku, coverage: Math.round(Number(item.coverage_months) * 10) / 10, monthly: item.monthly_average })),
      average_source: sources.size > 1 ? 'misto' : [...sources][0] ?? null,
      used_by: group.users.map(item => item.primary_sku)
    };
  }));
}

// Aba Cobertura da planilha PCP: hélice → código bruto e média mensal. Dado de referência, atualizável a qualquer momento.
export const BRUTO_PLANILHA_KEY = 'hrn_bruto_planilha_v1';
export function parseCoverageSheet(buffer) {
  let workbook;
  try { workbook = XLSX.read(buffer, { type: 'buffer', cellFormula: false, cellHTML: false, bookVBA: false }); }
  catch { throw new CatalogError('Não foi possível ler a planilha. Envie o arquivo .xlsx ou .xlsm original.'); }
  const sheetName = workbook.SheetNames.find(name => plain(name) === 'cobertura');
  if (!sheetName) throw new CatalogError('A planilha precisa da aba "Cobertura".');
  const rows = XLSX.utils.sheet_to_json(workbook.Sheets[sheetName], { header: 1, defval: null, raw: true });
  const head = headerAt(rows, ['codigo (sku)', 'codigo bruto', 'media mensal']);
  if (!head) throw new CatalogError('Cabeçalho da aba Cobertura não encontrado (Código (SKU), Código Bruto, Média mensal).');
  const col = label => head.cells.indexOf(label);
  const helices = [], seen = new Set();
  for (const row of rows.slice(head.index + 1)) {
    const sku = String(row?.[col('codigo (sku)')] ?? '').trim(), code = normalizeIdentifier(row?.[col('codigo bruto')]);
    if (!sku || !code || code.startsWith('#') || seen.has(normalizeIdentifier(sku))) continue;
    seen.add(normalizeIdentifier(sku));
    // Célula vazia é "sem valor", nunca zero (cobertura vazia não pode disparar compra).
    const number = label => { const at = col(label); const raw = at < 0 ? null : row[at]; if (raw === null || raw === undefined || String(raw).trim() === '') return null; const value = Number(raw); return Number.isFinite(value) ? Math.round(value * 1000) / 1000 : null; };
    helices.push({ sku, description: String(row[col('produto')] ?? '').trim() || null, bruto_code: code, monthly: number('media mensal'),
      coverage: number('cobertura est. virtual'), colocar_op: number('colocar op'), prio2: number('prio2'), stock_one: number('estoque 1') });
  }
  if (!helices.length) throw new CatalogError('Nenhuma hélice com Código Bruto encontrada na aba Cobertura.');
  return { sheetName, helices, codes: [...new Set(helices.map(item => item.bruto_code))] };
}

// Média por hélice: a do Tiny no ERP; sem ela, a da planilha. Hélice da planilha ainda sem cadastro entra só pela planilha.
export function mergePlanilhaAverages(items, planilha) {
  if (!planilha) return { items: items.map(item => ({ ...item, average_source: item.average_source ?? 'tiny' })), links: {} };
  const bySku = new Map(planilha.helices.map(entry => [normalizeIdentifier(entry.sku), entry]));
  const merged = items.map(item => {
    const entry = bySku.get(normalizeIdentifier(item.primary_sku));
    const known = item.monthly_average !== null && item.monthly_average !== undefined;
    // Sem média do Tiny, a hélice usa média, cobertura virtual e Colocar OP da aba Cobertura.
    return known || !entry || entry.monthly === null ? { ...item, average_source: item.average_source ?? 'tiny' }
      : { ...item, monthly_average: entry.monthly, coverage_months: entry.coverage ?? null, suggested_op: entry.colocar_op ?? null,
        prio2: entry.prio2 ?? null, stock_one_quantity: entry.stock_one ?? null, average_source: 'planilha' };
  });
  const present = new Set(items.map(item => normalizeIdentifier(item.primary_sku)));
  for (const entry of planilha.helices) {
    if (present.has(normalizeIdentifier(entry.sku))) continue;
    merged.push({ id: 'planilha:' + normalizeIdentifier(entry.sku), primary_sku: entry.sku, description: entry.description, monthly_average: entry.monthly,
      coverage_months: entry.coverage ?? null, suggested_op: entry.colocar_op ?? null, prio2: entry.prio2 ?? null, stock_one_quantity: entry.stock_one ?? null,
      raw_products: [], average_source: 'planilha' });
  }
  return { items: merged };
}

export async function readPlanilha(client) {
  const row = (await client.query('SELECT value,version FROM public.app_state WHERE key=$1', [BRUTO_PLANILHA_KEY])).rows[0];
  return row ? { ...JSON.parse(row.value), version: Number(row.version) } : null;
}
export async function loadBrutoPlanilha(buffer, { actor, fileName, preview = true } = {}) {
  if (!Buffer.isBuffer(buffer) || !buffer.length) throw new CatalogError('Arquivo vazio.');
  if (typeof actor !== 'string' || !actor.trim() || actor.length > 100) throw new CatalogError('Usuário inválido.');
  const parsed = parseCoverageSheet(buffer);
  const summary = { fileName: String(fileName || 'planilha').slice(0, 200), sheetName: parsed.sheetName, helices: parsed.helices.length,
    codes: parsed.codes.length, monthlyTotal: Math.round(parsed.helices.reduce((sum, item) => sum + (item.monthly ?? 0), 0) * 10) / 10 };
  if (preview) return summary;
  return transaction(async client => {
    const value = JSON.stringify({ file_name: summary.fileName, file_hash: createHash('sha256').update(buffer).digest('hex'), sheet: parsed.sheetName,
      imported_by: actor, imported_at: new Date().toISOString(), helices: parsed.helices, codes: parsed.codes });
    const saved = await client.query('INSERT INTO public.app_state(key,value,version,updated_at) VALUES($1,$2,1,clock_timestamp()) ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value,version=app_state.version+1,updated_at=clock_timestamp() RETURNING version', [BRUTO_PLANILHA_KEY, value]);
    await client.query('INSERT INTO public.audit_log(state_key,action,version,payload,actor,created_at) VALUES($1,$2,$3,$4,$5,clock_timestamp())',
      [BRUTO_PLANILHA_KEY, 'BRUTO_PLANILHA', saved.rows[0].version, value, actor]);
    return { ...summary, version: saved.rows[0].version };
  });
}

// Peças ainda não recebidas das ordens de compra abertas, por bruto.
export const PURCHASE_ORDER_PREFIX = 'hrn_purchase_order_v1:';
async function readOnOrder(client) {
  const rows = (await client.query(`SELECT value FROM public.app_state WHERE key LIKE '${PURCHASE_ORDER_PREFIX}%'`)).rows.map(row => JSON.parse(row.value));
  const totals = new Map();
  for (const order of rows) if (order.kind !== 'latao' && ['open', 'partial'].includes(order.status)) for (const line of order.lines ?? []) {
    const key = 'p:' + line.product_id;
    totals.set(key, (totals.get(key) ?? 0) + Math.max(0, line.quantity - (line.received_quantity ?? 0)));
  }
  return totals;
}

// Resumo das OPs de bruto por prioridade (regra em brutoPriority, a mesma do Quadro de prioridades).
// O número é o da Análise de Brutos: o mesmo bruto tem a mesma prioridade nas duas telas.
export function buildBrutoPriorities({ hiddenCodes = new Set(), ...context }) {
  const ranks = new Map(buildBrutoRows({ hiddenCodes, ...context }).map(row => [row.key, row.priority]));
  const models = new Set(BRUTO_MODEL_CODES), months = context.targetMonths ?? 2;
  const { groups, entries } = groupBrutos({ ...context, codes: [...BRUTO_MODEL_CODES, ...(context.codes ?? [])] });
  const rows = [...groups.values()].map(group => {
    const own = entries.filter(entry => entry.key === group.key), { value, ...priority } = brutoPriority(group, months);
    return { key: group.key, product_id: group.product?.id ?? null, sku: group.code, description: group.product?.description ?? null,
      in_production: group.inProduction, casting: group.casting, polishing: group.polishing, physical: group.physical, stock: group.brute_stock,
      lots_without_order: own.filter(entry => entry.card.kind === 'bruto_lot').reduce((sum, entry) => sum + entry.card.pieces, 0),
      monthly: group.monthly, monthly_average: group.monthly, stage_priority: value, ...priority, missing_after_casting: Math.max(0, priority.missing - group.casting), used_by: group.users.map(item => item.primary_sku),
      helices: group.users.filter(item => Number(item.suggested_op ?? 0) > 0).map(item => ({ sku: item.primary_sku, quantity: Number(item.suggested_op) })) };
  }).map(row => ({ ...row, priority: ranks.get(row.key) ?? null })).sort((a, b) => (a.priority ?? Infinity) - (b.priority ?? Infinity) || compareBrutos(a, b));
  return {
    rows: rows.filter(row => row.in_production > 0),
    without_order: rows.filter(row => row.in_production === 0 && row.level === 'alta' && models.has(normalizeIdentifier(row.sku)) && (row.product_id || !hiddenCodes.has(normalizeIdentifier(row.sku))))
  };
}
export async function getBrutoPriorities() {
  const { context } = await readBrutoContext();
  return { ...buildBrutoPriorities(context), targetMonths: context.targetMonths };
}

export async function getBrutoAnalysis() {
  const { context, settings, brutoLots, initial, planilha, linkConflicts, opsImport, liga } = await readBrutoContext();
  const rows = buildBrutoRows(context);
  return {
    ...settings, rows, liga: buildLigaPlan({ rows, liga }), pendingBrutoLots: brutoLots.length, missingModels: rows.filter(row => !row.registered).length,
    initialImport: Boolean(initial), linkConflicts,
    planilha: planilha ? { fileName: planilha.file_name, importedAt: planilha.imported_at, importedBy: planilha.imported_by, helices: planilha.helices.length, codes: planilha.codes.length } : null,
    opsImport: opsImport ? { fileName: opsImport.file_name, importedAt: opsImport.imported_at, importedBy: opsImport.imported_by, totals: opsImport.totals } : null
  };
}

// Hélices (com as médias da planilha onde faltar Tiny) e vínculos hélice → bruto usados em toda conta de demanda de bruto.
export async function readBrutoDemand(client, analysisItems, initial) {
  const planilha = await readPlanilha(client), first = Object.entries(initial?.brute_links ?? {}).flatMap(([code, skus]) => skus.map(sku => ({ sku, bruto_code: code })));
  const names = await readSkuNames(client, [...(planilha?.helices ?? []), ...first].flatMap(entry => [entry.sku, entry.bruto_code]));
  const follow = entries => followHelices(names, entries).map(entry => ({ ...entry, bruto_code: normalizeIdentifier(names.current(entry.bruto_code)) }));
  const sheet = planilha && { ...planilha, helices: follow(planilha.helices), codes: planilha.codes.map(code => normalizeIdentifier(names.current(code))) };
  const { items } = mergePlanilhaAverages(analysisItems, sheet), initialLinks = {};
  for (const entry of follow(first)) (initialLinks[entry.bruto_code] ??= []).push(entry.sku);
  const activeBrutos = new Set((await client.query("SELECT id FROM public.master_items WHERE item_type='Hélice bruta' AND status='active'")).rows.map(row => row.id));
  const { links: bruteLinks, conflicts } = linkBrutos({ items, sheet: sheet?.helices, initial: initialLinks, activeBrutos });
  return { items, bruteLinks, linkConflicts: conflicts, planilha: sheet, initialCodes: Object.keys(initial?.brute_links ?? {}).map(code => normalizeIdentifier(names.current(code))) };
}
async function readBrutoContext() {
  const analysis = await getHeliceAnalysis();
  return withConnection(async client => {
    const settings = await readBrutoSettings(client);
    const orders = (await readHeliceOrders(client)).filter(order => order.kind === 'bruto' && ['open', 'waiting'].includes(order.status))
      .map(order => ({ order, stage: boardStageOf(order), pieces: order.remaining_quantity })).filter(entry => entry.stage !== null);
    const brutoLots = await readOpenBrutoLots(client);
    const brutoProducts = await readBrutoProducts(client);
    const initial = await readImport(client), opsImport = await readOpsImport(client);
    const { items, bruteLinks, linkConflicts, planilha, initialCodes } = await readBrutoDemand(client, analysis.items, initial);
    const codes = [...(planilha?.codes ?? []), ...initialCodes, ...(opsImport?.codes ?? [])];
    const onOrder = await readOnOrder(client);
    const hiddenCodes = new Set((await client.query("SELECT primary_sku_normalized FROM public.master_items WHERE status='inactive' AND item_type='Hélice bruta' AND source_metadata->>'hiddenWhenInactive'='true'")).rows.map(row => row.primary_sku_normalized));
    return { settings, brutoLots, initial, planilha, linkConflicts, opsImport, liga: await readLiga(client),
      context: { items, orders, brutoLots, brutoProducts, bruteLinks, codes, onOrder, hiddenCodes, targetMonths: settings.parameters.targetMonths } };
  });
}

// Cadastra, numa única transação, os modelos de bruto que ainda não existem como Hélice bruta.
// Produto novo: família brutos, unidade UN, estoque físico 0 controlado pelo ERP (como Cadastros → Produtos).
// Modelos próprios + códigos de fornecedor (NR) da aba Cobertura, para receber compras no estoque.
async function planBrutoRegistration(client) {
  const planilha = await readPlanilha(client), initial = await readImport(client);
  const codes = [...new Set([...BRUTO_MODEL_CODES, ...(planilha?.codes ?? []), ...Object.keys(initial?.brute_links ?? {})].map(normalizeIdentifier))];
  const found = (await client.query(`SELECT id,primary_sku,primary_sku_normalized,item_type,status FROM public.master_items
    WHERE primary_sku_normalized=ANY($1::text[])`, [codes])).rows;
  const byCode = new Map(found.map(row => [row.primary_sku_normalized, row]));
  const create = [], existing = [], conflicts = [];
  for (const code of codes) {
    const row = byCode.get(code);
    if (!row) create.push(code);
    else if (row.item_type === 'Hélice bruta' && row.status === 'active') existing.push(code);
    else conflicts.push({ code, reason: row.status !== 'active' ? 'Produto inativo com este SKU: reative em Cadastros → Produtos.' : `SKU já usado por um produto do tipo ${row.item_type}.` });
  }
  return { create, existing, conflicts };
}
export async function registerBrutoModels({ preview = true } = {}, actor) {
  if (typeof actor !== 'string' || !actor.trim() || actor.length > 100) throw new CatalogError('Usuário inválido.');
  if (preview) return withConnection(planBrutoRegistration);
  return transaction(async client => {
    await client.query('LOCK TABLE public.master_items IN SHARE ROW EXCLUSIVE MODE');
    const plan = await planBrutoRegistration(client);
    const created = [];
    for (const code of plan.create) {
      const product = (await client.query(`INSERT INTO public.master_items (primary_sku,family,description,unit,status,item_type,basic_characteristics,tiny_import_enabled,created_by,updated_by)
        VALUES ($1,'brutos',$2,'UN','active','Hélice bruta','{}'::jsonb,false,$3,$3) RETURNING id,primary_sku`, [code, 'Hélice bruta ' + code, actor])).rows[0];
      await client.query("INSERT INTO public.product_stock_balances(product_id,stock_authority,updated_by) VALUES($1,'erp',$2)", [product.id, actor]);
      created.push(product);
    }
    if (created.length) await client.query('INSERT INTO public.audit_log(state_key,action,version,payload,actor,created_at) VALUES($1,$2,1,$3,$4,clock_timestamp())',
      ['hrn_bruto_models_v1', 'REGISTER_BRUTOS', JSON.stringify({ created }), actor]);
    return { ...plan, created };
  });
}
