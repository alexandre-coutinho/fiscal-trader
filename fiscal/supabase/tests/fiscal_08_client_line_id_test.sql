-- Testes locais da Migration 08 (A1.5) - client_line_id.
-- Requer PostgreSQL local descartavel com as migrations 01-08 aplicadas.
--
-- Execucao (como owner/superuser do banco local, por causa das fixtures):
--   psql -v ON_ERROR_STOP=1 -f fiscal/supabase/tests/fiscal_08_client_line_id_test.sql
--
-- O script inteiro roda em uma transacao e termina com ROLLBACK. Nao toca o
-- Supabase remoto, nao aplica migration e nao altera arquivos.
--
-- Cobertura:
--   T01 INSERT direto v2 com UUID correto.
--   T02 INSERT direto v2 com UUID divergente.
--   T03 INSERT direto v2 sem UUID.
--   T04 v1 via RPC: UUID gerado pelo banco.
--   T05 INSERT direto v1, sem UUID no JSON.
--   T06 colisao de client_line_id em outra operacao.
--   T07 replay legitimo sem duplicacao.
--   T08 conflito entre conteudo e client_id.
--   T09 rollback de nota e trades.
--   T10 preservacao das demais validacoes do trigger.

\set ON_ERROR_STOP on
\timing off
\set A '00000000-0000-0000-0000-00000000000a'

begin;

-- ===========================================================================
-- Fixtures (backend). O owner e sempre A; o teste roda em banco descartavel.
-- ===========================================================================
insert into fiscal.instruments (ticker, asset_category, expiry_date)
values ('WDO F27', 'futuro_dolar', '2027-01-04'),
       ('WIN F27', 'futuro_indice', '2027-01-04')
on conflict do nothing;

insert into fiscal.brokers (id, owner_id, name)
values ('a1000000-0000-0000-0000-000000000001', :'A', 'Corretora A')
on conflict do nothing;

insert into fiscal.accounts (id, owner_id, broker_id, label)
values ('a2000000-0000-0000-0000-000000000001',
        :'A', 'a1000000-0000-0000-0000-000000000001', 'conta A'),
       ('a2000000-0000-0000-0000-000000000002',
        :'A', 'a1000000-0000-0000-0000-000000000001', 'conta A2')
on conflict do nothing;

-- ===========================================================================
-- Helpers de teste (pg_temp; nao persistem).
-- ===========================================================================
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

create or replace function pg_temp.l1(
    p_line int, p_ticker text, p_side text, p_dir text,
    p_qty numeric, p_price numeric, p_gross numeric,
    p_fees numeric default 0, p_irrf numeric default 0,
    p_mod text default 'day_trade')
returns jsonb
language sql
immutable
as $$
    select jsonb_build_object(
        'line_number', p_line, 'ticker', p_ticker, 'side', p_side,
        'direction', p_dir, 'quantity', p_qty, 'price', p_price,
        'gross_value', p_gross, 'fees', p_fees, 'irrf', p_irrf,
        'modality', p_mod);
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
    p_schema text, p_date date, p_number text, p_broker uuid, p_account uuid,
    p_lines jsonb, p_gross numeric, p_costs numeric, p_net numeric,
    p_conf numeric default 0)
returns jsonb
language sql
immutable
as $$
    select jsonb_build_object(
        'schema', p_schema,
        'header', jsonb_build_object(
            'trade_date', p_date::text, 'note_number', p_number, 'note_sheet', 1,
            'mode', 'day_trade_futuros', 'broker_id', p_broker::text,
            'account_id', p_account::text),
        'summary', jsonb_build_object(
            'gross_value', p_gross, 'total_costs', p_costs, 'total_net', p_net,
            'irrf', 0, 'irrf_day_trade', 0, 'total_conference', p_conf),
        'lines', p_lines);
$$;

create or replace function pg_temp.insert_note(
    p_client_id uuid, p_date date, p_number text, p_content jsonb)
returns uuid
language plpgsql
as $$
declare
    v_id uuid;
begin
    insert into fiscal.notes (
        owner_id, client_id, broker_id, account_id, mode, note_number,
        note_sheet, trade_date, gross_value, total_costs, total_net,
        irrf, irrf_day_trade, total_conference, content, content_sha256,
        version)
    values (
        auth.uid(), p_client_id,
        'a1000000-0000-0000-0000-000000000001',
        'a2000000-0000-0000-0000-000000000001',
        'day_trade_futuros', p_number, 1, p_date,
        100.00, 0, 100.00, 0, 0, 100.00, p_content, repeat('0', 64), 1)
    returning id into v_id;
    return v_id;
