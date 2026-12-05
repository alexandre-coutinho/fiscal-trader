"""Créditos fiscais históricos — prejuízo e IRRF (Unidade 3, D-072).

Regras que este módulo implementa:

- o crédito tem origem, documento de referência e status; nasce
  ``pendente_conciliacao`` e nunca é homologado por padrão;
- o saldo é a soma dos movimentos, não um campo editável;
- o histórico é append-only e encadeado por hash: alterar uma linha quebra a
  cadeia e o carregamento recusa o arquivo;
- prejuízo e IRRF são tipos separados; não há compensação automática entre
  categorias ou mercados;
- crédito pendente ou que exige análise não pode ser utilizado;
- homologação exige evidência diferente do próprio relato que originou o
  crédito;
- divergência é registrada no crédito, nunca resolvida por suposição.
"""

from __future__ import annotations

import hashlib
import json
import os
import re
import uuid
from collections.abc import Iterable, Mapping
from dataclasses import dataclass, replace
from datetime import date, datetime, timezone
from decimal import ROUND_HALF_UP, Decimal, InvalidOperation
from pathlib import Path
from types import MappingProxyType

SCHEMA_VERSION = "credits-v1"
REPORT_SCHEMA = "credits-report-v1"
GENESIS_HASH = "0" * 64

KINDS = ("prejuizo", "irrf")
MODALITIES = ("comum", "day_trade")
STATUSES = ("pendente_conciliacao", "homologado", "rejeitado")
SOURCE_KINDS = ("declaracao_irpf", "darf", "extrato", "relato_operador")
MOVEMENT_KINDS = ("inclusao", "ajuste", "utilizacao", "estorno")

ASSET_CATEGORIES = (
    "acao",
    "fii",
    "etf",
    "bdr",
    "opcao",
    "futuro_indice",
    "futuro_dolar",
    "outro",
)
MARKETS = ("a_vista", "fracionario", "opcoes", "futuro", "termo", "outro")

_CENT = Decimal("0.01")
_MONTH = re.compile(r"^(\d{4})-(0[1-9]|1[0-2])$")


class CreditsError(ValueError):
    """Entrada ou operação inválida no livro de créditos."""


def to_cents(value: str | int | float | Decimal) -> Decimal:
    """Converte valor monetário para centavos, arredondando meio para cima."""
    try:
        amount = Decimal(str(value))
    except (InvalidOperation, ValueError) as error:
        raise CreditsError(f"Valor inválido: {value!r}.") from error
    if not amount.is_finite():
        raise CreditsError("Valor precisa ser finito.")
    return amount.quantize(_CENT, rounding=ROUND_HALF_UP)


def positive_cents(value: str | int | float | Decimal) -> Decimal:
    """Valor estritamente positivo, em centavos."""
    amount = to_cents(value)
    if amount <= 0:
        raise CreditsError("O valor precisa ser maior que zero.")
    return amount


def parse_month(text: str | None) -> str | None:
    """Valida ``AAAA-MM``; ``None`` é aceito como mês desconhecido."""
    if text is None:
        return None
    if not _MONTH.match(text or ""):
        raise CreditsError("Mês inválido; use AAAA-MM.")
    return text


def _require_text(value: str | None, field: str) -> str:
    text = (value or "").strip()
    if not text:
        raise CreditsError(f"{field} é obrigatório.")
    return text


def _iso(instant: datetime) -> str:
    if instant.tzinfo is None:
        raise CreditsError("Data/hora precisa ter fuso horário.")
    return instant.isoformat()


def _parse_instant(text: str) -> datetime:
    instant = datetime.fromisoformat(text)
    if instant.tzinfo is None:
        raise CreditsError("Data/hora persistida precisa ter fuso horário.")
    return instant


# ---------------------------------------------------------------------------
# Estruturas
# ---------------------------------------------------------------------------


@dataclass(frozen=True, slots=True)
class CreditLot:
    """Crédito fiscal com origem e evidência."""

    id: str
    kind: str
    modality: str
    asset_category: str
    market: str
    original_amount: Decimal
    source_kind: str
    source_reference: str
    created_at: datetime
    origin_year: int | None = None
    origin_month: int | None = None
    status: str = "pendente_conciliacao"
    requires_analysis: bool = True
    evidence_reference: str | None = None
    divergence: str | None = None
    notes: str | None = None


@dataclass(frozen=True, slots=True)
class CreditMovement:
    """Movimento de crédito. O sinal está no delta."""

    id: str
    credit_id: str
    kind: str
    delta: Decimal
    occurred_on: date
    reason: str
    created_at: datetime
    competence_month: str | None = None
    reverses_movement_id: str | None = None
    actor: str = ""


@dataclass(frozen=True, slots=True)
class CreditEvent:
    """Linha do livro append-only, encadeada por hash."""

    seq: int
    at: datetime
    type: str
    payload: Mapping[str, object]
    prev_hash: str
    hash: str


@dataclass(frozen=True, slots=True)
class ImportedCredit:
    lot_id: str
    origin: str
    amount: Decimal


