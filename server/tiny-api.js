import { CatalogError } from './product-catalog.js';

// API v3 do Tiny (Olist ERP), só leitura. Documentação: https://api-docs.erp.olist.com
const LOGIN = 'https://accounts.tiny.com.br/realms/tiny/protocol/openid-connect', API = 'https://api.tiny.com.br/public-api/v3';
const PAGE = 100, RETRIES = 5;
// Filtros dos relatórios que o responsável usa (prints de 30/12/2026).
export const TINY_RULE = Object.freeze({
  deposit: 'Geral',
  marker: 'hrnautica',
  // Em aberto, Aprovado, Preparando envio, Pronto para envio e Não entregue.
  situations: Object.freeze([0, 3, 4, 7, 9]),
  // Janela móvel: com "de 01/01", os pedidos abertos em dezembro sumiriam do vendido na virada do ano.
  months: 12
});
export class TinyError extends CatalogError { constructor(message, code = 'TINY_UNAVAILABLE') { super(message, code, 502); } }
const OFFLINE = 'O servidor não conseguiu acessar o Tiny. Confira a internet do servidor.';
const plain = value => String(value ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().toLowerCase();
const skuKey = value => String(value ?? '').trim().replace(/[a-z]/g, letter => letter.toUpperCase());
const round = value => Math.round(value * 1e8) / 1e8;
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

export const loginUrl = ({ clientId, redirectUri, state }) => `${LOGIN}/auth?` + new URLSearchParams({ client_id: clientId, redirect_uri: redirectUri, scope: 'openid', response_type: 'code', state });

// Troca o código ou o refresh token por um novo par de tokens.
export async function requestToken(params, { fetch = globalThis.fetch } = {}) {
  let response, data;
  try {
    response = await fetch(LOGIN + '/token', { method: 'POST', body: new URLSearchParams(params), signal: AbortSignal.timeout(20000) });
    data = await response.json();
  } catch { throw new TinyError(OFFLINE); }
  if (response.ok && data.access_token && data.refresh_token) return data;
  if (['invalid_client', 'unauthorized_client'].includes(data.error)) throw new TinyError('O Tiny não aceitou o Client ID ou o Client Secret.', 'TINY_REFUSED');
  if (data.error === 'invalid_grant') throw new TinyError('A autorização do Tiny venceu. Conecte de novo.', 'TINY_REFUSED');
  throw new TinyError('O Tiny não respondeu ao pedido de acesso. Tente de novo em alguns minutos.');
}
export async function reachesTiny({ fetch = globalThis.fetch } = {}) {
  try { return (await fetch(LOGIN.replace('/protocol/openid-connect', '/.well-known/openid-configuration'), { signal: AbortSignal.timeout(5000) })).ok; } catch { return false; }
}

// `token(force)` devolve o token de acesso. O limite de consultas é por minuto e vem nos cabeçalhos.
export function createTinyClient({ token, fetch = globalThis.fetch, sleep = wait, deadline = Date.now() + 20 * 60000 }) {
  async function get(path, params = {}) {
    let renewed = false;
    for (let attempt = 1; ; attempt++) {
      if (Date.now() > deadline) throw new TinyError('A busca no Tiny passou de 20 minutos e foi interrompida.');
      let response, data;
      try {
        response = await fetch(API + path + '?' + new URLSearchParams(params), { headers: { Authorization: 'Bearer ' + await token(false), Accept: 'application/json' }, signal: AbortSignal.timeout(30000) });
        data = await response.json().catch(() => null);
      } catch (error) {
        if (error instanceof CatalogError) throw error;
        if (attempt >= RETRIES) throw new TinyError(OFFLINE);
        await sleep(attempt * 3000); continue;
      }
      const reset = Math.min(Number(response.headers.get('x-ratelimit-reset')) || 0, 120), left = response.headers.get('x-ratelimit-remaining');
      if (response.ok && data) {
        if (left !== null && Number(left) < 1) await sleep((reset || 60) * 1000 + 1000);
        return data;
      }
      if (response.status === 401 && !renewed) { renewed = true; await token(true); continue; }
      if ([401, 403].includes(response.status)) throw new TinyError('O Tiny negou a leitura. Confira no aplicativo a permissão de Leitura em Produtos, Estoque e Pedidos, e conecte de novo.', 'TINY_REFUSED');
      if ((response.status === 429 || response.status >= 500 || response.ok) && attempt < RETRIES) { await sleep(response.status === 429 ? (reset || 60) * 1000 + 1000 : attempt * 3000); continue; }
      throw new TinyError(`O Tiny respondeu com erro ${response.status} em ${path}.`);
    }
  }
  // Lista inteira, sem repetir. Se ela mudar durante a leitura e faltar item, lê mais uma vez.
  async function list(path, params, idOf) {
    for (let round = 1; round <= 2; round++) {
      const found = new Map();
      for (let offset = 0, total = Infinity; offset < total;) {
        const { itens = [], paginacao } = await get(path, { ...params, limit: PAGE, offset });
        if (!Number.isInteger(paginacao?.total)) throw new TinyError(`O Tiny não informou o total de ${path}.`);
        total = paginacao.total; offset += itens.length;
        for (const item of itens) found.set(idOf(item), item);
        if (!itens.length || offset >= total) { if (found.size >= total) return [...found.values()]; break; }
      }
    }
    throw new TinyError('A lista do Tiny mudou durante a leitura e veio incompleta.');
  }
  return { get, list };
}

// A documentação não diz como o filtro de marcador é escrito. Um filtro ignorado somaria pedidos de fora, então ele é provado antes de usar:
// um marcador que não existe não pode trazer nada, e o verdadeiro precisa trazer.
async function markerParam(client, params) {
  for (const name of ['marcadores', 'marcadores[]']) {
    const total = async value => (await client.get('/pedidos', { ...params, [name]: value, limit: 1, offset: 0 })).paginacao?.total;
    try { if (await total('hrn-marcador-inexistente') === 0 && await total(TINY_RULE.marker) > 0) return { [name]: TINY_RULE.marker }; }
    catch (error) { if (!/erro 4\d\d/.test(error.message)) throw error; }
  }
  throw new TinyError(`Não foi possível separar os pedidos pelo marcador "${TINY_RULE.marker}".`);
}

// Estoque do depósito Geral e peças vendidas, por SKU.
export async function readTinyPosition(client, now = new Date()) {
  const at = now.toISOString(), stock = new Map(), repeated = new Set(), noDeposit = [];
  for (const item of await client.list('/estoque', {}, row => row.idProduto)) {
    const sku = skuKey(item.sku), deposits = (item.depositos ?? []).filter(row => plain(row.nome) === plain(TINY_RULE.deposit));
    if (!sku) continue;
    if (stock.has(sku)) repeated.add(sku);
    if (deposits.length !== 1 || !Number.isFinite(deposits[0].saldo)) { noDeposit.push(sku); stock.set(sku, null); } else stock.set(sku, deposits[0].saldo);
  }
  // SKU repetido no Tiny: não dá para saber qual saldo vale.
  for (const sku of repeated) stock.set(sku, null);
  const since = new Date(now); since.setUTCMonth(since.getUTCMonth() - TINY_RULE.months);
  const params = { dataInicial: since.toISOString().slice(0, 10), origemPedido: 0 }, filter = { ...params, ...await markerParam(client, params) }, orders = new Map(), sold = new Map();
  for (const situacao of TINY_RULE.situations) for (const order of await client.list('/pedidos', { ...filter, situacao }, row => row.id)) orders.set(order.id, order);
  let counted = 0, withoutSku = 0;
  for (const id of orders.keys()) {
    const order = await client.get('/pedidos/' + id);
    // Faturado ou cancelado entre a lista e a leitura do pedido.
    if (!TINY_RULE.situations.includes(order.situacao)) continue;
    counted++;
    for (const { produto, quantidade } of order.itens ?? []) {
      if (produto?.tipo === 'S') continue;
      if (!Number.isFinite(quantidade) || quantidade < 0) throw new TinyError(`O pedido ${order.numeroPedido} veio do Tiny com quantidade inválida.`);
      const sku = skuKey(produto?.sku), nature = order.naturezaOperacao?.nome || 'Sem natureza';
      if (!sku) { withoutSku += quantidade; continue; }
      const entry = sold.get(sku) ?? { quantity: 0, description: produto.descricao ?? '', natures: {} };
      entry.quantity = round(entry.quantity + quantidade); entry.natures[nature] = round((entry.natures[nature] ?? 0) + quantidade);
      sold.set(sku, entry);
    }
  }
  return { at, stock, sold, orders: counted, withoutSku: round(withoutSku), noDeposit: noDeposit.length, repeated: [...repeated] };
}
