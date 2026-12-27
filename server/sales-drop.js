// Planilha de vendidos incompleta (auditoria de 27/12/2026, item 9). Item ausente continua valendo zero vendido, como definido;
// quando o vendido some sem o estoque baixar, a gravação pede uma confirmação a mais.
const round = value => Math.round(value * 1e6) / 1e6;
const amount = value => Number(value ?? 0) || 0;
export const SALES_DROP_RULE = Object.freeze({ items: 3, itemsShare: 1 / 3, piecesShare: 0.5 });

// `changes`: itens da conferência, com o físico e o vendido de antes e de agora.
// Peça que saiu do estoque foi entregue: essa parte da queda é normal e não conta.
export function salesDrop(changes, rule = SALES_DROP_RULE) {
  const before = changes.filter(item => item.fields.includes('expected_outgoing_quantity') && amount(item.previousMetrics.expected_outgoing_quantity) > 0);
  const pieces = round(before.reduce((sum, item) => sum + amount(item.previousMetrics.expected_outgoing_quantity), 0));
  const lost = before.map(item => {
    const sold = amount(item.previousMetrics.expected_outgoing_quantity), now = amount(item.metrics.expected_outgoing_quantity);
    const delivered = item.previous === null || item.current === null ? 0 : Math.max(0, Number(item.previous) - Number(item.current));
    return { sku: item.sku, description: item.description, sold, now, lost: round(Math.max(0, sold - now - delivered)),
      // Estava em falta e deixa de aparecer como falta só porque o vendido sumiu.
      hides_shortage: item.previous !== null && item.current !== null && Number(item.previous) < sold && Number(item.current) >= now };
  }).filter(item => item.lost > 0).sort((a, b) => b.hides_shortage - a.hides_shortage || b.lost - a.lost || a.sku.localeCompare(b.sku, 'pt-BR'));
  const zeroed = lost.filter(item => item.now === 0).length, gone = round(lost.reduce((sum, item) => sum + item.lost, 0));
  const manyItems = zeroed >= rule.items && zeroed >= before.length * rule.itemsShare, manyPieces = pieces > 0 && gone >= pieces * rule.piecesShare;
  return manyItems || manyPieces ? { previous_items: before.length, previous_pieces: pieces, zeroed, lost_pieces: gone, items: lost } : null;
}
