\set ON_ERROR_STOP on
\set A '00000000-0000-0000-0000-00000000000a'
\set B '00000000-0000-0000-0000-00000000000b'
select set_config('request.jwt.claim.sub', :'A', false) \g /dev/null
select set_config('request.jwt.claims', json_build_object('sub', :'A', 'role', 'authenticated')::text, false) \g /dev/null

select id as v1, content_sha256 as h1 from fiscal.notes where note_number='000.000' and version=1 \gset
select id as broker from fiscal.brokers where name='Clear' \gset
select id as conta from fiscal.accounts where label='principal' \gset
select id as instr from fiscal.instruments where ticker='WDO F27' \gset

create or replace function pg_temp.mk_content(
    p_date date, p_number text, p_sheet int, p_broker uuid, p_conta uuid,
    p_net numeric, p_gross numeric default -10.00, p_costs numeric default 2.00,
    p_extra jsonb default '{}'::jsonb)
returns jsonb language sql immutable as $$
  select jsonb_build_object(
    'schema','fiscal-nota-v1',
    'header', jsonb_build_object('trade_date', p_date::text, 'note_number', p_number,
      'note_sheet', p_sheet, 'mode','day_trade_futuros',
      'broker_id', p_broker::text, 'account_id', p_conta::text),
    'summary', jsonb_build_object('gross_value', p_gross, 'total_costs', p_costs,
      'total_net', p_net, 'irrf', 0, 'irrf_day_trade', 0, 'total_conference', 5.00),
    'lines', jsonb_build_array(jsonb_build_object(
      'line_number',1,'ticker','WDO F27','side','compra','quantity',1,
      'price',5698.00,'gross_value',10.00,'direction','D','fees',0,
      'irrf',0,'modality','day_trade'))
  ) || p_extra;
$$;

-- T15 substituição por nova versão (como usuário autenticado)
begin;
set local role authenticated;
select set_config('request.jwt.claim.sub', :'A', true) \g /dev/null
select set_config('request.jwt.claims', json_build_object('sub', :'A', 'role', 'authenticated')::text, true) \g /dev/null
insert into fiscal.notes
  (client_id, broker_id, account_id, mode, note_number, note_sheet, trade_date,
   gross_value, total_costs, total_net, irrf, irrf_day_trade, total_conference,
   content, supersedes_id, version)
values ('99999999-9999-9999-9999-999999999999', :'broker', :'conta',
   'day_trade_futuros', '000.000', 1, '2026-12-03',
   -10.00, 2.00, -20.00, 0, 0, 5.00,
   pg_temp.mk_content('2026-12-03','000.000',1,:'broker',:'conta', -20.00),
   :'v1', 2)
returning id as v2 \gset
insert into fiscal.trades
  (account_id, instrument_id, trade_date, executed_at, side, quantity, price,
   gross_value, fees, irrf, modality, note_id, line_number, direction)
values (:'conta', :'instr', '2026-12-03', '2026-12-03 10:00-03',
   'compra', 1, 5698.00, 10.00, 0, 0, 'day_trade', :'v2', 1, 'D');
commit;

select version, status, (content_sha256 <> :'h1') as hash_mudou
from fiscal.notes where note_number='000.000' order by version;
select status as status_v1, version as versao_v1, (content->'summary'->>'total_net') as net_v1
from fiscal.notes where id = :'v1';

-- T16 v2 com versão errada
do $$
begin
  begin
    insert into fiscal.notes
      (owner_id, client_id, broker_id, account_id, mode, note_number, note_sheet,
       trade_date, gross_value, total_costs, total_net, irrf, irrf_day_trade,
       total_conference, content, content_sha256, supersedes_id, version)
    values ('00000000-0000-0000-0000-00000000000a',
       'aaaaaaaa-0000-0000-0000-000000000001',
       (select id from fiscal.brokers where name='Clear'),
       (select id from fiscal.accounts where label='principal'),
       'day_trade_futuros','000.000',1,'2026-12-03',-10.00,2.00,-21.00,0,0,5.00,
       pg_temp.mk_content('2026-12-03','000.000',1,
          (select id from fiscal.brokers where name='Clear'),
          (select id from fiscal.accounts where label='principal'), -21.00),
       repeat('0',64),
       (select id from fiscal.notes where note_number='000.000' and version=2), 4);
    raise notice 'T16 FALHOU: aceitou versão fora de sequência';
  exception when others then
    raise notice 'T16 OK: versão fora de sequência recusada (%)', sqlerrm;
  end;
