# Banco e segurança do módulo fiscal

**Status:** migrations **01-11 aplicadas** no projeto de homologação `nvdijjpgbuzacnnjqxbo`, com RLS e invariantes verificadas por SQL. A **Migration 08** foi aplicada em 09/12/2026 (A2.19R); as **Migrations 09 e 10** estão no ledger remoto desde a A2.57.4; a **Migration 11** foi aplicada uma única vez na **A2.57.5.3**. A **Migration 12** (`20261212200000_fiscal_12_revoke_legacy_writes.sql`) existe somente localmente, foi testada no clone restaurado e **não foi aplicada no remoto**; as ACLs de produção permanecem no estado anterior às quatro revogações. O ambiente local tem PostgreSQL 17.12 (`psql`, `pg_dump`, `pg_restore`); a A2.57.3 usou um container local isolado (`fiscal-a257-pg`, `127.0.0.1:55450`) para 01-11. Continua sem uso de Supabase CLI. Ver `docs/fiscal/APLICACAO_HOMOLOGACAO.md` e o pré-flight read-only da A2.13 abaixo.

**A2.48/A2.50/A2.52 (histórico):** as Migrations 09 e 10 foram corrigidas localmente em PostgreSQL 17 descartável e estão **aplicadas no projeto remoto**; naquela etapa o ledger estava em 01-10 e hoje está em 01-11. A A2.48 corrigiu o backfill de linhagem da 09, preservando `updated_at` e auditoria. A A2.50 corrigiu os achados P1/P2 da revisão independente (linhagem v1/v2, conta nula, identidade, view fiscal, UPDATE de trades, rateios, vínculos, autoria, proveniência, replay e reexecução). A A2.52 corrigiu a hierarquia de custos antes do INSERT e tornou `components_sha256` o hash do estado persistido, com validação adiada e escrita de componentes encapsulada. O registry do runner contém os checksums locais atualizados. A 11 foi aplicada na A2.57.5.3; a 12 permanece local e exige autorização específica para aplicação.

**A2.57.3 (histórico):** naquela etapa, a Migration 11 (`20261212190000_fiscal_11_server_protections.sql`) era candidata local e ainda não aplicada. Ela reforça o contrato v3 no banco: limite total de 1.000 componentes, soma exata de custos em centavos, somente `acoes_a_vista`/`a_vista`, origem manual sem importação, bruto positivo e IRRF com `net_treatment='separado'`. A RPC `create_note_v3` passou a ser um wrapper de pré-validação; a implementação anterior foi preservada como `create_note_v3_impl`, sem EXECUTE para clientes. A fila deduplicada `fiscal_internal.v3_hash_pending` continua validando o estado persistido uma vez por nota no commit. O sidecar `fiscal-remoto-v1:<owner>`, o journal IndexedDB, a reconciliação read-only, o backup manual integrado e o dry-run estão implementados no cliente; **não há sincronização real**. Checksum da 11: `112dfcf7df30f200a07b36b147b02ce5fab52999796169edf07cd1e4def2ed25`. A 11 foi aplicada depois, na **A2.57.5.3**.

**A2.57.5.7/A2.57.5.8/A2.57.5.9:** a Migration 12 (`20261212200000_fiscal_12_revoke_legacy_writes.sql`, SHA-256 `fa1f5f9a5b42b6d7efed43066c7a4822e8e49e5f0566344ea2d4f4a5cf7c035e`) revoga EXECUTE da RPC v2 para `authenticated`, INSERT em `fiscal.notes`/`fiscal.trades`, UPDATE em `fiscal.trades` e UPDATE de `fiscal.notes.irrf_section_status`. A criação e os testes ocorreram na **A2.57.5.7**; a revisão independente na **A2.57.5.8**; a reconciliação documental e o novo pacote de release na **A2.57.5.9**. A suíte SQL contém 38 asserções e o rollback foi validado com zero diferenças de ACL/catálogo. A **A2.57.5.10** auditou a identificação; a **A2.57.5.11** corrigiu a documentação, mas o release permanece **A2.57.5.9**. **A Migration 12 não foi aplicada em produção.** O backup pós-Migration 11 e a validação estão nos artefatos de A2.57.5.7 em Downloads (`FiscalTrader-backups/A2.57.5.7-2026-12-12`), fora do repositório.

## 1. Arquivos

