# Análise e Ordens de Produção — definição do fluxo

Registro da orientação do usuário em 05/11/2026. Este documento define o comportamento desejado para a próxima implementação. Não representa funcionalidade já implementada nem autoriza mudanças de saldo por si só.

## Fluxo definido

1. A **Análise de Produção** é o local onde o usuário analisa a necessidade e abre a ordem de produção, nas famílias Hélices, Brutos, Buchas e Componentes.
2. Ao analisar/abrir uma OP, a tela apresenta o produto pai e sua árvore BOM expansível, com os itens corretamente vinculados aos respectivos pais.
3. Ao lado de cada item da árvore, exibir seu estoque atual e a quantidade disponível. A disponibilidade precisa de definição de cálculo antes da implementação; não presumir que seja igual ao estoque físico.
4. Exibir as etapas de produção cadastradas para os produtos envolvidos, distinguindo etapas concluídas e não concluídas e suas quantidades.
5. Em cada etapa, registrar quantas peças foram aprovadas para seguir à próxima etapa.
6. As peças que não avançarem devem ser identificadas por destino: **refugo** ou **aguardando em estoque temporário**. A quantidade por destino deve ficar visível e rastreável.
7. No fracionamento descrito pelo usuário, criar subordem vinculada à OP de origem para acompanhar a parcela separada. Exemplos solicitados: OP `1` → subordem `1.1`; ou OP `1A` → fragmento `1B`. O padrão definitivo de numeração ainda precisa ser escolhido.
8. A área **Ordens de Produção** reunirá as ordens abertas pela Análise para acompanhamento da execução, mantendo origem, vínculos e histórico.

## Informações a apresentar

- Produto pai e componentes/materiais da BOM por nível.
- Estoque atual e disponibilidade de cada item, identificando a fonte e a data da posição.
- Ordem original, subordens e vínculo entre elas.
- Etapas concluídas e pendentes.
- Quantidade aprovada para a próxima etapa.
- Quantidade em refugo.
- Quantidade aguardando em estoque temporário.

## Pontos que precisam ser definidos antes de implementar

- **Numeração:** escolher entre hierarquia (`1`, `1.1`, `1.1.1`) e sequência com letras (`1A`, `1B`), incluindo fragmentos de fragmentos. O identificador interno da ordem e o vínculo pai/filho devem permanecer inequívocos.
- **Fracionamento:** confirmar quais destinos geram subordem, como tratar múltiplos destinos na mesma etapa e se o refugo gera uma ordem de acompanhamento ou somente um registro de perda vinculado.
- **Estoque temporário:** definir local/estado, responsável, retorno à produção e regra para liberar peças que estavam aguardando. Não presumir que peças aguardando sejam refugadas.
- **Disponibilidade:** definir reservas, materiais em processamento, estoque temporário e OPs em andamento. Não somar essas parcelas ao físico automaticamente.
- **Quantidades:** definir quantidade de entrada por etapa, aprovação parcial, encerramento de saldo pendente e consistência entre peças aprovadas, refugadas e aguardando.
- **Consumo e movimentação:** definir os eventos que reservam, consomem ou transferem os insumos. A abertura da OP e a aprovação da etapa não autorizam, isoladamente, crédito ou débito automático de estoque.
- **Permissões e correções:** definir quem aprova, informa refugo, libera estoque temporário, fraciona e estorna apontamentos.

## Integridade para a implementação futura

Preservar os cadastros, BOMs, roteiros e fontes de estoque vigentes. Quantidades físicas, disponíveis, em processamento e temporárias devem ser identificadas separadamente. Fracionamentos e apontamentos precisam de transação, idempotência, controle de concorrência e auditoria; não podem duplicar peças ou apagar o histórico da ordem original.

Consultar também `docs/hr-open-decisions.md`, em especial D-001 e D-006. Este registro não resolve implicitamente decisões antigas sobre consumo ou reservas.

## Execução de hélices

- O administrador aponta toda a quantidade da etapa entre aprovadas, refugo, espera e as que continuam na etapa (27/12/2026). As aprovadas seguem à etapa seguinte. Se a etapa for a última, são registradas como concluídas.
- A espera exige um local e gera um lote filho com numeração hierárquica, como `OPH-000001.1`. A liberação retoma a mesma etapa. O refugo é registrado no apontamento.
- Apenas peças dos lotes em produção entram na previsão. A quantidade aguardando fica visível no lote e volta à previsão após liberação.
- O acompanhamento usa o roteiro registrado na abertura da ordem. A BOM e os saldos são os atuais do cadastro e o saldo após vendido é apresentado como referência antes de reservas.
- Os apontamentos são versionados e auditados. O consumo de bruto ocorre na abertura da OP e a execução da hélice não movimenta o físico. As demais famílias e os fluxos de correção, cancelamento e estorno continuam fora desta implementação.

