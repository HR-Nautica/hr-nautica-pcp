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
test('Ordens de Produção: uma linha por OP; lotes só quando a OP foi dividida e aberta',()=>{
const c=vm.createContext({HeliceTableView:view,escapeHtml:String,brutoLevels:{alta:['Alta','pb-danger']}});vm.runInContext(readFileSync('public/js/helice-orders-ui.js','utf8'),c);
const routing=['Usinagem','Tratamento','Polimento'].map(name=>({name}));
const lot=(id,status,remaining,stage,extra={})=>({id,number:id,sku:'HR A',description:'Hélice A',status,quantity:100,remaining_quantity:remaining,completed_stage_count:stage,current_stage:routing[stage]??null,routing,created_at:'2026-12-22T12:00:00Z',...extra});
const [simple]=c.groupHeliceOrders([lot('OPH-1','open',100,1)]);
const row=c.opRowMarkup(simple,{expanded:false});
assert.match(row,/100 pç/);assert.match(row,/Tratamento<small>Etapa 2 de 3/);assert.match(row,/data-op-view="OPH-1"/);assert.doesNotMatch(row,/lotes|OP de|po-detail/);
const [split]=c.groupHeliceOrders([lot('OPH-2','open',60,1),lot('OPH-2.1','waiting',30,0,{parent_id:'OPH-2'}),lot('OPH-2.2','completed',0,3,{parent_id:'OPH-2',finished_quantity:8})]);
assert.equal(c.opRowPieces(split),90);
const closed=c.opRowMarkup(split,{expanded:false}),open=c.opRowMarkup(split,{expanded:true});
assert.match(closed,/90 pç<\/strong><small>OP de 100/);assert.match(closed,/e mais 1 etapa/);assert.match(closed,/3 lotes/);assert.doesNotMatch(closed,/data-op-view/);
assert.equal(open.match(/data-op-view/g).length,3);assert.match(open,/Em espera: <strong>30/);assert.match(open,/Concluídas: <strong>8/);
assert.match(c.opRowMarkup(simple,{expanded:false,rank:{priority:2,level:'alta'}}),/op-rank"><strong>2<\/strong><small>Alta/);assert.match(c.opRowMarkup(simple,{expanded:false,rank:null}),/op-rank">—/);
});
test('OP urgente: menos de 1 mês em estoque e nenhuma peça em produção, inclusive em espera',()=>{
const urgent=(stock,average,open_orders=[])=>view.needsUrgentOrder({stock_one_quantity:stock,monthly_average:average,open_orders});
assert.equal(urgent(9,10),true);assert.equal(urgent(0,10),true);assert.equal(urgent(-1,0),true);assert.equal(urgent(-1,null),true);
assert.equal(urgent(10,10),false);assert.equal(urgent(0,0),false);assert.equal(urgent(0,null),false);assert.equal(urgent(null,10),false);
assert.equal(urgent(0,10,[{status:'open'}]),false);assert.equal(urgent(0,10,[{status:'waiting'}]),false);assert.equal(view.needsUrgentOrder({stock_one_quantity:0,monthly_average:1}),true);
});
test('localização é a etapa mais adiantada, com as peças de cada etapa',()=>{
const routing=['Usinagem','Pintura','Gravação'].map(name=>({name})),lot=(completed_stage_count,remaining_quantity,status='open')=>({completed_stage_count,remaining_quantity,status,routing});
assert.deepEqual({...view.location({open_orders:[lot(0,40,'waiting'),lot(1,80),lot(0,10)]})},{name:'Pintura',step:1,others:1,pieces:130,detail:'Pintura: 80 pç · Usinagem: 50 pç (40 em espera)'});
assert.equal(view.location({}).name,null);assert.equal(view.location({open_orders:[{status:'open',remaining_quantity:5}]}).name,'Sem roteiro');
});
test('Colocar OP mostra todas as urgentes da análise, primeiro, inclusive as que não podem abrir OP',()=>{
const c=vm.createContext({HeliceTableView:view});vm.runInContext(readFileSync('public/js/helice-batch-ui.js','utf8'),c);
const item=(id,stock_one_quantity,suggested_op,extra={})=>({id,stock_one_quantity,monthly_average:10,suggested_op,open_orders:[],raws:[{id:'X',available:50,per_piece:1}],...extra});
const items=[item('comOP',1,10,{open_orders:[{status:'open'}]}),item('U1',5,30),item('semBruto',2,30,{issue:'Nenhum bruto'}),item('doisMeses',20,10),item('U2',-3,null,{monthly_average:null}),item('coberta',90,0),item('outroBloqueio',15,20,{issue:'Inativo'})];
const ids=list=>JSON.parse(JSON.stringify(list.map(entry=>entry.id))),groups=c.heliceBatchGroups(items);
assert.deepEqual(ids(groups.lines),['U1','U2','comOP','doisMeses']);assert.deepEqual(ids(groups.blocked),['semBruto','outroBloqueio']);assert.deepEqual(ids(groups.others),['coberta']);
const shown=[...groups.lines,...groups.blocked];assert.ok(items.filter(view.needsUrgentOrder).every(entry=>shown.includes(entry)));
assert.deepEqual(JSON.parse(JSON.stringify([...c.heliceBatchFill(groups.lines)])),[['U1',30],['comOP',10],['doisMeses',10]]);
});

