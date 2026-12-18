"""Runner controlado das migrations fiscais (Fase A2.12).

Modos (sempre explícitos; não há aplicação implícita):

    # simulação de uma única migration, sem DDL e sem escrita no ledger
    python fiscal/scripts/apply_migrations.py \\
        --env fiscal/.env.local --ref nvdijjpgbuzacnnjqxbo \\
        --only 20261207180000 --checksum <sha256-completo> \\
        --region sa-east-1 --dry-run

    # aplicação real de uma única migration
    python fiscal/scripts/apply_migrations.py \\
        --env fiscal/.env.local --ref nvdijjpgbuzacnnjqxbo \\
        --only 20261207180000 --checksum <sha256-completo> \\
        --region sa-east-1 --confirm-target nvdijjpgbuzacnnjqxbo@sa-east-1 \\
        --apply

    # verificação read-only da Migration 08 já aplicada
    python fiscal/scripts/apply_migrations.py \\
        --env fiscal/.env.local --ref nvdijjpgbuzacnnjqxbo \\
        --region sa-east-1 --verify

    # lote explícito (transações independentes por migration)
    python fiscal/scripts/apply_migrations.py \\
        --env fiscal/.env.local --ref nvdijjpgbuzacnnjqxbo \\
        --all-pending --region sa-east-1 \\
        --confirm-target nvdijjpgbuzacnnjqxbo@sa-east-1 --apply

Garantias:

* O arquivo de cada migration é lido em bytes uma única vez; o SHA-256 e o
  SQL executado derivam exatamente desses bytes (sem reabrir o arquivo).
* O checksum completo (64 hex) é obrigatório em ``--only`` e precisa bater
  com o registro aprovado em ``CHECKSUMS_APROVADOS``.
* O ledger ``fiscal.schema_migrations`` é reconciliado antes de qualquer DDL.
  Ledger ausente ou vazio falha fechado; o runner não recria o ledger nem
  reaplica migrations antigas.
* Um advisory lock exclusivo do Fiscal Trader é adquirido antes da
  reconciliação final e liberado em ``finally``; o fechamento da conexão é a
  proteção final.
* ``--only`` executa DDL, INSERT no ledger e verificação da 08 na mesma
  transação. ``--all-pending`` usa uma transação independente por migration:
  se uma falhar, as anteriores já commitadas permanecem e a execução para.
  Essa semântica é intencional e não há rollback do lote inteiro.
* ``SystemExit`` só acontece antes de abrir transação (argparse/credencial).
  Dentro das transações usamos ``RunnerError`` (Exception), que provoca
  rollback pelo context manager do psycopg.

Esta implementação foi preparada sem executar conexões nesta fase; os testes
são unitários, com conexões/cursors falsos. O runner só abre conexão quando
invocado explicitamente por um operador no futuro.
"""

import argparse
import hashlib
import json
import re
import sys
from dataclasses import dataclass
from pathlib import Path
from typing import Callable, Sequence

import psycopg
from pglast import parser

RAIZ = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(Path(__file__).resolve().parent))
import supabase_env as _env  # noqa: E402

MIGRATIONS = RAIZ / "fiscal" / "supabase" / "migrations"

PROJETO_REF = "nvdijjpgbuzacnnjqxbo"
REGIAO = "sa-east-1"
VERSAO_08 = "20261207180000"

# Checksums aprovados antes da aplicação. Uma migration nova só pode ser
# aplicada depois de o hash completo ser registrado aqui e revisado.
CHECKSUMS_APROVADOS: dict[str, str] = {
    "20261120120000": "2a1d07576a22b8f1b57dbac31459f7fc44ea3485b7b44f031d068ea3e0b094e8",
    "20261120120100": "0565b1a2d5fc0a47a0eff603fcb9aef68352feae50a0de1f774906d3d8958287",
    "20261120120200": "fd610dd4a9f4056d93bad6b5ebb335b81974f45c11f83e14a65b1bf0f7736d54",
    "20261120120300": "523d62a3f9d4dcbc5413ae4fd69959b0c6c14aed5edc59ac98f5d23953efd763",
    "20261120120400": "cc2209f9120feca6857a138466c2aee4f00491732244338fb3aee260eafa0759",
    "20261204150000": "f4dcae69531042ffb203c7888433506d73d629071c6089d49359f70f21f0f538",
    "20261204170000": "25c6635ba6d5d00ac36f7bd4de651c17026c0a38c3b7c873614cac73c8444a49",
    "20261207180000": "94543f919517e28c83d753e5663f40742525311de3bacf5a9059726cb01afd19",
    "20261210120000": "ae97d71bfc7c5fc5a2a6b048b767986029a2cfeb39f08e516b52ee4e515dc03c",
    "20261210130000": "f1d9e280862e24924a6eb8588450c403276e5676847be1eecdd385c79f29f5b4",
    "20261212190000": "112dfcf7df30f200a07b36b147b02ce5fab52999796169edf07cd1e4def2ed25",
    "20261212200000": "fa1f5f9a5b42b6d7efed43066c7a4822e8e49e5f0566344ea2d4f4a5cf7c035e",
    # Migration 13: o SQL aplicado coincide com o statement do ledger Supabase;
    # este SHA-256 cobre o arquivo versionado, inclusive o LF final.
    "20261215194402": "cf7b72013b02c300a8534b2005ffafb3d77bf8e3ba4a2f22e81f4820836b3c3f",
    "20261215195000": "62f43dbd55db93a94ad1b2d9b1c951b3922cf9a85957b467f7d1838e2565679b",
    "20261215235512": "8fc11a0d9d26de6afda4ee327a13beaab2c2a48624771cf5e3bf10236ffa97e3",
    "20261216091619": "e86be62ccd067a4f20d620ea63a04651e7a3ae2388b62c4bbd02198d0b3cd893",
    "20261216122526": "537b60280d395d40a97d8e94709e5dd1680f5197e8d1f8d4157089a586072690",
    "20261216143525": "f362c6973129f8b796d71c06ba554cf0df6e13c08532f8436bb77afa5fa9e2c4",
    "20261216211408": "7708cf1d6a9740e373f7f4c93224adc120bea1dd6058f557b8d7713f74737c0f",
    # Migration 15: registro exato da variante realmente aplicada no Supabase.
    "20261217145956": "1a4e9e14cfaeb23857d9ac6ec8470e5fea2929581b75ffcf7ae53d5bafa89756",
    "20261218193449": "5526f317252dadbee917f732afe9b2e2a85a3906e018b36787538fe886c80caa",
    "20261218203121": "95cb107d3e8b5a2e7d4cde754cdc3a97ef270b2330dcf92d92ae298b1c2401ca",
}

# Chave estável e exclusiva do runner Fiscal Trader. O par (classe, objeto)
# não colide com locks de aplicação Fiscal Trader (que não usa advisory lock).
ADVISORY_LOCK = (0x4654, 212)  # "FT", A2.12

TLS_SEGUROS = frozenset({"require", "verify-ca", "verify-full"})
PADRAO_MIGRATION = re.compile(r"^(?P<versao>\d{14})_(?P<nome>[a-z0-9_]+)\.sql$")
PADRAO_CHECKSUM = re.compile(r"^[0-9a-fA-F]{64}$")
PADRAO_VERSAO = re.compile(r"^\d{14}$")
PADRAO_HOST_POOLER = re.compile(
    r"^aws-[0-9]+-(?P<regiao>[a-z0-9-]+)\.pooler\.supabase\.com$"
)


class RunnerError(Exception):
    """Erro operacional controlado do runner (sempre sanitizado ao imprimir)."""


class VerificacaoError(RunnerError):
    """Falha nas assertions pós-aplicação da Migration 08."""


@dataclass(frozen=True)
class Migration:
    versao: str
    nome: str
    caminho: Path
    dados: bytes
    checksum: str
    sql: str


@dataclass(frozen=True)
class LedgerRow:
    versao: str
    nome: str
    checksum: str


@dataclass(frozen=True)
class Plano:
    migrations: tuple[Migration, ...]
    ledger: tuple[LedgerRow, ...]
    modo: str