| Caminho | Conteúdo |
|---|---|
| `fiscal/supabase/config.toml` | configuração local; cadastro público desabilitado |
| `fiscal/supabase/migrations/20261120120000_fiscal_01_schema.sql` | schema `fiscal`, 20 tabelas, views e gatilhos |
| `fiscal/supabase/migrations/20261120120100_fiscal_02_rls.sql` | RLS, políticas e privilégios |
| `fiscal/supabase/migrations/20261120120200_fiscal_03_storage.sql` | bucket privado e políticas do Storage |
| `fiscal/supabase/migrations/20261120120300_fiscal_04_credit_evidence.sql` | evidência e origem dos créditos |
| `fiscal/supabase/migrations/20261120120400_fiscal_05_credit_invariants.sql` | invariantes e triggers de crédito |
| `fiscal/supabase/migrations/20261204150000_fiscal_06_notes.sql` | notas, linhas, RLS e validação |
| `fiscal/supabase/migrations/20261204170000_fiscal_07_create_note.sql` | RPC `create_note` v1, aplicada |
| `fiscal/supabase/migrations/20261207180000_fiscal_08_client_line_id.sql` | `client_line_id`, índice, guardas, hash canônico e `create_note` v2; **aplicada em 09/12/2026 (A2.19R)** |
| `fiscal/supabase/migrations/20261210120000_fiscal_09_avista_v3.sql` | contrato à vista v1.2, entidades de custo/IRRF/documentos/grupos/transferências e `create_note_v3`; **aplicada no remoto (ledger atual 01-11)** |
| `fiscal/supabase/migrations/20261210130000_fiscal_10_integrity_hardening.sql` | concorrência, hash de componentes, allowlists, reconciliação, IRRF, custos, linhagem e referências documentais; **aplicada no remoto (ledger atual 01-11)** |
| `fiscal/supabase/migrations/20261212190000_fiscal_11_server_protections.sql` | proteções server-side v3 (limite 1.000, soma de custos, mercado/origem/bruto/IRRF), wrapper `create_note_v3`; **aplicada no remoto na A2.57.5.3 (ledger 01-11)** |
| `fiscal/supabase/migrations/20261212200000_fiscal_12_revoke_legacy_writes.sql` | quatro revogações de escrita legada para `authenticated`; **local A2.57.5.7/.8, não aplicada no remoto** |
| `fiscal/supabase/tests/fiscal_11_server_protections_test.sql` | testes SQL da Migration 11 em PostgreSQL 17 isolado |
| `fiscal/supabase/tests/fiscal_12_revoke_legacy_writes_test.sql` | testes SQL da Migration 12 no clone restaurado |
| `fiscal/supabase/tests/fiscal_rls_test.sql` | teste pgTAP de cobertura de RLS |

## 2. Desenvolvimento local

Pré-requisitos: Docker está disponível e foi usado na A2.57.3 para um container PostgreSQL 17.12 isolado; a Supabase CLI não é usada. O cliente PostgreSQL 17.12 e um cluster local também permitem restaurar backups em banco isolado (ver `docs/fiscal/BACKUP_RESTAURACAO.md`).

```bash
# a partir da raiz do repositório
npx supabase --workdir fiscal start      # sobe Postgres, Auth, Storage e Studio locais
npx supabase --workdir fiscal db reset   # aplica as migrations do zero
npx supabase --workdir fiscal test db    # roda o teste pgTAP de RLS
npx supabase --workdir fiscal stop
```

Portas padrão: API `54321`, banco `54322`, Studio `54323`.

Com Docker, o container PostgreSQL 17.12 isolado foi usado na A2.57.3; sem Docker/Supabase CLI, o restante do ambiente local continua limitado ao motor Python e ao repositório JSONL. O adaptador PostgreSQL já foi exercitado contra o banco de homologação por conexão direta.

## 3. Projeto remoto - 01-11 aplicadas

**Projeto:** ref `nvdijjpgbuzacnnjqxbo` (`https://nvdijjpgbuzacnnjqxbo.supabase.co`), projeto `DayTrade-SwingTrade`, região `sa-east-1`, plano Free, PostgreSQL 17.12 e estado `ACTIVE_HEALTHY`.

**Foto histórica (A2.13, somente leitura):**

| Verificação | Resultado |
|---|---|
| Ledger `fiscal.schema_migrations` | exatamente 7 linhas, versões 01–07, com nomes/checksums iguais aos arquivos locais |
| Migration 08 no ledger | ausente |
| `notes` / `trades` | 0 / 0 linhas |
| `trades.note_id IS NOT NULL` | 0 |
| `brokers` / `accounts` / `instruments` | 0 / 0 / 0 |
| `trades.client_line_id` | ausente |
| `trades_owner_client_line_uq` | ausente |
| Funções novas da 08 | ausentes |
| RPC remota | v1, `SECURITY INVOKER`, `search_path=''`, `EXECUTE` para `authenticated`, sem `anon` |
| RLS `notes`/`trades` | habilitado, políticas de proprietário presentes |
| Ledger | RLS habilitado, PK em `version`, sem políticas e sem grants para `PUBLIC`/`anon`/`authenticated` |
| Triggers anteriores | habilitados, inclusive `notes_lines_complete` |
| Data API | ativa e schema `fiscal` exposto (confirmação manual do proprietário) |

Essa foto foi obtida por leitura read-only; nenhuma DDL, grant ou escrita foi executada. O dry-run da A2.13 **não foi executado** nesta fase porque `fiscal/.env.local` não existe e `SUPABASE_DB_URL` não está configurada; a tentativa única falhou antes de qualquer conexão, sem contorno. A foto acima é a evidência fornecida. Essa pendência foi superada pelo dry-run da A2.18 e pela aplicação da Migration 08 na A2.19R.

