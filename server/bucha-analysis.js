import { createHash, randomUUID } from 'node:crypto';
import XLSX from 'xlsx';
import { transaction, withConnection } from './database.js';
import { CatalogError } from './product-catalog.js';
import { getHeliceAnalysis } from './helice-analysis.js';
import { HELICE_ORDER_PREFIX, openedOrders, readHeliceOrders } from './helice-order-store.js';
import { refuseIfOpenedAfter } from './open-guard.js';
import { BUCHA_STAGES, buchaRouting, buchaStageOf, withRework } from './production-stages.js';
import { mergePlanilhaAverages, readPlanilha } from './bruto-analysis.js';
import { normalizeIdentifier } from './production-board.js';
import { readLataoStock, roundMeters } from './latao-stock.js';
import { parseHeliceMaterials } from './helice-materials.js';
import { BUCHA_DEBIT_KEY, readBuchaDebit } from './bucha-stock.js';
import { followHelices, readSkuNames } from './sku-links.js';

// Gestão de buchas (decisões do responsável em 21/12/2026), espelhando a aba "Estoque Buchas" da planilha PCP:
// - OP de bucha: Usinagem → Vulcanização → Em retrabalho → Finalizada (estoque físico = só Finalizada).
// - Sugestão de OP igual à planilha: consumo × meses − (estoque + em produção), arredondado para cima em dezenas.
// - Latão: necessidade das OPs em Usinagem por diâmetro, estoque informado em metros, barras a comprar.
export const BUCHA_PLANILHA_KEY = 'hrn_bucha_planilha_v1';
export const BUCHA_SETTINGS_KEY = 'hrn_bucha_settings_v1';
export const BUCHA_IMPORT_KEY = 'hrn_bucha_import_v1';
const COUNTER_KEY = 'hrn_bucha_order_counter_v1';
const DEFAULTS = Object.freeze({ targetMonths: 2, barMeters: 3, allowanceMm: 4 });
const plain = value => String(value ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/\s+/g, ' ').trim().toLowerCase();
const num = value => { if (value === null || value === undefined || String(value).trim() === '') return null; const n = Number(value); return Number.isFinite(n) ? n : null; };
const validActor = actor => { if (typeof actor !== 'string' || !actor.trim() || actor.length > 100) throw new CatalogError('Usuário inválido.'); };
const audit = (client, key, action, version, payload, actor) => client.query(
  'INSERT INTO public.audit_log(state_key,action,version,payload,actor,created_at) VALUES($1,$2,$3,$4,$5,clock_timestamp())', [key, action, version, JSON.stringify(payload), actor]);
const excelDate = value => {
  if (typeof value !== 'number') return value ? String(value).slice(0, 40) : null;
  const date = XLSX.SSF.parse_date_code(value);
  return date ? `${date.y}-${String(date.m).padStart(2, '0')}-${String(date.d).padStart(2, '0')}` : null;
};

// ---------- Leitura da aba "Estoque Buchas" ----------
export function parseBuchaSheet(buffer) {
  let workbook;
  try { workbook = XLSX.read(buffer, { type: 'buffer', cellFormula: false, cellHTML: false, bookVBA: false }); }
  catch { throw new CatalogError('Não foi possível ler a planilha. Envie o arquivo .xlsx ou .xlsm original.'); }
  const sheetName = workbook.SheetNames.find(name => plain(name) === 'estoque buchas');
  if (!sheetName) throw new CatalogError('A planilha precisa da aba "Estoque Buchas".');
  const rows = XLSX.utils.sheet_to_json(workbook.Sheets[sheetName], { header: 1, defval: null, raw: true, blankrows: true });
  const headIndex = rows.findIndex(row => { const cells = (row ?? []).map(plain); return ['cod', 'descricao', 'retrabalho', 'para vulcanizar', 'finalizada'].every(label => cells.includes(label)); });
  if (headIndex < 0) throw new CatalogError('Tabela de estoque de buchas não encontrada (Cód, Descrição, Retrabalho, Para Vulcanizar, Finalizada).');
  const head = rows[headIndex].map(plain);
  const at = (label, from = 0) => head.indexOf(label, from);
  const params = {};
  for (const row of rows.slice(0, headIndex)) (row ?? []).forEach((cell, index) => {
    const label = plain(cell);
    if (label.startsWith('cobertura (meses)')) params.targetMonths = num(row[index + 1]);
    if (label.startsWith('comp. barra')) params.barMeters = num(row[index + 1]);
    if (label.startsWith('sobremetal')) params.allowanceMm = num(row[index + 1]);
  });

  const buchas = [];
  for (const row of rows.slice(headIndex + 1)) {
    const code = normalizeIdentifier(row?.[at('cod')]);
    if (!code || plain(code) === 'total') break;
    buchas.push({ code, description: String(row[at('descricao')] ?? '').trim(), retrabalho: num(row[at('retrabalho')]) ?? 0,
      para_vulcanizar: num(row[at('para vulcanizar')]) ?? 0, finalizada: num(row[at('finalizada')]) ?? 0 });
  }
  if (!buchas.length) throw new CatalogError('Nenhuma bucha encontrada na aba Estoque Buchas.');
  const byDescription = new Map(buchas.map(item => [plain(item.description), item.code]));

  const helices = [], hcol = at('codigo helice');
  if (hcol >= 0) {
    const bcol = at('bucha', hcol), qcol = at('buchas por helice', hcol);
    for (const row of rows.slice(headIndex + 1)) {
      const sku = String(row?.[hcol] ?? '').trim();
      if (!sku) continue;
      const code = byDescription.get(plain(row[bcol]));
      if (!code) continue; // "N/A": hélice sem bucha
      helices.push({ sku, bucha_code: code, per_helice: num(row[qcol]) ?? 1 });
    }
  }
  const pieces = [], lcol = at('cod bucha');
  if (lcol >= 0) {
    const dcol = at('diametro latao', lcol), ccol = at('comp. bucha (mm)', lcol);
    for (const row of rows.slice(headIndex + 1)) {
      const code = normalizeIdentifier(row?.[lcol]);
      if (!code || plain(code) === 'total') { if (plain(code) === 'total') break; continue; }
      const diameter = String(row[dcol] ?? '').trim(), length = num(row[ccol]);
      if (diameter && length) pieces.push({ bucha_code: code, diameter, length_mm: length });
    }
  }
  const latao = [], rcol = at('diametro', lcol >= 0 ? lcol + 3 : 0);
  if (rcol >= 0) {
    const scol = at('sku tiny', rcol), ecol = at('estoque (m)', rcol);
    for (const row of rows.slice(headIndex + 1)) {
      const diameter = String(row?.[rcol] ?? '').trim();
      if (!diameter) continue;
      if (plain(diameter) === 'total') break;
      latao.push({ diameter, sku: row[scol] ? String(row[scol]).trim() : null, stock_m: num(row[ecol]) });
    }
  }
  const opsHead = rows.findIndex(row => { const cells = (row ?? []).map(plain); return ['op', 'codigo (sku)', 'entregue', 'qtde'].every(label => cells.includes(label)); });
  const openOps = [];
  let deliveredOps = 0;
  if (opsHead >= 0) {
    const cells = rows[opsHead].map(plain), c = label => cells.indexOf(label);
    for (let index = opsHead + 1; index < rows.length; index++) {
      const row = rows[index] ?? [], number = String(row[c('op')] ?? '').trim(), code = normalizeIdentifier(row[c('codigo (sku)')]);
      if (!number || !code) continue;
      const delivered = row[c('entregue')];
      if (delivered !== null && delivered !== undefined && String(delivered).trim() !== '') { deliveredOps++; continue; }
      const quantity = num(row[c('qtde')]);
      if (!Number.isSafeInteger(quantity) || quantity <= 0) continue;
      openOps.push({ row: index + 1, number, code, quantity, priority: num(row[c('prio')]), ordered_at: excelDate(row[c('data pedido')]) });
    }
  }
  return { sheetName, params, buchas, helices, pieces, latao, openOps, deliveredOps };
}

