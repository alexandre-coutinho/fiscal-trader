# RPC `fiscal.create_note` — fase 3

- **Data:** 04/12/2026
- **Autor:** Módulo Fiscal — Robô Trader Sinais
- **Natureza:** a versão v1 foi testada e **aplicada** no Supabase em 04/12/2026, sem chamada com dados reais. A versão v2 foi **aplicada pela Migration 08 em 09/12/2026 (A2.19R)**, com verificações estruturais aprovadas; a integração do frontend com a RPC permanece etapa separada e não concluída.
- **Base:** Migration 06 rev2, Migration 07 e Migration 08 aplicadas e verificadas (`nvdijjpgbuzacnnjqxbo`, PostgreSQL 17.12); ledger 01-11 (09/10 confirmadas na A2.57.4; 11 aplicada na A2.57.5.3; 12 local, não aplicada).
- **SQL aplicado (v1):** `fiscal/supabase/migrations/20261204170000_fiscal_07_create_note.sql` (313 linhas, SHA-256 `25c6635ba6d5d00ac36f7bd4de651c17026c0a38c3b7c873614cac73c8444a49`)
- **SQL aplicado (v2):** `fiscal/supabase/migrations/20261207180000_fiscal_08_client_line_id.sql` (SHA-256 `94543f919517e28c83d753e5663f40742525311de3bacf5a9059726cb01afd19`, LF; hash CRLF histórico `e600ae2c3b2dd4dd31c4645db40f1e0c1bebb54c71f054ff65eb80c18218e19c`), **aplicado em 09/12/2026 (A2.19R)**.
- **Revisão independente:** Reviewer — Robô Trader Sinais, **APROVADA** para v1 em 04/12/2026 (§9); a v2 foi o candidato local da A2.13, aplicado na A2.19R.

---

## 0.1 Estado atual (A2.19R) e contrato v1/v2

O projeto remoto está na **v2**: as Migrations 07 e 08 estão aplicadas e o ledger
tem **01-11** (09/10 confirmadas por leitura read-only na A2.57.4; a 11 foi aplicada na A2.57.5.3). A v2 foi aplicada em 09/12/2026 (A2.19R), após o dry-run aprovado na
A2.18; `trades.client_line_id`, o índice `trades_owner_client_line_uq` e as funções
novas da 08 existem no remoto. A integração do frontend com a RPC continua etapa
separada e não concluída.

A foto A2.13 registrou o estado anterior (v1, ledger 01–07, 08 ausente); ela
permanece histórica.

> **Pendência histórica A2.13 (superada pela A2.18/A2.19R):** o dry-run remoto do
> runner não foi executado porque `fiscal/.env.local` não existia e
> `SUPABASE_DB_URL` não estava configurada. A tentativa única falhou antes de
> qualquer conexão; nenhum contorno foi tentado.

| Aspecto | v1 (`fiscal-nota-v1`) | v2 (`fiscal-nota-v2`) |
|---|---|---|
| Estado | aplicada pela Migration 07 | aplicada pela Migration 08 em 09/12/2026 (A2.19R) |
| `client_line_id` na linha | ausente no conteúdo | obrigatório, UUID minúsculo e único no conteúdo |
| UUID da linha em `trades` | gerado pelo banco com `gen_random_uuid()` | enviado pelo cliente e gravado em `trades.client_line_id` |
| Unicidade | não usa o índice novo | `trades_owner_client_line_uq` único por `owner_id` |
| Hash de conteúdo | histórico: `fiscal.sha256_text(content::text)` | canônico: `fiscal.note_content_hash(content)` |
| Normalização numérica | não normaliza representação | `canonical_jsonb` normaliza apenas escala (`10`, `10.0`, `10.00` → `10`) |
| Replay | `p_client_id` + conteúdo + origem; fallback pelo hash armazenado | mesma regra, usando o hash canônico; fallback compatível para hashes v1 |
| `line_ids` | ausente na v1 aplicada (07); após a 08, UUIDs gerados para payloads v1 | `client_line_id` enviados pelo cliente |
| Correção P2.3 | identidade fiscal sem schema/client_line_id | mesma regra; UUIDs novos na nova versão |

### 0.1.1 `line_ids`

Após a Migration 08, o retorno contém `line_ids` além de `line_count`. A v1
aplicada pela Migration 07 retorna apenas `line_count`; `line_ids` é contrato da
função v2. Quando a 08 estiver aplicada, payloads v1 também recebem `line_ids`
com UUIDs gerados pelo banco. A lista é ordenada por `line_number` crescente e
cada item tem exatamente:

```json
{"line_number": 1, "client_line_id": "uuid-da-linha", "trade_id": "uuid-do-trade"}
```

- `line_count` é igual ao tamanho de `line_ids`;
- `client_line_id` é o UUID enviado na v2 ou o UUID gerado pelo banco em payloads v1 processados pela 08;
- `trade_id` é o `fiscal.trades.id` correspondente;
- a ordem e os campos são parte do contrato consumido pelo cliente RPC.

A 08 adiciona `trades.client_line_id` nullable e **não faz backfill**. Se
existirem notas/trades v1 anteriores à 08, o replay delas pode retornar
`client_line_id: null` em `line_ids`; no estado remoto atual (`notes = 0`,
`trades = 0`) isso não ocorre.

### 0.1.2 UUIDs e nova versão

Na v1, cada linha recebe um UUID novo gerado no banco. Na v2, o cliente envia
`client_line_id` e o banco exige que ele bata com o conteúdo da nota. O índice é
global por `owner_id`: uma nova versão da nota **não reutiliza** os
`client_line_id` da versão anterior. Correções legítimas precisam gerar novos
UUIDs para as linhas.

