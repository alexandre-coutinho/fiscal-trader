"""Coleta e compara o estado do schema `fiscal` para backup e restauração.

As mesmas consultas são usadas na origem (backup) e no destino (restauração),
para que a comparação seja simétrica. Nenhuma delas altera dados.
"""

from __future__ import annotations

import hashlib
from pathlib import Path

import psycopg

CONSULTAS: dict[str, str] = {
    "tabelas": "select count(*) from information_schema.tables where table_schema='fiscal' and table_type='BASE TABLE'",
    "views": "select count(*) from information_schema.views where table_schema='fiscal'",
    "rls_habilitado": (
        "select count(*) from pg_class c join pg_namespace n on n.oid=c.relnamespace "
        "where n.nspname='fiscal' and c.relkind='r' and c.relrowsecurity"
    ),
    "politicas": "select count(*) from pg_policies where schemaname='fiscal'",
    "triggers": (
        "select count(*) from pg_trigger t join pg_class c on c.oid=t.tgrelid "
        "join pg_namespace n on n.oid=c.relnamespace "
        "where n.nspname='fiscal' and not t.tgisinternal"
    ),
    "politicas_storage": "select count(*) from pg_policies where schemaname='storage'",
    "usuarios_auth": "select count(*) from auth.users",
    "identidades_auth": "select count(*) from auth.identities",
    "objetos_storage": "select count(*) from storage.objects",
    "migrations": "select count(*) from fiscal.schema_migrations",
}

# Tabelas cuja contagem entra no manifesto. Tabelas ausentes valem zero.
TABELAS = [
    "asset_categories",
    "markets",
    "instruments",
    "tax_rules",
    "capacity_checks",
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
    "schema_migrations",
]


def coletar(conn: psycopg.Connection) -> dict[str, object]:
    """Devolve contagens estruturais, linhas por tabela e o ledger de migrations."""
    resultado: dict[str, object] = {}
    with conn.cursor() as cur:
        for nome, sql in CONSULTAS.items():
            if nome in {"usuarios_auth", "identidades_auth", "objetos_storage", "politicas_storage"}:
                continue  # serviços do Supabase não fazem parte do dump `fiscal`.
            cur.execute(sql)
            resultado[nome] = cur.fetchone()[0]
        linhas: dict[str, int] = {}
        for tabela in TABELAS:
            cur.execute(f"select count(*) from fiscal.{tabela}")
            linhas[tabela] = cur.fetchone()[0]
        resultado["linhas"] = linhas
        cur.execute("select version, name, checksum from fiscal.schema_migrations order by version")
        resultado["migrations"] = [
            {"version": versao, "name": nome, "checksum": checksum}
            for versao, nome, checksum in cur.fetchall()
        ]
        cur.execute("select current_database(), current_setting('server_version')")
        banco, versao_pg = cur.fetchone()
        resultado["banco"] = banco
        resultado["postgres"] = versao_pg
    return resultado


def checksums_locais(diretorio: Path) -> dict[str, str]:
    """SHA-256 de cada arquivo de migration, indexado pela versão."""
    resultado: dict[str, str] = {}
    for arquivo in sorted(diretorio.glob("*.sql")):
        versao = arquivo.name.split("_", 1)[0]
        resultado[versao] = hashlib.sha256(arquivo.read_bytes()).hexdigest()
    return resultado


def conferir(manifesto: dict, atual: dict, locais: dict[str, str]) -> list[str]:
    """Compara o manifesto com o banco restaurado; devolve divergências legíveis."""
    problemas: list[str] = []
    for chave in ("tabelas", "views", "rls_habilitado", "politicas", "triggers", "migrations"):
        esperado = manifesto.get("contagens", {}).get(chave)
        if esperado is not None and esperado != atual.get(chave):
            problemas.append(f"{chave}: manifesto={esperado} destino={atual.get(chave)}")
    for tabela, esperado in manifesto.get("linhas", {}).items():
        obtido = atual.get("linhas", {}).get(tabela)
        if esperado != obtido:
            problemas.append(f"linhas.{tabela}: manifesto={esperado} destino={obtido}")
    remoto = {item["version"]: item["checksum"] for item in manifesto.get("migrations", [])}
    destino = {item["version"]: item["checksum"] for item in atual.get("migrations", [])}
    for versao in sorted(set(remoto) | set(destino)):
        if remoto.get(versao) != destino.get(versao):
            problemas.append(f"migration {versao}: checksum diverge entre manifesto e destino")
        if locais.get(versao) != destino.get(versao):
            problemas.append(f"migration {versao}: checksum diverge do arquivo local")
    return problemas
