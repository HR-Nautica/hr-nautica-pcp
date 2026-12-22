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