end;
$$;

create or replace function pg_temp.insert_trade(
    p_note_id uuid, p_date date, p_line int, p_uuid uuid, p_ticker text,
    p_side text, p_dir text, p_qty numeric, p_price numeric, p_gross numeric,
    p_account uuid default 'a2000000-0000-0000-0000-000000000001')
returns uuid
language plpgsql
as $$
declare
    v_id uuid;
begin
    insert into fiscal.trades (
        owner_id, account_id, instrument_id, trade_date, executed_at,
        side, quantity, price, gross_value, fees, irrf, modality,
        execution_ref, note_id, line_number, direction, client_line_id)
    values (
        auth.uid(), p_account,
        (select id from fiscal.instruments where ticker = p_ticker),
        p_date,
        (p_date::timestamp at time zone 'America/Sao_Paulo'),
        p_side, p_qty, p_price, p_gross, 0, 0, 'day_trade',
        null, p_note_id, p_line, p_dir, p_uuid)
    returning id into v_id;
    return v_id;
end;
$$;

-- ===========================================================================
-- Contexto autenticado do owner A.
-- ===========================================================================
select set_config('request.jwt.claim.sub', :'A', true) as jwt_sub \gset
select set_config('request.jwt.claims',
    json_build_object('sub', :'A', 'role', 'authenticated')::text, true) as jwt_claims \gset
set local role authenticated;

-- ===========================================================================
-- T01 INSERT direto v2 com UUID correto.
-- ===========================================================================
\echo '== T01 INSERT direto v2 com UUID correto =='
savepoint t01;
select pg_temp.insert_note(
    '01000000-0000-0000-0000-000000000001',
    '2026-12-03', 'T01',
    pg_temp.c(
        'fiscal-nota-v2', '2026-12-03', 'T01',
        'a1000000-0000-0000-0000-000000000001',
        'a2000000-0000-0000-0000-000000000001',
        jsonb_build_array(
            pg_temp.l2(1, 'c1000000-0000-0000-0000-000000000001',
                'WDO F27', 'compra', 'D', 1, 10.00, 10.00)),
        100.00, 0, 100.00, 100.00)) as t01_note \gset
select pg_temp.insert_trade(
    :'t01_note'::uuid, '2026-12-03', 1,
    'c1000000-0000-0000-0000-000000000001'::uuid,
    'WDO F27', 'compra', 'D', 1, 10.00, 10.00) as t01_trade \gset
set constraints all immediate;
set constraints all deferred;
select pg_temp.check(
    (select count(*)
       from fiscal.trades
      where id = :'t01_trade'::uuid
        and note_id = :'t01_note'::uuid
        and client_line_id = 'c1000000-0000-0000-0000-000000000001'::uuid) = 1,
    'T01 UUID correto aceito e persistido');
rollback to savepoint t01;

-- ===========================================================================
-- T02 INSERT direto v2 com UUID divergente.
-- ===========================================================================
\echo '== T02 INSERT direto v2 com UUID divergente =='
savepoint t02;
do $$
declare
    v_note    uuid;
    v_before  integer;
    v_content jsonb;
    v_uuid    uuid := 'c2000000-0000-0000-0000-000000000001';
begin
    select count(*) into v_before from fiscal.trades;
    v_content := pg_temp.c(
        'fiscal-nota-v2', '2026-12-03', 'T02',
        'a1000000-0000-0000-0000-000000000001',
        'a2000000-0000-0000-0000-000000000001',
        jsonb_build_array(
            pg_temp.l2(1, v_uuid, 'WDO F27', 'compra', 'D', 1, 10.00, 10.00)),
        100.00, 0, 100.00, 100.00);

    begin
        v_note := pg_temp.insert_note(
            '02000000-0000-0000-0000-000000000001',
            '2026-12-03', 'T02', v_content);
        perform pg_temp.insert_trade(
            v_note, '2026-12-03', 1,
            'c2000000-0000-0000-0000-000000000002'::uuid,
            'WDO F27', 'compra', 'D', 1, 10.00, 10.00);
        raise exception 'T02 FALHOU: aceitou UUID divergente'
            using errcode = 'P0999';
    exception
        when sqlstate '22023' then
            if sqlerrm not like '%client_line_id%' then
                raise;
            end if;
    end;

    perform pg_temp.check(
        not exists (select 1 from fiscal.notes
                     where client_id = '02000000-0000-0000-0000-000000000001'),
        'T02 nota desfeita');
    perform pg_temp.check(
        (select count(*) from fiscal.trades) = v_before,
        'T02 trade desfeita');
