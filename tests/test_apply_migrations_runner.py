"""Testes unitarios da Fase A2.12 para o runner de migrations.

Nenhum teste abre conexao, executa SQL real ou acessa o Supabase. Cursors,
conexoes, transacoes e locks sao falsos e registram as chamadas para
assertions.
"""

import ast
import hashlib
import importlib.util
import shutil
import subprocess
import sys
from pathlib import Path

import pytest

RAIZ = Path(__file__).resolve().parents[1]
REF = "nvdijjpgbuzacnnjqxbo"
REGIAO = "sa-east-1"

V01 = "20261120120000"
V02 = "20261120120100"
V03 = "20261120120200"
V04 = "20261120120300"
V05 = "20261120120400"
V06 = "20261204150000"
V07 = "20261204170000"
V08 = "20261207180000"
V09 = "20261208090000"
VERSOES = [V01, V02, V03, V04, V05, V06, V07, V08]


def _modulo():
    nome = "apply_migrations_a212"
    if nome in sys.modules:
        return sys.modules[nome]
    caminho = RAIZ / "fiscal" / "scripts" / "apply_migrations.py"
    spec = importlib.util.spec_from_file_location(nome, caminho)
    assert spec and spec.loader
    modulo = importlib.util.module_from_spec(spec)
    sys.modules[nome] = modulo
    spec.loader.exec_module(modulo)
    return modulo


@pytest.fixture(scope="module")
def am():
    return _modulo()


def _nome(versao: str, indice: int) -> str:
    return f"{versao}_fiscal_{indice:02d}_teste.sql"


def _criar_migracoes(
    tmp_path: Path, versoes=None, *, conteudo: str | None = None
) -> list:
    pasta = tmp_path / "migrations"
    pasta.mkdir(exist_ok=True)
    versoes = versoes or VERSOES
    for indice, versao in enumerate(versoes, start=1):
        texto = conteudo or f"-- migration {indice}\ncreate table teste_{indice} (id int);\n"
        (pasta / _nome(versao, indice)).write_text(texto, encoding="utf-8")
    return _modulo().descobrir_migrations(pasta)


def _ledger(am, migrations, versoes):
    return [
        am.LedgerRow(m.versao, m.nome, m.checksum)
        for m in migrations
        if m.versao in set(versoes)
    ]


def _pin(am, monkeypatch, migrations):
    monkeypatch.setattr(
        am,
        "CHECKSUMS_APROVADOS",
        {m.versao: m.checksum for m in migrations},
    )


@pytest.fixture
def cenario(tmp_path, am, monkeypatch):
    migrations = _criar_migracoes(tmp_path)
    _pin(am, monkeypatch, migrations)
    return migrations


class FakeTransacao:
    def __init__(self, conn):
        self.conn = conn

    def __enter__(self):
        self.conn.eventos.append(("begin",))
        return self

    def __exit__(self, exc_type, exc, tb):
        self.conn.eventos.append(("rollback" if exc_type else "commit",))
        return False


class FakeCursor:
    def __init__(self, conn):
        self.conn = conn
        self._linhas = []

    def __enter__(self):
        return self

    def __exit__(self, exc_type, exc, tb):
        return False

    def execute(self, sql, params=None):
        self.conn.sqls.append(sql)
        self.conn.eventos.append(("sql", sql))
        if self.conn.erro_em and self.conn.erro_em(sql):
            raise RuntimeError("falha simulada")
        resultado = self.conn.roteador(sql, params)
        self._linhas = list(resultado or [])
        return None

    def fetchone(self):
        return self._linhas[0] if self._linhas else None

    def fetchall(self):
        return list(self._linhas)


class FakeConn:
    def __init__(self, roteador=None, erro_em=None):
        self.closed = 0
        self.autocommit = True
        self.roteador = roteador or (lambda sql, params: None)
        self.erro_em = erro_em
        self.eventos = []
        self.sqls = []

    def __enter__(self):
        return self

    def __exit__(self, exc_type, exc, tb):
        self.closed = 1
        return False

    def cursor(self):
        return FakeCursor(self)

    def transaction(self):
        return FakeTransacao(self)

    def close(self):
        self.closed = 1


def _roteador(mapa):
    def rotear(sql, params):
        for marcador, resultado in mapa.items():
            if marcador in sql:
                if callable(resultado):
                    return resultado(sql, params)
                return list(resultado)
        return None

    return rotear


def _combinar(*roteadores):
    def rotear(sql, params):
        for roteador in roteadores:
            resultado = roteador(sql, params)
            if resultado is not None:
                return resultado
        return None

    return rotear


class RoteadorLedger:
    def __init__(
        self,
        linhas,
        *,
        tipo=(("r", True),),
        colunas=None,
        pk=None,
        duplicadas=(),
        acl=(),
        acl_colunas=(),
        politicas=0,
    ):
        self.linhas = [(linha.versao, linha.nome, linha.checksum) for linha in linhas]
        self.tipo = list(tipo)
        self.colunas = list(
            colunas
            or [
                ("version", "text", "NO"),
                ("name", "text", "NO"),
                ("checksum", "text", "NO"),
                ("applied_at", "timestamp with time zone", "NO"),
            ]
        )
        self.pk = list(pk or [("version",)])
        self.duplicadas = list(duplicadas)
        self.acl = list(acl)
        self.acl_colunas = list(acl_colunas)
        self.politicas = politicas

    def __call__(self, sql, params):
        if "a212:ledger_tipo" in sql:
            return list(self.tipo)
        if "a212:ledger_colunas" in sql:
            return list(self.colunas)
        if "a212:ledger_pk" in sql:
            return list(self.pk)
        if "a212:ledger_duplicidade" in sql:
            return list(self.duplicadas)
        if "a212:ledger_acl_colunas" in sql:
            return list(self.acl_colunas)
        if "a212:ledger_acl" in sql:
            return list(self.acl)
        if "a212:ledger_politicas" in sql:
            return [(self.politicas,)]
        if "a212:ledger_linhas" in sql:
            return list(self.linhas)
        if "a212:ledger_insert" in sql:
            self.linhas.append(tuple(params))
            return []
        return None


OIDS_TIPOS = {"uuid": 2950, "jsonb": 3802, "text": 25}


def _funcao(
    nome,
    tipos,
    argumentos,
    retorno,
    secdef,
    proconfig,
    defaults,
    volatilidade,
    linguagem,
    grantees,
    *,
    schema="fiscal",
):
    tipos = list(tipos)
    return (
        schema,
        nome,
        tipos,
        [OIDS_TIPOS[tipo] for tipo in tipos],
        list(argumentos) if argumentos else None,
        None,
        len(tipos),
        defaults,
        retorno,
        secdef,
        list(proconfig),
        volatilidade,
        linguagem,
        list(grantees),
    )


def _dados_08():
    funcoes = [
        _funcao("guard_trade_client_line", (), [], "trigger", False, ["search_path="], 0, "v", "plpgsql", ["postgres"]),
        _funcao("guard_trade_note_insert", (), [], "trigger", False, ["search_path="], 0, "v", "plpgsql", ["postgres"]),
        _funcao("guard_note_insert", (), [], "trigger", True, ["search_path="], 0, "v", "plpgsql", ["postgres"]),
        _funcao("validate_note_content", ("jsonb",), ["data"], "void", False, ["search_path="], 0, "i", "plpgsql", ["postgres", "authenticated"]),
        _funcao("create_note", ("uuid", "jsonb", "uuid"), ["p_client_id", "p_content", "p_supersedes_id"], "jsonb", False, ["search_path="], 1, "v", "plpgsql", ["postgres"]),
        _funcao("canonical_jsonb", ("jsonb",), ["p_value"], "jsonb", False, ["search_path="], 0, "i", "plpgsql", ["postgres", "authenticated"]),
        _funcao("note_content_hash", ("jsonb",), ["p_content"], "text", False, ["search_path="], 0, "i", "sql", ["postgres", "authenticated"]),
        _funcao("note_fiscal_identity", ("jsonb",), ["p_content"], "jsonb", False, ["search_path="], 0, "i", "sql", ["postgres", "authenticated"]),
        _funcao("note_number_field", ("jsonb", "text"), ["data", "chave"], "numeric", False, ["search_path="], 0, "i", "plpgsql", ["postgres", "authenticated"]),
        _funcao("sha256_text", ("text",), ["value"], "text", False, ["search_path="], 0, "i", "sql", ["postgres", "authenticated"]),
    ]
    return {
        "a212:tipos": [(2950, 3802, 25)],
        "a212:coluna": [("uuid", "YES", None)],
        "a212:indice": [
            (True, True, True, True, "(client_line_id IS NOT NULL)", ["owner_id", "client_line_id"])
        ],
        "a212:triggers": [
            ("trades", "trades_client_line_guard", "O", "fiscal", "guard_trade_client_line",
             23, 0, False, False, None),
            ("trades", "trades_note_insert_guard", "O", "fiscal", "guard_trade_note_insert",
             7, 0, False, False, None),
            ("notes", "notes_guard_insert", "O", "fiscal", "guard_note_insert",
             7, 0, False, False, None),
            ("notes", "notes_lines_complete", "O", "fiscal", "check_note_lines",
             5, 12345, True, True, None),
        ],
        "a212:funcoes": funcoes,
        "a212:rls": [("notes", True), ("trades", True)],
        "a212:politicas": [
            ("notes", "notes_select_own", "PERMISSIVE", ["authenticated"], "SELECT",
             "(owner_id = ( SELECT auth.uid() AS uid))", None),
            ("notes", "notes_insert_own", "PERMISSIVE", ["authenticated"], "INSERT",
             None, "(owner_id = ( SELECT auth.uid() AS uid))"),
            ("notes", "notes_update_irrf_section", "PERMISSIVE", ["authenticated"], "UPDATE",
             "(owner_id = ( SELECT auth.uid() AS uid))",
             "(owner_id = ( SELECT auth.uid() AS uid))"),
            ("trades", "trades_select_own", "PERMISSIVE", ["authenticated"], "SELECT",
             "(owner_id = ( SELECT auth.uid() AS uid))", None),
            ("trades", "trades_insert_own", "PERMISSIVE", ["authenticated"], "INSERT",
             None, "(owner_id = ( SELECT auth.uid() AS uid))"),
            ("trades", "trades_update_own", "PERMISSIVE", ["authenticated"], "UPDATE",
             "(owner_id = ( SELECT auth.uid() AS uid))",
             "(owner_id = ( SELECT auth.uid() AS uid))"),
        ],
        "a212:grants_tabela": [
            ("notes", "authenticated", "SELECT"),
            ("trades", "authenticated", "SELECT"),
        ],
        "a212:grants_colunas": [],
    }


