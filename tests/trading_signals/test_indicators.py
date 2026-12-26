"""Testes dos indicadores D1/H1 aprovados pela D-061 (INDICATORS.md R2).

Os dados são sintéticos e explícitos, sem dependência de provedores, para que
cada comportamento — fórmula, índice de aquecimento, validação, estado do
filtro e ausência de look-ahead — seja verificável de forma determinística.
"""

from __future__ import annotations

from datetime import date, datetime, timedelta, timezone
from zoneinfo import ZoneInfo

import pytest

from trading_signals.engine import (
    D1FilterState,
    FIRST_VALID_INDEX,
    VOLUME_SLOT_SESSIONS,
    InvalidDataError,
    MarketBar,
    MarketTimeframe,
    PriceAdjustment,
    VolumeSlotState,
    atr14_h1,
    compare_volume_by_slot,
    eligible_d1_bars,
    ema_d1,
    evaluate_d1_filter,
    rsi14_h1,
    stochastic_slow_h1,
    validate_d1_h1_coherence,
)

_BASE = datetime(2026, 1, 1, 0, 0, tzinfo=timezone.utc)
_REFERENCE_START = datetime(2026, 3, 2, 10, 0, tzinfo=timezone.utc)


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------


def _bar(
    index: int = 0,
    *,
    timeframe: MarketTimeframe = MarketTimeframe.H1,
    close: float = 10.0,
    high: float | None = None,
    low: float | None = None,
    open_: float | None = None,
    symbol: str = "PETR4",
    source_id: str = "fixture",
    adjustment: PriceAdjustment = PriceAdjustment.RAW,
    complete: bool = True,
    start_at: datetime | None = None,
    end_at: datetime | None = None,
    session_date: date | None = None,
) -> MarketBar:
    if start_at is None:
        step = timedelta(days=index) if timeframe is MarketTimeframe.D1 else timedelta(
            hours=index
        )
        start_at = _BASE + step
    if end_at is None:
        duration = (
            timedelta(days=1)
            if timeframe is MarketTimeframe.D1
            else timedelta(hours=1)
        )
        end_at = start_at + duration
    if open_ is None:
        open_ = close
    if high is None:
        high = max(open_, close) + 1.0
    if low is None:
        low = min(open_, close) - 1.0
    if session_date is None:
        session_date = start_at.date()
    return MarketBar(
        symbol=symbol,
        timeframe=timeframe,
        start_at=start_at,
        end_at=end_at,
        session_date=session_date,
        open=open_,
        high=high,
        low=low,
        close=close,
        financial_volume_brl=None,
        quantity_volume_shares=None,
        source_id=source_id,
        price_adjustment=adjustment,
        is_complete=complete,
    )


def _d1_series(
    closes: list[float],
    *,
    start: datetime = _BASE,
    symbol: str = "PETR4",
    source_id: str = "fixture",
    adjustment: PriceAdjustment = PriceAdjustment.RAW,
) -> tuple[MarketBar, ...]:
    return tuple(
        _bar(
            index,
            timeframe=MarketTimeframe.D1,
            close=close,
            start_at=start + timedelta(days=index),
            session_date=(start + timedelta(days=index)).date(),
            symbol=symbol,
            source_id=source_id,
            adjustment=adjustment,
        )
        for index, close in enumerate(closes)
    )


def _h1_series(
    closes: list[float],
    *,
    start: datetime = _BASE,
    symbol: str = "PETR4",
    source_id: str = "fixture",
    adjustment: PriceAdjustment = PriceAdjustment.RAW,
) -> tuple[MarketBar, ...]:
    return tuple(
        _bar(
            index,
            timeframe=MarketTimeframe.H1,
            close=close,
            start_at=start + timedelta(hours=index),
            session_date=(start + timedelta(hours=index)).date(),
            symbol=symbol,
            source_id=source_id,
            adjustment=adjustment,
        )
        for index, close in enumerate(closes)
    )


def _h1_ohlc(
    highs: list[float],
    lows: list[float],
    closes: list[float],
    *,
    start: datetime = _BASE,
) -> tuple[MarketBar, ...]:
    return tuple(
        _bar(
            index,
            timeframe=MarketTimeframe.H1,
            close=close,
            high=high,
            low=low,
            open_=close,
            start_at=start + timedelta(hours=index),
            session_date=(start + timedelta(hours=index)).date(),
        )
        for index, (high, low, close) in enumerate(zip(highs, lows, closes))
    )


def _reference(
    start_at: datetime = _REFERENCE_START,
    *,
    session_date: date | None = None,
    symbol: str = "PETR4",
    source_id: str = "fixture",
    adjustment: PriceAdjustment = PriceAdjustment.RAW,
    complete: bool = True,
    timeframe: MarketTimeframe = MarketTimeframe.H1,
) -> MarketBar:
    return _bar(
        timeframe=timeframe,
        close=100.0,
        high=101.0,
        low=99.0,
        start_at=start_at,
        end_at=start_at + timedelta(hours=1),
        session_date=session_date or start_at.date(),
        symbol=symbol,
        source_id=source_id,
        adjustment=adjustment,
        complete=complete,
    )


class _SinglePass:
    """Iterável que falha se for percorrido mais de uma vez."""

    def __init__(self, bars: tuple[MarketBar, ...]) -> None:
        self._bars = bars
        self.iterations = 0

    def __iter__(self):
        self.iterations += 1
        if self.iterations > 1:
            raise AssertionError("iterável consumido mais de uma vez")
        return iter(self._bars)


_RISING = [10.0 + 0.1 * index for index in range(60)]
_FALLING = [20.0 - 0.1 * index for index in range(60)]


def _reversal(
    up_n: int, up_slope: float, down_n: int, down_slope: float
) -> list[float]:
    """Série de 80 dias: alta linear, reversão e cauda lateral de +0,01/dia."""
    closes = [10.0 + up_slope * index for index in range(up_n)]
    peak = closes[-1]
    closes.extend(peak - down_slope * (offset + 1) for offset in range(down_n))
    last = closes[-1]
    closes.extend(last + 0.01 * offset for offset in range(80 - len(closes)))
    return closes


# ---------------------------------------------------------------------------
# EMA — T01 a T05, T29 a T31
# ---------------------------------------------------------------------------


def test_ema_semente_igual_a_sma_inicial() -> None:
    bars = _d1_series([float(value) for value in range(2, 26)])
    result = ema_d1(bars, 9)
    assert result[8] == pytest.approx(sum(range(2, 11)) / 9)


def test_ema_recorrencia_exponencial() -> None:
    bars = _d1_series([float(value) for value in range(2, 26)])
    result = ema_d1(bars, 9)
    alpha = 2.0 / 10.0
    assert result[9] == pytest.approx(alpha * 11.0 + (1.0 - alpha) * result[8])


@pytest.mark.parametrize("period", [9, 21, 50])
def test_ema_primeiro_indice_valido(period: int) -> None:
    bars = _d1_series([float(value) for value in range(2, 62)])
    result = ema_d1(bars, period)
    assert result[period - 2] is None
    assert result[period - 1] == pytest.approx(
        sum(range(2, period + 2)) / period
    )


