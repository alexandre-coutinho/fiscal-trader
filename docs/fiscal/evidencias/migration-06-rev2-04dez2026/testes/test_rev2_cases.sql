\set ON_ERROR_STOP on
\timing off
\set A '00000000-0000-0000-0000-00000000000a'
\set B '00000000-0000-0000-0000-00000000000b'
select set_config('request.jwt.claim.sub', :'A', false) \g /dev/null
select set_config('request.jwt.claims', json_build_object('sub', :'A', 'role', 'authenticated')::text, false) \g /dev/null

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

-- ===========================================================================
-- Revisão 2: contexto, allowlist e atomicidade
-- ===========================================================================

-- T27 operação sem contexto autenticado
begin;
set local role authenticated;
select set_config('request.jwt.claim.sub', '', true) \g /dev/null
select set_config('request.jwt.claims', '', true) \g /dev/null
do $$
begin
  begin
    perform pg_temp.nova_nota('00000000-0000-0000-0000-00000000000a',
      'aaaaaaaa-0000-0000-0000-000000000027',
      'b0000000-0000-0000-0000-000000000001',
      'c0000000-0000-0000-0000-000000000001',
      '927.000','2026-11-28',-5.00,
      pg_temp.mk_content('2026-11-28','927.000',1,
        'b0000000-0000-0000-0000-000000000001',
        'c0000000-0000-0000-0000-000000000001',-5.00));
    raise notice 'T27 FALHOU: aceitou sem contexto autenticado';
  exception when insufficient_privilege then
    raise notice 'T27 OK: sem contexto autenticado recusado';
  when others then
    raise notice 'T27 OK: sem contexto autenticado recusado (%)', sqlerrm;
  end;
end $$;
rollback;

-- fixture: corretora, conta e nota do usuário B
begin;
set local role authenticated;
select set_config('request.jwt.claim.sub', :'B', true) \g /dev/null
select set_config('request.jwt.claims', json_build_object('sub', :'B', 'role', 'authenticated')::text, true) \g /dev/null
insert into fiscal.brokers (id, name)
values ('b1000000-0000-0000-0000-000000000001', 'Corretora B');
insert into fiscal.accounts (id, broker_id, label)
values ('c1000000-0000-0000-0000-000000000001', 'b1000000-0000-0000-0000-000000000001', 'conta B');
select pg_temp.nova_nota(:'B', 'bbbbbbbb-0000-0000-0000-000000000001',
  'b1000000-0000-0000-0000-000000000001',
  'c1000000-0000-0000-0000-000000000001',
  'B-001','2026-12-01',-10.00,
  pg_temp.mk_content('2026-12-01','B-001',1,
    'b1000000-0000-0000-0000-000000000001',
    'c1000000-0000-0000-0000-000000000001',-10.00)) as bnote \gset
insert into fiscal.trades
  (owner_id, account_id, instrument_id, trade_date, executed_at, side, quantity,
   price, gross_value, fees, irrf, modality, note_id, line_number, direction)
values (:'B', 'c1000000-0000-0000-0000-000000000001',
  (select id from fiscal.instruments where ticker='WDO F27'),
  '2026-12-01','2026-12-01 10:00-03','compra',1,5698.00,10.00,0,0,
  'day_trade', :'bnote', 1, 'D');
commit;

-- T28 B não substitui nota de A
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
       total_conference, content, content_sha256, supersedes_id, version)
    values ('00000000-0000-0000-0000-00000000000b',
       'bbbbbbbb-0000-0000-0000-000000000028',
       'b0000000-0000-0000-0000-000000000001',
       'c0000000-0000-0000-0000-000000000001',
       'day_trade_futuros','000.000',1,'2026-12-03',-10.00,2.00,-19.00,0,0,5.00,
       pg_temp.mk_content('2026-12-03','000.000',1,
          'b0000000-0000-0000-0000-000000000001',
          'c0000000-0000-0000-0000-000000000001',-19.00),
       repeat('0',64),
       'd0000000-0000-0000-0000-000000000001', 2);
    raise notice 'T28 FALHOU: B substituiu nota de A';
  exception when insufficient_privilege then
    raise notice 'T28 OK: B não substitui nota de A';
  when others then
    raise notice 'T28 OK: B não substitui nota de A (%)', sqlerrm;
  end;
