# Revisão independente A2.57.4.1 — parecer inicial e correções

**Data:** 12/12/2026
**Revisor:** subagente independente, somente leitura; nenhum arquivo foi editado
pelo revisor e nenhum acesso ao Supabase remoto foi realizado.
**Veredito inicial:** **NÃO CONCLUÍDA**.
**Veredito final:** **CONCLUÍDA**, sem P1/P2 remanescentes; dois P3 não
bloqueantes documentados na seção 3.

## 1. Parecer inicial

### P1-01 — Sidecar falha no navegador por incompatibilidade com `FiscalComponentes`

- `site-fiscal/index.html:549` carrega `fiscal-componentes.js` antes de
  `site-fiscal/index.html:554` carregar `fiscal-remoto.js`.
- `site-fiscal/fiscal-remoto.js:246-249` delegava para
  `FiscalComponentes.contarComponentes`, que retorna `porColecao` com chaves
  `p_costs`, `p_irrf`, etc. (`site-fiscal/fiscal-componentes.js:35-43,52-71`).
- `site-fiscal/fiscal-remoto.js:625-628` comparava essas chaves com
  `cost_items`, `irrf`, etc. Resultado: `undefined !== 0`, lançando
  `ENVELOPE_INVALIDO componentes: contagem diverge em cost_items`.
- Impacto: no navegador real, `prepararEnvio`, `validar`, `lerSnapshot` ou a
  validação de snapshot com envelope falhavam. Fail-closed, sem perda de
  dados, mas o fluxo do sidecar ficava inutilizável.
- Evidência: `node --require ./site-fiscal/fiscal-componentes.js --test
  tests/fiscal_remoto.test.js` falhava com `ENVELOPE_INVALIDO`; o mesmo em
  `tests/fiscal_backup_integrado.test.js`. As suítes normais não pegavam porque
  carregavam apenas `fiscal-remoto.js`.

### P2-01 — Backup normalizava Fiscal/Risco antes de verificar o hash

- `site-fiscal/fiscal-backup-integrado.js:353-364` chamava
  `validarFiscal`/`validarRisco`; a verificação dos hashes dos módulos só
  ocorria em `site-fiscal/fiscal-backup-integrado.js:365-382`.
- Contrariava o critério “hash verificado antes de normalizar Fiscal/Risco” e
  o relatório `92_relatorio_a2_57_4_1.md`.
- O teste `tests/fiscal_backup_integrado.test.js:252-267` tinha o título
  correto, mas não verificava a ordem; apenas confirmava que a normalização
  ocorreu.

### P2-02 — `line_map` não era validado na restauração de snapshot

- `site-fiscal/fiscal-remoto.js:633-697` (`validarRegistro`) não chamava
  `validarLineMap`; a restauração passava por `:699-751` e `:1847-1860`.
- `validarLineMap` existia em `:313-367`, mas só era usado no cadastro em
  `:1267` e `:1796`.
- Um snapshot com `line_map: [{local_line_number: 1, token: "SEGREDO"}]` era
  restaurado por `substituirSnapshot`, persistido no IndexedDB e `validar()`
  retornava `ok: true`. O backup integrado também aceitava `line_map` com
  chave desconhecida não sensível.

### P3

- **Mensagens SQL não exatas e helper morto:** o teste usava
  `sqlerrm !~* '1000|limite|componentes'` e `!~* 'separado'`; aceitaria outra
  falha com as mesmas palavras. `expect_error_any` ainda estava definido,
  embora não fosse chamado.
- **Restauração aceitava envelope com hash divergente:** `validarRegistro`
  validava apenas o formato de `envelope_sha256`; `validarSnapshot` não
  recalculava o hash. Um snapshot podia restaurar registro `synced` com
  envelope adulterado e só seria marcado `corrupted` se `validar()` fosse
  chamado depois.
- **Journal impreciso:** `marcarIndeterminado` gravava `de: "pending"` fixo;
  na transição `indeterminate -> indeterminate` o journal ficava incorreto.
- **Drift documental/inventário:** `MANIFESTO.md:18-25` listava apenas 01-08;
  a tabela `MANIFESTO.md:100-140` misturava artefatos da A2.57.4.1 e mantinha
  hash antigo do teste SQL; `tests/fiscal_auth_v3_bridge.test.js` e as
  migrations 09/10 não apareciam em `SHA256SUMS`/`INVENTARIO`.

### Checklist do parecer inicial

