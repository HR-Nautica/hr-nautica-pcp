"use strict";
// Análise de Hélices → Colocar OP: várias OPs de uma vez, com a quantidade de cada hélice (como a OC dos brutos).
// O bruto é compartilhado entre hélices: o saldo mostrado já desconta tudo o que foi preenchido na tela.

// "3 meses (5 meses para média abaixo de 50 pç/mês)": os horizontes que o servidor usou.
function heliceHorizon({ items, parameters }) {
  const months = value => coverageNumber(value) + (value < 2 ? ' mês' : ' meses'), longest = Math.max(0, ...items.map(item => item.production_months ?? 0));
  return months(parameters.productionMonths) + (longest > parameters.productionMonths ? ' (' + months(longest) + ' para média abaixo de 50 pç/mês)' : '');
}
// Quanto sobra de cada bruto com as quantidades preenchidas (Map id da hélice → peças).
function heliceBatchBalance(items, quantities) {
  const balance = new Map();
  for (const item of items) for (const raw of item.raws) {
    if (raw.available === null) continue;
    const left = balance.get(raw.id) ?? raw.available;
    balance.set(raw.id, Math.round((left - (quantities.get(item.id) || 0) * (raw.per_piece ?? 0)) * 1e8) / 1e8);
  }
  return balance;
}
// Sugestões na ordem de prioridade, até onde o bruto alcança.
function heliceBatchFill(items) {
  const left = heliceBatchBalance(items, new Map()), quantities = new Map();
  for (const item of items) {
    if (!(item.suggested_op > 0) || item.issue) continue;
    const limit = Math.min(...item.raws.map(raw => Math.floor(left.get(raw.id) / raw.per_piece)));
    const quantity = Math.max(0, Math.min(item.suggested_op, limit));
    if (!quantity) continue;
    quantities.set(item.id, quantity);
    for (const raw of item.raws) left.set(raw.id, left.get(raw.id) - quantity * raw.per_piece);
  }
  return quantities;
}

// As mesmas urgentes da Análise vêm primeiro (e recebem bruto primeiro em Usar sugestões); em cada grupo vale a prioridade.
// Toda urgente aparece aqui: na lista ou, se faltar cadastro, entre as que não podem abrir OP.
function heliceBatchGroups(items) {
  const urgent = item => HeliceTableView.needsUrgentOrder(item), wanted = item => item.suggested_op > 0 || urgent(item);
  const urgentFirst = list => [...list.filter(urgent), ...list.filter(item => !urgent(item))];
  return {
    // Sem média, a sugestão cobre só o que já falta: a pessoa precisa saber quais são.
    unmeasured: items.filter(item => item.monthly_average === null || item.monthly_average === undefined),
    lines: urgentFirst(items.filter(item => wanted(item) && !item.issue)), blocked: urgentFirst(items.filter(item => wanted(item) && item.issue)),
    others: items.filter(item => !wanted(item) && !item.issue)
  };
}