def _cursor_08(mutar=None):
    dados = _dados_08()
    if mutar is not None:
        mutar(dados)
    return FakeCursor(FakeConn(_roteador(dados)))


# ---------------------------------------------------------------------------
# Descoberta, hash e selecao
# ---------------------------------------------------------------------------


def test_descobre_migrations_validas(cenario):
    assert len(cenario) == 8
    assert [m.versao for m in cenario] == VERSOES
    for migration in cenario:
        assert migration.checksum == hashlib.sha256(migration.dados).hexdigest()
        assert migration.nome.endswith(".sql")


def test_rejeita_prefixo_duplicado(tmp_path, am):
    pasta = tmp_path / "migrations"
    pasta.mkdir()
    (pasta / f"{V01}_fiscal_01_a.sql").write_text("select 1;", encoding="utf-8")
    (pasta / f"{V01}_fiscal_01_b.sql").write_text("select 2;", encoding="utf-8")
    with pytest.raises(am.RunnerError, match="prefixo de versao duplicado"):
        am.descobrir_migrations(pasta)


def test_rejeita_nome_de_migration_invalido(tmp_path, am):
    pasta = tmp_path / "migrations"
    pasta.mkdir()
    (pasta / "2026_invalida.sql").write_text("select 1;", encoding="utf-8")
    with pytest.raises(am.RunnerError, match="nome de migration invalido"):
        am.descobrir_migrations(pasta)


def test_rejeita_diretorio_vazio(tmp_path, am):
    pasta = tmp_path / "migrations"
    pasta.mkdir()
    with pytest.raises(am.RunnerError, match="nenhuma migration"):
        am.descobrir_migrations(pasta)


def test_toctou_executa_bytes_carregados_uma_vez(tmp_path, am):
    migrations = _criar_migracoes(tmp_path, [V01], conteudo="select 111;")
    original = migrations[0]
    caminho = original.caminho
    caminho.write_text("select 222;", encoding="utf-8")
    conn = FakeConn(_roteador({"": []}))
    cur = FakeCursor(conn)
    comandos = am._executar_migracao(cur, original)
    assert comandos == 1
    assert "111" in conn.sqls[-1]
    assert "222" not in conn.sqls[-1]
    assert original.checksum == hashlib.sha256(b"select 111;").hexdigest()


def test_checksum_completo_aceita_maiusculas(cenario):
    checksum = cenario[0].checksum
    assert cenario[0].checksum == checksum.lower()
    assert _modulo().normalizar_checksum(checksum.upper()) == checksum


@pytest.mark.parametrize("valor", [None, "", "   ", "abc123", "a" * 63, "a" * 65, "g" * 64])
def test_checksum_ausente_ou_malformado_falha(am, valor):
    with pytest.raises(am.RunnerError, match="checksum"):
        am.normalizar_checksum(valor)


def test_checksum_aprovado_correto(cenario, monkeypatch):
    am = _modulo()
    m = cenario[0]
    assert am.validar_checksum_aprovado(m, m.checksum) == m.checksum
    monkeypatch.setattr(am, "CHECKSUMS_APROVADOS", {m.versao: m.checksum})
    assert am.validar_checksum_aprovado(m, m.checksum) == m.checksum


def test_checksum_divergente_falha(cenario):
    am = _modulo()
    with pytest.raises(am.RunnerError, match="checksum divergente"):
        am.validar_checksum_aprovado(cenario[0], "0" * 64)


def test_checksum_sem_registro_aprovado_falha(cenario, monkeypatch):
    am = _modulo()
    m = cenario[0]
    monkeypatch.setattr(am, "CHECKSUMS_APROVADOS", {})
    with pytest.raises(am.RunnerError, match="sem checksum aprovado"):
        am.validar_checksum_aprovado(m, m.checksum)


def test_checksum_aprovado_divergente_do_arquivo_falha(cenario, monkeypatch):
    am = _modulo()
    m = cenario[0]
    monkeypatch.setitem(am.CHECKSUMS_APROVADOS, m.versao, "f" * 64)
    with pytest.raises(am.RunnerError, match="diverge do checksum aprovado"):
        am.validar_checksum_aprovado(m, m.checksum)


def test_seleciona_uma_unica_migration(cenario, am):
    ledger = _ledger(am, cenario, VERSOES[:7])
    plano = am.selecionar_plano(cenario, ledger, only=V08, all_pending=False)
    assert [m.versao for m in plano.migrations] == [V08]
    assert plano.modo == "only"


def test_seleciona_lote_pendente(cenario, am):
    ledger = _ledger(am, cenario, VERSOES[:7])
    plano = am.selecionar_plano(cenario, ledger, only=None, all_pending=True)
    assert [m.versao for m in plano.migrations] == [V08]


def test_versao_inexistente_falha(cenario, am):
    ledger = _ledger(am, cenario, VERSOES[:7])
    with pytest.raises(am.RunnerError, match="migration inexistente"):
        am.selecionar_plano(cenario, ledger, only=V09, all_pending=False)


def test_migration_anterior_pendente_falha(cenario, am):
    ledger = _ledger(am, cenario, VERSOES[:6])
    with pytest.raises(am.RunnerError, match="migration anterior pendente"):
        am.selecionar_plano(cenario, ledger, only=V08, all_pending=False)


def test_migration_posterior_aplicada_falha(tmp_path, am, monkeypatch):
    migrations = _criar_migracoes(tmp_path, VERSOES + [V09])
    _pin(am, monkeypatch, migrations)
    ledger = _ledger(am, migrations, VERSOES[:7] + [V09])
    with pytest.raises(am.RunnerError, match="migration posterior ja aplicada"):
        am.selecionar_plano(migrations, ledger, only=V08, all_pending=False)


def test_lote_com_aplicada_depois_de_pendente_falha(cenario, am):
    ledger = _ledger(am, cenario, VERSOES[:6] + [V08])
    with pytest.raises(am.RunnerError, match="aplicada depois de uma pendente"):
        am.selecionar_plano(cenario, ledger, only=None, all_pending=True)


def test_ledger_vazio_falha_no_modo_only(cenario, am):
    with pytest.raises(am.RunnerError, match="ausente ou vazio"):
        am.selecionar_plano(cenario, [], only=V08, all_pending=False)


def test_ledger_vazio_falha_no_modo_all_pending(cenario, am):
    with pytest.raises(am.RunnerError, match="ausente ou vazio"):
        am.selecionar_plano(cenario, [], only=None, all_pending=True)


def test_ledger_com_versao_sem_arquivo_falha(cenario, am):
    ledger = _ledger(am, cenario, VERSOES[:7])
    ledger.append(am.LedgerRow("20261209000000", "20261209000000_x.sql", "a" * 64))
    with pytest.raises(am.RunnerError, match="sem arquivo correspondente"):
        am.selecionar_plano(cenario, ledger, only=V08, all_pending=False)


def test_ledger_com_checksum_divergente_falha(cenario, am):
    ledger = _ledger(am, cenario, VERSOES[:7])
    ruim = am.LedgerRow(ledger[0].versao, ledger[0].nome, "b" * 64)
    with pytest.raises(am.RunnerError, match="checksum divergente"):
        am.validar_linhas_ledger([ruim] + ledger[1:], cenario)


def test_ledger_com_nome_divergente_falha(cenario, am):
    ledger = _ledger(am, cenario, VERSOES[:7])
    ruim = am.LedgerRow(ledger[0].versao, "outro_nome.sql", ledger[0].checksum)
    with pytest.raises(am.RunnerError, match="nome divergente"):
        am.validar_linhas_ledger([ruim] + ledger[1:], cenario)


def test_ledger_com_duplicidade_falha(cenario, am):
    ledger = _ledger(am, cenario, VERSOES[:7])
    with pytest.raises(am.RunnerError, match="duplicada"):
        am.validar_linhas_ledger([ledger[0]] + ledger, cenario)


def test_versao_08_ja_aplicada_falha(cenario, am):
    ledger = _ledger(am, cenario, VERSOES)
    with pytest.raises(am.RunnerError, match="ja aplicada"):
        am.selecionar_plano(cenario, ledger, only=V08, all_pending=False)


def test_ledger_consistente_01_a_07_e_08_pendente(cenario, am):
    ledger = _ledger(am, cenario, VERSOES[:7])
    am.validar_linhas_ledger(ledger, cenario)
    plano = am.selecionar_plano(cenario, ledger, only=V08, all_pending=False)
    assert [m.versao for m in plano.migrations] == [V08]


def test_migration_aprovada_ausente_do_diretorio_falha(tmp_path, am, monkeypatch):
    migrations = _criar_migracoes(tmp_path)
    _pin(am, monkeypatch, migrations)
    caminho_07 = next(m.caminho for m in migrations if m.versao == V07)
    caminho_07.unlink()
    descobertas = am.descobrir_migrations(tmp_path / "migrations")
    assert V07 not in {m.versao for m in descobertas}
    with pytest.raises(am.RunnerError, match="aprovada ausente"):
        am.validar_conjunto_aprovado(descobertas, V08)


