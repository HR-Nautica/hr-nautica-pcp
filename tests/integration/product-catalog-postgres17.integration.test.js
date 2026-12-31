import assert from "node:assert/strict";
import test, { after, before, beforeEach } from "node:test";
import pg from "pg";
import path from "node:path";
import { migrate } from "../../scripts/db/migration-runner.js";
import { closeDatabase } from "../../server/database.js";
import { createProduct, updateProduct } from "../../server/product-catalog.js";
import { exportStockInventory, importStockInventory } from '../../server/stock-inventory.js';
import { executeHeliceOrder } from '../../server/helice-order-execution.js';
import { addRoutingStep, saveStep } from '../../server/product-catalog.js';

const connectionString = process.env.MIGRATIONS_TEST_DATABASE_URL;
if (!connectionString) throw new Error("MIGRATIONS_TEST_DATABASE_URL obrigatoria.");
const { Client } = pg;
const directory = path.resolve("database", "migrations");
let admin;
const connect = async () => { const client = new Client({ connectionString }); await client.connect(); return client; };
async function reset() {
  await admin.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
  const client = await connect();
  await migrate({ client, directory, operator: "product-catalog.test" });
  await client.end();
}

before(async () => { admin = await connect(); });
beforeEach(reset);
after(async () => { await closeDatabase(); await admin.end(); });

import {getHeliceAnalysis,getHeliceStructure,saveCoverageParameters,previewHeliceOrder,openHeliceOrder,previewHeliceOrders,openHeliceOrders,getHeliceOrderSuggestions,listHeliceOrders} from '../../server/helice-analysis.js';
import {addBomLine} from '../../server/product-catalog.js';

// Média e saídas do período não são mais importadas: a posição anterior fica no último snapshot.
async function seedMetrics(productId,metrics){
  await admin.query(`INSERT INTO public.product_catalog_imports(checksum,source_name,source_schema,status,item_count,bom_line_count,active_bom_line_count,pending_bom_line_count,imported_by,imported_at,result)
    VALUES(md5(random()::text)||md5(random()::text),'antigo.xlsx','tiny_stock_v1','completed',0,0,0,0,'test',clock_timestamp()-interval '1 day',$1::jsonb)`,[JSON.stringify({changes:[{productId,metrics}]})]);
}
function salesWorkbook(rows){const book=XLSX.utils.book_new();XLSX.utils.book_append_sheet(book,XLSX.utils.aoa_to_sheet([['Produto','Código (SKU)','Quantidade','Valor','Frete','Total',null],...rows.map(([sku,quantity])=>['Produto '+sku,sku,quantity,1,0,1,null]),[null,null,null,null,null,null,null]]),'Vendas');return XLSX.write(book,{type:'buffer',bookType:'biff8'});}
async function orderFixture(rawSku='BR'){
  const product=await createProduct({sku:'HE',description:'Hélice teste',itemType:'Hélice usinada',family:'helices',unit:'UN',tinyImportFields:['physical_quantity','expected_outgoing_quantity','monthly_average']},'test');
  const raw=await createProduct({sku:rawSku,description:'Bruto teste',itemType:'Hélice bruta',family:'brutos',unit:'UN'},'test');
  const bushing=await createProduct({sku:'BU',description:'Bucha teste',itemType:'Bucha',family:'buchas',unit:'UN'},'test');
  await addBomLine(product.id,{childProductId:raw.id,quantity:2,unit:'UN'},'test');
  await addBomLine(product.id,{childProductId:bushing.id,quantity:1,unit:'UN'},'test');
  await admin.query('UPDATE public.product_stock_balances SET physical_quantity=10 WHERE product_id=$1',[raw.id]);
  await admin.query('UPDATE public.product_stock_balances SET physical_quantity=25 WHERE product_id=$1',[bushing.id]);
  await seedMetrics(product.id,{monthly_average:5});
  await syncTinyStock(stockWorkbook([['HE',6]]),{actor:'test',fileName:'tiny.xlsx',sales:salesWorkbook([['HE',16]]),requestId:'1'.repeat(32)});
  return {product,raw,bushing};
}
test('apontamento divide o lote, controla previsão e mantém estoque físico', async () => {
  const { product, raw } = await orderFixture();
  for (const [index, name] of ['Usinagem', 'Inspeção'].entries()) {
    const step = await saveStep({ code: 'HU-' + index, name }, 'teste');
    await addRoutingStep(product.id, { productionStepId: step.id, sequence: index + 1 }, 'teste');
  }
  const stock = async id => (await admin.query(
    'SELECT physical_quantity FROM public.product_stock_balances WHERE product_id=$1', [id]
  )).rows[0].physical_quantity;
  const incoming = async () => (await getHeliceAnalysis()).items.find(item => item.id === product.id).incoming_quantity;
  const preview = await previewHeliceOrder(product.id, 5);
  const { order } = await openHeliceOrder(product.id, {
    quantity: 5, requestId: '2'.repeat(32), expectedPlan: preview.planToken
  }, 'teste');
  const split = { action: 'report', requestId: '3'.repeat(32), version: 1, approved: 2, scrap: 1, waiting: 2, location: 'Bancada A' };
  await assert.rejects(executeHeliceOrder(order.id, { ...split, approved: 1 }, 'teste'), /Distribua/);
  const [first, second] = await Promise.all([
    executeHeliceOrder(order.id, split, 'teste'),
    executeHeliceOrder(order.id, split, 'teste')
  ]);
  const applied = first.child ? first : second;
  const { child } = applied;
  assert.equal((first.child ? second : first).idempotent, true);
  assert.equal(child.number, order.number + '.1');
  assert.equal(child.parent_id, order.id);
  assert.equal(child.status, 'waiting');
  assert.equal(applied.order.current_stage.name, 'Inspeção');
  // As 2 em espera continuam contando como produção.
  assert.equal(await incoming(), 4);
  await assert.rejects(executeHeliceOrder(order.id, { ...split, requestId: '4'.repeat(32) }, 'teste'), { code: 'ORDER_STALE' });
  const { order: released } = await executeHeliceOrder(child.id, { action: 'release', requestId: '5'.repeat(32), version: 1 }, 'teste');
  assert.equal(released.current_stage.name, 'Usinagem');
  assert.equal(await incoming(), 4);
  const report = { action: 'report', version: 2, approved: 2, scrap: 0, waiting: 0 };
  const { order: finished } = await executeHeliceOrder(order.id, { ...report, requestId: '6'.repeat(32) }, 'teste');
  assert.equal(finished.status, 'completed');
  assert.equal(finished.finished_quantity, 2);
  assert.equal(await incoming(), 2);
  assert.equal(Number(await stock(product.id)), 6);
  assert.equal(Number(await stock(raw.id)), 0);
  assert.equal((await listHeliceOrders()).length, 2);
  assert.equal((await admin.query("SELECT count(*)::int AS total FROM public.audit_log WHERE action='SPLIT_OP'")).rows[0].total, 1);
});
test('inventário confirma ajustes em lote, preserva Tiny e rejeita saldo concorrente', async () => {
  const { product, raw, bushing } = await orderFixture();
  const original = await exportStockInventory();
  const count = values => {
    const workbook = XLSX.read(original, { type: 'buffer' });
    const sheet = workbook.Sheets[workbook.SheetNames[0]];
    const rows = XLSX.utils.sheet_to_json(sheet, { header: 1 });
    rows.forEach(([sku], index) => {
      if (Object.hasOwn(values, sku)) XLSX.utils.sheet_add_aoa(sheet, [[values[sku]]], { origin: 'F' + (index + 1) });
    });
    return XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' });
  };
  const options = { actor: 'operador', fileName: 'contagem.xlsx' };
  const file = count({ BR: 0, HE: 8.25 });
  const preview = await importStockInventory(file, { ...options, preview: true });
  assert.equal(preview.changes.length, 2);
  const apply = { ...options, expectedPlan: preview.planChecksum };
  await importStockInventory(file, apply);
  await importStockInventory(file, apply);
  const stock = async id => (await admin.query('SELECT * FROM public.product_stock_balances WHERE product_id=$1', [id])).rows[0];
  assert.equal(Number((await stock(raw.id)).physical_quantity), 0);
  assert.equal(Number((await stock(product.id)).physical_quantity), 8.25);
  assert.equal((await stock(product.id)).stock_authority, 'tiny_import');
  const stale = count({ BR: 4, BU: 17 });
  const stalePreview = await importStockInventory(stale, { ...options, preview: true });
  // Bruto com saldo concorrente e bucha antes do primeiro inventário dela.
  assert.deepEqual(stalePreview.issues.map(issue => issue.sku).sort(), ['BR', 'BU']);
  assert.match(stalePreview.issues.find(issue => issue.sku === 'BU').reason, /Análise → Buchas/);
  await assert.rejects(importStockInventory(stale, { ...options, expectedPlan: stalePreview.planChecksum }), { status: 409 });
  assert.equal(Number((await stock(bushing.id)).physical_quantity), 25);
  assert.equal((await admin.query("SELECT count(*) FROM public.product_catalog_imports WHERE source_schema='stock_inventory_v1'")).rows[0].count, '1');
});
test('nova OP consome apenas bruto uma vez e atualiza produção prevista sem creditar hélice',async()=>{
  const {product,raw,bushing}=await orderFixture(),preview=await previewHeliceOrder(product.id,3);
  await admin.query("INSERT INTO public.helice_production_orders(source_key,source_file,source_sheet,source_row,description,sku,quantity) VALUES('old','old.xlsx','Old',1,'Antiga','HE',999)");
  assert.equal(preview.canOpen,true);assert.equal(Number(preview.raws[0].required),6);
  assert.equal((await listHeliceOrders()).length,0);
  const input={quantity:3,requestId:'a'.repeat(32),expectedPlan:preview.planToken};
  const opened=await openHeliceOrder(product.id,input,'operador');assert.equal(opened.order.number,'OPH-000001');
  const again=await openHeliceOrder(product.id,input,'operador');assert.equal(again.idempotent,true);assert.equal(again.order.id,opened.order.id);
  const stocks=(await admin.query('SELECT product_id,physical_quantity::float quantity FROM public.product_stock_balances')).rows;
  assert.equal(stocks.find(row=>row.product_id===raw.id).quantity,4);assert.equal(stocks.find(row=>row.product_id===bushing.id).quantity,25);assert.equal(stocks.find(row=>row.product_id===product.id).quantity,6);
  const analysis=(await getHeliceAnalysis()).items[0];assert.equal(analysis.incoming_quantity,3);assert.equal(analysis.virtual_quantity,-7);assert.equal(analysis.open_orders.length,1);
  const structure=await getHeliceStructure(product.id);assert.equal(structure.product.open_orders[0].id,opened.order.id);
  assert.equal(Number(structure.bomTree.find(node=>node.item.id===raw.id).item.physical_quantity),4);
  assert.equal((await admin.query("SELECT count(*)::int total FROM public.audit_log WHERE action='OPEN_OP'")).rows[0].total,1);
  await syncTinyStock(stockWorkbook([['HE',6]]),{actor:'test',fileName:'tiny.xlsx',sales:salesWorkbook([['HE',16]]),requestId:'2'.repeat(32)});
  assert.equal((await getHeliceAnalysis()).items[0].incoming_quantity,3);
});
test('falta de bruto, produto inativo e prévia obsoleta bloqueiam OP sem baixa parcial',async()=>{
  const {product,raw}=await orderFixture();
  const shortage=await previewHeliceOrder(product.id,6);assert.equal(shortage.canOpen,false);assert.match(shortage.issues.join(' '),/falta/);
  await assert.rejects(openHeliceOrder(product.id,{quantity:6,requestId:'b'.repeat(32),expectedPlan:shortage.planToken},'test'),error=>error.code==='RAW_STOCK_UNAVAILABLE');
  const preview=await previewHeliceOrder(product.id,3);await admin.query('UPDATE public.product_stock_balances SET physical_quantity=9,version=version+1 WHERE product_id=$1',[raw.id]);
  await assert.rejects(openHeliceOrder(product.id,{quantity:3,requestId:'c'.repeat(32),expectedPlan:preview.planToken},'test'),error=>error.code==='OP_PREVIEW_STALE');
  await admin.query("UPDATE public.master_items SET status='inactive',version=version+1 WHERE id=$1",[product.id]);
  await assert.rejects(previewHeliceOrder(product.id,3),error=>error.code==='PRODUCT_INACTIVE');
  assert.equal((await listHeliceOrders()).length,0);assert.equal(Number((await admin.query('SELECT physical_quantity FROM public.product_stock_balances WHERE product_id=$1',[raw.id])).rows[0].physical_quantity),9);
});
test('duas aberturas concorrentes não consomem o mesmo saldo',async()=>{
  const {product,raw}=await orderFixture(),preview=await previewHeliceOrder(product.id,3);
  const results=await Promise.allSettled(['d','e'].map(letter=>openHeliceOrder(product.id,{quantity:3,requestId:letter.repeat(32),expectedPlan:preview.planToken},letter)));
  assert.equal(results.filter(result=>result.status==='fulfilled').length,1);assert.equal((await listHeliceOrders()).length,1);
  assert.equal(Number((await admin.query('SELECT physical_quantity FROM public.product_stock_balances WHERE product_id=$1',[raw.id])).rows[0].physical_quantity),4);
});
async function batchFixture(){
  const {product:a,raw}=await orderFixture();
  const make=sku=>createProduct({sku,description:'Hélice '+sku,itemType:'Hélice usinada',family:'helices',unit:'UN'},'test');
  const b=await make('HF'),loose=await make('HG');
  await addBomLine(b.id,{childProductId:raw.id,quantity:1,unit:'UN'},'test');
  const balance=async()=>Number((await admin.query('SELECT physical_quantity FROM public.product_stock_balances WHERE product_id=$1',[raw.id])).rows[0].physical_quantity);
  return {a,b,loose,raw,balance};
}
test('Colocar OP em lote: soma o bruto compartilhado, abre tudo junto e repete sem duplicar',async()=>{
  const {a,b,loose,raw,balance}=await batchFixture();
  const line=(product,quantity)=>({productId:product.id,quantity});
  // Sozinhas cabem (6 e 5 de 10); juntas pedem 11.
  assert.equal((await previewHeliceOrder(a.id,3)).canOpen,true);assert.equal((await previewHeliceOrder(b.id,5)).canOpen,true);
  const short=await previewHeliceOrders({lines:[line(a,3),line(b,5)]});
  assert.equal(short.canOpen,false);assert.equal(short.issues.length,1);assert.match(short.issues[0],/BR: necessário 11 UN para HE, HF; saldo 10; falta 1/);
  await assert.rejects(openHeliceOrders({lines:[line(a,3),line(b,5)],requestId:'a1'.repeat(16),expectedPlan:short.planToken},'pcp'),{code:'RAW_STOCK_UNAVAILABLE'});
  const pending=await previewHeliceOrders({lines:[line(a,1),line(loose,1)]});assert.equal(pending.canOpen,false);assert.match(pending.issues[0],/^HG: Nenhum bruto/);
  assert.equal((await listHeliceOrders()).length,0);assert.equal(await balance(),10);
  const lines=[line(a,3),line(b,4)],plan=await previewHeliceOrders({lines});
  assert.deepEqual([plan.canOpen,plan.count,plan.pieces,plan.raws[0].required],[true,2,7,10]);
  const input={lines,requestId:'a2'.repeat(16),expectedPlan:plan.planToken},opened=await openHeliceOrders(input,'pcp');
  assert.deepEqual(opened.orders.map(order=>[order.number,order.sku,order.quantity,Number(order.consumption[0].previous),Number(order.consumption[0].current)]),[['OPH-000001','HE',3,10,4],['OPH-000002','HF',4,4,0]]);
  assert.equal(await balance(),0);
  const again=await openHeliceOrders(input,'pcp');assert.equal(again.idempotent,true);assert.deepEqual(again.orders.map(order=>order.id),opened.orders.map(order=>order.id));
  await assert.rejects(openHeliceOrders({...input,expectedPlan:'0'.repeat(64)},'pcp'),{code:'OP_REQUEST_CONFLICT'});
  await assert.rejects(openHeliceOrders(input,'outro'),{code:'OP_REQUEST_CONFLICT'});
  assert.equal((await listHeliceOrders()).length,2);assert.equal(await balance(),0);
  assert.equal((await admin.query("SELECT count(*)::int total FROM public.audit_log WHERE action='OPEN_OP'")).rows[0].total,2);
  assert.equal((await getHeliceAnalysis()).items.find(item=>item.id===b.id).incoming_quantity,4);
});
test('Colocar OP em lote: prévia antiga, disputa do saldo, falha no meio e entrada inválida não abrem nada',async()=>{
  const {a,b,raw,balance}=await batchFixture(),lines=[{productId:a.id,quantity:3},{productId:b.id,quantity:4}],plan=await previewHeliceOrders({lines});
  for(const bad of [undefined,[],[{productId:'x',quantity:1}],[{productId:a.id,quantity:0}],[{productId:a.id,quantity:1.5}],[lines[0],{productId:a.id.toUpperCase(),quantity:1}]])await assert.rejects(previewHeliceOrders({lines:bad}),error=>error.status===400);
  await assert.rejects(openHeliceOrders({lines,requestId:'curto',expectedPlan:plan.planToken},'pcp'),/Confira/);
  await assert.rejects(openHeliceOrders({lines:[lines[0],{...lines[1],quantity:2}],requestId:'b0'.repeat(16),expectedPlan:plan.planToken},'pcp'),{code:'OP_PREVIEW_STALE'});
  await admin.query("ALTER TABLE public.audit_log ADD CONSTRAINT reject_second CHECK(action<>'OPEN_OP' OR payload::text NOT LIKE '%OPH-000002%')");
  await assert.rejects(openHeliceOrders({lines,requestId:'b1'.repeat(16),expectedPlan:plan.planToken},'pcp'));
  assert.equal((await listHeliceOrders()).length,0);assert.equal(await balance(),10);
  await admin.query('ALTER TABLE public.audit_log DROP CONSTRAINT reject_second');
  const results=await Promise.allSettled(['b2','b3'].map(id=>openHeliceOrders({lines,requestId:id.repeat(16),expectedPlan:plan.planToken},'pcp')));
  assert.equal(results.filter(result=>result.status==='fulfilled').length,1);assert.equal((await listHeliceOrders()).length,2);assert.equal(await balance(),0);
  await admin.query('UPDATE public.product_stock_balances SET physical_quantity=5,version=version+1 WHERE product_id=$1',[raw.id]);
  const suggestion=await getHeliceOrderSuggestions(),find=sku=>suggestion.items.find(item=>item.sku===sku);
  assert.deepEqual(find('HE').raws.map(item=>[item.sku,item.per_piece,item.available]),[['BR',2,5]]);assert.equal(find('HE').issue,null);assert.equal(find('HE').open_orders.length,1);assert.equal(find('HE').stock_one_quantity,-10);assert.deepEqual(find('HG').open_orders,[]);assert.ok(find('HE').suggested_op>0);assert.match(find('HG').issue,/Nenhum bruto/);
});
test('rotas Colocar OP em lote não são confundidas com o ID de uma hélice',async()=>{
  const {a}=await batchFixture();
  const [{default:express},{default:router}]=await Promise.all([import('express'),import('../../server/routes/catalog.js')]);
  const app=express();app.use(express.json());app.use((req,_res,next)=>{req.auth={username:'lucas',role:'admin'};next();});app.use(router);
  const server=await new Promise(resolve=>{const s=app.listen(0,'127.0.0.1',()=>resolve(s));});
  try{
    const base=`http://127.0.0.1:${server.address().port}/orders/helices`,lines=[{productId:a.id,quantity:2}];
    const post=async(path,body)=>{const response=await fetch(base+path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});return [response.status,await response.json()];};
    assert.equal((await (await fetch(base+'/suggestion')).json()).items.length,3);
    assert.equal((await post('/batch/preview',{lines:[]}))[0],400);
    const [status,plan]=await post('/batch/preview',{lines});assert.deepEqual([status,plan.canOpen,plan.pieces],[200,true,2]);
    const [created,result]=await post('/batch',{lines,requestId:'c1'.repeat(16),expectedPlan:plan.planToken});
    assert.deepEqual([created,result.orders.length,result.orders[0].created_by],[201,1,'lucas']);
    const single=await post('/'+a.id.toUpperCase()+'/preview',{quantity:1});assert.deepEqual([single[0],single[1].canOpen],[200,true]);
  }finally{await new Promise(resolve=>server.close(resolve));}
});
test('falha na auditoria reverte ordem, contador e baixa de bruto juntos',async()=>{
  const {product,raw}=await orderFixture(),preview=await previewHeliceOrder(product.id,3);
  await admin.query("ALTER TABLE public.audit_log ADD CONSTRAINT reject_new_op CHECK(action<>'OPEN_OP')");
  await assert.rejects(openHeliceOrder(product.id,{quantity:3,requestId:'f'.repeat(32),expectedPlan:preview.planToken},'test'));
  assert.equal((await listHeliceOrders()).length,0);assert.equal(Number((await admin.query('SELECT physical_quantity FROM public.product_stock_balances WHERE product_id=$1',[raw.id])).rows[0].physical_quantity),10);
  assert.equal((await admin.query("SELECT count(*)::int total FROM public.app_state WHERE key='hrn_helice_order_counter_v1'")).rows[0].total,0);
});
test('expansão da hélice lê estoques por ID e preserva a hierarquia real sem criar entradas',async()=>{
  const root=await createProduct({sku:'HE',description:'Hélice',itemType:'Hélice usinada',family:'helices',unit:'UN'},'test');
  const raw=await createProduct({sku:'BR',description:'Bruto',itemType:'Hélice bruta',family:'brutos',unit:'UN'},'test');
  const material=await createProduct({sku:'MAT',description:'Material',itemType:'Componente',family:'componentes',unit:'UN'},'test');
  await addBomLine(root.id,{childProductId:raw.id,quantity:1,unit:'UN'},'test');
  await addBomLine(raw.id,{childProductId:material.id,quantity:2,unit:'UN'},'test');
  await admin.query('UPDATE public.product_stock_balances SET physical_quantity=7 WHERE product_id=$1',[raw.id]);
  const result=await getHeliceStructure(root.id);
  assert.equal(result.product.id,root.id);assert.equal(result.product.physical_quantity,null);
  assert.equal(result.bomTree.length,1);const node=result.bomTree[0];assert.equal(node.item.id,raw.id);
  assert.equal(Number(node.item.physical_quantity),7);assert.equal(node.item.stock_one_quantity,null);
  assert.equal(node.children[0].item.id,material.id);assert.equal(Number(node.children[0].quantity),2);
  assert.equal(node.item.incoming_quantity,null);assert.deepEqual(node.item.open_orders,[]);assert.equal(result.ordersAvailable,true);
  assert.equal((await admin.query('SELECT count(*)::int total FROM public.product_catalog_imports')).rows[0].total,0);
  await assert.rejects(getHeliceStructure(raw.id),error=>error.code==='ANALYSIS_PRODUCT_INVALID');
});
test('análise considera só hélices usinadas ativas e parâmetros persistem com conflito e auditoria',async()=>{
  for(const [sku,itemType,family,status] of [['USINADA','Hélice usinada','helices','active'],['BRUTO','Hélice bruta','brutos','active'],['INATIVA','Hélice usinada','helices','inactive'],['COMP','Componente','componentes','active']])
    await createProduct({sku,itemType,family,status,description:sku,unit:'UN'},'analysis.test');
  const initial=await getHeliceAnalysis();
  assert.deepEqual(initial.items.map(i=>i.primary_sku),['USINADA']);
  assert.equal(initial.version,0);assert.equal(initial.items[0].physical_quantity,null);
  const saved=await saveCoverageParameters({parameters:{targetMonths:4,averageFactor:1,productionMonths:3},version:0},'analysis.test');
  assert.equal(saved.version,1);assert.equal((await getHeliceAnalysis()).parameters.targetMonths,4);
  await assert.rejects(saveCoverageParameters({parameters:{targetMonths:2,averageFactor:1,productionMonths:3},version:0},'other'),e=>e.code==='COVERAGE_VERSION_CONFLICT');
  const audit=await admin.query("SELECT actor,payload FROM public.audit_log WHERE state_key='hrn_helice_coverage_v1'");
  assert.equal(audit.rows.length,1);assert.equal(audit.rows[0].actor,'analysis.test');
  assert.equal(JSON.parse(audit.rows[0].payload).parameters.targetMonths,4);
});

test("editar campos do produto sem trocar SKU nao exige historico, e trocar SKU registra historico", async () => {
  const initial = await createProduct({
    sku: "SKU-INICIAL", family: "componentes", description: "Componente",
    unit: "UN", itemType: "Componente", tinyImportEnabled: false
  }, "operador");

  const edited = await updateProduct(initial.id, {
    sku: initial.primary_sku, family: initial.family, description: initial.description,
    unit: initial.unit, itemType: initial.item_type, basicCharacteristics: {},
    tinyImportEnabled: true, status: initial.status, version: initial.version
  }, "operador");
  assert.equal(edited.tiny_import_enabled, true);
  assert.equal(edited.version, 2);
  assert.equal((await admin.query("SELECT count(*)::int AS total FROM public.master_item_sku_history WHERE item_id=$1", [initial.id])).rows[0].total, 0);

  const renamed = await updateProduct(initial.id, {
    sku: "SKU-RENOMEADO", family: edited.family, description: edited.description,
    unit: edited.unit, itemType: edited.item_type, basicCharacteristics: {},
    tinyImportEnabled: true, status: edited.status, version: edited.version
  }, "operador");
  assert.equal(renamed.primary_sku, "SKU-RENOMEADO");
  assert.equal(renamed.version, 3);
  const history = (await admin.query("SELECT old_primary_sku,new_primary_sku,old_version,new_version,actor FROM public.master_item_sku_history WHERE item_id=$1", [initial.id])).rows[0];
  assert.deepEqual(history, { old_primary_sku: "SKU-INICIAL", new_primary_sku: "SKU-RENOMEADO", old_version: 2, new_version: 3, actor: "operador" });
});
import XLSX from 'xlsx';
import { syncTinyStock, parseTinyStock } from '../../server/tiny-stock-sync.js';
function stockWorkbook(rows){const book=XLSX.utils.book_new();XLSX.utils.book_append_sheet(book,XLSX.utils.aoa_to_sheet([['Produto','Código (SKU)',null,null,null,null,null,null,'Estoque físico'],...rows.map(([sku,quantity])=>['Produto',sku,null,null,null,null,null,null,quantity])]),'Sheet1');return XLSX.write(book,{type:'buffer',bookType:'xlsx'});}

