"""A2.57.3 - concorrencia da RPC v3, replay e DML direto.

Requer PostgreSQL 17.12 local isolado com migrations 01-11 aplicadas.
Uso:
    python fiscal/supabase/tests/a2_57/20_concurrency.py

Nao toca Supabase remoto. Todos os dados sao sinteticos e usam owners/notas
novos a cada execucao.
"""

from __future__ import annotations

import threading
import uuid
from typing import Callable

import psycopg
from psycopg.types.json import Jsonb

HOST = "127.0.0.1"
PORT = 55450
DB = "a257_test"
OWNER = str(uuid.uuid4())
BROKER = str(uuid.uuid4())
ACCOUNT = str(uuid.uuid4())


def conectar() -> psycopg.Connection:
    return psycopg.connect(host=HOST, port=PORT, user="postgres", dbname=DB)


def preparar_fixtures() -> None:
    with conectar() as conn:
        with conn.cursor() as cur:
            cur.execute(
                "insert into fiscal.brokers (id, owner_id, name) values (%s, %s, %s)",
                (BROKER, OWNER, "Concorrencia A257"),
            )
            cur.execute(
                "insert into fiscal.accounts (id, owner_id, broker_id, label) "
                "values (%s, %s, %s, %s)",
                (ACCOUNT, OWNER, BROKER, "Conta concorrencia"),
            )
            cur.execute(
                "insert into fiscal.instruments (ticker, asset_category) "
                "values ('PETR4', 'acao') on conflict do nothing"
            )
        conn.commit()


def content(numero: str, gross: float = 100.0, costs: float = 0.0) -> dict:
    line = str(uuid.uuid4())
    return {
        "schema": "fiscal-nota-v3",
        "header": {
            "account_id": ACCOUNT,
            "account_label": "Concorrencia",
            "broker_id": BROKER,
            "irrf_section_status": "ausente",
            "market": "a_vista",
            "mode": "acoes_a_vista",
            "note_lineage_id": None,
            "note_number": numero,
            "note_sheet": 1,
            "source": "manual",
            "source_import_id": None,
            "trade_date": "2026-12-10",
        },
        "summary": {
            "gross_value": gross,
            "total_conference": None,
            "total_costs": costs,
            "total_net": round(gross - costs, 2),
            "total_purchases": 0.0,
            "total_sales": gross,
        },
        "lines": [{
            "client_line_id": line,
            "direction": "C",
            "executed_at": None,
            "execution_time_status": "nao_informada",
            "gross_value": gross,
            "line_lineage_id": line,
            "line_number": 1,
            "lot_type": None,
            "market": "a_vista",
            "modality_original": "comum",
            "operational_strategy": "swing_trade",
            "position_group_key": None,
            "price": gross,
            "quantity": 1,
            "side": "venda",
            "supersedes_line_id": None,
            "tax_modality": "comum",
            "ticker": "PETR4",
        }],
    }


def costs(n: int) -> list[dict]:
    return [{
        "item_key": f"c{i}",
        "item_kind": "folha",
        "original_label": f"Taxa {i}",
        "read_status": "identificado",
        "financial_reconciliation_treatment": "incluir",
        "tax_cost_treatment": "pendente_validacao",
        "amount_cents": 1,
    } for i in range(1, n + 1)]


def executar(conn: psycopg.Connection, sql: str, params: tuple = ()) -> None:
    with conn.cursor() as cur:
        cur.execute("select set_config('request.jwt.claim.sub', %s, false)", (OWNER,))
        cur.execute(sql, params)
    conn.commit()


def em_paralelo(primeira: Callable[[], None], segunda: Callable[[], None]) -> tuple[bool, bool]:
    barreira = threading.Barrier(2)
    resultados: list[bool] = [False, False]
    erros: list[BaseException | None] = [None, None]

    def rodar(indice: int, funcao: Callable[[], None]) -> None:
        try:
            barreira.wait(timeout=10)
            funcao()
            resultados[indice] = True
        except BaseException as exc:  # noqa: BLE001 - o teste precisa do erro real
            erros[indice] = exc

    threads = [
        threading.Thread(target=rodar, args=(0, primeira)),
        threading.Thread(target=rodar, args=(1, segunda)),
    ]
    for t in threads:
        t.start()
    for t in threads:
        t.join(timeout=120)
    for indice, thread in enumerate(threads):
        if thread.is_alive():
            raise AssertionError(f"thread {indice} nao terminou")
    return resultados[0], resultados[1]


