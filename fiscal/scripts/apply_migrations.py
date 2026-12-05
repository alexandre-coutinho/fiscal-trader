"""Aplica as migrations do módulo fiscal no projeto Supabase autorizado.

Uso:
    python fiscal/scripts/apply_migrations.py \
        --env fiscal/.env.local \
        --ref nvdijjpgbuzacnnjqxbo \
        --verify

O script nunca imprime a URI, a senha ou o conteúdo do arquivo de ambiente.
Ele aceita `SUPABASE_DB_URL` como URI PostgreSQL completa ou, no modo local,
como senha isolada (monta a URI direta `db.<ref>.supabase.co`).
"""

from __future__ import annotations

import argparse
import hashlib
import json
import re
import sys
from pathlib import Path

import psycopg
from pglast import parser

RAIZ = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(Path(__file__).resolve().parent))
import supabase_env as _env  # noqa: E402
MIGRATIONS = RAIZ / "fiscal" / "supabase" / "migrations"


def _validar_arquivo(caminho: Path, *, checar_git: bool = True) -> None:
    """Compatibilidade: delega ao módulo comum de credencial."""
    _env.validar_arquivo(caminho, RAIZ, checar_git=checar_git)


def _segredo(args: argparse.Namespace) -> str:
    return _env.db_url(Path(args.env), RAIZ)


def _limpar(mensagem: str, segredo: str) -> str:
    return _env.redigir(mensagem, segredo)


def _statements(texto: str) -> list[str]:
    arvore = json.loads(parser.parse_sql_json(texto))
    bruto = texto.encode("utf-8")
    resultado = []
    for item in arvore["stmts"]:
        inicio = item["stmt_location"]
        tamanho = item["stmt_len"]
        resultado.append(bruto[inicio : inicio + tamanho].decode("utf-8"))
    return resultado


def _ledger_ddl(cur: psycopg.Cursor) -> None:
    cur.execute(
        """
        create table if not exists fiscal.schema_migrations (
            version    text primary key,
            name       text not null,
            checksum   text not null,
            applied_at timestamptz not null default now()
        )
        """
    )
    cur.execute("alter table fiscal.schema_migrations enable row level security")
    cur.execute("revoke all on fiscal.schema_migrations from public")
    cur.execute("revoke all on fiscal.schema_migrations from anon")
    cur.execute("revoke all on fiscal.schema_migrations from authenticated")


def _aplicar(
    conn: psycopg.Connection, caminho: Path, *, criar_ledger: bool = False
) -> tuple[str, str, int]:
    versao = caminho.name[:14]
    checksum = hashlib.sha256(caminho.read_bytes()).hexdigest()
    texto = caminho.read_text(encoding="utf-8")
    comandos = _statements(texto)
    with conn.transaction(), conn.cursor() as cur:
        for indice, comando in enumerate(comandos, start=1):
            try:
                cur.execute(comando)
            except Exception:
                print(f"  falha em {caminho.name}, comando {indice}/{len(comandos)}", file=sys.stderr)
                raise
        if criar_ledger:
            _ledger_ddl(cur)
        cur.execute(
            "insert into fiscal.schema_migrations (version, name, checksum) values (%s, %s, %s)",
            (versao, caminho.name, checksum),
        )
    return versao, checksum, len(comandos)


def _aplicadas(conn: psycopg.Connection) -> dict[str, str]:
    with conn.cursor() as cur:
        cur.execute("select version, checksum from fiscal.schema_migrations")
        return dict(cur.fetchall())


