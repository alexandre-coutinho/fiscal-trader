"""Núcleo de cálculo da página fiscal independente (D-060 §10).

A página fiscal é a **fonte única** do acumulado de vendas brutas mensais e
dos alertas de referência de R$ 19.500,00 e R$ 20.000,00. Este módulo entrega
somente o núcleo: cálculo, validação, persistência local e histórico de
alterações. **Não** há interface, autenticação, hospedagem nem cálculo de
imposto — essas partes dependem de especificação própria (D-060 §10).

Limites de dados (minimização):

- guarda apenas o **acumulado do mês** (valor bruto), o mês de referência, a
  data/hora da última atualização e a identificação do operador;
- nunca guarda operação individual, ativo, quantidade, preço, resultado ou
  prejuízo, nem importa arquivo de corretora;
- o operador informa o **total acumulado**, não cada venda: o histórico
  registra alterações de agregado, não operações;
- não calcula imposto, DARF ou obrigação acessória, e não se comunica com o
  motor de sinais, a corretora ou dados de mercado.

Os alertas são informativos: não autorizam, restringem nem interrompem nada.
"""

from __future__ import annotations

import json
import os
import re
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field
from datetime import date, datetime, timezone
from decimal import Decimal, InvalidOperation, ROUND_HALF_UP
from pathlib import Path
from zoneinfo import ZoneInfo

FISCAL_TZ = ZoneInfo("America/Sao_Paulo")
"""Fuso da referência fiscal: o mês civil brasileiro (UTC−3)."""

BRT = FISCAL_TZ
"""Alias público legado: o módulo antigo expunha ``BRT`` (compatibilidade)."""

SCHEMA_VERSION = "fiscal-v1"
"""Versão do formato persistido."""

ALERT_LEVELS: tuple[Decimal, ...] = (Decimal("19500.00"), Decimal("20000.00"))
"""Níveis de referência de vendas brutas mensais (D-060 §10)."""

_MONTH_PATTERN = re.compile(r"^(\d{4})-(0[1-9]|1[0-2])$")
_CENT = Decimal("0.01")


class FiscalError(ValueError):
    """Entrada inválida para o controle fiscal."""


def brl(value: Decimal) -> str:
    """Formata reais no padrão brasileiro."""
    return "R$ " + f"{value:,.2f}".replace(",", "_").replace(".", ",").replace("_", ".")


def parse_month(text: str) -> str:
    """Valida ``AAAA-MM`` e devolve a chave canônica do mês."""
    if not _MONTH_PATTERN.match(text or ""):
        raise FiscalError("Mês inválido; use AAAA-MM.")
    return text


def month_of(instant: datetime) -> str:
    """Mês de referência fiscal de um instante.

    Converte para o fuso brasileiro antes de extrair o mês: às 22h de 30/11 em
    BRT já é 01/12 em UTC, e o mês fiscal continua sendo novembro.
    """
    if instant.tzinfo is None:
        raise FiscalError("Data/hora precisa ter fuso horário.")
    local = instant.astimezone(FISCAL_TZ)
    return f"{local.year:04d}-{local.month:02d}"


def to_cents(value: str | int | float | Decimal) -> Decimal:
    """Converte um valor monetário para duas casas, arredondando meio para cima."""
    try:
        amount = Decimal(str(value))
    except (InvalidOperation, ValueError) as error:
        raise FiscalError(f"Valor inválido: {value!r}.") from error
    if not amount.is_finite():
        raise FiscalError("Valor precisa ser finito.")
    if amount < 0:
        raise FiscalError("O acumulado de vendas não pode ser negativo.")
    return amount.quantize(_CENT, rounding=ROUND_HALF_UP)


@dataclass(frozen=True, slots=True)
class MonthEntry:
    """Acumulado de um mês de referência."""

    month: str
    gross_sales: Decimal
    updated_at: datetime
    updated_by: str


@dataclass(frozen=True, slots=True)
class AuditEntry:
    """Registro de uma alteração de acumulado.

    Guarda o valor anterior e o novo **do agregado**, para atender à exigência
    de registrar o que mudou em período encerrado, sem registrar operações.
    """

    month: str
    action: str  # "registro" ou "correcao"
    operator: str
    at: datetime
    previous: Decimal
    current: Decimal
    reason: str | None = None


@dataclass(frozen=True, slots=True)
class FiscalBook:
    """Livro fiscal: acumulados por mês e histórico de alterações."""

    months: Mapping[str, MonthEntry] = field(default_factory=dict)
    audit: tuple[AuditEntry, ...] = ()


