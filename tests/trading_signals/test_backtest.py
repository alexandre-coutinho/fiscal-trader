"""Testes do harness de backtest exploratório (D-068)."""

from __future__ import annotations

from datetime import date, datetime, timedelta, timezone

import pytest

from trading_signals.engine import (
    BacktestEntry,
    InvalidDataError,
    MarketBar,
    MarketTimeframe,
    PriceAdjustment,
    SetupKind,
    run_backtest,
    summarize,
)
from trading_signals.engine.backtest import (
    ENTRY_COLUMNS,
    _unique_triggers,
    SUMMARY_COLUMNS,
    write_entries_csv,
    write_summary_csv,
)

_BASE = datetime(2026, 11, 9, 13, 0, tzinfo=timezone.utc)
_LOWS = [8, 8, 7, 9, 10, 10, 10, 9, 10, 10, 11, 12, 12, 12]
_HIGHS = [12, 13, 14, 16, 20, 18, 12, 11, 15, 13, 12, 16, 17, 17]


def _h1(index: int, low: float, high: float, close: float | None = None) -> MarketBar:
    start = _BASE + timedelta(hours=index)
    return MarketBar(
        symbol="PETR4",
        timeframe=MarketTimeframe.H1,
        start_at=start,
        end_at=start + timedelta(hours=1),
        session_date=start.date(),
        open=(low + high) / 2,
        high=high,
        low=low,
        close=(low + high) / 2 if close is None else close,
        financial_volume_brl=None,
        quantity_volume_shares=None,
        source_id="fixture",
        price_adjustment=PriceAdjustment.ADJUSTED,
        is_complete=True,
    )


def _h1_series() -> tuple[MarketBar, ...]:
    # 20 candles de aquecimento para o ATR(14) existir antes do gatilho; depois
    # a série que produz o gatilho de pullback.
    pattern = (
        [(14.0, 15.0)] * 20
        + list(zip(_LOWS, _HIGHS, strict=True))
        + [(14.0, 15.0)] * 25  # cauda suficiente para a janela completa
    )
    bars = []
    for index, (low, high) in enumerate(pattern):
        # O candle de gatilho fecha acima do LH, como no fixture original.
        close = 15.5 if index == 31 else None
        bars.append(_h1(index, low, high, close))
    return tuple(bars)


def _d1_series(rising: bool = True) -> tuple[MarketBar, ...]:
    bars = []
    for index in range(60):
        day = date(2026, 8, 1) + timedelta(days=index)
        start = datetime(day.year, day.month, day.day, 3, tzinfo=timezone.utc)
        close = (10.0 + index * 0.5) if rising else (40.0 - index * 0.5)
        bars.append(
            MarketBar(
                symbol="PETR4",
                timeframe=MarketTimeframe.D1,
                start_at=start,
                end_at=start + timedelta(days=1),
                session_date=day,
                open=close - 0.1,
                high=close + 0.5,
                low=close - 0.5,
                close=close,
                financial_volume_brl=None,
                quantity_volume_shares=None,
                source_id="fixture",
                price_adjustment=PriceAdjustment.ADJUSTED,
                is_complete=True,
            )
        )
    return tuple(bars)


def _entry(**overrides) -> BacktestEntry:
    values = dict(
        signal_id="PETR4-pullback-20261109T230000Z",
        setup=SetupKind.PULLBACK,
        trigger_start_at=_BASE,
        entry_price=10.0,
        stop_price=9.0,
        risk_per_share=1.0,
        horizon_bars=5,
        stopped=False,
        exit_price=12.0,
        r_multiple=2.0,
        max_favorable_r=2.5,
        max_adverse_r=-0.5,
    )
    values.update(overrides)
    return BacktestEntry(**values)


def test_backtest_without_history_returns_an_empty_report() -> None:
    report = run_backtest("PETR4", (), _d1_series())

    assert report.entries == ()
    assert report.triggers == 0
    assert report.approved == 0


