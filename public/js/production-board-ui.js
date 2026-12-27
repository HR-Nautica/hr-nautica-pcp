"use strict";
// Quadro de prioridades das hélices por etapa de produção (Ordens de Produção → Quadro de prioridades).
// Somente leitura sobre as OPs; apontamentos continuam na tela da OP. A carga inicial vem da planilha PCP.

const boardPieces = value => Number(value ?? 0).toLocaleString('pt-BR');
const boardMonths = value => value === null || value === undefined ? 'sem dados' :
  Number(value).toLocaleString('pt-BR', { minimumFractionDigits: 1, maximumFractionDigits: 2 });

const boardMeta = months => `${Number(months).toLocaleString('pt-BR')} ${months < 2 ? 'mês' : 'meses'}`;

const isBrutoCard = card => card.kind === 'bruto' || card.kind === 'bruto_lot' || card.kind === 'bruto_stock';

// Hélice: mesma cor da Análise de Hélices (estoque − vendido); a posição na fila continua contando as peças à frente.
const heliceTones = { danger: 'danger', warning: 'warn', success: 'calm', neutral: 'none' };
function boardUrgency(card, heliceTargetMonths) {
  if (card.stage === 9) return { tone: 'done', label: 'Finalizado' };
  if (!isBrutoCard(card)) {
    const { key, tone, label } = HeliceTableView.stockStatus(card, heliceTargetMonths);
    return { key, tone: heliceTones[tone], label };
  }
  if (card.stage_priority === null || card.stage_priority === undefined) return { tone: 'none', label: 'Sem dados de estoque' };
  return card.level === 'alta' ? { tone: 'danger', label: card.missing > 0 ? `Faltam ${boardPieces(card.missing)} pç para as hélices` : 'Sobra menos de 1 mês depois das hélices' }
    : card.level === 'media' ? { tone: 'warn', label: 'Bruto abaixo da meta' } : { tone: 'calm', label: 'Bruto na meta' };
}

// Estoque bruto → Usinagem e Estoque usinado → Pintura: o servidor calcula quanto pode seguir (server/stage-flow.js).
const flowNext = { 3: 'Usinagem', 5: 'Pintura' };
function flowLabel({ stage, send, hold, coverage }) {
  if (!send) return 'Segurar' + (coverage === undefined ? ' · hélices completas' : ' · ' + (coverage === null ? 'sem venda média' : boardMonths(coverage) + ' meses de cobertura'));
  return hold ? `${flowNext[stage]}: enviar ${boardPieces(send)} · segurar ${boardPieces(hold)}` : 'Enviar para ' + flowNext[stage].toLowerCase();
}
function flowRuleTip(stage, { lowTurnover, normal, low, paintMinLot }, productionMonths) {
  const lowTotal = Math.max(low.total, productionMonths), of = `Média de ${lowTurnover} pç/mês ou mais: `, under = ` Abaixo de ${lowTurnover} pç/mês: `;
  return stage === 3
    ? `O bruto polido espera aqui e só vai para a Usinagem para completar o total de meses, somando estoque livre e peças da usinagem em diante. ${of}${boardMeta(productionMonths)} no total (${boardMeta(normal.paint)} prontos, o restante no Estoque usinado).${under}${boardMeta(lowTotal)}. Saldo de bruto: enviar = Colocar OP das hélices que o usam.`
    : `Cobertura = (físico − vendido + peças da Pintura à Gravação) ÷ média mensal. ${of}pinta com ${boardMeta(normal.paint)} ou menos e repõe até ${boardMeta(normal.total)}; o lote vai inteiro se não passar de ${boardMeta(normal.ceiling)}.${under}pinta com ${boardMeta(low.paint)} ou menos e repõe até ${boardMeta(low.total)}; inteiro até ${boardMeta(low.ceiling)}. Ao dividir, vão pelo menos ${paintMinLot} peças e ficam pelo menos ${paintMinLot}; se não der, vai o lote inteiro. O que não é pintado fica no Estoque usinado.`;
}

