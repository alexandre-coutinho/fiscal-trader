from dataclasses import is_dataclass

from trading_signals.engine.snapshot import SNAPSHOT_VERSION, SignalSnapshot


def test_snapshot_contract_is_available_and_versioned() -> None:
    assert isinstance(SNAPSHOT_VERSION, str)
    assert SNAPSHOT_VERSION
    assert is_dataclass(SignalSnapshot)