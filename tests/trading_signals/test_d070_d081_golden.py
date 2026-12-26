"""Paridade D-070/D-081 entre o motor Python de referência e o fixture compartilhado."""
from __future__ import annotations

import json
from dataclasses import asdict
from datetime import datetime
from pathlib import Path
from zoneinfo import ZoneInfo

from trading_signals.engine.backtest import scan_last_closed
from trading_signals.engine.snapshot import build_draft_with_snapshot
from trading_signals.risk.sizing import build_risk_decision
from trading_signals.shared.market_data import MarketBar, MarketTimeframe, PriceAdjustment

FIXTURE = Path(__file__).parents[1] / "fixtures" / "sinais_d070_d081_golden.json"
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


def _ms(value: datetime) -> int:
    return int(value.timestamp() * 1000)


def _draft_payload(draft: object) -> dict[str, object]:
    return {
        "signalId": draft.signal_id,
        "asset": draft.asset,
        "setup": draft.setup.value,
        "timeframe": draft.timeframe.value,
        "confirmationStartAt": _ms(draft.confirmation_start_at),
        "confirmationEndAt": _ms(draft.confirmation_end_at),
        "d1FilterState": draft.d1_filter_state.value,
        "referencePrice": draft.reference_price,
        "stopPrice": draft.stop_price,
        "riskPerShare": draft.risk_per_share,
        "budget": draft.budget,
        "quantity": draft.quantity,
        "grossValue": draft.gross_value,
        "unusedBalance": draft.unused_balance,
        "stopGainPrice": draft.stop_gain_price,
        "stopLossPercent": draft.stop_loss_percent,
        "stopGainPercent": draft.stop_gain_percent,
        "lossAmount": draft.loss_amount,
        "gainAmount": draft.gain_amount,
        "executable": draft.executable,
        "qualityLabel": draft.quality_label,
        "criteria": [list(item) for item in draft.criteria],
        "unavailable": [asdict(item) for item in draft.unavailable],
        "snapshot": json.loads(draft.snapshot.to_json()) if draft.snapshot else None,
    }


def _assert_approx(actual: object, expected: object, path: str = "root") -> None:
    if isinstance(expected, float):
        assert isinstance(actual, (int, float)), path
        assert abs(float(actual) - expected) <= 1e-10 * max(1.0, abs(expected)), path
    elif isinstance(expected, dict):
        assert isinstance(actual, dict), path
        assert actual.keys() == expected.keys(), path
        for key, value in expected.items():
            _assert_approx(actual[key], value, f"{path}.{key}")
    elif isinstance(expected, list):
        assert isinstance(actual, list) and len(actual) == len(expected), path
        for index, value in enumerate(expected):
            _assert_approx(actual[index], value, f"{path}[{index}]")
    else:
        assert actual == expected, path


def test_sizing_golden_reproduces_python_d070_reference() -> None:
    payload = json.loads(FIXTURE.read_text(encoding="utf-8"))
    cases = payload["sizingCases"]
    inputs = {
        "base": (9.0, 2.0, 10.5, 1000.0),
        "rounded": (20.0, 1.8, 30.004, 1000.0),
        "notExecutable": (9.0, 2.0, 1200.0, 1000.0),
        "customBudget": (9.0, 2.0, 10.5, 250.0),
    }
    for name, (higher_low, atr, entry, budget) in inputs.items():
        decision = build_risk_decision(
            higher_low_price=higher_low,
            atr14=atr,
            reference_price=entry,
            purchase_budget=budget,
        )
        actual = asdict(decision)
        actual["unavailable"] = list(actual["unavailable"])
        _assert_approx(actual, cases[name], name)


def test_signal_draft_and_snapshot_golden_reproduce_python_d070_d081() -> None:
    payload = json.loads(FIXTURE.read_text(encoding="utf-8"))
    assert len(payload["signals"]) == 3

    for scenario in payload["signals"]:
        d1 = tuple(_bar(row, MarketTimeframe.D1) for row in scenario["dailyBars"])
        h1 = tuple(_bar(row, MarketTimeframe.H1) for row in scenario["h1Bars"])
        contexts = scan_last_closed("TEST3", h1, d1)
        assert len(contexts) == 1, scenario["name"]
        context = contexts[0]
        draft = build_draft_with_snapshot(
            asset="TEST3",
            h1_bars=h1,
            d1_bars=d1,
            index=context.index,
            trigger=context.trigger,
            filter_state=context.d1_state,
        )
        _assert_approx(_draft_payload(draft), scenario["expected"], scenario["name"])