@dataclass(frozen=True)
class Destino:
    host: str
    porta: str
    ref: str
    regiao: str
    pooler: bool
    regiao_verificada: bool

    def descricao(self) -> str:
        origem = "pooler" if self.pooler else "host direto"
        if self.regiao_verificada:
            regiao = f"{self.regiao} (comprovada pelo hostname do pooler)"
        else:
            regiao = (
                f"{self.regiao} (confirmada pelo operador; "
                "host direto nao comprova regiao)"
            )
        return f"{self.host}:{self.porta} ref={self.ref} regiao={regiao} via={origem}"


def _validar_arquivo(caminho: Path, *, checar_git: bool = True) -> None:
    """Compatibilidade: delega ao módulo comum de credencial."""
    _env.validar_arquivo(caminho, RAIZ, checar_git=checar_git)


def _segredo(args: argparse.Namespace) -> str:
    return _env.db_url(Path(args.env), RAIZ)


def _limpar(mensagem: str, segredo: str) -> str:
    return _env.redigir(mensagem, segredo)


def calcular_sha256(dados: bytes) -> str:
    return hashlib.sha256(dados).hexdigest()


def normalizar_checksum(valor: str | None) -> str:
    """Exige SHA-256 completo (64 hex); nunca aceita prefixo de 12 caracteres."""
    if valor is None or not valor.strip():
        raise RunnerError("checksum SHA-256 completo e obrigatorio para --only.")
    texto = valor.strip()
    if not PADRAO_CHECKSUM.fullmatch(texto):
        raise RunnerError(
            "checksum SHA-256 malformado; informe exatamente 64 caracteres hexadecimais."
        )
    return texto.lower()


def descobrir_migrations(diretorio: Path = MIGRATIONS) -> list[Migration]:
    """Descobre migrations, valida nomes/duplicidade e lê cada arquivo uma vez."""
    if not diretorio.is_dir():
        raise RunnerError(f"diretorio de migrations inexistente: {diretorio}")
    caminhos = sorted(diretorio.glob("*.sql"))
    if not caminhos:
        raise RunnerError("nenhuma migration encontrada no diretorio.")

    vistos: dict[str, Path] = {}
    migrations: list[Migration] = []
    for caminho in caminhos:
        encontrado = PADRAO_MIGRATION.fullmatch(caminho.name)
        if not encontrado:
            raise RunnerError(f"nome de migration invalido: {caminho.name}")
        versao = encontrado.group("versao")
        if versao in vistos:
            raise RunnerError(
                f"prefixo de versao duplicado: {versao} "
                f"({vistos[versao].name} e {caminho.name})."
            )
        vistos[versao] = caminho
        try:
            dados = caminho.read_bytes()
        except OSError as erro:
            raise RunnerError(
                f"falha ao ler {caminho.name}: {type(erro).__name__}"
            ) from None
        try:
            sql = dados.decode("utf-8")
        except UnicodeDecodeError:
            raise RunnerError(f"migration nao esta em UTF-8 valido: {caminho.name}") from None
        migrations.append(
            Migration(
                versao=versao,
                nome=caminho.name,
                caminho=caminho,
                dados=dados,
                checksum=calcular_sha256(dados),
                sql=sql,
            )
        )
    migrations.sort(key=lambda item: item.versao)
    return migrations


def validar_linhas_ledger(
    linhas: Sequence[LedgerRow], migrations: Sequence[Migration]
) -> None:
    """Confere formato, duplicidade e correspondencia integral com os arquivos."""
    por_versao = {m.versao: m for m in migrations}
    vistos: set[str] = set()
    for linha in linhas:
        if not isinstance(linha, LedgerRow):
            raise RunnerError("linha do ledger em formato inesperado.")
        if not PADRAO_VERSAO.fullmatch(str(linha.versao)):
            raise RunnerError(f"versao invalida no ledger: {linha.versao!r}")
        if linha.versao in vistos:
            raise RunnerError(f"versao duplicada no ledger: {linha.versao}")
        vistos.add(linha.versao)
        if not PADRAO_CHECKSUM.fullmatch(str(linha.checksum)):
            raise RunnerError(
                f"checksum do ledger malformado para a versao {linha.versao}."
            )
        arquivo = por_versao.get(linha.versao)
        if arquivo is None:
            raise RunnerError(
                f"ledger contem versao sem arquivo correspondente: {linha.versao}"
            )
        if linha.nome != arquivo.nome:
            raise RunnerError(
                f"nome divergente no ledger para {linha.versao}: "
                f"{linha.nome!r} != {arquivo.nome!r}"
            )
        if linha.checksum.lower() != arquivo.checksum:
            raise RunnerError(
                f"checksum divergente no ledger para {linha.versao}: "
                f"{linha.checksum} != {arquivo.checksum}"
            )


def selecionar_plano(
    migrations: Sequence[Migration],
    linhas: Sequence[LedgerRow],
    *,
    only: str | None,
    all_pending: bool,
) -> Plano:
    """Seleciona uma única migration ou o lote pendente, sempre fail closed."""
    validar_linhas_ledger(linhas, migrations)
    if not linhas:
        raise RunnerError(
            "ledger fiscal.schema_migrations ausente ou vazio; "
            "o runner nao recria o ledger e falha fechado."
        )
    aplicadas = {linha.versao for linha in linhas}
    por_versao = {m.versao: m for m in migrations}

    if only is not None:
        if not PADRAO_VERSAO.fullmatch(only):
            raise RunnerError("--only exige uma versao de 14 digitos.")
        alvo = por_versao.get(only)
        if alvo is None:
            raise RunnerError(f"migration inexistente: {only}")
        if only in aplicadas:
            raise RunnerError(f"migration ja aplicada: {only}")
        for migration in migrations:
            if migration.versao < only and migration.versao not in aplicadas:
                raise RunnerError(
                    f"migration anterior pendente: {migration.versao}; "
                    f"nao e permitido aplicar {only}."
                )
            if migration.versao > only and migration.versao in aplicadas:
                raise RunnerError(
                    f"migration posterior ja aplicada: {migration.versao}; "
                    f"nao e permitido aplicar {only}."
                )
        return Plano((alvo,), tuple(linhas), "only")

    if all_pending:
        pendentes: list[Migration] = []
        viu_pendente = False
        for migration in migrations:
            if migration.versao in aplicadas:
                if viu_pendente:
                    raise RunnerError(
                        "ledger possui migration aplicada depois de uma pendente: "
                        f"{migration.versao}; lote ambiguo recusado."
                    )
            else:
                viu_pendente = True
                pendentes.append(migration)
        if not pendentes:
            raise RunnerError("nenhuma migration pendente para --all-pending.")
        return Plano(tuple(pendentes), tuple(linhas), "all-pending")

    raise RunnerError("selecione --only VERSION ou --all-pending explicitamente.")


def validar_checksum_aprovado(migration: Migration, informado: str | None) -> str:
    """Valida o SHA-256 informado e o registro aprovado em codigo."""
    checksum = normalizar_checksum(informado)
    if checksum != migration.checksum:
        raise RunnerError(
            f"checksum divergente para {migration.versao}: "
            f"informado={checksum} calculado={migration.checksum}"
        )
    aprovado = CHECKSUMS_APROVADOS.get(migration.versao)
    if aprovado is None:
        raise RunnerError(
            f"sem checksum aprovado registrado para a versao {migration.versao}."
        )
    if aprovado.lower() != migration.checksum:
        raise RunnerError(
            f"arquivo diverge do checksum aprovado para {migration.versao}: "
            f"aprovado={aprovado.lower()} calculado={migration.checksum}"
        )
    return migration.checksum


def validar_aprovados_registrados(migrations: Sequence[Migration]) -> None:
    for migration in migrations:
        aprovado = CHECKSUMS_APROVADOS.get(migration.versao)
        if aprovado is None:
            raise RunnerError(
                f"sem checksum aprovado registrado para a versao {migration.versao}."
            )
        if aprovado.lower() != migration.checksum:
            raise RunnerError(
                f"arquivo diverge do checksum aprovado para {migration.versao}: "
                f"aprovado={aprovado.lower()} calculado={migration.checksum}"
            )


def validar_conjunto_aprovado(
    migrations: Sequence[Migration], limite: str
) -> None:
    """Recusa sumico de migration aprovada anterior ao limite autorizado."""
    presentes = {migration.versao for migration in migrations}
    for versao in sorted(CHECKSUMS_APROVADOS):
        if versao <= limite and versao not in presentes:
            raise RunnerError(
                f"migration aprovada ausente do diretorio: {versao}; "
                f"nao e permitido aplicar {limite}."
            )


