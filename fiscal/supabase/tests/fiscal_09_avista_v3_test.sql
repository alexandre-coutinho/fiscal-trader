-- Testes locais da Migration 09 (A2.44) - contrato v1.2 e RPC v3.
-- Requer PostgreSQL local descartavel com as migrations 01-09 aplicadas.
--
-- Execucao (owner/superuser do banco local, por causa das fixtures):
--   psql -v ON_ERROR_STOP=1 -f fiscal/supabase/tests/fiscal_09_avista_v3_test.sql
--
-- O script inteiro roda em uma transacao e termina com ROLLBACK. Nao toca
-- o Supabase remoto, nao aplica migration e nao altera arquivos.
--
-- Cobertura:
--   T01 estrutura: colunas, RLS e view de elegibilidade.
--   T02 RPC v2 preservada.
--   T03 RPC v3 basica, tax_modality e tempo nao informado.
--   T04 allowlist v3, conta obrigatoria e conta divergente em trade.
--   T05 sinais D/C, total_conference independente e hora extraida.
--   T06 IRRF: secao versus ocorrencias e agrupamento.
--   T07 custos e rateios por finalidade.
--   T08 linhagem de nota/linha na correcao.
--   T09 documentos/importacoes, grupos e transferencia de custodia.
--   T10 isolamento por proprietario e RLS das tabelas novas.

\set ON_ERROR_STOP on
\set A '00000000-0000-0000-0000-00000000000a'
\set B '00000000-0000-0000-0000-00000000000b'

begin;

-- ===========================================================================
-- Fixtures (executadas como owner/superuser; o teste depois assume authenticated)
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
    ('PETR4', 'acao'),
    ('VALE3', 'acao')
on conflict do nothing;

insert into fiscal.documents (
    id, owner_id, kind, original_filename, storage_path, sha256,
    byte_size, mime_type
) values (
    'e1000000-0000-0000-0000-000000000001', :'A', 'nota_corretagem',
    'nota.pdf', :'A' || '/e1000000-0000-0000-0000-000000000001/nota.pdf',
    repeat('a', 64), 1000, 'application/pdf'
) on conflict do nothing;

insert into fiscal.document_imports (
    id, owner_id, document_id, parser, parser_version, status,
    rows_read, rows_accepted, rows_rejected, finished_at, config_hash,
    attempt_number
) values (
    'e2000000-0000-0000-0000-000000000001', :'A',
    'e1000000-0000-0000-0000-000000000001', 'avista', '1', 'concluida',
    1, 1, 0, now(), repeat('b', 64), 1
) on conflict do nothing;

-- ===========================================================================
-- Helpers de teste (pg_temp; nao persistem)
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

create or replace function pg_temp.expect_error(p_msg text, p_sql text)
returns void
language plpgsql
as $$
begin
    begin
        execute p_sql;
        raise exception 'FALHOU: % nao falhou', p_msg;
    exception when others then
        if sqlerrm like 'FALHOU:%' then
            raise;
        end if;
        raise notice 'OK: % (%): %', p_msg, sqlstate, sqlerrm;
    end;
end;
$$;

create or replace function pg_temp.expect_deferred_error(p_msg text, p_sql text)
returns void
language plpgsql
as $$
begin
    begin
        execute p_sql;
        execute 'set constraints all immediate';
        raise exception 'FALHOU: % nao falhou', p_msg;
    exception when others then
        if sqlerrm like 'FALHOU:%' then
            raise;
        end if;
        raise notice 'OK: % (%): %', p_msg, sqlstate, sqlerrm;
    end;
end;
$$;

