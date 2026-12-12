-- Testes adicionais A1.6 para a Migration 08.
-- Requer o stack Supabase local com as migrations 01-08 e, para as partes de
-- RLS/isolamento, os dados A ja commitados pelo script:
--   fiscal/supabase/tests/fiscal_08_a16_concurrency.py
--
-- Execucao (dentro do banco local):
--   psql -v ON_ERROR_STOP=1 -f /tmp/fiscal_08_a16_additional_test.sql
--
-- Tudo roda em uma transacao e termina com ROLLBACK. Nao toca o Supabase remoto.

\set ON_ERROR_STOP on
\timing off
\set A '00000000-0000-0000-0000-00000000000a'
\set B '00000000-0000-0000-0000-00000000000b'

begin;

-- Compatibilidade do fixture: em 01-08 a coluna ainda nao existe.
alter table fiscal.notes
    add column if not exists note_lineage_id uuid;

-- Fixtures idempotentes; os dados de A/B ja podem existir do script Python.
insert into fiscal.instruments (ticker, asset_category, expiry_date)
values ('WDO F27', 'futuro_dolar', '2027-01-04')
on conflict do nothing;

insert into fiscal.brokers (id, owner_id, name)
values ('a1000000-0000-0000-0000-000000000001', :'A', 'Corretora A A16')
on conflict do nothing;
insert into fiscal.brokers (id, owner_id, name)
values ('b1000000-0000-0000-0000-000000000001', :'B', 'Corretora B A16')
on conflict do nothing;

insert into fiscal.accounts (id, owner_id, broker_id, label)
values ('a2000000-0000-0000-0000-000000000001',
        :'A', 'a1000000-0000-0000-0000-000000000001', 'conta A A16')
on conflict do nothing;
insert into fiscal.accounts (id, owner_id, broker_id, label)
values ('b2000000-0000-0000-0000-000000000001',
        :'B', 'b1000000-0000-0000-0000-000000000001', 'conta B A16')
on conflict do nothing;

create or replace function pg_temp.check(p_cond boolean, p_msg text)
returns void
language plpgsql
as $$
begin
    if p_cond is not true then
        raise exception 'FALHOU: %', p_msg using errcode = 'P0998';
    end if;
    raise notice 'OK: %', p_msg;
end;
$$;

create or replace function pg_temp.l2(
    p_line int, p_uuid uuid, p_ticker text, p_side text, p_dir text,
    p_qty numeric, p_price numeric, p_gross numeric,
    p_fees numeric default 0, p_irrf numeric default 0,
    p_mod text default 'day_trade')
returns jsonb
language sql
immutable
as $$
    select jsonb_build_object(
        'line_number', p_line, 'client_line_id', p_uuid::text,
        'ticker', p_ticker, 'side', p_side, 'direction', p_dir,
        'quantity', p_qty, 'price', p_price, 'gross_value', p_gross,
        'fees', p_fees, 'irrf', p_irrf, 'modality', p_mod);
$$;

create or replace function pg_temp.c(
    p_number text, p_lines jsonb, p_gross numeric, p_net numeric)
returns jsonb
language sql
immutable
as $$
    select jsonb_build_object(
        'schema', 'fiscal-nota-v2',
        'header', jsonb_build_object(
            'trade_date', '2026-12-03', 'note_number', p_number, 'note_sheet', 1,
            'mode', 'day_trade_futuros',
            'broker_id', 'a1000000-0000-0000-0000-000000000001',
            'account_id', 'a2000000-0000-0000-0000-000000000001'),
        'summary', jsonb_build_object(
            'gross_value', p_gross, 'total_costs', 0, 'total_net', p_net,
            'irrf', 0, 'irrf_day_trade', 0, 'total_conference', p_net),
        'lines', p_lines);
$$;

-- Contexto autenticado de A para T11/T12.
select set_config('request.jwt.claim.sub', :'A', true) as jwt_sub_a \gset
select set_config('request.jwt.claims',
    json_build_object('sub', :'A', 'role', 'authenticated')::text, true) as jwt_claims_a \gset
set local role authenticated;

-- ===========================================================================
-- T11: line_ids ordenado e replay v2 com os mesmos UUIDs.
-- ===========================================================================
\echo '== T11 line_ids ordenado e replay v2 =='
savepoint t11;
do $$
declare
    v_content jsonb;
    v_created jsonb;
    v_replay  jsonb;
    v_line1   uuid := 'a1601000-0000-0000-0000-000000000001';
    v_line2   uuid := 'a1601000-0000-0000-0000-000000000002';
    v_client  uuid := 'a1602000-0000-0000-0000-000000000001';
