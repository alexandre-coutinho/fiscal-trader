from pathlib import Path

from pglast import parse_sql


ROOT = Path(__file__).resolve().parents[1]
MIGRATION = ROOT / "fiscal" / "supabase" / "proposed-migrations" / "20261218120000_fiscal_16_credit_lot_atomic_create.sql"


def test_migration_16_outer_sql_parses():
    statements = parse_sql(MIGRATION.read_text(encoding="utf-8"))
    assert len(statements) == 18


def test_migration_16_preserves_required_origin_year_contract():
    sql = MIGRATION.read_text(encoding="utf-8")
    assert "p_origin_year is null or p_origin_year not between 1990 and 2100" in sql
    assert "p_origin_month is not null and p_origin_month not between 1 and 12" in sql
    assert "alter column origin_year drop not null" not in sql.lower()


def test_migration_16_accepts_only_operator_report_until_documents_are_supported():
    sql = MIGRATION.read_text(encoding="utf-8")
    rpc = sql.split("create or replace function fiscal.create_credit_lot_v1(", 1)[1]
    assert "p_source_kind is distinct from 'relato_operador'" in rpc
    assert "p_source_kind not in ('declaracao_irpf', 'darf', 'extrato', 'relato_operador')" not in rpc


def test_migration_16_serializes_business_year_and_idempotency_keys():
    sql = MIGRATION.read_text(encoding="utf-8")
    assert sql.count("pg_catalog.pg_advisory_xact_lock(") == 2
    assert "v_owner::text || ':year:' || p_origin_year::text" in sql
    assert "v_owner::text || ':client:' || p_client_id::text" in sql
    assert "credit_lots_owner_origin_year_uidx" in sql
    assert "group by owner_id, origin_year" in sql
    assert "having count(*) > 1" in sql


def test_migration_16_rejects_infinite_dates_and_whitespace_only_text():
    sql = MIGRATION.read_text(encoding="utf-8")
    rpc = sql.split("create or replace function fiscal.create_credit_lot_v1(", 1)[1]
    assert "not isfinite(p_occurred_on)" in rpc
    assert "pg_catalog.btrim(coalesce(p_source_reference, ''), v_trim_chars)" in rpc
    assert "pg_catalog.btrim(coalesce(p_reason, ''), v_trim_chars)" in rpc
    assert "pg_catalog.chr(160)" in rpc
    assert "pg_catalog.chr(65279)" in rpc
    assert "length(v_source_reference) not between 1 and 1000" in rpc
    assert "length(v_reason) not between 1 and 1000" in rpc
    assert "v_adjustment_reason is distinct from v_reason" in rpc
    assert "btrim(p_source_reference)" not in rpc
    assert "btrim(p_reason)" not in rpc


def test_migration_16_integration_sql_covers_critical_database_behaviors():
    integration = ROOT / "tests" / "sql" / "test_fiscal_migration_16_integration.sql"
    sql = integration.read_text(encoding="utf-8").lower()
    for expected in (
        "idempotent",
        "mesmo ano",
        "infinity",
        "tab",
        "rollback",
        "authenticated",
        "homolog",
        "append-only",
        "índice único",
        "owner_id foi alterado",
        "marcador de compensação",
    ):
        assert expected in sql

    concurrency = ROOT / "tests" / "sql" / "run_fiscal_migration_16_concurrency.py"
    runner = concurrency.read_text(encoding="utf-8").lower()
    assert "fiscal_m16_test_dsn" in runner
    assert "uniqueviolation" in runner
    assert "advisory lock" in runner


def test_migration_16_idempotent_replay_allows_later_ledger_movements():
    sql = MIGRATION.read_text(encoding="utf-8")
    assert "v_movement_count" not in sql
    assert "if v_inclusion_count <> 1" in sql
    assert "(p_initial_compensated = 0 and v_adjustment_count <> 0)" in sql
    assert "v_adjustment_reason is distinct from v_reason" in sql
    assert "m.initial_compensation_client_id = p_client_id" in sql
    assert "initial_compensation_client_id uuid" in sql
    assert "credit_movements_owner_initial_compensation_uidx" in sql
    assert "new.initial_compensation_client_id is not null" in sql
    assert "v_lot.client_id is distinct from new.initial_compensation_client_id" in sql


def test_migration_16_replay_normalizes_source_and_persists_creation_reason():
    sql = MIGRATION.read_text(encoding="utf-8")
    assert "v_lot.source_reference is distinct from v_source_reference" in sql
    assert "v_lot.creation_reason is distinct from v_reason" in sql
    assert "add column if not exists creation_reason text" in sql
    assert "new.creation_reason is distinct from old.creation_reason" in sql
    assert "source_reference, creation_reason, status" in sql


def test_migration_16_makes_lot_identity_and_owner_immutable():
    sql = MIGRATION.read_text(encoding="utf-8")
    guard = sql.split("create or replace function fiscal.guard_credit_lot_update()", 1)[1]
    guard = guard.split("create or replace function fiscal.create_credit_lot_v1(", 1)[0]
    assert "new.id is distinct from old.id" in guard
    assert "new.owner_id is distinct from old.owner_id" in guard
    assert "new.client_id is distinct from old.client_id" in guard


def test_migration_16_rejects_non_finite_money():
    sql = MIGRATION.read_text(encoding="utf-8")
    assert "p_original_amount::text in ('NaN', 'Infinity', '-Infinity')" in sql
    assert "p_initial_compensated::text in ('NaN', 'Infinity', '-Infinity')" in sql


def test_migration_16_removes_legacy_insert_policies_but_preserves_lot_updates():
    sql = MIGRATION.read_text(encoding="utf-8").lower()
    assert "drop policy if exists credit_lots_insert_own on fiscal.credit_lots" in sql
    assert "drop policy if exists credit_movements_insert_own on fiscal.credit_movements" in sql
    assert "drop policy if exists credit_lots_update_own" not in sql
    assert "drop policy if exists credit_movements_select_own" not in sql


def test_migration_16_protects_internal_marker_and_requires_rpc_for_all_writes():
    sql = MIGRATION.read_text(encoding="utf-8")
    assert "create or replace function fiscal.create_credit_lot_v1(" in sql
    rpc = sql.split("create or replace function fiscal.create_credit_lot_v1(", 1)[1]
    assert "security definer" in rpc.split("as $$", 1)[0]
    assert "auth.uid()" in rpc
    assert "revoke insert on table fiscal.credit_lots from public, anon, authenticated" in sql
    assert "revoke insert on table fiscal.credit_movements from public, anon, authenticated" in sql
    assert "grant insert (" not in sql.lower()
    assert "grant execute on function fiscal.create_credit_lot_v1(" in sql
