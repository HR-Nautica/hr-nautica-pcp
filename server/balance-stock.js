import { applyControl, readControl } from './consumo-stock.js';
import { readHeliceOrders } from './helice-order-store.js';
import { readLiga } from './liga-stock.js';
import { boardStageOf, readBrutoProducts, readOpenBrutoLots } from './production-board.js';
import { BRUTO_LAST_STAGE, FINISHED_STAGE, buchaStageOf } from './production-stages.js';
import { supplySku } from './supply-program.js';
import { unitFactor } from './supply-bom.js';
import { outsideTiny } from './tiny-position.js';

// Estoque do balanço que vem do PCP (decisão do responsável em 31/12/2026): do Tiny, só o estoque acabado; o que está em processo vem daqui.
// - Brutos em estoque e peças em processo, do polimento em diante. Em "Produzindo fundido" a liga ainda não foi baixada e conta como liga.
// - Buchas: a soma da tela Buchas (finalizada + OP em aberto + vulcanização, retrabalho e recebimento), pelo preço de custo. A OP aberta conta porque
//   a matéria-prima é comprada na abertura. A do Tiny não entra, para a pronta não contar duas vezes; bucha sem saldo no PCP continua com a do Tiny.
// - Liga e materiais com o saldo no PCP. Material ainda não contado aqui continua com o saldo do Tiny.
export const ALLOY_SKU = 'HR ALU 001';
// Posição guardada por uma regra anterior é relida (balance-closing.js).
export const OWN_RULE = 4;
const BUCHA_NAMES = { aguardando: 'OP em aberto', usinagem: 'OP em aberto', vulcanizacao: 'Vulcanização', retrabalho: 'Retrabalho', recebimento: 'Aguardando recebimento' };
const isAlloy = sku => /^HR ALU\b/.test(sku), isFoundry = code => /^(COQUILHA \d+|INJETADA)$/.test(code);
// Cadastros do Tiny para bruto (B …, HR-HC, HR-HI): as mesmas peças já vêm das etapas do PCP.
export const isTinyRaw = (sku, description) => /^(B |HR-H[CI]-|COQUILHA \d|NR \d|INJETADA$)/.test(sku) || /^H[ÉE]LICE (BRUTA|COQUILHADA)/i.test(String(description ?? '').trim());

// Só quantidades; o custo é aplicado depois. Linha: { kind, sku, description, quantity, unit?, helices? }.
export async function readOwnStock(client) {
  const orders = await readHeliceOrders(client), open = orders.filter(order => ['open', 'waiting'].includes(order.status)), lines = new Map();
  const add = (kind, sku, description, quantity, extra = {}) => {
    if (!(quantity > 0)) return;
    const key = [kind, sku, description].join('|'), line = lines.get(key);
    if (line) line.quantity += quantity; else lines.set(key, { kind, sku, description, quantity, ...extra });
  };
  // Hélice → bruto pelo cadastro; helices: as que usam o bruto, para o custo do NR.
  const links = (await client.query(`SELECT DISTINCT p.id AS helice_id,p.primary_sku AS helice,c.id AS bruto_id,c.primary_sku AS bruto FROM public.product_bom_lines b JOIN public.master_items p ON p.id=b.parent_product_id
    JOIN public.master_items c ON c.id=b.child_product_id WHERE c.item_type='Hélice bruta' AND b.link_status<>'inactive' ORDER BY c.primary_sku,p.primary_sku`)).rows;
  const usersOf = code => links.filter(link => supplySku(link.bruto) === code).map(link => supplySku(link.helice));
  for (const product of await readBrutoProducts(client)) if (product.stock_authority === 'erp') { const code = supplySku(product.primary_sku); add('bruto', code, 'Bruto em estoque', Number(product.physical_quantity), { helices: usersOf(code) }); }
  for (const lot of await readOpenBrutoLots(client)) if (lot.stage >= BRUTO_LAST_STAGE) add('processo', supplySku(lot.code), 'Bruto em polimento', Number(lot.quantity), { helices: usersOf(supplySku(lot.code)) });
  for (const order of open) {
    if (order.kind === 'bucha') continue;
    const stage = boardStageOf(order), sku = supplySku(order.sku), pieces = Number(order.remaining_quantity);
    if (order.kind === 'bruto') { if (stage === null || stage >= BRUTO_LAST_STAGE) add('processo', sku, 'Bruto em polimento', pieces, { helices: usersOf(sku) }); continue; }
    if (stage !== null && (stage < BRUTO_LAST_STAGE || stage >= FINISHED_STAGE)) continue;
    // Primeiro o bruto que saiu do estoque nesta OP; sem ele, o do cadastro.
    const own = links.filter(link => link.helice_id === order.product_id), used = own.find(link => (order.consumption ?? []).some(item => item.product_id === link.bruto_id)) ?? own.find(link => isFoundry(supplySku(link.bruto))) ?? own[0], code = used ? supplySku(used.bruto) : null;
    if (code && isFoundry(code)) add('processo', code, 'Hélice em processo', pieces, { helices: [] });
    else add('processo', code ?? sku, 'Hélice em processo · ' + sku, pieces, { helices: [sku] });
  }
  const items = (await client.query(`SELECT i.id,i.primary_sku,i.description,i.unit,i.item_type,i.status,s.physical_quantity,s.stock_authority,s.source_position_at
    FROM public.master_items i LEFT JOIN public.product_stock_balances s ON s.product_id=i.id WHERE i.status='active' AND i.item_type<>'Hélice bruta' ORDER BY i.primary_sku`)).rows;
  const byId = new Map(items.map(item => [item.id, item]));
  // Pronta no PCP e ainda não lançada no Tiny: saiu do processo e o estoque acabado não a mostra.
  for (const order of orders) if (!order.kind && order.status === 'completed' && outsideTiny({ at: order.finished_at, in_tiny: order.in_tiny, not_in_tiny_at: order.not_in_tiny_at }, byId.get(order.product_id)?.source_position_at)) add('pronta', supplySku(order.sku), 'Pronta, ainda fora do Tiny', Number(order.finished_quantity ?? 0));
  const buchas = items.filter(item => item.item_type === 'Bucha' && item.stock_authority === 'erp' && item.physical_quantity !== null).map(item => supplySku(item.primary_sku));
  for (const item of items) if (item.item_type === 'Bucha' && item.stock_authority === 'erp') add('bucha', supplySku(item.primary_sku), 'Finalizada', Number(item.physical_quantity ?? 0));
  for (const order of open) if (order.kind === 'bucha') add('bucha', supplySku(byId.get(order.product_id)?.primary_sku ?? order.sku), BUCHA_NAMES[buchaStageOf(order)] ?? 'OP em aberto', Number(order.remaining_quantity));
  // Saldos do PCP que entram no lugar dos do Tiny, também quando são zero.
  const replaced = {};
  for (const item of applyControl(items.filter(entry => entry.item_type !== 'Bucha'), await readControl(client))) if (item.controlled && !item.uncounted && item.physical_quantity !== null) replaced[supplySku(item.primary_sku)] = { kind: 'material', quantity: Number(item.physical_quantity), unit: item.unit, description: item.description };
  const { balance_kg: alloy } = await readLiga(client);
  return { rule: OWN_RULE, lines: [...lines.values()], buchas, replaced, alloy };
}

