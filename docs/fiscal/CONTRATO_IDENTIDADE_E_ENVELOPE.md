# Contrato de identidade e canonicalização do envelope

**Status:** normativo local; implementado e carregado pelo Sidecar V2 no frontend. Não autoriza nem executa RPC, Supabase ou transmissão.
**Versão do documento:** A2.57.6.18
**Data:** 14/12/2026
**Módulos que implementam este contrato:**
- `site-fiscal/fiscal-identidade.js`
- `site-fiscal/fiscal-envelope-canonico.js`

**Testes de conformidade:**
- `tests/fiscal_identidade.test.js`
- `tests/fiscal_identidade_historica.test.js`
- `tests/fiscal_envelope_canonico.test.js`
- `tests/fiscal_envelope_fronteira.test.js`

Este documento é a fonte normativa dos identificadores locais e do hash local do envelope. Ele não altera o contrato SQL da RPC e não autoriza transmissão.

---

## 1. Identidade determinística

### 1.1. Versões que não devem ser confundidas

| Conceito | Versão/domínio | Significado |
|---|---|---|
| Contrato remoto de identidade | `v3` no prefixo de `client_id` | Identidade determinística usada pelo adaptador `fiscal-nota-v3` e pela RPC v3. |
| Identidade local de envelope | `v2` no prefixo de `envelope_id` | Domínio local de identidade do envelope introduzido no sidecar v2. Não é a RPC v2 nem o adaptador `fiscal-nota-v2`. |
| Perfil de canonicalização | `fiscal-envelope-json-v1` | Formato local de serialização e hash do envelope. |
| Versão fiscal da nota | `note_version` | Versão da nota usada na identidade; raiz = 1, correção >= 2. |
| Versão do sidecar | `fiscal-remoto-v2` | Schema de armazenamento local, independente dos prefixos acima. |
| Esquema de identidade | `fiscal-v3-client`, `fiscal-v2-local-uuid`, `fiscal-v2-note-derived` | Regra explícita para gerar identidade quando não existe `client_id` persistido. Não é a versão do armazenamento. |

O prefixo `v2` do `envelope_id` não pode ser usado para derivar o `client_id`, e o prefixo `v3` do `client_id` não pode ser usado para derivar o `envelope_id`.

### 1.2. Namespace e algoritmo

Namespace UUID DNS:

```text
6ba7b810-9dad-11d1-80b4-00c04fd430c8
```

Algoritmo: UUIDv5 conforme RFC 4122.

```text
SHA-1(namespaceBytes || UTF8(name))
primeiros 16 bytes
versão 5 no nibble correspondente
variante RFC 4122 (10xx)
representação canônica minúscula
```

`owner_id`:

- UUID canônico minúsculo;
- nenhuma normalização de caixa ou trim;
- UUIDs não canônicos são rejeitados.

`local_id`:

- preservado exatamente como recebido;
- regex `^[A-Za-z0-9_-]{1,128}$`;
- aceita UUID e IDs legados como `id-...`;
- não é convertido em UUID nem normalizado.

`note_version`:

- inteiro positivo e seguro;
- `Number.isSafeInteger(note_version) === true` e `note_version >= 1`.

### 1.3. `client_id`

Fórmula normativa:

```text
uuidV5(
  namespaceDNS,
  "fiscal-trader:v3:client:" +
    owner_id + ":" +
    local_id + ":" +
    note_version
)
```

Propriedades:

- determinístico para a mesma tupla `(owner_id, local_id, note_version)`;
- muda se qualquer componente mudar;
- é a identidade remota de idempotência;
- não inclui o hash do conteúdo;
- não é aleatório.

### 1.4. `envelope_id`

Fórmula normativa:

```text
uuidV5(
  namespaceDNS,
  "fiscal-trader:v2:envelope:" +
    owner_id + ":" +
    local_id + ":" +
    note_version
)
```

Propriedades:

- exclusivamente local;
- nunca é argumento da RPC;
- não substitui o `client_id`;
- não é hash de integridade;
- é determinístico para a mesma tupla;
- o `v2` identifica o domínio local de envelope, não a versão da RPC nem do adaptador v2.

### 1.5. Vetores normativos

Os valores abaixo são literais independentes, gerados por implementação de referência UUIDv5.

