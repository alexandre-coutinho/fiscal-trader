# Sidecar v2 — núcleo local (A2.57.6.10)

## A. Identificação e objetivo

- Etapa: **A2.57.6.10 — núcleo local do sidecar v2**.
- Objetivo: entregar o núcleo **offline** de preparação, congelamento, persistência,
  journal, tentativas, lease/fencing, persistência de resposta, reconciliação local,
  quarentena e recuperação para o sidecar v2.
- Esta etapa **não transmite nada**: não há `fetch`, RPC, Supabase, Auth, RLS,
  sincronização, commit, push nem deploy. `auto_send` e `transmissao_habilitada`
  são constantes `false` na fachada.
- Não existe caminho operacional para `synced`. A única transição para `synced`
  exige prova remota persistida (`prova_persistida === true`) vinculada ao mesmo
  `owner_id`/`envelope_id`/`client_id`; nenhuma API desta etapa grava essa prova.

## B. Escopo, não-escopo e limites

Dentro do escopo:

- envelope congelado (texto canônico + identificadores + hashes);
- banco IndexedDB próprio `fiscal-trader-sidecar-v2` (schema v1);
- journal append-only;
- máquina de estados formal;
- tentativas com `attempt_seq`, `fencing_token`, lease e relógio injetável;
- persistência de resposta antes da finalização;
- reconciliação **local** com quarentena;
- recuperação após falha de storage;
- compatibilidade conservadora com registros v1.

Fora do escopo (explícito):

- qualquer chamada RPC/HTTP, inclusive lógica de replay/23505 real;
- criação ou leitura de prova remota persistida;
- escrita em `localStorage`, `fiscal-remoto-v1`, `fiscal-site-v1` ou Supabase;
- migração/conversão de registros v1;
- reenvio automático de qualquer natureza.

## C. Arquivos novos desta etapa

Módulos:

| Arquivo | Responsabilidade |
|---|---|
| `site-fiscal/fiscal-sidecar-v2-estados.js` | dez estados, tabela formal, motivos, prova remota |
| `site-fiscal/fiscal-sidecar-v2-envelope.js` | envelope congelado e `source_local_sha256` |
| `site-fiscal/fiscal-sidecar-v2-persistencia.js` | backend IndexedDB + dublê de memória |
| `site-fiscal/fiscal-sidecar-v2-journal.js` | eventos append-only e validação de sequência |
| `site-fiscal/fiscal-sidecar-v2-fencing.js` | lease local e fencing token |
| `site-fiscal/fiscal-sidecar-v2-reconciliacao.js` | reconciliação local e quarentena |
| `site-fiscal/fiscal-sidecar-v2-nucleo.js` | fachada `criarSidecarV2` |

Testes Node (123 casos):

`tests/fiscal_sidecar_v2_estados.test.js`,
`tests/fiscal_sidecar_v2_envelope.test.js`,
`tests/fiscal_sidecar_v2_persistencia.test.js`,
`tests/fiscal_sidecar_v2_journal.test.js`,
`tests/fiscal_sidecar_v2_fencing.test.js`,
`tests/fiscal_sidecar_v2_nucleo.test.js`,
`tests/fiscal_sidecar_v2_reconciliacao.test.js`,
`tests/fiscal_sidecar_v2_recuperacao.test.js`,
`tests/fiscal_sidecar_v2_v1.test.js`.

Nenhum arquivo existente foi alterado. Os sete arquivos da A2.57.6.9 permanecem
byte a byte idênticos (ver seção O).

## D. Envelope congelado

`prepararEnvelope` produz um registro imutável com:

- `owner_id`, `local_id`, `note_version`, `client_id`, `envelope_id`;
- `esquema_identidade`, `identidade_origem` (`derivada` ou `persistida`);
- `source_local_sha256`, `source_local_profile`;
- `envelope_json` (texto canônico), `envelope_hash`, `envelope_profile`;
- `supersedes_id`, `correction_reason`;
- `estado` inicial `draft` e `criado_em`.

Regras aplicadas:

1. A entrada precisa ser objeto simples, sem getter/setter e sem propriedade
   herdada para campos lidos.
2. `envelope_json` e `source_json` precisam ser **texto**. Objeto, Promise ou JSON
   inválido falham antes de qualquer hash.
3. A fronteira textual (`canonicalJsonFromText`) valida sintaxe, profundidade,
   quantidade de nós/contêineres e bytes antes da inspeção estrutural.
4. O schema do payload é delegado a `FiscalNotaV3.validarPayload` (dependência
   somente leitura). Payload fora do contrato RPC v3 não vira envelope.
5. `client_id` persistido é preservado sem recálculo; sem `client_id`, o esquema
   de identidade precisa ser explícito (`ESQUEMA_IDENTIDADE_AUSENTE` caso
   contrário). O esquema histórico é registrado como `historico_preservado`.
6. `envelope_id = deriveEnvelopeId(owner_id, local_id, note_version)`. Uma correção
   (nova versão) gera novo envelope.
7. `supersedes_id` e `correction_reason` do registro precisam coincidir com
   `p_supersedes_id` e `p_correction_reason` do envelope.

Reabertura (`verificarEnvelopeCongelado`):

- exige contrato, `schema_version = 1`, perfil de hash oficial e hash de 64 hex;
- recalcula o hash do texto persistido e compara — **nunca** “conserta”;
- revalida que `envelope_json` é exatamente a forma canônica (texto reordenado
  ou reindentado com o mesmo hash é recusado com `ENVELOPE_NAO_CANONICO`);
- revalida o schema do payload com `FiscalNotaV3.validarPayload`: hash coerente
  não basta, um registro forjado com payload fora do contrato é recusado;
- confere `p_client_id` contra `client_id`;
- rederiva `envelope_id` de owner/local/versão;
- confere `supersedes_id`/`correction_reason`;
- revalida `esquema_identidade`, `identidade_origem` e `criado_em` (ISO
  canônico); `criado_em` também é campo congelado;
- valida `source_local_profile` e o formato de `source_local_sha256`.

Limitação declarada: como o texto canônico da origem não é persistido,
`source_local_sha256` **não** pode ser recalculado na reabertura. A validação
cobre perfil e formato; corrupção interna do hash de origem só seria detectável
persistindo a origem canônica ou um HMAC, o que não faz parte desta etapa.

Divergência gera erro próprio; o chamador registra evento, coloca em quarentena e
segue para `conflict` quando a transição é permitida. O hash persistido permanece
inalterado. Alterar a nota de origem depois do congelamento **não** muda
`envelope_json` nem `envelope_hash`; apenas produziria outro
`source_local_sha256`.

## E. `source_local_sha256` — fórmula e vetores

Não existe norma para esse hash. A fórmula desta etapa é:

```
source_local_sha256 =
  SHA-256( UTF-8( "fiscal-source-local-v1\n" +
                  canonicalJsonFromText(sourceJsonText) ) )
```

Propriedades:

- prefixo próprio `fiscal-source-local-v1\n`, distinto de
  `fiscal-envelope-v1\n` usado por `hashEnvelope`;
- distinto de `content_sha256`, `components_sha256` e
  `components_payload_sha256` do PostgreSQL;
- determinístico para o mesmo `sourceJsonText` canônico;
- não substitui nem valida o hash do envelope.

Vetores literais independentes (fixture sintética, não dados reais):

| Item | Valor |
|---|---|
| `owner_id` | `11111111-1111-4111-8111-111111111111` |
| `local_id` | `nota-sintetica-1` |
| `note_version` | `1` |
| `client_id` | `6a48ee0c-bf75-5272-99ee-b6929184be5c` |
| `envelope_id` | `e185bed7-4197-529a-81a2-2f5e4c304575` |
| `envelope_json` canônico | 1672 bytes UTF-8 |
| `envelope_hash` | `ecff031f9a9c64ad91dc0289a0575dff5b5266d732d29e82658231093dbb95b3` |
| `source_json` canônico | 1008 bytes UTF-8 |
| `source_local_sha256` | `b142c1b378d4e4b1058cfb5bd0ddaa58e76e2c0bd8ee615a1e915e915cec088a` |

Os vetores são literais nos testes; não são recalculados pela função em teste.

## F. Identidade e hashes

- `envelope_id` e `client_id` são derivados por `fiscal-identidade.js`
  (congelado nesta etapa).
- `client_id` histórico é aceito e preservado; `validarPayload` não impõe
  `client_id` derivado, então registros antigos não são reinterpretados.
- O hash do envelope usa o perfil oficial `fiscal-envelope-json-v1`; o hash de
  origem usa o perfil novo `fiscal-source-local-v1`.
- Não há recálculo silencioso de identidade em nenhuma falha de storage.

## G. Persistência IndexedDB

Banco novo: `fiscal-trader-sidecar-v2`, schema `1`. Não colide com
`fiscal-remoto-v1` (v1) nem com `fiscal-site-v1`.

Lojas e índices principais:

- `envelopes` (`envelope_id`): `by_owner`, `by_owner_state`, `by_linhagem`,
  `by_client`;
- `journal` (`seq`, autoIncrement): `by_owner`, `by_envelope`, `by_attempt`;
- `attempts` (`attempt_id`): `by_envelope_seq`, `by_owner`, `by_owner_state`,
  `by_lease`;
