\set ON_ERROR_STOP on
\set A '00000000-0000-0000-0000-00000000000a'
\set B '00000000-0000-0000-0000-00000000000b'

insert into fiscal.instruments (ticker, asset_category, expiry_date)
values ('WDO F27', 'futuro_dolar', '2027-01-04')
returning id as instrumento \gset

begin;
set local role authenticated;
select set_config('request.jwt.claim.sub', :'A', true) \g /dev/null
select set_config('request.jwt.claims', json_build_object('sub', :'A', 'role', 'authenticated')::text, true) \g /dev/null
insert into fiscal.brokers (id, name) values ('b0000000-0000-0000-0000-000000000001', 'Clear') returning id as broker \gset
insert into fiscal.accounts (id, broker_id, label) values ('c0000000-0000-0000-0000-000000000001', :'broker', 'principal') returning id as conta \gset
commit;

begin;
set local role authenticated;
select set_config('request.jwt.claim.sub', :'A', true) \g /dev/null
select set_config('request.jwt.claims', json_build_object('sub', :'A', 'role', 'authenticated')::text, true) \g /dev/null
insert into fiscal.notes
  (id, client_id, broker_id, account_id, mode, note_number, note_sheet, trade_date,
   gross_value, total_costs, total_net, irrf, irrf_day_trade, total_conference, content)
values (
  'd0000000-0000-0000-0000-000000000001',
  '11111111-1111-1111-1111-111111111111', :'broker', :'conta',
  'day_trade_futuros', '000.000', 1, '2026-12-03',
  -10.00, 2.00, -10.00, 0, 0, 5.00,
  jsonb_build_object(
    'schema', 'fiscal-nota-v1',
    'header', jsonb_build_object('trade_date','2026-12-03','note_number','000.000',
      'note_sheet',1,'mode','day_trade_futuros','broker_id', :'broker', 'account_id', :'conta'),
    'summary', jsonb_build_object('gross_value',-10.00,'total_costs',2.00,
      'total_net',-10.00,'irrf',0,'irrf_day_trade',0,'total_conference',5.00),
    'lines', jsonb_build_array(jsonb_build_object(
      'line_number',1,'ticker','WDO F27','side','compra','quantity',1,
      'price',5698.00,'gross_value',10.00,'direction','D','fees',0,
      'irrf',0,'modality','day_trade'))
  )
)
returning id as nota \gset
insert into fiscal.trades
  (account_id, instrument_id, trade_date, executed_at, side, quantity, price,
   gross_value, fees, irrf, modality, note_id, line_number, direction)
values (:'conta', :'instrumento', '2026-12-03', '2026-12-03 10:00-03',
   'compra', 1, 5698.00, 10.00, 0, 0, 'day_trade', :'nota', 1, 'D');
commit;

select id, version, status, content_sha256, octet_length(content::text) as bytes from fiscal.notes;
select count(*) as trades from fiscal.trades where note_id = :'nota';
