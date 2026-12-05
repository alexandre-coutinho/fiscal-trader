"""Leitura protegida da credencial do Supabase usada pelos scripts fiscais.

Centraliza as verificações que o runner de migrations já fazia: o arquivo de
ambiente precisa ser regular, do próprio usuário, com permissão 0600/0400,
dentro do projeto, não versionado e coberto pelo `.gitignore`. Dono e bits de
modo só são verificados em POSIX; no Windows valem as ACLs NTFS do perfil.

Nenhuma função aqui imprime o segredo.
"""

from __future__ import annotations

import os
import re
import stat
import subprocess
from pathlib import Path
from urllib.parse import quote, unquote, urlsplit

CHAVE_DB_URL = "SUPABASE_DB_URL"


class CredencialInvalida(SystemExit):
    """Arquivo de credencial recusado pelas regras de proteção local."""


def _permissoes_posix() -> bool:
    """Indica se propriedade e bits de modo POSIX são verificáveis no sistema."""
    return os.name == "posix" and hasattr(os, "getuid")


def validar_arquivo(caminho: Path, raiz: Path, *, checar_git: bool = True) -> None:
    """Recusa arquivo de credencial aberto, de outro dono ou versionado.

    Em Windows não há dono POSIX nem bits ``0600`` equivalentes; a proteção do
    arquivo fica a cargo das ACLs NTFS herdadas do perfil do usuário. As demais
    verificações (arquivo regular, dentro do projeto e fora do Git) continuam.
    """
    info = caminho.lstat()
    if not stat.S_ISREG(info.st_mode):
        raise CredencialInvalida("Arquivo de credencial precisa ser regular, não link simbólico.")
    if _permissoes_posix():
        if info.st_uid != os.getuid():
            raise CredencialInvalida("Arquivo de credencial precisa pertencer ao usuário atual.")
        modo = stat.S_IMODE(info.st_mode)
        if modo & 0o077 or not (modo & 0o400):
            raise CredencialInvalida("Arquivo de credencial precisa ser 0600 (ou 0400).")
    if not checar_git:
        return
    try:
        relativo = caminho.resolve().relative_to(raiz.resolve())
    except ValueError as error:
        raise CredencialInvalida("Arquivo de credencial precisa estar dentro do projeto.") from error
    rastreado = subprocess.run(
        ["git", "-C", str(raiz), "ls-files", "--error-unmatch", "--", str(relativo)],
        capture_output=True,
        text=True,
    )
    if rastreado.returncode == 0:
        raise CredencialInvalida("Arquivo de credencial está versionado; recusando.")
    ignorado = subprocess.run(
        ["git", "-C", str(raiz), "check-ignore", "-q", "--", str(relativo)],
        capture_output=True,
        text=True,
    )
    if ignorado.returncode != 0:
        raise CredencialInvalida("Arquivo de credencial não está coberto pelo .gitignore; recusando.")


def ler_variavel(caminho: Path, chave: str) -> str:
    """Lê uma variável do arquivo no formato `CHAVE=valor`, sem expandir nada."""
    for linha in caminho.read_text(encoding="utf-8").splitlines():
        texto = linha.strip()
        if texto.startswith("#") or "=" not in texto:
            continue
        nome, valor = texto.split("=", 1)
        if nome.strip() == chave:
            return valor.strip().strip('"').strip("'")
    return ""


def db_url(caminho: Path, raiz: Path, *, checar_git: bool = True) -> str:
    """Devolve `SUPABASE_DB_URL` do arquivo validado ou do ambiente."""
    if caminho.exists():
        validar_arquivo(caminho, raiz, checar_git=checar_git)
        valor = ler_variavel(caminho, CHAVE_DB_URL)
        if valor:
            return valor
    valor = os.environ.get(CHAVE_DB_URL, "").strip().strip('"').strip("'")
    if not valor:
        raise CredencialInvalida("SUPABASE_DB_URL não configurada.")
    return valor


def redigir(mensagem: str, segredo: str) -> str:
    """Remove URI e senha de mensagens de erro antes de imprimir ou registrar."""
    if segredo:
        mensagem = mensagem.replace(segredo, "[redigido]")
    return re.sub(r"postgres(?:ql)?://[^\s]+", "[uri redigida]", mensagem)


def ref_do_valor(valor: str, ref_padrao: str | None = None) -> str:
    """Descobre o project ref sem montar URI com senha.

    Para senha isolada, devolve `ref_padrao`. Para URI, extrai do usuário ou do
    host e, se `ref_padrao` for informado, recusa destino diferente.
    """
    if not valor.startswith(("postgres://", "postgresql://")):
        if not ref_padrao:
            raise CredencialInvalida("Senha isolada exige um project ref explícito.")
        return ref_padrao
    ref = ref_da_uri(valor)
    if not ref:
        raise CredencialInvalida("URI sem project ref identificável.")
    if ref_padrao and ref != ref_padrao:
        raise CredencialInvalida("A conexão não aponta para o projeto esperado.")
    return ref


def _parametros_uri(uri: str) -> dict[str, str]:
    partes = urlsplit(uri)
    consulta = dict(pair.split("=", 1) for pair in partes.query.split("&") if "=" in pair)
    resultado = {
        "host": partes.hostname or "",
        "port": str(partes.port or 5432),
        "user": unquote(partes.username or ""),
        "dbname": (partes.path or "/postgres").lstrip("/") or "postgres",
        "connect_timeout": consulta.get("connect_timeout", "15"),
    }
    if partes.password:
        resultado["password"] = unquote(partes.password)
    for chave in ("sslmode", "sslrootcert", "sslcert", "sslkey"):
        if chave in consulta:
            resultado[chave] = consulta[chave]
    return resultado


def parametros(valor: str, ref_padrao: str | None = None) -> dict[str, str]:
    """Parâmetros de conexão para libpq/psycopg, sem construir URI com a senha."""
    ref = ref_do_valor(valor, ref_padrao)
    if valor.startswith(("postgres://", "postgresql://")):
        return _parametros_uri(valor)
    return {
        "host": f"db.{ref}.supabase.co",
        "port": "5432",
        "user": "postgres",
        "password": valor,
        "dbname": "postgres",
        "sslmode": "require",
        "connect_timeout": "15",
    }


def ambiente_pg(conexao: str | dict[str, str]) -> dict[str, str]:
    """Variáveis PG* a partir de URI ou de parâmetros, para não expor senha em argv."""
    if isinstance(conexao, str):
        conexao = _parametros_uri(conexao)
    env = dict(os.environ)
    mapa = {
        "host": "PGHOST",
        "port": "PGPORT",
        "user": "PGUSER",
        "dbname": "PGDATABASE",
        "password": "PGPASSWORD",
        "connect_timeout": "PGCONNECT_TIMEOUT",
        "sslmode": "PGSSLMODE",
        "sslrootcert": "PGSSLROOTCERT",
        "sslcert": "PGSSLCERT",
        "sslkey": "PGSSLKEY",
    }
    for chave, alvo in mapa.items():
        if conexao.get(chave):
            env[alvo] = conexao[chave]
    return env


def ref_da_uri(uri: str) -> str:
    """Extrai o project ref de uma URI do Supabase, sem expor credencial."""
    partes = urlsplit(uri)
    if partes.username and "." in partes.username:
        return partes.username.split(".", 1)[1]
    if partes.hostname and partes.hostname.startswith("db."):
        return partes.hostname[3:].split(".", 1)[0]
    return ""