- `responses` (`response_id`): `by_attempt`, `by_owner`, `by_envelope`;
- `meta` (`key`): `by_owner`;
- `quarantine` (`quarantine_id`): `by_owner`, `by_owner_status`, `by_envelope`.

Contrato transacional:

- o resultado só existe em `transaction.oncomplete`; sucesso de request isolado
  não é commit;
- o script da transação é síncrono; devolver Promise aborta com
  `TRANSACAO_ASSINCRONA`;
- trabalho criptográfico ocorre antes da transação;
- `abort`, `error`, `blocked`, quota, versão, clone e banco indisponível têm
  códigos próprios (`TRANSACAO_ABORTADA`, `QUOTA_EXCEDIDA`,
  `IDB_BLOQUEADO`, `IDB_INDISPONIVEL`, `VERSAO_INCOMPATIVEL`,
  `DADO_NAO_CLONAVEL`, entre outros);
- `journal` é append-only também no storage: `gravar`/`remover` na loja de
  journal falham com `JOURNAL_SOMENTE_APPEND`; só `inserir` é permitido;
- o backend de memória usa as mesmas regras e serve de dublê de teste; ele nunca
  toca dados do usuário.

O schema semeia `meta/config` com `auto_send = false` e
`transmissao_habilitada = false`.

## H. Journal append-only

Tipos de evento (10): `envelope_criado`, `transicao`, `tentativa_iniciada`,
`resposta_persistida`, `resposta_confirmada`, `tentativa_classificada`,
`lease_expirada`, `divergencia_hash`, `quarentena`, `recuperacao`.

Regras:

- `seq` é gerado pelo storage (autoincrement), estritamente crescente;
- `anexar` é a única escrita exposta; não há update/delete, `anexar` revalida o
  evento e recusa objeto que não tenha sido produzido por `criarEvento` ou que
  traga `seq` próprio;
- cada tipo de evento exige seus identificadores mínimos (`attempt_id`,
  `attempt_seq`, `fencing_token`, `response_id`, `motivo`), e eventos sem
  transição precisam declarar o mesmo estado nos dois lados;
- o primeiro evento do histórico precisa ser `envelope_criado` ou uma âncora de
  `recuperacao`; eventos antes da criação são recusados;
- eventos de envelope único: cada transição parte do estado deixado pelo evento
  anterior e precisa pertencer à tabela formal (`validarSequencia`), com
  contexto e motivo revalidados; o histórico também recusa mistura de
  `owner_id`;
- quando o journal original se perdeu, a reconciliação grava **um único** evento
  `recuperacao` que ancora o estado observado; a sequência seguinte parte dele e
  a segunda passagem não fabrica `JOURNAL_INCONSISTENTE`;
- cada quarentena ligada a um envelope também deixa um evento `quarentena`;
- `contexto` aceita apenas escalares e recusa chaves com aparência de segredo
  (`token`, `senha`, `secret`, `cookie`, `authorization`, `apikey`, `jwt`, …) e
  valores com assinatura óbvia (`Bearer …`, chaves `sk_live_`, `ghp_`,
  `-----BEGIN`, JWT); o filtro por valor é heurístico e não substitui a
  disciplina de não registrar segredos;
- transições para `synced` exigem prova remota em `criarEvento`; o evento
  persistido guarda apenas a transição, e a reconciliação sela `synced` sem
  prova como `SYNC_SEM_PROVA`;
- o journal registra fatos locais; não é prova remota.

## I. Máquina de estados

Estados: `draft`, `pending`, `sending`, `finalizing`, `reconciling`,
`indeterminate`, `synced`, `conflict`, `rejected`, `cancelled`.

Tabela formal (21 transições):

| De | Para |
|---|---|
| `draft` | `pending`, `cancelled` |
| `pending` | `sending`, `cancelled`, `conflict` |
| `sending` | `finalizing`, `indeterminate`, `reconciling`, `conflict` |
| `finalizing` | `reconciling`, `rejected`, `conflict`, `indeterminate`, `synced` |
| `reconciling` | `synced`, `rejected`, `conflict`, `indeterminate` |
| `indeterminate` | `reconciling`, `conflict` |
| `synced` | `conflict` (somente motivo `SYNC_SEM_PROVA`) |
| `conflict`, `rejected`, `cancelled` | terminais |

Não existe `updateState` genérico. `validarTransicao` exige:

- `sending`: `attempt_id` UUID + `fencing_token` positivo;
- `finalizing`: `response_id` de resposta já persistida;
- `indeterminate`: motivo do vocabulário fechado;
- `conflict`: motivo do vocabulário fechado; saída de `synced` só com
  `SYNC_SEM_PROVA`;
- `rejected`: `response_id` + motivo definitivo;
- `cancelled`: motivo local e nunca depois de registrar tentativa;
- `synced`: prova remota persistida, com identidade coincidente e status
  `created`/`replayed`.

## J. Tentativas, lease e fencing

- `attempt_id` é único por tentativa; `response_id = attempt_id`
  (uma resposta por tentativa).
- `attempt_seq` e `fencing_token` são crescentes por envelope e guardados em
  `meta` na chave `seq:<owner>:<envelope>`, evitando cursores assíncronos dentro
  da transação.
- `iniciarTentativa` faz `pending → sending` na mesma transação que insere a
  tentativa, incrementa os contadores e anexa eventos.
- Lease tem `lease_id`, `adquirida_em`, `duracao_ms`, `expira_em`; o relógio é
  injetável (`opcoes.agora()`), nunca `setTimeout`; `duracao_ms` tem teto de
  24 h e overflow vira `LEASE_INVALIDA`.
- `validarLeaseInterna` exige `lease_id` UUID e recalcula
  `expira_em = adquirida_em + duracao_ms`; uma lease com expiração fabricada é
  recusada mesmo que pareça vigente.
- `validarPosse` exige owner, tentativa aberta, `fencing_token` coincidente e
  lease vigente no instante informado. Token obsoleto →
  `FENCING_INVALIDO`; lease vencida → `LEASE_EXPIRADA`.
- `renovarLease(attempt, contexto, opcoes)` só renova depois de `validarPosse`;
  lease expirada ou de outra tentativa **não** é ressuscitada.
- Lease expirada **não** prova ausência de efeito remoto.
- Abort/falha de storage em `iniciarTentativa` não consome `attempt_seq` nem
  `fencing_token` (testado com abort injetado após o sucesso das requisições).

## K. Persistência de resposta

- `registrarResposta` canoniza a resposta, calcula
  `SHA-256("fiscal-sidecar-v2-resposta-v1\n" + texto)` e grava o registro em
  transação própria; o retorno só existe após `oncomplete`.
- A resposta **não** transiciona o envelope e não é confirmada nessa etapa.
- `finalizarTentativa` relê a resposta em transação separada, reverifica o hash,
  confere que nada mudou, grava `confirmada_em` e faz `sending → finalizing`
  atomicamente. Repetir a finalização é idempotente.
- Falha antes de `registrarResposta` deixa o envelope em `sending`; a
  reconciliação o leva a `indeterminate`.
- Falha depois de `registrarResposta` mantém a resposta persistida e a mesma
  identidade; o retry não gera outra resposta.
- Classificação local aceita apenas `remota_confirmada`, `rejeicao_definitiva`,
  `conflito` e `desconhecida`. `prova_remota` é recusada com
  `PROVA_REMOTA_INDISPONIVEL`. Erro desconhecido nunca vira sucesso, replay ou
  rejeição.

## L. Reconciliação local

`reconciliarLocal` executa apenas leitura local:

1. leitura `readonly` de envelopes, tentativas, respostas, journal, quarentena e
   `meta`;
2. verificação criptográfica **fora** de transação (hash de envelope e de
   resposta);
3. plano determinístico;
4. transação `readwrite` única, com releitura e comparação de fingerprint. Se o
   snapshot mudou, aborta com `ESTADO_INCONSISTENTE` e nada é aplicado.

Decisões do plano:

- `sending` sem tentativa → `indeterminate` (`SEM_RESPOSTA_PERSISTIDA`);
- `sending` com lease **vigente** → nenhuma ação: a reconciliação não mata uma
  tentativa em voo; `registrarResposta` continua válido;
- `sending` com lease expirada e sem resposta → tentativa interrompida e
  `indeterminate` (`LEASE_EXPIRADA`);
- `sending` com resposta íntegra → resposta confirmada, tentativa passa a
  `finalizando` e envelope vai a `finalizing`; a retomada destrava a
  classificação posterior;
- `sending`/`finalizing` com resposta divergente → quarentena e `conflict`;
- `finalizing` sem resposta → quarentena e `indeterminate`
  (`RESPOSTA_AUSENTE`);
- `synced` sem prova persistida → quarentena e `conflict`
  (`SYNC_SEM_PROVA`);
- hash divergente em `synced` → quarentena `HASH_DIVERGENTE` e `conflict` com
  `SYNC_SEM_PROVA`; o selo `synced` não é mantido;
- duplicata de `attempt_seq` → quarentena e `conflict`
  (`SEQUENCIA_INCONSISTENTE`); lacuna → quarentena;
- tentativa/resposta/journal órfãos → quarentena sem tocar no envelope.

A verificação do hash da resposta é **sempre** executada: se o chamador não
injetar `verificarResposta`, o perfil `fiscal-sidecar-v2-resposta-v1` é aplicado.
A classificação também relê o hash e recusa classificação desconhecida com
`CLASSIFICACAO_INVALIDA`; não há fallback para `reconciling`.