// Entrada prevista calculada pelo servidor (server/production-forecast.js).
const forecastDay = date => date.slice(8, 10) + '/' + date.slice(5, 7);
const forecastHolds = { 3: 'Estoque bruto', 5: 'Estoque usinado' };
function forecastLabel(forecast, kind = 'helice') {
  if (forecast?.status === 'dated') return (kind === 'helice' ? 'Entra ' : 'Bruto pronto ') + forecastDay(forecast.date) + (forecast.hold ? ` (${boardPieces(forecast.pieces)} pç)` : '');
  return forecast?.status === 'hold' ? 'Vai esperar no ' + forecastHolds[forecast.stage] : '';
}
// Previsão de uma hélice, somando as OPs dela: primeira entrada e o detalhe das demais.
function forecastSummary(orders, forecasts) {
  const dated = orders.map(order => ({ ...forecasts?.[order.id], order })).filter(entry => entry.status === 'dated').sort((a, b) => a.date.localeCompare(b.date));
  return { date: dated[0]?.date ?? null, last: dated.at(-1)?.date ?? null, detail: dated.map(({ date, pieces, order }) => `${forecastDay(date)}: ${boardPieces(pieces)} pç (${order.number})`).join(' · ') };
}
const forecastTip = 'Data prevista em que o lote fica pronto: hélice, entrada no estoque; bruto, polido no Estoque bruto. Usa a fila de cada etapa na ordem das prioridades, a capacidade informada e 21 dias úteis por mês (segunda a sexta, sem os feriados nacionais fixos nem a parada geral). Lote que vai esperar no Estoque bruto ou no Estoque usinado só ganha data quando puder seguir.';
function openCapacityModal({ stages, stop, version }, names) {
  openModal('Capacidade por etapa', 'ENTRADA PREVISTA', '<div class="capacity-fields"><span>Etapa</span><span>Peças por mês</span><span>Dias na etapa' + infoIcon('Dias que cada peça fica na etapa. Zero: sai no mesmo dia.', 'Dias na etapa') + '</span>'
    + Object.entries(stages).map(([stage, { monthly, days }]) => `<strong>${escapeHtml(names[stage - 1])}</strong><input name="monthly-${stage}" type="number" min="1" max="1000000" step="1" required value="${monthly}" aria-label="${escapeHtml(names[stage - 1])}: peças por mês"><input name="days-${stage}" type="number" min="0" max="90" step="any" required value="${days}" aria-label="${escapeHtml(names[stage - 1])}: dias na etapa">`).join('')
    + '</div><fieldset class="capacity-stop"><legend>Parada geral (férias coletivas)</legend><label>Primeiro dia parado<input name="stop-from" type="date" value="' + (stop?.from ?? '') + '"></label><label>Último dia parado<input name="stop-to" type="date" value="' + (stop?.to ?? '') + '"></label></fieldset>'
    + '<p id="capacity-status" role="alert"></p>', async form => {
    const status = $('capacity-status');
    status.textContent = '';
    try {
      if (!$('modal-form').reportValidity()) throw new Error('Confira os valores informados.');
      const next = Object.fromEntries(Object.keys(stages).map(stage => [stage, { monthly: Number(form.get('monthly-' + stage)), days: Number(form.get('days-' + stage)) }]));
      await request('/api/catalog/board/capacity', { method: 'PUT', body: JSON.stringify({ stages: next, stop: form.get('stop-from') || form.get('stop-to') ? { from: form.get('stop-from'), to: form.get('stop-to') } : null, version }) });
    } catch (error) { status.textContent = error.message; throw error; }
  });
}

function boardCard(card, heliceTargetMonths) {
  const urgency = boardUrgency(card, heliceTargetMonths);
  const brute = isBrutoCard(card);
  const coverage = `<span>Cobertura ${boardMonths(card.coverage_months)} m de ${card.target_months}</span>${card.missing > 0 ? `<span class="pb-short">Faltam ${boardPieces(card.missing)} pç para as hélices</span>` : card.helice_demand > 0 ? `<span>Hélices vão usar ${boardPieces(card.helice_demand)}</span>` : ''}`;
  const meta = card.kind === 'bruto_stock' ? `<span>Saldo em estoque</span>${coverage}`
    : card.kind === 'bruto_lot' ? `<span>${escapeHtml(card.number)} · lote sem OP</span>${coverage}`
    : card.kind === 'bruto' ? `<span>${escapeHtml(card.number)}</span>${coverage}`
    : `${card.stage === 9 ? '' : `<span class="pb-state">${escapeHtml(urgency.label)}</span>`}<span>${escapeHtml(card.number)}</span><span>Prio. geral ${card.general_priority ?? '—'}</span>${card.ahead ? `<span>${boardPieces(card.ahead)} pç à frente</span>` : ''}`;
  const waiting = card.status === 'waiting' ? `<span class="pb-flag">Em espera${card.waiting_location ? ' · ' + escapeHtml(card.waiting_location) : ''}</span>` : '';
  const flow = card.flow ? `<span class="pb-flag ${card.flow.send ? 'pb-flow--send' : 'pb-flow--hold'}">${escapeHtml(flowLabel(card.flow))}</span>` : '';
  // Segurado na própria etapa: o aviso de fluxo já diz.
  const eta = card.forecast?.status === 'hold' && card.forecast.stage === card.stage ? '' : forecastLabel(card.forecast, brute ? 'bruto' : 'helice');
  const target = card.kind === 'helice' ? 'orders-helices' : card.kind === 'bruto' ? 'orders-brutos' : null;
  const tag = target ? 'button' : 'div';
  const description = brute ? (card.used_by?.length ? 'Usado por ' + escapeHtml(card.used_by.join(', ')) : 'Bruto sem hélice vinculada') : escapeHtml(card.description);
  return `<${tag} class="pb-card pb-${urgency.tone}${brute ? ' pb-brute' : ''}" ${target ? `type="button" data-board-page="${target}" data-board-order="${escapeHtml(card.id)}" aria-label="Abrir ${escapeHtml(card.number)} · ${escapeHtml(card.sku)}"` : ''} title="${escapeHtml(urgency.label)}">
    <span class="pb-rank" aria-label="${card.stage === 9 ? 'Finalizado' : 'Prioridade na etapa ' + card.stage_rank}">${card.stage === 9 ? '✓' : card.stage_rank}</span>
    <span class="pb-body">
      <span class="pb-line"><strong class="pb-sku">${escapeHtml(card.sku)}</strong><span class="pb-qty">${boardPieces(card.pieces)} pç</span></span>
      <span class="pb-desc">${description}</span>
      <span class="pb-meta">${brute ? '<span class="pb-kind">Bruto</span>' : ''}${meta}</span>
      <span class="sr-only">${escapeHtml(urgency.label)}</span>${eta ? `<span class="pb-eta">${escapeHtml(eta)}</span>` : ''}${flow}${waiting}
    </span>
  </${tag}>`;
}