test('lote em espera mostra há quantos dias está parado e, em falta sem nada andando, avisa no lugar da OP urgente',()=>{
const now=new Date('2026-12-28T01:00:00Z'); // ainda dia 27 em São Paulo
assert.deepEqual(['2026-12-27T12:00:00Z','2026-12-27T01:00:00Z','2026-12-17T12:00:00Z',null].map(since=>view.stalled(since,now)),['parado desde hoje','parado há 1 dia','parado há 10 dias','']);
const lot=(status,created_at='2026-12-17T12:00:00Z')=>({status,created_at}),notice=(stock_one_quantity,...open_orders)=>view.stalledShortage({stock_one_quantity,monthly_average:10,open_orders},now);
assert.equal(notice(-5,lot('waiting'),lot('waiting','2026-12-20T12:00:00Z')),'Lote parado há 10 dias');
assert.deepEqual([notice(-5,lot('waiting'),lot('open')),notice(50,lot('waiting')),notice(-5)],['','','']);
});
test('previsão soma as peças sem bucha e detalha por OP',()=>{
const c=vm.createContext({});vm.runInContext(readFileSync('public/js/production-board-ui.js','utf8'),c);
const summary=c.forecastSummary([{id:'1',number:'OPH-1'},{id:'2',number:'OPH-2'}],{1:{status:'dated',date:'2027-01-10',pieces:50,bucha_missing:20},2:{status:'dated',date:'2027-01-08',pieces:30}});
assert.deepEqual([summary.date,summary.missing,summary.detail],['2027-01-08',20,'08/01: 30 pç (OPH-2) · 10/01: 50 pç (OPH-1, falta bucha: 20 pç)']);
});
test('Colocar OP lista as hélices sem média de venda',()=>{
const c=vm.createContext({HeliceTableView:view});vm.runInContext(readFileSync('public/js/helice-batch-ui.js','utf8'),c);
const item=(id,monthly_average,suggested_op)=>({id,monthly_average,suggested_op,stock_one_quantity:50,open_orders:[],raws:[]});
assert.deepEqual(Array.from(c.heliceBatchGroups([item('A',10,0),item('B',null,100),item('C',null,null),item('D',0,0)]).unmeasured,entry=>entry.id),['B','C']);
});

test('registro estornado sai das somas da OP e o lote que ele separou some da lista',()=>{
const c=vm.createContext({HeliceTableView:view,escapeHtml:String});vm.runInContext(readFileSync('public/js/helice-orders-ui.js','utf8'),c);
const lot=(id,extra)=>({id,number:id,status:'open',quantity:100,remaining_quantity:100,routing:[],...extra});
const [group]=c.groupHeliceOrders([lot('OP-1',{events:[{action:'report',scrap:9,extra:3,reverted_at:'2026-12-27T12:00:00Z'},{action:'revert'},{action:'report',scrap:2}]}),lot('OP-1.1',{parent_id:'OP-1',status:'cancelled',reverted:true})]);
assert.deepEqual([group.lots.length,group.totals.scrap,group.totals.extra,group.totals.open],[1,2,0,100]);
});
