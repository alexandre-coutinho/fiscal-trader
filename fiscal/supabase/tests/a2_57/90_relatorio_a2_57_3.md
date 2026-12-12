# Relatório A2.57.3 — proteção server-side, sidecar, journal e dry-run

**Data:** 12/12/2026
**Veredito:** CONCLUÍDA. O Reviewer independente emitiu RESSALVAS iniciais (quatro P2, sem P1); os quatro foram corrigidos e a rechecagem final emitiu **APROVADA**, sem P1/P2 remanescentes. P3 não bloqueantes estão registrados em `91_revisao_independente.md`.

## 1. Baseline Git

| Item | Valor |
|---|---|
| Branch | `main` |
| HEAD | `8066499db6aea156db8af8cd063528da62eaf5ea` |
| Entradas iniciais | 642 (24 modificadas + 618 não rastreadas) |
| Staging inicial | 0 |
| Stash inicial | 0 |
| Repositório | `C:\Users\User\GitHub\fiscal-trader` |

Não foram executados `git add`, commit, push, reset, clean, stash, restore ou
checkout destrutivo. Arquivos preexistentes foram preservados. Nenhum `.env`,
credencial, PDF, backup privado ou localStorage real foi aberto.

## 2. Arquivos alterados/criados

**Criados:**

- `fiscal/supabase/migrations/20261212190000_fiscal_11_server_protections.sql`
- `fiscal/supabase/tests/fiscal_11_server_protections_test.sql`
- `fiscal/supabase/tests/a2_57/00_apply_sequence.sql`
- `fiscal/supabase/tests/a2_57/20_concurrency.py`
- `fiscal/supabase/tests/a2_57/README.md`
- `fiscal/supabase/tests/a2_57/10_server_protections.log`
- `fiscal/supabase/tests/a2_57/11_concurrency.log`
- `fiscal/supabase/tests/a2_57/12_legacy_09.log`
- `fiscal/supabase/tests/a2_57/13_legacy_10.log`
- `fiscal/supabase/tests/a2_57/90_relatorio_a2_57_3.md`
- `fiscal/supabase/tests/a2_57/91_revisao_independente.md`
- `site-fiscal/fiscal-remoto.js`
- `site-fiscal/fiscal-reconciliacao.js`
- `site-fiscal/fiscal-backup-integrado.js`
- `site-fiscal/fiscal-dry-run.js`
- `tests/fiscal_remoto.test.js`
- `tests/fiscal_backup_integrado.test.js`
- `tests/fiscal_dry_run.test.js`
- `docs/fiscal/SIDECAR_REMOTO.md`

**Alterados:**

- `site-fiscal/index.html` (scripts, backup integrado, dry-run)
- `fiscal/scripts/apply_migrations.py` (checksum aprovado da 11)
- `tests/test_site_fiscal.py` (checagens estáticas dos novos módulos)
- `README.md`, `fiscal/README.md`
- `docs/fiscal/BANCO.md`, `APLICACAO_HOMOLOGACAO.md`, `ARQUITETURA.md`,
  `RPC_CREATE_NOTE.md`, `BACKUP_RESTAURACAO.md`
- `MANIFESTO.md`, `INVENTARIO.json`, `INVENTARIO.csv`, `SHA256SUMS`

## 3. Migration 11 e checksums

- Arquivo: `fiscal/supabase/migrations/20261212190000_fiscal_11_server_protections.sql`
- SHA-256: `112dfcf7df30f200a07b36b147b02ce5fab52999796169edf07cd1e4def2ed25`
- Bytes: 36.572
- `CHECKSUMS_APROVADOS["20261212190000"]` atualizado no runner.
- **Não aplicada no Supabase remoto.**
- Guarda de reexecução presente: se `validate_note_server_invariants`,
  `create_note_v3_impl` ou `guard_note_irrf_treatment` já existirem, a migration
  aborta antes do DDL.
- A 11 não altera os arquivos 01–10; `create_note_v3` da 10 foi renomeada em
  runtime para `create_note_v3_impl` e recebeu um wrapper de pré-validação.

## 4. Matriz de invariantes SQL

