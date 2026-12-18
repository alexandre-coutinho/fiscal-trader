"""Regressao local da correcao aditiva da Migration 15.

Valida parsing PostgreSQL, preservacao do SQL historico e ausencia de DML
ou recriacao de tabelas. Nenhuma conexao com Supabase e aberta.
"""

from __future__ import annotations

import hashlib
from pathlib import Path

import pytest

RAIZ = Path(__file__).resolve().parents[1]
MIGRATION = (
    RAIZ
    / "fiscal"
    / "supabase"
    / "migrations"
    / "20261218193449_fiscal_15_opening_balance_constraints_reconciliation.sql"
)
HISTORICO = (
    RAIZ
    / "fiscal"
    / "supabase"
    / "applied-migrations"
    / "20261217145956_fiscal_15_opening_balances_monthly_conferences.sql"
)
SHA256_HISTORICO = "1a4e9e14cfaeb23857d9ac6ec8470e5fea2929581b75ffcf7ae53d5bafa89756"


def _sql() -> str:
    return MIGRATION.read_text(encoding="utf-8")


def test_sql_historico_preservado_exatamente_como_aplicado() -> None:
    dados = HISTORICO.read_bytes()
    assert hashlib.sha256(dados).hexdigest() == SHA256_HISTORICO
    assert len(dados.decode("utf-8")) == 7633


def test_correcao_parseavel_e_nao_recria_tabelas() -> None:
    pglast = pytest.importorskip("pglast")
    sql = _sql()
    comandos = pglast.parse_sql(sql)
    assert comandos
    assert "create table" not in sql.lower()
    assert "drop table" not in sql.lower()
    assert "truncate " not in sql.lower()
    assert "delete from " not in sql.lower()
    assert "insert into " not in sql.lower()
    assert "update fiscal.opening_balances" not in sql.lower()
    assert "update fiscal.monthly_conferences" not in sql.lower()


def test_source_kind_alinha_banco_e_aplicacao() -> None:
    sql = _sql().lower()
    assert "drop constraint if exists opening_balances_source_kind_check" in sql
    assert "add constraint opening_balances_source_kind_check" in sql
    assert "'declaracao_irpf', 'extrato', 'relato_operador', 'outro'" in sql
    assert "validate constraint opening_balances_source_kind_check" in sql


def test_constraints_de_homologacao_sao_repostas_e_validadas() -> None:
    sql = _sql().lower()
    assert "opening_balances_homologation_object" in sql
    assert "homologation is null" in sql
    assert "jsonb_typeof(homologation) = 'object'" in sql
    assert "opening_balances_homologated_evidence" in sql
    assert """homologation @> '{"confirmacao_independencia": true}'::jsonb""" in sql
    assert "validate constraint opening_balances_homologation_object" in sql
    assert "validate constraint opening_balances_homologated_evidence" in sql
    assert "not valid" in sql


def test_trigger_valida_objeto_confirmacao_e_timestamp_conversivel() -> None:
    sql = _sql().lower()
    assert "create or replace function fiscal.guard_opening_balance_homologation()" in sql
    assert "security invoker" in sql
    assert "set search_path = ''" in sql
    assert "perform v_at::timestamptz;" in sql
    assert "using errcode = '23514'" in sql
    assert "revoke all on function fiscal.guard_opening_balance_homologation()" in sql
    assert "from public, anon, authenticated" in sql
    assert "create trigger opening_balances_homologation_guard" in sql
    assert "before insert or update on fiscal.opening_balances" in sql


def test_snapshot_historico_registra_a_divergencia_que_esta_sendo_corrigida() -> None:
    historico = HISTORICO.read_text(encoding="utf-8").lower()
    assert "'relato_operador'" not in historico
    assert "opening_balances_homologation_object" not in historico
    assert "guard_opening_balance_homologation" not in historico


def test_timezone_offset_rejeita_fuso_maior_que_14_horas():
    sql = _sql()
    assert sql.count(r"[+-](0[0-9]|1[0-3]):[0-5][0-9]|[+-]14:00") == 2
    assert "[+-](0[0-9]|1[0-4]):[0-5][0-9]" not in sql
