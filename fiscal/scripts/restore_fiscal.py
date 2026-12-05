"""Verifica, descriptografa e restaura um backup fiscal em banco local isolado.

Uso:

    python fiscal/scripts/restore_fiscal.py \
        --backup /home/openbot/Backups/DayTrade-SwingTrade/<arquivo>.tar.gz.gpg \
        --target-db dts_restore_20261122 \
        --create

Só aceita destino local. Recusa sobrescrever banco existente. A senha GPG é
pedida no terminal. Nenhuma credencial ou URI é impressa. Em POSIX, o arquivo
de senha precisa de modo `0600`; no Windows valem as ACLs NTFS.
"""

from __future__ import annotations

import argparse
import getpass
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
import tarfile
import tempfile
import uuid
from pathlib import Path
from urllib.parse import urlsplit, urlunsplit

import psycopg

sys.path.insert(0, str(Path(__file__).resolve().parent))
import fiscal_verificacao as verif  # noqa: E402

RAIZ = Path(__file__).resolve().parents[2]
MIGRATIONS = RAIZ / "fiscal" / "supabase" / "migrations"
PADRAO_BANCO = re.compile(r"^dts_restore_[a-z0-9_]{3,40}$")
LOCAIS = {"", "localhost", "127.0.0.1", "::1"}

BOOTSTRAP = """
do $$
begin
    if not exists (select 1 from pg_roles where rolname = 'anon') then
        create role anon nologin;
    end if;
    if not exists (select 1 from pg_roles where rolname = 'authenticated') then
        create role authenticated nologin;
    end if;
    if not exists (select 1 from pg_roles where rolname = 'service_role') then
        create role service_role nologin bypassrls;
    end if;
end $$;

create schema if not exists auth;

create or replace function auth.uid() returns uuid
language sql stable
as $$
    select nullif(current_setting('request.jwt.claims', true)::jsonb ->> 'sub', '')::uuid
$$;

grant usage on schema auth to anon, authenticated, service_role;
"""


def _sha256(caminho: Path) -> str:
    digest = hashlib.sha256()
    with caminho.open("rb") as arquivo:
        for bloco in iter(lambda: arquivo.read(1024 * 1024), b""):
            digest.update(bloco)
    return digest.hexdigest()


def _conferir_sha256(backup: Path, arquivo_soma: Path) -> str:
    esperado = arquivo_soma.read_text(encoding="utf-8").split()[0]
    obtido = _sha256(backup)
    if esperado != obtido:
        raise SystemExit("SHA-256 não confere; backup corrompido ou alterado.")
    return obtido


def _senha(arquivo: str | None) -> str:
    if arquivo:
        caminho = Path(arquivo)
        # Bits POSIX não representam ACL no Windows; a checagem só é aplicável
        # onde o sistema realmente controla permissões por modo.
        if os.name == "posix" and caminho.stat().st_mode & 0o077:
            raise SystemExit("Arquivo de senha precisa ser 0600; usado apenas em teste.")
        return caminho.read_text(encoding="utf-8").strip()
    if not sys.stdin.isatty():
        raise SystemExit("Sem terminal para pedir a senha GPG; use --passphrase-file apenas em teste.")
    return getpass.getpass("Senha GPG do backup: ")


def _descriptografar(origem: Path, destino: Path, senha: str) -> None:
    try:
        subprocess.run(
            [
                "gpg", "--batch", "--yes", "--pinentry-mode", "loopback",
                "--passphrase-fd", "0", "--output", str(destino),
                "--decrypt", str(origem),
            ],
            input=(senha + "\n").encode("utf-8"),
            check=True,
            capture_output=True,
        )
    except subprocess.CalledProcessError as erro:
        ultima = (erro.stderr or b"").decode("utf-8", "replace").strip().splitlines()[-1:]
        raise SystemExit("GPG falhou: " + (ultima[0] if ultima else "erro sem mensagem")) from None


def _extrair_manifesto(tarball: Path, destino: Path) -> dict:
    with tarfile.open(tarball, "r:gz") as tar:
        membros = {m.name: m for m in tar.getmembers()}
        for obrigatorio in ("fiscal.dump", "manifesto.json"):
            if obrigatorio not in membros:
                raise SystemExit(f"Pacote sem {obrigatorio}.")
        tar.extract(membros["fiscal.dump"], path=destino, filter="data")
        tar.extract(membros["manifesto.json"], path=destino, filter="data")
        if "creditos.jsonl" in membros:
            tar.extract(membros["creditos.jsonl"], path=destino, filter="data")
    return json.loads((destino / "manifesto.json").read_text(encoding="utf-8"))


def _url_com_banco(base: str, banco: str) -> str:
    partes = urlsplit(base)
    return urlunsplit((partes.scheme, partes.netloc, "/" + banco, partes.query, ""))


def _validar_destino(local_url: str) -> None:
    partes = urlsplit(local_url)
    if partes.hostname and partes.hostname not in LOCAIS:
        raise SystemExit("Restauração só é permitida em banco local; host remoto recusado.")