O estado histórico de 21-22/11/2026 tinha **cinco** migrations; as 06 e 07 foram aplicadas depois e estão documentadas em `docs/fiscal/MIGRATION_06.md` e `docs/fiscal/RPC_CREATE_NOTE.md`. A Migration 08 foi aplicada em 09/12/2026 (A2.19R), após o dry-run aprovado na A2.18; naquela etapa o ledger remoto passou a ter 01-08. As Migrations 09 e 10 foram aplicadas posteriormente; a 11 foi aplicada na A2.57.5.3. O ledger atual tem **01-11**; a Migration 12 permanece local, testada somente no clone.

**Divergência de controle de migrations (22/11/2026):** o projeto registra as migrations em `fiscal.schema_migrations`, tabela criada pelo runner. A ferramenta de migrations do Supabase consulta `supabase_migrations.schema_migrations`, que **não existe** no projeto, e por isso retorna lista vazia. Os checksums do banco conferem com os arquivos locais. A reconciliação exige análise própria; não execute `supabase db push` nem `db reset --linked` para "alinhar" o histórico.

### 3.1 Runner fortalecido (A2.12/A2.13)

O runner não aplica nada implicitamente. A CLI atual exige modo explícito, seleção e, para `--only`, checksum integral:

```bash
# verificação read-only da 08 já aplicada
python fiscal/scripts/apply_migrations.py --env fiscal/.env.local \
  --ref nvdijjpgbuzacnnjqxbo --region sa-east-1 --verify
```

A aplicação da 08 ocorreu na A2.19R. Não reutilize comandos de aplicação ou dry-run da 08: a migration já está no ledger. O `--verify` é específico da 08 aplicada e roda em transação read-only; não aplica DDL nem altera o ledger.

A Migration 08 é mantida em LF e o `.gitattributes` da raiz força `text eol=lf` especificamente para esse arquivo, inclusive em Windows com `core.autocrlf=true`. O hash CRLF histórico `e600ae2c3b2dd4dd31c4645db40f1e0c1bebb54c71f054ff65eb80c18218e19c` não é mais aceito. Qualquer alteração no SQL exige recalcular o SHA-256 integral e atualizar a allowlist do runner antes de aplicar.

Controles:

- `--only VERSION` seleciona exatamente uma migration; ela precisa ser a próxima pendente.
- `--all-pending` é o único modo de lote; usa transações independentes por migration.
- `--checksum` exige SHA-256 completo (64 hex) e precisa coincidir com o registry aprovado.
- `--region sa-east-1` é confirmação humana obrigatória; no host direto a região não é comprovada pelo hostname.
- `--confirm-target nvdijjpgbuzacnnjqxbo@sa-east-1` é obrigatório em `--apply`.
- O runner valida o ledger, recusa ledger ausente/vazio, exige RLS/ACL limpa no ledger e não recria a tabela.
- Um advisory lock de sessão impede runners concorrentes; o lock é liberado em `finally` e pelo fechamento da conexão.
- DDL + INSERT no ledger + verificação da 08 ocorrem na mesma transação por migration; falha faz rollback.
- `--dry-run` usa transação read-only e não executa DDL nem grava no ledger.

Se for necessário repetir em outro projeto:

1. confirmar org, região e plano no painel;
2. configurar a credencial em `fiscal/.env.local`, fora do Git;
3. executar `--dry-run` com `--only`, `--checksum` e `--region`;
4. só depois de revisão, executar `--apply` com `--confirm-target`;
5. registrar a nova evidência em `docs/fiscal/`.

O projeto do LolaControle não é referenciado em nenhum passo, em nenhum arquivo e em nenhuma variável.

## 4. Conexão e credenciais

| Variável | Onde usa | É segredo? |
|---|---|---|
| `SUPABASE_URL` | aplicação e backend | não |
| `SUPABASE_ANON_KEY` | navegador e backend | não (chave publicável) |
| `SUPABASE_SERVICE_ROLE_KEY` | **somente backend** | sim |
| `SUPABASE_DB_URL` | migrations e backup | sim |

Regras:

- `service_role` nunca vai para o navegador, para o repositório, para log ou para captura de tela.
- Nenhuma credencial no `config.toml`; ele só tem portas e opções locais.
- Segredos ficam em arquivo de ambiente fora do Git ou no gerenciador de segredos do servidor.
- O runner `fiscal/scripts/apply_migrations.py` recusa arquivo de credencial que não seja `0600`/`0400`, de outro dono, link simbólico, versionado ou fora do `.gitignore`.
- A chave publicável sozinha não lê dado: sem JWT de usuário, as políticas não liberam nada.
- Rotação: trocar a chave do projeto invalida sessões; o procedimento deve ser registrado quando houver projeto.

## 5. Modelo de acesso

| Papel | Uso | Acesso ao schema `fiscal` |
|---|---|---|
| `anon` | não usado | nenhum privilégio e nenhuma política |
| `authenticated` | operador logado | `select` e escrita conforme a política de cada tabela |
| `service_role` | tarefa administrativa de servidor | ignora RLS; uso restrito e auditado |
| `postgres` | migrations | dono dos objetos; não é usado pela aplicação |

