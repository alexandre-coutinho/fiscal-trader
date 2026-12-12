"""Testes locais A1.6: replay por timeout simulado e concorrencia.

Executa SOMENTE contra um PostgreSQL/Supabase local. O host da URL precisa ser
127.0.0.1, localhost ou ::1; qualquer outro destino e recusado antes de conectar.

Uso:
    .venv\\Scripts\\python.exe fiscal/supabase/tests/fiscal_08_a16_concurrency.py

Variavel opcional:
    A16_DB_URL=postgresql://postgres:postgres@127.0.0.1:54322/postgres

Os dados de fixture e as notas de concorrencia ficam no banco local descartavel.
"""

from __future__ import annotations

import json
import os
import sys
import threading
import time
import uuid
from urllib.parse import urlparse

import psycopg
from psycopg.types.json import Jsonb

DB_URL = os.environ.get(
    "A16_DB_URL", "postgresql://postgres:postgres@127.0.0.1:54322/postgres"
)

A = "00000000-0000-0000-0000-00000000000a"
B = "00000000-0000-0000-0000-00000000000b"
BROKER_A = "a1000000-0000-0000-0000-000000000001"
ACCOUNT_A = "a2000000-0000-0000-0000-000000000001"
BROKER_B = "b1000000-0000-0000-0000-000000000001"
ACCOUNT_B = "b2000000-0000-0000-0000-000000000001"
TICKER = "WDO F27"
TRADE_DATE = "2026-12-03"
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
    print(f"Destino local confirmado: {host}:{parsed.port or 5432}")


def content(note_number: str, uuids: list[str], prices: list[float] | None = None) -> dict:
    prices = prices or [10.0] * len(uuids)
    lines = []
    for index, (line_uuid, price) in enumerate(zip(uuids, prices), start=1):
        lines.append(
            {
                "line_number": index,
                "client_line_id": line_uuid,
                "ticker": TICKER,
                "side": "compra",
                "direction": "D",
                "quantity": 1,
                "price": price,
                "gross_value": price,
                "fees": 0,
                "irrf": 0,
                "modality": "day_trade",
            }
        )
    total = sum(prices)
    return {
        "schema": "fiscal-nota-v2",
        "header": {
            "trade_date": TRADE_DATE,
            "note_number": note_number,
            "note_sheet": 1,
            "mode": "day_trade_futuros",
            "broker_id": BROKER_A,
            "account_id": ACCOUNT_A,
        },
        "summary": {
            "gross_value": total,
            "total_costs": 0,
            "total_net": total,
            "irrf": 0,
            "irrf_day_trade": 0,
            "total_conference": total,
        },
        "lines": lines,
    }


def set_auth(cur: psycopg.Cursor, user: str) -> None:
    cur.execute("set local role authenticated")
    cur.execute("select set_config('request.jwt.claim.sub', %s, true)", (user,))
    cur.execute(
        "select set_config('request.jwt.claims', %s, true)",
        (json.dumps({"sub": user, "role": "authenticated"}),),
    )


def create_note(cur: psycopg.Cursor, client_id: str, payload: dict):
    cur.execute(
        "select fiscal.create_note(%s, %s::jsonb)",
        (client_id, Jsonb(payload)),
    )
    value = cur.fetchone()[0]
    return value if isinstance(value, dict) else json.loads(value)


def note_counts(conn: psycopg.Connection, client_id: str) -> tuple[int, int]:
    with conn.cursor() as cur:
        cur.execute(
            "select count(*) from fiscal.notes where owner_id = %s and client_id = %s",
            (A, client_id),
        )
        notes = cur.fetchone()[0]
        cur.execute(
            """
            select count(*)
              from fiscal.trades t
              join fiscal.notes n on n.id = t.note_id and n.owner_id = t.owner_id
             where n.owner_id = %s and n.client_id = %s
            """,
            (A, client_id),
        )
        trades = cur.fetchone()[0]
    return notes, trades