def test_registry_aprovado_confere_com_arquivos_reais(am):
    reais = am.descobrir_migrations(am.MIGRATIONS)
    assert {m.versao: m.checksum for m in reais} == am.CHECKSUMS_APROVADOS


def test_statements_da_migration_08_real(am):
    reais = am.descobrir_migrations(am.MIGRATIONS)
    alvo = next(m for m in reais if m.versao == am.VERSAO_08)
    comandos = am._statements(am._sql_da_migration(alvo), alvo.dados)
    assert len(comandos) == 41
    assert any("create unique index" in comando.lower() for comando in comandos)
    assert any("create or replace function fiscal.create_note" in comando.lower() for comando in comandos)


MIGRATION_08 = (
    RAIZ
    / "fiscal"
    / "supabase"
    / "migrations"
    / "20261207180000_fiscal_08_client_line_id.sql"
)
GITATTRIBUTES = RAIZ / ".gitattributes"
HASH_08_LF = "94543f919517e28c83d753e5663f40742525311de3bacf5a9059726cb01afd19"


def _migration_temporaria(am, tmp_path: Path, dados: bytes):
    pasta = tmp_path / "migrations"
    pasta.mkdir()
    (pasta / f"{V08}_fiscal_08_teste.sql").write_bytes(dados)
    return am.descobrir_migrations(pasta)[0]


def test_eol_01_migration_08_usa_somente_lf():
    dados = MIGRATION_08.read_bytes()
    assert b"\n" in dados
    assert b"\r\n" not in dados
    assert b"\r" not in dados
    assert dados.endswith(b"\n")


def test_eol_02_hash_lf_confere_com_allowlist(am):
    alvo = next(m for m in am.descobrir_migrations(am.MIGRATIONS) if m.versao == V08)
    assert alvo.checksum == hashlib.sha256(alvo.dados).hexdigest()
    assert alvo.checksum == HASH_08_LF
    assert alvo.checksum == am.CHECKSUMS_APROVADOS[V08]


def test_eol_03_copia_crlf_tem_hash_diferente_e_e_recusada(tmp_path, am):
    lf = MIGRATION_08.read_bytes()
    crlf = lf.replace(b"\n", b"\r\n")
    assert b"\r\n" in crlf
    migration = _migration_temporaria(am, tmp_path, crlf)
    assert migration.checksum != am.CHECKSUMS_APROVADOS[V08]
    with pytest.raises(am.RunnerError, match="diverge do checksum aprovado"):
        am.validar_checksum_aprovado(migration, migration.checksum)


def test_eol_04_alteracao_de_conteudo_alem_de_eol_e_recusada(tmp_path, am):
    lf = MIGRATION_08.read_bytes()
    alterado = lf.replace(b"create unique index", b"create unique index /* EOL-04 */", 1)
    assert alterado != lf
    migration = _migration_temporaria(am, tmp_path, alterado)
    assert migration.checksum != am.CHECKSUMS_APROVADOS[V08]
    with pytest.raises(am.RunnerError, match="diverge do checksum aprovado"):
        am.validar_checksum_aprovado(migration, migration.checksum)


def test_eol_05_gitattributes_forca_text_e_lf_sem_regra_global():
    linhas = [
        linha.strip()
        for linha in GITATTRIBUTES.read_text(encoding="utf-8").splitlines()
        if linha.strip() and not linha.strip().startswith("#")
    ]
    regra = (
        "fiscal/supabase/migrations/20261207180000_fiscal_08_client_line_id.sql "
        "text eol=lf"
    )
    assert regra in linhas
    assert not any(linha.startswith("*") for linha in linhas)


def test_eol_05_git_check_attr_confirma_text_e_lf():
    git = shutil.which("git")
    if git is None:
        pytest.skip("git indisponivel")
    rel = "fiscal/supabase/migrations/20261207180000_fiscal_08_client_line_id.sql"
    saida = subprocess.run(
        [git, "check-attr", "text", "eol", "--", rel],
        cwd=RAIZ,
        capture_output=True,
        text=True,
        check=True,
    )
    linhas = {linha.strip() for linha in saida.stdout.splitlines()}
    assert f"{rel}: text: set" in linhas
    assert f"{rel}: eol: lf" in linhas


def test_eol_06_verificacao_de_assinaturas_permanece_aprovada(am):
    assert len(am.FUNCOES_08) == 10
    am.verificar_migration_08(_cursor_08())
    fonte = (RAIZ / "fiscal" / "scripts" / "apply_migrations.py").read_text(
        encoding="utf-8"
    )
    assert "pg_get_function_identity_arguments" not in fonte
    assert "p.proargtypes" in fonte


# ---------------------------------------------------------------------------
# Destino, TLS e sanitizacao
# ---------------------------------------------------------------------------


def _params(**alteracoes):
    base = {
        "host": f"db.{REF}.supabase.co",
        "port": "5432",
        "user": "postgres",
        "sslmode": "require",
        "password": "segredo-super-secreto",
    }
    base.update(alteracoes)
    return base


def test_destino_direto_correto(am):
    destino = am.validar_destino(_params(), REF, REGIAO)
    assert destino.host == f"db.{REF}.supabase.co"
    assert destino.pooler is False
    assert destino.regiao_verificada is False
    assert "confirmada pelo operador" in destino.descricao()
    assert "segredo-super-secreto" not in repr(destino)


def test_project_ref_divergente_falha(am):
    with pytest.raises(am.RunnerError, match="--ref diverge"):
        am.validar_destino(_params(), "outroref", REGIAO)


def test_dbname_divergente_falha(am):
    with pytest.raises(am.RunnerError, match="dbname"):
        am.validar_destino(_params(dbname="outro"), REF, REGIAO)


def test_host_arbitrario_com_username_do_ref_falha(am):
    parametros = _params(
        host="evil.example.com",
        user=f"postgres.{REF}",
    )
    with pytest.raises(am.RunnerError, match="endpoint Supabase permitido"):
        am.validar_destino(parametros, REF, REGIAO)


def test_pooler_valido(am):
    destino = am.validar_destino(
        _params(
            host=f"aws-0-{REGIAO}.pooler.supabase.com",
            port="5432",
            user=f"postgres.{REF}",
            sslmode="verify-full",
        ),
        REF,
        REGIAO,
    )
    assert destino.pooler is True
    assert destino.regiao_verificada is True
    assert "comprovada pelo hostname" in destino.descricao()


def test_pooler_transaction_mode_6543_falha(am):
    with pytest.raises(am.RunnerError, match="transaction mode"):
        am.validar_destino(
            _params(
                host=f"aws-0-{REGIAO}.pooler.supabase.com",
                port="6543",
                user=f"postgres.{REF}",
            ),
            REF,
            REGIAO,
        )


def test_pooler_com_regiao_errada_falha(am):
    with pytest.raises(am.RunnerError, match="regiao do pooler"):
        am.validar_destino(
            _params(
                host="aws-0-us-east-1.pooler.supabase.com",
                port="5432",
                user=f"postgres.{REF}",
            ),
            REF,
            REGIAO,
        )


def test_pooler_sem_project_ref_no_username_falha(am):
    with pytest.raises(am.RunnerError, match="username do pooler"):
        am.validar_destino(
            _params(
                host=f"aws-0-{REGIAO}.pooler.supabase.com",
                port="5432",
                user="postgres",
            ),
            REF,
            REGIAO,
        )


def test_pooler_com_username_ambiguo_falha(am):
    with pytest.raises(am.RunnerError, match="username do pooler"):
        am.validar_destino(
            _params(
                host=f"aws-0-{REGIAO}.pooler.supabase.com",
                port="5432",
                user=f"evil.postgres.{REF}",
            ),
            REF,
            REGIAO,
        )


def test_tls_ausente_ou_inseguro_falha(am):
    for modo in (None, "", "disable", "allow", "prefer"):
        parametros = _params()
        if modo is None:
            parametros.pop("sslmode")
        else:
            parametros["sslmode"] = modo
        with pytest.raises(am.RunnerError, match="TLS obrigatoria"):
            am.validar_destino(parametros, REF, REGIAO)


def test_uri_sem_tls_falha_e_nao_vaza_senha(am):
    uri = f"postgresql://postgres:segredo-super-secreto@db.{REF}.supabase.co:5432/postgres"
    parametros = am._env.parametros(uri, REF)
    with pytest.raises(am.RunnerError, match="TLS obrigatoria") as erro:
        am.validar_destino(parametros, REF, REGIAO)
    assert "segredo-super-secreto" not in str(erro.value)


@pytest.mark.parametrize("regiao", [None, "", "us-east-1", "SA-EAST-1"])
def test_regiao_exige_confirmacao_exata(am, regiao):
    with pytest.raises(am.RunnerError, match="--region"):
        am.validar_destino(_params(), REF, regiao)


def test_limpar_redige_uri_e_senha():
    am = _modulo()
    texto = f"erro em postgresql://postgres:segredo@db.{REF}.supabase.co/db senha=segredo"
    limpo = am._limpar(texto, "segredo")
    assert "segredo" not in limpo
    assert "postgresql://" not in limpo


def test_consultas_sql_do_runner_sao_parseaveis():
    """Valida a sintaxe das consultas literais sem executar SQL nem conectar."""
    am = _modulo()
    parser = pytest.importorskip("pglast").parser
    fonte = (RAIZ / "fiscal" / "scripts" / "apply_migrations.py").read_text(
        encoding="utf-8"
    )
    arvore = ast.parse(fonte)
    consultas = []
    for no in ast.walk(arvore):
        if (
            isinstance(no, ast.Call)
            and isinstance(no.func, ast.Attribute)
            and no.func.attr == "execute"
            and no.args
            and isinstance(no.args[0], ast.Constant)
            and isinstance(no.args[0].value, str)
        ):
            consultas.append(no.args[0].value)
    assert consultas
    for sql in consultas:
        if "%s" in sql:
            continue
        parser.parse_sql(sql)
    assert "supabase_migrations" not in fonte
    assert "fiscal.schema_migrations" in fonte
    assert "pg_get_function_identity_arguments" not in fonte
    assert "p.proargtypes" in fonte
    assert "to_regtype('pg_catalog.uuid')" in fonte


