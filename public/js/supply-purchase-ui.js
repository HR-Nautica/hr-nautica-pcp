"use strict";
// Suprimentos → Entradas Previstas: compra, chegada e conferência dos itens de uma OC. Contas em server/supply-purchase.js.
const supplyPlaces = { fabrica: 'Fábrica', sheila: 'Sheila' }, supplyReasons = { minimo: 'Volume mínimo', negociacao: 'Negociação comercial', outro: 'Outro' };
const supplyMoney = value => Number(value).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
const supplyBuys = line => line.origin !== 'produzido';
// Situação da OC, também usada no filtro Mostrar.
const supplyStages = { check: ['Chegou, falta conferir', line => Boolean(line.arrived)], unbought: ['Sem compra registrada', line => supplyBuys(line) && !line.purchase && !line.arrived], bought: ['Comprado, a chegar', line => Boolean(line.purchase) && !line.arrived] };

function supplyPurchaseText({ purchase }) {
  return purchase ? '<small class="sp-bought">Comprado de ' + escapeHtml(purchase.supplier) + (purchase.value === null ? '' : ' · ' + supplyMoney(purchase.value)) + (purchase.reason ? ' · ' + supplyReasons[purchase.reason].toLowerCase() : '') + '</small>' : '';
}
const supplyLineText = line => !supplyBuys(line) ? '' : (line.arrived ? '<small class="sp-arrived"><b>Chegou ' + supplyAmount(line.arrived.quantity) + ', falta conferir</b> · ' + escapeHtml(line.arrived.by) + ', ' + supplyMoment(line.arrived.at).split(',')[0] + '</small>' : '')
  + supplyPurchaseText(line) + (line.place === 'sheila' ? '<small>Conferência: Sheila</small>' : '');
const supplyAsked = item => item.requested !== undefined && item.requested !== item.ordered ? '<small>pedido ' + supplyAmount(item.requested) + '</small>' : '';

async function openSupplyPurchase(line) {
  let info;
  try { info = await request(SUPPLY_API + '/orders/' + line.id + '/purchase'); } catch (error) { return notify(error.message, true); }
  const requestId = buRequestId(), piece = supplyIsPiece(line.unit), unit = supplyUnitName(line.unit), requested = line.requested ?? line.ordered, got = Math.round((line.ordered - line.pending) * 1000) / 1000, bought = line.purchase;
  supplyModal('Compra', '<p><strong>' + escapeHtml(line.description) + '</strong><br>' + (line.order ? supplyOrderText(line.order) + ' · ' : '') + 'pedido ' + supplyAmount(requested) + ' ' + escapeHtml(unit) + (got ? ' · já entraram ' + supplyAmount(got) : '') + '</p><div class="sp-buy">'
    + '<label>Quantidade comprada (' + escapeHtml(unit) + ')<input id="sb-qty" type="number" min="0" step="' + (piece ? 1 : 'any') + '" inputmode="decimal" value="' + line.ordered + '" required></label>'
    + '<label>Valor total (R$)<input id="sb-value" type="number" min="0" step="0.01" inputmode="decimal" value="' + (bought?.value ?? '') + '" placeholder="Opcional"></label>'
    + '<label class="sp-buy-wide">Fornecedor<input id="sb-supplier" list="sb-suppliers" maxlength="120" autocomplete="off" value="' + escapeHtml(bought?.supplier ?? info.supplier ?? '') + '"></label><datalist id="sb-suppliers">' + info.suppliers.map(name => '<option value="' + escapeHtml(name) + '"></option>').join('') + '</datalist>'
    + '<label id="sb-reason-box">Motivo da mudança<select id="sb-reason"><option value="">Escolha</option>' + Object.entries(supplyReasons).map(([key, name]) => '<option value="' + key + '"' + (bought?.reason === key ? ' selected' : '') + '>' + name + '</option>').join('') + '</select></label>'
    + '<label>Onde é conferido<select id="sb-place">' + Object.entries(supplyPlaces).map(([key, name]) => '<option value="' + key + '"' + (line.place === key ? ' selected' : '') + '>' + name + '</option>').join('') + '</select></label></div>'
    + '<label class="check" id="sb-lot-box"><input id="sb-lot" type="checkbox"> <span>Guardar esta quantidade como lote mínimo do item</span></label><p class="order-suggestion" id="sb-lasts" role="status"></p>', async () => {
    const quantity = $('sb-qty').valueAsNumber, value = $('sb-value').value === '' ? null : $('sb-value').valueAsNumber, supplier = $('sb-supplier').value.trim();
    if (!(quantity > 0) || piece && !Number.isSafeInteger(quantity)) throw new Error('Informe uma quantidade ' + (piece ? 'inteira.' : 'maior que zero.'));
    if ($('sb-value').validity.badInput || value !== null && !(value >= 0)) throw new Error('Confira o valor.');
    const changed = quantity !== requested, reason = changed ? $('sb-reason').value || null : null;
    if (changed && supplier && !reason) throw new Error('Escolha o motivo da mudança.');
    const result = await request(SUPPLY_API + '/orders/' + line.id + '/purchase', { method: 'POST', body: JSON.stringify({ requestId, pending: line.pending, quantity, value, supplier, reason, place: $('sb-place').value, ...(!$('sb-lot-box').hidden && $('sb-lot').checked ? { saveLot: true } : {}) }) });
    return result.bought ? 'Compra registrada.' + (result.lot ? ' Lote mínimo: ' + supplyAmount(result.lot) + ' ' + unit + '.' : '') : 'Sem fornecedor: guardado só onde o item é conferido.';
  });
  const update = () => {
    const quantity = $('sb-qty').valueAsNumber || 0, value = $('sb-value').valueAsNumber, changed = quantity !== requested;
    $('sb-reason-box').hidden = !changed;
    $('sb-lot-box').hidden = !(changed && $('sb-reason').value === 'minimo' && line.origin === 'material');
    const lasts = supplyLasts(info, quantity - got);
    $('sb-lasts').innerHTML = [lasts && (info.monthly > 0 && info.left !== null ? 'Dura ' : '') + lasts, value > 0 && quantity > 0 ? supplyMoney(value / quantity) + ' por ' + escapeHtml(unit) : ''].filter(Boolean).join(' · ') || 'Sem média do mês para calcular quanto dura.';
  };
  $('modal-body').oninput = update; $('modal').addEventListener('close', () => { $('modal-body').oninput = null; }, { once: true });
  update(); $('sb-qty').select();
}

