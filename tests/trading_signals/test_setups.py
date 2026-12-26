"""Testes determinísticos do gatilho estrutural do Pullback (D-034).

As séries são construídas com mínimas e máximas explícitas para produzir
pivôs 2+2 previsíveis. O fechamento do candle de gatilho é controlado em cada
caso para exercitar a comparação estrita com o nível do LH.
"""

from __future__ import annotations

from datetime import datetime, timedelta, timezone

import pytest

from trading_signals.engine import (
    Candle,
    SetupKind,
    SetupTrigger,
    StructureAnalysis,
    analyze_structure,
    ATR_STOP_FACTOR,
    detect_breakout_retest_triggers,
    detect_breakout_triggers,
    detect_pullback_triggers,
    stop_loss_reference,
)

_BASE = datetime(2026, 11, 9, 10, 0, tzinfo=timezone.utc)

# Estrutura de referência: fundo 7 no índice 2, fundo 9 no índice 7 (HL);
# topo 20 no índice 4 (referência) e topo 15 no índice 8 (LH, confirmado em 10).
_LOWS = [8, 8, 7, 9, 10, 10, 10, 9, 10, 10, 11, 12, 12, 12]
_HIGHS = [12, 13, 14, 16, 20, 18, 12, 11, 15, 13, 12, 16, 17, 17]


def _series(
    *,
    lows: list[float] | None = None,
    highs: list[float] | None = None,
    closes: dict[int, float] | None = None,
) -> tuple[Candle, ...]:
    lows = _LOWS if lows is None else lows
    highs = _HIGHS if highs is None else highs
    assert len(lows) == len(highs)
    closes = closes or {}
    candles = []
    for index, (low, high) in enumerate(zip(lows, highs, strict=True)):
        middle = (low + high) / 2
        candles.append(
            Candle(
                timestamp=_BASE + timedelta(hours=index),
                open=middle,
                high=high,
                low=low,
                close=closes.get(index, middle),
            )
        )
    return tuple(candles)


def test_pullback_trigger_requires_close_strictly_above_lh() -> None:
    candles = _series(closes={11: 15.5})

    triggers = detect_pullback_triggers(candles)

    assert triggers == (
        SetupTrigger(
            setup=SetupKind.PULLBACK,
            level=15.0,
            trigger_index=11,
            trigger_close=15.5,
            confirmed_index=8,
            higher_low_index=7,
            higher_low_price=9.0,
        ),
    )


def test_pullback_close_equal_to_lh_is_not_a_trigger() -> None:
    candles = _series(closes={11: 15.0})

    assert detect_pullback_triggers(candles) == ()


def test_pullback_same_pair_emits_only_the_first_trigger() -> None:
    candles = _series(closes={11: 15.5, 12: 16.0, 13: 16.5})

    triggers = detect_pullback_triggers(candles)

    assert len(triggers) == 1
    assert triggers[0].trigger_index == 11


def test_pullback_does_not_anticipate_the_trigger() -> None:
    # Fechamento acima do nível antes de o LH ser confirmado (índice 10).
    candles = _series(closes={4: 19.0})

    assert detect_pullback_triggers(candles) == ()


def test_pullback_accepts_a_higher_low_formed_after_the_lower_high() -> None:
    # HL no índice 11, confirmado em 13, depois do LH do índice 8; D-034 pede
    # apenas que exista um HL, não que ele seja o mais recente da série.
    lows = [8, 8, 7, 9, 10, 10, 10, 9, 10, 10, 11, 9.5, 12, 12]
    candles = _series(lows=lows, closes={13: 15.5})

    triggers = detect_pullback_triggers(candles)

    assert len(triggers) == 1
    assert triggers[0].trigger_index == 13
    assert triggers[0].level == 15.0
    assert triggers[0].confirmed_index == 8


def test_pullback_without_lower_high_has_no_trigger() -> None:
    highs = [12, 13, 14, 16, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29]
    candles = _series(highs=highs, closes={11: 15.5})

    assert detect_pullback_triggers(candles) == ()


def test_pullback_without_higher_low_has_no_trigger() -> None:
    lows = [10, 10, 9, 10, 11, 11, 11, 8, 9, 9, 10, 10, 10, 10]
    candles = _series(lows=lows, closes={11: 15.5})

    assert detect_pullback_triggers(candles) == ()