| owner_id | local_id | note_version | client_id | envelope_id |
|---|---|---:|---|---|
| `11111111-1111-4111-8111-111111111111` | `nota-123` | 1 | `e3491028-35b6-5356-b55c-1a9d3882e01b` | `f02e27ff-8ad5-5b3c-a285-fd415497b40b` |
| `11111111-1111-4111-8111-111111111111` | `nota-123` | 2 | `d3069e04-2783-564a-832c-766016139292` | `6bfef997-3cb2-5162-b95a-431bff45a403` |
| `22222222-2222-4222-8222-222222222222` | `aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa` | 1 | `38c8c039-6be0-5a72-96e5-8cf4679464ab` | `e3db0728-3619-5d7f-936d-cea1a2ca0428` |
| `22222222-2222-4222-8222-222222222222` | `aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa` | 2 | `fbbf63cf-767e-503c-b461-7dceaccae02b` | `efccc37f-db74-51ef-a559-a1b4314d582a` |

### 1.6. Compatibilidade v2 × v3

- Novos registros usam o contrato v3 acima.
- Registros históricos do adaptador `fiscal-nota-v2` podem ter `client_id` diferente:
  - `local_id` já UUID podia ser usado como `client_id` cru;
  - `local_id` não UUID podia usar `uuidV5("fiscal-trader:note:<local_id>")`.
- **Um `client_id` já persistido deve ser preservado.** Não recalcular automaticamente um identificador histórico com a fórmula v3.
- A reconciliação de um registro legado deve usar o `client_id` armazenado e o contrato da versão correspondente.
- Uma mesma nota não deve ser transmitida por ambos os caminhos v2 e v3, inclusive em retry sequencial.
- Registro sem metadados de versão deve ser reconciliado como legado, nunca promovido silenciosamente a v3.
- O caso histórico de `local_id` UUID usado como `client_id` cru é coberto por `tests/fiscal_nota_v2.test.js` e não deve ser recalculado.

### 1.7. Preservação da identidade histórica

A função pública é:

```text
resolverClientId(entrada)
```

Campos de entrada:

| Campo | Obrigatório | Uso |
|---|---|---|
| `client_id` | não | Identidade já persistida. Quando presente e não nulo, tem precedência absoluta. |
| `esquema_identidade` | somente sem `client_id` | Esquema explícito para gerar uma identidade nova. |
| `owner_id` | somente no esquema v3 | Componente da fórmula v3. |
| `local_id` | conforme o esquema | Identificador local persistido. |
| `note_version` | somente no esquema v3 | Componente da fórmula v3. |
| `schema_version` | não | Nunca é consultado para escolher a fórmula. |

Regras normativas:

1. Se `client_id` existir e não for `undefined` ou `null`, ele é validado como UUID canônico minúsculo e devolvido **exatamente** como está.
2. Não há recálculo, normalização de caixa, trim, substituição por fórmula ou fallback quando o identificador persistido é inválido.
3. `schema_version` não determina a fórmula de identidade. Um registro com `schema_version` 1, 2, 3 ou desconhecido continua usando o `client_id` persistido.
4. Sem `client_id`, `esquema_identidade` é obrigatório. Esquema ausente, vazio, não textual ou desconhecido gera erro tipado.
5. Não existe promoção automática para v3. Um registro histórico sem identidade resolvida não recebe um `client_id` v3 por conveniência.
6. A função não verifica existência remota nem prova a proveniência do valor persistido. Ela só valida a forma do UUID e aplica a fórmula explicitamente escolhida.
7. A função lê apenas propriedades próprias de dados dos campos consultados. Getters/setters nesses campos — inclusive accessors com `get`/`set` indefinidos — e objetos com protótipo diferente de `Object.prototype` ou `null` são rejeitados com `ENTRADA_INVALIDA`, sem executar o acessor. A detecção usa `Object.hasOwn` sobre o descritor, para não confundir `data property` com `get`/`set` herdados de `Object.prototype`.

Esquemas permitidos:

| Esquema | Condição | Resultado |
|---|---|---|
| `fiscal-v3-client` | `owner_id`, `local_id` e `note_version` válidos | `uuidV5(namespaceDNS, "fiscal-trader:v3:client:<owner>:<local>:<version>")` |
| `fiscal-v2-local-uuid` | `local_id` é UUID canônico | O próprio `local_id`, sem alteração |
| `fiscal-v2-note-derived` | `local_id` válido e **não** UUID | `uuidV5(namespaceDNS, "fiscal-trader:note:<local_id>")` |

`fiscal-v2-note-derived` rejeita `local_id` UUID como `IDENTIDADE_AMBIGUA`, porque nesse caso o adaptador v2 usava o UUID cru. `fiscal-v2-local-uuid` rejeita `local_id` não UUID.

