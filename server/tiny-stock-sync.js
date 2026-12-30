import XLSX from 'xlsx';
import { createHash } from 'node:crypto';
import { transaction, withConnection } from './database.js';
import { CatalogError } from './product-catalog.js';
import { TINY_STOCK_METRICS, attachTinyStockMetrics } from './tiny-stock-metrics.js';
import { TINY_IMPORT_FIELDS, tinyImportFields } from './tiny-import-policy.js';
import { salesDrop } from './sales-drop.js';
import { keepOutsideTiny, readPosting } from './tiny-posting.js';
import { TINY_SCOPES, productInTinyScope } from './tiny-stock-scope.js';
import { readControl } from './consumo-stock.js';
import { saveCosts } from './item-costs.js';
import { recordPosition } from './balance-closing.js';
import { HELICE_LINE_TYPES, saveSupplyAverages, saveSupplyUnits, supplySku } from './supply-program.js';

// Atualizar PCP (decisão do responsável em 22/12/2026): duas planilhas, sempre juntas.
//  - Tiny (Necessidade de compra): Código (SKU) e Estoque físico. A Média mensal, quando vem preenchida, vale só para
//    os suprimentos (23/12/2026); a das hélices continua na planilha PCP. O Custo médio vai só para a aba Diretoria (30/12/2026).
//    As demais colunas são ignoradas.
//  - Relatório de vendas: Código (SKU) e Quantidade = peças vendidas (saídas previstas). Item ausente = zero vendido.
const headerKey = value => String(value ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/\s+/g, ' ').trim().toLowerCase();
const skuKey = value => String(value ?? '').trim().replace(/[a-z]/g, letter => letter.toUpperCase());
const blank = value => value === null || value === undefined || String(value).trim() === '';
const SKU_HEADER = 'codigo (sku)', LAYOUTS = { stock: 'estoque fisico', sales: 'quantidade' };

function readTables(buffer) {
  let workbook;
  try { workbook = XLSX.read(buffer, { type: 'buffer' }); } catch { throw new CatalogError('Planilha inválida.'); }
  const tables = [];
  for (const name of workbook.SheetNames) {
    const rows = XLSX.utils.sheet_to_json(workbook.Sheets[name], { header: 1, defval: null, blankrows: true });
    const headers = (rows[0] ?? []).map(headerKey), sku = headers.indexOf(SKU_HEADER);
    if (sku < 0) continue;
    // O relatório do Tiny tem "Estoque físico"; o de vendas tem "Quantidade" e não tem estoque.
    const kind = headers.includes(LAYOUTS.stock) ? 'stock' : headers.includes(LAYOUTS.sales) ? 'sales' : null;
    if (kind) tables.push({ kind, rows, sku, value: headers.indexOf(LAYOUTS[kind]), product: headers.indexOf('produto') });
  }
  return tables;
}
function onlyTable(buffer, kind, message) {
  const tables = readTables(buffer).filter(table => table.kind === kind);
  if (tables.length !== 1) throw new CatalogError(message);
  return tables[0];
}
const validQuantity = value => typeof value === 'number' && Number.isFinite(value) && Math.abs(value) < 1e12;

// Posição completa do Tiny, com os itens sem cadastro no PCP: é a base do fechamento mensal do balanço.
function tinyPosition(buffer) {
  const { rows, sku, value, product } = onlyTable(buffer, 'stock', 'Planilha do Tiny: não encontrei as colunas Código (SKU) e Estoque físico.');
  return Object.fromEntries(rows.slice(1).filter(row => !blank(row[sku])).map(row => [supplySku(row[sku]), [row[value], product < 0 ? '' : String(row[product] ?? '').trim().slice(0, 200)]]));
}

export function parseTinyStock(buffer) {
  const { rows, sku: skuColumn, value } = onlyTable(buffer, 'stock', 'Planilha do Tiny: não encontrei as colunas Código (SKU) e Estoque físico.');
  const seen = new Set(), items = [];
  for (const [index, row] of rows.entries()) {
    if (!index || row.every(blank)) continue;
    const sku = String(row[skuColumn] ?? '').trim(), quantity = row[value], key = skuKey(sku);
    if (!sku || seen.has(key) || !validQuantity(quantity)) throw new CatalogError(`Planilha do Tiny, linha ${index + 1}: SKU ausente/duplicado ou estoque inválido. Nada foi alterado.`);
    seen.add(key); items.push({ sku, quantity });
  }
  if (!items.length) throw new CatalogError('Planilha do Tiny sem itens.');
  return items;
}

