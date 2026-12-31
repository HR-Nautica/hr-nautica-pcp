# Quadro de prioridades por etapa — 21/12/2026

Menu: **Produção → Quadro de prioridades** (admin). As OPs de hélices, brutos e buchas ficam numa aba só, **Ordens de Produção**, com a escolha no topo (31/12/2026). Quadro com as 9 etapas do PCP de hélices; cada coluna lista os lotes na ordem de prioridade daquela etapa. Clicar num lote de hélice abre a OP para apontar a etapa.

## Decisões do responsável

- Sequência única: 1 Produzindo fundido → 2 Polimento → 3 Estoque bruto (CODAN) → 4 CODAN usinagem → 5 Estoque usinado → 6 Pintura → 7 Embuchamento → 8 Gravação → 9 Finalizado.
- A planilha `PCP_18.12.26.xlsm` é carregada **uma única vez**; depois a produção é apontada no sistema.
- A carga não dá baixa de bruto: o bruto desses lotes já foi consumido fisicamente.
- Coquilhas são brutos de produção própria (códigos `nr` são de fornecedor); meta de 2 meses de bruto.
- Prioridade atualizada a cada importação Tiny e diariamente: o quadro é recalculado a cada consulta, sem gravar nada.

## Regras de cálculo

- **Prio2** (aba Cobertura, coluna L): Estoque 1 = físico − vendido. Se negativo: `−1 + Estoque 1 / 100` (maior falta, mais urgente). Senão: Estoque 1 ÷ média, truncado em uma casa; média < 2 → 5; descrição com `max.` → 0. A versão anterior usava −1 fixo para todos os itens em falta; a Análise de Hélices passa a usar o desempate da planilha atual.
- **Prioridade na etapa (hélices):** Prio2 recalculada somando ao Estoque 1 as peças do mesmo item em etapas mais avançadas (exceto Finalizado). Ordem crescente; empate pela Prioridade geral, SKU e número. Sem dados do Tiny → sem prioridade, ao final da coluna.
- **Brutos (coquilhas):** cobertura = peças do código em lotes de bruto ÷ soma da média mensal das hélices que usam o bruto (vínculo da aba Cobertura, coluna Código Bruto), truncada em uma casa. Equivale às colunas D/E da aba BRUTO. Cores: < 1 mês vermelho, < 2 meses amarelo.
- **Cores das hélices (22/12/2026)**: as mesmas da Análise de Hélices, pela mesma função (`HeliceTableView.stockStatus`): vermelho = vendido acima do estoque; laranja = estoque livre abaixo da meta (2 meses); verde = na meta ou acima. A cor é do item e não conta peças em produção; a **posição na fila** continua contando as peças à frente, por isso um lote laranja pode vir depois de outros. Antes: amarelo < 1 mês, contando as peças à frente. Brutos mantêm a regra de Prioridade das OPs de bruto.
- Finalizado mostra os lotes concluídos nos últimos 7 dias.

## Carga inicial

`POST /api/catalog/board/helices/import/preview` → resumo sem gravar; `POST /api/catalog/board/helices/import` com o token da prévia.

- Aba `prod-comp helices`: etapa atual = coluna de etapa de maior número preenchida; quantidade = valor nessa coluna. Etapa 9 é ignorada (já finalizado).
- Descrição iniciada por "H" → hélice, casada por SKU (ou alias) com hélice usinada ativa. Sem cadastro → listada e não importada.
- Cada hélice vira OP `OPH-xxxxxx` com o roteiro padrão de 8 operações, `completed_stage_count = etapa − 1`, `consumption = []` e `origin` (arquivo, linha, data de entrada). Entra em Entradas previstas como qualquer OP aberta.
- Demais linhas (coquilhas) viram lotes de bruto `LB-xxxx` em `hrn_bruto_lot_v1:*`, apenas leitura nesta fase. **Não alteram** o estoque físico de brutos.
- Uma única transação com o mesmo bloqueio da abertura de OP; auditoria `IMPORT_OP`, `IMPORT_BRUTO_LOT` e `IMPORT_PCP_LOTS`. Repetir o mesmo arquivo é idempotente; outro arquivo após a carga é recusado (409). Prévia desatualizada é recusada (409).

