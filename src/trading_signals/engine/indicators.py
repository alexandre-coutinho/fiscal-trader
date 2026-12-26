"""Indicadores D1/H1 aprovados pela D-061 (``INDICATORS.md``, R2).

O módulo calcula EMA no D1 e RSI, Estocástico Lento e ATR no H1 usando
exclusivamente :class:`MarketBar` completamente fechada. Nenhuma barra é
sintetizada, removida ou reindexada: os resultados mantêm o comprimento e o
índice da entrada, com ``None`` nas posições de aquecimento ou
matematicamente indefinidas.

O módulo também compara o volume financeiro H1 com a média da mesma faixa
horária nas 20 sessões anteriores (D-031).

As validações seguem a ordem da D-061: materializar cada iterável uma única
vez, validar individualmente as barras existentes e só então comparar
metadados ou verificar disponibilidade. ``INDISPONIVEL`` é um estado de
análise e nunca substitui erro de integridade.

Este módulo não usa ``MarketSeries.closed_bars`` nem ``to_closed_candles()``
e não importa utilitários privados de :mod:`market_data`.
"""

from __future__ import annotations

from collections.abc import Iterable, Mapping
from dataclasses import dataclass
from datetime import date, datetime, timezone
from enum import StrEnum
from types import MappingProxyType
from typing import Final

from trading_signals.shared.model import D1FilterState

from .errors import InvalidDataError
from .market_data import MarketBar, MarketTimeframe, PriceAdjustment

_EMA_PERIODS: Final[frozenset[int]] = frozenset({9, 21, 50})
_RSI_PERIOD: Final[int] = 14
_ATR_PERIOD: Final[int] = 14
_STOCHASTIC_WINDOW: Final[int] = 14
_STOCHASTIC_SMOOTHING: Final[int] = 3
VOLUME_SLOT_SESSIONS: Final[int] = 20
"""Sessões anteriores exigidas pela D-031 para a média de volume por faixa."""


# Primeiros índices válidos documentados em INDICATORS.md §4 e §8.2.
# Para a EMA, o primeiro índice válido é N−1 (EMA9 → 8, EMA21 → 20, EMA50 → 49).
FIRST_VALID_INDEX: Final[Mapping[str, int]] = MappingProxyType(
    {
        "ema9": 8,
        "ema21": 20,
        "ema50": 49,
        "rsi14": 14,
        "stochastic_k": 13,
        "stochastic_k_slow": 15,
        "stochastic_d": 17,
        "atr14": 13,
    }
)


def ema_d1(
    bars: Iterable[MarketBar], period: int
) -> tuple[float | None, ...]:
    """Calcula a EMA do D1 para um dos períodos aprovados.

    O período é validado antes de qualquer consumo da entrada e aceita
    exclusivamente os inteiros 9, 21 e 50. Booleanos, outros inteiros,
    decimais — mesmo numericamente equivalentes —, strings, ``None`` e demais
    tipos provocam :class:`InvalidDataError` sem resultado parcial.
    """
    validated_period = _validate_ema_period(period)
    validated = _validate_bars(_materialize(bars), MarketTimeframe.D1)
    return tuple(
        _ema_values([bar.close for bar in validated], validated_period)
    )


def rsi14_h1(bars: Iterable[MarketBar]) -> tuple[float | None, ...]:
    """Calcula o RSI(14) de Wilder sobre barras H1 completas."""
    validated = _validate_bars(_materialize(bars), MarketTimeframe.H1)
    return tuple(_rsi_values([bar.close for bar in validated]))


def stochastic_slow_h1(
    bars: Iterable[MarketBar],
) -> tuple[
    tuple[float | None, ...],
    tuple[float | None, ...],
    tuple[float | None, ...],
]:
    """Calcula o Estocástico Lento (14,3,3) sobre barras H1 completas.

    Retorna três tuplas imutáveis, nesta ordem: %K bruto, %K lento e %D lento,
    todas alinhadas ao índice da barra original.
    """
    validated = _validate_bars(_materialize(bars), MarketTimeframe.H1)
    raw, slow, slow_d = _stochastic_values(validated)
    return tuple(raw), tuple(slow), tuple(slow_d)


def atr14_h1(bars: Iterable[MarketBar]) -> tuple[float | None, ...]:
    """Calcula o ATR(14) de Wilder sobre barras H1 completas."""
    validated = _validate_bars(_materialize(bars), MarketTimeframe.H1)
    return tuple(_atr_values(validated))


