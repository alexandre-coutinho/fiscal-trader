"""Contrato do sinal ao operador (D-070, substituindo D-060 §9 parcialmente).

O sinal é instrução ao operador, não ordem. A partir da D-070:

- o valor destinado à compra é fixo, **R$ 1.000,00 por entrada**, qualquer que
  seja a qualidade do sinal;
- a quantidade é o maior inteiro de ações que cabe no orçamento, sem
  ultrapassar o valor bruto;
- o Stop Loss é o da D-032 (mínima do HL − 0,50 × ATR_H1(14));
- o Stop Gain é **+1R**: a mesma distância absoluta do stop acima da entrada;
- percentuais de stop e alvo são calculados sobre os preços já arredondados
  para o centavo, e exibidos com sinal;
- a classificação de qualidade continua pendente de calibração da MPQS
  (D-081) e não altera orçamento, stop nem alvo.

Custos e slippage continuam indisponíveis e são declarados separadamente:
nunca são estimados nem tratados como zero.
"""

from __future__ import annotations

from collections.abc import Iterable, Mapping
from dataclasses import dataclass
from datetime import datetime, timezone

from trading_signals.risk.sizing import (
    DEFAULT_PURCHASE_BUDGET,
    InvalidSizingError,
    UnavailableField,
    build_risk_decision,
    round_price,
)

from .errors import InvalidDataError
from .snapshot import SignalSnapshot
from .indicators import D1FilterState
from .market_data import MarketBar, MarketTimeframe, PriceAdjustment
from .setups import SetupKind, SetupTrigger

# DEFAULT_PURCHASE_BUDGET, UnavailableField e round_price são reexportados de
# risk.sizing para manter a API pública do sinal após a etapa 1 do plano.

QUALITY_PENDING = "PENDENTE DE CALIBRAÇÃO"
"""Rótulo de qualidade enquanto a MPQS não tiver pesos e cortes."""


@dataclass(frozen=True, slots=True)
class SignalDraft:
    """Rascunho imutável de um sinal pronto para envio.

    Attributes:
        signal_id: Identificador único derivado de ativo, setup e candle H1 de
            confirmação; é a base da deduplicação.
        asset: Código do ativo, em maiúsculas.
        setup: Setup estrutural que gerou o sinal.
        timeframe: Timeframe do candle de confirmação (sempre H1).
        confirmation_start_at: Início do candle H1 de confirmação.
        confirmation_end_at: Fim do candle H1 de confirmação.
        d1_filter_state: Estado do filtro direcional D1.
        reference_price: Preço de referência, arredondado ao centavo.
        stop_price: Stop Loss estrutural (D-032), arredondado ao centavo.
        risk_per_share: Distância de risco por ação, a partir dos preços
            exibidos.
        budget: Orçamento bruto de compra por entrada.
        quantity: Maior inteiro de ações que cabe no orçamento; ``None`` quando
            nem uma ação cabe.
        gross_value: Valor bruto da compra, ``quantity × reference_price``.
        unused_balance: Saldo do orçamento não utilizado no arredondamento.
        stop_gain_price: Preço do Stop Gain (+1R), arredondado ao centavo.
        stop_loss_percent: Variação percentual do stop sobre a entrada,
            negativa.
        stop_gain_percent: Variação percentual do alvo sobre a entrada,
            positiva.
        loss_amount: Perda bruta estimada no stop para a quantidade.
        gain_amount: Ganho bruto estimado no alvo para a quantidade.
        executable: Falso quando o orçamento não compra uma ação sequer.
        quality_label: Classificação de qualidade ou o rótulo de pendência.
        criteria: Critérios observados, em pares (rótulo, texto), para a
            mensagem.
        unavailable: Campos sem valor, com o motivo de cada um.
    """

    signal_id: str
    asset: str
    setup: SetupKind
    timeframe: MarketTimeframe
    confirmation_start_at: datetime
    confirmation_end_at: datetime
    d1_filter_state: D1FilterState
    reference_price: float
    stop_price: float
    risk_per_share: float
    budget: float
    quantity: int | None
    gross_value: float | None
    unused_balance: float | None
    stop_gain_price: float | None
    stop_loss_percent: float | None
    stop_gain_percent: float | None
    loss_amount: float | None
    gain_amount: float | None
    executable: bool
    quality_label: str
    criteria: tuple[tuple[str, str], ...]
    unavailable: tuple[UnavailableField, ...]
    snapshot: SignalSnapshot | None = None


