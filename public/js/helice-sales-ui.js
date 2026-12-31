/* Vendas mês a mês: envio, média corrigida das hélices e hélices sem venda. As contas são do servidor (server/sales-history.js e idle-helices.js). */
const salesMonth = month => ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez'][Number(month.slice(5)) - 1] + '/' + month.slice(2, 4);
const salesUses = [['usar', 'Usar'], ['antecipada', 'Compra antecipada'], ['fora', 'Não usar']];

function renderSalesImport() {
  const host = $('content');
  installInfoTips();
  $('page-actions').innerHTML = '<button class="secondary" id="sh-back">Voltar à análise</button>';
  $('sh-back').onclick = () => render();
  host.innerHTML = '<section class="sync-shell"><div class="card sync-upload"><label class="sync-drop"><span class="sync-upload-icon" aria-hidden="true">↑</span><strong>Vendas mês a mês</strong>'
    + '<span>Planilha com a coluna SKU e uma coluna por mês (jan/25, fev/25…) · até 15 MB</span><input id="sh-file" type="file" accept=".xlsx,.xls,.xlsm"><span class="secondary sync-choose">Selecionar planilha</span></label>'
    + '<p class="sync-rule">Dá a média de venda das hélices e dos suprimentos e mostra as hélices que pararam de vender. Não altera estoque, OPs nem cadastros.</p></div>'
    + '<p id="sh-status" role="status" aria-live="polite"></p><div id="sh-preview"></div></section>';
  const input = $('sh-file'), status = $('sh-status'), panel = $('sh-preview'), metric = (label, value) => '<div class="card sync-metric"><small>' + label + '</small><strong>' + value + '</strong></div>';
  const show = async (payload, uses) => {
    const result = await request('/api/catalog/analysis/helices/vendas/preview', { method: 'POST', body: JSON.stringify({ ...payload, uses }) });
    if (!host.contains(panel)) return;
    const chosen = result.months.map(entry => entry.use);
    panel.innerHTML = '<div class="sync-review-head"><div><h3>Confira os meses</h3><p>' + escapeHtml(result.fileName) + '</p></div><span class="badge warn">Aguardando confirmação</span></div>'
      + '<div class="sync-metrics">' + metric('Hélices com venda', result.helices) + metric('Média das hélices por mês', brutoPieces(result.average) + ' pç') + metric('Itens na planilha', brutoPieces(result.items)) + metric('Meses na média', result.window.length + ' <span>' + salesMonth(result.window[0]) + ' a ' + salesMonth(result.window.at(-1)) + '</span>') + '</div>'
      + (result.without.length ? '<details class="card sync-group"><summary><span>Hélices fora do arquivo, contadas sem venda</span><span class="badge">' + result.without.length + '</span></summary><p>' + result.without.map(escapeHtml).join(', ') + '</p></details>' : '')
      + (result.broken.length ? '<details class="card sync-group" open><summary><span>Células com erro na planilha, fora da conta</span><span class="badge warn">' + result.broken.length + '</span></summary><ul>' + result.broken.map(item => '<li><strong>' + escapeHtml(item.sku) + '</strong> · ' + item.months.map(salesMonth).join(', ') + '</li>').join('') + '</ul></details>' : '')
      + '<div class="card table-wrap ba-table-wrap"><table class="ba-table la-list sh-months"><thead><tr><th>Mês</th><th class="stock-number">Hélices vendidas</th><th><span class="ba-th">Situação' + infoIcon('Usar: entra na média. Compra antecipada: o que passou do normal é dividido com os 2 meses seguintes. Não usar: fica fora da média e da conta de meses sem venda.', 'Situação do mês') + '</span></th></tr></thead><tbody>'
      + result.months.map((entry, at) => '<tr><td>' + salesMonth(entry.month) + '</td><td class="stock-number">' + brutoPieces(entry.pieces) + '</td><td><select data-month="' + at + '" aria-label="Situação de ' + salesMonth(entry.month) + '">' + salesUses.map(([key, label]) => '<option value="' + key + '"' + (key === entry.use ? ' selected' : '') + '>' + label + '</option>').join('') + '</select>' + (entry.reason ? '<small>' + escapeHtml(entry.reason) + '</small>' : '') + '</td></tr>').reverse().join('') + '</tbody></table></div>'
      + '<div class="sync-actions"><button type="button" class="secondary" id="sh-cancel">Cancelar</button><button type="button" id="sh-confirm">Usar estas vendas</button></div>';
    status.textContent = 'Conferência pronta. Nada foi gravado.';
    $('sh-cancel').onclick = () => render();
    panel.querySelectorAll('[data-month]').forEach(select => { select.onchange = async () => {
      const at = Number(select.dataset.month), before = chosen[at];
      chosen[at] = select.value;
      panel.querySelectorAll('select,button').forEach(control => { control.disabled = true; });
      try { await show(payload, chosen); panel.querySelector('[data-month="' + at + '"]')?.focus(); }
      catch (error) { chosen[at] = before; select.value = before; panel.querySelectorAll('select,button').forEach(control => { control.disabled = false; }); status.textContent = error.message; }
    }; });
    $('sh-confirm').onclick = async () => {
      panel.querySelectorAll('select,button').forEach(control => { control.disabled = true; });
      status.textContent = 'Salvando…';
      try {
        await request('/api/catalog/analysis/helices/vendas', { method: 'POST', body: JSON.stringify({ ...payload, uses: chosen, expectedPlan: result.planToken }) });
        await render();
        notify('Média de hélices e suprimentos: vendas mês a mês.');
      } catch (error) { status.textContent = error.message; panel.querySelectorAll('select,button').forEach(control => { control.disabled = false; }); }
    };
  };
  input.onchange = async () => {
    const file = input.files[0];
    if (!file) return;
    panel.innerHTML = ''; status.textContent = 'Lendo planilha…';
    try { await show({ fileBase64: await drFile64(file), fileName: file.name }); }
    catch (error) { status.textContent = error.message; }
    finally { input.value = ''; }
  };
}

