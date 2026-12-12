-- DayTrade-SwingTrade - Migration 10 (A2.46/A2.54): endurecimento de integridade.
-- Candidato local. NAO aplicar no Supabase real sem autorizacao explicita.
-- Requer as migrations 01-09 aplicadas. A Migration 09 permanece intacta.
-- A2.54: fila interna deduplicada por (xid, note_id); uma validacao do hash
-- por nota no fluxo normal, sem O(N^2).
--
-- Correcoes:
--   * hash canonico de conteudo + componentes (P1-02);
--   * replay concorrente e conflitos de unique (P1-01);
--   * import_rows aceitas imutaveis (P1-03);
--   * diagnostico de duplicidades de identidade (P1-04);
--   * allowlists/limites dos arrays auxiliares (P2-01);
--   * precisao monetaria e reconciliacao de linhas (P2-02/P2-03);
--   * IRRF: identidade, estados e secao (P2-04/P2-07);
--   * current_review_id no mesmo item (P2-05);
--   * pernas de transferencia conferidas contra o cabecalho (P2-06);
--   * subtotais fora da conciliacao financeira (P2-08);
--   * linhagem de nota (P2-09);
--   * referencias documentais coerentes (P2-10).
--
-- Nao calcula tributo, posicao fiscal, retencao ou compensacao.

-- ---------------------------------------------------------------------------
-- 0. Guarda de reexecucao
-- ---------------------------------------------------------------------------
do $$
declare
    v_objects text;
begin
    v_objects := concat_ws(', ',
        case when exists (
            select 1 from information_schema.columns
             where table_schema = 'fiscal' and table_name = 'notes'
               and column_name = 'components_sha256')
             then 'fiscal.notes.components_sha256' end,
        case when to_regclass('fiscal.notes_identity_conflicts') is not null
             then 'fiscal.notes_identity_conflicts' end,
        case when to_regprocedure('fiscal.validate_note_content_v3_hardened(jsonb)') is not null
             then 'fiscal.validate_note_content_v3_hardened' end,
        case when to_regclass('fiscal_internal.v3_hash_pending') is not null
             then 'fiscal_internal.v3_hash_pending' end
    );
    if v_objects <> '' then
        raise exception
            'A2.50: objetos da Migration 10 ja existem (%). Nao reexecutar; reconcilie o ledger fiscal.schema_migrations e confira os checksums antes de qualquer recuperacao.',
            v_objects;
    end if;
end $$;

-- A2.52: a 10 depende do planejador de custos criado pela 09 corrigida.
do $$
begin
    if to_regprocedure('fiscal.v3_cost_plan(jsonb)') is null then
        raise exception
            'A2.52: Migration 09 incompativel; fiscal.v3_cost_plan nao existe. Reconstrua a 09 corrigida antes da 10.';
    end if;
end $$;

-- ---------------------------------------------------------------------------
-- 1. Hash completo e diagnostico de identidade
-- ---------------------------------------------------------------------------

alter table fiscal.notes
    add column if not exists components_sha256 text;

-- A2.52: fingerprint do payload v3, usado somente para idempotencia/replay.
-- components_sha256 passa a ser o hash do estado persistido dos componentes.
alter table fiscal.notes
    add column if not exists components_payload_sha256 text;

alter table fiscal.notes
    drop constraint if exists notes_components_sha256_format;
alter table fiscal.notes
    add constraint notes_components_sha256_format
    check (components_sha256 is null or components_sha256 ~ '^[0-9a-f]{64}$')
    not valid;

alter table fiscal.notes
    drop constraint if exists notes_components_payload_sha256_format;
alter table fiscal.notes
    add constraint notes_components_payload_sha256_format
    check (components_payload_sha256 is null
           or components_payload_sha256 ~ '^[0-9a-f]{64}$')
    not valid;

-- A2.52: colunas de linhagem dos componentes, para reconstruir o hash a partir
-- das tabelas normalizadas. ADD IF NOT EXISTS torna a 10 robusta a um 09 local
-- criado antes desta rodada de correcao.
alter table fiscal.position_groups add column if not exists note_id uuid;
alter table fiscal.position_groups add column if not exists group_key text;
alter table fiscal.note_irrf_groups add column if not exists group_key text;
alter table fiscal.custody_transfers add column if not exists note_id uuid;

create unique index if not exists position_groups_note_group_uq
    on fiscal.position_groups (note_id, group_key)
    where note_id is not null and group_key is not null;
create unique index if not exists note_irrf_groups_note_group_uq
    on fiscal.note_irrf_groups (note_id, group_key)
    where group_key is not null;
create index if not exists custody_transfers_note_idx
    on fiscal.custody_transfers (note_id)
    where note_id is not null;

-- A2.54: indices para a reconstrucao do hash por nota. Sem eles, cada
-- validacao varre as tabelas inteiras e o custo multi-nota volta a ser O(N^2).
create index if not exists note_irrf_note_idx
    on fiscal.note_irrf (note_id);
create index if not exists note_cost_allocations_note_idx
    on fiscal.note_cost_allocations (note_id);
create index if not exists position_groups_note_idx
    on fiscal.position_groups (note_id)
    where note_id is not null;
create index if not exists note_irrf_groups_note_idx
    on fiscal.note_irrf_groups (note_id);

-- A obrigatoriedade e de INSERT v3, nao de UPDATE de nota v3 legada sem hash.
-- O gatilho notes_v3_hardened_guard passa a exigir o hash em INSERT.
alter table fiscal.notes
    drop constraint if exists notes_components_sha256_required;

create or replace view fiscal.notes_identity_conflicts
with (security_invoker = true)
as
with base as (
    select owner_id, broker_id, account_id, trade_date, note_number,
           note_sheet, id, created_at
      from fiscal.notes
     where status = 'lancada'
), conflict_keys as (
    select distinct b.owner_id, b.broker_id, b.trade_date, b.note_number, b.note_sheet
      from base b
     where exists (
         select 1 from base m
          where m.id is distinct from b.id
            and m.owner_id = b.owner_id
            and m.broker_id = b.broker_id
            and m.trade_date = b.trade_date
            and m.note_number = b.note_number
            and m.note_sheet = b.note_sheet
            and (b.account_id is null or m.account_id is null
                 or b.account_id = m.account_id)
     )
)
select b.owner_id,
       b.broker_id,
       case when count(*) filter (where b.account_id is null) > 0
            then null
            when count(distinct b.account_id) = 1
            then (array_agg(b.account_id order by b.created_at))[1]
            else null end as account_id,
       b.trade_date,
       b.note_number,
       b.note_sheet,
       count(*)::bigint as note_count,
       array_agg(b.id order by b.created_at) as note_ids
  from base b
  join conflict_keys k
    on k.owner_id = b.owner_id
   and k.broker_id = b.broker_id
   and k.trade_date = b.trade_date
   and k.note_number = b.note_number
   and k.note_sheet = b.note_sheet
 group by b.owner_id, b.broker_id, b.trade_date, b.note_number, b.note_sheet
having count(*) > 1;

comment on view fiscal.notes_identity_conflicts is
  'Diagnostico de duplicidades que impediriam notes_identity_uq; nao deduplica.';

grant select on fiscal.notes_identity_conflicts to authenticated;
revoke all on fiscal.notes_identity_conflicts from anon;
revoke all on fiscal.notes_identity_conflicts from public;

-- ---------------------------------------------------------------------------
-- 2. Import rows aceitas imutaveis
-- ---------------------------------------------------------------------------

create or replace function fiscal.guard_import_row_mutation()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
    if tg_op = 'DELETE' and old.status = 'aceita' then
        raise exception 'Linha de importacao aceita nao pode ser excluida.'
            using errcode = '22023';
    end if;
    if tg_op = 'UPDATE' and old.status = 'aceita' then
        if (to_jsonb(new) - 'reviewed_at' - 'reviewed_by')
           is distinct from
           (to_jsonb(old) - 'reviewed_at' - 'reviewed_by') then
            raise exception 'Linha de importacao aceita e imutavel; use nova revisao.'
                using errcode = '22023';
        end if;
    end if;
    return coalesce(new, old);
end;
$$;

drop trigger if exists import_rows_immutable_guard on fiscal.import_rows;
create trigger import_rows_immutable_guard
    before update or delete on fiscal.import_rows
    for each row execute function fiscal.guard_import_row_mutation();

-- ---------------------------------------------------------------------------
-- 3. Custos: review do mesmo item e subtotal fora da conciliacao
-- ---------------------------------------------------------------------------

alter table fiscal.note_cost_item_reviews
    drop constraint if exists note_cost_item_reviews_id_item_owner_uq;
alter table fiscal.note_cost_item_reviews
    add constraint note_cost_item_reviews_id_item_owner_uq
    unique (id, cost_item_id, owner_id);

alter table fiscal.note_cost_items
    drop constraint if exists note_cost_items_current_review_same_item_fk;
alter table fiscal.note_cost_items
    add constraint note_cost_items_current_review_same_item_fk
    foreign key (current_review_id, id, owner_id)
    references fiscal.note_cost_item_reviews (id, cost_item_id, owner_id)
    not valid;

alter table fiscal.note_cost_items
    drop constraint if exists note_cost_items_subtotal_treatment;
alter table fiscal.note_cost_items
    add constraint note_cost_items_subtotal_treatment
    check (item_kind <> 'subtotal'
           or (financial_reconciliation_treatment in ('nao_aplicavel', 'nao_incluir')
               and tax_cost_treatment in ('nao_elegivel', 'pendente_validacao')))
    not valid;

-- ---------------------------------------------------------------------------
-- 4. IRRF: estados, identidade e secao
-- ---------------------------------------------------------------------------

alter table fiscal.note_irrf
    drop constraint if exists note_irrf_read_status_values;
alter table fiscal.note_irrf
    add constraint note_irrf_read_status_values
    check (
        (read_status = 'presente_sem_valor'
         and document_value_cents is null
         and document_base_cents is null
         and calculated_value_cents is null
         and withheld_value_cents is null
         and compensable_balance_cents is null)
        or (read_status = 'identificado'
            and (document_value_cents is not null or document_base_cents is not null))
        or read_status = 'ambiguo'
    )
    not valid;

alter table fiscal.note_irrf
    drop constraint if exists note_irrf_confirmed_status;
alter table fiscal.note_irrf
    add constraint note_irrf_confirmed_status
    check (validation_status <> 'confirmado' or read_status = 'identificado')
    not valid;