begin
    v_content := pg_temp.c(
        'A16-ORDER',
        jsonb_build_array(
            pg_temp.l2(2, v_line2, 'WDO F27', 'compra', 'D', 1, 20.00, 20.00),
            pg_temp.l2(1, v_line1, 'WDO F27', 'compra', 'D', 1, 10.00, 10.00)),
        30.00, 30.00);

    v_created := fiscal.create_note(v_client, v_content);
    perform pg_temp.check((v_created ->> 'status') = 'created',
        'T11 nota v2 criada');
    perform pg_temp.check(jsonb_array_length(v_created -> 'line_ids') = 2,
        'T11 line_ids com duas linhas');
    perform pg_temp.check(
        ((v_created -> 'line_ids' -> 0 ->> 'line_number') = '1')
        and ((v_created -> 'line_ids' -> 1 ->> 'line_number') = '2'),
        'T11 line_ids ordenado por line_number');
    perform pg_temp.check(
        ((v_created -> 'line_ids' -> 0 ->> 'client_line_id') = v_line1::text)
        and ((v_created -> 'line_ids' -> 1 ->> 'client_line_id') = v_line2::text),
        'T11 UUIDs na ordem do conteudo');

    v_replay := fiscal.create_note(v_client, v_content);
    perform pg_temp.check((v_replay ->> 'replayed') = 'true',
        'T11 replay sinalizado');
    perform pg_temp.check((v_replay ->> 'id') = (v_created ->> 'id'),
        'T11 replay mesmo id');
    perform pg_temp.check((v_replay -> 'line_ids') = (v_created -> 'line_ids'),
        'T11 replay mesmos line_ids');
    perform pg_temp.check(
        (select count(*) from fiscal.notes where owner_id = auth.uid() and client_id = v_client) = 1,
        'T11 replay sem duplicar nota');
end $$;
rollback to savepoint t11;

-- ===========================================================================
-- T12: supersedes com alteracao fiscal efetiva, colisao de UUID da versao
-- anterior e replay exato da correcao.
-- ===========================================================================
\echo '== T12 supersedes, colisao de UUID e replay =='
savepoint t12;
do $$
declare
    v_root      jsonb;
    v_corr      jsonb;
    v_replay    jsonb;
    v_corr_id   uuid;
    v_root_id   uuid;
    v_corr_line_ids jsonb;
    v_line1     uuid := 'a1601000-0000-0000-0000-000000000011';
    v_line2     uuid := 'a1601000-0000-0000-0000-000000000012';
    v_client1   uuid := 'a1602000-0000-0000-0000-000000000011';
    v_client2   uuid := 'a1602000-0000-0000-0000-000000000012';
    v_client3   uuid := 'a1602000-0000-0000-0000-000000000013';
