-- Testes locais da Migration 10 (A2.46) - endurecimento de integridade.
-- Requer PostgreSQL local descartavel com migrations 01-10 aplicadas.
-- Executa em transacao e termina com ROLLBACK; nao toca Supabase remoto.

\set ON_ERROR_STOP on
\set A '00000000-0000-0000-0000-00000000000a'
\set B '00000000-0000-0000-0000-00000000000b'

begin;

-- ===========================================================================
-- Fixtures
-- ===========================================================================
insert into fiscal.brokers (id, owner_id, name) values
    ('a1000000-0000-0000-0000-000000000001', :'A', 'Corretora A'),
    ('b1000000-0000-0000-0000-000000000001', :'B', 'Corretora B')
on conflict do nothing;
insert into fiscal.accounts (id, owner_id, broker_id, label) values
    ('a2000000-0000-0000-0000-000000000001', :'A', 'a1000000-0000-0000-0000-000000000001', 'conta A'),
    ('a2000000-0000-0000-0000-000000000002', :'A', 'a1000000-0000-0000-0000-000000000001', 'conta A2'),
    ('b2000000-0000-0000-0000-000000000001', :'B', 'b1000000-0000-0000-0000-000000000001', 'conta B')
on conflict do nothing;
insert into fiscal.instruments (ticker, asset_category) values
    ('PETR4', 'acao')
on conflict do nothing;

insert into fiscal.documents (id, owner_id, kind, original_filename, storage_path, sha256, byte_size, mime_type) values
    ('f1000000-0000-0000-0000-000000000001', :'A', 'nota_corretagem', 'a.pdf',
     :'A' || '/f1000000-0000-0000-0000-000000000001/a.pdf', repeat('c',64), 1000, 'application/pdf'),
    ('f1000000-0000-0000-0000-000000000002', :'A', 'nota_corretagem', 'b.pdf',
     :'A' || '/f1000000-0000-0000-0000-000000000002/b.pdf', repeat('d',64), 1000, 'application/pdf')
on conflict do nothing;
insert into fiscal.document_imports (id, owner_id, document_id, parser, parser_version, status, rows_read, rows_accepted, rows_rejected, finished_at, config_hash, attempt_number) values
    ('f2000000-0000-0000-0000-000000000001', :'A', 'f1000000-0000-0000-0000-000000000001', 'avista', '1', 'concluida', 1, 1, 0, now(), repeat('e',64), 1),
    ('f2000000-0000-0000-0000-000000000002', :'A', 'f1000000-0000-0000-0000-000000000002', 'avista', '1', 'concluida', 1, 1, 0, now(), repeat('f',64), 1)
on conflict do nothing;
insert into fiscal.import_rows (id, owner_id, import_id, row_number, raw, normalized, status, row_kind) values
    ('f3000000-0000-0000-0000-000000000001', :'A', 'f2000000-0000-0000-0000-000000000001', 1, '{"n":1}', '{"n":1}', 'aceita', 'custo'),
    ('f3000000-0000-0000-0000-000000000002', :'A', 'f2000000-0000-0000-0000-000000000002', 1, '{"n":2}', '{"n":2}', 'aceita', 'custo'),
    ('f3000000-0000-0000-0000-000000000003', :'A', 'f2000000-0000-0000-0000-000000000001', 2, '{"n":3}', '{"n":3}', 'pendente', 'custo')
on conflict do nothing;

create or replace function pg_temp.check(p_cond boolean, p_msg text)
returns void language plpgsql as $$
begin
    if p_cond is not true then
        raise exception 'FALHOU: %', p_msg using errcode = 'P0998';
    end if;
    raise notice 'OK: %', p_msg;
end;
$$;

create or replace function pg_temp.expect_error(p_msg text, p_sql text)
returns void language plpgsql as $$
begin
    begin
        execute p_sql;
        raise exception 'FALHOU: % nao falhou', p_msg;
    exception when others then
        if sqlerrm like 'FALHOU:%' then raise; end if;
        raise notice 'OK: % (%): %', p_msg, sqlstate, sqlerrm;
    end;
