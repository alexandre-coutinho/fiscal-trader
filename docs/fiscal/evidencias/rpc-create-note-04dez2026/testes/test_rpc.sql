\set ON_ERROR_STOP on
\timing off
\set A '00000000-0000-0000-0000-00000000000a'
\set B '00000000-0000-0000-0000-00000000000b'
select set_config('request.jwt.claim.sub', :'A', false) \g /dev/null
select set_config('request.jwt.claims', json_build_object('sub', :'A', 'role', 'authenticated')::text, false) \g /dev/null

-- ===========================================================================
-- Fixtures de catálogo (backend): instrumentos
-- ===========================================================================
insert into fiscal.instruments (ticker, asset_category, expiry_date)
values ('WDO F27', 'futuro_dolar', '2027-01-04'),
       ('WIN F27', 'futuro_indice', '2027-01-04');

-- Corretora e conta de A (via authenticated, para exercitar RLS)
begin;
set local role authenticated;
select set_config('request.jwt.claim.sub', :'A', true) \g /dev/null
select set_config('request.jwt.claims', json_build_object('sub', :'A', 'role', 'authenticated')::text, true) \g /dev/null
insert into fiscal.brokers (id, name)
values ('a1000000-0000-0000-0000-000000000001', 'Corretora A');
insert into fiscal.accounts (id, broker_id, label)
values ('a2000000-0000-0000-0000-000000000001',
        'a1000000-0000-0000-0000-000000000001', 'conta A');
commit;

-- Corretora e conta de B
begin;
set local role authenticated;
select set_config('request.jwt.claim.sub', :'B', true) \g /dev/null
select set_config('request.jwt.claims', json_build_object('sub', :'B', 'role', 'authenticated')::text, true) \g /dev/null
insert into fiscal.brokers (id, name)
values ('b1000000-0000-0000-0000-000000000001', 'Corretora B');
insert into fiscal.accounts (id, broker_id, label)
values ('b2000000-0000-0000-0000-000000000001',
        'b1000000-0000-0000-0000-000000000001', 'conta B');
commit;

-- Helpers de conteúdo (dados ilustrativos)
create or replace function pg_temp.l(
    p_line int, p_ticker text, p_side text, p_dir text,
    p_qty numeric, p_price numeric, p_gross numeric,
    p_fees numeric default 0, p_irrf numeric default 0,
    p_mod text default 'day_trade')
returns jsonb language sql immutable as $$
  select jsonb_build_object(
    'line_number', p_line, 'ticker', p_ticker, 'side', p_side,
    'direction', p_dir, 'quantity', p_qty, 'price', p_price,
    'gross_value', p_gross, 'fees', p_fees, 'irrf', p_irrf,
    'modality', p_mod
  );
$$;

create or replace function pg_temp.c(
    p_date date, p_number text, p_broker uuid, p_account uuid,
    p_lines jsonb, p_gross numeric, p_costs numeric, p_net numeric,
    p_conf numeric default 0)
returns jsonb language sql immutable as $$
  select jsonb_build_object(
    'schema','fiscal-nota-v1',
    'header', jsonb_build_object(
      'trade_date', p_date::text, 'note_number', p_number, 'note_sheet', 1,
      'mode','day_trade_futuros', 'broker_id', p_broker::text,
      'account_id', p_account::text),
    'summary', jsonb_build_object(
      'gross_value', p_gross, 'total_costs', p_costs, 'total_net', p_net,
      'irrf', 0, 'irrf_day_trade', 0, 'total_conference', p_conf),
    'lines', p_lines
  );
$$;

\echo '== T01 criacao com duas operacoes =='
-- ===========================================================================
-- T01 criação com duas operações
-- ===========================================================================
begin;
set local role authenticated;
select set_config('request.jwt.claim.sub', :'A', true) \g /dev/null
select set_config('request.jwt.claims', json_build_object('sub', :'A', 'role', 'authenticated')::text, true) \g /dev/null
select fiscal.create_note(
  '11111111-1111-1111-1111-111111111111',
  pg_temp.c('2026-12-03','000.000',
    'a1000000-0000-0000-0000-000000000001',
    'a2000000-0000-0000-0000-000000000001',
    jsonb_build_array(
      pg_temp.l(1,'WDO F27','compra','D',1,5698.00,10.00),
      pg_temp.l(2,'WIN F27','venda','C',2,100.00,200.00)),
    184.00, 2.00, 181.24, 181.24)
) as r1 \gset
commit;
select :'r1'::jsonb as resposta_t01;
select (:'r1'::jsonb)->>'id' as v1 \gset
select (:'r1'::jsonb)->>'content_sha256' as h1 \gset

