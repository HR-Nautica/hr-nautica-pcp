/* Usa o contrato central do catálogo; parâmetros só são confirmados no servidor. */
// Data das planilhas em uso: estoque e vendidos entram sempre juntos. Fica no ícone de "Vendidas".
async function showPcpPosition(soldTip) {
  const host = $('pcp-position');
  const show = (text, tone) => { if (host.isConnected) host.innerHTML = infoIcon(text + ' ' + soldTip, 'Hélices vendidas', tone); };
  show('', '');
  try {
    const { lastUpdate } = await request('/api/catalog/stock/last-update?scope=helices');
    if (!lastUpdate) show('Estoque e vendidos ainda não foram enviados: use Atualizar PCP.', 'warn');
    else show(`Estoque${lastUpdate.salesFileName ? ' e vendidos' : ''}: ${pcpPosition(lastUpdate)}, por ${lastUpdate.username}.`, '');
  } catch { show('Não foi possível consultar a data das planilhas.', 'warn'); }
}

const analysisChevron = "<svg class=\"analysis-chevron\" width=\"16\" height=\"16\" viewBox=\"0 0 16 16\" fill=\"none\" aria-hidden=\"true\" focusable=\"false\"><path d=\"m6 4 4 4-4 4\" stroke=\"currentColor\" stroke-width=\"1.6\" stroke-linecap=\"round\" stroke-linejoin=\"round\"/></svg>";

function analysisStructureMarkup(payload,quantity) {
  const amount=(value,unit)=>value==null?'<span class="bom-unknown">Não informado</span>':`<span class="${Number(value)<0?'bom-negative':''}">${quantity(value)} <small>${escapeHtml(unit||'')}</small></span>`;
  const source = item => {
    const name = item.stock_authority === 'tiny_import' ? 'Tiny' : 'ERP';
    return item.source_position_at ? `${name} · ${escapeHtml(heliceOrderDate(item.source_position_at))}` : name;
  };
  const routing=item=>`<div class="analysis-bom-actions"><button class="secondary" data-structure-product="${escapeHtml(item.id)}">Abrir ficha</button><details><summary>Roteiro cadastrado <span class="bom-count">${item.routing.length}</span></summary>${item.routing.length?`<ol>${item.routing.map(step=>`<li><span>${escapeHtml(step.code)}</span> ${escapeHtml(step.name)}</li>`).join('')}</ol>`:'<p>Nenhuma etapa cadastrada.</p>'}<small>Roteiro previsto; não indica execução de uma OP.</small></details></div>`;
  const root=payload.product;
  const nodes=items=>items.map(node=>`<details class="analysis-bom-node"><summary><span class="bom-item-name"><span class="bom-node-chevron">${analysisChevron}</span><span><strong>${escapeHtml(node.item.description)}</strong><small>${escapeHtml(node.item.primary_sku)}${node.item.status==='inactive'?' · Inativo':''}${node.children.length?` · ${node.children.length} subitens`:''}</small></span></span><span class="bom-qty"><small class="bom-mobile-label">Qtd. / pai</small>${node.quantity==null?'<span class="bom-unknown">Pendente</span>':amount(node.quantity,node.unit)}</span><span class="bom-physical"><small class="bom-mobile-label">Físico</small>${amount(node.item.physical_quantity,node.item.unit)}<small class="bom-source">${source(node.item)}</small></span><span class="bom-balance"><small class="bom-mobile-label">Após vendido</small>${amount(node.item.stock_one_quantity,node.item.unit)}</span></summary><div class="bom-node-detail">${routing(node.item)}${heliceOrderSummary(node.item.open_orders)}${node.children.length?`<div class="analysis-bom-children">${nodes(node.children)}</div>`:''}</div></details>`).join('');
  const stockSource = source(root);
  const orderCount = root.open_orders.length;
  const materialCount = payload.bomTree.length;
  return `<div class="analysis-expansion-content">
    <section class="bom-overview" aria-label="Resumo da hélice">
      <div class="bom-detail-heading">
        <div><span class="bom-eyebrow">${escapeHtml(root.primary_sku)} · Hélice usinada</span>
        <h3>${escapeHtml(root.description || root.primary_sku)}</h3></div>
      </div>
      <div class="bom-root-summary">
        <div><small>Estoque físico <span class="bom-source-inline">${stockSource}</span></small><strong>${amount(root.physical_quantity,root.unit)}</strong></div>
        <div><small>Saldo após vendido</small><strong>${amount(root.stock_one_quantity,root.unit)}</strong></div>
        <div><small>Entradas em produção</small><strong>${root.incoming_quantity==null?'—':amount(root.incoming_quantity,root.unit)}</strong></div>
        <div><small>Ordens abertas</small><strong>${orderCount}</strong></div>
      </div>
      ${routing(root)}
      ${orderCount ? heliceOrderSummary(root.open_orders) : ''}
    </section>
    <section class="bom-materials" aria-label="Lista de materiais">
      <div class="bom-section-heading">
        <h3>Lista de materiais <span class="bom-count">${materialCount}</span></h3>
        <span>Quantidades por unidade do pai</span>
      </div>
      ${materialCount ? `<div class="bom-comparison-head" aria-hidden="true">
        <span>Componente</span><span>Qtd. por unidade</span><span>Estoque físico</span><span>Saldo após vendido</span>
      </div>${nodes(payload.bomTree)}` : '<p class="bom-empty-materials">Nenhum componente vinculado à BOM.</p>'}
      <p class="bom-detail-note">Saldo após vendido considera a diferença entre o estoque físico e o vendido, antes das reservas.</p>
    </section>
  </div>`;
}

