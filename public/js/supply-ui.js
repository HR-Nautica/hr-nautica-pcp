"use strict";
// Suprimentos: produtos que não são hélice, bruto nem bucha. Contas em server/supply-analysis.js e supply-program.js.
const SUPPLY_PAGE = 100, SUPPLY_API = '/api/catalog/analysis/suprimentos';
const supplyNumber = value => value === null || value === undefined ? '—' : Number(value).toLocaleString('pt-BR', { maximumFractionDigits: 2 });
const supplyMonths = value => value === null || value === undefined ? '—' : Number(value).toLocaleString('pt-BR', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const supplyDay = value => value ? value.split('-').reverse().join('/') : '—';
const supplyToday = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date());
const supplyMoment = value => new Date(value).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo', dateStyle: 'short', timeStyle: 'short' });
const supplyOrigins = { produzido: 'Produzido', revenda: 'Revenda' }, supplyOrderTypes = { produzido: 'OP · Produzido', revenda: 'OC · Revenda', material: 'OC · Material' };
const supplyWho = value => value ? value.toLocaleLowerCase('pt-BR').replace(/(^|\s)(?!e\s)\S/g, letter => letter.toLocaleUpperCase('pt-BR')) : 'Sem responsável';
const supplyMatch = (row, words) => words.every(word => (row.sku + ' ' + row.description).toLocaleLowerCase('pt-BR').includes(word));
const supplyWords = value => value.trim().toLocaleLowerCase('pt-BR').split(/\s+/).filter(Boolean);
const supplyTag = (origin, names = supplyOrderTypes) => origin ? '<span class="sp-tag sp-' + origin + '">' + names[origin] + '</span>' : '—';
const supplyOptions = (all, options) => '<option value="">' + all + '</option>' + options.map(([value, text]) => '<option value="' + escapeHtml(value) + '">' + escapeHtml(text) + '</option>').join('');

// Janela de confirmação: um envio por vez; em erro, a mesma solicitação pode ser repetida sem duplicar.
function supplyModal(title, body, save) {
  openModal(title, 'SUPRIMENTOS', body, () => {});
  let sending = false;
  $('modal-save').onclick = async event => {
    event.preventDefault();
    if (sending) return;
    sending = true;
    try { const message = await save(); $('modal').close(); await render(); notify(message); }
    catch (error) { notify(error.message, true); }
    finally { sending = false; }
  };
}

