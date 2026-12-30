"use strict";
// Atualizar PCP: estoque do Tiny e peças vendidas, sempre as duas planilhas juntas.
// O servidor reconhece cada arquivo pelas colunas, confere e só grava depois da confirmação.

const pcpNumber = value => value === null || value === undefined ? '—' : Number(value).toLocaleString('pt-BR', { maximumFractionDigits: 2 });
const pcpDateTime = value => new Intl.DateTimeFormat('pt-BR', { timeZone: 'America/Sao_Paulo', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }).format(new Date(value)).replace(',', '');
// O Tiny põe a data da exportação no nome: necessidade-compra_22-12-2026-17-14-04.xlsx. Mesma leitura do servidor (exportedAt).
function pcpExportedAt(name) {
  const match = /(?:^|\D)(\d{2})-(\d{2})-(\d{4})-(\d{2})-(\d{2})-(\d{2})(?!\d)/.exec(String(name ?? ''));
  const at = match && new Date(`${match[3]}-${match[2]}-${match[1]}T${match[4]}:${match[5]}:${match[6]}-03:00`);
  return at && !Number.isNaN(at.getTime()) && at <= new Date() ? at.toISOString() : null;
}
const pcpDay = value => pcpDateTime(value).slice(0, 10);
const pcpLocalInput = value => new Date(value).toLocaleString('sv-SE', { timeZone: 'America/Sao_Paulo' }).slice(0, 16).replace(' ', 'T');
// De quando é o saldo; o envio pode ter sido depois.
const pcpPosition = entry => entry.position ? `posição de ${pcpDateTime(entry.position)}, enviada em ${pcpDateTime(entry.updatedAt)}` : `enviada em ${pcpDateTime(entry.updatedAt)}`;
const pcpBalance = item => item.current === null || item.metrics?.expected_outgoing_quantity == null ? null : Number(item.current) - Number(item.metrics.expected_outgoing_quantity);
const pcpHash = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('');

function openPcpUpdate() {
  document.querySelectorAll('nav button[data-page]').forEach(button => button.classList.toggle('active', button.dataset.page === 'sync'));
  document.querySelectorAll('.nav-category').forEach(category => {
    const open = category.getAttribute('aria-controls') === 'nav-estoque';
    category.setAttribute('aria-expanded', String(open));
    $(category.getAttribute('aria-controls')).hidden = !open;
  });
  render();
}

const pcpInternal = result => result.internal ? ` ${pcpNumber(result.internal)} ${result.internal === 1 ? 'material de consumo mantém' : 'materiais de consumo mantêm'} o saldo do sistema.` : '';
const pcpAverages = result => result.supplyAverages ? `Média mensal de ${pcpNumber(result.supplyAverages)} suprimentos incluída.` : 'Esta planilha veio sem média mensal: os suprimentos seguem com a última média.';

function pcpGroups(result) {
  const changes = result.changes ?? [], sold = item => Number(item.metrics?.expected_outgoing_quantity ?? 0);
  const byBalance = (a, b) => (pcpBalance(a) ?? Infinity) - (pcpBalance(b) ?? Infinity) || a.sku.localeCompare(b.sku, 'pt-BR');
  return {
    sold: changes.filter(item => sold(item) > 0).sort(byBalance),
    released: changes.filter(item => sold(item) === 0 && Number(item.previousMetrics?.expected_outgoing_quantity ?? 0) > 0),
    missing: changes.filter(item => item.itemType === 'Hélice usinada' && pcpBalance(item) < 0),
    pieces: changes.reduce((sum, item) => sum + sold(item), 0)
  };
}

