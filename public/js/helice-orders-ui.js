function navigateErpPage(page, orderId){
  const target=document.querySelector(`nav button[data-page="${page}"]`);
  document.querySelectorAll('nav button[data-page]').forEach(button=>button.classList.toggle('active',button===target));
  const group=target.closest('.nav-items').id;
  document.querySelectorAll('.nav-category').forEach(category=>{const open=category.getAttribute('aria-controls')===group;category.setAttribute('aria-expanded',String(open));$(category.getAttribute('aria-controls')).hidden=!open;});
  return render(orderId);
}
function heliceOrderStage(order){
  const stage = order.current_stage?.name || (order.routing[0] ? `A iniciar: ${order.routing[0].name}` : 'Sem roteiro cadastrado');
  return order.status === 'waiting' ? `Em espera · ${stage}` : stage;
}
function heliceOrderSummary(orders=[]){
  if(!orders.length)return '<p class="bom-production-note">Sem OP aberta para este item.</p>';
  return `<div class="helice-order-links">${orders.map(order=>`<div><button class="secondary" data-structure-order="${order.id}">${escapeHtml(order.number)}</button><span>${order.remaining_quantity.toLocaleString('pt-BR')} peças</span><span>${escapeHtml(heliceOrderStage(order))}</span></div>`).join('')}</div>`;
}
function openHeliceOrderModal(item){
  const suggested=item.suggested_op;
  openModal('Abrir ordem de produção','HÉLICES',`<div id="helice-op-form"><p><strong>${escapeHtml(item.description)}</strong><br><small>${escapeHtml(item.primary_sku)}</small></p><p class="order-suggestion">Sugestão: <strong>${suggested==null?'não disponível':Number(suggested).toLocaleString('pt-BR')+' peças'}</strong></p><label>Quantidade a produzir<input id="helice-op-quantity" name="quantity" type="number" min="1" max="1000000000" step="1" required value="${suggested>0?suggested:''}"></label><p class="analysis-hint">A confirmação baixa somente os brutos da BOM. Buchas e estoque físico da hélice não serão alterados.</p><details id="helice-op-materials"><summary>Consultar BOM e estoque atual</summary><div id="helice-op-bom"></div></details><button type="button" class="secondary" id="helice-op-check">Conferir bruto</button><div id="helice-op-preview" role="status" aria-live="polite"></div></div>`,async()=>{});
  const dialog=$('modal'),input=$('helice-op-quantity'),preview=$('helice-op-preview'),save=$('modal-save');
  const materials = $('helice-op-materials'), bom = $('helice-op-bom');
  materials.ontoggle = () => {
    if (materials.open) loadHeliceOrderMaterials(bom, item.id);
  };
  let plan=null,timer,generation=0,posting=false,frozen=false,requestId=null;
  const newId=()=>Array.from(crypto.getRandomValues(new Uint8Array(16)),byte=>byte.toString(16).padStart(2,'0')).join('');
  save.textContent='Abrir OP';save.disabled=true;
  const check=async()=>{
    clearTimeout(timer);
    const current=++generation,quantity=Number(input.value);plan=null;save.disabled=true;
    if(!Number.isInteger(quantity)||quantity<=0){preview.textContent='Informe uma quantidade inteira maior que zero.';return;}
    preview.textContent='Conferindo estoque do bruto…';
    try{
      const result=await request(`/api/catalog/orders/helices/${item.id}/preview`,{method:'POST',body:JSON.stringify({quantity})});
      if(current!==generation||!dialog.open||!preview.isConnected)return;
      plan={...result,quantity};requestId=newId();
      const amount=value=>value==null?'Não informado':Number(value).toLocaleString('pt-BR',{maximumFractionDigits:8});
      preview.innerHTML=`<div class="table-wrap"><table class="order-raw-preview"><thead><tr><th>Bruto</th><th>Necessário</th><th>Em estoque</th></tr></thead><tbody>${result.raws.map(raw=>`<tr><td>${escapeHtml(raw.primary_sku)}</td><td>${amount(raw.required)} ${escapeHtml(raw.unit)}</td><td>${amount(raw.available)} ${raw.available==null?'':escapeHtml(raw.unit)}</td></tr>`).join('')}</tbody></table></div>${result.canOpen?'<p class="order-ready">Bruto disponível para abrir esta OP.</p>':`<ul class="order-blocked">${result.issues.map(issue=>`<li>${escapeHtml(issue)}</li>`).join('')}</ul>`}`;
      save.disabled=!result.canOpen;
    }catch(error){if(current===generation&&preview.isConnected)preview.textContent=error.message;}
  };
  $('helice-op-check').onclick=()=>check();
  input.onkeydown=event=>{if(event.key==='Enter'){event.preventDefault();if(!save.disabled)save.click();}};
  input.oninput=()=>{if(frozen)return;generation++;plan=null;save.disabled=true;clearTimeout(timer);timer=setTimeout(check,300);};
  dialog.oncancel=event=>{if(posting||frozen)event.preventDefault();};
  save.onclick=async event=>{
    event.preventDefault();if(posting||!plan?.canOpen||Number(input.value)!==plan.quantity)return;
    posting=true;input.disabled=true;dialog.querySelectorAll('button').forEach(button=>button.disabled=true);save.textContent='Registrando…';
    try{
      const result=await request(`/api/catalog/orders/helices/${item.id}`,{method:'POST',body:JSON.stringify({quantity:plan.quantity,requestId,expectedPlan:plan.planToken})});
      frozen=false;dialog.close();await navigateErpPage('orders-helices');notify(`${result.order.number} registrada: ${result.order.quantity.toLocaleString('pt-BR')} peças.`);
    }catch(error){
      if(!error.status||error.status>=500){frozen=true;preview.textContent='Não foi possível confirmar a resposta. Use “Tentar novamente” para consultar a mesma abertura sem duplicar a OP.';}
      else{frozen=false;plan=null;preview.textContent=error.message+' Altere ou confira a quantidade novamente.';}
    }finally{
      posting=false;input.disabled=frozen;dialog.querySelectorAll('button').forEach(button=>button.disabled=frozen);save.textContent=frozen?'Tentar novamente':'Abrir OP';save.disabled=!plan?.canOpen;
      if(!frozen)dialog.oncancel=null;
      if(!dialog.open){save.textContent='Salvar';save.disabled=false;}
    }
  };
  // O modal compartilhado volta ao padrão ao fechar para não afetar outros cadastros.
  dialog.addEventListener('close',()=>{clearTimeout(timer);generation++;save.textContent='Salvar';save.disabled=false;dialog.oncancel=null;},{once:true});
  if(suggested>0)check();else preview.textContent='Informe a quantidade para conferir o bruto.';
}
const heliceOrderStatuses = { open: 'Em aberto', waiting: 'Em espera', completed: 'Encerrada', cancelled: 'Cancelada' };
const helicePieces = value => Number(value).toLocaleString('pt-BR', { maximumFractionDigits: 8 });
const heliceOrderDate = value => new Date(value).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' });
const heliceOrderBadge = order => `<span class="badge ${order.status === 'waiting' ? 'warn' : order.status === 'completed' ? 'ok' : ''}">${heliceOrderStatuses[order.status]}</span>`;

