"use strict";
const $=id=>document.getElementById(id);const request=async(url,options={})=>{const response=await fetch(url,{...options,headers:{"Content-Type":"application/json",...(options.headers||{})}});const data=await response.json().catch(()=>({}));if(!response.ok){const error=new Error(data.error||"Operação não concluída.");error.status=response.status;error.code=data.code;throw error;}return data;};
const pageInfo={"purchase-orders":["Ordens de Compra","Compras de brutos de fornecedor (NR): pedido, exportação e recebimento no estoque."],"board-helices":["Quadro de prioridades","Lotes de hélices e brutos por etapa, na ordem de prioridade de cada etapa."],"orders-helices":["Ordens de Produção · Hélices","Ordens registradas pela Análise de Hélices."],"orders-brutos":["Ordens de Produção · Brutos","OPs de coquilha: fundição e polimento. As aprovadas no polimento entram no estoque do bruto."],"orders-buchas":["Buchas",""],"orders-componentes":["Componentes",""],"analysis-helice":["Análise de Hélices","Cobertura, necessidade e acompanhamento de hélices usinadas."],"analysis-brutos":["Análise de Brutos","Estoque, produção, média e cobertura dos brutos; quanto gerar de OP para a cobertura desejada."],"analysis-buchas":["Buchas",""],"analysis-componentes":["Componentes",""],sync:["Sincronização de estoque","Importe a posição física da planilha Tiny."],products:["Produtos","Cadastro mestre, características básicas e BOM."],stock:["Estoque Geral","Saldo diretamente vinculado ao cadastro de produtos."],steps:["Etapas de Produção","Crie e exclua as etapas utilizadas nos roteiros."],suppliers:["Fornecedores","Crie e exclua fornecedores vinculáveis aos produtos."]};
const escapeHtml=value=>{const node=document.createElement("span");node.textContent=value??"";return node.innerHTML;};
function notify(message,error=false){$("notice").textContent=message;$("notice").className=`notice${error?" error":""}`;setTimeout(()=>$("notice").classList.add("hidden"),5000);}
function setPageBusy(){const content=$("content");content.setAttribute("aria-busy","true");content.innerHTML='<div class="page-state" role="status"><span class="page-state__spinner" aria-hidden="true"></span><strong>Carregando informações</strong><small>Aguarde um instante.</small></div>';}
function setPageError(error){const content=$("content");content.setAttribute("aria-busy","false");content.innerHTML=`<div class="page-state page-state--error" role="alert"><strong>Não foi possível carregar esta tela</strong><small>${escapeHtml(error.message||"Tente novamente.")}</small><button class="secondary" id="retry-page">Tentar novamente</button></div>`;$("retry-page").onclick=()=>render();}
function openModal(title,kicker,body,onSave){$("modal-title").textContent=title;$("modal-kicker").textContent=kicker;$("modal-body").innerHTML=body;$("modal-save").onclick=async event=>{event.preventDefault();try{await onSave(new FormData($("modal-form")));$("modal").close();await render();notify("Alteração salva.");}catch(error){notify(error.message,true);}};$("modal").showModal();}


const queryViews={};
const catalogLoader=CatalogQuery.createLoader(page=>request('/api/catalog/products?page='+page));
const queryNativeFetch=window.fetch.bind(window);
window.fetch=async(...args)=>{const response=await queryNativeFetch(...args);const path=String(args[0]),method=String(args[1]?.method||'GET').toUpperCase();if(response.ok&&!['GET','HEAD','OPTIONS'].includes(method)&&(path.startsWith('/api/catalog/')||path.startsWith('/api/product-foundation/')))catalogLoader.invalidate();return response;};
async function queryCatalog(page){
  const items=await catalogLoader.load();
  if((document.querySelector('nav button.active')?.dataset.page||'products')!==page){const error=new Error('Consulta substituída pela navegação.');error.name='ObsoleteQuery';throw error;}
  const all=page==="stock"?items.filter(item=>item.status==="active"):items;
  const state=CatalogQuery.read(page),keys=page==="stock"?["item_type","family","status","stock_authority","balance"]:["item_type","family","status","stock_authority","has_bom","has_routing"];
  for(const key of keys){const values=all.map(item=>String(key==="balance"?CatalogQuery.balance(item.physical_quantity):item[key]));if(state[key]&&!values.includes(state[key]))delete state[key];}
  if(state.sort&&(!(page==="stock"?CatalogQuery.stockSorts:CatalogQuery.sorts)[state.sort]||(page==="stock"&&!["sku","sku_desc","description","description_desc","physical_quantity","physical_quantity_desc","stock_authority","stock_authority_desc"].includes(state.sort))))delete state.sort;
  CatalogQuery.write(page,state);
  const view={items:CatalogQuery.select(all,state),total:all.length,all,state,keys};queryViews[page]=view;return view;
}
function installQueryControls(page,data){
  const state=data.state,change=async()=>{const active=document.activeElement,focusId=active?.id,filter=active?.dataset.filter,position=active?.selectionStart,expanded=toolbar.querySelector('details').open;CatalogQuery.write(page,state);await render();const current=$("content").querySelector('.query-toolbar');if(!current)return;current.querySelector('details').open=expanded;const target=filter?current.querySelector(`[data-filter="${filter}"]`):focusId?$(focusId):null;if(target){target.focus();if(typeof position==='number'&&target.setSelectionRange)target.setSelectionRange(position,position);}};
  const existing=$("search");if(existing)existing.closest(".catalog-toolbar").remove();
  const toolbar=document.createElement("section");toolbar.className="query-toolbar";
  toolbar.innerHTML=`<div class="query-top"><label>Buscar por SKU ou descrição<input id="query-search" value="${escapeHtml(state.q||"")}" autocomplete="off"></label><label>Ordenar<select id="query-sort">${Object.entries(page==="stock"?CatalogQuery.stockSorts:CatalogQuery.sorts).filter(([key])=>page==="stock"?["sku","sku_desc","description","description_desc","physical_quantity","physical_quantity_desc","stock_authority","stock_authority_desc"].includes(key):!key.startsWith("balance")).map(([key,label])=>`<option value="${key}" ${(state.sort||"sku")===key?"selected":""}>${label}</option>`).join("")}</select></label><span aria-live="polite">${data.items.length} de ${data.total} produtos</span>${page==="products"?'<button class="secondary" id="query-import">Importar planilha</button>':""}</div><details><summary>Filtros</summary><div class="query-fields">${data.keys.map(key=>`<label>${CatalogQuery.dimensions[key]}<select data-filter="${key}"><option value="">Todos</option>${[...new Set(data.all.map(item=>String(key==="balance"?CatalogQuery.balance(item.physical_quantity):item[key]??"")))].filter(Boolean).sort().map(value=>`<option value="${escapeHtml(value)}" ${state[key]===value?"selected":""}>${escapeHtml(CatalogQuery.labels[value]||value)}</option>`).join("")}</select></label>`).join("")}</div></details><div class="query-active">${Object.entries(state).filter(([key])=>key!=="sort"&&state[key]).map(([key,value])=>`<button class="secondary" data-remove="${key}" aria-label="Remover filtro ${escapeHtml(CatalogQuery.dimensions[key]||"Busca")}">${escapeHtml(CatalogQuery.labels[value]||value)} ×</button>`).join("")}${Object.keys(state).length?'<button class="secondary" id="query-clear">Limpar filtros</button>':""}</div>`;
  $("content").prepend(toolbar);
  if(page==="stock")document.querySelectorAll('[data-stock-sort]').forEach(button=>button.onclick=()=>{const field=button.dataset.stockSort;state.sort=state.sort===field?field+'_desc':field;change();});
  let timer;$("query-search").oninput=event=>{const value=event.target.value;clearTimeout(timer);timer=setTimeout(()=>{state.q=value;change();},350);};
  $("query-sort").onchange=event=>{state.sort=event.target.value;change();};
  toolbar.querySelectorAll("[data-filter]").forEach(control=>control.onchange=()=>{state[control.dataset.filter]=control.value;change();});
  toolbar.querySelectorAll("[data-remove]").forEach(button=>button.onclick=()=>{delete state[button.dataset.remove];change();});
  if($("query-clear"))$("query-clear").onclick=()=>{for(const key of Object.keys(state))delete state[key];change();};
  if($("query-import"))$("query-import").onclick=()=>{const input=document.createElement("input");input.type="file";input.accept=".xlsx";input.onchange=()=>importWorkbook(input.files[0]).catch(error=>notify(error.message,true));input.click();};
  if(!data.items.length){const body=$("content").querySelector("tbody");if(body)body.innerHTML=`<tr><td colspan="${page==="stock"?4:6}"><div class="compact-empty"><strong>${data.total?"Nenhum produto corresponde aos filtros selecionados.":"Nenhum produto cadastrado."}</strong><p>${data.total?"Use Limpar filtros para ampliar a consulta.":"Cadastre um produto para começar."}</p></div></td></tr>`;}
}

