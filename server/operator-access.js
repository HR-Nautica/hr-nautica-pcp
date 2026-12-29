import argon2 from 'argon2';
import { transaction, withConnection } from './database.js';
import { CatalogError } from './product-catalog.js';

// Acesso restrito à própria operação (pedido do responsável em 23/12/2026). O perfil define o que a conta vê e registra.
// `stages`: o que a conta vê e registra; `follow`: o que só acompanha depois de registrar.
// `receives`: itens comprados que são conferidos onde a conta trabalha; ela dá a entrada (29/12/2026).
// `supplies`: de quem são as ordens de suprimentos que a conta consulta, com a divisão dos PDFs da planilha (23/12/2026).
export const OPERATOR_PROFILES = Object.freeze({
  codan: Object.freeze({ label: 'CODAN', summary: 'Hélices: Estoque bruto, usinagem e envio para a pintura', kind: 'helice', stages: Object.freeze([5, 4, 3]) }),
  danilo: Object.freeze({ label: 'Danilo', summary: 'Buchas em vulcanização e ordens de suprimentos', kind: 'bucha', stages: Object.freeze(['vulcanizacao']), follow: 'recebimento', supplies: who => who.startsWith('DANILO') }),
  sheila: Object.freeze({ label: 'Sheila', summary: 'Ordens de suprimentos, entrada do que chega e contagem de materiais', kind: 'suprimento', stages: Object.freeze([]), counts: true, receives: 'sheila', supplies: who => who === 'SHEILA' || who === 'DANILO E MONTAGEM' })
});
// A conta fica em auth_users sempre com active=false: sem um registro de acesso válido aqui, ninguém entra com ela.
// Assim a falta do registro (ou uma versão antiga do sistema) nega o acesso, em vez de liberar tudo.
export const OPERATOR_PREFIX = 'hrn_operator_v1:';

export function effectiveAccess(row) {
  if (!row || row.operator_access === null || row.operator_access === undefined) return row;
  let access = null;
  try { access = typeof row.operator_access === 'string' ? JSON.parse(row.operator_access) : row.operator_access; } catch { /* registro inválido: sem acesso */ }
  const valid = access?.enabled === true && Object.hasOwn(OPERATOR_PROFILES, access.profile ?? '');
  return { ...row, role: 'operator', profile: valid ? access.profile : null, active: valid };
}

// Tudo o que não é da área do operador exige administrador.
export function requireAdmin(req, res, next) {
  return req.auth?.role === 'admin' ? next() : res.status(403).json({ ok: false, code: 'OPERATOR_FORBIDDEN', error: 'Seu usuário não tem acesso a esta informação.' });
}

const validUsername = value => {
  const username = String(value ?? '').trim().toLowerCase();
  if (!/^[a-z0-9._-]{1,64}$/.test(username)) throw new CatalogError('Usuário: use letras sem acento, números, ponto, hífen ou sublinhado.');
  return username;
};
const validPassword = value => {
  if (typeof value !== 'string' || value.length < 10 || value.length > 200) throw new CatalogError('A senha temporária deve ter ao menos 10 caracteres.');
  return value;
};
const audit = (client, key, action, version, payload, actor) => client.query(
  'INSERT INTO public.audit_log(state_key,action,version,payload,actor,created_at) VALUES($1,$2,$3,$4,$5,clock_timestamp())', [key, action, version, JSON.stringify(payload), actor]);
const revokeSessions = (client, userId) => client.query('UPDATE public.auth_sessions SET revoked_at=clock_timestamp() WHERE user_id=$1 AND revoked_at IS NULL', [userId]);
async function lockOperator(client, username) {
  const row = (await client.query('SELECT value,version FROM public.app_state WHERE key=$1 FOR UPDATE', [OPERATOR_PREFIX + username])).rows[0];
  if (!row) throw new CatalogError('Usuário não encontrado.', 'OPERATOR_NOT_FOUND', 404);
  return { ...row, access: JSON.parse(row.value) };
}

export async function listOperators() {
  const rows = await withConnection(client => client.query(`SELECT s.value,u.username,u.must_change_password,
      (SELECT max(a.created_at) FROM public.auth_sessions a WHERE a.user_id=u.id) AS last_login
    FROM public.app_state s JOIN public.auth_users u ON s.key=$1||u.username ORDER BY u.username`, [OPERATOR_PREFIX]));
  return {
    profiles: Object.entries(OPERATOR_PROFILES).map(([key, { label, summary }]) => ({ key, label, summary })),
    items: rows.rows.map(row => {
      const access = JSON.parse(row.value);
      return { username: row.username, profile: access.profile, enabled: access.enabled === true, must_change_password: row.must_change_password, last_login: row.last_login, created_by: access.created_by, created_at: access.created_at };
    })
  };
}

export async function createOperator(input, actor) {
  const username = validUsername(input?.username), password = validPassword(input?.password), profile = String(input?.profile ?? '');
  if (!Object.hasOwn(OPERATOR_PROFILES, profile)) throw new CatalogError('Escolha o que o usuário vai acessar.');
  const hash = await argon2.hash(password, { type: argon2.argon2id });
  await transaction(async client => {
    const user = (await client.query(`INSERT INTO public.auth_users(username,password_hash,must_change_password,active) VALUES($1,$2,true,false)
      ON CONFLICT(username) DO NOTHING RETURNING id`, [username, hash])).rows[0];
    if (!user) throw new CatalogError('Já existe um usuário com este nome. Escolha outro.', 'OPERATOR_EXISTS', 409);
    const access = { profile, enabled: true, created_by: actor, created_at: new Date().toISOString() };
    await client.query('INSERT INTO public.app_state(key,value,version,updated_at) VALUES($1,$2,1,clock_timestamp())', [OPERATOR_PREFIX + username, JSON.stringify(access)]);
    await audit(client, OPERATOR_PREFIX + username, 'CREATE_OPERATOR', 1, access, actor);
  });
  return listOperators();
}

// Nova senha temporária: encerra as sessões abertas e exige a troca no próximo acesso.
export async function resetOperatorPassword(name, input, actor) {
  const username = validUsername(name), hash = await argon2.hash(validPassword(input?.password), { type: argon2.argon2id });
  await transaction(async client => {
    const { version } = await lockOperator(client, username);
    const user = (await client.query(`UPDATE public.auth_users SET password_hash=$2,must_change_password=true,failed_login_attempts=0,locked_until=NULL,updated_at=clock_timestamp()
      WHERE username=$1 RETURNING id`, [username, hash])).rows[0];
    await revokeSessions(client, user.id);
    await audit(client, OPERATOR_PREFIX + username, 'RESET_PASSWORD', version, { username }, actor);
  });
  return listOperators();
}

export async function setOperatorEnabled(name, input, actor) {
  const username = validUsername(name);
  if (typeof input?.enabled !== 'boolean') throw new CatalogError('Informe se o acesso fica liberado ou bloqueado.');
  await transaction(async client => {
    const { access, version } = await lockOperator(client, username);
    if (access.enabled === input.enabled) return;
    const next = { ...access, enabled: input.enabled };
    await client.query('UPDATE public.app_state SET value=$2,version=version+1,updated_at=clock_timestamp() WHERE key=$1', [OPERATOR_PREFIX + username, JSON.stringify(next)]);
    if (!next.enabled) await revokeSessions(client, (await client.query('SELECT id FROM public.auth_users WHERE username=$1', [username])).rows[0].id);
    await audit(client, OPERATOR_PREFIX + username, next.enabled ? 'UNLOCK_OPERATOR' : 'BLOCK_OPERATOR', Number(version) + 1, next, actor);
  });
  return listOperators();
}
