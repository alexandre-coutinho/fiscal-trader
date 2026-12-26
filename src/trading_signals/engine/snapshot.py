"""Retrato dos quatro componentes usados no sinal (D-081).

A missão aprovada em 19/11/2026 pede que a mensagem do Telegram explique por
que o sinal apareceu, usando **somente** dados disponíveis na confirmação.

Este módulo monta esse retrato a partir do prefixo já fechado das séries:
nada é recalculado com candles posteriores, nada é atualizado depois e cada
campo guarda a origem e a referência temporal. O retrato é determinístico —
as mesmas entradas produzem o mesmo objeto — e pode ser serializado para
reproduzir a explicação enviada.

Nenhum componente vira pontuação: os valores são brutos e a classificação de
qualidade continua pendente de calibração (D-069).
"""

from __future__ import annotations

import json
from collections.abc import Sequence
from dataclasses import asdict, dataclass
from datetime import date, datetime, timezone

from .errors import InvalidDataError
from .indicators import (
    D1FilterState,
    atr14_h1,
    ema_d1,
    eligible_d1_bars,
    rsi14_h1,
    stochastic_slow_h1,
)
from .market_data import MarketBar, MarketTimeframe
from .setups import SetupKind, SetupTrigger

SNAPSHOT_VERSION = "d081-v1"
"""Versão do esquema do retrato."""

RSI_OVERSOLD = 30.0
STOCHASTIC_OVERSOLD = 20.0

_SETUP_NAMES = {
    SetupKind.PULLBACK: "Pullback",
    SetupKind.BREAKOUT: "Rompimento Direto",
    SetupKind.BREAKOUT_RETEST: "Rompimento com Reteste",
}

_SETUP_CONDITIONS = {
    SetupKind.PULLBACK: (
        "HL confirmado 2+2, LH confirmado anterior e fechamento H1 acima da "
        "máxima do LH"
    ),
    SetupKind.BREAKOUT: (
        "resistência por pivô de topo 2+2, HL posterior confirmado e "
        "fechamento H1 acima da resistência, sem reteste"
    ),
    SetupKind.BREAKOUT_RETEST: (
        "rompimento fechado acima da resistência, reteste com fechamento "
        "acima e HL posterior confirmado"
    ),
}


@dataclass(frozen=True, slots=True)
class D1View:
    """Alinhamento D1 observado na confirmação."""

    session: date | None
    close: float | None
    ema9: float | None
    ema21: float | None
    ema50: float | None
    ema9_slope: float | None
    filter_state: str


@dataclass(frozen=True, slots=True)
class RsiStochasticView:
    """Sobrevenda como fator único (D-030)."""

    rsi14: float | None
    stochastic_k_slow: float | None
    stochastic_d: float | None
    oversold_factor: bool | None
    reason: str | None


@dataclass(frozen=True, slots=True)
class SetupView:
    """Modalidade do gatilho e condições confirmadas."""

    kind: str
    conditions: str


@dataclass(frozen=True, slots=True)
class StructureView:
    """Dados estruturais que sustentaram o gatilho."""

    level: float
    trigger_close: float
    higher_low_price: float
    atr14: float
    confirmed_at: date | None
    higher_low_at: date | None
    condition: str


@dataclass(frozen=True, slots=True)
class SignalSnapshot:
    """Retrato imutável dos quatro componentes."""

    asset: str
    signal_id: str
    captured_at: datetime
    version: str
    source_id: str
    price_adjustment: str
    d1: D1View
    rsi_stochastic: RsiStochasticView
    setup: SetupView
    structure: StructureView

    def to_json(self) -> str:
        """Serializa o retrato para reprodução posterior."""
        payload = asdict(self)
        payload["captured_at"] = self.captured_at.astimezone(timezone.utc).isoformat()
        payload["d1"]["session"] = (
            self.d1.session.isoformat() if self.d1.session else None
        )
        payload["structure"]["confirmed_at"] = (
            self.structure.confirmed_at.isoformat()
            if self.structure.confirmed_at
            else None
        )
        payload["structure"]["higher_low_at"] = (
            self.structure.higher_low_at.isoformat()
            if self.structure.higher_low_at
            else None
        )
        return json.dumps(payload, ensure_ascii=False, sort_keys=True)