## OPs de bruto e ligação com a OP de hélice (21/12/2026)

Decisão do responsável: criar OP para os lotes de bruto; toda OP de hélice usinada puxa do estoque do seu bruto de referência (ex.: HR HY 008 → INJETADA).

- **OP de bruto** (`OPB-xxxxxx`): produto do tipo Hélice bruta com estoque controlado pelo ERP. Roteiro: 1 Produzindo fundido → 2 Polimento. Abertura em **Ordens de Produção → Quadro de prioridades → Nova OP de bruto**; nenhum insumo é baixado (consumo da fundição ainda não definido).
- Apontamento igual ao da OP de hélice (aprovadas, refugo, espera). Ao apontar o **Polimento**, as aprovadas são **creditadas no estoque físico do bruto** na mesma transação (invariante 6), com evento `stock_credit` e auditoria `CREDIT_BRUTO`. Lotes em espera, ao concluir, creditam as suas aprovadas. Bruto controlado pelo Tiny bloqueia abertura e crédito.
- **Peças a mais** (22/12/2026): em bruto e bucha, qualquer etapa aceita mais peças do que o lote tinha (`extra`); aprovadas + refugo + retrabalho + espera = peças do lote + a mais. A quantidade inicial da OP não muda; o excedente aparece no apontamento e no total da OP, segue para a etapa seguinte e entra no estoque ao concluir o Polimento. OP de hélice não aceita: a peça a mais usaria um bruto que não foi baixado na abertura.
- **Lotes da carga inicial** (`LB-xxxx`): **Gerar OPs dos lotes de bruto** casa o código da planilha com o SKU ou alias do Hélice bruta e cria a OP na mesma etapa (prévia e confirmação; auditoria `CONVERT_BRUTO`). Sem cadastro → listado; o lote continua no quadro até o bruto ser cadastrado.
- **OP de hélice**: continua baixando o bruto da BOM na abertura (agora confirmado pelo responsável; resolve a decisão pendente da invariante 9). Se o produto não tiver roteiro cadastrado, usa o roteiro padrão e começa em **4 CODAN usinagem** (`start_stage_count = 3`). Produto com roteiro cadastrado mantém o seu.
- Quadro: OPs de bruto em 1–2, saldo de bruto (`bruto_stock`) em 3, lotes ainda sem OP onde estão. Cobertura do bruto = (estoque físico + peças em OP/lote de bruto) ÷ média mensal das hélices que usam o bruto (BOM ou vínculo da planilha).
- Ordens de Produção → **Brutos** lista e aponta as OPs de bruto.

## Análise de Brutos (21/12/2026)

Menu: **Análise de Produção → Brutos**. Reproduz a tabela do topo da aba BRUTO com os dados do ERP.

- **Estoque** = saldo físico do Hélice bruta + coquilhas em polimento (= coluna D "Estoque Bruto Físico (prod-comp)"; 4.904 na PCP_18.12.26). **Em fundição (OP)** = OPs/lotes de bruto na etapa 1 (= coluna G; 2.528).
- **Média mensal**: soma das médias das hélices usinadas que usam o bruto (vínculo da BOM ou coluna Código Bruto da aba Cobertura). Média da hélice: a do Tiny; sem ela, a da aba Cobertura carregada em **Atualizar médias pela planilha** (`hrn_bruto_planilha_v1`, atualizável, auditoria `BRUTO_PLANILHA`). Soma total na PCP_18.12.26: 3.385,3 (= B1 da Cobertura).
- **Cobertura** = estoque ÷ média, truncada em uma casa (= "Cobertura Bruto (meses)" da tabela Controle de OPs). O que está em Produzindo fundido ainda não é estoque (decisão de 21/12/2026); a meta de meses vale para o estoque.
- **Produzir** = arredondar para cima em centenas(média × meses − estoque − produzindo) — coluna F (`CEILING(...;100)`).
- **Meses de cobertura desejados**: campo salvo com versão e auditoria (`hrn_bruto_coverage_v1`), padrão 2 (a planilha usa 1,2 em C1). O quadro usa o mesmo valor como meta.
- **Linhas**: todos os códigos de bruto da aba Cobertura (40 na PCP_18.12.26) mais os 23 modelos de produção própria — COQUILHA 02 a 23 e INJETADA (`BRUTO_MODEL_CODES`). Demais códigos (`nr`, fornecedor) mostram estoque, média e cobertura, sem Produzir nem OP.
- **Cadastrar brutos faltantes**: cria numa transação os modelos sem cadastro como Hélice bruta (família brutos, UN, estoque 0 controlado pelo ERP; auditoria `REGISTER_BRUTOS`). SKU já usado por outro tipo ou inativo é listado e não é alterado.
- Ordem (27/12/2026, auditoria do PCP, item 15): produção própria usa a mesma prioridade das OPs de bruto e do Quadro (`brutoPriority` e `compareBrutos`): estoque − Colocar OP das hélices, em meses de venda, menor primeiro. O número da OP de bruto é o da Análise. NR vem depois, na ordem de compra: com compra a fazer, menor cobertura, maior média.
- **Abrir OP** usa a sugestão; só para bruto cadastrado com estoque controlado pelo ERP.
- **Importar OPs de fundição** (carga única da tabela Controle de OPs, status "Aberta"): cada OP vira lote de bruto em Produzindo fundido (`IMPORT_BRUTO_OPS`), depois convertido em OP de bruto pelo mesmo fluxo dos lotes.
- Conferência com a planilha PCP_18.12.26: 1,2 meses → 1.000 peças (INJETADA); 2 meses → 2.500 (INJETADA 1.700, COQUILHA 06 300, 03 200, 04 200, 02 100).

