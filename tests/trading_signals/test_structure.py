"""Testes determinísticos dos pivôs H1 2+2 e das classificações HL/LH.

Os exemplos usam preços explícitos. Os helpers geram OHLC consistente a
partir das mínimas ou das máximas, de modo que a série exercite apenas o tipo
de pivô relevante para cada teste.

As consultas usam :meth:`StructureAnalysis.snapshot_at` com o índice do último
candle da série, que representa o instante em que toda a amostra já fechou.
"""

from __future__ import annotations

from datetime import datetime, timedelta, timezone

import pytest

from trading_signals.engine import (
    Candle,
    InvalidDataError,
    PivotKind,
    StructureAnalysis,
    StructureLabel,
    StructureSnapshot,
    analyze_structure,
)

_BASE = datetime(2026, 11, 9, 10, 0, tzinfo=timezone.utc)


def _candle(
    index: int,
    low: float,
    high: float,
    *,
    open_: float | None = None,
    close: float | None = None,
) -> Candle:
    middle = (low + high) / 2
    return Candle(
        timestamp=_BASE + timedelta(hours=index),
        open=middle if open_ is None else open_,
        high=high,
        low=low,
        close=middle if close is None else close,
    )


def _series_from_lows(lows: list[float], spread: float = 1.0) -> tuple[Candle, ...]:
    return tuple(_candle(index, low, low + spread) for index, low in enumerate(lows))


def _series_from_highs(
    highs: list[float], spread: float = 1.0
) -> tuple[Candle, ...]:
    return tuple(
        _candle(index, high - spread, high) for index, high in enumerate(highs)
    )


def _snapshot(analysis: StructureAnalysis) -> StructureSnapshot:
    """Estrutura disponível após o fechamento do último candle da série."""
    return analysis.snapshot_at(len(analysis.candles) - 1)


def test_identifica_pivo_de_fundo() -> None:
    # 10.0 é estritamente menor que 12.0, 11.0, 11.5 e 12.5.
    analysis = analyze_structure(_series_from_lows([12.0, 11.0, 10.0, 11.5, 12.5]))
    snapshot = _snapshot(analysis)

    assert len(snapshot.lows) == 1
    pivot = snapshot.lows[0]
    assert pivot.kind is PivotKind.LOW
    assert pivot.index == 2
    assert pivot.timestamp == _BASE + timedelta(hours=2)
    assert pivot.price == 10.0
    assert pivot.confirmation_index == 4
    assert pivot.confirmation_candle_timestamp == _BASE + timedelta(hours=4)
    assert pivot.label is StructureLabel.REFERENCE
    assert pivot.reference_index is None
    assert pivot.reference_price is None
    assert snapshot.highs == ()


def test_identifica_pivo_de_topo() -> None:
    # 14.0 é estritamente maior que 12.0, 13.0, 13.0 e 12.0.
    analysis = analyze_structure(_series_from_highs([12.0, 13.0, 14.0, 13.0, 12.0]))
    snapshot = _snapshot(analysis)

    assert len(snapshot.highs) == 1
    pivot = snapshot.highs[0]
    assert pivot.kind is PivotKind.HIGH
    assert pivot.index == 2
    assert pivot.price == 14.0
    assert pivot.confirmation_index == 4
    assert pivot.confirmation_candle_timestamp == _BASE + timedelta(hours=4)
    assert pivot.label is StructureLabel.REFERENCE
    assert pivot.reference_index is None
    assert snapshot.lows == ()


def test_sem_pivo_com_menos_de_cinco_candles() -> None:
    # O candidato em 10.0 existe, mas não há dois candles posteriores.
    four_candles = analyze_structure(_series_from_lows([12.0, 11.0, 10.0, 11.5]))
    three_candles = analyze_structure(_series_from_lows([12.0, 11.0, 10.0]))
    empty = analyze_structure(())

    assert _snapshot(four_candles).lows == ()
    assert _snapshot(three_candles).lows == ()
    assert _snapshot(empty).lows == ()
    assert _snapshot(empty).highs == ()


