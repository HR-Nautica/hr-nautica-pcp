import test from 'node:test';import assert from 'node:assert/strict';import vm from 'node:vm';import {readFileSync} from 'node:fs';
const c=vm.createContext({});vm.runInContext(readFileSync('public/js/helice-table-view.js','utf8'),c);const view=c.HeliceTableView;
test('cores pelo estoque: vermelho em falta, laranja abaixo da meta, verde na meta; OP não conta',()=>{
const base={physical_quantity:10,stock_one_quantity:5,monthly_average:5,coverage_months:1};
const see=(change,target=2)=>{const {key,tone,label}=view.stockStatus({...base,...change},target);return [key,tone,label];};
assert.deepEqual(see({stock_one_quantity:-18}),['missing','danger','Faltam 18 pç']);
assert.deepEqual(see({physical_quantity:-1,stock_one_quantity:null}),['missing','danger','Estoque negativo']);
// Cobertura virtual alta por causa de OP não deixa verde: era o caso "na meta" com prioridade 2.
assert.deepEqual(see({coverage_months:9}),['low','warning','1 mês em estoque']);
assert.deepEqual(see({physical_quantity:0,stock_one_quantity:0,coverage_months:9}),['low','warning','Sem estoque livre']);
assert.deepEqual(see({stock_one_quantity:9.99}),['low','warning','1,9 mês em estoque']);
assert.deepEqual(see({stock_one_quantity:0.2}),['low','warning','Menos de 0,1 mês em estoque']);
assert.deepEqual(see({stock_one_quantity:10}),['covered','success','2 meses em estoque']);
assert.equal(see({},1)[0],'covered');
assert.equal(see({monthly_average:0,coverage_months:6})[0],'no-demand');
assert.equal(see({monthly_average:0,stock_one_quantity:-2})[0],'missing');
assert.equal(see({physical_quantity:null})[0],'unknown');assert.equal(see({stock_one_quantity:null})[0],'unknown');assert.equal(see({monthly_average:null})[0],'unknown');
assert.equal(base.stock_one_quantity,5);
});
test('colunas preservam identidade e ordem e ignoram chaves desconhecidas',()=>{
const allowed=['general_priority','description','primary_sku','physical_quantity'];
assert.deepEqual(Array.from(view.visibleColumns(allowed,'physical_quantity,unknown')),['general_priority','description','physical_quantity']);
assert.deepEqual(Array.from(view.visibleColumns(allowed,null)),['general_priority','description','physical_quantity']);
});
test('quadro usa a mesma cor da análise, mesmo com peças à frente; bruto mantém a regra própria',()=>{
const b=vm.createContext({escapeHtml:String});for(const file of ['helice-table-view','production-board-ui'])vm.runInContext(readFileSync('public/js/'+file+'.js','utf8'),b);
const helice={kind:'helice',stage:4,sku:'HR A',number:'OPH-1',pieces:50,physical_quantity:'10',stock_one_quantity:5,monthly_average:5,ahead:900,stage_priority:9,stage_rank:3};
const see=(change,target=2)=>{const {tone,label}=b.boardUrgency({...helice,...change},target);return [tone,label];};
assert.deepEqual(see({stock_one_quantity:-18}),['danger','Faltam 18 pç']);
assert.deepEqual(see({}),['warn','1 mês em estoque']);assert.deepEqual(see({},1),['calm','1 mês em estoque']);
assert.deepEqual(see({stock_one_quantity:10}),['calm','2 meses em estoque']);
assert.equal(see({monthly_average:0})[0],'none');assert.equal(see({physical_quantity:null,stock_one_quantity:null})[0],'none');assert.equal(see({stage:9})[0],'done');
assert.match(b.boardCard(helice,2),/pb-warn[\s\S]*1 mês em estoque[\s\S]*900 pç à frente/);
const bruto={kind:'bruto',stage:1,stage_priority:1.5,missing:0};
assert.deepEqual(['alta','media','baixa'].map(level=>b.boardUrgency({...bruto,level},2).tone),['danger','warn','calm']);
assert.equal(b.boardUrgency({...bruto,stage_priority:null},2).tone,'none');
});
test('totais do topo: produção e entrada somam as colunas, espera à parte e ausente não vira zero',()=>{
const items=[{suggested_op:120,target_stock_quantity:88.5,incoming_quantity:30,expected_outgoing_quantity:'18.000',open_orders:[{status:'open',remaining_quantity:30},{status:'waiting',remaining_quantity:5}]},{suggested_op:0,target_stock_quantity:0,incoming_quantity:null,expected_outgoing_quantity:0},{incoming_quantity:12,expected_outgoing_quantity:null,open_orders:[{status:'open',remaining_quantity:12}]}];
assert.deepEqual({...view.totals(items)},{production:42,waiting:5,sold:18,withoutSold:1,entry:88.5,withoutEntry:1,suggested:120,withoutSuggested:1,toOpen:1});
assert.deepEqual({...view.totals([{}])},{production:0,waiting:0,sold:null,withoutSold:1,entry:null,withoutEntry:1,suggested:null,withoutSuggested:1,toOpen:0});
});
test('Colocar OP em lote: bruto livre soma as hélices e a sugestão vai até onde o bruto alcança, por prioridade',()=>{
const c=vm.createContext({});vm.runInContext(readFileSync('public/js/helice-batch-ui.js','utf8'),c);
const raw=(id,available,per_piece=1)=>({id,available,per_piece});
const items=[{id:'A',suggested_op:60,raws:[raw('X',100)]},{id:'B',suggested_op:60,raws:[raw('X',100)]},{id:'C',suggested_op:30,raws:[raw('Y',25,2)]},{id:'D',suggested_op:10,issue:'sem bruto',raws:[]},{id:'E',suggested_op:0,raws:[raw('X',100)]},{id:'F',suggested_op:20,raws:[raw('Z',-3)]},{id:'G',suggested_op:5,raws:[raw('X',100)]}];
const plain=map=>JSON.parse(JSON.stringify([...map]));
assert.deepEqual(plain(c.heliceBatchFill(items)),[['A',60],['B',40],['C',12]]);
assert.deepEqual(plain(c.heliceBatchBalance(items,new Map([['A',60],['B',60],['C',NaN]]))),[['X',-20],['Y',25],['Z',-3]]);
});