const idleDecisions = [['produzir', 'Produzir', 'danger'], ['nao', 'Não produzir', 'success'], ['pedido', 'Só sob pedido', ''], ['conferir', 'Sem saldo informado', 'warning']];
// Motivo em uma linha; os números são os do servidor.
function idleReason(item) {
  const have = item.virtual > 0 ? 'há ' + brutoPieces(item.virtual) : 'não há estoque';
  if (item.decision === 'conferir') return 'Informe o estoque para saber.';
  if (item.decision === 'pedido') return item.months_sold ? 'Vendeu em só ' + (item.months_sold === 1 ? '1 mês' : item.months_sold + ' meses') + ' do período.' : 'Nunca vendeu no período.';
  if (item.decision === 'nao') return item.recurring ? 'O estoque cobre a próxima venda (' + brutoPieces(item.keep) + ' pç).' : (item.months_sold ? 'Quase não vende e ' : 'Nunca vendeu no período e ') + (item.stock_one > 0 ? 'ainda tem estoque.' : 'há ' + brutoPieces(item.incoming) + ' pç em produção.');
  if (item.virtual < 0) return 'Já foi vendida e faltam ' + brutoPieces(-item.virtual) + ' pç.';
  return item.season >= item.typical ? 'Vendeu ' + brutoPieces(item.season) + ' nesta época no ano passado e ' + have + '.' : 'Costuma vender ' + brutoPieces(item.typical) + ' por vez e ' + have + '.';
}
async function renderIdleHelices() {
  const host = $('content');
  installInfoTips();
  $('page-actions').innerHTML = '<button class="secondary" id="ih-back">Voltar à análise</button>';
  $('ih-back').onclick = () => render();
  host.innerHTML = '<p id="ih-loading" role="status">Carregando hélices sem venda…</p>';
  const loading = $('ih-loading');
  let data;
  try { data = await request('/api/catalog/analysis/helices/sem-venda'); } catch (error) { if (host.contains(loading)) loading.textContent = error.message; return; }
  if (!host.contains(loading)) return;
  if (!data.history) {
    host.innerHTML = '<section class="card op-panel"><p>Envie as vendas mês a mês para ver as hélices que pararam de vender.</p><button type="button" id="ih-send">Enviar vendas</button></section>';
    $('ih-send').onclick = () => renderSalesImport();
    return;
  }
  const used = data.history.months.filter((_, at) => data.history.uses[at] !== 'fora'), out = data.history.months.filter((month, at) => data.history.uses[at] === 'fora' && month > used[0]);
  let decision = 'all';
  host.innerHTML = '<section class="query-toolbar ba-toolbar"><div class="ba-bar ih-bar"><label>Sem venda há<select id="ih-months">' + [1, 2, 3, 6, 12].map(value => '<option value="' + value + '"' + (value === 3 ? ' selected' : '') + '>' + value + (value === 1 ? ' mês ou mais' : ' meses ou mais') + '</option>').join('') + '</select></label>'
    + '<label class="ba-search">Buscar<input id="ih-search" type="search" placeholder="Hélice ou SKU" autocomplete="off"></label></div></section>'
    + '<section class="helice-filters" aria-label="Precisa produzir?"><div class="analysis-status-filters" id="ih-filters"></div>'
    + infoIcon('Hélice que vendeu em 3 meses ou mais do período precisa ter em estoque ou produção o maior entre a venda normal de um mês e o que vendeu nos próximos 3 meses do ano passado. Abaixo disso: produzir. Vendeu menos vezes: só sob pedido. Esta tela não abre OP nem muda a sugestão da análise.', 'Como decide') + '</section>'
    + '<div class="card table-wrap ba-table-wrap"><table class="ba-table ih-table"><thead><tr><th>Hélice</th><th class="stock-number">Sem venda</th><th>Precisa produzir?</th><th class="stock-number"><span class="ba-th">Estoque 1' + infoIcon('Estoque físico − vendido.', 'Estoque 1') + '</span></th><th class="stock-number">Em produção</th>'
    + '<th class="stock-number"><span class="ba-th">Mesma época' + infoIcon('Peças vendidas, no ano passado, nos próximos 3 meses.', 'Mesma época') + '</span></th><th class="stock-number"><span class="ba-th">Colocar OP' + infoIcon('Sugestão atual da Análise de Produção.', 'Colocar OP') + '</span></th></tr></thead><tbody id="ih-rows"></tbody></table></div>'
    + '<p class="dr-foot">Vendas de ' + salesMonth(used[0]) + ' a ' + salesMonth(used.at(-1)) + ', planilha ' + escapeHtml(data.history.file_name) + '.' + (out.length ? ' Fora da conta: ' + out.map(salesMonth).join(', ') + '.' : '') + '</p>';
  const paint = () => {
    const months = Number($('ih-months').value), query = CatalogQuery.normalize($('ih-search').value);
    const list = data.items.filter(item => item.idle >= months && (!query || [item.sku, item.description].some(value => CatalogQuery.normalize(value).includes(query))));
    const groups = [['all', 'Todas', ''], ...idleDecisions].filter(([key]) => key !== 'conferir' || list.some(item => item.decision === key));
    if (!groups.some(([key]) => key === decision)) decision = 'all';
    $('ih-filters').innerHTML = groups.map(([key, label, tone]) => '<button type="button" class="analysis-filter ' + (tone ? 'analysis-legend analysis-legend--' + tone + ' ' : '') + (key === decision ? 'is-selected' : '') + '" data-decision="' + key + '" aria-pressed="' + (key === decision) + '">' + label + '<span>' + list.filter(item => key === 'all' || item.decision === key).length + '</span></button>').join('');
    $('ih-filters').querySelectorAll('button').forEach(button => { button.onclick = () => { decision = button.dataset.decision; paint(); $('ih-filters').querySelector('[data-decision="' + decision + '"]').focus(); }; });
    const order = idleDecisions.map(([key]) => key), rows = list.filter(item => decision === 'all' || item.decision === decision).sort((a, b) => order.indexOf(a.decision) - order.indexOf(b.decision) || b.idle - a.idle || a.sku.localeCompare(b.sku, 'pt-BR'));
    $('ih-rows').innerHTML = rows.map(item => { const [, label, tone] = idleDecisions.find(([key]) => key === item.decision), number = value => value === null ? '—' : brutoPieces(value);
      return '<tr><td class="product-name"><strong>' + escapeHtml(item.sku) + '</strong><small>' + escapeHtml(item.description) + '</small></td>'
        + '<td class="stock-number">' + item.idle + (item.idle === 1 ? ' mês' : ' meses') + '<small>' + (item.last ? 'última: ' + salesMonth(item.last) + ', ' + brutoPieces(item.last_quantity) + ' pç' : 'nenhuma venda') + '</small>' + (item.later.length ? '<small>a conferir: ' + item.later.map(entry => brutoPieces(entry.quantity) + ' em ' + salesMonth(entry.month)).join(', ') + '</small>' : '') + '</td>'
        + '<td class="ih-decision"><strong class="ih-' + (tone || 'plain') + '">' + label + (item.quantity ? ' ' + brutoPieces(item.quantity) + ' pç' : '') + '</strong><small>' + idleReason(item) + '</small></td>'
        + '<td class="stock-number">' + number(item.stock_one) + '</td><td class="stock-number">' + number(item.incoming) + '</td><td class="stock-number">' + number(item.season) + '</td><td class="stock-number">' + number(item.suggested_op) + '</td></tr>'; }).join('')
      || '<tr><td colspan="7" class="empty">Nenhuma hélice nesta situação.</td></tr>';
  };
  $('ih-months').onchange = paint; $('ih-search').oninput = paint;
  paint();
}
