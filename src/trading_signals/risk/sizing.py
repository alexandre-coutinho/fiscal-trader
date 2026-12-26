"""Dimensionamento puro do risco do sinal (D-032, D-070).

Esta camada não faz I/O nem acompanha estado externo. Conhece apenas números
e os campos indisponíveis do contrato do sinal. O módulo Sinais converte a
decisão em mensagem.

Fronteira de dependências: não importa ``signals``, ``fiscal`` nem qualquer
outro pacote de negócio.
"""

from __future__ import annotations

import math
from collections.abc import Iterable
from dataclasses import dataclass
from decimal import ROUND_FLOOR, ROUND_HALF_UP, Decimal

DEFAULT_PURCHASE_BUDGET = 1000.0
"""Orçamento bruto de compra por entrada, em reais (D-070)."""

_PRICE_STEP = Decimal("0.01")
"""Incremento de preço do mercado à vista de ações da B3."""

_ATR_STOP_FACTOR = 0.50
"""Fator ATR aprovado para o stop inicial (D-032); 0,25 e 0,75 são backtest."""


class InvalidSizingError(ValueError):
    """Dimensionamento inválido: o sinal não pode ser emitido."""


@dataclass(frozen=True, slots=True)
class UnavailableField:
    """Campo do contrato sem valor por falta de parâmetro aprovado.

    Attributes:
        field: Nome do campo do contrato.
        reason: Motivo objetivo da indisponibilidade.
    """

    field: str
    reason: str


@dataclass(frozen=True, slots=True)
class RiskDecision:
    """Resultado imutável do dimensionamento de risco do sinal.

    Attributes:
        reference_price: Preço de referência arredondado ao centavo.
        stop_price: Stop Loss estrutural (D-032), arredondado ao centavo.
        risk_per_share: Distância de risco por ação, a partir dos preços exibidos.
        budget: Orçamento bruto de compra por entrada (D-070).
        quantity: Maior inteiro de ações que cabe no orçamento.
        gross_value: Valor bruto da compra, ``quantity × reference_price``.
        unused_balance: Saldo do orçamento não utilizado no arredondamento.
        stop_gain_price: Preço do Stop Gain (+1R), arredondado ao centavo.
        stop_loss_percent: Variação percentual do stop sobre a entrada, negativa.
        stop_gain_percent: Variação percentual do alvo sobre a entrada, positiva.
        loss_amount: Perda bruta estimada no stop para a quantidade.
        gain_amount: Ganho bruto estimado no alvo para a quantidade.
        executable: Falso quando o orçamento não compra uma ação sequer.
        unavailable: Campos sem valor, com o motivo de cada um.
    """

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
    unavailable: tuple[UnavailableField, ...]


UNAVAILABLE_FIELDS: tuple[UnavailableField, ...] = (
    UnavailableField(
        "costs_per_share",
        "Custos e encargos não aprovados; quando houver, informados à parte.",
    ),
    UnavailableField(
        "slippage_per_share",
        "Slippage não aprovado; não é tratado como zero.",
    ),
    UnavailableField(
        "quality",
        "MPQS D-081 sem base real, pesos e cortes calibrados; classificação pendente.",
    ),
)


def round_price(value: float) -> float:
    """Arredonda um preço ao centavo, com arredondamento comercial (half-up)."""
    return float(Decimal(str(value)).quantize(_PRICE_STEP, rounding=ROUND_HALF_UP))


def positive_finite(value: float, name: str) -> float:
    """Valida e converte um parâmetro numérico finito e positivo."""
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise TypeError(f"{name} deve ser um número real.")
    number = float(value)
    if not math.isfinite(number) or number <= 0:
        raise ValueError(f"{name} deve ser finito e positivo.")
    return number


def stop_loss_reference(higher_low_price: float, atr14: float) -> float:
    """Stop Loss inicial de referência do gatilho (D-032).

    O stop fica em ``higher_low_price − 0,50 × ATR_H1(14)``. A D-032 aprova
    0,50 como referência; 0,25 e 0,75 permanecem alternativas de backtest e
    não são aceitas por esta função.

    Raises:
        TypeError: Se ``atr14`` ou ``higher_low_price`` não forem números reais.
        ValueError: Se ``atr14`` ou ``higher_low_price`` não forem finitos e positivos.
    """
    if isinstance(atr14, bool) or not isinstance(atr14, (int, float)):
        raise TypeError("atr14 deve ser um número real.")
    value = float(atr14)
    if not math.isfinite(value) or value <= 0:
        raise ValueError("atr14 deve ser finito e positivo.")
    reference = positive_finite(higher_low_price, "higher_low_price")
    return reference - _ATR_STOP_FACTOR * value