O schema `fiscal` está na lista de schemas expostos do PostgREST, tanto no `config.toml` local quanto no projeto remoto (habilitado em 21/11/2026), porque a aplicação consulta com o JWT do operador. A proteção é a RLS, não o obscurecimento do schema. Requisições ao schema precisam de `Accept-Profile: fiscal` (leitura) ou `Content-Profile: fiscal` (escrita).

### 5.1 O que cada política garante

- Leitura e escrita sempre filtradas por `owner_id = auth.uid()`.
- `anon` não tem `usage` no schema nem privilégio em tabela.
- `credit_movements` e `audit_log` não aceitam `UPDATE` nem `DELETE`: a trigger `fiscal.reject_mutation()` recusa.
- `audit_log` não aceita `INSERT` do cliente; só a trigger `fiscal.log_change()` escreve.
- `instruments` e `tax_rules` são somente leitura para o operador; inclusão é feita por migration ou backend.
- `capacity_checks` é somente leitura para o operador.
- O bucket `fiscal-documents` é privado, e o caminho do objeto precisa começar pelo `owner_id`.
- O `audit_log` guarda identificadores, situação e **nomes** dos campos alterados; nunca valor, documento, observação ou divergência.
- As invariantes de crédito são fechadas por trigger, não só pela aplicação: crédito nasce pendente, campos de origem são imutáveis, homologação exige evidência distinta do relato, utilização não passa do saldo e estorno só referencia utilização do mesmo crédito, uma vez.
- O trigger de movimento bloqueia a linha do crédito com `for update`, serializando utilizações concorrentes.

## 6. Verificação de RLS

### 6.1 Estática, já executada

`tests/test_fiscal_schema.py` prova, por leitura das migrations:

- toda tabela do schema tem RLS habilitada;
- toda tabela tem ao menos uma política;
- nenhuma política é destinada a `anon`;
- `credit_movements` e `audit_log` não têm política de atualização ou exclusão;
- só `import_rows` aceita exclusão;
- bucket nasce privado e a política confere a pasta do dono;
- nenhuma coluna monetária usa ponto flutuante;
- nenhum segredo nos arquivos do módulo.

Isso **não** prova comportamento em banco. A prova comportamental exige a execução abaixo.

### 6.2 Comportamental, quando houver banco

```sql
-- 1. RLS ligada em todas as tabelas
select c.relname, c.relrowsecurity
from pg_class c
join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'fiscal' and c.relkind = 'r'
order by 1;

-- 2. Toda tabela com política
select t.tablename,
       count(p.policyname) as politicas
from pg_tables t
left join pg_policies p
       on p.schemaname = t.schemaname and p.tablename = t.tablename
where t.schemaname = 'fiscal'
group by t.tablename
having count(p.policyname) = 0;   -- precisa voltar vazio

-- 3. Nenhuma política para anon
select * from pg_policies
where schemaname = 'fiscal' and 'anon' = any (roles);
```

Teste de isolamento com dois usuários fictícios:

1. criar usuário A e usuário B no Auth local;
2. inserir uma operação com A;
3. autenticar como B e tentar `select`, `update` e `delete`;
4. resultado esperado: zero linhas no `select`, zero linhas afetadas na escrita;
5. repetir para `credit_lots`, `credit_movements`, `documents` e `darfs`;
6. tentar `insert` em `audit_log` e `update` em `credit_movements` — esperado erro.

O teste pgTAP `fiscal/supabase/tests/fiscal_rls_test.sql` cobre a estrutura. O teste de dois usuários precisa de JWT e é executado no ambiente local com `supabase test db` ou script próprio.

## 7. Storage

- Bucket: `fiscal-documents`, privado.
- Caminho: `<owner_id>/<document_id>/<nome-do-arquivo>`.
- Limite por arquivo: 50 MB (máximo do plano Free), validado também em `fiscal.documents.byte_size`.
- Tipos aceitos: PDF, PNG, JPEG, CSV, XLS e XLSX.
- Acesso: URL assinada com prazo curto, gerada no backend; nunca URL pública.
- Documento é imutável: corrigir significa novo objeto e nova linha em `fiscal.documents`.
- Exclusão de objeto é permitida ao dono para corrigir envio errado; o registro e a auditoria permanecem.

## 8. Backup e restauração

Sem backup automático no plano Free, o backup é responsabilidade do projeto.

O procedimento está implementado e foi executado em 22/11/2026: dump `pg_dump -Fc` do schema `fiscal` (e de `fiscal_internal`, quando a fila da A2.54 existe), manifesto com contagens e checksums, JSONL histórico, pacote `tar.gz` cifrado com GPG AES-256, SHA-256 e transferência manual para o Google Drive.

- Runbook completo: `docs/fiscal/BACKUP_RESTAURACAO.md`.
- Scripts: `fiscal/scripts/backup_fiscal.py` e `fiscal/scripts/restore_fiscal.py`.
- Pacote validado: `/home/openbot/Backups/DayTrade-SwingTrade/daytrade-swingtrade-fiscal-20261122T182012Z.tar.gz.gpg`.
- Restauração verificada em `dts_restore_test_20261122`, PostgreSQL 17.12: 21 tabelas, 21 com RLS, 48 políticas, 20 triggers, 1 view e 5 migrations então existentes com checksums iguais.