# ---------------------------------------------------------------------------
# Dry-run
# ---------------------------------------------------------------------------


def test_dry_run_nao_executa_ddl_nem_insere_ledger(cenario, am, capsys):
    ledger = _ledger(am, cenario, VERSOES[:7])
    conn = FakeConn(_combinar(RoteadorLedger(ledger)))
    plano = am.executar_dry_run(conn, cenario, only=V08, all_pending=False)
    saida = capsys.readouterr().out
    assert [m.versao for m in plano.migrations] == [V08]
    assert "dry-run" in saida
    assert "nenhuma alteracao" in saida
    assert cenario[-1].checksum in saida
    assert len(cenario[-1].checksum) == 64
    assert not any("a212:ledger_insert" in sql for sql in conn.sqls)
    assert not any(
        palavra in sql.lower()
        for sql in conn.sqls
        for palavra in ("insert into fiscal.schema_migrations", "create table", "alter table")
    )
    assert any(evento[0] == "commit" for evento in conn.eventos)
    assert not any(evento[0] == "rollback" for evento in conn.eventos)


def test_dry_run_valida_ledger_inconsistente(cenario, am):
    ledger = _ledger(am, cenario, VERSOES[:7])
    ledger[0] = am.LedgerRow(ledger[0].versao, ledger[0].nome, "c" * 64)
    conn = FakeConn(RoteadorLedger(ledger))
    with pytest.raises(am.RunnerError, match="checksum divergente"):
        am.executar_dry_run(conn, cenario, only=V08, all_pending=False)


# ---------------------------------------------------------------------------
# Aplicacao e transacoes
# ---------------------------------------------------------------------------


def _conn_aplicacao(am, cenario, ledger, *, erro_em=None, dados_08=None):
    roteador = _combinar(
        RoteadorLedger(ledger),
        _roteador(dados_08 or _dados_08()),
    )
    return FakeConn(roteador, erro_em=erro_em)


def test_apply_only_aplica_exatamente_uma_migration(cenario, am):
    ledger = _ledger(am, cenario, VERSOES[:7])
    conn = _conn_aplicacao(am, cenario, ledger)
    plano = am.Plano((cenario[-1],), tuple(ledger), "only")
    am.executar_apply(conn, cenario, plano, ledger)

    inserts = [sql for sql in conn.sqls if "a212:ledger_insert" in sql]
    assert len(inserts) == 1
    ddl = [sql for sql in conn.sqls if "create table teste_8" in sql]
    assert len(ddl) == 1
    inicios = [i for i, evento in enumerate(conn.eventos) if evento[0] == "begin"]
    commits = [i for i, evento in enumerate(conn.eventos) if evento[0] == "commit"]
    assert len(inicios) == 1
    assert len(commits) == 1
    indice_ddl = conn.eventos.index(("sql", ddl[0]))
    indice_insert = conn.eventos.index(("sql", inserts[0]))
    assert inicios[0] < indice_ddl < indice_insert < commits[0]
    assert not any(evento[0] == "rollback" for evento in conn.eventos)
    assert len(conn.roteador("a212:ledger_linhas", None)) == 8


def test_all_pending_usa_transacao_independente_por_migration(cenario, am):
    ledger = _ledger(am, cenario, VERSOES[:6])
    conn = _conn_aplicacao(am, cenario, ledger)
    plano = am.Plano((cenario[6], cenario[7]), tuple(ledger), "all-pending")
    am.executar_apply(conn, cenario, plano, ledger)

    inicios = [i for i, evento in enumerate(conn.eventos) if evento[0] == "begin"]
    commits = [i for i, evento in enumerate(conn.eventos) if evento[0] == "commit"]
    inserts = [sql for sql in conn.sqls if "a212:ledger_insert" in sql]
    assert len(inicios) == 2
    assert len(commits) == 2
    assert len(inserts) == 2
    assert inicios[0] < commits[0] < inicios[1] < commits[1]
    assert len(conn.roteador("a212:ledger_linhas", None)) == 8


def test_erro_no_ddl_provoca_rollback(cenario, am):
    ledger = _ledger(am, cenario, VERSOES[:7])
    conn = _conn_aplicacao(
        am,
        cenario,
        ledger,
        erro_em=lambda sql: "create table teste_8" in sql,
    )
    plano = am.Plano((cenario[-1],), tuple(ledger), "only")
    with pytest.raises(RuntimeError, match="falha simulada"):
        am.executar_apply(conn, cenario, plano, ledger)
    assert any(evento[0] == "rollback" for evento in conn.eventos)
    assert not any(evento[0] == "commit" for evento in conn.eventos)
    assert not any("a212:ledger_insert" in sql for sql in conn.sqls)


def test_erro_no_insert_do_ledger_provoca_rollback(cenario, am):
    ledger = _ledger(am, cenario, VERSOES[:7])
    conn = _conn_aplicacao(
        am,
        cenario,
        ledger,
        erro_em=lambda sql: "a212:ledger_insert" in sql,
    )
    plano = am.Plano((cenario[-1],), tuple(ledger), "only")
    with pytest.raises(RuntimeError, match="falha simulada"):
        am.executar_apply(conn, cenario, plano, ledger)
    assert any(evento[0] == "rollback" for evento in conn.eventos)
    assert not any(evento[0] == "commit" for evento in conn.eventos)


def test_erro_na_verificacao_08_provoca_rollback(cenario, am):
    ledger = _ledger(am, cenario, VERSOES[:7])
    dados = _dados_08()
    dados["a212:coluna"] = []
    conn = _conn_aplicacao(am, cenario, ledger, dados_08=dados)
    plano = am.Plano((cenario[-1],), tuple(ledger), "only")
    with pytest.raises(am.VerificacaoError, match="client_line_id ausente"):
        am.executar_apply(conn, cenario, plano, ledger)
    assert any(evento[0] == "rollback" for evento in conn.eventos)
    assert not any(evento[0] == "commit" for evento in conn.eventos)
    assert any("a212:ledger_insert" in sql for sql in conn.sqls)


def test_ledger_mudou_entre_preflight_e_apply_aborta(cenario, am):
    ledger = _ledger(am, cenario, VERSOES[:7])
    conn = _conn_aplicacao(am, cenario, ledger)
    plano = am.Plano((cenario[-1],), tuple(ledger), "only")
    with pytest.raises(am.RunnerError, match="ledger mudou"):
        am.executar_apply(conn, cenario, plano, ledger[:-1])
    assert not any("a212:ledger_insert" in sql for sql in conn.sqls)


# ---------------------------------------------------------------------------
# Advisory lock
# ---------------------------------------------------------------------------


def test_lock_adquirido(am):
    conn = FakeConn(_roteador({"pg_try_advisory_lock": [(True,)]}))
    with conn.cursor() as cur:
        am._adquirir_lock(cur)


def test_lock_ocupado_recusa(am):
    conn = FakeConn(_roteador({"pg_try_advisory_lock": [(False,)]}))
    with conn.cursor() as cur:
        with pytest.raises(am.RunnerError, match="outro runner"):
            am._adquirir_lock(cur)


def test_lock_liberado_em_sucesso(am):
    conn = FakeConn(
        _roteador(
            {
                "pg_try_advisory_lock": [(True,)],
                "pg_advisory_unlock": [(True,)],
            }
        )
    )
    chamadas = []

    def funcao():
        chamadas.append("funcao")
        return 7

    assert am.executar_com_lock(conn, funcao) == 7
    assert chamadas == ["funcao"]
    assert "pg_try_advisory_lock" in conn.sqls[0]
    assert "pg_advisory_unlock" in conn.sqls[-1]


def test_lock_liberado_apos_excecao(am):
    conn = FakeConn(
        _roteador(
            {
                "pg_try_advisory_lock": [(True,)],
                "pg_advisory_unlock": [(True,)],
            }
        )
    )

    def funcao():
        raise ValueError("falha")

    with pytest.raises(ValueError, match="falha"):
        am.executar_com_lock(conn, funcao)
    assert any("pg_advisory_unlock" in sql for sql in conn.sqls)


def test_lock_nao_tenta_unlock_com_conexao_fechada(am):
    conn = FakeConn()
    conn.closed = 1
    am._liberar_lock(conn)
    assert conn.sqls == []


def test_lock_exige_autocommit(am):
    conn = FakeConn()
    conn.autocommit = False
    with pytest.raises(am.RunnerError, match="autocommit"):
        am.executar_com_lock(conn, lambda: None)


def test_lock_unlock_false_avisa(am, capsys):
    conn = FakeConn(
        _roteador(
            {
                "pg_try_advisory_lock": [(True,)],
                "pg_advisory_unlock": [(False,)],
            }
        )
    )
    am.executar_com_lock(conn, lambda: None)
    assert "pg_advisory_unlock retornou false" in capsys.readouterr().err


class FakeCursorFetchErro(FakeCursor):
    def fetchone(self):
        if self.conn.sqls and "pg_try_advisory_lock" in self.conn.sqls[-1]:
            raise RuntimeError("falha simulada no fetchone do lock")
        return super().fetchone()


class FakeConnFetchErro(FakeConn):
    def cursor(self):
        return FakeCursorFetchErro(self)


def test_lock_com_fetchone_falhando_tenta_unlock(am):
    conn = FakeConnFetchErro(
        _roteador(
            {
                "pg_try_advisory_lock": [(True,)],
                "pg_advisory_unlock": [(True,)],
            }
        )
    )
    with pytest.raises(RuntimeError, match="fetchone do lock"):
        am.executar_com_lock(conn, lambda: None)
    assert any("pg_advisory_unlock" in sql for sql in conn.sqls)


