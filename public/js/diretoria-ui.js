"use strict";
// Aba Diretoria: faltas e o motivo, giro, acuracidade, ruptura e curva ABC. Contas e acesso em server/diretoria.js.
const DR_API = '/api/diretoria', drReasons = { venda: ['Vendeu acima da cobertura', 'A venda dos últimos 30 dias passou de 2 vezes a média do mês. Está ok.'], atraso: ['Atraso', 'O que falta já está em pedido ou em produção, mas ainda não chegou.'], planejamento: ['Planejamento', 'O que está em pedido ou em produção não cobre a falta.'] };
const drTabs = { faltas: 'Faltas', giro: 'Giro e ruptura', abc: 'Curva ABC' };
let drTab = 'faltas';
const drNumber = (value, digits = 0) => Number(value).toLocaleString('pt-BR', { maximumFractionDigits: digits }), drPercent = value => value === null ? '—' : drNumber(value * 100, 1) + '%';
const drMoney = value => value === null || value === undefined ? '—' : 'R$ ' + drNumber(value), drDay = value => new Date(value).toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' });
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
  const count = reason => now.filter(item => item.shortage.reason === reason).length, wrong = count('atraso') + count('planejamento');
  $('page-actions').innerHTML = '<button class="secondary" id="dr-release">Liberar aba</button>';
  $('dr-release').onclick = () => openModal('Liberar a aba Diretoria', 'DIRETORIA', '<p>Você deixa de ser o dono da aba. O próximo administrador que a abrir pode ficar com ela.</p>', async () => { await request(DR_API + '/release', { method: 'POST', body: '{}' }); });
  $('content').innerHTML = '<section class="dr-tiles" aria-label="Resumo">'
    + tile('Faltando agora', drNumber(now.length), now.length ? drNumber(wrong) + ' por atraso ou planejamento' : 'nenhum item', 'Itens de venda com vendido maior que o estoque.', wrong > 0)
    + tile('Ruptura', drPercent(total.rupture), drNumber(total.ruptures) + ' de ' + drNumber(total.moving - total.no_balance) + ' itens que giram', 'Itens com saída no mês e sem estoque livre (estoque menos vendido igual a zero ou menos).')
    + tile('Giro do estoque', drTurn(total.turnover), total.turnover === null ? 'falta o custo dos itens' : 'por ano · dura ' + drMonths(total.coverage), 'Saída de um ano dos itens de venda, a custo médio, dividida pelo valor de todo o estoque.')
    + tile('Acuracidade', drPercent(total.accuracy), total.counted ? drNumber(total.right) + ' de ' + drNumber(total.counted) + ' itens contados' : 'nenhuma contagem ainda', 'Itens em que a última contagem, em até 12 meses, bateu com o saldo do sistema. A primeira contagem de um item não entra.')
    + tile('Valor em estoque', drMoney(total.stock_value || null), total.without_cost ? drNumber(total.without_cost) + ' itens sem custo' : 'a custo médio', 'Estoque físico × custo médio do Tiny. Item sem custo não entra.') + '</section>'
    + (data.costs.updatedAt ? '' : '<p class="dr-note">Faltam os custos: envie as planilhas em <b>Atualizar PCP</b> para calcular giro, curva ABC e valor em estoque.</p>')
    + (data.uncounted ? '<p class="dr-note">' + drNumber(data.uncounted) + (data.uncounted === 1 ? ' material espera' : ' materiais esperam') + ' a primeira contagem e fica' + (data.uncounted === 1 ? '' : 'm') + ' fora da ruptura.</p>' : '')
    + '<div class="dr-tabs" role="group" aria-label="Escolha o que ver">' + Object.entries(drTabs).map(([key, name]) => '<button type="button" class="secondary" data-dr="' + key + '">' + name + '</button>').join('') + '</div><div id="dr-body"></div>';
  const paint = () => { document.querySelectorAll('[data-dr]').forEach(button => button.setAttribute('aria-pressed', String(button.dataset.dr === drTab))); ({ faltas: drShortages, giro: drTurnover, abc: drAbc })[drTab](data); };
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

