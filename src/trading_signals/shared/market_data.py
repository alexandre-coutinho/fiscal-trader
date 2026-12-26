"""Contrato canônico e validação de candles recebidos de fontes de mercado.

O módulo não se conecta a provedores nem interpreta calendários da B3. Cada
adaptador deve converter seus dados para este contrato, preservando a origem,
a condição de fechamento e o estado de ajuste dos preços.

Os intervalos são representados como [start_at, end_at): início inclusivo e
fim exclusivo. Ambos os instantes devem conter fuso horário. A data da sessão
é a data local da sessão de negociação, conforme identificada pelo adaptador.

Lacunas entre candles são permitidas porque sua classificação exige calendário
de negociação e conhecimento da fonte. Nenhum candle é sintetizado. Duração,
horário de leilão, horário de pregão, feriados e continuidade por timeframe
não são inferidos neste contrato.
"""

from __future__ import annotations

import math
from collections.abc import Iterable
from dataclasses import dataclass
from datetime import date, datetime, timezone
from enum import StrEnum
from zoneinfo import ZoneInfo

from .errors import InvalidDataError

BRT = ZoneInfo("America/Sao_Paulo")
from .market import Candle


class MarketTimeframe(StrEnum):
    """Timeframes aceitos pelo contrato de dados do projeto."""

    D1 = "D1"
    H1 = "H1"
    M30 = "M30"
    M1 = "M1"


class PriceAdjustment(StrEnum):
    """Estado de ajuste corporativo aplicado aos preços do candle."""

    RAW = "raw"
    ADJUSTED = "adjusted"
    UNKNOWN = "unknown"