create or replace function pg_temp.v3c(
    p_number text,
    p_client uuid,
    p_line_client uuid,
    p_line_lineage uuid,
    p_tax text default 'nao_classificado',
    p_time_status text default 'nao_informada',
    p_exec text default null,
    p_section text default 'ausente',
    p_gross numeric default 100.00,
    p_costs numeric default 0.00,
    p_net numeric default 100.00,
    p_conf numeric default null,
    p_group_key text default null,
    p_source text default 'manual',
    p_import uuid default null,
    p_side text default 'venda',
    p_dir text default 'C',
    p_purchases numeric default 0.00,
    p_sales numeric default 100.00,
    p_lot text default null,
    p_strategy text default 'swing_trade',
    p_mod_original text default null
)
returns jsonb
language sql
immutable
as $$
    select jsonb_build_object(
        'schema', 'fiscal-nota-v3',
        'header', jsonb_build_object(
            'account_id', 'a2000000-0000-0000-0000-000000000001',
            'account_label', 'conta A',
            'broker_id', 'a1000000-0000-0000-0000-000000000001',
            'irrf_section_status', p_section,
            'market', 'a_vista',
            'mode', 'acoes_a_vista',
            'note_lineage_id', null,
            'note_number', p_number,
            'note_sheet', 1,
            'source', p_source,
            'source_import_id', p_import,
            'trade_date', '2026-12-10'
        ),
        'summary', jsonb_build_object(
            'gross_value', p_gross,
            'total_conference', p_conf,
            'total_costs', p_costs,
            'total_net', p_net,
            'total_purchases', p_purchases,
            'total_sales', p_sales
        ),
        'lines', jsonb_build_array(jsonb_build_object(
            'client_line_id', p_line_client::text,
            'direction', p_dir,
            'executed_at', p_exec,
            'execution_time_status', p_time_status,
            'gross_value', p_gross,
            'line_lineage_id', p_line_lineage::text,
            'line_number', 1,
            'lot_type', p_lot,
            'market', 'a_vista',
            'modality_original', p_mod_original,
            'operational_strategy', p_strategy,
            'position_group_key', p_group_key,
            'price', p_gross,
            'quantity', 1,
            'side', p_side,
            'supersedes_line_id', null,
            'tax_modality', p_tax,
            'ticker', 'PETR4'
        ))
    );
$$;

create or replace function pg_temp.note_direct(
    p_client uuid,
    p_number text,
    p_content jsonb,
    p_account uuid
)
returns uuid
language plpgsql
as $$
declare
    v_id uuid;
begin
    insert into fiscal.notes (
        owner_id, client_id, note_lineage_id, broker_id, account_id,
        account_label_snapshot, mode, note_number, note_sheet, trade_date,
        source, status, version, gross_value, total_purchases, total_sales,
        total_costs, total_net, total_conference, irrf, irrf_day_trade,
        irrf_section_status, content, content_sha256
    ) values (
        auth.uid(), p_client, null,
        'a1000000-0000-0000-0000-000000000001', p_account,
        'conta A', 'acoes_a_vista', p_number, 1, '2026-12-10',
        'manual', 'lancada', 1, 100.00, 0.00, 100.00,
        0.00, 100.00, null, 0.00, 0.00,
        'ausente', p_content, repeat('0', 64)
    ) returning id into v_id;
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
-- T01 Estrutura, colunas e RLS.
-- ===========================================================================
\echo '== T01 Estrutura, colunas e RLS =='
select pg_temp.check(to_regclass('fiscal.position_groups') is not null, 'T01 position_groups existe');
select pg_temp.check(to_regclass('fiscal.note_cost_items') is not null, 'T01 note_cost_items existe');
select pg_temp.check(to_regclass('fiscal.note_irrf') is not null, 'T01 note_irrf existe');
select pg_temp.check(to_regclass('fiscal.note_documents') is not null, 'T01 note_documents existe');
select pg_temp.check(to_regclass('fiscal.custody_transfers') is not null, 'T01 custody_transfers existe');
select pg_temp.check(
    (select is_nullable = 'YES'
       from information_schema.columns
      where table_schema = 'fiscal' and table_name = 'trades' and column_name = 'modality'),
    'T01 trades.modality aceita NULL'
);
select pg_temp.check(
    (select is_nullable = 'YES'
       from information_schema.columns
      where table_schema = 'fiscal' and table_name = 'trades' and column_name = 'executed_at'),
    'T01 trades.executed_at aceita NULL'
);
select pg_temp.check(
    (select count(*) = 1
       from pg_indexes
      where schemaname = 'fiscal' and indexname = 'notes_identity_uq'
        and indexdef like '%account_id%'),
    'T01 notes_identity_uq inclui account_id'
);
select pg_temp.check(
    (select bool_and(c.relrowsecurity)
       from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'fiscal'
        and c.relname in ('position_groups','note_cost_items','note_cost_item_reviews',
                          'note_cost_allocations','note_irrf','note_irrf_groups',
                          'note_documents','custody_transfers')),
    'T01 RLS habilitada nas tabelas novas'
);
select pg_temp.check(
    (select count(*) = 0 from pg_policies
      where schemaname = 'fiscal' and 'anon' = any (roles)),
    'T01 nenhuma politica para anon'
);

