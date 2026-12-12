-- Testes locais A2.8 - P2.3: correcao sem alteracao fiscal efetiva.
-- Requer PostgreSQL local isolado com as migrations 01-08 aplicadas.
--
-- Execucao (como owner/superuser do banco local, por causa das fixtures):
--   psql -v ON_ERROR_STOP=1 -f fiscal/supabase/tests/fiscal_08_p23_noop_correction_test.sql
--
-- O script inteiro roda em uma transacao e termina com ROLLBACK. Nao toca o
-- Supabase remoto, nao aplica migration e nao altera arquivos.
--
-- Cobertura:
--   P23-01 correcao v2 somente com novos client_line_id.
--   P23-02 atomicidade apos a rejeicao.
--   P23-03 correcao com alteracao fiscal real.
--   P23-04 replay da correcao valida.
--   P23-05 identidade dos dados fiscais (campos e ordem significativos).
--   P23-06 compatibilidade v1: no-op, transicao v1/v2 e replay.
--   P21 ticker canonico: espaco final e alteracao real de ticker.
--   P22 hash canonico: escalas 10.0/10.00/10.000, conflito 10.01 e no-op.
--   P22 legado: replay contra content_sha256 no formato anterior.

\set ON_ERROR_STOP on
\timing off
\set A '00000000-0000-0000-0000-00000000000a'

begin;

-- Compatibilidade do fixture: em 01-08 a coluna ainda nao existe.
alter table fiscal.notes
    add column if not exists note_lineage_id uuid;

-- ===========================================================================
-- Fixtures de catalogo e contas (backend).
-- ===========================================================================
insert into fiscal.instruments (ticker, asset_category, expiry_date)
values ('WDO F27', 'futuro_dolar', '2027-01-04'),
       ('WIN F27', 'futuro_indice', '2027-01-04')
on conflict do nothing;

insert into fiscal.brokers (id, owner_id, name)
values ('a1000000-0000-0000-0000-000000000001', :'A', 'Corretora P23 A'),
       ('a3000000-0000-0000-0000-000000000001', :'A', 'Corretora P23 A2')
on conflict do nothing;

insert into fiscal.accounts (id, owner_id, broker_id, label)
values ('a2000000-0000-0000-0000-000000000001',
        :'A', 'a1000000-0000-0000-0000-000000000001', 'conta P23 A1'),
       ('a2000000-0000-0000-0000-000000000002',
        :'A', 'a1000000-0000-0000-0000-000000000001', 'conta P23 A2'),
       ('a4000000-0000-0000-0000-000000000001',
        :'A', 'a3000000-0000-0000-0000-000000000001', 'conta P23 A3')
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
    p_conf numeric default null)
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

create or replace function pg_temp.expect_p23(
    p_client uuid, p_content jsonb, p_supersedes uuid)
returns void
language plpgsql
as $$
begin
    begin
        perform fiscal.create_note(p_client, p_content, p_supersedes);
        raise exception 'P23 FALHOU: correcao sem alteracao fiscal foi aceita'
            using errcode = 'P0999';
    exception
        when sqlstate '22023' then
            if sqlerrm not like '%P2.3%' then
                raise;
            end if;
    end;
end;
$$;

create or replace function pg_temp.expect_identity_not_p23(
    p_client uuid, p_content jsonb, p_supersedes uuid, p_msg text)
returns void
language plpgsql
as $$
begin
    begin
        perform fiscal.create_note(p_client, p_content, p_supersedes);
        raise exception 'P23 FALHOU: aceitou alteracao de identidade (%): %',
            p_msg, p_client
            using errcode = 'P0999';
    exception
        when others then
            if sqlerrm like '%P2.3%' then
                raise;
            end if;
            if sqlerrm not like '%identidade%' then
                raise;
            end if;
    end;
end;
$$;

create or replace function pg_temp.expect_v1_noop(
    p_client uuid, p_content jsonb, p_supersedes uuid)
returns void
language plpgsql
as $$
begin
    begin
        perform fiscal.create_note(p_client, p_content, p_supersedes);
        raise exception 'P23 FALHOU: v1 no-op foi aceito'
            using errcode = 'P0999';
    exception
        when others then
            if sqlerrm like '%P2.3%' then
                return;
            end if;
            if sqlerrm like '%já existe%' and sqlerrm like '%conteúdo%' then
                return;
            end if;
            raise;
    end;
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
-- P23-01 / P23-02: no-op v2 somente com novos UUIDs e atomicidade.
-- ===========================================================================
\echo '== P23-01/P23-02 no-op v2 e atomicidade =='
do $$
declare
    v_root_client uuid := '23010000-0000-0000-0000-000000000001';
    v_corr_client uuid := '23010000-0000-0000-0000-000000000002';
    v_line1       uuid := 'c2310000-0000-0000-0000-000000000001';
    v_line2       uuid := 'c2310000-0000-0000-0000-000000000002';
    v_root_content jsonb;
    v_corr_content jsonb;
    v_root         jsonb;
    v_root_id      uuid;
    v_root_hash    text;
    v_before_notes integer;
    v_before_trades integer;
    v_after_notes  integer;
    v_after_trades integer;
begin
    v_root_content := pg_temp.c(
        'fiscal-nota-v2', '2026-12-03', 'P23-01',
        'a1000000-0000-0000-0000-000000000001',
        'a2000000-0000-0000-0000-000000000001',
        jsonb_build_array(
            pg_temp.l2(1, v_line1, 'WDO F27', 'compra', 'D', 1, 10.00, 10.00)),
        10.00, 0, 10.00, 10.00);
    v_root := fiscal.create_note(v_root_client, v_root_content);
    perform pg_temp.check((v_root ->> 'status') = 'created',
        'P23-01 raiz v2 criada');
    v_root_id := (v_root ->> 'id')::uuid;
    select content_sha256 into v_root_hash
      from fiscal.notes where id = v_root_id;

    select count(*) into v_before_notes from fiscal.notes;
    select count(*) into v_before_trades from fiscal.trades;

    v_corr_content := pg_temp.c(
        'fiscal-nota-v2', '2026-12-03', 'P23-01',
        'a1000000-0000-0000-0000-000000000001',
        'a2000000-0000-0000-0000-000000000001',
        jsonb_build_array(
            pg_temp.l2(1, v_line2, 'WDO F27', 'compra', 'D', 1, 10.00, 10.00)),
        10.00, 0, 10.00, 10.00);

    perform pg_temp.expect_p23(v_corr_client, v_corr_content, v_root_id);

    select count(*) into v_after_notes from fiscal.notes;
    select count(*) into v_after_trades from fiscal.trades;
    perform pg_temp.check(v_after_notes = v_before_notes,
        'P23-02 nenhuma nota nova');
    perform pg_temp.check(v_after_trades = v_before_trades,
        'P23-02 nenhuma trade nova');
    perform pg_temp.check(
        (select status from fiscal.notes where id = v_root_id) = 'lancada',
        'P23-02 original permanece lancada');
    perform pg_temp.check(
        (select version from fiscal.notes where id = v_root_id) = 1,
        'P23-02 original permanece version 1');
    perform pg_temp.check(
        (select content_sha256 from fiscal.notes where id = v_root_id) = v_root_hash,
        'P23-02 hash original intacto');
    perform pg_temp.check(
        (select content from fiscal.notes where id = v_root_id) = v_root_content,
        'P23-02 conteudo original intacto');
    perform pg_temp.check(
        not exists (select 1 from fiscal.notes where client_id = v_corr_client),
        'P23-02 nenhuma nota parcial da correcao');
    perform pg_temp.check(
        not exists (select 1 from fiscal.notes where supersedes_id = v_root_id),
        'P23-02 nenhuma cadeia de substituicao criada');
    perform pg_temp.check(
        (select count(*) from fiscal.trades where note_id = v_root_id) = 1,
        'P23-02 trade original unica');
end $$;

