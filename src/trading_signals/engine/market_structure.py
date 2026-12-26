"""Integração entre séries normalizadas e análise estrutural H1.

A integração converte somente o prefixo completo de uma MarketSeries para o
modelo Candle legado e delega a análise 2+2 a ``analyze_structure``. Como o
contrato permite candle incompleto somente na última posição, os índices da
análise permanecem idênticos aos índices dos candles originais em
``MarketSeries.bars``.
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import timezone

from .errors import InvalidDataError
from .market_data import (
    MarketBar,
    MarketSeries,
    MarketTimeframe,
    PriceAdjustment,
)
from .structure import (
    Pivot,
    PivotKind,
    StructureAnalysis,
    StructureSnapshot,
    analyze_structure,
)


@dataclass(frozen=True, slots=True)
class MarketStructureAnalysis:
    """Resultado estrutural vinculado aos candles de mercado de origem.

    ``StructureAnalysis`` trabalha com candles OHLC reduzidos. Esta classe
    mantém a ``MarketSeries`` original para que cada índice de candle/pivô
    possa ser resolvido de volta para seus volumes, sessão, origem e
    ``end_at``. Nenhum horário de fechamento é inferido a partir de
    ``Pivot.timestamp``.
    """

    market_series: MarketSeries
    structure: StructureAnalysis

    def __post_init__(self) -> None:
        if not isinstance(self.market_series, MarketSeries):
            raise TypeError("market_series deve ser MarketSeries.")
        if not isinstance(self.structure, StructureAnalysis):
            raise TypeError("structure deve ser StructureAnalysis.")

        if self.market_series.bars and any(
            bar.timeframe is not MarketTimeframe.H1
            for bar in self.market_series.bars
        ):
            raise InvalidDataError(
                "MarketStructureAnalysis aceita somente séries H1."
            )

        closed_bars = self.market_series.closed_bars
        if any(
            bar.price_adjustment is PriceAdjustment.UNKNOWN for bar in closed_bars
        ):
            raise InvalidDataError(
                "Ajuste de preços desconhecido impede a análise estrutural."
            )
        if len(closed_bars) != len(self.structure.candles):
            raise InvalidDataError(
                "A quantidade de candles analisados não corresponde ao prefixo "
                "completo da MarketSeries."
            )

        for index, (bar, candle) in enumerate(
            zip(closed_bars, self.structure.candles, strict=True)
        ):
            if (
                candle.timestamp != bar.start_at.astimezone(timezone.utc)
                or (candle.open, candle.high, candle.low, candle.close)
                != (bar.open, bar.high, bar.low, bar.close)
            ):
                raise InvalidDataError(
                    "A correspondência entre MarketBar e Candle foi perdida "
                    f"na posição {index}."
                )

    @property
    def analyzed_bar_count(self) -> int:
        """Quantidade de candles completos efetivamente enviados à análise."""
        return len(self.structure.candles)

    @property
    def last_analyzed_index(self) -> int:
        """Índice do último candle analisado; ``-1`` quando não há candles."""
        return self.analyzed_bar_count - 1

    @property
    def excluded_incomplete_bar(self) -> MarketBar | None:
        """Último candle incompleto excluído, ou ``None`` quando não existe."""
        if self.market_series.bars and not self.market_series.bars[-1].is_complete:
            return self.market_series.bars[-1]
        return None

    def snapshot_at(self, last_closed_index: int) -> StructureSnapshot:
        """Consulta a estrutura usando índice da série original.

        O índice máximo é o último candle efetivamente analisado. Se a série
        original terminar com um candle incompleto, seu índice é rejeitado.
        """
        if isinstance(last_closed_index, bool) or not isinstance(last_closed_index, int):
            raise TypeError("last_closed_index deve ser int.")
        if last_closed_index < -1 or last_closed_index > self.last_analyzed_index:
            raise IndexError(
                "last_closed_index deve estar entre -1 e "
                f"{self.last_analyzed_index}, que é o último índice analisado."
            )
        return self.structure.snapshot_at(last_closed_index)

    def source_bar_at(self, analyzed_index: int) -> MarketBar:
        """Recupera o MarketBar original pelo índice usado na análise."""
        if isinstance(analyzed_index, bool) or not isinstance(analyzed_index, int):
            raise TypeError("analyzed_index deve ser int.")
        if analyzed_index < 0 or analyzed_index > self.last_analyzed_index:
            raise IndexError(
                "analyzed_index fora dos candles completos efetivamente analisados."
            )
        # O único elemento que pode ser removido é o último incompleto; logo,
        # os índices do prefixo completo são idênticos aos índices originais.
        return self.market_series.bars[analyzed_index]

    def source_bar_for_pivot(self, pivot: Pivot) -> MarketBar:
        """Recupera o MarketBar original correspondente a um pivô deste resultado."""
        if not isinstance(pivot, Pivot):
            raise TypeError("pivot deve ser Pivot.")
        if pivot.kind is PivotKind.LOW:
            available = self.structure.lows_confirmed_by(self.last_analyzed_index)
        elif pivot.kind is PivotKind.HIGH:
            available = self.structure.highs_confirmed_by(self.last_analyzed_index)
        else:  # Protege contra objetos Pivot construídos com tipo incompatível.
            raise InvalidDataError("Tipo de pivô não reconhecido.")
        if pivot not in available:
            raise InvalidDataError("O pivô não pertence a esta análise estrutural.")
        return self.source_bar_at(pivot.index)


def analyze_market_series(series: MarketSeries) -> MarketStructureAnalysis:
    """Analisa uma MarketSeries H1 usando apenas candles completamente fechados.

    O último candle incompleto é excluído por meio do prefixo explícito
    ``MarketSeries.closed_bars``. Nenhum candle anterior é filtrado ou
    reindexado. O fechamento real de cada período permanece no MarketBar
    original (``end_at``); o identificador temporal OHLC segue sendo o início
    do período em UTC, conforme o contrato atual.
    """
    if not isinstance(series, MarketSeries):
        raise TypeError("series deve ser MarketSeries.")
    if series.bars and series.bars[0].timeframe is not MarketTimeframe.H1:
        raise InvalidDataError(
            "A análise estrutural disponível aceita somente MarketSeries H1."
        )

    candles = series.to_closed_candles()
    structure = analyze_structure(candles)
    return MarketStructureAnalysis(market_series=series, structure=structure)