@dataclass(frozen=True, slots=True)
class MarketBar:
    """Candle normalizado, com identidade, período, volumes e proveniência.

    ``financial_volume_brl`` e ``quantity_volume_shares`` aceitam ``None``
    para representar dado ausente. Ausência nunca é convertida em zero.
    ``is_complete`` informa se a fonte confirmou que o período está fechado;
    candles incompletos podem ser armazenados, mas não convertidos para a
    análise estrutural por :meth:`to_candle`.

    ``price_adjustment=UNKNOWN`` é permitido para preservar a informação de
    origem, mas não equivale a afirmar que os preços são brutos ou ajustados.
    Dados com ajuste desconhecido não podem ser convertidos para a análise
    estrutural. Séries não podem misturar estados de ajuste.
    """

    symbol: str
    timeframe: MarketTimeframe
    start_at: datetime
    end_at: datetime
    session_date: date
    open: float
    high: float
    low: float
    close: float
    financial_volume_brl: float | None
    quantity_volume_shares: int | None
    source_id: str
    price_adjustment: PriceAdjustment
    is_complete: bool

    def __post_init__(self) -> None:
        if not isinstance(self.symbol, str) or not self.symbol.strip():
            raise InvalidDataError("MarketBar.symbol deve ser texto não vazio.")
        if self.symbol != self.symbol.strip() or self.symbol != self.symbol.upper():
            raise InvalidDataError(
                "MarketBar.symbol deve estar sem espaços externos e em maiúsculas."
            )

        try:
            timeframe = MarketTimeframe(self.timeframe)
        except (TypeError, ValueError) as exc:
            raise InvalidDataError(
                f"MarketBar.timeframe inválido: {self.timeframe!r}."
            ) from exc
        object.__setattr__(self, "timeframe", timeframe)

        try:
            adjustment = PriceAdjustment(self.price_adjustment)
        except (TypeError, ValueError) as exc:
            raise InvalidDataError(
                f"MarketBar.price_adjustment inválido: {self.price_adjustment!r}."
            ) from exc
        object.__setattr__(self, "price_adjustment", adjustment)

        for name, value in (
            ("start_at", self.start_at),
            ("end_at", self.end_at),
        ):
            if not isinstance(value, datetime):
                raise InvalidDataError(f"MarketBar.{name} deve ser datetime.")
            if value.tzinfo is None or value.utcoffset() is None:
                raise InvalidDataError(
                    f"MarketBar.{name} deve conter fuso horário explícito."
                )

        try:
            valid_interval = _utc(self.start_at) < _utc(self.end_at)
        except (OverflowError, OSError, TypeError, ValueError) as exc:
            raise InvalidDataError(
                "MarketBar.start_at e end_at devem representar instantes comparáveis."
            ) from exc
        if not valid_interval:
            raise InvalidDataError(
                "MarketBar.start_at deve ser anterior a MarketBar.end_at."
            )

        if isinstance(self.session_date, datetime) or not isinstance(
            self.session_date, date
        ):
            raise InvalidDataError(
                "MarketBar.session_date deve ser date, sem horário."
            )

        for name, value in (
            ("open", self.open),
            ("high", self.high),
            ("low", self.low),
            ("close", self.close),
        ):
            if isinstance(value, bool) or not isinstance(value, (int, float)):
                raise InvalidDataError(f"MarketBar.{name} deve ser int ou float.")
            value = float(value)
            if not math.isfinite(value) or value <= 0:
                raise InvalidDataError(
                    f"MarketBar.{name} deve ser finito e maior que zero."
                )
            object.__setattr__(self, name, value)

        if self.high < max(self.open, self.close, self.low):
            raise InvalidDataError("OHLC inconsistente: high inferior a outro preço.")
        if self.low > min(self.open, self.close, self.high):
            raise InvalidDataError("OHLC inconsistente: low superior a outro preço.")

        if self.financial_volume_brl is not None:
            value = self.financial_volume_brl
            if isinstance(value, bool) or not isinstance(value, (int, float)):
                raise InvalidDataError(
                    "MarketBar.financial_volume_brl deve ser int, float ou None."
                )
            value = float(value)
            if not math.isfinite(value) or value < 0:
                raise InvalidDataError(
                    "MarketBar.financial_volume_brl deve ser finito e não negativo."
                )
            object.__setattr__(self, "financial_volume_brl", value)

        quantity = self.quantity_volume_shares
        if quantity is not None and (
            isinstance(quantity, bool) or not isinstance(quantity, int) or quantity < 0
        ):
            raise InvalidDataError(
                "MarketBar.quantity_volume_shares deve ser inteiro não negativo "
                "ou None."
            )

        if not isinstance(self.source_id, str) or not self.source_id.strip():
            raise InvalidDataError("MarketBar.source_id deve ser texto não vazio.")
        if self.source_id != self.source_id.strip():
            raise InvalidDataError(
                "MarketBar.source_id não pode ter espaços externos."
            )

        if not isinstance(self.is_complete, bool):
            raise InvalidDataError("MarketBar.is_complete deve ser bool.")

    def to_candle(self) -> Candle:
        """Converte candle completo para o modelo OHLC estrutural da análise H1.

        ``Candle.timestamp`` recebe ``start_at`` normalizado para UTC, para
        manter ordenação inequívoca inclusive em transições de horário de verão.
        O modelo legado não representa o intervalo nem deve ser usado para
        inferir o horário de fechamento.
        """
        if self.timeframe not in (MarketTimeframe.H1, MarketTimeframe.M30):
            raise InvalidDataError(
                "Somente candles H1 ou M30 podem ser convertidos para a análise "
                "estrutural."
            )
        if self.price_adjustment is PriceAdjustment.UNKNOWN:
            raise InvalidDataError(
                "Ajuste de preços desconhecido impede a análise estrutural."
            )
        if not self.is_complete:
            raise InvalidDataError(
                "Candle incompleto não pode ser convertido para análise estrutural."
            )
        return Candle(
            timestamp=_utc(self.start_at),
            open=self.open,
            high=self.high,
            low=self.low,
            close=self.close,
        )