end $$;
rollback to savepoint t02;

-- ===========================================================================
-- T03 INSERT direto v2 sem UUID.
-- ===========================================================================
\echo '== T03 INSERT direto v2 sem UUID =='
savepoint t03;
do $$
declare
    v_note    uuid;
    v_before  integer;
    v_content jsonb;
    v_uuid    uuid := 'c3000000-0000-0000-0000-000000000001';
begin
    select count(*) into v_before from fiscal.trades;
    v_content := pg_temp.c(
        'fiscal-nota-v2', '2026-12-03', 'T03',
        'a1000000-0000-0000-0000-000000000001',
        'a2000000-0000-0000-0000-000000000001',
        jsonb_build_array(
            pg_temp.l2(1, v_uuid, 'WDO F27', 'compra', 'D', 1, 10.00, 10.00)),
        100.00, 0, 100.00, 100.00);

    begin
        v_note := pg_temp.insert_note(
            '03000000-0000-0000-0000-000000000001',
            '2026-12-03', 'T03', v_content);
        perform pg_temp.insert_trade(
            v_note, '2026-12-03', 1, null,
            'WDO F27', 'compra', 'D', 1, 10.00, 10.00);
        raise exception 'T03 FALHOU: aceitou UUID ausente'
            using errcode = 'P0999';
    exception
        when sqlstate '22023' then
            if sqlerrm not like '%client_line_id%' then
                raise;
            end if;
    end;

    perform pg_temp.check(
        not exists (select 1 from fiscal.notes
                     where client_id = '03000000-0000-0000-0000-000000000001'),
        'T03 nota desfeita');
    perform pg_temp.check(
        (select count(*) from fiscal.trades) = v_before,
        'T03 trade desfeita');
end $$;
rollback to savepoint t03;

-- ===========================================================================
-- T04 v1 via RPC: UUID gerado pelo banco.
-- ===========================================================================
\echo '== T04 v1 via RPC: UUID gerado pelo banco =='
savepoint t04;
do $$
declare
    v_content jsonb;
    v_result  jsonb;
    v_note    uuid;
begin
    v_content := pg_temp.c(
        'fiscal-nota-v1', '2026-12-03', 'T04',
        'a1000000-0000-0000-0000-000000000001',
        'a2000000-0000-0000-0000-000000000001',
        jsonb_build_array(
            pg_temp.l1(1, 'WDO F27', 'compra', 'D', 1, 10.00, 10.00)),
        100.00, 0, 100.00, 100.00);
    v_result := fiscal.create_note(
        '04000000-0000-0000-0000-000000000001', v_content);

    perform pg_temp.check((v_result ->> 'status') = 'created',
        'T04 v1 criada');
    perform pg_temp.check(jsonb_array_length(v_result -> 'line_ids') = 1,
        'T04 line_ids com uma linha');
    perform pg_temp.check(
        (v_result -> 'line_ids' -> 0 ->> 'client_line_id') is not null,
        'T04 UUID gerado no v1');

    v_note := (v_result ->> 'id')::uuid;
    perform pg_temp.check(
        (select count(*)
           from fiscal.trades
          where note_id = v_note
            and client_line_id is not null) = 1,
        'T04 UUID gerado persistido na trade');
end $$;
rollback to savepoint t04;

-- ===========================================================================
-- T05 INSERT direto v1, sem UUID no JSON.
-- ===========================================================================
\echo '== T05 INSERT direto v1, sem UUID no JSON =='
savepoint t05;
select pg_temp.insert_note(
    '05000000-0000-0000-0000-000000000001',
    '2026-12-03', 'T05',
    pg_temp.c(
        'fiscal-nota-v1', '2026-12-03', 'T05',
        'a1000000-0000-0000-0000-000000000001',
        'a2000000-0000-0000-0000-000000000001',
        jsonb_build_array(
            pg_temp.l1(1, 'WDO F27', 'compra', 'D', 1, 10.00, 10.00)),
        100.00, 0, 100.00, 100.00)) as t05_note \gset
