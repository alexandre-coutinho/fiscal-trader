# Aplicação da Migration 06 rev2 — relatório

- **Data/hora:** 04/12/2026, 16:54 (America/Sao_Paulo) — 19:54 UTC
- **Projeto:** `DayTrade-SwingTrade`, ref `nvdijjpgbuzacnnjqxbo`
- **Banco:** PostgreSQL 17.12, região `sa-east-1`, conexão direta pelo pooler
- **Autorização:** operador aprovou explicitamente a rev2 e a aplicação pelo runner oficial
- **Resultado:** **migration aplicada e verificada**; nenhuma nota, operação ou regra fiscal gravada

---

## 1. Estado inicial do Git

- Repositório: `robo-swing-trade-sinais-piloto`
- Branch: `main`; HEAD: `74c2fe773d3863c9a2782e5477da2a6b59fd3ea4`
- Alteração preexistente preservada: `docs/PROPOSTA_SITE_FISCAL_RISCO.md`
- Proposta, evidências e histórico da rev1 não rastreados, preservados
- Nenhum arquivo foi descartado ou reorganizado

Arquivo: `00-git-inicial.txt`.

## 2. Pré-verificação

| Item | Resultado |
|---|---|
| API REST do projeto | HTTP `401` (projeto responde; DNS resolve) |
| Conexão direta | `postgres@...`, PostgreSQL 17.12 |
| Ledger | 5 migrations (01–05), checksums conferindo |
| Migration 06 no ledger | **não** |
| `fiscal.notes` | não existia |
| `fiscal.trades` | 0 linhas; nenhum valor em `side` |
| `fiscal.tax_rules` | 0 linhas |
| `fiscal.audit_log` | 2 linhas |

Arquivo: `01-preflight.txt`.

## 3. Hash aprovado

| Origem | SHA-256 |
|---|---|
| Pacote aprovado pelo Reviewer (`Shared/fiscal-migration-06-rev2-04dez2026/fiscal_06_notes.sql`) | `f4dcae69531042ffb203c7888433506d73d629071c6089d49359f70f21f0f538` |
| Cópia para `fiscal/supabase/migrations/20261204150000_fiscal_06_notes.sql` | `f4dcae69531042ffb203c7888433506d73d629071c6089d49359f70f21f0f538` |
| Ledger após aplicação (`schema_migrations.checksum`) | `f4dcae69531042ffb203c7888433506d73d629071c6089d49359f70f21f0f538` |

O conteúdo não foi modificado. Arquivo: `02-hash-e-migrations.txt`, `04-copia-e-hash.txt`.

## 4. Backup verificável

| Item | Valor |
|---|---|
| Arquivo | `/home/openbot/OpenBot/Agents/agent-48c57212-9a10-4d77-b8a6-34caf7b0a007/backups/fiscal-pre06-04dez2026/nvdijjpgbuzacnnjqxbo-pre-migration-06.dump` |
| Formato | `pg_dump --format=custom` (gzip) |
| Tamanho | 498.916 bytes |
| Permissão | `0600` (diretório `0700`) |
| SHA-256 | `0a1d46a9e413f4d94d22c792a3d5b2aa0f0249d278ff2c3e440d56538dafdac5` |
| Entradas no TOC | 849 |
| Teste de restauração | PostgreSQL 17.12 descartável, schema `fiscal`, `rc=0`, **0 erros** |
| Estado restaurado | 21 tabelas, ledger 5, `trades` 0, `audit_log` 2, `notes` ausente, 48 políticas, 20 triggers |

O dump contém todos os schemas; o teste restaurou o schema `fiscal`, que é o escopo da migration. `auth` e `storage` são gerenciados pelo Supabase e não foram restaurados localmente. Arquivo: `03-backup.txt`.

## 5. Aplicação

Comando executado com o runner oficial e o ambiente do projeto:

```bash
.venv/bin/python fiscal/scripts/apply_migrations.py \
  --env fiscal/.env.local \
  --ref nvdijjpgbuzacnnjqxbo \
  --verify
```

Saída relevante:

- `conexao: ok postgres postgres pg 17.12`
- 01–05: `ignorada ... já aplicada` (nenhuma reaplicação)
- 06: `aplicada: 20261204150000 84 comandos f4dcae695310`
- `tabelas_fiscal: 22` (21 de negócio + ledger), `tabelas_com_rls: 22`
- `grants_anon: 0`; bucket privado; 3 políticas de Storage
- triggers novos presentes (`notes_*`, `trades_note_*`)
- testes de RLS simulados: dono vê 1, outro vê 0, `anon` recusado, uso antes de homologar recusado, fluxo de crédito ok, auditoria sem valor

Arquivo: `05-runner.log`.

## 6. Verificação read-only posterior

| Item | Resultado |
|---|---|
| Ledger | `20261204150000`, checksum aprovado, aplicado em 19:54 UTC |
| Tabelas | 22 (21 de negócio + `schema_migrations`) |
| RLS | 22/22 |
| Políticas `fiscal` | 50 |
| Triggers | 28 |
| Funções `fiscal` | 15 |
| Funções novas `SECURITY DEFINER` | 1 (`guard_note_insert`) |
| Views | 1 (`credit_balances`) |
| Índices | 58 (inclui ledger; 57 no descartável sem ledger) |
| CHECK | 96 |
| `notes` | existe, RLS ativa, 2 políticas (`SELECT`, `INSERT`), sem `UPDATE`/`DELETE` |
| Grants de `notes` | `authenticated`: `INSERT,SELECT`; `anon`: nenhum |
| `anon` no schema | `USAGE = false` |
| Execução das funções novas | `authenticated = false` para `guard_note_insert` e `validate_note_content` |
| `notes_lines_complete` | `DEFERRABLE INITIALLY DEFERRED` |
| `trades` | `note_id`, `line_number`, `direction`; FK e CHECKs; índices `trades_note_line_uq`, `trades_note_idx` |
| `instruments.expiry_date` | existe; CHECK restrito a opção/futuros |
| Dados | `notes` 0, `trades` 0, `tax_rules` 0, créditos/apurações/DARFs 0, `audit_log` 2 (inalterado) |

Arquivos: `06-verificacao.txt` (consolidado) e `09-verificacao-final.txt`.

### 6.1 Comparação com o SQL aprovado

- O checksum do ledger é idêntico ao SHA-256 do arquivo aprovado; portanto o SQL aplicado é o mesmo.
- Todos os objetos previstos existem com as definições esperadas: `notes` e suas 2 políticas, 8 triggers novos, 8 funções novas, FK `trades_note_fk`, CHECKs de direção e índices.
- A diferença de contagem (22 tabelas/58 índices) em relação ao banco descartável (21/57) é o ledger `fiscal.schema_migrations` e seu índice primário, que já existiam no projeto real. Não é divergência da migration.

### 6.2 Confirmação de `trades.side`

A tabela tinha **0 linhas** antes da aplicação e continua com 0. Portanto o CHECK `trades_direction_side` (compra = `D`, venda = `C`) é vacuamente satisfeito. A semântica permanece como observação do Reviewer: confirmar contra uma nota real antes da primeira escrita de produção.

## 7. Estado final do Git

- `docs/PROPOSTA_SITE_FISCAL_RISCO.md`: modificação preexistente preservada
- Novos: `docs/fiscal/MIGRATION_06.md`, `docs/fiscal/evidencias/`, `fiscal/supabase/migrations/20261204150000_fiscal_06_notes.sql`
- **Sem commit, push ou deploy**

Arquivo: `08-git-final.txt`.

## 8. Limites respeitados

- RPC `create_note`: não implementada e não aplicada
- Auth: nenhum usuário criado ou alterado; cadastro público inalterado
- Página Fiscal: não modificada
- Notas/operações reais: nenhuma gravada
- `tax_rules`: 0 linhas; nenhuma regra inserida
- Outras tabelas/políticas/funcionalidades: não alteradas
- Nenhum segredo em log, repositório ou chat

## 9. Pendências

1. A página só poderá gravar nota + linhas quando a RPC da fase 3 existir, for revisada e homologada.
2. Confirmar `compra = D` / `venda = C` com uma nota real antes da primeira escrita de produção.
3. As triggers invoker exigem JWT; eventual backfill precisa de contexto autenticado ou caminho revisado.

## 10. Evidências

`00-git-inicial.txt`, `01-preflight.txt`, `02-hash-e-migrations.txt`, `03-backup.txt`, `04-copia-e-hash.txt`, `05-runner.log`, `06-verificacao.txt`, `08-git-final.txt`, `09-verificacao-final.txt`.