create or replace function fiscal.guard_note_irrf_update()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
    if new.note_id is distinct from old.note_id
       or new.owner_id is distinct from old.owner_id
       or new.source_kind is distinct from old.source_kind
       or new.source_item_key is distinct from old.source_item_key
       or new.import_row_id is distinct from old.import_row_id
       or new.evidence_document_id is distinct from old.evidence_document_id
       or new.trade_id is distinct from old.trade_id then
        raise exception 'Identidade documental do IRRF e imutavel; registre nova ocorrencia.'
            using errcode = '22023';
    end if;
    return new;
end;
$$;

drop trigger if exists note_irrf_identity_guard on fiscal.note_irrf;
create trigger note_irrf_identity_guard
    before update on fiscal.note_irrf
    for each row execute function fiscal.guard_note_irrf_update();

-- Referencias de importacao/evidencia coerentes com a nota.
create or replace function fiscal.check_note_import_reference()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
declare
    v_note_id    uuid;
    v_owner_id   uuid;
    v_import_id  uuid;
    v_document   uuid;
    v_evidence   uuid;
    v_source_import uuid;
begin
    v_note_id  := (to_jsonb(new) ->> 'note_id')::uuid;
    v_owner_id := (to_jsonb(new) ->> 'owner_id')::uuid;
    v_import_id := nullif(to_jsonb(new) ->> 'import_row_id', '')::uuid;
    v_evidence := nullif(to_jsonb(new) ->> 'evidence_document_id', '')::uuid;

    if v_import_id is not null then
        select ir.import_id
        into v_import_id
        from fiscal.import_rows ir
        where ir.id = v_import_id and ir.owner_id = v_owner_id;
        if not found then
            raise exception 'import_row_id nao existe para este proprietario.'
                using errcode = '22023';
        end if;
        select di.document_id into v_document
        from fiscal.document_imports di
        where di.id = v_import_id and di.owner_id = v_owner_id;
        if not found then
            raise exception 'importacao do import_row_id nao existe.'
                using errcode = '22023';
        end if;
        select n.source_import_id into v_source_import
        from fiscal.notes n where n.id = v_note_id and n.owner_id = v_owner_id;
        if not exists (
            select 1 from fiscal.note_documents nd
            where nd.note_id = v_note_id
              and nd.owner_id = v_owner_id
              and nd.document_id = v_document
        ) then
            raise exception 'import_row_id nao pertence a documento vinculado a nota.'
                using errcode = '22023';
        end if;
        if v_source_import is not null and v_source_import is distinct from v_import_id then
            raise exception 'import_row_id nao pertence a importacao de origem da nota.'
                using errcode = '22023';
        end if;
    end if;

    if v_evidence is not null and not exists (
        select 1 from fiscal.note_documents nd
        where nd.note_id = v_note_id
          and nd.owner_id = v_owner_id
          and nd.document_id = v_evidence
    ) then
        raise exception 'evidence_document_id nao esta vinculado a nota.'
            using errcode = '22023';
    end if;
    return null;
end;
$$;

drop trigger if exists note_cost_items_import_ref_check on fiscal.note_cost_items;
create constraint trigger note_cost_items_import_ref_check
    after insert or update on fiscal.note_cost_items
    deferrable initially deferred
    for each row execute function fiscal.check_note_import_reference();

drop trigger if exists note_irrf_import_ref_check on fiscal.note_irrf;
create constraint trigger note_irrf_import_ref_check
    after insert or update on fiscal.note_irrf
    deferrable initially deferred
    for each row execute function fiscal.check_note_import_reference();

-- ---------------------------------------------------------------------------
-- 5. Transferencias: custo das pernas igual ao cabecalho
-- ---------------------------------------------------------------------------

create or replace function fiscal.check_transfer_legs_for_transfer(p_transfer uuid)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
declare
    v_count    integer;
    v_qty      numeric;
    v_cost     numeric;
    v_cost_null integer;
    v_head     fiscal.custody_transfers%rowtype;
begin
    if p_transfer is null then
        return;
    end if;
    select * into v_head from fiscal.custody_transfers where id = p_transfer;
    if not found then
        return;
    end if;

    select count(*), coalesce(sum(quantity_delta), 0),
           coalesce(sum(cost_delta), 0),
           count(*) filter (where cost_delta is null)
    into v_count, v_qty, v_cost, v_cost_null
    from fiscal.position_adjustments
    where transfer_id = p_transfer;

    if v_count <> 2 then
        raise exception 'Transferencia % precisa de exatamente duas pernas.', p_transfer;
    end if;
    if v_qty <> 0 then
        raise exception 'Transferencia %: soma de quantidade deve ser zero.', p_transfer;
    end if;
    if not exists (
        select 1 from fiscal.position_adjustments pa
        where pa.transfer_id = p_transfer
          and pa.leg_role = 'saida'
          and pa.account_id = v_head.from_account_id
          and pa.instrument_id = v_head.instrument_id
          and pa.quantity_delta = -v_head.quantity
    ) or not exists (
        select 1 from fiscal.position_adjustments pa
        where pa.transfer_id = p_transfer
          and pa.leg_role = 'entrada'
          and pa.account_id = v_head.to_account_id
          and pa.instrument_id = v_head.instrument_id
          and pa.quantity_delta = v_head.quantity
    ) then
        raise exception 'Transferencia %: pernas nao correspondem a origem/destino/instrumento/quantidade.', p_transfer;
    end if;

    if v_cost_null > 0 then
        if v_cost_null <> 2 then
            raise exception 'Transferencia %: custo das pernas deve ser todo nulo ou todo identificado.', p_transfer;
        end if;
        if v_head.cost_status = 'identificado' then
            raise exception 'Transferencia %: custo identificado exige pernas com custo.', p_transfer;
        end if;
    elsif v_cost <> 0 then
        raise exception 'Transferencia %: soma de custo deve ser zero.', p_transfer;
    end if;

    if v_head.cost_status = 'identificado' then
        if not exists (
            select 1 from fiscal.position_adjustments pa
            where pa.transfer_id = p_transfer
              and pa.leg_role = 'saida'
              and pa.cost_delta = -v_head.transferred_cost_basis_cents
        ) or not exists (
            select 1 from fiscal.position_adjustments pa
            where pa.transfer_id = p_transfer
              and pa.leg_role = 'entrada'
              and pa.cost_delta = v_head.transferred_cost_basis_cents
        ) then
            raise exception 'Transferencia %: pernas nao carregam o custo transportado do cabecalho.', p_transfer;
        end if;
    end if;
end;
$$;

create or replace function fiscal.check_transfer_legs()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
    if tg_table_name = 'custody_transfers' then
        perform fiscal.check_transfer_legs_for_transfer(new.id);
        return null;
    end if;

    if tg_op in ('UPDATE', 'DELETE') then
        perform fiscal.check_transfer_legs_for_transfer(old.transfer_id);
    end if;
    if tg_op = 'INSERT'
       or (tg_op = 'UPDATE' and new.transfer_id is distinct from old.transfer_id) then
        perform fiscal.check_transfer_legs_for_transfer(new.transfer_id);
    end if;
    return null;
end;
$$;

-- ---------------------------------------------------------------------------
-- 6. Validacoes monetarias, colecoes e reconciliacao
-- ---------------------------------------------------------------------------

create or replace function fiscal.money_2_ok(value numeric)
returns boolean
language sql
immutable
set search_path = ''
as $$
    select value is null or value = round(value, 2);
$$;

create or replace function fiscal.v3_reject_unknown_keys(
    p_obj jsonb, p_allowed text[], p_context text
)
returns void
language plpgsql
immutable
set search_path = ''
as $$
begin
    if p_obj is null or jsonb_typeof(p_obj) <> 'object' then
        raise exception '% precisa ser objeto.', p_context;
    end if;
    if exists (
        select 1 from jsonb_object_keys(p_obj) k
        where not (k = any (p_allowed))
    ) then
        raise exception '% tem chave desconhecida.', p_context;
    end if;
end;
$$;

create or replace function fiscal.v3_validate_collections(
    p_costs jsonb,
    p_irrf jsonb,
    p_irrf_groups jsonb,
    p_documents jsonb,
    p_position_groups jsonb,
    p_custody_transfers jsonb,
    p_allocations jsonb
)
returns void
language plpgsql
immutable
set search_path = ''
as $$
declare
    v_item jsonb;
    v_allowed_costs text[] := array[
        'item_key','item_kind','original_label','normalized_code','section',
        'line_number','parent_key','amount_cents','direction','read_status',
        'financial_reconciliation_treatment','tax_cost_treatment','source_text',
        'justification','documentary_reference','normative_reference','import_row_id'];
    v_allowed_irrf text[] := array[
        'source_kind','source_item_key','tax_modality','read_status',
        'document_value_cents','document_base_cents','calculated_value_cents',
        'withheld_value_cents','compensable_balance_cents','net_treatment',
        'group_key','import_row_id','evidence_document_id','trade_line_number'];
    v_allowed_groups text[] := array['group_key','status'];
    v_allowed_docs text[] := array['document_id','role','import_id','notes'];
    v_allowed_positions text[] := array[
        'group_key','ticker','lot_type','operational_strategy','status','notes'];
    v_allowed_transfers text[] := array[
        'from_account_id','to_account_id','ticker','quantity',
        'transferred_cost_basis_cents','cost_status','transfer_fee_item_key',
        'effective_date','document_id','status','reason'];
    v_allowed_allocations text[] := array[
        'cost_item_key','trade_line_number','allocation_purpose',
        'amount_cents','justification','status'];
    v_total_bytes bigint;
