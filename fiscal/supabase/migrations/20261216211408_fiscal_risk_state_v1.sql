-- Estado operacional do Gerenciamento de Risco, separado do livro fiscal.
-- A gravação usa revisão otimista para impedir sobrescrita silenciosa entre abas.

create table if not exists fiscal.risk_state (
    owner_id uuid primary key references auth.users(id) on delete cascade,
    state jsonb not null,
    revision bigint not null default 1,
    created_at timestamptz not null default pg_catalog.now(),
    updated_at timestamptz not null default pg_catalog.now(),
    constraint risk_state_revision_positive check (revision > 0),
    constraint risk_state_payload_object check (jsonb_typeof(state) = 'object'),
    constraint risk_state_payload_size check (octet_length(state::text) <= 5242880)
);

alter table fiscal.risk_state enable row level security;

drop policy if exists risk_state_select_own on fiscal.risk_state;
create policy risk_state_select_own
    on fiscal.risk_state
    for select
    to authenticated
    using ((select auth.uid()) = owner_id);

drop policy if exists risk_state_insert_own on fiscal.risk_state;
create policy risk_state_insert_own
    on fiscal.risk_state
    for insert
    to authenticated
    with check ((select auth.uid()) = owner_id);

drop policy if exists risk_state_update_own on fiscal.risk_state;
create policy risk_state_update_own
    on fiscal.risk_state
    for update
    to authenticated
    using ((select auth.uid()) = owner_id)
    with check ((select auth.uid()) = owner_id);

revoke all on table fiscal.risk_state from public, anon;
grant select, insert, update on table fiscal.risk_state to authenticated;

create or replace function fiscal.save_risk_state_v1(
    p_state jsonb,
    p_expected_revision bigint
)
returns table (
    state jsonb,
    revision bigint,
    updated_at timestamptz
)
language plpgsql
security invoker
set search_path = ''
as $$
declare
    v_owner uuid := auth.uid();
    v_row fiscal.risk_state%rowtype;
begin
    if v_owner is null then
        raise exception 'Sessao autenticada obrigatoria.'
            using errcode = '42501';
    end if;

    if p_state is null or jsonb_typeof(p_state) <> 'object' then
        raise exception 'Estado do Risco deve ser um objeto JSON.'
            using errcode = '22023';
    end if;

    if octet_length(p_state::text) > 5242880 then
        raise exception 'Estado do Risco excede 5 MiB.'
            using errcode = '22023';
    end if;

    if p_expected_revision is null or p_expected_revision < 0 then
        raise exception 'Revisao esperada invalida.'
            using errcode = '22023';
    end if;

    if p_expected_revision = 0 then
        insert into fiscal.risk_state (owner_id, state, revision)
        values (v_owner, p_state, 1)
        on conflict (owner_id) do nothing
        returning * into v_row;
    else
        update fiscal.risk_state as current_state
           set state = p_state,
               revision = current_state.revision + 1,
               updated_at = pg_catalog.now()
         where current_state.owner_id = v_owner
           and current_state.revision = p_expected_revision
        returning current_state.* into v_row;
    end if;

    if not found then
        raise exception 'O estado do Risco foi alterado em outra sessao. Atualize os dados antes de salvar novamente.'
            using errcode = '40001';
    end if;

    return query
        select v_row.state, v_row.revision, v_row.updated_at;
end;
$$;

revoke all on function fiscal.save_risk_state_v1(jsonb, bigint) from public, anon;
grant execute on function fiscal.save_risk_state_v1(jsonb, bigint) to authenticated;

comment on table fiscal.risk_state is
    'Estado operacional privado do Gerenciamento de Risco; separado das notas e operacoes fiscais.';
comment on function fiscal.save_risk_state_v1(jsonb, bigint) is
    'Grava estado de Risco com controle atomico de revisao; exige sessao e politicas RLS do proprio usuario.';