def validar_destino(
    parametros: dict[str, str], ref: str, regiao: str | None
) -> Destino:
    """Valida ref, host Supabase, TLS e a confirmacao humana de regiao."""
    if ref != PROJETO_REF:
        raise RunnerError(
            f"--ref diverge do projeto esperado ({PROJETO_REF})."
        )
    if not regiao or not regiao.strip():
        raise RunnerError(
            f"--region e obrigatorio e deve confirmar explicitamente {REGIAO}."
        )
    if regiao.strip() != REGIAO:
        raise RunnerError(f"--region deve ser exatamente {REGIAO}.")
    if not isinstance(parametros, dict):
        raise RunnerError("parametros de conexao em formato inesperado.")

    host = str(parametros.get("host") or "").strip().lower()
    porta = str(parametros.get("port") or "5432").strip()
    usuario = str(parametros.get("user") or "").strip()
    sslmode = str(parametros.get("sslmode") or "").strip().lower()
    dbname = str(parametros.get("dbname") or "postgres").strip()

    if dbname != "postgres":
        raise RunnerError("dbname da conexao deve ser exatamente postgres.")
    if sslmode not in TLS_SEGUROS:
        raise RunnerError(
            "conexao TLS obrigatoria: sslmode ausente ou inseguro "
            "(aceitos: require, verify-ca, verify-full)."
        )

    direto = f"db.{PROJETO_REF}.supabase.co"
    if host == direto:
        if porta != "5432":
            raise RunnerError("host direto Supabase exige porta 5432.")
        if usuario != "postgres":
            raise RunnerError("host direto Supabase exige usuario postgres.")
        return Destino(
            host=host,
            porta=porta,
            ref=PROJETO_REF,
            regiao=REGIAO,
            pooler=False,
            regiao_verificada=False,
        )

    pooler = PADRAO_HOST_POOLER.fullmatch(host)
    if not pooler:
        raise RunnerError(
            "hostname de conexao nao e um endpoint Supabase permitido "
            "(db.<ref>.supabase.co ou aws-N-<regiao>.pooler.supabase.com)."
        )
    regiao_host = pooler.group("regiao")
    if regiao_host != REGIAO:
        raise RunnerError(
            f"regiao do pooler ({regiao_host}) diverge de {REGIAO}."
        )
    if porta != "5432":
        raise RunnerError(
            "pooler exige porta 5432 (session mode); a porta 6543 "
            "(transaction mode) nao garante advisory lock de sessao."
        )
    usuario_pooler = re.fullmatch(
        rf"(?P<papel>[a-z0-9_]+)\.(?P<ref>{re.escape(PROJETO_REF)})", usuario
    )
    if usuario_pooler is None:
        raise RunnerError(
            "username do pooler precisa ser <papel>.<project-ref> esperado."
        )
    return Destino(
        host=host,
        porta=porta,
        ref=PROJETO_REF,
        regiao=REGIAO,
        pooler=True,
        regiao_verificada=True,
    )


def _statements(texto: str, dados: bytes | None = None) -> list[str]:
    arvore = json.loads(parser.parse_sql_json(texto))
    bruto = dados if dados is not None else texto.encode("utf-8")
    resultado = []
    for item in arvore["stmts"]:
        inicio = int(item.get("stmt_location", 0))
        tamanho = int(item["stmt_len"])
        resultado.append(bruto[inicio : inicio + tamanho].decode("utf-8"))
    return resultado


def _sql_da_migration(migration: Migration) -> str:
    """Decodifica os bytes retidos e recusa SQL que nao derive deles."""
    sql = migration.dados.decode("utf-8")
    if sql != migration.sql:
        raise RunnerError(
            f"SQL em memoria diverge dos bytes de {migration.nome}."
        )
    return sql


def _executar_migracao(cur: psycopg.Cursor, migration: Migration) -> int:
    """Executa exatamente os bytes carregados uma unica vez na descoberta."""
    if calcular_sha256(migration.dados) != migration.checksum:
        raise RunnerError(
            f"bytes em memoria divergem do checksum de {migration.nome}."
        )
    try:
        comandos = _statements(_sql_da_migration(migration), migration.dados)
    except RunnerError:
        raise
    except Exception as erro:
        raise RunnerError(
            f"falha ao interpretar {migration.nome}: {type(erro).__name__}"
        ) from None
    if not comandos:
        raise RunnerError(f"migration sem comandos SQL: {migration.nome}")
    for indice, comando in enumerate(comandos, start=1):
        try:
            cur.execute(comando)
        except Exception:
            print(
                f"  falha em {migration.nome}, comando {indice}/{len(comandos)}",
                file=sys.stderr,
            )
            raise
    return len(comandos)


def _ler_ledger(cur: psycopg.Cursor) -> list[LedgerRow]:
    cur.execute(
        """
        /* a212:ledger_linhas */
        select version, name, checksum
        from fiscal.schema_migrations
        order by version
        """
    )
    linhas = cur.fetchall() or []
    resultado: list[LedgerRow] = []
    for linha in linhas:
        if len(linha) != 3:
            raise RunnerError("linha do ledger em formato inesperado.")
        resultado.append(LedgerRow(str(linha[0]), str(linha[1]), str(linha[2])))
    return resultado


def _validar_esquema_ledger(cur: psycopg.Cursor) -> None:
    """Confere que fiscal.schema_migrations existe com colunas e PK esperadas."""
    cur.execute(
        """
        /* a212:ledger_tipo */
        select c.relkind, c.relrowsecurity
        from pg_class c
        join pg_namespace n on n.oid = c.relnamespace
        where n.nspname = 'fiscal' and c.relname = 'schema_migrations'
        """
    )
    linha = cur.fetchone()
    if linha is None:
        raise RunnerError(
            "ledger fiscal.schema_migrations ausente; o runner nao recria o ledger."
        )
    if str(linha[0]) not in {"r", "p"}:
        raise RunnerError("fiscal.schema_migrations nao e uma tabela regular.")
    if not bool(linha[1]):
        raise RunnerError(
            "RLS nao esta habilitado em fiscal.schema_migrations; recusando."
        )

    cur.execute(
        """
        /* a212:ledger_colunas */
        select column_name, data_type, is_nullable
        from information_schema.columns
        where table_schema = 'fiscal' and table_name = 'schema_migrations'
        """
    )
    colunas = {str(nome): (str(tipo), str(nulo)) for nome, tipo, nulo in cur.fetchall()}
    esperadas = {
        "version": ("text", "NO"),
        "name": ("text", "NO"),
        "checksum": ("text", "NO"),
        "applied_at": ("timestamp with time zone", "NO"),
    }
    for nome, (tipo, nulo) in esperadas.items():
        if nome not in colunas:
            raise RunnerError(f"coluna obrigatoria ausente no ledger: {nome}")
        tipo_atual, nulo_atual = colunas[nome]
        tipos_aceitos = {tipo}
        if tipo == "text":
            tipos_aceitos.add("character varying")
        if tipo_atual not in tipos_aceitos:
            raise RunnerError(
                f"tipo inesperado para a coluna {nome}: {tipo_atual}"
            )
        if nulo_atual != nulo:
            raise RunnerError(
                f"coluna {nome} deveria ser NOT NULL no ledger."
            )

    cur.execute(
        """
        /* a212:ledger_pk */
        select a.attname
        from pg_constraint c
        join pg_class t on t.oid = c.conrelid
        join pg_namespace n on n.oid = t.relnamespace
        cross join lateral unnest(c.conkey) with ordinality as k(attnum, ord)
        join pg_attribute a on a.attrelid = t.oid and a.attnum = k.attnum
        where n.nspname = 'fiscal'
          and t.relname = 'schema_migrations'
          and c.contype = 'p'
        order by k.ord
        """
    )
    pk = [str(linha[0]) for linha in cur.fetchall()]
    if pk != ["version"]:
        raise RunnerError(
            f"chave primaria inesperada no ledger: {pk or 'ausente'}."
        )

    cur.execute(
        """
        /* a212:ledger_duplicidade */
        select version, count(*)
        from fiscal.schema_migrations
        group by version
        having count(*) > 1
        """
    )
    duplicadas = cur.fetchall()
    if duplicadas:
        raise RunnerError(
            "versao duplicada no ledger: "
            + ", ".join(str(linha[0]) for linha in duplicadas)
        )

    cur.execute(
        """
        /* a212:ledger_acl */
        select grantee, privilege_type
        from information_schema.role_table_grants
        where table_schema = 'fiscal'
          and table_name = 'schema_migrations'
          and grantee in ('PUBLIC', 'anon', 'authenticated')
        """
    )
    grants = cur.fetchall()
    if grants:
        raise RunnerError(
            "ledger fiscal.schema_migrations com grants indevidos para "
            "public/anon/authenticated."
        )

    cur.execute(
        """
        /* a212:ledger_acl_colunas */
        select grantee, column_name, privilege_type
        from information_schema.role_column_grants
        where table_schema = 'fiscal'
          and table_name = 'schema_migrations'
          and grantee in ('PUBLIC', 'anon', 'authenticated')
        """
    )
    if cur.fetchall():
        raise RunnerError(
            "ledger fiscal.schema_migrations com grants de coluna indevidos."
        )

    cur.execute(
        """
        /* a212:ledger_politicas */
        select count(*)
        from pg_policies
        where schemaname = 'fiscal' and tablename = 'schema_migrations'
        """
    )
    linha = cur.fetchone()
    if linha is None or int(linha[0]) != 0:
        raise RunnerError(
            "ledger fiscal.schema_migrations possui politicas de RLS; recusando."
        )


