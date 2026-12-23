import { transaction, withConnection } from './database.js';
import { CatalogError } from './product-catalog.js';
import { readSupplies } from './supply-analysis.js';
import { HELICE_LINE_TYPES, isPieceUnit, lineOrigin, supplySku } from './supply-program.js';

// Materiais de suprimentos pela BOM (23/12/2026): o que falta comprar ou produzir para um pedido e para as OPs em aberto.
// Só consulta: não reserva nem baixa estoque. Vínculo sem quantidade nunca vira zero; aparece como "consumo não informado".
const round = value => Math.round(Number(value) * 10000) / 10000;

const UNITS = { KG: ['kg', 1], KGS: ['kg', 1], G: ['kg', 0.001], GR: ['kg', 0.001], M: ['m', 1], MT: ['m', 1], MTS: ['m', 1], CM: ['m', 0.01], MM: ['m', 0.001] };
const unitOf = value => { const key = String(value ?? '').trim().toUpperCase(); return isPieceUnit(key) ? ['un', 1] : UNITS[key] ?? [key, 1]; };
// Fator da unidade da BOM para a do estoque; null = não dá para comparar (ex.: metro com kg).
export function unitFactor(from, to) {
  if (!String(from ?? '').trim()) return 1;
  const [a, scale] = unitOf(from), [b, base] = unitOf(to);
  return a === b ? scale / base : null;
}

// A importação repete o mesmo pai/filho em cada família de produto: conta uma vez só. Famílias com valores diferentes ficam para conferir.
export function buildBomGraph(lines) {
  const pairs = new Map();
  for (const line of lines) {
    if (line.link_status === 'inactive') continue;
    const id = line.parent_product_id + '|' + line.child_product_id;
    if (!pairs.has(id)) pairs.set(id, []);
    pairs.get(id).push(line);
  }
  const graph = new Map();
  for (const group of pairs.values()) {
    const families = new Map(), key = line => String(line.unit ?? '').trim().toUpperCase();
    for (const line of group) families.set(line.family ?? '', [...(families.get(line.family ?? '') ?? []), line]);
    const values = new Map();
    for (const family of families.values()) {
      if (family.some(line => line.link_status !== 'active' || !(Number(line.quantity) > 0) || key(line) !== key(family[0]))) continue;
      const quantity = round(family.reduce((sum, line) => sum + Number(line.quantity), 0));
      values.set(quantity + '|' + key(family[0]), { quantity, unit: family[0].unit });
    }
    const only = values.size === 1 ? [...values.values()][0] : null, hint = group.find(line => Number(line.quantity) > 0);
    const edge = { parent: group[0].parent_product_id, child: group[0].child_product_id, quantity: only?.quantity ?? null, unit: only?.unit ?? hint?.unit ?? group[0].unit ?? null,
      conflict: values.size > 1, hint: hint ? Number(hint.quantity) : null, token: bomToken(group) };
    graph.set(edge.parent, [...(graph.get(edge.parent) ?? []), edge]);
  }
  return graph;
}
const bomToken = lines => lines.map(line => line.id + ':' + line.version).sort().join(',');

// Do produto para os componentes: só o que falta de um componente fabricado gera necessidade dos materiais dele.
export function explodeMaterials({ demand, graph, items }) {
  const order = [], state = new Map(), missing = [];
  const children = id => items.get(id)?.resale && !demand.has(id) ? [] : graph.get(id) ?? [];
  const visit = id => {
    state.set(id, 1);
    for (const edge of children(id)) {
      if (edge.quantity === null) missing.push(edge);
      if (!state.has(edge.child)) visit(edge.child);
    }
    state.set(id, 2); order.push(id);
  };
  for (const id of demand.keys()) if (!state.has(id)) visit(id);
  order.reverse();
  const position = new Map(order.map((id, index) => [id, index])), needs = new Map();
  for (const id of order) {
    const need = needs.get(id), item = items.get(id);
    if (need) need.missing = need.comparable ? Math.max(0, round(need.need - (item?.available ?? 0))) : need.need;
    const make = (demand.get(id) ?? 0) + (need?.missing ?? 0);
    if (!(make > 0)) continue;
    for (const edge of children(id)) {
      if (edge.quantity === null || position.get(edge.child) <= position.get(id)) continue;
      const factor = unitFactor(edge.unit, items.get(edge.child)?.unit), entry = needs.get(edge.child) ?? { need: 0, missing: 0, comparable: true, unit: null };
      if (factor === null) { entry.comparable = false; entry.unit = edge.unit; }
      entry.need = round(entry.need + make * edge.quantity * (factor ?? 1));
      needs.set(edge.child, entry);
    }
  }
  return { needs, missing: [...new Set(missing)] };
}