Limites: Auth e Storage não fazem parte do backup; não houve restauração integral do Supabase. Agendamento, retenção e exclusão automática continuam **decisão do operador** e não estão implementados.

## 9. Capacidade

Limites oficiais do plano Free, consultados em 20/11/2026 em `https://supabase.com/pricing`:

| Recurso | Limite |
|---|---|
| Banco | 500 MB |
| Storage | 1 GB |
| Egress | 5 GB/mês |
| Egress em cache | 5 GB/mês |
| Upload por arquivo | 50 MB |
| Projetos ativos | 2 |
| Pausa por inatividade | 1 semana |

Alertas: 70% (`atencao`), 85% (`critico`), 95% (`limite`). A medição vai para `fiscal.capacity_checks`, com os limites usados naquele momento — se o Supabase mudar a tabela de preços, o histórico continua legível.

Consulta de banco:

```sql
select pg_size_pretty(pg_database_size(current_database()));
```

Storage e egress são medidos pela API do Supabase ou pelo painel e registrados pelo backend; não são inferidos por `pg_database_size`.

## 10. Checklist antes de qualquer uso real

- [x] Projeto remoto de homologação autorizado e migrations 01-11 aplicadas; região `sa-east-1` confirmada pelo pooler e pelo painel.
- [x] Migrations 01-11 aplicadas sem erro e registro de versão/checksum; a 11 foi aplicada na A2.57.5.3.
- [ ] Migration 12 permanece local, testada no clone; aplicação remota depende de autorização específica.
- [x] Pré-flight read-only A2.13 (histórico) confirmou ledger 01-07, ausência da 08 e tabelas vazias; a A2.19R aplicou a 08.
- [x] Migration 08 aplicada e verificada na A2.19R; 41 comandos e verificações estruturais aprovadas.
- [x] Dry-run remoto da A2.18 aprovado; aplicação da A2.19R confirmada. A tentativa da A2.13 permanece histórica.
- [x] RLS estrutural e comportamental verificada com dois usuários por SQL.
- [x] Invariantes de crédito exercitadas em banco real (saldo, estorno cruzado, homologação sem evidência).
- [x] `anon` recusado em `select` de tabela fiscal.
- [x] Bucket privado; a URL pública não foi exercitada.
- [x] Backup executado, criptografado e restaurado em ambiente de teste — ver `docs/fiscal/BACKUP_RESTAURACAO.md`.
- [ ] `service_role` ausente do frontend e dos logs — não há frontend ainda; verificar quando existir.
- [x] Data API/PostgREST habilitada e schema `fiscal` exposto; testes HTTP com JWT real executados em 22/11/2026.
- [x] Duas contas Auth criadas e cadastro público desabilitado; o fluxo HTTP foi exercitado com as duas identidades.
- [ ] Limites de capacidade medidos e alertas configurados.
- [ ] Nenhum documento fiscal no Git.

## 11. Advisors e desempenho (22/11/2026)

Nenhuma alteração foi aplicada. Os itens abaixo são registro e proposta.

### 11.1 Security Advisor

- **Proteção contra senhas vazadas desabilitada.** O recurso não existe no plano Free. Fica aceito como limitação do plano; não há upgrade nem contorno.
- **`rls_enabled_no_policy` em `fiscal.schema_migrations`.** Intencional: o ledger não tem política e não recebe privilégio de `anon` nem de `authenticated`. Criar política só para silenciar o aviso abriria acesso — não fazer.
- Nenhum outro alerta de segurança foi apontado.

### 11.2 Performance Advisor — chaves estrangeiras sem índice

A medição confirma **23 chaves estrangeiras sem índice que comece pelas colunas da FK**. Dessas, 20 não têm nenhum índice contendo as colunas; 3 aparecem apenas como coluna secundária de um índice composto.

Distribuição:

| Grupo | Colunas | Observação |
|---|---|---|
| Documento do dono | `document_id, owner_id`, `source_document_id, owner_id`, `import_id, owner_id`, `generated_document_id, owner_id`, `payment_document_id, owner_id` | usadas em filtros por documento e em `ON DELETE` |
| Catálogo | `instrument_id`, `asset_category`, `market` | poucas linhas no catálogo; impacto baixo |
| Conta e crédito | `account_id, owner_id`, `reverses_movement_id, owner_id` | consultas por conta e estorno |

Proposta (não aplicada):

1. índice composto `(owner_id, <fk>)` nas tabelas com `owner_id`, porque a RLS sempre filtra pelo dono e o índice serve à política e à junção;
2. índice simples em `instrument_id`, `asset_category` e `market` nas tabelas de movimento, se o volume justificar;
3. medir com `pg_stat_user_tables` e `EXPLAIN` antes de decidir; com o banco vazio, qualquer ganho é hipotético.

### 11.3 Índice sem uso