-- ===========================================================================
-- P23-03 / P23-04: alteracao fiscal real e replay da correcao.
-- ===========================================================================
\echo '== P23-03/P23-04 alteracao fiscal real e replay =='
do $$
declare
    v_root_client uuid := '23030000-0000-0000-0000-000000000001';
    v_corr_client uuid := '23030000-0000-0000-0000-000000000002';
    v_line1       uuid := 'c2330000-0000-0000-0000-000000000001';
    v_line2       uuid := 'c2330000-0000-0000-0000-000000000002';
    v_root_content jsonb;
    v_corr_content jsonb;
    v_root         jsonb;
    v_corr         jsonb;
    v_replay       jsonb;
    v_root_id      uuid;
    v_corr_id      uuid;
    v_corr_line_ids jsonb;
    v_before_notes integer;
    v_before_trades integer;
begin
    v_root_content := pg_temp.c(
        'fiscal-nota-v2', '2026-12-03', 'P23-03',
        'a1000000-0000-0000-0000-000000000001',
        'a2000000-0000-0000-0000-000000000001',
        jsonb_build_array(
            pg_temp.l2(1, v_line1, 'WDO F27', 'compra', 'D', 1, 10.00, 10.00)),
        10.00, 0, 10.00, 10.00);
    v_root := fiscal.create_note(v_root_client, v_root_content);
    v_root_id := (v_root ->> 'id')::uuid;

    v_corr_content := pg_temp.c(
        'fiscal-nota-v2', '2026-12-03', 'P23-03',
        'a1000000-0000-0000-0000-000000000001',
        'a2000000-0000-0000-0000-000000000001',
        jsonb_build_array(
            pg_temp.l2(1, v_line2, 'WDO F27', 'compra', 'D', 1, 11.00, 11.00)),
        11.00, 0, 11.00, 11.00);
    v_corr := fiscal.create_note(v_corr_client, v_corr_content, v_root_id);
    v_corr_id := (v_corr ->> 'id')::uuid;
    v_corr_line_ids := v_corr -> 'line_ids';

    perform pg_temp.check((v_corr ->> 'status') = 'created',
        'P23-03 correcao fiscal criada');
    perform pg_temp.check((v_corr ->> 'version') = '2',
        'P23-03 correcao version 2');
    perform pg_temp.check(
        (select status from fiscal.notes where id = v_root_id) = 'substituida',
        'P23-03 versao anterior substituida');
    perform pg_temp.check(
        (select status from fiscal.notes where id = v_corr_id) = 'lancada',
        'P23-03 nova versao vigente');
    perform pg_temp.check(
        (select count(*) from fiscal.trades where note_id = v_root_id) = 1,
        'P23-03 trade da versao anterior preservada');
    perform pg_temp.check(
        (select count(*) from fiscal.trades where note_id = v_corr_id) = 1,
        'P23-03 trade da nova versao criada');
    perform pg_temp.check(
        (select client_line_id from fiscal.trades
          where note_id = v_corr_id and line_number = 1) = v_line2,
        'P23-03 UUID v2 da correcao preservado');

    select count(*) into v_before_notes from fiscal.notes;
    select count(*) into v_before_trades from fiscal.trades;
    v_replay := fiscal.create_note(v_corr_client, v_corr_content, v_root_id);

    perform pg_temp.check((v_replay ->> 'replayed') = 'true',
        'P23-04 replay sinalizado');
    perform pg_temp.check((v_replay ->> 'id') = v_corr_id::text,
        'P23-04 replay mesmo id');
    perform pg_temp.check((v_replay -> 'line_ids') = v_corr_line_ids,
        'P23-04 replay mesmos line_ids');
    perform pg_temp.check(
        (select count(*) from fiscal.notes) = v_before_notes,
        'P23-04 replay sem nova nota');
    perform pg_temp.check(
        (select count(*) from fiscal.trades) = v_before_trades,
        'P23-04 replay sem nova trade');
end $$;

-- ===========================================================================
-- P23-05: apenas schema/client_line_id sao tecnicos; os demais campos e a
-- ordem das linhas sao fiscais. Alteracoes de identidade continuam barradas
-- pelo guard preexistente, mas nao pelo P2.3.
-- ===========================================================================
\echo '== P23-05 identidade dos dados fiscais =='
do $$
declare
    v_root jsonb;
    v_corr jsonb;
    v_root_id uuid;
    v_before_notes integer;
    v_before_trades integer;