export function buildMaterials({ entries, open, graph, items }) {
  const total = lists => { const sum = new Map(); for (const { id, quantity } of lists) sum.set(id, round((sum.get(id) ?? 0) + quantity)); return sum; };
  const before = explodeMaterials({ demand: total(open), graph, items });
  let current = before, demand = total(open);
  if (entries.length) {
    // O próprio pedido também abastece: bulbo pedido junto com a mangueira não falta para ela.
    const extra = total(entries), stocked = new Map(items);
    for (const [id, quantity] of extra) if (items.has(id)) stocked.set(id, { ...items.get(id), available: items.get(id).available + quantity });
    current = explodeMaterials({ demand: total([...open, ...entries]), graph, items: stocked });
    demand = extra;
  }
  const rows = [];
  for (const [id, need] of current.needs) {
    const used = entries.length ? before.needs.get(id) : null, mine = round(need.need - (used?.need ?? 0)), item = items.get(id);
    if (!(mine > 0)) continue;
    rows.push({ id, sku: item?.sku ?? null, description: item?.description ?? null, unit: need.comparable ? item?.unit ?? null : need.unit, stock_unit: item?.unit ?? null, comparable: need.comparable,
      kind: graph.has(id) && !item?.resale ? 'produzir' : 'comprar', need: mine, reserved: used?.need ?? 0, free: item?.free ?? null, on_order: item?.on_order ?? 0,
      missing: need.comparable ? Math.max(0, round(need.missing - (used?.missing ?? 0))) : null });
  }
  const own = entries.length ? explodeMaterials({ demand, graph, items }).missing : current.missing;
  const name = id => ({ sku: items.get(id)?.sku ?? null, description: items.get(id)?.description ?? null });
  return {
    items: rows.sort((a, b) => (b.missing === null) - (a.missing === null) || (b.missing > 0) - (a.missing > 0) || a.kind.localeCompare(b.kind) || String(a.description).localeCompare(String(b.description), 'pt-BR')),
    undefined: own.map(edge => ({ parentId: edge.parent, childId: edge.child, parent: name(edge.parent), child: name(edge.child), unit: edge.unit, stock_unit: items.get(edge.child)?.unit ?? null, hint: edge.hint, conflict: edge.conflict, token: edge.token })),
    without: [...demand.keys()].filter(id => !graph.has(id)).map(id => ({ id, ...name(id) }))
  };
}

const BOM_QUERY = `SELECT b.id,b.parent_product_id,b.child_product_id,b.quantity,b.unit,b.link_status,b.version,b.source_payload->>'familyKey' AS family FROM public.product_bom_lines b`;