function openSupplyArrival(line) {
  const requestId = buRequestId(), piece = supplyIsPiece(line.unit);
  supplyModal('Chegou', '<p><strong>' + escapeHtml(line.description) + '</strong><br>' + (line.order ? supplyOrderText(line.order) + ' · ' : '') + 'faltam ' + supplyAmount(line.pending) + '</p><div class="sp-buy"><label>Quantidade que chegou<input id="sa-qty" type="number" min="0" step="' + (piece ? 1 : 'any') + '" inputmode="decimal" value="' + (line.arrived?.quantity ?? line.pending) + '" required></label><label>Quem recebeu<input id="sa-by" maxlength="100" autocomplete="off" value="' + escapeHtml(line.arrived?.by ?? '') + '" placeholder="Seu usuário"></label></div><p>Ainda não entra no estoque: falta conferir.' + (line.arrived ? ' Zero desfaz a chegada.' : '') + '</p>', async () => {
    const quantity = $('sa-qty').valueAsNumber;
    if (!(line.arrived ? quantity >= 0 : quantity > 0) || piece && !Number.isSafeInteger(quantity)) throw new Error('Confira a quantidade.');
    await request(SUPPLY_API + '/orders/' + line.id + '/arrival', { method: 'POST', body: JSON.stringify({ requestId, pending: line.pending, quantity, receivedBy: $('sa-by').value }) });
    return quantity ? 'Chegada registrada: falta conferir.' : 'Chegada desfeita.';
  });
  $('sa-qty').select();
}

// Entradas OK: conferido diferente do que informaram na chegada.
const supplyGap = value => (value > 0 ? '+' : '−') + supplyAmount(Math.abs(value));
function supplyDifferenceText({ arrived, difference }) {
  if (!difference) return arrived ? '<small>recebido por ' + escapeHtml(arrived.by) + '</small>' : '';
  return '<small class="' + (difference.solved ? '' : 'sp-bad') + '">chegou ' + supplyAmount(arrived.quantity) + ' (' + supplyGap(difference.quantity) + ')</small>' + (difference.solved ? '<small title="' + escapeHtml(difference.solved.notes) + '">resolvido</small>' : '<button type="button" class="lg-link" data-solve="' + escapeHtml(difference.id) + '">Resolver</button>');
}
function openSupplyDifference(item) {
  const requestId = buRequestId();
  supplyModal('Resolver diferença', '<p><strong>' + escapeHtml(item.description) + '</strong><br>' + (item.order ? supplyOrderText(item.order) + ' · ' : '') + (item.purchase ? escapeHtml(item.purchase.supplier) + ' · ' : '') + 'chegaram ' + supplyAmount(item.arrived.quantity) + ', conferidos ' + supplyAmount(item.quantity) + '</p><label>Como foi resolvido<input id="sd-notes" maxlength="300" autocomplete="off" placeholder="Ex.: fornecedor vai repor" required></label>', async () => {
    const notes = $('sd-notes').value.trim();
    if (notes.length < 3) throw new Error('Conte como a diferença foi resolvida.');
    await request(SUPPLY_API + '/orders/' + item.difference.id + '/difference', { method: 'POST', body: JSON.stringify({ requestId, notes }) });
    return 'Diferença resolvida.';
  });
}
