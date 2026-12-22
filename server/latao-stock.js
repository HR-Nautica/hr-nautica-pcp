import { transaction } from './database.js';
import { CatalogError } from './product-catalog.js';

// Estoque de latão em metros, por diâmetro (decisões do responsável em 22/12/2026):
// entrada pelo recebimento da OC com nota fiscal, baixa ao finalizar a OP de bucha, ajuste manual auditado.
// null = estoque não informado: nunca é tratado como zero para sugerir compra.
export const LATAO_STOCK_KEY = 'hrn_latao_stock_v1';
const PLANILHA_KEY = 'hrn_bucha_planilha_v1', SETTINGS_KEY = 'hrn_bucha_settings_v1', ORDER_PREFIX = 'hrn_helice_order_v1:';
const LOCK = "SELECT pg_advisory_xact_lock(hashtext('latao-stock-v1'))";
const MAX_MOVEMENTS = 300;
export const roundMeters = value => Math.round(Number(value) * 1000) / 1000;

async function readState(client, key) {
  const row = (await client.query('SELECT value,version FROM public.app_state WHERE key=$1', [key])).rows[0];
  return row ? { value: JSON.parse(row.value), version: Number(row.version) } : null;
}

// Saldo por diâmetro: movimentado no sistema; antes da 1ª movimentação, o informado na tela ou o da planilha.
export async function readLataoStock(client) {
  const [record, planilha, settings] = [await readState(client, LATAO_STOCK_KEY), await readState(client, PLANILHA_KEY), await readState(client, SETTINGS_KEY)];
  const parameters = settings?.value?.parameters ?? {}, latao = planilha?.value?.latao ?? [], pieces = planilha?.value?.pieces ?? [];
  // A tela antiga salvava o diâmetro sem as aspas (3/4 em vez de 3/4"): aproveitar o que já tinha sido digitado.
  const typed = diameter => parameters.latao?.[diameter] ?? parameters.latao?.[diameter.split('"')[0]] ?? null;
  const balances = {}, skus = {};
  for (const entry of latao) {
    balances[entry.diameter] = typed(entry.diameter) ?? entry.stock_m ?? null;
    skus[entry.diameter] = entry.sku ?? null;
  }
  for (const piece of pieces) balances[piece.diameter] ??= typed(piece.diameter);
  Object.assign(balances, record?.value?.balances ?? {});
  return { balances, skus, pieces, buchas: planilha?.value?.buchas ?? [], movements: record?.value?.movements ?? [], version: record?.version ?? 0,
    barMeters: parameters.barMeters ?? 3, allowanceMm: parameters.allowanceMm ?? 4 };
}

// changes: [{ diameter, delta }] ou [{ diameter, set }]. Usar sempre dentro de uma transação.
export async function moveLatao(client, changes, { type, actor, reference = null, invoice = null, notes = '', expectedVersion = null }) {
  await client.query(LOCK);
  const stock = await readLataoStock(client);
  if (expectedVersion !== null && stock.version !== expectedVersion) throw new CatalogError('O estoque de latão mudou. Recarregue a tela antes de salvar.', 'LATAO_STOCK_CONFLICT', 409);
  const at = new Date().toISOString(), applied = [];
  for (const change of changes) {
    const previous = stock.balances[change.diameter] ?? null;
    // Baixa sem estoque informado: registra o consumo e mantém "não informado" (não inventa saldo).
    const current = change.set !== undefined ? (change.set === null ? null : roundMeters(change.set))
      : previous === null && change.delta < 0 ? null : roundMeters((previous ?? 0) + change.delta);
    stock.balances[change.diameter] = current;
    applied.push({ type, diameter: change.diameter, sku: stock.skus[change.diameter] ?? null, meters: change.delta === undefined ? null : roundMeters(change.delta),
      previous, current, reference, invoice, notes, actor, at });
  }
  if (!applied.length) return applied;
  const value = JSON.stringify({ balances: stock.balances, movements: [...applied].reverse().concat(stock.movements).slice(0, MAX_MOVEMENTS) });
  const saved = await client.query('INSERT INTO public.app_state(key,value,version,updated_at) VALUES($1,$2,1,clock_timestamp()) ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value,version=app_state.version+1,updated_at=clock_timestamp() RETURNING version', [LATAO_STOCK_KEY, value]);
  await client.query('INSERT INTO public.audit_log(state_key,action,version,payload,actor,created_at) VALUES($1,$2,$3,$4,$5,clock_timestamp())',
    [LATAO_STOCK_KEY, { entrada: 'LATAO_IN', baixa: 'LATAO_OUT', ajuste: 'LATAO_ADJUST' }[type], saved.rows[0].version, JSON.stringify(applied), actor]);
  return applied;
}

