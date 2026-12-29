import { isPieceUnit } from './supply-program.js';

// Contas da lista de materiais (BOM) dos suprimentos, usadas na Necessidade PCP e na tela de materiais.
export const BOM_QUERY = `SELECT b.id,b.parent_product_id,b.child_product_id,b.quantity,b.unit,b.link_status,b.version,b.source_payload->>'familyKey' AS family FROM public.product_bom_lines b`;
export const round = value => Math.round(Number(value) * 10000) / 10000;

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
export const bomToken = lines => lines.map(line => line.id + ':' + line.version).sort().join(',');

// Do produto para os componentes: só o que falta de um componente fabricado gera necessidade dos materiais dele.
// settled: parte da demanda já montada e recebida. O material controlado no sistema já saiu do estoque dela na entrada (consumo-stock.js).
export function explodeMaterials({ demand, graph, items, settled = new Map() }) {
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
    if (need) need.missing = need.comparable ? Math.max(0, round(need.need - Math.max(0, item?.available ?? 0))) : need.need;
    const make = (demand.get(id) ?? 0) + (need?.missing ?? 0);
    if (!(make > 0)) continue;
    for (const edge of children(id)) {
      if (edge.quantity === null || position.get(edge.child) <= position.get(id)) continue;
      const child = items.get(edge.child), using = child?.controlled ? Math.max(0, round(make - (settled.get(id) ?? 0))) : make;
      if (!(using > 0)) continue;
      const factor = unitFactor(edge.unit, child?.unit), entry = needs.get(edge.child) ?? { need: 0, missing: 0, comparable: true, unit: null };
      if (factor === null) { entry.comparable = false; entry.unit = edge.unit; }
      entry.need = round(entry.need + using * edge.quantity * (factor ?? 1));
      needs.set(edge.child, entry);
    }
  }
  return { needs, missing: [...new Set(missing)] };
}