test('sincronização pela análise não altera outras famílias e prévia obsoleta não grava',async()=>{
  for(const [sku,itemType,family] of [['USINADA','Hélice usinada','helices'],['BRUTO','Hélice bruta','brutos']])
    await createProduct({sku,itemType,family,description:sku,unit:'UN',tinyImportFields:['physical_quantity']},'analysis.test');
  await admin.query('UPDATE public.product_stock_balances SET physical_quantity=10');
  const file=stockWorkbook([['USINADA',20],['BRUTO',999]]),options={actor:'analysis.test',fileName:'tiny.xlsx',requestId:'b'.repeat(32),scope:'helices'};
  const preview=await syncTinyStock(file,{...options,preview:true});
  assert.equal(preview.updated,1);assert.equal(preview.outOfScope,1);
  await assert.rejects(syncTinyStock(file,{...options,scope:'all',expectedPlan:preview.planChecksum}),e=>e.code==='TINY_PREVIEW_STALE');
  const saved=await syncTinyStock(file,{...options,expectedPlan:preview.planChecksum});
  assert.equal(saved.updated,1);
  const stocks=(await admin.query('SELECT i.primary_sku,s.physical_quantity::float quantity FROM public.master_items i JOIN public.product_stock_balances s ON s.product_id=i.id ORDER BY i.primary_sku')).rows;
  assert.deepEqual(stocks,[{primary_sku:'BRUTO',quantity:10},{primary_sku:'USINADA',quantity:20}]);
  assert.equal((await syncTinyStock(file,{...options,expectedPlan:preview.planChecksum})).idempotent,true);
});
test('Tiny substitui apenas saldo autorizado ativo e registra snapshot atomicamente',async()=>{
 const products=[];
 for(const [sku,tiny,status] of [['ATIVO',true,'active'],['PROTEGIDO',false,'active'],['INATIVO',true,'inactive']]) products.push(await createProduct({sku,description:sku,family:sku==='PROTEGIDO'?'brutos':'componentes',itemType:sku==='PROTEGIDO'?'Hélice bruta':'Componente',unit:'UN',tinyImportEnabled:tiny,status},'tiny.test'));
 await admin.query('UPDATE public.product_stock_balances SET physical_quantity=10');
 const buffer=stockWorkbook([['ATIVO',-3],['PROTEGIDO',999],['INATIVO',999],['AUSENTE',1]]);
 const options={actor:'tiny.test',fileName:'stock.xlsx',requestId:'a'.repeat(32)};
 const result=await syncTinyStock(buffer,options);
 assert.equal(result.updated,1);assert.equal(result.disabled,1);assert.equal(result.inactive,1);assert.deepEqual(result.unknown,['AUSENTE']);
 const balances=(await admin.query('SELECT product_id,physical_quantity::float AS quantity,stock_authority FROM public.product_stock_balances')).rows;
 assert.equal(balances.find(x=>x.product_id===products[0].id).quantity,-3);
 assert.equal(balances.find(x=>x.product_id===products[1].id).quantity,10);
 assert.equal(balances.find(x=>x.product_id===products[2].id).quantity,10);
 assert.equal((await syncTinyStock(buffer,options)).idempotent,true);
 await syncTinyStock(stockWorkbook([['ATIVO',0]]),{...options,requestId:'b'.repeat(32)});
 assert.equal(Number((await admin.query('SELECT physical_quantity FROM public.product_stock_balances WHERE product_id=$1',[products[0].id])).rows[0].physical_quantity),0);
 await assert.rejects(syncTinyStock(stockWorkbook([['ATIVO',25],['INVALIDO','oops']]),{...options,requestId:'c'.repeat(32)}));
 assert.equal(Number((await admin.query('SELECT physical_quantity FROM public.product_stock_balances WHERE product_id=$1',[products[0].id])).rows[0].physical_quantity),0);
 assert.throws(()=>parseTinyStock(stockWorkbook([['ATIVO',1],['ativo',2]])));
});
test('prévia Tiny não grava e confirmação rejeita alterações de saldo posteriores',async()=>{
 const product=await createProduct({sku:'PREVIEW',description:'Prévia',family:'componentes',itemType:'Componente',unit:'UN',tinyImportEnabled:true},'tiny.test');
 const buffer=stockWorkbook([['PREVIEW',15],['NOVO-SKU',1]]);const options={actor:'tiny.test',fileName:'preview.xlsx',requestId:'d'.repeat(32)};
 const preview=await syncTinyStock(buffer,{...options,preview:true});
 assert.equal(preview.preview,true);assert.equal(preview.updated,1);assert.equal(preview.changes[0].description,'Prévia');
 assert.equal((await admin.query('SELECT count(*)::int AS count FROM public.product_catalog_imports')).rows[0].count,0);
 assert.equal((await admin.query('SELECT physical_quantity FROM public.product_stock_balances WHERE product_id=$1',[product.id])).rows[0].physical_quantity,null);
 await admin.query('UPDATE public.product_stock_balances SET physical_quantity=7,version=version+1 WHERE product_id=$1',[product.id]);
 await assert.rejects(syncTinyStock(buffer,{...options,expectedPlan:preview.planChecksum}),error=>error.code==='TINY_PREVIEW_STALE');
 assert.equal(Number((await admin.query('SELECT physical_quantity FROM public.product_stock_balances WHERE product_id=$1',[product.id])).rows[0].physical_quantity),7);
 const refreshed=await syncTinyStock(buffer,{...options,preview:true});
 const saved=await syncTinyStock(buffer,{...options,expectedPlan:refreshed.planChecksum});assert.equal(saved.updated,1);
 assert.equal((await syncTinyStock(buffer,{...options,expectedPlan:refreshed.planChecksum})).idempotent,true);
});
import {getLastTinyStockUpdate} from '../../server/tiny-stock-sync.js';
test('histórico Tiny usa usuário e data persistidos e ignora prévias e importações sem atualização',async()=>{
 assert.equal(await getLastTinyStockUpdate(),null);
 await createProduct({sku:'HISTORY',description:'Histórico',family:'componentes',itemType:'Componente',unit:'UN',tinyImportEnabled:true},'lucas');
 const buffer=stockWorkbook([['HISTORY',2]]);const options={actor:'lucas',fileName:'historico.xlsx',requestId:'e'.repeat(32)};
 await syncTinyStock(buffer,{...options,preview:true});assert.equal(await getLastTinyStockUpdate(),null);
 const result=await syncTinyStock(buffer,options);const history=await getLastTinyStockUpdate();
 assert.equal(history.username,'lucas');assert.equal(history.fileName,'historico.xlsx');assert.equal(history.count,1);assert.equal(new Date(history.updatedAt).toISOString(),new Date(result.lastUpdate.updatedAt).toISOString());
 await syncTinyStock(stockWorkbook([['NAO-CADASTRADO',1]]),{...options,actor:'outro',requestId:'f'.repeat(32)});
 assert.equal((await getLastTinyStockUpdate()).username,'lucas');
});
import {listProducts,listStock} from '../../server/product-catalog.js';
// Exportação completa do Tiny: tudo além de SKU e Estoque físico deve ser ignorado.
function tinyExport(rows){const book=XLSX.utils.book_new();XLSX.utils.book_append_sheet(book,XLSX.utils.aoa_to_sheet([['Produto','Código (SKU)','Cód. no Fornecedor Padrão','Fornecedor Padrão','Un','Custo médio','Entradas previstas','Saídas previstas','Estoque físico','Estoque virtual','Estoque mínimo','Estoque máximo','Saídas do período','Média mensal'],...rows.map(([sku,quantity])=>['Produto',sku,null,null,'UN',1,999,777,quantity,999,888,null,666,555])]),'Sheet1');return XLSX.write(book,{type:'buffer',bookType:'xlsx'});}
const metric=async sku=>{const item=(await listProducts({query:sku})).items.find(entry=>entry.primary_sku===sku);return [item.physical_quantity===null?null:Number(item.physical_quantity),item.expected_outgoing_quantity,item.monthly_average,item.period_outgoing_quantity];};
test('Atualizar PCP: físico do Tiny e vendido da outra planilha entram juntos; quem não vendeu volta a zero',async()=>{
 const make=(sku,fields,extra={})=>createProduct({sku,description:'Item '+sku,family:'helices',itemType:'Hélice usinada',unit:'UN',tinyImportFields:fields,...extra},'pcp');
 const both=['physical_quantity','expected_outgoing_quantity'];
 const a=await make('PCP-A',[...both,'monthly_average','period_outgoing_quantity']);await make('PCP-B',both);await make('PCP-SEM-LINHA',both);await make('PCP-SO-FISICO',['physical_quantity']);await make('PCP-FORA',[]);await make('PCP-INATIVO',both,{status:'inactive'});
 await seedMetrics(a.id,{expected_outgoing_quantity:3,monthly_average:12,period_outgoing_quantity:40,period_outgoing_rule:'tiny_minimum_div3'});
 const stock=tinyExport([['PCP-A',10],['PCP-B',5],['PCP-SO-FISICO',8],['PCP-FORA',9],['PCP-INATIVO',7],['NAO-EXISTE',1]]);
 const sales=salesWorkbook([['pcp-a',18],['PCP-A',2],['PCP-SEM-LINHA',4],['PCP-SO-FISICO',6],['PCP-FORA',1],['PCP-INATIVO',1],['VENDA-SEM-CADASTRO',22]]);
 const options={actor:'pcp',fileName:'tiny.xlsx',sales,salesFileName:'vendas.xls',requestId:'1'.repeat(32)};
 const preview=await syncTinyStock(stock,{...options,preview:true});
 assert.deepEqual(await metric('PCP-A'),[null,3,12,40]);
 assert.deepEqual(preview.changes.map(item=>[item.sku,item.metrics.expected_outgoing_quantity]).sort(),[['PCP-A',20],['PCP-B',0],['PCP-SEM-LINHA',4],['PCP-SO-FISICO',null]]);
 assert.deepEqual(preview.unknownSales.map(item=>[item.sku,item.quantity]),[['VENDA-SEM-CADASTRO',22]]);
 assert.deepEqual(preview.ignoredSales.map(item=>[item.sku,item.quantity]).sort(),[['PCP-FORA',1],['PCP-INATIVO',1],['PCP-SO-FISICO',6]]);
 assert.deepEqual(preview.missingStock.map(item=>item.sku),['PCP-SEM-LINHA']);assert.deepEqual(preview.unknown,['NAO-EXISTE']);
 // Mudar qualquer uma das duas planilhas depois da conferência invalida a confirmação.
 await assert.rejects(syncTinyStock(stock,{...options,sales:salesWorkbook([['PCP-A',1]]),expectedPlan:preview.planChecksum}),{code:'TINY_PREVIEW_STALE'});
 const saved=await syncTinyStock(stock,{...options,expectedPlan:preview.planChecksum});
 assert.deepEqual([saved.lastUpdate.username,saved.lastUpdate.fileName,saved.lastUpdate.salesFileName],['pcp','tiny.xlsx','vendas.xls']);
 assert.equal((await syncTinyStock(stock,{...options,expectedPlan:preview.planChecksum})).idempotent,true);
 // Média e saídas do período ficam como estavam, mesmo com valores na planilha do Tiny.
 assert.deepEqual(await metric('PCP-A'),[10,20,12,40]);assert.deepEqual(await metric('PCP-B'),[5,0,null,null]);assert.deepEqual(await metric('PCP-SEM-LINHA'),[null,4,null,null]);assert.deepEqual(await metric('PCP-SO-FISICO'),[8,null,null,null]);
 assert.equal((await listProducts({query:'PCP-A'})).items[0].virtual_quantity,-10);
 // Próximo envio: quem saiu da planilha de vendidos volta a zero, inclusive sem linha no Tiny.
 // O vendido some sem o estoque baixar: só grava com a confirmação de que a planilha está completa.
 const next=tinyExport([['PCP-A',30]]),later={...options,sales:salesWorkbook([['PCP-B',2]]),requestId:'2'.repeat(32)},warned=await syncTinyStock(next,{...later,preview:true});
 assert.deepEqual([warned.salesDrop.previous_pieces,warned.salesDrop.lost_pieces,warned.salesDrop.items.map(item=>[item.sku,item.hides_shortage])],[24,24,[['PCP-A',true],['PCP-SEM-LINHA',false]]]);
 await assert.rejects(syncTinyStock(next,{...later,expectedPlan:warned.planChecksum}),{code:'SALES_DROP_CONFIRM',status:422});
 assert.deepEqual(await metric('PCP-A'),[10,20,12,40]);
 assert.equal((await syncTinyStock(next,{...later,expectedPlan:warned.planChecksum,confirmSalesDrop:true})).salesDropConfirmed,true);
 assert.equal((await admin.query("SELECT result->>'salesDropConfirmed' ok FROM public.product_catalog_imports WHERE result->>'requestId'=$1",['2'.repeat(32)])).rows[0].ok,'true');
 assert.deepEqual([await metric('PCP-A'),await metric('PCP-B'),await metric('PCP-SEM-LINHA')],[[30,0,12,40],[5,2,null,null],[null,0,null,null]]);
 // Erro na planilha de vendidos não deixa o estoque entrar sozinho.
 await assert.rejects(syncTinyStock(tinyExport([['PCP-A',99]]),{...options,sales:salesWorkbook([['PCP-A','oops']]),requestId:'3'.repeat(32)}),/vendidos, linha 2/);
 assert.deepEqual(await metric('PCP-A'),[30,0,12,40]);
 assert.equal((await getLastTinyStockUpdate('helices')).salesFileName,'vendas.xls');
 await assert.rejects(getLastTinyStockUpdate('outra'),/Família/);
});
test('rota Atualizar PCP exige as duas planilhas, aceita qualquer ordem e grava o usuário da sessão',async()=>{
 const [{default:express},{default:router}]=await Promise.all([import('express'),import('../../server/routes/catalog.js')]);
 const app=express();app.use(express.json({limit:'25mb'}));app.use((req,_res,next)=>{req.auth={username:'lucas',role:'admin'};next();});app.use(router);
 const server=await new Promise(resolve=>{const s=app.listen(0,'127.0.0.1',()=>resolve(s));});
 try{
  await createProduct({sku:'ROTA',description:'Rota',family:'helices',itemType:'Hélice usinada',unit:'UN',tinyImportEnabled:true},'pcp');
  const exportedAt=new Date(Date.now()-60000).toISOString(),file=(fileName,buffer)=>({fileName,fileBase64:Buffer.from(buffer).toString('base64'),exportedAt}),stock=file('tiny.xlsx',tinyExport([['ROTA',9]])),sales=file('vendas.xls',salesWorkbook([['ROTA',11]]));
  const send=async(path,body)=>{const response=await fetch(`http://127.0.0.1:${server.address().port}/stock/${path}`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({requestId:'e'.repeat(32),...body})});return [response.status,await response.json()];};
  for(const files of [undefined,[stock],[stock,stock],[sales,sales]])assert.equal((await send('preview',{files}))[0],400);
  assert.equal((await send('sync',{files:[stock,sales]}))[0],400);
  // Nome sem data e sem a hora informada: não assume a hora do envio.
  const undated=await send('preview',{files:[{...stock,exportedAt:null},sales]});assert.deepEqual([undated[0],undated[1].code],[422,'TINY_EXPORT_TIME']);
  const [status,preview]=await send('preview',{files:[sales,stock]});
  assert.deepEqual([status,preview.fileName,preview.salesFileName,preview.updated],[200,'tiny.xlsx','vendas.xls',1]);
  const [,saved]=await send('sync',{files:[stock,sales],expectedPlan:preview.planChecksum});
  assert.deepEqual([saved.lastUpdate.username,saved.lastUpdate.position],['lucas',exportedAt]);assert.deepEqual(await metric('ROTA'),[9,11,null,null]);
  // Pela rota: sem a confirmação recusa, com ela grava.
  const fewer={requestId:'f'.repeat(32),files:[stock,file('vendas.xls',salesWorkbook([['OUTRO',1]]))]},[,drop]=await send('preview',fewer);
  assert.equal((await send('sync',{...fewer,expectedPlan:drop.planChecksum}))[1].code,'SALES_DROP_CONFIRM');
  assert.equal((await send('sync',{...fewer,expectedPlan:drop.planChecksum,confirmSalesDrop:true}))[0],200);
  assert.deepEqual(await metric('ROTA'),[9,0,null,null]);
  const last=await (await fetch(`http://127.0.0.1:${server.address().port}/stock/last-update?scope=helices`)).json();assert.equal(last.lastUpdate.salesFileName,'vendas.xls');
 }finally{await new Promise(resolve=>server.close(resolve));}
});
test('permissões por coluna preservam físico ERP e o vendido desmarcado',async()=>{
 let product=await createProduct({sku:'METRICS',description:'Seleção',family:'helices',itemType:'Hélice usinada',unit:'UN',tinyImportFields:['expected_outgoing_quantity']},'tiny.test');
 await admin.query('UPDATE public.product_stock_balances SET physical_quantity=7 WHERE product_id=$1',[product.id]);
 const options={actor:'tiny.test',fileName:'selecao.xlsx',sales:salesWorkbook([['METRICS',8]]),requestId:'6'.repeat(32)};
 const preview=await syncTinyStock(tinyExport([['METRICS',100]]),{...options,preview:true});
 assert.equal(Number(preview.changes[0].current),7);assert.deepEqual(preview.changes[0].fields,['expected_outgoing_quantity']);
 await syncTinyStock(tinyExport([['METRICS',100]]),{...options,expectedPlan:preview.planChecksum});
 let item=(await listProducts({query:'METRICS'})).items[0];assert.equal(Number(item.physical_quantity),7);assert.equal(item.stock_authority,'erp');assert.equal(item.expected_outgoing_quantity,8);assert.equal(item.incoming_quantity,null);
 assert.equal((await listStock({query:'METRICS'}))[0].expected_outgoing_quantity,8);
 const update=fields=>updateProduct(product.id,{sku:product.primary_sku,description:product.description,family:product.family,itemType:product.item_type,unit:product.unit,status:'active',version:product.version,tinyImportFields:fields},'tiny.test');
 product=await update(['physical_quantity']);
 await syncTinyStock(tinyExport([['METRICS',12]]),{...options,sales:salesWorkbook([['METRICS',33]]),requestId:'7'.repeat(32)});
 item=(await listProducts({query:'METRICS'})).items[0];assert.equal(Number(item.physical_quantity),12);assert.equal(item.expected_outgoing_quantity,8);assert.equal(item.stock_authority,'tiny_import');
 product=await update([]);
 const skipped=await syncTinyStock(tinyExport([['METRICS',99]]),{...options,requestId:'8'.repeat(32)});assert.equal(skipped.disabled,1);assert.equal(skipped.updated,0);
 item=(await listProducts({query:'METRICS'})).items[0];assert.equal(Number(item.physical_quantity),12);assert.equal(item.expected_outgoing_quantity,8);assert.deepEqual(item.source_metadata.tinyImportFields,[]);
 await assert.rejects(createProduct({sku:'INVALID',description:'Inválido',family:'componentes',itemType:'Componente',tinyImportFields:['stock_one_quantity']},'tiny.test'));
});

import { importProductionLots, getProductionBoard } from '../../server/production-board.js';
function pcpWorkbook(rows){
  const header=['Data de entrada','Descrição','Prioridade','Código (SKU)','Bruto','1 - Produzindo Fundido','2 - Polimento','3 -Estoque Bruto (CODAN)','4 - CODAN \nUsinagem','5 - Estoque Usinado','6 - Pintura','7 - Embuchamento','8 - Gravação','9 - Finalizado'];
  const book=XLSX.utils.book_new();XLSX.utils.book_append_sheet(book,XLSX.utils.aoa_to_sheet([[],header,...rows]),'prod-comp helices');
  XLSX.utils.book_append_sheet(book,XLSX.utils.aoa_to_sheet([[],[],[],[],[],['Prioridade GERAL','Produto','prio','Código (SKU)','Código Bruto'],[1,'Hélice teste',1,'HE','COQUILHA 01']]),'Cobertura');
  return XLSX.write(book,{type:'buffer',bookType:'xlsx'});
}
test('carga inicial da planilha cria OPs na etapa atual sem baixar bruto e é única',async()=>{
  const {product,raw}=await orderFixture();
  const file=pcpWorkbook([[null,'HÉLICE TESTE',null,'he',null,null,10,null,20],[null,'HÉLICE SEM CADASTRO',null,'HR ZZ 999',null,5],[null,'COQUILHA 01',null,'COQUILHA 01',null,null,300]]);
  const preview=await importProductionLots(file,{actor:'pcp',fileName:'PCP.xlsm'});
  assert.deepEqual([preview.totals.helices,preview.totals.brutos,preview.totals.unmatched],[1,1,1]);
  assert.equal((await listHeliceOrders()).length,0);
  await assert.rejects(importProductionLots(file,{actor:'pcp',fileName:'PCP.xlsm',preview:false,expectedPlan:'0'.repeat(64)}),{code:'PRODUCTION_IMPORT_STALE'});
  const saved=await importProductionLots(file,{actor:'pcp',fileName:'PCP.xlsm',preview:false,expectedPlan:preview.planToken});
  assert.equal(saved.idempotent,false);
  const [order]=await listHeliceOrders();
  assert.deepEqual([order.number,order.completed_stage_count,order.remaining_quantity,order.current_stage.name,order.consumption.length],['OPH-000001',3,20,'CODAN usinagem',0]);
  assert.equal(Number((await admin.query('SELECT physical_quantity FROM public.product_stock_balances WHERE product_id=$1',[raw.id])).rows[0].physical_quantity),10);
  assert.equal((await getHeliceAnalysis()).items[0].incoming_quantity,20);
  const again=await importProductionLots(file,{actor:'pcp',fileName:'PCP.xlsm',preview:false,expectedPlan:preview.planToken});
  assert.equal(again.idempotent,true);assert.equal((await listHeliceOrders()).length,1);
  const other=pcpWorkbook([[null,'HÉLICE TESTE',null,'HE',null,7]]);
  const otherPreview=await importProductionLots(other,{actor:'pcp',fileName:'Outra.xlsx'});
  await assert.rejects(importProductionLots(other,{actor:'pcp',fileName:'Outra.xlsx',preview:false,expectedPlan:otherPreview.planToken}),{code:'PRODUCTION_IMPORT_DONE'});
  let board=await getProductionBoard();
  assert.equal(board.stages[3].cards[0].number,'OPH-000001');assert.equal(board.stages[1].cards[0].kind,'bruto_lot');

  // A hélice usa outro bruto no cadastro: o vínculo da carga inicial não soma a média de novo.
  assert.equal(board.stages[1].cards[0].monthly_average,null);assert.equal(board.initialImport.unmatched[0].sku,'HR ZZ 999');
  await executeHeliceOrder(order.id,{action:'report',requestId:'7'.repeat(32),version:1,approved:18,scrap:2,waiting:0,location:''},'operador');
  board=await getProductionBoard();
  assert.deepEqual([board.stages[3].cards.length,board.stages[4].cards[0].pieces],[0,18]);
  assert.equal((await admin.query("SELECT count(*)::int total FROM public.audit_log WHERE action IN ('IMPORT_OP','IMPORT_BRUTO_LOT','IMPORT_PCP_LOTS')")).rows[0].total,3);
});

import { openBrutoOrder, convertBrutoLots, listBrutoProducts } from '../../server/production-board.js';
test('OP de bruto credita o estoque ao concluir o polimento e a OP da hélice consome esse estoque',async()=>{
  const {product,raw}=await orderFixture();
  const stock=async()=>Number((await admin.query('SELECT physical_quantity FROM public.product_stock_balances WHERE product_id=$1',[raw.id])).rows[0].physical_quantity);
  assert.equal((await listBrutoProducts()).find(item=>item.id===raw.id).issue,null);
  await assert.rejects(openBrutoOrder(product.id,{quantity:6,requestId:'8'.repeat(32)},'fundicao'),{code:'BRUTO_NOT_PRODUCIBLE'});
  const {order}=await openBrutoOrder(raw.id,{quantity:6,requestId:'8'.repeat(32)},'fundicao');
  assert.equal((await openBrutoOrder(raw.id,{quantity:6,requestId:'8'.repeat(32)},'fundicao')).idempotent,true);
  assert.deepEqual([order.number,order.kind,order.completed_stage_count,order.current_stage.name],['OPB-000001','bruto',0,'Produzindo fundido']);
  assert.equal((await getProductionBoard()).stages[0].cards[0].number,'OPB-000001');
  await executeHeliceOrder(order.id,{action:'report',requestId:'9'.repeat(32),version:1,approved:6,scrap:0,waiting:0,location:''},'fundicao');
  assert.equal(await stock(),10);
  const last={action:'report',requestId:'a1'.repeat(16),version:2,approved:4,scrap:1,waiting:1,location:'Mesa'};
  const done=await executeHeliceOrder(order.id,last,'polimento');
  assert.equal(done.order.status,'completed');assert.equal(done.child.kind,'bruto');assert.equal(await stock(),14);
  assert.equal((await executeHeliceOrder(order.id,last,'polimento')).idempotent,true);assert.equal(await stock(),14);
  assert.deepEqual(done.order.events.at(-1).stock_credit.quantity,4);
  await executeHeliceOrder(done.child.id,{action:'release',requestId:'b1'.repeat(16),version:1},'polimento');
  await executeHeliceOrder(done.child.id,{action:'report',requestId:'c1'.repeat(16),version:2,approved:1,scrap:0,waiting:0,location:''},'polimento');
  assert.equal(await stock(),15);
  assert.equal((await admin.query("SELECT count(*)::int total FROM public.audit_log WHERE action='CREDIT_BRUTO'")).rows[0].total,2);
  const helices=(await getHeliceAnalysis()).items;assert.equal(helices[0].incoming_quantity,null);
  const preview=await previewHeliceOrder(product.id,7);assert.equal(preview.canOpen,true);
  const opened=await openHeliceOrder(product.id,{quantity:7,requestId:'d1'.repeat(16),expectedPlan:preview.planToken},'pcp');
  assert.equal(await stock(),1);
  assert.deepEqual([opened.order.completed_stage_count,opened.order.current_stage.name,opened.order.start_stage_count],[3,'CODAN usinagem',3]);
  const board=await getProductionBoard();
  assert.equal(board.stages[3].cards[0].number,opened.order.number);
  assert.deepEqual(board.stages[2].cards.map(card=>[card.kind,card.pieces]),[['bruto_stock',1]]);
  assert.equal(board.stages[0].cards.length+board.stages[1].cards.length,0);
});
test('lotes de bruto da carga viram OPs na mesma etapa, ligadas ao bruto cadastrado',async()=>{
  const {raw}=await orderFixture();
  const file=pcpWorkbook([[null,'BR',null,'BR',null,null,40],[null,'COQUILHA 99',null,'COQUILHA 99',null,null,12]]);
  const imported=await importProductionLots(file,{actor:'pcp',fileName:'PCP.xlsm'});
  await importProductionLots(file,{actor:'pcp',fileName:'PCP.xlsm',preview:false,expectedPlan:imported.planToken});
  const preview=await convertBrutoLots({},'pcp');
  assert.deepEqual([preview.totals.convert,preview.totals.unmatched],[1,1]);
  await assert.rejects(convertBrutoLots({preview:false,expectedPlan:'0'.repeat(64)},'pcp'),{code:'BRUTO_CONVERSION_STALE'});
  const saved=await convertBrutoLots({preview:false,expectedPlan:preview.planToken},'pcp');
  assert.equal(saved.orders[0].number,'OPB-000001');
  const [order]=(await listHeliceOrders()).filter(item=>item.kind==='bruto');
  assert.deepEqual([order.product_id,order.completed_stage_count,order.remaining_quantity,order.origin.code],[raw.id,1,40,'BR']);
  const again=await convertBrutoLots({},'pcp');assert.deepEqual([again.totals.convert,again.totals.unmatched],[0,1]);
  const board=await getProductionBoard();
  assert.equal(board.pendingBrutoLots,1);
  assert.deepEqual(board.stages[1].cards.map(card=>card.kind).sort(),['bruto','bruto_lot']);
  assert.equal((await admin.query("SELECT count(*)::int total FROM public.audit_log WHERE action='CONVERT_BRUTO'")).rows[0].total,1);
});

import { getBrutoAnalysis, importBrutoOps } from '../../server/bruto-analysis.js';
import { saveBrutoSettings } from '../../server/bruto-settings.js';
function brutoSheetWorkbook(rows){
  const book=XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book,XLSX.utils.aoa_to_sheet([[null,'Cobertura (meses)',1.2],['Prioridade','Código Bruto','Status','Estoque','Média Mensal'],[null,'BR','OK',0,5],[null,'COQUILHA 77','OK',0,0],[],['Controle de OPs'],['Prioridade','Código OP','Data Geração','Coquilha','Qtd OP','Qtd Produzida','Status'],...rows]),'BRUTO');
  return XLSX.write(book,{type:'buffer',bookType:'xlsx'});
}
test('análise de brutos: meses salvos, OPs de fundição da planilha e necessidade de OP',async()=>{
  const {raw}=await orderFixture('COQUILHA 02');
  let analysis=await getBrutoAnalysis();
  assert.deepEqual([analysis.parameters.targetMonths,analysis.version],[2,0]);
  let row=analysis.rows.find(item=>item.product_id===raw.id);
  assert.deepEqual([row.physical,row.in_production,row.monthly,row.coverage,row.helice_op,row.need,row.used_by],[10,0,5,2,40,100,['HE']]);
  const saved=await saveBrutoSettings({parameters:{targetMonths:6},version:0},'pcp');
  assert.equal(saved.version,1);
  await assert.rejects(saveBrutoSettings({parameters:{targetMonths:3},version:0},'outro'),{code:'BRUTO_SETTINGS_CONFLICT'});
  row=(await getBrutoAnalysis()).rows.find(item=>item.product_id===raw.id);
  assert.equal(row.need,100);
  assert.equal((await getProductionBoard()).bruteTargetMonths,6);
  assert.equal((await getProductionBoard()).heliceTargetMonths,(await getHeliceAnalysis()).parameters.targetMonths);
  const file=brutoSheetWorkbook([[1,'OP-0001',46345,'COQUILHA 02',12,null,'Aberta'],[null,'OP-0002',46345,'COQUILHA 02',99,99,'Enviada p/ Polimento']]);
  const preview=await importBrutoOps(file,{actor:'pcp',fileName:'PCP.xlsm'});
  assert.deepEqual([preview.totals.open,preview.totals.pieces,preview.totals.others],[1,12,1]);
  await importBrutoOps(file,{actor:'pcp',fileName:'PCP.xlsm',preview:false,expectedPlan:preview.planToken});
  assert.equal((await importBrutoOps(file,{actor:'pcp',fileName:'PCP.xlsm',preview:false,expectedPlan:preview.planToken})).idempotent,true);
  const other=brutoSheetWorkbook([[1,'OP-0009',46345,'COQUILHA 02',5,null,'Aberta']]);
  const otherPreview=await importBrutoOps(other,{actor:'pcp',fileName:'Outra.xlsm'});
  await assert.rejects(importBrutoOps(other,{actor:'pcp',fileName:'Outra.xlsm',preview:false,expectedPlan:otherPreview.planToken}),{code:'BRUTO_OPS_IMPORT_DONE'});
  analysis=await getBrutoAnalysis();
  row=analysis.rows.find(item=>item.product_id===raw.id);
  assert.deepEqual([row.casting,row.in_production,row.need,analysis.pendingBrutoLots],[12,12,100,1]);
  assert.ok(analysis.rows.some(item=>item.sku==='COQUILHA 23'&&!item.registered));
  const conversion=await convertBrutoLots({},'pcp');
  await convertBrutoLots({preview:false,expectedPlan:conversion.planToken},'pcp');
  const [order]=(await listHeliceOrders()).filter(item=>item.kind==='bruto');
  assert.deepEqual([order.completed_stage_count,order.remaining_quantity,order.origin.planilha.op_number],[0,12,'OP-0001']);
  row=(await getBrutoAnalysis()).rows.find(item=>item.product_id===raw.id);
  assert.deepEqual([row.casting,row.need],[12,100]);
});

import { registerBrutoModels } from '../../server/bruto-analysis.js';
test('cadastro dos 23 modelos de bruto cria só os faltantes, com estoque ERP, e libera a OP dos lotes',async()=>{
  await orderFixture();
  await createProduct({sku:'COQUILHA 05',description:'Componente com SKU igual',itemType:'Componente',family:'componentes',unit:'UN'},'test');
  const plan=await registerBrutoModels({},'pcp');
  assert.deepEqual([plan.create.length,plan.existing.length,plan.conflicts.map(item=>item.code)],[22,0,['COQUILHA 05']]);
  const done=await registerBrutoModels({preview:false},'pcp');assert.equal(done.created.length,22);
  assert.equal((await registerBrutoModels({preview:false},'pcp')).created.length,0);
  const balances=(await admin.query("SELECT s.stock_authority,s.physical_quantity FROM public.master_items i JOIN public.product_stock_balances s ON s.product_id=i.id WHERE i.primary_sku='INJETADA'")).rows;
  assert.deepEqual([balances[0].stock_authority,Number(balances[0].physical_quantity)],['erp',0]);
  const analysis=await getBrutoAnalysis();
  assert.equal(analysis.rows.length,23);assert.equal(analysis.missingModels,1);
  assert.ok(!analysis.rows.some(row=>row.sku==='BR'));
  const file=brutoSheetWorkbook([[1,'OP-0003',46345,'COQUILHA 20',240,null,'Aberta']]);
  const ops=await importBrutoOps(file,{actor:'pcp',fileName:'PCP.xlsm'});
  await importBrutoOps(file,{actor:'pcp',fileName:'PCP.xlsm',preview:false,expectedPlan:ops.planToken});
  const conversion=await convertBrutoLots({},'pcp');
  assert.deepEqual(conversion.convert.map(item=>[item.sku,item.quantity]),[['COQUILHA 20',240]]);
  await convertBrutoLots({preview:false,expectedPlan:conversion.planToken},'pcp');
  const row=(await getBrutoAnalysis()).rows.find(item=>item.sku==='COQUILHA 20');
  assert.deepEqual([row.registered,row.casting,row.issue],[true,240,null]);
  assert.equal((await admin.query("SELECT count(*)::int total FROM public.audit_log WHERE action='REGISTER_BRUTOS'")).rows[0].total,1);
});

import { loadBrutoPlanilha } from '../../server/bruto-analysis.js';
function coverageWorkbook(rows){
  const book=XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book,XLSX.utils.aoa_to_sheet([[],[],[],[],[],['Prioridade GERAL','Produto','prio','Código (SKU)','Código Bruto','Média mensal','Cobertura Est. Virtual','Colocar OP'],...rows]),'Cobertura');
  return XLSX.write(book,{type:'buffer',bookType:'xlsx'});
}
test('médias da planilha completam a análise de brutos sem sobrepor o Tiny e podem ser atualizadas',async()=>{
  await orderFixture('COQUILHA 02');
  const file=coverageWorkbook([[1,'Hélice teste',1,'HE','COQUILHA 02',99],[2,'Hélice sem cadastro',2,'HR X','COQUILHA 03',40],[3,'Fornecedor',3,'HR N','nr 10',20.8]]);
  const preview=await loadBrutoPlanilha(file,{actor:'pcp',fileName:'PCP.xlsm'});
  assert.deepEqual([preview.helices,preview.codes,preview.monthlyTotal],[3,3,159.8]);
  assert.equal((await getBrutoAnalysis()).planilha,null);
  assert.equal((await loadBrutoPlanilha(file,{actor:'pcp',fileName:'PCP.xlsm',preview:false})).version,1);
  let analysis=await getBrutoAnalysis();
  const by=sku=>analysis.rows.find(row=>row.sku===sku);
  assert.equal(analysis.rows.length,24);
  assert.deepEqual([by('COQUILHA 02').monthly,by('COQUILHA 02').average_source,by('COQUILHA 02').stock],[99,'planilha',10]);
  assert.deepEqual([by('COQUILHA 03').monthly,by('COQUILHA 03').average_source,by('COQUILHA 03').need],[40,'planilha',100]);
  assert.deepEqual([by('NR 10').supplier,by('NR 10').need,by('NR 10').monthly],[true,0,20.8]);
  const update=coverageWorkbook([[1,'Hélice sem cadastro',1,'HR X','COQUILHA 03',300]]);
  assert.equal((await loadBrutoPlanilha(update,{actor:'pcp',fileName:'PCP2.xlsm',preview:false})).version,2);
  analysis=await getBrutoAnalysis();
  assert.deepEqual([by('COQUILHA 03').monthly,by('COQUILHA 03').need,analysis.planilha.fileName],[300,600,'PCP2.xlsm']);
  assert.equal((await admin.query("SELECT count(*)::int total FROM public.audit_log WHERE action='BRUTO_PLANILHA'")).rows[0].total,2);
});