## Menu por linha de produto (23/12/2026)

Pedido do responsável: separar a produção de hélices da produção de suprimentos (os outros itens).

- **Hélices**: Análise de Produção, Quadro de prioridades e Ordens de Produção. Na análise e nas ordens, Hélices, Brutos e Buchas são escolhidos no topo.
- **Diretoria**: indicadores visíveis para um usuário só (`docs/diretoria.md`).
- **Suprimentos**: Necessidade PCP, Entradas Previstas e Entradas OK (nomes da planilha) dos demais produtos. Substitui as telas vazias de Componentes.
- **Estoque e Compras**: a antiga categoria Suprimentos (Estoque Geral, Atualizar PCP, Ordens de Compra).
- Análise de Suprimentos (`GET /api/catalog/analysis/suprimentos`, `server/supply-analysis.js`): todo produto ativo cujo tipo não é Hélice usinada, Hélice bruta nem Bucha. Livre = físico − vendido.
- **Em aberto** (não presumir): etapas internas, consumo de material e crédito em estoque da produção de suprimentos.

### Programação de suprimentos (`server/supply-program.js`)

Reproduz a planilha "Necessidade PCP … Suprimentos", conferida item a item (630 itens, sem diferença).

- **Planilha** (Análise → Enviar planilha, com conferência antes de gravar): abas NECESSIDADE PCP (itens até "ITENS PARA INATIVAR" e responsável em Fornecedor Padrão), media mensal, Juntas, EntradasPrevistas e Config. Grava `hrn_suprimentos_programa_v1`. Os pedidos em aberto, e o estoque secundário só entram enquanto nada foi registrado no sistema; depois, `hrn_suprimentos_pedidos_v1` é do ERP.
- **Produzido × revenda**: é revenda (compra, embala e revende) o item com nome terminado em "- RV" e todo item do Alberto, mesmo sem a marca, como as capas de capô (decisão do responsável em 23/12/2026). Exceção: o KIT BB (UN4996) é produzido; compramos os insumos. Os demais são produzidos.
- **Fonte dos dados**: físico, vendido e média mensal vêm do Atualizar PCP, a mesma planilha das hélices (`docs/atualizar-pcp.md`); a média da planilha de suprimentos vale só até o Tiny trazer a coluna preenchida. **Desde 31/12/2026**, com a fonte "Vendas mês a mês" (`docs/helice-coverage-analysis.md`), a média é a das vendas corrigidas. Peça que também sai sem venda (montagem, por exemplo) soma essa saída: média anterior − venda dos mesmos meses, quando passa de 10% + 0,5; a tela mostra "uso" embaixo da média. Item fora do arquivo segue com a média anterior. A planilha de suprimentos fica para itens, responsáveis, kits e a carga inicial dos pedidos.
- **Contas**: livre = físico − vendido; virtual = livre + em pedido; comprar = meses × média − virtual (mínimo 0), sugestão arredondada para cima; prioridade: em falta pela maior quantidade, depois menor cobertura, depois menor estoque livre; sem média, sem venda e zerado fica no fim (não gira). Meses no estoque (padrão 2) e meses em produção (padrão 1; o total inicial é o da planilha) são preenchidos na Necessidade PCP e valem na hora para sugestão, Entradas Previstas, Danilo e Sheila (`stock_months` e `target_months` = total, em `hrn_suprimentos_programa_v1`).
- **Gerar OP / Gerar OC** (decisão do responsável em 23/12/2026, igual aos brutos; `public/js/supply-create-ui.js`): abre a lista sugerida, a pessoa preenche a quantidade e tudo vai para Entradas Previstas. Produzido gera uma OP por item (`OPS-000001`); revenda e material comprado vão juntos em uma OC (`OCS-000001`). Cada tipo tem sequência própria, dada pelo servidor. Prefixos próprios para não repetir a numeração das OCs de brutos e latão (`OC-`). Pedido vindo da planilha mantém o número dela (009/26).
- **Kit**: kit de juntas vira o pedido das peças, usando antes o estoque secundário; o controle do pedido é por kit (ver "Kit em pedido", 27/12/2026).
- **Estoque e produção** (decisão do responsável em 23/12/2026, mesma lógica das hélices; `splitSupplyLines`): padrão de 2 meses no estoque e 1 em produção. O que está em aberto se divide em **urgente** (completa 1 mês de estoque), **estoque** (completa os meses de estoque), **pré-pronto** (até os meses em produção) e **não precisa** (passa do total). Conta o livre, sem os pedidos; o pedido mais antigo do item atende primeiro. Peça de kit segue a cobertura do kit. Material não entra: segue as OPs. A faixa de giro baixo das hélices (5 meses) não se aplica aqui. Na Necessidade PCP, **Urgente** é o que não chega a 1 mês nem com tudo o que está em aberto.
- **Entradas Previstas por item**: o mesmo item em várias OPs vira uma linha, com os números e a quantidade de cada uma. "Dar entrada" na linha baixa a OP mais antiga primeiro (`POST .../orders/receive`, uma transação); "Ver OPs" abre previsão, entrada e cancelamento de cada uma.
- **Compra da OC** (29/12/2026; `server/supply-purchase.js`, `POST .../orders/:id/purchase`, auditoria `SUP_COMPRA`): Compras informa quantidade, fornecedor, valor (opcional) e, se a quantidade mudou, o motivo (volume mínimo, negociação comercial ou outro). A quantidade comprada passa a valer como em pedido; a pedida fica em `requested` e continua sendo a base das contas do kit. A janela mostra quantos meses a compra dura e pode guardar a quantidade como lote mínimo do material.
- **Chegou, falta conferir** (`.../arrival`, `SUP_CHEGADA`): guarda quantidade e quem recebeu; não soma no estoque e continua em pedido. O item vai para o topo da lista e o botão vira **Conferir**, que é o Dar entrada. Zero desfaz. Não dá para cancelar o que chegou sem conferir.
- **Diferença** (`.../difference`, `SUP_DIFERENCA`): conferido diferente do informado na chegada aparece em Entradas OK até alguém registrar como foi resolvido.
- **Onde é conferido**: Fábrica ou Sheila, escolhido na compra e lembrado por item; sem escolha, o que é da Sheila é conferido por ela. O item da Sheila não tem a etapa Chegou: ela dá a entrada pelo próprio acesso, e isso já é a conferência (ver `operator-access.md`).
- **Recebimento**: parcial mantém o restante; a mais encerra a linha. **Não altera estoque físico**, que continua vindo do Tiny pelo Atualizar PCP. Em kit, a peça que não completa mais nenhum kit do pedido volta para o estoque secundário.
- Registros com `requestId` (não duplicam) e no `audit_log`: SUP_PLANILHA, SUP_CARGA, SUP_ENVIAR, SUP_RECEBER, SUP_CANCELAR, SUP_JUNTAS, SUP_COBERTURA.
- **Impressão**: listas como os PDFs da planilha; "Danilo e Montagem" sai na lista do Danilo e na da Sheila.