@pytest.mark.parametrize("period", [9, 21, 50])
def test_ema_aquecimento_permanece_none(period: int) -> None:
    bars = _d1_series([10.0 + index for index in range(60)])
    result = ema_d1(bars, period)
    assert all(value is None for value in result[: period - 1])


def test_ema_nao_modifica_entrada() -> None:
    bars = list(_d1_series([10.0 + index for index in range(30)]))
    original = list(bars)
    ema_d1(bars, 9)
    assert bars == original
    assert all(left is right for left, right in zip(bars, original))


@pytest.mark.parametrize("period", [0, 1, 8, 10, 20, 49, 51, 200, -9])
def test_rejeita_periodos_ema_nao_aprovados(period: int) -> None:
    with pytest.raises(InvalidDataError, match="period"):
        ema_d1(_d1_series([10.0] * 60), period)


@pytest.mark.parametrize("period", [True, False])
def test_rejeita_booleanos_como_periodo(period: bool) -> None:
    with pytest.raises(InvalidDataError, match="period"):
        ema_d1(_d1_series([10.0] * 60), period)


@pytest.mark.parametrize("period", [9.0, 21.0, 49.5, "9", None, object()])
def test_rejeita_tipos_invalidos_para_periodo(period: object) -> None:
    with pytest.raises(InvalidDataError, match="period"):
        ema_d1(_d1_series([10.0] * 60), period)  # type: ignore[arg-type]


def test_periodo_invalido_nao_consome_iteravel() -> None:
    bars = _SinglePass(_d1_series([10.0] * 60))
    with pytest.raises(InvalidDataError):
        ema_d1(bars, 10)  # type: ignore[arg-type]
    assert bars.iterations == 0


def test_ema_aceita_periodo_valido_com_iteravel_de_consumo_unico() -> None:
    bars = _SinglePass(_d1_series([10.0 + index for index in range(60)]))
    assert len(ema_d1(bars, 21)) == 60
    assert bars.iterations == 1


# ---------------------------------------------------------------------------
# RSI(14) — T06 a T11
# ---------------------------------------------------------------------------

_RSI_CLOSES = [
    10.0,
    11.0,
    10.5,
    11.5,
    11.0,
    12.0,
    11.5,
    12.5,
    12.0,
    13.0,
    12.5,
    13.5,
    13.0,
    14.0,
    13.5,
]


def test_rsi_inicializacao_com_quatorze_movimentos() -> None:
    result = rsi14_h1(_h1_series(_RSI_CLOSES))
    # 7 ganhos de 1,0 e 7 perdas de 0,5 → RS = 2 → RSI = 66,666...
    assert result[14] == pytest.approx(200.0 / 3.0)


def test_rsi_recorrencia_de_wilder() -> None:
    result = rsi14_h1(_h1_series([*_RSI_CLOSES, 14.5]))
    # avg_gain = 15/28, avg_loss = 13/56 → RS = 30/13 → RSI = 3000/43.
    assert result[15] == pytest.approx(3000.0 / 43.0)


def test_rsi_primeiro_indice_valido_igual_a_quatorze() -> None:
    result = rsi14_h1(_h1_series([10.0 + index for index in range(30)]))
    assert result[13] is None
    assert result[14] is not None


def test_rsi_mercado_sem_ganhos_e_sem_perdas_produz_50() -> None:
    result = rsi14_h1(_h1_series([10.0] * 30))
    assert result[14] == pytest.approx(50.0)
    assert result[-1] == pytest.approx(50.0)


def test_rsi_sem_perdas_produz_100() -> None:
    result = rsi14_h1(_h1_series([10.0 + index for index in range(30)]))
    assert result[14] == pytest.approx(100.0)
    assert result[-1] == pytest.approx(100.0)


def test_rsi_sem_ganhos_produz_0() -> None:
    result = rsi14_h1(_h1_series([40.0 - index for index in range(30)]))
    assert result[14] == pytest.approx(0.0)
    assert result[-1] == pytest.approx(0.0)


# ---------------------------------------------------------------------------
# Estocástico Lento (14,3,3) — T12 a T19
# ---------------------------------------------------------------------------


def test_estocastico_janela_inclusiva_de_quatorze_candles() -> None:
    highs = [20.0] + [10.0] * 14
    lows = [9.0] * 15
    closes = [9.5] * 15
    raw, _, _ = stochastic_slow_h1(_h1_ohlc(highs, lows, closes))
    assert raw[13] == pytest.approx(100.0 * 0.5 / 11.0)
    assert raw[14] == pytest.approx(50.0)


def test_estocastico_k_bruto_correto() -> None:
    bars = _h1_ohlc([10.0] * 14, [8.0] * 14, [9.5] * 14)
    raw, _, _ = stochastic_slow_h1(bars)
    assert raw[13] == pytest.approx(75.0)


def test_estocastico_k_bruto_primeiro_indice_valido_13() -> None:
    bars = _h1_series([10.0 + 0.1 * index for index in range(20)])
    raw, _, _ = stochastic_slow_h1(bars)
    assert raw[12] is None
    assert raw[13] is not None


def test_estocastico_k_lento_primeiro_indice_valido_15() -> None:
    bars = _h1_series([10.0 + 0.1 * index for index in range(20)])
    _, slow, _ = stochastic_slow_h1(bars)
    assert slow[14] is None
    assert slow[15] is not None


def test_estocastico_d_lento_primeiro_indice_valido_17() -> None:
    bars = _h1_series([10.0 + 0.1 * index for index in range(20)])
    _, _, slow_d = stochastic_slow_h1(bars)
    assert slow_d[16] is None
    assert slow_d[17] is not None


def test_estocastico_maxima_igual_a_minima_produz_none() -> None:
    bars = _h1_ohlc([10.0] * 14, [10.0] * 14, [10.0] * 14)
    raw, _, _ = stochastic_slow_h1(bars)
    assert raw[13] is None


def test_estocastico_none_em_janela_sma_propaga_none() -> None:
    # Barras 0..14 totalmente planas (HH14 == LL14) tornam o %K bruto None;
    # a partir de 15 há amplitude, mas o None permanece nas médias afetadas.
    highs = [10.0] * 15 + [12.0] * 5
    lows = [10.0] * 15 + [9.0] * 5
    closes = [10.0] * 15 + [10.5] * 5
    raw, slow, slow_d = stochastic_slow_h1(_h1_ohlc(highs, lows, closes))

    assert raw[13] is None
    assert raw[14] is None
    assert raw[15] is not None
    assert slow[15] is None
    assert slow[17] is not None
    assert slow_d[17] is None
    assert slow_d[19] is not None


def test_estocastico_retorna_tres_tuplas_alinhadas() -> None:
    bars = _h1_series([10.0 + 0.1 * index for index in range(20)])
    result = stochastic_slow_h1(bars)
    assert isinstance(result, tuple) and len(result) == 3
    assert all(isinstance(series, tuple) for series in result)
    assert all(len(series) == len(bars) for series in result)


