import { transaction, withConnection } from './database.js';
import { CatalogError, getProduct, requireActiveProduct } from './product-catalog.js';
import { createHash } from 'node:crypto';
import { HELICE_ORDER_PREFIX, readHeliceOrders, recordHeliceOrder } from './helice-order-store.js';
import { attachTinyStockMetrics } from './tiny-stock-metrics.js';
import { COVERAGE_DEFAULTS, calculateHeliceCoverage, rankHeliceCoverage } from './helice-coverage.js';
import { averageReview } from './average-review.js';
import { followHelices, readSkuNames } from './sku-links.js';
import { HELICE_FIRST_STAGE, standardRouting } from './production-stages.js';
import { AVERAGE_SOURCE_KEY, averageWindow, correctedAverage, readSalesHistory } from './sales-history.js';

const SETTINGS_KEY = 'hrn_helice_coverage_v1';
export function validateCoverageParameters(input) {
  const result = {};
  for (const key of Object.keys(COVERAGE_DEFAULTS)) {
    const value = input?.[key];
    if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0 || value > (key === 'averageFactor' ? 100 : 120))
      throw new CatalogError('Parâmetros inválidos. Meses: maior que zero até 120; fator da média: maior que zero até 100.');
    result[key] = value;
  }
  return result;
}

async function readSettings(client) {
  const row = (await client.query('SELECT value,version,updated_at FROM public.app_state WHERE key=$1', [SETTINGS_KEY])).rows[0];
  if (!row) return { parameters: { ...COVERAGE_DEFAULTS }, version: 0, updatedAt: null, updatedBy: null };
  const value = typeof row.value === 'string' ? JSON.parse(row.value) : row.value;
  return { parameters: validateCoverageParameters(value.parameters), version: Number(row.version), updatedAt: row.updated_at, updatedBy: value.updatedBy };
}

export async function saveCoverageParameters(input, actor) {
  const parameters = validateCoverageParameters(input?.parameters), expected = input?.version;
  if (!Number.isInteger(expected) || expected < 0) throw new CatalogError('Versão dos parâmetros inválida.');
  return transaction(async client => {
    const value = JSON.stringify({ parameters, updatedBy: actor });
    const changed = expected === 0
      ? await client.query('INSERT INTO public.app_state(key,value,version,updated_at) VALUES($1,$2,1,clock_timestamp()) ON CONFLICT(key) DO NOTHING RETURNING version', [SETTINGS_KEY, value])
      : await client.query('UPDATE public.app_state SET value=$2,version=version+1,updated_at=clock_timestamp() WHERE key=$1 AND version=$3 RETURNING version', [SETTINGS_KEY, value, expected]);
    if (!changed.rowCount) throw new CatalogError('Os parâmetros foram alterados por outro usuário. Recarregue a análise antes de salvar.', 'COVERAGE_VERSION_CONFLICT', 409);
    await client.query('INSERT INTO public.audit_log(state_key,action,version,payload,actor,created_at) VALUES($1,$2,$3,$4,$5,clock_timestamp())', [SETTINGS_KEY, 'UPSERT', changed.rows[0].version, value, actor]);
    return readSettings(client);
  });
}