O resultado sempre declara `prova_remota: false` e
`ausencia_remota: "nao_verificada"`. Consulta local vazia **não** prova ausência
remota. Não há consulta remota nesta etapa.

## M. Quarentena

Registro `fiscal-sidecar-v2-quarantine-v1` com `quarantine_id` determinístico,
owner/envelope/referência, tipo, motivo, status (`aberto`/`bloqueado`), hash e
tamanho do conteúdo, origem, timestamps, ocorrências e análise nula.

Tipos: `HASH_DIVERGENTE`, `JOURNAL_AUSENTE`, `JOURNAL_INCONSISTENTE`,
`SEQUENCIA_DUPLICADA`, `SEQUENCIA_COM_LACUNA`, `FINALIZING_SEM_RESPOSTA`,
`RESPOSTA_DIVERGENTE`, `SYNCED_SEM_PROVA`, `LEASE_INVALIDA`,
`TENTATIVA_SEM_RESPOSTA`, `TENTATIVA_ORFA`, `RESPOSTA_ORFA`, `JOURNAL_ORFAO`.

Quando existe referência específica (`att:<attempt_id>`, `resp:<response_id>`
ou `jour:<seq>`), o `quarantine_id` incorpora essa referência, preservando a
rastreabilidade por tentativa/resposta. Reincidência do mesmo registro soma
`ocorrencias` e atualiza `ultima_deteccao_em`, sem duplicar a chave. Quarentena
nunca “conserta” hash, nunca apaga dados e nunca dispara reenvio.

## N. Recuperação e falhas

- Falha de leitura/escrita, abort ou banco indisponível interrompem a operação
  com código próprio; nada é confirmado parcialmente.
- Abort após o sucesso das requisições não deixa envelope, evento, tentativa nem
  resposta para trás.
- Reabrir um envelope sempre reverifica o hash congelado; divergência bloqueia,
  registra evento e vai para quarentena/`conflict` quando a tabela permite.
- Uma tentativa expirada não é reutilizada; nova tentativa exigiria nova
  `pending` (não exposta pela fachada nesta etapa) e novos contadores.
- O journal mantém o histórico do que aconteceu; eventos de falha não inventam
  sucesso remoto.

## O. Compatibilidade v1 e preservação

`classificarRegistroV1` é uma função pura, sem storage e sem mutação:

| Estado v1 | Resultado |
|---|---|
| `pending` | `indeterminate` + `RECUPERACAO_INTERROMPIDA` (`requer_prova: false`) |
| `indeterminate` | `indeterminate` + `RECUPERACAO_INTERROMPIDA` (`requer_prova: true`) |
| `synced` | `indeterminate` + `requer_prova: true` |
| `conflict` | `conflict` + `requer_prova: true` |
| `local` / `error` | `draft` + `DESISTENCIA_LOCAL` |
| desconhecido | quarentena (`ESTADO_V1_DESCONHECIDO`) |
| sem identidade | quarentena (`IDENTIDADE_AUSENTE`) |
| sem envelope | quarentena (`ENVELOPE_AUSENTE`) |

Sempre: `auto_send = false`, `reenvio_automatico = false`,
`confiar_em_synced = false`, `mutacao = false`. Nenhum registro é apagado,
sobrescrito, convertido ou reenviado. O backup v1 permanece intacto.

Os sete arquivos da A2.57.6.9 foram reconferidos por SHA-256 e continuam
idênticos:

| Prefixo | Arquivo |
|---|---|
| `6b24f1b1` | `docs/fiscal/CONTRATO_IDENTIDADE_E_ENVELOPE.md` |
| `57a77110` | `site-fiscal/fiscal-envelope-canonico.js` |
| `51a27f33` | `site-fiscal/fiscal-identidade.js` |
| `80396147` | `tests/fiscal_envelope_canonico.test.js` |
| `514d65b1` | `tests/fiscal_envelope_fronteira.test.js` |
| `0a1773c1` | `tests/fiscal_identidade.test.js` |
| `2bacdfe6` | `tests/fiscal_identidade_historica.test.js` |

Arquivos novos desta etapa (SHA-256 no fechamento histórico A2.57.6.10; a seção Q
registra os hashes finais da A2.57.6.14):

| Prefixo | Arquivo |
|---|---|
| `92ea9629` | `site-fiscal/fiscal-sidecar-v2-envelope.js` |
| `790cb70d` | `site-fiscal/fiscal-sidecar-v2-estados.js` |
| `83e56678` | `site-fiscal/fiscal-sidecar-v2-fencing.js` |
| `e23d1f54` | `site-fiscal/fiscal-sidecar-v2-journal.js` |
| `065e2a5c` | `site-fiscal/fiscal-sidecar-v2-persistencia.js` |
| `af55e103` | `site-fiscal/fiscal-sidecar-v2-nucleo.js` |
| `1aea77f3` | `site-fiscal/fiscal-sidecar-v2-reconciliacao.js` |
| `dbfdc1d7` | `tests/fiscal_sidecar_v2_envelope.test.js` |
| `ab49b846` | `tests/fiscal_sidecar_v2_estados.test.js` |
| `da8a1238` | `tests/fiscal_sidecar_v2_fencing.test.js` |
| `4eb5b333` | `tests/fiscal_sidecar_v2_journal.test.js` |
| `5e1cab2d` | `tests/fiscal_sidecar_v2_nucleo.test.js` |
| `18085708` | `tests/fiscal_sidecar_v2_persistencia.test.js` |
| `667cb0cb` | `tests/fiscal_sidecar_v2_reconciliacao.test.js` |
| `61460ba2` | `tests/fiscal_sidecar_v2_recuperacao.test.js` |
| `fd538f74` | `tests/fiscal_sidecar_v2_v1.test.js` |

## P. Verificação, riscos e decisão

### Revisões independentes

Duas revisões independentes foram executadas sobre a versão inicial desta etapa.
Ambas reprovaram sem achado crítico; todos os achados foram corrigidos e cobertos
por testes de regressão:

| Revisor | Foco | Resultado inicial | Achados | Situação |
|---|---|---|---|---|
| A | identidade, envelope, estados, journal, fencing | REPROVADO | 0 C, 2 A, 5 M, 8 B | corrigidos |
| B | IndexedDB, concorrência, recuperação, reconciliação | REPROVADO | 0 C, 2 A, 4 M, 7 B | corrigidos |

Principais correções:

- **Journal:** `anexar` exige evento produzido por `criarEvento`, revalida a
  forma completa e recusa `seq` do chamador; `criarEvento` exige identificadores
  por tipo; `validarSequencia` revalida contexto/motivo, exige
  `envelope_criado`/âncora de recuperação no início e valida eventos sem
  transição.
- **Fencing:** `validarPosse` recalcula a consistência interna da lease;
  `renovarLease` exige posse e não ressuscita lease expirada; duração tem teto e
  overflow vira `LEASE_INVALIDA`.
- **Estados:** `response_id` precisa ser UUID em `finalizing`/`rejected`;
  `synced` saiu de `TERMINAIS` e só admite `synced → conflict` com
  `SYNC_SEM_PROVA`.
- **Envelope:** reabertura recusa texto não canônico, revalida schema, metadados
  de identidade e `criado_em` (agora congelado), e usa leitura segura contra
  getters.
- **Reconciliação:** não interrompe tentativa com lease vigente; ao retomar
  resposta confirmada deixa a tentativa em `finalizando`; hash divergente em
  `synced` usa `SYNC_SEM_PROVA`; journal ausente é reconstruído com âncora única;
  verificação de resposta é interna por padrão; classificação desconhecida falha
  fechado.
- **Baixos:** quarentena preserva referência por tentativa, evento `quarentena`
  é emitido, evidência não canônica não derruba a reconciliação, o dublê avança
  o gerador do journal, v1 `indeterminate` exige prova, erro original não é
  mascarado e `onblocked` fecha conexão órfã.

A re-revisão independente após as correções foi tentada duas vezes, com modelos
distintos, mas os revisores não puderam executar por limite de uso do provedor
(`Free usage limit reached`). O fechamento foi feito por auditoria interna item a
item; não restaram achados críticos, altos ou médios conhecidos. A re-revisão
formal permanece **pendente** e é a restrição da decisão.

### Testes Node

- `node --test tests/fiscal_sidecar_v2_*.test.js`: **123/123 aprovados**;
- suíte completa: **627 testes, 619 aprovados, 8 falhas** — exatamente as 8
  falhas já conhecidas da baseline (`fiscal_catalogs.test.js:214`,
  `fiscal_nota_preparacao.test.js:1`, `section3_functional.test.mjs:562, 913,
  922, 945, 970, 999`). Nenhuma falha nova.

### Chrome real

Headless novo, perfil temporário, loopback, proxy de negação, netlog, `run.json`:

- **31/31 verificações aprovadas** contra IndexedDB real;
- 21 requisições ao harness, todas em loopback;
- 5 tentativas externas negadas pelo proxy, **0 conexões externas bem-sucedidas**;
- banco de teste `fiscal-trader-sidecar-v2-teste` removido ao final; nenhum
  outro banco foi apagado.

### Riscos residuais / limites