async function renderProductionBoard() {
  const data = await request('/api/catalog/board/helices');
  if (document.querySelector('nav button.active')?.dataset.page !== 'board-helices') return;
  installInfoTips();
  const host = $('content');
  const actions = $('page-actions');
  actions.innerHTML = `${data.initialImport ? '' : '<button id="board-import">Importar planilha inicial</button>'}${data.pendingBrutoLots ? `<button class="secondary" id="board-convert">Gerar OPs dos lotes de bruto (${data.pendingBrutoLots})</button>` : ''}${data.capacity ? '<button class="secondary" id="board-capacity">Capacidade por etapa</button>' : ''}<button class="secondary" id="board-new-bruto">Nova OP de bruto</button><button class="secondary" id="board-reset">Cancelar OPs do sistema</button><button class="secondary" id="board-refresh">Atualizar</button>`;
  $('board-reset').onclick = () => renderProductionReset();
  $('board-refresh').onclick = () => render();
  if (data.capacity) $('board-capacity').onclick = () => openCapacityModal(data.capacity, data.stages.map(stage => stage.name));
  $('board-new-bruto').onclick = () => openBrutoOrderModal().catch(error => notify(error.message, true));
  if ($('board-import')) $('board-import').onclick = () => renderProductionImport();
  if ($('board-convert')) $('board-convert').onclick = () => renderBrutoConversion();

  const stopped = data.capacity?.stop?.to >= data.generatedAt.slice(0, 10) ? data.capacity.stop : null;
  let kind = '', term = '';
  const working = data.stages.filter(stage => stage.stage < 9);
  const helicePieces = working.flatMap(stage => stage.cards).filter(card => card.kind === 'helice').reduce((sum, card) => sum + card.pieces, 0);
  const brutoPieces = working.flatMap(stage => stage.cards).filter(card => card.kind === 'bruto' || card.kind === 'bruto_lot').reduce((sum, card) => sum + card.pieces, 0);
  const shortage = working.flatMap(stage => stage.cards).filter(card => card.kind === 'helice' && boardUrgency(card, data.heliceTargetMonths).key === 'missing');
  const generated = new Intl.DateTimeFormat('pt-BR', { timeZone: 'America/Sao_Paulo', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }).format(new Date(data.generatedAt));
  const origin = data.initialImport
    ? `Carga inicial: ${escapeHtml(data.initialImport.fileName)} por ${escapeHtml(data.initialImport.importedBy)} em ${escapeHtml(new Date(data.initialImport.importedAt).toLocaleDateString('pt-BR'))}.`
    : 'Nenhuma carga inicial feita. Use Importar planilha inicial para trazer os lotes em produção.';

  host.innerHTML = `<section class="pb-summary" aria-label="Resumo da produção">
      <div class="stock-stat"><small>Hélices em produção</small><strong>${boardPieces(helicePieces)} pç</strong></div>
      <div class="stock-stat"><small>Brutos (coquilhas) em produção</small><strong>${boardPieces(brutoPieces)} pç</strong></div>
      <div class="stock-stat"><small>Lotes de hélices em falta</small><strong>${shortage.length}</strong></div>
    </section>
    <section class="query-toolbar pb-toolbar pb-traffic"><div class="query-top">
      <label>Buscar<input id="pb-search" type="search" placeholder="SKU, descrição ou OP" autocomplete="off"></label>
      <label>Mostrar<select id="pb-kind"><option value="">Hélices e brutos</option><option value="helice">Somente hélices</option><option value="bruto">Somente brutos</option></select></label>
      <span id="pb-count" role="status" aria-live="polite"></span>
    </div>
    <p class="pb-legend"><span><span class="pb-dot pb-danger"></span>Vendido acima do estoque</span><span><span class="pb-dot pb-warn"></span>Abaixo de ${boardMeta(data.heliceTargetMonths)} em estoque</span><span><span class="pb-dot pb-calm"></span>${boardMeta(data.heliceTargetMonths)} ou mais</span><span>· Brutos: vermelho se falta ou sobra menos de 1 mês depois das hélices; laranja abaixo de ${boardMeta(data.bruteTargetMonths)}</span><span class="pb-eta-legend">· Entra / Bruto pronto = data prevista${infoIcon(forecastTip, 'Data prevista')}</span>${stopped ? `<span>· Produção parada de ${forecastDay(stopped.from)} a ${forecastDay(stopped.to)}</span>` : ''}<span>· Número no cartão = posição na fila da etapa · atualizado ${escapeHtml(generated)}</span></p>
    <p class="pb-origin">${origin}${data.initialImport?.unmatched?.length ? ` ${data.initialImport.unmatched.length} lotes da planilha ficaram fora por SKU não cadastrado.` : ''}</p>
    </section>
    ${data.unmapped.length ? `<p class="card pb-warning">${data.unmapped.length} OP(s) com etapa fora das 9 etapas padrão não aparecem no quadro: ${data.unmapped.map(order => escapeHtml(order.number)).join(', ')}.</p>` : ''}
    <div class="pb-board" id="pb-board" role="region" aria-label="Quadro de etapas; role horizontalmente para ver todas" tabindex="0"></div>`;

  const paint = () => {
    const needle = term.trim().toLocaleLowerCase('pt-BR');
    let shown = 0;
    $('pb-board').innerHTML = data.stages.map(stage => {
      const cards = stage.cards.filter(card => (!kind || (kind === 'bruto' ? isBrutoCard(card) : card.kind === kind)) &&
        (!needle || [card.sku, card.description, card.number].some(value => String(value ?? '').toLocaleLowerCase('pt-BR').includes(needle))));
      shown += cards.length;
      const pieces = cards.reduce((sum, card) => sum + card.pieces, 0);
      const planned = cards.filter(card => card.flow), send = planned.reduce((sum, card) => sum + card.flow.send, 0), hold = planned.reduce((sum, card) => sum + card.flow.hold, 0);
      return `<section class="pb-column" aria-label="Etapa ${stage.stage}: ${escapeHtml(stage.name)}">
        <div class="pb-col-head"><span class="pb-stage">${stage.stage}</span><div><h3>${escapeHtml(stage.name)}</h3>
        <small>${cards.length} lote${cards.length === 1 ? '' : 's'} · ${boardPieces(pieces)} pç${stage.stage === 9 ? ` · últimos ${data.completedVisibleDays} dias` : ''}</small>${flowNext[stage.stage] && data.flowRule ? `<small class="pb-flow-total">${flowNext[stage.stage]}: enviar ${boardPieces(send)} · segurar ${boardPieces(hold)}${infoIcon(flowRuleTip(stage.stage, data.flowRule, data.productionMonths), 'Regra de envio para a ' + flowNext[stage.stage])}</small>` : ''}</div></div>
        <div class="pb-cards">${cards.map(card => boardCard(card, data.heliceTargetMonths)).join('') || '<p class="pb-empty">Sem lotes</p>'}</div>
      </section>`;
    }).join('');
    $('pb-count').textContent = `${shown} lote${shown === 1 ? '' : 's'}`;
    host.querySelectorAll('[data-board-order]').forEach(button => {
      button.onclick = () => navigateErpPage(button.dataset.boardPage, button.dataset.boardOrder);
    });
  };
  $('pb-search').oninput = event => { term = event.target.value; paint(); };
  $('pb-kind').onchange = event => { kind = event.target.value; paint(); };
  paint();
}

