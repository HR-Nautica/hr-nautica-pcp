# Gestão de buchas — 21/12/2026

Menu: **Análise de Produção → Buchas** e **Ordens de Produção → Buchas**. Espelha a aba "Estoque Buchas" da planilha PCP.

## Decisões do responsável

- Etapas da OP de bucha: **Usinagem → Vulcanização → Em retrabalho → Finalizada**.
- **Estoque físico = só Finalizada.** Usinagem, Vulcanização e Em retrabalho são "em produção".
- Sugestão de OP igual à planilha (coluna J): consumo × meses − (finalizada + em produção), arredondado para cima em **dezenas**.
- Latão entra já: necessidade das OPs em Usinagem por diâmetro e barras a comprar.

## Regras

- **Buchas**: lista da aba (17 hoje, HR BH 001–017). **Cadastrar buchas faltantes** cria tipo Bucha, família buchas, UN, estoque 0 ERP (`REGISTER_BUCHAS`).
- **Consumo mensal** = Σ (buchas por hélice × média mensal da hélice), pelas hélices da tabela de consumo da aba (descrição da bucha). Média da hélice: Tiny; sem Tiny, a aba Cobertura carregada na Análise de Brutos.
- **Cobertura** = Finalizada ÷ consumo; **cobertura virtual** = (Finalizada + em produção) ÷ consumo.
- **Necessidade crítica** (coluna L) = Σ hélices com Prio2 < 1 de buchas × max(0, média − Estoque 1). **Urgente** (coluna M) quando Finalizada + Vulcanização + Em retrabalho < necessidade crítica.
- **Prioridade**: urgentes primeiro, depois menor cobertura (Finalizada), maior consumo. Diferença consciente da planilha, que usa o Total (com Para vulcanizar) na cobertura.
- **OP de bucha** (`OPBU-xxxxxx`, `OPEN_BUCHA_OP`): começa em Usinagem; não baixa latão. Apontar **Em retrabalho** credita as aprovadas na Finalizada (`CREDIT_BUCHA`), na mesma transação. Bucha com físico pelo Tiny bloqueia.
- **Latão**: por bucha, peças (diâmetro, comprimento) da aba; consumo por peça = comprimento + sobremetal (4 mm); peças por barra = INT(barra 3 m ÷ consumo). Necessidade (m) = peças das OPs em **Usinagem** × consumo por peça. Estoque em metros por diâmetro informado na tela (padrão: valor da planilha); saldo; barras = arredondar para cima(−saldo ÷ 3 m); situação Comprar / OK / Sem OP.
- **Dados da planilha** (`hrn_bucha_planilha_v1`, atualizável, `BUCHA_PLANILHA`): buchas, hélice → bucha, peças de latão, SKU de latão por diâmetro, estoque de latão.
- **Carga inicial** (única, `hrn_bucha_import_v1`): OPs com ENTREGUE vazio → OP em Usinagem; Para Vulcanizar → OP em Vulcanização; Retrabalho → OP em Em retrabalho (`IMPORT_BUCHA_OP`); **Finalizada → saldo inicial só se a bucha não tem saldo** (`INIT_BUCHA_STOCK`) — nunca sobrescreve estoque. Exige todas as buchas cadastradas; repetir o mesmo arquivo é idempotente; outro arquivo é recusado.
- OPs de bucha não aparecem no Quadro de prioridades das hélices; Cancelar OPs do sistema também cancela as OPs de bucha abertas na tela.

## Conferência com PCP_18.12.26

Finalizada 3.218; em produção 4.308 (Usinagem 3.274 + Vulcanização 1.034); consumo 3.371,6; sugestão 800 (HR BH 001 380, 003 310, 011 70, 004 20, 013 10, 016 10); urgente HR BH 008; latão 3/4" 61,74 m / 21 barras, 7/8" 126,57 m / 43, 1.1/8" 64,13 m (estoque 9) / 19, 1.1/2" 9,88 m (estoque 9) / 1, 2.1/4" 1,76 m / 1.
