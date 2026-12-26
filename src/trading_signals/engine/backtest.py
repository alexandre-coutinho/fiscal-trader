"""Fachada de compatibilidade do harness de backtest (etapa 2b).

A implementação e as assinaturas com regras injetadas vivem em
:mod:`risk.backtest`. Aqui as regras reais de Sinais são montadas uma vez em
``SIGNAL_RULES`` e as funções públicas mantêm as assinaturas antigas, usadas
por ``cycle``, ``mpqs``, ``__init__`` e pelos testes.
"""

from __future__ import annotations

from collections.abc import Iterable

from trading_signals.risk.backtest import *  # noqa: F403
from trading_signals.risk.backtest import (
    DEFAULT_HORIZON,
    BacktestReport,
    _format_moment,
    _measure,
    _number,
    _prepare_series,
    _signal_id,
    _unique_triggers,
    iter_entry_contexts as _iter_entry_contexts,
    run_backtest as _run_backtest,
    scan_last_closed as _scan_last_closed,
    _scan as _scan_with_rules,
)
from trading_signals.risk.ports import StrategyRules
from trading_signals.shared.market_data import MarketBar

from .indicators import atr14_h1, evaluate_d1_filter
from .setups import (
    detect_breakout_retest_triggers,
    detect_breakout_triggers,
    detect_pullback_triggers,
)
from .structure import analyze_structure

SIGNAL_RULES = StrategyRules(
    atr14_h1=atr14_h1,
    evaluate_d1_filter=evaluate_d1_filter,
    analyze_structure=analyze_structure,
    detect_pullback_triggers=detect_pullback_triggers,
    detect_breakout_triggers=detect_breakout_triggers,
    detect_breakout_retest_triggers=detect_breakout_retest_triggers,
)
"""Regras reais de Sinais injetadas no harness de Risco."""


def _scan(h1, d1, horizon):
    """Varredura com as regras reais, assinatura antiga preservada."""
    return _scan_with_rules(h1, d1, horizon, SIGNAL_RULES)


def iter_entry_contexts(
    symbol: str,
    h1_bars: Iterable[MarketBar],
    d1_bars: Iterable[MarketBar],
    *,
    horizon: int = DEFAULT_HORIZON,
):
    """Entradas elegíveis, com as regras reais já injetadas."""
    return _iter_entry_contexts(
        symbol, h1_bars, d1_bars, rules=SIGNAL_RULES, horizon=horizon
    )


def scan_last_closed(
    symbol: str,
    h1_bars: Iterable[MarketBar],
    d1_bars: Iterable[MarketBar],
):
    """Gatilhos do último candle fechado, com as regras reais."""
    return _scan_last_closed(symbol, h1_bars, d1_bars, rules=SIGNAL_RULES)


def run_backtest(
    symbol: str,
    h1_bars: Iterable[MarketBar],
    d1_bars: Iterable[MarketBar],
    *,
    horizon: int = DEFAULT_HORIZON,
) -> BacktestReport:
    """Harness de backtest com as regras reais de Sinais."""
    return _run_backtest(
        symbol, h1_bars, d1_bars, rules=SIGNAL_RULES, horizon=horizon
    )
