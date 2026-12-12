-- DayTrade-SwingTrade - Migration 11 (A2.57.3): protecoes server-side.
-- Candidato local. NAO aplicar no Supabase real sem autorizacao explicita.
-- Requer as migrations 01-10 aplicadas. A 11 nao altera os arquivos 01-10.
--
-- Objetivo:
--   * limite total de 1000 componentes por nota v3;
--   * soma exata de note_cost_items.amount_cents = notes.total_costs * 100;
--   * somente acoes a vista, origem manual e bruto positivo na RPC v3;
--   * IRRF apenas com net_treatment='separado';
--   * as mesmas invariantes no estado persistido ao fim da transacao,
--     inclusive para DML direto privilegiado;
--   * a fila deduplicada fiscal_internal.v3_hash_pending continua sendo a
--     unica validacao adiada por nota (A2.54 preservada).
--
-- Fora de escopo: calculo tributario, sincronizacao remota, futuros na v3.
-- Nao ha grant novo para anon, authenticated ou service_role. A unica
-- liberacao e a EXECUTE do wrapper create_note_v3 para authenticated, que ja
-- existia na funcao substituida.

-- ---------------------------------------------------------------------------
-- 0. Guarda de reexecucao
-- ---------------------------------------------------------------------------
do $$
declare
    v_objects text;
begin
    v_objects := concat_ws(', ',
        case when to_regprocedure(
            'fiscal.validate_note_server_invariants(uuid)') is not null
             then 'fiscal.validate_note_server_invariants' end,
        case when to_regprocedure(
            'fiscal.create_note_v3_impl(uuid,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,uuid,text,jsonb)') is not null
             then 'fiscal.create_note_v3_impl' end,
        case when to_regprocedure(
            'fiscal.guard_note_irrf_treatment()') is not null
             then 'fiscal.guard_note_irrf_treatment' end
    );
    if v_objects <> '' then
        raise exception
            'A2.57.3: objetos da Migration 11 ja existem (%). Nao reexecutar; reconcilie o ledger fiscal.schema_migrations e confira os checksums.',
            v_objects;
    end if;
end $$;

-- ---------------------------------------------------------------------------
-- 1. Contagem, soma de custos e invariantes do estado persistido
-- ---------------------------------------------------------------------------

