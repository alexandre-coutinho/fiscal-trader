"""Testes dos créditos fiscais históricos (Unidade 3, D-072)."""

from __future__ import annotations

import json
import os
import stat
from dataclasses import replace
from datetime import date, datetime, timezone
from decimal import Decimal
from pathlib import Path

import pytest

from fiscal.credits import (
    CreditLedger,
    CreditsError,
    DeclaredTotal,
    HistoricalEntry,
    HistoricalReport,
    LedgerStore,
    format_ledger,
    import_report,
)

QUANDO = datetime(2026, 11, 20, 12, 0, tzinfo=timezone.utc)
FIXTURE = Path(__file__).parent / "fixtures" / "creditos-2019.json"


def _report() -> HistoricalReport:
    return HistoricalReport.from_json(FIXTURE.read_text(encoding="utf-8"))


def _ledger() -> CreditLedger:
    return import_report(
        CreditLedger.empty(), _report(), actor="operador", at=QUANDO
    ).ledger


def _lot_by(lot: CreditLedger, **campos):
    for item in lot.lots.values():
        if all(getattr(item, chave) == valor for chave, valor in campos.items()):
            return item
    raise AssertionError(f"crédito não encontrado: {campos}")


def _homologado(ledger: CreditLedger, lot_id: str) -> CreditLedger:
    atualizado = ledger.homologate(
        lot_id,
        evidence_reference="Declaração IRPF 2020 arquivada pelo operador",
        at=QUANDO,
        actor="operador",
    )
    return atualizado.set_compatibility(
        lot_id,
        compatible=True,
        reference="Parecer fiscal 001",
        note="Prejuízo de day trade compensável com day trade.",
        at=QUANDO,
        actor="operador",
    )


# -- importação -------------------------------------------------------------


def test_fixture_e_explicitamente_sintetico() -> None:
    referencia = _report().reference.casefold()

    assert "sintético" in referencia
    assert "fictícios" in referencia


def test_importa_sete_creditos_todos_pendentes() -> None:
    ledger = _ledger()

    assert len(ledger.lots) == 7
    assert all(lot.status == "pendente_conciliacao" for lot in ledger.lots.values())
    assert all(lot.requires_analysis for lot in ledger.lots.values())
    assert all(lot.evidence_reference is None for lot in ledger.lots.values())


def test_prejuizo_de_day_trade_soma_o_saldo_declarado() -> None:
    ledger = _ledger()

    assert ledger.totals()[("prejuizo", "day_trade")] == Decimal("5000.00")
    mensal = _lot_by(ledger, origin_year=2019, origin_month=4)
    assert mensal.original_amount == Decimal("1120.25")
    assert ledger.balance(mensal.id) == Decimal("1120.25")


def test_prejuizo_anterior_nao_inventa_ano_e_preserva_divergencia() -> None:
    ledger = _ledger()
    anterior = _lot_by(ledger, origin_year=None)

    assert anterior.original_amount == Decimal("2517.43")
    assert anterior.origin_month is None
    assert anterior.market == "futuro"
    assert anterior.asset_category == "futuro_indice"
    assert "Sem Informações" in anterior.divergence
    assert "não comprovados" in anterior.divergence


def test_irrf_fica_separado_do_prejuizo() -> None:
    ledger = _ledger()

    assert ledger.totals()[("irrf", "day_trade")] == Decimal("12.34")
    assert ledger.totals()[("irrf", "comum")] == Decimal("5.67")
    assert ("prejuizo", "comum") not in ledger.totals()


def test_reimportacao_e_idempotente() -> None:
    primeiro = import_report(CreditLedger.empty(), _report(), actor="operador", at=QUANDO)
    segundo = import_report(primeiro.ledger, _report(), actor="operador", at=QUANDO)

    assert len(primeiro.imported) == 7
    assert segundo.imported == ()
    assert len(segundo.skipped) == 7
    assert len(segundo.ledger.lots) == 7
    assert len(segundo.ledger.events) == len(primeiro.ledger.events)


def test_mesmo_credito_com_valor_diferente_e_conflito() -> None:
    ledger = _ledger()
    original = _report()
    conflito = replace(
        original,
        entries=(replace(original.entries[0], amount=Decimal("1.00")),),
        declared_totals=(),
    )

    with pytest.raises(CreditsError, match="Conflito"):
        import_report(ledger, conflito, actor="operador", at=QUANDO)