begin
    -- Ticker: WDO F27 -> WIN F27.
    v_root := fiscal.create_note(
        '23500000-0000-0000-0000-000000000001',
        pg_temp.c('fiscal-nota-v2', '2026-12-03', 'P23-TICKER',
            'a1000000-0000-0000-0000-000000000001',
            'a2000000-0000-0000-0000-000000000001',
            jsonb_build_array(pg_temp.l2(1,
                'c2350000-0000-0000-0000-000000000001',
                'WDO F27', 'compra', 'D', 1, 10.00, 10.00)),
            10.00, 0, 10.00, 10.00));
    v_root_id := (v_root ->> 'id')::uuid;
    v_corr := fiscal.create_note(
        '23500000-0000-0000-0000-000000000002',
        pg_temp.c('fiscal-nota-v2', '2026-12-03', 'P23-TICKER',
            'a1000000-0000-0000-0000-000000000001',
            'a2000000-0000-0000-0000-000000000001',
            jsonb_build_array(pg_temp.l2(1,
                'c2350000-0000-0000-0000-000000000002',
                'WIN F27', 'compra', 'D', 1, 10.00, 10.00)),
            10.00, 0, 10.00, 10.00), v_root_id);
    perform pg_temp.check((v_corr ->> 'status') = 'created',
        'P23-05 ticker alterado foi aceito');
    perform pg_temp.check(
        (select i.ticker from fiscal.trades t
           join fiscal.instruments i on i.id = t.instrument_id
          where t.note_id = (v_corr ->> 'id')::uuid) = 'WIN F27',
        'P23-05 ticker persistido');

    -- Quantidade: 1 -> 2.
    v_root := fiscal.create_note(
        '23500000-0000-0000-0000-000000000011',
        pg_temp.c('fiscal-nota-v2', '2026-12-03', 'P23-QTY',
            'a1000000-0000-0000-0000-000000000001',
            'a2000000-0000-0000-0000-000000000001',
            jsonb_build_array(pg_temp.l2(1,
                'c2350000-0000-0000-0000-000000000011',
                'WDO F27', 'compra', 'D', 1, 10.00, 10.00)),
            10.00, 0, 10.00, 10.00));
    v_root_id := (v_root ->> 'id')::uuid;
    v_corr := fiscal.create_note(
        '23500000-0000-0000-0000-000000000012',
        pg_temp.c('fiscal-nota-v2', '2026-12-03', 'P23-QTY',
            'a1000000-0000-0000-0000-000000000001',
            'a2000000-0000-0000-0000-000000000001',
            jsonb_build_array(pg_temp.l2(1,
                'c2350000-0000-0000-0000-000000000012',
                'WDO F27', 'compra', 'D', 2, 10.00, 20.00)),
            20.00, 0, 20.00, 20.00), v_root_id);
    perform pg_temp.check((v_corr ->> 'status') = 'created',
        'P23-05 quantidade alterada foi aceita');
    perform pg_temp.check(
        (select quantity from fiscal.trades
          where note_id = (v_corr ->> 'id')::uuid) = 2,
        'P23-05 quantidade persistida');

    -- Modalidade: day_trade -> comum.
    v_root := fiscal.create_note(
        '23500000-0000-0000-0000-000000000021',
        pg_temp.c('fiscal-nota-v2', '2026-12-03', 'P23-MOD',
            'a1000000-0000-0000-0000-000000000001',
            'a2000000-0000-0000-0000-000000000001',
            jsonb_build_array(pg_temp.l2(1,
                'c2350000-0000-0000-0000-000000000021',
                'WDO F27', 'compra', 'D', 1, 10.00, 10.00, 0, 0, 'day_trade')),
            10.00, 0, 10.00, 10.00));
    v_root_id := (v_root ->> 'id')::uuid;
    v_corr := fiscal.create_note(
        '23500000-0000-0000-0000-000000000022',
        pg_temp.c('fiscal-nota-v2', '2026-12-03', 'P23-MOD',
            'a1000000-0000-0000-0000-000000000001',
            'a2000000-0000-0000-0000-000000000001',
            jsonb_build_array(pg_temp.l2(1,
                'c2350000-0000-0000-0000-000000000022',
                'WDO F27', 'compra', 'D', 1, 10.00, 10.00, 0, 0, 'comum')),
            10.00, 0, 10.00, 10.00), v_root_id);
    perform pg_temp.check((v_corr ->> 'status') = 'created',
        'P23-05 modalidade alterada foi aceita');
    perform pg_temp.check(
        (select modality from fiscal.trades
          where note_id = (v_corr ->> 'id')::uuid) = 'comum',
        'P23-05 modalidade persistida');

    -- Custos: fees/total_costs 0 -> 1.
    v_root := fiscal.create_note(
        '23500000-0000-0000-0000-000000000031',
        pg_temp.c('fiscal-nota-v2', '2026-12-03', 'P23-COST',
            'a1000000-0000-0000-0000-000000000001',
            'a2000000-0000-0000-0000-000000000001',
            jsonb_build_array(pg_temp.l2(1,
                'c2350000-0000-0000-0000-000000000031',
                'WDO F27', 'compra', 'D', 1, 10.00, 10.00)),
            10.00, 0, 10.00, 10.00));
    v_root_id := (v_root ->> 'id')::uuid;
    v_corr := fiscal.create_note(
        '23500000-0000-0000-0000-000000000032',
        pg_temp.c('fiscal-nota-v2', '2026-12-03', 'P23-COST',
            'a1000000-0000-0000-0000-000000000001',
            'a2000000-0000-0000-0000-000000000001',
            jsonb_build_array(pg_temp.l2(1,
                'c2350000-0000-0000-0000-000000000032',
                'WDO F27', 'compra', 'D', 1, 10.00, 10.00, 1.00)),
            10.00, 1.00, 9.00, 9.00), v_root_id);
    perform pg_temp.check((v_corr ->> 'status') = 'created',
        'P23-05 custos alterados foram aceitos');
    perform pg_temp.check(
        (select fees from fiscal.trades
          where note_id = (v_corr ->> 'id')::uuid) = 1.00,
        'P23-05 fees persistidos');

    -- Resumo: total_net 10 -> 9, sem mudar a linha.
    v_root := fiscal.create_note(
        '23500000-0000-0000-0000-000000000041',
        pg_temp.c('fiscal-nota-v2', '2026-12-03', 'P23-SUM',
            'a1000000-0000-0000-0000-000000000001',
            'a2000000-0000-0000-0000-000000000001',
            jsonb_build_array(pg_temp.l2(1,
                'c2350000-0000-0000-0000-000000000041',
                'WDO F27', 'compra', 'D', 1, 10.00, 10.00)),
            10.00, 0, 10.00, 10.00));
    v_root_id := (v_root ->> 'id')::uuid;
    v_corr := fiscal.create_note(
        '23500000-0000-0000-0000-000000000042',
        pg_temp.c('fiscal-nota-v2', '2026-12-03', 'P23-SUM',
            'a1000000-0000-0000-0000-000000000001',
            'a2000000-0000-0000-0000-000000000001',
            jsonb_build_array(pg_temp.l2(1,
                'c2350000-0000-0000-0000-000000000042',
                'WDO F27', 'compra', 'D', 1, 10.00, 10.00)),
            10.00, 0, 9.00, 9.00), v_root_id);
    perform pg_temp.check((v_corr ->> 'status') = 'created',
        'P23-05 resumo alterado foi aceito');
    perform pg_temp.check(
        (select total_net from fiscal.notes
          where id = (v_corr ->> 'id')::uuid) = 9.00,
        'P23-05 total_net persistido');

    -- Conta: A1 -> A2. O guard de identidade existente recusa; o P2.3 nao
    -- pode classificar a troca como diferenca tecnica.
    v_root := fiscal.create_note(
        '23500000-0000-0000-0000-000000000051',
        pg_temp.c('fiscal-nota-v2', '2026-12-03', 'P23-ACCT',
            'a1000000-0000-0000-0000-000000000001',
            'a2000000-0000-0000-0000-000000000001',
            jsonb_build_array(pg_temp.l2(1,
                'c2350000-0000-0000-0000-000000000051',
                'WDO F27', 'compra', 'D', 1, 10.00, 10.00)),
            10.00, 0, 10.00, 10.00));
    v_root_id := (v_root ->> 'id')::uuid;
    select count(*) into v_before_notes from fiscal.notes;
    select count(*) into v_before_trades from fiscal.trades;
    perform pg_temp.expect_identity_not_p23(
        '23500000-0000-0000-0000-000000000052',
        pg_temp.c('fiscal-nota-v2', '2026-12-03', 'P23-ACCT',
            'a1000000-0000-0000-0000-000000000001',
            'a2000000-0000-0000-0000-000000000002',
            jsonb_build_array(pg_temp.l2(1,
                'c2350000-0000-0000-0000-000000000052',
                'WDO F27', 'compra', 'D', 1, 10.00, 10.00)),
            10.00, 0, 10.00, 10.00),
        v_root_id, 'conta');
    perform pg_temp.check(
        (select count(*) from fiscal.notes) = v_before_notes
        and (select count(*) from fiscal.trades) = v_before_trades,
        'P23-05 troca de conta nao criou registros');
    perform pg_temp.check(
        (select status from fiscal.notes where id = v_root_id) = 'lancada',
        'P23-05 troca de conta preservou original');

    -- Corretora: A1 -> A2 (com conta A3); mesmo tratamento de identidade.
    v_root := fiscal.create_note(
        '23500000-0000-0000-0000-000000000061',
        pg_temp.c('fiscal-nota-v2', '2026-12-03', 'P23-BROKER',
            'a1000000-0000-0000-0000-000000000001',
            'a2000000-0000-0000-0000-000000000001',
            jsonb_build_array(pg_temp.l2(1,
                'c2350000-0000-0000-0000-000000000061',
                'WDO F27', 'compra', 'D', 1, 10.00, 10.00)),
            10.00, 0, 10.00, 10.00));
    v_root_id := (v_root ->> 'id')::uuid;
    select count(*) into v_before_notes from fiscal.notes;
    select count(*) into v_before_trades from fiscal.trades;
    perform pg_temp.expect_identity_not_p23(
        '23500000-0000-0000-0000-000000000062',
        pg_temp.c('fiscal-nota-v2', '2026-12-03', 'P23-BROKER',
            'a3000000-0000-0000-0000-000000000001',
            'a4000000-0000-0000-0000-000000000001',
            jsonb_build_array(pg_temp.l2(1,
                'c2350000-0000-0000-0000-000000000062',
                'WDO F27', 'compra', 'D', 1, 10.00, 10.00)),
            10.00, 0, 10.00, 10.00),
        v_root_id, 'corretora');
    perform pg_temp.check(
        (select count(*) from fiscal.notes) = v_before_notes
        and (select count(*) from fiscal.trades) = v_before_trades,
        'P23-05 troca de corretora nao criou registros');
    perform pg_temp.check(
        (select status from fiscal.notes where id = v_root_id) = 'lancada',
        'P23-05 troca de corretora preservou original');

    -- Data: 2026-12-03 -> 2026-12-04; mesmo tratamento de identidade.
    v_root := fiscal.create_note(
        '23500000-0000-0000-0000-000000000071',
        pg_temp.c('fiscal-nota-v2', '2026-12-03', 'P23-DATE',
            'a1000000-0000-0000-0000-000000000001',
            'a2000000-0000-0000-0000-000000000001',
            jsonb_build_array(pg_temp.l2(1,
                'c2350000-0000-0000-0000-000000000071',
                'WDO F27', 'compra', 'D', 1, 10.00, 10.00)),
            10.00, 0, 10.00, 10.00));
    v_root_id := (v_root ->> 'id')::uuid;
    select count(*) into v_before_notes from fiscal.notes;
    select count(*) into v_before_trades from fiscal.trades;
    perform pg_temp.expect_identity_not_p23(
        '23500000-0000-0000-0000-000000000072',
        pg_temp.c('fiscal-nota-v2', '2026-12-04', 'P23-DATE',
            'a1000000-0000-0000-0000-000000000001',
            'a2000000-0000-0000-0000-000000000001',
            jsonb_build_array(pg_temp.l2(1,
                'c2350000-0000-0000-0000-000000000072',
                'WDO F27', 'compra', 'D', 1, 10.00, 10.00)),
            10.00, 0, 10.00, 10.00),
        v_root_id, 'data');
    perform pg_temp.check(
        (select count(*) from fiscal.notes) = v_before_notes
        and (select count(*) from fiscal.trades) = v_before_trades,
        'P23-05 troca de data nao criou registros');
    perform pg_temp.check(
        (select status from fiscal.notes where id = v_root_id) = 'lancada',
        'P23-05 troca de data preservou original');