A fórmula v2 derivada usa apenas `local_id` e **não inclui `owner_id`**. Dois owners com o mesmo `local_id` podem produzir o mesmo `client_id` v2; qualquer índice, reconciliação ou deduplicação por `client_id` deve incluir o `owner_id` como escopo. A preservação de um `client_id` v2 persistido continua válida, mas a proveniência e o owner do registro precisam ser confirmados na integração.

Se um registro já persistido for reutilizado com `note_version` novo, o `client_id` antigo continua preservado. Uma correção legítima exige um novo registro/novo identificador; reutilizar o identificador antigo com conteúdo novo deve ser tratado como conflito, não como sobrescrita silenciosa.

Erros tipados da função:

- `ENTRADA_INVALIDA` — entrada não é objeto simples ou contém getter/setter;
- `ESQUEMA_IDENTIDADE_AUSENTE` — não há `client_id` nem esquema explícito;
- `ESQUEMA_IDENTIDADE_DESCONHECIDO` — esquema não reconhecido;
- `IDENTIDADE_AMBIGUA` — combinação incompatível entre esquema e `local_id`;
- `UUID_INVALIDO` — `client_id` persistido, `local_id` UUID ou `owner_id` no esquema v3 inválido;
- `LOCAL_ID_INVALIDO` — `local_id` fora da regex;
- `VERSAO_INVALIDA` — `note_version` inválido no esquema v3.

Vetores de preservação:

```text
client_id v2 derivado de "n1" = a2afd89f-1ebe-5f23-9719-e8e4329e4478
client_id v3 (owner 111…, local "nota-123", versão 1) = e3491028-35b6-5356-b55c-1a9d3882e01b
```

Os vetores acima servem tanto para a preservação de um valor já persistido quanto para a geração explícita. Na preservação, o valor é devolvido sem recálculo, mesmo que `owner_id`, `local_id`, `note_version` ou `schema_version` mudem.

---

## 2. Perfil `fiscal-envelope-json-v1`

### 2.1. Fronteira confiável de entrada JSON

A API pública de envelope aceita **somente texto JSON**:

```text
canonicalJsonFromText(jsonText) -> texto canônico
hashEnvelope(jsonText) -> SHA-256 local do envelope
verifyEnvelopeHash(jsonText, expectedHash) -> boolean
```

Regras:

- `jsonText` precisa ser `string`. Qualquer outro tipo é rejeitado com `TIPO_INVALIDO` antes de qualquer inspeção de propriedades, protótipo, getter, `toJSON`, `then` ou traps de Proxy.
- O parse, a validação e a canonicalização ocorrem em uma única fronteira síncrona: validação do tipo, pré-verificação de tamanho, contagem exata de bytes UTF-8, `JSON.parse` sem reviver, validação da raiz e da árvore, contagem de nós/contêineres e canonicalização. O digest SHA-256, quando solicitado, ocorre depois, sobre o texto canônico já produzido.
- A árvore produzida por `JSON.parse` não é exposta, não é retornada e não é entregue a código externo antes da canonicalização.
- A árvore parseada é validada por descritores próprios, protótipos e tipos; ela não passa pelos brand checks do serializador legado nem executa `Symbol.toStringTag`.
- Não existe `await`, callback ou compartilhamento de referência entre o parse e a canonicalização que permita alterar a árvore intermediária.
- O parse não executa getters, setters, `toJSON`, `then` ou métodos da entrada: a entrada é texto, não objeto JavaScript.
- A fronteira não converte objetos JavaScript em JSON. **`JSON.stringify(objetoArbitrario)` não é validação e não é evidência de proveniência.**
- `Promise` com protótipo resetado não pode ser convertida silenciosamente em `{}` pela API de texto, porque a API a rejeita como não-string antes de qualquer inspeção.

Proveniência permitida:

1. texto JSON obtido diretamente de uma fonte textual confiável, como o valor bruto de `localStorage` antes do `JSON.parse`; ou
2. texto produzido por um construtor futuro cuja entrada tenha sido validada por um contrato de domínio específico.

Não são evidência suficiente:

- `JSON.stringify(objetoQualquer)`;
- um objeto com protótipo aparentemente simples;
- uma árvore de objetos previamente fornecida por código externo;
- a afirmação de que o produtor “costuma usar JSON”.

A fronteira não consegue provar a origem do texto. A responsabilidade de fornecer texto proveniente de fonte confiável ou de construtor de domínio permanece do chamador; a API impede que objetos arbitrários entrem pela porta pública.

Raiz e domínio:

