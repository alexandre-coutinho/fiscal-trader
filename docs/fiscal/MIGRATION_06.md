# Migration 06 — nota de corretagem digitada e vínculo com `trades`

- **Data:** 04/12/2026
- **Versão:** revisão 2 (substitui a rev1; original preservado em `docs/fiscal/evidencias/migration-06-rev2-04dez2026/historico/proposta-rev1/`)
- **Autor:** Módulo Fiscal — Robô Trader Sinais
- **Projeto:** `nvdijjpgbuzacnnjqxbo` (`https://nvdijjpgbuzacnnjqxbo.supabase.co`, `ACTIVE_HEALTHY`, PostgreSQL 17.12)
- **Natureza:** proposta documental, **aplicada em 04/12/2026** no projeto de homologação; o SQL estava fora de `fiscal/supabase/migrations/` até a autorização. Nenhum commit foi feito. Ver §16.
- **Base:** migrations 01–05 já aplicadas em 21/11/2026 (ledger com checksum 5/5), auditoria e especificação de 04/12/2026 (`especificacoes/entrada-manual-supabase-04dez2026.md`).
- **Revisão independente:** rev1 aprovada com ressalvas (§13); **revisão 2 APROVADA** pelo Reviewer em 04/12/2026 (§15).

> **Nota A2.13 (estado atualizado na A2.57.4.1):** este documento permanece histórico da Migration 06. A **Migration 08** (`20261207180000_fiscal_08_client_line_id.sql`) foi **aplicada em 09/12/2026 (A2.19R)** no projeto remoto; naquela etapa o ledger tinha 01-08. As Migrations 09 e 10 foram aplicadas posteriormente e o ledger atual tem **01-10**; a 11 permanece local. O runner mudou na A2.12 e hoje exige modo explícito, `--checksum`, `--region` e, para `--apply`, `--confirm-target`; consulte `docs/fiscal/BANCO.md`.

---

## 0. Resumo executivo

A migration 06 cria a entidade que faltava — a **nota de corretagem** — sem tocar nas cinco migrations então existentes. A nota tem:

- **dono** (`owner_id`) e RLS por dono;
- **identificador idempotente** `client_id`, gerado no dispositivo;
- **hash do conteúdo** `content_sha256`, calculado pelo banco (o valor enviado pelo cliente é ignorado);
- **controle de versão** por substituição (`supersedes_id` + `version`): a versão anterior vira `substituida` e o conteúdo antigo permanece legível;
- **conteúdo integral** em `notes.content` (jsonb), sem nome, CPF, endereço, número de conta, senha, PDF ou imagem;
- **vínculo com `trades`** (`note_id`, `line_number`, `direction`), com a linha de negociação imutável depois de vinculada;
- **vencimento do derivativo** em `instruments.expiry_date`.

A migration **não** semeia `tax_rules`, **não** cria usuário Auth, **não** altera políticas existentes e **não** cria função exposta ao cliente. O SQL completo está no §6 e em `docs/fiscal/evidencias/migration-06-04dez2026/fiscal_06_notes.sql`.

**Revisão 2 (04/12/2026):** o SQL foi fechado nas três ressalvas da rev1. A autorização do dono passou a ser verificada dentro da única função `SECURITY DEFINER`; as demais funções de guarda viraram `SECURITY INVOKER`. O `content` deixou de aceitar qualquer chave: só a estrutura `fiscal-nota-v1`, com chaves exatas, tipos e limites, é aceita. A gravação atômica nota + linhas está especificada transação a transação, com rollback e conflitos. A base foi ampliada de 26 para 42 testes, todos executados em PostgreSQL 17.12 descartável.

**Decisão que depende do operador/Coordinator:** a aplicação só acontece depois da aprovação explícita, pelo runner oficial (`apply_migrations.py`), e a escrita da nota + linhas precisa ser **atômica** (§9.2). Não é uma migration para ser aplicada “aos poucos” por PostgREST em duas requisições.

---

## 1. Escopo

### 1.1 Entra nesta migration

| Item | Entrega |
|---|---|
| Entidade nota | tabela `fiscal.notes` (cabeçalho, resumo, conteúdo, hash, versão) |
| Vínculo com operações | `trades.note_id`, `trades.line_number`, `trades.direction` |
| Derivativos | `instruments.expiry_date` |
| Idempotência | `unique (owner_id, client_id)` e `unique (owner_id, content_sha256)` |
| Deduplicidade | índice único parcial da nota vigente por corretora/data/número/folha |
| Histórico | substituição versionada, sem `UPDATE`/`DELETE` de conteúdo |
| Isolamento | RLS por `owner_id`, `anon` sem privilégio, sem política de exclusão |
| Integridade | FKs compostas com `owner_id`, CHECKs, triggers de guarda |
| Auditoria | trigger existente `fiscal.log_change()` na nova tabela, com conteúdo redigido |

### 1.2 Não entra

- CPF, nome, endereço, número de conta, agência, senha, token, PDF, imagem ou documento pessoal — nem em coluna, nem no `content`, nem no log.
- Sementes de `tax_rules` (a versão inicial ainda não foi aprovada pelo operador).
- Backend, RPC, página conectada, fila de sincronização, login ou criação de conta Auth.
- Alteração das migrations 01–05, das políticas existentes, do bucket ou do Storage.
- Execução de DDL/DML no projeto real.

---

## 2. Decisões de desenho

### 2.1 Por que uma tabela nova, e não `documents`

`fiscal.documents` exige arquivo (`storage_path`, `sha256`, `byte_size`, `original_filename`, `mime_type` todos `NOT NULL`). A nota digitada não tem arquivo. Usar `documents` obrigaria a inventar um PDF ou relaxar a tabela, o que quebraria a regra “documento é o original”. A nota manual fica em `fiscal.notes` com `source = 'manual'`; o PDF, se um dia existir, continua fora desta fase.

### 2.2 Conteúdo integral + projeção normalizada

`notes.content` guarda o payload completo da nota (cabeçalho, linhas, resumo). `trades` guarda a linha normalizada, ligada por `note_id`/`line_number`.

Por quê:

- o **hash** precisa cobrir o conteúdo que o operador lançou, não uma projeção que pode ser editada;
- a **auditoria** de conteúdo fica na própria nota (v1 preservada), sem ampliar `audit_log`, que é redigido de propósito;
- `trades` continua servindo posição, preço médio e risco sem duplicar o histórico imutável.

A duplicação é intencional e limitada: `content` é o **snapshot imutável** e só aceita a estrutura fechada do §3.2; `trades` é a **projeção** escrita na mesma transação. A migration não tenta regenerar `trades` a partir de `content`; isso é papel do backend/RPC da fase 3. O que ela garante é que a linha vinculada não pode ser alterada nem inventada fora do conteúdo (§4.3).

### 2.3 Idempotência, hash e versão

| Peça | Regra |
|---|---|
| `client_id` | UUID gerado no dispositivo, estável entre tentativas. Reenvio usa o mesmo valor. |
| `content_sha256` | SHA-256 de `content::text` (jsonb canônico). Atribuído no trigger `BEFORE INSERT`; valor do cliente é ignorado. |
| Duplicidade | `(owner_id, client_id)` e `(owner_id, content_sha256)` únicos. |
| Nota vigente | índice único parcial `(owner_id, broker_id, trade_date, note_number, note_sheet) WHERE status = 'lancada'`. |
| Correção | nova linha com `supersedes_id`, `version = anterior + 1`, mesmo corredor/conta/modo/data/número/folha e hash diferente. A anterior vira `substituida` no mesmo comando. |
| Concorrência | `(owner_id, supersedes_id)` único: duas correções simultâneas da mesma versão — uma vence, a outra recebe `23505` e refaz sobre a versão vigente. |

O hash é a impressão digital do conteúdo, não uma assinatura: ele detecta repetição e alteração acidental, mas não prova autoria. Autoria vem do JWT (`auth.uid()`) e da trilha de auditoria.

### 2.4 Por que o cliente não envia o hash

Se o hash viesse do cliente, um cliente com bug poderia reutilizar o hash de outra nota ou mandar hash vazio. O banco calcula sempre. O cliente pode manter um hash local para deduplicar antes de enviar, mas o valor gravado é o do servidor; os dois não precisam coincidir byte a byte.

### 2.5 Por que a nota não aceita `UPDATE` do cliente

Nota lançada é histórico. Correção é uma nova versão. O cliente recebe apenas `SELECT` e `INSERT` em `notes`; a mudança de `lancada` para `substituida` é feita pela trigger `SECURITY DEFINER` da substituição. Sem `UPDATE` e sem `DELETE`, não existe caminho de API para reescrever ou apagar uma nota.

---

## 3. Modelo de dados

### 3.1 `fiscal.notes`

| Coluna | Tipo | Regra |
|---|---|---|
| `id` | uuid | PK, `gen_random_uuid()`; id interno do banco |
| `owner_id` | uuid | `NOT NULL DEFAULT auth.uid()`; dono e filtro de RLS |
| `client_id` | uuid | `NOT NULL`; identidade idempotente gerada no dispositivo |
| `broker_id` | uuid | FK composta `(broker_id, owner_id)` → `brokers`; corretora sem número de conta |
| `account_id` | uuid | opcional; FK composta `(account_id, owner_id)` → `accounts`; rótulo, não número |
| `mode` | text | `day_trade_futuros` ou `acoes_a_vista` |
| `note_number` | text | número da nota, normalizado pelo cliente (ex.: `000.000`); não vazio |
| `note_sheet` | integer | folha; padrão 1; > 0 |
| `trade_date` | date | data do pregão; não pode ser futura (trigger) |
| `source` | text | `manual` (fixo nesta versão) |
| `status` | text | `lancada` ou `substituida`; nasce `lancada` |
| `version` | integer | 1 na primeira versão; +1 a cada correção |
| `supersedes_id` | uuid | versão anterior; `NULL` na primeira; FK composta com `owner_id` |
| `gross_value` | numeric(18,2) | valor dos negócios; **D negativo, C positivo** |
| `total_costs` | numeric(18,2) | total de custos; ≥ 0 |
| `total_net` | numeric(18,2) | total líquido da nota (base do DARF); D negativo, C positivo |
| `irrf` | numeric(18,2) | IRRF informado; ≥ 0 |
| `irrf_day_trade` | numeric(18,2) | IRRF day trade informado; ≥ 0 |
| `total_conference` | numeric(18,2) | total líquido `(#)`, só conferência; pode ser nulo |
| `content` | jsonb | conteúdo integral (`fiscal-nota-v1`); objeto; ≤ 1 MiB |
| `content_sha256` | text | SHA-256 hexadecimal; calculado no trigger |
| `created_at` / `updated_at` | timestamptz | relógio do banco; `updated_at` só muda na substituição |