def atr14_m30(bars: Iterable[MarketBar]) -> tuple[float | None, ...]:
    """Calcula o ATR(14) de Wilder sobre barras M30 completas."""
    validated = _validate_bars(_materialize(bars), MarketTimeframe.M30)
    return tuple(_atr_values(validated))


def atr28_m30(bars: Iterable[MarketBar]) -> tuple[float | None, ...]:
    """Calcula o ATR(28) de Wilder sobre barras M30 completas.

    O per?odo 28 aproxima a janela temporal do ATR(14) H1: ambos representam
    cerca de 14 horas de candles de negocia??o.
    """
    validated = _validate_bars(_materialize(bars), MarketTimeframe.M30)
    return tuple(_atr_values(validated, period=28))


def eligible_d1_bars(
    d1_bars: Iterable[MarketBar], reference_h1_bar: MarketBar
) -> tuple[tuple[int, MarketBar], ...]:
    """Seleciona as barras D1 elegíveis para a barra H1 de referência.

    A sequência D1 é materializada e validada individualmente primeiro; em
    seguida a referência H1 é validada. D1 vazia com referência válida
    retorna tupla vazia, sem comparar metadados de uma série inexistente.
    Com D1 presente, ``symbol``, ``source_id`` e ``price_adjustment`` devem
    ser estritamente iguais aos da referência; divergências provocam
    :class:`InvalidDataError`. A elegibilidade exige, simultaneamente,
    ``session_date`` anterior à sessão da referência e ``end_at`` não
    posterior a ``start_at`` da referência, comparados em UTC. Cada item
    retornado preserva o índice original da barra em ``d1_bars``.
    """
    validated = _validate_bars(_materialize(d1_bars), MarketTimeframe.D1)
    reference = _validate_reference(
        reference_h1_bar,
        allowed_timeframes=(MarketTimeframe.H1, MarketTimeframe.M30),
    )

    if not validated:
        return ()

    _require_matching_metadata(reference, validated[0], "eligible_d1_bars")
    return tuple(
        (index, validated[index])
        for index in _eligible_d1_indexes(validated, reference)
    )


def validate_d1_h1_coherence(
    d1_bars: Iterable[MarketBar], h1_bars: Iterable[MarketBar]
) -> None:
    """Valida a coerência entre duas séries D1/H1 não vazias.

    As barras existentes de cada sequência são validadas antes da checagem de
    disponibilidade, para que um erro de integridade não seja ocultado por
    sequência vazia. Receber sequência vazia diretamente é violação de
    pré-condição e provoca :class:`InvalidDataError`. Retorna ``None`` quando
    ``symbol``, ``source_id`` e ``price_adjustment`` são estritamente iguais;
    divergências provocam exceção explícita.
    """
    d1 = _validate_bars(_materialize(d1_bars), MarketTimeframe.D1)
    h1 = _validate_bars(_materialize(h1_bars), MarketTimeframe.H1)

    if not d1 or not h1:
        raise InvalidDataError(
            "validate_d1_h1_coherence exige sequências D1 e H1 não vazias."
        )

    _require_matching_metadata(d1[0], h1[0], "validate_d1_h1_coherence")
    return None


def evaluate_d1_filter(
    d1_bars: Iterable[MarketBar], reference_h1_bar: MarketBar
) -> D1FilterState:
    """Avalia o filtro direcional D1 para a barra H1 de referência.

    A referência é validada individualmente primeiro; referência inválida
    provoca exceção mesmo com D1 vazia. D1 vazia com referência válida
    resulta em ``INDISPONIVEL``, sem comparação de metadados. Com D1 presente,
    a coerência é validada antes de calcular as EMAs sobre a série completa e
    selecionar os índices elegíveis.
    """
    reference = _validate_reference(
        reference_h1_bar,
        allowed_timeframes=(MarketTimeframe.H1, MarketTimeframe.M30),
    )
    validated = _validate_bars(_materialize(d1_bars), MarketTimeframe.D1)

    if not validated:
        return D1FilterState.INDISPONIVEL

    _require_matching_metadata(reference, validated[0], "evaluate_d1_filter")

    if len(validated) < 50:
        return D1FilterState.INDISPONIVEL

    closes = [bar.close for bar in validated]
    ema9 = _ema_values(closes, 9)
    ema21 = _ema_values(closes, 21)
    ema50 = _ema_values(closes, 50)

    eligible = _eligible_d1_indexes(validated, reference)
    if len(eligible) < 2:
        return D1FilterState.INDISPONIVEL

    last = eligible[-1]
    previous = eligible[-2]
    ema9_last = ema9[last]
    ema9_previous = ema9[previous]
    ema21_last = ema21[last]
    ema50_last = ema50[last]
    if (
        ema9_last is None
        or ema9_previous is None
        or ema21_last is None
        or ema50_last is None
    ):
        return D1FilterState.INDISPONIVEL

    last_bar = validated[last]
    if (
        last_bar.close > ema50_last
        and ema9_last > ema21_last
        and ema21_last > ema50_last
        and ema9_last > ema9_previous
    ):
        return D1FilterState.APROVADO
    return D1FilterState.REPROVADO