@dataclass(frozen=True, slots=True)
class ImportResult:
    ledger: "CreditLedger"
    imported: tuple[ImportedCredit, ...]
    skipped: tuple[str, ...]


def _canonical(payload: Mapping[str, object]) -> str:
    return json.dumps(payload, ensure_ascii=False, sort_keys=True, separators=(",", ":"))


def _hash_event(seq: int, at: datetime, type_: str, payload: Mapping[str, object], prev: str) -> str:
    material = _canonical(
        {"seq": seq, "at": _iso(at), "type": type_, "payload": payload, "prev": prev}
    )
    return hashlib.sha256(material.encode("utf-8")).hexdigest()


def make_event(
    seq: int, prev_hash: str, at: datetime, type_: str, payload: Mapping[str, object]
) -> CreditEvent:
    hash_ = _hash_event(seq, at, type_, payload, prev_hash)
    return CreditEvent(
        seq=seq, at=at, type=type_, payload=payload, prev_hash=prev_hash, hash=hash_
    )


def event_to_object(event: CreditEvent) -> dict[str, object]:
    return {
        "seq": event.seq,
        "at": _iso(event.at),
        "type": event.type,
        "payload": event.payload,
        "prev": event.prev_hash,
        "hash": event.hash,
    }


def event_to_json(event: CreditEvent) -> str:
    return _canonical(event_to_object(event))


def event_from_object(raw: Mapping[str, object]) -> CreditEvent:
    try:
        return CreditEvent(
            seq=int(raw["seq"]),
            at=_parse_instant(str(raw["at"])),
            type=str(raw["type"]),
            payload=raw["payload"],
            prev_hash=str(raw["prev"]),
            hash=str(raw["hash"]),
        )
    except (KeyError, TypeError, ValueError) as error:
        raise CreditsError("Evento de crédito incompleto.") from error


def event_from_json(line: str) -> CreditEvent:
    try:
        raw = json.loads(line)
    except ValueError as error:
        raise CreditsError("Linha do livro de créditos inválida.") from error
    if not isinstance(raw, dict):
        raise CreditsError("Evento de crédito inválido.")
    return event_from_object(raw)


def verify_chain(events: Iterable[CreditEvent]) -> None:
    """Recusa qualquer evento fora de ordem ou com hash divergente."""
    previous = GENESIS_HASH
    for index, event in enumerate(events, start=1):
        if event.seq != index:
            raise CreditsError(f"Sequência quebrada no evento {index}: {event.seq}.")
        if event.prev_hash != previous:
            raise CreditsError(f"Encadeamento quebrado no evento {index}.")
        esperado = _hash_event(event.seq, event.at, event.type, event.payload, event.prev_hash)
        if event.hash != esperado:
            raise CreditsError(f"Hash divergente no evento {index}: arquivo alterado.")
        previous = event.hash


# ---------------------------------------------------------------------------
# Serialização das entidades
# ---------------------------------------------------------------------------


def _lot_payload(lot: CreditLot) -> dict[str, object]:
    return {
        "id": lot.id,
        "kind": lot.kind,
        "modality": lot.modality,
        "asset_category": lot.asset_category,
        "market": lot.market,
        "origin_year": lot.origin_year,
        "origin_month": lot.origin_month,
        "original_amount": f"{lot.original_amount:.2f}",
        "source_kind": lot.source_kind,
        "source_reference": lot.source_reference,
        "status": lot.status,
        "requires_analysis": lot.requires_analysis,
        "evidence_reference": lot.evidence_reference,
        "divergence": lot.divergence,
        "notes": lot.notes,
        "created_at": _iso(lot.created_at),
    }


def _lot_from_payload(payload: Mapping[str, object]) -> CreditLot:
    try:
        lot = CreditLot(
            id=str(payload["id"]),
            kind=str(payload["kind"]),
            modality=str(payload["modality"]),
            asset_category=str(payload["asset_category"]),
            market=str(payload["market"]),
            origin_year=payload.get("origin_year"),
            origin_month=payload.get("origin_month"),
            original_amount=Decimal(str(payload["original_amount"])),
            source_kind=str(payload["source_kind"]),
            source_reference=str(payload["source_reference"]),
            status=str(payload.get("status", "pendente_conciliacao")),
            requires_analysis=bool(payload.get("requires_analysis", True)),
            evidence_reference=payload.get("evidence_reference"),
            divergence=payload.get("divergence"),
            notes=payload.get("notes"),
            created_at=_parse_instant(str(payload["created_at"])),
        )
    except (KeyError, TypeError, ValueError) as error:
        raise CreditsError("Crédito persistido inválido.") from error
    _validate_lot(lot)
    return lot


def _movement_payload(movement: CreditMovement) -> dict[str, object]:
    return {
        "id": movement.id,
        "credit_id": movement.credit_id,
        "kind": movement.kind,
        "delta": f"{movement.delta:.2f}",
        "occurred_on": movement.occurred_on.isoformat(),
        "competence_month": movement.competence_month,
        "reason": movement.reason,
        "reverses_movement_id": movement.reverses_movement_id,
        "actor": movement.actor,
        "created_at": _iso(movement.created_at),
    }


