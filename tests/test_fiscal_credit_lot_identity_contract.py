"""Contratos-alvo para a prÃ³xima revisÃ£o dos lotes de crÃ©dito.

Estes testes descrevem o contrato P1.3 ainda nÃ£o implementado. Permanecem
strict-xfail enquanto a Migration 16 aplicada nÃ£o for substituÃ­da por uma
migration aditiva. NÃ£o conectam ao Supabase e nÃ£o executam escrita remota.
"""

from pathlib import Path

import pytest


ROOT = Path(__file__).resolve().parents[1]
MIGRATION = (
    ROOT
    / "fiscal"
    / "supabase"
    / "migrations"
    / "20261218203121_fiscal_16_credit_lot_atomic_create.sql"
)


@pytest.fixture(scope="module")
def sql() -> str:
    return MIGRATION.read_text(encoding="utf-8").lower()


@pytest.mark.xfail(strict=True, reason="Migration 16 ainda impÃµe um lote por owner/ano.")
def test_multiplos_lotes_do_mesmo_owner_e_ano_sao_permitidos(sql: str) -> None:
    assert "credit_lots_owner_origin_year_uidx" not in sql
    assert "group by owner_id, origin_year" not in sql
    assert "v_owner::text || ':year:' || p_origin_year::text" not in sql


@pytest.mark.xfail(strict=True, reason="Migration 16 ainda exige ano de origem conhecido.")
def test_ano_desconhecido_pode_ser_persistido_pendente(sql: str) -> None:
    assert "alter column origin_year set not null" not in sql
    assert "p_origin_year is null or p_origin_year not between" not in sql
    assert "p_origin_month is not null and p_origin_year is null" in sql


@pytest.mark.xfail(strict=True, reason="Fingerprint versionado ainda nÃ£o existe na Migration 16.")
def test_fingerprint_canonico_e_calculado_no_servidor(sql: str) -> None:
    assert "payload_fingerprint_version" in sql
    assert "payload_fingerprint" in sql
    assert "digest(" in sql
    assert "credit-lot-create:v1" in sql


@pytest.mark.xfail(strict=True, reason="RPC atual nÃ£o recebe documento nem item de origem.")
def test_rpc_vincula_documento_e_item_semantico(sql: str) -> None:
    rpc = sql.split("create or replace function fiscal.create_credit_lot_v1(", 1)[1]
    assert "p_source_document_id" in rpc
    assert "p_source_item_key" in rpc
    assert "source_document_id" in rpc
    assert "source_item_key" in rpc
    assert "credit_lots_owner_document_item_uidx" in sql


@pytest.mark.xfail(strict=True, reason="Replay atual compara campos selecionados, nÃ£o payload canÃ´nico.")
def test_replay_igual_retorna_lote_e_divergente_conflita_por_fingerprint(sql: str) -> None:
    assert "v_lot.payload_fingerprint_version" in sql
    assert "v_lot.payload_fingerprint" in sql
    assert "payload_fingerprint is distinct from" in sql


@pytest.mark.xfail(strict=True, reason="A RPC atual materializa ajuste negativo a partir de relato.")
def test_compensacao_alegada_nao_reduz_saldo_na_criacao_v1(sql: str) -> None:
    rpc = sql.split("create or replace function fiscal.create_credit_lot_v1(", 1)[1]
    assert "p_initial_compensated" not in rpc
    assert "initial_compensation_client_id" not in rpc
    assert "kind = 'ajuste'" not in rpc


@pytest.mark.xfail(strict=True, reason="A RPC atual aceita apenas relato_operador.")
def test_origens_documentais_sao_validadas_no_servidor(sql: str) -> None:
    rpc = sql.split("create or replace function fiscal.create_credit_lot_v1(", 1)[1]
    assert "p_source_kind not in ('declaracao_irpf', 'darf', 'extrato', 'relato_operador')" in rpc
    assert "source_document_id" in rpc
    assert "auth.uid()" in rpc


@pytest.mark.xfail(strict=True, reason="A Migration 16 nÃ£o implementa alerta semÃ¢ntico para entrada manual.")
def test_duplicidade_manual_e_alerta_nao_bloqueante(sql: str) -> None:
    assert "semantic_duplicate_warning" in sql
    assert "manual_duplicate_review" in sql
    assert "raise exception" not in sql.split("semantic_duplicate_warning", 1)[-1]


@pytest.mark.xfail(strict=True, reason="A Migration 16 nÃ£o possui testes/garantia de concorrÃªncia entre itens distintos.")
def test_chaves_de_concorrencia_nao_serializam_o_ano_inteiro(sql: str) -> None:
    assert "':client:' || p_client_id::text" in sql
    assert "':source-item:' ||" in sql
    assert "':year:' || p_origin_year::text" not in sql
