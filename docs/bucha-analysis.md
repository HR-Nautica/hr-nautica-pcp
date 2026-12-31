# Gestão de buchas — 21/12/2026

Menu: **Análise de Produção → Buchas** e **Ordens de Produção**, com **Buchas** escolhida no topo. Espelha a aba "Estoque Buchas" da planilha PCP.

## Decisões do responsável

- Etapas da OP de bucha: **Aguardando matéria-prima → Usinagem → Vulcanização → Estoque (Finalizada)**, com **Em retrabalho** à parte (ver "Quadro das buchas", 22/12/2026).
- **Estoque físico = só Finalizada.** Usinagem, Vulcanização e Em retrabalho são "em produção".
- Sugestão de OP igual à planilha (coluna J): consumo × meses − (finalizada + em produção), arredondado para cima em **dezenas**.
- Latão entra já: necessidade das OPs em Usinagem por diâmetro e barras a comprar.

## Regras

- **Buchas**: lista da aba (17 hoje, HR BH 001–017). **Cadastrar buchas faltantes** cria tipo Bucha, família buchas, UN, estoque 0 ERP (`REGISTER_BUCHAS`).
- **Consumo mensal** = Σ (buchas por hélice × média mensal da hélice), pelas hélices da tabela de consumo da aba (descrição da bucha). Média da hélice: Tiny; sem Tiny, a aba Cobertura carregada na Análise de Brutos.
- **Cobertura** = Finalizada ÷ consumo; **cobertura virtual** = (Finalizada + em produção) ÷ consumo.
- **Necessidade crítica** (coluna L) = Σ hélices com Prio2 < 1 de buchas × max(0, média − Estoque 1). **Urgente** (coluna M) quando Finalizada + Vulcanização + Em retrabalho < necessidade crítica.
- **Prioridade**: urgentes primeiro, depois menor cobertura (Finalizada), maior consumo. Diferença consciente da planilha, que usa o Total (com Para vulcanizar) na cobertura.
- **OP de bucha** (`OPBU-xxxxxx`, `OPEN_BUCHA_OP`): começa em Aguardando matéria-prima; o latão é baixado ao apontar a **Usinagem**. Apontar a **última etapa** credita as aprovadas na Finalizada (`CREDIT_BUCHA`), na mesma transação. Bucha com físico pelo Tiny bloqueia.
- **Latão**: ver "Latão" abaixo (regra de 22/12/2026).
- **Dados da planilha** (`hrn_bucha_planilha_v1`, atualizável, `BUCHA_PLANILHA`): buchas, hélice → bucha, peças de latão, SKU de latão por diâmetro, estoque de latão.
- **Carga inicial** (única, `hrn_bucha_import_v1`): OPs com ENTREGUE vazio → OP em Usinagem; Para Vulcanizar → OP em Vulcanização; Retrabalho → OP em Em retrabalho (`IMPORT_BUCHA_OP`); **Finalizada → saldo inicial só se a bucha não tem saldo** (`INIT_BUCHA_STOCK`) — nunca sobrescreve estoque. Exige todas as buchas cadastradas; repetir o mesmo arquivo é idempotente; outro arquivo é recusado.
- OPs de bucha não aparecem no Quadro de prioridades das hélices. Cancelar uma OP: ver `production-board.md`.

## Quadro das buchas — 22/12/2026

Pedido do responsável: OPs de bucha em quadro igual ao de prioridades, com 1. Aguardando matéria-prima (listando os latões com OC em aberto), 2. Usinagem com prioridade, 3. Vulcanização, 4. Estoque, e uma coluna para retrabalho.