- a raiz deve ser um objeto JSON, não `null`, array, escalar ou string;
- o domínio de valores é o domínio JSON: objeto, array, string, número finito, booleano e `null`;
- `undefined`, `NaN`, `Infinity`, `BigInt`, funções, símbolos, datas, mapas, conjuntos, typed arrays, buffers, `WeakRef`, `FinalizationRegistry` e demais built-ins não são representáveis no perfil;
- números não finitos que surjam de um literal JSON (por exemplo `1e400`) são rejeitados com `NUMERO_INVALIDO`;
- `-0` é normalizado para `0`;
- strings com surrogate UTF-16 isolado são rejeitadas com `UNICODE_INVALIDO`;
- chaves com surrogate isolado também são rejeitadas.

Propriedades duplicadas:

- a regra normativa é a do `JSON.parse`: **a última ocorrência da chave prevalece**;
- a árvore parseada não preserva a primeira ocorrência nem a quantidade de duplicatas;
- essa regra é aceita para o perfil, mas o risco residual é registrado: um produtor que emita chaves duplicadas pode ter a primeira silenciosamente descartada;
- detectar duplicatas exigiria um parser próprio ou uma segunda passagem textual; isso não foi adicionado nesta etapa e não há dependência externa.

Chaves `__proto__`, `constructor` e `prototype`:

- `JSON.parse` cria propriedades próprias de dados; não altera `Object.prototype`;
- o canonicalizador as trata como chaves JSON normais;
- validações de domínio do envelope devem rejeitá-las quando o schema não as permitir;
- a fronteira não remove nem renomeia chaves.

Limitações da fronteira:

- `JSON.parse` é o parser do ambiente; assume-se o intrínseco íntegro. Um ambiente com `JSON.parse` substituído não é coberto.
- A API não distingue texto produzido por fonte confiável de texto produzido por um chamador malicioso. Ela impede a entrada de objetos arbitrários, não a mentira sobre a proveniência do texto.
- A árvore intermediária é local e síncrona, mas o texto de entrada permanece na memória do chamador; isso não é apagado pela API.

### 2.2. Limites de processamento

Limites normativos:

| Limite | Valor | Escopo |
|---|---:|---|
| Bytes UTF-8 da entrada | 4 MiB (4.194.304) | Texto JSON recebido, antes do parse |
| Bytes UTF-8 do canônico | 4 MiB (4.194.304) | Saída canônica do envelope; prefixo do hash não entra |
| Nós JSON | 64.000 | Cada valor JSON, incluindo a raiz |
| Contêineres JSON | 4.096 | Objetos e arrays, incluindo a raiz |
| Profundidade | 32 arestas | Raiz = 0; escalar no nível 32 é aceito; nível 33 é rejeitado |

Definição de nó:

- cada valor JSON conta como um nó: a raiz, cada escalar, cada objeto e cada array;
- chaves não são nós independentes; cada propriedade contribui pelo valor correspondente;
- índices de array não são nós independentes; cada elemento contribui pelo valor correspondente;
- chaves duplicadas colapsam antes da contagem, pois o `JSON.parse` mantém apenas a última;
- um objeto vazio e um array vazio contam cada um como um nó e um contêiner.

Ordem de validação:

1. rejeitar entrada não-string;
2. aplicar a pré-verificação `jsonText.length > 4 MiB` (todo code unit UTF-16 contribui com ao menos 1 byte UTF-8);
3. contar os bytes UTF-8 exatos e rejeitar acima de 4 MiB antes do parse;
4. executar `JSON.parse` sem reviver;
5. validar raiz objeto e domínio JSON;
6. contar profundidade, nós e contêineres; rejeitar o primeiro limite excedido antes de ordenar chaves;
7. canonicalizar;
8. verificar o limite de bytes do canônico;
9. calcular o hash, quando solicitado.

Dimensionamento sintético (sem dados financeiros reais):

| Estrutura | Nós | Contêineres | Profundidade | Bytes do canônico |
|---|---:|---:|---:|---:|
| Fixture v3 mínima | 72 | 14 | 4 | pequeno |
| 20 linhas | 414 | 32 | 4 | pequeno |
| 200 linhas | 3.834 | 212 | 4 | médio |
| 1.000 linhas | 19.034 | 1.012 | 4 | ~0,4 MiB |
| 1.000 linhas + 1.000 custos | 37.034 | 2.012 | 4 | 914.538 |
| 2.000 linhas + 1.000 custos | 56.034 | 3.012 | 4 | ~1,4 MiB |

