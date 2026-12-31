"use strict";
// Liga de alumínio dos brutos: resumo na Análise de Brutos e janela com a previsão de compra. Contas em server/liga-stock.js.
let ligaWindow = false;
// Trocar de tela pelo menu ou pela escolha do topo sempre volta para a Análise de Brutos, não para a janela.
document.addEventListener('click', event => { if (event.target.closest?.('nav button[data-page], #page-tabs button')) ligaWindow = false; }, true);
const ligaTons = kg => kg === null || kg === undefined ? '—' : (kg / 1000).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 3 }) + ' t';
const ligaKg = kg => kg === null || kg === undefined ? '—' : Number(kg).toLocaleString('pt-BR', { maximumFractionDigits: 1 }) + ' kg';
const ligaStat = (label, value, tip, tone = '') => '<div class="stock-stat' + tone + '"><small>' + label + ' ' + infoIcon(tip, label) + '</small><strong>' + value + '</strong></div>';

function ligaWarnings(liga) {
  return (liga.stock_kg === null ? '<p class="card pb-warning">Estoque de liga ainda não informado. Use <strong>Ajustar estoque</strong> com o que existe hoje; depois, cada chegada em <strong>Dar entrada</strong>.</p>' : '')
    + (liga.without_weight.length ? '<p class="card pb-warning">Sem peso cadastrado, fora da conta: ' + liga.without_weight.map(escapeHtml).join(', ') + '. Informe em Pesos por peça.</p>' : '');
}
const ligaProductionTip = 'Peças das OPs em Produzindo fundido × peso de liga por peça. As que já passaram para o polimento saíram do estoque.';

// Na Análise de Brutos a liga ocupa uma linha só; detalhes e avisos ficam nos ícones e na janela de previsão.
function ligaPanelMarkup(liga) {
  const known = liga.stock_kg !== null, short = known && liga.after_production_kg < 0;
  const item = (label, value, tip, tone = '') => '<span class="lg-item' + tone + '">' + label + ' <strong>' + value + '</strong>' + infoIcon(tip, 'Liga: ' + label) + '</span>';
  return '<section class="lg-strip" aria-label="Liga de alumínio"><h2>Liga</h2>'
    + (known ? item('Estoque', ligaTons(liga.stock_kg), 'Entradas menos o que já foi fundido. Muda na entrada, no registro da fundição e no ajuste.') : '<button type="button" class="lg-link" id="lg-adjust">Informar estoque</button>')
    + item('Produção consome', ligaTons(liga.production_kg), ligaProductionTip)
    + (known ? item(short ? 'Falta' : 'Sobra', ligaTons(Math.abs(liga.after_production_kg)), 'Estoque menos o que está em produção vai consumir.', short ? ' lg-short' : '') : '')
    + (liga.without_weight.length ? infoIcon('Sem peso cadastrado, fora da conta: ' + liga.without_weight.join(', ') + '. Informe em Previsão de compra → Pesos por peça.', 'Peso de liga pendente', 'warn') : '')
    + '<span class="lg-actions"><button type="button" class="lg-link" id="lg-in">Dar entrada</button><button type="button" class="lg-link" id="lg-open">Previsão de compra</button></span></section>';
}
function bindLigaPanel(liga) {
  $('lg-in').onclick = () => openLigaEntry(liga);
  if ($('lg-adjust')) $('lg-adjust').onclick = () => openLigaAdjust(liga);
  $('lg-open').onclick = () => { ligaWindow = true; render().then(() => $('page-title').scrollIntoView({ block: 'center' })); };
}