`fiscal.trades_owner_date_idx` tem `idx_scan = 0`, esperado num banco sem dados e sem aplicação. Não remover agora: ele sustenta a consulta por dono e data que a aplicação vai usar. Reavaliar depois de uso real.

### 11.4 Health lints

Consulta vazia no momento da validação: nenhum lint de saúde pendente.

## 12. Estado em 04/12/2026 — projeto restaurado (histórico)

O projeto `nvdijjpgbuzacnnjqxbo` deixou de resolver em DNS (NXDOMAIN em Google e Cloudflare) na manhã de 04/12/2026 e voltou a resolver no início da tarde, após restauração pelo operador, que confirmou `ACTIVE_HEALTHY` no painel. Nenhum projeto novo foi criado.

Reverificação **somente leitura**, sem reaplicar migration e sem gravar linha:

| Verificação | Resultado |
|---|---|
| DNS (8.8.8.8 / 1.1.1.1 / DoH Google) | resolve (`104.18.38.10`, `172.64.149.246`) |
| API REST/Auth | `401` sem `apikey` — endpoint vivo |
| Conexão de banco | PostgreSQL 17.12, database `postgres`, usuário `postgres` |
| `fiscal.schema_migrations` | 5 versões, `applied_at` de 21/11/2026 |
| Checksum arquivo × ledger | 5/5 iguais |
| Tabelas de negócio / ledger | 20 / 1 |
| RLS habilitado | 21/21 relações (nenhuma sem RLS) |
| Políticas `fiscal` / `storage` | 48 / 3 |
| Triggers / índices / CHECK | 20 / 48 / 79 |
| Bucket `fiscal-documents` | privado, 50 MB |
| Dados fiscais | 0 linhas nas 20 tabelas, exceto `audit_log` com 2 linhas antigas; `auth.users` com 2 contas de teste |

Nada foi reaplicado. A foto completa está em `docs/fiscal/APLICACAO_HOMOLOGACAO.md` §7.

> **Atualização A2.13:** o ledger evoluiu para 01-07; a Migration 08 era candidata local e não estava no ledger. Os números de 5 versões acima são a foto histórica de 04/12/2026. A A2.19R aplicou a 08; esta nota permanece histórica.

**Observação operacional:** os arquivos 02 e 03 não são idempotentes quando executados crus por `psql` (`create policy` sem `drop`); a idempotência do fluxo oficial é a do runner, que pula versão registrada no ledger. Não rodar SQL de migration manualmente no projeto.

## 13. Preparação local dos catálogos (A2.28 — sem operação remota)

A A2.28 preparou localmente o fluxo de catálogos da primeira nota, **sem executar nenhuma consulta, cadastro ou transmissão no Supabase**. A fotografia remota anterior (catálogos vazios na última verificação) não foi revalidada nesta etapa.

**Corretora e conta previstas**

- Corretora: `Clear`.
- Conta: rótulo `Clear`, vinculada à corretora `Clear`.
- O número completo da conta não é armazenado, exibido, testado ou documentado. O frontend envia somente `{ name }` para corretora e `{ broker_id, label }` para conta; `owner_id` é aplicado pelo banco a partir de `auth.uid()`.
- `brokers` e `accounts` têm INSERT/UPDATE para `authenticated`, limitado pela RLS ao próprio dono. A ponte do frontend usa a sessão autenticada e valida o usuário esperado antes e depois da operação.

**Instrumentos previstos**

| Ticker | Categoria | Vencimento |
|---|---|---|
| `WDO F27` | `futuro_dolar` | `2027-01-04` |
| `WIN Z26` | `futuro_indice` | `2026-12-16` |

`fiscal.instruments` permanece somente leitura para o navegador. A escrita é administrativa: o script `fiscal/supabase/admin/seed_instruments_nota_951287.sql` foi preparado, é idempotente e aborta em divergência de categoria ou vencimento, mas **ainda não foi executado**. Ele não é migration e não cria a Migration 09.

**Estado**

- Nenhuma corretora, conta ou instrumento foi cadastrado remotamente.
- Nenhuma chamada PostgREST/RPC/HTTP foi feita pela interface ou pelos testes; os testes usam mocks locais.
- A nota `951.287` permanece intacta e **não foi transmitida**.
- A execução do seed, o cadastro remoto dos catálogos e a transmissão continuam dependendo de autorizações explícitas separadas.

## 14. Migrations 09-11 e estado do ledger (A2.44/A2.46/A2.48/A2.50/A2.52/A2.54/A2.57.3/A2.57.4.1)

As Migrations 09 (`20261210120000_fiscal_09_avista_v3.sql`) e 10 (`20261210130000_fiscal_10_integrity_hardening.sql`) estão no repositório local e **aplicadas no projeto remoto** (ledger 01-11). A Migration 11 (`20261212190000_fiscal_11_server_protections.sql`) foi aplicada na **A2.57.5.3**. A Migration 12 (`20261212200000_fiscal_12_revoke_legacy_writes.sql`) existe somente localmente, foi testada no clone e **não foi aplicada no projeto remoto**.

