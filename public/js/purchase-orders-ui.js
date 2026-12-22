"use strict";
// Ordens de compra dos brutos de fornecedor (NR): gerar a partir da Análise de Brutos, exportar em Excel e receber.

const poPieces = value => value === null || value === undefined ? '—' : Number(value).toLocaleString('pt-BR', { maximumFractionDigits: 1 });
const poMonths = value => value === null || value === undefined ? 'sem média' : Number(value).toLocaleString('pt-BR', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const poStatuses = { open: 'Aberta', partial: 'Recebida em parte', received: 'Recebida', cancelled: 'Cancelada' };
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

// Tela de geração: itens NR com Comprar > 0 na ordem de prioridade; quantidades editáveis.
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

async function renderPurchaseOrderCreate() {
  const host = $('content');
  $('page-actions').innerHTML = '<button class="secondary" id="po-back">Voltar</button>';
  $('po-back').onclick = () => render();
  host.innerHTML = '<section class="sync-shell"><p id="pb-status" role="status" aria-live="polite">Calculando o que comprar…</p><div id="pb-preview"></div></section>';
  const status = $('pb-status'), panel = $('pb-preview');
  let data;
  try { data = await request('/api/catalog/purchase-orders/suggestion'); }
  catch (error) { status.textContent = error.message; return; }
  if (!host.contains(panel)) return;
  const requestId = poRequestId();
  status.textContent = 'Confira as quantidades. Nada foi gravado.';
  panel.innerHTML = `<div class="sync-review-head"><div><h3>Ordem de compra · ${escapeHtml(data.supplier.name)}</h3>
      <p>Brutos de fornecedor (NR) abaixo de ${poMonths(data.targetMonths)} meses de cobertura. Comprar = média × meses − estoque − em pedido, arredondado para cima em centenas. Ajuste as quantidades se precisar.${data.supplier.registered ? '' : ` O fornecedor ${escapeHtml(data.supplier.name)} será cadastrado ao gerar a OC.`}</p></div>
      <span class="badge warn">Aguardando confirmação</span></div>
    ${data.lines.length ? `<div class="card table-wrap ba-table-wrap"><table class="ba-table"><thead><tr><th class="stock-number">Prio.</th><th>Bruto</th><th class="stock-number">Estoque</th><th class="stock-number">Em pedido</th><th class="stock-number">Média mensal</th><th class="stock-number">Cobertura</th><th class="stock-number">Sugestão</th><th class="stock-number">Comprar</th></tr></thead><tbody>
      ${data.lines.map(line => `<tr class="${line.coverage !== null && line.coverage < 1 ? 'pb-danger' : 'pb-warn'}"><td class="stock-number"><span class="pb-rank">${line.priority}</span></td>
        <td class="product-name"><strong>${escapeHtml(line.sku)}</strong><small>${line.used_by.length ? 'Hélices: ' + escapeHtml(line.used_by.join(', ')) : ''}</small></td>
        <td class="stock-number">${poPieces(line.stock)}</td><td class="stock-number">${poPieces(line.on_order)}</td><td class="stock-number">${poPieces(line.monthly)}</td>
        <td class="stock-number">${poMonths(line.coverage)}</td><td class="stock-number">${poPieces(line.suggested_quantity)}</td>
        <td class="stock-number"><input class="po-qty" type="number" min="0" step="1" value="${line.quantity}" data-product="${escapeHtml(line.product_id)}" aria-label="Quantidade de ${escapeHtml(line.sku)}"></td></tr>`).join('')}
    </tbody></table></div>` : '<p class="card op-panel">Nenhum bruto de fornecedor precisa de compra para a cobertura desejada.</p>'}
    ${data.blocked.length ? `<details class="card sync-group" open><summary><span>Precisam de compra, mas não podem entrar na OC</span><span class="badge">${data.blocked.length}</span></summary>
      <ul>${data.blocked.map(line => `<li><strong>${escapeHtml(line.sku)}</strong> · sugestão ${poPieces(line.suggested_quantity)} pç · ${escapeHtml(line.issue ?? '')}</li>`).join('')}</ul>
      <p class="analysis-hint">Use Cadastrar brutos faltantes na Análise de Brutos para cadastrar os códigos NR.</p></details>` : ''}
    ${data.lines.length ? `<div class="card op-panel"><label>Observações para o fornecedor (opcional)<input id="po-notes" maxlength="500"></label></div>
    <div class="sync-actions"><button class="secondary" id="po-cancel">Cancelar</button><button id="po-confirm">Gerar ordem de compra</button></div>` : ''}`;
  if (!data.lines.length) return;
  $('po-cancel').onclick = () => render();
  let posting = false, lastPayload = null;
  $('po-confirm').onclick = async () => {
    if (posting) return;
    const lines = [...panel.querySelectorAll('.po-qty')].map(input => ({ productId: input.dataset.product, quantity: Number(input.value) }));
    if (lines.some(line => !Number.isSafeInteger(line.quantity) || line.quantity < 0)) { status.textContent = 'Informe quantidades inteiras, zero ou maiores.'; return; }
    if (!lines.some(line => line.quantity > 0)) { status.textContent = 'Informe ao menos um item com quantidade maior que zero.'; return; }
    const payload = lastPayload ?? { requestId, lines, notes: $('po-notes').value };
    lastPayload = payload;
    posting = true; $('po-confirm').disabled = true; status.textContent = 'Gerando ordem de compra…';
    panel.querySelectorAll('input').forEach(input => { input.disabled = true; });
    try {
      const result = await request('/api/catalog/purchase-orders', { method: 'POST', body: JSON.stringify(payload) });
      await downloadPurchaseOrder(result.order).catch(error => notify(error.message, true));
      await navigateErpPage('purchase-orders');
      notify(`${result.order.number} gerada para ${result.order.supplier.name}: ${result.order.lines.length} itens.`);
    } catch (error) {
      status.textContent = error.message;
      if (error.status && error.status < 500) { lastPayload = null; panel.querySelectorAll('input').forEach(input => { input.disabled = false; }); }
      else status.textContent += ' Clique novamente para repetir sem duplicar a OC.';
      $('po-confirm').disabled = false;
    } finally { posting = false; }
  };
}

async function renderPurchaseOrders() {
  const { items } = await request('/api/catalog/purchase-orders');
  if (document.querySelector('nav button.active')?.dataset.page !== 'purchase-orders') return;
  const host = $('content');
  const open = items.filter(order => order.kind !== 'latao' && ['open', 'partial'].includes(order.status) && order.supplier.name.toLowerCase() === 'brandex');
  $('page-actions').innerHTML = `<button id="po-open-list" ${open.length ? '' : 'class="secondary"'}>Lista de OCs em aberto · Brandex (${open.length})</button><button class="secondary" id="po-new">Gerar ordem de compra</button>`;
  $('po-new').onclick = () => renderPurchaseOrderCreate();
  $('po-open-list').onclick = () => downloadOpenPurchaseOrders('Brandex').then(() => notify(`Lista com ${open.length} OCs em aberto baixada.`)).catch(error => notify(error.message, true));
  host.innerHTML = items.length ? items.map(order => {
    if (order.kind === 'latao') return lataoOrderMarkup(order);
    const total = order.lines.reduce((sum, line) => sum + line.quantity, 0), received = order.lines.reduce((sum, line) => sum + line.received_quantity, 0);
    return `<section class="card op-panel po-card">
      <div class="op-family-heading"><div><small>${escapeHtml(order.number)} · ${escapeHtml(new Date(order.created_at).toLocaleDateString('pt-BR'))} · ${escapeHtml(order.created_by)}</small>
        <h2>${escapeHtml(order.supplier.name)}</h2></div><span class="badge ${order.status === 'received' ? 'ok' : order.status === 'cancelled' ? '' : 'warn'}">${poStatuses[order.status] ?? escapeHtml(order.status)}</span></div>
      <p class="analysis-hint">${order.lines.length} itens · ${poPieces(total)} pç pedidas · ${poPieces(received)} pç recebidas${order.notes ? ' · ' + escapeHtml(order.notes) : ''}${order.cancel_reason ? ' · Cancelada: ' + escapeHtml(order.cancel_reason) : ''}</p>
      <div class="table-wrap"><table class="ba-table"><thead><tr><th class="stock-number">Prio.</th><th>Bruto</th><th class="stock-number">Pedido</th><th class="stock-number">Recebido</th><th class="stock-number">Pendente</th></tr></thead><tbody>
        ${order.lines.map(line => `<tr><td class="stock-number">${line.priority ?? '—'}</td><td class="product-name"><strong>${escapeHtml(line.sku)}</strong><small>${escapeHtml((line.used_by ?? []).join(', '))}</small></td>
        <td class="stock-number">${poPieces(line.quantity)}</td><td class="stock-number">${poPieces(line.received_quantity)}</td><td class="stock-number">${poPieces(line.quantity - line.received_quantity)}</td></tr>`).join('')}
      </tbody></table></div>
      <div class="sync-actions"><button class="secondary" data-po-export="${order.id}">Exportar Excel</button>
        ${['open', 'partial'].includes(order.status) ? `<button data-po-receive="${order.id}">Receber</button>` : ''}
        ${order.status === 'open' ? `<button class="secondary" data-po-cancel="${order.id}">Cancelar OC</button>` : ''}</div>
    </section>`;
  }).join('') : '<div class="card op-panel"><strong>Nenhuma ordem de compra.</strong><p class="analysis-hint">Use Gerar ordem de compra para pedir os brutos de fornecedor (NR) abaixo da cobertura desejada.</p></div>';
  const find = id => items.find(order => order.id === id);
  host.querySelectorAll('[data-po-export]').forEach(button => { button.onclick = () => downloadPurchaseOrder(find(button.dataset.poExport)).catch(error => notify(error.message, true)); });
  host.querySelectorAll('[data-po-receive]').forEach(button => { button.onclick = () => { const order = find(button.dataset.poReceive); return order.kind === 'latao' ? openLataoReceive(order) : openPurchaseReceive(order); }; });
  host.querySelectorAll('[data-po-cancel]').forEach(button => {
    button.onclick = async () => {
      const order = find(button.dataset.poCancel);
      const reason = prompt(`Cancelar ${order.number}? Informe o motivo (opcional):`, '');
      if (reason === null) return;
      try { await request(`/api/catalog/purchase-orders/${order.id}/cancel`, { method: 'POST', body: JSON.stringify({ version: order.version, reason }) }); await render(); notify(`${order.number} cancelada.`); }
      catch (error) { notify(error.message, true); }
    };
  });
}

function openPurchaseReceive(order) {
  const requestId = poRequestId();
  const pending = order.lines.filter(line => line.quantity > line.received_quantity);
  openModal(`Receber ${order.number}`, 'COMPRAS', `<p>${escapeHtml(order.supplier.name)} · informe as peças que chegaram. Elas entram no estoque físico do bruto.</p>
    <div class="table-wrap"><table class="ba-table"><thead><tr><th>Bruto</th><th class="stock-number">Pendente</th><th class="stock-number">Recebido agora</th></tr></thead><tbody>
    ${pending.map(line => `<tr><td><strong>${escapeHtml(line.sku)}</strong></td><td class="stock-number">${poPieces(line.quantity - line.received_quantity)}</td>
      <td class="stock-number"><input type="number" name="qty:${escapeHtml(line.product_id)}" min="0" max="${line.quantity - line.received_quantity}" step="1" value="${line.quantity - line.received_quantity}" aria-label="Recebido de ${escapeHtml(line.sku)}"></td></tr>`).join('')}
    </tbody></table></div><label>Observação (nota fiscal, data de chegada)<input name="notes" maxlength="500"></label>`, async form => {
    const lines = pending.map(line => ({ productId: line.product_id, quantity: Number(form.get('qty:' + line.product_id)) }));
    if (lines.some((line, index) => !Number.isSafeInteger(line.quantity) || line.quantity < 0 || line.quantity > pending[index].quantity - pending[index].received_quantity)) {
      throw new Error('Informe quantidades inteiras entre zero e o pendente.');
    }
    if (!lines.some(line => line.quantity > 0)) throw new Error('Informe a quantidade recebida de ao menos um item.');
    await request(`/api/catalog/purchase-orders/${order.id}/receive`, { method: 'POST', body: JSON.stringify({ requestId, version: order.version, lines, notes: form.get('notes') }) });
  });
}

// OC de um bruto NR a partir da linha da Análise de Brutos (como Abrir OP): quantidade editável e,
// ao lado, os meses de venda que a compra cobre e a cobertura do bruto depois dela.
function openPurchaseOrderModal(row, targetMonths) {
  const requestId = poRequestId();
  const monthly = row.monthly, base = (row.physical ?? 0) + (row.on_order ?? 0);
  openModal(`Gerar ordem de compra · ${row.sku}`, 'COMPRAS · BRANDEX', `<p><strong>${escapeHtml(row.sku)}</strong><br><small>${row.used_by.length ? 'Hélices: ' + escapeHtml(row.used_by.join(', ')) : ''}</small></p>
    <p class="order-suggestion">Estoque ${poPieces(row.physical)} · em pedido ${poPieces(row.on_order)} · média ${poPieces(monthly)} pç/mês · cobertura atual ${poMonths(row.coverage)} meses · sugestão para ${poMonths(targetMonths)} meses das hélices abaixo de 1 mês${row.purchase_triggers?.length ? ' (' + escapeHtml(row.purchase_triggers.map(item => item.sku).join(', ')) + ')' : ''}: <strong>${row.need > 0 ? poPieces(row.need) + ' pç' : 'sem sugestão (hélices com 1 mês ou mais)'}</strong></p>
    <div class="po-qty-line"><label>Quantidade a comprar<input name="quantity" type="number" min="1" max="1000000000" step="1" required value="${row.need > 0 ? row.need : ''}"></label>
      <p class="po-months" id="po-months" role="status" aria-live="polite"></p></div>
    <label>Observação para o fornecedor (opcional)<input name="notes" maxlength="500"></label>
    <p class="analysis-hint">Ao gerar, a OC fica registrada em Suprimentos → Ordens de Compra e o Excel é baixado para enviar à Brandex.</p>`, async form => {
    const quantity = Number(form.get('quantity'));
    if (!Number.isSafeInteger(quantity) || quantity <= 0) throw new Error('Informe uma quantidade inteira maior que zero.');
    const result = await request('/api/catalog/purchase-orders', { method: 'POST', body: JSON.stringify({ requestId, lines: [{ productId: row.product_id, quantity }], notes: form.get('notes') }) });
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
function lataoOrderMarkup(order) {
  const receipts = order.events.filter(event => event.action === 'receive');
  return `<section class="card op-panel po-card">
    <div class="op-family-heading"><div><small>${escapeHtml(order.number)} · ${escapeHtml(new Date(order.created_at).toLocaleDateString('pt-BR'))} · ${escapeHtml(order.created_by)} · Latão</small>
      <h2>${escapeHtml(order.supplier.name)}</h2></div><span class="badge ${order.status === 'received' ? 'ok' : order.status === 'cancelled' ? '' : 'warn'}">${poStatuses[order.status] ?? escapeHtml(order.status)}</span></div>
    ${order.notes || order.cancel_reason ? `<p class="analysis-hint">${escapeHtml([order.notes, order.cancel_reason ? 'Cancelada: ' + order.cancel_reason : ''].filter(Boolean).join(' · '))}</p>` : ''}
    <div class="table-wrap"><table class="ba-table"><thead><tr><th>Código</th><th>Descrição</th><th class="stock-number">Quantidade</th><th>Observação</th><th>Para as buchas</th><th class="stock-number">Recebido</th><th class="stock-number">Pendente</th></tr></thead><tbody>
      ${order.lines.map(line => `<tr><td><strong>${escapeHtml(line.sku)}</strong></td><td>${escapeHtml(line.description)}</td><td class="stock-number">${poMeters(line.quantity)}</td><td>${escapeHtml(line.bar_note)}</td>
        <td>${escapeHtml(line.buchas.map(item => item.code).join(', ')) || '—'}</td><td class="stock-number">${poMeters(line.received_quantity)}</td><td class="stock-number">${poMeters(poPending(line))}</td></tr>`).join('')}
    </tbody></table></div>
    ${receipts.length ? `<ul class="op-history">${receipts.map(event => `<li><strong>NF ${escapeHtml(event.invoice)}</strong> · ${poMeters(event.meters)} · ${escapeHtml(new Date(event.at).toLocaleDateString('pt-BR'))} · ${escapeHtml(event.actor)}${event.notes ? ' · ' + escapeHtml(event.notes) : ''}</li>`).join('')}</ul>` : ''}
    <div class="sync-actions"><button class="secondary" data-po-export="${order.id}">Exportar Excel</button>
      ${['open', 'partial'].includes(order.status) ? `<button data-po-receive="${order.id}">Dar entrada</button>` : ''}
      ${order.status === 'open' ? `<button class="secondary" data-po-cancel="${order.id}">Cancelar OC</button>` : ''}</div>
  </section>`;
}
function openLataoReceive(order) {
  const requestId = poRequestId(), line = order.lines[0], pending = poPending(line);
  openModal(`Dar entrada · ${order.number}`, 'COMPRAS', `<p><strong>${escapeHtml(line.sku)}</strong> — ${escapeHtml(line.description)}<br><small>Pendente: ${poMeters(pending)} · ${escapeHtml(line.bar_note)}</small></p>
    <div class="grid"><label>Número da nota fiscal<input name="invoice" maxlength="60" required autocomplete="off"></label>
    <label>Metros que chegaram<input name="meters" type="number" min="0" max="${pending}" step="any" required value="${pending}"></label></div>
    <label>Observação (opcional)<input name="notes" maxlength="500"></label>
    <p class="analysis-hint">Os metros entram no estoque de latão. Se chegar tudo, a OC é baixada; se chegar parte, o restante continua pendente.</p>`, async form => {
    const meters = Number(form.get('meters')), invoice = String(form.get('invoice') ?? '').trim();
    if (!invoice) throw new Error('Informe o número da nota fiscal.');
    if (!Number.isFinite(meters) || meters <= 0 || meters > pending) throw new Error('Informe os metros que chegaram, até ' + poMeters(pending) + '.');
    await request(`/api/catalog/purchase-orders/${order.id}/receive-latao`, { method: 'POST', body: JSON.stringify({ requestId, version: order.version, meters, invoice, notes: form.get('notes') }) });
  });
  $('modal-save').textContent = 'Dar entrada';
  $('modal').addEventListener('close', () => { $('modal-save').textContent = 'Salvar'; }, { once: true });
}