const types=["Produto acabado / componente","Componente","Hélice usinada","Hélice bruta","Bucha","Caixa"];
const tinyFieldOptions=[["expected_outgoing_quantity","Saídas previstas (vendido)"],["physical_quantity","Estoque físico"],["period_outgoing_quantity","Saídas do período (máximo histórico)"],["monthly_average","Média mensal"]];
const productTinyFields=item=>Array.isArray(item?.source_metadata?.tinyImportFields)?item.source_metadata.tinyImportFields:(item?.tiny_import_enabled?tinyFieldOptions.map(([key])=>key):[]);
function productForm(item){return `<div class="grid"><label>SKU<input name="sku" value="${escapeHtml(item?.primary_sku||"")}" required></label><label>Unidade<input name="unit" value="${escapeHtml(item?.unit||"UN")}" required></label><label>Status<select name="status"><option value="active" ${item?.status!=="inactive"?"selected":""}>Ativo</option><option value="inactive" ${item?.status==="inactive"?"selected":""}>Inativo</option></select></label><label class="wide">Descrição<input name="description" value="${escapeHtml(item?.description||"")}" required></label><label>Tipo<select name="itemType">${types.map(type=>`<option ${item?.item_type===type?"selected":""}>${type}</option>`).join("")}</select></label><label>Família<select name="family">${["componentes","helices","brutos","buchas"].map(value=>`<option ${item?.family===value?"selected":""}>${value}</option>`).join("")}</select></label><label class="wide">Características básicas <small>(uma por linha: nome: valor)</small><textarea name="characteristics">${escapeHtml(Object.entries(item?.basic_characteristics||{}).map(([key,value])=>`${key}: ${value}`).join("\n"))}</textarea></label><fieldset class="tiny-fieldset wide"><legend>Tiny</legend><p>Selecione as informações que podem ser atualizadas pela planilha neste produto.</p><div class="tiny-field-options">${tinyFieldOptions.map(([key,label])=>`<label class="check"><input type="checkbox" name="tinyFields" value="${key}" ${productTinyFields(item).includes(key)?"checked":""}> ${label}</label>`).join("")}</div><small>Entradas previstas vêm das OPs. Estoque 1 e Estoque virtual são calculados pelo ERP.</small></fieldset></div>`;}
function productData(form,item){const basicCharacteristics={};String(form.get("characteristics")||"").split("\n").forEach(line=>{const [name,...value]=line.split(":");if(name?.trim()&&value.length)basicCharacteristics[name.trim()]=value.join(":").trim();});return{sku:form.get("sku"),unit:form.get("unit"),description:form.get("description"),itemType:form.get("itemType"),family:form.get("family"),basicCharacteristics,tinyImportFields:form.getAll("tinyFields"),tinyImportEnabled:form.getAll("tinyFields").length>0,status:form.get("status"),version:item?.version};}
function editProduct(item){openModal(item?"Editar produto":"Novo produto","CADASTRO",productForm(item),form=>request(item?`/api/catalog/products/${item.id}`:"/api/catalog/products",{method:item?"PUT":"POST",body:JSON.stringify(productData(form,item))}));}
async function importWorkbook(file){if(!file)return;const bytes=new Uint8Array(await file.arrayBuffer());let binary="";for(let i=0;i<bytes.length;i+=32768)binary+=String.fromCharCode(...bytes.subarray(i,i+32768));const payload={fileName:file.name,fileBase64:btoa(binary),productsOnly:true,defaultUnit:"UN"};const check=await request("/api/product-foundation/validate",{method:"POST",body:JSON.stringify(payload)});if(!check.canImport)throw new Error("Importação bloqueada: "+check.issues.length+" conflitos exigem revisão.");const alreadyPresent=check.summary.existingItems+check.summary.aliasItems;if(!confirm(`Pré-validação da planilha:\n${alreadyPresent} itens já existem e serão preservados.\n${check.summary.newItems} novos itens serão incluídos.\n\nA unidade UN será usada quando estiver ausente. Cadastros existentes, BOMs e roteiros serão preservados. Continuar?`))return;const result=await request("/api/product-foundation/import",{method:"POST",body:JSON.stringify({...payload,expectedChecksum:check.checksum})});const included=result.summary.createdItems??0,existing=result.summary.reusedItems??result.summary.existingItems??0;const message=result.idempotent?`Planilha já importada anteriormente: ${alreadyPresent} itens já existem; nenhum novo incluído nesta operação.`:`Importação concluída: ${included} novos itens incluídos; ${existing} já existiam e foram preservados.`;notify(message);await render();}
async function renderProducts(query=""){
  const data=await queryCatalog("products");
  $("page-actions").innerHTML='<button id="new-product">Novo produto</button>';
  $("content").innerHTML=`<section class="catalog-toolbar" aria-label="Controles da listagem"><label class="catalog-search"><span class="sr-only">Buscar produtos</span><input id="search" value="${escapeHtml(CatalogQuery.read("products").q||"")}" placeholder="Buscar por SKU ou descrição" autocomplete="off"></label><span class="catalog-count" aria-live="polite">${data.total} produto${data.total===1?"":"s"}</span><button class="secondary" id="import-button">Importar planilha</button><input id="workbook" type="file" accept=".xlsx" hidden></section><div class="card table-wrap product-table-wrap"><table class="product-table"><thead><tr><th>SKU</th><th>Produto</th><th>Tipo</th><th>Origem do saldo</th><th>Status</th><th><span class="sr-only">Ações</span></th></tr></thead><tbody>${data.items.map(item=>`<tr class="product-row" tabindex="0" data-id="${item.id}" aria-label="Abrir produto ${escapeHtml(item.primary_sku)}"><td class="product-sku"><strong>${escapeHtml(item.primary_sku)}</strong></td><td class="product-name"><strong>${escapeHtml(item.description)}</strong><small>${escapeHtml(item.family||"")}</small></td><td>${escapeHtml(item.item_type||item.family)}</td><td><span class="badge ${item.stock_authority==="tiny_import"?"warn":"ok"}">${item.stock_authority==="tiny_import"?"Planilha Tiny":"ERP"}</span></td><td><span class="status-text ${item.status=== "active"?"is-active":""}">${item.status==="active"?"Ativo":"Inativo"}</span></td><td class="row-actions"><button class="icon-action open-product" data-id="${item.id}" aria-label="Editar ${escapeHtml(item.primary_sku)}" title="Editar produto">Editar</button><details class="action-menu"><summary aria-label="Mais ações para ${escapeHtml(item.primary_sku)}" title="Mais ações">•••</summary><div><button class="open-bom" data-id="${item.id}">Abrir BOM</button><button class="remove-product danger-text" data-id="${item.id}">Desativar</button></div></details></td></tr>`).join("")||'<tr><td colspan="6"><div class="compact-empty"><strong>Nenhum produto encontrado</strong><p>Ajuste a busca ou cadastre um novo produto.</p></div></td></tr>'}</tbody></table></div>`;
  $("new-product").onclick=()=>editProduct();
  queueMicrotask(()=>installQueryControls("products",data));
  $("import-button").onclick=()=>$("workbook").click();$("workbook").onchange=event=>importWorkbook(event.target.files[0]);
  document.querySelectorAll(".open-product").forEach(button=>button.onclick=async event=>{event.stopPropagation();editProduct((await request(`/api/catalog/products/${button.dataset.id}`)).product);});
  document.querySelectorAll(".open-bom").forEach(button=>button.onclick=event=>{event.stopPropagation();openBom(button.dataset.id);});
  document.querySelectorAll(".remove-product").forEach(button=>button.onclick=async event=>{event.stopPropagation();if(!confirm("Desativar este produto? Ele permanecerá no histórico e sairá do estoque ativo."))return;try{const detail=await request(`/api/catalog/products/${button.dataset.id}`);await request(`/api/catalog/products/${button.dataset.id}`,{method:"DELETE",body:JSON.stringify({version:detail.product.version})});await renderProducts(query);notify("Produto desativado.");}catch(error){notify(error.message,true);}});
  document.querySelectorAll(".product-row").forEach(row=>{const open=()=>showProductDetail(row.dataset.id).catch(error=>notify(error.message,true));row.onclick=event=>{if(event.target.closest("button, details"))return;open();};row.onkeydown=event=>{if((event.key==="Enter"||event.key===" ")&&!event.target.closest("button, details")){event.preventDefault();open();}};});
}