select count(*) as notes, (select count(*) from fiscal.trades) as trades from fiscal.notes;

\echo '== T02 reenvio idempotente =='
-- ===========================================================================
-- T02 reenvio idempotente (mesmo client_id e conteúdo)
-- ===========================================================================
begin;
set local role authenticated;
select set_config('request.jwt.claim.sub', :'A', true) \g /dev/null
select set_config('request.jwt.claims', json_build_object('sub', :'A', 'role', 'authenticated')::text, true) \g /dev/null
select fiscal.create_note(
  '11111111-1111-1111-1111-111111111111',
  pg_temp.c('2026-12-03','000.000',
    'a1000000-0000-0000-0000-000000000001',
    'a2000000-0000-0000-0000-000000000001',
    jsonb_build_array(
      pg_temp.l(1,'WDO F27','compra','D',1,5698.00,10.00),
      pg_temp.l(2,'WIN F27','venda','C',2,100.00,200.00)),
    184.00, 2.00, 181.24, 181.24)
) as r2 \gset
commit;
select (:'r2'::jsonb)->>'status' as status_t02,
       (:'r2'::jsonb)->>'replayed' as replayed_t02,
       ((:'r2'::jsonb)->>'id') = :'v1' as mesmo_id;
select count(*) as notes, (select count(*) from fiscal.trades) as trades from fiscal.notes;

\echo '== T03 mesmo conteudo, client_id novo =='
-- ===========================================================================
-- T03 mesmo conteúdo com client_id diferente: deduplica pelo hash
-- ===========================================================================
begin;
set local role authenticated;
select set_config('request.jwt.claim.sub', :'A', true) \g /dev/null
select set_config('request.jwt.claims', json_build_object('sub', :'A', 'role', 'authenticated')::text, true) \g /dev/null
select fiscal.create_note(
  '11111111-1111-1111-1111-111111111112',
  pg_temp.c('2026-12-03','000.000',
    'a1000000-0000-0000-0000-000000000001',
    'a2000000-0000-0000-0000-000000000001',
    jsonb_build_array(
      pg_temp.l(1,'WDO F27','compra','D',1,5698.00,10.00),
      pg_temp.l(2,'WIN F27','venda','C',2,100.00,200.00)),
    184.00, 2.00, 181.24, 181.24)
) as r3 \gset
commit;
select (:'r3'::jsonb)->>'replayed' as replayed_t03,
       ((:'r3'::jsonb)->>'id') = :'v1' as mesmo_id;
select count(*) as notes, (select count(*) from fiscal.trades) as trades from fiscal.notes;

\echo '== T04 mesmo client_id, conteudo diferente =='
-- ===========================================================================
-- T04 mesmo client_id com conteúdo diferente: conflito
-- ===========================================================================
do $$
begin
  begin
    perform fiscal.create_note(
      '11111111-1111-1111-1111-111111111111',
      pg_temp.c('2026-12-03','000.000',
        'a1000000-0000-0000-0000-000000000001',
        'a2000000-0000-0000-0000-000000000001',
        jsonb_build_array(
          pg_temp.l(1,'WDO F27','compra','D',1,5698.00,10.00),
          pg_temp.l(2,'WIN F27','venda','C',2,101.00,202.00)),
        186.00, 2.00, 183.24, 183.24));
    raise notice 'T04 FALHOU: aceitou client_id com conteúdo diferente';
  exception when others then
    raise notice 'T04 OK: conflito de client_id (%)', sqlerrm;
  end;
end $$;
select count(*) as notes, (select count(*) from fiscal.trades) as trades from fiscal.notes;

\echo '== T05 substituicao legítima v1 -> v2 =='
-- ===========================================================================
-- T05 substituição legítima: v1 permanece, v2 nasce
-- ===========================================================================
begin;
set local role authenticated;
select set_config('request.jwt.claim.sub', :'A', true) \g /dev/null
select set_config('request.jwt.claims', json_build_object('sub', :'A', 'role', 'authenticated')::text, true) \g /dev/null
select fiscal.create_note(
  '11111111-1111-1111-1111-111111111113',
  pg_temp.c('2026-12-03','000.000',
    'a1000000-0000-0000-0000-000000000001',
    'a2000000-0000-0000-0000-000000000001',
    jsonb_build_array(
      pg_temp.l(1,'WDO F27','compra','D',1,5698.00,10.00),
      pg_temp.l(2,'WIN F27','venda','C',2,101.00,202.00)),
    186.00, 2.00, 183.24, 183.24),
  :'v1')