- A 09 cria o contrato à vista v1.2 e a RPC `create_note_v3`; a 10 conclui hash de componentes, replay endurecido e proteções de integridade.
- Testes locais: PostgreSQL 17 descartável; naquela etapa, migrations 01-10, suíte 09/10, concorrência Python, A2.47/A2.48 e suíte A2.50. Hoje o clone de validação da 12 usa 01-11.
- O registry do runner contém os checksums de 09 e 10; qualquer aplicação ainda exige autorização e validação de legado.
- **A2.50:** corrigiu o P1 de linhagem em correções v1/v2, tornou `note_lineage_id` `NOT NULL`, impôs raiz canônica e unicidade de raiz, impediu INSERT direto com linhagem alheia, ajustou a identidade de notas com conta `NULL`, removeu versão substituída de `taxable_trades`, protegeu UPDATE de trades (inclusive `market`, `lot_type`, `execution_time_status`, `client_line_id` e `execution_ref`), revalidou os lados antigo e novo de rateio/IRRF/transferência, adicionou FKs compostas trade/nota, autoria de revisão, proveniência v1/v2, replay v3 antes da validação de criação e a janela 09→10. A 09 também valida a matemática v3 no INSERT direto.
- A RPC v3 fica sem EXECUTE para `authenticated` após a 09 e só é liberada pela 10, depois do hash de componentes e das constraints finais.
- A 09 e a 10 têm guarda de reexecução: se objetos característicos já existirem, abortam antes do DDL e exigem reconciliação manual do ledger. Não são recuperação genérica nem devem ser reaplicadas sobre base já migrada.
- Duplicidades de `notes_identity_uq` devem ser diagnosticadas antes da 09 com `fiscal/supabase/diagnostics/notes_identity_duplicates.sql`; não há deduplicação automática.
- **A2.48:** o backfill de `note_lineage_id` da 09 foi corrigido. Nota sem `supersedes_id` recebe o próprio `id`; toda substituta herda o `note_lineage_id` da raiz da cadeia. Antes de atualizar, a migration valida autorreferência, ciclos, referências inexistentes, cadeia sem raiz, ramificações, versões fora de sequência e linhagens preexistentes incompatíveis, exibindo os IDs envolvidos e abortando sem reparo automático.
- O backfill usa `lock table fiscal.notes in access exclusive mode`, suspende somente `notes_guard_update`, `notes_touch` e `notes_audit`, atualiza exclusivamente `note_lineage_id` e reativa/valida os três gatilhos. Não usa `session_replication_role` e não desabilita FKs ou constraints.
- Checksums atuais: 09 `ae97d71bfc7c5fc5a2a6b048b767986029a2cfeb39f08e516b52ee4e515dc03c`; 10 `f1d9e280862e24924a6eb8588450c403276e5676847be1eecdd385c79f29f5b4`; 11 `112dfcf7df30f200a07b36b147b02ce5fab52999796169edf07cd1e4def2ed25`; 12 local `fa1f5f9a5b42b6d7efed43066c7a4822e8e49e5f0566344ea2d4f4a5cf7c035e`.
- Testes A2.48 em `fiscal/supabase/tests/a2_48/`: cadeia de 2 e 3 versões, linhagem preexistente, autorreferência, ciclo, referência ausente, ramificação, falha forçada e preservação de `updated_at`/auditoria.
- Testes A2.50 em `fiscal/supabase/tests/a2_50/`: linhagem em todos os caminhos, replay, conta nula, taxa/IRRF/transferência, vínculos trade/nota, autoria, proveniência, reexecução e `tgfoid`. O Storage continua validado apenas pelo shim mínimo; a suíte pgTAP de RLS foi executada no PostgreSQL descartável.
- **A2.52:** `parent_key` do custo é resolvido antes do INSERT, sem UPDATE posterior; chave inexistente, duplicada, autorreferência e ciclo retornam `22023`. `notes.components_sha256` passa a ser o hash do estado persistido; `components_payload_sha256` guarda o fingerprint do payload para replay. Triggers de constraint adiáveis revalidam o hash no commit. A RPC v3 é `SECURITY DEFINER` com `search_path=''`, valida `auth.uid()`/owner e é o único caminho de escrita dos componentes; `authenticated` perde INSERT/UPDATE/DELETE direto nas tabelas de componentes. A 09 continua bloqueando INSERT v3 direto na janela; a 10 libera a RPC e instala a validação completa. Notas legadas da 09 com hashes nulos permanecem suportadas. Testes em `fiscal/supabase/tests/a2_52/`.
- **A2.54:** a validação por linha foi substituída por uma fila interna `fiscal_internal.v3_hash_pending`, deduplicada por `(pg_current_xact_id(), note_id)`. Os triggers `*_hash_deferred` continuam adiáveis, mas apenas enfileiram; um constraint trigger adiado na fila valida o estado persistido uma vez por nota no fluxo normal. A fila tem RLS, não tem grants para `anon`/`authenticated` e não é exposta na Data API. O P2-01 de validações repetidas foi corrigido; a reconstrução por nota usa índices por `note_id` (`note_irrf`, `note_cost_allocations`, `position_groups`, `note_irrf_groups`), e o benchmark multi-nota 100/1.000/5.000 confirma crescimento não quadrático do COMMIT. O INSERT da RPC ainda é superlinear (P3, fora do P2-01). Benchmark e regressão em `fiscal/supabase/tests/a2_54/`.
- **A2.57.3:** a 11 mantém a fila da A2.54 e acrescenta `fiscal.validate_note_server_invariants(uuid)` ao caminho adiado. A RPC `create_note_v3` virou wrapper de pré-validação (`SECURITY DEFINER`, `search_path=''`); a implementação da 10 foi renomeada para `create_note_v3_impl`, com EXECUTE revogado de `public`/`anon`/`authenticated` (e de `service_role`, quando existir). O limite de 1.000 componentes, a soma `note_cost_items.amount_cents = notes.total_costs × 100`, `mode='acoes_a_vista'`, `market='a_vista'`, `source='manual'`, `gross_value > 0`, modalidade classificada e IRRF `separado` são verificados antes do INSERT e novamente no estado persistido. INSERT direto de nota/trade/componente continua sujeito às triggers e à fila; `authenticated` não tem DML direto nas tabelas de componentes. Testes SQL e de concorrência em `fiscal/supabase/tests/fiscal_11_server_protections_test.sql` e `fiscal/supabase/tests/a2_57/`. Na A2.57.3 a 11 ainda não havia sido aplicada; ela foi aplicada depois, na **A2.57.5.3**.
- Na A2.57.4.1 o ledger remoto permanecia em 01-10; a A2.57.5.3 aplicou a 11 e o ledger atual é **01-11**. A Migration 12 permanece local e testada somente no clone.

