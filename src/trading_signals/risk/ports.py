"""Porta de regras de Sinais consumidas pelos harnesses de Risco.

A decisão do plano (etapa 2b) é injetar dependências: nenhum módulo de Risco
importa regras de Sinais. Os chamadores montam ``StrategyRules`` com as funções
reais; testes podem passar regras falsas. ``Any`` evita importar o tipo
``StructureAnalysis`` de Sinais apenas para anotar a assinatura.
"""

from __future__ import annotations

from collections.abc import Callable, Iterable
from dataclasses import dataclass
from typing import Any

from trading_signals.shared.market import Candle
from trading_signals.shared.market_data import MarketBar
from trading_signals.shared.model import D1FilterState, SetupTrigger


@dataclass(frozen=True, slots=True)
class StrategyRules:
    """Regras de Sinais usadas apenas como entrada dos harnesses de Risco.

    Attributes:
        atr14_h1: ATR(14) de Wilder sobre o timeframe de entrada (H1 ou M30).
        evaluate_d1_filter: Avaliação do filtro direcional D1.
        analyze_structure: Identificação de pivós e classificação HL/LH.
        detect_pullback_triggers: Gatilhos do setup Pullback (D-034).
        detect_breakout_triggers: Gatilhos do Rompimento Direto (D-035).
        detect_breakout_retest_triggers: Gatilhos do Rompimento com Reteste (D-036).
    """

    atr14_h1: Callable[[Iterable[MarketBar]], tuple[float | None, ...]]
    evaluate_d1_filter: Callable[[Iterable[MarketBar], MarketBar], D1FilterState]
    analyze_structure: Callable[[Iterable[Candle]], Any]
    detect_pullback_triggers: Callable[..., tuple[SetupTrigger, ...]]
    detect_breakout_triggers: Callable[..., tuple[SetupTrigger, ...]]
    detect_breakout_retest_triggers: Callable[..., tuple[SetupTrigger, ...]]