import { cancelOrder, previewOrderCancel } from '../../server/order-cancel.js';
test('cancelar uma OP: só o lote escolhido, devolve o bruto não usinado uma única vez e mantém o registro',async()=>{
  const {product,raw}=await orderFixture('COQUILHA 02');
  await admin.query('UPDATE public.product_stock_balances SET physical_quantity=1000 WHERE product_id=$1',[raw.id]);
  let next=0;const id=()=>(++next).toString(16).padStart(32,'0');
  const stock=async()=>Number((await admin.query('SELECT physical_quantity FROM public.product_stock_balances WHERE product_id=$1',[raw.id])).rows[0].physical_quantity);
  const open=async quantity=>{const plan=await previewHeliceOrder(product.id,quantity);return (await openHeliceOrder(product.id,{quantity,requestId:id(),expectedPlan:plan.planToken},'ana')).order;};
  const incoming=async()=>(await getHeliceAnalysis()).items.find(item=>item.id===product.id).incoming_quantity;
  // 2 brutos por hélice (BOM): cancelada antes de qualquer etapa, volta tudo.
  const wrong=await open(350);
  assert.equal(await stock(),300);
  const plan=await previewOrderCancel(wrong.id);
  assert.deepEqual([plan.pieces,plan.returnable,plan.raws.map(item=>[item.sku,item.per_piece])],[350,350,[['COQUILHA 02',2]]]);
  const command={requestId:id(),version:plan.version,reason:'Quantidade digitada errada',returned:350};
  for(const [change,error] of [[{reason:' '},/motivo/],[{returned:351},/350 peças/],[{returned:-1},/zero ou mais/],[{version:9},{code:'ORDER_STALE'}]])await assert.rejects(cancelOrder(wrong.id,{...command,...change},'ana'),error);
  assert.equal(await stock(),300);
  const both=await Promise.all([cancelOrder(wrong.id,command,'ana'),cancelOrder(wrong.id,command,'ana')]);
  assert.deepEqual(both.map(result=>result.idempotent).sort(),[false,true]);
  assert.deepEqual([both[0].order.status,both[0].order.cancel_reason,await stock(),await incoming()],['cancelled','Quantidade digitada errada',1000,null]);
  await assert.rejects(cancelOrder(wrong.id,{...command,requestId:id(),version:2},'ana'),{code:'ORDER_NOT_CANCELLABLE'});
  await assert.rejects(executeHeliceOrder(wrong.id,{action:'report',requestId:id(),version:2,approved:350,scrap:0,waiting:0},'ana'));
  // Lote dividido: o já usinado não devolve bruto; o que ficou em espera na Usinagem devolve só o informado.
  const split=await open(100);
  assert.equal(await stock(),800);
  const {child}=await executeHeliceOrder(split.id,{action:'report',requestId:id(),version:1,approved:60,scrap:10,waiting:30,location:'Mesa'},'ana');
  assert.equal((await previewOrderCancel(split.id)).returnable,0);
  await assert.rejects(cancelOrder(split.id,{requestId:id(),version:2,reason:'teste',returned:1},'ana'),/não tem bruto/);
  await cancelOrder(split.id,{requestId:id(),version:2,reason:'Cliente desistiu'},'ana');
  assert.deepEqual([await stock(),await incoming()],[800,30]);
  assert.equal((await previewOrderCancel(child.id)).returnable,30);
  const done=(await cancelOrder(child.id,{requestId:id(),version:1,reason:'Cliente desistiu',returned:25},'ana')).order;
  assert.deepEqual([await stock(),await incoming(),done.previous_status,done.events.at(-1).raw_return[0].quantity],[850,null,'waiting',50]);
  // Bruto cancelado não mexe em estoque; as outras OPs e o saldo ficam como estavam.
  const kept=await open(5),bruto=(await openBrutoOrder(raw.id,{quantity:6,requestId:id()},'ana')).order;
  assert.equal((await previewOrderCancel(bruto.id)).returnable,0);
  await cancelOrder(bruto.id,{requestId:id(),version:1,reason:'Duplicada'},'ana');
  const orders=new Map((await listHeliceOrders()).map(order=>[order.id,order.status]));
  assert.deepEqual([orders.get(kept.id),orders.get(bruto.id),await stock()],['open','cancelled',840]);
  assert.ok(!(await getProductionBoard()).stages.flatMap(stage=>stage.cards).some(card=>card.id===bruto.id));
  assert.equal((await admin.query("SELECT count(*)::int total FROM public.audit_log WHERE action='CANCEL_OP'")).rows[0].total,4);
  await assert.rejects(cancelOrder('0'.repeat(36),{requestId:id(),version:1,reason:'teste'},'ana'),{code:'ORDER_NOT_FOUND'});
});
test('cancelar OP da planilha não devolve bruto, porque ela não deu baixa no sistema',async()=>{
  const {raw}=await orderFixture('COQUILHA 02');
  const file=pcpWorkbook([[null,'HÉLICE TESTE',null,'HE',null,null,null,null,20]]),who={actor:'pcp',fileName:'PCP.xlsm'};
  await importProductionLots(file,{...who,preview:false,expectedPlan:(await importProductionLots(file,who)).planToken});
  const [order]=await listHeliceOrders(),plan=await previewOrderCancel(order.id);
  assert.deepEqual([plan.returnable,plan.raws],[0,[]]);
  await cancelOrder(order.id,{requestId:'a'.repeat(32),version:order.version,reason:'Não existe na fábrica'},'pcp');
  assert.equal(Number((await admin.query('SELECT physical_quantity FROM public.product_stock_balances WHERE product_id=$1',[raw.id])).rows[0].physical_quantity),10);
});

import { cancelPurchaseOrder, closePurchaseOrder, createPurchaseOrder, exportPurchaseOrder, getPurchaseSuggestion, listPurchaseOrders, receivePurchaseOrder } from '../../server/purchase-orders.js';
test('ordem de compra dos brutos NR: sugestão por cobertura, OC para a Brandex, Excel e recebimento no estoque',async()=>{
  await orderFixture('COQUILHA 02');
  await loadBrutoPlanilha(coverageWorkbook([[1,'Hélice NR',1,'HR N','nr 10',120,0.5],[2,'Hélice NR 2',2,'HR M','nr 32',5,0.2],[3,'Hélice NR 3',3,'HR K','nr 44',30,4.5]]),{actor:'pcp',fileName:'PCP.xlsm',preview:false});
  let suggestion=await getPurchaseSuggestion();
  assert.deepEqual(suggestion.blocked.map(line=>[line.sku,line.suggested_quantity]).sort(),[['NR 10',240],['NR 32',10]]);
  const registration=await registerBrutoModels({preview:false},'pcp');
  assert.ok(registration.created.some(item=>item.primary_sku==='NR 10'));
  suggestion=await getPurchaseSuggestion();
  assert.deepEqual([suggestion.supplier.name,suggestion.supplier.registered],['Brandex',false]);
  assert.deepEqual(suggestion.lines.map(line=>[line.sku,line.quantity,line.priority]),[['NR 10',240,1],['NR 32',10,2]]);
  assert.equal((await getBrutoAnalysis()).rows.find(row=>row.sku==='NR 44').need,0);
  // NR sem sugestão pode ir na mesma OC, com vários itens.
  const nr44=suggestion.others.find(line=>line.sku==='NR 44');
  assert.equal(nr44.suggested_quantity,0);
  const nr10=suggestion.lines[0].product_id,nr32=suggestion.lines[1].product_id;
  const input={requestId:'f1'.repeat(16),lines:[{productId:nr10,quantity:250},{productId:nr32,quantity:0}],notes:'Urgente'};
  const {order,supplierCreated}=await createPurchaseOrder(input,'compras');
  assert.deepEqual([order.number,order.supplier.name,supplierCreated,order.lines.length,order.lines[0].quantity],['OC-000001','Brandex',true,1,250]);
  assert.equal((await createPurchaseOrder(input,'compras')).idempotent,true);
  await assert.rejects(createPurchaseOrder({...input,lines:[{productId:nr10,quantity:1}]},'compras'),{code:'PO_REQUEST_CONFLICT'});
  let row=(await getBrutoAnalysis()).rows.find(item=>item.sku==='NR 10');
  assert.deepEqual([row.on_order,row.need],[250,0]);
  const stock=async id=>Number((await admin.query('SELECT physical_quantity FROM public.product_stock_balances WHERE product_id=$1',[id])).rows[0].physical_quantity);
  const first={requestId:'f2'.repeat(16),version:1,lines:[{productId:nr10,quantity:100}],notes:'NF 1'};
  const partial=await receivePurchaseOrder(order.id,first,'estoque');
  assert.deepEqual([partial.order.status,await stock(nr10)],['partial',100]);
  // O recebimento guarda quem recebeu e a hora, também na leitura da lista e na auditoria.
  const [receipt]=(await listPurchaseOrders()).find(item=>item.id===order.id).events;
  assert.equal(receipt.actor,'estoque');assert.ok(Math.abs(Date.now()-Date.parse(receipt.at))<60000);
  assert.equal((await admin.query("SELECT actor FROM public.audit_log WHERE action='RECEIVE_PO'")).rows[0].actor,'estoque');
  assert.equal((await receivePurchaseOrder(order.id,first,'estoque')).idempotent,true);assert.equal(await stock(nr10),100);
  await assert.rejects(receivePurchaseOrder(order.id,{requestId:'f3'.repeat(16),version:2,lines:[{productId:nr10,quantity:151}]},'estoque'),/maior que o pendente/);
  await assert.rejects(cancelPurchaseOrder(order.id,{version:2},'compras'),/recebimento/);
  const done=await receivePurchaseOrder(order.id,{requestId:'f4'.repeat(16),version:2,lines:[{productId:nr10,quantity:150}]},'estoque');
  assert.deepEqual([done.order.status,await stock(nr10)],['received',250]);
  row=(await getBrutoAnalysis()).rows.find(item=>item.sku==='NR 10');
  assert.deepEqual([row.stock,row.on_order,row.need],[250,0,0]);
  const second=(await createPurchaseOrder({requestId:'f5'.repeat(16),lines:[{productId:nr32,quantity:100}]},'compras')).order;
  assert.equal(second.number,'OC-000002');
  assert.equal((await cancelPurchaseOrder(second.id,{version:1,reason:'teste'},'compras')).order.status,'cancelled');
  assert.equal((await getBrutoAnalysis()).rows.find(item=>item.sku==='NR 32').on_order,0);
  const several=(await createPurchaseOrder({requestId:'f6'.repeat(16),lines:[{productId:nr32,quantity:60},{productId:nr44.product_id,quantity:40}]},'compras')).order;
  assert.deepEqual(several.lines.map(line=>[line.sku,line.quantity,line.suggested_quantity,line.monthly]),[['NR 32',60,10,5],['NR 44',40,0,30]]);
  assert.deepEqual((await getBrutoAnalysis()).rows.filter(item=>['NR 32','NR 44'].includes(item.sku)).map(item=>[item.sku,item.on_order]).sort(),[['NR 32',60],['NR 44',40]]);
  const {buffer,fileName}=await exportPurchaseOrder(order.id);
  const sheet=XLSX.read(buffer).Sheets[order.number];
  assert.match(fileName,/OC-000001/);
  assert.ok(XLSX.utils.sheet_to_json(sheet,{header:1}).some(line=>line.includes('NR 10')&&line.includes(250)));
  assert.equal((await admin.query("SELECT count(*)::int total FROM public.product_suppliers WHERE legal_name='Brandex'")).rows[0].total,1);
  assert.equal((await admin.query("SELECT count(*)::int total FROM public.audit_log WHERE action IN ('OPEN_PO','RECEIVE_PO','CANCEL_PO')")).rows[0].total,6);
});

import { exportOpenPurchaseOrders } from '../../server/purchase-orders.js';
test('lista única das OCs em aberto da Brandex traz data, OC, código, descrição e pendente',async()=>{
  await orderFixture('COQUILHA 02');
  await loadBrutoPlanilha(coverageWorkbook([[1,'Hélice NR',1,'HR N','nr 10',120,0.5],[2,'Hélice NR 2',2,'HR M','nr 32',60,0.5]]),{actor:'pcp',fileName:'PCP.xlsm',preview:false});
  await registerBrutoModels({preview:false},'pcp');
  await assert.rejects(exportOpenPurchaseOrders('Brandex'),{code:'PO_NONE_OPEN'});
  const {lines}=await getPurchaseSuggestion();
  const [nr10,nr32]=['NR 10','NR 32'].map(sku=>lines.find(line=>line.sku===sku).product_id);
  const a=(await createPurchaseOrder({requestId:'a7'.repeat(16),lines:[{productId:nr10,quantity:300}]},'compras')).order;
  const b=(await createPurchaseOrder({requestId:'b7'.repeat(16),lines:[{productId:nr32,quantity:200}]},'compras')).order;
  const c=(await createPurchaseOrder({requestId:'c7'.repeat(16),lines:[{productId:nr32,quantity:50}]},'compras')).order;
  await receivePurchaseOrder(a.id,{requestId:'d7'.repeat(16),version:1,lines:[{productId:nr10,quantity:100}]},'estoque');
  await cancelPurchaseOrder(c.id,{version:1},'compras');
  const {buffer,orders,lines:count,fileName}=await exportOpenPurchaseOrders('brandex');
  assert.deepEqual([orders,count],[2,2]);assert.match(fileName,/OCs-em-aberto-Brandex/);
  const table=XLSX.utils.sheet_to_json(XLSX.read(buffer).Sheets['OCs em aberto'],{header:1});
  const header=table.findIndex(line=>line[0]==='Data');
  assert.deepEqual(table[header],['Data','OC','Código','Descrição','Quantidade']);
  assert.deepEqual(table.slice(header+1,header+3).map(line=>[line[1],line[2],line[4]]),[[a.number,'NR 10',200],[b.number,'NR 32',200]]);
  assert.ok(table[header+1][3].includes('NR 10'));
  assert.equal(table.at(-1)[4],400);
});

import { deactivateProduct, setProductStatus, setProductVisibility } from '../../server/product-catalog.js';
test('inativo pode ficar oculto das telas, escolhido item a item, e reativar volta a exibir',async()=>{
  await orderFixture('COQUILHA 02');
  await registerBrutoModels({preview:false},'pcp');
  const find=async sku=>(await admin.query('SELECT id,version,status,source_metadata FROM public.master_items WHERE primary_sku=$1',[sku])).rows[0];
  const c23=await find('COQUILHA 23'),c22=await find('COQUILHA 22');
  await deactivateProduct(c23.id,c23.version,'pcp',true);
  await deactivateProduct(c22.id,c22.version,'pcp');
  assert.deepEqual([(await find('COQUILHA 23')).source_metadata.hiddenWhenInactive,(await find('COQUILHA 22')).source_metadata.hiddenWhenInactive],[true,false]);
  let rows=(await getBrutoAnalysis()).rows;
  assert.equal(rows.some(row=>row.sku==='COQUILHA 23'),false);
  assert.deepEqual(rows.filter(row=>row.sku==='COQUILHA 22').map(row=>row.registered),[false]);
  const hidden=await find('COQUILHA 22');
  await setProductVisibility(hidden.id,true,hidden.version,'pcp');
  assert.equal((await getBrutoAnalysis()).rows.some(row=>row.sku==='COQUILHA 22'),false);
  const back=await find('COQUILHA 22');
  await setProductStatus(back.id,'active',back.version,'pcp');
  const active=await find('COQUILHA 22');
  assert.deepEqual([active.status,active.source_metadata.hiddenWhenInactive],['active',false]);
  await assert.rejects(setProductVisibility(active.id,true,active.version,'pcp'),/Somente itens inativos/);
  const c23now=await find('COQUILHA 23');
  await updateProduct(c23now.id,{sku:'COQUILHA 23',description:'Hélice bruta COQUILHA 23',itemType:'Hélice bruta',family:'brutos',unit:'UN',status:'active',version:Number(c23now.version)},'pcp');
  assert.equal((await find('COQUILHA 23')).source_metadata.hiddenWhenInactive,false);
  assert.ok((await getBrutoAnalysis()).rows.some(row=>row.sku==='COQUILHA 23'&&row.registered));
});

import { getBuchaAnalysis, importBuchaStart, loadBuchaPlanilha, openBuchaOrder, registerBuchaModels, saveBuchaSettings } from '../../server/bucha-analysis.js';
function buchaSheet(){
  const row=(left,helice=[],latao=[],resumo=[])=>{const r=Array(42).fill(null);left.forEach((v,i)=>{r[i]=v;});helice.forEach((v,i)=>{r[17+i]=v;});latao.forEach((v,i)=>{r[26+i]=v;});resumo.forEach((v,i)=>{r[35+i]=v;});return r;};
  const head=row(['Cód','Descrição','Retrabalho','Para Vulcanizar','Finalizada'],['Código hélice','Hélice','Bucha','Buchas por hélice'],['Cód bucha','Descrição','Diâmetro latão','Comp. bucha (mm)'],['Diâmetro','SKU Tiny','Estoque (m)']);
  const book=XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book,XLSX.utils.aoa_to_sheet([[],['x',null,null,'Cobertura (meses):',2],[],head,
    row(['HR BH 001','BUCHA YAMAHA 15',3,100,40],['HE','Hélice teste','BUCHA YAMAHA 15',1],['HR BH 001','B1','3/4"',78],['3/4"','HR LR 007',null]),
    row(['HR BH 002','BUCHA YAMAHA 25',0,0,0],[],['HR BH 002','B2','7/8"',73.8],['7/8"','HR LR 001',null]),
    row(['Total']),[],
    ['Data Pedido','OP','Prio','Decrição','Código (SKU)','ENTREGUE','Qtde','Data Entrega'],[46337,'002/26_01',1,'BUCHA YAMAHA 15','HR BH 001',null,60,null]]),'Estoque Buchas');
  return XLSX.write(book,{type:'buffer',bookType:'xlsx'});
}
test('buchas: cadastro, carga inicial, análise como a planilha, OP com crédito na Finalizada e latão',async()=>{
  await orderFixture('COQUILHA 02');
  const file=buchaSheet();
  assert.equal((await getBuchaAnalysis()).planilha,null);
  await loadBuchaPlanilha(file,{actor:'pcp',fileName:'PCP.xlsm',preview:false});
  const before=await importBuchaStart(file,{actor:'pcp',fileName:'PCP.xlsm'});
  assert.ok(before.blocked.some(item=>/sem cadastro/i.test(item.reason)));
  const reg=await registerBuchaModels({preview:false},'pcp');
  assert.deepEqual(reg.created.map(item=>item.primary_sku).sort(),['HR BH 001','HR BH 002']);
  const preview=await importBuchaStart(file,{actor:'pcp',fileName:'PCP.xlsm'});
  assert.deepEqual([preview.blocked.length,preview.byStage.map(stage=>stage.pieces),preview.finalizada.pieces],[0,[60,100,3],40]);
  await importBuchaStart(file,{actor:'pcp',fileName:'PCP.xlsm',preview:false,expectedPlan:preview.planToken});
  assert.equal((await importBuchaStart(file,{actor:'pcp',fileName:'PCP.xlsm',preview:false,expectedPlan:preview.planToken})).idempotent,true);
  let analysis=await getBuchaAnalysis();
  let b1=analysis.rows.find(row=>row.code==='HR BH 001');
  // HE: média 5 (Tiny), Estoque 1 = -10 → Prio2 < 1 → crítica = 1 × (5 − (−10)) = 15.
  assert.deepEqual([b1.finalizada,b1.open_orders,b1.vulcanizacao,b1.retrabalho,b1.consumption,b1.coverage,b1.critical,b1.urgent,b1.need],[40,60,100,3,5,8,15,false,0]);
  const l34=analysis.latao.find(row=>row.diameter==='3/4"');
  assert.deepEqual([l34.need_m,l34.status,l34.bars,l34.balance_m],[4.92,'INFORMAR',0,null]);
  await saveBuchaSettings({parameters:{targetMonths:50,barMeters:3,allowanceMm:4,latao:{'3/4"':10}},version:0},'pcp');
  analysis=await getBuchaAnalysis();b1=analysis.rows.find(row=>row.code==='HR BH 001');
  assert.deepEqual([b1.need,analysis.latao.find(row=>row.diameter==='3/4"').status],[50,'OK']);
  const {order}=await openBuchaOrder(b1.product_id,{quantity:10,requestId:'ab'.repeat(16)},'pcp');
  assert.deepEqual([order.number.startsWith('OPBU-'),order.current_stage.name],[true,'Aguardando matéria-prima']);
  await assert.rejects(executeHeliceOrder(order.id,{action:'report',requestId:'0a'.repeat(16),version:1,approved:10,scrap:0,waiting:0},'pcp'),/Iniciar usinagem/);
  await executeHeliceOrder(order.id,{action:'start',requestId:'0b'.repeat(16),version:1,quantity:10},'pcp');
  const stock=async()=>Number((await admin.query('SELECT physical_quantity FROM public.product_stock_balances WHERE product_id=$1',[b1.product_id])).rows[0].physical_quantity);
  let version=2;
  for(const [index,approved] of [[0,10],[1,9]].entries()){
    const result=await executeHeliceOrder(order.id,{action:'report',requestId:String(index+1).repeat(32).slice(0,32).replace(/./g,(c,i)=>'cdef'[index]),version,approved:approved[1],scrap:index===1?1:0,waiting:0,location:''},'pcp');
    version=result.order.version;
  }
  assert.equal(await stock(),49);
  assert.equal((await admin.query("SELECT count(*)::int total FROM public.audit_log WHERE action='CREDIT_BUCHA'")).rows[0].total,1);
  const board=await getProductionBoard();
  assert.ok(!board.stages.flatMap(stage=>stage.cards).some(card=>card.sku==='HR BH 001'));
  const other=buchaSheet();
  assert.equal((await importBuchaStart(other,{actor:'pcp',fileName:'Outra.xlsm',preview:false,expectedPlan:preview.planToken})).idempotent,true);
});

import { saveAverageSource } from '../../server/helice-analysis.js';
test('média de venda pela planilha substitui a do Tiny em todas as análises e volta ao Tiny',async()=>{
  await orderFixture('COQUILHA 02');
  let analysis=await getHeliceAnalysis();
  assert.deepEqual([analysis.averageSource.source,analysis.items[0].monthly_average,analysis.items[0].average_source],['tiny',5,'tiny']);
  await assert.rejects(saveAverageSource({source:'planilha',version:0},'pcp'),{code:'AVERAGE_PLANILHA_MISSING'});
  await loadBrutoPlanilha(coverageWorkbook([[1,'Hélice teste',1,'HE','COQUILHA 02',99]]),{actor:'pcp',fileName:'PCP.xlsm',preview:false});
  const defaulted=await getHeliceAnalysis();
  assert.deepEqual([defaulted.averageSource.source,defaulted.averageSource.version,defaulted.items[0].monthly_average],['planilha',0,99]);
  const saved=await saveAverageSource({source:'planilha',version:0},'pcp');
  assert.deepEqual([saved.source,saved.version,typeof saved.reviewAt,saved.overdue],['planilha',1,'string',false]);
  // Média parada: vence pela data da carga; confirmar a mesma fonte renova o prazo.
  await admin.query("UPDATE public.app_state SET value=jsonb_set(value::jsonb,'{changedAt}','\"2026-01-05T12:00:00.000Z\"')::text WHERE key='hrn_helice_average_source_v1'");
  await admin.query("UPDATE public.app_state SET value=jsonb_set(value::jsonb,'{imported_at}','\"2026-01-10T12:00:00.000Z\"')::text WHERE key='hrn_bruto_planilha_v1'");
  const stale=(await getHeliceAnalysis()).averageSource;
  assert.deepEqual([stale.reviewAt,stale.overdue],['2026-04-10',true]);
  assert.equal((await saveAverageSource({source:'planilha',version:1},'pcp')).overdue,false);
  await assert.rejects(saveAverageSource({source:'tiny',version:0},'outro'),{code:'AVERAGE_SOURCE_CONFLICT'});
  analysis=await getHeliceAnalysis();
  const item=analysis.items[0];
  assert.deepEqual([item.monthly_average,item.tiny_monthly_average,item.average_source,item.suggested_op],[99,5,'planilha',310]);
  assert.equal((await getBrutoAnalysis()).rows.find(row=>row.sku==='COQUILHA 02').monthly,99);
  assert.equal((await previewHeliceOrder(item.id,1)).suggestedQuantity,310);
  await saveAverageSource({source:'tiny',version:2},'pcp');
  assert.equal((await getHeliceAnalysis()).items[0].monthly_average,5);
  assert.equal((await getHeliceAnalysis()).averageSource.overdue,false);
  assert.equal((await admin.query("SELECT count(*)::int total FROM public.audit_log WHERE action='AVERAGE_SOURCE'")).rows[0].total,3);
});

import { importMonthlySales } from '../../server/sales-history.js';
import { getIdleHelices } from '../../server/idle-helices.js';
test('vendas mês a mês viram a média das hélices e dos suprimentos e mostram as paradas, sem mexer em estoque nem OP',async()=>{
  await orderFixture('COQUILHA 02');
  for(const [sku,description]of[['SPV 1','MANGUEIRA COMPLETA'],['SPV 2','MANGUEIRA 5/16 - RV']])await createProduct({sku,family:'componentes',description,unit:'UN',itemType:'Componente',status:'active'},'pcp');
  const plan_=supplySheet({items:[['SPV 1','MANGUEIRA COMPLETA','SHEILA'],['SPV 2','MANGUEIRA 5/16 - RV','ALBERTO']],averages:[['SPV 1',10],['SPV 2',110]]}),supplyPlan=await importSupplySheet(plan_,{actor:'pcp',fileName:'sup.xlsx'});
  await importSupplySheet(plan_,{actor:'pcp',fileName:'sup.xlsx',preview:false,expectedPlan:supplyPlan.planToken});
  const supplies=async()=>{const {rows,sales}=await getSupplyAnalysis();return [...['SPV 1','SPV 2'].map(sku=>{const row=rows.find(entry=>entry.sku===sku);return [row.monthly,row.other_use];}),sales&&[sales.from,sales.to]];};
  assert.deepEqual(await supplies(),[[10,0],[110,0],null]);
  assert.deepEqual(await getIdleHelices(),{history:null,items:[]});
  await assert.rejects(saveAverageSource({source:'vendas',version:0},'pcp'),{code:'AVERAGE_SALES_MISSING'});
  const now=new Date('2026-12-31T15:00:00Z'),head=['SKU','Produto','jan/26','fev/26','mar/26','abr/26','mai/26','jun/26','jul/26','ago/26','set/26','out/26','nov/26','dez/26'];
  const book=XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book,XLSX.utils.aoa_to_sheet([head,['he','Hélice teste',100,100,100,100,100,100,100,400,0,0,0,7],['SPV 1','Mangueira',...Array(11).fill(20),0],['SPV 2','Mangueira 5/16',...Array(11).fill(40),0]]),'Planilha1');
  const file=XLSX.write(book,{type:'buffer',bookType:'xlsx'}),uses=[...Array(7).fill('usar'),'antecipada','usar','usar','usar','fora'];
  const preview=await importMonthlySales(file,{actor:'pcp',fileName:'vendas.xlsx',now,uses});
  assert.deepEqual([preview.helices,preview.without,preview.average,preview.months.at(-1).use],[1,[],91,'fora']);
  assert.equal((await getHeliceAnalysis()).averageSource.vendas,null);
  await assert.rejects(importMonthlySales(file,{actor:'pcp',now,uses,preview:false,expectedPlan:'x'}),{code:'SALES_STALE'});
  const before=(await getHeliceAnalysis()).items[0];
  await importMonthlySales(file,{actor:'pcp',fileName:'vendas.xlsx',now,uses,preview:false,expectedPlan:preview.planToken});
  const analysis=await getHeliceAnalysis(),item=analysis.items[0];
  assert.deepEqual([analysis.averageSource.source,item.average_source,item.monthly_average,item.tiny_monthly_average],['vendas','vendas',90.91,5]);
  // Suprimentos na mesma fonte; a saída que não é venda (110 − 40) continua contando.
  assert.deepEqual(await supplies(),[[20,0],[110,70],['2026-01','2026-11']]);
  assert.deepEqual([item.physical_quantity,item.incoming_quantity],[before.physical_quantity,before.incoming_quantity]);
  assert.equal((await getBrutoAnalysis()).rows.find(row=>row.sku==='COQUILHA 02').monthly,90.91);
  const idle=await getIdleHelices(now);
  assert.deepEqual([idle.items[0].sku,idle.items[0].idle,idle.items[0].last,idle.items[0].season,idle.items[0].decision],['HE',3,'2026-08',300,'produzir']);
  assert.equal('items' in idle.history,false);
  assert.equal((await saveAverageSource({source:'tiny',version:analysis.averageSource.version},'pcp')).source,'tiny');
  assert.equal((await getHeliceAnalysis()).items[0].monthly_average,5);
  assert.deepEqual(await supplies(),[[10,0],[110,0],null]);
  const audit=(await admin.query("SELECT payload FROM public.audit_log WHERE action='VENDAS_MENSAIS'")).rows;
  assert.deepEqual([audit.length,JSON.parse(audit[0].payload).items],[1,3]);
});

import { createLataoOrder, receiveLataoOrder } from '../../server/purchase-orders.js';
import { adjustLataoStock } from '../../server/latao-stock.js';
import { readBuchaSupply } from '../../server/bucha-stock.js';
test('latão: OC em barras com buchas, entrada com nota fiscal e baixa única ao apontar a usinagem da bucha',async()=>{
  await orderFixture('COQUILHA 02');
  const file=buchaSheet();
  await loadBuchaPlanilha(file,{actor:'pcp',fileName:'PCP.xlsm',preview:false});
  await registerBuchaModels({preview:false},'pcp');
  const start=await importBuchaStart(file,{actor:'pcp',fileName:'PCP.xlsm'});
  await importBuchaStart(file,{actor:'pcp',fileName:'PCP.xlsm',preview:false,expectedPlan:start.planToken});
  const latao=async()=>(await getBuchaAnalysis()).latao.find(row=>row.diameter==='3/4"');
  await saveBuchaSettings({parameters:{targetMonths:2,barMeters:3,allowanceMm:4,latao:{'3/4':7}},version:0},'pcp');
  assert.equal((await latao()).stock_m,7);
  await adjustLataoStock({balances:{'3/4"':2},version:0},'pcp');
  await assert.rejects(adjustLataoStock({balances:{'3/4"':9},version:0},'outro'),{code:'LATAO_STOCK_CONFLICT'});
  assert.deepEqual([(await latao()).balance_m,(await latao()).bars],[-2.92,1]);
  const input={requestId:'a9'.repeat(16),diameter:'3/4"',meters:10,buchas:['HR BH 001'],notes:'Entregar pela manhã'};
  await assert.rejects(createLataoOrder({...input,buchas:['HR BH 002']},'compras'),/não usa o latão/);
  await assert.rejects(createLataoOrder({...input,buchas:[]},'compras'),/para quais buchas/);
  const {order}=await createLataoOrder(input,'compras'),line=order.lines[0];
  assert.deepEqual([order.number,line.sku,line.quantity,line.bars,line.bar_note,line.buchas.map(item=>item.code),order.supplier.name],['OC-000001','HR LR 007',12,4,'4 barras de 3 metros',['HR BH 001'],'Fornecedor a definir']);
  assert.equal((await createLataoOrder(input,'compras')).idempotent,true);
  assert.deepEqual([(await latao()).on_order_m,(await latao()).status],[12,'OK']);
  const sheet=XLSX.utils.sheet_to_json(XLSX.read((await exportPurchaseOrder(order.id)).buffer).Sheets[order.number],{header:1});
  assert.ok(sheet.some(row=>row.includes('HR LR 007')&&row.includes('4 barras de 3 metros')&&String(row[4]).includes('HR BH 001')));
  await assert.rejects(exportOpenPurchaseOrders('Fornecedor a definir'),{code:'PO_NONE_OPEN'});
  await assert.rejects(receiveLataoOrder(order.id,{requestId:'b9'.repeat(16),version:1,meters:6,costKg:50},'estoque'),/nota fiscal/);
  const receipt={requestId:'b9'.repeat(16),version:1,meters:6,invoice:'12345',costKg:50};
  await assert.rejects(receiveLataoOrder(order.id,{...receipt,costKg:undefined},'estoque'),/custo por kg/);
  assert.equal((await receiveLataoOrder(order.id,receipt,'estoque')).order.status,'partial');
  assert.equal((await receiveLataoOrder(order.id,receipt,'estoque')).idempotent,true);
  assert.deepEqual([(await latao()).stock_m,(await latao()).on_order_m],[8,6]);
  await assert.rejects(receiveLataoOrder(order.id,{requestId:'c9'.repeat(16),version:2,meters:7,invoice:'1',costKg:50},'estoque'),{code:'PO_EXCESS'});
  assert.equal((await receiveLataoOrder(order.id,{requestId:'c9'.repeat(16),version:2,meters:6,invoice:'12346',costKg:50},'estoque')).order.status,'received');
  assert.equal((await latao()).stock_m,14);
  // OP nova de 100 pç: 10 refugadas na usinagem e 20 separadas em espera. Só o apontamento da usinagem baixa, uma única vez.
  const b1=(await getBuchaAnalysis()).rows.find(row=>row.code==='HR BH 001');
  const opened=(await openBuchaOrder(b1.product_id,{quantity:100,requestId:'d9'.repeat(16)},'pcp')).order;
  const report=(id,version,request,approved,scrap=0,waiting=0)=>executeHeliceOrder(id,{action:'report',requestId:request.repeat(16),version,approved,scrap,waiting,location:waiting?'Mesa':''},'pcp');
  await executeHeliceOrder(opened.id,{action:'start',requestId:'e7'.repeat(16),version:1,quantity:100},'pcp');
  assert.equal((await latao()).stock_m,14);
  const split=await report(opened.id,2,'e9',70,10,20);
  assert.deepEqual([split.order.current_stage.name,split.order.events.at(-1).latao[0].meters,(await latao()).stock_m],['Vulcanização',6.56,7.44]);
  await report(opened.id,2,'e9',70,10,20);
  assert.equal((await latao()).stock_m,7.44);
  const finished=await report(opened.id,3,'a8',70);
  assert.deepEqual([finished.order.status,finished.order.events.at(-1).latao],['completed',undefined]);
  assert.equal((await latao()).stock_m,7.44);
  await executeHeliceOrder(split.child.id,{action:'release',requestId:'b8'.repeat(16),version:1},'pcp');
  await report(split.child.id,2,'c8',0,20);
  assert.equal((await latao()).stock_m,5.8);
  // Peças que a carga inicial trouxe já usinadas não baixam latão.
  const imported=(await listHeliceOrders()).find(item=>item.kind==='bucha'&&item.origin?.type==='planilha_estoque'&&item.quantity===3);
  await report(imported.id,1,'d8',3);
  const after=await getBuchaAnalysis();
  assert.equal(after.latao.find(row=>row.diameter==='3/4"').stock_m,5.8);
  assert.deepEqual(after.lataoMovements.map(item=>item.type),['baixa','baixa','entrada','entrada','ajuste']);
  assert.equal(after.lataoMovements[2].invoice,'12346');
  assert.equal((await admin.query("SELECT count(*)::int total FROM public.audit_log WHERE action IN ('LATAO_IN','LATAO_OUT','LATAO_ADJUST')")).rows[0].total,5);
});