## Liga de alumínio dos brutos (23/12/2026)

Pedido do responsável: ver na aba Brutos quanto de liga a produção vai consumir e quanto há em estoque; dar entrada em toneladas a cada chegada; janela com o que há para produzir, o consumo de liga e a previsão de compra.

- Análise de Brutos → linha **Liga** (compacta; avisos nos ícones) e janela **Previsão de compra** (`server/liga-stock.js`, `public/js/liga-ui.js`). Um único estoque de liga, em kg (`hrn_liga_stock_v1`); a tela mostra e recebe toneladas.
- **Peso por peça**: coluna Peso da aba BRUTO da PCP_18.12.26, alterável em **Pesos por peça** (`hrn_liga_pesos_v1`). A COQUILHA 23 está sem peso na planilha: fica fora da conta, com aviso, até ser informada.
- **Em produção vai consumir** = peças em Produzindo fundido (OPs, lotes sem OP e lotes em espera nessa etapa) × peso. Confere com "Liga OPs abertas" da planilha (3.087,42 kg nas OPs abertas).
- **OPs a abrir vão consumir** = coluna Produzir × peso. **Comprar** = em produção + a abrir − estoque, nunca negativo. Quantidade exata: a planilha não tem perda de fundição nem lote de compra.
- **Entrada** (`LIGA_IN`): toneladas, nota e observação; idempotente; limite de 100 t por entrada para pegar valor digitado em kg. **Ajuste** (`LIGA_ADJUST`): define o saldo, com versão. **Pesos** (`LIGA_PESOS`).
- **Baixa** (`LIGA_OUT`): ao registrar Produzindo fundido, aprovadas (com as peças a mais) × peso, como Qtd Produzida × Peso da planilha; refugo não baixa (volta a ser fundido); espera baixa quando for registrada. Na mesma transação do apontamento.
- Estoque não informado não vira zero: a compra só aparece depois de informado, e a primeira entrada exige a contagem inicial (`LIGA_STOCK_UNKNOWN`), senão a nota viraria o saldo inteiro. O saldo pode ficar negativo quando se funde mais do que o registrado. Cancelar OP não devolve liga já fundida.

## Estornar o último registro (27/12/2026)

Autorizado pelo responsável a partir da auditoria do PCP (A8). Botão **Estornar último registro** no acompanhamento da OP de hélice, bruto e bucha (`server/order-revert.js`, `GET`/`POST /orders/helices/:id/revert`). Só administrador, com motivo.

