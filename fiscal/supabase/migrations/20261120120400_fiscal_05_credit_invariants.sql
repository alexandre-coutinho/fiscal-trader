-- DayTrade-SwingTrade — auditoria sem conteúdo fiscal e invariantes de crédito.
-- Corrige achados da revisão independente das Unidades 1 e 2.

-- ---------------------------------------------------------------------------
-- Auditoria: guarda identificadores, situação e nomes dos campos alterados,
-- nunca o conteúdo fiscal (valor, documento, observação, divergência).
-- ---------------------------------------------------------------------------

alter table fiscal.audit_log
    add column if not exists changed text[] not null default '{}';

create or replace function fiscal.audit_meta(data jsonb)
returns jsonb
language sql
immutable
set search_path = ''
as $$
    select jsonb_strip_nulls(jsonb_build_object(
        'id', data -> 'id',
        'status', data -> 'status',
        'requires_analysis', data -> 'requires_analysis'
    ));
$$;

create or replace function fiscal.log_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_before  jsonb;
    v_after   jsonb;
    v_owner   uuid;
    v_id      uuid;
    v_changed text[];
begin
    if tg_op = 'DELETE' then
        v_before := to_jsonb(old);
    elsif tg_op = 'UPDATE' then
        v_before := to_jsonb(old);
        v_after  := to_jsonb(new);
    else
        v_after := to_jsonb(new);
    end if;

    if tg_op = 'UPDATE' then
        select coalesce(array_agg(k order by k), '{}'::text[])
        into v_changed
        from (
            select jsonb_object_keys(coalesce(v_before, '{}'::jsonb)) as k
            union
            select jsonb_object_keys(coalesce(v_after, '{}'::jsonb)) as k
        ) chaves
        where k <> 'updated_at'
          and coalesce(v_before -> k, 'null'::jsonb)
              is distinct from coalesce(v_after -> k, 'null'::jsonb);
    else
        v_changed := '{}'::text[];
    end if;

    v_owner := coalesce((v_after ->> 'owner_id')::uuid, (v_before ->> 'owner_id')::uuid);
    v_id    := coalesce((v_after ->> 'id')::uuid, (v_before ->> 'id')::uuid);

    insert into fiscal.audit_log
        (owner_id, actor, action, entity, entity_id, before, after, changed)
    values (
        v_owner,
        auth.uid(),
        lower(tg_op),
        tg_table_name,
        v_id,
        case when v_before is null then null else fiscal.audit_meta(v_before) end,
        case when v_after  is null then null else fiscal.audit_meta(v_after)  end,
        v_changed
    );

    return coalesce(new, old);
end;
$$;

-- ---------------------------------------------------------------------------
-- Crédito: nasce pendente, campos de origem imutáveis, homologação com
-- evidência distinta do relato e rejeição sem volta.
-- ---------------------------------------------------------------------------

create or replace function fiscal.guard_credit_lot_insert()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
    if new.status <> 'pendente_conciliacao' then
        raise exception 'Crédito precisa nascer pendente de conciliação.';
    end if;
    if not new.requires_analysis then
        raise exception 'Crédito precisa nascer exigindo análise.';
    end if;
    if new.evidence_reference is not null then
        raise exception 'Crédito novo não pode nascer com evidência de homologação.';
    end if;
    return new;
end;
$$;

create or replace function fiscal.guard_credit_lot_update()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
    if new.kind is distinct from old.kind
       or new.modality is distinct from old.modality
       or new.asset_category is distinct from old.asset_category
       or new.market is distinct from old.market
       or new.origin_year is distinct from old.origin_year
       or new.origin_month is distinct from old.origin_month
       or new.original_amount is distinct from old.original_amount
       or new.source_kind is distinct from old.source_kind
       or new.source_reference is distinct from old.source_reference
       or new.source_document_id is distinct from old.source_document_id
       or new.created_at is distinct from old.created_at then
        raise exception 'Campos de origem do crédito são imutáveis.';
    end if;

    if old.status = 'rejeitado' and new.status <> 'rejeitado' then
        raise exception 'Crédito rejeitado não pode voltar a outra situação.';
    end if;

    if old.status = 'homologado' and new.status = 'pendente_conciliacao' then
        raise exception 'Homologação não pode ser desfeita por edição; registre um novo crédito.';
    end if;

    if new.status = 'homologado'
       and (new.evidence_reference is null or btrim(new.evidence_reference) = '') then
        raise exception 'Homologação exige evidência.';
    end if;

    if new.status = 'homologado' and old.status <> 'homologado'
       and new.source_kind = 'relato_operador'
       and lower(btrim(new.evidence_reference)) = lower(btrim(new.source_reference)) then
        raise exception 'O relato de origem não é evidência suficiente para homologar.';
    end if;

    if new.status = 'rejeitado' and new.requires_analysis then
        raise exception 'Crédito rejeitado precisa ter análise concluída.';
    end if;

    return new;