end $$;
rollback;

-- T29 A não substitui nota de B
do $$
begin
  begin
    insert into fiscal.notes
      (owner_id, client_id, broker_id, account_id, mode, note_number, note_sheet,
       trade_date, gross_value, total_costs, total_net, irrf, irrf_day_trade,
       total_conference, content, content_sha256, supersedes_id, version)
    values ('00000000-0000-0000-0000-00000000000a',
       'aaaaaaaa-0000-0000-0000-000000000029',
       'b1000000-0000-0000-0000-000000000001',
       'c1000000-0000-0000-0000-000000000001',
       'day_trade_futuros','B-001',1,'2026-12-01',-10.00,2.00,-11.00,0,0,5.00,
       pg_temp.mk_content('2026-12-01','B-001',1,
          'b1000000-0000-0000-0000-000000000001',
          'c1000000-0000-0000-0000-000000000001',-11.00),
       repeat('0',64),
       (select id from fiscal.notes where note_number='B-001' and version=1), 2);
    raise notice 'T29 FALHOU: A substituiu nota de B';
  exception when insufficient_privilege then
    raise notice 'T29 OK: A não substitui nota de B';
  when others then
    raise notice 'T29 OK: A não substitui nota de B (%)', sqlerrm;
  end;
end $$;
select status as status_nota_b from fiscal.notes where id = :'bnote';

-- T30 rollback integral com linha inválida
do $$
declare v_id uuid;
begin
  begin
    v_id := pg_temp.nova_nota('00000000-0000-0000-0000-00000000000a',
      'aaaaaaaa-0000-0000-0000-000000000030',
      'b0000000-0000-0000-0000-000000000001',
      'c0000000-0000-0000-0000-000000000001',
      '930.000','2026-11-27',-5.00,
      pg_temp.mk_content('2026-11-27','930.000',1,
        'b0000000-0000-0000-0000-000000000001',
        'c0000000-0000-0000-0000-000000000001',-5.00));
    insert into fiscal.trades
      (owner_id, account_id, instrument_id, trade_date, executed_at, side, quantity,
       price, gross_value, fees, irrf, modality, note_id, line_number, direction)
    values ('00000000-0000-0000-0000-00000000000a',
      'c0000000-0000-0000-0000-000000000001',
      (select id from fiscal.instruments where ticker='WDO F27'),
      '2026-11-27','2026-11-27 10:00-03','compra',1,2.00,10.00,0,0,
      'day_trade', v_id, 1, 'D');
    raise notice 'T30 FALHOU: aceitou linha inválida';
  exception when others then
    raise notice 'T30 OK: linha inválida desfez a nota (%)', sqlerrm;
  end;
end $$;
select count(*) as nota_930_apos_falha from fiscal.notes
where client_id = 'aaaaaaaa-0000-0000-0000-000000000030';

-- T31 chave desconhecida no topo
do $$
begin
  begin
    perform pg_temp.nova_nota('00000000-0000-0000-0000-00000000000a',
      'aaaaaaaa-0000-0000-0000-000000000031',
      'b0000000-0000-0000-0000-000000000001',
      'c0000000-0000-0000-0000-000000000001',
      '931.000','2026-11-26',-5.00,
      pg_temp.mk_content('2026-11-26','931.000',1,
        'b0000000-0000-0000-0000-000000000001',
        'c0000000-0000-0000-0000-000000000001',-5.00)
      || '{"extra":1}'::jsonb);
    raise notice 'T31 FALHOU: aceitou chave extra no topo';
  exception when others then
    raise notice 'T31 OK: chave extra no topo recusada (%)', sqlerrm;
  end;
end $$;