def test_lock_falha_ao_liberar_nao_mascara_excecao(am, capsys):
    conn = FakeConn(
        _roteador({"pg_try_advisory_lock": [(True,)]}),
        erro_em=lambda sql: "pg_advisory_unlock" in sql,
    )

    def funcao():
        raise ValueError("falha de negocio")

    with pytest.raises(ValueError, match="falha de negocio"):
        am.executar_com_lock(conn, funcao)
    assert "falha ao liberar advisory lock" in capsys.readouterr().err


# ---------------------------------------------------------------------------
# Verificacao da Migration 08
# ---------------------------------------------------------------------------


def test_verificacao_08_correta(am):
    am.verificar_migration_08(_cursor_08())


def test_verificacao_08_reconhece_nomes_e_funcoes_sem_argumentos(am):
    funcoes = {linha[1]: linha for linha in _dados_08()["a212:funcoes"]}
    assert funcoes["canonical_jsonb"][4] == ["p_value"]
    assert funcoes["create_note"][4] == [
        "p_client_id",
        "p_content",
        "p_supersedes_id",
    ]
    for guard in (
        "guard_trade_client_line",
        "guard_trade_note_insert",
        "guard_note_insert",
    ):
        assert funcoes[guard][2] == []
        assert funcoes[guard][4] is None
    am.verificar_migration_08(_cursor_08())


def test_verificacao_08_coluna_ausente(am):
    with pytest.raises(am.VerificacaoError, match="client_line_id ausente"):
        am.verificar_migration_08(_cursor_08(lambda d: d.update({"a212:coluna": []})))


def test_verificacao_08_tipo_incorreto(am):
    with pytest.raises(am.VerificacaoError, match="esperado uuid"):
        am.verificar_migration_08(
            _cursor_08(lambda d: d.update({"a212:coluna": [("text", "YES", None)]}))
        )


def test_verificacao_08_default_inesperado(am):
    with pytest.raises(am.VerificacaoError, match="default inesperado"):
        am.verificar_migration_08(
            _cursor_08(lambda d: d.update({"a212:coluna": [("uuid", "YES", "gen_random_uuid()")]}))
        )


def test_verificacao_08_coluna_nao_nullable(am):
    with pytest.raises(am.VerificacaoError, match="deveria ser nullable"):
        am.verificar_migration_08(
            _cursor_08(lambda d: d.update({"a212:coluna": [("uuid", "NO", None)]}))
        )


def test_verificacao_08_indice_nao_unico(am):
    def mutar(d):
        d["a212:indice"] = [(False, True, True, True, "(client_line_id IS NOT NULL)", ["owner_id", "client_line_id"])]

    with pytest.raises(am.VerificacaoError, match="nao e unico"):
        am.verificar_migration_08(_cursor_08(mutar))


def test_verificacao_08_indice_sem_predicado(am):
    def mutar(d):
        d["a212:indice"] = [(True, True, True, False, None, ["owner_id", "client_line_id"])]

    with pytest.raises(am.VerificacaoError, match="nao e parcial"):
        am.verificar_migration_08(_cursor_08(mutar))


def test_verificacao_08_indice_com_predicado_errado(am):
    def mutar(d):
        d["a212:indice"] = [(True, True, True, True, "(owner_id IS NOT NULL)", ["owner_id", "client_line_id"])]

    with pytest.raises(am.VerificacaoError, match="predicado do indice"):
        am.verificar_migration_08(_cursor_08(mutar))


def test_verificacao_08_indice_com_colunas_erradas(am):
    def mutar(d):
        d["a212:indice"] = [(True, True, True, True, "(client_line_id IS NOT NULL)", ["client_line_id", "owner_id"])]

    with pytest.raises(am.VerificacaoError, match="colunas do indice"):
        am.verificar_migration_08(_cursor_08(mutar))


def test_verificacao_08_trigger_ausente(am):
    def mutar(d):
        d["a212:triggers"] = [linha for linha in d["a212:triggers"] if linha[1] != "trades_client_line_guard"]

    with pytest.raises(am.VerificacaoError, match="trigger ausente"):
        am.verificar_migration_08(_cursor_08(mutar))


def test_verificacao_08_trigger_desabilitado(am):
    def mutar(d):
        d["a212:triggers"][0] = d["a212:triggers"][0][:2] + ("D",) + d["a212:triggers"][0][3:]

    with pytest.raises(am.VerificacaoError, match="trigger desabilitado"):
        am.verificar_migration_08(_cursor_08(mutar))


def test_verificacao_08_trigger_aponta_para_funcao_errada(am):
    def mutar(d):
        d["a212:triggers"][0] = (
            "trades", "trades_client_line_guard", "O", "fiscal", "outra_funcao",
            23, 0, False, False, None,
        )

    with pytest.raises(am.VerificacaoError, match="aponta para"):
        am.verificar_migration_08(_cursor_08(mutar))


def test_verificacao_08_notes_guard_insert_ausente(am):
    def mutar(d):
        d["a212:triggers"] = [
            linha for linha in d["a212:triggers"] if linha[1] != "notes_guard_insert"
        ]

    with pytest.raises(am.VerificacaoError, match="notes_guard_insert"):
        am.verificar_migration_08(_cursor_08(mutar))


def test_verificacao_08_notes_lines_complete_nao_deferrable(am):
    def mutar(d):
        for indice, linha in enumerate(d["a212:triggers"]):
            if linha[1] == "notes_lines_complete":
                d["a212:triggers"][indice] = (
                    linha[0], linha[1], linha[2], linha[3], linha[4],
                    linha[5], linha[6], False, linha[8], linha[9],
                )

    with pytest.raises(am.VerificacaoError, match="deferrable"):
        am.verificar_migration_08(_cursor_08(mutar))


def test_verificacao_08_trigger_com_when_inesperado(am):
    def mutar(d):
        d["a212:triggers"][0] = (
            "trades", "trades_client_line_guard", "O", "fiscal", "guard_trade_client_line",
            23, 0, False, False, "false",
        )

    with pytest.raises(am.VerificacaoError, match="WHEN inesperado"):
        am.verificar_migration_08(_cursor_08(mutar))


def test_verificacao_08_trigger_com_tgtype_errado(am):
    def mutar(d):
        d["a212:triggers"][1] = (
            "trades", "trades_note_insert_guard", "O", "fiscal", "guard_trade_note_insert",
            23, 0, False, False, None,
        )

    with pytest.raises(am.VerificacaoError, match="tgtype"):
        am.verificar_migration_08(_cursor_08(mutar))


def test_verificacao_08_assinatura_incorreta(am):
    def mutar(d):
        linhas = list(d["a212:funcoes"])
        linhas = [linha for linha in linhas if linha[1] != "create_note"]
        linhas.append(_funcao("create_note", ("uuid", "jsonb"), ["p_client_id", "p_content"], "jsonb", False, ["search_path="], 0, "v", "plpgsql", ["postgres", "authenticated"]))
        d["a212:funcoes"] = linhas

    with pytest.raises(am.VerificacaoError, match="funcao ausente"):
        am.verificar_migration_08(_cursor_08(mutar))


def test_verificacao_08_overload_inesperado(am):
    def mutar(d):
        linhas = list(d["a212:funcoes"])
        linhas.append(_funcao("create_note", ("uuid", "jsonb"), ["p_client_id", "p_content"], "jsonb", False, ["search_path="], 0, "v", "plpgsql", ["postgres"]))
        d["a212:funcoes"] = linhas

    with pytest.raises(am.VerificacaoError, match="overload inesperado"):
        am.verificar_migration_08(_cursor_08(mutar))


def test_verificacao_08_tipo_divergente(am):
    def mutar(d):
        linhas = list(d["a212:funcoes"])
        linhas = [linha for linha in linhas if linha[1] != "create_note"]
        linhas.append(_funcao("create_note", ("uuid", "text", "uuid"), ["p_client_id", "p_content", "p_supersedes_id"], "jsonb", False, ["search_path="], 1, "v", "plpgsql", ["postgres", "authenticated"]))
        d["a212:funcoes"] = linhas

    with pytest.raises(am.VerificacaoError, match=r"create_note\(uuid, text, uuid\)"):
        am.verificar_migration_08(_cursor_08(mutar))


def test_verificacao_08_ordem_divergente(am):
    def mutar(d):
        linhas = list(d["a212:funcoes"])
        linhas = [linha for linha in linhas if linha[1] != "create_note"]
        linhas.append(_funcao("create_note", ("jsonb", "uuid", "uuid"), ["p_client_id", "p_content", "p_supersedes_id"], "jsonb", False, ["search_path="], 1, "v", "plpgsql", ["postgres", "authenticated"]))
        d["a212:funcoes"] = linhas

    with pytest.raises(am.VerificacaoError, match=r"create_note\(jsonb, uuid, uuid\)"):
        am.verificar_migration_08(_cursor_08(mutar))


def test_verificacao_08_argumento_adicional(am):
    def mutar(d):
        linhas = list(d["a212:funcoes"])
        linhas = [linha for linha in linhas if linha[1] != "create_note"]
        linhas.append(_funcao("create_note", ("uuid", "jsonb", "uuid", "text"), ["p_client_id", "p_content", "p_supersedes_id", "p_extra"], "jsonb", False, ["search_path="], 1, "v", "plpgsql", ["postgres", "authenticated"]))
        d["a212:funcoes"] = linhas

    with pytest.raises(am.VerificacaoError, match=r"create_note\(uuid, jsonb, uuid, text\)"):
        am.verificar_migration_08(_cursor_08(mutar))


def test_verificacao_08_funcao_ausente(am):
    def mutar(d):
        d["a212:funcoes"] = [
            linha for linha in d["a212:funcoes"] if linha[1] != "canonical_jsonb"
        ]

    with pytest.raises(am.VerificacaoError, match=r"funcao ausente: canonical_jsonb\(jsonb\)"):
        am.verificar_migration_08(_cursor_08(mutar))