// O Tiny só preenche a Média mensal quando o relatório é exportado com período. Coluna vazia = sem média neste arquivo (null), nunca zero.
export function parseTinyAverages(buffer) {
  const { rows, sku } = onlyTable(buffer, 'stock', 'Planilha do Tiny: não encontrei as colunas Código (SKU) e Estoque físico.'), column = (rows[0] ?? []).map(headerKey).indexOf('media mensal');
  if (column < 0) return null;
  const averages = new Map();
  for (const row of rows.slice(1)) if (!blank(row[sku]) && validQuantity(row[column]) && row[column] >= 0) averages.set(skuKey(row[sku]), row[column]);
  return [...averages.values()].some(value => value > 0) ? averages : null;
}

// Unidade de cada item no Tiny, para comparar o consumo da BOM com o saldo dos suprimentos.
export function parseTinyUnits(buffer) {
  const { rows, sku } = onlyTable(buffer, 'stock', 'Planilha do Tiny: não encontrei as colunas Código (SKU) e Estoque físico.'), headers = (rows[0] ?? []).map(headerKey), column = headers.findIndex(title => ['un', 'unidade'].includes(title));
  return new Map(column < 0 ? [] : rows.slice(1).filter(row => !blank(row[sku]) && !blank(row[column])).map(row => [skuKey(row[sku]), String(row[column]).trim().toUpperCase().slice(0, 20)]));
}

// Custo médio por unidade do Tiny. Planilha sem a coluna = null: os custos guardados continuam.
export function parseTinyCosts(buffer) {
  const { rows, sku } = onlyTable(buffer, 'stock', 'Planilha do Tiny: não encontrei as colunas Código (SKU) e Estoque físico.'), column = (rows[0] ?? []).map(headerKey).indexOf('custo medio'), units = parseTinyUnits(buffer);
  return column < 0 ? null : new Map(rows.slice(1).filter(row => !blank(row[sku])).map(row => [skuKey(row[sku]), { cost: validQuantity(row[column]) && row[column] > 0 ? row[column] : null, unit: units.get(skuKey(row[sku])) ?? null }]));
}

// Uma linha por produto; se o SKU se repetir, as quantidades são somadas.
export function parseSales(buffer) {
  const { rows, sku: skuColumn, value, product } = onlyTable(buffer, 'sales', 'Planilha de vendidos: não encontrei as colunas Código (SKU) e Quantidade.');
  const items = new Map(), withoutSku = [];
  for (const [index, row] of rows.entries()) {
    if (!index || row.every(blank)) continue;
    const sku = String(row[skuColumn] ?? '').trim(), quantity = row[value], description = product < 0 ? '' : String(row[product] ?? '').trim();
    // Linha de total no fim do relatório.
    if (!sku && (!description || /^tota(l|is)\b/i.test(description))) continue;
    if (!validQuantity(quantity) || quantity < 0) throw new CatalogError(`Planilha de vendidos, linha ${index + 1}: quantidade inválida. Nada foi alterado.`);
    if (!sku) { withoutSku.push({ sku: '', description, quantity }); continue; }
    const key = skuKey(sku), item = items.get(key) ?? { sku, description, quantity: 0 };
    item.quantity = Math.round((item.quantity + quantity) * 1e8) / 1e8;
    items.set(key, item);
  }
  return { items: [...items.values()], withoutSku };
}