async function readJson(client, key) {
  const row = (await client.query('SELECT value,version,updated_at FROM public.app_state WHERE key=$1', [key])).rows[0];
  return row ? { ...JSON.parse(row.value), version: Number(row.version), updated_at: row.updated_at } : null;
}

// Dados de referência (atualizáveis): buchas, hélice → bucha, peças de latão, SKU do latão por diâmetro.
export async function loadBuchaPlanilha(buffer, { actor, fileName, preview = true } = {}) {
  validActor(actor);
  if (!Buffer.isBuffer(buffer) || !buffer.length) throw new CatalogError('Arquivo vazio.');
  const parsed = parseBuchaSheet(buffer), materials = parseHeliceMaterials(buffer);
  const summary = { fileName: String(fileName || 'planilha').slice(0, 200), sheetName: parsed.sheetName, buchas: parsed.buchas.length, helices: parsed.helices.length,
    pieces: parsed.pieces.length, latao: parsed.latao.length, openOps: parsed.openOps.length, materials: materials?.length ?? 0 };
  if (preview) return summary;
  return transaction(async client => {
    const kept = materials ?? (await readJson(client, BUCHA_PLANILHA_KEY))?.materials;
    const value = JSON.stringify({ ...(kept ? { materials: kept } : {}), file_name: summary.fileName, file_hash: createHash('sha256').update(buffer).digest('hex'), imported_by: actor, imported_at: new Date().toISOString(),
      params: parsed.params, buchas: parsed.buchas.map(({ code, description }) => ({ code, description })), helices: parsed.helices, pieces: parsed.pieces, latao: parsed.latao });
    const saved = await client.query('INSERT INTO public.app_state(key,value,version,updated_at) VALUES($1,$2,1,clock_timestamp()) ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value,version=app_state.version+1,updated_at=clock_timestamp() RETURNING version', [BUCHA_PLANILHA_KEY, value]);
    await audit(client, BUCHA_PLANILHA_KEY, 'BUCHA_PLANILHA', saved.rows[0].version, JSON.parse(value), actor);
    return { ...summary, version: saved.rows[0].version };
  });
}