test('latão: uma OC com vários diâmetros e nota fiscal dando entrada em cada um',async()=>{
  await orderFixture('COQUILHA 02');
  await loadBuchaPlanilha(buchaSheet(),{actor:'pcp',fileName:'PCP.xlsm',preview:false});
  await registerBuchaModels({preview:false},'pcp');
  await adjustLataoStock({balances:{'3/4"':1,'7/8"':0},version:0},'pcp');
  const lines=[{diameter:'3/4"',meters:7,buchas:['HR BH 001']},{diameter:'7/8"',meters:3,buchas:['HR BH 002']}],input={requestId:'1b'.repeat(16),lines};
  await assert.rejects(createLataoOrder({...input,lines:[]},'compras'),/ao menos um latão/);
  await assert.rejects(createLataoOrder({...input,lines:[lines[0],lines[0]]},'compras'),/repetido/);
  await assert.rejects(createLataoOrder({...input,lines:[lines[0],{...lines[1],buchas:[]}]},'compras'),/para quais buchas/);
  const {order}=await createLataoOrder(input,'compras');
  assert.deepEqual(order.lines.map(line=>[line.sku,line.quantity,line.bars,line.buchas.map(item=>item.code)]),[['HR LR 007',9,3,['HR BH 001']],['HR LR 001',3,1,['HR BH 002']]]);
  assert.equal((await createLataoOrder(input,'compras')).idempotent,true);
  await assert.rejects(createLataoOrder({...input,lines:[lines[0]]},'compras'),{code:'PO_REQUEST_CONFLICT'});
  const latao=async()=>(await getBuchaAnalysis()).latao.map(row=>[row.diameter,row.stock_m,row.on_order_m]);
  assert.deepEqual(await latao(),[['3/4"',1,9],['7/8"',0,3]]);
  const sheet=XLSX.utils.sheet_to_json(XLSX.read((await exportPurchaseOrder(order.id)).buffer).Sheets[order.number],{header:1});
  assert.ok(sheet.some(row=>row.includes('Total')&&row.includes(12)&&row.includes('4 barras')));
  const receive=(request,version,received,invoice='900')=>receiveLataoOrder(order.id,{requestId:request.repeat(16),version,invoice,lines:received.map(line=>({...line,costKg:50}))},'estoque');
  await assert.rejects(receiveLataoOrder(order.id,{requestId:'2b'.repeat(16),version:1,invoice:'900',meters:3},'estoque'),/cada latão/);
  // Um latão acima do pendente recusa a nota inteira: nada entra no estoque.
  await assert.rejects(receive('2b',1,[{diameter:'3/4"',meters:6},{diameter:'7/8"',meters:4}]),/maior que o pendente/);
  await assert.rejects(receive('2b',1,[{diameter:'1"',meters:1}]),/não pertence/);
  assert.deepEqual(await latao(),[['3/4"',1,9],['7/8"',0,3]]);
  const first=[{diameter:'3/4"',meters:6},{diameter:'7/8"',meters:3}];
  assert.deepEqual([(await receive('2b',1,first)).order.status,(await receive('2b',1,first)).idempotent],['partial',true]);
  await assert.rejects(receive('2b',1,[first[0]]),{code:'PO_REQUEST_CONFLICT'});
  assert.deepEqual(await latao(),[['3/4"',7,3],['7/8"',3,0]]);
  const done=await receive('3b',2,[{diameter:'3/4"',meters:3}],'901');
  assert.deepEqual([done.order.status,done.order.events.map(event=>[event.invoice,event.meters])],['received',[['900',9],['901',3]]]);
  assert.ok(done.order.events.every(event=>event.actor==='estoque'&&Math.abs(Date.now()-Date.parse(event.at))<60000));
  assert.deepEqual((await getBuchaAnalysis()).lataoMovements.filter(item=>item.type==='entrada').map(item=>[item.diameter,item.meters,item.invoice]).sort(),[['3/4"',3,'901'],['3/4"',6,'900'],['7/8"',3,'900']]);
});

test('peças a mais que a OP: bucha e bruto seguem e entram no estoque; hélice recusa',async()=>{
  const {product,raw}=await orderFixture('COQUILHA 02');
  await loadBuchaPlanilha(buchaSheet(),{actor:'pcp',fileName:'PCP.xlsm',preview:false});
  await registerBuchaModels({preview:false},'pcp');
  await adjustLataoStock({balances:{'3/4"':20},version:0},'pcp');
  const act=(id,version,request,input)=>executeHeliceOrder(id,{requestId:request.repeat(16),version,location:'',...input},'pcp');
  const report=(id,version,request,approved,rest={})=>act(id,version,request,{action:'report',approved,scrap:0,waiting:0,...rest});
  const stock=async id=>Number((await admin.query('SELECT physical_quantity FROM public.product_stock_balances WHERE product_id=$1',[id])).rows[0].physical_quantity);
  const bucha=(await getBuchaAnalysis()).rows.find(row=>row.code==='HR BH 001'),before=await stock(bucha.product_id);
  const {order}=await openBuchaOrder(bucha.product_id,{quantity:100,requestId:'1c'.repeat(16)},'pcp');
  await act(order.id,1,'2c',{action:'start',quantity:100});
  await assert.rejects(report(order.id,2,'3c',110),/Distribua as 100 peças/);
  await assert.rejects(report(order.id,2,'3c',110,{extra:9}),/Distribua as 109 peças/);
  await assert.rejects(report(order.id,2,'3c',99,{extra:-1}),/não negativas/);
  // Usinagem: 110 peças contadas (10 a mais), 2 em refugo. O latão baixa das 110.
  const cut=await report(order.id,2,'4c',108,{scrap:2,extra:10});
  assert.deepEqual([cut.order.quantity,cut.order.remaining_quantity,cut.order.events.at(-1).extra,cut.order.events.at(-1).latao[0].meters],[100,108,10,9.02]);
  assert.equal((await report(order.id,2,'4c',108,{scrap:2,extra:10})).idempotent,true);
  await assert.rejects(report(order.id,2,'4c',109,{scrap:2,extra:11}),{code:'ORDER_REQUEST_CONFLICT'});
  // Vulcanização: mais 3, sem baixar latão; as aprovadas entram no estoque uma vez, mesmo em produto que nunca teve saldo (NULL).
  assert.equal((await admin.query('SELECT physical_quantity FROM public.product_stock_balances WHERE product_id=$1',[bucha.product_id])).rows[0].physical_quantity,null);
  const done=await report(order.id,3,'5c',111,{extra:3});
  assert.deepEqual([done.order.status,done.order.finished_quantity,done.order.events.at(-1).latao,done.order.events.at(-1).stock_credit.previous,done.order.events.at(-1).stock_credit.current,await stock(bucha.product_id)-before],['completed',111,undefined,0,111,111]);
  assert.equal(JSON.parse((await admin.query("SELECT payload::text FROM public.audit_log WHERE action='REPORT_OP_STAGE' ORDER BY id DESC LIMIT 1")).rows[0].payload).extra,3);
  const casting=(await openBrutoOrder(raw.id,{quantity:12,requestId:'6c'.repeat(16)},'pcp')).order,initial=await stock(raw.id);
  const cast=await report(casting.id,1,'7c',10,{waiting:5,location:'Mesa',extra:3});
  assert.deepEqual([cast.order.remaining_quantity,cast.child.quantity],[10,5]);
  await report(casting.id,2,'8c',11,{extra:1});
  assert.equal(await stock(raw.id)-initial,11);
  const plan=await previewHeliceOrder(product.id,5),helice=(await openHeliceOrder(product.id,{quantity:5,requestId:'9c'.repeat(16),expectedPlan:plan.planToken},'pcp')).order;
  await assert.rejects(report(helice.id,1,'ac',6,{extra:1}),/bruto ou de bucha/);
});

import { getBuchaBoard } from '../../server/bucha-board.js';
test('quadro das buchas: aguardando matéria-prima, início parcial, retrabalho à parte e OP no formato anterior',async()=>{
  await orderFixture('COQUILHA 02');
  const file=buchaSheet();
  await loadBuchaPlanilha(file,{actor:'pcp',fileName:'PCP.xlsm',preview:false});
  await registerBuchaModels({preview:false},'pcp');
  const start=await importBuchaStart(file,{actor:'pcp',fileName:'PCP.xlsm'});
  await importBuchaStart(file,{actor:'pcp',fileName:'PCP.xlsm',preview:false,expectedPlan:start.planToken});
  const board=async()=>Object.fromEntries((await getBuchaBoard()).stages.map(stage=>[stage.key,stage.pieces]));
  assert.deepEqual(await board(),{aguardando:0,usinagem:60,vulcanizacao:100,recebimento:0,estoque:40,retrabalho:3});
  await adjustLataoStock({balances:{'3/4"':8},version:0},'pcp');
  await createLataoOrder({requestId:'1a'.repeat(16),diameter:'3/4"',meters:6,buchas:['HR BH 001']},'compras');
  const b1=(await getBuchaAnalysis()).rows.find(row=>row.code==='HR BH 001');
  const {order}=await openBuchaOrder(b1.product_id,{quantity:100,requestId:'2a'.repeat(16)},'pcp');
  let view=await getBuchaBoard();
  // 8 m − 4,92 m da OP em usinagem = 3,08 m livres; a OP usa 8,2 m e a OC de 6 m cobre o resto.
  assert.deepEqual(view.stages[0].cards.map(card=>[card.id,card.materials[0].need_m,card.materials[0].missing_m,card.materials[0].status]),[[order.id,8.2,6,'COMPRADO']]);
  assert.deepEqual(view.purchases.map(line=>[line.number,line.pending_m,line.buchas]),[['OC-000001',6,['HR BH 001']]]);
  const act=(id,version,request,input)=>executeHeliceOrder(id,{requestId:request.repeat(16),version,...input},'pcp');
  await assert.rejects(act(order.id,1,'3a',{action:'start',quantity:101}),/100 peças aguardando/);
  await assert.rejects(act(order.id,1,'3a',{action:'hold'}),/Só volta/);
  const started=await act(order.id,1,'3b',{action:'start',quantity:40});
  assert.equal((await act(order.id,1,'3b',{action:'start',quantity:40})).idempotent,true);
  assert.deepEqual([started.order.current_stage.name,started.order.remaining_quantity,started.child.current_stage.name,started.child.quantity,started.child.status],['Usinagem',40,'Aguardando matéria-prima',60,'open']);
  assert.deepEqual(await board(),{aguardando:60,usinagem:100,vulcanizacao:100,recebimento:0,estoque:40,retrabalho:3});
  assert.equal((await getBuchaAnalysis()).latao.find(row=>row.diameter==='3/4"').need_m,13.12);
  // Volta para aguardando e inicia de novo; depois do primeiro apontamento não volta mais.
  await act(order.id,2,'3c',{action:'hold'});
  assert.equal((await board()).aguardando,100);
  await act(order.id,3,'3d',{action:'start',quantity:40});
  const report={action:'report',approved:30,scrap:2,waiting:3,location:'Mesa',rework:5};
  await assert.rejects(act(order.id,4,'3e',{...report,rework:4}),/retrabalho e espera/);
  const reported=await act(order.id,4,'3f',report);
  // Baixa das 37 peças cortadas (30 + 2 de refugo + 5 de retrabalho); as 3 em espera ainda não.
  assert.equal(reported.order.events.at(-1).latao[0].meters,3.034);
  const [waiting,rework]=reported.children;
  assert.deepEqual([waiting.number,waiting.status,rework.number,rework.status,rework.current_stage.name,rework.quantity,new Set([started.child.number,waiting.number,rework.number]).size],[order.number+'.2','waiting',order.number+'.3','open','Em retrabalho',5,3]);
  await assert.rejects(act(order.id,5,'4a',{action:'hold'}),/Só volta/);
  await assert.rejects(act(rework.id,1,'4b',{action:'report',approved:4,scrap:0,waiting:0,rework:1}),/só pode ser separado/);
  assert.equal((await act(rework.id,1,'4c',{action:'report',approved:5,scrap:0,waiting:0})).order.current_stage.name,'Vulcanização');
  const done=await act(order.id,5,'4d',{action:'report',approved:30,scrap:0,waiting:0});
  // Vulcanização e retrabalho não consomem latão.
  assert.deepEqual([done.order.status,done.order.events.at(-1).stock_credit.quantity,done.order.events.at(-1).latao],['completed',30,undefined]);
  const reworked=await act(rework.id,2,'4e',{action:'report',approved:5,scrap:0,waiting:0});
  assert.deepEqual([reworked.order.status,reworked.order.events.some(event=>event.latao)],['completed',false]);
  const metal=(await getBuchaAnalysis()).latao.find(row=>row.diameter==='3/4"');
  // Restam 60 aguardando, 60 da planilha em usinagem e 3 em espera: 123 × 82 mm.
  assert.deepEqual([metal.stock_m,metal.need_m],[4.966,10.086]);
  assert.deepEqual(await board(),{aguardando:60,usinagem:63,vulcanizacao:100,recebimento:0,estoque:75,retrabalho:3});
  // OP gravada no formato anterior (retrabalho obrigatório no fim): termina na vulcanização e pode voltar para aguardando.
  const imported=(await listHeliceOrders()).filter(item=>item.origin?.type?.startsWith('planilha'));
  const legacy=[['BUC-01','Usinagem'],['BUC-02','Vulcanização'],['BUC-03','Em retrabalho']].map(([code,name],index)=>({id:null,sequence:index+1,code,name,instructions:null}));
  for(const [quantity,count] of [[60,0],[100,1],[3,2]]){
    const item=imported.find(entry=>entry.quantity===quantity);
    await admin.query("UPDATE public.app_state SET value=(value::jsonb||$2::jsonb)::text WHERE value::jsonb->>'id'=$1 AND key LIKE 'hrn_helice_order_v1:%'",[item.id,JSON.stringify({routing:legacy,completed_stage_count:count,current_stage:legacy[count]})]);
  }
  assert.deepEqual(await board(),{aguardando:60,usinagem:63,vulcanizacao:100,recebimento:0,estoque:75,retrabalho:3});
  const byQuantity=quantity=>imported.find(entry=>entry.quantity===quantity).id;
  assert.equal((await act(byQuantity(60),1,'5a',{action:'hold'})).order.current_stage.name,'Aguardando matéria-prima');
  assert.equal((await act(byQuantity(60),2,'5b',{action:'start',quantity:60})).order.current_stage.name,'Usinagem');
  assert.equal((await act(byQuantity(100),1,'5c',{action:'report',approved:100,scrap:0,waiting:0})).order.status,'completed');
  assert.equal((await act(byQuantity(3),1,'5d',{action:'report',approved:3,scrap:0,waiting:0})).order.status,'completed');
  assert.deepEqual(await board(),{aguardando:60,usinagem:63,vulcanizacao:0,recebimento:0,estoque:178,retrabalho:0});
  // Cancelar uma OP de bucha tira só ela da produção e não muda o estoque.
  await cancelOrder(byQuantity(60),{requestId:'6a'.repeat(16),version:3,reason:'Duplicada'},'tela');
  assert.deepEqual(await board(),{aguardando:60,usinagem:3,vulcanizacao:0,recebimento:0,estoque:178,retrabalho:0});
});

import { getBrutoPriorities } from '../../server/bruto-analysis.js';
test('prioridade das OPs de bruto: conta o que as hélices vão usar e não duplica a OP de hélice já aberta',async()=>{
  const {product,raw}=await orderFixture('COQUILHA 02');
  assert.deepEqual((await getBrutoPriorities()).rows,[]);
  assert.ok((await getBrutoPriorities()).without_order.some(row=>row.sku==='COQUILHA 02'));
  await openBrutoOrder(raw.id,{quantity:12,requestId:'7a'.repeat(16)},'pcp');
  const view=async()=>{const row=(await getBrutoPriorities()).rows[0];return [row.sku,row.priority,row.level,row.in_production,row.stock,row.helice_demand,row.missing,row.missing_after_casting];};
  // Estoque 10; a hélice precisa abrir 40 (média 5 × 5 meses + 10 em falta): faltam 30 e a fundição de 12 ainda deixa 18.
  assert.deepEqual(await view(),['COQUILHA 02',1,'alta',12,10,40,30,18]);
  // OP de 5 hélices (2 brutos cada no cadastro de teste) baixa os 10 do estoque e reduz o que falta abrir: a falta continua 30, sem contar duas vezes.
  const plan=await previewHeliceOrder(product.id,5);
  await openHeliceOrder(product.id,{quantity:5,requestId:'7b'.repeat(16),expectedPlan:plan.planToken},'pcp');
  assert.deepEqual(await view(),['COQUILHA 02',1,'alta',12,0,30,30,18]);
  // O Quadro de prioridades mostra a mesma prioridade, também com médias e vínculos vindos da planilha.
  await loadBrutoPlanilha(coverageWorkbook([[1,'Hélice da planilha',1,'HP','COQUILHA 02',40]]),{actor:'pcp',fileName:'PCP.xlsm',preview:false});
  const [row]=(await getBrutoPriorities()).rows,card=(await getProductionBoard()).stages[0].cards.find(item=>item.kind==='bruto');
  assert.ok(row.used_by.includes('HP'));
  assert.deepEqual([card.stage_priority,card.level,card.helice_demand,card.missing,card.monthly_average],[row.stage_priority,row.level,row.helice_demand,row.missing,row.monthly]);
});

import { getFlowPlan } from '../../server/helice-order-execution.js';
test('Estoque usinado: só vai para a Pintura o que a cobertura pede; o resto fica na etapa e segue previsto',async()=>{
  const {product,raw}=await orderFixture();
  await admin.query('UPDATE public.product_stock_balances SET physical_quantity=400 WHERE product_id=$1',[raw.id]);
  const plan=await previewHeliceOrder(product.id,100);
  const {order}=await openHeliceOrder(product.id,{quantity:100,requestId:'8a'.repeat(16),expectedPlan:plan.planToken},'pcp');
  const send=(id,version,request,approved,fields={})=>executeHeliceOrder(id,{action:'report',requestId:request.repeat(16),version,approved,scrap:0,waiting:0,location:'',...fields},'operador');
  await assert.rejects(send(order.id,1,'8b',100,{limitReason:'x'}),/tem limite/);
  assert.equal(await getFlowPlan(order.id),null);
  await send(order.id,1,'8b',100);
  // Físico 6 − vendido 16 = −10; média 5: repõe até 5 meses (35), mas a Pintura recebe no mínimo 50.
  assert.deepEqual((({send,hold,coverage,ahead})=>[send,hold,coverage,ahead])(await getFlowPlan(order.id)),[50,50,-2,0]);
  assert.equal((await getProductionBoard()).stages[4].cards[0].flow.send,50);
  await assert.rejects(send(order.id,2,'8c',100),{code:'STAGE_LIMIT'});
  await assert.rejects(send(order.id,2,'8c',0,{held:100}),/não há o que registrar/);
  await assert.rejects(send(order.id,2,'8c',40,{held:50}),/Distribua/);
  await assert.rejects(send(order.id,2,'8c',40,{held:60}),{code:'PAINT_MIN_LOT',status:409});
  const sent=await send(order.id,2,'8d',50,{held:50}),[rest]=sent.children;
  assert.deepEqual([sent.order.current_stage.name,sent.order.remaining_quantity,rest.status,rest.current_stage.name,rest.remaining_quantity],['Pintura',50,'open','Estoque usinado',50]);
  assert.equal((await getHeliceAnalysis()).items.find(item=>item.id===product.id).incoming_quantity,100);
  // −10 + 50 na Pintura = 8 meses: segura, a não ser com motivo registrado.
  assert.deepEqual((({send,coverage,ahead})=>[send,coverage,ahead])(await getFlowPlan(rest.id)),[0,8,50]);
  await assert.rejects(send(rest.id,1,'8e',50),{code:'STAGE_LIMIT'});
  const forced=(await send(rest.id,1,'8f',20,{held:30,limitReason:'Pedido novo'})).order.events.at(-1);
  assert.deepEqual([forced.flow.limit,forced.flow.reason,forced.flow.min_lot,forced.held],[0,'Pedido novo',50,30]);
  assert.equal((await listHeliceOrders()).filter(item=>item.product_id===product.id).reduce((sum,item)=>sum+item.remaining_quantity,0),100);
});

import { getProductionForecast } from '../../server/production-board.js';
import { CAPACITY_DEFAULTS, saveCapacity } from '../../server/production-forecast.js';
test('entrada prevista: usa a capacidade salva, com versão e auditoria, sem alterar a OP',async()=>{
  const {product,raw}=await orderFixture();
  await admin.query('UPDATE public.product_stock_balances SET physical_quantity=400 WHERE product_id=$1',[raw.id]);
  const plan=await previewHeliceOrder(product.id,40);
  const {order}=await openHeliceOrder(product.id,{quantity:40,requestId:'9a'.repeat(16),expectedPlan:plan.planToken},'pcp');
  const forecast=async()=>(await getProductionForecast()).orders[order.id],first=await forecast();
  assert.deepEqual([first.status,first.pieces,first.hold],['dated',40,0]);
  assert.equal((await getProductionBoard()).capacity.version,0);
  // Carga por etapa: a OP nova soma da usinagem em diante; com roteiro próprio, nas etapas dele.
  const load=(await getProductionForecast()).load;
  assert.deepEqual(load.stages.map(row=>[row.stage,row.pieces]),[[1,0],[2,0],[4,40],[6,40],[7,40],[8,40]]);
  assert.deepEqual([load.new_order,load.routes],[[4,5,6,7,8],{}]);
  const stages={...CAPACITY_DEFAULTS,4:{monthly:21,days:0}};
  assert.deepEqual((await getProductionBoard()).capacity.stop,{from:'2026-12-19',to:'2027-01-05'});
  const saved=await saveCapacity({stages,stop:null,version:0},'pcp');
  assert.equal((await getProductionBoard()).capacity.stop,null);
  assert.deepEqual([saved.version,saved.updatedBy,saved.stages[4].monthly],[1,'pcp',21]);
  await assert.rejects(saveCapacity({stages,version:0},'outro'),{code:'CAPACITY_CONFLICT'});
  assert.ok((await forecast()).date>first.date);
  const away={from:'2026-01-01',to:'2026-12-31'};
  await assert.rejects(saveCapacity({stages,stop:{from:'2026-12-31',to:'2026-01-01'},version:1},'pcp'),/parada/);
  assert.deepEqual((await saveCapacity({stages:CAPACITY_DEFAULTS,stop:away,version:1},'pcp')).stop,away);
  assert.equal((await admin.query("SELECT count(*)::int AS n FROM public.audit_log WHERE state_key='hrn_stage_capacity_v1'")).rows[0].n,2);
  assert.equal((await listHeliceOrders()).find(item=>item.id===order.id).version,order.version);
  const step=await saveStep({code:'PCP-08',name:'Gravação'},'pcp');
  await addRoutingStep(product.id,{productionStepId:step.id,sequence:1},'pcp');
  assert.deepEqual((await getProductionForecast()).load.routes,{[product.id]:[8]});
});

import express from 'express';
import { createAuthSystem } from '../../server/auth.js';
import { operatorRouter, usersRouter } from '../../server/routes/operator.js';
import { requireAdmin } from '../../server/operator-access.js';
import catalogApi from '../../server/routes/catalog.js';
test('usuário da operação: entra, vê e registra só a própria etapa; o resto da API é negado',async()=>{
  const {product,raw}=await orderFixture();
  await admin.query('UPDATE public.product_stock_balances SET physical_quantity=400 WHERE product_id=$1',[raw.id]);
  const plan=await previewHeliceOrder(product.id,100);
  const {order}=await openHeliceOrder(product.id,{quantity:100,requestId:'aa'.repeat(16),expectedPlan:plan.planToken},'pcp');
  const bucha=await openHeliceOrder(product.id,{quantity:10,requestId:'ab'.repeat(16),expectedPlan:(await previewHeliceOrder(product.id,10)).planToken},'pcp');
  const auth=createAuthSystem({secureCookies:false,sessionDurationMs:3600000}),app=express();
  app.use(express.json());app.use('/api/auth',auth.router);app.use('/api',...auth.protectBusiness);
  app.use('/api/operator',operatorRouter);app.use('/api',requireAdmin);app.use('/api/users',usersRouter);app.use('/api/catalog',catalogApi);
  const server=await new Promise(resolve=>{const item=app.listen(0,'127.0.0.1',()=>resolve(item));});
  try{
    const {createOperator,setOperatorEnabled,resetOperatorPassword}=await import('../../server/operator-access.js');
    await assert.rejects(createOperator({username:'codan',profile:'codan',password:'curta'},'lucas'),/10 caracteres/);
    await createOperator({username:'Codan',profile:'codan',password:'temporaria-1'},'lucas');
    await assert.rejects(createOperator({username:'codan',profile:'danilo',password:'temporaria-1'},'lucas'),{code:'OPERATOR_EXISTS'});
    await createOperator({username:'danilo',profile:'danilo',password:'temporaria-2'},'lucas');
    assert.deepEqual((await admin.query("SELECT username,active FROM public.auth_users ORDER BY username")).rows,[{username:'codan',active:false},{username:'danilo',active:false}]);
    assert.equal(JSON.stringify((await admin.query("SELECT payload FROM public.audit_log WHERE action='CREATE_OPERATOR'")).rows).includes('temporaria'),false);
    const base='http://127.0.0.1:'+server.address().port;
    const client=()=>{let cookie='',csrf='';return async(path,method='GET',body)=>{
      const response=await fetch(base+path,{method,headers:{'Content-Type':'application/json',cookie,'x-csrf-token':csrf},...(body?{body:JSON.stringify(body)}:{})});
      if(response.headers.get('set-cookie'))cookie=response.headers.get('set-cookie').split(';',1)[0];
      const data=await response.json().catch(()=>({}));if(data.csrfToken)csrf=data.csrfToken;return {status:response.status,data};};};
    const enter=async(username,password,next)=>{const call=client();const login=await call('/api/auth/login','POST',{username,password});assert.equal(login.status,200);assert.deepEqual([login.data.user.role,login.data.user.profile],['operator',username]);
      assert.equal((await call('/api/operator/board')).status,403); // senha temporária ainda não trocada
      assert.equal((await call('/api/auth/change-password','POST',{currentPassword:password,newPassword:next})).status,200);return call;};
    const codan=await enter('codan','temporaria-1','definitiva-1'),danilo=await enter('danilo','temporaria-2','definitiva-2');
    for(const [path,method] of [['/api/catalog/products'],['/api/catalog/analysis/helices'],['/api/catalog/board/helices'],['/api/catalog/orders/helices'],['/api/catalog/orders/helices/'+order.id+'/execution','POST'],['/api/users'],['/api/users','POST'],['/api/catalog/board/capacity','PUT']]){
      const denied=await codan(path,method,method?{}:undefined);assert.deepEqual([path,denied.status],[path,403]);}
    let board=(await codan('/api/operator/board?profile=danilo')).data;
    assert.equal(board.profile.key,'codan'); // o perfil vem da sessão, não do endereço
    const lot=board.sections.find(section=>section.stage===4).cards.find(item=>item.id===order.id);
    assert.deepEqual([lot.pieces,lot.version],[100,1]);
    assert.deepEqual((await danilo('/api/operator/board')).data.sections.map(section=>[section.stage,section.lots]),[['vulcanizacao',0]]);
    // Suprimentos: Danilo e Sheila veem só as próprias ordens; o CODAN, nenhuma. Sheila só consulta.
    await createOperator({username:'sheila',password:'temporaria-3',profile:'sheila'},'gestor');
    const sheila=await enter('sheila','temporaria-3','definitiva-3'),file=supplySheet({items:[['OPS 1','TAMPA','SHEILA'],['OPD 1','PINO','DANILO E EMBALAGEM']],open:[{sku:'OPS 1',description:'TAMPA',pending:50,responsible:'SHEILA'},{sku:'OPD 1',description:'PINO',pending:36,responsible:'DANILO E EMBALAGEM'}]});
    const sheet={actor:'gestor',fileName:'s.xlsx'};await importSupplySheet(file,{...sheet,preview:false,expectedPlan:(await importSupplySheet(file,sheet)).planToken});
    const seen=async call=>(await call('/api/operator/board')).data.supplies?.map(item=>[item.sku,item.pending])??null;
    assert.deepEqual([await seen(sheila),await seen(danilo),await seen(codan)],[[['OPS 1',50]],[['OPD 1',36]],null]);
    for(const path of ['/api/catalog/analysis/suprimentos','/api/catalog/analysis/suprimentos/orders','/api/users'])assert.equal((await sheila(path)).status,403);
    assert.equal((await sheila('/api/operator/orders/'+order.id+'/execution','POST',{action:'report',requestId:'f'.repeat(32),version:1,approved:1})).status,403);
    // Contagem: só a Sheila, só o que foi zerado e ainda não contado, sem ver saldo. Uma vez cada.
    await createProduct({sku:'HR MP 001',family:'componentes',description:'ORING - MP',unit:'PÇ',itemType:'Componente',status:'active'},'gestor');
    await createProduct({sku:'HR MP 002',family:'componentes',description:'MOLA - MP',unit:'PÇ',itemType:'Componente',status:'active'},'gestor');
    await createProduct({sku:'HR TA 005',family:'componentes',description:'TUBO ALUMÍNIO 2 3/4',unit:'KG',itemType:'Componente',status:'active'},'gestor');
    assert.deepEqual((await sheila('/api/operator/board')).data.counts,[]);
    await zeroConsumo({expected:2},'gestor');
    assert.deepEqual((await sheila('/api/operator/board')).data.counts,[{sku:'HR MP 002',description:'MOLA - MP',unit:'PÇ'},{sku:'HR MP 001',description:'ORING - MP',unit:'PÇ'}]);
    const tally=(call,sku,quantity)=>call('/api/operator/counts','PUT',{items:[{sku,quantity}]});
    for(const other of [danilo,codan]){assert.equal((await other('/api/operator/board')).data.counts??null,null);assert.equal((await tally(other,'HR MP 001',5)).status,403);}
    assert.equal((await tally(sheila,'HR TA 005',5)).status,409); // tubo é da hélice: não passa pela Sheila
    assert.deepEqual((await tally(sheila,'HR MP 001',70)).data,{ok:true,counted:1});
    const repeated=await tally(sheila,'HR MP 001',1);assert.equal(repeated.status,409);assert.match(repeated.data.error,/já foi contado/);
    assert.equal((await sheila('/api/catalog/analysis/suprimentos/consumo/zero','POST',{expected:1})).status,403);
    const oring=(await getConsumo()).items.find(item=>item.sku==='HR MP 001');assert.deepEqual([oring.stock,oring.counted_by],[70,'sheila']);
    // Item comprado que é conferido na Sheila: ela dá a entrada, que já soma no estoque. O resto da OC não é dela, e o saldo não aparece.
    await sendSupplyOrder({requestId:'b1'.repeat(16),lines:[],materials:[{sku:'HR MP 001',quantity:10},{sku:'HR MP 002',quantity:5}]},'gestor');
    const bought=async sku=>(await getSupplyOrders()).lines.find(item=>item.sku===sku),mine=await bought('HR MP 001'),other=await bought('HR MP 002');
    assert.deepEqual([mine.place,await seen(sheila)],['fabrica',[['OPS 1',50]]]);
    await saveSupplyPurchase(mine.id,{requestId:'b2'.repeat(16),pending:10,quantity:10,value:null,supplier:'',reason:null,place:'sheila'},'gestor');
    const arriving=(await sheila('/api/operator/board')).data.supplies;
    assert.deepEqual(arriving.map(item=>[item.sku,item.orders[0].id??null]).sort(),[['HR MP 001',mine.id],['OPS 1',null]]);
    const entry={requestId:'b3'.repeat(16),pending:10,quantity:8},enterStock=(call,id,body=entry)=>call('/api/operator/supplies/'+id+'/receive','POST',body);
    assert.deepEqual([(await enterStock(danilo,mine.id)).status,(await enterStock(sheila,other.id,{...entry,pending:5,quantity:5})).status,(await enterStock(sheila,mine.id,{...entry,pending:9})).status],[403,403,409]);
    assert.deepEqual([(await enterStock(sheila,mine.id)).data,(await enterStock(sheila,mine.id)).data],[{ok:true,quantity:8,left:2,idempotent:false},{ok:true,quantity:8,left:2,idempotent:true}]);
    assert.deepEqual([(await getConsumo()).items.find(item=>item.sku==='HR MP 001').stock,(await bought('HR MP 001')).pending],[78,2]);
    assert.equal((await sheila('/api/catalog/analysis/suprimentos/orders/'+mine.id+'/purchase')).status,403);
    const report=(id,version,request,approved,extra={})=>({path:'/api/operator/orders/'+id+'/execution',body:{action:'report',requestId:request.repeat(16),version,approved,scrap:0,waiting:0,location:'',...extra}});
    const post=(call,{path,body})=>call(path,'POST',body);
    assert.equal((await post(danilo,report(order.id,1,'ac',100))).status,403);
    const machined=report(order.id,1,'ad',100);
    assert.deepEqual((await post(codan,machined)).data,{ok:true,idempotent:false});
    assert.deepEqual((await post(codan,machined)).data,{ok:true,idempotent:true});
    assert.equal((await post(codan,report(order.id,1,'ae',100))).status,409);
    // Estoque usinado: acima do limite não passa, nem informando motivo.
    const above=await post(codan,report(order.id,2,'af',100,{limitReason:'quero enviar'}));
    assert.deepEqual([above.status,above.data.code],[409,'STAGE_LIMIT']);assert.match(above.data.error,/fale com a HR/);
    const short=await post(codan,report(order.id,2,'be',40,{held:60,limitReason:'quero dividir'}));
    assert.deepEqual([short.status,short.data.code],[409,'PAINT_MIN_LOT']);assert.match(short.data.error,/fale com a HR/);
    const sendable=(await codan('/api/operator/board')).data.sections[0].cards.find(item=>item.id===order.id);
    assert.ok(sendable.send>0&&sendable.send<100&&sendable.urgent===sendable.send);
    assert.equal((await post(codan,report(order.id,2,'ba',sendable.send,{held:sendable.hold}))).status,200);
    // Na Pintura o lote já não é do CODAN.
    assert.equal((await post(codan,report(order.id,3,'bb',sendable.send))).status,403);
    const stored=(await listHeliceOrders()).find(item=>item.id===order.id);
    assert.deepEqual([stored.current_stage.name,stored.events.map(event=>event.actor)],['Pintura',['codan','codan']]);
    assert.equal(bucha.order.version,1);
    // Bloquear derruba a sessão aberta; nova senha volta a exigir a troca.
    await setOperatorEnabled('codan',{enabled:false},'lucas');
    assert.equal((await codan('/api/operator/board')).status,401);
    assert.equal((await client()('/api/auth/login','POST',{username:'codan',password:'definitiva-1'})).status,401);
    await setOperatorEnabled('codan',{enabled:true},'lucas');
    await resetOperatorPassword('codan',{password:'temporaria-3'},'lucas');
    assert.equal((await client()('/api/auth/login','POST',{username:'codan',password:'temporaria-3'})).data.user.mustChangePassword,true);
    await assert.rejects(resetOperatorPassword('lucas',{password:'temporaria-3'},'lucas'),{code:'OPERATOR_NOT_FOUND'});
    // Registro de acesso perdido: a conta deixa de entrar.
    await admin.query("DELETE FROM public.app_state WHERE key='hrn_operator_v1:danilo'");
    assert.equal((await danilo('/api/operator/board')).status,401);
  }finally{await new Promise(resolve=>server.close(resolve));}
});

