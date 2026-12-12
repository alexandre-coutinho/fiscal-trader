# Relatório A2.57.4.2 — fechamento do ciclo de backup e resíduos

**Data:** 12/12/2026
**Veredito final:** **CONCLUÍDA** na rechecagem independente, sem P1/P2
remanescentes. Dois P3 não bloqueantes permanecem documentados.
**Nenhuma escrita remota, migration remota, commit, push ou deploy.**

## 1. Pré-flight

| Item | Valor |
|---|---|
| Raiz | `C:\Users\User\GitHub\fiscal-trader` |
| Branch | `main` |
| HEAD | `8066499db6aea156db8af8cd063528da62eaf5ea` |
| Entradas iniciais | 666 (24 modificadas + 642 não rastreadas) |
| Staging | 0 |
| Stash | 0 |
| `git diff --check` | ok |

Hashes das migrations no pré-flight:

- 08: `94543f919517e28c83d753e5663f40742525311de3bacf5a9059726cb01afd19`
- 09: `ae97d71bfc7c5fc5a2a6b048b767986029a2cfeb39f08e516b52ee4e515dc03c`
- 10: `f1d9e280862e24924a6eb8588450c403276e5676847be1eecdd385c79f29f5b4`
- 11: `112dfcf7df30f200a07b36b147b02ce5fab52999796169edf07cd1e4def2ed25`

Todas em LF. O enunciado trazia o hash da 10 com um `e` a menos
(`...a6b858...`); o arquivo local está no hash canônico
`...a6eb858...`, idêntico ao aprovado na A2.57.4.1. O arquivo não foi
alterado.

`.gitattributes` mantém:

- `fiscal/supabase/migrations/20261207180000_fiscal_08_client_line_id.sql text eol=lf`
- `fiscal/supabase/migrations/*.sql text eol=lf`

`git check-attr` confirmou `text: set` e `eol: lf` para 08, 09, 10 e 11.

## 2. Problema do hash na exportação

A exportação do snapshot do sidecar (`exportar()`) devolvia os registros sem
recalcular o hash canônico de cada envelope. O `montarBackup()` também aceitava
um snapshot com `envelope_sha256` divergente, e a importação/restauração
recusava depois com `ENVELOPE_ADULTERADO`. O resultado era um backup que podia
ser exportado com envelope corrompido e só falhava no momento da importação.

A regra de hash estava duplicada em três caminhos:

- `fiscal-remoto.js` `validar()` e `substituirSnapshot()`;
- `fiscal-backup-integrado.js` `validarBackupIntegrado()`;
- nenhum caminho na exportação.

## 3. Solução aplicada

Foi criada a função `validarHashesEnvelopes(registros)` no
`site-fiscal/fiscal-remoto.js`:

- usa a serialização canônica já existente (`stringifyCanonico`) e
  `hashCanonico`;
- exige `envelope_sha256` com 64 hex quando existe envelope;
- recalcula o hash e compara com o valor congelado;
- falha com `ENVELOPE_ADULTERADO` sem alterar o registro;
- não recalcula o hash para “corrigir” um arquivo recebido.

A função é usada em:

- `exportar()` — a exportação só devolve snapshot com envelopes íntegros;
- `substituirSnapshot()` — antes de gravar qualquer restauração;
- `validarBackupIntegrado()` — na importação, antes da normalização
  Fiscal/Risco;
- `montarBackup()` — na montagem do backup, via
  `validarHashesRemoto` no `fiscal-backup-integrado.js`.

A ordem de segurança foi preservada: estrutura e hashes dos envelopes, hashes
dos três módulos e integridade global são verificados antes de
`validarFiscal`/`validarRisco` (normalização). Um envelope adulterado continua
sendo rejeitado com erro específico.

### 3.1 Exportação estrita x captura tolerante

A exportação do usuário (`exportar()`) usa transação `readonly` e valida os
hashes; um envelope adulterado falha com `ENVELOPE_ADULTERADO`. A captura do
estado anterior para rollback usa `lerSnapshotBruto()`, também `readonly`, que
lê os registros sem validar hashes, metadados ou formato de envelope. Assim, um
sidecar já corrompido (hash divergente, malformado ou ausente) não impede a
importação de um backup válido. O registro protegido corrompido é preservado e
reportado; não é removido silenciosamente. No rollback, se a gravação do novo
snapshot falhar antes de alterar o IndexedDB, o sidecar permanece como estava e
Fiscal/Risco são restaurados. A exportação deixou de abrir transação
`readwrite`, evitando falha de quota no momento do backup.