# ---------------------------------------------------------------------------
# Volume financeiro por faixa horária (D-031)
# ---------------------------------------------------------------------------


class VolumeSlotState(StrEnum):
    """Disponibilidade da comparação de volume por faixa horária.

    ``DISPONIVEL`` indica que a média das 20 sessões anteriores pôde ser
    calculada; ``INDISPONIVEL`` indica falta de dados para a regra aprovada.
    Erros de integridade continuam sendo exceções, não estados.
    """

    DISPONIVEL = "disponivel"
    INDISPONIVEL = "indisponivel"


@dataclass(frozen=True, slots=True)
class VolumeSlotComparison:
    """Comparação do volume financeiro H1 com a média da mesma faixa.

    Attributes:
        reference_start_at: Início do candle H1 de referência, em UTC.
        session_date: Sessão do candle de referência.
        volume: Volume financeiro do candle de referência, se disponível.
        average: Média das 20 sessões anteriores usadas, se calculável.
        sessions_used: Sessões anteriores com a faixa horária que entraram na
            janela de 20, tenham ou não média calculada; é diagnóstico, não
            garantia de que a média existe.
        ratio: ``volume / average``; é apenas uma razão, sem faixa
            classificatória, porque a D-031 não aprovou limiares.
        state: ``DISPONIVEL`` ou ``INDISPONIVEL``.
        reason: Motivo da indisponibilidade, quando houver.
    """

    reference_start_at: datetime
    session_date: date
    volume: float | None
    average: float | None
    sessions_used: int
    ratio: float | None
    state: VolumeSlotState
    reason: str | None = None


