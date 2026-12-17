"""Validação estática das migrations do módulo fiscal (D-072).

Não substitui a execução em PostgreSQL: verifica o que pode ser provado sem
banco — cobertura de RLS, ausência de acesso anônimo, privilégios mínimos,
bucket privado, colunas monetárias e invariantes declaradas em constraint.
"""

from __future__ import annotations

import json
import re
from pathlib import Path
from urllib.parse import unquote, urlsplit

import pytest

RAIZ = Path(__file__).resolve().parents[1]
SUPABASE = RAIZ / "fiscal" / "supabase"
MIGRATIONS = sorted((SUPABASE / "migrations").glob("*.sql"))

HOSTS_LOOPBACK = {"127.0.0.1", "localhost", "::1"}
CREDENCIAIS_DUMMY = {
    "postgres",
    "postgresql",
    "test",
    "teste",
    "dummy",
    "local",
    "fixture",
    "senha",
    "password",
}

TABELAS_DO_OPERADOR = {
    "settings",
    "brokers",
    "accounts",
    "documents",
    "document_imports",
    "import_rows",
    "trades",
    "corporate_actions",
    "position_adjustments",
    "notes",
    "credit_lots",
    "credit_movements",
    "monthly_assessments",
    "darfs",
    "annual_statements",
    "audit_log",
    "position_groups",
    "note_cost_items",
    "note_cost_item_reviews",
    "note_cost_allocations",
    "note_irrf",
    "note_irrf_groups",
    "note_documents",
    "custody_transfers",
    "risk_state",
    "opening_balances",
    "monthly_conferences",
}

TABELAS_DE_REFERENCIA = {
    "asset_categories",
    "markets",
    "instruments",
    "tax_rules",
    "capacity_checks",
}


def _sql() -> str:
    assert MIGRATIONS, "nenhuma migration encontrada"
    return "\n".join(caminho.read_text(encoding="utf-8") for caminho in MIGRATIONS)


def _tabelas(sql: str) -> dict[str, str]:
    padrao = re.compile(
        r"create table if not exists fiscal\.(\w+) \((.*?)^\);", re.S | re.M
    )
    return {m.group(1): m.group(2) for m in padrao.finditer(sql)}


def _politicas(sql: str) -> list[tuple[str, str, str, str]]:
    padrao = re.compile(
        r"create policy (\w+)\s+on fiscal\.(\w+)\s+for (select|insert|update|delete)\s+to (\w+)",
        re.S,
    )
    return [(m.group(1), m.group(2), m.group(3), m.group(4)) for m in padrao.finditer(sql)]


def _grants(sql: str) -> list[dict]:
    """Extrai apenas GRANTs reais do AST, sem confundir nomes de objetos."""
    pytest.importorskip("pglast")
    from pglast import parser

    arvore = json.loads(parser.parse_sql_json(sql))
    resultado = []
    for item in arvore["stmts"]:
        grant = item["stmt"].get("GrantStmt")
        if grant and grant.get("is_grant"):
            resultado.append(grant)
    return resultado


def _papeis_do_grant(grant: dict) -> set[str]:
    papeis = set()
    for item in grant.get("grantees", []):
        spec = item.get("RoleSpec", {})
        if spec.get("roletype") == "ROLESPEC_PUBLIC":
            papeis.add("public")
        elif spec.get("rolename"):
            papeis.add(str(spec["rolename"]).lower())
    return papeis


def _uri_local_de_fixture(caminho: Path, uri: str) -> bool:
    """Aceita somente URI loopback com credencial dummy dentro de tests/."""
    if "tests" not in caminho.parts:
        return False
    try:
        partes = urlsplit(uri)
        host = (partes.hostname or "").lower()
        usuario = unquote(partes.username or "").lower()
        senha = unquote(partes.password or "").lower()
    except ValueError:
        return False
    return (
        host in HOSTS_LOOPBACK
        and usuario in CREDENCIAIS_DUMMY
        and senha in CREDENCIAIS_DUMMY
    )