**Sinal monetário:** nos campos `gross_value` e `total_net`, débito é negativo e crédito é positivo. Isso evita o par “valor + D/C” em duas colunas e mantém a soma mensal trivial. Os demais valores são sempre positivos.

### 3.2 Contrato do `content` (`fiscal-nota-v1`)

Exemplo **ilustrativo**, com UUIDs e valores fictícios (não é a nota real do operador):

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
    }
  ],
  "summary": {
    "gross_value": -10.00,
    "total_costs": 2.00,
    "total_net": -10.00,
    "irrf": 0.00,
    "irrf_day_trade": 0.00,
    "total_conference": 5.00
  }
}
```

A estrutura é **fechada**: o validador `validate_note_content()` aceita exatamente estas chaves, sem nenhuma outra, em nenhum nível:

| Nível | Chaves exatas | Regra |
|---|---|---|
| topo | `schema`, `header`, `summary`, `lines` | 4 chaves; `schema = fiscal-nota-v1` |
| `header` | `account_id`, `broker_id`, `mode`, `note_number`, `note_sheet`, `trade_date` | 6 chaves; UUID minúsculo, data AAAA-MM-DD, folha 1–9999 |
| `summary` | `gross_value`, `irrf`, `irrf_day_trade`, `total_conference`, `total_costs`, `total_net` | 6 chaves; número ou `null` só em `total_conference` |
| cada linha | `direction`, `fees`, `gross_value`, `irrf`, `line_number`, `modality`, `price`, `quantity`, `side`, `ticker` | 10 chaves; nenhum objeto/array interno |

Regras adicionais:

- `note_number` tem 1–32 caracteres do conjunto `A-Z a-z 0-9 . / -` e **não pode ter formato de CPF nem CNPJ**;
- `ticker` tem 1–20 caracteres maiúsculos e precisa conter ao menos uma letra (bloqueia CPF numérico);
- valores numéricos precisam ser finitos e estão limitados a ±1e12; `quantity` > 0 e ≤ 1e9; `price` > 0; custos/IRRF ≥ 0;
- `line_number` é inteiro positivo, único e ≤ 1.000.000;
- chave desconhecida, objeto aninhado, tipo errado ou string acima do limite são recusados;
- `header` e `summary` conferem com as colunas; `trade_date` não pode ser futura;
- `content` ≤ 1 MiB.

Não existe campo livre: `note_number` e `ticker` são referências curtas e validadas; o restante é data, UUID, enum ou número. A única string “livre” seria o número da nota, e ele é restringido a formato numérico/alfanumérico curto e sem formato de CPF/CNPJ. Isso substitui a blacklist da rev1.

O que a migration **não** verifica no conteúdo: a aritmética do resumo (soma das linhas = valor dos negócios, custos = soma das taxas, total conta = valor − custos). Isso continua sendo validação bloqueante da página antes de `lancada`, conforme a especificação §5.2; o banco garante que o resumo gravado é igual ao que foi enviado, não que os números fecham.

### 3.3 Alterações em tabelas existentes

| Tabela | Coluna | Regra |
|---|---|---|
| `trades` | `note_id` uuid | FK composta `(note_id, owner_id)` → `notes`; nulo em operação fora de nota |
| `trades` | `line_number` integer | > 0; obrigatório se `note_id` existir e vice-versa |
| `trades` | `direction` text | `D`/`C`; obrigatório em linha de nota; coerente com `side` (compra = D, venda = C) |
| `instruments` | `expiry_date` date | só para `opcao`, `futuro_indice`, `futuro_dolar`; nulo nos demais |

Nenhuma coluna existente muda de tipo, nulidade ou default. A migration é aditiva.

---

## 4. Integridade, restrições e índices

### 4.1 Chaves e referências

- Todas as FKs de `notes` são **compostas com `owner_id`** (`brokers`, `accounts`, `notes`), seguindo o padrão das migrations 01–05. Isso impede referenciar corretora, conta ou versão de outro dono mesmo se o cliente souber o UUID.
- `trades.note_id` também usa FK composta `(note_id, owner_id)`.
- `supersedes_id` referencia a própria tabela; a trigger exige mesmo dono, mesma identidade, versão +1 e status `lancada`.

### 4.2 Unicidade e índices

| Índice | Tipo | Função |
|---|---|---|
| `notes_identity_uq` | único parcial | uma nota vigente por corretora/data/número/folha |
| `notes_owner_id_client_id_key` | único | idempotência do reenvio |
| `notes_owner_id_content_sha256_key` | único | bloqueia conteúdo idêntico, mesmo com `client_id` novo |
| `notes_owner_id_supersedes_id_key` | único | uma única correção por versão |
| `notes_owner_updated_idx` | btree | cursor de sincronização por `updated_at` |
| `notes_owner_date_idx` | btree | listagem e apuração por data |
| `trades_note_line_uq` | único parcial | uma linha por `(nota, line_number)` |
| `trades_note_idx` | btree | busca das linhas de uma nota |

`broker_id`, `account_id` e `supersedes_id` têm índice implícito apenas quando cobertos pelos índices acima; o volume previsto (poucas notas por dia) não exige índices adicionais.

### 4.3 Triggers

| Trigger | Evento | Efeito |
|---|---|---|
| `notes_guard_insert` | BEFORE INSERT | valida conteúdo, PII, cabeçalho/resumo, linhas, data, versão; calcula o hash; marca a anterior como `substituida` |
| `notes_guard_update` | BEFORE UPDATE | só permite `lancada` → `substituida`; qualquer outro campo é imutável |
| `notes_touch` | BEFORE UPDATE | atualiza `updated_at` |
| `notes_audit` | AFTER INSERT/UPDATE | grava `audit_log` com `id`/`status` (conteúdo redigido) |
| `notes_append_only` | BEFORE DELETE | recusa exclusão |
| `notes_lines_complete` | AFTER INSERT, adiado | no commit, exige que toda linha do conteúdo exista em `trades` e vice-versa |
| `trades_note_insert_guard` | BEFORE INSERT em `trades` | se `note_id` existe, exige que a linha exista no conteúdo e confira em lado, direção, modalidade, quantidade, preço, valor, taxas, IRRF, data, ticker e conta |
| `trades_note_link_guard` | BEFORE UPDATE em `trades` | linha de nota é imutável; proíbe vínculo retroativo de operação antiga |

`notes_lines_complete` é **adiado para o commit**: a nota pode ser inserida antes das linhas, mas a transação não fecha se faltar linha. Isso é deliberado (§9.2).

### 4.4 Regras de versão

1. Primeira versão: `supersedes_id IS NULL`, `version = 1`, `status = 'lancada'`.
2. Correção: `supersedes_id = versão vigente`, `version = anterior + 1`, mesma identidade, hash diferente.
3. A anterior vira `substituida` no mesmo comando; as duas ficam legíveis.
4. Só a versão `lancada` pode ser substituída; uma já `substituida` não volta.
5. Uma versão só pode ter uma correção (unique em `supersedes_id`). Concorrência perdedora recebe `23505`.
6. Não existe “desfazer homologação” nem `DELETE`; erro de conteúdo se corrige com nova versão ou, se nada foi lançado, com rascunho local (que nunca chega ao banco).

---

## 5. RLS e privilégios

### 5.1 Matriz

| Papel | `notes` SELECT | `notes` INSERT | `notes` UPDATE | `notes` DELETE |
|---|---|---|---|---|
| `anon` | — | — | — | — |
| `authenticated` (dono) | ✓ | ✓ | — | — |
| `service_role` | ✓ (bypass) | ✓ | ✓ | ✓ |
| `postgres` (migrations) | ✓ | ✓ | ✓ | ✓ |

O `service_role` **nunca** vai ao navegador; a matriz só registra o comportamento do banco. O cliente usa a chave publicável (`sb_publishable_...`) e o JWT do usuário.

### 5.2 Políticas

```sql
alter table fiscal.notes enable row level security;

create policy notes_select_own on fiscal.notes
    for select to authenticated using (owner_id = (select auth.uid()));
create policy notes_insert_own on fiscal.notes
    for insert to authenticated with check (owner_id = (select auth.uid()));
```

Não há política de `UPDATE` nem de `DELETE`. A substituição é feita pela única trigger `SECURITY DEFINER`, com verificação explícita de `auth.uid()` e do dono; o cliente não tem `GRANT UPDATE` nem `GRANT DELETE`.

### 5.3 Funções

As oito funções novas têm `search_path = ''` e `EXECUTE` revogado de `public`, `anon` e `authenticated`.

Só **`guard_note_insert` é `SECURITY DEFINER`**: ela precisa atualizar a versão anterior para `substituida`, e o cliente não tem `UPDATE` em `notes`. Ela exige `auth.uid()` não nulo, exige `new.owner_id = auth.uid()` e busca a versão anterior com `owner_id = auth.uid()` e `FOR UPDATE`. As outras guardas (`guard_note_update`, `guard_trade_note_insert`, `guard_trade_note_link`, `check_note_lines`) são `SECURITY INVOKER` e operam sob a RLS do próprio dono. As funções puras (`sha256_text`, `validate_note_content`, `note_number_field`) não são chamáveis pela API.

---

## 6. SQL completo

> Este é o conteúdo exato do arquivo de evidência `fiscal_06_notes.sql` da revisão 2 (SHA-256 `f4dcae69…`; checksum completo no §12). O arquivo **não** está em `fiscal/supabase/migrations/` para o runner não aplicá-lo por engano. A rev1 está preservada no histórico.

```sql
-- DayTrade-SwingTrade — nota de corretagem digitada e vínculo com trades.
-- Unidade 4 (proposta). Nada aqui é executado automaticamente: a migration só
-- roda quando o operador autorizar, pelo runner fiscal/scripts/apply_migrations.py.
--
-- Convenções:
--   * dinheiro em numeric(18,2); quantidade em numeric(20,6);
--   * todo dado do operador tem owner_id e RLS, nesta mesma migration;
--   * nota lançada é append-only: correção é uma nova versão (supersedes_id);
--   * o conteúdo integral fica em notes.content (jsonb), com hash calculado
--     pelo banco; trades é a projeção normalizada, não a fonte do histórico;
--   * sinal monetário: D (débito) negativo, C (crédito) positivo;
--   * nenhuma tabela em `public`; o schema é `fiscal`.