- `source_local_sha256` não pode ser recalculado na reabertura porque o texto
  canônico da origem não é persistido; perfil e formato são validados, mas
  corrupção interna do hash exigiria persistir a origem ou um HMAC (fora desta
  etapa);
- a prova remota é apenas um contrato de forma; `content_sha256` e
  `components_sha256` não são comparados com hashes locais do envelope e não
  existe produtor de prova nesta etapa (por desenho);
- `attempt_seq`/`fencing_token` são monotônicos por envelope, não globalmente;
- IndexedDB é local ao navegador/perfil; não há replicação;
- a reconciliação descreve o estado local; ausência remota continua não
  verificada;
- o dublê de memória não reproduz todas as falhas reais de IndexedDB (o Chrome
  real cobre o caminho principal);
- o filtro de segredos em `contexto` combina nome de chave e assinatura de valor;
  continua sendo uma barreira heurística, não uma prova de ausência de segredo.

### Declaração obrigatória

Declaro que, nesta etapa:

- nenhum dado real foi transmitido, sincronizado, commitado, empurrado ou
  publicado;
- nenhuma dependência foi instalada e nenhum comando `git add/reset/clean/
  checkout/stash` foi executado;
- nenhum arquivo fora da lista de arquivos novos foi criado ou alterado;
- os sete arquivos congelados da A2.57.6.9 permanecem byte a byte idênticos;
- `localStorage`, `fiscal-remoto-v1`, `fiscal-site-v1`, SQL, migrations,
  Supabase, RPC, Auth, RLS, `.env`, tokens e PDFs não foram tocados;
- o backup v1 foi preservado sem apagar, sobrescrever, converter ou reenviar;
- a etapa foi encerrada no núcleo local, sem iniciar etapas posteriores.

### Decisão

Escala adotada: **A** = aprovado sem restrição; **B** = aprovado com restrição ou
pendência formal; **C** = reprovado.

**Decisão B — aprovado com restrição para o núcleo local offline.**

Justificativa: congelamento, identidade, journal append-only, estados,
tentativas, lease/fencing, persistência de resposta, reconciliação local,
quarentena, recuperação e compatibilidade v1 estão implementados; os 28 achados
das duas revisões independentes foram tratados — os corrigíveis com correção e
teste de regressão, e as duas limitações de hash/prova explicitamente
documentadas; a suíte do sidecar está 123/123, a suíte completa mantém apenas as
8 falhas de baseline e o Chrome real passou 31/31 sem conexões externas. A
restrição é formal: a re-revisão independente dos pareceres ficou pendente
porque os revisores foram bloqueados por limite de uso do provedor; a confirmação
por re-revisão independente deve ocorrer antes de qualquer etapa posterior.

Esta decisão não autoriza transmissão, prova remota, sincronização, deploy nem
qualquer etapa posterior.

## Q. Fechamento A2.57.6.14 — endurecimento do núcleo local

Esta seção complementa o histórico anterior; os números das seções C e P são
históricos e foram substituídos pelos resultados abaixo.

### Correções de produção

- **N2/NOVO-1 (journal parcial):** `validarSequencia` passou a revalidar a forma
  completa de cada evento; a reconciliação compara o `estado_final` derivado do
  histórico com o estado do envelope. Divergência ou histórico inválido gera
  quarentena `JOURNAL_INCONSISTENTE` e **não** planeja transições, evitando
  reconstrução contaminada. Journal vazio legítimo continua usando a âncora
  `recuperacao` já aprovada. Para `finalizing`, `reconciling` e `synced`, a
  reconciliação exige cobertura de `tentativa_iniciada`, `resposta_persistida`,
  `resposta_confirmada` e `tentativa_classificada` quando aplicáveis.
- **Deduplicação de quarentena:** o evento de journal é emitido uma vez por
  `quarantine_id`; passagens seguintes atualizam `ocorrencias` sem multiplicar
  eventos. Journal vazio com hash divergente recebe a âncora antes dos eventos de
  quarentena.
- **Lease inválida:** é quarentenada sem gerar evento falso de `lease_expirada`
  nem transição para `indeterminate`.
- **NOVO-2 (estado e prova):** a reabertura valida o domínio de `estado`;
  `lerEnvelope` e `listarEnvelopes` passam pela validação central. `synced` só é
  devolvido com resposta de prova persistida, hash verificado, identidade
  coerente e **tentativa persistida** com `attempt_id`, `attempt_seq`,
  `fencing_token`, `response_id` e estado `finalizando`/`concluida`. A
  reconciliação usa a mesma regra. `lerEnvelope` falha fechado;
  `listarEnvelopes` devolve os válidos, isola os inválidos em quarentena e
  documenta que não os omite sem registro.
- **N1/NOVO-5 (verificador):** a verificação interna é sempre obrigatória e só
  `=== true` autoriza; `false`, `undefined`, `null`, números, strings, objetos,
  exceções e promises não resolvidas para `true` falham. Verificador customizado
  apenas complementa.
- **NOVO-3:** hash divergente em `synced` na leitura é classificado como
  `SYNC_SEM_PROVA`; quarentena e evento são persistidos em transação própria,
  antes da tentativa de transição, que é best-effort.
- **N4:** `registrarEnvelope` cria snapshot imutável **antes** da verificação e
  usa esse snapshot na transação, eliminando TOCTOU.
- **N5:** `validarSequencia` valida contrato, tipo, owner/envelope, timestamp ISO,
  estados, motivo, contexto, `attempt_id`, `attempt_seq`, `response_id`,
  `fencing_token`, campos por tipo e transição.
- **N6:** removido o fallback de `Symbol` para string pública; sem `Symbol`, a
  criação/anexação falha explicitamente.
- **NOVO-4:** resposta v2 usa
  `SHA-256("fiscal-sidecar-v2-resposta-v2\n" + canonicalJson(registro))`, com
  `response_json`, `classificacao`, `http_status`, `codigo`, `owner_id`,
  `envelope_id`, `attempt_id`, `attempt_seq`, `fencing_token`, `contrato` e
  `response_profile`. Registros v1 só são aceitos com contrato v1; um registro
  v2 não pode ser rebaixado para v1 com metadados adulterados.
- **NOVO-6:** `cancelarEnvelope` reverifica o envelope, valida estado/prova e
  compara o snapshot dentro da transação antes de cancelar.
- **N8:** cobertura de `seq` do chamador e reabertura real de IndexedDB no Chrome.

- **M-1:** `synced` sem prova é demovido mesmo quando o journal está bloqueado.
- **M-2:** resposta v1 não pode servir como prova, finalizar ou classificar; o
  downgrade completo v2→v1 permanece verificável apenas como leitura legada.
- **M-3:** `client_id` derivado é recomposto e conferido na reabertura.
- **M-4:** escritas de tentativa/resposta/finalização/classificação/cancelamento
  exigem fundação válida de journal; sem âncora, falham com `JOURNAL_AUSENTE`.
- **M-5:** evento de `divergencia_hash` e de quarentena é emitido uma vez por
  `quarantine_id`, inclusive no caminho de leitura.
- **B-5:** finalização/classificação conferem `envelope_hash`, `client_id` e
  `note_version` da tentativa contra o envelope.
- **Achados baixos aceitos/documentados:** cobertura de eventos sem transição
  limitada a `finalizing`/`reconciling`/`synced`; fingerprint tem fallback para
  registro não serializável, mas não há teste permanente de cíclico/BigInt;
  `persistida_em`/`confirmada_em`/`prova_remota` permanecem fora do hash v2;
  `criado_em` e `source_local_sha256` não são verificáveis por hash na reabertura.

- **M-4r:** a fundação do journal compara `estado_final` com o envelope e
  verifica cobertura mínima de `tentativa_iniciada`, `resposta_persistida`,
  `resposta_confirmada` e `tentativa_classificada` antes de escritas em
  `sending`/`finalizing`/`reconciling`/`synced`; sem cobertura, falha com
  `JOURNAL_INCONSISTENTE`.
- **M-6 / resposta v3:** o hash de resposta foi versionado para
  `fiscal-sidecar-v2-resposta-v3`, incluindo `response_id`, contrato e perfil.
  Registros v2 e v1 continuam verificáveis como leitura legada, mas não podem
  servir para prova, finalização ou classificação.
- **B-5 idempotente:** a checagem de vínculo `envelope_hash`/`client_id`/
  `note_version` ocorre antes do retorno idempotente de finalização.
- **Achados baixos aceitos/documentados:** cobertura de eventos sem transição
  limitada a `finalizing`/`reconciling`/`synced`; fingerprint tem fallback para
  registro não serializável, mas sem teste permanente de cíclico/BigInt;
  `persistida_em`/`confirmada_em`/`prova_remota` permanecem fora do hash v3;
  `criado_em` e `source_local_sha256` não são verificáveis por hash na reabertura;
  journal reconstruído dispensa cobertura apenas no trecho anterior à âncora.

### Testes e validação

- Novo arquivo: `tests/fiscal_sidecar_v2_endurecimento.test.js`.
- Sidecar: **168/168**.
- Identidade/canonicalização: **100/100**.
- Suíte completa: **672 testes, 664 aprovados, 8 falhas** (serial; padrão pode ter o flaky `risco:262`).
- Baseline preservado: **632 testes, 624 aprovados, 8 falhas**.
- Chrome real: **20/20**, requisições loopback, tentativas externas negadas,
  0 conexões externas.