function renderProductionImport() {
  const host = $('content');
  $('page-actions').innerHTML = '<button class="secondary" id="pb-back">Voltar ao quadro</button>';
  $('pb-back').onclick = () => render();
  host.innerHTML = `<section class="sync-shell"><div class="sync-intro"><span class="badge">Planilha PCP</span><span class="sync-step">1. Arquivo · 2. Conferência · 3. Confirmação</span></div>
    <div class="card sync-upload"><label class="sync-drop"><span class="sync-upload-icon" aria-hidden="true">↑</span><strong>Selecione a planilha de PCP</strong>
    <span>Arquivo .xlsm ou .xlsx com a aba "prod-comp helices" · até 15 MB</span><input id="pb-file" type="file" accept=".xlsm,.xlsx"><span class="secondary sync-choose">Selecionar planilha</span></label>
    <p class="sync-rule">Carga única: cada lote em produção vira uma OP na etapa em que está. Não dá baixa de bruto nem altera estoque físico. Depois da carga, as etapas são apontadas no sistema.</p></div>
    <p id="pb-status" role="status" aria-live="polite"></p><div id="pb-preview"></div></section>`;
  const input = $('pb-file'), status = $('pb-status'), panel = $('pb-preview');
  let busy = false;
  input.onchange = async () => {
    const file = input.files[0];
    if (!file || busy) return;
    busy = true; panel.innerHTML = ''; status.textContent = 'Lendo planilha e conferindo os cadastros…';
    try {
      if (file.size > 15000000) throw new Error('O arquivo excede 15 MB.');
      const fileBase64 = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result).split(',')[1]);
        reader.onerror = () => reject(new Error('Não foi possível ler o arquivo.'));
        reader.readAsDataURL(file);
      });
      const payload = { fileBase64, fileName: file.name };
      const result = await request('/api/catalog/board/helices/import/preview', { method: 'POST', body: JSON.stringify(payload) });
      if (!host.contains(panel)) return;
      showProductionImport(result, payload);
      status.textContent = 'Conferência pronta. Nada foi gravado.';
    } catch (error) { status.textContent = error.message; }
    finally { busy = false; input.value = ''; }
  };
}