O maior envelope sintético aceito pelo adaptador v3 (2.000 linhas e 1.000 componentes) fica em 56.034 nós e 3.012 contêineres. O adaptador v2 aceita até 2.000 linhas sem componentes, o que também fica abaixo dos limites (cerca de 38.020 nós e 2.005 contêineres). O limite de 64.000 nós oferece cerca de 14% de margem sobre o pior caso v3; o de 4.096 contêineres oferece cerca de 36%. Notas normais ficam muito abaixo desses valores.

Ressalva de CPU/tempo:

- o limite de nós/contêineres limita a quantidade de elementos processados, mas **não é um timeout** e não garante tempo máximo de CPU;
- a medição local do envelope máximo acima levou cerca de 0,14 s no Node 24.15;
- uma estrutura de 4.096 contêineres vazios leva cerca de 0,01 s no Node 24.15; a estrutura é aceita no limite, mas não há promessa de tempo;
- uma estrutura com 100 mil objetos vazios é rejeitada por `CONTEINERES_EXCEDIDOS` antes da ordenação, em cerca de 0,12 s;
- a contagem antecipada existe para rejeitar o excesso antes de ordenar grandes coleções, não para substituir um orçamento de tempo.

Erros de limite:

- `TAMANHO_EXCEDIDO` — entrada ou canônico acima de 4 MiB;
- `NOS_EXCEDIDOS` — acima de 64.000 nós;
- `CONTEINERES_EXCEDIDOS` — acima de 4.096 contêineres;
- `PROFUNDIDADE_EXCEDIDA` — acima de 32 arestas.

### 2.3. Domínio do serializador de valores

`canonicalJson(valor)` permanece como serializador de valores já em memória. Ele **não é a fronteira confiável** e não é usado pelo caminho de `hashEnvelope`.

Aceita:

- `null`;
- booleanos;
- strings Unicode válidas;
- números finitos;
- arrays simples e densos;
- objetos simples com protótipo `Object.prototype` ou `null`;
- propriedades próprias e enumeráveis.

Rejeita explicitamente:

- `undefined`;
- `NaN`, `Infinity`, `-Infinity`, `BigInt`;
- funções e símbolos;
- `Date`, `Map`, `Set`, `WeakMap`, `WeakSet`, `RegExp`, `Promise`, `Error` (com protótipo padrão ou marca detectável);
- typed arrays, `DataView`, `ArrayBuffer`, `SharedArrayBuffer`;
- `WeakRef`, `FinalizationRegistry` e demais built-ins de plataforma reconhecíveis;
- getters e setters;
- propriedades não enumeráveis;
- chaves simbólicas;
- arrays esparsos;
- propriedades extras em arrays;
- subclasses de `Array`;
- ciclos;
- surrogates UTF-16 isolados;
- profundidade acima de 32 arestas desde a raiz;
- `canonicalJson` acima de 4 MiB em UTF-8.

O serializador legado **pode aceitar**, como limitação, objetos de plataforma sem marca detectável após reset e instâncias de classes com protótipo resetado para `Object.prototype`. Esses casos não entram pela API pública de texto, que rejeita qualquer não-string antes de inspecionar. A lista de rejeições acima não deve ser lida como garantia de detecção universal no serializador de valores.

Built-ins com protótipo resetado são cobertos por brand checks de `ArrayBuffer`, `SharedArrayBuffer`, typed arrays/`DataView`, `Map`, `Set`, `WeakMap`, `WeakSet`, `WeakRef`, `FinalizationRegistry`, wrappers de `Symbol`/`BigInt`, `URL`, `URLSearchParams` e `AbortController`, quando disponíveis. `Date`, `RegExp`, `Error`, `Number`, `String` e `Boolean` são reconhecidos por slots internos mesmo após o reset.

**Limitação conhecida do serializador de valores:** `Promise` não possui brand check padrão sem efeitos colaterais; `then` altera a lista de reações. Uma `Promise` com protótipo resetado pode ser indistinguível de um objeto vazio nesse serializador legado. Isso não afeta a API pública de envelope, que rejeita qualquer não-string antes de inspecionar.

**Limitação conhecida:** objetos de plataforma cujo brand check depende da cadeia de protótipos (por exemplo `Headers` no Node/undici) e generators/iterators podem ser aceitos pelo serializador de valores após reset de protótipo. Eles não fazem parte do domínio JSON e não entram pela API de texto.

**Limitação conhecida:** um getter herdado de `Symbol.toStringTag` instalado em `Object.prototype` pode executar durante a introspeção do serializador de valores. O perfil assume intrínsecos não poluídos e valores em memória construídos localmente.