def _smoke(conn: psycopg.Connection) -> list[str]:
    """Isolamento e bloqueios em transação revertida; nada permanece no banco."""
    problemas: list[str] = []
    usuario_a, usuario_b = str(uuid.uuid4()), str(uuid.uuid4())
    try:
        with conn.cursor() as cur:
            cur.execute("set local role authenticated")
            cur.execute("select set_config('request.jwt.claims', %s, true)",
                        (json.dumps({"sub": usuario_a, "role": "authenticated"}),))
            cur.execute("insert into fiscal.settings (display_name) values ('smoke A')")
            cur.execute("select count(*) from fiscal.settings")
            if cur.fetchone()[0] != 1:
                problemas.append("A não enxergou o próprio registro")
            cur.execute("select set_config('request.jwt.claims', %s, true)",
                        (json.dumps({"sub": usuario_b, "role": "authenticated"}),))
            cur.execute("select count(*) from fiscal.settings")
            if cur.fetchone()[0] != 0:
                problemas.append("B enxergou o registro de A")
            cur.execute("savepoint injecao")
            try:
                cur.execute(
                    "insert into fiscal.settings (owner_id, display_name) values (%s, 'invasao')",
                    (usuario_a,),
                )
                problemas.append("B conseguiu inserir registro com owner_id de A")
            except psycopg.errors.InsufficientPrivilege:
                cur.execute("rollback to savepoint injecao")
            cur.execute("savepoint anon")
            try:
                cur.execute("set local role anon")
                cur.execute("select count(*) from fiscal.settings")
                problemas.append("anon leu tabela fiscal")
            except psycopg.errors.InsufficientPrivilege:
                cur.execute("rollback to savepoint anon")
    finally:
        conn.rollback()
    return problemas


def _administrar(local_url: str, banco: str, criar: bool) -> None:
    if not PADRAO_BANCO.match(banco):
        raise SystemExit("Nome de destino precisa seguir dts_restore_<sufixo>.")
    with psycopg.connect(local_url, autocommit=True) as admin:
        with admin.cursor() as cur:
            cur.execute("select 1 from pg_database where datname = %s", (banco,))
            existe = cur.fetchone() is not None
            if existe:
                raise SystemExit("Banco de destino já existe; recusando sobrescrever.")
            if not criar:
                raise SystemExit("Banco de destino não existe; use --create.")
            cur.execute(f'create database "{banco}"')
    destino_url = _url_com_banco(local_url, banco)
    with psycopg.connect(destino_url) as conn:
        with conn.cursor() as cur:
            cur.execute(BOOTSTRAP)
        conn.commit()


def main() -> int:
    ap = argparse.ArgumentParser(description="Restaura backup fiscal em banco local isolado.")
    ap.add_argument("--backup", required=True)
    ap.add_argument("--sha256", default=None)
    ap.add_argument("--workdir", default=None)
    ap.add_argument("--local-url", default="postgresql:///postgres")
    ap.add_argument("--target-db", required=True)
    ap.add_argument("--create", action="store_true")
    ap.add_argument("--no-smoke", action="store_true")
    ap.add_argument("--passphrase-file", default=None, help="apenas teste automatizado (0600)")
    args = ap.parse_args()

    for ferramenta in ("pg_restore", "gpg"):
        if shutil.which(ferramenta) is None:
            raise SystemExit(f"Ferramenta ausente: {ferramenta}.")
    _validar_destino(args.local_url)

    backup = Path(args.backup)
    soma = Path(args.sha256) if args.sha256 else Path(str(backup) + ".sha256")
    digest = _conferir_sha256(backup, soma)
    print("sha256: ok", digest[:16] + "...")

    trabalho = Path(tempfile.mkdtemp(prefix="dts-restore-", dir=args.workdir))
    try:
        tarball = trabalho / "pacote.tar.gz"
        _descriptografar(backup, tarball, _senha(args.passphrase_file))
        manifesto = _extrair_manifesto(tarball, trabalho)
        print("manifesto:", manifesto.get("gerado_em"), "ref:", manifesto.get("projeto_ref"))

        dump = trabalho / "fiscal.dump"
        listagem = subprocess.run(
            ["pg_restore", "--list", str(dump)], capture_output=True, text=True
        )
        if listagem.returncode != 0:
            raise SystemExit("pg_restore --list falhou: " + (listagem.stderr.strip().splitlines()[-1:] or [""])[0])
        print("itens no dump:", sum(1 for linha in listagem.stdout.splitlines() if linha and not linha.startswith(";")))

        _administrar(args.local_url, args.target_db, args.create)
        destino_url = _url_com_banco(args.local_url, args.target_db)
        restauracao = subprocess.run(
            ["pg_restore", "-d", destino_url, "--no-owner", "--single-transaction", "--exit-on-error", str(dump)],
            capture_output=True, text=True,
        )
        if restauracao.returncode != 0:
            ultima = (restauracao.stderr.strip().splitlines() or [""])[-1]
            raise SystemExit("pg_restore falhou: " + ultima[:400])
        print("restauracao: ok")

        with psycopg.connect(destino_url) as conn:
            atual = verif.coletar(conn)
            problemas = verif.conferir(manifesto, atual, verif.checksums_locais(MIGRATIONS))
            if not args.no_smoke and not problemas:
                problemas.extend(_smoke(conn))

        esperado = manifesto["arquivos"].get("creditos.jsonl")
        if esperado:
            extraido = trabalho / "creditos.jsonl"
            if not extraido.exists() or _sha256(extraido) != esperado["sha256"]:
                problemas.append("creditos.jsonl divergiu do manifesto")

        if problemas:
            print("divergencias:")
            for item in problemas:
                print(" -", item)
            return 1
        print("verificacao: ok")
        print("tabelas:", atual["tabelas"], "politicas:", atual["politicas"], "triggers:", atual["triggers"])
        return 0
    finally:
        shutil.rmtree(trabalho, ignore_errors=True)


if __name__ == "__main__":
    raise SystemExit(main())
