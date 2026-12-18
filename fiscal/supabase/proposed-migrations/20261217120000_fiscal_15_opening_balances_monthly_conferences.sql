-- Saldos consolidados de abertura e conferencias mensais do Fiscal.
-- Mantem estes conceitos separados de credit_lots e monthly_assessments:
-- abertura e um saldo agregado por modalidade; conferencia e checklist operacional.

create table if not exists fiscal.opening_balances (
    id                    uuid primary key default gen_random_uuid(),
    owner_id              uuid not null default auth.uid()
                              references auth.users(id) on delete cascade,
    modality              text not null
                              check (modality in ('day_trade', 'comum')),
    amount                numeric(18,2) not null check (amount > 0),
    base_date             date not null,
    origin_year           integer not null check (origin_year between 1990 and 2100),
    tax_exercise          integer not null check (tax_exercise between 1990 and 2100),
    first_usable_month    date not null,
    status                text not null default 'pendente_conciliacao'
                              check (status in ('pendente_conciliacao', 'homologado', 'rejeitado')),
    source_kind           text not null
                              check (source_kind in (
                                  'declaracao_irpf', 'extrato', 'relato_operador', 'outro')),
    source_reference      text not null check (btrim(source_reference) <> ''),
    evidence_reference    text,
    evidence_items        jsonb not null default '[]'::jsonb check (jsonb_typeof(evidence_items) = 'array'),
    observation           text,
    responsible           text,
    homologation          jsonb,
    legacy_record_id      text not null check (btrim(legacy_record_id) <> ''),
    source_snapshot_sha256 text not null
                              check (source_snapshot_sha256 ~ '^[0-9a-f]{64}$'),
    created_at            timestamptz not null default now(),
    updated_at            timestamptz not null default now(),
    constraint opening_balances_first_month check (
        date_trunc('month', first_usable_month)::date = first_usable_month
    ),
    constraint opening_balances_origin_year_matches check (
        extract(year from base_date)::integer = origin_year
    ),
    constraint opening_balances_homologation_object check (
        homologation is null or jsonb_typeof(homologation) = 'object'
    ),
    constraint opening_balances_homologated_evidence check (
        status <> 'homologado'
        or (
            nullif(btrim(evidence_reference), '') is not null
            and jsonb_typeof(homologation) = 'object'
            and homologation -> 'confirmacao_independencia' = 'true'::jsonb
            and nullif(btrim(homologation ->> 'who'), '') is not null
            and nullif(btrim(homologation ->> 'at'), '') is not null
            and (homologation ->> 'at') ~ '^[0-9]{4}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])T([01][0-9]|2[0-3]):[0-5][0-9]:[0-5][0-9](\.[0-9]{1,6})?(Z|[+-](0[0-9]|1[0-4]):[0-5][0-9])$'
        )
    ),
    unique (owner_id, base_date, modality),
    unique (owner_id, legacy_record_id)
);

comment on table fiscal.opening_balances is
    'Saldos consolidados de abertura por modalidade; nao substituem lotes individualizados de crédito.';

create index if not exists opening_balances_owner_base_idx
    on fiscal.opening_balances (owner_id, base_date);

create table if not exists fiscal.monthly_conferences (
    id                     uuid primary key default gen_random_uuid(),
    owner_id               uuid not null default auth.uid()
                               references auth.users(id) on delete cascade,
    competence_month       date not null,
    status                 text not null
                               check (status in ('pendente', 'conferido', 'sem_operacoes')),
    occurred_at            timestamptz,
    who                    text,
    note                   text,
    reopened_at            timestamptz,
    source_snapshot_sha256 text
                               check (source_snapshot_sha256 is null
                                      or source_snapshot_sha256 ~ '^[0-9a-f]{64}$'),
    created_at             timestamptz not null default now(),
    updated_at             timestamptz not null default now(),
    constraint monthly_conferences_first_day check (
        date_trunc('month', competence_month)::date = competence_month
    ),
    constraint monthly_conferences_completed_metadata check (
        status = 'pendente'
        or (occurred_at is not null and nullif(btrim(who), '') is not null)
    ),
    unique (owner_id, competence_month)
);

