"use strict";
// Análise de Produção → Brutos: tabela da aba BRUTO com os dados do ERP e o quanto gerar de OP de bruto.

const brutoPieces = value => value === null || value === undefined ? '—' : Number(value).toLocaleString('pt-BR', { maximumFractionDigits: 1 });
const brutoMonths = value => value === null || value === undefined ? 'sem média' :
  Number(value).toLocaleString('pt-BR', { minimumFractionDigits: 1, maximumFractionDigits: 1 });

// Ícone de informação: o texto aparece ao passar o mouse ou focar (teclado), num balão fixo que não é cortado pela tabela.
const infoIcon = (text, label = 'Mais informações', tone = '') => text ? '<span class="ba-info' + (tone ? ' ba-info--' + tone : '') + '" tabindex="0" role="img" aria-label="' + escapeHtml(label + ': ' + text) + '" data-tip="' + escapeHtml(text) + '"><svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" focusable="false"><circle cx="8" cy="8" r="6.5" fill="none" stroke="currentColor" stroke-width="1.3"/><path d="M8 7.2v3.8M8 4.9v.1" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg></span>' : '';
function installInfoTips() {
  if (window.baTipsInstalled) return;
  window.baTipsInstalled = true;
  const tip = document.createElement('div');
  tip.className = 'ba-tip';
  tip.setAttribute('role', 'tooltip');
  tip.hidden = true;
  document.body.appendChild(tip);
  const show = target => {
    tip.textContent = target.dataset.tip;
    tip.hidden = false;
    const box = target.getBoundingClientRect(), width = Math.min(320, window.innerWidth - 24);
    tip.style.maxWidth = width + 'px';
    const left = Math.min(Math.max(12, box.left + box.width / 2 - tip.offsetWidth / 2), window.innerWidth - tip.offsetWidth - 12);
    const below = box.bottom + 8 + tip.offsetHeight < window.innerHeight;
    tip.style.left = left + 'px';
    tip.style.top = (below ? box.bottom + 8 : box.top - tip.offsetHeight - 8) + 'px';
  };
  const hide = () => { tip.hidden = true; };
  document.addEventListener('mouseover', event => { const target = event.target.closest?.('[data-tip]'); if (target) show(target); });
  document.addEventListener('mouseout', event => { if (event.target.closest?.('[data-tip]')) hide(); });
  document.addEventListener('focusin', event => { const target = event.target.closest?.('[data-tip]'); if (target) show(target); else hide(); });
  document.addEventListener('focusout', hide);
  document.addEventListener('scroll', hide, true);
  document.addEventListener('keydown', event => { if (event.key === 'Escape') hide(); });
}