### 2.4. Serialização

- Chaves de objetos ordenadas por unidades UTF-16, sem `localeCompare`.
- Arrays preservam a ordem original.
- Números usam a representação determinística de `JSON.stringify`, finitos; sem arredondamento.
- `-0` é normalizado para `0`.
- Strings usam `JSON.stringify`; surrogates isolados são rejeitados antes.
- Nenhuma normalização Unicode (NFC/NFD não são equivalentes).
- UTF-8 é a codificação dos bytes do hash.
- Profundidade: raiz = 0; cada filho incrementa 1; nível 33 é rejeitado.
- Tamanho máximo: 4 MiB de texto de entrada e 4 MiB de `canonicalJson` em UTF-8; o prefixo do hash não entra nesses limites.
- Erros são `FiscalEnvelopeCanonicoError` com `codigo` e `campo`.

### 2.5. Hash

```text
hashEnvelope(jsonText) =
  SHA-256(UTF-8("fiscal-envelope-v1\n" + canonicalJsonFromText(jsonText)))
```

- `hashEnvelope` aceita exclusivamente texto JSON. Objetos, arrays, `Promise`, `ArrayBuffer`, `WeakRef`, `Proxy` e qualquer não-string são rejeitados com `TIPO_INVALIDO`.
- Texto sintaticamente inválido gera `JSON_INVALIDO`; raiz não objeto gera `RAIZ_INVALIDA`; excesso de bytes/nós/contêineres/profundidade gera o erro específico.
- `verifyEnvelopeHash(jsonText, expectedHash)` recalcula pela mesma fronteira e retorna `true`/`false`. A precedência de erro é: tipo de `jsonText` (`TIPO_INVALIDO`), formato de `expectedHash` (`HASH_INVALIDO`) e só então conteúdo/parse do JSON.
- `sha256Hex(valor)` é um utilitário legado sobre valores em memória, **sem** o prefixo; não é o hash de envelope e não é fronteira confiável.
- `sha256Texto(texto)` hasheia texto UTF-8 bruto; é utilitário local.
- Web Crypto SHA-256 é obrigatório; não existe fallback não criptográfico.
- O hash local oficial do envelope é `hashEnvelope`; ele nunca recebe um objeto JavaScript.

### 2.6. Separação dos hashes

O hash local é exclusivamente de integridade e imutabilidade do envelope. Ele **não** substitui nem é equivalente a:

- `content_sha256`;
- `components_sha256`;
- `components_payload_sha256`.

Esses três hashes são oficiais, produzidos e validados pelo PostgreSQL. O hash local cobre todos os argumentos da RPC; o `content_sha256` cobre apenas `p_content`; os hashes de componentes cobrem o estado/payload dos componentes.

`source_local_sha256`, quando implementado pelo sidecar, deverá ser um perfil separado e não poderá reutilizar `hashEnvelope` como se fosse o hash da nota local.

### 2.7. Compatibilidade com o `envelope_sha256` histórico

O `fiscal-remoto.js` v1 grava `envelope_sha256` usando `stringifyCanonico` sem prefixo e com regras diferentes (por exemplo, `undefined` omitido no objeto, `undefined` em array convertido em `null`). Esse é um hash **legado**, não o perfil `fiscal-envelope-json-v1`.

Para JSON limpo, sem `undefined`, getters, buracos ou propriedades não enumeráveis, `sha256Hex` pode coincidir numericamente com o `envelope_sha256` legado, pois ambos aplicam SHA-256 ao texto sem prefixo. Essa coincidência não é equivalência de perfil: `sha256Hex` **não** é o hash v1 legado nem o hash do envelope e não deve ser usado para validar registros v1.

Regras:

- não comparar `envelope_sha256` v1 com `hashEnvelope` do perfil `fiscal-envelope-json-v1`;
- ao migrar um registro v1, preservar o hash legado e o envelope originais para auditoria;
- a validação de um envelope v1 deve usar a regra v1 ou ser refeita apenas após uma migração explícita;
- novos envelopes usam `fiscal-envelope-json-v1` e `hashEnvelope`;
- o novo hash deve ser persistido com o nome do perfil, para não ser confundido com o hash legado.

### 2.8. Raiz de `hashEnvelope`