Para evitar gravação parcial quando a estratégia `substituir` encontra conflito
de identidade, `substituirSnapshot` aceita `falharEmConflito: true` e lança
`CONFLITO_RESTAURACAO` antes de remover/gravar registros. A página passa essa
opção no caminho normal; o rollback não a passa.

## 4. Ciclo completo de backup/restauração

Novo teste versionado: `tests/fiscal_backup_ciclo.test.js`.

Fluxo exercitado com funções reais:

`dados sintéticos → sidecar com pending/indeterminate/conflict → exportar →
montar backup → validar → importar → restaurar → conferir estado final`

Cobertura:

1. **Ciclo completo:** três registros (`pending`, `indeterminate`,
   `conflict`), journal, Fiscal e Risco; restauração em sidecar vazio; mesmos
   `local_id`/`client_id`, sem duplicação; journal de restauração presente.
2. **Preservação:** registros `pending`, `indeterminate` e `conflict` extras
   no sidecar atual são preservados e reportados nos avisos.
3. **Sidecar corrompido:** a captura bruta (`lerSnapshotBruto`) permite aplicar
   o backup válido mesmo com envelope adulterado, hash malformado ou hash
   ausente no IndexedDB; o registro protegido corrompido é preservado e
   reportado, não removido silenciosamente.
4. **Conflito pré-gravação:** `falharEmConflito: true` recusa a substituição
   antes de gravar e mantém o estado anterior intacto.
5. **Rollback/quota:** falha `QuotaExceededError` na gravação do sidecar
   restaura Fiscal, Risco e o snapshot anterior; o rollback tolera snapshot
   anterior corrompido.
6. **Conteúdo adulterado:** alteração de Fiscal após a exportação é recusada
   por `HASH_DIVERGENTE`; owner divergente, versão incompatível e módulo
   ausente são recusados.
7. **Negativos:** token no Fiscal, PDF no journal, `line_map` com chave
   desconhecida e envelope adulterado são recusados na exportação.

Casos já cobertos pelas suítes existentes e preservados:

- backup legado Fiscal/Risco e preservação do sidecar;
- três módulos, journal/envelopes, merge, rollback e quota;
- IndexedDB com `indeterminate`, `conflict`, conflito real e preservação;
- token/PDF/chave desconhecida aninhados;
- owner/versão/hash/truncamento;
- reconciliación read-only e ponte `consultarNotaPorClientId`.

## 5. Resultados das suítes

| Suíte | Resultado |
|---|---|
| `python -m pytest tests -q` | **298 passed, 5 skipped** |
| Node (`tests/*.test.js` + `tests/*.test.mjs`) | **524 passed, 0 failed** |
| Remoto + backup + ciclo com `FiscalComponentes` real | **43/43 pass** |
| SQL Migration 11 no container local | **passou**, com `ROLLBACK` |
| Concorrência A2.57.3 | **aprovada** |

Logs: `16_a25742_server_protections.log` e `17_a25742_concurrency.log`.

## 6. Arquivos alterados/criados nesta etapa

**Alterados:** `site-fiscal/fiscal-remoto.js`,
`site-fiscal/fiscal-backup-integrado.js`, `site-fiscal/index.html`,
`tests/fiscal_remoto.test.js`,
`tests/fiscal_backup_integrado.test.js`, `docs/fiscal/BACKUP_RESTAURACAO.md`,
`docs/fiscal/SIDECAR_REMOTO.md`, `fiscal/supabase/tests/a2_57/README.md`,
`MANIFESTO.md`, `INVENTARIO.json`, `INVENTARIO.csv`, `SHA256SUMS`.