function groupHeliceOrders(items) {
  const children = new Map();
  const ids = new Set(items.map(item => item.id));
  for (const item of items) {
    if (!children.has(item.parent_id)) children.set(item.parent_id, []);
    children.get(item.parent_id).push(item);
  }
  return items.filter(item => !ids.has(item.parent_id)).map(root => {
    const lots = [root];
    for (const lot of lots) lots.push(...(children.get(lot.id) ?? []));
    const totals = { open: 0, waiting: 0, completed: 0, cancelled: 0, scrap: 0, extra: 0 };
    for (const lot of lots) {
      totals[lot.status] += lot.status === 'completed' ? (lot.finished_quantity ?? 0) : lot.remaining_quantity;
      for (const event of lot.events ?? []) {
        if (event.action === 'report') { totals.scrap += event.scrap; totals.extra += event.extra ?? 0; }
      }
    }
    return { root, lots, totals };
  });
}

function heliceOrderTotals({ root, totals }) {
  const metrics = [
    ['Quantidade inicial da OP', root.quantity, ''],
    ...(totals.extra ? [['Peças a mais', totals.extra, 'op-approved']] : []),
    ['Em produção', totals.open, ''],
    ['Em espera', totals.waiting, 'op-waiting'],
    ['Concluídas', totals.completed, 'op-approved'],
    ['Refugo', totals.scrap, 'op-scrap']
  ];
  return `<dl class="op-family-totals">${metrics.map(([label, quantity, color]) =>
    `<div><dt>${label}</dt><dd class="${color}">${helicePieces(quantity)}</dd></div>`).join('')}</dl>`;
}

