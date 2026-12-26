"""Testes do contrato canônico de dados de mercado e suas validações."""

from __future__ import annotations

from datetime import date, datetime, timedelta, timezone

import pytest

from trading_signals.engine import (
    Candle,
    InvalidDataError,
    MarketBar,
    MarketSeries,
    MarketTimeframe,
    PriceAdjustment,
)

_BASE = datetime(2026, 11, 9, 10, 0, tzinfo=timezone.utc)


def _bar(
    index: int = 0,
    *,
    symbol: str = "PETR4",
    timeframe: MarketTimeframe = MarketTimeframe.H1,
    source_id: str = "fixture",
    adjustment: PriceAdjustment = PriceAdjustment.RAW,
    complete: bool = True,
    session_date: date | None = None,
    financial_volume: float | None = 1_000_000.0,
    quantity_volume: int | None = 10_000,
    start_at: datetime | None = None,
    end_at: datetime | None = None,
    open_: float = 10.0,
    high: float = 11.0,
    low: float = 9.0,
    close: float = 10.5,
) -> MarketBar:
    start = start_at or (_BASE + timedelta(hours=index))
    end = end_at or (start + timedelta(hours=1))
    return MarketBar(
        symbol=symbol,
        timeframe=timeframe,
        start_at=start,
        end_at=end,
        session_date=session_date or start.date(),
        open=open_,
        high=high,
        low=low,
        close=close,
        financial_volume_brl=financial_volume,
        quantity_volume_shares=quantity_volume,
        source_id=source_id,
        price_adjustment=adjustment,
        is_complete=complete,
    )


def test_cria_market_bar_valido_e_normaliza_enums() -> None:
    bar = MarketBar(
        symbol="PETR4",
        timeframe="H1",  # type: ignore[arg-type]
        start_at=_BASE,
        end_at=_BASE + timedelta(hours=1),
        session_date=date(2026, 11, 9),
        open=10,
        high=11,
        low=9,
        close=10.5,
        financial_volume_brl=1_000_000,
        quantity_volume_shares=10_000,
        source_id="fixture",
        price_adjustment="unknown",  # type: ignore[arg-type]
        is_complete=True,
    )
    assert bar.timeframe is MarketTimeframe.H1
    assert bar.price_adjustment is PriceAdjustment.UNKNOWN
    assert bar.open == 10.0
    assert bar.financial_volume_brl == 1_000_000.0


@pytest.mark.parametrize("symbol", ["", " PETR4", "PETR4 ", "petr4"])
def test_rejeita_symbol_vazio_ou_nao_canonico(symbol: str) -> None:
    with pytest.raises(InvalidDataError, match="symbol"):
        _bar(symbol=symbol)


@pytest.mark.parametrize("source_id", ["", "  ", " fixture"])
def test_rejeita_source_id_invalido(source_id: str) -> None:
    with pytest.raises(InvalidDataError, match="source_id"):
        _bar(source_id=source_id)


def test_rejeita_timeframe_desconhecido() -> None:
    with pytest.raises(InvalidDataError, match="timeframe"):
        _bar(timeframe="M5")  # type: ignore[arg-type]


def test_rejeita_estado_de_ajuste_desconhecido() -> None:
    with pytest.raises(InvalidDataError, match="price_adjustment"):
        _bar(adjustment="maybe")  # type: ignore[arg-type]


@pytest.mark.parametrize("field", ["start_at", "end_at"])
def test_rejeita_timestamp_sem_fuso(field: str) -> None:
    kwargs = {field: datetime(2026, 11, 9, 10, 0)}
    with pytest.raises(InvalidDataError, match="fuso horário"):
        _bar(**kwargs)


def test_rejeita_intervalo_invertido_ou_vazio() -> None:
    with pytest.raises(InvalidDataError, match="anterior"):
        _bar(start_at=_BASE + timedelta(hours=1), end_at=_BASE)
    with pytest.raises(InvalidDataError, match="anterior"):
        _bar(start_at=_BASE, end_at=_BASE)