def _validar_ledger_para_aplicacao(
    cur: psycopg.Cursor,
    migrations: Sequence[Migration],
    esperado: set[str],
    versao: str,
) -> None:
    _validar_esquema_ledger(cur)
    linhas = _ler_ledger(cur)
    validar_linhas_ledger(linhas, migrations)
    atual = {linha.versao for linha in linhas}
    if atual != esperado:
        raise RunnerError(
            "ledger mudou durante a execucao; transacao abortada antes do DDL."
        )
    if versao in atual:
        raise RunnerError(
            f"migration {versao} passou a constar no ledger; abortando sem DDL."
        )


def _adquirir_lock(cur: psycopg.Cursor) -> None:
    cur.execute(
        "select pg_try_advisory_lock(%s, %s)",
        ADVISORY_LOCK,
    )
    linha = cur.fetchone()
    if not linha or not linha[0]:
        raise RunnerError(
            "outro runner Fiscal Trader ja esta operando "
            f"(advisory lock {ADVISORY_LOCK[0]}/{ADVISORY_LOCK[1]} ocupado); "
            "nenhuma migration foi aplicada."
        )


def _liberar_lock(
    conn: psycopg.Connection, *, avisar_falha: bool = True
) -> None:
    try:
        if getattr(conn, "closed", 0):
            return
        with conn.cursor() as cur:
            cur.execute(
                "select pg_advisory_unlock(%s, %s)",
                ADVISORY_LOCK,
            )
            linha = cur.fetchone()
            if (not linha or not linha[0]) and avisar_falha:
                print(
                    "aviso: pg_advisory_unlock retornou false; "
                    "o fechamento da conexao libera o lock.",
                    file=sys.stderr,
                )
    except Exception as erro:
        if avisar_falha:
            print(
                "aviso: falha ao liberar advisory lock explicitamente; "
                "o fechamento da conexao libera o lock "
                f"({type(erro).__name__}).",
                file=sys.stderr,
            )


def executar_com_lock(
    conn: psycopg.Connection, funcao: Callable[[], object]
) -> object:
    """Adquire o lock antes de qualquer reconciliacao e libera em finally."""
    if not getattr(conn, "autocommit", False):
        raise RunnerError(
            "conexao precisa estar em autocommit para o advisory lock "
            "nao abrir transacao implicita."
        )
    tentou = False
    adquirido = False
    try:
        with conn.cursor() as cur:
            tentou = True
            _adquirir_lock(cur)
            adquirido = True
        return funcao()
    finally:
        if tentou or adquirido:
            _liberar_lock(conn, avisar_falha=adquirido)


def _em_transacao_leitura(
    conn: psycopg.Connection, funcao: Callable[[psycopg.Cursor], object]
) -> object:
    with conn.transaction():
        with conn.cursor() as cur:
            cur.execute("set transaction read only")
            return funcao(cur)


def _em_transacao_escrita(
    conn: psycopg.Connection, funcao: Callable[[psycopg.Cursor], object]
) -> object:
    with conn.transaction():
        with conn.cursor() as cur:
            return funcao(cur)


def _preflight_plano(
    conn: psycopg.Connection,
    migrations: Sequence[Migration],
    *,
    only: str | None,
    all_pending: bool,
) -> tuple[Plano, list[LedgerRow]]:
    def trabalho(cur: psycopg.Cursor) -> tuple[Plano, list[LedgerRow]]:
        _validar_esquema_ledger(cur)
        linhas = _ler_ledger(cur)
        plano = selecionar_plano(
            migrations, linhas, only=only, all_pending=all_pending
        )
        if all_pending:
            if not CHECKSUMS_APROVADOS:
                raise RunnerError("registry de checksums aprovados vazio.")
            limite = max(CHECKSUMS_APROVADOS)
        else:
            limite = plano.migrations[-1].versao
        validar_conjunto_aprovado(migrations, limite)
        validar_aprovados_registrados(
            [migration for migration in migrations if migration.versao <= limite]
        )
        return plano, linhas

    return _em_transacao_leitura(conn, trabalho)


def _aplicar_migration(
    conn: psycopg.Connection,
    migration: Migration,
    migrations: Sequence[Migration],
    ledger_esperado: set[str],
) -> int:
    """DDL + ledger + verificacao da 08 na mesma transacao (rollback em falha)."""

    def trabalho(cur: psycopg.Cursor) -> int:
        validar_aprovados_registrados([migration])
        _validar_ledger_para_aplicacao(
            cur, migrations, ledger_esperado, migration.versao
        )
        comandos = _executar_migracao(cur, migration)
        cur.execute(
            """
            /* a212:ledger_insert */
            insert into fiscal.schema_migrations (version, name, checksum)
            values (%s, %s, %s)
            """,
            (migration.versao, migration.nome, migration.checksum),
        )
        if migration.versao == VERSAO_08:
            verificar_migration_08(cur)
        return comandos

    return _em_transacao_escrita(conn, trabalho)


def executar_apply(
    conn: psycopg.Connection,
    migrations: Sequence[Migration],
    plano: Plano,
    ledger: Sequence[LedgerRow],
) -> None:
    esperado = {linha.versao for linha in ledger}
    for migration in plano.migrations:
        comandos = _aplicar_migration(conn, migration, migrations, esperado)
        esperado.add(migration.versao)
        print("aplicada:", migration.versao, comandos, "comandos")
        print("sha256:", migration.checksum)


def executar_dry_run(
    conn: psycopg.Connection,
    migrations: Sequence[Migration],
    *,
    only: str | None,
    all_pending: bool,
) -> Plano:
    plano, linhas = _preflight_plano(
        conn, migrations, only=only, all_pending=all_pending
    )
    print("dry-run: nenhuma alteracao sera aplicada")
    print("ledger:", len(linhas), "registros consistentes")
    for migration in plano.migrations:
        try:
            comandos = len(_statements(_sql_da_migration(migration), migration.dados))
        except RunnerError:
            raise
        except Exception as erro:
            raise RunnerError(
                f"falha ao interpretar {migration.nome}: {type(erro).__name__}"
            ) from None
        if not comandos:
            raise RunnerError(f"migration sem comandos SQL: {migration.nome}")
        print("migration:", migration.nome)
        print("sha256:", migration.checksum)
        print("checksum_aprovado: ok")
        print("comandos:", comandos)
    print("acao: simulacao apenas; nenhum DDL e nenhum registro no ledger")
    return plano