- As oito falhas são as conhecidas da baseline; nenhuma regressão nova.

Hashes finais A2.57.6.14 (código e testes):

| Arquivo | Bytes | SHA-256 |
|---|---:|---|
| `site-fiscal/fiscal-sidecar-v2-envelope.js` | 20.796 | `0c0ec95e83d3c1a5a378189f3556d199a729a752fbff97b3d22971beb3328d5e` |
| `site-fiscal/fiscal-sidecar-v2-estados.js` | 12.486 | `790cb70d6c592774cb0247aac2cec538becfdcbe408f57e4816e493f704985f3` |
| `site-fiscal/fiscal-sidecar-v2-fencing.js` | 9.820 | `83e56678713ff5bd24133f99b3f833e4740b61a223b1995095d560b75bce36a8` |
| `site-fiscal/fiscal-sidecar-v2-journal.js` | 18.684 | `31acf707e6805986312e5d50fdeb1144827dfffa7e1b315ffd73e1b221cd5dff` |
| `site-fiscal/fiscal-sidecar-v2-nucleo.js` | 66.171 | `115f768abbca7be51bc075d2b65a171648bfae9f28b8fc741ac2c0a5ebecd79a` |
| `site-fiscal/fiscal-sidecar-v2-persistencia.js` | 24.372 | `065e2a5ca0b92ac3aedb6daf6b53944ecb1841f65d4e0e1437dc143c5cdc1143` |
| `site-fiscal/fiscal-sidecar-v2-reconciliacao.js` | 41.643 | `6f9a2f558f4ecb5c2816ea11eeef32eefa23c6937648d5911f93b1ea5cb670f0` |
| `tests/fiscal_sidecar_v2_endurecimento.test.js` | 44.515 | `60e1ddfe3ffb534c52e36e487b94cb4163d5dc3e3925a7976281b62094833377` |
| `tests/fiscal_sidecar_v2_journal.test.js` | 17.362 | `bd70ab0e785db9c4e453e3f986d121f92d57abc419297a30135eaebb824d51fe` |
| `tests/fiscal_sidecar_v2_nucleo.test.js` | 17.631 | `cf99b0a9f7c0c451466fc5c3fd0d37d1b960ca773305fc84ab05dd0d647e6db0` |
| `tests/fiscal_sidecar_v2_reconciliacao.test.js` | 22.618 | `c5987a0263d9dff8bab5f6917f8be21e602e866475763ecf4549cb66622265f6` |

### Riscos residuais

- A prova `synced` continua sendo um artefato local sintético; não há prova
  remota nesta etapa.
- Registros de resposta v1 preservam a limitação antiga: metadados não estavam
  cobertos pelo hash. Registros novos usam v2 com contrato v2; um v2 não pode ser
  rebaixado para v1 com metadados adulterados.
- A cobertura de eventos sem transição é aplicada a `finalizing`, `reconciling` e
  `synced`; estados anteriores dependem das transições e das regras de tentativa.
- `source_local_sha256` continua não recalculável sem persistir a origem.
- A validação de `listarEnvelopes` retorna apenas registros válidos e quarentena
  os inválidos; se a quarentena falhar, a consulta falha fechada.
- O dublê de memória não substitui IndexedDB real; o Chrome cobre N2, NOVO-2,
  NOVO-3, N1, N4, NOVO-4, NOVO-6, N6 e RB10.
- Os testes históricos `fiscal_sidecar_v2_journal.test.js` e
  `fiscal_sidecar_v2_reconciliacao.test.js` tiveram apenas fixtures/encadeamentos
  ajustados para a validação integral; as asserções centrais foram preservadas.

A decisão final desta etapa é registrada no relatório de encerramento; esta
documentação não autoriza transmissão, RPC, Supabase, sincronização ou etapa
posterior.

## R. Fechamento A2.57.6.15 — integridade transacional e relógio

Esta seção substitui, para os pontos abaixo, o comportamento descrito nas
seções anteriores. Ela não autoriza transmissão, RPC, Supabase, sincronização,
migração, commit, push ou deploy.

### R.1 B-10 — resposta relida dentro da transação de classificação

Antes, `classificarTentativa` verificava o hash da resposta numa leitura
anterior e a transação final lia apenas tentativa e envelope. Uma resposta
substituída entre a verificação e o commit podia ser classificada sem nova
conferência.

Agora o fluxo é:

1. snapshot `readonly` de tentativa e resposta;
2. verificação criptográfica **fora** da transação (SHA-256 é assíncrono);
3. transação `readwrite` única com `envelopes`, `attempts`, `responses`,
   `journal` e `meta`;
4. releitura de tentativa, resposta e envelope **dentro** da transação;
5. comparação com o snapshot verificado de `response_hash`, `response_json`,
   `classificacao`, `response_profile`, `contrato`, `owner_id`, `envelope_id`,
   `attempt_id`, `attempt_seq`, `fencing_token`, `http_status`, `codigo` e
   `confirmada_em`;
6. vínculo resposta ↔ tentativa ↔ envelope congelado;
7. validação da fundação do journal na mesma transação (§R.2);
8. destino derivado da classificação **relida**, transição e eventos;
9. commit somente em `oncomplete`.

Qualquer divergência aborta com `RESPOSTA_DIVERGENTE`,
`RESPOSTA_NAO_PERTENCE` ou `ESTADO_INCONSISTENTE`, sem alterar estado. Não há
criptografia, `Promise` ou timer aguardado dentro da transação.

Classificação repetida da mesma tentativa é idempotente quando o resultado e o
`response_id` são os mesmos e o envelope está no destino esperado; devolve
`idempotente: true` sem novo evento. Conteúdo diferente na segunda chamada
falha com `ESTADO_INCONSISTENTE` e preserva o primeiro resultado. Uma tentativa
já concluída cujo envelope seguiu outro destino também falha fechado, em vez de
devolver um resultado histórico enganoso.

### R.2 B-11 — fundação e âncora do journal na transação de escrita

A validação que antes ocorria em transação separada (`exigirFundacaoJournal`)
foi substituída por `exigirFundacao(ctx, ...)`: dentro da própria transação
`readwrite`, lê `envelopes`, `journal` (índice `by_envelope`), `attempts` e
`responses`, valida a sequência completa, compara o `estado_final` do journal
com o estado relido do envelope e confere a cobertura mínima de eventos. Só
depois a mesma transação grava estado, tentativa, resposta, eventos e
`meta`. As lojas necessárias estão no escopo de cada transação:

| Operação | Lojas no escopo |
|---|---|
| `registrarEnvelope` | `envelopes`, `journal`, `meta` |
| `iniciarTentativa` | `envelopes`, `attempts`, `responses`, `journal`, `meta` |
| `registrarResposta` | `envelopes`, `attempts`, `responses`, `journal`, `meta` |
| `finalizarTentativa` | `envelopes`, `attempts`, `responses`, `journal`, `meta` |
| `classificarTentativa` | `envelopes`, `attempts`, `responses`, `journal`, `meta` |
| `cancelarEnvelope` | `envelopes`, `attempts`, `responses`, `journal`, `meta` |

Como duas transações `readwrite` do IndexedDB sobre as mesmas lojas são
serializadas, outro worker não consegue anexar ou remover evento entre a
validação e o commit. A âncora de journal ausente também passou a ser criada
numa única transação `readwrite` de `journal` + `attempts`, que relê o journal
antes de inserir; não existe mais a janela “leitura vazia → inserção”.

Reconstrução: a âncora grava `contexto.attempt_seq_ate`, a maior
`attempt_seq` existente no envelope no instante da reconstrução. Tentativas com
`attempt_seq <= attempt_seq_ate` são anteriores à âncora e dispensam cobertura;
as seguintes exigem `tentativa_iniciada`, `resposta_persistida`,
`resposta_confirmada` e `tentativa_classificada` conforme o estado. Assim a
dispensa de cobertura pós-reconstrução não depende de timestamp civil.

Compatibilidade: âncoras legadas da A2.57.6.14, sem `attempt_seq_ate`, continuam
válidas e usam o timestamp da âncora como fallback documentado. A reconciliação
aplica cobertura para âncora nova (dispensando apenas tentativas com
`attempt_seq <= attempt_seq_ate`) e mantém a dispensa antiga só para âncora
legada. A cobertura vale para `sending`, `finalizing`, `reconciling` e `synced`:
em `sending`, ela é verificada **antes** de confirmar resposta ou transicionar,
de modo que uma resposta persistida sobre fundação incompleta não avança o
envelope. Essa é a única dependência de timestamp remanescente e vale apenas
para dados já gravados; toda âncora nova usa a fronteira lógica e cobertura
efetiva.

A reconciliação mantém as duas fases já aprovadas (snapshot `readonly`,
criptografia fora, plano determinístico, transação final com fingerprint). Ela
foi endurecida para: usar fingerprint estável (§R.6), reler o watermark de
relógio e abortar com `ESTADO_INCONSISTENTE` se outro worker observou instante
maior, e persistir o watermark na mesma transação que aplica o plano.

### R.3 B-14/B-15 — contrato de ordem, timestamp e relógio

Três conceitos são mantidos separados:

| Conceito | Papel | Pode repetir/retroceder? |
|---|---|---|
| `seq` do journal | **Autoridade de ordem** dos eventos | Não; estritamente crescente |
| Timestamp civil (`registrado_em`, `iniciada_em`, `persistida_em`, `confirmada_em`, `fim_em`) | Data/hora registrada, informativa | Sim; não ordena nada |
| Watermark lógico (`meta` chave `relogio:<owner>`) | Maior instante civil já observado em transação confirmada | Não; usado só para lease |

Política:

- timestamps iguais são permitidos; dois eventos no mesmo milissegundo são
  ordenados por `seq`;
- baixa resolução do relógio não altera a ordem nem perde evento;
- avanço normal e salto para o futuro fazem a lease expirar normalmente;
- retrocesso do relógio não ressuscita lease: a validação usa
  `max(agora civil, watermark)`. O watermark é sempre um instante que o relógio
  civil realmente produziu; não é timestamp futuro inventado;
- reabertura do navegador ou do IndexedDB preserva o watermark em `meta`;
- o watermark só avança em transação confirmada. Uma operação que falha não
  observa o instante para efeito de lease;
- se o sistema nunca observou um instante posterior à expiração, um retrocesso
  não pode ser distinguido de tempo real anterior; isso é ausência de
  observação, não ressuscitação de lease;
- `lease.adquirida_em`/`expira_em` usam o instante lógico; os timestamps do
  journal e da tentativa continuam civis e podem repetir ou retroceder;
- `attempt_seq` e `fencing_token` continuam monotônicos por envelope, vindo de
  `meta` (`seq:<owner>:<envelope>`), independentes do relógio. Nesta etapa o
  fluxo acessível cria no máximo uma tentativa por envelope; a monotonicidade
  observável é a do journal e a dos cursores persistidos.
- lease adquirida com o relógio civil mais de **24 h** à frente do instante
  corrente é tratada como futura (`LEASE_FUTURA` na posse); a reconciliação a
  interrompe e vai para `indeterminate`. Isso impede que uma lease nascida
  durante um salto grande seguida de retrocesso fique imortal e trave o
  envelope. A limitação do watermark após o salto está em §R.8.

### R.4 Matriz de compatibilidade

Versões distintas não se confundem: versão do sidecar, `schema_version` do
IndexedDB (1), contrato/perfil de resposta (v1/v2/v3), contrato do envelope (v1),
contrato da tentativa (v1), contrato do journal (v1) e estado do registro.

| Tipo de registro | Leitura | Prova | Finalização | Classificação | Atualização |
|---|---|---|---|---|---|
| V2 atual (resposta v3) | sim, preservada | sim, com `prova_remota` v3 confirmada e vínculos completos | sim | sim | só transições formais |
| V2 intermediário (resposta v2) | sim, preservada | não | não (`RESPOSTA_DIVERGENTE`) | não (`RESPOSTA_DIVERGENTE`) | nenhuma conversão |
| V1 legado (resposta v1) | sim, preservada | não | não | não | preservação conservadora |
| Desconhecido (perfil/contrato) | sim, preservada | não | não | não | quarentena `RESPOSTA_DIVERGENTE` |
| Envelope com `schema_version != 1` | recusado | não | não | não | quarentena, sem conversão |

Regras aplicadas:

- identidade não é inferida de `schema_version`;
- `client_id` histórico é preservado; `identidade_origem = persistida` não é
  recomputada, e o `client_id` continua vinculado a `envelope_json` e ao hash;
- registro v2 intermediário e v1 não viram prova, não finalizam, não classificam
  e não são convertidos; a leitura não altera o formato persistido;
- registros desconhecidos são lidos e enviados para tratamento conservador, não
  promovidos a `synced`;
- `classificarRegistroV1` continua puro: `pending` → `indeterminate` +
  `RECUPERACAO_INTERROMPIDA`, `indeterminate`/`synced` → `indeterminate` com
  exigência de prova, `conflict` → `conflict`, `local`/`error` → `draft` com
  `DESISTENCIA_LOCAL`; nunca há mutação, reenvio ou `auto_send`;
- o schema IndexedDB permanece 1 e não há migração de registros.

### R.5 Idempotência, reconstrução e concorrência

Coberto por testes permanentes:

- classificação da mesma tentativa duas vezes preserva o primeiro resultado;
- segunda classificação com conteúdo diferente falha sem substituir;
- finalização repetida com a mesma identidade não duplica resposta nem evento;
- primeira reconstrução de journal vazio cria **uma** âncora; a segunda passagem
  não a multiplica;
- abort no meio da reconstrução não deixa âncora nem quarentena; o retry
  conclui;
- duas reconstruções concorrentes deixam uma única âncora e uma sequência
  válida; a perdedora falha com `ESTADO_INCONSISTENTE` quando o snapshot muda;
- dois workers iniciando a mesma tentativa: um vence, o outro falha com
  `ENVELOPE_NAO_ENVIAVEL`; não há `attempt_seq` duplicado;
- duas classificações concorrentes: uma efetiva e uma idempotente, com um único
  evento `tentativa_classificada` (teste permanente com `Promise.allSettled`);
- a classificação lê o journal dentro da transação `readwrite` final; um teste
  estrutural audita as leituras por transação, em vez de depender só da leitura
  do código;
- registro de resposta repetido com o mesmo conteúdo é idempotente; conteúdo
  diferente falha com `RESPOSTA_DIVERGENTE` e não substitui o persistido;
- reabertura após disputa permite reconciliar e continuar;
- leitura local vazia continua **não** provando ausência remota.

Correções adicionais da revisão independente B:

- a reconciliação volta a exigir cobertura de journal mesmo quando existe
  âncora nova; a fronteira `attempt_seq_ate` dispensa apenas as tentativas
  anteriores à reconstrução. Antes, a presença de âncora desligava a cobertura e
  um envelope podia ficar travado sem quarentena;
- a reconciliação valida o vocabulário fechado de `classificacao`; resposta v3
  com classificação desconhecida, mesmo com hash consistente, não é confirmada
  nem transiciona para `finalizing` — vai para quarentena `RESPOSTA_DIVERGENTE`;
- `registrarResposta` relê a resposta existente na mesma transação e é
  idempotente apenas com conteúdo idêntico; conteúdo divergente não substitui;
- `finalizarTentativa` também confere `owner_id`, `envelope_id`, `response_id` e
  `attempt_id` da resposta contra a tentativa/envelope relidos, não só contra o
  snapshot;
- watermark de relógio corrompido ou de outro owner falha com
  `RELOGIO_INVALIDO`/`META_DIVERGENTE`, em vez de desligar a proteção;
- envelope incompatível (`SCHEMA_VERSION_INVALIDA`, contrato/perfil/forma) tem
  quarentena própria `ENVELOPE_INCOMPATIVEL`; a fase 2 não anexa transição sobre
  journal já inválido, exceto a demissão aprovada de `synced` sem prova, que
  ocorre sem evento novo;
- `ctx.lojas` reflete o escopo real da transação, e acesso a loja fora do escopo
  no dublê falha com `LOJA_FORA_ESCOPO`;
- falhas injetadas no dublê são consumidas no início da transação e não vazam
  para a transação seguinte quando o script lança.

### R.6 Achados baixos

- **fingerprint constante:** o fallback `[registro-nao-serializavel]` podia
  considerar iguais dois registros não-JSON distintos e mascarar mudança
  concorrente. Foi substituído por serialização estável (chaves ordenadas,
  `BigInt`, `Date`, bytes, ciclos e limite de profundidade). Coberto por teste
  Node permanente com backend sintético que devolve registros cíclicos
  distintos entre snapshot e commit, e por cenário no Chrome com registro
  cíclico real (o structured clone do IndexedDB/Chrome aceita ciclos; o dublê de
  memória, que serializa por JSON, não serve para esse caso).
- **lacuna de monotonicidade no núcleo:** coberta por testes de seq crescente
  com timestamps iguais/fora de ordem, disputa de início e reabertura.
- **duas quarentenas semânticas:** `status = aberto` indica detecção para
  acompanhamento; `status = bloqueado` indica que a operação deve ser barrada.
  `origem = leitura` e `origem = reconciliacao_local` distinguem o caminho. A
  distinção é intencional e agora testada; não é duplicidade acidental.
  `ENVELOPE_INCOMPATIVEL` separa falha de schema/contrato/perfil de
  `HASH_DIVERGENTE`, que fica reservado a divergência de hash/conteúdo.
- **motivo de legado impreciso:** `pending` v1 continua em `indeterminate` +
  `RECUPERACAO_INTERROMPIDA` por conservadorismo (não foi promovido a `draft`
  para não sugerir reenvio). A imprecisão é aceita e documentada; não há risco
  de mutação.
- **relabel de identidade derivada:** `identidade_origem` é metadado
  informativo. Um relabel isolado não troca `client_id`; trocar `client_id`
  sem trocar o envelope é recusado pela identidade/hash. A limitacao residual e
  baixa e documentada.
- **consistência estado/evento/tentativa:** testada após classificação
  (envelope, última transição, tentativa concluída, resposta e sequência).
- **A-1 (cobertura em `sending`):** a reconciliação agora exige cobertura também
  em `sending` e não confirma resposta nem transiciona quando falta
  `tentativa_iniciada`/`resposta_persistida` depois da fronteira da âncora.