## Suprimentos: Entradas OK e materiais pela BOM — 23/12/2026

Fluxo da planilha: **Necessidade PCP** (o que produzir/comprar, com prioridade) → **Entradas Previstas** (OPs e OCs em aberto) → **Entradas OK** (o que chegou, total ou parcial).

- Dar entrada não credita estoque: o físico continua vindo do Tiny no Atualizar PCP. Entrada parcial mantém o restante em aberto.
- Entradas OK guarda as últimas 3.000 linhas em `hrn_suprimentos_pedidos_v1`; o registro completo fica no `audit_log`. A aba "Entradas OK" da planilha entra uma vez.
- Previsão de entrega por linha (`SUP_PREVISAO`) alimenta "No prazo" e "Atraso".
- Materiais (`server/supply-materials.js`): necessidade = quantidade × BOM. Componente fabricado aqui desconta o próprio saldo livre e o que está em pedido; só o que falta dele gera necessidade dos materiais dele. Saldo negativo conta como zero. OPs em aberto usam o estoque antes do novo pedido. Nada é reservado nem baixado.
- **Componente vendido avulso e usado em montagem** (27/12/2026, auditoria do PCP, item 11): as duas necessidades somam antes de comparar com o saldo. Em Materiais, a montagem só usa o que passa da venda avulsa (meses de cobertura × média). Na Necessidade PCP, a sugestão soma o que as OPs em aberto vão usar (`used`, contas em `server/supply-bom.js`). **Desde 31/12/2026**, quando a média já traz uso em montagem ("uso", com as vendas mês a mês), as OPs só somam o que passa de meses × uso (`supplyDemand`). Vale para sugestão, urgente, mandar para o estoque, divisão das Entradas Previstas e cobertura (`supplyDuration`). Ex.: 150 bulbos, venda de 50/mês e OP de 150 mangueiras: faltam 150. Montagem recebida que o Tiny ainda não mostra continua contando o consumo. Unidade que não se converte fica de fora.
- **Média de venda parada** (27/12/2026, item 12; `server/average-review.js`): Hélices avisa 3 meses depois da última carga da planilha ou da última confirmação ("Continuam valendo" renova e fica no `audit_log`); Suprimentos avisa 3 meses depois da última média recebida. É só aviso: nenhuma conta muda. Suprimentos programados sem média aparecem no resumo e no filtro "Sem média de venda".
- Vínculo repetido em várias famílias da importação conta uma vez. Pendente, em revisão, sem quantidade ou com valores divergentes aparece como "consumo não informado"; ao salvar, vira vínculo ativo (`BOM_CONSUMO` no `audit_log`, com o valor anterior).
- Unidade do estoque: coluna Un do Tiny, lida no Atualizar PCP (`hrn_suprimentos_unidades_v1`). Unidades que não se convertem (metro × kg) mostram "Conferir", sem inventar a falta.
- Material pedido na mesma confirmação sai em uma OC (`OCS`), ou em OP própria (`OPS`) quando o componente tem BOM.
- Limite atual: as OCs de latão da tela Ordens de Compra (em metros, para buchas) não entram no "Em pedido" dos materiais.