// Fonte da média de venda das hélices (pedido do responsável em 21/12/2026: usar a planilha por ~3 meses,
// enquanto o Tiny está desatualizado). "planilha" = média da aba Cobertura carregada na Análise de Brutos;
// estoque físico e vendido continuam do Tiny. Vale para análise, quadro, brutos, buchas e sugestão de OP.
// "vendas" = média corrigida das vendas mês a mês (31/12/2026, server/sales-history.js); passa a valer quando elas são enviadas.
const PLANILHA_KEY = 'hrn_bruto_planilha_v1';
async function readAverageSource(client) {
  const row = (await client.query('SELECT value,version FROM public.app_state WHERE key=$1', [AVERAGE_SOURCE_KEY])).rows[0];
  const planilha = (await client.query('SELECT value FROM public.app_state WHERE key=$1', [PLANILHA_KEY])).rows[0];
  const sheet = planilha ? JSON.parse(planilha.value) : null;
  // Sem escolha salva: planilha quando as médias da planilha estão carregadas (pedido de 21/12/2026), senão Tiny.
  const value = row ? JSON.parse(row.value) : { source: sheet ? 'planilha' : 'tiny' };
  // A revisão conta da última carga da planilha ou da última vez que alguém confirmou a fonte.
  const history = await readSalesHistory(client), source = value.source === 'vendas' && history ? 'vendas' : value.source === 'tiny' || !sheet ? 'tiny' : 'planilha';
  const loaded = source === 'vendas' ? history : source === 'planilha' ? sheet : null, { reviewAt, overdue } = averageReview(loaded ? [value.changedAt, loaded.imported_at] : []);
  return { source, changedAt: value.changedAt ?? null, changedBy: value.changedBy ?? null, reviewAt, overdue,
    version: row ? Number(row.version) : 0, loaded, vendas: history ? { fileName: history.file_name, importedAt: history.imported_at, window: averageWindow(history).map(at => history.months[at]), rush: history.months.filter((_, at) => history.uses[at] === 'antecipada') } : null,
    planilha: sheet ? { fileName: sheet.file_name, importedAt: sheet.imported_at, helices: sheet.helices?.length ?? 0 } : null };
}
// Substitui a média do Tiny pela da planilha nas hélices que estão na aba Cobertura (as demais seguem com o Tiny).
// Nas vendas mês a mês vale para todas: hélice fora do arquivo não vendeu no período, média zero.
async function applyAverageSource(client, items) {
  const setting = await readAverageSource(client);
  for (const item of items) item.average_source = 'tiny';
  if (!setting.loaded) return setting;
  const normalize = value => String(value ?? '').trim().replace(/[a-z]/g, letter => letter.toUpperCase());
  const { source, loaded } = setting, listed = source === 'vendas' ? Object.entries(loaded.items).map(([sku, values]) => ({ sku, monthly: correctedAverage(values, loaded) })) : loaded.helices ?? [];
  const bySku = new Map(followHelices(await readSkuNames(client, listed.map(entry => entry.sku)), listed).filter(entry => entry.monthly !== null && entry.monthly !== undefined).map(entry => [normalize(entry.sku), entry.monthly]));
  for (const item of items) {
    const monthly = bySku.get(normalize(item.primary_sku)) ?? (source === 'vendas' ? 0 : undefined);
    if (monthly === undefined) continue;
    item.tiny_monthly_average = item.monthly_average ?? null;
    item.monthly_average = monthly;
    item.average_source = source;
  }
  return setting;
}
export async function saveAverageSource(input, actor) {
  const source = input?.source, expected = input?.version;
  if (!['tiny', 'planilha', 'vendas'].includes(source)) throw new CatalogError('Fonte da média inválida.');
  if (!Number.isInteger(expected) || expected < 0) throw new CatalogError('Versão inválida.');
  if (typeof actor !== 'string' || !actor.trim() || actor.length > 100) throw new CatalogError('Usuário inválido.');
  return transaction(async client => {
    const current = await readAverageSource(client);
    if (source === 'vendas' && !current.vendas) throw new CatalogError('Envie as vendas mês a mês antes (Análise de Produção → Hélices → Mais ações).', 'AVERAGE_SALES_MISSING', 409);
    if (source === 'planilha' && !current.planilha) throw new CatalogError('Carregue as médias da planilha antes (Análise de Produção → Brutos → Atualizar médias pela planilha).', 'AVERAGE_PLANILHA_MISSING', 409);
    const value = JSON.stringify({ source, changedAt: new Date().toISOString(), changedBy: actor });
    const changed = expected === 0
      ? await client.query('INSERT INTO public.app_state(key,value,version,updated_at) VALUES($1,$2,1,clock_timestamp()) ON CONFLICT(key) DO NOTHING RETURNING version', [AVERAGE_SOURCE_KEY, value])
      : await client.query('UPDATE public.app_state SET value=$2,version=version+1,updated_at=clock_timestamp() WHERE key=$1 AND version=$3 RETURNING version', [AVERAGE_SOURCE_KEY, value, expected]);
    if (!changed.rowCount) throw new CatalogError('A fonte da média foi alterada por outro usuário. Recarregue a análise.', 'AVERAGE_SOURCE_CONFLICT', 409);
    await client.query('INSERT INTO public.audit_log(state_key,action,version,payload,actor,created_at) VALUES($1,$2,$3,$4,$5,clock_timestamp())', [AVERAGE_SOURCE_KEY, 'AVERAGE_SOURCE', changed.rows[0].version, value, actor]);
    const { loaded: _loaded, ...result } = await readAverageSource(client);
    return result;
  });
}

