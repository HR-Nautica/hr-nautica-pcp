import XLSX from 'xlsx';
// Planilha do balanço de teste: general = [sku, produto, quantidade, custo], helices = [sku, descrição, custo].
export function costSheet({ general = [], helices = [], stock = null, drop = null } = {}) {
  const book = XLSX.utils.book_new(), add = (name, rows) => { if (name !== drop) XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet(rows), name); };
  add('vis>fin.mes>ant', [['Código (SKU)', 'Valor unitário'], ['CON 1', 999]]);
  add('vis>fin.ATUAL', [['Código (SKU)', 'Produto', 'NCM', 'Quantidade', 'Unidade', 'Valor unitário', 'Valor total', 'categoria', null, 'Total filtrado (R$)', 1], ...general.map(([sku, name, quantity, cost]) => [sku, name, '', quantity, 'PÇ', cost, quantity * (cost ?? 0), 'OK'])]);
  add('custos+Helices', [['Descrição', 'Código (SKU)', 'Unidade', 'Preço', 'Preço promocional', 'Custo'], ...helices.map(([sku, name, cost]) => [name, sku, 'PC', 500, 0, cost])]);
  if (stock) add('Visão Financeira do Estoque', [['Código (SKU)', 'Produto', 'NCM', 'Quantidade', 'Unidade', 'Valor unitário', 'Valor total'], ...stock.map(([sku, name, quantity, cost]) => [sku, name, '', quantity, 'PÇ', cost, 0])]);
  return XLSX.write(book, { type: 'buffer', bookType: 'xlsx' });
}