- Tela: Ordens de Produção → Buchas (`GET /board/buchas`, `server/bucha-board.js`, `public/js/bucha-board-ui.js`), somente leitura. A lista anterior fica em "Ver em lista".
- **Fila de cada etapa** (automática, como no quadro de hélices): urgentes primeiro (estoque + peças à frente < necessidade crítica), depois menor cobertura = (estoque + peças em etapas mais adiante) ÷ consumo mensal, depois a prioridade geral da bucha.
- **Aguardando matéria-prima**: OCs de latão com metros a receber e as OPs à espera. Latão livre = estoque − o que as OPs em Usinagem ainda vão baixar; distribuído na ordem da fila, depois os metros em pedido. A conta é em barras e peças inteiras, a mesma da Análise (27/12/2026). Situação: Latão disponível, Comprado a chegar, Falta comprar, Informar estoque. É aviso: não bloqueia o início.
- **Iniciar usinagem** (`start`, `START_BUCHA_OP`): tudo ou parte; o restante continua aguardando em outro lote. **Voltar para aguardando** (`hold`, `HOLD_BUCHA_OP`): só em Usinagem e antes de qualquer apontamento.
- **Retrabalho** não é etapa obrigatória: no apontamento da Usinagem ou da Vulcanização, as peças com problema viram um lote em Em retrabalho; aprovadas, seguem para a etapa seguinte àquela em que o problema apareceu.
- **Peças a mais** (22/12/2026): em bruto e bucha, qualquer etapa aceita mais peças do que o lote tinha (`extra`); aprovadas + refugo + retrabalho + espera = peças do lote + a mais. A quantidade inicial da OP não muda; o excedente aparece no apontamento e no total da OP. Na Usinagem, as peças a mais cortadas também baixam latão; na Vulcanização e no retrabalho, não.
- **Estoque**: saldo físico (Finalizada) de cada bucha.
- **OPs anteriores** (roteiro terminando em Em retrabalho) são ajustadas na leitura (`currentBuchaOrder`), sem migration: quem está em Usinagem ou Vulcanização passa a terminar na Vulcanização; quem já está em retrabalho continua. A carga inicial segue colocando "OP em aberto" em Usinagem.

## Latão — 22/12/2026

Decisões do responsável: comprar por latão informando metros; OC com código, descrição, quantidade, barras de 3 m e buchas atendidas; entrada com número da nota fiscal; baixa do consumo **só ao apontar a Usinagem** (peça indo para a vulcanização); nenhuma outra etapa consome latão.