- Desfaz só o último registro que vale naquele lote; estornado esse, o anterior passa a ser o último.
- O lote volta à etapa com todas as peças. Lotes separados naquele registro (continuam na etapa, espera, retrabalho) voltam para ele e ficam gravados como cancelados, com `reverted`.
- Estoque: liga, latão e buchas daquele registro voltam (`LIGA_ESTORNO`, `LATAO_ESTORNO`); a entrada do bruto ou da bucha pronta sai. O bruto da hélice é baixado na abertura da OP, não no registro: para devolvê-lo, cancelar a OP.
- **Recusado** quando as peças avançaram: lote separado já movimentado, bruto ou bucha pronta já usados, hélice que já entrou pelo Tiny.
- **Recusado** quando o estoque envolvido foi contado depois do registro (`STOCK_COUNTED`): a contagem já corrigiu o saldo.
- Nada é apagado: o registro fica marcado como estornado (`reverted_at`) e sai das somas. Auditoria `REVERT_OP_STAGE` e `REVERT_SPLIT`. Versão da OP e `requestId` impedem estornar duas vezes. Sem migration.

## Cancelar uma OP (27/12/2026)

Autorizado pelo responsável a partir da auditoria do PCP (item 6). Substitui o botão **Cancelar OPs do sistema** (21/12/2026), que cancelava todas as OPs e zerava os brutos; botão, rota e função foram retirados.

- Botão **Cancelar OP** (ou **Cancelar lote**) no acompanhamento de hélice, bruto e bucha (`server/order-cancel.js`, `GET`/`POST /orders/helices/:id/cancel`). Só para quem acessa o catálogo; operadores não cancelam.
- Cancela só o lote aberto ou em espera; os outros lotes da mesma OP continuam. Motivo obrigatório. OP encerrada não é cancelada.
- **Bruto**: a hélice que ainda não passou da Usinagem devolve o bruto baixado na abertura. A tela sugere todas as peças do lote e aceita menos, se parte já foi usinada. Depois da Usinagem não volta. OP da carga da planilha não deu baixa: não há o que devolver.
- Liga, latão e buchas já consumidos não voltam.
- Status `cancelled` com motivo, autor e data; auditoria `CANCEL_OP` com o bruto devolvido. Versão da OP e `requestId` impedem devolver duas vezes.

## Prioridade das OPs de bruto (22/12/2026)

Pedido do responsável: ver de forma simples quais brutos estão em OP, quanto e com qual prioridade, considerando a falta no estoque e a demanda das hélices usinadas que vão consumir o bruto.

- Ordens de Produção → Brutos (`GET /board/brutos/priorities`, `buildBrutoPriorities`), somente leitura. As OPs abaixo seguem a mesma ordem.
- **Estoque** = saldo físico + polimento em diante. **Hélices vão usar** = soma de Colocar OP das hélices que usam o bruto. OP de hélice já aberta não entra (baixou o bruto na abertura; os lotes da carga inicial já têm as próprias peças).
- **Meses depois das hélices** = (estoque − hélices vão usar) ÷ média mensal, truncado em uma casa. **Alta**: falta peça ou menos de 1 mês; **Média**: abaixo da meta de cobertura; **Baixa**: na meta, ou média abaixo de 2/mês sem falta (como a Prio2 da planilha). Desempate: maior falta, depois maior média.
- **Em falta e sem OP**: brutos de produção própria com prioridade Alta e nada em produção.
- O **Quadro de prioridades** usa a mesma regra (`brutoPriority`, `compareBrutos`) e a mesma fonte de médias e vínculos (`readBrutoDemand`) para os brutos; substitui a fila só por cobertura. As hélices não mudam.

## Ordens de compra dos brutos NR (21/12/2026)

Decisões do responsável: quantidade pela regra de meses de cobertura; OC registrada e exportada em Excel; recebimento dá entrada no estoque.