def test_verificacao_08_funcao_em_outro_schema_nao_satisfaz(am):
    def mutar(d):
        linhas = [linha for linha in d["a212:funcoes"] if linha[1] != "canonical_jsonb"]
        linhas.append(_funcao("canonical_jsonb", ("jsonb",), ["p_value"], "jsonb", False, ["search_path="], 0, "i", "plpgsql", ["postgres", "authenticated"], schema="public"))
        d["a212:funcoes"] = linhas

    with pytest.raises(am.VerificacaoError, match=r"funcao ausente: canonical_jsonb\(jsonb\)"):
        am.verificar_migration_08(_cursor_08(mutar))


def test_verificacao_08_funcao_em_outro_schema_nao_e_overload(am):
    def mutar(d):
        d["a212:funcoes"].append(
            _funcao("canonical_jsonb", ("jsonb",), ["p_value"], "jsonb", False, ["search_path="], 0, "i", "plpgsql", ["postgres", "authenticated"], schema="public")
        )

    am.verificar_migration_08(_cursor_08(mutar))


def test_verificacao_08_oids_inconsistentes(am):
    def mutar(d):
        d["a212:funcoes"] = [
            tuple(linha[:3]) + ([],) + tuple(linha[4:])
            if linha[1] == "canonical_jsonb"
            else linha
            for linha in d["a212:funcoes"]
        ]

    with pytest.raises(am.VerificacaoError, match="metadados de argumentos"):
        am.verificar_migration_08(_cursor_08(mutar))


def test_verificacao_08_search_path_incorreto(am):
    def mutar(d):
        linhas = list(d["a212:funcoes"])
        linhas[0] = _funcao("guard_trade_client_line", (), [], "trigger", False, ["search_path=public"], 0, "v", "plpgsql", ["postgres"])
        d["a212:funcoes"] = linhas

    with pytest.raises(am.VerificacaoError, match="search_path vazio"):
        am.verificar_migration_08(_cursor_08(mutar))


def test_verificacao_08_nome_de_argumento_incorreto(am):
    def mutar(d):
        d["a212:funcoes"] = [
            _funcao("create_note", ("uuid", "jsonb", "uuid"), ["client_id", "content", "supersedes_id"], "jsonb", False, ["search_path="], 1, "v", "plpgsql", ["postgres", "authenticated"])
            if linha[1] == "create_note"
            else linha
            for linha in d["a212:funcoes"]
        ]

    with pytest.raises(am.VerificacaoError, match="nomes de argumentos"):
        am.verificar_migration_08(_cursor_08(mutar))


def test_verificacao_08_default_ausente(am):
    def mutar(d):
        d["a212:funcoes"] = [
            _funcao("create_note", ("uuid", "jsonb", "uuid"), ["p_client_id", "p_content", "p_supersedes_id"], "jsonb", False, ["search_path="], 0, "v", "plpgsql", ["postgres", "authenticated"])
            if linha[1] == "create_note"
            else linha
            for linha in d["a212:funcoes"]
        ]

    with pytest.raises(am.VerificacaoError, match="defaults=0"):
        am.verificar_migration_08(_cursor_08(mutar))


def test_verificacao_08_default_adicional(am):
    def mutar(d):
        d["a212:funcoes"] = [
            _funcao("create_note", ("uuid", "jsonb", "uuid"), ["p_client_id", "p_content", "p_supersedes_id"], "jsonb", False, ["search_path="], 2, "v", "plpgsql", ["postgres", "authenticated"])
            if linha[1] == "create_note"
            else linha
            for linha in d["a212:funcoes"]
        ]

    with pytest.raises(am.VerificacaoError, match="defaults=2"):
        am.verificar_migration_08(_cursor_08(mutar))


def test_verificacao_08_retorno_incorreto(am):
    def mutar(d):
        d["a212:funcoes"] = [
            _funcao("canonical_jsonb", ("jsonb",), ["p_value"], "text", False, ["search_path="], 0, "i", "plpgsql", ["postgres", "authenticated"])
            if linha[1] == "canonical_jsonb"
            else linha
            for linha in d["a212:funcoes"]
        ]

    with pytest.raises(am.VerificacaoError, match="retorna text, esperado jsonb"):
        am.verificar_migration_08(_cursor_08(mutar))


def test_verificacao_08_security_definer_incorreto(am):
    def mutar(d):
        d["a212:funcoes"] = [
            _funcao("canonical_jsonb", ("jsonb",), ["p_value"], "jsonb", True, ["search_path="], 0, "i", "plpgsql", ["postgres", "authenticated"])
            if linha[1] == "canonical_jsonb"
            else linha
            for linha in d["a212:funcoes"]
        ]

    with pytest.raises(am.VerificacaoError, match="SECURITY DEFINER=True"):
        am.verificar_migration_08(_cursor_08(mutar))


def test_verificacao_08_guard_note_insert_sem_definer(am):
    def mutar(d):
        d["a212:funcoes"] = [
            _funcao("guard_note_insert", (), [], "trigger", False, ["search_path="], 0, "v", "plpgsql", ["postgres"])
            if linha[1] == "guard_note_insert"
            else linha
            for linha in d["a212:funcoes"]
        ]

    with pytest.raises(am.VerificacaoError, match="SECURITY DEFINER=False"):
        am.verificar_migration_08(_cursor_08(mutar))


@pytest.mark.parametrize("papel", ["anon", "public"])
def test_verificacao_08_grant_indevido_anon_ou_public(am, papel):
    def mutar(d):
        d["a212:funcoes"] = [
            _funcao("canonical_jsonb", ("jsonb",), ["p_value"], "jsonb", False, ["search_path="], 0, "i", "plpgsql", ["postgres", "authenticated", papel])
            if linha[1] == "canonical_jsonb"
            else linha
            for linha in d["a212:funcoes"]
        ]

    with pytest.raises(am.VerificacaoError, match="grant indevido"):
        am.verificar_migration_08(_cursor_08(mutar))


def test_verificacao_08_rls_desabilitado(am):
    def mutar(d):
        d["a212:rls"] = [("notes", True), ("trades", False)]

    with pytest.raises(am.VerificacaoError, match="RLS desabilitado"):
        am.verificar_migration_08(_cursor_08(mutar))


def test_verificacao_08_politica_ausente(am):
    def mutar(d):
        d["a212:politicas"] = [linha for linha in d["a212:politicas"] if linha[1] != "trades_update_own"]

    with pytest.raises(am.VerificacaoError, match="politica ausente"):
        am.verificar_migration_08(_cursor_08(mutar))


def test_verificacao_08_politica_enfraquecida(am):
    def mutar(d):
        d["a212:politicas"][0] = ("notes", "notes_select_own", "PERMISSIVE", ["authenticated"], "SELECT", "true", None)

    with pytest.raises(am.VerificacaoError, match="predicado restritivo"):
        am.verificar_migration_08(_cursor_08(mutar))


def test_verificacao_08_politica_com_or_amplia_acesso(am):
    def mutar(d):
        d["a212:politicas"][0] = (
            "notes",
            "notes_select_own",
            "PERMISSIVE",
            ["authenticated"],
            "SELECT",
            "(owner_id = ( SELECT auth.uid() AS uid)) OR true",
            None,
        )

    with pytest.raises(am.VerificacaoError, match="predicado restritivo"):
        am.verificar_migration_08(_cursor_08(mutar))



def test_verificacao_08_notes_update_irrf_restrita_ao_proprietario(am):
    def mutar(d):
        for indice, linha in enumerate(d["a212:politicas"]):
            if linha[1] == "notes_update_irrf_section":
                d["a212:politicas"][indice] = (
                    linha[0], linha[1], linha[2], linha[3], linha[4],
                    "true", linha[6],
                )

    with pytest.raises(am.VerificacaoError, match="predicado restritivo"):
        am.verificar_migration_08(_cursor_08(mutar))


def test_verificacao_08_update_com_with_check_amplo(am):
    def mutar(d):
        for indice, linha in enumerate(d["a212:politicas"]):
            if linha[1] == "trades_update_own":
                d["a212:politicas"][indice] = (
                    linha[0], linha[1], linha[2], linha[3], linha[4],
                    linha[5], "true",
                )

    with pytest.raises(am.VerificacaoError, match="with check"):
        am.verificar_migration_08(_cursor_08(mutar))


def test_verificacao_08_update_sem_with_check(am):
    def mutar(d):
        for indice, linha in enumerate(d["a212:politicas"]):
            if linha[1] == "trades_update_own":
                d["a212:politicas"][indice] = (
                    linha[0], linha[1], linha[2], linha[3], linha[4],
                    linha[5], None,
                )

    with pytest.raises(am.VerificacaoError, match="sem WITH CHECK"):
        am.verificar_migration_08(_cursor_08(mutar))


def test_verificacao_08_predicado_apenas_nao_nulo_nao_basta(am):
    def mutar(d):
        d["a212:politicas"][0] = (
            "notes", "notes_select_own", "PERMISSIVE", ["authenticated"], "SELECT",
            "owner_id IS NOT NULL AND auth.uid() IS NOT NULL", None,
        )

    with pytest.raises(am.VerificacaoError, match="predicado restritivo"):
        am.verificar_migration_08(_cursor_08(mutar))


def test_verificacao_08_predicado_comparacao_estrutural_estrita(am):
    def mutar(d):
        d["a212:politicas"][0] = (
            "notes", "notes_select_own", "PERMISSIVE", ["authenticated"], "SELECT",
            "(owner_id IS NOT NULL) = (auth.uid() IS NOT NULL)", None,
        )

    with pytest.raises(am.VerificacaoError, match="predicado restritivo"):
        am.verificar_migration_08(_cursor_08(mutar))


