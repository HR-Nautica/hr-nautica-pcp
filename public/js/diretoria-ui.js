"use strict";
// Aba Diretoria: faltas e o motivo, giro, acuracidade, ruptura, curva ABC e custos. Contas e acesso em server/diretoria.js; custos em server/cost-sheet.js; balanço em server/balance-closing.js.
const DR_API = '/api/diretoria', drReasons = {
  cobertura: ['Cobertura', 'O estoque estava curto: não havia pedido, ele não cobria a falta, ou foi aberto quando o estoque já não durava até ele chegar.'],
  compras: ['Compras', 'A OC já estava aberta e passou do prazo para chegar.'], producao: ['Produção', 'A OP já estava aberta e passou do prazo.'],
  semdata: ['Sem data', 'Há pedido aberto, mas é da carga inicial: o sistema não sabe quando foi feito.'], venda: ['Vendeu acima da média', 'A venda dos últimos 30 dias passou de 2 vezes a média do mês. Está ok.'] };
const drTabs = { faltas: 'Faltas', giro: 'Giro e ruptura', abc: 'Curva ABC', custos: 'Custos', balanco: 'Balanço' };
let drTab = 'faltas';
const drNumber = (value, digits = 0) => Number(value).toLocaleString('pt-BR', { maximumFractionDigits: digits }), drPercent = value => value === null ? '—' : drNumber(value * 100, 1) + '%';
const drMoney = value => value === null || value === undefined ? '—' : 'R$ ' + drNumber(value), drDay = value => new Date(value).toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' });
const drCents = value => value === null || value === undefined ? '—' : 'R$ ' + Number(value).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }), drMonth = month => month.slice(5) + '/' + month.slice(0, 4);
const drTurn = value => value === null ? '—' : drNumber(value, 1) + '×', drMonths = value => value === null ? '—' : drNumber(value, 1) + (value === 1 ? ' mês' : ' meses');

async function showDiretoriaMenu() {
  try { $('nav-group-diretoria').hidden = (await request(DR_API + '/access')).access === 'none'; } catch { $('nav-group-diretoria').hidden = true; }
}

async function renderDiretoria() {
  const here = () => document.querySelector('nav button.active')?.dataset.page === 'diretoria';
  const { access } = await request(DR_API + '/access');
  if (!here()) return;
  if (access === 'open') {
    $('content').innerHTML = '<div class="card compact-empty"><strong>Esta aba é de um usuário só.</strong><p>Ao confirmar, só o usuário <b>' + escapeHtml(window.PCP_CURRENT_USER) + '</b> vê esta aba. Ela some do menu dos outros administradores.</p><button id="dr-claim">Só eu vejo esta aba</button></div>';
    $('dr-claim').onclick = async event => { event.target.disabled = true; try { await request(DR_API + '/claim', { method: 'POST', body: '{}' }); await render(); } catch (error) { notify(error.message, true); await render(); } };
    return;
  }
  const data = await request(DR_API);
  if (!here()) return;
  installInfoTips();
  const { total } = data, now = data.items.filter(item => item.shortage?.now), tile = (label, value, note, tip, bad) => '<div class="dr-tile' + (bad ? ' dr-tile--bad' : '') + '"><span>' + label + infoIcon(tip, label) + '</span><strong>' + value + '</strong><small>' + note + '</small></div>';
  const wrong = now.filter(item => !item.shortage.reasons.includes('venda')).length, causes = ['cobertura', 'compras', 'producao'].map(reason => [now.filter(item => item.shortage.reasons.includes(reason)).length, drReasons[reason][0].toLowerCase()]).filter(([count]) => count).map(([count, name]) => drNumber(count) + ' ' + name).join(' · ');
  $('page-actions').innerHTML = '<button class="secondary" id="dr-release">Liberar aba</button>';
  $('dr-release').onclick = () => openModal('Liberar a aba Diretoria', 'DIRETORIA', '<p>Você deixa de ser o dono da aba. O próximo administrador que a abrir pode ficar com ela.</p>', async () => { await request(DR_API + '/release', { method: 'POST', body: '{}' }); });
  $('content').innerHTML = '<section class="dr-tiles" aria-label="Resumo">'
    + tile('Faltando agora', drNumber(now.length), now.length ? causes || 'venda acima da média' : 'nenhum item', 'Itens de venda com vendido maior que o estoque. O mesmo item pode ter mais de um motivo.', wrong > 0)
    + tile('Ruptura', drPercent(total.rupture), drNumber(total.ruptures) + ' de ' + drNumber(total.moving - total.no_balance) + ' itens que giram', 'Itens com saída no mês e sem estoque livre (estoque menos vendido igual a zero ou menos).')
    + tile('Giro do estoque', drTurn(total.turnover), total.turnover === null ? 'falta o custo dos itens' : 'por ano · dura ' + drMonths(total.coverage), 'Saída de um ano dos itens de venda, pelo custo, dividida pelo valor de todo o estoque.')
    + tile('Acuracidade', drPercent(total.accuracy), total.counted ? drNumber(total.right) + ' de ' + drNumber(total.counted) + ' itens contados' : 'nenhuma contagem ainda', 'Itens em que a última contagem, em até 12 meses, bateu com o saldo do sistema. A primeira contagem de um item não entra.')
    + tile('Valor em estoque', drMoney(total.stock_value || null), total.without_cost ? drNumber(total.without_cost) + ' itens sem custo' : data.costs.month ? 'custos de ' + drMonth(data.costs.month) : 'a custo médio', 'Estoque físico × custo da planilha do balanço. O que não está nela usa o custo médio do Tiny. Item sem custo não entra.') + '</section>'
    + (data.costs.any ? '' : '<p class="dr-note">Faltam os custos: envie a planilha do balanço em <b>Custos</b> para calcular giro, curva ABC e valor em estoque.</p>')
    + (data.uncounted ? '<p class="dr-note">' + drNumber(data.uncounted) + (data.uncounted === 1 ? ' material espera' : ' materiais esperam') + ' a primeira contagem e fica' + (data.uncounted === 1 ? '' : 'm') + ' fora da ruptura.</p>' : '')
    + '<div class="dr-tabs" role="group" aria-label="Escolha o que ver">' + Object.entries(drTabs).map(([key, name]) => '<button type="button" class="secondary" data-dr="' + key + '">' + name + '</button>').join('') + '</div><div id="dr-body"></div>';
  const paint = () => { document.querySelectorAll('[data-dr]').forEach(button => button.setAttribute('aria-pressed', String(button.dataset.dr === drTab))); ({ faltas: drShortages, giro: drTurnover, abc: drAbc, custos: drCosts, balanco: drBalance })[drTab](data); };
  document.querySelectorAll('[data-dr]').forEach(button => { button.onclick = () => { drTab = button.dataset.dr; paint(); }; });
  paint();
}

