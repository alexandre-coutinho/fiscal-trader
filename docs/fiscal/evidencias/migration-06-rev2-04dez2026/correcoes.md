# Correções da revisão 2 — Migration 06

## Estado inicial preservado

- Repositório: `robo-swing-trade-sinais-piloto`, branch `main`, HEAD `74c2fe7`.
- Alteração preexistente preservada: `docs/PROPOSTA_SITE_FISCAL_RISCO.md` (modificada, não tocada).
- Proposta rev1 e hashes preservados em `historico/proposta-rev1/`; ver `00-git-inicial.txt`.
- Nenhum arquivo da rev1 foi descartado ou reorganizado.

## Correções

1. **Autorização da função privilegiada.** Apenas `guard_note_insert` permanece `SECURITY DEFINER`; exige `auth.uid()` não nulo, `new.owner_id = auth.uid()`, busca a versão anterior com `owner_id = auth.uid()` e `FOR UPDATE` e atualiza somente o próprio dono. As demais guardas viraram `SECURITY INVOKER`.
2. **Allowlist de conteúdo.** `validate_note_content()` substitui a blacklist: chaves exatas no topo, `header`, `summary` e linha; tipos, limites e estruturas planas; sem campo livre. Reforço: `note_number` sem formato de CPF/CNPJ (inclusive 11/14 dígitos) e ticker com ao menos uma letra.
3. **Gravação atômica.** Transação da futura RPC especificada passo a passo, com rollback, idempotência por `client_id`, hash, reenvio, substituição e conflito. `notes_lines_complete` adiado garante o commit atômico.

## Verificação

- 42 testes em PostgreSQL 17.12 descartável, sem falha.
- Migrations 01–05 aplicadas antes, sem alteração.
- Nenhum DDL/DML no Supabase real; nenhum commit, push ou deploy.