// ---------- Parâmetros: meses, barra, sobremetal e estoque de latão (m) por diâmetro ----------
export function validateBuchaSettings(input) {
  const months = input?.targetMonths, bar = input?.barMeters ?? DEFAULTS.barMeters, allowance = input?.allowanceMm ?? DEFAULTS.allowanceMm;
  if (typeof months !== 'number' || !Number.isFinite(months) || months <= 0 || months > 120) throw new CatalogError('Informe os meses de cobertura: maior que zero e até 120.');
  if (typeof bar !== 'number' || !(bar > 0) || bar > 20) throw new CatalogError('Comprimento da barra inválido.');
  if (typeof allowance !== 'number' || allowance < 0 || allowance > 100) throw new CatalogError('Sobremetal inválido.');
  const latao = {};
  for (const [diameter, meters] of Object.entries(input?.latao ?? {})) {
    if (String(diameter).length > 20) throw new CatalogError('Diâmetro inválido.');
    if (meters === null) continue;
    if (typeof meters !== 'number' || !Number.isFinite(meters) || meters < 0 || meters > 1e6) throw new CatalogError(`Estoque de latão inválido para ${diameter}.`);
    latao[diameter] = Math.round(meters * 1000) / 1000;
  }
  return { targetMonths: Math.round(months * 100) / 100, barMeters: bar, allowanceMm: allowance, latao };
}
async function readSettings(client) {
  const row = await readJson(client, BUCHA_SETTINGS_KEY);
  if (!row) return { parameters: { ...DEFAULTS, latao: {} }, version: 0, updatedAt: null, updatedBy: null };
  return { parameters: validateBuchaSettings(row.parameters), version: row.version, updatedAt: row.updated_at, updatedBy: row.updatedBy ?? null };
}
export async function saveBuchaSettings(input, actor) {
  validActor(actor);
  const parameters = validateBuchaSettings(input?.parameters), expected = input?.version;
  if (!Number.isInteger(expected) || expected < 0) throw new CatalogError('Versão dos parâmetros inválida.');
  return transaction(async client => {
    const value = JSON.stringify({ parameters, updatedBy: actor });
    const changed = expected === 0
      ? await client.query('INSERT INTO public.app_state(key,value,version,updated_at) VALUES($1,$2,1,clock_timestamp()) ON CONFLICT(key) DO NOTHING RETURNING version', [BUCHA_SETTINGS_KEY, value])
      : await client.query('UPDATE public.app_state SET value=$2,version=version+1,updated_at=clock_timestamp() WHERE key=$1 AND version=$3 RETURNING version', [BUCHA_SETTINGS_KEY, value, expected]);
    if (!changed.rowCount) throw new CatalogError('Os parâmetros das buchas foram alterados por outro usuário. Recarregue a tela.', 'BUCHA_SETTINGS_CONFLICT', 409);
    await audit(client, BUCHA_SETTINGS_KEY, 'UPSERT', changed.rows[0].version, JSON.parse(value), actor);
    return readSettings(client);
  });
}

// ---------- Produtos ----------
const tinyControlsPhysical = item => { const fields = item.source_metadata?.tinyImportFields; return Array.isArray(fields) ? fields.includes('physical_quantity') : Boolean(item.tiny_import_enabled); };
export function buchaStockIssue(product) {
  if (!product) return 'Bucha sem cadastro.';
  if (product.status !== 'active') return `${product.primary_sku}: bucha inativa.`;
  if (product.item_type !== 'Bucha') return `${product.primary_sku}: o produto não é do tipo Bucha.`;
  if (product.stock_authority !== 'erp' || tinyControlsPhysical(product)) return `${product.primary_sku}: estoque controlado pelo Tiny. Configure o controle interno.`;
  return null;
}
async function readBuchaProducts(client, codes) {
  return (await client.query(`SELECT i.id,i.primary_sku,i.primary_sku_normalized,i.description,i.unit,i.status,i.item_type,i.source_metadata,i.tiny_import_enabled,
      s.physical_quantity,s.stock_authority,s.version AS stock_version FROM public.master_items i LEFT JOIN public.product_stock_balances s ON s.product_id=i.id
      WHERE i.primary_sku_normalized=ANY($1::text[])`, [codes])).rows;
}
async function modelList(client) {
  const planilha = await readJson(client, BUCHA_PLANILHA_KEY);
  if (planilha?.buchas?.length) return { planilha, buchas: planilha.buchas };
  const rows = (await client.query("SELECT primary_sku_normalized AS code, description FROM public.master_items WHERE item_type='Bucha' AND status='active' ORDER BY primary_sku_normalized")).rows;
  return { planilha, buchas: rows };
}
export async function registerBuchaModels({ preview = true } = {}, actor) {
  validActor(actor);
  const plan = async client => {
    const { buchas } = await modelList(client);
    const found = new Map((await readBuchaProducts(client, buchas.map(item => item.code))).map(row => [row.primary_sku_normalized, row]));
    const create = [], conflicts = [];
    for (const item of buchas) {
      const row = found.get(item.code);
      if (!row) create.push(item);
      else if (row.item_type !== 'Bucha' || row.status !== 'active') conflicts.push({ code: item.code, reason: row.status !== 'active' ? 'Produto inativo com este SKU: reative em Cadastros → Produtos.' : `SKU já usado por um produto do tipo ${row.item_type}.` });
    }
    return { create, conflicts, total: buchas.length };
  };
  if (preview) return withConnection(plan);
  return transaction(async client => {
    await client.query('LOCK TABLE public.master_items IN SHARE ROW EXCLUSIVE MODE');
    const result = await plan(client), created = [];
    for (const item of result.create) {
      const product = (await client.query(`INSERT INTO public.master_items (primary_sku,family,description,unit,status,item_type,basic_characteristics,tiny_import_enabled,created_by,updated_by)
        VALUES ($1,'buchas',$2,'UN','active','Bucha','{}'::jsonb,false,$3,$3) RETURNING id,primary_sku`, [item.code, item.description || 'Bucha ' + item.code, actor])).rows[0];
      await client.query("INSERT INTO public.product_stock_balances(product_id,stock_authority,updated_by) VALUES($1,'erp',$2)", [product.id, actor]);
      created.push(product);
    }
    if (created.length) await audit(client, 'hrn_bucha_models_v1', 'REGISTER_BUCHAS', 1, { created }, actor);
    return { ...result, created };
  });
}

