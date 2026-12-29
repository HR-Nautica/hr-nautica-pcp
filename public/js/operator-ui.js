"use strict";
// Tela da operação (CODAN, Danilo): só os lotes do perfil, na ordem de prioridade, e o registro da própria etapa.
// Os dados já chegam filtrados do servidor (server/operator-board.js).
window.OperatorView = (() => {
  const el = id => document.getElementById(id);
  const esc = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
  const pieces = value => Number(value ?? 0).toLocaleString('pt-BR');
  const call = async (url, options = {}) => {
    const response = await fetch(url, { cache: 'no-store', ...options, headers: { 'Content-Type': 'application/json' } });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw Object.assign(new Error(data.error || 'Operação não concluída.'), { status: response.status, code: data.code });
    return data;
  };

  const waitingNote = card => (card.location ? 'Em espera em ' + card.location : 'Lote em espera') + (card.since ? ', ' + HeliceTableView.stalled(card.since) : '');

  function cardMarkup(card, readOnly) {
    const tone = card.waiting ? 'wait' : card.urgent ? 'urgent' : 'normal';
    return `<li class="ov-card ov-card--${tone}"><span class="ov-rank" aria-label="Prioridade ${card.priority}">${card.priority}</span>
      <div class="ov-item"><strong>${esc(card.sku)}</strong>${card.urgent ? '<span class="ov-tag">Urgente</span>' : ''}<span>${esc(card.description)}</span><small>${esc(card.number)}${card.waiting ? ' · ' + esc(waitingNote(card)) : ''}</small></div>
      <div class="ov-amount"><strong>${pieces(card.pieces)}</strong><small>${card.waiting ? 'em espera' : 'peças'}</small></div>
      ${!readOnly && card.version ? `<button type="button" data-ov-report="${esc(card.id)}">${card.waiting ? 'Liberar lote' : 'Registrar pronto'}</button>` : ''}</li>`;
  }

  // CODAN: o que fazer com cada lote do item, em uma linha.
  function lotMarkup(card, stage, readOnly) {
    const later = card.paint - card.urgent, count = value => `<b>${pieces(value)}</b>`;
    const parts = card.waiting ? [] : [
      card.urgent && `<span class="ov-now">${count(card.urgent)} ${stage === 5 ? 'enviar agora para a pintura' : 'urgentes para a pintura'}</span>`,
      later && `${count(later)} ${stage === 5 ? 'enviar para a pintura depois dos urgentes' : 'enviar para a pintura depois'}`,
      card.park && `${count(card.park)} ${stage === 5 ? 'deixar no estoque usinado, não enviar' : 'ficam no estoque usinado, não enviar'}`,
      stage === 3 && card.hold && `${count(card.hold)} deixar no bruto, não usinar agora`].filter(Boolean);
    const lead = card.waiting ? `${count(card.pieces)} ${esc(waitingNote(card).toLowerCase().replace(/^lote /, ''))}` : (stage !== 5 && card.send ? `${stage === 4 ? 'Usinar' : 'Colocar na usinagem'} ${count(card.send)}: ` : '') + parts.join(' · ');
    const button = card.waiting ? 'Liberar lote' : stage === 4 ? 'Registrar pronto' : !card.send ? '' : stage === 5 ? 'Registrar envio' : 'Enviar para usinagem';
    return `<li><div>${lead}<small>${esc(card.number)} · ${stage === 5 ? 'já usinado' : stage === 4 ? 'na usinagem' : 'no estoque bruto'} · lote de ${pieces(card.pieces)}</small></div>
      ${button && !readOnly && card.version ? `<button type="button"${card.urgent ? '' : ' class="secondary"'} data-ov-report="${esc(card.id)}">${button}</button>` : ''}</li>`;
  }

  function itemsMarkup(data, readOnly) {
    const cards = new Map(data.sections.flatMap(section => section.cards.map(card => [card.id, card])));
    const total = field => data.items.reduce((sum, item) => sum + item[field], 0), rawTotal = data.raws.reduce((sum, raw) => sum + raw.pieces, 0);
    // Do total, quanto já está usinado.
    const ready = pick => (data.sections.find(section => section.stage === 5)?.cards ?? []).filter(card => !card.waiting).reduce((sum, card) => sum + pick(card), 0);
    const split = (all, done) => !all ? 'nenhuma peça' : done === all ? 'já usinadas' : `${pieces(done)} já usinadas · ${pieces(all - done)} para usinar`;
    const tile = (title, value, note, tone = '') => `<div class="ov-tile${tone}"><span>${title}</span><strong>${pieces(value)}</strong><small>${note}</small></div>`;
    const urgent = total('urgent'), later = total('later'), parked = total('parked'), waiting = total('waiting');
    const figure = (value, label, tone = '') => value ? `<span class="ov-figure${tone}"><strong>${pieces(value)}</strong><small>${label}</small></span>` : '';
    return `<section class="ov-tiles" aria-label="Resumo do que está com você">${tile('Urgente para a pintura', urgent, split(urgent, ready(card => card.urgent)), urgent ? ' ov-tile--urgent' : '')}
        ${tile('Usinar e enviar depois', later, split(later, ready(card => card.paint - card.urgent)))}${tile('Estoque parado, não enviar', parked, split(parked, ready(card => card.park)))}
        ${tile('Bruto parado', total('raw') + rawTotal, 'não usinar agora')}${waiting ? tile('Em espera', waiting, 'liberar para continuar') : ''}</section>
      ${data.items.length + data.raws.length ? `<ol class="ov-list" aria-label="Itens que estão com você, por prioridade">${data.items.map(item => `<li class="ov-card ov-card--item ov-card--${item.urgent ? 'urgent' : item.later ? 'normal' : 'hold'}">
        <span class="ov-rank" aria-label="Prioridade ${item.priority}">${item.priority}</span>
        <div class="ov-item"><strong>${esc(item.sku)}</strong>${item.urgent ? '<span class="ov-tag">Urgente</span>' : ''}<span>${esc(item.description)}</span></div>
        <div class="ov-figures">${figure(item.urgent, 'urgente', ' ov-figure--urgent')}${figure(item.later, 'enviar depois')}${figure(item.parked, 'parado')}${figure(item.raw, 'no bruto')}${figure(item.waiting, 'em espera')}</div>
        <ul class="ov-lots">${item.lots.map(lot => lotMarkup(cards.get(lot.id), lot.stage, readOnly)).join('')}</ul></li>`).join('')}
        ${data.raws.map(raw => `<li class="ov-card ov-card--item ov-card--hold"><span class="ov-rank" aria-label="Prioridade ${data.items.length + raw.priority}">${data.items.length + raw.priority}</span>
          <div class="ov-item"><strong>${esc(raw.sku)}</strong><span>${esc(raw.description)}</span><small>Bruto polido: não usinar até a HR abrir a ordem</small></div><div class="ov-figures">${figure(raw.pieces, 'no bruto')}</div></li>`).join('')}</ol>` : '<p class="ov-none">Nenhum item com você agora.</p>'}`;
  }

  // Ordens de suprimentos: um item por linha e os pedidos em aberto dele. Só consulta.
  const day = value => value ? value.split('-').reverse().join('/') : '';
  const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date());
  const amount = (value, unit) => `${Number(value).toLocaleString('pt-BR', { maximumFractionDigits: 3 })}${unit && !/^(pç|pc|un)$/i.test(unit) ? ' ' + esc(unit.toLowerCase()) : ''}`;
  const figure = (value, label, unit, tone = '') => value ? `<span class="ov-figure${tone}"><strong>${amount(value, unit)}</strong><small>${label}</small></span>` : '';
  function suppliesMarkup(items, name, readOnly) {
    const now = today(), who = item => name === 'Sheila' && item.responsible === 'DANILO E MONTAGEM' ? '<small>Danilo e Montagem</small>' : '';
    return `<section class="ov-section" aria-labelledby="ov-supplies"><header><h2 id="ov-supplies">Ordens de suprimentos</h2><p>${items.length ? `${pieces(items.length)} ${items.length === 1 ? 'item' : 'itens'}` : 'Nenhuma ordem em aberto'}</p></header>
      ${items.length ? `<ol class="ov-list" aria-label="Itens a entregar, por prioridade">${items.map(item => `<li class="ov-card ov-card--item ov-card--${item.urgent ? 'urgent' : 'normal'}"><span class="ov-rank" aria-label="Prioridade ${item.priority}">${item.priority}</span>
        <div class="ov-item"><strong>${esc(item.description)}</strong>${item.urgent ? '<span class="ov-tag">Urgente</span>' : ''}<span>${esc(item.sku)}</span>${who(item)}</div>
        <div class="ov-figures">${item.planned ? figure(item.urgent, 'urgente', item.unit, ' ov-figure--urgent') + figure(item.stock, 'para o estoque', item.unit) + figure(item.ready, 'deixar pré-pronto', item.unit) + figure(item.extra, 'não precisa agora', item.unit, ' ov-figure--extra') : figure(item.pending, 'a entregar', item.unit)}</div>
        <ul class="ov-lots">${item.orders.map(order => `<li><div>${item.planned || item.orders.length > 1 || order.pending !== order.ordered ? `<b>${amount(order.pending, item.unit)}</b> ${order.pending !== order.ordered ? `de ${amount(order.ordered, item.unit)} pedidas` : 'pedidas'} · ` : ''}${order.number ? (/^O[PC]S-/.test(order.number) ? '' : 'Pedido ') + esc(order.number) : 'Pedido sem número'}${order.date ? ' de ' + day(order.date) : ''}${order.due ? order.due < now ? ` · <span class="ov-now">atrasado, previsto ${day(order.due)}</span>` : ' · entregar até ' + day(order.due) : ''}</div>${order.id && !readOnly ? `<button type="button" class="secondary" data-ov-receive="${esc(order.id)}">Dar entrada</button>` : ''}</li>`).join('')}</ul></li>`).join('')}</ol>` : ''}</section>`;
  }

  // Contagem de materiais (Sheila): o que foi digitado fica guardado na aba até salvar, mesmo se a tela recarregar.
  const DRAFT_KEY = 'hrn_counts', drafts = new Map((() => { try { return JSON.parse(sessionStorage.getItem(DRAFT_KEY)) ?? []; } catch { return []; } })());
  const keepDrafts = () => { try { sessionStorage.setItem(DRAFT_KEY, JSON.stringify([...drafts])); } catch { /* sem armazenamento: vale só nesta página */ } };
  let countsOpen = false;
  const fold = value => String(value ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  function countsMarkup(items, readOnly) {
    if (!items.length) return '';
    return `<details class="ov-counts"${countsOpen ? ' open' : ''}><summary><strong>Contagem de materiais</strong><span>${items.length === 1 ? 'falta 1 item' : `faltam ${pieces(items.length)} itens`}</span></summary>
      ${readOnly ? '' : '<div class="ov-counts-bar"><input type="search" data-ov-find placeholder="Descrição ou código" aria-label="Buscar material" autocomplete="off"><button type="button" data-ov-save disabled>Salvar contagem</button></div><p class="ov-status" role="status"></p>'}
      <ul>${items.map(item => `<li data-ov-words="${esc(fold(item.sku + ' ' + item.description))}"><div><strong>${esc(item.description)}</strong><small>${esc(item.sku)}</small></div>
        ${readOnly ? '' : `<label><input type="number" min="0" step="any" inputmode="decimal" data-ov-count="${esc(item.sku)}" value="${esc(drafts.get(item.sku) ?? '')}" aria-label="Quantidade contada de ${esc(item.description)}"> ${esc(/^(pç|pc|un)$/i.test(item.unit) ? 'pç' : item.unit.toLowerCase())}</label>`}</li>`).join('')}</ul></details>`;
  }
  function bindCounts(root, items, done) {
    const box = root.querySelector('.ov-counts');
    for (const sku of [...drafts.keys()]) if (!items.some(item => item.sku === sku)) drafts.delete(sku);
    keepDrafts();
    if (!box) return;
    const save = box.querySelector('[data-ov-save]'), status = box.querySelector('.ov-status');
    const label = () => { save.disabled = !drafts.size; save.textContent = 'Salvar contagem' + (drafts.size ? ` (${drafts.size})` : ''); };
    box.ontoggle = () => { countsOpen = box.open; };
    box.querySelector('[data-ov-find]').oninput = event => { const words = fold(event.target.value).split(/\s+/).filter(Boolean); box.querySelectorAll('li').forEach(line => { line.hidden = !words.every(word => line.dataset.ovWords.includes(word)); }); };
    box.querySelectorAll('[data-ov-count]').forEach(input => { input.oninput = () => { if (input.value === '' && !input.validity.badInput) drafts.delete(input.dataset.ovCount); else drafts.set(input.dataset.ovCount, input.value); keepDrafts(); label(); }; });
    save.onclick = async () => {
      const list = [...drafts].map(([sku, value]) => ({ sku, quantity: value === '' ? NaN : Number(value) }));
      if (list.some(item => !(item.quantity >= 0))) { status.textContent = 'Confira as quantidades: zero ou mais.'; return; }
      save.disabled = true; status.textContent = 'Salvando…';
      try {
        const { counted } = await call('/api/operator/counts', { method: 'PUT', body: JSON.stringify({ items: list }) });
        drafts.clear(); keepDrafts();
        await done(counted === 1 ? '1 item contado.' : `${pieces(counted)} itens contados.`);
      } catch (error) { status.textContent = error.message + ' O que você digitou continua aqui.'; save.disabled = false; }
    };
    label();
  }

  function markup(data, readOnly) {
    if (data.items) return itemsMarkup(data, readOnly);
    const rubber = data.sections.reduce((sum, section) => sum + section.urgent, 0), late = (data.supplies ?? []).filter(item => item.urgent).length, urgent = rubber || late;
    return `<section class="ov-urgent${urgent ? '' : ' ov-urgent--none'}" role="status">${urgent ? `<strong>Urgente</strong><p>${[rubber && `${pieces(rubber)} peças para vulcanizar`, late && `${pieces(late)} ${late === 1 ? 'item' : 'itens'} de suprimentos`].filter(Boolean).join(' · ')}</p>` : '<strong>Nada urgente agora</strong><span>Siga a ordem de prioridade abaixo.</span>'}</section>
      ${data.sections.map(section => `<section class="ov-section" aria-labelledby="ov-${section.stage}"><header><h2 id="ov-${section.stage}">${esc(section.title)}</h2>
        <p>${section.lots ? `${pieces(section.lots)} ${section.lots === 1 ? 'lote' : 'lotes'} · ${pieces(section.pieces)} peças` : 'Nenhum lote'}</p></header>
        ${section.cards.length ? `<ol class="ov-list">${section.cards.map(card => cardMarkup(card, readOnly)).join('')}</ol>` : ''}</section>`).join('')}
      ${data.counts ? countsMarkup(data.counts, readOnly) : ''}
      ${data.supplies ? suppliesMarkup(data.supplies, data.profile.label, readOnly) : ''}
      ${data.sent.length ? `<section class="ov-section" aria-labelledby="ov-sent"><header><h2 id="ov-sent">Aguardando a HR confirmar o recebimento</h2><p>${pieces(data.sent.reduce((sum, item) => sum + item.pieces, 0))} peças</p></header>
        <ul class="ov-raws ov-sent">${data.sent.map(item => `<li><span><strong>${esc(item.sku)}</strong><small>${esc(item.number)}</small></span><span>${pieces(item.pieces)} peças</span></li>`).join('')}</ul></section>` : ''}`;
  }

  // Entrada do que é conferido por quem está nesta tela (Sheila): a contagem já soma no estoque.
  function openReceive(item, order, done) {
    document.querySelector('.ov-dialog')?.remove();
    const whole = !item.unit || /^(pç|pc|un|pçs|pcs|und|unid)$/i.test(item.unit), dialog = document.createElement('dialog');
    dialog.className = 'ov-dialog';
    dialog.setAttribute('aria-labelledby', 'ov-dialog-title');
    dialog.innerHTML = `<form method="dialog"><small>${esc(order.number ?? 'Pedido sem número')} · ${esc(item.sku)}</small><h2 id="ov-dialog-title">Dar entrada</h2><p>${esc(item.description)} · faltam ${amount(order.pending, item.unit)}</p>
      <label>Quantidade contada<input type="number" name="quantity" inputmode="decimal" min="0" step="${whole ? 1 : 'any'}" value="${order.pending}" required></label>
      <p class="ov-status" role="status"></p>
      <div class="ov-actions"><button type="button" class="secondary" data-ov-cancel>Cancelar</button><button type="submit">Confirmar</button></div></form>`;
    document.body.append(dialog);
    const form = dialog.querySelector('form'), submit = form.querySelector('[type="submit"]'), status = form.querySelector('.ov-status'), input = form.elements.namedItem('quantity');
    let draft = null, busy = false;
    const update = () => {
      const quantity = input.valueAsNumber, valid = quantity > 0 && (!whole || Number.isSafeInteger(quantity)), left = Math.round((order.pending - quantity) * 1000) / 1000;
      status.textContent = !valid ? 'Informe a quantidade contada.' : left > 0 ? `Ficam ${amount(left, item.unit)} para chegar.` : left < 0 ? `${amount(-left, item.unit)} a mais que o pedido.` : 'Encerra este pedido.';
      submit.disabled = !valid;
    };
    form.oninput = update;
    update();
    dialog.querySelector('[data-ov-cancel]').onclick = () => { if (!busy) dialog.close(); };
    dialog.oncancel = event => { if (busy) event.preventDefault(); };
    dialog.onclose = () => dialog.remove();
    form.onsubmit = async event => {
      event.preventDefault();
      if (busy || submit.disabled) return;
      // A mesma identificação é reenviada se a rede cair: o servidor não registra duas vezes.
      draft ??= { requestId: Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join(''), pending: order.pending, quantity: input.valueAsNumber };
      busy = submit.disabled = input.disabled = true;
      status.textContent = 'Registrando…';
      try {
        await call(`/api/operator/supplies/${order.id}/receive`, { method: 'POST', body: JSON.stringify(draft) });
        busy = false;
        dialog.close();
        await done('Entrada registrada.');
      } catch (error) {
        busy = false;
        status.textContent = error.message;
        if (!error.status || error.status >= 500) { submit.textContent = 'Tentar novamente'; submit.disabled = false; return; }
        if (error.status === 409 || error.status === 403) { submit.hidden = true; dialog.querySelector('[data-ov-cancel]').textContent = 'Fechar e atualizar'; dialog.onclose = () => { dialog.remove(); done(); }; return; }
        draft = null;
        submit.disabled = input.disabled = false;
      }
    };
    dialog.showModal();
    input.select();
  }

  function openReport(card, section, done) {
    document.querySelector('.ov-dialog')?.remove();
    const bucha = section.kind === 'bucha', gate = Boolean(section.here);
    const field = (name, label, value = 0) => `<label>${label}<input type="number" inputmode="numeric" name="${name}" min="0" max="${card.pieces}" step="1" value="${value}" required></label>`;
    const dialog = document.createElement('dialog');
    dialog.className = 'ov-dialog';
    dialog.setAttribute('aria-labelledby', 'ov-dialog-title');
    dialog.innerHTML = `<form method="dialog"><small>${esc(card.number)} · ${esc(card.sku)}</small><h2 id="ov-dialog-title">${card.waiting ? 'Liberar lote' : esc(section.title)}</h2><p>${esc(card.description)} · ${pieces(card.pieces)} peças no lote</p>
      ${card.waiting ? '<p>O lote volta para a fila desta etapa.</p>' : `<div class="ov-result"><span>Vão para ${esc(section.next)}</span><output>${pieces(card.send)}</output></div>
      <div class="ov-fields">${gate ? field('held', 'Ficam no ' + esc(section.here), card.hold) : field('held', 'Continuam nesta etapa')}${field('scrap', 'Refugo')}${bucha ? field('rework', 'Retrabalho') : ''}${field('waiting', 'Em espera')}</div>
      <label data-ov-location hidden>Onde ficam as peças em espera<input name="location" maxlength="100"></label>`}
      <label>Observação (opcional)<input name="notes" maxlength="500"></label>
      <p class="ov-status" role="alert"></p>
      <div class="ov-actions"><button type="button" class="secondary" data-ov-cancel>Cancelar</button><button type="submit">${card.waiting ? 'Liberar' : 'Confirmar'}</button></div></form>`;
    document.body.append(dialog);
    const form = dialog.querySelector('form'), submit = form.querySelector('[type="submit"]'), status = form.querySelector('.ov-status');
    const input = name => form.elements.namedItem(name), value = name => input(name)?.valueAsNumber ?? 0;
    let draft = null, busy = false;
    const approved = () => card.pieces - ['held', 'scrap', 'rework', 'waiting'].reduce((sum, name) => sum + value(name), 0);
    const update = () => {
      if (card.waiting) return;
      const left = approved(), valid = ['held', 'scrap', 'rework', 'waiting'].every(name => Number.isSafeInteger(value(name)) && value(name) >= 0) && left >= 0;
      const nothing = valid && value('held') === card.pieces, above = valid && gate && left > card.send;
      const held = value('held'), short = valid && section.minLot && held > 0 && !nothing && Math.min(held, card.pieces - held) < section.minLot;
      form.querySelector('output').textContent = valid ? pieces(left) : '—';
      form.querySelector('[data-ov-location]').hidden = !(value('waiting') > 0);
      input('location').required = value('waiting') > 0;
      status.textContent = !valid ? `A soma não pode passar de ${pieces(card.pieces)} peças.` : nothing ? 'Nenhuma peça sai: não há o que registrar.' : above ? `Agora só podem seguir ${pieces(card.send)} peças. Para enviar mais, fale com a HR.` : short ? `Lote mínimo da pintura: ${section.minLot} peças para ir e ${section.minLot} para ficar. Para dividir assim, fale com a HR.` : '';
      submit.disabled = !valid || nothing || above || short;
    };
    form.oninput = update;
    update();
    dialog.querySelector('[data-ov-cancel]').onclick = () => { if (!busy) dialog.close(); };
    dialog.oncancel = event => { if (busy) event.preventDefault(); };
    dialog.onclose = () => dialog.remove();
    form.onsubmit = async event => {
      event.preventDefault();
      if (busy || submit.disabled) return;
      // A mesma identificação é reenviada se a rede cair: o servidor não registra duas vezes.
      draft ??= { action: card.waiting ? 'release' : 'report', requestId: Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join(''), version: card.version, notes: input('notes').value,
        ...(card.waiting ? {} : { approved: approved(), scrap: value('scrap'), waiting: value('waiting'), location: input('location').value, held: value('held'), ...(bucha ? { rework: value('rework') } : {}) }) };
      busy = submit.disabled = true;
      const inputs = [...form.querySelectorAll('input')];
      inputs.forEach(item => { item.disabled = true; });
      status.textContent = 'Registrando…';
      try {
        await call(`/api/operator/orders/${card.id}/execution`, { method: 'POST', body: JSON.stringify(draft) });
        busy = false;
        dialog.close();
        await done(card.waiting ? 'Lote liberado.' : 'Registrado.');
      } catch (error) {
        busy = false;
        status.textContent = error.message;
        if (!error.status || error.status >= 500) { submit.textContent = 'Tentar novamente'; submit.disabled = false; return; }
        if (error.status === 409 || error.status === 403) { submit.hidden = true; dialog.querySelector('[data-ov-cancel]').textContent = 'Fechar e atualizar'; dialog.onclose = () => { dialog.remove(); done(); }; return; }
        draft = null;
        inputs.forEach(item => { item.disabled = false; });
        submit.disabled = false;
      }
    };
    dialog.showModal();
  }

  async function start(user) {
    document.body.classList.add('operator-mode');
    el('page-title').textContent = 'Minha operação';
    el('page-subtitle').textContent = '';
    el('page-actions').innerHTML = '<span class="ov-user"></span><button class="secondary" id="ov-refresh">Atualizar</button><button class="secondary" id="ov-logout">Sair</button>';
    document.querySelector('.ov-user').textContent = user.username;
    let timer;
    const say = (message, error = false) => { el('notice').textContent = message; el('notice').className = `notice${error ? ' error' : ''}`; clearTimeout(timer); timer = setTimeout(() => el('notice').classList.add('hidden'), 5000); };
    const load = async message => {
      try {
        const data = await call('/api/operator/board');
        const time = new Intl.DateTimeFormat('pt-BR', { timeZone: 'America/Sao_Paulo', hour: '2-digit', minute: '2-digit' }).format(new Date(data.generatedAt));
        el('page-title').textContent = data.profile.label;
        el('page-subtitle').textContent = `${data.profile.summary} · atualizado às ${time}`;
        el('content').innerHTML = `<div class="ov">${markup(data, false)}</div>`;
        const cards = new Map(data.sections.flatMap(section => section.cards.map(card => [card.id, { card, section }])));
        el('content').querySelectorAll('[data-ov-report]').forEach(button => { button.onclick = () => { const { card, section } = cards.get(button.dataset.ovReport); openReport(card, section, load); }; });
        const arriving = new Map((data.supplies ?? []).flatMap(item => item.orders.filter(order => order.id).map(order => [order.id, { item, order }])));
        el('content').querySelectorAll('[data-ov-receive]').forEach(button => { button.onclick = () => { const { item, order } = arriving.get(button.dataset.ovReceive); openReceive(item, order, load); }; });
        if (data.counts) bindCounts(el('content'), data.counts, load);
        if (message) say(message);
      } catch (error) {
        // Sistema publicado de novo: esta página é da versão anterior e só volta a atualizar recarregada. Nunca com um registro aberto.
        // No máximo uma recarga por minuto, para não repetir sem parar se a versão continuar diferente.
        if (error.code === 'RELEASE_MISMATCH' && !document.querySelector('.ov-dialog') && Date.now() - Number(sessionStorage.getItem('hrn_reload_at')) > 60000) {
          sessionStorage.setItem('hrn_reload_at', Date.now());
          return location.reload();
        }
        if (el('content').querySelector('.ov')) return say(error.message, true);
        el('content').innerHTML = `<div class="page-state page-state--error" role="alert"><strong>Não foi possível carregar</strong><small>${esc(error.message)}</small></div>`;
      }
    };
    el('ov-refresh').onclick = () => load('Atualizado.');
    el('ov-logout').onclick = async () => { try { await fetch('/api/auth/logout', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }); } finally { location.reload(); } };
    // Atualiza sozinho a cada minuto e ao voltar para a tela, nunca com um registro aberto.
    const quiet = () => { if (!document.hidden && !document.querySelector('.ov-dialog') && !drafts.size && !document.activeElement?.closest('.ov-counts')) load(); };
    setInterval(quiet, 60000);
    document.addEventListener('visibilitychange', quiet);
    await load();
  }
  return { start, markup };
})();