def executar_verify(
    conn: psycopg.Connection,
    migrations: Sequence[Migration],
) -> None:
    def trabalho(cur: psycopg.Cursor) -> None:
        _validar_esquema_ledger(cur)
        linhas = _ler_ledger(cur)
        validar_linhas_ledger(linhas, migrations)
        por_versao = {m.versao: m for m in migrations}
        alvo = por_versao.get(VERSAO_08)
        if alvo is None:
            raise RunnerError("Migration 08 ausente do diretorio de migrations.")
        aplicadas = {linha.versao for linha in linhas}
        registrada = {linha.versao: linha for linha in linhas}.get(VERSAO_08)
        if registrada is None:
            raise RunnerError("Migration 08 nao esta registrada no ledger.")
        validar_conjunto_aprovado(migrations, VERSAO_08)
        for migration in migrations:
            if migration.versao <= VERSAO_08:
                aprovado = CHECKSUMS_APROVADOS.get(migration.versao)
                if aprovado is None or aprovado.lower() != migration.checksum:
                    raise RunnerError(
                        f"checksum aprovado ausente ou divergente para "
                        f"{migration.versao}."
                    )
            if migration.versao < VERSAO_08 and migration.versao not in aplicadas:
                raise RunnerError(
                    f"migration anterior nao registrada no ledger: {migration.versao}"
                )
        verificar_migration_08(cur)

    _em_transacao_leitura(conn, trabalho)
    print("ledger: consistente")
    print("migration_08: aplicada")
    print("sha256:", CHECKSUMS_APROVADOS[VERSAO_08])
    print("verificacao_08: ok")


# ---------------------------------------------------------------------------
# Verificacao read-only da Migration 08
# ---------------------------------------------------------------------------


def _normalizar_sql(valor: object) -> str:
    texto = re.sub(r"\s+", " ", str(valor or "")).strip().lower()
    while texto.startswith("(") and texto.endswith(")"):
        texto = texto[1:-1].strip()
    return texto


def _search_path(proconfig: object) -> str | None:
    if not proconfig:
        return None
    if isinstance(proconfig, str):
        itens = [proconfig]
    else:
        itens = [str(item) for item in proconfig]
    if len(itens) != 1:
        return None
    item = itens[0]
    if not item.lower().startswith("search_path="):
        return None
    return item.split("=", 1)[1].strip().strip('"')


def _roles_politica(valor: object) -> set[str]:
    if isinstance(valor, str):
        texto = valor.strip()
        if texto.startswith("{") and texto.endswith("}"):
            texto = texto[1:-1]
        return {parte.strip().strip('"').lower() for parte in texto.split(",") if parte.strip()}
    return {str(parte).lower() for parte in (valor or [])}


def _expressao_owner_id(no: object) -> bool:
    if not isinstance(no, dict):
        return False
    if "ColumnRef" in no:
        referencia = no["ColumnRef"]
        campos = [
            campo.get("String", {}).get("sval")
            for campo in referencia.get("fields", [])
            if isinstance(campo, dict)
        ]
        return bool(campos) and campos[-1] == "owner_id"
    if "TypeCast" in no:
        return _expressao_owner_id(no["TypeCast"].get("arg"))
    return False


def _expressao_auth_uid(no: object) -> bool:
    if not isinstance(no, dict):
        return False
    if "FuncCall" in no:
        chamada = no["FuncCall"]
        if chamada.get("args"):
            return False
        nomes = [
            parte.get("String", {}).get("sval")
            for parte in chamada.get("funcname", [])
            if isinstance(parte, dict)
        ]
        return nomes == ["auth", "uid"]
    if "TypeCast" in no:
        return _expressao_auth_uid(no["TypeCast"].get("arg"))
    if "SubLink" in no:
        select = no["SubLink"].get("subselect", {}).get("SelectStmt", {})
        alvos = select.get("targetList", [])
        if len(alvos) != 1:
            return False
        return _expressao_auth_uid(alvos[0].get("ResTarget", {}).get("val"))
    return False


def _predicado_no_restritivo(no: object) -> bool:
    """Aceita igualdade owner_id/auth.uid() ou AND de igualdades."""
    if not isinstance(no, dict):
        return False
    if "BoolExpr" in no:
        expr = no["BoolExpr"]
        if expr.get("boolop") != "AND_EXPR":
            return False
        argumentos = expr.get("args") or []
        return bool(argumentos) and all(
            _predicado_no_restritivo(argumento) for argumento in argumentos
        )
    if "A_Expr" not in no:
        return False
    expr = no["A_Expr"]
    if expr.get("kind") != "AEXPR_OP":
        return False
    nomes = [
        parte.get("String", {}).get("sval")
        for parte in expr.get("name", [])
        if isinstance(parte, dict)
    ]
    if nomes != ["="]:
        return False
    esquerda = expr.get("lexpr")
    direita = expr.get("rexpr")
    return (
        _expressao_owner_id(esquerda) and _expressao_auth_uid(direita)
    ) or (
        _expressao_owner_id(direita) and _expressao_auth_uid(esquerda)
    )


def _predicado_restritivo(expressao: object) -> bool:
    """Valida apenas o predicado de topo: igualdade ou AND de igualdades."""
    normal = _normalizar_sql(expressao)
    if not normal or normal == "true":
        return False
    try:
        arvore = json.loads(parser.parse_sql_json(f"select {expressao}"))
        alvo = arvore["stmts"][0]["stmt"]["SelectStmt"]["targetList"][0][
            "ResTarget"
        ]["val"]
    except Exception:
        return False
    return _predicado_no_restritivo(alvo)


def _verificar_coluna_08(cur: psycopg.Cursor, erros: list[str]) -> None:
    cur.execute(
        """
        /* a212:coluna */
        select data_type, is_nullable, column_default
        from information_schema.columns
        where table_schema = 'fiscal'
          and table_name = 'trades'
          and column_name = 'client_line_id'
        """
    )
    linha = cur.fetchone()
    if linha is None:
        erros.append("trades.client_line_id ausente.")
        return
    tipo, nulo, padrao = linha
    if str(tipo) != "uuid":
        erros.append(f"trades.client_line_id com tipo {tipo}, esperado uuid.")
    if str(nulo) != "YES":
        erros.append("trades.client_line_id deveria ser nullable.")
    if padrao is not None:
        erros.append(
            f"trades.client_line_id com default inesperado: {padrao!r}."
        )


def _verificar_indice_08(cur: psycopg.Cursor, erros: list[str]) -> None:
    cur.execute(
        """
        /* a212:indice */
        select i.indisunique,
               i.indisvalid,
               i.indisready,
               i.indpred is not null,
               pg_get_expr(i.indpred, i.indrelid),
               (select array_agg(a.attname order by k.ord)
                  from unnest(i.indkey) with ordinality as k(attnum, ord)
                  join pg_attribute a
                    on a.attrelid = i.indrelid and a.attnum = k.attnum
                 where k.ord <= i.indnkeyatts)
        from pg_index i
        join pg_class ic on ic.oid = i.indexrelid
        join pg_class tc on tc.oid = i.indrelid
        join pg_namespace n on n.oid = tc.relnamespace
        where n.nspname = 'fiscal'
          and tc.relname = 'trades'
          and ic.relname = 'trades_owner_client_line_uq'
        """
    )
    linha = cur.fetchone()
    if linha is None:
        erros.append("indice trades_owner_client_line_uq ausente.")
        return
    unico, valido, pronto, parcial, predicado, colunas = linha
    if not unico:
        erros.append("indice trades_owner_client_line_uq nao e unico.")
    if not valido or not pronto:
        erros.append("indice trades_owner_client_line_uq invalido ou nao pronto.")
    if not parcial:
        erros.append("indice trades_owner_client_line_uq nao e parcial.")
    if list(colunas or []) != ["owner_id", "client_line_id"]:
        erros.append(
            "colunas do indice trades_owner_client_line_uq inesperadas: "
            f"{list(colunas or [])}."
        )
    if _normalizar_sql(predicado) != "client_line_id is not null":
        erros.append(
            "predicado do indice trades_owner_client_line_uq inesperado: "
            f"{predicado!r}."
        )