export async function getHeliceAnalysis() {
  return withConnection(async client => {
    const settings = await readSettings(client);
    // Tipo cadastrado define a família da análise; não inferir pelo prefixo do SKU.
    const items = (await client.query(`SELECT i.*,s.physical_quantity,s.stock_authority,
      COALESCE((SELECT jsonb_agg(jsonb_build_object('id',child.id,'sku',child.primary_sku) ORDER BY child.primary_sku)
        FROM public.product_bom_lines b JOIN public.master_items child ON child.id=b.child_product_id
        WHERE b.parent_product_id=i.id AND child.item_type='Hélice bruta'),'[]'::jsonb) AS raw_products
      FROM public.master_items i LEFT JOIN public.product_stock_balances s ON s.product_id=i.id
      WHERE i.status='active' AND i.item_type='Hélice usinada' ORDER BY i.primary_sku_normalized,i.id`)).rows;
    await attachTinyStockMetrics(client, items);
    const { loaded: _loaded, ...averageSource } = await applyAverageSource(client, items);
    return { ...settings, averageSource, ordersAvailable: true, items: rankHeliceCoverage(items.map(item => calculateHeliceCoverage(item, settings.parameters))) };
  });
}

export async function getHeliceStructure(productId) {
  const detail = await getProduct(productId);
  if (detail.product.item_type !== 'Hélice usinada' || detail.product.status !== 'active')
    throw new CatalogError('A análise exige uma hélice usinada ativa.', 'ANALYSIS_PRODUCT_INVALID', 404);
  const ids = new Set([detail.product.id]);
  const collect = nodes => { for (const node of nodes) { ids.add(node.child_product_id); collect(node.children); } };
  collect(detail.bomTree);
  return withConnection(async client => {
    const products = (await client.query(`SELECT i.id,i.primary_sku,i.description,i.item_type,i.status,i.unit,s.physical_quantity,s.stock_authority,s.source_position_at
      FROM public.master_items i LEFT JOIN public.product_stock_balances s ON s.product_id=i.id WHERE i.id=ANY($1::uuid[])`, [[...ids]])).rows;
    await attachTinyStockMetrics(client, products);
    const routing = (await client.query(`SELECT r.product_id,r.sequence,p.code,p.name FROM public.product_routing_steps r
      JOIN public.production_steps p ON p.id=r.production_step_id WHERE r.product_id=ANY($1::uuid[]) ORDER BY r.product_id,r.sequence`, [[...ids]])).rows;
    const byId = new Map(products.map(product => [product.id, { ...product, orders_available: true,
      routing: routing.filter(step => step.product_id === product.id) }]));
    const enrich = nodes => nodes.map(node => ({ ...node, item: byId.get(node.child_product_id), children: enrich(node.children) }));
    return { product: byId.get(detail.product.id), bomTree: enrich(detail.bomTree), ordersAvailable: true };
  });
}

