"""Teste de concorrencia da RPC v3 (A2.46).

Executa SOMENTE contra PostgreSQL local. O host precisa ser 127.0.0.1,
localhost ou ::1; qualquer outro destino e recusado antes de conectar.

Uso:
    A16_DB_URL=postgresql://postgres:test@127.0.0.1:55432/fiscal_test \
      python fiscal/supabase/tests/fiscal_10_v3_concurrency.py
"""

from __future__ import annotations

import json
import os
import sys
import threading
import uuid
from urllib.parse import urlparse

import psycopg
from psycopg.types.json import Jsonb

DB_URL = os.environ.get(
    "A16_DB_URL", "postgresql://postgres:postgres@127.0.0.1:54322/postgres"
)
OWNER = "00000000-0000-0000-0000-00000000000a"
BROKER = "a1000000-0000-0000-0000-000000000001"
ACCOUNT = "a2000000-0000-0000-0000-000000000001"
TICKER = "PETR4"
RUN = uuid.uuid4().hex[:8]

failures: list[str] = []
lock = threading.Lock()


def check(cond: bool, msg: str) -> None:
    if cond:
        print(f"OK: {msg}")
    else:
        with lock:
            failures.append(msg)
        print(f"FALHOU: {msg}")


def assert_local(url: str) -> None:
    parsed = urlparse(url)
    host = (parsed.hostname or "").lower()
    if host not in {"127.0.0.1", "localhost", "::1"}:
        raise SystemExit(f"RECUSADO: destino nao local: {host or '<vazio>'}")


def content(note_number: str, line_uuid: str, lineage_uuid: str) -> dict:
    return {
        "schema": "fiscal-nota-v3",
        "header": {
            "account_id": ACCOUNT,
            "account_label": "conta A",
            "broker_id": BROKER,
            "irrf_section_status": "ausente",
            "market": "a_vista",
            "mode": "acoes_a_vista",
            "note_lineage_id": None,
            "note_number": note_number,
            "note_sheet": 1,
            "source": "manual",
            "source_import_id": None,
            "trade_date": "2026-12-10",
        },
        "summary": {
            "gross_value": 100.0,
            "total_conference": None,
            "total_costs": 0.0,
            "total_net": 100.0,
            "total_purchases": 0.0,
            "total_sales": 100.0,
        },
        "lines": [
            {
                "client_line_id": line_uuid,
                "direction": "C",
                "executed_at": None,
                "execution_time_status": "nao_informada",
                "gross_value": 100.0,
                "line_lineage_id": lineage_uuid,
                "line_number": 1,
                "lot_type": None,
                "market": "a_vista",
                "modality_original": None,
                "operational_strategy": "swing_trade",
                "position_group_key": None,
                "price": 100.0,
                "quantity": 1,
                "side": "venda",
                "supersedes_line_id": None,
                "tax_modality": "nao_classificado",
                "ticker": TICKER,
            }
        ],
    }


def cost(item_key: str, amount: int) -> list[dict]:
    return [
        {
            "item_key": item_key,
            "item_kind": "folha",
            "original_label": "Custo",
            "read_status": "ausente",
            "financial_reconciliation_treatment": "pendente",
            "tax_cost_treatment": "pendente_validacao",
            "amount_cents": amount,
            "direction": "D",
        }
    ]


def call(conn: psycopg.Connection, client_id: str, payload: dict, costs: list[dict]):
    with conn.cursor() as cur:
        cur.execute(
            "select set_config('request.jwt.claim.sub', %s, true)", (OWNER,)
        )
        cur.execute(
            "select set_config('request.jwt.claims', %s, true)",
            (json.dumps({"sub": OWNER, "role": "authenticated"}),),
        )
        cur.execute("set local role authenticated")
        cur.execute(
            """
            select fiscal.create_note_v3(
                %s, %s, %s, '[]'::jsonb, '[]'::jsonb, '[]'::jsonb,
                '[]'::jsonb, '[]'::jsonb, null, null, '[]'::jsonb
            )
            """,
            (client_id, Jsonb(payload), Jsonb(costs)),
        )
        return cur.fetchone()[0]