// ---------- Inventário (27/12/2026) ----------
// A contagem substitui o saldo. O primeiro inventário precisa trazer todas as buchas e liga a baixa no Embuchamento (bucha-stock.js);
// os seguintes aceitam só as que foram contadas.
export async function saveBuchaInventory(input, actor) {
  validActor(actor);
  const counts = input?.counts;
  if (!Array.isArray(counts) || !counts.length || counts.length > 500) throw new CatalogError('Informe a contagem de ao menos uma bucha.');
  if (counts.some(line => typeof line?.productId !== 'string' || !Number.isInteger(line.version) || !Number.isSafeInteger(line.quantity) || line.quantity < 0 || line.quantity > 1e9)) throw new CatalogError('Informe contagens inteiras, zero ou mais.');
  const counted = new Map(counts.map(line => [line.productId, line]));
  if (counted.size !== counts.length) throw new CatalogError('A mesma bucha foi informada mais de uma vez.');
  return transaction(async client => {
    // Mesmo bloqueio do apontamento: nenhuma etapa é registrada no meio da contagem.
    await client.query('LOCK TABLE public.master_items IN SHARE ROW EXCLUSIVE MODE');
    const { planilha, buchas } = await modelList(client), debit = await readBuchaDebit(client);
    const products = new Map((await readBuchaProducts(client, buchas.map(item => item.code))).filter(product => !buchaStockIssue(product)).map(product => [product.id, product]));
    if (!debit) {
      if (!planilha?.helices?.length) throw new CatalogError('Carregue os dados das buchas da planilha antes: é ela que diz qual bucha cada hélice usa.', 'BUCHA_LINKS_MISSING', 409);
      const missing = [...products.values()].filter(product => !counted.has(product.id)).map(product => product.primary_sku);
      if (missing.length) throw new CatalogError('O primeiro inventário precisa de todas as buchas. Falta contar: ' + missing.join(', ') + '.');
    }
    const at = new Date().toISOString(), changes = [];
    let confirmed = 0;
    for (const { productId, quantity, version } of counts) {
      const product = products.get(productId);
      if (!product) throw new CatalogError('Uma das buchas não está ativa ou não é controlada pelo ERP. Recarregue a tela.', 'BUCHA_INVENTORY_STALE', 409);
      if (Number(product.stock_version) !== version) throw new CatalogError(`${product.primary_sku}: o saldo mudou desde que a tela foi aberta. Recarregue e confira a contagem.`, 'BUCHA_INVENTORY_STALE', 409);
      const previous = product.physical_quantity === null ? null : Number(product.physical_quantity);
      if (previous === quantity) {
        // Contagem que bateu: não muda o saldo, mas conta na acuracidade (diretoria.js).
        confirmed++;
        await audit(client, 'product_stock:' + productId, 'BUCHA_COUNT_OK', Number(product.stock_version), { sku: product.primary_sku, previous, current: quantity }, actor);
        continue;
      }
      const changed = await client.query(`UPDATE public.product_stock_balances SET physical_quantity=$2::numeric,version=version+1,updated_at=clock_timestamp(),source_position_at=clock_timestamp(),updated_by=$3
        WHERE product_id=$1 AND version=$4 AND stock_authority='erp' RETURNING version`, [productId, quantity, actor, version]);
      if (!changed.rowCount) throw new CatalogError(`${product.primary_sku}: o saldo mudou. Recarregue a tela.`, 'BUCHA_INVENTORY_STALE', 409);
      const change = { sku: product.primary_sku, previous, current: quantity };
      changes.push(change);
      await audit(client, 'product_stock:' + productId, 'BUCHA_INVENTORY', Number(changed.rows[0].version), change, actor);
    }
    if (!debit) {
      const record = { enabled_at: at, enabled_by: actor };
      await client.query('INSERT INTO public.app_state(key,value,version,updated_at) VALUES($1,$2,1,clock_timestamp())', [BUCHA_DEBIT_KEY, JSON.stringify(record)]);
      await audit(client, BUCHA_DEBIT_KEY, 'BUCHA_DEBIT_ON', 1, { ...record, counted: counts.length }, actor);
    }
    return { changes, confirmed, enabled: !debit };
  });
}