begin
    v_root := fiscal.create_note(
        v_client1,
        pg_temp.c('A16-SUP', jsonb_build_array(
            pg_temp.l2(1, v_line1, 'WDO F27', 'compra', 'D', 1, 10.00, 10.00)),
            10.00, 10.00));
    perform pg_temp.check((v_root ->> 'status') = 'created',
        'T12 raiz criada');
    v_root_id := (v_root ->> 'id')::uuid;

    -- P2.3: a correcao muda preco, valor bruto e valor liquido de 10 para 11.
    v_corr := fiscal.create_note(
        v_client2,
        pg_temp.c('A16-SUP', jsonb_build_array(
            pg_temp.l2(1, v_line2, 'WDO F27', 'compra', 'D', 1, 11.00, 11.00)),
            11.00, 11.00),
        v_root_id);
    v_corr_id := (v_corr ->> 'id')::uuid;
    v_corr_line_ids := v_corr -> 'line_ids';
    perform pg_temp.check((v_corr ->> 'status') = 'created',
        'T12 correcao com alteracao fiscal criada');
    perform pg_temp.check((v_corr ->> 'version') = '2',
        'T12 correcao version 2');
    perform pg_temp.check(
        (select status from fiscal.notes where id = v_root_id) = 'substituida',
        'T12 raiz substituida');
    perform pg_temp.check(
        (select status from fiscal.notes where id = v_corr_id) = 'lancada',
        'T12 correcao vigente');
    perform pg_temp.check(
        (select client_line_id from fiscal.trades
          where note_id = v_corr_id and line_number = 1) = v_line2,
        'T12 UUID novo na correcao');
    perform pg_temp.check(
        (select price from fiscal.trades
          where note_id = v_corr_id and line_number = 1) = 11.00,
        'T12 preco da correcao persistido');
    perform pg_temp.check(
        (select gross_value from fiscal.notes where id = v_corr_id) = 11.00
        and (select total_net from fiscal.notes where id = v_corr_id) = 11.00,
        'T12 bruto e liquido da correcao persistidos');

    -- Tentativa de nova versao reutilizando o UUID da raiz, com conteudo
    -- fiscalmente diferente da versao vigente (preco 12) para passar pelo P2.3
    -- e alcancar a constraint de client_line_id.
    begin
        perform fiscal.create_note(
            v_client3,
            pg_temp.c('A16-SUP', jsonb_build_array(
                pg_temp.l2(1, v_line1, 'WDO F27', 'compra', 'D', 1, 12.00, 12.00)),
                12.00, 12.00),
            v_corr_id);
        raise exception 'T12 FALHOU: aceitou UUID da versao anterior'
            using errcode = 'P0999';
    exception
        when unique_violation then
            if sqlerrm not like '%client_line_id%' then
                raise;
            end if;
    end;

    perform pg_temp.check(
        not exists (select 1 from fiscal.notes
                     where owner_id = auth.uid() and client_id = v_client3),
        'T12 versao com UUID reutilizado desfeita');
    perform pg_temp.check(
        (select status from fiscal.notes where id = v_corr_id) = 'lancada',
        'T12 status da versao vigente preservado apos falha');
    perform pg_temp.check(
        (select count(*) from fiscal.notes where owner_id = auth.uid()
          and note_number = 'A16-SUP' and status = 'lancada') = 1,
        'T12 uma unica versao vigente');

    -- Replay da mesma correcao: mesmo client_id, mesmo conteudo e mesma origem.
    v_replay := fiscal.create_note(
        v_client2,
        pg_temp.c('A16-SUP', jsonb_build_array(
            pg_temp.l2(1, v_line2, 'WDO F27', 'compra', 'D', 1, 11.00, 11.00)),
            11.00, 11.00),
        v_root_id);
    perform pg_temp.check((v_replay ->> 'replayed') = 'true',
        'T12 replay da correcao sinalizado');
    perform pg_temp.check((v_replay ->> 'id') = v_corr_id::text,
        'T12 replay da correcao mesmo id');
    perform pg_temp.check((v_replay ->> 'version') = '2',
        'T12 replay da correcao mesma versao');
    perform pg_temp.check((v_replay -> 'line_ids') = v_corr_line_ids,
        'T12 replay da correcao mesmos line_ids');
    perform pg_temp.check(
        (select count(*) from fiscal.notes
          where owner_id = auth.uid() and client_id = v_client2) = 1,
        'T12 replay sem duplicar nota');
    perform pg_temp.check(
        (select count(*) from fiscal.trades where note_id = v_corr_id) = 1,
        'T12 replay sem duplicar trade');
end $$;
rollback to savepoint t12;

-- ===========================================================================
-- T13: isolamento e RLS entre A e B.
-- ===========================================================================
\echo '== T13 isolamento e RLS =='
savepoint t13;
do $$
declare
    v_a_notes bigint;
    v_a_trades bigint;