// Aceita os dois arquivos em qualquer ordem: quem diz qual é qual são as colunas, não o campo usado na tela.
export function identifyPcpFiles(files) {
  if (!Array.isArray(files) || files.length !== 2) throw new CatalogError('Envie as duas planilhas: estoque do Tiny e peças vendidas.');
  const found = {};
  for (const file of files) {
    const kinds = [...new Set(readTables(file.buffer).map(table => table.kind))];
    if (kinds.length !== 1) throw new CatalogError(`${file.name}: não reconheci o formato. Esperado o estoque do Tiny (Código (SKU) e Estoque físico) ou o relatório de vendas (Código (SKU) e Quantidade).`);
    if (found[kinds[0]]) throw new CatalogError(kinds[0] === 'stock' ? 'As duas planilhas são de estoque. Falta a de peças vendidas.' : 'As duas planilhas são de peças vendidas. Falta a de estoque do Tiny.');
    found[kinds[0]] = file;
  }
  return found;
}

export async function getLastTinyStockUpdate(scope = 'all') {
  if (!TINY_SCOPES.includes(scope)) throw new CatalogError('Família de sincronização inválida.');
  const last = await withConnection(async client => (await client.query(`SELECT imported_by AS username,imported_at AS "updatedAt",source_name AS "fileName",result->>'salesFileName' AS "salesFileName",item_count AS count,result->>'position' AS position
    FROM public.product_catalog_imports WHERE source_schema='tiny_stock_v1' AND status='completed' AND item_count>0
      AND ($1='all' OR COALESCE(result->>'scope','all') IN ('all',$1)) ORDER BY imported_at DESC,id DESC LIMIT 1`, [scope])).rows[0] || null);
  // `position`: de quando é o saldo; o envio pode ter sido depois.
  return last && { ...last, position: last.position ?? exportedAt(last.fileName, new Date(last.updatedAt)) };
}

// O Tiny põe a hora da exportação no nome do arquivo (necessidade-compra_22-12-2026-17-14-04.xlsx). O físico é daquele momento, não do envio:
// o que ficou pronto entre os dois ainda não está nele. Nome sem data, ou com data futura, vale a hora do envio.
export function exportedAt(fileName, now = new Date()) {
  const [, day, month, year, hour, minute, second] = /(?:^|\D)(\d{2})-(\d{2})-(\d{4})-(\d{2})-(\d{2})-(\d{2})(?!\d)/.exec(String(fileName ?? '')) ?? [];
  const at = year ? new Date(`${year}-${month}-${day}T${hour}:${minute}:${second}-03:00`) : null;
  return at && !Number.isNaN(at.getTime()) && at <= now ? at.toISOString() : null;
}
// Nome sem data: vale a hora informada na tela (a do arquivo no computador, que a pessoa pode corrigir).
function positionOf(fileName, informed, required) {
  const named = exportedAt(fileName);
  if (!named && required && !informed) throw new CatalogError(`${fileName}: o nome não traz a data da exportação. Informe quando a planilha foi exportada.`, 'TINY_EXPORT_TIME', 422);
  if (named || !informed) return named;
  const at = new Date(typeof informed === 'string' ? informed : NaN), time = at.getTime();
  // Folga de 5 minutos para o relógio do computador adiantado.
  if (Number.isNaN(time) || time > Date.now() + 300000 || time < Date.parse('2020-01-01')) throw new CatalogError('Informe a data e a hora em que a planilha foi exportada, sem passar de agora.', 'TINY_EXPORT_TIME');
  return at.toISOString();
}
// Planilha mais antiga que a posição já gravada: volta o saldo no tempo e apaga inventário feito depois (auditoria de 27/12/2026, A5).
function olderSheets({ position, salesPosition, changes, balances, lastSales }) {
  const newer = position ? changes.filter(item => item.fields.includes('physical_quantity') && balances.get(item.productId)?.source_position_at > new Date(position)) : [];
  const stock = newer.length ? { position, until: new Date(Math.max(...newer.map(item => balances.get(item.productId).source_position_at.getTime()))).toISOString(), count: newer.length, skus: newer.slice(0, 5).map(item => item.sku) } : null;
  const previous = lastSales && (lastSales.position ?? exportedAt(lastSales.file, new Date(lastSales.at)));
  const sales = salesPosition && previous && Date.parse(previous) > Date.parse(salesPosition) ? { position: salesPosition, until: previous } : null;
  return stock || sales ? { stock, sales } : null;
}