def test_total_declarado_divergente_recusa_a_importacao_inteira() -> None:
    ledger = CreditLedger.empty()
    original = _report()
    errado = replace(
        original,
        declared_totals=(
            DeclaredTotal("prejuizo", "day_trade", Decimal("1.00"), "2019-12"),
        ),
    )

    with pytest.raises(CreditsError, match="não confere"):
        import_report(ledger, errado, actor="operador", at=QUANDO)
    assert ledger.events == ()


def test_categoria_ou_modalidade_invalida_e_recusada() -> None:
    with pytest.raises(CreditsError, match="Categoria"):
        import_report(
            CreditLedger.empty(),
            replace(
                _report(),
                entries=(replace(_report().entries[0], asset_category="cripto"),),
                declared_totals=(),
            ),
            actor="operador",
            at=QUANDO,
        )


# -- uso do crédito ---------------------------------------------------------


def test_credito_pendente_nao_pode_ser_utilizado() -> None:
    ledger = _ledger()
    prejuizo = _lot_by(ledger, origin_year=2019, origin_month=4)

    with pytest.raises(CreditsError, match="pendente"):
        ledger.utilize(
            prejuizo.id,
            "100.00",
            competence_month="2026-11",
            reason="Compensação",
            at=QUANDO,
            actor="operador",
        )


def test_relato_de_origem_nao_homologa_o_proprio_credito() -> None:
    ledger = _ledger()
    prejuizo = _lot_by(ledger, origin_year=2019, origin_month=4)

    with pytest.raises(CreditsError, match="não é evidência"):
        ledger.homologate(
            prejuizo.id,
            evidence_reference=prejuizo.source_reference,
            at=QUANDO,
            actor="operador",
        )


def test_homologado_sem_analise_ainda_nao_pode_ser_usado() -> None:
    ledger = _ledger()
    prejuizo = _lot_by(ledger, origin_year=2019, origin_month=4)
    homologado = ledger.homologate(
        prejuizo.id,
        evidence_reference="Declaração IRPF 2020 arquivada",
        at=QUANDO,
        actor="operador",
    )

    with pytest.raises(CreditsError, match="análise"):
        homologado.utilize(
            prejuizo.id,
            "100.00",
            competence_month="2026-11",
            reason="Compensação",
            at=QUANDO,
            actor="operador",
        )


def test_utilizacao_reduz_o_saldo_e_estorno_restaura() -> None:
    ledger = _ledger()
    prejuizo = _lot_by(ledger, origin_year=2019, origin_month=4)
    pronto = _homologado(ledger, prejuizo.id)

    usado = pronto.utilize(
        prejuizo.id,
        "1000.00",
        competence_month="2026-11",
        reason="Compensação de ganho em day trade",
        at=QUANDO,
        actor="operador",
    )
    assert usado.balance(prejuizo.id) == Decimal("120.25")
    assert usado.totals()[("prejuizo", "day_trade")] == Decimal("4000.00")

    movimento = usado.movements[-1]
    estornado = usado.reverse(
        movimento.id, reason="Compensação indevida", at=QUANDO, actor="operador"
    )
    assert estornado.balance(prejuizo.id) == Decimal("1120.25")
    with pytest.raises(CreditsError, match="já estornado"):
        estornado.reverse(
            movimento.id, reason="Repetição", at=QUANDO, actor="operador"
        )


def test_utilizacao_maior_que_o_saldo_e_recusada() -> None:
    ledger = _ledger()
    prejuizo = _lot_by(ledger, origin_year=2019, origin_month=4)
    pronto = _homologado(ledger, prejuizo.id)

    with pytest.raises(CreditsError, match="Saldo insuficiente"):
        pronto.utilize(
            prejuizo.id,
            "1120.26",
            competence_month="2026-11",
            reason="Compensação",
            at=QUANDO,
            actor="operador",
        )


def test_inclusao_nao_pode_ser_estornada() -> None:
    ledger = _ledger()
    prejuizo = _lot_by(ledger, origin_year=2019, origin_month=4)
    inclusao = next(
        movement
        for movement in ledger.movements
        if movement.credit_id == prejuizo.id and movement.kind == "inclusao"
    )

    with pytest.raises(CreditsError, match="Somente utilização"):
        ledger.reverse(
            inclusao.id, reason="Erro", at=QUANDO, actor="operador"
        )


