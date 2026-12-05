"""Garantias da etapa 3 da divisão — código fiscal no namespace ``fiscal``.

- o pacote ``fiscal`` não importa o motor (``robo_swing_trade_b3``) nem o
  legado ``daytrade_swingtrade``: critério "nenhum import do motor";
- os shims dos caminhos antigos exportam os mesmos objetos, preservando CLI
  e imports;
- os caminhos padrão não mudaram e a raiz nova equivale à antiga.
"""

from __future__ import annotations

import ast
import pathlib

RAIZ = pathlib.Path(__file__).resolve().parents[1]
SRC = RAIZ / "src"

PROIBIDOS = ("robo_swing_trade_b3", "daytrade_swingtrade")


def _imports(path: pathlib.Path) -> list[str]:
    tree = ast.parse(path.read_text(encoding="utf-8"))
    found: list[str] = []
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            found.extend(alias.name for alias in node.names)
        elif isinstance(node, ast.ImportFrom) and node.level == 0 and node.module:
            found.append(node.module)
    return found


def test_fiscal_nao_importa_o_motor() -> None:
    violacoes = []
    for pacote in ("fiscal",):
        for path in sorted((SRC / pacote).rglob("*.py")):
            for modulo in _imports(path):
                if modulo.split(".")[0] in PROIBIDOS:
                    violacoes.append(f"{path.relative_to(SRC)} importa {modulo!r}")
    assert violacoes == []


def test_shims_preservam_a_api() -> None:
    from daytrade_swingtrade import credits as shim_credits
    from fiscal import credits, fiscal
    from robo_swing_trade_b3 import fiscal as shim_fiscal

    assert shim_fiscal.FiscalBook is fiscal.FiscalBook
    assert shim_fiscal.FiscalError is fiscal.FiscalError
    assert shim_fiscal.main is fiscal.main
    assert shim_fiscal.__name__ == "robo_swing_trade_b3.fiscal"

    # O módulo antigo expunha BRT; a API compatível mantém o nome.
    assert fiscal.BRT is fiscal.FISCAL_TZ
    assert shim_fiscal.BRT is fiscal.FISCAL_TZ

    assert shim_credits.CreditLot is credits.CreditLot
    assert shim_credits.default_path is credits.default_path
    assert shim_credits.main is credits.main
    assert shim_credits.__name__ == "daytrade_swingtrade.credits"


def test_caminho_padrao_dos_creditos_preservado() -> None:
    from fiscal.credits import default_path

    assert default_path() == RAIZ / "data" / "fiscal" / "creditos.jsonl"


def test_raiz_nova_equivale_a_antiga() -> None:
    from robo_swing_trade_b3.paths import DEFAULT_ROOT as antiga
    from fiscal.paths import DEFAULT_ROOT as nova

    assert nova == antiga


def test_cli_antiga_ainda_executa(tmp_path, capsys) -> None:
    from robo_swing_trade_b3.fiscal import main

    livro = str(tmp_path / "livro.json")
    codigo = main([
        "--file", livro, "set", "--month", "2026-12", "--total", "500",
        "--operator", "operador",
    ])
    assert codigo == 0
    assert "R$ 500,00" in capsys.readouterr().out
