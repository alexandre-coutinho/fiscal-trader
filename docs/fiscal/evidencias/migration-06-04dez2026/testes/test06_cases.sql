\set ON_ERROR_STOP on
\timing off
\set A '00000000-0000-0000-0000-00000000000a'
\set B '00000000-0000-0000-0000-00000000000b'

select id as v1, content_sha256 as h1 from fiscal.notes where note_number = '000.000' and version = 1 \gset
select id as broker from fiscal.brokers where name = 'Clear' \gset
select id as conta from fiscal.accounts where label = 'principal' \gset
select id as instr from fiscal.instruments where ticker = 'WDO F27' \gset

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

create or replace function pg_temp.nova_nota(
    p_owner uuid, p_client uuid, p_broker uuid, p_conta uuid, p_number text,
    p_date date, p_net numeric, p_content jsonb, p_hash text default null,
    p_supersedes uuid default null, p_version int default 1)
returns uuid language plpgsql as $$
declare v_id uuid;
begin
  insert into fiscal.notes
    (owner_id, client_id, broker_id, account_id, mode, note_number, note_sheet,
     trade_date, gross_value, total_costs, total_net, irrf, irrf_day_trade,
     total_conference, content, content_sha256, supersedes_id, version)
  values (p_owner, p_client, p_broker, p_conta, 'day_trade_futuros', p_number, 1,
     p_date, -10.00, 2.00, p_net, 0, 0, 5.00, p_content,
     coalesce(p_hash, repeat('0', 64)), p_supersedes, p_version)
  returning id into v_id;
  return v_id;
end $$;

create or replace function pg_temp.linha(p_owner uuid, p_conta uuid, p_instr uuid, p_nota uuid)
returns void language sql as $$
  insert into fiscal.trades
    (owner_id, account_id, instrument_id, trade_date, executed_at, side, quantity,
     price, gross_value, fees, irrf, modality, note_id, line_number, direction)
  values (p_owner, p_conta, p_instr, '2026-12-03', '2026-12-03 10:00-03',
     'compra', 1, 5698.00, 10.00, 0, 0, 'day_trade', p_nota, 1, 'D');
$$;

-- T01 duplicidade de client_id
do $$
begin
  begin
    perform pg_temp.nova_nota('00000000-0000-0000-0000-00000000000a',
      '11111111-1111-1111-1111-111111111111',
      (select id from fiscal.brokers where name='Clear'),
      (select id from fiscal.accounts where label='principal'),
      '000.000', '2026-12-03', -10.00,
      pg_temp.mk_content('2026-12-03','000.000',1,
        (select id from fiscal.brokers where name='Clear'),
        (select id from fiscal.accounts where label='principal'), -10.00));
    raise notice 'T01 FALHOU: aceitou client_id repetido';
  exception when unique_violation then
    raise notice 'T01 OK: client_id repetido recusado';
  end;
end $$;

-- T02 mesmo conteúdo, client_id diferente
do $$
begin
  begin
    perform pg_temp.nova_nota('00000000-0000-0000-0000-00000000000a',
      '22222222-2222-2222-2222-222222222222',
      (select id from fiscal.brokers where name='Clear'),
      (select id from fiscal.accounts where label='principal'),
      '000.000', '2026-12-03', -10.00,
      (select content from fiscal.notes where id = (
        select id from fiscal.notes where note_number='000.000' and version=1)));
    raise notice 'T02 FALHOU: aceitou conteúdo idêntico';
  exception when unique_violation then
    raise notice 'T02 OK: conteúdo idêntico recusado';
  end;
end $$;

-- T03 mesma identidade (corretora+data+número+folha), conteúdo diferente
do $$
begin
  begin
    perform pg_temp.nova_nota('00000000-0000-0000-0000-00000000000a',
      '33333333-3333-3333-3333-333333333333',
      (select id from fiscal.brokers where name='Clear'),
      (select id from fiscal.accounts where label='principal'),
      '000.000', '2026-12-03', -19.00,
      pg_temp.mk_content('2026-12-03','000.000',1,
        (select id from fiscal.brokers where name='Clear'),
        (select id from fiscal.accounts where label='principal'), -19.00));
    raise notice 'T03 FALHOU: aceitou nota duplicada';
  exception when unique_violation then
    raise notice 'T03 OK: nota duplicada recusada';
  end;