select pg_temp.insert_trade(
    :'t05_note'::uuid, '2026-12-03', 1,
    'c5000000-0000-0000-0000-000000000001'::uuid,
    'WDO F27', 'compra', 'D', 1, 10.00, 10.00) as t05_trade \gset
set constraints all immediate;
set constraints all deferred;
select pg_temp.check(
    exists (select 1 from fiscal.trades
             where id = :'t05_trade'::uuid
               and note_id = :'t05_note'::uuid
               and client_line_id = 'c5000000-0000-0000-0000-000000000001'::uuid),
    'T05 v1 direto aceito');
select pg_temp.check(
    not ((select content from fiscal.notes where id = :'t05_note'::uuid)
         -> 'lines' -> 0 ? 'client_line_id'),
    'T05 conteudo v1 sem client_line_id');
rollback to savepoint t05;

-- ===========================================================================
-- T06 colisao de client_line_id em outra operacao.
-- ===========================================================================
\echo '== T06 colisao de client_line_id em outra operacao =='
savepoint t06;
do $$
declare
    v_content_a jsonb;
    v_content_b jsonb;
    v_result_a  jsonb;
    v_before    integer;
    v_uuid      uuid := 'c6000000-0000-0000-0000-000000000001';
begin
    v_content_a := pg_temp.c(
        'fiscal-nota-v2', '2026-12-03', 'T06A',
        'a1000000-0000-0000-0000-000000000001',
        'a2000000-0000-0000-0000-000000000001',
        jsonb_build_array(
            pg_temp.l2(1, v_uuid, 'WDO F27', 'compra', 'D', 1, 10.00, 10.00)),
        100.00, 0, 100.00, 100.00);
    v_result_a := fiscal.create_note(
        '06000000-0000-0000-0000-00000000000a', v_content_a);
    perform pg_temp.check((v_result_a ->> 'status') = 'created',
        'T06 nota A criada');

    select count(*) into v_before from fiscal.trades;

    v_content_b := pg_temp.c(
        'fiscal-nota-v2', '2026-12-03', 'T06B',
        'a1000000-0000-0000-0000-000000000001',
        'a2000000-0000-0000-0000-000000000001',
        jsonb_build_array(
            pg_temp.l2(1, v_uuid, 'WDO F27', 'compra', 'D', 1, 11.00, 11.00)),
        100.00, 0, 100.00, 100.00);

    begin
        perform fiscal.create_note(
            '06000000-0000-0000-0000-00000000000b', v_content_b);
        raise exception 'T06 FALHOU: aceitou colisao de client_line_id'
            using errcode = 'P0999';
    exception
        when unique_violation then
            if sqlerrm not like '%client_line_id%' then
                raise;
            end if;
    end;

    perform pg_temp.check(
        not exists (select 1 from fiscal.notes
                     where client_id = '06000000-0000-0000-0000-00000000000b'),
        'T06 nota B desfeita');
    perform pg_temp.check(
        (select count(*) from fiscal.trades) = v_before,
        'T06 trade B desfeita');
end $$;
rollback to savepoint t06;

-- ===========================================================================
-- T07 replay legitimo sem duplicacao.
-- ===========================================================================
\echo '== T07 replay legitimo sem duplicacao =='
savepoint t07;
do $$
declare
    v_content jsonb;
    v_r1      jsonb;
    v_r2      jsonb;
    v_before  integer;
    v_uuid    uuid := 'c7000000-0000-0000-0000-000000000001';
begin
    v_content := pg_temp.c(
        'fiscal-nota-v2', '2026-12-03', 'T07',
        'a1000000-0000-0000-0000-000000000001',
        'a2000000-0000-0000-0000-000000000001',
        jsonb_build_array(
            pg_temp.l2(1, v_uuid, 'WDO F27', 'compra', 'D', 1, 10.00, 10.00)),
        100.00, 0, 100.00, 100.00);
    v_r1 := fiscal.create_note(
        '07000000-0000-0000-0000-000000000001', v_content);
    select count(*) into v_before from fiscal.trades;
    v_r2 := fiscal.create_note(
        '07000000-0000-0000-0000-000000000001', v_content);

    perform pg_temp.check((v_r2 ->> 'replayed') = 'true',
        'T07 replay sinalizado');
    perform pg_temp.check((v_r2 ->> 'id') = (v_r1 ->> 'id'),
        'T07 mesmo id');
    perform pg_temp.check((v_r2 -> 'line_ids') = (v_r1 -> 'line_ids'),
        'T07 mesmos line_ids');
    perform pg_temp.check(
        (select count(*) from fiscal.trades) = v_before,
        'T07 sem duplicacao');
