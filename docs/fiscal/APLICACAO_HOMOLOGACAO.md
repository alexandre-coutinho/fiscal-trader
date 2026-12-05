# Aplicação das migrations no projeto de homologação

- **Data:** 2026-11-21
- **Projeto:** `nvdijjpgbuzacnnjqxbo` (`https://nvdijjpgbuzacnnjqxbo.supabase.co`)
- **Banco:** PostgreSQL 17.12, database `postgres`, usuário `postgres`
- **Autorização:** o operador confirmou que o projeto é o de homologação e autorizou aplicar as migrations 01–05.
- **Dados fiscais reais:** nenhum. Todos os testes comportamentais rodaram em transação revertida.
- **Atualizado em:** 2026-11-22 — conexão pelo pooler com TLS 1.3, Data API ativa, duas contas Auth e backup/restauração validados. Ver `docs/fiscal/AUTENTICACAO_4A.md` e `docs/fiscal/BACKUP_RESTAURACAO.md`.

## 1. Conexão e destino

A conexão de migrations foi feita pelo host direto `db.nvdijjpgbuzacnnjqxbo.supabase.co`, com SSL obrigatório. Em 22/11/2026 a auditoria de leitura usou o pooler `aws-0-sa-east-1.pooler.supabase.com`, com TLS 1.3 confirmado por `\conninfo`; a região `sa-east-1` confere com o painel. O mesmo ref responde `401` em REST e Auth, e o schema `fiscal` não existia antes da execução. Não houve acesso a outro projeto.

A credencial ficou em `fiscal/.env.local`, com permissão `0600` e cobertura do `.gitignore` (`git check-ignore` confirmou). Nenhuma URI, senha ou chave foi impressa, registrada em log ou versionada. O runner aceita a variável como URI completa ou como senha isolada; neste ambiente o valor estava no segundo formato.

Antes de ler o arquivo, o runner recusa credencial que não seja arquivo regular, que pertença a outro usuário, que tenha permissão de grupo/outros, que esteja versionada ou que não esteja coberta pelo `.gitignore`. Cinco testes cobrem esses casos.

## 2. Migrations aplicadas

| Versão | Arquivo | Comandos | SHA-256 |
|---|---|---:|---|
| 20261120120000 | `fiscal_01_schema.sql` | 76 | `2a1d07576a22b8f1b57dbac31459f7fc44ea3485b7b44f031d068ea3e0b094e8` |
| 20261120120100 | `fiscal_02_rls.sql` | 97 | `0565b1a2d5fc0a47a0eff603fcb9aef68352feae50a0de1f774906d3d8958287` |
| 20261120120200 | `fiscal_03_storage.sql` | 4 | `fd610dd4a9f4056d93bad6b5ebb335b81974f45c11f83e14a65b1bf0f7736d54` |
| 20261120120300 | `fiscal_04_credit_evidence.sql` | 7 | `523d62a3f9d4dcbc5413ae4fd69959b0c6c14aed5edc59ac98f5d23953efd763` |
| 20261120120400 | `fiscal_05_credit_invariants.sql` | 28 | `cc2209f9120feca6857a138466c2aee4f00491732244338fb3aee260eafa0759` |

Cada arquivo rodou em uma transação. O registro fica em `fiscal.schema_migrations` (`version`, `name`, `checksum`, `applied_at`), com RLS e sem privilégio para `anon` ou `authenticated`. A segunda execução ignorou as cinco versões então existentes e repetiu as verificações, sem reaplicar nada.

## 3. Objetos criados

| Objeto | Quantidade |
|---|---:|
| Tabelas de negócio no schema `fiscal` | 20 |
| Tabela interna de migrations | 1 |
| Políticas de RLS no schema `fiscal` | 48 |
| Políticas de Storage | 3 |
| Índices únicos de crédito | 2 |
| Triggers não internos no schema `fiscal` | 20 |
| Bucket privado | 1 (`fiscal-documents`, 50 MB por arquivo) |

A view `fiscal.credit_balances` foi criada com `security_invoker=true`.

## 4. Verificações executadas