def test_pullback_accepts_a_precomputed_analysis() -> None:
    candles = _series(closes={11: 15.5})
    analysis = analyze_structure(candles)

    assert detect_pullback_triggers(candles, analysis) == (
        detect_pullback_triggers(candles)[0],
    )


def test_pullback_rejects_invalid_analysis_type() -> None:
    candles = _series(closes={11: 15.5})

    with pytest.raises(TypeError):
        detect_pullback_triggers(candles, object())  # type: ignore[arg-type]


def test_pullback_result_is_independent_of_the_analysis_instance() -> None:
    candles = _series(closes={11: 15.5})
    analysis: StructureAnalysis = analyze_structure(candles)

    assert detect_pullback_triggers(candles, analysis) == detect_pullback_triggers(
        candles
    )


# --- Rompimento Direto (D-035) -------------------------------------------

# Resistência 20 no índice 4 (confirmada em 6); fundo 9 no índice 7 (HL,
# confirmado em 9, posterior à confirmação da resistência); fechamento acima
# de 20 no índice 11.
_BREAKOUT_HIGHS = [12, 13, 14, 16, 20, 18, 17, 16, 15, 14, 12, 21, 17, 17]


def _breakout_series(*, closes: dict[int, float], highs: list[float] | None = None):
    return _series(highs=highs or _BREAKOUT_HIGHS, closes=closes)


def test_breakout_trigger_needs_no_retest() -> None:
    candles = _breakout_series(closes={11: 20.5})

    triggers = detect_breakout_triggers(candles)

    assert triggers == (
        SetupTrigger(
            setup=SetupKind.BREAKOUT,
            level=20.0,
            trigger_index=11,
            trigger_close=20.5,
            confirmed_index=4,
            higher_low_index=7,
            higher_low_price=9.0,
        ),
    )


def test_breakout_close_equal_to_resistance_is_not_a_trigger() -> None:
    assert detect_breakout_triggers(_breakout_series(closes={11: 20.0})) == ()


def test_breakout_without_higher_low_after_resistance_has_no_trigger() -> None:
    lows = [8, 8, 7, 9, 10, 10, 10, 5, 6, 6, 7, 8, 8, 8]
    candles = _series(lows=lows, highs=_BREAKOUT_HIGHS, closes={11: 20.5})

    assert detect_breakout_triggers(candles) == ()


def test_breakout_does_not_trigger_before_the_higher_low_is_confirmed() -> None:
    # O fechamento do último candle analisado ainda não é posterior ao
    # candle que confirma o HL (índice 9).
    candles = _breakout_series(closes={11: 20.5})

    assert detect_breakout_triggers(candles[:10]) == ()


def test_breakout_same_pair_emits_only_the_first_trigger() -> None:
    highs = list(_BREAKOUT_HIGHS)
    highs[12] = 20.5
    candles = _breakout_series(highs=highs, closes={11: 20.5, 12: 20.3})

    triggers = detect_breakout_triggers(candles)

    assert len(triggers) == 1
    assert triggers[0].trigger_index == 11


def test_breakout_rejects_invalid_analysis_type() -> None:
    candles = _breakout_series(closes={11: 20.5})

    with pytest.raises(TypeError):
        detect_breakout_triggers(candles, object())  # type: ignore[arg-type]


def test_breakout_ignores_higher_low_formed_before_resistance_confirmation() -> None:
    # HL no índice 5 (confirmado em 7), mas o candle do fundo é anterior à
    # confirmação da resistência (índice 6). A D-035 §4 exige fundo posterior.
    lows = [8, 8, 7, 9.8, 10, 9.2, 10, 10, 10, 10, 11, 12, 12, 12]
    candles = _series(lows=lows, highs=_BREAKOUT_HIGHS, closes={11: 20.5})

    assert detect_breakout_triggers(candles) == ()


# --- Rompimento com Reteste (D-036) --------------------------------------

_RETEST_LOWS = [
    8, 8, 7, 9, 10, 10, 10, 9, 10, 19, 20.5, 20.4, 20.1, 20.6, 20.7, 20.8, 20.9,
]
_RETEST_HIGHS = [
    12, 13, 14, 16, 20, 18, 17, 16, 21, 20.8, 20.9, 21.0, 21.1, 21.2, 21.3,
    21.5, 21.6,
]


def _retest_series(
    *,
    lows: list[float] | None = None,
    closes: dict[int, float],
):
    return _series(lows=lows or _RETEST_LOWS, highs=_RETEST_HIGHS, closes=closes)