### 14.1 Limite operacional da RPC v3 (A2.55.1)
`MAX_COMPONENTES_POR_NOTA = 1000` é a soma de todos os componentes abrangidos por `components_sha256` (custos, IRRF, grupos, documentos, grupos de posição, transferências e rateios). Não é o limite de operações de negociação e não se aplica apenas a custos.

Medições com `authenticated` e `statement_timeout='8s'`: 138 componentes mistos em 0,915 s; 500 custos em 1,93–2,76 s; 1.000 custos em 3,74–4,32 s; 1.000 mistos em 2,27 s; 2.000 custos sofreram timeout no INSERT em ~8,0 s, com rollback integral e fila vazia.

A A2.57.3 implementou o total antes da RPC, aceita até 1.000 inclusive, recusa acima de 1.000 com `23514` e não divide/persiste parcialmente. A validação está no caminho de gravação da RPC e no estado persistido ao fim da transação, não apenas na interface. O dry-run também classifica as notas antes de qualquer envio futuro. Não há sincronização real nesta etapa.

### 14.2 A2.57.4.1 - correções locais de integridade e validação

- Na data da A2.57.4.1, o ledger remoto foi confirmado por leitura read-only em **01-10** (checksums iguais aos arquivos locais) e a Migration 11 ainda permanecia local. A A2.57.5.3 aplicou a 11; o ledger atual é **01-11**, e a Migration 12 permanece local. A documentação operacional foi corrigida para distinguir os estados históricos do estado atual.
- `.gitattributes` fixa `text eol=lf` para todas as migrations. As Migrations 09 (`ae97d71b...`) e 10 (`f1d9e280...`) permaneceram byte a byte com os hashes anteriores; a 11 tem `112dfcf7...`.
- O sidecar e o backup usam allowlists recursivas: chaves desconhecidas, tokens/credenciais, PDF/base64/binário e estruturas profundas são recusados em `p_content`, `lines`, `line_map` e nas sete coleções.
- O backup valida o hash sobre os bytes originais antes de normalizar Fiscal/Risco; `counts.pendentes` é conferido; owner é obrigatório na validação integrada.
- A ponte real `FiscalAuthV3.consultarNotaPorClientId` foi adicionada ao `auth.js`: sessão validada, `expectedUserId` conferido, `from("notes").select(...).eq("client_id").eq("owner_id").limit(2)`, sem RPC de escrita; `{data:null,error:null}` vira `CONSULTA_INDETERMINADA`.
- Testes versionados cobrem IndexedDB com `indeterminate`/`conflict`/restore/quota, token/PDF aninhados e SQLSTATE/mensagem exatos para 1001 via DML direto e IRRF direto.
- Nenhuma escrita remota, migration remota, commit ou push foi executada.

### 14.3 Recuperação e reconciliação de ledger

- **Aplicação confirmada no ledger:** não reaplicar; conferir checksum e objetos esperados.
- **Objetos presentes, ledger ausente:** não completar automaticamente; a guarda da 09/10 aborta. Reconciliar o ledger com o checksum aprovado e verificar a estrutura antes de prosseguir.
- **Migration falhada com rollback comprovado:** confirmar ausência de objetos parciais, triggers de `notes` em `O` e índice/constraints originais; corrigir a causa antes de nova tentativa.
- **Aplicação manual fora de transação:** restaurar backup completo; não usar a migration como reparo parcial.
- O runner mantém a exigência de destino Supabase remoto e checksum integral; a recuperação continua sendo operação humana e auditável.