as r4 \gset
commit;
select :'r4'::jsonb as resposta_t05;
select (:'r4'::jsonb)->>'id' as v2 \gset
create temp table ids (v1 uuid, v2 uuid);
insert into ids values (:'v1', :'v2');
grant select on ids to authenticated;
select (:'r4'::jsonb)->>'content_sha256' as h2 \gset

select version, status,
       (content->'summary'->>'total_net') as net,
       (content_sha256 = :'h1') as hash_v1_intacto
from fiscal.notes
where note_number='000.000' order by version;
select count(*) as notes, (select count(*) from fiscal.trades) as trades from fiscal.notes;

\echo '== T06 B nao ve A =='
-- ===========================================================================
-- T06 B não vê nota/operações de A
-- ===========================================================================
begin;
set local role authenticated;
select set_config('request.jwt.claim.sub', :'B', true) \g /dev/null
select set_config('request.jwt.claims', json_build_object('sub', :'B', 'role', 'authenticated')::text, true) \g /dev/null
select (select count(*) from fiscal.notes) as notes_b,
       (select count(*) from fiscal.trades) as trades_b;
rollback;

\echo '== T07 B nao substitui A =='
-- ===========================================================================
-- T07 B não substitui nota de A
-- ===========================================================================
begin;
set local role authenticated;
select set_config('request.jwt.claim.sub', :'B', true) \g /dev/null
select set_config('request.jwt.claims', json_build_object('sub', :'B', 'role', 'authenticated')::text, true) \g /dev/null
do $$
begin
  begin
    perform fiscal.create_note(
      '22222222-2222-2222-2222-222222222222',
      pg_temp.c('2026-12-03','000.000',
        'b1000000-0000-0000-0000-000000000001',
        'b2000000-0000-0000-0000-000000000001',
        jsonb_build_array(
          pg_temp.l(1,'WDO F27','compra','D',1,5698.00,10.00)),
        10.00, 0, 10.00),
      (select v2 from pg_temp.ids));
    raise notice 'T07 FALHOU: B substituiu nota de A';
  exception when others then
    raise notice 'T07 OK: B não substitui A (%)', sqlerrm;
  end;
end $$;
rollback;
select count(*) as notes, (select count(*) from fiscal.trades) as trades from fiscal.notes;

\echo '== T08 A nao substitui B =='
-- ===========================================================================
-- T08 A não substitui nota de B
-- ===========================================================================
begin;
set local role authenticated;
select set_config('request.jwt.claim.sub', :'B', true) \g /dev/null
select set_config('request.jwt.claims', json_build_object('sub', :'B', 'role', 'authenticated')::text, true) \g /dev/null
select fiscal.create_note(
  '22222222-2222-2222-2222-222222222223',
  pg_temp.c('2026-12-01','B-001',
    'b1000000-0000-0000-0000-000000000001',
    'b2000000-0000-0000-0000-000000000001',
    jsonb_build_array(pg_temp.l(1,'WDO F27','compra','D',1,5698.00,10.00)),
    10.00, 0, 10.00)
) as rb \gset
commit;
select (:'rb'::jsonb)->>'id' as bnote \gset
create temp table bids (bnote uuid);
insert into bids values (:'bnote');
grant select on bids to authenticated;

begin;
set local role authenticated;
select set_config('request.jwt.claim.sub', :'A', true) \g /dev/null
select set_config('request.jwt.claims', json_build_object('sub', :'A', 'role', 'authenticated')::text, true) \g /dev/null
do $$
begin
  begin
    perform fiscal.create_note(
      '11111111-1111-1111-1111-111111111114',
      pg_temp.c('2026-12-01','B-001',
        'a1000000-0000-0000-0000-000000000001',
        'a2000000-0000-0000-0000-000000000001',
        jsonb_build_array(pg_temp.l(1,'WDO F27','compra','D',1,5698.00,10.00)),
        10.00, 0, 10.00),
      (select bnote from pg_temp.bids));
    raise notice 'T08 FALHOU: A substituiu nota de B';
  exception when others then
    raise notice 'T08 OK: A não substitui B (%)', sqlerrm;
  end;