- **A-2 (hash defasado na finalização):** `finalizarTentativa` compara a
  resposta relida com o snapshot por `mesmaRespostaPersistida`, cobrindo
  `http_status`, `codigo`, `response_hash`, `response_json`, classificação,
  perfil, contrato e vínculos; `confirmada_em` e `prova_remota` também não podem
  mudar depois da verificação (exceto a confirmação concorrente legítima de
  `null` para valor, tratada pelo caminho idempotente). Metadado alterado com
  hash antigo falha com `RESPOSTA_DIVERGENTE` antes de gravar `confirmada_em`.
- **assimetria do verificador público:** `verificarResposta` (núcleo) passou a
  recusar classificação fora do vocabulário, alinhado à reconciliação.
- **escopo de lojas:** `ctx.lojas` reflete a transação e o dublê falha com
  `LOJA_FORA_ESCOPO`; há teste permanente.
- **fase 2 da quarentena:** além de não anexar transição sobre journal inválido,
  há teste com falha injetada. A demissão `synced -> conflict` é repetível: se a
  fase 2 falhar, a leitura seguinte volta a aplicar a demissão; a garantia é de
  convergência na próxima passagem, não de atomicidade entre as duas fases.
- **documentação contraditória:** esta seção R prevalece sobre as seções C e P
  para os pontos corrigidos; os números históricos foram substituídos pelos de
  §R.7.

### R.7 Testes e validação

- `node --test tests/fiscal_sidecar_v2_*.test.js`: **222/222**.
- Identidade/canonicalização: **100/100**.
- Suíte completa serial: **726 testes, 718 aprovados, 8 falhas** — exatamente as
  oito falhas conhecidas da baseline (`fiscal_catalogs.test.js:214`,
  `fiscal_nota_preparacao.test.js:1`, `section3_functional.test.mjs:562, 913,
  922, 945, 970, 999`). Nenhuma falha nova; as oito da baseline não foram
  corrigidas. A falha intermitente `risco.test.mjs:262` não ocorreu nesta
  execução e passa isolada (**80/80**).
- Chrome real 158.0.8127.109, perfil e banco temporários, harness em loopback:
  **11/11 cenários**. Cobriu dois workers, disputa de tentativa, classificação
  concorrente, resposta alterada entre leitura e gravação, fundação adulterada
  entre snapshot e commit, reconstrução/disputa de journal, rollback de relógio,
  reabertura do IndexedDB, timestamps repetidos, v2 intermediário, idempotência,
  abort e fingerprint de registro cíclico.
- Rede: requisições do harness apenas em `127.0.0.1`; tentativas externas do
  próprio Chrome terminaram em `ERR_NAME_NOT_RESOLVED` (-105) sob
  `host-resolver-rules`; **0 conexões externas bem-sucedidas**. Nenhum acesso a
  Supabase, banco real, Auth, RLS, RPC, migration, PDF, `.env`, token ou dado
  real.

### R.8 Riscos residuais

- Âncoras legadas sem `attempt_seq_ate` mantêm o fallback por timestamp e
  dispensam cobertura na reconciliação; dados novos usam fronteira lógica e
  cobertura efetiva.
- O watermark só registra instantes observados em transações confirmadas; não
  detecta retrocesso ocorrido sem nenhuma operação confirmada no intervalo.
  Watermark corrompido falha fechado, mas não há como reconstruir o instante
  perdido.
- **Limitação aceita (salto futuro + retrocesso):** se o relógio civil saltar
  mais de 24 h e depois retroceder, o watermark pode ficar à frente do relógio.
  Leases adquiridas durante o salto são detectadas como futuras e interrompidas
  pela reconciliação. Enquanto o watermark estiver à frente, novas leases também
  podem falhar com `LEASE_FUTURA` até o relógio civil alcançar o watermark.
  Não há reset de época journalizado nesta etapa. O efeito é indisponibilidade
  **fail-closed** para novas tentativas nesse cenário anômalo, sem corrupção,
  perda de resposta, duplicidade ou bypass de fencing. É uma limitação formal
  aceita (decisão B); um reset de época exige mecanismo persistente adicional e
  etapa específica.
- A demissão `synced -> conflict` é convergente, não atômica entre as duas fases
  da quarentena: falha na fase 2 deixa `synced` até a próxima leitura ou
  reconciliação, que repete a demissão. O estado fail-closed da leitura não é
  afetado.
- `source_local_sha256` continua não recalculável sem persistir a origem.
- Prova remota continua ausente por desenho; `synced` não é alcançável.
- O dublê de memória não substitui IndexedDB real e serializa registros por
  JSON; ciclos/`BigInt`/bytes no dublê não representam o storage. O Chrome cobre
  os caminhos principais e aceita registro cíclico real no IndexedDB.
- `renovarLease` é API pública ainda não usada pelo núcleo e continua baseada no
  relógio civil injetado. Se uma etapa futura a ligar ao fluxo, o chamador deve
  passar o instante lógico (watermark), como `validarPosse` faz no núcleo.
- O fluxo acessível nesta etapa não cria segunda tentativa no mesmo envelope;
  a monotonicidade de `attempt_seq`/`fencing_token` é garantida pelo cursor
  persistido e testada nos limites disponíveis.
- `registrarResposta` repetido é idempotente apenas enquanto o envelope está em
  `sending`; depois da finalização, o retry correto é `finalizarTentativa` ou a
  reconciliação.

### R.9 Revisões independentes e decisão

Dois revisores independentes examinaram o artefato congelado (produção + testes)
e receberam o mesmo manifesto SHA-256. Ambos conferiram **19/19 hashes** e
aprovaram o artefato final; nenhum achado crítico, alto ou médio permaneceu
aberto. Os sete arquivos congelados da A2.57.6.9 também foram reconferidos:

| Prefixo | Arquivo |
|---|---|
| `6b24f1b1` | `docs/fiscal/CONTRATO_IDENTIDADE_E_ENVELOPE.md` |
| `57a77110` | `site-fiscal/fiscal-envelope-canonico.js` |
| `51a27f33` | `site-fiscal/fiscal-identidade.js` |
| `80396147` | `tests/fiscal_envelope_canonico.test.js` |
| `514d65b1` | `tests/fiscal_envelope_fronteira.test.js` |
| `0a1773c1` | `tests/fiscal_identidade.test.js` |
| `2bacdfe6` | `tests/fiscal_identidade_historica.test.js` |

Histórico das revisões:

| Rodada | Revisor A | Revisor B |
|---|---|---|
| 1ª | REJECT: alvo mutável; A-1 (cobertura em `sending`) e A-2 (hash defasado na finalização) | APPROVE com ressalvas: M-1 (cobertura pós-âncora), M-2 (vocabulário de classificação), M-3 (retry de resposta) |
| 2ª (delta) | — | REJECT: manifesto desatualizado; A-1 da proteção `LEASE_FUTURA` (argumento `agora_civil` no lugar errado) |
| Final (congelado) | **APPROVE** | **APPROVE** |

Correções produzidas pelo ciclo: cobertura de journal em `sending` e após a
fronteira da âncora; comparação completa da resposta na finalização (inclusive
`http_status`, `codigo`, `confirmada_em` e `prova_remota`); vocabulário fechado
no verificador público e na reconciliação; retry idempotente de
`registrarResposta`; `LEASE_FUTURA` ligada corretamente; quarentena
`ENVELOPE_INCOMPATIVEL`; relógio canônico; `ctx.lojas` real; fingerprint estável
com teste cíclico; testes de concorrência, abort, watermark, fase 2, leitura
concorrente de âncora e escrita pós-reconciliação.

Achados baixos residuais, registrados como backlog e aceitos:

- rollback civil puro maior que 24 h também pode classificar uma lease legítima
  como futura; é fail-closed e está coberto pela mesma limitação de §R.8;
- falta de cobertura em `sending` mantém o envelope em `sending` com quarentena
  `JOURNAL_INCONSISTENTE` (bloqueado, não terminal);
- a demissão `synced -> conflict` com journal já inválido grava o estado sem
  evento novo; o journal continua divergente e terminal, por desenho;
- retry idempotente de `registrarResposta` exige lease vigente; após expiração
  falha fechado e a retomada correta é a reconciliação;
- duplicação de canonicalização/hash entre núcleo e reconciliação;
- `renovarLease` continua baseada no relógio civil e não é usada pelo núcleo.

### Decisão A/B/C

**Decisão B — aprovada com ressalvas.**

Justificativa: B-10, B-11, B-14/B-15, compatibilidade histórica, idempotência,
reconstrução e concorrência estão implementados e cobertos; as suítes Node,
identidade, completa e o Chrome real passaram sem regressão; os dois pareceres
independentes aprovaram o artefato congelado e não restou achado C/A/M. A
ressalva que impede a decisão A é formal e de escopo: após um salto de relógio
maior que 24 h seguido de retrocesso, novas leases podem falhar com
`LEASE_FUTURA` até o relógio civil alcançar o watermark, porque não há reset de
época journalizado nesta etapa (§R.8). O efeito é indisponibilidade fail-closed,
sem corrupção, perda de resposta, duplicidade, violação de fencing ou identidade.
Também permanecem as limitações históricas documentadas (âncora legada,
`source_local_sha256`, prova remota ausente) e o backlog baixo acima.

