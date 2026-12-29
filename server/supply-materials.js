import { transaction, withConnection } from './database.js';
import { CatalogError } from './product-catalog.js';
import { openDemand, readSupplies, settledOf } from './supply-analysis.js';
import { BOM_QUERY, bomToken, explodeMaterials, round } from './supply-bom.js';
import { HELICE_LINE_TYPES, supplySku } from './supply-program.js';

// Materiais de suprimentos pela BOM (23/12/2026): o que falta comprar ou produzir para um pedido e para as OPs em aberto.
// Só consulta: não reserva nem baixa estoque. Vínculo sem quantidade nunca vira zero; aparece como "consumo não informado".
export function buildMaterials({ entries, open, graph, items }) {
  const total = lists => { const sum = new Map(); for (const { id, quantity } of lists) sum.set(id, round((sum.get(id) ?? 0) + quantity)); return sum; };
  const settled = settledOf(open), before = explodeMaterials({ demand: total(open), graph, items, settled });
  let current = before, demand = total(open);
  if (entries.length) {
    // O próprio pedido também abastece: bulbo pedido junto com a mangueira não falta para ela.
    const extra = total(entries), stocked = new Map(items);
    for (const [id, quantity] of extra) if (items.has(id)) stocked.set(id, { ...items.get(id), available: items.get(id).available + quantity });
    current = explodeMaterials({ demand: total([...open, ...entries]), graph, items: stocked, settled });
    demand = extra;
  }
  const rows = [];
  for (const [id, need] of current.needs) {
    const used = entries.length ? before.needs.get(id) : null, mine = round(need.need - (used?.need ?? 0)), item = items.get(id);
    if (!(mine > 0)) continue;
    rows.push({ id, sku: item?.sku ?? null, description: item?.description ?? null, unit: need.comparable ? item?.unit ?? null : need.unit, stock_unit: item?.unit ?? null, comparable: need.comparable,
      kind: graph.has(id) && !item?.resale ? 'produzir' : 'comprar', need: mine, reserved: used?.need ?? 0, free: item?.free ?? null, on_order: item?.on_order ?? 0, sale: item?.sale ?? 0, controlled: Boolean(item?.controlled), uncounted: Boolean(item?.uncounted),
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


// Sem itens: materiais de todas as OPs em aberto. Com itens: só o que o novo pedido acrescenta.
export async function getSupplyMaterials(input) {
  const list = Array.isArray(input?.lines) ? input.lines : [];
  if (list.length > 700 || list.some(line => typeof line?.quantity !== 'number' || !Number.isFinite(line.quantity) || line.quantity <= 0 || line.quantity > 1e6)) throw new CatalogError('Informe quantidades maiores que zero.');
  return withConnection(async client => {
    const { program, orders, rows, units, graph } = await readSupplies(client);
    const items = new Map(rows.map(row => [row.id, { sku: row.sku, description: row.description, unit: units[supplySku(row.sku)] ?? row.unit, free: row.free, on_order: row.on_order, resale: row.origin === 'revenda',
      available: row.available, sale: row.sale_reserve, controlled: row.controlled, uncounted: row.uncounted }]));
    const other = [...new Set([...graph].flatMap(([parent, edges]) => [parent, ...edges.map(edge => edge.child)]))].filter(id => !items.has(id));
    if (other.length) for (const row of (await client.query('SELECT id,primary_sku,description,unit FROM public.master_items WHERE id=ANY($1::uuid[])', [other])).rows) items.set(row.id, { sku: row.primary_sku, description: row.description, unit: row.unit, free: null, on_order: 0, available: 0 });
    const bySku = new Map(rows.map(row => [supplySku(row.sku), row]));
    const entries = list.map(line => { const row = bySku.get(supplySku(line.sku)); if (!row) throw new CatalogError(`${line.sku}: item não encontrado.`); return { row, id: row.id, quantity: line.quantity }; })
      .filter(({ row }) => row.origin !== 'revenda' && !program?.kits?.[supplySku(row.sku)]);
    const open = openDemand(orders.lines, rows, graph);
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
