# HR Náutica — instruções para o Claude Code

As regras permanentes do projeto estão no `AGENTS.md` e valem integralmente:

@AGENTS.md

## Antes de editar

- Ler as regras pertinentes em `.agents/rules/` (domínio, integridade de dados, fluxo de produção, interface, entrega).
- Usar os papéis de `.agents/agents/` como revisores conforme a tabela de orquestração do `AGENTS.md`.

## Publicação

Seguir o **Fluxo de entrega contínua** do `AGENTS.md`: `git pull` → implementar → `npm run test:ci` e `npm run build` → branch `claude/<assunto>` → commit → push da branch → `gh pr create` → `gh pr merge --merge --delete-branch` → acompanhar o GitHub Actions (`gh run watch`) até `test` e `deploy` terminarem → reportar SHA e o que conferir em produção.

Ambiente local: Windows, PowerShell/Git Bash, Node ≥ 20 (o CI usa Node 22).
