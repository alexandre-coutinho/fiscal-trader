# Aplicação da RPC `fiscal.create_note` — relatório

- **Data/hora:** 04/12/2026, 17:18 (America/Sao_Paulo) — 20:18 UTC
- **Projeto:** `DayTrade-SwingTrade`, ref `nvdijjpgbuzacnnjqxbo`
- **Banco:** PostgreSQL 17.12, região `sa-east-1`
- **Autorização:** operador autorizou expressamente a aplicação da RPC aprovada
- **Resultado:** **função aplicada e verificada**; nenhuma nota, operação ou usuário criado

---

## 1. Estado inicial do Git

- Branch `main`; HEAD `74c2fe773d3863c9a2782e5477da2a6b59fd3ea4`
- Alteração preexistente preservada: `docs/PROPOSTA_SITE_FISCAL_RISCO.md`
- Proposta, RPC, evidências e migrations 06/07 não rastreadas
- Nenhum arquivo descartado

Arquivo: `00-git-e-hash.txt`.

## 2. Pré-verificação

| Item | Resultado |
|---|---|
| API REST | HTTP `401` (projeto responde) |
| Conexão | PostgreSQL 17.12 |
| Ledger | 6 migrations (01–06) |
| `fiscal.create_note` | **não existia** (`to_regprocedure` nulo, nenhuma função com esse nome) |
| Dados | `notes` 0, `trades` 0, `brokers` 0, `accounts` 0, `instruments` 0, `tax_rules` 0 |
| Hash aprovado | `25c6635ba6d5d00ac36f7bd4de651c17026c0a38c3b7c873614cac73c8444a49` |

Arquivo: `01-preflight.txt`.

## 3. Hash e cópia

| Origem | SHA-256 |
|---|---|
| `Shared/fiscal-rpc-create-note-04dez2026/create_note.sql` | `25c6635b…` |
| Cópia para `fiscal/supabase/migrations/20261204170000_fiscal_07_create_note.sql` | `25c6635b…` |
| Ledger após aplicação | `25c6635b…` |

O conteúdo não foi alterado. Arquivos: `02-copia-e-hash.txt`, `03-runner.log`.

## 4. Aplicação

```bash
.venv/bin/python fiscal/scripts/apply_migrations.py \
  --env fiscal/.env.local \
  --ref nvdijjpgbuzacnnjqxbo \
  --verify
```

- 01–06: `ignorada ... já aplicada` (nenhuma reaplicação)
- 07: `aplicada: 20261204170000 8 comandos 25c6635ba6d5`
- Verificação do runner: 22 tabelas, 22 com RLS, `grants_anon: 0`, 28 triggers, bucket privado, testes de RLS simulados passando.

## 5. Verificação read-only posterior

| Item | Resultado |
|---|---|
| Ledger | `20261204170000`, checksum aprovado, aplicado em 20:18 UTC |
| Assinatura | `fiscal.create_note(p_client_id uuid, p_content jsonb, p_supersedes_id uuid)` → `jsonb` |
| Segurança | `SECURITY INVOKER` (`prosecdef=false`), `search_path=''` |
| Dono | `postgres` |
| ACL | `postgres`, `authenticated`; sem `anon`/`public` |
| `anon` executa | não |
| `authenticated` executa | sim |
| Helpers (`validate_note_content`, `note_number_field`, `sha256_text`) | `authenticated` sim; `anon` não |
| `SECURITY DEFINER` novos | nenhum; lista igual à anterior |
| Estrutura | 22 tabelas, 50 políticas, 28 triggers, 16 funções |
| Dados | `notes` 0, `trades` 0, catálogos 0, `tax_rules` 0, `audit_log` 2 (inalterado) |
| Chamada da RPC | nenhuma |

Arquivo: `04-verificacao.txt`.

## 6. Estado final do Git

- Novos: `docs/fiscal/MIGRATION_06.md`, `docs/fiscal/RPC_CREATE_NOTE.md`, `docs/fiscal/evidencias/`, `fiscal/supabase/migrations/20261204150000_fiscal_06_notes.sql`, `fiscal/supabase/migrations/20261204170000_fiscal_07_create_note.sql`
- Modificação preexistente preservada: `docs/PROPOSTA_SITE_FISCAL_RISCO.md`
- **Sem commit, push ou deploy**

Arquivo: `05-git-final.txt`.

## 7. Limites respeitados

- RPC não chamada com dados reais
- Nenhum usuário Auth criado ou alterado; cadastro público inalterado
- Nenhuma corretora, conta ou instrumento criado
- Nenhuma nota/operação gravada
- `tax_rules` intocada
- Página Fiscal não alterada

## 8. Pendências para uso real

1. Cadastrar corretora, conta (rótulo) e instrumentos no catálogo — hoje vazio.
2. A página precisa de login e seleção de conta; a RPC exige `account_id`.
3. `executed_at` é 00:00 local (placeholder); posição/preço médio intraday precisam de fonte de hora.
4. Confirmar `compra = D`/`venda = C` com uma nota real.
5. A RPC só deve ser chamada depois da aprovação da página/fila.

## 9. Evidências

`00-git-e-hash.txt`, `01-preflight.txt`, `02-copia-e-hash.txt`, `03-runner.log`, `04-verificacao.txt`, `05-git-final.txt`.