### 0.1.3 Modalidade local `common` → `comum`

O modelo local da página usa `common`/`day_trade`. O banco aceita somente
`comum`/`day_trade`. A conversão `common` → `comum` é feita localmente por
`site-fiscal/fiscal-nota-v2.js` antes de montar `p_content`; o valor `common`
não é aceito pela allowlist do banco.

### 0.1.4 Hash histórico v1, hash canônico v2 e fallback

- **v1:** `content_sha256 = fiscal.sha256_text(content::text)`. O hash preserva a
  representação textual recebida, inclusive escala numérica.
- **v2:** `content_sha256 = fiscal.note_content_hash(content)`, que é
  `fiscal.sha256_text(fiscal.canonical_jsonb(content)::text)`. A canonização
  normaliza somente a escala de números; strings, arrays, schema,
  `client_line_id`, ticker e ordem das linhas permanecem significativos.
- **Fallback de compatibilidade:** no replay/deduplicação, se o hash armazenado
  divergir do hash calculado, o banco compara também o hash canônico do conteúdo
  já gravado. O hash antigo **não é reescrito**; a comparação serve apenas para
  reconhecer o mesmo conteúdo legado.
- **v1 não é recalculada:** notas v1 continuam usando o hash histórico; o
  fallback canônico existe para compatibilidade de leitura/replay.

### 0.1.5 Identidade de replay

A identidade de replay combina `owner_id`, `p_client_id`, conteúdo e
`p_supersedes_id`:

- mesmo `client_id`, mesmo conteúdo e mesma origem → `replayed` com o original;
- mesmo `client_id` com conteúdo ou origem diferente → conflito `P0001`;
- mesmo conteúdo com outro `client_id` e mesma origem → deduplicação por hash,
  retornando o original como `replayed`;
- mesmo conteúdo em outra origem (`supersedes_id` diferente) → conflito `P0001`;
- corrida de reenvio com `unique_violation` é reconsultada; se o conteúdo e a
  origem conferem, retorna o original; caso contrário, conflito.

### 0.1.6 Regra P2.3

Uma correção que altere apenas marcadores técnicos (`schema` e
`client_line_id` das linhas) é rejeitada com `22023`. A identidade fiscal:

- remove `schema` e `client_line_id` das linhas;
- normaliza o ticker por `upper(btrim(ticker))`;
- mantém os demais campos e a ordem das linhas significativos.

O banco também rejeita a correção se o hash canônico do conteúdo não mudou. A
nova versão precisa alterar a identidade fiscal e o conteúdo de forma efetiva.

---

## 0. Resultado

A RPC `fiscal.create_note(uuid, jsonb, uuid)` foi implementada como **`SECURITY INVOKER`** e testada em PostgreSQL 17.12 descartável. A v1 está aplicada; a v2 está aplicada pela Migration 08 (§0.1). Ela:

- exige `auth.uid()` e deriva `owner_id` **exclusivamente** do contexto autenticado;
- valida o conteúdo com a allowlist da Migration 06;
- grava nota + operações na mesma transação;
- calcula/confere `content_sha256` pelo banco;
- preserva versões anteriores por substituição;
- é idempotente por `client_id`/hash e trata conflitos sem duplicar;
- não usa `SECURITY DEFINER`.

**17 testes passaram** (T01–T17). O Reviewer aprovou a RPC e ela foi aplicada como migration `20261204170000`; o catálogo vazio não bloqueia o DDL, só a primeira escrita. Nenhuma nota real foi gravada, nenhum usuário Auth foi criado e a página não foi alterada.

---

## 1. Auditoria inicial e schema real

- Repositório: `main`, HEAD `74c2fe7`; alteração preexistente em `docs/PROPOSTA_SITE_FISCAL_RISCO.md` preservada.
- Migration 06 aplicada: checksum `f4dcae69…`; 6 versões no ledger.
- `fiscal.notes`, `fiscal.trades`, `fiscal.accounts`, `fiscal.instruments` e `fiscal.brokers` conferidos por leitura direta.
- **Achado importante:** os catálogos estão vazios no projeto real: `brokers = 0`, `accounts = 0`, `instruments = 0`, `notes = 0`, `trades = 0`.
- `trades.account_id` é `NOT NULL`; `trades.executed_at`, `side`, `quantity`, `price`, `gross_value` e `modality` também são obrigatórios.
- `notes.account_id` é opcional, mas a RPC exige conta para gravar as operações (§3.2).
- RLS de `notes`: só `SELECT`/`INSERT` para `authenticated`, sem `UPDATE`/`DELETE`; `trades`: `SELECT`/`INSERT`/`UPDATE`.
- `guard_note_insert` é a única função de nota `SECURITY DEFINER`; as demais são invoker.

Evidência: `01-schema-real.txt`.

---

## 2. Contrato da função

```sql
fiscal.create_note(
    p_client_id uuid,
    p_content jsonb,
    p_supersedes_id uuid default null
) returns jsonb
```

### 2.1 Parâmetros

| Parâmetro | Regra |
|---|---|
| `p_client_id` | UUID gerado no dispositivo; idempotência; não é `owner_id` |
| `p_content` | conteúdo `fiscal-nota-v1` (histórico) ou `fiscal-nota-v2` (v2 aplicada pela 08); header, summary e lines |
| `p_supersedes_id` | `NULL` na primeira versão; id da versão vigente na correção |

Não existe parâmetro `owner_id`. O dono é `auth.uid()`.

A v2 exige `client_line_id` em cada linha; o payload ilustrativo abaixo é v1.
Para v2, consulte §0.1 e o adaptador local `site-fiscal/fiscal-nota-v2.js`.