def _movement_from_payload(payload: Mapping[str, object]) -> CreditMovement:
    try:
        movement = CreditMovement(
            id=str(payload["id"]),
            credit_id=str(payload["credit_id"]),
            kind=str(payload["kind"]),
            delta=Decimal(str(payload["delta"])),
            occurred_on=date.fromisoformat(str(payload["occurred_on"])),
            reason=str(payload["reason"]),
            competence_month=parse_month(payload.get("competence_month")),
            reverses_movement_id=payload.get("reverses_movement_id"),
            actor=str(payload.get("actor", "")),
            created_at=_parse_instant(str(payload["created_at"])),
        )
    except (KeyError, TypeError, ValueError) as error:
        raise CreditsError("Movimento persistido inválido.") from error
    return movement


def _validate_lot(lot: CreditLot) -> None:
    if lot.kind not in KINDS:
        raise CreditsError(f"Tipo de crédito inválido: {lot.kind}.")
    if lot.modality not in MODALITIES:
        raise CreditsError(f"Modalidade inválida: {lot.modality}.")
    if lot.asset_category not in ASSET_CATEGORIES:
        raise CreditsError(f"Categoria de ativo inválida: {lot.asset_category}.")
    if lot.market not in MARKETS:
        raise CreditsError(f"Mercado inválido: {lot.market}.")
    if lot.source_kind not in SOURCE_KINDS:
        raise CreditsError(f"Origem inválida: {lot.source_kind}.")
    if lot.status not in STATUSES:
        raise CreditsError(f"Situação inválida: {lot.status}.")
    if lot.original_amount <= 0:
        raise CreditsError("O valor original precisa ser maior que zero.")
    if lot.origin_month is not None:
        if not isinstance(lot.origin_month, int) or not 1 <= lot.origin_month <= 12:
            raise CreditsError("Mês de origem precisa estar entre 1 e 12.")
    if lot.origin_month is not None and lot.origin_year is None:
        raise CreditsError("Mês de origem exige ano de origem.")
    if lot.origin_year is not None:
        if not isinstance(lot.origin_year, int) or not 1990 <= lot.origin_year <= 2100:
            raise CreditsError("Ano de origem fora da faixa aceita.")


# ---------------------------------------------------------------------------
# Livro
# ---------------------------------------------------------------------------