# ---------------------------------------------------------------------------
# ATR(14) — T20 a T24
# ---------------------------------------------------------------------------


def test_atr_true_range_da_primeira_barra() -> None:
    highs = [12.0] + [11.0] * 13
    lows = [7.0] + [9.0] * 13
    closes = [10.0] * 14
    result = atr14_h1(_h1_ohlc(highs, lows, closes))
    assert result[13] == pytest.approx((5.0 + 13 * 2.0) / 14.0)


def test_atr_true_range_com_gaps() -> None:
    highs = [11.0, 16.0] + [12.0] * 12
    lows = [9.0, 11.0] + [10.0] * 12
    closes = [10.0, 11.0] + [11.0] * 12
    result = atr14_h1(_h1_ohlc(highs, lows, closes))
    assert result[13] == pytest.approx((2.0 + 6.0 + 12 * 2.0) / 14.0)


def test_atr_inicializacao_pela_sma_dos_quatorze_true_ranges() -> None:
    bars = _h1_ohlc([11.0] * 14, [9.0] * 14, [10.0] * 14)
    result = atr14_h1(bars)
    assert result[12] is None
    assert result[13] == pytest.approx(2.0)


def test_atr_recorrencia_de_wilder() -> None:
    highs = [11.0] * 14 + [12.0]
    lows = [9.0] * 14 + [8.0]
    closes = [10.0] * 15
    result = atr14_h1(_h1_ohlc(highs, lows, closes))
    assert result[13] == pytest.approx(2.0)
    assert result[14] == pytest.approx((2.0 * 13 + 4.0) / 14.0)


def test_atr_zero_distinto_de_none() -> None:
    bars = _h1_ohlc([10.0] * 14, [10.0] * 14, [10.0] * 14)
    result = atr14_h1(bars)
    assert result[13] == pytest.approx(0.0)
    assert result[13] is not None


# ---------------------------------------------------------------------------
# Fronteiras exatas de aquecimento — B3
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("period", "short_length"),
    [(9, 8), (21, 20), (50, 49)],
)
def test_ema_fronteira_exata_de_comprimento(
    period: int, short_length: int
) -> None:
    short_closes = [10.0 + 0.1 * index for index in range(short_length)]
    short = ema_d1(_d1_series(short_closes), period)
    assert len(short) == short_length
    assert all(value is None for value in short)

    exact_closes = [10.0 + 0.1 * index for index in range(period)]
    exact = ema_d1(_d1_series(exact_closes), period)
    assert len(exact) == period
    assert all(value is None for value in exact[:-1])
    assert exact[-1] == pytest.approx(sum(exact_closes) / period)


def test_rsi_fronteira_exata_de_comprimento() -> None:
    short = rsi14_h1(_h1_series([10.0 + 0.1 * index for index in range(14)]))
    assert len(short) == 14
    assert all(value is None for value in short)

    exact_closes = [10.0 + 0.1 * index for index in range(15)]
    exact = rsi14_h1(_h1_series(exact_closes))
    assert len(exact) == 15
    assert all(value is None for value in exact[:14])
    assert exact[14] == pytest.approx(100.0)


def test_atr_fronteira_exata_de_comprimento() -> None:
    for length in (1, 13):
        bars = _h1_ohlc([11.0] * length, [9.0] * length, [10.0] * length)
        result = atr14_h1(bars)
        assert len(result) == length
        assert all(value is None for value in result)

    bars = _h1_ohlc([10.0] * 14, [10.0] * 14, [10.0] * 14)
    result = atr14_h1(bars)
    assert len(result) == 14
    assert all(value is None for value in result[:13])
    assert result[13] == pytest.approx(0.0)
    assert result[13] is not None


# ---------------------------------------------------------------------------
# Filtro D1, seleção e coerência — T25 a T28, T33 a T37, T39 a T41
# ---------------------------------------------------------------------------


def test_menos_de_50_barras_d1_resulta_indisponivel() -> None:
    bars = _d1_series([10.0 + 0.1 * index for index in range(49)])
    assert evaluate_d1_filter(bars, _reference()) is D1FilterState.INDISPONIVEL


def test_menos_de_duas_barras_elegiveis_resulta_indisponivel() -> None:
    bars = _d1_series(_RISING)
    reference = _reference(datetime(2026, 1, 2, 10, 0, tzinfo=timezone.utc))
    assert evaluate_d1_filter(bars, reference) is D1FilterState.INDISPONIVEL


def test_ema50_ausente_na_ultima_elegivel_resulta_indisponivel() -> None:
    # Referência 2026-01-22: elegíveis 0..20. EMA9 das duas últimas e EMA21
    # da última estão disponíveis; apenas EMA50 falha, isolando a cláusula.
    bars = _d1_series(_RISING)
    reference = _reference(datetime(2026, 1, 22, 10, 0, tzinfo=timezone.utc))
    eligible = eligible_d1_bars(bars, reference)
    assert [index for index, _ in eligible] == list(range(21))

    ema9 = ema_d1(bars, 9)
    ema21 = ema_d1(bars, 21)
    ema50 = ema_d1(bars, 50)
    assert ema9[19] is not None
    assert ema9[20] is not None
    assert ema21[20] is not None
    assert ema50[20] is None
    assert evaluate_d1_filter(bars, reference) is D1FilterState.INDISPONIVEL


def test_ema9_ausente_na_ultima_elegivel_resulta_indisponivel() -> None:
    # Referência 2026-01-03: elegíveis 0 e 1. EMA9 da última é a primeira
    # cláusula avaliada. Como a disponibilidade da EMA é monotônica no índice,
    # a penúltima também é None: não existe cenário canônico em que a última
    # esteja indisponível e a penúltima esteja disponível.
    bars = _d1_series(_RISING)
    reference = _reference(datetime(2026, 1, 3, 10, 0, tzinfo=timezone.utc))
    eligible = eligible_d1_bars(bars, reference)
    assert [index for index, _ in eligible] == [0, 1]

    ema9 = ema_d1(bars, 9)
    assert ema9[0] is None
    assert ema9[1] is None
    assert evaluate_d1_filter(bars, reference) is D1FilterState.INDISPONIVEL


def test_ema21_ausente_na_ultima_elegivel_resulta_indisponivel() -> None:
    # Referência 2026-01-12: elegíveis 0..10. EMA9 das duas últimas está
    # disponível, então a indisponibilidade vem de EMA21 da última; EMA50 é
    # verificada depois e não pode ser a causa do curto-circuito.
    bars = _d1_series(_RISING)
    reference = _reference(datetime(2026, 1, 12, 10, 0, tzinfo=timezone.utc))
    eligible = eligible_d1_bars(bars, reference)
    assert [index for index, _ in eligible] == list(range(11))

    ema9 = ema_d1(bars, 9)
    ema21 = ema_d1(bars, 21)
    assert ema9[9] is not None
    assert ema9[10] is not None
    assert ema21[10] is None
    assert evaluate_d1_filter(bars, reference) is D1FilterState.INDISPONIVEL


