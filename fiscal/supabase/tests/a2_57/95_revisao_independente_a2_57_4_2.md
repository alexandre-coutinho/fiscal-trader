# Revisão independente A2.57.4.2 — parecer final

**Data:** 12/12/2026
**Revisor:** subagente independente, somente leitura; nenhum arquivo foi
editado pelo revisor e nenhum acesso ao Supabase remoto foi realizado.
**Veredito:** **CONCLUÍDA** — nenhum P1/P2 remanescente ou introduzido.

## 1. Escopo revisado

- Correção do hash canônico do envelope na exportação, montagem, importação e
  restauração.
- Rejeição de backup/snapshot adulterado nos quatro caminhos.
- Ciclo completo de backup: exportar → montar → validar → importar →
  restaurar → estado final.
- Preservação de `pending`, `indeterminate` e `conflict`; journal; rollback;
  quota; conflito pré-gravação.
- Compatibilidade com backup legado e regressão das allowlists recursivas.
- Integridade das migrations 09/10/11, `.gitattributes`, `SHA256SUMS` e
  inventários.
- Documentos manuais da bridge e do Dashboard.

## 2. P1/P2

- **P1:** nenhum.
- **P2:** nenhum.

Correções confirmadas:

- `site-fiscal/fiscal-remoto.js:1278-1296`: `lerSnapshotBruto()` usa transação
  `readonly`, sem `validarRegistro()`/validação de hash; a página o usa na
  captura do estado anterior (`site-fiscal/index.html:2517`).
- `site-fiscal/fiscal-remoto.js:1912-1929`: `exportar()` usa `readonly` e
  `validarHashesEnvelopes()`; snapshot com hash divergente falha com
  `ENVELOPE_ADULTERADO`.
- `site-fiscal/fiscal-remoto.js:2004-2010`: `falharEmConflito: true` lança
  `CONFLITO_RESTAURACAO` antes de remover/gravar registros; a página passa a
  opção em `substituir` e não em `merge` (`index.html:2532-2537`).
- Teste de hash malformado (`tests/fiscal_backup_ciclo.test.js:341-371`):
  injeta `envelope_sha256: "bad"`, confirma `HASH_INVALIDO` em `exportar()` e
  aplica o backup válido.
- Teste de conflito (`tests/fiscal_backup_ciclo.test.js:320-339`): registro,
  estado `local` e journal permanecem inalterados.
- Teste de preservação (`tests/fiscal_backup_ciclo.test.js:255-285`): cobre
  `pending`, `indeterminate` e `conflict`.

## 3. P3 remanescentes (não bloqueantes)

- **P3-01 — Teste usa portas equivalentes, não a função real inline da
  página.** `tests/fiscal_backup_ciclo.test.js:168-205` replica
  `portasRestauracaoIntegrada` de `site-fiscal/index.html:2509-2561`. A lógica
  coincide hoje, inclusive `lerSnapshotBruto` e `falharEmConflito`, mas uma
  divergência futura na página não seria detectada.
- **P3-02 — `restaurar()` tolera corrupção de hash, não corrupção estrutural
  mais ampla.** `site-fiscal/index.html:2552-2558` engole
  `ENVELOPE_ADULTERADO`/`HASH_INVALIDO`; um snapshot anterior com envelope
  estruturalmente inválido (`ENVELOPE_INVALIDO`, UUID inválido etc.) ainda pode
  resultar em `ROLLBACK_FALHOU`. O caso de hash malformado/ausente está coberto
  e funciona.

## 4. Rechecagem por item

| Item | Resultado |
|---|---|
| Captura bruta para hash malformado/ausente | PASS |
| `exportar()` read-only e validando hashes | PASS |
| `lerSnapshot()`/`lerSnapshotBruto()` sem metadata | PASS |
| Conflito pré-gravação | PASS |
| Preservação de `pending`/`indeterminate`/`conflict` | PASS |
| Teste de sidecar corrompido real | PASS — backend de memória e `injetarRegistro` |
| Rollback e Fiscal/Risco não mascarados | PASS |
| Allowlists, legado, owner, quota, journal, ciclo | PASS |
| Integridade 09/10/11 e LF | PASS — `ae97d71b...`, `f1d9e280...`, `112dfcf7...` |
| `SHA256SUMS`/`INVENTARIO` | PASS — 185 arquivos e 177 itens, hashes conferem |
| Git e escrita remota | PASS — HEAD `8066499...`, `main`, staging 0, stash 0; nenhuma escrita remota |

## 5. Testes executados

- `node --require ./site-fiscal/fiscal-componentes.js --test
  tests/fiscal_remoto.test.js tests/fiscal_backup_integrado.test.js
  tests/fiscal_backup_ciclo.test.js`: **43/43 pass**.
- `node --test "tests/*.test.js" "tests/*.test.mjs"`: **524/524 pass**.
- `python -m pytest tests -q`: **298 passed, 5 skipped**.
- Teste SQL da Migration 11 no container `fiscal-a257-pg`/`a257_test`:
  **passou**, com `ROLLBACK`.

Nenhum arquivo foi alterado e nenhum `.env`, credencial, token ou
`localStorage` real foi lido.
