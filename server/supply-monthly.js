import { getHeliceAnalysis } from './helice-analysis.js';
import { heliceMaterialSkus, readHeliceMaterials, RING_ALLOWANCE_MM } from './helice-materials.js';
import { normalizeIdentifier } from './production-board.js';
import { readControl } from './consumo-stock.js';
import { explodeMaterials, round } from './supply-bom.js';
import { isPieceUnit, supplySku } from './supply-program.js';

// Consumo mensal de cada material (decisão do responsável em 29/12/2026): média de venda de tudo o que usa o item × lista de materiais.
// A mesma esfera em cinco conectores soma os cinco. Não desconta estoque: é o ritmo de um mês, não o que falta.
export function monthlyUse({ demand, graph, items }) {
  const pace = new Map([...items].map(([id, item]) => [id, { ...item, available: 0, controlled: false }]));
  return new Map([...explodeMaterials({ demand, graph, items: pace }).needs].filter(([, need]) => need.comparable).map(([id, need]) => [id, need.need]));
}

// Consumo dos suprimentos = venda + uso em montagem, contado uma vez (31/12/2026). A média da peça já traz uma saída que não é venda (other_use, de
// sales-history.js); a lista de materiais mostra o mesmo uso. Vale o maior dos dois: a sobra da média só entra quando a lista não a explica.
// Peça fabricada também é material de outra, então a sobra de uma muda o uso das de baixo: repete até parar de mudar (no máximo a profundidade da lista).
export function supplyUse({ rows, made, graph, items, helice = new Map() }) {
  const others = rows.filter(row => row.other_use > 0), sale = row => round(row.monthly - (row.other_use ?? 0));
  let extra = new Map(), use = new Map();
  for (let pass = 0; pass < 20; pass += 1) {
    use = monthlyUse({ demand: new Map(made.map(row => [row.id, round(sale(row) + (extra.get(row.id) ?? 0))])), graph, items });
    const next = new Map(others.map(row => [row.id, Math.max(0, round(row.other_use - (use.get(row.id) ?? 0) - (helice.get(row.id) ?? 0)))]));
    if (others.every(row => next.get(row.id) === (extra.get(row.id) ?? 0))) break;
    extra = next;
  }
  for (const [id, quantity] of helice) use.set(id, round((use.get(id) ?? 0) + quantity));
  for (const row of rows) if (row.monthly > 0) use.set(row.id, round((use.get(row.id) ?? 0) + sale(row) + (extra.get(row.id) ?? 0)));
  return use;
}

// Quanto comprar: o que falta para completar um mês de consumo. O que as OPs vão usar sai do saldo antes; se a falta delas passa de um mês, vale a falta.
// lot: lote mínimo de compra; só entra quando há o que comprar.
// left: saldo + em pedido − uso das OPs (null = sem saldo para comparar). Componente fabricado aqui (made) não é compra: só a falta.
export function suggestPurchase({ monthly, left, missing, unit, lot = null, made = false }) {
  const month = made || left === null || !(monthly > 0) ? 0 : round(monthly - Math.max(0, left)), short = Math.max(missing ?? 0, month, 0), wanted = short > 0 && !made ? Math.max(short, lot ?? 0) : short;
  return isPieceUnit(unit) ? Math.ceil(wanted) : Math.ceil(round(wanted * 10)) / 10;
}

export const readHelicePace = async () => (await getHeliceAnalysis()).items.map(item => ({ id: item.id, sku: item.primary_sku, monthly: Number(item.monthly_average) || 0 })).filter(item => item.monthly > 0);

// items: cadastro de cada componente (supply-materials.js). helices: readHelicePace, lido antes de abrir a conexão.
// O latão das buchas fica de fora: a compra dele é da Análise de Buchas.
export async function readMonthlyUse(client, { rows, graph, items, kits = {}, helices }) {
  const made = rows.filter(row => row.monthly > 0 && row.origin !== 'revenda' && graph.has(row.id) && !kits[supplySku(row.sku)]);
  const helice = new Map(), add = (id, quantity) => helice.set(id, round((helice.get(id) ?? 0) + quantity));
  // Hélices: tubo e caixa vêm da Matriz, como na baixa; o resto, da lista de materiais.
  const matrix = await heliceMaterialSkus(client), materials = await readHeliceMaterials(client, helices.map(item => item.sku)), bySku = new Map(rows.map(row => [supplySku(row.sku), row]));
  for (const [id, quantity] of monthlyUse({ demand: new Map(helices.map(item => [item.id, item.monthly])), graph, items })) if (!matrix.has(normalizeIdentifier(items.get(id)?.sku ?? ''))) add(id, quantity);
  for (const { sku, monthly } of helices) {
    const material = materials(sku), tube = material?.tube && bySku.get(supplySku(material.tube)), box = material?.box && bySku.get(supplySku(material.box));
    // Tubo só depois de contado: antes disso o saldo do Tiny não está em metros.
    if (tube?.controlled) add(tube.id, monthly * (material.mm + RING_ALLOWANCE_MM) / 1000);
    if (box) add(box.id, monthly);
  }
  const use = supplyUse({ rows, made, graph, items, helice });
  for (const sku of (await readControl(client)).latao.keys()) if (bySku.has(sku)) use.delete(bySku.get(sku).id);
  return use;
}