import { executeOperatorAction, getOperatorBoard } from '../../server/operator-board.js';
test('bucha vulcanizada pelo fornecedor só entra no estoque quando a HR confirma o recebimento',async()=>{
  await orderFixture('COQUILHA 02');
  const file=buchaSheet();
  await loadBuchaPlanilha(file,{actor:'pcp',fileName:'PCP.xlsm',preview:false});
  await registerBuchaModels({preview:false},'pcp');
  const start=await importBuchaStart(file,{actor:'pcp',fileName:'PCP.xlsm'});
  await importBuchaStart(file,{actor:'pcp',fileName:'PCP.xlsm',preview:false,expectedPlan:start.planToken});
  const board=async()=>Object.fromEntries((await getBuchaBoard()).stages.map(stage=>[stage.key,stage.pieces]));
  const credits=async()=>(await admin.query("SELECT actor,payload::jsonb->>'quantity' AS quantity FROM public.audit_log WHERE action='CREDIT_BUCHA' ORDER BY id")).rows.map(row=>[row.actor,Number(row.quantity)]);
  const lot=(await getOperatorBoard('danilo')).sections[0].cards[0];
  assert.equal(lot.pieces,100);
  const danilo=(id,version,request,input)=>executeOperatorAction('danilo',id,{action:'report',requestId:request.repeat(16),version,scrap:0,waiting:0,location:'',...input},'danilo');
  const hr=(id,version,request,input)=>executeHeliceOrder(id,{action:'report',requestId:request.repeat(16),version,scrap:0,waiting:0,location:'',...input},'estoquista');
  const ready={approved:80,scrap:2,rework:8,waiting:10,location:'Prensa'};
  assert.deepEqual(await danilo(lot.id,1,'1a',ready),{idempotent:false});
  assert.deepEqual(await danilo(lot.id,1,'1a',ready),{idempotent:true});
  assert.deepEqual(await board(),{aguardando:0,usinagem:60,vulcanizacao:10,recebimento:80,estoque:40,retrabalho:11});
  assert.deepEqual(await credits(),[]);
  const b1=(await getBuchaAnalysis()).rows.find(row=>row.code==='HR BH 001');
  assert.deepEqual([b1.finalizada,b1.recebimento,b1.vulcanizacao,b1.in_production],[40,80,10,161]);
  const view=await getOperatorBoard('danilo');
  assert.deepEqual([view.sent.map(item=>item.pieces),view.sections[0].cards.map(card=>[card.pieces,card.waiting])],[[80],[[10,true]]]);
  // O fornecedor não confirma o próprio recebimento.
  await assert.rejects(danilo(lot.id,2,'1b',{approved:80}),{code:'OPERATOR_FORBIDDEN',status:403});
  await assert.rejects(hr(lot.id,2,'2a',{approved:0,held:80}),/Nenhuma peça chegou/);
  // Chegaram 65 das 80: 60 boas, 1 com defeito e 4 para retrabalho; as outras 15 continuam aguardando.
  const received=await hr(lot.id,2,'2b',{approved:60,scrap:1,rework:4,held:15});
  assert.deepEqual([received.order.status,received.order.events.at(-1).stock_credit.quantity,received.order.events.at(-1).actor],['completed',60,'estoquista']);
  assert.deepEqual(await board(),{aguardando:0,usinagem:60,vulcanizacao:10,recebimento:15,estoque:100,retrabalho:15});
  const late=received.children.find(child=>child.id===received.order.events.at(-1).held_id);
  // Chegaram 2 a mais do que o registrado.
  await hr(late.id,1,'2c',{approved:17,extra:2});
  assert.deepEqual(await credits(),[['estoquista',60],['estoquista',17]]);
  // Lote liberado da espera passa pelo mesmo caminho; retrabalho encerrado pela HR entra direto.
  const waiting=view.sections[0].cards[0];
  await executeOperatorAction('danilo',waiting.id,{action:'release',requestId:'1c'.repeat(16),version:1},'danilo');
  await danilo(waiting.id,2,'1d',{approved:10});
  assert.deepEqual(await board(),{aguardando:0,usinagem:60,vulcanizacao:0,recebimento:10,estoque:117,retrabalho:15});
  const rework=received.children.find(child=>child.id===received.order.events.at(-1).rework_id);
  assert.equal((await hr(rework.id,1,'2d',{approved:4})).order.status,'completed');
  assert.equal((await board()).estoque,121);
  // Tudo refugo na vulcanização: não há o que receber.
  const fresh=(await openBuchaOrder(b1.product_id,{quantity:5,requestId:'3a'.repeat(16)},'pcp')).order;
  await executeHeliceOrder(fresh.id,{action:'start',requestId:'3b'.repeat(16),version:1,quantity:5},'pcp');
  await hr(fresh.id,2,'3c',{approved:5});
  await danilo(fresh.id,3,'3d',{approved:0,scrap:5});
  assert.equal((await board()).recebimento,10);
  // Bucha inativada sai do quadro da HR, mas o lote que está com o fornecedor continua na tela dele.
  await admin.query("UPDATE public.master_items SET status='inactive' WHERE id=$1",[b1.product_id]);
  assert.equal((await board()).recebimento,0);
  assert.deepEqual((await getOperatorBoard('danilo')).sent.map(item=>item.pieces),[10]);
});

import { adjustLiga, receiveLiga, saveLigaWeights } from '../../server/liga-stock.js';
test('liga: entrada em toneladas, baixa única ao fundir, ajuste e pesos com versão',async()=>{
  const {raw}=await orderFixture('COQUILHA 02');
  const read=async()=>(await getBrutoAnalysis()).liga;
  assert.deepEqual([(await read()).stock_kg,(await read()).version],[null,0]);
  const report=(id,version,request,approved,extra={})=>executeHeliceOrder(id,{action:'report',requestId:request.repeat(16),version,approved,scrap:0,waiting:0,location:'',...extra},'fundicao');
  // Sem estoque informado: registra o consumo e continua não informado.
  const early=(await openBrutoOrder(raw.id,{quantity:10,requestId:'1d'.repeat(16)},'pcp')).order;
  assert.equal((await read()).production_kg,7.62);
  const cast=await report(early.id,1,'2d',10);
  assert.deepEqual(cast.order.events.at(-1).liga,{kg:7.62,weight_kg:.762,previous_kg:null,current_kg:null});
  assert.deepEqual([(await read()).stock_kg,(await read()).production_kg],[null,0]);
  const entry={requestId:'3d'.repeat(16),tons:1.25,invoice:'123',notes:''};
  // Entrada antes da contagem inicial viraria o saldo inteiro.
  await assert.rejects(receiveLiga(entry,'recebimento'),{code:'LIGA_STOCK_UNKNOWN'});
  await adjustLiga({tons:0,version:(await read()).version,notes:'Contagem inicial'},'recebimento');
  const twice=await Promise.all([receiveLiga(entry,'recebimento'),receiveLiga(entry,'recebimento')]);
  assert.deepEqual(twice.map(result=>result.idempotent).sort(),[false,true]);
  assert.equal((await read()).stock_kg,1250);
  await assert.rejects(receiveLiga({...entry,tons:2},'recebimento'),{code:'LIGA_REQUEST_CONFLICT'});
  for(const tons of [0,-1,'1',null,1250,Number.NaN])await assert.rejects(receiveLiga({...entry,requestId:'4d'.repeat(16),tons},'recebimento'),/toneladas/);
  // Aprovadas baixam; refugo volta ao forno; as em espera só baixam quando forem registradas; repetir não baixa de novo.
  const {order}=await openBrutoOrder(raw.id,{quantity:100,requestId:'5d'.repeat(16)},'pcp');
  const split=await report(order.id,1,'6d',80,{scrap:5,waiting:15,location:'Mesa'});
  assert.equal((await report(order.id,1,'6d',80,{scrap:5,waiting:15,location:'Mesa'})).idempotent,true);
  let liga=await read();
  assert.deepEqual([liga.stock_kg,liga.production_kg,split.order.events.at(-1).liga.kg],[1189.04,11.43,60.96]);
  assert.deepEqual([liga.movements[0].type,liga.movements[0].reference,liga.movements[0].actor],['baixa',order.number,'fundicao']);
  // Polimento não baixa liga.
  const polished=await report(order.id,2,'7d',80);
  assert.equal(polished.order.events.at(-1).liga,undefined);assert.equal((await read()).stock_kg,1189.04);
  await assert.rejects(adjustLiga({tons:2,version:liga.version-1},'pcp'),{code:'LIGA_STOCK_CONFLICT'});
  await adjustLiga({tons:2,version:liga.version,notes:'Contagem'},'pcp');
  await saveLigaWeights({weights:{'COQUILHA 02':1,'COQUILHA 23':1.1},version:0},'pcp');
  await assert.rejects(saveLigaWeights({weights:{'COQUILHA 02':2},version:0},'pcp'),{code:'LIGA_WEIGHTS_CONFLICT'});
  for(const weights of [{},{'NR 45':1},{'COQUILHA 02':0},{'COQUILHA 02':null}])await assert.rejects(saveLigaWeights({weights,version:1},'pcp'),/peso/i);
  liga=await read();
  assert.deepEqual([liga.stock_kg,liga.production_kg,liga.items.find(item=>item.sku==='COQUILHA 23').weight_kg,liga.items.find(item=>item.sku==='COQUILHA 03').weight_kg],[2000,15,1.1,.772]);
  const actions=(await admin.query("SELECT action,count(*)::int AS total FROM public.audit_log WHERE action LIKE 'LIGA%' GROUP BY 1 ORDER BY 1")).rows;
  assert.deepEqual(actions,[{action:'LIGA_ADJUST',total:2},{action:'LIGA_IN',total:1},{action:'LIGA_OUT',total:2},{action:'LIGA_PESOS',total:1}]);
});

import { getSupplyAnalysis } from '../../server/supply-analysis.js';
test('suprimentos: lista só os produtos ativos fora da linha de hélices',async()=>{
  const {raw}=await orderFixture('COQUILHA 02');
  const make=async(sku,itemType,extra={})=>(await createProduct({sku,family:'componentes',description:'Item '+sku,unit:'UN',itemType,status:'active',...extra},'teste'));
  await make('SUP 1','Componente');await make('SUP 2','Caixa');await make('SUP 3','Componente',{status:'inactive'});
  const {rows}=await getSupplyAnalysis();
  const skus=rows.map(row=>row.sku);
  assert.deepEqual(skus.filter(sku=>sku.startsWith('SUP')),['SUP 1','SUP 2']);
  assert.ok(!skus.includes(raw.primary_sku)&&rows.every(row=>!['Hélice usinada','Hélice bruta','Bucha'].includes(row.type)));
  assert.deepEqual([rows.find(row=>row.sku==='SUP 1').free,rows.find(row=>row.sku==='SUP 1').programmed],[null,false]);
});

import { getSupplyOrders, getSupplyReceipts } from '../../server/supply-analysis.js';
import { claimDiretoria, getDiretoria, getDiretoriaAccess, releaseDiretoria } from '../../server/diretoria.js';
import { getSupplyPurchase, saveSupplyArrival, saveSupplyPurchase, solveSupplyDifference } from '../../server/supply-purchase.js';
import { cancelSupplyLine, importSupplySheet, receiveSupplyItem, saveSupplyMonths, saveSupplySecondary, sendSupplyOrder } from '../../server/supply-program.js';
import { supplySheet } from '../helpers/supply-sheet.js';
import { randomBytes } from 'node:crypto';
const receiveSupplyLine=(line,{requestId,pending,quantity},actor)=>receiveSupplyItem({requestId,quantity,lines:[{id:line,pending}]},actor);
test('suprimentos: planilha, pedido com kit, recebimento parcial, cancelamento e reenvio sem perder pedidos',async()=>{
  const id=()=>randomBytes(16).toString('hex'),who={actor:'lucas',fileName:'sup.xlsx'};
  const last='009/'+new Intl.DateTimeFormat('pt-BR',{timeZone:'America/Sao_Paulo',year:'2-digit'}).format(new Date());
  for(const [sku,description]of[['SPK 1','KIT DE JUNTAS - RV'],['SPM 1','MANGUEIRA COMPLETA']])await createProduct({sku,family:'componentes',description,unit:'UN',itemType:'Componente',status:'active'},'lucas');
  const base={items:[['SPK 1','KIT DE JUNTAS - RV','ALBERTO'],['SPM 1','MANGUEIRA COMPLETA','SHEILA'],['SPX 1','SEM CADASTRO - RV','ALBERTO']],averages:[['SPM 1',10]],kits:[['SPK 1','CABEÇOTE - RV','SPP 1',1,4],['SPK 1','JOGO - RV','SPK 1.',1,null]],open:[{sku:'SPM 1',description:'MANGUEIRA COMPLETA',pending:12,responsible:'SHEILA',order:last}],last};
  await assert.rejects(sendSupplyOrder({requestId:id(),lines:[{sku:'SPM 1',quantity:1}]},'lucas'),/planilha/);
  const file=supplySheet(base),plan=await importSupplySheet(file,who);
  assert.deepEqual([plan.items,plan.made,plan.resale,plan.withOrders,plan.unknown.map(item=>item.sku)],[3,1,2,true,['SPX 1']]);
  assert.equal((await getSupplyAnalysis()).program,null);
  await importSupplySheet(file,{...who,preview:false,expectedPlan:plan.planToken});
  await assert.rejects(importSupplySheet(file,{...who,preview:false,expectedPlan:plan.planToken}),error=>error.code==='SUPPLY_IMPORT_STALE');
  let analysis=await getSupplyAnalysis();
  assert.deepEqual([analysis.missing,analysis.rows.find(row=>row.sku==='SPM 1').on_order,analysis.rows.find(row=>row.sku==='SPM 1').origin],[['SPX 1'],12,'produzido']);
  const send={requestId:id(),lines:[{sku:'SPK 1',quantity:6},{sku:'SPM 1',quantity:5}]},sent=await sendSupplyOrder(send,'lucas');
  const again_=await sendSupplyOrder(send,'lucas');
  assert.deepEqual([sent.ops,sent.oc,sent.lines,again_.ops,again_.idempotent],[['OPS-000001'],'OCS-000001',3,['OPS-000001'],true]);
  // Dois envios ao mesmo tempo não repetem número.
  const pair=await Promise.all([1,2].map(()=>sendSupplyOrder({requestId:id(),lines:[{sku:'SPM 1',quantity:1}]},'lucas')));
  assert.deepEqual(pair.map(item=>item.ops[0]).sort(),['OPS-000002','OPS-000003']);
  for(const line of (await getSupplyOrders()).lines.filter(line=>['OPS-000002','OPS-000003'].includes(line.order)))await admin.query("UPDATE app_state SET value=(jsonb_set(value::jsonb,'{lines}',(SELECT jsonb_agg(x) FROM jsonb_array_elements(value::jsonb->'lines') x WHERE x->>'id'<>$1)))::text WHERE key='hrn_suprimentos_pedidos_v1'",[line.id]);
  await assert.rejects(sendSupplyOrder({...send,lines:[{sku:'SPM 1',quantity:9}]},'lucas'),error=>error.code==='SUPPLY_REQUEST_CONFLICT');
  let orders=await getSupplyOrders();
  assert.equal(orders.lines.length,4);
  assert.deepEqual((await getSupplyAnalysis()).rows.find(row=>row.sku==='SPK 1').on_order,6);
  const part=orders.lines.find(line=>line.sku==='SPP 1'),hose=orders.lines.find(line=>line.order===last);
  assert.deepEqual([part.pending,part.stock_used,orders.secondary.find(item=>item.sku==='SPP 1').quantity],[2,4,0]);
  assert.equal((await receiveSupplyLine(hose.id,{requestId:id(),pending:12,quantity:5},'lucas')).left,7);
  await assert.rejects(receiveSupplyLine(hose.id,{requestId:id(),pending:12,quantity:5},'lucas'),error=>error.code==='SUPPLY_LINE_STALE');
  assert.equal((await receiveSupplyLine(hose.id,{requestId:id(),pending:7,quantity:8},'lucas')).left,0);
  // Sem as 2 peças que faltavam, o pedido fecha só os 4 kits do estoque de juntas.
  assert.deepEqual((await cancelSupplyLine(part.id,{requestId:id(),pending:2},'lucas')).released,[]);
  assert.equal((await getSupplyAnalysis()).rows.find(row=>row.sku==='SPK 1').on_order,4);
  orders=await getSupplyOrders();
  assert.deepEqual([orders.lines.length,orders.secondary.find(item=>item.sku==='SPP 1').quantity,(await getSupplyReceipts()).entries.map(item=>[item.type,item.by,item.quantity,item.left])],[2,0,[['cancelado','lucas',0,0],['recebido','lucas',8,0],['recebido','lucas',5,7]]]);
  await saveSupplySecondary({requestId:id(),stock:{'SPP 1':9}},'lucas');await saveSupplyMonths({stock:2.5,production:1.5},'lucas');
  await assert.rejects(saveSupplyMonths({stock:0,production:1},'lucas'),/estoque/);await assert.rejects(saveSupplyMonths({stock:2,production:13},'lucas'),/produção/);
  // Entrada do item inteiro: baixa a OP mais antiga primeiro e deixa o resto na seguinte.
  for(const quantity of [10,20])await sendSupplyOrder({requestId:id(),lines:[{sku:'SPM 1',quantity}]},'lucas');
  const both=(await getSupplyOrders()).lines.filter(line=>line.sku==='SPM 1'&&[10,20].includes(line.pending)),pick=both.map(line=>({id:line.id,pending:line.pending})),other=(await getSupplyOrders()).lines.find(line=>line.sku!=='SPM 1');
  await assert.rejects(receiveSupplyItem({requestId:id(),quantity:1,lines:[...pick,{id:other.id,pending:other.pending}]},'lucas'),/mesmo item/);
  const entry={requestId:id(),quantity:12,lines:pick},got=await receiveSupplyItem(entry,'lucas');
  assert.deepEqual([got.left,(await receiveSupplyItem(entry,'lucas')).idempotent,(await getSupplyOrders()).lines.filter(line=>pick.some(item=>item.id===line.id)).map(line=>line.pending)],[18,true,[18]]);
  await receiveSupplyItem({requestId:id(),quantity:18,lines:[{id:pick.at(-1).id,pending:18}]},'lucas');
  await assert.rejects(saveSupplySecondary({requestId:id(),stock:{'SPM 1':9}},'lucas'),/fora dos kits/);
  const again=supplySheet({...base,averages:[['SPM 1',25]]}),second=await importSupplySheet(again,who);
  assert.deepEqual([second.withOrders,second.months],[false,4]);
  await importSupplySheet(again,{...who,preview:false,expectedPlan:second.planToken});
  analysis=await getSupplyAnalysis();
  assert.deepEqual([analysis.rows.find(row=>row.sku==='SPM 1').monthly,analysis.program.stock,analysis.program.production,analysis.program.months,(await getSupplyOrders()).lines.length,(await getSupplyOrders()).secondary.find(item=>item.sku==='SPP 1').quantity],[25,2.5,1.5,4,2,9]);
});

test('suprimentos: pedido de kit acompanha cada peça; sobra e cancelamento voltam ao estoque de juntas',async()=>{
  const id=()=>randomBytes(16).toString('hex'),who={actor:'lucas',fileName:'kits.xlsx'};
  await createProduct({sku:'SKK 1',family:'componentes',description:'KIT DE JUNTAS - RV',unit:'UN',itemType:'Componente',status:'active'},'lucas');
  const wait=()=>new Promise(done=>setTimeout(done,5)),tiny=async(quantity,launched=true)=>{await wait();const book=stockWorkbook([['SKK 1',quantity+1]]),options={actor:'test',fileName:'tiny.xlsx',sales:salesWorkbook([['SKK 1',1]]),requestId:id()},{posting=[]}=await syncTinyStock(book,{...options,preview:true});await syncTinyStock(book,{...options,posted:Object.fromEntries(posting.map(row=>[row.key,launched]))});await wait();return posting.map(row=>[row.sku,row.source,row.quantity]);};
  const file=supplySheet({items:[['SKK 1','KIT DE JUNTAS - RV','ALBERTO']],averages:[['SKK 1',50]],kits:[['SKK 1','CABEÇOTE - RV','SKA 1',1,null],['SKK 1','JOGO - RV','SKB 1',1,null]],open:[]}),plan=await importSupplySheet(file,who);
  await importSupplySheet(file,{...who,preview:false,expectedPlan:plan.planToken});
  const row=async()=>{const {on_order,suggested}=(await getSupplyAnalysis()).rows.find(item=>item.sku==='SKK 1');return[on_order,suggested];};
  const spare=async()=>Object.fromEntries((await getSupplyOrders()).secondary.map(item=>[item.sku,item.quantity])),line=async sku=>(await getSupplyOrders()).lines.find(item=>item.sku===sku);
  const receive=async(sku,quantity)=>{const item=await line(sku);return receiveSupplyItem({requestId:id(),quantity,lines:[{id:item.id,pending:item.pending}]},'lucas');},cancel=async sku=>{const item=await line(sku);return cancelSupplyLine(item.id,{requestId:id(),pending:item.pending},'lucas');};
  const send=quantity=>sendSupplyOrder({requestId:id(),lines:[{sku:'SKK 1',quantity}]},'lucas');
  await tiny(0);
  const months=(await row())[1];assert.ok(months>=100);
  await send(100);assert.deepEqual(await row(),[100,months-100]);
  // 90 de A: a sugestão não muda, nem depois da próxima posição do Tiny.
  await receive('SKA 1',90);assert.deepEqual(await row(),[100,months-100]);
  await tiny(0);assert.deepEqual(await row(),[100,months-100]);
  assert.deepEqual((await line('SKB 1')).kit_order,{quantity:100,done:0,possible:100});
  // 60 de B fecham 60 kits: continuam contando até o Tiny mostrar os 60.
  await receive('SKB 1',60);assert.deepEqual(await row(),[100,months-100]);
  // Atualizar PCP antes de lançar os kits no Tiny: a tela pergunta e, sem o lançamento, eles seguem contando. Pergunta de novo na próxima.
  assert.deepEqual([await tiny(0,false),await row()],[[['SKK 1','Kit completo',60]],[100,months-100]]);
  assert.deepEqual([await tiny(60),await row()],[[['SKK 1','Kit completo',60]],[40,months-100]]);
  // B cancelada: os 40 que faltam voltam para a sugestão e as 30 de A que sobraram, para o estoque de juntas.
  assert.deepEqual((await cancel('SKB 1')).released,[{sku:'SKA 1',quantity:30}]);
  assert.deepEqual([await row(),await spare()],[[0,months-60],{'SKA 1':30,'SKB 1':0}]);
  await receive('SKA 1',10);assert.deepEqual([(await spare())['SKA 1'],(await getSupplyOrders()).lines.length],[40,0]);
  // Coberto inteiro pelo estoque de juntas: sem OP nem OC, sem repetir a sugestão, e quem estava com a tela aberta é avisado.
  await saveSupplySecondary({requestId:id(),stock:{'SKB 1':40}},'lucas');
  const seenAt=new Date(Date.now()-1).toISOString(),whole=await send(40);
  assert.deepEqual([whole.ops,whole.oc,whole.lines,whole.whole,await row(),await spare()],[[],null,0,[{sku:'SKK 1',quantity:40}],[40,months-100],{'SKA 1':0,'SKB 1':0}]);
  await assert.rejects(sendSupplyOrder({requestId:id(),seenAt,lines:[{sku:'SKK 1',quantity:40}]},'maria'),error=>error.code==='ALREADY_OPENED');
  await tiny(100);assert.deepEqual(await row(),[0,months-100]);
  assert.deepEqual((await getSupplyReceipts()).entries.filter(item=>item.whole_kit).map(item=>[item.sku,item.quantity,item.order]),[['SKK 1',40,null]]);
  // Peça a mais também volta para o estoque de juntas.
  await send(5);await receive('SKA 1',8);assert.deepEqual([await row(),(await spare())['SKA 1']],[[5,months-105],3]);
});

import { getSupplyMaterials, saveBomConsumption } from '../../server/supply-materials.js';
import { saveSupplyDue } from '../../server/supply-program.js';
test('suprimentos: Entradas OK da planilha, materiais pela BOM, compra de material, previsão e baixa',async()=>{
  const id=()=>randomBytes(16).toString('hex'),who={actor:'lucas',fileName:'sup2.xlsx'},ids={};
  for(const [sku,unit]of[['SMC 1','UN'],['SMP 1','UN'],['SML 1','KG'],['SME 1','UN']])ids[sku]=(await createProduct({sku,family:'componentes',description:'Item '+sku,unit,itemType:'Componente',status:'active'},'lucas')).id;
  await addBomLine(ids['SMC 1'],{childProductId:ids['SMP 1'],quantity:1,unit:'UN'},'lucas');await addBomLine(ids['SMC 1'],{childProductId:ids['SME 1'],quantity:2,unit:'UN'},'lucas');
  await admin.query("INSERT INTO product_bom_lines(parent_product_id,child_product_id,quantity,unit,link_status,source_line_id,source_payload,created_by,updated_by) VALUES($1,$2,NULL,NULL,'pending','sm:1','{\"familyKey\":\"A\"}','t','t'),($1,$2,NULL,NULL,'pending','sm:2','{\"familyKey\":\"B\"}','t','t')",[ids['SMP 1'],ids['SML 1']]);
  const file=supplySheet({items:[['SMC 1','CONECTOR','SHEILA']],received:[['001/26','CONECTOR','SMC 1',null,'SHEILA',46310,46320,46325,50,30,20,'Parcial',null]]}),plan=await importSupplySheet(file,who);
  assert.equal(plan.received,1);
  await importSupplySheet(file,{...who,preview:false,expectedPlan:plan.planToken});
  const old=(await getSupplyReceipts()).entries.find(item=>item.sheet);
  assert.deepEqual([old.sku,old.partial,old.days,old.delay,old.ordered],['SMC 1',true,15,5,50]);
  const ask=()=>getSupplyMaterials({lines:[{sku:'SMC 1',quantity:10}]});
  let need=await ask();
  assert.deepEqual([need.items.map(row=>[row.sku,row.need]).sort(),need.undefined.map(row=>row.child.sku)],[[['SME 1',20],['SMP 1',10]],['SML 1']]);
  const use={parentId:ids['SMP 1'],childId:ids['SML 1'],token:need.undefined[0].token,quantity:50,unit:'g'};
  await saveBomConsumption(use,'lucas');
  await assert.rejects(saveBomConsumption(use,'lucas'),error=>error.code==='BOM_STALE');
  need=await ask();
  assert.deepEqual([need.undefined.length,need.items.find(row=>row.sku==='SML 1').missing,need.items.find(row=>row.sku==='SML 1').unit],[0,0.5,'KG']);
  assert.equal(Number((await admin.query("SELECT count(*) FROM audit_log WHERE action='BOM_CONSUMO'")).rows[0].count),1);
  await assert.rejects(sendSupplyOrder({requestId:id(),lines:[],materials:[{sku:'SME 1',quantity:1.5}]},'lucas'),/inteira/);
  await assert.rejects(sendSupplyOrder({requestId:id(),lines:[],materials:[{sku:'NAO EXISTE',quantity:1}]},'lucas'),/sem cadastro/);
  const sent=await sendSupplyOrder({requestId:id(),lines:[{sku:'SMC 1',quantity:10}],materials:[{sku:'SML 1',quantity:0.5},{sku:'SME 1',quantity:20},{sku:'SMP 1',quantity:10}]},'lucas');
  assert.deepEqual([sent.lines,sent.ops.length,/^OCS-\d{6}$/.test(sent.oc)],[4,2,true]);
  // Depois do primeiro pedido feito aqui, reenviar a planilha não repete o histórico.
  assert.equal((await importSupplySheet(file,who)).received,0);
  const lines=(await getSupplyOrders()).lines.filter(line=>[sent.oc,...sent.ops].includes(line.order)),brass=lines.find(line=>line.sku==='SML 1');
  assert.deepEqual(Object.fromEntries(lines.map(line=>[line.sku,line.origin])),{'SMC 1':'produzido','SML 1':'material','SME 1':'material','SMP 1':'produzido'});
  // Tudo pedido: as OPs abertas não têm mais falta.
  assert.ok((await getSupplyMaterials({})).items.filter(row=>row.sku.startsWith('SM')).every(row=>row.missing===0));
  // A Necessidade PCP mostra o mesmo consumo das OPs em aberto que a tela de materiais.
  const usedBy=Object.fromEntries((await getSupplyAnalysis()).rows.map(row=>[row.sku,row.used])),reserved=(await getSupplyMaterials({})).items.filter(row=>row.sku.startsWith('SM'));
  assert.ok(reserved.length>=3);
  for(const row of reserved)assert.ok(Math.abs(usedBy[row.sku]-row.need)<0.001,row.sku);
  await assert.rejects(saveSupplyDue(brass.id,{requestId:id(),pending:0.5,due:'2026-02-31'},'lucas'),/inválida/);
  await saveSupplyDue(brass.id,{requestId:id(),pending:0.5,due:'2020-01-01'},'lucas');
  assert.equal((await receiveSupplyLine(brass.id,{requestId:id(),pending:0.5,quantity:0.25},'lucas')).left,0.25);
  await assert.rejects(receiveSupplyLine(lines.find(line=>line.sku==='SME 1').id,{requestId:id(),pending:20,quantity:1.5},'lucas'),/inteira/);
  const [got]=(await getSupplyReceipts()).entries;
  assert.deepEqual([got.sku,got.partial,got.days,got.due,got.delay>0,got.origin],['SML 1',true,0,'2020-01-01',true,'material']);
});

