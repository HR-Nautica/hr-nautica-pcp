import { randomUUID } from 'node:crypto';
import XLSX from 'xlsx';
import { transaction, withConnection } from './database.js';
import { CatalogError } from './product-catalog.js';
import { refuseIfOpenedAfter } from './open-guard.js';
import { PURCHASE_ORDER_PREFIX, getBrutoAnalysis } from './bruto-analysis.js';
import { brutoStockIssue, readBrutoProducts } from './production-board.js';
import { getBuchaAnalysis } from './bucha-analysis.js';
import { brassKgPerMeter, moveLatao, roundMeters } from './latao-stock.js';
import { parseNfe, recordBrassCosts, suggestItems } from './brass-costs.js';
import { readCurrentCosts } from './cost-sheet.js';

// Ordens de compra de brutos de fornecedor (NR) — decisão do responsável em 21/12/2026:
// quantidade pela regra de meses de cobertura, OC registrada e exportada em Excel, recebimento dá entrada no estoque.
// Fornecedor dos brutos NR na planilha PCP (aba Cobertura, coluna P): Brandex.
export const DEFAULT_SUPPLIER = 'Brandex';
const COUNTER_KEY = 'hrn_purchase_order_counter_v1';
const LOCK = "SELECT pg_advisory_xact_lock(hashtext('purchase-orders-v1'))";
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const validActor = actor => { if (typeof actor !== 'string' || !actor.trim() || actor.length > 100) throw new CatalogError('Usuário inválido.'); };
const validRequest = value => { if (!/^[a-f0-9]{32}$/.test(String(value ?? ''))) throw new CatalogError('Identificador da solicitação inválido.'); return String(value); };
const quantityOf = value => {
  if (!Number.isSafeInteger(value) || value < 0 || value > 1e9) throw new CatalogError('Informe quantidades inteiras entre 0 e 1 bilhão.');
  return value;
};
const audit = (client, key, action, version, payload, actor) => client.query(
  'INSERT INTO public.audit_log(state_key,action,version,payload,actor,created_at) VALUES($1,$2,$3,$4,$5,clock_timestamp())',
  [key, action, version, JSON.stringify(payload), actor]);

// Itens das OCs não canceladas, para recusar a segunda OC da mesma sugestão.
async function refuseRepeatedPurchase(client, seenAt, wants) {
  const orders = (await client.query(`SELECT value FROM public.app_state WHERE key LIKE '${PURCHASE_ORDER_PREFIX}%'`)).rows.map(row => JSON.parse(row.value)).filter(order => order.status !== 'cancelled');
  refuseIfOpenedAfter(seenAt, orders.flatMap(order => order.lines.filter(wants).map(line => ({ number: order.number, sku: line.sku, quantity: line.quantity, by: order.created_by, at: order.created_at }))));
}
async function findSupplier(client) {
  return (await client.query(`SELECT id,legal_name,trade_name FROM public.product_suppliers
    WHERE status='active' AND (lower(legal_name)=lower($1) OR lower(trade_name)=lower($1)) ORDER BY created_at LIMIT 1`, [DEFAULT_SUPPLIER])).rows[0] ?? null;
}

// Sugestão: brutos de fornecedor com Comprar > 0, na ordem de prioridade da Análise de Brutos.
export async function getPurchaseSuggestion() {
  const analysis = await getBrutoAnalysis();
  const supplier = await withConnection(findSupplier);
  // Prioridade numerada só entre os brutos de fornecedor, na ordem da Análise de Brutos.
  const rows = analysis.rows.filter(row => row.supplier).map((row, index) => ({ ...row, priority: index + 1 }));
  const toLine = row => ({ product_id: row.product_id, sku: row.sku, description: row.description, priority: row.priority, quantity: row.need ?? 0,
    suggested_quantity: row.need ?? 0, stock: row.physical, on_order: row.on_order, monthly: row.monthly, coverage: row.coverage, used_by: row.used_by, issue: row.issue });
  return {
    supplier: supplier ? { id: supplier.id, name: supplier.trade_name || supplier.legal_name, registered: true } : { id: null, name: DEFAULT_SUPPLIER, registered: false },
    targetMonths: analysis.parameters.targetMonths,
    lines: rows.filter(row => row.registered && !row.issue && row.need > 0).map(toLine),
    blocked: rows.filter(row => row.need > 0 && (!row.registered || row.issue)).map(toLine),
    // NR sem sugestão que o responsável pode incluir na mesma OC.
    others: rows.filter(row => row.registered && !row.issue && !(row.need > 0)).map(toLine).sort((a, b) => a.sku.localeCompare(b.sku, 'pt-BR', { numeric: true }))
  };
}

