import { transaction } from './database.js';
import { CatalogError } from './product-catalog.js';
import { FLOW_GATES, flowPlan } from './stage-flow.js';
import { PRODUCTION_STAGES } from './production-stages.js';

// Previsão de entrada no estoque (pedido do responsável em 22/12/2026). Cada processo atende uma fila, na prioridade
// do quadro, no ritmo da capacidade. As operações são juntas: a peça pronta segue no mesmo dia, sem esperar o lote acabar;
// só a Pintura segura cada peça por 2 dias.
// Só leitura: não altera saldo, OP nem prioridade.
export const CAPACITY_KEY = 'hrn_stage_capacity_v1';
// Peças por mês e dias que a peça fica na etapa (0 = sai no mesmo dia), informados pelo responsável; Estoque bruto (3) e Estoque usinado (5) são espera.
export const CAPACITY_DEFAULTS = Object.freeze({
  1: Object.freeze({ monthly: 4000, days: 0 }), 2: Object.freeze({ monthly: 4000, days: 0 }), 4: Object.freeze({ monthly: 4000, days: 0 }),
  6: Object.freeze({ monthly: 4000, days: 2 }), 7: Object.freeze({ monthly: 5000, days: 0 }), 8: Object.freeze({ monthly: 6000, days: 0 })
});
// Dias úteis de segunda a sexta num mês médio.
export const WORK_DAYS_PER_MONTH = 21;
// Parada geral (férias coletivas), primeiro e último dia parados: informada pelo responsável em 22/12/2026, editável na tela.
export const DEFAULT_STOP = Object.freeze({ from: '2026-12-19', to: '2027-01-05' });
// Feriados nacionais de data fixa (mês-dia). Móveis e municipais não são descontados.
const HOLIDAYS = new Set(['01-01', '04-21', '05-01', '09-07', '10-12', '11-02', '11-15', '11-20', '12-25']);

export function validateCapacity(input) {
  return Object.fromEntries(Object.keys(CAPACITY_DEFAULTS).map(stage => {
    const { monthly, days } = input?.[stage] ?? {}, name = PRODUCTION_STAGES[stage - 1];
    if (!Number.isSafeInteger(monthly) || monthly <= 0 || monthly > 1e6) throw new CatalogError(`${name}: informe as peças por mês, de 1 a 1.000.000.`);
    if (typeof days !== 'number' || !Number.isFinite(days) || days < 0 || days > 90) throw new CatalogError(`${name}: informe os dias na etapa, de 0 a 90.`);
    return [stage, { monthly, days }];
  }));
}

// Sem o campo (gravação anterior à parada): vale a informada pelo responsável; null: sem parada.
export function validateStop(input) {
  if (input === undefined) return { ...DEFAULT_STOP };
  if (input === null) return null;
  const { from, to } = input, valid = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
  if (!valid(from) || !valid(to)) throw new CatalogError('Informe o primeiro e o último dia da parada, ou deixe os dois em branco.');
  const length = (Date.parse(to) - Date.parse(from)) / 86400000;
  if (length < 0) throw new CatalogError('O último dia da parada não pode ser antes do primeiro.');
  if (length > 366) throw new CatalogError('A parada pode ter no máximo um ano.');
  return { from, to };
}

export async function readCapacity(client) {
  const row = (await client.query('SELECT value,version,updated_at FROM public.app_state WHERE key=$1', [CAPACITY_KEY])).rows[0];
  if (!row) return { stages: validateCapacity(CAPACITY_DEFAULTS), stop: validateStop(), version: 0, updatedAt: null, updatedBy: null };
  const value = typeof row.value === 'string' ? JSON.parse(row.value) : row.value;
  return { stages: validateCapacity(value.stages), stop: validateStop(value.stop), version: Number(row.version), updatedAt: row.updated_at, updatedBy: value.updatedBy ?? null };
}

export async function saveCapacity(input, actor) {
  const stages = validateCapacity(input?.stages), stop = validateStop(input?.stop), expected = input?.version;
  if (!Number.isInteger(expected) || expected < 0) throw new CatalogError('Versão da capacidade inválida.');
  if (typeof actor !== 'string' || !actor.trim() || actor.length > 100) throw new CatalogError('Usuário inválido.');
  return transaction(async client => {
    const value = JSON.stringify({ stages, stop, updatedBy: actor });
    const changed = expected === 0
      ? await client.query('INSERT INTO public.app_state(key,value,version,updated_at) VALUES($1,$2,1,clock_timestamp()) ON CONFLICT(key) DO NOTHING RETURNING version', [CAPACITY_KEY, value])
      : await client.query('UPDATE public.app_state SET value=$2,version=version+1,updated_at=clock_timestamp() WHERE key=$1 AND version=$3 RETURNING version', [CAPACITY_KEY, value, expected]);
    if (!changed.rowCount) throw new CatalogError('A capacidade foi alterada por outro usuário. Recarregue a tela.', 'CAPACITY_CONFLICT', 409);
    await client.query('INSERT INTO public.audit_log(state_key,action,version,payload,actor,created_at) VALUES($1,$2,$3,$4,$5,clock_timestamp())', [CAPACITY_KEY, 'UPSERT', changed.rows[0].version, value, actor]);
    return readCapacity(client);
  });
}

