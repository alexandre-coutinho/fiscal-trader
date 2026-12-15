from pathlib import Path

import pytest


RAIZ = Path(__file__).resolve().parents[1]
MIGRATION = (
    RAIZ
    / "fiscal"
    / "supabase"
    / "migrations"
    / "20261215235512_daytrade_pdf_provenance.sql"
)


def test_migration_daytrade_pdf_tem_sql_parseavel():
    parser = pytest.importorskip("pglast").parser
    parser.parse_sql(MIGRATION.read_text(encoding="utf-8"))


def test_registro_pdf_exige_usuario_arquivo_privado_hash_e_nota_correspondente():
    sql = MIGRATION.read_text(encoding="utf-8").lower()
    assert "fiscal.register_daytrade_pdf_import_v1" in sql
    assert "auth.uid()" in sql
    assert "storage.objects" in sql
    assert "bucket_id = 'fiscal-documents'" in sql
    assert "p_sha256 !~ '^[0-9a-f]{64}$'" in sql
    assert "p_byte_size not between 1 and 52428800" in sql
    assert "'daytrade_futuros_pdf_v1'" in sql
    assert "'application/pdf'" in sql
    assert "p_report ->> 'user_reviewed' is distinct from 'true'" in sql


def test_nova_rpc_pdf_registra_pdf_import_sem_mascarar_como_manual():
    sql = MIGRATION.read_text(encoding="utf-8").lower()
    assert "fiscal.create_daytrade_note_pdf" in sql
    assert "p_source_import_id uuid" in sql
    assert "set_config('fiscal.daytrade_pdf_import_id'" in sql
    assert "new.source := 'pdf_import'" in sql
    assert "new.source_import_id := v_import_id" in sql
    assert "insert into fiscal.note_documents" in sql
    assert "'pdf_import'" in sql


def test_contrato_geral_abre_excecao_apenas_para_pdf_daytrade_provado():
    sql = MIGRATION.read_text(encoding="utf-8").lower()
    assert "create or replace function fiscal.validate_note_insert_contract" in sql
    assert "p_note.source = 'manual'" in sql
    assert "p_note.source = 'pdf_import'" in sql
    assert "p_note.mode is distinct from 'day_trade_futuros'" in sql
    assert "p_note.source_import_id is distinct from v_context_import_id" in sql
    assert "di.parser = 'daytrade_futuros_pdf_v1'" in sql
    assert "di.status = 'concluida'" in sql
    assert "d.status = 'validado'" in sql
    assert "d.storage_path like p_note.owner_id::text || '/%'" in sql


def test_rpc_pdf_futuros_restringe_proprietario_conta_instrumentos_e_sem_substituicao():
    sql = MIGRATION.read_text(encoding="utf-8").lower()
    assert "p_supersedes_id is not null" in sql
    assert "p_content ->> 'schema' is distinct from 'fiscal-nota-v2'" in sql
    assert "p_content -> 'header' ->> 'mode' is distinct from 'day_trade_futuros'" in sql
    assert "fiscal.accounts" in sql
    assert "fiscal.brokers" in sql
    assert "'futuro_dolar', 'futuro_indice'" in sql
    assert "di.report ->> 'note_number' = p_content -> 'header' ->> 'note_number'" in sql
    assert "di.report ->> 'trade_date' = p_content -> 'header' ->> 'trade_date'" in sql


def test_permissoes_nao_abrem_escrita_direta_nem_publicam_rpc_para_anon():
    sql = MIGRATION.read_text(encoding="utf-8").lower()
    assert "revoke all on function fiscal.register_daytrade_pdf_import_v1" in sql
    assert "grant execute on function fiscal.register_daytrade_pdf_import_v1" in sql
    assert "revoke all on function fiscal.create_daytrade_note_pdf" in sql
    assert "grant execute on function fiscal.create_daytrade_note_pdf" in sql
    assert "from public, anon, authenticated" in sql
    assert "to authenticated" in sql
    assert "grant insert" not in sql
    assert "grant update" not in sql
    assert "grant delete" not in sql