-- ---------------------------------------------------------------------------
-- Hash canônico do conteúdo
-- ---------------------------------------------------------------------------

create or replace function fiscal.sha256_text(value text)
returns text
language sql
immutable
set search_path = ''
as $$
    select encode(sha256(convert_to(value, 'UTF8')), 'hex');
$$;

comment on function fiscal.sha256_text(text) is
  'SHA-256 hexadecimal de texto UTF-8. Immutable porque a conversão fixa UTF-8 e o encoding do banco não muda.';

-- ---------------------------------------------------------------------------
-- Guardas de conteúdo: allowlist explícita, tipos, limites e nenhum campo livre.
-- Não há blacklist de palavras: a lista abaixo é a única estrutura aceita.

create or replace function fiscal.note_number_field(data jsonb, chave text)
returns numeric
language plpgsql
immutable
set search_path = ''
as $$
declare
    v_valor numeric;
begin
    if data is null or jsonb_typeof(data -> chave) <> 'number' then
        raise exception 'Campo numérico obrigatório ausente no conteúdo da nota: %.', chave;
    end if;
    v_valor := (data ->> chave)::numeric;
    if v_valor = 'NaN'::numeric
       or v_valor = 'Infinity'::numeric
       or v_valor = '-Infinity'::numeric then
        raise exception 'Campo numérico não finito no conteúdo da nota: %.', chave;
    end if;
    if abs(v_valor) > 1000000000000 then
        raise exception 'Campo numérico fora do limite no conteúdo da nota: %.', chave;
    end if;
    return v_valor;
end;
$$;

create or replace function fiscal.validate_note_content(data jsonb)
returns void
language plpgsql
immutable
set search_path = ''
as $$
declare
    v_header  jsonb;
    v_summary jsonb;
    v_lines   jsonb;
    v_line    jsonb;
    v_keys    text[];
    v_count   integer;
    v_num     numeric;
    v_int     integer;
    v_nums    integer[] := '{}';
