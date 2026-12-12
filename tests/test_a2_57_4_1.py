"""A2.57.4.1 - invariantes de integridade das migrations e do runner."""

from __future__ import annotations

import hashlib
import re
import subprocess
from pathlib import Path

RAIZ = Path(__file__).resolve().parents[1]
MIGRATIONS = RAIZ / "fiscal" / "supabase" / "migrations"
RUNNER = RAIZ / "fiscal" / "scripts" / "apply_migrations.py"

HASHES = {
    "20261210120000": "ae97d71bfc7c5fc5a2a6b048b767986029a2cfeb39f08e516b52ee4e515dc03c",
    "20261210130000": "f1d9e280862e24924a6eb8588450c403276e5676847be1eecdd385c79f29f5b4",
    "20261212190000": "112dfcf7df30f200a07b36b147b02ce5fab52999796169edf07cd1e4def2ed25",
}


def _sha256(caminho: Path) -> str:
    return hashlib.sha256(caminho.read_bytes()).hexdigest()


def test_migrations_09_10_11_tem_lf_e_hashes_estaveis() -> None:
    for versao, esperado in HASHES.items():
        arquivo = next(MIGRATIONS.glob(versao + "_*.sql"))
        dados = arquivo.read_bytes()
        assert b"\r\n" not in dados, f"{arquivo.name} contem CRLF"
        assert _sha256(arquivo) == esperado, f"hash divergente em {arquivo.name}"


def test_gitattributes_fixa_lf_para_todas_as_migrations() -> None:
    texto = (RAIZ / ".gitattributes").read_text(encoding="utf-8")
    assert "fiscal/supabase/migrations/*.sql text eol=lf" in texto
    for versao in HASHES:
        arquivo = next(MIGRATIONS.glob(versao + "_*.sql"))
        relativo = arquivo.relative_to(RAIZ).as_posix()
        resultado = subprocess.run(
            ["git", "-C", str(RAIZ), "check-attr", "text", "eol", "--", relativo],
            capture_output=True,
            text=True,
            check=True,
        )
        assert "text: set" in resultado.stdout
        assert "eol: lf" in resultado.stdout


def test_runner_allowlist_tem_hash_da_migration_11() -> None:
    texto = RUNNER.read_text(encoding="utf-8")
    achado = re.search(
        r'"20261212190000"\s*:\s*"([0-9a-f]{64})"', texto
    )
    assert achado is not None
    assert achado.group(1) == HASHES["20261212190000"]