-- ===========================================================================
-- T02 RPC v2 preservada.
-- ===========================================================================
\echo '== T02 RPC v2 preservada =='
select fiscal.create_note(
    '02000000-0000-0000-0000-000000000001',
    jsonb_build_object(
        'schema', 'fiscal-nota-v2',
        'header', jsonb_build_object(
            'account_id', 'a2000000-0000-0000-0000-000000000001',
            'broker_id', 'a1000000-0000-0000-0000-000000000001',
            'mode', 'acoes_a_vista', 'note_number', 'V2-OK',
            'note_sheet', 1, 'trade_date', '2026-12-10'),
        'summary', jsonb_build_object(
            'gross_value', 100.00, 'irrf', 0.00, 'irrf_day_trade', 0.00,
            'total_conference', null, 'total_costs', 0.00, 'total_net', 100.00),
        'lines', jsonb_build_array(jsonb_build_object(
            'client_line_id', 'c0200000-0000-0000-0000-000000000001',
            'direction', 'C', 'fees', 0.00, 'gross_value', 100.00,
            'irrf', 0.00, 'line_number', 1, 'modality', 'comum',
            'price', 100.00, 'quantity', 1, 'side', 'venda', 'ticker', 'PETR4'))
    ), null
) as v2 \gset
select pg_temp.check((:'v2'::jsonb ->> 'status') = 'created', 'T02 v2 criada');
select pg_temp.check(
    (select t.modality = 'comum' and t.tax_modality = 'nao_classificado'
            and t.execution_time_status = 'nao_informada'
            and t.executed_at is not null
       from fiscal.trades t where t.note_id = (:'v2'::jsonb ->> 'id')::uuid),
    'T02 v2 preserva modality, tax_modality pendente e execucao legada'
);

-- ===========================================================================
-- T03 RPC v3 basica, tax_modality e tempo nao informado.
-- ===========================================================================
\echo '== T03 RPC v3 basica =='
select fiscal.create_note_v3(
    '03000000-0000-0000-0000-000000000001',
    pg_temp.v3c('V3-SIMPLE',
        'c0300000-0000-0000-0000-000000000001',
        'd0300000-0000-0000-0000-000000000001',
        'e0300000-0000-0000-0000-000000000001')
) as v3 \gset
select pg_temp.check((:'v3'::jsonb ->> 'status') = 'created', 'T03 v3 criada');
select pg_temp.check(
    (select t.tax_modality = 'nao_classificado'
            and t.modality is null
            and t.execution_time_status = 'nao_informada'
            and t.executed_at is null
       from fiscal.trades t where t.note_id = (:'v3'::jsonb ->> 'id')::uuid),
    'T03 v3 persiste nao_classificado sem inventar modality/hora'
);
select pg_temp.check(
    (select count(*) = 0 from fiscal.taxable_trades
      where id = (:'v3'::jsonb -> 'line_ids' -> 0 ->> 'trade_id')::uuid),
    'T03 nao_classificado fora do conjunto taxavel'
);
update fiscal.trades
   set tax_modality = 'comum', tax_modality_origin = 'humana'
 where id = (:'v3'::jsonb -> 'line_ids' -> 0 ->> 'trade_id')::uuid;
select pg_temp.check(
    (select tax_modality = 'comum' and modality is null
       from fiscal.trades where id = (:'v3'::jsonb -> 'line_ids' -> 0 ->> 'trade_id')::uuid),
    'T03 revisao de tax_modality nao sobrescreve modality'
);
select pg_temp.check(
    (select count(*) = 1 from fiscal.taxable_trades
      where id = (:'v3'::jsonb -> 'line_ids' -> 0 ->> 'trade_id')::uuid),
    'T03 tax_modality classificada entra no conjunto taxavel'
);

