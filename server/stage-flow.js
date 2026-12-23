// Fluxo puxado das hélices (regras do responsável em 22/12/2026): 2 meses prontos e o restante do total no Estoque usinado;
// o bruto fica polido no Estoque bruto (CODAN) e só segue para a Usinagem para completar o total.
// Cobertura = (físico − vendido + peças do item nas etapas seguintes) ÷ média mensal.
// `total`: meses somando estoque e produção (repõe até aqui); `paint`: vai para a Pintura com essa cobertura ou menos;
// `ceiling`: o lote segue inteiro, sem dividir, se não passar disso.
// Giro baixo (menos de 50 pç/mês) vende de forma irregular: espera menos para pintar e repõe mais de uma vez,
// o que evita falta e faz menos envios de poucas peças.
// `paintMinLot` (responsável, 23/12/2026): ao dividir um lote para a Pintura, vão pelo menos 50 peças e ficam pelo menos 50;
// quando não dá para respeitar os dois lados, o lote segue inteiro.
export const FLOW_RULE = Object.freeze({
  paintMinLot: 50,
  lowTurnover: 50,
  normal: Object.freeze({ paint: 2, total: 3, ceiling: 3.5 }),
  low: Object.freeze({ paint: 3, total: 5, ceiling: 6 })
});
// Etapas em que a peça espera até ser necessária.
export const FLOW_GATES = Object.freeze({ 3: { here: 'Estoque bruto', next: 'Usinagem' }, 5: { here: 'Estoque usinado', next: 'Pintura' } });
// Divisão que deixa menos que o lote mínimo de um dos lados (só na ida para a Pintura).
export const splitsBelowPaintLot = (stage, going, held) => stage === 5 && held > 0 && Math.min(going, held) < FLOW_RULE.paintMinLot;
export const isLowTurnover = monthly => monthly < FLOW_RULE.lowTurnover;
// Total de meses do Colocar OP: o Horizonte de produção salvo; no giro baixo, nunca menos que o total dessa faixa.
export const productionHorizon = (monthly, productionMonths) => isLowTurnover(monthly) ? Math.max(FLOW_RULE.low.total, productionMonths) : productionMonths;

const numeric = value => value === null || value === undefined || value === '' || !Number.isFinite(Number(value)) ? null : Number(value);
const months = (quantity, monthly) => monthly > 0 ? Math.trunc(Math.round(quantity / monthly * 1e6) / 1e5) / 10 : null;

// `available` = físico − vendido + peças à frente. Sem saldo, ou sem média e sem falta, não há regra (null).
export function flowPlan({ stage, available, monthly, pieces, productionMonths = FLOW_RULE.normal.total }) {
  const base = numeric(available), average = numeric(monthly);
  if (base === null || (average === null && base >= 0)) return null;
  const low = isLowTurnover(average ?? 0), rule = low ? FLOW_RULE.low : FLOW_RULE.normal;
  const total = stage === 3 ? productionHorizon(average ?? 0, productionMonths) : rule.total, ceiling = total + rule.ceiling - rule.total;
  const coverage = months(base, average), missing = Math.round((total * (average ?? 0) - base) * 1e6) / 1e6;
  const due = stage === 3 ? missing > 0 : base < 0 || (coverage !== null && coverage <= rule.paint);
  const least = stage === 5 ? FLOW_RULE.paintMinLot : 10, part = Math.max(least, Math.ceil(missing / 10) * 10);
  const whole = base + pieces <= ceiling * (average ?? 0) || pieces - part < (stage === 5 ? least : 0);
  const send = !due ? 0 : whole ? pieces : part;
  return { stage, send, hold: pieces - send, coverage, after: months(base + send, average), low, limit: stage === 3 ? total : rule.paint };
}