function showProductionImport(result, payload, done = false) {
  const panel = $('pb-preview'), status = $('pb-status'), totals = result.totals;
  const blocked = result.previousImport && !result.previousImport.sameFile;
  panel.innerHTML = `<div class="sync-review-head"><div><h3>${done ? 'Carga concluída' : 'Confira antes de confirmar'}</h3><p>${escapeHtml(result.fileName)} · aba ${escapeHtml(result.sheetName)}</p></div>
      <span class="badge ${done ? 'ok' : 'warn'}">${done ? 'OPs criadas' : 'Aguardando confirmação'}</span></div>
    ${blocked ? `<p class="card pb-warning">A carga inicial já foi feita com ${escapeHtml(result.previousImport.fileName)}. Uma nova carga não é permitida.</p>` : ''}
    <div class="sync-metrics">
      <div class="card sync-metric"><small>Lotes de hélice → OPs</small><strong>${totals.helices}</strong><span>${boardPieces(totals.helicePieces)} pç</span></div>
      <div class="card sync-metric"><small>Lotes de bruto (coquilhas)</small><strong>${totals.brutos}</strong><span>${boardPieces(totals.brutoPieces)} pç</span></div>
      <div class="card sync-metric"><small>SKU não cadastrado</small><strong>${totals.unmatched}</strong></div>
      <div class="card sync-metric"><small>Finalizados ou ignorados</small><strong>${totals.finished + totals.skipped}</strong></div>
    </div>
    <div class="card table-wrap"><table><thead><tr><th>Etapa</th><th class="stock-number">Lotes</th><th class="stock-number">Peças</th></tr></thead><tbody>
      ${result.byStage.map(row => `<tr><td>${row.stage} · ${escapeHtml(row.name)}</td><td class="stock-number">${row.lots}</td><td class="stock-number">${boardPieces(row.pieces)}</td></tr>`).join('')}
    </tbody></table></div>
    ${result.unmatched.length ? `<details class="card sync-group" open><summary><span>Não serão importados: SKU sem cadastro de hélice usinada ativa</span><span class="badge">${result.unmatched.length}</span></summary>
      <div class="table-wrap"><table><thead><tr><th>Linha</th><th>SKU</th><th>Descrição</th><th>Etapa</th><th class="stock-number">Peças</th></tr></thead><tbody>
      ${result.unmatched.map(row => `<tr><td>${row.row}</td><td>${escapeHtml(row.sku)}</td><td>${escapeHtml(row.description)}</td><td>${row.stage}</td><td class="stock-number">${boardPieces(row.quantity)}</td></tr>`).join('')}
      </tbody></table></div></details>` : ''}
    ${result.skipped.length ? `<details class="card sync-group"><summary><span>Linhas ignoradas</span><span class="badge">${result.skipped.length}</span></summary><ul>${result.skipped.map(row => `<li>Linha ${row.row}: ${escapeHtml(row.description)} — ${escapeHtml(row.reason)}</li>`).join('')}</ul></details>` : ''}
    <div class="sync-actions">${done ? '<button id="pb-open-board">Abrir quadro</button>' : blocked ? '' : '<button class="secondary" id="pb-cancel">Cancelar</button><button id="pb-confirm">Confirmar carga</button>'}</div>`;
  if (done) { $('pb-open-board').onclick = () => render(); return; }
  if (blocked) return;
  $('pb-cancel').onclick = () => { panel.innerHTML = ''; status.textContent = 'Carga cancelada. Nada foi gravado.'; };
  $('pb-confirm').onclick = async () => {
    const button = $('pb-confirm');
    if (button.disabled) return;
    button.disabled = true; status.textContent = 'Criando OPs…';
    try {
      const saved = await request('/api/catalog/board/helices/import', { method: 'POST', body: JSON.stringify({ ...payload, expectedPlan: result.planToken }) });
      showProductionImport(saved, payload, true);
      status.textContent = saved.idempotent ? 'Esta planilha já tinha sido carregada; nada foi duplicado.' : 'Carga concluída.';
    } catch (error) { status.textContent = error.message; button.disabled = false; }
  };
}

