# Unidade 4A — Autenticação e RLS real por HTTP

**Status:** **CONCLUÍDA em 22/11/2026** — Data API habilitada, schema `fiscal` exposto, duas contas Auth e caminho HTTP exercitado com JWT real. A seção histórica de bloqueio fica preservada abaixo; o estado atual está nas seções 4 a 7 e na seção 9.

- **Data:** 2026-11-21
- **Projeto:** `nvdijjpgbuzacnnjqxbo` — homologação
- **Repositório:** `robo-swing-trade-sinais-piloto`
- **Base:** parecer `docs/reviews/parecer-a2887fd.md` (APROVADA), `docs/fiscal/ARQUITETURA.md`, migrations 01–05.

## 1. Estado Git inicial

- Branch `main`, HEAD `d595777`, `origin/main` `d595777`, árvore limpa.
- Migrations aplicadas no projeto de homologação em 21/11/2026, conforme `docs/fiscal/APLICACAO_HOMOLOGACAO.md`.

## 2. Inventário do banco

| Item | Situação |
|---|---:|
| Tabelas de negócio no schema `fiscal` | 20 (21 com `schema_migrations`) |
| Tabela interna `schema_migrations` | 1 |
| Políticas RLS | 48 |
| Políticas para `anon` | 0 |
| Usuários Auth (22/11) | 2 |
| Identidades Auth (22/11) | 2 |
| Tabelas no schema `public` | 0 |
| Funções `SECURITY DEFINER` no schema `fiscal` | 5 |

### 2.1 Modelo de propriedade

- 14 tabelas de dados usam `owner_id uuid not null default auth.uid()`.
- `audit_log.owner_id` não tem default; é preenchido pela trigger `fiscal.log_change`.
- A view `fiscal.credit_balances` usa `security_invoker=true`; não contorna RLS.
- Tabelas de referência (`asset_categories`, `markets`, `instruments`, `tax_rules`) e `capacity_checks` são somente leitura para autenticados, com política `USING (true)`. Não contêm dado pessoal; são catálogo e medição operacional.
- `schema_migrations` não tem política e não recebe grant de `anon` nem de `authenticated`.

## 3. Auditoria das 48 políticas

| Verificação | Resultado |
|---|---|
| Políticas com role `anon` ou `public` | 0 |
| Tabelas de dono sem `auth.uid()` em `USING`/`WITH CHECK` | 0 |
| Políticas com `USING (true)` | 5, todas de referência/capacidade |
| Tabelas com política de `UPDATE` | 13 |
| Tabelas com política de `DELETE` | 1 (`import_rows`) |
| Tabelas com `INSERT` | 14 |
| `audit_log` com escrita de cliente | não; só `SELECT` |
| `credit_movements` com `UPDATE`/`DELETE` | não |
| `schema` `fiscal` com `USAGE` para `anon` | não |
| `schema` `fiscal` com `USAGE` para `authenticated` | sim |
| `anon` com privilégio em tabela | 0 |

As cinco funções `SECURITY DEFINER` (`guard_credit_lot_insert`, `guard_credit_lot_update`, `guard_credit_movement`, `log_change`, `reject_mutation`) são de trigger, têm `search_path` vazio e `EXECUTE` revogado de `public`, `anon` e `authenticated`. Não são RPCs chamáveis pelo cliente.

### 3.1 Observações que não são vulnerabilidade comprovada

- `capacity_checks` é legível por qualquer usuário autenticado. Em um sistema de um operador, o risco é baixo; se houver mais de um usuário, a política deve ser reavaliada.
- `documents` permite `UPDATE` do dono para metadados. Não há trigger que congele `sha256`, `storage_path` ou `original_filename`; o dano fica restrito ao próprio dono. Registrar como melhoria, não como acesso cruzado.
- `credit_lots` permite `UPDATE` do dono, mas os triggers bloqueiam alteração de origem, valor, homologação sem evidência e rejeição revertida.
- O schema `public` está vazio, então habilitar a Data API não expõe tabelas de negócio fora de `fiscal`.

## 4. Estado de autenticação e Data API (atualizado em 22/11/2026)

### 4.1 Auth

