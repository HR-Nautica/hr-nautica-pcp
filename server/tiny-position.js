// Peça pronta ou recebida que o físico do Tiny ainda não contém. `position`: de quando é o físico do item.
// `not_in_tiny_at`: posição em que alguém confirmou, no Atualizar PCP, que a peça ainda não tinha sido lançada no Tiny (auditoria de
// 27/12/2026, A7). Vale até chegar uma posição mais nova, quando a pergunta é feita de novo.
const time = value => value === null || value === undefined ? null : new Date(value).getTime();
export function outsideTiny(entry, position) {
  const at = time(position);
  // in_stock: já entrou no estoque controlado pelo sistema.
  if (at === null || entry.in_tiny || entry.in_stock) return false;
  return Date.parse(entry.at) > at || Date.parse(entry.not_in_tiny_at) >= at;
}
