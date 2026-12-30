import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';
import { config } from './config.js';
import { transaction, withConnection } from './database.js';
import { CatalogError } from './product-catalog.js';
import { readControl } from './consumo-stock.js';
import { attachTinyStockMetrics } from './tiny-stock-metrics.js';
import { exportedAt, pcpFields } from './tiny-stock-sync.js';
import { TinyError, createTinyClient, loginUrl, reachesTiny, readTinyPosition, requestToken } from './tiny-api.js';

// Tiny automático, em modo comparação (autorizado pelo responsável em 30/12/2026): todo dia às 7h, e depois de cada Atualizar PCP,
// lê estoque e vendido no Tiny e compara com o que veio da planilha. Nada aqui grava estoque nem vendido.
export const TINY_CONNECTION_KEY = 'hrn_tiny_conexao_v1', TINY_RUNS_KEY = 'hrn_tiny_comparacao_v1';
const HOUR = 7, ATTEMPTS = 3, RETRY_MS = 15 * 60000, STALE_MS = 25 * 60000, RENEW_MS = 6 * 3600000, LOGIN_MS = 15 * 60000, MAX_RUNS = 60, MAX_ROWS = 500;
const dependencies = { fetch: (...args) => globalThis.fetch(...args), sleep: undefined };
export const setTinyDependencies = values => Object.assign(dependencies, values);