function pcpChangesTable(rows) {
  const arrow = (before, after) => `${pcpNumber(before)} → <strong>${pcpNumber(after)}</strong>`;
  return `<table class="pcp-table"><thead><tr><th>Produto</th><th class="stock-number">Estoque físico</th><th class="stock-number">Vendido</th><th class="stock-number">Livre</th></tr></thead><tbody>${rows.map(item => {
    const balance = pcpBalance(item);
    return `<tr><td><strong>${escapeHtml(item.sku)}</strong><small>${escapeHtml(item.description ?? '')}</small></td>
      <td class="stock-number">${arrow(item.previous, item.current)}</td>
      <td class="stock-number">${arrow(item.previousMetrics?.expected_outgoing_quantity, item.metrics?.expected_outgoing_quantity)}</td>
      <td class="stock-number ${balance < 0 ? 'pcp-short' : ''}">${pcpNumber(balance)}</td></tr>`;
  }).join('')}</tbody></table>`;
}
const pcpListTable = rows => `<table class="pcp-table"><thead><tr><th>Produto</th><th class="stock-number">Vendido</th><th>Motivo</th></tr></thead><tbody>${rows.map(item => `<tr><td><strong>${escapeHtml(item.sku || 'Sem SKU')}</strong><small>${escapeHtml(item.description ?? '')}</small></td><td class="stock-number">${pcpNumber(item.quantity)}</td><td>${escapeHtml(item.reason ?? '')}</td></tr>`).join('')}</tbody></table>`;