end;
$$;

create or replace function pg_temp.expect_deferred(p_msg text, p_sql text)
returns void language plpgsql as $$
begin
    begin
        execute p_sql;
        execute 'set constraints all immediate';
        raise exception 'FALHOU: % nao falhou', p_msg;
    exception when others then
        if sqlerrm like 'FALHOU:%' then raise; end if;
        raise notice 'OK: % (%): %', p_msg, sqlstate, sqlerrm;
    end;
end;
$$;

create or replace function pg_temp.v3c(
    p_number text, p_client uuid, p_line_client uuid, p_line_lineage uuid,
    p_tax text default 'nao_classificado',
    p_time text default 'nao_informada', p_exec text default null,
    p_section text default 'ausente', p_gross numeric default 100.00,
    p_costs numeric default 0.00, p_net numeric default 100.00,
    p_conf numeric default null, p_group text default null,
    p_source text default 'manual', p_import uuid default null,
    p_lot text default null, p_mod_orig text default null
) returns jsonb language sql immutable as $$
    select jsonb_build_object(
        'schema','fiscal-nota-v3',
        'header', jsonb_build_object(
            'account_id','a2000000-0000-0000-0000-000000000001',
            'account_label','conta A',
            'broker_id','a1000000-0000-0000-0000-000000000001',
            'irrf_section_status',p_section,
            'market','a_vista','mode','acoes_a_vista',
            'note_lineage_id',null,'note_number',p_number,'note_sheet',1,
            'source',p_source,'source_import_id',p_import,
            'trade_date','2026-12-10'),
        'summary', jsonb_build_object(
            'gross_value',p_gross,'total_conference',p_conf,
            'total_costs',p_costs,'total_net',p_net,
            'total_purchases',0.00,'total_sales',p_gross),
        'lines', jsonb_build_array(jsonb_build_object(
            'client_line_id',p_line_client::text,'direction','C',
            'executed_at',p_exec,'execution_time_status',p_time,
            'gross_value',p_gross,'line_lineage_id',p_line_lineage::text,
            'line_number',1,'lot_type',p_lot,'market','a_vista',
            'modality_original',p_mod_orig,'operational_strategy','swing_trade',
            'position_group_key',p_group,'price',p_gross,'quantity',1,
            'side','venda','supersedes_line_id',null,
            'tax_modality',p_tax,'ticker','PETR4'))
    );
$$;

select set_config('request.jwt.claim.sub', :'A', true);
select set_config('request.jwt.claims', json_build_object('sub', :'A', 'role', 'authenticated')::text, true);
set local role authenticated;

-- ===========================================================================
-- T01 Estrutura, diagnostico e imutabilidade de import_rows
-- ===========================================================================
select pg_temp.check(to_regclass('fiscal.notes_identity_conflicts') is not null,
    'T01 view de conflitos existe');
select pg_temp.check((select count(*) = 0 from fiscal.notes_identity_conflicts),
    'T01 view de conflitos vazia');
select pg_temp.check(
    (select count(*) = 1 from information_schema.columns
      where table_schema='fiscal' and table_name='notes' and column_name='components_sha256'),
    'T01 components_sha256 existe');
select pg_temp.expect_error('T01 update de raw em import_row aceita',
    $sql$update fiscal.import_rows set raw='{"alterado":true}' where id='f3000000-0000-0000-0000-000000000001'$sql$);
select pg_temp.expect_error('T01 delete de import_row aceita',
    $sql$delete from fiscal.import_rows where id='f3000000-0000-0000-0000-000000000001'$sql$);
select pg_temp.check(
    (select status = 'pendente' from fiscal.import_rows where id='f3000000-0000-0000-0000-000000000003'),
    'T01 linha pendente preservada');

