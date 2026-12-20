"""Contratos estaticos da Migration 17; nao conectam ao Supabase remoto."""

from pathlib import Path

from pglast import parse_sql


ROOT = Path(__file__).resolve().parents[1]
MIGRATION = (
    ROOT
    / "fiscal"
    / "supabase"
    / "proposed-migrations"
    / "20261220145558_fiscal_17_credit_lot_identity_v2.sql"
)
INTEGRATION = ROOT / "tests" / "sql" / "test_fiscal_migration_17_integration.sql"


def read_sql() -> str:
    return MIGRATION.read_text(encoding="utf-8").lower()


def rpc_v2(sql: str) -> str:
    body = sql.split("create or replace function fiscal.create_credit_lot_v2(", 1)[1]
    return body.split("create or replace function fiscal.create_credit_lot_v1(", 1)[0]


def test_migration_17_outer_sql_parses():
    statements = parse_sql(MIGRATION.read_text(encoding="utf-8"))
    assert len(statements) == 23


def test_migration_17_removes_annual_uniqueness_without_rewriting_migration_16():
    sql = read_sql()
    assert "drop index if exists fiscal.credit_lots_owner_origin_year_uidx" in sql
    assert "origin_year is null or origin_year between 1990 and 2100" in sql
    assert "alter column origin_year drop not null" not in sql
    assert "alter column origin_year set not null" not in sql
    assert "create unique index if not exists credit_lots_owner_origin_year_uidx" not in sql


def test_migration_17_supports_multiple_semantic_items_per_document():
    sql = read_sql()
    rpc = rpc_v2(sql)
    assert "source_import_id uuid" in sql
    assert "source_item_key text" in sql
    assert "foreign key (source_import_id, owner_id)" in sql
    assert "references fiscal.document_imports (id, owner_id)" in sql
    assert "credit_lots_owner_document_item_uidx" in sql
    assert "(owner_id, source_document_id, source_item_key)" in sql
    assert "':source-item:' || p_source_document_id::text || ':' || v_item_key" in rpc


def test_migration_17_validates_document_owner_kind_and_completed_import():
    rpc = rpc_v2(read_sql())
    assert "d.owner_id = v_owner" in rpc
    assert "d.status <> 'rejeitado'" in rpc
    assert "i.owner_id = v_owner" in rpc
    assert "v_import_document_id is distinct from p_source_document_id" in rpc
    assert "v_import_status <> 'concluida'" in rpc
    assert "p_source_kind not in ('declaracao_irpf', 'darf', 'extrato', 'relato_operador')" in rpc


def test_migration_17_allows_unknown_year_only_without_month():
    rpc = rpc_v2(read_sql())
    assert "(p_origin_year is not null and p_origin_year not between 1990 and 2100)" in rpc
    assert "p_origin_month is not null and" in rpc
    assert "p_origin_month not between 1 and 12 or p_origin_year is null" in rpc
    assert "p_origin_year is null or p_origin_year not between" not in rpc


def test_migration_17_fingerprint_is_server_side_and_versioned():
    sql = read_sql()
    rpc = rpc_v2(sql)
    for token in (
        "'credit-lot-create:v1'",
        "'original_amount_cents', p_original_amount_cents",
        "'source_reference', v_source_reference",
        "'reason', v_reason",
        "'occurred_on'",
        "'source_document_id', p_source_document_id",
        "'source_import_id', p_source_import_id",
        "'source_item_key', v_item_key",
        "extensions.digest(",
        "payload_fingerprint_version",
        "payload_fingerprint"
    ):
        assert token in sql
    assert "p_acknowledge_manual_duplicate" not in rpc.split("v_payload :=", 1)[1].split("v_fingerprint :=", 1)[0]
    assert "p_initial_compensated" not in rpc


