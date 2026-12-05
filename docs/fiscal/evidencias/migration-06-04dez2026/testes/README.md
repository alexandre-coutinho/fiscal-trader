# Testes locais da Migration 06

Ordem de execução em um PostgreSQL 17 descartável:

1. `bootstrap06.sql` — stub de Supabase: roles `anon`/`authenticated`/`service_role`, `auth.uid()`, schema `storage`.
2. Aplicar as migrations 01–05 de `fiscal/supabase/migrations/`.
3. Aplicar `../fiscal_06_notes.sql`.
4. `test06_01.sql` — cria corretora/conta, uma nota e uma linha.
5. `test06_cases.sql` — T01–T14 (recusas, hash, PII, auditoria).
6. `test06_v2.sql` — T15–T26 (substituição, RLS, isolamento, vínculo).
7. `test06_inventory.sql` — inventário de objetos, políticas e grants.

Nenhum script toca o projeto Supabase real; todos usam um banco local. O teste de `anon` usa `SET LOCAL ROLE anon` e claims simulados, não um JWT emitido pelo Auth.
