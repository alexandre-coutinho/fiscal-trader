"""Testes da integração MarketSeries -> análise estrutural H1."""

from __future__ import annotations

from datetime import date, datetime, timedelta, timezone

import pytest

from trading_signals.engine import (
    InvalidDataError,
    MarketBar,
    MarketSeries,
    MarketTimeframe,
    Pivot,
    PivotKind,
    PriceAdjustment,
    analyze_market_series,
)

_BASE = datetime(2026, 11, 9, 10, 0, tzinfo=timezone.utc)


def _bar(index: int, low: float, *, complete: bool = True,
         timeframe: MarketTimeframe = MarketTimeframe.H1,
         adjustment: PriceAdjustment = PriceAdjustment.RAW) -> MarketBar:
    start = _BASE + timedelta(hours=index)
    return MarketBar(
        symbol="PETR4",
        timeframe=timeframe,
        start_at=start,
        end_at=start + timedelta(hours=1),
        session_date=date(2026, 11, 9),
        open=low + 0.5,
        high=low + 1.0,
        low=low,
        close=low + 0.5,
        financial_volume_brl=100_000.0,
        quantity_volume_shares=10_000,
        source_id="fixture",
        price_adjustment=adjustment,
        is_complete=complete,
    )


def _pivot_bars(*, last_complete: bool = True) -> tuple[MarketBar, ...]:
    lows = (12.0, 11.0, 10.0, 11.5, 12.5)
    return tuple(
        _bar(i, low, complete=(last_complete if i == 4 else True))
        for i, low in enumerate(lows)
    )


def test_analisa_market_series_completa_e_preserva_pivos_2_mais_2() -> None:
    bars = _pivot_bars()
    result = analyze_market_series(MarketSeries(bars))

    assert result.analyzed_bar_count == 5
    assert result.last_analyzed_index == 4
    snapshot = result.snapshot_at(4)
    assert len(snapshot.lows) == 1
    pivot = snapshot.lows[0]
    assert pivot.kind is PivotKind.LOW
    assert pivot.index == 2
    assert pivot.confirmation_index == 4


def test_market_series_expõe_prefixo_completo_sem_alterar_to_candles_estrito() -> None:
    series = MarketSeries(_pivot_bars(last_complete=False))

    assert len(series.closed_bars) == 4
    assert len(series.to_closed_candles()) == 4
    with pytest.raises(InvalidDataError, match="incompletos"):
        series.to_candles()


def test_candle_incompleto_no_final_nao_confirma_pivo_2_mais_2() -> None:
    result = analyze_market_series(MarketSeries(_pivot_bars(last_complete=False)))

    assert result.analyzed_bar_count == 4
    assert result.last_analyzed_index == 3
    assert result.snapshot_at(3).lows == ()

def test_resultado_identifica_explicitamente_o_candle_incompleto_excluido() -> None:
    series = MarketSeries(_pivot_bars(last_complete=False))
    result = analyze_market_series(series)

    assert result.excluded_incomplete_bar is series.bars[-1]


def test_resultado_nao_indica_candle_excluido_quando_serie_esta_completa() -> None:
    result = analyze_market_series(MarketSeries(_pivot_bars()))

    assert result.excluded_incomplete_bar is None


def test_indice_do_pivo_e_da_confirmacao_mantem_correspondencia_original() -> None:
    bars = tuple(_bar(i, low) for i, low in enumerate((12, 11, 10, 11.5, 12.5, 13.0)))
    # O sexto elemento é incompleto, mas o pivô anterior já foi confirmado.
    last = _bar(5, 13.0, complete=False)
    series = MarketSeries((*bars[:5], last))
    result = analyze_market_series(series)

    pivot = result.snapshot_at(4).lows[0]
    assert result.source_bar_for_pivot(pivot) is series.bars[pivot.index]
    assert result.source_bar_at(pivot.confirmation_index) is series.bars[4]
    assert result.source_bar_for_pivot(pivot).end_at == series.bars[2].end_at
    with pytest.raises(IndexError, match="candles completos"):
        result.source_bar_at(5)


def test_timestamp_do_pivo_identifica_inicio_e_end_at_fica_no_market_bar() -> None:
    bars = _pivot_bars()
    series = MarketSeries(bars)
    result = analyze_market_series(series)
    pivot = result.snapshot_at(4).lows[0]
    original = result.source_bar_for_pivot(pivot)

    assert pivot.timestamp == original.start_at.astimezone(timezone.utc)
    assert original.end_at == original.start_at + timedelta(hours=1)
    assert pivot.timestamp != original.end_at


def test_serie_com_apenas_um_candle_incompleto_produz_analise_vazia() -> None:
    series = MarketSeries((_bar(0, 10.0, complete=False),))
    result = analyze_market_series(series)

    assert result.analyzed_bar_count == 0
    assert result.last_analyzed_index == -1
    assert result.snapshot_at(-1).lows == ()
    with pytest.raises(IndexError):
        result.source_bar_at(0)


def test_rejeita_timeframe_que_nao_seja_h1() -> None:
    series = MarketSeries((_bar(0, 10.0, timeframe=MarketTimeframe.D1),))
    with pytest.raises(InvalidDataError, match="somente MarketSeries H1"):
        analyze_market_series(series)


def test_rejeita_ajuste_desconhecido_nos_candles_analisados() -> None:
    series = MarketSeries((_bar(0, 10.0, adjustment=PriceAdjustment.UNKNOWN),))
    with pytest.raises(InvalidDataError, match="Ajuste de preços desconhecido"):
        analyze_market_series(series)


def test_rejeita_argumento_que_nao_seja_market_series() -> None:
    with pytest.raises(TypeError, match="MarketSeries"):
        analyze_market_series(())  # type: ignore[arg-type]


def test_rejeita_pivo_de_outro_resultado() -> None:
    first = analyze_market_series(MarketSeries(_pivot_bars()))
    second_bars = tuple(_bar(i, low + 1.0) for i, low in enumerate((12, 11, 10, 11.5, 12.5)))
    second = analyze_market_series(MarketSeries(second_bars))
    foreign_pivot = second.snapshot_at(4).lows[0]

    with pytest.raises(InvalidDataError, match="não pertence"):
        first.source_bar_for_pivot(foreign_pivot)


def test_snapshot_rejeita_indice_do_candle_incompleto() -> None:
    result = analyze_market_series(MarketSeries(_pivot_bars(last_complete=False)))

    with pytest.raises(IndexError, match="último índice analisado"):
        result.snapshot_at(4)
    with pytest.raises(TypeError, match="deve ser int"):
        result.snapshot_at(True)  # type: ignore[arg-type]


def test_rejeita_pivo_de_tipo_ou_valor_nao_pertencente() -> None:
    result = analyze_market_series(MarketSeries(_pivot_bars()))
    forged = Pivot(
        kind=PivotKind.LOW,
        index=0,
        timestamp=_BASE,
        price=12.0,
        confirmation_index=2,
        confirmation_candle_timestamp=_BASE + timedelta(hours=2),
        label=result.snapshot_at(4).lows[0].label,
        reference_index=None,
        reference_price=None,
    )
    with pytest.raises(InvalidDataError, match="não pertence"):
        result.source_bar_for_pivot(forged)