### 2.2 Payload ilustrativo

Exemplo com UUIDs e valores fictícios; a conta e os instrumentos precisam existir no catálogo.

```json
{
  "schema": "fiscal-nota-v1",
  "header": {
    "trade_date": "2026-12-03",
    "note_number": "000.000",
    "note_sheet": 1,
    "mode": "day_trade_futuros",
    "broker_id": "00000000-0000-0000-0000-000000000001",
    "account_id": "00000000-0000-0000-0000-000000000002"
  },
  "lines": [
    {
      "line_number": 1,
      "ticker": "WDO F27",
      "side": "compra",
      "direction": "D",
      "quantity": 1,
      "price": 5698.00,
      "gross_value": 10.00,
      "fees": 0.00,
      "irrf": 0.00,
      "modality": "day_trade"
    },
    {
      "line_number": 2,
      "ticker": "WIN F27",
      "side": "venda",
      "direction": "C",
      "quantity": 2,
      "price": 100.00,
      "gross_value": 200.00,
      "fees": 0.00,
      "irrf": 0.00,
      "modality": "day_trade"
    }
  ],
  "summary": {
    "gross_value": 184.00,
    "total_costs": 2.00,
    "total_net": 181.24,
    "irrf": 0.00,
    "irrf_day_trade": 0.00,
    "total_conference": 181.24
  }
}
```

### 2.3 Retorno

```json
{
  "status": "created",
  "replayed": false,
  "id": "uuid-da-nota",
  "client_id": "uuid-do-dispositivo",
  "version": 1,
  "note_status": "lancada",
  "supersedes_id": null,
  "content_sha256": "64-hex",
  "line_count": 2,
  "line_ids": [
    {"line_number": 1, "client_line_id": "uuid-da-linha-1", "trade_id": "uuid-do-trade-1"},
    {"line_number": 2, "client_line_id": "uuid-da-linha-2", "trade_id": "uuid-do-trade-2"}
  ],
  "created_at": "2026-12-04T17:00:00-03:00"
}
```

Em reenvio, `status = "replayed"`, `replayed = true` e `id` é o original.
`note_status` pode ser `substituida` se o conteúdo repetido for de uma versão
antiga. `line_ids` é sempre ordenado por `line_number`; em payloads v1
processados pela 08 os `client_line_id` são gerados pelo banco; na v2 são os
enviados no conteúdo. A v1 aplicada apenas pela 07 não retorna `line_ids`.

---

## 3. Regras de execução

### 3.1 Contexto e propriedade

1. `auth.uid()` nulo → `42501`.
2. `p_client_id` nulo → `22023`.
3. `p_content` nulo → `22023`.
4. Validação de conteúdo → `P0001` com mensagem da allowlist.
5. `owner_id` sempre `auth.uid()`.
6. Corretora/conta precisam existir para o dono; caso contrário `22023`.
7. `p_supersedes_id` de outro usuário ou inexistente → `42501`; versão não vigente → `22023`.
8. Instrumento do `ticker` precisa existir no catálogo; senão `P0002`.

### 3.2 Conta obrigatória

`notes.account_id` é opcional no schema, mas `trades.account_id` é `NOT NULL`. Para não inventar conta, a RPC exige `account_id` no header. A página deverá oferecer uma conta com **rótulo** (não número). Sem catálogo de corretora/conta, a RPC não grava.

### 3.3 Mapa para `trades`

| Campo da linha | Destino |
|---|---|
| `line_number` | `trades.line_number` |
| `ticker` | `trades.instrument_id` (lookup em `instruments`) |
| `side` | `trades.side` |
| `direction` | `trades.direction` (compra=D, venda=C; CHECK existente) |
| `quantity` | `trades.quantity` |
| `price` | `trades.price` |
| `gross_value` | `trades.gross_value` |
| `fees` | `trades.fees` |
| `irrf` | `trades.irrf` |
| `modality` | `trades.modality` |
| header `trade_date` | `trades.trade_date` e `executed_at` |
| `client_id` + `line_number` | `trades.execution_ref` (idempotência) |
| `client_line_id` (v2) | `trades.client_line_id`; na v1 o banco gera o UUID |
| — | `trades.note_id` = nota criada |

`executed_at` não existe na nota digitada. A RPC usa **00:00 de `trade_date` em America/Sao_Paulo** apenas para satisfazer `trades_executed_date`; a hora não é um dado da nota. Se a hora passar a importar, será um campo novo em migration futura.

### 3.4 Transação

1. `validate_note_content` e checagens de contexto.
2. Idempotência por `client_id` e por hash.
3. Checagem de corretora/conta.
4. `insert into fiscal.notes` (trigger calcula hash, valida e marca a anterior).
5. Loop das linhas: resolve instrumento e `insert into fiscal.trades`.
6. Commit: `notes_lines_complete` exige que toda linha do conteúdo exista em `trades`.
7. Qualquer erro desfaz nota, linhas e mudança de status da anterior.

### 3.5 Idempotência e conflitos

| Situação | Resultado |
|---|---|
| Mesmo `client_id`, mesmo conteúdo, mesma origem | `replayed`, retorna o original |
| Mesmo `client_id`, conteúdo diferente | `P0001` conflito; nada gravado |
| Mesmo conteúdo, `client_id` diferente, mesma origem | `replayed` (dedupe por hash) |
| Mesmo conteúdo, origem (`supersedes_id`) diferente | `P0001` conflito |
| Correção legítima (novo `client_id`, `supersedes_id` vigente) | nova versão; anterior `substituida` |
| Correção de versão já substituída | `22023` |
| Corrida de reenvio | `unique_violation` é tratado; retorna original se o hash confere, senão conflito |
| Hash v1 legado com representação numérica diferente | fallback compara `note_content_hash(content)` sem reescrever o hash armazenado |
| Correção só com schema/client_line_id (P2.3) | `22023`; nada gravado |
| Nova versão v2 reutiliza `client_line_id` anterior | conflito de unicidade; gerar novos UUIDs |
| Falha antes do commit | rollback integral; reenvio com o mesmo `client_id` recupera |

