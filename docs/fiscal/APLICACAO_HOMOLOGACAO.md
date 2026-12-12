# Aplicação das migrations no projeto de homologação

- **Data:** 2026-11-21
- **Projeto:** `nvdijjpgbuzacnnjqxbo` (`https://nvdijjpgbuzacnnjqxbo.supabase.co`)
- **Banco:** PostgreSQL 17.12, database `postgres`, usuário `postgres`
- **Autorização:** o operador confirmou que o projeto é o de homologação e autorizou aplicar as migrations 01–05.
- **Dados fiscais reais:** nenhum. Todos os testes comportamentais rodaram em transação revertida.
- **Atualizado em:** 2026-11-22 — conexão pelo pooler com TLS 1.3, Data API ativa, duas contas Auth e backup/restauração validados. Ver `docs/fiscal/AUTENTICACAO_4A.md` e `docs/fiscal/BACKUP_RESTAURACAO.md`.

> **Nota A2.13:** este documento registra a aplicação histórica das migrations 01–05. O estado consolidado daquela etapa era **01–07 aplicadas** e **Migration 08 candidata local, não aplicada**. O runner foi fortalecido na A2.12; os comandos antigos com `--verify` amplo não representam o CLI atual. A A2.19R aplicou a Migration 08 em 09/12/2026; esta nota permanece histórica. Ver §8 e `docs/fiscal/BANCO.md`.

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

- `tests/test_fiscal_schema.py`: **46** testes na coleta A2.13; eram **44** na foto de 22/11/2026 e **41** no commit `6b419c3`, quando a Unidade 2 foi entregue. O parecer de 22/11/2026 citou 46; a coleta atual confirma 46.
- Suíte total: **614** em `6b419c3`, **647** em `95a6787`, **652** após a proteção do arquivo de credencial e **662** em 22/11/2026, com 10 testes de backup/restauração.
- Todos executados com `.venv/bin/python -m pytest -q`.

## 5. Limitações

- O teste de RLS original usou `SET LOCAL ROLE authenticated` e `request.jwt.claims`, não JWT real. Em 22/11/2026 o caminho HTTP foi exercitado com JWT real: login das duas contas, `settings` retornando lista vazia, `anon` recusado e `schema_migrations` negada. O isolamento com dados reais foi testado antes pelo operador; não foi repetido para não gravar linhas no remoto.
- O Storage foi verificado por SQL (bucket privado e políticas); upload/download por URL assinada **continua não homologado**.
- A região `sa-east-1` e o estado `ACTIVE_HEALTHY` vêm do painel e do host do pooler; a API do banco não expõe a região.
- Backup criptografado e restauração **foram executados** em 22/11/2026; a restauração cobre o schema `fiscal` e o JSONL, não Auth nem Storage.
- Duas contas de Auth existem, ambas de teste. Não há frontend nem aplicação web.
- A senha do banco continua em `fiscal/.env.local`; rotação e política de senha foram adiadas pelo operador.

**Parecer independente:** APROVADA em 22/11/2026 (parecer externo ao repositório; o caminho `docs/reviews/parecer-a2887fd.md` não faz parte deste checkout).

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

Em seguida (comando histórico do runner antigo), `apply_migrations.py --env fiscal/.env.local --ref nvdijjpgbuzacnnjqxbo --verify` confirmou `conexao: ok`, **ignorou as 5 versões já aplicadas**, reportou 21/21 tabelas com RLS, `grants_anon: 0`, bucket privado, 3 políticas de Storage, os 2 índices únicos de crédito e 20 triggers. Os testes de RLS simulados (`SET LOCAL ROLE` + claims, não JWT) passaram e rodam em transação revertida; a contagem de linhas antes e depois é idêntica (`trades` 0, `audit_log` 2, `credit_lots` 0). Nenhuma migration foi reaplicada. O ambiente continua sem frontend conectado: a página Fiscal publicada em 04/12/2026 é estática e persiste só no dispositivo, conforme a proposta aprovada.

