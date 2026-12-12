-- A2.57.3: sequencia 01-11 em PostgreSQL 17.12 isolado.
-- Executar SOMENTE no container descartavel fiscal-a257-pg (127.0.0.1:55450).
-- Nao toca o Supabase remoto.
\set ON_ERROR_STOP on
\pset pager off
\i /work/00_bootstrap_storage.sql
\i /work/migrations/20261120120000_fiscal_01_schema.sql
\i /work/migrations/20261120120100_fiscal_02_rls.sql
\i /work/migrations/20261120120200_fiscal_03_storage.sql
\i /work/migrations/20261120120300_fiscal_04_credit_evidence.sql
\i /work/migrations/20261120120400_fiscal_05_credit_invariants.sql
\i /work/migrations/20261204150000_fiscal_06_notes.sql
\i /work/migrations/20261204170000_fiscal_07_create_note.sql
\i /work/migrations/20261207180000_fiscal_08_client_line_id.sql
\i /work/migrations/20261210120000_fiscal_09_avista_v3.sql
\i /work/migrations/20261210130000_fiscal_10_integrity_hardening.sql
\i /work/migrations/20261212190000_fiscal_11_server_protections.sql
\echo 'A2.57.3: sequence 01-11 complete'