async function renderHeliceBatch() {
  const host = $('content');
  installInfoTips();
  $('page-actions').innerHTML = '<button class="secondary" id="hb-back">Voltar</button>';
  $('hb-back').onclick = () => render();
  host.innerHTML = '<section class="sync-shell po-create hb-create"><p id="hb-loading" role="status" aria-live="polite">Calculando as OPs…</p><div id="hb-panel"></div></section>';
  const panel = $('hb-panel');
  let data, load;
  // Sem a carga por etapa a tela continua funcionando.
  try { [data, load] = await Promise.all([request('/api/catalog/orders/helices/suggestion'), request('/api/catalog/board/forecast').then(result => result.load, () => null)]); }
  catch (error) { if (host.contains(panel)) $('hb-loading').textContent = error.message; return; }
  if (!host.contains(panel)) return;
  $('hb-loading').remove();
  const items = data.items, byId = new Map(items.map(item => [item.id, item]));
  const { lines, blocked, others, unmeasured } = heliceBatchGroups(items), urgentTag = '<span class="helice-urgent-tag">Urgente</span>';
  const urgentLines = lines.filter(HeliceTableView.needsUrgentOrder), urgentBlocked = blocked.filter(HeliceTableView.needsUrgentOrder).length;
  const horizon = heliceHorizon(data);
  const rowMarkup = item => `<tr data-row="${escapeHtml(item.id)}"><td class="stock-number">${item.priority ?? '—'}</td>
    <td class="ba-name"><strong>${escapeHtml(item.sku)}</strong>${HeliceTableView.needsUrgentOrder(item) ? urgentTag : ''}<small>${escapeHtml(item.description)}</small></td>
    <td class="stock-number">${poPieces(item.incoming_quantity ?? 0)}</td><td class="stock-number">${poMonths(item.coverage_months)}</td>
    <td class="stock-number"><strong>${item.suggested_op > 0 ? poPieces(item.suggested_op) : '—'}</strong></td>
    <td class="hb-raw">${item.raws.map(raw => `<span>${escapeHtml(raw.sku)} <strong data-raw="${escapeHtml(raw.id)}"></strong></span>`).join('')}</td>
    <td class="stock-number"><input class="po-qty" type="number" min="0" max="1000000000" step="1" inputmode="numeric" data-product="${escapeHtml(item.id)}" aria-label="Quantidade da OP de ${escapeHtml(item.sku)}"></td>
    <td class="po-covers" data-covers="${escapeHtml(item.id)}"></td></tr>`;
  const groupRow = label => `<tr class="hb-group"><th colspan="8" scope="colgroup">${label}</th></tr>`;
  const urgentRow = urgentLines.length || urgentBlocked ? groupRow(`Urgentes · ${urgentLines.length + urgentBlocked}${urgentBlocked ? ` <small>${urgentBlocked === 1 ? '1 não pode' : urgentBlocked + ' não podem'} abrir OP ainda; veja o motivo no fim da tela</small>` : ''}`) : '';
  const listMarkup = urgentRow + urgentLines.map(rowMarkup).join('') + (urgentRow && lines.length > urgentLines.length ? groupRow(`Outras sugestões · ${lines.length - urgentLines.length}`) : '') + lines.slice(urgentLines.length).map(rowMarkup).join('');
  const canCreate = lines.length || others.length;
  panel.innerHTML = `<div class="sync-review-head"><div><h3>Colocar OP${infoIcon('Cada hélice preenchida vira uma OP; em branco fica de fora. Ao abrir, o bruto da BOM sai do estoque. Todas entram juntas: se faltar bruto em uma, nenhuma é aberta.', 'Como funciona')}</h3></div>
      ${lines.length ? `<span class="hb-fill"><button type="button" class="secondary" id="hb-fill">Usar sugestões</button>${infoIcon('Preenche primeiro as urgentes e depois as outras, pela prioridade, até onde o bruto em estoque alcança. Você pode alterar depois.', 'Usar sugestões')}</span>` : ''}</div>
    ${canCreate && load ? `<section class="lg-strip load-strip" aria-label="Carga por etapa, em meses"><h2>Carga em meses${infoIcon('Peças que ainda vão passar por cada etapa ÷ capacidade por mês, contando hélices e brutos em produção. Depois da seta, com as OPs preenchidas aqui. Em laranja, fila maior que o prazo de 1 mês da hélice. A capacidade é editada no Quadro de prioridades.', 'Carga por etapa')}</h2><span id="hb-load"></span><span class="lg-actions">${waitingButton(load)}</span></section>` : ''}
    ${canCreate ? `<div class="card table-wrap ba-table-wrap"><table class="ba-table"><thead><tr><th class="stock-number">Prio.</th><th>Hélice</th><th class="stock-number">Em produção</th>
        <th class="stock-number"><span class="ba-th">Cobertura${infoIcon('Estoque virtual ÷ média mensal, em meses. Já conta o que está em produção.', 'Cobertura')}</span></th>
        <th class="stock-number"><span class="ba-th">Sugestão${infoIcon('Coluna Colocar OP: média × ' + horizon + ' − estoque virtual, arredondada para cima em dezenas. Sem média de venda, é só o que já foi vendido e falta.', 'Sugestão')}</span></th>
        <th><span class="ba-th">Bruto livre${infoIcon('Estoque do bruto menos tudo o que está preenchido nesta tela, somando as hélices que usam o mesmo bruto.', 'Bruto livre')}</span></th>
        <th class="stock-number">Quantidade</th><th>Depois da OP</th></tr></thead>
      <tbody id="hb-rows">${lines.length ? listMarkup : urgentRow + '<tr id="hb-none"><td colspan="8">Nenhuma hélice com sugestão agora. Você pode incluir uma abaixo.</td></tr>'}</tbody></table></div>
    ${others.length ? `<div class="po-add"><label>Incluir outra hélice (sem sugestão)<select id="hb-add"><option value="">Escolha uma hélice…</option>${others.map(item => `<option value="${escapeHtml(item.id)}">${escapeHtml(item.sku)} · ${escapeHtml(item.description)}</option>`).join('')}</select></label></div>` : ''}`
      : '<p class="card op-panel">Nenhuma hélice disponível para abrir OP.</p>'}
    ${blocked.length ? `<details class="card sync-group hb-blocked"${lines.length && !urgentBlocked ? '' : ' open'}><summary><span>Não podem abrir OP ainda</span><span class="badge">${blocked.length}</span></summary>
      <ul>${blocked.map(item => `<li><strong>${escapeHtml(item.sku)}</strong>${HeliceTableView.needsUrgentOrder(item) ? urgentTag : ''}${item.suggested_op > 0 ? ` · sugestão ${poPieces(item.suggested_op)} pç` : ''} · ${escapeHtml(item.issue)}</li>`).join('')}</ul></details>` : ''}
    ${unmeasured.length ? `<details class="card sync-group hb-blocked"><summary><span>Sem média de venda</span><span class="badge">${unmeasured.length}</span></summary>
      <p>Hélice nova ou fora da planilha de médias: a sugestão cobre só o que já foi vendido e falta. Informe a quantidade desejada na linha dela.</p>
      <ul>${unmeasured.map(item => `<li><strong>${escapeHtml(item.sku)}</strong> · ${escapeHtml(item.description)} · ${item.virtual_quantity === null ? 'sem saldo informado' : item.virtual_quantity < 0 ? 'faltam ' + poPieces(-item.virtual_quantity) + ' pç' : 'sobram ' + poPieces(item.virtual_quantity) + ' pç'}</li>`).join('')}</ul></details>` : ''}
    ${canCreate ? `<div class="sync-actions po-create-actions"><span id="po-create-status" role="alert"></span><strong id="hb-total" role="status" aria-live="polite"></strong><button type="button" class="secondary" id="hb-cancel">Cancelar</button><button type="button" id="hb-confirm" disabled>Abrir OPs</button></div>` : ''}`;
  if (!canCreate) return;

  if (load?.waiting.length) panel.querySelector('[data-load-waiting]').onclick = () => openWaitingLots(load);
  const rows = $('hb-rows'), status = $('po-create-status'), confirmButton = $('hb-confirm');
  const inputs = () => [...rows.querySelectorAll('.po-qty')];
  // timer/generation: só a última conferência vale. payload: abertura enviada, repetida igual se a resposta se perder.
  let plan = null, timer, generation = 0, posting = false, payload = null;
  const read = () => inputs().map(input => ({ productId: input.dataset.product, quantity: input.validity.badInput ? NaN : Number(input.value) }));
  const check = async () => {
    const current = ++generation, wanted = read().filter(line => line.quantity !== 0);
    status.textContent = 'Conferindo os brutos…';
    try {
      const result = await request('/api/catalog/orders/helices/batch/preview', { method: 'POST', body: JSON.stringify({ lines: wanted }) });
      if (current !== generation || !rows.isConnected) return;
      // O saldo pode ter mudado desde a abertura da tela.
      const available = new Map(result.raws.map(raw => [raw.id, raw.available]));
      for (const item of items) for (const raw of item.raws) if (available.has(raw.id)) raw.available = available.get(raw.id);
      paint();
      plan = result.canOpen ? { lines: wanted, expectedPlan: result.planToken, requestId: poRequestId() } : null;
      status.textContent = result.canOpen ? '' : result.issues[0] + (result.issues.length > 1 ? ' E mais ' + (result.issues.length - 1) + '.' : '');
      confirmButton.disabled = !plan;
    } catch (error) { if (current === generation && rows.isConnected) status.textContent = error.message; }
  };
  const paint = () => {
    const quantities = new Map(read().map(line => [line.productId, line.quantity])), balance = heliceBatchBalance(items, quantities);
    inputs().forEach(input => {
      const item = byId.get(input.dataset.product), quantity = quantities.get(item.id), row = input.closest('tr');
      row.querySelectorAll('[data-raw]').forEach(cell => {
        const left = balance.get(cell.dataset.raw);
        cell.textContent = left < 0 ? 'faltam ' + poPieces(-left) : poPieces(left);
        cell.className = left < 0 || (left === 0 && !(quantity > 0)) ? 'hb-short' : '';
      });
      row.querySelector('[data-covers]').innerHTML = !(quantity > 0) ? '' : !item.monthly_average || item.virtual_quantity === null ? 'sem média ou saldo'
        : '<strong>' + poMonths((item.virtual_quantity + quantity) / item.monthly_average) + ' meses</strong>'
          + (quantity > Math.max(0, item.suggested_op ?? 0) ? '<small class="hb-short">acima do total de ' + poMonths(item.production_months) + '</small>' : '');
    });
    if (load) $('hb-load').innerHTML = stageLoadItems(load, stageLoadAdded(load, quantities), [4, 6, 7, 8]);
    const filled = [...quantities.values()].filter(quantity => quantity > 0);
    $('hb-total').textContent = filled.length ? filled.length + (filled.length === 1 ? ' OP' : ' OPs') + ' · ' + poPieces(filled.reduce((sum, value) => sum + value, 0)) + ' pç' : 'Nenhuma hélice preenchida';
  };
  const update = () => {
    clearTimeout(timer); generation++; plan = null; confirmButton.disabled = true; status.textContent = '';
    paint();
    const all = read();
    if (all.some(line => !Number.isSafeInteger(line.quantity) || line.quantity < 0)) { status.textContent = 'Informe quantidades inteiras.'; return; }
    if (all.some(line => line.quantity > 0)) timer = setTimeout(check, 350);
  };
  rows.oninput = update;
  // Enter passa para a próxima hélice; abrir as OPs só pelo botão.
  rows.onkeydown = event => {
    if (event.key !== 'Enter' || !event.target.matches('.po-qty')) return;
    event.preventDefault();
    const all = inputs();
    (all[all.indexOf(event.target) + 1] ?? confirmButton).focus();
  };
  if ($('hb-fill')) $('hb-fill').onclick = () => {
    const quantities = heliceBatchFill(lines);
    inputs().forEach(input => { input.value = quantities.get(input.dataset.product) ?? ''; });
    update();
    if (!quantities.size) status.textContent = 'Não há bruto em estoque para as hélices sugeridas.';
  };
  if ($('hb-add')) $('hb-add').onchange = event => {
    const item = byId.get(event.target.value);
    if (!item) return;
    $('hb-none')?.remove();
    rows.insertAdjacentHTML('beforeend', rowMarkup(item));
    event.target.selectedOptions[0].remove(); event.target.value = '';
    update(); inputs().at(-1).focus();
  };
  $('hb-cancel').onclick = () => render();
  const lock = value => {
    panel.querySelectorAll('input, select, #hb-fill, #hb-cancel').forEach(field => { field.disabled = value; });
    if ($('hb-back')) $('hb-back').disabled = value;
  };
  confirmButton.onclick = async () => {
    if (posting || !(payload ?? plan)) return;
    payload ??= plan; posting = true; confirmButton.disabled = true; status.textContent = 'Abrindo as OPs…';
    lock(true);
    try {
      const { orders } = await request('/api/catalog/orders/helices/batch', { method: 'POST', body: JSON.stringify(payload) });
      const pieces = orders.reduce((sum, order) => sum + order.quantity, 0);
      delete opViews['orders-helices']; // as OPs novas aparecem, qualquer que fosse o filtro
      await navigateErpPage('orders-helices');
      notify((orders.length === 1 ? orders[0].number + ' aberta' : orders.length + ' OPs abertas (' + orders[0].number + ' a ' + orders.at(-1).number + ')') + ': ' + poPieces(pieces) + ' peças.');
    } catch (error) {
      if (error.status && error.status < 500) { payload = null; plan = null; lock(false); status.textContent = error.message + ' Altere uma quantidade para conferir de novo.'; }
      else { status.textContent = 'Não foi possível confirmar a resposta. Clique novamente para repetir sem duplicar as OPs.'; confirmButton.disabled = false; }
    } finally { posting = false; }
  };
  update();
  inputs()[0]?.focus({ preventScroll: true });
}