// Conferência única: só aparece o que precisa de resposta. O servidor recusa a gravação sem elas.
const pcpCheck = (id, label) => `<label class="check"><input type="checkbox" data-pcp-check id="${id}"> ${label}</label>`;
// Nome sem data: a hora sugerida é a do arquivo no computador.
function pcpTimeMarkup(file, kind) {
  return `<div class="pcp-check"><strong>O nome da planilha de ${kind === 'stock' ? 'estoque' : 'vendidos'} não traz a data da exportação.</strong>
    <p>Peças prontas depois dessa hora continuam contando. Sugerida: a data do arquivo no computador.</p>
    <div class="pcp-time"><label>Exportada em<input type="datetime-local" data-pcp-time="${kind}" value="${pcpLocalInput(file.exportedAt)}"></label>${pcpCheck('pcp-time-' + kind, 'Está certo')}</div></div>`;
}
function pcpOlderMarkup({ stock, sales }) {
  const list = stock ? stock.skus.map(escapeHtml).join(', ') + (stock.count > stock.skus.length ? ' e mais ' + (stock.count - stock.skus.length) : '') : '';
  return `<div class="pcp-check"><strong>Planilha mais antiga que a já gravada.</strong>
    ${stock ? `<p>O estoque é de ${pcpDateTime(stock.position)}, mas o sistema já tem saldo de ${pcpDateTime(stock.until)} em ${pcpNumber(stock.count)} ${stock.count === 1 ? 'item' : 'itens'} (${list}). Gravar volta esses saldos no tempo e desfaz inventário feito depois.</p>` : ''}
    ${sales ? `<p>Os vendidos são de ${pcpDateTime(sales.position)}, e a última planilha gravada é de ${pcpDateTime(sales.until)}.</p>` : ''}
    ${pcpCheck('pcp-older-ok', 'Quero gravar a planilha mais antiga')}</div>`;
}
function pcpPostingMarkup(rows) {
  const option = (row, value, label) => `<label><input type="radio" name="posted:${escapeHtml(row.key)}" value="${value}"> ${label}</label>`;
  return `<div class="pcp-check"><strong>${rows.length === 1 ? 'Esta peça já foi lançada' : 'Estas peças já foram lançadas'} no Tiny?</strong>
    <p>Ficaram prontas ou chegaram antes da exportação. O que ainda não foi lançado continua contando no estoque livre até a próxima planilha.</p>
    ${rows.length > 1 ? '<div class="pcp-all"><button type="button" class="secondary" data-pcp-posted="yes">Todas lançadas</button><button type="button" class="secondary" data-pcp-posted="no">Nenhuma lançada</button></div>' : ''}
    <div class="table-wrap"><table class="pcp-table"><thead><tr><th>Produto</th><th>Origem</th><th class="stock-number">Quantidade</th><th>Já está no Tiny?</th></tr></thead><tbody>${rows.map(row => `<tr><td><strong>${escapeHtml(row.sku)}</strong><small>${escapeHtml(row.description ?? '')}</small></td>
      <td>${escapeHtml(row.source)}<small>${pcpDateTime(row.at)}</small></td><td class="stock-number">${pcpNumber(row.quantity)}</td>
      <td><span class="pcp-posted" role="radiogroup" aria-label="${escapeHtml(row.sku)} já está no Tiny?">${option(row, 'yes', 'Sim')}${option(row, 'no', 'Não')}</span></td></tr>`).join('')}</tbody></table></div></div>`;
}
function pcpChecksMarkup(result, files) {
  const checks = [...['stock', 'sales'].filter(kind => files[kind].exportedAt).map(kind => pcpTimeMarkup(files[kind], kind)),
    result.older ? pcpOlderMarkup(result.older) : '', result.posting?.length ? pcpPostingMarkup(result.posting) : '', result.salesDrop ? pcpDropMarkup(result.salesDrop) : ''].filter(Boolean);
  return checks.length ? `<section class="card pb-warning pcp-checks" role="alert"><h4>${checks.length === 1 ? 'Falta 1 conferência' : `Faltam ${checks.length} conferências`} antes de gravar</h4>${checks.join('')}</section>` : '';
}
// Vendido que some sem o estoque baixar (server/sales-drop.js): pede uma confirmação a mais.
function pcpDropMarkup(drop) {
  const hidden = drop.items.filter(item => item.hides_shortage).length, count = (value, one, many) => pcpNumber(value) + ' ' + (value === 1 ? one : many);
  return `<div class="pcp-check pcp-drop"><strong>${drop.incomplete === false ? 'Falta que some sem o estoque subir.' : 'A planilha de vendidos parece incompleta.'}</strong>
    <p>Na última atualização havia ${count(drop.previous_pieces, 'peça vendida', 'peças vendidas')} em ${count(drop.previous_items, 'item', 'itens')}. Agora ${count(drop.lost_pieces, 'peça some', 'peças somem')} sem o estoque baixar${drop.zeroed ? `, e ${count(drop.zeroed, 'item volta', 'itens voltam')} a zero` : ''}.${hidden ? ` ${count(hidden, 'item deixa', 'itens deixam')} de aparecer em falta.` : ''}</p>
    <details${drop.items.length <= 8 ? ' open' : ''}><summary>Ver itens (${drop.items.length})</summary><div class="table-wrap"><table class="pcp-table"><thead><tr><th>Produto</th><th class="stock-number">Vendido antes</th><th class="stock-number">Vendido agora</th></tr></thead><tbody>${drop.items.map(item => `<tr><td><strong>${escapeHtml(item.sku)}</strong>${item.hides_shortage ? ' <span class="pcp-short">estava em falta</span>' : ''}<small>${escapeHtml(item.description ?? '')}</small></td><td class="stock-number">${pcpNumber(item.sold)}</td><td class="stock-number">${pcpNumber(item.now)}</td></tr>`).join('')}</tbody></table></div></details>
    ${pcpCheck('pcp-drop-ok', 'Conferi: a planilha de vendidos está completa')}</div>`;
}