const drCell = content => '<td class="stock-number">' + content + '</td>', drItem = item => '<td class="sp-item"><strong>' + escapeHtml(item.description) + '</strong><small>' + escapeHtml(item.sku) + '</small></td>';
const drTable = label => '<div class="card table-wrap ba-table-wrap sp-table dr-table" role="region" aria-label="' + label + '" tabindex="0"><table class="ba-table"><thead id="sp-head"></thead><tbody id="sp-rows"></tbody></table></div>';
const drEmpty = (columns, message) => '<tr><td colspan="' + columns + '"><div class="compact-empty"><strong>' + message + '</strong></div></td></tr>';
const drSelect = (id, label, all, entries) => '<label>' + label + '<select id="' + id + '">' + (all ? '<option value="">' + all + '</option>' : '') + entries.map(([key, name]) => '<option value="' + key + '">' + escapeHtml(name) + '</option>').join('') + '</select></label>';
const drBar = selects => '<section class="query-toolbar ba-toolbar sp-toolbar"><div class="ba-bar"><label class="ba-search">Buscar<input id="dr-search" type="search" placeholder="Item ou SKU" autocomplete="off"></label>' + selects + '<span class="ba-count" id="dr-count" role="status" aria-live="polite"></span></div></section>';
// Lista com busca, filtros e ordenação pelo título da coluna.
function drList({ page, rows, columns, filters, row, empty }) {
  const paint = () => {
    const words = supplyWords($('dr-search').value), found = rows.filter(item => supplyMatch(item, words) && filters.every(([id, test]) => !$(id).value || test(item, $(id).value)));
    $('dr-count').textContent = drNumber(found.length) + ' de ' + drNumber(rows.length);
    $('sp-rows').innerHTML = sorted(found).map(row).join('') || drEmpty(columns.length, empty);
  }, sorted = supplySort(page, columns, paint);
  $('dr-search').oninput = paint; for (const [id] of filters) $(id).onchange = paint;
  paint();
}

