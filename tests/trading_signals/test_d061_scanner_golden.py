"""Paridade ponta a ponta do scanner JavaScript com scan_last_closed Python."""
from __future__ import annotations

import json
from datetime import datetime
from pathlib import Path
from zoneinfo import ZoneInfo

from trading_signals.engine.backtest import scan_last_closed
from trading_signals.shared.market_data import MarketBar, MarketTimeframe, PriceAdjustment

FIXTURE = Path(__file__).parents[1] / "fixtures" / "sinais_d061_scanner_golden.json"
BRT = ZoneInfo("America/Sao_Paulo")
SOURCE = "profit-pro-windows-csv-v1"


def _bar(row: dict[str, object], timeframe: MarketTimeframe) -> MarketBar:
    return MarketBar(
        symbol="TEST3",
        timeframe=timeframe,
        start_at=datetime.fromtimestamp(int(row["startAt"]) / 1000, BRT),
        end_at=datetime.fromtimestamp(int(row["endAt"]) / 1000, BRT),
        session_date=datetime.fromisoformat(str(row["sessionDate"])).date(),
        open=float(row["open"]),
        high=float(row["high"]),
        low=float(row["low"]),
        close=float(row["close"]),
        financial_volume_brl=None,
        quantity_volume_shares=None,
        source_id=SOURCE,
        price_adjustment=PriceAdjustment.RAW,
        is_complete=True,
    )


def _expected(contexts: tuple[object, ...]) -> list[dict[str, object]]:
    output = []
    for context in contexts:
        trigger = context.trigger
        stop = trigger.higher_low_price - 0.5 * context.atr
        output.append(
            {
                "index": context.index,
                "setup": trigger.setup.value,
                "level": trigger.level,
                "triggerClose": trigger.trigger_close,
                "confirmedIndex": trigger.confirmed_index,
                "higherLowIndex": trigger.higher_low_index,
                "higherLowPrice": trigger.higher_low_price,
                "referencePrice": context.bar.close,
                "atr14": context.atr,
                "stopPrice": stop,
                "riskPerShare": context.bar.close - stop,
                "d1FilterState": context.d1_state.value,
            }
        )
    return output


def test_scanner_golden_matches_python_reference() -> None:
    payload = json.loads(FIXTURE.read_text(encoding="utf-8"))
    daily = tuple(_bar(row, MarketTimeframe.D1) for row in payload["dailyBars"])
    assert len(payload["scenarios"]) == 3

    for scenario in payload["scenarios"]:
        hourly = tuple(_bar(row, MarketTimeframe.H1) for row in scenario["h1Bars"])
        result = scan_last_closed("TEST3", hourly, daily)
        assert _expected(result) == scenario["expected"], scenario["name"]

        last = hourly[-1]
        next_start = last.start_at + (last.end_at - last.start_at)
        following = MarketBar(
            symbol=last.symbol,
            timeframe=last.timeframe,
            start_at=next_start,
            end_at=next_start + (last.end_at - last.start_at),
            session_date=last.session_date,
            open=last.close - 1.75,
            high=last.close - 1.5,
            low=last.close - 2.5,
            close=last.close - 2.0,
            financial_volume_brl=None,
            quantity_volume_shares=None,
            source_id=SOURCE,
            price_adjustment=PriceAdjustment.RAW,
            is_complete=True,
        )
        assert scan_last_closed("TEST3", (*hourly, following), daily) == ()