-- ===========================================================================
-- T04 Allowlist, conta obrigatoria e conta divergente.
-- ===========================================================================
\echo '== T04 Allowlist e conta =='
select pg_temp.expect_error('T04 allowlist v3',
    format('select fiscal.create_note_v3(%L::uuid, %L::jsonb)',
        '04000000-0000-0000-0000-000000000001',
        (jsonb_set(
            pg_temp.v3c('V3-ALLOW',
                'c0400000-0000-0000-0000-000000000001',
                'd0400000-0000-0000-0000-000000000001',
                'e0400000-0000-0000-0000-000000000001'),
            '{extra}', 'true'))::text));

select pg_temp.expect_error('T04 conta de outro proprietario',
    format('select fiscal.create_note_v3(%L::uuid, %L::jsonb)',
        '04000000-0000-0000-0000-000000000002',
        (jsonb_set(
            pg_temp.v3c('V3-ACC',
                'c0400000-0000-0000-0000-000000000002',
                'd0400000-0000-0000-0000-000000000002',
                'e0400000-0000-0000-0000-000000000002'),
            '{header,account_id}',
            '"b2000000-0000-0000-0000-000000000001"'))::text));

select pg_temp.expect_error('T04 nota direta sem conta',
    format('select pg_temp.note_direct(%L::uuid, %L, %L::jsonb, null)',
        '04000000-0000-0000-0000-000000000003', 'V3-NULL-ACC', '{}'));

select pg_temp.expect_error('T04 trade com conta divergente da nota',
    format('insert into fiscal.trades (
        owner_id, account_id, instrument_id, trade_date, executed_at,
        side, quantity, price, gross_value, fees, irrf, modality,
        tax_modality, market, lot_type, operational_strategy,
        execution_time_status, note_id, line_number, direction,
        client_line_id, line_lineage_id)
        values (%L, %L, (select id from fiscal.instruments where ticker=''PETR4''),
        ''2026-12-10'', null, ''venda'', 1, 100.00, 100.00, 0, 0, null,
        ''nao_classificado'', ''a_vista'', null, ''swing_trade'',
        ''nao_informada'', %L, 1, ''C'', %L, %L)',
        :'A',
        'a2000000-0000-0000-0000-000000000002',
        (:'v3'::jsonb ->> 'id'),
        'd0300000-0000-0000-0000-000000000001',
        'e0300000-0000-0000-0000-000000000001'));

-- ===========================================================================
-- T05 Sinais D/C, conferencia independente e hora extraida.
-- ===========================================================================
\echo '== T05 Sinais, conferencia e hora =='
select fiscal.create_note_v3(
    '05000000-0000-0000-0000-000000000001',
    pg_temp.v3c('V3-CONF',
        'c0500000-0000-0000-0000-000000000001',
        'd0500000-0000-0000-0000-000000000001',
        'e0500000-0000-0000-0000-000000000001',
        'comum', 'extraida', '2026-12-10T10:00:00-03:00',
        'ausente', 100.00, 1.00, 99.00, 13.50)
) as v5 \gset
select pg_temp.check(
    (select total_net = 99.00 and total_conference = 13.50
       from fiscal.notes where id = (:'v5'::jsonb ->> 'id')::uuid),
    'T05 total_net e total_conference independentes'
);
select pg_temp.check(
    (select execution_time_status = 'extraida' and executed_at is not null
       from fiscal.trades where note_id = (:'v5'::jsonb ->> 'id')::uuid),
    'T05 hora extraida preservada'
);
select pg_temp.expect_error('T05 compra com direction C',
    format('select fiscal.create_note_v3(%L::uuid, %L::jsonb)',
        '05000000-0000-0000-0000-000000000002',
        pg_temp.v3c('V3-DIR',
            'c0500000-0000-0000-0000-000000000002',
            'd0500000-0000-0000-0000-000000000002',
            'e0500000-0000-0000-0000-000000000002',
            'comum', 'nao_informada', null, 'ausente',
            100.00, 0.00, -100.00, null, null, 'manual', null,
            'compra', 'C', 100.00, 0.00)::text));