// O pedido que explica a falta: quando abriu, quanto o estoque durava naquele dia e quanto demorou.
function drWhy({ reasons, order, others, target }) {
  if (reasons.includes('venda')) return '';
  if (!order) return 'Nenhuma OP ou OC aberta quando faltou.';
  const number = order.number ? (/^[A-Z]/.test(order.number) ? '' : order.type + ' ') + order.number : order.type, days = drNumber(order.days ?? 0) + (order.days === 1 ? ' dia' : ' dias');
  const cover = order.coverage === null ? '' : order.coverage <= 0 ? ', já em falta' : ', com ' + drNumber(order.coverage, 1) + (order.coverage >= 1.95 ? ' meses' : ' mês') + ' de estoque' + (target ? ' (meta ' + drNumber(target, 1) + ')' : '');
  return escapeHtml(number) + (order.opened ? ' aberta em ' + drDay(order.opened + 'T12:00:00-03:00') + (order.after ? ', depois de faltar' : cover) + (order.closed ? '; levou ' : '; há ') + days : order.since ? ' já existia em ' + drDay(order.since + 'T12:00:00-03:00') + (order.closed ? '' : ', há ' + days) : ' sem data de abertura')
    + ' · prazo ' + drNumber(order.limit) + (order.arrived && !order.closed ? '. Chegou, falta conferir' : '') + (others ? '. Mais ' + drNumber(others) + (others === 1 ? ' pedido' : ' pedidos') : '') + '.';
}
function drShortages(data) {
  const rows = data.items.filter(item => item.shortage), keys = Object.keys(drReasons), order = item => Math.min(...item.shortage.reasons.map(reason => keys.indexOf(reason)));
  $('dr-body').innerHTML = drBar(drSelect('dr-when', 'Quando', '', [['now', 'Agora (' + rows.filter(item => item.shortage.now).length + ')'], ['all', '30 dias (' + rows.length + ')']]) + drSelect('dr-reason', 'Motivo', 'Todos', Object.entries(drReasons).map(([key, [name]]) => [key, name + ' (' + rows.filter(item => item.shortage.reasons.includes(key)).length + ')'])))
    + drTable('Itens que faltaram') + '<p class="dr-foot">Prazo da OC: ' + data.rule.oc + ' dias. Prazo da OP: os meses em produção definidos na cobertura. A cobertura do dia só aparece quando havia Atualizar PCP até a abertura do pedido. Venda de 30 dias calculada pelas planilhas do Atualizar PCP: pedidos novos mais o que saiu do estoque.' + (data.sales.complete ? '' : ' <b>O histórico começa em ' + drDay(data.sales.since) + ' e ainda não tem 30 dias</b>: a venda do mês pode estar menor que a real, e o motivo pode mudar.') + '</p>';
  $('sp-head').closest('table').classList.add('dr-why');
  drList({ page: 'dr-faltas', rows, empty: 'Nada faltando para os filtros escolhidos.', filters: [['dr-when', (item, value) => value === 'all' || item.shortage.now], ['dr-reason', (item, value) => item.shortage.reasons.includes(value)]], columns: [
    { label: 'Motivo', first: 'asc', get: item => order(item) * 1e9 - item.shortage.quantity, tip: 'Cobertura: o estoque estava curto quando o pedido foi aberto, ou não havia pedido que cobrisse a falta. Compras: OC aberta há mais de ' + data.rule.oc + ' dias. Produção: OP fora do prazo. Vendeu acima da média: mais de 2 vezes a média em 30 dias, está ok.' },
    { label: 'Item', text: true, get: item => item.description }, { label: 'Faltou', get: item => item.shortage.quantity }, { label: 'Vendido', get: item => item.sold }, { label: 'Estoque', get: item => item.physical, tip: 'Estoque físico, mais as peças prontas que ainda não foram lançadas no Tiny.' },
    { label: 'Venda 30 dias', get: item => item.month_sales }, { label: 'Média do mês', get: item => item.sale_monthly }, { label: 'Em pedido', get: item => item.on_order, tip: 'Em pedido de compra ou em produção.' }],
  row: item => { const { reasons, now, quantity, at } = item.shortage, why = drWhy(item.shortage);
    return '<tr><td>' + reasons.map(reason => '<span class="dr-reason dr-reason--' + reason + '" title="' + drReasons[reason][1] + '">' + drReasons[reason][0] + '</span>').join(' ') + (why ? '<small>' + why + '</small>' : '') + (item.sale_monthly > 0 ? '' : '<small>sem média cadastrada</small>') + '</td>' + drItem(item) + drCell('<strong>' + drNumber(quantity, 2) + '</strong>' + (now ? '' : '<small>já resolvido, em ' + drDay(at) + '</small>')) + drCell(drNumber(item.sold ?? 0, 2)) + drCell(drNumber(item.physical + (item.awaiting ?? 0), 2))
      + drCell(drNumber(item.month_sales, 1) + (item.sale_monthly > 0 ? '<small>' + drNumber(item.month_sales / item.sale_monthly, 1) + '× a média</small>' : '')) + drCell(item.sale_monthly > 0 ? drNumber(item.sale_monthly, 1) : '—') + drCell(item.on_order ? drNumber(item.on_order, 2) : '—') + '</tr>'; } });
}

function drTurnover(data) {
  const line = (item, strong) => '<tr' + (strong ? ' class="dr-total"' : '') + '><td><strong>' + escapeHtml(item.label) + '</strong><small>' + drNumber(item.items) + ' itens' + (item.without_cost ? ' · ' + drNumber(item.without_cost) + ' sem custo' : '') + '</small></td>' + drCell(drMoney(item.stock_value || null)) + drCell(item.month_value ? drMoney(item.month_value) : '—') + drCell('<strong>' + drTurn(item.turnover) + '</strong>') + drCell(drMonths(item.coverage))
    + drCell(item.rupture === null ? '—' : '<strong>' + drPercent(item.rupture) + '</strong><small>' + drNumber(item.ruptures) + ' de ' + drNumber(item.moving - item.no_balance) + '</small>') + drCell(item.accuracy === null ? '—' : drPercent(item.accuracy) + '<small>' + drNumber(item.right) + ' de ' + drNumber(item.counted) + '</small>') + '</tr>';
  $('dr-body').innerHTML = drTable('Giro, ruptura e acuracidade por família') + '<p class="dr-foot">No total, a saída é só a dos itens de venda, para não contar a mesma peça duas vezes. "Sem média de saída" é estoque que o sistema não sabe se gira.</p>';
  $('sp-head').innerHTML = '<tr><th>Família</th>' + ['Estoque', 'Saída por mês', 'Giro por ano', 'Dura', 'Ruptura', 'Acuracidade'].map(name => '<th class="stock-number">' + name + '</th>').join('') + '</tr>';
  $('sp-rows').innerHTML = data.families.map(item => line(item)).join('') + line({ ...data.total, label: 'Total' }, true);
}

