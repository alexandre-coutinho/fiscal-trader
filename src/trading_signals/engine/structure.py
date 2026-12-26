"""Estrutura H1: pivôs 2+2 de fundo e topo, com classificação HL/LH.

Regras implementadas (D-033 e simetria aprovada em D-034/D-035):

Pivô de fundo (``PivotKind.LOW``)
    O candle ``i`` é pivô quando ``low[i]`` é estritamente menor que
    ``low[i-2]``, ``low[i-1]``, ``low[i+1]`` e ``low[i+2]``.

Pivô de topo (``PivotKind.HIGH``)
    O candle ``i`` é pivô quando ``high[i]`` é estritamente maior que
    ``high[i-2]``, ``high[i-1]``, ``high[i+1]`` e ``high[i+2]``.

Confirmação temporal
    O pivô só existe após o fechamento completo do candle ``i+2``. Por isso
    ``Pivot.confirmation_index == i + 2``. O campo
    ``Pivot.confirmation_candle_timestamp`` identifica o candle ``i+2``, não
    o instante do seu fechamento; nenhum horário de fechamento é calculado.
    ``Pivot.index`` e ``Pivot.timestamp`` identificam o candle do pivô e
    nunca devem ser usados como momento de disponibilidade do sinal.

Classificação estrutural
    Os pivôs de cada tipo são avaliados na ordem de confirmação (que é a
    mesma ordem de ``index``). O primeiro pivô confirmado recebe
    ``StructureLabel.REFERENCE``. Um fundo posterior é ``HIGHER_LOW`` somente
    se ``low`` for estritamente maior que o ``price`` do fundo confirmado
    imediatamente anterior; caso contrário recebe ``NOT_HIGHER_LOW``. Um topo
    posterior é ``LOWER_HIGH`` somente se ``high`` for estritamente menor que
    o ``price`` do topo confirmado imediatamente anterior; caso contrário
    recebe ``NOT_LOWER_HIGH``. Em ambos os casos, todo novo pivô confirmado
    passa a ser a referência para o próximo, mesmo quando não é HL/LH.

Prevenção de look-ahead
    A identificação e a classificação usam somente candles até ``i+2``. A
    classificação compara o pivô atual com um pivô já confirmado
    (``j+2 <= i+1``), nunca com dados posteriores. A coleção completa de
    pivôs é mantida internamente por :class:`StructureAnalysis` e não é
    exposta diretamente. Para consultar a estrutura conhecida em um instante,
    use :meth:`StructureAnalysis.snapshot_at`, que filtra pelo índice do
    último candle completamente fechado, ou as consultas específicas
    :meth:`StructureAnalysis.lows_confirmed_by` e
    :meth:`StructureAnalysis.highs_confirmed_by`. Analisar o prefixo
    ``candles[:k+1]`` produz exatamente os pivôs disponíveis depois do
    fechamento do candle ``k``.
"""

from __future__ import annotations

from collections.abc import Iterable
from dataclasses import dataclass, field
from datetime import datetime
from enum import StrEnum

from .errors import InvalidDataError
from .market import Candle


class PivotKind(StrEnum):
    """Tipo de pivô estrutural."""

    LOW = "low"
    HIGH = "high"


class StructureLabel(StrEnum):
    """Classificação estrutural de um pivô confirmado."""

    REFERENCE = "reference"
    """Primeiro pivô confirmado; serve apenas como referência."""

    HIGHER_LOW = "higher_low"
    """Fundo confirmado com mínima estritamente acima do fundo anterior."""

    LOWER_HIGH = "lower_high"
    """Topo confirmado com máxima estritamente abaixo do topo anterior."""

    NOT_HIGHER_LOW = "not_higher_low"
    """Fundo confirmado com mínima menor ou igual à referência anterior."""

    NOT_LOWER_HIGH = "not_lower_high"
    """Topo confirmado com máxima maior ou igual à referência anterior."""


@dataclass(frozen=True, slots=True)
class Pivot:
    """Pivô confirmado, com posição do candle e momento de confirmação.

    Attributes:
        kind: Se é pivô de fundo (``LOW``) ou de topo (``HIGH``).
        index: Índice do candle pivô na série analisada.
        timestamp: Identificador temporal do candle pivô, como fornecido pela
            fonte dos dados.
        price: Mínima do candle para fundo ou máxima para topo.
        confirmation_index: Índice do segundo candle posterior (``index + 2``),
            cujo fechamento confirma o pivô.
        confirmation_candle_timestamp: Identificador temporal do candle de
            confirmação (``index + 2``). Não representa o instante do seu
            fechamento; nenhum horário de fechamento é calculado.
        label: Classificação estrutural do pivô.
        reference_index: Índice do pivô confirmado imediatamente anterior do
            mesmo tipo, ou ``None`` para o primeiro pivô.
        reference_price: Preço de referência do pivô anterior (mínima para
            fundo, máxima para topo), ou ``None`` para o primeiro pivô.
    """

    kind: PivotKind
    index: int
    timestamp: datetime
    price: float
    confirmation_index: int
    confirmation_candle_timestamp: datetime
    label: StructureLabel
    reference_index: int | None
    reference_price: float | None