function pcpReviewMarkup(result, done) {
  const groups = pcpGroups(result);
  const unknownSales = (result.unknownSales ?? []).map(item => ({ ...item, reason: item.sku ? 'SKU sem cadastro no sistema' : 'Linha sem SKU na planilha' }));
  const ignored = [...(result.ignoredSales ?? []), ...unknownSales];
  const plain = rows => rows.map(item => typeof item === 'string' ? { sku: item } : item);
  const sections = [
    ['Itens com peças vendidas', groups.sold, pcpChangesTable, true],
    ['Vendido que volta a zero (não está mais na planilha)', groups.released, pcpChangesTable],
    ['Todos os itens atualizados', result.changes ?? [], pcpChangesTable],
    ['Vendidos que não entram na conta', ignored, pcpListTable, ignored.length > 0 && ignored.length <= 12],
    ['Cadastrados sem linha na planilha do Tiny (mantêm o físico anterior)', plain(result.missingStock ?? []), pcpListTable],
    ['Inativos ou sem permissão no cadastro', plain([...(result.inactiveItems ?? []), ...(result.disabledItems ?? [])]), pcpListTable],
    ['Na planilha do Tiny, sem cadastro no sistema', plain(result.unknown ?? []), pcpListTable]
  ].filter(([, rows]) => rows.length);
  const metric = (label, value, tone = '') => `<div class="card sync-metric"><small>${label}</small><strong class="${tone}">${pcpNumber(value)}</strong></div>`;
  return `<div class="sync-review-head"><div><h3>${done ? 'PCP atualizado' : 'Confira antes de confirmar'}</h3><p>${escapeHtml(result.fileName)} + ${escapeHtml(result.salesFileName)}</p></div><span class="badge ${done ? 'ok' : 'warn'}">${done ? 'Estoque e vendidos gravados' : 'Nada foi gravado ainda'}</span></div>
    <div class="sync-metrics">${metric('Itens atualizados', result.updated)}${metric(`Peças vendidas em ${groups.sold.length} ${groups.sold.length === 1 ? 'item' : 'itens'}`, groups.pieces)}${metric('Hélices em falta', groups.missing.length, groups.missing.length ? 'pcp-short' : '')}${metric('Vendidos fora da conta', ignored.length, ignored.length ? 'pcp-warn' : '')}</div>
    <div class="card sync-groups">${sections.map(([label, rows, table, open]) => `<details class="sync-group" ${open ? 'open' : ''}><summary><span>${label}</span><span class="badge">${rows.length}</span></summary><div class="sync-group-body">${table(rows)}</div></details>`).join('')}</div>`;
}

