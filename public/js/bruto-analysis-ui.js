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
  $('page-actions').innerHTML = `${data.missingModels ? `<button id="bruto-register">Cadastrar brutos faltantes (${data.missingModels})</button>` : ''}${data.opsImport ? '' : '<button class="secondary" id="bruto-import-ops">Importar OPs de fundição</button>'}${data.pendingBrutoLots ? `<button class="secondary" id="bruto-convert">Gerar OPs dos lotes de bruto (${data.pendingBrutoLots})</button>` : ''}<button class="secondary" id="analysis-sync">Sincronizar Tiny</button>`;
  $('analysis-sync').onclick = () => renderStockSync({ scope: 'brutos', returnPage: 'analysis-brutos' });
  if ($('bruto-import-ops')) $('bruto-import-ops').onclick = () => renderBrutoOpsImport();
  if ($('bruto-register')) $('bruto-register').onclick = () => registerMissingBrutos().catch(error => notify(error.message, true));
  if ($('bruto-convert')) $('bruto-convert').onclick = () => renderBrutoConversion();

  let term = '', onlyNeed = false;
  const own = data.rows;
  const total = key => own.reduce((sum, row) => sum + (row[key] ?? 0), 0);
  const below = own.filter(row => row.coverage !== null && row.coverage < months).length;
  const saved = data.updatedAt ? `Salvo por ${escapeHtml(data.updatedBy ?? '')} em ${escapeHtml(new Date(data.updatedAt).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' }))}.` : 'Valor padrão (ainda não salvo).';
  host.innerHTML = `<section class="pb-summary ba-summary" aria-label="Resumo dos brutos">
      <div class="stock-stat"><small>Estoque de bruto</small><strong>${brutoPieces(total('physical'))} pç</strong></div>
      <div class="stock-stat"><small>Produzindo (fundição + polimento)</small><strong>${brutoPieces(total('in_production'))} pç</strong></div>
      <div class="stock-stat"><small>A produzir para ${brutoMonths(months)} meses</small><strong>${brutoPieces(total('need'))} pç</strong></div>
      <div class="stock-stat"><small>Brutos abaixo da meta</small><strong>${below}</strong></div>
    </section>
    <section class="query-toolbar ba-toolbar"><form class="query-top" id="ba-params">
      <label>Meses de cobertura desejados<input id="ba-months" type="number" min="0.1" max="120" step="0.1" value="${months}" required></label>
      <button type="submit" id="ba-save">Salvar e recalcular</button>
      <span class="ba-saved" role="status" aria-live="polite" id="ba-status">${saved}</span>
    </form>
    <div class="query-top ba-filters">
      <label>Buscar<input id="ba-search" type="search" placeholder="Código do bruto ou hélice" autocomplete="off"></label>
      <label class="check"><input type="checkbox" id="ba-need"> Somente com OP a gerar</label>
      <span id="ba-count" role="status" aria-live="polite"></span>
    </div>
    <p class="pb-origin">Cobertura = (estoque + produzindo) ÷ média mensal das hélices que usam o bruto. Produzir = média × meses − estoque − produzindo, arredondado para cima em centenas (aba BRUTO).
    ${data.opsImport ? ` OPs de fundição da planilha carregadas de ${escapeHtml(data.opsImport.fileName)}.` : ' As OPs de fundição abertas da planilha ainda não foram carregadas: use Importar OPs de fundição para não superestimar a necessidade.'}</p>
    </section>
    <div class="card table-wrap ba-table-wrap" role="region" aria-label="Brutos; role horizontalmente para ver todas as colunas" tabindex="0">
      <table class="ba-table"><thead><tr><th class="stock-number">Prio.</th><th>Bruto</th><th class="stock-number">Estoque</th><th class="stock-number">Produzindo</th>
      <th class="stock-number">Média mensal</th><th class="stock-number">Cobertura (meses)</th><th class="stock-number">Produzir</th><th><span class="sr-only">Ações</span></th></tr></thead>
      <tbody id="ba-rows"></tbody></table></div>`;

  const paint = () => {
    const needle = term.trim().toLocaleLowerCase('pt-BR');
    const rows = data.rows.filter(row => (!onlyNeed || row.need > 0) &&
      (!needle || [row.sku, row.description, ...row.used_by].some(value => String(value ?? '').toLocaleLowerCase('pt-BR').includes(needle))));
    $('ba-count').textContent = `${rows.length} bruto${rows.length === 1 ? '' : 's'}`;
    $('ba-rows').innerHTML = rows.map(row => {
      const tone = row.coverage === null ? '' : row.coverage < 1 ? 'pb-danger' : row.coverage < months ? 'pb-warn' : 'pb-calm';
      const action = row.need > 0 && row.registered && !row.issue
        ? `<button class="secondary" data-bruto-op="${escapeHtml(row.product_id)}" data-quantity="${row.need}">Abrir OP de ${brutoPieces(row.need)}</button>`
        : row.need > 0 ? `<small class="ba-issue">${escapeHtml(row.issue ?? '')}</small>` : '';
      return `<tr class="${tone}">
        <td class="stock-number"><span class="pb-rank">${row.priority}</span></td>
        <td class="product-name"><strong>${escapeHtml(row.sku)}</strong><small>${row.used_by.length ? 'Hélices: ' + escapeHtml(row.used_by.join(', ')) : 'Sem hélice vinculada'}${row.registered ? '' : ' · sem cadastro'}</small></td>
        <td class="stock-number">${brutoPieces(row.physical)}</td>
        <td class="stock-number">${brutoPieces(row.in_production)}${row.in_production ? `<small>fundição ${brutoPieces(row.casting)} · polimento ${brutoPieces(row.polishing)}</small>` : ''}</td>
        <td class="stock-number">${brutoPieces(row.monthly)}</td>
        <td class="stock-number"><strong>${brutoMonths(row.coverage)}</strong></td>
        <td class="stock-number"><strong>${row.need === null ? '—' : brutoPieces(row.need)}</strong></td>
        <td class="row-actions">${action}</td></tr>`;
    }).join('') || '<tr><td colspan="8"><div class="compact-empty"><strong>Nenhum bruto para os filtros escolhidos.</strong></div></td></tr>';
    host.querySelectorAll('[data-bruto-op]').forEach(button => {
      button.onclick = () => openBrutoOrderModal({ productId: button.dataset.brutoOp, quantity: Number(button.dataset.quantity) }).catch(error => notify(error.message, true));
    });
  };
  $('ba-search').oninput = event => { term = event.target.value; paint(); };
  $('ba-need').onchange = event => { onlyNeed = event.target.checked; paint(); };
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