async function renderSupplyAnalysis() {
  const { rows, program, averages, nextOrder, missing } = await request(SUPPLY_API);
  if (document.querySelector('nav button.active')?.dataset.page !== 'analysis-suprimentos') return;
  installInfoTips();
  $('page-actions').innerHTML = '<button class="secondary" id="sp-sync">Atualizar PCP</button>' + (program ? '<button id="sp-send" disabled>Enviar pedido</button>' : '');
  $('sp-sync').onclick = () => openPcpUpdate();
  const short = row => row.sold > 0 && row.free !== null && row.free < 0, negative = row => row.physical !== null && row.physical < 0;
  const planned = rows.filter(row => row.programmed), blank = (program ? planned : rows).filter(row => row.physical === null || row.sold === null).length, quantities = new Map(), byId = new Map(rows.map(row => [row.id, row]));
  const whos = [...new Set(planned.map(row => row.responsible ?? ''))].sort((a, b) => a.localeCompare(b, 'pt-BR')).map(value => [value || '-', supplyWho(value)]);
  const stat = (label, count, tip, tone = '') => '<span class="lg-item' + (count ? tone : '') + '">' + label + ' <strong>' + supplyNumber(count) + '</strong>' + infoIcon(tip, label) + '</span>';
  const head = (label, tip) => '<th class="stock-number"><span class="ba-th">' + label + (tip ? infoIcon(tip, label) : '') + '</span></th>';
  const shown = [['need', 'Precisa enviar'], ['short', 'Em falta'], ['order', 'Com pedido em aberto'], ['negative', 'Estoque negativo'], ['out', 'Fora da programação']];
  $('content').innerHTML = (program ? '' : '<p class="card pb-warning">Estoque e vendido já vêm do Atualizar PCP. Envie uma vez a planilha de suprimentos para trazer quem faz cada item, os kits, a média atual e os pedidos em aberto.</p>')
    + (blank ? '<p class="card pb-warning">' + supplyNumber(blank) + (blank === 1 ? ' item está' : ' itens estão') + ' sem estoque ou vendido. Envie as duas planilhas em Atualizar PCP para preencher.</p>' : '')
    + '<section class="lg-strip" aria-label="Resumo dos suprimentos">' + (program ? stat('Produzidos', planned.filter(row => row.origin === 'produzido').length, 'Itens da Sheila e do Danilo sem "- RV" no nome, e o KIT BB (compramos os insumos e produzimos).')
    + stat('Revenda', planned.filter(row => row.origin === 'revenda').length, 'Comprar, embalar e revender: itens com "- RV" no nome e os do Alberto, como as capas de capô.')
    + stat('Precisa enviar', planned.filter(row => row.suggested).length, 'Itens que não chegam à cobertura desejada nem com os pedidos em aberto.') : '')
    + stat('Em falta', rows.filter(short).length, 'Vendido acima do estoque físico, com ou sem programação.', ' lg-short')
    + (missing.length ? stat('Sem cadastro', missing.length, 'Itens da planilha que não estão ativos em Cadastros → Produtos e por isso não aparecem na lista: ' + missing.slice(0, 40).join(', ') + (missing.length > 40 ? ' e mais ' + (missing.length - 40) : '') + '.', ' lg-short') : '')
    + '<span class="lg-actions">' + (program ? infoIcon('Estoque e vendido: Atualizar PCP. Média mensal: ' + (averages ? 'Atualizar PCP de ' + supplyMoment(averages.updatedAt) : 'planilha de suprimentos') + '. Itens, quem faz e kits: ' + program.fileName + ', enviada por ' + program.importedBy + ' em ' + supplyMoment(program.importedAt) + '.', 'Origem dos dados') : '') + (program ? '<button type="button" class="lg-link" id="sp-fill">Usar sugestões</button>' : '') + '<button type="button" class="lg-link" id="sp-sheet">Enviar planilha</button></span></section>'
    + '<section class="query-toolbar ba-toolbar sp-toolbar"><div class="ba-bar"><label class="ba-search">Buscar<input id="sp-search" type="search" placeholder="Descrição ou SKU" autocomplete="off"></label>'
    + (program ? '<label>Tipo<select id="sp-origin">' + supplyOptions('Todos', Object.entries(supplyOrigins)) + '</select></label><label>Quem faz<select id="sp-who">' + supplyOptions('Todos', whos) + '</select></label>' : '')
    + '<label>Mostrar<select id="sp-show">' + supplyOptions(program ? 'Programados' : 'Todos', program ? shown : shown.filter(([key]) => ['short', 'negative'].includes(key))) + '</select></label>'
    + (program ? '<label class="sp-months">Meses<input id="sp-months" type="number" min="0.5" max="24" step="0.5" value="' + program.months + '" aria-label="Cobertura desejada em meses"></label>' : '')
    + '<span class="ba-count" id="sp-count" role="status" aria-live="polite"></span>' + '</div></section>'
    + '<div class="card table-wrap ba-table-wrap sp-table" role="region" aria-label="Itens de suprimentos" tabindex="0"><table class="ba-table"><thead><tr><th title="Primeiro o que está em falta, pela maior quantidade; depois a menor cobertura; depois o menor estoque. 1 é o mais urgente.">Prio</th><th>Item</th><th>Quem faz</th>' + head('Estoque') + head('Vendido') + head('Livre', 'Estoque físico menos o que já foi vendido.')
    + head('Previstas', 'O que falta chegar das OPs e OCs em aberto. Para kit de juntas, quantos kits as peças pedidas completam.') + head('Média mês', averages ? 'Média mensal do Tiny, do último Atualizar PCP que trouxe a coluna preenchida.' : 'Média mensal da planilha de suprimentos. Passa a vir do Atualizar PCP quando a planilha do Tiny trouxer a coluna Média mensal preenchida.')
    + head('Cobertura', 'Livre ÷ média mensal, em meses. Depois da seta, contando o que já está em pedido.')
    + head('Sugestão', 'Meses desejados × média − livre − em pedido, arredondado para cima.') + '<th class="stock-number">Enviar</th></tr></thead><tbody id="sp-rows"></tbody></table></div><button type="button" class="secondary sp-more" id="sp-more" hidden>Mostrar mais</button>';
  $('sp-sheet').onclick = () => renderSupplyImport();
  const value = id => $(id)?.value ?? '';
  let limit = SUPPLY_PAGE;
  const filtered = () => {
    const words = supplyWords(value('sp-search')), origin = value('sp-origin'), who = value('sp-who'), show = value('sp-show');
    const test = { need: row => row.suggested > 0, short, order: row => row.on_order > 0, negative, out: row => !row.programmed }[show] ?? (row => !program || row.programmed);
    return rows.filter(row => test(row) && (!origin || row.origin === origin) && (!who || row.programmed && (row.responsible ?? '-') === who) && supplyMatch(row, words));
  };
  const total = () => {
    if (!$('sp-send')) return;
    $('sp-send').disabled = !quantities.size;
    $('sp-send').textContent = 'Enviar pedido' + (quantities.size ? ' (' + quantities.size + ')' : '');
  };
  const paint = () => {
    const found = filtered(), cell = (content, tone = '') => '<td class="stock-number' + tone + '">' + content + '</td>';
    $('sp-count').textContent = supplyNumber(found.length) + ' de ' + supplyNumber(rows.length);
    $('sp-rows').innerHTML = found.slice(0, limit).map(row => '<tr class="' + (short(row) || negative(row) ? 'sp-short' : '') + '"><td>' + (row.rank ?? '—') + '</td><td class="sp-item"><strong>' + escapeHtml(row.description) + '</strong><small>' + escapeHtml(row.sku) + (row.kit ? ' · kit de ' + row.kit.length + ' peças' : '') + (row.origin === 'produzido' && !row.kit ? row.has_bom ? ' · <button type="button" class="sp-mat-link" data-bom="' + escapeHtml(row.id) + '">Materiais</button>' : ' · sem lista de materiais' : '') + '</small></td>'
      + '<td class="sp-who">' + (row.programmed ? escapeHtml(supplyWho(row.responsible)) + '<small>' + supplyTag(row.origin, supplyOrigins) + '</small>' : '—') + '</td>'
      + cell(supplyNumber(row.physical) + (row.unit && !/^(pç|pc|un)$/i.test(row.unit) ? ' ' + escapeHtml(row.unit) : '')) + cell(supplyNumber(row.sold)) + cell('<strong>' + supplyNumber(row.free) + '</strong>') + cell(row.on_order ? supplyNumber(row.on_order) : '—') + cell(row.monthly ? supplyNumber(row.monthly) : '—')
      + cell(supplyMonths(row.coverage) + (row.on_order && row.monthly ? ' → ' + supplyMonths(row.coverage_incoming) : ''), row.suggested ? ' sp-low' : '') + cell(row.suggested ? '<strong>' + supplyNumber(row.suggested) + '</strong>' : '—')
      + cell(row.programmed ? '<input class="po-qty" type="number" min="0" step="1" inputmode="numeric" data-sp="' + escapeHtml(row.id) + '" value="' + (quantities.get(row.id) ?? '') + '" aria-label="Quantidade a enviar de ' + escapeHtml(row.description) + '">' : '') + '</tr>').join('')
      || '<tr><td colspan="11"><div class="compact-empty"><strong>' + (rows.length ? 'Nenhum item para os filtros escolhidos.' : 'Nenhum item cadastrado fora da linha de hélices.') + '</strong></div></td></tr>';
    $('sp-more').hidden = found.length <= limit;
    total();
  };
  const reset = () => { limit = SUPPLY_PAGE; paint(); };
  $('sp-search').oninput = reset;
  for (const id of ['sp-origin', 'sp-who', 'sp-show']) if ($(id)) $(id).onchange = reset;
  $('sp-more').onclick = () => { limit += SUPPLY_PAGE; paint(); };
  $('sp-rows').oninput = event => {
    const input = event.target.closest('[data-sp]'), quantity = input.valueAsNumber;
    if (input.validity.badInput || quantity > 0) quantities.set(input.dataset.sp, quantity); else quantities.delete(input.dataset.sp);
    total();
  };
  $('sp-rows').onclick = event => {
    const row = byId.get(event.target.closest('[data-bom]')?.dataset.bom), typed = row && quantities.get(row.id);
    if (row) openSupplyItemMaterials(row, typed > 0 ? typed : row.suggested || 1);
  };
  // Enter passa para o próximo item; o pedido só sai pelo botão.
  $('sp-rows').onkeydown = event => {
    if (event.key !== 'Enter' || !event.target.matches('[data-sp]')) return;
    event.preventDefault();
    const inputs = [...$('sp-rows').querySelectorAll('[data-sp]')];
    inputs[inputs.indexOf(event.target) + 1]?.focus();
  };
  if (program) {
    $('sp-fill').onclick = () => { filtered().filter(row => row.suggested).forEach(row => quantities.set(row.id, row.suggested)); paint(); };
    $('sp-months').onchange = async event => {
      const input = event.target;
      if (!input.reportValidity() || !Number.isFinite(input.valueAsNumber)) return;
      try { await request(SUPPLY_API + '/months', { method: 'PUT', body: JSON.stringify({ months: input.valueAsNumber }) }); await render(); notify('Cobertura desejada alterada.'); }
      catch (error) { notify(error.message, true); }
    };
    $('sp-send').onclick = () => {
      const lines = [...quantities].map(([id, quantity]) => ({ row: byId.get(id), quantity }));
      if (lines.some(line => !Number.isSafeInteger(line.quantity) || line.quantity <= 0)) return notify('Informe quantidades inteiras.', true);
      const made = lines.filter(line => line.row.origin === 'produzido' && !line.row.kit).map(line => ({ sku: line.row.sku, quantity: line.quantity }));
      lines.sort((a, b) => supplyWho(a.row.responsible).localeCompare(supplyWho(b.row.responsible), 'pt-BR'));
      const payload = { requestId: buRequestId(), lines: lines.map(line => ({ sku: line.row.sku, quantity: line.quantity })) }, kits = lines.some(line => line.row.kit);
      let materials = null;
      supplyModal('Pedido ' + nextOrder + ' para Entradas Previstas', '<div class="table-wrap sp-confirm"><table class="ba-table"><thead><tr><th>Item</th><th>Quem faz</th><th class="stock-number">Quantidade</th></tr></thead><tbody>'
        + lines.map(line => '<tr><td>' + escapeHtml(line.row.description) + '</td><td>' + escapeHtml(supplyWho(line.row.responsible)) + '</td><td class="stock-number"><strong>' + supplyNumber(line.quantity) + '</strong></td></tr>').join('') + '</tbody></table></div>'
        + (kits ? '<p>Kit de juntas: usa primeiro o estoque secundário das peças e pede só o que falta.</p>' : '') + (made.length ? '<div id="sp-mat"></div>' : ''), async () => {
        const extra = materials?.materials() ?? [];
        const result = await request(SUPPLY_API + '/orders', { method: 'POST', body: JSON.stringify({ ...payload, ...(extra.length ? { materials: extra } : {}) }) });
        return 'Pedido ' + result.number + ' enviado com ' + result.lines + (result.lines === 1 ? ' item.' : ' itens.');
      });
      if (made.length) { materials = supplyMaterialList($('sp-mat'), { order: true }); materials.load(made); }
    };
  }
  paint();
}