@pytest.mark.parametrize(
    "expressao",
    [
        "NOT (owner_id = auth.uid())",
        "(owner_id = auth.uid()) IS FALSE",
        "CASE WHEN true THEN true ELSE owner_id = auth.uid() END",
        "EXISTS (SELECT 1 FROM fiscal.notes n2 WHERE n2.owner_id = auth.uid())",
        "owner_id = auth.uid() AND owner_id IS NOT NULL",
    ],
)
def test_predicado_restritivo_rejeita_contexto_nao_restritivo(am, expressao):
    assert am._predicado_restritivo(expressao) is False


def test_verificacao_08_politica_com_not_rejeitada(am):
    def mutar(d):
        d["a212:politicas"][0] = (
            "notes", "notes_select_own", "PERMISSIVE", ["authenticated"], "SELECT",
            "NOT (owner_id = auth.uid())", None,
        )

    with pytest.raises(am.VerificacaoError, match="predicado restritivo"):
        am.verificar_migration_08(_cursor_08(mutar))


def test_verificacao_08_grant_de_tabela_indevido(am):
    def mutar(d):
        d["a212:grants_tabela"] = [
            ("notes", "authenticated", "SELECT"),
            ("trades", "authenticated", "DELETE,INSERT,SELECT,UPDATE"),
        ]

    with pytest.raises(am.VerificacaoError, match="grants de authenticated"):
        am.verificar_migration_08(_cursor_08(mutar))


def test_verificacao_08_grant_anon_em_tabela(am):
    def mutar(d):
        d["a212:grants_tabela"] = list(d["a212:grants_tabela"]) + [
            ("notes", "anon", "SELECT")
        ]

    with pytest.raises(am.VerificacaoError, match="grant indevido de anon"):
        am.verificar_migration_08(_cursor_08(mutar))


def test_verificacao_08_grant_anon_em_coluna(am):
    def mutar(d):
        d["a212:grants_colunas"] = [
            ("notes", "content", "anon", "SELECT")
        ]

    with pytest.raises(am.VerificacaoError, match="grant de coluna indevido"):
        am.verificar_migration_08(_cursor_08(mutar))


def test_verificacao_08_rpc_legado_create_note_sem_grant_authenticated(am):
    def mutar(d):
        d["a212:funcoes"] = [
            linha[:-1] + (["postgres", "authenticated"],)
            if linha[1] == "create_note"
            else linha
            for linha in d["a212:funcoes"]
        ]

    with pytest.raises(am.VerificacaoError, match="create_note nao deveria ter grant"):
        am.verificar_migration_08(_cursor_08(mutar))


@pytest.mark.parametrize("funcao", ["note_number_field", "sha256_text"])
def test_verificacao_08_funcao_auxiliar_sem_grant_authenticated(am, funcao):
    def mutar(d):
        linhas = []
        for linha in d["a212:funcoes"]:
            if linha[1] == funcao:
                linha = tuple(linha[:13]) + (["postgres"],)
            linhas.append(linha)
        d["a212:funcoes"] = linhas

    with pytest.raises(am.VerificacaoError, match="sem grant para authenticated"):
        am.verificar_migration_08(_cursor_08(mutar))


# ---------------------------------------------------------------------------
# Ledger (esquema) e verificacao read-only
# ---------------------------------------------------------------------------


def test_esquema_ledger_correto(cenario, am):
    ledger = _ledger(am, cenario, VERSOES[:7])
    conn = FakeConn(RoteadorLedger(ledger))
    with conn.cursor() as cur:
        am._validar_esquema_ledger(cur)


def test_esquema_ledger_ausente(cenario, am):
    conn = FakeConn(RoteadorLedger([], tipo=()))
    with conn.cursor() as cur:
        with pytest.raises(am.RunnerError, match="ledger fiscal.schema_migrations ausente"):
            am._validar_esquema_ledger(cur)


def test_esquema_ledger_coluna_ausente(cenario, am):
    colunas = [
        ("version", "text", "NO"),
        ("name", "text", "NO"),
        ("applied_at", "timestamp with time zone", "NO"),
    ]
    conn = FakeConn(RoteadorLedger([], colunas=colunas))
    with conn.cursor() as cur:
        with pytest.raises(am.RunnerError, match="coluna obrigatoria ausente"):
            am._validar_esquema_ledger(cur)


def test_esquema_ledger_pk_incorreta(cenario, am):
    conn = FakeConn(RoteadorLedger([], pk=[("name",)]))
    with conn.cursor() as cur:
        with pytest.raises(am.RunnerError, match="chave primaria inesperada"):
            am._validar_esquema_ledger(cur)


def test_esquema_ledger_duplicidade(cenario, am):
    conn = FakeConn(RoteadorLedger([], duplicadas=[(V01, 2)]))
    with conn.cursor() as cur:
        with pytest.raises(am.RunnerError, match="versao duplicada"):
            am._validar_esquema_ledger(cur)


def test_esquema_ledger_sem_rls(cenario, am):
    conn = FakeConn(RoteadorLedger([], tipo=[("r", False)]))
    with conn.cursor() as cur:
        with pytest.raises(am.RunnerError, match="RLS nao esta habilitado"):
            am._validar_esquema_ledger(cur)


def test_esquema_ledger_com_grant_indevido(cenario, am):
    conn = FakeConn(
        RoteadorLedger([], acl=[("authenticated", "SELECT")])
    )
    with conn.cursor() as cur:
        with pytest.raises(am.RunnerError, match="grants indevidos"):
            am._validar_esquema_ledger(cur)


def test_esquema_ledger_com_grant_de_coluna_indevido(cenario, am):
    conn = FakeConn(
        RoteadorLedger([], acl_colunas=[("anon", "version", "SELECT")])
    )
    with conn.cursor() as cur:
        with pytest.raises(am.RunnerError, match="grants de coluna indevidos"):
            am._validar_esquema_ledger(cur)


def test_esquema_ledger_com_politica_rls(cenario, am):
    conn = FakeConn(RoteadorLedger([], politicas=1))
    with conn.cursor() as cur:
        with pytest.raises(am.RunnerError, match="politicas de RLS"):
            am._validar_esquema_ledger(cur)


def test_verify_08_read_only(cenario, am, capsys):
    ledger = _ledger(am, cenario, VERSOES)
    conn = FakeConn(_combinar(RoteadorLedger(ledger), _roteador(_dados_08())))
    am.executar_verify(conn, cenario)
    saida = capsys.readouterr().out
    assert "verificacao_08: ok" in saida
    assert cenario[-1].checksum in saida
    assert not any("a212:ledger_insert" in sql for sql in conn.sqls)


def test_verify_08_nao_registrada_falha(cenario, am):
    ledger = _ledger(am, cenario, VERSOES[:7])
    conn = FakeConn(_combinar(RoteadorLedger(ledger), _roteador(_dados_08())))
    with pytest.raises(am.RunnerError, match="nao esta registrada"):
        am.executar_verify(conn, cenario)


def test_verify_08_com_lacuna_anterior_falha(cenario, am):
    ledger = _ledger(am, cenario, VERSOES[:6] + [V08])
    conn = FakeConn(_combinar(RoteadorLedger(ledger), _roteador(_dados_08())))
    with pytest.raises(am.RunnerError, match="anterior nao registrada"):
        am.executar_verify(conn, cenario)


# ---------------------------------------------------------------------------
# CLI e fluxo principal com conexao falsa
# ---------------------------------------------------------------------------


def _args(am, *extra):
    return am._parse_args(
        [
            "--ref",
            REF,
            "--region",
            REGIAO,
            *extra,
        ]
    )


def test_cli_exige_modo_explicito(am):
    with pytest.raises(SystemExit):
        am._parse_args(["--ref", REF, "--region", REGIAO])


def test_cli_recusa_apply_e_dry_run_juntos(am):
    with pytest.raises(SystemExit):
        am._parse_args(
            [
                "--ref",
                REF,
                "--region",
                REGIAO,
                "--apply",
                "--dry-run",
                "--only",
                V08,
                "--checksum",
                "a" * 64,
            ]
        )


def test_validar_argumentos_apply_completo(am):
    args = _args(
        am,
        "--apply",
        "--only",
        V08,
        "--checksum",
        "a" * 64,
        "--confirm-target",
        f"{REF}@{REGIAO}",
    )
    am._validar_argumentos(args)


def test_validar_argumentos_apply_sem_confirmacao_falha(am):
    args = _args(am, "--apply", "--only", V08, "--checksum", "a" * 64)
    with pytest.raises(am.RunnerError, match="confirmacao explicita"):
        am._validar_argumentos(args)


def test_validar_argumentos_confirmacao_errada_falha(am):
    args = _args(
        am,
        "--apply",
        "--only",
        V08,
        "--checksum",
        "a" * 64,
        "--confirm-target",
        "outro@sa-east-1",
    )
    with pytest.raises(am.RunnerError, match="confirmacao explicita"):
        am._validar_argumentos(args)


def test_validar_argumentos_only_sem_checksum_falha(am):
    args = _args(am, "--dry-run", "--only", V08)
    with pytest.raises(am.RunnerError, match="checksum"):
        am._validar_argumentos(args)


def test_validar_argumentos_checksum_curto_falha(am):
    args = _args(am, "--dry-run", "--only", V08, "--checksum", "a" * 12)
    with pytest.raises(am.RunnerError, match="malformado"):
        am._validar_argumentos(args)


def test_validar_argumentos_all_pending_com_checksum_falha(am):
    args = _args(am, "--dry-run", "--all-pending", "--checksum", "a" * 64)
    with pytest.raises(am.RunnerError, match="nao se aplica"):
        am._validar_argumentos(args)


def test_validar_argumentos_verify_com_selecao_falha(am):
    args = _args(am, "--verify", "--only", V08)
    with pytest.raises(am.RunnerError, match="nao aceita"):
        am._validar_argumentos(args)


def test_validar_argumentos_ref_divergente_falha(am):
    args = am._parse_args(
        ["--ref", "outro", "--region", REGIAO, "--verify"]
    )
    with pytest.raises(am.RunnerError, match="--ref diverge"):
        am._validar_argumentos(args)