def count(conn: psycopg.Connection, client_id: str) -> tuple[int, int, int]:
    with conn.cursor() as cur:
        cur.execute("select count(*) from fiscal.notes where client_id = %s", (client_id,))
        notes = cur.fetchone()[0]
        cur.execute(
            "select count(*) from fiscal.trades t join fiscal.notes n on n.id=t.note_id where n.client_id=%s",
            (client_id,),
        )
        trades = cur.fetchone()[0]
        cur.execute(
            "select count(*) from fiscal.note_cost_items i join fiscal.notes n on n.id=i.note_id where n.client_id=%s",
            (client_id,),
        )
        items = cur.fetchone()[0]
    return notes, trades, items


def fixtures() -> None:
    with psycopg.connect(DB_URL, autocommit=True) as conn:
        with conn.cursor() as cur:
            cur.execute(
                "insert into fiscal.brokers (id, owner_id, name) values (%s,%s,'A') on conflict do nothing",
                (BROKER, OWNER),
            )
            cur.execute(
                "insert into fiscal.accounts (id, owner_id, broker_id, label) values (%s,%s,%s,'A') on conflict do nothing",
                (ACCOUNT, OWNER, BROKER),
            )
            cur.execute(
                "insert into fiscal.instruments (ticker, asset_category) values (%s,'acao') on conflict do nothing",
                (TICKER,),
            )


def test_same_payload_concurrent() -> None:
    client_id = str(uuid.uuid4())
    number = f"V3-CONC-{RUN}"
    line = str(uuid.uuid4())
    lineage = str(uuid.uuid4())
    payload = content(number, line, lineage)
    costs = cost("c1", 100)
    barrier = threading.Barrier(2)
    results: list[dict] = []

    def worker() -> None:
        with psycopg.connect(DB_URL) as conn:
            try:
                barrier.wait(timeout=10)
                results.append(call(conn, client_id, payload, costs))
            except Exception as exc:  # noqa: BLE001
                with lock:
                    results.append({"error": str(exc)})

    threads = [threading.Thread(target=worker) for _ in range(2)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()

    statuses = sorted(str(item.get("status")) for item in results)
    check(statuses == ["created", "replayed"], "concorrencia: um created e um replayed")
    with psycopg.connect(DB_URL) as conn:
        check(count(conn, client_id) == (1, 1, 1), "concorrencia: uma nota, uma trade, um custo")


def test_components_conflict() -> None:
    client_id = str(uuid.uuid4())
    line = str(uuid.uuid4())
    lineage = str(uuid.uuid4())
    payload = content(f"V3-COMP-{RUN}", line, lineage)
    with psycopg.connect(DB_URL) as conn:
        first = call(conn, client_id, payload, cost("c1", 100))
        conn.commit()
        check(first.get("status") == "created", "componentes: primeiro envio criado")
        replay = call(conn, client_id, payload, cost("c1", 100))
        conn.commit()
        check(replay.get("status") == "replayed", "componentes: reenvio identico replay")
        try:
            call(conn, client_id, payload, cost("c1", 101))
            check(False, "componentes: divergencia deveria falhar")
        except Exception as exc:  # noqa: BLE001
            check("componentes" in str(exc).lower() or "conflito" in str(exc).lower(),
                  "componentes: divergencia rejeitada")
            conn.rollback()
        check(count(conn, client_id) == (1, 1, 1), "componentes: sem gravacao parcial")


def test_same_content_other_components_and_client() -> None:
    line = str(uuid.uuid4())
    lineage = str(uuid.uuid4())
    payload = content(f"V3-COMP2-{RUN}", line, lineage)
    client_a = str(uuid.uuid4())
    client_b = str(uuid.uuid4())
    with psycopg.connect(DB_URL) as conn:
        call(conn, client_a, payload, cost("a", 100))
        conn.commit()
        try:
            call(conn, client_b, payload, cost("b", 101))
            check(False, "mesmo conteudo/componentes diferentes deveria falhar")
        except Exception as exc:  # noqa: BLE001
            check("conflito" in str(exc).lower(), "mesmo conteudo/componentes diferentes rejeitado")
            conn.rollback()
        check(count(conn, client_a) == (1, 1, 1), "primeiro cliente preservado")


def main() -> int:
    assert_local(DB_URL)
    fixtures()
    test_same_payload_concurrent()
    test_components_conflict()
    test_same_content_other_components_and_client()
    if failures:
        print(f"FALHAS: {len(failures)}")
        for failure in failures:
            print(f" - {failure}")
        return 1
    print("Todos os testes de concorrencia v3 passaram.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
