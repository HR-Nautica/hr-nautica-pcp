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
- **OP de bucha** (`OPBU-xxxxxx`, `OPEN_BUCHA_OP`): começa em Usinagem; o latão é baixado ao finalizar o lote. Apontar **Em retrabalho** credita as aprovadas na Finalizada (`CREDIT_BUCHA`), na mesma transação. Bucha com físico pelo Tiny bloqueia.
- **Latão**: ver "Latão" abaixo (regra de 22/12/2026).
- **Dados da planilha** (`hrn_bucha_planilha_v1`, atualizável, `BUCHA_PLANILHA`): buchas, hélice → bucha, peças de latão, SKU de latão por diâmetro, estoque de latão.
- **Carga inicial** (única, `hrn_bucha_import_v1`): OPs com ENTREGUE vazio → OP em Usinagem; Para Vulcanizar → OP em Vulcanização; Retrabalho → OP em Em retrabalho (`IMPORT_BUCHA_OP`); **Finalizada → saldo inicial só se a bucha não tem saldo** (`INIT_BUCHA_STOCK`) — nunca sobrescreve estoque. Exige todas as buchas cadastradas; repetir o mesmo arquivo é idempotente; outro arquivo é recusado.
- OPs de bucha não aparecem no Quadro de prioridades das hélices; Cancelar OPs do sistema também cancela as OPs de bucha abertas na tela.

## Latão — 22/12/2026

Decisões do responsável: comprar por latão informando metros; OC com código, descrição, quantidade, barras de 3 m e buchas atendidas; entrada com número da nota fiscal; baixa do consumo ao finalizar a OP de bucha.

- **Estoque** em metros por diâmetro (`hrn_latao_stock_v1`, `server/latao-stock.js`), com movimentações e auditoria: `LATAO_IN` (entrada), `LATAO_OUT` (baixa), `LATAO_ADJUST` (ajuste manual). Antes da primeira movimentação vale o digitado na tela ou o da planilha.
- **Em branco = não informado**, nunca zero: não gera saldo nem sugestão de compra (situação "Informar estoque").
- **Necessidade** = peças das OPs de bucha **não finalizadas** × (comprimento + sobremetal). Peças que a carga inicial trouxe já usinadas não entram e não baixam latão.
- **Saldo** = estoque + em pedido − necessidade. Falta comprar = barras inteiras para zerar o saldo negativo.
- **OC de latão** (`kind: latao`, mesma numeração OC): metros fechados em barras inteiras; fornecedor opcional; fora da "Lista de OCs em aberto · Brandex".
- **Dar entrada**: nota fiscal obrigatória, parcial ou total, até o pendente. Total → OC Recebida.
- **Baixa**: ao finalizar cada lote, peças do lote (aprovadas + refugo, sem as separadas em espera, que baixam no próprio lote) × consumo por peça, na mesma transação do apontamento. Pode ficar negativo ("Conferir estoque"): não impede a produção de ser apontada.
- Corrigido: aspas dos diâmetros (3/4") cortavam os valores no HTML e o estoque digitado era salvo com chave errada; as chaves antigas são aproveitadas na leitura.

## Conferência com PCP_18.12.26

Finalizada 3.218; em produção 4.308 (Usinagem 3.274 + Vulcanização 1.034); consumo 3.371,6; sugestão 800 (HR BH 001 380, 003 310, 011 70, 004 20, 013 10, 016 10); urgente HR BH 008; latão 3/4" 61,74 m / 21 barras, 7/8" 126,57 m / 43, 1.1/8" 64,13 m (estoque 9) / 19, 1.1/2" 9,88 m (estoque 9) / 1, 2.1/4" 1,76 m / 1.
