"""Validação local da migration 15: saldos consolidados e conferências mensais.

Testes estáticos e de parsing PostgreSQL (pglast), sem conexão com Supabase.
"""

from __future__ import annotations

import re
from pathlib import Path

import pytest

RAIZ = Path(__file__).resolve().parents[1]
MIGRATION = (
    RAIZ
    / "fiscal"
    / "supabase"
    / "proposed-migrations"
    / "20261217120000_fiscal_15_opening_balances_monthly_conferences.sql"
)


def _sql() -> str:
    return MIGRATION.read_text(encoding="utf-8")


def _executavel(sql: str) -> str:
    return "\n".join(line.split("--", 1)[0] for line in sql.splitlines())


def _tabela(sql: str, nome: str) -> str:
    m = re.search(
        rf"create table if not exists fiscal\.{nome} \((.*?)\n\);",
        sql,
        re.S,
    )
    assert m, nome
    return m.group(1)


def test_migration_idempotente_e_parseavel() -> None:
    pglast = pytest.importorskip("pglast")
    sql = _sql()
    comandos = pglast.parse_sql(sql)
    assert comandos
    assert "create table if not exists fiscal.opening_balances" in sql
    assert "create table if not exists fiscal.monthly_conferences" in sql
    assert "create or replace function fiscal.guard_opening_balance_homologation" in sql
    for tabela in ("opening_balances", "monthly_conferences"):
        assert f"drop policy if exists {tabela}_select_own" in sql
        assert f"drop policy if exists {tabela}_insert_own" in sql
        assert f"drop policy if exists {tabela}_update_own" in sql
        assert f"drop trigger if exists {tabela}_touch_updated_at" in sql
        assert f"drop trigger if exists {tabela}_audit" in sql


def test_migration_generica_sem_dados_pessoais_ou_uuid_fixo() -> None:
    sql = _sql()
    executavel = _executavel(sql)
    assert not re.search(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}", sql, re.I)
    for proibido in ("@", "Alexandre", "3158937", "31589", "70646", "706.46"):
        assert proibido not in sql, proibido
    assert "auth.uid()" in executavel


def test_migration_nao_altera_creditos_apuracao_notas_ou_trades() -> None:
    executavel = _executavel(_sql())
    for objeto in (
        "fiscal.credit_lots",
        "fiscal.credit_movements",
        "fiscal.monthly_assessments",
        "fiscal.notes",
        "fiscal.trades",
        "fiscal.documents",
    ):
        assert f"alter table {objeto}" not in executavel.lower()
        assert f"insert into {objeto}" not in executavel.lower()
        assert f"update {objeto}" not in executavel.lower()
        assert f"delete from {objeto}" not in executavel.lower()
        assert f"drop table {objeto}" not in executavel.lower()


def test_opening_balances_tem_colunas_constraints_e_unicidade_por_owner() -> None:
    tabela = _tabela(_sql(), "opening_balances")
    assert "id                    uuid primary key default gen_random_uuid()" in tabela
    assert "owner_id              uuid not null default auth.uid()" in tabela
    assert "references auth.users(id)" in tabela
    assert "check (modality in ('day_trade', 'comum'))" in tabela
    assert "amount                numeric(18,2) not null check (amount > 0)" in tabela
    assert "base_date             date not null" in tabela
    assert "origin_year           integer not null check (origin_year between 1990 and 2100)" in tabela
    assert "first_usable_month    date not null" in tabela
    assert "check (status in ('pendente_conciliacao', 'homologado', 'rejeitado'))" in tabela
    assert "'declaracao_irpf'" in tabela and "'outro'" in tabela
    assert "check (btrim(source_reference) <> '')" in tabela
    assert "evidence_reference    text" in tabela
    assert "observation           text" in tabela
    assert "responsible           text" in tabela
    assert "homologation          jsonb" in tabela
    assert "legacy_record_id      text not null check (btrim(legacy_record_id) <> '')" in tabela
    assert "created_at            timestamptz not null default now()" in tabela
    assert "updated_at            timestamptz not null default now()" in tabela
    assert "asset_category" not in tabela
    assert "market" not in tabela
    assert "unique (owner_id, base_date, modality)" in tabela
    assert "unique (owner_id, legacy_record_id)" in tabela
    assert "date_trunc('month', first_usable_month)::date = first_usable_month" in tabela
    assert "opening_balances_homologation_object" in tabela
    assert "opening_balances_homologated_evidence" in tabela