def compare_volume_by_slot(
    bars: Iterable[MarketBar], reference_h1_bar: MarketBar
) -> VolumeSlotComparison:
    """Compara o volume financeiro H1 com a média da mesma faixa horária.

    A regra é a da D-031: o volume financeiro do candle H1 fechado é comparado
    com a média do **mesmo intervalo horário** nas 20 sessões de negociação
    anteriores completas. Não se usa a média de todos os candles do pregão, e
    nenhum dado posterior ao candle de referência é considerado.

    A função devolve uma razão, não uma classificação. A D-031 não aprovou
    limiar numérico para expansão ou redução, e o tratamento de sessões
    incompletas está pendente; por isso a média só é calculada com as 20
    sessões completas exigidas. Faltando qualquer uma, ou havendo volume
    ausente em qualquer delas, o resultado é ``INDISPONIVEL`` com o motivo, em
    vez de uma média parcial que a decisão não autoriza.

    Args:
        bars: Histórico H1, em ordem cronológica, podendo conter o candle de
            referência.
        reference_h1_bar: Candle H1 fechado que se quer comparar.

    Returns:
        :class:`VolumeSlotComparison` com a razão e o estado.

    Raises:
        TypeError: Se a entrada não for iterável de ``MarketBar``.
        InvalidDataError: Se o histórico misturar ativos, fontes ou ajustes,
            estiver fora de ordem, tiver candle incompleto ou repetir uma barra
            (inclusive a mesma faixa horária na mesma sessão).
    """
    reference = _validate_reference(reference_h1_bar)
    validated = _validate_bars(_materialize(bars), MarketTimeframe.H1)
    if validated:
        _require_matching_metadata(reference, validated[0], "compare_volume_by_slot")

    reference_start = _utc(reference.start_at)
    slot = (reference_start.hour, reference_start.minute)
    same_slot: dict[date, MarketBar] = {}
    for bar in validated:
        if bar.session_date >= reference.session_date:
            continue
        bar_start = _utc(bar.start_at)
        if (bar_start.hour, bar_start.minute) != slot:
            continue
        same_slot[bar.session_date] = bar

    volume = reference.financial_volume_brl
    if volume is None:
        return VolumeSlotComparison(
            reference_start_at=reference_start,
            session_date=reference.session_date,
            volume=None,
            average=None,
            sessions_used=0,
            ratio=None,
            state=VolumeSlotState.INDISPONIVEL,
            reason="Volume financeiro ausente no candle de referência.",
        )

    ordered = sorted(same_slot.items(), key=lambda item: item[0], reverse=True)
    selected = ordered[:VOLUME_SLOT_SESSIONS]
    missing_volume = [
        session for session, bar in selected if bar.financial_volume_brl is None
    ]
    if missing_volume:
        return VolumeSlotComparison(
            reference_start_at=reference_start,
            session_date=reference.session_date,
            volume=volume,
            average=None,
            sessions_used=len(selected) - len(missing_volume),
            ratio=None,
            state=VolumeSlotState.INDISPONIVEL,
            reason=(
                "Volume financeiro ausente em sessão anterior da mesma faixa: "
                + ", ".join(session.isoformat() for session in missing_volume)
                + "."
            ),
        )

    if len(selected) < VOLUME_SLOT_SESSIONS:
        return VolumeSlotComparison(
            reference_start_at=reference_start,
            session_date=reference.session_date,
            volume=volume,
            average=None,
            sessions_used=len(selected),
            ratio=None,
            state=VolumeSlotState.INDISPONIVEL,
            reason=(
                f"Sessões anteriores insuficientes na mesma faixa horária: "
                f"{len(selected)} de {VOLUME_SLOT_SESSIONS}."
            ),
        )

    average = sum(bar.financial_volume_brl for _, bar in selected) / len(selected)
    if average <= 0:
        return VolumeSlotComparison(
            reference_start_at=reference_start,
            session_date=reference.session_date,
            volume=volume,
            average=average,
            sessions_used=len(selected),
            ratio=None,
            state=VolumeSlotState.INDISPONIVEL,
            reason="Média de referência da faixa horária não positiva.",
        )

    return VolumeSlotComparison(
        reference_start_at=reference_start,
        session_date=reference.session_date,
        volume=volume,
        average=average,
        sessions_used=len(selected),
        ratio=volume / average,
        state=VolumeSlotState.DISPONIVEL,
    )



# ---------------------------------------------------------------------------
# Validação e materialização
# ---------------------------------------------------------------------------


def _utc(value: datetime) -> datetime:
    """Normaliza um instante para UTC antes de qualquer comparação."""
    return value.astimezone(timezone.utc)


def _is_eligible_d1_bar(
    bar: MarketBar, reference: MarketBar, reference_start: datetime
) -> bool:
    """Predicado temporal único de elegibilidade de uma barra D1."""
    return (
        bar.session_date < reference.session_date
        and _utc(bar.end_at) <= reference_start
    )


def _eligible_d1_indexes(
    bars: tuple[MarketBar, ...], reference: MarketBar
) -> list[int]:
    """Índices elegíveis, preservando a ordem original da sequência D1."""
    reference_start = _utc(reference.start_at)
    return [
        index
        for index, bar in enumerate(bars)
        if _is_eligible_d1_bar(bar, reference, reference_start)
    ]


def _materialize(bars: Iterable[MarketBar]) -> tuple[MarketBar, ...]:
    """Materializa o iterável finito uma única vez."""
    try:
        return tuple(bars)
    except TypeError as exc:
        raise TypeError(
            "bars deve ser um iterável finito de MarketBar."
        ) from exc