def test_backtest_requires_a_positive_horizon() -> None:
    with pytest.raises(ValueError, match="horizon"):
        run_backtest("PETR4", (), _d1_series(), horizon=0)


def test_backtest_rejects_non_market_bars() -> None:
    with pytest.raises(TypeError):
        run_backtest("PETR4", (object(),), _d1_series())


def test_summarize_handles_an_empty_report() -> None:
    report = run_backtest("PETR4", (), _d1_series())

    assert summarize(report) == {
        "entries": 0,
        "stopped": 0,
        "approved": 0,
        "triggers": 0,
        "truncated": 0,
    }


def test_summarize_computes_stop_rate_and_central_tendency() -> None:
    report = run_backtest("PETR4", (), _d1_series())
    report = type(report)(
        symbol="PETR4",
        bars=10,
        d1_bars=60,
        horizon=5,
        triggers=3,
        approved=2,
        skipped=0,
        truncated=1,
        entries=(
            _entry(r_multiple=2.0, stopped=False),
            _entry(r_multiple=-1.0, stopped=True),
        ),
    )

    summary = summarize(report)

    assert summary["stop_rate"] == 0.5
    assert summary["mean_r"] == 0.5
    assert summary["median_r"] == 0.5
    assert summary["mean_mfe_r"] == 2.5
    assert summary["mean_mae_r"] == -0.5


def test_backtest_finds_a_trigger_only_when_d1_approves() -> None:
    h1 = _h1_series()

    approved = run_backtest("PETR4", h1, _d1_series(rising=True))
    rejected = run_backtest("PETR4", h1, _d1_series(rising=False))

    # O mesmo histórico H1 gera gatilhos nos dois casos; o portão D1 é que
    # decide se algum vira entrada.
    assert approved.triggers > 0
    assert approved.triggers == rejected.triggers
    assert approved.approved >= 1
    assert rejected.approved == 0
    assert rejected.entries == ()


def test_backtest_entries_never_depend_on_future_candles() -> None:
    h1 = _h1_series()
    d1 = _d1_series(rising=True)

    full = run_backtest("PETR4", h1, d1)
    # Corte que ainda deixa a janela de 20 candles do gatilho inteira.
    prefix = run_backtest("PETR4", h1[:52], d1)

    # O gatilho e o risco não podem depender do futuro: só o desfecho muda,
    # porque no prefixo ainda não há candles para acompanhar.
    def identification(entry):
        return (
            entry.signal_id,
            entry.setup,
            entry.trigger_start_at,
            entry.entry_price,
            entry.stop_price,
        )

    before = [
        identification(entry)
        for entry in full.entries
        if entry.trigger_start_at <= h1[31].start_at
    ]
    assert [identification(entry) for entry in prefix.entries] == before
    assert before


def test_backtest_measures_risk_in_r_multiples() -> None:
    report = run_backtest("PETR4", _h1_series(), _d1_series(rising=True))

    entry = report.entries[0]
    assert entry.risk_per_share == pytest.approx(entry.entry_price - entry.stop_price)
    assert entry.risk_per_share > 0
    assert entry.r_multiple == pytest.approx(
        (entry.exit_price - entry.entry_price) / entry.risk_per_share
    )
    assert entry.signal_id.startswith("PETR4-")


def test_backtest_rejects_an_incomplete_h1_candle() -> None:
    h1 = list(_h1_series())
    h1[5] = MarketBar(
        symbol=h1[5].symbol, timeframe=h1[5].timeframe,
        start_at=h1[5].start_at, end_at=h1[5].end_at,
        session_date=h1[5].session_date, open=h1[5].open, high=h1[5].high,
        low=h1[5].low, close=h1[5].close,
        financial_volume_brl=None, quantity_volume_shares=None,
        source_id=h1[5].source_id,
        price_adjustment=h1[5].price_adjustment, is_complete=False,
    )

    with pytest.raises(InvalidDataError, match="incompleto"):
        run_backtest("PETR4", h1, _d1_series())


