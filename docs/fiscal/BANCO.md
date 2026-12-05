# Banco e segurança do módulo fiscal

**Status:** migrations **aplicadas** no projeto de homologação `nvdijjpgbuzacnnjqxbo` em 21/11/2026, com RLS e invariantes verificadas por SQL. Ver `docs/fiscal/APLICACAO_HOMOLOGACAO.md`. O ambiente local tem PostgreSQL 17.12 (`psql`, `pg_dump`, `pg_restore`) e um cluster local; continua sem Docker e sem Supabase CLI.

## 1. Arquivos

| Caminho | Conteúdo |
|---|---|
| `fiscal/supabase/config.toml` | configuração local; cadastro público desabilitado |
| `fiscal/supabase/migrations/20261120120000_fiscal_01_schema.sql` | schema `fiscal`, 20 tabelas, views e gatilhos |
| `fiscal/supabase/migrations/20261120120100_fiscal_02_rls.sql` | RLS, políticas e privilégios |
| `fiscal/supabase/migrations/20261120120200_fiscal_03_storage.sql` | bucket privado e políticas do Storage |
| `fiscal/supabase/tests/fiscal_rls_test.sql` | teste pgTAP de cobertura de RLS |

## 2. Desenvolvimento local

Pré-requisitos ausentes neste equipamento: Docker e Supabase CLI. O cliente PostgreSQL 17.12 e um cluster local existem, o que permite restaurar backups em banco isolado (ver `docs/fiscal/BACKUP_RESTAURACAO.md`).

```bash
# a partir da raiz do repositório
npx supabase --workdir fiscal start      # sobe Postgres, Auth, Storage e Studio locais
npx supabase --workdir fiscal db reset   # aplica as migrations do zero
npx supabase --workdir fiscal test db    # roda o teste pgTAP de RLS
npx supabase --workdir fiscal stop
```

Portas padrão: API `54321`, banco `54322`, Studio `54323`.

Sem Docker, o ambiente local continua limitado ao motor Python e ao repositório JSONL. O adaptador PostgreSQL já foi exercitado contra o banco de homologação por conexão direta.

## 3. Projeto remoto — aplicado

**Projeto:** ref `nvdijjpgbuzacnnjqxbo` (`https://nvdijjpgbuzacnnjqxbo.supabase.co`), autorizado pelo operador em 21/11/2026 como homologação.

O estado descrito nesta seção é o de 21–22/11/2026, quando existiam **cinco** migrations; as migrations 06 e 07 foram aplicadas depois e estão documentadas em `docs/fiscal/MIGRATION_06.md` e `docs/fiscal/RPC_CREATE_NOTE.md`.

As cinco migrations então existentes foram aplicadas por conexão direta em PostgreSQL 17.12, em transações separadas, com registro em `fiscal.schema_migrations`. A segunda execução foi idempotente: nenhuma migration foi reaplicada.

A execução completa, com checksums, objetos e resultados das verificações, está em `docs/fiscal/APLICACAO_HOMOLOGACAO.md`.

**Divergência de controle de migrations (22/11/2026):** o projeto registra as cinco migrations então existentes em `fiscal.schema_migrations`, tabela criada pelo runner. A ferramenta de migrations do Supabase consulta `supabase_migrations.schema_migrations`, que **não existe** no projeto, e por isso retorna lista vazia. Os checksums do banco conferem com os arquivos locais. A reconciliação exige análise própria; não execute `supabase db push` nem `db reset --linked` para "alinhar" o histórico.

O projeto está em `sa-east-1`, plano Free, PostgreSQL 17.12 e estado `ACTIVE_HEALTHY`; a região foi confirmada pelo host do pooler (`aws-0-sa-east-1.pooler.supabase.com`) e pelo painel, informado pelo operador.

Se for necessário repetir em outro projeto:

1. confirmar org, região e plano no painel;
2. configurar a credencial em `fiscal/.env.local`, fora do Git;
3. `python fiscal/scripts/apply_migrations.py --env fiscal/.env.local --ref <ref> --verify`;
4. registrar a nova evidência em `docs/fiscal/`.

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

O procedimento está implementado e foi executado em 22/11/2026: dump `pg_dump -Fc` do schema `fiscal`, manifesto com contagens e checksums, JSONL histórico, pacote `tar.gz` cifrado com GPG AES-256, SHA-256 e transferência manual para o Google Drive.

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

- [x] Projeto remoto de homologação autorizado e migrations aplicadas; região `sa-east-1` confirmada pelo pooler e pelo painel.
- [x] Migrations aplicadas sem erro e registro de versão/checksum.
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

## 12. Estado em 04/12/2026 — projeto restaurado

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

**Observação operacional:** os arquivos 02 e 03 não são idempotentes quando executados crus por `psql` (`create policy` sem `drop`); a idempotência do fluxo oficial é a do runner, que pula versão registrada no ledger. Não rodar SQL de migration manualmente no projeto.
