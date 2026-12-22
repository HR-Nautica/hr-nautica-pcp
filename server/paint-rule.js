// Envio do Estoque usinado (etapa 5) para a Pintura — regra de mínimo e máximo pedida pelo responsável em 22/12/2026.
// Cobertura = (físico − vendido + peças do item da Pintura à Gravação) ÷ média mensal.
// Só envia quando a cobertura chega a `send`; repõe até `fill`; o lote segue inteiro se não passar de `ceiling`.
// Giro baixo (menos de 50 pç/mês) vende de forma irregular: espera menos para enviar e repõe mais de uma vez,
// o que evita falta e faz menos envios de poucas peças.
export const PAINT_STAGE = 5;
export const PAINT_RULE = Object.freeze({
  lowTurnover: 50,
  normal: Object.freeze({ send: 2, fill: 3, ceiling: 3.5 }),
  low: Object.freeze({ send: 3, fill: 5, ceiling: 6 })
});
const numeric = value => value === null || value === undefined || value === '' || !Number.isFinite(Number(value)) ? null : Number(value);
const months = (quantity, monthly) => monthly > 0 ? Math.trunc(Math.round(quantity / monthly * 1e6) / 1e5) / 10 : null;

// `available` = físico − vendido + peças à frente. Sem saldo, ou sem média e sem falta, não há regra (null).
export function paintPlan({ available, monthly, pieces }) {
  const base = numeric(available), average = numeric(monthly);
  if (base === null || (average === null && base >= 0)) return null;
  const low = (average ?? 0) < PAINT_RULE.lowTurnover, rule = low ? PAINT_RULE.low : PAINT_RULE.normal;
  const coverage = months(base, average);
  const due = base < 0 || (coverage !== null && coverage <= rule.send);
  const fill = Math.max(10, Math.ceil(Math.round((rule.fill * (average ?? 0) - base) * 1e6) / 1e7) * 10);
  const send = !due ? 0 : base + pieces <= rule.ceiling * (average ?? 0) ? pieces : Math.min(pieces, fill);
  return { send, hold: pieces - send, coverage, after: months(base + send, average), low, rule };
}