let drGroup = 'venda';
function drAbc(data) {
  const rows = data.items.filter(item => item.group === drGroup && item.monthly > 0), classes = data.abc[drGroup], value = classes.reduce((sum, item) => sum + item.month_value, 0), missing = rows.filter(item => !item.abc).length;
  $('dr-body').innerHTML = '<div class="dr-classes">' + classes.map(item => '<div class="dr-tile"><span><b class="dr-class dr-class--' + item.name + '">' + item.name + '</b> ' + drNumber(item.items) + ' itens · ' + (value ? drPercent(item.month_value / value) : '—') + ' da saída</span><strong>' + drPercent(item.rupture) + ' <em>em ruptura</em></strong><small>' + drNumber(item.ruptures) + ' itens · giro ' + drTurn(item.turnover) + '</small></div>').join('') + '</div>'
    + drBar(drSelect('dr-group', 'Itens', '', [['venda', 'De venda'], ['insumo', 'Materiais, brutos e buchas']]) + drSelect('dr-class', 'Classe', 'Todas', [['A', 'A'], ['B', 'B'], ['C', 'C'], ['-', 'Sem custo']]) + drSelect('dr-stock', 'Mostrar', 'Tudo', [['out', 'Em ruptura']])) + drTable('Itens da curva ABC')
    + '<p class="dr-foot">A: 80% do valor da saída; B: os 15% seguintes; C: o resto. Saída = média do mês × custo.' + (missing ? ' ' + drNumber(missing) + ' itens sem custo ficam sem classe.' : '') + '</p>';
  $('dr-group').value = drGroup;
  drList({ page: 'dr-abc', rows, empty: 'Nenhum item para os filtros escolhidos.', filters: [['dr-class', (item, name) => (item.abc ?? '-') === name], ['dr-stock', item => item.free !== null && item.free <= 0]], columns: [
    { label: 'Saída por mês', first: 'desc', left: true, get: item => item.month_value }, { label: 'Classe', text: true, get: item => item.abc }, { label: 'Item', text: true, get: item => item.description }, { label: 'Média do mês', get: item => item.monthly }, { label: 'Estoque', get: item => item.physical }, { label: 'Livre', get: item => item.free, tip: 'Estoque menos o vendido. Zero ou menos é ruptura.' }, { label: 'Valor em estoque', get: item => item.stock_value }, { label: 'Giro por ano', get: item => item.turnover }],
  row: item => '<tr><td>' + drMoney(item.month_value) + '</td><td>' + (item.abc ? '<b class="dr-class dr-class--' + item.abc + '">' + item.abc + '</b>' : '—') + '</td>' + drItem(item) + drCell(drNumber(item.monthly, 1)) + drCell(item.physical === null ? 'a contar' : drNumber(item.physical, 2)) + drCell(item.free === null ? '—' : '<span class="' + (item.free <= 0 ? 'sp-bad' : '') + '">' + drNumber(item.free, 2) + '</span>') + drCell(drMoney(item.stock_value)) + drCell(drTurn(item.turnover)) + '</tr>' });
  $('dr-group').onchange = () => { drGroup = $('dr-group').value; drAbc(data); };
}

