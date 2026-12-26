"""Testes do contrato do sinal (D-060 §9)."""

from __future__ import annotations

from datetime import date, datetime, timedelta, timezone

import pytest

from trading_signals.engine import (
    Candle,
    D1FilterState,
    detect_breakout_triggers,
    InvalidDataError,
    MarketBar,
    MarketTimeframe,
    PriceAdjustment,
    SetupKind,
    SignalDraft,
    UnavailableField,
    analyze_structure,
    build_signal_draft,
    detect_pullback_triggers,
)

_BASE = datetime(2026, 11, 9, 10, 0, tzinfo=timezone.utc)
_LOWS = [8, 8, 7, 9, 10, 10, 10, 9, 10, 10, 11, 12, 12, 12]
_HIGHS = [12, 13, 14, 16, 20, 18, 12, 11, 15, 13, 12, 16, 17, 17]


def _bar(**overrides) -> MarketBar:
    values = dict(
        symbol="PETR4",
        timeframe=MarketTimeframe.H1,
        start_at=_BASE + timedelta(hours=11),
        end_at=_BASE + timedelta(hours=12),
        session_date=date(2026, 11, 9),
        open=13.5,
        high=16.0,
        low=12.0,
        close=15.5,
        financial_volume_brl=1_000_000.0,
        quantity_volume_shares=10_000,
        source_id="teste",
        price_adjustment=PriceAdjustment.ADJUSTED,
        is_complete=True,
    )
    values.update(overrides)
    return MarketBar(**values)


def _trigger():
    candles = tuple(
        Candle(
            timestamp=_BASE + timedelta(hours=index),
            open=(low + high) / 2,
            high=high,
            low=low,
            close=15.5 if index == 11 else (low + high) / 2,
        )
        for index, (low, high) in enumerate(zip(_LOWS, _HIGHS, strict=True))
    )
    return detect_pullback_triggers(candles, analyze_structure(candles))[0]


def _draft(**overrides) -> SignalDraft:
    values = dict(
        asset=" petr4 ",
        bar=_bar(),
        trigger=_trigger(),
        d1_filter_state=D1FilterState.APROVADO,
        reference_price=10.5,
        atr14=2.0,
    )
    values.update(overrides)
    return build_signal_draft(**values)


def test_signal_draft_fills_the_available_contract_fields() -> None:
    draft = _draft()

    assert draft.asset == "PETR4"
    assert draft.setup is SetupKind.PULLBACK
    assert draft.timeframe is MarketTimeframe.H1
    assert draft.d1_filter_state is D1FilterState.APROVADO
    assert draft.stop_price == 8.0
    assert draft.risk_per_share == pytest.approx(2.5)
    assert draft.signal_id == "PETR4-pullback-20261109T210000Z"
    assert draft.confirmation_end_at == _BASE + timedelta(hours=12)


def test_signal_draft_marks_unavailable_fields_with_reasons() -> None:
    fields = {item.field: item.reason for item in _draft().unavailable}

    assert "MPQS" in fields["quality"]
    assert "Custos" in fields["costs_per_share"]
    assert "Slippage" in fields["slippage_per_share"]
    # Alvo, quantidade e valores agora são calculados pela D-070.
    assert "risk_target" not in fields
    assert "quantity" not in fields
    assert len(fields) == 3


def test_signal_id_is_stable_and_depends_on_candle_and_setup() -> None:
    first = _draft()
    second = _draft()
    other_bar = _bar(start_at=_BASE + timedelta(hours=12), end_at=_BASE + timedelta(hours=13))

    assert first.signal_id == second.signal_id
    assert _draft(bar=other_bar).signal_id != first.signal_id


def test_signal_draft_rejects_reference_not_above_stop() -> None:
    with pytest.raises(InvalidDataError):
        _draft(reference_price=8.0)


def test_signal_draft_requires_approved_d1() -> None:
    with pytest.raises(InvalidDataError):
        _draft(d1_filter_state=D1FilterState.INDISPONIVEL)


def test_signal_draft_rejects_unknown_price_adjustment() -> None:
    with pytest.raises(InvalidDataError):
        _draft(bar=_bar(price_adjustment=PriceAdjustment.UNKNOWN))


