"use strict";
// Carga por etapa ao abrir OPs e lotes que podem esperar. Contas em server/stage-load.js.
const loadMonths = value => Number(value).toLocaleString('pt-BR', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const loadNames = { 1: 'Fundição', 4: 'Usinagem' };
const loadLots = count => boardPieces(count) + (count === 1 ? ' lote' : ' lotes');

// `added`: Map etapa → peças das OPs que estão sendo abertas. Destaque: fila maior que o prazo de 1 mês da hélice.
function stageLoadItems(load, added = new Map(), only = null) {
  return load.stages.filter(({ stage }) => !only || only.includes(stage)).map(({ stage, name, monthly, pieces, can_wait: spare }) => {
    const more = added.get(stage) ?? 0, now = pieces / monthly, after = (pieces + more) / monthly;
    const tip = boardPieces(pieces) + ' pç ainda vão passar por esta etapa ÷ ' + boardPieces(monthly) + ' por mês.' + (more ? ' Com esta abertura: ' + boardPieces(pieces + more) + ' pç.' : '')
      + (spare ? ' Sem o que pode esperar: ' + loadMonths((pieces - spare) / monthly) + '.' : '');
    return '<span class="lg-item' + (after > HeliceTableView.leadMonths ? ' load-long' : '') + '">' + escapeHtml(loadNames[stage] ?? name) + ' <strong>' + loadMonths(now) + (more ? ' → ' + loadMonths(after) : '') + '</strong>' + infoIcon(tip, 'Carga de ' + name) + '</span>';
  }).join('');
}
// Peças de cada etapa com as quantidades preenchidas (Map id da hélice → peças).
function stageLoadAdded(load, quantities) {
  const added = new Map();
  for (const [id, quantity] of quantities) if (quantity > 0) for (const stage of load.routes[id] ?? load.new_order) added.set(stage, (added.get(stage) ?? 0) + quantity);
  return added;
}
const waitingPieces = load => load.waiting.reduce((sum, lot) => sum + lot.can_wait, 0);
const waitingButton = load => load.waiting.length ? '<button type="button" class="lg-link" data-load-waiting>Podem esperar: ' + boardPieces(waitingPieces(load)) + ' pç</button>' : '';

function openWaitingLots(load) {
  const helices = new Set(load.waiting.map(lot => lot.product_id)).size;
  const head = (label, tip) => '<th class="stock-number"><span class="ba-th">' + label + (tip ? infoIcon(tip, label) : '') + '</span></th>', cell = content => '<td class="stock-number">' + content + '</td>';
  openModal('Lotes que podem esperar', 'PRODUÇÃO', '<p class="load-note">' + loadLots(load.waiting.length) + ' de ' + boardPieces(helices) + (helices === 1 ? ' hélice' : ' hélices') + ', ' + boardPieces(waitingPieces(load)) + ' pç acima do total desejado. Nada muda sozinho. No Estoque bruto e no Estoque usinado, é o que o Quadro manda segurar; nas outras etapas, registre a espera na OP.</p>'
    + '<div class="table-wrap load-table"><table class="ba-table"><thead><tr><th>Hélice</th><th>Etapa atual</th>' + head('No lote') + head('Pode esperar', 'Estoque (físico − vendido) + em produção, sem os lotes parados − média × meses do Colocar OP. Sai primeiro dos lotes mais no começo do roteiro. Da Pintura em diante o lote segue.')
    + head('Média mês') + head('Cobertura', 'Estoque livre + o que está andando na produção, em meses de venda.') + '</tr></thead><tbody>'
    + load.waiting.map(lot => '<tr><td class="ba-name"><strong>' + escapeHtml(lot.sku) + '</strong><small>' + escapeHtml(lot.description) + '</small><small><button type="button" class="br-link" data-load-order="' + escapeHtml(lot.id) + '">' + escapeHtml(lot.number) + '</button>' + '</small></td>'
      + '<td>' + escapeHtml(load.names[lot.stage - 1]) + '</td>' + cell(boardPieces(lot.pieces)) + cell('<strong>' + (lot.can_wait === lot.pieces ? 'todo' : boardPieces(lot.can_wait)) + '</strong>') + cell(lot.monthly_average ? Number(lot.monthly_average).toLocaleString('pt-BR', { maximumFractionDigits: 1 }) : '—')
      + cell(lot.coverage_months === null ? 'sem venda' : loadMonths(lot.coverage_months) + ' de ' + loadMonths(lot.target_months)) + '</tr>').join('') + '</tbody></table></div>', () => {});
  $('modal-save').classList.add('hidden');
  $('modal').addEventListener('close', () => $('modal-save').classList.remove('hidden'), { once: true });
  $('modal-body').querySelectorAll('[data-load-order]').forEach(button => { button.onclick = () => { $('modal').close(); navigateErpPage('orders-helices', button.dataset.loadOrder); }; });
}