function renderLigaWindow(data) {
  const { liga } = data, rows = liga.items.filter(item => item.casting || item.need);
  $('page-title').textContent = 'Previsão de compra de liga';
  $('page-subtitle').textContent = 'O que a produção atual e as OPs a abrir consomem de liga, e quanto falta comprar.';
  $('page-actions').innerHTML = '<button class="secondary" id="lg-back">Voltar aos brutos</button><button class="secondary" id="lg-weights">Pesos por peça</button><button class="secondary" id="lg-adjust">Ajustar estoque</button><button id="lg-in">Dar entrada</button>';
  $('lg-back').onclick = () => { ligaWindow = false; render(); };
  $('lg-in').onclick = () => openLigaEntry(liga);
  $('lg-adjust').onclick = () => openLigaAdjust(liga);
  $('lg-weights').onclick = () => openLigaWeights(liga);
  const cell = value => '<td class="stock-number">' + value + '</td>', pieces = value => value ? brutoPieces(value) : '—';
  const types = { entrada: 'Entrada', baixa: 'Fundição', ajuste: 'Ajuste', estorno: 'Estorno' };
  $('content').innerHTML = '<section class="pb-summary ba-summary" aria-label="Previsão de compra de liga">'
    + ligaStat('Em estoque', liga.stock_kg === null ? 'Não informado' : ligaTons(liga.stock_kg), 'Liga disponível hoje.')
    + ligaStat('Em produção vai consumir', '− ' + ligaTons(liga.production_kg), ligaProductionTip)
    + ligaStat('OPs a abrir vão consumir', '− ' + ligaTons(liga.planned_kg), 'Coluna Produzir da Análise de Brutos (cobertura de ' + brutoMonths(data.parameters.targetMonths) + ' meses) × peso de liga por peça.')
    + ligaStat('Comprar', liga.buy_kg === null ? 'Informe o estoque' : liga.buy_kg ? ligaTons(liga.buy_kg) : 'Nada', 'O que falta de liga para terminar a produção e abrir todas as OPs sugeridas. Quantidade exata, sem perda de fundição.', liga.buy_kg ? ' lg-short' : '') + '</section>'
    + '<p class="lg-result" role="status">' + (liga.buy_kg === null ? 'Consumo previsto: ' + ligaTons(liga.production_kg + liga.planned_kg) + '. A compra aparece quando o estoque for informado.'
      : liga.buy_now_kg ? 'O estoque não cobre nem o que já está em produção: faltam ' + ligaTons(liga.buy_now_kg) + ' agora' + (liga.planned_kg ? ' e ' + ligaTons(liga.buy_kg) + ' contando as OPs a abrir.' : '.')
      : liga.buy_kg ? 'O estoque cobre a produção atual. Para abrir as OPs abaixo, faltam ' + ligaTons(liga.buy_kg) + '.' : 'O estoque cobre a produção atual e as OPs a abrir. Sobram ' + ligaTons(liga.after_planned_kg) + '.') + '</p>'
    + ligaWarnings(liga)
    + '<div class="card table-wrap ba-table-wrap" role="region" aria-label="Consumo de liga por bruto" tabindex="0"><table class="ba-table"><thead><tr><th>Bruto</th><th class="stock-number">Liga por peça</th><th class="stock-number">Em produção</th><th class="stock-number">Vai consumir</th><th class="stock-number">OP a abrir</th><th class="stock-number">Consumiria</th><th><span class="sr-only">Ações</span></th></tr></thead><tbody>'
    + (rows.map(item => '<tr><td class="ba-name"><strong>' + escapeHtml(item.sku) + '</strong></td>' + cell(item.weight_kg === null ? 'Sem peso' : item.weight_kg.toLocaleString('pt-BR', { minimumFractionDigits: 3 }) + ' kg')
      + cell(pieces(item.casting)) + cell(item.casting ? ligaKg(item.casting_kg) : '—') + cell(pieces(item.need)) + cell('<strong>' + (item.need ? ligaKg(item.need_kg) : '—') + '</strong>')
      + '<td class="row-actions">' + (item.need && item.can_open ? '<button class="secondary" data-lg-op="' + escapeHtml(item.product_id) + '" data-quantity="' + item.need + '">Abrir OP de ' + brutoPieces(item.need) + '</button>' : '') + '</td></tr>').join('') || '<tr><td colspan="7"><div class="compact-empty"><strong>Nada em fundição e nenhuma OP a abrir.</strong></div></td></tr>')
    + '</tbody>' + (rows.length ? '<tfoot><tr><td>Total</td><td></td>' + cell(brutoPieces(rows.reduce((sum, item) => sum + item.casting, 0))) + cell(ligaKg(liga.production_kg)) + cell(brutoPieces(rows.reduce((sum, item) => sum + item.need, 0))) + cell(ligaKg(liga.planned_kg)) + '<td></td></tr></tfoot>' : '') + '</table></div>'
    + (liga.movements.length ? '<section class="lg-moves"><h2>Últimas movimentações</h2><div class="card table-wrap"><table><thead><tr><th>Data</th><th>Tipo</th><th class="stock-number">Liga</th><th class="stock-number">Saldo</th><th>Referência</th><th>Usuário</th></tr></thead><tbody>'
      + liga.movements.map(item => '<tr><td>' + escapeHtml(new Date(item.at).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo', dateStyle: 'short', timeStyle: 'short' })) + '</td><td>' + types[item.type] + '</td>' + cell(item.kg === null ? '—' : (item.kg > 0 ? '+' : '') + ligaKg(item.kg)) + cell(ligaTons(item.current_kg))
        + '<td>' + escapeHtml([item.reference, item.invoice ? 'NF ' + item.invoice : '', item.notes].filter(Boolean).join(' · ')) + '</td><td>' + escapeHtml(item.actor) + '</td></tr>').join('') + '</tbody></table></div></section>' : '');
  $('content').querySelectorAll('[data-lg-op]').forEach(button => { button.onclick = () => openBrutoOrderModal({ productId: button.dataset.lgOp, quantity: Number(button.dataset.quantity), seenAt: data.seenAt }).catch(error => notify(error.message, true)); });
}

function ligaTonsField(value, stock) {
  const input = $('modal-form').elements.namedItem('tons'), output = $('lg-preview');
  const update = () => { const tons = input.valueAsNumber; output.textContent = Number.isFinite(tons) && tons >= 0 ? value(Math.round(tons * 1e6) / 1000, stock) : ''; };
  input.oninput = update;
  update();
}
function openLigaEntry(liga) {
  // Sem o estoque atual, a entrada viraria o saldo inteiro: primeiro a contagem.
  if (liga.stock_kg === null) return openLigaAdjust(liga, 'Antes da primeira entrada, informe a liga que já havia, sem contar esta chegada (0 se não houver). Depois use Dar entrada.');
  const requestId = buRequestId();
  openModal('Entrada de liga', 'LIGA DE ALUMÍNIO', '<label>Quantas toneladas chegaram<input name="tons" type="number" min="0.001" max="100" step="0.001" inputmode="decimal" required></label><p class="order-suggestion" id="lg-preview" role="status"></p>'
    + '<label>Nota fiscal (opcional)<input name="invoice" maxlength="40"></label><label>Observação (opcional)<input name="notes" maxlength="300"></label>', async form => {
    if (!$('modal-form').reportValidity()) throw new Error('Confira a quantidade em toneladas.');
    await request('/api/catalog/analysis/brutos/liga/entries', { method: 'POST', body: JSON.stringify({ requestId, tons: Number(form.get('tons')), invoice: form.get('invoice'), notes: form.get('notes') }) });
  });
  ligaTonsField((kg, stock) => kg ? ligaKg(kg) + '. Estoque depois da entrada: ' + ligaTons(stock + kg) : '', liga.stock_kg);
}
function openLigaAdjust(liga, text = 'Informe a liga que existe hoje. Este valor substitui o saldo do sistema.') {
  openModal('Ajustar estoque de liga', 'LIGA DE ALUMÍNIO', '<p>' + text + '</p><label>Estoque atual em toneladas<input name="tons" type="number" min="0" max="1000" step="0.001" inputmode="decimal" value="' + (liga.stock_kg === null ? '' : liga.stock_kg / 1000) + '" required></label><p class="order-suggestion" id="lg-preview" role="status"></p><label>Motivo (opcional)<input name="notes" maxlength="300"></label>', async form => {
    if (!$('modal-form').reportValidity()) throw new Error('Confira o estoque em toneladas.');
    await request('/api/catalog/analysis/brutos/liga/stock', { method: 'PUT', body: JSON.stringify({ tons: Number(form.get('tons')), version: liga.version, notes: form.get('notes') }) });
  });
  ligaTonsField(kg => ligaKg(kg), liga.stock_kg);
}
function openLigaWeights(liga) {
  openModal('Liga por peça', 'LIGA DE ALUMÍNIO', '<p>Peso de cada bruto em kg. Os valores iniciais são os da aba BRUTO da planilha PCP.</p><div class="lg-weights">' + liga.items.map(item => '<label>' + escapeHtml(item.sku) + '<input name="' + escapeHtml(item.sku) + '" type="number" min="0.001" max="50" step="0.001" inputmode="decimal" value="' + (item.weight_kg ?? '') + '"></label>').join('') + '</div>', async form => {
    if (!$('modal-form').reportValidity()) throw new Error('Confira os pesos em kg.');
    const weights = {};
    for (const item of liga.items) {
      const value = String(form.get(item.sku) ?? '').trim();
      if (!value && item.weight_kg !== null) throw new Error('Informe o peso de ' + item.sku + '.');
      if (value && Number(value) !== item.weight_kg) weights[item.sku] = Number(value);
    }
    if (!Object.keys(weights).length) throw new Error('Nenhum peso alterado.');
    await request('/api/catalog/analysis/brutos/liga/weights', { method: 'PUT', body: JSON.stringify({ weights, version: liga.weights_version }) });
  });
}