end;
$$;

-- ---------------------------------------------------------------------------
-- Movimento: inclusão única e igual ao valor original; utilização limitada ao
-- saldo e só em crédito homologado/analisado; estorno do mesmo crédito, uma vez.
-- ---------------------------------------------------------------------------

create or replace function fiscal.guard_credit_movement()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_lot      fiscal.credit_lots%rowtype;
    v_saldo    numeric(18,2);
    v_original fiscal.credit_movements%rowtype;
begin
    select *
    into v_lot
    from fiscal.credit_lots
    where id = new.credit_id
      and owner_id = new.owner_id
    for update;

    if not found then
        raise exception 'Crédito do movimento não existe.';
    end if;

    if new.kind = 'inclusao' then
        if exists (
            select 1 from fiscal.credit_movements where credit_id = new.credit_id
        ) then
            raise exception 'Crédito já tem inclusão inicial.';
        end if;
        if new.delta <> v_lot.original_amount then
            raise exception 'Inclusão precisa igualar o valor original do crédito.';
        end if;
    elsif not exists (
        select 1
        from fiscal.credit_movements
        where credit_id = new.credit_id and kind = 'inclusao'
    ) then
        raise exception 'O primeiro movimento do crédito precisa ser a inclusão.';
    end if;

    select coalesce(sum(delta), 0)::numeric(18,2)
    into v_saldo
    from fiscal.credit_movements
    where credit_id = new.credit_id;

    if new.kind = 'utilizacao' then
        if v_lot.status <> 'homologado' or v_lot.requires_analysis then
            raise exception 'Utilização exige crédito homologado e analisado.';
        end if;
        if abs(new.delta) > v_saldo then
            raise exception 'Utilização maior que o saldo disponível.';
        end if;
    end if;

    if new.kind = 'estorno' then
        if new.reverses_movement_id is null then
            raise exception 'Estorno precisa indicar o movimento estornado.';
        end if;
        select *
        into v_original
        from fiscal.credit_movements
        where id = new.reverses_movement_id
          and owner_id = new.owner_id;

        if not found then
            raise exception 'Movimento estornado não existe.';
        end if;
        if v_original.kind <> 'utilizacao' or v_original.credit_id <> new.credit_id then
            raise exception 'Estorno precisa referenciar utilização do mesmo crédito.';
        end if;
        if new.delta <> abs(v_original.delta) then
            raise exception 'Estorno precisa devolver o valor da utilização.';
        end if;
        if exists (
            select 1 from fiscal.credit_movements
            where reverses_movement_id = new.reverses_movement_id
        ) then
            raise exception 'Movimento já estornado.';
        end if;
    end if;

    if v_saldo + new.delta < 0 then
        raise exception 'Saldo do crédito não pode ficar negativo.';
    end if;

    return new;
end;
$$;

-- Constraints concretas para o que não depende de soma de linhas.
create unique index if not exists credit_movements_one_inclusion
    on fiscal.credit_movements (credit_id)
    where kind = 'inclusao';

create unique index if not exists credit_movements_one_reversal
    on fiscal.credit_movements (reverses_movement_id)
    where kind = 'estorno' and reverses_movement_id is not null;

drop trigger if exists credit_lots_insert_guard on fiscal.credit_lots;
create trigger credit_lots_insert_guard
    before insert on fiscal.credit_lots
    for each row execute function fiscal.guard_credit_lot_insert();

drop trigger if exists credit_lots_update_guard on fiscal.credit_lots;
create trigger credit_lots_update_guard
    before update on fiscal.credit_lots
    for each row execute function fiscal.guard_credit_lot_update();

drop trigger if exists credit_lots_touch on fiscal.credit_lots;
create trigger credit_lots_touch
    before update on fiscal.credit_lots
    for each row execute function fiscal.touch_updated_at();

drop trigger if exists credit_movements_guard on fiscal.credit_movements;
create trigger credit_movements_guard
    before insert on fiscal.credit_movements
    for each row execute function fiscal.guard_credit_movement();

revoke all on function fiscal.audit_meta(jsonb) from public;
revoke all on function fiscal.audit_meta(jsonb) from anon;
revoke all on function fiscal.audit_meta(jsonb) from authenticated;
revoke all on function fiscal.guard_credit_lot_insert() from public;
revoke all on function fiscal.guard_credit_lot_insert() from anon;
revoke all on function fiscal.guard_credit_lot_insert() from authenticated;
revoke all on function fiscal.guard_credit_lot_update() from public;
revoke all on function fiscal.guard_credit_lot_update() from anon;
revoke all on function fiscal.guard_credit_lot_update() from authenticated;
revoke all on function fiscal.guard_credit_movement() from public;
revoke all on function fiscal.guard_credit_movement() from anon;
revoke all on function fiscal.guard_credit_movement() from authenticated;