---

## 4. Segurança

- **`SECURITY INVOKER`:** a RLS de `notes`/`trades` vale para o chamador; não há bypass.
- **Sem `owner_id` no payload:** impossível falsificar o dono por parâmetro.
- **Sem `SECURITY DEFINER` novo:** a única definer de nota continua sendo `guard_note_insert` da Migration 06.
- **`search_path = ''`** e nomes qualificados.
- **Conteúdo:** allowlist da Migration 06; sem PII, sem campo livre, tipos/limites e sem aninhamento.
- **Hash:** calculado pelo banco; a RPC não aceita hash do cliente. v1 usa `fiscal.sha256_text`; v2 usa `fiscal.note_content_hash`/`canonical_jsonb`.
- **Auditoria:** `notes`/`trades` usam o `log_change()` existente, que redige `before/after` para `id`/`status`; nenhum valor fiscal no log.
- **Permissões:** `create_note` revogada de `public` e `anon`, concedida a `authenticated`. As funções puras `validate_note_content`, `note_number_field`, `sha256_text`, `canonical_jsonb`, `note_content_hash` e `note_fiscal_identity` recebem `EXECUTE` de `authenticated` porque a RPC invoker as chama; nenhuma acessa tabelas. A 08 mantém `guard_note_insert` como única `SECURITY DEFINER` de nota.
- **Sem SQL dinâmico**, sem `service_role`, sem credencial.

---

## 5. Testes (17 casos)

Ambiente: PostgreSQL 17.12 descartável, migrations 01–06 + RPC, claims simulados com `set_config` (não JWT do Auth), nenhum acesso ao banco real.

| # | Teste | Resultado |
|---|---|---|
| T01 | nota com duas operações | criada; 1 nota, 2 trades; `line_count=2` |
| T02 | reenvio mesmo `client_id`/conteúdo | `replayed`; 1 nota, 2 trades |
| T03 | mesmo conteúdo, `client_id` novo | `replayed`; sem duplicar |
| T04 | mesmo `client_id`, conteúdo diferente | conflito `P0001`; sem escrita |
| T05 | substituição legítima v1 → v2 | v2 criada, v1 `substituida`, conteúdo/hash de v1 intactos |
| T06 | B lê notas/trades de A | 0 e 0 |
| T07 | B substitui nota de A | `42501`; nada alterado |
| T08 | A substitui nota de B | `42501`; nota de B segue `lancada` |
| T09 | chamada sem autenticação | `42501` |
| T10 | B usa corretora/conta de A | `22023`; nada gravado |
| T11 | `account_id` ausente | `22023`; nada gravado |
| T12 | instrumento ausente | erro e rollback integral; nota não existe |
| T13 | chave de PII/desconhecida | recusada; nada gravado |
| T14 | hash e auditoria | hash v2 confere; `audit_log` sem conteúdo fiscal |
| T15 | privilégios | `anon` sem EXECUTE; `authenticated` com EXECUTE; `security_definer=false` |
| T16 | substituir versão já substituída | `22023`; nada gravado |
| T17 | reenvio após falha | cria a nota 955 e não duplica |

Log completo: `testes-locais.txt`; script: `testes/test_rpc.sql`. Todos passaram, sem erro inesperado.

---

## 6. Diff

| Item | Mudança |
|---|---|
| Função `fiscal.create_note(uuid, jsonb, uuid)` | nova, `SECURITY INVOKER`, `search_path=''` |
| `EXECUTE` em `validate_note_content`, `note_number_field`, `sha256_text` | concedido a `authenticated` (funções puras, sem tabelas) |
| `EXECUTE` de `create_note` | revogado de `public`/`anon`; concedido a `authenticated` |
| Tabelas, colunas, RLS, políticas, triggers | **nenhuma alteração** |
| Migrations 01–06 | **nenhuma alteração** |

O SQL foi copiado para `fiscal/supabase/migrations/20261204170000_fiscal_07_create_note.sql` e aplicado pelo runner, com o mesmo SHA-256 aprovado.

---

## 7. Limitações e pendências para o projeto real

1. **Catálogo vazio no projeto real.** `brokers`, `accounts` e `instruments` têm 0 linhas. Antes da primeira nota real, o backend/Coordinator precisa cadastrar a corretora, a conta (rótulo) e os instrumentos (WIN/WDO e ações). A RPC não cria catálogo: `instruments` é somente leitura para o operador e criar tickers a partir do payload seria um caminho não revisado.
2. **Conta obrigatória.** A página precisará selecionar uma conta; `trades.account_id` é `NOT NULL`.
3. **`executed_at` provisório.** A nota não tem hora; a RPC usa 00:00 local. Documentar antes de usar em posição/preço médio que dependa de ordem intraday.
4. **`compra = D` / `venda = C`** continua pendente de confirmação com uma nota real; não alterei a regra.
5. **Aritmética do resumo.** A RPC valida estrutura e igualdade resumo × colunas, não a soma das linhas. A página bloqueia a preparação quando a soma assinada das linhas diverge do valor dos negócios assinado ou quando valor dos negócios menos custos diverge de `total_net`. `total_conference` é conferência independente e não entra em nenhuma das duas igualdades.
6. **Aplicação v1.** Concluída em 04/12/2026: ledger `20261204170000`, checksum aprovado, função `SECURITY INVOKER` e grants conferidos. Nenhuma chamada com dados reais.
7. **Aplicação v2.** A Migration 08 foi aplicada em 09/12/2026 (A2.19R); o ledger remoto atual tem 01-11 (09/10 confirmadas na A2.57.4; 11 aplicada na A2.57.5.3). O dry-run da A2.18 foi aprovado e a aplicação executou 41 comandos, com commit da transação confirmado e verificações estruturais posteriores aprovadas. A tentativa da A2.13 permanece histórica.
8. **Página.** Não foi alterada; login, seleção de conta e fila são fase seguinte.

