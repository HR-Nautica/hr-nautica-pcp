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
    if (!response.ok) throw Object.assign(new Error(data.error || 'Operação não concluída.'), { status: response.status });
    return data;
  };

  function cardMarkup(card, section, readOnly) {
    const helice = section.kind === 'helice', gate = Boolean(section.here), hold = !card.waiting && !card.send;
    const tone = card.waiting ? 'wait' : hold ? 'hold' : card.urgent ? 'urgent' : 'normal';
    const amount = hold ? card.pieces : card.waiting ? card.pieces : card.send;
    const label = card.waiting ? 'em espera' : hold ? 'segurar' : gate ? 'enviar' : 'peças';
    const note = card.waiting ? (card.location ? 'Em espera em ' + card.location : 'Lote em espera')
      : hold ? `Não enviar agora: fica no ${section.here}`
      : gate && card.hold ? `Lote de ${pieces(card.pieces)}: ${pieces(card.hold)} ficam no ${section.here}` : '';
    const button = card.waiting ? 'Liberar lote' : hold ? '' : section.stage === 5 ? 'Registrar envio' : section.stage === 3 ? 'Enviar para usinagem' : 'Registrar pronto';
    return `<li class="ov-card ov-card--${tone}"><span class="ov-rank" aria-label="Prioridade ${card.priority}">${card.priority}</span>
      <div class="ov-item"><strong>${esc(card.sku)}</strong>${card.urgent ? '<span class="ov-tag">Urgente</span>' : ''}<span>${esc(card.description)}</span><small>${esc(card.number)}${note ? ' · ' + esc(note) : ''}</small></div>
      <div class="ov-amount"><strong>${pieces(amount)}</strong><small>${label}</small></div>
      ${button && !readOnly && card.version ? `<button type="button" data-ov-report="${esc(card.id)}">${button}</button>` : ''}</li>`;
  }

  function markup(data, readOnly) {
    const urgent = data.sections.filter(section => section.urgent);
    const alert = section => section.stage === 5 ? `${pieces(section.urgent)} peças para enviar à pintura` : section.stage === 4 ? `${pieces(section.urgent)} peças para usinar`
      : section.stage === 3 ? `${pieces(section.urgent)} peças para colocar na usinagem` : `${pieces(section.urgent)} peças para vulcanizar`;
    const tile = (id, title, count, total, late, unit = 'lote') => `<a class="ov-tile" href="#${id}"><span>${title}</span><strong>${pieces(total)}</strong><small>peças · ${pieces(count)} ${unit}${count === 1 ? '' : 's'}${late ? ` · <b>${pieces(late)} urgentes</b>` : ''}</small></a>`;
    const rawTotal = data.raws.reduce((sum, raw) => sum + raw.pieces, 0);
    return `<nav class="ov-tiles" aria-label="Tudo o que está com você">${data.sections.map(section => tile('ov-' + section.stage, esc(section.title), section.lots, section.pieces, section.urgent)).join('')}${data.raws.length ? tile('ov-raws', 'Bruto polido', data.raws.length, rawTotal, 0, 'modelo') : ''}</nav>
      <section class="ov-urgent${urgent.length ? '' : ' ov-urgent--none'}" role="status">${urgent.length
        ? `<strong>Urgente</strong><ul>${urgent.map(section => `<li>${alert(section)}</li>`).join('')}</ul>` : '<strong>Nada urgente agora</strong><span>Siga a ordem de prioridade abaixo.</span>'}</section>
      ${data.sections.map(section => `<section class="ov-section" aria-labelledby="ov-${section.stage}"><header><h2 id="ov-${section.stage}">${esc(section.title)}</h2>
        <p>${section.lots ? `${pieces(section.lots)} ${section.lots === 1 ? 'lote' : 'lotes'} · ${pieces(section.pieces)} peças${section.here ? ` · enviar ${pieces(section.send)}` : ''}` : 'Nenhum lote'}</p></header>
        ${section.cards.length ? `<ol class="ov-list">${section.cards.map(card => cardMarkup(card, section, readOnly)).join('')}</ol>` : ''}</section>`).join('')}
      ${data.raws.length ? `<section class="ov-section" aria-labelledby="ov-raws"><header><h2 id="ov-raws">Bruto polido em estoque</h2><p>${pieces(rawTotal)} peças · aguarda a HR abrir a ordem de usinagem</p></header>
        <ol class="ov-list">${data.raws.map(raw => `<li class="ov-card ov-card--${raw.urgent ? 'urgent' : 'normal'}"><span class="ov-rank" aria-label="Prioridade ${raw.priority}">${raw.priority}</span>
          <div class="ov-item"><strong>${esc(raw.sku)}</strong>${raw.urgent ? '<span class="ov-tag">Urgente</span>' : ''}<span>${esc(raw.description)}</span></div><div class="ov-amount"><strong>${pieces(raw.pieces)}</strong><small>peças</small></div></li>`).join('')}</ol></section>` : ''}
      ${data.sent.length ? `<section class="ov-section" aria-labelledby="ov-sent"><header><h2 id="ov-sent">Aguardando a HR confirmar o recebimento</h2><p>${pieces(data.sent.reduce((sum, item) => sum + item.pieces, 0))} peças</p></header>
        <ul class="ov-raws ov-sent">${data.sent.map(item => `<li><span><strong>${esc(item.sku)}</strong><small>${esc(item.number)}</small></span><span>${pieces(item.pieces)} peças</span></li>`).join('')}</ul></section>` : ''}`;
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
      <div class="ov-fields">${gate ? field('held', 'Ficam no ' + esc(section.here), card.hold) : ''}${field('scrap', 'Refugo')}${bucha ? field('rework', 'Retrabalho') : ''}${field('waiting', 'Em espera')}</div>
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
      form.querySelector('output').textContent = valid ? pieces(left) : '—';
      form.querySelector('[data-ov-location]').hidden = !(value('waiting') > 0);
      input('location').required = value('waiting') > 0;
      status.textContent = !valid ? `A soma não pode passar de ${pieces(card.pieces)} peças.` : nothing ? 'Nenhuma peça sai: não há o que registrar.' : above ? `Agora só podem seguir ${pieces(card.send)} peças. Para enviar mais, fale com a HR.` : '';
      submit.disabled = !valid || nothing || above;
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
        ...(card.waiting ? {} : { approved: approved(), scrap: value('scrap'), waiting: value('waiting'), location: input('location').value, ...(gate ? { held: value('held') } : {}), ...(bucha ? { rework: value('rework') } : {}) }) };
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
        if (message) say(message);
      } catch (error) {
        if (el('content').querySelector('.ov')) return say(error.message, true);
        el('content').innerHTML = `<div class="page-state page-state--error" role="alert"><strong>Não foi possível carregar</strong><small>${esc(error.message)}</small></div>`;
      }
    };
    el('ov-refresh').onclick = () => load('Atualizado.');
    el('ov-logout').onclick = async () => { try { await fetch('/api/auth/logout', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }); } finally { location.reload(); } };
    // Atualiza sozinho a cada minuto e ao voltar para a tela, nunca com um registro aberto.
    const quiet = () => { if (!document.hidden && !document.querySelector('.ov-dialog')) load(); };
    setInterval(quiet, 60000);
    document.addEventListener('visibilitychange', quiet);
    await load();
  }
  return { start, markup };
})();