// Planilha de suprimentos: confere antes de gravar.
function renderSupplyImport() {
  $('page-actions').innerHTML = '<button class="secondary" id="sp-back">Voltar</button>';
  $('sp-back').onclick = () => render();
  $('content').innerHTML = '<section class="sync-shell"><div class="card sync-upload"><label class="sync-drop"><strong>Planilha de suprimentos</strong><span>Necessidade PCP … Suprimentos (.xlsm ou .xlsx): itens, quem faz, médias, kits, Entradas Previstas e Entradas OK</span><input id="sp-file" type="file" accept=".xlsx,.xlsm" aria-label="Planilha de suprimentos"><span class="secondary sync-choose">Selecionar</span></label></div>'
    + '<p id="sp-status" role="status" aria-live="polite"></p><div id="sp-preview"></div></section>';
  const input = $('sp-file'), status = $('sp-status'), panel = $('sp-preview'), metric = (label, value) => '<div class="card sync-metric"><small>' + label + '</small><strong>' + value + '</strong></div>';
  input.onchange = async () => {
    const file = input.files[0];
    if (!file) return;
    panel.innerHTML = ''; status.textContent = 'Lendo planilha…';
    try {
      if (file.size > 15000000) throw new Error('O arquivo excede 15 MB.');
      const fileBase64 = await new Promise((resolve, reject) => { const reader = new FileReader(); reader.onload = () => resolve(String(reader.result).split(',')[1]); reader.onerror = () => reject(new Error('Não foi possível ler o arquivo.')); reader.readAsDataURL(file); });
      const payload = { fileBase64, fileName: file.name }, plan = await request(SUPPLY_API + '/planilha/preview', { method: 'POST', body: JSON.stringify(payload) });
      if (!panel.isConnected) return;
      panel.innerHTML = '<div class="sync-review-head"><div><h3>Confira antes de confirmar</h3><p>' + escapeHtml(plan.fileName) + '</p></div><span class="badge warn">Nada foi gravado ainda</span></div><div class="sync-metrics">'
        + metric('Produzidos', supplyNumber(plan.made)) + metric('Revenda', supplyNumber(plan.resale)) + metric('Itens com média', supplyNumber(plan.averages)) + metric('Entradas Previstas', plan.withOrders ? supplyNumber(plan.openLines) : 'Mantidas') + metric('Entradas OK', plan.received ? supplyNumber(plan.received) : 'Mantidas') + '</div>'
        + '<p>' + (plan.withOrders ? 'Os pedidos em aberto entram no sistema e o próximo pedido será o ' + escapeHtml(plan.nextOrder) + '. Depois do primeiro envio ou recebimento feito aqui, a planilha passa a atualizar só itens, responsáveis, médias e kits.' : 'Atualiza itens, responsáveis, médias e kits. Os pedidos em aberto do sistema não mudam.') + '</p>'
        + (plan.unknown.length ? '<details class="card sync-group"><summary><span>Da planilha, sem cadastro no sistema</span><span class="badge">' + plan.unknown.length + '</span></summary><ul>' + plan.unknown.map(item => '<li><strong>' + escapeHtml(item.sku) + '</strong> · ' + escapeHtml(item.description) + '</li>').join('') + '</ul></details>' : '')
        + '<div class="sync-actions"><button class="secondary" id="sp-cancel">Cancelar</button><button id="sp-confirm">Confirmar</button></div>';
      status.textContent = '';
      $('sp-cancel').onclick = () => render();
      $('sp-confirm').onclick = async () => {
        $('sp-confirm').disabled = true; status.textContent = 'Salvando…';
        try { await request(SUPPLY_API + '/planilha', { method: 'POST', body: JSON.stringify({ ...payload, expectedPlan: plan.planToken }) }); await render(); notify('Programação de suprimentos atualizada.'); }
        catch (error) { status.textContent = error.message; if ($('sp-confirm')) $('sp-confirm').disabled = false; }
      };
    } catch (error) { status.textContent = error.message; }
    finally { input.value = ''; }
  };
}