async function openBom(productId){const [detail,catalog]=await Promise.all([request(`/api/catalog/products/${productId}`),request("/api/catalog/products?limit=100")]);const product=detail.product;const content=`<p><strong>${escapeHtml(product.primary_sku)}</strong> — ${escapeHtml(product.description)}</p><div class="grid"><label class="wide">Componente<select id="bom-child">${catalog.items.filter(item=>item.id!==productId).map(item=>`<option value="${item.id}">${escapeHtml(item.primary_sku)} — ${escapeHtml(item.description)}</option>`).join("")}</select></label><label>Quantidade<input id="bom-quantity" type="number" min="0.00000001" step="any" value="1"></label><label>Unidade<input id="bom-unit" value="UN"></label><button type="button" id="bom-add">Adicionar componente</button></div><div class="card table-wrap" style="margin-top:18px"><table><thead><tr><th>Componente</th><th>Quantidade</th><th>Status</th><th></th></tr></thead><tbody id="bom-list">${detail.bom.map(line=>`<tr><td><strong>${escapeHtml(line.child_sku)}</strong><small>${escapeHtml(line.child_description)}</small></td><td>${line.quantity} ${escapeHtml(line.unit)}</td><td>${escapeHtml(line.link_status)}</td><td><button type="button" class="danger bom-delete" data-id="${line.id}">Excluir</button></td></tr>`).join("")||'<tr><td colspan="4" class="empty">BOM vazia.</td></tr>'}</tbody></table></div>`;$("modal-title").textContent="BOM do produto";$("modal-kicker").textContent="ESTRUTURA";$("modal-body").innerHTML=content;$("modal-save").classList.add("hidden");$("modal").showModal();$("modal").addEventListener("close",()=>$("modal-save").classList.remove("hidden"),{once:true});$("bom-add").onclick=async()=>{try{await request(`/api/catalog/products/${productId}/bom`,{method:"POST",body:JSON.stringify({childProductId:$("bom-child").value,quantity:$("bom-quantity").value,unit:$("bom-unit").value})});$("modal").close();openBom(productId);}catch(error){notify(error.message,true);}};document.querySelectorAll(".bom-delete").forEach(button=>button.onclick=async()=>{if(!confirm("Excluir este componente da BOM?"))return;try{await request(`/api/catalog/products/${productId}/bom/${button.dataset.id}`,{method:"DELETE"});$("modal").close();openBom(productId);}catch(error){notify(error.message,true);}});}
function renderBomNode(line){const children=line.children||[];const expandable=children.length>0;const statusLabels={active:"Ativo",pending:"Pendente",review:"Revisar",inactive:"Inativo"};const quantity=line.quantity===null?"Quantidade não definida":`${line.quantity} ${escapeHtml(line.unit||"")}`;return `<li class="bom-tree-node"><div class="bom-tree-row">${expandable?`<button type="button" class="bom-tree-toggle" aria-expanded="false" aria-controls="bom-children-${line.id}" aria-label="Expandir ${escapeHtml(line.child_sku)}"><span aria-hidden="true">›</span></button>`:'<span class="bom-tree-spacer" aria-hidden="true"></span>'}<div class="bom-tree-item"><button type="button" class="bom-product-link" data-product-id="${escapeHtml(line.child_product_id)}" aria-label="Abrir ficha de ${escapeHtml(line.child_sku)}"><strong>${escapeHtml(line.child_sku)} — ${escapeHtml(line.child_description)}</strong></button><small>Posição ${line.depth} · ${statusLabels[line.link_status]||escapeHtml(line.link_status)}</small></div><span class="bom-tree-quantity">${quantity}</span><button type="button" class="danger detail-delete-bom" data-id="${line.id}" data-parent-id="${line.parent_product_id}" aria-label="Remover ${escapeHtml(line.child_sku)} da BOM">Remover</button></div>${expandable?`<ul class="bom-tree-children" id="bom-children-${line.id}" hidden>${children.map(renderBomNode).join("")}</ul>`:""}</li>`;}
async function renderStock(){
 const data=await queryCatalog("stock");const known=data.items.filter(item=>item.physical_quantity!==null).length;
 const columns=[["Estoque físico","physical_quantity"]];
 const header=(label,key,numeric=false)=>{const sort=data.state.sort||'sku',active=sort===key||sort===key+'_desc',desc=sort.endsWith('_desc');return '<th class="'+(numeric?'stock-number':'')+'" aria-sort="'+(active?(desc?'descending':'ascending'):'none')+'"><button class="stock-sort" data-stock-sort="'+key+'" aria-label="Ordenar por '+label+': '+(active&&!desc?'decrescente':'crescente')+'"><span>'+label+'</span><span class="stock-sort-arrow" aria-hidden="true">'+(active?(desc?'↓':'↑'):'↕')+'</span></button></th>';};
 const value=quantity=>quantity===null||quantity===undefined?'Não informado':Number(quantity).toLocaleString("pt-BR",{minimumFractionDigits:2,maximumFractionDigits:2});
 $("page-actions").innerHTML="";
 $("content").innerHTML=`<section class="stock-summary" aria-label="Resumo do estoque"><div class="stock-stat"><small>Produtos ativos</small><strong>${data.items.length}</strong></div><div class="stock-stat"><small>Saldo conhecido</small><strong>${known}</strong></div><div class="stock-stat"><small>Aguardando saldo</small><strong>${data.items.length-known}</strong></div></section><div class="card table-wrap stock-table-wrap" tabindex="0" role="region" aria-label="Estoque dos produtos; role horizontalmente para ver todas as colunas"><table class="stock-table stock-physical-table"><thead><tr>${header("SKU","sku")}${header("Produto","description")}${columns.map(([label,key])=>header(label,key,true)).join("")}${header("Fonte","stock_authority")}</tr></thead><tbody>${data.items.map(item=>`<tr><td class="product-sku"><strong>${escapeHtml(item.primary_sku)}</strong></td><td class="product-name"><strong>${escapeHtml(item.description)}</strong></td>${columns.map(([,key])=>`<td class="stock-number ${key?'stock-value '+(item[key]===null?'is-unknown':''):'is-unknown'}">${key==="incoming_quantity"&&item[key]==null?"":value(item[key])}</td>`).join("")}<td><span class="badge">${item.stock_authority==="tiny_import"?"Tiny":"ERP"}</span></td></tr>`).join("")||'<tr><td colspan="4"><div class="compact-empty"><strong>Nenhum produto no estoque</strong><p>Os itens cadastrados aparecerão aqui.</p></div></td></tr>'}</tbody></table></div>`;
}
const baseRenderStock=renderStock;renderStock=async()=>{
  await baseRenderStock();
  installQueryControls("stock",queryViews.stock);
  installStockInventoryActions();
};