def test_migrations_tem_ordem_e_nome_unicos() -> None:
    nomes = [caminho.name for caminho in MIGRATIONS]
    assert len(nomes) >= 3
    assert nomes == sorted(nomes)
    prefixos = [nome.split("_")[0] for nome in nomes]
    assert len(prefixos) == len(set(prefixos))
    assert all(re.fullmatch(r"\d{14}", prefixo) for prefixo in prefixos)


def test_migrations_parseiam_no_parser_do_postgres() -> None:
    """Sintaxe verificada pelo parser real do PostgreSQL, não por regex."""
    pglast = pytest.importorskip("pglast")
    for caminho in MIGRATIONS:
        comandos = pglast.parse_sql(caminho.read_text(encoding="utf-8"))
        assert comandos, caminho.name


def test_auditoria_nao_guarda_conteudo_fiscal() -> None:
    sql = _sql()
    assert "add column if not exists changed text[] not null default '{}'" in sql
    meta = re.search(
        r"create or replace function fiscal\.audit_meta\(data jsonb\).*?\$\$;",
        sql,
        re.S,
    )
    assert meta, "função de redação da auditoria ausente"
    corpo = meta.group(0)
    for permitido in ("'id'", "'status'", "'requires_analysis'"):
        assert permitido in corpo
    for proibido in ("notes", "divergence", "storage_path", "amount", "source_reference"):
        assert proibido not in corpo
    assert "fiscal.audit_meta(v_before)" in sql
    assert "fiscal.audit_meta(v_after)" in sql


def test_banco_fecha_as_invariantes_de_credito() -> None:
    sql = _sql()
    assert "create trigger credit_lots_insert_guard" in sql
    assert "create trigger credit_lots_update_guard" in sql
    assert "create trigger credit_movements_guard" in sql
    assert "Crédito precisa nascer pendente de conciliação." in sql
    assert "Campos de origem do crédito são imutáveis." in sql
    assert "O relato de origem não é evidência suficiente para homologar." in sql
    assert "Utilização maior que o saldo disponível." in sql
    assert "Estorno precisa referenciar utilização do mesmo crédito." in sql
    assert "Movimento já estornado." in sql
    assert "for update;" in sql
    assert "credit_movements_one_inclusion" in sql
    assert "where kind = 'inclusao'" in sql
    assert "credit_movements_one_reversal" in sql
    assert "where kind = 'estorno' and reverses_movement_id is not null" in sql


def test_migration_de_creditos_ajusta_origem_e_evidencia() -> None:
    sql = _sql()
    assert "('outro', 'Mercado não informado')" in sql
    assert "alter column origin_year drop not null" in sql
    assert "add column if not exists evidence_reference text" in sql
    assert "status <> 'homologado' or evidence_reference is not null" in sql
    assert "origin_month is null or origin_year is not null" in sql


def test_todas_as_tabelas_do_operador_e_referencia_existem() -> None:
    tabelas = _tabelas(_sql())
    esperadas = TABELAS_DO_OPERADOR | TABELAS_DE_REFERENCIA
    assert esperadas <= set(tabelas)
    assert len(tabelas) == len(esperadas)


def test_toda_tabela_tem_rls_habilitada() -> None:
    sql = _sql()
    tabelas = set(_tabelas(sql))
    habilitadas = set(re.findall(r"alter table fiscal\.(\w+) enable row level security;", sql))
    assert tabelas == habilitadas


def test_toda_tabela_tem_politica_e_nenhuma_politica_para_anon() -> None:
    sql = _sql()
    politicas = _politicas(sql)
    alvos = {alvo for _, alvo, _, _ in politicas}
    assert set(_tabelas(sql)) == alvos
    assert all(destino == "authenticated" for _, _, _, destino in politicas)
    assert "to anon" not in sql.lower()
    assert "to public" not in sql.lower()


def test_dados_do_operador_declaram_owner_id() -> None:
    tabelas = _tabelas(_sql())
    for nome in TABELAS_DO_OPERADOR:
        assert "owner_id" in tabelas[nome], nome


