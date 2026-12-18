"""Teste concorrente da RPC Migration 16 em um PostgreSQL descartável.
Valida o advisory lock por proprietário/ano e o replay por client_id.

Uso:
  FISCAL_M16_TEST_DSN='host=... dbname=... user=...' \
    python tests/sql/run_fiscal_migration_16_concurrency.py

Requer psycopg 3. Não usar contra produção: o teste insere dois lotes de teste.
"""

from __future__ import annotations

import concurrent.futures
import os
import time
import uuid

import psycopg
from psycopg.errors import UniqueViolation


DSN = os.environ.get("FISCAL_M16_TEST_DSN")
DATE = "2026-03-02"
TEST_OWNER = str(uuid.uuid4())


def call_create(client_id: str, year: int, source: str, reason: str) -> dict:
    if not DSN:
        raise RuntimeError("Defina FISCAL_M16_TEST_DSN para um banco PostgreSQL descartável.")
    with psycopg.connect(DSN) as connection:
        connection.execute(
            "select set_config('request.jwt.claim.sub', %s, false)",
            (TEST_OWNER,),
        )
        result = connection.execute(
            """
            select fiscal.create_credit_lot_v1(
                %s::uuid, 'prejuizo', 'day_trade', 'acao', 'a_vista',
                %s, null, 75.00, 0.00, 'relato_operador',
                %s, %s, %s::date
            )
            """,
            (client_id, year, source, reason, DATE),
        ).fetchone()
        return result[0]


def assert_single_lot(year: int) -> None:
    with psycopg.connect(DSN) as connection:
        count = connection.execute(
            """
            select count(*)
            from fiscal.credit_lots
            where owner_id = %s::uuid and origin_year = %s
            """,
            (TEST_OWNER, year),
        ).fetchone()[0]
    assert count == 1, f"esperado 1 lote para o ano {year}, encontrado {count}"


def run_conflict_case() -> None:
    year = 2090
    first_id, second_id = str(uuid.uuid4()), str(uuid.uuid4())
    first = psycopg.connect(DSN)
    first.execute(
        "select set_config('request.jwt.claim.sub', %s, false)",
        (TEST_OWNER,),
    )
    first.execute(
        """
        select fiscal.create_credit_lot_v1(
            %s::uuid, 'prejuizo', 'day_trade', 'acao', 'a_vista',
            %s, null, 75.00, 0.00, 'relato_operador',
            'Origem do teste concorrente', 'Primeira requisição', %s::date
        )
        """,
        (first_id, year, DATE),
    )
    with concurrent.futures.ThreadPoolExecutor(max_workers=1) as pool:
        second = pool.submit(
            call_create,
            second_id,
            year,
            "Origem do teste concorrente",
            "Segunda requisição",
        )
        time.sleep(0.3)
        assert not second.done(), "segunda chamada não aguardou o lock owner/ano"
        first.commit()
        try:
            second.result(timeout=5)
        except UniqueViolation:
            pass
        else:
            raise AssertionError("duas chaves diferentes criaram lotes no mesmo ano")
    first.close()
    assert_single_lot(year)


def run_idempotent_case() -> None:
    year = 2091
    client_id = str(uuid.uuid4())
    source, reason = "Origem do replay concorrente", "Motivo idempotente"
    first = psycopg.connect(DSN)
    first.execute(
        "select set_config('request.jwt.claim.sub', %s, false)",
        (TEST_OWNER,),
    )
    first.execute(
        """
        select fiscal.create_credit_lot_v1(
            %s::uuid, 'prejuizo', 'day_trade', 'acao', 'a_vista',
            %s, null, 75.00, 0.00, 'relato_operador',
            %s, %s, %s::date
        )
        """,
        (client_id, year, source, reason, DATE),
    )
    with concurrent.futures.ThreadPoolExecutor(max_workers=1) as pool:
        second = pool.submit(call_create, client_id, year, source, reason)
        time.sleep(0.3)
        assert not second.done(), "segundo replay não aguardou o lock owner/ano"
        first.commit()
        result = second.result(timeout=5)
        assert result["idempotent"] is True, result
    first.close()
    assert_single_lot(year)


def main() -> None:
    if not DSN:
        raise SystemExit("Defina FISCAL_M16_TEST_DSN para um banco PostgreSQL descartável.")
    with psycopg.connect(DSN) as connection:
        database_name = connection.execute("select current_database()").fetchone()[0]
        if "fiscal_m16" not in database_name:
            raise SystemExit("Por segurança, use somente um banco descartável com 'fiscal_m16' no nome.")
    run_conflict_case()
    run_idempotent_case()
    print("Migration 16 concurrent PostgreSQL tests: PASS")


if __name__ == "__main__":
    main()
