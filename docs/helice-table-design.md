# Refinamento da tabela de análise — 06/11/2026

> **22/12/2026 — urgentes na tela Colocar OP.** As urgentes da análise vêm primeiro, em grupo próprio, e recebem bruto primeiro em Usar sugestões. As que não podem abrir OP por falta de cadastro ficam visíveis, com a etiqueta e o motivo. A regra da sugestão não mudou.

> **22/12/2026 — OP urgente e localização (pedido do responsável).** A hélice leva cerca de 1 mês para entrar no estoque. Alerta "Gerar OP urgente" quando Estoque 1 ÷ média < 1 mês (ou Estoque 1 negativo) e não há OP em aberto nem lote em espera; brutos em fundição não contam, porque ainda não são de uma hélice. Sem média e sem falta não há alerta. Localização = etapa mais adiantada das OPs em aberto, como a coluna Q (Localização) da aba Cobertura; aparece junto do produto e como coluna opcional.

> **22/12/2026 — sem botão por linha e lista de OPs compacta (pedido do responsável).** A tabela da análise não tem mais Abrir OP em cada linha: a abertura é pelo botão Colocar OP. Ordens de Produção (Hélices, Brutos e a lista de Buchas) mostra uma linha por OP, com os lotes só ao abrir; abre em "Em aberto". Os cartões antigos foram removidos.

> **22/12/2026 — versão enxuta (pedido do responsável).** Topo com dois totais: hélices em produção (soma da coluna, OPs abertas; lotes em espera citados no ícone) e hélices vendidas (soma da planilha de vendas; ausente não vira zero). Terceiro total, também pedido em 22/12/2026: entrar estoque para a meta (soma da coluna Entrar estoque, sem descontar produção). Quarto total: colocar OP (soma da coluna), com o botão Colocar OP para abrir várias de uma vez (ver `helice-order-opening.md`). Uma barra com busca, fonte da média e colunas; filtros por cor. Textos explicativos, fórmulas e data das planilhas ficam em ícones de informação. Parâmetros de cálculo e Recarregar em "Mais ações". Títulos curtos na tabela (Em produção, Vendido, Máx. histórico, Cobertura, Entrar estoque), com o nome completo no ícone. Sem mudança de cálculo, API ou banco.

Apresentação apenas: sem alteração de API, saldo, fórmulas, OP, autorização ou banco.

- Visão inicial Essenciais: nove colunas. SKU aparece junto do produto quando sua coluna está oculta. Todas restaura as 15 colunas na ordem original. Controle individual preserva Prioridade e Produto. Preferência fica na URL, não é dado oficial nem configuração global.
- Prioridade e Produto fixos na rolagem horizontal em desktop; cabeçalho fixo na rolagem vertical. Em tela estreita, desativa fixação das células para não ocupar toda a largura. Região tem rolagem própria.
- Parâmetros de cálculo ficam em seção expansível; meta e horizonte continuam identificados.
- **Cores (decisão do responsável, 22/12/2026)**: vermelho = Estoque 1 < 0 (vendido acima do físico); laranja = Estoque 1 ÷ média abaixo da meta de estoque (2 meses); verde = na meta ou acima; cinza = média zero ou sem dados. Sem contar OP, a mesma base da Prio2; antes o selo usava a cobertura virtual e um item sem 2 meses em estoque aparecia “na meta” com prioridade alta. Fórmulas e ordem de prioridade não mudaram. Substitui a regra abaixo.
- (até 22/12/2026) Alertas usam exclusivamente o dado e os parâmetros existentes: físico ausente → saldo não informado; físico ≤ 0 → sem estoque/negativo; Estoque 1 < 0 → vendido acima do físico; fontes incompletas → cobertura não informada; média zero → sem consumo médio; cobertura virtual abaixo dos meses-alvo → abaixo da meta; demais → cobertura na meta. A regra mensal zero não é interpretada como risco de ruptura.
- Situações exclusivas evitam dupla contagem nos filtros. Os totais de cada situação referem-se ao conjunto completo; busca e filtro de situação se combinam. Prioridade global continua inalterada ao filtrar.
- Alertas usam texto, cor e sinal na borda; números negativos ficam destacados. Coluna oculta que estava sendo ordenada retorna à prioridade para não haver ordenação invisível.

Arquivos: `public/js/helice-analysis-ui.js`, `public/js/helice-table-view.js`, `public/css/new-erp.css`, `index.html`, testes de classificação/visibilidade e inclusão na suíte CI.

Validação: testes de situações, limites da meta, ausência, média zero e não mutação; teste manual local com dados fictícios de seleção de colunas, presets, recarga da preferência, filtro de sem estoque e rolagem em largura 390. Testes gerais e build. Sem teste transacional adicional porque nenhuma escrita de domínio mudou.

Revisão Visual/Quality: acabamento e dados coerentes com o produto; risco restrito à apresentação. Rollback: reverter o commit, preservando todos os dados. A URL com preferência de colunas é ignorada pela versão anterior.
