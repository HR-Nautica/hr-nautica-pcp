import { transaction } from './database.js';
import { CatalogError } from './product-catalog.js';

// Liga de alumínio dos brutos de produção própria (pedido do responsável em 23/12/2026), em kg; a tela mostra em toneladas.
// Entrada informada na chegada; baixa ao registrar a fundição; ajuste manual auditado. null = estoque não informado: não vira zero.
export const LIGA_STOCK_KEY = 'hrn_liga_stock_v1', LIGA_WEIGHTS_KEY = 'hrn_liga_pesos_v1';
const LOCK = "SELECT pg_advisory_xact_lock(hashtext('liga-stock-v1'))";
const MAX_MOVEMENTS = 300, MAX_ENTRY_TONS = 100;
export const roundKg = value => Math.round(Number(value) * 1000) / 1000;
const codeOf = value => String(value ?? '').trim().toUpperCase();

// Peso por peça da aba BRUTO (coluna Peso) da PCP_18.12.26, até ser alterado na tela. A COQUILHA 23 não tem peso na planilha.
export const LIGA_DEFAULT_WEIGHTS = Object.freeze({
  'COQUILHA 02': 0.762, 'COQUILHA 03': 0.772, 'COQUILHA 04': 1.326, 'COQUILHA 05': 1.176, 'COQUILHA 06': 0.767, 'COQUILHA 07': 1.352,
  'COQUILHA 08': 3, 'COQUILHA 09': 0.677, 'COQUILHA 10': 1.172, 'COQUILHA 11': 0.763, 'COQUILHA 12': 1.159, 'COQUILHA 13': 1.138,
  'COQUILHA 14': 1.116, 'COQUILHA 15': 1.167, 'COQUILHA 16': 1.167, 'COQUILHA 17': 1.167, 'COQUILHA 18': 0.942, 'COQUILHA 19': 1.167,
  'COQUILHA 20': 1.107, 'COQUILHA 21': 0.945, 'COQUILHA 22': 3, INJETADA: 0.757
});

export async function readLiga(client) {
  const rows = (await client.query('SELECT key,value,version FROM public.app_state WHERE key=ANY($1::text[])', [[LIGA_STOCK_KEY, LIGA_WEIGHTS_KEY]])).rows;
  const read = key => { const row = rows.find(item => item.key === key); return row ? { ...JSON.parse(row.value), version: Number(row.version) } : null; };
  const stock = read(LIGA_STOCK_KEY), saved = read(LIGA_WEIGHTS_KEY);
  return { balance_kg: stock?.balance_kg ?? null, movements: stock?.movements ?? [], version: stock?.version ?? 0,
    weights: { ...LIGA_DEFAULT_WEIGHTS, ...(saved?.weights ?? {}) }, weightsVersion: saved?.version ?? 0 };
}

// Em produção: peças ainda em Produzindo fundido (as demais já consumiram). A produzir: sugestão de OP da Análise de Brutos.
export function buildLigaPlan({ rows, liga }) {
  const items = rows.filter(row => row.own_production).map(row => {
    const weight = liga.weights[codeOf(row.sku)] ?? null, need = row.need ?? 0, kg = pieces => weight === null ? null : roundKg(pieces * weight);
    return { sku: row.sku, product_id: row.product_id, can_open: row.registered && !row.issue, weight_kg: weight, casting: row.casting, casting_kg: kg(row.casting), need, need_kg: kg(need) };
  }).sort((a, b) => a.sku.localeCompare(b.sku, 'pt-BR', { numeric: true }));
  const sum = field => roundKg(items.reduce((total, item) => total + (item[field] ?? 0), 0));
  const production = sum('casting_kg'), planned = sum('need_kg'), known = liga.balance_kg !== null;
  const after = known ? roundKg(liga.balance_kg - production) : null, final = known ? roundKg(after - planned) : null;
  return { stock_kg: liga.balance_kg, production_kg: production, after_production_kg: after, planned_kg: planned, after_planned_kg: final,
    buy_now_kg: known ? Math.max(0, -after) : null, buy_kg: known ? Math.max(0, -final) : null,
    without_weight: items.filter(item => item.weight_kg === null && (item.casting || item.need)).map(item => item.sku),
    items, movements: liga.movements.slice(0, 30), version: liga.version, weights_version: liga.weightsVersion };
}

const validActor = actor => { if (typeof actor !== 'string' || !actor.trim() || actor.length > 100) throw new CatalogError('Usuário inválido.'); };
const text = (value, max, label) => { const result = String(value ?? '').trim(); if (result.length > max) throw new CatalogError(`${label}: até ${max} caracteres.`); return result; };
async function save(client, key, value, action, payload, actor) {
  const { version } = (await client.query('INSERT INTO public.app_state(key,value,version,updated_at) VALUES($1,$2,1,clock_timestamp()) ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value,version=app_state.version+1,updated_at=clock_timestamp() RETURNING version', [key, JSON.stringify(value)])).rows[0];
  await client.query('INSERT INTO public.audit_log(state_key,action,version,payload,actor,created_at) VALUES($1,$2,$3,$4,$5,clock_timestamp())', [key, action, version, JSON.stringify(payload), actor]);
}
async function move(client, liga, movement, action) {
  const applied = { ...movement, previous_kg: liga.balance_kg, at: new Date().toISOString() };
  await save(client, LIGA_STOCK_KEY, { balance_kg: applied.current_kg, movements: [applied, ...liga.movements].slice(0, MAX_MOVEMENTS) }, action, applied, movement.actor);
  return applied;
}