begin
    if jsonb_typeof(p_costs) <> 'array'
       or jsonb_typeof(p_irrf) <> 'array'
       or jsonb_typeof(p_irrf_groups) <> 'array'
       or jsonb_typeof(p_documents) <> 'array'
       or jsonb_typeof(p_position_groups) <> 'array'
       or jsonb_typeof(p_custody_transfers) <> 'array'
       or jsonb_typeof(p_allocations) <> 'array' then
        raise exception 'Colecoes v3 precisam ser arrays.';
    end if;

    if jsonb_array_length(p_costs) > 2000
       or jsonb_array_length(p_irrf) > 2000
       or jsonb_array_length(p_irrf_groups) > 200
       or jsonb_array_length(p_documents) > 50
       or jsonb_array_length(p_position_groups) > 100
       or jsonb_array_length(p_custody_transfers) > 100
       or jsonb_array_length(p_allocations) > 2000 then
        raise exception 'Colecao v3 excede o limite de itens.';
    end if;

    v_total_bytes := octet_length(p_costs::text)
                   + octet_length(p_irrf::text)
                   + octet_length(p_irrf_groups::text)
                   + octet_length(p_documents::text)
                   + octet_length(p_position_groups::text)
                   + octet_length(p_custody_transfers::text)
                   + octet_length(p_allocations::text);
    if v_total_bytes > 2097152 then
        raise exception 'Colecoes v3 excedem 2 MiB.';
    end if;

    for v_item in select value from jsonb_array_elements(p_costs)
    loop
        perform fiscal.v3_reject_unknown_keys(v_item, v_allowed_costs, 'p_costs');
        if not (v_item ? 'item_key' and v_item ? 'item_kind'
                and v_item ? 'original_label' and v_item ? 'read_status'
                and v_item ? 'financial_reconciliation_treatment'
                and v_item ? 'tax_cost_treatment') then
            raise exception 'p_costs tem campo obrigatorio ausente.';
        end if;
    end loop;

    for v_item in select value from jsonb_array_elements(p_irrf)
    loop
        perform fiscal.v3_reject_unknown_keys(v_item, v_allowed_irrf, 'p_irrf');
        if not (v_item ? 'source_kind' and v_item ? 'read_status'
                and v_item ? 'tax_modality' and v_item ? 'net_treatment') then
            raise exception 'p_irrf tem campo obrigatorio ausente.';
        end if;
    end loop;

    for v_item in select value from jsonb_array_elements(p_irrf_groups)
    loop
        perform fiscal.v3_reject_unknown_keys(v_item, v_allowed_groups, 'p_irrf_groups');
        if not (v_item ? 'group_key') then
            raise exception 'p_irrf_groups tem group_key ausente.';
        end if;
    end loop;

    for v_item in select value from jsonb_array_elements(p_documents)
    loop
        perform fiscal.v3_reject_unknown_keys(v_item, v_allowed_docs, 'p_documents');
        if not (v_item ? 'document_id' and v_item ? 'role') then
            raise exception 'p_documents tem campo obrigatorio ausente.';
        end if;
    end loop;

    for v_item in select value from jsonb_array_elements(p_position_groups)
    loop
        perform fiscal.v3_reject_unknown_keys(v_item, v_allowed_positions, 'p_position_groups');
        if not (v_item ? 'group_key' and v_item ? 'ticker'
                and v_item ? 'lot_type' and v_item ? 'operational_strategy') then
            raise exception 'p_position_groups tem campo obrigatorio ausente.';
        end if;
    end loop;

    for v_item in select value from jsonb_array_elements(p_custody_transfers)
    loop
        perform fiscal.v3_reject_unknown_keys(v_item, v_allowed_transfers, 'p_custody_transfers');
        if not (v_item ? 'from_account_id' and v_item ? 'to_account_id'
                and v_item ? 'ticker' and v_item ? 'quantity'
                and v_item ? 'effective_date' and v_item ? 'reason') then
            raise exception 'p_custody_transfers tem campo obrigatorio ausente.';
        end if;
    end loop;

    for v_item in select value from jsonb_array_elements(p_allocations)
    loop
        perform fiscal.v3_reject_unknown_keys(v_item, v_allowed_allocations, 'p_allocations');
        if not (v_item ? 'cost_item_key' and v_item ? 'trade_line_number'
                and v_item ? 'allocation_purpose' and v_item ? 'amount_cents'
                and v_item ? 'justification') then
            raise exception 'p_allocations tem campo obrigatorio ausente.';
        end if;
    end loop;
end;
$$;

create or replace function fiscal.v3_components_hash(
    p_costs jsonb, p_irrf jsonb, p_irrf_groups jsonb,
    p_documents jsonb, p_position_groups jsonb,
    p_custody_transfers jsonb, p_allocations jsonb
)
returns text
language sql
immutable
set search_path = ''
as $$
    select fiscal.sha256_text(
        fiscal.canonical_jsonb(jsonb_build_object(
            'costs', coalesce((
                select jsonb_agg(x order by x ->> 'item_key')
                  from jsonb_array_elements(p_costs) x
            ), '[]'::jsonb),
            'irrf', coalesce((
                select jsonb_agg(x order by x::text)
                  from jsonb_array_elements(p_irrf) x
            ), '[]'::jsonb),
            'irrf_groups', coalesce((
                select jsonb_agg(x order by x ->> 'group_key')
                  from jsonb_array_elements(p_irrf_groups) x
            ), '[]'::jsonb),
            'documents', coalesce((
                select jsonb_agg(x order by x ->> 'document_id',
                                       x ->> 'role',
                                       x ->> 'import_id')
                  from jsonb_array_elements(p_documents) x
            ), '[]'::jsonb),
            'position_groups', coalesce((
                select jsonb_agg(x order by x ->> 'group_key')
                  from jsonb_array_elements(p_position_groups) x
            ), '[]'::jsonb),
            'custody_transfers', coalesce((
                select jsonb_agg(x order by x::text)
                  from jsonb_array_elements(p_custody_transfers) x
            ), '[]'::jsonb),
            'allocations', coalesce((
                select jsonb_agg(x order by x::text)
                  from jsonb_array_elements(p_allocations) x
            ), '[]'::jsonb)
        ))::text
    );
$$;

-- A2.52: hash canonico do estado persistido dos componentes da nota.
-- Nao usa IDs gerados (exceto como fallback de linhas antigas sem chave
-- natural) nem timestamps. E a fonte de verdade de notes.components_sha256.
create or replace function fiscal.v3_components_hash_persisted(p_note_id uuid)
returns text
language sql
stable
security definer
set search_path = ''
as $$
    select fiscal.sha256_text(
        fiscal.canonical_jsonb(
            jsonb_build_object(
                'costs', coalesce((
                    select jsonb_agg(x.obj order by x.item_key)
                      from (
                        select i.item_key,
                               jsonb_build_object(
                                   'item_key', i.item_key,
                                   'parent_item_key', p.item_key,
                                   'item_kind', i.item_kind,
                                   'original_label', i.original_label,
                                   'normalized_code', i.normalized_code,
                                   'section', i.section,
                                   'line_number', i.line_number,
                                   'amount_cents', i.amount_cents,
                                   'direction', i.direction,
                                   'read_status', i.read_status,
                                   'financial_reconciliation_treatment',
                                       i.financial_reconciliation_treatment,
                                   'tax_cost_treatment', i.tax_cost_treatment,
                                   'source_text', i.source_text,
                                   'import_row_id', i.import_row_id,
                                   'review', case when r.id is null then null
                                             else jsonb_build_object(
                                                 'financial_treatment', r.financial_treatment,
                                                 'tax_treatment', r.tax_treatment,
                                                 'financial_origin', r.financial_origin,
                                                 'tax_origin', r.tax_origin,
                                                 'financial_status', r.financial_status,
                                                 'tax_status', r.tax_status,
                                                 'justification', r.justification,
                                                 'documentary_reference', r.documentary_reference,
                                                 'normative_reference', r.normative_reference
                                             ) end
                               ) as obj
                          from fiscal.note_cost_items i
                          left join fiscal.note_cost_items p
                            on p.id = i.parent_item_id and p.owner_id = i.owner_id
                          left join fiscal.note_cost_item_reviews r
                            on r.id = i.current_review_id and r.owner_id = i.owner_id
                         where i.note_id = p_note_id
                      ) x
                ), '[]'::jsonb),
                'irrf_groups', coalesce((
                    select jsonb_agg(jsonb_build_object(
                               'group_key', coalesce(g.group_key, 'id:' || g.id::text),
                               'status', g.status
                           ) order by coalesce(g.group_key, 'id:' || g.id::text))
                      from fiscal.note_irrf_groups g
                     where g.note_id = p_note_id
                ), '[]'::jsonb),
                'irrf', coalesce((
                    select jsonb_agg(y.obj order by y.obj::text)
                      from (
                        select jsonb_build_object(
                                   'group_key', coalesce(
                                       g.group_key,
                                       case when g.id is null then null
                                            else 'id:' || g.id::text end),
                                   'tax_modality', i.tax_modality,
                                   'source_kind', i.source_kind,
                                   'source_item_key', i.source_item_key,
                                   'import_row_id', i.import_row_id,
                                   'evidence_document_id', i.evidence_document_id,
                                   'trade_line_number', t.line_number,
                                   'read_status', i.read_status,
                                   'document_value_cents', i.document_value_cents,
                                   'document_base_cents', i.document_base_cents,
                                   'calculated_value_cents', i.calculated_value_cents,
                                   'withheld_value_cents', i.withheld_value_cents,
                                   'compensable_balance_cents', i.compensable_balance_cents,
                                   'net_treatment', i.net_treatment,
                                   'validation_status', i.validation_status
                               ) as obj
                          from fiscal.note_irrf i
                          left join fiscal.note_irrf_groups g
                            on g.id = i.irrf_group_id and g.owner_id = i.owner_id
                          left join fiscal.trades t
                            on t.id = i.trade_id and t.owner_id = i.owner_id
                         where i.note_id = p_note_id
                      ) y
                ), '[]'::jsonb),
                'documents', coalesce((
                    select jsonb_agg(jsonb_build_object(
                               'document_id', d.document_id,
                               'role', d.role,
                               'import_id', d.import_id,
                               'notes', d.notes
                           ) order by d.document_id, d.role, d.import_id)
                      from fiscal.note_documents d
                     where d.note_id = p_note_id
                ), '[]'::jsonb),
                'position_groups', coalesce((
                    select jsonb_agg(jsonb_build_object(
                               'group_key', coalesce(g.group_key, 'id:' || g.id::text),
                               'ticker', inst.ticker,
                               'lot_type', g.lot_type,
                               'operational_strategy', g.operational_strategy,
                               'market', g.market,
                               'status', g.status,
                               'notes', g.notes
                           ) order by coalesce(g.group_key, 'id:' || g.id::text))
                      from fiscal.position_groups g
                      join fiscal.instruments inst on inst.id = g.instrument_id
                     where g.note_id = p_note_id
                ), '[]'::jsonb),
                'custody_transfers', coalesce((
                    select jsonb_agg(z.obj order by z.obj::text)
                      from (
                        select jsonb_build_object(
                                   'from_account_id', c.from_account_id,
                                   'to_account_id', c.to_account_id,
                                   'ticker', inst.ticker,
                                   'quantity', c.quantity,
                                   'transferred_cost_basis_cents',
                                       c.transferred_cost_basis_cents,
                                   'cost_status', c.cost_status,
                                   'transfer_fee_item_key', fi.item_key,
                                   'effective_date', c.effective_date,
                                   'document_id', c.document_id,
                                   'status', c.status,
                                   'reason', c.reason
                               ) as obj
                          from fiscal.custody_transfers c
                          join fiscal.instruments inst on inst.id = c.instrument_id
                          left join fiscal.note_cost_items fi
                            on fi.id = c.transfer_fee_cost_item_id
                           and fi.owner_id = c.owner_id
                         where c.note_id = p_note_id
                      ) z
                ), '[]'::jsonb),
                'allocations', coalesce((
                    select jsonb_agg(w.obj order by w.obj::text)
                      from (
                        select jsonb_build_object(
                                   'cost_item_key', ci.item_key,
                                   'trade_line_number', t.line_number,
                                   'allocation_purpose', a.allocation_purpose,
                                   'amount_cents', a.amount_cents,
                                   'justification', a.justification,
                                   'status', a.status
                               ) as obj
                          from fiscal.note_cost_allocations a
                          join fiscal.note_cost_items ci
                            on ci.id = a.cost_item_id and ci.owner_id = a.owner_id
                          join fiscal.trades t
                            on t.id = a.trade_id and t.owner_id = a.owner_id
                         where a.note_id = p_note_id
                      ) w
                ), '[]'::jsonb)
            )
        )::text
    );