// ---------- OP de bucha ----------
async function nextNumbers(client, count) {
  const row = (await client.query('SELECT value FROM public.app_state WHERE key=$1 FOR UPDATE', [COUNTER_KEY])).rows[0];
  const first = Number(row ? JSON.parse(row.value) : 0) + 1;
  await client.query('INSERT INTO public.app_state(key,value,version,updated_at) VALUES($1,$2,1,clock_timestamp()) ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value,version=app_state.version+1,updated_at=clock_timestamp()', [COUNTER_KEY, JSON.stringify(first + count - 1)]);
  return Array.from({ length: count }, (_, index) => 'OPBU-' + String(first + index).padStart(6, '0'));
}
// Etapas da carga inicial, na numeração da planilha (1 a 3).
const IMPORT_STAGES = ['usinagem', 'vulcanizacao', 'retrabalho'];
function buchaOrder({ number, product, quantity, stage, actor, at, requestId, origin = null }) {
  const base = buchaRouting(), routing = stage === 'retrabalho' ? withRework(base, base.length - 1) : base;
  const completed = routing.findIndex(step => step.code === BUCHA_STAGES[stage].code);
  return { id: randomUUID(), kind: 'bucha', number, product_id: product.id, sku: product.primary_sku, description: product.description, unit: product.unit ?? 'UN',
    quantity, remaining_quantity: quantity, status: 'open', completed_stage_count: completed, current_stage: routing[completed], routing, consumption: [],
    suggested_quantity: null, created_by: actor, created_at: at, version: 1, request_id: requestId, events: [], ...(origin ? { origin } : {}) };
}
export async function openBuchaOrder(productId, input, actor) {
  validActor(actor);
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(String(productId))) throw new CatalogError('Bucha inválida.');
  const quantity = input?.quantity, requestId = String(input?.requestId ?? '');
  if (!Number.isSafeInteger(quantity) || quantity <= 0 || quantity > 1e9) throw new CatalogError('Informe uma quantidade inteira de peças entre 1 e 1 bilhão.');
  if (!/^[a-f0-9]{32}$/.test(requestId)) throw new CatalogError('Identificador da solicitação inválido.');
  const id = String(productId).toLowerCase();
  return transaction(async client => {
    await client.query("SELECT pg_advisory_xact_lock(hashtext('helice-orders-v1'))");
    const key = HELICE_ORDER_PREFIX + 'bucha:' + requestId;
    const previous = (await client.query('SELECT value FROM public.app_state WHERE key=$1', [key])).rows[0];
    if (previous) {
      const order = JSON.parse(previous.value);
      if (order.product_id !== id || order.quantity !== quantity || order.created_by !== actor) throw new CatalogError('Identificador de abertura já usado com outros dados.', 'OP_REQUEST_CONFLICT', 409);
      return { order, idempotent: true };
    }
    await client.query('LOCK TABLE public.master_items IN SHARE ROW EXCLUSIVE MODE');
    refuseIfOpenedAfter(input.seenAt, await openedOrders(client, 'bucha', id));
    const product = (await client.query(`SELECT i.id,i.primary_sku,i.description,i.unit,i.status,i.item_type,i.source_metadata,i.tiny_import_enabled,s.stock_authority
      FROM public.master_items i LEFT JOIN public.product_stock_balances s ON s.product_id=i.id WHERE i.id=$1`, [id])).rows[0];
    const issue = buchaStockIssue(product);
    if (issue) throw new CatalogError(issue, 'BUCHA_NOT_PRODUCIBLE', 409);
    const [number] = await nextNumbers(client, 1);
    const order = buchaOrder({ number, product, quantity, stage: 'aguardando', actor, at: new Date().toISOString(), requestId });
    await client.query('INSERT INTO public.app_state(key,value,version,updated_at) VALUES($1,$2,1,clock_timestamp())', [key, JSON.stringify(order)]);
    await audit(client, key, 'OPEN_BUCHA_OP', 1, order, actor);
    return { order, idempotent: false };
  });
}

