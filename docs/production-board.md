# Quadro de prioridades por etapa — 21/12/2026

Menu: **Ordens de Produção → Quadro de prioridades** (admin). Quadro com as 9 etapas do PCP de hélices; cada coluna lista os lotes na ordem de prioridade daquela etapa. Clicar num lote de hélice abre a OP para apontar a etapa.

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
- Finalizado mostra os lotes concluídos nos últimos 7 dias.

## Carga inicial

`POST /api/catalog/board/helices/import/preview` → resumo sem gravar; `POST /api/catalog/board/helices/import` com o token da prévia.

- Aba `prod-comp helices`: etapa atual = coluna de etapa de maior número preenchida; quantidade = valor nessa coluna. Etapa 9 é ignorada (já finalizado).
- Descrição iniciada por "H" → hélice, casada por SKU (ou alias) com hélice usinada ativa. Sem cadastro → listada e não importada.
- Cada hélice vira OP `OPH-xxxxxx` com o roteiro padrão de 8 operações, `completed_stage_count = etapa − 1`, `consumption = []` e `origin` (arquivo, linha, data de entrada). Entra em Entradas previstas como qualquer OP aberta.
- Demais linhas (coquilhas) viram lotes de bruto `LB-xxxx` em `hrn_bruto_lot_v1:*`, apenas leitura nesta fase. **Não alteram** o estoque físico de brutos.
- Uma única transação com o mesmo bloqueio da abertura de OP; auditoria `IMPORT_OP`, `IMPORT_BRUTO_LOT` e `IMPORT_PCP_LOTS`. Repetir o mesmo arquivo é idempotente; outro arquivo após a carga é recusado (409). Prévia desatualizada é recusada (409).

## Limites e pendências

- Lotes de bruto ainda não têm apontamento nem conversão em OP de hélice ao entrar em usinagem; a transição bruto → hélice e o crédito em estoque de brutos precisam de decisão.
- OPs abertas pela Análise usam o roteiro do cadastro; aparecem no quadro quando o código da etapa é `PCP-0N` ou o nome coincide com uma das 9 etapas. As demais são listadas como fora do quadro.
- Sem migration; dados em `app_state` com chaves bloqueadas para a API genérica.

## Verificação

- Unitários: `tests/server/production-board.test.js` e `helice-coverage.test.js`.
- PostgreSQL 17 descartável (`npm run product-catalog:test:integration`): prévia sem gravação, prévia obsoleta, OP na etapa correta, bruto preservado, Entradas previstas, idempotência, recusa de segunda carga, quadro e apontamento após a carga.
- Leitura da planilha real: 84 lotes (56 hélices, 28 coquilhas), nenhum ignorado.

Rollback: reverter o commit. OPs e lotes importados permanecem em `app_state` e continuam visíveis na lista de OPs; não apagar sem transação compensatória aprovada.