---

## 8. Evidências

- `00-git-inicial.txt` — branch, HEAD, status, hash da migration aplicada
- `01-schema-real.txt` — colunas, políticas, grants e catálogos vazios
- `03-permissoes.txt` — ACL da função e dos helpers
- `create_note.sql` — SQL aprovado/aplicado
- `testes-locais.txt` — saída dos 17 testes
- `testes/test_rpc.sql` — script reproduzível
- `SHA256SUMS` — hash do SQL
- `docs/fiscal/evidencias/rpc-create-note-aplicacao-04dez2026/` — aplicação, runner, verificação e Git final

---

## 9. Parecer do Reviewer (04/12/2026)

**Resultado: APROVADA.** A RPC pode ser aplicada pelo operador/Coordinator como DDL (`CREATE FUNCTION` + grants). O catálogo vazio não impede aplicar a função; impede apenas criar a primeira nota até corretora, conta e instrumentos serem cadastrados.

O Reviewer confirmou:

- **Grants dos helpers:** `validate_note_content`, `note_number_field` e `sha256_text` são imutáveis, não acessam tabelas, não são `SECURITY DEFINER` e têm `search_path=''`; o `EXECUTE` para `authenticated` é necessário à RPC invoker; `anon`/`public` seguem sem execução.
- **Conta e hora:** `account_id` obrigatório é consequência correta de `trades.account_id NOT NULL`; `executed_at` às 00:00 de `trade_date` em America/Sao_Paulo é placeholder documentado — antes de usar posição/preço médio intraday, precisa de fonte de hora.
- **Conflitos:** o tratamento de `unique_violation` reconsulta por `client_id` e por hash, devolve `replayed` quando hash + `supersedes_id` conferem e `P0001` caso contrário; o rollback do bloco desfaz o INSERT da nota, sem duplicar.
- **Testes:** nenhum dos 17 sobrealega; T15 prova `anon` sem EXECUTE e `definer=false`, T14 prova auditoria redigida, T12 prova rollback integral, T05–T08 provam versionamento e isolamento.

Observações não bloqueantes, já declaradas: `executed_at` provisório; a página precisará exigir login e conta (fase 4); `compra = D`/`venda = C` continua pendente de confirmação com uma nota real.

A v1 foi aplicada em 04/12/2026. A v2 foi aplicada pela Migration 08 em 09/12/2026 (A2.19R) e está no ledger remoto (01-11; 09/10 confirmadas na A2.57.4; 11 aplicada na A2.57.5.3); a integração do frontend com a RPC permanece etapa separada e não concluída.

---

## 10. Aplicação da v1 no projeto de homologação (04/12/2026)

- **Pré-aplicação:** projeto respondeu `401` na API e conectou em PostgreSQL 17.12; ledger com 6 migrations; `fiscal.create_note` **não existia**; `notes`, `trades`, `brokers`, `accounts` e `instruments` com 0 linhas.
- **Hash aprovado = aplicado:** `25c6635ba6d5d00ac36f7bd4de651c17026c0a38c3b7c873614cac73c8444a49`.
- **Migration:** `20261204170000_fiscal_07_create_note.sql`, 8 comandos; runner ignorou as 6 anteriores e registrou a 07.
- **Verificação:** assinatura `fiscal.create_note(p_client_id uuid, p_content jsonb, p_supersedes_id uuid)` retornando `jsonb`; `SECURITY INVOKER` (`prosecdef=false`); `search_path=''`; ACL `postgres`/`authenticated`, sem `anon`/`public`; helpers puros com `EXECUTE` para `authenticated` e sem `anon`; nenhum `SECURITY DEFINER` novo; 22 tabelas, 50 políticas, 28 triggers, 16 funções.
- **Dados:** `notes` 0, `trades` 0, catálogos 0, `tax_rules` 0, `audit_log` 2 (inalterado). A RPC não foi chamada.
- **Git:** nova migration não rastreada; alteração preexistente preservada; sem commit, push ou deploy.
- **Relatório completo:** `docs/fiscal/evidencias/rpc-create-note-aplicacao-04dez2026/06-relatorio-aplicacao.md`.

> **Nota histórica A2.13 (superada pela A2.19R):** o estado remoto permanecia em v1, com 01–07 no ledger; a Migration 08 (v2) era candidata local. Consulte §0.1 e `docs/fiscal/BANCO.md` para o estado atual.

---

## 11. Preparação local dos catálogos (A2.28)

A A2.28 adicionou suporte local para localizar e cadastrar corretoras/contas do usuário autenticado e preparou o procedimento administrativo dos instrumentos. **Nenhuma operação remota foi executada nesta etapa.**

**Ponte em `site-fiscal/auth.js`**

