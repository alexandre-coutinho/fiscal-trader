"""Testes das garantias locais dos scripts de backup e restauração fiscal."""

from __future__ import annotations

import importlib.util
import os
import sys
from pathlib import Path

import pytest

RAIZ = Path(__file__).resolve().parents[1]
SCRIPTS = RAIZ / "fiscal" / "scripts"
POSIX = os.name == "posix"


def _carregar(nome: str):
    pytest.importorskip("psycopg")
    if str(SCRIPTS) not in sys.path:
        sys.path.insert(0, str(SCRIPTS))
    caminho = SCRIPTS / f"{nome}.py"
    spec = importlib.util.spec_from_file_location(nome, caminho)
    assert spec and spec.loader
    modulo = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(modulo)
    return modulo


def test_parametros_montam_conexao_sem_uri_com_senha() -> None:
    env = _carregar("supabase_env")
    params = env.parametros("s3nh4", "abc123")
    assert params["host"] == "db.abc123.supabase.co"
    assert params["password"] == "s3nh4"
    assert params["sslmode"] == "require"
    assert not any("postgresql://" in valor for valor in params.values())


def test_ref_do_valor_aceita_pooler_e_recusa_outro_projeto() -> None:
    env = _carregar("supabase_env")
    assert env.ref_do_valor("s3nh4", "abc123") == "abc123"
    assert (
        env.ref_do_valor(
            "postgresql://postgres.abc123:x@aws-0-sa-east-1.pooler.supabase.com:5432/postgres",
            "abc123",
        )
        == "abc123"
    )
    with pytest.raises(SystemExit, match="projeto esperado"):
        env.ref_do_valor(
            "postgresql://postgres.outro:x@aws-0-sa-east-1.pooler.supabase.com:5432/postgres",
            "abc123",
        )


def test_ambiente_pg_nao_deixa_senha_na_uri_de_argumento() -> None:
    env = _carregar("supabase_env")
    ambiente = env.ambiente_pg("postgresql://postgres.abc:segredo@host:5432/postgres?sslmode=require")
    assert ambiente["PGPASSWORD"] == "segredo"
    assert ambiente["PGSSLMODE"] == "require"
    assert ambiente["PGHOST"] == "host"


def test_redigir_remove_uri_e_segredo() -> None:
    env = _carregar("supabase_env")
    texto = env.redigir("falhou em postgresql://u:senha@h/db com senha", "senha")
    assert "senha" not in texto
    assert "postgresql://" not in texto


def test_sha256_detecta_backup_alterado(tmp_path: Path) -> None:
    backup = _carregar("backup_fiscal")
    arquivo = tmp_path / "pacote.gpg"
    arquivo.write_bytes(b"conteudo")
    digest = backup._sha256(arquivo)
    soma = tmp_path / "pacote.gpg.sha256"
    soma.write_text(f"{digest}  pacote.gpg\n", encoding="utf-8")
    restauracao = _carregar("restore_fiscal")
    assert restauracao._conferir_sha256(arquivo, soma) == digest
    arquivo.write_bytes(b"alterado")
    with pytest.raises(SystemExit, match="SHA-256"):
        restauracao._conferir_sha256(arquivo, soma)


def test_checksum_e_publicado_antes_do_pacote(tmp_path: Path, monkeypatch) -> None:
    backup = _carregar("backup_fiscal")
    parcial = tmp_path / "pacote.tar.gz.gpg.partial"
    parcial.write_bytes(b"cifrado")
    final = tmp_path / "pacote.tar.gz.gpg"
    digest = backup._sha256(parcial)

    original = backup.os.replace
    chamadas = {"total": 0}

    def falha_na_segunda(origem, destino):
        chamadas["total"] += 1
        if chamadas["total"] == 2:
            raise OSError("interrupcao simulada")
        return original(origem, destino)

    monkeypatch.setattr(backup.os, "replace", falha_na_segunda)
    with pytest.raises(OSError):
        backup._publicar_pacote(parcial, final, digest)
    soma = tmp_path / "pacote.tar.gz.gpg.sha256"
    assert soma.exists() and digest in soma.read_text(encoding="utf-8")
    assert not final.exists()