class CreditLedger:
    """Estado reconstruído a partir do log de eventos."""

    def __init__(
        self,
        events: tuple[CreditEvent, ...],
        lots: Mapping[str, CreditLot],
        movements: tuple[CreditMovement, ...],
    ) -> None:
        self.events = events
        self.lots = MappingProxyType(dict(lots))
        self.movements = movements

    @classmethod
    def empty(cls) -> "CreditLedger":
        return cls((), {}, ())

    @classmethod
    def from_events(cls, events: Iterable[CreditEvent]) -> "CreditLedger":
        lista = tuple(events)
        verify_chain(lista)
        lots: dict[str, CreditLot] = {}
        movements: list[CreditMovement] = []
        saldos: dict[str, Decimal] = {}

        for event in lista:
            if event.type == "lot_created":
                lot = _lot_from_payload(event.payload)
                if lot.id in lots:
                    raise CreditsError(f"Crédito duplicado no livro: {lot.id}.")
                lots[lot.id] = lot
                saldos[lot.id] = Decimal("0.00")
            elif event.type == "movement":
                movement = _movement_from_payload(event.payload)
                if movement.credit_id not in lots:
                    raise CreditsError("Movimento sem crédito correspondente.")
                if movement.kind not in MOVEMENT_KINDS:
                    raise CreditsError(f"Tipo de movimento inválido: {movement.kind}.")
                _verify_movement(
                    movement,
                    lots[movement.credit_id],
                    movements,
                    saldos[movement.credit_id],
                )
                movements.append(movement)
                saldos[movement.credit_id] += movement.delta
                if saldos[movement.credit_id] < 0:
                    raise CreditsError("Saldo de crédito não pode ficar negativo.")
            elif event.type == "lot_updated":
                credit_id = str(event.payload.get("credit_id", ""))
                if credit_id not in lots:
                    raise CreditsError("Atualização de crédito inexistente.")
                lots[credit_id] = replace(
                    lots[credit_id],
                    status=str(event.payload.get("status", lots[credit_id].status)),
                    requires_analysis=bool(
                        event.payload.get(
                            "requires_analysis", lots[credit_id].requires_analysis
                        )
                    ),
                    evidence_reference=event.payload.get(
                        "evidence_reference", lots[credit_id].evidence_reference
                    ),
                    divergence=event.payload.get("divergence", lots[credit_id].divergence),
                    notes=event.payload.get("notes", lots[credit_id].notes),
                )
                _validate_lot(lots[credit_id])
            else:
                raise CreditsError(f"Tipo de evento desconhecido: {event.type}.")

        for credit_id, lot in lots.items():
            inclusoes = [
                movement
                for movement in movements
                if movement.credit_id == credit_id and movement.kind == "inclusao"
            ]
            if len(inclusoes) != 1:
                raise CreditsError(
                    f"Crédito {credit_id} sem inclusão única; lote incompleto."
                )
            if inclusoes[0].delta != lot.original_amount:
                raise CreditsError(
                    f"Inclusão do crédito {credit_id} difere do valor original."
                )

        return cls(lista, lots, tuple(movements))

    # -- consulta ---------------------------------------------------------

    def balance(self, credit_id: str) -> Decimal:
        total = Decimal("0.00")
        for movement in self.movements:
            if movement.credit_id == credit_id:
                total += movement.delta
        return total

    def totals(self) -> dict[tuple[str, str], Decimal]:
        resultado: dict[tuple[str, str], Decimal] = {}
        for lot in self.lots.values():
            chave = (lot.kind, lot.modality)
            resultado[chave] = resultado.get(chave, Decimal("0.00")) + self.balance(lot.id)
        return resultado

    def movement(self, movement_id: str) -> CreditMovement:
        for movement in self.movements:
            if movement.id == movement_id:
                return movement
        raise CreditsError("Movimento não encontrado.")

    # -- escrita ----------------------------------------------------------

    def _append(self, type_: str, payload: Mapping[str, object], at: datetime) -> "CreditLedger":
        return self._append_many(((type_, payload),), at)

    def _append_many(
        self, items: Iterable[tuple[str, Mapping[str, object]]], at: datetime
    ) -> "CreditLedger":
        eventos = list(self.events)
        prev = eventos[-1].hash if eventos else GENESIS_HASH
        for type_, payload in items:
            event = make_event(len(eventos) + 1, prev, at, type_, payload)
            eventos.append(event)
            prev = event.hash
        return CreditLedger.from_events(tuple(eventos))

    def create_lot(self, lot: CreditLot) -> "CreditLedger":
        if (
            lot.status != "pendente_conciliacao"
            or not lot.requires_analysis
            or lot.evidence_reference is not None
        ):
            raise CreditsError(
                "Crédito novo precisa nascer pendente, sem evidência e exigindo análise."
            )
        _validate_lot(lot)
        if lot.id in self.lots:
            raise CreditsError("Crédito já existe.")
        movimento = CreditMovement(
            id=str(uuid.uuid5(uuid.NAMESPACE_URL, f"inclusao:{lot.id}")),
            credit_id=lot.id,
            kind="inclusao",
            delta=lot.original_amount,
            occurred_on=lot.created_at.date(),
            reason="Inclusão inicial do crédito importado.",
            created_at=lot.created_at,
            actor="importacao",
        )
        return self._append_many(
            (
                ("lot_created", _lot_payload(lot)),
                ("movement", _movement_payload(movimento)),
            ),
            lot.created_at,
        )

    def _add_movement(
        self,
        credit_id: str,
        *,
        kind: str,
        delta: Decimal,
        occurred_on: date,
        reason: str,
        at: datetime,
        actor: str,
        competence_month: str | None = None,
        reverses_movement_id: str | None = None,
    ) -> "CreditLedger":
        if credit_id not in self.lots:
            raise CreditsError("Crédito não encontrado.")
        movement = CreditMovement(
            id=str(uuid.uuid4()),
            credit_id=credit_id,
            kind=kind,
            delta=delta,
            occurred_on=occurred_on,
            competence_month=parse_month(competence_month),
            reason=_require_text(reason, "Motivo"),
            reverses_movement_id=reverses_movement_id,
            actor=_require_text(actor, "Autor"),
            created_at=at,
        )
        _verify_movement(movement, self.lots[credit_id], self.movements, self.balance(credit_id))
        if self.balance(credit_id) + delta < 0:
            raise CreditsError("Utilização maior que o saldo disponível.")
        return self._append("movement", _movement_payload(movement), at)

    def utilize(
        self,
        credit_id: str,
        amount: str | Decimal,
        *,
        competence_month: str,
        reason: str,
        at: datetime,
        actor: str,
    ) -> "CreditLedger":
        """Usa parte do crédito. Exige homologação e análise concluída."""
        lot = self.lots.get(credit_id)
        if lot is None:
            raise CreditsError("Crédito não encontrado.")
        if lot.status != "homologado":
            raise CreditsError("Crédito pendente ou rejeitado não pode ser utilizado.")
        if lot.requires_analysis:
            raise CreditsError("Crédito ainda exige análise de compatibilidade.")
        valor = positive_cents(amount)
        if self.balance(credit_id) < valor:
            raise CreditsError("Saldo insuficiente para a utilização.")
        return self._add_movement(
            credit_id,
            kind="utilizacao",
            delta=-valor,
            occurred_on=at.date(),
            competence_month=competence_month,
            reason=reason,
            at=at,
            actor=actor,
        )

    def reverse(
        self,
        movement_id: str,
        *,
        reason: str,
        at: datetime,
        actor: str,
    ) -> "CreditLedger":
        """Estorna uma utilização com um movimento novo e rastreável."""
        original = self.movement(movement_id)
        if original.kind != "utilizacao":
            raise CreditsError("Somente utilização pode ser estornada.")
        if original.credit_id not in self.lots:
            raise CreditsError("Movimento sem crédito correspondente.")
        if any(
            movimento.reverses_movement_id == movement_id for movimento in self.movements
        ):
            raise CreditsError("Movimento já estornado.")
        return self._add_movement(
            original.credit_id,
            kind="estorno",
            delta=abs(original.delta),
            occurred_on=at.date(),
            competence_month=original.competence_month,
            reason=reason,
            at=at,
            actor=actor,
            reverses_movement_id=movement_id,
        )

    def homologate(
        self,
        credit_id: str,
        *,
        evidence_reference: str,
        at: datetime,
        actor: str,
    ) -> "CreditLedger":
        lot = self.lots.get(credit_id)
        if lot is None:
            raise CreditsError("Crédito não encontrado.")
        if lot.status == "homologado":
            raise CreditsError("Crédito já homologado.")
        if lot.status == "rejeitado":
            raise CreditsError("Crédito rejeitado não pode ser homologado.")
        evidencia = _require_text(evidence_reference, "Evidência")
        if (
            lot.source_kind == "relato_operador"
            and evidencia.casefold() == lot.source_reference.casefold()
        ):
            raise CreditsError(
                "O relato de origem não é evidência suficiente para homologar o crédito."
            )
        return self._update_lot(
            lot,
            status="homologado",
            evidence_reference=evidencia,
            at=at,
            actor=actor,
        )

    def set_compatibility(
        self,
        credit_id: str,
        *,
        compatible: bool,
        reference: str,
        note: str,
        at: datetime,
        actor: str,
    ) -> "CreditLedger":
        lot = self.lots.get(credit_id)
        if lot is None:
            raise CreditsError("Crédito não encontrado.")
        if lot.status == "rejeitado":
            raise CreditsError("Crédito rejeitado não pode ser reanalisado.")
        referencia = _require_text(reference, "Referência da análise")
        observacao = _require_text(note, "Conclusão da análise")
        if not compatible:
            divergencia = f"Incompatível para compensação ({referencia}): {observacao}"
            if lot.divergence:
                divergencia = f"{lot.divergence} | {divergencia}"
            return self._update_lot(
                lot,
                status="rejeitado",
                requires_analysis=False,
                divergence=divergencia,
                at=at,
                actor=actor,
            )
        return self._update_lot(
            lot,
            requires_analysis=False,
            notes=_append_note(lot.notes, f"Compatível ({referencia}): {observacao}"),
            at=at,
            actor=actor,
        )

    def _update_lot(
        self,
        lot: CreditLot,
        *,
        at: datetime,
        actor: str,
        status: str | None = None,
        requires_analysis: bool | None = None,
        evidence_reference: str | None = None,
        divergence: str | None = None,
        notes: str | None = None,
    ) -> "CreditLedger":
        payload: dict[str, object] = {
            "credit_id": lot.id,
            "status": status or lot.status,
            "requires_analysis": (
                lot.requires_analysis if requires_analysis is None else requires_analysis
            ),
            "evidence_reference": (
                lot.evidence_reference if evidence_reference is None else evidence_reference
            ),
            "divergence": lot.divergence if divergence is None else divergence,
            "notes": lot.notes if notes is None else notes,
            "actor": _require_text(actor, "Autor"),
        }
        atualizado = replace(
            lot,
            status=str(payload["status"]),
            requires_analysis=bool(payload["requires_analysis"]),
            evidence_reference=payload["evidence_reference"],
            divergence=payload["divergence"],
            notes=payload["notes"],
        )
        _validate_lot(atualizado)
        return self._append("lot_updated", payload, at)


