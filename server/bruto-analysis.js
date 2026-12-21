import { createHash, randomUUID } from 'node:crypto';
import XLSX from 'xlsx';
import { transaction, withConnection } from './database.js';
import { CatalogError } from './product-catalog.js';
import { getHeliceAnalysis } from './helice-analysis.js';
import { readHeliceOrders } from './helice-order-store.js';
import { readBrutoSettings } from './bruto-settings.js';
import { BRUTO_MODEL_CODES } from './production-stages.js';
import {
  BRUTO_LOT_PREFIX, boardStageOf, brutoStockIssue, groupBrutos, normalizeIdentifier,
  readBrutoProducts, readImport, readOpenBrutoLots
} from './production-board.js';

// Análise de Produção → Brutos: reproduz a tabela da aba BRUTO (estoque, produzindo, média, cobertura, produzir)
// com os dados do ERP. A necessidade não cria OP sozinha: o usuário abre a OP de bruto a partir da sugestão.
export const BRUTO_OPS_IMPORT_KEY = 'hrn_bruto_ops_import_v1';
const plain = value => String(value ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/\s+/g, ' ').trim().toLowerCase();
const isSupplierCode = code => /^NR\b/i.test(String(code ?? '').trim());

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

async function readOpsImport(client) {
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

export function rankBrutoRows(rows) {
  return [...rows].sort((a, b) => {
    // Brutos de fornecedor (NR) não geram OP de fundição: ficam depois da produção própria.
    if (a.supplier !== b.supplier) return a.supplier ? 1 : -1;
    const needA = (a.need ?? 0) > 0, needB = (b.need ?? 0) > 0;
    if (needA !== needB) return needA ? -1 : 1;
    if ((a.coverage === null) !== (b.coverage === null)) return a.coverage === null ? 1 : -1;
    return (a.coverage ?? 0) - (b.coverage ?? 0) || (b.monthly ?? 0) - (a.monthly ?? 0) || a.sku.localeCompare(b.sku, 'pt-BR');
  }).map((row, index) => ({ ...row, priority: index + 1 }));
}

// Linhas = os 23 modelos de bruto (BRUTO_MODEL_CODES), com ou sem cadastro.
export function buildBrutoRows(context) {
  const models = new Set(BRUTO_MODEL_CODES);
  const { groups } = groupBrutos({ ...context, codes: [...BRUTO_MODEL_CODES, ...(context.codes ?? [])] });
  return rankBrutoRows([...groups.values()].filter(group => models.has(normalizeIdentifier(group.code))).map(group => ({
    key: group.key, product_id: group.product?.id ?? null, sku: group.code, description: group.product?.description ?? null,
    registered: Boolean(group.product), issue: group.product ? brutoStockIssue(group.product) : 'Bruto sem cadastro como Hélice bruta.',
    supplier: isSupplierCode(group.code), physical: group.physical, casting: group.casting, polishing: group.polishing,
    in_production: group.inProduction, monthly: group.monthly, coverage: group.coverage, need: group.need,
    used_by: group.users.map(item => item.primary_sku)
  })));
}

export async function getBrutoAnalysis() {
  const analysis = await getHeliceAnalysis();
  return withConnection(async client => {
    const settings = await readBrutoSettings(client);
    const orders = (await readHeliceOrders(client)).filter(order => order.kind === 'bruto' && ['open', 'waiting'].includes(order.status))
      .map(order => ({ order, stage: boardStageOf(order), pieces: order.remaining_quantity })).filter(entry => entry.stage !== null);
    const brutoLots = await readOpenBrutoLots(client);
    const brutoProducts = await readBrutoProducts(client);
    const initial = await readImport(client), opsImport = await readOpsImport(client);
    const rows = buildBrutoRows({ items: analysis.items, orders, brutoLots, brutoProducts, bruteLinks: initial?.brute_links ?? {},
      codes: opsImport?.codes ?? [], targetMonths: settings.parameters.targetMonths });
    return {
      ...settings, rows, pendingBrutoLots: brutoLots.length, missingModels: rows.filter(row => !row.registered).length,
      opsImport: opsImport ? { fileName: opsImport.file_name, importedAt: opsImport.imported_at, importedBy: opsImport.imported_by, totals: opsImport.totals } : null
    };
  });
}

// Cadastra, numa única transação, os modelos de bruto que ainda não existem como Hélice bruta.
// Produto novo: família brutos, unidade UN, estoque físico 0 controlado pelo ERP (como Cadastros → Produtos).
async function planBrutoRegistration(client) {
  const found = (await client.query(`SELECT id,primary_sku,primary_sku_normalized,item_type,status FROM public.master_items
    WHERE primary_sku_normalized=ANY($1::text[])`, [BRUTO_MODEL_CODES])).rows;
  const byCode = new Map(found.map(row => [row.primary_sku_normalized, row]));
  const create = [], existing = [], conflicts = [];
  for (const code of BRUTO_MODEL_CODES) {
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