## 8. Estado consolidado A2.13 — 01–07 aplicadas, 08 candidata

- Ledger remoto: 7 linhas, versões 01–07, nomes/checksums iguais aos arquivos locais.
- Migration 08: ausente do ledger; nenhuma estrutura nova aplicada.
- `notes` e `trades`: 0 linhas; `trades.note_id IS NOT NULL`: 0.
- `brokers`, `accounts` e `instruments`: 0 linhas.
- `trades.client_line_id`, índice `trades_owner_client_line_uq` e funções novas da 08: ausentes.
- RPC remota: v1, SECURITY INVOKER, search_path vazio, EXECUTE para authenticated, sem anon.
- RLS de notes/trades e triggers anteriores, incluindo notes_lines_complete: habilitados.
- Ledger: RLS habilitado, PK em version, sem políticas e sem grants para PUBLIC/anon/authenticated.

O runner atual exige modo explícito e, para `--only`, checksum integral. O comando de simulação histórica da A2.13 era:

```bash
python fiscal/scripts/apply_migrations.py --env fiscal/.env.local --ref nvdijjpgbuzacnnjqxbo --only 20261207180000 --checksum 94543f919517e28c83d753e5663f40742525311de3bacf5a9059726cb01afd19 --region sa-east-1 --dry-run
```

Comando histórico da A2.13; não reutilizável após a aplicação da 08 na A2.19R. A Migration 08 é mantida em LF e o `.gitattributes` da raiz força `text eol=lf` especificamente para esse arquivo. O hash CRLF histórico `e600ae2c3b2dd4dd31c4645db40f1e0c1bebb54c71f054ff65eb80c18218e19c` não é mais aceito. Qualquer alteração no SQL exige recalcular o SHA-256 integral e atualizar a allowlist do runner antes de aplicar.

Na etapa A2.13, a aplicação real só poderia ocorrer com `--apply`, `--confirm-target nvdijjpgbuzacnnjqxbo@sa-east-1` e nova autorização explícita; a A2.19R aplicou a 08. O `--verify` atual é read-only e específico da 08; a verificação ampla/RLS antiga descrita em §7 é histórica.

**Pendência A2.13:** o dry-run remoto do runner **não foi executado** nesta fase porque `fiscal/.env.local` não existia e `SUPABASE_DB_URL` não estava configurada. A tentativa única falhou antes de qualquer conexão, com `SUPABASE_DB_URL não configurada`; nenhum contorno foi tentado. O estado acima é a evidência read-only fornecida. Essa pendência foi superada pelo dry-run da A2.18 e pela aplicação da A2.19R.

## 9. A2.50/A2.52/A2.54/A2.57.3 - estado atual e histórico 09/10/11

As Migrations **09 e 10 estão aplicadas no projeto remoto** (na A2.57.4 o ledger estava em 01-10; a 11 foi aplicada depois, na A2.57.5.3, levando o ledger a 01-11). A **Migration 11 foi criada e testada na A2.57.3 e aplicada na A2.57.5.3**; a **Migration 12 permanece local, testada no clone e não aplicada**. A A2.50 corrigiu localmente os achados P1/P2 da A2.49: linhagem v1/v2, raiz canônica, `note_lineage_id NOT NULL`, identidade com conta nula, `taxable_trades`, UPDATE de trades, rateios, IRRF/transferências, vínculos trade/nota, autoria, proveniência v1/v2, replay v3 e reexecução. A A2.52 corrigiu os P2-01/P2-02 da A2.51: resolução de `parent_key` antes do INSERT e hash dos componentes persistidos. A A2.54 corrigiu o P2-01 de desempenho da A2.53: fila interna `fiscal_internal.v3_hash_pending` deduplicada por transação/nota, uma validação por nota no fluxo normal, sem O(N²). A A2.57.3 adicionou a Migration 11 com proteções server-side e o sidecar/journal/dry-run do cliente.