- Fornecedor: **Brandex** (aba Cobertura, coluna P, para todo código fora da lista de coquilhas). Cadastrado em Fornecedores na primeira OC, se não existir.
- **Comprar** (linhas NR da Análise de Brutos) = arredondar para cima em centenas(média × meses − estoque − em pedido). Em pedido = pendente de OCs abertas ou recebidas em parte.
- **Gerar OC de N** (botão em cada linha NR, como o Abrir OP): janela com a quantidade (sugestão já preenchida), os meses de venda que a quantidade cobre (quantidade ÷ média) e a cobertura depois da compra ((estoque + em pedido + quantidade) ÷ média). Gera a OC de um item e baixa o Excel.
- **Gerar OC** (topo da Análise de Brutos e Ordens de Compra): uma OC com vários NR. Lista os que têm sugestão, na ordem da análise, com a quantidade sugerida; o responsável preenche a Quantidade na OC (em branco fica de fora) ou usa **Usar todas as sugestões**, e pode incluir outro NR sem sugestão. Ao lado, os meses que a compra cobre; NR sem cadastro aparecem como bloqueados (Cadastrar brutos faltantes agora inclui os códigos NR). Gera `OC-xxxxxx` (`OPEN_PO`), idempotente pelo identificador, e baixa o Excel.
- **Estoque e Compras → Ordens de Compra** (tela compacta desde 22/12/2026): uma linha por OC (brutos e latão) com itens, pedido, recebido, pendente, situação e última entrada/NF; busca, filtros de situação (abre em Em aberto) e material; clicar na linha abre itens, histórico e Cancelar OC. Peças e metros nunca são somados juntos. Cada recebimento (brutos e latão), geração e cancelamento guarda o usuário da sessão e a hora do servidor, mostrados na linha e no histórico (horário de Brasília). Ações: Exportar Excel, Receber (quantidade por item até o pendente; entra no estoque físico ERP do bruto; `RECEIVE_PO`; status Recebida em parte / Recebida) e Cancelar OC (só sem recebimento; `CANCEL_PO`).
- **Lista de OCs em aberto · Brandex** (Ordens de Compra e Análise de Brutos): um Excel com todos os itens pendentes das OCs abertas ou recebidas em parte — Data, OC, Código, Descrição e Quantidade pendente, em ordem de data — e o total.
- Atenção: com o arredondamento em centenas, todo NR com média baixa recebe sugestão mínima de 100 peças.

## Cobertura virtual e novas regras de sugestão (21/12/2026)

- **Cobertura virtual** = (estoque + em fundição) ÷ média, para produção própria; (estoque + em pedido) ÷ média, para NR.
- **Produzir** (coquilhas e INJETADA) = arredondar para cima em centenas(média × meses + Σ Colocar OP das hélices que usam o bruto − estoque − em fundição). O Colocar OP vem da Análise de Hélices (`suggested_op`); sem dados do Tiny, da coluna N da aba Cobertura.
- **Comprar** (NR) só quando alguma hélice do bruto tem cobertura < 2 meses na Análise de Hélices (1 mês no fornecedor + 1 mês de produção interna; decisão do responsável em 22/12/2026, antes era 1 mês) (`coverage_months`; sem Tiny, coluna M da aba Cobertura). Quantidade = arredondar para cima, peça inteira(Σ média dessas hélices × meses − estoque − em pedido). Ex.: NR 44 (HR HM 013 com 5,1 meses) não sugere compra.
- Célula vazia na aba Cobertura (média, cobertura, Colocar OP) é lida como sem valor, nunca zero.
- Tabela da Análise de Brutos com cabeçalho congelado (rolagem própria).
- Conferência PCP_18.12.26 (2 meses): produzir 2.800 (inclui Colocar OP das hélices); comprar NR 10 = 42, NR 45 = 36, NR 47 = 1 (regra antiga, de 1 mês).

## Limites e pendências

- A OP de hélice só consome bruto se a BOM tiver o vínculo com o Hélice bruta (quantidade por peça). Sem vínculo, a abertura é bloqueada com aviso.
- OPs abertas pela Análise usam o roteiro do cadastro; aparecem no quadro quando o código da etapa é `PCP-0N` ou o nome coincide com uma das 9 etapas. As demais são listadas como fora do quadro.
- Sem migration; dados em `app_state` com chaves bloqueadas para a API genérica.

## Verificação

- Unitários: `tests/server/production-board.test.js` e `helice-coverage.test.js`.
- PostgreSQL 17 descartável (`npm run product-catalog:test:integration`): prévia sem gravação, prévia obsoleta, OP na etapa correta, bruto preservado, Entradas previstas, idempotência, recusa de segunda carga, quadro e apontamento após a carga.
- Leitura da planilha real: 84 lotes (56 hélices, 28 coquilhas), nenhum ignorado.

Rollback: reverter o commit. OPs e lotes importados permanecem em `app_state` e continuam visíveis na lista de OPs; não apagar sem transação compensatória aprovada.

