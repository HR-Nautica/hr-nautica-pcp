# Aba Diretoria — 30/12/2026

Pedido do responsável: uma aba só do diretor, com faltas e o motivo, giro, acuracidade, ruptura e curva ABC. Só leitura: nenhuma conta do PCP depende dela. Código em `server/diretoria.js` e `public/js/diretoria-ui.js`.

## Acesso

- A aba é de um usuário só. Enquanto ninguém a reservou, o administrador que a abre pode ficar com ela (**Só eu vejo esta aba**). Depois, ela some do menu dos outros e a API responde 403.
- O dono fica em `hrn_diretoria_v1`; reservar e liberar vão para o `audit_log`. **Liberar aba** serve para trocar de usuário.

## Contas

| Indicador | Conta |
|---|---|
| **Faltou** | Vendido − estoque físico, nos itens de venda (hélices e suprimentos). Peça pronta que o Tiny ainda não mostra conta como estoque. A lista também traz o que faltou nos últimos 30 dias e já foi resolvido. |
| **Motivo** (regra do responsável) | Venda de 30 dias maior que 2 × a média do mês: **vendeu acima da cobertura**, está ok. Fora disso, **atraso** se o que falta já está em pedido ou em produção, ou **planejamento** se não está. |
| **Venda de 30 dias** | Pelas planilhas do Atualizar PCP: pedidos novos + o que saiu do estoque, somando de volta as entradas lançadas no Tiny. Entrada que não passou pelo ERP esconde parte da venda. |
| **Ruptura** | Itens com média de saída e estoque livre zero ou menos ÷ itens com média de saída e saldo conhecido. |
| **Giro** | Saída de 12 meses ÷ estoque, os dois a custo médio. No total, a saída é só a dos itens de venda; nas famílias, é o consumo de cada uma. |
| **Acuracidade** | Itens em que a última contagem (até 12 meses) foi igual ao saldo ÷ itens contados. Ficam de fora a primeira contagem, a que vem depois de zerar e o latão das buchas. |
| **Curva ABC** | Por média do mês × custo médio: A até 80%, B até 95%, C o resto. Itens de venda e insumos têm curvas separadas. |

- **Custo médio**: coluna do Tiny, guardada em `hrn_custos_v1` a cada Atualizar PCP. Sem custo, o item não entra em valor, giro nem curva ABC.
- **Contagem de buchas**: a que bate com o saldo também fica registrada (`BUCHA_COUNT_OK`), sem mudar o estoque.
