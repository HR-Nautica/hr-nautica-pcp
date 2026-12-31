import { transaction, withConnection } from './database.js';
import { getBrutoAnalysis } from './bruto-analysis.js';
import { getBuchaAnalysis } from './bucha-analysis.js';
import { consumableGroup, CONSUMO_KEY, readControl } from './consumo-stock.js';
import { getHeliceAnalysis } from './helice-analysis.js';
import { readCurrentCosts } from './cost-sheet.js';
import { CatalogError } from './product-catalog.js';
import { readSupplies } from './supply-analysis.js';
import { unitFactor } from './supply-bom.js';
import { materialItems } from './supply-materials.js';
import { readHelicePace, readMonthlyUse } from './supply-monthly.js';
import { readHeliceShortageOrders, readFreeStates, SHORTAGE_RULE, shortageCause, supplyShortageOrders } from './shortage-cause.js';
import { readSupplyState, supplyMonths, supplySku } from './supply-program.js';

// Aba Diretoria (pedido do responsável em 30/12/2026): faltas e o motivo, giro, acuracidade, ruptura e curva ABC. Só leitura.
export const FAMILIES = Object.freeze({ helice: 'Hélices', suprimento: 'Suprimentos de venda', bruto: 'Brutos', bucha: 'Buchas', material: 'Materiais e componentes', sem: 'Sem média de saída' });
const SALE = new Set(['helice', 'suprimento']), COUNT_DAYS = 365, ABC_CUTS = [['A', 0.8], ['B', 0.95], ['C', Infinity]];
const round = (value, places = 3) => Math.round(value * 10 ** places) / 10 ** places, sum = (list, get) => list.reduce((total, item) => total + (get(item) ?? 0), 0);
const numeric = value => value === null || value === undefined || value === '' || !Number.isFinite(Number(value)) ? null : Number(value);

// ---------- Contas ----------
// Curva ABC pelo valor da saída (média do mês × custo): A até 80% do valor, B até 95%, C o resto. O item que cruza o corte fica na classe de cima.
export function classifyAbc(items) {
  const moving = items.filter(item => item.monthly > 0 && item.cost > 0).sort((a, b) => b.monthly * b.cost - a.monthly * a.cost || a.sku.localeCompare(b.sku, 'pt-BR'));
  const total = sum(moving, item => item.monthly * item.cost), classes = new Map();
  let before = 0;
  for (const item of moving) { classes.set(item.id, ABC_CUTS.find(([, cut]) => before < total * cut - 1e-9)[0]); before += item.monthly * item.cost; }
  return classes;
}

// Venda dos últimos 30 dias pelas planilhas do Atualizar PCP: pedidos novos + o que saiu do estoque (as entradas lançadas no período voltam para a conta).
// steps em ordem de envio: { product_id, previous, current, sold_before, sold, entered, at }.
export function monthSales(steps) {
  const result = new Map();
  for (const step of steps) {
    const entry = result.get(step.product_id) ?? { start: step.sold_before ?? 0, end: 0, delivered: 0, worst: 0, worst_at: null };
    entry.end = step.sold ?? 0;
    if (step.previous !== null && step.current !== null) entry.delivered += Math.max(0, step.previous + (step.entered ?? 0) - step.current);
    const missing = step.current === null ? 0 : (step.sold ?? 0) - step.current;
    if (missing > entry.worst) { entry.worst = missing; entry.worst_at = step.at; }
    result.set(step.product_id, entry);
  }
  return new Map([...result].map(([id, { start, end, delivered, worst, worst_at }]) => [id, { month: round(Math.max(0, end - start + delivered)), worst: round(worst), worst_at }]));
}

// Última contagem de cada item. Primeira contagem (sem saldo antes), a que vem depois de zerar e troca de unidade não medem acerto.
export function latestCounts(events) {
  const counts = new Map();
  for (const { product_id, previous, current, at } of events) if (previous !== null && current !== null) counts.set(product_id, { previous, current, at });
  return counts;
}