async function renderBrutoAnalysis() {
  const data = await request('/api/catalog/analysis/brutos');
  if (document.querySelector('nav button.active')?.dataset.page !== 'analysis-brutos') return;
  installInfoTips();
  if (ligaWindow) return renderLigaWindow(data);
  const host = $('content');
  const months = data.parameters.targetMonths;
  const toBuy = data.rows.filter(row => row.supplier && row.need > 0);
  // Visíveis só as ações que pedem atenção; as demais ficam em "Mais ações".
  const more = [
    ['bruto-planilha', 'Atualizar médias pela planilha'],
    ...(data.opsImport ? [] : [['bruto-import-ops', 'Importar OPs de fundição']]),
    ['bruto-open-po', 'Lista de OCs em aberto · Brandex'],
    ['analysis-sync', 'Atualizar PCP']
  ];
  $('page-actions').innerHTML = '<button id="bruto-new-po">Gerar OC' + (toBuy.length ? ' (' + toBuy.length + ')' : '') + '</button>'
    + (data.missingModels ? '<button class="secondary" id="bruto-register">Cadastrar brutos faltantes (' + data.missingModels + ')</button>' : '')
    + (data.pendingBrutoLots ? '<button class="secondary" id="bruto-convert">Gerar OPs dos lotes (' + data.pendingBrutoLots + ')</button>' : '')
    + '<details class="ba-menu"><summary class="secondary">Mais ações</summary><div role="menu">'
    + more.map(([id, label]) => '<button type="button" role="menuitem" id="' + id + '">' + label + '</button>').join('') + '</div></details>';
  const menu = $('page-actions').querySelector('.ba-menu');
  menu.querySelectorAll('button').forEach(button => button.addEventListener('click', () => { menu.open = false; }));
  $('bruto-new-po').onclick = () => renderPurchaseOrderCreate();
  $('bruto-open-po').onclick = () => downloadOpenPurchaseOrders('Brandex').then(() => notify('Lista de OCs em aberto baixada.')).catch(error => notify(error.message, true));
  $('analysis-sync').onclick = () => openPcpUpdate();
  $('bruto-planilha').onclick = () => renderBrutoPlanilha();
  if ($('bruto-import-ops')) $('bruto-import-ops').onclick = () => renderBrutoOpsImport();
  if ($('bruto-convert')) $('bruto-convert').onclick = () => renderBrutoConversion();
  if ($('bruto-register')) $('bruto-register').onclick = () => registerMissingBrutos().catch(error => notify(error.message, true));

  let term = '', onlyNeed = false, origin = '';
  const priorityTip = 'A mesma das OPs de bruto e do Quadro: estoque menos o que as hélices ainda vão usar (Colocar OP), em meses de venda. Menor sobra primeiro. NR vem depois da produção própria.';
  const tips = {
    stock: 'Saldo físico do bruto + OPs de bruto do Polimento em diante (já fundido).',
    in_progress: 'Coquilhas: OPs de bruto em Produzindo fundido. NR: peças pedidas em OC ainda não recebidas.',
    monthly: 'Soma da média mensal das hélices usinadas que usam o bruto: a mesma média da Análise de Hélices, do Tiny ou da planilha. Sem ela, a da aba Cobertura.',
    coverage: 'Estoque ÷ média mensal. A meta é a cobertura desejada.',
    virtual: '(Estoque + em fundição ou em pedido) ÷ média mensal.',
    need: 'Produzir (coquilhas e injetada) = média × meses + Colocar OP das hélices − estoque − em fundição, arredondado para cima em centenas. Comprar (NR) só quando alguma hélice do bruto está abaixo de 2 meses de cobertura (1 mês no fornecedor + 1 mês de produção interna): média dessas hélices × meses − estoque − em pedido.'
  };
  // Ordenação por coluna: clicar alterna crescente/decrescente; Bruto em A–Z; vazios sempre no fim.
  const columns = [
    ['priority', 'Prio.', row => row.priority, true], ['sku', 'Bruto', row => row.sku, false], ['stock', 'Estoque', row => row.stock, true],
    ['in_progress', 'Em produção / pedido', row => row.supplier ? row.on_order : row.casting, true], ['monthly', 'Média mensal', row => row.monthly, true],
    ['coverage', 'Cobertura', row => row.coverage, true], ['virtual', 'Cob. virtual', row => row.virtual_coverage, true],
    ['need', 'Produzir / comprar', row => row.need, true]
  ];
  let sort = { key: 'priority', desc: false };
  const sorted = rows => {
    const [, , value] = columns.find(([key]) => key === sort.key);
    return [...rows].sort((a, b) => {
      const x = value(a), y = value(b);
      if ((x === null || x === undefined) !== (y === null || y === undefined)) return x === null || x === undefined ? 1 : -1;
      const order = typeof x === 'string' ? x.localeCompare(y, 'pt-BR', { numeric: true }) : (x ?? 0) - (y ?? 0);
      return (sort.desc ? -order : order) || a.priority - b.priority;
    });
  };
  const head = () => '<tr>' + columns.map(([key, label, , numeric]) => {
    const active = sort.key === key;
    const next = active && !sort.desc ? 'decrescente' : 'crescente';
    return '<th class="' + (numeric ? 'stock-number' : '') + '" aria-sort="' + (active ? (sort.desc ? 'descending' : 'ascending') : 'none') + '"><span class="ba-th">'
      + '<button type="button" class="stock-sort" data-ba-sort="' + key + '"' + (key === 'priority' ? ' title="' + priorityTip + '"' : '') + ' aria-label="Ordenar por ' + label + ': ' + (key === 'sku' ? (next === 'crescente' ? 'A a Z' : 'Z a A') : next) + '"><span>' + label + '</span><span class="stock-sort-arrow" aria-hidden="true">' + (active ? (sort.desc ? '↓' : '↑') : '↕') + '</span></button>'
      + infoIcon(tips[key], label) + '</span></th>';
  }).join('') + '<th><span class="sr-only">Ações</span></th></tr>';
  const total = key => data.rows.reduce((sum, row) => sum + (row[key] ?? 0), 0);
  const below = data.rows.filter(row => row.own_production && row.coverage !== null && row.coverage < months).length;
  const produce = data.rows.filter(row => row.own_production).reduce((sum, row) => sum + (row.need ?? 0), 0);
  const buy = toBuy.reduce((sum, row) => sum + row.need, 0);
  const saved = data.updatedAt ? 'Salvo por ' + (data.updatedBy ?? '') + ' em ' + new Date(data.updatedAt).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' }) + '.' : 'Valor padrão, ainda não salvo.';
  const pending = [
    data.planilha ? '' : 'Médias da planilha não carregadas (Mais ações → Atualizar médias pela planilha).',
    data.initialImport ? '' : 'Carga inicial do Quadro de prioridades não feita: o estoque em polimento só aparece depois dela.',
    data.opsImport ? '' : 'OPs de fundição da planilha não carregadas (Mais ações → Importar OPs de fundição).'
  ].filter(Boolean);
  const sources = data.planilha ? 'Médias e vínculos hélice → bruto: ' + data.planilha.fileName + ' (' + data.planilha.helices + ' hélices, ' + data.planilha.codes + ' brutos), atualizado por ' + data.planilha.importedBy + ' em ' + new Date(data.planilha.importedAt).toLocaleDateString('pt-BR') + '. A média é a da Análise de Hélices; a desta planilha entra só na hélice que não tem.' : '';
  host.innerHTML = '<section class="pb-summary ba-summary" aria-label="Resumo dos brutos">'
    + '<div class="stock-stat"><small>Estoque de bruto ' + infoIcon(tips.stock, 'Estoque de bruto') + '</small><strong>' + brutoPieces(total('stock')) + ' pç</strong></div>'
    + '<div class="stock-stat"><small>Em fundição ' + infoIcon('OPs de bruto em Produzindo fundido.', 'Em fundição') + '</small><strong>' + brutoPieces(total('casting')) + ' pç</strong></div>'
    + '<div class="stock-stat"><small>Média mensal ' + infoIcon('Soma das médias das hélices usinadas.', 'Média mensal') + '</small><strong>' + brutoPieces(total('monthly')) + ' pç</strong></div>'
    + '<div class="stock-stat"><small>A produzir · comprar ' + infoIcon(tips.need, 'A produzir e comprar') + '</small><strong>' + brutoPieces(produce) + ' · ' + brutoPieces(buy) + ' pç</strong></div>'
    + '</section>' + ligaPanelMarkup(data.liga)
    + '<section class="query-toolbar ba-toolbar"><div class="ba-bar">'
    + '<form id="ba-params" class="ba-months"><label>Meses de cobertura<input id="ba-months" type="number" min="0.1" max="120" step="0.1" value="' + months + '" required></label>'
    + '<button type="submit" id="ba-save" class="secondary">Salvar</button>' + infoIcon(saved + ' ' + below + ' bruto(s) de produção própria abaixo da meta.', 'Cobertura desejada') + '</form>'
    + '<label class="ba-search">Buscar<input id="ba-search" type="search" placeholder="Bruto ou hélice" autocomplete="off"></label>'
    + '<label>Mostrar<select id="ba-origin"><option value="">Todos</option><option value="own">Produção própria</option><option value="supplier">Fornecedor (NR)</option></select></label>'
    + '<label class="check"><input type="checkbox" id="ba-need"> Com OP/OC a gerar</label>'
    + '<span class="ba-count" id="ba-count" role="status" aria-live="polite"></span>'
    + (pending.length ? infoIcon(pending.join(' '), 'Cargas pendentes', 'warn') : '') + infoIcon(sources || 'Médias: as mesmas da Análise de Hélices.', 'Origem dos dados')
    + '<span class="ba-status" id="ba-status" role="status" aria-live="polite"></span></div></section>'
    + '<div class="card table-wrap ba-table-wrap" role="region" aria-label="Brutos; role horizontalmente para ver todas as colunas" tabindex="0">'
    + '<table class="ba-table"><thead id="ba-head"></thead><tbody id="ba-rows"></tbody></table></div>';

  if (data.linkConflicts?.length) host.insertAdjacentHTML('afterbegin', '<details class="card pb-warning ba-conflicts"><summary><strong>Cadastro e planilha indicam brutos diferentes para ' + data.linkConflicts.length + (data.linkConflicts.length === 1 ? ' hélice' : ' hélices') + '.</strong> Vale o cadastro.</summary><ul>'
    + data.linkConflicts.map(item => '<li><strong>' + escapeHtml(item.sku) + '</strong>: cadastro ' + escapeHtml(item.catalog.join(', ')) + ' · planilha ' + escapeHtml(item.sheet) + '</li>').join('') + '</ul></details>');
  bindLigaPanel(data.liga);
  const ligaOf = new Map(data.liga.items.map(item => [item.sku, item]));
  const paint = () => {
    const needle = term.trim().toLocaleLowerCase('pt-BR');
    const rows = data.rows.filter(row => (!onlyNeed || row.need > 0) && (!origin || (origin === 'own') === row.own_production) &&
      (!needle || [row.sku, row.description, ...row.used_by].some(value => String(value ?? '').toLocaleLowerCase('pt-BR').includes(needle))));
    $('ba-count').textContent = rows.length + ' de ' + data.rows.length;
    $('ba-head').innerHTML = head();
    $('ba-head').querySelectorAll('[data-ba-sort]').forEach(button => {
      button.onclick = () => {
        sort = sort.key === button.dataset.baSort ? { key: sort.key, desc: !sort.desc } : { key: button.dataset.baSort, desc: false };
        paint();
        $('ba-head').querySelector('[data-ba-sort="' + sort.key + '"]')?.focus();
      };
    });
    $('ba-rows').innerHTML = sorted(rows).map(row => {
      const tone = row.own_production ? brutoLevels[row.level][1] : '';
      // NR cadastrado: botão sempre disponível. A quantidade sugerida está na coluna ao lado e já vem preenchida.
      const action = row.supplier ? (row.registered && !row.issue ? '<button class="secondary" data-bruto-po="' + escapeHtml(row.key) + '" aria-label="Gerar OC de ' + (row.need > 0 ? brutoPieces(row.need) + ' ' : '') + escapeHtml(row.sku) + '">Gerar OC</button>' : infoIcon(row.issue, 'Pendência', 'warn'))
        : row.need > 0 && row.registered && !row.issue
        ? '<button class="secondary" data-bruto-op="' + escapeHtml(row.product_id) + '" data-quantity="' + row.need + '" aria-label="Abrir OP de ' + brutoPieces(row.need) + ' ' + escapeHtml(row.sku) + '">Abrir OP</button>'
        : row.need > 0 ? infoIcon(row.issue, 'Pendência', 'warn') : '';
      const parts = [[row.physical, 'saldo'], [row.polishing, 'polimento']].filter(([value]) => value > 0);
      const stockTip = parts.length > 1 ? parts.map(([value, label]) => label + ' ' + brutoPieces(value)).join(' · ') : '';
      // Origem geral das médias fica no ícone da barra; por linha, só quando mistura Tiny e planilha.
      const averageTip = row.average_source === 'misto' ? 'As hélices deste bruto usam médias de fontes diferentes.' : '';
      const needTip = row.own_production ? (row.helice_op ? 'Inclui ' + brutoPieces(row.helice_op) + ' pç de Colocar OP das hélices.' : '')
        : row.purchase_triggers?.length ? 'Hélices abaixo de 2 meses: ' + row.purchase_triggers.map(item => item.sku + ' (' + brutoMonths(item.coverage) + ')').join(', ') + '.' : 'Hélices com 2 meses ou mais de cobertura: sem sugestão.';
      const tags = (row.supplier ? '<span class="ba-tag">NR</span>' : '') + (row.registered ? '' : '<span class="ba-tag ba-tag--warn">sem cadastro</span>');
      return '<tr class="' + tone + '">'
        + '<td class="stock-number"><span class="pb-rank"' + (row.own_production ? ' title="' + escapeHtml(brutoLevels[row.level][0] + '. ' + brutoPriorityReason(row)) + '"' : '') + '>' + row.priority + '</span></td>'
        + '<td class="ba-name"><strong>' + escapeHtml(row.sku) + '</strong>' + tags + infoIcon(row.used_by.length ? 'Hélices: ' + row.used_by.join(', ') : 'Sem hélice vinculada.', 'Hélices que usam ' + row.sku) + '</td>'
        + '<td class="stock-number">' + brutoPieces(row.stock) + infoIcon(stockTip, 'Composição do estoque') + '</td>'
        + '<td class="stock-number">' + brutoPieces(row.supplier ? row.on_order : row.casting) + (row.own_production && row.casting && ligaOf.get(row.sku)?.casting_kg ? infoIcon('Vai consumir ' + ligaKg(ligaOf.get(row.sku).casting_kg) + ' de liga.', 'Liga de ' + row.sku) : '') + '</td>'
        + '<td class="stock-number">' + brutoPieces(row.monthly) + infoIcon(averageTip, 'Origem da média') + '</td>'
        + '<td class="stock-number"><strong>' + brutoMonths(row.coverage) + '</strong></td>'
        + '<td class="stock-number">' + brutoMonths(row.virtual_coverage) + '</td>'
        + '<td class="stock-number"><strong>' + (row.need === null ? '—' : brutoPieces(row.need)) + '</strong>' + infoIcon(needTip, 'Detalhe da sugestão') + '</td>'
        + '<td class="row-actions">' + action + '</td></tr>';
    }).join('') || '<tr><td colspan="9"><div class="compact-empty"><strong>Nenhum bruto para os filtros escolhidos.</strong></div></td></tr>';
    host.querySelectorAll('[data-bruto-po]').forEach(button => {
      button.onclick = () => openPurchaseOrderModal(data.rows.find(row => row.key === button.dataset.brutoPo), months, data.seenAt);
    });
    host.querySelectorAll('[data-bruto-op]').forEach(button => {
      button.onclick = () => openBrutoOrderModal({ productId: button.dataset.brutoOp, quantity: Number(button.dataset.quantity), seenAt: data.seenAt }).catch(error => notify(error.message, true));
    });
  };
  $('ba-search').oninput = event => { term = event.target.value; paint(); };
  $('ba-need').onchange = event => { onlyNeed = event.target.checked; paint(); };
  $('ba-origin').onchange = event => { origin = event.target.value; paint(); };
  $('ba-params').onsubmit = async event => {
    event.preventDefault();
    const value = Number($('ba-months').value);
    if (!Number.isFinite(value) || value <= 0 || value > 120) { $('ba-status').textContent = 'Informe um valor maior que zero e até 120 meses.'; return; }
    $('ba-save').disabled = true; $('ba-status').textContent = 'Salvando…';
    try {
      await request('/api/catalog/analysis/brutos/parameters', { method: 'PUT', body: JSON.stringify({ parameters: { targetMonths: value }, version: data.version }) });
      await renderBrutoAnalysis();
      notify('Cobertura desejada: ' + brutoMonths(value) + ' meses.');
    } catch (error) { $('ba-status').textContent = error.message; $('ba-save').disabled = false; }
  };
  paint();
}