def _append_note(notes: str | None, addition: str) -> str:
    return f"{notes} | {addition}" if notes else addition


def _verify_movement(
    movement: CreditMovement,
    lot: CreditLot,
    anteriores: Iterable[CreditMovement],
    saldo_atual: Decimal,
) -> None:
    if movement.credit_id != lot.id:
        raise CreditsError("Movimento não pertence ao crédito.")
    if movement.kind not in MOVEMENT_KINDS:
        raise CreditsError(f"Tipo de movimento inválido: {movement.kind}.")
    if movement.kind == "utilizacao" and movement.delta >= 0:
        raise CreditsError("Utilização precisa ter delta negativo.")
    if movement.kind in ("inclusao", "estorno") and movement.delta <= 0:
        raise CreditsError(f"{movement.kind} precisa ter delta positivo.")
    if movement.kind == "ajuste" and movement.delta == 0:
        raise CreditsError("Ajuste precisa ter delta diferente de zero.")
    if movement.competence_month is not None:
        parse_month(movement.competence_month)
    if movement.kind != "inclusao" and not any(
        m.kind == "inclusao" and m.credit_id == lot.id for m in anteriores
    ):
        raise CreditsError("O primeiro movimento do crédito precisa ser a inclusão.")
    if movement.kind == "inclusao":
        if any(m.kind == "inclusao" and m.credit_id == lot.id for m in anteriores):
            raise CreditsError("Crédito já tem inclusão inicial.")
    if movement.kind == "utilizacao":
        if lot.status != "homologado" or lot.requires_analysis:
            raise CreditsError("Utilização exige crédito homologado e analisado.")
        if saldo_atual < abs(movement.delta):
            raise CreditsError("Utilização maior que o saldo disponível.")
    if movement.kind == "estorno":
        if not movement.reverses_movement_id:
            raise CreditsError("Estorno precisa indicar o movimento estornado.")
        original = next(
            (m for m in anteriores if m.id == movement.reverses_movement_id), None
        )
        if original is None or original.kind != "utilizacao":
            raise CreditsError("Estorno precisa referenciar uma utilização.")
        if original.credit_id != movement.credit_id:
            raise CreditsError("Estorno precisa pertencer ao mesmo crédito.")
        if any(m.reverses_movement_id == movement.reverses_movement_id for m in anteriores):
            raise CreditsError("Movimento já estornado.")