def test_gpg_recebe_senha_por_stdin_sem_pass_fds(tmp_path: Path, monkeypatch) -> None:
    backup = _carregar("backup_fiscal")
    chamada: dict[str, object] = {}

    def executar(args, **kwargs):
        chamada["args"] = args
        chamada["kwargs"] = kwargs

    monkeypatch.setattr(backup.subprocess, "run", executar)
    backup._gpg_simetrico(tmp_path / "entrada", tmp_path / "saida", "senha-de-teste")

    argumentos = chamada["args"]
    opcoes = chamada["kwargs"]
    assert argumentos[argumentos.index("--passphrase-fd") + 1] == "0"
    assert "senha-de-teste" not in argumentos
    assert opcoes["input"] == b"senha-de-teste\n"
    assert "pass_fds" not in opcoes


def test_restore_descriptografa_com_senha_por_stdin_sem_pass_fds(
    tmp_path: Path, monkeypatch
) -> None:
    restauracao = _carregar("restore_fiscal")
    chamada: dict[str, object] = {}

    def executar(args, **kwargs):
        chamada["args"] = args
        chamada["kwargs"] = kwargs

    monkeypatch.setattr(restauracao.subprocess, "run", executar)
    restauracao._descriptografar(
        tmp_path / "entrada", tmp_path / "saida", "senha-de-teste"
    )

    argumentos = chamada["args"]
    opcoes = chamada["kwargs"]
    assert argumentos[argumentos.index("--passphrase-fd") + 1] == "0"
    assert "senha-de-teste" not in argumentos
    assert opcoes["input"] == b"senha-de-teste\n"
    assert "pass_fds" not in opcoes


@pytest.mark.skipif(
    not POSIX, reason="Permissão POSIX 0644 não é representável no Windows."
)
def test_recusa_senha_gpg_em_arquivo_aberto(tmp_path: Path) -> None:
    backup = _carregar("backup_fiscal")
    arquivo = tmp_path / "senha.txt"
    arquivo.write_text("segredo-de-teste", encoding="utf-8")
    arquivo.chmod(0o644)
    with pytest.raises(SystemExit, match="0600"):
        backup._senha_gpg(str(arquivo))


def test_restauracao_so_aceita_destino_local() -> None:
    restauracao = _carregar("restore_fiscal")
    restauracao._validar_destino("postgresql://postgres@localhost:5432/postgres")
    with pytest.raises(SystemExit, match="banco local"):
        restauracao._validar_destino("postgresql://postgres:x@db.nvdijjpgbuzacnnjqxbo.supabase.co:5432/postgres")


def test_nome_de_banco_de_restauracao_precisa_do_prefixo() -> None:
    restauracao = _carregar("restore_fiscal")
    assert restauracao.PADRAO_BANCO.match("dts_restore_20261122")
    assert not restauracao.PADRAO_BANCO.match("postgres")
    assert not restauracao.PADRAO_BANCO.match("dts_restore_")


def test_verificacao_aponta_divergencias() -> None:
    verif = _carregar("fiscal_verificacao")
    manifesto = {
        "contagens": {"tabelas": 21, "politicas": 48, "triggers": 20, "migrations": 5},
        "linhas": {"audit_log": 2},
        "migrations": [{"version": "1", "checksum": "abc"}],
    }
    atual = {
        "tabelas": 20,
        "politicas": 48,
        "triggers": 20,
        "migrations": 5,
        "linhas": {"audit_log": 3},
        "migrations": [{"version": "1", "checksum": "def"}],
    }
    problemas = verif.conferir(manifesto, atual, {"1": "abc"})
    assert any("tabelas" in p for p in problemas)
    assert any("audit_log" in p for p in problemas)
    assert any("checksum" in p for p in problemas)


def test_checksums_locais_cobrem_todas_as_migrations() -> None:
    verif = _carregar("fiscal_verificacao")
    diretorio = RAIZ / "fiscal" / "supabase" / "migrations"
    arquivos = sorted(diretorio.glob("*.sql"))

    checksums = verif.checksums_locais(diretorio)

    assert len(checksums) == len(arquivos)
    assert set(checksums) == {arquivo.name.split("_", 1)[0] for arquivo in arquivos}
    assert all(len(valor) == 64 for valor in checksums.values())