begin
    if data is null or jsonb_typeof(data) <> 'object' then
        raise exception 'Conteúdo da nota precisa ser um objeto JSON.';
    end if;
    if octet_length(data::text) > 1048576 then
        raise exception 'Conteúdo da nota excede 1 MiB.';
    end if;

    select array_agg(k order by k), count(*)
    into v_keys, v_count
    from jsonb_object_keys(data) as k;

    if v_count <> 4
       or v_keys is distinct from array['header','lines','schema','summary']::text[] then
        raise exception 'Conteúdo da nota tem chave desconhecida ou ausente.';
    end if;
    if jsonb_typeof(data -> 'schema') <> 'string'
       or (data ->> 'schema') <> 'fiscal-nota-v1' then
        raise exception 'Schema do conteúdo precisa ser fiscal-nota-v1.';
    end if;

    v_header := data -> 'header';
    if jsonb_typeof(v_header) <> 'object' then
        raise exception 'header do conteúdo precisa ser objeto.';
    end if;
    select array_agg(k order by k), count(*)
    into v_keys, v_count
    from jsonb_object_keys(v_header) as k;
    if v_count <> 6
       or v_keys is distinct from array['account_id','broker_id','mode','note_number','note_sheet','trade_date']::text[] then
        raise exception 'header do conteúdo tem chave desconhecida ou ausente.';
    end if;

    if jsonb_typeof(v_header -> 'trade_date') <> 'string'
       or (v_header ->> 'trade_date') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then
        raise exception 'trade_date do conteúdo precisa ser uma data AAAA-MM-DD.';
    end if;
    begin
        perform (v_header ->> 'trade_date')::date;
    exception when others then
        raise exception 'trade_date do conteúdo é inválida.';
    end;

    if jsonb_typeof(v_header -> 'note_number') <> 'string'
       or (v_header ->> 'note_number') !~ '^[A-Za-z0-9./-]{1,32}$' then
        raise exception 'note_number do conteúdo inválido (1 a 32 caracteres).';
    end if;
    if (v_header ->> 'note_number') ~ '^[0-9]{3}\.[0-9]{3}\.[0-9]{3}-[0-9]{2}$'
       or (v_header ->> 'note_number') ~ '^[0-9]{2}\.[0-9]{3}\.[0-9]{3}/[0-9]{4}-[0-9]{2}$'
       or (v_header ->> 'note_number') ~ '^[0-9]{11}$'
       or (v_header ->> 'note_number') ~ '^[0-9]{14}$' then
        raise exception 'note_number não pode ter formato de CPF ou CNPJ.';
    end if;

    if jsonb_typeof(v_header -> 'note_sheet') <> 'number'
       or (v_header ->> 'note_sheet') !~ '^[0-9]{1,4}$' then
        raise exception 'note_sheet do conteúdo precisa ser inteiro.';
    end if;
    v_int := (v_header ->> 'note_sheet')::integer;
    if v_int < 1 or v_int > 9999 then
        raise exception 'note_sheet do conteúdo fora do limite.';
    end if;

    if jsonb_typeof(v_header -> 'mode') <> 'string'
       or (v_header ->> 'mode') not in ('day_trade_futuros', 'acoes_a_vista') then
        raise exception 'mode do conteúdo inválido.';
    end if;

    if jsonb_typeof(v_header -> 'broker_id') <> 'string'
       or (v_header ->> 'broker_id') !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
        raise exception 'broker_id do conteúdo precisa ser UUID minúsculo.';
    end if;
    if jsonb_typeof(v_header -> 'account_id') <> 'null'
       and (jsonb_typeof(v_header -> 'account_id') <> 'string'
            or (v_header ->> 'account_id') !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$') then
        raise exception 'account_id do conteúdo precisa ser UUID minúsculo ou null.';
    end if;

    v_summary := data -> 'summary';
    if jsonb_typeof(v_summary) <> 'object' then
        raise exception 'summary do conteúdo precisa ser objeto.';
    end if;
    select array_agg(k order by k), count(*)
    into v_keys, v_count
    from jsonb_object_keys(v_summary) as k;
    if v_count <> 6
       or v_keys is distinct from array['gross_value','irrf','irrf_day_trade','total_conference','total_costs','total_net']::text[] then
        raise exception 'summary do conteúdo tem chave desconhecida ou ausente.';
    end if;

    v_num := fiscal.note_number_field(v_summary, 'total_costs');
    if v_num < 0 then raise exception 'total_costs do conteúdo não pode ser negativo.'; end if;
    v_num := fiscal.note_number_field(v_summary, 'irrf');
    if v_num < 0 then raise exception 'irrf do conteúdo não pode ser negativo.'; end if;
    v_num := fiscal.note_number_field(v_summary, 'irrf_day_trade');
    if v_num < 0 then raise exception 'irrf_day_trade do conteúdo não pode ser negativo.'; end if;
    perform fiscal.note_number_field(v_summary, 'gross_value');
    perform fiscal.note_number_field(v_summary, 'total_net');
    if jsonb_typeof(v_summary -> 'total_conference') <> 'null' then
        perform fiscal.note_number_field(v_summary, 'total_conference');
    end if;

    v_lines := data -> 'lines';
    if jsonb_typeof(v_lines) <> 'array' then
        raise exception 'lines do conteúdo precisa ser array.';
    end if;
    if jsonb_array_length(v_lines) < 1 or jsonb_array_length(v_lines) > 2000 then
        raise exception 'lines do conteúdo precisa ter 1 a 2000 itens.';
    end if;

    for v_line in select value from jsonb_array_elements(v_lines)
    loop
        if jsonb_typeof(v_line) <> 'object' then
            raise exception 'Cada linha do conteúdo precisa ser objeto plano.';
        end if;
        select array_agg(k order by k), count(*)
        into v_keys, v_count
        from jsonb_object_keys(v_line) as k;
        if v_count <> 10
           or v_keys is distinct from array['direction','fees','gross_value','irrf','line_number','modality','price','quantity','side','ticker']::text[] then
            raise exception 'Linha do conteúdo tem chave desconhecida ou ausente.';
        end if;

        if jsonb_typeof(v_line -> 'line_number') <> 'number'
           or (v_line ->> 'line_number') !~ '^[0-9]{1,7}$' then
            raise exception 'line_number do conteúdo precisa ser inteiro.';
        end if;
        v_int := (v_line ->> 'line_number')::integer;
        if v_int < 1 or v_int > 1000000 then
            raise exception 'line_number do conteúdo fora do limite.';
        end if;
        if v_int = any(v_nums) then
            raise exception 'line_number repetido no conteúdo da nota.';
        end if;
        v_nums := array_append(v_nums, v_int);

        if jsonb_typeof(v_line -> 'ticker') <> 'string'
           or (v_line ->> 'ticker') !~ '^[A-Z0-9][A-Z0-9 .-]{0,19}$'
           or (v_line ->> 'ticker') !~ '[A-Z]' then
            raise exception 'ticker do conteúdo inválido (1 a 20 caracteres maiúsculos, com letra).';
        end if;
        if jsonb_typeof(v_line -> 'side') <> 'string'
           or (v_line ->> 'side') not in ('compra', 'venda') then
            raise exception 'side da linha inválido.';
        end if;
        if jsonb_typeof(v_line -> 'direction') <> 'string'
           or (v_line ->> 'direction') not in ('D', 'C') then
            raise exception 'direction da linha inválido.';
        end if;
        if jsonb_typeof(v_line -> 'modality') <> 'string'
           or (v_line ->> 'modality') not in ('comum', 'day_trade') then
            raise exception 'modality da linha inválida.';
        end if;

        v_num := fiscal.note_number_field(v_line, 'quantity');
        if v_num <= 0 or v_num > 1000000000 then
            raise exception 'quantity da linha fora do limite.';
        end if;
        v_num := fiscal.note_number_field(v_line, 'price');
        if v_num <= 0 then raise exception 'price da linha precisa ser positivo.'; end if;
        v_num := fiscal.note_number_field(v_line, 'gross_value');
        if v_num < 0 then raise exception 'gross_value da linha não pode ser negativo.'; end if;
        v_num := fiscal.note_number_field(v_line, 'fees');
        if v_num < 0 then raise exception 'fees da linha não pode ser negativo.'; end if;
        v_num := fiscal.note_number_field(v_line, 'irrf');
        if v_num < 0 then raise exception 'irrf da linha não pode ser negativo.'; end if;
    end loop;
end;
$$;

comment on function fiscal.validate_note_content(jsonb) is
  'Aceita somente a estrutura fiscal-nota-v1: chaves exatas, tipos e limites; nenhum campo livre.';

-- ---------------------------------------------------------------------------
-- Nota de corretagem
-- ---------------------------------------------------------------------------

create table if not exists fiscal.notes (
    id                uuid primary key default gen_random_uuid(),
    owner_id          uuid not null default auth.uid(),
    client_id         uuid not null,
    broker_id         uuid not null,
    account_id        uuid,
    mode              text not null check (mode in ('day_trade_futuros', 'acoes_a_vista')),
    note_number       text not null,
    note_sheet        integer not null default 1,
    trade_date        date not null,
    source            text not null default 'manual' check (source = 'manual'),
    status            text not null default 'lancada'
                          check (status in ('lancada', 'substituida')),
    version           integer not null default 1,
    supersedes_id     uuid,
    gross_value       numeric(18,2) not null,
    total_costs       numeric(18,2) not null default 0,
    total_net         numeric(18,2) not null,
    irrf              numeric(18,2) not null default 0,
    irrf_day_trade    numeric(18,2) not null default 0,
    total_conference  numeric(18,2),
    content           jsonb not null,
    content_sha256    text not null,
    created_at        timestamptz not null default now(),
    updated_at        timestamptz not null default now(),
    unique (id, owner_id),
    unique (owner_id, client_id),
    unique (owner_id, content_sha256),
    unique (owner_id, supersedes_id),
    foreign key (broker_id, owner_id) references fiscal.brokers (id, owner_id),
    foreign key (account_id, owner_id) references fiscal.accounts (id, owner_id),
    foreign key (supersedes_id, owner_id) references fiscal.notes (id, owner_id),
    constraint notes_number_not_blank check (btrim(note_number) <> ''),
    constraint notes_sheet_positive check (note_sheet > 0),
    constraint notes_version_positive check (version > 0),
    constraint notes_costs_non_negative check (total_costs >= 0),
    constraint notes_irrf_non_negative check (irrf >= 0 and irrf_day_trade >= 0),
    constraint notes_version_root check (
        (supersedes_id is null and version = 1)
        or (supersedes_id is not null and version > 1)),
    constraint notes_content_object check (jsonb_typeof(content) = 'object'),
    constraint notes_content_size check (octet_length(content::text) <= 1048576)
);

comment on table fiscal.notes is
  'Nota de corretagem digitada. Lançada é imutável; correção é nova versão ligada por supersedes_id.';
comment on column fiscal.notes.client_id is
  'UUID gerado no dispositivo; reenvio idempotente usa (owner_id, client_id).';
comment on column fiscal.notes.content is
  'Conteúdo integral da nota (schema fiscal-nota-v1). Não contém nome, CPF, conta, senha nem arquivo.';
comment on column fiscal.notes.content_sha256 is
  'SHA-256 do conteúdo canônico jsonb; gerado pelo banco, nunca aceito do cliente.';

create unique index if not exists notes_identity_uq
    on fiscal.notes (owner_id, broker_id, trade_date, note_number, note_sheet)
    where status = 'lancada';

create index if not exists notes_owner_updated_idx
    on fiscal.notes (owner_id, updated_at desc);

create index if not exists notes_owner_date_idx
    on fiscal.notes (owner_id, trade_date desc);

-- ---------------------------------------------------------------------------
-- Vínculo da linha de negociação com a nota
-- ---------------------------------------------------------------------------

alter table fiscal.trades add column if not exists note_id uuid;
alter table fiscal.trades add column if not exists line_number integer;
alter table fiscal.trades add column if not exists direction text;

alter table fiscal.trades drop constraint if exists trades_note_fk;
alter table fiscal.trades
    add constraint trades_note_fk
    foreign key (note_id, owner_id) references fiscal.notes (id, owner_id);

alter table fiscal.trades drop constraint if exists trades_note_link;
alter table fiscal.trades
    add constraint trades_note_link
    check ((note_id is null) = (line_number is null));

alter table fiscal.trades drop constraint if exists trades_line_positive;
alter table fiscal.trades
    add constraint trades_line_positive
    check (line_number is null or line_number > 0);

alter table fiscal.trades drop constraint if exists trades_direction_valid;
alter table fiscal.trades
    add constraint trades_direction_valid
    check (direction is null or direction in ('D', 'C'));

alter table fiscal.trades drop constraint if exists trades_direction_side;
alter table fiscal.trades
    add constraint trades_direction_side
    check (direction is null
           or (side = 'compra' and direction = 'D')
           or (side = 'venda' and direction = 'C'));

alter table fiscal.trades drop constraint if exists trades_note_direction;
alter table fiscal.trades
    add constraint trades_note_direction
    check (note_id is null or direction is not null);

create unique index if not exists trades_note_line_uq
    on fiscal.trades (note_id, line_number)
    where note_id is not null;

create index if not exists trades_note_idx
    on fiscal.trades (owner_id, note_id);

-- Vencimento do instrumento derivativo (futuro/opção).
alter table fiscal.instruments add column if not exists expiry_date date;

alter table fiscal.instruments drop constraint if exists instruments_expiry_derivative;
alter table fiscal.instruments
    add constraint instruments_expiry_derivative
    check (expiry_date is null
           or asset_category in ('opcao', 'futuro_indice', 'futuro_dolar'));

-- ---------------------------------------------------------------------------
-- Invariantes da nota
-- ---------------------------------------------------------------------------

create or replace function fiscal.guard_note_insert()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_content  jsonb := new.content;
    v_header   jsonb;
    v_summary  jsonb;
    v_anterior fiscal.notes%rowtype;
begin
    if auth.uid() is null then
        raise exception 'Contexto autenticado obrigatório para lançar nota.'
            using errcode = '42501';
    end if;
    if new.owner_id is distinct from auth.uid() then
        raise exception 'Nota só pode ser lançada pelo próprio dono.'
            using errcode = '42501';
    end if;

    perform fiscal.validate_note_content(v_content);
    v_header  := v_content -> 'header';
    v_summary := v_content -> 'summary';

    if (v_header ->> 'trade_date') is distinct from new.trade_date::text then
        raise exception 'trade_date do cabeçalho não confere com a coluna.';
    end if;
    if (v_header ->> 'note_number') is distinct from new.note_number then
        raise exception 'note_number do cabeçalho não confere com a coluna.';
    end if;
    if (v_header ->> 'note_sheet')::integer <> new.note_sheet then
        raise exception 'note_sheet do cabeçalho não confere com a coluna.';
    end if;
    if (v_header ->> 'mode') is distinct from new.mode then
        raise exception 'mode do cabeçalho não confere com a coluna.';
    end if;
    if (v_header ->> 'broker_id') is distinct from new.broker_id::text then
        raise exception 'broker_id do cabeçalho não confere com a coluna.';
    end if;
    if new.account_id is null then
        if jsonb_typeof(v_header -> 'account_id') <> 'null' then
            raise exception 'account_id do cabeçalho existe sem conta na nota.';
        end if;
    elsif (v_header ->> 'account_id') is distinct from new.account_id::text then
        raise exception 'account_id do cabeçalho não confere com a coluna.';
    end if;

    if fiscal.note_number_field(v_summary, 'gross_value')
           is distinct from new.gross_value
       or fiscal.note_number_field(v_summary, 'total_costs')
           is distinct from new.total_costs
       or fiscal.note_number_field(v_summary, 'total_net')
           is distinct from new.total_net
       or fiscal.note_number_field(v_summary, 'irrf')
           is distinct from new.irrf
       or fiscal.note_number_field(v_summary, 'irrf_day_trade')
           is distinct from new.irrf_day_trade then
        raise exception 'Resumo do conteúdo não confere com as colunas da nota.';
    end if;
    if jsonb_typeof(v_summary -> 'total_conference') = 'null' then
        if new.total_conference is not null then
            raise exception 'total_conference da coluna não existe no conteúdo.';
        end if;
    elsif fiscal.note_number_field(v_summary, 'total_conference')
              is distinct from new.total_conference then
        raise exception 'total_conference do conteúdo não confere com a coluna.';
    end if;

    if new.trade_date > (now() at time zone 'America/Sao_Paulo')::date then
        raise exception 'Data do pregão não pode ser futura.';
    end if;
    if new.status <> 'lancada' then
        raise exception 'Nota nova precisa nascer lançada.';
    end if;

    new.content_sha256 := fiscal.sha256_text(v_content::text);

    if new.supersedes_id is null then
        if new.version <> 1 then
            raise exception 'Primeira versão da nota precisa ter version 1.';
        end if;
    else
        select *
        into v_anterior
        from fiscal.notes
        where id = new.supersedes_id
          and owner_id = auth.uid()
        for update;

        if not found then
            raise exception 'Nota substituída não existe para este operador.'
                using errcode = '42501';
        end if;
        if v_anterior.owner_id is distinct from auth.uid() then
            raise exception 'Substituição restrita ao dono da nota.'
                using errcode = '42501';
        end if;
        if v_anterior.status <> 'lancada' then
            raise exception 'Só a versão vigente (lancada) pode ser substituída.';
        end if;
        if v_anterior.broker_id <> new.broker_id
           or v_anterior.trade_date <> new.trade_date
           or v_anterior.note_number <> new.note_number
           or v_anterior.note_sheet <> new.note_sheet
           or v_anterior.mode <> new.mode
           or v_anterior.account_id is distinct from new.account_id then
            raise exception 'A correção precisa manter a identidade da nota (corretora, conta, modo, data, número e folha).';
        end if;
        if new.version <> v_anterior.version + 1 then
            raise exception 'A correção precisa incrementar a versão em 1.';
        end if;
        if new.content_sha256 = v_anterior.content_sha256 then
            raise exception 'A correção não alterou o conteúdo da nota.';
        end if;

        update fiscal.notes
        set status = 'substituida'
        where id = v_anterior.id
          and owner_id = auth.uid();
    end if;

    new.created_at := now();
    new.updated_at := now();
    return new;
end;
$$;

create or replace function fiscal.guard_note_update()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
    if auth.uid() is null then
        raise exception 'Contexto autenticado obrigatório para alterar nota.'
            using errcode = '42501';
    end if;
    if old.owner_id is distinct from auth.uid()
       or new.owner_id is distinct from auth.uid() then
        raise exception 'Alteração restrita ao dono da nota.'
            using errcode = '42501';
    end if;

    if (to_jsonb(new) - 'status' - 'updated_at')
       is distinct from (to_jsonb(old) - 'status' - 'updated_at') then
        raise exception 'Nota lançada é imutável; corrija com uma nova versão.';
    end if;

    if new.status is distinct from old.status then
        if not (old.status = 'lancada' and new.status = 'substituida') then
            raise exception 'Transição de situação da nota não permitida.';
        end if;
    end if;

    return new;
end;
$$;

create or replace function fiscal.guard_trade_note_link()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
    if auth.uid() is null then
        raise exception 'Contexto autenticado obrigatório para alterar linha de nota.'
            using errcode = '42501';
    end if;
    if old.owner_id is distinct from auth.uid()
       or new.owner_id is distinct from auth.uid() then
        raise exception 'Alteração restrita ao dono da linha.'
            using errcode = '42501';
    end if;

    if old.note_id is null and new.note_id is not null then
        raise exception 'Vínculo de linha só é aceito na carga da nota.';
    end if;

    if old.note_id is not null then
        if new.note_id is distinct from old.note_id
           or new.line_number is distinct from old.line_number
           or new.instrument_id is distinct from old.instrument_id
           or new.account_id is distinct from old.account_id
           or new.executed_at is distinct from old.executed_at
           or new.side is distinct from old.side
           or new.direction is distinct from old.direction
           or new.quantity is distinct from old.quantity
           or new.price is distinct from old.price
           or new.gross_value is distinct from old.gross_value
           or new.fees is distinct from old.fees
           or new.irrf is distinct from old.irrf
           or new.modality is distinct from old.modality
           or new.trade_date is distinct from old.trade_date then
            raise exception 'Linha de nota é imutável; corrija com uma nova versão da nota.';
        end if;
    end if;
    return new;
end;
$$;

create or replace function fiscal.guard_trade_note_insert()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
declare
    v_nota   fiscal.notes%rowtype;
    v_linha  jsonb;
    v_ticker text;
begin
    if new.note_id is null then
        return new;
    end if;
    if auth.uid() is null then
        raise exception 'Contexto autenticado obrigatório para lançar linha de nota.'
            using errcode = '42501';
    end if;
    if new.owner_id is distinct from auth.uid() then
        raise exception 'Linha só pode ser lançada pelo próprio dono.'
            using errcode = '42501';
    end if;

    select *
    into v_nota
    from fiscal.notes
    where id = new.note_id
      and owner_id = auth.uid();

    if not found then
        raise exception 'Nota da linha não existe para este operador.'
            using errcode = '42501';
    end if;
    if v_nota.owner_id is distinct from auth.uid() then
        raise exception 'Linha restrita ao dono da nota.'
            using errcode = '42501';
    end if;
    if v_nota.status <> 'lancada' then
        raise exception 'Linha só pode entrar em nota vigente (lancada).';
    end if;

    select value
    into v_linha
    from jsonb_array_elements(v_nota.content -> 'lines')
    where (value ->> 'line_number')::integer = new.line_number
    limit 1;

    if v_linha is null then
        raise exception 'line_number % não existe no conteúdo da nota.', new.line_number;
    end if;

    if (v_linha ->> 'side') is distinct from new.side
       or (v_linha ->> 'direction') is distinct from new.direction
       or (v_linha ->> 'modality') is distinct from new.modality
       or (v_linha ->> 'quantity')::numeric is distinct from new.quantity
       or (v_linha ->> 'price')::numeric is distinct from new.price
       or (v_linha ->> 'gross_value')::numeric is distinct from new.gross_value
       or coalesce((v_linha ->> 'fees')::numeric, 0) is distinct from new.fees
       or coalesce((v_linha ->> 'irrf')::numeric, 0) is distinct from new.irrf
       or new.trade_date is distinct from v_nota.trade_date then
        raise exception 'Linha de trades não confere com o conteúdo da nota.';
    end if;

    select upper(ticker)
    into v_ticker
    from fiscal.instruments
    where id = new.instrument_id;

    if v_ticker is distinct from upper(btrim(v_linha ->> 'ticker')) then
        raise exception 'Ticker da linha não confere com o instrumento.';
    end if;

    if v_nota.account_id is not null
       and new.account_id is distinct from v_nota.account_id then
        raise exception 'Conta da linha não confere com a conta da nota.';
    end if;

    return new;
end;
$$;

create or replace function fiscal.check_note_lines()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
declare
    v_linhas integer;
    v_trades integer;
begin
    if auth.uid() is null then
        raise exception 'Contexto autenticado obrigatório para conferir nota.'
            using errcode = '42501';
    end if;
    if new.owner_id is distinct from auth.uid() then
        raise exception 'Conferência restrita ao dono da nota.'
            using errcode = '42501';
    end if;

    v_linhas := jsonb_array_length(new.content -> 'lines');

    select count(*)
    into v_trades
    from fiscal.trades
    where note_id = new.id
      and owner_id = auth.uid();

    if v_trades <> v_linhas then
        raise exception 'Nota % tem % linha(s) no conteúdo e % em trades.',
            new.id, v_linhas, v_trades;
    end if;

    if exists (
        select 1
        from jsonb_array_elements(new.content -> 'lines') as linha
        where not exists (
            select 1
            from fiscal.trades t
            where t.note_id = new.id
              and t.owner_id = auth.uid()
              and t.line_number = (linha ->> 'line_number')::integer
        )
    ) then
        raise exception 'Nem toda linha do conteúdo foi gravada em trades.';
    end if;

    return new;
end;
$$;

-- ---------------------------------------------------------------------------
-- Gatilhos
-- ---------------------------------------------------------------------------

drop trigger if exists notes_guard_insert on fiscal.notes;
create trigger notes_guard_insert
    before insert on fiscal.notes
    for each row execute function fiscal.guard_note_insert();

drop trigger if exists notes_guard_update on fiscal.notes;
create trigger notes_guard_update
    before update on fiscal.notes
    for each row execute function fiscal.guard_note_update();

drop trigger if exists notes_touch on fiscal.notes;
create trigger notes_touch
    before update on fiscal.notes
    for each row execute function fiscal.touch_updated_at();

drop trigger if exists notes_audit on fiscal.notes;
create trigger notes_audit
    after insert or update on fiscal.notes
    for each row execute function fiscal.log_change();

drop trigger if exists notes_append_only on fiscal.notes;
create trigger notes_append_only
    before delete on fiscal.notes
    for each row execute function fiscal.reject_mutation();

drop trigger if exists notes_lines_complete on fiscal.notes;
create constraint trigger notes_lines_complete
    after insert on fiscal.notes
    deferrable initially deferred
    for each row execute function fiscal.check_note_lines();

drop trigger if exists trades_note_insert_guard on fiscal.trades;
create trigger trades_note_insert_guard
    before insert on fiscal.trades
    for each row execute function fiscal.guard_trade_note_insert();

drop trigger if exists trades_note_link_guard on fiscal.trades;
create trigger trades_note_link_guard
    before update on fiscal.trades
    for each row execute function fiscal.guard_trade_note_link();

-- ---------------------------------------------------------------------------
-- RLS, privilégios e exposição
-- ---------------------------------------------------------------------------

alter table fiscal.notes enable row level security;

create policy notes_select_own on fiscal.notes
    for select to authenticated using (owner_id = (select auth.uid()));
create policy notes_insert_own on fiscal.notes
    for insert to authenticated with check (owner_id = (select auth.uid()));

-- Sem UPDATE e sem DELETE para o cliente: a substituição é feita pela trigger
-- security definer; o histórico não se apaga.
grant select, insert on fiscal.notes to authenticated;
revoke all on fiscal.notes from anon;
revoke all on fiscal.notes from public;

revoke all on function fiscal.sha256_text(text) from public;
revoke all on function fiscal.sha256_text(text) from anon;
revoke all on function fiscal.sha256_text(text) from authenticated;
revoke all on function fiscal.validate_note_content(jsonb) from public;
revoke all on function fiscal.validate_note_content(jsonb) from anon;
revoke all on function fiscal.validate_note_content(jsonb) from authenticated;
revoke all on function fiscal.note_number_field(jsonb, text) from public;
revoke all on function fiscal.note_number_field(jsonb, text) from anon;
revoke all on function fiscal.note_number_field(jsonb, text) from authenticated;
revoke all on function fiscal.guard_note_insert() from public;
revoke all on function fiscal.guard_note_insert() from anon;
revoke all on function fiscal.guard_note_insert() from authenticated;
revoke all on function fiscal.guard_note_update() from public;
revoke all on function fiscal.guard_note_update() from anon;
revoke all on function fiscal.guard_note_update() from authenticated;
revoke all on function fiscal.guard_trade_note_link() from public;
revoke all on function fiscal.guard_trade_note_link() from anon;
revoke all on function fiscal.guard_trade_note_link() from authenticated;
revoke all on function fiscal.guard_trade_note_insert() from public;
revoke all on function fiscal.guard_trade_note_insert() from anon;
revoke all on function fiscal.guard_trade_note_insert() from authenticated;
revoke all on function fiscal.check_note_lines() from public;
revoke all on function fiscal.check_note_lines() from anon;
revoke all on function fiscal.check_note_lines() from authenticated;
```

---

## 7. Diff documental

### 7.1 Arquivos

| Arquivo | Estado |
|---|---|
| `fiscal/supabase/migrations/20261120120000_fiscal_01_schema.sql` … `20261120120400_fiscal_05_credit_invariants.sql` | **inalterados** |
| `fiscal/supabase/migrations/20261204150000_fiscal_06_notes.sql` | **a criar na aplicação** (cópia do SQL desta proposta) |
| `docs/fiscal/MIGRATION_06.md` | este documento |
| `docs/fiscal/BANCO.md`, `docs/fiscal/APLICACAO_HOMOLOGACAO.md` | atualizar **depois** da aplicação, com data/checksum/verificação |
| `fiscal/scripts/apply_migrations.py` | inalterado; já descobre `*.sql`, ordena e registra checksum |
| `docs/fiscal/evidencias/migration-06-rev2-04dez2026/historico/proposta-rev1/` | proposta rev1 preservada, com hashes |

### 7.2 Objetos

| Objeto | Antes (01–05) | Depois (06) | Δ |
|---|---:|---:|---:|
| Tabelas no schema `fiscal` | 20 | 21 | +1 |
| Tabelas com RLS | 20 | 21 | +1 |
| Políticas `fiscal` | 48 | 50 | +2 |
| Triggers não internos | 20 | 28 | +8 |
| Funções `fiscal` | 7 | 15 | +8 |
| Funções novas `SECURITY DEFINER` | — | 1 | só `guard_note_insert` |
| Índices (inclui PK/unique) | 47 | 57 | +10 (5 explícitos + 5 automáticos) |
| CHECK | 79 | 96 | +17 |
| Linhas em `tax_rules` | 0 | 0 | 0 |

Os números “depois” foram medidos no banco descartável com as 01–05 + 06; os “antes” vêm da aplicação de 21/11/2026 e da recontagem local. A diferença de índices inclui os quatro índices automáticos de PK/unique da nova tabela e o índice da constraint trigger; os cinco índices explícitos estão no §4.2.

No projeto real, o ledger `fiscal.schema_migrations` já existia: por isso a contagem posterior é **22 tabelas** (21 de negócio + ledger), **22 com RLS** e **58 índices**. O descartável sem ledger mede 21/21/57. Não é divergência da migration; é o ledger do runner.

### 7.3 O que muda para quem lê o banco

- `fiscal.notes` passa a existir e é a fonte do histórico da nota.
- `trades` ganha três colunas opcionais; operações antigas continuam válidas com `NULL`.
- `instruments` ganha `expiry_date`; o catálogo continua somente leitura para o operador.
- Nenhuma view existente muda; `credit_balances` e as apurações continuam iguais.
- `audit_log` continua sem conteúdo fiscal: a nova trigger usa o mesmo `log_change()`/`audit_meta()`.

---

## 8. Relatório de segurança

### 8.1 Modelo de ameaça

| Ameaça | Controle |
|---|---|
| Usuário B lê nota de A | RLS `owner_id = auth.uid()`; teste T19 (0 linhas) |
| Usuário B escreve com `owner_id` de A | `WITH CHECK` + FK composta + checagem da trigger; teste T20 |
| Sem contexto autenticado | trigger exige `auth.uid()` não nulo; teste T27 |
| B substitui nota de A | trigger busca a anterior por `owner_id = auth.uid()`; teste T28 |
| A substitui nota de B | mesma checagem; teste T29; B permanece `lancada` |
| Chamada direta da função privilegiada | `EXECUTE` revogado; teste T39 |
| `anon` lê/escreve | sem `USAGE`/grant; teste T22 |
| Cliente reescreve nota lançada | sem `GRANT UPDATE`/`DELETE`; triggers recusam; testes T10, T11, T21 |
| Cliente apaga linha de nota | linha imutável após vínculo; teste T12 |
| Cliente inventa linha fora do conteúdo | trigger de insert confere com `content.lines`; testes T24, T25 |
| Cliente vincula operação antiga a uma nota | trigger proíbe vínculo retroativo; teste T26 |
| Reenvio duplica a nota | `client_id` e hash únicos; testes T01–T03 |
| Correção concorrente sobrescreve | unique em `supersedes_id` + versão +1; T16–T18 |
| PII no conteúdo | allowlist fechada; chave desconhecida/estrutura aninhada recusadas; testes T06, T31–T37 |
| CPF/CNPJ em campo de referência | formato de CPF/CNPJ (inclusive 11/14 dígitos) recusado em `note_number`; ticker precisa de letra; testes T40–T42 |
| Conteúdo fiscal no log | `log_change()` grava só `id`/`status`; T14 e T23 |
| Injeção via `search_path` | todas as funções com `search_path = ''` e nomes qualificados |
| Segredo no front-end | só `sb_publishable`; `service_role` e `SUPABASE_DB_URL` ficam fora do navegador |

### 8.2 Dados proibidos

A rev2 não usa blacklist de palavras como defesa principal. O validador `validate_note_content()` aceita **somente** a estrutura do §3.2:

- topo com exatamente `schema`, `header`, `summary`, `lines`;
- `header` com exatamente 6 chaves, `summary` com exatamente 6, cada linha com exatamente 10;
- tipos fechados (data, UUID, enum, número, string curta) e limites de tamanho/valor;
- nenhum objeto ou array dentro de `header`, `summary` ou linha;
- nenhuma chave livre, nenhum campo de observação, nome, CPF, endereço, conta, senha, arquivo ou documento.

Qualquer chave desconhecida, estrutura aninhada, tipo errado ou string acima do limite é recusada. Como reforço semântico, `note_number` não pode ter formato de CPF/CNPJ (com ou sem máscara, inclusive 11/14 dígitos) e `ticker` precisa conter ao menos uma letra.

Limite honesto: a allowlist impede **estruturas** de PII; ela não prova que um número de nota ou ticker não seja, semanticamente, um dado pessoal digitado no campo errado. Os formatos mais óbvios (CPF, CNPJ, ticker só numérico) são bloqueados, e o formulário não tem campo para PII. A política de dados da página continua necessária.

### 8.3 Hash e idempotência

- `content_sha256 = encode(sha256(convert_to(content::text, 'UTF8')), 'hex')`.
- `jsonb::text` é canônico (ordem de chaves estável), então o mesmo conteúdo semântico gera o mesmo hash; teste T05.
- O hash é atribuído no `BEFORE INSERT`; um valor enviado pelo cliente é sobrescrito; teste T04.
- `unique (owner_id, content_sha256)` bloqueia reenvio com `client_id` novo; teste T02.
- `unique (owner_id, client_id)` bloqueia reenvio do mesmo dispositivo; teste T01.
- A nota vigente é única por identidade; teste T03.
- O hash gravado não pode ser alterado por `UPDATE`; teste T38.

### 8.4 Testes executados

Ambiente: PostgreSQL 17.12 descartável em `/tmp/opencode`, com stub de `auth.uid()`, roles `anon`/`authenticated`, schema `storage` mínimo; migrations 01–05 + 06 aplicadas do zero; nenhum acesso ao projeto real.

| # | Teste | Resultado |
|---|---|---|
| T01 | reenvio com mesmo `client_id` | recusado (`unique`) |
| T02 | conteúdo idêntico com `client_id` novo | recusado (`unique` do hash) |
| T03 | mesma identidade de nota, conteúdo diferente | recusado (`notes_identity_uq`) |
| T04 | hash enviado pelo cliente | ignorado; banco recalculou |
| T05 | hash com ordem de chaves diferente | igual (canônico) |
| T06 | chave `cpf` aninhada no conteúdo | recusada |
| T07 | data do pregão futura | recusada |
| T08 | resumo divergente das colunas | recusado |
| T09 | nota sem linhas em `trades` | recusada no commit (trigger adiado) |
| T10 | alteração de conteúdo por `UPDATE` | recusada |
| T11 | exclusão de nota | recusada |
| T12 | alteração de preço de linha de nota | recusada |
| T13 | `direction` incoerente com `side` | recusada |
| T14 | auditoria de insert | só `id`/`status`, sem conteúdo |
| T15 | substituição v1 → v2 como usuário autenticado | aceita; v1 `substituida`, v2 `lancada`, hash mudou |
| T16 | correção com `version` fora de sequência | recusada |
| T17 | correção sem alterar conteúdo | recusada |
| T18 | substituir versão já substituída | recusada |
| T19 | usuário B lendo notas de A | 0 linhas |
| T20 | usuário B inserindo com `owner_id` de A | recusado pela RLS |
| T21 | cliente `UPDATE`/`DELETE` em `notes` | recusados por privilégio |
| T22 | `anon` lendo `notes` | recusado |
| T23 | auditoria de update | `changed = {status}`, sem conteúdo |
| T24 | linha com `line_number` fora do conteúdo | recusada |
| T25 | linha com preço divergente | recusada |
| T26 | vínculo retroativo de `trade` antigo | recusado |
| T27 | operação sem contexto autenticado | recusada (`42501`) |
| T28 | B tentando substituir nota de A | recusada (`42501`) |
| T29 | A tentando substituir nota de B | recusada; nota de B continua `lancada` |
| T30 | linha inválida na mesma transação da nota | rollback integral; nota não existe |
| T31 | chave desconhecida no topo | recusada |
| T32 | chave desconhecida no `header` | recusada |
| T33 | chave desconhecida na linha | recusada |
| T34 | objeto aninhado em campo numérico | recusado |
| T35 | tipo errado no `summary` | recusado |
| T36 | ticker acima do limite | recusado |
| T37 | chave `cpf` no conteúdo | recusada pela allowlist |
| T38 | alteração do `content_sha256` | recusada |
| T39 | chamada direta de `guard_note_insert()` | recusada por privilégio |
| T40 | `note_number` com formato de CPF | recusado |
| T41 | ticker só numérico | recusado |
| T42 | `note_number` com 11 dígitos (CPF sem máscara) | recusado |

Total: **42 testes**, todos executados do zero após a rev2. Log completo: `docs/fiscal/evidencias/migration-06-rev2-04dez2026/testes-locais.txt`; inventário: `inventario.txt`.

### 8.5 Riscos residuais

1. **Escrita atômica obrigatória.** `notes_lines_complete` é adiado e falha no commit se nota e linhas forem enviadas em requisições separadas. A página precisa de RPC ou insert aninhado (§9.2).
2. **Normalização do número da nota.** `000.000` e `000000` são identidades diferentes no índice. O cliente deve normalizar; a migration não altera o texto digitado.
3. **Aritmética do resumo.** O banco confere a igualdade resumo × colunas, não a soma das linhas. A validação bloqueante continua na página.
4. **Catálogo de instrumentos.** `instruments` é somente leitura para o operador; a carga de tickers novos é do backend. Sem catálogo, a linha não entra (FK).
5. **PII em campo permitido.** A allowlist e os formatos bloqueiam CPF/CNPJ em `note_number` e ticker só numérico, mas não fazem leitura semântica de todo valor. A página continua responsável por não oferecer campos de PII.
6. **Sem conta Auth ainda.** A migration não cria usuário; a conta dedicada e o cadastro fechado são configuração do painel.
7. **Uma única função privilegiada.** `guard_note_insert` é a única `SECURITY DEFINER`; qualquer função futura que precise do mesmo poder deve repetir as checagens de `auth.uid()`/dono e `search_path`.
8. **Pressuposto `compra = D`, `venda = C`.** O CHECK `trades_direction_side` grava essa semântica; confirmar contra a nota real do operador antes da primeira escrita de produção.
9. **Triggers invoker exigem JWT.** O papel `openbot`/admin não faz DML de nota sem `auth.uid()`; é desejável para os dados, mas um eventual backfill precisa de contexto autenticado ou caminho revisado.
10. **Aplicação:** concluída em 04/12/2026, com backup e verificação read-only (§16); o banco real tem agora 6 migrations. A escrita pela página continua bloqueada até a RPC da fase 3.

---

## 9. Preparação da futura página

### 9.1 Autenticação e chaves

- **Auth:** conta dedicada de e-mail + senha, criada no painel; **cadastro público desabilitado**; e-mail de alias sem dado pessoal. A sessão entrega o JWT que o PostgREST usa; a RLS deriva o dono de `auth.uid()`.
- **Chave no navegador:** somente a publicável (`sb_publishable_...`, equivalente à antiga `anon`). Ela não lê nada sem JWT.
- **Nunca no navegador:** `service_role`, `sb_secret_...`, `SUPABASE_DB_URL`, senha do banco. A URL do projeto é pública; a credencial de migrations fica em `fiscal/.env.local` (0600, fora do Git), só nos scripts locais.
- **Página pública:** o HTML não contém dado; o risco é tentativa de login. Senha forte, limite de tentativas no painel e cadastro fechado.

### 9.2 Escrita atômica (pré-requisito)

A nota e suas linhas precisam entrar na **mesma transação**. Duas requisições PostgREST separadas (`POST /notes`, depois `POST /trades`) falham por desenho no commit, porque `notes_lines_complete` exige as linhas. A migration, sozinha, **não deixa o banco pronto para a página escrever**; isso só acontece quando a RPC for implementada, revisada e homologada.

Transação exigida da futura RPC `fiscal.create_note(payload jsonb)`:

1. `begin`; o JWT já define `auth.uid()`; a função roda como **invoker** para a RLS valer (ou definer com checagem explícita de dono, se houver motivo).
2. Valida o payload com `validate_note_content()` e confere `owner_id = auth.uid()`.
3. `insert into fiscal.notes ...` — a trigger valida, calcula o hash e, se for correção, marca a anterior como `substituida`.
4. Para cada item de `content.lines`, resolve o `ticker` em `instruments` e insere em `trades` com `note_id`/`line_number`.
5. No `commit`, `notes_lines_complete` confere que toda linha do conteúdo existe em `trades` e vice-versa.
6. Qualquer erro em qualquer passo aborta a transação inteira: nota, linhas e mudança de status da anterior voltam atrás.

| Situação | Comportamento |
|---|---|
| Reenvio com mesmo `client_id` e mesmo hash | `23505` em `(owner_id, client_id)` → a RPC busca a nota existente e devolve `synced` |
| Mesmo `client_id` com hash diferente | conflito explícito; não sobrescreve; operador decide |
| Conteúdo idêntico com `client_id` novo | `23505` no hash → tratar como já existente |
| Correção concorrente da mesma versão | `23505` em `(owner_id, supersedes_id)` → reler a versão vigente e refazer como nova versão |
| Linha inválida | trigger de `trades` falha; rollback integral |
| Falta de linha | `notes_lines_complete` falha no commit; rollback integral |
| Versão errada | trigger de nota falha; rollback integral |

A RPC **não** é implementada nesta etapa. A migration só registra a condição e a constraint que a tornará obrigatória.

### 9.3 Fila idempotente e offline

| Estado local | Significado | Ação |
|---|---|---|
| `local` | rascunho no dispositivo | nunca sincroniza; pode ser apagado sem auditoria |
| `pending` | nota conferida, aguardando envio | entra na fila com `client_id` e `content` |
| `synced` | servidor confirmou | guarda `id` remoto, `content_sha256` e `version` |
| `conflict` | servidor recusou por versão/identidade | mostra local × remoto; operador decide; nunca resolve sozinho |

- Reenvio: mesmo `client_id`; `23505` em `(owner_id, client_id)` significa “já existe” → buscar por `client_id` e comparar hash.
- Correção: nova versão com `supersedes_id`; `23505` em `(owner_id, supersedes_id)` significa “outra correção venceu” → reler a versão vigente e reaplicar.
- Offline: a fila é persistida no dispositivo; tentativas com backoff; nada é descartado; a página continua calculando localmente.
- Pull: `updated_at` como cursor (`?updated_at=gt.<cursor>&order=updated_at.asc`), conciliação por `client_id` e hash.
- Ordem: nota + linhas → créditos → apuração → DARF. Nada de DARF antes da nota.
- Backup JSON/CSV continua independente; sincronização **não** é backup.

### 9.4 O que não sincroniza

PDF/imagem, nome, CPF, endereço, número de conta, senha e documento pessoal. O bucket `fiscal-documents` fica fora desta fase.

---

## 10. Aplicação e reversão

### 10.1 Pré-condições

1. Aprovação explícita do operador para a migration 06.
2. Parecer do Reviewer sobre esta proposta.
3. Backup do projeto (ou confirmação de que as tabelas estão vazias) e credencial em `fiscal/.env.local` com 0600.
4. Janela sem escrita concorrente.

### 10.2 Comando (somente após aprovação)

> **Comando histórico.** Este bloco registra o fluxo antigo da 06 (runner que aplicava pendentes e rodava `--verify` amplo). Ele **não é mais o CLI atual**: desde a A2.12 o runner exige `--dry-run` ou `--apply`, seleção por `--only`/`--all-pending`, `--checksum` completo, `--region` e, para `--apply`, `--confirm-target`. A simulação da 08 era válida na etapa histórica A2.13 e foi superada pelas A2.18/A2.19R; a 08 já está aplicada.

```bash
# histórico (não executar com o runner atual)
cp docs/fiscal/evidencias/migration-06-rev2-04dez2026/fiscal_06_notes.sql \
   fiscal/supabase/migrations/20261204150000_fiscal_06_notes.sql
python fiscal/scripts/apply_migrations.py --env fiscal/.env.local \
  --ref nvdijjpgbuzacnnjqxbo --verify
```

O runner atual calcula o SHA-256, aplica DDL + ledger na mesma transação, usa advisory lock e verifica estruturalmente a 08 quando ela é a migration aplicada. O `--verify` atual é read-only e específico da 08; não substitui a verificação read-only posterior.

### 10.3 Verificação posterior (somente leitura)

- ledger com a versão 06 e checksum igual ao arquivo;
- 21 tabelas, 21 com RLS, 50 políticas, 28 triggers, 8 funções novas (1 definer);
- `notes` com 2 políticas, sem `UPDATE`/`DELETE` para `authenticated`, `anon` sem grant;
- `tax_rules` continua com 0 linhas;
- `notes` e `trades.note_id` vazios (nenhum dado real enviado);
- `audit_log` sem conteúdo fiscal.

### 10.4 Reversão

- **Antes de qualquer dado real:** reverter é remover os objetos na ordem inversa (triggers, funções, políticas, índices, colunas, tabela) em transação; o ledger da 06 é removido junto.
- **Depois de haver nota:** não apagar a tabela. Corrigir com nova versão; se a migration precisar mudar, criar a 07. Excluir `notes` destruiria histórico que a regra do projeto manda preservar.
- O runner não tem “down migration”; a reversão é manual e registrada em evidência.

---

## 11. Critérios de homologação

**Estrutura**
- [ ] migration aplica do zero em banco descartável e via runner em homologação, com checksum registrado;
- [ ] 21 tabelas, 21 com RLS, 50 políticas, 28 triggers, 8 funções novas;
- [ ] `notes` sem política/grant de `UPDATE` ou `DELETE`; `anon` sem acesso;
- [ ] apenas `guard_note_insert` é `SECURITY DEFINER`; as demais guardas são invoker.

**Dados**
- [ ] nota + linha entram na mesma transação; nota sem linha falha no commit;
- [ ] reenvio com mesmo `client_id` não duplica; conteúdo idêntico com `client_id` novo não duplica;
- [ ] v1 → v2 preserva v1 como `substituida` e mantém o conteúdo antigo;
- [ ] duas correções concorrentes: uma vence, a outra recebe `23505` e refaz;
- [ ] `direction` coerente com `side`; linha vinculada imutável; vínculo retroativo recusado;
- [ ] chave desconhecida, objeto aninhado e tipo errado são recusados; `note_number`/ticker não aceitam formato de CPF;
- [ ] operação sem `auth.uid()` e substituição cruzada entre usuários são recusadas;
- [ ] linha inválida desfaz a transação inteira; `audit_log` sem valor/conteúdo.

**Isolamento**
- [ ] usuário B não lê nem escreve nota de A (duas contas reais ou JWT de teste);
- [ ] `anon` recusado em `notes` e em `trades`;
- [ ] `service_role` não aparece no bundle/HTML.

**Operação**
- [ ] `tax_rules` intocada (0 linhas);
- [ ] backup/restauração continuam válidos;
- [ ] nenhum segredo em repositório, log ou chat;
- [ ] parecer do Reviewer arquivado no Shared.

---

## 12. Evidências, arquivos e limites

### 12.1 Arquivos desta entrega

| Arquivo | Conteúdo |
|---|---|
| `docs/fiscal/MIGRATION_06.md` | esta proposta (rev2) |
| `docs/fiscal/evidencias/migration-06-rev2-04dez2026/fiscal_06_notes.sql` | SQL completo, 794 linhas, SHA-256 `f4dcae69531042ffb203c7888433506d73d629071c6089d49359f70f21f0f538` |
| `docs/fiscal/evidencias/migration-06-rev2-04dez2026/testes-locais.txt` | saída dos 42 testes |
| `docs/fiscal/evidencias/migration-06-rev2-04dez2026/inventario.txt` | tabelas, políticas, grants, constraints, índices, triggers, funções |
| `docs/fiscal/evidencias/migration-06-rev2-04dez2026/testes/` | scripts SQL dos 42 testes e instruções de reprodução |
| `docs/fiscal/evidencias/migration-06-rev2-04dez2026/relatorio-seguranca.md` | relatório de segurança da rev2 |
| `docs/fiscal/evidencias/migration-06-rev2-04dez2026/diff-documental.md` | diff documental da rev2 |
| `docs/fiscal/evidencias/migration-06-rev2-04dez2026/historico/proposta-rev1/` | rev1 preservada, com `SHA256SUMS` |
| `Shared/fiscal-migration-06-rev2-04dez2026/` | pacote para o Reviewer |

### 12.2 O que foi e o que não foi verificado

- **Verificado:** SQL aplicado do zero em PostgreSQL 17.12 descartável com as migrations 01–05; 42 testes comportamentais; RLS com dois usuários e `anon`; contexto autenticado obrigatório; substituição cruzada recusada; rollback integral; allowlist de campos; auditoria redigida; hash canônico; substituição v1 → v2; idempotência; constraints e índices inventariados.
- **Verificado no projeto real (04/12/2026):** migration aplicada pelo runner, ledger/checksum, objetos, RLS, permissões e ausência de dados reais; backup restaurado em descartável (§16).
- **Não verificado:** a conta Auth dedicada (o operador está providenciando); a RPC de escrita atômica (fase 3); a aritmética do resumo no banco (validação da página); a validação tributária do contador; o layout de ações à vista sem amostra real.
- **Não aplicado:** seed de `tax_rules`, RPC, commit, push, deploy, criação de usuário ou alteração de política existente.

### 12.3 Arquivos temporários

Cluster PostgreSQL descartável em `/tmp/opencode/pg06rev2` (testes) e `/tmp/opencode/pgrestore` (restauração do backup), encerrados e removidos ao fim da verificação; scripts de teste copiados para `docs/fiscal/evidencias/migration-06-rev2-04dez2026/testes/`; nenhum arquivo temporário no repositório ou no Shared além dos pacotes de revisão e aplicação.

---

## 13. Parecer da revisão 1 (04/12/2026)

**Resultado:** APROVADA_COM_RESSALVAS, sem achado bloqueante. O Reviewer conferiu o hash `c1486e76…` (642 linhas), a correção nula-segura de `total_conference`, o CHECK de `expiry_date` contra o seed de `asset_categories`, a RLS de `notes`, o hash recalculado pelo banco, a deduplicidade, a serialização da substituição com `FOR UPDATE`, a imutabilidade da linha e os 26 testes (sem sobrealegação).

Três ressalvas não bloqueantes, com o tratamento dado:

1. **Escrita atômica é pré-requisito duro.** Nota + linhas precisam entrar na mesma transação; sem a RPC `create_note` (ou insert aninhado equivalente), todo commit de nota falha. Aceito: a migration é uma peça de preparação e só fica utilizável para escrita quando a fase 3 entregar a RPC; está registrado no §9.2 e no §8.5.
2. **Defesa em profundidade nas funções `SECURITY DEFINER`.** A substituição não reafirma `auth.uid()`; a fronteira hoje é o `WITH CHECK` da RLS, testado em T20. **Não alterei o SQL aprovado** para não invalidar o parecer; a fase 3 deve implementar a RPC como `security invoker` ou repetir a checagem de dono dentro da função.
3. **Guarda de PII por nome de chave.** Não varre CPF dentro de um valor; já declarado no §8.2 e permanece como limite da migration, não da política de dados da página.

Nenhuma dessas ressalvas mudou o SQL da rev1. A aplicação continua condicionada à aprovação explícita do operador e ao runner oficial.

---

## 14. Revisão 2 — o que mudou

| Ressalva da rev1 | Correção na rev2 | Prova |
|---|---|---|
| Defesa de propriedade na função `SECURITY DEFINER` | Só `guard_note_insert` continua definer; exige `auth.uid()` não nulo, `new.owner_id = auth.uid()`, busca a anterior por dono com `FOR UPDATE` e atualiza só `owner_id = auth.uid()`. As outras guardas viraram invoker. | T27–T29, T39; inventário |
| PII por blacklist de chaves | `validate_note_content()` com allowlist exata de chaves, tipos, limites e estruturas planas; CPF/CNPJ em `note_number` (formatado ou 11/14 dígitos) e ticker sem letra recusados. | T31–T37, T40–T42 |
| Gravação atômica | Transação da RPC especificada passo a passo, com rollback, idempotência, conflito e substituição; `notes_lines_complete` adiado garante o commit atômico. | T09, T30 |
| Revisão geral | 42 testes em PostgreSQL 17.12; revisão feita sem alterar as migrations 01–05 nem o banco; aplicação posterior autorizada em §16. | log e inventário da rev2 |

## 15. Parecer da revisão 2

**Resultado: APROVADA** pelo Reviewer — Robô Trader Sinais em 04/12/2026. As três ressalvas da rev1 estão fechadas:

1. **SECURITY DEFINER:** confirmado que só `guard_note_insert` permanece definer, com `auth.uid()` não nulo, `new.owner_id = auth.uid()`, busca da anterior por dono com `FOR UPDATE` e `UPDATE` restrito ao dono; as demais guardas são invoker com checagem própria. O inventário confirma uma única definer.
2. **PII:** confirmada a allowlist exata (topo 4, header 6, summary 6, linha 10), com tipos, limites e sem aninhamento; `note_number` recusa CPF/CNPJ mascarado e 11/14 dígitos; ticker exige letra.
3. **Atomicidade:** confirmada a especificação da transação da futura RPC e a constraint adiada `notes_lines_complete`; a RPC continua fora, como pedido.

O Reviewer considerou que nenhum dos 42 testes sobrealega e que a migration é compatível com as 01–05 e PostgreSQL 17.12. **Pode ser aplicada pelo operador/Coordinator pelo runner.**

Duas observações não bloqueantes, registradas no §8.5:

- confirmar o pressuposto `compra = D`, `venda = C` do CHECK `trades_direction_side` contra a nota real antes da primeira escrita de produção;
- as triggers invoker exigem `auth.uid()` não nulo; o papel `openbot`/admin não faz DML de nota sem JWT — desejável, mas anotar para eventual backfill.

Aplicar a migration **não habilita escrita**: nota + linhas continuam dependendo da RPC da fase 3. A aplicação segue condicionada à aprovação explícita do operador.

---

## 16. Aplicação no projeto de homologação (04/12/2026)

- **Autorização:** operador aprovou explicitamente a rev2 e a aplicação pelo runner oficial.
- **Projeto:** `nvdijjpgbuzacnnjqxbo`, PostgreSQL 17.12, `sa-east-1`; API REST respondeu `401` (viva) e a conexão direta confirmou o servidor.
- **Pré-aplicação:** ledger com 5 migrations, sem a 06; `fiscal.notes` inexistente; `trades` com 0 linhas e nenhum `side`; `tax_rules` 0; `audit_log` 2.
- **Hash aprovado = aplicado:** `f4dcae69531042ffb203c7888433506d73d629071c6089d49359f70f21f0f538`.
- **Backup:** dump custom de 498.916 bytes, SHA-256 `0a1d46a9e413f4d94d22c792a3d5b2aa0f0249d278ff2c3e440d56538dafdac5`, 849 entradas; restaurado em PostgreSQL 17.12 descartável com `rc=0` e 0 erros; estado restaurado 21 tabelas, ledger 5, `trades` 0, `audit_log` 2, sem `notes`.
- **Runner:** as 5 anteriores foram ignoradas; a 06 aplicou 84 comandos e registrou `20261204150000` com o checksum aprovado.
- **Pós-verificação:** 22 tabelas (21 de negócio + ledger), 22 com RLS, 50 políticas, 28 triggers, 15 funções (1 nova definer: `guard_note_insert`), 58 índices, 96 CHECK; `notes` com 2 políticas, sem UPDATE/DELETE para `authenticated`, `anon` sem acesso; execução das funções revogada.
- **Dados:** `notes` 0, `trades` 0, `tax_rules` 0, demais tabelas fiscais 0, `audit_log` 2 (inalterado). Nenhuma nota ou operação real foi gravada.
- **Pendências:** a página só poderá gravar quando a RPC `create_note` da fase 3 existir; confirmar `compra = D`/`venda = C` com uma nota real antes da primeira escrita de produção.
- **Relatório completo:** `docs/fiscal/evidencias/migration-06-aplicacao-04dez2026/07-relatorio-aplicacao.md`.