const boardRequestId = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('');

// Nova OP de bruto (coquilha): começa em Produzindo fundido; ao concluir o polimento, as aprovadas entram no estoque do bruto.
async function openBrutoOrderModal(preset = {}) {
  const { items, seenAt: loadedAt } = await request('/api/catalog/board/brutos/products');
  // Aberta por uma sugestão: vale o momento em que a sugestão foi calculada.
  const seenAt = preset.seenAt ?? loadedAt;
  const requestId = boardRequestId();
  const ready = items.filter(item => !item.issue);
  if (preset.productId && !ready.some(item => item.id === preset.productId)) {
    // O bruto sugerido não pode receber OP: nunca selecionar outro bruto em seu lugar.
    const item = items.find(entry => entry.id === preset.productId);
    throw new Error(item?.issue || 'O bruto sugerido não está disponível para OP. Confira o cadastro antes de abrir.');
  }
  const options = items.map(item => `<option value="${escapeHtml(item.id)}" ${item.issue ? 'disabled' : ''}>${escapeHtml(item.primary_sku)} — ${escapeHtml(item.description)} · estoque ${item.physical_quantity == null ? 'não informado' : boardPieces(item.physical_quantity)}${item.issue ? ' (estoque pelo Tiny)' : ''}</option>`).join('');
  openModal('Nova OP de bruto', 'BRUTOS', items.length ? `<div class="grid">
      <label class="wide">Bruto<select name="productId" required>${options}</select></label>
      <label>Quantidade de peças<input name="quantity" type="number" min="1" max="1000000000" step="1" required></label>
    </div>
    <p class="analysis-hint">A OP começa em Produzindo fundido e segue para Polimento. Ao apontar o polimento, as peças aprovadas entram no estoque físico do bruto. Nenhum insumo é baixado na abertura.</p>
    ${ready.length < items.length ? '<p class="analysis-hint">Brutos com estoque controlado pelo Tiny ficam indisponíveis até serem configurados para controle interno no cadastro.</p>' : ''}`
    : '<p>Nenhum produto do tipo Hélice bruta cadastrado. Cadastre o bruto em Cadastros → Produtos.</p>', async form => {
    const quantity = Number(form.get('quantity'));
    if (!form.get('productId')) throw new Error('Selecione um bruto disponível.');
    if (!Number.isSafeInteger(quantity) || quantity <= 0) throw new Error('Informe uma quantidade inteira maior que zero.');
    await request('/api/catalog/board/brutos/orders', { method: 'POST', body: JSON.stringify({ productId: form.get('productId'), quantity, requestId, seenAt }) });
  });
  const select = document.querySelector('#modal-body select[name="productId"]');
  const presetReady = ready.some(item => item.id === preset.productId);
  if (select && !ready.length) select.value = '';
  else if (select) select.value = presetReady ? preset.productId : ready[0].id;
  const quantity = document.querySelector('#modal-body input[name="quantity"]');
  if (quantity && preset.quantity > 0) quantity.value = preset.quantity;
}

