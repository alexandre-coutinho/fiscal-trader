"""Gatilhos estruturais dos setups aprovados (D-034, D-035 e D-036).

O módulo trabalha somente com candles H1 completamente fechados. Cada função
devolve os gatilhos na ordem cronológica do candle de gatilho, sem antecipar
pivôs confirmados depois do fechamento analisado.

Estão implementados os gatilhos do Pullback (D-034), do Rompimento Direto
(D-035) e do Rompimento com Reteste (D-036).

Nenhum preço de entrada é inventado: o gatilho indica o nível rompido e o
candle que fechou além dele. A referência de preço negociável, o Stop Loss, a
quantidade e o risco continuam sendo calculados em etapas separadas.

Este módulo não executa ordens, não gerencia posições e não monitora
operações depois da emissão do sinal.
"""

from __future__ import annotations

import math
from collections.abc import Callable, Iterable

from trading_signals.shared.model import SetupKind, SetupTrigger

from .market import Candle
from .structure import (
    Pivot,
    StructureAnalysis,
    StructureLabel,
    analyze_structure,
)


def _validated_analysis(
    candles: Iterable[Candle], analysis: StructureAnalysis | None
) -> StructureAnalysis:
    if analysis is None:
        return analyze_structure(candles)
    if not isinstance(analysis, StructureAnalysis):
        raise TypeError("analysis deve ser StructureAnalysis ou None.")
    return analysis


def _last_confirmed(
    pivots: tuple[Pivot, ...],
    label: StructureLabel,
    candle_index: int,
    *,
    before_index: int | None = None,
    after_index: int | None = None,
) -> Pivot | None:
    selected: Pivot | None = None
    for pivot in pivots:
        if pivot.confirmation_index > candle_index:
            break
        if pivot.label is not label:
            continue
        if before_index is not None and pivot.index >= before_index:
            continue
        if after_index is not None and pivot.index <= after_index:
            continue
        selected = pivot
    return selected


def detect_pullback_triggers(
    candles: Iterable[Candle],
    analysis: StructureAnalysis | None = None,
) -> tuple[SetupTrigger, ...]:
    """Gatilhos do setup Pullback (D-034).

    A condição é: existir um HL confirmado (fundo estritamente ascendente),
    depois dele um LH confirmado (topo estritamente abaixo do topo anterior) e,
    em um candle H1 posterior ao fechamento que confirmou o LH, fechamento
    estritamente acima da máxima desse LH.

    O primeiro gatilho de cada par (HL, LH) é registrado; rompimentos
    posteriores do mesmo nível não geram novo gatilho.

    Args:
        candles: Série H1 em ordem cronológica.
        analysis: Análise estrutural já calculada para a mesma série. Quando
            omitida, é calculada aqui.

    Returns:
        Tupla de :class:`SetupTrigger` em ordem de gatilho. Vazia quando
        nenhuma sequência é confirmada.

    Raises:
        TypeError: Se ``analysis`` não for ``StructureAnalysis`` nem ``None``.
        InvalidDataError: Propagada da validação da série por
            :func:`analyze_structure`.
    """
    structure = _validated_analysis(candles, analysis)
    triggers: list[SetupTrigger] = []
    emitted: set[tuple[int, int]] = set()

    for candle_index, candle in enumerate(structure.candles):
        snapshot = structure.snapshot_at(candle_index)
        lower_high = _last_confirmed(
            snapshot.highs, StructureLabel.LOWER_HIGH, candle_index
        )
        if lower_high is None:
            continue
        # D-034 pede um HL existente e o fechamento acima do LH mais recente;
        # não exige que o HL seja posterior a nenhum outro. Escolhe-se o HL
        # confirmado mais recente anterior ao LH, para que um fundo ascendente
        # formado depois do LH não torne a sequência inalcançável.
        higher_low = _last_confirmed(
            snapshot.lows,
            StructureLabel.HIGHER_LOW,
            candle_index,
            before_index=lower_high.index,
        )
        if higher_low is None:
            continue
        if candle_index <= lower_high.confirmation_index:
            continue
        if candle.close <= lower_high.price:
            continue
        key = (higher_low.index, lower_high.index)
        if key in emitted:
            continue
        emitted.add(key)
        triggers.append(
            SetupTrigger(
                setup=SetupKind.PULLBACK,
                level=lower_high.price,
                trigger_index=candle_index,
                trigger_close=candle.close,
                confirmed_index=lower_high.index,
                higher_low_index=higher_low.index,
                higher_low_price=higher_low.price,
            )
        )

    return tuple(triggers)


