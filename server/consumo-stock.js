import { transaction } from './database.js';
import { CatalogError } from './product-catalog.js';
import { HELICE_LINE_TYPES, supplySku } from './supply-program.js';
import { BOM_QUERY, buildBomGraph, unitFactor } from './supply-bom.js';
import { moveLatao, readLataoStock, roundMeters } from './latao-stock.js';
import { RING_ALLOWANCE_MM, heliceMaterialSkus, readHeliceMaterials } from './helice-materials.js';
import { HELICE_FIRST_STAGE } from './production-stages.js';

// Materiais de consumo com o saldo no sistema, e não no Tiny (decisão do responsável em 29/12/2026): materiais "MP", caixas, tubos de
// alumínio e latão. O controle de cada item começa na primeira contagem; até lá, vale o saldo do Tiny. Depois dela o Atualizar PCP não
// mexe mais no físico. Entrada: recebimento. Baixa: montagem recebida (pela BOM), tubo na CODAN usinagem e caixa na Gravação.
// O latão das buchas continua no próprio estoque, em metros (latao-stock.js): aqui só se lê e se movimenta aquele saldo.
export const CONSUMO_KEY = 'hrn_consumo_v1';
export const CONSUMO_GROUPS = Object.freeze({ material: 'Material (MP)', caixa: 'Caixa', tubo: 'Tubo de alumínio', latao: 'Latão', outro: 'Outro' });
const LOCK = "SELECT pg_advisory_xact_lock(hashtext('consumo-stock-v1'))", MASTER = 'LOCK TABLE public.master_items IN SHARE ROW EXCLUSIVE MODE';
const MAX_MOVEMENTS = 1000;
const ACTIONS = { contagem: 'CONSUMO_CONTAGEM', entrada: 'CONSUMO_ENTRADA', baixa: 'CONSUMO_BAIXA', estorno: 'CONSUMO_ESTORNO', zerado: 'CONSUMO_ZERADO', tiny: 'CONSUMO_TINY' };
export const roundConsumo = value => Math.round(Number(value) * 1e4) / 1e4;

