"use strict";
// Ordens de Produção → Buchas: quadro por etapa (Aguardando matéria-prima, Usinagem, Vulcanização, Aguardando recebimento, Estoque e Em retrabalho).
// Somente leitura; apontamentos na OP. Usa boardPieces/boardMonths do quadro de hélices e buMeters/buRequestId da análise de buchas.
let buchaOrdersView = 'board';

function buchaMaterialFlag(material) {
  const name = escapeHtml(material.sku ?? material.diameter), need = buMeters(material.need_m);
  const text = {
    DISPONIVEL: ['ok', 'Latão disponível', name + ' · ' + need],
    COMPRADO: ['info', 'Latão comprado, a chegar', name + ' · ' + need],
    COMPRAR: ['warn', material.missing_m ? 'Falta comprar ' + buMeters(material.missing_m) : 'Aguarda a compra da OP anterior', name + ' · usa ' + need],
    INFORMAR: ['warn', 'Informar estoque do latão', name + ' · usa ' + need]
  }[material.status];
  return '<span class="pb-material pb-material--' + text[0] + '"><strong>' + text[1] + '</strong> ' + text[2] + '</span>';
}

function buchaBoardCard(card) {
  const stock = card.kind === 'estoque';
  const [tone, label] = card.urgent ? ['danger', 'Urgente: não cobre a necessidade crítica das hélices']
    : card.stage_priority === null ? ['none', 'Sem consumo mensal'] : card.stage_priority < 1 ? ['warn', 'Menos de 1 mês de cobertura'] : ['calm', 'Cobertura de 1 mês ou mais'];
  const tag = stock ? 'div' : 'button';
  const coverage = card.stage_priority === null ? 'Sem consumo' : 'Cobertura ' + boardMonths(card.stage_priority) + ' m';
  const meta = stock ? '<span>' + coverage + '</span>' + (card.consumption ? '<span>Consumo ' + boardPieces(card.consumption) + '/mês</span>' : '')
    : '<span>' + escapeHtml(card.number) + '</span><span>' + coverage + '</span>' + (card.ahead ? '<span>' + boardPieces(card.ahead) + ' pç à frente</span>' : '');
  return '<' + tag + ' class="pb-card pb-' + tone + '"' + (stock ? '' : ' type="button" data-bucha-order="' + escapeHtml(card.id) + '" aria-label="Abrir ' + escapeHtml(card.number) + ' · ' + escapeHtml(card.sku) + '"') + ' title="' + escapeHtml(label) + '">'
    + '<span class="pb-rank" aria-label="Prioridade ' + card.stage_rank + '">' + card.stage_rank + '</span><span class="pb-body">'
    + '<span class="pb-line"><strong class="pb-sku">' + escapeHtml(card.sku) + '</strong><span class="pb-qty">' + boardPieces(card.pieces) + ' pç</span></span>'
    + '<span class="pb-desc">' + escapeHtml(card.description) + '</span><span class="pb-meta">' + meta + '</span><span class="sr-only">' + escapeHtml(label) + '</span>'
    + (card.stage === 'aguardando' ? (card.materials.map(buchaMaterialFlag).join('') || '<span class="pb-material pb-material--warn"><strong>Latão não cadastrado</strong> na planilha</span>') : '')
    + (card.stage === 'retrabalho' ? '<span class="pb-meta"><span>Depois: ' + escapeHtml(card.next_stage) + '</span></span>' : '')
    + (card.stage === 'recebimento' ? '<span class="pb-material pb-material--info"><strong>Confirmar recebimento</strong> para entrar no estoque</span>' : '')
    + (card.status === 'waiting' ? '<span class="pb-flag">Em espera' + (card.waiting_since ? ' · ' + HeliceTableView.stalled(card.waiting_since) : '') + (card.waiting_location ? ' · ' + escapeHtml(card.waiting_location) : '') + '</span>' : '')
    + '</span></' + tag + '>';
}