def test_rejeita_session_date_com_horario() -> None:
    with pytest.raises(InvalidDataError, match="session_date"):
        _bar(session_date=datetime(2026, 11, 9, 10, 0))  # type: ignore[arg-type]


@pytest.mark.parametrize("field", ["open_", "high", "low", "close"])
def test_rejeita_precos_nao_finitos_ou_nao_positivos(field: str) -> None:
    for value in (float("nan"), float("inf"), 0.0, -1.0):
        with pytest.raises(InvalidDataError):
            _bar(**{field: value})


def test_rejeita_ohlc_inconsistente() -> None:
    with pytest.raises(InvalidDataError, match="high"):
        _bar(open_=12.0, high=11.0, low=9.0, close=10.0)
    with pytest.raises(InvalidDataError, match="low"):
        _bar(open_=10.0, high=12.0, low=11.0, close=10.5)


@pytest.mark.parametrize("value", [float("nan"), float("inf"), -1.0, True])
def test_rejeita_volume_financeiro_invalido(value: float) -> None:
    with pytest.raises(InvalidDataError, match="financial_volume_brl"):
        _bar(financial_volume=value)  # type: ignore[arg-type]


@pytest.mark.parametrize("value", [-1, 1.5, True])
def test_rejeita_volume_em_acoes_invalido(value: int) -> None:
    with pytest.raises(InvalidDataError, match="quantity_volume_shares"):
        _bar(quantity_volume=value)  # type: ignore[arg-type]


def test_volume_ausente_permanece_none_e_nao_vira_zero() -> None:
    bar = _bar(financial_volume=None, quantity_volume=None)
    assert bar.financial_volume_brl is None
    assert bar.quantity_volume_shares is None
    series = MarketSeries((bar,))
    assert series.has_missing_financial_volume
    assert series.has_missing_quantity_volume


def test_rejeita_estado_de_completude_que_nao_seja_booleano() -> None:
    with pytest.raises(InvalidDataError, match="is_complete"):
        _bar(complete=1)  # type: ignore[arg-type]


def test_candle_incompleto_pode_ser_representado_mas_nao_convertido() -> None:
    bar = _bar(complete=False)
    with pytest.raises(InvalidDataError, match="incompleto"):
        bar.to_candle()
    with pytest.raises(InvalidDataError, match="incompletos"):
        MarketSeries((bar,)).require_complete()


def test_candle_nao_h1_nao_pode_ser_convertido_para_estrutura_h1() -> None:
    bar = _bar(timeframe=MarketTimeframe.D1)
    with pytest.raises(InvalidDataError, match="Somente candles H1"):
        bar.to_candle()


def test_candle_incompleto_so_pode_aparecer_no_final_da_serie() -> None:
    incomplete = _bar(index=0, complete=False)
    later = _bar(index=1, complete=True)
    with pytest.raises(InvalidDataError, match="último candle"):
        MarketSeries((incomplete, later))


def test_converte_market_bar_completo_para_candle_existente() -> None:
    bar = _bar()
    candle = bar.to_candle()
    assert isinstance(candle, Candle)
    assert candle.timestamp == bar.start_at
    assert (candle.open, candle.high, candle.low, candle.close) == (
        10.0,
        11.0,
        9.0,
        10.5,
    )


def test_market_series_aceita_iteravel_e_armazena_tupla_imutavel() -> None:
    bars = (_bar(index=0), _bar(index=1))
    consumed: list[MarketBar] = []

    def generate():
        for bar in bars:
            consumed.append(bar)
            yield bar

    series = MarketSeries(generate())  # type: ignore[arg-type]
    assert isinstance(series.bars, tuple)
    assert series.bars == bars
    assert consumed == list(bars)
    assert len(series.to_candles()) == 2


def test_market_series_vazia_e_valida() -> None:
    assert MarketSeries(()).bars == ()


@pytest.mark.parametrize(
    "second",
    [
        _bar(index=1, symbol="VALE3"),
        _bar(index=1, timeframe=MarketTimeframe.D1),
        _bar(index=1, source_id="other"),
        _bar(index=1, adjustment=PriceAdjustment.ADJUSTED),
    ],
)
def test_rejeita_serie_heterogenea(second: MarketBar) -> None:
    with pytest.raises(InvalidDataError, match="mistura"):
        MarketSeries((_bar(index=0), second))