def test_validar_argumentos_regiao_ausente_falha(am):
    args = am._parse_args(["--ref", REF, "--verify"])
    with pytest.raises(am.RunnerError, match="--region"):
        am._validar_argumentos(args)


def _preparar_main(am, monkeypatch, tmp_path, ledger_linhas, *, dados_08=None, erro_connect=None):
    migrations = _criar_migracoes(tmp_path)
    _pin(am, monkeypatch, migrations)
    monkeypatch.setattr(am, "MIGRATIONS", tmp_path / "migrations")
    monkeypatch.setattr(am, "_segredo", lambda args: "segredo-super-secreto")
    monkeypatch.setattr(
        am._env,
        "parametros",
        lambda valor, ref: _params(),
    )
    roteador = _combinar(
        RoteadorLedger(ledger_linhas),
        _roteador(
            {
                "pg_try_advisory_lock": [(True,)],
                "pg_advisory_unlock": [(True,)],
            }
        ),
        _roteador(dados_08 or _dados_08()),
    )
    conn = FakeConn(roteador)

    def conectar(**kwargs):
        if erro_connect:
            raise erro_connect
        return conn

    monkeypatch.setattr(am.psycopg, "connect", conectar)
    return conn, migrations


def test_main_dry_run_nao_aplica(am, monkeypatch, tmp_path, capsys):
    migrations = _criar_migracoes(tmp_path)
    _pin(am, monkeypatch, migrations)
    ledger = _ledger(am, migrations, VERSOES[:7])
    conn, _ = _preparar_main(am, monkeypatch, tmp_path, ledger)
    codigo = am.main(
        [
            "--ref",
            REF,
            "--region",
            REGIAO,
            "--dry-run",
            "--only",
            V08,
            "--checksum",
            migrations[-1].checksum,
        ]
    )
    assert codigo == 0
    saida = capsys.readouterr().out
    assert "dry-run" in saida
    assert migrations[-1].checksum in saida
    assert not any("a212:ledger_insert" in sql for sql in conn.sqls)
    assert not any("create table teste_8" in sql for sql in conn.sqls)


def test_main_apply_aplica_uma_migration(am, monkeypatch, tmp_path, capsys):
    migrations = _criar_migracoes(tmp_path)
    _pin(am, monkeypatch, migrations)
    ledger = _ledger(am, migrations, VERSOES[:7])
    conn, _ = _preparar_main(am, monkeypatch, tmp_path, ledger)
    codigo = am.main(
        [
            "--ref",
            REF,
            "--region",
            REGIAO,
            "--apply",
            "--only",
            V08,
            "--checksum",
            migrations[-1].checksum,
            "--confirm-target",
            f"{REF}@{REGIAO}",
        ]
    )
    assert codigo == 0
    saida = capsys.readouterr().out
    assert "aplicada: " + V08 in saida
    assert migrations[-1].checksum in saida
    assert any("a212:ledger_insert" in sql for sql in conn.sqls)
    assert any("create table teste_8" in sql for sql in conn.sqls)


def test_main_all_pending_aplica_lote(am, monkeypatch, tmp_path, capsys):
    migrations = _criar_migracoes(tmp_path)
    _pin(am, monkeypatch, migrations)
    ledger = _ledger(am, migrations, VERSOES[:6])
    conn, _ = _preparar_main(am, monkeypatch, tmp_path, ledger)
    codigo = am.main(
        [
            "--ref",
            REF,
            "--region",
            REGIAO,
            "--apply",
            "--all-pending",
            "--confirm-target",
            f"{REF}@{REGIAO}",
        ]
    )
    assert codigo == 0
    saida = capsys.readouterr().out
    assert "transacoes independentes" in saida
    assert saida.count("aplicada: ") == 2
    assert len([sql for sql in conn.sqls if "a212:ledger_insert" in sql]) == 2


def test_main_credencial_invalida_vira_runner_error(
    am, monkeypatch, tmp_path, capsys
):
    migrations = _criar_migracoes(tmp_path)
    _pin(am, monkeypatch, migrations)
    monkeypatch.setattr(am, "MIGRATIONS", tmp_path / "migrations")
    chamadas = []

    def segredo_invalido(args):
        raise am._env.CredencialInvalida("credencial recusada no teste")

    monkeypatch.setattr(am, "_segredo", segredo_invalido)
    monkeypatch.setattr(
        am.psycopg, "connect", lambda **kwargs: chamadas.append("conexao")
    )
    codigo = am.main(
        [
            "--ref",
            REF,
            "--region",
            REGIAO,
            "--dry-run",
            "--only",
            V08,
            "--checksum",
            migrations[-1].checksum,
        ]
    )
    assert codigo == 1
    assert chamadas == []
    assert "credencial recusada no teste" in capsys.readouterr().err


def test_main_verify_ok(am, monkeypatch, tmp_path):
    migrations = _criar_migracoes(tmp_path)
    _pin(am, monkeypatch, migrations)
    ledger = _ledger(am, migrations, VERSOES)
    _preparar_main(am, monkeypatch, tmp_path, ledger)
    assert (
        am.main(
            [
                "--ref",
                REF,
                "--region",
                REGIAO,
                "--verify",
            ]
        )
        == 0
    )


def test_main_checksum_divergente_nao_conecta(am, monkeypatch, tmp_path, capsys):
    migrations = _criar_migracoes(tmp_path)
    _pin(am, monkeypatch, migrations)
    monkeypatch.setattr(am, "MIGRATIONS", tmp_path / "migrations")
    chamadas = []
    monkeypatch.setattr(am, "_segredo", lambda args: chamadas.append("segredo") or "x")
    monkeypatch.setattr(
        am.psycopg, "connect", lambda **kwargs: chamadas.append("conexao")
    )
    codigo = am.main(
        [
            "--ref",
            REF,
            "--region",
            REGIAO,
            "--dry-run",
            "--only",
            V08,
            "--checksum",
            "0" * 64,
        ]
    )
    assert codigo == 1
    assert chamadas == []
    assert "checksum divergente" in capsys.readouterr().err


def test_main_migration_aprovada_ausente_nao_conecta(
    am, monkeypatch, tmp_path, capsys
):
    migrations = _criar_migracoes(tmp_path)
    _pin(am, monkeypatch, migrations)
    alvo = next(m for m in migrations if m.versao == V08)
    next(m.caminho for m in migrations if m.versao == V07).unlink()
    monkeypatch.setattr(am, "MIGRATIONS", tmp_path / "migrations")
    chamadas = []
    monkeypatch.setattr(am, "_segredo", lambda args: chamadas.append("segredo") or "x")
    monkeypatch.setattr(
        am.psycopg, "connect", lambda **kwargs: chamadas.append("conexao")
    )
    codigo = am.main(
        [
            "--ref",
            REF,
            "--region",
            REGIAO,
            "--dry-run",
            "--only",
            V08,
            "--checksum",
            alvo.checksum,
        ]
    )
    assert codigo == 1
    assert chamadas == []
    assert "aprovada ausente" in capsys.readouterr().err


def test_main_all_pending_com_ultima_aprovada_ausente_nao_conecta(
    am, monkeypatch, tmp_path, capsys
):
    migrations = _criar_migracoes(tmp_path)
    _pin(am, monkeypatch, migrations)
    next(m.caminho for m in migrations if m.versao == V08).unlink()
    monkeypatch.setattr(am, "MIGRATIONS", tmp_path / "migrations")
    chamadas = []
    monkeypatch.setattr(am, "_segredo", lambda args: chamadas.append("segredo") or "x")
    monkeypatch.setattr(
        am.psycopg, "connect", lambda **kwargs: chamadas.append("conexao")
    )
    codigo = am.main(
        [
            "--ref",
            REF,
            "--region",
            REGIAO,
            "--apply",
            "--all-pending",
            "--confirm-target",
            f"{REF}@{REGIAO}",
        ]
    )
    assert codigo == 1
    assert chamadas == []
    assert "aprovada ausente" in capsys.readouterr().err


def test_main_destino_invalido_nao_conecta(am, monkeypatch, tmp_path, capsys):
    migrations = _criar_migracoes(tmp_path)
    _pin(am, monkeypatch, migrations)
    monkeypatch.setattr(am, "MIGRATIONS", tmp_path / "migrations")
    monkeypatch.setattr(am, "_segredo", lambda args: "x")
    monkeypatch.setattr(
        am._env,
        "parametros",
        lambda valor, ref: _params(host="evil.example.com", user=f"postgres.{REF}"),
    )
    chamadas = []
    monkeypatch.setattr(
        am.psycopg, "connect", lambda **kwargs: chamadas.append("conexao")
    )
    codigo = am.main(
        [
            "--ref",
            REF,
            "--region",
            REGIAO,
            "--dry-run",
            "--only",
            V08,
            "--checksum",
            migrations[-1].checksum,
        ]
    )
    assert codigo == 1
    assert chamadas == []
    assert "endpoint Supabase permitido" in capsys.readouterr().err


def test_main_erro_de_conexao_nao_vaza_senha(am, monkeypatch, tmp_path, capsys):
    migrations = _criar_migracoes(tmp_path)
    _pin(am, monkeypatch, migrations)
    ledger = _ledger(am, migrations, VERSOES[:7])
    _preparar_main(
        am,
        monkeypatch,
        tmp_path,
        ledger,
        erro_connect=RuntimeError(
            f"postgresql://postgres:segredo-super-secreto@db.{REF}.supabase.co/db"
        ),
    )
    codigo = am.main(
        [
            "--ref",
            REF,
            "--region",
            REGIAO,
            "--dry-run",
            "--only",
            V08,
            "--checksum",
            migrations[-1].checksum,
        ]
    )
    assert codigo == 1
    erro = capsys.readouterr().err
    assert "segredo-super-secreto" not in erro