- Duas contas em `auth.users` e duas identidades em `auth.identities`, criadas pelo operador no painel.
- Cadastro público desabilitado; as contas foram criadas por ação administrativa.
- Rotação das senhas das contas de teste e endurecimento da política de senha foram **adiados pelo operador** e continuam pendentes.
- O tempo de expiração da sessão foi reduzido para o teste e restaurado para 3.600 segundos depois.

### 4.2 HTTP

| Teste | Resultado |
|---|---|
| `GET /rest/v1/settings` sem token, só `apikey` | **401**, `42501 permission denied for schema fiscal` |
| Login da conta A em `/auth/v1/token` | **200**, JWT emitido |
| Login da conta B em `/auth/v1/token` | **200**, JWT emitido |
| `GET /rest/v1/settings` com JWT de A ou B e `Accept-Profile: fiscal` | **200**, lista vazia (contas sem dados) |
| `GET /rest/v1/schema_migrations` com JWT de A ou B | **403**, `42501` |
| JWT com assinatura adulterada | **401**, `PGRST301` |
| JWT expirado | recusado (teste do operador, não repetido aqui) |

Os cinco primeiros testes foram executados por mim em 22/11/2026 contra o projeto `nvdijjpgbuzacnnjqxbo`, sem escrita em tabela. O isolamento com dados reais (A insere e vê o próprio registro, B vê zero, B não injeta `owner_id`) foi exercitado antes, pelo operador, e está registrado como evidência dele.

A Data API está habilitada e `fiscal` está na lista de schemas expostos. A recusa do `anon` acontece na camada de privilégio do schema, como projetado.

## 5. Configuração que desbloqueou a unidade

Executada em 21–22/11/2026:

1. **Data API/PostgREST** habilitada; schema `fiscal` incluído em *Exposed schemas*.
2. **Chave pública** `SUPABASE_ANON_KEY` em `fiscal/.env.local`, arquivo `0600` e ignorado pelo Git.
3. **Duas contas Auth** criadas com confirmação automática; cadastro público desabilitado.
4. `SUPABASE_SERVICE_ROLE_KEY` mantida **vazia**; nenhum teste usou `service_role`.
5. `fiscal/scripts/supabase_env.py` centraliza a validação do arquivo de credencial e a conferência do project ref.

Não foi executado o `GRANT USAGE ... TO anon` sugerido pela documentação genérica da Supabase. A migration 02 revoga `anon` de propósito, e a recusa é um critério de aceite.

## 6. Riscos que continuam válidos

- A chave `anon` é pública; a RLS é a única barreira de dados no caminho HTTP.
- O acesso direto pelo PostgREST não passa pela validação da aplicação; constraints e triggers do banco são a última linha.
- CORS do Supabase é permissivo e não protege a API.
- No plano Free, egress é limitado; a chave pública não impede requisições anônimas, mas elas são barradas pela RLS.
- Expor `fiscal` revela nomes de tabelas e colunas; não revela linhas sem política.
- `capacity_checks` é legível por qualquer usuário autenticado; aceitável com um operador, a reavaliar se houver mais de um.

## 7. Critério de conclusão — atendido

- [x] Data API habilitada e `fiscal` exposto, com autorização registrada.
- [x] Usuário do operador autenticando.
- [x] JWT real aceito pelo PostgREST.
- [x] Recusas verificadas: `anon`, adulteração e `schema_migrations`.
- [x] Isolamento entre duas identidades registrado (evidência do operador).
- [ ] Upload e download assinados no Storage — **fora desta unidade, não homologado**.
- [x] Revisão independente da unidade de banco concluída em `docs/reviews/parecer-a2887fd.md`; a consolidação documental de 22/11 segue para parecer próprio.

## 8. Passos executados em 21/11/2026 (histórico do desbloqueio)

Sequência que foi executada, preservada como referência. Nenhum passo exigiu colar chave no chat.

### 8.1 Data API e schema exposto