def test_barra_d1_da_mesma_sessao_da_referencia_nao_e_elegivel() -> None:
    start = datetime(2026, 3, 1, 0, 0, tzinfo=timezone.utc)
    previous = _bar(
        timeframe=MarketTimeframe.D1,
        close=10.0,
        start_at=start,
        end_at=start + timedelta(days=1),
        session_date=date(2026, 3, 1),
    )
    same_session = _bar(
        timeframe=MarketTimeframe.D1,
        close=10.2,
        start_at=datetime(2026, 3, 2, 0, 0, tzinfo=timezone.utc),
        end_at=datetime(2026, 3, 2, 9, 0, tzinfo=timezone.utc),
        session_date=date(2026, 3, 2),
    )
    reference = _reference(
        datetime(2026, 3, 2, 10, 0, tzinfo=timezone.utc),
        session_date=date(2026, 3, 2),
    )
    eligible = eligible_d1_bars((previous, same_session), reference)
    assert [bar for _, bar in eligible] == [previous]


def test_selecao_exige_session_date_anterior() -> None:
    previous = _bar(
        timeframe=MarketTimeframe.D1,
        close=10.0,
        start_at=datetime(2026, 3, 1, 0, 0, tzinfo=timezone.utc),
        end_at=datetime(2026, 3, 2, 0, 0, tzinfo=timezone.utc),
        session_date=date(2026, 3, 1),
    )
    same_session = _bar(
        timeframe=MarketTimeframe.D1,
        close=10.2,
        start_at=datetime(2026, 3, 3, 0, 0, tzinfo=timezone.utc),
        end_at=datetime(2026, 3, 5, 9, 0, tzinfo=timezone.utc),
        session_date=date(2026, 3, 5),
    )
    reference = _reference(
        datetime(2026, 3, 5, 10, 0, tzinfo=timezone.utc),
        session_date=date(2026, 3, 5),
    )
    eligible = eligible_d1_bars((previous, same_session), reference)
    assert eligible == ((0, previous),)


def test_selecao_exige_end_at_nao_posterior_ao_inicio_da_referencia() -> None:
    previous = _bar(
        timeframe=MarketTimeframe.D1,
        close=10.0,
        start_at=datetime(2026, 3, 1, 0, 0, tzinfo=timezone.utc),
        end_at=datetime(2026, 3, 2, 0, 0, tzinfo=timezone.utc),
        session_date=date(2026, 3, 1),
    )
    later_close = _bar(
        timeframe=MarketTimeframe.D1,
        close=10.2,
        start_at=datetime(2026, 3, 3, 0, 0, tzinfo=timezone.utc),
        end_at=datetime(2026, 3, 6, 0, 0, tzinfo=timezone.utc),
        session_date=date(2026, 3, 3),
    )
    reference = _reference(
        datetime(2026, 3, 5, 10, 0, tzinfo=timezone.utc),
        session_date=date(2026, 3, 5),
    )
    eligible = eligible_d1_bars((previous, later_close), reference)
    assert eligible == ((0, previous),)


def test_comparacao_de_instantes_equivalentes_em_utc() -> None:
    sao_paulo = ZoneInfo("America/Sao_Paulo")
    reference_start = datetime(2026, 3, 2, 10, 0, tzinfo=timezone.utc)
    bar = _bar(
        timeframe=MarketTimeframe.D1,
        close=10.0,
        start_at=datetime(2026, 3, 1, 0, 0, tzinfo=timezone.utc),
        end_at=datetime(2026, 3, 2, 7, 0, tzinfo=sao_paulo),
        session_date=date(2026, 3, 1),
    )
    reference = _reference(reference_start, session_date=date(2026, 3, 2))
    assert eligible_d1_bars((bar,), reference) == ((0, bar),)

    later = _bar(
        timeframe=MarketTimeframe.D1,
        close=10.0,
        start_at=datetime(2026, 3, 1, 0, 0, tzinfo=timezone.utc),
        end_at=datetime(2026, 3, 2, 7, 0, 1, tzinfo=sao_paulo),
        session_date=date(2026, 3, 1),
    )
    assert eligible_d1_bars((later,), reference) == ()


def test_preservacao_dos_indices_originais_apos_selecao() -> None:
    same_session = _bar(
        timeframe=MarketTimeframe.D1,
        close=10.0,
        start_at=datetime(2026, 3, 3, 0, 0, tzinfo=timezone.utc),
        end_at=datetime(2026, 3, 4, 0, 0, tzinfo=timezone.utc),
        session_date=date(2026, 3, 5),
    )
    first = _bar(
        timeframe=MarketTimeframe.D1,
        close=10.2,
        start_at=datetime(2026, 3, 4, 0, 0, tzinfo=timezone.utc),
        end_at=datetime(2026, 3, 5, 0, 0, tzinfo=timezone.utc),
        session_date=date(2026, 3, 4),
    )
    second = _bar(
        timeframe=MarketTimeframe.D1,
        close=10.4,
        start_at=datetime(2026, 3, 5, 0, 0, tzinfo=timezone.utc),
        end_at=datetime(2026, 3, 5, 9, 0, tzinfo=timezone.utc),
        session_date=date(2026, 3, 4),
    )
    reference = _reference(
        datetime(2026, 3, 5, 10, 0, tzinfo=timezone.utc),
        session_date=date(2026, 3, 5),
    )
    bars = (same_session, first, second)
    eligible = eligible_d1_bars(bars, reference)
    assert [index for index, _ in eligible] == [1, 2]
    assert [bar for _, bar in eligible] == [first, second]
    assert all(selected is bars[index] for index, selected in eligible)


@pytest.mark.parametrize(
    "reference",
    [
        _reference(complete=False),
        _reference(timeframe=MarketTimeframe.D1),
        _reference(adjustment=PriceAdjustment.UNKNOWN),
    ],
)
def test_selecao_valida_a_referencia_individualmente(
    reference: MarketBar,
) -> None:
    with pytest.raises(InvalidDataError):
        eligible_d1_bars(_d1_series([10.0]), reference)


def test_selecao_rejeita_barra_d1_incompleta() -> None:
    bars = _d1_series([10.0, 10.1])
    invalid = (
        *bars[:-1],
        _bar(1, timeframe=MarketTimeframe.D1, complete=False),
    )
    with pytest.raises(InvalidDataError, match="incompleta"):
        eligible_d1_bars(invalid, _reference())


def test_selecao_de_d1_vazia_retorna_tupla_vazia() -> None:
    assert eligible_d1_bars((), _reference()) == ()


def test_selecao_de_d1_vazia_nao_compara_metadados_da_referencia() -> None:
    reference = _reference(
        symbol="VALE3",
        source_id="outra-fonte",
        adjustment=PriceAdjustment.ADJUSTED,
    )
    assert eligible_d1_bars((), reference) == ()


def test_selecao_de_d1_vazia_ainda_valida_a_referencia() -> None:
    with pytest.raises(InvalidDataError, match="completa"):
        eligible_d1_bars((), _reference(complete=False))


