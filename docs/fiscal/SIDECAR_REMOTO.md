# Sidecar remoto, journal, reconciliação e dry-run (A2.57.3)

**Status:** implementação local aprovada; **nenhuma sincronização real foi habilitada**.
O Supabase remoto tem as Migrations **01-11** aplicadas; a **Migration 11** foi aplicada na A2.57.5.3. A **Migration 12** foi criada/testada somente no clone e **não foi aplicada no Supabase remoto**; as ACLs de produção permanecem no estado anterior às quatro revogações.

## 1. Chave lógica e armazenamento

- Chave lógica estável: `fiscal-remoto-v1:<owner>`.
- Backend de produção: **IndexedDB**, base `fiscal-remoto-v1`, com as stores
  `registros`, `journal` e `meta`.
- Não existe fallback silencioso para `localStorage`. Se IndexedDB não estiver
  disponível, a operação falha com `IDB_INDISPONIVEL`.
- Cada owner tem sua própria metadata e seus próprios registros; a chave
  `fiscal-remoto-v1:<owner>` isola leitura, escrita, journal e restauração.
- O sidecar é independente do objeto local estrito `fiscal-site-v1`; nenhum
  campo remoto foi adicionado à nota local.

## 2. Registro por nota

Cada registro contém:

| Campo | Conteúdo |
|---|---|
| `local_id` | identificador local estável da nota |
| `client_id` | identidade idempotente usada na futura RPC |
| `remote_id` | id remoto, quando confirmado |
| `remote_version` | versão remota, quando confirmada |
| `note_lineage_id` | raiz da linhagem |
| `supersedes_id` | nota remota substituída, quando correção |
| `content_sha256` | hash do conteúdo |
| `components_sha256` | hash do estado persistido dos componentes |
| `components_payload_sha256` | fingerprint do payload de componentes |
| `broker_id`, `account_id` | catálogo remoto |
| `line_map` | mapeamento de linhas para correção |
| `component_counts` | contagem das sete coleções |
| `total_componentes` | soma, no máximo 1.000 |
| `estado` | estado da máquina |
| `last_error` | último erro legível |
| `synced_at` | confirmação de sincronização |
| `local_revision` | revisão local do registro |
| `schema_version` | versão do sidecar |
| `envelope` | envelope exato preparado para envio |
| `envelope_sha256` | hash canônico do envelope |

## 3. Máquina de estados

Estados permitidos: `local`, `pending`, `synced`, `conflict`, `indeterminate`, `error`.

Transições explícitas:

| De | Para | Condição |
|---|---|---|
| `local` | `pending` | envelope válido persistido e journal confirmado |
| `pending` | `synced` | prova remota com owner/client/hashes/versão/status/linhagem |
| `pending` | `indeterminate` | timeout, rede ou resultado incerto |
| `pending` | `conflict` | divergência de hash/identidade ou nota substituída |
| `pending` | `error` | erro determinístico de validação |
| `indeterminate` | `synced` | somente após reconciliação read-only confirmada |
| `indeterminate` | `pending` | somente com ausência remota comprovada e o mesmo envelope |
| `conflict` | `pending`/`synced`/`error` | somente com decisão humana explícita; correção usa nova versão com linhagem |
| `error` | `local`/`conflict` | correção/decisão humana |
| `synced` | — | não volta automaticamente; correção usa nova versão |

O envelope em `pending`/`indeterminate` é imutável. Retry usa o mesmo
`client_id` e o mesmo `envelope_sha256`. `conflict` nunca é resolvido por
aproximação. Correção de nota sincronizada — ou de um `conflict` com decisão
humana — cria um novo `local_id`/`client_id`, preserva a original e mantém
`note_lineage_id`; o novo registro usa `supersedes_id = remote_id` da original
(ou o `supersedes_id` remoto informado, quando a original não tem `remote_id`).
`conflict` não volta a `local`; a correção é explicitamente uma nova versão.

## 4. Journal e atomicidade

- Toda transição grava, na mesma transação IndexedDB, o registro atualizado, a
  metadata (`revision`, `next_seq`) e uma entrada de journal.
- A transação `readwrite` cobre as três stores; duas abas não intercalam
  leitura/escrita. Operações com `expectedRevision` falham com `CONCORRENCIA`
  quando outra aba já avançou a revisão.
- `prepararEnvio` só retorna sucesso depois do `oncomplete` da transação. A
  função `podeIniciarRpc(localId)` recalcula o hash canônico do envelope e
  compara com `envelope_sha256` antes de exigir estado `pending` e a entrada de
  journal; envelope adulterado retorna `ENVELOPE_ADULTERADO`. Sem journal
  confirmado, nenhuma RPC futura pode ser iniciada.
- `validar()` recalcula o hash de todo envelope armazenado e marca o sidecar
  como `corrupted` se encontrar divergência. `exportar()` usa transação
  `readonly`, recalcula os hashes e recusa o snapshot com
  `ENVELOPE_ADULTERADO`; é o caminho do backup do usuário. `lerSnapshot()` usa
  `readonly`, valida a estrutura, não recalcula hashes e não cria metadata; é o
  caminho usado pelo dry-run. `lerSnapshotBruto()` usa `readonly` e lê os
  registros sem validar hashes, envelopes ou metadados; é o caminho exclusivo
  da captura do estado anterior no rollback.
- Quota: `QuotaExceededError` aborta a transação e mantém o estado anterior; não
  há gravação parcial.