function renderBrutoConversion() {
  const host = $('content');
  $('page-actions').innerHTML = '<button class="secondary" id="pb-back">Voltar</button>';
  $('pb-back').onclick = () => render();
  host.innerHTML = '<section class="sync-shell"><p id="pb-status" role="status" aria-live="polite">Conferindo lotes de bruto…</p><div id="pb-preview"></div></section>';
  const status = $('pb-status'), panel = $('pb-preview');
  const table = (rows, extra) => `<div class="table-wrap"><table><thead><tr><th>Lote</th><th>Código na planilha</th><th>Etapa</th><th class="stock-number">Peças</th>${extra ? `<th>${extra[0]}</th>` : ''}</tr></thead><tbody>
    ${rows.map(row => `<tr><td>${escapeHtml(row.number)}</td><td>${escapeHtml(row.code)}</td><td>${row.stage}</td><td class="stock-number">${boardPieces(row.quantity)}</td>${extra ? `<td>${escapeHtml(extra[1](row))}</td>` : ''}</tr>`).join('')}</tbody></table></div>`;
  const show = (result, done = false) => {
    panel.innerHTML = `<div class="sync-review-head"><div><h3>${done ? 'OPs de bruto geradas' : 'Lotes de bruto da carga inicial'}</h3>
      <p>Cada lote vira uma OP de bruto na etapa em que está. Ao apontar o polimento, as peças aprovadas entram no estoque do bruto.</p></div>
      <span class="badge ${done ? 'ok' : 'warn'}">${done ? 'Concluído' : 'Aguardando confirmação'}</span></div>
      <div class="sync-metrics">
        <div class="card sync-metric"><small>${done ? 'OPs criadas' : 'Prontos para gerar OP'}</small><strong>${result.totals.convert}</strong><span>${boardPieces(result.totals.pieces)} pç</span></div>
        <div class="card sync-metric"><small>Bloqueados</small><strong>${result.totals.blocked}</strong></div>
        <div class="card sync-metric"><small>Sem cadastro de bruto</small><strong>${result.totals.unmatched}</strong></div>
      </div>
      ${done && result.orders?.length ? `<details class="card sync-group" open><summary><span>OPs criadas</span><span class="badge">${result.orders.length}</span></summary><ul>${result.orders.map(order => `<li>${escapeHtml(order.number)} · ${escapeHtml(order.sku)} · ${boardPieces(order.quantity)} pç</li>`).join('')}</ul></details>` : ''}
      ${!done && result.convert.length ? `<details class="card sync-group" open><summary><span>Prontos para gerar OP</span><span class="badge">${result.convert.length}</span></summary>${table(result.convert, ['Bruto cadastrado', row => row.sku])}</details>` : ''}
      ${result.blocked.length ? `<details class="card sync-group" open><summary><span>Bloqueados</span><span class="badge">${result.blocked.length}</span></summary>${table(result.blocked, ['Motivo', row => row.reason])}</details>` : ''}
      ${result.unmatched.length ? `<details class="card sync-group" open><summary><span>Sem cadastro: crie o produto do tipo Hélice bruta com SKU (ou alias) igual ao código</span><span class="badge">${result.unmatched.length}</span></summary>${table(result.unmatched)}</details>` : ''}
      <div class="sync-actions">${done ? '<button id="pb-open-board">Abrir quadro</button>' : `<button class="secondary" id="pb-cancel">Cancelar</button>${result.convert.length ? `<button id="pb-confirm">Gerar ${result.convert.length} OPs de bruto</button>` : ''}`}</div>`;
    if (done) { $('pb-open-board').onclick = () => render(); return; }
    $('pb-cancel').onclick = () => render();
    if (!$('pb-confirm')) return;
    $('pb-confirm').onclick = async () => {
      const button = $('pb-confirm');
      if (button.disabled) return;
      button.disabled = true; status.textContent = 'Gerando OPs…';
      try {
        const saved = await request('/api/catalog/board/brutos/convert', { method: 'POST', body: JSON.stringify({ expectedPlan: result.planToken }) });
        show(saved, true); status.textContent = '';
      } catch (error) {
        status.textContent = error.message;
        if (error.status === 409) { button.textContent = 'Conferir novamente'; button.disabled = false; button.onclick = () => renderBrutoConversion(); }
        else button.disabled = false;
      }
    };
  };
  request('/api/catalog/board/brutos/convert/preview', { method: 'POST', body: '{}' })
    .then(result => { if (host.contains(panel)) { status.textContent = 'Conferência pronta. Nada foi gravado.'; show(result); } })
    .catch(error => { status.textContent = error.message; });
}