@pytest.mark.parametrize(
    ("field", "kwargs"),
    [
        ("symbol", {"symbol": "VALE3"}),
        ("source_id", {"source_id": "outra-fonte"}),
        ("price_adjustment", {"adjustment": PriceAdjustment.ADJUSTED}),
    ],
)
def test_selecao_rejeita_metadados_incompativeis_com_a_referencia(
    field: str, kwargs: dict[str, object]
) -> None:
    reference = _reference(**kwargs)  # type: ignore[arg-type]
    with pytest.raises(InvalidDataError, match=field):
        eligible_d1_bars(_d1_series(_RISING), reference)


def test_selecao_valida_d1_antes_da_referencia() -> None:
    invalid = (
        _bar(
            0,
            timeframe=MarketTimeframe.D1,
            adjustment=PriceAdjustment.UNKNOWN,
        ),
        _bar(1, timeframe=MarketTimeframe.D1),
    )
    with pytest.raises(InvalidDataError, match="desconhecido"):
        eligible_d1_bars(invalid, _reference(complete=False))


def test_selecao_valida_d1_antes_do_tipo_da_referencia() -> None:
    invalid = (_bar(0, timeframe=MarketTimeframe.D1, complete=False),)
    with pytest.raises(InvalidDataError, match="incompleta"):
        eligible_d1_bars(invalid, object())  # type: ignore[arg-type]


def test_distincao_entre_aprovado_reprovado_e_indisponivel() -> None:
    reference = _reference()
    assert evaluate_d1_filter(_d1_series(_RISING), reference) is D1FilterState.APROVADO
    assert evaluate_d1_filter(_d1_series(_FALLING), reference) is D1FilterState.REPROVADO
    assert evaluate_d1_filter((), reference) is D1FilterState.INDISPONIVEL


def _assert_reprovado_por_condicao(
    closes: list[float], esperado: dict[str, bool]
) -> None:
    bars = _d1_series(closes)
    reference = _reference(datetime(2026, 4, 1, 10, 0, tzinfo=timezone.utc))
    eligible = eligible_d1_bars(bars, reference)
    assert [index for index, _ in eligible] == list(range(len(closes)))

    ema9 = ema_d1(bars, 9)
    ema21 = ema_d1(bars, 21)
    ema50 = ema_d1(bars, 50)
    last = len(closes) - 1
    previous = last - 1
    condicoes = {
        "C1": closes[last] > ema50[last],
        "C2": ema9[last] > ema21[last],
        "C3": ema21[last] > ema50[last],
        "C4": ema9[last] > ema9[previous],
    }
    assert condicoes == esperado
    assert evaluate_d1_filter(bars, reference) is D1FilterState.REPROVADO


# C1 não pode ser isolado com C2, C3 e C4 simultaneamente verdadeiras e dados
# canônicos: C4 verdadeira implica close[t] > EMA9[t]; combinada com C2 e C3,
# implica close[t] > EMA50[t], contradizendo C1 falsa. O cenário de C1 usa a
# maior combinação natural possível: C2 e C3 verdadeiras, C4 necessariamente
# falsa; a reprovação é atribuída a C1, primeira condição avaliada.
@pytest.mark.parametrize(
    ("closes", "esperado"),
    [
        pytest.param(
            [10.0 + 0.2 * index for index in range(60)] + [15.0],
            {"C1": False, "C2": True, "C3": True, "C4": False},
            id="C1-fechamento-nao-supera-ema50",
        ),
        pytest.param(
            _reversal(40, 0.2, 8, 0.5),
            {"C1": True, "C2": False, "C3": True, "C4": True},
            id="C2-ema9-nao-supera-ema21",
        ),
        pytest.param(
            _reversal(40, 0.05, 3, 0.5),
            {"C1": True, "C2": True, "C3": False, "C4": True},
            id="C3-ema21-nao-supera-ema50",
        ),
        pytest.param(
            _reversal(60, 0.2, 12, 0.1),
            {"C1": True, "C2": True, "C3": True, "C4": False},
            id="C4-ema9-nao-sobe",
        ),
    ],
)
def test_t37_reprovado_por_cada_condicao_individual(
    closes: list[float], esperado: dict[str, bool]
) -> None:
    _assert_reprovado_por_condicao(closes, esperado)


def test_validador_retorna_none_para_series_coerentes() -> None:
    d1 = _d1_series([10.0, 10.1, 10.2])
    h1 = _h1_series([10.0, 10.1, 10.2])
    assert validate_d1_h1_coherence(d1, h1) is None


@pytest.mark.parametrize("field", ["symbol", "source_id", "price_adjustment"])
def test_incompatibilidade_efetiva_de_metadados_produz_erro(field: str) -> None:
    d1 = _d1_series([10.0, 10.1, 10.2])
    if field == "symbol":
        h1 = _h1_series([10.0, 10.1, 10.2], symbol="VALE3")
    elif field == "source_id":
        h1 = _h1_series([10.0, 10.1, 10.2], source_id="outra-fonte")
    else:
        h1 = _h1_series(
            [10.0, 10.1, 10.2], adjustment=PriceAdjustment.ADJUSTED
        )
    with pytest.raises(InvalidDataError, match=field):
        validate_d1_h1_coherence(d1, h1)


@pytest.mark.parametrize(
    ("field", "kwargs"),
    [
        ("symbol", {"symbol": "VALE3"}),
        ("source_id", {"source_id": "outra-fonte"}),
        ("price_adjustment", {"adjustment": PriceAdjustment.ADJUSTED}),
    ],
)
def test_filtro_rejeita_metadados_incompativeis_com_a_referencia(
    field: str, kwargs: dict[str, object]
) -> None:
    bars = _d1_series(_RISING)
    reference = _reference(**kwargs)  # type: ignore[arg-type]
    with pytest.raises(InvalidDataError, match=field):
        evaluate_d1_filter(bars, reference)


def test_filtro_com_d1_vazia_nao_compara_metadados_da_referencia() -> None:
    reference = _reference(
        symbol="VALE3",
        source_id="outra-fonte",
        adjustment=PriceAdjustment.ADJUSTED,
    )
    assert evaluate_d1_filter((), reference) is D1FilterState.INDISPONIVEL


def test_validador_rejeita_sequencia_vazia() -> None:
    h1 = _h1_series([10.0, 10.1])
    d1 = _d1_series([10.0, 10.1])
    with pytest.raises(InvalidDataError, match="vazias"):
        validate_d1_h1_coherence((), h1)
    with pytest.raises(InvalidDataError, match="vazias"):
        validate_d1_h1_coherence(d1, ())


def test_filtro_com_d1_vazia_e_referencia_valida_retorna_indisponivel() -> None:
    assert evaluate_d1_filter((), _reference()) is D1FilterState.INDISPONIVEL


@pytest.mark.parametrize(
    "reference",
    [
        _reference(complete=False),
        _reference(timeframe=MarketTimeframe.D1),
        _reference(adjustment=PriceAdjustment.UNKNOWN),
    ],
)
def test_referencia_invalida_produz_erro_mesmo_com_d1_vazia(
    reference: MarketBar,
) -> None:
    with pytest.raises(InvalidDataError):
        evaluate_d1_filter((), reference)


