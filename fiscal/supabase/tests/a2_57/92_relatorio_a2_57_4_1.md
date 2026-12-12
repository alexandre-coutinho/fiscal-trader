# Relatório A2.57.4.1 — correções dos bloqueadores locais

**Data:** 12/12/2026
**Veredito final:** **CONCLUÍDA** na rechecagem independente, sem P1/P2
remanescentes. Dois P3 não bloqueantes permanecem documentados.
**Nenhuma escrita remota, migration remota, commit, push ou deploy.**

## 1. Pré-flight e estado Git

| Item | Valor |
|---|---|
| Raiz | `C:\Users\User\GitHub\fiscal-trader` |
| Branch | `main` |
| HEAD | `8066499db6aea156db8af8cd063528da62eaf5ea` |
| Entradas iniciais | 661 (24 modificadas + 637 não rastreadas) |
| Staging inicial | 0 |
| Stash inicial | 0 |
| `git diff --check` | ok |

Os arquivos preexistentes foram preservados. A2.57.4.1 não executou
`git add`, commit, push, reset, clean, stash, restore ou checkout destrutivo.

## 2. Documentação e ledger

Correções aplicadas:

- `docs/fiscal/BANCO.md`: status atual **01-10 aplicadas**; 11 local/não aplicada.
- `docs/fiscal/APLICACAO_HOMOLOGACAO.md`: 09/10 aplicadas; 11 local; snapshots
  históricos de 01-08 preservados como históricos.
- `docs/fiscal/ARQUITETURA.md`, `README.md`, `fiscal/README.md` e
  `docs/fiscal/RPC_CREATE_NOTE.md`: ledger atual 01-10; 11 local.
- `docs/fiscal/MIGRATION_06.md`: nota histórica atualizada com o ledger atual e
  a 11 local.
- `MANIFESTO.md`: nota de correção A2.57.4.1, preservando os snapshots A2.55.1
  e A2.57.2.
- `docs/fiscal/SIDECAR_REMOTO.md`: status do ledger e ponte real de
  reconciliação.

A leitura read-only de A2.57.4 já havia confirmado, no projeto
`nvdijjpgbuzacnnjqxbo` (host `aws-0-sa-east-1.pooler.supabase.com`):

- ledger **01-10**, checksums iguais aos arquivos locais;
- Migration 11 **ausente**;
- 30 tabelas fiscais / 30 RLS / 73 policies;
- `fiscal_internal.v3_hash_pending` com 0 linhas;
- zero notas/trades/documentos;
- zero índices inválidos;
- `fiscal_internal` sem USAGE/SELECT para anon/authenticated.

## 3. Integridade SQL e Git

- `.gitattributes` passou a fixar `text eol=lf` para
  `fiscal/supabase/migrations/*.sql`, mantendo também a regra específica da 08.
- Migrations 09, 10 e 11 estão em LF, sem CRLF.
- Hashes preservados:
  - 09: `ae97d71bfc7c5fc5a2a6b048b767986029a2cfeb39f08e516b52ee4e515dc03c`
  - 10: `f1d9e280862e24924a6eb8588450c403276e5676847be1eecdd385c79f29f5b4`
  - 11: `112dfcf7df30f200a07b36b147b02ce5fab52999796169edf07cd1e4def2ed25`
- `git check-attr` confirma `text: set` e `eol: lf` para as três.
- O runner mantém o checksum da 11.
- `tests/test_a2_57_4_1.py` versiona hashes, ausência de CRLF e regra de LF.

## 4. Allowlists recursivas de backup e sidecar

`site-fiscal/fiscal-remoto.js` agora aplica allowlists exatas em:

- envelope (`p_client_id`, `p_content`, as sete coleções, `p_supersedes_id`,
  `p_correction_reason`);
- `p_content` (`schema`, `header`, `lines`, `summary`);
- `header` (12 chaves), linha v3 (18 chaves) e `summary` (6 chaves);
- cada item das sete coleções (custos, IRRF, grupos, documentos, posições,
  transferências e rateios);
- `line_map` (chaves `local_line_id`, `local_line_number`, `line_lineage_id`,
  `supersedes_line_id`, `novo`).

Além das chaves, há varredura recursiva que rejeita chaves sensíveis
(`token`, `password`, `pdf`, `base64`, `binary`, `credential`, etc.) e valores
com `%PDF-`, `JVBERi`/base64 de PDF, `data:application/pdf` ou caracteres de
controle. `site-fiscal/fiscal-backup-integrado.js` repete a varredura em
Fiscal, Risco e snapshot remoto, e usa o validador real do sidecar sempre que
disponível; não há bypass por ausência de validador.

Testes negativos versionados:

- token aninhado no header;
- `pdf_base64` aninhado em `p_documents`;
- chave desconhecida em `p_costs`;
- `line_map` com chave desconhecida;
- estrutura de linha adulterada;
- owner divergente;
- contagem acima de 1.000;
- token/PDF no Fiscal e no sidecar do backup.

