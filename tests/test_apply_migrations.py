"""Testes da proteção do arquivo de credencial do runner de migrations."""

from __future__ import annotations

import importlib.util
import os
from pathlib import Path

import pytest

RAIZ = Path(__file__).resolve().parents[1]
POSIX = os.name == "posix"


def _modulo():
    pytest.importorskip("psycopg")
    pytest.importorskip("pglast")
    caminho = RAIZ / "fiscal" / "scripts" / "apply_migrations.py"
    spec = importlib.util.spec_from_file_location("apply_migrations", caminho)
    assert spec and spec.loader
    modulo = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(modulo)
    return modulo


def test_aceita_arquivo_0600_do_proprio_usuario(tmp_path: Path) -> None:
    modulo = _modulo()
    arquivo = tmp_path / ".env.local"
    arquivo.write_text("SUPABASE_DB_URL=teste\n", encoding="utf-8")
    arquivo.chmod(0o600)

    modulo._validar_arquivo(arquivo, checar_git=False)


def test_aceita_arquivo_0400(tmp_path: Path) -> None:
    modulo = _modulo()
    arquivo = tmp_path / ".env.local"
    arquivo.write_text("SUPABASE_DB_URL=teste\n", encoding="utf-8")
    arquivo.chmod(0o400)

    modulo._validar_arquivo(arquivo, checar_git=False)


@pytest.mark.skipif(
    not POSIX, reason="Permissão POSIX 0644 não é representável no Windows."
)
def test_recusa_arquivo_legivel_por_outros(tmp_path: Path) -> None:
    modulo = _modulo()
    arquivo = tmp_path / ".env.local"
    arquivo.write_text("SUPABASE_DB_URL=teste\n", encoding="utf-8")
    arquivo.chmod(0o644)

    with pytest.raises(SystemExit, match="0600"):
        modulo._validar_arquivo(arquivo, checar_git=False)


def test_recusa_link_simbolico(tmp_path: Path) -> None:
    modulo = _modulo()
    real = tmp_path / "real.env"
    real.write_text("SUPABASE_DB_URL=teste\n", encoding="utf-8")
    real.chmod(0o600)
    link = tmp_path / ".env.local"
    try:
        link.symlink_to(real)
    except OSError as erro:
        if getattr(erro, "winerror", None) == 1314:
            pytest.skip("Windows sem privilégio para criar link simbólico (WinError 1314).")
        raise

    with pytest.raises(SystemExit, match="regular"):
        modulo._validar_arquivo(link, checar_git=False)


def test_recusa_arquivo_fora_do_projeto(tmp_path: Path) -> None:
    modulo = _modulo()
    arquivo = tmp_path / ".env.local"
    arquivo.write_text("SUPABASE_DB_URL=teste\n", encoding="utf-8")
    arquivo.chmod(0o600)

    with pytest.raises(SystemExit, match="dentro do projeto"):
        modulo._validar_arquivo(arquivo, checar_git=True)