- Corrupção: registros inválidos são detectados por `validar()`; a metadata é
  marcada `corrupted`, escritas são bloqueadas e um snapshot validado com
  estratégia explícita pode substituir o snapshot. Registros
  `pending`/`indeterminate`/`conflict` do sidecar atual são preservados por
  política; se um deles estiver corrompido, ele não é removido
  silenciosamente e exige decisão humana explícita (por exemplo, forçar a
  substituição). A importação de um backup válido não falha na captura do
  estado anterior, mesmo com hash divergente, malformado ou ausente; o aviso de
  preservação é exibido ao usuário. Para evitar gravação parcial em conflito de
  identidade, a página usa `falharEmConflito: true` e o snapshot anterior é
  mantido se a operação for recusada antes da gravação.

## 5. Reconciliação read-only

`site-fiscal/fiscal-reconciliacao.js` recebe uma ponte injetada
`bridge.consultarNotaPorClientId({ clientId, expectedUserId })`. A ponte real
está em `site-fiscal/auth.js` como `FiscalAuthV3.consultarNotaPorClientId`: ela
exige sessão validada, confere `expectedUserId` contra `state.user.id`, usa
apenas `from("notes").select(...).eq("client_id", ...).eq("owner_id", ...)`,
limita a duas linhas e não executa RPC de escrita. `{data:null,error:null}` é
tratado como `CONSULTA_INDETERMINADA`, nunca como inexistência. A ponte não
expõe token, headers ou sessão. O teste com sessão Supabase real permanece
manual, no navegador, e não foi executado nesta fase.

Resultados:

- `nao_encontrado`;
- `encontrado_correspondente`;
- `encontrado_hash_divergente`;
- `identidade_divergente`;
- `substituida`;
- `duplicidade_ambiguidade`.

Só `encontrado_correspondente` com owner/client/hashes/versão/status/linhagem
coerentes pode promover para `synced`. Divergência vira `conflict`; ausência
mantém `indeterminate` e permite retry somente com `remoteAbsent=true` e o mesmo
envelope.

## 6. Backup manual integrado

A página exporta `fiscal-trader-backup-v1` com Fiscal, Risco e o snapshot do
sidecar (registros, journal, envelopes pendentes/indeterminados, hashes e
contagens). A exportação falha se qualquer módulo não puder ser lido e nunca
inclui token, credencial, PDF ou documento. A exportação também recalcula o
hash canônico de cada envelope e recusa `ENVELOPE_ADULTERADO`; a importação e a
restauração usam a mesma regra antes de qualquer normalização. A restauração
valida o arquivo inteiro, exige `substituir` ou `merge` e preserva o sidecar
atual quando o backup é legado e não contém sidecar. Na estratégia
`substituir`, conflito de `client_id` no sidecar faz a operação falhar e sofrer
rollback; em `merge`, os conflitos e registros preservados são informados no
resultado e na interface. Ver `BACKUP_RESTAURACAO.md` §16.

## 7. Dry-run

`site-fiscal/fiscal-dry-run.js` é uma função pura, sem fetch/RPC/storage/DOM.
Ela recebe notas, instrumentos, catálogos e um `prepararEnvelope` injetado
(adaptador A2.57.2) e classifica cada nota como:

- `apta_sincronizacao`;
- `permanece_local` (futuros/substituídas);
- `conflito`;
- `pendente_classificacao`;
- `bloqueada_catalogo`;
- `bloqueada_limite`;
- `bloqueada_custo_irrf`;
- `bloqueada_linhagem`.

O dry-run não altera notas, não cria IDs persistidos, não grava sidecar e não
sincroniza. O botão da página é somente leitura; a execução real continua
disponível para o operador, sem chamada remota.

## 8. Testes

- `tests/fiscal_remoto.test.js`: transições, envelope imutável, journal,
  concorrência, quota, corrupção/reparo, isolamento por owner, correção com
  linhagem, snapshot antigo preservando pending, allowlists recursivas e IDB
  com `indeterminate`/`conflict`/restore/quota.
- `tests/fiscal_backup_integrado.test.js`: três módulos, journal/envelopes,
  validação, token/PDF aninhados, backup legado, estratégia, merge e rollback.
- `tests/fiscal_backup_ciclo.test.js`: ciclo completo exportar → montar →
  validar → importar → restaurar, com `pending`/`indeterminate`/`conflict`,
  journal, preservação, rollback e quota.
- `tests/fiscal_auth_v3_bridge.test.js`: ponte real de reconciliação no
  `auth.js`, filtros owner/client, sessão inválida, resposta ambígua e contexto
  alterado.
- `tests/fiscal_dry_run.test.js`: estados, 1.000/1.001, catálogo, custo/IRRF,
  linhagem, conflito e ausência de storage/fetch/RPC.
- `tests/fiscal_remoto.test.js` usa o backend em memória explicitamente nos
  testes de lógica e um fake IndexedDB no teste de persistência; não há fallback
  de produção para memória.

## 9. Limitações desta etapa

- Nenhuma chamada RPC de sincronização real.
- A Migration 11 foi aplicada no Supabase remoto na A2.57.5.3; a Migration 12 permanece local e não aplicada.
- A ponte de reconciliação ainda não foi ligada a um cliente Supabase real; os
  testes usam mocks.
- O backup integrado da página é local; não substitui o backup GPG do banco.
- PDFs continuam fora do backup e no Drive do operador.
- Futuros permanecem locais; a v3 não os aceita.