def test_rejeita_candles_fora_de_ordem() -> None:
    with pytest.raises(InvalidDataError, match="ordem cronológica"):
        MarketSeries((_bar(index=1), _bar(index=0)))


def test_rejeita_periodos_sobrepostos() -> None:
    first = _bar(index=0)
    second = _bar(
        index=1,
        start_at=_BASE + timedelta(minutes=30),
        end_at=_BASE + timedelta(hours=1, minutes=30),
    )
    with pytest.raises(InvalidDataError, match="sobrepostos"):
        MarketSeries((first, second))


def test_lacunas_sao_preservadas_sem_sintetizar_candles() -> None:
    first = _bar(index=0)
    second = _bar(
        index=2,
        start_at=_BASE + timedelta(hours=3),
        end_at=_BASE + timedelta(hours=4),
    )
    assert MarketSeries((first, second)).bars == (first, second)


def test_rejeita_data_de_sessao_em_regressao() -> None:
    first = _bar(index=0, session_date=date(2026, 11, 10))
    second = _bar(index=1, session_date=date(2026, 11, 9))
    with pytest.raises(InvalidDataError, match="session_date"):
        MarketSeries((first, second))


def test_compara_periodos_com_offsets_de_fuso_distintos() -> None:
    first = _bar(index=0)
    offset = timezone(timedelta(hours=-3))
    second = _bar(
        index=1,
        start_at=datetime(2026, 11, 9, 8, 0, tzinfo=offset),
        end_at=datetime(2026, 11, 9, 9, 0, tzinfo=offset),
        session_date=date(2026, 11, 9),
    )
    assert MarketSeries((first, second)).bars == (first, second)


def test_nao_exige_volume_para_validar_serie_mas_informa_ausencia() -> None:
    series = MarketSeries((_bar(financial_volume=None),))
    assert series.has_missing_financial_volume is True


def test_nao_confunde_ajuste_desconhecido_com_ajuste_bruto() -> None:
    bar = _bar(adjustment=PriceAdjustment.UNKNOWN)
    assert bar.price_adjustment is PriceAdjustment.UNKNOWN
    assert bar.price_adjustment is not PriceAdjustment.RAW
    assert bar.price_adjustment is not PriceAdjustment.ADJUSTED
    with pytest.raises(InvalidDataError, match="Ajuste de preços desconhecido"):
        bar.to_candle()


def test_ordena_instantes_que_cruzam_hora_repetida_no_horario_de_verao() -> None:
    from zoneinfo import ZoneInfo

    zone = ZoneInfo("America/New_York")
    # 01:15 no primeiro ciclo (UTC-04) e 01:00 no segundo (UTC-05).
    first_start = datetime(2024, 11, 3, 1, 15, tzinfo=zone, fold=0)
    first_end = datetime(2024, 11, 3, 1, 45, tzinfo=zone, fold=0)
    second_start = datetime(2024, 11, 3, 1, 0, tzinfo=zone, fold=1)
    second_end = datetime(2024, 11, 3, 1, 30, tzinfo=zone, fold=1)

    first = _bar(start_at=first_start, end_at=first_end, session_date=date(2024, 11, 3))
    second = _bar(
        index=1,
        start_at=second_start,
        end_at=second_end,
        session_date=date(2024, 11, 3),
    )

    series = MarketSeries((first, second))
    assert series.bars == (first, second)
    assert series.to_candles()[1].timestamp > series.to_candles()[0].timestamp


def test_to_candle_accepts_complete_m30_bar() -> None:
    start = _BASE
    bar = _bar(
        timeframe=MarketTimeframe.M30,
        start_at=start,
        end_at=start + timedelta(minutes=30),
    )
    candle = bar.to_candle()
    assert candle.timestamp == start.astimezone(timezone.utc)
    assert candle.close == bar.close