| Verificação | Resultado |
|---|---|
| Tabelas com RLS | 21 de 21, incluindo a tabela interna |
| Tabelas de negócio sem política | nenhuma; só `schema_migrations` não tem política |
| `anon` com `USAGE` no schema | não |
| `anon` com privilégio em tabela | 0 |
| `authenticated` com `USAGE` | sim |
| `credit_movements` para `authenticated` | `SELECT`, `INSERT` — sem `UPDATE` nem `DELETE` |
| `audit_log` para `authenticated` | `SELECT` — sem escrita |
| `import_rows` para `authenticated` | `SELECT`, `INSERT`, `UPDATE`, `DELETE` |
| Bucket `fiscal-documents` | privado, limite 50 MB |
| Política de Storage | caminho começa pela pasta do `auth.uid()` |
| Isolamento entre dois usuários | dono viu 1; outro viu 0 |
| `anon` lendo tabela fiscal | recusado (`InsufficientPrivilege`) |
| Utilização antes de homologar | recusada (`P0001`) |
| Crédito nascendo homologado | recusado (`P0001`) |
| Estorno cruzado entre créditos | recusado (`P0001`) |
| Utilização acima do saldo | recusada (`P0001`) |
| Estorno duplicado | recusado (`P0001`) |
| Fluxo inclusão → homologação → utilização → estorno | aceito |
| Auditoria guardando valor | não; `before`/`after` sem `original_amount` |
| Dados de teste remanescentes | 0 em todas as tabelas |

### 4.1 Contagem de testes

- `tests/test_fiscal_schema.py`: **44** testes na coleta atual; eram **41** no commit `6b419c3`, quando a Unidade 2 foi entregue. O parecer citou 46, mas a coleta atual é 44.
- Suíte total: **614** em `6b419c3`, **647** em `95a6787`, **652** após a proteção do arquivo de credencial e **662** em 22/11/2026, com 10 testes de backup/restauração.
- Todos executados com `.venv/bin/python -m pytest -q`.

## 5. Limitações

- O teste de RLS original usou `SET LOCAL ROLE authenticated` e `request.jwt.claims`, não JWT real. Em 22/11/2026 o caminho HTTP foi exercitado com JWT real: login das duas contas, `settings` retornando lista vazia, `anon` recusado e `schema_migrations` negada. O isolamento com dados reais foi testado antes pelo operador; não foi repetido para não gravar linhas no remoto.
- O Storage foi verificado por SQL (bucket privado e políticas); upload/download por URL assinada **continua não homologado**.
- A região `sa-east-1` e o estado `ACTIVE_HEALTHY` vêm do painel e do host do pooler; a API do banco não expõe a região.
- Backup criptografado e restauração **foram executados** em 22/11/2026; a restauração cobre o schema `fiscal` e o JSONL, não Auth nem Storage.
- Duas contas de Auth existem, ambas de teste. Não há frontend nem aplicação web.
- A senha do banco continua em `fiscal/.env.local`; rotação e política de senha foram adiadas pelo operador.

**Parecer independente:** APROVADA em `docs/reviews/parecer-a2887fd.md`.

## 6. Próximos passos

1. Decidir periodicidade e retenção do backup e o destino externo definitivo; hoje a cópia no Drive é manual.
2. Homologar upload, leitura e exclusão no Storage por URL assinada.
3. Analisar a divergência entre `fiscal.schema_migrations` e o controle do CLI Supabase, sem DDL.
4. Aplicar índices para as chaves estrangeiras sem cobertura, após aprovação.
5. Implementar a aplicação web e a importação de operações.
6. Medir capacidade e registrar o primeiro `capacity_check`.

## 7. Reverificação após restauração — 04/12/2026

O projeto ficou fora do ar (NXDOMAIN) e foi restaurado pelo operador no mesmo dia, mantendo o ref `nvdijjpgbuzacnnjqxbo` e o estado `ACTIVE_HEALTHY`; nenhum projeto novo foi criado e nenhuma credencial mudou.

Leitura feita por conexão direta, sem DDL e sem escrita:

- 5 migrations no ledger em 21/11/2026 (as cinco então existentes), todas com `applied_at = 2026-11-21 15:10:56+00` e **checksum igual** ao arquivo local (5/5).
- 20 tabelas de negócio + `schema_migrations`; RLS habilitado nas 21; 48 políticas `fiscal` e 3 de Storage; 20 triggers; 1 view (`credit_balances`); 48 índices; 79 CHECK.
- Bucket `fiscal-documents` privado, limite de 50 MB.
- Dados: 0 linhas em todas as tabelas fiscais, exceto `audit_log` com 2 linhas antigas; `auth.users` com 2 contas de teste.

Em seguida, `apply_migrations.py --env fiscal/.env.local --ref nvdijjpgbuzacnnjqxbo --verify` confirmou `conexao: ok`, **ignorou as 5 versões já aplicadas**, reportou 21/21 tabelas com RLS, `grants_anon: 0`, bucket privado, 3 políticas de Storage, os 2 índices únicos de crédito e 20 triggers. Os testes de RLS simulados (`SET LOCAL ROLE` + claims, não JWT) passaram e rodam em transação revertida; a contagem de linhas antes e depois é idêntica (`trades` 0, `audit_log` 2, `credit_lots` 0). Nenhuma migration foi reaplicada. O ambiente continua sem frontend conectado: a página Fiscal publicada em 04/12/2026 é estática e persiste só no dispositivo, conforme a proposta aprovada.