def test_backtest_rejects_a_symbol_mismatch() -> None:
    with pytest.raises(InvalidDataError, match="símbolo"):
        run_backtest("VALE3", _h1_series(), _d1_series())


def test_backtest_discards_entries_with_a_truncated_window() -> None:
    # Corte a série logo após o gatilho: a janela de 20 candles não existe.
    report = run_backtest("PETR4", _h1_series()[:34], _d1_series(rising=True))

    assert report.approved >= 1
    assert report.entries == ()
    assert report.truncated >= 1


# --- exportação para comparação entre papéis ------------------------------


def test_write_entries_csv_writes_a_header_and_one_row_per_entry(tmp_path) -> None:
    report = run_backtest("PETR4", _h1_series(), _d1_series(rising=True))

    path = write_entries_csv([report], tmp_path / "entradas.csv")
    lines = path.read_text(encoding="utf-8").splitlines()

    assert lines[0].split(";") == list(ENTRY_COLUMNS)
    assert len(lines) == 1 + len(report.entries)
    first = dict(zip(ENTRY_COLUMNS, lines[1].split(";"), strict=True))
    assert first["symbol"] == "PETR4"
    assert first["setup"] == report.entries[0].setup.value
    assert first["stopped"] in {"sim", "nao"}
    assert first["trigger_utc"].endswith("+00:00")


def test_write_summary_csv_writes_one_row_per_symbol(tmp_path) -> None:
    primeiro = run_backtest("PETR4", _h1_series(), _d1_series(rising=True))
    vazio = run_backtest("VALE3", (), ())

    path = write_summary_csv([primeiro, vazio], tmp_path / "resumo.csv")
    lines = path.read_text(encoding="utf-8").splitlines()

    assert lines[0].split(";") == list(SUMMARY_COLUMNS)
    assert len(lines) == 3
    petr4 = dict(zip(SUMMARY_COLUMNS, lines[1].split(";"), strict=True))
    vale = dict(zip(SUMMARY_COLUMNS, lines[2].split(";"), strict=True))
    assert petr4["symbol"] == "PETR4"
    assert int(petr4["entries"]) == len(primeiro.entries)
    assert petr4["mean_r"] != ""
    # Papel sem histórico não inventa número: a célula fica vazia.
    assert vale["entries"] == "0"
    assert vale["mean_r"] == ""
    assert vale["stop_rate"] == ""


def test_summary_carries_the_period_of_the_series(tmp_path) -> None:
    report = run_backtest("PETR4", _h1_series(), _d1_series(rising=True))

    path = write_summary_csv([report], tmp_path / "resumo.csv")
    lines = path.read_text(encoding="utf-8").splitlines()
    row = dict(zip(SUMMARY_COLUMNS, lines[1].split(";"), strict=True))

    # Duas execuções em períodos diferentes não podem sair indistinguíveis.
    assert row["first_bar_utc"] == report.first_bar_at.isoformat()
    assert row["last_bar_utc"] == report.last_bar_at.isoformat()
    assert row["first_bar_utc"] < row["last_bar_utc"]


def test_summary_leaves_the_period_empty_without_history(tmp_path) -> None:
    report = run_backtest("PETR4", (), ())

    path = write_summary_csv([report], tmp_path / "resumo.csv")
    row = dict(
        zip(SUMMARY_COLUMNS, path.read_text(encoding="utf-8").splitlines()[1].split(";"),
            strict=True)
    )

    assert row["first_bar_utc"] == ""
    assert row["last_bar_utc"] == ""


