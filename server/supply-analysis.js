import { withConnection } from './database.js';
import { HELICE_LINE_TYPES, awaitingTiny, incomingBySku, kitOrderOf, kitOrders, lineOrigin, readSupplyState, splitSupplyLines, supplyDemand, supplyMonths, supplyNeed, supplyOrigin, supplyPlace, supplySku, tinyPositions } from './supply-program.js';
import { BOM_QUERY, buildBomGraph, explodeMaterials } from './supply-bom.js';
import { averageReview } from './average-review.js';
import { averageWindow, readActiveSales, supplyPace } from './sales-history.js';
import { attachTinyStockMetrics } from './tiny-stock-metrics.js';
import { applyControl, readControl } from './consumo-stock.js';

// Suprimentos → Análise de Produção (23/12/2026): todo produto ativo que não é hélice, bruto nem bucha.
// Livre = físico − vendido + recebido que o Tiny ainda não mostra, como o Estoque 1 das hélices. Responsável e pedidos vêm da programação (supply-program.js).
// Média: a das vendas mês a mês, quando é a fonte escolhida (31/12/2026); senão a última do Atualizar PCP; sem ela, a da planilha de suprimentos.
const numeric = value => value === null || value === undefined || value === '' || !Number.isFinite(Number(value)) ? null : Number(value);

// Prioridade (decisão do responsável em 23/12/2026): primeiro o que falta (livre negativo), pela maior quantidade; depois a menor cobertura;
// depois, sem média para calcular a cobertura, o menor estoque livre. Sem média, sem venda e zerado (ou negativo) vai para baixo: não gira.
// Pedidos em aberto não mudam a prioridade. Sem estoque informado fica no fim.
// Fora da programação: vendido sem saldo, físico negativo e o resto.
const loose = row => row.free === null || row.free >= 0 ? 2 : row.sold > 0 ? 0 : 1;
const tier = row => row.free === null ? 4 : row.free < 0 && (row.sold > 0 || row.monthly > 0) ? 0 : row.monthly > 0 ? 1 : row.free > 0 ? 2 : 3;
const scarcity = (a, b) => tier(a) - tier(b) || (tier(a) === 1 ? a.coverage - b.coverage : 0) || (tier(a) < 4 ? a.free - b.free : 0) || (b.monthly ?? 0) - (a.monthly ?? 0);
const compare = (a, b) => a.programmed !== b.programmed ? (a.programmed ? -1 : 1) : a.programmed
  ? scarcity(a, b) || a.description.localeCompare(b.description, 'pt-BR')
  : loose(a) - loose(b) || (loose(a) < 2 ? a.free - b.free : 0) || (b.sold ?? 0) - (a.sold ?? 0) || a.description.localeCompare(b.description, 'pt-BR');

const round = value => Math.round(value * 1000) / 1000;
const isMade = (id, row, graph) => graph.has(id) && row.origin !== 'revenda';
// O que ainda vai gastar material: OPs em aberto e o que já foi recebido delas, mas o Tiny ainda não mostra (a baixa do componente também não).
export function openDemand(lines, rows, graph, quantityOf = line => line.pending) {
  const bySku = new Map(rows.map(row => [supplySku(row.sku), row]));
  return [...lines.filter(line => !line.kit && lineOrigin(line) === 'produzido' && bySku.has(supplySku(line.sku))).map(line => ({ id: bySku.get(supplySku(line.sku)).id, quantity: quantityOf(line) })),
    ...rows.filter(row => row.awaiting > 0 && isMade(row.id, row, graph)).map(row => ({ id: row.id, quantity: row.awaiting, settled: true }))].filter(entry => entry.quantity > 0);
}
// Do que ainda vai gastar material, a parte já recebida: o material controlado aqui já teve a baixa dela.
export const settledOf = entries => { const sum = new Map(); for (const { id, quantity, settled } of entries) if (settled) sum.set(id, (sum.get(id) ?? 0) + quantity); return sum; };
// Componente vendido avulso e usado em montagem (auditoria de 27/12/2026, item 11): as duas necessidades somam antes de comparar com o saldo.
// Unidade da BOM que não se converte na do estoque fica de fora, como na tela de materiais.
function usedByOrders(entries, graph, rows, units) {
  if (!entries.length || !graph.size) return new Map();
  const demand = new Map(), items = new Map(rows.map(row => [row.id, { unit: units[supplySku(row.sku)] ?? row.unit, resale: row.origin === 'revenda', available: row.available, controlled: row.controlled }]));
  for (const { id, quantity } of entries) demand.set(id, (demand.get(id) ?? 0) + quantity);
  return new Map([...explodeMaterials({ demand, graph, items, settled: settledOf(entries) }).needs].filter(([, need]) => need.comparable).map(([id, need]) => [id, round(need.need)]));
}

