# Aba Diretoria — 30/12/2026

Pedido do responsável: uma aba só do diretor, com faltas e o motivo, giro, acuracidade, ruptura e curva ABC. Só leitura: nenhuma conta do PCP depende dela. Código em `server/diretoria.js` e `public/js/diretoria-ui.js`.

## Acesso

- A aba é de um usuário só. Enquanto ninguém a reservou, o administrador que a abre pode ficar com ela (**Só eu vejo esta aba**). Depois, ela some do menu dos outros e a API responde 403.
- O dono fica em `hrn_diretoria_v1`; reservar e liberar vão para o `audit_log`. **Liberar aba** serve para trocar de usuário.

## Contas

| Indicador | Conta |
|---|---|
| **Faltou** | Vendido − estoque físico, nos itens de venda (hélices e suprimentos). Peça pronta que o Tiny ainda não mostra conta como estoque. A lista também traz o que faltou nos últimos 30 dias e já foi resolvido. |
| **Motivo** (regra do responsável, 31/12/2026; `server/shortage-cause.js`) | Venda de 30 dias maior que 2 × a média do mês: **vendeu acima da média**, está ok. Fora disso: **compras**, OC aberta há mais de 20 dias; **produção**, OP aberta há mais que os meses em produção da cobertura; **cobertura**, sem pedido que cobrisse a falta ou pedido aberto quando o estoque já não durava o prazo dele. Pode ter mais de um. |
| **Cobertura do dia** | Estoque livre do último Atualizar PCP até a abertura do pedido ÷ média atual, até 180 dias atrás. Sem posição daquele dia, não aparece e não pesa no motivo. |
| **Falta já resolvida** | Vale o que estava aberto no pior dia da falta e quanto o pedido levou para chegar. Pedido aberto depois é cobertura. |
| **Sem data** | Pedido da carga inicial, sem a data de abertura. Se já passou do prazo desde a carga, conta como atraso. |
| **Venda de 30 dias** | Pelas planilhas do Atualizar PCP: pedidos novos + o que saiu do estoque, somando de volta as entradas lançadas no Tiny. Entrada que não passou pelo ERP esconde parte da venda. |
| **Ruptura** | Itens com média de saída e estoque livre zero ou menos ÷ itens com média de saída e saldo conhecido. |
| **Giro** | Saída de 12 meses ÷ estoque, os dois pelo custo do item. No total, a saída é só a dos itens de venda; nas famílias, é o consumo de cada uma. |
| **Acuracidade** | Itens em que a última contagem (até 12 meses) foi igual ao saldo ÷ itens contados. Ficam de fora a primeira contagem, a que vem depois de zerar e o latão das buchas. |
| **Curva ABC** | Por média do mês × custo: A até 80%, B até 95%, C o resto. Itens de venda e insumos têm curvas separadas. |

- **Custo**: o da planilha do balanço (abaixo). O que não está nela usa o custo médio do Tiny, guardado em `hrn_custos_v1` a cada Atualizar PCP. Sem custo, o item não entra em valor, giro nem curva ABC.
- **Contagem de buchas**: a que bate com o saldo também fica registrada (`BUCHA_COUNT_OK`), sem mudar o estoque.

## Custos da planilha do balanço

Pedido do responsável em 30/12/2026: guardar os custos da planilha que ele usa todo mês no balanço patrimonial. Código em `server/cost-sheet.js`.

- **Envio**: Diretoria → **Custos** → **Enviar planilha**. O sistema mostra o que muda antes de gravar. O mês vem da data no nome do arquivo e pode ser trocado.
- **O que é lido**: só as abas `vis>fin.ATUAL` (Valor unitário), `custos+Helices` (Custo) e, se existir, `Visão Financeira do Estoque` (Valor unitário). O arquivo não fica guardado.
- **Hélice pronta**, no estoque: o custo da `vis>fin.ATUAL`, que já inclui o alumínio, a bucha, a caixa e a pintura.
- **Bruto fundido aqui** (coquilhas e INJETADA): alumínio pago por kg × peso. O preço é informado em cada envio e fica guardado com o mês; o peso é o de **Pesos por peça**. O custo da coquilha na planilha não é usado, e coquilha sem peso fica sem custo.
- **Bruto NR**: comprado pronto; vale o custo da linha da hélice na `custos+Helices`. **Hélice inox** também é comprada pronta e não tem bruto.
- A coluna **Só o bruto** mostra o custo do bruto de cada hélice, pela ligação do cadastro. Ele nunca vale para a hélice pronta.
- **Outros itens**: buchas e o que mais tiver custo na `custos+Helices` usam essa aba, como o Resumo SKU da planilha; o resto usa a `vis>fin.ATUAL`. Item com estoque negativo não aparece nela e usa a `Visão Financeira do Estoque`.
- **Histórico**: cada mês fica em `hrn_custos_balanco_AAAA_MM`; vale o mais recente. Enviar o mesmo mês de novo substitui. Cada envio vai para o `audit_log` (`CUSTO_BALANCO`), sem os valores.
- Os custos só saem pela API da Diretoria. Nenhuma conta de compra ou produção usa custo.