// ---------- Carga inicial (única) da aba Estoque Buchas ----------
// OPs em aberto → Usinagem; Para vulcanizar → Vulcanização; Retrabalho → Em retrabalho; Finalizada → saldo inicial
// (somente se a bucha ainda não tem saldo: nunca sobrescreve estoque existente).
async function planBuchaImport(client, buffer, fileName) {
  const fileHash = createHash('sha256').update(buffer).digest('hex');
  const parsed = parseBuchaSheet(buffer);
  const products = new Map((await readBuchaProducts(client, parsed.buchas.map(item => item.code))).map(row => [row.primary_sku_normalized, row]));
  const lots = [], stock = [], blocked = [];
  const add = (code, stage, quantity, origin) => { if (quantity > 0) lots.push({ code, stage, quantity, origin }); };
  for (const item of parsed.buchas) {
    add(item.code, 2, item.para_vulcanizar, { type: 'planilha_estoque', column: 'Para Vulcanizar' });
    add(item.code, 3, item.retrabalho, { type: 'planilha_estoque', column: 'Retrabalho' });
    if (item.finalizada > 0) stock.push({ code: item.code, quantity: item.finalizada });
  }
  for (const op of parsed.openOps) add(op.code, 1, op.quantity, { type: 'planilha_op', op_number: op.number, row: op.row, ordered_at: op.ordered_at });
  for (const code of new Set([...lots.map(lot => lot.code), ...stock.map(entry => entry.code)])) {
    const issue = buchaStockIssue(products.get(code));
    if (issue) blocked.push({ code, reason: issue });
  }
  for (const entry of stock) {
    const product = products.get(entry.code);
    if (product && Number(product.physical_quantity ?? 0) !== 0) blocked.push({ code: entry.code, reason: `${entry.code} já tem saldo (${Number(product.physical_quantity)}); a carga não sobrescreve estoque.` });
  }
  const previous = await readJson(client, BUCHA_IMPORT_KEY);
  const planToken = createHash('sha256').update(JSON.stringify({ fileHash, lots: lots.map(lot => [lot.code, lot.stage, lot.quantity]), stock, blocked, previous: previous?.file_hash ?? null })).digest('hex');
  return { fileHash, fileName: String(fileName || 'planilha').slice(0, 200), parsed, products, lots, stock, blocked, previous, planToken };
}
const importSummary = plan => ({
  fileName: plan.fileName, planToken: plan.planToken, blocked: plan.blocked,
  previousImport: plan.previous ? { fileName: plan.previous.file_name, importedAt: plan.previous.imported_at, sameFile: plan.previous.file_hash === plan.fileHash } : null,
  byStage: [1, 2, 3].map(stage => ({ stage, name: BUCHA_STAGES[IMPORT_STAGES[stage - 1]].name, lots: plan.lots.filter(lot => lot.stage === stage).length, pieces: plan.lots.filter(lot => lot.stage === stage).reduce((s, lot) => s + lot.quantity, 0) })),
  finalizada: { buchas: plan.stock.length, pieces: plan.stock.reduce((sum, entry) => sum + entry.quantity, 0) },
  deliveredOps: plan.parsed.deliveredOps
});
export async function importBuchaStart(buffer, { actor, fileName, preview = true, expectedPlan } = {}) {
  validActor(actor);
  if (!Buffer.isBuffer(buffer) || !buffer.length) throw new CatalogError('Arquivo vazio.');
  if (preview) return withConnection(async client => importSummary(await planBuchaImport(client, buffer, fileName)));
  if (!/^[0-9a-f]{64}$/.test(String(expectedPlan ?? ''))) throw new CatalogError('Analise a planilha antes de confirmar.');
  return transaction(async client => {
    await client.query("SELECT pg_advisory_xact_lock(hashtext('helice-orders-v1'))");
    await client.query('LOCK TABLE public.master_items IN SHARE ROW EXCLUSIVE MODE');
    const plan = await planBuchaImport(client, buffer, fileName);
    const summary = importSummary(plan);
    if (summary.previousImport?.sameFile) return { ...summary, idempotent: true };
    if (plan.previous) throw new CatalogError(`A carga inicial das buchas já foi feita com ${plan.previous.file_name}.`, 'BUCHA_IMPORT_DONE', 409);
    if (plan.planToken !== expectedPlan) throw new CatalogError('A planilha ou os cadastros mudaram. Analise novamente.', 'BUCHA_IMPORT_STALE', 409);
    if (plan.blocked.length) throw new CatalogError('Resolva as pendências antes da carga: ' + plan.blocked.map(item => item.reason).join(' '), 'BUCHA_IMPORT_BLOCKED', 409);
    const at = new Date().toISOString(), numbers = await nextNumbers(client, plan.lots.length);
    for (const [index, lot] of plan.lots.entries()) {
      const requestId = createHash('sha256').update(`${plan.fileHash}:${index}:${lot.code}:${lot.stage}`).digest('hex').slice(0, 32);
      const order = buchaOrder({ number: numbers[index], product: plan.products.get(lot.code), quantity: lot.quantity, stage: IMPORT_STAGES[lot.stage - 1], actor, at, requestId,
        origin: { ...lot.origin, file_name: plan.fileName, file_hash: plan.fileHash } });
      const key = HELICE_ORDER_PREFIX + 'bucha:' + requestId;
      await client.query('INSERT INTO public.app_state(key,value,version,updated_at) VALUES($1,$2,1,clock_timestamp())', [key, JSON.stringify(order)]);
      await audit(client, key, 'IMPORT_BUCHA_OP', 1, order, actor);
    }
    for (const entry of plan.stock) {
      const product = plan.products.get(entry.code);
      const changed = await client.query(`UPDATE public.product_stock_balances SET physical_quantity=$2::numeric,version=version+1,updated_at=clock_timestamp(),source_position_at=clock_timestamp(),updated_by=$3
        WHERE product_id=$1 AND stock_authority='erp' AND COALESCE(physical_quantity,0)=0 RETURNING version`, [product.id, entry.quantity, actor]);
      if (!changed.rowCount) throw new CatalogError(`${entry.code}: saldo mudou durante a carga.`, 'BUCHA_IMPORT_STALE', 409);
      await audit(client, 'product_stock:' + product.id, 'INIT_BUCHA_STOCK', Number(changed.rows[0].version), { sku: entry.code, quantity: entry.quantity, file_name: plan.fileName }, actor);
    }
    const record = { file_name: plan.fileName, file_hash: plan.fileHash, imported_by: actor, imported_at: at, summary: { byStage: summary.byStage, finalizada: summary.finalizada } };
    await client.query('INSERT INTO public.app_state(key,value,version,updated_at) VALUES($1,$2,1,clock_timestamp())', [BUCHA_IMPORT_KEY, JSON.stringify(record)]);
    await audit(client, BUCHA_IMPORT_KEY, 'IMPORT_BUCHAS', 1, record, actor);
    return { ...summary, idempotent: false, importedAt: at };
  });
}