function orderQuantity(value){
  if(typeof value!=='number'||!Number.isSafeInteger(value)||value<=0||value>1e9)throw new CatalogError('Informe uma quantidade inteira de peças entre 1 e 1 bilhão.');
  return value;
}
const loadOrderPlan=async(client,productId,quantity)=>(await loadOrderPlans(client,[{productId,quantity}]))[0];
// Um plano por hélice. Em `issues`, a falta de saldo considera só a própria hélice; `blocks` são pendências de cadastro.
async function loadOrderPlans(client,lines){
  for(const line of lines)await requireActiveProduct(client,line.productId);
  const ids=lines.map(line=>String(line.productId).toLowerCase());
  const found=new Map((await client.query('SELECT * FROM public.master_items WHERE id=ANY($1::uuid[])',[ids])).rows.map(product=>[product.id,product]));
  const products=ids.map(id=>found.get(id));
  if(products.some(product=>product.item_type!=='Hélice usinada'))throw new CatalogError('Somente hélices usinadas podem abrir esta OP.');
  await attachTinyStockMetrics(client,products);
  await applyAverageSource(client,products);
  const settings=await readSettings(client);
  const allRaws=(await client.query(`SELECT line.parent_id,child.id,child.primary_sku,child.unit,child.status,
    bool_and(b.link_status='active' AND b.quantity>0 AND b.unit=child.unit) AS valid_bom,
    SUM(b.quantity)*line.pieces AS required,s.physical_quantity AS available,s.physical_quantity>=SUM(b.quantity)*line.pieces AS sufficient,
    GREATEST(SUM(b.quantity)*line.pieces-s.physical_quantity,0) AS shortfall,s.version AS stock_version,s.stock_authority,
    child.source_metadata,child.tiny_import_enabled
    FROM unnest($1::uuid[],$2::numeric[]) AS line(parent_id,pieces) JOIN public.product_bom_lines b ON b.parent_product_id=line.parent_id
    JOIN public.master_items child ON child.id=b.child_product_id
    LEFT JOIN public.product_stock_balances s ON s.product_id=child.id
    WHERE child.item_type='Hélice bruta'
    GROUP BY line.parent_id,line.pieces,child.id,s.physical_quantity,s.version,s.stock_authority ORDER BY child.id`,[ids,lines.map(line=>line.quantity)])).rows;
  return products.map((product,index)=>orderPlan(product,lines[index].quantity,
    allRaws.filter(raw=>raw.parent_id===product.id).map(({parent_id,...raw})=>raw),settings));
}
function orderPlan(product,quantity,raws,settings){
  const analysis=calculateHeliceCoverage(product,settings.parameters),blocks=[],shortages=[];
  if(!raws.length)blocks.push('Nenhum bruto vinculado diretamente na BOM. Cadastre o bruto antes de abrir a OP.');
  for(const raw of raws){
    if(raw.status!=='active')blocks.push(`${raw.primary_sku}: bruto inativo.`);
    if(!raw.valid_bom||raw.required==null)blocks.push(`${raw.primary_sku}: quantidade, unidade ou vínculo da BOM pendente/inválido.`);
    const fields=raw.source_metadata?.tinyImportFields;
    if(raw.stock_authority!=='erp'||(Array.isArray(fields)?fields.includes('physical_quantity'):raw.tiny_import_enabled))blocks.push(`${raw.primary_sku}: físico controlado por Tiny. Configure o bruto para controle interno antes de consumir.`);
    if(raw.available==null)blocks.push(`${raw.primary_sku}: estoque físico não informado.`);
    else if(raw.required!=null&&!raw.sufficient)shortages.push(`${raw.primary_sku}: necessário ${raw.required} ${raw.unit}; saldo ${raw.available} ${raw.unit}; falta ${raw.shortfall} ${raw.unit}.`);
  }
  const token=createHash('sha256').update(JSON.stringify({productVersion:product.version,settingsVersion:settings.version,quantity,physical:product.physical_quantity,sold:product.expected_outgoing_quantity,average:product.monthly_average,production:product.incoming_quantity,awaiting:product.awaiting_tiny_quantity,raws})).digest('hex');
  const issues=[...blocks,...shortages];
  return {product,quantity,raws,blocks,issues,canOpen:!issues.length,planToken:token,suggestedQuantity:analysis.suggested_op};
}
export async function previewHeliceOrder(productId,quantity){
  orderQuantity(quantity);return withConnection(client=>loadOrderPlan(client,productId,quantity));
}
export async function openHeliceOrder(productId,input,actor){
  if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(String(productId)))throw new CatalogError('Produto inválido.');
  productId=productId.toLowerCase();
  const quantity=orderQuantity(input?.quantity),requestId=String(input?.requestId||'');
  if(!/^[a-f0-9]{32}$/.test(requestId)||!/^[a-f0-9]{64}$/.test(String(input?.expectedPlan||'')))throw new CatalogError('Confira a disponibilidade do bruto antes de confirmar.');
  if(typeof actor!=='string'||!actor.trim()||actor.length>100)throw new CatalogError('Usuário inválido.');
  return transaction(async client=>{
    await client.query("SELECT pg_advisory_xact_lock(hashtext('helice-orders-v1'))");
    const previous=(await client.query('SELECT value FROM public.app_state WHERE key=$1',[HELICE_ORDER_PREFIX+requestId])).rows[0];
    if(previous){const order=JSON.parse(previous.value);if(order.product_id!==productId||order.quantity!==quantity||order.created_by!==actor)throw new CatalogError('Identificador de abertura já usado com outros dados.','OP_REQUEST_CONFLICT',409);return {order,idempotent:true};}
    await client.query('LOCK TABLE public.master_items IN SHARE ROW EXCLUSIVE MODE');
    await client.query('LOCK TABLE public.product_bom_lines IN SHARE MODE');
    await client.query('LOCK TABLE public.product_routing_steps IN SHARE MODE');
    // Ordem estável de bloqueios evita consumo concorrente do mesmo saldo.
    await client.query(`SELECT s.product_id FROM public.product_stock_balances s WHERE s.product_id IN
      (SELECT child_product_id FROM public.product_bom_lines WHERE parent_product_id=$1) ORDER BY s.product_id FOR UPDATE`,[productId]);
    const plan=await loadOrderPlan(client,productId,quantity);
    if(plan.planToken!==input.expectedPlan)throw new CatalogError('Os saldos, a BOM ou os parâmetros mudaram. Confira novamente antes de abrir.','OP_PREVIEW_STALE',409);
    if(!plan.canOpen)throw new CatalogError(plan.issues.join(' '),'RAW_STOCK_UNAVAILABLE',409);
    const order=await consumeAndRecord(client,plan,{requestId},actor);
    return {order,idempotent:false};
  });
}
// Baixa os brutos e registra a OP. No lote, `balances` guarda o saldo deixado pela OP anterior do mesmo bruto.
async function consumeAndRecord(client,plan,{requestId,batch,balances=new Map()},actor){
  const {quantity}=plan,productId=plan.product.id,consumption=[];
  for(const raw of plan.raws){
    const before=balances.get(raw.id)??{physical_quantity:raw.available,version:raw.stock_version};
    const changed=await client.query(`UPDATE public.product_stock_balances SET physical_quantity=physical_quantity-$2::numeric,
      version=version+1,updated_at=clock_timestamp(),source_position_at=clock_timestamp(),updated_by=$3 WHERE product_id=$1 AND version=$4 AND stock_authority='erp' AND physical_quantity>=$2::numeric RETURNING physical_quantity,version`,[raw.id,raw.required,actor,before.version]);
    if(!changed.rowCount)throw new CatalogError('O saldo do bruto mudou. Confira novamente.','RAW_STOCK_CONFLICT',409);
    balances.set(raw.id,changed.rows[0]);
    consumption.push({product_id:raw.id,sku:raw.primary_sku,quantity:raw.required,unit:raw.unit,previous:before.physical_quantity,current:changed.rows[0].physical_quantity,previous_version:before.version,current_version:changed.rows[0].version});
  }
  const catalogRouting=(await client.query(`SELECT r.id,r.sequence,r.instructions,p.code,p.name FROM public.product_routing_steps r JOIN public.production_steps p ON p.id=r.production_step_id WHERE r.product_id=$1 ORDER BY r.sequence`,[productId])).rows;
  // Sem roteiro no cadastro: roteiro padrão do PCP. O bruto já saiu do estoque, então o lote começa na usinagem.
  const routing=catalogRouting.length?catalogRouting:standardRouting();
  const startStage=catalogRouting.length?0:HELICE_FIRST_STAGE-1;
  return recordHeliceOrder(client,{requestId,product:plan.product,quantity,routing,consumption,suggestedQuantity:plan.suggestedQuantity,startStage,batch},actor);
}