// Suprimentos recebem sempre físico e vendido (decisão do responsável em 23/12/2026); a seleção por produto vale para hélices, brutos e buchas.
const isSupply = product => !HELICE_LINE_TYPES.includes(product.item_type);
// Material de consumo contado no sistema: o físico é daqui, do Tiny vem só o vendido (decisão do responsável em 29/12/2026).
export const pcpFields = (product, control) => isSupply(product) ? TINY_IMPORT_FIELDS.filter(field => field !== 'physical_quantity' || !control.has(product)) : tinyImportFields(product);
// Suprimento sem mudança não repete no histórico: a leitura usa a última posição gravada, que é a mesma.
const same = (a, b) => a !== null && a !== undefined && b !== null && b !== undefined && Number(a) === Number(b);
const isRepeated = item => !HELICE_LINE_TYPES.includes(item.itemType) && same(item.previous, item.current) && same(item.previousMetrics.expected_outgoing_quantity, item.metrics.expected_outgoing_quantity);

// Sem `sales`, o vendido anterior é preservado; a tela sempre envia as duas planilhas.
export async function syncTinyStock(buffer, { actor, fileName, requestId, preview = false, expectedPlan, scope = 'all', sales = null, salesFileName = null, confirmSalesDrop = false, confirmOlder = false, stockAt = null, salesAt = null, requireExportTime = false, posted = null }) {
  if (!TINY_SCOPES.includes(scope)) throw new CatalogError('Família de sincronização inválida.');
  if (!/^[0-9a-f]{32}$/i.test(String(requestId || ''))) throw new CatalogError('Identificador de sincronização inválido.');
  const stockItems = parseTinyStock(buffer), sold = sales ? parseSales(sales) : null;
  const hash = value => createHash('sha256').update(value).digest('hex');
  const fileChecksum = hash(buffer), salesChecksum = sales ? hash(sales) : null;
  const checksum = hash(requestId + fileChecksum + (salesChecksum ?? '') + (scope === 'all' ? '' : ':' + scope));
  const stockBySku = new Map(stockItems.map(item => [skuKey(item.sku), item]));
  const soldBySku = new Map((sold?.items ?? []).map(item => [skuKey(item.sku), item]));
  const stockName = String(fileName || 'estoque-tiny.xlsx').slice(0, 300), soldName = sales ? String(salesFileName || 'vendas.xls').slice(0, 300) : null;
  const position = positionOf(stockName, stockAt, requireExportTime), salesPosition = soldName ? positionOf(soldName, salesAt, requireExportTime) : null;
  return transaction(async client => {
    await client.query("SELECT pg_advisory_xact_lock(hashtext('tiny-stock-sync'))");
    await client.query('LOCK TABLE public.master_items IN SHARE ROW EXCLUSIVE MODE');
    const previous = (await client.query('SELECT result,imported_by,imported_at,source_name,item_count FROM public.product_catalog_imports WHERE checksum=$1', [checksum])).rows[0];
    if (previous) return { ...previous.result, idempotent: true, lastUpdate: { username: previous.imported_by, updatedAt: previous.imported_at, fileName: previous.source_name, salesFileName: previous.result.salesFileName ?? null, count: previous.item_count } };
    const result = { updated: 0, disabled: 0, inactive: 0, unknown: [], changes: [], disabledItems: [], inactiveItems: [], checksum, fileChecksum, requestId, ...(position ? { position } : {}), ...(salesPosition ? { salesPosition } : {}),
      ...(sales ? { fileName: stockName, salesFileName: soldName, salesChecksum, unknownSales: sold.withoutSku, ignoredSales: [], missingStock: [] } : {}), ...(scope === 'all' ? {} : { scope, outOfScope: 0 }) };
    // Com a planilha de vendidos, todo o cadastro é conferido: quem não vendeu volta a zero.
    const catalog = (await client.query(`SELECT id,primary_sku,primary_sku_normalized,description,version,tiny_import_enabled,source_metadata,status,item_type,family
      FROM public.master_items WHERE $2 OR primary_sku_normalized=ANY($1::text[]) ORDER BY id FOR UPDATE`, [[...stockBySku.keys()], Boolean(sales)])).rows;
    await attachTinyStockMetrics(client, catalog);
    const control = await readControl(client);
    const bySku = new Map(catalog.map(product => [product.primary_sku_normalized, product]));
    const balances = new Map((await client.query('SELECT product_id,physical_quantity,version,source_position_at FROM public.product_stock_balances WHERE product_id=ANY($1::uuid[]) ORDER BY product_id FOR UPDATE', [catalog.map(product => product.id)])).rows.map(row => [row.product_id, row]));
    for (const key of new Set([...stockBySku.keys(), ...soldBySku.keys(), ...(sales ? bySku.keys() : [])])) {
      const stock = stockBySku.get(key), sale = soldBySku.get(key), product = bySku.get(key), listed = Boolean(stock || sale);
      if (!product) {
        if (stock) result.unknown.push(stock.sku);
        if (sale) result.unknownSales.push({ sku: sale.sku, description: sale.description, quantity: sale.quantity });
        continue;
      }
      if (!productInTinyScope(product, scope)) { if (listed) result.outOfScope++; continue; }
      const detail = { sku: stock?.sku ?? sale?.sku ?? product.primary_sku, description: product.description, ...(sale ? { quantity: sale.quantity } : {}) };
      const ignoreSale = reason => { if (sale) result.ignoredSales.push({ ...detail, reason }); };
      if (product.status !== 'active') { ignoreSale('Produto inativo'); if (listed) { result.inactive++; result.inactiveItems.push(detail); } continue; }
      const allowed = pcpFields(product, control);
      if (stock && isSupply(product) && control.has(product)) result.internal = (result.internal ?? 0) + 1;
      if (!allowed.includes('expected_outgoing_quantity')) ignoreSale('Peças vendidas desmarcadas no cadastro do produto');
      const fields = allowed.filter(field => field === 'physical_quantity' ? Boolean(stock) : Boolean(sales));
      if (!fields.length) {
        if (listed) { result.disabled++; result.disabledItems.push(detail); }
        else if (allowed.length) result.missingStock?.push(detail);
        continue;
      }
      if (!stock && allowed.includes('physical_quantity')) result.missingStock.push(detail);
      const previousMetrics = Object.fromEntries(TINY_STOCK_METRICS.map(([metric]) => [metric, product[metric] ?? null]));
      const metrics = { ...previousMetrics, period_outgoing_rule: product.period_outgoing_rule ?? null };
      if (fields.includes('expected_outgoing_quantity')) metrics.expected_outgoing_quantity = sale?.quantity ?? 0;
      // Fora das duas planilhas: só interessa se havia vendido a zerar.
      if (!listed && !Number(previousMetrics.expected_outgoing_quantity ?? 0)) continue;
      const old = balances.get(product.id);
      result.changes.push({ productId: product.id, sku: detail.sku, description: product.description, itemType: product.item_type, productVersion: product.version, stockVersion: old?.version ?? null,
        previous: old?.physical_quantity ?? null, current: fields.includes('physical_quantity') ? stock.quantity : (old?.physical_quantity ?? null), fields, previousMetrics, metrics });
      result.updated++;
    }
    // Média dos suprimentos: grava junto com o estoque; sem média no arquivo, a última continua valendo.
    let averages = null, units = null, costs = null;
    if (sales && scope === 'all') {
      const parsed = parseTinyAverages(buffer);
      const supplies = catalog.filter(product => product.status === 'active' && isSupply(product)), byUnit = parseTinyUnits(buffer);
      units = Object.fromEntries(supplies.filter(product => byUnit.has(product.primary_sku_normalized)).map(product => [product.primary_sku, byUnit.get(product.primary_sku_normalized)]));
      averages = parsed && Object.fromEntries(supplies.filter(product => parsed.has(product.primary_sku_normalized))
        .map(product => [product.primary_sku, parsed.get(product.primary_sku_normalized)]));
      const parsedCosts = parseTinyCosts(buffer);
      costs = parsedCosts && new Map([...parsedCosts].filter(([sku]) => bySku.get(sku)?.status === 'active'));
      result.supplyAverages = averages ? Object.keys(averages).length : null;
    }
    const at = position ?? new Date().toISOString(), physical = result.changes.filter(item => item.fields.includes('physical_quantity'));
    const lastSales = salesPosition ? (await client.query(`SELECT result->>'salesPosition' AS position,result->>'salesFileName' AS file,imported_at AS at FROM public.product_catalog_imports
      WHERE source_schema='tiny_stock_v1' AND status='completed' AND item_count>0 AND result->>'salesFileName' IS NOT NULL ORDER BY imported_at DESC,id DESC LIMIT 1`)).rows[0] : null;
    const older = olderSheets({ position, salesPosition, changes: result.changes, balances, lastSales });
    if (older) result.older = older;
    const posting = await readPosting(client, physical.map(item => ({ productId: item.productId, sku: bySku.get(skuKey(item.sku)).primary_sku, description: item.description, itemType: item.itemType, from: balances.get(item.productId)?.source_position_at ?? null, to: at })));
    if (posting.rows.length) result.posting = posting.rows;
    const entering = new Map();
    for (const row of posting.rows) entering.set(row.product_id, (entering.get(row.product_id) ?? 0) + row.quantity);
    const drop = sales ? salesDrop(result.changes, entering) : null;
    if (drop) result.salesDrop = drop;
    result.planChecksum = hash(JSON.stringify(result));
    if (preview) return { ...result, preview: true };
    if (expectedPlan && expectedPlan !== result.planChecksum) throw new CatalogError('Os cadastros ou saldos mudaram. Analise a planilha novamente antes de confirmar.', 'TINY_PREVIEW_STALE', 409);
    if (older && confirmOlder !== true) throw new CatalogError('A planilha é mais antiga que o saldo já gravado. Confira e marque a confirmação antes de gravar.', 'OLDER_SHEET_CONFIRM', 422);
    if (posting.rows.some(row => typeof posted?.[row.key] !== 'boolean')) throw new CatalogError('Informe se as peças prontas e os recebidos já foram lançados no Tiny.', 'TINY_POSTING_REQUIRED', 422);
    if (drop && confirmSalesDrop !== true) throw new CatalogError('A planilha de vendidos parece incompleta. Confira e marque a confirmação antes de gravar.', 'SALES_DROP_CONFIRM', 422);
    if (drop) result.salesDropConfirmed = true;
    if (older) result.olderConfirmed = true;
    if (posting.rows.length) result.posting = posting.rows.map(row => ({ ...row, in_tiny: posted[row.key] }));
    result.position = at;
    if (physical.length) {
      await client.query(`INSERT INTO public.product_stock_balances(product_id,physical_quantity,stock_authority,source_position_at,updated_by) SELECT id,quantity,'tiny_import',$4::timestamptz,$3 FROM unnest($1::uuid[],$2::numeric[]) AS line(id,quantity) ON CONFLICT(product_id) DO UPDATE SET physical_quantity=EXCLUDED.physical_quantity,stock_authority='tiny_import',source_position_at=EXCLUDED.source_position_at,version=product_stock_balances.version+1,updated_at=clock_timestamp(),updated_by=EXCLUDED.updated_by`, [physical.map(item => item.productId), physical.map(item => item.current), actor, at]);
    }
    const kept = posting.rows.filter(row => posted[row.key] === false).map(row => row.key);
    if (kept.length) await keepOutsideTiny(client, posting, kept, at, actor);
    const saved = await client.query(`INSERT INTO public.product_catalog_imports(checksum,source_name,source_schema,status,item_count,bom_line_count,active_bom_line_count,pending_bom_line_count,imported_by,result) VALUES($1,$2,'tiny_stock_v1','completed',$3,0,0,0,$4,$5::jsonb) RETURNING imported_at`, [checksum, stockName, result.updated, actor, JSON.stringify({ ...result, changes: result.changes.filter(item => !isRepeated(item)) })]);
    if (averages && Object.keys(averages).length) await saveSupplyAverages(client, averages, { fileName: stockName }, actor);
    if (units && Object.keys(units).length) await saveSupplyUnits(client, units, actor);
    if (costs?.size) await saveCosts(client, costs, { fileName: stockName }, actor);
    if (sales && scope === 'all') await recordPosition(client, tinyPosition(buffer), { fileName: stockName, at }, actor);
    if (result.updated > 0) result.lastUpdate = { username: actor, updatedAt: saved.rows[0].imported_at, fileName: stockName, salesFileName: soldName, count: result.updated, position: at };
    return result;
  });
}