def test_analise_incompativel_rejeita_o_credito_e_impede_uso() -> None:
    ledger = _ledger()
    prejuizo = _lot_by(ledger, origin_year=2019, origin_month=4)
    homologado = ledger.homologate(
        prejuizo.id,
        evidence_reference="Declaração IRPF 2020 arquivada",
        at=QUANDO,
        actor="operador",
    )
    rejeitado = homologado.set_compatibility(
        prejuizo.id,
        compatible=False,
        reference="Parecer fiscal 002",
        note="Prejuízo de futuro não compensa com ações neste caso.",
        at=QUANDO,
        actor="operador",
    )

    assert rejeitado.lots[prejuizo.id].status == "rejeitado"
    assert "Incompatível" in rejeitado.lots[prejuizo.id].divergence
    with pytest.raises(CreditsError, match="rejeitado"):
        rejeitado.utilize(
            prejuizo.id,
            "100.00",
            competence_month="2026-11",
            reason="Compensação",
            at=QUANDO,
            actor="operador",
        )


def test_analise_fica_registrada_nas_observacoes() -> None:
    ledger = _ledger()
    prejuizo = _lot_by(ledger, origin_year=2019, origin_month=4)
    pronto = _homologado(ledger, prejuizo.id)

    assert "Parecer fiscal 001" in pronto.lots[prejuizo.id].notes


# -- persistência -----------------------------------------------------------


def test_store_grava_e_reconstroi_o_mesmo_estado(tmp_path: Path) -> None:
    caminho = tmp_path / "creditos.jsonl"
    store = LedgerStore(caminho)
    ledger = _ledger()
    assert store.append(CreditLedger.empty(), ledger) == len(ledger.events)

    recarregado = store.load()
    assert len(recarregado.lots) == 7
    assert recarregado.totals() == ledger.totals()
    assert recarregado.events == ledger.events
    if os.name == "posix":
        assert stat.S_IMODE(caminho.stat().st_mode) == 0o600


def test_store_nao_duplica_eventos_ja_gravados(tmp_path: Path) -> None:
    caminho = tmp_path / "creditos.jsonl"
    store = LedgerStore(caminho)
    ledger = _ledger()
    store.append(CreditLedger.empty(), ledger)

    assert store.append(ledger, ledger) == 0

    segundo = import_report(store.load(), _report(), actor="operador", at=QUANDO)
    assert store.append(store.load(), segundo.ledger) == 0


def test_store_recusa_arquivo_alterado(tmp_path: Path) -> None:
    caminho = tmp_path / "creditos.jsonl"
    store = LedgerStore(caminho)
    store.append(CreditLedger.empty(), _ledger())

    linhas = caminho.read_text(encoding="utf-8").splitlines()
    linhas[0] = linhas[0].replace("2517.43", "3517.43")
    caminho.write_text("\n".join(linhas) + "\n", encoding="utf-8")

    with pytest.raises(CreditsError, match="alterado"):
        store.load()


def test_store_recusa_lotes_fora_de_ordem(tmp_path: Path) -> None:
    caminho = tmp_path / "creditos.jsonl"
    store = LedgerStore(caminho)
    primeiro = _ledger()
    store.append(CreditLedger.empty(), primeiro)

    segundo = import_report(
        primeiro,
        HistoricalReport(
            "Relatório 2020",
            "relato_operador",
            (
                HistoricalEntry(
                    kind="prejuizo",
                    modality="day_trade",
                    asset_category="futuro_indice",
                    market="futuro",
                    amount=Decimal("100.00"),
                    origin_year=2020,
                    origin_month=3,
                ),
            ),
        ),
        actor="operador",
        at=QUANDO,
    )
    store.append(primeiro, segundo.ledger)
    assert len(caminho.read_text(encoding="utf-8").splitlines()) == 2

    linhas = caminho.read_text(encoding="utf-8").splitlines()
    caminho.write_text("\n".join(reversed(linhas)) + "\n", encoding="utf-8")

    with pytest.raises(CreditsError):
        store.load()


def test_store_descarta_cauda_de_lote_interrompido(tmp_path: Path) -> None:
    caminho = tmp_path / "creditos.jsonl"
    store = LedgerStore(caminho)
    store.append(CreditLedger.empty(), _ledger())
    with caminho.open("a", encoding="utf-8") as handle:
        handle.write('{"batch": 2, "events": [{"seq": 15')

    recarregado = store.load()
    assert len(recarregado.lots) == 7
    assert len(recarregado.events) == 14