begin
    perform set_config('request.jwt.claim.sub',
        '00000000-0000-0000-0000-00000000000b', true);
    perform set_config('request.jwt.claims',
        json_build_object('sub', '00000000-0000-0000-0000-00000000000b',
                          'role', 'authenticated')::text, true);

    perform pg_temp.check((select count(*) from fiscal.notes) = 0,
        'T13 B nao ve notes de A');
    perform pg_temp.check((select count(*) from fiscal.trades) = 0,
        'T13 B nao ve trades de A');

    begin
        perform fiscal.create_note(
            'a1602000-0000-0000-0000-000000000021',
            pg_temp.c('A16-RLS-B', jsonb_build_array(
                pg_temp.l2(1, 'a1601000-0000-0000-0000-000000000021',
                    'WDO F27', 'compra', 'D', 1, 10.00, 10.00)),
                10.00, 10.00));
        raise exception 'T13 FALHOU: B usou catalogo de A'
            using errcode = 'P0999';
    exception
        when sqlstate '22023' then
            null;
    end;

    perform pg_temp.check(
        not exists (select 1 from fiscal.notes
                     where owner_id = '00000000-0000-0000-0000-00000000000b'
                       and client_id = 'a1602000-0000-0000-0000-000000000021'),
        'T13 B nao criou nota com catalogo de A');

    perform set_config('request.jwt.claim.sub',
        '00000000-0000-0000-0000-00000000000a', true);
    perform set_config('request.jwt.claims',
        json_build_object('sub', '00000000-0000-0000-0000-00000000000a',
                          'role', 'authenticated')::text, true);
    select count(*) into v_a_notes from fiscal.notes;
    select count(*) into v_a_trades from fiscal.trades;
    perform pg_temp.check(v_a_notes > 0, 'T13 A ve notes proprias');
    perform pg_temp.check(v_a_trades > 0, 'T13 A ve trades proprias');
end $$;
reset role;
rollback to savepoint t13;

-- ===========================================================================
-- T14: UPDATE de client_line_id e bloqueado.
-- ===========================================================================
\echo '== T14 UPDATE de client_line_id =='
savepoint t14;
select set_config('request.jwt.claim.sub', :'A', true) as jwt_sub_t14 \gset
select set_config('request.jwt.claims',
    json_build_object('sub', :'A', 'role', 'authenticated')::text, true) as jwt_claims_t14 \gset
set local role authenticated;
do $$
declare
    v_trade uuid;
    v_old   uuid;
begin
    select t.id, t.client_line_id
      into v_trade, v_old
      from fiscal.trades t
     where t.owner_id = '00000000-0000-0000-0000-00000000000a'
       and t.client_line_id is not null
     order by t.id
     limit 1;

    perform pg_temp.check(v_trade is not null and v_old is not null,
        'T14 trade de A encontrada');

    begin
        update fiscal.trades
           set client_line_id = 'a1601000-0000-0000-0000-000000000031'
         where id = v_trade;
        raise exception 'T14 FALHOU: alterou client_line_id'
            using errcode = 'P0999';
    exception
        when sqlstate '22023' then
            if sqlerrm not like '%imutavel%' and sqlerrm not like '%imutável%' then
                raise;
            end if;
    end;

    perform pg_temp.check(
        (select client_line_id from fiscal.trades where id = v_trade) = v_old,
        'T14 UUID original preservado');
end $$;
reset role;
rollback to savepoint t14;

-- ===========================================================================
-- T15: FKs compostas por owner_id bloqueiam referencia cruzada.
-- ===========================================================================
\echo '== T15 FKs compostas por owner_id =='
reset role;
savepoint t15;
alter table fiscal.notes disable trigger user;
alter table fiscal.trades disable trigger user;
do $$
declare
    v_note uuid;
    v_inst uuid;
begin
    select id into v_note
      from fiscal.notes
     where owner_id = '00000000-0000-0000-0000-00000000000a'
       and status = 'lancada'
     order by created_at desc
     limit 1;
    select id into v_inst from fiscal.instruments where ticker = 'WDO F27';

    perform pg_temp.check(v_note is not null and v_inst is not null,
        'T15 referencia de A disponivel');

    begin
        insert into fiscal.notes (
            id, owner_id, client_id, broker_id, account_id, mode, note_number,
            note_sheet, trade_date, gross_value, total_costs, total_net,
            irrf, irrf_day_trade, total_conference, content, content_sha256,
            version, note_lineage_id)
        values (
            'a1602000-0000-0000-0000-000000000041',
            '00000000-0000-0000-0000-00000000000b', 'a1602000-0000-0000-0000-000000000041',
            'a1000000-0000-0000-0000-000000000001',
            'a2000000-0000-0000-0000-000000000001',
            'day_trade_futuros', 'A16-FK-N', 1, '2026-12-03',
            1.00, 0, 1.00, 0, 0, 1.00, '{}'::jsonb, repeat('a', 64), 1,
            'a1602000-0000-0000-0000-000000000041');
        raise exception 'T15 FALHOU: notes aceitou owner cruzado'
            using errcode = 'P0999';
    exception
        when foreign_key_violation then
            null;
    end;

    begin
        insert into fiscal.trades (
            owner_id, account_id, instrument_id, trade_date, executed_at,
            side, quantity, price, gross_value, fees, irrf, modality,
            note_id, line_number, direction, client_line_id)
        values (
            '00000000-0000-0000-0000-00000000000b', 'a2000000-0000-0000-0000-000000000001', v_inst,
            '2026-12-03',
            ('2026-12-03'::timestamp at time zone 'America/Sao_Paulo'),
            'compra', 1, 10.00, 10.00, 0, 0, 'day_trade',
            v_note, 99, 'D', 'a1601000-0000-0000-0000-000000000042');
        raise exception 'T15 FALHOU: trades aceitou owner cruzado'
            using errcode = 'P0999';
    exception
        when foreign_key_violation then
            null;
    end;

    perform pg_temp.check(true, 'T15 FKs compostas recusaram owner cruzado');