| Item | Resultado |
|---|---|
| Docs/ledger 01-10 e 11 local; snapshots 01-08 históricos | PASS |
| `.gitattributes` e hashes 09/10/11 | PASS |
| Allowlists do sidecar/backup | FAIL (P1-01 e P2-02) |
| Testes versionados de sidecar/backup/auth | PASS nominal, mas não capturavam P1/P2 |
| `FiscalAuthV3.consultarNotaPorClientId` | PASS |
| SQL Migration 11 | PASS com P3 |
| Riscos | P1/P2 acima; sem escrita remota, credenciais ou regressão de auth |
| Git | PASS — HEAD `8066499db6aea156db8af8cd063528da62eaf5ea`, `main`, staging 0, stash 0 |

## 2. Correções aplicadas após o parecer

- **P1-01:** `fiscal-remoto.js` passou a converter as chaves
  `p_costs`/`p_irrf`/... para `cost_items`/`irrf`/... antes de comparar com
  `component_counts`. Foi adicionado o teste de integração com o módulo
  `FiscalComponentes` real.
- **P2-01:** a normalização Fiscal/Risco foi movida para depois da verificação
  dos hashes dos módulos e da integridade global. O teste de ordem usa um
  backup adulterado e confirma que o normalizador não é chamado.
- **P2-02:** `validarRegistro` passou a chamar `validarLineMap`; o backup e a
  restauração rejeitam `line_map` com chave desconhecida.
- **P3 mensagens SQL:** os casos de 1.001 via DML direto e IRRF direto usam
  mensagens exatas; `expect_error_any` foi removido.
- **P3 envelope:** `substituirSnapshot` e `validarBackupIntegrado` recalculam
  `envelope_sha256` e recusam envelope adulterado.
- **P3 journal:** `marcarIndeterminado` registra o estado de origem real.
- **P3 documentação/inventário:** o MANIFESTO lista 09/10/11 e separa o
  snapshot A2.57.4.1 do histórico A2.57.3; migrations 09/10 e o teste da ponte
  foram incluídos em `SHA256SUMS` e nos inventários.

## 3. Rechecagem independente

**Veredito: CONCLUÍDA. Nenhum P1 ou P2 remanescente.**

| Item | Resultado |
|---|---|
| P1-01 `FiscalComponentes` | PASS — mapeamento `p_*` → `cost_items`/... e 34/34 testes com o módulo real |
| P2-01 ordem hash → normalização | PASS — hashes/integridade antes de `validarFiscal`/`validarRisco`; teste com normalizador-spy |
| P2-02 `line_map` em restore/backup | PASS — `validarRegistro`, `substituirSnapshot` e `montarBackup` rejeitam chave desconhecida |
| SQL 1001 e IRRF | PASS — SQLSTATE `23514` e mensagens verificadas; `expect_error_any` removido |
| Hash de envelope em restore/import | PASS — `substituirSnapshot` e `validarBackupIntegrado` recalculam |
| Journal de `indeterminate` | PASS — usa o estado anterior real |
| Documentação/ledger | PASS — 01-10 aplicadas, 11 local/não aplicada; snapshots 01-08 históricos |
| `MANIFESTO` | PASS — migrations 09/10/11 listadas; snapshot A2.57.3 separado do A2.57.4.1 |
| `SHA256SUMS` | PASS — 179 arquivos; todos os hashes conferem |
| `INVENTARIO.json`/`CSV` | PASS — 171 itens; todos os hashes conferem |
| Migrations 09/10/11 | PASS — hashes `ae97d71b...`, `f1d9e280...`, `112dfcf7...`; LF; `git check-attr` com `text: set`/`eol: lf` |
| Git | PASS — HEAD `8066499db6aea156db8af8cd063528da62eaf5ea`, `main`, staging 0, stash 0; sem commit/push |
| Escrita remota | Nenhuma — nenhum acesso ao Supabase remoto; sidecar/backup sem `fetch`/RPC |

### P3 remanescentes (não bloqueantes)

- A exportação do backup não recalcula o hash dos envelopes; um IndexedDB já
  corrompido pode gerar um arquivo inválido. A importação e a restauração
  recalculam e recusam o envelope (`ENVELOPE_ADULTERADO`), então não há
  restauração silenciosa.
- A mensagem de 1.001 no teste SQL usa um prefixo fixo
  (`LIKE 'Nota v3 tem 1001 componentes; o limite total e 1000%'`) porque o
  sufixo contém o JSON dinâmico de contagens; o IRRF usa igualdade literal.
  As mensagens reais foram as esperadas na execução local.

### Testes da rechecagem

- `node --require ./site-fiscal/fiscal-componentes.js --test
  tests/fiscal_remoto.test.js tests/fiscal_backup_integrado.test.js`:
  **34/34 pass**.
- Suíte Node completa: **515/515 pass**.
- `python -m pytest tests -q`: **298 passed, 5 skipped**.
- SQL da Migration 11 no container `fiscal-a257-pg`/`a257_test`: **passou**,
  com `ROLLBACK`.

Nenhuma escrita remota, commit, push ou deploy foi executado.
