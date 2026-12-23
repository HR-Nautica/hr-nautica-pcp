"use strict";
// Usuários com acesso restrito à própria operação. A senha é temporária: a pessoa troca no primeiro acesso.
const passwordField = '<label>Senha temporária (mínimo 10 caracteres)<input name="password" type="password" minlength="10" maxlength="200" autocomplete="new-password" required></label><label>Repita a senha<input name="confirm" type="password" autocomplete="new-password" required></label>';
function userPassword(form) {
  if (!$('modal-form').reportValidity()) throw new Error('Confira os campos.');
  if (form.get('password') !== form.get('confirm')) throw new Error('As senhas não são iguais.');
  return form.get('password');
}
function userModal(title, body, save) {
  openModal(title, 'USUÁRIOS', body + '<p id="user-status" role="alert"></p>', async form => {
    try { await save(form); } catch (error) { $('user-status').textContent = error.message; throw error; }
  });
}
async function renderUsers() {
  const data = await request('/api/users');
  if (document.querySelector('nav button.active')?.dataset.page !== 'users') return;
  const profile = key => data.profiles.find(item => item.key === key), date = value => value ? new Date(value).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo', dateStyle: 'short', timeStyle: 'short' }) : 'Nunca entrou';
  $('page-actions').innerHTML = '<button id="user-new">Novo usuário</button>';
  $('content').innerHTML = `<div class="card table-wrap"><table><thead><tr><th>Usuário</th><th>O que acessa</th><th>Último acesso</th><th>Situação</th><th></th></tr></thead><tbody>${data.items.map(item => `<tr>
      <td><strong>${escapeHtml(item.username)}</strong></td><td>${escapeHtml(profile(item.profile)?.label ?? item.profile)}<br><small>${escapeHtml(profile(item.profile)?.summary ?? '')}</small></td>
      <td>${escapeHtml(date(item.last_login))}${item.must_change_password ? '<br><small>Vai trocar a senha ao entrar</small>' : ''}</td><td><span class="badge ${item.enabled ? 'ok' : ''}">${item.enabled ? 'Liberado' : 'Bloqueado'}</span></td>
      <td class="actions"><button class="secondary" data-user-password="${escapeHtml(item.username)}">Nova senha</button><button class="secondary" data-user-access="${escapeHtml(item.username)}">${item.enabled ? 'Bloquear' : 'Liberar'}</button></td></tr>`).join('') || '<tr><td colspan="5" class="empty">Nenhum usuário de operação ainda. Use Novo usuário.</td></tr>'}</tbody></table></div>
    <section class="users-preview" aria-label="Ver a tela de cada operação"><h2>Ver a tela como</h2><div class="users-preview-tabs">${data.profiles.map(item => `<button type="button" class="secondary" data-user-view="${item.key}" aria-pressed="false">${escapeHtml(item.label)}</button>`).join('')}</div><div class="ov" id="user-view"></div></section>`;
  $('user-new').onclick = () => userModal('Novo usuário', `<div class="grid"><label>Usuário<input name="username" maxlength="64" pattern="[A-Za-z0-9._\\-]+" title="Letras sem acento, números, ponto, hífen ou sublinhado" autocomplete="off" required></label>
    <label>O que acessa<select name="profile" required>${data.profiles.map(item => `<option value="${item.key}">${escapeHtml(item.label)} · ${escapeHtml(item.summary)}</option>`).join('')}</select></label>${passwordField}</div>`, async form => {
    const password = userPassword(form);
    await request('/api/users', { method: 'POST', body: JSON.stringify({ username: form.get('username'), profile: form.get('profile'), password }) });
  });
  $('content').querySelectorAll('[data-user-password]').forEach(button => {
    const name = button.dataset.userPassword;
    button.onclick = () => userModal('Nova senha de ' + name, `<p>Os acessos abertos de ${escapeHtml(name)} são encerrados.</p><div class="grid">${passwordField}</div>`, async form => {
      const password = userPassword(form);
      await request(`/api/users/${encodeURIComponent(name)}/password`, { method: 'PUT', body: JSON.stringify({ password }) });
    });
  });
  $('content').querySelectorAll('[data-user-access]').forEach(button => {
    const item = data.items.find(entry => entry.username === button.dataset.userAccess);
    button.onclick = () => userModal((item.enabled ? 'Bloquear ' : 'Liberar ') + item.username, `<p>${item.enabled ? 'O usuário sai do sistema agora e não consegue mais entrar. Dá para liberar depois.' : 'O usuário volta a entrar com a senha que já tinha.'}</p>`,
      () => request(`/api/users/${encodeURIComponent(item.username)}/access`, { method: 'PUT', body: JSON.stringify({ enabled: !item.enabled }) }));
  });
  $('content').querySelectorAll('[data-user-view]').forEach(button => {
    button.onclick = async () => {
      $('content').querySelectorAll('[data-user-view]').forEach(other => other.setAttribute('aria-pressed', String(other === button)));
      $('user-view').innerHTML = '<p role="status">Carregando…</p>';
      try {
        const board = await request('/api/operator/board?profile=' + button.dataset.userView);
        if ($('user-view') && button.getAttribute('aria-pressed') === 'true') $('user-view').innerHTML = OperatorView.markup(board, true);
      } catch (error) { if ($('user-view')) $('user-view').textContent = error.message; }
    };
  });
}