def test_migration_17_manual_duplicate_warning_requires_explicit_ack_but_does_not_merge():
    rpc = rpc_v2(read_sql())
    assert "semantic_duplicate_warning" in rpc
    assert "manual_duplicate_review" in rpc
    assert "confirmation_required', true" in rpc
    assert "not coalesce(p_acknowledge_manual_duplicate, false)" in rpc
    assert "coalesce(p_acknowledge_manual_duplicate, false)" in rpc
    assert "limit 5" in rpc


def test_migration_17_never_creates_negative_compensation_at_inclusion():
    rpc = rpc_v2(read_sql())
    assert "insert into fiscal.credit_movements" in rpc
    assert "'inclusao'" in rpc
    assert "'ajuste'" not in rpc
    assert "p_initial_compensated" not in rpc


def test_migration_17_replay_compares_fingerprint_and_serializes_client():
    rpc = rpc_v2(read_sql())
    assert "':client:' || p_client_id::text" in rpc
    assert "v_lot.payload_fingerprint is distinct from v_fingerprint" in rpc
    assert "v_lot.payload_fingerprint_version is distinct from 'credit-lot-create:v1'" in rpc
    assert "':year:' ||" not in rpc


def test_migration_17_disables_v1_and_limits_v2_to_authenticated():
    sql = read_sql()
    assert "rpc v1 desativada" in sql
    assert "revoke all on function fiscal.create_credit_lot_v1(" in sql
    assert "from public, anon, authenticated" in sql
    assert "grant execute on function fiscal.create_credit_lot_v2(" in sql
    assert ") to authenticated" in sql
    rpc = rpc_v2(sql)
    assert "security definer" in rpc.split("as $$", 1)[0]
    assert "set search_path = ''" in rpc.split("as $$", 1)[0]
    assert "v_owner uuid := auth.uid()" in rpc


def test_migration_17_updates_identity_immutability_guard():
    sql = read_sql()
    guard = sql.split("create or replace function fiscal.guard_credit_lot_update()", 1)[1]
    guard = guard.split("create or replace function fiscal.create_credit_lot_v2(", 1)[0]
    for col in (
        "source_import_id",
        "source_item_key",
        "payload_fingerprint_version",
        "payload_fingerprint",
        "manual_duplicate_review",
        "semantic_duplicate_warning"
    ):
        assert f"new.{col} is distinct from old.{col}" in guard


def test_migration_17_integration_script_covers_live_contracts():
    sql = INTEGRATION.read_text(encoding="utf-8").lower()
    for token in (
        "create_credit_lot_v2",
        "mesmo ano",
        "ano desconhecido",
        "idempotent",
        "payload divergente",
        "semantic_duplicate_warning",
        "manual_duplicate_review",
        "source_item_key",
        "source_import_id",
        "rpc v1",
        "rollback"
    ):
        assert token in sql


def test_migration_17_concurrency_runner_covers_independent_items_replay_and_item_race():
    runner = (ROOT / "tests" / "sql" / "run_fiscal_migration_17_concurrency.py").read_text(
        encoding="utf-8"
    ).lower()
    assert "fiscal_m17_test_dsn" in runner
    assert "run_distinct_items_same_year" in runner
    assert "run_same_client_replay" in runner
    assert "run_same_item_conflict" in runner
    assert "uniqueviolation" in runner
    assert "timeout=5" in runner


def test_migration_17_reserves_fingerprint_while_manual_confirmation_is_pending():
    sql = read_sql()
    rpc = rpc_v2(sql)
    assert "create table if not exists fiscal.credit_lot_create_confirmations" in sql
    assert "enable row level security" in sql
    assert "revoke all on table fiscal.credit_lot_create_confirmations" in sql
    assert "payload_fingerprint is distinct from v_fingerprint" in rpc
    assert "insert into fiscal.credit_lot_create_confirmations" in rpc
    assert "delete from fiscal.credit_lot_create_confirmations" in rpc
    assert "payload divergente" in rpc
    integration = INTEGRATION.read_text(encoding="utf-8").lower()
    assert "tentativa aguardando aceite nao reservou fingerprint" in integration
    assert "payload divergente assumiu client_id reservado" in integration
    assert "reserva de confirmacao nao foi consumida" in integration