end $$;

-- T17 correção sem alterar conteúdo
do $$
begin
  begin
    insert into fiscal.notes
      (owner_id, client_id, broker_id, account_id, mode, note_number, note_sheet,
       trade_date, gross_value, total_costs, total_net, irrf, irrf_day_trade,
       total_conference, content, content_sha256, supersedes_id, version)
    values ('00000000-0000-0000-0000-00000000000a',
       'aaaaaaaa-0000-0000-0000-000000000002',
       (select id from fiscal.brokers where name='Clear'),
       (select id from fiscal.accounts where label='principal'),
       'day_trade_futuros','000.000',1,'2026-12-03',-10.00,2.00,-20.00,0,0,5.00,
       (select content from fiscal.notes where note_number='000.000' and version=2),
       repeat('0',64),
       (select id from fiscal.notes where note_number='000.000' and version=2), 3);
    raise notice 'T17 FALHOU: aceitou correção idêntica';
  exception when unique_violation then
    raise notice 'T17 OK: correção idêntica recusada (unique)';
  when others then
    raise notice 'T17 OK: correção idêntica recusada (%)', sqlerrm;
  end;
end $$;

-- T18 substituir versão já substituída
do $$
begin
  begin
    insert into fiscal.notes
      (owner_id, client_id, broker_id, account_id, mode, note_number, note_sheet,
       trade_date, gross_value, total_costs, total_net, irrf, irrf_day_trade,
       total_conference, content, content_sha256, supersedes_id, version)
    values ('00000000-0000-0000-0000-00000000000a',
       'aaaaaaaa-0000-0000-0000-000000000003',
       (select id from fiscal.brokers where name='Clear'),
       (select id from fiscal.accounts where label='principal'),
       'day_trade_futuros','000.000',1,'2026-12-03',-10.00,2.00,-22.00,0,0,5.00,
       pg_temp.mk_content('2026-12-03','000.000',1,
          (select id from fiscal.brokers where name='Clear'),
          (select id from fiscal.accounts where label='principal'), -22.00),
       repeat('0',64),
       (select id from fiscal.notes where note_number='000.000' and version=1), 2);
    raise notice 'T18 FALHOU: aceitou substituir versão já substituída';
  exception when others then
    raise notice 'T18 OK: versão já substituída recusada (%)', sqlerrm;
  end;
end $$;

-- T19 usuário B não enxerga nota de A
begin;
set local role authenticated;
select set_config('request.jwt.claim.sub', :'B', true) \g /dev/null
select set_config('request.jwt.claims', json_build_object('sub', :'B', 'role', 'authenticated')::text, true) \g /dev/null
select count(*) as notas_de_a_visiveis_para_b from fiscal.notes where owner_id = :'A';
rollback;

-- T20 usuário B não insere nota com dono A
begin;
set local role authenticated;
select set_config('request.jwt.claim.sub', :'B', true) \g /dev/null
select set_config('request.jwt.claims', json_build_object('sub', :'B', 'role', 'authenticated')::text, true) \g /dev/null
do $$
begin
  begin
    insert into fiscal.notes
      (owner_id, client_id, broker_id, account_id, mode, note_number, note_sheet,
       trade_date, gross_value, total_costs, total_net, irrf, irrf_day_trade,
       total_conference, content, content_sha256)
    values ('00000000-0000-0000-0000-00000000000a',
       'bbbbbbbb-0000-0000-0000-000000000001',
       'b0000000-0000-0000-0000-000000000001',
       'c0000000-0000-0000-0000-000000000001',
       'day_trade_futuros','123.456',1,'2026-12-03',-10.00,2.00,-15.00,0,0,5.00,
       pg_temp.mk_content('2026-12-03','123.456',1,
          'b0000000-0000-0000-0000-000000000001',
          'c0000000-0000-0000-0000-000000000001', -15.00),
       repeat('0',64));
    raise notice 'T20 FALHOU: B inseriu nota com dono A';
  exception when insufficient_privilege then
    raise notice 'T20 OK: escrita de B com dono A recusada';
  when others then
    raise notice 'T20 OK: escrita de B recusada (%)', sqlerrm;
  end;