def test_validador_retorna_none_ou_levanta_excecao() -> None:
    d1 = _d1_series([10.0, 10.1])
    coherent = _h1_series([10.0, 10.1])
    incompatible = _h1_series([10.0, 10.1], source_id="outra-fonte")
    assert validate_d1_h1_coherence(d1, coherent) is None
    with pytest.raises(InvalidDataError):
        validate_d1_h1_coherence(d1, incompatible)


# ---------------------------------------------------------------------------
# Precedência entre vazio e integridade — T32
# ---------------------------------------------------------------------------


def test_d1_vazia_e_h1_com_barra_invalida_prevalece_integridade() -> None:
    invalid_h1 = _h1_series([10.0, 10.1, 10.2])
    invalid_h1 = (*invalid_h1[:-1], _bar(2, complete=False))
    with pytest.raises(InvalidDataError, match="incompleta"):
        validate_d1_h1_coherence((), invalid_h1)


def test_h1_vazia_e_d1_com_barra_invalida_prevalece_integridade() -> None:
    invalid_d1 = _d1_series([10.0, 10.1, 10.2])
    invalid_d1 = (
        *invalid_d1[:-1],
        _bar(2, timeframe=MarketTimeframe.D1, complete=False),
    )
    with pytest.raises(InvalidDataError, match="incompleta"):
        validate_d1_h1_coherence(invalid_d1, ())


def test_filtro_nao_converte_barra_invalida_em_indisponivel() -> None:
    short = _d1_series([10.0] * 20)
    invalid = (*short[:-1], _bar(19, timeframe=MarketTimeframe.D1, complete=False))
    with pytest.raises(InvalidDataError, match="incompleta"):
        evaluate_d1_filter(invalid, _reference())


# ---------------------------------------------------------------------------
# Integridade transversal, iteráveis e imutabilidade
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("function", "timeframe"),
    [
        (lambda bars: ema_d1(bars, 9), MarketTimeframe.D1),
        (rsi14_h1, MarketTimeframe.H1),
        (stochastic_slow_h1, MarketTimeframe.H1),
        (atr14_h1, MarketTimeframe.H1),
    ],
    ids=["ema", "rsi", "estocastico", "atr"],
)
def test_indicadores_rejeitam_timeframe_incorreto(function, timeframe) -> None:
    wrong = (
        MarketTimeframe.H1
        if timeframe is MarketTimeframe.D1
        else MarketTimeframe.D1
    )
    bars = tuple(
        _bar(index, timeframe=wrong, start_at=_BASE + timedelta(hours=index))
        for index in range(5)
    )
    with pytest.raises(InvalidDataError, match="Timeframe"):
        function(bars)


@pytest.mark.parametrize(
    ("function", "timeframe"),
    [
        (lambda bars: ema_d1(bars, 9), MarketTimeframe.D1),
        (rsi14_h1, MarketTimeframe.H1),
        (stochastic_slow_h1, MarketTimeframe.H1),
        (atr14_h1, MarketTimeframe.H1),
    ],
    ids=["ema", "rsi", "estocastico", "atr"],
)
def test_indicadores_rejeitam_barra_incompleta(function, timeframe) -> None:
    bars = tuple(
        _bar(index, timeframe=timeframe, complete=index != 2)
        for index in range(5)
    )
    with pytest.raises(InvalidDataError, match="incompleta"):
        function(bars)


@pytest.mark.parametrize(
    ("function", "timeframe"),
    [
        (lambda bars: ema_d1(bars, 9), MarketTimeframe.D1),
        (rsi14_h1, MarketTimeframe.H1),
        (stochastic_slow_h1, MarketTimeframe.H1),
        (atr14_h1, MarketTimeframe.H1),
    ],
    ids=["ema", "rsi", "estocastico", "atr"],
)
def test_indicadores_rejeitam_ajuste_desconhecido(function, timeframe) -> None:
    bars = tuple(
        _bar(
            index,
            timeframe=timeframe,
            adjustment=PriceAdjustment.UNKNOWN,
        )
        for index in range(5)
    )
    with pytest.raises(InvalidDataError, match="desconhecido"):
        function(bars)


def test_indicadores_rejeitam_homogeneidade_de_symbol() -> None:
    bars = _d1_series([10.0, 10.1])
    bars = (*bars[:-1], _bar(1, timeframe=MarketTimeframe.D1, symbol="VALE3"))
    with pytest.raises(InvalidDataError, match="ativos"):
        ema_d1(bars, 9)


def test_indicadores_rejeitam_homogeneidade_de_fonte() -> None:
    bars = _d1_series([10.0, 10.1])
    bars = (
        *bars[:-1],
        _bar(1, timeframe=MarketTimeframe.D1, source_id="outra-fonte"),
    )
    with pytest.raises(InvalidDataError, match="fontes"):
        ema_d1(bars, 9)


def test_indicadores_rejeitam_homogeneidade_de_ajuste() -> None:
    bars = _d1_series([10.0, 10.1])
    bars = (
        *bars[:-1],
        _bar(
            1,
            timeframe=MarketTimeframe.D1,
            adjustment=PriceAdjustment.ADJUSTED,
        ),
    )
    with pytest.raises(InvalidDataError, match="ajuste"):
        ema_d1(bars, 9)


def test_indicadores_rejeitam_ordem_cronologica() -> None:
    first = _bar(0, timeframe=MarketTimeframe.D1)
    second = _bar(1, timeframe=MarketTimeframe.D1)
    with pytest.raises(InvalidDataError, match="ordem"):
        ema_d1((second, first), 9)


def test_indicadores_rejeitam_sobreposicao() -> None:
    first = _bar(0, timeframe=MarketTimeframe.D1)
    overlapping = _bar(
        1,
        timeframe=MarketTimeframe.D1,
        start_at=first.end_at - timedelta(hours=1),
    )
    with pytest.raises(InvalidDataError, match="sobrepost"):
        ema_d1((first, overlapping), 9)


def test_rejeita_elemento_que_nao_e_market_bar() -> None:
    with pytest.raises(TypeError, match="MarketBar"):
        rsi14_h1((_bar(0), object()))  # type: ignore[arg-type]


def test_rejeita_entrada_nao_iteravel() -> None:
    with pytest.raises(TypeError, match="iterável"):
        rsi14_h1(_bar(0))  # type: ignore[arg-type]


def test_rejeita_referencia_que_nao_e_market_bar() -> None:
    with pytest.raises(TypeError, match="MarketBar"):
        eligible_d1_bars(_d1_series([10.0]), object())  # type: ignore[arg-type]


def test_indicadores_individuais_aceitam_entrada_vazia() -> None:
    assert ema_d1((), 9) == ()
    assert rsi14_h1(()) == ()
    assert atr14_h1(()) == ()
    assert stochastic_slow_h1(()) == ((), (), ())