function installStockInventoryActions() {
  $("page-actions").innerHTML = `<details class="action-menu stock-inventory-menu">
    <summary aria-label="Mais ações de estoque" title="Mais ações de estoque">•••</summary>
    <div><button type="button" id="inventory-export">Exportar planilha de estoque</button>
    <button type="button" id="inventory-import">Importar contagem de estoque</button></div>
  </details>`;
  const menu = $("page-actions").querySelector("details");
  $("inventory-export").onclick = async () => {
    menu.open = false;
    try {
      const response = await fetch("/api/catalog/stock/inventory/export");
      if (!response.ok) throw new Error("Não foi possível exportar o estoque.");
      const url = URL.createObjectURL(await response.blob());
      const link = document.createElement("a");
      link.href = url;
      link.download = "inventario-estoque.xlsx";
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (error) { notify(error.message, true); }
  };
  $("inventory-import").onclick = () => {
    menu.open = false;
    openStockInventory();
  };
  menu.addEventListener("focusout", event => {
    if (!menu.contains(event.relatedTarget)) menu.open = false;
  });
  menu.addEventListener("keydown", event => {
    if (event.key === "Escape" && menu.open) {
      menu.open = false;
      menu.querySelector("summary").focus();
    }
  });
}

function openStockInventory() {
  openModal("Importar contagem de estoque", "INVENTÁRIO", `
    <p>Use a planilha exportada pelo Estoque Geral. Preencha a coluna <strong>Contagem</strong> para os produtos que deseja ajustar. Deixe em branco para manter o saldo, ou informe 0 para zerar.</p>
    <label>Planilha de inventário<input id="inventory-file" type="file" accept=".xlsx"></label>
    <p id="inventory-status" role="status" aria-live="polite"></p>
    <div id="inventory-review"></div>`, () => {});
  const modal = $("modal"), save = $("modal-save"), input = $("inventory-file");
  const status = $("inventory-status"), review = $("inventory-review");
  const cancelButtons = [...modal.querySelectorAll('button[value="cancel"]')];
  const preventClose = event => event.preventDefault();
  const quantity = value => value == null ? "Não informado" :
    Number(value).toLocaleString("pt-BR", { maximumFractionDigits: 8 });
  let draft, plan;
  save.textContent = "Confirmar ajuste";
  save.disabled = true;
  modal.addEventListener("close", () => {
    save.textContent = "Salvar";
    save.disabled = false;
  }, { once: true });

  input.onchange = async () => {
    draft = plan = null;
    save.disabled = true;
    review.innerHTML = "";
    const file = input.files[0];
    if (!file) return;
    input.disabled = true;
    status.textContent = "Conferindo a planilha…";
    try {
      if (file.size > 15000000) throw new Error("O arquivo excede 15 MB.");
      const fileBase64 = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result).split(",")[1]);
        reader.onerror = () => reject(new Error("Não foi possível ler o arquivo."));
        reader.readAsDataURL(file);
      });
      draft = { fileBase64, fileName: file.name };
      plan = await request("/api/catalog/stock/inventory/preview", {
        method: "POST", body: JSON.stringify(draft)
      });
      if (!modal.open || !input.isConnected) return;
      status.textContent = `${plan.changes.length} ajustes, ${plan.unchanged} sem mudança e ${plan.issues.length} pendências.`;
      review.innerHTML = `
        ${plan.issues.length ? `<p>Resolva as pendências antes de confirmar. Para itens com saldo alterado, exporte uma planilha nova e confira a contagem.</p>
          <ul>${plan.issues.map(issue => `<li><strong>${escapeHtml(issue.sku)}</strong> · ${escapeHtml(issue.reason)}</li>`).join("")}</ul>` : ""}
        ${plan.changes.length ? `<div class="table-wrap inventory-preview" tabindex="0" role="region" aria-label="Prévia dos ajustes">
          <table><thead><tr><th>Produto</th><th>Saldo atual</th><th>Contagem</th></tr></thead><tbody>
          ${plan.changes.map(item => `<tr><td><strong>${escapeHtml(item.sku)}</strong><br>${escapeHtml(item.description)}</td>
            <td>${quantity(item.previous)}</td><td>${quantity(item.current)}</td></tr>`).join("")}</tbody></table></div>` : ""}`;
      save.disabled = !!plan.issues.length || !plan.changes.length;
    } catch (error) {
      status.textContent = error.message;
    } finally {
      input.disabled = false;
      input.value = "";
    }
  };

  save.onclick = async event => {
    event.preventDefault();
    if (!plan || save.disabled) return;
    save.disabled = input.disabled = true;
    cancelButtons.forEach(button => { button.disabled = true; });
    modal.addEventListener("cancel", preventClose);
    status.textContent = "Aplicando os ajustes…";
    try {
      const saved = await request("/api/catalog/stock/inventory/apply", {
        method: "POST", body: JSON.stringify({ ...draft, expectedPlan: plan.planChecksum })
      });
      modal.close();
      await render();
      notify(`${saved.changes.length} saldos atualizados pelo inventário.`);
    } catch (error) {
      status.textContent = error.message;
      save.disabled = error.status === 409;
    } finally {
      input.disabled = false;
      cancelButtons.forEach(button => { button.disabled = false; });
      modal.removeEventListener("cancel", preventClose);
    }
  };
}
function editResource(kind,item){const supplier=kind==="suppliers";const body=supplier?`<div class="grid"><label class="wide">Razão social<input name="legalName" value="${escapeHtml(item?.legal_name||"")}" required></label><label>Nome fantasia<input name="tradeName" value="${escapeHtml(item?.trade_name||"")}"></label><label>Documento<input name="taxId" value="${escapeHtml(item?.tax_id||"")}"></label><label>E-mail<input name="email" value="${escapeHtml(item?.email||"")}"></label><label>Telefone<input name="phone" value="${escapeHtml(item?.phone||"")}"></label><label class="wide">Observações<textarea name="notes">${escapeHtml(item?.notes||"")}</textarea></label></div>`:`<div class="grid"><label>Código<input name="code" value="${escapeHtml(item?.code||"")}" required></label><label>Nome<input name="name" value="${escapeHtml(item?.name||"")}" required></label><label class="wide">Descrição<textarea name="description">${escapeHtml(item?.description||"")}</textarea></label></div>`;openModal(item?"Editar cadastro":supplier?"Novo fornecedor":"Nova etapa",supplier?"FORNECEDOR":"PRODUÇÃO",body,form=>request(`/api/catalog/${kind}${item?`/${item.id}`:""}`,{method:item?"PUT":"POST",body:JSON.stringify(Object.fromEntries(form))}));}
async function renderResources(kind){const supplier=kind==="suppliers",data=await request(`/api/catalog/${kind}`);$("page-actions").innerHTML=`<button id="new-resource">${supplier?"Novo fornecedor":"Nova etapa"}</button>`;$("content").innerHTML=`<div class="card table-wrap"><table><thead><tr>${supplier?"<th>Razão social</th><th>Nome fantasia</th><th>Documento</th><th>Contato</th>":"<th>Código</th><th>Etapa</th><th>Descrição</th>"}<th></th></tr></thead><tbody>${data.items.map(item=>`<tr>${supplier?`<td><strong>${escapeHtml(item.legal_name)}</strong></td><td>${escapeHtml(item.trade_name)}</td><td>${escapeHtml(item.tax_id)}</td><td>${escapeHtml(item.email||item.phone)}</td>`:`<td><strong>${escapeHtml(item.code)}</strong></td><td>${escapeHtml(item.name)}</td><td>${escapeHtml(item.description)}</td>`}<td class="actions"><button class="secondary edit" data-id="${item.id}">Editar</button><button class="danger delete" data-id="${item.id}">Excluir</button></td></tr>`).join("")||'<tr><td colspan="5" class="empty">Nenhum cadastro.</td></tr>'}</tbody></table></div>`;$("new-resource").onclick=()=>editResource(kind);document.querySelectorAll(".edit").forEach(button=>button.onclick=()=>editResource(kind,data.items.find(item=>item.id===button.dataset.id)));document.querySelectorAll(".delete").forEach(button=>button.onclick=async()=>{if(!confirm("Excluir este cadastro?"))return;try{await request(`/api/catalog/${kind}/${button.dataset.id}`,{method:"DELETE"});await render();notify("Cadastro excluído.");}catch(error){notify(error.message,true);}});}
async function showProductDetail(productId,activeTab="general"){
  const [detail,steps,catalog]=await Promise.all([request(`/api/catalog/products/${productId}`),request("/api/catalog/steps"),request("/api/catalog/products?limit=1000")]);
  const product=detail.product,characteristics=Object.entries(product.basic_characteristics||{});
  $("page-title").textContent=product.description;$("page-subtitle").textContent=`SKU: ${product.primary_sku} · ${product.item_type||product.family} · ${product.status==="active"?"Ativo":"Inativo"}`;
  $("page-actions").innerHTML='<button class="secondary" id="back-products">Voltar</button><button id="detail-edit">Editar produto</button>';
  $("content").innerHTML=`<article class="product-detail"><nav class="product-tabs" role="tablist" aria-label="Seções do produto">${[["general","Dados gerais"],["bom","BOM"],["routing","Etapas de produção"]].map(([id,label])=>`<button class="product-tab ${activeTab===id?"active":""}" id="product-tab-${id}" role="tab" data-tab="${id}" aria-controls="product-tab-panel" aria-selected="${activeTab===id}" tabindex="${activeTab===id?"0":"-1"}">${label}${id==="bom"||id==="routing"?`<span>${id==="bom"?(detail.bomLineCount??detail.bom.length):detail.routing.length}</span>`:""}</button>`).join("")}</nav><section id="product-tab-panel" role="tabpanel" aria-labelledby="product-tab-${activeTab}" aria-live="polite"></section></article>`;
  const renderTab=tab=>{document.querySelectorAll(".product-tab").forEach(button=>button.classList.toggle("active",button.dataset.tab===tab));const panel=$("product-tab-panel");
    document.querySelectorAll(".product-tab").forEach(button=>{const selected=button.dataset.tab===tab;button.setAttribute("aria-selected",String(selected));button.tabIndex=selected?0:-1;});panel.setAttribute("aria-labelledby",`product-tab-${tab}`);
    if(tab==="general")panel.innerHTML=`<section class="detail-section"><h3>Características básicas</h3><div class="detail-grid"><div><small>Tipo do produto</small><strong>${escapeHtml(product.item_type||"—")}</strong></div><div><small>Família</small><strong>${escapeHtml(product.family||"—")}</strong></div><div><small>Unidade de medida</small><strong>${escapeHtml(product.unit||"—")}</strong></div><div><small>Origem do saldo</small><strong>${product.stock_authority==="tiny_import"?"Planilha Tiny":"ERP"}</strong></div><div><small>Colunas atualizadas pelo Tiny</small><strong>${tinyFieldOptions.filter(([key])=>productTinyFields(product).includes(key)).map(([,label])=>label).join(", ")||"Nenhuma"}</strong></div></div></section><section class="detail-section"><h3>Características complementares</h3>${characteristics.length?`<div class="detail-grid">${characteristics.map(([key,value])=>`<div><small>${escapeHtml(key)}</small><strong>${escapeHtml(value)}</strong></div>`).join("")}</div>`:'<div class="compact-empty align-left"><strong>Nenhuma característica cadastrada</strong><p>Use “Editar produto” para incluir informações complementares.</p></div>'}</section>`;
    if(tab==="bom")panel.innerHTML=detail.bomTree?.length?`<div class="detail-heading"><div><h3>Estrutura de materiais</h3><p>${detail.bomLineCount} ${detail.bomLineCount===1?"item":"itens"} na árvore. Abra os componentes que possuem subitens.</p></div><div class="bom-tree-actions"><button type="button" class="secondary" id="bom-expand-all">Expandir tudo</button><button type="button" class="secondary" id="bom-collapse-all">Recolher tudo</button><button type="button" id="detail-add-bom">Adicionar componente</button></div></div><div class="card bom-tree-card"><ul class="bom-tree" aria-label="Árvore da lista de materiais"><li class="bom-tree-node bom-tree-root"><div class="bom-tree-row"><button type="button" class="bom-tree-toggle" aria-expanded="true" aria-controls="bom-root-children" aria-label="Recolher ${escapeHtml(product.primary_sku)}"><span aria-hidden="true">›</span></button><div class="bom-tree-item"><strong>${escapeHtml(product.primary_sku)} — ${escapeHtml(product.description)}</strong><small>Posição 00 · Produto pai</small></div><span class="bom-tree-quantity">Produto final</span></div><ul class="bom-tree-children" id="bom-root-children">${detail.bomTree.map(renderBomNode).join("")}</ul></li></ul></div>`:`<div class="detail-heading"><div><h3>Estrutura de materiais</h3><p>Componentes necessários para fabricar este produto.</p></div></div><div class="compact-empty"><strong>Nenhum componente vinculado</strong><p>Adicione os materiais necessários para estruturar a BOM deste produto.</p><button id="empty-add-bom">Adicionar componente</button></div>`;
    if(tab==="routing"){const available=steps.items.filter(step=>step.status==="active");const nextSequence=Math.max(0,...detail.routing.map(line=>Number(line.sequence)))+1;panel.innerHTML=`<div class="detail-heading"><div><h3>Roteiro de produção</h3><p>Sequência operacional vinculada a este produto.</p></div>${available.length?`<details class="routing-add"><summary>Adicionar etapa</summary><div class="routing-form"><label>Etapa<select id="routing-step">${available.map(step=>`<option value="${step.id}">${escapeHtml(step.code)} — ${escapeHtml(step.name)}</option>`).join("")}</select></label><label>Sequência<input id="routing-sequence" type="number" min="1" value="${nextSequence}"></label><label>Preparação (min)<input id="routing-setup" type="number" min="0" step="any"></label><label>Execução (min)<input id="routing-run" type="number" min="0" step="any"></label><label class="wide">Instruções<textarea id="routing-instructions"></textarea></label><button id="routing-add">Incluir etapa</button></div></details>`:""}</div>${available.length?"":'<div class="compact-empty align-left"><strong>Nenhuma etapa disponível</strong><p>Cadastre uma etapa em Cadastros → Etapas de Produção antes de montar o roteiro.</p></div>'}${detail.routing.length?`<div class="card table-wrap"><table class="routing-table"><thead><tr><th>Seq.</th><th>Etapa</th><th>Preparação</th><th>Execução</th><th>Instruções</th><th><span class="sr-only">Ações</span></th></tr></thead><tbody>${detail.routing.map(line=>`<tr><td><strong>${line.sequence}</strong></td><td>${escapeHtml(line.code)} — ${escapeHtml(line.name)}</td><td>${line.setup_minutes??"—"} min</td><td>${line.run_minutes??"—"} min</td><td>${escapeHtml(line.instructions||"—")}</td><td><button class="danger routing-delete" data-id="${line.id}" data-version="${line.version}">Remover</button></td></tr>`).join("")}</tbody></table></div>`:available.length?'<div class="compact-empty"><strong>Nenhuma etapa vinculada</strong><p>Selecione uma etapa cadastrada para iniciar o roteiro deste produto.</p></div>':""}`;}
    if(tab==="bom"){
      if($("detail-add-bom"))$("detail-add-bom").onclick=()=>openBom(productId);
      if($("empty-add-bom"))$("empty-add-bom").onclick=()=>openBom(productId);
      document.querySelectorAll(".bom-tree-toggle").forEach(button=>button.onclick=()=>{const list=$(button.getAttribute("aria-controls"));list.hidden=!list.hidden;button.setAttribute("aria-expanded",String(!list.hidden));button.setAttribute("aria-label",`${list.hidden?"Expandir":"Recolher"} ${button.closest(".bom-tree-row").querySelector(".bom-tree-item strong").textContent.split(" — ")[0]}`);});
      if($("bom-expand-all"))$("bom-expand-all").onclick=()=>{document.querySelectorAll(".bom-tree-children").forEach(list=>list.hidden=false);document.querySelectorAll(".bom-tree-toggle").forEach(button=>button.setAttribute("aria-expanded","true"));};
      if($("bom-collapse-all"))$("bom-collapse-all").onclick=()=>{document.querySelectorAll(".bom-tree-children").forEach(list=>list.hidden=true);document.querySelectorAll(".bom-tree-toggle").forEach(button=>button.setAttribute("aria-expanded","false"));};
      document.querySelectorAll(".bom-product-link").forEach(button=>button.onclick=()=>showProductDetail(button.dataset.productId,"general").catch(error=>notify(error.message,true)));
      document.querySelectorAll(".detail-delete-bom").forEach(button=>button.onclick=async()=>{if(!confirm("Excluir este componente da BOM?"))return;try{await request(`/api/catalog/products/${button.dataset.parentId}/bom/${button.dataset.id}`,{method:"DELETE"});notify("Componente removido da BOM.");showProductDetail(productId,"bom");}catch(error){notify(error.message,true);}});
    }
    if(tab==="routing"&&$("routing-add"))$("routing-add").onclick=async()=>{try{await request(`/api/catalog/products/${productId}/routing`,{method:"POST",body:JSON.stringify({productionStepId:$("routing-step").value,sequence:$("routing-sequence").value,setupMinutes:$("routing-setup").value,runMinutes:$("routing-run").value,instructions:$("routing-instructions").value})});notify("Etapa incluída no produto.");showProductDetail(productId,"routing");}catch(error){notify(error.message,true);}};
    if(tab==="routing")document.querySelectorAll(".routing-delete").forEach(button=>button.onclick=async()=>{if(!confirm("Remover esta etapa do produto?"))return;try{await request(`/api/catalog/products/${productId}/routing/${button.dataset.id}`,{method:"DELETE",body:JSON.stringify({version:button.dataset.version})});notify("Etapa removida do produto.");showProductDetail(productId,"routing");}catch(error){notify(error.message,true);}});
  };
  $("back-products").onclick=()=>{document.querySelector('nav button[data-page="products"]').classList.add("active");render();};$("detail-edit").onclick=()=>editProduct(product);const tabs=[...document.querySelectorAll(".product-tab")];tabs.forEach((button,index)=>{button.onclick=()=>renderTab(button.dataset.tab);button.onkeydown=event=>{if(!["ArrowLeft","ArrowRight","Home","End"].includes(event.key))return;event.preventDefault();const target=event.key==="Home"?0:event.key==="End"?tabs.length-1:(index+(event.key==="ArrowRight"?1:-1)+tabs.length)%tabs.length;tabs[target].focus();renderTab(tabs[target].dataset.tab);};});renderTab(activeTab);
}
async function render(orderId){const page=document.querySelector("nav button.active")?.dataset.page||"products";[$("page-title").textContent,$("page-subtitle").textContent]=pageInfo[page];$("page-actions").innerHTML="";setPageBusy();try{if(page==="analysis-helice")await renderHeliceAnalysis();else if(page==="analysis-brutos")await renderBrutoAnalysis();else if(page==="purchase-orders")await renderPurchaseOrders();else if(page.startsWith("analysis-")){ $("content").innerHTML="";installAnalysisSync(page); }else if(page==="board-helices")await renderProductionBoard();else if(page==="orders-helices"||page==="orders-brutos")await renderHeliceOrders(orderId);else if(page.startsWith("orders-"))$("content").innerHTML="";else if(page==="products")await renderProducts();else if(page==="stock")await renderStock();else if(page==="sync")await renderStockSync();else await renderResources(page);$("content").setAttribute("aria-busy","false");}catch(error){if(error.name==='ObsoleteQuery')return;setPageError(error);notify(error.message,true);}}
window.addEventListener('focus',()=>catalogLoader.invalidate());
window.addEventListener('popstate',()=>render());
document.querySelectorAll(".nav-category").forEach(button=>button.onclick=()=>{const expanded=button.getAttribute("aria-expanded")==="true";document.querySelectorAll(".nav-category").forEach(category=>{category.setAttribute("aria-expanded","false");$(category.getAttribute("aria-controls")).hidden=true;});button.setAttribute("aria-expanded",String(!expanded));$(button.getAttribute("aria-controls")).hidden=expanded;});document.querySelectorAll("nav button[data-page]").forEach(button=>button.onclick=()=>{document.querySelectorAll("nav button[data-page]").forEach(item=>item.classList.remove("active"));button.classList.add("active");render();});$("logout").onclick=async()=>{await request("/api/auth/logout",{method:"POST",body:"{}"});location.reload();};render();
async function renderStockSync({scope="all",returnPage=null}={}){
 const host=$('content');
 if(returnPage){$('page-actions').innerHTML='<button class="secondary" id="sync-back">Voltar à análise</button>';$('sync-back').onclick=()=>render();}
 host.innerHTML=`<section class="sync-shell"><div class="sync-intro"><span class="badge">Planilha Tiny</span><span class="sync-step">1. Arquivo · 2. Conferência · 3. Confirmação</span></div><div id="tiny-last-update" class="sync-last-update" role="status">Consultando última atualização…</div><div class="card sync-upload"><label id="tiny-drop" class="sync-drop"><span class="sync-upload-icon" aria-hidden="true">↑</span><strong>Arraste sua planilha aqui</strong><span>ou clique para selecionar um arquivo .xlsx ou .xls · até 15 MB</span><input id="tiny-file" type="file" accept=".xlsx,.xls"><span class="secondary sync-choose">Selecionar planilha</span></label><p class="sync-rule">${scope==="all"?"A planilha atualiza somente as colunas Tiny selecionadas em cada produto ativo.":"Nesta análise, somente os produtos da família selecionada serão atualizados. Produtos de outras famílias são ignorados."} Campos desmarcados são preservados.</p></div><p id="tiny-status" role="status" aria-live="polite"></p><div id="tiny-preview"></div></section>`;
 const input=$('tiny-file'),drop=$('tiny-drop'),status=$('tiny-status'),panel=$('tiny-preview');
 let busy=false,payload=null;
 const audit=$('tiny-last-update');let auditTime=0;
 const showLastUpdate=entry=>{if(!host.contains(audit))return;const stamp=entry?new Date(entry.updatedAt).getTime():0;if(stamp<auditTime)return;auditTime=stamp;if(!entry){audit.textContent='Nenhuma sincronização de estoque registrada.';return;}const date=new Intl.DateTimeFormat('pt-BR',{timeZone:'America/Sao_Paulo',day:'2-digit',month:'2-digit',year:'numeric',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).format(new Date(entry.updatedAt)).replace(',','');audit.innerHTML=`<span>Última atualização por: <strong>${escapeHtml(entry.username)}</strong></span><time datetime="${escapeHtml(entry.updatedAt)}">${escapeHtml(date)}</time>`;};
 request('/api/catalog/stock/last-update').then(data=>showLastUpdate(data.lastUpdate)).catch(()=>{if(host.contains(audit)&&!auditTime)audit.textContent='Não foi possível consultar a última atualização.';});
 const quantity=value=>value===null?'Não informado':Number(value).toLocaleString('pt-BR',{minimumFractionDigits:2,maximumFractionDigits:2});
 const showResult=(result,done=false)=>{
  host.querySelector('.sync-shell').classList.add('has-preview');
  if(done&&result.lastUpdate)showLastUpdate(result.lastUpdate);
  const groups=[['changes',done?'Atualizados':'Prontos para atualizar',result.changes||[]],['inactiveItems','Produtos inativos',result.inactiveItems||[]],['disabledItems','Sem permissão Tiny',result.disabledItems||[]],['unknown','Não encontrados',(result.unknown||[]).map(sku=>({sku}))]];
  panel.innerHTML=`<div class="sync-review-head"><div><h3>${done?'Sincronização concluída':'Confira antes de confirmar'}</h3><p>${escapeHtml(payload.fileName)} · ${groups.reduce((sum,g)=>sum+g[2].length,0)} itens analisados${result.outOfScope?` · ${result.outOfScope} de outras famílias ignorados`:""}</p></div><span class="badge ${done?'ok':'warn'}">${done?'Saldo atualizado':'Aguardando confirmação'}</span></div><div class="sync-metrics">${groups.map(([key,label,rows])=>`<div class="card sync-metric"><small>${label}</small><strong>${rows.length}</strong></div>`).join('')}</div><div class="card sync-groups">${groups.map(([key,label,rows])=>`<details class="sync-group"><summary><span>${label}</span><span class="badge">${rows.length}</span></summary><div class="sync-group-body">${rows.length?`<div class="table-wrap"><table><thead><tr><th>SKU</th><th>Produto</th>${key==='changes'?'<th>Estoque físico anterior</th><th>Estoque físico após importação</th><th>Colunas do Tiny</th>':''}</tr></thead><tbody>${rows.map(item=>`<tr><td>${escapeHtml(item.sku)}</td><td>${escapeHtml(item.description||'Sem cadastro correspondente')}</td>${key==='changes'?`<td>${quantity(item.previous)}</td><td><strong>${quantity(item.current)}</strong></td><td>${escapeHtml((item.fields||[]).map(key=>tinyFieldOptions.find(([field])=>field===key)?.[1]||key).join(", "))}</td>`:''}</tr>`).join('')}</tbody></table></div>`:'<p class="sync-empty">Nenhum item nesta categoria.</p>'}</div></details>`).join('')}</div>${done?'<div class="sync-footer"><p>Atualização registrada com sucesso.</p><button id="tiny-reset" class="secondary">Importar outra planilha</button></div>':`<div class="sync-footer"><p>${result.updated} itens terão as colunas selecionadas atualizadas. Confira as listas acima.</p><div class="sync-buttons"><button id="tiny-cancel" class="secondary">Cancelar</button><button id="tiny-confirm" ${!result.updated?'disabled':''}>Confirmar atualização de ${result.updated} itens</button></div></div>`}`;
  if(done){$('tiny-reset').onclick=()=>renderStockSync({scope,returnPage});return;}
  $('tiny-cancel').onclick=()=>{payload=null;panel.innerHTML='';host.querySelector('.sync-shell').classList.remove('has-preview');status.textContent='Importação cancelada. Nenhum saldo alterado.';input.value='';};
  $('tiny-confirm').onclick=async()=>{if(busy||!payload)return;busy=true;input.disabled=true;$('tiny-confirm').disabled=true;status.textContent='Confirmando atualização…';try{
   const saved=await request('/api/catalog/stock/sync',{method:'POST',body:JSON.stringify({...payload,expectedPlan:result.planChecksum})});
   if(!host.contains(panel))return;showResult(saved,true);status.textContent='';
  }catch(error){if(host.contains(panel)){status.textContent=error.message;if(error.message.includes('mudaram')){panel.innerHTML='';payload=null;}else $('tiny-confirm').disabled=false;}}finally{busy=false;input.disabled=false;}};
 };
 const analyze=async file=>{if(!file||busy)return;busy=true;payload=null;panel.innerHTML='';input.disabled=true;status.textContent='Lendo planilha e conferindo os cadastros…';try{
  if(file.size>15000000)throw new Error('O arquivo excede 15 MB.');
  const fileBase64=await new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(String(reader.result).split(',')[1]);reader.onerror=()=>reject(new Error('Não foi possível ler o arquivo.'));reader.readAsDataURL(file);});
  const draft={fileBase64,fileName:file.name,scope,requestId:Array.from(crypto.getRandomValues(new Uint8Array(16)),byte=>byte.toString(16).padStart(2,'0')).join('')};
  const result=await request('/api/catalog/stock/preview',{method:'POST',body:JSON.stringify(draft)});
  if(!host.contains(panel))return;payload=draft;showResult(result);status.textContent='Análise pronta. Nenhum saldo foi alterado.';
 }catch(error){status.textContent=error.message;}finally{busy=false;input.disabled=false;input.value='';}};
 input.onchange=event=>analyze(event.target.files[0]);
 drop.ondragover=event=>{event.preventDefault();if(!busy)drop.classList.add('is-dragging');};drop.ondragleave=()=>drop.classList.remove('is-dragging');drop.ondrop=event=>{event.preventDefault();drop.classList.remove('is-dragging');analyze(event.dataTransfer.files[0]);};
}