async function renderStockSync() {
  const host = $('content');
  const slots = [
    { key: 'stock', title: 'Estoque do Tiny', hint: 'Necessidade de compra · estoque de todos os itens e a média dos suprimentos, se vier preenchida' },
    { key: 'sales', title: 'Peças vendidas', hint: 'Relatório de vendas · SKU e quantidade; item que não estiver nela fica com zero vendido' }
  ];
  host.innerHTML = `<section class="sync-shell"><div id="tiny-last-update" class="sync-last-update" role="status">Consultando última atualização…</div>
    <div class="pcp-slots">${slots.map((slot, index) => `<div class="card sync-upload"><label class="sync-drop" data-pcp-slot="${slot.key}"><span class="sync-upload-icon" aria-hidden="true">${index + 1}</span><strong>${slot.title}</strong><span data-pcp-name>${slot.hint}</span>
      <input type="file" accept=".xlsx,.xls" multiple aria-label="${slot.title}"><span class="secondary sync-choose">Selecionar</span></label></div>`).join('')}</div>
    <p class="sync-rule">As duas entram juntas: se uma tiver erro, nenhuma é gravada. Exporte as duas no mesmo momento. Pode arrastar os dois arquivos de uma vez.</p>
    <p id="tiny-status" role="status" aria-live="polite"></p><div id="tiny-preview"></div></section><section class="card ta-card" id="tiny-auto"></section>`;
  renderTinyAuto($('tiny-auto'));
  const shell = host.querySelector('.sync-shell'), status = $('tiny-status'), panel = $('tiny-preview'), audit = $('tiny-last-update');
  const files = { stock: null, sales: null };
  const informed = new Map();
  let busy = false, payload = null;

  const showLastUpdate = entry => {
    if (!host.contains(audit)) return;
    audit.innerHTML = entry ? `<span>Última atualização por <strong>${escapeHtml(entry.username)}</strong> · ${escapeHtml([entry.fileName, entry.salesFileName].filter(Boolean).join(' + '))}</span><time datetime="${escapeHtml(entry.position ?? entry.updatedAt)}">${escapeHtml(pcpPosition(entry))}</time>` : 'Nenhuma atualização registrada.';
  };
  request('/api/catalog/stock/last-update').then(data => { if (!payload) showLastUpdate(data.lastUpdate); }).catch(() => { if (host.contains(audit)) audit.textContent = 'Não foi possível consultar a última atualização.'; });

  const paintSlots = () => {
    for (const slot of slots) {
      const label = host.querySelector(`[data-pcp-slot="${slot.key}"]`), file = files[slot.key], exported = pcpExportedAt(file?.name);
      label.classList.toggle('is-filled', Boolean(file));
      label.querySelector('[data-pcp-name]').textContent = file ? file.name + (exported ? ` · exportada em ${pcpDateTime(exported)}` : '') : slot.hint;
      label.querySelector('.sync-choose').textContent = file ? 'Trocar' : 'Selecionar';
      label.querySelector('input').disabled = busy;
    }
  };
  const setBusy = value => { busy = value; paintSlots(); };
  const clearReview = () => { payload = null; panel.innerHTML = ''; shell.classList.remove('has-preview'); };

  const readFile = file => new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(',')[1]);
    reader.onerror = () => reject(new Error(`Não foi possível ler ${file.name}.`));
    reader.readAsDataURL(file);
  });
  const analyze = async () => {
    clearReview(); setBusy(true); status.textContent = 'Lendo as duas planilhas e conferindo os cadastros…';
    try {
      const chosen = [files.stock, files.sales];
      for (const file of chosen) if (file.size > 8000000) throw new Error(`${file.name} passa de 8 MB.`);
      const draft = { requestId: pcpHash(), files: await Promise.all(chosen.map(async file => ({ fileName: file.name, fileBase64: await readFile(file),
        ...(pcpExportedAt(file.name) ? {} : { exportedAt: informed.get(file) ?? new Date(Math.min(file.lastModified || Date.now(), Date.now())).toISOString() }) }))) };
      const result = await request('/api/catalog/stock/preview', { method: 'POST', body: JSON.stringify(draft) });
      if (!host.contains(panel)) return;
      // Arquivos nos campos trocados: o servidor reconhece pelas colunas e a tela acompanha.
      if (result.fileName !== files.stock.name) { [files.stock, files.sales] = [files.sales, files.stock]; draft.files.reverse(); }
      payload = draft; review(result); status.textContent = '';
    } catch (error) { status.textContent = error.message; } finally { setBusy(false); }
  };
  const choose = (key, list) => {
    const picked = [...list];
    if (busy || !picked.length) return;
    if (picked.length > 2) { status.textContent = 'Selecione só as duas planilhas.'; return; }
    if (picked.length === 2) [files.stock, files.sales] = picked; else files[key] = picked[0];
    paintSlots();
    if (files.stock && files.sales) analyze();
    else { clearReview(); status.textContent = `Falta a planilha: ${files.stock ? 'Peças vendidas' : 'Estoque do Tiny'}.`; }
  };
  host.querySelectorAll('[data-pcp-slot]').forEach(label => {
    const input = label.querySelector('input');
    input.onchange = () => { const list = [...input.files]; input.value = ''; choose(label.dataset.pcpSlot, list); };
    label.ondragover = event => { event.preventDefault(); if (!busy) label.classList.add('is-dragging'); };
    label.ondragleave = () => label.classList.remove('is-dragging');
    label.ondrop = event => { event.preventDefault(); label.classList.remove('is-dragging'); choose(label.dataset.pcpSlot, event.dataTransfer.files); };
  });

  const review = result => {
    shell.classList.add('has-preview');
    const sent = { stock: payload.files[0], sales: payload.files[1] }, days = [sent.stock, sent.sales].map(file => pcpDay(file.exportedAt ?? pcpExportedAt(file.fileName))), different = days[0] !== days[1];
    const empty = !(result.changes ?? []).some(item => Number(item.metrics?.expected_outgoing_quantity ?? 0) > 0);
    panel.innerHTML = pcpReviewMarkup(result, false)
      + (different ? `<p class="card pb-warning">As planilhas são de dias diferentes: estoque de ${days[0]} e vendidos de ${days[1]}. O saldo livre pode sair errado.</p>` : '')
      + pcpChecksMarkup(result, sent)
      + (empty && !result.salesDrop ? '<p class="card pb-warning">Nenhum item cadastrado ficou com peças vendidas. Confira se a planilha de vendidos está completa.</p>' : '')
      + `<div class="sync-footer"><p>Ao confirmar, estoque físico e vendido são gravados juntos. ${pcpAverages(result)}${pcpInternal(result)}</p><div class="sync-buttons"><button id="tiny-cancel" class="secondary">Cancelar</button><button id="tiny-confirm" disabled>Confirmar atualização</button></div></div>`;
    const checks = [...panel.querySelectorAll('[data-pcp-check]')], answer = row => panel.querySelector(`input[name="posted:${CSS.escape(row.key)}"]:checked`)?.value;
    const ready = () => Boolean(result.updated) && checks.every(input => input.checked) && (result.posting ?? []).every(answer);
    const paintConfirm = () => { $('tiny-confirm').disabled = !ready(); };
    panel.querySelectorAll('.pcp-checks input:not([data-pcp-time])').forEach(input => { input.onchange = paintConfirm; });
    panel.querySelectorAll('[data-pcp-posted]').forEach(button => { button.onclick = () => { panel.querySelectorAll(`.pcp-posted input[value="${button.dataset.pcpPosted}"]`).forEach(input => { input.checked = true; }); paintConfirm(); }; });
    // Outra hora muda o que ficou de fora da planilha: confere de novo.
    panel.querySelectorAll('[data-pcp-time]').forEach(input => { input.onchange = () => { if (busy || !input.value) return; informed.set(files[input.dataset.pcpTime], new Date(input.value + ':00-03:00').toISOString()); analyze(); }; });
    paintConfirm();
    $('tiny-cancel').onclick = () => { if (busy) return; clearReview(); files.stock = files.sales = null; paintSlots(); status.textContent = 'Atualização cancelada. Nada foi gravado.'; };
    $('tiny-confirm').onclick = async () => {
      if (busy || !payload) return;
      const confirm = $('tiny-confirm'), cancel = $('tiny-cancel');
      const answers = { confirmSalesDrop: Boolean($('pcp-drop-ok')?.checked), confirmOlder: Boolean($('pcp-older-ok')?.checked), posted: Object.fromEntries((result.posting ?? []).map(row => [row.key, answer(row) === 'yes'])) };
      const lock = value => { confirm.disabled = cancel.disabled = value; panel.querySelectorAll('.pcp-checks input,.pcp-checks button').forEach(input => { input.disabled = value; }); };
      setBusy(true); lock(true); status.textContent = 'Gravando estoque e vendidos…';
      try {
        const saved = await request('/api/catalog/stock/sync', { method: 'POST', body: JSON.stringify({ ...payload, expectedPlan: result.planChecksum, ...answers }) });
        if (!host.contains(panel)) return;
        if (saved.lastUpdate) showLastUpdate(saved.lastUpdate);
        panel.innerHTML = pcpReviewMarkup(saved, true) + '<div class="sync-footer"><p>Atualização registrada. ' + pcpAverages(saved) + '</p><div class="sync-buttons"><button id="tiny-reset" class="secondary">Enviar outras</button><button id="pcp-supplies" class="secondary">Ver Suprimentos</button><button id="pcp-analysis">Ver Hélices</button></div></div>';
        $('tiny-reset').onclick = () => renderStockSync();
        renderTinyAuto($('tiny-auto'));
        $('pcp-supplies').onclick = () => navigateErpPage('analysis-suprimentos');
        $('pcp-analysis').onclick = () => navigateErpPage('analysis-helice');
        status.textContent = '';
      } catch (error) {
        if (!host.contains(panel)) return;
        status.textContent = error.message;
        if (error.status === 409) clearReview(); else lock(false);
      } finally { setBusy(false); }
    };
  };
}