## Estoque por categoria para o balanço

Diretoria → **Balanço** mostra, por mês, o valor, a quantidade de itens e o % de cada categoria (EM, IMOBILIZADO, MP e OK), com a variação sobre o mês anterior. **Baixar Excel** traz o resumo e a lista de itens.

- **Planilha do balanço enviada em Custos**: é o fechamento do mês dela, com o valor total e a categoria que estão na planilha.
- **Visão Financeira do Estoque** (pedido do responsável em 31/12/2026): no dia 1º, **Balanço → Enviar estoque do Tiny** recebe o relatório como o Tiny gera. Quantidade e valor são os dele; a categoria é a da última planilha do balanço; brutos, processo, latão e materiais contados são os do PCP no momento do envio. Mostra o resultado e pede o mês antes de gravar: relatório do último dia do mês vale para o mês que começa. Avisa quando o mês já está fechado. Código: `server/balance-report.js`.
- **Sem os dois**: o primeiro **Atualizar PCP** do mês fecha sozinho, com o valor unitário e a categoria da última planilha (decisão do responsável em 31/12/2026: do Tiny, só o estoque acabado; o que está em processo vem do PCP, `server/balance-stock.js`). Os envios seguintes não mudam o mês fechado; **Refazer** troca pela última posição do Tiny.
- Item com estoque zero ou negativo não entra. Item novo usa o custo médio do Tiny e a categoria pela regra (`categoryOf`), e aparece para conferência. Item sem custo soma zero e também aparece.
- **Do PCP**: brutos em estoque e peças em processo, do polimento em diante (coquilha = alumínio × peso; NR = custo da planilha, pela média das hélices que o usam); buchas já usinadas, pelo custo da `custos+Helices`; liga, quando o saldo está informado; materiais já contados. Peça em "Produzindo fundido" ainda conta como liga.
- **Buchas** (decisão do responsável em 31/12/2026): a finalizada vem do Tiny, com a quantidade e o custo de lá (`vis>fin.ATUAL`); a Finalizada do PCP não entra. A em vulcanização, retrabalho ou recebimento vem do PCP, pelo custo da `custos+Helices`. A OP em aberto não soma bucha: vale o latão, que continua no estoque até a Usinagem ser registrada.
- **Latão** (decisão do responsável em 31/12/2026): a quantidade é a do sistema (tela Buchas, em metros), nunca a do Tiny. O custo é por quilo, então os metros viram quilos pelo peso teórico da barra redonda (π/4 × d² × 8,5 g/cm³). O custo é a média das notas de entrada; diâmetro ainda sem nota usa o do Tiny, e cada linha diz qual foi usado. Latão sem saldo no sistema não é somado e aparece em **Não somados**; os que não são de bucha entram depois de contados no PCP.
- **Do Tiny**: o acabado, as buchas finalizadas e os materiais que o PCP ainda não controla, listados para conferência. Os cadastros de bruto do Tiny (`B …`, `HR-HC`, `HR-HI`) não entram, para não contar a mesma peça duas vezes.
- Hélice finalizada no PCP e ainda não lançada no Tiny entra como acabada, em linha própria.
- Sem o relatório, as quantidades do PCP são as do momento do Atualizar PCP e ficam guardadas com a posição.
- Mês fechado pela planilha do balanço continua igual à planilha.
- Código: `server/balance-closing.js`. Chaves privadas `hrn_custos_fechamento_AAAA_MM`, `hrn_custos_posicao_v1` e `hrn_custos_categorias_v1`.