def test_credit_movements_e_audit_log_sao_append_only() -> None:
    sql = _sql()
    politicas = _politicas(sql)
    por_tabela = {(alvo, acao) for _, alvo, acao, _ in politicas}
    assert ("credit_movements", "insert") in por_tabela
    assert ("credit_movements", "update") not in por_tabela
    assert ("credit_movements", "delete") not in por_tabela
    assert ("audit_log", "insert") not in por_tabela
    assert ("audit_log", "update") not in por_tabela
    assert ("audit_log", "delete") not in por_tabela

    assert re.search(
        r"create trigger credit_movements_append_only\s+"
        r"before update or delete on fiscal\.credit_movements",
        sql,
    )
    assert re.search(
        r"create trigger audit_log_append_only\s+"
        r"before update or delete on fiscal\.audit_log",
        sql,
    )
    assert "execute function fiscal.reject_mutation()" in sql


def test_somente_area_de_revisao_aceita_delete() -> None:
    politicas = _politicas(_sql())
    com_delete = {alvo for _, alvo, acao, _ in politicas if acao == "delete"}
    assert com_delete == {"import_rows"}


def test_saldo_de_credito_e_derivado_dos_movimentos() -> None:
    sql = _sql()
    assert "create or replace view fiscal.credit_balances" in sql
    assert "coalesce(sum(m.delta), 0)::numeric(18,2) as balance" in sql
    assert "has_original_entry" in sql
    assert "security_invoker = true" in sql
    # Não existe coluna de saldo final editável no lote.
    lote = _tabelas(sql)["credit_lots"]
    assert "balance" not in lote.lower()
    assert "saldo" not in lote.lower()


def test_credito_nasce_pendente_e_pode_exigir_analise() -> None:
    lote = _tabelas(_sql())["credit_lots"]
    assert "default 'pendente_conciliacao'" in lote
    assert "'pendente_conciliacao', 'homologado', 'rejeitado'" in lote
    assert "requires_analysis  boolean not null default true" in lote


def test_movimento_de_credito_tem_sinal_coerente_e_estorno_rastreavel() -> None:
    movimento = _tabelas(_sql())["credit_movements"]
    assert "kind = 'utilizacao' and delta < 0" in movimento
    assert "kind in ('inclusao', 'estorno') and delta > 0" in movimento
    assert "kind <> 'estorno' or reverses_movement_id is not null" in movimento


def test_darf_pago_exige_comprovante_e_data() -> None:
    darf = _tabelas(_sql())["darfs"]
    assert "status <> 'pago' or (paid_on is not null and payment_document_id is not null)" in darf
    assert "paid_on is null or paid_on >= competence_month" in darf


def test_apuracao_homologada_exige_calculo_e_aprovacao() -> None:
    apuracao = _tabelas(_sql())["monthly_assessments"]
    assert "status <> 'homologada' or (computed_at is not null and approved_at is not null)" in apuracao
    assert "rule_set             text not null" in apuracao
    assert "inputs_hash          text not null" in apuracao


def test_regra_tributaria_exige_fonte_vigencia_e_consulta() -> None:
    regra = _tabelas(_sql())["tax_rules"]
    for campo in ("source_name", "source_url", "consulted_on", "valid_from"):
        assert re.search(rf"{campo}\s+\w+[^\n]*not null", regra), campo
    assert "source_url like 'https://%'" in regra
    assert "valid_to is null or valid_to >= valid_from" in regra


def test_documento_tem_hash_duplicidade_e_caminho_do_dono() -> None:
    documento = _tabelas(_sql())["documents"]
    assert "unique (owner_id, sha256)" in documento
    assert "sha256 ~ '^[0-9a-f]{64}$'" in documento
    assert "storage_path like owner_id::text || '/%'" in documento
    assert "byte_size between 1 and 52428800" in documento


def test_colunas_monetarias_nao_usam_ponto_flutuante() -> None:
    sql = _sql().lower()
    # Comentários podem mencionar "Supabase real"; avaliar apenas o SQL executável.
    sql_executavel = "\n".join(linha.split("--", 1)[0] for linha in sql.splitlines())
    assert "double precision" not in sql_executavel
    assert re.search(r"\bfloat\b", sql_executavel) is None
    assert re.search(r"\breal\b", sql_executavel) is None

    nomes_monetarios = re.compile(
        r"(amount|value|total|principal|fine|interest|price|cost|fees|irrf|result|"
        r"expenses|base|loss|paid|sales|delta)$"
    )
    for tabela, corpo in _tabelas(_sql()).items():
        for linha in corpo.splitlines():
            definicao = re.match(r"\s{4}(\w+)\s+(.+?),?$", linha)
            if not definicao:
                continue
            nome, tipo = definicao.group(1), definicao.group(2)
            if nomes_monetarios.search(nome):
                assert tipo.startswith("numeric("), (tabela, nome, tipo)