const summary = (list, { monthly = item => item.monthly } = {}) => {
  const moving = list.filter(item => item.monthly > 0), known = moving.filter(item => item.free !== null), counted = list.filter(item => item.counted), out = list.filter(item => item.cost > 0);
  const stock = sum(out, item => item.stock_value), month = sum(out, item => (monthly(item) ?? 0) * item.cost), ruptures = known.filter(item => item.free <= 0).length, right = counted.filter(item => item.counted.current === item.counted.previous).length;
  return { items: list.length, moving: moving.length, without_cost: list.filter(item => !(item.cost > 0) && (item.physical > 0 || item.monthly > 0)).length,
    stock_value: round(stock, 2), month_value: round(month, 2), turnover: stock > 0 && month > 0 ? round(month * 12 / stock, 1) : null, coverage: month > 0 ? round(stock / month, 1) : null,
    ruptures, rupture: known.length ? round(ruptures / known.length, 4) : null, no_balance: moving.length - known.length,
    counted: counted.length, right, accuracy: counted.length ? round(right / counted.length, 4) : null, difference_value: round(sum(counted, item => Math.abs(item.counted.current - item.counted.previous) * (item.cost ?? 0)), 2) };
};

// Faltou = vendido − estoque físico (com as peças prontas que o Tiny ainda não mostra), só nos itens de venda.
function shortageOf(item, sales) {
  if (!SALE.has(item.family)) return null;
  const { worst = 0, worst_at = null } = sales.get(item.id) ?? {}, available = item.physical === null ? null : item.physical + (item.awaiting ?? 0), missing = available === null ? 0 : round(Math.max(0, (item.sold ?? 0) - available));
  return missing > 0 ? { now: true, quantity: missing, at: null } : worst > 0 ? { now: false, quantity: worst, at: worst_at } : null;
}
export const shortIds = (items, sales) => items.filter(item => shortageOf(item, sales)).map(item => item.id);

// orders e states: por item (shortage-cause.js).
export function buildDiretoria({ items, sales = new Map(), counts = new Map(), orders = new Map(), states = new Map(), now = new Date() }) {
  const classes = new Map([...classifyAbc(items.filter(item => SALE.has(item.family))), ...classifyAbc(items.filter(item => !SALE.has(item.family)))]);
  const rows = items.map(item => {
    const { month = 0 } = sales.get(item.id) ?? {}, short = shortageOf(item, sales), { limits = { OC: SHORTAGE_RULE.oc, OP: SHORTAGE_RULE.month }, target = null, ...shown } = item;
    const value = item.cost > 0 && item.physical !== null ? Math.max(0, item.physical) * item.cost : null;
    return { ...shown, group: SALE.has(item.family) ? 'venda' : 'insumo', abc: classes.get(item.id) ?? null, stock_value: value, month_value: item.cost > 0 ? round(item.monthly * item.cost, 2) : null,
      turnover: item.monthly > 0 && item.physical > 0 ? round(item.monthly * 12 / item.physical, 1) : null, counted: counts.get(item.id) ?? null, month_sales: month,
      shortage: short ? { ...short, target, ...shortageCause({ missing: short.quantity, month, average: item.sale_monthly, orders: orders.get(item.id), states: states.get(item.id), at: short.at, limits, now }) } : null };
  });
  const families = Object.entries(FAMILIES).map(([key, label]) => ({ key, label, ...summary(rows.filter(item => item.family === key)) })).filter(family => family.items);
  // No total, a saída é só a do que se vende: somar também os materiais contaria a mesma peça duas vezes.
  const total = summary(rows, { monthly: item => item.group === 'venda' ? item.sale_monthly : 0 });
  const abc = Object.fromEntries(['venda', 'insumo'].map(group => [group, ['A', 'B', 'C'].map(name => ({ name, ...summary(rows.filter(item => item.group === group && item.abc === name)) }))]));
  return { items: rows.filter(item => item.monthly > 0 || item.shortage), families, total, abc, uncounted: items.filter(item => item.uncounted).length };
}

