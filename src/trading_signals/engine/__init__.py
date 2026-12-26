"""Pure technical signal engine; operational transports are intentionally excluded."""
from trading_signals.shared.market import Candle
from trading_signals.shared.market_data import MarketBar, MarketSeries, MarketTimeframe, PriceAdjustment
from trading_signals.shared.model import D1FilterState, SetupKind, SetupTrigger
from .backtest import BacktestEntry, BacktestReport, run_backtest, summarize
from .errors import InvalidDataError
from .indicators import (
    FIRST_VALID_INDEX, VOLUME_SLOT_SESSIONS, VolumeSlotComparison, VolumeSlotState,
    atr14_h1, compare_volume_by_slot, eligible_d1_bars, ema_d1,
    evaluate_d1_filter, rsi14_h1, stochastic_slow_h1, validate_d1_h1_coherence,
)
from .market_structure import MarketStructureAnalysis, analyze_market_series
from .setups import (
    ATR_STOP_FACTOR, detect_breakout_retest_triggers, detect_breakout_triggers,
    detect_pullback_triggers, stop_loss_reference,
)
from .signals import SignalDraft, UnavailableField, build_signal_draft
from .structure import (
    Pivot, PivotKind, StructureAnalysis, StructureLabel, StructureSnapshot,
    analyze_structure,
)
__all__ = [
    "Candle", "MarketBar", "MarketSeries", "MarketTimeframe", "PriceAdjustment",
    "D1FilterState", "SetupKind", "SetupTrigger", "BacktestEntry", "BacktestReport",
    "run_backtest", "summarize", "InvalidDataError", "FIRST_VALID_INDEX",
    "VOLUME_SLOT_SESSIONS", "VolumeSlotComparison", "VolumeSlotState", "atr14_h1",
    "compare_volume_by_slot", "eligible_d1_bars", "ema_d1", "evaluate_d1_filter",
    "rsi14_h1", "stochastic_slow_h1", "validate_d1_h1_coherence",
    "MarketStructureAnalysis", "analyze_market_series", "ATR_STOP_FACTOR",
    "detect_breakout_retest_triggers", "detect_breakout_triggers",
    "detect_pullback_triggers", "stop_loss_reference", "SignalDraft",
    "UnavailableField", "build_signal_draft", "Pivot", "PivotKind",
    "StructureAnalysis", "StructureLabel", "StructureSnapshot", "analyze_structure",
]