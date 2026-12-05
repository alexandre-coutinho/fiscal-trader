-- DayTrade-SwingTrade — RPC create_note (fase 3).
-- Candidato: NÃO aplicar no Supabase real sem aprovação explícita.
-- Requer a Migration 06 rev2 aplicada.
--
-- Princípios:
--   * SECURITY INVOKER: a RLS do chamador vale para notes/trades.
--   * owner_id vem exclusivamente de auth.uid(); não há parâmetro de dono.
--   * nota + linhas na mesma transação; qualquer falha desfaz tudo.
--   * content validado pela allowlist da Migration 06.
--   * hash calculado pelo banco; versão por substituição.

create or replace function fiscal.create_note(
    p_client_id uuid,
    p_content jsonb,
    p_supersedes_id uuid default null
)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
    v_owner       uuid := auth.uid();
    v_header      jsonb;
    v_summary     jsonb;
    v_line        jsonb;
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
    v_line_count  integer;
    v_constraint  text;
begin
    if v_owner is null then
        raise exception 'Contexto autenticado obrigatório para criar nota.'
            using errcode = '42501';
    end if;
    if p_client_id is null then
        raise exception 'client_id é obrigatório.'
            using errcode = '22023';
    end if;
    if p_content is null then
        raise exception 'content é obrigatório.'
            using errcode = '22023';
    end if;

    perform fiscal.validate_note_content(p_content);
    v_header  := p_content -> 'header';
    v_summary := p_content -> 'summary';

    v_broker     := (v_header ->> 'broker_id')::uuid;
    v_account    := (v_header ->> 'account_id')::uuid;
    v_trade_date := (v_header ->> 'trade_date')::date;

    if v_account is null then
        raise exception 'account_id é obrigatório para gravar as operações; cadastre uma conta com rótulo (sem número).'
            using errcode = '22023';
    end if;

    v_hash := fiscal.sha256_text(p_content::text);

    -- Idempotência: mesmo client_id e mesmo conteúdo devolve o original.
    select *
    into v_existing
    from fiscal.notes
    where owner_id = v_owner
      and client_id = p_client_id;

    if found then
        if v_existing.content_sha256 <> v_hash then
            raise exception 'Conflito: client_id já existe com conteúdo diferente.'
                using errcode = 'P0001';
        end if;
        if v_existing.supersedes_id is distinct from p_supersedes_id then
            raise exception 'Conflito: client_id já existe com outra versão de origem.'
                using errcode = 'P0001';
        end if;
        return jsonb_build_object(
            'status', 'replayed',
            'replayed', true,
            'id', v_existing.id,
            'client_id', v_existing.client_id,
            'version', v_existing.version,
            'note_status', v_existing.status,
            'supersedes_id', v_existing.supersedes_id,
            'content_sha256', v_existing.content_sha256,
            'line_count', (select count(*) from fiscal.trades t where t.note_id = v_existing.id),
            'created_at', v_existing.created_at
        );
    end if;

    -- Mesmo conteúdo com outro client_id: deduplica pelo hash.
    select *
    into v_existing
    from fiscal.notes
    where owner_id = v_owner
      and content_sha256 = v_hash;

    if found then
        if v_existing.supersedes_id is distinct from p_supersedes_id then
            raise exception 'Conflito: conteúdo já existe em outra versão de origem.'
                using errcode = 'P0001';
        end if;
        return jsonb_build_object(
            'status', 'replayed',
            'replayed', true,
            'id', v_existing.id,
            'client_id', v_existing.client_id,
            'version', v_existing.version,
            'note_status', v_existing.status,
            'supersedes_id', v_existing.supersedes_id,
            'content_sha256', v_existing.content_sha256,
            'line_count', (select count(*) from fiscal.trades t where t.note_id = v_existing.id),
            'created_at', v_existing.created_at
        );
    end if;

    if not exists (
        select 1 from fiscal.brokers b
        where b.id = v_broker and b.owner_id = v_owner
    ) then
        raise exception 'Corretora não existe para este operador.'
            using errcode = '22023';
    end if;
    if not exists (
        select 1 from fiscal.accounts a
        where a.id = v_account
          and a.owner_id = v_owner
          and a.broker_id = v_broker
    ) then
        raise exception 'Conta não existe para esta corretora/operador.'
            using errcode = '22023';
    end if;

    if p_supersedes_id is null then
        v_version := 1;
    else
        select *
        into v_prev
        from fiscal.notes
        where id = p_supersedes_id
          and owner_id = v_owner;

        if not found then
            raise exception 'Nota a substituir não existe para este operador.'
                using errcode = '42501';
        end if;
        if v_prev.status <> 'lancada' then
            raise exception 'Só a versão vigente (lancada) pode ser substituída.'
                using errcode = '22023';
        end if;
        v_version := v_prev.version + 1;
    end if;

    insert into fiscal.notes (
        owner_id, client_id, broker_id, account_id, mode, note_number,
        note_sheet, trade_date, gross_value, total_costs, total_net,
        irrf, irrf_day_trade, total_conference, content, content_sha256,
        supersedes_id, version
    ) values (
        v_owner, p_client_id, v_broker, v_account,
        v_header ->> 'mode',
        v_header ->> 'note_number',
        (v_header ->> 'note_sheet')::integer,
        v_trade_date,
        (v_summary ->> 'gross_value')::numeric,
        (v_summary ->> 'total_costs')::numeric,
        (v_summary ->> 'total_net')::numeric,
        (v_summary ->> 'irrf')::numeric,
        (v_summary ->> 'irrf_day_trade')::numeric,
        case when jsonb_typeof(v_summary -> 'total_conference') = 'null'
             then null
             else (v_summary ->> 'total_conference')::numeric
        end,
        p_content,
        v_hash,
        p_supersedes_id,
        v_version
    )
    returning * into v_note;

    for v_line in select value from jsonb_array_elements(p_content -> 'lines')
    loop
        v_ticker := upper(btrim(v_line ->> 'ticker'));
        v_line_number := (v_line ->> 'line_number')::integer;

        select i.id
        into v_instrument
        from fiscal.instruments i
        where i.ticker = v_ticker;

        if not found then
            raise exception 'Instrumento % não cadastrado no catálogo.', v_ticker
                using errcode = 'P0002';
        end if;

        insert into fiscal.trades (
            owner_id, account_id, instrument_id, trade_date, executed_at,
            side, quantity, price, gross_value, fees, irrf, modality,
            execution_ref, note_id, line_number, direction
        ) values (
            v_owner, v_account, v_instrument, v_trade_date,
            (v_trade_date::timestamp at time zone 'America/Sao_Paulo'),
            v_line ->> 'side',
            (v_line ->> 'quantity')::numeric,
            (v_line ->> 'price')::numeric,
            (v_line ->> 'gross_value')::numeric,
            (v_line ->> 'fees')::numeric,
            (v_line ->> 'irrf')::numeric,
            v_line ->> 'modality',
            p_client_id::text || ':' || v_line_number::text,
            v_note.id,
            v_line_number,
            v_line ->> 'direction'
        );
    end loop;

    v_line_count := jsonb_array_length(p_content -> 'lines');

    return jsonb_build_object(
        'status', 'created',
        'replayed', false,
        'id', v_note.id,
        'client_id', v_note.client_id,
        'version', v_note.version,
        'note_status', v_note.status,
        'supersedes_id', v_note.supersedes_id,
        'content_sha256', v_note.content_sha256,
        'line_count', v_line_count,
        'created_at', v_note.created_at
    );