-- ===========================================================================
-- T02 Allowlists auxiliares
-- ===========================================================================
select pg_temp.expect_error('T02 chave desconhecida em p_costs',
    $sql$select fiscal.v3_validate_collections(
        '[{"x":1}]'::jsonb,'[]','[]','[]','[]','[]','[]')$sql$);
select pg_temp.expect_error('T02 chave desconhecida em p_irrf',
    $sql$select fiscal.v3_validate_collections(
        '[]','[{"x":1}]'::jsonb,'[]','[]','[]','[]','[]')$sql$);
select pg_temp.expect_error('T02 chave desconhecida em p_irrf_groups',
    $sql$select fiscal.v3_validate_collections(
        '[]','[]','[{"x":1}]'::jsonb,'[]','[]','[]','[]')$sql$);
select pg_temp.expect_error('T02 chave desconhecida em p_documents',
    $sql$select fiscal.v3_validate_collections(
        '[]','[]','[]','[{"x":1}]'::jsonb,'[]','[]','[]')$sql$);
select pg_temp.expect_error('T02 chave desconhecida em p_position_groups',
    $sql$select fiscal.v3_validate_collections(
        '[]','[]','[]','[]','[{"x":1}]'::jsonb,'[]','[]')$sql$);
select pg_temp.expect_error('T02 chave desconhecida em p_custody_transfers',
    $sql$select fiscal.v3_validate_collections(
        '[]','[]','[]','[]','[]','[{"x":1}]'::jsonb,'[]')$sql$);
select pg_temp.expect_error('T02 chave desconhecida em p_allocations',
    $sql$select fiscal.v3_validate_collections(
        '[]','[]','[]','[]','[]','[]','[{"x":1}]'::jsonb)$sql$);

-- ===========================================================================
-- T03 Limites
-- ===========================================================================
select pg_temp.expect_error('T03 p_costs acima do limite',
    $sql$select fiscal.v3_validate_collections(
        (select jsonb_agg('{}'::jsonb) from generate_series(1,2001)),
        '[]','[]','[]','[]','[]','[]')$sql$);

-- ===========================================================================
-- T04 Precisao monetaria e reconciliacao
-- ===========================================================================
select pg_temp.expect_error('T04 tres casas no summary',
    format('select fiscal.create_note_v3(%L::uuid,%L::jsonb)',
      '10000000-0000-0000-0000-000000000001',
      pg_temp.v3c('T04-MONEY','c1000000-0000-0000-0000-000000000001',
        'd1000000-0000-0000-0000-000000000001','e1000000-0000-0000-0000-000000000001',
        'nao_classificado','nao_informada',null,'ausente',100.005,0,100.005)));
select pg_temp.expect_error('T04 quantidade x preco divergente',
    format('select fiscal.create_note_v3(%L::uuid,%L::jsonb)',
      '10000000-0000-0000-0000-000000000002',
      jsonb_set(
        pg_temp.v3c('T04-QTY','c1000000-0000-0000-0000-000000000002',
          'd1000000-0000-0000-0000-000000000002','e1000000-0000-0000-0000-000000000002'),
        '{lines,0,price}','101')));
select pg_temp.expect_error('T04 total_sales divergente',
    format('select fiscal.create_note_v3(%L::uuid,%L::jsonb)',
      '10000000-0000-0000-0000-000000000003',
      jsonb_set(
        jsonb_set(
          pg_temp.v3c('T04-TOTAL','c1000000-0000-0000-0000-000000000003',
            'd1000000-0000-0000-0000-000000000003','e1000000-0000-0000-0000-000000000003'),
          '{summary,gross_value}','99'),
        '{summary,total_sales}','99')));