const coverageFields = [
  { name: 'targetMonths', label: 'Meta de estoque', unit: 'meses', max: 120, help: 'Define a cobertura desejada, as cores e o cálculo de Entrar estoque.' },
  { name: 'averageFactor', label: 'Fator da média', unit: '×', max: 100, help: 'Multiplica a média mensal de venda.' },
  { name: 'productionMonths', label: 'Horizonte de produção', unit: 'meses', max: 120, help: 'Total de meses, somando estoque e produção, usado para sugerir a quantidade da OP. Hélices com média abaixo de 50 pç/mês usam no mínimo 5 meses.' }
];
const coverageNumber = value => Number(value).toLocaleString('pt-BR', { maximumFractionDigits: 20 });

function openCoverageParameters(data) {
  openModal('Parâmetros de cálculo', 'ANÁLISE DE HÉLICES', '<div class="coverage-fields">' + coverageFields.map(({ name, label, unit, max, help }) =>
    '<label for="coverage-' + name + '"><span>' + label + ' (' + unit + ')' + infoIcon(help, label) + '</span><input id="coverage-' + name + '" name="' + name + '" type="number" min="0.01" max="' + max + '" step="any" required value="' + data.parameters[name] + '"></label>').join('')
    + '</div>', async form => {
    if (!$('modal-form').reportValidity()) throw new Error('Confira os valores informados.');
    const parameters = Object.fromEntries(coverageFields.map(({ name }) => [name, Number(form.get(name))]));
    await request('/api/catalog/analysis/helices/parameters', { method: 'PUT', body: JSON.stringify({ parameters, version: data.version }) });
  });
}

// Fonte da média de venda: planilha (aba Cobertura) enquanto o Tiny está desatualizado, ou Tiny.
function averageSourceTip(setting) {
  const date = value => value ? new Date(value.length === 10 ? value + 'T12:00:00' : value).toLocaleDateString('pt-BR') : '';
  const chosen = setting.changedBy ? ' Escolhida por ' + setting.changedBy + ' em ' + date(setting.changedAt) + '.' : '';
  const month = value => salesMonth(value);
  return (setting.source === 'vendas'
    ? 'Vendas de ' + month(setting.vendas.window[0]) + ' a ' + month(setting.vendas.window.at(-1)) + ', planilha ' + setting.vendas.fileName + '.' + (setting.vendas.rush.length ? ' A compra antecipada de ' + setting.vendas.rush.map(month).join(' e ') + ' foi dividida com os 2 meses seguintes.' : '') + (setting.reviewAt ? ' Revisar em ' + date(setting.reviewAt) + '.' : '')
    : setting.source === 'planilha'
    ? 'Média da planilha' + (setting.planilha ? ' ' + setting.planilha.fileName : '') + '; hélice fora dela usa a do Tiny.' + (setting.reviewAt ? ' Revisar em ' + date(setting.reviewAt) + '.' : '')
    : 'Última média importada do Tiny, que não é mais atualizada.') + chosen + ' Vale para Hélices, Quadro, Brutos e Buchas' + (setting.source === 'vendas' ? ', e também para Suprimentos, Materiais e Diretoria.' : '.');
}