exception
    when unique_violation then
        get stacked diagnostics v_constraint = constraint_name;

        -- Corrida de reenvio: outra transação pode ter criado a mesma nota.
        select *
        into v_existing
        from fiscal.notes
        where owner_id = v_owner
          and client_id = p_client_id;

        if found then
            if v_existing.content_sha256 is distinct from v_hash
               or v_existing.supersedes_id is distinct from p_supersedes_id then
                raise exception 'Conflito: client_id já existe com outro conteúdo/origem.'
                    using errcode = 'P0001';
            end if;
            return jsonb_build_object(
                'status', 'replayed',
                'replayed', true,
                'id', v_existing.id,
                'client_id', v_existing.client_id,
                'version', v_existing.version,
                'note_status', v_existing.status,
                'supersedes_id', v_existing.supersedes_id,
                'content_sha256', v_existing.content_sha256,
                'line_count', (select count(*) from fiscal.trades t where t.note_id = v_existing.id),
                'created_at', v_existing.created_at
            );
        end if;

        select *
        into v_existing
        from fiscal.notes
        where owner_id = v_owner
          and content_sha256 = v_hash;

        if found then
            if v_existing.supersedes_id is distinct from p_supersedes_id then
                raise exception 'Conflito: conteúdo já existe em outra origem.'
                    using errcode = 'P0001';
            end if;
            return jsonb_build_object(
                'status', 'replayed',
                'replayed', true,
                'id', v_existing.id,
                'client_id', v_existing.client_id,
                'version', v_existing.version,
                'note_status', v_existing.status,
                'supersedes_id', v_existing.supersedes_id,
                'content_sha256', v_existing.content_sha256,
                'line_count', (select count(*) from fiscal.trades t where t.note_id = v_existing.id),
                'created_at', v_existing.created_at
            );
        end if;

        raise exception 'Conflito de nota (%).', coalesce(v_constraint, 'restrição única')
            using errcode = 'P0001';
end;
$$;

comment on function fiscal.create_note(uuid, jsonb, uuid) is
  'Cria nota + operações atomicamente; owner_id vem de auth.uid(); SECURITY INVOKER.';

-- A RPC é invoker e chama três funções puras da Migration 06 (validação,
-- conversão numérica e hash). Elas não acessam tabelas; a execução é liberada
-- só para authenticated.
grant execute on function fiscal.validate_note_content(jsonb) to authenticated;
grant execute on function fiscal.note_number_field(jsonb, text) to authenticated;
grant execute on function fiscal.sha256_text(text) to authenticated;

revoke all on function fiscal.create_note(uuid, jsonb, uuid) from public;
revoke all on function fiscal.create_note(uuid, jsonb, uuid) from anon;
grant execute on function fiscal.create_note(uuid, jsonb, uuid) to authenticated;