// Médias e vínculos hélice → bruto da aba Cobertura; pode ser repetido sempre que a planilha mudar.
function renderBrutoPlanilha() {
  const host = $('content');
  $('page-actions').innerHTML = '<button class="secondary" id="ba-back">Voltar à análise</button>';
  $('ba-back').onclick = () => render();
  host.innerHTML = `<section class="sync-shell"><div class="sync-intro"><span class="badge">Planilha PCP · aba Cobertura</span><span class="sync-step">1. Arquivo · 2. Conferência · 3. Confirmação</span></div>
    <div class="card sync-upload"><label class="sync-drop"><span class="sync-upload-icon" aria-hidden="true">↑</span><strong>Selecione a planilha de PCP</strong>
    <span>Arquivo .xlsm ou .xlsx com a aba Cobertura · até 15 MB</span><input id="ba-planilha-file" type="file" accept=".xlsm,.xlsx"><span class="secondary sync-choose">Selecionar planilha</span></label>
    <p class="sync-rule">Lê, para cada hélice, o Código Bruto e a Média mensal. A análise usa essas médias quando a hélice não tiver média do Tiny. Não altera estoque, OPs nem cadastros. Pode ser atualizado sempre que a planilha mudar.</p></div>
    <p id="pb-status" role="status" aria-live="polite"></p><div id="pb-preview"></div></section>`;
  const input = $('ba-planilha-file'), status = $('pb-status'), panel = $('pb-preview');
  input.onchange = async () => {
    const file = input.files[0];
    if (!file) return;
    panel.innerHTML = ''; status.textContent = 'Lendo planilha…';
    try {
      if (file.size > 15000000) throw new Error('O arquivo excede 15 MB.');
      const fileBase64 = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result).split(',')[1]);
        reader.onerror = () => reject(new Error('Não foi possível ler o arquivo.'));
        reader.readAsDataURL(file);
      });
      const payload = { fileBase64, fileName: file.name };
      const result = await request('/api/catalog/analysis/brutos/planilha/preview', { method: 'POST', body: JSON.stringify(payload) });
      if (!host.contains(panel)) return;
      panel.innerHTML = `<div class="sync-review-head"><div><h3>Confira antes de confirmar</h3><p>${escapeHtml(result.fileName)} · aba ${escapeHtml(result.sheetName)}</p></div><span class="badge warn">Aguardando confirmação</span></div>
        <div class="sync-metrics"><div class="card sync-metric"><small>Hélices</small><strong>${result.helices}</strong></div>
        <div class="card sync-metric"><small>Códigos de bruto</small><strong>${result.codes}</strong></div>
        <div class="card sync-metric"><small>Média mensal total</small><strong>${brutoPieces(result.monthlyTotal)}</strong></div></div>
        <div class="sync-actions"><button class="secondary" id="ba-cancel">Cancelar</button><button id="ba-confirm">Confirmar</button></div>`;
      status.textContent = 'Conferência pronta. Nada foi gravado.';
      $('ba-cancel').onclick = () => render();
      $('ba-confirm').onclick = async () => {
        $('ba-confirm').disabled = true; status.textContent = 'Salvando…';
        try {
          await request('/api/catalog/analysis/brutos/planilha', { method: 'POST', body: JSON.stringify(payload) });
          await render();
          notify(`Médias de ${result.helices} hélices e ${result.codes} brutos atualizadas.`);
        } catch (error) { status.textContent = error.message; $('ba-confirm').disabled = false; }
      };
    } catch (error) { status.textContent = error.message; }
    finally { input.value = ''; }
  };
}

