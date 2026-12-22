import assert from 'node:assert/strict';import test from 'node:test';import {calculateStockPlanning} from '../../server/stock-planning.js';
test('estoque virtual usa físico menos vendido mais produção do ERP',()=>{const item=calculateStockPlanning({physical_quantity:'10.00000000',expected_outgoing_quantity:4},5);assert.equal(item.stock_one_quantity,6);assert.equal(item.incoming_quantity,5);assert.equal(item.virtual_quantity,11);});
test('ausência não vira zero e saldos negativos são preservados',()=>{assert.equal(calculateStockPlanning({physical_quantity:2,expected_outgoing_quantity:5},0).virtual_quantity,-3);assert.equal(calculateStockPlanning({physical_quantity:null,expected_outgoing_quantity:4},0).virtual_quantity,null);assert.equal(calculateStockPlanning({physical_quantity:10,expected_outgoing_quantity:4}).virtual_quantity,null);});
import XLSX from 'xlsx';import {parseTinyStock} from '../../server/tiny-stock-sync.js';import {tinyImportFields} from '../../server/tiny-import-policy.js';
test('Tiny lê só SKU e físico, inclusive em permissões legadas',()=>{
 const book=XLSX.utils.book_new();XLSX.utils.book_append_sheet(book,XLSX.utils.aoa_to_sheet([['Produto','Código (SKU)',null,null,null,null,'Entradas previstas','Saídas previstas','Estoque físico','Estoque virtual','Estoque mínimo','Média mensal'],['Produto','SKU',null,null,null,null,999,4,10,999,90,'texto']]),'Sheet1');
 assert.deepEqual(parseTinyStock(XLSX.write(book,{type:'buffer',bookType:'xlsx'})),[{sku:'SKU',quantity:10}]);
 assert.deepEqual(tinyImportFields({tiny_import_enabled:true,source_metadata:{tinyImportFields:['incoming_quantity','virtual_quantity','monthly_average','period_outgoing_quantity','expected_outgoing_quantity']}}),['expected_outgoing_quantity']);
 assert.deepEqual(tinyImportFields({tiny_import_enabled:true}),['expected_outgoing_quantity','physical_quantity']);
});
import {attachTinyStockMetrics} from '../../server/tiny-stock-metrics.js';
test('valor antigo de saídas do período não é exibido como máximo histórico',async()=>{
 const items=[{id:'legacy',physical_quantity:10}];const client={query:async(sql)=>({rows:sql.includes("key LIKE 'hrn_helice_order_v1:%'")?[]:[{product_id:'legacy',physical_quantity:'10',stock_authority:'tiny_import',metrics:{period_outgoing_quantity:888,expected_outgoing_quantity:4,monthly_average:2}}]})};
 await attachTinyStockMetrics(client,items);assert.equal(items[0].period_outgoing_quantity,null);assert.equal(items[0].monthly_average,2);assert.equal(items[0].virtual_quantity,6);
});
