# Módulo fiscal DayTrade-SwingTrade

Componente fiscal independente do motor de sinais (D-072). Controla operações
realmente executadas, posição, créditos históricos, apuração mensal, DARFs e
declaração anual. Não envia ordens, não conversa com corretora e não usa o
banco do LolaControle.

## Estado

| Etapa | Situação |
|---|---|
| Unidade 1 — auditoria e arquitetura | concluída em 20/11/2026 |
| Unidade 2 — schema, RLS e Storage | migrations aplicadas no projeto `nvdijjpgbuzacnnjqxbo` em 21/11/2026; RLS e invariantes verificadas por SQL |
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

## Estrutura

```
fiscal/
  scripts/
    apply_migrations.py         aplica migrations e verifica o banco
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