export async function adjustLataoStock(input, actor) {
  if (typeof actor !== 'string' || !actor.trim() || actor.length > 100) throw new CatalogError('Usuário inválido.');
  const version = input?.version, entries = Object.entries(input?.balances ?? {});
  if (!Number.isInteger(version) || version < 0) throw new CatalogError('Versão do estoque de latão inválida.');
  if (!entries.length) throw new CatalogError('Nenhum estoque de latão alterado.');
  for (const [diameter, meters] of entries) {
    if (meters !== null && (typeof meters !== 'number' || !Number.isFinite(meters) || meters < 0 || meters > 1e6)) throw new CatalogError(`Estoque de latão inválido para ${String(diameter).slice(0, 20)}.`);
  }
  return transaction(async client => {
    await client.query(LOCK);
    const { balances } = await readLataoStock(client);
    for (const [diameter] of entries) if (!(diameter in balances)) throw new CatalogError(`Diâmetro de latão desconhecido: ${String(diameter).slice(0, 20)}.`);
    return moveLatao(client, entries.map(([diameter, set]) => ({ diameter, set })), { type: 'ajuste', actor, notes: 'Ajuste manual', expectedVersion: version });
  });
}

// Peças do lote que gastaram latão: tudo o que entrou menos o que foi separado em outros lotes (que baixam o seu). Refugo conta.
export const lotPieces = order => Math.max(0, (order.quantity ?? order.remaining_quantity ?? 0)
  - (order.events ?? []).filter(event => event.action === 'report').reduce((sum, event) => sum + (event.waiting ?? 0), 0));
// Peças que já estavam usinadas na carga inicial (Para vulcanizar / Retrabalho): o latão saiu antes de o sistema controlar.
export const alreadyMachined = root => root?.origin?.type === 'planilha_estoque';
export function rootOrder(order, byId) {
  let current = order;
  for (const seen = new Set(); current.parent_id && byId.has(current.parent_id) && !seen.has(current.id);) { seen.add(current.id); current = byId.get(current.parent_id); }
  return current;
}

export async function consumeLataoForOrder(client, order, actor) {
  let root = order;
  for (let depth = 0; root.parent_id && depth < 50; depth++) {
    const row = (await client.query(`SELECT value FROM public.app_state WHERE key LIKE '${ORDER_PREFIX}%' AND value::jsonb->>'id'=$1`, [root.parent_id])).rows[0];
    if (!row) break;
    root = JSON.parse(row.value);
  }
  const pieces = lotPieces(order);
  if (alreadyMachined(root) || !pieces) return [];
  await client.query(LOCK);
  const stock = await readLataoStock(client);
  const code = String(order.sku ?? '').trim().toUpperCase(), changes = new Map();
  for (const piece of stock.pieces.filter(entry => entry.bucha_code === code)) {
    changes.set(piece.diameter, (changes.get(piece.diameter) ?? 0) - pieces * (piece.length_mm + stock.allowanceMm) / 1000);
  }
  return moveLatao(client, [...changes].map(([diameter, delta]) => ({ diameter, delta: roundMeters(delta) })), { type: 'baixa', actor, reference: order.number, notes: `${order.sku} · ${pieces} pç` });
}