def test_confirmacao_somente_apos_o_segundo_candle_posterior() -> None:
    candles = _series_from_lows([12.0, 11.0, 10.0, 11.5, 12.5])

    # Com quatro candles, o fundo em 10.0 ainda é apenas candidato.
    prefix_four = analyze_structure(candles[:4])
    assert _snapshot(prefix_four).lows == ()

    # O fechamento do segundo candle posterior (índice 4) confirma o pivô.
    full = analyze_structure(candles)
    full_snapshot = _snapshot(full)
    assert len(full_snapshot.lows) == 1
    assert full_snapshot.lows[0].confirmation_index == 4

    # Consulta explícita pelo último candle fechado conhecido.
    assert full.lows_confirmed_by(3) == ()
    assert full.lows_confirmed_by(4) == full_snapshot.lows


def test_primeiro_pivo_e_apenas_referencia() -> None:
    # Dois fundos confirmados: 10.0 no índice 2 e 11.0 no índice 6.
    analysis = analyze_structure(
        _series_from_lows([12.0, 11.0, 10.0, 11.5, 12.5, 11.8, 11.0, 12.0, 13.0])
    )

    first, second = _snapshot(analysis).lows
    assert first.label is StructureLabel.REFERENCE
    assert first.reference_index is None
    assert first.reference_price is None

    # O primeiro não é HL "por si só"; o segundo é comparado a ele.
    assert second.label is StructureLabel.HIGHER_LOW


def test_classifica_higher_low() -> None:
    analysis = analyze_structure(
        _series_from_lows([12.0, 11.0, 10.0, 11.5, 12.5, 11.8, 11.0, 12.0, 13.0])
    )

    first, second = _snapshot(analysis).lows
    assert first.price == 10.0
    assert second.index == 6
    assert second.price == 11.0
    assert second.label is StructureLabel.HIGHER_LOW
    assert second.reference_index == 2
    assert second.reference_price == 10.0
    assert second.confirmation_index == 8


def test_classifica_lower_high() -> None:
    # Topos: 14.0 no índice 2 e 13.5 no índice 6 (estritamente menor).
    analysis = analyze_structure(
        _series_from_highs([12.0, 13.0, 14.0, 13.0, 12.0, 13.0, 13.5, 12.5, 11.8])
    )

    first, second = _snapshot(analysis).highs
    assert first.price == 14.0
    assert first.label is StructureLabel.REFERENCE
    assert second.index == 6
    assert second.price == 13.5
    assert second.label is StructureLabel.LOWER_HIGH
    assert second.reference_index == 2
    assert second.reference_price == 14.0
    assert second.confirmation_index == 8


def test_segundo_fundo_com_minima_igual_nao_e_higher_low() -> None:
    # Fundos: 10.0 (índice 2) e 10.0 (índice 6), iguais à referência anterior.
    analysis = analyze_structure(
        _series_from_lows([13.0, 12.0, 10.0, 12.0, 13.0, 11.5, 10.0, 11.0, 12.0])
    )

    first, second = _snapshot(analysis).lows
    assert first.price == 10.0
    assert first.label is StructureLabel.REFERENCE
    assert second.index == 6
    assert second.price == 10.0
    assert second.label is StructureLabel.NOT_HIGHER_LOW
    assert second.reference_index == 2
    assert second.reference_price == 10.0


def test_segundo_topo_com_maxima_igual_nao_e_lower_high() -> None:
    # Topos: 14.0 (índice 2) e 14.0 (índice 6), iguais à referência anterior.
    analysis = analyze_structure(
        _series_from_highs([11.0, 12.0, 14.0, 12.0, 11.0, 13.5, 14.0, 13.0, 12.0])
    )

    first, second = _snapshot(analysis).highs
    assert first.price == 14.0
    assert first.label is StructureLabel.REFERENCE
    assert second.index == 6
    assert second.price == 14.0
    assert second.label is StructureLabel.NOT_LOWER_HIGH
    assert second.reference_index == 2
    assert second.reference_price == 14.0


def test_pivo_que_nao_e_hl_atualiza_a_referencia() -> None:
    # Fundos: 10.0 (índice 2), 9.0 (índice 6, não é HL) e 9.5 (índice 10).
    analysis = analyze_structure(
        _series_from_lows(
            [
                13.0,
                12.0,
                10.0,
                12.0,
                13.0,
                11.5,
                9.0,
                11.0,
                12.0,
                10.5,
                9.5,
                11.0,
                11.5,
            ]
        )
    )

    snapshot = _snapshot(analysis)
    assert [pivot.index for pivot in snapshot.lows] == [2, 6, 10]
    first, second, third = snapshot.lows

    assert first.price == 10.0
    assert first.label is StructureLabel.REFERENCE

    assert second.price == 9.0
    assert second.label is StructureLabel.NOT_HIGHER_LOW
    assert second.reference_index == 2
    assert second.reference_price == 10.0

    # A referência passou a ser 9.0, e não 10.0.
    assert third.price == 9.5
    assert third.label is StructureLabel.HIGHER_LOW
    assert third.reference_index == 6
    assert third.reference_price == 9.0