@dataclass(frozen=True, slots=True)
class StructureSnapshot:
    """Estrutura disponível após o fechamento de um candle.

    Attributes:
        candle_index: Índice do último candle completamente fechado
            considerado. ``-1`` representa "nenhum candle fechado".
        lows: Pivôs de fundo já confirmados nesse instante, em ordem de
            confirmação.
        highs: Pivôs de topo já confirmados nesse instante, em ordem de
            confirmação.
    """

    candle_index: int
    lows: tuple[Pivot, ...]
    highs: tuple[Pivot, ...]


@dataclass(frozen=True, slots=True)
class StructureAnalysis:
    """Resultado determinístico da análise estrutural de uma série de candles.

    A coleção completa de pivôs fica em campos internos (``_lows`` e
    ``_highs``) porque inclui pivôs confirmados somente em candles
    posteriores ao instante de interesse. Ela não deve ser consultada
    diretamente: use :meth:`snapshot_at`, :meth:`lows_confirmed_by` ou
    :meth:`highs_confirmed_by` para obter apenas a estrutura já disponível.

    Attributes:
        candles: Materialização imutável do iterável validado, na ordem
            recebida como tupla.
    """

    candles: tuple[Candle, ...]
    _lows: tuple[Pivot, ...] = field(repr=False)
    _highs: tuple[Pivot, ...] = field(repr=False)

    def snapshot_at(self, candle_index: int) -> StructureSnapshot:
        """Estrutura conhecida após o fechamento de ``candle_index``.

        Args:
            candle_index: Índice do último candle completamente fechado
                conhecido. Deve ser um ``int`` (``bool`` é rejeitado) entre
                ``-1`` e ``len(candles) - 1``. Use ``-1`` para representar
                "nenhum candle fechado".

        Returns:
            :class:`StructureSnapshot` com os pivôs de fundo e de topo cujo
            ``confirmation_index`` é menor ou igual a ``candle_index``.
            Nenhum pivô confirmado posteriormente é antecipado.

        Raises:
            TypeError: Se ``candle_index`` não for ``int`` ou for ``bool``.
            IndexError: Se ``candle_index`` estiver fora do intervalo
                documentado.
        """
        index = _validated_closed_candle_index(candle_index, self.candles)
        return StructureSnapshot(
            candle_index=index,
            lows=tuple(
                pivot
                for pivot in self._lows
                if pivot.confirmation_index <= index
            ),
            highs=tuple(
                pivot
                for pivot in self._highs
                if pivot.confirmation_index <= index
            ),
        )

    def lows_confirmed_by(self, candle_index: int) -> tuple[Pivot, ...]:
        """Pivôs de fundo disponíveis após o fechamento de ``candle_index``.

        Args:
            candle_index: Índice do último candle completamente fechado
                conhecido. Deve ser um ``int`` (``bool`` é rejeitado) entre
                ``-1`` e ``len(candles) - 1``. Use ``-1`` para representar
                "nenhum candle fechado".

        Returns:
            Pivôs cujo ``confirmation_index`` é menor ou igual a
            ``candle_index``. Nenhum pivô é antecipado.

        Raises:
            TypeError: Se ``candle_index`` não for ``int`` ou for ``bool``.
            IndexError: Se ``candle_index`` estiver fora do intervalo
                documentado.
        """
        index = _validated_closed_candle_index(candle_index, self.candles)
        return tuple(
            pivot
            for pivot in self._lows
            if pivot.confirmation_index <= index
        )

    def highs_confirmed_by(self, candle_index: int) -> tuple[Pivot, ...]:
        """Pivôs de topo disponíveis após o fechamento de ``candle_index``.

        Segue a mesma semântica de :meth:`lows_confirmed_by`.
        """
        index = _validated_closed_candle_index(candle_index, self.candles)
        return tuple(
            pivot
            for pivot in self._highs
            if pivot.confirmation_index <= index
        )


def analyze_structure(candles: Iterable[Candle]) -> StructureAnalysis:
    """Identifica pivôs 2+2 e classifica fundos (HL) e topos (LH).

    A série resultante deve estar em ordem cronológica estritamente crescente,
    sem candles duplicados. Nenhum candle é sintetizado para preencher lacunas
    e nenhuma regra de calendário ou fuso horário é aplicada.

    O contrato aceita qualquer iterável finito de :class:`Candle`. O iterável
    é consumido uma única vez e materializado em uma tupla imutável. Iteráveis
    infinitos não são suportados e constituem entrada inválida para este
    contrato de uso.

    Iteráveis finitos com menos de cinco candles são válidos e não podem
    conter pivôs confirmados; nesse caso o resultado é vazio.

    Args:
        candles: Iterável finito de :class:`Candle` em ordem cronológica.
            Consumido uma única vez e materializado em tupla imutável.

    Returns:
        :class:`StructureAnalysis` com os pivôs confirmados e suas
        classificações.

    Raises:
        TypeError: Se ``candles`` não for um iterável finito contendo somente
            :class:`Candle`.
        InvalidDataError: Se os timestamps não forem estritamente crescentes,
            se não forem comparáveis entre si ou se algum preço for inválido
            (validado por :class:`Candle`).
    """
    series = _validated_series(candles)

    lows = _build_pivots(series, PivotKind.LOW)
    highs = _build_pivots(series, PivotKind.HIGH)

    return StructureAnalysis(candles=series, _lows=lows, _highs=highs)


