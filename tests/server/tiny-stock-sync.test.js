import assert from 'node:assert/strict';
import test from 'node:test';
import XLSX from 'xlsx';
import {parseTinyStock} from '../../server/tiny-stock-sync.js';
function workbook(rows,headers=['Produto','Código (SKU)',null,null,null,null,null,null,'Estoque físico']){const wb=XLSX.utils.book_new();XLSX.utils.book_append_sheet(wb,XLSX.utils.aoa_to_sheet([headers,...rows]),'Sheet1');return XLSX.write(wb,{type:'buffer',bookType:'xlsx'});}
const row=(sku,value)=>['Produto',sku,null,null,null,null,null,null,value];
test('Tiny usa físico da coluna I e preserva negativos e zero',()=>{assert.deepEqual(parseTinyStock(workbook([row('A',-2),row('B',0)])),[{sku:'A',quantity:-2},{sku:'B',quantity:0}]);});
test('Tiny rejeita duplicados, saldo vazio e layout diferente antes de escrever',()=>{assert.throws(()=>parseTinyStock(workbook([row('A',1),row('a',2)])));assert.throws(()=>parseTinyStock(workbook([row('A',null)])));assert.throws(()=>parseTinyStock(workbook([row('A',2)],['Código','Produto'])));});
import {identifyPcpFiles,parseSales} from '../../server/tiny-stock-sync.js';
const book=(rows,type='xlsx')=>{const wb=XLSX.utils.book_new();XLSX.utils.book_append_sheet(wb,XLSX.utils.aoa_to_sheet(rows),'Vendas');return XLSX.write(wb,{type:'buffer',bookType:type});};
const SALES=['Produto','Código (SKU)','Quantidade','Valor','Frete','Total',null];
test('vendidos: lê .xls, soma SKU repetido, ignora linha vazia e total e separa linha sem SKU',()=>{
 const {items,withoutSku}=parseSales(book([SALES,['A','HR A',4,1,0,1,null],['A','hr a',2,1,0,1,null],['B','HR B',0,1,0,1,null],['Avulso',null,3,1,0,1,null],['Total',null,9,1,0,1,null],[null,null,null,null,null,null,null]],'biff8'));
 assert.deepEqual(items.map(item=>[item.sku,item.quantity]),[['HR A',6],['HR B',0]]);assert.deepEqual(withoutSku,[{sku:'',description:'Avulso',quantity:3}]);
 assert.deepEqual(parseSales(book([SALES])).items,[]);
 for(const bad of [null,'4 pç',-1])assert.throws(()=>parseSales(book([SALES,['A','HR A',bad]])),/linha 2: quantidade inválida/);
 assert.throws(()=>parseSales(book([['Produto','SKU'],['A','HR A']])),/não encontrei as colunas/);
});
test('as duas planilhas são reconhecidas pelas colunas, em qualquer ordem',()=>{
 const stock={name:'tiny.xlsx',buffer:workbook([row('A',1)])},sales={name:'vendas.xls',buffer:book([SALES,['A','A',1]],'biff8')},other={name:'outra.xlsx',buffer:book([['X'],['1']])};
 for(const files of [[stock,sales],[sales,stock]]){const found=identifyPcpFiles(files);assert.equal(found.stock.name,'tiny.xlsx');assert.equal(found.sales.name,'vendas.xls');}
 assert.throws(()=>identifyPcpFiles([stock,stock]),/Falta a de peças vendidas/);assert.throws(()=>identifyPcpFiles([sales,sales]),/Falta a de estoque/);
 assert.throws(()=>identifyPcpFiles([stock,other]),/outra\.xlsx: não reconheci/);assert.throws(()=>identifyPcpFiles([stock]),/Envie as duas/);assert.throws(()=>identifyPcpFiles(undefined),/Envie as duas/);
});
import {parseTinyAverages} from '../../server/tiny-stock-sync.js';
test('média mensal do Tiny: coluna ausente ou vazia não é zero',()=>{
 const head=['Produto','Código (SKU)','Estoque físico','Média mensal'];
 assert.equal(parseTinyAverages(workbook([row('A',1)])),null);
 assert.equal(parseTinyAverages(workbook([['A','A',1,null],['B','B',2,null]],head)),null);
 assert.deepEqual([...parseTinyAverages(workbook([['A','hr a',1,7.5],['B','B',2,0],['C','C',2,null]],head))],[['HR A',7.5],['B',0]]);
});

import {salesDrop} from '../../server/sales-drop.js';
const change=(sku,previous,current,before,now)=>({sku,description:sku,previous,current,fields:['physical_quantity','expected_outgoing_quantity'],previousMetrics:{expected_outgoing_quantity:before},metrics:{expected_outgoing_quantity:now}});
test('vendidos incompletos: avisa quando o vendido some sem o estoque baixar',()=>{
 // Exemplo da auditoria: 50 no físico e 140 vendidos; sai do relatório e a falta de 90 some.
 const drop=salesDrop([change('A','50',50,'140',0),change('B','10',10,'20',20)]);
 assert.deepEqual([drop.previous_items,drop.previous_pieces,drop.zeroed,drop.lost_pieces],[2,160,1,140]);
 assert.deepEqual(drop.items,[{sku:'A',description:'A',sold:140,now:0,lost:140,hides_shortage:true}]);
 // Muitos itens a zero, com poucas peças: 3 de 9.
 const many=[...'ABC'].map(sku=>change(sku,5,5,2,0)),rest=[...'DEFGHI'].map(sku=>change(sku,50,50,40,40));
 assert.equal(salesDrop([...many,...rest]).zeroed,3);
 assert.equal(salesDrop([...many,...rest,change('J',50,50,40,40)]),null);
 assert.equal(salesDrop([...many.slice(1),...rest]),null);
});
test('falta que some pede confirmação mesmo com pouca perda; peça lançada entra na conta da entrega',()=>{
 // Auditoria, A6: 1 hélice com 280 de 579 peças.
 const drop=salesDrop([change('A',50,50,280,0),change('B',500,500,299,299)]);
 assert.deepEqual([drop.incomplete,drop.lost_pieces,drop.items.map(item=>item.sku)],[false,280,['A']]);
 // 40 prontas entraram no Tiny e 40 vendidas saíram: o físico não mudou, mas houve entrega.
 const item={...change('A',50,50,40,0),productId:'a'};
 assert.equal(salesDrop([item]).lost_pieces,40);assert.equal(salesDrop([item],new Map([['a',40]])),null);
});
test('vendidos: entrega, venda nova e primeira carga não pedem confirmação',()=>{
 // As 140 vendidas saíram do estoque.
 assert.equal(salesDrop([change('A',200,60,140,0)]),null);
 assert.equal(salesDrop([change('A',200,130,140,0)]).lost_pieces,70);
 assert.equal(salesDrop([change('A',200,131,140,71)]),null);
 assert.equal(salesDrop([change('A',null,60,null,30),change('B',5,5,0,9)]),null);
 // Sem linha no Tiny o físico não muda: a queda não tem explicação.
 assert.equal(salesDrop([change('A',null,null,4,0)]).items[0].hides_shortage,false);
 assert.equal(salesDrop([{...change('A',5,5,40,0),fields:['physical_quantity']}]),null);
});
