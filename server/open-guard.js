import { transaction } from './database.js';
import { CatalogError } from './product-catalog.js';

// Duas pessoas com a mesma sugestão na tela (27/12/2026): a segunda abertura é recusada até a tela ser recarregada.
// Hélice usinada não passa por aqui: o planToken da conferência já muda quando outra OP entra.
const LOCKS = ['helice-orders-v1', 'purchase-orders-v1', 'suprimentos-v1'];
const validTime = value => typeof value === 'string' && value.length <= 40 && !Number.isNaN(Date.parse(value));

// Momento em que a tela leu os dados. Quem abre OP ou OC grava a hora depois de obter o bloqueio exclusivo; esperar por ele
// garante que toda abertura anterior a este momento já aparece na leitura seguinte. A pausa separa os milésimos: sem ela, a abertura
// que acabou de terminar podia ter a mesma hora desta leitura, e a próxima era recusada à toa.
export async function captureSeenAt() {
  let seenAt = null;
  for (const lock of LOCKS) {
    await transaction(async client => {
      await client.query('SELECT pg_advisory_xact_lock_shared(hashtext($1))', [lock]);
      if (seenAt) return;
      await new Promise(done => setTimeout(done, 2));
      seenAt = new Date().toISOString();
    });
  }
  return seenAt;
}
export function requireSeenAt(input) {
  if (!validTime(input?.seenAt)) throw new CatalogError('Recarregue a tela antes de confirmar: a sugestão precisa ser conferida de novo.', 'SEEN_REQUIRED', 409);
  return input;
}
const time = value => new Date(value).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }).replace(',', ' às');
// opened: [{ number, sku, quantity, by, at }] já registrados para os mesmos itens.
export function refuseIfOpenedAfter(seenAt, opened) {
  if (!validTime(seenAt)) return;
  const newer = opened.filter(entry => validTime(entry.at) && Date.parse(entry.at) >= Date.parse(seenAt));
  if (!newer.length) return;
  const [first] = newer, amount = Number(first.quantity).toLocaleString('pt-BR');
  throw new CatalogError(`${first.sku}: ${first.by ?? 'outro usuário'} já gerou ${first.number ?? 'um pedido'} de ${amount} em ${time(first.at)}, depois que esta tela foi aberta.${newer.length > 1 ? ` Há mais ${newer.length - 1} na mesma situação.` : ''} Recarregue para ver a sugestão atual.`, 'ALREADY_OPENED', 409);
}