end $$;
rollback to savepoint t15;

-- ===========================================================================
-- T16: defesa em profundidade — conteudo v2 sem client_line_id.
-- A nota e inserida com triggers de notes desabilitados para simular um
-- conteudo que burlou a validacao; o guard da trade ainda deve recusar.
-- ===========================================================================
\echo '== T16 conteudo v2 sem client_line_id =='
reset role;
savepoint t16;
alter table fiscal.notes disable trigger user;
do $$
declare
    v_note   uuid;
    v_inst   uuid;
    v_linha  jsonb;
begin
    v_linha := jsonb_build_object(
        'line_number', 1, 'ticker', 'WDO F27', 'side', 'compra',
        'direction', 'D', 'quantity', 1, 'price', 10.00,
        'gross_value', 10.00, 'fees', 0, 'irrf', 0,
        'modality', 'day_trade');

    insert into fiscal.notes (
        id, owner_id, client_id, broker_id, account_id, mode, note_number,
        note_sheet, trade_date, gross_value, total_costs, total_net,
        irrf, irrf_day_trade, total_conference, content, content_sha256,
        version, note_lineage_id)
    values (
        'a1602000-0000-0000-0000-000000000051',
        '00000000-0000-0000-0000-00000000000a',
        'a1602000-0000-0000-0000-000000000051',
        'a1000000-0000-0000-0000-000000000001',
        'a2000000-0000-0000-0000-000000000001',
        'day_trade_futuros', 'A16-NO-UUID', 1, '2026-12-03',
        10.00, 0, 10.00, 0, 0, 10.00,
        jsonb_build_object(
            'schema', 'fiscal-nota-v2',
            'header', jsonb_build_object(
                'trade_date', '2026-12-03', 'note_number', 'A16-NO-UUID',
                'note_sheet', 1, 'mode', 'day_trade_futuros',
                'broker_id', 'a1000000-0000-0000-0000-000000000001',
                'account_id', 'a2000000-0000-0000-0000-000000000001'),
            'summary', jsonb_build_object(
                'gross_value', 10.00, 'total_costs', 0, 'total_net', 10.00,
                'irrf', 0, 'irrf_day_trade', 0, 'total_conference', 10.00),
            'lines', jsonb_build_array(v_linha)),
        repeat('b', 64), 1, 'a1602000-0000-0000-0000-000000000051')
    returning id into v_note;

    select id into v_inst from fiscal.instruments where ticker = 'WDO F27';

    begin
        insert into fiscal.trades (
            owner_id, account_id, instrument_id, trade_date, executed_at,
            side, quantity, price, gross_value, fees, irrf, modality,
            note_id, line_number, direction, client_line_id)
        values (
            '00000000-0000-0000-0000-00000000000a',
            'a2000000-0000-0000-0000-000000000001', v_inst,
            '2026-12-03',
            ('2026-12-03'::timestamp at time zone 'America/Sao_Paulo'),
            'compra', 1, 10.00, 10.00, 0, 0, 'day_trade',
            v_note, 1, 'D', 'a1601000-0000-0000-0000-000000000051');
        raise exception 'T16 FALHOU: aceitou conteudo v2 sem UUID'
            using errcode = 'P0999';
    exception
        when sqlstate '22023' then
            if sqlerrm not like '%client_line_id%' then
                raise;
            end if;
    end;

    perform pg_temp.check(
        not exists (select 1 from fiscal.trades where note_id = v_note),
        'T16 trade com conteudo sem UUID nao foi gravada');
end $$;
rollback to savepoint t16;

\echo '== Testes adicionais A1.6 concluidos; rollback final =='
rollback;