# ---------------------------------------------------------------------------
# Importação do relato histórico
# ---------------------------------------------------------------------------


@dataclass(frozen=True, slots=True)
class HistoricalEntry:
    kind: str
    modality: str
    asset_category: str
    market: str
    amount: Decimal
    origin_year: int | None = None
    origin_month: int | None = None
    note: str | None = None
    divergence: str | None = None
    requires_analysis: bool = True
    source_reference: str | None = None


@dataclass(frozen=True, slots=True)
class DeclaredTotal:
    kind: str
    modality: str
    amount: Decimal
    as_of: str


@dataclass(frozen=True, slots=True)
class HistoricalReport:
    reference: str
    source_kind: str
    entries: tuple[HistoricalEntry, ...]
    declared_totals: tuple[DeclaredTotal, ...] = ()

    @classmethod
    def from_json(cls, text: str) -> "HistoricalReport":
        try:
            raw = json.loads(text)
        except ValueError as error:
            raise CreditsError("Relatório histórico inválido.") from error
        if not isinstance(raw, dict) or raw.get("schema") != REPORT_SCHEMA:
            raise CreditsError(f"Relatório histórico precisa do schema {REPORT_SCHEMA}.")
        reference = _require_text(raw.get("reference"), "Referência do relatório")
        source_kind = str(raw.get("source_kind", "relato_operador"))
        if source_kind not in SOURCE_KINDS:
            raise CreditsError(f"Origem inválida: {source_kind}.")
        entries = []
        for item in raw.get("entries") or ():
            entries.append(
                HistoricalEntry(
                    kind=str(item["kind"]),
                    modality=str(item["modality"]),
                    asset_category=str(item["asset_category"]),
                    market=str(item["market"]),
                    amount=Decimal(str(item["amount"])),
                    origin_year=item.get("origin_year"),
                    origin_month=item.get("origin_month"),
                    note=item.get("note"),
                    divergence=item.get("divergence"),
                    requires_analysis=bool(item.get("requires_analysis", True)),
                    source_reference=item.get("source_reference"),
                )
            )
        totals = []
        for item in raw.get("declared_totals") or ():
            kind = str(item["kind"])
            modality = str(item["modality"])
            if kind not in KINDS or modality not in MODALITIES:
                raise CreditsError("Total declarado com tipo ou modalidade inválidos.")
            as_of = str(item.get("as_of", "") or "")
            if as_of:
                parse_month(as_of)
            totals.append(
                DeclaredTotal(
                    kind=kind,
                    modality=modality,
                    amount=Decimal(str(item["amount"])),
                    as_of=as_of,
                )
            )
        if not entries:
            raise CreditsError("Relatório sem entradas.")
        return cls(reference, source_kind, tuple(entries), tuple(totals))


def _lot_id(kind: str, modality: str, category: str, market: str, year, month, reference: str) -> str:
    material = "|".join(
        [
            "daytrade-swingtrade",
            kind,
            modality,
            category,
            market,
            str(year),
            str(month),
            reference,
        ]
    )
    return str(uuid.uuid5(uuid.NAMESPACE_URL, material))