def capture_snapshot(
    *,
    asset: str,
    signal_id: str,
    h1_bars: Sequence[MarketBar],
    d1_bars: Sequence[MarketBar],
    index: int,
    trigger: SetupTrigger,
    filter_state: D1FilterState,
) -> SignalSnapshot:
    """Congela os quatro componentes no candle ``index``.

    O cálculo usa apenas ``h1_bars[: index + 1]`` e as barras D1 anteriores à
    sessão da confirmação. Acrescentar candles posteriores à série não muda o
    resultado, o que é coberto por teste.

    Raises:
        InvalidDataError: Se o índice estiver fora da série, se o candle não
            for H1 ou se o ativo não coincidir com o símbolo.
    """
    h1 = tuple(h1_bars)
    if not 0 <= index < len(h1):
        raise InvalidDataError("index fora da série H1.")
    bar = h1[index]
    if bar.timeframe is not MarketTimeframe.H1:
        raise InvalidDataError("O candle de confirmação deve ser H1.")
    if bar.symbol.strip().upper() != asset.strip().upper():
        raise InvalidDataError("asset deve corresponder ao símbolo do candle.")

    prefix = h1[: index + 1]
    d1 = tuple(
        item
        for item in d1_bars
        if item.session_date < bar.session_date and item.is_complete
    )

    d1_eligible = eligible_d1_bars(d1, bar)
    d1_index = d1_eligible[-1][0] if d1_eligible else None
    ema9 = ema_d1(d1, 9) if d1 else ()
    ema21 = ema_d1(d1, 21) if d1 else ()
    ema50 = ema_d1(d1, 50) if d1 else ()
    slope = (
        ema9[d1_index] - ema9[d1_index - 1]
        if d1_index is not None
        and d1_index > 0
        and ema9[d1_index] is not None
        and ema9[d1_index - 1] is not None
        else None
    )
    d1_view = D1View(
        session=d1[d1_index].session_date if d1_index is not None else None,
        close=d1[d1_index].close if d1_index is not None else None,
        ema9=ema9[d1_index] if d1_index is not None else None,
        ema21=ema21[d1_index] if d1_index is not None else None,
        ema50=ema50[d1_index] if d1_index is not None else None,
        ema9_slope=slope,
        filter_state=filter_state.value if hasattr(filter_state, "value") else str(filter_state),
    )

    rsi = rsi14_h1(prefix)[-1]
    _, slow_k, slow_d = stochastic_slow_h1(prefix)
    k_value = slow_k[-1]
    d_value = slow_d[-1]
    if rsi is None or k_value is None:
        reason = "Indicador sem aquecimento suficiente no candle de confirmação."
        oversold: bool | None = None
    else:
        reason = None
        oversold = rsi < RSI_OVERSOLD and k_value < STOCHASTIC_OVERSOLD
    rsi_view = RsiStochasticView(
        rsi14=rsi,
        stochastic_k_slow=k_value,
        stochastic_d=d_value,
        oversold_factor=oversold,
        reason=reason,
    )

    confirmed_at = (
        h1[trigger.confirmed_index].session_date
        if 0 <= trigger.confirmed_index < len(h1)
        else None
    )
    higher_low_at = (
        h1[trigger.higher_low_index].session_date
        if 0 <= trigger.higher_low_index < len(h1)
        else None
    )
    structure = StructureView(
        level=trigger.level,
        trigger_close=trigger.trigger_close,
        higher_low_price=trigger.higher_low_price,
        atr14=atr14_h1(prefix)[-1] or 0.0,
        confirmed_at=confirmed_at,
        higher_low_at=higher_low_at,
        condition=_SETUP_CONDITIONS[trigger.setup],
    )

    return SignalSnapshot(
        asset=asset.strip().upper(),
        signal_id=signal_id,
        captured_at=bar.end_at.astimezone(timezone.utc),
        version=SNAPSHOT_VERSION,
        source_id=bar.source_id,
        price_adjustment=bar.price_adjustment.value,
        d1=d1_view,
        rsi_stochastic=rsi_view,
        setup=SetupView(
            kind=_SETUP_NAMES[trigger.setup],
            conditions=_SETUP_CONDITIONS[trigger.setup],
        ),
        structure=structure,
    )


def build_draft_with_snapshot(
    *,
    asset: str,
    h1_bars: Sequence[MarketBar],
    d1_bars: Sequence[MarketBar],
    index: int,
    trigger: SetupTrigger,
    filter_state: D1FilterState,
    purchase_budget: float | None = None,
):
    """Monta o rascunho do sinal já com o retrato dos quatro componentes.

    O preço de referência é o fechamento do candle de confirmação e o ATR é o
    do mesmo candle — ambos usados no retrato, sem consultar candles
    posteriores.
    """
    from .signals import DEFAULT_PURCHASE_BUDGET, build_signal_draft

    bar = tuple(h1_bars)[index]
    signal_id = f"{asset.strip().upper()}-{trigger.setup.value}-" + bar.start_at.astimezone(
        timezone.utc
    ).strftime("%Y%m%dT%H%M%SZ")
    snapshot = capture_snapshot(
        asset=asset,
        signal_id=signal_id,
        h1_bars=h1_bars,
        d1_bars=d1_bars,
        index=index,
        trigger=trigger,
        filter_state=filter_state,
    )
    return build_signal_draft(
        asset=asset,
        bar=bar,
        trigger=trigger,
        d1_filter_state=filter_state,
        reference_price=bar.close,
        atr14=snapshot.structure.atr14,
        purchase_budget=(
            DEFAULT_PURCHASE_BUDGET if purchase_budget is None else purchase_budget
        ),
        snapshot=snapshot,
    )
