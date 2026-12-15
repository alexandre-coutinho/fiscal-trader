from pathlib import Path

import pytest


RAIZ = Path(__file__).resolve().parents[1]
MIGRATION = (
    RAIZ
    / "fiscal"
    / "supabase"
    / "migrations"
    / "20261215195000_fiscal_14_daytrade_rpc.sql"
)


def test_migration_daytrade_tem_sql_parseavel():
    parser = pytest.importorskip("pglast").parser
    sql = MIGRATION.read_text(encoding="utf-8")
    parser.parse_sql(sql)


def test_rpc_daytrade_e_security_definer_com_search_path_vazio():
    sql = MIGRATION.read_text(encoding="utf-8").lower()
    assert "create or replace function fiscal.create_daytrade_note(" in sql
    assert "security definer" in sql
    assert "set search_path = ''" in sql
    assert "auth.uid()" in sql
    assert "fiscal.validate_note_content(p_content)" in sql


def test_rpc_daytrade_restringe_schema_modo_e_instrumentos():
    sql = MIGRATION.read_text(encoding="utf-8").lower()
    assert "fiscal-nota-v2" in sql
    assert "day_trade_futuros" in sql
    assert "fiscal.accounts" in sql
    assert "fiscal.brokers" in sql
    assert "a.owner_id = v_owner" in sql
    assert "b.owner_id = v_owner" in sql
    assert "'futuro_dolar', 'futuro_indice'" in sql
    assert "return fiscal.create_note(p_client_id, p_content, null)" in sql


def test_rpc_legado_permanece_fechado_e_nova_rpc_so_e_concedida_a_authenticated():
    sql = MIGRATION.read_text(encoding="utf-8").lower()
    assert (
        "revoke all on function fiscal.create_note(uuid, jsonb, uuid)"
        in sql
    )
    assert (
        "revoke all on function fiscal.create_daytrade_note(uuid, jsonb, uuid)"
        in sql
    )
    assert (
        "grant execute on function fiscal.create_daytrade_note(uuid, jsonb, uuid)"
        in sql
    )
    assert "to authenticated" in sql
    assert "grant insert" not in sql
    assert "grant update" not in sql
    assert "grant delete" not in sql


def test_rpc_daytrade_nao_aceita_importacao_pdf_nem_substituicao():
    sql = MIGRATION.read_text(encoding="utf-8").lower()
    assert "p_supersedes_id is not null" in sql
    assert "p_supersedes_id uuid" in sql
    assert "importacoes pdf continuam bloqueadas" in sql
    assert "proveniencia documental especifica para day trade" in sql