def teste_replay_concorrente() -> None:
    client = str(uuid.uuid4())
    corpo = content("CONC-REPLAY", costs=0.02)
    custos = costs(2)
    resultados: list[dict] = []
    trava = threading.Lock()

    def chamar() -> None:
        with conectar() as conn:
            with conn.cursor() as cur:
                cur.execute("select set_config('request.jwt.claim.sub', %s, false)", (OWNER,))
                cur.execute(
                    "select fiscal.create_note_v3(%s, %s, %s)",
                    (client, Jsonb(corpo), Jsonb(custos)),
                )
                with trava:
                    resultados.append(cur.fetchone()[0])
            conn.commit()

    ok1, ok2 = em_paralelo(chamar, chamar)
    assert ok1 and ok2, "as duas chamadas concorrentes deveriam concluir"
    status = sorted(item["status"] for item in resultados)
    assert status == ["created", "replayed"], status
    with conectar() as conn:
        with conn.cursor() as cur:
            cur.execute(
                "select count(*) from fiscal.notes where owner_id=%s and client_id=%s",
                (OWNER, client),
            )
            assert cur.fetchone()[0] == 1


def teste_duas_notas_1000() -> None:
    notas = [
        (str(uuid.uuid4()), content("CONC-1000-A", costs=10.0), costs(1000)),
        (str(uuid.uuid4()), content("CONC-1000-B", costs=10.0), costs(1000)),
    ]

    def chamar(indice: int) -> None:
        with conectar() as conn:
            with conn.cursor() as cur:
                cur.execute("select set_config('request.jwt.claim.sub', %s, false)", (OWNER,))
                client, corpo, custos = notas[indice]
                cur.execute(
                    "select fiscal.create_note_v3(%s, %s, %s)",
                    (client, Jsonb(corpo), Jsonb(custos)),
                )
                assert cur.fetchone()[0]["status"] == "created"
            conn.commit()

    ok1, ok2 = em_paralelo(lambda: chamar(0), lambda: chamar(1))
    assert ok1 and ok2, "as duas notas de 1000 componentes deveriam commitar"
    with conectar() as conn:
        with conn.cursor() as cur:
            cur.execute(
                "select count(*) from fiscal.note_cost_items i "
                "join fiscal.notes n on n.id=i.note_id "
                "where n.owner_id=%s and n.note_number like 'CONC-1000-%%'",
                (OWNER,),
            )
            assert cur.fetchone()[0] == 2000


def teste_dml_direto_concorrente() -> None:
    client = str(uuid.uuid4())
    corpo = content("CONC-DIRECT", costs=0.01)
    with conectar() as conn:
        with conn.cursor() as cur:
            cur.execute("select set_config('request.jwt.claim.sub', %s, false)", (OWNER,))
            cur.execute(
                "select fiscal.create_note_v3(%s, %s, %s)",
                (client, Jsonb(corpo), Jsonb(costs(1))),
            )
            note_id = cur.fetchone()[0]["id"]
        conn.commit()

    def inserir(indice: int) -> None:
        with conectar() as conn:
            with conn.cursor() as cur:
                cur.execute("select set_config('request.jwt.claim.sub', %s, false)", (OWNER,))
                cur.execute(
                    "insert into fiscal.note_cost_items "
                    "(owner_id, note_id, item_key, item_kind, original_label, "
                    " read_status, financial_reconciliation_treatment, "
                    " tax_cost_treatment, amount_cents) "
                    "values (%s,%s,%s,'folha','Extra','identificado','incluir',"
                    "        'pendente_validacao',1)",
                    (OWNER, note_id, f"extra-{indice}"),
                )
            conn.commit()

    ok1, ok2 = em_paralelo(lambda: inserir(1), lambda: inserir(2))
    assert not ok1 and not ok2, "as duas insercoes diretas deveriam falhar no commit"
    with conectar() as conn:
        with conn.cursor() as cur:
            cur.execute(
                "select count(*) from fiscal.note_cost_items where note_id=%s",
                (note_id,),
            )
            assert cur.fetchone()[0] == 1


def teste_identidade_concorrente() -> None:
    client_a = str(uuid.uuid4())
    client_b = str(uuid.uuid4())
    corpo_a = content("CONC-IDENT")
    corpo_b = content("CONC-IDENT")

    def chamar(client: str, corpo: dict) -> None:
        with conectar() as conn:
            with conn.cursor() as cur:
                cur.execute("select set_config('request.jwt.claim.sub', %s, false)", (OWNER,))
                cur.execute(
                    "select fiscal.create_note_v3(%s, %s)",
                    (client, Jsonb(corpo)),
                )
            conn.commit()

    ok1, ok2 = em_paralelo(
        lambda: chamar(client_a, corpo_a),
        lambda: chamar(client_b, corpo_b),
    )
    assert ok1 != ok2, "exatamente uma das notas com a mesma identidade deve vencer"
    with conectar() as conn:
        with conn.cursor() as cur:
            cur.execute(
                "select count(*) from fiscal.notes "
                "where owner_id=%s and note_number='CONC-IDENT'",
                (OWNER,),
            )
            assert cur.fetchone()[0] == 1


def main() -> int:
    preparar_fixtures()
    teste_replay_concorrente()
    print("OK replay concorrente")
    teste_duas_notas_1000()
    print("OK duas notas de 1000 componentes")
    teste_dml_direto_concorrente()
    print("OK DML direto concorrente nao commita")
    teste_identidade_concorrente()
    print("OK identidade concorrente")
    print("A2.57.3: concorrencia aprovada")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