export function buildSupplyRows(items, { program = null, lines = [], averages = null, history = [], graph = new Map(), units = {}, sales = null } = {}) {
  const previous = key => averages?.averages?.[key] !== undefined ? { monthly: averages.averages[key], at: averages.updated_at } : program?.averages?.[key] !== undefined ? { monthly: program.averages[key], at: program.imported_at } : null, pace = sales && supplyPace(sales, previous);
  const positions = tinyPositions(items), waiting = awaitingTiny(history, positions);
  const planned = new Map((program?.items ?? []).map(item => [supplySku(item.sku), item])), incoming = incomingBySku(lines, program?.kits, { history, positions }), months = supplyMonths(program);
  const base = items.filter(item => !HELICE_LINE_TYPES.includes(item.item_type)).map(item => {
    const key = supplySku(item.primary_sku), entry = planned.get(key), found = pace?.(key), monthly = found?.monthly ?? previous(key)?.monthly ?? 0;
    const physical = numeric(item.physical_quantity), sold = numeric(item.expected_outgoing_quantity), on_order = incoming.get(key) ?? 0, awaiting = waiting.get(key) ?? 0;
    const sale_reserve = entry ? round(months.total * (monthly - (found?.other ?? 0))) : 0, free = physical === null || sold === null ? null : round(physical + awaiting - sold);
    // Disponível para montagem: físico (negativo conta como zero) − vendido + em pedido − reserva da venda avulsa. O uso em montagem fica fora da reserva: as OPs já o descontam.
    const available = round(Math.max(0, (physical ?? 0) + awaiting) - (sold ?? 0) + on_order - sale_reserve);
    return { item, key, entry, id: item.id, free, available, sale_reserve, sku: item.primary_sku, description: item.description, type: item.item_type ?? 'Sem tipo', unit: item.unit, physical, sold, awaiting, on_order, monthly, other_use: found?.other ?? 0, controlled: Boolean(item.controlled), uncounted: Boolean(item.uncounted), origin: entry ? supplyOrigin(entry) : null };
  });
  const urgentOf = splitSupplyLines(lines, base, program, { history, positions });
  const used = usedByOrders(openDemand(lines, base, graph), graph, base, units), usedUrgent = usedByOrders(openDemand(lines, base, graph, line => urgentOf.get(line)?.urgent ?? 0), graph, base, units);
  return base.map(({ item, key, entry, ...row }) => {
    const { physical, awaiting, sold, on_order, monthly, other_use } = row, used_in_orders = used.get(row.id) ?? 0, used_urgent = Math.min(used_in_orders, usedUrgent.get(row.id) ?? 0);
    const need = supplyNeed({ physical: physical === null ? null : physical + awaiting, sold, incoming: on_order, monthly, months: months.total, used: used_in_orders, other_use }), moves = need.free !== null && (monthly > 0 || used_in_orders > 0 || sold > 0 && need.free < 0);
    return { ...row, ...need, used: used_in_orders, used_urgent,
      buy: entry ? need.buy : null, suggested: entry && need.buy ? Math.ceil(need.buy) : 0,
      // Falta para 1 mês de estoque mesmo quando chegar tudo o que está em aberto: precisa de OP ou OC urgente.
      urgent: entry && need.virtual !== null && (monthly > 0 || sold > 0 || used_urgent > 0) ? Math.max(0, Math.ceil(round(supplyDemand(months.urgent, { monthly, other_use, used: used_urgent }) - need.free - on_order))) : 0,
      // Do que está em aberto, quanto falta mandar para completar os meses de estoque.
      send: moves ? Math.min(on_order, Math.max(0, Math.ceil(round(supplyDemand(months.stock, { monthly, other_use, used: used_in_orders }) - need.free)))) : 0, programmed: Boolean(entry), no_average: Boolean(entry) && !(monthly > 0),
      responsible: entry?.responsible ?? null, has_bom: Boolean(item.has_bom), kit: program?.kits?.[key]?.map(part => ({ sku: part.sku, per_kit: part.per_kit })) ?? null };
  }).sort(compare).map((row, index) => ({ ...row, rank: row.programmed ? index + 1 : null }));
}