// Listas como os PDFs da planilha: "Danilo e Montagem" sai na lista do Danilo e na da Sheila.
function supplyLists(lines) {
  const danilo = who => (who ?? '').startsWith('DANILO'), lists = [];
  if (lines.some(line => line.responsible === 'SHEILA' || danilo(line.responsible))) lists.push(['Sheila', who => who === 'SHEILA' || who === 'DANILO E MONTAGEM'], ['Danilo', danilo]);
  for (const who of [...new Set(lines.map(line => line.responsible))].filter(who => who !== 'SHEILA' && !danilo(who))) lists.push([supplyWho(who), other => other === who]);
  return lists.sort((a, b) => a[0].localeCompare(b[0], 'pt-BR'));
}

async function renderSupplyOrders() {
  const { lines, secondary, program } = await request(SUPPLY_API + '/orders');
  if (document.querySelector('nav button.active')?.dataset.page !== 'orders-suprimentos') return;
  installInfoTips();
  const lists = supplyLists(lines), now = Date.now(), days = line => line.date ? Math.max(0, Math.floor((now - new Date(line.date + 'T00:00:00-03:00')) / 86400000)) : null;
  $('page-actions').innerHTML = (secondary.length ? '<button class="secondary" id="sp-spare">Estoque de juntas</button>' : '') + (lines.length ? '<button class="secondary" id="sp-print">Imprimir lista</button><button class="secondary" id="sp-need">Materiais</button>' : '') + '<button id="sp-new">Novo pedido</button>';
  if (lines.length) $('sp-need').onclick = () => openSupplyOpenMaterials();
  $('sp-new').onclick = () => navigateErpPage('analysis-suprimentos');
  if (secondary.length) $('sp-spare').onclick = () => openSupplySpare(secondary);
  if (!lines.length) {
    $('content').innerHTML = '<div class="card compact-empty sp-orders"><strong>Nenhuma entrada prevista.</strong><p>' + (program ? 'Preencha as quantidades na Necessidade PCP e envie.' : 'Envie a planilha de suprimentos na Necessidade PCP para trazer os pedidos em aberto.') + '</p></div>';
    return;
  }
  $('content').innerHTML = '<section class="query-toolbar ba-toolbar sp-toolbar"><div class="ba-bar"><label class="ba-search">Buscar<input id="sp-search" type="search" placeholder="Item, SKU ou nº do pedido" autocomplete="off"></label>'
    + '<label>Lista de<select id="sp-who">' + supplyOptions('Todos', lists.map(([name]) => [name, name])) + '</select></label><label>Tipo<select id="sp-origin">' + supplyOptions('Todos', Object.entries(supplyOrderTypes)) + '</select></label><span class="ba-count" id="sp-count" role="status" aria-live="polite"></span></div></section>'
    + '<div class="card table-wrap ba-table-wrap sp-table" role="region" aria-label="Pedidos de suprimentos em aberto" tabindex="0"><table class="ba-table"><thead><tr><th title="Posição do item na Necessidade PCP: 1 é o mais urgente.">Prio</th><th>Item</th><th>Quem faz</th><th>Pedido</th><th>Previsão</th><th class="stock-number">Dias em aberto</th><th class="stock-number">Pedida</th><th class="stock-number">Falta receber</th><th><span class="sr-only">Ações</span></th></tr></thead><tbody id="sp-rows"></tbody></table></div>';
  const filtered = () => {
    const words = supplyWords($('sp-search').value), list = lists.find(([name]) => name === $('sp-who').value), origin = $('sp-origin').value;
    return lines.filter(line => (!list || list[1](line.responsible)) && (!origin || line.origin === origin) && supplyMatch({ sku: line.sku + ' ' + (line.order ?? ''), description: line.description }, words));
  };
  const paint = () => {
    const found = filtered(), cell = content => '<td class="stock-number">' + content + '</td>';
    $('sp-count').textContent = supplyNumber(found.length) + ' de ' + supplyNumber(lines.length);
    $('sp-rows').innerHTML = found.map(line => '<tr><td>' + (line.priority ?? '—') + '</td><td class="sp-item"><strong>' + escapeHtml(line.description) + '</strong><small>' + escapeHtml(line.sku) + (line.kit ? ' · kit ' + escapeHtml(line.kit) : '') + '</small></td><td class="sp-who">' + escapeHtml(supplyWho(line.responsible)) + '<small>' + supplyTag(line.origin) + '</small></td>'
      + '<td>' + escapeHtml(line.order ?? 'Sem número') + '<small>' + (line.date ? supplyDay(line.date) : 'Sem data') + '</small></td><td><input class="sp-due' + (line.due && line.due < supplyToday() ? ' sp-late' : '') + '" type="date" data-due="' + line.id + '" value="' + (line.due ?? '') + '" aria-label="Previsão de entrega de ' + escapeHtml(line.description) + '"></td>' + cell(days(line) ?? '—') + cell(supplyNumber(line.ordered)) + cell('<strong>' + supplyNumber(line.pending) + '</strong> ' + escapeHtml(line.unit ?? ''))
      + '<td class="row-actions"><button class="secondary" data-receive="' + line.id + '">Dar entrada</button><button class="lg-link" data-cancel="' + line.id + '" aria-label="Cancelar ' + escapeHtml(line.description) + '">Cancelar</button></td></tr>').join('')
      || '<tr><td colspan="9"><div class="compact-empty"><strong>Nenhum pedido para os filtros escolhidos.</strong></div></td></tr>';
  };
  $('sp-search').oninput = paint; $('sp-who').onchange = paint; $('sp-origin').onchange = paint;
  $('sp-print').onclick = () => printSupplyList($('sp-who').value, filtered().map(line => ({ ...line, days: days(line) })));
  $('sp-rows').onchange = async event => {
    const input = event.target.closest('[data-due]'), line = lines.find(item => item.id === input?.dataset.due);
    if (!line || input.validity.badInput) return;
    try { line.due = (await request(SUPPLY_API + '/orders/' + line.id + '/due', { method: 'POST', body: JSON.stringify({ requestId: buRequestId(), pending: line.pending, due: input.value || null }) })).due; input.classList.toggle('sp-late', Boolean(line.due) && line.due < supplyToday()); notify('Previsão salva.'); }
    catch (error) { input.value = line.due ?? ''; notify(error.message, true); }
  };
  $('sp-rows').onclick = event => {
    const button = event.target.closest('button'), line = lines.find(item => item.id === (button?.dataset.receive ?? button?.dataset.cancel));
    if (!line) return;
    const base = { requestId: buRequestId(), pending: line.pending }, about = '<p><strong>' + escapeHtml(line.description) + '</strong><br>' + escapeHtml(line.order ? 'Pedido ' + line.order + ' · ' : '') + 'faltam ' + supplyNumber(line.pending) + '</p>';
    if (button.dataset.cancel) return supplyModal('Cancelar o que falta deste item?', about + '<p>O item sai dos pedidos em aberto e volta a contar na sugestão.</p>', async () => { await request(SUPPLY_API + '/orders/' + line.id + '/cancel', { method: 'POST', body: JSON.stringify(base) }); return 'Item cancelado.'; });
    supplyModal('Dar entrada', about + '<label>Quantidade recebida<input id="sp-got" type="number" min="0.001" step="' + (supplyIsPiece(line.unit) ? 1 : 0.001) + '" inputmode="decimal" value="' + line.pending + '" required></label><p class="order-suggestion" id="sp-left" role="status"></p><p>O estoque sobe quando a entrada for lançada no Tiny e o PCP for atualizado.</p>', async () => {
      const quantity = $('sp-got').valueAsNumber;
      if (!(quantity > 0) || supplyIsPiece(line.unit) && !Number.isSafeInteger(quantity)) throw new Error('Informe uma quantidade ' + (supplyIsPiece(line.unit) ? 'inteira.' : 'maior que zero.'));
      const result = await request(SUPPLY_API + '/orders/' + line.id + '/receive', { method: 'POST', body: JSON.stringify({ ...base, quantity }) });
      return result.left ? 'Entrada parcial em Entradas OK: ficam ' + supplyNumber(result.left) + ' em aberto.' : 'Item movido para Entradas OK.';
    });
    const left = () => { const difference = line.pending - $('sp-got').valueAsNumber; $('sp-left').textContent = difference > 0 ? 'Ficam ' + supplyNumber(difference) + ' em aberto.' : difference < 0 ? supplyNumber(-difference) + ' a mais que o pedido.' : 'Encerra este item do pedido.'; };
    $('sp-got').oninput = left; left(); $('sp-got').select();
  };
  paint();
}

