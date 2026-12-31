import { CatalogError } from './product-catalog.js';
import { brassInches, brassKgPerMeter } from './latao-stock.js';
import { supplySku } from './supply-program.js';

// Custo do latão pela nota de entrada (decisão do responsável em 31/12/2026): cada nota refaz o custo médio do diâmetro, em R$ por kg.
// Enquanto o diâmetro não tem nota, vale o custo que já está no sistema. Chave privada: aparece só na aba Diretoria.
export const BRASS_COSTS_KEY = 'hrn_custos_latao_v1';
const MAX_ENTRIES = 1000, round = (value, digits) => Math.round(value * 10 ** digits) / 10 ** digits;

const plain = value => String(value ?? '').replace(/&#(x?)([0-9a-f]+);/gi, (_all, hex, code) => String.fromCodePoint(Math.min(parseInt(code, hex ? 16 : 10) || 32, 0x10ffff)))
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
const tagOf = (xml, name) => { const found = new RegExp(`<(?:\\w+:)?${name}>([^<]*)</`).exec(xml); return found ? plain(found[1]) : null; };
const blockOf = (xml, name) => new RegExp(`<(?:\\w+:)?${name}[ >][\\s\\S]*?</(?:\\w+:)?${name}>`).exec(xml)?.[0] ?? '';
const KILOS = { KG: 1, KGS: 1, KILO: 1, QUILO: 1, KG1: 1, TON: 1000, TN: 1000, T: 1000 };

// XML da NF-e. Custo do item = o que se paga na nota: produtos − desconto + frete + seguro + outras despesas + IPI + ICMS-ST.
// ICMS, PIS e COFINS já estão no preço e não são descontados (decisão do responsável em 31/12/2026); ficam guardados.
export function parseNfe(buffer) {
  if (buffer.subarray(0, 5).toString('latin1') === '%PDF-') throw new CatalogError('Este é o PDF da nota (DANFE). Envie o arquivo XML, que o fornecedor manda junto, ou digite o custo por kg.');
  if (buffer.length > 5e6) throw new CatalogError('Arquivo grande demais para uma nota fiscal.');
  const head = buffer.subarray(0, 200).toString('latin1'), xml = buffer.toString(/encoding=["'](iso-8859-1|windows-1252)/i.test(head) ? 'latin1' : 'utf8'), invoice = blockOf(xml, 'infNFe');
  if (!invoice || tagOf(invoice, 'mod') !== '55') throw new CatalogError('Este arquivo não é o XML de uma nota fiscal eletrônica (NF-e).');
  const number = name => (block => { const text = tagOf(block, name); if (text === null) return 0; const value = Number(text); if (!/^\d+(\.\d+)?$/.test(text) || !Number.isFinite(value)) throw new CatalogError('A nota tem um valor inválido em ' + name + '.'); return value; });
  const groups = new Map();
  for (const det of invoice.match(/<(?:\w+:)?det [\s\S]*?<\/(?:\w+:)?det>/g) ?? []) {
    const product = blockOf(det, 'prod'), taxes = blockOf(det, 'imposto');
    if (tagOf(product, 'indTot') === '0') continue;
    const unit = (tagOf(product, 'uCom') ?? '').toUpperCase().replace(/\.$/, ''), other = (tagOf(product, 'uTrib') ?? '').toUpperCase().replace(/\.$/, ''), quantity = number('qCom')(product);
    const kg = KILOS[unit] ? quantity * KILOS[unit] : KILOS[other] ? number('qTrib')(product) * KILOS[other] : null;
    const tax = Object.fromEntries([['icms', 'vICMS'], ['ipi', 'vIPI'], ['pis', 'vPIS'], ['cofins', 'vCOFINS'], ['st', 'vICMSST'], ['fcp_st', 'vFCPST']].map(([key, name]) => [key, number(name)(taxes)]));
    const value = number('vProd')(product) - number('vDesc')(product) + number('vFrete')(product) + number('vSeg')(product) + number('vOutro')(product) + tax.ipi + tax.st + tax.fcp_st;
    // O mesmo produto pode vir em várias linhas, uma por lote.
    const code = tagOf(product, 'cProd') ?? '', description = (tagOf(product, 'xProd') ?? '').slice(0, 200), id = [code, description, unit].join('|'), item = groups.get(id);
    if (!item) groups.set(id, { code, description, unit, quantity, kg, value, tax });
    else { item.quantity += quantity; item.kg = item.kg === null || kg === null ? null : item.kg + kg; item.value += value; for (const key of Object.keys(tax)) item.tax[key] += tax[key]; }
  }
  const items = [...groups.values()].filter(item => item.value > 0 && item.quantity > 0).map((item, index) => ({ index, ...item, quantity: round(item.quantity, 4), kg: item.kg === null ? null : round(item.kg, 4), value: round(item.value, 2), cost_kg: item.kg > 0 ? round(item.value / item.kg, 4) : null }));
  if (!items.length) throw new CatalogError('A nota não tem nenhum item com valor.');
  return { key: /Id=["']NFe(\d{44})["']/.exec(invoice)?.[1] ?? null, number: tagOf(invoice, 'nNF'), supplier: tagOf(blockOf(invoice, 'emit'), 'xNome'), issued_at: tagOf(invoice, 'dhEmi') ?? tagOf(invoice, 'dEmi'), items };
}

// Diâmetros escritos na descrição do fornecedor, em polegadas: 7/8", 1.1/8, 1 1/8", 1", 22,22MM.
export function inchesIn(description) {
  const text = String(description ?? '').toUpperCase(), found = new Set();
  for (const [, whole, top, bottom] of text.matchAll(/(?<![\d/.,])(?:([1-9])["\s.-]{1,2})?(\d{1,2})\/(2|4|8|16|32|64)(?!\d)/g)) if (Number(top) < Number(bottom)) found.add(Number(whole ?? 0) + Number(top) / Number(bottom));
  for (const [, whole] of text.matchAll(/(?<![\d/.,])([1-9])\s?(?:"|''|POL)(?!\s?\d+\/)/g)) found.add(Number(whole));
  for (const [, mm] of text.matchAll(/(?<![\d/.,])(\d{1,3}[.,]\d{1,2})\s?MM/g)) found.add(Number(mm.replace(',', '.')) / 25.4);
  return [...found];
}
// Item da nota para cada latão da OC. Só sugere quando não há dúvida.
export function suggestItems(diameters, items) {
  return Object.fromEntries(diameters.map(diameter => {
    const inches = brassInches(diameter), same = items.filter(item => inches && inchesIn(item.description).some(value => Math.abs(value - inches) < 0.008));
    const only = diameters.length === 1 && items.length === 1 && !inchesIn(items[0].description).length ? items[0] : null;
    return [diameter, same.length === 1 ? same[0].index : only ? only.index : null];
  }));
}

export async function readBrassCosts(client) {
  const row = (await client.query('SELECT value FROM public.app_state WHERE key=$1', [BRASS_COSTS_KEY])).rows[0];
  return row ? JSON.parse(row.value) : { items: {}, entries: [] };
}
// Média ponderada pelos metros: o que estava no estoque, pelo custo que valia, com o que entrou. Estoque zerado: vale o custo da nota.
export function averageCost({ meters, cost, before, known }) {
  const stock = known > 0 ? Math.max(0, before ?? 0) : 0;
  return round((stock * (known ?? 0) + meters * cost) / (stock + meters), 4);
}
// lines: [{ diameter, sku, meters, before, item?, cost_kg? }]. item = item da nota (parseNfe). current: custos de hoje (readCurrentCosts).
// Dentro da transação do recebimento: a entrada e o custo valem juntos ou nada muda.
export async function recordBrassCosts(client, { lines, nfe = null, invoice, order, current = {}, confirmed = false }, actor) {
  const saved = await readBrassCosts(client), at = new Date().toISOString(), entries = [], doubts = [];
  for (const line of lines) {
    const { diameter, meters, before, item } = line, sku = supplySku(line.sku), weight = brassKgPerMeter(diameter);
    if (item && nfe.key && saved.entries.some(entry => entry.key === nfe.key && entry.item === item.index)) throw new CatalogError(`O item "${item.description}" da nota ${nfe.number} já deu entrada. Se chegou em partes, digite o custo por kg.`, 'PO_INVOICE_REPEATED', 409);
    const cost = item ? item.cost_kg ?? (weight ? item.value / (meters * weight) : null) : line.cost_kg;
    if (!(cost > 0)) throw new CatalogError(`${line.sku}: a nota não está em kg e não consigo converter este diâmetro. Digite o custo por kg.`);
    const today = current[sku], known = saved.items[diameter]?.cost ?? (today && ['KG', 'KGS', null, undefined].includes(today.unit) ? today.cost : null);
    if (known > 0 && Math.abs(cost / known - 1) > 0.5) doubts.push(`${line.sku}: o custo da nota está ${Math.round(Math.abs(cost / known - 1) * 100)}% ${cost > known ? 'acima' : 'abaixo'} do atual.`);
    if (item?.kg && weight && Math.abs(item.kg / (meters * weight) - 1) > 0.25) doubts.push(`${line.sku}: a nota traz ${item.kg.toLocaleString('pt-BR')} kg, e ${meters.toLocaleString('pt-BR')} m pesam perto de ${Math.round(meters * weight).toLocaleString('pt-BR')} kg.`);
    const average = averageCost({ meters, cost, before, known });
    entries.push({ at, actor, order, invoice, key: item ? nfe.key : null, supplier: item ? nfe.supplier : null, item: item?.index ?? null, description: item?.description ?? null, diameter, sku, meters, kg: item?.kg ?? null, value: item?.value ?? null, tax: item?.tax ?? null, cost: round(cost, 4), before: before ?? null, known: known ?? null, average });
    saved.items[diameter] = { sku, cost: average, updated_at: at, invoice };
  }
  if (doubts.length && !confirmed) throw new CatalogError(doubts.join(' '), 'PO_COST_CHECK', 422);
  const value = JSON.stringify({ items: saved.items, entries: [...entries, ...saved.entries].slice(0, MAX_ENTRIES) });
  const { version } = (await client.query('INSERT INTO public.app_state(key,value,version,updated_at) VALUES($1,$2,1,clock_timestamp()) ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value,version=app_state.version+1,updated_at=clock_timestamp() RETURNING version', [BRASS_COSTS_KEY, value])).rows[0];
  await client.query('INSERT INTO public.audit_log(state_key,action,version,payload,actor,created_at) VALUES($1,$2,$3,$4,$5,clock_timestamp())', [BRASS_COSTS_KEY, 'CUSTO_LATAO', version, JSON.stringify(entries.map(entry => ({ order, invoice, key: entry.key, diameter: entry.diameter, meters: entry.meters }))), actor]);
}
