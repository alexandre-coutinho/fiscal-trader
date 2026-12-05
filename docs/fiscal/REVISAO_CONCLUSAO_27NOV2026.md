# Revisão do módulo fiscal — 27/11/2026

**Natureza:** revisão documental e de testes, sem conexão com banco, sem migration e sem alteração de schema. Não homologa o módulo para produção.

## 1. O que foi verificado

- `fiscal/supabase/migrations/` tinha cinco migrations versionadas naquela data; os checksums locais eram os mesmos registrados em `docs/fiscal/BANCO.md`. As migrations 06 e 07 vieram depois.
- O schema aplicado no projeto de homologação `nvdijjpgbuzacnnjqxbo` tem 20 tabelas de negócio, 21 com RLS, 48 políticas, 20 triggers, 1 view e bucket privado `fiscal-documents`.
- A suíte local cobre schema, RLS, créditos, backup/restauração e o núcleo legado: `tests/test_fiscal.py`, `tests/test_fiscal_schema.py`, `tests/test_fiscal_backup.py`, `tests/test_fiscal_credits.py`, `tests/test_apply_migrations.py`.
- O backup criptografado e a restauração em banco local isolado foram executados em 22/11/2026; o runbook está em `docs/fiscal/BACKUP_RESTAURACAO.md`.
- A separação de responsabilidades permanece: o motor de sinais não calcula imposto, DARF ou patrimônio; o módulo fiscal não controla o motor.
- **Integração com controle patrimonial:** não há módulo de patrimônio/posições neste repositório (decisões de patrimônio/risco ausentes; a D-077 é a fonte de dados, não patrimônio); portanto, não existe integração a verificar. O módulo fiscal opera sobre operações lançadas manualmente.

## 2. O que não foi verificado nesta revisão

- Nenhuma conexão com o Supabase de homologação ou de produção; nenhuma migration aplicada.
- Nenhum upload, leitura ou exclusão no Storage por URL assinada.
- Nenhuma restauração de Auth ou Storage.
- Nenhuma apuração fiscal com dados reais; todos os créditos históricos seguem pendentes de conciliação.
- Nenhuma conferência das regras tributárias vigentes com fonte oficial.

## 3. Pendências que impedem declarar o módulo concluído

| Pendência | Impacto | Responsável |
|---|---|---|
| Stack da aplicação web e backend | não há interface | Operador |
| Método de autenticação e política de sessão | não há login da aplicação | Operador |
| Upload/download/exclusão no Storage | documentos não homologados | Coordinator |
| Restauração integral de Auth e Storage | recuperação incompleta | Coordinator |
| Homologação documental dos 7 créditos | créditos bloqueados para uso | Operador |
| Divergência da declaração de 2018 | crédito anterior não conciliado | Operador |
| Prejuízo de futuro/índices | compensação com ações não analisada | Operador |
| Regras tributárias com fonte e vigência | cálculo não pode ser definitivo | Operador |
| Divergência `fiscal.schema_migrations` × CLI Supabase | risco de `db push`/`reset` indevido | Operador |
| Índices de 23 FKs e índice sem uso | decisão de desempenho | Operador |
| Retenção dos backups | política ausente | Operador |

## 4. Veredito

**Funcional em homologação, não concluído como produto.** O banco, as invariantes e o backup estão verificados; a aplicação web, a autenticação, o Storage, a restauração integral e a homologação dos créditos continuam pendentes. Nenhuma alteração foi feita nesta revisão.