| Invariante | RPC v3 (pré-INSERT) | Estado persistido (fila A2.54) | DML direto |
|---|---|---|---|
| Total ≤ 1.000 nas sete coleções | sim, `23514` | sim, `23514` | trigger adiado por nota |
| `sum(amount_cents) = total_costs × 100` | sim, `23514` | sim, `23514` | sim |
| Sem subtotal/hierarquia de custo | — | sim, `23514` | sim |
| `mode='acoes_a_vista'` | sim | sim | trigger de INSERT |
| `market='a_vista'` (header/linha) | sim | sim | trigger de nota/trade |
| Instrumento ação/FII/ETF/BDR | sim | sim | trigger de nota/trade |
| `source='manual'`, `source_import_id NULL` | sim | sim | trigger de INSERT |
| Sem `import_row_id`/`import_id` de importação | sim | — | trigger de INSERT |
| `gross_value > 0` e = purchases+sales | sim | sim | trigger de INSERT |
| Linhas positivas e centavos | sim | hash/validator | trigger/constraints |
| `tax_modality` classificada | sim | sim | trigger de trade |
| IRRF `net_treatment='separado'` | sim | sim | trigger de IRRF |
| IRRF sem `read_status='ambiguo'` | sim | sim | trigger de IRRF |
| Raiz de linhagem canônica | — | sim | triggers existentes |

A fila `fiscal_internal.v3_hash_pending` continua deduplicada por
`(pg_current_xact_id(), note_id)` e valida uma vez por nota no commit. A
Migration 11 acrescenta as invariantes dentro de
`fiscal.validate_note_components_hash(uuid)`, sem criar outra fila.

## 5. Testes de bypass/direct DML

`fiscal/supabase/tests/fiscal_11_server_protections_test.sql` cobre:

- 1.000 custos permitidos e 1.001 rejeitados;
- 1.000 mistos (700 custos + 100 IRRF + 20 grupos + 20 documentos + 50 posições
  + 50 transferências + 60 rateios) permitidos e 1.001 mistos rejeitados;
- custo exato, diferença de um centavo, `item_key` duplicado e subtotal;
- futuros por `mode`, por `market` e por ticker; origem de importação; bruto
  zero; bruto divergente de purchases+sales; modalidade não classificada;
- IRRF `separado` permitido; `ja_deduzido`/`indeterminado` rejeitados;
- INSERT direto de nota v3 futuros e de v1 com importação bloqueados;
- INSERT de trade v3 com mercado/taxa inválidos bloqueado;
- INSERT extra, DELETE e movimentação de componente entre notas bloqueados, com
  rollback e estado original preservado;
- GUC `fiscal.v3_building` não permite alterar `total_costs`; cliente não tem
  UPDATE em `components_sha256`;
- privilégios: `authenticated` executa o wrapper e não a implementação; sem DML
  direto em componentes; `anon` sem SELECT em `notes`;
- RLS por owner; compatibilidade v2 com futuros explícitos.

Log: `10_server_protections.log` — `A2.57.3: todos os testes da Migration 11 passaram`.

## 6. Sidecar e máquina de estados

`site-fiscal/fiscal-remoto.js` implementa `fiscal-remoto-v1:<owner>` em
IndexedDB (stores `registros`, `journal`, `meta`). Cada registro guarda
`local_id`, `client_id`, `remote_id`, `remote_version`, `note_lineage_id`,
`supersedes_id`, os três hashes, broker/conta, `line_map`, contagens das sete
coleções, total, estado, erro, `synced_at`, revisão local, schema version e o
envelope exato.

Estados: `local`, `pending`, `synced`, `conflict`, `indeterminate`, `error`.
Transições testadas: `local→pending`, `pending→synced`,
`pending→indeterminate`, `pending→conflict`, `pending→error`,
`indeterminate→synced` (reconciliação confirmada), `indeterminate→pending`
(ausência remota comprovada + mesmo envelope), `conflict` só com decisão
humana, `synced` sem retorno automático. Correção de nota sincronizada cria
nova versão com a mesma linhagem e preserva a original.

Testes: `tests/fiscal_remoto.test.js` (14 casos, incluindo IDB real via fake
factory). O backend em memória é usado explicitamente só nos testes; não há
fallback de produção.