O backup valida o hash **antes** de normalizar Fiscal/Risco; a normalização
ocorre depois da conferência de hash/integridade. `counts.pendentes` é
conferido e `owner` é obrigatório na validação integrada. O caminho da UI
(`validarQualquerBackup`) preserva o backup normalizado retornado por
`validarBackupIntegrado`; não substitui mais o resultado pelo objeto cru.

## 5. IndexedDB e restauração

`tests/fiscal_remoto.test.js` agora cobre, com o fake IndexedDB versionado no
repositório:

- persistência e recuperação do sidecar;
- `indeterminate` e `conflict` no IndexedDB;
- preservação de `pending`/`indeterminate`/`conflict` em restauração
  `substituir`;
- conflito real de `client_id` preservado com aviso;
- quota que aborta a transação e não deixa estado parcial;
- `lerSnapshot` somente leitura, sem criar metadata;
- allowlists recursivas e envelope adulterado.

`tests/fiscal_backup_integrado.test.js` cobre três módulos, journal/envelopes,
módulo ausente, owner/versão/hash/truncamento, token/PDF aninhados, backup
legado, estratégia explícita, conflito de sidecar, merge, rollback/quota e
validação antes da normalização.

## 6. Testes SQL da Migration 11

`fiscal/supabase/tests/fiscal_11_server_protections_test.sql` foi ampliado:

- 1.000 e 1.001 componentes pela RPC;
- 1.001 via **DML direto** na nota de 1.000, forçando a fila adiada com
  `flush_deferred`, esperando `23514` e mensagem de limite;
- IRRF direto com `net_treatment='indeterminado'`, esperando `23514` e
  mensagem de `separado`;
- INSERT direto de nota v3 com futuros/ticker desconhecido e nota v1 com
  importação, com SQLSTATE/mensagem específicos;
- trade v3 com mercado/taxa inválidos, com SQLSTATE/mensagem do guard
  correspondente;
- custos exatos/um centavo/duplicados, subtotal, origem, bruto, IRRF,
  privilégios, RLS, GUC e v2.

`expect_error_any` foi removido do teste; os casos de DML direto usam
verificações de SQLSTATE + mensagem. Os testes de erro agora distinguem a regra
correta de permissão/conexão/outro erro.

## 7. Ponte de reconciliação real

`site-fiscal/auth.js` agora expõe:

`FiscalAuthV3.consultarNotaPorClientId({ clientId, expectedUserId })`

Requisitos atendidos:

- exige `state.ready`, `state.validated`, sessão e usuário;
- valida `expectedUserId` contra `state.user.id`;
- valida `clientId`/`expectedUserId` como UUID e chaves exatas;
- consulta `fiscal.notes` com
  `.select(...).eq("client_id", clientId).eq("owner_id", usuário).limit(2)`;
- somente `select`, sem `.insert`, `.update`, `.delete` ou RPC;
- não retorna token, headers ou sessão;
- `{data:null,error:null}` retorna `CONSULTA_INDETERMINADA`, nunca
  `nao_encontrado`;
- mudança de contexto durante a consulta retorna `AUTH_CONTEXT_CHANGED`.

Testes em `tests/fiscal_auth_v3_bridge.test.js`: sucesso, ausência (array
vazio), erro, resposta ambígua, usuário divergente, sessão inválida, chaves
extras, logout durante a consulta e ausência de escrita no fonte.

A validação com sessão Supabase real continua manual, no navegador; não foi
executada nesta fase e nenhum token foi lido.

## 8. Resultados

| Suíte | Resultado |
|---|---|
| `python -m pytest tests -q` | **298 passed, 5 skipped** |
| Node (`tests/*.test.js` + `tests/*.test.mjs`) | **515 passed, 0 failed** |
| Migration 11 SQL (01–11) | **passou** (`14_a25741_server_protections.log`) |
| Concorrência A2.57.3 | **passou** (`15_a25741_concurrency.log`) |
| 09/10 em banco 01–10 | **passaram** (logs A2.57.3) |
| `git diff --check` | **ok** |
| `git check-attr` 09/10/11 | **text: set, eol: lf** |
| Hashes 09/10/11 | **inalterados** |

## 9. Dashboard Supabase

Continua pendente de conferência visual do usuário. Itens objetivos:

- `authenticated_security_definer_function_executable` — 1 função remota
  (`fiscal.create_note_v3`, owner `postgres`, `search_path=""`, `auth.uid()`
  presente, ACL `postgres`+`authenticated`); endpoint intencional.
- `auth_leaked_password_protection` — configuração de Auth/Dashboard; `auth.config`
  não existe no banco; limitação conhecida do plano Free.
- `rls_enabled_no_policy` — `fiscal.schema_migrations` e
  `fiscal_internal.v3_hash_pending`, por design e sem acesso anon/authenticated.
- `unindexed_foreign_keys` — 68 ocorrências aproximadas; documentar, sem correção
  automática.
- `unused_index` — baseline 10; leitura SQL atual mostrou 80 índices com
  `idx_scan=0`; diferença estatística/escopo, sem remoção automática.

Nenhuma política, função, índice, Auth, Data API, extensão ou permissão foi
alterada.

## 10. Riscos residuais e condições

- Migration 11 continua local; qualquer piloto com escrita remota exige
  aplicação autorizada da 11 ou escopo local-only.