def detect_breakout_triggers(
    candles: Iterable[Candle],
    analysis: StructureAnalysis | None = None,
) -> tuple[SetupTrigger, ...]:
    """Gatilhos do setup Rompimento Direto (D-035).

    A condição é: uma resistência confirmada por pivô de topo 2+2; um HL
    confirmado cujo candle de fundo seja posterior à confirmação da
    resistência; e, depois de ambos confirmados, um candle H1 fechado com
    fechamento estritamente acima da máxima da resistência. Não se exige
    reteste do nível rompido.

    Args:
        candles: Série H1 em ordem cronológica.
        analysis: Análise estrutural já calculada para a mesma série. Quando
            omitida, é calculada aqui.

    Returns:
        Tupla de :class:`SetupTrigger` em ordem de gatilho, com
        ``confirmed_index`` igual ao índice da resistência. Vazia quando
        nenhuma sequência é confirmada.

    Raises:
        TypeError: Se ``analysis`` não for ``StructureAnalysis`` nem ``None``.
        InvalidDataError: Propagada da validação da série por
            :func:`analyze_structure`.
    """
    structure = _validated_analysis(candles, analysis)
    triggers: list[SetupTrigger] = []
    emitted: set[tuple[int, int]] = set()

    for candle_index, candle in enumerate(structure.candles):
        snapshot = structure.snapshot_at(candle_index)
        if not snapshot.highs:
            continue
        resistance = snapshot.highs[-1]
        higher_low = _last_confirmed(
            snapshot.lows,
            StructureLabel.HIGHER_LOW,
            candle_index,
            after_index=resistance.confirmation_index,
        )
        if higher_low is None:
            continue
        if candle_index <= higher_low.confirmation_index:
            continue
        if candle.close <= resistance.price:
            continue
        key = (resistance.index, higher_low.index)
        if key in emitted:
            continue
        emitted.add(key)
        triggers.append(
            SetupTrigger(
                setup=SetupKind.BREAKOUT,
                level=resistance.price,
                trigger_index=candle_index,
                trigger_close=candle.close,
                confirmed_index=resistance.index,
                higher_low_index=higher_low.index,
                higher_low_price=higher_low.price,
            )
        )

    return tuple(triggers)


