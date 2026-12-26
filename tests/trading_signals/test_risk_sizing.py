"""Risco puro (etapa 1): equivalência dourada e fronteiras do módulo.

Os fixtures de ``test_signals`` são reutilizados de propósito: o objetivo é
provar que a extração não alterou nenhuma saída do contrato do sinal.
"""

from __future__ import annotations

import ast
import json
import pathlib
from dataclasses import asdict

import pytest

from trading_signals.risk import (
    DEFAULT_PURCHASE_BUDGET,
    InvalidSizingError,
    RiskDecision,
    UnavailableField,
    build_risk_decision,
    round_price,
    stop_loss_reference,
)
from trading_signals.engine import InvalidDataError, build_signal_draft

_GOLDEN = json.loads(
    (pathlib.Path(__file__).parent / "fixtures" / "risco_d070_golden.json").read_text(
        encoding="utf-8"
    )
)
_SRC = pathlib.Path(__file__).resolve().parents[1] / "src"


def _drafts():
    from tests.trading_signals.test_signals import _draft

    return {
        "base": _draft(),
        "rounded": _draft(reference_price=30.004, atr14=1.8),
        "not_executable": _draft(reference_price=1200.0),
        "extra_unavailable": _draft(
            unavailable=[UnavailableField("campo_extra", "motivo de teste")]
        ),
        "criteria": _draft(criteria={"TESTE": "valor"}),
    }


@pytest.mark.parametrize("nome", sorted(_GOLDEN))
def test_saidas_douradas_iguais_aos_valores_antes_da_extracao(nome: str) -> None:
    draft = _drafts()[nome]
    payload = asdict(draft)
    payload.pop("snapshot", None)

    assert json.loads(json.dumps(payload, default=str, sort_keys=True)) == _GOLDEN[nome]


def test_decisao_pura_espelha_todos_os_campos_de_risco_do_sinal() -> None:
    draft = _drafts()["base"]
    decision = build_risk_decision(
        higher_low_price=9.0, atr14=2.0, reference_price=10.5
    )

    assert isinstance(decision, RiskDecision)
    for field in (
        "reference_price",
        "stop_price",
        "risk_per_share",
        "budget",
        "quantity",
        "gross_value",
        "unused_balance",
        "stop_gain_price",
        "stop_loss_percent",
        "stop_gain_percent",
        "loss_amount",
        "gain_amount",
        "executable",
        "unavailable",
    ):
        assert getattr(decision, field) == getattr(draft, field), field


def test_stop_d032_e_alvo_mais_um_r() -> None:
    assert stop_loss_reference(9.0, 2.0) == 8.0
    with pytest.raises(ValueError, match="finito e positivo"):
        stop_loss_reference(9.0, 0.0)
    with pytest.raises(TypeError, match="número real"):
        stop_loss_reference(9.0, True)

    decision = build_risk_decision(
        higher_low_price=9.0, atr14=2.0, reference_price=10.5
    )
    assert decision.stop_price == 8.0
    assert decision.risk_per_share == 2.5
    assert decision.stop_gain_price == 13.0


def test_orcamento_quantidade_e_residuo() -> None:
    decision = build_risk_decision(
        higher_low_price=9.0, atr14=2.0, reference_price=10.5
    )

    assert decision.budget == DEFAULT_PURCHASE_BUDGET == 1000.0
    assert decision.quantity == 95
    assert decision.gross_value == 997.5
    assert decision.unused_balance == 2.5
    assert decision.loss_amount == 237.5
    assert decision.gain_amount == 237.5


def test_sem_uma_acao_declara_quantidade_indisponivel() -> None:
    decision = build_risk_decision(
        higher_low_price=9.0, atr14=2.0, reference_price=1200.0
    )

    assert decision.executable is False
    assert decision.quantity is None
    fields = {item.field for item in decision.unavailable}
    assert {"quantity", "costs_per_share", "slippage_per_share", "quality"} <= fields