// Várias OPs de uma vez (22/12/2026): o consumo é somado por bruto e tudo entra junto, ou nada entra.
const ORDER_UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
function batchLines(input){
  if(!Array.isArray(input)||!input.length)throw new CatalogError('Informe a quantidade de ao menos uma hélice.');
  if(input.length>500)throw new CatalogError('Abra no máximo 500 OPs por vez.');
  const lines=input.map(line=>{
    if(!ORDER_UUID.test(String(line?.productId)))throw new CatalogError('Produto inválido.');
    return {productId:line.productId.toLowerCase(),quantity:orderQuantity(line.quantity)};
  });
  if(new Set(lines.map(line=>line.productId)).size!==lines.length)throw new CatalogError('A mesma hélice foi informada mais de uma vez.');
  return lines;
}
async function loadBatchPlan(client,lines){
  const plans=await loadOrderPlans(client,lines),raws=new Map(),round=value=>Math.round(value*1e8)/1e8;
  const issues=plans.flatMap(plan=>plan.blocks.map(issue=>plan.product.primary_sku+': '+issue));
  for(const plan of plans)for(const raw of plan.raws){
    if(raw.available==null||raw.required==null)continue;
    const total=raws.get(raw.id)??{id:raw.id,sku:raw.primary_sku,unit:raw.unit,available:Number(raw.available),required:0,helices:[]};
    total.required=round(total.required+Number(raw.required));total.helices.push(plan.product.primary_sku);raws.set(raw.id,total);
  }
  for(const raw of raws.values())if(raw.required>raw.available)
    issues.push(`${raw.sku}: necessário ${raw.required} ${raw.unit} para ${raw.helices.join(', ')}; saldo ${raw.available}; falta ${round(raw.required-raw.available)}.`);
  const planToken=createHash('sha256').update(JSON.stringify(plans.map(plan=>[plan.product.id,plan.planToken]))).digest('hex');
  return {plans,raws:[...raws.values()],issues,canOpen:!issues.length,planToken};
}
export async function previewHeliceOrders(input){
  const lines=batchLines(input?.lines);
  const {plans,...plan}=await withConnection(client=>loadBatchPlan(client,lines));
  return {...plan,count:plans.length,pieces:lines.reduce((sum,line)=>sum+line.quantity,0)};
}
export async function openHeliceOrders(input,actor){
  const lines=batchLines(input?.lines),requestId=String(input?.requestId||''),expectedPlan=String(input?.expectedPlan||'');
  if(!/^[a-f0-9]{32}$/.test(requestId)||!/^[a-f0-9]{64}$/.test(expectedPlan))throw new CatalogError('Confira a disponibilidade dos brutos antes de confirmar.');
  if(typeof actor!=='string'||!actor.trim()||actor.length>100)throw new CatalogError('Usuário inválido.');
  return transaction(async client=>{
    await client.query("SELECT pg_advisory_xact_lock(hashtext('helice-orders-v1'))");
    const previous=(await client.query("SELECT value FROM public.app_state WHERE key LIKE $1 AND value::jsonb->'batch'->>'id'=$2",[HELICE_ORDER_PREFIX+'%',requestId])).rows.map(row=>JSON.parse(row.value));
    if(previous.length){
      if(previous.some(order=>order.batch.plan!==expectedPlan||order.created_by!==actor))throw new CatalogError('Identificador de abertura já usado com outros dados.','OP_REQUEST_CONFLICT',409);
      return {orders:previous.sort((a,b)=>a.number.localeCompare(b.number)),idempotent:true};
    }
    await client.query('LOCK TABLE public.master_items IN SHARE ROW EXCLUSIVE MODE');
    await client.query('LOCK TABLE public.product_bom_lines IN SHARE MODE');
    await client.query('LOCK TABLE public.product_routing_steps IN SHARE MODE');
    await client.query(`SELECT s.product_id FROM public.product_stock_balances s WHERE s.product_id IN
      (SELECT child_product_id FROM public.product_bom_lines WHERE parent_product_id=ANY($1::uuid[])) ORDER BY s.product_id FOR UPDATE`,[lines.map(line=>line.productId)]);
    const plan=await loadBatchPlan(client,lines);
    if(plan.planToken!==expectedPlan)throw new CatalogError('Os saldos, a BOM ou os parâmetros mudaram. Confira novamente antes de abrir.','OP_PREVIEW_STALE',409);
    if(!plan.canOpen)throw new CatalogError(plan.issues.join(' '),'RAW_STOCK_UNAVAILABLE',409);
    const orders=[],balances=new Map(),batch={id:requestId,plan:expectedPlan};
    for(const item of plan.plans){
      const id=createHash('sha256').update(requestId+':'+item.product.id).digest('hex').slice(0,32);
      orders.push(await consumeAndRecord(client,item,{requestId:id,batch,balances},actor));
    }
    return {orders,idempotent:false};
  });
}
// Cobertura e OPs em aberto de uma hélice, com a mesma média e os mesmos parâmetros da análise.
export async function readHeliceCoverage(client, productId) {
  const items = (await client.query('SELECT * FROM public.master_items WHERE id=$1', [productId])).rows;
  await attachTinyStockMetrics(client, items);
  await applyAverageSource(client, items);
  if (!items.length) return null;
  const { parameters } = await readSettings(client);
  return { ...calculateHeliceCoverage(items[0], parameters), parameters };
}
// Tela Colocar OP: sugestão de cada hélice, com o saldo do bruto e o consumo por peça.
export async function getHeliceOrderSuggestions(){
  const analysis=await getHeliceAnalysis();
  const plans=analysis.items.length?await withConnection(client=>loadOrderPlans(client,analysis.items.map(item=>({productId:item.id,quantity:1})))):[];
  return {parameters:analysis.parameters,items:analysis.items.map((item,index)=>({
    id:item.id,sku:item.primary_sku,description:item.description,priority:item.general_priority,incoming_quantity:item.incoming_quantity,
    stock_one_quantity:item.stock_one_quantity,open_orders:(item.open_orders??[]).map(order=>({number:order.number,status:order.status})),
    virtual_quantity:item.virtual_quantity,monthly_average:item.monthly_average,coverage_months:item.coverage_months,suggested_op:item.suggested_op,production_months:item.production_months,
    raws:plans[index].raws.map(raw=>({id:raw.id,sku:raw.primary_sku,per_piece:raw.required==null?null:Number(raw.required),available:raw.available==null?null:Number(raw.available)})),
    issue:plans[index].blocks.join(' ')||null}))};
}
export async function listHeliceOrders(){return withConnection(client=>readHeliceOrders(client));}