@dataclass(frozen=True, slots=True)
class MonthStatus:
    """Situação de um mês: acumulado, distância até os níveis e alertas."""

    month: str
    gross_sales: Decimal
    remaining: Mapping[Decimal, Decimal]
    crossed: tuple[Decimal, ...]
    alerts: tuple[str, ...]


def month_total(book: FiscalBook, month: str) -> Decimal:
    """Acumulado do mês; zero quando o mês ainda não tem registro."""
    entry = book.months.get(parse_month(month))
    return entry.gross_sales if entry else Decimal("0.00")


def status_for(book: FiscalBook, month: str) -> MonthStatus:
    """Calcula a situação do mês e os alertas informativos."""
    key = parse_month(month)
    total = month_total(book, key)
    remaining = {level: max(level - total, Decimal("0.00")) for level in ALERT_LEVELS}
    crossed = tuple(level for level in ALERT_LEVELS if total >= level)
    alerts = []
    for level in ALERT_LEVELS:
        if total >= level:
            alerts.append(f"Acumulado do mês alcançou {brl(level)}.")
        elif remaining[level] <= Decimal("500.00"):
            alerts.append(f"Faltam {brl(remaining[level])} para {brl(level)}.")
    return MonthStatus(
        month=key,
        gross_sales=total,
        remaining=remaining,
        crossed=crossed,
        alerts=tuple(alerts),
    )


def set_month_total(
    book: FiscalBook,
    month: str,
    total: str | int | float | Decimal,
    *,
    operator: str,
    at: datetime,
    reason: str | None = None,
    current_month: str | None = None,
) -> FiscalBook:
    """Registra o acumulado do mês, exigindo motivo para período encerrado.

    O operador informa o **total acumulado**, não vendas individuais. Mês
    anterior ao mês corrente é período encerrado: a alteração só é aceita com
    ``reason`` e fica marcada como correção no histórico.

    Raises:
        FiscalError: valor inválido, operador vazio, mês inválido ou correção
            de período encerrado sem motivo.
    """
    key = parse_month(month)
    if not (operator or "").strip():
        raise FiscalError("Identificação do operador é obrigatória.")
    if at.tzinfo is None:
        raise FiscalError("Data/hora precisa ter fuso horário.")
    amount = to_cents(total)

    referencia = parse_month(current_month) if current_month else month_of(at)
    encerrado = key < referencia
    motivo = (reason or "").strip()
    if encerrado and not motivo:
        raise FiscalError(
            "Correção de período encerrado exige motivo (quem corrigiu, quando e o que mudou)."
        )

    anterior = month_total(book, key)
    entrada = MonthEntry(
        month=key,
        gross_sales=amount,
        updated_at=at,
        updated_by=operator.strip(),
    )
    registro = AuditEntry(
        month=key,
        action="correcao" if encerrado else "registro",
        operator=operator.strip(),
        at=at,
        previous=anterior,
        current=amount,
        reason=motivo or None,
    )
    meses = dict(book.months)
    meses[key] = entrada
    return FiscalBook(months=meses, audit=book.audit + (registro,))


def history_for(book: FiscalBook, month: str | None = None) -> tuple[AuditEntry, ...]:
    """Histórico de alterações, opcionalmente filtrado por mês."""
    if month is None:
        return book.audit
    key = parse_month(month)
    return tuple(item for item in book.audit if item.month == key)


def _entry_to_json(entry: MonthEntry) -> dict[str, object]:
    return {
        "gross_sales": f"{entry.gross_sales:.2f}",
        "updated_at": entry.updated_at.isoformat(),
        "updated_by": entry.updated_by,
    }


def _audit_to_json(item: AuditEntry) -> dict[str, object]:
    return {
        "month": item.month,
        "action": item.action,
        "operator": item.operator,
        "at": item.at.isoformat(),
        "previous": f"{item.previous:.2f}",
        "current": f"{item.current:.2f}",
        "reason": item.reason,
    }


def to_json(book: FiscalBook) -> str:
    """Serialização determinística do livro fiscal."""
    payload = {
        "schema": SCHEMA_VERSION,
        "months": {key: _entry_to_json(book.months[key]) for key in sorted(book.months)},
        "audit": [_audit_to_json(item) for item in book.audit],
    }
    return json.dumps(payload, ensure_ascii=False, sort_keys=True, indent=2) + "\n"