def test_indicadores_preservam_imutabilidade_da_entrada() -> None:
    bars = list(_h1_series([10.0 + 0.1 * index for index in range(30)]))
    original = list(bars)
    rsi14_h1(bars)
    stochastic_slow_h1(bars)
    atr14_h1(bars)
    assert bars == original
    assert all(left is right for left, right in zip(bars, original))


def test_validador_consome_cada_iteravel_uma_unica_vez() -> None:
    d1 = _SinglePass(_d1_series([10.0, 10.1]))
    h1 = _SinglePass(_h1_series([10.0, 10.1]))
    assert validate_d1_h1_coherence(d1, h1) is None
    assert (d1.iterations, h1.iterations) == (1, 1)


def test_filtro_consome_d1_uma_unica_vez() -> None:
    bars = _SinglePass(_d1_series(_RISING))
    assert evaluate_d1_filter(bars, _reference()) is D1FilterState.APROVADO
    assert bars.iterations == 1


def test_selecao_consome_d1_uma_unica_vez() -> None:
    bars = _SinglePass(_d1_series(_RISING))
    eligible_d1_bars(bars, _reference())
    assert bars.iterations == 1


# ---------------------------------------------------------------------------
# Lacunas e ausência de look-ahead
# ---------------------------------------------------------------------------


def test_lacuna_nao_reinicia_aquecimento() -> None:
    closes = [10.0 + 0.1 * index for index in range(20)]
    contiguous = _h1_series(closes)
    gapped = tuple(
        _bar(
            index,
            close=close,
            start_at=_BASE + timedelta(hours=index * 3),
            session_date=(_BASE + timedelta(hours=index * 3)).date(),
        )
        for index, close in enumerate(closes)
    )
    assert rsi14_h1(contiguous) == rsi14_h1(gapped)
    assert atr14_h1(contiguous) == atr14_h1(gapped)
    assert stochastic_slow_h1(contiguous) == stochastic_slow_h1(gapped)


@pytest.mark.parametrize(
    ("function", "timeframe"),
    [
        (lambda bars: ema_d1(bars, 9), MarketTimeframe.D1),
        (rsi14_h1, MarketTimeframe.H1),
        (stochastic_slow_h1, MarketTimeframe.H1),
        (atr14_h1, MarketTimeframe.H1),
    ],
    ids=["ema", "rsi", "estocastico", "atr"],
)
def test_prefixo_sem_look_ahead(function, timeframe) -> None:
    bars = (
        _d1_series([10.0 + 0.1 * index for index in range(30)])
        if timeframe is MarketTimeframe.D1
        else _h1_series([10.0 + 0.1 * index for index in range(30)])
    )

    full = function(bars)
    prefix = function(bars[:25])
    if isinstance(full, tuple) and full and isinstance(full[0], tuple):
        assert all(
            prefix_series == full_series[:25]
            for prefix_series, full_series in zip(prefix, full)
        )
    else:
        assert prefix == full[:25]


def test_filtro_nao_muda_com_barras_posteriores_a_referencia() -> None:
    bars = _d1_series(_RISING)
    reference = _reference()
    state = evaluate_d1_filter(bars, reference)

    extra = _d1_series(
        [16.0 + 0.1 * index for index in range(5)],
        start=_BASE + timedelta(days=60),
    )
    assert evaluate_d1_filter((*bars, *extra), reference) is state


def test_first_valid_index_e_imutavel() -> None:
    assert FIRST_VALID_INDEX["ema9"] == 8
    assert FIRST_VALID_INDEX["ema21"] == 20
    assert FIRST_VALID_INDEX["ema50"] == 49
    assert FIRST_VALID_INDEX["rsi14"] == 14
    assert FIRST_VALID_INDEX["stochastic_k"] == 13
    assert FIRST_VALID_INDEX["stochastic_k_slow"] == 15
    assert FIRST_VALID_INDEX["stochastic_d"] == 17
    assert FIRST_VALID_INDEX["atr14"] == 13
    with pytest.raises(TypeError):
        FIRST_VALID_INDEX["ema9"] = 0  # type: ignore[index]


def test_api_publica_exporta_indicadores() -> None:
    import trading_signals.engine as package

    for name in (
        "D1FilterState",
        "FIRST_VALID_INDEX",
        "ema_d1",
        "rsi14_h1",
        "stochastic_slow_h1",
        "atr14_h1",
        "eligible_d1_bars",
        "validate_d1_h1_coherence",
        "evaluate_d1_filter",
    ):
        assert hasattr(package, name)
        assert name in package.__all__


# ---------------------------------------------------------------------------
# Volume financeiro por faixa horária (D-031)
# ---------------------------------------------------------------------------

_REFERENCE_DAY = date(2026, 2, 1)


def _volume_bar(
    day: date,
    volume: float | None,
    *,
    hour: int = 10,
    symbol: str = "PETR4",
    source_id: str = "fixture",
    complete: bool = True,
) -> MarketBar:
    start = datetime(day.year, day.month, day.day, hour, tzinfo=timezone.utc)
    return MarketBar(
        symbol=symbol,
        timeframe=MarketTimeframe.H1,
        start_at=start,
        end_at=start + timedelta(hours=1),
        session_date=day,
        open=10.0,
        high=11.0,
        low=9.0,
        close=10.0,
        financial_volume_brl=volume,
        quantity_volume_shares=None,
        source_id=source_id,
        price_adjustment=PriceAdjustment.RAW,
        is_complete=complete,
    )


def _prior_sessions(count: int) -> list[date]:
    return [date(2026, 1, 1) + timedelta(days=index) for index in range(count)]


def test_volume_slot_compares_with_the_same_hour_only() -> None:
    days = _prior_sessions(20)
    bars = [_volume_bar(day, 1_000.0) for day in days]
    # Candle de outra faixa horária nas mesmas sessões: não pode entrar na média.
    bars += [_volume_bar(day, 9_000_000.0, hour=11) for day in days]
    bars.sort(key=lambda bar: bar.start_at)
    reference = _volume_bar(_REFERENCE_DAY, 1_000.0)

    result = compare_volume_by_slot(bars, reference)

    assert result.state is VolumeSlotState.DISPONIVEL
    assert result.average == 1_000.0
    assert result.ratio == 1.0


def test_volume_slot_ratio_uses_the_twenty_most_recent_sessions() -> None:
    days = _prior_sessions(25)
    volumes = [float(100 * (index + 1)) for index in range(25)]
    bars = [_volume_bar(day, volume) for day, volume in zip(days, volumes, strict=True)]
    expected = sum(volumes[-20:]) / 20
    reference = _volume_bar(_REFERENCE_DAY, expected / 2)

    result = compare_volume_by_slot(bars, reference)

    assert result.state is VolumeSlotState.DISPONIVEL
    assert result.sessions_used == 20
    assert result.average == expected
    assert result.ratio == 0.5


def test_volume_slot_ignores_bars_after_the_reference() -> None:
    days = _prior_sessions(20)
    bars = [_volume_bar(day, 1_000.0) for day in days]
    reference = _volume_bar(_REFERENCE_DAY, 1_000.0)
    # Mesma sessão da referência e sessão posterior: nenhuma entra na média.
    bars += [
        _volume_bar(_REFERENCE_DAY, 50_000_000.0),
        _volume_bar(date(2026, 2, 5), 50_000_000.0),
    ]
    bars.sort(key=lambda bar: bar.start_at)

    result = compare_volume_by_slot(bars, reference)

    assert result.average == 1_000.0