comment on table fiscal.monthly_conferences is
    'Checklist mensal de conferência; sem_operacoes não representa uma apuração tributária.';

create index if not exists monthly_conferences_owner_month_idx
    on fiscal.monthly_conferences (owner_id, competence_month);

-- RLS: cada operador consulta e altera somente os próprios registros.
alter table fiscal.opening_balances enable row level security;
alter table fiscal.monthly_conferences enable row level security;

drop policy if exists opening_balances_select_own on fiscal.opening_balances;
create policy opening_balances_select_own
    on fiscal.opening_balances for select to authenticated
    using ((select auth.uid()) = owner_id);

drop policy if exists opening_balances_insert_own on fiscal.opening_balances;
create policy opening_balances_insert_own
    on fiscal.opening_balances for insert to authenticated
    with check ((select auth.uid()) = owner_id);

drop policy if exists opening_balances_update_own on fiscal.opening_balances;
create policy opening_balances_update_own
    on fiscal.opening_balances for update to authenticated
    using ((select auth.uid()) = owner_id)
    with check ((select auth.uid()) = owner_id);

drop policy if exists monthly_conferences_select_own on fiscal.monthly_conferences;
create policy monthly_conferences_select_own
    on fiscal.monthly_conferences for select to authenticated
    using ((select auth.uid()) = owner_id);

drop policy if exists monthly_conferences_insert_own on fiscal.monthly_conferences;
create policy monthly_conferences_insert_own
    on fiscal.monthly_conferences for insert to authenticated
    with check ((select auth.uid()) = owner_id);

drop policy if exists monthly_conferences_update_own on fiscal.monthly_conferences;
create policy monthly_conferences_update_own
    on fiscal.monthly_conferences for update to authenticated
    using ((select auth.uid()) = owner_id)
    with check ((select auth.uid()) = owner_id);

revoke all on table fiscal.opening_balances from public, anon;
revoke all on table fiscal.monthly_conferences from public, anon;
grant select, insert, update on table fiscal.opening_balances to authenticated;
grant select, insert, update on table fiscal.monthly_conferences to authenticated;

-- Auditoria guarda apenas id/status/nomes de campos alterados; não armazena valores,
-- referência de declaração, observações ou evidência documental.
-- Homologacao exige timestamp real e conversivel, alem do formato declarado
-- na constraint; o texto original permanece intacto no JSONB.
create or replace function fiscal.guard_opening_balance_homologation()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
declare
    v_at text;
begin
    if new.status = 'homologado' then
        if new.homologation is null or jsonb_typeof(new.homologation) <> 'object' then
            raise exception 'Homologacao exige objeto JSON.' using errcode = '23514';
        end if;
        v_at := new.homologation ->> 'at';
        if v_at is null or btrim(v_at) = '' then
            raise exception 'Homologacao exige timestamp.' using errcode = '23514';
        end if;
        begin
            perform v_at::timestamptz;
        exception when others then
            raise exception 'Homologacao exige timestamp valido.' using errcode = '23514';
        end;
    end if;
    return new;
end;
$$;

revoke all on function fiscal.guard_opening_balance_homologation() from public, anon, authenticated;

drop trigger if exists opening_balances_homologation_guard on fiscal.opening_balances;
create trigger opening_balances_homologation_guard
    before insert or update on fiscal.opening_balances
    for each row execute function fiscal.guard_opening_balance_homologation();

drop trigger if exists opening_balances_touch_updated_at on fiscal.opening_balances;
create trigger opening_balances_touch_updated_at
    before update on fiscal.opening_balances
    for each row execute function fiscal.touch_updated_at();

drop trigger if exists opening_balances_audit on fiscal.opening_balances;
create trigger opening_balances_audit
    after insert or update on fiscal.opening_balances
    for each row execute function fiscal.log_change();

drop trigger if exists monthly_conferences_touch_updated_at on fiscal.monthly_conferences;
create trigger monthly_conferences_touch_updated_at
    before update on fiscal.monthly_conferences
    for each row execute function fiscal.touch_updated_at();

drop trigger if exists monthly_conferences_audit on fiscal.monthly_conferences;
create trigger monthly_conferences_audit
    after insert or update on fiscal.monthly_conferences
    for each row execute function fiscal.log_change();