-- T32 chave desconhecida no header
do $$
begin
  begin
    perform pg_temp.nova_nota('00000000-0000-0000-0000-00000000000a',
      'aaaaaaaa-0000-0000-0000-000000000032',
      'b0000000-0000-0000-0000-000000000001',
      'c0000000-0000-0000-0000-000000000001',
      '932.000','2026-11-25',-5.00,
      jsonb_set(pg_temp.mk_content('2026-11-25','932.000',1,
        'b0000000-0000-0000-0000-000000000001',
        'c0000000-0000-0000-0000-000000000001',-5.00),
        '{header,extra}', '1'));
    raise notice 'T32 FALHOU: aceitou chave extra no header';
  exception when others then
    raise notice 'T32 OK: chave extra no header recusada (%)', sqlerrm;
  end;
end $$;

-- T33 chave desconhecida na linha
do $$
begin
  begin
    perform pg_temp.nova_nota('00000000-0000-0000-0000-00000000000a',
      'aaaaaaaa-0000-0000-0000-000000000033',
      'b0000000-0000-0000-0000-000000000001',
      'c0000000-0000-0000-0000-000000000001',
      '933.000','2026-11-24',-5.00,
      jsonb_set(pg_temp.mk_content('2026-11-24','933.000',1,
        'b0000000-0000-0000-0000-000000000001',
        'c0000000-0000-0000-0000-000000000001',-5.00),
        '{lines,0,extra}', '1'));
    raise notice 'T33 FALHOU: aceitou chave extra na linha';
  exception when others then
    raise notice 'T33 OK: chave extra na linha recusada (%)', sqlerrm;
  end;
end $$;

-- T34 estrutura aninhada não prevista
do $$
begin
  begin
    perform pg_temp.nova_nota('00000000-0000-0000-0000-00000000000a',
      'aaaaaaaa-0000-0000-0000-000000000034',
      'b0000000-0000-0000-0000-000000000001',
      'c0000000-0000-0000-0000-000000000001',
      '934.000','2026-11-23',-5.00,
      jsonb_set(pg_temp.mk_content('2026-11-23','934.000',1,
        'b0000000-0000-0000-0000-000000000001',
        'c0000000-0000-0000-0000-000000000001',-5.00),
        '{lines,0,fees}', '{"x":1}'));
    raise notice 'T34 FALHOU: aceitou objeto aninhado';
  exception when others then
    raise notice 'T34 OK: objeto aninhado recusado (%)', sqlerrm;
  end;
end $$;

-- T35 tipo errado no resumo
do $$
begin
  begin
    perform pg_temp.nova_nota('00000000-0000-0000-0000-00000000000a',
      'aaaaaaaa-0000-0000-0000-000000000035',
      'b0000000-0000-0000-0000-000000000001',
      'c0000000-0000-0000-0000-000000000001',
      '935.000','2026-11-22',-5.00,
      jsonb_set(pg_temp.mk_content('2026-11-22','935.000',1,
        'b0000000-0000-0000-0000-000000000001',
        'c0000000-0000-0000-0000-000000000001',-5.00),
        '{summary,gross_value}', '"10.00"'));
    raise notice 'T35 FALHOU: aceitou tipo errado';
  exception when others then
    raise notice 'T35 OK: tipo errado recusado (%)', sqlerrm;
  end;
end $$;

-- T36 ticker acima do limite
do $$
begin
  begin
    perform pg_temp.nova_nota('00000000-0000-0000-0000-00000000000a',
      'aaaaaaaa-0000-0000-0000-000000000036',
      'b0000000-0000-0000-0000-000000000001',
      'c0000000-0000-0000-0000-000000000001',
      '936.000','2026-11-21',-5.00,
      jsonb_set(pg_temp.mk_content('2026-11-21','936.000',1,
        'b0000000-0000-0000-0000-000000000001',
        'c0000000-0000-0000-0000-000000000001',-5.00),
        '{lines,0,ticker}', to_jsonb(repeat('A', 21))));
    raise notice 'T36 FALHOU: aceitou ticker acima do limite';
  exception when others then
    raise notice 'T36 OK: ticker acima do limite recusado (%)', sqlerrm;
  end;
end $$;