def _verificar(conn: psycopg.Connection) -> None:
    with conn.cursor() as cur:
        cur.execute(
            """
            select count(*)
            from pg_class c
            join pg_namespace n on n.oid = c.relnamespace
            where n.nspname = 'fiscal' and c.relkind = 'r'
            """
        )
        tabelas = cur.fetchone()[0]
        cur.execute(
            """
            select count(*)
            from pg_class c
            join pg_namespace n on n.oid = c.relnamespace
            where n.nspname = 'fiscal' and c.relkind = 'r' and c.relrowsecurity
            """
        )
        com_rls = cur.fetchone()[0]
        cur.execute(
            """
            select t.tablename, count(p.policyname)
            from pg_tables t
            left join pg_policies p
                   on p.schemaname = t.schemaname and p.tablename = t.tablename
            where t.schemaname = 'fiscal'
            group by t.tablename
            order by t.tablename
            """
        )
        politicas = cur.fetchall()
        cur.execute(
            """
            select count(*)
            from information_schema.role_table_grants
            where table_schema = 'fiscal' and grantee = 'anon'
            """
        )
        grants_anon = cur.fetchone()[0]
        cur.execute(
            "select id, public, file_size_limit from storage.buckets where id = 'fiscal-documents'"
        )
        bucket = cur.fetchone()
        cur.execute(
            """
            select count(*)
            from pg_policies
            where schemaname = 'storage' and policyname like 'fiscal_documents%'
            """
        )
        politicas_storage = cur.fetchone()[0]
        cur.execute(
            """
            select indexname
            from pg_indexes
            where schemaname = 'fiscal'
              and indexname in ('credit_movements_one_inclusion', 'credit_movements_one_reversal')
            order by 1
            """
        )
        indices = [linha[0] for linha in cur.fetchall()]
        cur.execute(
            """
            select tgname
            from pg_trigger t
            join pg_class c on c.oid = t.tgrelid
            join pg_namespace n on n.oid = c.relnamespace
            where n.nspname = 'fiscal' and not t.tgisinternal
            order by 1
            """
        )
        triggers = [linha[0] for linha in cur.fetchall()]

    print("tabelas_fiscal:", tabelas)
    print("tabelas_com_rls:", com_rls)
    print("grants_anon:", grants_anon)
    print("bucket:", bucket)
    print("politicas_storage:", politicas_storage)
    print("indices_unicos:", indices)
    print("triggers:", triggers)
    sem_politica = [nome for nome, quantidade in politicas if quantidade == 0]
    print("tabelas_sem_politica:", sem_politica)