-- ===========================================================================
-- T05 IRRF: identidade, estados e secao
-- ===========================================================================
select fiscal.create_note_v3(
  '11000000-0000-0000-0000-000000000001',
  pg_temp.v3c('T05-IRRF','c1100000-0000-0000-0000-000000000001',
    'd1100000-0000-0000-0000-000000000001','e1100000-0000-0000-0000-000000000001',
    'comum','nao_informada',null,'presente',100,0,100),
  '[]'::jsonb,
  '[{"source_kind":"resumo","source_item_key":"i1","tax_modality":"comum","read_status":"identificado","document_value_cents":20,"net_treatment":"indeterminado"}]'::jsonb
) as n5 \gset
select fiscal.create_note_v3(
  '11000000-0000-0000-0000-000000000002',
  pg_temp.v3c('T05-OTHER','c1100000-0000-0000-0000-000000000002',
    'd1100000-0000-0000-0000-000000000002','e1100000-0000-0000-0000-000000000002')
) as n5b \gset
select id as irrf5 from fiscal.note_irrf where note_id=(:'n5'::jsonb->>'id')::uuid \gset
select pg_temp.expect_error('T05 mover IRRF para outra nota',
  format('update fiscal.note_irrf set note_id=%L where id=%L',
    (:'n5b'::jsonb->>'id'), :'irrf5'));
select pg_temp.expect_error('T05 identificado sem valor documental',
  format('insert into fiscal.note_irrf (owner_id,note_id,tax_modality,source_kind,read_status,net_treatment) values (%L,%L,''comum'',''resumo'',''identificado'',''indeterminado'')',
    :'A', (:'n5'::jsonb->>'id')));
select pg_temp.expect_error('T05 presente_sem_valor com valor',
  format('insert into fiscal.note_irrf (owner_id,note_id,tax_modality,source_kind,read_status,document_value_cents,net_treatment) values (%L,%L,''comum'',''resumo'',''presente_sem_valor'',20,''indeterminado'')',
    :'A', (:'n5'::jsonb->>'id')));

-- ===========================================================================
-- T06 current_review_id deve ser do mesmo item
-- ===========================================================================
select fiscal.create_note_v3(
  '12000000-0000-0000-0000-000000000001',
  pg_temp.v3c('T06-COSTS','c1200000-0000-0000-0000-000000000001',
    'd1200000-0000-0000-0000-000000000001','e1200000-0000-0000-0000-000000000001'),
  '[{"item_key":"a","item_kind":"folha","original_label":"A","read_status":"ausente","financial_reconciliation_treatment":"pendente","tax_cost_treatment":"pendente_validacao"},{"item_key":"b","item_kind":"folha","original_label":"B","read_status":"ausente","financial_reconciliation_treatment":"pendente","tax_cost_treatment":"pendente_validacao"}]'::jsonb
) as n6 \gset
select i.id as item6a, i.current_review_id as rev6a from fiscal.note_cost_items i
 where i.note_id=(:'n6'::jsonb->>'id')::uuid and i.item_key='a' \gset
select i.id as item6b from fiscal.note_cost_items i
 where i.note_id=(:'n6'::jsonb->>'id')::uuid and i.item_key='b' \gset
select pg_temp.expect_error('T06 review de outro item',
  format('update fiscal.note_cost_items set current_review_id=%L where id=%L',
    (select current_review_id from fiscal.note_cost_items where id=:'item6b'),
    :'item6a'));

