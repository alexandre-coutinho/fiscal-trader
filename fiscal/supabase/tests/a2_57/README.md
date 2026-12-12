# A2.57.3 — testes locais da Migration 11 e do sidecar

Todos os testes usam PostgreSQL 17.12 em container local isolado
(`fiscal-a257-pg`, `127.0.0.1:55450`) e fixtures sintéticas. Nenhuma conexão
com o Supabase remoto foi executada.

## 1. Preparação

```bash
docker run -d --name fiscal-a257-pg \
  -e POSTGRES_PASSWORD=teste -e POSTGRES_HOST_AUTH_METHOD=trust \
  -p 55450:5432 postgres:17
docker exec fiscal-a257-pg createdb -U postgres a257_test
docker cp fiscal/supabase/migrations fiscal-a257-pg:/work/migrations
docker cp fiscal/supabase/tests/a2_48/00_bootstrap_storage.sql fiscal-a257-pg:/work/
docker cp fiscal/supabase/tests/a2_57/00_apply_sequence.sql fiscal-a257-pg:/work/
docker exec fiscal-a257-pg psql -U postgres -d a257_test -1 \
  -v ON_ERROR_STOP=1 -f /work/00_apply_sequence.sql
```

## 2. Testes SQL

```bash
docker cp fiscal/supabase/tests/fiscal_11_server_protections_test.sql \
  fiscal-a257-pg:/work/fiscal_11_test.sql
docker exec fiscal-a257-pg psql -U postgres -d a257_test \
  -v ON_ERROR_STOP=1 -f /work/fiscal_11_test.sql
```

Resultado esperado: `A2.57.3: todos os testes da Migration 11 passaram`.
Cobertura: 1000/1001 custos e mistos, custo exato/um centavo/duplicado,
subtotal/hierarquia, futuros, mercado, instrumento, origem manual/importação,
bruto zero/divergente, IRRF separado/ja_deduzido/indeterminado, DML direto
(insert/delete/movimentação), rollback, GUC, privilégios, RLS e v2.

## 3. Concorrência

Com o banco `a257_test` já migrado:

```bash
python fiscal/supabase/tests/a2_57/20_concurrency.py
```

Resultado esperado: `A2.57.3: concorrencia aprovada`.
Cobre replay concorrente, duas notas de 1000 componentes, DML direto
concorrente (ambos falham no commit, sem resíduo) e identidade concorrente
(exatamente uma vencedora).

## 4. Suítes 01-10 preservadas

As suítes 08/09/10 são executadas em um banco separado com **01-10** (sem a 11),
preservando o contrato anterior:

```bash
docker exec fiscal-a257-pg createdb -U postgres a257_legacy
# aplicar 01-10 em /work/migrations_10
docker cp fiscal/supabase/tests/fiscal_09_avista_v3_test.sql fiscal-a257-pg:/work/
docker cp fiscal/supabase/tests/fiscal_10_integrity_hardening_test.sql fiscal-a257-pg:/work/
docker exec fiscal-a257-pg psql -U postgres -d a257_legacy \
  -v ON_ERROR_STOP=1 -f /work/fiscal_09_test.sql
docker exec fiscal-a257-pg psql -U postgres -d a257_legacy \
  -v ON_ERROR_STOP=1 -f /work/fiscal_10_test.sql
```

Para o teste adicional A1.6, será necessário rodar antes o fixture com
`A16_DB_URL=postgresql://postgres:postgres@127.0.0.1:55450/a257_legacy` em
`fiscal/supabase/tests/fiscal_08_a16_concurrency.py`.

## 5. Evidências

- `10_server_protections.log` — teste SQL da Migration 11.
- `11_concurrency.log` — concorrência A2.57.3.
- `12_legacy_09.log` e `13_legacy_10.log` — suítes 09/10 em 01-10.
- `14_a25741_server_protections.log` - reteste A2.57.4.1 com 1001 DML direto e IRRF direto.
- `15_a25741_concurrency.log` - concorrência A2.57.4.1.
- `16_a25742_server_protections.log` - reteste A2.57.4.2 da Migration 11.
- `17_a25742_concurrency.log` - concorrência A2.57.4.2.
- `90_relatorio_a2_57_3.md` - relatório A2.57.3.
- `91_revisao_independente.md` - parecer A2.57.3.
- `92_relatorio_a2_57_4_1.md` - relatório A2.57.4.1.
- `93_revisao_independente_a2_57_4_1.md` - parecer A2.57.4.1.
- `94_relatorio_a2_57_4_2.md` - relatório A2.57.4.2.
- `95_revisao_independente_a2_57_4_2.md` - parecer A2.57.4.2.

## 6. A2.57.5.7 - Migration 12 no clone restaurado

A Migration 12 (`20261212200000_fiscal_12_revoke_legacy_writes.sql`) foi aplicada somente no clone restaurado pós-Migration 11. O teste fica em `fiscal/supabase/tests/fiscal_12_revoke_legacy_writes_test.sql` e cobre as quatro revogações, a v3 e a view `taxable_trades`; a transação termina em `ROLLBACK`.

O rollback local está em `25_rollback_migration12.sql` e restaura as quatro permissões, removendo o registro local da Migration 12. A Migration 11 está aplicada no remoto; a Migration 12 **não foi aplicada em produção**.