export async function receiveLiga(input, actor) {
  validActor(actor);
  const tons = input?.tons, requestId = String(input?.requestId ?? '');
  if (typeof tons !== 'number' || !Number.isFinite(tons) || roundKg(tons * 1000) <= 0) throw new CatalogError('Informe quantas toneladas de liga chegaram.');
  if (tons > MAX_ENTRY_TONS) throw new CatalogError(`Entrada acima de ${MAX_ENTRY_TONS} toneladas. Confira: o valor é em toneladas, não em quilos.`);
  if (!/^[a-f0-9]{32}$/.test(requestId)) throw new CatalogError('Identificador da solicitação inválido.');
  const invoice = text(input.invoice, 40, 'Nota fiscal'), notes = text(input.notes, 300, 'Observação'), kg = roundKg(tons * 1000);
  return transaction(async client => {
    await client.query(LOCK);
    const liga = await readLiga(client), previous = liga.movements.find(item => item.request_id === requestId);
    if (previous) {
      if (previous.kg !== kg || previous.actor !== actor) throw new CatalogError('Identificador já usado em outra entrada.', 'LIGA_REQUEST_CONFLICT', 409);
      return { movement: previous, idempotent: true };
    }
    // Somar a entrada a um estoque não informado faria dela o saldo inteiro (auditoria de 27/12/2026, M4).
    if (liga.balance_kg === null) throw new CatalogError('Informe primeiro o estoque atual de liga em Ajustar estoque, sem contar esta chegada (0 se não houver). Depois registre a entrada.', 'LIGA_STOCK_UNKNOWN', 409);
    return { movement: await move(client, liga, { type: 'entrada', kg, current_kg: roundKg(liga.balance_kg + kg), invoice, notes, actor, request_id: requestId }, 'LIGA_IN'), idempotent: false };
  });
}

// Estorno de um registro de fundição (order-revert.js): devolve os quilos baixados.
export async function returnLiga(client, kg, { actor, reference, notes }) {
  const liga = await readLiga(client);
  if (liga.balance_kg === null) return null;
  return move(client, liga, { type: 'estorno', kg, current_kg: roundKg(liga.balance_kg + kg), reference, notes, actor }, 'LIGA_ESTORNO');
}

// Contagem física: define o saldo (inclusive o inicial).
export async function adjustLiga(input, actor) {
  validActor(actor);
  const { tons, version } = input ?? {};
  if (typeof tons !== 'number' || !Number.isFinite(tons) || tons < 0 || tons > 1000) throw new CatalogError('Informe o estoque de liga em toneladas, de 0 a 1.000.');
  if (!Number.isInteger(version) || version < 0) throw new CatalogError('Versão do estoque de liga inválida.');
  const notes = text(input.notes, 300, 'Observação');
  return transaction(async client => {
    await client.query(LOCK);
    const liga = await readLiga(client), current = roundKg(tons * 1000);
    if (liga.version !== version) throw new CatalogError('O estoque de liga mudou. Recarregue a tela antes de salvar.', 'LIGA_STOCK_CONFLICT', 409);
    return { movement: await move(client, liga, { type: 'ajuste', kg: liga.balance_kg === null ? null : roundKg(current - liga.balance_kg), current_kg: current, notes, actor }, 'LIGA_ADJUST') };
  });
}

export async function saveLigaWeights(input, actor) {
  validActor(actor);
  const { version } = input ?? {}, entries = Object.entries(input?.weights ?? {}).map(([code, kg]) => [codeOf(code), kg]);
  if (!Number.isInteger(version) || version < 0) throw new CatalogError('Versão dos pesos inválida.');
  if (!entries.length || entries.length > 100) throw new CatalogError('Nenhum peso alterado.');
  for (const [code, kg] of entries) {
    if (!/^(COQUILHA \d{2}|INJETADA)$/.test(code)) throw new CatalogError('Bruto inválido para o peso de liga.');
    if (typeof kg !== 'number' || !Number.isFinite(kg) || kg <= 0 || kg > 50) throw new CatalogError(`Peso inválido em ${code}: informe em kg, maior que zero e até 50.`);
  }
  return transaction(async client => {
    await client.query(LOCK);
    const liga = await readLiga(client);
    if (liga.weightsVersion !== version) throw new CatalogError('Os pesos foram alterados por outro usuário. Recarregue a tela.', 'LIGA_WEIGHTS_CONFLICT', 409);
    const changed = Object.fromEntries(entries.map(([code, kg]) => [code, roundKg(kg)]));
    await save(client, LIGA_WEIGHTS_KEY, { weights: { ...liga.weights, ...changed } }, 'LIGA_PESOS', changed, actor);
    return { weights: changed };
  });
}

// Baixa ao registrar Produzindo fundido: peças aprovadas × peso, como a planilha (Qtd Produzida × Peso). Refugo volta a ser fundido.
// Sem peso não há baixa; sem estoque informado, registra o consumo e o saldo continua não informado.
export async function consumeLiga(client, order, pieces, actor) {
  if (!pieces) return null;
  await client.query(LOCK);
  const liga = await readLiga(client), weight = liga.weights[codeOf(order.sku)] ?? null;
  if (weight === null) return { kg: null, previous_kg: liga.balance_kg, current_kg: liga.balance_kg };
  const kg = roundKg(pieces * weight), current = liga.balance_kg === null ? null : roundKg(liga.balance_kg - kg);
  const { previous_kg } = await move(client, liga, { type: 'baixa', kg: -kg, current_kg: current, reference: order.number, notes: `${order.sku} · ${pieces} pç`, actor }, 'LIGA_OUT');
  return { kg, weight_kg: weight, previous_kg, current_kg: current };
}