- A ponte real existe, mas o teste com sessão Supabase autenticada real ainda é
  manual e não foi executado.
- Dashboard visual pendente.
- `unused_index` não reproduz exatamente o número do dashboard; não remover.
- 68 FKs sem índice: monitorar após volume real.
- Teste de quota usa fake IndexedDB transacional versionado, não um navegador
  real; a semântica de transação/abort está reproduzida.
- O arquivo `.gitattributes` precisa ser versionado em etapa autorizada para
  valer em checkouts futuros; nesta fase não houve commit.

## 11. Confirmação de ausência de escrita remota e preservação

- Nenhuma conexão remota foi feita nesta fase; a evidência remota é a leitura
  read-only de A2.57.4.
- Nenhum DDL/DML/RPC de escrita, migration remota, alteração de Auth/Data API
  ou configuração.
- HEAD, branch, staging (0) e stash (0) preservados; nenhum commit/push/deploy.

## 12. Arquivos alterados/criados nesta fase

**Alterados:** `.gitattributes`, `site-fiscal/auth.js`,
`site-fiscal/fiscal-remoto.js`, `site-fiscal/fiscal-reconciliacao.js`,
`site-fiscal/fiscal-backup-integrado.js`, `site-fiscal/index.html`,
`fiscal/supabase/tests/fiscal_11_server_protections_test.sql`,
`tests/fiscal_remoto.test.js`, `tests/fiscal_backup_integrado.test.js`,
`tests/fiscal_auth_v3_bridge.test.js`, `docs/fiscal/BANCO.md`,
`docs/fiscal/APLICACAO_HOMOLOGACAO.md`, `docs/fiscal/ARQUITETURA.md`,
`docs/fiscal/BACKUP_RESTAURACAO.md`, `docs/fiscal/RPC_CREATE_NOTE.md`,
`docs/fiscal/MIGRATION_06.md`, `docs/fiscal/SIDECAR_REMOTO.md`,
`README.md`, `fiscal/README.md`, `MANIFESTO.md`, `INVENTARIO.json`,
`INVENTARIO.csv`, `SHA256SUMS`.

**Criados:** `tests/test_a2_57_4_1.py`,
`fiscal/supabase/tests/a2_57/14_a25741_server_protections.log`,
`fiscal/supabase/tests/a2_57/15_a25741_concurrency.log`,
`fiscal/supabase/tests/a2_57/92_relatorio_a2_57_4_1.md`,
`fiscal/supabase/tests/a2_57/93_revisao_independente_a2_57_4_1.md`.

## 13. Correções após o parecer independente

O parecer inicial foi **NÃO CONCLUÍDA**, com um P1 e dois P2. As correções
aplicadas foram:

- **P1-01 (integração com `FiscalComponentes`):** `fiscal-remoto.js` agora
  converte as chaves `p_costs`, `p_irrf`, `p_irrf_groups`, `p_documents`,
  `p_position_groups`, `p_custody_transfers` e `p_allocations` para as chaves
  persistidas `cost_items`, `irrf`, `irrf_groups`, `documents`,
  `position_groups`, `custody_transfers` e `allocations`. O teste
  `integracao real com FiscalComponentes usa as chaves p_*` carrega o módulo
  real e cobre o caminho que as suítes normais não carregavam.
- **P2-01 (ordem hash/normalização):** `validarBackupIntegrado` verifica os
  hashes dos três módulos e a integridade global antes de chamar
  `validarFiscal`/`validarRisco`. O teste de ordem usa um backup adulterado e
  confirma que o normalizador não é chamado.
- **P2-02 (`line_map` na restauração):** `validarRegistro` valida `line_map`
  com a allowlist exata; `substituirSnapshot` e `montarBackup` rejeitam
  `line_map` com chave desconhecida.
- **P3 (mensagens SQL):** os casos de 1.001 via DML direto e IRRF direto usam
  mensagens exatas (`Nota v3 tem 1001 componentes; o limite total e 1000%` e
  `IRRF v3 aceita somente net_treatment=separado.`); `expect_error_any` foi
  removido.
- **P3 (hash do envelope):** `substituirSnapshot` e `validarBackupIntegrado`
  recalculam `envelope_sha256` e recusam envelope adulterado; o backup não
  depende mais de uma chamada posterior de `validar()`.
- **P3 (journal):** `marcarIndeterminado` registra o estado de origem real em
  `de`, inclusive `indeterminate -> indeterminate`.
- **P3 (documentação/inventário):** o MANIFESTO lista 09/10/11 e separa o
  snapshot A2.57.4.1 do snapshot histórico A2.57.3; as migrations 09/10 e
  `tests/fiscal_auth_v3_bridge.test.js` foram incluídos em `SHA256SUMS` e nos
  inventários.

O parecer inicial e a rechecagem constam em
`93_revisao_independente_a2_57_4_1.md`. A rechecagem deu **CONCLUÍDA**, sem
P1/P2; os dois P3 não bloqueantes são a exportação que não recalcula o hash do
envelope (a importação/restauração recusa) e o prefixo fixo da mensagem SQL de
1.001.