async function renderHeliceAnalysis() {
  // Sem a previsão a análise continua funcionando.
  const [data, forecast] = await Promise.all([request('/api/catalog/analysis/helices'), request('/api/catalog/board/forecast').catch(() => null)]);
  if (document.querySelector('nav button.active')?.dataset.page !== 'analysis-helice') return;
  installInfoTips();
  const totals = HeliceTableView.totals(data.items), source = data.averageSource;
  $('page-actions').innerHTML = '<button id="helice-batch">Colocar OP' + (totals.toOpen ? ' (' + totals.toOpen + ')' : '') + '</button><button class="secondary" id="analysis-sync">Atualizar PCP</button><details class="ba-menu"><summary class="secondary">Mais ações</summary><div role="menu">'
    + '<button type="button" role="menuitem" id="helice-sales">Enviar vendas mês a mês</button><button type="button" role="menuitem" id="helice-parameters">Parâmetros de cálculo</button><button type="button" role="menuitem" id="helice-reload">Recarregar análise</button></div></details>';
  const menu = $('page-actions').querySelector('.ba-menu');
  menu.querySelectorAll('button').forEach(button => button.addEventListener('click', () => { menu.open = false; }));
  $('helice-batch').onclick = () => renderHeliceBatch();
  $('analysis-sync').onclick = () => openPcpUpdate();
  $('helice-sales').onclick = () => renderSalesImport();
  $('helice-parameters').onclick = () => openCoverageParameters(data);
  $('helice-reload').onclick = () => render();
  const months = value => coverageNumber(value) + (value < 2 ? ' mês' : ' meses');
  const goal = months(data.parameters.targetMonths);
  // Giro baixo repõe por mais meses (server/stage-flow.js); o servidor informa o horizonte de cada hélice.
  const horizon = heliceHorizon(data);
  // Título curto na tabela; a explicação completa fica no ícone ao lado.
  const labels = [
    ['Prio.', 'general_priority', 'Prioridade geral: menor Prio2 primeiro; empate pelo SKU.'],
    ['Produto', 'description'], ['SKU', 'primary_sku'], ['Bruto', 'raw_code', 'Código do bruto usado pela hélice (BOM).'],
    ['Em produção', 'incoming_quantity', 'Entradas previstas: saldo das OPs de hélice em aberto, com os lotes em espera.'],
    ['Localização', 'location', 'Etapa mais adiantada em que há peças desta hélice nas OPs em aberto.'],
    ['Entrada prevista', 'entry_forecast', forecastTip],
    ['Vendido', 'expected_outgoing_quantity', 'Saídas previstas: peças vendidas da planilha de vendas.'],
    ['Estoque físico', 'physical_quantity', 'Saldo físico da planilha do Tiny.'],
    ['Estoque 1', 'stock_one_quantity', 'Estoque físico − vendido + hélices finalizadas que ainda não entraram no Tiny.'],
    ['Estoque virtual', 'virtual_quantity', 'Estoque 1 + em produção.'],
    ['Máx. histórico', 'period_outgoing_quantity', 'Saídas do período (máximo histórico). Último valor importado do Tiny; não é mais atualizado.'],
    ['Média mensal', 'monthly_average', 'Média de venda × fator da média (' + coverageNumber(data.parameters.averageFactor) + ').'],
    ['Prio2', 'prio2', 'Estoque 1 negativo: −1 menos a falta ÷ 100 (maior falta primeiro). Média menor que 2: 5. Demais: Estoque 1 ÷ média, com uma casa. Descrição com “max.”: 0.'],
    ['Cobertura', 'coverage_months', 'Estoque virtual ÷ média mensal, em meses. Média zero: 6, conforme a planilha.'],
    ['Colocar OP', 'suggested_op', 'Sugestão: média × ' + horizon + ' − estoque virtual, arredondada para cima em dezenas. Para abrir, use o botão Colocar OP no topo.'],
    ['Entrar estoque', 'target_stock_quantity', 'Média × ' + goal + ' − Estoque 1; nunca menor que zero.']
  ];
  const params = new URLSearchParams(location.search);
  let visible = HeliceTableView.visibleColumns(labels.map(([,key])=>key),params.get('helice_columns'));
  let statusFilter='all';
  const urgent=new Set(data.items.filter(HeliceTableView.needsUrgentOrder).map(item=>item.id));
  const stalledLots=new Map(data.items.map(item=>[item.id,HeliceTableView.stalledShortage(item)]));
  const places=new Map(data.items.map(item=>[item.id,HeliceTableView.location(item)]));
  const entries=new Map(data.items.map(item=>[item.id,forecastSummary(item.open_orders??[],forecast?.orders)]));
  const statuses=new Map(data.items.map(item=>[item.id,HeliceTableView.stockStatus(item,data.parameters.targetMonths)]));
  const expanded=new Set(),structures=new Map();
  const persistColumns=()=>{const url=new URL(location.href);url.searchParams.set('helice_columns',visible.join(','));history.replaceState(null,'',url);};
  let sort = params.get('helice_sort') || 'general_priority', descending = params.get('helice_desc') === '1';
  if (!labels.some(([, key]) => key === sort)) sort = 'general_priority';
  const quantity = value => value === null || value === undefined ? 'Não informado' : Number(value).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  for (const item of data.items) item.raw_code = [...new Set(item.raw_products.map(raw => raw.sku))].join(' / ');
  const productionTip = 'Peças nas OPs de hélice em aberto: a mesma soma da coluna Em produção.' + (totals.waiting ? ' Inclui ' + brutoPieces(totals.waiting) + ' pç em espera.' : '');
  const soldTip = 'Soma das peças vendidas da planilha de vendas.' + (totals.withoutSold ? ' ' + totals.withoutSold + ' hélice(s) sem essa informação ficam fora da soma.' : '');
  const entryTip = 'Soma da coluna Entrar estoque: em cada hélice, média × ' + goal + ' − Estoque 1 (físico − vendido), nunca menor que zero. Não desconta o que já está em produção.' + (totals.withoutEntry ? ' ' + totals.withoutEntry + ' hélice(s) sem média ou saldo ficam fora da soma.' : '');
  const suggestedTip = 'Soma da coluna Colocar OP em ' + totals.toOpen + ' hélice(s): média × ' + horizon + ' − estoque virtual, em dezenas. Já desconta o que está em produção.' + (totals.withoutSuggested ? ' ' + totals.withoutSuggested + ' hélice(s) sem média ou saldo ficam fora da soma.' : '');
  $('content').innerHTML = '<section class="pb-summary ba-summary helice-summary" aria-label="Resumo das hélices">'
    + '<div class="stock-stat"><small>Hélices em produção ' + infoIcon(productionTip, 'Hélices em produção') + '</small><strong id="helice-total-production">' + brutoPieces(totals.production) + ' pç</strong></div>'
    + '<div class="stock-stat"><small>Hélices vendidas <span id="pcp-position"></span></small><strong id="helice-total-sold">' + brutoPieces(totals.sold) + (totals.sold === null ? '' : ' pç') + '</strong></div>'
    + '<div class="stock-stat"><small>Entrar estoque para ' + goal + ' ' + infoIcon(entryTip, 'Entrar estoque') + '</small><strong id="helice-total-entry">' + (totals.entry === null ? '—' : brutoPieces(Math.round(totals.entry)) + ' pç') + '</strong></div>'
    + '<div class="stock-stat"><small>Colocar OP ' + infoIcon(suggestedTip, 'Colocar OP') + '</small><strong id="helice-total-suggested">' + brutoPieces(totals.suggested) + (totals.suggested === null ? '' : ' pç') + '</strong></div></section>'
    + (source.overdue ? '<section class="card pb-warning average-due" role="status"><span><strong>Média de venda sem revisão há mais de 3 meses.</strong> Sugestões e prioridades usam a planilha ' + escapeHtml(source[source.source].fileName) + ', carregada em ' + new Date(source[source.source].importedAt).toLocaleDateString('pt-BR') + '.</span><button type="button" id="average-reload">Atualizar médias</button><button type="button" class="secondary" id="average-keep">Continuam valendo</button></section>' : '')
    + (urgent.size ? '<section class="helice-urgent" role="status"><strong>Gerar OP urgente: ' + urgent.size + (urgent.size === 1 ? ' hélice' : ' hélices') + '</strong>' + infoIcon('Menos de ' + HeliceTableView.leadMonths + ' mês em estoque (físico − vendido) e nenhuma peça em produção. A hélice leva cerca de 1 mês para entrar no estoque. São as primeiras da tela Colocar OP; as outras sugestões de lá já têm peças em produção ou 1 mês ou mais em estoque.', 'OP urgente') + '<button type="button" class="secondary" id="helice-urgent-view" aria-pressed="false">Ver hélices</button></section>' : '')
    + '<section class="query-toolbar ba-toolbar helice-toolbar"><div class="ba-bar"><label class="ba-search">Buscar<input id="helice-search" type="search" placeholder="Produto, SKU ou bruto" autocomplete="off"></label>'
    + '<div class="helice-average"><label>Média de venda<select id="average-source">' + (source.vendas ? '<option value="vendas"' + (source.source === 'vendas' ? ' selected' : '') + '>Vendas mês a mês</option>' : '') + '<option value="planilha"' + (source.source === 'planilha' ? ' selected' : '') + '>Planilha</option><option value="tiny"' + (source.source === 'tiny' ? ' selected' : '') + '>Tiny</option></select></label>' + infoIcon(averageSourceTip(source), 'Média de venda') + '</div>'
    + '<details class="analysis-columns"><summary>Colunas <span id="analysis-column-count"></span></summary><div class="analysis-column-panel"><div class="analysis-view-presets"><button type="button" class="secondary" id="analysis-essential">Essenciais</button><button type="button" class="secondary" id="analysis-all">Todas</button></div>'
    + '<div class="analysis-column-options">' + labels.map(([label, key]) => '<label><input type="checkbox" data-column="' + key + '" ' + (visible.includes(key) ? 'checked' : '') + ' ' + (['general_priority', 'description'].includes(key) ? 'disabled' : '') + '><span>' + escapeHtml(label) + '</span></label>').join('') + '</div></div></details>'
    + '<span class="ba-count" id="helice-count" role="status" aria-live="polite"></span><span class="ba-status" id="average-source-status" role="status" aria-live="polite"></span></div></section>'
    + '<section class="helice-filters" aria-label="Situação do estoque"><div class="analysis-status-filters" id="analysis-status-filters"></div>'
    + infoIcon('A cor usa Estoque 1 (físico − vendido) ÷ média, sem contar OP em aberto. Vermelho: vendido acima do estoque. Laranja: abaixo de ' + goal + '. Verde: ' + goal + ' ou mais. Cinza: sem venda média ou sem dados.', 'Cores') + '<button type="button" class="secondary helice-idle" id="helice-idle">Paradas</button></section>'
    + '<div class="card table-wrap helice-analysis-wrap" tabindex="0" role="region" aria-label="Análise de Hélices; role horizontalmente para ver todas as colunas"><table class="stock-table helice-analysis-table"><thead><tr></tr></thead><tbody></tbody></table></div>';
  showPcpPosition(soldTip);
  const table = $('content').querySelector('.helice-analysis-table'), tools = $('content').querySelector('.analysis-columns');
  const widths={general_priority:112,description:310,primary_sku:160,raw_code:155,location:170,entry_forecast:160,period_outgoing_quantity:165,target_stock_quantity:160,coverage_months:145};
  const renderFilters=()=>{
    if($('helice-urgent-view')){const on=statusFilter==='urgent';$('helice-urgent-view').textContent=on?'Ver todas':'Ver hélices';$('helice-urgent-view').setAttribute('aria-pressed',String(on));}
    const groups=[['all','Todas'],['missing','Em falta','danger'],['low',`Abaixo de ${goal}`,'warning'],['covered',`${goal} ou mais`,'success'],['no-demand','Sem venda média'],['unknown','Sem informação']].filter(([key])=>key!=='unknown'||statusFilter===key||data.items.some(item=>statuses.get(item.id).key===key));
    $('analysis-status-filters').innerHTML=groups.map(([key,label,tone])=>`<button type="button" class="analysis-filter ${tone?`analysis-legend analysis-legend--${tone}`:''} ${key===statusFilter?'is-selected':''}" data-stock-status="${key}" aria-pressed="${key===statusFilter}">${label}<span>${key==='all'?data.items.length:data.items.filter(item=>statuses.get(item.id).key===key).length}</span></button>`).join('');
    $('analysis-status-filters').querySelectorAll('[data-stock-status]').forEach(button=>button.onclick=()=>{statusFilter=button.dataset.stockStatus;renderFilters();refresh();$('analysis-status-filters').querySelector(`[data-stock-status="${statusFilter}"]`).focus();});
  };
  const refresh = () => {
    if(!visible.includes(sort)){sort='general_priority';descending=false;}
    const normalize = CatalogQuery.normalize, query = normalize($('helice-search').value);
    const items = data.items.filter(item => (statusFilter==='all'||(statusFilter==='urgent'?urgent.has(item.id):statuses.get(item.id).key===statusFilter))&&(!query || [item.description, item.primary_sku, item.raw_code].some(value => normalize(value).includes(query))));
    const textFields = ['description', 'primary_sku', 'raw_code', 'entry_forecast'];
    items.sort((a, b) => {
      const value = item => sort === 'location' ? places.get(item.id).step : sort === 'entry_forecast' ? entries.get(item.id).date : item[sort];
      const av = value(a), bv = value(b), missing = v => v === null || v === undefined || v === '';
      if (missing(av) !== missing(bv)) return missing(av) ? 1 : -1;
      const compared = textFields.includes(sort) ? String(av ?? '').localeCompare(String(bv ?? ''), 'pt-BR') : Number(av ?? 0) - Number(bv ?? 0);
      return (descending ? -compared : compared) || a.primary_sku.localeCompare(b.primary_sku, 'pt-BR');
    });
    $('helice-count').textContent = `${items.length} de ${data.items.length}`;
    const columns=labels.filter(([,key])=>visible.includes(key));
    $('analysis-column-count').textContent=`(${columns.length}/${labels.length})`;
    table.style.width=(columns.reduce((sum,[,key])=>sum+(widths[key]||132),0))+'px';table.style.minWidth='100%';
    table.querySelector('thead tr').innerHTML = columns.map(([label, key, tip]) => `<th data-column-key="${key}" class="${['general_priority','description','primary_sku','raw_code','location','entry_forecast'].includes(key)?'':'stock-number'}" style="width:${widths[key]||132}px" aria-sort="${sort === key ? (descending ? 'descending' : 'ascending') : 'none'}"><span class="ba-th"><button class="stock-sort" data-analysis-sort="${key}" aria-label="Ordenar por ${escapeHtml(label)}"><span>${escapeHtml(label)}</span><span aria-hidden="true">${sort === key ? (descending ? '↓' : '↑') : '↕'}</span></button>${infoIcon(tip, label)}</span></th>`).join('');
    table.querySelector('tbody').innerHTML = items.map(item => `<tr class="analysis-row analysis-row--${statuses.get(item.id).tone}">${columns.map(([, key]) => {
      const place=places.get(item.id),entry=entries.get(item.id),placeDetail=[place.others?place.detail:'',entry.date?'Entrada prevista: '+entry.detail:''].filter(Boolean).join(' — ');
      if (key === 'general_priority') return `<td data-column-key="general_priority"><div class="analysis-priority-cell"><button type="button" class="analysis-expand" data-expand-product="${item.id}" aria-expanded="${expanded.has(item.id)}" aria-controls="structure-${item.id}" aria-label="${expanded.has(item.id)?'Recolher':'Expandir'} BOM de ${escapeHtml(item.primary_sku)}">${analysisChevron}</button><span class="analysis-rank">${item.general_priority??'—'}</span></div></td>`;
      if (key === 'description') return `<td class="analysis-product" data-column-key="description"><div class="analysis-product-title"><button class="analysis-product-link" data-analysis-product="${item.id}">${escapeHtml(item.description)}</button></div><div class="analysis-product-meta">${!visible.includes('primary_sku')?`<span class="analysis-sku">${escapeHtml(item.primary_sku)}</span>`:''}<span class="analysis-stock-state analysis-stock-state--${statuses.get(item.id).tone}">${statuses.get(item.id).label}</span>${urgent.has(item.id)?'<span class="helice-urgent-tag">Gerar OP urgente</span>':stalledLots.get(item.id)?`<span class="helice-urgent-tag">${stalledLots.get(item.id)}</span>`:''}${place.name?`<span class="analysis-production-hint"${placeDetail?` tabindex="0" data-tip="${escapeHtml(placeDetail)}"`:''}>${brutoPieces(place.pieces)} pç em ${escapeHtml(place.name)}${place.others?` e mais ${place.others} ${place.others===1?'etapa':'etapas'}`:''}${entry.date?' · entra '+forecastDay(entry.date):''}</span>`:''}${entry.missing?`<small class="hb-short">${buchaShortage(entry.missing)}</small>`:''}</div></td>`;
      if (key === 'location') return `<td data-column-key="location"${place.others?` title="${escapeHtml(place.detail)}"`:''}>${escapeHtml(place.name ?? '—')}</td>`;
      if (key === 'entry_forecast') return `<td data-column-key="entry_forecast"${entry.detail?` title="${escapeHtml(entry.detail)}"`:''}>${entry.date?forecastDay(entry.date):'—'}${entry.missing?`<small class="hb-short">${buchaShortage(entry.missing)}</small>`:''}</td>`;
      if (key === 'primary_sku' || key === 'raw_code') return `<td>${escapeHtml(item[key] || 'Não vinculado')}</td>`;
      if (key === 'incoming_quantity' && item[key] == null) return '<td class="stock-number"></td>';
      return `<td data-column-key="${key}" class="stock-number ${['physical_quantity','stock_one_quantity','virtual_quantity'].includes(key)&&item[key]!=null&&Number(item[key])<0?'analysis-negative':''} ${item[key] == null ? 'is-unknown' : ''}">${key === 'general_priority' ? (item[key] ?? '—') : quantity(item[key])}${key === 'stock_one_quantity' && item.awaiting_tiny_quantity > 0 ? `<small class="analysis-awaiting">com ${brutoPieces(item.awaiting_tiny_quantity)} finalizadas</small>` : ''}</td>`;
    }).join('')}</tr>${expanded.has(item.id)?`<tr class="analysis-expansion-row"><td colspan="${columns.length}"><div id="structure-${item.id}" data-structure-host="${item.id}" aria-live="polite">${structures.get(item.id)?.error?`<div class="analysis-structure-error" role="alert">${escapeHtml(structures.get(item.id).error)} <button class="secondary" data-retry-structure="${item.id}">Tentar novamente</button></div>`:structures.get(item.id)?.data?analysisStructureMarkup(structures.get(item.id).data,quantity):'<p role="status">Consultando BOM e estoque dos itens…</p>'}</div></td></tr>`:''}`).join('') || `<tr><td colspan="${columns.length}" class="empty">Nenhuma hélice corresponde à busca e à situação selecionadas.</td></tr>`;
    table.querySelectorAll('[data-analysis-sort]').forEach(button => button.onclick = () => {
      const key = button.dataset.analysisSort; descending = sort === key ? !descending : false; sort = key;
      const url = new URL(location.href); url.searchParams.set('helice_sort', sort); url.searchParams.set('helice_desc', descending ? '1' : '0'); history.replaceState(null, '', url);
      refresh(); table.querySelector(`[data-analysis-sort="${key}"]`).focus();
    });
    table.querySelectorAll('[data-analysis-product]').forEach(button => button.onclick = () => showProductDetail(button.dataset.analysisProduct));
    const loadStructure=async id=>{
      structures.set(id,{loading:true});refresh();
      try{const result=await request(`/api/catalog/analysis/helices/${id}/structure`);structures.set(id,{data:result});}
      catch(error){structures.set(id,{error:error.message});}
      if(table.isConnected){const focused=document.activeElement?.dataset.expandProduct;refresh();if(focused)table.querySelector(`[data-expand-product="${focused}"]`)?.focus();}
    };
    table.querySelectorAll('[data-expand-product]').forEach(button=>button.onclick=()=>{
      const id=button.dataset.expandProduct;if(expanded.has(id)){expanded.delete(id);refresh();}else{expanded.add(id);if(!structures.has(id))loadStructure(id);else refresh();}
      table.querySelector(`[data-expand-product="${id}"]`)?.focus();
    });
    table.querySelectorAll('[data-retry-structure]').forEach(button=>button.onclick=()=>loadStructure(button.dataset.retryStructure));
    table.querySelectorAll('[data-structure-product]').forEach(button=>button.onclick=()=>showProductDetail(button.dataset.structureProduct));
    table.querySelectorAll('[data-structure-order]').forEach(button=>button.onclick=()=>navigateErpPage('orders-helices', button.dataset.structureOrder));
  };
  $('helice-idle').onclick = () => renderIdleHelices();
  if($('helice-urgent-view'))$('helice-urgent-view').onclick=()=>{statusFilter=statusFilter==='urgent'?'all':'urgent';renderFilters();refresh();};
  $('helice-search').oninput = refresh;
  tools.querySelectorAll('[data-column]').forEach(input=>input.onchange=()=>{visible=HeliceTableView.visibleColumns(labels.map(([,key])=>key),[...tools.querySelectorAll('[data-column]:checked')].map(control=>control.dataset.column).join(','));persistColumns();refresh();});
  const setView=keys=>{visible=HeliceTableView.visibleColumns(labels.map(([,key])=>key),keys.join(','));tools.querySelectorAll('[data-column]').forEach(input=>input.checked=visible.includes(input.dataset.column));persistColumns();refresh();};
  $('analysis-essential').onclick=()=>setView(HeliceTableView.essential);$('analysis-all').onclick=()=>setView(labels.map(([,key])=>key));
  if ($('average-reload')) {
    $('average-reload').onclick = async () => { if (source.source === 'vendas') { renderSalesImport(); return; } await navigateErpPage('analysis-brutos'); renderBrutoPlanilha(); };
    $('average-keep').onclick = async event => {
      event.currentTarget.disabled = true;
      try { await request('/api/catalog/analysis/helices/average-source', { method: 'PUT', body: JSON.stringify({ source: source.source, version: source.version }) }); await render(); notify('Médias confirmadas por mais 3 meses.'); }
      catch (error) { if ($('average-keep')) $('average-keep').disabled = false; notify(error.message, true); }
    };
  }
  $('average-source').onchange = async event => {
    const select = event.currentTarget, next = select.value;
    select.disabled = true;
    $('average-source-status').textContent = 'Salvando…';
    try {
      await request('/api/catalog/analysis/helices/average-source', { method: 'PUT', body: JSON.stringify({ source: next, version: source.version }) });
      await render();
      notify('Média de venda: ' + { vendas: 'vendas mês a mês', planilha: 'planilha', tiny: 'Tiny' }[next] + '.');
    } catch (error) { select.value = source.source; select.disabled = false; $('average-source-status').textContent = error.message; }
  };
  renderFilters();refresh();
}