def test_breakout_retest_trigger_follows_rejection_and_higher_low() -> None:
    # Resistência 20 (confirmada em 6), rompimento no candle 8, reteste com
    # mínima 19 e fechamento 20.3 no candle 9, HL 20.1 confirmado em 14 e
    # gatilho acima da máxima da rejeição (20.8) no candle 15. O nível do
    # gatilho é a máxima da rejeição, não a resistência.
    candles = _retest_series(closes={8: 20.5, 9: 20.3, 15: 21.0})

    triggers = detect_breakout_retest_triggers(candles)

    assert triggers == (
        SetupTrigger(
            setup=SetupKind.BREAKOUT_RETEST,
            level=20.8,
            trigger_index=15,
            trigger_close=21.0,
            confirmed_index=9,
            higher_low_index=12,
            higher_low_price=20.1,
        ),
    )


def test_breakout_retest_requires_a_retest_candle() -> None:
    lows = list(_RETEST_LOWS)
    lows[9] = 20.5
    candles = _retest_series(lows=lows, closes={8: 20.5, 15: 21.0})

    assert detect_breakout_retest_triggers(candles) == ()


def test_breakout_retest_is_invalidated_by_a_close_below_resistance() -> None:
    # Invalidação no candle 15, depois da confirmação do HL (14) e antes do
    # candle 16 que fecharia acima da máxima da rejeição. Sem a checagem até
    # o gatilho, o candle 16 emitiria sinal.
    lows = list(_RETEST_LOWS)
    lows[15] = 19.5
    candles = _retest_series(
        lows=lows, closes={8: 20.5, 9: 20.3, 15: 19.9, 16: 21.0}
    )

    assert detect_breakout_retest_triggers(candles) == ()


def test_breakout_retest_higher_low_must_be_above_resistance() -> None:
    lows = list(_RETEST_LOWS)
    lows[12] = 19.8
    candles = _retest_series(lows=lows, closes={8: 20.5, 9: 20.3, 15: 21.0})

    assert detect_breakout_retest_triggers(candles) == ()


def test_breakout_retest_needs_the_initial_breakout() -> None:
    candles = _retest_series(closes={9: 20.3, 15: 21.0})

    assert detect_breakout_retest_triggers(candles) == ()


def test_breakout_retest_trigger_needs_close_above_the_rejection_high() -> None:
    candles = _retest_series(closes={8: 20.5, 9: 20.3, 15: 20.8})

    assert detect_breakout_retest_triggers(candles[:16]) == ()


def test_breakout_retest_rejects_invalid_analysis_type() -> None:
    candles = _retest_series(closes={8: 20.5, 9: 20.3, 15: 21.0})

    with pytest.raises(TypeError):
        detect_breakout_retest_triggers(candles, object())  # type: ignore[arg-type]


# --- Stop Loss inicial de referência (D-032) ------------------------------


def test_stop_loss_uses_half_atr_below_the_higher_low() -> None:
    trigger = detect_pullback_triggers(_series(closes={11: 15.5}))[0]

    assert stop_loss_reference(trigger, 2.0) == 8.0
    assert ATR_STOP_FACTOR == 0.5


def test_stop_loss_uses_the_retest_higher_low() -> None:
    trigger = detect_breakout_retest_triggers(
        _retest_series(closes={8: 20.5, 9: 20.3, 15: 21.0})
    )[0]

    assert stop_loss_reference(trigger, 1.4) == pytest.approx(19.4)


@pytest.mark.parametrize("atr", [0, -1.0, float("nan"), float("inf")])
def test_stop_loss_rejects_invalid_atr(atr: float) -> None:
    trigger = detect_pullback_triggers(_series(closes={11: 15.5}))[0]

    with pytest.raises(ValueError):
        stop_loss_reference(trigger, atr)


@pytest.mark.parametrize("atr", [True, "2.0", None])
def test_stop_loss_rejects_non_numeric_atr(atr: object) -> None:
    trigger = detect_pullback_triggers(_series(closes={11: 15.5}))[0]

    with pytest.raises(TypeError):
        stop_loss_reference(trigger, atr)  # type: ignore[arg-type]


def test_stop_loss_rejects_invalid_trigger() -> None:
    with pytest.raises(TypeError):
        stop_loss_reference(object(), 1.0)  # type: ignore[arg-type]
