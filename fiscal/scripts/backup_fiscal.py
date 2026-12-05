"""Gera backup fiscal criptografado: dump, manifesto, JSONL histórico e SHA-256.

Uso normal (a senha GPG é pedida no terminal, nunca em argumento):

    python fiscal/scripts/backup_fiscal.py \
        --env fiscal/.env.local \
        --out /home/openbot/Backups/DayTrade-SwingTrade

O script só lê o banco remoto (`select` e `pg_dump`). Ele não altera schema,
dados, Auth, Storage nem migrations. Nenhuma credencial é impressa. Em POSIX,
o arquivo de senha precisa de modo `0600`; no Windows valem as ACLs NTFS.
"""

from __future__ import annotations

import argparse
import getpass
import hashlib
import json
import os
import shutil
import subprocess
import sys
import tarfile
import tempfile
from datetime import datetime, timezone
from pathlib import Path

import psycopg

sys.path.insert(0, str(Path(__file__).resolve().parent))
import fiscal_verificacao as verif  # noqa: E402
import supabase_env as env_mod  # noqa: E402

RAIZ = Path(__file__).resolve().parents[2]
REF_PADRAO = "nvdijjpgbuzacnnjqxbo"
CREDITOS_PADRAO = RAIZ / "data" / "fiscal" / "creditos.jsonl"
MIGRATIONS = RAIZ / "fiscal" / "supabase" / "migrations"
MINIMO_SENHA = 12


def _sha256(caminho: Path) -> str:
    digest = hashlib.sha256()
    with caminho.open("rb") as arquivo:
        for bloco in iter(lambda: arquivo.read(1024 * 1024), b""):
            digest.update(bloco)
    return digest.hexdigest()


def _senha_gpg(arquivo: str | None) -> str:
    if arquivo:
        caminho = Path(arquivo)
        info = caminho.stat()
        # Bits POSIX não representam ACL no Windows; a checagem só é aplicável
        # onde o sistema realmente controla permissões por modo.
        if os.name == "posix" and info.st_mode & 0o077:
            raise SystemExit("Arquivo de senha precisa ser 0600; usado apenas em teste.")
        return caminho.read_text(encoding="utf-8").strip()
    if not sys.stdin.isatty():
        raise SystemExit("Sem terminal para pedir a senha GPG; use --passphrase-file apenas em teste.")
    primeira = getpass.getpass("Senha GPG do backup: ")
    if len(primeira) < MINIMO_SENHA:
        raise SystemExit(f"Senha GPG precisa ter ao menos {MINIMO_SENHA} caracteres.")
    if getpass.getpass("Repita a senha GPG: ") != primeira:
        raise SystemExit("As senhas não coincidem.")
    return primeira


def _gpg_simetrico(origem: Path, destino: Path, senha: str) -> None:
    """Criptografa com AES-256; a senha vai pela entrada padrão, não por argumento."""
    try:
        subprocess.run(
            [
                "gpg", "--batch", "--yes", "--pinentry-mode", "loopback",
                "--passphrase-fd", "0",
                "--cipher-algo", "AES256", "--s2k-digest-algo", "SHA512",
                "--output", str(destino), "--symmetric", str(origem),
            ],
            input=(senha + "\n").encode("utf-8"),
            check=True,
            capture_output=True,
        )
    except subprocess.CalledProcessError as erro:
        ultima = (erro.stderr or b"").decode("utf-8", "replace").strip().splitlines()[-1:]
        raise SystemExit("GPG falhou: " + (ultima[0] if ultima else "erro sem mensagem")) from None


def _publicar_pacote(parcial: Path, final: Path, digest: str) -> Path:
    """Publica o checksum antes do pacote: um backup nunca fica sem hash.

    Se a execução for interrompida entre as duas renomeações, o `.sha256`
    existe sem o arquivo final e o restore falha explicitamente, em vez de
    aceitar um pacote sem verificação.
    """
    soma = Path(str(final) + ".sha256")
    temporario = Path(str(soma) + ".partial")
    temporario.write_text(f"{digest}  {final.name}\n", encoding="utf-8")
    os.chmod(temporario, 0o600)
    os.replace(temporario, soma)
    os.replace(parcial, final)
    return soma


def _versao(comando: str) -> str:
    try:
        saida = subprocess.run([comando, "--version"], capture_output=True, text=True, check=True)
    except (OSError, subprocess.CalledProcessError):
        return "indisponivel"
    return saida.stdout.splitlines()[0][:120]