-- ===========================================================================
-- T06 IRRF: secao versus ocorrencias e agrupamento.
-- ===========================================================================
\echo '== T06 IRRF =='
select fiscal.create_note_v3(
    '06000000-0000-0000-0000-000000000001',
    pg_temp.v3c('V3-IRRF',
        'c0600000-0000-0000-0000-000000000001',
        'd0600000-0000-0000-0000-000000000001',
        'e0600000-0000-0000-0000-000000000001',
        'comum', 'nao_informada', null, 'presente',
        100.00, 1.00, 99.00),
    jsonb_build_array(
        jsonb_build_object('item_key', 'fee-t06', 'item_kind', 'folha',
            'original_label', 'Emolumentos', 'read_status', 'identificado',
            'financial_reconciliation_treatment', 'incluir',
            'tax_cost_treatment', 'pendente_validacao',
            'amount_cents', 100, 'direction', 'D'),
        jsonb_build_object('item_key', 'tax-t06', 'item_kind', 'nao_classificado',
            'original_label', 'Taxa operacional', 'read_status', 'presente_sem_valor',
            'financial_reconciliation_treatment', 'pendente',
            'tax_cost_treatment', 'pendente_validacao',
            'amount_cents', null, 'direction', null)
    ),
    jsonb_build_array(jsonb_build_object(
        'source_kind', 'resumo', 'source_item_key', 'irrf-t06',
        'tax_modality', 'comum', 'read_status', 'identificado',
        'document_value_cents', 20, 'document_base_cents', 10000,
        'net_treatment', 'indeterminado', 'group_key', 'ig-t06')),
    jsonb_build_array(jsonb_build_object(
        'group_key', 'ig-t06', 'status', 'pendente'))
) as v6 \gset
select pg_temp.check(
    (select irrf_section_status = 'presente'
       from fiscal.notes where id = (:'v6'::jsonb ->> 'id')::uuid),
    'T06 secao IRRF presente'
);
select pg_temp.check(
    (select count(*) = 1 and bool_and(read_status = 'identificado')
       from fiscal.note_irrf where note_id = (:'v6'::jsonb ->> 'id')::uuid),
    'T06 ocorrencia de IRRF preservada'
);
select pg_temp.check(
    (select count(*) = 1 and bool_and(irrf_group_id is not null)
       from fiscal.note_irrf where note_id = (:'v6'::jsonb ->> 'id')::uuid),
    'T06 ocorrencia agrupada'
);

select fiscal.create_note_v3(
    '06000000-0000-0000-0000-000000000004',
    pg_temp.v3c('V3-IRRF-REV',
        'c0600000-0000-0000-0000-000000000004',
        'd0600000-0000-0000-0000-000000000004',
        'e0600000-0000-0000-0000-000000000004',
        'comum', 'nao_informada', null, 'nao_verificada',
        100.00, 0.00, 100.00)
) as v6b \gset
update fiscal.notes
   set irrf_section_status = 'ausente'
 where id = (:'v6b'::jsonb ->> 'id')::uuid;
select pg_temp.check(
    (select irrf_section_status = 'ausente'
       from fiscal.notes where id = (:'v6b'::jsonb ->> 'id')::uuid),
    'T06 revisao do estado da secao IRRF permitida'
);

select pg_temp.expect_deferred_error('T06 secao ausente com ocorrencia',
    format('select fiscal.create_note_v3(%L::uuid, %L::jsonb, %L::jsonb, %L::jsonb)',
        '06000000-0000-0000-0000-000000000002',
        pg_temp.v3c('V3-IRRF-A',
            'c0600000-0000-0000-0000-000000000002',
            'd0600000-0000-0000-0000-000000000002',
            'e0600000-0000-0000-0000-000000000002',
            'comum', 'nao_informada', null, 'ausente',
            100.00, 0.00, 100.00)::text,
        '[]'::text,
        jsonb_build_array(jsonb_build_object(
            'source_kind', 'resumo', 'source_item_key', 'irrf-t06-a',
            'tax_modality', 'comum', 'read_status', 'identificado',
            'document_value_cents', 20, 'net_treatment', 'indeterminado'))::text));

select pg_temp.expect_deferred_error('T06 secao presente sem ocorrencia',
    format('select fiscal.create_note_v3(%L::uuid, %L::jsonb)',
        '06000000-0000-0000-0000-000000000003',
        pg_temp.v3c('V3-IRRF-P',
            'c0600000-0000-0000-0000-000000000003',
            'd0600000-0000-0000-0000-000000000003',
            'e0600000-0000-0000-0000-000000000003',
            'comum', 'nao_informada', null, 'presente',
            100.00, 0.00, 100.00)::text));