- `listBrokers()` retorna somente `id` e `name`.
- `createBroker({ name })` envia somente `name`; `owner_id` não é aceito do frontend.
- `listAccounts({ broker_id })` retorna somente `id`, `broker_id` e `label`.
- `createAccount({ broker_id, label })` confirma antes que a corretora pertence ao usuário autenticado e envia somente `broker_id` e `label`.
- `listInstruments()` é somente leitura e retorna `id`, `ticker`, `asset_category` e `expiry_date`.
- Todas as operações usam a sessão autenticada existente, validam `expectedUserId`, invalidam a geração em caso de logout/troca de usuário e não retornam tokens nem expõem o cliente Supabase.
- Não há método de exclusão nem de escrita em `instruments`.

**Módulo `site-fiscal/fiscal-catalogs.js`**

Fluxo de localizar/criar com idempotência:

1. listar e localizar pelo nome exato (corretora) ou por `broker_id` + rótulo exato (conta);
2. reutilizar o UUID quando existir exatamente um registro;
3. cadastrar somente após ação explícita quando ausente;
4. em `23505`, consultar novamente e reutilizar o registro correspondente;
5. interromper em ambiguidade, divergência ou conflito.

A interface apenas monta os botões; **não faz chamadas ao carregar a página**. Os rótulos previstos são `Clear` (corretora) e `Clear` (conta), sem o número completo da conta.

**Instrumentos**

O script `fiscal/supabase/admin/seed_instruments_nota_951287.sql` prepara exatamente:

| Ticker | Categoria | Vencimento |
|---|---|---|
| `WDO F27` | `futuro_dolar` | `2027-01-04` |
| `WIN Z26` | `futuro_indice` | `2026-12-16` |

O script valida as categorias de referência, usa `on conflict (ticker) do nothing`, aborta a transação inteira em divergência e **ainda não foi executado**. Ele está fora de `fiscal/supabase/migrations/` e não cria a Migration 09.

**Pendências**

- executar o seed administrativo em etapa autorizada;
- cadastrar corretora e conta remotamente em etapa autorizada;
- integrar a seleção de conta e a transmissão da nota `951.287` à RPC, também em etapa autorizada.

A nota `951.287` permanece intacta e não transmitida; a integração do frontend com a RPC continua não concluída.

---

## 12. Preparação e pré-visualização local da nota 951.287 (A2.32)

A A2.32 adiciona à interface Fiscal uma seção de **pré-visualização** do envelope `fiscal-nota-v2`. A preparação da prévia não transmite a nota nem executa `create_note`, e não grava no Supabase. A resolução de corretora, conta e instrumentos realiza exclusivamente consultas remotas de leitura (REST/PostgREST), mediante clique explícito do operador; os testes usam mocks e não acessam a rede real.

**Conversão de modalidade**

- A nota `951.287` guarda `tipo: "DAY TRADE"` e não possui `modalidade` por linha.
- Na preparação, uma cópia da nota converte `tipo: "DAY TRADE"` em `modalidade: "day_trade"` apenas no payload remoto.
- O backup e o objeto local original não são alterados; modalidades explícitas `common`/`day_trade` são preservadas.

**IRRF vazio**

- O contrato real (`fiscal.validate_note_content`, Migration 08) exige `summary.irrf` numérico e `>= 0`; a coluna `fiscal.notes.irrf` é `numeric not null default 0`. Não existe representação de ausência nesse campo.
- A nota `951.287` tem `resumo.r.irrf` vazio. A preparação **não** converte a ausência em zero por omissão: o adaptador exige a opção explícita `irrf_vazio_como_zero` e a interface exige uma confirmação marcada pelo operador.
- Com a confirmação, o envelope envia `summary.irrf: 0.00`. Sem ela, a preparação é bloqueada com `IRRF_VAZIO_CONFIRMACAO`.
- O IRRF por linha não existe no modelo local; o adaptador envia `0` porque o contrato exige o campo. O IRRF relevante da nota é o do resumo.

**Saldo e conferência**

- `summary.total_net` é o único saldo da nota (`-18.76` na `951.287`).
- `summary.total_conference` é apenas conferência e conserva o próprio marcador D/C (`+13.50` na `951.287`); não participa do cálculo do saldo.

**Testes**

- `tests/fiscal_nota_preparacao.test.js` cobre IDs, modalidade, IRRF, totais, catálogos, envelope divergente e ausência de transmissão ou de escrita remota; as consultas de leitura são mockadas.
- `tests/fiscal_a2_32_interface.test.js` cobre o fluxo da interface, a exigência de confirmação do IRRF, a exibição integral do envelope, a invalidação da prévia e a continuidade do salvamento local.
- O arquivo de backup `fiscal-backup-2026-12-09.json` não é lido nem alterado pelos testes; a fixture `tests/fixtures/nota-951287.js` é uma cópia de teste.

---

## 13. Correções locais A2.34

A A2.34 corrigiu o caminho real de migração/importação e a invalidação da prévia, sem transmitir a nota `951.287` e sem operação remota.

**IDs das linhas**

- `migrarLinhasFiscais()` não usa mais `crypto.randomUUID()`. Linhas antigas sem `id` recebem o UUIDv5 derivado de `fiscal-trader:note:<notaUuid>:line-number:<n>`, a mesma regra do adaptador.
- A derivação é idempotente e usa a função `uuidV5` do próprio `fiscal-nota-v2.js`.
- A recuperação de IDs aleatórios já persistidos é restrita à nota `951.287`: exige UUID, número, data, modalidade, totais e correspondência integral das quatro linhas com a origem conhecida, além de todos os IDs terem o formato produzido pela migração antiga. Notas ou linhas divergentes preservam os IDs existentes.
- A recuperação só é executada quando a página carrega ou importa os dados; nesta etapa nenhum `localStorage` real foi alterado.

**Invalidação da prévia**