def setup_fixtures() -> None:
    with psycopg.connect(DB_URL, autocommit=True) as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                insert into fiscal.instruments (ticker, asset_category, expiry_date)
                values ('WDO F27', 'futuro_dolar', '2027-01-04')
                on conflict do nothing
                """
            )
            cur.execute(
                """
                insert into fiscal.brokers (id, owner_id, name)
                values (%s, %s, 'Corretora A A16')
                on conflict do nothing
                """,
                (BROKER_A, A),
            )
            cur.execute(
                """
                insert into fiscal.brokers (id, owner_id, name)
                values (%s, %s, 'Corretora B A16')
                on conflict do nothing
                """,
                (BROKER_B, B),
            )
            cur.execute(
                """
                insert into fiscal.accounts (id, owner_id, broker_id, label)
                values (%s, %s, %s, 'conta A A16')
                on conflict do nothing
                """,
                (ACCOUNT_A, A, BROKER_A),
            )
            cur.execute(
                """
                insert into fiscal.accounts (id, owner_id, broker_id, label)
                values (%s, %s, %s, 'conta B A16')
                on conflict do nothing
                """,
                (ACCOUNT_B, B, BROKER_B),
            )


def setup_timeout_note() -> tuple[str, dict, dict]:
    client_id = str(uuid.uuid4())
    line_uuid = str(uuid.uuid4())
    payload = content(
        f"A16-RLS-{RUN}",
        [line_uuid],
        [10.0],
    )
    with psycopg.connect(DB_URL) as conn:
        with conn.cursor() as cur:
            set_auth(cur, A)
            result = create_note(cur, client_id, payload)
        conn.commit()
    check(result.get("status") == "created", "setup: nota A16-RLS criada")
    check(
        (result.get("line_ids") or [{}])[0].get("client_line_id") == line_uuid,
        "setup: UUID v2 preservado",
    )
    return client_id, payload, result


def test_timeout_replay(client_id: str, payload: dict, original: dict) -> None:
    with psycopg.connect(DB_URL) as conn:
        with conn.cursor() as cur:
            set_auth(cur, A)
            replay = create_note(cur, client_id, payload)
        conn.commit()
    check(replay.get("replayed") is True, "timeout simulado: replay sinalizado")
    check(replay.get("id") == original.get("id"), "timeout simulado: mesmo id")
    check(
        replay.get("line_ids") == original.get("line_ids"),
        "timeout simulado: mesmos line_ids",
    )
    with psycopg.connect(DB_URL) as conn:
        notes, trades = note_counts(conn, client_id)
    check(notes == 1, "timeout simulado: sem nota duplicada")
    check(trades == 1, "timeout simulado: sem trade duplicada")


def test_same_client_concurrent() -> None:
    client_id = str(uuid.uuid4())
    payload = content(
        f"A16-SAME-CLIENT-{RUN}",
        [str(uuid.uuid4())],
        [10.0],
    )
    inserted = threading.Event()
    second_started = threading.Event()
    results: dict[str, object] = {}

    def first() -> None:
        try:
            with psycopg.connect(DB_URL) as conn:
                with conn.cursor() as cur:
                    cur.execute("begin")
                    set_auth(cur, A)
                    results["first"] = create_note(cur, client_id, payload)
                    inserted.set()
                    second_started.wait(timeout=15)
                    time.sleep(1.0)
                conn.commit()
        except Exception as exc:  # noqa: BLE001
            results["first_error"] = f"{type(exc).__name__}: {exc}"
            inserted.set()

    def second() -> None:
        try:
            inserted.wait(timeout=15)
            with psycopg.connect(DB_URL) as conn:
                with conn.cursor() as cur:
                    cur.execute("begin")
                    set_auth(cur, A)
                    second_started.set()
                    results["second"] = create_note(cur, client_id, payload)
                conn.commit()
        except Exception as exc:  # noqa: BLE001
            results["second_error"] = f"{type(exc).__name__}: {exc}"
            second_started.set()

    t1 = threading.Thread(target=first, name="same-client-1")
    t2 = threading.Thread(target=second, name="same-client-2")
    t1.start()
    t2.start()
    t1.join(timeout=30)
    t2.join(timeout=30)

    first_result = results.get("first")
    second_result = results.get("second")
    check(isinstance(first_result, dict) and first_result.get("status") == "created",
          "concorrencia mesmo client_id: primeira criou")
    check(isinstance(second_result, dict) and second_result.get("replayed") is True,
          "concorrencia mesmo client_id: segunda fez replay")
    if isinstance(first_result, dict) and isinstance(second_result, dict):
        check(first_result.get("id") == second_result.get("id"),
              "concorrencia mesmo client_id: mesmo id")
        check(first_result.get("line_ids") == second_result.get("line_ids"),
              "concorrencia mesmo client_id: mesmos line_ids")
    check("first_error" not in results, "concorrencia mesmo client_id: sem erro na primeira")
    check("second_error" not in results, "concorrencia mesmo client_id: sem erro na segunda")
    with psycopg.connect(DB_URL) as conn:
        notes, trades = note_counts(conn, client_id)
    check(notes == 1, "concorrencia mesmo client_id: uma nota")
    check(trades == 1, "concorrencia mesmo client_id: uma trade")


def test_same_line_concurrent() -> None:
    client_a = str(uuid.uuid4())
    client_b = str(uuid.uuid4())
    line_uuid = str(uuid.uuid4())
    payload_a = content(f"A16-SAME-LINE-A-{RUN}", [line_uuid], [10.0])
    payload_b = content(f"A16-SAME-LINE-B-{RUN}", [line_uuid], [11.0])
    barrier = threading.Barrier(2)
    results: dict[str, object] = {}

    def worker(name: str, client_id: str, payload: dict) -> None:
        try:
            with psycopg.connect(DB_URL) as conn:
                with conn.cursor() as cur:
                    cur.execute("begin")
                    set_auth(cur, A)
                    barrier.wait(timeout=15)
                    results[name] = create_note(cur, client_id, payload)
                conn.commit()
        except psycopg.Error as exc:  # type: ignore[attr-defined]
            results[f"{name}_error"] = {
                "sqlstate": getattr(exc, "sqlstate", None),
                "message": str(exc),
            }
            try:
                conn.rollback()  # type: ignore[possibly-undefined]
            except Exception:  # noqa: BLE001
                pass
        except Exception as exc:  # noqa: BLE001
            results[f"{name}_error"] = {"sqlstate": None, "message": str(exc)}

    t1 = threading.Thread(target=worker, args=("a", client_a, payload_a))
    t2 = threading.Thread(target=worker, args=("b", client_b, payload_b))
    t1.start()
    t2.start()
    t1.join(timeout=30)
    t2.join(timeout=30)

    successes = [key for key in ("a", "b") if isinstance(results.get(key), dict)]
    errors = [
        results.get("a_error"),
        results.get("b_error"),
    ]
    check(len(successes) == 1, "concorrencia mesmo client_line_id: exatamente uma vencedora")
    check(
        sum(1 for error in errors if isinstance(error, dict)) == 1,
        "concorrencia mesmo client_line_id: exatamente uma perdedora",
    )
    if len(successes) == 1:
        winner_client = client_a if successes[0] == "a" else client_b
        loser_name = "b_error" if successes[0] == "a" else "a_error"
        loser = results.get(loser_name)
        check(
            isinstance(loser, dict) and loser.get("sqlstate") == "23505",
            "concorrencia mesmo client_line_id: perdedora recebeu 23505",
        )
        check(
            isinstance(loser, dict)
            and "client_line_id" in str(loser.get("message", "")).lower(),
            "concorrencia mesmo client_line_id: mensagem especifica",
        )
        with psycopg.connect(DB_URL) as conn:
            notes_winner, trades_winner = note_counts(conn, winner_client)
            notes_a, _ = note_counts(conn, client_a)
            notes_b, _ = note_counts(conn, client_b)
        check(notes_winner == 1, "concorrencia mesmo client_line_id: vencedora persistida")
        check(trades_winner == 1, "concorrencia mesmo client_line_id: trade da vencedora")
        check(notes_a + notes_b == 1, "concorrencia mesmo client_line_id: sem nota da perdedora")


def main() -> int:
    assert_local(DB_URL)
    print("== setup de fixtures ==")
    setup_fixtures()
    client_id, payload, original = setup_timeout_note()

    print("== timeout simulado / replay em nova sessao ==")
    test_timeout_replay(client_id, payload, original)

    print("== concorrencia mesmo client_id ==")
    test_same_client_concurrent()

    print("== concorrencia mesmo client_line_id ==")
    test_same_line_concurrent()

    if failures:
        print("\nFALHAS:")
        for item in failures:
            print(f" - {item}")
        return 1
    print("\nTODOS OS TESTES DE CONCORRENCIA/TIMEOUT PASSARAM")
    return 0


if __name__ == "__main__":
    sys.exit(main())