## 7. Journal e atomicidade

- Registro + journal + metadata são gravados na mesma transação IndexedDB
  `readwrite`.
- `prepararEnvio` só retorna sucesso após `oncomplete`; `podeIniciarRpc` exige
  estado `pending` e entrada de journal com o mesmo `envelope_sha256`.
- Envelope é imutável em `pending`/`indeterminate`; retry com envelope diferente
  falha com `ENVELOPE_IMUTAVEL`.
- Concorrência por revisão: duas abas com a mesma `expectedRevision` — uma
  vence, a outra recebe `CONCORRENCIA`.
- Quota: falha simulada de escrita não altera registro/journal.
- Corrupção: `validar()` marca `corrupted`; escrita é bloqueada; snapshot
  validado repara.
- Backup exporta journal e envelopes pendentes/indeterminados; restore antigo
  sem registro pending preserva o pending atual.

## 8. Reconciliação read-only

`site-fiscal/fiscal-reconciliacao.js` recebe uma ponte injetada
`consultarNotaPorClientId({clientId, expectedUserId})`, valida
`expectedUserId`/owner, não usa fetch/token/storage e não executa escrita.
Classifica `nao_encontrado`, `encontrado_correspondente`,
`encontrado_hash_divergente`, `identidade_divergente`, `substituida` e
`duplicidade_ambiguidade`. Só o caso correspondente, com owner/client/hashes/
versão/status/linhagem coerentes, pode marcar `synced`; divergência vira
`conflict`; ausência mantém `indeterminate` e exige `remoteAbsent=true` para
retry. Testes com mocks em `tests/fiscal_remoto.test.js`.

## 9. Backup Fiscal + Risco + sidecar

`site-fiscal/fiscal-backup-integrado.js` + integração na página:

- exporta `fiscal-trader-backup-v1` com os três módulos, contagens, hashes por
  módulo e hash global;
- falha se Fiscal, Risco ou sidecar não puderem ser lidos;
- rejeita token/campo desconhecido, owner/versão/hash adulterados e arquivo
  truncado;
- aceita backup legado `fiscal-site-v1` (substitui só Fiscal) e
  `fiscal-risco-v1` (substitui só Risco), preservando os demais módulos;
- restauração integrada exige `substituir` (com confirmação humana) ou `merge`;
- sidecar é gravado atomicamente; falha em Fiscal/Risco dispara rollback
  compensatório dos três módulos;
- backup antigo sem sidecar não apaga o sidecar atual; pending/indeterminate/
  conflict são preservados.

Testes: `tests/fiscal_backup_integrado.test.js` (8 casos). Nenhum restore foi
executado nos dados reais do usuário.

## 10. Dry-run

`site-fiscal/fiscal-dry-run.js` é puro e somente leitura. Classifica cada nota
em `apta_sincronizacao`, `permanece_local`, `conflito`,
`pendente_classificacao`, `bloqueada_catalogo`, `bloqueada_limite`,
`bloqueada_custo_irrf` ou `bloqueada_linhagem`. Valida catálogo, instrumentos,
linhas, sinais/centavos, custos/IRRF, contagem das sete coleções (1.000/1.001),
linhagem, duplicidades e dados ausentes. Não usa fetch, RPC, Supabase, DOM,
localStorage ou IndexedDB; não cria IDs nem altera notas/sidecar. O botão da
página é somente leitura.

Testes: `tests/fiscal_dry_run.test.js` (9 casos), incluindo ausência de
storage/fetch/RPC e não mutação da entrada.

## 11. Resultados dos testes

| Suíte | Resultado |
|---|---|
| `python -m pytest tests -q` | **295 passed, 5 skipped** |
| `node --test "tests/*.test.js" "tests/*.test.mjs"` | **498 passed, 0 failed** |
| Migration 11 SQL (01–11) | **passou** (`10_server_protections.log`) |
| Concorrência A2.57.3 | **passou** (`11_concurrency.log`) |
| 09 em banco 01–10 | **passou** (`12_legacy_09.log`) |
| 10 em banco 01–10 | **passou** (`13_legacy_10.log`) |
| 08 client_line_id / p23 / a16 (01–10, com fixture A16) | **passou** |
| `git diff --check` | **ok** |
| `SHA256SUMS` e `INVENTARIO` | **0 divergências verificadas** |