end $$;

-- ===========================================================================
-- P23-05b: o mesmo P2.3 vale para INSERT direto em notes (sem RPC).
-- ===========================================================================
\echo '== P23-05b bypass por INSERT direto em notes =='
do $$
declare
    v_root_client   uuid := '23550000-0000-0000-0000-000000000001';
    v_direct_client uuid := '23550000-0000-0000-0000-000000000002';
    v_line1         uuid := 'c2355000-0000-0000-0000-000000000001';
    v_line2         uuid := 'c2355000-0000-0000-0000-000000000002';
    v_root_content  jsonb;
    v_direct_content jsonb;
    v_root          jsonb;
    v_root_id       uuid;
    v_before_notes  integer;
    v_before_trades integer;
begin
    v_root_content := pg_temp.c(
        'fiscal-nota-v2', '2026-12-03', 'P23-DIRECT',
        'a1000000-0000-0000-0000-000000000001',
        'a2000000-0000-0000-0000-000000000001',
        jsonb_build_array(
            pg_temp.l2(1, v_line1, 'WDO F27', 'compra', 'D', 1, 10.00, 10.00)),
        10.00, 0, 10.00, 10.00);
    v_root := fiscal.create_note(v_root_client, v_root_content);
    v_root_id := (v_root ->> 'id')::uuid;

    v_direct_content := pg_temp.c(
        'fiscal-nota-v2', '2026-12-03', 'P23-DIRECT',
        'a1000000-0000-0000-0000-000000000001',
        'a2000000-0000-0000-0000-000000000001',
        jsonb_build_array(
            pg_temp.l2(1, v_line2, 'WDO F27', 'compra', 'D', 1, 10.00, 10.00)),
        10.00, 0, 10.00, 10.00);

    select count(*) into v_before_notes from fiscal.notes;
    select count(*) into v_before_trades from fiscal.trades;

    begin
        insert into fiscal.notes (
            owner_id, client_id, broker_id, account_id, mode, note_number,
            note_sheet, trade_date, gross_value, total_costs, total_net,
            irrf, irrf_day_trade, total_conference, content, content_sha256,
            supersedes_id, version)
        values (
            auth.uid(), v_direct_client,
            'a1000000-0000-0000-0000-000000000001',
            'a2000000-0000-0000-0000-000000000001',
            'day_trade_futuros', 'P23-DIRECT', 1, '2026-12-03',
            10.00, 0, 10.00, 0, 0, 10.00, v_direct_content,
            repeat('0', 64), v_root_id, 2);
        raise exception 'P23 FALHOU: INSERT direto no-op foi aceito'
            using errcode = 'P0999';
    exception
        when sqlstate '22023' then
            if sqlerrm not like '%P2.3%' then
                raise;
            end if;
    end;

    perform pg_temp.check(
        (select count(*) from fiscal.notes) = v_before_notes,
        'P23-05b INSERT direto no-op nao criou nota');
    perform pg_temp.check(
        (select count(*) from fiscal.trades) = v_before_trades,
        'P23-05b INSERT direto no-op nao criou trade');
    perform pg_temp.check(
        not exists (select 1 from fiscal.notes where client_id = v_direct_client),
        'P23-05b nota direta ausente');
    perform pg_temp.check(
        (select status from fiscal.notes where id = v_root_id) = 'lancada',
        'P23-05b original permanece lancada');
end $$;

-- ===========================================================================
-- P23-06: v1 - no-op, transicao v1/v2 e replay.
-- ===========================================================================
\echo '== P23-06 compatibilidade v1 =='
do $$
declare
    v_root_client  uuid := '23600000-0000-0000-0000-000000000001';
    v_v1_client    uuid := '23600000-0000-0000-0000-000000000002';
    v_v2_noop_client uuid := '23600000-0000-0000-0000-000000000003';
    v_v2_change_client uuid := '23600000-0000-0000-0000-000000000004';
    v_line1        uuid := 'c2360000-0000-0000-0000-000000000001';
    v_line2        uuid := 'c2360000-0000-0000-0000-000000000002';
    v_root_content jsonb;
    v_v1_content   jsonb;
    v_v2_noop_content jsonb;
    v_v2_change_content jsonb;
    v_root         jsonb;
    v_replay       jsonb;
    v_corr         jsonb;
    v_corr_replay  jsonb;
    v_root_id      uuid;
    v_corr_id      uuid;
    v_before_notes integer;
    v_before_trades integer;
begin
    v_root_content := pg_temp.c(
        'fiscal-nota-v1', '2026-12-03', 'P23-V1',
        'a1000000-0000-0000-0000-000000000001',
        'a2000000-0000-0000-0000-000000000001',
        jsonb_build_array(
            pg_temp.l1(1, 'WDO F27', 'compra', 'D', 1, 10.00, 10.00)),
        10.00, 0, 10.00, 10.00);
    v_root := fiscal.create_note(v_root_client, v_root_content);
    v_root_id := (v_root ->> 'id')::uuid;
    perform pg_temp.check((v_root ->> 'status') = 'created',
        'P23-06 raiz v1 criada');

    v_replay := fiscal.create_note(v_root_client, v_root_content);
    perform pg_temp.check((v_replay ->> 'replayed') = 'true',
        'P23-06 replay v1 sinalizado');
    perform pg_temp.check((v_replay ->> 'id') = v_root_id::text,
        'P23-06 replay v1 mesmo id');

    v_v1_content := v_root_content;
    select count(*) into v_before_notes from fiscal.notes;
    select count(*) into v_before_trades from fiscal.trades;
    perform pg_temp.expect_v1_noop(v_v1_client, v_v1_content, v_root_id);
    perform pg_temp.check(
        (select count(*) from fiscal.notes) = v_before_notes
        and (select count(*) from fiscal.trades) = v_before_trades,
        'P23-06 v1 identico nao criou versao');
    perform pg_temp.check(
        (select status from fiscal.notes where id = v_root_id) = 'lancada',
        'P23-06 v1 original permanece lancada');

    v_v2_noop_content := pg_temp.c(
        'fiscal-nota-v2', '2026-12-03', 'P23-V1',
        'a1000000-0000-0000-0000-000000000001',
        'a2000000-0000-0000-0000-000000000001',
        jsonb_build_array(
            pg_temp.l2(1, v_line1, 'WDO F27', 'compra', 'D', 1, 10.00, 10.00)),
        10.00, 0, 10.00, 10.00);
    perform pg_temp.expect_p23(v_v2_noop_client, v_v2_noop_content, v_root_id);
    perform pg_temp.check(
        not exists (select 1 from fiscal.notes where client_id = v_v2_noop_client),
        'P23-06 v1/v2 sem mudanca fiscal nao criou versao');
    perform pg_temp.check(
        (select status from fiscal.notes where id = v_root_id) = 'lancada',
        'P23-06 v1 original preservada apos v1/v2 no-op');

    v_v2_change_content := pg_temp.c(
        'fiscal-nota-v2', '2026-12-03', 'P23-V1',
        'a1000000-0000-0000-0000-000000000001',
        'a2000000-0000-0000-0000-000000000001',
        jsonb_build_array(
            pg_temp.l2(1, v_line2, 'WDO F27', 'compra', 'D', 1, 11.00, 11.00)),
        11.00, 0, 11.00, 11.00);
    v_corr := fiscal.create_note(v_v2_change_client, v_v2_change_content, v_root_id);
    v_corr_id := (v_corr ->> 'id')::uuid;
    perform pg_temp.check((v_corr ->> 'status') = 'created',
        'P23-06 v1/v2 com mudanca fiscal criada');
    perform pg_temp.check((v_corr ->> 'version') = '2',
        'P23-06 v1/v2 version 2');
    perform pg_temp.check(
        (select status from fiscal.notes where id = v_root_id) = 'substituida',
        'P23-06 v1 substituida');
    perform pg_temp.check(
        (select status from fiscal.notes where id = v_corr_id) = 'lancada',
        'P23-06 v2 vigente');
    perform pg_temp.check(
        (select client_line_id from fiscal.trades
          where note_id = v_corr_id and line_number = 1) = v_line2,
        'P23-06 UUID v2 da transicao preservado');

    v_corr_replay := fiscal.create_note(
        v_v2_change_client, v_v2_change_content, v_root_id);
    perform pg_temp.check((v_corr_replay ->> 'replayed') = 'true',
        'P23-06 replay da transicao sinalizado');
    perform pg_temp.check((v_corr_replay ->> 'id') = v_corr_id::text,
        'P23-06 replay da transicao mesmo id');
    perform pg_temp.check(
        (v_corr_replay -> 'line_ids') = (v_corr -> 'line_ids'),
        'P23-06 replay da transicao mesmos line_ids');