test('Atualizar PCP: estoque, vendido e média dos suprimentos vêm da mesma planilha das hélices',async()=>{
  const both=['physical_quantity','expected_outgoing_quantity'];
  await createProduct({sku:'SPT 1',family:'componentes',description:'MANGUEIRA',unit:'UN',itemType:'Componente',status:'active'},'pcp');
  // Cadastro como a carga deixa: seleção Tiny desmarcada. Suprimento recebe mesmo assim; bruto do ERP não.
  await createProduct({sku:'SPT 2',family:'componentes',description:'VELA',unit:'UN',itemType:'Produto acabado / componente',status:'active',tinyImportFields:[]},'pcp');
  const raw=await createProduct({sku:'SPT B',family:'brutos',description:'BRUTO',unit:'UN',itemType:'Hélice bruta',status:'active'},'pcp');
  const helice=await createProduct({sku:'SPT H',family:'helices',description:'HELICE',unit:'UN',itemType:'Hélice usinada',status:'active',tinyImportFields:both},'pcp');
  const export_=rows=>{const book=XLSX.utils.book_new();XLSX.utils.book_append_sheet(book,XLSX.utils.aoa_to_sheet([['Produto','Código (SKU)','Estoque físico','Média mensal','Un'],...rows.map(row=>[...row,'Kg'])]),'Sheet1');return XLSX.write(book,{type:'buffer',bookType:'xlsx'});};
  const run=async(rows,digit)=>{const options={actor:'pcp',fileName:'tiny.xlsx',sales:salesWorkbook([['SPT 1',4]]),salesFileName:'v.xls',requestId:digit.repeat(32)},file=export_(rows),plan=await syncTinyStock(file,{...options,preview:true});return [plan.supplyAverages,(await syncTinyStock(file,{...options,expectedPlan:plan.planChecksum})).supplyAverages];};
  const read=async()=>{const row=(await getSupplyAnalysis()).rows.find(item=>item.sku==='SPT 1');return [row.physical,row.sold,row.monthly,row.coverage];};
  assert.deepEqual(await run([['M','SPT 1',24,10],['H','SPT H',5,99],['V','SPT 2',-3,null],['B','SPT B',70,null]],'a'),[1,1]);
  const vela=async()=>{const row=(await getSupplyAnalysis()).rows.find(item=>item.sku==='SPT 2');return [row.physical,row.sold,row.free];};
  assert.deepEqual(await vela(),[-3,0,-3]);
  assert.equal((await admin.query('SELECT physical_quantity FROM product_stock_balances WHERE product_id=$1',[raw.id])).rows[0].physical_quantity,null);
  assert.deepEqual(await read(),[24,4,10,2]);
  assert.deepEqual(JSON.parse((await admin.query("SELECT value FROM app_state WHERE key='hrn_suprimentos_unidades_v1'")).rows[0].value),{units:{'SPT 1':'KG','SPT 2':'KG'}});
  assert.equal((await listProducts({query:'SPT H'})).items.find(item=>item.id===helice.id).monthly_average,null);
  // Exportação sem período: média vazia mantém a última.
  assert.deepEqual(await run([['M','SPT 1',14,null],['H','SPT H',5,null],['V','SPT 2',-3,null]],'b'),[null,null]);
  assert.deepEqual(await read(),[14,4,10,1]);
  // Suprimento igual ao último envio não repete no histórico, e a posição continua a mesma.
  assert.deepEqual((await admin.query("SELECT line->>'sku' AS sku FROM (SELECT result FROM product_catalog_imports ORDER BY imported_at DESC LIMIT 1) AS last,jsonb_array_elements(last.result->'changes') AS line ORDER BY 1")).rows.map(row=>row.sku),['SPT 1','SPT H']);
  assert.deepEqual(await vela(),[-3,0,-3]);
});

import { captureSeenAt } from '../../server/open-guard.js';
import { readSupplyState } from '../../server/supply-program.js';
test('mesma sugestão em duas telas: só a primeira gera OP ou OC; depois de recarregar, passa',async()=>{
  const {raw,bushing}=await orderFixture('COQUILHA 02');
  let next=0;const id=()=>(++next).toString(16).padStart(32,'0'),refused={code:'ALREADY_OPENED'};
  const nr=await createProduct({sku:'NR 10',description:'NR 10',itemType:'Hélice bruta',family:'brutos',unit:'UN'},'t');
  const program={target_months:3,items:[{sku:'MANG',description:'Mangueira',unit:'UN',responsible:'SHEILA'}],averages:{MANG:57},kits:{}};
  await admin.query("INSERT INTO public.app_state(key,value,version,updated_at) VALUES('hrn_suprimentos_programa_v1',$1,1,clock_timestamp())",[JSON.stringify(program)]);
  const cases=[(user,seenAt,requestId=id())=>openBrutoOrder(raw.id,{quantity:500,requestId,seenAt},user),(user,seenAt,requestId=id())=>openBuchaOrder(bushing.id,{quantity:380,requestId,seenAt},user),
    (user,seenAt,requestId=id())=>createPurchaseOrder({requestId,seenAt,lines:[{productId:nr.id,quantity:130}]},user),(user,seenAt,requestId=id())=>sendSupplyOrder({requestId,seenAt,lines:[{sku:'MANG',quantity:262}]},user)];
  for(const open of cases){
    const seen=await captureSeenAt(),request=id();
    await open('ana',seen,request);
    assert.equal((await open('ana',seen,request)).idempotent,true);
    await assert.rejects(open('bia',seen),refused);
    await open('bia',await captureSeenAt());
    // Ao mesmo tempo, com a mesma leitura: exatamente uma entra.
    const same=await captureSeenAt(),both=await Promise.allSettled([open('ana',same),open('bia',same)]);
    assert.deepEqual(both.map(result=>result.reason?.code??'abriu').sort(),['ALREADY_OPENED','abriu']);
  }
  assert.equal((await readSupplyState(admin)).orders.lines.length,3);
});
test('hélice finalizada não volta para a sugestão até o próximo Atualizar PCP',async()=>{
  const {product,raw}=await orderFixture();
  await admin.query('UPDATE public.product_stock_balances SET physical_quantity=1000 WHERE product_id=$1',[raw.id]);
  const view=async()=>{const item=(await getHeliceAnalysis()).items.find(row=>row.id===product.id);return [Number(item.physical_quantity),item.stock_one_quantity,item.incoming_quantity,item.suggested_op];};
  const run=async(requestSeed,extra={})=>{
    let next=requestSeed;const id=()=>(++next).toString(16).padStart(32,'0'),plan=await previewHeliceOrder(product.id,40);
    let {order}=await openHeliceOrder(product.id,{quantity:40,requestId:id(),expectedPlan:plan.planToken},'u');
    while(order.status==='open')({order}=await executeHeliceOrder(order.id,{action:'report',requestId:id(),version:order.version,approved:40,scrap:0,waiting:0,location:'',...(order.current_stage.name==='Estoque usinado'?{limitReason:'teste'}:{}),...(order.routing[order.completed_stage_count+1]?{}:extra)},'u'));
    return order;
  };
  assert.deepEqual(await view(),[6,-10,null,40]);
  await run(4096);
  assert.deepEqual(await view(),[6,30,null,0]);
  // Arquivo exportado antes de a OP terminar: o físico ainda não tem as peças, mesmo enviado depois.
  const old={actor:'t',fileName:'necessidade-compra_01-01-2026-08-00-00.xlsx',sales:salesWorkbook([['HE',16]]),requestId:'a'.repeat(32)};
  assert.deepEqual((await syncTinyStock(stockWorkbook([['HE',6]]),{...old,preview:true})).older.stock.skus,['HE']);
  await assert.rejects(syncTinyStock(stockWorkbook([['HE',6]]),old),{code:'OLDER_SHEET_CONFIRM',status:422});
  await syncTinyStock(stockWorkbook([['HE',6]]),{...old,confirmOlder:true});
  assert.deepEqual(await view(),[6,30,null,0]);
  assert.equal((await getLastTinyStockUpdate()).position,'2026-01-01T11:00:00.000Z');
  // Planilha nova, OP ainda não lançada no Tiny: sem resposta não grava; com "não", as peças seguem no estoque livre.
  const send=(quantity,seed,extra={})=>syncTinyStock(stockWorkbook([['HE',quantity]]),{actor:'t',fileName:'tiny.xlsx',sales:salesWorkbook([['HE',16]]),requestId:seed.repeat(32),...extra});
  const {posting}=await send(6,'b',{preview:true});
  assert.deepEqual(posting.map(row=>[row.sku,row.quantity]),[['HE',40]]);
  await assert.rejects(send(6,'b'),{code:'TINY_POSTING_REQUIRED',status:422});
  await assert.rejects(send(6,'b',{requireExportTime:true}),{code:'TINY_EXPORT_TIME'});
  await assert.rejects(send(6,'b',{stockAt:new Date(Date.now()+3600000).toISOString()}),{code:'TINY_EXPORT_TIME'});
  await send(6,'b',{posted:{[posting[0].key]:false}});
  assert.deepEqual(await view(),[6,30,null,0]);
  assert.equal((await admin.query("SELECT count(*)::int total FROM public.audit_log WHERE action='FORA_TINY'")).rows[0].total,1);
  // Lançada: entra pelo físico e não conta duas vezes.
  await send(46,'c',{posted:{[posting[0].key]:true}});
  assert.deepEqual(await view(),[46,30,null,0]);
  assert.equal((await run(8192,{inTiny:true})).in_tiny,true);
  assert.deepEqual(await view(),[46,30,null,0]);
});

test('hélice trocada de SKU leva média, bruto e bucha; inativa sai da conta; um bruto por hélice',async()=>{
  const {product,raw}=await orderFixture('COQUILHA 02');
  await registerBrutoModels({preview:false},'pcp');
  const other=await createProduct({sku:'HP',description:'Hélice da planilha',itemType:'Hélice usinada',family:'helices',unit:'UN'},'pcp');
  await loadBrutoPlanilha(coverageWorkbook([[1,'Hélice teste',1,'HE','COQUILHA 03',5],[2,'Hélice da planilha',2,'HP','COQUILHA 02',40],[3,'Sem cadastro',3,'HX','COQUILHA 02',7]]),{actor:'pcp',fileName:'PCP.xlsm',preview:false});
  await loadBuchaPlanilha(buchaSheet(),{actor:'pcp',fileName:'PCP.xlsm',preview:false});
  const view=async()=>{const {rows,linkConflicts}=await getBrutoAnalysis(),find=sku=>rows.find(row=>row.sku===sku);return [find('COQUILHA 02').monthly,find('COQUILHA 02').used_by,find('COQUILHA 03').used_by,linkConflicts];};
  const buchas=async()=>(await getBuchaAnalysis()).rows.find(row=>row.code==='HR BH 001').consumption;
  // O cadastro diz COQUILHA 02 e a planilha diz COQUILHA 03: vale o cadastro, com aviso.
  assert.deepEqual(await view(),[52,['HE','HP','HX'],[],[{sku:'HE',catalog:['COQUILHA 02'],sheet:'COQUILHA 03'}]]);
  const used=await buchas();assert.ok(used>0);
  const save=async(id,changes)=>{const item=(await admin.query('SELECT * FROM public.master_items WHERE id=$1',[id])).rows[0];return updateProduct(id,{sku:item.primary_sku,description:item.description,itemType:item.item_type,family:item.family,unit:item.unit,status:item.status,version:item.version,...changes},'pcp');};
  await save(other.id,{sku:'HP NOVA'});await save(product.id,{sku:'HE NOVA'});await save(raw.id,{sku:'COQUILHA 02B'});
  const renamed=(await getBrutoAnalysis()).rows.find(row=>row.product_id===raw.id);
  assert.deepEqual([renamed.monthly,renamed.used_by,await buchas()],[52,['HE NOVA','HP NOVA','HX'],used]);
  await save(raw.id,{sku:'COQUILHA 02'});await save(other.id,{status:'inactive'});
  assert.deepEqual((await view()).slice(0,2),[12,['HE NOVA','HX']]);
  await save(product.id,{status:'inactive'});
  assert.deepEqual([(await view()).slice(0,2),await buchas()],[[7,['HX']],0]);
});

test('OC: o que falta pode ser encerrado e o excedente entra com confirmação',async()=>{
  await orderFixture('COQUILHA 02');
  await loadBrutoPlanilha(coverageWorkbook([[1,'Hélice NR',1,'HR N','nr 10',120],[2,'Hélice NR 2',2,'HR M','nr 32',60]]),{actor:'pcp',fileName:'PCP.xlsm',preview:false});await registerBrutoModels({preview:false},'pcp');
  const [a,b]=(await admin.query("SELECT id FROM public.master_items WHERE primary_sku IN ('NR 10','NR 32') ORDER BY primary_sku")).rows.map(row=>row.id);
  const stock=async id=>Number((await admin.query('SELECT physical_quantity FROM public.product_stock_balances WHERE product_id=$1',[id])).rows[0].physical_quantity),onOrder=async id=>(await getBrutoAnalysis()).rows.find(row=>row.product_id===id).on_order;
  let {order}=await createPurchaseOrder({requestId:'1a'.repeat(16),lines:[{productId:a,quantity:100},{productId:b,quantity:50}]},'compras');
  await assert.rejects(closePurchaseOrder(order.id,{version:1,reason:'x'},'compras'),/recebida em parte/);
  const more={requestId:'1b'.repeat(16),version:1,lines:[{productId:a,quantity:120}]};
  await assert.rejects(receivePurchaseOrder(order.id,more,'estoque'),{code:'PO_EXCESS',status:422});
  assert.equal(await stock(a),0);
  ({order}=await receivePurchaseOrder(order.id,{...more,confirmExcess:true},'estoque'));
  assert.deepEqual([order.status,order.events.at(-1).credits[0].excess,await stock(a),await onOrder(a),await onOrder(b)],['partial',20,120,0,50]);
  await assert.rejects(closePurchaseOrder(order.id,{version:2,reason:' '},'compras'),/motivo/);
  await assert.rejects(closePurchaseOrder(order.id,{version:1,reason:'x'},'compras'),{code:'PO_STALE'});
  ({order}=await closePurchaseOrder(order.id,{version:2,reason:'Fornecedor não tem mais'},'compras'));
  assert.deepEqual([order.status,order.close_reason,order.events.at(-1).lines.map(line=>line.quantity),await onOrder(b),await stock(b)],['closed','Fornecedor não tem mais',[50],0,0]);
  assert.equal((await closePurchaseOrder(order.id,{version:2,reason:'x'},'compras')).idempotent,true);
  await assert.rejects(receivePurchaseOrder(order.id,{requestId:'1c'.repeat(16),version:3,lines:[{productId:b,quantity:50}]},'estoque'),/abertas/);
  assert.ok(XLSX.read((await exportPurchaseOrder(order.id)).buffer).SheetNames.length);
  assert.equal((await admin.query("SELECT actor FROM public.audit_log WHERE action='CLOSE_PO'")).rows[0].actor,'compras');
});

import { saveBuchaInventory } from '../../server/bucha-analysis.js';
test('buchas: a baixa só começa depois do inventário completo e sai no Embuchamento, com refugo e sem as em espera',async()=>{
  const {product,raw}=await orderFixture('COQUILHA 02');
  await admin.query('UPDATE public.product_stock_balances SET physical_quantity=5000 WHERE product_id=$1',[raw.id]);
  let next=0;const id=()=>(++next).toString(16).padStart(32,'0');
  await loadBuchaPlanilha(buchaSheet(),{actor:'pcp',fileName:'PCP.xlsm',preview:false});await registerBuchaModels({preview:false},'pcp');
  const rows=async()=>(await getBuchaAnalysis()).rows.sort((a,b)=>a.code.localeCompare(b.code));
  const line=(row,quantity)=>({productId:row.product_id,version:row.stock_version,quantity}),stock=async()=>(await rows())[0].finalizada;
  // Leva uma OP nova até o Embuchamento e registra a etapa.
  const mount=async(quantity,{approved=quantity,scrap=0,waiting=0}={})=>{
    const plan=await previewHeliceOrder(product.id,quantity);let {order}=await openHeliceOrder(product.id,{quantity,requestId:id(),expectedPlan:plan.planToken},'u');
    while(order.current_stage.name!=='Embuchamento')({order}=await executeHeliceOrder(order.id,{action:'report',requestId:id(),version:order.version,approved:quantity,scrap:0,waiting:0,location:'',...(order.current_stage.name==='Estoque usinado'?{limitReason:'teste'}:{})},'u'));
    const command={action:'report',requestId:id(),version:order.version,approved,scrap,waiting,location:waiting?'Mesa':''},result=await executeHeliceOrder(order.id,command,'u');
    assert.equal((await executeHeliceOrder(order.id,command,'u')).idempotent,true);
    return result;
  };
  assert.equal((await getBuchaAnalysis()).buchaDebit,null);
  assert.equal((await mount(10)).order.events.at(-1).buchas,undefined);
  assert.equal(await stock(),0);
  const [b1,b2]=await rows();
  await assert.rejects(saveBuchaInventory({counts:[line(b1,1000)]},'pcp'),/Falta contar: HR BH 002/);
  await assert.rejects(saveBuchaInventory({counts:[line(b1,1.5),line(b2,0)]},'pcp'),/inteiras/);
  await assert.rejects(saveBuchaInventory({counts:[{...line(b1,1000),version:99},line(b2,0)]},'pcp'),{code:'BUCHA_INVENTORY_STALE'});
  assert.equal((await getBuchaAnalysis()).buchaDebit,null);
  assert.equal((await saveBuchaInventory({counts:[line(b1,1000),line(b2,0)]},'pcp')).enabled,true);
  assert.deepEqual([await stock(),(await getBuchaAnalysis()).buchaDebit.enabled_by],[1000,'pcp']);
  // SKU trocado depois da planilha: a baixa continua achando a bucha.
  const {version}=(await admin.query('SELECT version FROM public.master_items WHERE id=$1',[product.id])).rows[0];
  await updateProduct(product.id,{sku:'HE 2',description:product.description,itemType:product.item_type,family:product.family,unit:product.unit,status:'active',version},'pcp');
  // 350 no Embuchamento: 300 aprovadas + 20 de refugo baixam agora; as 30 em espera, só quando forem registradas.
  const {order,child}=await mount(350,{approved:300,scrap:20,waiting:30});
  assert.deepEqual([await stock(),order.events.at(-1).buchas.map(item=>[item.sku,item.quantity,item.previous,item.current])],[680,[['HR BH 001',320,1000,680]]]);
  await executeHeliceOrder(child.id,{action:'release',requestId:id(),version:1},'u');
  await executeHeliceOrder(child.id,{action:'report',requestId:id(),version:2,approved:30,scrap:0,waiting:0},'u');
  assert.equal(await stock(),650);
  // Aviso de falta de bucha na previsão: usa o vínculo pelo nome atual e o saldo pronto.
  const supply=await readBuchaSupply(admin,['HE','HE 2']);
  assert.deepEqual([[...supply.needs.get('HE 2')],[...supply.needs.get('HE')],[...supply.stock]],[[['HR BH 001',1]],[['HR BH 001',1]],[['HR BH 001',650]]]);
  // Gravação não baixa de novo.
  await executeHeliceOrder(order.id,{action:'report',requestId:id(),version:order.version,approved:300,scrap:0,waiting:0},'u');
  assert.equal(await stock(),650);
  // Falta no sistema não barra o apontamento: fica negativo até o próximo inventário, que aceita só a bucha contada.
  await mount(700);
  const negative=(await rows())[0];
  assert.deepEqual([negative.finalizada,negative.need],[-50,60]);
  // Contagem que bateu não muda o saldo, mas fica registrada para a acuracidade.
  assert.deepEqual(await saveBuchaInventory({counts:[line((await rows())[1],0)]},'pcp'),{changes:[],confirmed:1,enabled:false});
  assert.deepEqual(await saveBuchaInventory({counts:[line(negative,15)]},'pcp'),{changes:[{sku:'HR BH 001',previous:-50,current:15}],confirmed:0,enabled:false});
  await claimDiretoria('diretor');
  const buchaFamily=(await getDiretoria('diretor')).families.find(family=>family.key==='bucha');
  assert.deepEqual([buchaFamily.counted,buchaFamily.right],[2,1]);
  assert.equal(await stock(),15);
  assert.equal((await admin.query("SELECT count(*)::int total FROM public.audit_log WHERE action='DEBIT_BUCHA'")).rows[0].total,3);
});

test('produção parcial: a fundição de 5 dias tem 5 registros e 5 lotes, sem usar a espera',async()=>{
  const {raw}=await orderFixture('COQUILHA 02');let next=0;const id=()=>(++next).toString(16).padStart(32,'0');
  await admin.query('UPDATE public.product_stock_balances SET physical_quantity=0 WHERE product_id=$1',[raw.id]);
  await adjustLiga({tons:5,version:0},'pcp');
  let lot=(await openBrutoOrder(raw.id,{quantity:2000,requestId:id()},'pcp')).order;const done=[];
  await assert.rejects(executeHeliceOrder(lot.id,{action:'report',requestId:id(),version:1,approved:0,scrap:0,waiting:0,held:2000},'f'),/continuam em Produzindo fundido/);
  await assert.rejects(executeHeliceOrder(lot.id,{action:'report',requestId:id(),version:1,approved:400,scrap:0,waiting:0,held:1500},'f'),/Distribua/);
  for(let left=2000;left;left-=400){
    const command={action:'report',requestId:id(),version:1,approved:400,scrap:0,waiting:0,...(left>400?{held:left-400}:{})},result=await executeHeliceOrder(lot.id,command,'f');
    assert.equal((await executeHeliceOrder(lot.id,command,'f')).idempotent,true);
    done.push(result.order);
    if(left>400){assert.deepEqual([result.child.status,result.child.current_stage.name,result.child.remaining_quantity],['open','Produzindo fundido',left-400]);lot=result.child;}
  }
  const orders=(await listHeliceOrders()).filter(order=>order.kind==='bruto');
  assert.deepEqual([orders.length,orders.every(order=>order.status==='open'&&order.current_stage.name==='Polimento'),orders.reduce((sum,order)=>sum+order.remaining_quantity,0)],[5,true,2000]);
  assert.equal((await getBrutoAnalysis()).liga.stock_kg,5000-2000*.762);
  for(const order of done)await executeHeliceOrder(order.id,{action:'report',requestId:id(),version:order.version,approved:400,scrap:0,waiting:0},'f');
  assert.equal(Number((await admin.query('SELECT physical_quantity FROM public.product_stock_balances WHERE product_id=$1',[raw.id])).rows[0].physical_quantity),2000);
});
test('contagem igual ao saldo encerra as peças que aguardavam o Tiny',async()=>{
  const {product}=await orderFixture();let next=0;const id=()=>(++next).toString(16).padStart(32,'0');
  const plan=await previewHeliceOrder(product.id,3);let {order}=await openHeliceOrder(product.id,{quantity:3,requestId:id(),expectedPlan:plan.planToken},'u');
  while(order.status==='open')({order}=await executeHeliceOrder(order.id,{action:'report',requestId:id(),version:order.version,approved:3,scrap:0,waiting:0},'u'));
  const read=async()=>{const [item]=(await getHeliceAnalysis()).items;return [Number(item.physical_quantity),item.awaiting_tiny_quantity];};
  assert.deepEqual(await read(),[6,3]);
  const workbook=XLSX.read(await exportStockInventory(),{type:'buffer'}),sheet=workbook.Sheets[workbook.SheetNames[0]];
  const row=XLSX.utils.sheet_to_json(sheet,{header:1}).findIndex(line=>line[0]==='HE')+1;XLSX.utils.sheet_add_aoa(sheet,[[6]],{origin:'F'+row});
  const file=XLSX.write(workbook,{type:'buffer',bookType:'xlsx'}),options={actor:'operador',fileName:'contagem.xlsx'};
  const preview=await importStockInventory(file,{...options,preview:true});
  assert.deepEqual([preview.changes.length,preview.unchanged,preview.confirmed[0].sku],[0,1,'HE']);
  assert.deepEqual(await read(),[6,3]);
  await importStockInventory(file,{...options,expectedPlan:preview.planChecksum});
  assert.deepEqual(await read(),[6,0]);
});
import { previewLataoInvoice } from '../../server/purchase-orders.js';
import { readBrassCosts } from '../../server/brass-costs.js';
import { nfeXml } from '../helpers/nfe.js';
test('latão: a nota refaz o custo médio do diâmetro; dúvida pede confirmação e nota repetida é recusada',async()=>{
  await orderFixture('COQUILHA 02');
  await loadBuchaPlanilha(buchaSheet(),{actor:'pcp',fileName:'PCP.xlsm',preview:false});await registerBuchaModels({preview:false},'pcp');
  await adjustLataoStock({balances:{'3/4"':3,'7/8"':0},version:0},'pcp');
  await admin.query("INSERT INTO app_state(key,value,version,updated_at) VALUES('hrn_custos_v1',$1,1,now())",[JSON.stringify({items:{'HR LR 007':{cost:50,unit:'KG'},'HR LR 001':{cost:20,unit:'KG'}},updated_at:'2026-12-31T12:00:00Z'})]);
  const {order}=await createLataoOrder({requestId:'5a'.repeat(16),lines:[{diameter:'3/4"',meters:9,buchas:['HR BH 001']},{diameter:'7/8"',meters:6,buchas:['HR BH 002']}]},'compras');
  // 3/4": 2,42 kg/m; 7/8": 3,30 kg/m.
  const file=nfeXml({number:'900',items:[{code:'A',name:'LATAO RED 7/8',quantity:'19.8',value:'1188.00'},{code:'B',name:'LATAO RED 3/4',quantity:'21.8',value:'1308.00'},{code:'C',name:'PARAFUSO',unit:'UN',quantity:'1',value:'5'}]}),nfe=file.toString('base64');
  const read=await previewLataoInvoice(order.id,file);
  assert.deepEqual([read.number,read.suggested,read.items.map(item=>item.cost_kg)],['900',{'3/4"':1,'7/8"':0},[60,60,null]]);
  const lines=[{diameter:'3/4"',meters:9,item:1},{diameter:'7/8"',meters:3,item:0}],send=(request,extra)=>receiveLataoOrder(order.id,{requestId:request.repeat(16),version:1,invoice:'900',nfe,lines,...extra},'estoque');
  const state=async()=>[Object.fromEntries(Object.entries((await readBrassCosts(admin)).items).map(([diameter,item])=>[diameter,item.cost])),(await getBuchaAnalysis()).latao.map(row=>row.stock_m)];
  await assert.rejects(send('6a',{invoice:'901'}),/XML é da nota 900/);
  await assert.rejects(send('6a',{lines:[lines[0],{...lines[1],item:1}]}),/dois latões/);
  await assert.rejects(send('6a',{lines:[{...lines[0],item:9}]}),/não está nela/);
  // 7/8": o custo triplicou e a nota traz 19,8 kg para 3 m. Sem confirmar, nem o estoque nem o custo mudam.
  await assert.rejects(send('6a'),error=>error.code==='PO_COST_CHECK'&&/200% acima/.test(error.message)&&/19,8 kg/.test(error.message)&&!/HR LR 007/.test(error.message));
  assert.deepEqual(await state(),[{},[3,0]]);
  const done=await send('6a',{confirmCost:true});
  // 3/4": 3 m a 50 e 9 m a 60 = 57,50. 7/8" estava zerado: vale a nota.
  assert.deepEqual(await state(),[{'3/4"':57.5,'7/8"':60},[12,3]]);
  assert.equal((await send('6a',{confirmCost:true})).idempotent,true);
  assert.equal(JSON.stringify(done.order).includes('1308'),false);assert.equal(done.order.events[0].nfe,'3'.repeat(44));
  const rest={requestId:'7a'.repeat(16),version:2,lines:[{diameter:'7/8"',meters:3,item:0}]};
  await assert.rejects(send('7a',{...rest,confirmCost:true}),{code:'PO_INVOICE_REPEATED'});
  await send('7a',{...rest,nfe:null,invoice:'950',lines:[{diameter:'7/8"',meters:3,costKg:70}]});
  assert.deepEqual(await state(),[{'3/4"':57.5,'7/8"':65},[12,6]]);
  const {entries}=await readBrassCosts(admin);
  assert.deepEqual(entries.map(entry=>[entry.diameter,entry.invoice,entry.cost,entry.before,entry.known,entry.average]),[['7/8"','950',70,3,60,65],['3/4"','900',60,3,50,57.5],['7/8"','900',60,0,20,60]]);
  assert.equal((await admin.query("SELECT count(*)::int total FROM audit_log WHERE action='CUSTO_LATAO'")).rows[0].total,2);
});
test('latão sem estoque informado recusa a entrada até a contagem inicial',async()=>{
  await orderFixture('COQUILHA 02');
  await loadBuchaPlanilha(buchaSheet(),{actor:'pcp',fileName:'PCP.xlsm',preview:false});await registerBuchaModels({preview:false},'pcp');
  const diameter='7/8"',stock=async()=>(await getBuchaAnalysis()).latao.find(row=>row.diameter===diameter).stock_m;
  await adjustLataoStock({balances:{[diameter]:null},version:0},'pcp');
  const {order}=await createLataoOrder({requestId:'1f'.repeat(16),diameter,meters:3,buchas:['HR BH 002']},'compras'),receipt={requestId:'2f'.repeat(16),version:1,meters:3,invoice:'1',costKg:50};
  await assert.rejects(receiveLataoOrder(order.id,receipt,'estoque'),{code:'LATAO_STOCK_UNKNOWN'});
  assert.equal(await stock(),null);
  await adjustLataoStock({balances:{[diameter]:200},version:1},'pcp');
  assert.equal((await receiveLataoOrder(order.id,receipt,'estoque')).order.status,'received');
  assert.equal(await stock(),203);
});

import { deleteBomLine, deleteRoutingStep, deleteStep, deleteSupplier, saveSupplier } from '../../server/product-catalog.js';
test('cadastro: cada mudança guarda quem fez, o valor de antes e o de depois',async()=>{
  const {product,raw}=await orderFixture();
  const last=async action=>(await admin.query('SELECT state_key,payload,actor FROM public.audit_log WHERE action=$1 ORDER BY id DESC LIMIT 1',[action])).rows[0],json=row=>typeof row.payload==='string'?JSON.parse(row.payload):row.payload;
  const line=(await admin.query('SELECT id FROM public.product_bom_lines WHERE parent_product_id=$1 AND child_product_id=$2',[product.id,raw.id])).rows[0];
  await deleteBomLine(product.id,line.id,'ana');
  let row=await last('BOM_REMOVE');
  assert.deepEqual([row.state_key,row.actor,json(row).before.child_sku,Number(json(row).before.quantity),json(row).after],['product:'+product.id,'ana','BR',2,null]);
  const {version}=(await admin.query('SELECT version FROM public.master_items WHERE id=$1',[product.id])).rows[0];
  await updateProduct(product.id,{sku:product.primary_sku,description:'Nome novo',itemType:product.item_type,family:product.family,unit:product.unit,status:'active',version},'ana');
  row=json(await last('PRODUCT_EDIT'));
  assert.deepEqual([row.before.description,row.after.description,'primary_sku' in row.after],[product.description,'Nome novo',false]);
  const step=await saveStep({code:'T1',name:'Teste'},'ana'),routing=await addRoutingStep(product.id,{productionStepId:step.id,sequence:90},'ana');
  await deleteRoutingStep(product.id,routing.id,routing.version,'bia');
  assert.deepEqual([(await last('ROUTE_ADD')).actor,(await last('ROUTE_REMOVE')).actor,json(await last('ROUTE_REMOVE')).before.step_name],['ana','bia','Teste']);
  await saveStep({code:'T1',name:'Outro'},'bia',step.id);assert.deepEqual(json(await last('STEP_EDIT')),{before:{name:'Teste'},after:{name:'Outro'}});
  await deleteStep(step.id,'bia');assert.equal(json(await last('STEP_DEL')).before.name,'Outro');
  const supplier=await saveSupplier({legalName:'Fornecedor X'},'ana');await saveSupplier({legalName:'Fornecedor X',phone:'1'},'bia',supplier.id);
  assert.deepEqual(json(await last('SUPPLIER_EDIT')).after,{phone:'1'});
  await deleteSupplier(supplier.id,'bia');assert.equal((await last('SUPPLIER_DEL')).actor,'bia');
  // Recusada: não sobra registro do que não aconteceu.
  await assert.rejects(deleteBomLine(product.id,line.id,'ana'),{code:'BOM_NOT_FOUND'});
  assert.equal((await admin.query("SELECT count(*)::int total FROM public.audit_log WHERE action='BOM_REMOVE'")).rows[0].total,1);
});