@dataclass(frozen=True, slots=True)
class MarketSeries:
    """Série imutável e homogênea de candles normalizados.

    A série pode conter lacunas temporais e volumes ausentes. Não pode conter
    períodos sobrepostos, fora de ordem, nem misturar ativo, timeframe, fonte
    ou estado de ajuste. Uma série vazia é válida.
    """

    bars: tuple[MarketBar, ...]

    def __post_init__(self) -> None:
        try:
            bars = tuple(self.bars)
        except TypeError as exc:
            raise TypeError("MarketSeries.bars deve ser um iterável finito.") from exc

        for index, bar in enumerate(bars):
            if not isinstance(bar, MarketBar):
                raise TypeError(
                    "MarketSeries.bars deve conter somente MarketBar; "
                    f"posição {index} contém {type(bar).__name__}."
                )

        if bars:
            for index, bar in enumerate(bars[:-1]):
                if not bar.is_complete:
                    raise InvalidDataError(
                        "Somente o último candle da MarketSeries pode estar "
                        f"incompleto; posição {index} não é a última."
                    )

            reference = bars[0]
            previous = reference
            for index, current in enumerate(bars[1:], start=1):
                if current.symbol != reference.symbol:
                    raise InvalidDataError(
                        f"MarketSeries mistura ativos na posição {index}."
                    )
                if current.timeframe is not reference.timeframe:
                    raise InvalidDataError(
                        f"MarketSeries mistura timeframes na posição {index}."
                    )
                if current.source_id != reference.source_id:
                    raise InvalidDataError(
                        f"MarketSeries mistura fontes na posição {index}."
                    )
                if current.price_adjustment is not reference.price_adjustment:
                    raise InvalidDataError(
                        f"MarketSeries mistura estados de ajuste na posição {index}."
                    )

                try:
                    current_start = _utc(current.start_at)
                    previous_start = _utc(previous.start_at)
                    previous_end = _utc(previous.end_at)
                    if current_start <= previous_start:
                        raise InvalidDataError(
                            "MarketSeries deve estar em ordem cronológica estrita, "
                            "sem períodos duplicados."
                        )
                    if current_start < previous_end:
                        raise InvalidDataError(
                            "MarketSeries contém períodos sobrepostos."
                        )
                except (OverflowError, OSError, TypeError, ValueError) as exc:
                    if isinstance(exc, InvalidDataError):
                        raise
                    raise InvalidDataError(
                        "Os períodos de MarketSeries devem representar "
                        "instantes comparáveis; verifique os fusos horários."
                    ) from exc

                if current.session_date < previous.session_date:
                    raise InvalidDataError(
                        "MarketSeries.session_date não pode retroceder."
                    )
                previous = current

        object.__setattr__(self, "bars", bars)

    def require_complete(self) -> tuple[MarketBar, ...]:
        """Retorna os candles somente se todos estiverem completos."""
        incomplete = [
            index for index, bar in enumerate(self.bars) if not bar.is_complete
        ]
        if incomplete:
            positions = ", ".join(str(index) for index in incomplete)
            raise InvalidDataError(
                f"MarketSeries contém candles incompletos nas posições: {positions}."
            )
        return self.bars

    @property
    def closed_bars(self) -> tuple[MarketBar, ...]:
        """Prefixo de candles completos, excluindo explicitamente o último se incompleto.

        A validação da série garante que um candle incompleto, quando existe,
        só pode ocupar a última posição. Por isso, remover esse último elemento
        preserva os índices originais de todos os candles utilizados.
        """
        if self.bars and not self.bars[-1].is_complete:
            return self.bars[:-1]
        return self.bars

    def to_closed_candles(self) -> tuple[Candle, ...]:
        """Converte somente o prefixo completo para candles OHLC legados.

        Diferentemente de :meth:`to_candles`, este método aceita uma série cujo
        último candle esteja incompleto, mas o exclui explicitamente da saída.
        Os índices dos candles retornados permanecem iguais aos índices dos
        respectivos elementos em ``MarketSeries.bars``.
        """
        return tuple(bar.to_candle() for bar in self.closed_bars)

    def to_candles(self) -> tuple[Candle, ...]:
        """Converte a série somente quando todos os candles estiverem completos."""
        return tuple(bar.to_candle() for bar in self.require_complete())

    @property
    def has_missing_financial_volume(self) -> bool:
        """Indica ausência de volume financeiro sem convertê-la em zero."""
        return any(bar.financial_volume_brl is None for bar in self.bars)

    @property
    def has_missing_quantity_volume(self) -> bool:
        """Indica ausência de volume em ações sem convertê-la em zero."""
        return any(bar.quantity_volume_shares is None for bar in self.bars)


def _utc(value: datetime) -> datetime:
    """Normaliza um instante para UTC antes de comparar ou exportar tempos."""
    return value.astimezone(timezone.utc)