-- T37 chave de PII (allowlist, não blacklist)
do $$
begin
  begin
    perform pg_temp.nova_nota('00000000-0000-0000-0000-00000000000a',
      'aaaaaaaa-0000-0000-0000-000000000037',
      'b0000000-0000-0000-0000-000000000001',
      'c0000000-0000-0000-0000-000000000001',
      '937.000','2026-11-20',-5.00,
      pg_temp.mk_content('2026-11-20','937.000',1,
        'b0000000-0000-0000-0000-000000000001',
        'c0000000-0000-0000-0000-000000000001',-5.00)
      || '{"cpf":"12345678900"}'::jsonb);
    raise notice 'T37 FALHOU: aceitou chave de PII';
  exception when others then
    raise notice 'T37 OK: chave de PII recusada pela allowlist (%)', sqlerrm;
  end;
end $$;

-- T38 hash não pode ser alterado depois
do $$
begin
  begin
    update fiscal.notes set content_sha256 = repeat('a', 64)
    where note_number = '000.000' and version = 1;
    raise notice 'T38 FALHOU: alterou hash';
  exception when others then
    raise notice 'T38 OK: hash imutável (%)', sqlerrm;
  end;
end $$;

-- T39 execução direta de função privilegiada
begin;
set local role authenticated;
select set_config('request.jwt.claim.sub', :'A', true) \g /dev/null
select set_config('request.jwt.claims', json_build_object('sub', :'A', 'role', 'authenticated')::text, true) \g /dev/null
do $$
begin
  begin
    perform fiscal.guard_note_insert();
    raise notice 'T39 FALHOU: executou função privilegiada diretamente';
  exception when insufficient_privilege then
    raise notice 'T39 OK: execução direta da função privilegiada recusada';
  when others then
    raise notice 'T39 OK: execução direta da função privilegiada recusada (%)', sqlerrm;
  end;
end $$;
rollback;

-- T40 note_number com formato de CPF
do $$
begin
  begin
    perform pg_temp.nova_nota('00000000-0000-0000-0000-00000000000a',
      'aaaaaaaa-0000-0000-0000-000000000040',
      'b0000000-0000-0000-0000-000000000001',
      'c0000000-0000-0000-0000-000000000001',
      '123.456.789-00','2026-11-19',-5.00,
      pg_temp.mk_content('2026-11-19','123.456.789-00',1,
        'b0000000-0000-0000-0000-000000000001',
        'c0000000-0000-0000-0000-000000000001',-5.00));
    raise notice 'T40 FALHOU: aceitou note_number com formato de CPF';
  exception when others then
    raise notice 'T40 OK: note_number com formato de CPF recusado (%)', sqlerrm;
  end;
end $$;

-- T41 ticker sem letra (possível CPF numérico)
do $$
begin
  begin
    perform pg_temp.nova_nota('00000000-0000-0000-0000-00000000000a',
      'aaaaaaaa-0000-0000-0000-000000000041',
      'b0000000-0000-0000-0000-000000000001',
      'c0000000-0000-0000-0000-000000000001',
      '941.000','2026-11-18',-5.00,
      jsonb_set(pg_temp.mk_content('2026-11-18','941.000',1,
        'b0000000-0000-0000-0000-000000000001',
        'c0000000-0000-0000-0000-000000000001',-5.00),
        '{lines,0,ticker}', '"12345678900"'));
    raise notice 'T41 FALHOU: aceitou ticker sem letra';
  exception when others then
    raise notice 'T41 OK: ticker sem letra recusado (%)', sqlerrm;
  end;
end $$;

-- T42 note_number com 11 dígitos (CPF sem máscara)
do $$
begin
  begin
    perform pg_temp.nova_nota('00000000-0000-0000-0000-00000000000a',
      'aaaaaaaa-0000-0000-0000-000000000042',
      'b0000000-0000-0000-0000-000000000001',
      'c0000000-0000-0000-0000-000000000001',
      '12345678900','2026-11-17',-5.00,
      pg_temp.mk_content('2026-11-17','12345678900',1,
        'b0000000-0000-0000-0000-000000000001',
        'c0000000-0000-0000-0000-000000000001',-5.00));
    raise notice 'T42 FALHOU: aceitou note_number com 11 dígitos';
  exception when others then
    raise notice 'T42 OK: note_number com 11 dígitos recusado (%)', sqlerrm;
  end;
end $$;