A decisão B não autoriza C01–C23, Supabase, frontend, RPC, sincronização,
migração, commit, push ou deploy. Qualquer etapa posterior exige autorização
específica. A próxima etapa permitida pela decisão B é apenas propor testes de
contrato em clone isolado, sem transmissão.

### Hashes do artefato aprovado (produção e testes)

| Arquivo | SHA-256 |
|---|---|
| `site-fiscal/fiscal-sidecar-v2-envelope.js` | `0c0ec95e83d3c1a5a378189f3556d199a729a752fbff97b3d22971beb3328d5e` |
| `site-fiscal/fiscal-sidecar-v2-estados.js` | `790cb70d6c592774cb0247aac2cec538becfdcbe408f57e4816e493f704985f3` |
| `site-fiscal/fiscal-sidecar-v2-fencing.js` | `621c6621b9603fb482554d1df7a62bc003440be624f634940ac79b683b1deedb` |
| `site-fiscal/fiscal-sidecar-v2-journal.js` | `31acf707e6805986312e5d50fdeb1144827dfffa7e1b315ffd73e1b221cd5dff` |
| `site-fiscal/fiscal-sidecar-v2-nucleo.js` | `2c5f27698ced69ad8a3b0419e0ca2dc88223d58f3a5e676ca9512b6f381aa5b0` |
| `site-fiscal/fiscal-sidecar-v2-persistencia.js` | `6c0b8f15981cce8cbec1f061e8156e685d0a1c8fb9e359b5c161b723a546e5a2` |
| `site-fiscal/fiscal-sidecar-v2-reconciliacao.js` | `7d9263a1763caef85cfaa32ea332dc00002ee0c115b6c6384d4655d0e7740e7e` |
| `tests/fiscal_sidecar_v2_compatibilidade.test.js` | `45676d73106c6dba60292fbb7b198f75f002de7eb7897ba0d83072ee885c1e73` |
| `tests/fiscal_sidecar_v2_transacional.test.js` | `63f615b8a1b37a42005265b3efdafebca0db1d5e7534bdd5539b05d6116fe9f7` |
| `tests/fiscal_sidecar_v2_nucleo.test.js` | `26f5da120211133d0317f1d414d168bd4a7a61ebaaf3192988132e0018876f8a` |
| `tests/fiscal_sidecar_v2_recuperacao.test.js` | `49d814d449e559d4adee389be92dbd59dd6916af2923de8b0a0c334f3d645dc1` |
| `tests/fiscal_sidecar_v2_reconciliacao.test.js` | `0a01d5299255bcc8f91a33afe634b69d1445d63350bc22cf84d12d744972d533` |
| `tests/fiscal_sidecar_v2_persistencia.test.js` | `2d31d0586527e66c344433d4ed1bb6724c929b5780b037768054abba736d3e6b` |
| `tests/fiscal_sidecar_v2_fencing.test.js` | `ec0f58b9df79ffdd93765e2932308afd419759a96942f7a7bbfe30686e2daa90` |
| `tests/fiscal_sidecar_v2_endurecimento.test.js` | `60e1ddfe3ffb534c52e36e487b94cb4163d5dc3e3925a7976281b62094833377` |

O `SIDECAR_V2_LOCAL.md` no manifesto aprovado tinha SHA-256
`cf530781317d3eabaab698c7812f56267ef38213102bef4277409d59b0883377`; esta seção
R.9 é o único acréscimo documental posterior e não altera produção nem testes.

Esta decisão encerra a A2.57.6.15 e não autoriza etapa posterior.

## S. Integração local de navegador e backup completo V2 — 14/12/2026

**Estado:** integração local de carregamento e backup concluída; fluxo de sincronização real continua desabilitado.

### S.1 Carregamento no frontend

site-fiscal/index.html carrega, depois de fiscal-nota-v3.js, os módulos de identidade/canonicalização, estados, fencing, persistência, envelope, journal, reconciliação e núcleo V2.

O backup V1 continua carregado. fiscal-backup-completo-v2.js é carregado depois dele. A ordem foi verificada num contexto JavaScript de navegador (VM), e a fachada V2 ficou acessível como global. O núcleo continua com AUTO_SEND = false e TRANSMISSAO_HABILITADA = false.

obterSidecarV2(owner) abre o backend IndexedDB somente quando o operador aciona exportação/importação do backup completo. O carregamento normal da página não abre nem cria o banco V2. A troca de owner fecha a instância anterior antes de criar outra; todas as operações continuam exigindo owner_id explícito.

**Registro local explícito no formulário:** a ação “Registrar localmente no Sidecar V2 (sem envio)” foi conectada à seção de pré-visualização. Ela só é liberada depois de FiscalNotaV3.adaptarNota() aprovar a nota e a prévia/catálogos continuarem válidos. O clique executa apenas sidecar.prepararEnvelope() e sidecar.registrarEnvelope(), gravando no IndexedDB local e deixando o registro em pending; não chama RPC, fetch, Supabase, replay nem transmissão automática.

A proveniência é explícita e persistida em origem_dados: novas notas preenchidas manualmente recebem manual; notas populadas por PDF recebem pdf_import. O validador preserva o campo em recarga e backup. Notas históricas sem a propriedade continuam sem classificação e são bloqueadas — não são presumidas manuais. O formulário oferece “Limpar formulário e iniciar nota manual”, que limpa apenas campos ainda não salvos e reinicia a origem; após uma importação PDF, a origem permanece PDF até essa ação explícita. O V3 continua aceitando somente ações à vista de origem manual; Day Trade/futuros são bloqueados (FUTUROS_BLOQUEADOS) e PDFs continuam bloqueados pela ausência de document_imports/source_import_id. Quando a seção IRRF está vazia, o operador precisa confirmar explicitamente “enviar 0,00”; o adaptador V3 recebe uma cópia com irrf="0,00" e status presente, enquanto a nota original e o source_json permanecem sem alteração.

Os testes de navegador automatizados usam nota sintética e backend em memória. A operação com IndexedDB real do navegador autenticado permanece pendente. Nenhum fluxo de RPC, rede, replay ou transmissão foi habilitado.

### S.2 Snapshot V2

O núcleo expõe exportarSnapshot(ownerId), validarSnapshot(ownerId, snapshot) e mesclarSnapshot(ownerId, snapshot).

O snapshot fiscal-sidecar-v2-backup-v1 contém as seis lojas (envelopes, journal, attempts, responses, meta e quarantine), contagens e SHA-256 global. A validação confere owner, schema, chaves, hashes de envelope/resposta, vínculos entre tentativa e resposta, sequência/journal, prova persistida de synced, quarentena e configuração de transmissão desabilitada. O snapshot é isolado pelo owner; PDF/binário e chaves de credencial são recusados.

A restauração V2 é **somente mesclagem**:

- não remove registros;
- não sobrescreve conteúdo já existente;
- duplicatas idênticas são preservadas de forma idempotente;
- colisão de identidade, conteúdo ou sequência global do journal aborta a transação inteira;
- o journal permanece append-only.

### S.3 Backup completo V2

O arquivo novo usa fiscal-trader-backup-v2:

- modules.base: backup integrado V1 original, sem reescrever o contrato antigo;
- modules.sidecar_v2: snapshot V2 descrito em S.2;
- integrity.sha256: hash global dos dois módulos.

O classificador continua aceitando fiscal-trader-backup-v1, Fiscal legado e Risco legado. A restauração deixa o operador escolher substituição ou merge para o módulo base (Fiscal/Risco/Sidecar V1), mas **sempre mescla** o Sidecar V2. Se a mesclagem V2 falhar, o caminho tenta rollback compensatório do módulo base. Isso não é uma transação distribuída única; falha também no rollback gera ROLLBACK_COMPOSTO_FALHOU e exige conferência manual.

### S.4 Testes e evidências

- Sidecar V2 + navegador + backup completo + ligação de proveniência/UI: **242/242 testes PASS**, incluindo snapshot/restore, carregamento browser VM, gates manual/PDF/histórico e ausência de transmissão.
- Backup V2: 6 testes dedicados incluídos no total acima.
- Bridge de reconciliação com sessão Supabase real: teste manual read-only executado em 14/12/2026; consulta com UUID sintético devolveu { data: [], error: null }. Nenhuma nota foi criada ou alterada.
- A execução integral após a integração fechou com 761/761 testes Node e 298 testes Python aprovados, 3 ignorados e nenhuma falha. A suíte direcionada Sidecar V2/UI/backup passou em 242/242.

### S.5 Pendências explícitas

1. Executar o smoke test do snapshot contra IndexedDB real do navegador autenticado; os testes automatizados usam backend em memória.
2. Executar teste de ponta a ponta no navegador autenticado com uma nota manual à vista, usando IndexedDB real; a ação explícita local já está conectada e não transmite.
3. Resolver e repetir C14 no clone PostgreSQL com diagnóstico do nome da constraint que produziu 23505; o log anterior não preservou essa mensagem.
4. Corrigir as falhas antigas das suítes Node/Python sem enfraquecer testes.
5. Revisar a Migration 12 e autorizar separadamente sua aplicação remota. Ela continua local; nenhuma migration remota foi executada nesta etapa.

**Veredito:** frontend carrega o núcleo V2, o backup integrado V2 local está implementado/testado e a ação de registrar nota manual à vista no Sidecar V2 local está conectada. O uso de IndexedDB real ainda requer teste no navegador; sincronização Supabase continua não homologada.