`canonicalJsonFromText` exige um objeto JSON na raiz. `hashEnvelope("null")`, `hashEnvelope("[]")`, escalares textuais e arrays são rejeitados com `RAIZ_INVALIDA`. `hashEnvelope(null)`, `hashEnvelope(42)` e qualquer outro valor não-string são rejeitados com `TIPO_INVALIDO`. A validação dos campos obrigatórios do envelope continua sendo responsabilidade do adaptador/sidecar.

### 2.9. Vetores de conformidade

Vetor principal:

```text
entrada (texto): {"b":1,"aa":2,"n":-0,"s":"á","arr":[1,2],"z":null}
canonicalJsonFromText: {"aa":2,"arr":[1,2],"b":1,"n":0,"s":"á","z":null}
bytes UTF-8:     7b226161223a322c22617272223a5b312c325d2c2262223a312c226e223a302c2273223a22c3a1222c227a223a6e756c6c7d
sha256Hex:       2502d49653e3c452aa766fb5ed53e788d1db858d2cd13afd2db55b4f8109d5e7
hashEnvelope:    d636e360c48680d6bf95dd1bedc019834a417681053205cb0981202724c6b15f
```

Outros vetores do serializador de valores (`canonicalJson`, não é fronteira):

- `{}` → `{}`
- `[]` → `[]`
- `null` → `null`
- `-0` → `0`
- `{e:1e21,n:10.5,small:1e-7}` → `{"e":1e+21,"n":10.5,"small":1e-7}`
- `{a:"linha\ncom\tcontrole",b:-0.5}` → `{"a":"linha\\ncom\\tcontrole","b":-0.5}`
- chaves `"\uE000"` e `"\u{10000}"` ordenadas por code units UTF-16.
- `sha256Texto("abc")` → `ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad`

Vetores da fronteira textual:

- `'{"a":1,"a":2}'` → `'{"a":2}'` (última ocorrência prevalece)
- `'{"__proto__":{"x":1},"constructor":2}'` → `'{"__proto__":{"x":1},"constructor":2}'` sem alterar `Object.prototype`
- `'{"a":-0}'` → `'{"a":0}'`
- `'{"a":"\\ud800"}'` → `UNICODE_INVALIDO`
- `'{"a":1e400}'` → `NUMERO_INVALIDO`
- `canonicalJsonFromText("[]")` → `RAIZ_INVALIDA`
- `hashEnvelope("null")` → `RAIZ_INVALIDA`
- `hashEnvelope({})` → `TIPO_INVALIDO`

Os valores esperados devem permanecer como literais independentes nos testes; não podem ser recalculados pela própria implementação sob teste.

---

## 3. Conformidade e versionamento

- O perfil é `fiscal-envelope-json-v1`; mudanças de serialização, domínio, limites ou prefixo exigem nova versão explícita.
- O perfil não pode ser alterado silenciosamente depois de usado por envelopes persistidos.
- Todo envelope persistido deve registrar o perfil e o hash local, com nome distinto do `envelope_sha256` legado.
- A verificação deve recalcular o hash; um hash armazenado não é prova por si só.
- Node e navegador devem produzir o mesmo `canonicalJsonFromText` e o mesmo hash para os vetores normativos.
- A integração com o sidecar v2 deve validar o schema do envelope antes de aplicar o hash local e deve passar texto JSON à fronteira, nunca um objeto arbitrário.
- A identidade histórica é resolvida por `resolverClientId` antes de qualquer geração nova; a ausência de `client_id` não autoriza promoção automática a v3.

---

## 4. Limitações de implementação