def test_bucket_e_privado_e_politica_usa_pasta_do_dono() -> None:
    storage = next(
        caminho for caminho in MIGRATIONS if caminho.name.endswith("_03_storage.sql")
    ).read_text(encoding="utf-8")
    bucket = re.search(
        r"insert into storage\.buckets \(id, name, public, file_size_limit, allowed_mime_types\)"
        r"\s+values \(\s*'fiscal-documents',\s*'fiscal-documents',\s*false,",
        storage,
    )
    assert bucket, "bucket precisa nascer privado"
    assert "on conflict (id) do update" in storage
    assert "set public = false" in storage

    politicas = re.findall(
        r"create policy (\w+) on storage\.objects\s+for (select|insert|delete) to authenticated",
        storage,
    )
    assert {acao for _, acao in politicas} == {"select", "insert", "delete"}
    assert storage.count("(storage.foldername(name))[1] = (select auth.uid())::text") == len(politicas)
    assert "for update to authenticated" not in storage


def test_anon_nao_recebe_privilegio_em_nenhuma_tabela() -> None:
    sql = _sql()
    assert "grant usage on schema fiscal to authenticated;" in sql
    assert "revoke all on schema fiscal from anon;" in sql
    assert "revoke all on all tables in schema fiscal from anon;" in sql

    grants = _grants(sql)
    assert grants
    papeis = {papel for grant in grants for papel in _papeis_do_grant(grant)}
    assert "anon" not in papeis
    assert "public" not in papeis
    assert "authenticated" in papeis

    objetos = {grant.get("objtype") for grant in grants}
    assert {"OBJECT_SCHEMA", "OBJECT_TABLE", "OBJECT_FUNCTION"} <= objetos
    for grant in grants:
        for privilegio in grant.get("privileges", []):
            acesso = privilegio.get("AccessPriv", {})
            assert acesso.get("priv_name"), grant


def test_scanner_de_grants_detecta_anon_e_public() -> None:
    sql = (
        "create table fiscal.exemplo (id int);"
        "grant select on fiscal.exemplo to anon;"
        "grant select (id) on fiscal.exemplo to anon;"
        "grant execute on function fiscal.exemplo() to public;"
        "grant select on fiscal.exemplo to public;"
        "grant select on fiscal.exemplo to authenticated;"
    )
    grants = _grants(sql)
    papeis = {papel for grant in grants for papel in _papeis_do_grant(grant)}
    assert {"anon", "public", "authenticated"} <= papeis
    assert any(grant.get("objtype") == "OBJECT_FUNCTION" for grant in grants)
    assert any(
        privilegio.get("AccessPriv", {}).get("cols")
        for grant in grants
        for privilegio in grant.get("privileges", [])
    )


def test_scanner_de_uri_so_aceita_fixture_loopback_dummy_em_tests() -> None:
    teste = Path("fiscal/supabase/tests/exemplo.py")
    producao = Path("fiscal/scripts/exemplo.py")
    assert _uri_local_de_fixture(
        teste, "postgresql://postgres:postgres@127.0.0.1:54322/postgres"
    )
    assert not _uri_local_de_fixture(
        teste, "postgresql://postgres:postgres@db.exemplo.supabase.co:5432/postgres"
    )
    assert not _uri_local_de_fixture(
        producao, "postgresql://postgres:postgres@127.0.0.1:54322/postgres"
    )


def test_config_local_desabilita_cadastro_publico_e_nao_tem_segredo() -> None:
    texto = (SUPABASE / "config.toml").read_text(encoding="utf-8")
    assert "enable_signup = false" in texto
    assert "enable_anonymous_sign_ins = false" in texto
    assert "service_role" not in texto
    assert "eyJ" not in texto
    assert "sb_secret" not in texto
    assert "postgresql://" not in texto