def test_pivo_que_nao_e_lh_atualiza_a_referencia() -> None:
    # Topos: 14.0 (índice 2), 15.0 (índice 6, não é LH) e 14.5 (índice 10).
    analysis = analyze_structure(
        _series_from_highs(
            [
                11.0,
                12.0,
                14.0,
                12.0,
                11.0,
                13.5,
                15.0,
                13.0,
                12.0,
                14.0,
                14.5,
                13.0,
                12.5,
            ]
        )
    )

    snapshot = _snapshot(analysis)
    assert [pivot.index for pivot in snapshot.highs] == [2, 6, 10]
    first, second, third = snapshot.highs

    assert first.price == 14.0
    assert first.label is StructureLabel.REFERENCE

    assert second.price == 15.0
    assert second.label is StructureLabel.NOT_LOWER_HIGH
    assert second.reference_index == 2
    assert second.reference_price == 14.0

    # A referência passou a ser 15.0, e não 14.0.
    assert third.price == 14.5
    assert third.label is StructureLabel.LOWER_HIGH
    assert third.reference_index == 6
    assert third.reference_price == 15.0


@pytest.mark.parametrize(
    ("lows", "highs"),
    [
        # Empate com i-2.
        ([10.0, 12.0, 10.0, 12.0, 13.0], [11.0, 13.0, 11.0, 13.0, 14.0]),
        # Empate com i-1.
        ([12.0, 10.0, 10.0, 11.0, 12.0], [13.0, 11.0, 11.0, 12.0, 13.0]),
        # Empate com i+1.
        ([12.0, 11.0, 10.0, 10.0, 12.5], [13.0, 12.0, 11.0, 11.0, 13.5]),
        # Empate com i+2.
        ([12.0, 11.0, 10.0, 11.5, 10.0], [13.0, 12.0, 11.0, 12.5, 11.0]),
    ],
)
def test_empate_impede_confirmacao_do_pivo_de_fundo(
    lows: list[float], highs: list[float]
) -> None:
    candles = tuple(
        _candle(index, low, high)
        for index, (low, high) in enumerate(zip(lows, highs, strict=True))
    )

    assert _snapshot(analyze_structure(candles)).lows == ()


@pytest.mark.parametrize(
    ("lows", "highs"),
    [
        # Empate com i-2.
        ([12.0, 10.0, 12.0, 10.0, 9.0], [13.0, 11.0, 13.0, 11.0, 10.0]),
        # Empate com i-1.
        ([11.0, 13.0, 13.0, 12.0, 11.0], [12.0, 14.0, 14.0, 13.0, 12.0]),
        # Empate com i+1.
        ([11.0, 12.0, 13.0, 13.0, 11.0], [12.0, 13.0, 14.0, 14.0, 12.0]),
        # Empate com i+2.
        ([11.0, 12.0, 13.0, 12.0, 13.0], [12.0, 13.0, 14.0, 13.0, 14.0]),
    ],
)
def test_empate_impede_confirmacao_do_pivo_de_topo(
    lows: list[float], highs: list[float]
) -> None:
    candles = tuple(
        _candle(index, low, high)
        for index, (low, high) in enumerate(zip(lows, highs, strict=True))
    )

    assert _snapshot(analyze_structure(candles)).highs == ()


def test_analysis_nao_expoe_colecoes_completas_de_pivos() -> None:
    analysis = analyze_structure(_series_from_lows([12.0, 11.0, 10.0, 11.5, 12.5]))

    assert not hasattr(analysis, "lows")
    assert not hasattr(analysis, "highs")


def test_snapshot_historico_nao_expoe_pivos_futuros() -> None:
    candles = _series_from_lows(
        [13.0, 12.0, 10.0, 12.0, 13.0, 11.5, 9.0, 11.0, 12.0, 10.5, 9.5, 11.0, 11.5]
    )
    analysis = analyze_structure(candles)
    final = _snapshot(analysis)
    assert [pivot.index for pivot in final.lows] == [2, 6, 10]

    # Antes de cada confirmação, o pivô ainda não está disponível.
    for pivot in final.lows:
        before = analysis.snapshot_at(pivot.confirmation_index - 1)
        assert pivot.index not in {available.index for available in before.lows}

        at_confirmation = analysis.snapshot_at(pivot.confirmation_index)
        assert pivot in at_confirmation.lows

    # Nenhum candle fechado: nenhum pivô, mesmo com a série completa.
    assert analysis.snapshot_at(-1) == StructureSnapshot(
        candle_index=-1, lows=(), highs=()
    )