end $$;
rollback;

-- T21 cliente autenticado não atualiza nem apaga nota
begin;
set local role authenticated;
select set_config('request.jwt.claim.sub', :'A', true) \g /dev/null
select set_config('request.jwt.claims', json_build_object('sub', :'A', 'role', 'authenticated')::text, true) \g /dev/null
do $$
begin
  begin
    update fiscal.notes set status = 'substituida' where note_number='000.000';
    raise notice 'T21a FALHOU: cliente atualizou nota';
  exception when insufficient_privilege then
    raise notice 'T21a OK: UPDATE direto recusado';
  end;
  begin
    delete from fiscal.notes where note_number='000.000';
    raise notice 'T21b FALHOU: cliente apagou nota';
  exception when insufficient_privilege then
    raise notice 'T21b OK: DELETE direto recusado';
  end;
end $$;
rollback;

-- T22 anon sem acesso
begin;
set local role anon;
do $$
begin
  begin
    perform count(*) from fiscal.notes;
    raise notice 'T22 FALHOU: anon leu notas';
  exception when insufficient_privilege then
    raise notice 'T22 OK: anon recusado';
  end;
end $$;
rollback;

-- T23 auditoria da substituição: só id/status, sem conteúdo
select entity, action, changed,
       (before ? 'gross_value' or after ? 'gross_value'
        or before ? 'content' or after ? 'content') as guardou_conteudo
from fiscal.audit_log
where entity = 'notes'
order by id desc limit 3;

-- T24 linha extra fora do conteúdo da nota
do $$
begin
  begin
    insert into fiscal.trades
      (owner_id, account_id, instrument_id, trade_date, executed_at, side, quantity,
       price, gross_value, fees, irrf, modality, note_id, line_number, direction)
    values ('00000000-0000-0000-0000-00000000000a',
       'c0000000-0000-0000-0000-000000000001',
       (select id from fiscal.instruments where ticker='WDO F27'),
       '2026-12-03','2026-12-03 11:00-03','compra',1,5698.00,10.00,0,0,
       'day_trade', (select id from fiscal.notes where note_number='000.000' and version=2), 2, 'D');
    raise notice 'T24 FALHOU: aceitou linha fora do conteúdo';
  exception when others then
    raise notice 'T24 OK: linha fora do conteúdo recusada (%)', sqlerrm;
  end;
end $$;

-- T25 linha com preço divergente do conteúdo
do $$
begin
  begin
    insert into fiscal.trades
      (owner_id, account_id, instrument_id, trade_date, executed_at, side, quantity,
       price, gross_value, fees, irrf, modality, note_id, line_number, direction)
    values ('00000000-0000-0000-0000-00000000000a',
       'c0000000-0000-0000-0000-000000000001',
       (select id from fiscal.instruments where ticker='WDO F27'),
       '2026-12-03','2026-12-03 11:00-03','compra',1,1.00,10.00,0,0,
       'day_trade', (select id from fiscal.notes where note_number='000.000' and version=2), 1, 'D');
    raise notice 'T25 FALHOU: aceitou preço divergente';
  exception when others then
    raise notice 'T25 OK: preço divergente recusado (%)', sqlerrm;
  end;
end $$;

-- T26 vínculo retroativo de trade antigo com nota
do $$
declare v_trade uuid;
begin
  begin
    insert into fiscal.trades
      (owner_id, account_id, instrument_id, trade_date, executed_at, side, quantity,
       price, gross_value, fees, irrf, modality)
    values ('00000000-0000-0000-0000-00000000000a',
       'c0000000-0000-0000-0000-000000000001',
       (select id from fiscal.instruments where ticker='WDO F27'),
       '2026-12-03','2026-12-03 09:00-03','compra',1,5698.00,10.00,0,0,'day_trade')
    returning id into v_trade;
    update fiscal.trades
    set note_id = (select id from fiscal.notes where note_number='000.000' and version=2),
        line_number = 1, direction = 'D'
    where id = v_trade;
    raise notice 'T26 FALHOU: aceitou vínculo retroativo';
  exception when others then
    raise notice 'T26 OK: vínculo retroativo recusado (%)', sqlerrm;
  end;
end $$;
