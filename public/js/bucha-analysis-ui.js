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
  $('page-actions').innerHTML = (data.missingModels ? '<button id="bu-register">Cadastrar buchas faltantes (' + data.missingModels + ')</button>' : '')
    + (!data.initialImport && data.planilha ? '<button class="secondary" id="bu-import">Carga inicial das buchas</button>' : '')
    + '<details class="ba-menu"><summary class="secondary">Mais ações</summary><div role="menu">'
    + '<button type="button" role="menuitem" id="bu-planilha">' + (data.planilha ? 'Atualizar dados da planilha' : 'Carregar dados da planilha') + '</button>'
    + '<button type="button" role="menuitem" id="bu-sync">Sincronizar Tiny</button></div></details>';
  const menu = $('page-actions').querySelector('.ba-menu');
  menu.querySelectorAll('button').forEach(button => button.addEventListener('click', () => { menu.open = false; }));
  $('bu-planilha').onclick = () => renderBuchaUpload('planilha');
  $('bu-sync').onclick = () => renderStockSync({ scope: 'buchas', returnPage: 'analysis-buchas' });
  if ($('bu-import')) $('bu-import').onclick = () => renderBuchaUpload('import');
  if ($('bu-register')) $('bu-register').onclick = () => registerMissingBuchas().catch(error => notify(error.message, true));

  if (!data.planilha) {
    host.innerHTML = '<div class="card op-panel"><strong>Carregue os dados das buchas da planilha.</strong><p class="analysis-hint">Use Mais ações → Carregar dados da planilha com a PCP (aba Estoque Buchas): a lista das buchas, as hélices que usam cada uma e o latão.</p></div>';
    return;
  }
  const tips = {
    finalizada: 'Estoque físico: buchas finalizadas.',
    in_production: 'OPs de bucha em Usinagem, Vulcanização e Em retrabalho.',
    consumption: 'Soma da média mensal das hélices que usam a bucha × buchas por hélice.',
    coverage: 'Finalizada ÷ consumo mensal.',
    virtual: '(Finalizada + em produção) ÷ consumo mensal.',
    critical: 'Hélices com cobertura abaixo de 1 mês: buchas × (média − Estoque 1). Urgente quando estoque + vulcanização + retrabalho não cobre essa necessidade.',
    need: 'Consumo × meses − (finalizada + em produção), arredondado para cima em dezenas (como a planilha).'
  };
  const total = key => data.rows.reduce((sum, row) => sum + (row[key] ?? 0), 0);
  const pending = [data.brutoPlanilha ? '' : 'Médias das hélices da planilha não carregadas (Análise → Brutos → Atualizar médias pela planilha).',
    data.initialImport ? '' : 'Carga inicial das buchas não feita: estoque e OPs da planilha ainda não estão no sistema.'].filter(Boolean);
  const sources = 'Dados das buchas: ' + data.planilha.fileName + ' (' + data.planilha.buchas + ' buchas, ' + data.planilha.helices + ' hélices), atualizado por ' + data.planilha.importedBy + ' em ' + new Date(data.planilha.importedAt).toLocaleDateString('pt-BR') + '.';
  const saved = data.updatedAt ? 'Salvo por ' + (data.updatedBy ?? '') + ' em ' + new Date(data.updatedAt).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' }) + '.' : 'Valor padrão, ainda não salvo.';
  host.innerHTML = '<section class="pb-summary ba-summary" aria-label="Resumo das buchas">'
    + '<div class="stock-stat"><small>Estoque (finalizada) ' + infoIcon(tips.finalizada, 'Estoque') + '</small><strong>' + buPieces(total('finalizada')) + ' pç</strong></div>'
    + '<div class="stock-stat"><small>OP em aberto ' + infoIcon('OPs de bucha em Usinagem (na planilha: OP em aberto, ENTREGUE vazio).', 'OP em aberto') + '</small><strong>' + buPieces(total('usinagem')) + ' pç</strong></div>'
    + '<div class="stock-stat"><small>Vulcanização · retrabalho ' + infoIcon('Peças em Vulcanização (Para vulcanizar) e Em retrabalho. Em produção total: ' + buPieces(total('in_production')) + ' pç.', 'Vulcanização e retrabalho') + '</small><strong>' + buPieces(total('vulcanizacao')) + ' · ' + buPieces(total('retrabalho')) + ' pç</strong></div>'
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
    + '<h3 class="bu-section">Latão das OPs em usinagem ' + infoIcon('Necessidade = peças das OPs em Usinagem × (comprimento da bucha + ' + settings.allowanceMm + ' mm de sobremetal). Barras de ' + settings.barMeters + ' m. Informe o estoque em metros e salve.', 'Latão') + '</h3>'
    + '<form id="bu-latao" class="card table-wrap ba-table-wrap"><table class="ba-table"><thead><tr><th>Diâmetro</th><th>SKU</th><th class="stock-number">Estoque (m)</th><th class="stock-number">Necessidade (m)</th><th class="stock-number">Saldo (m)</th><th class="stock-number">Barras a comprar</th><th>Situação</th></tr></thead><tbody>'
    + data.latao.map(row => '<tr class="' + (row.status === 'COMPRAR' ? 'pb-danger' : '') + '"><td><strong>' + escapeHtml(row.diameter) + '</strong></td><td>' + escapeHtml(row.sku ?? '—') + '</td>'
      + '<td class="stock-number"><input class="po-qty" type="number" min="0" step="0.01" name="latao:' + escapeHtml(row.diameter) + '" value="' + (row.stock_m ?? '') + '" aria-label="Estoque de latão ' + escapeHtml(row.diameter) + ' em metros"></td>'
      + '<td class="stock-number">' + buMeters(row.need_m) + infoIcon(row.buchas.join(' · '), 'Detalhe da necessidade') + '</td><td class="stock-number">' + buMeters(row.balance_m) + '</td>'
      + '<td class="stock-number"><strong>' + (row.bars || '—') + '</strong></td><td>' + (row.status === 'COMPRAR' ? '<span class="ba-tag ba-tag--warn">Comprar</span>' : row.status === 'OK' ? '<span class="ba-tag">OK</span>' : '<span class="ba-tag">Sem OP</span>') + '</td></tr>').join('')
    + '</tbody></table><div class="sync-actions"><button type="submit" class="secondary">Salvar estoque de latão</button></div></form>';

  let term = '', onlyNeed = false, onlyUrgent = false;
  // Ordenação por coluna, como na Análise de Brutos: clicar alterna o sentido; Bucha em A–Z; vazios sempre no fim.
  const columns = [
    ['priority', 'Prio.', ''], ['code', 'Bucha', ''], ['finalizada', 'Finalizada', tips.finalizada], ['usinagem', 'OP em aberto', 'OPs de bucha em Usinagem.'],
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
        + '<td class="stock-number">' + buPieces(row.usinagem) + '</td><td class="stock-number">' + buPieces(row.vulcanizacao) + '</td><td class="stock-number">' + buPieces(row.retrabalho) + '</td>'
        + '<td class="stock-number">' + buPieces(row.consumption) + '</td>'
        + '<td class="stock-number"><strong>' + buMonths(row.coverage) + '</strong></td>'
        + '<td class="stock-number">' + buMonths(row.virtual_coverage) + '</td>'
        + '<td class="stock-number">' + (row.critical ? buPieces(row.critical) : '—') + '</td>'
        + '<td class="stock-number"><strong>' + (row.need === null ? '—' : buPieces(row.need)) + '</strong></td>'
        + '<td class="row-actions">' + action + '</td></tr>';
    }).join('') || '<tr><td colspan="12"><div class="compact-empty"><strong>Nenhuma bucha para os filtros escolhidos.</strong></div></td></tr>';
    host.querySelectorAll('[data-bu-op]').forEach(button => {
      button.onclick = () => openBuchaOrderModal(data.rows.find(row => row.code === button.dataset.code), months);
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
  $('bu-latao').onsubmit = event => {
    event.preventDefault();
    const latao = {};
    for (const input of $('bu-latao').querySelectorAll('input[name^="latao:"]')) {
      const value = input.value.trim();
      if (value === '') continue;
      const meters = Number(value.replace(',', '.'));
      if (!Number.isFinite(meters) || meters < 0) { $('bu-status').textContent = 'Informe o estoque de latão em metros, zero ou mais.'; input.focus(); return; }
      latao[input.name.slice(6)] = meters;
    }
    save({ ...settings, latao });
  };
  paint();
}

function openBuchaOrderModal(row, months) {
  const requestId = buRequestId();
  openModal('Abrir OP de bucha · ' + row.code, 'BUCHAS', '<p><strong>' + escapeHtml(row.code) + '</strong><br><small>' + escapeHtml(row.description ?? '') + '</small></p>'
    + '<p class="order-suggestion">Finalizada ' + buPieces(row.finalizada) + ' · OP em aberto ' + buPieces(row.usinagem) + ' · vulcanização ' + buPieces(row.vulcanizacao) + ' · retrabalho ' + buPieces(row.retrabalho) + ' · consumo ' + buPieces(row.consumption) + ' pç/mês · sugestão para ' + buMonths(months) + ' meses: <strong>' + (row.need > 0 ? buPieces(row.need) + ' pç' : 'sem sugestão') + '</strong></p>'
    + '<div class="po-qty-line"><label>Quantidade a produzir<input name="quantity" type="number" min="1" step="1" required value="' + (row.need > 0 ? row.need : '') + '"></label><p class="po-months" id="bu-months-out" role="status" aria-live="polite"></p></div>'
    + '<p class="analysis-hint">A OP começa em Usinagem e segue para Vulcanização e Em retrabalho. Ao apontar Em retrabalho, as aprovadas entram no estoque (Finalizada).</p>', async form => {
    const quantity = Number(form.get('quantity'));
    if (!Number.isSafeInteger(quantity) || quantity <= 0) throw new Error('Informe uma quantidade inteira maior que zero.');
    await request('/api/catalog/analysis/buchas/orders', { method: 'POST', body: JSON.stringify({ productId: row.product_id, quantity, requestId }) });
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
