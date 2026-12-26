"""Confere o fixture de paridade estrutural contra o motor Python de refer?ncia."""
from __future__ import annotations

import json
from datetime import datetime, timedelta, timezone
from pathlib import Path

from trading_signals.engine import (
    Candle,
    detect_breakout_retest_triggers,
    detect_breakout_triggers,
    detect_pullback_triggers,
)

FIXTURE = Path(__file__).parents[1] / "fixtures" / "sinais_d061_structural_golden.json"
BASE = datetime(2026, 11, 9, 10, 0, tzinfo=timezone.utc)


def _actual(candles: list[Candle]) -> dict[str, list[dict[str, object]]]:
    functions = {
        "pullback": detect_pullback_triggers,
        "breakout": detect_breakout_triggers,
        "breakout_retest": detect_breakout_retest_triggers,
    }
    output: dict[str, list[dict[str, object]]] = {}
    for name, function in functions.items():
        output[name] = [
            {
                "setup": trigger.setup.value,
                "level": trigger.level,
                "triggerIndex": trigger.trigger_index,
                "triggerClose": trigger.trigger_close,
                "confirmedIndex": trigger.confirmed_index,
                "higherLowIndex": trigger.higher_low_index,
                "higherLowPrice": trigger.higher_low_price,
            }
            for trigger in function(candles)
        ]
    return output


def test_golden_structural_matches_python_reference() -> None:
    payload = json.loads(FIXTURE.read_text(encoding="utf-8"))
    assert payload["schema"] == 1
    assert len(payload["scenarios"]) == 12

    for scenario in payload["scenarios"]:
        candles = [
            Candle(
                timestamp=BASE + timedelta(hours=index),
                open=row["open"],
                high=row["high"],
                low=row["low"],
                close=row["close"],
            )
            for index, row in enumerate(scenario["candles"])
        ]
        assert _actual(candles) == scenario["expected"], scenario["name"]