function openSupplySpare(secondary) {
  const requestId = buRequestId();
  supplyModal('Estoque secundário de juntas', '<p>Peças avulsas guardadas para montar kits. O pedido de kit usa estas primeiro.</p><div class="table-wrap sp-confirm"><table class="ba-table"><tbody>'
    + secondary.map(part => '<tr><td>' + escapeHtml(part.description) + '<small>' + escapeHtml(part.sku) + '</small></td><td class="stock-number"><input class="po-qty" type="number" min="0" step="1" inputmode="numeric" data-spare="' + escapeHtml(part.sku) + '" value="' + part.quantity + '" aria-label="Estoque de ' + escapeHtml(part.description) + '"></td></tr>').join('') + '</tbody></table></div>', async () => {
    const before = new Map(secondary.map(part => [part.sku, part.quantity])), changed = [...document.querySelectorAll('[data-spare]')].map(input => [input.dataset.spare, input.valueAsNumber]).filter(([sku, quantity]) => quantity !== before.get(sku));
    if (!changed.length) throw new Error('Nenhuma quantidade alterada.');
    await request(SUPPLY_API + '/secondary', { method: 'PUT', body: JSON.stringify({ requestId, stock: Object.fromEntries(changed) }) });
    return 'Estoque de juntas atualizado.';
  });
}