// ---------- Leitura ----------
async function readSalesSteps(client) {
  const since = new Date(Date.now() - SHORTAGE_RULE.days * 86400000), entered = new Map();
  const imports = (await client.query("SELECT id,result->'posting' AS posting FROM public.product_catalog_imports WHERE source_schema='tiny_stock_v1' AND status='completed' AND imported_at>=$1 AND jsonb_typeof(result->'posting')='array'", [since])).rows;
  for (const { id, posting } of imports) for (const row of posting) if (row.in_tiny) entered.set(id + row.product_id, (entered.get(id + row.product_id) ?? 0) + Number(row.quantity));
  const steps = (await client.query(`SELECT i.id,i.imported_at AS at,line->>'productId' AS product_id,line->>'previous' AS previous,line->>'current' AS current,
      line->'previousMetrics'->>'expected_outgoing_quantity' AS sold_before,line->'metrics'->>'expected_outgoing_quantity' AS sold
    FROM public.product_catalog_imports i CROSS JOIN LATERAL jsonb_array_elements(i.result->'changes') AS line
    WHERE i.source_schema='tiny_stock_v1' AND i.status='completed' AND i.imported_at>=$1 ORDER BY i.imported_at,i.id`, [since])).rows
    .map(row => ({ product_id: row.product_id, at: row.at, previous: numeric(row.previous), current: numeric(row.current), sold_before: numeric(row.sold_before), sold: numeric(row.sold), entered: entered.get(row.id + row.product_id) ?? 0 }));
  const first = (await client.query("SELECT min(imported_at) AS at FROM public.product_catalog_imports WHERE source_schema='tiny_stock_v1' AND status='completed' AND result->>'salesFileName' IS NOT NULL")).rows[0].at;
  return { sales: monthSales(steps), salesSince: first && first > since ? first : since, complete: Boolean(first && first <= since) };
}

async function readCounts(client, groupOf) {
  const zone = "created_at AT TIME ZONE current_setting('TimeZone')", events = [];
  const debit = (await client.query(`SELECT min(${zone}) AS at FROM public.audit_log WHERE action='BUCHA_DEBIT_ON'`)).rows[0].at;
  const audit = (await client.query(`SELECT action,state_key,payload,${zone} AS at FROM public.audit_log WHERE (state_key=$1 AND action IN ('CONSUMO_CONTAGEM','CONSUMO_ZERADO')) OR action IN ('BUCHA_INVENTORY','BUCHA_COUNT_OK') ORDER BY id`, [CONSUMO_KEY])).rows;
  const zeroed = new Set(), seen = new Set();
  for (const { action, state_key, payload, at } of audit) {
    if (action.startsWith('BUCHA')) {
      // O primeiro inventário das buchas é a carga do saldo, não uma conferência.
      const { previous, current } = JSON.parse(payload);
      if (debit && at > debit) events.push({ product_id: state_key.slice('product_stock:'.length), previous, current, at });
      continue;
    }
    for (const { product_id, previous, current } of JSON.parse(payload)) {
      if (action === 'CONSUMO_ZERADO') { zeroed.add(product_id); continue; }
      const start = zeroed.delete(product_id) || !seen.has(product_id) && groupOf(product_id) === 'tubo';
      seen.add(product_id);
      events.push({ product_id, previous: start ? null : previous, current, at });
    }
  }
  // Material de consumo contado pelo Estoque Geral já está no registro acima.
  for (const { result, at } of (await client.query("SELECT result,imported_at AS at FROM public.product_catalog_imports WHERE source_schema='stock_inventory_v1' AND status='completed' ORDER BY imported_at,id")).rows) {
    for (const line of [...(result.changes ?? []), ...(result.confirmed ?? [])]) if (!seen.has(line.productId)) events.push({ product_id: line.productId, previous: numeric(line.previous), current: numeric(line.current), at });
  }
  const from = Date.now() - COUNT_DAYS * 86400000;
  return latestCounts(events.filter(event => new Date(event.at).getTime() >= from).sort((a, b) => new Date(a.at) - new Date(b.at)));
}