def _validated_closed_candle_index(
    candle_index: int,
    candles: tuple[Candle, ...],
) -> int:
    """Valida o índice do último candle fechado conhecido.

    O intervalo documentado é ``-1`` (nenhum candle fechado) até
    ``len(candles) - 1`` (último candle da série analisada).
    """
    if isinstance(candle_index, bool) or not isinstance(candle_index, int):
        raise TypeError(
            "candle_index deve ser int; "
            f"recebido {type(candle_index).__name__}."
        )

    last_valid_index = len(candles) - 1
    if candle_index < -1 or candle_index > last_valid_index:
        raise IndexError(
            "candle_index deve estar entre -1 (nenhum candle fechado) e "
            f"{last_valid_index} (último candle da série); "
            f"recebido {candle_index}."
        )

    return candle_index


def _validated_series(candles: Iterable[Candle]) -> tuple[Candle, ...]:
    """Consome o iterável uma vez e devolve a tupla imutável validada.

    O iterável deve ser finito; iteráveis infinitos não são suportados e
    constituem entrada inválida para o contrato de uso.
    """
    try:
        series = tuple(candles)
    except TypeError as exc:
        raise TypeError(
            "candles deve ser um iterável finito de Candle em ordem "
            "cronológica."
        ) from exc

    for position, candle in enumerate(series):
        if not isinstance(candle, Candle):
            raise TypeError(
                "candles deve conter somente Candle; "
                f"posição {position} contém {type(candle).__name__}."
            )

    for previous, current in zip(series, series[1:]):
        try:
            is_ascending = current.timestamp > previous.timestamp
        except TypeError as exc:
            raise InvalidDataError(
                "Os timestamps dos candles devem ser comparáveis entre si "
                "(por exemplo, todos com o mesmo fuso horário)."
            ) from exc
        if not is_ascending:
            raise InvalidDataError(
                "Os candles devem estar em ordem cronológica estritamente "
                "crescente, sem timestamps duplicados: "
                f"{previous.timestamp.isoformat()} seguido de "
                f"{current.timestamp.isoformat()}."
            )

    return series


def _build_pivots(
    series: tuple[Candle, ...],
    kind: PivotKind,
) -> tuple[Pivot, ...]:
    values = _pivot_values(series, kind)
    pivots: list[Pivot] = []
    previous: Pivot | None = None

    for index in range(2, len(values) - 2):
        if not _is_pivot(values, index, kind):
            continue

        price = values[index]
        label, reference_index, reference_price = _classify(previous, kind, price)
        pivot = Pivot(
            kind=kind,
            index=index,
            timestamp=series[index].timestamp,
            price=price,
            confirmation_index=index + 2,
            confirmation_candle_timestamp=series[index + 2].timestamp,
            label=label,
            reference_index=reference_index,
            reference_price=reference_price,
        )
        pivots.append(pivot)
        previous = pivot

    return tuple(pivots)


def _pivot_values(series: tuple[Candle, ...], kind: PivotKind) -> tuple[float, ...]:
    if kind is PivotKind.LOW:
        return tuple(candle.low for candle in series)
    return tuple(candle.high for candle in series)


def _is_pivot(
    values: tuple[float, ...],
    index: int,
    kind: PivotKind,
) -> bool:
    """Aplica o 2+2 estrito; empates em qualquer lado impedem o pivô."""
    candidate = values[index]
    neighbours = (
        values[index - 2],
        values[index - 1],
        values[index + 1],
        values[index + 2],
    )
    if kind is PivotKind.LOW:
        return all(candidate < value for value in neighbours)
    return all(candidate > value for value in neighbours)


def _classify(
    previous: Pivot | None,
    kind: PivotKind,
    price: float,
) -> tuple[StructureLabel, int | None, float | None]:
    if previous is None:
        return StructureLabel.REFERENCE, None, None

    if kind is PivotKind.LOW:
        label = (
            StructureLabel.HIGHER_LOW
            if price > previous.price
            else StructureLabel.NOT_HIGHER_LOW
        )
    else:
        label = (
            StructureLabel.LOWER_HIGH
            if price < previous.price
            else StructureLabel.NOT_LOWER_HIGH
        )

    return label, previous.index, previous.price