def from_json(text: str) -> FiscalBook:
    """Reconstrói o livro fiscal a partir do JSON persistido."""
    try:
        payload = json.loads(text)
    except ValueError as error:
        raise FiscalError("Arquivo fiscal inválido.") from error
    if not isinstance(payload, dict) or payload.get("schema") != SCHEMA_VERSION:
        raise FiscalError(f"Formato fiscal não reconhecido; esperado {SCHEMA_VERSION}.")
    meses: dict[str, MonthEntry] = {}
    for key, raw in (payload.get("months") or {}).items():
        meses[parse_month(key)] = MonthEntry(
            month=key,
            gross_sales=to_cents(raw["gross_sales"]),
            updated_at=datetime.fromisoformat(raw["updated_at"]),
            updated_by=str(raw["updated_by"]),
        )
    historico = tuple(
        AuditEntry(
            month=parse_month(raw["month"]),
            action=str(raw["action"]),
            operator=str(raw["operator"]),
            at=datetime.fromisoformat(raw["at"]),
            previous=to_cents(raw["previous"]),
            current=to_cents(raw["current"]),
            reason=raw.get("reason"),
        )
        for raw in payload.get("audit") or ()
    )
    return FiscalBook(months=meses, audit=historico)


def load(path: str | Path) -> FiscalBook:
    """Lê o livro fiscal; arquivo ausente devolve livro vazio."""
    arquivo = Path(path)
    if not arquivo.exists():
        return FiscalBook()
    return from_json(arquivo.read_text(encoding="utf-8"))


def save(path: str | Path, book: FiscalBook) -> None:
    """Grava o livro fiscal atomicamente, sem versionar no Git."""
    arquivo = Path(path)
    arquivo.parent.mkdir(parents=True, exist_ok=True)
    temporario = arquivo.with_name(arquivo.name + ".tmp")
    # O temporário nasce com permissão restrita onde o SO suporta bits POSIX;
    # no Windows a proteção efetiva vem das ACLs NTFS do perfil.
    temporario.unlink(missing_ok=True)
    descritor = os.open(temporario, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(descritor, "w", encoding="utf-8") as handle:
        handle.write(to_json(book))
    os.replace(temporario, arquivo)


def format_status(status: MonthStatus) -> str:
    """Texto curto para conferência manual do mês."""
    linhas = [f"Mês {status.month}: vendas brutas acumuladas {brl(status.gross_sales)}"]
    for level in ALERT_LEVELS:
        if level in status.crossed:
            linhas.append(f"  {brl(level)} — atingido")
        else:
            linhas.append(f"  {brl(level)} — faltam {brl(status.remaining[level])}")
    for alerta in status.alerts:
        linhas.append(f"  ALERTA: {alerta}")
    return "\n".join(linhas)


def main(argv: Sequence[str] | None = None) -> int:
    """CLI do núcleo fiscal: ``show``, ``set`` e ``history``."""
    import argparse

    from fiscal.paths import DEFAULT_ROOT

    padrao = DEFAULT_ROOT.parent / "fiscal" / "livro.json"
    parser = argparse.ArgumentParser(prog="python -m fiscal.fiscal")
    parser.add_argument("--file", default=str(padrao), help=f"Livro fiscal (padrão: {padrao}).")
    sub = parser.add_subparsers(dest="command", required=True)

    mostrar = sub.add_parser("show", help="Mostra a situação do mês.")
    mostrar.add_argument("--month", required=True)

    definir = sub.add_parser("set", help="Registra o acumulado do mês.")
    definir.add_argument("--month", required=True)
    definir.add_argument("--total", required=True, help="Total acumulado de vendas brutas.")
    definir.add_argument("--operator", required=True)
    definir.add_argument("--reason", default=None, help="Obrigatório para mês encerrado.")
    definir.add_argument("--current-month", default=None, help="Mês corrente (padrão: hoje).")

    historico = sub.add_parser("history", help="Mostra o histórico de alterações.")
    historico.add_argument("--month", default=None)

    args = parser.parse_args(list(argv) if argv is not None else None)
    livro = load(args.file)

    if args.command == "show":
        print(format_status(status_for(livro, args.month)))
        return 0

    if args.command == "history":
        itens = history_for(livro, args.month)
        if not itens:
            print("Sem alterações registradas.")
            return 0
        for item in itens:
            print(
                f"{item.at.isoformat()} {item.month} {item.action} por {item.operator}: "
                f"{brl(item.previous)} -> {brl(item.current)}"
                + (f" ({item.reason})" if item.reason else "")
            )
        return 0

    import sys

    try:
        atualizado = set_month_total(
            livro,
            args.month,
            args.total,
            operator=args.operator,
            at=datetime.now(timezone.utc),
            reason=args.reason,
            current_month=args.current_month,
        )
    except FiscalError as error:
        print(f"Recusado: {error}", file=sys.stderr)
        return 2
    save(args.file, atualizado)
    print(format_status(status_for(atualizado, args.month)))
    return 0


if __name__ == "__main__":  # pragma: no cover
    raise SystemExit(main())