export async function createPurchaseOrder(input, actor) {
  validActor(actor);
  const requestId = validRequest(input?.requestId);
  const requested = Array.isArray(input?.lines) ? input.lines : [];
  const lines = requested.map(line => ({ product_id: String(line?.productId ?? '').toLowerCase(), quantity: quantityOf(line?.quantity) })).filter(line => line.quantity > 0);
  if (!lines.length) throw new CatalogError('Informe ao menos um item com quantidade maior que zero.');
  if (lines.some(line => !uuid.test(line.product_id)) || new Set(lines.map(line => line.product_id)).size !== lines.length) throw new CatalogError('Itens inválidos ou repetidos.');
  const notes = String(input?.notes ?? '').trim().slice(0, 500);
  const suggestion = await getPurchaseSuggestion();
  const info = new Map([...suggestion.lines, ...suggestion.others, ...suggestion.blocked].map(line => [line.product_id, line]));
  return transaction(async client => {
    await client.query(LOCK);
    const key = PURCHASE_ORDER_PREFIX + requestId;
    const previous = (await client.query('SELECT value FROM public.app_state WHERE key=$1', [key])).rows[0];
    if (previous) {
      const order = JSON.parse(previous.value);
      const same = order.created_by === actor && JSON.stringify(order.lines.map(line => [line.product_id, line.quantity])) === JSON.stringify(lines.map(line => [line.product_id, line.quantity]));
      if (!same) throw new CatalogError('Identificador da ordem já usado com outros dados.', 'PO_REQUEST_CONFLICT', 409);
      return { order, idempotent: true };
    }
    const wanted = new Set(lines.map(line => line.product_id));
    await refuseRepeatedPurchase(client, input.seenAt, line => wanted.has(line.product_id));
    await client.query('LOCK TABLE public.master_items IN SHARE ROW EXCLUSIVE MODE');
    const products = new Map((await readBrutoProducts(client, lines.map(line => line.product_id))).map(product => [product.id, product]));
    for (const line of lines) {
      const issue = brutoStockIssue(products.get(line.product_id));
      if (issue) throw new CatalogError(issue, 'PO_ITEM_INVALID', 409);
    }
    let supplier = await findSupplier(client), supplierCreated = false;
    if (!supplier) {
      supplier = (await client.query(`INSERT INTO public.product_suppliers(legal_name,trade_name,notes,created_by,updated_by)
        VALUES($1,$1,'Fornecedor dos brutos NR (planilha PCP).',$2,$2) RETURNING id,legal_name,trade_name`, [DEFAULT_SUPPLIER, actor])).rows[0];
      supplierCreated = true;
    }
    const counter = (await client.query('SELECT value FROM public.app_state WHERE key=$1 FOR UPDATE', [COUNTER_KEY])).rows[0];
    const number = Number(counter ? JSON.parse(counter.value) : 0) + 1;
    await client.query('INSERT INTO public.app_state(key,value,version,updated_at) VALUES($1,$2,1,clock_timestamp()) ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value,version=app_state.version+1,updated_at=clock_timestamp()', [COUNTER_KEY, JSON.stringify(number)]);
    const at = new Date().toISOString();
    const order = {
      id: randomUUID(), number: 'OC-' + String(number).padStart(6, '0'), status: 'open', request_id: requestId,
      supplier: { id: supplier.id, name: supplier.trade_name || supplier.legal_name }, target_months: suggestion.targetMonths, notes,
      lines: lines.map(line => {
        const product = products.get(line.product_id), detail = info.get(line.product_id);
        return { product_id: line.product_id, sku: product.primary_sku, description: product.description, unit: product.unit ?? 'UN', quantity: line.quantity,
          received_quantity: 0, suggested_quantity: detail?.suggested_quantity ?? null, priority: detail?.priority ?? null, monthly: detail?.monthly ?? null,
          coverage: detail?.coverage ?? null, stock: detail?.stock ?? null, used_by: detail?.used_by ?? [] };
      }).sort((a, b) => (a.priority ?? Infinity) - (b.priority ?? Infinity) || a.sku.localeCompare(b.sku, 'pt-BR')),
      created_by: actor, created_at: at, version: 1, events: []
    };
    await client.query('INSERT INTO public.app_state(key,value,version,updated_at) VALUES($1,$2,1,clock_timestamp())', [key, JSON.stringify(order)]);
    await audit(client, key, 'OPEN_PO', 1, order, actor);
    return { order, idempotent: false, supplierCreated };
  });
}