def test_falha_fechada_no_dimensionamento() -> None:
    with pytest.raises(InvalidSizingError, match="acima do stop"):
        build_risk_decision(higher_low_price=11.0, atr14=2.0, reference_price=10.0)
    with pytest.raises(ValueError, match="finito e positivo"):
        build_risk_decision(higher_low_price=9.0, atr14=2.0, reference_price=0.0)
    with pytest.raises(TypeError, match="número real"):
        build_risk_decision(higher_low_price=9.0, atr14=2.0, reference_price=True)
    with pytest.raises(InvalidSizingError, match="já marcado"):
        build_risk_decision(
            higher_low_price=9.0,
            atr14=2.0,
            reference_price=10.5,
            extra_unavailable=(UnavailableField("quality", "duplicado"),),
        )
    with pytest.raises(TypeError, match="UnavailableField"):
        build_risk_decision(
            higher_low_price=9.0, atr14=2.0, reference_price=10.5, extra_unavailable=("x",)
        )


def test_erro_de_risco_continua_sendo_invaliddataerror_no_contrato() -> None:
    from tests.trading_signals.test_signals import _draft

    with pytest.raises(InvalidDataError, match="acima do stop"):
        _draft(reference_price=8.0, atr14=2.0)


def _imports_do_arquivo(path: pathlib.Path) -> list[str]:
    """Caminhos importados, incluindo fromlist e aliases de import dinâmico."""
    tree = ast.parse(path.read_text(encoding="utf-8"))
    nomes: list[str] = []
    aliases_dinamicos: set[str] = set()
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            for alias in node.names:
                nomes.append(alias.name)
                if alias.name == "importlib":
                    aliases_dinamicos.add(alias.asname or alias.name.split(".")[0])
        elif isinstance(node, ast.ImportFrom) and node.module:
            raiz = node.module.split(".")[0]
            nomes.append(node.module)
            nomes.extend(alias.name for alias in node.names)
            if raiz == "importlib":
                for alias in node.names:
                    if alias.name in {"import_module", "__import__"}:
                        aliases_dinamicos.add(alias.asname or alias.name)
    for node in ast.walk(tree):
        if not isinstance(node, ast.Call):
            continue
        funcao = node.func
        dinamico = (
            isinstance(funcao, ast.Name)
            and funcao.id in aliases_dinamicos | {"__import__"}
        ) or (
            isinstance(funcao, ast.Attribute)
            and funcao.attr in {"import_module", "__import__"}
        )
        if dinamico:
            nomes.extend(
                arg.value
                for arg in node.args
                if isinstance(arg, ast.Constant) and isinstance(arg.value, str)
            )
    return nomes


@pytest.mark.skip(reason='Repository-boundary checks are specific to the pilot repository layout.')
def test_risco_nao_importa_modulos_de_negocio() -> None:
    # Mesma política do teste global: módulos de pesquisa de risco do monólito
    # são domínio Risco; os demais pertencem a Sinais, compartilhado ou ao
    # domínio fiscal removido do repositório (proibido pela guarda).
    from test_module_boundaries import ALLOWED, _domain

    violacoes: list[str] = []
    for path in sorted((_SRC / "risk").rglob("*.py")):
        for nome in _imports_do_arquivo(path):
            dominio = _domain(nome)
            if dominio is not None and dominio not in ALLOWED["risk"]:
                violacoes.append(f"{path.name} importa {nome} ({dominio})")

    assert not violacoes, ", ".join(violacoes)


@pytest.mark.skip(reason='Repository-boundary checks are specific to the pilot repository layout.')
def test_guarda_reconhece_fromlist_e_alias_de_import_dinamico(tmp_path: pathlib.Path) -> None:
    from test_module_boundaries import _domain

    modulo = tmp_path / "bypass.py"
    modulo.write_text(
        "from trading_signals.engine import fiscal\n"
        "from importlib import import_module as load\n"
        "load('robo_swing_trade_b3.fiscal')\n",
        encoding="utf-8",
    )

    nomes = _imports_do_arquivo(modulo)

    assert any(_domain(nome) == "fiscal" for nome in nomes)