def _testes_rls(conn: psycopg.Connection) -> None:
    """Testes comportamentais em transação revertida, sem deixar dados.

    Usa SET LOCAL ROLE e claims simulados; não é um JWT emitido pelo Auth nem
    uma chamada PostgREST. Os rótulos abaixo deixam isso explícito.
    """
    print("aviso: testes de RLS simulados com SET LOCAL ROLE e request.jwt.claims; "
          "não é JWT do Auth nem PostgREST")
    usuario_a = "00000000-0000-0000-0000-00000000000a"
    usuario_b = "00000000-0000-0000-0000-00000000000b"

    def claims(cur, usuario: str) -> None:
        cur.execute("select set_config('request.jwt.claims', %s, true)", (json.dumps({"sub": usuario, "role": "authenticated"}),))

    # 1. dono enxerga o próprio dado; outro usuário não
    try:
        with conn.transaction(force_rollback=True), conn.cursor() as cur:
            cur.execute("set local role authenticated")
            claims(cur, usuario_a)
            cur.execute("insert into fiscal.brokers (name) values ('Teste RLS') returning id")
            broker_id = cur.fetchone()[0]
            cur.execute("select count(*) from fiscal.brokers where id = %s", (broker_id,))
            proprio = cur.fetchone()[0]
            claims(cur, usuario_b)
            cur.execute("select count(*) from fiscal.brokers where id = %s", (broker_id,))
            alheio = cur.fetchone()[0]
        print("rls_dono_ve_simulado:", proprio, "rls_outro_ve_simulado:", alheio)
    except Exception as erro:
        print("rls_isolamento: falhou", type(erro).__name__, _limpar(str(erro), ""))

    # 2. anon não acessa
    try:
        with conn.transaction(force_rollback=True), conn.cursor() as cur:
            cur.execute("set local role anon")
            cur.execute("select count(*) from fiscal.brokers")
            print("rls_anon_simulado: inesperado, consultou", cur.fetchone()[0])
    except Exception as erro:
        print("rls_anon_simulado: recusado", type(erro).__name__)

    # 3. invariantes de crédito
    try:
        with conn.transaction(force_rollback=True), conn.cursor() as cur:
            cur.execute("set local role authenticated")
            claims(cur, usuario_a)
            cur.execute(
                """
                insert into fiscal.credit_lots
                    (kind, modality, asset_category, market, origin_year,
                     original_amount, source_kind, source_reference)
                values ('prejuizo', 'day_trade', 'futuro_indice', 'futuro', 2019,
                        100.00, 'relato_operador', 'teste')
                returning id
                """
            )
            credito = cur.fetchone()[0]
            cur.execute(
                """
                insert into fiscal.credit_movements
                    (credit_id, kind, delta, occurred_on, reason)
                values (%s, 'inclusao', 100.00, current_date, 'inclusao de teste')
                """,
                (credito,),
            )
            try:
                cur.execute(
                    """
                    insert into fiscal.credit_movements
                        (credit_id, kind, delta, occurred_on, reason)
                    values (%s, 'utilizacao', -10.00, current_date, 'uso antes de homologar')
                    """,
                    (credito,),
                )
                print("trigger_utilizacao_pendente_simulado: inesperado, aceitou")
            except psycopg.Error as erro:
                print("trigger_utilizacao_pendente_simulado: recusado", erro.sqlstate)
        # transação será revertida; o erro aborta o bloco, então refazemos o teste
    except Exception:
        pass

    # 3b. homologação e uso dentro do saldo
    try:
        with conn.transaction(force_rollback=True), conn.cursor() as cur:
            cur.execute("set local role authenticated")
            claims(cur, usuario_a)
            cur.execute(
                """
                insert into fiscal.credit_lots
                    (kind, modality, asset_category, market, origin_year,
                     original_amount, source_kind, source_reference)
                values ('prejuizo', 'day_trade', 'futuro_indice', 'futuro', 2019,
                        100.00, 'relato_operador', 'teste')
                returning id
                """
            )
            credito = cur.fetchone()[0]
            cur.execute(
                """
                insert into fiscal.credit_movements
                    (credit_id, kind, delta, occurred_on, reason)
                values (%s, 'inclusao', 100.00, current_date, 'inclusao de teste')
                """,
                (credito,),
            )
            cur.execute(
                """
                update fiscal.credit_lots
                set status = 'homologado', requires_analysis = false,
                    evidence_reference = 'documento de teste'
                where id = %s
                """,
                (credito,),
            )
            cur.execute(
                """
                insert into fiscal.credit_movements
                    (credit_id, kind, delta, occurred_on, reason)
                values (%s, 'utilizacao', -10.00, current_date, 'uso de teste')
                returning id
                """,
                (credito,),
            )
            utilizacao = cur.fetchone()[0]
            cur.execute(
                """
                insert into fiscal.credit_movements
                    (credit_id, kind, delta, occurred_on, reason, reverses_movement_id)
                values (%s, 'estorno', 10.00, current_date, 'estorno de teste', %s)
                """,
                (credito, utilizacao),
            )
            cur.execute(
                """
                select before ? 'original_amount', after ? 'original_amount'
                from fiscal.audit_log
                where entity = 'credit_lots' and entity_id = %s
                order by id desc limit 1
                """,
                (credito,),
            )
            antes_tem_valor, depois_tem_valor = cur.fetchone()
            print("credito_fluxo_simulado: ok")
            print("auditoria_guarda_valor_simulado:", bool(antes_tem_valor or depois_tem_valor))
    except Exception as erro:
        print("credito_fluxo: falhou", type(erro).__name__, _limpar(str(erro), ""))


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--env", default=str(RAIZ / "fiscal" / ".env.local"))
    ap.add_argument("--ref", required=True)
    ap.add_argument("--verify", action="store_true")
    args = ap.parse_args()

    segredo = _segredo(args)
    conexao = _env.parametros(segredo, args.ref)

    try:
        with psycopg.connect(**conexao) as conn:
            with conn.cursor() as cur:
                cur.execute("select current_database(), current_user, current_setting('server_version')")
                banco, usuario, versao_pg = cur.fetchone()
                print("conexao: ok", banco, usuario, "pg", versao_pg)
            arquivos = sorted(MIGRATIONS.glob("*.sql"))
            if not arquivos:
                raise SystemExit("Nenhuma migration encontrada.")
            with conn.transaction(), conn.cursor() as cur:
                cur.execute("select to_regclass('fiscal.schema_migrations')")
                tem_ledger = cur.fetchone()[0] is not None
            if not tem_ledger:
                primeira = arquivos[0]
                versao, checksum, comandos = _aplicar(conn, primeira, criar_ledger=True)
                print("aplicada:", versao, comandos, "comandos", checksum[:12])

            aplicadas = _aplicadas(conn)
            for caminho in arquivos:
                versao = caminho.name[:14]
                checksum = hashlib.sha256(caminho.read_bytes()).hexdigest()
                if versao in aplicadas:
                    if aplicadas[versao] != checksum:
                        raise SystemExit(f"Checksum divergente para {versao}; interrompendo.")
                    print("ignorada:", versao, "já aplicada")
                    continue
                versao, checksum, comandos = _aplicar(conn, caminho)
                print("aplicada:", versao, comandos, "comandos", checksum[:12])

            if args.verify:
                _verificar(conn)
                _testes_rls(conn)
    except SystemExit:
        raise
    except Exception as erro:
        print("falhou:", type(erro).__name__, _limpar(str(erro), segredo), file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