def test_snapshot_historico_equivale_ao_prefixo_da_serie() -> None:
    candles = _series_from_lows(
        [13.0, 12.0, 10.0, 12.0, 13.0, 11.5, 9.0, 11.0, 12.0, 10.5, 9.5, 11.0, 11.5]
    )
    analysis = analyze_structure(candles)

    for last_closed in range(-1, len(candles)):
        prefix = analyze_structure(candles[: last_closed + 1])
        snapshot = analysis.snapshot_at(last_closed)

        assert snapshot.candle_index == last_closed
        assert snapshot == _snapshot(prefix)


def test_snapshot_historico_misto_nao_expoe_pivos_futuros() -> None:
    # Série com fundos (índices 2 e 10) e topo (índice 6) confirmados.
    candles = tuple(
        _candle(index, low, high)
        for index, (low, high) in enumerate(
            [
                (12.0, 13.0),
                (11.0, 12.0),
                (9.0, 10.0),
                (10.0, 12.0),
                (11.0, 13.0),
                (12.0, 14.0),
                (13.0, 18.0),
                (12.0, 16.0),
                (11.0, 14.0),
                (12.0, 13.0),
                (10.0, 12.0),
                (11.0, 13.0),
                (12.0, 14.0),
            ]
        )
    )
    analysis = analyze_structure(candles)

    final = _snapshot(analysis)
    assert [pivot.index for pivot in final.lows] == [2, 10]
    assert [pivot.index for pivot in final.highs] == [6]

    for last_closed in range(-1, len(candles)):
        snapshot = analysis.snapshot_at(last_closed)
        prefix = analyze_structure(candles[: last_closed + 1])

        assert snapshot == _snapshot(prefix)
        assert all(
            pivot.confirmation_index <= last_closed
            for pivot in snapshot.lows + snapshot.highs
        )


@pytest.mark.parametrize("invalid_index", [True, False, 1.0, "1", None, 2.5])
def test_consultas_temporais_rejeitam_indices_de_tipo_invalido(
    invalid_index: object,
) -> None:
    analysis = analyze_structure(_series_from_lows([12.0, 11.0, 10.0, 11.5, 12.5]))

    for query in (
        analysis.snapshot_at,
        analysis.lows_confirmed_by,
        analysis.highs_confirmed_by,
    ):
        with pytest.raises(TypeError, match="int"):
            query(invalid_index)  # type: ignore[arg-type]


@pytest.mark.parametrize("invalid_index", [-2, 5, 100])
def test_consultas_temporais_rejeitam_indices_fora_do_intervalo(
    invalid_index: int,
) -> None:
    analysis = analyze_structure(_series_from_lows([12.0, 11.0, 10.0, 11.5, 12.5]))

    for query in (
        analysis.snapshot_at,
        analysis.lows_confirmed_by,
        analysis.highs_confirmed_by,
    ):
        with pytest.raises(IndexError, match="candle_index"):
            query(invalid_index)


def test_consulta_temporal_de_serie_vazia_aceita_somente_menos_um() -> None:
    analysis = analyze_structure(())

    snapshot = analysis.snapshot_at(-1)
    assert snapshot.candle_index == -1
    assert snapshot.lows == ()
    assert snapshot.highs == ()

    with pytest.raises(IndexError, match="candle_index"):
        analysis.snapshot_at(0)


def _assert_prefix_consistency(
    candles: tuple[Candle, ...],
    pivots_of,
    snapshot_of,
) -> None:
    full = analyze_structure(candles)
    all_pivots = pivots_of(full)
    assert len(all_pivots) >= 3

    for last_closed_index in range(-1, len(candles)):
        expected = tuple(
            pivot
            for pivot in all_pivots
            if pivot.confirmation_index <= last_closed_index
        )
        prefix = analyze_structure(candles[: last_closed_index + 1])

        assert pivots_of(prefix) == expected
        assert snapshot_of(full, last_closed_index) == expected