- **Ordenação** (29/12/2026): nas quatro abas e em Gerar OP/OC, clicar no título da coluna ordena; número começa do maior para o menor e o segundo clique inverte. Sem valor fica no fim. A lista impressa sai na ordem da tela.

## Sem OP duplicada — 27/12/2026

Autorizado pelo responsável a partir da auditoria do PCP (itens 2, 3 e 5).

- **Lote em espera** conta em "Em produção" e no estoque virtual da hélice, como já era em brutos e buchas.
- **Hélice finalizada** conta no Estoque 1 até a próxima posição do Tiny: Estoque 1 = físico − vendido + finalizadas depois da posição (`awaiting_tiny_quantity`). O físico não muda; continua vindo só do Tiny ou do inventário.
- **Suprimento recebido** (Dar entrada) conta no Livre da mesma forma (`awaiting`). Peça de kit fica no pedido do kit.
- **Kit em pedido** (auditoria, item 7; `kitOrders`): cada pedido (mesmo kit e mesmo número) guarda, por peça, o que chegou e o que falta. Em pedido = kits que o pedido ainda completa − kits já completos que o Tiny mostra. Receber 90 de uma peça em 100 kits não reabre a sugestão; cancelar uma peça reduz os kits do pedido; peça que chegou e sobrou (outra cancelada, ou veio a mais) volta para o estoque secundário na mesma gravação. Kit atendido inteiro pelo estoque secundário não gera OP nem OC, aparece nas Entradas OK e conta até a próxima posição do Tiny.
- **Posição do Tiny** (`source_position_at`) = hora da exportação no nome do arquivo (`necessidade-compra_22-12-2026-17-14-04.xlsx`); sem ela, a hora do envio. O que ficou pronto entre a exportação e o envio continua contando.
- **Já lançado no Tiny**: caixa na última etapa da hélice e no Dar entrada, para quando o estoque da tela já inclui as peças. Evita contar duas vezes.
- **Mesma sugestão em duas telas** (`server/open-guard.js`): as telas recebem `seenAt` e devolvem ao gerar OP de bruto, OP de bucha, OC de NR, OC de latão e pedido de suprimentos. Se outra OP ou OC do mesmo item entrou depois, a abertura é recusada (`ALREADY_OPENED`, 409) com quem gerou e quando. Recarregar libera. Hélice usinada segue protegida pelo `planToken`.

Peças lançadas no Tiny só depois do Atualizar PCP seguinte: a conferência pergunta e mantém a conta (`docs/atualizar-pcp.md`, 27/12/2026). O inventário do Estoque Geral não pergunta: a contagem vale como o físico completo.