// ---------- Custos da planilha do balanço ----------
const drSources = { helices: ['custos+Helices', 'Planilha do balanço, aba custos+Helices'], geral: ['vis>fin.ATUAL', 'Planilha do balanço, aba vis>fin.ATUAL'], estoque: ['Visão Financeira do Estoque', 'Planilha do balanço, aba Visão Financeira do Estoque (item com estoque negativo)'], aluminio: ['Alumínio × peso', 'Bruto fundido aqui: alumínio pago por kg vezes o peso da peça'], nota: ['Notas de entrada', 'Latão: custo médio das notas de entrada, por diâmetro'], tiny: ['Tiny', 'Não está na planilha do balanço: usa o custo médio do Tiny'] };
async function drCosts() {
  const body = $('dr-body'), open = () => body.isConnected && drTab === 'custos';
  body.innerHTML = '<p role="status">Carregando custos…</p>';
  let data;
  try { data = await request(DR_API + '/custos'); } catch (error) { if (open()) body.innerHTML = '<p class="dr-note">' + escapeHtml(error.message) + '</p>'; return; }
  if (!open()) return;
  const [last, before] = data.months, change = item => before && item.source !== 'tiny' && item.previous ? item.cost / item.previous - 1 : null;
  body.innerHTML = '<section class="card dr-sheet"><div><strong>' + (last ? 'Planilha de ' + drMonth(last.month) : 'Nenhuma planilha do balanço enviada') + '</strong><small>' + (last ? drNumber(last.items) + ' custos · ' + drCents(last.total) + ' no balanço · ' + (last.aluminum ? 'alumínio a ' + drCents(last.aluminum) + ' o kg · ' : '') + escapeHtml(last.fileName) + ', enviada em ' + drDay(last.updatedAt) : 'Por enquanto valem os custos médios do Tiny.') + '</small></div><button type="button" id="dr-send">Enviar planilha</button></section>'
    + (last && data.withoutWeight.length ? '<p class="dr-note">Sem peso cadastrado, então sem custo: ' + escapeHtml(data.withoutWeight.join(', ')) + '. Informe o peso em <b>Hélices → Brutos → Previsão de compra → Pesos por peça</b>.</p>' : '')
    + (data.months.length > 1 ? '<details class="card sync-group dr-months"><summary><span>Meses guardados</span><span class="badge">' + data.months.length + '</span></summary><ul>' + data.months.map(item => '<li><strong>' + drMonth(item.month) + '</strong> · ' + drCents(item.total) + ' no balanço · ' + (item.aluminum ? 'alumínio a ' + drCents(item.aluminum) + ' o kg · ' : '') + drNumber(item.items) + ' custos · ' + escapeHtml(item.fileName) + '</li>').join('') + '</ul></details>' : '')
    + drBar(drSelect('dr-source', 'De onde vem', 'Todos', Object.entries(drSources).map(([key, [name]]) => [key, name])) + (before ? drSelect('dr-moved', 'Mostrar', 'Tudo', [['moved', 'Mudou no mês']]) : ''))
    + drTable('Custo de cada item') + '<p class="dr-foot">Vale a planilha do mês mais recente. O que não está nela usa o custo médio do Tiny' + (data.tinyAt ? ', de ' + drDay(data.tinyAt) : '') + '.</p>';
  $('dr-send').onclick = drSendCosts;
  const moved = item => Math.abs(change(item) ?? 0) >= 0.0005;
  drList({ page: 'dr-custos', rows: data.items, empty: 'Nenhum custo para os filtros escolhidos.', filters: [['dr-source', (item, value) => item.source === value], ...(before ? [['dr-moved', moved]] : [])], columns: [
    { label: 'Item', text: true, get: item => item.description }, { label: 'Custo', get: item => item.cost }, ...(last ? [{ label: 'Só o bruto', get: item => item.raw, tip: 'Coquilha: alumínio pago por kg vezes o peso. NR: comprado pronto, custo da aba custos+Helices. O custo da hélice pronta já inclui o bruto, a bucha, a caixa e a pintura.' }] : []), { label: 'De onde vem', text: true, get: item => drSources[item.source][0] }, { label: 'Custo do Tiny', get: item => item.tiny },
    ...(before ? [{ label: 'Em ' + drMonth(before.month), get: item => item.previous }, { label: 'Variação', get: change }] : [])],
  row: item => { const diff = change(item); return '<tr>' + drItem(item) + drCell('<strong>' + drCents(item.cost) + '</strong>' + (item.unit ? '<small>por ' + escapeHtml(item.unit) + '</small>' : '')) + (last ? drCell(drCents(item.raw) + (item.rawFrom ? '<small>' + escapeHtml(item.rawFrom) + '</small>' : '')) : '') + '<td title="' + drSources[item.source][1] + '">' + escapeHtml(drSources[item.source][0]) + '</td>' + drCell(drCents(item.tiny))
    + (before ? drCell(drCents(item.previous)) + drCell(diff === null ? '—' : moved(item) ? (diff > 0 ? '+' : '') + drPercent(diff) : 'igual') : '') + '</tr>'; } });
}