def build_risk_decision(
    *,
    higher_low_price: float,
    atr14: float,
    reference_price: float,
    purchase_budget: float = DEFAULT_PURCHASE_BUDGET,
    extra_unavailable: Iterable[UnavailableField] = (),
) -> RiskDecision:
    """Calcula o risco do sinal a partir de números já selecionados pelo Sinais.

    A função é pura: sem leitura de página, envio de mensagem, relógio ou
    estado. O chamador converte o resultado para o contrato do sinal.

    Raises:
        TypeError: Se um parâmetro numérico ou ``extra_unavailable`` tiver tipo inválido.
        ValueError: Se um parâmetro numérico não for finito e positivo.
        InvalidSizingError: Se o stop ou o risco não forem positivos/finitos
            ou se os campos indisponíveis forem repetidos.
    """
    budget = positive_finite(purchase_budget, "purchase_budget")
    entry = round_price(positive_finite(reference_price, "reference_price"))
    stop_price = round_price(stop_loss_reference(higher_low_price, atr14))
    if not math.isfinite(stop_price) or stop_price <= 0:
        raise InvalidSizingError("O stop de referência deve ser finito e positivo.")
    risk_per_share = round_price(entry - stop_price)
    if not math.isfinite(risk_per_share) or risk_per_share <= 0:
        raise InvalidSizingError(
            "O preço de referência deve ficar acima do stop de referência."
        )

    # O alvo é +1R sobre a mesma distância do stop, a partir dos preços que a
    # mensagem exibe. Depois do arredondamento, os percentuais são recalculados
    # sobre os valores finais, como a D-070 exige.
    stop_gain = round_price(entry + risk_per_share)
    stop_loss_percent = (stop_price - entry) / entry * 100.0
    stop_gain_percent = (stop_gain - entry) / entry * 100.0

    # Divisão em Decimal: o floor de float subconta em divisões exatas
    # (1000 // 0,10 = 9999), o que violaria a quantidade máxima da D-070.
    quantity = (
        int(
            (Decimal(str(budget)) / Decimal(str(entry))).to_integral_value(
                rounding=ROUND_FLOOR
            )
        )
        if entry > 0
        else 0
    )
    executable = quantity >= 1
    gross_value = round_price(quantity * entry) if executable else None
    unused_balance = round_price(budget - gross_value) if executable else None
    loss_amount = round_price(quantity * risk_per_share) if executable else None
    gain_amount = round_price(quantity * (stop_gain - entry)) if executable else None

    extra = tuple(extra_unavailable)
    if any(not isinstance(item, UnavailableField) for item in extra):
        raise TypeError("unavailable deve conter UnavailableField.")
    known = {item.field for item in UNAVAILABLE_FIELDS}
    if any(item.field in known for item in extra):
        raise InvalidSizingError("unavailable não pode repetir um campo já marcado.")
    extra_names = [item.field for item in extra]
    if len(set(extra_names)) != len(extra_names):
        raise InvalidSizingError(
            "unavailable não pode conter campos repetidos entre si."
        )

    fields = list(UNAVAILABLE_FIELDS)
    if not executable:
        fields.insert(
            0,
            UnavailableField(
                "quantity",
                "Nem uma ação cabe no orçamento de compra com este preço.",
            ),
        )

    return RiskDecision(
        reference_price=entry,
        stop_price=stop_price,
        risk_per_share=risk_per_share,
        budget=budget,
        quantity=quantity if executable else None,
        gross_value=gross_value,
        unused_balance=unused_balance,
        stop_gain_price=stop_gain,
        stop_loss_percent=stop_loss_percent,
        stop_gain_percent=stop_gain_percent,
        loss_amount=loss_amount,
        gain_amount=gain_amount,
        executable=executable,
        unavailable=tuple(fields) + extra,
    )
