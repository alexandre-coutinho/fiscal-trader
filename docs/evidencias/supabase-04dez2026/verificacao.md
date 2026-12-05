# Supabase do módulo Fiscal — reverificação após restauração (04/12/2026)

Projeto: `nvdijjpgbuzacnnjqxbo` (`https://nvdijjpgbuzacnnjqxbo.supabase.co`), restaurado pelo operador, `ACTIVE_HEALTHY` confirmado no painel. Nenhum projeto novo; credencial existente em `fiscal/.env.local` (0600, fora do Git) continua válida. Nenhum valor de segredo foi impresso.

## 1. Conectividade

| Verificação | Resultado |
|---|---|
| DNS via 8.8.8.8 / 1.1.1.1 | `104.18.38.10`, `172.64.149.246` |
| DoH Google | Status 0, mesmos IPs |
| REST/Auth sem apikey | HTTP 401 — endpoint vivo |
| Conexão direta | PostgreSQL 17.12, database `postgres`, usuário `postgres` |

Manhã de 04/12: NXDOMAIN nos dois resolvedores, `curl` sem resolução. Tarde: resolve e conecta. A mudança foi externa (painel), nada foi alterado por mim.

## 2. Comparação com as migrations locais

| Item | Remoto | Local (validação 04/12) |
|---|---:|---:|
| Migrations no ledger | 5 | — |
| Checksum arquivo × ledger | 5/5 iguais | — |
| Tabelas de negócio | 20 | 20 |
| Tabela ledger | 1 | 0 (runner não usado) |
| RLS habilitado | 21/21 | 20/20 |
| Políticas `fiscal` | 48 | 48 |
| Políticas `storage` | 3 | 3 |
| Triggers | 20 | 20 |
| Índices | 48 | 47 (sem ledger) |
| CHECK | 79 | 79 |
| View | `credit_balances` | 1 |

As diferenças de tabela/índice são exatamente o ledger `fiscal.schema_migrations`, criado pelo runner. Nenhuma migration foi reaplicada.

## 2.1 Runner oficial

`apply_migrations.py --env fiscal/.env.local --ref nvdijjpgbuzacnnjqxbo --verify`:

- `conexao: ok postgres postgres pg 17.12`
- 5/5 `ignorada: … já aplicada` (nada reaplicado)
- `tabelas_fiscal: 21`, `tabelas_com_rls: 21`, `grants_anon: 0`
- bucket `('fiscal-documents', False, 52428800)`, `politicas_storage: 3`, 2 índices únicos, 20 triggers
- `tabelas_sem_politica: ['schema_migrations']` (por desenho: RLS sem política)
- RLS simulado: dono vê 1, outro vê 0, `anon` recusado, guarda de crédito recusada, fluxo de crédito ok — tudo em transação revertida (`force_rollback`).

## 3. Dados

0 linhas em `accounts`, `brokers`, `documents`, `trades`, `credit_lots`, `credit_movements`, `darfs`, `monthly_assessments`, `tax_rules`, `settings`. `audit_log` com 2 linhas antigas e `auth.users` com 2 contas de teste (já registradas em `APLICACAO_HOMOLOGACAO.md` §5). Nenhum dado fiscal real.

## 4. Limites

- `fiscal/scripts/fiscal_verificacao.py` **não é CLI**: é módulo usado por backup/restauração; as mesmas consultas foram feitas direto por `psql`.
- Página Fiscal: estática, dados só no dispositivo. Não há consumo de Supabase no navegador, e a proposta aprovada proíbe enviar nota/CPF/conta a servidor — então "página usando o banco" não é aplicável sem decisão de arquitetura.
- Sem DDL, sem DML, sem push. Só os dois documentos em `docs/fiscal/` foram alterados.