end $$;
rollback to savepoint t07;

-- ===========================================================================
-- T08 conflito entre conteudo e client_id.
-- ===========================================================================
\echo '== T08 conflito entre conteudo e client_id =='
savepoint t08;
do $$
declare
    v_content_1 jsonb;
    v_content_2 jsonb;
    v_r1        jsonb;
    v_before    integer;
    v_uuid      uuid := 'c8000000-0000-0000-0000-000000000001';
begin
    v_content_1 := pg_temp.c(
        'fiscal-nota-v2', '2026-12-03', 'T08A',
        'a1000000-0000-0000-0000-000000000001',
        'a2000000-0000-0000-0000-000000000001',
        jsonb_build_array(
            pg_temp.l2(1, v_uuid, 'WDO F27', 'compra', 'D', 1, 10.00, 10.00)),
        100.00, 0, 100.00, 100.00);
    v_r1 := fiscal.create_note(
        '08000000-0000-0000-0000-000000000001', v_content_1);
    perform pg_temp.check((v_r1 ->> 'status') = 'created',
        'T08 nota inicial criada');

    select count(*) into v_before from fiscal.trades;

    v_content_2 := pg_temp.c(
        'fiscal-nota-v2', '2026-12-03', 'T08B',
        'a1000000-0000-0000-0000-000000000001',
        'a2000000-0000-0000-0000-000000000001',
        jsonb_build_array(
            pg_temp.l2(1, v_uuid, 'WDO F27', 'compra', 'D', 1, 11.00, 11.00)),
        100.00, 0, 100.00, 100.00);

    begin
        perform fiscal.create_note(
            '08000000-0000-0000-0000-000000000001', v_content_2);
        raise exception 'T08 FALHOU: aceitou conteudo diferente no mesmo client_id'
            using errcode = 'P0999';
    exception
        when sqlstate 'P0001' then
            if sqlerrm not like '%client_id%' then
                raise;
            end if;
    end;

    perform pg_temp.check(
        (select count(*) from fiscal.notes
          where client_id = '08000000-0000-0000-0000-000000000001') = 1,
        'T08 nota original preservada');
    perform pg_temp.check(
        (select count(*) from fiscal.trades) = v_before,
        'T08 sem novas trades');
end $$;
rollback to savepoint t08;

-- ===========================================================================
-- T09 rollback de nota e trades.
-- ===========================================================================
\echo '== T09 rollback de nota e trades =='
savepoint t09;
do $$
declare
    v_before  integer;
    v_content jsonb;
begin
    select count(*) into v_before from fiscal.trades;
    v_content := pg_temp.c(
        'fiscal-nota-v2', '2026-12-03', 'T09',
        'a1000000-0000-0000-0000-000000000001',
        'a2000000-0000-0000-0000-000000000001',
        jsonb_build_array(
            pg_temp.l2(1, 'c9000000-0000-0000-0000-000000000001',
                'WDO F27', 'compra', 'D', 1, 10.00, 10.00),
            pg_temp.l2(2, 'c9000000-0000-0000-0000-000000000002',
                'ZZZ F99', 'venda', 'C', 1, 10.00, 10.00)),
        100.00, 0, 100.00, 100.00);

    begin
        perform fiscal.create_note(
            '09000000-0000-0000-0000-000000000001', v_content);
        raise exception 'T09 FALHOU: aceitou instrumento inexistente'
            using errcode = 'P0999';
    exception
        when sqlstate 'P0002' then
            null;
    end;

    perform pg_temp.check(
        not exists (select 1 from fiscal.notes
                     where client_id = '09000000-0000-0000-0000-000000000001'),
        'T09 nota desfeita');
    perform pg_temp.check(
        (select count(*) from fiscal.trades) = v_before,
        'T09 trades desfeitas');
end $$;
rollback to savepoint t09;

-- ===========================================================================
-- T10 preservacao das demais validacoes do trigger.
-- ===========================================================================
\echo '== T10 preservacao das demais validacoes do trigger =='
savepoint t10;
do $$
declare
    v_note    uuid;
    v_content jsonb;
    v_before  integer;
    v_uuid    uuid;
