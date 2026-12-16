import hashlib
import re
from pathlib import Path

import pytest


ROOT = Path(__file__).resolve().parents[1]
RUNNER = ROOT / "fiscal" / "scripts" / "apply_migrations.py"
ORIGINAL_MIGRATION = ROOT / "fiscal" / "supabase" / "migrations" / "20261212190000_fiscal_11_server_protections.sql"
MIGRATION = (
    ROOT
    / "fiscal"
    / "supabase"
    / "migrations"
    / "20261216143525_fix_pdf_server_invariants.sql"
)


@pytest.fixture(scope="module")
def sql():
    return MIGRATION.read_text(encoding="utf-8").lower()


def test_migration_tem_sql_parseavel():
    parser = pytest.importorskip("pglast").parser
    parser.parse_sql(MIGRATION.read_text(encoding="utf-8"))


def test_substitui_somente_a_funcao_de_invariantes_sem_remover_trigger(sql):
    assert "create or replace function fiscal.validate_note_server_invariants(p_note_id uuid)" in sql
    assert "drop function" not in sql
    assert "drop trigger" not in sql
    assert "drop constraint trigger" not in sql
    assert "create trigger" not in sql


def test_origem_manual_continua_exigindo_header_manual_sem_importacao(sql):
    assert "if v_note.source = 'manual' then" in sql
    assert "v_note.source_import_id is not null" in sql
    assert "(v_note.content -> 'header' ->> 'source') is distinct from 'manual'" in sql
    assert "jsonb_typeof(v_note.content -> 'header' -> 'source_import_id') is distinct from 'null'" in sql
    assert "nota v3 manual exige source=manual sem source_import_id" in sql


def test_pdf_clear_exige_source_e_ids_coincidentes(sql):
    assert "elsif v_note.source = 'pdf_import' then" in sql
    assert "v_note.source_import_id is null" in sql
    assert "(v_note.content -> 'header' ->> 'source') is distinct from 'pdf_import'" in sql
    assert "nullif(v_note.content -> 'header' ->> 'source_import_id', '')::uuid" in sql
    assert "is distinct from v_note.source_import_id" in sql


def test_pdf_clear_exige_vinculo_documental_e_importacao_do_dono(sql):
    assert "from fiscal.note_documents nd" in sql
    assert "join fiscal.document_imports di" in sql
    assert "join fiscal.documents d" in sql
    assert "join storage.objects so" in sql
    assert "nd.note_id = p_note_id" in sql
    assert "nd.owner_id = v_note.owner_id" in sql
    assert "nd.import_id = v_note.source_import_id" in sql
    assert "di.id = v_note.source_import_id" in sql
    assert "di.owner_id = v_note.owner_id" in sql


def test_pdf_clear_exige_parser_documento_storage_e_periodo_validos(sql):
    assert "di.parser = 'clear_avista_v1'" in sql
    assert "di.parser_version = '1.0.1'" in sql
    assert "di.status = 'concluida'" in sql
    assert "d.status in ('validado', 'conciliado')" in sql
    assert "d.kind = 'nota_corretagem'" in sql
    assert "so.bucket_id = 'fiscal-documents'" in sql
    assert "so.name = d.storage_path" in sql
    assert "d.storage_path like v_note.owner_id::text || '/%'" in sql
    assert "d.period_start <= v_note.trade_date" in sql
    assert "d.period_end >= v_note.trade_date" in sql


def test_qualquer_outra_origem_e_rejeitada(sql):
    assert "else\n        raise exception 'nota v3 aceita somente source manual ou pdf clear.'" in sql


def test_demais_invariantes_v3_permanecem_no_validador(sql):
    for trecho in (
        "v_total > 1000",
        "fiscal.v3_note_component_total(p_note_id)",
        "fiscal.v3_note_cost_sum_cents(p_note_id)",
        "nota v3 nao aceita custo subtotal nem hierarquia de custos",
        "v_note.mode <> 'acoes_a_vista'",
        "v_note.gross_value is null or v_note.gross_value <= 0",
        "market') is distinct from 'a_vista'",
        "tax_modality') not in ('comum', 'day_trade')",
        "modality_original",
        "v_note.irrf_section_status = 'ambiguo'",
        "net_treatment <> 'separado'",
        "inst.asset_category not in ('acao', 'fii', 'etf', 'bdr')",
        "v_note.note_lineage_id is distinct from v_note.id",
    ):
        assert trecho in sql


def test_migration_nao_altera_dados_nem_abre_grants(sql):
    assert "insert into" not in sql
    assert "update fiscal.notes" not in sql
    assert "delete from" not in sql
    assert "grant insert" not in sql
    assert "grant update" not in sql
    assert "grant delete" not in sql
    assert "security definer" in sql
    assert "set search_path = ''" in sql


def test_checksum_completo_da_migration_esta_aprovado_no_runner():
    checksum = hashlib.sha256(MIGRATION.read_bytes()).hexdigest()
    runner = RUNNER.read_text(encoding="utf-8")
    registro = re.search(
        r'"20261216143525"\s*:\s*"([0-9a-f]{64})"',
        runner,
    )
    assert registro is not None
    assert registro.group(1) == checksum
def test_unica_mudanca_na_funcao_e_a_validacao_de_origem():
    pattern = re.compile(
        r"create or replace function fiscal\.validate_note_server_invariants\(p_note_id uuid\).*?\$\$;",
        re.IGNORECASE | re.DOTALL,
    )
    current = pattern.search(MIGRATION.read_text(encoding="utf-8"))
    original = pattern.search(ORIGINAL_MIGRATION.read_text(encoding="utf-8"))
    assert current is not None
    assert original is not None

    current_sql = current.group(0)
    original_sql = original.group(0)
    current_start = current_sql.index("    if v_note.source = 'manual' then")
    current_end = current_sql.index(
        "    if (v_note.content -> 'header' ->> 'market')",
        current_start,
    )
    original_start = original_sql.index(
        "    if v_note.source <> 'manual' or v_note.source_import_id is not null then"
    )
    original_end = original_sql.index(
        "    if (v_note.content -> 'header' ->> 'market')",
        original_start,
    )
    reconstructed = (
        original_sql[:original_start]
        + current_sql[current_start:current_end]
        + original_sql[original_end:]
    )
    assert current_sql == reconstructed