$$;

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

-- A2.54: fila interna deduplicada por transacao e nota. Os triggers dos
-- componentes apenas registram a nota afetada; a validacao integral roda uma
-- unica vez por nota no commit, em um constraint trigger adiado na fila.
create schema if not exists fiscal_internal;
revoke all on schema fiscal_internal from public;
revoke all on schema fiscal_internal from anon;
revoke all on schema fiscal_internal from authenticated;

create table if not exists fiscal_internal.v3_hash_pending (
    xid      xid8 not null,
    note_id  uuid not null,
    primary key (xid, note_id)
);
alter table fiscal_internal.v3_hash_pending enable row level security;
revoke all on fiscal_internal.v3_hash_pending from public;
revoke all on fiscal_internal.v3_hash_pending from anon;
revoke all on fiscal_internal.v3_hash_pending from authenticated;

comment on table fiscal_internal.v3_hash_pending is
  'A2.54: fila transacional (xid, note_id) para validar o hash uma vez por nota.';

create or replace function fiscal_internal.enqueue_components_hash(p_note_id uuid)
returns void
language sql
security invoker
set search_path = ''
as $$
    insert into fiscal_internal.v3_hash_pending (xid, note_id)
    values (pg_current_xact_id(), p_note_id)
    on conflict (xid, note_id) do nothing;
$$;

create or replace function fiscal_internal.validate_pending_components_hash()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
    perform fiscal.validate_note_components_hash(new.note_id);
    delete from fiscal_internal.v3_hash_pending
     where xid = new.xid and note_id = new.note_id;
    return null;
end;
$$;

create or replace function fiscal.deferred_components_hash_check()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_new_note uuid;
    v_old_note uuid;
    v_item     uuid;
begin
    if tg_table_name = 'notes' then
        v_new_note := nullif(to_jsonb(new) ->> 'id', '')::uuid;
        v_old_note := nullif(to_jsonb(old) ->> 'id', '')::uuid;
    elsif tg_table_name = 'note_cost_item_reviews' then
        v_item := nullif(to_jsonb(new) ->> 'cost_item_id', '')::uuid;
        if v_item is not null then
            select i.note_id into v_new_note
              from fiscal.note_cost_items i
             where i.id = v_item;
        end if;
        v_item := nullif(to_jsonb(old) ->> 'cost_item_id', '')::uuid;
        if v_item is not null then
            select i.note_id into v_old_note
              from fiscal.note_cost_items i
             where i.id = v_item;
        end if;
    else
        v_new_note := nullif(to_jsonb(new) ->> 'note_id', '')::uuid;
        v_old_note := nullif(to_jsonb(old) ->> 'note_id', '')::uuid;
    end if;

    if v_new_note is not null then
        perform fiscal_internal.enqueue_components_hash(v_new_note);
    end if;
    if v_old_note is not null and v_old_note is distinct from v_new_note then
        perform fiscal_internal.enqueue_components_hash(v_old_note);
    end if;
    return null;
end;
$$;

drop trigger if exists v3_hash_pending_check on fiscal_internal.v3_hash_pending;
create constraint trigger v3_hash_pending_check
    after insert on fiscal_internal.v3_hash_pending
    deferrable initially deferred
    for each row execute function fiscal_internal.validate_pending_components_hash();

