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
