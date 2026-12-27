// Média de venda parada (auditoria de 27/12/2026, item 12). O responsável definiu cerca de 3 meses de uso da média da planilha (21/12/2026);
// o mesmo prazo vale para a média dos suprimentos. Vencido o prazo, as telas avisam; nenhuma conta muda sozinha.
export const AVERAGE_REVIEW_MONTHS = 3;
const day = date => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(date);
// Conta a partir da data mais recente: carga da média ou confirmação de que ela continua valendo.
export function averageReview(dates, now = new Date()) {
  const latest = Math.max(...dates.map(value => value ? new Date(value).getTime() : NaN).filter(Number.isFinite));
  if (!Number.isFinite(latest)) return { since: null, reviewAt: null, overdue: false };
  const [year, month, date] = day(new Date(latest)).split('-').map(Number), last = new Date(Date.UTC(year, month - 1 + AVERAGE_REVIEW_MONTHS + 1, 0)).getUTCDate();
  const reviewAt = new Date(Date.UTC(year, month - 1 + AVERAGE_REVIEW_MONTHS, Math.min(date, last))).toISOString().slice(0, 10);
  return { since: new Date(latest).toISOString(), reviewAt, overdue: day(now) >= reviewAt };
}
