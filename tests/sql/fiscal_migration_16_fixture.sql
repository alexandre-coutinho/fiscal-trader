-- Fixture mínimo isolado para testar Migration 16 em PostgreSQL real.
-- Executar somente em banco descartável; não aponta para o Supabase remoto.
\set ON_ERROR_STOP on

do $$
begin
    create role authenticated nologin;
exception when duplicate_object then null;
end;
$$;
do $$
begin
    create role anon nologin;
exception when duplicate_object then null;
end;
$$;

create schema if not exists auth;
create schema if not exists fiscal;

create or replace function auth.uid()
returns uuid
language sql
stable
as $$
    select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
$$;

grant usage on schema auth to authenticated;
grant execute on function auth.uid() to authenticated;
grant usage on schema fiscal to authenticated;

create table fiscal.asset_categories (
    code text primary key
);
create table fiscal.markets (
    code text primary key
);
insert into fiscal.asset_categories(code) values ('acao');
insert into fiscal.markets(code) values ('a_vista');

create table fiscal.credit_lots (
    id uuid primary key default gen_random_uuid(),
    owner_id uuid not null default auth.uid(),
    kind text not null check (kind in ('prejuizo', 'irrf')),
    modality text not null check (modality in ('comum', 'day_trade')),
    asset_category text not null references fiscal.asset_categories(code),
    market text not null references fiscal.markets(code),
    origin_year integer not null check (origin_year between 1990 and 2100),
    origin_month integer check (origin_month between 1 and 12),
    original_amount numeric(18,2) not null check (original_amount > 0),
    source_kind text not null check (source_kind in (
        'declaracao_irpf', 'darf', 'extrato', 'relato_operador')),
    source_reference text not null,
    source_document_id uuid,
    status text not null default 'pendente_conciliacao'
        check (status in ('pendente_conciliacao', 'homologado', 'rejeitado')),
    requires_analysis boolean not null default true,
    divergence text,
    notes text,
    evidence_reference text,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now(),
    unique (id, owner_id)
);

create table fiscal.credit_movements (
    id uuid primary key default gen_random_uuid(),
    owner_id uuid not null default auth.uid(),
    credit_id uuid not null,
    kind text not null check (kind in ('inclusao', 'ajuste', 'utilizacao', 'estorno')),
    delta numeric(18,2) not null check (delta <> 0),
    occurred_on date not null,
    competence_month date,
    reason text not null,
    document_id uuid,
    reverses_movement_id uuid,
    created_by uuid default auth.uid(),
    created_at timestamptz not null default now(),
    unique (id, owner_id),
    foreign key (credit_id, owner_id) references fiscal.credit_lots(id, owner_id),
    foreign key (reverses_movement_id, owner_id)
        references fiscal.credit_movements(id, owner_id),
    constraint credit_movements_competence check (
        competence_month is null or date_trunc('month', competence_month)::date = competence_month),
    constraint credit_movements_sign check (
        (kind = 'utilizacao' and delta < 0)
        or (kind in ('inclusao', 'estorno') and delta > 0)
        or kind = 'ajuste'),
    constraint credit_movements_reversal check (
        kind <> 'estorno' or reverses_movement_id is not null)
);

create unique index credit_movements_one_inclusion
    on fiscal.credit_movements(credit_id) where kind='inclusao';
create unique index credit_movements_one_reversal
    on fiscal.credit_movements(reverses_movement_id)
    where kind='estorno' and reverses_movement_id is not null;

create or replace function fiscal.guard_credit_lot_insert()
returns trigger language plpgsql security definer set search_path=''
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
returns trigger language plpgsql security definer set search_path=''
as $$ begin return new; end; $$;

create or replace function fiscal.guard_credit_movement()
returns trigger language plpgsql security definer set search_path=''
as $$ begin return new; end; $$;

create or replace function fiscal.touch_updated_at()
returns trigger language plpgsql
as $$ begin new.updated_at := now(); return new; end; $$;

create or replace function fiscal.reject_mutation()
returns trigger language plpgsql security definer set search_path=''
as $$
begin
    raise exception 'Tabela %.% é append-only; use novo movimento.',
        tg_table_schema, tg_table_name
        using errcode = 'integrity_constraint_violation';
end;
$$;

create trigger credit_lots_insert_guard
before insert on fiscal.credit_lots
for each row execute function fiscal.guard_credit_lot_insert();

create trigger credit_lots_update_guard
before update on fiscal.credit_lots
for each row execute function fiscal.guard_credit_lot_update();

create trigger credit_lots_touch
before update on fiscal.credit_lots
for each row execute function fiscal.touch_updated_at();

create trigger credit_movements_guard
before insert on fiscal.credit_movements
for each row execute function fiscal.guard_credit_movement();

create trigger credit_movements_append_only
before update or delete on fiscal.credit_movements
for each row execute function fiscal.reject_mutation();

alter table fiscal.credit_lots enable row level security;
alter table fiscal.credit_movements enable row level security;

create policy credit_lots_select_own on fiscal.credit_lots
for select to authenticated using (owner_id=(select auth.uid()));
create policy credit_lots_insert_own on fiscal.credit_lots
for insert to authenticated with check (owner_id=(select auth.uid()));
create policy credit_lots_update_own on fiscal.credit_lots
for update to authenticated using (owner_id=(select auth.uid()))
with check (owner_id=(select auth.uid()));

create policy credit_movements_select_own on fiscal.credit_movements
for select to authenticated using (owner_id=(select auth.uid()));
create policy credit_movements_insert_own on fiscal.credit_movements
for insert to authenticated with check (owner_id=(select auth.uid()));

grant select, insert, update on fiscal.credit_lots to authenticated;
grant select, insert on fiscal.credit_movements to authenticated;

-- Linha legado anterior à Migration 16: client_id/creation_reason ainda não existem.
select set_config('request.jwt.claim.sub','11111111-1111-4111-8111-111111111111',false);
insert into fiscal.credit_lots (
    owner_id,kind,modality,asset_category,market,origin_year,origin_month,
    original_amount,source_kind,source_reference,status,requires_analysis
) values (
    auth.uid(),'prejuizo','day_trade','acao','a_vista',2025,null,
    50.00,'relato_operador','Legado 2025','pendente_conciliacao',true
);
insert into fiscal.credit_movements (
    owner_id,credit_id,kind,delta,occurred_on,reason,created_by
)
select owner_id,id,'inclusao',original_amount,'2025-01-02',
       'Inclusão legado',owner_id
from fiscal.credit_lots where origin_year=2025;
