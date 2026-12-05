"""Testes do núcleo de cálculo da página fiscal (D-060 §10)."""

from __future__ import annotations

import json
import os
from datetime import datetime, timezone
from decimal import Decimal

import pytest

from fiscal.fiscal import (
    ALERT_LEVELS,
    FiscalBook,
    FiscalError,
    format_status,
    from_json,
    history_for,
    load,
    month_total,
    parse_month,
    save,
    set_month_total,
    status_for,
    to_cents,
    to_json,
)

_AT = datetime(2026, 11, 19, 15, 0, tzinfo=timezone.utc)


def _book(total: str = "10000.00", *, month: str = "2026-11") -> FiscalBook:
    return set_month_total(
        FiscalBook(),
        month,
        total,
        operator="operador",
        at=_AT,
        current_month="2026-11",
    )


def test_parse_month_accepts_only_iso_month() -> None:
    assert parse_month("2026-11") == "2026-11"
    for invalido in ("2026-13", "2026-1", "11/2026", ""):
        with pytest.raises(FiscalError, match="Mês inválido"):
            parse_month(invalido)


def test_amounts_are_quantized_and_negative_is_refused() -> None:
    assert to_cents("19500.005") == Decimal("19500.01")
    assert to_cents(1000) == Decimal("1000.00")
    with pytest.raises(FiscalError, match="negativo"):
        to_cents("-1")
    with pytest.raises(FiscalError, match="finito"):
        to_cents("NaN")


def test_first_record_registers_total_and_audit() -> None:
    livro = _book("12000.00")

    assert month_total(livro, "2026-11") == Decimal("12000.00")
    assert len(livro.audit) == 1
    registro = livro.audit[0]
    assert registro.action == "registro"
    assert registro.previous == Decimal("0.00")
    assert registro.current == Decimal("12000.00")
    assert registro.reason is None


def test_status_below_thresholds_shows_distance() -> None:
    status = status_for(_book("12000.00"), "2026-11")

    assert status.crossed == ()
    assert status.remaining[Decimal("19500.00")] == Decimal("7500.00")
    assert status.alerts == ()


def test_status_crosses_first_threshold() -> None:
    status = status_for(_book("19500.00"), "2026-11")

    assert status.crossed == (Decimal("19500.00"),)
    assert status.remaining[Decimal("20000.00")] == Decimal("500.00")
    assert "alcançou R$ 19.500,00" in status.alerts[0]


def test_status_crosses_both_thresholds() -> None:
    status = status_for(_book("20500.00"), "2026-11")

    assert status.crossed == ALERT_LEVELS
    assert all(level in status.crossed for level in ALERT_LEVELS)
    assert len(status.alerts) == 2


def test_closed_month_requires_reason_and_is_marked_as_correction() -> None:
    with pytest.raises(FiscalError, match="motivo"):
        set_month_total(
            FiscalBook(), "2026-10", "100.00",
            operator="operador", at=_AT, current_month="2026-11",
        )

    livro = set_month_total(
        FiscalBook(), "2026-10", "9000.00",
        operator="operador", at=_AT, reason="ajuste de nota", current_month="2026-11",
    )
    assert livro.audit[0].action == "correcao"
    assert livro.audit[0].reason == "ajuste de nota"


def test_correction_records_previous_and_current() -> None:
    livro = _book("10000.00")
    atualizado = set_month_total(
        livro, "2026-11", "15000.00",
        operator="operador", at=_AT, current_month="2026-11",
    )

    ultimo = atualizado.audit[-1]
    assert ultimo.previous == Decimal("10000.00")
    assert ultimo.current == Decimal("15000.00")
    assert history_for(atualizado, "2026-11") == atualizado.audit


def test_month_rollover_starts_at_zero() -> None:
    livro = _book("20000.00")

    status = status_for(livro, "2026-12")

    assert status.gross_sales == Decimal("0.00")
    assert status.crossed == ()


def test_json_round_trip_preserves_values_and_audit() -> None:
    livro = _book("19500.00")
    restaurado = from_json(to_json(livro))

    assert month_total(restaurado, "2026-11") == Decimal("19500.00")
    assert restaurado.audit == livro.audit


def test_json_has_only_the_minimal_allowed_fields() -> None:
    payload = json.loads(to_json(_book("19500.00")))
    texto = json.dumps(payload).lower()

    assert payload["schema"] == "fiscal-v1"
    assert set(payload["months"]["2026-11"]) == {
        "gross_sales", "updated_at", "updated_by"
    }
    for proibido in ("cpf", "ativo", "quantidade", "preco", "operacao", "corretora"):
        assert proibido not in texto


def test_save_and_load_are_atomic_and_missing_file_is_empty(tmp_path) -> None:
    destino = tmp_path / "fiscal" / "livro.json"

    assert load(destino).months == {}

    save(destino, _book("19999.00"))

    assert destino.exists()
    assert not destino.with_name("livro.json.tmp").exists()
    assert month_total(load(destino), "2026-11") == Decimal("19999.00")
    if os.name == "posix":
        assert destino.stat().st_mode & 0o777 == 0o600


def test_month_reference_uses_brazil_time() -> None:
    from fiscal.fiscal import month_of

    # 01/12 às 01:00 UTC ainda é 30/11 às 22:00 em BRT.
    assert month_of(datetime(2026, 12, 1, 1, 0, tzinfo=timezone.utc)) == "2026-11"
    assert month_of(datetime(2026, 12, 1, 4, 0, tzinfo=timezone.utc)) == "2026-12"
    with pytest.raises(FiscalError, match="fuso"):
        month_of(datetime(2026, 12, 1, 1, 0))


def test_save_replaces_a_stale_temp_file_with_restricted_mode(tmp_path) -> None:
    destino = tmp_path / "livro.json"
    temporario = tmp_path / "livro.json.tmp"
    temporario.write_text("resto de execucao interrompida", encoding="utf-8")
    temporario.chmod(0o644)

    save(destino, _book("100.00"))

    assert not temporario.exists()
    if os.name == "posix":
        assert destino.stat().st_mode & 0o777 == 0o600


def test_status_text_mentions_both_levels() -> None:
    texto = format_status(status_for(_book("20500.00"), "2026-11"))

    assert "19.500,00" in texto
    assert "20.000,00" in texto


def test_cli_refuses_closed_month_without_reason_and_records_with_it(tmp_path, capsys) -> None:
    from fiscal.fiscal import main

    livro = str(tmp_path / "livro.json")

    sem_motivo = main([
        "--file", livro, "set", "--month", "2026-10", "--total", "100",
        "--operator", "operador", "--current-month", "2026-11",
    ])
    assert sem_motivo == 2
    assert "motivo" in capsys.readouterr().err

    com_motivo = main([
        "--file", livro, "set", "--month", "2026-10", "--total", "100",
        "--operator", "operador", "--reason", "ajuste", "--current-month", "2026-11",
    ])
    assert com_motivo == 0
    assert "R$ 100,00" in capsys.readouterr().out