- A 09 revoga EXECUTE da RPC v3 de `authenticated`; a 10 libera depois de criar `components_sha256`, `components_payload_sha256`, constraints, triggers adiáveis e o corpo endurecido.
- A RPC v3 passa a `SECURITY DEFINER` com `search_path=''`, valida `auth.uid()`/owner e é o único caminho de escrita dos componentes; `authenticated` não tem INSERT/UPDATE/DELETE direto nas tabelas de componentes. A v2 permanece `SECURITY INVOKER`.
- Na janela 09→10, INSERT direto v3 por `authenticated` é bloqueado (`42501`); depois da 10, a RPC funciona e o hash é validado no commit.
- As duas migrations têm guarda de reexecução: objetos característicos existentes abortam antes do DDL. A recuperação exige reconciliação manual do `fiscal.schema_migrations`; não há reparo automático nem reaplicação cega.
- Checksums atuais: 09 `ae97d71bfc7c5fc5a2a6b048b767986029a2cfeb39f08e516b52ee4e515dc03c`; 10 `f1d9e280862e24924a6eb8588450c403276e5676847be1eecdd385c79f29f5b4`; 11 `112dfcf7df30f200a07b36b147b02ce5fab52999796169edf07cd1e4def2ed25`.
- Testes locais A2.50 em `fiscal/supabase/tests/a2_50/` e A2.52 em `fiscal/supabase/tests/a2_52/`, PostgreSQL 17 descartável. A aplicação remota continua dependendo de autorização expressa, backup/restauração testados, diagnóstico de identidade sem conflitos e janela de manutenção.
- Se a 09 falhar após DDL, a transação deve reverter integralmente; confirmar triggers de `notes` em `O`, índice antigo, ausência de colunas/tabelas parciais e auditoria intacta. Se a execução tiver sido manual/fora de transação, restaurar backup completo.

### 9.1 Limite operacional A2.55.1 — 1.000 componentes por nota

`MAX_COMPONENTES_POR_NOTA = 1000` é a soma de todos os componentes abrangidos por `components_sha256` (custos, IRRF, grupos, documentos, grupos de posição, transferências e rateios), não o número de operações e não apenas custos.

Medições A2.55 com `authenticated` e `statement_timeout='8s'`: 138 componentes mistos em 0,915 s; 500 custos em 1,93–2,76 s; 1.000 custos em 3,74–4,32 s; 1.000 mistos em 2,27 s; 2.000 custos sofreram timeout no INSERT em ~8,0 s, com rollback integral e fila vazia.

A A2.57.3 implementou o total antes da RPC, aceita até 1.000 inclusive, recusa acima de 1.000 com `23514` e não divide/persiste parcialmente a nota. A validação está no caminho de gravação da RPC e no estado persistido ao fim da transação, não apenas na interface. O dry-run do cliente também classifica as notas antes de qualquer envio futuro. Nada foi sincronizado remotamente.

### 9.2 A2.57.3 — Migration 11 e proteções server-side

- **Migration 11:** `20261212190000_fiscal_11_server_protections.sql`, SHA-256 `112dfcf7df30f200a07b36b147b02ce5fab52999796169edf07cd1e4def2ed25`. Criada e testada localmente na A2.57.3; **aplicada no remoto na A2.57.5.3** (ledger 01-11).
- **Limite:** 1.000 componentes totais nas sete coleções de `components_sha256`; 1.001 é rejeitado com `23514` antes do INSERT e no estado persistido.
- **Custos:** `sum(note_cost_items.amount_cents) = notes.total_costs × 100` em inteiros, sem float; diferença de 1 centavo e custos duplicados/hierarquia são rejeitados. A fonte canônica permanece a do adaptador A2.57.2.
- **Mercado/origem/bruto:** `mode='acoes_a_vista'`, `market='a_vista'`, `source='manual'`, `source_import_id IS NULL`, `gross_value > 0`, linhas positivas e instrumento de mercado à vista. Futuros permanecem locais; a v2 continua aceitando futuros explícitos com `mode`/`modality` preservados.
- **IRRF:** `net_treatment='separado'` é o único aceito; `ja_deduzido` e `indeterminado` são rejeitados; ausência, zero explícito e valor positivo continuam distintos.
- **RPC v3:** a função da 10 foi preservada como `create_note_v3_impl` e o wrapper `create_note_v3` faz a pré-validação. `authenticated` só executa o wrapper; `anon`/`public` não executam nenhum dos dois. A fila `fiscal_internal.v3_hash_pending` da A2.54 continua sendo a validação adiada uma vez por nota.
- **Testes:** `fiscal/supabase/tests/fiscal_11_server_protections_test.sql` (1000/1001 custos e mistos, custos, futuros, origem, bruto, IRRF, DML direto, rollback, privilégios/RLS, v2) e `fiscal/supabase/tests/a2_57/20_concurrency.py` (replay, duas notas de 1000, DML direto concorrente e identidade). Suítes 01-10 preservadas em banco 01-10 separado.
- **Cliente:** sidecar `fiscal-remoto-v1:<owner>` em IndexedDB com journal atômico e estados `local|pending|synced|conflict|indeterminate|error`; reconciliação read-only por `client_id`; backup manual integrado Fiscal + Risco + sidecar; dry-run puro. Nenhuma chamada RPC/fetch de sincronização foi implementada.

