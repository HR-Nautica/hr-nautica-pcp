"use strict";
// Suprimentos: materiais pela BOM (server/supply-materials.js) e Entradas OK.
const supplyAmount = value => value === null || value === undefined ? '—' : Number(value).toLocaleString('pt-BR', { maximumFractionDigits: 3 });
const supplyIsPiece = unit => /^(|PÇ|PC|PÇS|PCS|UN|UND|UNID|PEÇA|PECA|PEÇAS|PECAS)$/i.test(String(unit ?? '').trim());
const supplyUnitName = unit => supplyIsPiece(unit) ? 'pç' : String(unit).trim().toLowerCase();

// Lista de materiais dentro de uma janela. lines vazio = todas as OPs em aberto. order = mostra a coluna Pedir.
function supplyMaterialList(box, { order = false } = {}) {
  const wanted = new Map();
  let turn = 0, current = [], data = null;
  const load = async lines => {
    const mine = ++turn;
    current = lines;
    box.innerHTML = '<p role="status">Calculando materiais…</p>';
    try { data = await request(SUPPLY_API + '/materials', { method: 'POST', body: JSON.stringify({ lines }) }); if (mine === turn && box.isConnected) paint(); }
    catch (error) { if (mine === turn && box.isConnected) box.innerHTML = '<p role="alert">Materiais: ' + escapeHtml(error.message) + '</p>'; }
  };
  const paint = () => {
    const { items, undefined: open, without } = data, all = !current.length, cell = (content, tone = '') => '<td class="stock-number' + tone + '">' + content + '</td>';
    const head = (label, tip) => '<th class="stock-number"><span class="ba-th">' + label + (tip ? infoIcon(tip, label) : '') + '</span></th>', missing = item => item.uncounted ? 0 : item.missing, short = items.filter(item => missing(item) > 0);
    for (const sku of [...wanted.keys()]) if (!items.some(item => item.sku === sku)) wanted.delete(sku);
    box.innerHTML = '<div class="sp-mat-head"><h3>Materiais</h3>' + (order && short.length ? '<button type="button" class="lg-link" data-mat-fill>Pedir o que falta</button>' : '') + '</div>'
      + (items.length ? '<div class="table-wrap sp-confirm"><table class="ba-table"><thead><tr><th>Material</th>' + head('Precisa', all ? 'Soma das OPs em aberto, pela lista de materiais (BOM).' : 'Só para esta quantidade, pela lista de materiais (BOM). Componente fabricado aqui: conta material só do que falta dele.')
        + (all ? '' : head('OPs abertas', 'O que as OPs já em aberto também vão usar deste material.')) + head('Estoque', 'Livre no último Atualizar PCP ou, para o material já contado em Materiais de consumo, o saldo do sistema. Negativo conta como zero.') + head('Em pedido') + head('Falta', 'O que não é coberto pelo estoque nem pelo que está em pedido, depois de separar a venda avulsa do item.') + (order ? head('Pedir') : '') + '</tr></thead><tbody>'
        + items.map(item => { const unit = ' ' + escapeHtml(supplyUnitName(item.unit)), piece = supplyIsPiece(item.stock_unit); return '<tr><td>' + escapeHtml(item.description ?? '') + '<small>' + escapeHtml(item.sku ?? '') + ' · ' + (item.kind === 'produzir' ? 'Produzir' : 'Comprar') + '</small></td>' + cell(supplyAmount(item.need) + unit) + (all ? '' : cell(item.reserved ? supplyAmount(item.reserved) : '—'))
          + cell(supplyAmount(item.free) + (item.sale ? '<small title="Meses de cobertura × média mensal: não conta para a montagem">venda ' + supplyAmount(item.sale) + '</small>' : '') + (item.uncounted ? '<small>a contar</small>' : ''), item.free < 0 ? ' sp-bad' : '') + cell(item.on_order ? supplyAmount(item.on_order) : '—')
          + cell(item.uncounted ? 'Contar' + infoIcon('O saldo foi zerado e ainda não foi contado: a falta só é calculada depois da contagem.', 'Aguardando contagem', 'warn') : item.comparable ? item.missing > 0 ? '<strong class="sp-bad">' + supplyAmount(piece ? Math.ceil(item.missing) : item.missing) + unit + '</strong>' : 'Tem' : 'Conferir' + infoIcon('A lista de materiais está em ' + supplyUnitName(item.unit) + ' e o estoque em ' + supplyUnitName(item.stock_unit) + '. Ajuste a unidade para comparar.', 'Unidades diferentes', 'warn'))
          + (order ? cell('<input class="po-qty" type="number" min="0" step="' + (piece ? 1 : 0.001) + '" inputmode="decimal" data-mat="' + escapeHtml(item.sku ?? '') + '" value="' + (wanted.get(item.sku) ?? '') + '" aria-label="Pedir ' + escapeHtml(item.description ?? '') + '">') : '') + '</tr>'; }).join('') + '</tbody></table></div>'
        : '<p>' + (open.length ? 'Informe o consumo abaixo para calcular.' : without.length ? 'Sem lista de materiais no cadastro.' : 'Nenhum material a calcular.') + '</p>')
      + (open.length ? '<details class="sp-mat-open"' + (open.length <= 6 ? ' open' : '') + '><summary>Consumo não informado (' + open.length + ')</summary><p>Quanto de material vai em <strong>uma</strong> peça. Fica salvo no cadastro.</p>'
        + open.map((line, at) => { const units = { kg: ['g', 'kg'], m: ['mm', 'cm', 'm'] }[supplyUnitName(line.stock_unit).replace('mt', 'm')] ?? [supplyUnitName(line.stock_unit), 'g', 'kg', 'mm', 'm']; return '<div class="sp-mat-line"><span>' + escapeHtml(line.child.description ?? line.child.sku ?? '') + '<small>em ' + escapeHtml(line.parent.description ?? line.parent.sku ?? '') + (line.conflict ? ' · o cadastro tem valores diferentes' : '') + '</small></span>'
          + '<input class="po-qty" type="number" min="0.0001" step="any" inputmode="decimal" data-use="' + at + '" value="' + (line.conflict ? '' : line.hint ?? '') + '" aria-label="Consumo por peça"><select data-use-unit="' + at + '" aria-label="Unidade">' + [...new Set(units)].map(unit => '<option' + (line.hint && supplyUnitName(line.unit) === unit ? ' selected' : '') + '>' + escapeHtml(unit) + '</option>').join('') + '</select><button type="button" class="secondary" data-use-save="' + at + '">Salvar</button></div>'; }).join('') + '</details>' : '')
      + (without.length ? '<details class="sp-mat-open"><summary>Sem lista de materiais (' + without.length + ')</summary><p>Cadastre em Cadastros → Produtos → BOM.</p><ul>' + without.map(item => '<li>' + escapeHtml(item.description ?? item.sku ?? '') + '</li>').join('') + '</ul></details>' : '');
  };
  box.oninput = event => { const input = event.target.closest('[data-mat]'); if (!input) return; if (input.validity.badInput || input.valueAsNumber > 0) wanted.set(input.dataset.mat, input.valueAsNumber); else wanted.delete(input.dataset.mat); };
  box.onkeydown = event => { if (event.key === 'Enter' && event.target.matches('input')) event.preventDefault(); };
  box.onclick = async event => {
    if (event.target.closest('[data-mat-fill]')) { for (const item of data.items) if (item.missing > 0 && !item.uncounted) wanted.set(item.sku, supplyIsPiece(item.stock_unit) ? Math.ceil(item.missing) : Math.ceil(item.missing * 1000) / 1000); return paint(); }
    const button = event.target.closest('[data-use-save]');
    if (!button) return;
    const at = button.dataset.useSave, line = data.undefined[at], quantity = box.querySelector('[data-use="' + at + '"]').valueAsNumber, unit = box.querySelector('[data-use-unit="' + at + '"]').value;
    if (!(quantity > 0)) return notify('Informe o consumo por peça.', true);
    button.disabled = true;
    try { await request(SUPPLY_API + '/materials/consumption', { method: 'PUT', body: JSON.stringify({ parentId: line.parentId, childId: line.childId, token: line.token, quantity, unit }) }); notify('Consumo salvo.'); await load(current); }
    catch (error) { button.disabled = false; notify(error.message, true); }
  };
  return { load, seenAt: () => data?.seenAt, materials: () => {
    const list = [...wanted].map(([sku, quantity]) => ({ sku, quantity }));
    if (list.some(line => !Number.isFinite(line.quantity) || line.quantity <= 0)) throw new Error('Confira as quantidades de material.');
    return list;
  } };
}