// Custo por peça do bruto: coquilha = alumínio × peso (já em `costs`); NR = custo da planilha, pela média das hélices que o usam.
const rawUnit = (line, costs, raw) => {
  if (costs[line.sku]?.source === 'aluminio') return costs[line.sku].cost;
  if (isFoundry(line.sku)) return 0;
  const known = (line.helices ?? []).map(sku => raw[sku]).filter(value => value > 0);
  return known.length ? known.reduce((sum, value) => sum + value, 0) / known.length : 0;
};
// Junta o acabado do Tiny com o que é do PCP. Devolve as linhas do PCP e o teste de quem sai do Tiny.
export function valueOwnStock(own, { book = {}, costs = {}, raw = {}, categoryOf }) {
  const rows = [], dropped = new Set(own.buchas ?? []), alloyKnown = own.alloy !== null && own.alloy !== undefined;
  const push = (sku, description, quantity, unit, category, kind) => { if (quantity > 0) rows.push({ sku, description, quantity, unit, category, kind }); };
  for (const line of own.lines) {
    if (line.kind === 'pronta') push(line.sku, line.description, line.quantity, book[line.sku]?.[0] || costs[line.sku]?.cost || 0, 'OK', line.kind);
    else if (line.kind === 'bucha') push(line.sku, line.description, line.quantity, costs[line.sku]?.cost || 0, 'MP', line.kind);
    else push(line.sku, line.description, line.quantity, rawUnit(line, costs, raw), 'MP', line.kind);
  }
  for (const [sku, { kind, quantity, unit, description }] of Object.entries(own.replaced)) {
    const category = book[sku]?.[1] ?? categoryOf(sku, description), cost = costs[sku], factor = cost ? unitFactor(cost.unit, unit) : 1;
    // Acabado é sempre do Tiny. Sem como converter a unidade do custo (latão em metros, custo em kg), fica o saldo do Tiny.
    if (category === 'OK' || !factor) continue;
    dropped.add(sku);
    push(sku, description, quantity, (book[sku]?.[0] || cost?.cost || 0) / factor, category, kind);
  }
  if (alloyKnown) push(ALLOY_SKU, 'Liga de alumínio', own.alloy, book[ALLOY_SKU]?.[0] || costs[ALLOY_SKU]?.cost || 0, 'MP', 'liga');
  return { rows, skip: (sku, description) => dropped.has(sku) || isTinyRaw(sku, description) || alloyKnown && isAlloy(sku) };
}
