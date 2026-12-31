import { transaction } from './database.js';
import { CatalogError } from './product-catalog.js';

// Estoque de latão em metros, por diâmetro (decisões do responsável em 22/12/2026):
// entrada pelo recebimento da OC com nota fiscal, baixa ao apontar a Usinagem da bucha, ajuste manual auditado.
// null = estoque não informado: nunca é tratado como zero para sugerir compra.
export const LATAO_STOCK_KEY = 'hrn_latao_stock_v1';
const PLANILHA_KEY = 'hrn_bucha_planilha_v1', SETTINGS_KEY = 'hrn_bucha_settings_v1';
const LOCK = "SELECT pg_advisory_xact_lock(hashtext('latao-stock-v1'))";
const MAX_MOVEMENTS = 300;
// Diâmetro em polegadas, como na tela Buchas: 3/4", 1", 1.1/8".
export function brassInches(diameter) {
  const text = String(diameter ?? '').replace(/["']/g, ' ').trim(), found = /^(?:(\d+)[\s.]+)?(\d+)\/([1-9]\d*)$/.exec(text);
  return found ? Number(found[1] ?? 0) + Number(found[2]) / Number(found[3]) : /^[1-9]\d*$/.test(text) ? Number(text) : null;
}
// Peso teórico da barra redonda: π/4 × d² × 8,5 g/cm³.
export function brassKgPerMeter(diameter) {
  const inches = brassInches(diameter);
  return inches ? Math.PI / 4 * (inches * 25.4) ** 2 * 8.5 / 1000 : null;
}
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
    // Somar a entrada a um estoque não informado faria dela o saldo inteiro (auditoria de 27/12/2026, M4).
    if (previous === null && change.delta > 0) throw new CatalogError(`Informe primeiro o estoque atual do latão ${stock.skus[change.diameter] ?? change.diameter}, sem contar esta entrega, em Análise de Produção → Buchas (0 se não houver). Depois registre a entrada.`, 'LATAO_STOCK_UNKNOWN', 409);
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
    [LATAO_STOCK_KEY, { entrada: 'LATAO_IN', baixa: 'LATAO_OUT', ajuste: 'LATAO_ADJUST', estorno: 'LATAO_ESTORNO' }[type], saved.rows[0].version, JSON.stringify(applied), actor]);
  return applied;
}

// Estorno de um registro da Usinagem (order-revert.js): devolve os metros baixados. Diâmetro sem estoque informado continua assim.
export async function returnLatao(client, items, { actor, reference, notes }) {
  const { balances } = await readLataoStock(client);
  return moveLatao(client, items.filter(item => (balances[item.diameter] ?? null) !== null).map(item => ({ diameter: item.diameter, delta: item.quantity })), { type: 'estorno', actor, reference, notes });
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

// Única baixa de latão do processo (decisão do responsável em 22/12/2026): o apontamento da Usinagem.
// pieces = peças que passaram pelo corte (aprovadas, refugo e retrabalho); as em espera baixam quando forem apontadas.
export async function consumeLatao(client, order, pieces, actor) {
  if (!pieces) return [];
  await client.query(LOCK);
  const stock = await readLataoStock(client);
  const code = String(order.sku ?? '').trim().toUpperCase(), changes = new Map();
  for (const piece of stock.pieces.filter(entry => entry.bucha_code === code)) {
    changes.set(piece.diameter, (changes.get(piece.diameter) ?? 0) - pieces * (piece.length_mm + stock.allowanceMm) / 1000);
  }
  return moveLatao(client, [...changes].map(([diameter, delta]) => ({ diameter, delta: roundMeters(delta) })), { type: 'baixa', actor, reference: order.number, notes: `${order.sku} · ${pieces} pç` });
}
