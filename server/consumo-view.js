import { withConnection } from './database.js';
import { boardStageOf } from './production-board.js';
import { readSupplies } from './supply-analysis.js';
import { supplySku } from './supply-program.js';
import { CONSUMO_GROUPS, consumableGroup, heliceOpenNeeds, readControl, readMovements, readZeroable, roundConsumo } from './consumo-stock.js';

// Suprimentos → Materiais de consumo: saldo, uso nas OPs em aberto e situação do controle. Só leitura.
export async function getConsumo() {
  return withConnection(async client => {
    const { rows, units } = await readSupplies(client), control = await readControl(client), helices = await heliceOpenNeeds(client, boardStageOf);
    const versions = new Map((await client.query('SELECT product_id,version FROM public.product_stock_balances')).rows.map(row => [row.product_id, Number(row.version)]));
    const items = rows.map(row => ({ row, sku: supplySku(row.sku), entry: control.items[row.id], group: consumableGroup({ primary_sku: row.sku, description: row.description, item_type: row.type }) }))
      .filter(({ entry, group }) => entry || group).map(({ row, sku, entry, group }) => {
        const brass = control.latao.get(sku), source = brass ? 'buchas' : entry ? 'sistema' : 'tiny', tube = group === 'tubo';
        // Tubo ainda não contado: o saldo do Tiny está em kg ou em barras, e o consumo é em metros. Não dá para comparar.
        const stock = source === 'buchas' ? brass.meters : tube && !entry ? null : row.physical, used = roundConsumo(row.used + (helices.get(sku) ?? 0));
        const unit = brass || tube ? 'M' : entry?.unit ?? units[sku] ?? row.unit;
        return { id: row.id, sku: row.sku, description: row.description, group: group ?? 'outro', unit, source, stock, used, on_order: row.on_order, missing: stock === null || brass || entry && !entry.counted_at ? null : Math.max(0, roundConsumo(used - Math.max(0, stock) - row.on_order)),
          counted_at: entry?.counted_at ?? null, counted_by: entry?.counted_by ?? null, version: versions.get(row.id) ?? 0 };
      }).sort((a, b) => a.description.localeCompare(b.description, 'pt-BR'));
    return { items, zeroable: (await readZeroable(client, control)).length, groups: CONSUMO_GROUPS, movements: (await readMovements(client)).slice(0, 200) };
  });
}