export function consumableGroup({ primary_sku, description, item_type }) {
  if (HELICE_LINE_TYPES.includes(item_type)) return null;
  const sku = supplySku(primary_sku), name = String(description ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().toUpperCase();
  if (/^HR CXA\b/.test(sku) || item_type === 'Caixa') return 'caixa';
  if (/^HR TA\b/.test(sku) || /^TUBO ALUMINIO\b/.test(name)) return 'tubo';
  if (/^HR LR\b/.test(sku) || /^LATAO (REDONDO|QUADRADO|SEXTAVADO)\b/.test(name)) return 'latao';
  if (/^HR MP\b/.test(sku) || /-\s*MP\.?$/.test(name)) return 'material';
  return null;
}

async function readState(client) {
  const row = (await client.query('SELECT value,version FROM public.app_state WHERE key=$1', [CONSUMO_KEY])).rows[0];
  return row ? { ...JSON.parse(row.value), version: Number(row.version) } : { items: {}, movements: [], version: 0 };
}
async function saveState(client, state, action, payload, actor) {
  const value = JSON.stringify({ items: state.items, movements: state.movements.slice(0, MAX_MOVEMENTS) });
  const { version } = (await client.query('INSERT INTO public.app_state(key,value,version,updated_at) VALUES($1,$2,1,clock_timestamp()) ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value,version=app_state.version+1,updated_at=clock_timestamp() RETURNING version', [CONSUMO_KEY, value])).rows[0];
  await client.query('INSERT INTO public.audit_log(state_key,action,version,payload,actor,created_at) VALUES($1,$2,$3,$4,$5,clock_timestamp())', [CONSUMO_KEY, ACTIONS[action], version, JSON.stringify(payload), actor]);
}

// Quem o sistema controla: itens já contados aqui e o latão das buchas com estoque informado.
export async function readControl(client) {
  const { items } = await readState(client), { balances, skus } = await readLataoStock(client), latao = new Map();
  for (const [diameter, sku] of Object.entries(skus)) if (sku) latao.set(supplySku(sku), { diameter, meters: balances[diameter] ?? null });
  return { items, latao, has: item => Boolean(items[item.id]) || (latao.get(supplySku(item.primary_sku))?.meters ?? null) !== null };
}
// Unidade do saldo de cada item controlado, pelo SKU de hoje.
export async function controlUnits(client) {
  const { items, latao } = await readControl(client), units = {};
  for (const row of (await client.query('SELECT id,primary_sku FROM public.master_items WHERE id=ANY($1::uuid[])', [Object.keys(items)])).rows) units[supplySku(row.primary_sku)] = items[row.id].unit;
  for (const [sku, { meters }] of latao) if (meters !== null) units[sku] = 'M';
  return units;
}
// Leitura dos saldos com a origem certa. O latão das buchas troca o kg do Tiny pelos metros do sistema.
export function applyControl(items, control) {
  for (const item of items) {
    const entry = control.items[item.id], brass = control.latao.get(supplySku(item.primary_sku));
    if ((brass?.meters ?? null) !== null) Object.assign(item, { physical_quantity: brass.meters, source_position_at: null, unit: 'M', controlled: true, brass: true });
    else if (entry) Object.assign(item, { unit: entry.unit, controlled: true, uncounted: !entry.counted_at });
    else continue;
    item.stock_authority = 'erp';
    item.expected_outgoing_quantity ??= 0;
  }
  return items;
}

// changes: [{ product_id, delta }] ou [{ product_id, set }]. Só movimenta item já controlado; o saldo pode ficar negativo, porque a
// peça já foi montada, e a contagem mostra a diferença. Sempre dentro de uma transação que já bloqueou o cadastro.
async function move(client, state, changes, { type, actor, reference = null, notes = '', summary = null }) {
  const at = new Date().toISOString(), moved = [];
  for (const change of changes.filter(entry => state.items[entry.product_id]).sort((a, b) => a.product_id.localeCompare(b.product_id))) {
    const { unit } = state.items[change.product_id];
    const before = (await client.query('SELECT i.primary_sku,s.physical_quantity FROM public.master_items i LEFT JOIN public.product_stock_balances s ON s.product_id=i.id WHERE i.id=$1', [change.product_id])).rows[0];
    const sku = before.primary_sku, previous = before.physical_quantity === null ? null : Number(before.physical_quantity);
    const current = roundConsumo(change.set ?? (previous ?? 0) + change.delta);
    await client.query(`INSERT INTO public.product_stock_balances(product_id,physical_quantity,stock_authority,source_position_at,updated_by) VALUES($1,$2,'erp',clock_timestamp(),$3)
      ON CONFLICT(product_id) DO UPDATE SET physical_quantity=EXCLUDED.physical_quantity,stock_authority='erp',source_position_at=EXCLUDED.source_position_at,
      version=product_stock_balances.version+1,updated_at=clock_timestamp(),updated_by=EXCLUDED.updated_by`, [change.product_id, current, actor]);
    moved.push({ type, product_id: change.product_id, sku, unit, quantity: roundConsumo(current - (previous ?? 0)), previous, current, reference, notes, actor, at });
  }
  if (!moved.length) return moved;
  // Zerar centenas de itens ocupa uma linha no histórico; o saldo anterior de cada um fica no audit_log.
  state.movements = [...(summary ? [{ type, sku: summary, unit: null, quantity: null, previous: null, current: 0, reference, notes, actor, at }] : moved.toReversed()), ...state.movements];
  await saveState(client, state, type, moved, actor);
  return moved;
}
const line = ({ product_id, sku, unit, quantity, previous, current }) => ({ product_id, sku, unit, quantity, previous, current });

// ---------- Contagem ----------
const validActor = actor => { if (typeof actor !== 'string' || !actor.trim() || actor.length > 100) throw new CatalogError('Usuário inválido.'); };
// Usada também pelo inventário do Estoque Geral (stock-inventory.js): liga o controle e grava o saldo contado.
export async function applyCounts(client, counts, { actor, notes = 'Contagem' }) {
  await client.query(LOCK);
  const state = await readState(client), at = new Date().toISOString();
  for (const { product_id, sku, unit } of counts) {
    const entry = state.items[product_id];
    state.items[product_id] = { sku, unit: entry?.unit ?? unit, enabled_at: entry?.enabled_at ?? at, counted_at: at, counted_by: actor };
  }
  return move(client, state, counts.map(({ product_id, quantity }) => ({ product_id, set: quantity })), { type: 'contagem', actor, notes });
}
export const elsewhere = (control, item) => control.latao.has(supplySku(item.primary_sku)) ? 'Conte este latão em Análise → Buchas, em metros'
  : consumableGroup(item) === 'tubo' ? 'Conte os tubos em Suprimentos → Materiais de consumo, em metros' : null;

export async function saveConsumoCount(input, actor) {
  validActor(actor);
  const list = Array.isArray(input?.items) ? input.items : [], notes = String(input?.notes ?? '').trim();
  if (!list.length || list.length > 1000) throw new CatalogError('Preencha a contagem de pelo menos um item.');
  if (notes.length > 300) throw new CatalogError('A observação deve ter até 300 caracteres.');
  const wanted = list.map(entry => ({ sku: supplySku(entry?.sku), quantity: entry?.quantity, version: entry?.version }));
  if (wanted.some(entry => !entry.sku || typeof entry.quantity !== 'number' || !Number.isFinite(entry.quantity) || entry.quantity < 0 || entry.quantity > 1e9)) throw new CatalogError('Contagem inválida: informe zero ou mais.');
  if (new Set(wanted.map(entry => entry.sku)).size !== wanted.length) throw new CatalogError('Item repetido na contagem.');
  return transaction(async client => {
    await client.query(MASTER);
    const control = await readControl(client), products = await findProducts(client, wanted.map(entry => entry.sku)), units = await tinyUnits(client), counts = [];
    for (const { sku, quantity, version } of wanted) {
      const product = products.get(sku);
      if (!product || product.status !== 'active') throw new CatalogError(`${sku}: item não encontrado ou inativo.`);
      if (HELICE_LINE_TYPES.includes(product.item_type)) throw new CatalogError(`${product.primary_sku}: hélices, brutos e buchas têm a própria tela de estoque.`);
      if (control.latao.has(sku)) throw new CatalogError(`${product.primary_sku}: conte este latão em Análise → Buchas, em metros.`);
      if (version !== undefined && Number(product.stock_version ?? 0) !== version) throw new CatalogError(`${product.description}: o saldo mudou. Recarregue a tela antes de salvar.`, 'CONSUMO_STALE', 409);
      if (control.items[product.id]?.counted_at && notes.length < 3) throw new CatalogError('Informe o motivo do ajuste, com pelo menos 3 letras.');
      if (input.onlyUncounted === true && (!control.items[product.id] || control.items[product.id].counted_at)) throw new CatalogError(`${product.description}: já foi contado. Para corrigir, fale com a HR.`, 'CONSUMO_STALE', 409);
      const unit = control.items[product.id]?.unit ?? (consumableGroup(product) === 'tubo' ? 'M' : units[sku] ?? product.unit ?? 'UN');
      counts.push({ product_id: product.id, sku: product.primary_sku, unit, quantity });
    }
    return { counted: (await applyCounts(client, counts, { actor, notes: notes || 'Contagem' })).length };
  });
}

// ---------- Zerar para contagem ----------
// Decisão do responsável em 29/12/2026: o que a hélice usa não muda; os outros materiais ficam com zero até serem contados.
// Nunca zera o que já foi contado aqui. O item zerado segue como "a contar" (counted_at nulo): a falta dele não é calculada.
export async function readZeroable(client, control) {
  const skus = await heliceMaterialSkus(client);
  const parts = new Set((await client.query("SELECT DISTINCT b.child_product_id AS id FROM public.product_bom_lines b JOIN public.master_items p ON p.id=b.parent_product_id WHERE p.item_type=ANY($1::text[]) AND b.link_status<>'inactive'", [HELICE_LINE_TYPES])).rows.map(row => row.id));
  return (await client.query(PRODUCTS + " WHERE i.status='active' ORDER BY i.primary_sku")).rows.filter(item => ['material', 'caixa'].includes(consumableGroup(item)) && !control.items[item.id] && !control.latao.has(item.code) && !skus.has(item.code) && !parts.has(item.id));
}
export async function zeroConsumo(input, actor) {
  validActor(actor);
  return transaction(async client => {
    await client.query(MASTER);
    await client.query(LOCK);
    const items = await readZeroable(client, await readControl(client)), units = await tinyUnits(client);
    if (!items.length || items.length !== input?.expected) throw new CatalogError('A lista de materiais mudou. Recarregue a tela antes de zerar.', 'CONSUMO_STALE', 409);
    const state = await readState(client), at = new Date().toISOString();
    for (const item of items) state.items[item.id] = { sku: item.primary_sku, unit: units[item.code] ?? item.unit ?? 'UN', enabled_at: at, counted_at: null, counted_by: null };
    await move(client, state, items.map(item => ({ product_id: item.id, set: 0 })), { type: 'zerado', actor, notes: 'Aguardando contagem', summary: `${items.length} ${items.length === 1 ? 'item' : 'itens'}` });
    return { zeroed: items.length };
  });
}

// Contagem pelo acesso da operação (Sheila): só os itens zerados e ainda não contados, sem mostrar saldo.
export async function listUncounted(client) {
  const { items } = await readControl(client), waiting = Object.keys(items).filter(id => !items[id].counted_at);
  if (!waiting.length) return [];
  return (await client.query("SELECT id,primary_sku AS sku,description FROM public.master_items WHERE id=ANY($1::uuid[]) AND status='active'", [waiting])).rows
    .map(({ id, sku, description }) => ({ sku, description, unit: items[id].unit })).sort((a, b) => a.description.localeCompare(b.description, 'pt-BR'));
}
export const countUncounted = (input, actor) => saveConsumoCount({ items: Array.isArray(input?.items) ? input.items.map(entry => ({ sku: entry?.sku, quantity: entry?.quantity })) : [], notes: 'Contagem', onlyUncounted: true }, actor);

// O item volta a receber o saldo do Tiny no próximo Atualizar PCP. O histórico continua.
export async function releaseConsumo(input, actor) {
  validActor(actor);
  return transaction(async client => {
    await client.query(MASTER);
    await client.query(LOCK);
    const state = await readState(client), id = String(input?.productId ?? ''), entry = state.items[id];
    if (!entry) throw new CatalogError('Este item não é controlado aqui. Recarregue a tela.', 'CONSUMO_STALE', 409);
    delete state.items[id];
    await saveState(client, state, 'tiny', { product_id: id, ...entry }, actor);
    return { sku: entry.sku };
  });
}

// ---------- Entradas e baixas dos suprimentos ----------
const PRODUCTS = `SELECT i.id,i.primary_sku,i.description,i.unit,i.item_type,i.status,s.version AS stock_version,s.physical_quantity,
  upper(regexp_replace(btrim(i.primary_sku),'\\s+',' ','g')) AS code FROM public.master_items i LEFT JOIN public.product_stock_balances s ON s.product_id=i.id`;
async function findProducts(client, skus) {
  const rows = (await client.query(PRODUCTS + ` WHERE upper(regexp_replace(btrim(i.primary_sku),'\\s+',' ','g'))=ANY($1::text[]) ORDER BY i.status DESC`, [skus])).rows;
  return new Map(rows.map(row => [row.code, row]));
}
export async function tinyUnits(client) {
  const row = (await client.query("SELECT value FROM public.app_state WHERE key='hrn_suprimentos_unidades_v1'")).rows[0];
  return (row ? JSON.parse(row.value).units : null) ?? {};
}

// Dar entrada em uma OP ou OC de suprimentos: credita o item, se ele é controlado aqui, e baixa os componentes da peça montada.
// `skipped`: componente controlado que ficou sem baixa, por falta de consumo na BOM ou unidade que não se converte.
export async function postSupplyReceipt(client, { sku, unit, quantity, made, reference, actor }) {
  await client.query(LOCK);
  const control = await readControl(client), product = (await findProducts(client, [supplySku(sku)])).get(supplySku(sku)), moved = [], skipped = [];
  if (!product) return { controlled: false, moved, skipped };
  const post = async (item, from, amount, type, notes) => {
    const brass = control.latao.get(supplySku(item.primary_sku)), own = brass?.meters === null || brass === undefined ? null : brass, target = own ? 'M' : control.items[item.id]?.unit;
    if (!target) return false;
    const factor = unitFactor(from, target), delta = (type === 'baixa' ? -1 : 1) * amount * (factor ?? 0);
    if (factor === null) skipped.push({ sku: item.primary_sku, description: item.description, reason: 'unidade', from, to: target });
    else if (own) for (const entry of await moveLatao(client, [{ diameter: own.diameter, delta: roundMeters(delta) }], { type, actor, reference, notes })) moved.push({ sku: item.primary_sku, unit: 'M', quantity: entry.meters, previous: entry.previous, current: entry.current });
    else moved.push(...(await move(client, await readState(client), [{ product_id: item.id, delta }], { type, actor, reference, notes })).map(line));
    return true;
  };
  const controlled = await post(product, unit, quantity, 'entrada', 'Recebido');
  if (made) {
    const graph = buildBomGraph((await client.query(BOM_QUERY + ' WHERE b.parent_product_id=$1', [product.id])).rows), edges = graph.get(product.id) ?? [];
    const children = new Map((await client.query(PRODUCTS + ' WHERE i.id=ANY($1::uuid[])', [edges.map(edge => edge.child)])).rows.map(row => [row.id, row]));
    for (const edge of edges) {
      const child = children.get(edge.child);
      if (!child || !control.has(child)) continue;
      if (edge.quantity === null) skipped.push({ sku: child.primary_sku, description: child.description, reason: 'consumo' });
      else await post(child, edge.unit, quantity * edge.quantity, 'baixa', `${product.primary_sku} · ${quantity}`);
    }
  }
  return { controlled, moved, skipped };
}

// ---------- Hélices ----------
// O que um registro consome: tubo na CODAN usinagem (aprovadas e refugo, cada anel com a sobra do corte) e caixa na última etapa (aprovadas).
async function heliceNeeds(client, order, { machining, finished }) {
  const material = (await readHeliceMaterials(client, [order.sku]))(order.sku), needs = [];
  if (material?.tube && machining) needs.push({ sku: supplySku(material.tube), each: (material.mm + RING_ALLOWANCE_MM) / 1000 });
  if (material?.box && finished) needs.push({ sku: supplySku(material.box), each: 1, box: true });
  if (!needs.length) return [];
  const { items } = await readState(client), products = await findProducts(client, needs.map(need => need.sku));
  return needs.map(need => ({ ...need, product_id: products.get(need.sku)?.id, control: items[products.get(need.sku)?.id] })).filter(need => need.control);
}
export async function consumeHeliceMaterials(client, order, { machining, finished, approved, scrap }, actor) {
  if (!machining && !finished) return [];
  await client.query(LOCK);
  const changes = (await heliceNeeds(client, order, { machining, finished })).map(need => ({ product_id: need.product_id, delta: -need.each * (need.box ? approved : approved + scrap) })).filter(change => change.delta);
  if (!changes.length) return [];
  return (await move(client, await readState(client), changes, { type: 'baixa', actor, reference: order.number, notes: `${order.sku} · ${approved + scrap} pç` })).map(line);
}
// Estorno (order-revert.js): o que volta, ou `counted` com o item contado depois do registro, inclusive o que passou a ser controlado depois dele.
export async function planHeliceReturn(client, order, event, stages) {
  const { items } = await readState(client), used = event.materials ?? [];
  const needs = await heliceNeeds(client, order, stages);
  const counted = [...used.map(item => ({ sku: item.sku, control: items[item.product_id] })), ...needs].find(item => item.control?.counted_at > event.at);
  if (counted) return { counted: counted.control.sku };
  return { returns: used.filter(item => items[item.product_id]).map(item => ({ type: 'consumo', product_id: item.product_id, sku: item.sku, unit: item.unit, quantity: -item.quantity })) };
}
export async function returnConsumo(client, items, { actor, reference, notes }) {
  await client.query(LOCK);
  return (await move(client, await readState(client), items.map(({ product_id, quantity }) => ({ product_id, delta: quantity })), { type: 'estorno', actor, reference, notes })).map(line);
}

// O que as OPs de hélice em aberto ainda vão gastar de tubo e de caixa (SKU → quantidade).
export async function heliceOpenNeeds(client, stageOf) {
  const orders = (await client.query("SELECT value FROM public.app_state WHERE key LIKE 'hrn_helice_order_v1:%' AND value::jsonb->>'status' IN ('open','waiting') AND value::jsonb->>'kind' IS NULL")).rows.map(row => JSON.parse(row.value));
  const materials = await readHeliceMaterials(client, orders.map(order => order.sku)), needs = new Map(), add = (sku, value) => needs.set(supplySku(sku), roundConsumo((needs.get(supplySku(sku)) ?? 0) + value));
  for (const order of orders) {
    const material = materials(order.sku), pieces = order.remaining_quantity ?? 0;
    if (material?.tube && stageOf(order) !== null && stageOf(order) <= HELICE_FIRST_STAGE) add(material.tube, pieces * (material.mm + RING_ALLOWANCE_MM) / 1000);
    if (material?.box) add(material.box, pieces);
  }
  return needs;
}
export const readMovements = async client => (await readState(client)).movements;
