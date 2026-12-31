"use strict";
// Suprimentos → Gerar OP / Gerar OC, como nos brutos: lista sugerida, quantidade de cada item e um clique para Entradas Previstas.
// Produzido: uma OP por item. Revenda: todos os itens na mesma OC. O número sai do servidor (server/supply-program.js).
const supplyOrderText = value => !value ? 'Pedido sem número' : /^O[PC]S-/.test(value) ? value : 'Pedido ' + value;
function supplyOrderMessage({ ops = [], oc, lines, whole = [] }) {
  const spare = whole.length ? whole.map(item => supplyNumber(item.quantity) + ' de ' + item.sku).join(', ') + ': kit inteiro separado do estoque de juntas, sem pedido.' : '';
  const parts = [ops.length > 1 ? ops.length + ' OPs geradas (' + ops[0] + ' a ' + ops.at(-1) + ')' : ops.length ? ops[0] + ' gerada' : '', oc ? oc + ' gerada' : ''].filter(Boolean);
  if (!parts.length && spare) return spare;
  return parts.length ? parts.join(' e ') + ': ' + lines + (lines === 1 ? ' item em Entradas Previstas.' : ' itens em Entradas Previstas.') + (spare ? ' ' + spare : '') : 'O estoque de juntas cobre tudo. Nada a pedir.';
}