end $$;

-- ===========================================================================
-- P21 - identidade canonica do ticker (A2.11)
-- ===========================================================================
\echo '== P21 ticker canonico =='
do $$
declare
    v_root_client uuid := '24100000-0000-0000-0000-000000000001';
    v_corr_client uuid := '24100000-0000-0000-0000-000000000002';
    v_direct_client uuid := '24100000-0000-0000-0000-000000000003';
    v_real_client uuid := '24100000-0000-0000-0000-000000000004';
    v_line1 uuid := 'c2410000-0000-0000-0000-000000000001';
    v_line2 uuid := 'c2410000-0000-0000-0000-000000000002';
    v_line3 uuid := 'c2410000-0000-0000-0000-000000000003';
    v_root_content jsonb;
    v_corr_content jsonb;
    v_direct_content jsonb;
    v_real_content jsonb;
    v_root jsonb;
    v_real jsonb;
    v_root_id uuid;
    v_real_id uuid;
    v_before_notes integer;
    v_before_trades integer;
begin
    v_root_content := pg_temp.c(
        'fiscal-nota-v2', '2026-12-03', 'P21-TICKER',
        'a1000000-0000-0000-0000-000000000001',
        'a2000000-0000-0000-0000-000000000001',
        jsonb_build_array(
            pg_temp.l2(1, v_line1, 'WDO F27', 'compra', 'D', 1, 10.00, 10.00)),
        10.00, 0, 10.00, 10.00);
    v_root := fiscal.create_note(v_root_client, v_root_content);
    v_root_id := (v_root ->> 'id')::uuid;
    perform pg_temp.check((v_root ->> 'status') = 'created',
        'P21 raiz criada');

    select count(*) into v_before_notes from fiscal.notes;
    select count(*) into v_before_trades from fiscal.trades;

    v_corr_content := pg_temp.c(
        'fiscal-nota-v2', '2026-12-03', 'P21-TICKER',
        'a1000000-0000-0000-0000-000000000001',
        'a2000000-0000-0000-0000-000000000001',
        jsonb_build_array(
            pg_temp.l2(1, v_line2, 'WDO F27 ', 'compra', 'D', 1, 10.00, 10.00)),
        10.00, 0, 10.00, 10.00);
    perform pg_temp.expect_p23(v_corr_client, v_corr_content, v_root_id);
    perform pg_temp.check(
        (select count(*) from fiscal.notes) = v_before_notes
        and (select count(*) from fiscal.trades) = v_before_trades,
        'P21-04 no-op de ticker nao criou nota/trade');
    perform pg_temp.check(
        (select status from fiscal.notes where id = v_root_id) = 'lancada',
        'P21-04 original permanece lancada');
    perform pg_temp.check(
        (select content from fiscal.notes where id = v_root_id) = v_root_content,
        'P21-04 conteudo original intacto');

    v_direct_content := pg_temp.c(
        'fiscal-nota-v2', '2026-12-03', 'P21-TICKER',
        'a1000000-0000-0000-0000-000000000001',
        'a2000000-0000-0000-0000-000000000001',
        jsonb_build_array(
            pg_temp.l2(1, v_line3, 'WDO F27 ', 'compra', 'D', 1, 10.00, 10.00)),
        10.00, 0, 10.00, 10.00);
    begin
        insert into fiscal.notes (
            owner_id, client_id, broker_id, account_id, mode, note_number,
            note_sheet, trade_date, gross_value, total_costs, total_net,
            irrf, irrf_day_trade, total_conference, content, content_sha256,
            supersedes_id, version)
        values (
            auth.uid(), v_direct_client,
            'a1000000-0000-0000-0000-000000000001',
            'a2000000-0000-0000-0000-000000000001',
            'day_trade_futuros', 'P21-TICKER', 1, '2026-12-03',
            10.00, 0, 10.00, 0, 0, 10.00, v_direct_content,
            repeat('0', 64), v_root_id, 2);
        raise exception 'P21-02 FALHOU: INSERT direto no-op de ticker foi aceito'
            using errcode = 'P0999';
    exception
        when sqlstate '22023' then
            if sqlerrm not like '%P2.3%' then
                raise;
            end if;
    end;
    perform pg_temp.check(
        (select count(*) from fiscal.notes) = v_before_notes
        and (select count(*) from fiscal.trades) = v_before_trades,
        'P21-02 INSERT direto no-op de ticker nao criou nota/trade');
    perform pg_temp.check(
        (select status from fiscal.notes where id = v_root_id) = 'lancada',
        'P21-02 original permanece lancada');
    perform pg_temp.check(
        (select content from fiscal.notes where id = v_root_id) = v_root_content,
        'P21-02 conteudo original intacto');

    v_real_content := pg_temp.c(
        'fiscal-nota-v2', '2026-12-03', 'P21-TICKER',
        'a1000000-0000-0000-0000-000000000001',
        'a2000000-0000-0000-0000-000000000001',
        jsonb_build_array(
            pg_temp.l2(1, v_line3, 'WIN F27', 'compra', 'D', 1, 10.00, 10.00)),
        10.00, 0, 10.00, 10.00);
    v_real := fiscal.create_note(v_real_client, v_real_content, v_root_id);
    v_real_id := (v_real ->> 'id')::uuid;
    perform pg_temp.check((v_real ->> 'status') = 'created',
        'P21-03 ticker real aceito');
    perform pg_temp.check((v_real ->> 'version') = '2',
        'P21-03 ticker real version 2');
    perform pg_temp.check(
        (select status from fiscal.notes where id = v_root_id) = 'substituida',
        'P21-03 raiz substituida');
    perform pg_temp.check(
        (select status from fiscal.notes where id = v_real_id) = 'lancada',
        'P21-03 correcao vigente');
    perform pg_temp.check(
        (select i.ticker from fiscal.trades t
           join fiscal.instruments i on i.id = t.instrument_id
          where t.note_id = v_real_id and t.line_number = 1) = 'WIN F27',
        'P21-03 ticker real persistido');
end $$;