export async function listPurchaseOrders() {
  return withConnection(async client => (await client.query(`SELECT value FROM public.app_state WHERE key LIKE '${PURCHASE_ORDER_PREFIX}%'`)).rows
    .map(row => JSON.parse(row.value)).sort((a, b) => b.number.localeCompare(a.number)));
}

async function lockOrder(client, orderId) {
  if (!uuid.test(String(orderId))) throw new CatalogError('Ordem de compra inválida.');
  const row = (await client.query(`SELECT key,value FROM public.app_state WHERE key LIKE '${PURCHASE_ORDER_PREFIX}%' AND value::jsonb->>'id'=$1 FOR UPDATE`, [String(orderId).toLowerCase()])).rows[0];
  if (!row) throw new CatalogError('Ordem de compra não encontrada.', 'PO_NOT_FOUND', 404);
  return { key: row.key, order: JSON.parse(row.value) };
}
async function saveOrder(client, key, order) {
  await client.query('UPDATE public.app_state SET value=$2,version=version+1,updated_at=clock_timestamp() WHERE key=$1', [key, JSON.stringify(order)]);
}

// Recebimento: as peças recebidas entram no estoque físico do bruto (controle ERP), uma vez por solicitação.
export async function receivePurchaseOrder(orderId, input, actor) {
  validActor(actor);
  const requestId = validRequest(input?.requestId);
  const version = input?.version;
  if (!Number.isSafeInteger(version) || version < 1) throw new CatalogError('Versão da ordem inválida.');
  const lines = (Array.isArray(input?.lines) ? input.lines : []).map(line => ({ product_id: String(line?.productId ?? '').toLowerCase(), quantity: quantityOf(line?.quantity) }));
  const notes = String(input?.notes ?? '').trim().slice(0, 500);
  return transaction(async client => {
    await client.query(LOCK);
    const { key, order } = await lockOrder(client, orderId);
    const previous = order.events.find(event => event.request_id === requestId);
    if (previous) {
      if (previous.actor !== actor || JSON.stringify(previous.lines.map(line => [line.product_id, line.quantity])) !== JSON.stringify(lines.filter(line => line.quantity > 0).map(line => [line.product_id, line.quantity]))) {
        throw new CatalogError('Identificador de recebimento já usado com outros dados.', 'PO_REQUEST_CONFLICT', 409);
      }
      return { order, idempotent: true };
    }
    if (order.version !== version) throw new CatalogError('A ordem de compra mudou. Reabra antes de receber.', 'PO_STALE', 409);
    if (!['open', 'partial'].includes(order.status)) throw new CatalogError('Somente ordens abertas podem ser recebidas.');
    const byProduct = new Map(order.lines.map(line => [line.product_id, line]));
    const received = lines.filter(line => line.quantity > 0);
    if (!received.length) throw new CatalogError('Informe a quantidade recebida de ao menos um item.');
    const at = new Date().toISOString(), credits = [];
    for (const line of received) {
      const target = byProduct.get(line.product_id);
      if (!target) throw new CatalogError('Item não pertence a esta ordem de compra.');
      const remaining = target.quantity - target.received_quantity;
      if (line.quantity > remaining && input.confirmExcess !== true) throw new CatalogError(`${target.sku}: recebimento maior que o pendente (${remaining}). Confirme o excedente para dar entrada em tudo.`, 'PO_EXCESS', 422);
      const credited = await client.query(`UPDATE public.product_stock_balances SET physical_quantity=COALESCE(physical_quantity,0)+$2::numeric,
        version=version+1,updated_at=clock_timestamp(),source_position_at=clock_timestamp(),updated_by=$3
        WHERE product_id=$1 AND stock_authority='erp' RETURNING physical_quantity,version`, [line.product_id, line.quantity, actor]);
      if (!credited.rowCount) throw new CatalogError(`${target.sku}: estoque não controlado pelo ERP. Configure o controle interno antes de receber.`, 'PO_STOCK_UNAVAILABLE', 409);
      target.received_quantity += line.quantity;
      const current = Number(credited.rows[0].physical_quantity);
      credits.push({ product_id: line.product_id, sku: target.sku, quantity: line.quantity, ...(line.quantity > remaining ? { excess: line.quantity - Math.max(0, remaining) } : {}), previous: current - line.quantity, current });
    }
    order.status = order.lines.every(line => line.received_quantity >= line.quantity) ? 'received' : 'partial';
    order.version++;
    order.events.push({ action: 'receive', request_id: requestId, actor, at, notes, lines: received, credits });
    if (order.status === 'received') order.received_at = at;
    await saveOrder(client, key, order);
    await audit(client, key, 'RECEIVE_PO', order.version, { number: order.number, credits, notes }, actor);
    return { order, idempotent: false };
  });
}