function renderBrutoOpsImport() {
  const host = $('content');
  $('page-actions').innerHTML = '<button class="secondary" id="ba-back">Voltar à análise</button>';
  $('ba-back').onclick = () => render();
  host.innerHTML = `<section class="sync-shell"><div class="sync-intro"><span class="badge">Planilha PCP · aba BRUTO</span><span class="sync-step">1. Arquivo · 2. Conferência · 3. Confirmação</span></div>
    <div class="card sync-upload"><label class="sync-drop"><span class="sync-upload-icon" aria-hidden="true">↑</span><strong>Selecione a planilha de PCP</strong>
    <span>Arquivo .xlsm ou .xlsx com a aba BRUTO · até 15 MB</span><input id="ba-file" type="file" accept=".xlsm,.xlsx"><span class="secondary sync-choose">Selecionar planilha</span></label>
    <p class="sync-rule">Carga única: cada OP de fundição com status "Aberta" na tabela Controle de OPs vira um lote de bruto em Produzindo fundido. Não altera estoque. Depois, use Gerar OPs dos lotes de bruto.</p></div>
    <p id="pb-status" role="status" aria-live="polite"></p><div id="pb-preview"></div></section>`;
  const input = $('ba-file'), status = $('pb-status'), panel = $('pb-preview');
  input.onchange = async () => {
    const file = input.files[0];
    if (!file) return;
    panel.innerHTML = ''; status.textContent = 'Lendo planilha…';
    try {
      if (file.size > 15000000) throw new Error('O arquivo excede 15 MB.');
      const fileBase64 = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result).split(',')[1]);
        reader.onerror = () => reject(new Error('Não foi possível ler o arquivo.'));
        reader.readAsDataURL(file);
      });
      const payload = { fileBase64, fileName: file.name };
      const result = await request('/api/catalog/analysis/brutos/import-ops/preview', { method: 'POST', body: JSON.stringify(payload) });
      if (!host.contains(panel)) return;
      const blocked = result.previousImport && !result.previousImport.sameFile;
      panel.innerHTML = `<div class="sync-review-head"><div><h3>Confira antes de confirmar</h3><p>${escapeHtml(result.fileName)} · aba ${escapeHtml(result.sheetName)}</p></div><span class="badge warn">Aguardando confirmação</span></div>
        ${blocked ? `<p class="card pb-warning">As OPs de fundição já foram carregadas de ${escapeHtml(result.previousImport.fileName)}.</p>` : ''}
        <div class="sync-metrics"><div class="card sync-metric"><small>OPs abertas → lotes de bruto</small><strong>${result.totals.open}</strong><span>${brutoPieces(result.totals.pieces)} pç</span></div>
        <div class="card sync-metric"><small>Outras OPs (polimento, canceladas)</small><strong>${result.totals.others}</strong></div>
        <div class="card sync-metric"><small>Ignoradas</small><strong>${result.totals.skipped}</strong></div></div>
        <div class="card table-wrap"><table><thead><tr><th>OP da planilha</th><th>Coquilha</th><th class="stock-number">Peças</th></tr></thead><tbody>
        ${result.open.map(op => `<tr><td>${escapeHtml(op.number)}</td><td>${escapeHtml(op.code)}</td><td class="stock-number">${brutoPieces(op.quantity)}</td></tr>`).join('')}</tbody></table></div>
        <div class="sync-actions">${blocked ? '' : '<button class="secondary" id="ba-cancel">Cancelar</button><button id="ba-confirm">Confirmar carga</button>'}</div>`;
      status.textContent = 'Conferência pronta. Nada foi gravado.';
      if (blocked) return;
      $('ba-cancel').onclick = () => render();
      $('ba-confirm').onclick = async () => {
        $('ba-confirm').disabled = true; status.textContent = 'Carregando…';
        try {
          await request('/api/catalog/analysis/brutos/import-ops', { method: 'POST', body: JSON.stringify({ ...payload, expectedPlan: result.planToken }) });
          await render();
          notify(`${result.totals.open} OPs de fundição carregadas como lotes de bruto.`);
        } catch (error) { status.textContent = error.message; $('ba-confirm').disabled = false; }
      };
    } catch (error) { status.textContent = error.message; }
    finally { input.value = ''; }
  };
}