import { execFileSync } from 'node:child_process';
import { createPostgresAuthRepository } from '../../server/auth.js';
test('acesso: a contagem de tentativas recomeça depois do bloqueio e o administrador pode ter a senha redefinida no servidor',async t=>{
  const {id}=(await admin.query("INSERT INTO public.auth_users(username,password_hash,must_change_password,active) VALUES('gestor','x',false,true) RETURNING id")).rows[0];
  t.after(()=>admin.query('DELETE FROM public.auth_users WHERE id=$1',[id]));
  const repository=createPostgresAuthRepository(),start=new Date('2027-01-05T12:00:00Z'),fail=minutes=>repository.recordFailedLogin(id,new Date(start.getTime()+minutes*60000));
  let state;for(let attempt=0;attempt<5;attempt++)state=await fail(0);
  assert.deepEqual([state.failed_login_attempts,state.locked_until.toISOString()],[5,'2027-01-05T12:15:00.000Z']);
  state=await fail(16);assert.deepEqual([state.failed_login_attempts,state.locked_until],[1,null]);
  const reset=username=>execFileSync(process.execPath,['scripts/auth/reset-admin.js'],{env:{...process.env,RESET_ADMIN_USERNAME:username,RESET_ADMIN_PASSWORD:'Temporaria-De-Teste-1'},encoding:'utf8',stdio:'pipe'});
  assert.match(reset('gestor'),/Senha temporária definida para gestor/);assert.throws(()=>reset('ninguem'));
  const user=(await admin.query('SELECT password_hash,must_change_password,failed_login_attempts FROM public.auth_users WHERE id=$1',[id])).rows[0];
  assert.deepEqual([user.password_hash.startsWith('$argon2id$'),user.must_change_password,user.failed_login_attempts],[true,true,0]);
  assert.equal((await admin.query("SELECT count(*)::int total FROM public.audit_log WHERE action='ADMIN_RESET' AND state_key='admin:gestor'")).rows[0].total,1);
});

import { previewRevert, revertLastReport } from '../../server/order-revert.js';
const revertKit=()=>{let next=0x5000;const id=()=>(++next).toString(16).padStart(32,'0');return {id,
  report:async(order,approved,extra={})=>executeHeliceOrder(order.id,{action:'report',requestId:id(),version:order.version,approved,scrap:0,waiting:0,location:extra.waiting?'Mesa':'',...extra},'operador'),
  undo:(order,reason='Quantidade errada')=>revertLastReport(order.id,{requestId:id(),version:order.version,reason},'admin'),
  stock:async productId=>Number((await admin.query('SELECT physical_quantity FROM public.product_stock_balances WHERE product_id=$1',[productId])).rows[0].physical_quantity)};};
test('estorno do bruto: devolve a liga, desfaz os lotes separados e a entrada no estoque, uma única vez',async()=>{
  const {product,raw}=await orderFixture('COQUILHA 02'),{id,report,undo,stock}=revertKit();
  await adjustLiga({tons:1,version:0},'pcp');
  const liga=async()=>(await getBrutoAnalysis()).liga.stock_kg;
  const opened=(await openBrutoOrder(raw.id,{quantity:100,requestId:id()},'pcp')).order;
  await assert.rejects(undo(opened),/não tem registro de etapa/);
  const cast=await report(opened,60,{scrap:5,waiting:15,held:30,extra:10});
  assert.equal(await liga(),1000-60*.762);
  const plan=await previewRevert(opened.id);
  assert.deepEqual([plan.stage,plan.pieces,plan.approved,plan.lots.map(lot=>[lot.number,lot.pieces]),plan.returns],['Produzindo fundido',100,60,[[opened.number+'.1',30],[opened.number+'.2',15]],[{sku:'Liga',unit:'kg',quantity:45.72}]]);
  assert.equal(await liga(),1000-60*.762);
  await assert.rejects(revertLastReport(opened.id,{requestId:id(),version:1,reason:'x y z'},'admin'),{code:'ORDER_STALE'});
  await assert.rejects(undo(cast.order,'  '),/motivo/);
  const command={requestId:id(),version:cast.order.version,reason:'Eram 70'};
  const both=await Promise.all([revertLastReport(opened.id,command,'admin'),revertLastReport(opened.id,command,'admin')]);
  assert.deepEqual(both.map(result=>result.idempotent).sort(),[false,true]);
  const back=both[0].order;
  assert.deepEqual([back.status,back.current_stage.name,back.remaining_quantity,back.quantity,back.version,await liga()],['open','Produzindo fundido',100,100,3,1000]);
  assert.deepEqual(back.events.map(event=>[event.action,Boolean(event.reverted_at),event.notes]),[['report',true,''],['revert',false,'Eram 70']]);
  const lots=(await listHeliceOrders()).filter(order=>order.parent_id===opened.id);
  assert.deepEqual(lots.map(lot=>[lot.status,lot.reverted]),[['cancelled',true],['cancelled',true]]);
  await assert.rejects(undo(back),/não tem registro de etapa/);
  await assert.rejects(undo(lots[0]),/cancelado/);
  // Registrar de novo segue normal e os números dos lotes não se repetem.
  const again=await report(back,70,{held:30});
  assert.equal(again.child.number,opened.number+'.3');
  assert.equal(await liga(),1000-70*.762);
  const before=await stock(raw.id),done=await report(again.order,70);
  assert.deepEqual([done.order.status,await stock(raw.id)],['completed',before+70]);
  const reopened=(await undo(done.order)).order;
  assert.deepEqual([reopened.status,reopened.remaining_quantity,'finished_at' in reopened,'finished_quantity' in reopened,await stock(raw.id)],['open',70,false,false,before]);
  const last=reopened.events.at(-1).returns[0];
  assert.deepEqual([last.quantity,last.previous,last.current],[-70,before+70,before]);
  // Bruto já usado por uma OP de hélice: as peças avançaram.
  const finished=(await report(reopened,70)).order,helice=await previewHeliceOrder(product.id,10);
  await openHeliceOrder(product.id,{quantity:10,requestId:id(),expectedPlan:helice.planToken},'pcp');
  await assert.rejects(undo(finished),/já saíram do estoque/);
  assert.equal(await stock(raw.id),before+50);
  const audit=(await admin.query("SELECT action,count(*)::int total FROM public.audit_log WHERE action IN ('REVERT_OP_STAGE','REVERT_SPLIT','LIGA_ESTORNO') GROUP BY 1 ORDER BY 1")).rows;
  assert.deepEqual(audit,[{action:'LIGA_ESTORNO',total:1},{action:'REVERT_OP_STAGE',total:2},{action:'REVERT_SPLIT',total:2}]);
});
test('estorno recusado depois de contagem do estoque: liga ajustada e bruto inventariado',async()=>{
  const {raw}=await orderFixture('COQUILHA 02'),{id,report,undo,stock}=revertKit();
  await adjustLiga({tons:1,version:0},'pcp');
  let {order}=await openBrutoOrder(raw.id,{quantity:20,requestId:id()},'pcp');
  ({order}=await report(order,20));
  await adjustLiga({tons:.9,version:(await getBrutoAnalysis()).liga.version},'pcp');
  await assert.rejects(undo(order),{code:'STOCK_COUNTED',status:409});
  ({order}=await report(order,20));
  const workbook=XLSX.read(await exportStockInventory(),{type:'buffer'}),sheet=workbook.Sheets[workbook.SheetNames[0]],total=await stock(raw.id);
  const row=XLSX.utils.sheet_to_json(sheet,{header:1}).findIndex(line=>line[0]==='COQUILHA 02')+1;XLSX.utils.sheet_add_aoa(sheet,[[total]],{origin:'F'+row});
  const file=XLSX.write(workbook,{type:'buffer',bookType:'xlsx'}),options={actor:'operador',fileName:'contagem.xlsx'};
  const preview=await importStockInventory(file,{...options,preview:true});
  await importStockInventory(file,{...options,expectedPlan:preview.planChecksum});
  await assert.rejects(undo(order),{code:'STOCK_COUNTED'});
  assert.equal(await stock(raw.id),total);
});
test('estorno da hélice: lote movimentado, Embuchamento com buchas, finalização e Tiny',async()=>{
  const {product,raw}=await orderFixture('COQUILHA 02'),{id,report,undo}=revertKit();
  await admin.query('UPDATE public.product_stock_balances SET physical_quantity=5000 WHERE product_id=$1',[raw.id]);
  await loadBuchaPlanilha(buchaSheet(),{actor:'pcp',fileName:'PCP.xlsm',preview:false});await registerBuchaModels({preview:false},'pcp');
  const buchas=async()=>(await getBuchaAnalysis()).rows.sort((a,b)=>a.code.localeCompare(b.code)),count=(rows,quantity)=>saveBuchaInventory({counts:rows.map((row,index)=>({productId:row.product_id,version:row.stock_version,quantity:index?0:quantity}))},'pcp');
  const open=async quantity=>{const plan=await previewHeliceOrder(product.id,quantity);return (await openHeliceOrder(product.id,{quantity,requestId:id(),expectedPlan:plan.planToken},'pcp')).order;};
  const until=async(order,name)=>{while(order.status==='open'&&order.current_stage.name!==name)({order}=await report(order,order.remaining_quantity,order.current_stage.name==='Estoque usinado'?{limitReason:'teste'}:{}));return order;};
  // Lote em espera já liberado: não dá para desfazer a separação.
  const first=await open(40),split=await report(first,30,{waiting:10});
  await executeHeliceOrder(split.child.id,{action:'release',requestId:id(),version:1},'operador');
  await assert.rejects(previewRevert(first.id),/OPH-000001\.1.*já foi movimentado/);
  // Registrado antes de a baixa das buchas ser ligada.
  const early=(await report(await until(await open(20),'Embuchamento'),20)).order;
  await count(await buchas(),500);
  await assert.rejects(undo(early),{code:'STOCK_COUNTED'});
  const mounted=await report(await until(await open(50),'Embuchamento'),45,{scrap:5});
  assert.equal((await buchas())[0].finalizada,450);
  const back=(await undo(mounted.order)).order;
  assert.deepEqual([back.current_stage.name,back.remaining_quantity,(await buchas())[0].finalizada],['Embuchamento',50,500]);
  let done=await until(back,null);
  const free=async()=>{const [item]=(await getHeliceAnalysis()).items;return [Number(item.physical_quantity),item.awaiting_tiny_quantity,item.incoming_quantity];};
  assert.deepEqual([done.status,await free()],['completed',[6,50,60]]);
  // Uma etapa de cada vez, da última para a anterior.
  done=(await undo(done)).order;
  assert.deepEqual([done.current_stage.name,await free()],['Gravação',[6,0,110]]);
  done=(await undo(done)).order;
  assert.deepEqual([done.current_stage.name,done.remaining_quantity,(await buchas())[0].finalizada],['Embuchamento',50,500]);
  // Contada depois do Embuchamento: a contagem manda.
  const counted=(await report(done,50)).order;
  await saveBuchaInventory({counts:[{productId:(await buchas())[0].product_id,version:(await buchas())[0].stock_version,quantity:430}]},'pcp');
  await assert.rejects(undo(counted),{code:'STOCK_COUNTED'});
  assert.equal((await buchas())[0].finalizada,430);
  // Finalizada e já no físico do Tiny.
  const last=await until(counted,null);
  const posting=(await syncTinyStock(stockWorkbook([['HE',56]]),{actor:'t',fileName:'tiny.xlsx',sales:salesWorkbook([['HE',16]]),requestId:'b'.repeat(32),preview:true})).posting;
  await syncTinyStock(stockWorkbook([['HE',56]]),{actor:'t',fileName:'tiny.xlsx',sales:salesWorkbook([['HE',16]]),requestId:'b'.repeat(32),posted:Object.fromEntries(posting.map(row=>[row.key,true]))});
  await assert.rejects(undo(last),/já entraram no estoque pelo Tiny/);
  assert.deepEqual(await free(),[56,0,60]);
});
test('estorno da bucha: devolve o latão, tira o recebimento e desfaz a entrada na Finalizada',async()=>{
  await orderFixture('COQUILHA 02');const {id,report,undo}=revertKit();
  await loadBuchaPlanilha(buchaSheet(),{actor:'pcp',fileName:'PCP.xlsm',preview:false});await registerBuchaModels({preview:false},'pcp');
  await adjustLataoStock({balances:{'3/4"':10},version:0},'pcp');
  const b1=(await getBuchaAnalysis()).rows.find(row=>row.code==='HR BH 001');
  const latao=async()=>(await getBuchaAnalysis()).latao.find(row=>row.diameter==='3/4"').stock_m,ready=async()=>(await getBuchaAnalysis()).rows.find(row=>row.code==='HR BH 001').finalizada;
  let {order}=await openBuchaOrder(b1.product_id,{quantity:50,requestId:id()},'pcp');
  ({order}=await executeHeliceOrder(order.id,{action:'start',requestId:id(),version:1,quantity:50},'pcp'));
  await assert.rejects(undo(order),/não foi um registro de etapa/);
  const cut=await report(order,40,{scrap:4,rework:6});
  assert.equal(await latao(),5.9);
  ({order}=await undo(cut.order));
  assert.deepEqual([order.current_stage.name,order.remaining_quantity,await latao()],['Usinagem',50,10]);
  assert.deepEqual((await getBuchaAnalysis()).lataoMovements.map(item=>[item.type,item.meters]),[['estorno',4.1],['baixa',-4.1],['ajuste',null]]);
  // Estornado o único registro, volta a poder aguardar matéria-prima.
  ({order}=await executeHeliceOrder(order.id,{action:'hold',requestId:id(),version:order.version},'pcp'));
  ({order}=await executeHeliceOrder(order.id,{action:'start',requestId:id(),version:order.version,quantity:50},'pcp'));
  ({order}=await report(order,50));
  await executeOperatorAction('danilo',order.id,{action:'report',requestId:id(),version:order.version,approved:50,scrap:0,waiting:0,location:''},'danilo');
  order=(await listHeliceOrders()).find(item=>item.id===order.id);
  assert.equal(order.current_stage.name,'Aguardando recebimento');
  ({order}=await undo(order));
  assert.deepEqual([order.current_stage.name,order.routing.map(step=>step.code)],['Vulcanização',['BUC-00','BUC-01','BUC-02']]);
  const before=await ready();({order}=await report(order,50));
  assert.equal(await ready(),before+50);
  ({order}=await undo(order));
  assert.deepEqual([order.status,order.current_stage.name,await ready()],['open','Vulcanização',before]);
  // Operador não estorna.
  await assert.rejects(executeOperatorAction('danilo',order.id,{action:'revert',requestId:id(),version:order.version,reason:'teste'},'danilo'));
  assert.equal((await listHeliceOrders()).find(item=>item.id===order.id).version,order.version);
});

import { getConsumo } from '../../server/consumo-view.js';
import { releaseConsumo, saveConsumoCount, zeroConsumo } from '../../server/consumo-stock.js';
const consumoKit=()=>({id:()=>randomBytes(16).toString('hex'),make:async(sku,description,extra={})=>(await createProduct({sku,family:'componentes',description,unit:'PÇ',itemType:'Componente',status:'active',...extra},'pcp')).id,
  item:async sku=>(await getConsumo()).items.find(entry=>entry.sku===sku),count:async(list,notes='conferido')=>{const {items}=await getConsumo();return saveConsumoCount({notes,items:list.map(([sku,quantity])=>({sku,quantity,version:items.find(entry=>entry.sku===sku)?.version}))},'pcp');}});
test('consumo: segue o Tiny até a primeira contagem; depois o Atualizar PCP só traz o vendido',async()=>{
  const {make,item,count}=consumoKit();
  await make('HR MP 001','ORING - MP');await make('HR CXA 002','CAIXA PARDA N1',{itemType:'Caixa'});await make('HR TA 003','TUBO ALUMÍNIO 3 x 1/16');await make('SUP 9','MANGUEIRA');
  const sync=(rows,digit)=>syncTinyStock(stockWorkbook(rows),{actor:'pcp',fileName:'tiny.xlsx',sales:salesWorkbook([['HR MP 001',2]]),requestId:digit.repeat(32)});
  await sync([['HR MP 001',-7],['HR CXA 002',90],['HR TA 003',84],['SUP 9',5]],'a');
  const view=async sku=>{const row=await item(sku);return row&&[row.group,row.source,row.stock,row.unit];};
  assert.deepEqual([await view('HR MP 001'),await view('HR CXA 002'),await view('HR TA 003'),await view('SUP 9')],[['material','tiny',-7,'PÇ'],['caixa','tiny',90,'PÇ'],['tubo','tiny',null,'M'],undefined]);
  const stale=(await item('HR MP 001')).version;
  await count([['HR MP 001',300],['HR TA 003',12.5],['SUP 9',8]],'');
  await assert.rejects(saveConsumoCount({notes:'de novo',items:[{sku:'HR MP 001',quantity:1,version:stale}]},'pcp'),{code:'CONSUMO_STALE'});
  await assert.rejects(count([['HR MP 001',1]],''),/motivo/);
  const result=await sync([['HR MP 001',-20],['HR CXA 002',70],['HR TA 003',1],['SUP 9',1]],'b');
  assert.equal(result.internal,3);
  assert.deepEqual([await view('HR MP 001'),await view('HR CXA 002'),await view('HR TA 003'),await view('SUP 9')],[['material','sistema',300,'PÇ'],['caixa','tiny',70,'PÇ'],['tubo','sistema',12.5,'M'],['outro','sistema',8,'PÇ']]);
  const need=(await getSupplyAnalysis()).rows.find(row=>row.sku==='HR MP 001');
  assert.deepEqual([need.physical,need.sold,need.free],[300,2,298]);
  // Devolvido ao Tiny, volta a seguir a planilha.
  await releaseConsumo({productId:(await item('HR MP 001')).id},'pcp');
  await sync([['HR MP 001',44]],'c');
  assert.deepEqual(await view('HR MP 001'),['material','tiny',44,'PÇ']);
  assert.deepEqual((await admin.query("SELECT action FROM audit_log WHERE state_key='hrn_consumo_v1' ORDER BY created_at")).rows.map(row=>row.action),['CONSUMO_CONTAGEM','CONSUMO_TINY']);
});
test('consumo: o inventário do Estoque Geral também liga o controle; tubo e hélice ficam de fora',async()=>{
  await orderFixture();const {make,item}=consumoKit();
  await make('HR MP 001','ORING - MP');await make('HR TA 003','TUBO ALUMÍNIO 3 x 1/16');
  const apply=async(rows,preview)=>{const workbook=XLSX.read(await exportStockInventory(),{type:'buffer'}),sheet=workbook.Sheets[workbook.SheetNames[0]],lines=XLSX.utils.sheet_to_json(sheet,{header:1});for(const [sku,quantity] of rows)XLSX.utils.sheet_add_aoa(sheet,[[quantity]],{origin:'F'+(lines.findIndex(line=>line[0]===sku)+1)});
    const file=XLSX.write(workbook,{type:'buffer',bookType:'xlsx'}),options={actor:'pcp',fileName:'c.xlsx'},plan=await importStockInventory(file,{...options,preview:true});if(!preview)await importStockInventory(file,{...options,expectedPlan:plan.planChecksum});return plan;};
  assert.match((await apply([['HR TA 003',5]],true)).issues[0].reason,/em metros/);
  await apply([['HR MP 001',40],['HE',7]]);
  const row=await item('HR MP 001');
  assert.deepEqual([row.source,row.stock,row.unit,(await getConsumo()).movements.length],['sistema',40,'PÇ',1]);
  await assert.rejects(saveConsumoCount({items:[{sku:'HE',quantity:1}]},'pcp'),/própria tela/);
});
test('consumo: Dar entrada soma no estoque e baixa os componentes uma única vez',async()=>{
  const {id,make,item,count}=consumoKit(),con=await make('CON 1','CONECTOR'),mola=await make('HR MP 005','MOLA - MP'),fio=await make('HR MP 032','FIO PARA MASTRO - MP',{unit:'MT'}),esfera=await make('HR MP 110','ESFERA - MP'),chapa=await make('HR MP 009','CHAPA - MP',{unit:'KG'}),livre=await make('HR MP 200','ARRUELA - MP');
  for(const [child,quantity,unit]of[[mola,2,'UN'],[fio,250,'MM'],[chapa,1,'M'],[livre,1,'UN']])await addBomLine(con,{childProductId:child,quantity,unit},'pcp');
  await admin.query("INSERT INTO product_bom_lines(parent_product_id,child_product_id,quantity,unit,link_status,source_line_id,source_payload,created_by,updated_by) VALUES($1,$2,NULL,NULL,'pending','c:1','{}','t','t')",[con,esfera]);
  const rows=[['CON 1',0],['HR MP 005',500],['HR MP 032',100],['HR MP 110',50],['HR MP 009',9],['HR MP 200',30]];
  await syncTinyStock(stockWorkbook(rows),{actor:'pcp',fileName:'tiny.xlsx',sales:salesWorkbook([['CON 1',0]]),requestId:'a'.repeat(32)});
  await count([['HR MP 005',100],['HR MP 032',10],['HR MP 110',50],['HR MP 009',9]],'');
  const file=supplySheet({items:[['CON 1','CONECTOR','SHEILA']]}),who={actor:'pcp',fileName:'s.xlsx'};
  await importSupplySheet(file,{...who,preview:false,expectedPlan:(await importSupplySheet(file,who)).planToken});
  await sendSupplyOrder({requestId:id(),lines:[{sku:'CON 1',quantity:30}],materials:[{sku:'HR MP 005',quantity:40}]},'pcp');
  const line=async sku=>(await getSupplyOrders()).lines.find(entry=>entry.sku===sku),used=async()=>[(await item('HR MP 005')).used,(await item('HR MP 200')).used];
  assert.deepEqual([(await line('HR MP 005')).controlled,(await line('CON 1')).controlled,await used()],[true,false,[60,30]]);
  const receipt={requestId:id(),pending:30,quantity:10},target=(await line('CON 1')).id;
  const [first,again]=[await receiveSupplyLine(target,receipt,'pcp'),await receiveSupplyLine(target,receipt,'pcp')];
  assert.deepEqual([again.idempotent,first.stock.moved.map(entry=>[entry.sku,entry.quantity,entry.current]).sort()],[true,[['HR MP 005',-20,80],['HR MP 032',-2.5,7.5]]]);
  assert.deepEqual(first.stock.skipped.map(entry=>[entry.sku,entry.reason]).sort(),[['HR MP 009','unidade'],['HR MP 110','consumo']]);
  // Os 10 recebidos já baixaram a mola; a arruela, ainda do Tiny, continua contando o consumo deles.
  assert.deepEqual(await used(),[40,30]);
  const bought=await receiveSupplyLine((await line('HR MP 005')).id,{requestId:id(),pending:40,quantity:40},'pcp');
  assert.deepEqual([bought.stock.moved[0].current,(await getSupplyAnalysis()).rows.find(row=>row.sku==='HR MP 005').awaiting],[120,0]);
  assert.deepEqual((await getConsumo()).movements.map(entry=>entry.type),['entrada','baixa','baixa','contagem','contagem','contagem','contagem']);
});
test('consumo: tubo sai na CODAN usinagem e caixa na Gravação; o estorno devolve, salvo se houve contagem',async()=>{
  const {raw}=await orderFixture('COQUILHA 02'),{id,report,undo}=revertKit(),{make,item,count}=consumoKit();
  await admin.query('UPDATE public.product_stock_balances SET physical_quantity=5000 WHERE product_id=$1',[raw.id]);
  const helice=await createProduct({sku:'HR HM 015',description:'Hélice 26 mm',itemType:'Hélice usinada',family:'helices',unit:'UN',tinyImportFields:['physical_quantity','expected_outgoing_quantity']},'pcp');
  await addBomLine(helice.id,{childProductId:raw.id,quantity:1,unit:'UN'},'pcp');await seedMetrics(helice.id,{monthly_average:500});
  await syncTinyStock(stockWorkbook([['HR HM 015',0]]),{actor:'pcp',fileName:'tiny.xlsx',sales:salesWorkbook([['HR HM 015',900]]),requestId:'c'.repeat(32),confirmSalesDrop:true});
  await make('HR TA 003','TUBO ALUMÍNIO 3 x 1/16');await make('HR CXA 002','CAIXA PARDA N1',{itemType:'Caixa'});
  await count([['HR TA 003',30],['HR CXA 002',200]],'');
  const stock=async()=>[(await item('HR TA 003')).stock,(await item('HR CXA 002')).stock],plan=await previewHeliceOrder(helice.id,100);
  let {order}=await openHeliceOrder(helice.id,{quantity:100,requestId:id(),expectedPlan:plan.planToken},'pcp');
  assert.deepEqual([(await item('HR TA 003')).used,(await item('HR CXA 002')).used,order.current_stage.name],[3,100,'CODAN usinagem']);
  // 90 aprovadas e 5 em refugo × (26 + 4) mm; as 5 em espera baixam quando forem registradas.
  ({order}=await report(order,90,{scrap:5,waiting:5}));
  assert.deepEqual([await stock(),order.events.at(-1).materials[0].quantity],[[27.15,200],-2.85]);
  order=(await undo(order)).order;
  assert.deepEqual([await stock(),order.current_stage.name],[[30,200],'CODAN usinagem']);
  while(order.status==='open')({order}=await report(order,order.remaining_quantity,{limitReason:order.current_stage.name==='Estoque usinado'?'teste':''}));
  assert.deepEqual(await stock(),[27,100]);
  order=(await undo(order)).order;
  assert.deepEqual(await stock(),[27,200]);
  ({order}=await report(order,100));
  await count([['HR CXA 002',98]]);
  await assert.rejects(undo(order),{code:'STOCK_COUNTED'});
  assert.deepEqual(await stock(),[27,98]);
});
test('consumo: zerar para contagem poupa o que a hélice usa e o que já foi contado',async()=>{
  const {make,item,count}=consumoKit(),{product}=await orderFixture();
  await make('HR MP 001','ORING - MP');await make('HR MP 002','MOLA - MP');await make('HR MP 003','ESFERA - MP');const cola=await make('HR MP 004','COLA - MP');
  await make('HR TA 003','TUBO ALUMÍNIO 3 x 1/16');await make('HR CXA 002','CAIXA PARDA N1',{itemType:'Caixa'});await make('HR CXA 099','CAIXA DO BULBO',{itemType:'Caixa'});await make('HR CLA 11','LATÃO SEXTAVADO 11/16');await make('CON 1','CONECTOR');
  await addBomLine(product.id,{childProductId:cola,quantity:1,unit:'UN'},'pcp');
  const all=[['HR MP 001',-4229],['HR MP 002',500],['HR MP 003',80],['HR MP 004',60],['HR TA 003',7],['HR CXA 002',90],['HR CXA 099',30],['HR CLA 11',12],['CON 1',15],['HE',6]];
  await syncTinyStock(stockWorkbook(all),{actor:'pcp',fileName:'tiny.xlsx',sales:salesWorkbook([['HE',16]]),requestId:'d'.repeat(32)});
  await count([['HR MP 002',321]],'');
  const physical=async()=>Object.fromEntries((await admin.query('SELECT i.primary_sku AS sku,s.physical_quantity::float8 AS q FROM master_items i JOIN product_stock_balances s ON s.product_id=i.id')).rows.map(row=>[row.sku,row.q]));
  const before=await physical();
  assert.equal((await getConsumo()).zeroable,3);
  await assert.rejects(zeroConsumo({expected:2},'pcp'),{code:'CONSUMO_STALE'});
  assert.deepEqual(await physical(),before);
  assert.deepEqual(await zeroConsumo({expected:3},'pcp'),{zeroed:3});
  assert.deepEqual(await physical(),{...before,'HR MP 001':0,'HR MP 003':0,'HR CXA 099':0});
  const view=await getConsumo(),oring=await item('HR MP 001');
  assert.deepEqual([view.zeroable,view.movements.length,view.movements[0].sku,oring.source,oring.stock,oring.counted_at,oring.missing],[0,2,'3 itens','sistema',0,null,null]);
  // O saldo anterior de cada item fica na auditoria.
  const [{payload}]=(await admin.query("SELECT payload FROM audit_log WHERE action='CONSUMO_ZERADO'")).rows;
  assert.deepEqual((typeof payload==='string'?JSON.parse(payload):payload).map(entry=>[entry.sku,entry.previous]).sort(),[['HR CXA 099',30],['HR MP 001',-4229],['HR MP 003',80]]);
  // Primeira contagem depois de zerar não pede motivo; o Atualizar PCP não traz o saldo antigo de volta.
  await count([['HR MP 001',40]],'');
  await syncTinyStock(stockWorkbook(all),{actor:'pcp',fileName:'tiny.xlsx',sales:salesWorkbook([['HE',16]]),requestId:'e'.repeat(32)});
  assert.deepEqual([(await physical())['HR MP 001'],(await physical())['HR MP 003'],(await item('HR MP 001')).counted_by],[40,0,'pcp']);
});
import { saveLot } from '../../server/purchase-lots.js';
test('compra de material: média de venda × lista de materiais, caixa das hélices, lote mínimo e uma OC só',async()=>{
  const {id,make,item,count}=consumoKit(),{product}=await orderFixture();
  const helice=await createProduct({sku:'HR HM 015',description:'Hélice 26 mm',itemType:'Hélice usinada',family:'helices',unit:'UN',tinyImportFields:['physical_quantity','expected_outgoing_quantity']},'pcp');
  await seedMetrics(helice.id,{monthly_average:40});
  const con=await make('CON 1','CONECTOR A'),outro=await make('CON 2','CONECTOR B'),esfera=await make('HR MP 105','ESFERA - MP'),latao=await make('HR CLA 11','LATÃO SEXTAVADO 11/16',{unit:'KG'}),caixa=await make('HR CXA 002','CAIXA PARDA N1',{itemType:'Caixa'});
  for(const [parent,child,quantity,unit]of[[con,esfera,3,'UN'],[outro,esfera,3,'UN'],[con,latao,50,'G'],[con,caixa,1,'UN']])await addBomLine(parent,{childProductId:child,quantity,unit},'pcp');
  await syncTinyStock(stockWorkbook([['CON 1',0],['CON 2',0],['HR MP 105',0],['HR CLA 11',0],['HR CXA 002',0]]),{actor:'pcp',fileName:'tiny.xlsx',sales:salesWorkbook([['CON 1',0]]),requestId:'a'.repeat(32),confirmSalesDrop:true});
  const file=supplySheet({items:[['CON 1','CONECTOR A','SHEILA'],['CON 2','CONECTOR B','SHEILA']]}),who={actor:'pcp',fileName:'s.xlsx'};
  await importSupplySheet(file,{...who,preview:false,expectedPlan:(await importSupplySheet(file,who)).planToken});
  await admin.query(`INSERT INTO app_state(key,value,version,updated_at) VALUES('hrn_suprimentos_medias_v1',$1,1,clock_timestamp()) ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value`,[JSON.stringify({averages:{'CON 1':100,'CON 2':20}})]);
  await count([['HR MP 105',60],['HR CLA 11',0],['HR CXA 002',0]],'');
  const view=async sku=>{const row=await item(sku);return [row.monthly,row.lot,row.suggested];};
  assert.deepEqual([await view('HR MP 105'),await view('HR CLA 11'),await view('HR CXA 002')],[[360,null,300],[5,100,100],[140,null,140]]);
  await assert.rejects(saveLot({productId:esfera,quantity:-1},'pcp'),/Lote mínimo/);
  await assert.rejects(saveLot({productId:product.id,quantity:5},'pcp'),{code:'LOT_ITEM_INVALID'});
  await saveLot({productId:esfera,quantity:1000},'pcp');await saveLot({productId:latao,quantity:0},'pcp');
  assert.deepEqual([await view('HR MP 105'),await view('HR CLA 11')],[[360,1000,1000],[5,null,5]]);
  await saveLot({productId:latao,quantity:null},'pcp');
  const list=await getSupplyMaterials({lines:[{sku:'CON 1',quantity:10}]});
  assert.deepEqual(Object.fromEntries(list.items.map(row=>[row.sku,[row.missing,row.suggested]])),{'HR MP 105':[0,1000],'HR CLA 11':[0.5,100],'HR CXA 002':[10,140]});
  const order=await sendSupplyOrder({requestId:id(),lines:[],materials:list.items.map(row=>({sku:row.sku,quantity:row.suggested}))},'pcp');
  assert.deepEqual([order.ops,order.oc,order.lines],[[],'OCS-000001',3]);
  // O que já está em pedido conta: não sugere de novo.
  assert.deepEqual([(await view('HR MP 105'))[2],(await view('HR CLA 11'))[2],(await view('HR CXA 002'))[2]],[0,0,0]);
  assert.equal((await admin.query("SELECT count(*)::int AS n FROM audit_log WHERE action='COMPRA_LOTE'")).rows[0].n,3);
});
test('OC: compra muda a quantidade, chegada espera a conferência e a diferença fica registrada',async()=>{
  const {id,make,item,count}=consumoKit();
  await make('CON 1','CONECTOR');await make('HR MP 101','ANEL - MP');await make('HR MP 102','CAPA - MP');
  await syncTinyStock(stockWorkbook([['CON 1',0],['HR MP 101',0],['HR MP 102',0]]),{actor:'pcp',fileName:'tiny.xlsx',sales:salesWorkbook([['CON 1',0]]),requestId:'a'.repeat(32)});
  const file=supplySheet({items:[['CON 1','CONECTOR','SHEILA']]}),who={actor:'pcp',fileName:'s.xlsx'};
  await importSupplySheet(file,{...who,preview:false,expectedPlan:(await importSupplySheet(file,who)).planToken});
  await count([['HR MP 101',20],['HR MP 102',0]],'');
  await sendSupplyOrder({requestId:id(),lines:[{sku:'CON 1',quantity:5}],materials:[{sku:'HR MP 101',quantity:137},{sku:'HR MP 102',quantity:50}]},'pcp');
  const line=async sku=>(await getSupplyOrders()).lines.find(entry=>entry.sku===sku),buy=async(sku,extra)=>{const target=await line(sku);return saveSupplyPurchase(target.id,{requestId:id(),pending:target.pending,quantity:target.ordered,value:null,supplier:'Metal Sul',reason:null,place:'fabrica',...extra},'alberto');};
  const arrive=async(sku,quantity,receivedBy='Eliana')=>{const target=await line(sku);return saveSupplyArrival(target.id,{requestId:id(),pending:target.pending,quantity,receivedBy},'pcp');};
  await assert.rejects(buy('HR MP 101',{quantity:500}),/motivo/);
  await assert.rejects(buy('HR MP 101',{quantity:500,supplier:'',reason:'minimo'}),/fornecedor/);
  await assert.rejects(buy('HR MP 101',{quantity:1.5,reason:'outro'}),/inteira/);
  await assert.rejects(buy('CON 1',{}),/só para OC/);
  assert.equal((await buy('HR MP 101',{quantity:500,value:250,reason:'minimo',saveLot:true})).lot,500);
  let row=await item('HR MP 101');
  assert.deepEqual([row.stock,row.on_order,row.lot],[20,500,500]);
  const context=await getSupplyPurchase((await line('HR MP 102')).id);
  assert.deepEqual([context.supplier,context.suppliers.includes('Metal Sul'),context.left],['Metal Sul',true,0]);
  // Comprado a menos: a diferença deixa de contar como em pedido.
  await buy('HR MP 102',{quantity:30,reason:'negociacao'});
  assert.equal((await item('HR MP 102')).on_order,30);
  // Chegou não mexe no estoque nem no em pedido; só a conferência soma.
  await arrive('HR MP 101',480);
  row=await item('HR MP 101');
  assert.deepEqual([row.stock,row.on_order,(await line('HR MP 101')).arrived.by],[20,500,'Eliana']);
  await assert.rejects(cancelSupplyLine((await line('HR MP 101')).id,{requestId:id(),pending:500},'pcp'),{code:'SUPPLY_ARRIVED'});
  const target=await line('HR MP 101'),receipt={requestId:id(),pending:500,quantity:470};
  assert.equal((await receiveSupplyLine(target.id,receipt,'sheila')).left,30);
  assert.equal((await receiveSupplyLine(target.id,receipt,'sheila')).idempotent,true);
  row=await item('HR MP 101');
  assert.deepEqual([row.stock,row.on_order,(await line('HR MP 101')).arrived],[490,30,undefined]);
  const [entry]=(await getSupplyReceipts()).entries;
  assert.deepEqual([entry.requested,entry.ordered,entry.arrived.quantity,entry.quantity,entry.difference.quantity,entry.purchase.supplier],[137,500,480,470,-10,'Metal Sul']);
  await assert.rejects(solveSupplyDifference(entry.difference.id,{requestId:id(),notes:''},'alberto'),/resolvida/);
  await solveSupplyDifference(entry.difference.id,{requestId:id(),notes:'fornecedor vai repor'},'alberto');
  await assert.rejects(solveSupplyDifference(entry.difference.id,{requestId:id(),notes:'de novo'},'alberto'),{code:'SUPPLY_DIFFERENCE_GONE'});
  await assert.rejects(buy('HR MP 101',{quantity:470,reason:'outro'}),/Já entraram 470/);
  // Desfazer a chegada; conferido na Sheila não passa por essa etapa, e o lugar fica para a próxima OC.
  await arrive('HR MP 102',30);await arrive('HR MP 102',0);
  assert.equal((await line('HR MP 102')).arrived,undefined);
  await buy('HR MP 102',{quantity:30,reason:'negociacao',place:'sheila'});
  await assert.rejects(arrive('HR MP 102',30),/fora da fábrica/);
  await cancelSupplyLine((await line('HR MP 102')).id,{requestId:id(),pending:30},'pcp');
  await sendSupplyOrder({requestId:id(),lines:[],materials:[{sku:'HR MP 102',quantity:9}]},'pcp');
  assert.equal((await line('HR MP 102')).place,'sheila');
  assert.deepEqual((await admin.query("SELECT DISTINCT action FROM audit_log WHERE action IN ('SUP_COMPRA','SUP_CHEGADA','SUP_DIFERENCA') ORDER BY action")).rows.map(entry=>entry.action),['SUP_CHEGADA','SUP_COMPRA','SUP_DIFERENCA']);
});
test('Diretoria: só o dono vê; custo do Tiny, falta com motivo e acuracidade',async()=>{
  const {id,make,count}=consumoKit();
  await make('CON 1','CONECTOR');await make('CON 2','VALVULA');await make('CON 3','ENGATE');await make('HR MP 201','ANEL - MP');await make('CON 4','BICO - RV');
  const plan=supplySheet({items:[['CON 4','BICO - RV','ALBERTO']],averages:[['CON 4',10]]}),planned=await importSupplySheet(plan,{actor:'pcp',fileName:'sup.xlsx'});
  await importSupplySheet(plan,{actor:'pcp',fileName:'sup.xlsx',preview:false,expectedPlan:planned.planToken});
  const book=rows=>{const wb=XLSX.utils.book_new();XLSX.utils.book_append_sheet(wb,XLSX.utils.aoa_to_sheet([['Produto','Código (SKU)','Un','Custo médio','Estoque físico','Média mensal'],...rows.map(([sku,cost,stock,average])=>['Produto',sku,'PÇ',cost,stock,average])]),'Sheet1');return XLSX.write(wb,{type:'buffer',bookType:'xlsx'});};
  const send=(rows,sales)=>syncTinyStock(book(rows),{actor:'pcp',fileName:'tiny.xlsx',sales:salesWorkbook(sales),requestId:id(),confirmSalesDrop:true});
  await send([['CON 1',10,100,20],['CON 2',5,30,10],['CON 3',2,40,10],['HR MP 201',1,20,0],['CON 4',1,5,10]],[]);
  // CON 1: saíram 100 no mês, 5 × a média, e faltam 15. CON 2: 35 vendidas para média de 10.
  await send([['CON 1',10,0,20],['CON 2',5,0,10],['CON 3',0,40,10],['HR MP 201',1,20,0],['CON 4',1,0,10]],[['CON 1',15],['CON 2',5],['CON 4',4]]);
  // CON 4: OC aberta há 30 dias, quando o estoque durava meio mês. Já não cobria os 20 dias do prazo, e a OC ainda atrasou.
  await sendSupplyOrder({requestId:id(),lines:[{sku:'CON 4',quantity:50}]},'pcp');
  const opened=new Date(Date.now()-30*86400000).toISOString().slice(0,10);
  await admin.query("UPDATE app_state SET value=jsonb_set(value::jsonb,'{lines,0,date}',to_jsonb($1::text))::text WHERE key='hrn_suprimentos_pedidos_v1'",[opened]);
  await admin.query("UPDATE product_catalog_imports SET imported_at=imported_at-interval '40 days' WHERE source_schema='tiny_stock_v1' AND imported_at=(SELECT min(imported_at) FROM product_catalog_imports WHERE source_schema='tiny_stock_v1')");
  await count([['HR MP 201',18]],'');
  assert.deepEqual([(await getDiretoriaAccess('ana')).access,(await getDiretoriaAccess('beto')).access],['open','open']);
  await assert.rejects(getDiretoria('ana'),{code:'DIRETORIA_FORBIDDEN',status:403});
  assert.deepEqual(await claimDiretoria('ana'),{access:'mine'});
  await assert.rejects(claimDiretoria('beto'),{status:403});await assert.rejects(releaseDiretoria('beto'),{status:403});await assert.rejects(getDiretoria('beto'),{status:403});
  assert.equal((await getDiretoriaAccess('beto')).access,'none');
  const data=await getDiretoria('ana'),row=sku=>data.items.find(item=>item.sku===sku);
  assert.deepEqual([row('CON 1').month_sales,row('CON 1').shortage.quantity,row('CON 1').shortage.reasons],[115,15,['venda']]);
  assert.deepEqual([row('CON 2').month_sales,row('CON 2').shortage.quantity,row('CON 2').shortage.reasons],[35,5,['venda']]);
  const late=row('CON 4').shortage;
  assert.deepEqual([late.quantity,late.reasons,late.order.opened,late.order.coverage,late.order.limit,late.target],[4,['cobertura','compras'],opened,0.5,20,2]);
  assert.deepEqual([row('CON 1').cost,row('CON 1').abc,row('CON 3').cost,row('CON 3').shortage],[10,'A',null,null]);
  assert.deepEqual([data.sales.complete,data.total.ruptures,data.total.counted,data.total.right],[true,3,1,0]);
  await releaseDiretoria('ana');assert.equal((await getDiretoriaAccess('beto')).access,'open');
});