-- ===========================================================================
-- P22 - hash canonico e escalas numericas (A2.11)
-- ===========================================================================
\echo '== P22 hash canonico e escalas =='
do $$
declare
    v_root_client uuid := '24200000-0000-0000-0000-000000000001';
    v_corr_client uuid := '24200000-0000-0000-0000-000000000002';
    v_real_client uuid := '24200000-0000-0000-0000-000000000003';
    v_line1 uuid := 'c2420000-0000-0000-0000-000000000001';
    v_line2 uuid := 'c2420000-0000-0000-0000-000000000002';
    v_root_content_10_0 jsonb;
    v_root_content_10_00 jsonb;
    v_root_content_10_000 jsonb;
    v_root_content_10_01 jsonb;
    v_corr_10_00 jsonb;
    v_corr_10_01 jsonb;
    v_root jsonb;
    v_replay jsonb;
    v_corr jsonb;
    v_root_id uuid;
    v_corr_id uuid;
    v_root_line_ids jsonb;
    v_root_hash text;
    v_before_notes integer;
    v_before_trades integer;
begin
    v_root_content_10_0 := pg_temp.c(
        'fiscal-nota-v2', '2026-12-03', 'P22-SCALE',
        'a1000000-0000-0000-0000-000000000001',
        'a2000000-0000-0000-0000-000000000001',
        jsonb_build_array(
            pg_temp.l2(1, v_line1, 'WDO F27', 'compra', 'D', 1, 10.0, 10.0)),
        10.0, 0.0, 10.0, 10.0);
    v_root_content_10_00 := pg_temp.c(
        'fiscal-nota-v2', '2026-12-03', 'P22-SCALE',
        'a1000000-0000-0000-0000-000000000001',
        'a2000000-0000-0000-0000-000000000001',
        jsonb_build_array(
            pg_temp.l2(1, v_line1, 'WDO F27', 'compra', 'D', 1, 10.00, 10.00)),
        10.00, 0.00, 10.00, 10.00);
    v_root_content_10_000 := pg_temp.c(
        'fiscal-nota-v2', '2026-12-03', 'P22-SCALE',
        'a1000000-0000-0000-0000-000000000001',
        'a2000000-0000-0000-0000-000000000001',
        jsonb_build_array(
            pg_temp.l2(1, v_line1, 'WDO F27', 'compra', 'D', 1, 10.000, 10.000)),
        10.000, 0.000, 10.000, 10.000);
    v_root_content_10_01 := pg_temp.c(
        'fiscal-nota-v2', '2026-12-03', 'P22-SCALE',
        'a1000000-0000-0000-0000-000000000001',
        'a2000000-0000-0000-0000-000000000001',
        jsonb_build_array(
            pg_temp.l2(1, v_line1, 'WDO F27', 'compra', 'D', 1, 10.01, 10.01)),
        10.01, 0.00, 10.01, 10.01);
    v_corr_10_00 := pg_temp.c(
        'fiscal-nota-v2', '2026-12-03', 'P22-SCALE',
        'a1000000-0000-0000-0000-000000000001',
        'a2000000-0000-0000-0000-000000000001',
        jsonb_build_array(
            pg_temp.l2(1, v_line2, 'WDO F27', 'compra', 'D', 1, 10.00, 10.00)),
        10.00, 0.00, 10.00, 10.00);
    v_corr_10_01 := pg_temp.c(
        'fiscal-nota-v2', '2026-12-03', 'P22-SCALE',
        'a1000000-0000-0000-0000-000000000001',
        'a2000000-0000-0000-0000-000000000001',
        jsonb_build_array(
            pg_temp.l2(1, v_line2, 'WDO F27', 'compra', 'D', 1, 10.01, 10.01)),
        10.01, 0.00, 10.01, 10.01);

    v_root := fiscal.create_note(v_root_client, v_root_content_10_0);
    v_root_id := (v_root ->> 'id')::uuid;
    v_root_line_ids := v_root -> 'line_ids';
    select content_sha256 into v_root_hash
      from fiscal.notes where id = v_root_id;
    perform pg_temp.check((v_root ->> 'status') = 'created',
        'P22-01 raiz com escala 10.0 criada');
    perform pg_temp.check(v_root_hash = fiscal.note_content_hash(v_root_content_10_0),
        'P22-01 hash canonico persistido');

    select count(*) into v_before_notes from fiscal.notes;
    select count(*) into v_before_trades from fiscal.trades;
    v_replay := fiscal.create_note(v_root_client, v_root_content_10_00);
    perform pg_temp.check((v_replay ->> 'replayed') = 'true',
        'P22-02 replay 10.00 sinalizado');
    perform pg_temp.check((v_replay ->> 'id') = v_root_id::text,
        'P22-02 replay 10.00 mesmo id');
    perform pg_temp.check((v_replay -> 'line_ids') = v_root_line_ids,
        'P22-02 replay 10.00 mesmos line_ids');
    perform pg_temp.check(
        (select count(*) from fiscal.notes) = v_before_notes
        and (select count(*) from fiscal.trades) = v_before_trades,
        'P22-02 replay 10.00 sem duplicacao');

    v_replay := fiscal.create_note(v_root_client, v_root_content_10_000);
    perform pg_temp.check((v_replay ->> 'replayed') = 'true',
        'P22-03 replay 10.000 sinalizado');
    perform pg_temp.check((v_replay ->> 'id') = v_root_id::text,
        'P22-03 replay 10.000 mesmo id');
    perform pg_temp.check((v_replay -> 'line_ids') = v_root_line_ids,
        'P22-03 replay 10.000 mesmos line_ids');
    perform pg_temp.check(
        (select count(*) from fiscal.notes) = v_before_notes
        and (select count(*) from fiscal.trades) = v_before_trades,
        'P22-03 replay 10.000 sem duplicacao');

    begin
        perform fiscal.create_note(v_root_client, v_root_content_10_01);
        raise exception 'P22-04 FALHOU: 10.01 aceito como replay do client_id'
            using errcode = 'P0999';
    exception
        when sqlstate 'P0001' then
            if sqlerrm not like '%client_id%' then
                raise;
            end if;
    end;
    perform pg_temp.check(
        (select count(*) from fiscal.notes) = v_before_notes
        and (select count(*) from fiscal.trades) = v_before_trades,
        'P22-04 10.01 nao criou nota/trade no mesmo client_id');
    perform pg_temp.check(
        (select content_sha256 from fiscal.notes where id = v_root_id) = v_root_hash,
        'P22-04 hash da raiz preservado apos conflito');
    perform pg_temp.check(
        (select status from fiscal.notes where id = v_root_id) = 'lancada',
        'P22-04 raiz permanece lancada apos conflito');

    perform pg_temp.expect_p23(v_corr_client, v_corr_10_00, v_root_id);
    perform pg_temp.check(
        (select count(*) from fiscal.notes) = v_before_notes
        and (select count(*) from fiscal.trades) = v_before_trades,
        'P22-05 escala equivalente nao criou versao');
    perform pg_temp.check(
        (select status from fiscal.notes where id = v_root_id) = 'lancada',
        'P22-05 raiz preservada apos no-op de escala');
    perform pg_temp.check(
        (select content_sha256 from fiscal.notes where id = v_root_id) = v_root_hash,
        'P22-05 hash da raiz preservado apos no-op de escala');

    perform pg_temp.check(
        fiscal.note_content_hash(v_root_content_10_0) =
        fiscal.note_content_hash(v_root_content_10_00),
        'P22-06 hash igual para 10.0 e 10.00');
    perform pg_temp.check(
        fiscal.note_content_hash(v_root_content_10_00) =
        fiscal.note_content_hash(v_root_content_10_000),
        'P22-06 hash igual para 10.00 e 10.000');
    perform pg_temp.check(
        fiscal.note_content_hash(v_root_content_10_00) <>
        fiscal.note_content_hash(v_root_content_10_01),
        'P22-07 hash diferente para 10.00 e 10.01');

    v_corr := fiscal.create_note(v_real_client, v_corr_10_01, v_root_id);
    v_corr_id := (v_corr ->> 'id')::uuid;
    perform pg_temp.check((v_corr ->> 'status') = 'created',
        'P22-04 correcao real 10.01 criada');
    perform pg_temp.check((v_corr ->> 'version') = '2',
        'P22-04 correcao real version 2');
    perform pg_temp.check(
        (select status from fiscal.notes where id = v_root_id) = 'substituida',
        'P22-04 raiz substituida pela correcao real');
    perform pg_temp.check(
        (select status from fiscal.notes where id = v_corr_id) = 'lancada',
        'P22-04 correcao real vigente');
    perform pg_temp.check(
        (select price from fiscal.trades
          where note_id = v_corr_id and line_number = 1) = 10.01,
        'P22-04 preco 10.01 persistido');
