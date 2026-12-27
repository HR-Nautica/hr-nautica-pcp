import { productionHorizon } from './stage-flow.js';
// Tradução das fórmulas de 3-Cobertura, células I7:P7.
export const COVERAGE_DEFAULTS = Object.freeze({ targetMonths: 2, averageFactor: 1, productionMonths: 3 });
const numeric = value => value === null || value === undefined || value === '' || !Number.isFinite(Number(value)) ? null : Number(value);

// Cobertura!L (Prio2) da planilha PCP_18.12.26: em falta, -1 + Estoque 1/100 (maior falta, mais urgente);
// senão a cobertura em meses truncada em uma casa, com as exceções da planilha.
export function prio2FromStock(stockOne, monthly, description = '', virtual = stockOne) {
  const stock = numeric(stockOne), average = numeric(monthly), projected = numeric(virtual);
  if (stock === null) return null;
  if (stock < 0) return Math.round((-1 + stock / 100) * 1e6) / 1e6;
  if (average === null || projected === null) return null;
  const raw = projected < 0 ? (average === 0 ? null : projected / average)
    : /max\./i.test(description || '') ? 0 : average < 2 ? 5 : stock / average;
  return raw === null ? null : Math.trunc(raw * 10) / 10;
}

export function calculateHeliceCoverage(item, parameters = COVERAGE_DEFAULTS) {
  const physical = numeric(item.physical_quantity), sold = numeric(item.expected_outgoing_quantity);
  const average = numeric(item.monthly_average);
  const monthly = average === null ? null : average * parameters.averageFactor;
  const stockOne = physical === null || sold === null ? null : physical - sold + (numeric(item.awaiting_tiny_quantity) ?? 0);
  const production = numeric(item.incoming_quantity) ?? 0;
  const virtual = stockOne === null ? null : stockOne + production;
  const prio2 = prio2FromStock(stockOne, monthly, item.description, virtual);
  // A planilha retorna 6 quando a média é zero (1 + 5), não infinito.
  const coverage = monthly === null ? null : monthly === 0 ? 6 : virtual === null ? null : virtual / monthly;
  // Meses do Colocar OP: a planilha usa um só horizonte; o giro baixo repõe até 5 (responsável, 22/12/2026).
  const horizon = monthly === null ? null : productionHorizon(monthly, parameters.productionMonths);
  const deficit = virtual === null || monthly === null ? null : monthly * horizon - virtual;
  // Sem média (hélice nova), o que já foi vendido e não está em estoque nem em produção ainda precisa de OP (auditoria de 27/12/2026, M1).
  const shortage = deficit ?? (virtual < 0 ? -virtual : null);
  const suggested = /^COQ/.test(item.description || '') ? 0 : shortage === null ? null : Math.max(0, Math.ceil(shortage / 10) * 10);
  return { ...item, monthly_average: monthly, stock_one_quantity: stockOne, virtual_quantity: virtual,
    prio2, coverage_months: coverage, suggested_op: suggested, production_months: horizon,
    target_stock_quantity: monthly === null || stockOne === null ? null : Math.max(0, monthly * parameters.targetMonths - stockOne) };
}

export function rankHeliceCoverage(items) {
  return [...items].sort((a, b) => {
    if ((a.prio2 === null) !== (b.prio2 === null)) return a.prio2 === null ? 1 : -1;
    return (a.prio2 ?? 0) - (b.prio2 ?? 0) || a.primary_sku.localeCompare(b.primary_sku, 'pt-BR') || a.id.localeCompare(b.id);
  }).map((item, index) => ({ ...item, general_priority: item.prio2 === null ? null : index + 1 }));
}