// Sem itens: materiais de todas as OPs em aberto. Com itens: só o que o novo pedido acrescenta.
export async function getSupplyMaterials(input) {
  const list = Array.isArray(input?.lines) ? input.lines : [];
  if (list.length > 700 || list.some(line => typeof line?.quantity !== 'number' || !Number.isFinite(line.quantity) || line.quantity <= 0 || line.quantity > 1e6)) throw new CatalogError('Informe quantidades maiores que zero.');
  return withConnection(async client => {
    const { program, orders, rows, units } = await readSupplies(client), graph = buildBomGraph((await client.query(BOM_QUERY)).rows);
    const items = new Map(rows.map(row => [row.id, { sku: row.sku, description: row.description, unit: units[supplySku(row.sku)] ?? row.unit, free: row.free, on_order: row.on_order, resale: row.origin === 'revenda',
      available: Math.max(0, row.free ?? 0) + row.on_order }]));
    const other = [...new Set([...graph].flatMap(([parent, edges]) => [parent, ...edges.map(edge => edge.child)]))].filter(id => !items.has(id));
    if (other.length) for (const row of (await client.query('SELECT id,primary_sku,description,unit FROM public.master_items WHERE id=ANY($1::uuid[])', [other])).rows) items.set(row.id, { sku: row.primary_sku, description: row.description, unit: row.unit, free: null, on_order: 0, available: 0 });
    const bySku = new Map(rows.map(row => [supplySku(row.sku), row]));
    const entries = list.map(line => { const row = bySku.get(supplySku(line.sku)); if (!row) throw new CatalogError(`${line.sku}: item não encontrado.`); return { row, id: row.id, quantity: line.quantity }; })
      .filter(({ row }) => row.origin !== 'revenda' && !program?.kits?.[supplySku(row.sku)]);
    const open = orders.lines.filter(line => !line.kit && lineOrigin(line) === 'produzido' && bySku.has(supplySku(line.sku))).map(line => ({ id: bySku.get(supplySku(line.sku)).id, quantity: line.pending }));
    if (list.length && !entries.length) return { items: [], undefined: [], without: [] };
    return buildMaterials({ entries, open, graph, items });
  });
}

// Informa quanto do material vai em cada peça. Vale para todas as repetições do mesmo vínculo; o valor anterior fica no audit_log.
export async function saveBomConsumption(input, actor) {
  if (typeof actor !== 'string' || !actor.trim() || actor.length > 100) throw new CatalogError('Usuário inválido.');
  const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i, { parentId, childId, quantity, token } = input ?? {}, unit = String(input?.unit ?? '').trim();
  if (!uuid.test(String(parentId)) || !uuid.test(String(childId))) throw new CatalogError('Vínculo da BOM inválido.');
  if (typeof quantity !== 'number' || !Number.isFinite(quantity) || quantity < 0.0001 || quantity > 1e6) throw new CatalogError('Consumo: informe um número maior que zero.');
  if (!unit || unit.length > 32) throw new CatalogError('Informe a unidade do consumo.');
  return transaction(async client => {
    const types = (await client.query('SELECT item_type FROM public.master_items WHERE id=ANY($1::uuid[])', [[parentId, childId]])).rows;
    if (types.some(row => HELICE_LINE_TYPES.includes(row.item_type))) throw new CatalogError('A BOM de hélices, brutos e buchas é alterada no cadastro do produto.');
    const lines = (await client.query(BOM_QUERY + " WHERE b.parent_product_id=$1 AND b.child_product_id=$2 AND b.link_status<>'inactive' ORDER BY b.source_line_id FOR UPDATE", [parentId, childId])).rows;
    if (!lines.length) throw new CatalogError('Este vínculo não existe mais na BOM. Recarregue a tela.', 'BOM_NOT_FOUND', 404);
    if (bomToken(lines) !== token) throw new CatalogError('A BOM mudou. Recarregue a tela.', 'BOM_STALE', 409);
    const seen = new Set();
    for (const line of lines) {
      const first = !seen.has(line.family ?? ''); seen.add(line.family ?? '');
      await client.query('UPDATE public.product_bom_lines SET quantity=$1,unit=$2,link_status=$3,version=version+1,updated_at=clock_timestamp(),updated_by=$4 WHERE id=$5', [first ? quantity : line.quantity, first ? unit : line.unit, first ? 'active' : 'inactive', actor, line.id]);
    }
    await client.query('INSERT INTO public.audit_log(state_key,action,version,payload,actor,created_at) VALUES($1,$2,$3,$4,$5,clock_timestamp())', ['product_bom_lines', 'BOM_CONSUMO', Math.max(...lines.map(line => line.version)) + 1, JSON.stringify({ parentId, childId, quantity, unit, previous: lines }), actor]);
    return { quantity, unit };
  });
}