import {getCostSheets,importCostSheet} from '../../server/cost-sheet.js';
import {requireOwner} from '../../server/diretoria.js';
import {saveCosts} from '../../server/item-costs.js';
import {costSheet,stockReport} from '../helpers/cost-sheet.js';
test('custos do balanço: confere sem gravar, vale o mês mais recente e o Tiny cobre o que falta',async()=>{
  const {make}=consumoKit();
  for(const sku of ['CON 1','CON 2'])await make(sku,'ITEM '+sku);
  await saveCosts(admin,new Map([['CON 1',{cost:10,unit:'PÇ'}],['CON 2',{cost:5,unit:'PÇ'}]]),{fileName:'tiny.xlsx'},'pcp');
  const who={actor:'ana',fileName:'balanco 01.11.26.xlsx'},file=costSheet({general:[['CON 1','ITEM',3,20],['FORA','SEM CADASTRO',1,7],['ZERO','SEM CUSTO',1,0]],helices:[['CON 1','ITEM',12]]});
  const count=async()=>(await admin.query("SELECT count(*)::int AS n FROM app_state WHERE key LIKE 'hrn_custos_balanco%'")).rows[0].n;
  const plan=await importCostSheet(file,who);
  assert.deepEqual([plan.month,plan.items,plan.raw,plan.changed,plan.changes[0].before,plan.changes[0].after,plan.without.map(item=>item.sku),plan.unknown.map(item=>item.sku),await count()],['2026-11',2,0,1,10,12,['ZERO'],['FORA'],0]);
  const save=(buffer,month,expectedPlan,aluminum=10)=>importCostSheet(buffer,{...who,preview:false,month,aluminum,expectedPlan});
  await assert.rejects(save(file,'2026-11',plan.planToken,null),/alumínio/);
  await assert.rejects(save(file,'2999-01',plan.planToken),/mês/);await assert.rejects(save(file,'2026-11','x'),{code:'COST_SHEET_STALE'});
  assert.deepEqual(await save(file,'2026-11',plan.planToken),{month:'2026-11',items:2});
  await assert.rejects(save(file,'2026-11',plan.planToken),{code:'COST_SHEET_STALE'});
  const view=async()=>Object.fromEntries((await getCostSheets()).items.map(item=>[item.sku,[item.cost,item.source,item.previous,item.tiny]]));
  assert.deepEqual(await view(),{'CON 1':[12,'helices',null,10],'CON 2':[5,'tiny',null,5]});
  // Mês antigo entra só no histórico e serve de comparação.
  const old=costSheet({general:[['CON 1','ITEM',1,8]]});
  await save(old,'2026-10',(await importCostSheet(old,who)).planToken);
  assert.deepEqual((await view())['CON 1'],[12,'helices',8,10]);
  assert.deepEqual((await getCostSheets()).months.map(item=>[item.month,item.items,item.total]),[['2026-11',2,67],['2026-10',1,8]]);
  // Coquilha pelo peso; NR pela linha da hélice.
  for(const [sku,itemType]of[['COQUILHA 22','Hélice bruta'],['NR 22','Hélice bruta'],['H 22','Hélice usinada'],['H NR','Hélice usinada']])await createProduct({sku,family:'helices',description:itemType==='Hélice bruta'?'Bruto '+sku:'HÉLICE '+sku,unit:'UN',itemType,status:'active'},'ana');
  for(const [parent,child]of[['H 22','COQUILHA 22'],['H NR','NR 22']])await admin.query("INSERT INTO product_bom_lines(parent_product_id,child_product_id,quantity,unit,link_status,source_line_id,source_payload,created_by,updated_by) SELECT p.id,c.id,NULL,NULL,'pending',$3,'{}','ana','ana' FROM master_items p,master_items c WHERE p.primary_sku=$1 AND c.primary_sku=$2",[parent,child,'custo:'+parent]);
  const third=costSheet({general:[['CON 1','ITEM',1,8],['H 22','HÉLICE H 22',1,90],['H NR','HÉLICE H NR',1,95]],helices:[['H 22','HÉLICE H 22',70],['H NR','HÉLICE H NR',66],['COQUILHA 22','COQUILHA 22',55]]});
  const next=await importCostSheet(third,who);assert.equal(next.aluminum,10);
  await save(third,'2026-11',next.planToken,20);
  const bySku=Object.fromEntries((await getCostSheets()).items.map(item=>[item.sku,[item.cost,item.source,item.raw]]));
  assert.deepEqual([bySku['COQUILHA 22'],bySku['H 22'],bySku['H NR']],[[60,'aluminio',null],[90,'geral',60],[95,'geral',66]]);
  await claimDiretoria('ana');
  assert.equal((await getDiretoria('ana')).costs.month,'2026-11');
  await requireOwner('ana');await assert.rejects(requireOwner('beto'),{status:403});
  await releaseDiretoria('ana');
  assert.equal((await admin.query("SELECT count(*)::int AS n FROM audit_log WHERE action='CUSTO_BALANCO'")).rows[0].n,3);
});

import {exportBalance,getBalance,importStockReport,recordPosition,redoClosing} from '../../server/balance-closing.js';
import {getStateSnapshot} from '../../server/database.js';
test('balanço: a planilha fecha o mês dela, o primeiro Atualizar PCP fecha o seguinte e nada disso sai no estado geral',async()=>{
  const {id,make}=consumoKit();await make('CON 1','CONECTOR');
  const position=(stock,at)=>recordPosition(admin,stock,{fileName:'tiny.xlsx',at},'pcp'),months=async()=>(await getBalance()).closings.map(item=>[item.month,item.source,item.total,item.items]);
  // Sem planilha ainda: guarda a posição e não fecha.
  await position({'CON 1':[4,'CONECTOR']},'2026-11-02T12:00:00Z');assert.deepEqual(await months(),[]);
  const who={actor:'ana',fileName:'balanco 01.10.26.xlsx'},file=costSheet({general:[['CON 1','CONECTOR',3,20],['HR CXA 1','CAIXA',10,2]]});
  await importCostSheet(file,{...who,preview:false,month:'2026-10',aluminum:10,expectedPlan:(await importCostSheet(file,who)).planToken});
  assert.deepEqual(await months(),[['2026-11','tiny',80,1],['2026-10','planilha',80,2]]);
  // O mês fechado não muda com os envios seguintes; só ao refazer. Item novo vem com o custo do Tiny e a categoria da regra.
  await saveCosts(admin,new Map([['HR MP 9',{cost:3,unit:'PÇ'}]]),{fileName:'tiny.xlsx'},'pcp');
  await position({'CON 1':[1,'CONECTOR'],'HR MP 9':[2,'ANEL - MP'],'HR CXA 1':[-5,'CAIXA']},'2026-11-20T12:00:00Z');
  await position({'CON 1':[99,'CONECTOR']},'2026-11-10T12:00:00Z');
  assert.deepEqual((await months())[0],['2026-11','tiny',80,1]);assert.equal((await getBalance()).position.total,26);
  assert.deepEqual(await redoClosing('ana'),{month:'2026-11'});
  const [closing]=(await getBalance()).closings;
  assert.deepEqual([closing.total,closing.categories.filter(item=>item.items).map(item=>[item.name,item.value]),closing.guessed.map(item=>item.sku)],[26,[['MP',6],['OK',20]],['HR MP 9']]);
  const sheet=XLSX.read((await exportBalance('2026-11')).buffer,{type:'buffer'});
  assert.deepEqual(XLSX.utils.sheet_to_json(sheet.Sheets.Resumo,{header:1,blankrows:false}).at(-1),['TOTAL',26,2,1]);
  await assert.rejects(exportBalance('2026-01'),{status:404});await assert.rejects(exportBalance('x'),{status:404});
  // Atualizar PCP de verdade, com um item sem cadastro no PCP.
  const wb=XLSX.utils.book_new();XLSX.utils.book_append_sheet(wb,XLSX.utils.aoa_to_sheet([['Produto','Código (SKU)','Un','Custo médio','Estoque físico'],['CONECTOR','CON 1','PÇ',1,7],['FORA DO PCP','FORA 1','PÇ',5,2]]),'Sheet1');
  await syncTinyStock(XLSX.write(wb,{type:'buffer',bookType:'xlsx'}),{actor:'pcp',fileName:'tiny.xlsx',sales:salesWorkbook([]),requestId:id(),confirmSalesDrop:true});
  assert.equal((await getBalance()).position.total,140);
  const stored=(await admin.query("SELECT key FROM app_state WHERE key LIKE 'hrn_custos_%'")).rows.map(row=>row.key),{data}=await getStateSnapshot();
  assert.ok(stored.length>=5);assert.deepEqual(Object.keys(data).filter(key=>key.startsWith('hrn_custos_')),[]);
});

import {standardRouting,brutoRouting,buchaRouting} from '../../server/production-stages.js';
test('balanço: brutos, etapas, buchas, liga e material contado vêm do PCP',async()=>{
  const {make,count}=consumoKit(),helice={family:'helices',itemType:'Hélice usinada',unit:'UN'},bruto={family:'helices',itemType:'Hélice bruta',unit:'UN'};
  const ids={};for(const [sku,name,extra]of[['H 22','HÉLICE H 22',helice],['H NR','HÉLICE H NR',helice],['COQUILHA 22','Bruto 22',bruto],['NR 22','Bruto NR 22',bruto],['HR BH 1','BUCHA',{itemType:'Bucha'}],['HR MP 1','COLA - MP',{}],['HR MP 2','ANEL - MP',{}]])ids[sku]=await make(sku,name,extra);
  for(const [parent,child]of[['H 22','COQUILHA 22'],['H NR','NR 22']])await admin.query("INSERT INTO product_bom_lines(parent_product_id,child_product_id,quantity,unit,link_status,source_line_id,source_payload,created_by,updated_by) VALUES($1,$2,NULL,NULL,'pending',$3,'{}','ana','ana')",[ids[parent],ids[child],'bal:'+parent]);
  for(const [sku,quantity]of[['COQUILHA 22',10],['NR 22',4],['HR BH 1',30]])await admin.query("INSERT INTO product_stock_balances(product_id,physical_quantity,stock_authority,source_position_at,updated_by) VALUES($1,$2,'erp',now(),'ana') ON CONFLICT(product_id) DO UPDATE SET physical_quantity=EXCLUDED.physical_quantity,stock_authority='erp'",[ids[sku],quantity]);
  await count([['HR MP 1',8]],'');
  await admin.query("INSERT INTO app_state(key,value,version,updated_at) VALUES('hrn_liga_stock_v1',$1,1,now())",[JSON.stringify({balance_kg:50,movements:[]})]);
  const order=async(number,sku,kind,routing,stage,quantity,extra={})=>admin.query('INSERT INTO app_state(key,value,version,updated_at) VALUES($1,$2,1,now())',['hrn_helice_order_v1:'+number,JSON.stringify({id:number,number,...(kind?{kind}:{}),product_id:ids[sku],sku,description:sku,quantity,remaining_quantity:quantity,status:'open',completed_stage_count:stage,routing,consumption:[],version:1,...extra})]);
  await order('A','COQUILHA 22','bruto',brutoRouting(),0,100);await order('B','COQUILHA 22','bruto',brutoRouting(),1,7);
  await order('C','H 22',null,standardRouting(),3,5);await order('D','H 22',null,standardRouting(),6,2,{status:'waiting'});await order('E','H NR',null,standardRouting(),5,3);
  await order('F','HR BH 1','bucha',buchaRouting(),1,40);await order('G','HR BH 1','bucha',buchaRouting(),2,6);await order('H','H 22',null,standardRouting(),3,9,{status:'cancelled'});
  const who={actor:'ana',fileName:'balanco 01.10.26.xlsx'},file=costSheet({general:[['H 22','HÉLICE H 22',1,90],['H NR','HÉLICE H NR',1,95],['HR ALU 001','ALUMÍNIO',1,15]],helices:[['H 22','HÉLICE H 22',70],['H NR','HÉLICE H NR',66],['HR BH 1','BUCHA',4],['HR MP 1','COLA - MP',2]]});
  await importCostSheet(file,{...who,preview:false,month:'2026-10',aluminum:10,expectedPlan:(await importCostSheet(file,who)).planToken});
  await recordPosition(admin,{'H 22':[2,'HÉLICE H 22'],'HR BH 1':[9,'BUCHA'],'HR MP 1':[999,'COLA - MP'],'HR ALU 001':[999,'ALUMÍNIO'],'B H 22':[241,'HÉLICE BRUTA'],'HR-HC-022':[500,'HÉLICE COQUILHADA DA COQUILHA 22']},{fileName:'tiny.xlsx',at:'2026-11-02T12:00:00Z'},'pcp');
  const [closing]=(await getBalance()).closings,kinds=Object.fromEntries(closing.system.map(group=>[group.kind,group.items.map(item=>[item.sku,item.quantity,item.value])]));
  // COQUILHA 22: 3 kg × 10. A OP A ainda está na fundição e conta como liga; bucha: finalizada do Tiny (9) e a já usinada do PCP (6); nem o saldo de 30 nem a OP em aberto de 40.
  assert.deepEqual(kinds,{processo:[['COQUILHA 22',7,210],['COQUILHA 22',7,210],['NR 22',3,198]],bruto:[['COQUILHA 22',10,300],['NR 22',4,264]],bucha:[['HR BH 1',6,24]],liga:[['HR ALU 001',50,750]],material:[['HR MP 1',8,16]]});
  assert.deepEqual([closing.categories.find(item=>item.name==='OK').value,closing.items,closing.pending.map(item=>[item.sku,item.quantity,item.value])],[180,6,[['HR BH 1',9,36]]]);
  const sheet=XLSX.read((await exportBalance('2026-11')).buffer,{type:'buffer'});
  assert.deepEqual([...new Set(XLSX.utils.sheet_to_json(sheet.Sheets.Itens).map(row=>row.Origem))],['Tiny','PCP']);
  // Relatório Visão Financeira do Estoque: valor do Tiny naquela data, latão pelos metros da tela Buchas e nada gravado antes de confirmar.
  await admin.query("INSERT INTO app_state(key,value,version,updated_at) VALUES('hrn_bucha_planilha_v1',$1,1,now()) ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value",[JSON.stringify({buchas:[],helices:[],pieces:[],latao:[{diameter:'1"',sku:'HR LR 006',stock_m:10},{diameter:'7/8"',sku:'HR LR 001',stock_m:null}]})]);
  await admin.query("DELETE FROM app_state WHERE key IN ('hrn_latao_stock_v1','hrn_bucha_settings_v1')");
  const report=stockReport([['H 22','HÉLICE H 22',4,'PC',100,400],['H 99','HÉLICE NOVA',1,'PC',50,50],['HR BH 1','BUCHA',9,'PC',8,72],['HR MP 1','COLA - MP',999,'PC',3,2997],['HR LR 006','LATÃO REDONDO 1"',500,'Kg',60,30000],['HR LR 001','LATÃO REDONDO 7/8"',2,'Kg',50,100],['B H 22','HÉLICE BRUTA',241,'PC',10,2410],['H NR','HÉLICE H NR',-3,'PC',95,0]]);
  const from={actor:'ana',fileName:'relatorio-visao-financeira-estoque_01-12-2026.xls'},before=JSON.stringify((await getBalance()).closings),plan=await importStockReport(report,from);
  assert.equal(JSON.stringify((await getBalance()).closings),before);
  assert.deepEqual([plan.month,plan.tiny,plan.saved.map(item=>item.month+' '+item.source)],['2026-12',{total:36029,items:7,negative:1,brutos:2410},['2026-11 tiny','2026-10 planilha']]);
  const lines=Object.fromEntries(plan.closing.system.map(group=>[group.kind,group.value]));
  assert.deepEqual([lines.bucha,lines.material,lines.latao],[24,24,2584.21]);
  assert.deepEqual(plan.closing.outside.map(item=>[item.sku,item.value]),[['HR LR 001',100]]);
  assert.deepEqual([plan.closing.categories.find(item=>item.name==='OK').value,plan.closing.guessed.map(item=>item.sku),plan.closing.pending.map(item=>[item.sku,item.value])],[450,['H 99','HR BH 1'],[['HR BH 1',72]]]);
  await assert.rejects(importStockReport(report,{...from,preview:false,month:'2026-13',expectedPlan:plan.planToken}),/mês/);
  await assert.rejects(importStockReport(report,{...from,preview:false,month:'2026-12',expectedPlan:'velho'}),{code:'BALANCE_STALE'});
  assert.deepEqual(await importStockReport(report,{...from,preview:false,month:'2026-12',expectedPlan:plan.planToken}),{month:'2026-12'});
  const [saved,...older]=(await getBalance()).closings;
  assert.deepEqual([saved.month,saved.source,saved.total,saved.outside],['2026-12','visao',plan.closing.total,plan.closing.outside]);assert.equal(JSON.stringify(older),before);
  await assert.rejects(importStockReport(report,{...from,preview:false,month:'2026-12',expectedPlan:plan.planToken}),{code:'BALANCE_STALE'});
});

import {config as serverConfig} from '../../server/config.js';
import {TINY_CONNECTION_KEY,beginTinyLogin,disconnectTiny,finishTinyLogin,getTinyStatus,setTinyDependencies,startTinyComparison,tickTiny} from '../../server/tiny-auto.js';
import {fakeTiny,tinyOrder,tinyStock} from '../helpers/fake-tiny.js';
test('Tiny automático: conecta, compara com a planilha e não grava estoque nem vendido',async()=>{
  serverConfig.proxySharedSecret='x'.repeat(40);
  const {id,make}=consumoKit();
  for(const sku of ['CON 1','CON 2','CON 3','CON 4'])await make(sku,'ITEM '+sku);
  const book=rows=>{const wb=XLSX.utils.book_new();XLSX.utils.book_append_sheet(wb,XLSX.utils.aoa_to_sheet([['Produto','Código (SKU)','Estoque físico'],...rows.map(([sku,stock])=>['Produto',sku,stock])]),'Sheet1');return XLSX.write(wb,{type:'buffer',bookType:'xlsx'});};
  await syncTinyStock(book([['CON 1',10],['CON 2',20],['CON 3',30]]),{actor:'pcp',fileName:'tiny.xlsx',sales:salesWorkbook([['CON 1',4],['CON 2',2]]),requestId:id()});
  const tiny=fakeTiny({stock:[tinyStock('CON 1',10),tinyStock('CON 2',18),tinyStock('CON 4',7)],orders:[tinyOrder(1,0,[['CON 1',3]]),tinyOrder(2,3,[['CON 1',3],['NOVO',1]],{nature:'Garantia'}),tinyOrder(3,7,[['CON 2',2]])]});
  setTinyDependencies({fetch:tiny.fetch,sleep:async()=>{}});
  const frozen=async()=>JSON.stringify([(await admin.query('SELECT * FROM product_stock_balances ORDER BY product_id')).rows,(await admin.query('SELECT id,result FROM product_catalog_imports ORDER BY id')).rows,(await admin.query('SELECT * FROM master_items ORDER BY id')).rows]);
  const before=await frozen();
  assert.equal((await getTinyStatus()).connected,false);
  assert.equal(await tickTiny(),null);
  await assert.rejects(startTinyComparison('manual','ana'),{code:'TINY_DISCONNECTED'});
  await assert.rejects(beginTinyLogin({clientId:'app',clientSecret:'segredo',redirectUri:'http://erp.test/outra'},'ana'),/retorno/);
  const {url}=await beginTinyLogin({clientId:'app',clientSecret:'segredo-do-app',redirectUri:'http://erp.test/tiny'},'ana'),state=new URL(url).searchParams.get('state');
  await assert.rejects(finishTinyLogin({code:'abc',state:'outro'},'ana'),{code:'TINY_LOGIN_STALE'});
  await assert.rejects(finishTinyLogin({code:'abc',state},'beto'),{code:'TINY_LOGIN_STALE'});
  await finishTinyLogin({code:'abc',state},'ana');
  await assert.rejects(finishTinyLogin({code:'abc',state},'ana'),{code:'TINY_LOGIN_STALE'});
  const stored=JSON.stringify([(await admin.query('SELECT value FROM app_state WHERE key=$1',[TINY_CONNECTION_KEY])).rows,(await admin.query('SELECT * FROM audit_log WHERE state_key=$1',[TINY_CONNECTION_KEY])).rows]);
  for(const secret of ['segredo-do-app','acesso-1','renova-1'])assert.equal(stored.includes(secret),false);
  const run=await startTinyComparison('planilha','ana');
  await assert.rejects(startTinyComparison('manual','ana'),{code:'TINY_RUNNING'});
  await run.done;
  const {result,runs,connected,connected_by:by,...status}=await getTinyStatus();
  assert.deepEqual([connected,by,status.running,runs.length,runs[0].ok,runs[0].differences],[true,'ana',null,1,true,2]);
  assert.equal(/acesso|segredo|renova/.test(JSON.stringify(await getTinyStatus())),false);
  assert.deepEqual(result.rows.map(row=>[row.sku,row.physical,row.tiny_physical,row.sold,row.tiny_sold,row.natures]),[['CON 1',10,10,4,6,{Venda:3,Garantia:3}],['CON 2',20,18,2,2,{Venda:2}]]);
  assert.deepEqual([result.count.stock,result.count.stock_equal,result.count.sold_equal,result.missing.map(row=>row.sku),result.untagged.map(row=>row.sku),result.unregistered.map(row=>[row.sku,row.quantity])],[2,1,result.count.sold-1,['CON 3'],['CON 4'],[['NOVO',1]]]);
  assert.equal(await frozen(),before);
  // Das 7h: roda uma vez; o token é renovado sozinho.
  const tomorrow=new Date();tomorrow.setUTCHours(39,0,0,0);
  const daily=await tickTiny(tomorrow.getTime());await daily.done;
  assert.equal(tiny.refresh,2);
  assert.deepEqual((await getTinyStatus()).runs.map(item=>[item.trigger,item.ok]),[['diario',true],['planilha',true]]);
  // Autorização vencida: para e pede nova conexão.
  tiny.refuse=true;tiny.before=()=>({status:401});
  await (await startTinyComparison('manual','ana')).done;
  const lost=await getTinyStatus();
  assert.deepEqual([lost.connected,lost.expired,lost.runs[0].ok,/venceu/.test(lost.runs[0].error),lost.result.differences],[false,true,false,true,2]);
  await disconnectTiny('ana');
  assert.deepEqual([(await getTinyStatus()).expired,await frozen()],[false,before]);
});