async function drFile64(file) {
  if (file.size > 15000000) throw new Error('O arquivo excede 15 MB.');
  return new Promise((resolve, reject) => { const reader = new FileReader(); reader.onload = () => resolve(String(reader.result).split(',')[1]); reader.onerror = () => reject(new Error('Não foi possível ler o arquivo.')); reader.readAsDataURL(file); });
}
// Envio mensal: confere antes de gravar.
function drSendCosts() {
  const body = $('dr-body');
  body.innerHTML = '<section class="sync-shell"><div class="card sync-upload"><label class="sync-drop"><strong>Planilha do balanço</strong><span>Visão Financeira do estoque (.xlsx ou .xlsm), com as abas vis&gt;fin.ATUAL e custos+Helices. As abas sem custo de produto não são lidas.</span><input id="dr-file" type="file" accept=".xlsx,.xlsm" aria-label="Planilha do balanço"><span class="secondary sync-choose">Selecionar</span></label></div>'
    + '<p id="dr-status" role="status" aria-live="polite"></p><div id="dr-preview"><div class="sync-actions"><button type="button" class="secondary" id="dr-back">Voltar</button></div></div></section>';
  const input = $('dr-file'), status = $('dr-status'), panel = $('dr-preview'), metric = (label, value) => '<div class="card sync-metric"><small>' + label + '</small><strong>' + value + '</strong></div>';
  const group = (title, list, line) => list.length ? '<details class="card sync-group"><summary><span>' + title + '</span><span class="badge">' + drNumber(list.length) + '</span></summary><ul>' + list.map(item => '<li><strong>' + escapeHtml(item.sku) + '</strong> · ' + escapeHtml(item.description) + line(item) + '</li>').join('') + '</ul></details>' : '';
  $('dr-back').onclick = drCosts;
  input.onchange = async () => {
    const file = input.files[0];
    if (!file) return;
    panel.innerHTML = ''; status.textContent = 'Lendo planilha…';
    try {
      const payload = { fileBase64: await drFile64(file), fileName: file.name }, plan = await request(DR_API + '/custos/preview', { method: 'POST', body: JSON.stringify(payload) });
      if (!panel.isConnected) return;
      panel.innerHTML = '<div class="sync-review-head"><div><h3>Confira antes de confirmar</h3><p>' + escapeHtml(plan.fileName) + '</p></div><span class="badge warn">Nada foi gravado ainda</span></div>'
        + '<div class="sync-metrics">' + metric('Custos na planilha', drNumber(plan.items)) + metric('Mudam de valor', drNumber(plan.changed)) + metric('Sem custo', drNumber(plan.without.length)) + metric('Total do balanço', drCents(plan.total)) + '</div>'
        + '<label class="dr-month">Mês da planilha<input id="dr-month" type="month" max="' + plan.limit + '" value="' + plan.month + '" required></label><label class="dr-month">Alumínio pago (R$ por kg)<input id="dr-aluminum" type="number" inputmode="decimal" min="0.01" max="1000" step="0.01" value="' + (plan.aluminum ?? '') + '" required></label><p id="dr-month-note"></p>'
        + group('Custos que mudam 1% ou mais' + (plan.changed > plan.changes.length ? ' (os ' + plan.changes.length + ' maiores de ' + drNumber(plan.changed) + ')' : ''), plan.changes, item => ': ' + drCents(item.before) + ' → <b>' + drCents(item.after) + '</b>')
        + group('Sem custo na planilha', plan.without, item => item.tiny ? ' · usa o custo do Tiny' : '') + group('Da planilha, sem cadastro no sistema', plan.unknown, () => '')
        + '<div class="sync-actions"><button type="button" class="secondary" id="dr-cancel">Cancelar</button><button type="button" id="dr-confirm">Confirmar</button></div>';
      status.textContent = '';
      const month = $('dr-month'), aluminum = $('dr-aluminum'), check = () => {
        const value = month.value, newer = plan.saved.find(item => item > value), valid = /^\d{4}-\d{2}$/.test(value) && value <= plan.limit, paid = Number(aluminum.value) > 0 && Number(aluminum.value) <= 1000;
        $('dr-month-note').textContent = !valid ? 'Escolha um mês até ' + drMonth(plan.limit) + '.' : !paid ? 'Informe quanto você paga no quilo do alumínio: é o que dá o custo das coquilhas.' : (plan.saved.includes(value) ? 'Substitui a planilha já guardada de ' + drMonth(value) + '. ' : '') + (newer ? 'Fica só no histórico: vale a de ' + drMonth(plan.saved[0]) + '.' : 'Passa a valer na aba Diretoria.');
        $('dr-confirm').disabled = !valid || !paid;
      };
      month.oninput = aluminum.oninput = check; check();
      $('dr-cancel').onclick = drCosts;
      $('dr-confirm').onclick = async () => {
        $('dr-confirm').disabled = true; status.textContent = 'Salvando…';
        try { await request(DR_API + '/custos', { method: 'POST', body: JSON.stringify({ ...payload, month: month.value, aluminum: Number(aluminum.value), expectedPlan: plan.planToken }) }); await render(); notify('Custos de ' + drMonth(month.value) + ' guardados. O resumo do mês está em Balanço.'); }
        catch (error) { status.textContent = error.message; if ($('dr-confirm')) $('dr-confirm').disabled = false; }
      };
    } catch (error) { status.textContent = error.message; if (panel.isConnected && !panel.innerHTML) { panel.innerHTML = '<div class="sync-actions"><button type="button" class="secondary" id="dr-back">Voltar</button></div>'; $('dr-back').onclick = drCosts; } }
    finally { input.value = ''; }
  };
}