def test_homologacao_exige_evidencia_independencia_e_timestamp_valido() -> None:
    tabela = _tabela(_sql(), "opening_balances")
    trecho = tabela[tabela.index("opening_balances_homologated_evidence"):]
    assert "status <> 'homologado'" in trecho
    assert "nullif(btrim(evidence_reference), '') is not null" in trecho
    assert "jsonb_typeof(homologation) = 'object'" in trecho
    assert "homologation -> 'confirmacao_independencia' = 'true'::jsonb" in trecho
    assert "nullif(btrim(homologation ->> 'who'), '') is not null" in trecho
    assert "nullif(btrim(homologation ->> 'at'), '') is not null" in trecho
    assert "opening_balances_homologation_object" in tabela

    sql = _sql()
    assert "if new.status = 'homologado' then" in sql
    assert "perform v_at::timestamptz;" in sql
    assert "create trigger opening_balances_homologation_guard" in sql
    assert "security invoker" in sql


def test_monthly_conferences_modela_checklist_sem_apuracao_tributaria() -> None:
    tabela = _tabela(_sql(), "monthly_conferences")
    assert re.search(r"owner_id\s+uuid not null default auth\.uid\(\)", tabela)
    assert "competence_month       date not null" in tabela
    assert "check (status in ('pendente', 'conferido', 'sem_operacoes'))" in tabela
    assert "occurred_at            timestamptz" in tabela
    assert "who                    text" in tabela
    assert "note                   text" in tabela
    assert "reopened_at            timestamptz" in tabela
    assert "source_snapshot_sha256 text" in tabela
    assert "date_trunc('month', competence_month)::date = competence_month" in tabela
    assert "monthly_conferences_completed_metadata" in tabela
    assert "status = 'pendente'" in tabela
    assert "occurred_at is not null and nullif(btrim(who), '') is not null" in tabela
    assert "unique (owner_id, competence_month)" in tabela


def test_rls_policies_e_privilegios_minimos() -> None:
    sql = _sql()
    for tabela in ("opening_balances", "monthly_conferences"):
        assert f"alter table fiscal.{tabela} enable row level security;" in sql
        for acao in ("select", "insert", "update"):
            assert (
                f"on fiscal.{tabela} for {acao} to authenticated" in sql
            ), (tabela, acao)
        assert f"on fiscal.{tabela} for delete" not in sql
        assert f"grant select, insert, update on table fiscal.{tabela} to authenticated;" in sql
        assert f"grant all on table fiscal.{tabela}" not in sql
        assert f"revoke all on table fiscal.{tabela} from public, anon;" in sql
        assert "using ((select auth.uid()) = owner_id)" in sql
        assert "with check ((select auth.uid()) = owner_id)" in sql


def test_triggers_de_atualizacao_e_auditoria_reutilizam_padroes() -> None:
    sql = _sql()
    for tabela in ("opening_balances", "monthly_conferences"):
        assert f"create trigger {tabela}_touch_updated_at" in sql
        assert f"before update on fiscal.{tabela}" in sql
        assert "execute function fiscal.touch_updated_at();" in sql
        assert f"create trigger {tabela}_audit" in sql
        assert f"after insert or update on fiscal.{tabela}" in sql
        assert "execute function fiscal.log_change();" in sql
    assert "create trigger opening_balances_homologation_guard" in sql
    assert "revoke all on function fiscal.guard_opening_balance_homologation() from public, anon, authenticated;" in sql
    # Não cria trilha paralela que grave valores financeiros em audit_log.
    assert "audit_log" not in _executavel(sql)
