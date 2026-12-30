# Tiny automático — modo comparação (30/12/2026)

Pedido do responsável: os relatórios do Tiny entrarem sozinhos todo dia às 7h. Autorizada só a primeira parte: **buscar e comparar, sem gravar estoque nem vendido**. Gravar sozinho exige nova autorização, depois de alguns dias batendo. Código em `server/tiny-api.js`, `server/tiny-auto.js` e `public/js/tiny-auto-ui.js`; tela em **Atualizar PCP**.

## Regras (dos relatórios usados pelo responsável)

| Dado | Regra na API v3 |
|---|---|
| **Estoque físico** | Saldo do depósito **Geral**. SKU repetido no Tiny ou sem esse depósito fica sem saldo. |
| **Vendido** | Itens dos pedidos de venda com o marcador **hrnautica** nas situações Em aberto, Aprovado, Preparando envio, Pronto para envio e Não entregue. Serviços não contam. |
| **Período** | Últimos 12 meses, e não "de 01/01 a 31/12": na virada do ano, os pedidos abertos em dezembro sumiriam do vendido. |
| **Tag HR** | A lista da API não filtra por tag. Vale o cadastro do PCP; item cadastrado que não veio na planilha aparece em uma lista à parte. |

O filtro de marcador é provado antes de cada leitura (um marcador inexistente não pode trazer pedidos). Se o Tiny o ignorar, a busca para com erro.

## Funcionamento

- Todo dia a partir das 7h (Brasília). Servidor desligado: busca quando voltar. Falha: até 3 tentativas, com 15 minutos entre elas.
- Depois de cada Atualizar PCP: é a comparação mais justa, porque os dois lados são do mesmo momento.
- Botão **Comparar agora**. Uma busca por vez, com o limite de consultas por minuto respeitado.
- A comparação ignora o que não vem da planilha: material de consumo contado no sistema e saldo de inventário.
- Só consultas de leitura. Chaves e acesso ficam cifrados no banco e nunca voltam para a tela. O acesso é renovado sozinho; se o servidor ficar mais de um dia sem renovar, é preciso conectar de novo.

## Falta para gravar sozinho

Resultado de alguns dias de comparação, o tratamento das conferências do Atualizar PCP (peças prontas ainda não lançadas, vendido que some) e a leitura do custo médio e da unidade.