end $$;
rollback;
select version, status from fiscal.notes where note_number='B-001';

\echo '== T09 sem autenticacao =='
-- ===========================================================================
-- T09 sem autenticação
-- ===========================================================================
begin;
set local role authenticated;
select set_config('request.jwt.claim.sub', '', true) \g /dev/null
select set_config('request.jwt.claims', '', true) \g /dev/null
do $$
begin
  begin
    perform fiscal.create_note(
      '11111111-1111-1111-1111-111111111115',
      pg_temp.c('2026-12-02','952.000',
        'a1000000-0000-0000-0000-000000000001',
        'a2000000-0000-0000-0000-000000000001',
        jsonb_build_array(pg_temp.l(1,'WDO F27','compra','D',1,5698.00,10.00)),
        10.00, 0, 10.00));
    raise notice 'T09 FALHOU: aceitou sem autenticação';
  exception when insufficient_privilege then
    raise notice 'T09 OK: sem autenticação recusado';
  when others then
    raise notice 'T09 OK: sem autenticação recusado (%)', sqlerrm;
  end;
end $$;
rollback;

\echo '== T10 B usa catalogo de A =='
-- ===========================================================================
-- T10 B não usa corretora/conta de A
-- ===========================================================================
begin;
set local role authenticated;
select set_config('request.jwt.claim.sub', :'B', true) \g /dev/null
select set_config('request.jwt.claims', json_build_object('sub', :'B', 'role', 'authenticated')::text, true) \g /dev/null
do $$
begin
  begin
    perform fiscal.create_note(
      '22222222-2222-2222-2222-222222222224',
      pg_temp.c('2026-12-02','953.000',
        'a1000000-0000-0000-0000-000000000001',
        'a2000000-0000-0000-0000-000000000001',
        jsonb_build_array(pg_temp.l(1,'WDO F27','compra','D',1,5698.00,10.00)),
        10.00, 0, 10.00));
    raise notice 'T10 FALHOU: B usou catálogo de A';
  exception when others then
    raise notice 'T10 OK: catálogo de A recusado para B (%)', sqlerrm;
  end;
end $$;
rollback;

\echo '== T11 conta ausente =='
-- ===========================================================================
-- T11 conta ausente
-- ===========================================================================
begin;
set local role authenticated;
select set_config('request.jwt.claim.sub', :'A', true) \g /dev/null
select set_config('request.jwt.claims', json_build_object('sub', :'A', 'role', 'authenticated')::text, true) \g /dev/null
do $$
begin
  begin
    perform fiscal.create_note(
      '11111111-1111-1111-1111-111111111116',
      pg_temp.c('2026-12-02','954.000',
        'a1000000-0000-0000-0000-000000000001',
        null::uuid,
        jsonb_build_array(pg_temp.l(1,'WDO F27','compra','D',1,5698.00,10.00)),
        10.00, 0, 10.00));
    raise notice 'T11 FALHOU: aceitou conta ausente';
  exception when others then
    raise notice 'T11 OK: conta ausente recusada (%)', sqlerrm;
  end;
end $$;
rollback;

\echo '== T12 instrumento ausente / rollback =='
-- ===========================================================================
-- T12 instrumento ausente: rollback integral
-- ===========================================================================
do $$
begin
  begin
    perform fiscal.create_note(
      '11111111-1111-1111-1111-111111111117',
      pg_temp.c('2026-12-02','955.000',
        'a1000000-0000-0000-0000-000000000001',
        'a2000000-0000-0000-0000-000000000001',
        jsonb_build_array(
          pg_temp.l(1,'WDO F27','compra','D',1,5698.00,10.00),
          pg_temp.l(2,'ZZZ F99','venda','C',1,1.00,1.00)),
        17.00, 0, 17.00));
    raise notice 'T12 FALHOU: aceitou instrumento ausente';
  exception when others then
    raise notice 'T12 OK: instrumento ausente desfez a transação (%)', sqlerrm;
  end;
end $$;
select count(*) as notes, (select count(*) from fiscal.trades) as trades from fiscal.notes;
select count(*) as nota_955 from fiscal.notes where client_id='11111111-1111-1111-1111-111111111117';