def test_risco_nao_importa_nenhum_modulo_do_monolito() -> None:
    violacoes: list[str] = []
    for path in sorted((_SRC / "risk").rglob("*.py")):
        for nome in _imports_do_arquivo(path):
            if nome.startswith("robo_swing_trade_b3"):
                violacoes.append(f"{path.name} importa {nome}")

    assert not violacoes, ", ".join(violacoes)


def test_harness_aceita_regras_falsas_sem_sinais() -> None:
    from tests.trading_signals.test_backtest import _d1_series, _h1_series

    from trading_signals.risk.backtest import run_backtest
    from trading_signals.risk.ports import StrategyRules
    from trading_signals.shared.model import D1FilterState, SetupKind, SetupTrigger

    trigger = SetupTrigger(
        setup=SetupKind.PULLBACK,
        level=15.0,
        trigger_index=0,
        trigger_close=15.5,
        confirmed_index=0,
        higher_low_index=0,
        higher_low_price=5.0,
    )
    chamadas: list[str] = []

    def atr_falso(bars):
        chamadas.append("atr")
        return tuple(2.0 for _ in bars)

    def d1_falso(bars, reference):
        chamadas.append("d1")
        return D1FilterState.APROVADO

    def estrutura_falsa(candles):
        chamadas.append("estrutura")
        return object()

    def pullback_falso(candles, analysis=None):
        chamadas.append("pullback")
        return (trigger,)

    def vazio(candles, analysis=None):
        return ()

    rules = StrategyRules(
        atr14_h1=atr_falso,
        evaluate_d1_filter=d1_falso,
        analyze_structure=estrutura_falsa,
        detect_pullback_triggers=pullback_falso,
        detect_breakout_triggers=vazio,
        detect_breakout_retest_triggers=vazio,
    )

    relatorio = run_backtest(
        "PETR4", _h1_series(), _d1_series(), rules=rules
    )

    assert "pullback" in chamadas
    assert relatorio.triggers > 0
    assert relatorio.entries
    assert all(entry.stop_price == 4.0 for entry in relatorio.entries)


def test_arredondamento_comercial_ao_centavo() -> None:
    assert round_price(30.004) == 30.0
    assert round_price(10.005) == 10.01


@pytest.mark.parametrize(
    ("valor", "erro"),
    [
        (float("nan"), ValueError),
        (float("inf"), ValueError),
        (-1.0, ValueError),
        (0.0, ValueError),
        (True, TypeError),
        ("9.0", TypeError),
    ],
)
def test_higher_low_malformado_falha_fechada(valor: object, erro: type) -> None:
    with pytest.raises(erro):
        build_risk_decision(higher_low_price=valor, atr14=2.0, reference_price=10.5)


@pytest.mark.parametrize("atr", [float("nan"), float("inf")])
def test_atr_nao_finito_falha_fechado(atr: float) -> None:
    with pytest.raises(ValueError, match="atr14"):
        build_risk_decision(higher_low_price=9.0, atr14=atr, reference_price=10.5)


def test_stop_nao_positivo_falha_fechado() -> None:
    with pytest.raises(InvalidSizingError, match="stop de referência"):
        build_risk_decision(higher_low_price=0.2, atr14=2.0, reference_price=10.5)


def test_sinal_rejeita_trigger_com_higher_low_nan() -> None:
    from dataclasses import replace

    from tests.trading_signals.test_signals import _draft, _trigger

    trigger = replace(_trigger(), higher_low_price=float("nan"))
    with pytest.raises(ValueError, match="higher_low_price"):
        _draft(trigger=trigger)


def test_quantidade_em_divisao_exata_nao_subconta() -> None:
    decision = build_risk_decision(
        higher_low_price=0.05, atr14=0.02, reference_price=0.10
    )

    assert decision.quantity == 10000
    assert decision.gross_value == 1000.0
    assert decision.unused_balance == 0.0
