# Materiais de consumo com estoque no sistema — 29/12/2026

Decisão do responsável: os itens usados para montar os produtos (materiais "MP", caixas, tubos de alumínio e latão) seguem o estoque do sistema, como bucha e bruto, e não o do Tiny. Código: `server/consumo-stock.js`, `server/consumo-view.js`, `server/helice-materials.js`, `public/js/consumo-ui.js`. Tela: Suprimentos → Materiais de consumo.

## Regra

- **Quem entra**: grupos reconhecidos pelo SKU ou nome (`consumableGroup`), mais o que for adicionado na tela. Item vendido avulso não deve entrar: a venda só aparece no Tiny.
- **Início**: a primeira contagem de cada item. Até lá, vale o saldo do Tiny e não há baixa. O saldo do Tiny nunca é aproveitado como contagem.
- **Depois da contagem**: o Atualizar PCP grava só o vendido; o físico não muda (`internal` conta esses itens na conferência). "Voltar ao Tiny" desfaz o controle de um item.
- **Zerar para contagem** (decisão do responsável em 29/12/2026): põe zero nos materiais MP e nas caixas que nenhuma hélice usa. Não mexe em tubo, latão, bucha, bruto, componente da BOM de hélice, bruto ou bucha, nem no que já foi contado. O item zerado continua "a contar": a falta não é calculada e as telas de compra avisam. O saldo anterior de cada um fica no `audit_log` (CONSUMO_ZERADO).
- **Contagem pela Sheila**: o acesso dela lista só os itens zerados e ainda não contados, sem mostrar saldo; cada um é contado uma vez, e a correção é feita pela HR (`docs/operator-access.md`).
- **Unidade**: a do Tiny, gravada na primeira contagem. Tubo de alumínio é sempre em metros.
- **Entrada**: Dar entrada em OP ou OC de suprimentos soma no saldo na hora (`in_stock` no registro: não conta de novo como "recebido, falta o Tiny").
- **Baixa dos suprimentos**: Dar entrada em uma peça produzida baixa os componentes diretos da BOM (um nível: o subconjunto tem a própria OP). Só os controlados. Consumo não informado ou unidade que não se converte não baixa e aparece no aviso da entrada.
- **Baixa das hélices**: tubo ao registrar a CODAN usinagem, por aprovadas + refugo × (anel + 4 mm de corte); caixa ao registrar a última etapa, só das aprovadas. As em espera baixam quando forem registradas. Tubo, corte e caixa de cada hélice: catálogo no código, substituído pela aba MATRIZ da planilha PCP enviada em Análise → Buchas.
- **Saldo negativo** é permitido: a peça já foi montada; a contagem corrige.
- **Estorno** do último registro (`docs/production-board.md`) devolve tubo e caixa; recusado se o item foi contado depois.
- **Latão das buchas**: continua em Análise → Buchas, em metros, em um saldo só; Necessidade PCP e Materiais leem esse saldo. Os demais latões são contados em Materiais de consumo.
- **Estoque Geral**: o inventário por planilha também liga o controle dos itens do grupo; tubo e latão das buchas são recusados ali por causa da unidade.
- **Planejamento**: peça recebida que o Tiny ainda não mostra não conta de novo o consumo do material controlado (`settled` em `server/supply-bom.js`).

## Dados

`hrn_consumo_v1` guarda os itens controlados e as últimas 1.000 movimentações; o físico fica em `product_stock_balances` (`erp`). Tudo no `audit_log`: CONSUMO_CONTAGEM, CONSUMO_ENTRADA, CONSUMO_BAIXA, CONSUMO_ESTORNO, CONSUMO_TINY. Sem migration.

## Sugestão de compra pela média do mês — 29/12/2026

Decisão do responsável: a sugestão de compra de material é um mês de consumo. Código: `server/supply-monthly.js` e `server/purchase-lots.js`.

- **Média do mês**: média de venda de cada produto × lista de materiais, somando todos os produtos que usam o item (a mesma esfera em cinco conectores soma os cinco), mais a venda avulsa do próprio item. Caixa e tubo incluem as hélices, pela Matriz. Não desconta estoque de produto pronto.
- **Sugestão**: o que falta para completar um mês, depois de separar o que as OPs em aberto vão usar e contar o que já está em pedido. Se a falta das OPs passa de um mês, vale a falta. Peça arredonda para cima; kg e metro, para 0,1.
- **Lote mínimo**: informado por item em Materiais de consumo. Só entra quando há o que comprar. Latão em kg começa em 100 kg. Zero é "sem lote"; em branco volta ao padrão. Fica em `hrn_compra_lotes_v1` com a unidade informada; se ela não se converte na do estoque, o lote não vale. Auditoria: `COMPRA_LOTE`.
- **Uso em montagem contado uma vez** (31/12/2026): com a fonte "Vendas mês a mês", a média da peça se divide em venda e uso. Consumo do mês = venda + o maior entre esse uso e o que a lista de materiais e as hélices consomem dela. A reserva da venda avulsa usa só a venda. Com "Planilha" ou "Tiny" não dá para separar, e as duas parcelas continuam somando.
- **Dura**: (sobra depois das OPs + quantidade a pedir) ÷ média do mês. Quantidade digitada abaixo do lote mostra um aviso e não bloqueia.
- **Gerar OC** em Materiais de consumo leva tudo o que está sugerido para uma OC só. As listas de materiais das OPs têm "Pedir a sugestão".
- Item a contar não tem sugestão. Componente fabricado aqui segue a falta. Latão das buchas continua na Análise de Buchas, em metros, sem este lote. Consumo não informado e unidade que não se converte ficam fora da média.