- `owner_id` é validado como UUID canônico textual, sem checar versão/variante nem rejeitar o UUID nulo; isso mantém paridade com o adaptador v3. A autenticação remota é a autoridade sobre o owner.
- Objetos de outro realm são rejeitados pela identidade de protótipo no serializador de valores; a fronteira de integração deve fornecer texto JSON.
- Proxies funcionais não são detectáveis de forma portátil no serializador de valores; a API pública de texto os rejeita como não-string sem inspecioná-los.
- Instâncias de classes com protótipo resetado para `Object.prototype` podem ser indistinguíveis de objetos simples no serializador de valores; a API pública de texto as rejeita como não-string.
- `Promise` com protótipo resetado permanece uma limitação do serializador de valores; não há brand check padrão sem efeitos colaterais. A API pública de envelope não aceita objetos, então a Promise não entra pela fronteira confiável.
- `Headers` no Node/undici, `Intl.*`, `WebAssembly.*`, `Request`, `Response`, `FormData` e generators/iterators não têm brand check portátil após reset no serializador de valores; a API pública de texto só aceita string.
- O limite de 4 MiB mede o texto de entrada e o `canonicalJson` em UTF-8; não mede tempo de CPU. O limite de nós/contêineres limita a quantidade de elementos, mas não é um timeout. Medição local do envelope máximo sintético (56.034 nós): ~0,14 s no Node 24.15; 4.096 contêineres vazios: ~0,01 s; 100 mil objetos vazios: rejeição por contêineres em ~0,12 s.
- A introspeção do serializador de valores usa `Object.prototype.toString` para reconhecer alguns built-ins; um `Symbol.toStringTag` herdado e malicioso pode executar código. Assume-se ambiente com intrínsecos íntegros. A árvore de `JSON.parse` não passa por esses brand checks: o caminho textual valida descritores próprios, protótipos e tipos e canonicaliza sem `Object.prototype.toString`; a proteção contra objetos arbitrários vem da entrada ser texto e da árvore não ser exposta.
- Proxy revogado gera `ESTRUTURA_INVALIDA` no serializador de valores; na API pública de texto, o Proxy é um não-string e gera `TIPO_INVALIDO` sem ser inspecionado.
- `resolverClientId` rejeita Proxy revogado e traps que lançam com `ENTRADA_INVALIDA`, mas um Proxy funcional com traps consistentes pode se comportar como objeto simples e fornecer propriedades próprias; não há detector universal. A integração deve fornecer registros de domínio confiáveis.
- O UMD expõe os módulos em `globalThis` também em CommonJS, seguindo o padrão dos demais módulos do projeto.
- O limite de 4 MiB aplica-se ao texto de entrada e ao canônico, não ao prefixo de domínio; a contagem/ordenação ocorre depois da validação de nós e antes da verificação final de bytes do canônico.
- A comparação de hash não é constant-time; o hash é público e não é usado como segredo.
- A regra de propriedades duplicadas é a do `JSON.parse` (última prevalece). Não há detecção de duplicatas nesta etapa; o risco residual está registrado.
- O `JSON.parse` ocorre antes da contagem de nós; o limite de 4 MiB limita a entrada, mas não o pico de memória do parser. A contagem rejeita a árvore em seguida, sem ordená-la, mas a alocação inicial já aconteceu.
- A fronteira não prova a proveniência do texto. Um chamador pode produzir texto com `JSON.stringify` de um objeto arbitrário; a API não tem como distinguir. A proibição é normativa e deve ser aplicada no chamador e na revisão de integração.

## 5. Referências

- RFC 4122 — UUIDv5.
- A2.57.6.2 — identidade determinística e sidecar v2.
- A2.57.6.4 — política de retry, ausência e idempotência.
- A2.57.6.7 — pareceres finais e achados A-M1/B-M1/B-M2.
- A2.57.6.8 — contrato de identidade e canonicalização, ressalvas de Promise e limite de CPU.
- A2.57.6.9 — fronteira textual, limites de nós/contêineres e preservação histórica de `client_id`.

## 6. Uso atual no frontend — A2.57.6.18

Os módulos fiscal-identidade.js e fiscal-envelope-canonico.js são carregados por site-fiscal/index.html antes dos módulos de envelope/journal/núcleo do Sidecar V2. O adaptador FiscalNotaV3 é carregado antes deles, respeitando a dependência de validação do payload.

O teste tests/fiscal_sidecar_v2_browser.test.js verifica a ordem dos scripts, a exposição dos globals, o adaptador V3 e a criação/registro de envelope sintético num backend em memória. A identidade local_id usada no Sidecar precisa coincidir exatamente com a identidade local da nota que originou o payload.

A identidade/canonicalização é utilizada no registro local explícito após a pré-visualização. O formulário só chama prepararEnvelope() e registrarEnvelope() quando origem_dados === manual, a nota passa pelo FiscalNotaV3 e a prévia/catálogos permanecem válidos. O local_id usado no Sidecar é exatamente nota.id, note_version raiz é 1 e esquema_identidade é fiscal-v3-client.

A proveniência é preservada na nota local e no backup: manual para formulário manual e pdf_import para dados populados pelo importador PDF. Ausência desse campo em notas históricas não é convertida em origem manual. O contrato V3 continua bloqueando futuros e PDF sem document_imports/source_import_id. A confirmação explícita de IRRF vazio converte o campo em 0,00 apenas na cópia adaptada para o payload V3, com status presente e tratamento separado; o objeto local e source_json mantêm o texto original vazio. O registro local termina em pending; não constitui chamada à RPC create_note_v3, não prova persistência no Supabase e não habilita synced ou transmissão. O smoke test com IndexedDB real ainda está pendente.