\echo '== T13 PII / chave desconhecida =='
-- ===========================================================================
-- T13 chave de PII / desconhecida
-- ===========================================================================
do $$
begin
  begin
    perform fiscal.create_note(
      '11111111-1111-1111-1111-111111111118',
      pg_temp.c('2026-12-02','956.000',
        'a1000000-0000-0000-0000-000000000001',
        'a2000000-0000-0000-0000-000000000001',
        jsonb_build_array(pg_temp.l(1,'WDO F27','compra','D',1,5698.00,10.00)),
        10.00, 0, 10.00) || '{"cpf":"12345678900"}'::jsonb);
    raise notice 'T13 FALHOU: aceitou PII';
  exception when others then
    raise notice 'T13 OK: PII/estrutura recusada (%)', sqlerrm;
  end;
end $$;
select count(*) as notes, (select count(*) from fiscal.trades) as trades from fiscal.notes;

\echo '== T14 hash e auditoria =='
-- ===========================================================================
-- T14 hash e auditoria
-- ===========================================================================
select fiscal.sha256_text(pg_temp.c('2026-12-03','000.000',
    'a1000000-0000-0000-0000-000000000001',
    'a2000000-0000-0000-0000-000000000001',
    jsonb_build_array(
      pg_temp.l(1,'WDO F27','compra','D',1,5698.00,10.00),
      pg_temp.l(2,'WIN F27','venda','C',2,101.00,202.00)),
    186.00, 2.00, 183.24, 183.24)::text) as hash_calculado \gset
select (content_sha256 = :'hash_calculado') as hash_v2_confere
from fiscal.notes where note_number='000.000' and version=2;

select action, entity, changed,
       (before ? 'gross_value' or after ? 'gross_value'
        or before ? 'content' or after ? 'content') as guardou_conteudo
from fiscal.audit_log
where entity in ('notes','trades')
order by id desc limit 8;

\echo '== T15 privilegios =='
-- ===========================================================================
-- T15 privilégios da função
-- ===========================================================================
select has_function_privilege('anon', 'fiscal.create_note(uuid,jsonb,uuid)', 'EXECUTE') as anon_executa,
       has_function_privilege('authenticated', 'fiscal.create_note(uuid,jsonb,uuid)', 'EXECUTE') as auth_executa,
       (select prosecdef from pg_proc where oid='fiscal.create_note(uuid,jsonb,uuid)'::regprocedure) as security_definer;

\echo '== T16 versao ja substituida =='
-- ===========================================================================
-- T16 versão já substituída não pode ser substituída de novo
-- ===========================================================================
begin;
set local role authenticated;
select set_config('request.jwt.claim.sub', :'A', true) \g /dev/null
select set_config('request.jwt.claims', json_build_object('sub', :'A', 'role', 'authenticated')::text, true) \g /dev/null
do $$
begin
  begin
    perform fiscal.create_note(
      '11111111-1111-1111-1111-111111111119',
      pg_temp.c('2026-12-03','000.000',
        'a1000000-0000-0000-0000-000000000001',
        'a2000000-0000-0000-0000-000000000001',
        jsonb_build_array(
          pg_temp.l(1,'WDO F27','compra','D',1,5698.00,10.00)),
        10.00, 0, 10.00),
      (select v1 from pg_temp.ids));
    raise notice 'T16 FALHOU: substituiu versão já substituída';
  exception when others then
    raise notice 'T16 OK: versão substituída recusada (%)', sqlerrm;
  end;
end $$;
rollback;
select count(*) as notes, (select count(*) from fiscal.trades) as trades from fiscal.notes;

\echo '== T17 reenvio apos falha =='
-- ===========================================================================
-- T17 reenvio após falha recupera sem duplicar
-- ===========================================================================
begin;
set local role authenticated;
select set_config('request.jwt.claim.sub', :'A', true) \g /dev/null
select set_config('request.jwt.claims', json_build_object('sub', :'A', 'role', 'authenticated')::text, true) \g /dev/null
select fiscal.create_note(
  '11111111-1111-1111-1111-111111111117',
  pg_temp.c('2026-12-02','955.000',
    'a1000000-0000-0000-0000-000000000001',
    'a2000000-0000-0000-0000-000000000001',
    jsonb_build_array(
      pg_temp.l(1,'WDO F27','compra','D',1,5698.00,10.00)),
    10.00, 0, 10.00)
) as r5 \gset
commit;
select (:'r5'::jsonb)->>'status' as status_t17,
       (:'r5'::jsonb)->>'line_count' as linhas_t17;
select count(*) as notes, (select count(*) from fiscal.trades) as trades from fiscal.notes;
select count(*) as nota_955 from fiscal.notes where client_id='11111111-1111-1111-1111-111111111117';
