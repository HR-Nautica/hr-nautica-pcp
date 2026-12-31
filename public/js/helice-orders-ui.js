// Na análise e nas ordens, hélices, brutos e buchas ficam numa aba só, com a escolha no topo. O botão do menu guarda a última escolha.
const analysisPages = { 'analysis-helice': 'Hélices', 'analysis-brutos': 'Brutos', 'analysis-buchas': 'Buchas' };
const orderPages = { 'orders-helices': 'Hélices', 'orders-brutos': 'Brutos', 'orders-buchas': 'Buchas' };
const pageTabs = { 'nav-analysis': analysisPages, 'nav-orders': orderPages };
const pageMenu = page => Object.keys(pageTabs).find(id => pageTabs[id][page]);
function paintPageTabs(page) {
  const host = $('page-tabs'), menu = pageMenu(page);
  host.hidden = !menu;
  if (!menu) return;
  if (host.dataset.menu !== menu) {
    host.dataset.menu = menu;
    host.innerHTML = Object.entries(pageTabs[menu]).map(([key, label]) => `<button type="button" class="secondary" data-tab-page="${key}">${label}</button>`).join('');
    host.onclick = event => { const key = event.target.closest('[data-tab-page]')?.dataset.tabPage; if (key) navigateErpPage(key); };
  }
  host.querySelectorAll('[data-tab-page]').forEach(button => button.setAttribute('aria-pressed', String(button.dataset.tabPage === page)));
}
function navigateErpPage(page, orderId){
  if (pageMenu(page)) $(pageMenu(page)).dataset.page = page;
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
const heliceOrderStatuses = { open: 'Em aberto', waiting: 'Em espera', completed: 'Encerrada', cancelled: 'Cancelada' };
const helicePieces = value => Number(value).toLocaleString('pt-BR', { maximumFractionDigits: 8 });
const heliceOrderDate = value => new Date(value).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' });
const heliceOrderBadge = order => `<span class="badge ${order.status === 'waiting' ? 'warn' : order.status === 'completed' ? 'ok' : ''}">${heliceOrderStatuses[order.status]}</span>`;

// Registro estornado continua no histórico, mas não conta em nenhuma soma; o lote que ele separou voltou para o de origem.
const standingEvents = lot => (lot.events ?? []).filter(event => !event.reverted_at);
function groupHeliceOrders(all) {
  const items = all.filter(item => !item.reverted);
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
      for (const event of standingEvents(lot)) {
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

// Lista compacta: uma linha por OP; os lotes aparecem ao abrir. Busca e filtro ficam ao voltar do acompanhamento.
const opViews = {};
const opIsActive = lot => ['open', 'waiting'].includes(lot.status);
const opLotPieces = lot => lot.status === 'completed' ? lot.finished_quantity ?? 0 : lot.remaining_quantity;
const opLotStage = lot => lot.status === 'completed' ? 'Encerrado' : lot.status === 'cancelled' ? 'Cancelado' : heliceOrderStage(lot);
const opStageStep = lot => lot.status === 'waiting' ? HeliceTableView.stalled(lot.created_at) : opIsActive(lot) && lot.routing.length ? `Etapa ${lot.completed_stage_count + 1} de ${lot.routing.length}` : '';
function opRowPieces({ lots }) {
  const active = lots.filter(opIsActive);
  return (active.length ? active : lots).reduce((sum, lot) => sum + opLotPieces(lot), 0);
}
// Entrada prevista de um ou mais lotes: primeira data e, se houver, a última.
function opForecast(lots, forecasts) {
  const active = lots.filter(opIsActive), { date, last, missing } = forecastSummary(active, forecasts);
  if (date) return `${forecastDay(date)}${last !== date ? `<small>até ${forecastDay(last)}</small>` : ''}${missing ? `<small class="hb-short">${buchaShortage(missing)}</small>` : ''}`;
  const held = active.map(lot => forecasts?.[lot.id]).find(entry => entry?.status === 'hold');
  return held ? `—<small>espera no ${forecastHolds[held.stage]}</small>` : '—';
}
function opRowMarkup(group, { expanded, rank, forecasts }) {
  const { root, lots, totals } = group, active = lots.filter(opIsActive), shown = active.length ? active : lots;
  const pieces = opRowPieces(group), stages = [...new Set(shown.map(opLotStage))], several = lots.length > 1;
  const extras = [['Peças a mais', totals.extra], ['Em espera', totals.waiting], ['Concluídas', totals.completed], ['Refugo', totals.scrap]].filter(([, value]) => value > 0);
  const view = lot => `<button type="button" class="secondary" data-op-view="${lot.id}" aria-label="Acompanhar ${escapeHtml(lot.number)}">Acompanhar</button>`;
  return `<tr class="po-row${expanded ? ' is-open' : ''}" data-op-row="${root.id}">
    <td class="po-number"><strong>${escapeHtml(root.number)}</strong><small>${new Date(root.created_at).toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' })}</small></td>
    ${rank === undefined ? '' : `<td class="op-rank">${rank ? `<strong>${rank.priority}</strong><small>${brutoLevels[rank.level][0]}</small>` : '—'}</td>`}
    <td class="po-items"><strong>${escapeHtml(root.sku)}</strong><small title="${escapeHtml(root.description)}">${escapeHtml(root.description)}</small></td>
    <td class="stock-number"><strong>${helicePieces(pieces)} pç</strong>${pieces !== root.quantity ? `<small>OP de ${helicePieces(root.quantity)}</small>` : ''}</td>
    <td title="${escapeHtml(stages.join(' · '))}">${escapeHtml(stages[0])}<small>${stages.length > 1 ? `e mais ${stages.length - 1} ${stages.length === 2 ? 'etapa' : 'etapas'}` : opStageStep(shown[0])}</small></td>
    ${forecasts ? `<td>${opForecast(lots, forecasts)}</td>` : ''}
    <td class="po-actions">${several ? `<button type="button" class="secondary" data-op-toggle="${root.id}" aria-expanded="${expanded}">${lots.length} lotes <span aria-hidden="true">${expanded ? '▾' : '▸'}</span></button>` : view(root)}</td>
  </tr>${several && expanded ? `<tr class="po-detail"><td colspan="${5 + (rank !== undefined) + Boolean(forecasts)}"><div class="po-detail-body"><table class="po-lines"><thead><tr><th>Lote</th><th>Etapa</th>${forecasts ? '<th>Previsão</th>' : ''}<th class="stock-number">Peças</th><th></th></tr></thead><tbody>
    ${lots.map(lot => `<tr><td><strong>${escapeHtml(lot.number)}</strong></td><td>${escapeHtml(opLotStage(lot))}${lot.status === 'waiting' ? `<small>${HeliceTableView.stalled(lot.created_at)}</small>` : ''}</td>${forecasts ? `<td>${opForecast([lot], forecasts)}</td>` : ''}<td class="stock-number">${helicePieces(opLotPieces(lot))}</td><td class="po-actions">${view(lot)}</td></tr>`).join('')}</tbody></table>
    <div class="po-detail-side">${[['Quantidade inicial', root.quantity], ...extras].map(([label, value]) => `<span>${label}: <strong>${helicePieces(value)}</strong></span>`).join('')}</div></div></td></tr>` : ''}`;
}

async function renderHeliceOrders(selectedId) {
  // Buchas abrem no quadro por etapa; a lista fica em "Ver em lista".
  const board = document.querySelector('nav button.active')?.dataset.page === 'orders-buchas' && buchaOrdersView === 'board';
  if (board && !selectedId) return renderBuchaBoard();
  const page = document.querySelector('nav button.active')?.dataset.page, forBushings = page === 'orders-buchas', forBrutos = page === 'orders-brutos';
  // Sem as prioridades a lista de OPs continua funcionando.
  const [{ items }, priorities, forecast] = await Promise.all([request('/api/catalog/orders/helices'),
    forBrutos ? request('/api/catalog/board/brutos/priorities').catch(error => ({ error: error.message })) : null,
    forBushings ? null : request('/api/catalog/board/forecast').catch(() => null)]);
  const forecasts = forecast?.orders ?? null;
  // Trocou de aba enquanto carregava: vale a última escolha.
  if (!orderPages[page] || document.querySelector('nav button.active')?.dataset.page !== page) return;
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
    : '<button class="secondary" id="orders-to-priorities">Quadro de prioridades</button><button class="secondary" id="orders-to-analysis">Analisar hélices</button>';
  if ($('orders-to-priorities')) $('orders-to-priorities').onclick = () => navigateErpPage('board-helices');
  $('orders-to-analysis').onclick = () => navigateErpPage(bushing ? 'analysis-buchas' : brute ? 'board-helices' : 'analysis-helice');
  if (bushing) $('orders-to-board').onclick = () => { buchaOrdersView = 'board'; render(); };
  const view = opViews[page] ??= { search: '', status: 'active', sort: '', desc: false, expanded: new Set() };
  const sorters = { number: ({ root }) => root.number, sku: ({ root }) => root.sku, pieces: opRowPieces, forecast: ({ lots }) => forecastSummary(lots.filter(opIsActive), forecasts).date ?? '9999' };
  const showList = () => {
    if (board) return render();
    host.innerHTML = `${brute ? priorities?.rows ? brutoPrioritiesMarkup(priorities) : `<p class="card pb-warning">Não foi possível calcular as prioridades: ${escapeHtml(priorities?.error ?? '')}</p>` : ''}<section class="card po-list op-list"><div class="po-toolbar">
      <label class="po-search">Buscar<input id="op-search" type="search" placeholder="OP, SKU ou produto" autocomplete="off"></label>
      <label>Situação<select id="op-status"><option value="active">Em aberto</option><option value="waiting">Em espera</option><option value="completed">Encerradas</option><option value="cancelled">Canceladas</option><option value="">Todas</option></select></label>
      <span class="po-count" id="op-count" role="status" aria-live="polite"></span></div>
      <div class="table-wrap ba-table-wrap"><table class="ba-table"><thead><tr id="op-head"></tr></thead><tbody id="op-rows"></tbody></table></div></section>`;
    if ($('br-analysis')) $('br-analysis').onclick = () => navigateErpPage('analysis-brutos');
    host.querySelectorAll('[data-bruto-filter]').forEach(button => {
      button.onclick = () => { $('op-search').value = view.search = button.dataset.brutoFilter; $('op-status').value = view.status = 'active'; paint(); $('op-search').scrollIntoView({ block: 'start' }); $('op-search').focus({ preventScroll: true }); };
    });
    const matches = { '': () => true, active: opIsActive };
    const paint = () => {
      const term = view.search.trim().toLocaleLowerCase('pt-BR'), fits = matches[view.status] ?? (lot => lot.status === view.status);
      const filtered = groups.filter(({ lots }) => lots.some(lot => fits(lot) && [lot.number, lot.sku, lot.description].some(value => value.toLocaleLowerCase('pt-BR').includes(term))));
      // Sem ordenação escolhida: as mais adiantadas primeiro (brutos: por prioridade).
      const key = sorters[view.sort];
      if (key) filtered.sort((a, b) => { const x = key(a), y = key(b); return (typeof x === 'number' ? x - y : x.localeCompare(y, 'pt-BR', { numeric: true })) * (view.desc ? -1 : 1); });
      const producing = filtered.reduce((sum, { totals }) => sum + totals.open + totals.waiting, 0);
      $('op-count').textContent = `${filtered.length} de ${groups.length} OPs${producing ? ' · ' + helicePieces(producing) + ' pç em produção' : ''}`;
      $('op-head').innerHTML = [['OP', 'number'], ...(brute ? [['Prio.']] : []), [brute ? 'Bruto' : bushing ? 'Bucha' : 'Hélice', 'sku'], ['Peças', 'pieces', true], ['Etapa atual'], ...(forecasts ? [['Previsão', 'forecast']] : []), ['']].map(([label, sort, numeric]) => {
        const active = sort && view.sort === sort;
        return `<th class="${numeric ? 'stock-number' : ''}"${sort ? ` aria-sort="${active ? (view.desc ? 'descending' : 'ascending') : 'none'}"` : ''}>${sort ? `<button type="button" class="stock-sort" data-op-sort="${sort}"><span>${label}</span><span aria-hidden="true">${active ? (view.desc ? '↓' : '↑') : '↕'}</span></button>` : label || '<span class="sr-only">Ações</span>'}</th>`;
      }).join('');
      $('op-rows').innerHTML = filtered.map(group => opRowMarkup(group, { expanded: view.expanded.has(group.root.id), rank: brute ? (isActive(group) ? rankOf.get(group.root.product_id) : null) ?? null : undefined, forecasts })).join('')
        || `<tr><td colspan="${5 + brute + Boolean(forecasts)}" class="po-none">${groups.length ? 'Nenhuma OP com esses filtros.' : 'Nenhuma OP aberta ainda.'}</td></tr>`;
    };
    $('op-search').value = view.search; $('op-status').value = view.status;
    $('op-search').oninput = event => { view.search = event.target.value; paint(); };
    $('op-status').onchange = event => { view.status = event.target.value; paint(); };
    $('op-head').onclick = event => {
      const sort = event.target.closest('[data-op-sort]')?.dataset.opSort;
      if (!sort) return;
      view.desc = view.sort === sort ? !view.desc : false; view.sort = sort;
      paint();
      $('op-head').querySelector(`[data-op-sort="${sort}"]`)?.focus();
    };
    // Clicar na linha abre a OP; com vários lotes, mostra os lotes.
    $('op-rows').onclick = event => {
      const button = event.target.closest('button');
      if (button?.dataset.opView) return void openOrder(button.dataset.opView);
      const id = button?.dataset.opToggle ?? event.target.closest('[data-op-row]')?.dataset.opRow;
      if (!id || String(getSelection())) return;
      if (groups.find(group => group.root.id === id).lots.length === 1) return void openOrder(id);
      if (!view.expanded.delete(id)) view.expanded.add(id);
      paint();
      $('op-rows').querySelector(`[data-op-toggle="${id}"]`)?.focus({ preventScroll: true });
    };
    paint();
  };
  const openOrder = id => {
    const group = groups.find(entry => entry.lots.some(lot => lot.id === id));
    if (group) showHeliceOrder(group.lots.find(lot => lot.id === id), group, showList, openOrder, forecasts?.[id]);
    else showList();
  };
  if (selectedId) openOrder(selectedId);
  else showList();
}
function showHeliceOrder(order, group, showList, openOrder, forecast) {
  const events = order.events ?? [], valid = standingEvents(order), last = valid.filter(event => event.action !== 'revert').at(-1);
  const canRevert = order.status !== 'cancelled' && last?.action === 'report';
  const reports = new Map(valid.filter(event => event.action === 'report').map(event => [event.stage_index, event]));
  const related = group.lots.filter(item => item.id !== order.id);
  const stage = order.routing[order.completed_stage_count];
  const awaiting = order.kind === 'bucha' && order.status === 'open' && stage?.code === 'BUC-00';
  const canHold = order.kind === 'bucha' && order.status === 'open' && stage?.code === 'BUC-01' && !reports.size;
  const canReport = order.status === 'open' && stage && !awaiting;
  const waiting = order.status === 'waiting';
  const host = $('content');
  host.innerHTML = `<article class="op-detail">
    <div class="op-detail-bar"><button class="secondary" id="op-back">Voltar às ordens</button>${heliceOrderBadge(order)}
      ${canRevert ? '<button type="button" class="secondary" id="op-revert">Estornar último registro</button>' : ''}
      ${opIsActive(order) ? `<button type="button" class="secondary danger-text" id="op-cancel-order">Cancelar ${related.length ? 'lote' : 'OP'}</button>` : ''}</div>
    <section class="card op-panel"><small class="bom-eyebrow">${escapeHtml(order.number)} · ${escapeHtml(order.sku)}</small>
      <h2>${escapeHtml(order.description)}</h2>
      <p class="analysis-hint">Abertura por ${escapeHtml(order.created_by)} · ${escapeHtml(heliceOrderDate(order.created_at))}</p>
      ${order.status === 'cancelled' ? `<p class="card pb-warning">Cancelada por ${escapeHtml(order.cancelled_by ?? '')} em ${escapeHtml(heliceOrderDate(order.cancelled_at))}${order.cancel_reason ? ' · ' + escapeHtml(order.cancel_reason) : ''}.</p>` : ''}
      <h3>Resumo da OP ${escapeHtml(group.root.number)}</h3>
      ${heliceOrderTotals(group)}
    </section>
    ${stage && !['completed', 'cancelled'].includes(order.status) ? `<section class="card op-panel op-current">
      <div><small>Etapa ${order.completed_stage_count + 1} de ${order.routing.length} · ${waiting ? 'Lote em espera · ' + HeliceTableView.stalled(order.created_at) : 'Etapa atual'}</small>
        <h3>${escapeHtml(stage.name)}</h3><strong>${helicePieces(order.remaining_quantity)} peças neste lote</strong></div>
      <div><small>Depois desta etapa</small><strong>${escapeHtml(order.routing[order.completed_stage_count + 1]?.name ?? (order.kind === 'bruto' ? 'Entrada no estoque do bruto' : order.kind === 'bucha' ? 'Finalizada (entrada no estoque)' : 'Conclusão do lote'))}</strong></div>
      ${forecastLabel(forecast) ? `<div><small>${order.kind === 'bruto' ? 'Bruto pronto (previsão)' : 'Entrada prevista no estoque'}</small><strong>${forecast.status === 'dated' ? new Date(forecast.date + 'T12:00:00').toLocaleDateString('pt-BR') + (forecast.hold ? ` · ${helicePieces(forecast.pieces)} peças` : '') : escapeHtml(forecastLabel(forecast))}</strong>${forecast.bucha_missing ? `<small class="hb-short">${buchaShortage(forecast.bucha_missing)}</small>` : ''}</div>` : ''}
      <div class="op-current-actions">
        ${flowGate(order) ? '<p class="op-flow" id="op-flow" role="status">Calculando quantas peças podem seguir…</p>' : ''}
        <a href="#op-route" class="op-route-link">Ver todas as etapas</a>
        ${canHold ? '<button type="button" class="secondary" id="op-hold">Voltar para aguardando matéria-prima</button>' : ''}
        ${awaiting ? '<button type="button" id="op-start">Iniciar usinagem</button>' : ''}
        ${canReport || waiting ? `<button type="button" id="op-open-execution" aria-haspopup="dialog">${waiting ? 'Liberar lote' : isReceipt(order) ? 'Confirmar recebimento' : 'Registrar etapa'}</button>` : ''}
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
            ${event.held ? `<span>${helicePieces(event.held)} continuam na etapa</span>` : ''}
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
      ${['bruto', 'bucha'].includes(order.kind) ? `<details open><summary>Entrada no estoque ${order.kind === 'bucha' ? 'da bucha (Finalizada)' : 'do bruto'}</summary>${valid.some(event => event.stock_credit) ?
        `<ul>${valid.filter(event => event.stock_credit).map(event => `<li>${escapeHtml(event.stock_credit.sku)} · +${helicePieces(event.stock_credit.quantity)}
          · saldo ${helicePieces(event.stock_credit.previous)} → ${helicePieces(event.stock_credit.current)}</li>`).join('')}</ul>` :
        (order.kind === 'bucha' ? '<p>As peças aprovadas na última etapa entram no estoque (Finalizada).</p>' : '<p>As peças aprovadas no polimento entram no estoque físico do bruto.</p>')}</details>${order.kind === 'bucha' ? `<details open><summary>Baixa de latão</summary>${valid.some(event => event.latao) ?
        `<ul>${valid.filter(event => event.latao).flatMap(event => event.latao).map(item => `<li>${escapeHtml(item.sku ?? item.diameter)} · −${helicePieces(item.meters)} m · ${item.current === null ? 'estoque não informado' : `estoque ${helicePieces(item.previous)} → ${helicePieces(item.current)} m`}</li>`).join('')}</ul>` : '<p>O latão sai do estoque só ao registrar a Usinagem. Este lote não tem baixa registrada; se foi separado depois da Usinagem, consulte o lote de origem.</p>'}</details>` : `<details open><summary>Baixa de liga</summary>${valid.some(event => event.liga) ?
        `<ul>${valid.filter(event => event.liga).map(({ liga }) => `<li>${liga.kg === null ? 'Sem baixa: peso de liga não cadastrado para este bruto.' : `−${helicePieces(liga.kg)} kg · ${liga.current_kg === null ? 'estoque não informado' : `estoque ${helicePieces(liga.previous_kg)} → ${helicePieces(liga.current_kg)} kg`}`}</li>`).join('')}</ul>` : '<p>A liga sai do estoque ao registrar Produzindo fundido.</p>'}</details>`}` : `<details id="op-materials"><summary>Consultar BOM e estoque atual</summary><div id="op-bom" role="status"></div></details>
      <details><summary>Baixa de bruto na abertura</summary>${order.consumption.length ?
        `<ul>${order.consumption.map(line => `<li>${escapeHtml(line.sku)} · ${helicePieces(line.quantity)} ${escapeHtml(line.unit)}
          · saldo ${helicePieces(line.previous)} → ${helicePieces(line.current)}</li>`).join('')}</ul>` :
        '<p>Sem baixa registrada neste lote. Consulte a ordem de origem, se houver.</p>'}</details>${valid.some(event => event.materials) ? `<details open><summary>Baixa de tubo e caixa</summary><ul>${valid.flatMap(event => event.materials ?? []).map(item => `<li>${escapeHtml(item.sku)} · −${helicePieces(-item.quantity)} ${escapeHtml(item.unit.toLowerCase())} · saldo ${helicePieces(item.previous)} → ${helicePieces(item.current)}</li>`).join('')}</ul></details>` : ''}${valid.some(event => event.buchas) ? `<details open><summary>Baixa de buchas</summary><ul>${valid.filter(event => event.buchas).flatMap(event => event.buchas.length
          ? event.buchas.map(item => `<li>${escapeHtml(item.sku)} · −${helicePieces(item.quantity)} · ${item.current === null ? 'sem baixa: estoque não controlado pelo ERP' : `saldo ${helicePieces(item.previous)} → ${helicePieces(item.current)}`}</li>`)
          : ['<li>Sem baixa: esta hélice não tem bucha na planilha.</li>']).join('')}</ul></details>` : ''}`}
      ${events.length ? `<ul class="op-history">${[...events].reverse().map(event => `<li>
        <strong>${event.action === 'release' ? 'Lote liberado' : event.action === 'start' ? 'Usinagem iniciada' : event.action === 'hold' ? 'Voltou para aguardando matéria-prima' : event.action === 'cancel' ? 'Lote cancelado' : event.action === 'revert' ? 'Registro estornado · ' + escapeHtml(event.step.name) : escapeHtml(event.step.name)}</strong>${event.reverted_at ? ' <span class="badge">Estornado</span>' : ''}
        <small>${escapeHtml(event.actor)} · ${escapeHtml(heliceOrderDate(event.at))}</small>
        ${event.location ? `<p>Estoque temporário · ${escapeHtml(event.location)}${event.child_number ? ` · ${escapeHtml(event.child_number)}` : ''}</p>` : ''}
        ${event.held ? `<p>${helicePieces(event.held)} peças ${event.step.code === 'BUC-04' ? 'ainda não chegaram' : event.held_number ? 'continuam em ' + escapeHtml(event.step.name) : 'continuam aguardando matéria-prima'} · ${escapeHtml(event.held_number ?? event.child_number)}</p>` : ''}
        ${(event.flow ?? event.paint)?.reason ? `<p>${event.flow?.min_lot ? `Dividido abaixo do lote mínimo da pintura (${event.flow.min_lot})` : `Enviado acima do recomendado (${helicePieces((event.flow ?? event.paint).limit)})`}: ${escapeHtml((event.flow ?? event.paint).reason)}</p>` : ''}
        ${event.rework ? `<p>${helicePieces(event.rework)} peças para retrabalho · ${escapeHtml(event.rework_number)}</p>` : ''}
        ${(event.raw_return ?? []).map(raw => `<p>${escapeHtml(raw.sku)} · +${helicePieces(raw.quantity)} de volta ao estoque · saldo ${helicePieces(raw.previous)} → ${helicePieces(raw.current)}</p>`).join('')}
        ${event.action === 'revert' ? `<p>${helicePieces(event.pieces)} peças de volta à etapa${event.lots ? ' · lotes desfeitos: ' + event.lots.map(escapeHtml).join(', ') : ''}</p>` : ''}
        ${(event.returns ?? []).map(item => `<p>${revertLine(item)} · saldo ${helicePieces(item.previous)} → ${helicePieces(item.current)}</p>`).join('')}
        ${event.notes ? `<p>${escapeHtml(event.notes)}</p>` : ''}</li>`).join('')}</ul>` : ''}
    </section>
  </article>`;
  $('op-back').onclick = showList;
  if ($('op-cancel-order')) $('op-cancel-order').onclick = () => openOrderCancel(order, related).catch(error => notify(error.message, true));
  if ($('op-revert')) $('op-revert').onclick = () => openOrderRevert(order).catch(error => notify(error.message, true));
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

// "Cancelar" ao lado da confirmação de um cancelamento ou estorno confunde: aqui o botão de sair é "Voltar".
function nameModalButtons(confirm) {
  const leave = [...document.querySelectorAll('#modal-form button')].find(button => button.textContent.trim() === 'Cancelar');
  $('modal-save').textContent = confirm;
  if (leave) leave.textContent = 'Voltar';
  $('modal').addEventListener('close', () => { $('modal-save').textContent = 'Salvar'; if (leave) leave.textContent = 'Cancelar'; }, { once: true });
}
const revertLine = ({ sku, unit, quantity }) => `${escapeHtml(sku)} · ${quantity > 0 ? '+' : '−'}${helicePieces(Math.abs(quantity))} ${escapeHtml(unit)} ${quantity > 0 ? 'de volta ao estoque' : 'saem do estoque'}`;
// Estorno do último registro (server/order-revert.js). O servidor recusa quando as peças já avançaram ou o estoque foi contado depois.
async function openOrderRevert(order) {
  const plan = await request(`/api/catalog/orders/helices/${order.id}/revert`);
  const requestId = Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('');
  openModal(`Estornar ${plan.stage}`, plan.number, `<p>Registro de <strong>${escapeHtml(plan.actor)}</strong> em ${escapeHtml(heliceOrderDate(plan.at))}: ${helicePieces(plan.approved)} aprovadas${plan.scrap ? `, ${helicePieces(plan.scrap)} em refugo` : ''}.</p>
    <ul class="op-revert"><li><strong>${helicePieces(plan.pieces)} peças</strong> voltam para ${escapeHtml(plan.stage)}</li>
      ${plan.lots.map(lot => `<li>Lote ${escapeHtml(lot.number)} (${helicePieces(lot.pieces)} pç) volta para este</li>`).join('')}
      ${plan.returns.map(item => `<li>${revertLine(item)}</li>`).join('') || '<li>Nenhum estoque é alterado</li>'}</ul>
    <label>Motivo<input name="reason" minlength="3" maxlength="300" required autocomplete="off"></label>`, async form => {
    if (!$('modal-form').reportValidity()) throw new Error('Informe o motivo do estorno.');
    await request(`/api/catalog/orders/helices/${order.id}/revert`, { method: 'POST', body: JSON.stringify({ requestId, version: plan.version, reason: form.get('reason').trim() }) });
    return { openOrder: order.id };
  });
  nameModalButtons('Confirmar estorno');
}

// Cancela só este lote; os outros da mesma OP continuam. O servidor diz quantas peças ainda podem devolver bruto.
async function openOrderCancel(order, related) {
  const plan = await request(`/api/catalog/orders/helices/${order.id}/cancel`), others = related.filter(opIsActive);
  const requestId = Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('');
  const back = pieces => plan.raws.map(raw => `${helicePieces(raw.per_piece * pieces)} ${raw.unit} de ${raw.sku}`).join(' e ');
  openModal(`Cancelar ${order.number}`, 'ORDEM DE PRODUÇÃO', `<p><strong>${escapeHtml(order.sku)} · ${helicePieces(plan.pieces)} peças</strong> saem da produção. A OP fica registrada como cancelada.</p>
    ${others.length ? `<p class="analysis-hint">Continuam em aberto: ${others.map(item => escapeHtml(item.number)).join(', ')}.</p>` : ''}
    ${plan.returnable ? `<label>Peças ainda não usinadas (o bruto volta ao estoque)<input name="returned" type="number" min="0" max="${plan.returnable}" step="1" value="${plan.returnable}" required></label><p class="order-suggestion" id="op-cancel-return" role="status"></p>`
      : `<p class="analysis-hint">${order.kind ? 'Nenhum estoque é alterado. Matéria-prima já consumida não volta.' : plan.raws.length ? 'Estas peças já foram usinadas: o bruto não volta ao estoque.' : 'Esta OP não baixou bruto no sistema: não há o que devolver.'}</p>`}
    <label>Motivo<input name="reason" minlength="3" maxlength="300" required autocomplete="off"></label>`, async form => {
    if (!$('modal-form').reportValidity()) throw new Error('Informe o motivo e confira a quantidade.');
    await request(`/api/catalog/orders/helices/${order.id}/cancel`, { method: 'POST', body: JSON.stringify({ requestId, version: plan.version, reason: form.get('reason').trim(), returned: Number(form.get('returned') ?? 0) }) });
  });
  nameModalButtons('Confirmar cancelamento');
  const field = document.querySelector('#modal-body input[name=returned]');
  if (!field) return;
  const paint = () => { $('op-cancel-return').textContent = field.validity.valid ? field.valueAsNumber ? 'Voltam ' + back(field.valueAsNumber) + '.' : 'Nenhum bruto volta ao estoque.' : `Informe de 0 a ${helicePieces(plan.returnable)}.`; };
  field.oninput = paint;
  paint();
}

async function loadHeliceOrderMaterials(bom, productId) {
  if (bom.dataset.loaded) return;
  bom.dataset.loaded = 'true';
  bom.textContent = 'Consultando materiais…';
  try {
    const detail = await request(`/api/catalog/analysis/helices/${productId}/structure`);
    if (!bom.isConnected) return;
    bom.innerHTML = analysisStructureMarkup(detail, helicePieces);
    bom.querySelectorAll('[data-structure-product], [data-structure-order]').forEach(button => {
      button.type = 'button';
      button.onclick = () => {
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

// Hélice no Estoque bruto ou no Estoque usinado: a regra de fluxo limita quantas peças seguem.
const flowGates = { 3: { here: 'Estoque bruto', next: 'Usinagem' }, 5: { here: 'Estoque usinado', next: 'Pintura', minLot: 50 } }; // mínimo conferido em server/stage-flow.js
function flowGate(order) {
  const step = order.routing[order.completed_stage_count];
  if (order.kind || order.status !== 'open' || !step) return null;
  const code = /^PCP-0([1-9])$/i.exec(String(step.code ?? '').trim()), name = String(step.name ?? '').trim().toLowerCase();
  return flowGates[code ? code[1] : name === 'estoque usinado' ? 5 : name === 'estoque bruto (codan)' ? 3 : 0] ?? null;
}
const flowMonths = value => value.toLocaleString('pt-BR', { minimumFractionDigits: 1, maximumFractionDigits: 1 }) + ' meses';
function flowAdvice(plan, { here, next }) {
  if (!plan) return `Sem saldo ou média de venda para calcular o envio para a ${next}.`;
  const now = `${plan.coverage === null ? 'Sem venda média' : 'Cobertura ' + flowMonths(plan.coverage)} (${helicePieces(plan.stock)} livres no estoque${plan.ahead ? ' + ' + helicePieces(plan.ahead) + ' à frente' : ''}).`;
  if (!plan.send) return `Segurar no ${here}. ${now} ${plan.stage === 3 ? `O total de ${helicePieces(plan.limit)} meses já está completo.` : `Só envia com ${helicePieces(plan.limit)} meses ou menos.`}`;
  return `${plan.hold ? `Enviar ${helicePieces(plan.send)} e segurar ${helicePieces(plan.hold)}` : `Enviar o lote todo para a ${next}`}. ${now}${plan.after === null ? '' : ' Depois do envio: ' + flowMonths(plan.after) + '.'}`;
}

// Só peças com problema na Usinagem, na Vulcanização ou no recebimento da bucha vão para Em retrabalho.
const canRework = order => order.kind === 'bucha' && order.status === 'open' && ['BUC-01', 'BUC-02', 'BUC-04'].includes(order.routing[order.completed_stage_count]?.code);
// Bucha registrada pelo fornecedor: a HR confere o que chegou e só então o estoque aumenta.
const isReceipt = order => order.kind === 'bucha' && order.status === 'open' && order.routing[order.completed_stage_count]?.code === 'BUC-04';
// A contagem real pode passar da OP em bruto e bucha; na hélice, cada peça a mais usaria um bruto não baixado.
const canExceed = order => ['bruto', 'bucha'].includes(order.kind) && order.status === 'open';
// Última etapa da hélice: as aprovadas contam no estoque livre até o próximo Atualizar PCP, salvo se já lançadas no Tiny.
const lastHeliceStage = order => !order.kind && order.status === 'open' && !order.routing[order.completed_stage_count + 1];
function heliceExecutionForm(order, stage) {
  const waiting = order.status === 'waiting';
  const rework = canRework(order), gate = flowGate(order), receipt = isReceipt(order);
  return `<dialog id="op-execution-dialog" aria-labelledby="op-execution-title" aria-describedby="op-execution-context">
  <form id="op-execution" class="op-panel">
    <h2 id="op-execution-title" tabindex="-1" autofocus>${waiting ? 'Liberar lote em espera' : receipt ? 'Confirmar recebimento' : 'Registrar etapa'}</h2>
    <p id="op-execution-context" class="op-execution-context">
      <strong>${escapeHtml(stage.name)}</strong>
      <span>${escapeHtml(order.number)} · ${helicePieces(order.remaining_quantity)} peças</span>
    </p>
    <p>${waiting ? `Local de espera: ${escapeHtml(order.waiting_location)}` :
      receipt ? 'Confira o que chegou. Informe o que ainda não chegou ou veio com problema; o restante entra no estoque.' :
      `Se a etapa ainda não terminou, informe em ${gate ? `Ficam no ${gate.here}` : 'Continuam nesta etapa'} quantas peças faltam. Em espera é só para lote parado. As aprovadas são calculadas na hora.`}</p>
    ${gate ? '<p class="analysis-hint" id="op-flow-hint"></p>' : ''}
    ${!waiting && !receipt && ['bruto', 'bucha'].includes(order.kind) && !order.routing[order.completed_stage_count + 1] ? `<p class="analysis-hint">Esta é a última etapa: as peças aprovadas entram no estoque ${order.kind === 'bucha' ? 'da bucha (Finalizada)' : 'físico do bruto'}.</p>` : ''}
    ${!waiting && order.kind === 'bruto' && stage.code === 'PCP-01' ? '<p class="analysis-hint">A liga das peças aprovadas sai do estoque neste registro.</p>' : ''}
    ${!waiting && order.kind === 'bucha' && stage.code === 'BUC-01' ? '<p class="analysis-hint">O latão das peças aprovadas, em refugo e em retrabalho sai do estoque neste registro. As que continuam e as em espera baixam quando forem registradas.</p>' : ''}
    ${waiting ? '<p class="analysis-hint">O lote volta para esta mesma etapa ao ser liberado.</p>' : `<div class="op-fields${receipt || !rework ? ' op-fields--4' : ' op-fields--5'}">
      <label class="op-approved">${gate ? 'Vão para a ' + gate.next : receipt ? 'Entram no estoque' : 'Aprovadas'} · cálculo automático<input type="number" name="approved" value="${order.remaining_quantity}" readonly></label>
      ${!receipt ? `<label>${gate ? 'Ficam no ' + gate.here : 'Continuam nesta etapa'}<input type="number" name="held" min="0" max="${order.remaining_quantity}" step="1" value="0" required></label>` : ''}
      ${receipt ? `<label class="op-waiting">Ainda não chegaram<input type="number" name="held" min="0" max="${order.remaining_quantity}" step="1" value="0" required></label>` : ''}
      <label class="op-scrap">Refugo<input type="number" name="scrap" min="0" max="${order.remaining_quantity}" step="1" value="0" required></label>
      ${rework ? `<label class="op-waiting">Retrabalho<input type="number" name="rework" min="0" max="${order.remaining_quantity}" step="1" value="0" required></label>` : ''}
      ${receipt ? '' : `<label class="op-waiting">Em espera<input type="number" name="waiting" min="0" max="${order.remaining_quantity}" step="1" value="0" required></label>`}
    </div>${canExceed(order) ? `<label class="op-extra">Peças a mais que as ${helicePieces(order.remaining_quantity)} do lote<input type="number" name="extra" min="0" step="1" value="0" required></label>` : ''}
    ${gate ? '<label id="op-flow-reason" hidden>Motivo para enviar diferente do recomendado<input name="limitReason" maxlength="300"></label>' : ''}
    <label id="op-location" hidden>Local do estoque temporário<input name="location" maxlength="100"></label>
    <p class="analysis-hint" id="op-allocation" role="status"></p>`}
    ${lastHeliceStage(order) ? '<label class="check"><input type="checkbox" name="inTiny"> <span>O estoque do sistema já inclui estas peças (lançadas no Tiny antes do último Atualizar PCP)</span></label>' : ''}
    <label>Observação (opcional)<input name="notes" maxlength="500"></label>
    <p id="op-execution-status" role="status"></p>
    <div class="op-execution-actions">
      <button type="button" class="secondary" id="op-cancel-execution">Cancelar</button>
      <button type="submit">${waiting ? 'Confirmar liberação' : receipt ? 'Confirmar recebimento' : 'Confirmar registro'}</button>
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
  const gate = flowGate(order);
  let plan = null;
  if (gate) {
    const open = $('op-open-execution');
    open.disabled = true;
    request(`/api/catalog/orders/helices/${order.id}/flow`).then(result => {
      if (!form.isConnected) return;
      plan = result.plan;
      $('op-flow').textContent = $('op-flow-hint').textContent = flowAdvice(plan, gate);
      $('op-flow').classList.toggle('op-flow--hold', Boolean(plan) && !plan.send);
      if (plan) form.elements.namedItem('held').value = plan.hold;
      update();
    }).catch(error => { if (form.isConnected) $('op-flow').textContent = 'Envio para a ' + gate.next + ' não calculado: ' + error.message; })
      .finally(() => { open.disabled = false; });
  }
  cancel.onclick = () => dialog.close();
  dialog.oncancel = event => { if (busy) event.preventDefault(); };
  const counts = () => ['approved', 'scrap', 'waiting', 'rework', 'held'].map(key => form.elements.namedItem(key)?.valueAsNumber ?? 0);
  const update = () => {
    if (waiting) return;
    const [, scrap, pending, rework, held] = counts();
    const extra = form.elements.namedItem('extra')?.valueAsNumber ?? 0, counted = order.remaining_quantity + (extra > 0 ? extra : 0);
    const remainder = counted - scrap - pending - rework - held;
    for (const key of ['scrap', 'waiting', 'rework', 'held']) if (form.elements.namedItem(key)) form.elements.namedItem(key).max = counted;
    const whole = [scrap, pending, rework, held, extra].every(value => Number.isSafeInteger(value) && value >= 0) && remainder >= 0;
    const nothing = whole && held > 0 && held === counted, valid = whole && !nothing;
    form.elements.namedItem('approved').value = whole ? remainder : '';
    const reason = form.elements.namedItem('limitReason');
    let short = false;
    if (reason) {
      short = whole && !nothing && gate?.minLot && held > 0 && Math.min(held, counted - held) < gate.minLot;
      reason.required = (Boolean(plan) && whole && remainder > plan.send) || Boolean(short);
      $('op-flow-reason').hidden = !reason.required;
    }
    const location = form.elements.namedItem('location');
    $('op-location').hidden = !(pending > 0);
    location.required = pending > 0;
    button.disabled = !valid;
    const allocation = $('op-allocation');
    allocation.classList.toggle('op-scrap', !valid);
    allocation.textContent = nothing ? (isReceipt(order) ? 'Nenhuma peça chegou: não há o que confirmar agora.' : 'Todas as peças continuam nesta etapa: não há o que registrar agora.') : valid
      ? extra ? `${helicePieces(counted)} peças distribuídas: ${helicePieces(order.remaining_quantity)} do lote + ${helicePieces(extra)} a mais.` : `${helicePieces(counted)} peças distribuídas.${short ? ` Lote mínimo da pintura: ${gate.minLot} para ir e ${gate.minLot} para ficar.` : ''}`
      : `Informe quantidades inteiras. ${isReceipt(order) ? 'O que não chegou, refugo e retrabalho' : canRework(order) ? 'As que continuam, refugo, retrabalho e espera' : 'As que continuam, refugo e espera'}, somados, não podem exceder ${helicePieces(counted)} peças.`;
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
        const [approved, scrap, pending, rework, held] = counts(), extra = form.elements.namedItem('extra')?.valueAsNumber ?? 0;
        Object.assign(draft, { approved, scrap, waiting: pending, ...(rework ? { rework } : {}), ...(extra ? { extra } : {}), ...(held ? { held } : {}), ...(form.elements.namedItem('inTiny')?.checked ? { inTiny: true } : {}), ...(form.elements.namedItem('limitReason')?.required ? { limitReason: values.get('limitReason').trim() } : {}), location: values.get('location') });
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
      notify(waiting ? 'Lote liberado para produção.' : isReceipt(order) ? 'Recebimento registrado.' : 'Etapa registrada.');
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