// Mesmas colunas do PDF da planilha; "Salvar como PDF" fica na própria janela de impressão.
function printSupplyList(name, lines) {
  if (!lines.length) return notify('Nenhum pedido para imprimir.', true);
  const title = 'Entradas previstas' + (name ? ' · ' + name : '') + ' · ' + new Date().toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' });
  const cells = values => '<tr>' + values.map(value => '<td>' + escapeHtml(value ?? '') + '</td>').join('') + '</tr>';
  document.getElementById('sp-print-frame')?.remove();
  const frame = Object.assign(document.createElement('iframe'), { id: 'sp-print-frame', title });
  frame.setAttribute('aria-hidden', 'true'); frame.style.cssText = 'position:fixed;width:0;height:0;border:0';
  frame.onload = () => { const previous = document.title; document.title = title.replace(/[·/]/g, '-'); frame.contentWindow.focus(); frame.contentWindow.print(); document.title = previous; };
  frame.srcdoc = '<!doctype html><title>' + escapeHtml(title) + '</title><style>@page{size:A4 landscape;margin:10mm}body{font:12px Arial}h1{font-size:16px}table{width:100%;border-collapse:collapse}th,td{border:1px solid #999;padding:4px 6px;text-align:left}tr{break-inside:avoid}</style><h1>' + escapeHtml(title) + '</h1><table><thead><tr>'
    + ['Descrição', 'SKU', 'Qtde', 'UN', 'Prio', 'Quem faz', 'Data do pedido', 'Dias em aberto'].map(text => '<th>' + text + '</th>').join('') + '</tr></thead><tbody>'
    + lines.map(line => cells([line.description, line.sku, supplyNumber(line.pending), line.unit, line.priority, supplyWho(line.responsible), line.date ? supplyDay(line.date) : '', line.days])).join('') + '</tbody></table>';
  document.body.appendChild(frame);
}
