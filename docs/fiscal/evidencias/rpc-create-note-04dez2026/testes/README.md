# Testes da RPC create_note

Ordem em PostgreSQL 17.12 descartável:

1. `bootstrap_rev2.sql` do pacote da Migration 06 (stub de `auth.uid()`, roles e Storage).
2. Migrations 01–06 de `fiscal/supabase/migrations/`.
3. `../create_note.sql` (candidato da RPC).
4. `test_rpc.sql`.

O teste cobre T01–T17. Nenhum comando toca o Supabase real; os claims são simulados com `set_config`, não JWT do Auth.