def main() -> int:
    ap = argparse.ArgumentParser(description="Backup criptografado do schema fiscal.")
    ap.add_argument("--env", default=str(RAIZ / "fiscal" / ".env.local"))
    ap.add_argument("--ref", default=REF_PADRAO)
    ap.add_argument("--out", default="/home/openbot/Backups/DayTrade-SwingTrade")
    ap.add_argument("--creditos", default=str(CREDITOS_PADRAO))
    ap.add_argument("--passphrase-file", default=None, help="apenas teste automatizado (0600)")
    args = ap.parse_args()

    for ferramenta in ("pg_dump", "gpg", "tar"):
        if shutil.which(ferramenta) is None:
            raise SystemExit(f"Ferramenta ausente: {ferramenta}.")

    valor = env_mod.db_url(Path(args.env), RAIZ)
    ref = env_mod.ref_do_valor(valor, args.ref)
    conexao = env_mod.parametros(valor, args.ref)
    destino_dir = Path(args.out)
    destino_dir.mkdir(mode=0o700, parents=True, exist_ok=True)
    os.chmod(destino_dir, 0o700)

    agora = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    base = f"daytrade-swingtrade-fiscal-{agora}"
    cifrado = destino_dir / f"{base}.tar.gz.gpg"
    if cifrado.exists():
        raise SystemExit("Já existe backup com este carimbo; recusando sobrescrever.")

    senha = _senha_gpg(args.passphrase_file)
    staging = Path(tempfile.mkdtemp(prefix="dts-backup-"))
    pacote = staging / "pacote.tar.gz"  # nunca em claro no diretório de backup
    try:
        dump = staging / "fiscal.dump"
        print("dump: iniciando")
        subprocess.run(
            ["pg_dump", "-Fc", "-n", "fiscal", "--no-owner", "-f", str(dump)],
            env=env_mod.ambiente_pg(conexao),
            check=True,
            capture_output=True,
        )

        with psycopg.connect(**conexao) as conn:
            estado = verif.coletar(conn)

        locais = verif.checksums_locais(MIGRATIONS)
        remotos = {item["version"]: item["checksum"] for item in estado["migrations"]}
        divergentes = [v for v in sorted(set(locais) & set(remotos)) if locais[v] != remotos[v]]
        if divergentes:
            raise SystemExit("Checksum de migration diverge do arquivo local: " + ", ".join(divergentes))

        contagens = {
            chave: estado[chave]
            for chave in ("tabelas", "views", "rls_habilitado", "politicas", "triggers", "migrations")
        }
        arquivos: dict[str, object] = {
            "fiscal.dump": {"sha256": _sha256(dump), "bytes": dump.stat().st_size}
        }
        creditos = Path(args.creditos)
        if creditos.exists():
            copia = staging / "creditos.jsonl"
            shutil.copyfile(creditos, copia)
            os.chmod(copia, 0o600)
            arquivos["creditos.jsonl"] = {
                "sha256": _sha256(copia),
                "bytes": copia.stat().st_size,
                "origem": str(creditos),
            }
        else:
            print("aviso: data/fiscal/creditos.jsonl ausente; backup seguirá sem o histórico.")

        manifesto = {
            "gerado_em": datetime.now(timezone.utc).isoformat(),
            "projeto_ref": ref,
            "banco": estado["banco"],
            "postgres": estado["postgres"],
            "schema": "fiscal",
            "contagens": contagens,
            "linhas": estado["linhas"],
            "migrations": estado["migrations"],
            "arquivos": arquivos,
            "ferramentas": {"pg_dump": _versao("pg_dump"), "gpg": _versao("gpg")},
        }
        (staging / "manifesto.json").write_text(
            json.dumps(manifesto, indent=2, ensure_ascii=False) + "\n", encoding="utf-8"
        )

        with tarfile.open(pacote, "w:gz") as tar:
            for nome in ("fiscal.dump", "manifesto.json", "creditos.jsonl"):
                caminho = staging / nome
                if caminho.exists():
                    tar.add(caminho, arcname=nome)

        parcial = Path(str(cifrado) + ".partial")
        _gpg_simetrico(pacote, parcial, senha)
        os.chmod(parcial, 0o600)
        digest = _sha256(parcial)
        _publicar_pacote(parcial, cifrado, digest)

        print("backup: ok")
        print("arquivo:", cifrado)
        print("sha256:", digest)
        print("bytes:", cifrado.stat().st_size)
        print("tabelas:", contagens["tabelas"], "politicas:", contagens["politicas"], "triggers:", contagens["triggers"])
        print("migrations:", len(estado["migrations"]), "checksums: conferem com os arquivos locais")
        return 0
    finally:
        shutil.rmtree(staging, ignore_errors=True)


if __name__ == "__main__":
    raise SystemExit(main())