end $$;

-- ===========================================================================
-- P22 legado - replay contra hash no formato anterior (A2.11)
-- ===========================================================================
\echo '== P22 legado: replay contra hash anterior =='
set constraints all immediate;
reset role;
do $$
declare
    v_client uuid := '24220000-0000-0000-0000-000000000001';
    v_line uuid := 'c2422000-0000-0000-0000-000000000001';
    v_content jsonb;
    v_old_hash text;
    v_new_hash text;
    v_note_id uuid;
    v1_client_r uuid := '24220000-0000-0000-0000-000000000011';
    v1_client_c uuid := '24220000-0000-0000-0000-000000000012';
    v1_line_r uuid := 'c2422000-0000-0000-0000-000000000011';
    v1_line_c uuid := 'c2422000-0000-0000-0000-000000000012';
    v1_content_r jsonb;
    v1_content_c jsonb;
    v1_old_r text;
    v1_old_c text;
    v1_new_r text;
    v1_new_c text;
    v1_note_r uuid;
    v1_note_c uuid;
begin
    v_content := pg_temp.c(
        'fiscal-nota-v2', '2026-12-03', 'P22-LEGACY',
        'a1000000-0000-0000-0000-000000000001',
        'a2000000-0000-0000-0000-000000000001',
        jsonb_build_array(
            pg_temp.l2(1, v_line, 'WDO F27', 'compra', 'D', 1, 10.50, 10.50)),
        10.50, 0.00, 10.50, 10.50);
    v_old_hash := fiscal.sha256_text(v_content::text);
    v_new_hash := fiscal.note_content_hash(v_content);
    perform pg_temp.check(v_old_hash <> v_new_hash,
        'P22 legado hash anterior difere do canonico');

    v1_content_r := pg_temp.c(
        'fiscal-nota-v1', '2026-12-03', 'P22-LEGACY-V1',
        'a1000000-0000-0000-0000-000000000001',
        'a2000000-0000-0000-0000-000000000001',
        jsonb_build_array(
            pg_temp.l1(1, 'WDO F27', 'compra', 'D', 1, 10.00, 10.00)),
        10.00, 0.00, 10.00, 10.00);
    v1_content_c := pg_temp.c(
        'fiscal-nota-v1', '2026-12-03', 'P22-LEGACY-V1',
        'a1000000-0000-0000-0000-000000000001',
        'a2000000-0000-0000-0000-000000000001',
        jsonb_build_array(
            pg_temp.l1(1, 'WDO F27', 'compra', 'D', 1, 10.0, 10.0)),
        10.0, 0.0, 10.0, 10.0);
    v1_old_r := fiscal.sha256_text(v1_content_r::text);
    v1_old_c := fiscal.sha256_text(v1_content_c::text);
    v1_new_r := fiscal.note_content_hash(v1_content_r);
    v1_new_c := fiscal.note_content_hash(v1_content_c);
    perform pg_temp.check(
        v1_new_r = v1_new_c and v1_old_r <> v1_old_c,
        'P22 legado v1 raiz e correcao canonicamente iguais, hashes brutos diferentes');

    alter table fiscal.notes disable trigger user;
    alter table fiscal.trades disable trigger user;
    insert into fiscal.notes (
        id, owner_id, client_id, broker_id, account_id, mode, note_number,
        note_sheet, trade_date, gross_value, total_costs, total_net,
        irrf, irrf_day_trade, total_conference, content, content_sha256,
        supersedes_id, version, note_lineage_id)
    values (
        '24220000-0000-0000-0000-000000000101',
        '00000000-0000-0000-0000-00000000000a', v_client,
        'a1000000-0000-0000-0000-000000000001',
        'a2000000-0000-0000-0000-000000000001',
        'day_trade_futuros', 'P22-LEGACY', 1, '2026-12-03',
        10.50, 0.00, 10.50, 0.00, 0.00, 10.50, v_content, v_old_hash,
        null, 1, '24220000-0000-0000-0000-000000000101')
    returning id into v_note_id;
    insert into fiscal.trades (
        owner_id, account_id, instrument_id, trade_date, executed_at,
        side, quantity, price, gross_value, fees, irrf, modality,
        execution_ref, note_id, line_number, direction, client_line_id)
    values (
        '00000000-0000-0000-0000-00000000000a',
        'a2000000-0000-0000-0000-000000000001',
        (select id from fiscal.instruments where ticker = 'WDO F27'),
        '2026-12-03',
        ('2026-12-03'::timestamp at time zone 'America/Sao_Paulo'),
        'compra', 1, 10.50, 10.50, 0, 0, 'day_trade',
        null, v_note_id, 1, 'D', v_line);

    insert into fiscal.notes (
        id, owner_id, client_id, broker_id, account_id, mode, note_number,
        note_sheet, trade_date, gross_value, total_costs, total_net,
        irrf, irrf_day_trade, total_conference, content, content_sha256,
        status, supersedes_id, version, note_lineage_id)
    values (
        '24220000-0000-0000-0000-000000000111',
        '00000000-0000-0000-0000-00000000000a', v1_client_r,
        'a1000000-0000-0000-0000-000000000001',
        'a2000000-0000-0000-0000-000000000001',
        'day_trade_futuros', 'P22-LEGACY-V1', 1, '2026-12-03',
        10.00, 0.00, 10.00, 0.00, 0.00, 10.00, v1_content_r, v1_old_r,
        'substituida', null, 1, '24220000-0000-0000-0000-000000000111')
    returning id into v1_note_r;
    insert into fiscal.notes (
        id, owner_id, client_id, broker_id, account_id, mode, note_number,
        note_sheet, trade_date, gross_value, total_costs, total_net,
        irrf, irrf_day_trade, total_conference, content, content_sha256,
        status, supersedes_id, version, note_lineage_id)
    values (
        '24220000-0000-0000-0000-000000000112',
        '00000000-0000-0000-0000-00000000000a', v1_client_c,
        'a1000000-0000-0000-0000-000000000001',
        'a2000000-0000-0000-0000-000000000001',
        'day_trade_futuros', 'P22-LEGACY-V1', 1, '2026-12-03',
        10.0, 0.0, 10.0, 0.0, 0.0, 10.0, v1_content_c, v1_old_c,
        'lancada', v1_note_r, 2, '24220000-0000-0000-0000-000000000111')
    returning id into v1_note_c;
    insert into fiscal.trades (
        owner_id, account_id, instrument_id, trade_date, executed_at,
        side, quantity, price, gross_value, fees, irrf, modality,
        execution_ref, note_id, line_number, direction, client_line_id)
    values (
        '00000000-0000-0000-0000-00000000000a',
        'a2000000-0000-0000-0000-000000000001',
        (select id from fiscal.instruments where ticker = 'WDO F27'),
        '2026-12-03',
        ('2026-12-03'::timestamp at time zone 'America/Sao_Paulo'),
        'compra', 1, 10.00, 10.00, 0, 0, 'day_trade',
        null, v1_note_r, 1, 'D', v1_line_r);
    insert into fiscal.trades (
        owner_id, account_id, instrument_id, trade_date, executed_at,
        side, quantity, price, gross_value, fees, irrf, modality,
        execution_ref, note_id, line_number, direction, client_line_id)
    values (
        '00000000-0000-0000-0000-00000000000a',
        'a2000000-0000-0000-0000-000000000001',
        (select id from fiscal.instruments where ticker = 'WDO F27'),
        '2026-12-03',
        ('2026-12-03'::timestamp at time zone 'America/Sao_Paulo'),
        'compra', 1, 10.0, 10.0, 0, 0, 'day_trade',
        null, v1_note_c, 1, 'D', v1_line_c);

    alter table fiscal.trades enable trigger user;
    alter table fiscal.notes enable trigger user;

    perform pg_temp.check(
        (select content_sha256 from fiscal.notes where id = v_note_id) = v_old_hash,
        'P22 legado hash anterior preservado na carga');
    perform pg_temp.check(
        (select content -> 'lines' -> 0 ->> 'price'
           from fiscal.notes where id = v_note_id) = '10.50',
        'P22 legado representacao numerica anterior intacta');
    perform pg_temp.check(
        (select count(*) from fiscal.trades where note_id = v_note_id) = 1,
        'P22 legado trade unica');
    perform pg_temp.check(
        (select status from fiscal.notes where id = v1_note_r) = 'substituida'
        and (select status from fiscal.notes where id = v1_note_c) = 'lancada',
        'P22 legado v1 raiz substituida e correcao vigente');
    perform pg_temp.check(
        (select count(*) from fiscal.trades where note_id in (v1_note_r, v1_note_c)) = 2,
        'P22 legado v1 duas trades');