create or replace function fiscal.v3_note_component_counts(p_note_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
    select jsonb_build_object(
        'cost_items', (select count(*) from fiscal.note_cost_items i
                        where i.note_id = p_note_id),
        'irrf', (select count(*) from fiscal.note_irrf i
                  where i.note_id = p_note_id),
        'irrf_groups', (select count(*) from fiscal.note_irrf_groups g
                         where g.note_id = p_note_id),
        'documents', (select count(*) from fiscal.note_documents d
                       where d.note_id = p_note_id),
        'position_groups', (select count(*) from fiscal.position_groups g
                             where g.note_id = p_note_id),
        'custody_transfers', (select count(*) from fiscal.custody_transfers c
                               where c.note_id = p_note_id),
        'allocations', (select count(*) from fiscal.note_cost_allocations a
                         where a.note_id = p_note_id)
    );
$$;

comment on function fiscal.v3_note_component_counts(uuid) is
  'Conta as sete colecoes cobertas por components_sha256. Nao conta trades, reviews nem position_adjustments.';

create or replace function fiscal.v3_note_component_total(p_note_id uuid)
returns bigint
language sql
stable
security definer
set search_path = ''
as $$
    select count(*)::bigint
      from (
        select 1 from fiscal.note_cost_items
         where note_id = p_note_id
        union all
        select 1 from fiscal.note_irrf
         where note_id = p_note_id
        union all
        select 1 from fiscal.note_irrf_groups
         where note_id = p_note_id
        union all
        select 1 from fiscal.note_documents
         where note_id = p_note_id
        union all
        select 1 from fiscal.position_groups
         where note_id = p_note_id
        union all
        select 1 from fiscal.custody_transfers
         where note_id = p_note_id
        union all
        select 1 from fiscal.note_cost_allocations
         where note_id = p_note_id
      ) componentes;
$$;

create or replace function fiscal.v3_note_cost_sum_cents(p_note_id uuid)
returns bigint
language sql
stable
security definer
set search_path = ''
as $$
    select coalesce(sum(i.amount_cents), 0)::bigint
      from fiscal.note_cost_items i
     where i.note_id = p_note_id;
$$;

-- Invariantes aplicadas ao estado persistido da nota v3. Executada pela fila
-- adiada (uma vez por nota no commit) e pelos testes de bypass.
create or replace function fiscal.validate_note_server_invariants(p_note_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_note        fiscal.notes%rowtype;
    v_total       bigint;
    v_cost_sum    bigint;
    v_expected    numeric;
    v_irrf_count  integer;
    v_counts      jsonb;
begin
    select * into v_note
      from fiscal.notes
     where id = p_note_id;
    if not found then
        return;
    end if;
    -- Notas v1/v2 preservam o contrato antigo. A 11 protege somente a v3.
    if (v_note.content ->> 'schema') is distinct from 'fiscal-nota-v3' then
        return;
    end if;

    v_counts := fiscal.v3_note_component_counts(p_note_id);
    v_total := fiscal.v3_note_component_total(p_note_id);
    if v_total > 1000 then
        raise exception 'Nota v3 tem % componentes; o limite total e 1000 (%).',
            v_total, v_counts
            using errcode = '23514';
    end if;

    v_cost_sum := fiscal.v3_note_cost_sum_cents(p_note_id);
    v_expected := (v_note.total_costs * 100)::numeric;
    if v_expected <> trunc(v_expected)
       or v_cost_sum::numeric is distinct from v_expected then
        raise exception 'Soma de note_cost_items.amount_cents (%) difere de notes.total_costs x 100 (%).',
            v_cost_sum, v_expected
            using errcode = '23514';
    end if;

    -- A fonte canonica da A2.57.2 e uma folha por custo. Subtotal e hierarquia
    -- duplicariam a soma e ficam bloqueados na v3 remota.
    if exists (
        select 1 from fiscal.note_cost_items i
         where i.note_id = p_note_id
           and (i.item_kind = 'subtotal' or i.parent_item_id is not null)
    ) then
        raise exception 'Nota v3 nao aceita custo subtotal nem hierarquia de custos.'
            using errcode = '23514';
    end if;

    if v_note.mode <> 'acoes_a_vista' then
        raise exception 'Nota v3 com mode=% nao e suportada para gravacao remota.',
            v_note.mode using errcode = '23514';
    end if;
    if v_note.gross_value is null or v_note.gross_value <= 0 then
        raise exception 'Nota v3 exige gross_value positivo.'
            using errcode = '23514';
    end if;
    if v_note.source <> 'manual' or v_note.source_import_id is not null then
        raise exception 'Nota v3 aceita somente source=manual sem source_import_id.'
            using errcode = '23514';
    end if;
    if (v_note.content -> 'header' ->> 'market') is distinct from 'a_vista' then
        raise exception 'Nota v3 exige market=a_vista no cabecalho.'
            using errcode = '23514';
    end if;
    if exists (
        select 1 from jsonb_array_elements(v_note.content -> 'lines') l
         where (l ->> 'market') is distinct from 'a_vista'
    ) then
        raise exception 'Nota v3 tem linha fora de market=a_vista.'
            using errcode = '23514';
    end if;
    if exists (
        select 1 from jsonb_array_elements(v_note.content -> 'lines') l
         where (l ->> 'tax_modality') not in ('comum', 'day_trade')
    ) then
        raise exception 'Nota v3 tem linha com modalidade nao classificada para gravacao remota.'
            using errcode = '23514';
    end if;
    if exists (
        select 1 from jsonb_array_elements(v_note.content -> 'lines') l
         where jsonb_typeof(l -> 'modality_original') <> 'null'
           and (l ->> 'modality_original') is distinct from (l ->> 'tax_modality')
    ) then
        raise exception 'Nota v3 tem modalidade original incoerente com a classificacao fiscal.'
            using errcode = '23514';
    end if;

    if v_note.irrf_section_status = 'ambiguo' then
        raise exception 'Secao IRRF ambigua nao e suportada na v3 remota.'
            using errcode = '23514';
    end if;

    select count(*) into v_irrf_count
      from fiscal.note_irrf i
     where i.note_id = p_note_id;

    if v_note.irrf_section_status = 'presente' and v_irrf_count = 0 then
        raise exception 'IRRF presente exige ao menos uma ocorrencia.'
            using errcode = '23514';
    end if;
    if v_note.irrf_section_status in ('ausente', 'nao_verificada')
       and v_irrf_count > 0 then
        raise exception 'IRRF % nao pode ter ocorrencias.', v_note.irrf_section_status
            using errcode = '23514';
    end if;
    if exists (
        select 1 from fiscal.note_irrf i
         where i.note_id = p_note_id
           and (i.net_treatment <> 'separado' or i.read_status = 'ambiguo')
    ) then
        raise exception 'IRRF v3 aceita somente net_treatment=separado e read_status nao ambiguo.'
            using errcode = '23514';
    end if;

    -- Instrumento remoto precisa existir e ser de mercado a vista (acao/FII/ETF/BDR).
    if exists (
        select 1
          from jsonb_array_elements(v_note.content -> 'lines') l
          left join fiscal.instruments inst
            on inst.ticker = upper(btrim(l ->> 'ticker'))
         where inst.id is null
            or inst.asset_category not in ('acao', 'fii', 'etf', 'bdr')
    ) then
        raise exception 'Nota v3 referencia instrumento desconhecido ou fora do mercado a vista.'
            using errcode = '23514';
    end if;

    if v_note.supersedes_id is null
       and v_note.note_lineage_id is distinct from v_note.id then
        raise exception 'Nota raiz v3 precisa ter note_lineage_id igual ao id.'
            using errcode = '23514';
    end if;
end;
$$;

comment on function fiscal.validate_note_server_invariants(uuid) is
  'A2.57.3: limite de 1000, soma de custos, mercado/modalidade, origem, bruto e IRRF sobre o estado persistido v3.';

revoke all on function fiscal.v3_note_component_counts(uuid) from public;
revoke all on function fiscal.v3_note_component_counts(uuid) from anon;
revoke all on function fiscal.v3_note_component_counts(uuid) from authenticated;
revoke all on function fiscal.v3_note_component_total(uuid) from public;
revoke all on function fiscal.v3_note_component_total(uuid) from anon;
revoke all on function fiscal.v3_note_component_total(uuid) from authenticated;
revoke all on function fiscal.v3_note_cost_sum_cents(uuid) from public;
revoke all on function fiscal.v3_note_cost_sum_cents(uuid) from anon;
revoke all on function fiscal.v3_note_cost_sum_cents(uuid) from authenticated;
revoke all on function fiscal.validate_note_server_invariants(uuid) from public;
revoke all on function fiscal.validate_note_server_invariants(uuid) from anon;
revoke all on function fiscal.validate_note_server_invariants(uuid) from authenticated;

-- A fila da A2.54 passa a validar tambem as invariantes da 11. A ordem e
-- deliberada: primeiro o contrato financeiro, depois o hash persistido.
create or replace function fiscal.validate_note_components_hash(p_note_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_payload text;
    v_hash    text;
    v_actual  text;
begin
    perform fiscal.validate_note_server_invariants(p_note_id);

    select n.components_payload_sha256, n.components_sha256
      into v_payload, v_hash
      from fiscal.notes n
     where n.id = p_note_id;
    if not found or v_payload is null then
        return; -- nota v2 ou legada sem contrato de componentes
    end if;
    v_actual := fiscal.v3_components_hash_persisted(p_note_id);
    if v_hash is null or v_hash is distinct from v_actual then
        raise exception 'Hash de componentes nao corresponde ao estado persistido da nota %.',
            p_note_id using errcode = 'P0001';
    end if;
end;
$$;

revoke all on function fiscal.validate_note_components_hash(uuid) from public;
revoke all on function fiscal.validate_note_components_hash(uuid) from anon;
revoke all on function fiscal.validate_note_components_hash(uuid) from authenticated;

-- ---------------------------------------------------------------------------
-- 2. Contrato de INSERT direto em notes e trades
-- ---------------------------------------------------------------------------

create or replace function fiscal.validate_note_insert_contract(p_note fiscal.notes)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_content jsonb := p_note.content;
    v_header  jsonb;
    v_summary jsonb;
    v_line    jsonb;
    v_gross   numeric;
begin
    -- Regras de novos registros, inclusive v1/v2. A origem de importacao fica
    -- bloqueada para TODOS os novos caminhos ate existir fluxo completo com
    -- document_imports/proveniencia verificavel; a v2 atual cria manual e
    -- continua compativel. As notas antigas nao sao revalidadas.
    if p_note.gross_value is null or p_note.gross_value <= 0 then
        raise exception 'Nota nova exige gross_value positivo.'
            using errcode = '23514';
    end if;
    if p_note.source <> 'manual' or p_note.source_import_id is not null then
        raise exception 'Nova nota aceita somente source=manual sem source_import_id.'
            using errcode = '23514';
    end if;

    if v_content is null
       or jsonb_typeof(v_content) <> 'object'
       or (v_content ->> 'schema') is distinct from 'fiscal-nota-v3' then
        return;
    end if;

    v_header := v_content -> 'header';
    v_summary := v_content -> 'summary';

    if p_note.mode <> 'acoes_a_vista' then
        raise exception 'Nota v3 aceita somente mode=acoes_a_vista.'
            using errcode = '23514';
    end if;
    if (v_header ->> 'market') is distinct from 'a_vista' then
        raise exception 'Nota v3 aceita somente market=a_vista.'
            using errcode = '23514';
    end if;
    if (v_header ->> 'source') is distinct from 'manual'
       or jsonb_typeof(v_header -> 'source_import_id') <> 'null' then
        raise exception 'Nota v3 aceita somente source=manual sem importacao.'
            using errcode = '23514';
    end if;

    v_gross := fiscal.note_number_field(v_summary, 'gross_value');
    if v_gross <= 0 then
        raise exception 'Nota v3 exige gross_value positivo.'
            using errcode = '23514';
    end if;
    if v_gross <> fiscal.note_number_field(v_summary, 'total_purchases')
                + fiscal.note_number_field(v_summary, 'total_sales') then
        raise exception 'gross_value v3 difere de purchases + sales.'
            using errcode = '23514';
    end if;

    if (v_header ->> 'irrf_section_status') = 'ambiguo' then
        raise exception 'Secao IRRF ambigua nao e suportada.'
            using errcode = '23514';
    end if;

    for v_line in select value from jsonb_array_elements(v_content -> 'lines')
    loop
        if (v_line ->> 'market') is distinct from 'a_vista' then
            raise exception 'Linha v3 fora de market=a_vista.'
                using errcode = '23514';
        end if;
        if (v_line ->> 'tax_modality') not in ('comum', 'day_trade') then
            raise exception 'Linha v3 com modalidade nao classificada.'
                using errcode = '23514';
        end if;
        if jsonb_typeof(v_line -> 'modality_original') <> 'null'
           and (v_line ->> 'modality_original') is distinct from
               (v_line ->> 'tax_modality') then
            raise exception 'Modalidade original v3 incoerente com a classificacao fiscal.'
                using errcode = '23514';
        end if;
        if (v_line ->> 'quantity')::numeric <= 0
           or (v_line ->> 'price')::numeric <= 0
           or (v_line ->> 'gross_value')::numeric <= 0 then
            raise exception 'Linha v3 exige quantidade, preco e bruto positivos.'
                using errcode = '23514';
        end if;
        if round((v_line ->> 'quantity')::numeric * (v_line ->> 'price')::numeric, 2)
           is distinct from (v_line ->> 'gross_value')::numeric then
            raise exception 'gross_value da linha v3 difere de quantidade x preco.'
                using errcode = '23514';
        end if;
    end loop;

    if exists (
        select 1
          from jsonb_array_elements(v_content -> 'lines') l
          left join fiscal.instruments inst
            on inst.ticker = upper(btrim(l ->> 'ticker'))
         where inst.id is null
            or inst.asset_category not in ('acao', 'fii', 'etf', 'bdr')
    ) then
        raise exception 'Nota v3 referencia instrumento desconhecido ou fora do mercado a vista.'
            using errcode = '23514';
    end if;
end;
$$;

create or replace function fiscal.guard_note_server_contract()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
    perform fiscal.validate_note_insert_contract(new);
    return new;
end;
$$;

drop trigger if exists notes_server_contract_guard on fiscal.notes;
create trigger notes_server_contract_guard
    before insert on fiscal.notes
    for each row execute function fiscal.guard_note_server_contract();

revoke all on function fiscal.validate_note_insert_contract(fiscal.notes) from public;
revoke all on function fiscal.validate_note_insert_contract(fiscal.notes) from anon;
revoke all on function fiscal.validate_note_insert_contract(fiscal.notes) from authenticated;
revoke all on function fiscal.guard_note_server_contract() from public;
revoke all on function fiscal.guard_note_server_contract() from anon;
revoke all on function fiscal.guard_note_server_contract() from authenticated;

create or replace function fiscal.guard_trade_v3_contract()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_schema text;
    v_category text;
begin
    if new.note_id is null then
        return new;
    end if;
    select n.content ->> 'schema'
      into v_schema
      from fiscal.notes n
     where n.id = new.note_id
       and n.owner_id = new.owner_id;
    if v_schema is distinct from 'fiscal-nota-v3' then
        return new;
    end if;

    if new.market is distinct from 'a_vista' then
        raise exception 'Linha de nota v3 exige market=a_vista.'
            using errcode = '23514';
    end if;
    if new.tax_modality not in ('comum', 'day_trade') then
        raise exception 'Linha de nota v3 exige tax_modality classificada.'
            using errcode = '23514';
    end if;

    select i.asset_category into v_category
      from fiscal.instruments i
     where i.id = new.instrument_id;
    if v_category not in ('acao', 'fii', 'etf', 'bdr') then
        raise exception 'Linha de nota v3 exige instrumento de mercado a vista.'
            using errcode = '23514';
    end if;
    return new;
end;
$$;

drop trigger if exists trades_v3_contract_guard on fiscal.trades;
create trigger trades_v3_contract_guard
    before insert or update on fiscal.trades
    for each row execute function fiscal.guard_trade_v3_contract();

revoke all on function fiscal.guard_trade_v3_contract() from public;
revoke all on function fiscal.guard_trade_v3_contract() from anon;
revoke all on function fiscal.guard_trade_v3_contract() from authenticated;

-- ---------------------------------------------------------------------------
-- 3. Controle de IRRF para novos registros e mudancas de tratamento
-- ---------------------------------------------------------------------------
-- A trigger atua em INSERT e em UPDATE das colunas de tratamento. Assim uma
-- linha legada ainda pode ter validation_status/confirmed_at atualizados, mas
-- nao pode nascer nem migrar para ja_deduzido/indeterminado/ambiguo.

create or replace function fiscal.guard_note_irrf_treatment()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
    if new.net_treatment is distinct from 'separado' then
        raise exception 'IRRF v3 aceita somente net_treatment=separado.'
            using errcode = '23514';
    end if;
    if new.read_status = 'ambiguo' then
        raise exception 'IRRF v3 nao aceita read_status ambiguo.'
            using errcode = '23514';
    end if;
    return new;
end;
$$;

drop trigger if exists note_irrf_treatment_guard on fiscal.note_irrf;
create trigger note_irrf_treatment_guard
    before insert or update of net_treatment, read_status on fiscal.note_irrf
    for each row execute function fiscal.guard_note_irrf_treatment();

revoke all on function fiscal.guard_note_irrf_treatment() from public;
revoke all on function fiscal.guard_note_irrf_treatment() from anon;
revoke all on function fiscal.guard_note_irrf_treatment() from authenticated;

-- ---------------------------------------------------------------------------
-- 4. Endurecimento do UPDATE interno de notes
-- ---------------------------------------------------------------------------
-- O GUC fiscal.v3_building continua sendo o marcador transacional usado pela
-- RPC, mas deixa de ser suficiente sozinho: a atualizacao de hash so e aceita
-- quando o papel efetivo nao e um papel de cliente. O cliente nao consegue
-- trocar current_user, entao o GUC manipulado nao abre caminho de UPDATE.

create or replace function fiscal.guard_note_update()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
    if auth.uid() is null then
        raise exception 'Contexto autenticado obrigatorio para alterar nota.'
            using errcode = '42501';
    end if;
    if old.owner_id is distinct from auth.uid()
       or new.owner_id is distinct from auth.uid() then
        raise exception 'Alteracao restrita ao dono da nota.'
            using errcode = '42501';
    end if;

    if current_setting('fiscal.v3_building', true) = 'on'
       and current_user not in ('authenticated', 'anon') then
        if (to_jsonb(new) - 'components_sha256'
                         - 'components_payload_sha256'
                         - 'updated_at')
           is distinct from
           (to_jsonb(old) - 'components_sha256'
                          - 'components_payload_sha256'
                          - 'updated_at') then
            raise exception 'Atualizacao interna v3 fora do escopo permitido.';
        end if;
        if new.components_sha256 is null
           or new.components_payload_sha256 is null
           or new.components_sha256 !~ '^[0-9a-f]{64}$'
           or new.components_payload_sha256 !~ '^[0-9a-f]{64}$' then
            raise exception 'Atualizacao interna v3 exige os dois hashes de 64 hex.'
                using errcode = '23514';
        end if;
        return new;
    end if;

    if (to_jsonb(new) - 'status' - 'updated_at' - 'irrf_section_status')
       is distinct from
       (to_jsonb(old) - 'status' - 'updated_at' - 'irrf_section_status') then
        raise exception 'Nota lancada e imutavel; corrija com uma nova versao.';
    end if;

    if new.status is distinct from old.status then
        if not (old.status = 'lancada' and new.status = 'substituida') then
            raise exception 'Transicao de situacao da nota nao permitida.';
        end if;
    end if;

    return new;
end;
$$;

revoke all on function fiscal.guard_note_update() from public;
revoke all on function fiscal.guard_note_update() from anon;
revoke all on function fiscal.guard_note_update() from authenticated;

-- ---------------------------------------------------------------------------
-- 5. RPC v3: pre-validacao antes de qualquer INSERT
-- ---------------------------------------------------------------------------
-- A funcao da Migration 10 e preservada integralmente como create_note_v3_impl.
-- O wrapper abaixo e o unico ponto com EXECUTE para authenticated. Assim a
-- validacao de payload ocorre antes de a implementacao gravar qualquer linha.

alter function fiscal.create_note_v3(
    uuid, jsonb, jsonb, jsonb, jsonb, jsonb, jsonb, jsonb, uuid, text, jsonb
) rename to create_note_v3_impl;

create or replace function fiscal.create_note_v3(
    p_client_id uuid,
    p_content jsonb,
    p_costs jsonb default '[]'::jsonb,
    p_irrf jsonb default '[]'::jsonb,
    p_irrf_groups jsonb default '[]'::jsonb,
    p_documents jsonb default '[]'::jsonb,
    p_position_groups jsonb default '[]'::jsonb,
    p_custody_transfers jsonb default '[]'::jsonb,
    p_supersedes_id uuid default null,
    p_correction_reason text default null,
    p_allocations jsonb default '[]'::jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_owner        uuid := auth.uid();
    v_header       jsonb;
    v_summary      jsonb;
    v_line         jsonb;
    v_item         jsonb;
    v_doc          jsonb;
    v_irrf         jsonb;
    v_total        integer;
    v_cost_sum     bigint := 0;
    v_expected     numeric;
    v_gross        numeric;
    v_irrf_count   integer;
begin
    if v_owner is null then
        raise exception 'Contexto autenticado obrigatorio para criar nota v3.'
            using errcode = '42501';
    end if;
    if p_client_id is null then
        raise exception 'client_id e obrigatorio.' using errcode = '22023';
    end if;
    if p_content is null or jsonb_typeof(p_content) <> 'object' then
        raise exception 'content v3 e obrigatorio.' using errcode = '22023';
    end if;
    if (p_content ->> 'schema') is distinct from 'fiscal-nota-v3' then
        raise exception 'create_note_v3 exige schema fiscal-nota-v3.'
            using errcode = '22023';
    end if;
    if jsonb_typeof(p_costs) <> 'array'
       or jsonb_typeof(p_irrf) <> 'array'
       or jsonb_typeof(p_irrf_groups) <> 'array'
       or jsonb_typeof(p_documents) <> 'array'
       or jsonb_typeof(p_position_groups) <> 'array'
       or jsonb_typeof(p_custody_transfers) <> 'array'
       or jsonb_typeof(p_allocations) <> 'array' then
        raise exception 'Colecoes v3 precisam ser arrays.' using errcode = '22023';
    end if;

    v_header  := p_content -> 'header';
    v_summary := p_content -> 'summary';

    -- Limite total antes de qualquer INSERT. A contagem inclui as sete
    -- colecoes do hash; nao inclui linhas, reviews nem position_adjustments.
    v_total := jsonb_array_length(p_costs)
             + jsonb_array_length(p_irrf)
             + jsonb_array_length(p_irrf_groups)
             + jsonb_array_length(p_documents)
             + jsonb_array_length(p_position_groups)
             + jsonb_array_length(p_custody_transfers)
             + jsonb_array_length(p_allocations);
    if v_total > 1000 then
        raise exception 'Nota v3 tem % componentes; o limite total e 1000.', v_total
            using errcode = '23514';
    end if;

    -- Soma canonica de custos, em centavos inteiros e sem float.
    for v_item in select value from jsonb_array_elements(p_costs)
    loop
        if jsonb_typeof(v_item -> 'amount_cents') not in ('null', 'number') then
            raise exception 'amount_cents do custo v3 precisa ser inteiro ou nulo.'
                using errcode = '22023';
        end if;
        if jsonb_typeof(v_item -> 'amount_cents') = 'number' then
            if (v_item ->> 'amount_cents')::numeric
               <> trunc((v_item ->> 'amount_cents')::numeric) then
                raise exception 'amount_cents do custo v3 precisa ser inteiro.'
                    using errcode = '22023';
            end if;
            v_cost_sum := v_cost_sum + (v_item ->> 'amount_cents')::bigint;
        end if;
        if jsonb_typeof(v_item -> 'import_row_id') <> 'null' then
            raise exception 'Origem manual nao aceita import_row_id em custos.'
                using errcode = '23514';
        end if;
    end loop;

    v_expected := fiscal.note_number_field(v_summary, 'total_costs') * 100;
    if v_expected <> trunc(v_expected)
       or v_cost_sum::numeric is distinct from v_expected then
        raise exception 'Soma dos custos (%) difere de total_costs x 100 (%).',
            v_cost_sum, v_expected
            using errcode = '23514';
    end if;

    if (v_header ->> 'mode') is distinct from 'acoes_a_vista' then
        raise exception 'Nota v3 aceita somente mode=acoes_a_vista.'
            using errcode = '23514';
    end if;
    if (v_header ->> 'market') is distinct from 'a_vista' then
        raise exception 'Nota v3 aceita somente market=a_vista.'
            using errcode = '23514';
    end if;
    if (v_header ->> 'source') is distinct from 'manual'
       or jsonb_typeof(v_header -> 'source_import_id') <> 'null' then
        raise exception 'Nota v3 aceita somente source=manual sem importacao.'
            using errcode = '23514';
    end if;
    if (v_header ->> 'irrf_section_status') = 'ambiguo' then
        raise exception 'Secao IRRF ambigua nao e suportada.'
            using errcode = '23514';
    end if;

    v_gross := fiscal.note_number_field(v_summary, 'gross_value');
    if v_gross <= 0 then
        raise exception 'Nota v3 exige gross_value positivo.'
            using errcode = '23514';
    end if;
    if v_gross <> fiscal.note_number_field(v_summary, 'total_purchases')
                + fiscal.note_number_field(v_summary, 'total_sales') then
        raise exception 'gross_value v3 difere de purchases + sales.'
            using errcode = '23514';
    end if;

    for v_line in select value from jsonb_array_elements(p_content -> 'lines')
    loop
        if (v_line ->> 'market') is distinct from 'a_vista' then
            raise exception 'Linha v3 fora de market=a_vista.'
                using errcode = '23514';
        end if;
        if (v_line ->> 'tax_modality') not in ('comum', 'day_trade') then
            raise exception 'Linha v3 com modalidade nao classificada para gravacao remota.'
                using errcode = '23514';
        end if;
        if jsonb_typeof(v_line -> 'modality_original') <> 'null'
           and (v_line ->> 'modality_original') is distinct from
               (v_line ->> 'tax_modality') then
            raise exception 'Modalidade original v3 incoerente com a classificacao fiscal.'
                using errcode = '23514';
        end if;
        if (v_line ->> 'quantity')::numeric <= 0
           or (v_line ->> 'price')::numeric <= 0
           or (v_line ->> 'gross_value')::numeric <= 0 then
            raise exception 'Linha v3 exige quantidade, preco e bruto positivos.'
                using errcode = '23514';
        end if;
    end loop;

    v_irrf_count := jsonb_array_length(p_irrf);
    if (v_header ->> 'irrf_section_status') = 'presente' and v_irrf_count = 0 then
        raise exception 'IRRF presente exige ao menos uma ocorrencia.'
            using errcode = '23514';
    end if;
    if (v_header ->> 'irrf_section_status') in ('ausente', 'nao_verificada')
       and v_irrf_count > 0 then
        raise exception 'IRRF % nao pode ter ocorrencias.', v_header ->> 'irrf_section_status'
            using errcode = '23514';
    end if;
    for v_irrf in select value from jsonb_array_elements(p_irrf)
    loop
        if (v_irrf ->> 'net_treatment') is distinct from 'separado' then
            raise exception 'IRRF v3 aceita somente net_treatment=separado.'
                using errcode = '23514';
        end if;
        if (v_irrf ->> 'read_status') = 'ambiguo' then
            raise exception 'IRRF v3 nao aceita read_status ambiguo.'
                using errcode = '23514';
        end if;
        if (v_irrf ->> 'tax_modality') not in ('comum', 'day_trade') then
            raise exception 'IRRF v3 exige modalidade classificada.'
                using errcode = '23514';
        end if;
        if jsonb_typeof(v_irrf -> 'import_row_id') <> 'null' then
            raise exception 'Origem manual nao aceita import_row_id em IRRF.'
                using errcode = '23514';
        end if;
    end loop;

    -- Documentos manuais nao podem carregar importacao de origem.
    for v_doc in select value from jsonb_array_elements(p_documents)
    loop
        if jsonb_typeof(v_doc -> 'import_id') <> 'null' then
            raise exception 'Nota manual nao aceita documento com import_id.'
                using errcode = '23514';
        end if;
    end loop;

    -- Instrumentos existentes precisam ser de mercado a vista. Ausente sera
    -- tratado pela implementacao com P0002 (instrumento nao cadastrado).
    if exists (
        select 1
          from jsonb_array_elements(p_content -> 'lines') l
          join fiscal.instruments inst
            on inst.ticker = upper(btrim(l ->> 'ticker'))
         where inst.asset_category not in ('acao', 'fii', 'etf', 'bdr')
    ) then
        raise exception 'Nota v3 referencia instrumento fora do mercado a vista.'
            using errcode = '23514';
    end if;

    return fiscal.create_note_v3_impl(
        p_client_id, p_content, p_costs, p_irrf, p_irrf_groups,
        p_documents, p_position_groups, p_custody_transfers,
        p_supersedes_id, p_correction_reason, p_allocations);
end;
$$;

comment on function fiscal.create_note_v3(
    uuid, jsonb, jsonb, jsonb, jsonb, jsonb, jsonb, jsonb, uuid, text, jsonb
) is
  'A2.57.3: pre-valida limite/custos/mercado/origem/IRRF antes de chamar create_note_v3_impl; SECURITY DEFINER com search_path vazio.';

revoke all on function fiscal.create_note_v3_impl(
    uuid, jsonb, jsonb, jsonb, jsonb, jsonb, jsonb, jsonb, uuid, text, jsonb
) from public;
revoke all on function fiscal.create_note_v3_impl(
    uuid, jsonb, jsonb, jsonb, jsonb, jsonb, jsonb, jsonb, uuid, text, jsonb
) from anon;
revoke all on function fiscal.create_note_v3_impl(
    uuid, jsonb, jsonb, jsonb, jsonb, jsonb, jsonb, jsonb, uuid, text, jsonb
) from authenticated;
do $$
begin
    if exists (select 1 from pg_roles where rolname = 'service_role') then
        execute 'revoke all on function fiscal.create_note_v3_impl('
             || 'uuid,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,uuid,text,jsonb) '
             || 'from service_role';
    end if;
end $$;

revoke all on function fiscal.create_note_v3(
    uuid, jsonb, jsonb, jsonb, jsonb, jsonb, jsonb, jsonb, uuid, text, jsonb
) from public;
revoke all on function fiscal.create_note_v3(
    uuid, jsonb, jsonb, jsonb, jsonb, jsonb, jsonb, jsonb, uuid, text, jsonb
) from anon;
grant execute on function fiscal.create_note_v3(
    uuid, jsonb, jsonb, jsonb, jsonb, jsonb, jsonb, jsonb, uuid, text, jsonb
) to authenticated;

-- ---------------------------------------------------------------------------
-- 6. Reafirmacao de privilegios (nenhum grant novo)
-- ---------------------------------------------------------------------------
revoke all on schema fiscal_internal from public;
revoke all on schema fiscal_internal from anon;
revoke all on schema fiscal_internal from authenticated;
revoke all on fiscal_internal.v3_hash_pending from public;
revoke all on fiscal_internal.v3_hash_pending from anon;
revoke all on fiscal_internal.v3_hash_pending from authenticated;
revoke all on function fiscal_internal.enqueue_components_hash(uuid) from public;
revoke all on function fiscal_internal.enqueue_components_hash(uuid) from anon;
revoke all on function fiscal_internal.enqueue_components_hash(uuid) from authenticated;
revoke all on function fiscal_internal.validate_pending_components_hash() from public;
revoke all on function fiscal_internal.validate_pending_components_hash() from anon;
revoke all on function fiscal_internal.validate_pending_components_hash() from authenticated;

-- Os componentes continuam sem DML direto para authenticated (A2.52).
revoke insert, update, delete on
    fiscal.position_groups,
    fiscal.note_cost_items,
    fiscal.note_cost_item_reviews,
    fiscal.note_cost_allocations,
    fiscal.note_irrf_groups,
    fiscal.note_irrf,
    fiscal.note_documents,
    fiscal.custody_transfers
    from authenticated;

-- ---------------------------------------------------------------------------
-- 7. Comentarios operacionais
-- ---------------------------------------------------------------------------
comment on function fiscal.guard_note_irrf_treatment() is
  'A2.57.3: novos IRRF e mudancas de tratamento exigem net_treatment=separado e read_status nao ambiguo.';
