# Materiais de consumo com estoque no sistema — 29/12/2026

Decisão do responsável: os itens usados para montar os produtos (materiais "MP", caixas, tubos de alumínio e latão) seguem o estoque do sistema, como bucha e bruto, e não o do Tiny. Código: `server/consumo-stock.js`, `server/consumo-view.js`, `server/helice-materials.js`, `public/js/consumo-ui.js`. Tela: Suprimentos → Materiais de consumo.

## Regra

- **Quem entra**: grupos reconhecidos pelo SKU ou nome (`consumableGroup`), mais o que for adicionado na tela. Item vendido avulso não deve entrar: a venda só aparece no Tiny.
- **Início**: a primeira contagem de cada item. Até lá, vale o saldo do Tiny e não há baixa. O saldo do Tiny nunca é aproveitado como contagem.
- **Depois da contagem**: o Atualizar PCP grava só o vendido; o físico não muda (`internal` conta esses itens na conferência). "Voltar ao Tiny" desfaz o controle de um item.
- **Unidade**: a do Tiny, gravada na primeira contagem. Tubo de alumínio é sempre em metros.
- **Entrada**: Dar entrada em OP ou OC de suprimentos soma no saldo na hora (`in_stock` no registro: não conta de novo como "recebido, falta o Tiny").
- **Baixa dos suprimentos**: Dar entrada em uma peça produzida baixa os componentes diretos da BOM (um nível: o subconjunto tem a própria OP). Só os controlados. Consumo não informado ou unidade que não se converte não baixa e aparece no aviso da entrada.
- **Baixa das hélices**: tubo ao registrar a CODAN usinagem, por aprovadas + refugo × (anel + 4 mm de corte); caixa ao registrar a última etapa, só das aprovadas. As em espera baixam quando forem registradas. Tubo, corte e caixa de cada hélice: catálogo no código, substituído pela aba MATRIZ da planilha PCP enviada em Análise → Buchas.
- **Saldo negativo** é permitido: a peça já foi montada; a contagem corrige.
- **Estorno** do último registro (`docs/production-board.md`) devolve tubo e caixa; recusado se o item foi contado depois.
- **Latão das buchas**: continua em Análise → Buchas, em metros, em um saldo só; Necessidade PCP e Materiais leem esse saldo. Os demais latões são contados em Materiais de consumo.
- **Estoque Geral**: o inventário por planilha também liga o controle dos itens do grupo; tubo e latão das buchas são recusados ali por causa da unidade.
- **Planejamento**: peça recebida que o Tiny ainda não mostra não conta de novo o consumo do material controlado (`settled` em `server/supply-bom.js`).

## Dados

`hrn_consumo_v1` guarda os itens controlados e as últimas 1.000 movimentações; o físico fica em `product_stock_balances` (`erp`). Tudo no `audit_log`: CONSUMO_CONTAGEM, CONSUMO_ENTRADA, CONSUMO_BAIXA, CONSUMO_ESTORNO, CONSUMO_TINY. Sem migration.
