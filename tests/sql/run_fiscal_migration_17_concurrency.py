"""Concorrencia da Migration 17 em PostgreSQL descartavel.

Uso:
  FISCAL_M17_TEST_DSN='host=... dbname=fiscal_m17_test user=...' \
    python tests/sql/run_fiscal_migration_17_concurrency.py

Requer psycopg 3. O runner cria fixtures e lotes de teste; nunca usar em producao.
"""

from __future__ import annotations

import concurrent.futures
import hashlib
import os
import time
import uuid

import psycopg
from psycopg.errors import UniqueViolation


DSN = os.environ.get("FISCAL_M17_TEST_DSN")
OWNER = str(uuid.uuid4())
DOCUMENT_ID = str(uuid.uuid4())
IMPORT_ID = str(uuid.uuid4())
OCCURRED_ON = "2026-12-20"


def seed_document() -> None:
    if not DSN:
        raise RuntimeError("Defina FISCAL_M17_TEST_DSN para um banco PostgreSQL descartavel.")
    sha = hashlib.sha256(uuid.uuid4().bytes).hexdigest()
    with psycopg.connect(DSN) as connection:
        connection.execute(
            """
            insert into fiscal.documents (
                id, owner_id, kind, original_filename, storage_path, sha256,
                byte_size, mime_type, status
            ) values (
                %s::uuid, %s::uuid, 'declaracao_irpf', 'm17-concurrency.pdf',
                %s, %s, 100, 'application/pdf', 'validado'
            )
            """,
            (DOCUMENT_ID, OWNER, f"{OWNER}/m17-concurrency.pdf", sha),
        )
        connection.execute(
            """
            insert into fiscal.document_imports (
                id, owner_id, document_id, parser, parser_version, status,
                rows_read, rows_accepted, rows_rejected, finished_at
            ) values (
                %s::uuid, %s::uuid, %s::uuid, 'm17-concurrency', '1.0',
                'concluida', 1, 1, 0, now()
            )
            """,
            (IMPORT_ID, OWNER, DOCUMENT_ID),
        )


def call_create(
    client_id: str,
    item_key: str,
    *,
    amount_cents: int = 75000,
    source_reference: str = "Origem concorrente Migration 17",
    reason: str = "Teste concorrente",
) -> dict:
    with psycopg.connect(DSN) as connection:
        connection.execute(
            "select set_config('request.jwt.claim.sub', %s, false)",
            (OWNER,),
        )
        result = connection.execute(
            """
            select fiscal.create_credit_lot_v2(
                %s::uuid, 'prejuizo', 'day_trade', 'acao', 'a_vista',
                2090, null, %s::bigint, 'declaracao_irpf',
                %s, %s, %s::date,
                %s::uuid, %s::uuid, %s, false
            )
            """,
            (
                client_id,
                amount_cents,
                source_reference,
                reason,
                OCCURRED_ON,
                DOCUMENT_ID,
                IMPORT_ID,
                item_key,
            ),
        ).fetchone()
        return result[0]


def run_distinct_items_same_year() -> None:
    """Dois itens diferentes do mesmo ano nao devem disputar lock anual."""
    first_client, second_client = str(uuid.uuid4()), str(uuid.uuid4())
    first = psycopg.connect(DSN)
    first.execute(
        "select set_config('request.jwt.claim.sub', %s, false)",
        (OWNER,),
    )
    first.execute(
        """
        select fiscal.create_credit_lot_v2(
            %s::uuid, 'prejuizo', 'day_trade', 'acao', 'a_vista',
            2090, null, 75000, 'declaracao_irpf',
            'Origem concorrente Migration 17', 'Item A', %s::date,
            %s::uuid, %s::uuid, %s, false
        )
        """,
        (first_client, OCCURRED_ON, DOCUMENT_ID, IMPORT_ID, "m17|item-a"),
    )

    with concurrent.futures.ThreadPoolExecutor(max_workers=1) as pool:
        second = pool.submit(
            call_create,
            second_client,
            "m17|item-b",
            reason="Item B",
        )
        try:
            result = second.result(timeout=5)
        except concurrent.futures.TimeoutError as exc:
            first.rollback()
            first.close()
            raise AssertionError(
                "Item independente ficou bloqueado por lock anual."
            ) from exc
        assert result["idempotent"] is False, result
    first.commit()
    first.close()


def run_same_client_replay() -> None:
    client_id = str(uuid.uuid4())
    item_key = f"m17|replay|{uuid.uuid4()}"
    first = psycopg.connect(DSN)
    first.execute(
        "select set_config('request.jwt.claim.sub', %s, false)",
        (OWNER,),
    )
    first.execute(
        """
        select fiscal.create_credit_lot_v2(
            %s::uuid, 'prejuizo', 'day_trade', 'acao', 'a_vista',
            2090, null, 76000, 'declaracao_irpf',
            'Origem replay concorrente', 'Replay identico', %s::date,
            %s::uuid, %s::uuid, %s, false
        )
        """,
        (client_id, OCCURRED_ON, DOCUMENT_ID, IMPORT_ID, item_key),
    )

    with concurrent.futures.ThreadPoolExecutor(max_workers=1) as pool:
        second = pool.submit(
            call_create,
            client_id,
            item_key,
            amount_cents=76000,
            source_reference="Origem replay concorrente",
            reason="Replay identico",
        )
        time.sleep(0.25)
        assert not second.done(), "Replay concorrente nao aguardou o lock client_id."
        first.commit()
        result = second.result(timeout=5)
        assert result["idempotent"] is True, result
    first.close()


def run_same_item_conflict() -> None:
    first_client, second_client = str(uuid.uuid4()), str(uuid.uuid4())
    item_key = f"m17|unique-item|{uuid.uuid4()}"
    first = psycopg.connect(DSN)
    first.execute(
        "select set_config('request.jwt.claim.sub', %s, false)",
        (OWNER,),
    )
    first.execute(
        """
        select fiscal.create_credit_lot_v2(
            %s::uuid, 'prejuizo', 'day_trade', 'acao', 'a_vista',
            2090, null, 77000, 'declaracao_irpf',
            'Origem item unico', 'Primeira materializacao', %s::date,
            %s::uuid, %s::uuid, %s, false
        )
        """,
        (first_client, OCCURRED_ON, DOCUMENT_ID, IMPORT_ID, item_key),
    )

    with concurrent.futures.ThreadPoolExecutor(max_workers=1) as pool:
        second = pool.submit(
            call_create,
            second_client,
            item_key,
            amount_cents=77000,
            source_reference="Origem item unico",
            reason="Segunda materializacao",
        )
        time.sleep(0.25)
        assert not second.done(), "Chave de item nao serializou a concorrencia."
        first.commit()
        try:
            second.result(timeout=5)
        except UniqueViolation:
            pass
        else:
            raise AssertionError("A mesma source_item_key foi materializada duas vezes.")
    first.close()


def main() -> None:
    if not DSN:
        raise SystemExit("Defina FISCAL_M17_TEST_DSN para um banco PostgreSQL descartavel.")
    with psycopg.connect(DSN) as connection:
        database_name = connection.execute("select current_database()").fetchone()[0]
        if "fiscal_m17" not in database_name:
            raise SystemExit(
                "Por seguranca, use somente banco descartavel com 'fiscal_m17' no nome."
            )

    seed_document()
    run_distinct_items_same_year()
    run_same_client_replay()
    run_same_item_conflict()
    print("Migration 17 concurrent PostgreSQL tests: PASS")


if __name__ == "__main__":
    main()
