"""Tipos canônicos compartilhados entre Sinais e Risco.

São apenas dados e enumerações de domínio: nenhuma regra de sinal ou risco vive
neste módulo. As regras permanecem nos seus módulos de negócio. O domínio fiscal
saiu deste repositório e não é dependência destes tipos.
"""

from __future__ import annotations

from dataclasses import dataclass
from enum import StrEnum


class SetupKind(StrEnum):
    """Setup estrutural que originou o gatilho."""

    PULLBACK = "pullback"
    """Retomada compradora acima do último LH confirmado (D-034)."""

    BREAKOUT = "breakout"
    """Fechamento acima da resistência, sem exigir reteste (D-035)."""

    BREAKOUT_RETEST = "breakout_retest"
    """Reteste com rejeição e retomada acima dele (D-036)."""


@dataclass(frozen=True, slots=True)
class SetupTrigger:
    """Gatilho estrutural confirmado por um candle H1 fechado.

    Attributes:
        setup: Setup que produziu o gatilho.
        level: Preço do nível efetivamente rompido pelo candle de gatilho.
            No Pullback é a máxima do LH; no Rompimento Direto, a máxima da
            resistência; no Rompimento com Reteste, a máxima do candle de
            rejeição. No Rompimento com Reteste, a resistência original fica
            registrada pelo candle de rejeição em ``confirmed_index``.
        trigger_index: Índice do candle de gatilho na série analisada.
        trigger_close: Fechamento do candle de gatilho, estritamente acima do
            nível.
        confirmed_index: Índice do pivô ou candle de referência mais recente
            antes do gatilho. No Pullback é o LH; no Rompimento Direto, a
            resistência; no Rompimento com Reteste, o candle de rejeição.
        higher_low_index: Índice do candle do HL que sustenta o stop inicial.
        higher_low_price: Mínima desse HL.
    """

    setup: SetupKind
    level: float
    trigger_index: int
    trigger_close: float
    confirmed_index: int
    higher_low_index: int
    higher_low_price: float


class D1FilterState(StrEnum):
    """Resultado explícito do filtro direcional D1.

    ``APROVADO`` exige todos os critérios satisfeitos; ``REPROVADO`` indica
    dados disponíveis com ao menos um critério não satisfeito; e
    ``INDISPONIVEL`` indica ausência de dados suficientes para avaliar.
    Erros de integridade e incompatibilidades de metadados não são estados:
    permanecem exceções explícitas.
    """

    APROVADO = "aprovado"
    REPROVADO = "reprovado"
    INDISPONIVEL = "indisponivel"
