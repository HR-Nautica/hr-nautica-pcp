# Atualizar PCP — duas planilhas (22/12/2026)

Decisão do responsável: do Tiny só interessam **SKU e estoque físico**; as peças vendidas (saídas previstas) vêm sempre de outra planilha. As duas são enviadas juntas para fazer o PCP. Substitui a sincronização Tiny de quatro colunas.

| Planilha | Colunas lidas | Destino |
|---|---|---|
| Necessidade de compra (Tiny), `necessidade-compra_*.xlsx` | Código (SKU), Estoque físico | `product_stock_balances.physical_quantity` |
| Relatório de vendas, `relatorio-de-vendas_*.xls` | Código (SKU), Quantidade | `expected_outgoing_quantity` (vendido) no snapshot |

- Estoque e Compras → **Atualizar PCP** (também nos menus das análises). As planilhas são reconhecidas pelas colunas, em qualquer ordem; duas do mesmo tipo são recusadas.
- Conferência → confirmação com `planChecksum`: mudança nos cadastros, saldos ou em qualquer arquivo exige nova conferência. Tudo numa transação: erro em uma planilha não grava nenhuma.
- **Item ausente na planilha de vendidos = zero vendido**, inclusive sem linha no Tiny. SKU repetido em vendidos soma; no Tiny é erro.
- Item cadastrado sem linha no Tiny mantém o físico anterior e aparece na conferência.
- Vendido sem cadastro, de produto inativo ou com "Peças vendidas" desmarcado não entra na conta e é listado com o motivo.
- **Média mensal e saídas do período não são mais importadas**: ficam com o último valor. A média das hélices vem da planilha PCP (Análise de Brutos → Atualizar médias pela planilha).
- Permissões por produto (`tinyImportFields`): só físico e vendido. Valores antigos continuam aceitos e são ignorados. Brutos e buchas do ERP seguem protegidos.
- Aviso quando as datas nos nomes dos arquivos são de dias diferentes. A Análise de Hélices mostra a data do último envio.
- Registro em `product_catalog_imports` (`tiny_stock_v1`), com usuário, horário e os dois nomes de arquivo. Sem migration.

Conferido com os arquivos de 22/12/2026: 2.231 linhas no Tiny e 13 itens (579 peças) em vendidos, iguais à coluna Saídas previstas do próprio Tiny naquela exportação.