end $$;

set constraints all deferred;
set local role authenticated;
do $$
declare
    v_client uuid := '24220000-0000-0000-0000-000000000001';
    v_other_client uuid := '24220000-0000-0000-0000-000000000002';
    v1_client_r uuid := '24220000-0000-0000-0000-000000000011';
    v1_other_client uuid := '24220000-0000-0000-0000-000000000013';
    v_line uuid := 'c2422000-0000-0000-0000-000000000001';
    v_request jsonb;
    v_divergent jsonb;
    v1_request jsonb;
    v_old_hash text;
    v1_old_r text;
    v_note_id uuid;
    v1_note_r uuid;
    v_line_ids jsonb;
    v1_line_ids jsonb;
    v_replay jsonb;
    v1_replay jsonb;
    v_hash_replay jsonb;
    v_before_notes integer;
    v_before_trades integer;
begin
    v_request := pg_temp.c(
        'fiscal-nota-v2', '2026-12-03', 'P22-LEGACY',
        'a1000000-0000-0000-0000-000000000001',
        'a2000000-0000-0000-0000-000000000001',
        jsonb_build_array(
            pg_temp.l2(1, v_line, 'WDO F27', 'compra', 'D', 1, 10.5, 10.5)),
        10.5, 0.0, 10.5, 10.5);
    v_divergent := pg_temp.c(
        'fiscal-nota-v2', '2026-12-03', 'P22-LEGACY',
        'a1000000-0000-0000-0000-000000000001',
        'a2000000-0000-0000-0000-000000000001',
        jsonb_build_array(
            pg_temp.l2(1, v_line, 'WDO F27', 'compra', 'D', 1, 10.51, 10.51)),
        10.51, 0.0, 10.51, 10.51);
    v1_request := pg_temp.c(
        'fiscal-nota-v1', '2026-12-03', 'P22-LEGACY-V1',
        'a1000000-0000-0000-0000-000000000001',
        'a2000000-0000-0000-0000-000000000001',
        jsonb_build_array(
            pg_temp.l1(1, 'WDO F27', 'compra', 'D', 1, 10.00, 10.00)),
        10.00, 0.00, 10.00, 10.00);

    select id, content_sha256 into v_note_id, v_old_hash
      from fiscal.notes
     where owner_id = auth.uid() and client_id = v_client;
    select jsonb_agg(jsonb_build_object(
               'line_number', t.line_number,
               'client_line_id', t.client_line_id,
               'trade_id', t.id) order by t.line_number)
      into v_line_ids
      from fiscal.trades t
     where t.note_id = v_note_id;
    perform pg_temp.check(v_note_id is not null and v_line_ids is not null,
        'P22 legado nota e line_ids disponiveis');

    select id, content_sha256 into v1_note_r, v1_old_r
      from fiscal.notes
     where owner_id = auth.uid() and client_id = v1_client_r;
    select jsonb_agg(jsonb_build_object(
               'line_number', t.line_number,
               'client_line_id', t.client_line_id,
               'trade_id', t.id) order by t.line_number)
      into v1_line_ids
      from fiscal.trades t
     where t.note_id = v1_note_r;
    perform pg_temp.check(v1_note_r is not null and v1_line_ids is not null,
        'P22 legado v1 raiz e line_ids disponiveis');

    select count(*) into v_before_notes from fiscal.notes;
    select count(*) into v_before_trades from fiscal.trades;
    v_replay := fiscal.create_note(v_client, v_request, null);
    perform pg_temp.check((v_replay ->> 'replayed') = 'true',
        'P22 legado replay por client_id sinalizado');
    perform pg_temp.check((v_replay ->> 'id') = v_note_id::text,
        'P22 legado replay por client_id mesmo id');
    perform pg_temp.check((v_replay -> 'line_ids') = v_line_ids,
        'P22 legado replay por client_id mesmos line_ids');
    perform pg_temp.check((v_replay ->> 'content_sha256') = v_old_hash,
        'P22 legado hash anterior preservado no replay');
    perform pg_temp.check(
        (select count(*) from fiscal.notes) = v_before_notes
        and (select count(*) from fiscal.trades) = v_before_trades,
        'P22 legado replay por client_id sem duplicacao');

    v_hash_replay := fiscal.create_note(v_other_client, v_request, null);
    perform pg_temp.check((v_hash_replay ->> 'replayed') = 'true',
        'P22 legado replay por hash sinalizado');
    perform pg_temp.check((v_hash_replay ->> 'id') = v_note_id::text,
        'P22 legado replay por hash mesmo id');
    perform pg_temp.check((v_hash_replay -> 'line_ids') = v_line_ids,
        'P22 legado replay por hash mesmos line_ids');
    perform pg_temp.check(
        (select count(*) from fiscal.notes) = v_before_notes
        and (select count(*) from fiscal.trades) = v_before_trades,
        'P22 legado replay por hash sem duplicacao');

    v1_replay := fiscal.create_note(v1_other_client, v1_request, null);
    perform pg_temp.check((v1_replay ->> 'replayed') = 'true',
        'P22 legado v1 replay por hash sinalizado');
    perform pg_temp.check((v1_replay ->> 'id') = v1_note_r::text,
        'P22 legado v1 replay por hash prioriza origem');
    perform pg_temp.check((v1_replay -> 'line_ids') = v1_line_ids,
        'P22 legado v1 replay por hash mesmos line_ids');
    perform pg_temp.check((v1_replay ->> 'content_sha256') = v1_old_r,
        'P22 legado v1 hash anterior preservado');
    perform pg_temp.check(
        (select count(*) from fiscal.notes) = v_before_notes
        and (select count(*) from fiscal.trades) = v_before_trades,
        'P22 legado v1 replay por hash sem duplicacao');

    begin
        perform fiscal.create_note(v_client, v_divergent, null);
        raise exception 'P22 legado FALHOU: divergencia aceita como replay'
            using errcode = 'P0999';
    exception
        when sqlstate 'P0001' then
            if sqlerrm not like '%client_id%' then
                raise;
            end if;
    end;
    perform pg_temp.check(
        (select count(*) from fiscal.notes) = v_before_notes
        and (select count(*) from fiscal.trades) = v_before_trades,
        'P22 legado divergencia nao criou nota/trade');
    perform pg_temp.check(
        (select content_sha256 from fiscal.notes where id = v_note_id) = v_old_hash,
        'P22 legado hash anterior permanece intacto');
    perform pg_temp.check(
        (select content -> 'lines' -> 0 ->> 'price'
           from fiscal.notes where id = v_note_id) = '10.50',
        'P22 legado representacao numerica anterior permanece intacta');
end $$;

\echo '== Todos os testes P2.3 passaram; rollback final =='
rollback;