def build_signal_draft(
    *,
    asset: str,
    bar: MarketBar,
    trigger: SetupTrigger,
    d1_filter_state: D1FilterState,
    reference_price: float,
    atr14: float,
    purchase_budget: float = DEFAULT_PURCHASE_BUDGET,
    criteria: Mapping[str, str] | None = None,
    unavailable: Iterable[UnavailableField] = (),
    snapshot: SignalSnapshot | None = None,
) -> SignalDraft:
    """Monta o rascunho do sinal para um gatilho confirmado.

    Args:
        asset: Código do ativo; espaços são removidos e o texto sobe para
            maiúsculas.
        bar: Candle H1 de confirmação do gatilho, com preços ajustados.
        trigger: Gatilho estrutural já confirmado.
        d1_filter_state: Estado do filtro direcional D1; o sinal só existe com
            ``APROVADO``.
        reference_price: Preço de referência informado ao sinal.
        atr14: ATR_H1(14) no candle de gatilho.
        purchase_budget: Orçamento bruto de compra por entrada.
        criteria: Critérios observados, para a mensagem.
        unavailable: Campos adicionais a marcar como indisponíveis.
        snapshot: Retrato imutável dos quatro componentes D-081 no instante do sinal.

    Returns:
        :class:`SignalDraft` imutável.

    Raises:
        TypeError: Se um argumento tiver tipo inválido.
        InvalidDataError: Se o ativo for vazio, o candle não for H1, o ajuste
            de preços for desconhecido, o D1 não estiver aprovado ou o preço de
            referência não deixar risco positivo.
        ValueError: Se ``atr14``, ``reference_price`` ou ``purchase_budget``
            não forem finitos e positivos.
    """
    if not isinstance(trigger, SetupTrigger):
        raise TypeError("trigger deve ser SetupTrigger.")
    if not isinstance(bar, MarketBar):
        raise TypeError("bar deve ser MarketBar.")
    if not isinstance(d1_filter_state, D1FilterState):
        raise TypeError("d1_filter_state deve ser D1FilterState.")
    if not isinstance(asset, str):
        raise TypeError("asset deve ser str.")

    normalized_asset = asset.strip().upper()
    if not normalized_asset:
        raise InvalidDataError("asset não pode ser vazio.")

    if bar.symbol.strip().upper() != normalized_asset:
        raise InvalidDataError(
            "asset deve corresponder ao símbolo do candle de confirmação."
        )
    if bar.timeframe is not MarketTimeframe.H1:
        raise InvalidDataError("O candle de confirmação deve ser H1.")
    if bar.price_adjustment is PriceAdjustment.UNKNOWN:
        raise InvalidDataError(
            "Ajuste de preços desconhecido impede emitir o sinal."
        )
    if d1_filter_state is not D1FilterState.APROVADO:
        raise InvalidDataError(
            "O filtro D1 precisa estar aprovado para gerar o sinal."
        )

    # O dimensionamento puro vive em risk.sizing (etapa 1 do plano); o Sinais
    # apenas valida o gatilho e converte a decisão para o contrato do sinal.
    try:
        decision = build_risk_decision(
            higher_low_price=trigger.higher_low_price,
            atr14=atr14,
            reference_price=reference_price,
            purchase_budget=purchase_budget,
            extra_unavailable=unavailable,
        )
    except InvalidSizingError as exc:
        raise InvalidDataError(str(exc)) from exc

    observed = tuple(
        (str(label), str(value)) for label, value in (criteria or {}).items()
    )

    return SignalDraft(
        signal_id=_signal_id(normalized_asset, trigger.setup, bar.start_at),
        asset=normalized_asset,
        setup=trigger.setup,
        timeframe=bar.timeframe,
        confirmation_start_at=bar.start_at,
        confirmation_end_at=bar.end_at,
        d1_filter_state=d1_filter_state,
        reference_price=decision.reference_price,
        stop_price=decision.stop_price,
        risk_per_share=decision.risk_per_share,
        budget=decision.budget,
        quantity=decision.quantity,
        gross_value=decision.gross_value,
        unused_balance=decision.unused_balance,
        stop_gain_price=decision.stop_gain_price,
        stop_loss_percent=decision.stop_loss_percent,
        stop_gain_percent=decision.stop_gain_percent,
        loss_amount=decision.loss_amount,
        gain_amount=decision.gain_amount,
        executable=decision.executable,
        quality_label=QUALITY_PENDING,
        criteria=observed,
        unavailable=decision.unavailable,
        snapshot=snapshot,
    )


def _signal_id(asset: str, setup: SetupKind, start_at: datetime) -> str:
    moment = start_at.astimezone(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    return f"{asset}-{setup.value}-{moment}"