## Itens inativos ocultos (21/12/2026)

Ao desativar um produto, a opção **Ocultar este item das telas** grava `source_metadata.hiddenWhenInactive`. Oculto, ele sai da lista de Produtos (caixa **Mostrar inativos ocultos** reexibe), das escolhas de BOM e da Análise de Brutos. No menu da linha de um inativo: **Ocultar das telas** / **Mostrar nas telas**; no cadastro, **Se inativo, ocultar das telas**. Reativar sempre volta a exibir. Continua no banco, no histórico e nas OPs.

## Envio do Estoque usinado para a Pintura (22/12/2026)

Pedido do responsável: não faltar hélice e não gastar com pintura sem necessidade. Regra em `server/stage-flow.js`, a mesma no quadro, na tela da OP e no registro.

- **Cobertura** = (físico − vendido + peças do item da Pintura à Gravação) ÷ média mensal, truncada em uma casa.
- **Média ≥ 50 pç/mês** (limites do responsável): envia com 2 meses ou menos; repõe até 3; o lote segue inteiro se não passar de 3,5.
- **Média < 50 pç/mês** (confirmado pelo responsável): envia com 3 meses ou menos; repõe até 5; o lote segue inteiro se não passar de 6. Venda irregular exige folga maior; reposição maior reduz envios pequenos.
- **Lote mínimo da Pintura: 50 peças** (responsável, 23/12/2026), tanto para ir quanto para ficar. Se a divisão deixar menos de 50 de um lado, o lote segue inteiro; por isso, lote com menos de 100 peças não é dividido. O registro recusa a divisão menor (`PAINT_MIN_LOT`), salvo com motivo da administração; o operador não informa motivo. Não vale para a etapa 3 (Usinagem), que segue em dezenas, mínimo 10.
- Quantidade parcial em dezenas. Vendido acima do estoque sempre envia. Sem saldo, ou sem média e sem falta, não há recomendação nem bloqueio; média zero sem falta: segurar.
- Lotes do mesmo item dividem a mesma necessidade, na ordem da fila. Quem pode seguir fica no topo da coluna 5.
- **Continuam nesta etapa** (27/12/2026, auditoria do PCP): em qualquer etapa, de hélice, bruto e bucha, dá para registrar só o que ficou pronto. O restante vira um lote aberto na mesma etapa, sem usar a espera. Limite e motivo continuam só nas etapas 3 e 5. Liga, latão e buchas baixam só pelas peças registradas.
- **Lote em espera está parado** (27/12/2026): não conta nas peças à frente, na previsão nem em Podem esperar, e mostra há quantos dias está parado. Continua contando em Colocar OP, para não abrir OP repetida.
- Ao registrar a etapa 5, as peças seguradas (`held`) viram um lote aberto na mesma etapa e continuam em Entradas previstas. Enviar acima do limite exige motivo, gravado no evento (`flow.reason`; `paint.reason` nos primeiros registros); sem ele o servidor recusa (`STAGE_LIMIT`, 409).

## Bruto espera no Estoque bruto (CODAN) — 22/12/2026

Decisão do responsável: 2 meses prontos; o restante do total fica no Estoque usinado; o bruto fica polido na etapa 3 e só segue para completar esse total.

- **Total** (estoque livre + produção): 3 meses para média ≥ 50 pç/mês (Horizonte de produção, editável) e 5 meses para média < 50. **Colocar OP** = média × total − estoque virtual. Abrir a OP é o que tira o bruto do Estoque bruto.
- **Etapa 3, OP de hélice**: enviar = média × total − (estoque livre + peças da CODAN usinagem à Gravação), em dezenas; o lote segue inteiro se não passar de 0,5 mês (1 mês no giro baixo) além do total. Mesmo registro da etapa 5: `held`, limite e motivo.
- **Etapa 3, saldo de bruto**: enviar = Colocar OP das hélices que usam o bruto, até o saldo. É indicação; a tela Colocar OP avisa quando a quantidade passa do total, sem bloquear.
- Etapas 1 e 2 não têm trava: o bruto segue até ficar polido.
- Como a demanda das hélices de giro baixo aumentou, Produzir (brutos próprios) e a prioridade das OPs de bruto acompanham.

## Entrada prevista no estoque — 22/12/2026