async function registerMissingBrutos() {
  const plan = await request('/api/catalog/analysis/brutos/register/preview', { method: 'POST', body: '{}' });
  if (!plan.create.length) { notify(plan.conflicts.length ? plan.conflicts.map(item => item.code + ': ' + item.reason).join(' ') : 'Todos os brutos já estão cadastrados.', Boolean(plan.conflicts.length)); return render(); }
  const conflicts = plan.conflicts.length ? `\n\nNão serão cadastrados:\n${plan.conflicts.map(item => item.code + ' — ' + item.reason).join('\n')}` : '';
  if (!confirm(`Cadastrar ${plan.create.length} brutos como Hélice bruta (família brutos, unidade UN, estoque 0 controlado pelo ERP)?\n\n${plan.create.join(', ')}${conflicts}`)) return;
  const result = await request('/api/catalog/analysis/brutos/register', { method: 'POST', body: '{}' });
  await render();
  notify(`${result.created.length} brutos cadastrados.`);
}

// Ordens de Produção → Brutos: resumo simples do que está em OP, quanto e com qual prioridade.
const brutoLevels = { alta: ['Alta', 'pb-danger'], media: ['Média', 'pb-warn'], baixa: ['Baixa', 'pb-calm'], sem_dados: ['Sem média', ''] };
function brutoPriorityReason(row) {
  if (row.missing > 0) return 'Faltam ' + brutoPieces(row.missing) + ' pç para as hélices' + (row.missing_after_casting > 0 ? '; mesmo com a fundição, faltam ' + brutoPieces(row.missing_after_casting) : row.casting > 0 ? '; a fundição cobre' : '');
  if (row.low_sales) return 'Quase sem venda (' + brutoPieces(row.monthly) + ' por mês)';
  if (row.months_after === null) return 'Sem média de venda para calcular';
  if (row.stock <= 0) return 'Sem estoque';
  return (row.helice_demand > 0 ? 'Depois das hélices, sobra estoque para ' : 'Estoque para ') + brutoMonths(row.months_after) + (row.months_after < 2 ? ' mês' : ' meses');
}
function brutoPrioritiesMarkup(data) {
  const number = (value, tip, label) => '<td class="stock-number">' + value + infoIcon(tip, label) + '</td>';
  const head = (label, tip, numeric) => '<th class="' + (numeric ? 'stock-number' : '') + '"><span class="ba-th">' + label + infoIcon(tip, label) + '</span></th>';
  return '<section class="card br-prio" aria-label="Brutos em produção por prioridade"><div class="br-prio-head"><h2>Em produção, por prioridade</h2><span>' + data.rows.length + (data.rows.length === 1 ? ' bruto · ' : ' brutos · ') + brutoPieces(data.rows.reduce((sum, row) => sum + row.in_production, 0)) + ' pç</span></div>'
    + (data.without_order.length ? '<p class="br-prio-alert"><strong>Em falta e sem OP:</strong> ' + data.without_order.map(row => escapeHtml(row.sku)).join(', ') + '. <button type="button" class="secondary" id="br-analysis">Analisar brutos</button></p>' : '')
    + (data.rows.length ? '<div class="table-wrap ba-table-wrap"><table class="ba-table"><thead><tr>'
      + head('Prioridade', 'O número é o da Análise de Brutos; os que faltam na sequência não têm OP. Conta: estoque menos o que as hélices ainda vão consumir, em meses de venda. Alta: falta peça ou sobra menos de 1 mês. Média: abaixo de ' + brutoPieces(data.targetMonths) + ' meses. Baixa: na meta ou quase sem venda.') + head('Bruto', '')
      + head('Em OP', 'Peças nas OPs de bruto em aberto: fundição e polimento.', true) + head('Estoque', 'Saldo físico + peças em polimento (já fundidas), como na Análise de Brutos.', true)
      + head('Hélices vão usar', 'Colocar OP das hélices que usam este bruto. OP de hélice já aberta não entra: ela baixou o bruto na abertura.', true) + head('Situação', '') + '</tr></thead><tbody>'
      + data.rows.map(row => { const [label, tone] = brutoLevels[row.level]; return '<tr class="' + tone + '"><td class="br-level"><span class="pb-rank">' + (row.priority ?? '—') + '</span> <span>' + label + '</span></td>'
        + '<td class="ba-name"><button type="button" class="br-link" data-bruto-filter="' + escapeHtml(row.sku) + '" title="Ver as OPs deste bruto">' + escapeHtml(row.sku) + '</button>' + infoIcon(row.used_by.length ? 'Hélices: ' + row.used_by.join(', ') : 'Sem hélice vinculada.', 'Hélices que usam ' + row.sku) + '</td>'
        + '<td class="stock-number"><strong>' + brutoPieces(row.in_production) + '</strong><small>' + [[row.casting, 'fundição'], [row.polishing, 'polimento']].filter(([value]) => value > 0).map(([value, name]) => name + ' ' + brutoPieces(value)).join(' · ') + (row.lots_without_order ? ' · ' + brutoPieces(row.lots_without_order) + ' sem OP gerada' : '') + '</small></td>'
        + number(brutoPieces(row.stock)) + number(row.helice_demand ? brutoPieces(row.helice_demand) : '—', row.helices.map(item => item.sku + ': ' + brutoPieces(item.quantity)).join(' · '), 'Hélices a produzir')
        + '<td class="br-reason">' + escapeHtml(brutoPriorityReason(row)) + '</td></tr>'; }).join('') + '</tbody></table></div>' : '<p class="pb-empty br-empty">Nenhum bruto em produção.</p>') + '</section>';
}