def test_prefixo_dos_dados_nao_antecipa_pivos() -> None:
    low_series = _series_from_lows(
        [13.0, 12.0, 10.0, 12.0, 13.0, 11.5, 9.0, 11.0, 12.0, 10.5, 9.5, 11.0, 11.5]
    )
    high_series = _series_from_highs(
        [11.0, 12.0, 14.0, 12.0, 11.0, 13.5, 15.0, 13.0, 12.0, 14.0, 14.5, 13.0, 12.5]
    )

    _assert_prefix_consistency(
        low_series,
        lambda analysis: _snapshot(analysis).lows,
        lambda analysis, index: analysis.snapshot_at(index).lows,
    )
    _assert_prefix_consistency(
        high_series,
        lambda analysis: _snapshot(analysis).highs,
        lambda analysis, index: analysis.snapshot_at(index).highs,
    )


def test_rejeita_serie_fora_de_ordem_cronologica() -> None:
    candles = list(_series_from_lows([12.0, 11.0, 10.0, 11.5, 12.5]))
    out_of_order = [candles[0], candles[2], candles[1], candles[3], candles[4]]

    with pytest.raises(InvalidDataError, match="ordem cronológica"):
        analyze_structure(out_of_order)


def test_rejeita_timestamps_duplicados() -> None:
    duplicate = [
        _candle(0, 12.0, 13.0),
        _candle(0, 11.0, 12.0),
        _candle(2, 10.0, 11.0),
        _candle(3, 11.5, 12.5),
        _candle(4, 12.5, 13.5),
    ]

    with pytest.raises(InvalidDataError, match="ordem cronológica"):
        analyze_structure(duplicate)


def test_rejeita_timestamps_nao_comparaveis() -> None:
    aware = _candle(0, 12.0, 13.0)
    naive = Candle(
        timestamp=datetime(2026, 11, 9, 11, 0),
        open=11.0,
        high=12.5,
        low=10.5,
        close=11.0,
    )

    with pytest.raises(InvalidDataError, match="comparáveis"):
        analyze_structure([aware, naive])


@pytest.mark.parametrize(
    ("ohlc", "expected_match"),
    [
        # low maior que high
        ((12.0, 11.0, 13.0, 12.0), "high"),
        # open maior que high
        ((14.0, 13.0, 10.0, 12.0), "high"),
        # close menor que low
        ((12.0, 13.0, 10.0, 9.0), "low"),
    ],
)
def test_rejeita_ohlc_inconsistente(
    ohlc: tuple[float, float, float, float], expected_match: str
) -> None:
    open_, high, low, close = ohlc

    with pytest.raises(InvalidDataError, match=expected_match):
        Candle(_BASE, open_, high, low, close)


@pytest.mark.parametrize("value", [float("nan"), float("inf"), float("-inf")])
def test_rejeita_preco_nao_finito(value: float) -> None:
    with pytest.raises(InvalidDataError, match="finito"):
        Candle(_BASE, open=10.0, high=11.0, low=9.0, close=value)


def test_rejeita_preco_booleano() -> None:
    with pytest.raises(InvalidDataError, match="int ou float"):
        Candle(
            timestamp=_BASE,
            open=True,
            high=13.0,
            low=10.0,
            close=12.0,
        )


def test_rejeita_item_que_nao_e_candle() -> None:
    with pytest.raises(TypeError, match="somente Candle"):
        analyze_structure([1, 2, 3, 4, 5])  # type: ignore[arg-type]


def test_aceita_gerador_finito_de_candles() -> None:
    candles = _series_from_lows([12.0, 11.0, 10.0, 11.5, 12.5])
    consumed: list[Candle] = []

    def generate():
        for candle in candles:
            consumed.append(candle)
            yield candle

    analysis = analyze_structure(generate())

    # O iterável foi consumido uma única vez e materializado em tupla imutável.
    assert consumed == list(candles)
    assert isinstance(analysis.candles, tuple)
    assert analysis.candles == candles

    # A identificação e a confirmação do pivô permanecem corretas.
    snapshot = _snapshot(analysis)
    assert len(snapshot.lows) == 1
    pivot = snapshot.lows[0]
    assert pivot.index == 2
    assert pivot.price == 10.0
    assert pivot.confirmation_index == 4
    assert pivot.confirmation_candle_timestamp == _BASE + timedelta(hours=4)


def test_rejeita_entrada_que_nao_e_iteravel() -> None:
    with pytest.raises(TypeError, match="iterável"):
        analyze_structure(42)  # type: ignore[arg-type]