def _validate_bars(
    bars: tuple[MarketBar, ...], expected: MarketTimeframe
) -> tuple[MarketBar, ...]:
    """Valida individualmente todas as barras e a homogeneidade da sequência."""
    for index, bar in enumerate(bars):
        if not isinstance(bar, MarketBar):
            raise TypeError(
                "A sequência deve conter somente MarketBar; "
                f"posição {index} contém {type(bar).__name__}."
            )

    for index, bar in enumerate(bars):
        if bar.timeframe is not expected:
            raise InvalidDataError(
                f"Timeframe inesperado na posição {index}: esperado "
                f"{expected.value}, recebido {bar.timeframe.value}."
            )
        if not bar.is_complete:
            raise InvalidDataError(
                "Todas as barras devem estar completamente fechadas; "
                f"posição {index} está incompleta."
            )
        if bar.price_adjustment is PriceAdjustment.UNKNOWN:
            raise InvalidDataError(
                "Ajuste de preços desconhecido impede o cálculo dos "
                f"indicadores; posição {index}."
            )

    if not bars:
        return bars

    reference = bars[0]
    previous = reference
    for index, current in enumerate(bars[1:], start=1):
        if current.symbol != reference.symbol:
            raise InvalidDataError(
                f"A sequência mistura ativos na posição {index}."
            )
        if current.source_id != reference.source_id:
            raise InvalidDataError(
                f"A sequência mistura fontes na posição {index}."
            )
        if current.price_adjustment is not reference.price_adjustment:
            raise InvalidDataError(
                f"A sequência mistura estados de ajuste na posição {index}."
            )

        try:
            current_start = _utc(current.start_at)
            previous_start = _utc(previous.start_at)
            previous_end = _utc(previous.end_at)
        except (OverflowError, OSError, TypeError, ValueError) as exc:
            raise InvalidDataError(
                "Os períodos devem representar instantes comparáveis; "
                "verifique os fusos horários."
            ) from exc

        if current_start <= previous_start:
            raise InvalidDataError(
                "A sequência deve estar em ordem cronológica estrita, sem "
                "períodos duplicados."
            )
        if current_start < previous_end:
            raise InvalidDataError(
                f"A sequência contém períodos sobrepostos na posição {index}."
            )
        previous = current

    return bars


def _validate_ema_period(period: object) -> int:
    """Restringe ``ema_d1`` aos períodos D1 aprovados (9, 21 e 50)."""
    if isinstance(period, bool) or not isinstance(period, int):
        raise InvalidDataError(
            "period deve ser o inteiro 9, 21 ou 50; "
            f"recebido {type(period).__name__}."
        )
    if period not in _EMA_PERIODS:
        raise InvalidDataError(
            f"period {period} não pertence aos períodos D1 aprovados: 9, 21, 50."
        )
    return period


def _validate_reference(
    reference: object,
    *,
    allowed_timeframes: tuple[MarketTimeframe, ...] = (MarketTimeframe.H1,),
) -> MarketBar:
    """Valida individualmente a barra de refer?ncia do filtro."""
    if not isinstance(reference, MarketBar):
        raise TypeError(
            "reference_h1_bar deve ser MarketBar; "
            f"recebido {type(reference).__name__}."
        )
    if reference.timeframe not in allowed_timeframes:
        expected = " ou ".join(item.value for item in allowed_timeframes)
        raise InvalidDataError(
            f"A barra de refer?ncia deve ser {expected}; "
            f"recebido {reference.timeframe.value}."
        )
    if not reference.is_complete:
        raise InvalidDataError("A barra de refer?ncia deve estar completa.")
    if reference.price_adjustment is PriceAdjustment.UNKNOWN:
        raise InvalidDataError(
            "Ajuste de pre?os desconhecido na barra de refer?ncia."
        )
    return reference


def _require_matching_metadata(
    reference: MarketBar, other: MarketBar, context: str
) -> None:
    """Exige igualdade estrita de symbol, source_id e price_adjustment."""
    for field in ("symbol", "source_id", "price_adjustment"):
        if getattr(reference, field) != getattr(other, field):
            raise InvalidDataError(
                f"{context}: {field} incompatível entre as séries "
                f"({getattr(reference, field)!r} != {getattr(other, field)!r})."
            )


# ---------------------------------------------------------------------------
# Núcleos matemáticos
# ---------------------------------------------------------------------------


def _ema_values(
    closes: list[float], period: int
) -> list[float | None]:
    """EMA com semente SMA(N), ``alpha = 2/(N+1)`` e primeiro índice N−1."""
    values: list[float | None] = [None] * len(closes)
    if len(closes) < period:
        return values

    previous = sum(closes[:period]) / period
    values[period - 1] = previous
    alpha = 2.0 / (period + 1)
    for index in range(period, len(closes)):
        previous = alpha * closes[index] + (1.0 - alpha) * previous
        values[index] = previous

    return values