// ---------- Estoque por categoria, para o balanço patrimonial ----------
let drClosing = null;
const drBalanceFrom = { planilha: item => 'Igual à planilha do balanço ' + escapeHtml(item.fileName), visao: item => 'Acabado: ' + escapeHtml(item.fileName) + ', enviado em ' + drDay(item.at) + ' · Em processo, brutos, latão e materiais: PCP', tiny: item => 'Acabado: Tiny em ' + drDay(item.at) + ' · Em processo, brutos, latão e materiais: PCP' };
// O que conferir de um fechamento: o que veio do PCP, o que ficou do Tiny e o que não foi somado.
function drBalanceChecks(item) {
  const group = (title, list, show) => list.length ? '<details class="card sync-group"><summary><span>' + title + '</span><span class="badge">' + drNumber(list.length) + '</span></summary><ul>' + list.map(entry => '<li><strong>' + escapeHtml(entry.sku) + '</strong> · ' + escapeHtml(entry.description) + ' · ' + show(entry) + '</li>').join('') + '</ul></details>' : '';
  return '<div class="dr-checks">' + group('Não somados: latão sem saldo no sistema ou item sem código', item.outside, entry => drNumber(entry.quantity, 2) + ' no Tiny · ' + drCents(entry.value))
    + item.system.map(kind => group('PCP · ' + escapeHtml(kind.name) + ' · ' + drCents(kind.value), kind.items, entry => drNumber(entry.quantity, 2) + ' × ' + drCents(entry.unit) + ' = ' + drCents(entry.value))).join('') + group('Buchas finalizadas do Tiny e materiais ainda não contados no PCP', item.pending, entry => drNumber(entry.quantity, 2) + ' · ' + drCents(entry.value)) + group('Itens novos: confira a categoria', item.guessed, entry => escapeHtml(entry.category) + ' · ' + drCents(entry.value)) + group('Itens sem custo, somados como zero', item.without, entry => drNumber(entry.quantity, 2) + ' em estoque') + '</div>';
}
// Relatório do Tiny do dia 1º: confere, escolhe o mês e fecha o balanço.
function drSendBalance() {
  const body = $('dr-body');
  body.innerHTML = '<section class="sync-shell"><div class="card sync-upload"><label class="sync-drop"><strong>Visão Financeira do Estoque</strong><span>O relatório do Tiny, como ele gera (.xls ou .xlsx). Brutos, peças em processo, latão e materiais contados vêm do PCP, como estão agora.</span><input id="dr-file" type="file" accept=".xls,.xlsx" aria-label="Visão Financeira do Estoque"><span class="secondary sync-choose">Selecionar</span></label></div>'
    + '<p id="dr-status" role="status" aria-live="polite"></p><div id="dr-preview"></div></section>';
  const input = $('dr-file'), status = $('dr-status'), panel = $('dr-preview'), metric = (label, value) => '<div class="card sync-metric"><small>' + label + '</small><strong>' + value + '</strong></div>';
  const back = () => { panel.innerHTML = '<div class="sync-actions"><button type="button" class="secondary" id="dr-back">Voltar</button></div>'; $('dr-back').onclick = drBalance; };
  back();
  input.onchange = async () => {
    const file = input.files[0];
    if (!file) return;
    panel.innerHTML = ''; status.textContent = 'Lendo planilha…';
    try {
      const payload = { fileBase64: await drFile64(file), fileName: file.name }, plan = await request(DR_API + '/balanco/visao/preview', { method: 'POST', body: JSON.stringify(payload) }), { closing, tiny } = plan;
      if (!panel.isConnected) return;
      panel.innerHTML = '<div class="sync-review-head"><div><h3>Confira antes de confirmar</h3><p>' + escapeHtml(plan.fileName) + '</p></div><span class="badge warn">Nada foi gravado ainda</span></div>'
        + '<div class="sync-metrics">' + metric('Total no Tiny', drCents(tiny.total)) + metric('Brutos do Tiny, que saem', drCents(tiny.brutos)) + metric('Do nosso sistema', drCents(closing.system.reduce((sum, kind) => sum + kind.value, 0))) + metric('Total do balanço', drCents(closing.total)) + '</div>'
        + '<div class="sync-metrics">' + closing.categories.map(item => metric(escapeHtml(item.name), drCents(item.value))).join('') + '</div>'
        + '<label class="dr-month">Mês do balanço<input id="dr-month" type="month" max="' + plan.limit + '" value="' + plan.month + '" required></label><p id="dr-month-note"></p>'
        + (tiny.negative ? '<p class="dr-foot">' + drNumber(tiny.negative) + ' itens estão negativos no Tiny e entram como zero.</p>' : '') + drBalanceChecks(closing)
        + '<div class="sync-actions"><button type="button" class="secondary" id="dr-cancel">Cancelar</button><button type="button" id="dr-confirm">Fechar o mês</button></div>';
      status.textContent = '';
      const month = $('dr-month'), check = () => {
        const value = month.value, valid = /^\d{4}-\d{2}$/.test(value) && value <= plan.limit, old = plan.saved.find(item => item.month === value);
        $('dr-month-note').className = old ? 'dr-note' : '';
        $('dr-month-note').textContent = !valid ? 'Escolha um mês até ' + drMonth(plan.limit) + '.' : old ? 'Atenção: ' + drMonth(value) + ' já está fechado' + (old.source === 'planilha' ? ' pela planilha do balanço' : '') + ' e será substituído.' : 'Fecha o balanço de ' + drMonth(value) + '.';
        $('dr-confirm').disabled = !valid;
      };
      month.oninput = check; check();
      $('dr-cancel').onclick = drBalance;
      $('dr-confirm').onclick = async () => {
        $('dr-confirm').disabled = true; status.textContent = 'Salvando…';
        try { await request(DR_API + '/balanco/visao', { method: 'POST', body: JSON.stringify({ ...payload, month: month.value, expectedPlan: plan.planToken }) }); drClosing = month.value; await drBalance(); notify('Balanço de ' + drMonth(drClosing) + ' fechado.'); }
        catch (error) { status.textContent = error.message; if ($('dr-confirm')) $('dr-confirm').disabled = false; }
      };
    } catch (error) { status.textContent = error.message; if (panel.isConnected && !panel.innerHTML) back(); }
    finally { input.value = ''; }
  };
}
async function drBalance() {
  const body = $('dr-body'), open = () => body.isConnected && drTab === 'balanco';
  body.innerHTML = '<p role="status">Carregando balanço…</p>';
  let data;
  try { data = await request(DR_API + '/balanco'); } catch (error) { if (open()) body.innerHTML = '<p class="dr-note">' + escapeHtml(error.message) + '</p>'; return; }
  if (!open()) return;
  const { closings, position, names } = data, at = Math.max(0, closings.findIndex(item => item.month === drClosing)), current = closings[at], before = closings[at + 1];
  if (!current) { body.innerHTML = '<div class="card compact-empty"><strong>Nenhum mês fechado ainda.</strong><p>Envie a planilha do balanço em <b>Custos</b>. Depois, no dia 1º de cada mês, envie aqui a <b>Visão Financeira do Estoque</b> do Tiny.</p></div>'; return; }
  const money = value => drCell(drCents(value)), diff = (now, old) => drCell(before ? (Math.abs(now - old) < 0.005 ? '—' : (now > old ? '+ ' : '− ') + drCents(Math.abs(now - old))) : ''), past = name => before?.categories.find(item => item.name === name)?.value ?? 0;
  const line = (name, note, value, items, share, old, total) => '<tr' + (total ? ' class="dr-total"' : '') + '><td><strong>' + escapeHtml(name) + '</strong>' + (note ? '<small>' + escapeHtml(note) + '</small>' : '') + '</td>' + drCell('<strong>' + drCents(value) + '</strong>') + drCell(drNumber(items)) + drCell(Number(share * 100).toLocaleString('pt-BR', { minimumFractionDigits: 1, maximumFractionDigits: 1 }) + '%') + (before ? money(old) + diff(value, old) : '') + '</tr>';
  body.innerHTML = '<section class="card dr-sheet"><div><strong>Estoque de ' + drMonth(current.month) + '</strong><small>' + (drBalanceFrom[current.source] ?? drBalanceFrom.tiny)(current) + '</small></div>'
    + '<div class="dr-actions">' + (closings.length > 1 ? drSelect('dr-closing', 'Mês', '', closings.map(item => [item.month, drMonth(item.month)])) : '') + '<button type="button" class="secondary" id="dr-excel">Baixar Excel</button><button type="button" id="dr-send-balance">Enviar estoque do Tiny</button></div></section>'
    + drTable('Estoque por categoria') + '<p class="dr-foot">No dia 1º, envie a Visão Financeira do Estoque do Tiny. Sem ela, o primeiro Atualizar PCP do mês fecha o resumo sozinho. Item com estoque zero ou negativo não entra.</p>'
    + (position?.month === current.month ? '<p class="dr-foot">Última posição do Tiny, em ' + drDay(position.at) + ': <b>' + drCents(position.total) + '</b>. <button type="button" class="lg-link" id="dr-redo">Refazer ' + drMonth(position.month) + ' com ela</button></p>' : '')
    + drBalanceChecks(current);
  $('sp-head').innerHTML = '<tr><th>Categoria</th>' + ['Valor total', 'Itens (SKUs)', '% do total', ...(before ? ['Em ' + drMonth(before.month), 'Variação'] : [])].map(name => '<th class="stock-number">' + name + '</th>').join('') + '</tr>';
  $('sp-rows').innerHTML = current.categories.map(item => line(item.name, names[item.name], item.value, item.items, item.share, past(item.name))).join('') + line('TOTAL', '', current.total, current.items, current.total ? 1 : 0, before?.total ?? 0, true);
  if ($('dr-closing')) { $('dr-closing').value = current.month; $('dr-closing').onchange = event => { drClosing = event.target.value; drBalance(); }; }
  $('dr-send-balance').onclick = drSendBalance;
  $('dr-excel').onclick = async () => {
    try {
      const response = await fetch(DR_API + '/balanco/' + current.month + '/planilha');
      if (!response.ok) throw new Error('Não foi possível baixar o balanço.');
      const url = URL.createObjectURL(await response.blob()), link = document.createElement('a');
      link.href = url; link.download = 'Balanco_estoque_' + current.month + '.xlsx'; link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (error) { notify(error.message, true); }
  };
  if ($('dr-redo')) $('dr-redo').onclick = () => openModal('Refazer o fechamento de ' + drMonth(position.month), 'BALANÇO', '<p>O resumo de ' + drMonth(position.month) + ' passa a usar o acabado do Tiny de ' + drDay(position.at) + ' e o que o PCP tinha nesse envio, no total de <b>' + drCents(position.total) + '</b>. O fechamento guardado desse mês é substituído' + (closings.find(item => item.month === position.month)?.source === 'tiny' ? '' : ', inclusive o que veio da planilha') + '.</p>', async () => { await request(DR_API + '/balanco/refazer', { method: 'POST', body: '{}' }); drClosing = position.month; });
}