### 9.3 A2.57.4.1 - correções locais e estado do ledger

- Na data da A2.57.4.1, a leitura read-only de 12/12/2026 confirmou o projeto `nvdijjpgbuzacnnjqxbo` com ledger **01-10**, checksums iguais aos arquivos locais, e **Migration 11 ausente**. A A2.57.5.3 aplicou a 11 depois. A documentação corrente foi corrigida; snapshots históricos de 01-08 foram preservados como histórico.
- `.gitattributes` passou a fixar `text eol=lf` para todas as migrations; 09/10 mantiveram os hashes `ae97d71b...` e `f1d9e280...`; a 11 ficou em LF com `112dfcf7...`.
- Allowlists recursivas no sidecar/backup rejeitam token/PDF/binário/chave desconhecida em qualquer nível; a ponte real `FiscalAuthV3.consultarNotaPorClientId` foi implementada apenas com `select` filtrado por owner/client e `{data:null,error:null}` vira `CONSULTA_INDETERMINADA`.
- Testes de IndexedDB (indeterminate/conflict/restore/quota) e SQLSTATE/mensagem exatos (1001 DML direto e IRRF direto) foram incorporados ao repositório.
- Nenhuma escrita remota, migration remota, commit ou push foi executado.

### 9.4 A2.57.5.3/A2.57.5.7/A2.57.5.8/A2.57.5.9 - estado atual

- A **Migration 11** foi aplicada em produção na A2.57.5.3, uma única vez; o ledger remoto tem **01-11** e o checksum permanece `112dfcf7df30f200a07b36b147b02ce5fab52999796169edf07cd1e4def2ed25`.
- A **Migration 12** (`20261212200000_fiscal_12_revoke_legacy_writes.sql`, SHA-256 `fa1f5f9a5b42b6d7efed43066c7a4822e8e49e5f0566344ea2d4f4a5cf7c035e`) foi criada e testada na **A2.57.5.7** somente no clone restaurado pós-Migration 11. A suíte SQL contém 38 asserções; o rollback foi validado com zero diferenças inesperadas de ACL/catálogo.
- A **A2.57.5.8** foi a revisão independente do pacote. A **A2.57.5.9** foi a reconciliação documental e o novo pacote de release. A **A2.57.5.10** auditou a identificação e a **A2.57.5.11** corrigiu a documentação, sem criar uma nova versão: o pacote permanece **A2.57.5.9**.
- A Migration 12 **não foi aplicada em produção**. As ACLs de produção continuam no estado anterior às quatro revogações: v2 executável por `authenticated`, INSERT em `notes`/`trades`, UPDATE em `trades` e UPDATE de `notes.irrf_section_status`.
- A sincronização remota de notas continua **não habilitada**; o frontend não possui fluxo de gravação remota integrado. Não há aplicação da Migration 12, commit, push ou deploy nesta etapa.