def _verificar_triggers_08(cur: psycopg.Cursor, erros: list[str]) -> None:
    cur.execute(
        """
        /* a212:triggers */
        select c.relname,
               t.tgname,
               t.tgenabled,
               n.nspname,
               p.proname,
               t.tgtype,
               t.tgconstraint,
               t.tgdeferrable,
               t.tginitdeferred,
               pg_get_expr(t.tgqual, t.tgrelid)
        from pg_trigger t
        join pg_class c on c.oid = t.tgrelid
        join pg_namespace nc on nc.oid = c.relnamespace
        join pg_proc p on p.oid = t.tgfoid
        join pg_namespace n on n.oid = p.pronamespace
        where nc.nspname = 'fiscal'
          and c.relname in ('notes', 'trades')
          and not t.tgisinternal
        """
    )
    achados = {
        (str(tabela), str(trigger)): {
            "habilitado": str(habilitado),
            "esquema": str(esquema),
            "funcao": str(funcao),
            "tgtype": int(tgtype),
            "constraint": int(tgconstraint) != 0,
            "deferrable": bool(deferrable),
            "initdeferred": bool(initdeferred),
            "qual": qual,
        }
        for (
            tabela,
            trigger,
            habilitado,
            esquema,
            funcao,
            tgtype,
            tgconstraint,
            deferrable,
            initdeferred,
            qual,
        ) in cur.fetchall()
    }
    # tgtype: ROW=1, BEFORE=2, INSERT=4, UPDATE=16. AFTER=0.
    esperados = {
        ("trades", "trades_client_line_guard"): {
            "esquema": "fiscal",
            "funcao": "guard_trade_client_line",
            "tgtype": 23,
            "constraint": False,
            "deferrable": False,
            "initdeferred": False,
        },
        ("trades", "trades_note_insert_guard"): {
            "esquema": "fiscal",
            "funcao": "guard_trade_note_insert",
            "tgtype": 7,
            "constraint": False,
            "deferrable": False,
            "initdeferred": False,
        },
        ("notes", "notes_guard_insert"): {
            "esquema": "fiscal",
            "funcao": "guard_note_insert",
            "tgtype": 7,
            "constraint": False,
            "deferrable": False,
            "initdeferred": False,
        },
        ("notes", "notes_lines_complete"): {
            "esquema": "fiscal",
            "funcao": "check_note_lines",
            "tgtype": 5,
            "constraint": True,
            "deferrable": True,
            "initdeferred": True,
        },
    }
    for chave, esperado in esperados.items():
        if chave not in achados:
            erros.append(f"trigger ausente: {chave[0]}.{chave[1]}.")
            continue
        atual = achados[chave]
        if atual["habilitado"] not in {"O", "A"}:
            erros.append(f"trigger desabilitado: {chave[0]}.{chave[1]}.")
        if atual["esquema"] != esperado["esquema"] or atual["funcao"] != esperado["funcao"]:
            erros.append(
                f"trigger {chave[0]}.{chave[1]} aponta para "
                f"{atual['esquema']}.{atual['funcao']}, esperado "
                f"{esperado['esquema']}.{esperado['funcao']}."
            )
        if atual["tgtype"] != esperado["tgtype"]:
            erros.append(
                f"trigger {chave[0]}.{chave[1]} com tgtype {atual['tgtype']}, "
                f"esperado {esperado['tgtype']}."
            )
        for campo in ("constraint", "deferrable", "initdeferred"):
            if atual[campo] != esperado[campo]:
                erros.append(
                    f"trigger {chave[0]}.{chave[1]} com {campo}="
                    f"{atual[campo]}, esperado {esperado[campo]}."
                )
        if atual["qual"] is not None:
            erros.append(
                f"trigger {chave[0]}.{chave[1]} com WHEN inesperado: "
                f"{atual['qual']!r}."
            )


FUNCOES_08: dict[tuple[str, tuple[str, ...]], dict[str, object]] = {
    ("guard_trade_client_line", ()): {
        "argumentos": [],
        "retorno": "trigger",
        "secdef": False,
        "volatilidade": "v",
        "linguagem": "plpgsql",
        "defaults": 0,
        "autenticado": False,
    },
    ("guard_trade_note_insert", ()): {
        "argumentos": [],
        "retorno": "trigger",
        "secdef": False,
        "volatilidade": "v",
        "linguagem": "plpgsql",
        "defaults": 0,
        "autenticado": False,
    },
    ("guard_note_insert", ()): {
        "argumentos": [],
        "retorno": "trigger",
        "secdef": True,
        "volatilidade": "v",
        "linguagem": "plpgsql",
        "defaults": 0,
        "autenticado": False,
    },
    ("validate_note_content", ("jsonb",)): {
        "argumentos": ["data"],
        "retorno": "void",
        "secdef": False,
        "volatilidade": "i",
        "linguagem": "plpgsql",
        "defaults": 0,
        "autenticado": True,
    },
    ("create_note", ("uuid", "jsonb", "uuid")): {
        "argumentos": ["p_client_id", "p_content", "p_supersedes_id"],
        "retorno": "jsonb",
        "secdef": False,
        "volatilidade": "v",
        "linguagem": "plpgsql",
        "defaults": 1,
        # Migration 12 revogou EXECUTE de authenticated no RPC legado.
        "autenticado": False,
    },
    ("canonical_jsonb", ("jsonb",)): {
        "argumentos": ["p_value"],
        "retorno": "jsonb",
        "secdef": False,
        "volatilidade": "i",
        "linguagem": "plpgsql",
        "defaults": 0,
        "autenticado": True,
    },
    ("note_content_hash", ("jsonb",)): {
        "argumentos": ["p_content"],
        "retorno": "text",
        "secdef": False,
        "volatilidade": "i",
        "linguagem": "sql",
        "defaults": 0,
        "autenticado": True,
    },
    ("note_fiscal_identity", ("jsonb",)): {
        "argumentos": ["p_content"],
        "retorno": "jsonb",
        "secdef": False,
        "volatilidade": "i",
        "linguagem": "sql",
        "defaults": 0,
        "autenticado": True,
    },
    ("note_number_field", ("jsonb", "text")): {
        "argumentos": ["data", "chave"],
        "retorno": "numeric",
        "secdef": False,
        "volatilidade": "i",
        "linguagem": "plpgsql",
        "defaults": 0,
        "autenticado": True,
    },
    ("sha256_text", ("text",)): {
        "argumentos": ["value"],
        "retorno": "text",
        "secdef": False,
        "volatilidade": "i",
        "linguagem": "sql",
        "defaults": 0,
        "autenticado": True,
    },
}


def _assinatura_funcao(nome: str, tipos: Sequence[str]) -> str:
    return f"{nome}({', '.join(tipos)})"