create or replace function fiscal.v3_replay_check(
    p_existing fiscal.notes,
    p_payload_hash text,
    p_supersedes_id uuid,
    p_components_present boolean
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_actual text;
begin
    if p_existing.supersedes_id is distinct from p_supersedes_id then
        raise exception 'Conflito: nota ja existe com outra origem.'
            using errcode = 'P0001';
    end if;

    -- A2.54: uma nota persistida sem componentes nao pode aceitar componentes
    -- novos apenas porque o cliente gravou um payload hash arbitrario no
    -- INSERT direto. O estado persistido vazio continua replayavel sem
    -- componentes; com componentes presentes, o conflito e explicito.
    if p_components_present
       and p_existing.components_sha256 is not null
       and p_existing.components_sha256 = fiscal.v3_components_hash(
           '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, '[]'::jsonb,
           '[]'::jsonb, '[]'::jsonb, '[]'::jsonb) then
        raise exception 'Conflito: nota existente sem componentes nao aceita componentes novos.'
            using errcode = 'P0001';
    end if;

    if p_existing.components_payload_sha256 is not null then
        if p_existing.components_payload_sha256 is distinct from p_payload_hash then
            raise exception 'Conflito: nota ja existe com componentes diferentes.'
                using errcode = 'P0001';
        end if;
        v_actual := fiscal.v3_components_hash_persisted(p_existing.id);
        if p_existing.components_sha256 is null
           or p_existing.components_sha256 is distinct from v_actual then
            raise exception 'Nota existente com hash de componentes inconsistente.'
                using errcode = 'P0001';
        end if;
    elsif p_existing.components_sha256 is not null then
        -- Nota criada pela revisao anterior da 10: hash era do payload bruto.
        if p_existing.components_sha256 is distinct from p_payload_hash then
            raise exception 'Conflito: nota legada ja existe com componentes diferentes.'
                using errcode = 'P0001';
        end if;
    elsif p_components_present then
        raise exception 'Conflito: nota legada sem hash de componentes nao aceita componentes novos.'
            using errcode = 'P0001';
    end if;
end;
$$;

create or replace function fiscal.validate_note_content_v3_hardened(data jsonb)
returns void
language plpgsql
immutable
set search_path = ''
as $$
declare
    v_line jsonb;
    v_qty numeric;
    v_price numeric;
    v_gross numeric;
    v_signed numeric;
    v_sum_purchases numeric := 0;
    v_sum_sales numeric := 0;
    v_sum_gross numeric := 0;
    v_sum_signed numeric := 0;
    v_summary jsonb;
    v_conf numeric;
begin
    if data is null or (data ->> 'schema') <> 'fiscal-nota-v3' then
        return;
    end if;
    perform fiscal.validate_note_content_v3(data);
    v_summary := data -> 'summary';

    if not fiscal.money_2_ok((v_summary ->> 'gross_value')::numeric)
       or not fiscal.money_2_ok((v_summary ->> 'total_purchases')::numeric)
       or not fiscal.money_2_ok((v_summary ->> 'total_sales')::numeric)
       or not fiscal.money_2_ok((v_summary ->> 'total_costs')::numeric)
       or not fiscal.money_2_ok((v_summary ->> 'total_net')::numeric)
       or (jsonb_typeof(v_summary -> 'total_conference') <> 'null'
           and not fiscal.money_2_ok((v_summary ->> 'total_conference')::numeric)) then
        raise exception 'Valor monetario v3 com mais de duas casas decimais.';
    end if;

    for v_line in select value from jsonb_array_elements(data -> 'lines')
    loop
        v_qty := (v_line ->> 'quantity')::numeric;
        v_price := (v_line ->> 'price')::numeric;
        v_gross := (v_line ->> 'gross_value')::numeric;
        if not fiscal.money_2_ok(v_gross) then
            raise exception 'gross_value da linha v3 com mais de duas casas.';
        end if;
        if round(v_qty * v_price, 2) <> v_gross then
            raise exception 'gross_value da linha v3 difere de quantidade x preco.';
        end if;
        if (v_line ->> 'side') = 'compra' then
            v_sum_purchases := v_sum_purchases + v_gross;
            v_signed := v_signed - v_gross;
        else
            v_sum_sales := v_sum_sales + v_gross;
            v_signed := v_signed + v_gross;
        end if;
        v_sum_gross := v_sum_gross + v_gross;
    end loop;

    if v_sum_purchases <> (v_summary ->> 'total_purchases')::numeric
       or v_sum_sales <> (v_summary ->> 'total_sales')::numeric
       or v_sum_gross <> (v_summary ->> 'gross_value')::numeric then
        raise exception 'Somas das linhas v3 divergem dos totais de compras/vendas/bruto.';
    end if;
    if v_signed <> (v_summary ->> 'total_net')::numeric
                   + (v_summary ->> 'total_costs')::numeric then
        raise exception 'Soma assinada das linhas v3 divergem de total_net + total_costs.';
    end if;
    if jsonb_typeof(v_summary -> 'total_conference') <> 'null' then
        v_conf := (v_summary ->> 'total_conference')::numeric;
        if not fiscal.money_2_ok(v_conf) then
            raise exception 'total_conference v3 com mais de duas casas.';
        end if;
    end if;
end;
$$;

create or replace function fiscal.guard_note_v3_hardened()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
    if (new.content ->> 'schema') = 'fiscal-nota-v3' then
        if new.components_payload_sha256 is null then
            raise exception 'Nota v3 exige components_payload_sha256 no INSERT.'
                using errcode = '22023';
        end if;
        if new.components_payload_sha256 !~ '^[0-9a-f]{64}$' then
            raise exception 'components_payload_sha256 v3 malformado.'
                using errcode = '22023';
        end if;
        if new.components_sha256 is null then
            raise exception 'Nota v3 exige components_sha256 no INSERT.'
                using errcode = '22023';
        end if;
        if new.components_sha256 !~ '^[0-9a-f]{64}$' then
            raise exception 'components_sha256 v3 malformado.'
                using errcode = '22023';
        end if;
        perform fiscal.validate_note_content_v3_hardened(new.content);
    end if;
    return new;
end;
$$;

drop trigger if exists notes_v3_hardened_guard on fiscal.notes;
create trigger notes_v3_hardened_guard
    before insert on fiscal.notes
    for each row execute function fiscal.guard_note_v3_hardened();

-- A2.52: verificacao adiada do hash contra o estado final persistido.
-- Tambem cobre alteracoes privilegiadas posteriores em componentes.
drop trigger if exists notes_components_hash_deferred on fiscal.notes;
create constraint trigger notes_components_hash_deferred
    after insert or update on fiscal.notes
    deferrable initially deferred
    for each row execute function fiscal.deferred_components_hash_check();

drop trigger if exists note_cost_items_hash_deferred on fiscal.note_cost_items;
create constraint trigger note_cost_items_hash_deferred
    after insert or update or delete on fiscal.note_cost_items
    deferrable initially deferred
    for each row execute function fiscal.deferred_components_hash_check();

drop trigger if exists note_cost_item_reviews_hash_deferred on fiscal.note_cost_item_reviews;
create constraint trigger note_cost_item_reviews_hash_deferred
    after insert or update or delete on fiscal.note_cost_item_reviews
    deferrable initially deferred
    for each row execute function fiscal.deferred_components_hash_check();

drop trigger if exists note_cost_allocations_hash_deferred on fiscal.note_cost_allocations;
create constraint trigger note_cost_allocations_hash_deferred
    after insert or update or delete on fiscal.note_cost_allocations
    deferrable initially deferred
    for each row execute function fiscal.deferred_components_hash_check();

drop trigger if exists note_irrf_groups_hash_deferred on fiscal.note_irrf_groups;
create constraint trigger note_irrf_groups_hash_deferred
    after insert or update or delete on fiscal.note_irrf_groups
    deferrable initially deferred
    for each row execute function fiscal.deferred_components_hash_check();

drop trigger if exists note_irrf_hash_deferred on fiscal.note_irrf;
create constraint trigger note_irrf_hash_deferred
    after insert or update or delete on fiscal.note_irrf
    deferrable initially deferred
    for each row execute function fiscal.deferred_components_hash_check();

drop trigger if exists note_documents_hash_deferred on fiscal.note_documents;
create constraint trigger note_documents_hash_deferred
    after insert or update or delete on fiscal.note_documents
    deferrable initially deferred
    for each row execute function fiscal.deferred_components_hash_check();

drop trigger if exists position_groups_hash_deferred on fiscal.position_groups;
create constraint trigger position_groups_hash_deferred
    after insert or update or delete on fiscal.position_groups
    deferrable initially deferred
    for each row execute function fiscal.deferred_components_hash_check();

drop trigger if exists custody_transfers_hash_deferred on fiscal.custody_transfers;
create constraint trigger custody_transfers_hash_deferred
    after insert or update or delete on fiscal.custody_transfers
    deferrable initially deferred
    for each row execute function fiscal.deferred_components_hash_check();

-- ---------------------------------------------------------------------------
-- 7. RPC v3 endurecida (substitui a funcao da Migration 09)
-- ---------------------------------------------------------------------------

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
    v_owner       uuid := auth.uid();
    v_header      jsonb;
    v_summary     jsonb;
    v_line        jsonb;
    v_item        jsonb;
    v_group       jsonb;
    v_irrf        jsonb;
    v_doc         jsonb;
    v_transfer    jsonb;
    v_alloc       jsonb;
    v_alloc_id    uuid;
    v_note        fiscal.notes%rowtype;
    v_existing    fiscal.notes%rowtype;
    v_prev        fiscal.notes%rowtype;
    v_broker      uuid;
    v_account     uuid;
    v_trade_date  date;
    v_version     integer;
    v_hash        text;
    v_instrument  uuid;
    v_ticker      text;
    v_line_number integer;
    v_client_line uuid;
    v_lineage     uuid;
    v_sup_line    uuid;
    v_group_id    uuid;
    v_group_map   jsonb := '{}'::jsonb;
    v_item_map    jsonb := '{}'::jsonb;
    v_irrf_map    jsonb := '{}'::jsonb;
    v_item_id     uuid;
    v_trade_id    uuid;
    v_irrf_group  uuid;
    v_doc_id      uuid;
    v_import_id   uuid;
    v_fee_item    uuid;
    v_transfer_id uuid;
    v_cost        record;
    v_status      text;
    v_source      text;
    v_source_import uuid;
    v_lineage_in  uuid;
    v_irrf_status text;
    v_exec_status text;
    v_exec_at     timestamptz;
    v_amount      bigint;
    v_cost_status text;
    v_cost_basis  bigint;
    v_qty         numeric;
    v_group_keys  text[] := '{}';
    v_item_keys   text[] := '{}';
    v_transfer_ids uuid[] := '{}';
    v_payload_hash text;
    v_persisted_hash text;
    v_components_present boolean;
begin
    if v_owner is null then
        raise exception 'Contexto autenticado obrigatorio para criar nota v3.'
            using errcode = '42501';
    end if;

    -- A RPC precisa inserir nota e componentes antes de validar o hash.
    set constraints all deferred;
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
    v_broker  := (v_header ->> 'broker_id')::uuid;
    v_account := (v_header ->> 'account_id')::uuid;
    v_trade_date := (v_header ->> 'trade_date')::date;
    v_source := v_header ->> 'source';
    v_source_import := nullif(v_header ->> 'source_import_id', '')::uuid;
    v_lineage_in := nullif(v_header ->> 'note_lineage_id', '')::uuid;
    v_irrf_status := v_header ->> 'irrf_section_status';
    v_hash := fiscal.note_content_hash(p_content);
    v_components_present := (
        jsonb_array_length(p_costs) + jsonb_array_length(p_irrf)
        + jsonb_array_length(p_irrf_groups) + jsonb_array_length(p_documents)
        + jsonb_array_length(p_position_groups)
        + jsonb_array_length(p_custody_transfers)
        + jsonb_array_length(p_allocations) > 0);
    v_payload_hash := fiscal.v3_components_hash(
        p_costs, p_irrf, p_irrf_groups, p_documents,
        p_position_groups, p_custody_transfers, p_allocations);

    if v_account is null then
        raise exception 'Conta e obrigatoria para gravar a nota.'
            using errcode = '22023';
    end if;
    if v_source = 'manual' and v_source_import is not null then
        raise exception 'source manual nao pode ter source_import_id.'
            using errcode = '22023';
    end if;
    if v_source <> 'manual' and v_source_import is null then
        raise exception 'source de importacao exige source_import_id.'
            using errcode = '22023';
    end if;
    -- Idempotencia por client_id antes de qualquer validacao de criacao nova.
    select * into v_existing
    from fiscal.notes
    where owner_id = v_owner and client_id = p_client_id;
    if found then
        if v_existing.content_sha256 is distinct from v_hash
           and fiscal.note_content_hash(v_existing.content) is distinct from v_hash then
            raise exception 'Conflito: client_id ja existe com conteudo diferente.'
                using errcode = 'P0001';
        end if;
        perform fiscal.v3_replay_check(
            v_existing, v_payload_hash, p_supersedes_id, v_components_present);
        return jsonb_build_object(
            'status', 'replayed',
            'replayed', true,
            'id', v_existing.id,
            'client_id', v_existing.client_id,
            'version', v_existing.version,
            'note_status', v_existing.status,
            'supersedes_id', v_existing.supersedes_id,
            'content_sha256', v_existing.content_sha256,
            'components_sha256', v_existing.components_sha256,
            'components_payload_sha256', v_existing.components_payload_sha256,
            'line_ids', (select jsonb_agg(jsonb_build_object(
                'line_number', t.line_number,
                'client_line_id', t.client_line_id,
                'trade_id', t.id) order by t.line_number)
                from fiscal.trades t where t.note_id = v_existing.id)
        );
    end if;

    select * into v_existing
    from fiscal.notes
    where owner_id = v_owner and content_sha256 = v_hash;
    if found then
        perform fiscal.v3_replay_check(
            v_existing, v_payload_hash, p_supersedes_id, v_components_present);
        return jsonb_build_object(
            'status', 'replayed',
            'replayed', true,
            'id', v_existing.id,
            'client_id', v_existing.client_id,
            'version', v_existing.version,
            'note_status', v_existing.status,
            'supersedes_id', v_existing.supersedes_id,
            'content_sha256', v_existing.content_sha256,
            'components_sha256', v_existing.components_sha256,
            'components_payload_sha256', v_existing.components_payload_sha256,
            'line_ids', (select jsonb_agg(jsonb_build_object(
                'line_number', t.line_number,
                'client_line_id', t.client_line_id,
                'trade_id', t.id) order by t.line_number)
                from fiscal.trades t where t.note_id = v_existing.id)
        );
    end if;

    -- Somente criacao nova paga o custo da validacao completa.
    perform fiscal.v3_validate_collections(
        p_costs, p_irrf, p_irrf_groups, p_documents,
        p_position_groups, p_custody_transfers, p_allocations);
    perform fiscal.validate_note_content_v3_hardened(p_content);

    if p_supersedes_id is null and v_lineage_in is not null then
        raise exception 'Nota raiz nao pode informar note_lineage_id; use null para herdar o proprio id.'
            using errcode = '22023';
    end if;

    if not exists (
        select 1 from fiscal.brokers b
        where b.id = v_broker and b.owner_id = v_owner
    ) then
        raise exception 'Corretora nao existe para este operador.'
            using errcode = '22023';
    end if;
    if not exists (
        select 1 from fiscal.accounts a
        where a.id = v_account and a.owner_id = v_owner
          and a.broker_id = v_broker
    ) then
        raise exception 'Conta nao existe para esta corretora/operador.'
            using errcode = '22023';
    end if;
    if v_source_import is not null and not exists (
        select 1 from fiscal.document_imports di
        where di.id = v_source_import and di.owner_id = v_owner
    ) then
        raise exception 'Importacao de origem nao existe para este operador.'
            using errcode = '22023';
    end if;

    if p_supersedes_id is null then
        v_version := 1;
        v_lineage := null; -- a coluna/trigger canonicos usam o id gerado
    else
        select * into v_prev
        from fiscal.notes
        where id = p_supersedes_id and owner_id = v_owner;
        if not found then
            raise exception 'Nota a substituir nao existe para este operador.'
                using errcode = '42501';
        end if;
        if v_prev.status <> 'lancada' then
            raise exception 'So a versao vigente pode ser substituida.'
                using errcode = '22023';
        end if;
        if v_prev.broker_id <> v_broker
           or v_prev.account_id is distinct from v_account
           or v_prev.trade_date <> v_trade_date
           or v_prev.note_number <> (v_header ->> 'note_number')
           or v_prev.note_sheet <> (v_header ->> 'note_sheet')::integer
           or v_prev.mode <> (v_header ->> 'mode') then
            raise exception 'A correcao precisa manter a identidade da nota.'
                using errcode = '22023';
        end if;
        if v_lineage_in is not null
           and v_lineage_in is distinct from coalesce(v_prev.note_lineage_id, v_prev.id) then
            raise exception 'note_lineage_id nao confere com a versao anterior.'
                using errcode = '22023';
        end if;
        v_lineage := coalesce(v_prev.note_lineage_id, v_prev.id);
        if fiscal.note_content_hash(v_prev.content) = v_hash then
            raise exception 'A correcao nao alterou o conteudo da nota.'
                using errcode = '22023';
        end if;
        if p_correction_reason is null or btrim(p_correction_reason) = '' then
            raise exception 'Correcao exige correction_reason.'
                using errcode = '22023';
        end if;
        v_version := v_prev.version + 1;
    end if;

    insert into fiscal.notes (
        owner_id, client_id, note_lineage_id, broker_id, account_id,
        account_label_snapshot, mode, note_number, note_sheet, trade_date,
        source, source_import_id, status, version, supersedes_id,
        gross_value, total_purchases, total_sales, total_costs, total_net,
        total_conference, irrf, irrf_day_trade, irrf_section_status,
        content, content_sha256, components_sha256, components_payload_sha256,
        correction_reason, corrected_at
    ) values (
        v_owner, p_client_id, v_lineage, v_broker, v_account,
        nullif(v_header ->> 'account_label', ''), v_header ->> 'mode',
        v_header ->> 'note_number', (v_header ->> 'note_sheet')::integer,
        v_trade_date, v_source, v_source_import, 'lancada', v_version,
        p_supersedes_id,
        (v_summary ->> 'gross_value')::numeric,
        (v_summary ->> 'total_purchases')::numeric,
        (v_summary ->> 'total_sales')::numeric,
        (v_summary ->> 'total_costs')::numeric,
        (v_summary ->> 'total_net')::numeric,
        case when jsonb_typeof(v_summary -> 'total_conference') = 'null'
             then null else (v_summary ->> 'total_conference')::numeric end,
        0, 0, v_irrf_status, p_content, v_hash, v_payload_hash, v_payload_hash,
        p_correction_reason,
        case when p_supersedes_id is null then null else now() end
    )
    returning * into v_note;

    -- Grupos de posicao antes das linhas.
    for v_group in select value from jsonb_array_elements(p_position_groups)
    loop
        if jsonb_typeof(v_group) <> 'object'
           or not (v_group ? 'group_key') or not (v_group ? 'ticker')
           or not (v_group ? 'lot_type') or not (v_group ? 'operational_strategy') then
            raise exception 'Grupo v3 invalido.' using errcode = '22023';
        end if;
        if v_group ->> 'group_key' = any(v_group_keys) then
            raise exception 'group_key repetido.' using errcode = '22023';
        end if;
        v_group_keys := array_append(v_group_keys, v_group ->> 'group_key');
        select id into v_instrument from fiscal.instruments
        where ticker = upper(btrim(v_group ->> 'ticker'));
        if not found then
            raise exception 'Instrumento do grupo nao cadastrado.' using errcode = 'P0002';
        end if;
        insert into fiscal.position_groups (
            owner_id, note_id, group_key, account_id, instrument_id, market,
            lot_type, operational_strategy, status, notes
        ) values (
            v_owner, v_note.id, v_group ->> 'group_key', v_account, v_instrument,
            'a_vista', v_group ->> 'lot_type', v_group ->> 'operational_strategy',
            coalesce(v_group ->> 'status', 'rascunho'),
            nullif(v_group ->> 'notes', '')
        ) returning id into v_group_id;
        v_group_map := v_group_map || jsonb_build_object(v_group ->> 'group_key', v_group_id::text);
    end loop;

    -- Linhas.
    for v_line in select value from jsonb_array_elements(p_content -> 'lines')
    loop
        v_line_number := (v_line ->> 'line_number')::integer;
        v_client_line := (v_line ->> 'client_line_id')::uuid;
        v_lineage := (v_line ->> 'line_lineage_id')::uuid;
        v_sup_line := nullif(v_line ->> 'supersedes_line_id', '')::uuid;
        v_ticker := upper(btrim(v_line ->> 'ticker'));
        v_exec_status := v_line ->> 'execution_time_status';
        if jsonb_typeof(v_line -> 'executed_at') = 'null' then
            v_exec_at := null;
        else
            v_exec_at := (v_line ->> 'executed_at')::timestamptz;
        end if;

        select id into v_instrument from fiscal.instruments where ticker = v_ticker;
        if not found then
            raise exception 'Instrumento % nao cadastrado.', v_ticker using errcode = 'P0002';
        end if;

        if jsonb_typeof(v_line -> 'position_group_key') = 'null' then
            v_group_id := null;
        else
            v_group_id := nullif(v_group_map ->> (v_line ->> 'position_group_key'), '')::uuid;
            if v_group_id is null then
                raise exception 'position_group_key nao corresponde a grupo criado nesta chamada.'
                    using errcode = '22023';
            end if;
        end if;

        if v_sup_line is not null then
            if p_supersedes_id is null then
                raise exception 'supersedes_line_id exige supersedes_id.'
                    using errcode = '22023';
            end if;
            if not exists (
                select 1 from fiscal.trades t
                where t.id = v_sup_line
                  and t.owner_id = v_owner
                  and t.note_id = p_supersedes_id
                  and t.line_lineage_id = v_lineage
            ) then
                raise exception 'supersedes_line_id nao pertence a nota anterior ou a mesma linhagem.'
                    using errcode = '22023';
            end if;
        end if;

        insert into fiscal.trades (
            owner_id, account_id, instrument_id, trade_date, executed_at,
            side, quantity, price, gross_value, fees, irrf, modality,
            tax_modality, tax_modality_origin, tax_modality_reviewed_by,
            market, lot_type, operational_strategy, operational_strategy_origin,
            operational_strategy_reviewed_by, execution_time_status,
            position_group_id, execution_ref, note_id, line_number, direction,
            client_line_id, line_lineage_id, supersedes_line_id
        ) values (
            v_owner, v_account, v_instrument, v_trade_date, v_exec_at,
            v_line ->> 'side', (v_line ->> 'quantity')::numeric,
            (v_line ->> 'price')::numeric, (v_line ->> 'gross_value')::numeric,
            0, 0, nullif(v_line ->> 'modality_original', ''),
            v_line ->> 'tax_modality',
            case when v_line ->> 'tax_modality' = 'nao_classificado'
                 then 'nao_classificado'
                 when v_source = 'manual' then 'humana' else 'extraida' end,
            case when v_line ->> 'tax_modality' = 'nao_classificado'
                 then null else v_owner end,
            v_line ->> 'market', nullif(v_line ->> 'lot_type', ''),
            v_line ->> 'operational_strategy', 'humana', v_owner,
            v_exec_status, v_group_id,
            p_client_id::text || ':' || v_line_number::text,
            v_note.id, v_line_number, v_line ->> 'direction',
            v_client_line, v_lineage, v_sup_line
        ) returning id into v_trade_id;

        if v_sup_line is not null and p_supersedes_id is null then
            raise exception 'supersedes_line_id exige supersedes_id.'
                using errcode = '22023';
        end if;
    end loop;

    update fiscal.position_groups g
       set status = 'aberto', opened_at = coalesce(g.opened_at, now())
     where g.owner_id = v_owner
       and g.status = 'rascunho'
       and exists (
           select 1 from fiscal.trades t
           where t.position_group_id = g.id and t.note_id = v_note.id
       );

    -- Custos: IDs, parentesco e ordem topologica resolvidos antes do INSERT.
    for v_cost in select * from fiscal.v3_cost_plan(p_costs) order by ordinal
    loop
        v_amount := nullif(v_cost.item ->> 'amount_cents', '')::bigint;
        insert into fiscal.note_cost_items (
            id, owner_id, note_id, import_row_id, item_key, line_number,
            parent_item_id, item_kind, original_label, normalized_code, section,
            amount_cents, direction, read_status,
            financial_reconciliation_treatment, tax_cost_treatment,
            source_text
        ) values (
            v_cost.item_id, v_owner, v_note.id,
            nullif(v_cost.item ->> 'import_row_id', '')::uuid,
            v_cost.item_key,
            nullif(v_cost.item ->> 'line_number', '')::integer,
            v_cost.parent_item_id,
            v_cost.item ->> 'item_kind', v_cost.item ->> 'original_label',
            nullif(v_cost.item ->> 'normalized_code', ''),
            nullif(v_cost.item ->> 'section', ''),
            v_amount, nullif(v_cost.item ->> 'direction', ''),
            v_cost.item ->> 'read_status',
            v_cost.item ->> 'financial_reconciliation_treatment',
            v_cost.item ->> 'tax_cost_treatment',
            nullif(v_cost.item ->> 'source_text', '')
        );
        v_item_map := v_item_map || jsonb_build_object(v_cost.item_key, v_cost.item_id::text);

        insert into fiscal.note_cost_item_reviews (
            owner_id, cost_item_id, financial_treatment, tax_treatment,
            financial_origin, tax_origin, financial_status, tax_status,
            justification, documentary_reference, normative_reference,
            reviewed_by, reviewed_at
        ) values (
            v_owner, v_cost.item_id,
            v_cost.item ->> 'financial_reconciliation_treatment',
            v_cost.item ->> 'tax_cost_treatment',
            'humano', 'humano', 'pendente', 'pendente',
            coalesce(nullif(v_cost.item ->> 'justification', ''), 'Classificacao inicial v3.'),
            nullif(v_cost.item ->> 'documentary_reference', ''),
            nullif(v_cost.item ->> 'normative_reference', ''),
            v_owner, now()
        ) returning id into v_irrf_group;
        update fiscal.note_cost_items
           set current_review_id = v_irrf_group
         where id = v_cost.item_id and owner_id = v_owner;
    end loop;

    -- Rateios manuais.
    for v_alloc in select value from jsonb_array_elements(p_allocations)
    loop
        if jsonb_typeof(v_alloc) <> 'object'
           or not (v_alloc ? 'cost_item_key')
           or not (v_alloc ? 'trade_line_number')
           or not (v_alloc ? 'allocation_purpose')
           or not (v_alloc ? 'amount_cents')
           or not (v_alloc ? 'justification') then
            raise exception 'Rateio v3 invalido.' using errcode = '22023';
        end if;
        v_item_id := nullif(v_item_map ->> (v_alloc ->> 'cost_item_key'), '')::uuid;
        if v_item_id is null then
            raise exception 'cost_item_key do rateio nao existe nesta chamada.'
                using errcode = '22023';
        end if;
        select id into v_trade_id
        from fiscal.trades
        where note_id = v_note.id
          and line_number = (v_alloc ->> 'trade_line_number')::integer;
        if not found then
            raise exception 'trade_line_number do rateio nao existe na nota.'
                using errcode = '22023';
        end if;
        insert into fiscal.note_cost_allocations (
            owner_id, note_id, cost_item_id, trade_id, allocation_purpose,
            amount_cents, method, justification, status
        ) values (
            v_owner, v_note.id, v_item_id, v_trade_id,
            v_alloc ->> 'allocation_purpose',
            (v_alloc ->> 'amount_cents')::bigint,
            'manual', v_alloc ->> 'justification',
            coalesce(v_alloc ->> 'status', 'proposta')
        ) returning id into v_alloc_id;
    end loop;

    -- Agrupamentos de IRRF.
    for v_irrf in select value from jsonb_array_elements(p_irrf_groups)
    loop
        if jsonb_typeof(v_irrf) <> 'object'
           or not (v_irrf ? 'group_key') then
            raise exception 'Grupo de IRRF v3 invalido.' using errcode = '22023';
        end if;
        insert into fiscal.note_irrf_groups (
            owner_id, note_id, group_key, status, confirmed_by, confirmed_at
        ) values (
            v_owner, v_note.id, v_irrf ->> 'group_key',
            coalesce(v_irrf ->> 'status', 'pendente'),
            case when (v_irrf ->> 'status') = 'confirmado' then v_owner else null end,
            case when (v_irrf ->> 'status') = 'confirmado' then now() else null end
        ) returning id into v_irrf_group;
        v_irrf_map := v_irrf_map || jsonb_build_object(v_irrf ->> 'group_key', v_irrf_group::text);
    end loop;

    -- Ocorrencias de IRRF.
    for v_irrf in select value from jsonb_array_elements(p_irrf)
    loop
        if jsonb_typeof(v_irrf) <> 'object'
           or not (v_irrf ? 'source_kind') or not (v_irrf ? 'read_status')
           or not (v_irrf ? 'tax_modality') or not (v_irrf ? 'net_treatment') then
            raise exception 'Ocorrencia de IRRF v3 invalida.' using errcode = '22023';
        end if;
        if jsonb_typeof(v_irrf -> 'group_key') <> 'null' then
            v_irrf_group := nullif(v_irrf_map ->> (v_irrf ->> 'group_key'), '')::uuid;
            if v_irrf_group is null then
                raise exception 'group_key de IRRF nao criado nesta chamada.'
                    using errcode = '22023';
            end if;
        else
            v_irrf_group := null;
        end if;
        if not (v_irrf ? 'trade_line_number')
           or jsonb_typeof(v_irrf -> 'trade_line_number') = 'null' then
            v_trade_id := null;
        else
            select id into v_trade_id from fiscal.trades
            where note_id = v_note.id
              and line_number = (v_irrf ->> 'trade_line_number')::integer;
            if not found then
                raise exception 'trade_line_number de IRRF nao existe na nota.'
                    using errcode = '22023';
            end if;
        end if;
        insert into fiscal.note_irrf (
            owner_id, note_id, tax_modality, irrf_group_id, source_kind,
            source_item_key, import_row_id, evidence_document_id, trade_id,
            read_status, document_value_cents, document_base_cents,
            calculated_value_cents, withheld_value_cents,
            compensable_balance_cents, net_treatment
        ) values (
            v_owner, v_note.id, v_irrf ->> 'tax_modality', v_irrf_group,
            v_irrf ->> 'source_kind', nullif(v_irrf ->> 'source_item_key', ''),
            nullif(v_irrf ->> 'import_row_id', '')::uuid,
            nullif(v_irrf ->> 'evidence_document_id', '')::uuid,
            v_trade_id, v_irrf ->> 'read_status',
            nullif(v_irrf ->> 'document_value_cents', '')::bigint,
            nullif(v_irrf ->> 'document_base_cents', '')::bigint,
            nullif(v_irrf ->> 'calculated_value_cents', '')::bigint,
            nullif(v_irrf ->> 'withheld_value_cents', '')::bigint,
            nullif(v_irrf ->> 'compensable_balance_cents', '')::bigint,
            v_irrf ->> 'net_treatment'
        );
    end loop;

    -- Documentos da nota.
    for v_doc in select value from jsonb_array_elements(p_documents)
    loop
        if jsonb_typeof(v_doc) <> 'object'
           or not (v_doc ? 'document_id') or not (v_doc ? 'role') then
            raise exception 'Documento de nota v3 invalido.' using errcode = '22023';
        end if;
        v_doc_id := (v_doc ->> 'document_id')::uuid;
        v_import_id := nullif(v_doc ->> 'import_id', '')::uuid;
        if not exists (
            select 1 from fiscal.documents d
            where d.id = v_doc_id and d.owner_id = v_owner
        ) then
            raise exception 'Documento nao existe para este operador.'
                using errcode = '22023';
        end if;
        insert into fiscal.note_documents (
            owner_id, note_id, document_id, role, import_id, notes
        ) values (
            v_owner, v_note.id, v_doc_id, v_doc ->> 'role', v_import_id,
            nullif(v_doc ->> 'notes', '')
        );
    end loop;

    -- Origem por importacao: garante ao menos um vinculo com o documento.
    if v_source_import is not null then
        select document_id into v_doc_id
        from fiscal.document_imports
        where id = v_source_import and owner_id = v_owner;
        if not exists (
            select 1 from fiscal.note_documents nd
            where nd.note_id = v_note.id
              and nd.document_id = v_doc_id
              and nd.import_id = v_source_import
        ) then
            insert into fiscal.note_documents (
                owner_id, note_id, document_id, role, import_id
            ) values (
                v_owner, v_note.id, v_doc_id,
                case when p_supersedes_id is null then 'original' else 'retificador' end,
                v_source_import
            );
        end if;
    end if;

    -- Transferencias de custodia.
    for v_transfer in select value from jsonb_array_elements(p_custody_transfers)
    loop
        if jsonb_typeof(v_transfer) <> 'object'
           or not (v_transfer ? 'from_account_id') or not (v_transfer ? 'to_account_id')
           or not (v_transfer ? 'ticker') or not (v_transfer ? 'quantity')
           or not (v_transfer ? 'effective_date') or not (v_transfer ? 'reason') then
            raise exception 'Transferencia v3 invalida.' using errcode = '22023';
        end if;
        select id into v_instrument from fiscal.instruments
        where ticker = upper(btrim(v_transfer ->> 'ticker'));
        if not found then
            raise exception 'Instrumento da transferencia nao cadastrado.'
                using errcode = 'P0002';
        end if;
        if not exists (select 1 from fiscal.accounts a
            where a.id = (v_transfer ->> 'from_account_id')::uuid
              and a.owner_id = v_owner)
           or not exists (select 1 from fiscal.accounts a
            where a.id = (v_transfer ->> 'to_account_id')::uuid
              and a.owner_id = v_owner) then
            raise exception 'Conta da transferencia nao existe para este operador.'
                using errcode = '22023';
        end if;
        v_cost_status := coalesce(v_transfer ->> 'cost_status', 'pendente');
        v_cost_basis := nullif(v_transfer ->> 'transferred_cost_basis_cents', '')::bigint;
        if not (v_transfer ? 'transfer_fee_item_key')
           or jsonb_typeof(v_transfer -> 'transfer_fee_item_key') = 'null' then
            v_fee_item := null;
        else
            v_fee_item := nullif(v_item_map ->> (v_transfer ->> 'transfer_fee_item_key'), '')::uuid;
            if v_fee_item is null then
                raise exception 'transfer_fee_item_key nao existe nos custos desta chamada.'
                    using errcode = '22023';
            end if;
        end if;
        if v_cost_status = 'identificado' and v_cost_basis is null then
            raise exception 'Custo transportado identificado exige valor.'
                using errcode = '22023';
        end if;
        insert into fiscal.custody_transfers (
            owner_id, note_id, from_account_id, to_account_id, instrument_id,
            quantity, transferred_cost_basis_cents, cost_status,
            transfer_fee_cost_item_id, effective_date, document_id,
            status, reason, confirmed_by, confirmed_at
        ) values (
            v_owner, v_note.id,
            (v_transfer ->> 'from_account_id')::uuid,
            (v_transfer ->> 'to_account_id')::uuid,
            v_instrument,
            (v_transfer ->> 'quantity')::numeric,
            v_cost_basis, v_cost_status, v_fee_item,
            (v_transfer ->> 'effective_date')::date,
            nullif(v_transfer ->> 'document_id', '')::uuid,
            coalesce(v_transfer ->> 'status', 'rascunho'),
            v_transfer ->> 'reason',
            case when coalesce(v_transfer ->> 'status', 'rascunho') = 'confirmada'
                 then v_owner else null end,
            case when coalesce(v_transfer ->> 'status', 'rascunho') = 'confirmada'
                 then now() else null end
        ) returning id into v_transfer_id;
        v_transfer_ids := array_append(v_transfer_ids, v_transfer_id);

        insert into fiscal.position_adjustments (
            owner_id, account_id, instrument_id, kind, quantity_delta,
            cost_delta, cost_status, effective_date, reason, document_id,
            transfer_id, leg_role
        ) values
        (
            v_owner, (v_transfer ->> 'from_account_id')::uuid, v_instrument,
            'transferencia_saida', -((v_transfer ->> 'quantity')::numeric),
            case when v_cost_status = 'identificado' then -v_cost_basis else null end,
            v_cost_status, (v_transfer ->> 'effective_date')::date,
            v_transfer ->> 'reason', nullif(v_transfer ->> 'document_id', '')::uuid,
            v_transfer_id, 'saida'
        ),
        (
            v_owner, (v_transfer ->> 'to_account_id')::uuid, v_instrument,
            'transferencia_entrada', (v_transfer ->> 'quantity')::numeric,
            case when v_cost_status = 'identificado' then v_cost_basis else null end,
            v_cost_status, (v_transfer ->> 'effective_date')::date,
            v_transfer ->> 'reason', nullif(v_transfer ->> 'document_id', '')::uuid,
            v_transfer_id, 'entrada'
        );
    end loop;

    -- Fecha o hash sobre o estado persistido, nao sobre o payload bruto.
    v_persisted_hash := fiscal.v3_components_hash_persisted(v_note.id);
    perform set_config('fiscal.v3_building', 'on', true);
    update fiscal.notes
       set components_sha256 = v_persisted_hash
     where id = v_note.id and owner_id = v_owner;
    perform set_config('fiscal.v3_building', '', true);
    v_note.components_sha256 := v_persisted_hash;

    return jsonb_build_object(
        'status', 'created',
        'replayed', false,
        'id', v_note.id,
        'client_id', v_note.client_id,
        'note_lineage_id', v_note.note_lineage_id,
        'version', v_note.version,
        'note_status', v_note.status,
        'supersedes_id', v_note.supersedes_id,
        'content_sha256', v_note.content_sha256,
        'components_sha256', v_note.components_sha256,
        'components_payload_sha256', v_note.components_payload_sha256,
        'line_ids', (select jsonb_agg(jsonb_build_object(
            'line_number', t.line_number,
            'client_line_id', t.client_line_id,
            'trade_id', t.id) order by t.line_number)
            from fiscal.trades t where t.note_id = v_note.id),
        'cost_item_ids', (select jsonb_agg(jsonb_build_object(
            'item_key', i.item_key, 'id', i.id) order by i.item_key)
            from fiscal.note_cost_items i where i.note_id = v_note.id),
        'irrf_ids', (select jsonb_agg(jsonb_build_object('id', i.id))
            from fiscal.note_irrf i where i.note_id = v_note.id),
        'position_group_ids', (select jsonb_agg(jsonb_build_object('id', g.id))
            from fiscal.position_groups g
            where g.id in (select t.position_group_id from fiscal.trades t
                           where t.note_id = v_note.id and t.position_group_id is not null)),
        'transfer_ids', (select jsonb_agg(jsonb_build_object('id', t.id))
            from unnest(v_transfer_ids) as t(id)),
        'allocation_ids', (select jsonb_agg(jsonb_build_object('id', a.id))
            from fiscal.note_cost_allocations a
            where a.note_id = v_note.id)
    );

exception
    when unique_violation then
        -- Corrida de reenvio: somente o mesmo payload/origem vira replay.
        select * into v_existing
        from fiscal.notes
        where owner_id = v_owner and client_id = p_client_id;

        if found then
            if v_existing.content_sha256 is distinct from v_hash
               and fiscal.note_content_hash(v_existing.content) is distinct from v_hash then
                raise exception 'Conflito concorrente: client_id com conteudo diferente.'
                    using errcode = 'P0001';
            end if;
            perform fiscal.v3_replay_check(
                v_existing, v_payload_hash, p_supersedes_id, v_components_present);
            return jsonb_build_object(
                'status', 'replayed',
                'replayed', true,
                'id', v_existing.id,
                'client_id', v_existing.client_id,
                'version', v_existing.version,
                'note_status', v_existing.status,
                'supersedes_id', v_existing.supersedes_id,
                'content_sha256', v_existing.content_sha256,
                'components_sha256', v_existing.components_sha256,
                'components_payload_sha256', v_existing.components_payload_sha256,
                'line_ids', (select jsonb_agg(jsonb_build_object(
                    'line_number', t.line_number,
                    'client_line_id', t.client_line_id,
                    'trade_id', t.id) order by t.line_number)
                    from fiscal.trades t where t.note_id = v_existing.id)
            );
        end if;

        select * into v_existing
        from fiscal.notes
        where owner_id = v_owner and content_sha256 = v_hash;

        if found then
            perform fiscal.v3_replay_check(
                v_existing, v_payload_hash, p_supersedes_id, v_components_present);
            return jsonb_build_object(
                'status', 'replayed',
                'replayed', true,
                'id', v_existing.id,
                'client_id', v_existing.client_id,
                'version', v_existing.version,
                'note_status', v_existing.status,
                'supersedes_id', v_existing.supersedes_id,
                'content_sha256', v_existing.content_sha256,
                'components_sha256', v_existing.components_sha256,
                'components_payload_sha256', v_existing.components_payload_sha256,
                'line_ids', (select jsonb_agg(jsonb_build_object(
                    'line_number', t.line_number,
                    'client_line_id', t.client_line_id,
                    'trade_id', t.id) order by t.line_number)
                    from fiscal.trades t where t.note_id = v_existing.id)
            );
        end if;

        raise;
end;
$$;

comment on function fiscal.create_note_v3(
    uuid, jsonb, jsonb, jsonb, jsonb, jsonb, jsonb, jsonb, uuid, text, jsonb
) is
  'Cria nota v3 + linhas + custos + rateios + IRRF + documentos + grupos + transferencias atomicamente; SECURITY DEFINER com search_path vazio.';

-- ---------------------------------------------------------------------------
-- 8. Privilegios
-- ---------------------------------------------------------------------------

revoke all on function fiscal.money_2_ok(numeric) from public;
revoke all on function fiscal.money_2_ok(numeric) from anon;
revoke all on function fiscal.money_2_ok(numeric) from authenticated;
grant execute on function fiscal.money_2_ok(numeric) to authenticated;
revoke all on function fiscal.v3_reject_unknown_keys(jsonb, text[], text) from public;
revoke all on function fiscal.v3_reject_unknown_keys(jsonb, text[], text) from anon;
revoke all on function fiscal.v3_reject_unknown_keys(jsonb, text[], text) from authenticated;
grant execute on function fiscal.v3_reject_unknown_keys(jsonb, text[], text) to authenticated;
revoke all on function fiscal.v3_validate_collections(jsonb, jsonb, jsonb, jsonb, jsonb, jsonb, jsonb) from public;
revoke all on function fiscal.v3_validate_collections(jsonb, jsonb, jsonb, jsonb, jsonb, jsonb, jsonb) from anon;
revoke all on function fiscal.v3_validate_collections(jsonb, jsonb, jsonb, jsonb, jsonb, jsonb, jsonb) from authenticated;
grant execute on function fiscal.v3_validate_collections(jsonb, jsonb, jsonb, jsonb, jsonb, jsonb, jsonb) to authenticated;
revoke all on function fiscal.v3_components_hash(jsonb, jsonb, jsonb, jsonb, jsonb, jsonb, jsonb) from public;
revoke all on function fiscal.v3_components_hash(jsonb, jsonb, jsonb, jsonb, jsonb, jsonb, jsonb) from anon;
revoke all on function fiscal.v3_components_hash(jsonb, jsonb, jsonb, jsonb, jsonb, jsonb, jsonb) from authenticated;
grant execute on function fiscal.v3_components_hash(jsonb, jsonb, jsonb, jsonb, jsonb, jsonb, jsonb) to authenticated;
revoke all on function fiscal.validate_note_content_v3_hardened(jsonb) from public;
revoke all on function fiscal.validate_note_content_v3_hardened(jsonb) from anon;
revoke all on function fiscal.validate_note_content_v3_hardened(jsonb) from authenticated;
grant execute on function fiscal.validate_note_content_v3_hardened(jsonb) to authenticated;
revoke all on function fiscal.guard_note_v3_hardened() from public;
revoke all on function fiscal.guard_note_v3_hardened() from anon;
revoke all on function fiscal.guard_note_v3_hardened() from authenticated;
revoke all on function fiscal.guard_import_row_mutation() from public;
revoke all on function fiscal.guard_import_row_mutation() from anon;
revoke all on function fiscal.guard_import_row_mutation() from authenticated;
revoke all on function fiscal.guard_note_irrf_update() from public;
revoke all on function fiscal.guard_note_irrf_update() from anon;
revoke all on function fiscal.guard_note_irrf_update() from authenticated;
revoke all on function fiscal.check_note_import_reference() from public;
revoke all on function fiscal.check_note_import_reference() from anon;
revoke all on function fiscal.check_note_import_reference() from authenticated;

revoke all on function fiscal.v3_components_hash_persisted(uuid) from public;
revoke all on function fiscal.v3_components_hash_persisted(uuid) from anon;
revoke all on function fiscal.v3_components_hash_persisted(uuid) from authenticated;
revoke all on function fiscal.validate_note_components_hash(uuid) from public;
revoke all on function fiscal.validate_note_components_hash(uuid) from anon;
revoke all on function fiscal.validate_note_components_hash(uuid) from authenticated;
revoke all on function fiscal.deferred_components_hash_check() from public;
revoke all on function fiscal.deferred_components_hash_check() from anon;
revoke all on function fiscal.deferred_components_hash_check() from authenticated;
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
revoke all on function fiscal.v3_replay_check(fiscal.notes, text, uuid, boolean) from public;
revoke all on function fiscal.v3_replay_check(fiscal.notes, text, uuid, boolean) from anon;
revoke all on function fiscal.v3_replay_check(fiscal.notes, text, uuid, boolean) from authenticated;

-- A2.52: componentes v3 nao aceitam escrita direta de cliente. A RPC v3 e
-- SECURITY DEFINER e valida o hash adiado no commit.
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

revoke all on function fiscal.create_note_v3(uuid, jsonb, jsonb, jsonb, jsonb, jsonb, jsonb, jsonb, uuid, text, jsonb) from public;
revoke all on function fiscal.create_note_v3(uuid, jsonb, jsonb, jsonb, jsonb, jsonb, jsonb, jsonb, uuid, text, jsonb) from anon;
grant execute on function fiscal.create_note_v3(uuid, jsonb, jsonb, jsonb, jsonb, jsonb, jsonb, jsonb, uuid, text, jsonb) to authenticated;
