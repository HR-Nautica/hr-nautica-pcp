// Tiny de mentira para os testes: login, estoque e pedidos com os mesmos formatos da API v3.
export function fakeTiny({ stock = [], orders = [], markerName = 'marcadores[]', pageSize = 100 } = {}) {
  const calls = [], tiny = { stock, orders, calls, refresh: 0, refuse: false, before: null };
  const reply = (status, body, headers = {}) => new Response(JSON.stringify(body), { status, headers });
  tiny.fetch = async (input, options = {}) => {
    const url = new URL(input), path = url.pathname.replace('/public-api/v3', '');
    calls.push({ path, query: url.searchParams, method: options.method ?? 'GET', body: options.body });
    if (url.hostname === 'accounts.tiny.com.br') {
      if (!path.endsWith('/token')) return reply(200, {});
      if (tiny.refuse) return reply(400, { error: 'invalid_grant' });
      tiny.refresh++;
      return reply(200, { access_token: 'acesso-' + tiny.refresh, refresh_token: 'renova-' + tiny.refresh, expires_in: 14400 });
    }
    const early = tiny.before?.(path, options);
    if (early) return reply(early.status, early.body ?? {}, early.headers);
    if (options.headers.Authorization !== 'Bearer acesso-' + tiny.refresh) return reply(401, {});
    const page = list => { const offset = Number(url.searchParams.get('offset')), limit = Math.min(Number(url.searchParams.get('limit')), pageSize); return reply(200, { itens: list.slice(offset, offset + limit), paginacao: { limit, offset, total: list.length } }); };
    if (path === '/estoque') return page(tiny.stock);
    if (path === '/pedidos') {
      const situation = url.searchParams.get('situacao'), marker = url.searchParams.get(markerName);
      return page(tiny.orders.filter(order => (situation === null || order.situacao === Number(situation)) && (marker === null || order.marker === marker)).map(({ id, situacao }) => ({ id, situacao })));
    }
    const order = tiny.orders.find(item => path === '/pedidos/' + item.id);
    return order ? reply(200, order) : reply(404, {});
  };
  return tiny;
}
export const tinyStock = (sku, saldo, extra = []) => ({ idProduto: sku, sku, nome: sku, saldo: saldo + 5, depositos: [{ nome: 'Geral', saldo }, { nome: 'Avarias', saldo: 5 }, ...extra] });
export const tinyOrder = (id, situacao, items, { marker = 'hrnautica', nature = 'Venda' } = {}) => ({ id, numeroPedido: id, situacao, marker, naturezaOperacao: { nome: nature }, itens: items.map(([sku, quantidade, tipo = 'P']) => ({ produto: { sku, tipo, descricao: 'Item ' + sku }, quantidade })) });