def import_report(
    ledger: CreditLedger,
    report: HistoricalReport,
    *,
    actor: str,
    at: datetime,
) -> ImportResult:
    """Importa o relato como créditos pendentes, sem homologar nada.

    A importação é idempotente: um crédito já existente com o mesmo valor é
    ignorado; com valor diferente, gera conflito. Os totais declarados são
    conferidos ao final e, se não fecharem, a importação é recusada por
    inteiro (o estado anterior é devolvido intacto).
    """
    autor = _require_text(actor, "Autor")
    if at.tzinfo is None:
        raise CreditsError("Data/hora precisa ter fuso horário.")

    limites = {
        (total.kind, total.modality): total.as_of
        for total in report.declared_totals
        if total.as_of
    }

    importados: list[ImportedCredit] = []
    ignorados: list[str] = []
    creditos_do_relatorio: set[str] = set()
    current = ledger

    for entry in report.entries:
        _validate_lot(
            CreditLot(
                id="validacao",
                kind=entry.kind,
                modality=entry.modality,
                asset_category=entry.asset_category,
                market=entry.market,
                origin_year=entry.origin_year,
                origin_month=entry.origin_month,
                original_amount=entry.amount,
                source_kind=report.source_kind,
                source_reference=entry.source_reference or report.reference,
                requires_analysis=entry.requires_analysis,
                created_at=at,
            )
        )
        limite = limites.get((entry.kind, entry.modality))
        if limite and entry.origin_year is not None:
            ano_limite, mes_limite = int(limite[:4]), int(limite[5:7])
            if entry.origin_year > ano_limite or (
                entry.origin_year == ano_limite
                and entry.origin_month is not None
                and entry.origin_month > mes_limite
            ):
                raise CreditsError(
                    f"Crédito de {entry.origin_year}-{entry.origin_month or '??'} "
                    f"é posterior ao total declarado em {limite}."
                )

        referencia = entry.source_reference or report.reference
        lot_id = _lot_id(
            entry.kind,
            entry.modality,
            entry.asset_category,
            entry.market,
            entry.origin_year,
            entry.origin_month,
            referencia,
        )
        creditos_do_relatorio.add(lot_id)
        existente = current.lots.get(lot_id)
        if existente is not None:
            if existente.original_amount != to_cents(entry.amount):
                raise CreditsError(
                    f"Conflito no crédito {lot_id}: valor importado difere do existente."
                )
            ignorados.append(lot_id)
            continue

        lot = CreditLot(
            id=lot_id,
            kind=entry.kind,
            modality=entry.modality,
            asset_category=entry.asset_category,
            market=entry.market,
            origin_year=entry.origin_year,
            origin_month=entry.origin_month,
            original_amount=to_cents(entry.amount),
            source_kind=report.source_kind,
            source_reference=referencia,
            status="pendente_conciliacao",
            requires_analysis=entry.requires_analysis,
            divergence=entry.divergence,
            notes=entry.note,
            created_at=at,
        )
        current = current.create_lot(lot)
        importados.append(
            ImportedCredit(
                lot_id=lot.id,
                origin=referencia,
                amount=lot.original_amount,
            )
        )

    totais: dict[tuple[str, str], Decimal] = {}
    for credit_id in creditos_do_relatorio:
        lot = current.lots.get(credit_id)
        if lot is None:
            continue
        chave = (lot.kind, lot.modality)
        totais[chave] = totais.get(chave, Decimal("0.00")) + current.balance(credit_id)

    for declarado in report.declared_totals:
        valor = to_cents(declarado.amount)
        apurado = totais.get((declarado.kind, declarado.modality), Decimal("0.00"))
        if apurado != valor:
            raise CreditsError(
                f"Total declarado de {declarado.kind}/{declarado.modality} "
                f"em {declarado.as_of or 'data não informada'} ({valor:.2f}) "
                f"não confere com os créditos do relatório ({apurado:.2f})."
            )

    return ImportResult(ledger=current, imported=tuple(importados), skipped=tuple(ignorados))


# ---------------------------------------------------------------------------
# Persistência local append-only
# ---------------------------------------------------------------------------


class LedgerStore:
    """Livro local em JSONL, com permissão restrita e cadeia de hash."""

    def __init__(self, path: str | Path) -> None:
        self.path = Path(path)

    def _read_lines(self) -> list[str]:
        """Lê linhas íntegras; descarta e trunca apenas a cauda interrompida."""
        if not self.path.exists():
            return []
        texto = self.path.read_text(encoding="utf-8")
        brutas = texto.splitlines(keepends=True)
        nao_vazias = [
            (indice, bruta.rstrip("\r\n"))
            for indice, bruta in enumerate(brutas)
            if bruta.strip()
        ]
        linhas: list[str] = []
        for posicao, (indice, conteudo) in enumerate(nao_vazias):
            try:
                json.loads(conteudo)
            except ValueError as error:
                if posicao == len(nao_vazias) - 1:
                    corte = sum(len(bruta.encode("utf-8")) for bruta in brutas[:indice])
                    os.truncate(self.path, corte)
                    break
                raise CreditsError("Linha do livro de créditos inválida.") from error
            linhas.append(conteudo)
        return linhas

    def load(self) -> CreditLedger:
        linhas = self._read_lines()
        if not linhas:
            return CreditLedger.empty()
        eventos: list[CreditEvent] = []
        for indice, linha in enumerate(linhas):
            try:
                bruto = json.loads(linha)
            except ValueError as error:  # pragma: no cover - _read_lines já validou
                raise CreditsError("Linha do livro de créditos inválida.") from error
            if not isinstance(bruto, dict):
                raise CreditsError("Lote do livro de créditos inválido.")
            if "events" in bruto:
                lote = bruto["events"]
                if not isinstance(lote, list) or bruto.get("batch") != len(lote):
                    raise CreditsError("Lote do livro de créditos inconsistente.")
                eventos.extend(event_from_object(item) for item in lote)
            else:
                eventos.append(event_from_object(bruto))
        return CreditLedger.from_events(eventos)

    def append(self, before: CreditLedger, after: CreditLedger) -> int:
        if len(after.events) < len(before.events):
            raise CreditsError("O livro não pode perder eventos.")
        if after.events[: len(before.events)] != before.events:
            raise CreditsError("O livro anterior não é prefixo do novo.")
        novos = after.events[len(before.events):]
        if not novos:
            return 0

        self.path.parent.mkdir(parents=True, exist_ok=True)
        self._read_lines()
        lote = {
            "batch": len(novos),
            "events": [event_to_object(evento) for evento in novos],
        }
        linha = _canonical(lote) + "\n"
        descritor = os.open(
            self.path, os.O_WRONLY | os.O_CREAT | os.O_APPEND, 0o600
        )
        try:
            # ``fchmod`` é POSIX. No Windows os bits de modo são limitados e a
            # proteção efetiva vem das ACLs NTFS herdadas do perfil do usuário;
            # ``chmod`` ali apenas ajusta o atributo somente-leitura.
            if hasattr(os, "fchmod"):
                os.fchmod(descritor, 0o600)
            else:
                os.chmod(self.path, 0o600)
            _write_all(descritor, linha.encode("utf-8"))
            os.fsync(descritor)
        finally:
            os.close(descritor)
        return len(novos)


