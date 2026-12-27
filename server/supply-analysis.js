import { withConnection } from './database.js';
import { HELICE_LINE_TYPES, awaitingTiny, incomingBySku, kitOrderOf, kitOrders, lineOrigin, readSupplyState, splitSupplyLines, supplyMonths, supplyNeed, supplyOrigin, supplySku, tinyPositions } from './supply-program.js';
import { attachTinyStockMetrics } from './tiny-stock-metrics.js';

// Suprimentos → Análise de Produção (23/12/2026): todo produto ativo que não é hélice, bruto nem bucha.
// Livre = físico − vendido + recebido que o Tiny ainda não mostra, como o Estoque 1 das hélices. Responsável e pedidos vêm da programação (supply-program.js).
// Média: a última do Atualizar PCP; sem ela, a da planilha de suprimentos.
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

export function buildSupplyRows(items, { program = null, lines = [], averages = null, history = [] } = {}) {
  const positions = tinyPositions(items), waiting = awaitingTiny(history, positions);
  const planned = new Map((program?.items ?? []).map(item => [supplySku(item.sku), item])), incoming = incomingBySku(lines, program?.kits, { history, positions }), months = supplyMonths(program);
  return items.filter(item => !HELICE_LINE_TYPES.includes(item.item_type)).map(item => {
    const key = supplySku(item.primary_sku), entry = planned.get(key), monthly = averages?.averages?.[key] ?? program?.averages?.[key] ?? 0;
    const physical = numeric(item.physical_quantity), sold = numeric(item.expected_outgoing_quantity), on_order = incoming.get(key) ?? 0, awaiting = waiting.get(key) ?? 0;
    const need = supplyNeed({ physical: physical === null ? null : physical + awaiting, sold, incoming: on_order, monthly, months: months.total }), moves = need.free !== null && (monthly > 0 || sold > 0 && need.free < 0);
    return { id: item.id, sku: item.primary_sku, description: item.description, type: item.item_type ?? 'Sem tipo', unit: item.unit, physical, sold, awaiting, on_order, monthly, ...need,
      buy: entry ? need.buy : null, suggested: entry && need.buy ? Math.ceil(need.buy) : 0,
      // Falta para 1 mês de estoque mesmo quando chegar tudo o que está em aberto: precisa de OP ou OC urgente.
      urgent: entry && need.virtual !== null && (monthly > 0 || sold > 0) ? Math.max(0, Math.ceil(Math.round((months.urgent * monthly - need.virtual) * 1000) / 1000)) : 0,
      // Do que está em aberto, quanto falta mandar para completar os meses de estoque.
      send: moves ? Math.min(on_order, Math.max(0, Math.ceil(Math.round((months.stock * monthly - need.free) * 1000) / 1000))) : 0, programmed: Boolean(entry), origin: entry ? supplyOrigin(entry) : null,
      responsible: entry?.responsible ?? null, has_bom: Boolean(item.has_bom), kit: program?.kits?.[key]?.map(part => ({ sku: part.sku, per_kit: part.per_kit })) ?? null };
  }).sort(compare).map((row, index) => ({ ...row, rank: row.programmed ? index + 1 : null }));
}

export async function readSupplies(client) {
  const items = (await client.query(`SELECT i.id,i.primary_sku,i.description,i.item_type,i.unit,s.physical_quantity,s.stock_authority,s.source_position_at,
    EXISTS(SELECT 1 FROM public.product_bom_lines b WHERE b.parent_product_id=i.id AND b.link_status<>'inactive') AS has_bom
    FROM public.master_items i LEFT JOIN public.product_stock_balances s ON s.product_id=i.id
    WHERE i.status='active' AND (i.item_type IS NULL OR i.item_type<>ALL($1::text[]))`, [HELICE_LINE_TYPES])).rows;
  await attachTinyStockMetrics(client, items);
  const { program, orders, averages, units } = await readSupplyState(client);
  return { program, orders, averages, units, receipts: { history: orders.history, positions: tinyPositions(items) }, rows: buildSupplyRows(items, { program, lines: orders.lines, averages, history: orders.history }) };
}
const sourceOf = program => program ? { fileName: program.file_name, importedBy: program.imported_by, importedAt: program.imported_at, ...(({ total, stock, production }) => ({ months: total, stock, production }))(supplyMonths(program)) } : null;

export async function getSupplyAnalysis() {
  return withConnection(async client => {
    const { program, averages, rows } = await readSupplies(client), found = new Set(rows.map(row => supplySku(row.sku)));
    return { rows, program: sourceOf(program), averages: averages ? { fileName: averages.file_name, updatedAt: averages.updated_at } : null,
      missing: (program?.items ?? []).filter(item => !found.has(supplySku(item.sku))).map(item => item.sku) };
  });
}

// Pedidos em aberto na ordem de prioridade da Necessidade PCP. "HR JJY 006." é a peça do kit "HR JJY 006".
export async function getSupplyOrders() {
  return withConnection(async client => {
    const { program, orders, rows, receipts } = await readSupplies(client), rank = new Map(rows.map(row => [supplySku(row.sku), row.rank]));
    const split = splitSupplyLines(orders.lines, rows, program, receipts), kits = kitOrders({ lines: orders.lines, kits: program?.kits, ...receipts });
    const kitOf = line => { const order = kitOrderOf(kits, line); return order ? { quantity: order.quantity, done: order.done, possible: order.possible } : null; };
    const lines = orders.lines.map(line => ({ ...line, kit_order: kitOf(line), split: split.get(line) ?? null, origin: lineOrigin(line), priority: rank.get(supplySku(line.sku).replace(/\.$/, '')) ?? null }))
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