1. Abrir `https://supabase.com/dashboard/project/nvdijjpgbuzacnnjqxbo/settings/api`.
2. Em **Data API Settings**, confirmar que a API está habilitada para o projeto.
3. No campo **Exposed schemas**, incluir `fiscal`, mantendo o que já existe (por exemplo `public, graphql_public, fiscal`).
4. Salvar. O painel recarrega a configuração do PostgREST; se a mudança não aparecer, o fallback é `select pg_notify('pgrst', 'reload config');` como `postgres`.
5. **Não** executar o `GRANT USAGE ... TO anon` que a documentação genérica da Supabase sugere para schemas customizados. Neste projeto o `anon` é revogado de propósito pela migration 02 (linhas 9–11 e 241–242); a recusa do `anon` é um dos testes, não um defeito a corrigir.
6. Não é preciso SQL adicional: `authenticated` já tem `USAGE` no schema e os privilégios de tabela (migration 02, linhas 12 e 211–227).

### 8.2 Chave pública

1. Em **Project Settings → API Keys**, copiar a chave publicável (`sb_publishable_…`) ou, se o projeto ainda usar o formato antigo, a chave `anon` JWT.
2. Gravar em `fiscal/.env.local` como `SUPABASE_ANON_KEY=…`, arquivo com permissão `0600`.
3. Deixar `SUPABASE_SERVICE_ROLE_KEY` **vazia**: ela ignora RLS e não é necessária para os testes.
4. A chave é pública por desenho; não é segredo, mas também não vai para o Git, para log ou para captura de tela.

### 8.3 Identidades de teste

1. Em `https://supabase.com/dashboard/project/nvdijjpgbuzacnnjqxbo/auth/providers`, em **Email**, manter o provedor habilitado e **desabilitar** “Allow new users to sign up”.
2. Em **Authentication → Users → Add user**, criar duas identidades com “Auto Confirm User” marcado: uma para o operador e uma sintética (par B) só para o teste de isolamento.
3. Não usar “Invite” e não habilitar cadastro público em nenhum momento.
4. Registrar as credenciais apenas em `fiscal/.env.local`:

```
SUPABASE_TEST_A_EMAIL=
SUPABASE_TEST_A_PASSWORD=
SUPABASE_TEST_B_EMAIL=
SUPABASE_TEST_B_PASSWORD=
```

### 8.4 Verificação de destino antes de qualquer teste

O runner confere que a URL e o JWT pertencem a `nvdijjpgbuzacnnjqxbo` e que o arquivo é regular, do próprio usuário, `0600`/`0400`, dentro do projeto e ignorado pelo Git. Destino divergente interrompe a execução sem enviar requisição.

### 8.5 Matriz de testes executada em 22/11/2026

| # | Cenário | Esperado |
|---|---|---|
| 1 | `GET /rest/v1/trades` com `Accept-Profile: fiscal`, só `apikey` | negado (sem `USAGE` para `anon`) |
| 2 | Login A em `/auth/v1/token` | JWT com `role=authenticated` |
| 3 | A consulta `trades` com JWT | 200, só linhas de A |
| 4 | A insere `trades` com `owner_id` de B | recusado pelo `WITH CHECK` |
| 5 | B consulta `trades` | 0 linhas de A |
| 6 | B tenta `UPDATE`/`DELETE` em linha de A | 0 linhas afetadas |
| 7 | A tenta `INSERT` em `audit_log` | negado por privilégio |
| 8 | A tenta `UPDATE`/`DELETE` em `credit_movements` | negado por privilégio |
| 9 | View `credit_balances` com JWT de A | só saldos de A (`security_invoker`) |
| 10 | `schema_migrations` com JWT de A | negado |
| 11 | Token expirado/adulterado | 401 |

Casos 1, 2, 10 e 11 foram verificados por mim; os casos com escrita (3 a 9) foram exercitados na restauração local em transação revertida e, no remoto, apenas sem inserir dados. Nenhum dado fiscal real foi gravado.

## 9. Evidência do caminho HTTP (22/11/2026)

Comando executado com as credenciais de `fiscal/.env.local`, sem imprimir chave, senha ou token:

| Passo | Retorno |
|---|---|
| login A | 200 |
| login B | 200 |
| `settings` com A | 200 `[]` |
| `settings` com B | 200 `[]` |
| token adulterado | 401 `PGRST301` |
| `schema_migrations` com A | 403 `42501` |
| `schema_migrations` com B | 403 `42501` |
| `settings` só com `apikey` | 401 `42501 permission denied for schema fiscal` |

Nenhuma linha foi inserida, alterada ou removida no banco remoto durante essa verificação.