def test_signal_id_changes_with_the_setup() -> None:
    highs = [12, 13, 14, 16, 20, 18, 17, 16, 15, 14, 12, 21, 17, 17]
    candles = tuple(
        Candle(
            timestamp=_BASE + timedelta(hours=index),
            open=(low + high) / 2,
            high=high,
            low=low,
            close=20.5 if index == 11 else (low + high) / 2,
        )
        for index, (low, high) in enumerate(zip(_LOWS, highs, strict=True))
    )
    breakout = detect_breakout_triggers(candles)[0]

    draft = _draft(trigger=breakout, reference_price=21.5)

    assert draft.signal_id == "PETR4-breakout-20261109T210000Z"
    assert draft.signal_id != _draft().signal_id


def test_signal_draft_rejects_asset_different_from_the_candle() -> None:
    with pytest.raises(InvalidDataError):
        _draft(asset="VALE3")


def test_signal_draft_rejects_duplicate_unavailable_field() -> None:
    extra = UnavailableField("quality", "duplicado")

    with pytest.raises(InvalidDataError):
        _draft(unavailable=[extra])


def test_signal_draft_rejects_non_h1_bar() -> None:
    with pytest.raises(InvalidDataError):
        _draft(bar=_bar(timeframe=MarketTimeframe.D1))


def test_signal_draft_rejects_empty_asset() -> None:
    with pytest.raises(InvalidDataError):
        _draft(asset="   ")


def test_signal_draft_propagates_invalid_atr() -> None:
    with pytest.raises(ValueError):
        _draft(atr14=0)


def test_signal_draft_appends_extra_unavailable_fields() -> None:
    extra = UnavailableField("volume_context", "baseline sem limiar aprovado")

    draft = _draft(unavailable=[extra])

    assert draft.unavailable[-1] is extra


def test_signal_draft_rejects_invalid_unavailable_entries() -> None:
    with pytest.raises(TypeError):
        _draft(unavailable=["quality"])


def test_signal_draft_rejects_repeated_extra_unavailable_fields() -> None:
    first = UnavailableField("volume_context", "motivo")
    second = UnavailableField("volume_context", "outro motivo")

    with pytest.raises(InvalidDataError):
        _draft(unavailable=[first, second])


# --- D-070: orçamento fixo, quantidade inteira e alvo +1R ------------------


def test_draft_uses_the_fixed_purchase_budget() -> None:
    draft = _draft()

    assert draft.budget == 1000.0
    assert draft.executable is True
    # 1000 / 10,50 = 95,23 -> 95 ações.
    assert draft.quantity == 95
    assert draft.gross_value == pytest.approx(997.5)
    assert draft.unused_balance == pytest.approx(2.5)


def test_draft_stop_gain_is_one_r_above_the_entry() -> None:
    draft = _draft()

    assert draft.risk_per_share == pytest.approx(2.5)
    assert draft.stop_gain_price == pytest.approx(13.0)
    assert draft.stop_loss_percent == pytest.approx(-23.809523, rel=1e-5)
    assert draft.stop_gain_percent == pytest.approx(23.809523, rel=1e-5)
    assert draft.loss_amount == pytest.approx(237.5)
    assert draft.gain_amount == pytest.approx(237.5)


def test_draft_percentages_use_the_rounded_prices() -> None:
    draft = _draft(reference_price=30.004, atr14=1.8, trigger=_trigger())

    # Preço exibido é arredondado ao centavo; o percentual sai dele.
    assert draft.reference_price == 30.0
    assert draft.stop_price == round(draft.stop_price, 2)
    assert draft.stop_loss_percent == pytest.approx(
        (draft.stop_price - draft.reference_price) / draft.reference_price * 100
    )


def test_draft_is_not_executable_when_one_share_does_not_fit() -> None:
    draft = _draft(reference_price=1200.0)

    assert draft.executable is False
    assert draft.quantity is None
    assert draft.gross_value is None
    fields = {item.field for item in draft.unavailable}
    assert "quantity" in fields