// Cancelamento só sem recebimento: depois de receber, o saldo já entrou no estoque.
export async function cancelPurchaseOrder(orderId, input, actor) {
  validActor(actor);
  const version = input?.version, reason = String(input?.reason ?? '').trim().slice(0, 300);
  if (!Number.isSafeInteger(version) || version < 1) throw new CatalogError('Versão da ordem inválida.');
  return transaction(async client => {
    await client.query(LOCK);
    const { key, order } = await lockOrder(client, orderId);
    if (order.status === 'cancelled') return { order, idempotent: true };
    if (order.version !== version) throw new CatalogError('A ordem de compra mudou. Reabra antes de cancelar.', 'PO_STALE', 409);
    if (order.status !== 'open' || order.lines.some(line => line.received_quantity > 0)) throw new CatalogError('Ordem com recebimento não pode ser cancelada.');
    const at = new Date().toISOString();
    Object.assign(order, { status: 'cancelled', cancelled_at: at, cancelled_by: actor, cancel_reason: reason, version: order.version + 1 });
    order.events.push({ action: 'cancel', actor, at, notes: reason });
    await saveOrder(client, key, order);
    await audit(client, key, 'CANCEL_PO', order.version, { number: order.number, reason }, actor);
    return { order, idempotent: false };
  });
}

// O que falta não vem mais (auditoria de 27/12/2026, A4): encerra a OC recebida em parte. O pendente deixa de contar como "em pedido";
// o estoque não muda. Sem nenhum recebimento, o caminho é cancelar.
export async function closePurchaseOrder(orderId, input, actor) {
  validActor(actor);
  const version = input?.version, reason = String(input?.reason ?? '').trim().slice(0, 300);
  if (!Number.isSafeInteger(version) || version < 1) throw new CatalogError('Versão da ordem inválida.');
  if (!reason) throw new CatalogError('Informe o motivo para encerrar o saldo.');
  return transaction(async client => {
    await client.query(LOCK);
    const { key, order } = await lockOrder(client, orderId);
    if (order.status === 'closed') return { order, idempotent: true };
    if (order.version !== version) throw new CatalogError('A ordem de compra mudou. Reabra antes de encerrar.', 'PO_STALE', 409);
    if (order.status !== 'partial') throw new CatalogError('Só a ordem recebida em parte tem saldo a encerrar.');
    const at = new Date().toISOString(), lines = [];
    for (const line of order.lines) {
      const pending = roundMeters(line.quantity - line.received_quantity);
      if (!(pending > 0)) continue;
      line.closed_quantity = pending;
      lines.push({ sku: line.sku, quantity: pending });
    }
    Object.assign(order, { status: 'closed', closed_at: at, closed_by: actor, close_reason: reason, version: order.version + 1 });
    order.events.push({ action: 'close', actor, at, notes: reason, lines });
    await saveOrder(client, key, order);
    await audit(client, key, 'CLOSE_PO', order.version, { number: order.number, reason, lines }, actor);
    return { order, idempotent: false };
  });
}

