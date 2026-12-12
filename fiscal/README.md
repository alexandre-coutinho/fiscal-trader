# Módulo fiscal DayTrade-SwingTrade

Componente fiscal independente do motor de sinais (D-072). Controla operações
realmente executadas, posição, créditos históricos, apuração mensal, DARFs e
declaração anual. Não envia ordens, não conversa com corretora e não usa o
banco do LolaControle.

## Estado

| Etapa | Situação |
|---|---|
| Unidade 1 — auditoria e arquitetura | concluída em 20/11/2026 |
| Unidade 2 - schema, RLS e Storage | migrations 01-11 aplicadas no projeto `nvdijjpgbuzacnnjqxbo`; RLS e invariantes verificadas por SQL. A Migration 08 foi aplicada em 09/12/2026 (A2.19R); 09/10 estão no ledger remoto; a 11 foi aplicada na A2.57.5.3. A Migration 12 está criada/testada no clone, com rollback validado, e **não aplicada no remoto**. |
| Unidade 3 — créditos históricos | entregue em 20/11/2026; 7 créditos pendentes |
| Unidade 4A — Auth, Data API e RLS por HTTP | concluída em 22/11/2026; duas contas e JWT real |
| Backup e restauração | executados em 22/11/2026; restauração local verificada |
| Storage por URL assinada | **não homologado**; nenhum objeto no bucket e nenhum teste ponta a ponta |
| Unidades 4 a 7 | planejadas em `docs/fiscal/ARQUITETURA.md` |

## Documentos

- `docs/fiscal/AUDITORIA.md` — o que existia antes e o que pode ser reaproveitado.
- `docs/fiscal/ARQUITETURA.md` — modelo de dados, segurança, limites e plano.
- `docs/fiscal/BANCO.md` — conexão, migrations, RLS, Storage, backup e capacidade.
- `docs/fiscal/AUTENTICACAO_4A.md` — Auth, Data API, RLS por HTTP e evidências.
- `docs/fiscal/BACKUP_RESTAURACAO.md` — runbook de backup, verificação e restauração.
- `docs/fiscal/RPC_CREATE_NOTE.md` - contrato v1/v2 da RPC `fiscal.create_note`.
- `docs/fiscal/SIDECAR_REMOTO.md` - sidecar `fiscal-remoto-v1`, journal, estados, reconciliação e dry-run (A2.57.3).

## Runner de migrations

O `fiscal/scripts/apply_migrations.py` não aplica nada implicitamente. A CLI atual exige um modo explícito e uma seleção:

```bash
# verificação read-only da 08 já aplicada
python fiscal/scripts/apply_migrations.py --env fiscal/.env.local \
  --ref nvdijjpgbuzacnnjqxbo --region sa-east-1 --verify
```

A aplicação da 08 ocorreu na A2.19R. Não reutilize comandos de aplicação da 08: a migration já está no ledger. Para uma migration futura, consulte `--help`; aplicação exige autorização, checksum próprio e `--confirm-target`. O `--verify` é específico da 08 aplicada e roda em transação read-only; não aplica DDL nem altera o ledger.

`--all-pending` é o único modo de lote. O runner valida o ledger `fiscal.schema_migrations`, exige checksums integrais aprovados, usa advisory lock de sessão, aplica DDL + registro na mesma transação por migration e verifica estruturalmente a 08 antes do commit. `--dry-run` usa transação read-only e não executa DDL nem grava no ledger. O registry local já reconhece a Migration 12 (`20261212200000`), mas ela permanece não aplicada no remoto.

## Estrutura

```
fiscal/
  scripts/
    apply_migrations.py         runner controlado: dry-run, apply, verify e lote
    supabase_env.py             credencial protegida e conferência do project ref
    backup_fiscal.py            dump + manifesto + GPG + SHA-256
    restore_fiscal.py           verificação, restauração local e teste de fumaça
    fiscal_verificacao.py       consultas e comparação entre origem e destino
  supabase/
    config.toml                 configuração local; cadastro público desabilitado
    migrations/                 schema, RLS e Storage
    tests/                      teste pgTAP de cobertura de RLS
```

O motor fiscal em Python e o repositório local entram na Unidade 3.

## Regras que não mudam

- Dinheiro em `numeric`, nunca ponto flutuante.
- Saldo de crédito é derivado de movimentos append-only.
- Crédito nasce pendente de conciliação; homologação exige evidência.
- Documento fiscal é privado e nunca vai para o Git.
- Cálculo fiscal é determinístico; modelo de IA não apura imposto.
