"use strict";
// Análise de Produção → Brutos: tabela da aba BRUTO com os dados do ERP e o quanto gerar de OP de bruto.

const brutoPieces = value => value === null || value === undefined ? '—' : Number(value).toLocaleString('pt-BR', { maximumFractionDigits: 1 });
const brutoMonths = value => value === null || value === undefined ? 'sem média' :
  Number(value).toLocaleString('pt-BR', { minimumFractionDigits: 1, maximumFractionDigits: 1 });

async function renderBrutoAnalysis() {
  const data = await request('/api/catalog/analysis/brutos');
  if (document.querySelector('nav button.active')?.dataset.page !== 'analysis-brutos') return;
  const host = $('content');
  const months = data.parameters.targetMonths;
  const toBuy = data.rows.filter(row => row.supplier && row.need > 0);
  $('page-actions').innerHTML = `${data.missingModels ? `<button id="bruto-register">Cadastrar brutos faltantes (${data.missingModels})</button>` : ''}<button class="secondary" id="bruto-planilha">Atualizar médias pela planilha</button>${data.opsImport ? '' : '<button class="secondary" id="bruto-import-ops">Importar OPs de fundição</button>'}${data.pendingBrutoLots ? `<button class="secondary" id="bruto-convert">Gerar OPs dos lotes de bruto (${data.pendingBrutoLots})</button>` : ''}<button class="secondary" id="bruto-open-po">Lista de OCs em aberto · Brandex</button><button class="secondary" id="bruto-reset">Cancelar OPs do sistema</button><button class="secondary" id="analysis-sync">Sincronizar Tiny</button>`;
  $('bruto-reset').onclick = () => renderProductionReset();
  $('bruto-open-po').onclick = () => downloadOpenPurchaseOrders('Brandex').then(() => notify('Lista de OCs em aberto baixada.')).catch(error => notify(error.message, true));
  $('analysis-sync').onclick = () => renderStockSync({ scope: 'brutos', returnPage: 'analysis-brutos' });
  $('bruto-planilha').onclick = () => renderBrutoPlanilha();
  if ($('bruto-import-ops')) $('bruto-import-ops').onclick = () => renderBrutoOpsImport();
  if ($('bruto-convert')) $('bruto-convert').onclick = () => renderBrutoConversion();
  if ($('bruto-register')) $('bruto-register').onclick = () => registerMissingBrutos().catch(error => notify(error.message, true));

  let term = '', onlyNeed = false, origin = '';
  // Ordenação por coluna: clicar alterna crescente/decrescente; Bruto em A–Z; vazios sempre no fim.
  const columns = [
    ['priority', 'Prio.', row => row.priority, true], ['sku', 'Bruto', row => row.sku, false], ['stock', 'Estoque', row => row.stock, true],
    ['in_progress', 'Em fundição / em pedido', row => row.supplier ? row.on_order : row.casting, true], ['monthly', 'Média mensal', row => row.monthly, true],
    ['coverage', 'Cobertura (meses)', row => row.coverage, true], ['virtual', 'Cobertura virtual', row => row.virtual_coverage, true],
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
  const head = () => `<tr>${columns.map(([key, label, , numeric]) => {
    const active = sort.key === key;
    const next = active && !sort.desc ? 'decrescente' : 'crescente';
    return `<th class="${numeric ? 'stock-number' : ''}" aria-sort="${active ? (sort.desc ? 'descending' : 'ascending') : 'none'}"><button type="button" class="stock-sort" data-ba-sort="${key}" aria-label="Ordenar por ${label}: ${key === 'sku' ? (next === 'crescente' ? 'A a Z' : 'Z a A') : next}"><span>${label}</span><span class="stock-sort-arrow" aria-hidden="true">${active ? (sort.desc ? '↓' : '↑') : '↕'}</span></button></th>`;
  }).join('')}<th><span class="sr-only">Ações</span></th></tr>`;
  const total = key => data.rows.reduce((sum, row) => sum + (row[key] ?? 0), 0);
  const below = data.rows.filter(row => row.own_production && row.coverage !== null && row.coverage < months).length;
  const saved = data.updatedAt ? `Salvo por ${escapeHtml(data.updatedBy ?? '')} em ${escapeHtml(new Date(data.updatedAt).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' }))}.` : 'Valor padrão (ainda não salvo).';
  const sources = [
    data.planilha ? `Médias e vínculos hélice → bruto: ${escapeHtml(data.planilha.fileName)} (${data.planilha.helices} hélices, ${data.planilha.codes} brutos), atualizado por ${escapeHtml(data.planilha.importedBy)} em ${escapeHtml(new Date(data.planilha.importedAt).toLocaleDateString('pt-BR'))}. Hélice com média do Tiny usa a do Tiny.`
      : 'Médias da planilha ainda não carregadas: use Atualizar médias pela planilha. Sem isso, só aparecem médias já sincronizadas do Tiny.',
    data.initialImport ? '' : 'Carga inicial do Quadro de prioridades não feita: o estoque das coquilhas em polimento só aparece depois dela.',
    data.opsImport ? '' : 'OPs de fundição da planilha ainda não carregadas: use Importar OPs de fundição.'
  ].filter(Boolean).join(' ');
  host.innerHTML = `<section class="pb-summary ba-summary" aria-label="Resumo dos brutos">
      <div class="stock-stat"><small>Estoque de bruto</small><strong>${brutoPieces(total('stock'))} pç</strong></div>
      <div class="stock-stat"><small>Em fundição (OP)</small><strong>${brutoPieces(total('casting'))} pç</strong></div>
      <div class="stock-stat"><small>Média mensal (hélices)</small><strong>${brutoPieces(total('monthly'))} pç</strong></div>
      <div class="stock-stat"><small>A produzir para ${brutoMonths(months)} meses</small><strong>${brutoPieces(data.rows.filter(row => row.own_production).reduce((sum, row) => sum + (row.need ?? 0), 0))} pç</strong><small>comprar (NR): ${brutoPieces(toBuy.reduce((sum, row) => sum + row.need, 0))} pç</small></div>
    </section>
    <section class="query-toolbar ba-toolbar"><form class="query-top" id="ba-params">
      <label>Meses de cobertura desejados<input id="ba-months" type="number" min="0.1" max="120" step="0.1" value="${months}" required></label>
      <button type="submit" id="ba-save">Salvar e recalcular</button>
      <span class="ba-saved" role="status" aria-live="polite" id="ba-status">${saved} ${below} bruto${below === 1 ? '' : 's'} de produção própria abaixo da meta.</span>
    </form>
    <div class="query-top ba-filters">
      <label>Buscar<input id="ba-search" type="search" placeholder="Código do bruto ou hélice" autocomplete="off"></label>
      <label>Mostrar<select id="ba-origin"><option value="">Todos os brutos</option><option value="own">Produção própria (coquilhas e injetada)</option><option value="supplier">Fornecedor (nr)</option></select></label>
      <label class="check"><input type="checkbox" id="ba-need"> Somente com OP a gerar</label>
      <span id="ba-count" role="status" aria-live="polite"></span>
    </div>
    <p class="pb-origin">Estoque = saldo físico + OPs de bruto do Polimento em diante (já fundido; aba BRUTO, coluna D). Em fundição = OPs de bruto em Produzindo fundido. Cobertura = estoque ÷ média mensal das hélices que usam o bruto (meta: meses desejados). Cobertura virtual = (estoque + em fundição ou em pedido) ÷ média. Produzir = média × meses + Colocar OP das hélices − estoque − em fundição, arredondado para cima em centenas. Comprar (NR) só quando alguma hélice do bruto está abaixo de 1 mês de cobertura: média dessas hélices × meses − estoque − em pedido. ${sources}</p>
    </section>
    <div class="card table-wrap ba-table-wrap" role="region" aria-label="Brutos; role horizontalmente para ver todas as colunas" tabindex="0">
      <table class="ba-table"><thead id="ba-head"></thead>
      <tbody id="ba-rows"></tbody></table></div>`;

  const paint = () => {
    const needle = term.trim().toLocaleLowerCase('pt-BR');
    const rows = data.rows.filter(row => (!onlyNeed || row.need > 0) && (!origin || (origin === 'own') === row.own_production) &&
      (!needle || [row.sku, row.description, ...row.used_by].some(value => String(value ?? '').toLocaleLowerCase('pt-BR').includes(needle))));
    $('ba-count').textContent = `${rows.length} de ${data.rows.length} brutos`;
    $('ba-head').innerHTML = head();
    $('ba-head').querySelectorAll('[data-ba-sort]').forEach(button => {
      button.onclick = () => {
        sort = sort.key === button.dataset.baSort ? { key: sort.key, desc: !sort.desc } : { key: button.dataset.baSort, desc: false };
        paint();
        $('ba-head').querySelector(`[data-ba-sort="${sort.key}"]`)?.focus();
      };
    });
    $('ba-rows').innerHTML = sorted(rows).map(row => {
      const tone = !row.own_production || row.coverage === null ? '' : row.coverage < 1 ? 'pb-danger' : row.coverage < months ? 'pb-warn' : 'pb-calm';
      // NR: botão igual ao Abrir OP; a janela mostra quantos meses a quantidade cobre.
      // NR cadastrado: botão sempre disponível; com sugestão, já mostra a quantidade.
      const action = row.supplier ? (row.registered && !row.issue ? `<button class="secondary" data-bruto-po="${escapeHtml(row.key)}">${row.need > 0 ? `Gerar OC de ${brutoPieces(row.need)}` : 'Gerar OC'}</button>` : `<small class="ba-issue">${escapeHtml(row.issue ?? '')}</small>`)
        : row.need > 0 && row.registered && !row.issue
        ? `<button class="secondary" data-bruto-op="${escapeHtml(row.product_id)}" data-quantity="${row.need}">Abrir OP de ${brutoPieces(row.need)}</button>`
        : row.need > 0 ? `<small class="ba-issue">${escapeHtml(row.issue ?? '')}</small>` : '';
      const detail = row.physical && row.polishing ? `<small>físico ${brutoPieces(row.physical)} · polimento ${brutoPieces(row.polishing)}</small>` : '';
      const average = row.average_source === 'planilha' ? '<small>média da planilha</small>' : row.average_source === 'misto' ? '<small>Tiny + planilha</small>' : '';
      return `<tr class="${tone}">
        <td class="stock-number"><span class="pb-rank">${row.priority}</span></td>
        <td class="product-name"><strong>${escapeHtml(row.sku)}</strong><small>${row.used_by.length ? 'Hélices: ' + escapeHtml(row.used_by.join(', ')) : 'Sem hélice vinculada'}${row.supplier ? ' · fornecedor' : row.registered ? '' : ' · sem cadastro'}</small></td>
        <td class="stock-number">${brutoPieces(row.stock)}${detail}</td>
        <td class="stock-number">${row.supplier ? `${brutoPieces(row.on_order)}<small>em pedido (OC)</small>` : brutoPieces(row.casting)}</td>
        <td class="stock-number">${brutoPieces(row.monthly)}${average}</td>
        <td class="stock-number"><strong>${brutoMonths(row.coverage)}</strong></td>
        <td class="stock-number">${brutoMonths(row.virtual_coverage)}</td>
        <td class="stock-number"><strong>${row.need === null ? '—' : brutoPieces(row.need)}</strong>${row.own_production ? (row.helice_op ? `<small>inclui ${brutoPieces(row.helice_op)} de OP das hélices</small>` : '') : (row.purchase_triggers?.length ? `<small>hélices abaixo de 1 mês: ${escapeHtml(row.purchase_triggers.map(item => `${item.sku} (${brutoMonths(item.coverage)})`).join(', '))}</small>` : '<small>hélices com 1 mês ou mais</small>')}</td>
        <td class="row-actions">${action}</td></tr>`;
    }).join('') || '<tr><td colspan="9"><div class="compact-empty"><strong>Nenhum bruto para os filtros escolhidos.</strong></div></td></tr>';
    host.querySelectorAll('[data-bruto-po]').forEach(button => {
      button.onclick = () => openPurchaseOrderModal(data.rows.find(row => row.key === button.dataset.brutoPo), months);
    });
    host.querySelectorAll('[data-bruto-op]').forEach(button => {
      button.onclick = () => openBrutoOrderModal({ productId: button.dataset.brutoOp, quantity: Number(button.dataset.quantity) }).catch(error => notify(error.message, true));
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
      notify(`Cobertura desejada: ${brutoMonths(value)} meses.`);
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