def test_volume_slot_is_unavailable_with_fewer_than_twenty_sessions() -> None:
    bars = [_volume_bar(day, 1_000.0) for day in _prior_sessions(19)]

    result = compare_volume_by_slot(bars, _volume_bar(_REFERENCE_DAY, 1_000.0))

    assert result.state is VolumeSlotState.INDISPONIVEL
    assert result.average is None
    assert result.ratio is None
    assert result.sessions_used == 19
    assert "19 de 20" in result.reason


def test_volume_slot_is_unavailable_when_a_session_has_no_volume() -> None:
    days = _prior_sessions(20)
    bars = [_volume_bar(day, 1_000.0) for day in days]
    bars[7] = _volume_bar(days[7], None)

    result = compare_volume_by_slot(bars, _volume_bar(_REFERENCE_DAY, 1_000.0))

    assert result.state is VolumeSlotState.INDISPONIVEL
    assert result.average is None
    assert days[7].isoformat() in result.reason


def test_volume_slot_is_unavailable_without_reference_volume() -> None:
    bars = [_volume_bar(day, 1_000.0) for day in _prior_sessions(20)]

    result = compare_volume_by_slot(bars, _volume_bar(_REFERENCE_DAY, None))

    assert result.state is VolumeSlotState.INDISPONIVEL
    assert result.volume is None
    assert "ausente" in result.reason


def test_volume_slot_is_unavailable_with_a_non_positive_average() -> None:
    bars = [_volume_bar(day, 0.0) for day in _prior_sessions(20)]

    result = compare_volume_by_slot(bars, _volume_bar(_REFERENCE_DAY, 1_000.0))

    assert result.state is VolumeSlotState.INDISPONIVEL
    assert result.ratio is None
    assert "não positiva" in result.reason


def test_volume_slot_does_not_classify_expansion_or_reduction() -> None:
    bars = [_volume_bar(day, 1_000.0) for day in _prior_sessions(20)]

    low = compare_volume_by_slot(bars, _volume_bar(_REFERENCE_DAY, 200.0))
    high = compare_volume_by_slot(bars, _volume_bar(_REFERENCE_DAY, 5_000.0))

    # Sem limiar aprovado pela D-031, só existe a razão — nunca um rótulo.
    assert low.state is VolumeSlotState.DISPONIVEL
    assert high.state is VolumeSlotState.DISPONIVEL
    assert low.ratio == 0.2
    assert high.ratio == 5.0
    assert not hasattr(high, "classification")


def test_volume_slot_rejects_a_repeated_bar() -> None:
    days = _prior_sessions(20)
    bars = [_volume_bar(day, 1_000.0) for day in days]
    bars.append(_volume_bar(days[-1], 2_000.0))
    bars.sort(key=lambda bar: bar.start_at)

    # Barra repetida na mesma faixa e sessão é erro de integridade do histórico,
    # não motivo para contar a sessão duas vezes na média.
    with pytest.raises(InvalidDataError):
        compare_volume_by_slot(bars, _volume_bar(_REFERENCE_DAY, 1_000.0))


def test_volume_slot_rejects_a_mixed_symbol() -> None:
    days = _prior_sessions(20)
    bars = [_volume_bar(day, 1_000.0) for day in days]
    bars[-1] = _volume_bar(days[-1], 1_000.0, symbol="VALE3")

    with pytest.raises(InvalidDataError):
        compare_volume_by_slot(bars, _volume_bar(_REFERENCE_DAY, 1_000.0))


def test_volume_slot_rejects_an_incomplete_bar() -> None:
    days = _prior_sessions(20)
    bars = [_volume_bar(day, 1_000.0) for day in days]
    bars[3] = _volume_bar(days[3], 1_000.0, complete=False)

    with pytest.raises(InvalidDataError, match="completamente fechadas"):
        compare_volume_by_slot(bars, _volume_bar(_REFERENCE_DAY, 1_000.0))


def test_volume_slot_api_is_exported() -> None:
    import trading_signals.engine as package

    for name in (
        "VOLUME_SLOT_SESSIONS",
        "VolumeSlotComparison",
        "VolumeSlotState",
        "compare_volume_by_slot",
    ):
        assert hasattr(package, name)
        assert name in package.__all__
    assert VOLUME_SLOT_SESSIONS == 20


def test_atr14_m30_uses_m30_bars() -> None:
    from dataclasses import replace
    from trading_signals.engine.indicators import atr14_m30

    h1_bars = _h1_ohlc([11.0] * 14, [9.0] * 14, [10.0] * 14)
    m30_bars = tuple(
        replace(
            bar,
            timeframe=MarketTimeframe.M30,
            end_at=bar.start_at + timedelta(minutes=30),
        )
        for bar in h1_bars
    )
    values = atr14_m30(m30_bars)
    assert len(values) == 14
    assert values[13] == pytest.approx(2.0)


def test_d1_filter_accepts_m30_reference_without_using_same_day_d1() -> None:
    from dataclasses import replace

    reference_h1 = _reference(
        datetime(2026, 4, 1, 10, 0, tzinfo=timezone.utc),
        session_date=date(2026, 4, 1),
    )
    reference_m30 = replace(
        reference_h1,
        timeframe=MarketTimeframe.M30,
        end_at=reference_h1.start_at + timedelta(minutes=30),
    )
    assert evaluate_d1_filter(
        _d1_series(_RISING), reference_m30
    ) is D1FilterState.APROVADO


def test_atr28_m30_uses_28_true_ranges() -> None:
    from dataclasses import replace
    from trading_signals.engine.indicators import atr28_m30

    h1_bars = _h1_ohlc([11.0] * 28, [9.0] * 28, [10.0] * 28)
    m30_bars = tuple(
        replace(
            bar,
            timeframe=MarketTimeframe.M30,
            end_at=bar.start_at + timedelta(minutes=30),
        )
        for bar in h1_bars
    )
    result = atr28_m30(m30_bars)
    assert len(result) == 28
    assert all(value is None for value in result[:27])
    assert result[27] == pytest.approx(2.0)


def test_atr28_m30_wilder_recurrence() -> None:
    from dataclasses import replace
    from trading_signals.engine.indicators import atr28_m30

    highs = [11.0] * 28 + [12.0]
    lows = [9.0] * 28 + [8.0]
    closes = [10.0] * 29
    h1_bars = _h1_ohlc(highs, lows, closes)
    m30_bars = tuple(
        replace(
            bar,
            timeframe=MarketTimeframe.M30,
            end_at=bar.start_at + timedelta(minutes=30),
        )
        for bar in h1_bars
    )
    result = atr28_m30(m30_bars)
    assert result[27] == pytest.approx(2.0)
    assert result[28] == pytest.approx((2.0 * 27 + 4.0) / 28.0)
