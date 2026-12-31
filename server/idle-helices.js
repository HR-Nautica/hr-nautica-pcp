import { withConnection } from './database.js';
import { getHeliceAnalysis } from './helice-analysis.js';
import { normalizeIdentifier } from './production-board.js';
import { addMonths, currentMonth, median, readSalesHistory } from './sales-history.js';
import { followHelices, readSkuNames } from './sku-links.js';

// Hélices que pararam de vender: precisa produzir ou não (pedido do responsável em 31/12/2026). Só leitura: não abre OP nem muda a sugestão.
export const IDLE_RULE = Object.freeze({ recurring: 3, ahead: 3 });
const upTen = value => Math.ceil(Math.max(0, value) / 10) * 10, sum = list => list.reduce((total, value) => total + value, 0);

export function idleHelice({ values, months, uses, virtual, now = new Date() }) {
  const used = months.map((_, at) => at).filter(at => uses[at] !== 'fora' && values[at] !== null), sold = used.filter(at => values[at] > 0), last = sold.at(-1) ?? null;
  const idle = used.filter(at => last === null || at > last).length, today = currentMonth(now);
  // Os próximos 3 meses, no ano passado: hélice de temporada volta a vender mesmo depois de meses parada.
  const season = sum(Array.from({ length: IDLE_RULE.ahead }, (_, step) => months.indexOf(addMonths(today, step + 1 - 12))).filter(at => at >= 0 && uses[at] !== 'fora').map(at => values[at]));
  const recurring = sold.length >= IDLE_RULE.recurring, typical = Math.ceil(median(sold.map(at => values[at]))), keep = recurring ? Math.max(typical, season) : 0;
  const later = months.map((month, at) => ({ month, quantity: values[at] })).filter((entry, at) => entry.quantity > 0 && uses[at] === 'fora' && at > (used.at(-1) ?? -1));
  const missing = virtual === null ? null : keep - virtual;
  const decision = virtual === null ? 'conferir' : missing > 0 ? 'produzir' : recurring || virtual > 0 ? 'nao' : 'pedido';
  return { idle, last: last === null ? null : months[last], last_quantity: last === null ? null : values[last], months_sold: sold.length, typical, season, recurring, keep, later, decision, quantity: decision === 'produzir' ? upTen(missing) : 0 };
}

export async function getIdleHelices(now = new Date()) {
  const analysis = await getHeliceAnalysis();
  return withConnection(async client => {
    const history = await readSalesHistory(client);
    if (!history) return { history: null, items: [] };
    const listed = Object.entries(history.items).map(([sku, values]) => ({ sku, values })), bySku = new Map(followHelices(await readSkuNames(client, listed.map(entry => entry.sku)), listed).map(entry => [normalizeIdentifier(entry.sku), entry.values]));
    const { items: _items, ...summary } = history, none = history.months.map(() => 0);
    const items = analysis.items.map(item => ({ id: item.id, sku: item.primary_sku, description: item.description, stock_one: item.stock_one_quantity,
      incoming: Number(item.incoming_quantity ?? 0), virtual: item.virtual_quantity, suggested_op: item.suggested_op,
      ...idleHelice({ values: bySku.get(normalizeIdentifier(item.primary_sku)) ?? none, months: history.months, uses: history.uses, virtual: item.virtual_quantity, now }) })).filter(item => item.idle > 0);
    return { history: summary, used: history.uses.filter(use => use !== 'fora').length, items };
  });
}