// Client Secret e tokens ficam cifrados no banco, com chave derivada do segredo do servidor.
function secretKey() {
  if (Buffer.byteLength(config.proxySharedSecret) < 32) throw new CatalogError('O servidor não tem a chave para guardar o acesso ao Tiny.', 'TINY_KEY_MISSING', 503);
  return Buffer.from(hkdfSync('sha256', config.proxySharedSecret, 'hr-nautica', 'tiny-conexao-v1', 32));
}
export function seal(value) {
  const iv = randomBytes(12), cipher = createCipheriv('aes-256-gcm', secretKey(), iv), body = Buffer.concat([cipher.update(JSON.stringify(value), 'utf8'), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64');
}
export function unseal(text) {
  const data = Buffer.from(text, 'base64'), decipher = createDecipheriv('aes-256-gcm', secretKey(), data.subarray(0, 12));
  decipher.setAuthTag(data.subarray(12, 28));
  try { return JSON.parse(Buffer.concat([decipher.update(data.subarray(28)), decipher.final()]).toString('utf8')); }
  catch { throw new TinyError('O acesso ao Tiny guardado não pode mais ser lido. Conecte de novo.', 'TINY_REFUSED'); }
}

const lock = (client, name) => client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [name]);
const read = async (client, key) => { const row = (await client.query('SELECT value FROM public.app_state WHERE key=$1', [key])).rows[0]; return row ? JSON.parse(row.value) : null; };
const save = async (client, key, value) => (await client.query('INSERT INTO public.app_state(key,value,version,updated_at) VALUES($1,$2,1,clock_timestamp()) ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value,version=app_state.version+1,updated_at=clock_timestamp() RETURNING version', [key, JSON.stringify(value)])).rows[0].version;
const audit = (client, action, version, payload, actor) => client.query('INSERT INTO public.audit_log(state_key,action,version,payload,actor,created_at) VALUES($1,$2,$3,$4,$5,clock_timestamp())', [TINY_CONNECTION_KEY, action, version, JSON.stringify(payload), actor]);
const readRuns = async client => await read(client, TINY_RUNS_KEY) ?? { running: null, runs: [], result: null };
const isRunning = (state, now) => Boolean(state.running) && now - Date.parse(state.running.at) < STALE_MS;

// Primeiro passo: guarda as chaves e devolve o endereço de login do Tiny.
export async function beginTinyLogin({ clientId, clientSecret, redirectUri } = {}, actor) {
  const id = String(clientId ?? '').trim(), secret = String(clientSecret ?? '').trim(), url = URL.canParse(String(redirectUri)) ? new URL(redirectUri) : null;
  if (!id || !secret || id.length > 300 || secret.length > 300) throw new CatalogError('Informe o Client ID e o Client Secret.');
  if (!url || !['http:', 'https:'].includes(url.protocol) || url.pathname !== '/tiny' || url.search || url.hash) throw new CatalogError('Endereço de retorno inválido.');
  const state = randomBytes(24).toString('hex');
  await transaction(async client => {
    await lock(client, 'tiny-conexao-v1');
    await save(client, TINY_CONNECTION_KEY, { ...await read(client, TINY_CONNECTION_KEY), pending: seal({ state, clientId: id, clientSecret: secret, redirectUri: url.href, actor, at: Date.now() }) });
  });
  return { url: loginUrl({ clientId: id, redirectUri: url.href, state }) };
}
// Segundo passo: o Tiny devolveu a pessoa para /tiny com o código.
export async function finishTinyLogin({ code, state } = {}, actor) {
  return transaction(async client => {
    await lock(client, 'tiny-conexao-v1');
    const saved = await read(client, TINY_CONNECTION_KEY), pending = saved?.pending && unseal(saved.pending);
    if (!pending || pending.state !== state || pending.actor !== actor || Date.now() - pending.at > LOGIN_MS || typeof code !== 'string' || !code) throw new CatalogError('Esta autorização não vale mais. Comece de novo em Atualizar PCP.', 'TINY_LOGIN_STALE', 409);
    const { clientId, clientSecret, redirectUri } = pending;
    const tokens = await requestToken({ grant_type: 'authorization_code', client_id: clientId, client_secret: clientSecret, redirect_uri: redirectUri, code }, dependencies);
    const now = new Date().toISOString();
    const version = await save(client, TINY_CONNECTION_KEY, { connected_by: actor, connected_at: now, renewed_at: now, expired: false, secret: seal(sessionOf(clientId, clientSecret, tokens)) });
    await audit(client, 'TINY_CONECTAR', version, {}, actor);
    return { connected: true };
  });
}
const sessionOf = (clientId, clientSecret, tokens) => ({ clientId, clientSecret, access: tokens.access_token, refresh: tokens.refresh_token, until: Date.now() + (Number(tokens.expires_in) || 0) * 1000 });
export async function disconnectTiny(actor) {
  return transaction(async client => {
    await lock(client, 'tiny-conexao-v1');
    await audit(client, 'TINY_DESCONECTAR', await save(client, TINY_CONNECTION_KEY, {}), {}, actor);
    return { connected: false };
  });
}
// O refresh token vale 1 dia e é trocado a cada uso: a trava impede duas renovações com o mesmo.
async function accessToken(force = false) {
  const result = await transaction(async client => {
    await lock(client, 'tiny-conexao-v1');
    const saved = await read(client, TINY_CONNECTION_KEY);
    if (!saved?.secret || saved.expired) throw new CatalogError('O Tiny não está conectado.', 'TINY_DISCONNECTED', 409);
    const session = unseal(saved.secret);
    if (!force && session.until - Date.now() > 5 * 60000) return { token: session.access };
    try {
      const tokens = await requestToken({ grant_type: 'refresh_token', client_id: session.clientId, client_secret: session.clientSecret, refresh_token: session.refresh }, dependencies);
      await save(client, TINY_CONNECTION_KEY, { ...saved, renewed_at: new Date().toISOString(), secret: seal(sessionOf(session.clientId, session.clientSecret, tokens)) });
      return { token: tokens.access_token };
    } catch (error) {
      if (error.code !== 'TINY_REFUSED') throw error;
      await save(client, TINY_CONNECTION_KEY, { ...saved, expired: true });
      return { error };
    }
  });
  if (result.error) throw result.error;
  return result.token;
}

const equal = (a, b) => Math.abs(a - b) < 1e-6, number = value => value === null || value === undefined ? null : Number(value);
// Compara a leitura do Tiny com o que o Atualizar PCP deixou no sistema. Só lê.
export async function compareWithPcp(client, position) {
  const products = (await client.query("SELECT id,primary_sku,primary_sku_normalized,description,tiny_import_enabled,source_metadata,item_type,family FROM public.master_items WHERE status='active' ORDER BY primary_sku")).rows;
  const every = new Set((await client.query('SELECT primary_sku_normalized AS sku FROM public.master_items')).rows.map(row => row.sku));
  await attachTinyStockMetrics(client, products);
  const control = await readControl(client);
  const last = (await client.query(`SELECT source_name AS file,imported_at AS at,result->>'position' AS position,result->'missingStock' AS missing FROM public.product_catalog_imports
    WHERE source_schema='tiny_stock_v1' AND status='completed' AND item_count>0 ORDER BY imported_at DESC,id DESC LIMIT 1`)).rows[0];
  const offSheet = new Set((last?.missing ?? []).map(item => item.sku)), rows = [], missing = [], untagged = [], count = { stock: 0, stock_equal: 0, sold: 0, sold_equal: 0 };
  for (const product of products) {
    const sku = product.primary_sku_normalized, fields = pcpFields(product, control), item = { sku: product.primary_sku, description: product.description };
    const physical = fields.includes('physical_quantity') && product.stock_authority === 'tiny_import' ? number(product.physical_quantity) : null, sold = fields.includes('expected_outgoing_quantity') ? number(product.expected_outgoing_quantity) : null;
    const stock = position.stock.get(sku) ?? null, sale = position.sold.get(sku), quantity = sale?.quantity ?? 0;
    if (offSheet.has(product.primary_sku) && position.stock.has(sku)) untagged.push(item);
    let different = false;
    if (physical !== null && stock === null) missing.push({ ...item, physical });
    if (physical !== null && stock !== null) { count.stock++; if (equal(physical, stock)) count.stock_equal++; else different = true; }
    if (sold !== null) { count.sold++; if (equal(sold, quantity)) count.sold_equal++; else different = true; }
    if (different) rows.push({ ...item, physical, tiny_physical: physical === null ? null : stock, sold, tiny_sold: sold === null ? null : quantity, natures: sale?.natures ?? {} });
  }
  const gap = row => Math.abs((row.sold ?? 0) - (row.tiny_sold ?? 0)) * 1e6 + Math.abs((row.physical ?? 0) - (row.tiny_physical ?? row.physical ?? 0));
  rows.sort((a, b) => gap(b) - gap(a) || a.sku.localeCompare(b.sku, 'pt-BR'));
  const unregistered = [...position.sold].filter(([sku]) => !every.has(sku)).map(([sku, entry]) => ({ sku, description: entry.description, quantity: entry.quantity }));
  const cut = list => list.slice(0, MAX_ROWS);
  return { read_at: position.at, orders: position.orders, without_sku: position.withoutSku, repeated: cut(position.repeated), sheet: last ? { file: last.file, at: last.position ?? exportedAt(last.file, new Date(last.at)) ?? new Date(last.at).toISOString() } : null,
    count, differences: rows.length, rows: cut(rows), missing: cut(missing), untagged: cut(untagged), unregistered: cut(unregistered) };
}

// Reserva a vez e lê em segundo plano: a busca leva alguns minutos. `done` termina quando o resultado foi gravado.
export async function startTinyComparison(trigger, actor) {
  const at = new Date().toISOString();
  await transaction(async client => {
    await lock(client, 'tiny-comparacao-v1');
    const connection = await read(client, TINY_CONNECTION_KEY), state = await readRuns(client);
    if (!connection?.secret || connection.expired) throw new CatalogError('O Tiny não está conectado.', 'TINY_DISCONNECTED', 409);
    if (isRunning(state, Date.now())) throw new CatalogError('Já há uma busca em andamento.', 'TINY_RUNNING', 409);
    await save(client, TINY_RUNS_KEY, { ...state, running: { at, trigger, by: actor } });
  });
  const finish = async (run, result) => transaction(async client => {
    await lock(client, 'tiny-comparacao-v1');
    const state = await readRuns(client);
    // Outra busca assumiu depois que esta passou do tempo.
    if (state.running?.at !== at) return;
    await save(client, TINY_RUNS_KEY, { running: null, runs: [{ at, finished_at: new Date().toISOString(), trigger, by: actor, ...run }, ...state.runs].slice(0, MAX_RUNS), result: result ?? state.result });
  });
  const work = async () => {
    try {
      const client = createTinyClient({ token: accessToken, ...dependencies }), position = await readTinyPosition(client);
      const result = await withConnection(connection => compareWithPcp(connection, position));
      await finish({ ok: true, count: result.count, differences: result.differences, sheet_at: result.sheet?.at ?? null }, { ...result, trigger });
    } catch (error) {
      if (!(error instanceof CatalogError)) console.error('[TINY]', error.code || error.name);
      await finish({ ok: false, error: error instanceof CatalogError ? error.message : 'Erro interno na comparação.' });
    }
  };
  return { started: true, done: work().catch(error => console.error('[TINY]', error.code || error.name)) };
}

export async function getTinyStatus() {
  const { connection, state } = await withConnection(async client => ({ connection: await read(client, TINY_CONNECTION_KEY), state: await readRuns(client) }));
  const connected = Boolean(connection?.secret) && !connection.expired;
  return { connected, expired: Boolean(connection?.expired), connected_by: connection?.connected_by ?? null, connected_at: connection?.connected_at ?? null, hour: HOUR,
    internet: connected ? null : await reachesTiny(dependencies), running: isRunning(state, Date.now()) ? state.running : null, runs: state.runs, result: state.result };
}

const localTime = now => { const [day, hour] = new Date(now).toLocaleString('sv-SE', { timeZone: 'America/Sao_Paulo' }).split(' '); return { day, hour: Number(hour.slice(0, 2)) }; };
// Hora de buscar? Uma vez por dia a partir das 7h; se o servidor estava desligado, busca quando voltar. Falhou: tenta até 3 vezes.
export function isDue(runs, now) {
  const today = localTime(now);
  if (today.hour < HOUR) return false;
  const daily = runs.filter(run => run.trigger === 'diario' && localTime(run.at).day === today.day);
  return !daily.some(run => run.ok) && daily.length < ATTEMPTS && (!daily.length || now - Date.parse(daily[0].finished_at) >= RETRY_MS);
}
export async function tickTiny(now = Date.now()) {
  const { connection, state } = await withConnection(async client => ({ connection: await read(client, TINY_CONNECTION_KEY), state: await readRuns(client) }));
  if (!connection?.secret || connection.expired) return null;
  if (now - Date.parse(connection.renewed_at) >= RENEW_MS) await accessToken(true);
  return !isRunning(state, now) && isDue(state.runs, now) ? startTinyComparison('diario', 'sistema') : null;
}
export function scheduleTiny() {
  let busy = false;
  const timer = setInterval(async () => {
    if (busy) return;
    busy = true;
    try { await tickTiny(); } catch (error) { console.error('[TINY]', error.code || error.name); } finally { busy = false; }
  }, 60000);
  timer.unref();
  return () => clearInterval(timer);
}
