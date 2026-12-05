# Diff documental — Migration 06 (rev2)

Extraído de `docs/fiscal/MIGRATION_06.md` (04/12/2026).

## Diff documental

### 7.1 Arquivos

| Arquivo | Estado |
|---|---|
| `fiscal/supabase/migrations/20261120120000_fiscal_01_schema.sql` … `20261120120400_fiscal_05_credit_invariants.sql` | **inalterados** |
| `fiscal/supabase/migrations/20261204150000_fiscal_06_notes.sql` | **a criar na aplicação** (cópia do SQL desta proposta) |
| `docs/fiscal/MIGRATION_06.md` | este documento |
| `docs/fiscal/BANCO.md`, `docs/fiscal/APLICACAO_HOMOLOGACAO.md` | atualizar **depois** da aplicação, com data/checksum/verificação |
| `fiscal/scripts/apply_migrations.py` | inalterado; já descobre `*.sql`, ordena e registra checksum |
| `docs/fiscal/evidencias/migration-06-rev2-04dez2026/historico/proposta-rev1/` | proposta rev1 preservada, com hashes |

### 7.2 Objetos

| Objeto | Antes (01–05) | Depois (06) | Δ |
|---|---:|---:|---:|
| Tabelas no schema `fiscal` | 20 | 21 | +1 |
| Tabelas com RLS | 20 | 21 | +1 |
| Políticas `fiscal` | 48 | 50 | +2 |
| Triggers não internos | 20 | 28 | +8 |
| Funções `fiscal` | 7 | 15 | +8 |
| Funções novas `SECURITY DEFINER` | — | 1 | só `guard_note_insert` |
| Índices (inclui PK/unique) | 47 | 57 | +10 (5 explícitos + 5 automáticos) |
| CHECK | 79 | 96 | +17 |
| Linhas em `tax_rules` | 0 | 0 | 0 |

Os números “depois” foram medidos no banco descartável com as 01–05 + 06; os “antes” vêm da aplicação de 21/11/2026 e da recontagem local. A diferença de índices inclui os quatro índices automáticos de PK/unique da nova tabela e o índice da constraint trigger; os cinco índices explícitos estão no §4.2.

### 7.3 O que muda para quem lê o banco

- `fiscal.notes` passa a existir e é a fonte do histórico da nota.
- `trades` ganha três colunas opcionais; operações antigas continuam válidas com `NULL`.
- `instruments` ganha `expiry_date`; o catálogo continua somente leitura para o operador.
- Nenhuma view existente muda; `credit_balances` e as apurações continuam iguais.
- `audit_log` continua sem conteúdo fiscal: a nova trigger usa o mesmo `log_change()`/`audit_meta()`.

---