def test_nenhum_segredo_ou_documento_fiscal_no_versionado() -> None:
    for caminho in (RAIZ / "fiscal").rglob("*"):
        if "__pycache__" in caminho.parts:
            continue
        if caminho.name in {".env", ".env.local"}:
            continue
        if not caminho.is_file() or caminho.suffix.lower() in {".pdf", ".png", ".jpg", ".jpeg", ".xlsx"}:
            assert caminho.suffix.lower() not in {".pdf", ".png", ".jpg", ".jpeg", ".xlsx"}, caminho
            continue
        texto = caminho.read_text(encoding="utf-8", errors="ignore")
        assert not re.search(r"sb_secret_[A-Za-z0-9_-]+", texto), caminho
        assert "BEGIN PRIVATE KEY" not in texto, caminho
        for encontrado in re.finditer(
            r"postgres(?:ql)?://[^\s\"']*:[^\s@\"']+@[^\s\"']+", texto
        ):
            assert _uri_local_de_fixture(caminho, encontrado.group(0)), caminho


def test_arquitetura_registra_o_numero_de_tabelas_do_schema() -> None:
    arquitetura = (RAIZ / "docs" / "fiscal" / "ARQUITETURA.md").read_text(encoding="utf-8")
    total = len(_tabelas(_sql()))
    assert f"{total} tabelas" in arquitetura


@pytest.mark.parametrize(
    "nome",
    [
        "settings",
        "brokers",
        "accounts",
        "documents",
        "document_imports",
        "import_rows",
        "trades",
        "corporate_actions",
        "position_adjustments",
        "credit_lots",
        "credit_movements",
        "monthly_assessments",
        "darfs",
        "annual_statements",
        "audit_log",
        "asset_categories",
        "markets",
        "instruments",
        "tax_rules",
        "capacity_checks",
    ],
)
def test_tabela_recebe_privilegio_explicito_para_autenticado(nome: str) -> None:
    sql = _sql()
    assert re.search(rf"grant [^;]*fiscal\.{nome}\b", sql), nome

def test_saldos_consolidados_e_conferencias_mensais_tem_modelos_proprios() -> None:
    sql = _sql()
    tabelas = _tabelas(sql)
    abertura = tabelas["opening_balances"]
    mensal = tabelas["monthly_conferences"]

    for coluna in (
        "modality",
        "amount",
        "base_date",
        "origin_year",
        "tax_exercise",
        "first_usable_month",
        "status",
        "source_reference",
        "evidence_reference",
        "evidence_items",
        "observation",
        "homologation",
        "legacy_record_id",
        "source_snapshot_sha256",
    ):
        assert coluna in abertura

    assert "asset_category" not in abertura
    assert "market" not in abertura
    assert "'homologado'" in abertura
    assert "opening_balances_homologated_evidence" in abertura
    assert "confirmacao_independencia" in abertura
    assert "legacy_record_id" in abertura
    assert "unique (owner_id, base_date, modality)" in abertura

    assert "competence_month" in mensal
    assert "sem_operacoes" in mensal
    assert "'pendente'" in mensal
    assert "occurred_at" in mensal
    assert "reopened_at" in mensal
    assert "unique (owner_id, competence_month)" in mensal

    for tabela in ("opening_balances", "monthly_conferences"):
        assert f"alter table fiscal.{tabela} enable row level security" in sql
        assert f"on fiscal.{tabela} for select to authenticated" in sql
        assert f"on fiscal.{tabela} for insert to authenticated" in sql
        assert f"on fiscal.{tabela} for update to authenticated" in sql
        assert f"on fiscal.{tabela} for delete" not in sql
        assert f"touch_updated_at on fiscal.{tabela}" in sql
        assert f"after insert or update on fiscal.{tabela}" in sql

    assert "grant select, insert, update on table fiscal.opening_balances to authenticated" in sql
    assert "grant select, insert, update on table fiscal.monthly_conferences to authenticated" in sql
    assert "grant all on table fiscal.opening_balances" not in sql
    assert "grant all on table fiscal.monthly_conferences" not in sql