async function renderHeliceOrders(selectedId) {
  // Buchas abrem no quadro por etapa; a lista fica em "Ver em lista".
  const board = document.querySelector('nav button.active')?.dataset.page === 'orders-buchas' && buchaOrdersView === 'board';
  if (board && !selectedId) return renderBuchaBoard();
  const forBrutos = document.querySelector('nav button.active')?.dataset.page === 'orders-brutos';
  // Sem as prioridades a lista de OPs continua funcionando.
  const [{ items }, priorities] = await Promise.all([request('/api/catalog/orders/helices'),
    forBrutos ? request('/api/catalog/board/brutos/priorities').catch(error => ({ error: error.message })) : null]);
  const page = document.querySelector('nav button.active')?.dataset.page;
  if (!['orders-helices', 'orders-brutos', 'orders-buchas'].includes(page)) return;
  // Mesma estrutura de OP para hélices e brutos (coquilhas); cada página mostra só o seu tipo.
  const brute = page === 'orders-brutos', bushing = page === 'orders-buchas';
  const kindOf = item => item.kind === 'bruto' || item.kind === 'bucha' ? item.kind : 'helice';
  const host = $('content');
  const groups = groupHeliceOrders(items.filter(item => kindOf(item) === (brute ? 'bruto' : bushing ? 'bucha' : 'helice')));
  const rankOf = new Map((brute && priorities?.rows || []).map(row => [row.product_id, row]));
  const isActive = group => group.lots.some(lot => ['open', 'waiting'].includes(lot.status));
  const position = group => isActive(group) ? rankOf.get(group.root.product_id)?.priority ?? 1e6 : 1e7;
  if (brute) { installInfoTips(); groups.sort((a, b) => position(a) - position(b)); }
  $('page-actions').innerHTML = bushing ? '<button class="secondary" id="orders-to-board">Ver quadro</button><button class="secondary" id="orders-to-analysis">Analisar buchas</button>' : brute ? '<button class="secondary" id="orders-to-analysis">Quadro de prioridades</button>'
    : '<button class="secondary" id="orders-to-analysis">Analisar hélices</button>';
  $('orders-to-analysis').onclick = () => navigateErpPage(bushing ? 'analysis-buchas' : brute ? 'board-helices' : 'analysis-helice');
  if (bushing) $('orders-to-board').onclick = () => { buchaOrdersView = 'board'; render(); };
  let search = '', status = '';
  const showList = () => {
    if (board) return render();
    host.innerHTML = `${brute ? priorities?.rows ? brutoPrioritiesMarkup(priorities) : `<p class="card pb-warning">Não foi possível calcular as prioridades: ${escapeHtml(priorities?.error ?? '')}</p>` : ''}<section class="query-toolbar op-filters"><div class="query-top">
      <label>Buscar ordem<input id="op-search" type="search" placeholder="Número, produto ou SKU"></label>
      <label>Situação do lote<select id="op-status"><option value="">Todas</option>${Object.entries(heliceOrderStatuses).map(([key, label]) =>
        `<option value="${key}">${label}</option>`).join('')}</select></label><span id="op-count" role="status"></span></div></section>
      <div id="op-rows" class="op-detail"></div>`;
    if ($('br-analysis')) $('br-analysis').onclick = () => navigateErpPage('analysis-brutos');
    host.querySelectorAll('[data-bruto-filter]').forEach(button => {
      button.onclick = () => { $('op-search').value = button.dataset.brutoFilter; $('op-status').value = ''; paint(); $('op-search').scrollIntoView({ block: 'start' }); $('op-search').focus({ preventScroll: true }); };
    });
    $('op-search').value = search;
    $('op-status').value = status;
    const paint = () => {
      search = $('op-search').value;
      status = $('op-status').value;
      const term = search.trim().toLocaleLowerCase('pt-BR');
      // Canceladas só aparecem quando o filtro "Cancelada" é escolhido.
      const filtered = groups.filter(({ lots }) => lots.some(lot =>
        (status ? lot.status === status : lot.status !== 'cancelled') &&
        [lot.number, lot.sku, lot.description].some(value => value.toLocaleLowerCase('pt-BR').includes(term))));
      $('op-count').textContent = `${filtered.length} de ${groups.length} ordens`;
      $('op-rows').innerHTML = filtered.map(group => {
        const { root, lots } = group;
        const rank = isActive(group) ? rankOf.get(root.product_id) : null;
        return `<section class="card op-panel op-family">
          <div class="op-family-heading"><div><small>${escapeHtml(root.number)} · ${escapeHtml(root.sku)}</small>
          <h2>${escapeHtml(root.description)}</h2></div>${rank ? `<span class="badge ${rank.level === 'alta' ? 'warn' : ''}">Prioridade ${rank.priority} · ${brutoLevels[rank.level][0]}</span>` : ''}</div>
          ${heliceOrderTotals(group)}
          <details class="op-lots" open><summary>Lotes desta OP (${lots.length})</summary>
          <ul>${lots.map(lot => `<li>
            <div><strong>${escapeHtml(lot.number)}</strong><small>${lot.parent_number ? 'Separado de ' + escapeHtml(lot.parent_number) : 'Lote principal'}</small></div>
            <div><strong>${helicePieces(lot.status === 'completed' ? lot.finished_quantity ?? 0 : lot.remaining_quantity)} peças</strong><small>${heliceOrderStatuses[lot.status]}</small></div>
            <div><small>${['completed', 'cancelled'].includes(lot.status) ? 'Situação' : 'Etapa atual'}</small><strong>${escapeHtml(lot.status === 'completed' ? 'Lote encerrado' : lot.status === 'cancelled' ? 'Lote cancelado' : heliceOrderStage(lot))}</strong></div>
            <button class="secondary" data-op-view="${lot.id}" aria-label="Acompanhar ${escapeHtml(lot.number)}">Acompanhar</button>
          </li>`).join('')}</ul></details>
        </section>`;
      }).join('') || '<p class="card op-panel">Nenhuma ordem encontrada.</p>';
      host.querySelectorAll('[data-op-view]').forEach(button => {
        button.onclick = () => openOrder(button.dataset.opView);
      });
    };
    $('op-search').oninput = paint;
    $('op-status').onchange = paint;
    paint();
  };
  const openOrder = id => {
    const group = groups.find(entry => entry.lots.some(lot => lot.id === id));
    if (group) showHeliceOrder(group.lots.find(lot => lot.id === id), group, showList, openOrder);
    else showList();
  };
  if (selectedId) openOrder(selectedId);
  else showList();
}
function showHeliceOrder(order, group, showList, openOrder) {
  const events = order.events ?? [];
  const reports = new Map(events.filter(event => event.action === 'report').map(event => [event.stage_index, event]));
  const related = group.lots.filter(item => item.id !== order.id);
  const stage = order.routing[order.completed_stage_count];
  const awaiting = order.kind === 'bucha' && order.status === 'open' && stage?.code === 'BUC-00';
  const canHold = order.kind === 'bucha' && order.status === 'open' && stage?.code === 'BUC-01' && !reports.size;
  const canReport = order.status === 'open' && stage && !awaiting;
  const waiting = order.status === 'waiting';
  const host = $('content');
  host.innerHTML = `<article class="op-detail">
    <div class="op-detail-bar"><button class="secondary" id="op-back">Voltar às ordens</button>${heliceOrderBadge(order)}</div>
    <section class="card op-panel"><small class="bom-eyebrow">${escapeHtml(order.number)} · ${escapeHtml(order.sku)}</small>
      <h2>${escapeHtml(order.description)}</h2>
      <p class="analysis-hint">Abertura por ${escapeHtml(order.created_by)} · ${escapeHtml(heliceOrderDate(order.created_at))}</p>
      ${order.status === 'cancelled' ? `<p class="card pb-warning">Cancelada por ${escapeHtml(order.cancelled_by ?? '')} em ${escapeHtml(heliceOrderDate(order.cancelled_at))}${order.cancel_reason ? ' · ' + escapeHtml(order.cancel_reason) : ''}.</p>` : ''}
      <h3>Resumo da OP ${escapeHtml(group.root.number)}</h3>
      ${heliceOrderTotals(group)}
    </section>
    ${stage && !['completed', 'cancelled'].includes(order.status) ? `<section class="card op-panel op-current">
      <div><small>Etapa ${order.completed_stage_count + 1} de ${order.routing.length} · ${waiting ? 'Lote em espera' : 'Etapa atual'}</small>
        <h3>${escapeHtml(stage.name)}</h3><strong>${helicePieces(order.remaining_quantity)} peças neste lote</strong></div>
      <div><small>Depois desta etapa</small><strong>${escapeHtml(order.routing[order.completed_stage_count + 1]?.name ?? (order.kind === 'bruto' ? 'Entrada no estoque do bruto' : order.kind === 'bucha' ? 'Finalizada (entrada no estoque)' : 'Conclusão do lote'))}</strong></div>
      <div class="op-current-actions">
        <a href="#op-route" class="op-route-link">Ver todas as etapas</a>
        ${canHold ? '<button type="button" class="secondary" id="op-hold">Voltar para aguardando matéria-prima</button>' : ''}
        ${awaiting ? '<button type="button" id="op-start">Iniciar usinagem</button>' : ''}
        ${canReport || waiting ? `<button type="button" id="op-open-execution" aria-haspopup="dialog">${waiting ? 'Liberar lote' : 'Registrar etapa'}</button>` : ''}
      </div>
    </section>` : ''}
    ${canReport || waiting ? heliceExecutionForm(order, stage) : order.status === 'open' && !awaiting ?
      '<p class="card op-panel">Esta OP foi aberta sem roteiro cadastrado. A execução requer uma ordem com roteiro.</p>' : ''}
    <section class="card op-panel" id="op-route" tabindex="-1"><h3>Etapas deste lote</h3>
      ${order.routing.length ? `<ol class="op-stages">${order.routing.map((step, index) => {
        const event = reports.get(index);
        const done = index < order.completed_stage_count;
        const label = done ? (event ? 'Apontada' : index < (order.start_stage_count ?? 0) ? 'Antes desta OP' : event === undefined && events.some(entry => entry.action === 'start' && entry.stage_index === index) ? 'Liberada' : order.origin?.type?.startsWith('planilha') || order.origin?.type === 'lote_bruto' ? 'Antes da carga inicial' : 'Cumprida no lote de origem') :
          ['completed', 'cancelled'].includes(order.status) ? 'Não executada' : index === order.completed_stage_count ? (waiting ? 'Em espera' : 'Etapa atual') : 'Pendente';
        const current = index === order.completed_stage_count && !['completed', 'cancelled'].includes(order.status);
        return `<li class="${current ? 'op-stage-current' : ''}" ${current ? 'aria-current="step"' : ''}><div class="op-stage-name"><span class="op-stage-number">${index + 1}</span>
          <div><strong>${escapeHtml(step.name)}</strong><small>${escapeHtml(step.code)}</small></div></div>
          <span class="badge ${done ? 'ok' : ''}">${label}</span>
          ${event ? `<p class="op-stage-counts">
            <span class="op-approved">${helicePieces(event.approved)} aprovadas</span>
            <span class="op-scrap">${helicePieces(event.scrap)} em refugo</span>
            ${event.extra ? `<span class="op-approved">${helicePieces(event.extra)} a mais que o lote</span>` : ''}
            ${event.rework ? `<span class="op-waiting">${helicePieces(event.rework)} em retrabalho</span>` : ''}
            <span class="op-waiting">${helicePieces(event.waiting)} em espera</span>
          </p><p class="op-stage-audit">${event.approved ? 'Aprovado por' : 'Apontado por'} <strong>${escapeHtml(event.actor)}</strong>
            · <time datetime="${escapeHtml(event.at)}">${escapeHtml(heliceOrderDate(event.at))}</time></p>` : ''}
          ${!done && step.instructions ? `<p>${escapeHtml(step.instructions)}</p>` : ''}</li>`;
      }).join('')}</ol>` : '<p>Nenhuma etapa no roteiro.</p>'}
    </section>
    ${related.length ? `<section class="card op-panel"><h3>Lotes vinculados</h3>
      <ul class="op-history">${related.map(item => `<li><button class="secondary" data-op-related="${item.id}">${escapeHtml(item.number)}</button>
        ${item.id === order.parent_id ? 'Lote de origem · ' : ''}${helicePieces(item.status === 'completed' ? item.finished_quantity ?? 0 : item.remaining_quantity)} peças · ${heliceOrderBadge(item)}
        ${item.waiting_location ? ` · ${escapeHtml(item.waiting_location)}` : ''}</li>`).join('')}</ul></section>` : ''}
    <section class="card op-panel"><h3>Materiais e histórico</h3>
      ${['bruto', 'bucha'].includes(order.kind) ? `<details open><summary>Entrada no estoque ${order.kind === 'bucha' ? 'da bucha (Finalizada)' : 'do bruto'}</summary>${events.some(event => event.stock_credit) ?
        `<ul>${events.filter(event => event.stock_credit).map(event => `<li>${escapeHtml(event.stock_credit.sku)} · +${helicePieces(event.stock_credit.quantity)}
          · saldo ${helicePieces(event.stock_credit.previous)} → ${helicePieces(event.stock_credit.current)}</li>`).join('')}</ul>` :
        (order.kind === 'bucha' ? '<p>As peças aprovadas na última etapa entram no estoque (Finalizada).</p>' : '<p>As peças aprovadas no polimento entram no estoque físico do bruto.</p>')}</details>${order.kind === 'bucha' ? `<details open><summary>Baixa de latão</summary>${events.some(event => event.latao) ?
        `<ul>${events.filter(event => event.latao).flatMap(event => event.latao).map(item => `<li>${escapeHtml(item.sku ?? item.diameter)} · −${helicePieces(item.meters)} m · ${item.current === null ? 'estoque não informado' : `estoque ${helicePieces(item.previous)} → ${helicePieces(item.current)} m`}</li>`).join('')}</ul>` : '<p>O latão sai do estoque só ao registrar a Usinagem. Este lote não tem baixa registrada; se foi separado depois da Usinagem, consulte o lote de origem.</p>'}</details>` : ''}` : `<details id="op-materials"><summary>Consultar BOM e estoque atual</summary><div id="op-bom" role="status"></div></details>
      <details><summary>Baixa de bruto na abertura</summary>${order.consumption.length ?
        `<ul>${order.consumption.map(line => `<li>${escapeHtml(line.sku)} · ${helicePieces(line.quantity)} ${escapeHtml(line.unit)}
          · saldo ${helicePieces(line.previous)} → ${helicePieces(line.current)}</li>`).join('')}</ul>` :
        '<p>Sem baixa registrada neste lote. Consulte a ordem de origem, se houver.</p>'}</details>`}
      ${events.length ? `<ul class="op-history">${[...events].reverse().map(event => `<li>
        <strong>${event.action === 'release' ? 'Lote liberado' : event.action === 'start' ? 'Usinagem iniciada' : event.action === 'hold' ? 'Voltou para aguardando matéria-prima' : event.action === 'cancel' ? 'Lote cancelado' : escapeHtml(event.step.name)}</strong>
        <small>${escapeHtml(event.actor)} · ${escapeHtml(heliceOrderDate(event.at))}</small>
        ${event.location ? `<p>Estoque temporário · ${escapeHtml(event.location)}${event.child_number ? ` · ${escapeHtml(event.child_number)}` : ''}</p>` : ''}
        ${event.held ? `<p>${helicePieces(event.held)} peças continuam aguardando matéria-prima · ${escapeHtml(event.child_number)}</p>` : ''}
        ${event.rework ? `<p>${helicePieces(event.rework)} peças para retrabalho · ${escapeHtml(event.rework_number)}</p>` : ''}
        ${event.notes ? `<p>${escapeHtml(event.notes)}</p>` : ''}</li>`).join('')}</ul>` : ''}
    </section>
  </article>`;
  $('op-back').onclick = showList;
  if ($('op-start')) $('op-start').onclick = () => openBuchaStart(order);
  if ($('op-hold')) $('op-hold').onclick = () => openBuchaHold(order);
  const routeLink = host.querySelector('.op-route-link');
  if (routeLink) routeLink.onclick = event => {
    event.preventDefault();
    $('op-route').focus();
    $('op-route').scrollIntoView({ block: 'start' });
  };
  host.querySelectorAll('[data-op-related]').forEach(button => {
    button.onclick = () => openOrder(button.dataset.opRelated);
  });
  const materials = $('op-materials'), bom = $('op-bom');
  if (materials) materials.ontoggle = () => {
    if (materials.open) loadHeliceOrderMaterials(bom, order.product_id);
  };
  if (canReport || waiting) bindHeliceExecution(order);
}