def _write_all(descritor: int, data: bytes) -> None:
    restante = memoryview(data)
    while restante:
        escrito = os.write(descritor, restante)
        restante = restante[escrito:]


def default_path() -> Path:
    """Caminho padrão fora do Git: ``data/fiscal/creditos.jsonl``."""
    from fiscal.paths import DEFAULT_ROOT

    return DEFAULT_ROOT.parent / "fiscal" / "creditos.jsonl"


# ---------------------------------------------------------------------------
# CLI
# ---------------------------------------------------------------------------


def _brl(value: Decimal) -> str:
    return "R$ " + f"{value:,.2f}".replace(",", "_").replace(".", ",").replace("_", ".")


def format_ledger(ledger: CreditLedger) -> str:
    if not ledger.lots:
        return "Nenhum crédito registrado."
    linhas = []
    for lot in sorted(
        ledger.lots.values(),
        key=lambda item: (item.origin_year or 0, item.origin_month or 0, item.kind),
    ):
        origem = f"{lot.origin_year}" if lot.origin_year else "ano não informado"
        if lot.origin_month:
            origem += f"-{lot.origin_month:02d}"
        analise = "exige análise" if lot.requires_analysis else "analisado"
        linhas.append(
            f"{lot.id[:8]}  {lot.kind:8s} {lot.modality:9s} "
            f"{lot.asset_category}/{lot.market}  origem {origem}  "
            f"original {_brl(lot.original_amount)}  saldo {_brl(ledger.balance(lot.id))}  "
            f"{lot.status}  {analise}"
        )
        if lot.divergence:
            linhas.append(f"          divergência: {lot.divergence}")
    linhas.append("")
    for (kind, modality), total in sorted(ledger.totals().items()):
        linhas.append(f"Total {kind}/{modality}: {_brl(total)}")
    return "\n".join(linhas)


def main(argv: list[str] | None = None) -> int:
    import argparse
    import sys

    parser = argparse.ArgumentParser(prog="python -m fiscal.credits")
    parser.add_argument("--file", default=str(default_path()))
    sub = parser.add_subparsers(dest="command", required=True)

    sub.add_parser("show", help="Mostra créditos, saldos e divergências.")

    importar = sub.add_parser("import", help="Importa um relatório histórico JSON.")
    importar.add_argument("--report", required=True)
    importar.add_argument("--actor", required=True)

    sub.add_parser("events", help="Lista o log append-only.")

    args = parser.parse_args(argv)
    store = LedgerStore(args.file)
    try:
        ledger = store.load()
    except CreditsError as error:
        print(f"Livro inválido: {error}", file=sys.stderr)
        return 2

    if args.command == "show":
        print(format_ledger(ledger))
        return 0

    if args.command == "events":
        for event in ledger.events:
            print(f"{event.seq:04d} {event.at.isoformat()} {event.type} {event.hash[:12]}")
        return 0

    try:
        relatorio = HistoricalReport.from_json(
            Path(args.report).read_text(encoding="utf-8")
        )
        resultado = import_report(
            ledger,
            relatorio,
            actor=args.actor,
            at=datetime.now(timezone.utc),
        )
        gravados = store.append(ledger, resultado.ledger)
    except (CreditsError, OSError) as error:
        print(f"Recusado: {error}", file=sys.stderr)
        return 2

    print(format_ledger(resultado.ledger))
    print(f"\nCréditos importados: {len(resultado.imported)}; ignorados: {len(resultado.skipped)}; eventos gravados: {gravados}.")
    return 0


if __name__ == "__main__":  # pragma: no cover
    raise SystemExit(main())
