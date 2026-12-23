import XLSX from 'xlsx';
// Planilha de suprimentos mínima, com os mesmos cabeçalhos da original.
export function supplySheet({ items = [], averages = [], kits = [], open = [], received = null, last = '009/26' } = {}) {
  const book = XLSX.utils.book_new(), add = (name, rows) => XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet(rows), name);
  add('NECESSIDADE PCP', [[], [], [null, null, null, null, null, 'Cobertura (meses)', 3], [], ['Produto ', 'Código (SKU)', 'Fornecedor Padrão', 'Un', 'Estoque físico'],
    ...items.map(([sku, description, responsible, unit = 'PÇ']) => [description, sku, responsible, unit, 999]), [], ['ITENS PARA INATIVAR', 'Código (SKU)', 'Descrição'], ['858', 'VELHO 1', 'ITEM VELHO - RV']]);
  add('media mensal de 01 a 10 2026', [['Produto', 'Código (SKU)', 'Fornecedor Padrão', 'Média mensal'], ...averages.map(([sku, value]) => [null, sku, null, value])]);
  add('EntradasPrevistas', [[], [], ['Descrição', 'Código (SKU)', 'Qtde', 'UN', 'Prio', 'Local/Forn.', 'DATA PEDIDO', 'DATA ENTREGA', 'STATUS', 'QTDE PENDENTE', 'Nº PEDIDO', 'QTDE PEDIDA', 'KIT ORIGEM', 'ESTOQUE USADO'],
    ...open.map(line => [line.description, line.sku, line.pending, 'PÇ', 1, line.responsible, 46371, null, 'Pendente', line.pending, line.order ?? null, line.ordered ?? line.pending, line.kit ?? null, line.used ?? null])]);
  if (received) add('Entradas OK', [['ENTRADAS OK'], [], ['Nº PEDIDO', 'Descrição', 'Código (SKU)', 'UN', 'Local/Forn.', 'DATA PEDIDO', 'PREVISÃO ENTREGA', 'DATA ENTREGA', 'QTDE PEDIDA', 'QTDE RECEBIDA', 'SALDO PENDENTE', 'TIPO', 'KIT ORIGEM'], ...received]);
  add('Juntas', [['KIT', 'Produto', 'Código (SKU)', 'Qtde por kit', 'Estoque secundario'], ...kits]);
  add('Config', [['CONFIGURAÇÃO'], ['Último Nº PEDIDO enviado', last]]);
  return XLSX.write(book, { type: 'buffer', bookType: 'xlsx' });
}