// Data (AAAA-MM-DD, São Paulo) depois de `days` dias úteis; em dia parado a contagem começa no próximo dia útil.
export function workDate(now, days, stop = null) {
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
  const date = new Date(today + 'T12:00:00Z');
  const off = () => {
    const day = date.toISOString().slice(0, 10);
    return [0, 6].includes(date.getUTCDay()) || HOLIDAYS.has(day.slice(5)) || Boolean(stop && day >= stop.from && day <= stop.to);
  };
  const next = () => date.setUTCDate(date.getUTCDate() + 1);
  while (off()) next();
  for (let left = Math.floor(days + 1e-9); left > 0;) { next(); if (!off()) left--; }
  return date.toISOString().slice(0, 10);
}

// `cards`: cartões das etapas 1 a 8, já com `flow` nas etapas de espera. `paths`: etapas que faltam a cada lote, por id.
// Lote em espera está parado: não ganha data nem conta como peça a caminho.
// Devolve por id: { status: 'dated', date, pieces, hold } | { status: 'hold', stage } | { status: 'waiting' } | { status: 'unknown' }.
export function forecastLots({ cards, paths, stages, stop = null, productionMonths, now = new Date() }) {
  const result = new Map(), queue = [];
  const lots = cards.filter(card => card.kind !== 'bruto_stock').sort((a, b) =>
    (a.stage_priority ?? Infinity) - (b.stage_priority ?? Infinity) || b.stage - a.stage || a.stage_rank - b.stage_rank);
  for (const card of lots) {
    const path = paths.get(card.id) ?? [];
    if (card.status === 'waiting') result.set(card.id, { status: 'waiting' });
    // Roteiro com etapa fora das 9 oficiais ou fora de ordem: sem capacidade conhecida, sem data.
    else if (!path.length || path.some((stage, index) => !stage || (index && stage <= path[index - 1]))) result.set(card.id, { status: 'unknown' });
    else queue.push({ card, path, first: 0, ready: 0, pieces: card.pieces, hold: 0 });
  }
  for (let stage = 1; stage <= 8; stage++) {
    const here = queue.filter(lot => !lot.held && lot.path.includes(stage));
    if (FLOW_GATES[stage]) holdAtGate(here, stage);
    else if (stages[stage]) process(here, stages[stage]);
  }
  for (const lot of queue) {
    result.set(lot.card.id, lot.held ? { status: 'hold', stage: lot.held }
      : { status: 'dated', date: workDate(now, lot.ready, stop), pieces: lot.pieces, hold: lot.hold });
  }
  return result;

  // Espera: quem já está na etapa usa o plano do quadro; quem ainda vai chegar divide a necessidade que sobrar, com a cobertura de hoje.
  function holdAtGate(here, stage) {
    const sent = new Map(), add = (id, pieces) => sent.set(id, (sent.get(id) ?? 0) + pieces);
    for (const card of cards) if (card.kind === 'helice' && card.stage === stage && card.status !== 'waiting') add(card.product_id, card.flow?.send ?? 0);
    for (const lot of here) {
      const { card } = lot;
      if (card.kind !== 'helice') continue;
      let plan = card.stage === stage ? card.flow : null;
      if (card.stage < stage && card.stock_one_quantity !== null) {
        const ahead = cards.reduce((sum, other) => sum + (other.kind === 'helice' && other.product_id === card.product_id && other.stage > stage && other.status !== 'waiting' ? other.pieces : 0), 0);
        plan = flowPlan({ stage, productionMonths, available: Number(card.stock_one_quantity) + ahead + (sent.get(card.product_id) ?? 0), monthly: card.monthly_average, pieces: lot.pieces });
        add(card.product_id, plan?.send ?? 0);
      }
      if (!plan) continue;
      if (!plan.send) { lot.held = stage; continue; }
      const send = Math.min(lot.pieces, plan.send);
      lot.hold += lot.pieces - send;
      lot.pieces = send;
    }
  }
  // Uma fila por processo: livre, pega o lote mais prioritário entre os que já estão inteiros na etapa;
  // sem nenhum, adianta o que ainda está chegando da etapa anterior.
  // `first`: saem as primeiras peças; `ready`: sai a última, nunca antes de chegar da etapa anterior.
  function process(here, { monthly, days }) {
    const pending = [...here], perDay = monthly / WORK_DAYS_PER_MONTH;
    for (let clock = 0; pending.length;) {
      clock = Math.max(clock, Math.min(...pending.map(lot => lot.first)));
      const lot = pending.find(entry => entry.ready <= clock) ?? pending.find(entry => entry.first <= clock);
      pending.splice(pending.indexOf(lot), 1);
      lot.first = clock + days;
      clock += lot.pieces / perDay;
      lot.ready = Math.max(clock, lot.ready) + days;
    }
  }
}
