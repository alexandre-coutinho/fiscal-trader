-- Corrige a divergencia entre a Migration 15 aplicada originalmente
-- no Supabase e as invariantes adicionais presentes no repositorio.
-- A SQL historica exata esta preservada em ../applied-migrations/.
-- Esta migration nao recria tabelas nem altera os registros existentes.

-- source_kind: inclui relato_operador, aceito pela camada de aplicacao.
alter table fiscal.opening_balances
    drop constraint if exists opening_balances_source_kind_check;

alter table fiscal.opening_balances
    add constraint opening_balances_source_kind_check
    check (source_kind in (
        'declaracao_irpf', 'extrato', 'relato_operador', 'outro'
    )) not valid;

alter table fiscal.opening_balances
    validate constraint opening_balances_source_kind_check;

-- homologation deve ser NULL ou um objeto JSON (nunca array/escalar).
alter table fiscal.opening_balances
    drop constraint if exists opening_balances_homologation_object;

alter table fiscal.opening_balances
    add constraint opening_balances_homologation_object
    check (
        homologation is null
        or jsonb_typeof(homologation) = 'object'
    ) not valid;

alter table fiscal.opening_balances
    validate constraint opening_balances_homologation_object;

-- Homologacao exige evidencia, confirmacao booleana explicita, responsavel
-- e timestamp ISO com fuso. O operador @> evita que chave ausente produza
-- NULL e seja aceita por uma CHECK do PostgreSQL.
alter table fiscal.opening_balances
    drop constraint if exists opening_balances_homologated_evidence;

alter table fiscal.opening_balances
    add constraint opening_balances_homologated_evidence
    check (
        status <> 'homologado'
        or (
            nullif(btrim(evidence_reference), '') is not null
            and homologation is not null
            and jsonb_typeof(homologation) = 'object'
            and homologation @> '{"confirmacao_independencia": true}'::jsonb
            and nullif(btrim(homologation ->> 'who'), '') is not null
            and nullif(btrim(homologation ->> 'at'), '') is not null
            and (homologation ->> 'at') ~
                '^[0-9]{4}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])T([01][0-9]|2[0-3]):[0-5][0-9]:[0-5][0-9](\.[0-9]{1,6})?(Z|[+-](0[0-9]|1[0-3]):[0-5][0-9]|[+-]14:00)$'
        )
    ) not valid;

alter table fiscal.opening_balances
    validate constraint opening_balances_homologated_evidence;

-- A CHECK de formato nao detecta datas impossiveis (por exemplo, 30/02).
-- O trigger tambem exige conversao real para timestamptz em toda nova
-- insercao/atualizacao de registro homologado.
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
        if new.homologation is null
           or jsonb_typeof(new.homologation) <> 'object' then
            raise exception 'Homologacao exige objeto JSON.'
                using errcode = '23514';
        end if;

        if not (new.homologation @> '{"confirmacao_independencia": true}'::jsonb) then
            raise exception 'Homologacao exige confirmacao de independencia.'
                using errcode = '23514';
        end if;

        v_at := new.homologation ->> 'at';
        if v_at is null or btrim(v_at) = '' then
            raise exception 'Homologacao exige timestamp.'
                using errcode = '23514';
        end if;

        if v_at !~
            '^[0-9]{4}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])T([01][0-9]|2[0-3]):[0-5][0-9]:[0-5][0-9](\.[0-9]{1,6})?(Z|[+-](0[0-9]|1[0-3]):[0-5][0-9]|[+-]14:00)$' then
            raise exception 'Homologacao exige timestamp ISO com fuso.'
                using errcode = '23514';
        end if;

        begin
            perform v_at::timestamptz;
        exception when others then
            raise exception 'Homologacao exige timestamp valido.'
                using errcode = '23514';
        end;
    end if;

    return new;
end;
$$;

revoke all on function fiscal.guard_opening_balance_homologation()
    from public, anon, authenticated;

drop trigger if exists opening_balances_homologation_guard
    on fiscal.opening_balances;

create trigger opening_balances_homologation_guard
    before insert or update on fiscal.opening_balances
    for each row
    execute function fiscal.guard_opening_balance_homologation();