// Um item da Necessidade PCP: o que vai de material para a quantidade desejada.
function openSupplyItemMaterials(row, quantity) {
  openModal(row.description, 'MATERIAIS', '<label class="sp-mat-qty">Quantidade a produzir<input id="sp-mat-qty" type="number" min="1" step="1" inputmode="numeric" value="' + quantity + '"></label><div id="sp-mat"></div>', () => {});
  $('modal-save').classList.add('hidden');
  $('modal').addEventListener('close', () => $('modal-save').classList.remove('hidden'), { once: true });
  const list = supplyMaterialList($('sp-mat')), run = () => { const value = $('sp-mat-qty').valueAsNumber; if (value > 0) list.load([{ sku: row.sku, quantity: value }]); };
  $('sp-mat-qty').onchange = run;
  $('sp-mat-qty').onkeydown = event => { if (event.key === 'Enter') { event.preventDefault(); run(); } };
  run();
}

// Entradas Previstas: materiais de todas as OPs em aberto, com pedido de compra do que falta.
function openSupplyOpenMaterials() {
  const requestId = buRequestId();
  supplyModal('Materiais das OPs em aberto', '<div id="sp-mat"></div>', async () => {
    const materials = list.materials();
    if (!materials.length) throw new Error('Preencha a coluna Pedir.');
    return supplyOrderMessage(await request(SUPPLY_API + '/orders', { method: 'POST', body: JSON.stringify({ requestId, seenAt: list.seenAt(), lines: [], materials }) }));
  }, { label: 'Gerar OC' });
  const list = supplyMaterialList($('sp-mat'), { order: true });
  list.load([]);
}