set constraints all deferred;

-- ===========================================================================
-- T07 Custos e rateios por finalidade.
-- ===========================================================================
\echo '== T07 Custos e rateios =='
select (:'v6'::jsonb -> 'line_ids' -> 0 ->> 'trade_id') as t6,
       (:'v6'::jsonb -> 'cost_item_ids' -> 0 ->> 'id') as c6,
       (:'v6'::jsonb ->> 'id') as n6 \gset
select pg_temp.check(
    (select count(*) = 1 and bool_and(financial_reconciliation_treatment = 'incluir')
       from fiscal.note_cost_items
      where note_id = (:'v6'::jsonb ->> 'id')::uuid
        and item_key = 'fee-t06'),
    'T07 item financeiro preservado'
);
select pg_temp.check(
    (select count(*) = 1 and bool_and(tax_cost_treatment = 'pendente_validacao')
       from fiscal.note_cost_items
      where note_id = (:'v6'::jsonb ->> 'id')::uuid
        and item_key = 'tax-t06'),
    'T07 item nao classificado mantem tax pendente'
);
-- A2.52: componentes v3 sao imutaveis por cliente. Para testar os guards de
-- rateio, a nota v6 vira legada (hash nulo) e o fixture roda como owner.
reset role;
do $$
begin
    if exists (select 1 from information_schema.columns
                where table_schema='fiscal' and table_name='notes'
                  and column_name='components_payload_sha256') then
        set constraints all immediate;
        alter table fiscal.notes disable trigger user;
        update fiscal.notes
           set components_sha256 = null, components_payload_sha256 = null
         where client_id = '06000000-0000-0000-0000-000000000001';
        alter table fiscal.notes enable trigger user;
    end if;
end $$;

select pg_temp.expect_error('T07 item original nao pode ser reescrito',
    format('update fiscal.note_cost_items set amount_cents = 101 where id = %L',
        :'c6'));
insert into fiscal.note_cost_allocations (
    owner_id, note_id, cost_item_id, trade_id, allocation_purpose,
    amount_cents, method, justification, status
) values (
    :'A', :'n6', :'c6', :'t6', 'finance', 100, 'manual',
    'Rateio financeiro manual', 'confirmada'
);
set constraints all immediate;
select pg_temp.check(
    (select count(*) = 1 and sum(amount_cents) = 100
       from fiscal.note_cost_allocations
      where cost_item_id = :'c6' and allocation_purpose = 'finance'),
    'T07 rateio financeiro manual confirmado'
);
select pg_temp.expect_deferred_error('T07 rateio financeiro acima do elegivel',
    format('insert into fiscal.note_cost_allocations
        (owner_id,note_id,cost_item_id,trade_id,allocation_purpose,
         amount_cents,method,justification,status)
        values (%L,%L,%L,%L,''finance'',1,''manual'',''excesso'',''proposta'')',
        :'A', :'n6', :'c6', :'t6'));
select pg_temp.expect_deferred_error('T07 rateio fiscal sem validacao',
    format('insert into fiscal.note_cost_allocations
        (owner_id,note_id,cost_item_id,trade_id,allocation_purpose,
         amount_cents,method,justification,status)
        values (%L,%L,%L,%L,''fiscal'',100,''manual'',''fiscal pendente'',''proposta'')',
        :'A', :'n6', :'c6', :'t6'));
set constraints all deferred;
set local role authenticated;

-- ===========================================================================
-- T08 Linhagem de nota e linha na correcao.
-- ===========================================================================
\echo '== T08 Linhagem =='
select fiscal.create_note_v3(
    '08000000-0000-0000-0000-000000000001',
    pg_temp.v3c('V3-LIN',
        'c0800000-0000-0000-0000-000000000001',
        'd0800000-0000-0000-0000-000000000001',
        'e0800000-0000-0000-0000-000000000001')
) as v8 \gset
select (:'v8'::jsonb ->> 'id') as n8,
       (:'v8'::jsonb ->> 'note_lineage_id') as l8,
       (:'v8'::jsonb -> 'line_ids' -> 0 ->> 'trade_id') as t8 \gset