// ---------- Análise ----------
// Barras a comprar para cortar todas as peças inteiras (auditoria de 27/12/2026, item 14). A sobra no fim da barra só serve para peça que caiba nela.
// Corta primeiro o latão que já existe (barras inteiras e a ponta) e depois barras novas; em cada uma, as peças mais compridas antes.
export function barsToBuy(cuts, meters, barMeters) {
  const bar = barMeters * 1000, slack = 1e-6, have = Math.max(0, meters) * 1000, whole = Math.floor(have / bar + slack);
  const left = cuts.filter(cut => cut.pieces > 0 && cut.mm <= bar).map(cut => ({ ...cut })).sort((a, b) => b.mm - a.mm);
  const cutFrom = length => { for (const cut of left) { const take = Math.min(cut.pieces, Math.floor(length / cut.mm + slack)); cut.pieces -= take; length -= take * cut.mm; } };
  const missing = () => left.some(cut => cut.pieces > 0);
  cutFrom(have - whole * bar);
  for (let used = 0; used < whole && missing(); used++) cutFrom(bar);
  let bars = 0;
  while (missing()) { cutFrom(bar); bars++; }
  return bars;
}
export function buildBuchaRows({ buchas, products, orders, items, links, pieces, latao, settings, lataoStock = null, onOrder = {}, lataoDescriptions = {} }) {
  const months = settings.targetMonths, allowance = settings.allowanceMm, bar = settings.barMeters;
  const bySku = new Map(items.map(item => [normalizeIdentifier(item.primary_sku), item]));
  const productByCode = new Map(products.map(product => [product.primary_sku_normalized, product]));
  const rows = buchas.map(model => {
    const product = productByCode.get(model.code) ?? null;
    const own = orders.filter(order => order.kind === 'bucha' && product && order.product_id === product.id && ['open', 'waiting'].includes(order.status));
    const inStage = stage => own.filter(order => buchaStageOf(order) === stage).reduce((sum, order) => sum + order.remaining_quantity, 0);
    const users = links.filter(link => link.bucha_code === model.code).map(link => ({ link, item: bySku.get(normalizeIdentifier(link.sku)) })).filter(entry => entry.item);
    const known = users.filter(({ item }) => item.monthly_average !== null && item.monthly_average !== undefined);
    // Como a planilha (SOMASES): sem hélice vinculada o consumo é 0 e a sugestão também; só fica sem valor se há hélices sem média.
    const consumption = known.length ? known.reduce((sum, { link, item }) => sum + link.per_helice * Number(item.monthly_average), 0) : users.length ? null : 0;
    // Necessidade crítica (planilha, coluna L): hélices com cobertura (Prio2) < 1 → buchas × max(0, média − Estoque 1).
    const critical = users.reduce((sum, { link, item }) => {
      const prio2 = item.prio2 === null || item.prio2 === undefined ? null : Number(item.prio2);
      if (prio2 === null || prio2 >= 1 || item.monthly_average === null || item.monthly_average === undefined) return sum;
      return sum + link.per_helice * Math.max(0, Number(item.monthly_average) - Number(item.stock_one_quantity ?? 0));
    }, 0);
    // Negativo: hélices embuchadas com mais buchas do que o saldo. Aparece assim, para conferir no inventário.
    const finalizada = Number(product?.physical_quantity ?? 0);
    const aguardando = inStage('aguardando'), usinagem = inStage('usinagem'), vulcanizacao = inStage('vulcanizacao'), retrabalho = inStage('retrabalho'), recebimento = inStage('recebimento');
    // "OP em aberto" da planilha: ainda não usinadas (aguardando matéria-prima + usinagem).
    const openOrders = aguardando + usinagem, inProduction = openOrders + vulcanizacao + recebimento + retrabalho;
    const coverage = consumption ? Math.trunc(finalizada / consumption * 10) / 10 : null;
    const virtualCoverage = consumption ? Math.trunc((finalizada + inProduction) / consumption * 10) / 10 : null;
    const need = consumption === null ? null : Math.max(0, Math.ceil((consumption * months - finalizada - inProduction) / 10) * 10);
    const urgent = critical > 0 && finalizada + vulcanizacao + recebimento + retrabalho < critical;
    return { code: model.code, description: product?.description ?? model.description ?? null, product_id: product?.id ?? null, registered: Boolean(product),
      issue: buchaStockIssue(product), stock_version: product?.stock_version == null ? null : Number(product.stock_version), finalizada, aguardando, usinagem, open_orders: openOrders, vulcanizacao, recebimento, retrabalho, in_production: inProduction, consumption,
      coverage, virtual_coverage: virtualCoverage, critical: Math.round(critical * 10) / 10, urgent, need,
      used_by: users.map(({ item }) => item.primary_sku), average_source: [...new Set(known.map(({ item }) => item.average_source ?? 'tiny'))].join('+') || null };
  });
  // Prioridade (planilha, colunas O/P): urgentes primeiro, depois menor cobertura.
  const ranked = [...rows].sort((a, b) => (a.urgent === b.urgent ? 0 : a.urgent ? -1 : 1) || (a.coverage ?? 99) - (b.coverage ?? 99) || (b.consumption ?? 0) - (a.consumption ?? 0) || a.code.localeCompare(b.code, 'pt-BR'))
    .map((row, index) => ({ ...row, priority: index + 1 }));
  // Latão das peças ainda não usinadas (aguardando matéria-prima e usinagem): peças × (comprimento + sobremetal) por diâmetro.
  // Da vulcanização em diante o latão já saiu do estoque.
  const byCode = new Map(ranked.map(row => [row.code, row]));
  const pending = new Map();
  for (const order of orders) {
    if (!['aguardando', 'usinagem'].includes(buchaStageOf(order))) continue;
    const row = ranked.find(item => item.product_id === order.product_id);
    if (row) pending.set(row.code, (pending.get(row.code) ?? 0) + order.remaining_quantity);
  }
  const stockOf = (diameter, fallback) => lataoStock ? lataoStock[diameter] ?? null : settings.latao?.[diameter] ?? fallback ?? null;
  const blank = (diameter, sku, fallback) => ({ diameter, sku, description: lataoDescriptions[sku] ?? 'LATÃO REDONDO ' + diameter, stock_m: stockOf(diameter, fallback), on_order_m: onOrder[diameter] ?? 0, need_m: 0, buchas: [] });
  const lataoRows = new Map(latao.map(entry => [entry.diameter, blank(entry.diameter, entry.sku, entry.stock_m)]));
  for (const piece of pieces) {
    const row = byCode.get(piece.bucha_code);
    if (!row) continue;
    const entry = lataoRows.get(piece.diameter) ?? blank(piece.diameter, null, null);
    const perPiece = piece.length_mm + allowance, quantity = pending.get(piece.bucha_code) ?? 0, meters = quantity * perPiece / 1000;
    entry.need_m += meters;
    entry.buchas.push({ code: piece.bucha_code, description: row.description, pieces: quantity, per_piece_mm: perPiece, pieces_per_bar: Math.floor(bar * 1000 / perPiece), meters: roundMeters(meters) });
    lataoRows.set(piece.diameter, entry);
    (row.latao ??= []).push({ diameter: piece.diameter, length_mm: piece.length_mm, per_piece_mm: perPiece, pieces_per_bar: Math.floor(bar * 1000 / perPiece) });
  }
  const latao_summary = [...lataoRows.values()].map(entry => {
    const need = roundMeters(entry.need_m), stock = entry.stock_m;
    // Sem estoque informado não há saldo nem sugestão de compra.
    const balance = stock === null ? null : roundMeters(stock + entry.on_order_m - need);
    // Os metros podem bastar e as peças não caberem: as barras é que mandam. Peça maior que a barra não tem corte; fica a conta em metros.
    const known = stock !== null && stock >= 0 && need > 0, bars = known ? Math.max(barsToBuy(entry.buchas.map(item => ({ mm: item.per_piece_mm, pieces: item.pieces })), stock + entry.on_order_m, bar), Math.ceil(roundMeters(-balance / bar)), 0) : 0;
    const status = stock !== null && stock < 0 ? 'NEGATIVO' : need === 0 ? 'Sem OP' : stock === null ? 'INFORMAR' : bars > 0 ? 'COMPRAR' : 'OK';
    return { ...entry, need_m: need, balance_m: balance, bars, status };
  });
  return { rows: ranked, latao: latao_summary };
}

