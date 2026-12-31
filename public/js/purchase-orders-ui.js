"use strict";
// Ordens de compra dos brutos de fornecedor (NR): gerar a partir da Análise de Brutos, exportar em Excel e receber.

const poPieces = value => value === null || value === undefined ? '—' : Number(value).toLocaleString('pt-BR', { maximumFractionDigits: 1 });
const poMonths = value => value === null || value === undefined ? 'sem média' : Number(value).toLocaleString('pt-BR', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const poStatuses = { open: 'Aberta', partial: 'Recebida em parte', received: 'Recebida', closed: 'Encerrada com saldo', cancelled: 'Cancelada' };
const poRequestId = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('');

async function downloadPurchaseOrder(order) {
  const response = await fetch(`/api/catalog/purchase-orders/${order.id}/export`);
  if (!response.ok) throw new Error('Não foi possível gerar o Excel da ordem de compra.');
  const url = URL.createObjectURL(await response.blob());
  const link = document.createElement('a');
  link.href = url;
  link.download = `${order.number}-${order.supplier.name}.xlsx`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// Uma planilha só com todos os itens pendentes das OCs em aberto do fornecedor.
async function downloadOpenPurchaseOrders(supplier = 'Brandex') {
  const response = await fetch('/api/catalog/purchase-orders/open/export?supplier=' + encodeURIComponent(supplier));
  if (!response.ok) {
    const data = await response.json().catch(() => ({}));
    throw new Error(data.error || 'Não foi possível gerar a lista de OCs em aberto.');
  }
  const name = /filename="?([^";]+)"?/.exec(response.headers.get('Content-Disposition') || '')?.[1] || `OCs-em-aberto-${supplier}.xlsx`;
  const url = URL.createObjectURL(await response.blob());
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// Uma OC com vários NR: mostra a sugestão e o responsável preenche a quantidade de cada item.
// Aberta pelo topo da Análise de Brutos e por Ordens de Compra; só entra na OC o item com quantidade.
async function renderPurchaseOrderCreate() {
  const host = $('content');
  installInfoTips();
  $('page-actions').innerHTML = '<button class="secondary" id="po-back">Voltar</button>';
  $('po-back').onclick = () => render();
  host.innerHTML = '<section class="sync-shell po-create"><p id="pb-status" role="status" aria-live="polite">Calculando o que comprar…</p><div id="pb-preview"></div></section>';
  const panel = $('pb-preview');
  let status = $('pb-status'), data;
  try { data = await request('/api/catalog/purchase-orders/suggestion'); }
  catch (error) { status.textContent = error.message; return; }
  if (!host.contains(panel)) return;
  const requestId = poRequestId(), byId = new Map([...data.lines, ...data.others].map(line => [line.product_id, line]));
  const rowMarkup = line => `<tr>
    <td class="ba-name"><strong>${escapeHtml(line.sku)}</strong>${infoIcon(line.used_by.length ? 'Hélices: ' + line.used_by.join(', ') : 'Sem hélice vinculada.', 'Hélices que usam ' + line.sku)}</td>
    <td class="stock-number">${poPieces(line.stock)}</td><td class="stock-number">${poPieces(line.on_order)}</td><td class="stock-number">${poPieces(line.monthly)}</td>
    <td class="stock-number">${poMonths(line.coverage)}</td><td class="stock-number"><strong>${line.suggested_quantity > 0 ? poPieces(line.suggested_quantity) : '—'}</strong></td>
    <td class="stock-number"><input class="po-qty" type="number" min="0" step="1" inputmode="numeric" data-product="${escapeHtml(line.product_id)}" aria-label="Quantidade na OC de ${escapeHtml(line.sku)}"></td>
    <td class="po-covers" data-covers="${escapeHtml(line.product_id)}"></td></tr>`;
  const canCreate = data.lines.length || data.others.length;
  status.textContent = '';
  panel.innerHTML = `<div class="sync-review-head"><div><h3>Nova ordem de compra · ${escapeHtml(data.supplier.name)}</h3>
      <p>Preencha a quantidade de cada item. Todos os preenchidos vão na mesma OC; item em branco fica de fora.${data.supplier.registered ? '' : ` O fornecedor ${escapeHtml(data.supplier.name)} será cadastrado ao gerar a OC.`}</p></div>
      ${data.lines.length ? '<button type="button" class="secondary" id="po-fill">Usar todas as sugestões</button>' : ''}</div>
    ${canCreate ? `<div class="card table-wrap ba-table-wrap"><table class="ba-table"><thead><tr><th>Bruto</th><th class="stock-number">Estoque</th><th class="stock-number">Em pedido</th><th class="stock-number">Média mensal</th><th class="stock-number">Cobertura</th>
        <th class="stock-number"><span class="ba-th">Sugestão${infoIcon('Média das hélices abaixo de 2 meses de cobertura (1 mês no fornecedor + 1 mês de produção interna) × ' + poMonths(data.targetMonths) + ' meses − estoque − em pedido.', 'Sugestão')}</span></th><th class="stock-number">Quantidade na OC</th><th>Esta compra cobre</th></tr></thead>
      <tbody id="po-create-rows">${data.lines.map(rowMarkup).join('') || '<tr id="po-no-lines"><td colspan="8">Nenhum NR com sugestão de compra agora. Você pode incluir um item abaixo.</td></tr>'}</tbody></table></div>
    ${data.others.length ? `<div class="po-add"><label>Incluir outro NR (sem sugestão)<select id="po-add"><option value="">Escolha um item…</option>${data.others.map(line => `<option value="${escapeHtml(line.product_id)}">${escapeHtml(line.sku)}</option>`).join('')}</select></label></div>` : ''}`
      : '<p class="card op-panel">Nenhum bruto de fornecedor (NR) disponível para compra.</p>'}
    ${data.blocked.length ? `<details class="card sync-group" open><summary><span>Precisam de compra, mas não podem entrar na OC</span><span class="badge">${data.blocked.length}</span></summary>
      <ul>${data.blocked.map(line => `<li><strong>${escapeHtml(line.sku)}</strong> · sugestão ${poPieces(line.suggested_quantity)} pç · ${escapeHtml(line.issue ?? '')}</li>`).join('')}</ul>
      <p class="analysis-hint">Use Cadastrar brutos faltantes na Análise de Brutos para cadastrar os códigos NR.</p></details>` : ''}
    ${canCreate ? `<div class="card op-panel"><label>Observações para o fornecedor (opcional)<input id="po-notes" maxlength="500"></label></div>
    <div class="sync-actions po-create-actions"><span id="po-create-status" role="alert"></span><strong id="po-total" role="status" aria-live="polite"></strong><button class="secondary" id="po-cancel">Cancelar</button><button id="po-confirm">Gerar OC</button></div>` : ''}`;
  if (!canCreate) return;
  status = $('po-create-status'); // mensagens ao lado do botão
  const rows = $('po-create-rows'), inputs = () => [...rows.querySelectorAll('.po-qty')];
  const update = () => {
    const filled = inputs().filter(input => Number(input.value) > 0);
    inputs().forEach(input => {
      const line = byId.get(input.dataset.product), quantity = Number(input.value), cell = rows.querySelector(`[data-covers="${line.product_id}"]`);
      cell.innerHTML = !(quantity > 0) ? '' : !line.monthly ? 'sem média' : `<strong>${poMonths(quantity / line.monthly)} meses</strong><small>cobertura vai a ${poMonths(((line.stock ?? 0) + (line.on_order ?? 0) + quantity) / line.monthly)}</small>`;
    });
    $('po-total').textContent = filled.length ? `${filled.length} ${filled.length === 1 ? 'item' : 'itens'} · ${poPieces(filled.reduce((sum, input) => sum + Number(input.value), 0))} pç` : 'Nenhum item preenchido';
    $('po-confirm').disabled = !filled.length;
  };
  rows.oninput = () => { status.textContent = ''; update(); };
  // Enter passa para o próximo item; gerar a OC só pelo botão.
  rows.onkeydown = event => {
    if (event.key !== 'Enter' || !event.target.matches('.po-qty')) return;
    event.preventDefault();
    const all = inputs();
    (all[all.indexOf(event.target) + 1] ?? $('po-notes')).focus();
  };
  if ($('po-fill')) $('po-fill').onclick = () => { inputs().forEach(input => { const { suggested_quantity: suggested } = byId.get(input.dataset.product); if (suggested > 0) input.value = suggested; }); update(); };
  if ($('po-add')) $('po-add').onchange = event => {
    const line = byId.get(event.target.value);
    if (!line) return;
    $('po-no-lines')?.remove();
    rows.insertAdjacentHTML('beforeend', rowMarkup(line));
    event.target.selectedOptions[0].remove(); event.target.value = '';
    update(); inputs().at(-1).focus();
  };
  $('po-cancel').onclick = () => render();
  wirePurchaseConfirm({ path: '/api/catalog/purchase-orders', status, panel, read: () => {
    const lines = inputs().map(input => ({ productId: input.dataset.product, quantity: input.validity.badInput ? NaN : Number(input.value) }));
    if (lines.some(line => !Number.isSafeInteger(line.quantity) || line.quantity < 0)) throw new Error('Informe quantidades inteiras.');
    return { requestId, seenAt: data.seenAt, lines: lines.filter(line => line.quantity > 0), notes: $('po-notes').value };
  } });
  update();
  inputs()[0]?.focus({ preventScroll: true });
}

// Botão Gerar OC das telas com vários itens (brutos e latão): grava uma vez, baixa o Excel e abre a lista.
function wirePurchaseConfirm({ path, status, panel, read }) {
  const button = $('po-confirm');
  const lock = value => panel.querySelectorAll('input, select, #po-fill').forEach(field => { field.disabled = value; });
  let posting = false, payload = null;
  button.onclick = async () => {
    if (posting) return;
    try { payload ??= read(); } catch (error) { status.textContent = error.message; return; }
    posting = true; button.disabled = true; status.textContent = 'Gerando ordem de compra…';
    lock(true);
    try {
      const { order } = await request(path, { method: 'POST', body: JSON.stringify(payload) });
      await downloadPurchaseOrder(order).catch(error => notify(error.message, true));
      // A OC nova precisa aparecer na lista, qualquer que fosse o filtro anterior.
      Object.assign(poView, { status: 'open', kind: '', query: '', sort: 'number', desc: true });
      await navigateErpPage('purchase-orders');
      notify(`${order.number} gerada para ${order.supplier.name}: ${order.lines.length} ${order.lines.length === 1 ? 'item' : 'itens'}.`);
    } catch (error) {
      status.textContent = error.message;
      if (error.status && error.status < 500) { payload = null; lock(false); }
      else status.textContent += ' Clique novamente para repetir sem duplicar a OC.';
      button.disabled = false;
    } finally { posting = false; }
  };
}

// Lista compacta: uma linha por OC, com filtro e busca; clicar na linha abre itens, entradas e cancelamento.
const poView = { status: 'open', kind: '', query: '', sort: 'number', desc: true, expanded: new Set() };
const poDate = value => new Date(value).toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit', year: '2-digit' });
const poDateTime = value => new Date(value).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo', day: '2-digit', month: '2-digit', year: '2-digit', hour: '2-digit', minute: '2-digit' }).replace(',', '');
// O servidor grava o usuário da sessão e a própria hora; a janela só avisa em nome de quem ficará.
const poActorNote = () => `<p class="analysis-hint">O recebimento fica registrado em nome de <strong>${escapeHtml($('current-user').textContent)}</strong>, com data e horário.</p>`;
const poText = value => String(value ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
const poIsOpen = order => ['open', 'partial'].includes(order.status);
const poAmount = (order, value) => order.kind === 'latao' ? poMeters(value) : poPieces(value) + ' pç';
const poReceipts = order => (order.events ?? []).filter(event => event.action === 'receive');
function poDays(value) {
  const from = new Date(value), now = new Date();
  return Math.round((new Date(now.getFullYear(), now.getMonth(), now.getDate()) - new Date(from.getFullYear(), from.getMonth(), from.getDate())) / 86400000);
}
const poAge = days => days <= 0 ? 'hoje' : days === 1 ? 'há 1 dia' : 'há ' + days + ' dias';
function poTotals(order) {
  const sum = key => Math.round(order.lines.reduce((total, line) => total + line[key], 0) * 1000) / 1000;
  const ordered = sum('quantity'), received = sum('received_quantity');
  // Cancelada ou encerrada não tem nada a receber. Um item que veio a mais não abate o pendente de outro.
  return { ordered, received, pending: poIsOpen(order) ? Math.round(order.lines.reduce((total, line) => total + Math.max(0, poPending(line)), 0) * 1000) / 1000 : 0 };
}
const poUses = (order, line) => order.kind === 'latao' ? (line.buchas ?? []).map(item => item.code) : line.used_by ?? [];
const poSearchText = order => poText([order.number, order.supplier.name, order.notes, order.created_by, order.kind === 'latao' ? 'latão' : 'bruto',
  ...order.lines.flatMap(line => [line.sku, line.description, ...poUses(order, line)]), ...poReceipts(order).flatMap(event => [event.invoice, event.notes, event.actor])].filter(Boolean).join(' '));
// Peças e metros nunca são somados juntos.
function poPendingText(orders) {
  const sum = latao => orders.filter(order => (order.kind === 'latao') === latao).reduce((total, order) => total + poTotals(order).pending, 0);
  return [[sum(false), value => poPieces(value) + ' pç'], [sum(true), poMeters]].filter(([value]) => value > 0).map(([value, format]) => format(value)).join(' + ');
}

function poRowMarkup(order) {
  const totals = poTotals(order), open = poIsOpen(order), expanded = poView.expanded.has(order.id), latao = order.kind === 'latao';
  const [first] = order.lines, uses = [...new Set(order.lines.flatMap(line => poUses(order, line)))], last = poReceipts(order).at(-1);
  const percent = totals.ordered ? Math.min(100, Math.floor(totals.received / totals.ordered * 100)) : 0;
  const names = order.lines.map(line => line.sku).join(', ');
  const detail = [order.lines.length > 1 ? order.lines.length + ' itens' : '', latao ? order.lines.length > 1 ? order.lines.reduce((sum, line) => sum + line.bars, 0) + ' barras de ' + first.bar_meters.toLocaleString('pt-BR') + ' metros' : first.bar_note : uses.length ? 'Para ' + uses.join(', ') : ''].filter(Boolean).join(' · ');
  return `<tr class="po-row${expanded ? ' is-open' : ''}" data-po-row="${order.id}">
    <td class="po-number"><button type="button" class="po-toggle" data-po-toggle="${order.id}" aria-expanded="${expanded}" aria-label="Detalhes de ${escapeHtml(order.number)}"><span aria-hidden="true">${expanded ? '▾' : '▸'}</span> ${escapeHtml(order.number)}</button>
      <small>${poDate(order.created_at)}${open ? ' · ' + poAge(poDays(order.created_at)) : ''}</small></td>
    <td class="po-items"><strong title="${escapeHtml(names)}">${escapeHtml(names)}</strong>${detail ? `<small title="${escapeHtml(detail)}">${escapeHtml(detail)}</small>` : ''}</td>
    <td class="po-supplier" title="${escapeHtml(order.supplier.name)}">${escapeHtml(order.supplier.name)}<small>${latao ? 'Latão' : 'Bruto'}</small></td>
    <td class="stock-number">${poAmount(order, totals.ordered)}${totals.received > 0 ? `<small>recebido ${poAmount(order, totals.received)}${percent < 100 ? ` (${percent}%)` : ''}</small>` : ''}</td>
    <td class="stock-number"><strong>${totals.pending > 0 ? poAmount(order, totals.pending) : '—'}</strong></td>
    <td><span class="badge ${order.status === 'received' ? 'ok' : ['cancelled', 'closed'].includes(order.status) ? '' : 'warn'}">${poStatuses[order.status] ?? escapeHtml(order.status)}</span>${last ? `<small class="po-last" title="Último recebimento: ${escapeHtml(last.actor)}, ${poDateTime(last.at)}">${last.invoice ? 'NF ' + escapeHtml(last.invoice) + '<br>' : ''}${poDateTime(last.at)}<br>por ${escapeHtml(last.actor)}</small>` : ''}</td>
    <td class="po-actions">${open ? `<button type="button" data-po-receive="${order.id}">${latao ? 'Dar entrada' : 'Receber'}</button>` : ''}<button type="button" class="secondary" data-po-export="${order.id}" aria-label="Exportar ${escapeHtml(order.number)} em Excel">Excel</button></td>
  </tr>${expanded ? `<tr class="po-detail"><td colspan="7">${poDetailMarkup(order)}</td></tr>` : ''}`;
}

function poDetailMarkup(order) {
  const latao = order.kind === 'latao', open = poIsOpen(order);
  const history = [`<li><strong>Gerada</strong> por ${escapeHtml(order.created_by)} em ${poDateTime(order.created_at)}</li>`,
    ...(order.events ?? []).map(event => event.action === 'receive'
      ? `<li><strong>Recebida</strong> por ${escapeHtml(event.actor)} em ${poDateTime(event.at)}${event.invoice ? ' · NF ' + escapeHtml(event.invoice) : ''} · ${latao ? event.lines?.length > 1 ? escapeHtml(event.lines.map(line => line.sku + ': ' + poMeters(line.meters)).join(', ')) : poMeters(event.meters)
        : escapeHtml((event.credits ?? []).map(credit => credit.sku + ': ' + poPieces(credit.quantity) + ' pç' + (credit.excess ? ' (' + poPieces(credit.excess) + ' a mais)' : '')).join(', '))}${event.notes ? ' · ' + escapeHtml(event.notes) : ''}</li>`
      : event.action === 'close' ? `<li><strong>Saldo encerrado</strong> por ${escapeHtml(event.actor)} em ${poDateTime(event.at)} · não vem mais: ${escapeHtml(event.lines.map(line => line.sku + ' ' + poAmount(order, line.quantity)).join(', '))} · ${escapeHtml(event.notes)}</li>`
      : event.action === 'cancel' ? `<li><strong>Cancelada</strong> por ${escapeHtml(event.actor)} em ${poDateTime(event.at)}${event.notes ? ' · ' + escapeHtml(event.notes) : ''}</li>` : '')];
  return `<div class="po-detail-body"><table class="po-lines"><thead><tr><th>Item</th><th>${latao ? 'Para as buchas' : 'Hélices que usam'}</th><th>${latao ? 'Barras' : 'Quando foi comprado'}</th><th class="stock-number">Pedido</th><th class="stock-number">Recebido</th><th class="stock-number">Pendente</th></tr></thead><tbody>
      ${order.lines.map(line => `<tr><td><strong>${escapeHtml(line.sku)}</strong>${line.description && line.description !== line.sku ? `<small>${escapeHtml(line.description)}</small>` : ''}</td>
        <td>${escapeHtml(poUses(order, line).join(', ')) || '—'}</td>
        <td>${latao ? escapeHtml(line.bar_note) : line.stock === null || line.stock === undefined ? '—' : `Estoque ${poPieces(line.stock)} · média ${poPieces(line.monthly)}/mês · cobertura ${line.coverage === null || line.coverage === undefined ? '—' : poMonths(line.coverage) + ' m'}`}</td>
        <td class="stock-number">${poAmount(order, line.quantity)}</td><td class="stock-number">${poAmount(order, line.received_quantity)}</td><td class="stock-number">${open ? poAmount(order, Math.max(0, poPending(line))) : '—'}</td></tr>`).join('')}
    </tbody></table>
    <div class="po-detail-side">${order.notes ? `<p><strong>Observação:</strong> ${escapeHtml(order.notes)}</p>` : ''}<ul>${history.join('')}</ul>
      ${order.status === 'open' ? `<button type="button" class="secondary" data-po-cancel="${order.id}">Cancelar OC</button>` : order.status === 'partial' ? `<button type="button" class="secondary" data-po-close="${order.id}" title="O que falta não vem mais: a OC sai de Em aberto">Encerrar saldo</button>` : ''}</div></div>`;
}

async function renderPurchaseOrders() {
  const { items } = await request('/api/catalog/purchase-orders');
  if (document.querySelector('nav button.active')?.dataset.page !== 'purchase-orders') return;
  const host = $('content'), opened = items.filter(poIsOpen);
  const brandex = opened.filter(order => order.kind !== 'latao' && order.supplier.name.toLowerCase() === 'brandex');
  $('page-actions').innerHTML = `<button class="secondary" id="po-open-list" ${brandex.length ? '' : 'disabled'}>Lista de OCs em aberto · Brandex (${brandex.length})</button><button id="po-new-latao">Gerar OC de latão</button><button id="po-new">Gerar OC de brutos</button>`;
  $('po-new-latao').onclick = () => renderLataoOrderCreate();
  $('po-new').onclick = () => renderPurchaseOrderCreate();
  $('po-open-list').onclick = () => downloadOpenPurchaseOrders('Brandex').then(() => notify(`Lista com ${brandex.length} OCs em aberto baixada.`)).catch(error => notify(error.message, true));
  if (!items.length) {
    host.innerHTML = '<div class="card op-panel"><strong>Nenhuma ordem de compra.</strong><p class="analysis-hint">Use Gerar OC de brutos para os NR ou Gerar OC de latão para as buchas.</p></div>';
    return;
  }
  const pendingOf = latao => opened.filter(order => (order.kind === 'latao') === latao);
  const oldest = opened.reduce((found, order) => !found || order.created_at < found.created_at ? order : found, null);
  const stat = (label, value, hint) => `<article class="stock-stat"><small>${label}</small><strong>${value}</strong><span>${hint}</span></article>`;
  host.innerHTML = `<section class="pb-summary ba-summary po-summary" aria-label="Resumo das ordens de compra">
      ${stat('OCs em aberto', opened.length, opened.filter(order => order.status === 'partial').length + ' recebidas em parte')}
      ${stat('Brutos a receber', poPendingText(pendingOf(false)) || '0 pç', pendingOf(false).length + ' OCs')}
      ${stat('Latão a receber', poPendingText(pendingOf(true)) || '0 m', pendingOf(true).length + ' OCs')}
      ${stat('Mais antiga em aberto', oldest ? poAge(poDays(oldest.created_at)) : '—', oldest ? escapeHtml(oldest.number + ' · ' + oldest.supplier.name) : 'Nada pendente')}
    </section>
    <section class="card po-list"><div class="po-toolbar"><label class="po-search">Buscar<input id="po-search" type="search" placeholder="OC, item, fornecedor, hélice, bucha ou nota fiscal" autocomplete="off"></label>
      <label>Situação<select id="po-status"><option value="open">Em aberto</option><option value="received">Recebidas</option><option value="closed">Encerradas com saldo</option><option value="cancelled">Canceladas</option><option value="">Todas</option></select></label>
      <label>Material<select id="po-kind"><option value="">Todos</option><option value="bruto">Brutos</option><option value="latao">Latão</option></select></label>
      <span class="po-count" id="po-count" role="status" aria-live="polite"></span></div>
      <div class="table-wrap ba-table-wrap"><table class="ba-table"><thead><tr id="po-head"></tr></thead><tbody id="po-rows"></tbody></table></div></section>`;
  const searchable = new Map(items.map(order => [order.id, poSearchText(order)])), find = id => items.find(order => order.id === id);
  const sorters = { number: order => order.number, supplier: order => order.supplier.name, item: order => order.lines[0].sku };
  const paint = () => {
    // Primeiro o texto inteiro ("NR 02" não traz "HY 022"); sem resultado, cada palavra em qualquer lugar.
    const phrase = poText(poView.query).trim().replace(/\s+/g, ' '), exact = [...searchable.values()].some(text => text.includes(phrase));
    const words = exact ? [phrase] : phrase.split(' '), key = sorters[poView.sort];
    const visible = items.filter(order => (!poView.status || (poView.status === 'open' ? poIsOpen(order) : order.status === poView.status))
      && (!poView.kind || (order.kind === 'latao') === (poView.kind === 'latao')) && words.every(word => searchable.get(order.id).includes(word)))
      .sort((a, b) => key(a).localeCompare(key(b), 'pt-BR', { numeric: true }) * (poView.desc ? -1 : 1) || b.number.localeCompare(a.number));
    const pending = poPendingText(visible);
    $('po-count').textContent = `${visible.length} de ${items.length} OCs${pending ? ' · ' + pending + ' a receber' : ''}`;
    $('po-head').innerHTML = [['OC', 'number'], ['Itens', 'item'], ['Fornecedor', 'supplier'], ['Pedido', null, true], ['Pendente', null, true], ['Situação'], ['Ações']].map(([label, sort, numeric]) => {
      const active = sort && poView.sort === sort;
      return `<th class="${numeric ? 'stock-number' : ''}"${sort ? ` aria-sort="${active ? (poView.desc ? 'descending' : 'ascending') : 'none'}"` : ''}>${sort ? `<button type="button" class="stock-sort" data-po-sort="${sort}"><span>${label}</span><span aria-hidden="true">${active ? (poView.desc ? '↓' : '↑') : '↕'}</span></button>` : label}</th>`;
    }).join('');
    $('po-rows').innerHTML = visible.map(poRowMarkup).join('') || '<tr><td colspan="7" class="po-none">Nenhuma ordem de compra com esses filtros.</td></tr>';
  };
  const toggle = id => {
    if (!poView.expanded.delete(id)) poView.expanded.add(id);
    paint();
    $('po-rows').querySelector(`[data-po-toggle="${id}"]`)?.focus({ preventScroll: true });
  };
  $('po-search').value = poView.query; $('po-status').value = poView.status; $('po-kind').value = poView.kind;
  $('po-search').oninput = event => { poView.query = event.target.value; paint(); };
  $('po-status').onchange = event => { poView.status = event.target.value; paint(); };
  $('po-kind').onchange = event => { poView.kind = event.target.value; paint(); };
  $('po-head').onclick = event => {
    const sort = event.target.closest('[data-po-sort]')?.dataset.poSort;
    if (!sort) return;
    poView.desc = poView.sort === sort ? !poView.desc : false; poView.sort = sort;
    paint();
    $('po-head').querySelector(`[data-po-sort="${sort}"]`)?.focus();
  };
  $('po-rows').onclick = event => {
    const button = event.target.closest('button');
    if (button?.dataset.poExport) return void downloadPurchaseOrder(find(button.dataset.poExport)).catch(error => notify(error.message, true));
    if (button?.dataset.poReceive) { const order = find(button.dataset.poReceive); return void (order.kind === 'latao' ? openLataoReceive(order) : openPurchaseReceive(order)); }
    if (button?.dataset.poClose) return void closePurchase(find(button.dataset.poClose));
    if (button?.dataset.poCancel) return void cancelPurchase(find(button.dataset.poCancel));
    const id = button?.dataset.poToggle ?? event.target.closest('[data-po-row]')?.dataset.poRow;
    if (id && !String(getSelection())) toggle(id);
  };
  paint();
}

async function cancelPurchase(order) {
  const reason = prompt(`Cancelar ${order.number}? Informe o motivo (opcional):`, '');
  if (reason === null) return;
  try { await request(`/api/catalog/purchase-orders/${order.id}/cancel`, { method: 'POST', body: JSON.stringify({ version: order.version, reason }) }); await render(); notify(`${order.number} cancelada.`); }
  catch (error) { notify(error.message, true); }
}

// O que falta não vem mais: deixa de contar como em pedido. O estoque não muda.
function closePurchase(order) {
  const pending = order.lines.filter(line => poPending(line) > 0);
  openModal(`Encerrar saldo · ${order.number}`, 'COMPRAS', `<p>Não vem mais: <strong>${escapeHtml(pending.map(line => line.sku + ' ' + poAmount(order, poPending(line))).join(', '))}</strong>. O que já foi recebido continua no estoque, e a necessidade volta a considerar o que falta.</p>
    <label>Motivo<input name="reason" maxlength="300" required autocomplete="off"></label>`, async form => {
    const reason = String(form.get('reason') ?? '').trim();
    if (!reason) throw new Error('Informe o motivo.');
    await request(`/api/catalog/purchase-orders/${order.id}/close`, { method: 'POST', body: JSON.stringify({ version: order.version, reason }) });
  });
  $('modal-save').textContent = 'Encerrar saldo';
  $('modal').addEventListener('close', () => { $('modal-save').textContent = 'Salvar'; }, { once: true });
}
// Veio mais que o pedido: confirma antes. null = desistiu.
function poExcess(lines) {
  const more = lines.filter(line => line.extra > 0);
  return more.length ? confirm('Chegou mais que o pendente: ' + more.map(line => line.sku + ' ' + line.text + ' a mais').join(', ') + '. Dar entrada em tudo?') || null : false;
}

function openPurchaseReceive(order) {
  const requestId = poRequestId();
  const pending = order.lines.filter(line => line.quantity > line.received_quantity);
  openModal(`Receber ${order.number}`, 'COMPRAS', `<p>${escapeHtml(order.supplier.name)} · informe as peças que chegaram. Elas entram no estoque físico do bruto.</p>
    <div class="table-wrap"><table class="ba-table"><thead><tr><th>Bruto</th><th class="stock-number">Pendente</th><th class="stock-number">Recebido agora</th></tr></thead><tbody>
    ${pending.map(line => `<tr><td><strong>${escapeHtml(line.sku)}</strong></td><td class="stock-number">${poPieces(line.quantity - line.received_quantity)}</td>
      <td class="stock-number"><input class="po-qty" type="number" name="qty:${escapeHtml(line.product_id)}" min="0" step="1" value="${line.quantity - line.received_quantity}" aria-label="Recebido de ${escapeHtml(line.sku)}"></td></tr>`).join('')}
    </tbody></table></div><label>Observação (nota fiscal, data de chegada)<input name="notes" maxlength="500"></label>${poActorNote()}`, async form => {
    const lines = pending.map(line => ({ productId: line.product_id, quantity: Number(form.get('qty:' + line.product_id)) }));
    if (lines.some(line => !Number.isSafeInteger(line.quantity) || line.quantity < 0)) throw new Error('Informe quantidades inteiras, zero ou mais.');
    if (!lines.some(line => line.quantity > 0)) throw new Error('Informe a quantidade recebida de ao menos um item.');
    const confirmExcess = poExcess(lines.map((line, index) => { const extra = line.quantity - poPending(pending[index]); return { sku: pending[index].sku, extra, text: poPieces(extra) + ' pç' }; }));
    if (confirmExcess === null) throw new Error('Confira a quantidade recebida.');
    await request(`/api/catalog/purchase-orders/${order.id}/receive`, { method: 'POST', body: JSON.stringify({ requestId, version: order.version, confirmExcess, lines, notes: form.get('notes') }) });
  });
}

// OC de um bruto NR a partir da linha da Análise de Brutos (como Abrir OP): quantidade editável e,
// ao lado, os meses de venda que a compra cobre e a cobertura do bruto depois dela.
function openPurchaseOrderModal(row, targetMonths, seenAt) {
  const requestId = poRequestId();
  const monthly = row.monthly, base = (row.physical ?? 0) + (row.on_order ?? 0);
  openModal(`Gerar ordem de compra · ${row.sku}`, 'COMPRAS · BRANDEX', `<p><strong>${escapeHtml(row.sku)}</strong><br><small>${row.used_by.length ? 'Hélices: ' + escapeHtml(row.used_by.join(', ')) : ''}</small></p>
    <p class="order-suggestion">Estoque ${poPieces(row.physical)} · em pedido ${poPieces(row.on_order)} · média ${poPieces(monthly)} pç/mês · cobertura atual ${poMonths(row.coverage)} meses · sugestão para ${poMonths(targetMonths)} meses das hélices abaixo de 2 meses${row.purchase_triggers?.length ? ' (' + escapeHtml(row.purchase_triggers.map(item => item.sku).join(', ')) + ')' : ''}: <strong>${row.need > 0 ? poPieces(row.need) + ' pç' : 'sem sugestão (hélices com 2 meses ou mais)'}</strong></p>
    <div class="po-qty-line"><label>Quantidade a comprar<input name="quantity" type="number" min="1" max="1000000000" step="1" required value="${row.need > 0 ? row.need : ''}"></label>
      <p class="po-months" id="po-months" role="status" aria-live="polite"></p></div>
    <label>Observação para o fornecedor (opcional)<input name="notes" maxlength="500"></label>
    <p class="analysis-hint">Ao gerar, a OC fica registrada em Estoque e Compras → Ordens de Compra e o Excel é baixado para enviar à Brandex.</p>`, async form => {
    const quantity = Number(form.get('quantity'));
    if (!Number.isSafeInteger(quantity) || quantity <= 0) throw new Error('Informe uma quantidade inteira maior que zero.');
    const result = await request('/api/catalog/purchase-orders', { method: 'POST', body: JSON.stringify({ requestId, seenAt, lines: [{ productId: row.product_id, quantity }], notes: form.get('notes') }) });
    await downloadPurchaseOrder(result.order).catch(error => notify(error.message, true));
  });
  $('modal-save').textContent = 'Gerar OC';
  $('modal').addEventListener('close', () => { $('modal-save').textContent = 'Salvar'; }, { once: true });
  const input = document.querySelector('#modal-body input[name="quantity"]'), out = $('po-months');
  const update = () => {
    const quantity = Number(input.value);
    if (!Number.isFinite(quantity) || quantity <= 0) { out.textContent = 'Informe a quantidade.'; return; }
    if (!monthly) { out.textContent = 'Sem média mensal: não é possível calcular os meses.'; return; }
    out.innerHTML = `<strong>${poMonths(quantity / monthly)} meses</strong> de venda nesta compra<br><small>Cobertura depois da compra: ${poMonths((base + quantity) / monthly)} meses</small>`;
  };
  input.oninput = update;
  update();
}

// OC de latão: metros, barras de 3 m, buchas atendidas e entradas com nota fiscal.
const poMeters = value => Number(value).toLocaleString('pt-BR', { maximumFractionDigits: 3 }) + ' m';
const poPending = line => Math.round((line.quantity - line.received_quantity) * 1000) / 1000;
// A nota (XML) preenche o número e o custo por kg de cada latão; sem o XML, o custo é digitado. Cada entrada refaz o custo médio do diâmetro.
function openLataoReceive(order) {
  const requestId = poRequestId(), pending = order.lines.filter(line => poPending(line) > 0);
  let nfe = null, fileBase64 = null;
  openModal(`Dar entrada · ${order.number}`, 'COMPRAS', `<label>Nota fiscal em XML<input id="la-nfe" type="file" accept=".xml,text/xml"></label><p class="analysis-hint" id="la-nfe-status" role="status" aria-live="polite">Preenche o número e o custo sozinho. Sem o XML, digite o custo por kg, já com IPI e frete da nota.</p>
    <label>Número da nota fiscal<input name="invoice" maxlength="60" required autocomplete="off"></label>
    <div class="la-receive">${pending.map((line, index) => `<fieldset><legend><strong>${escapeHtml(line.sku)}</strong> ${escapeHtml(line.description)}</legend>
      <p class="analysis-hint">Pendente: ${poMeters(poPending(line))} · ${escapeHtml(line.bar_note)}</p>
      <label class="la-item hidden">Item da nota<select name="item:${index}"></select></label>
      <label>Metros que chegaram<input name="meters:${index}" type="number" min="0" step="any" value="${poPending(line)}"></label>
      <label>Custo (R$ por kg)<input name="cost:${index}" type="number" min="0.01" max="10000" step="any" inputmode="decimal"></label></fieldset>`).join('')}</div>
    <label>Observação (opcional)<input name="notes" maxlength="500"></label>
    <p class="analysis-hint">Os metros entram no estoque de latão e o custo entra na média do diâmetro. Se chegar parte, o restante continua pendente.${pending.length > 1 ? ' Use zero no latão que não veio nesta nota.' : ''}</p>${poActorNote()}`, async form => {
    const invoice = String(form.get('invoice') ?? '').trim();
    const lines = pending.map((line, index) => { const item = nfe ? String(form.get('item:' + index) ?? '') : ''; return { diameter: line.diameter, meters: Number(form.get('meters:' + index)), ...(item !== '' ? { item: Number(item) } : { costKg: Number(form.get('cost:' + index)) }) }; });
    if (!invoice) throw new Error('Informe o número da nota fiscal.');
    const wrong = lines.findIndex(line => !Number.isFinite(line.meters) || line.meters < 0);
    if (wrong >= 0) throw new Error(pending[wrong].sku + ': informe os metros que chegaram, zero ou mais.');
    if (!lines.some(line => line.meters > 0)) throw new Error('Informe os metros que chegaram de ao menos um latão.');
    const free = lines.findIndex(line => line.meters > 0 && line.item === undefined && !(line.costKg > 0));
    if (free >= 0) throw new Error(pending[free].sku + (nfe ? ': escolha o item da nota ou digite o custo por kg.' : ': envie o XML da nota ou digite o custo por kg.'));
    const confirmExcess = poExcess(lines.map((line, index) => { const extra = Math.round((line.meters - poPending(pending[index])) * 1000) / 1000; return { sku: pending[index].sku, extra, text: poMeters(extra) }; }));
    if (confirmExcess === null) throw new Error('Confira os metros recebidos.');
    const send = confirmCost => request(`/api/catalog/purchase-orders/${order.id}/receive-latao`, { method: 'POST', body: JSON.stringify({ requestId, version: order.version, confirmExcess, confirmCost, lines: lines.filter(line => line.meters > 0), nfe: fileBase64, invoice, notes: form.get('notes') }) });
    try { await send(false); }
    catch (error) {
      if (error.code !== 'PO_COST_CHECK') throw error;
      if (!confirm(error.message + '\n\nEstá certo? Dar entrada assim mesmo?')) throw new Error('Confira o item da nota, os metros e o custo.');
      await send(true);
    }
  });
  $('modal-save').textContent = 'Dar entrada';
  $('modal').addEventListener('close', () => { $('modal-save').textContent = 'Salvar'; }, { once: true });
  const fields = $('modal-form').elements, status = $('la-nfe-status');
  // Com item escolhido, o custo é o da nota; nota em outra unidade é convertida pelos metros informados.
  const show = index => {
    const cost = fields['cost:' + index], chosen = nfe && fields['item:' + index].value !== '' ? nfe.items[Number(fields['item:' + index].value)] : null;
    cost.readOnly = Boolean(chosen);
    if (!chosen) return;
    const kg = Number(fields['meters:' + index].value) * nfe.weights[pending[index].diameter], value = chosen.cost_kg ?? (kg > 0 ? chosen.value / kg : null);
    cost.value = value ? Math.round(value * 100) / 100 : '';
  };
  pending.forEach((_line, index) => { fields['item:' + index].onchange = () => { if (fields['item:' + index].value === '') fields['cost:' + index].value = ''; show(index); }; fields['meters:' + index].oninput = () => show(index); });
  const reset = () => { nfe = fileBase64 = null; document.querySelectorAll('.la-item').forEach(label => label.classList.add('hidden')); pending.forEach((_line, index) => { fields['item:' + index].innerHTML = ''; if (fields['cost:' + index].readOnly) fields['cost:' + index].value = ''; fields['cost:' + index].readOnly = false; }); };
  let reading = 0;
  $('la-nfe').onchange = async event => {
    const file = event.target.files[0], turn = ++reading;
    reset();
    if (!file) { status.textContent = 'Sem o XML, digite o custo por kg.'; return; }
    status.textContent = 'Lendo a nota…';
    try {
      const base64 = await poFile64(file), data = await request(`/api/catalog/purchase-orders/${order.id}/nfe`, { method: 'POST', body: JSON.stringify({ fileBase64: base64, fileName: file.name }) });
      if (turn !== reading || !status.isConnected) return;
      nfe = data; fileBase64 = base64;
      fields.invoice.value = nfe.number ?? '';
      const option = item => `<option value="${item.index}">${escapeHtml(item.description)} · ${item.quantity.toLocaleString('pt-BR')} ${escapeHtml(item.unit)}</option>`;
      pending.forEach((line, index) => { fields['item:' + index].innerHTML = nfe.items.map(option).join('') + '<option value="">Digitar o custo</option>'; fields['item:' + index].value = nfe.suggested[line.diameter] ?? ''; show(index); });
      document.querySelectorAll('.la-item').forEach(label => label.classList.remove('hidden'));
      const missing = pending.filter(line => nfe.suggested[line.diameter] === null || nfe.suggested[line.diameter] === undefined);
      status.textContent = `Nota ${nfe.number} · ${nfe.supplier ?? ''}. ` + (missing.length ? 'Escolha o item de: ' + missing.map(line => line.sku).join(', ') + '.' : 'Confira o item e os metros de cada latão.');
    } catch (error) { if (turn === reading) { status.textContent = error.message; event.target.value = ''; } }
  };
}
const poFile64 = file => new Promise((resolve, reject) => { const reader = new FileReader(); reader.onload = () => resolve(String(reader.result).split(',')[1] ?? ''); reader.onerror = () => reject(new Error('Não foi possível ler o arquivo.')); reader.readAsDataURL(file); });
