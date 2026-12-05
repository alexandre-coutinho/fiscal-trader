# RPC `fiscal.create_note` — fase 3

- **Data:** 04/12/2026
- **Autor:** Módulo Fiscal — Robô Trader Sinais
- **Natureza:** implementação testada e **aplicada** no Supabase em 04/12/2026, sem chamada com dados reais.
- **Base:** Migration 06 rev2 aplicada e verificada (`nvdijjpgbuzacnnjqxbo`, PostgreSQL 17.12)
- **SQL aplicado:** `fiscal/supabase/migrations/20261204170000_fiscal_07_create_note.sql` (313 linhas, SHA-256 `25c6635ba6d5d00ac36f7bd4de651c17026c0a38c3b7c873614cac73c8444a49`)
- **Revisão independente:** Reviewer — Robô Trader Sinais, **APROVADA** em 04/12/2026 (§9).

---

## 0. Resultado

A RPC `fiscal.create_note(uuid, jsonb, uuid)` foi implementada como **`SECURITY INVOKER`** e testada em PostgreSQL 17.12 descartável. Ela:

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
| `p_content` | conteúdo `fiscal-nota-v1` da Migration 06; header, summary e lines |
| `p_supersedes_id` | `NULL` na primeira versão; id da versão vigente na correção |

Não existe parâmetro `owner_id`. O dono é `auth.uid()`.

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
  "created_at": "2026-12-04T17:00:00-03:00"
}
```

Em reenvio, `status = "replayed"`, `replayed = true` e `id` é o original. `note_status` pode ser `substituida` se o conteúdo repetido for de uma versão antiga.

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
| Falha antes do commit | rollback integral; reenvio com o mesmo `client_id` recupera |

---

## 4. Segurança

- **`SECURITY INVOKER`:** a RLS de `notes`/`trades` vale para o chamador; não há bypass.
- **Sem `owner_id` no payload:** impossível falsificar o dono por parâmetro.
- **Sem `SECURITY DEFINER` novo:** a única definer de nota continua sendo `guard_note_insert` da Migration 06.
- **`search_path = ''`** e nomes qualificados.
- **Conteúdo:** allowlist da Migration 06; sem PII, sem campo livre, tipos/limites e sem aninhamento.
- **Hash:** calculado por `fiscal.sha256_text`; a RPC não aceita hash do cliente.
- **Auditoria:** `notes`/`trades` usam o `log_change()` existente, que redige `before/after` para `id`/`status`; nenhum valor fiscal no log.
- **Permissões:** `create_note` revogada de `public` e `anon`, concedida a `authenticated`. As funções puras `validate_note_content`, `note_number_field` e `sha256_text` recebem `EXECUTE` de `authenticated` porque a RPC invoker as chama; nenhuma acessa tabelas.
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
5. **Aritmética do resumo.** A RPC valida estrutura e igualdade resumo × colunas, não a soma das linhas; a página segue responsável por bloquear divergência.
6. **Aplicação.** Concluída em 04/12/2026: ledger `20261204170000`, checksum aprovado, função `SECURITY INVOKER` e grants conferidos. Nenhuma chamada com dados reais.
7. **Página.** Não foi alterada; login, seleção de conta e fila são fase seguinte.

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

A aplicação da RPC continua dependendo de autorização explícita do operador. O SQL permanece fora de `fiscal/supabase/migrations/`.

---

## 10. Aplicação no projeto de homologação (04/12/2026)

- **Pré-aplicação:** projeto respondeu `401` na API e conectou em PostgreSQL 17.12; ledger com 6 migrations; `fiscal.create_note` **não existia**; `notes`, `trades`, `brokers`, `accounts` e `instruments` com 0 linhas.
- **Hash aprovado = aplicado:** `25c6635ba6d5d00ac36f7bd4de651c17026c0a38c3b7c873614cac73c8444a49`.
- **Migration:** `20261204170000_fiscal_07_create_note.sql`, 8 comandos; runner ignorou as 6 anteriores e registrou a 07.
- **Verificação:** assinatura `fiscal.create_note(p_client_id uuid, p_content jsonb, p_supersedes_id uuid)` retornando `jsonb`; `SECURITY INVOKER` (`prosecdef=false`); `search_path=''`; ACL `postgres`/`authenticated`, sem `anon`/`public`; helpers puros com `EXECUTE` para `authenticated` e sem `anon`; nenhum `SECURITY DEFINER` novo; 22 tabelas, 50 políticas, 28 triggers, 16 funções.
- **Dados:** `notes` 0, `trades` 0, catálogos 0, `tax_rules` 0, `audit_log` 2 (inalterado). A RPC não foi chamada.
- **Git:** nova migration não rastreada; alteração preexistente preservada; sem commit, push ou deploy.
- **Relatório completo:** `docs/fiscal/evidencias/rpc-create-note-aplicacao-04dez2026/06-relatorio-aplicacao.md`.