async function readDiretoria() {
  const [helices, brutos, buchas] = [await getHeliceAnalysis(), await getBrutoAnalysis(), await getBuchaAnalysis()], pace = await readHelicePace();
  return withConnection(async client => {
    const supplies = await readSupplies(client), { rows, graph, program } = supplies, costs = await readCurrentCosts(client), { units: tinyUnits } = await readSupplyState(client), control = await readControl(client);
    const use = await readMonthlyUse(client, { rows, graph, items: await materialItems(client, supplies), kits: program?.kits, helices: pace });
    const costOf = (sku, unit = null) => { const entry = costs.items[supplySku(sku)]; if (!entry) return null; const factor = unit ? unitFactor(entry.unit ?? tinyUnits[supplySku(sku)], unit) : 1; return factor ? entry.cost / factor : null; };
    // Prazo da OP: os meses em produção definidos na cobertura. Prazo da OC: SHORTAGE_RULE.oc.
    const ruleOf = (target, production) => ({ target, limits: { OC: SHORTAGE_RULE.oc, OP: Math.round((production > 0 ? production : 1) * SHORTAGE_RULE.month) } });
    const months = supplyMonths(program), supplyRule = ruleOf(months.stock || null, months.production), heliceRule = ruleOf(helices.parameters.targetMonths, helices.parameters.productionMonths - helices.parameters.targetMonths);
    const items = helices.items.map(item => ({ id: item.id, sku: item.primary_sku, description: item.description, family: 'helice', unit: 'PÇ', physical: numeric(item.physical_quantity), awaiting: numeric(item.awaiting_tiny_quantity) ?? 0,
      sold: numeric(item.expected_outgoing_quantity), free: item.stock_one_quantity, monthly: numeric(item.monthly_average) ?? 0, sale_monthly: numeric(item.monthly_average) ?? 0, on_order: numeric(item.incoming_quantity) ?? 0, cost: costOf(item.primary_sku), ...heliceRule }));
    for (const row of brutos.rows) if (row.product_id) items.push({ id: row.product_id, sku: row.sku, description: row.description ?? row.sku, family: 'bruto', unit: 'PÇ', physical: row.physical, sold: 0, free: row.physical, monthly: row.monthly ?? 0, sale_monthly: 0, on_order: (row.in_production ?? 0) + (row.on_order ?? 0), cost: costOf(row.sku) });
    for (const row of buchas.rows) if (row.product_id) items.push({ id: row.product_id, sku: row.code, description: row.description ?? row.code, family: 'bucha', unit: 'PÇ', physical: row.finalizada, sold: 0, free: row.finalizada, monthly: row.consumption ?? 0, sale_monthly: 0, on_order: row.in_production, cost: costOf(row.code) });
    for (const row of rows) {
      const monthly = use.get(row.id) ?? row.monthly ?? 0, family = row.monthly > 0 || row.programmed || row.sold > 0 ? 'suprimento' : monthly > 0 ? 'material' : 'sem';
      // Zerado e ainda não contado: o saldo não vale. Tubo não contado está em outra unidade.
      const unknown = row.uncounted || !row.controlled && consumableGroup({ primary_sku: row.sku, description: row.description, item_type: row.type }) === 'tubo';
      if (family === 'sem' && !(row.physical > 0) && !unknown) continue;
      items.push({ id: row.id, sku: row.sku, description: row.description, family, unit: row.unit, physical: unknown ? null : row.physical, awaiting: row.awaiting, sold: row.sold, free: unknown ? null : row.free, monthly, sale_monthly: row.monthly ?? 0,
        on_order: row.on_order, cost: costOf(row.sku, row.controlled ? row.unit : null), uncounted: row.uncounted, ...supplyRule });
    }
    const groups = new Map(rows.map(row => [row.id, consumableGroup({ primary_sku: row.sku, description: row.description, item_type: row.type })]));
    // Latão das buchas é medido em metros por outra tela e não entra na acuracidade.
    const counts = await readCounts(client, id => groups.get(id));
    for (const row of rows) if (control.latao.has(supplySku(row.sku))) counts.delete(row.id);
    const { sales, salesSince, complete } = await readSalesSteps(client);
    const ids = shortIds(items, sales), bySku = supplyShortageOrders({ lines: supplies.orders.lines, history: supplies.orders.history, kits: program?.kits, positions: supplies.receipts.positions });
    const orders = await readHeliceShortageOrders(client, ids), states = await readFreeStates(client, ids);
    for (const row of rows) if (bySku.has(supplySku(row.sku))) orders.set(row.id, bySku.get(supplySku(row.sku)));
    return { ...buildDiretoria({ items, sales, counts, orders, states }), costs: { month: costs.month, any: Object.keys(costs.items).length > 0 }, sales: { since: salesSince, complete }, rule: SHORTAGE_RULE, generatedAt: new Date().toISOString() };
  });
}