Não foram mascaradas falhas nem alterados testes antigos para passar. A suíte
A1.6 exige o fixture commitado de `fiscal_08_a16_concurrency.py`; sem ele, o
teste T13 falha por ausência de notas de A, comportamento preexistente do
próprio teste.

## 12. Parecer independente

O Reviewer independente emitiu parecer **RESSALVAS**, sem P1, com quatro P2 e
oito P3. Os quatro P2 foram corrigidos nesta mesma fase:

- **P2-01 (conflict → local inutilizável):** `conflict` não transita mais para
  `local`; a correção de um `conflict` usa `novaVersao` com decisão humana e
  linhagem, preservando a original.
- **P2-02 (envelope não verificado antes da RPC):** `podeIniciarRpc` recalcula
  o hash canônico e recusa `ENVELOPE_ADULTERADO`; `validar()` também detecta
  envelope adulterado e marca corrupção.
- **P2-03 (rollback silencioso):** `restaurar` na página agora lança erro se
  `save()` falhar ou se localStorage do Risco falhar; o módulo reporta
  `ROLLBACK_FALHOU` em vez de sucesso.
- **P2-04 (sucesso com conflitos de sidecar):** `aplicarRestauracao` inspeciona
  o resultado do sidecar; em `substituir`, conflito de identidade provoca
  falha + rollback; em `merge`, conflitos/preservados são retornados e exibidos.

P3 corrigidos: ticker desconhecido no invariante persistido (LEFT JOIN), GUC não
pode anular os dois hashes, prova de sincronização exige `owner`, journal valida
`de`/`para`, backup confere cabeçalhos/contagens e o dry-run usa leitura
IndexedDB `readonly` (`lerSnapshot`) sem criar metadata. P3 documentado: a
restrição de origem manual vale também para v1/v2 nesta fase (a v2 atual é
manual; importação futura exige migration específica). O parecer completo está
em `91_revisao_independente.md`.

## 13. Limitações restantes

- Migration 11 **não aplicada** no Supabase remoto.
- Nenhuma sincronização real, nenhuma chamada RPC de gravação e nenhum fetch
  remoto foram habilitados.
- A ponte de reconciliação ainda não está ligada a um cliente Supabase real;
  testes usam mocks.
- O backup integrado da página é local e complementar ao backup GPG do banco;
  não cobre PDFs, Auth ou Storage.
- A página não foi exercitada contra localStorage/IndexedDB reais do usuário
  nesta fase; os testes usam fixtures e fake IndexedDB.
- Futuros continuam locais; a v3 não os aceita.
- O dry-run real depende de catálogos resolvidos na página; a execução fica
  disponível ao operador, sem envio.

## 14. Plano da próxima etapa

1. Revisão humana do parecer independente e priorização dos P3 remanescentes.
2. Autorização explícita para aplicar a Migration 11 no projeto remoto, com
   backup, janela e verificação de checksum.
3. Ligar a ponte de reconciliação a uma consulta read-only real por `client_id`
   e testar com dados sintéticos no projeto de homologação.
4. Habilitar um primeiro envio controlado de nota v3 (manual, à vista) com o
   journal, mantendo o dry-run e o backup integrado.
5. Definir retenção/limpeza do journal e política de conflitos.
6. Tratar futuros em etapa fiscal separada; não reutilizar a v3 atual.

## 15. Confirmação de nenhuma escrita remota

Não houve conexão com o Supabase remoto, migration remota, RPC de gravação,
alteração de Auth/Data API/Storage ou alteração de plano/configuração. Todo o
PostgreSQL usado foi o container local isolado `fiscal-a257-pg`
(`127.0.0.1:55450`). Nenhum dado real de nota foi gravado.

## 16. Confirmação de preservação do estado Git

Nenhum comando destrutivo ou de publicação foi executado. O estado inicial foi
registrado; os arquivos preexistentes foram preservados; não houve commit,
push, deploy, reset, clean, stash, restore ou checkout destrutivo. A Migration
11 permanece apenas local e não aplicada.