const STATUS = { open: 'Aberta', partial: 'Recebida em parte', received: 'Recebida', closed: 'Encerrada com saldo', cancelled: 'Cancelada' };
export async function exportPurchaseOrder(orderId) {
  const order = (await listPurchaseOrders()).find(item => item.id === String(orderId).toLowerCase());
  if (!order) throw new CatalogError('Ordem de compra não encontrada.', 'PO_NOT_FOUND', 404);
  const date = value => new Date(value).toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' });
  const latao = order.kind === 'latao';
  const rows = latao ? [
    ['HR Náutica — Ordem de compra', order.number], ['Fornecedor', order.supplier.name], ['Data', date(order.created_at)],
    ['Emitida por', order.created_by], ['Situação', STATUS[order.status] ?? order.status], ...(order.notes ? [['Observações', order.notes]] : []), [],
    ['Código', 'Descrição', 'Quantidade (m)', 'Observação', 'Para as buchas'],
    ...order.lines.map(line => [line.sku, line.description, line.quantity, line.bar_note, line.buchas.map(item => item.code + (item.description ? ' — ' + item.description : '')).join('; ')]),
    ...(order.lines.length > 1 ? [[], ['Total', null, roundMeters(order.lines.reduce((sum, line) => sum + line.quantity, 0)), order.lines.reduce((sum, line) => sum + line.bars, 0) + ' barras']] : [])
  ] : [
    ['HR Náutica — Ordem de compra', order.number], ['Fornecedor', order.supplier.name], ['Data', date(order.created_at)],
    ['Emitida por', order.created_by], ['Situação', STATUS[order.status] ?? order.status], ['Cobertura desejada (meses)', order.target_months],
    ...(order.notes ? [['Observações', order.notes]] : []), [],
    ['Prioridade', 'Código do bruto', 'Descrição', 'Quantidade', 'Unidade', 'Recebido', 'Hélices que usam', 'Média mensal', 'Cobertura atual (meses)'],
    ...order.lines.map(line => [line.priority, line.sku, line.description, line.quantity, line.unit, line.received_quantity, (line.used_by ?? []).join(', '),
      line.monthly === null ? null : Math.round(line.monthly * 10) / 10, line.coverage]),
    [], ['Total', null, null, order.lines.reduce((sum, line) => sum + line.quantity, 0)]
  ];
  const sheet = XLSX.utils.aoa_to_sheet(rows);
  sheet['!cols'] = latao ? [{ wch: 30 }, { wch: 34 }, { wch: 16 }, { wch: 24 }, { wch: 80 }]
    : [{ wch: 12 }, { wch: 16 }, { wch: 30 }, { wch: 12 }, { wch: 8 }, { wch: 10 }, { wch: 40 }, { wch: 14 }, { wch: 20 }];
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, sheet, order.number);
  return { fileName: `${order.number}-${order.supplier.name}.xlsx`.replace(/[^\w.-]+/g, '_'), buffer: XLSX.write(book, { type: 'buffer', bookType: 'xlsx' }) };
}

// Lista única para o fornecedor: todos os itens pendentes das OCs abertas (ou recebidas em parte).
// Colunas pedidas pelo responsável: data, código, descrição e quantidade (+ número da OC para conferência).
export async function exportOpenPurchaseOrders(supplierName = DEFAULT_SUPPLIER) {
  const name = String(supplierName || DEFAULT_SUPPLIER).trim().toLowerCase();
  const orders = (await listPurchaseOrders())
    .filter(order => order.kind !== 'latao' && ['open', 'partial'].includes(order.status) && order.supplier.name.toLowerCase() === name)
    .sort((a, b) => a.created_at.localeCompare(b.created_at) || a.number.localeCompare(b.number));
  const lines = orders.flatMap(order => order.lines.filter(line => line.quantity > line.received_quantity).map(line => ({ order, line })));
  if (!lines.length) throw new CatalogError(`Nenhuma OC em aberto para ${supplierName || DEFAULT_SUPPLIER}.`, 'PO_NONE_OPEN', 404);
  const date = value => new Date(value).toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' });
  const supplier = orders[0].supplier.name;
  const rows = [
    ['HR Náutica — Ordens de compra em aberto', supplier], ['Emitida em', date(new Date().toISOString())], [],
    ['Data', 'OC', 'Código', 'Descrição', 'Quantidade'],
    ...lines.map(({ order, line }) => [date(order.created_at), order.number, line.sku, line.description, line.quantity - line.received_quantity]),
    [], ['Total', null, null, null, lines.reduce((sum, { line }) => sum + line.quantity - line.received_quantity, 0)]
  ];
  const sheet = XLSX.utils.aoa_to_sheet(rows);
  sheet['!cols'] = [{ wch: 12 }, { wch: 12 }, { wch: 16 }, { wch: 34 }, { wch: 12 }];
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, sheet, 'OCs em aberto');
  const stamp = new Date().toISOString().slice(0, 10);
  return { fileName: `OCs-em-aberto-${supplier}-${stamp}.xlsx`.replace(/[^\w.-]+/g, '_'), buffer: XLSX.write(book, { type: 'buffer', bookType: 'xlsx' }), orders: orders.length, lines: lines.length };
}