function buchaPurchasesMarkup(purchases) {
  return '<section class="pb-purchases" aria-label="Latão com ordem de compra em aberto"><h4>Latão comprado, a chegar <span>' + purchases.length + '</span></h4>'
    + (purchases.map(line => '<button type="button" class="pb-purchase" data-bucha-purchase aria-label="Abrir ordens de compra: ' + escapeHtml(line.number) + '">'
      + '<span class="pb-line"><strong class="pb-sku">' + escapeHtml(line.sku ?? '—') + '</strong><span class="pb-qty">' + buMeters(line.pending_m) + '</span></span>'
      + '<span class="pb-desc">' + escapeHtml(line.description) + '</span>'
      + '<span class="pb-meta"><span>' + escapeHtml(line.number) + '</span><span>' + escapeHtml(new Date(line.created_at).toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' })) + '</span>'
      + (line.status === 'partial' ? '<span>recebido em parte, de ' + buMeters(line.ordered_m) + '</span>' : '<span>' + escapeHtml(line.bar_note) + '</span>') + '</span>'
      + (line.buchas.length ? '<span class="pb-meta"><span>Para ' + escapeHtml(line.buchas.join(', ')) + '</span></span>' : '') + '</button>').join('') || '<p class="pb-empty">Nenhuma ordem de compra em aberto.</p>') + '</section>';
}

async function renderBuchaBoard() {
  const data = await request('/api/catalog/board/buchas');
  if (document.querySelector('nav button.active')?.dataset.page !== 'orders-buchas') return;
  installInfoTips();
  const host = $('content'), stage = key => data.stages.find(item => item.key === key);
  $('page-actions').innerHTML = '<button class="secondary" id="bb-list">Ver em lista</button><button class="secondary" id="bb-analysis">Analisar buchas</button><button class="secondary" id="bb-refresh">Atualizar</button>';
  $('bb-list').onclick = () => { buchaOrdersView = 'list'; render(); };
  $('bb-analysis').onclick = () => navigateErpPage('analysis-buchas');
  $('bb-refresh').onclick = () => render();
  if (!data.planilha) {
    host.innerHTML = '<div class="card op-panel"><strong>Carregue os dados das buchas da planilha.</strong><p class="analysis-hint">O quadro usa o consumo e o latão de cada bucha. Em Analisar buchas, use Mais ações → Carregar dados da planilha.</p></div>';
    return;
  }
  const running = ['aguardando', 'usinagem', 'vulcanizacao', 'recebimento', 'retrabalho'].map(stage);
  const urgent = new Set(running.flatMap(item => item.cards).filter(card => card.urgent).map(card => card.sku));
  const stat = (label, value) => '<div class="stock-stat"><small>' + label + '</small><strong>' + value + '</strong></div>';
  host.innerHTML = '<section class="pb-summary ba-summary" aria-label="Resumo das buchas">'
    + stat('Em produção', boardPieces(running.reduce((sum, item) => sum + item.pieces, 0)) + ' pç') + stat('Aguardando matéria-prima', boardPieces(stage('aguardando').pieces) + ' pç')
    + stat('Aguardando recebimento', boardPieces(stage('recebimento').pieces) + ' pç') + stat('Estoque', boardPieces(stage('estoque').pieces) + ' pç') + stat('Buchas urgentes em produção', urgent.size) + '</section>'
    + '<section class="query-toolbar pb-toolbar"><div class="query-top"><label>Buscar<input id="bb-search" type="search" placeholder="Bucha, descrição ou OP" autocomplete="off"></label><span id="bb-count" role="status" aria-live="polite"></span></div>'
    + '<p class="pb-legend"><span><span class="pb-dot pb-danger"></span>Urgente</span><span><span class="pb-dot pb-warn"></span>Menos de 1 mês</span><span><span class="pb-dot pb-calm"></span>Demais</span>'
    + infoIcon('O número é a posição na fila da etapa: primeiro as urgentes, depois a menor cobertura. A cobertura soma o estoque e as peças que já estão mais adiante, dividido pelo consumo mensal.', 'Prioridade') + '</p></section>'
    + (data.unmapped.length ? '<p class="card pb-warning">Fora do quadro (bucha inativa ou sem cadastro): ' + data.unmapped.map(order => escapeHtml(order.number + ' · ' + order.sku)).join(', ') + '.</p>' : '')
    + '<div class="pb-board" id="bb-board" role="region" aria-label="Quadro das buchas; role horizontalmente para ver todas as etapas" tabindex="0"></div>';
  const paint = () => {
    const needle = $('bb-search').value.trim().toLocaleLowerCase('pt-BR');
    let shown = 0;
    $('bb-board').innerHTML = data.stages.map((column, index) => {
      const cards = column.cards.filter(card => !needle || [card.sku, card.description, card.number].some(value => String(value ?? '').toLocaleLowerCase('pt-BR').includes(needle)));
      const stock = column.key === 'estoque', rework = column.key === 'retrabalho';
      if (!stock) shown += cards.length;
      return '<section class="pb-column' + (rework ? ' pb-column--rework' : '') + '" aria-label="' + escapeHtml(column.name) + '"><div class="pb-col-head"><span class="pb-stage">' + (rework ? '↺' : index + 1) + '</span><div><h3>' + escapeHtml(column.name) + '</h3>'
        + '<small>' + cards.length + (stock ? ' bucha' : ' lote') + (cards.length === 1 ? '' : 's') + ' · ' + boardPieces(cards.reduce((sum, card) => sum + card.pieces, 0)) + ' pç</small></div></div>'
        + '<div class="pb-cards">' + (column.key === 'aguardando' ? buchaPurchasesMarkup(data.purchases) + '<h4 class="pb-sub">OPs aguardando</h4>' : '') + (cards.map(buchaBoardCard).join('') || '<p class="pb-empty">Sem lotes</p>') + '</div></section>';
    }).join('');
    $('bb-count').textContent = shown + (shown === 1 ? ' lote em produção' : ' lotes em produção');
    host.querySelectorAll('[data-bucha-order]').forEach(button => { button.onclick = () => renderHeliceOrders(button.dataset.buchaOrder).catch(error => notify(error.message, true)); });
    host.querySelectorAll('[data-bucha-purchase]').forEach(button => { button.onclick = () => navigateErpPage('purchase-orders'); });
  };
  $('bb-search').oninput = paint;
  paint();
}

// Aguardando matéria-prima → Usinagem (tudo ou parte; o restante continua aguardando em outro lote).
function openBuchaStart(order) {
  const requestId = buRequestId();
  openModal('Iniciar usinagem · ' + order.number, 'BUCHAS', '<p><strong>' + escapeHtml(order.sku) + '</strong> — ' + escapeHtml(order.description) + '</p>'
    + '<label>Peças que vão para a usinagem<input name="quantity" type="number" min="1" max="' + order.remaining_quantity + '" step="1" required value="' + order.remaining_quantity + '"></label>'
    + '<p class="analysis-hint">Se for só uma parte, o restante continua aguardando matéria-prima em um lote separado. O latão sai do estoque quando a Usinagem for registrada.</p><label>Observação (opcional)<input name="notes" maxlength="500"></label>', async form => {
    const quantity = Number(form.get('quantity'));
    if (!Number.isSafeInteger(quantity) || quantity <= 0 || quantity > order.remaining_quantity) throw new Error('Informe de 1 a ' + buPieces(order.remaining_quantity) + ' peças.');
    await request('/api/catalog/orders/helices/' + order.id + '/execution', { method: 'POST', body: JSON.stringify({ action: 'start', requestId, version: order.version, quantity, notes: form.get('notes') }) });
  });
  $('modal-save').textContent = 'Iniciar usinagem';
  $('modal').addEventListener('close', () => { $('modal-save').textContent = 'Salvar'; }, { once: true });
}
function openBuchaHold(order) {
  const requestId = buRequestId();
  openModal('Voltar para aguardando matéria-prima', 'BUCHAS', '<p><strong>' + escapeHtml(order.number) + '</strong> · ' + escapeHtml(order.sku) + ' · ' + buPieces(order.remaining_quantity) + ' peças</p><p class="analysis-hint">Use quando a usinagem ainda não começou. Nada muda no estoque.</p><label>Observação (opcional)<input name="notes" maxlength="500"></label>', async form => {
    await request('/api/catalog/orders/helices/' + order.id + '/execution', { method: 'POST', body: JSON.stringify({ action: 'hold', requestId, version: order.version, notes: form.get('notes') }) });
  });
  $('modal-save').textContent = 'Confirmar';
  $('modal').addEventListener('close', () => { $('modal-save').textContent = 'Salvar'; }, { once: true });
}
