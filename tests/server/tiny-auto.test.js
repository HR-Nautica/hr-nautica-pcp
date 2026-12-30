import assert from 'node:assert/strict';
import test from 'node:test';
import { config } from '../../server/config.js';
import { createTinyClient, readTinyPosition, requestToken } from '../../server/tiny-api.js';
import { isDue, seal, unseal } from '../../server/tiny-auto.js';
import { fakeTiny, tinyOrder, tinyStock } from '../helpers/fake-tiny.js';

const connect = (tiny, options = {}) => { tiny.refresh = 1; const waits = []; return { waits, client: createTinyClient({ token: async force => { if (force) tiny.refresh++; return 'acesso-' + tiny.refresh; }, fetch: tiny.fetch, sleep: async ms => { waits.push(ms); }, ...options }) }; };

test('estoque só do depósito Geral, em páginas; SKU repetido ou sem depósito fica sem saldo', async () => {
  const tiny = fakeTiny({ stock: [...Array.from({ length: 230 }, (_, index) => tinyStock('SKU ' + index, index)), { ...tinyStock('rep', 1), idProduto: 'a' }, { ...tinyStock('REP', 2), idProduto: 'b' }, { idProduto: 'x', sku: 'SEM', depositos: [] }],
    orders: [tinyOrder(1, 0, [['SKU 1', 1]])] });
  const position = await readTinyPosition(connect(tiny).client);
  assert.deepEqual([position.stock.size, position.stock.get('SKU 229'), position.stock.get('REP'), position.stock.get('SEM')], [232, 229, null, null]);
  assert.deepEqual([position.repeated, position.noDeposit], [['REP'], 1]);
});

test('vendido: 5 situações, só o marcador, sem serviço, com a natureza', async () => {
  for (const markerName of ['marcadores', 'marcadores[]']) {
    const tiny = fakeTiny({ markerName, stock: [tinyStock('A', 1)], orders: [tinyOrder(1, 0, [['a', 2], ['B', 1.5]]), tinyOrder(2, 9, [['A', 3]], { nature: 'Bonificação' }), tinyOrder(3, 1, [['A', 50]]), tinyOrder(4, 3, [['A', 70]], { marker: 'outra' }), tinyOrder(5, 4, [['FRETE', 1, 'S'], ['', 4]])] });
    const { sold, orders, withoutSku } = await readTinyPosition(connect(tiny).client);
    assert.deepEqual([...sold].map(([sku, entry]) => [sku, entry.quantity, entry.natures]), [['A', 5, { Venda: 2, Bonificação: 3 }], ['B', 1.5, { Venda: 1.5 }]]);
    assert.deepEqual([orders, withoutSku], [3, 4]);
    assert.equal(tiny.calls.some(call => call.method !== 'GET'), false);
  }
});

test('filtro de marcador ignorado pelo Tiny interrompe a busca em vez de somar pedidos de fora', async () => {
  const tiny = fakeTiny({ markerName: 'outro-nome', stock: [tinyStock('A', 1)], orders: [tinyOrder(1, 0, [['A', 2]])] });
  await assert.rejects(readTinyPosition(connect(tiny).client), /marcador "hrnautica"/);
});

test('limite por minuto, token vencido e permissão negada', async () => {
  const tiny = fakeTiny({ stock: [tinyStock('A', 1)] }), { client, waits } = connect(tiny);
  let limited = 1;
  tiny.before = () => limited-- > 0 ? { status: 429, headers: { 'X-RateLimit-Reset': '07' } } : null;
  await client.get('/estoque', { limit: 1, offset: 0 });
  assert.deepEqual(waits, [8000]);
  let first = true;
  tiny.before = () => { if (!first) return null; first = false; return { status: 401 }; };
  assert.equal((await client.get('/estoque', { limit: 1, offset: 0 })).itens.length, 1);
  assert.equal(tiny.refresh, 2);
  tiny.before = () => ({ status: 403 });
  await assert.rejects(client.get('/estoque'), { code: 'TINY_REFUSED' });
  await assert.rejects(connect(tiny, { deadline: Date.now() - 1 }).client.get('/estoque'), /20 minutos/);
  await assert.rejects(requestToken({}, { fetch: async () => { throw new Error('sem rede'); } }), /não conseguiu acessar/);
});

test('lista que muda durante a leitura é lida de novo', async () => {
  const tiny = fakeTiny({ stock: Array.from({ length: 150 }, (_, index) => tinyStock('S' + index, 1)) });
  let pages = 0;
  // Um item sai do começo entre a 1ª e a 2ª página e volta: sem reler, faltaria um.
  tiny.before = () => { pages++; if (pages === 2) tiny.stock.push(tiny.stock.shift()); return null; };
  assert.equal((await connect(tiny).client.list('/estoque', {}, row => row.idProduto)).length, 150);
  assert.equal(pages, 4);
});

test('horário: uma vez por dia a partir das 7h, com até 3 tentativas', () => {
  const at = text => Date.parse(text + '-03:00'), run = (text, ok, trigger = 'diario') => ({ at: new Date(at(text)).toISOString(), finished_at: new Date(at(text)).toISOString(), ok, trigger });
  assert.equal(isDue([], at('2026-12-31T06:59:00')), false);
  assert.equal(isDue([], at('2026-12-31T07:00:00')), true);
  assert.equal(isDue([], at('2026-12-31T23:30:00')), true);
  assert.equal(isDue([run('2026-12-30T07:00:00', true)], at('2026-12-31T07:00:00')), true);
  assert.equal(isDue([run('2026-12-31T07:00:00', true)], at('2026-12-31T09:00:00')), false);
  assert.equal(isDue([run('2026-12-31T08:00:00', true, 'manual')], at('2026-12-31T09:00:00')), true);
  assert.equal(isDue([run('2026-12-31T07:00:00', false)], at('2026-12-31T07:10:00')), false);
  assert.equal(isDue([run('2026-12-31T07:00:00', false)], at('2026-12-31T07:15:00')), true);
  assert.equal(isDue(['07:00', '07:20', '07:40'].map(time => run('2026-12-31T' + time + ':00', false)).reverse(), at('2026-12-31T12:00:00')), false);
});

test('chaves cifradas: outra chave do servidor não lê', () => {
  const previous = config.proxySharedSecret;
  try {
    config.proxySharedSecret = 'a'.repeat(40);
    const text = seal({ clientSecret: 'segredo' });
    assert.equal(Buffer.from(text, 'base64').includes('segredo'), false);
    assert.deepEqual(unseal(text), { clientSecret: 'segredo' });
    config.proxySharedSecret = 'b'.repeat(40);
    assert.throws(() => unseal(text), { code: 'TINY_REFUSED' });
    config.proxySharedSecret = '';
    assert.throws(() => seal({}), { code: 'TINY_KEY_MISSING' });
  } finally { config.proxySharedSecret = previous; }
});