// OCs de latão com metros a receber, e o total por diâmetro.
async function readOpenLataoOrders(client) {
  return (await client.query("SELECT value FROM public.app_state WHERE key LIKE 'hrn_purchase_order_v1:%'")).rows.map(row => JSON.parse(row.value))
    .filter(order => order.kind === 'latao' && ['open', 'partial'].includes(order.status)).sort((a, b) => a.number.localeCompare(b.number));
}
function lataoOnOrder(purchases) {
  const totals = {};
  for (const order of purchases) {
    for (const line of order.lines) totals[line.diameter] = roundMeters((totals[line.diameter] ?? 0) + Math.max(0, line.quantity - line.received_quantity));
  }
  return totals;
}

export const getBuchaAnalysis = async () => (await readBuchaAnalysis()).analysis;
// Análise + OPs e OCs de latão lidas na mesma conexão (usadas também pelo quadro das buchas).
export async function readBuchaAnalysis() {
  const analysis = await getHeliceAnalysis();
  return withConnection(async client => {
    const settings = await readSettings(client);
    const { planilha, buchas } = await modelList(client);
    const brutoPlanilha = await readPlanilha(client);
    // Hélice renomeada segue o cadastro atual; inativa não consome mais bucha.
    const names = await readSkuNames(client, [...(brutoPlanilha?.helices ?? []), ...(planilha?.helices ?? [])].map(entry => entry.sku));
    const { items } = mergePlanilhaAverages(analysis.items, brutoPlanilha && { ...brutoPlanilha, helices: followHelices(names, brutoPlanilha.helices) });
    const products = buchas.length ? await readBuchaProducts(client, buchas.map(item => item.code)) : [];
    const orders = (await readHeliceOrders(client)).filter(order => order.kind === 'bucha');
    const hiddenCodes = new Set((await client.query("SELECT primary_sku_normalized FROM public.master_items WHERE status='inactive' AND item_type='Bucha' AND source_metadata->>'hiddenWhenInactive'='true'")).rows.map(row => row.primary_sku_normalized));
    const visible = buchas.filter(item => !hiddenCodes.has(item.code) || products.some(product => product.primary_sku_normalized === item.code && product.status === 'active'));
    const stock = await readLataoStock(client);
    const skus = Object.values(stock.skus).filter(Boolean);
    const lataoDescriptions = Object.fromEntries((await client.query('SELECT primary_sku_normalized AS code,description FROM public.master_items WHERE primary_sku_normalized=ANY($1::text[])', [skus.map(normalizeIdentifier)])).rows
      .flatMap(row => skus.filter(sku => normalizeIdentifier(sku) === row.code).map(sku => [sku, row.description])));
    const purchases = await readOpenLataoOrders(client);
    const result = buildBuchaRows({ buchas: visible, products: products.filter(product => product.status === 'active'), orders, items,
      links: followHelices(names, planilha?.helices ?? []), pieces: planilha?.pieces ?? [], latao: planilha?.latao ?? [], settings: settings.parameters,
      lataoStock: stock.balances, onOrder: lataoOnOrder(purchases), lataoDescriptions });
    const start = await readJson(client, BUCHA_IMPORT_KEY), debit = await readBuchaDebit(client);
    return { orders, purchases, analysis: { ...settings, ...result, buchaDebit: debit, lataoStockVersion: stock.version, lataoMovements: stock.movements.slice(0, 30), missingModels: result.rows.filter(row => !row.registered).length,
      planilha: planilha ? { fileName: planilha.file_name, importedAt: planilha.imported_at, importedBy: planilha.imported_by, buchas: planilha.buchas.length, helices: planilha.helices.length } : null,
      brutoPlanilha: Boolean(brutoPlanilha), initialImport: start ? { fileName: start.file_name, importedAt: start.imported_at, importedBy: start.imported_by } : null } };
  });
}