// ---------- Latão (pedido do responsável em 22/12/2026) ----------
// Compra em metros por diâmetro, fechada em barras inteiras; a OC leva a observação "x barras de 3 m" e as buchas
// que serão feitas. O recebimento exige a nota fiscal e entra no estoque de latão (metros).
export async function createLataoOrder(input, actor) {
  validActor(actor);
  const requestId = validRequest(input?.requestId);
  // lines: vários latões na mesma OC; a compra pela linha do latão envia um só, sem lines.
  const requested = (Array.isArray(input?.lines) ? input.lines : [input]).map(line => ({ diameter: String(line?.diameter ?? '').trim(), meters: line?.meters,
    buchas: [...new Set((Array.isArray(line?.buchas) ? line.buchas : []).map(code => String(code).trim().toUpperCase()))] }));
  if (!requested.length) throw new CatalogError('Informe ao menos um latão com metros.');
  if (new Set(requested.map(line => line.diameter)).size !== requested.length) throw new CatalogError('Há latão repetido na ordem.');
  if (requested.some(({ meters }) => typeof meters !== 'number' || !Number.isFinite(meters) || meters <= 0 || meters > 100000)) throw new CatalogError('Informe quantos metros comprar: maior que zero.');
  const supplierId = input?.supplierId ? String(input.supplierId).toLowerCase() : null;
  if (supplierId && !uuid.test(supplierId)) throw new CatalogError('Fornecedor inválido.');
  const notes = String(input?.notes ?? '').trim().slice(0, 500);
  const analysis = await getBuchaAnalysis();
  const barMeters = analysis.parameters.barMeters;
  const lines = requested.map(({ diameter, meters, buchas }) => {
    const latao = analysis.latao.find(entry => entry.diameter === diameter);
    if (!latao) throw new CatalogError('Latão não encontrado nos dados das buchas.', 'LATAO_NOT_FOUND', 404);
    if (buchas.some(code => !latao.buchas.some(item => item.code === code))) throw new CatalogError(`Há bucha selecionada que não usa o latão ${diameter}.`);
    if (latao.buchas.length && !buchas.length) throw new CatalogError(`Marque para quais buchas o latão ${diameter} está sendo comprado.`);
    const bars = Math.ceil(roundMeters(meters / barMeters));
    return { diameter, sku: latao.sku ?? 'Latão ' + diameter, description: latao.description, unit: 'M', quantity: roundMeters(bars * barMeters), received_quantity: 0, requested_meters: roundMeters(meters),
      bars, bar_meters: barMeters, bar_note: `${bars} ${bars === 1 ? 'barra' : 'barras'} de ${barMeters.toLocaleString('pt-BR')} metros`,
      buchas: latao.buchas.filter(item => buchas.includes(item.code)).map(({ code, description, pieces, meters: need }) => ({ code, description, pieces, meters: need })) };
  });
  const signature = list => JSON.stringify(list.map(line => [line.diameter, line.quantity]));
  return transaction(async client => {
    await client.query(LOCK);
    const key = PURCHASE_ORDER_PREFIX + requestId;
    const previous = (await client.query('SELECT value FROM public.app_state WHERE key=$1', [key])).rows[0];
    if (previous) {
      const order = JSON.parse(previous.value);
      if (order.kind !== 'latao' || order.created_by !== actor || signature(order.lines) !== signature(lines)) throw new CatalogError('Identificador da ordem já usado com outros dados.', 'PO_REQUEST_CONFLICT', 409);
      return { order, idempotent: true };
    }
    const wanted = new Set(lines.map(line => line.diameter));
    await refuseRepeatedPurchase(client, input.seenAt, line => line.diameter !== undefined && wanted.has(line.diameter));
    const supplier = supplierId ? (await client.query("SELECT id,legal_name,trade_name FROM public.product_suppliers WHERE id=$1 AND status='active'", [supplierId])).rows[0] : null;
    if (supplierId && !supplier) throw new CatalogError('Fornecedor não encontrado ou inativo.', 'SUPPLIER_NOT_FOUND', 404);
    const counter = (await client.query('SELECT value FROM public.app_state WHERE key=$1 FOR UPDATE', [COUNTER_KEY])).rows[0];
    const number = Number(counter ? JSON.parse(counter.value) : 0) + 1;
    await client.query('INSERT INTO public.app_state(key,value,version,updated_at) VALUES($1,$2,1,clock_timestamp()) ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value,version=app_state.version+1,updated_at=clock_timestamp()', [COUNTER_KEY, JSON.stringify(number)]);
    const order = {
      id: randomUUID(), kind: 'latao', number: 'OC-' + String(number).padStart(6, '0'), status: 'open', request_id: requestId,
      supplier: supplier ? { id: supplier.id, name: supplier.trade_name || supplier.legal_name } : { id: null, name: 'Fornecedor a definir' }, notes, lines,
      created_by: actor, created_at: new Date().toISOString(), version: 1, events: []
    };
    await client.query('INSERT INTO public.app_state(key,value,version,updated_at) VALUES($1,$2,1,clock_timestamp())', [key, JSON.stringify(order)]);
    await audit(client, key, 'OPEN_PO', 1, order, actor);
    return { order, idempotent: false };
  });
}

