import hashlib
import re
from pathlib import Path

import pytest


ROOT = Path(__file__).resolve().parents[1]
RUNNER = ROOT / "fiscal" / "scripts" / "apply_migrations.py"
MIGRATION = (
    ROOT
    / "fiscal"
    / "supabase"
    / "migrations"
    / "20261216122526_fix_pdf_source_contract_validation.sql"
)


@pytest.fixture(scope="module")
def sql():
    return MIGRATION.read_text(encoding="utf-8").lower()


def test_migration_tem_sql_parseavel():
    parser = pytest.importorskip("pglast").parser
    parser.parse_sql(MIGRATION.read_text(encoding="utf-8"))


def test_origem_manual_continua_sem_source_import_id(sql):
    assert "if p_note.source = 'manual' then" in sql
    assert "if p_note.source_import_id is not null" in sql
    assert "nota manual nao pode ter source_import_id" in sql
    assert "(v_header ->> 'source') is distinct from p_note.source" in sql
    assert "jsonb_typeof(v_header -> 'source_import_id') is distinct from 'null'" in sql


def test_pdf_daytrade_preserva_contexto_rpc_e_parser_especifico(sql):
    assert "if p_note.mode = 'day_trade_futuros' then" in sql
    assert "current_setting('fiscal.daytrade_pdf_import_id', true)" in sql
    assert "p_note.source_import_id is distinct from v_context_import_id" in sql
    assert "di.parser = 'daytrade_futuros_pdf_v1'" in sql
    assert "di.parser_version = '1.0.0'" in sql
    assert "di.report ->> 'mode' = 'day_trade_futuros'" in sql
    assert "di.report ->> 'note_number' = p_note.note_number" in sql
    assert "di.report ->> 'trade_date' = p_note.trade_date::text" in sql


def test_pdf_clear_avista_exige_payload_v3_e_id_importacao_coincidente(sql):
    assert "elsif p_note.mode = 'acoes_a_vista' then" in sql
    assert "v_content ->> 'schema' is distinct from 'fiscal-nota-v3'" in sql
    assert "v_header ->> 'source' is distinct from 'pdf_import'" in sql
    assert "v_header_import_id is distinct from p_note.source_import_id" in sql
    assert "source_import_id v3 nao confere com a origem documental da nota" in sql


def test_pdf_clear_avista_confere_parser_status_storage_owner_e_periodo(sql):
    assert "di.parser = 'clear_avista_v1'" in sql
    assert "di.parser_version = '1.0.1'" in sql
    assert "di.status = 'concluida'" in sql
    assert "d.status in ('validado', 'conciliado')" in sql
    assert "d.kind = 'nota_corretagem'" in sql
    assert "bucket_id = 'fiscal-documents'" in sql
    assert "d.storage_path like p_note.owner_id::text || '/%'" in sql
    assert "d.period_start <= p_note.trade_date" in sql
    assert "d.period_end >= p_note.trade_date" in sql


def test_pdf_nao_e_aceito_em_outros_modos_e_v3_preserva_validacoes(sql):
    assert "pdf importado nao permitido para esta modalidade de nota" in sql
    assert "p_note.mode <> 'acoes_a_vista'" in sql
    assert "(v_header ->> 'market') is distinct from 'a_vista'" in sql
    assert "v_gross <> fiscal.note_number_field(v_summary, 'total_purchases')" in sql
    assert "from jsonb_array_elements(v_content -> 'lines')" in sql
    assert "inst.asset_category not in ('acao', 'fii', 'etf', 'bdr')" in sql


def test_migration_nao_abre_grants_de_escrita_direta(sql):
    assert "security definer" in sql
    assert "set search_path = ''" in sql
    assert "grant insert" not in sql
    assert "grant update" not in sql
    assert "grant delete" not in sql
def test_checksum_completo_da_migration_esta_aprovado_no_runner():
    checksum = hashlib.sha256(MIGRATION.read_bytes()).hexdigest()
    runner = RUNNER.read_text(encoding="utf-8")
    registro = re.search(
        r'"20261216122526"\s*:\s*"([0-9a-f]{64})"',
        runner,
    )
    assert registro is not None
    assert registro.group(1) == checksum