end $$;

-- T04 hash enviado pelo cliente é ignorado
do $$
declare v_id uuid; v_hash text;
begin
  v_id := pg_temp.nova_nota('00000000-0000-0000-0000-00000000000a',
    '44444444-4444-4444-4444-444444444444',
    (select id from fiscal.brokers where name='Clear'),
    (select id from fiscal.accounts where label='principal'),
    '950.000', '2026-12-02', -5.00,
    pg_temp.mk_content('2026-12-02','950.000',1,
      (select id from fiscal.brokers where name='Clear'),
      (select id from fiscal.accounts where label='principal'), -5.00),
    repeat('f',64));
  insert into fiscal.trades
    (owner_id, account_id, instrument_id, trade_date, executed_at, side, quantity,
     price, gross_value, fees, irrf, modality, note_id, line_number, direction)
  values ('00000000-0000-0000-0000-00000000000a',
    (select id from fiscal.accounts where label='principal'),
    (select id from fiscal.instruments where ticker='WDO F27'),
    '2026-12-02','2026-12-02 10:00-03','compra',1,5698.00,10.00,0,0,
    'day_trade', v_id, 1, 'D');
  select content_sha256 into v_hash from fiscal.notes where id = v_id;
  if v_hash = repeat('f',64) or length(v_hash) <> 64 then
    raise notice 'T04 FALHOU: hash do cliente foi aceito';
  else
    raise notice 'T04 OK: hash recalculado pelo banco';
  end if;
  raise exception 'rollback proposital' using errcode = 'P0001';
exception when others then
  if sqlerrm <> 'rollback proposital' then raise; end if;
end $$;

-- T05 hash determinístico independente da ordem das chaves
do $$
declare a text; b text;
begin
  a := fiscal.sha256_text('{"a":1,"b":2}'::jsonb::text);
  b := fiscal.sha256_text('{"b":2,"a":1}'::jsonb::text);
  if a = b and length(a) = 64 then raise notice 'T05 OK: hash canônico';
  else raise notice 'T05 FALHOU: hashes diferentes'; end if;
end $$;

-- T06 chave de dado pessoal no conteúdo
do $$
begin
  begin
    perform pg_temp.nova_nota('00000000-0000-0000-0000-00000000000a',
      '55555555-5555-5555-5555-555555555555',
      (select id from fiscal.brokers where name='Clear'),
      (select id from fiscal.accounts where label='principal'),
      '949.000', '2026-12-01', -5.00,
      pg_temp.mk_content('2026-12-01','949.000',1,
        (select id from fiscal.brokers where name='Clear'),
        (select id from fiscal.accounts where label='principal'), -5.00,
        -10.00, 2.00, '{"extra":{"cpf":"12345678900"}}'::jsonb));
    raise notice 'T06 FALHOU: aceitou chave de dado pessoal';
  exception when others then
    raise notice 'T06 OK: chave de dado pessoal recusada (%)', sqlerrm;
  end;
end $$;

-- T07 data do pregão futura
do $$
begin
  begin
    perform pg_temp.nova_nota('00000000-0000-0000-0000-00000000000a',
      '66666666-6666-6666-6666-666666666666',
      (select id from fiscal.brokers where name='Clear'),
      (select id from fiscal.accounts where label='principal'),
      '948.000', '2099-01-01', -5.00,
      pg_temp.mk_content('2099-01-01','948.000',1,
        (select id from fiscal.brokers where name='Clear'),
        (select id from fiscal.accounts where label='principal'), -5.00));
    raise notice 'T07 FALHOU: aceitou data futura';
  exception when others then
    raise notice 'T07 OK: data futura recusada (%)', sqlerrm;
  end;
end $$;