// Cancela as OPs abertas na tela (mantém as da planilha) e zera o saldo físico dos brutos controlados pelo ERP.
function renderProductionReset() {
  const host = $('content');
  $('page-actions').innerHTML = '<button class="secondary" id="pb-back">Voltar</button>';
  $('pb-back').onclick = () => render();
  host.innerHTML = '<section class="sync-shell"><p id="pb-status" role="status" aria-live="polite">Conferindo OPs e saldos…</p><div id="pb-preview"></div></section>';
  const status = $('pb-status'), panel = $('pb-preview');
  const statuses = { open: 'Em aberto', waiting: 'Em espera', completed: 'Encerrada' };
  const show = (result, done = false) => {
    const nothing = !result.orders.length && !result.zero.length;
    panel.innerHTML = `<div class="sync-review-head"><div><h3>${done ? 'Concluído' : 'Cancelar OPs de hélice e bruto abertas no sistema e zerar saldo dos brutos'}</h3>
      <p>As OPs de bucha, as vindas da carga da planilha e as geradas dos lotes de bruto não são alteradas. As canceladas saem das telas e das contas, e ficam registradas na auditoria.</p></div>
      <span class="badge ${done ? 'ok' : 'warn'}">${done ? 'Gravado' : 'Nada gravado ainda'}</span></div>
      <div class="sync-metrics">
        <div class="card sync-metric"><small>${done ? 'OPs canceladas' : 'OPs a cancelar'}</small><strong>${result.orders.length}</strong></div>
        <div class="card sync-metric"><small>${done ? 'Brutos zerados' : 'Saldos de bruto a zerar'}</small><strong>${result.zero.length}</strong><span>${boardPieces(result.zero.reduce((sum, row) => sum + row.physical_quantity, 0))} pç</span></div>
        <div class="card sync-metric"><small>Saldos mantidos (Tiny)</small><strong>${result.kept.length}</strong></div>
      </div>
      ${result.orders.length ? `<details class="card sync-group" open><summary><span>OPs abertas no sistema</span><span class="badge">${result.orders.length}</span></summary><div class="table-wrap"><table><thead><tr><th>OP</th><th>Tipo</th><th>SKU</th><th>Situação</th><th class="stock-number">Peças</th><th>Aberta por</th></tr></thead><tbody>
        ${result.orders.map(row => `<tr><td>${escapeHtml(row.number)}</td><td>${row.kind === 'bruto' ? 'Bruto' : 'Hélice'}</td><td>${escapeHtml(row.sku)}</td><td>${statuses[row.status] ?? escapeHtml(row.status)}</td><td class="stock-number">${boardPieces(row.pieces)}</td><td>${escapeHtml(row.created_by ?? '')} · ${escapeHtml(new Date(row.created_at).toLocaleDateString('pt-BR'))}</td></tr>`).join('')}</tbody></table></div></details>` : ''}
      ${result.zero.length ? `<details class="card sync-group" open><summary><span>Saldo físico de bruto que vai a zero</span><span class="badge">${result.zero.length}</span></summary><div class="table-wrap"><table><thead><tr><th>Bruto</th><th class="stock-number">Saldo atual</th><th class="stock-number">Depois</th></tr></thead><tbody>
        ${result.zero.map(row => `<tr><td>${escapeHtml(row.sku)}</td><td class="stock-number">${boardPieces(row.physical_quantity)}</td><td class="stock-number">0</td></tr>`).join('')}</tbody></table></div></details>` : ''}
      ${result.kept.length ? `<details class="card sync-group"><summary><span>Saldos mantidos</span><span class="badge">${result.kept.length}</span></summary><ul>${result.kept.map(row => `<li>${escapeHtml(row.sku)} · ${boardPieces(row.physical_quantity)} pç · ${escapeHtml(row.reason)}</li>`).join('')}</ul></details>` : ''}
      ${done || nothing ? `<p>${nothing && !done ? 'Não há OPs abertas no sistema nem saldo de bruto para zerar.' : ''}</p><div class="sync-actions"><button id="pb-open-board">Voltar</button></div>` : `
      <div class="card op-panel"><label>Motivo (opcional)<input id="pb-reason" maxlength="300" value="Manter a produção conforme a planilha."></label>
      <label>Para confirmar, digite CANCELAR<input id="pb-typed" autocomplete="off"></label></div>
      <div class="sync-actions"><button class="secondary" id="pb-cancel">Voltar sem alterar</button><button id="pb-confirm">Cancelar ${result.orders.length} OPs e zerar ${result.zero.length} saldos</button></div>`}`;
    if (done || nothing) { $('pb-open-board').onclick = () => render(); return; }
    $('pb-cancel').onclick = () => render();
    $('pb-confirm').onclick = async () => {
      if ($('pb-typed').value.trim().toUpperCase() !== 'CANCELAR') { status.textContent = 'Digite CANCELAR para confirmar.'; $('pb-typed').focus(); return; }
      const button = $('pb-confirm');
      if (button.disabled) return;
      button.disabled = true; status.textContent = 'Gravando…';
      try {
        const saved = await request('/api/catalog/board/reset', { method: 'POST', body: JSON.stringify({ expectedPlan: result.planToken, reason: $('pb-reason').value }) });
        show(saved, true); status.textContent = '';
      } catch (error) {
        status.textContent = error.message;
        if (error.status === 409) { button.textContent = 'Conferir novamente'; button.disabled = false; button.onclick = () => renderProductionReset(); }
        else button.disabled = false;
      }
    };
  };
  request('/api/catalog/board/reset/preview', { method: 'POST', body: '{}' })
    .then(result => { if (host.contains(panel)) { status.textContent = 'Conferência pronta. Nada foi gravado.'; show(result); } })
    .catch(error => { status.textContent = error.message; });
}