// Lê a nota e sugere o item de cada latão pendente. Não grava nada.
export async function previewLataoInvoice(orderId, buffer) {
  const { key, number, supplier, issued_at, items } = parseNfe(buffer), order = (await listPurchaseOrders()).find(item => item.id === String(orderId).toLowerCase());
  if (!order || order.kind !== 'latao') throw new CatalogError('Ordem de compra de latão não encontrada.', 'PO_NOT_FOUND', 404);
  const diameters = order.lines.filter(line => line.quantity > line.received_quantity).map(line => line.diameter);
  return { key, number, supplier, issued_at, items: items.map(({ index, description, unit, quantity, value, cost_kg }) => ({ index, description, unit, quantity, value, cost_kg })), suggested: suggestItems(diameters, items), weights: Object.fromEntries(diameters.map(diameter => [diameter, brassKgPerMeter(diameter)])) };
}

// O custo vem da nota: `nfe` (XML) com o item de cada latão, ou `costKg` digitado por quem só tem o papel.
export async function receiveLataoOrder(orderId, input, actor) {
  validActor(actor);
  const requestId = validRequest(input?.requestId), version = input?.version;
  const invoice = String(input?.invoice ?? '').trim(), notes = String(input?.notes ?? '').trim().slice(0, 500);
  if (!Number.isSafeInteger(version) || version < 1) throw new CatalogError('Versão da ordem inválida.');
  if (!invoice || invoice.length > 60) throw new CatalogError('Informe o número da nota fiscal (até 60 caracteres).');
  const nfe = input?.nfe ? parseNfe(Buffer.from(String(input.nfe), 'base64')) : null;
  if (nfe && nfe.number !== invoice) throw new CatalogError(`O XML é da nota ${nfe.number}, e o número informado é ${invoice}.`);
  return transaction(async client => {
    await client.query(LOCK);
    const { key, order } = await lockOrder(client, orderId);
    if (order.kind !== 'latao') throw new CatalogError('Esta ordem não é de latão.');
    // lines: metros por latão na mesma nota fiscal; sem lines, a ordem tem um latão só.
    if (!Array.isArray(input?.lines) && order.lines.length > 1) throw new CatalogError('Informe os metros de cada latão da ordem.');
    const received = (Array.isArray(input?.lines) ? input.lines : [{ ...input, diameter: order.lines[0].diameter }])
      .filter(entry => entry?.meters !== 0).map(entry => ({ diameter: String(entry?.diameter ?? ''), meters: entry?.meters }));
    const priced = new Map((Array.isArray(input?.lines) ? input.lines : [{ ...input, diameter: order.lines[0].diameter }]).map(entry => [String(entry?.diameter ?? ''), entry]));
    if (!received.length || received.some(({ meters }) => typeof meters !== 'number' || !Number.isFinite(meters) || roundMeters(meters) <= 0)) throw new CatalogError('Informe quantos metros chegaram: maior que zero.');
    if (new Set(received.map(entry => entry.diameter)).size !== received.length) throw new CatalogError('Há latão repetido na entrada.');
    for (const entry of received) entry.meters = roundMeters(entry.meters);
    const costs = new Map(received.map(({ diameter }) => {
      const { item, costKg } = priced.get(diameter), chosen = nfe && Number.isInteger(item) ? nfe.items[item] : null;
      if (Number.isInteger(item) && !chosen) throw new CatalogError('Envie o XML da nota de novo: o item escolhido não está nela.');
      if (!chosen && !(typeof costKg === 'number' && costKg > 0 && costKg <= 10000)) throw new CatalogError(`Latão ${diameter}: escolha o item da nota ou digite o custo por kg.`);
      return [diameter, chosen ? { item: chosen } : { cost_kg: costKg }];
    }));
    const used = [...costs.values()].flatMap(cost => cost.item ? [cost.item.index] : []);
    if (new Set(used).size !== used.length) throw new CatalogError('O mesmo item da nota foi escolhido para dois latões.');
    const total = roundMeters(received.reduce((sum, entry) => sum + entry.meters, 0));
    const previous = order.events.find(event => event.request_id === requestId);
    if (previous) {
      const before = previous.lines ?? [{ diameter: order.lines[0].diameter, meters: previous.meters }];
      if (previous.actor !== actor || previous.invoice !== invoice || JSON.stringify(before.map(entry => [entry.diameter, entry.meters])) !== JSON.stringify(received.map(entry => [entry.diameter, entry.meters]))) throw new CatalogError('Identificador de recebimento já usado com outros dados.', 'PO_REQUEST_CONFLICT', 409);
      return { order, idempotent: true };
    }
    if (order.version !== version) throw new CatalogError('A ordem de compra mudou. Reabra antes de receber.', 'PO_STALE', 409);
    if (!['open', 'partial'].includes(order.status)) throw new CatalogError('Somente ordens abertas podem ser recebidas.');
    for (const entry of received) {
      const line = order.lines.find(item => item.diameter === entry.diameter);
      if (!line) throw new CatalogError('Latão não pertence a esta ordem de compra.');
      const remaining = roundMeters(line.quantity - line.received_quantity);
      if (entry.meters > remaining) {
        if (input.confirmExcess !== true) throw new CatalogError(`${line.sku}: recebimento maior que o pendente (${remaining.toLocaleString('pt-BR')} m). Confirme o excedente para dar entrada em tudo.`, 'PO_EXCESS', 422);
        entry.excess = roundMeters(entry.meters - Math.max(0, remaining));
      }
      line.received_quantity = roundMeters(line.received_quantity + entry.meters);
      entry.sku = line.sku;
    }
    const credits = await moveLatao(client, received.map(entry => ({ diameter: entry.diameter, delta: entry.meters })), { type: 'entrada', actor, reference: order.number, invoice, notes });
    const before = new Map(credits.map(credit => [credit.diameter, credit.previous]));
    await recordBrassCosts(client, { lines: received.map(({ diameter, meters, sku }) => ({ diameter, meters, sku, before: before.get(diameter), ...costs.get(diameter) })), nfe, invoice, order: order.number, current: (await readCurrentCosts(client)).items, confirmed: input.confirmCost === true }, actor);
    order.status = order.lines.every(line => line.received_quantity >= line.quantity) ? 'received' : 'partial';
    order.version++;
    const at = new Date().toISOString();
    order.events.push({ action: 'receive', request_id: requestId, actor, at, invoice, ...(nfe?.key ? { nfe: nfe.key } : {}), notes, meters: total, lines: received, credits: credits.map(({ diameter, previous: before, current }) => ({ diameter, previous: before, current })) });
    if (order.status === 'received') order.received_at = at;
    await saveOrder(client, key, order);
    await audit(client, key, 'RECEIVE_PO', order.version, { number: order.number, invoice, meters: total, credits, notes }, actor);
    return { order, idempotent: false };
  });
}