def _verificar_funcoes_08(cur: psycopg.Cursor, erros: list[str]) -> None:
    cur.execute(
        """
        /* a212:tipos */
        select to_regtype('pg_catalog.uuid')::oid,
               to_regtype('pg_catalog.jsonb')::oid,
               to_regtype('pg_catalog.text')::oid
        """
    )
    linha_tipos = cur.fetchone()
    if linha_tipos is None or any(valor is None for valor in linha_tipos):
        erros.append("tipos esperados ausentes no catalogo.")
        return
    mapa_oids = {
        "uuid": int(linha_tipos[0]),
        "jsonb": int(linha_tipos[1]),
        "text": int(linha_tipos[2]),
    }

    cur.execute(
        """
        /* a212:funcoes */
        select n.nspname,
               p.proname,
               array(
                   select format_type(t.oid, null)
                   from unnest(p.proargtypes) with ordinality as u(tipo_oid, ordem)
                   join pg_type t on t.oid = u.tipo_oid
                   order by u.ordem
               ) as tipos,
               array(
                   select tipo_oid
                   from unnest(p.proargtypes) with ordinality as u(tipo_oid, ordem)
                   order by ordem
               ) as oids,
               p.proargnames,
               p.proargmodes,
               p.pronargs,
               p.pronargdefaults,
               p.prorettype::regtype::text,
               p.prosecdef,
               p.proconfig,
               p.provolatile,
               l.lanname,
               coalesce(
                   (select array_agg(distinct
                               case when a.grantee = 0 then 'PUBLIC'
                                    else r.rolname end)
                      from aclexplode(
                               coalesce(p.proacl, acldefault('f', p.proowner))) a
                      left join pg_roles r on r.oid = a.grantee),
                   '{}'::text[])
        from pg_proc p
        join pg_namespace n on n.oid = p.pronamespace
        join pg_language l on l.oid = p.prolang
        where n.nspname = 'fiscal'
          and p.proname in (
              'guard_trade_client_line',
              'guard_trade_note_insert',
              'guard_note_insert',
              'validate_note_content',
              'create_note',
              'canonical_jsonb',
              'note_content_hash',
              'note_fiscal_identity',
              'note_number_field',
              'sha256_text')
        """
    )
    achadas: dict[tuple[str, tuple[int, ...]], tuple[object, ...]] = {}
    for linha in cur.fetchall():
        if len(linha) != 14:
            erros.append("linha de funcao em formato inesperado.")
            continue
        (
            esquema,
            nome,
            tipos,
            oids,
            argumentos,
            modos,
            pronargs,
            defaults,
            retorno,
            secdef,
            proconfig,
            volatilidade,
            linguagem,
            grantees,
        ) = linha
        if str(esquema) != "fiscal":
            continue
        tipos_t = tuple(str(tipo) for tipo in (tipos or []))
        oids_t = tuple(int(oid) for oid in (oids or []))
        if int(pronargs) != len(tipos_t) or len(oids_t) != len(tipos_t):
            erros.append(f"{nome} com metadados de argumentos inconsistentes.")
        if modos:
            erros.append(f"{nome} com modos de argumentos inesperados: {modos}.")
        chave = (str(nome), oids_t)
        if chave in achadas:
            erros.append(
                f"assinatura duplicada/ambigua: "
                f"{_assinatura_funcao(str(nome), tipos_t)}."
            )
            continue
        achadas[chave] = tuple(linha)

    esperadas: dict[
        tuple[str, tuple[int, ...]], tuple[tuple[str, ...], dict[str, object]]
    ] = {}
    for chave_nome, esperado in FUNCOES_08.items():
        try:
            oids = tuple(mapa_oids[tipo] for tipo in chave_nome[1])
        except KeyError as erro:
            erros.append(f"tipo esperado desconhecido: {erro}.")
            continue
        esperadas[(chave_nome[0], oids)] = (chave_nome[1], esperado)

    for chave in sorted(set(achadas) - set(esperadas)):
        linha = achadas[chave]
        tipos_atuais = tuple(str(tipo) for tipo in (linha[2] or []))
        erros.append(
            f"overload inesperado: "
            f"{_assinatura_funcao(str(linha[1]), tipos_atuais)}."
        )
    for chave, (tipos_esperados, esperado) in esperadas.items():
        if chave not in achadas:
            erros.append(
                f"funcao ausente: {_assinatura_funcao(chave[0], tipos_esperados)}."
            )
            continue
        linha = achadas[chave]
        tipos_atuais = tuple(str(tipo) for tipo in (linha[2] or []))
        if tipos_atuais != tipos_esperados:
            erros.append(
                f"{chave[0]} com tipos textuais divergentes: {tipos_atuais}."
            )
        (
            _,
            _,
            _,
            _,
            argumentos,
            _,
            pronargs,
            defaults,
            retorno,
            secdef,
            proconfig,
            volatilidade,
            linguagem,
            grantees,
        ) = linha
        nomes = list(argumentos or [])
        if nomes != esperado["argumentos"]:
            erros.append(
                f"{chave[0]} com nomes de argumentos inesperados: {nomes}."
            )
        if len(nomes) != int(pronargs):
            erros.append(
                f"{chave[0]} com quantidade de nomes de argumentos inconsistente."
            )
        if int(defaults) < 0 or int(defaults) > int(pronargs):
            erros.append(
                f"{chave[0]} com quantidade de defaults inconsistente: "
                f"{defaults}."
            )
        if int(defaults) != int(esperado["defaults"]):
            erros.append(
                f"{chave[0]} com defaults={int(defaults)}, "
                f"esperado {esperado['defaults']}."
            )
        if str(retorno) != esperado["retorno"]:
            erros.append(
                f"{chave[0]} retorna {retorno}, esperado {esperado['retorno']}."
            )
        if bool(secdef) != esperado["secdef"]:
            erros.append(
                f"{chave[0]} com SECURITY DEFINER={bool(secdef)}, "
                f"esperado {esperado['secdef']}."
            )
        if str(volatilidade) != esperado["volatilidade"]:
            erros.append(
                f"{chave[0]} com volatilidade {volatilidade}, "
                f"esperado {esperado['volatilidade']}."
            )
        if str(linguagem) != esperado["linguagem"]:
            erros.append(
                f"{chave[0]} em linguagem {linguagem}, "
                f"esperado {esperado['linguagem']}."
            )
        if _search_path(proconfig) != "":
            erros.append(f"{chave[0]} sem search_path vazio.")
        papeis = {str(parte).lower() for parte in (grantees or [])}
        if "public" in papeis or "anon" in papeis:
            erros.append(f"{chave[0]} com grant indevido para anon/public.")
        if esperado["autenticado"] and "authenticated" not in papeis:
            erros.append(f"{chave[0]} sem grant para authenticated.")
        if not esperado["autenticado"] and "authenticated" in papeis:
            erros.append(f"{chave[0]} nao deveria ter grant para authenticated.")


def _verificar_rls_08(cur: psycopg.Cursor, erros: list[str]) -> None:
    cur.execute(
        """
        /* a212:rls */
        select c.relname, c.relrowsecurity
        from pg_class c
        join pg_namespace n on n.oid = c.relnamespace
        where n.nspname = 'fiscal' and c.relname in ('notes', 'trades')
        order by c.relname
        """
    )
    achados = {str(nome): bool(habilitado) for nome, habilitado in cur.fetchall()}
    for tabela in ("notes", "trades"):
        if tabela not in achados:
            erros.append(f"tabela fiscal.{tabela} ausente.")
        elif not achados[tabela]:
            erros.append(f"RLS desabilitado em fiscal.{tabela}.")


def _verificar_politicas_08(cur: psycopg.Cursor, erros: list[str]) -> None:
    cur.execute(
        """
        /* a212:politicas */
        select tablename, policyname, permissive, roles, cmd, qual, with_check
        from pg_policies
        where schemaname = 'fiscal' and tablename in ('notes', 'trades')
        """
    )
    achadas: dict[tuple[str, str], tuple[object, ...]] = {}
    for linha in cur.fetchall():
        tabela, politica = str(linha[0]), str(linha[1])
        achadas[(tabela, politica)] = tuple(linha)

    esperadas = {
        ("notes", "notes_select_own"): "SELECT",
        ("notes", "notes_insert_own"): "INSERT",
        ("notes", "notes_update_irrf_section"): "UPDATE",
        ("trades", "trades_select_own"): "SELECT",
        ("trades", "trades_insert_own"): "INSERT",
        ("trades", "trades_update_own"): "UPDATE",
    }
    for chave in sorted(set(achadas) - set(esperadas)):
        erros.append(f"politica inesperada: {chave[0]}.{chave[1]}.")
    for chave, comando in esperadas.items():
        if chave not in achadas:
            erros.append(f"politica ausente: {chave[0]}.{chave[1]}.")
            continue
        _, _, permissiva, papeis, cmd, qual, with_check = achadas[chave]
        if str(permissiva).upper() != "PERMISSIVE":
            erros.append(f"politica {chave[1]} nao e permissiva.")
        if _roles_politica(papeis) != {"authenticated"}:
            erros.append(f"politica {chave[1]} com papeis inesperados: {papeis!r}.")
        if str(cmd).upper() != comando:
            erros.append(
                f"politica {chave[1]} com comando {cmd}, esperado {comando}."
            )
        expressoes: list[tuple[str, object]] = []
        if comando == "INSERT":
            if qual is not None:
                erros.append(f"politica {chave[1]} com USING inesperado.")
            expressoes = [("with check", with_check)]
        elif comando == "SELECT":
            if with_check is not None:
                erros.append(f"politica {chave[1]} com WITH CHECK inesperado.")
            expressoes = [("using", qual)]
        else:  # UPDATE
            if qual is None:
                erros.append(f"politica {chave[1]} sem USING.")
            if with_check is None:
                erros.append(f"politica {chave[1]} sem WITH CHECK.")
            expressoes = [("using", qual), ("with check", with_check)]
        for rotulo, expressao in expressoes:
            if not _predicado_restritivo(expressao):
                erros.append(
                    f"politica {chave[1]} sem predicado restritivo "
                    f"por owner_id/auth.uid() em {rotulo}."
                )