- **Estoque** em metros por diâmetro (`hrn_latao_stock_v1`, `server/latao-stock.js`), com movimentações e auditoria: `LATAO_IN` (entrada), `LATAO_OUT` (baixa), `LATAO_ADJUST` (ajuste manual). Antes da primeira movimentação vale o digitado na tela ou o da planilha. Sem estoque informado, a entrada é recusada até a contagem inicial (`LATAO_STOCK_UNKNOWN`).
- **Em branco = não informado**, nunca zero: não gera saldo nem sugestão de compra (situação "Informar estoque").
- **Necessidade** = peças das OPs de bucha **ainda não usinadas** (Aguardando matéria-prima + Usinagem) × (comprimento + sobremetal). Da Vulcanização em diante não há necessidade nem baixa.
- **Saldo** = estoque + em pedido − necessidade. Falta comprar = barras para cortar todas as **peças inteiras** (`barsToBuy`, 27/12/2026): 118 peças de 254 mm somam 29,97 m, mas cabem 11 por barra, então são 11 barras e não 10. Usa antes o estoque e o que está em pedido (barras inteiras e a ponta); a sobra de uma bucha pode atender outra menor do mesmo diâmetro. Pode faltar barra mesmo com saldo positivo em metros. A baixa do consumo continua só pelos metros das peças: a sobra do corte fica no saldo até a contagem do estoque.
- **OC de latão** (`kind: latao`, mesma numeração OC): metros fechados em barras inteiras; fornecedor opcional; fora da "Lista de OCs em aberto · Brandex".
- **Gerar OC de latão** (topo da Análise de Buchas e Ordens de Compra): uma OC com vários latões. Lista os que têm barras a comprar com a sugestão ao lado; o responsável preenche os metros (em branco fica de fora), confere barras e buchas, e pode incluir latão sem sugestão. **Comprar** na linha continua para um só.
- **Custo pela nota** (decisão do responsável em 31/12/2026, `server/brass-costs.js`): a entrada recebe o XML da NF-e, preenche o número e sugere o item de cada latão pelo diâmetro na descrição; sem o XML, o custo por kg é digitado. Custo = o que se paga na nota, por kg: produtos − desconto + frete + seguro + outras despesas + IPI + ICMS-ST; ICMS, PIS e COFINS já estão no preço e não são descontados. Cada entrada refaz a **média por diâmetro**, ponderada pelos metros em estoque; o estoque anterior vale o custo que já estava no sistema. A baixa na Usinagem não muda a média. Custo 50% fora do atual ou peso da nota 25% fora dos metros pede confirmação (`PO_COST_CHECK`); o mesmo item de nota não entra duas vezes (`PO_INVOICE_REPEATED`). Chave privada `hrn_custos_latao_v1`, usada na Diretoria (Custos e Balanço).
- **Dar entrada**: uma nota fiscal pode trazer vários latões da OC (metros por latão; zero = não veio). Se um passar do pendente, a nota inteira é recusada. Nota fiscal obrigatória, parcial ou total, até o pendente. Total → OC Recebida.
- **Baixa**: em cada apontamento da Usinagem, peças cortadas (aprovadas + refugo + retrabalho; as em espera baixam quando forem apontadas) × consumo por peça, na mesma transação do apontamento. Pode ficar negativo ("Conferir estoque"): não impede a produção de ser apontada.
- Corrigido: aspas dos diâmetros (3/4") cortavam os valores no HTML e o estoque digitado era salvo com chave errada; as chaves antigas são aproveitadas na leitura.

- Transição: até a versão anterior (22/12/2026) a baixa era ao finalizar a OP. OPs abertas no sistema que já tinham passado da Usinagem sem finalizar não tiveram baixa e não terão: conferir pelo ajuste de estoque.

## Conferência com PCP_18.12.26

Finalizada 3.218; em produção 4.308 (Usinagem 3.274 + Vulcanização 1.034); consumo 3.371,6; sugestão 800 (HR BH 001 380, 003 310, 011 70, 004 20, 013 10, 016 10); urgente HR BH 008; latão 3/4" 61,74 m / 21 barras, 7/8" 126,57 m / 43, 1.1/8" 64,13 m (estoque 9) / 19, 1.1/2" 9,88 m (estoque 9) / 1, 2.1/4" 1,76 m / 1.

## Baixa no Embuchamento e inventário — 27/12/2026

Autorizado pelo responsável a partir da auditoria do PCP (item 1).

- **Baixa** (`server/bucha-stock.js`, `DEBIT_BUCHA`): ao registrar o Embuchamento, (aprovadas + refugo) × buchas por hélice saem da Finalizada, na mesma transação. As em espera saem quando forem registradas. Usa o vínculo hélice → bucha da aba Estoque Buchas, o mesmo do consumo mensal.
- **Desligada até o primeiro inventário** (`hrn_bucha_baixa_v1`). **Fazer inventário e ligar baixa** exige a contagem de todas as buchas ativas controladas pelo ERP e liga a baixa na mesma transação (`BUCHA_INVENTORY`, `BUCHA_DEBIT_ON`). Embuchamentos anteriores não são descontados. Depois, **Mais ações → Inventário de buchas** aceita só as contadas.
- Contar as buchas prontas ainda não montadas, inclusive as que já estão no Embuchamento.
- **Saldo negativo** é permitido e aparece: a peça já foi montada, então o registro não é barrado. A sugestão de OP repõe a diferença.
- **A sugestão continua só pela média** (decisão do responsável em 27/12/2026): não soma as OPs de hélice em operação, para não aumentar compra de matéria-prima e custo de estoque. Para mais segurança, aumentar **Meses de cobertura** na Análise de Buchas.

- **Contagem pelo Estoque Geral** (27/12/2026): recusada para buchas enquanto a baixa está desligada, porque não a liga e travava a carga inicial. **Fazer inventário e ligar baixa** aparece sempre que há planilha das buchas, e a tela avisa enquanto a baixa está desligada.
