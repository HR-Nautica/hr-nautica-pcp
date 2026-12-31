import { withConnection } from './database.js';
import { CatalogError } from './product-catalog.js';
import { getConsumo } from './consumo-view.js';
import { writeLot } from './purchase-lots.js';
import { getSupplyAnalysis } from './supply-analysis.js';
import { SUPPLY_PLACES, changeOrders, findLine, isPieceUnit, lineOrigin, readSupplyState, supplyPlace, supplySku, validAmount, validQuantity } from './supply-program.js';

// Compra e chegada dos itens de uma OC (decisão do responsável em 29/12/2026). Só o Dar entrada soma no estoque.
//   pedida (requested): o que a OC pediu. comprada (ordered): o que Compras fechou, que passa a valer como "em pedido".
//   chegada (arrived): o que informaram que chegou; espera a conferência, que é o Dar entrada.
export const PURCHASE_REASONS = Object.freeze({ minimo: 'Volume mínimo', negociacao: 'Negociação comercial', outro: 'Outro' });
const round = value => Math.round(value * 1000) / 1000, text = (value, size) => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, size);
const purchaseLine = (orders, id, pending) => {
  const line = findLine(orders, id, pending);
  if (lineOrigin(line) === 'produzido') throw new CatalogError('Este item é produzido: a compra é só para OC.');
  return line;
};
const quantityFor = (line, value, name) => isPieceUnit(line.unit) ? validQuantity(value, name) : validAmount(value, name);

// Sem fornecedor, guarda só onde o item é conferido. O lugar escolhido vale também para as próximas OCs do mesmo item.
export async function saveSupplyPurchase(id, input, actor) {
  const supplier = text(input?.supplier, 120), reason = input?.reason || null, place = input?.place, value = input?.value ?? null, saveLot = input?.saveLot === true;
  if (!Object.hasOwn(SUPPLY_PLACES, place ?? '')) throw new CatalogError('Escolha onde o item é conferido.');
  if (reason !== null && !Object.hasOwn(PURCHASE_REASONS, reason)) throw new CatalogError('Motivo inválido.');
  if (value !== null && (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1e9)) throw new CatalogError('Valor: informe um número a partir de zero.');
  let lot = null;
  return changeOrders({ requestId: input?.requestId, id, pending: input?.pending, quantity: input?.quantity, supplier, value, reason, place, ...(saveLot ? { saveLot } : {}) }, actor, 'SUP_COMPRA', ({ orders, at }) => {
    const line = purchaseLine(orders, id, input.pending), quantity = quantityFor(line, input.quantity, 'Quantidade comprada'), requested = line.requested ?? line.ordered, got = round(line.ordered - line.pending);
    line.place = place;
    orders.places = { ...orders.places, [supplySku(line.sku)]: place };
    if (!supplier) {
      if (line.purchase || quantity !== line.ordered || value !== null || saveLot) throw new CatalogError('Informe o fornecedor.');
      return { bought: false, place };
    }
    if (quantity <= got) throw new CatalogError(`Já entraram ${got}. Para encerrar o que falta, use Cancelar.`);
    if (quantity !== requested && !reason) throw new CatalogError('Informe o motivo de comprar uma quantidade diferente da pedida.');
    if (saveLot && (reason !== 'minimo' || lineOrigin(line) !== 'material')) throw new CatalogError('O lote mínimo só é salvo para material comprado pelo volume mínimo.');
    Object.assign(line, { requested, ordered: quantity, pending: round(quantity - got), purchase: { supplier, value: value === null ? null : Math.round(value * 100) / 100, reason: quantity === requested ? null : reason, by: actor, at } });
    if (saveLot) lot = { sku: line.sku, unit: line.unit, quantity };
    return { bought: true, place, requested, ordered: quantity, pending: line.pending };
  }, saveLot ? async client => { await writeLot(client, lot, actor); return { lot: lot.quantity }; } : null);
}

// Chegou, falta conferir: não mexe no estoque nem no que está em pedido. Zero desfaz.
export async function saveSupplyArrival(id, input, actor) {
  const receivedBy = text(input?.receivedBy, 100);
  return changeOrders({ requestId: input?.requestId, id, pending: input?.pending, quantity: input?.quantity, receivedBy }, actor, 'SUP_CHEGADA', ({ orders, at }) => {
    const line = purchaseLine(orders, id, input.pending);
    if (input.quantity === 0) { delete line.arrived; return { arrived: null }; }
    if (supplyPlace(line, orders) !== 'fabrica') throw new CatalogError('Este item é conferido fora da fábrica: quem confere dá a entrada direto.');
    line.arrived = { quantity: quantityFor(line, input.quantity, 'Quantidade que chegou'), by: receivedBy || actor, at, registered_by: actor };
    return { arrived: line.arrived.quantity };
  });
}

// Diferença entre o que informaram na chegada e o que foi conferido: fica em Entradas OK até alguém resolver com o fornecedor.
export async function solveSupplyDifference(id, input, actor) {
  const notes = text(input?.notes, 300);
  if (notes.length < 3) throw new CatalogError('Conte como a diferença foi resolvida.');
  return changeOrders({ requestId: input?.requestId, id, notes }, actor, 'SUP_DIFERENCA', ({ orders, at }) => {
    const entry = orders.history.find(item => item.difference && item.difference.id === id);
    if (!entry || entry.difference.solved) throw new CatalogError('Esta diferença já foi resolvida. Recarregue a tela.', 'SUPPLY_DIFFERENCE_GONE', 409);
    entry.difference = { ...entry.difference, solved: { by: actor, at, notes } };
    return { sku: entry.sku, notes };
  });
}

// O que a janela de compra precisa: ritmo do mês, o que sobra sem este pedido, lote mínimo e fornecedores já usados.
export async function getSupplyPurchase(id) {
  const { line, orders, registered } = await withConnection(async client => {
    const { orders } = await readSupplyState(client);
    return { orders, line: orders.lines.find(item => item.id === id), registered: (await client.query("SELECT COALESCE(NULLIF(trade_name,''),legal_name) AS name FROM public.product_suppliers WHERE status='active'")).rows.map(row => row.name) };
  });
  if (!line) throw new CatalogError('Este pedido já foi concluído ou cancelado. Recarregue a tela.', 'SUPPLY_LINE_GONE', 409);
  const known = [...orders.lines, ...orders.history].filter(item => item.purchase), sku = supplySku(line.sku), same = known.filter(item => supplySku(item.sku) === sku);
  const latest = list => list.toSorted((a, b) => b.purchase.at.localeCompare(a.purchase.at))[0]?.purchase.supplier ?? null;
  const suppliers = [...new Set([...registered, ...known.map(item => item.purchase.supplier)])].sort((a, b) => a.localeCompare(b, 'pt-BR'));
  const result = { suppliers, supplier: latest(same) ?? latest(known.filter(item => line.order && item.order === line.order)), monthly: null, left: null, lot: null };
  if (line.kit) return result;
  const material = (await getConsumo()).items.find(item => supplySku(item.sku) === sku);
  if (material) return { ...result, monthly: material.monthly, left: material.left === null ? null : round(material.left - line.pending), lot: material.lot };
  const row = (await getSupplyAnalysis()).rows.find(item => supplySku(item.sku) === sku);
  return row && row.free !== null ? { ...result, monthly: row.monthly || null, left: round(Math.max(0, row.free) + row.on_order - row.used - line.pending), used: row.used, other_use: row.other_use } : result;
}