- Alterar corretora ou conta, desmarcar a confirmação de IRRF, trocar a nota ou resolver os catálogos novamente limpa envelope, conferência, avisos e o resultado copiável.
- A preparação confere se os catálogos resolvidos ainda correspondem à nota, à corretora e à conta selecionadas.
- Respostas assíncronas de resolução iniciadas antes de uma alteração são descartadas por geração e por contexto.

**Aritmética bloqueante**

- A preparação bloqueia quando a soma assinada das linhas difere do valor dos negócios assinado (respeitando D/C).
- A preparação bloqueia quando valor dos negócios menos custos difere de `total_net`.
- `total_conference` continua independente, com o próprio marcador D/C, e não participa do saldo.
- A comparação é feita em centavos inteiros; diferença de um centavo bloqueia.

---

## 14. RPC v3 - candidata local A2.46/A2.48/A2.50/A2.52

A Migration 09 criou `fiscal.create_note_v3`; a Migration 10 substituiu a implementação para endurecer idempotência e integridade. A A2.52 corrigiu a hierarquia de custos e a integridade de `components_sha256`. A v2 permanece intacta e `SECURITY INVOKER`.

A2.48 corrigiu o backfill de `note_lineage_id` da Migration 09: a nota raiz recebe o próprio id e cada substituta herda o id da raiz da cadeia. A A2.50 estendeu a regra a todos os caminhos: v1/v2, v3 e INSERT direto. Nota raiz com `note_lineage_id` não nulo é rejeitada; correção herda a raiz da anterior; cabeçalho e coluna precisam coincidir; `note_lineage_id` é `NOT NULL` e uma raiz não pode reutilizar a linhagem de outra. A v2 também deixou de criar uma linhagem nova em correções.

Na v3, a linhagem do cabeçalho deve ser nula para criação de raiz; a coluna recebe o `id` gerado. Em correção, o cabeçalho pode ser nulo ou igual à raiz da cadeia. O replay idêntico é resolvido pelo `client_id` e pelo hash de conteúdo/componentes antes das validações de criação nova.

Assinatura:

```sql
fiscal.create_note_v3(
  p_client_id uuid,
  p_content jsonb,
  p_costs jsonb default '[]',
  p_irrf jsonb default '[]',
  p_irrf_groups jsonb default '[]',
  p_documents jsonb default '[]',
  p_position_groups jsonb default '[]',
  p_custody_transfers jsonb default '[]',
  p_supersedes_id uuid default null,
  p_correction_reason text default null,
  p_allocations jsonb default '[]'
) returns jsonb
```

A v3 passa a ser `SECURITY DEFINER` a partir da A2.52, com `search_path=''`.
Ela exige `auth.uid()` não nulo, deriva `owner_id` exclusivamente dele e
confere corretora, conta, importação, documento, nota anterior e vínculos de
componentes antes de gravar. A v2 continua `SECURITY INVOKER`; os grants de
`notes`/`trades` necessários à v2 foram preservados.

A Migration 10 adiciona:

- `components_sha256` calculado sobre o **estado persistido** de custos, IRRF,
  grupos, documentos, grupos de posição, transferências e rateios;
- `components_payload_sha256`, fingerprint do payload bruto usado apenas para
  replay idempotente;
- triggers de constraint adiáveis que revalidam o hash no commit, inclusive
  após alteração privilegiada de componente;
- replay concorrente com reconsulta e conflito explícito;
- allowlists e limites dos arrays auxiliares;
- precisão monetária de duas casas e reconciliação das linhas;
- bloqueio de mutação de identidade de IRRF e coerência de `read_status`;
- `current_review_id` no mesmo item de custo;
- conferência exata do custo transportado nas pernas;
- subtotais fora da conciliação financeira;
- linhagem de nota raiz e referências documentais.

**A2.54:** os triggers de hash dos componentes continuam adiáveis, mas deixaram de recalcular o hash a cada linha. Eles apenas registram `(pg_current_xact_id(), note_id)` em `fiscal_internal.v3_hash_pending`; um constraint trigger adiado na fila executa `validate_note_components_hash` uma única vez por nota no fluxo normal. A fila é interna, tem RLS e não possui grants para `anon`/`authenticated`; o schema não é exposto na Data API. Em `SET CONSTRAINTS ALL IMMEDIATE`, cada lote antecipado é validado (pode haver mais de uma validação se os eventos forem intercalados), sem janela para alteração posterior não validada. O benchmark A2.54 substitui as `3N+2` validações por uma por nota; com os índices por `note_id` (`note_irrf`, `note_cost_allocations`, `position_groups`, `note_irrf_groups`), o COMMIT multi-nota é aproximadamente linear (100/1.000/5.000 notas). O INSERT da RPC ainda é superlinear (P3, fora do P2-01).

Na A2.52, `parent_key` é resolvido antes do INSERT: a RPC gera os IDs, valida
chaves duplicadas, referência inexistente, autorreferência e ciclo, e insere
cada item já com `parent_item_id` na ordem topológica. Não há UPDATE posterior
para completar parentesco. Chave inválida retorna `22023` e sofre rollback.

A escrita direta de cliente nos componentes v3 foi revogada
(`INSERT/UPDATE/DELETE`). A RPC é o único caminho de escrita; INSERT direto de
nota v3 só é aceito se os dois hashes forem compatíveis com o estado
persistido, o que é verificado no commit. Nota legada da 09, com ambos os hashes
nulos, continua legível, atualizável nos campos permitidos e reproduzível por
replay; ela não aceita componentes novos por replay.

