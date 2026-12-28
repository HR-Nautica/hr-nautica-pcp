"use strict";
// Análise de Produção → Buchas: estoque (Finalizada), em produção por etapa, consumo, cobertura, sugestão de OP e latão.
// Usa infoIcon/installInfoTips da tela de Brutos (mesmo padrão visual).

const buPieces = value => value === null || value === undefined ? '—' : Number(value).toLocaleString('pt-BR', { maximumFractionDigits: 1 });
const buMonths = value => value === null || value === undefined ? 'sem consumo' : Number(value).toLocaleString('pt-BR', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const buMeters = value => value === null || value === undefined ? '—' : Number(value).toLocaleString('pt-BR', { maximumFractionDigits: 2 }) + ' m';
const buRequestId = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('');

async function renderBuchaAnalysis() {
  const data = await request('/api/catalog/analysis/buchas');
  if (document.querySelector('nav button.active')?.dataset.page !== 'analysis-buchas') return;
  installInfoTips();
  const host = $('content');
  const settings = data.parameters, months = settings.targetMonths;
  const lataoToBuy = data.latao.filter(row => row.bars > 0).length;
  $('page-actions').innerHTML = (data.latao.length ? '<button id="bu-new-po">Gerar OC de latão' + (lataoToBuy ? ' (' + lataoToBuy + ')' : '') + '</button>' : '')
    + (data.missingModels ? '<button class="secondary" id="bu-register">Cadastrar buchas faltantes (' + data.missingModels + ')</button>' : '')
    + (!data.initialImport && data.planilha ? '<button class="secondary" id="bu-import">Carga inicial das buchas</button>' : '')
    + (data.planilha && !data.buchaDebit ? '<button class="secondary" id="bu-inventory">Fazer inventário e ligar baixa</button>' : '')
    + '<details class="ba-menu"><summary class="secondary">Mais ações</summary><div role="menu">'
    + (data.buchaDebit ? '<button type="button" role="menuitem" id="bu-inventory">Inventário de buchas</button>' : '')
    + '<button type="button" role="menuitem" id="bu-planilha">' + (data.planilha ? 'Atualizar dados da planilha' : 'Carregar dados da planilha') + '</button>'
    + '<button type="button" role="menuitem" id="bu-sync">Atualizar PCP</button></div></details>';
  const menu = $('page-actions').querySelector('.ba-menu');
  menu.querySelectorAll('button').forEach(button => button.addEventListener('click', () => { menu.open = false; }));
  if ($('bu-inventory')) $('bu-inventory').onclick = () => openBuchaInventory(data);
  $('bu-planilha').onclick = () => renderBuchaUpload('planilha');
  if ($('bu-new-po')) $('bu-new-po').onclick = () => renderLataoOrderCreate();
  $('bu-sync').onclick = () => openPcpUpdate();
  if ($('bu-import')) $('bu-import').onclick = () => renderBuchaUpload('import');
  if ($('bu-register')) $('bu-register').onclick = () => registerMissingBuchas().catch(error => notify(error.message, true));

  if (!data.planilha) {
    host.innerHTML = '<div class="card op-panel"><strong>Carregue os dados das buchas da planilha.</strong><p class="analysis-hint">Use Mais ações → Carregar dados da planilha com a PCP (aba Estoque Buchas): a lista das buchas, as hélices que usam cada uma e o latão.</p></div>';
    return;
  }
  const tips = {
    finalizada: 'Estoque físico: buchas finalizadas. ' + (data.buchaDebit ? 'Saem do estoque ao registrar o Embuchamento da hélice (aprovadas e refugo). Negativo: conferir no inventário.' : 'A baixa no Embuchamento só começa depois do inventário.'),
    in_production: 'OPs de bucha aguardando matéria-prima, em Usinagem, Vulcanização, Aguardando recebimento e Em retrabalho.',
    consumption: 'Soma da média mensal das hélices que usam a bucha × buchas por hélice.',
    coverage: 'Finalizada ÷ consumo mensal.',
    virtual: '(Finalizada + em produção) ÷ consumo mensal.',
    critical: 'Hélices com cobertura abaixo de 1 mês: buchas × (média − Estoque 1). Urgente quando estoque + vulcanização + a receber + retrabalho não cobre essa necessidade.',
    need: 'Consumo × meses − (finalizada + em produção), arredondado para cima em dezenas (como a planilha).'
  };
  const total = key => data.rows.reduce((sum, row) => sum + (row[key] ?? 0), 0);
  const pending = [data.brutoPlanilha ? '' : 'Médias das hélices da planilha não carregadas (Análise → Brutos → Atualizar médias pela planilha).',
    data.initialImport ? '' : 'Carga inicial das buchas não feita: estoque e OPs da planilha ainda não estão no sistema.'].filter(Boolean);
  const sources = 'Dados das buchas: ' + data.planilha.fileName + ' (' + data.planilha.buchas + ' buchas, ' + data.planilha.helices + ' hélices), atualizado por ' + data.planilha.importedBy + ' em ' + new Date(data.planilha.importedAt).toLocaleDateString('pt-BR') + '.';
  const saved = data.updatedAt ? 'Salvo por ' + (data.updatedBy ?? '') + ' em ' + new Date(data.updatedAt).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' }) + '.' : 'Valor padrão, ainda não salvo.';
  host.innerHTML = (data.buchaDebit ? '' : '<p class="card pb-warning bu-debit-off"><strong>Baixa desligada:</strong> o Embuchamento ainda não tira buchas do estoque. ' + (data.initialImport ? '' : 'Faça a carga inicial e depois o inventário. ') + 'O primeiro inventário liga a baixa.</p>')
    + '<section class="pb-summary ba-summary" aria-label="Resumo das buchas">'
    + '<div class="stock-stat"><small>Estoque (finalizada) ' + infoIcon(tips.finalizada, 'Estoque') + '</small><strong>' + buPieces(total('finalizada')) + ' pç</strong></div>'
    + '<div class="stock-stat"><small>OP em aberto ' + infoIcon('OPs aguardando matéria-prima e em Usinagem (na planilha: OP em aberto, ENTREGUE vazio).', 'OP em aberto') + '</small><strong>' + buPieces(total('open_orders')) + ' pç</strong></div>'
    + '<div class="stock-stat"><small>Vulcanização · retrabalho ' + infoIcon('Peças em Vulcanização (Para vulcanizar) e Em retrabalho. Aguardando recebimento: ' + buPieces(total('recebimento')) + ' pç. Em produção total: ' + buPieces(total('in_production')) + ' pç.', 'Vulcanização e retrabalho') + '</small><strong>' + buPieces(total('vulcanizacao')) + ' · ' + buPieces(total('retrabalho')) + ' pç</strong></div>'
    + '<div class="stock-stat"><small>Consumo mensal ' + infoIcon(tips.consumption, 'Consumo mensal') + '</small><strong>' + buPieces(total('consumption')) + ' pç</strong></div>'
    + '<div class="stock-stat"><small>A produzir ' + infoIcon(tips.need, 'A produzir') + '</small><strong>' + buPieces(total('need')) + ' pç</strong></div></section>'
    + '<section class="query-toolbar ba-toolbar"><div class="ba-bar">'
    + '<form id="bu-params" class="ba-months"><label>Meses de cobertura<input id="bu-months" type="number" min="0.1" max="120" step="0.1" value="' + months + '" required></label><button type="submit" class="secondary" id="bu-save">Salvar</button>' + infoIcon(saved, 'Cobertura desejada') + '</form>'
    + '<label class="ba-search">Buscar<input id="bu-search" type="search" placeholder="Bucha ou hélice" autocomplete="off"></label>'
    + '<label class="check"><input type="checkbox" id="bu-need"> Com OP a gerar</label><label class="check"><input type="checkbox" id="bu-urgent"> Urgentes</label>'
    + '<span class="ba-count" id="bu-count" role="status" aria-live="polite"></span>'
    + (pending.length ? infoIcon(pending.join(' '), 'Cargas pendentes', 'warn') : '') + infoIcon(sources, 'Origem dos dados')
    + '<span class="ba-status" id="bu-status" role="status" aria-live="polite"></span></div></section>'
    + '<div class="card table-wrap ba-table-wrap" role="region" aria-label="Buchas" tabindex="0"><table class="ba-table"><thead id="bu-head"></thead><tbody id="bu-rows"></tbody></table></div>'
    + lataoSectionMarkup(data);

  let term = '', onlyNeed = false, onlyUrgent = false;
  // Ordenação por coluna, como na Análise de Brutos: clicar alterna o sentido; Bucha em A–Z; vazios sempre no fim.
  const columns = [
    ['priority', 'Prio.', ''], ['code', 'Bucha', ''], ['finalizada', 'Finalizada', tips.finalizada], ['open_orders', 'OP em aberto', 'OPs aguardando matéria-prima e em Usinagem.'],
    ['vulcanizacao', 'Vulcanização', 'Peças em Vulcanização (Para vulcanizar).'], ['retrabalho', 'Em retrabalho', 'Peças em retrabalho.'], ['consumption', 'Consumo mensal', tips.consumption],
    ['coverage', 'Cobertura', tips.coverage], ['virtual_coverage', 'Cob. virtual', tips.virtual], ['critical', 'Nec. crítica', tips.critical], ['need', 'Sugestão OP', tips.need]
  ];
  let sort = { key: 'priority', desc: false };
  const sorted = rows => [...rows].sort((a, b) => {
    const x = a[sort.key] ?? null, y = b[sort.key] ?? null;
    if ((x === null) !== (y === null)) return x === null ? 1 : -1;
    const order = typeof x === 'string' ? x.localeCompare(y, 'pt-BR', { numeric: true }) : (x ?? 0) - (y ?? 0);
    return (sort.desc ? -order : order) || a.priority - b.priority;
  });
  const head = () => '<tr>' + columns.map(([key, label, tip]) => {
    const active = sort.key === key, text = key === 'code';
    const next = active && !sort.desc ? (text ? 'Z a A' : 'decrescente') : (text ? 'A a Z' : 'crescente');
    return '<th class="' + (text ? '' : 'stock-number') + '" aria-sort="' + (active ? (sort.desc ? 'descending' : 'ascending') : 'none') + '"><span class="ba-th">'
      + '<button type="button" class="stock-sort" data-bu-sort="' + key + '" aria-label="Ordenar por ' + label + ': ' + next + '"><span>' + label + '</span><span class="stock-sort-arrow" aria-hidden="true">' + (active ? (sort.desc ? '↓' : '↑') : '↕') + '</span></button>'
      + infoIcon(tip, label) + '</span></th>';
  }).join('') + '<th><span class="sr-only">Ações</span></th></tr>';
  const paint = () => {
    const needle = term.trim().toLocaleLowerCase('pt-BR');
    const rows = data.rows.filter(row => (!onlyNeed || row.need > 0) && (!onlyUrgent || row.urgent) &&
      (!needle || [row.code, row.description, ...row.used_by].some(value => String(value ?? '').toLocaleLowerCase('pt-BR').includes(needle))));
    $('bu-count').textContent = rows.length + ' de ' + data.rows.length;
    $('bu-head').innerHTML = head();
    $('bu-head').querySelectorAll('[data-bu-sort]').forEach(button => {
      button.onclick = () => {
        sort = { key: button.dataset.buSort, desc: sort.key === button.dataset.buSort && !sort.desc };
        paint();
        $('bu-head').querySelector('[data-bu-sort="' + sort.key + '"]')?.focus();
      };
    });
    $('bu-rows').innerHTML = sorted(rows).map(row => {
      const tone = row.urgent || (row.coverage !== null && row.coverage < 1) ? 'pb-danger' : row.coverage !== null && row.coverage < months ? 'pb-warn' : 'pb-calm';
      const action = row.registered && !row.issue ? '<button class="secondary" data-bu-op="' + escapeHtml(row.product_id) + '" data-code="' + escapeHtml(row.code) + '">' + (row.need > 0 ? 'Abrir OP de ' + buPieces(row.need) : 'Abrir OP') + '</button>' : infoIcon(row.issue, 'Pendência', 'warn');
      const latao = (row.latao ?? []).map(item => item.diameter + ' × ' + item.length_mm + ' mm (' + item.pieces_per_bar + ' pç/barra)').join(' · ');
      return '<tr class="' + tone + '"><td class="stock-number"><span class="pb-rank">' + row.priority + '</span></td>'
        + '<td class="ba-name"><strong>' + escapeHtml(row.code) + '</strong>' + (row.urgent ? '<span class="ba-tag ba-tag--warn">urgente</span>' : '') + (row.registered ? '' : '<span class="ba-tag ba-tag--warn">sem cadastro</span>')
        + infoIcon((row.description ? row.description + '. ' : '') + (row.used_by.length ? 'Hélices: ' + row.used_by.join(', ') + '.' : 'Sem hélice vinculada.') + (latao ? ' Latão: ' + latao + '.' : ''), 'Detalhes de ' + row.code) + '</td>'
        + '<td class="stock-number">' + buPieces(row.finalizada) + '</td>'
        + '<td class="stock-number">' + buPieces(row.open_orders) + '</td><td class="stock-number">' + buPieces(row.vulcanizacao) + (row.recebimento ? '<br><small>+ ' + buPieces(row.recebimento) + ' a receber</small>' : '') + '</td><td class="stock-number">' + buPieces(row.retrabalho) + '</td>'
        + '<td class="stock-number">' + buPieces(row.consumption) + '</td>'
        + '<td class="stock-number"><strong>' + buMonths(row.coverage) + '</strong></td>'
        + '<td class="stock-number">' + buMonths(row.virtual_coverage) + '</td>'
        + '<td class="stock-number">' + (row.critical ? buPieces(row.critical) : '—') + '</td>'
        + '<td class="stock-number"><strong>' + (row.need === null ? '—' : buPieces(row.need)) + '</strong></td>'
        + '<td class="row-actions">' + action + '</td></tr>';
    }).join('') || '<tr><td colspan="12"><div class="compact-empty"><strong>Nenhuma bucha para os filtros escolhidos.</strong></div></td></tr>';
    host.querySelectorAll('[data-bu-op]').forEach(button => {
      button.onclick = () => openBuchaOrderModal(data.rows.find(row => row.code === button.dataset.code), months, data.seenAt);
    });
  };
  const save = async parameters => {
    $('bu-status').textContent = 'Salvando…';
    try {
      await request('/api/catalog/analysis/buchas/parameters', { method: 'PUT', body: JSON.stringify({ parameters, version: data.version }) });
      await renderBuchaAnalysis();
      notify('Parâmetros das buchas salvos.');
    } catch (error) { $('bu-status').textContent = error.message; }
  };
  $('bu-search').oninput = event => { term = event.target.value; paint(); };
  $('bu-need').onchange = event => { onlyNeed = event.target.checked; paint(); };
  $('bu-urgent').onchange = event => { onlyUrgent = event.target.checked; paint(); };
  $('bu-params').onsubmit = event => {
    event.preventDefault();
    const value = Number($('bu-months').value);
    if (!Number.isFinite(value) || value <= 0 || value > 120) { $('bu-status').textContent = 'Informe um valor maior que zero e até 120 meses.'; return; }
    save({ ...settings, targetMonths: value });
  };
  $('bu-latao').onsubmit = async event => {
    event.preventDefault();
    // Só o que foi alterado vira ajuste; campo em branco = estoque não informado.
    const balances = {};
    for (const input of $('bu-latao').querySelectorAll('input[data-latao]')) {
      const value = input.value.trim();
      if (value === input.defaultValue.trim()) continue;
      const meters = value === '' ? null : Number(value);
      if (input.validity.badInput || (meters !== null && (!Number.isFinite(meters) || meters < 0))) { $('bu-latao-status').textContent = 'Informe o estoque em metros, zero ou mais.'; input.focus(); return; }
      balances[input.dataset.latao] = meters;
    }
    if (!Object.keys(balances).length) { $('bu-latao-status').textContent = 'Nenhum estoque foi alterado.'; return; }
    $('bu-latao-status').textContent = 'Salvando…';
    try {
      await request('/api/catalog/analysis/buchas/latao-stock', { method: 'PUT', body: JSON.stringify({ balances, version: data.lataoStockVersion }) });
      await render();
      notify('Estoque de latão ajustado.');
    } catch (error) { $('bu-latao-status').textContent = error.message; }
  };
  host.querySelectorAll('[data-latao-buy]').forEach(button => {
    button.onclick = () => openLataoPurchaseModal(data.latao.find(row => row.diameter === button.dataset.lataoBuy), settings.barMeters, data.seenAt).catch(error => notify(error.message, true));
  });
  paint();
}

function lataoSectionMarkup(data) {
  const settings = data.parameters;
  const status = { COMPRAR: ['Comprar', 'warn'], INFORMAR: ['Informar estoque', 'warn'], NEGATIVO: ['Conferir estoque', 'warn'], OK: ['OK', ''], 'Sem OP': ['Sem OP', ''] };
  const cell = value => '<td class="stock-number">' + value + '</td>';
  const type = { entrada: 'Entrada', baixa: 'Baixa', ajuste: 'Ajuste', estorno: 'Estorno' };
  return '<h3 class="bu-section">Latão ' + infoIcon('Necessidade = peças das OPs de bucha ainda não usinadas (aguardando matéria-prima e em Usinagem) × (comprimento + ' + settings.allowanceMm + ' mm de sobremetal). Saldo = estoque + em pedido − necessidade. O latão sai do estoque só ao registrar a Usinagem (aprovadas, refugo e retrabalho); nenhuma outra etapa consome. Falta comprar = barras de ' + settings.barMeters + ' m para cortar todas as peças inteiras: a sobra da barra não conta, por isso pode faltar barra mesmo com saldo em metros.', 'Latão') + '</h3>'
    + '<form id="bu-latao" class="card table-wrap ba-table-wrap" novalidate><table class="ba-table"><thead><tr><th>Código</th><th>Descrição</th><th class="stock-number">Estoque (m)</th><th class="stock-number">Em pedido</th><th class="stock-number">Necessidade</th><th class="stock-number">Saldo</th><th class="stock-number">Falta comprar</th><th>Situação</th><th><span class="sr-only">Ações</span></th></tr></thead><tbody>'
    + data.latao.map(row => {
      const [label, tone] = status[row.status];
      const active = row.buchas.filter(item => item.pieces > 0);
      const detail = active.length ? active.map(item => item.code + ': ' + buPieces(item.pieces) + ' pç × ' + item.per_piece_mm + ' mm = ' + buMeters(item.meters) + ' (' + item.pieces_per_bar + ' pç/barra)').join(' · ') : '';
      return '<tr class="' + (['COMPRAR', 'NEGATIVO'].includes(row.status) ? 'pb-danger' : '') + '"><td class="ba-name"><strong>' + escapeHtml(row.sku ?? '—') + '</strong></td>'
        + '<td class="ba-name">' + escapeHtml(row.description) + infoIcon(row.buchas.length ? 'Buchas que usam: ' + row.buchas.map(item => item.code).join(', ') + '.' : 'Nenhuma bucha usa este latão.', 'Buchas') + '</td>'
        + cell('<input class="po-qty" type="number" step="any" data-latao="' + escapeHtml(row.diameter) + '" value="' + (row.stock_m ?? '') + '" placeholder="—" title="Em branco = estoque não informado" aria-label="Estoque de ' + escapeHtml(row.description) + ' em metros">')
        + cell(row.on_order_m ? buMeters(row.on_order_m) : '—') + cell((row.need_m ? buMeters(row.need_m) : '—') + infoIcon(detail, 'Detalhe da necessidade')) + cell(buMeters(row.balance_m))
        + cell('<strong>' + (row.bars ? row.bars + (row.bars === 1 ? ' barra' : ' barras') : '—') + '</strong>')
        + '<td><span class="ba-tag' + (tone ? ' ba-tag--warn' : '') + '">' + label + '</span></td>'
        + '<td class="row-actions"><button type="button" class="secondary" data-latao-buy="' + escapeHtml(row.diameter) + '">Comprar</button></td></tr>';
    }).join('')
    + '</tbody></table><div class="sync-actions"><span class="ba-status" id="bu-latao-status" role="status" aria-live="polite"></span><button type="submit" class="secondary">Salvar ajuste de estoque</button></div></form>'
    + (data.lataoMovements.length ? '<details class="card sync-group"><summary><span>Movimentações do latão</span><span class="badge">' + data.lataoMovements.length + '</span></summary><div class="table-wrap"><table class="ba-table"><thead><tr><th>Data</th><th>Tipo</th><th>Latão</th><th class="stock-number">Metros</th><th class="stock-number">Estoque</th><th>Origem</th><th>Usuário</th></tr></thead><tbody>'
      + data.lataoMovements.map(item => '<tr><td>' + escapeHtml(new Date(item.at).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo', dateStyle: 'short', timeStyle: 'short' })) + '</td><td>' + type[item.type] + '</td><td>' + escapeHtml(item.sku ?? item.diameter) + '</td>'
        + cell(item.meters === null ? '—' : (item.meters > 0 ? '+' : '') + buMeters(item.meters)) + cell(item.current === null ? 'não informado' : buMeters(item.current))
        + '<td>' + escapeHtml([item.reference, item.invoice ? 'NF ' + item.invoice : '', item.notes].filter(Boolean).join(' · ')) + '</td><td>' + escapeHtml(item.actor) + '</td></tr>').join('') + '</tbody></table></div></details>' : '');
}

// A contagem substitui o saldo. Na primeira vez pede todas as buchas e liga a baixa no Embuchamento; depois, só as contadas.
function openBuchaInventory(data) {
  const first = !data.buchaDebit, rows = data.rows.filter(row => row.registered && !row.issue).sort((a, b) => a.code.localeCompare(b.code, 'pt-BR', { numeric: true }));
  openModal('Inventário de buchas', 'BUCHAS', '<p>Conte as buchas prontas que ainda não foram montadas, incluindo as que já estão no Embuchamento. ' + (first
      ? 'Ao salvar, a contagem vira o estoque e cada Embuchamento registrado passa a dar baixa.' + (data.initialImport ? '' : ' <strong>A carga inicial das buchas ainda não foi feita</strong> e fica bloqueada para as buchas com saldo: se for usar, faça antes.') : 'Preencha só as que contou.') + '</p>'
    + '<table class="ba-table"><thead><tr><th>Bucha</th><th class="stock-number">No sistema</th><th class="stock-number">Contagem</th></tr></thead><tbody>'
    + rows.map(row => '<tr><td><strong>' + escapeHtml(row.code) + '</strong><small>' + escapeHtml(row.description ?? '') + '</small></td><td class="stock-number">' + buPieces(row.finalizada) + '</td><td class="stock-number"><input class="po-qty" type="number" name="' + escapeHtml(row.code) + '" min="0" step="1" inputmode="numeric"' + (first ? ' required' : '') + ' aria-label="Contagem de ' + escapeHtml(row.code) + '"></td></tr>').join('') + '</tbody></table>', async form => {
    if (!$('modal-form').reportValidity()) throw new Error(first ? 'Informe a contagem de todas as buchas. Use 0 para as que não tem.' : 'Confira as contagens.');
    const counts = rows.filter(row => form.get(row.code) !== '').map(row => ({ productId: row.product_id, version: row.stock_version, quantity: Number(form.get(row.code)) }));
    if (!counts.length) throw new Error('Informe ao menos uma contagem.');
    await request('/api/catalog/analysis/buchas/inventory', { method: 'PUT', body: JSON.stringify({ counts }) });
  });
}

// Metros fechados em barras inteiras, como o servidor grava na OC.
function lataoBars(meters, barMeters) {
  const bars = meters > 0 ? Math.ceil(Math.round(meters / barMeters * 1000) / 1000) : 0;
  return { bars, total: Math.round(bars * barMeters * 1000) / 1000, note: bars + (bars === 1 ? ' barra' : ' barras') + ' de ' + barMeters.toLocaleString('pt-BR') + ' metros' };
}

// Uma OC com vários latões, no mesmo formato da OC dos brutos: sugestão ao lado e quantidade preenchida pelo responsável.
async function renderLataoOrderCreate() {
  const host = $('content');
  installInfoTips();
  $('page-actions').innerHTML = '<button class="secondary" id="po-back">Voltar</button>';
  $('po-back').onclick = () => render();
  host.innerHTML = '<section class="sync-shell po-create"><p id="pb-status" role="status" aria-live="polite">Calculando o que comprar…</p><div id="pb-preview"></div></section>';
  const panel = $('pb-preview');
  let status = $('pb-status'), data, suppliers;
  try {
    const [analysis, list] = await Promise.all([request('/api/catalog/analysis/buchas'), request('/api/catalog/suppliers')]);
    data = analysis; suppliers = list.items.filter(item => item.status === 'active');
  } catch (error) { status.textContent = error.message; return; }
  if (!host.contains(panel)) return;
  status.textContent = '';
  const latao = data.latao ?? [], barMeters = data.parameters.barMeters, requestId = buRequestId();
  if (!latao.length) { panel.innerHTML = '<p class="card op-panel">Carregue os dados das buchas da planilha (Análise de Buchas → Mais ações) para comprar latão.</p>'; return; }
  const suggested = latao.filter(row => row.bars > 0).sort((a, b) => a.balance_m - b.balance_m), others = latao.filter(row => !(row.bars > 0));
  const unknown = others.filter(row => row.status === 'INFORMAR'), byDiameter = new Map(latao.map(row => [row.diameter, row]));
  const name = row => row.sku ?? 'Latão ' + row.diameter;
  // Marca as buchas com OP aguardando ou em usinagem; sem nenhuma, todas as que usam o latão.
  const picker = row => {
    if (!row.buchas.length) return '—';
    const withOrder = row.buchas.some(item => item.pieces > 0);
    return `<details class="la-pick"><summary></summary>${row.buchas.map(item => `<label class="check"><input type="checkbox" value="${escapeHtml(item.code)}" ${!withOrder || item.pieces > 0 ? 'checked' : ''}> <span>${escapeHtml(item.code)}${item.pieces ? ' · OP de ' + buPieces(item.pieces) + ' pç' : ''}</span></label>`).join('')}</details>`;
  };
  const rowMarkup = row => {
    const need = row.buchas.filter(item => item.pieces > 0).map(item => item.code + ': ' + buPieces(item.pieces) + ' pç × ' + item.per_piece_mm + ' mm = ' + buMeters(item.meters) + ' (' + item.pieces_per_bar + ' pç/barra)').join(' · ');
    return `<tr data-la-row="${escapeHtml(row.diameter)}"><td class="ba-name"><strong>${escapeHtml(name(row))}</strong><small>${escapeHtml(row.description)}</small></td>
      <td class="stock-number">${row.stock_m === null ? '—' + infoIcon('Estoque não informado.', 'Estoque', 'warn') : buMeters(row.stock_m)}</td><td class="stock-number">${row.on_order_m ? buMeters(row.on_order_m) : '—'}</td>
      <td class="stock-number">${row.need_m ? buMeters(row.need_m) : '—'}${infoIcon(need, 'Detalhe da necessidade')}</td>
      <td class="stock-number"><strong>${row.bars ? buMeters(row.bars * barMeters) : '—'}</strong>${row.bars ? `<small>${row.bars} ${row.bars === 1 ? 'barra' : 'barras'}</small>` : ''}</td>
      <td class="stock-number"><input class="po-qty" type="number" min="0" step="any" inputmode="decimal" aria-label="Metros na OC de ${escapeHtml(name(row))}"></td>
      <td class="po-covers"></td><td class="la-pick-cell">${picker(row)}</td></tr>`;
  };
  panel.innerHTML = `<div class="sync-review-head"><div><h3>Nova ordem de compra · Latão</h3>
      <p>Preencha os metros de cada latão. Todos os preenchidos vão na mesma OC, fechados em barras de ${barMeters.toLocaleString('pt-BR')} m; em branco fica de fora.</p></div>
      ${suggested.length ? '<button type="button" class="secondary" id="po-fill">Usar todas as sugestões</button>' : ''}</div>
    <div class="card table-wrap ba-table-wrap"><table class="ba-table"><thead><tr><th>Latão</th><th class="stock-number">Estoque</th><th class="stock-number">Em pedido</th><th class="stock-number">Necessidade</th>
      <th class="stock-number"><span class="ba-th">Sugestão${infoIcon('Barras para cortar todas as peças das OPs de bucha ainda não usinadas, depois de usar o estoque e o que está em pedido. A sobra de cada barra não conta.', 'Sugestão')}</span></th><th class="stock-number">Metros na OC</th><th>Barras</th><th>Para as buchas</th></tr></thead>
      <tbody id="po-create-rows">${suggested.map(rowMarkup).join('') || '<tr id="po-no-lines"><td colspan="8">Nenhum latão com sugestão de compra agora. Você pode incluir um abaixo.</td></tr>'}</tbody></table></div>
    ${unknown.length ? `<p class="analysis-hint">Sem sugestão porque o estoque não foi informado: ${escapeHtml(unknown.map(name).join(', '))}.</p>` : ''}
    <div class="po-add po-add--two">${others.length ? `<label>Incluir outro latão (sem sugestão)<select id="po-add"><option value="">Escolha um latão…</option>${others.map(row => `<option value="${escapeHtml(row.diameter)}">${escapeHtml(name(row) + ' · ' + row.description)}</option>`).join('')}</select></label>` : ''}
      <label>Fornecedor<select id="po-supplier"><option value="">A definir</option>${suppliers.map(item => `<option value="${escapeHtml(item.id)}">${escapeHtml(item.trade_name || item.legal_name)}</option>`).join('')}</select></label></div>
    <div class="card op-panel"><label>Observações para o fornecedor (opcional)<input id="po-notes" maxlength="500"></label></div>
    <div class="sync-actions po-create-actions"><span id="po-create-status" role="alert"></span><strong id="po-total" role="status" aria-live="polite"></strong><button class="secondary" id="po-cancel">Cancelar</button><button id="po-confirm">Gerar OC</button></div>`;
  status = $('po-create-status'); // mensagens ao lado do botão
  const rows = $('po-create-rows');
  const entries = () => [...rows.querySelectorAll('[data-la-row]')].map(element => ({ element, row: byDiameter.get(element.dataset.laRow), input: element.querySelector('.po-qty'),
    buchas: [...element.querySelectorAll('.la-pick input:checked')].map(item => item.value) }));
  const update = () => {
    let count = 0, bars = 0, meters = 0;
    for (const { element, input, buchas } of entries()) {
      const closed = lataoBars(Number(input.value), barMeters), summary = element.querySelector('.la-pick summary');
      element.querySelector('.po-covers').innerHTML = closed.bars ? `<strong>${closed.bars} ${closed.bars === 1 ? 'barra' : 'barras'}</strong><small>${closed.total !== Number(input.value) ? 'fecha em ' : ''}${buMeters(closed.total)}</small>` : '';
      if (summary) summary.textContent = buchas.length > 1 ? buchas[0] + ' +' + (buchas.length - 1) : buchas[0] ?? 'Escolher buchas';
      if (closed.bars) { count++; bars += closed.bars; meters += closed.total; }
    }
    $('po-total').textContent = count ? `${count} ${count === 1 ? 'latão' : 'latões'} · ${bars} ${bars === 1 ? 'barra' : 'barras'} · ${buMeters(meters)}` : 'Nenhum latão preenchido';
    $('po-confirm').disabled = !count;
  };
  rows.oninput = () => { status.textContent = ''; update(); };
  rows.onkeydown = event => {
    if (event.key !== 'Enter' || !event.target.matches('.po-qty')) return;
    event.preventDefault();
    const all = entries().map(entry => entry.input);
    (all[all.indexOf(event.target) + 1] ?? $('po-supplier')).focus();
  };
  if ($('po-fill')) $('po-fill').onclick = () => { for (const { row, input } of entries()) if (row.bars) input.value = lataoBars(row.bars * barMeters, barMeters).total; update(); };
  if ($('po-add')) $('po-add').onchange = event => {
    const row = byDiameter.get(event.target.value);
    if (!row) return;
    $('po-no-lines')?.remove();
    rows.insertAdjacentHTML('beforeend', rowMarkup(row));
    event.target.selectedOptions[0].remove(); event.target.value = '';
    update(); entries().at(-1).input.focus();
  };
  $('po-cancel').onclick = () => render();
  wirePurchaseConfirm({ path: '/api/catalog/purchase-orders/latao', status, panel, read: () => {
    const list = entries();
    if (list.some(({ input }) => input.validity.badInput || Number(input.value) < 0)) throw new Error('Informe os metros com números, zero ou mais.');
    const filled = list.filter(({ input }) => Number(input.value) > 0), missing = filled.find(({ row, buchas }) => row.buchas.length && !buchas.length);
    if (missing) throw new Error('Marque para quais buchas é o latão ' + name(missing.row) + '.');
    return { requestId, seenAt: data.seenAt, lines: filled.map(({ row, input, buchas }) => ({ diameter: row.diameter, meters: Number(input.value), buchas })), supplierId: $('po-supplier').value || null, notes: $('po-notes').value };
  } });
  update();
  entries()[0]?.input.focus({ preventScroll: true });
}

// Compra de um latão: metros (fechados em barras inteiras), observação das barras e buchas atendidas.
async function openLataoPurchaseModal(row, barMeters, seenAt) {
  const requestId = buRequestId();
  const suppliers = (await request('/api/catalog/suppliers')).items.filter(item => item.status === 'active');
  const withOrder = row.buchas.some(item => item.pieces > 0);
  openModal('Comprar latão · ' + (row.sku ?? row.diameter), 'COMPRAS', '<p class="order-suggestion">Estoque ' + (row.stock_m === null ? 'não informado' : buMeters(row.stock_m)) + ' · em pedido ' + buMeters(row.on_order_m) + ' · necessidade das OPs ' + buMeters(row.need_m) + (row.bars ? ' · falta <strong>' + row.bars + (row.bars === 1 ? ' barra' : ' barras') + '</strong>' : '') + '</p>'
    + '<div class="po-qty-line"><label>Quantos metros comprar<input name="meters" type="number" min="0" step="any" required value="' + (row.bars ? Math.round(row.bars * barMeters * 1000) / 1000 : '') + '"></label><p class="po-months" id="la-bars" role="status" aria-live="polite"></p></div>'
    + (row.buchas.length ? '<fieldset class="la-buchas"><legend>Para quais buchas</legend>' + row.buchas.map(item => '<label class="check"><input type="checkbox" name="bucha" value="' + escapeHtml(item.code) + '" ' + (!withOrder || item.pieces > 0 ? 'checked' : '') + '> <span><strong>' + escapeHtml(item.code) + '</strong> ' + escapeHtml(item.description ?? '') + (item.pieces ? ' · OP de ' + buPieces(item.pieces) + ' pç' : '') + '</span></label>').join('') + '</fieldset>' : '')
    + '<label>Fornecedor<select name="supplierId"><option value="">A definir</option>' + suppliers.map(item => '<option value="' + escapeHtml(item.id) + '">' + escapeHtml(item.trade_name || item.legal_name) + '</option>').join('') + '</select></label>'
    + '<label>Observação adicional (opcional)<input name="notes" maxlength="500"></label>'
    + '<h3>Lista da compra</h3><div class="table-wrap"><table class="ba-table la-list"><thead><tr><th>Código</th><th>Descrição</th><th class="stock-number">Quantidade</th><th>Observação</th><th>Para as buchas</th></tr></thead><tbody id="la-preview"></tbody></table></div>', async form => {
    const meters = Number(form.get('meters'));
    if (!Number.isFinite(meters) || meters <= 0) throw new Error('Informe quantos metros comprar.');
    const buchas = form.getAll('bucha');
    if (row.buchas.length && !buchas.length) throw new Error('Marque para quais buchas o latão está sendo comprado.');
    const result = await request('/api/catalog/purchase-orders/latao', { method: 'POST', body: JSON.stringify({ requestId, seenAt, diameter: row.diameter, meters, buchas, supplierId: form.get('supplierId') || null, notes: form.get('notes') }) });
    await downloadPurchaseOrder(result.order).catch(error => notify(error.message, true));
  });
  $('modal-save').textContent = 'Gerar OC';
  $('modal').addEventListener('close', () => { $('modal-save').textContent = 'Salvar'; }, { once: true });
  const body = $('modal-body'), input = body.querySelector('input[name="meters"]');
  const update = () => {
    const meters = Number(input.value), valid = Number.isFinite(meters) && meters > 0;
    const { total, note } = lataoBars(valid ? meters : 0, barMeters);
    const codes = [...body.querySelectorAll('input[name="bucha"]:checked')].map(item => item.value);
    $('la-bars').innerHTML = valid ? '<strong>' + note + '</strong><br><small>' + (total !== meters ? 'Fechado em barras inteiras: ' + buMeters(total) : 'Total: ' + buMeters(total)) + '</small>' : 'Informe os metros.';
    $('la-preview').innerHTML = '<tr><td><strong>' + escapeHtml(row.sku ?? '—') + '</strong></td><td>' + escapeHtml(row.description) + '</td><td class="stock-number">' + (valid ? buMeters(total) : '—') + '</td><td>' + (valid ? note : '—') + '</td><td>' + (escapeHtml(codes.join(', ')) || '—') + '</td></tr>';
  };
  body.addEventListener('input', update);
  $('modal').addEventListener('close', () => body.removeEventListener('input', update), { once: true });
  update();
}

function openBuchaOrderModal(row, months, seenAt) {
  const requestId = buRequestId();
  openModal('Abrir OP de bucha · ' + row.code, 'BUCHAS', '<p><strong>' + escapeHtml(row.code) + '</strong><br><small>' + escapeHtml(row.description ?? '') + '</small></p>'
    + '<p class="order-suggestion">Finalizada ' + buPieces(row.finalizada) + ' · OP em aberto ' + buPieces(row.open_orders) + ' · vulcanização ' + buPieces(row.vulcanizacao) + (row.recebimento ? ' · a receber ' + buPieces(row.recebimento) : '') + ' · retrabalho ' + buPieces(row.retrabalho) + ' · consumo ' + buPieces(row.consumption) + ' pç/mês · sugestão para ' + buMonths(months) + ' meses: <strong>' + (row.need > 0 ? buPieces(row.need) + ' pç' : 'sem sugestão') + '</strong></p>'
    + '<div class="po-qty-line"><label>Quantidade a produzir<input name="quantity" type="number" min="1" step="1" required value="' + (row.need > 0 ? row.need : '') + '"></label><p class="po-months" id="bu-months-out" role="status" aria-live="polite"></p></div>'
    + '<p class="analysis-hint">A OP começa em Aguardando matéria-prima e segue para Usinagem e Vulcanização. Ao registrar a Usinagem, o latão usado sai do estoque de latão. Ao registrar a Vulcanização, as aprovadas entram no estoque (Finalizada).</p>', async form => {
    const quantity = Number(form.get('quantity'));
    if (!Number.isSafeInteger(quantity) || quantity <= 0) throw new Error('Informe uma quantidade inteira maior que zero.');
    await request('/api/catalog/analysis/buchas/orders', { method: 'POST', body: JSON.stringify({ productId: row.product_id, quantity, requestId, seenAt }) });
  });
  $('modal-save').textContent = 'Abrir OP';
  $('modal').addEventListener('close', () => { $('modal-save').textContent = 'Salvar'; }, { once: true });
  const input = document.querySelector('#modal-body input[name="quantity"]'), out = $('bu-months-out');
  const update = () => {
    const quantity = Number(input.value);
    if (!(quantity > 0)) { out.textContent = 'Informe a quantidade.'; return; }
    out.innerHTML = row.consumption ? '<strong>' + buMonths(quantity / row.consumption) + ' meses</strong> de consumo<br><small>Cobertura virtual depois: ' + buMonths((row.finalizada + row.in_production + quantity) / row.consumption) + ' meses</small>' : 'Sem consumo mensal para calcular os meses.';
  };
  input.oninput = update;
  update();
}

async function registerMissingBuchas() {
  const plan = await request('/api/catalog/analysis/buchas/register/preview', { method: 'POST', body: '{}' });
  if (!plan.create.length) { notify(plan.conflicts.length ? plan.conflicts.map(item => item.code + ': ' + item.reason).join(' ') : 'Todas as buchas já estão cadastradas.', Boolean(plan.conflicts.length)); return render(); }
  const conflicts = plan.conflicts.length ? '\n\nNão serão cadastradas:\n' + plan.conflicts.map(item => item.code + ' — ' + item.reason).join('\n') : '';
  if (!confirm('Cadastrar ' + plan.create.length + ' buchas (tipo Bucha, família buchas, unidade UN, estoque 0 controlado pelo ERP)?\n\n' + plan.create.map(item => item.code).join(', ') + conflicts)) return;
  const result = await request('/api/catalog/analysis/buchas/register', { method: 'POST', body: '{}' });
  await render();
  notify(result.created.length + ' buchas cadastradas.');
}

// Upload da planilha: "planilha" = dados de referência (repetível); "import" = carga inicial única.
function renderBuchaUpload(kind) {
  const host = $('content'), isImport = kind === 'import';
  $('page-actions').innerHTML = '<button class="secondary" id="bu-back">Voltar à análise</button>';
  $('bu-back').onclick = () => render();
  host.innerHTML = '<section class="sync-shell"><div class="sync-intro"><span class="badge">Planilha PCP · aba Estoque Buchas</span><span class="sync-step">1. Arquivo · 2. Conferência · 3. Confirmação</span></div>'
    + '<div class="card sync-upload"><label class="sync-drop"><span class="sync-upload-icon" aria-hidden="true">↑</span><strong>Selecione a planilha de PCP</strong><span>Arquivo .xlsm ou .xlsx · até 15 MB</span><input id="bu-file" type="file" accept=".xlsm,.xlsx"><span class="secondary sync-choose">Selecionar planilha</span></label>'
    + '<p class="sync-rule">' + (isImport ? 'Carga única: OPs em aberto entram em Usinagem, Para vulcanizar em Vulcanização, Retrabalho em Em retrabalho. Finalizada vira o saldo inicial (só para bucha sem saldo; nunca sobrescreve).' : 'Lê a lista das buchas, as hélices que usam cada uma, as peças de latão e o SKU do latão por diâmetro. Não altera estoque nem OPs; pode repetir quando a planilha mudar.') + '</p></div>'
    + '<p id="pb-status" role="status" aria-live="polite"></p><div id="pb-preview"></div></section>';
  const input = $('bu-file'), status = $('pb-status'), panel = $('pb-preview');
  input.onchange = async () => {
    const file = input.files[0];
    if (!file) return;
    panel.innerHTML = ''; status.textContent = 'Lendo planilha…';
    try {
      if (file.size > 15000000) throw new Error('O arquivo excede 15 MB.');
      const fileBase64 = await new Promise((resolve, reject) => { const reader = new FileReader(); reader.onload = () => resolve(String(reader.result).split(',')[1]); reader.onerror = () => reject(new Error('Não foi possível ler o arquivo.')); reader.readAsDataURL(file); });
      const payload = { fileBase64, fileName: file.name };
      const base = '/api/catalog/analysis/buchas/' + (isImport ? 'import' : 'planilha');
      const result = await request(base + '/preview', { method: 'POST', body: JSON.stringify(payload) });
      if (!host.contains(panel)) return;
      const blocked = isImport && (result.blocked?.length || (result.previousImport && !result.previousImport.sameFile));
      const metrics = isImport
        ? result.byStage.map(stage => '<div class="card sync-metric"><small>' + escapeHtml(stage.name) + '</small><strong>' + stage.lots + ' OPs</strong><span>' + buPieces(stage.pieces) + ' pç</span></div>').join('') + '<div class="card sync-metric"><small>Finalizada → estoque</small><strong>' + result.finalizada.buchas + ' buchas</strong><span>' + buPieces(result.finalizada.pieces) + ' pç</span></div>'
        : ['buchas', 'helices', 'pieces', 'latao', 'openOps'].map(key => '<div class="card sync-metric"><small>' + { buchas: 'Buchas', helices: 'Hélices com bucha', pieces: 'Peças de latão', latao: 'Diâmetros de latão', openOps: 'OPs em aberto na planilha' }[key] + '</small><strong>' + result[key] + '</strong></div>').join('');
      panel.innerHTML = '<div class="sync-review-head"><div><h3>Confira antes de confirmar</h3><p>' + escapeHtml(result.fileName) + '</p></div><span class="badge warn">Aguardando confirmação</span></div><div class="sync-metrics">' + metrics + '</div>'
        + (isImport && result.previousImport && !result.previousImport.sameFile ? '<p class="card pb-warning">A carga inicial das buchas já foi feita com ' + escapeHtml(result.previousImport.fileName) + '.</p>' : '')
        + (isImport && result.blocked?.length ? '<details class="card sync-group" open><summary><span>Resolva antes da carga</span><span class="badge">' + result.blocked.length + '</span></summary><ul>' + result.blocked.map(item => '<li>' + escapeHtml(item.reason) + '</li>').join('') + '</ul></details>' : '')
        + '<div class="sync-actions"><button class="secondary" id="bu-cancel">Cancelar</button>' + (blocked ? '' : '<button id="bu-confirm">Confirmar</button>') + '</div>';
      status.textContent = 'Conferência pronta. Nada foi gravado.';
      $('bu-cancel').onclick = () => render();
      if (blocked) return;
      $('bu-confirm').onclick = async () => {
        $('bu-confirm').disabled = true; status.textContent = 'Gravando…';
        try {
          await request(base, { method: 'POST', body: JSON.stringify(isImport ? { ...payload, expectedPlan: result.planToken } : payload) });
          await render();
          notify(isImport ? 'Carga inicial das buchas concluída.' : 'Dados das buchas atualizados.');
        } catch (error) { status.textContent = error.message; $('bu-confirm').disabled = false; }
      };
    } catch (error) { status.textContent = error.message; }
    finally { input.value = ''; }
  };
}