def _rsi_values(closes: list[float]) -> list[float | None]:
    """RSI de Wilder, inicializado por SMA de 14 movimentos."""
    values: list[float | None] = [None] * len(closes)
    if len(closes) <= _RSI_PERIOD:
        return values

    gains: list[float] = []
    losses: list[float] = []
    for index in range(1, len(closes)):
        change = closes[index] - closes[index - 1]
        gains.append(max(change, 0.0))
        losses.append(max(-change, 0.0))

    average_gain = sum(gains[:_RSI_PERIOD]) / _RSI_PERIOD
    average_loss = sum(losses[:_RSI_PERIOD]) / _RSI_PERIOD
    values[_RSI_PERIOD] = _rsi_from_averages(average_gain, average_loss)

    for index in range(_RSI_PERIOD + 1, len(closes)):
        move = index - 1
        average_gain = (
            average_gain * (_RSI_PERIOD - 1) + gains[move]
        ) / _RSI_PERIOD
        average_loss = (
            average_loss * (_RSI_PERIOD - 1) + losses[move]
        ) / _RSI_PERIOD
        values[index] = _rsi_from_averages(average_gain, average_loss)

    return values


def _rsi_from_averages(average_gain: float, average_loss: float) -> float:
    """Converte médias de Wilder em RSI, com os casos especiais aprovados."""
    if average_gain == 0.0 and average_loss == 0.0:
        return 50.0
    if average_loss == 0.0:
        return 100.0
    if average_gain == 0.0:
        return 0.0
    relative_strength = average_gain / average_loss
    return 100.0 - 100.0 / (1.0 + relative_strength)


def _stochastic_values(
    bars: tuple[MarketBar, ...]
) -> tuple[
    list[float | None], list[float | None], list[float | None]
]:
    """%K bruto, %K lento e %D lento, com ``None`` propagado nas janelas."""
    length = len(bars)
    raw: list[float | None] = [None] * length
    slow: list[float | None] = [None] * length
    slow_d: list[float | None] = [None] * length

    for index in range(_STOCHASTIC_WINDOW - 1, length):
        window = bars[index - (_STOCHASTIC_WINDOW - 1) : index + 1]
        highest = max(bar.high for bar in window)
        lowest = min(bar.low for bar in window)
        if highest == lowest:
            raw[index] = None
        else:
            raw[index] = (
                100.0 * (bars[index].close - lowest) / (highest - lowest)
            )

    for index in range(_STOCHASTIC_WINDOW, length):
        window = raw[index - (_STOCHASTIC_SMOOTHING - 1) : index + 1]
        slow[index] = _sma_or_none(window)

    first_slow = _STOCHASTIC_WINDOW + _STOCHASTIC_SMOOTHING - 2
    for index in range(first_slow, length):
        window = slow[index - (_STOCHASTIC_SMOOTHING - 1) : index + 1]
        slow_d[index] = _sma_or_none(window)

    return raw, slow, slow_d


def _sma_or_none(window: list[float | None]) -> float | None:
    """Média simples que propaga ``None`` quando algum elemento é ``None``."""
    total = 0.0
    for value in window:
        if value is None:
            return None
        total += value
    return total / len(window)


def _atr_values(
    bars: tuple[MarketBar, ...], *, period: int = _ATR_PERIOD
) -> list[float | None]:
    """ATR de Wilder, com True Range inicial ``High - Low``."""
    if isinstance(period, bool) or not isinstance(period, int) or period <= 0:
        raise ValueError("period deve ser um inteiro positivo.")
    length = len(bars)
    values: list[float | None] = [None] * length
    if length == 0:
        return values

    true_ranges: list[float] = [0.0] * length
    true_ranges[0] = bars[0].high - bars[0].low
    for index in range(1, length):
        bar = bars[index]
        previous_close = bars[index - 1].close
        true_ranges[index] = max(
            bar.high - bar.low,
            abs(bar.high - previous_close),
            abs(bar.low - previous_close),
        )

    if length < period:
        return values

    previous = sum(true_ranges[:period]) / period
    values[period - 1] = previous
    for index in range(period, length):
        previous = (
            previous * (period - 1) + true_ranges[index]
        ) / period
        values[index] = previous

    return values


__all__ = [
    "D1FilterState",
    "FIRST_VALID_INDEX",
    "atr14_h1",
    "atr14_m30",
    "atr28_m30",
    "eligible_d1_bars",
    "ema_d1",
    "evaluate_d1_filter",
    "rsi14_h1",
    "stochastic_slow_h1",
    "validate_d1_h1_coherence",
]
