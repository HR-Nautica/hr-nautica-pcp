# Acesso restrito por operação — 23/12/2026

Pedido do responsável: o CODAN e o fornecedor Danilo entram e veem só o que é da operação deles, com prioridade, quantidade e o que é urgente. Os dois consultam e registram.

| Perfil | Vê | Registra |
|---|---|---|
| **CODAN** | Hélices no Estoque usinado (enviar para a pintura), na CODAN usinagem e no Estoque bruto; saldo de bruto polido só para consulta | Saída da própria etapa e liberação de lote em espera |
| **Danilo** | Buchas em Vulcanização e as ordens de suprimentos dele | Buchas: peças prontas, refugo, retrabalho e espera; as prontas vão para **Aguardando recebimento** |
| **Sheila** | Ordens de suprimentos dela, os itens de OC conferidos com ela e os materiais de consumo que esperam contagem (29/12/2026) | Entrada dos itens de OC conferidos com ela e a primeira contagem de cada material zerado; sem ver o saldo |

- **Ordens de suprimentos** (23/12/2026): vêm das Entradas Previstas, com a divisão dos PDFs da planilha. Danilo vê todo responsável que começa com "Danilo"; Sheila vê "Sheila" e "Danilo e Montagem". Um item por linha, com os pedidos em aberto e a previsão. Cada item mostra quanto é urgente (completa 1 mês de estoque), quanto vai para o estoque, quanto deixar pré-pronto e quanto não precisa agora, pelos meses preenchidos na Necessidade PCP. Urgentes primeiro; depois, a prioridade da Necessidade PCP: o que está em falta pela maior quantidade, a menor cobertura e o menor estoque; sem média e zerado no fim (decisão do responsável em 23/12/2026). Só consulta: a entrada continua sendo dada pela HR.
- **Entrada pela Sheila** (decisão do responsável em 29/12/2026): ela fica em outro endereço, então a contagem dela já é a conferência e soma no estoque (`POST /api/operator/supplies/:id/receive`). O servidor só aceita item de OC marcado para ser conferido com ela; valor e fornecedor não são enviados.
- **Recebimento das buchas** (decisão do responsável em 23/12/2026): o que o Danilo registra como pronto não entra no estoque. A HR abre a OP e usa **Confirmar recebimento**, informando o que ainda não chegou, refugo e retrabalho; só as peças confirmadas são creditadas, com usuário e horário. O que não chegou continua aguardando em um lote próprio. A etapa (`BUC-04`) só existe no lote registrado pelo fornecedor: vulcanização registrada pela HR entra direto no estoque.
- **Tudo o que está com eles** (decisão do responsável em 23/12/2026): a tela lista todos os lotes das etapas do perfil, urgentes ou não, na ordem de prioridade, com o total no topo. O CODAN tem uma lista única, um item por linha: urgente para a pintura (vermelho, com a quantidade), usinar e enviar depois, estoque parado (fica usinado, não enviar) e bruto parado. O lote ainda na usinagem é dividido pela mesma regra de envio (`server/stage-flow.js`). Lote que o quadro não classifica (item inativo ou fora da planilha) entra no fim da fila. O bruto polido segue a prioridade do quadro.
- **Urgente**: hélice com menos de 1 mês de cobertura, contando estoque livre e peças mais adiantadas; a quantidade é a que a regra de fluxo permite enviar. Bucha: mesma urgência do quadro das buchas.
- **Continuam nesta etapa** (27/12/2026): os dois registram só o que ficou pronto; o restante segue com eles, sem usar a espera.
- **Sistema atualizado** (27/12/2026): quando sai uma versão nova, a tela recarrega sozinha se não houver registro aberto; com registro aberto, avisa.
- **Limite**: o operador não envia acima do recomendado, nem com motivo; só a administração faz isso, pela tela da OP.
- **Dados**: estoque, venda, média e cobertura não são enviados a esses usuários.

## Segurança

- Depois da sessão, `/api/operator` é a única área do operador; `requireAdmin` protege todo o restante da API. O perfil vem da sessão, nunca do endereço.
- `auth_users` só aceita o papel `admin` (V002). Sem migration, a conta do operador fica com `active=false` e o acesso vem do registro `hrn_operator_v1:<usuário>`. Sem registro válido ninguém entra; uma versão anterior do sistema também nega o acesso.
- **Cadastros → Usuários** (administrador): criar, nova senha temporária, bloquear e liberar, com auditoria sem senha. A senha é trocada no primeiro acesso; bloqueio e nova senha encerram as sessões abertas.
- **Administradores** (27/12/2026): manter dois, cada um com o próprio usuário. O responsável cria e redefine no servidor, com a senha só no ambiente do processo: `npm run auth:bootstrap-admin` (`INITIAL_ADMIN_USERNAME`, `INITIAL_ADMIN_PASSWORD`) cria outro; `npm run auth:reset-admin` (`RESET_ADMIN_USERNAME`, `RESET_ADMIN_PASSWORD`, 10 caracteres ou mais) define uma senha temporária, encerra as sessões e registra a ação. A troca é obrigatória no próximo acesso.
- **Mudanças de cadastro** (27/12/2026): produto, BOM, roteiro, etapa e fornecedor registram usuário, valor anterior e novo em `audit_log`.
- O sistema só responde na rede interna ou VPN. Fornecedor externo precisa desse acesso.
