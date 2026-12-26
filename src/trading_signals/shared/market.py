"""Representação mínima de candles H1 completamente fechados.

Este módulo não valida duração, calendário, fuso horário, continuidade da
série nem ausência de lacunas. Essas regras ainda não foram aprovadas e não
devem ser inventadas pelo motor. O chamador é responsável por fornecer candles
H1 completamente fechados, em ordem cronológica.

``Candle.timestamp`` é apenas o identificador temporal fornecido pela fonte
dos dados. Este módulo não presume que ele represente o início, o fim ou
qualquer outro instante do período, nem duração ou horário de fechamento.
O momento em que o candle se torna completamente fechado é tratado pela
análise estrutural, que só disponibiliza um pivô depois do candle de
confirmação. Nenhum horário de fechamento é calculado aqui.
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from datetime import datetime

from .errors import InvalidDataError

_OHLC_FIELDS = ("open", "high", "low", "close")


@dataclass(frozen=True, slots=True)
class Candle:
    """Candle OHLC imutável.

    Args:
        timestamp: Identificador temporal fornecido pela fonte dos dados. Deve
            ser um ``datetime`` comparável com os demais timestamps da série.
            Não há presunção sobre início, fim, duração ou horário de
            fechamento do período.
        open: Preço de abertura.
        high: Preço máximo.
        low: Preço mínimo.
        close: Preço de fechamento.

    Raises:
        InvalidDataError: Se o timestamp não for ``datetime``, se algum preço
            não for um número finito ou se o OHLC for inconsistente
            (``high`` menor que ``low``/``open``/``close`` ou ``low`` maior que
            ``open``/``close``).

    Os preços aceitam ``int`` ou ``float`` e são normalizados para ``float``.
    ``bool`` é rejeitado por não ser um preço válido. Não há conversão de
    unidades, ajuste de proventos nem arredondamento.
    """

    timestamp: datetime
    open: float
    high: float
    low: float
    close: float

    def __post_init__(self) -> None:
        if not isinstance(self.timestamp, datetime):
            raise InvalidDataError(
                "Candle.timestamp deve ser datetime; "
                f"recebido {type(self.timestamp).__name__}."
            )

        for name, value in (
            ("open", self.open),
            ("high", self.high),
            ("low", self.low),
            ("close", self.close),
        ):
            if isinstance(value, bool) or not isinstance(value, (int, float)):
                raise InvalidDataError(
                    f"Candle.{name} deve ser int ou float; "
                    f"recebido {type(value).__name__}."
                )
            value = float(value)
            if not math.isfinite(value):
                raise InvalidDataError(
                    f"Candle.{name} deve ser finito; recebido {value!r} "
                    f"no candle {self.timestamp.isoformat()}."
                )
            object.__setattr__(self, name, value)

        if self.high < self.low:
            raise InvalidDataError(
                f"OHLC inconsistente em {self.timestamp.isoformat()}: "
                f"high ({self.high}) menor que low ({self.low})."
            )
        if self.high < self.open or self.high < self.close:
            raise InvalidDataError(
                f"OHLC inconsistente em {self.timestamp.isoformat()}: "
                f"high ({self.high}) menor que open/close."
            )
        if self.low > self.open or self.low > self.close:
            raise InvalidDataError(
                f"OHLC inconsistente em {self.timestamp.isoformat()}: "
                f"low ({self.low}) maior que open/close."
            )