function drShortages(data) {
  const rows = data.items.filter(item => item.shortage), order = { planejamento: 0, atraso: 1, venda: 2 };
  $('dr-body').innerHTML = drBar(drSelect('dr-when', 'Quando', '', [['now', 'Agora (' + rows.filter(item => item.shortage.now).length + ')'], ['all', '30 dias (' + rows.length + ')']]) + drSelect('dr-reason', 'Motivo', 'Todos', Object.entries(drReasons).map(([key, [name]]) => [key, name])))
    + drTable('Itens que faltaram') + '<p class="dr-foot">Venda de 30 dias calculada pelas planilhas do Atualizar PCP: pedidos novos mais o que saiu do estoque.' + (data.sales.complete ? '' : ' <b>O histórico começa em ' + drDay(data.sales.since) + ' e ainda não tem 30 dias</b>: a venda do mês pode estar menor que a real, e o motivo pode mudar.') + '</p>';
  drList({ page: 'dr-faltas', rows, empty: 'Nada faltando para os filtros escolhidos.', filters: [['dr-when', (item, value) => value === 'all' || item.shortage.now], ['dr-reason', (item, value) => item.shortage.reason === value]], columns: [
    { label: 'Motivo', first: 'asc', get: item => order[item.shortage.reason] * 1e9 - item.shortage.quantity, tip: 'Vendeu acima da cobertura: venda de 30 dias maior que 2 vezes a média do mês. Fora disso: atraso, se o que falta já está em pedido ou em produção; planejamento, se não está.' },
    { label: 'Item', text: true, get: item => item.description }, { label: 'Faltou', get: item => item.shortage.quantity }, { label: 'Vendido', get: item => item.sold }, { label: 'Estoque', get: item => item.physical, tip: 'Estoque físico, mais as peças prontas que ainda não foram lançadas no Tiny.' },
    { label: 'Venda 30 dias', get: item => item.month_sales }, { label: 'Média do mês', get: item => item.sale_monthly }, { label: 'Em pedido', get: item => item.on_order, tip: 'Em pedido de compra ou em produção.' }],
  row: item => { const { reason, now, quantity, at } = item.shortage, [name, why] = drReasons[reason];
    return '<tr><td><span class="dr-reason dr-reason--' + reason + '" title="' + why + '">' + name + '</span>' + (item.sale_monthly > 0 ? '' : '<small>sem média cadastrada</small>') + '</td>' + drItem(item) + drCell('<strong>' + drNumber(quantity, 2) + '</strong>' + (now ? '' : '<small>já resolvido, em ' + drDay(at) + '</small>')) + drCell(drNumber(item.sold ?? 0, 2)) + drCell(drNumber(item.physical + (item.awaiting ?? 0), 2))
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
    + '<p class="dr-foot">A: 80% do valor da saída; B: os 15% seguintes; C: o resto. Saída = média do mês × custo médio.' + (missing ? ' ' + drNumber(missing) + ' itens sem custo ficam sem classe.' : '') + '</p>';
  $('dr-group').value = drGroup;
  drList({ page: 'dr-abc', rows, empty: 'Nenhum item para os filtros escolhidos.', filters: [['dr-class', (item, name) => (item.abc ?? '-') === name], ['dr-stock', item => item.free !== null && item.free <= 0]], columns: [
    { label: 'Saída por mês', first: 'desc', left: true, get: item => item.month_value }, { label: 'Classe', text: true, get: item => item.abc }, { label: 'Item', text: true, get: item => item.description }, { label: 'Média do mês', get: item => item.monthly }, { label: 'Estoque', get: item => item.physical }, { label: 'Livre', get: item => item.free, tip: 'Estoque menos o vendido. Zero ou menos é ruptura.' }, { label: 'Valor em estoque', get: item => item.stock_value }, { label: 'Giro por ano', get: item => item.turnover }],
  row: item => '<tr><td>' + drMoney(item.month_value) + '</td><td>' + (item.abc ? '<b class="dr-class dr-class--' + item.abc + '">' + item.abc + '</b>' : '—') + '</td>' + drItem(item) + drCell(drNumber(item.monthly, 1)) + drCell(item.physical === null ? 'a contar' : drNumber(item.physical, 2)) + drCell(item.free === null ? '—' : '<span class="' + (item.free <= 0 ? 'sp-bad' : '') + '">' + drNumber(item.free, 2) + '</span>') + drCell(drMoney(item.stock_value)) + drCell(drTurn(item.turnover)) + '</tr>' });
  $('dr-group').onchange = () => { drGroup = $('dr-group').value; drAbc(data); };
}