-- ===========================================================================
-- T07 Transferencia: custo da perna igual ao cabecalho
-- ===========================================================================
select fiscal.create_note_v3(
  '13000000-0000-0000-0000-000000000001',
  pg_temp.v3c('T07-TRANSFER','c1300000-0000-0000-0000-000000000001',
    'd1300000-0000-0000-0000-000000000001','e1300000-0000-0000-0000-000000000001',
    'comum','nao_informada',null,'ausente',100,0,100,null,'g7','manual',null,'padrao','comum'),
  '[{"item_key":"fee","item_kind":"folha","original_label":"Fee","read_status":"identificado","financial_reconciliation_treatment":"incluir","tax_cost_treatment":"pendente_validacao","amount_cents":100,"direction":"D"}]'::jsonb,
  '[]'::jsonb,'[]'::jsonb,'[]'::jsonb,
  '[{"group_key":"g7","ticker":"PETR4","lot_type":"padrao","operational_strategy":"swing_trade","status":"rascunho"}]'::jsonb,
  '[{"from_account_id":"a2000000-0000-0000-0000-000000000001","to_account_id":"a2000000-0000-0000-0000-000000000002","ticker":"PETR4","quantity":1,"transferred_cost_basis_cents":10000,"cost_status":"identificado","transfer_fee_item_key":"fee","effective_date":"2026-12-10","status":"confirmada","reason":"T07"}]'::jsonb
) as n7 \gset
select id as tr7 from fiscal.custody_transfers where reason='T07' \gset
select pg_temp.expect_deferred('T07 custo da perna divergente',
  format('update fiscal.position_adjustments set cost_delta = case when leg_role=''saida'' then -500 else 500 end where transfer_id=%L',
    :'tr7'));

-- ===========================================================================
-- T08 Subtotal nao pode ser incluir
-- ===========================================================================
select pg_temp.expect_error('T08 subtotal incluir',
  format('insert into fiscal.note_cost_items (owner_id,note_id,item_key,item_kind,original_label,read_status,financial_reconciliation_treatment,tax_cost_treatment,amount_cents,direction) values (%L,%L,''sub'',''subtotal'',''Sub'',''identificado'',''incluir'',''pendente_validacao'',100,''D'')',
    :'A', (:'n6'::jsonb->>'id')));

-- ===========================================================================
-- T09 Linhagem de nota raiz
-- ===========================================================================
select fiscal.create_note_v3(
  '14000000-0000-0000-0000-000000000001',
  pg_temp.v3c('T09-LIN','c1400000-0000-0000-0000-000000000001',
    'd1400000-0000-0000-0000-000000000001','e1400000-0000-0000-0000-000000000001')
) as n9 \gset
select (:'n9'::jsonb->>'note_lineage_id') as lin9 \gset
select pg_temp.expect_error('T09 nota raiz reutiliza linhagem',
  format('select fiscal.create_note_v3(%L::uuid,%L::jsonb)',
    '14000000-0000-0000-0000-000000000002',
    jsonb_set(pg_temp.v3c('T09-LIN2','c1400000-0000-0000-0000-000000000002',
      'd1400000-0000-0000-0000-000000000002','e1400000-0000-0000-0000-000000000002'),
      '{header,note_lineage_id}', to_jsonb(:'lin9'::text))));

-- ===========================================================================
-- T10 Referencias documentais
-- ===========================================================================
select fiscal.create_note_v3(
  '15000000-0000-0000-0000-000000000001',
  pg_temp.v3c('T10-DOC','c1500000-0000-0000-0000-000000000001',
    'd1500000-0000-0000-0000-000000000001','e1500000-0000-0000-0000-000000000001',
    'nao_classificado','nao_informada',null,'ausente',100,0,100,null,null,
    'pdf_import','f2000000-0000-0000-0000-000000000001'),
  '[{"item_key":"ok","item_kind":"folha","original_label":"Ok","read_status":"ausente","financial_reconciliation_treatment":"pendente","tax_cost_treatment":"pendente_validacao","import_row_id":"f3000000-0000-0000-0000-000000000001"}]'::jsonb
) as n10 \gset
select pg_temp.check(
  (select count(*)=1 from fiscal.note_cost_items where note_id=(:'n10'::jsonb->>'id')::uuid),
  'T10 import_row do mesmo documento aceito');
set constraints all immediate;
select pg_temp.expect_deferred('T10 import_row de outro documento',
  format('insert into fiscal.note_cost_items (owner_id,note_id,item_key,item_kind,original_label,read_status,financial_reconciliation_treatment,tax_cost_treatment,import_row_id) values (%L,%L,''bad'',''folha'',''Bad'',''ausente'',''pendente'',''pendente_validacao'',''f3000000-0000-0000-0000-000000000002'')',
    :'A', (:'n10'::jsonb->>'id')));