A2.50 também corrigiu `taxable_trades` para excluir versões substituídas, protegeu UPDATE de linhagem/origem/revisão e dos campos v3 (`market`, `lot_type`, `execution_time_status`, `client_line_id`, `execution_ref`) em trades, revalidou rateios e os lados antigo/novo de IRRF/transferência, adicionou FKs compostas trade/nota, autoria de revisão, proveniência v1/v2, matemática v3 no INSERT direto da 09 e guardas de reexecução nas migrations 09/10. A RPC v3 fica sem EXECUTE após a 09 e só é liberada pela 10.

A v3 é candidata local; não foi aplicada no Supabase remoto. O registry do runner contém os checksums atuais: 09 `ae97d71bfc7c5fc5a2a6b048b767986029a2cfeb39f08e516b52ee4e515dc03c`; 10 `f1d9e280862e24924a6eb8588450c403276e5676847be1eecdd385c79f29f5b4`. Qualquer aplicação remota continua dependendo de autorização e validação de legado.

## 15. Limite operacional A2.55.1 — 1.000 componentes por nota

**Regra aprovada:** `MAX_COMPONENTES_POR_NOTA = 1000`.

O limite é a soma de **todos** os registros de componentes da nota abrangidos pelo cálculo de `components_sha256`: custos, ocorrências de IRRF, grupos de IRRF, documentos, grupos de posição, transferências de custódia e rateios. Não é um limite de 1.000 operações de negociação, nem se aplica apenas a itens de custo.

A decisão é operacional, para a primeira versão, e não altera o contrato do banco. Justificativa medida na A2.55, com `authenticated` e `statement_timeout='8s'`:

| Cenário | Componentes | Tempo total |
|---|---:|---:|
| misto representativo | 138 | 0,915 s |
| custos | 500 | 1,93–2,76 s |
| custos | 1.000 | 3,74–4,32 s |
| misto | 1.000 | 2,27 s |
| custos | 2.000 | timeout no INSERT em ~8,0 s |

O caso de 2.000 sofreu rollback integral, sem nota persistida e com fila vazia. Volumes acima de 1.000 exigem otimização do INSERT e novo teste com timeout; não são aprovados para a primeira versão.

**Requisito para a A2.57:** antes de chamar a RPC, a integração deve calcular o total de componentes, aceitar até 1.000 inclusive, recusar acima de 1.000 com mensagem clara, não dividir a nota em chamadas parciais e não persistir parcialmente. A verificação deve existir no caminho de gravação da RPC, não apenas em controle visual do frontend. Nada disso foi implementado na A2.55.1.

## 16. A2.57.3 - proteções server-side e wrapper da RPC v3

A Migration 11 (`20261212190000_fiscal_11_server_protections.sql`) foi criada/testada na A2.57.3 e **aplicada no remoto na A2.57.5.3** (ledger 01-11). Ela preserva a assinatura pública `fiscal.create_note_v3(uuid, jsonb, jsonb, jsonb, jsonb, jsonb, jsonb, jsonb, uuid, text, jsonb)` e renomeia o corpo da Migration 10 para `create_note_v3_impl`. O wrapper faz a pré-validação e chama a implementação; `authenticated` executa somente o wrapper, e `anon`/`public` não executam nenhum dos dois. A implementação também tem EXECUTE revogado de `service_role`, quando o papel existir.

Antes de qualquer INSERT, o wrapper exige:

| Invariante | Regra | SQLSTATE |
|---|---|---|
| Limite total | soma das sete coleções ≤ 1.000 | `23514` |
| Custos | `sum(note_cost_items.amount_cents) = total_costs × 100`; valores inteiros | `23514` |
| Mercado | `mode='acoes_a_vista'` e `market='a_vista'` no cabeçalho e em todas as linhas | `23514` |
| Instrumento | categoria em `acao`, `fii`, `etf` ou `bdr` | `23514` |
| Origem | `source='manual'` e `source_import_id IS NULL`; sem `import_row_id`/`import_id` de importação | `23514` |
| Bruto | `gross_value > 0` e igual a `total_purchases + total_sales`; linhas positivas | `23514` |
| Modalidade | `tax_modality` em `comum`/`day_trade`; sem `nao_classificado` | `23514` |
| IRRF | `net_treatment='separado'`; sem `ambiguo` | `23514` |

No commit, `fiscal.validate_note_server_invariants(uuid)` revalida o estado persistido pela fila da A2.54: contagem, soma de custos, ausência de subtotal/hierarquia, mercado, origem, bruto, IRRF, instrumentos (inclusive ticker desconhecido) e raiz de linhagem. INSERT/UPDATE/DELETE direto em componentes continua enfileirando a nota e não consegue contornar o limite ou a soma. A `guard_note_update` passa a aceitar o GUC `fiscal.v3_building` somente quando o papel efetivo não é `authenticated`/`anon`, e exige os dois hashes de 64 hex; o cliente não consegue trocar `current_user`.

A restrição de origem manual (`source='manual'`, sem `source_import_id`) vale para **toda nota nova**, inclusive v1/v2, até existir o fluxo completo de `document_imports` com proveniência verificável. A RPC v2 atual continua compatível porque cria notas manuais; fluxos futuros de PDF/importação precisarão de uma migration específica.

A v2 (`fiscal.create_note`) permanece definida e compatível com futuros explícitos (`mode='day_trade_futuros'`, `modality='day_trade'`), que continuam locais; no estado de produção atual ela ainda é executável por `authenticated`. A Migration 12 local revoga EXECUTE da v2 e os INSERT/UPDATE legados para `authenticated`, mas **não foi aplicada em produção**. A v3 não aceita futuros. O adaptador A2.57.2 continua sendo a fonte canônica de custos e recusa localmente antes da RPC; a Migration 11 é a barreira server-side. Não há sincronização real nesta etapa.