def test_formato_mostra_divergencia_e_totais() -> None:
    texto = format_ledger(_ledger())

    assert "divergência:" in texto
    assert "Total prejuizo/day_trade: R$ 5.000,00" in texto
    assert "Total irrf/day_trade: R$ 12,34" in texto


def test_mes_sem_ano_e_recusado() -> None:
    with pytest.raises(CreditsError, match="ano de origem"):
        import_report(
            CreditLedger.empty(),
            replace(
                _report(),
                entries=(
                    replace(
                        _report().entries[1], origin_year=None, origin_month=4
                    ),
                ),
                declared_totals=(),
            ),
            actor="operador",
            at=QUANDO,
        )


def test_credito_novo_nao_pode_nascer_homologado(novas: bool = True) -> None:
    from fiscal.credits import CreditLot

    base = dict(
        id="00000000-0000-0000-0000-000000000001",
        kind="prejuizo",
        modality="day_trade",
        asset_category="futuro_indice",
        market="futuro",
        original_amount=Decimal("100.00"),
        source_kind="relato_operador",
        source_reference="Relato",
        created_at=QUANDO,
    )
    for invalido in (
        CreditLot(**base, status="homologado", evidence_reference="doc"),
        CreditLot(**base, requires_analysis=False),
        CreditLot(**base, evidence_reference="doc"),
    ):
        with pytest.raises(CreditsError, match="nascer pendente"):
            CreditLedger.empty().create_lot(invalido)


def test_log_sem_inclusao_e_recusado() -> None:
    ledger = _ledger()
    with pytest.raises(CreditsError, match="inclusão única"):
        CreditLedger.from_events(ledger.events[:1])


def test_reimportar_relatorio_antigo_apos_credito_posterior() -> None:
    ledger = _ledger()
    posterior = import_report(
        ledger,
        HistoricalReport(
            "Relatório 2020",
            "relato_operador",
            (
                HistoricalEntry(
                    kind="prejuizo",
                    modality="day_trade",
                    asset_category="futuro_indice",
                    market="futuro",
                    amount=Decimal("100.00"),
                    origin_year=2020,
                    origin_month=3,
                ),
            ),
        ),
        actor="operador",
        at=QUANDO,
    ).ledger

    repetido = import_report(posterior, _report(), actor="operador", at=QUANDO)
    assert len(repetido.skipped) == 7
    assert len(repetido.imported) == 0


def test_credito_posterior_ao_as_of_e_recusado() -> None:
    original = _report()
    posterior = replace(
        original,
        entries=(
            replace(
                original.entries[1],
                origin_year=2020,
                origin_month=3,
            ),
        ),
    )
    with pytest.raises(CreditsError, match="posterior ao total declarado"):
        import_report(
            CreditLedger.empty(), posterior, actor="operador", at=QUANDO
        )


def test_as_of_invalido_e_recusado() -> None:
    bruto = json.loads(FIXTURE.read_text(encoding="utf-8"))
    bruto["declared_totals"][0]["as_of"] = "2019-13"
    with pytest.raises(CreditsError, match="Mês inválido"):
        HistoricalReport.from_json(json.dumps(bruto))


def test_store_repara_cauda_interrompida_e_aceita_novo_lote(tmp_path: Path) -> None:
    caminho = tmp_path / "creditos.jsonl"
    store = LedgerStore(caminho)
    primeiro = _ledger()
    store.append(CreditLedger.empty(), primeiro)
    with caminho.open("a", encoding="utf-8") as handle:
        handle.write('{"batch": 2, "events": [{"seq": 15')

    assert len(store.load().lots) == 7
    assert not caminho.read_text(encoding="utf-8").endswith('{"seq": 15')

    segundo = import_report(
        primeiro,
        HistoricalReport(
            "Relatório 2020",
            "relato_operador",
            (
                HistoricalEntry(
                    kind="prejuizo",
                    modality="day_trade",
                    asset_category="futuro_indice",
                    market="futuro",
                    amount=Decimal("100.00"),
                    origin_year=2020,
                    origin_month=3,
                ),
            ),
        ),
        actor="operador",
        at=QUANDO,
    )
    store.append(primeiro, segundo.ledger)
    assert len(store.load().lots) == 8


def test_relatorio_sem_schema_e_recusado() -> None:
    with pytest.raises(CreditsError, match="schema"):
        HistoricalReport.from_json(json.dumps({"entries": []}))
