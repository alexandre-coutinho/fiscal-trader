# Testes locais da Migration 06 — revisão 2

Ordem em PostgreSQL 17 descartável:

1. `bootstrap_rev2.sql` — stub de Supabase, incluindo `grant usage on schema auth` para o papel `authenticated` (necessário às funções de trigger invoker que chamam `auth.uid()`).
2. Migrations 01–05 de `fiscal/supabase/migrations/`.
3. `../fiscal_06_notes.sql`.
4. `test_rev2_01.sql` — corretora, conta, nota e linha.
5. `test_rev2_cases.sql` — T01–T14 e T27–T42.
6. `test_rev2_v2.sql` — T15–T26.
7. `test_rev2_inventory.sql` — objetos, políticas, grants e funções.

São 42 testes. Nenhum script toca o Supabase real; o teste de `anon` usa `SET LOCAL ROLE anon` e claims simulados, não JWT do Auth.
