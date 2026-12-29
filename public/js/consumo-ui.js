"use strict";
// Suprimentos → Materiais de consumo: saldo no sistema, contagem e histórico. Contas em server/consumo-view.js e consumo-stock.js.
const CONSUMO_API = SUPPLY_API + '/consumo', consumoTypes = { contagem: 'Contagem', entrada: 'Entrada', baixa: 'Baixa', estorno: 'Estorno', zerado: 'Zerado' };
const consumoUnit = unit => escapeHtml(supplyUnitName(unit) === 'mt' ? 'm' : supplyUnitName(unit));

async function renderConsumo() {
  const { items, groups, movements, zeroable, seenAt } = await request(CONSUMO_API);
  if (document.querySelector('nav button.active')?.dataset.page !== 'consumo-suprimentos') return;
  installInfoTips();
  const typed = new Map(), waiting = item => item.source === 'sistema' && !item.counted_at, pending = item => item.source === 'tiny' || waiting(item) || item.source === 'buchas' && item.stock === null, negative = item => item.stock !== null && item.stock < 0, short = item => item.missing > 0;
  const buying = items.filter(item => item.suggested > 0 && !item.made);
  const shown = [['buy', 'Comprar'], ['pending', 'Falta contar'], ['done', 'Já contados'], ['negative', 'Estoque negativo'], ['short', 'Falta para as OPs']];
  const stat = (label, count, tip, tone = '') => '<span class="lg-item' + (count ? tone : '') + '">' + label + ' <strong>' + supplyNumber(count) + '</strong>' + infoIcon(tip, label) + '</span>';
  $('page-actions').innerHTML = (zeroable ? '<button class="secondary" id="co-zero">Zerar para contagem</button>' : '') + '<button class="secondary" id="co-log">Histórico</button><button class="secondary" id="co-add">Adicionar item</button>' + (buying.length ? '<button id="co-buy">Gerar OC (' + supplyNumber(buying.length) + ')</button>' : '') + '<button id="co-save" disabled>Salvar contagem</button>';
  $('content').innerHTML = '<section class="lg-strip" aria-label="Resumo dos materiais de consumo">' + stat('Itens', items.length, 'Materiais MP, caixas, tubos de alumínio e latão, mais os que você adicionar.')
    + stat('Falta contar', items.filter(pending).length, 'Até a primeira contagem, o saldo continua vindo do Tiny e o item não tem baixa automática. O que foi zerado também espera a contagem.', ' lg-short')
    + stat('Negativos', items.filter(negative).length, 'Saíram mais do que o estoque registrado. Conte o item para corrigir.', ' lg-short') + stat('Falta para as OPs', items.filter(short).length, 'O estoque e o que está em pedido não cobrem as OPs em aberto.', ' lg-short') + '</section>'
    + '<section class="query-toolbar ba-toolbar sp-toolbar"><div class="ba-bar"><label class="ba-search">Buscar<input id="co-search" type="search" placeholder="Descrição ou SKU" autocomplete="off"></label><label>Grupo<select id="co-group">' + supplyOptions('Todos', Object.entries(groups).filter(([key]) => items.some(item => item.group === key))) + '</select></label><label>Mostrar<select id="co-show">' + supplyOptions('Todos', shown) + '</select></label><span class="ba-count" id="co-count" role="status" aria-live="polite"></span></div></section>'
    + '<div class="card table-wrap ba-table-wrap sp-table" role="region" aria-label="Materiais de consumo" tabindex="0"><table class="ba-table"><thead id="sp-head"></thead><tbody id="co-rows"></tbody></table></div><button type="button" class="secondary sp-more" id="co-more" hidden>Mostrar mais</button>';
  let limit = SUPPLY_PAGE;
  const bySku = new Map(items.map(item => [item.sku, item]));
  const control = item => item.source === 'buchas' ? '<button type="button" class="lg-link" data-buchas>Análise de Buchas</button>'
    : item.source === 'tiny' ? '<span class="badge warn">Contar</span>' : (waiting(item) ? '<span class="badge warn">Contar</span><small>zerado</small><small>' : 'Sistema<small title="' + supplyMoment(item.counted_at) + '">' + supplyMoment(item.counted_at).split(',')[0] + '</small><small>') + '<button type="button" class="lg-link" data-release="' + escapeHtml(item.id) + '" aria-label="Voltar ' + escapeHtml(item.description) + ' ao Tiny">voltar ao Tiny</button></small>';
  const paint = () => {
    const words = supplyWords($('co-search').value), group = $('co-group').value, test = { pending, done: item => !pending(item), negative, short, buy: item => buying.includes(item) }[$('co-show').value] ?? (() => true);
    const found = items.filter(item => (!group || item.group === group) && test(item) && supplyMatch(item, words)), cell = (content, tone = '') => '<td class="stock-number' + tone + '">' + content + '</td>';
    $('co-count').textContent = supplyNumber(found.length) + ' de ' + supplyNumber(items.length);
    $('co-rows').innerHTML = sorted(found).slice(0, limit).map(item => '<tr><td class="sp-item"><strong>' + escapeHtml(item.description) + '</strong><small>' + escapeHtml(item.sku) + ' · ' + escapeHtml(groups[item.group]) + (item.source === 'buchas' || item.made ? '' : ' · <button type="button" class="lg-link" data-lot="' + escapeHtml(item.id) + '">lote mín.' + (item.lot ? ' ' + supplyAmount(item.lot) + ' ' + consumoUnit(item.unit) : '') + '</button>') + '</small></td>'
      + cell(item.stock === null ? '—' : '<strong>' + supplyAmount(item.stock) + '</strong> ' + consumoUnit(item.unit), negative(item) ? ' sp-bad' : '') + cell(item.used ? supplyAmount(item.used) : '—') + cell(item.on_order ? supplyAmount(item.on_order) : '—') + cell(short(item) ? '<strong class="sp-bad">' + supplyAmount(item.missing) + '</strong>' : '—')
      + cell(item.monthly > 0 ? supplyAmount(Math.round(item.monthly * 10) / 10 || item.monthly) : '—') + cell(item.suggested > 0 ? '<strong>' + supplyAmount(item.suggested) + '</strong><small>' + supplyLasts(item, item.suggested) + '</small>' : '—')
      + '<td class="co-control">' + control(item) + '</td>' + cell(item.source === 'buchas' ? '' : '<span class="co-count"><input class="po-qty" type="number" min="0" step="any" inputmode="decimal" data-count="' + escapeHtml(item.sku) + '" value="' + (typed.get(item.sku) ?? '') + '" aria-label="Contagem de ' + escapeHtml(item.description) + '"> ' + consumoUnit(item.unit) + '</span>') + '</tr>').join('')
      || '<tr><td colspan="9"><div class="compact-empty"><strong>Nenhum item para os filtros escolhidos.</strong></div></td></tr>';
    $('co-more').hidden = found.length <= limit;
  };
  const reset = () => { limit = SUPPLY_PAGE; paint(); };
  const sorted = supplySort('consumo', [
    { label: 'Item', text: true, get: item => item.description }, { label: 'Estoque', get: item => item.stock, tip: 'Depois da primeira contagem, o saldo é do sistema e o Atualizar PCP não mexe nele. Tubo de alumínio em metros.' },
    { label: 'OPs vão usar', get: item => item.used || null, tip: 'Lista de materiais das OPs de suprimentos em aberto; tubo das hélices até a CODAN usinagem e caixa de toda hélice em aberto.' },
    { label: 'Em pedido', get: item => item.on_order || null }, { label: 'Falta', get: item => item.missing || null }, { label: 'Média mês', get: item => item.monthly || null, tip: 'Média de venda de tudo o que usa o material × lista de materiais, somando todos os produtos. Tubo e caixa incluem as hélices.' }, { label: 'Sugestão', get: item => item.suggested || null, tip: supplyPaceTip + ' Embaixo, quanto tempo dura. Item a contar não tem sugestão.' }, { label: 'Controle', text: true }, { label: 'Contagem', tip: 'Digite o que foi contado e clique em Salvar contagem. Zero é uma contagem válida.' }
  ], reset);
  $('co-search').oninput = reset; $('co-group').onchange = reset; $('co-show').onchange = reset;
  $('co-more').onclick = () => { limit += SUPPLY_PAGE; paint(); };
  $('co-rows').oninput = event => {
    const input = event.target.closest('[data-count]');
    if (!input) return;
    if (input.value === '' && !input.validity.badInput) typed.delete(input.dataset.count); else typed.set(input.dataset.count, input.valueAsNumber);
    $('co-save').disabled = !typed.size; $('co-save').textContent = 'Salvar contagem' + (typed.size ? ' (' + typed.size + ')' : '');
  };
  $('co-rows').onclick = event => {
    if (event.target.closest('[data-buchas]')) return navigateErpPage('analysis-buchas');
    const lot = items.find(entry => entry.id === event.target.closest('[data-lot]')?.dataset.lot);
    if (lot) return supplyModal('Lote mínimo de compra', '<p><strong>' + escapeHtml(lot.description) + '</strong></p><label>Lote mínimo (' + consumoUnit(lot.unit) + ')<input id="co-lot" type="number" min="0" step="any" inputmode="decimal" value="' + (lot.lot ?? '') + '"></label><p>Zero é sem lote mínimo.' + (lot.group === 'latao' ? ' Em branco, volta aos 100 kg do latão.' : '') + '</p>', async () => {
      const input = $('co-lot'), quantity = input.value === '' ? null : input.valueAsNumber;
      if (input.validity.badInput || quantity !== null && !(quantity >= 0)) throw new Error('Informe o lote mínimo.');
      await request(CONSUMO_API + '/lot', { method: 'PUT', body: JSON.stringify({ productId: lot.id, quantity }) });
      return 'Lote mínimo salvo.';
    });
    const item = items.find(entry => entry.id === event.target.closest('[data-release]')?.dataset.release);
    if (item) supplyModal('Voltar ao controle do Tiny?', '<p><strong>' + escapeHtml(item.description) + '</strong></p><p>O próximo Atualizar PCP troca o saldo pelo do Tiny, e o item deixa de ter baixa automática. O histórico continua aqui.</p>', async () => { await request(CONSUMO_API + '/release', { method: 'POST', body: JSON.stringify({ productId: item.id }) }); return 'Item devolvido ao Tiny.'; }, { label: 'Voltar ao Tiny' });
  };
  $('co-save').onclick = () => {
    const list = [...typed].map(([sku, quantity]) => ({ sku, quantity, version: bySku.get(sku).version })), again = list.filter(entry => bySku.get(entry.sku).counted_at).length, first = list.some(entry => bySku.get(entry.sku).source === 'tiny');
    if (list.some(entry => !(entry.quantity >= 0))) return notify('Confira as contagens: informe zero ou mais.', true);
    supplyModal('Salvar contagem', '<p><strong>' + supplyNumber(list.length) + (list.length === 1 ? ' item' : ' itens') + '</strong> passam a ter o saldo contado agora. ' + (first ? 'Os contados pela primeira vez deixam de seguir o Tiny.' : '') + '</p><label>' + (again ? 'Motivo do ajuste' : 'Observação (opcional)') + '<input id="co-notes" maxlength="300" autocomplete="off"' + (again ? ' required minlength="3"' : '') + '></label>', async () => {
      if (!$('co-notes').reportValidity()) throw new Error('Informe o motivo do ajuste.');
      const { counted } = await request(CONSUMO_API + '/count', { method: 'PUT', body: JSON.stringify({ notes: $('co-notes').value, items: list }) });
      return counted === 1 ? 'Contagem salva.' : supplyNumber(counted) + ' contagens salvas.';
    });
  };
  // Uma OC só com tudo o que está sugerido; a quantidade pode ser mudada ou apagada antes de gerar.
  if ($('co-buy')) $('co-buy').onclick = () => {
    const requestId = buRequestId(), lasts = input => { input.closest('tr').querySelector('[data-lasts]').innerHTML = supplyLasts(bySku.get(input.dataset.buy), input.valueAsNumber); };
    supplyModal('Gerar OC de materiais', '<p>Vai tudo em uma OC. Apague a quantidade do que não quer comprar agora.</p><div class="table-wrap sp-confirm"><table class="ba-table"><thead><tr><th>Material</th><th class="stock-number">Estoque</th><th class="stock-number">Sugestão</th><th class="stock-number">Pedir</th><th class="stock-number">Dura</th></tr></thead><tbody id="co-buy-rows">' + buying.map(item => '<tr><td>' + escapeHtml(item.description) + '<small>' + escapeHtml(item.sku) + '</small></td><td class="stock-number">' + supplyAmount(item.stock) + '</td><td class="stock-number"><strong>' + supplyAmount(item.suggested) + '</strong> ' + consumoUnit(item.unit) + supplyPace(item, consumoUnit(item.unit)) + '</td><td class="stock-number"><input class="po-qty" type="number" min="0" step="' + (supplyIsPiece(item.unit) ? 1 : 'any') + '" inputmode="decimal" data-buy="' + escapeHtml(item.sku) + '" value="' + item.suggested + '" aria-label="Pedir ' + escapeHtml(item.description) + '"></td><td class="stock-number" data-lasts>' + supplyLasts(item, item.suggested) + '</td></tr>').join('') + '</tbody></table></div>', async () => {
      const list = [...$('co-buy-rows').querySelectorAll('[data-buy]')], materials = list.filter(input => input.valueAsNumber > 0).map(input => ({ sku: input.dataset.buy, quantity: input.valueAsNumber }));
      if (list.some(input => input.validity.badInput || input.valueAsNumber < 0)) throw new Error('Confira as quantidades.');
      if (!materials.length) throw new Error('Preencha a coluna Pedir.');
      return supplyOrderMessage(await request(SUPPLY_API + '/orders', { method: 'POST', body: JSON.stringify({ requestId, seenAt, lines: [], materials }) }));
    }, { label: 'Gerar OC', after: () => navigateErpPage('orders-suprimentos') });
    $('co-buy-rows').oninput = event => { if (event.target.matches('[data-buy]')) lasts(event.target); };
    $('co-buy-rows').onkeydown = event => { if (event.key === 'Enter') event.preventDefault(); };
  };
  $('co-add').onclick = () => supplyModal('Adicionar item', '<p>Para um material que não está na lista. Não use para item vendido avulso: a venda só aparece no Tiny.</p><label>Código (SKU)<input id="co-sku" maxlength="100" autocomplete="off" required></label><label>Contagem<input id="co-qty" type="number" min="0" step="any" inputmode="decimal" required></label>', async () => {
    const sku = $('co-sku').value.trim(), quantity = $('co-qty').valueAsNumber;
    if (!sku || !(quantity >= 0)) throw new Error('Informe o código e a contagem.');
    if (bySku.has(sku.toUpperCase())) throw new Error('Este item já está na lista. Preencha a contagem na linha dele.');
    await request(CONSUMO_API + '/count', { method: 'PUT', body: JSON.stringify({ items: [{ sku, quantity }] }) });
    return 'Item adicionado.';
  });
  if ($('co-zero')) $('co-zero').onclick = () => supplyModal('Zerar para contagem', '<p><strong>' + supplyNumber(zeroable) + (zeroable === 1 ? ' material' : ' materiais') + '</strong> ficam com estoque zero até serem contados. O acesso da Sheila passa a mostrar a lista para contar.</p><p>Não mudam: tubo de alumínio, latão, bucha, bruto, o que a hélice usa e o que já foi contado aqui.</p>', async () => {
    const { zeroed } = await request(CONSUMO_API + '/zero', { method: 'POST', body: JSON.stringify({ expected: zeroable }) });
    return supplyNumber(zeroed) + (zeroed === 1 ? ' material zerado.' : ' materiais zerados.');
  }, { label: 'Zerar' });
  $('co-log').onclick = () => {
    openModal('Histórico', 'MATERIAIS DE CONSUMO', movements.length ? '<p>Últimas ' + supplyNumber(movements.length) + ' movimentações.</p><div class="table-wrap sp-confirm"><table class="ba-table"><thead><tr><th>Quando</th><th>Item</th><th class="stock-number">Quantidade</th><th class="stock-number">Saldo</th></tr></thead><tbody>' + movements.map(entry => '<tr><td>' + supplyMoment(entry.at) + '<small>' + escapeHtml(entry.actor) + '</small></td><td>' + escapeHtml(entry.sku) + '<small>' + consumoTypes[entry.type] + [entry.reference, entry.notes === consumoTypes[entry.type] ? '' : entry.notes].filter(Boolean).map(text => ' · ' + escapeHtml(text)).join('') + '</small></td><td class="stock-number">' + (entry.quantity === null ? '—' : (entry.quantity > 0 ? '+' : '') + supplyAmount(entry.quantity) + ' ' + consumoUnit(entry.unit)) + '</td><td class="stock-number">' + supplyAmount(entry.current) + '</td></tr>').join('') + '</tbody></table></div>' : '<p>Nenhuma movimentação ainda.</p>', () => {});
    $('modal-save').classList.add('hidden');
    $('modal').addEventListener('close', () => $('modal-save').classList.remove('hidden'), { once: true });
  };
  paint();
}

// Aviso depois do Dar entrada: o que saiu do estoque de materiais e o que ficou sem baixa.
function consumoReceiptText(stock) {
  if (!stock) return '';
  const used = stock.moved.filter(item => item.quantity < 0).length, skipped = stock.skipped.map(item => item.sku + (item.reason === 'consumo' ? ' (consumo não informado)' : ' (unidade diferente)'));
  return (used ? ' Baixa de ' + supplyNumber(used) + (used === 1 ? ' material.' : ' materiais.') : '') + (skipped.length ? ' Sem movimento no estoque: ' + skipped.slice(0, 5).join(', ') + (skipped.length > 5 ? ' e mais ' + (skipped.length - 5) : '') + '.' : '');
}