begin
    select count(*) into v_before from fiscal.trades;

    -- T10a: side/direction divergentes do conteudo.
    v_uuid := 'ca000000-0000-0000-0000-000000000001';
    v_content := pg_temp.c(
        'fiscal-nota-v2', '2026-12-03', 'T10A',
        'a1000000-0000-0000-0000-000000000001',
        'a2000000-0000-0000-0000-000000000001',
        jsonb_build_array(
            pg_temp.l2(1, v_uuid, 'WDO F27', 'compra', 'D', 1, 10.00, 10.00)),
        100.00, 0, 100.00, 100.00);
    begin
        v_note := pg_temp.insert_note(
            '0a000000-0000-0000-0000-000000000001',
            '2026-12-03', 'T10A', v_content);
        perform pg_temp.insert_trade(
            v_note, '2026-12-03', 1, v_uuid,
            'WDO F27', 'venda', 'C', 1, 10.00, 10.00);
        raise exception 'T10a FALHOU: aceitou side divergente'
            using errcode = 'P0999';
    exception
        when sqlstate 'P0001' then
            if sqlerrm not like '%Linha de trades%' then
                raise;
            end if;
    end;
    perform pg_temp.check(
        not exists (select 1 from fiscal.notes
                     where client_id = '0a000000-0000-0000-0000-000000000001'),
        'T10a nota desfeita');
    perform pg_temp.check(
        (select count(*) from fiscal.trades) = v_before,
        'T10a trade desfeita');

    -- T10b: ticker divergente do conteudo.
    v_uuid := 'ca000000-0000-0000-0000-000000000002';
    v_content := pg_temp.c(
        'fiscal-nota-v2', '2026-12-03', 'T10B',
        'a1000000-0000-0000-0000-000000000001',
        'a2000000-0000-0000-0000-000000000001',
        jsonb_build_array(
            pg_temp.l2(1, v_uuid, 'WDO F27', 'compra', 'D', 1, 10.00, 10.00)),
        100.00, 0, 100.00, 100.00);
    begin
        v_note := pg_temp.insert_note(
            '0a000000-0000-0000-0000-000000000002',
            '2026-12-03', 'T10B', v_content);
        perform pg_temp.insert_trade(
            v_note, '2026-12-03', 1, v_uuid,
            'WIN F27', 'compra', 'D', 1, 10.00, 10.00);
        raise exception 'T10b FALHOU: aceitou ticker divergente'
            using errcode = 'P0999';
    exception
        when sqlstate 'P0001' then
            if sqlerrm not like '%Ticker%' then
                raise;
            end if;
    end;
    perform pg_temp.check(
        not exists (select 1 from fiscal.notes
                     where client_id = '0a000000-0000-0000-0000-000000000002'),
        'T10b nota desfeita');
    perform pg_temp.check(
        (select count(*) from fiscal.trades) = v_before,
        'T10b trade desfeita');

    -- T10c: conta divergente da nota.
    v_uuid := 'ca000000-0000-0000-0000-000000000003';
    v_content := pg_temp.c(
        'fiscal-nota-v2', '2026-12-03', 'T10C',
        'a1000000-0000-0000-0000-000000000001',
        'a2000000-0000-0000-0000-000000000001',
        jsonb_build_array(
            pg_temp.l2(1, v_uuid, 'WDO F27', 'compra', 'D', 1, 10.00, 10.00)),
        100.00, 0, 100.00, 100.00);
    begin
        v_note := pg_temp.insert_note(
            '0a000000-0000-0000-0000-000000000003',
            '2026-12-03', 'T10C', v_content);
        perform pg_temp.insert_trade(
            v_note, '2026-12-03', 1, v_uuid,
            'WDO F27', 'compra', 'D', 1, 10.00, 10.00,
            'a2000000-0000-0000-0000-000000000002'::uuid);
        raise exception 'T10c FALHOU: aceitou conta divergente'
            using errcode = 'P0999';
    exception
        when sqlstate 'P0001' then
            if sqlerrm not like '%Conta%' then
                raise;
            end if;
    end;
    perform pg_temp.check(
        not exists (select 1 from fiscal.notes
                     where client_id = '0a000000-0000-0000-0000-000000000003'),
        'T10c nota desfeita');
    perform pg_temp.check(
        (select count(*) from fiscal.trades) = v_before,
        'T10c trade desfeita');
end $$;
rollback to savepoint t10;

\echo '== Todos os testes passaram; rollback final =='
rollback;