// Entradas OK: tudo o que chegou, com os mesmos indicadores da planilha.
async function renderSupplyReceived() {
  const { entries } = await request(SUPPLY_API + '/received');
  if (document.querySelector('nav button.active')?.dataset.page !== 'received-suprimentos') return;
  installInfoTips();
  if (!entries.length) { $('content').innerHTML = '<div class="card compact-empty sp-orders"><strong>Nenhuma entrada registrada.</strong><p>Quando você der entrada em um item das Entradas Previstas, ele aparece aqui.</p></div>'; return; }
  const months = [...new Set(entries.map(item => item.day?.slice(0, 7)).filter(Boolean))].sort().reverse(), whos = [...new Set(entries.map(item => item.responsible ?? ''))].sort((a, b) => a.localeCompare(b, 'pt-BR')).map(who => [who || '-', supplyWho(who)]);
  $('content').innerHTML = '<section class="lg-strip" id="sp-stats" aria-label="Resumo das entradas"></section><section class="query-toolbar ba-toolbar sp-toolbar"><div class="ba-bar"><label class="ba-search">Buscar<input id="sp-search" type="search" placeholder="Item, SKU ou número" autocomplete="off"></label>'
    + '<label>Mês<select id="sp-month">' + supplyOptions('Todos', months.map(month => [month, month.split('-').reverse().join('/')])) + '</select></label><label>Quem faz<select id="sp-who">' + supplyOptions('Todos', whos) + '</select></label><label>Mostrar<select id="sp-show">' + supplyOptions('Recebidos', [['partial', 'Só parciais'], ['cancelled', 'Cancelados']]) + '</select></label><span class="ba-count" id="sp-count" role="status" aria-live="polite"></span></div></section>'
    + '<div class="card table-wrap ba-table-wrap sp-table" role="region" aria-label="Entradas recebidas" tabindex="0"><table class="ba-table"><thead id="sp-head"></thead><tbody id="sp-rows"></tbody></table></div><button type="button" class="secondary sp-more" id="sp-more" hidden>Mostrar mais</button>';
  let limit = SUPPLY_PAGE;
  const mean = list => list.length ? list.reduce((sum, value) => sum + value, 0) / list.length : null, percent = (part, whole) => whole ? supplyNumber(Math.round(part / whole * 100)) + '%' : '—';
  const paint = () => {
    const words = supplyWords($('sp-search').value), month = $('sp-month').value, who = $('sp-who').value, show = $('sp-show').value, cell = content => '<td class="stock-number">' + content + '</td>';
    const found = entries.filter(item => (show === 'cancelled') === (item.type === 'cancelado') && (show !== 'partial' || item.partial) && (!month || item.day?.startsWith(month)) && (!who || (item.responsible ?? '-') === who) && supplyMatch({ sku: item.sku + ' ' + (item.order ?? ''), description: item.description }, words));
    const days = found.map(item => item.days).filter(value => value !== null), delays = found.map(item => item.delay).filter(value => value !== null);
    const stat = (label, value, tip) => '<span class="lg-item">' + label + ' <strong>' + value + '</strong>' + (tip ? infoIcon(tip, label) : '') + '</span>';
    $('sp-stats').innerHTML = show === 'cancelled' ? stat('Cancelados', supplyNumber(found.length)) : stat('Entradas', supplyNumber(found.length)) + stat('Peças recebidas', supplyNumber(found.filter(item => supplyIsPiece(item.unit)).reduce((sum, item) => sum + item.quantity, 0))) + stat('Dias p/ chegar', supplyMonths(mean(days)), 'Média entre a data do pedido e a entrega.')
      + stat('Parciais', percent(found.filter(item => item.partial).length, found.length)) + stat('No prazo', percent(delays.filter(value => value <= 0).length, delays.length), 'Só entradas que tinham previsão de entrega.') + stat('Atraso médio', delays.length ? supplyMonths(mean(delays)) + ' dias' : '—');
    $('sp-count').textContent = supplyNumber(found.length) + ' de ' + supplyNumber(entries.length);
    $('sp-rows').innerHTML = sorted(found).slice(0, limit).map(item => '<tr><td>' + supplyDay(item.day) + (item.by ? '<small>' + escapeHtml(item.by) + '</small>' : '') + '</td><td class="sp-item"><strong>' + escapeHtml(item.description) + '</strong><small>' + escapeHtml(item.sku) + (item.kit && !item.whole_kit ? ' · kit ' + escapeHtml(item.kit) : '') + '</small></td><td class="sp-who">' + escapeHtml(supplyWho(item.responsible)) + '<small>' + supplyTag(item.origin) + '</small></td><td>' + escapeHtml(item.order ?? (item.whole_kit ? 'Estoque de juntas' : 'Sem número')) + '<small>' + (item.date ? supplyDay(item.date) : item.whole_kit ? 'Sem pedido' : 'Sem data') + '</small></td>'
      + cell(supplyAmount(item.ordered)) + cell(item.type === 'cancelado' ? 'Cancelado' : '<strong>' + supplyAmount(item.quantity) + '</strong>') + cell(item.left ? supplyAmount(item.left) : '—') + cell(item.days ?? '—') + cell(item.delay === null ? '—' : item.delay > 0 ? '<span class="sp-bad">' + item.delay + '</span>' : item.delay) + '</tr>').join('') || '<tr><td colspan="9"><div class="compact-empty"><strong>Nenhuma entrada para os filtros escolhidos.</strong></div></td></tr>';
    $('sp-more').hidden = found.length <= limit;
  };
  const reset = () => { limit = SUPPLY_PAGE; paint(); };
  const sorted = supplySort('received', [
    { label: 'Entrega', text: true, date: true, first: 'desc', get: item => item.day }, { label: 'Item', text: true, get: item => item.description }, { label: 'Quem faz', text: true, get: item => supplyWho(item.responsible) }, { label: 'OP / OC', text: true, get: item => item.order },
    { label: 'Pedida', get: item => item.ordered }, { label: 'Recebida', get: item => item.type === 'cancelado' ? null : item.quantity }, { label: 'Ficou pendente', get: item => item.left || null }, { label: 'Dias p/ chegar', get: item => item.days }, { label: 'Atraso', get: item => item.delay }
  ], reset);
  $('sp-search').oninput = reset;
  for (const id of ['sp-month', 'sp-who', 'sp-show']) $(id).onchange = reset;
  $('sp-more').onclick = () => { limit += SUPPLY_PAGE; paint(); };
  paint();
}