export async function readSupplies(client) {
  const items = (await client.query(`SELECT i.id,i.primary_sku,i.description,i.item_type,i.unit,s.physical_quantity,s.stock_authority,s.source_position_at,
    EXISTS(SELECT 1 FROM public.product_bom_lines b WHERE b.parent_product_id=i.id AND b.link_status<>'inactive') AS has_bom
    FROM public.master_items i LEFT JOIN public.product_stock_balances s ON s.product_id=i.id
    WHERE i.status='active' AND (i.item_type IS NULL OR i.item_type<>ALL($1::text[]))`, [HELICE_LINE_TYPES])).rows;
  await attachTinyStockMetrics(client, items);
  applyControl(items, await readControl(client));
  const { program, orders, averages, units: tinyUnits } = await readSupplyState(client), units = { ...tinyUnits, ...Object.fromEntries(items.filter(item => item.controlled).map(item => [supplySku(item.primary_sku), item.unit])) }, graph = buildBomGraph((await client.query(BOM_QUERY)).rows), sales = await readActiveSales(client);
  return { program, orders, averages, sales, units, graph, receipts: { history: orders.history, positions: tinyPositions(items) }, rows: buildSupplyRows(items, { program, lines: orders.lines, averages, history: orders.history, graph, units, sales }) };
}
const sourceOf = program => program ? { fileName: program.file_name, importedBy: program.imported_by, importedAt: program.imported_at, ...(({ total, stock, production }) => ({ months: total, stock, production }))(supplyMonths(program)) } : null;

export async function getSupplyAnalysis() {
  return withConnection(async client => {
    const { program, averages, sales, rows } = await readSupplies(client), found = new Set(rows.map(row => supplySku(row.sku)));
    return { rows, program: sourceOf(program), averages: averages ? { fileName: averages.file_name, updatedAt: averages.updated_at } : null,
      sales: sales && (window => ({ fileName: sales.file_name, from: sales.months[window[0]], to: sales.months[window.at(-1)] }))(averageWindow(sales)),
      averageReview: sales ? averageReview([sales.imported_at]) : program ? averageReview([averages?.updated_at ?? program.imported_at]) : null,
      missing: (program?.items ?? []).filter(item => !found.has(supplySku(item.sku))).map(item => item.sku) };
  });
}

// Pedidos em aberto na ordem de prioridade da Necessidade PCP. "HR JJY 006." é a peça do kit "HR JJY 006".
export async function getSupplyOrders() {
  return withConnection(async client => {
    const { program, orders, rows, receipts } = await readSupplies(client), rank = new Map(rows.map(row => [supplySku(row.sku), row.rank]));
    const split = splitSupplyLines(orders.lines, rows, program, receipts), kits = kitOrders({ lines: orders.lines, kits: program?.kits, ...receipts });
    const kitOf = line => { const order = kitOrderOf(kits, line); return order ? { quantity: order.quantity, done: order.done, possible: order.possible } : null; };
    const controlled = new Set(rows.filter(row => row.controlled).map(row => supplySku(row.sku)));
    const lines = orders.lines.map(line => ({ ...line, controlled: !line.kit && controlled.has(supplySku(line.sku)), kit_order: kitOf(line), split: split.get(line) ?? null, origin: lineOrigin(line), place: supplyPlace(line, orders), priority: rank.get(supplySku(line.sku).replace(/\.$/, '')) ?? null }))
      .sort((a, b) => (a.priority ?? Infinity) - (b.priority ?? Infinity) || String(a.date ?? '').localeCompare(String(b.date ?? '')) || a.description.localeCompare(b.description, 'pt-BR'));
    const parts = new Map(Object.values(program?.kits ?? {}).flat().map(part => [supplySku(part.sku), { sku: part.sku, description: part.description, quantity: orders.secondary[supplySku(part.sku)] ?? 0 }]));
    return { lines, program: sourceOf(program), secondary: [...parts.values()].sort((a, b) => a.description.localeCompare(b.description, 'pt-BR')) };
  });
}

// Entradas OK: o que chegou, total ou parcial, com os mesmos dias da planilha. Sem data do pedido ou previsão, o campo fica vazio.
const daysBetween = (from, to) => from && to ? Math.round((Date.parse(to) - Date.parse(from)) / 86400000) : null;
export const buildSupplyReceipts = history => history.map(item => ({ ...item, origin: lineOrigin(item), partial: item.left > 0, days: daysBetween(item.date, item.day), delay: daysBetween(item.due, item.day) }));
export async function getSupplyReceipts() {
  return withConnection(async client => ({ entries: buildSupplyReceipts((await readSupplyState(client)).orders.history) }));
}
