# Atualizar PCP — duas planilhas (22/12/2026)

Decisão do responsável: do Tiny só interessam **SKU e estoque físico**; as peças vendidas (saídas previstas) vêm sempre de outra planilha. As duas são enviadas juntas para fazer o PCP. Substitui a sincronização Tiny de quatro colunas.

| Planilha | Colunas lidas | Destino |
|---|---|---|
| Necessidade de compra (Tiny), `necessidade-compra_*.xlsx` | Código (SKU), Estoque físico | `product_stock_balances.physical_quantity` |
| Relatório de vendas, `relatorio-de-vendas_*.xls` | Código (SKU), Quantidade | `expected_outgoing_quantity` (vendido) no snapshot |

- Estoque e Compras → **Atualizar PCP** (também nos menus das análises). As planilhas são reconhecidas pelas colunas, em qualquer ordem; duas do mesmo tipo são recusadas.
- Conferência → confirmação com `planChecksum`: mudança nos cadastros, saldos ou em qualquer arquivo exige nova conferência. Tudo numa transação: erro em uma planilha não grava nenhuma.
- **Item ausente na planilha de vendidos = zero vendido**, inclusive sem linha no Tiny. SKU repetido em vendidos soma; no Tiny é erro.
- **Planilha de vendidos incompleta** (27/12/2026, auditoria do PCP, item 9; `server/sales-drop.js`): compara com a última atualização. Se o vendido some sem o estoque físico baixar, a tela lista os itens e só grava com a marcação "Conferi: a planilha de vendidos está completa"; o servidor também recusa sem ela (`SALES_DROP_CONFIRM`, 422). Pede confirmação quando pelo menos 3 itens, e um terço dos que tinham venda, voltam a zero, ou quando somem metade das peças vendidas. A parte que saiu do estoque conta como entregue. A confirmação fica no registro do envio (`salesDropConfirmed`).
- Item cadastrado sem linha no Tiny mantém o físico anterior e aparece na conferência.
- Vendido sem cadastro, de produto inativo ou com "Peças vendidas" desmarcado não entra na conta e é listado com o motivo.
- **Suprimentos (23/12/2026)**: a mesma planilha do Tiny alimenta a aba Suprimentos: estoque físico, vendido e a coluna **Média mensal**, quando vem preenchida (o Tiny só preenche ao exportar com período; a exportação de 22/12/2026 veio vazia). Grava `hrn_suprimentos_medias_v1` na mesma transação; coluna vazia mantém a última média; sem nenhuma, vale a da planilha de suprimentos.
- **Hélices, brutos e buchas não usam a média nem as saídas do período desta planilha**: ficam com o último valor. A média das hélices vem da planilha PCP (Análise de Brutos → Atualizar médias pela planilha).
- **Suprimentos não dependem da seleção por produto** (correção de 23/12/2026): todo produto ativo que não é hélice usinada, bruto nem bucha recebe físico e vendido. Antes, a carga do cadastro deixava a seleção desmarcada e esses itens eram pulados. No histórico do envio ficam só os suprimentos que mudaram.
- Permissões por produto (`tinyImportFields`), para hélices, brutos e buchas: só físico e vendido. Valores antigos continuam aceitos e são ignorados. Brutos e buchas do ERP seguem protegidos.
- Aviso quando as datas nos nomes dos arquivos são de dias diferentes. A Análise de Hélices mostra a data do último envio.
- Registro em `product_catalog_imports` (`tiny_stock_v1`), com usuário, horário e os dois nomes de arquivo. Sem migration.

Conferido com os arquivos de 22/12/2026: 2.231 linhas no Tiny e 13 itens (579 peças) em vendidos, iguais à coluna Saídas previstas do próprio Tiny naquela exportação.

- **Posição do estoque (27/12/2026)**: o saldo gravado vale para a hora da exportação que o Tiny põe no nome do arquivo. Não renomear a planilha. Ver "Sem OP duplicada" em `production-analysis-orders-flow.md`.