select fiscal.create_note_v3(
    '08000000-0000-0000-0000-000000000002',
    jsonb_set(
        jsonb_set(
            pg_temp.v3c('V3-LIN',
                'c0800000-0000-0000-0000-000000000002',
                'd0800000-0000-0000-0000-000000000002',
                'e0800000-0000-0000-0000-000000000001',
                'comum', 'nao_informada', null, 'ausente',
                101.00, 0.00, 101.00, null, null, 'manual', null,
                'venda', 'C', 0.00, 101.00),
            '{header,note_lineage_id}', to_jsonb(:'l8'::text)),
        '{lines,0,supersedes_line_id}', to_jsonb(:'t8'::text))
    ,
    '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, '[]'::jsonb,
    :'n8'::uuid, 'Correcao de preco'
) as v8b \gset
select pg_temp.check((:'v8b'::jsonb ->> 'version') = '2', 'T08 correcao gera versao 2');
select pg_temp.check(
    (select count(*) = 1 and bool_and(status = 'substituida')
       from fiscal.notes where id = :'n8'::uuid),
    'T08 versao anterior substituida'
);
select pg_temp.check(
    (select count(*) = 2 and count(distinct note_lineage_id) = 1
       from fiscal.notes
      where note_lineage_id = :'l8'::uuid),
    'T08 note_lineage_id preservado'
);
select pg_temp.check(
    (select count(*) = 2 and count(distinct client_line_id) = 2
            and count(distinct line_lineage_id) = 1
       from fiscal.trades
      where note_id in (:'n8'::uuid, (:'v8b'::jsonb ->> 'id')::uuid)),
    'T08 client_line_id novo e line_lineage_id preservado'
);
select pg_temp.check(
    (select supersedes_line_id = :'t8'::uuid
       from fiscal.trades
      where note_id = (:'v8b'::jsonb ->> 'id')::uuid),
    'T08 supersedes_line_id registrado'
);