Pedido do responsável: prever a entrada da hélice pela produção mensal de cada processo. Cálculo em `server/production-forecast.js`; só leitura, não altera saldo, OP nem prioridade.

| Etapa | Peças/mês | Dias na etapa |
|---|---|---|
| Fundição, Polimento, CODAN usinagem | 4.000 | 0 (mesmo dia) |
| Pintura | 4.000 | 2 |
| Embuchamento | 5.000 | 0 |
| Gravação | 6.000 | 0 |

- Valores informados pelo responsável, editáveis em **Quadro de prioridades → Capacidade por etapa** (`hrn_stage_capacity_v1`, com versão e auditoria).
- Cada processo atende uma fila, na prioridade do quadro, a peças/mês ÷ 21 dias úteis. Segunda a sexta, sem os feriados nacionais de data fixa; feriados móveis e municipais não são descontados.
- **Parada geral**: 19/12/2026 a 05/01/2027 (último dia 18/12, retorno 06/01; todas as etapas param), informada pelo responsável. Editável na mesma janela, um período por vez; sem datas, não há parada.
- As operações são juntas: a peça pronta segue no mesmo dia, sem esperar o lote acabar. Só a Pintura segura cada peça por 2 dias. Em cada etapa, os lotes que já estão nela inteiros vêm antes dos que ainda estão chegando.
- Estoque bruto e Estoque usinado seguem a regra de fluxo com a cobertura de hoje: o que deve esperar fica sem data; a parte que segue ganha data. OP em espera ou com roteiro fora das 9 etapas também fica sem data.
- **Carga por etapa** (27/12/2026, auditoria do PCP, item 10; `server/stage-load.js`, `public/js/stage-load-ui.js`): peças que ainda vão passar por cada etapa ÷ peças por mês, em meses. Aparece no Quadro, em Colocar OP e em Nova OP de bruto; nas duas últimas, também com as quantidades preenchidas. Laranja: fila maior que 1 mês, o prazo usado na OP urgente.
- **Falta bucha** (27/12/2026): ao lado da data prevista, quantas peças ainda vão passar pelo Embuchamento sem bucha pronta. O estoque de buchas atende os lotes na ordem das datas. É aviso: não muda a data, a sugestão de buchas (pela média) nem bloqueia. Bucha sem saldo informado não gera aviso.
- **Podem esperar**: a conta do Colocar OP ao contrário, estoque livre + em produção − média × meses, a partir de 10 peças. O excesso sai primeiro dos lotes mais no começo do roteiro. Segue o Quadro: nas etapas 3 e 5, só o que ele manda segurar; da Pintura em diante, nada espera. Hélice sem saldo ou sem média informada fica de fora. É só informação: não muda OP, prioridade nem sugestão.
- Peças já feitas de um lote ainda não registrado não são conhecidas: a etapa atual conta desde o início. Brutos têm data de chegada ao Estoque bruto.
- Aparece no quadro, na Análise de Hélices (texto da produção e coluna opcional **Entrada prevista**), na lista e na tela da OP.

## Vínculo hélice → bruto (27/12/2026)

Autorizado a partir da auditoria do PCP (`server/sku-links.js`).

- **Um vínculo por hélice**: bruto ativo da BOM; sem ele, a aba Cobertura carregada; sem ela, a carga inicial. Antes os três somavam, e trocar o bruto fazia os dois serem produzidos. Se BOM e planilha divergem, a Análise de Brutos lista as hélices e vale a BOM.
- **SKU trocado** segue `master_item_sku_history`: média, bruto e bucha da planilha valem para o SKU novo (também na baixa do Embuchamento).
- **Hélice inativa** sai da necessidade de brutos e buchas. Só entra "sem cadastro" o SKU que nunca existiu em Produtos.

## OC recebida em parte e excedente (27/12/2026)

- **Encerrar saldo** (detalhe da OC recebida em parte, brutos e latão): exige motivo; situação "Encerrada com saldo" e `CLOSE_PO` no `audit_log`. O pendente deixa de contar em pedido; o estoque não muda. Sem recebimento, usar Cancelar OC.
- **Chegou mais que o pedido**: a tela confirma e dá entrada em tudo; sem a confirmação o servidor recusa (`PO_EXCESS`).