async function loadHeliceOrderMaterials(bom, productId) {
  if (bom.dataset.loaded) return;
  bom.dataset.loaded = 'true';
  bom.textContent = 'Consultando materiais…';
  try {
    const detail = await request(`/api/catalog/analysis/helices/${productId}/structure`);
    if (!bom.isConnected) return;
    bom.innerHTML = analysisStructureMarkup(detail, helicePieces);
    const inDialog = bom.closest('dialog');
    bom.querySelectorAll('[data-structure-product], [data-structure-order]').forEach(button => {
      button.type = 'button';
      if (inDialog) button.hidden = true;
      else button.onclick = () => {
        const action = button.dataset.structureOrder ?
          renderHeliceOrders(button.dataset.structureOrder) : showProductDetail(button.dataset.structureProduct);
        action.catch(error => notify(error.message, true));
      };
    });
  } catch (error) {
    bom.textContent = error.message;
    delete bom.dataset.loaded;
  }
}

// Só peças com problema na Usinagem ou na Vulcanização da bucha vão para Em retrabalho.
const canRework = order => order.kind === 'bucha' && order.status === 'open' && ['BUC-01', 'BUC-02'].includes(order.routing[order.completed_stage_count]?.code);
// A contagem real pode passar da OP em bruto e bucha; na hélice, cada peça a mais usaria um bruto não baixado.
const canExceed = order => ['bruto', 'bucha'].includes(order.kind) && order.status === 'open';
function heliceExecutionForm(order, stage) {
  const waiting = order.status === 'waiting';
  const rework = canRework(order);
  return `<dialog id="op-execution-dialog" aria-labelledby="op-execution-title" aria-describedby="op-execution-context">
  <form id="op-execution" class="op-panel">
    <h2 id="op-execution-title" tabindex="-1" autofocus>${waiting ? 'Liberar lote em espera' : 'Registrar etapa'}</h2>
    <p id="op-execution-context" class="op-execution-context">
      <strong>${escapeHtml(stage.name)}</strong>
      <span>${escapeHtml(order.number)} · ${helicePieces(order.remaining_quantity)} peças</span>
    </p>
    <p>${waiting ? `Local de espera: ${escapeHtml(order.waiting_location)}` :
      `Informe quantas peças tiveram refugo${rework ? ', vão para retrabalho' : ''} ou ficaram em espera. As aprovadas são calculadas na hora.`}</p>
    ${!waiting && ['bruto', 'bucha'].includes(order.kind) && !order.routing[order.completed_stage_count + 1] ? `<p class="analysis-hint">Esta é a última etapa: as peças aprovadas entram no estoque ${order.kind === 'bucha' ? 'da bucha (Finalizada)' : 'físico do bruto'}.</p>` : ''}
    ${!waiting && order.kind === 'bucha' && stage.code === 'BUC-01' ? '<p class="analysis-hint">O latão das peças aprovadas, em refugo e em retrabalho sai do estoque neste registro. As em espera baixam quando forem registradas.</p>' : ''}
    ${waiting ? '<p class="analysis-hint">O lote volta para esta mesma etapa ao ser liberado.</p>' : `<div class="op-fields${rework ? ' op-fields--4' : ''}">
      <label class="op-approved">Aprovadas · cálculo automático<input type="number" name="approved" value="${order.remaining_quantity}" readonly></label>
      <label class="op-scrap">Refugo<input type="number" name="scrap" min="0" max="${order.remaining_quantity}" step="1" value="0" required></label>
      ${rework ? `<label class="op-waiting">Retrabalho<input type="number" name="rework" min="0" max="${order.remaining_quantity}" step="1" value="0" required></label>` : ''}
      <label class="op-waiting">Em espera<input type="number" name="waiting" min="0" max="${order.remaining_quantity}" step="1" value="0" required></label>
    </div>${canExceed(order) ? `<label class="op-extra">Peças a mais que as ${helicePieces(order.remaining_quantity)} do lote<input type="number" name="extra" min="0" step="1" value="0" required></label>` : ''}
    <label id="op-location" hidden>Local do estoque temporário<input name="location" maxlength="100"></label>
    <p class="analysis-hint" id="op-allocation" role="status"></p>`}
    <label>Observação (opcional)<input name="notes" maxlength="500"></label>
    <p id="op-execution-status" role="status"></p>
    <div class="op-execution-actions">
      <button type="button" class="secondary" id="op-cancel-execution">Cancelar</button>
      <button type="submit">${waiting ? 'Confirmar liberação' : 'Confirmar registro'}</button>
    </div>
  </form></dialog>`;
}