set constraints all deferred;

select pg_temp.expect_deferred('T10 evidencia nao vinculada',
  format('select fiscal.create_note_v3(%L::uuid,%L::jsonb,%L::jsonb,%L::jsonb)',
    '15000000-0000-0000-0000-000000000002',
    pg_temp.v3c('T10-EVID','c1500000-0000-0000-0000-000000000002',
      'd1500000-0000-0000-0000-000000000002','e1500000-0000-0000-0000-000000000002',
      'comum','nao_informada',null,'presente',100,0,100)::text,
    '[]'::text,
    jsonb_build_array(jsonb_build_object(
      'source_kind','resumo','source_item_key','ev1','tax_modality','comum',
      'read_status','identificado','document_value_cents',20,
      'net_treatment','indeterminado',
      'evidence_document_id','f1000000-0000-0000-0000-000000000002'))::text));
set constraints all deferred;

-- ===========================================================================
-- T11 Componentes e replay
-- ===========================================================================
select fiscal.create_note_v3(
  '16000000-0000-0000-0000-000000000001',
  pg_temp.v3c('T11-COMP','c1600000-0000-0000-0000-000000000001',
    'd1600000-0000-0000-0000-000000000001','e1600000-0000-0000-0000-000000000001'),
  '[{"item_key":"c1","item_kind":"folha","original_label":"C1","read_status":"ausente","financial_reconciliation_treatment":"pendente","tax_cost_treatment":"pendente_validacao"}]'::jsonb
) as c11 \gset
select pg_temp.check((:'c11'::jsonb->>'status')='created','T11 primeiro envio criado');
select pg_temp.check(
  (select components_sha256 is not null from fiscal.notes where id=(:'c11'::jsonb->>'id')::uuid),
  'T11 components_sha256 persistido');
select fiscal.create_note_v3(
  '16000000-0000-0000-0000-000000000001',
  pg_temp.v3c('T11-COMP','c1600000-0000-0000-0000-000000000001',
    'd1600000-0000-0000-0000-000000000001','e1600000-0000-0000-0000-000000000001'),
  '[{"item_key":"c1","item_kind":"folha","original_label":"C1","read_status":"ausente","financial_reconciliation_treatment":"pendente","tax_cost_treatment":"pendente_validacao"}]'::jsonb
) as c11r \gset
select pg_temp.check((:'c11r'::jsonb->>'status')='replayed','T11 replay identico');
select pg_temp.expect_error('T11 componentes divergentes',
  format('select fiscal.create_note_v3(%L::uuid,%L::jsonb,%L::jsonb)',
    '16000000-0000-0000-0000-000000000001',
    pg_temp.v3c('T11-COMP','c1600000-0000-0000-0000-000000000001',
      'd1600000-0000-0000-0000-000000000001','e1600000-0000-0000-0000-000000000001'),
    '[{"item_key":"c2","item_kind":"folha","original_label":"C2","read_status":"ausente","financial_reconciliation_treatment":"pendente","tax_cost_treatment":"pendente_validacao"}]'::jsonb));

-- ===========================================================================
-- T12 RLS estrutural das tabelas novas
-- ===========================================================================
select pg_temp.check(
  (select bool_and(c.relrowsecurity) from pg_class c
   join pg_namespace n on n.oid=c.relnamespace
   where n.nspname='fiscal' and c.relname in
     ('note_cost_items','note_cost_item_reviews','note_cost_allocations',
      'note_irrf','note_irrf_groups','note_documents','position_groups',
      'custody_transfers')),
  'T12 RLS nas tabelas novas');
select pg_temp.check(
  (select count(*)=0 from pg_policies
   where schemaname='fiscal' and 'anon'=any(roles)),
  'T12 sem policy anon');

\echo '== FIM DOS TESTES 10 =='
select pg_temp.check(true, 'todos os testes 10 executados');
rollback;