async function renderSupplyCreate(origin, startId = null) {
  const host = $('content'), made = origin === 'produzido', name = made ? 'OP' : 'OC';
  installInfoTips();
  $('page-actions').innerHTML = '<button class="secondary" id="sc-back">Voltar</button>';
  $('sc-back').onclick = () => render();
  host.innerHTML = '<section class="sync-shell po-create sc-create"><p id="sc-loading" role="status">Calculando as sugestões…</p><div id="sc-panel"></div></section>';
  const panel = $('sc-panel');
  let data;
  try { data = await request(SUPPLY_API); }
  catch (error) { if (host.contains(panel)) $('sc-loading').textContent = error.message; return; }
  if (!host.contains(panel)) return;
  $('sc-loading').remove();
  const items = data.rows.filter(row => row.programmed && row.origin === origin), byId = new Map(items.map(row => [row.id, row]));
  const lines = items.filter(row => row.suggested > 0 || row.id === startId), others = new Map(items.filter(row => !lines.includes(row)).map(row => [row.description + ' · ' + row.sku, row]));
  const cell = content => '<td class="stock-number">' + content + '</td>';
  const rowMarkup = row => '<tr><td>' + row.rank + '</td><td class="sp-item"><strong>' + escapeHtml(row.description) + (row.urgent ? ' <span class="helice-urgent-tag">Urgente</span>' : '') + '</strong><small>' + escapeHtml(row.sku) + ' · ' + escapeHtml(supplyWho(row.responsible)) + (row.kit ? ' · kit de ' + row.kit.length + ' peças' : '') + '</small></td>'
    + cell(row.free < 0 ? '<strong class="sp-bad">' + supplyNumber(row.free) + '</strong>' : supplyNumber(row.free)) + cell(row.on_order ? supplyNumber(row.on_order) : '—') + cell((row.monthly ? supplyNumber(row.monthly) : '—') + supplyUsed(row)) + cell(supplyMonths(row.coverage_incoming)) + cell(row.suggested ? '<strong>' + supplyNumber(row.suggested) + '</strong>' + (row.urgent ? '<small class="sp-bad">' + supplyNumber(Math.min(row.urgent, row.suggested)) + ' urgente</small>' : '') : '—')
    + cell('<input class="po-qty" type="number" min="0" max="1000000" step="1" inputmode="numeric" data-sc="' + escapeHtml(row.id) + '" aria-label="Quantidade da ' + name + ' de ' + escapeHtml(row.description) + '">') + '<td class="po-covers" data-covers="' + escapeHtml(row.id) + '"></td></tr>';
  const months = supplyNumber(data.program?.months);
  panel.innerHTML = '<div class="sync-review-head"><div><h3>Gerar ' + name + infoIcon((made ? 'Cada item preenchido vira uma OP com número próprio.' : 'Todos os itens preenchidos vão na mesma OC.') + ' Item em branco fica de fora. Tudo vai para Entradas Previstas.', 'Como funciona') + '</h3></div>' + (items.some(row => row.suggested) ? '<button type="button" class="secondary" id="sc-fill">Usar todas as sugestões</button>' : '') + '</div>'
    + (items.length ? '<div class="card table-wrap ba-table-wrap sp-table"><table class="ba-table"><thead id="sp-head"></thead><tbody id="sc-rows">' + (lines.map(rowMarkup).join('') || '<tr id="sc-none"><td colspan="9">Nenhuma sugestão agora. Você pode incluir um item abaixo.</td></tr>') + '</tbody></table></div>'
      + (others.size ? '<div class="po-add sc-add"><label>Incluir outro item (sem sugestão)<input id="sc-add" type="search" list="sc-others" placeholder="Descrição ou SKU" autocomplete="off"></label><datalist id="sc-others">' + [...others.keys()].map(text => '<option value="' + escapeHtml(text) + '"></option>').join('') + '</datalist></div>' : '')
      + '<div class="sync-actions po-create-actions"><span id="po-create-status" role="alert"></span><strong id="sc-total" role="status" aria-live="polite"></strong><button type="button" class="secondary" id="sc-cancel">Cancelar</button><button type="button" id="sc-confirm" disabled>Gerar ' + name + '</button></div>'
      : '<p class="card op-panel">Nenhum item ' + (made ? 'produzido' : 'de revenda') + ' na programação. Envie a planilha de suprimentos na Necessidade PCP.</p>');
  if (!items.length) return;

  const rows = $('sc-rows'), status = $('po-create-status'), confirmButton = $('sc-confirm'), requestId = buRequestId();
  const inputs = () => [...rows.querySelectorAll('[data-sc]')], read = () => inputs().map(input => ({ row: byId.get(input.dataset.sc), quantity: input.validity.badInput ? NaN : Number(input.value) })).filter(line => line.quantity !== 0);
  const update = () => {
    status.textContent = '';
    for (const input of inputs()) {
      const row = byId.get(input.dataset.sc), quantity = Number(input.value), lasts = supplyCoverage(row, row.virtual + row.used + quantity);
      rows.querySelector('[data-covers="' + CSS.escape(row.id) + '"]').innerHTML = !(quantity > 0) ? '' : !row.monthly || row.virtual === null ? 'sem média ou saldo' : '<strong>' + supplyMonths(lasts) + ' meses</strong>' + (quantity > row.suggested && lasts > data.program.months + 0.5 ? '<small class="sp-bad">acima de ' + supplyNumber(data.program.months + 0.5) + '</small>' : '');
    }
    const filled = read(), wrong = filled.some(line => !Number.isSafeInteger(line.quantity) || line.quantity < 0);
    if (wrong) status.textContent = 'Informe quantidades inteiras.';
    $('sc-total').textContent = filled.length ? supplyNumber(filled.length) + (filled.length === 1 ? ' item' : ' itens') : 'Nenhum item preenchido';
    confirmButton.textContent = 'Gerar ' + (made && filled.length > 1 ? filled.length + ' OPs' : name);
    confirmButton.disabled = wrong || !filled.length;
  };
  rows.oninput = update;
  // Ordenar só troca as linhas de lugar: o que já foi digitado continua.
  const arrange = () => rows.append(...sorted(inputs().map(input => byId.get(input.dataset.sc))).map(row => rows.querySelector('[data-sc="' + CSS.escape(row.id) + '"]').closest('tr')));
  const sorted = supplySort('create', [
    { label: 'Prio', first: 'asc', get: row => row.rank }, { label: 'Item', text: true, get: row => row.description }, { label: 'Livre', get: row => row.free, tip: 'Estoque físico menos o que já foi vendido. Conta o que já foi recebido e ainda não entrou no Tiny.' },
    { label: 'Previstas', get: row => row.on_order || null, tip: 'O que falta chegar das OPs e OCs em aberto.' }, { label: 'Média mês', get: row => row.monthly || null }, { label: 'Cobertura', get: row => row.coverage_incoming, tip: 'Em meses, contando o que já está em aberto e o que as OPs vão usar.' },
    { label: 'Sugestão', get: row => row.suggested || null, tip: months + ' meses × média + o que as OPs em aberto vão usar, além do uso que já está na média, − livre − previstas, arredondado para cima: ' + supplyNumber(data.program?.stock) + ' no estoque e ' + supplyNumber(data.program?.production) + ' em produção. Urgente é a parte que falta para 1 mês de estoque.' },
    { label: 'Quantidade' }, { label: 'Depois da ' + name, text: true }
  ], arrange);
  arrange();
  // Enter passa para o próximo item; gerar só pelo botão.
  rows.onkeydown = event => {
    if (event.key !== 'Enter' || !event.target.matches('[data-sc]')) return;
    event.preventDefault();
    const all = inputs();
    (all[all.indexOf(event.target) + 1] ?? confirmButton).focus();
  };
  if ($('sc-fill')) $('sc-fill').onclick = () => { for (const input of inputs()) { const { suggested } = byId.get(input.dataset.sc); if (suggested) input.value = suggested; } update(); };
  if ($('sc-add')) $('sc-add').oninput = event => {
    const row = others.get(event.target.value);
    if (!row) return;
    $('sc-none')?.remove();
    others.delete(event.target.value);
    [...$('sc-others').options].find(option => option.value === event.target.value)?.remove();
    event.target.value = '';
    rows.insertAdjacentHTML('beforeend', rowMarkup(row));
    update(); inputs().at(-1).focus();
  };
  $('sc-cancel').onclick = () => render();
  // O mesmo requestId vale para a tela toda: repetir depois de uma falha de rede não gera de novo.
  const send = async (filled, materials = []) => supplyOrderMessage(await request(SUPPLY_API + '/orders', { method: 'POST', body: JSON.stringify({ requestId, seenAt: data.seenAt, lines: filled.map(line => ({ sku: line.row.sku, quantity: line.quantity })), ...(materials.length ? { materials } : {}) }) }));
  const finish = () => navigateErpPage('orders-suprimentos'), lock = value => panel.querySelectorAll('input, button').forEach(field => { field.disabled = value; });
  confirmButton.onclick = async () => {
    const filled = read(), bom = filled.filter(line => made && !line.row.kit && line.row.has_bom).map(line => ({ sku: line.row.sku, quantity: line.quantity }));
    // OP com lista de materiais: mostra antes o que falta comprar; o que for pedido sai em uma OC junto.
    if (bom.length) {
      let list = null;
      supplyModal(confirmButton.textContent, '<div class="table-wrap sp-confirm"><table class="ba-table"><thead><tr><th>Item</th><th>Quem faz</th><th class="stock-number">Quantidade</th></tr></thead><tbody>' + filled.map(line => '<tr><td>' + escapeHtml(line.row.description) + '</td><td>' + escapeHtml(supplyWho(line.row.responsible)) + '</td>' + cell('<strong>' + supplyNumber(line.quantity) + '</strong>') + '</tr>').join('') + '</tbody></table></div><div id="sp-mat"></div>',
        () => send(filled, list.materials()), { label: confirmButton.textContent, after: finish });
      list = supplyMaterialList($('sp-mat'), { order: true });
      return list.load(bom);
    }
    lock(true); status.textContent = 'Gerando ' + name + '…';
    try { const message = await send(filled); await finish(); notify(message); }
    catch (error) {
      if (!panel.isConnected) return notify(error.message, true);
      status.textContent = error.message;
      if (error.status && error.status < 500) lock(false);
      else { status.textContent += ' Clique novamente para repetir sem duplicar.'; confirmButton.disabled = false; }
    }
  };
  const first = startId && inputs().find(input => input.dataset.sc === startId);
  if (first) first.value = byId.get(startId).suggested || '';
  update();
  (first || inputs()[0])?.focus({ preventScroll: !first });
  if (first) { first.scrollIntoView({ block: 'center' }); first.select(); }
}