function bindHeliceExecution(order) {
  const form = $('op-execution'), status = $('op-execution-status'), button = form.querySelector('[type="submit"]');
  const dialog = $('op-execution-dialog'), cancel = $('op-cancel-execution');
  const waiting = order.status === 'waiting', label = button.textContent;
  const fields = [...form.querySelectorAll('input')];
  let draft, busy = false;
  $('op-open-execution').onclick = () => dialog.showModal();
  cancel.onclick = () => dialog.close();
  dialog.oncancel = event => { if (busy) event.preventDefault(); };
  const counts = () => ['approved', 'scrap', 'waiting', 'rework'].map(key => form.elements.namedItem(key)?.valueAsNumber ?? 0);
  const update = () => {
    if (waiting) return;
    const [, scrap, pending, rework] = counts();
    const extra = form.elements.namedItem('extra')?.valueAsNumber ?? 0, counted = order.remaining_quantity + (extra > 0 ? extra : 0);
    const remainder = counted - scrap - pending - rework;
    for (const key of ['scrap', 'waiting', 'rework']) if (form.elements.namedItem(key)) form.elements.namedItem(key).max = counted;
    const valid = [scrap, pending, rework, extra].every(value => Number.isSafeInteger(value) && value >= 0) && remainder >= 0;
    form.elements.namedItem('approved').value = valid ? remainder : '';
    const location = form.elements.namedItem('location');
    $('op-location').hidden = !(pending > 0);
    location.required = pending > 0;
    button.disabled = !valid;
    const allocation = $('op-allocation');
    allocation.classList.toggle('op-scrap', !valid);
    allocation.textContent = valid
      ? extra ? `${helicePieces(counted)} peças distribuídas: ${helicePieces(order.remaining_quantity)} do lote + ${helicePieces(extra)} a mais.` : `${helicePieces(counted)} peças distribuídas.`
      : `Informe quantidades inteiras. ${canRework(order) ? 'Refugo, retrabalho e espera' : 'Refugo e espera'}, somados, não podem exceder ${helicePieces(counted)} peças.`;
  };
  form.oninput = update;
  update();
  form.onsubmit = async event => {
    event.preventDefault();
    if (busy || button.disabled) return;
    if (!draft) {
      const values = new FormData(form);
      const requestId = Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('');
      draft = { action: waiting ? 'release' : 'report', requestId, version: order.version, notes: values.get('notes') };
      if (!waiting) {
        const [approved, scrap, pending, rework] = counts(), extra = form.elements.namedItem('extra')?.valueAsNumber ?? 0;
        Object.assign(draft, { approved, scrap, waiting: pending, ...(rework ? { rework } : {}), ...(extra ? { extra } : {}), location: values.get('location') });
      }
    }
    busy = button.disabled = true;
    cancel.disabled = true;
    fields.forEach(field => { field.disabled = true; });
    status.textContent = 'Registrando…';
    try {
      await request(`/api/catalog/orders/helices/${order.id}/execution`, { method: 'POST', body: JSON.stringify(draft) });
      if (!form.isConnected) return;
      await renderHeliceOrders(order.id);
      notify(waiting ? 'Lote liberado para produção.' : 'Etapa registrada.');
    } catch (error) {
      status.textContent = error.message;
      if (!error.status || error.status >= 500) {
        button.textContent = 'Tentar novamente';
        button.disabled = false;
      } else if (error.status === 409) {
        button.textContent = 'Recarregar ordem';
        button.type = 'button';
        button.onclick = () => renderHeliceOrders(order.id).catch(error => { status.textContent = error.message; });
        button.disabled = false;
      } else {
        draft = null;
        button.textContent = label;
        fields.forEach(field => { field.disabled = false; });
        button.disabled = false;
        update();
      }
    } finally {
      busy = false;
      cancel.disabled = false;
    }
  };
}