**Criados:** `tests/fiscal_backup_ciclo.test.js`,
`docs/fiscal/TESTE_MANUAL_BRIDGE.md`,
`docs/fiscal/CHECKLIST_DASHBOARD.md`,
`fiscal/supabase/tests/a2_57/16_a25742_server_protections.log`,
`fiscal/supabase/tests/a2_57/17_a25742_concurrency.log`,
`fiscal/supabase/tests/a2_57/94_relatorio_a2_57_4_2.md`,
`fiscal/supabase/tests/a2_57/95_revisao_independente_a2_57_4_2.md`.

## 7. Integridade e checksums

Hashes finais das migrations:

- 09: `ae97d71bfc7c5fc5a2a6b048b767986029a2cfeb39f08e516b52ee4e515dc03c`
- 10: `f1d9e280862e24924a6eb8588450c403276e5676847be1eecdd385c79f29f5b4`
- 11: `112dfcf7df30f200a07b36b147b02ce5fab52999796169edf07cd1e4def2ed25`

Checksums e inventários atualizados para os arquivos desta etapa; a
verificação de consistência final está na seção 9.

## 8. Git

- HEAD `8066499db6aea156db8af8cd063528da62eaf5ea`, branch `main`.
- Staging 0, stash 0.
- `git diff --check` ok.
- Nenhum `git add`, commit, push, merge, deploy, reset, clean, stash, restore
  ou checkout destrutivo.

## 9. Confirmação de ausência de escrita remota

- Nenhuma conexão com o Supabase remoto nesta fase.
- Nenhuma migration remota, DDL/DML, RPC de escrita, alteração de Auth, Data
  API, política, função, índice ou configuração.
- A Migration 11 continua local e não aplicada.
- Nenhum token, `.env`, credencial, PDF, backup privado ou `localStorage` real
  foi lido ou exibido.

## 10. Revisão independente

O primeiro parecer foi **NÃO CONCLUÍDA**, com P2-01 (a captura do estado
anterior usava `exportar()`, que falhava em sidecar já corrompido) e dois P3
(exportação `readwrite`; cobertura de preservação apenas de `pending`). A
primeira correção usou `lerSnapshot()`, mas a rechecagem mostrou que ele ainda
valida hashes e falha com hash malformado/ausente. A correção definitiva usa
`lerSnapshotBruto()`, que lê o estado sem validar hashes.

A rechecagem também apontou P3-01 (rollback parcial quando o novo snapshot já
foi gravado e depois há conflito) e P3-02 (o teste de ciclo duplica a lógica de
`portasRestauracaoIntegrada` em vez de exercitar a função real da página).
P3-01 foi corrigido com `falharEmConflito: true`.

A rechecagem final deu **CONCLUÍDA**, sem P1/P2. Permanecem dois P3 não
bloqueantes:

- o teste de ciclo usa portas equivalentes, não a função inline da página;
- `restaurar()` tolera corrupção de hash, mas não corrupção estrutural mais
  ampla do snapshot anterior.

O parecer final consta em `95_revisao_independente_a2_57_4_2.md`.

## 11. Pendências manuais do usuário

### Dashboard Supabase

Checklist em `docs/fiscal/CHECKLIST_DASHBOARD.md`:

- `authenticated_security_definer_function_executable` — `create_note_v3` é
  intencional; avaliar sem alterar.
- `auth_leaked_password_protection` — configuração de Auth/Dashboard; pode
  depender do plano Free.
- `rls_enabled_no_policy` — `schema_migrations` e `v3_hash_pending` por design.
- `unindexed_foreign_keys` — avaliar após volume real, sem criar índices
  automaticamente.
- `unused_index` — baseline estatístico; não remover sem análise.

### Teste autenticado real da bridge

Procedimento em `docs/fiscal/TESTE_MANUAL_BRIDGE.md`. Usa
`FiscalAuthV3.consultarNotaPorClientId` com UUID sintético, somente leitura,
sem copiar token/cookie/header. Distingue consulta sem correspondência,
`CONSULTA_INDETERMINADA`, `PGRST301`, `42501`, `CONSULTA_FALHOU` e
`AUTH_CONTEXT_CHANGED`. Não altera sidecar nem marca `synced`.

### Versionamento do `.gitattributes`

O arquivo está local e untracked; continua aguardando uma etapa autorizada de
versionamento. Não foi executado `git add`.