-- T08 resumo do conteúdo divergente das colunas
do $$
begin
  begin
    perform pg_temp.nova_nota('00000000-0000-0000-0000-00000000000a',
      '77777777-7777-7777-7777-777777777777',
      (select id from fiscal.brokers where name='Clear'),
      (select id from fiscal.accounts where label='principal'),
      '947.000', '2026-11-30', -99.00,
      pg_temp.mk_content('2026-11-30','947.000',1,
        (select id from fiscal.brokers where name='Clear'),
        (select id from fiscal.accounts where label='principal'), -5.00));
    raise notice 'T08 FALHOU: aceitou resumo divergente';
  exception when others then
    raise notice 'T08 OK: resumo divergente recusado (%)', sqlerrm;
  end;
end $$;

-- T09 nota sem linhas em trades (constraint trigger adiado)
do $$
declare v_id uuid;
begin
  begin
    v_id := pg_temp.nova_nota('00000000-0000-0000-0000-00000000000a',
      '88888888-8888-8888-8888-888888888888',
      (select id from fiscal.brokers where name='Clear'),
      (select id from fiscal.accounts where label='principal'),
      '946.000', '2026-11-29', -5.00,
      pg_temp.mk_content('2026-11-29','946.000',1,
        (select id from fiscal.brokers where name='Clear'),
        (select id from fiscal.accounts where label='principal'), -5.00));
    set constraints all immediate;
    raise notice 'T09 FALHOU: aceitou nota sem linhas';
  exception when others then
    raise notice 'T09 OK: nota sem linhas recusada (%)', sqlerrm;
  end;
end $$;

-- T10 atualização de conteúdo bloqueada
do $$
begin
  begin
    update fiscal.notes set total_net = 0 where id = (
      select id from fiscal.notes where note_number='000.000' and version=1);
    raise notice 'T10 FALHOU: aceitou alteração de conteúdo';
  exception when others then
    raise notice 'T10 OK: alteração de conteúdo recusada (%)', sqlerrm;
  end;
end $$;

-- T11 exclusão bloqueada
do $$
begin
  begin
    delete from fiscal.notes where id = (
      select id from fiscal.notes where note_number='000.000' and version=1);
    raise notice 'T11 FALHOU: aceitou exclusão';
  exception when others then
    raise notice 'T11 OK: exclusão recusada (%)', sqlerrm;
  end;
end $$;

-- T12 linha de nota imutável
do $$
begin
  begin
    update fiscal.trades set price = 1.00 where note_id = (
      select id from fiscal.notes where note_number='000.000' and version=1);
    raise notice 'T12 FALHOU: aceitou alterar linha de nota';
  exception when others then
    raise notice 'T12 OK: linha de nota imutável (%)', sqlerrm;
  end;
end $$;

-- T13 direção incoerente com o lado
do $$
begin
  begin
    insert into fiscal.trades
      (owner_id, account_id, instrument_id, trade_date, executed_at, side, quantity,
       price, gross_value, fees, irrf, modality, note_id, line_number, direction)
    values ('00000000-0000-0000-0000-00000000000a',
      (select id from fiscal.accounts where label='principal'),
      (select id from fiscal.instruments where ticker='WDO F27'),
      '2026-12-03','2026-12-03 10:00-03','compra',1,10.00,10.00,0,0,
      'day_trade', (select id from fiscal.notes where note_number='000.000' and version=1), 2, 'C');
    raise notice 'T13 FALHOU: aceitou direção incoerente';
  exception when check_violation or raise_exception then
    raise notice 'T13 OK: direção incoerente recusada';
  end;
end $$;

-- T14 auditoria sem conteúdo fiscal
do $$
declare v_before text; v_after text; v_changed text[];
begin
  select before::text, after::text, changed into v_before, v_after, v_changed
  from fiscal.audit_log where entity = 'notes'
  order by id desc limit 1;
  if (v_before like '%gross_value%' or v_after like '%gross_value%'
      or v_before like '%content%' or v_after like '%content%') then
    raise notice 'T14 FALHOU: auditoria guardou conteúdo fiscal';
  else
    raise notice 'T14 OK: auditoria redigida (changed=%)', v_changed;
  end if;
end $$;