def detect_breakout_retest_triggers(
    candles: Iterable[Candle],
    analysis: StructureAnalysis | None = None,
) -> tuple[SetupTrigger, ...]:
    """Gatilhos do setup Rompimento com Reteste (D-036).

    Para cada resistência confirmada, a sequência é:

    1. um candle H1 fechado fecha estritamente acima da resistência;
    2. depois dele, um candle de reteste apresenta mínima igual ou inferior à
       resistência e fechamento estritamente acima dela (rejeição);
    3. depois da rejeição, um fundo 2+2 confirmado como HL, com mínima acima
       da resistência e acima do fundo confirmado anterior;
    4. depois da confirmação do HL, um candle H1 fechado fecha estritamente
       acima da máxima do candle de rejeição.

    Qualquer candle que feche estritamente abaixo da resistência entre o
    rompimento inicial e o gatilho invalida a oportunidade. Cada resistência
    gera no máximo um gatilho.

    Args:
        candles: Série H1 em ordem cronológica.
        analysis: Análise estrutural já calculada para a mesma série.

    Returns:
        Tupla de :class:`SetupTrigger` em ordem de gatilho, com
        ``confirmed_index`` igual ao índice do candle de rejeição.

    Raises:
        TypeError: Se ``analysis`` não for ``StructureAnalysis`` nem ``None``.
        InvalidDataError: Propagada da validação da série por
            :func:`analyze_structure`.
    """
    structure = _validated_analysis(candles, analysis)
    if not structure.candles:
        return ()

    bars = structure.candles
    final_snapshot = structure.snapshot_at(len(bars) - 1)
    resistances = final_snapshot.highs
    lows = final_snapshot.lows
    triggers: list[SetupTrigger] = []

    for resistance in resistances:
        breakout_index = _first_index(
            bars,
            start=resistance.confirmation_index + 1,
            predicate=lambda bar: bar.close > resistance.price,
        )
        if breakout_index is None:
            continue
        rejection_index = _first_index_after_breakout(
            bars,
            breakout_index=breakout_index,
            resistance_price=resistance.price,
        )
        if rejection_index is None:
            continue
        rejection = bars[rejection_index]
        higher_low = _first_higher_low_after(
            lows,
            after_index=rejection_index,
            above_price=resistance.price,
        )
        if higher_low is None:
            continue
        trigger_index = _first_index(
            bars,
            start=higher_low.confirmation_index + 1,
            predicate=lambda bar: bar.close > rejection.high,
        )
        if trigger_index is None:
            continue
        if any(
            bars[index].close < resistance.price
            for index in range(rejection_index + 1, trigger_index)
        ):
            continue
        triggers.append(
            SetupTrigger(
                setup=SetupKind.BREAKOUT_RETEST,
                level=rejection.high,
                trigger_index=trigger_index,
                trigger_close=bars[trigger_index].close,
                confirmed_index=rejection_index,
                higher_low_index=higher_low.index,
                higher_low_price=higher_low.price,
            )
        )

    triggers.sort(key=lambda trigger: trigger.trigger_index)
    return tuple(triggers)


def _first_index(
    bars: tuple[Candle, ...], *, start: int, predicate: Callable[[Candle], bool]
) -> int | None:
    for index in range(start, len(bars)):
        if predicate(bars[index]):
            return index
    return None


def _first_index_after_breakout(
    bars: tuple[Candle, ...], *, breakout_index: int, resistance_price: float
) -> int | None:
    for index in range(breakout_index + 1, len(bars)):
        bar = bars[index]
        if bar.close < resistance_price:
            return None
        if bar.low <= resistance_price and bar.close > resistance_price:
            return index
    return None


def _first_higher_low_after(
    lows: tuple[Pivot, ...], *, after_index: int, above_price: float
) -> Pivot | None:
    for pivot in lows:
        if pivot.index <= after_index:
            continue
        if pivot.label is not StructureLabel.HIGHER_LOW:
            continue
        if pivot.price <= above_price:
            continue
        return pivot
    return None


ATR_STOP_FACTOR = 0.5
"""Fator aprovado na D-032: mínima do HL menos 0,50 × ATR_H1(14)."""


def stop_loss_reference(trigger: SetupTrigger, atr14: float) -> float:
    """Stop Loss inicial de referência do gatilho (D-032).

    O stop fica em ``mínima do HL − 0,50 × ATR_H1(14)``. A D-032 aprova 0,50
    como referência; 0,25 e 0,75 permanecem alternativas de backtest e não são
    aceitas por esta função.

    Args:
        trigger: Gatilho que carrega a mínima do HL de referência.
        atr14: ATR_H1(14) no candle de gatilho, em preço.

    Returns:
        Preço de stop de referência, estritamente abaixo da mínima do HL.

    Raises:
        TypeError: Se ``trigger`` não for :class:`SetupTrigger` ou se
            ``atr14`` não for um número real.
        ValueError: Se ``atr14`` não for finito e positivo.
    """
    if not isinstance(trigger, SetupTrigger):
        raise TypeError("trigger deve ser SetupTrigger.")
    if isinstance(atr14, bool) or not isinstance(atr14, (int, float)):
        raise TypeError("atr14 deve ser um número real.")
    value = float(atr14)
    if not math.isfinite(value) or value <= 0:
        raise ValueError("atr14 deve ser finito e positivo.")
    return trigger.higher_low_price - ATR_STOP_FACTOR * value