// ---------- Acesso ----------
// A aba é de um usuário só. Enquanto ninguém a reservou, o administrador que a abrir pode ficar com ela; depois, os outros nem a veem.
export const DIRETORIA_KEY = 'hrn_diretoria_v1';
const readOwner = async client => { const row = (await client.query('SELECT value FROM public.app_state WHERE key=$1', [DIRETORIA_KEY])).rows[0]; return row ? JSON.parse(row.value).owner ?? null : null; };
const accessOf = (owner, actor) => owner === null ? 'open' : owner === actor ? 'mine' : 'none';
export const getDiretoriaAccess = actor => withConnection(async client => ({ access: accessOf(await readOwner(client), actor) }));

export async function requireOwner(actor) {
  if ((await getDiretoriaAccess(actor)).access !== 'mine') throw new CatalogError('Seu usuário não tem acesso a esta informação.', 'DIRETORIA_FORBIDDEN', 403);
}
export async function getDiretoria(actor) {
  await requireOwner(actor);
  return readDiretoria();
}
async function setOwner(actor, owner, allowed) {
  if (typeof actor !== 'string' || !actor.trim()) throw new CatalogError('Usuário inválido.');
  return transaction(async client => {
    await client.query("SELECT pg_advisory_xact_lock(hashtext('diretoria-v1'))");
    const access = accessOf(await readOwner(client), actor);
    if (access === 'none' || !allowed.includes(access)) throw new CatalogError('Seu usuário não tem acesso a esta informação.', 'DIRETORIA_FORBIDDEN', 403);
    const { version } = (await client.query('INSERT INTO public.app_state(key,value,version,updated_at) VALUES($1,$2,1,clock_timestamp()) ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value,version=app_state.version+1,updated_at=clock_timestamp() RETURNING version', [DIRETORIA_KEY, JSON.stringify({ owner })])).rows[0];
    await client.query('INSERT INTO public.audit_log(state_key,action,version,payload,actor,created_at) VALUES($1,$2,$3,$4,$5,clock_timestamp())', [DIRETORIA_KEY, owner ? 'DIRETORIA_DONO' : 'DIRETORIA_LIVRE', version, JSON.stringify({ owner }), actor]);
    return { access: accessOf(owner, actor) };
  });
}
export const claimDiretoria = actor => setOwner(actor, actor, ['open', 'mine']);
export const releaseDiretoria = actor => setOwner(actor, null, ['mine']);