-- ===========================================================================
-- T09 Documentos/importacoes, grupos e transferencia.
-- ===========================================================================
\echo '== T09 Documentos, grupos e transferencia =='
select fiscal.create_note_v3(
    '09000000-0000-0000-0000-000000000001',
    pg_temp.v3c('V3-FULL',
        'c0900000-0000-0000-0000-000000000001',
        'd0900000-0000-0000-0000-000000000001',
        'e0900000-0000-0000-0000-000000000001',
        'comum', 'extraida', '2026-12-10T10:00:00-03:00',
        'ausente', 100.00, 1.00, 99.00, null, 'g09',
        'pdf_import', 'e2000000-0000-0000-0000-000000000001',
        'venda', 'C', 0.00, 100.00, 'padrao', 'swing_trade', 'comum'),
    jsonb_build_array(
        jsonb_build_object('item_key', 'fee09', 'item_kind', 'folha',
            'original_label', 'Emolumentos', 'read_status', 'identificado',
            'financial_reconciliation_treatment', 'incluir',
            'tax_cost_treatment', 'pendente_validacao',
            'amount_cents', 100, 'direction', 'D')
    ),
    '[]'::jsonb, '[]'::jsonb, '[]'::jsonb,
    jsonb_build_array(jsonb_build_object(
        'group_key', 'g09', 'ticker', 'PETR4', 'lot_type', 'padrao',
        'operational_strategy', 'swing_trade', 'status', 'rascunho')),
    jsonb_build_array(
        jsonb_build_object(
            'from_account_id', 'a2000000-0000-0000-0000-000000000001',
            'to_account_id', 'a2000000-0000-0000-0000-000000000002',
            'ticker', 'PETR4', 'quantity', 1,
            'transferred_cost_basis_cents', 10000, 'cost_status', 'identificado',
            'transfer_fee_item_key', 'fee09', 'effective_date', '2026-12-10',
            'document_id', 'e1000000-0000-0000-0000-000000000001',
            'status', 'confirmada', 'reason', 'Transferencia de custodia'),
        jsonb_build_object(
            'from_account_id', 'a2000000-0000-0000-0000-000000000002',
            'to_account_id', 'a2000000-0000-0000-0000-000000000001',
            'ticker', 'PETR4', 'quantity', 2, 'cost_status', 'pendente',
            'effective_date', '2026-12-10',
            'document_id', 'e1000000-0000-0000-0000-000000000001',
            'status', 'pendente_custo', 'reason', 'Custo ainda nao identificado')
    ),
    null,
    null,
    jsonb_build_array(jsonb_build_object(
        'cost_item_key', 'fee09',
        'trade_line_number', 1,
        'allocation_purpose', 'finance',
        'amount_cents', 100,
        'justification', 'Rateio financeiro manual via RPC v3',
        'status', 'confirmada'))
) as v9 \gset
select pg_temp.check(
    (select count(*) = 1 and bool_and(role = 'original')
       from fiscal.note_documents
      where note_id = (:'v9'::jsonb ->> 'id')::uuid
        and import_id = 'e2000000-0000-0000-0000-000000000001'),
    'T09 vinculo documental automatico da importacao'
);
select pg_temp.check(
    (select count(*) = 1 and bool_and(status = 'aberto')
       from fiscal.position_groups
      where id in (select position_group_id from fiscal.trades
                   where note_id = (:'v9'::jsonb ->> 'id')::uuid)),
    'T09 grupo aberto'
);
select pg_temp.check(
    (select count(*) = 1 and bool_and(position_group_id is not null)
       from fiscal.trades where note_id = (:'v9'::jsonb ->> 'id')::uuid),
    'T09 operacao vinculada ao grupo'
);
select pg_temp.check(
    (select count(*) = 2 and sum(quantity_delta) = 0 and sum(cost_delta) = 0
       from fiscal.position_adjustments
      where transfer_id = (:'v9'::jsonb -> 'transfer_ids' -> 0 ->> 'id')::uuid),
    'T09 pernas pareadas e soma zero'
);
select pg_temp.check(
    (select transfer_fee_cost_item_id is not null
            and transferred_cost_basis_cents = 10000
       from fiscal.custody_transfers
      where id = (:'v9'::jsonb -> 'transfer_ids' -> 0 ->> 'id')::uuid),
    'T09 custo transportado e tarifa separados'
);
select pg_temp.check(
    (select count(*) = 1
            and bool_and(transferred_cost_basis_cents is null)
            and bool_and(cost_status = 'pendente')
       from fiscal.custody_transfers
      where reason = 'Custo ainda nao identificado'),
    'T09 custo transportado pendente preservado'
);
select pg_temp.check(
    (select count(*) = 2 and bool_and(cost_delta is null)
       from fiscal.position_adjustments
      where transfer_id in (
          select id from fiscal.custody_transfers
          where reason = 'Custo ainda nao identificado')),
    'T09 pernas sem custo quando o custo esta pendente'
);
select pg_temp.check(
    (select count(*) = 1 and sum(amount_cents) = 100
       from fiscal.note_cost_allocations
      where note_id = (:'v9'::jsonb ->> 'id')::uuid
        and allocation_purpose = 'finance'),
    'T09 rateio persistido pela RPC v3'
);

-- ===========================================================================
-- T10 Isolamento por proprietario.
-- ===========================================================================
\echo '== T10 Isolamento por proprietario =='
reset role;
select set_config('request.jwt.claim.sub', :'B', true) as jwt_b \gset
select set_config('request.jwt.claims',
    json_build_object('sub', :'B', 'role', 'authenticated')::text, true) as jwt_bc \gset
set local role authenticated;
select pg_temp.check((select count(*) = 0 from fiscal.notes), 'T10 B nao le notas de A');
select pg_temp.check((select count(*) = 0 from fiscal.note_cost_items), 'T10 B nao le custos de A');
select pg_temp.check((select count(*) = 0 from fiscal.taxable_trades), 'T10 B nao le trades taxaveis de A');
select pg_temp.expect_error('T10 B nao insere custo em nota de A',
    format('insert into fiscal.note_cost_items
        (owner_id,note_id,item_key,item_kind,original_label,read_status,
         financial_reconciliation_treatment,tax_cost_treatment)
        values (%L,%L,''x'',''folha'',''x'',''ausente'',''pendente'',''pendente_validacao'')',
        :'B', (:'v6'::jsonb ->> 'id')));

\echo '== FIM DOS TESTES =='
select pg_temp.check(true, 'todos os testes executados');
rollback;