def _verificar_grants_08(cur: psycopg.Cursor, erros: list[str]) -> None:
    cur.execute(
        """
        /* a212:grants_tabela */
        select table_name,
               grantee,
               string_agg(distinct privilege_type, ',' order by privilege_type)
        from information_schema.role_table_grants
        where table_schema = 'fiscal'
          and table_name in ('notes', 'trades')
          and grantee in ('anon', 'authenticated', 'PUBLIC')
        group by table_name, grantee
        """
    )
    achados: dict[tuple[str, str], set[str]] = {}
    for tabela, grantee, privilegios in cur.fetchall():
        achados[(str(tabela), str(grantee).lower())] = {
            parte.strip().upper()
            for parte in str(privilegios).split(",")
            if parte.strip()
        }

    # Migration 12 revogou escrita direta; operações passam por RPC restrita.
    esperados = {
        "notes": {"SELECT"},
        "trades": {"SELECT"},
    }
    for tabela, privilegios in esperados.items():
        if (tabela, "authenticated") not in achados:
            erros.append(f"fiscal.{tabela} sem grants para authenticated.")
        elif achados[(tabela, "authenticated")] != privilegios:
            erros.append(
                f"grants de authenticated em fiscal.{tabela} inesperados: "
                f"{sorted(achados[(tabela, 'authenticated')])}."
            )
        for grantee in ("anon", "public"):
            if (tabela, grantee) in achados:
                erros.append(
                    f"grant indevido de {grantee} em fiscal.{tabela}."
                )

    cur.execute(
        """
        /* a212:grants_colunas */
        select table_name, column_name, grantee, privilege_type
        from information_schema.role_column_grants
        where table_schema = 'fiscal'
          and table_name in ('notes', 'trades')
          and grantee in ('anon', 'PUBLIC')
        """
    )
    for tabela, coluna, grantee, privilegio in cur.fetchall():
        erros.append(
            f"grant de coluna indevido: {grantee} {privilegio} em "
            f"fiscal.{tabela}.{coluna}."
        )


def verificar_migration_08(cur: psycopg.Cursor) -> None:
    """Verificacao read-only e fail closed da estrutura criada pela 08."""
    erros: list[str] = []
    _verificar_coluna_08(cur, erros)
    _verificar_indice_08(cur, erros)
    _verificar_triggers_08(cur, erros)
    _verificar_funcoes_08(cur, erros)
    _verificar_rls_08(cur, erros)
    _verificar_politicas_08(cur, erros)
    _verificar_grants_08(cur, erros)
    if erros:
        raise VerificacaoError(
            "verificacao da Migration 08 falhou:\n- " + "\n- ".join(erros)
        )


# ---------------------------------------------------------------------------
# CLI
# ---------------------------------------------------------------------------


def _parse_args(argv: Sequence[str] | None = None) -> argparse.Namespace:
    ap = argparse.ArgumentParser(
        description=(
            "Runner controlado de migrations fiscais. Nao aplica nada sem "
            "--apply e selecao explicita; use --dry-run para simular."
        )
    )
    ap.add_argument("--env", default=str(RAIZ / "fiscal" / ".env.local"))
    ap.add_argument("--ref", required=True, help="project ref do Supabase")
    modo = ap.add_mutually_exclusive_group(required=True)
    modo.add_argument("--apply", action="store_true", help="aplicar de verdade")
    modo.add_argument("--dry-run", action="store_true", help="simular sem DDL")
    modo.add_argument(
        "--verify", action="store_true", help="verificacao read-only da Migration 08"
    )
    selecao = ap.add_mutually_exclusive_group()
    selecao.add_argument("--only", metavar="VERSION", help="aplicar uma unica versao")
    selecao.add_argument(
        "--all-pending", action="store_true", help="aplicar todo o lote pendente"
    )
    ap.add_argument(
        "--checksum",
        metavar="SHA256",
        help="SHA-256 completo aprovado (obrigatorio em --only)",
    )
    ap.add_argument(
        "--region",
        metavar="REGION",
        help=f"confirmacao humana da regiao; deve ser {REGIAO}",
    )
    ap.add_argument(
        "--confirm-target",
        metavar="REF@REGION",
        help=(
            "confirmacao explicita do destino para --apply; "
            f"deve ser {PROJETO_REF}@{REGIAO}"
        ),
    )
    return ap.parse_args(argv)


def _validar_argumentos(args: argparse.Namespace) -> None:
    modos = [bool(args.apply), bool(args.dry_run), bool(args.verify)]
    if sum(modos) != 1:
        raise RunnerError(
            "escolha exatamente um modo: --apply, --dry-run ou --verify."
        )
    if args.ref != PROJETO_REF:
        raise RunnerError(
            f"--ref diverge do projeto esperado ({PROJETO_REF})."
        )
    if not args.region or not args.region.strip():
        raise RunnerError(
            f"--region e obrigatorio e deve confirmar explicitamente {REGIAO}."
        )
    if args.region.strip() != REGIAO:
        raise RunnerError(f"--region deve ser exatamente {REGIAO}.")

    if args.verify:
        if args.only is not None or args.all_pending:
            raise RunnerError("--verify nao aceita --only nem --all-pending.")
        if args.checksum:
            raise RunnerError("--verify nao aceita --checksum.")
        if args.confirm_target:
            raise RunnerError("--confirm-target se aplica apenas a --apply.")
        return

    if args.only is not None:
        if not PADRAO_VERSAO.fullmatch(args.only):
            raise RunnerError("--only exige uma versao de 14 digitos.")
        if not args.checksum:
            raise RunnerError("--only exige --checksum com SHA-256 completo.")
        normalizar_checksum(args.checksum)
    if args.all_pending and args.checksum:
        raise RunnerError("--checksum nao se aplica a --all-pending.")

    if args.only is None and not args.all_pending:
        raise RunnerError("selecione --only VERSION ou --all-pending explicitamente.")

    if args.apply:
        esperado = f"{PROJETO_REF}@{REGIAO}"
        if not args.confirm_target or args.confirm_target.strip() != esperado:
            raise RunnerError(
                "confirmacao explicita do destino obrigatoria para --apply: "
                f"--confirm-target {esperado}"
            )
    elif args.confirm_target:
        raise RunnerError("--confirm-target se aplica apenas a --apply.")


def _imprimir_destino(destino: Destino) -> None:
    print("destino:", destino.descricao())


def main(argv: Sequence[str] | None = None) -> int:
    args = _parse_args(argv)
    segredo = ""
    try:
        _validar_argumentos(args)
        migrations = descobrir_migrations(MIGRATIONS)
        por_versao = {migration.versao: migration for migration in migrations}
        if args.only is not None:
            alvo = por_versao.get(args.only)
            if alvo is None:
                raise RunnerError(f"migration inexistente: {args.only}")
            validar_checksum_aprovado(alvo, args.checksum)
            validar_conjunto_aprovado(migrations, args.only)
        elif args.all_pending:
            validar_aprovados_registrados(migrations)
            if not CHECKSUMS_APROVADOS:
                raise RunnerError("registry de checksums aprovados vazio.")
            validar_conjunto_aprovado(migrations, max(CHECKSUMS_APROVADOS))
        elif args.verify:
            if VERSAO_08 not in por_versao:
                raise RunnerError(
                    "Migration 08 ausente do diretorio de migrations."
                )
            validar_conjunto_aprovado(migrations, VERSAO_08)
            validar_aprovados_registrados(
                [m for m in migrations if m.versao <= VERSAO_08]
            )

        try:
            segredo = _segredo(args)
            conexao = _env.parametros(segredo, args.ref)
        except SystemExit as erro:
            raise RunnerError(str(erro)) from None

        destino = validar_destino(conexao, args.ref, args.region)
        _imprimir_destino(destino)

        with psycopg.connect(autocommit=True, **conexao) as conn:
            def operacao() -> None:
                if args.verify:
                    executar_verify(conn, migrations)
                    return
                if args.dry_run:
                    executar_dry_run(
                        conn, migrations, only=args.only, all_pending=args.all_pending
                    )
                    return
                plano, linhas = _preflight_plano(
                    conn, migrations, only=args.only, all_pending=args.all_pending
                )
                print("ledger:", len(linhas), "registros consistentes")
                for migration in plano.migrations:
                    print("migration:", migration.nome)
                    print("sha256:", migration.checksum)
                    print("checksum_aprovado: ok")
                if args.all_pending:
                    print(
                        "lote: transacoes independentes por migration; "
                        "falha interrompe as seguintes"
                    )
                executar_apply(conn, migrations, plano, linhas)

            executar_com_lock(conn, operacao)
    except RunnerError as erro:
        print("falhou:", _limpar(str(erro), segredo), file=sys.stderr)
        return 1
    except Exception as erro:
        print(
            "falhou:",
            type(erro).__name__,
            _limpar(str(erro), segredo),
            file=sys.stderr,
        )
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