def test_duplicate_triggers_on_the_same_candle_are_collapsed() -> None:
    h1 = _h1_series()
    report = run_backtest("PETR4", h1, _d1_series(rising=True))
    # Cada entrada é um sinal: ativo + setup + candle não pode repetir.
    keys = [(entry.setup, entry.trigger_start_at) for entry in report.entries]
    assert len(keys) == len(set(keys))
    assert report.approved == len(report.entries) + report.skipped + report.truncated


def test_unique_triggers_keeps_one_per_setup_and_candle() -> None:
    from dataclasses import replace as _replace

    from trading_signals.engine.backtest import _unique_triggers as unique

    h1 = _h1_series()
    trigger = run_backtest("PETR4", h1, _d1_series(rising=True)).entries
    assert trigger  # a série produz pelo menos uma entrada

    candles = tuple(bar.to_candle() for bar in h1[:32])
    from trading_signals.engine import analyze_structure, detect_pullback_triggers

    original = detect_pullback_triggers(candles, analyze_structure(candles))[0]
    other = _replace(original, level=original.level + 0.01, higher_low_price=original.higher_low_price - 0.01)

    assert len(unique([original, other])) == 1


# --- simulação de capital --------------------------------------------------


def test_equity_compounds_risk_on_the_current_balance() -> None:
    from datetime import timezone

    from trading_signals.engine.backtest import simulate_equity_series

    serie = [
        (datetime(2026, 1, 1, tzinfo=timezone.utc), "a", 1.0),
        (datetime(2026, 1, 2, tzinfo=timezone.utc), "b", -1.0),
    ]

    result = simulate_equity_series(serie, capital=1000.0, risk_fraction=0.01)

    # 1000 + 1% de 1000 = 1010; depois -1% de 1010 = 999,90.
    assert result.final_equity == pytest.approx(999.9)
    assert result.total_return == pytest.approx(-0.0001)
    assert result.max_drawdown == pytest.approx(0.01)


def test_equity_orders_entries_chronologically() -> None:
    from datetime import timezone

    from trading_signals.engine.backtest import simulate_equity_series

    serie = [
        (datetime(2026, 1, 2, tzinfo=timezone.utc), "depois", -1.0),
        (datetime(2026, 1, 1, tzinfo=timezone.utc), "antes", 1.0),
    ]

    result = simulate_equity_series(serie, capital=1000.0, risk_fraction=0.01)

    assert [point.signal_id for point in result.points] == ["antes", "depois"]
    assert result.final_equity == pytest.approx(999.9)


def test_equity_requires_a_positive_capital_and_sane_risk() -> None:
    from trading_signals.engine.backtest import simulate_equity_series

    with pytest.raises(ValueError, match="capital"):
        simulate_equity_series([], capital=0.0)
    with pytest.raises(ValueError, match="risk_fraction"):
        simulate_equity_series([], risk_fraction=1.0)


@pytest.mark.skip(reason='HTML backtest report is outside the extracted Sinais core.')
def test_page_shows_the_capital_simulation() -> None:
    from trading_signals.engine.report import build_page

    entry = {
        "signal_id": "PETR4-pullback-20261109T210000Z",
        "symbol": "PETR4",
        "setup": "pullback",
        "trigger_utc": "2026-11-09T21:00:00+00:00",
        "entry_price": "10.0",
        "stop_price": "9.0",
        "risk_per_share": "1.0",
        "horizon_bars": "20",
        "stopped": "nao",
        "exit_price": "12.0",
        "r_multiple": "2.0",
        "max_favorable_r": "2.5",
        "max_adverse_r": "-0.5",
    }
    page = build_page(
        [entry],
        [],
        generated_at=datetime(2026, 11, 18, tzinfo=timezone.utc),
        source_note="teste",
        capital=1000.0,
        risk_fraction=0.01,
    )

    # 1000 + 2R de 1% = 1020, no padrão brasileiro da página.
    assert "R$ 1.020,00" in page
    assert "+2,00%" in page
    assert "R$ 1.000,00" in page
    assert "1,020.00" not in page
