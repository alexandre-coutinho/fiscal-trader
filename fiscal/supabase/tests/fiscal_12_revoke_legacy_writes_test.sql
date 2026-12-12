-- A2.57.5.7 - testes da Migration 12 em PostgreSQL 17.12 isolado.
-- Executar somente no clone restaurado com a Migration 12 aplicada.
-- Todos os dados sao sinteticos e a transacao termina em ROLLBACK.
\set ON_ERROR_STOP on
\pset pager off

begin;

select set_config('request.jwt.claim.sub', 'd2575700-0000-4000-8000-000000000001', true);

create or replace function pg_temp.assert_true(p_cond boolean, p_msg text)
returns void language plpgsql as $$
begin
    if p_cond is not true then
        raise exception 'ASSERT TRUE falhou: %', p_msg;
    end if;
end $$;

create or replace function pg_temp.assert_eq(p_actual anyelement, p_expected anyelement, p_msg text)
returns void language plpgsql as $$
begin
    if p_actual is distinct from p_expected then
        raise exception 'ASSERT EQ falhou: % (actual=%, expected=%)', p_msg, p_actual, p_expected;
    end if;
end $$;

create or replace function pg_temp.expect_error(p_rotulo text, p_expected text, p_sql text)
returns void language plpgsql as $$
declare
    v_state text;
begin
    begin
        execute p_sql;
    exception when others then
        v_state := sqlstate;
        if v_state <> p_expected then
            raise exception 'Erro inesperado em %: estado=% esperado=% mensagem=%',
                p_rotulo, v_state, p_expected, sqlerrm;
        end if;
        return;
    end;
    raise exception 'Nao houve erro em %; esperado estado %', p_rotulo, p_expected;
end $$;

create or replace function pg_temp.content(p_number text)
returns jsonb language sql volatile as $$
    select jsonb_build_object(
        'schema', 'fiscal-nota-v3',
        'header', jsonb_build_object(
            'account_id', 'd2575700-0000-4000-8000-000000000020',
            'account_label', 'Conta A25757',
            'broker_id', 'd2575700-0000-4000-8000-000000000010',
            'irrf_section_status', 'ausente',
            'market', 'a_vista',
            'mode', 'acoes_a_vista',
            'note_lineage_id', null,
            'note_number', p_number,
            'note_sheet', 1,
            'source', 'manual',
            'source_import_id', null,
            'trade_date', '2026-12-10'),
        'summary', jsonb_build_object(
            'gross_value', 100.00,
            'total_conference', null,
            'total_costs', 1.00,
            'total_net', 99.00,
            'total_purchases', 0.00,
            'total_sales', 100.00),
        'lines', jsonb_build_array(jsonb_build_object(
            'client_line_id', gen_random_uuid()::text,
            'direction', 'C',
            'executed_at', null,
            'execution_time_status', 'nao_informada',
            'gross_value', 100.00,
            'line_lineage_id', gen_random_uuid()::text,
            'line_number', 1,
            'lot_type', null,
            'market', 'a_vista',
            'modality_original', 'comum',
            'operational_strategy', 'swing_trade',
            'position_group_key', null,
            'price', 100.00,
            'quantity', 1,
            'side', 'venda',
            'supersedes_line_id', null,
            'tax_modality', 'comum',
            'ticker', 'A25757T')));
$$;

create or replace function pg_temp.costs()
returns jsonb language sql immutable as $$
    select jsonb_build_array(jsonb_build_object(
        'item_key', 'c1',
        'item_kind', 'folha',
        'original_label', 'Taxa sintetica',
        'read_status', 'identificado',
        'financial_reconciliation_treatment', 'incluir',
        'tax_cost_treatment', 'pendente_validacao',
        'amount_cents', 100));
$$;

-- Fixtures sinteticas, criadas como postgres.
insert into fiscal.brokers (id, owner_id, name)
values ('d2575700-0000-4000-8000-000000000010',
        'd2575700-0000-4000-8000-000000000001', 'Corretora A25757');
insert into fiscal.accounts (id, owner_id, broker_id, label)
values ('d2575700-0000-4000-8000-000000000020',
        'd2575700-0000-4000-8000-000000000001',
        'd2575700-0000-4000-8000-000000000010', 'Conta A25757');
insert into fiscal.instruments (ticker, asset_category)
values ('A25757T', 'acao') on conflict (ticker) do nothing;

-- A. RPC v2 negada.
select has_function_privilege(
    'authenticated',
    'fiscal.create_note(uuid,jsonb,uuid)',
    'EXECUTE'
) as v2_execute_antes;
select pg_temp.assert_true(
    not has_function_privilege('authenticated', 'fiscal.create_note(uuid,jsonb,uuid)', 'EXECUTE'),
    'authenticated nao deve ter EXECUTE na RPC v2'
);

set local role authenticated;

select pg_temp.expect_error(
    'RPC v2',
    '42501',
    $sql$select fiscal.create_note(gen_random_uuid(), '{}'::jsonb, null)$sql$
);

-- B. INSERT direto em notes e trades, incluindo trade avulsa.
select pg_temp.expect_error(
    'INSERT notes',
    '42501',
    $sql$insert into fiscal.notes (owner_id, client_id)
         values ('d2575700-0000-4000-8000-000000000001',
                 'd2575700-0000-4000-8000-000000000099')$sql$
);

select pg_temp.expect_error(
    'INSERT trades avulsa',
    '42501',
    $sql$insert into fiscal.trades (
             owner_id, account_id, instrument_id, trade_date, side,
             quantity, price, gross_value, note_id)
         values ('d2575700-0000-4000-8000-000000000001',
                 'd2575700-0000-4000-8000-000000000020',
                 (select id from fiscal.instruments where ticker='A25757T'),
                 '2026-12-10', 'venda', 1, 100, 100, null)$sql$
);

-- E. V3 preservada: criacao como authenticated.
do $$
declare
    v_r jsonb;
begin
    v_r := fiscal.create_note_v3(
        gen_random_uuid(),
        pg_temp.content('A25757-1'),
        pg_temp.costs()
    );
    if v_r ->> 'status' is distinct from 'created' then
        raise exception 'create_note_v3 nao retornou created: %', v_r;
    end if;
    perform set_config('a25757.note_id', v_r ->> 'id', true);
end $$;

reset role;

-- Flush da fila adiada de hash.
set constraints fiscal_internal.v3_hash_pending_check immediate;

select pg_temp.assert_eq(
    (select count(*) from fiscal.notes
      where id = current_setting('a25757.note_id')::uuid),
    1::bigint, 'v3 deve criar exatamente uma nota'
);
select pg_temp.assert_eq(
    (select count(*) from fiscal.trades
      where note_id = current_setting('a25757.note_id')::uuid),
    1::bigint, 'v3 deve criar exatamente uma trade'
);
select pg_temp.assert_eq(
    (select count(*) from fiscal.note_cost_items
      where note_id = current_setting('a25757.note_id')::uuid),
    1::bigint, 'v3 deve criar exatamente um componente de custo'
);
select pg_temp.assert_true(
    (select components_sha256 ~ '^[0-9a-f]{64}$'
        and components_payload_sha256 ~ '^[0-9a-f]{64}$'
       from fiscal.notes where id = current_setting('a25757.note_id')::uuid),
    'v3 deve fechar os dois hashes'
);
select pg_temp.assert_eq(
    fiscal.v3_note_component_total(current_setting('a25757.note_id')::uuid),
    1::bigint, 'total de componentes da v3'
);
select pg_temp.assert_true(
    has_function_privilege(
        'authenticated',
        'fiscal.create_note_v3(uuid,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,uuid,text,jsonb)',
        'EXECUTE'),
    'authenticated deve executar o wrapper v3'
);
select pg_temp.assert_true(
    not has_function_privilege(
        'authenticated',
        'fiscal.create_note_v3_impl(uuid,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,uuid,text,jsonb)',
        'EXECUTE'),
    'authenticated nao deve executar a impl v3'
);

-- F. taxable_trades inclui a trade v3 sintetica.
select pg_temp.assert_eq(
    (select count(*) from fiscal.taxable_trades
      where owner_id = 'd2575700-0000-4000-8000-000000000001'
        and note_id = current_setting('a25757.note_id')::uuid),
    1::bigint, 'trade v3 deve aparecer em taxable_trades'
);

-- C/G. UPDATEs diretos negados e SELECT da bridge preservado.
set local role authenticated;

select pg_temp.expect_error(
    'UPDATE trades quantidade',
    '42501',
    $sql$update fiscal.trades set quantity = 2
         where note_id = current_setting('a25757.note_id')::uuid$sql$
);
select pg_temp.expect_error(
    'UPDATE trades preco',
    '42501',
    $sql$update fiscal.trades set price = 2
         where note_id = current_setting('a25757.note_id')::uuid$sql$
);
select pg_temp.expect_error(
    'UPDATE trades tax_modality',
    '42501',
    $sql$update fiscal.trades set tax_modality = 'day_trade'
         where note_id = current_setting('a25757.note_id')::uuid$sql$
);
select pg_temp.expect_error(
    'UPDATE trades note_id',
    '42501',
    $sql$update fiscal.trades set note_id = null
         where note_id = current_setting('a25757.note_id')::uuid$sql$
);
select pg_temp.expect_error(
    'UPDATE notes irrf_section_status',
    '42501',
    $sql$update fiscal.notes set irrf_section_status = 'nao_verificada'
         where id = current_setting('a25757.note_id')::uuid$sql$
);

select pg_temp.assert_eq(
    (select count(*) from fiscal.notes
      where client_id = '00000000-0000-4000-8000-000000000001'
        and owner_id = 'd2575700-0000-4000-8000-000000000001'),
    0::bigint, 'SELECT da bridge com client_id inexistente deve retornar zero'
);

reset role;

-- G. permissoes negadas e ACL final.
select pg_temp.assert_true(
    not has_table_privilege('authenticated', 'fiscal.notes', 'INSERT'),
    'authenticated sem INSERT em notes'
);
select pg_temp.assert_true(
    not has_table_privilege('authenticated', 'fiscal.trades', 'INSERT'),
    'authenticated sem INSERT em trades'
);
select pg_temp.assert_true(
    not has_table_privilege('authenticated', 'fiscal.trades', 'UPDATE'),
    'authenticated sem UPDATE em trades'
);
select pg_temp.assert_true(
    not has_column_privilege('authenticated', 'fiscal.notes', 'irrf_section_status', 'UPDATE'),
    'authenticated sem UPDATE em irrf_section_status'
);
select pg_temp.assert_true(
    not has_table_privilege('anon', 'fiscal.notes', 'INSERT')
    and not has_table_privilege('anon', 'fiscal.trades', 'INSERT')
    and not has_table_privilege('anon', 'fiscal.trades', 'UPDATE'),
    'anon sem INSERT/UPDATE'
);
select pg_temp.assert_true(
    not has_table_privilege('service_role', 'fiscal.notes', 'INSERT')
    and not has_table_privilege('service_role', 'fiscal.trades', 'INSERT')
    and not has_table_privilege('service_role', 'fiscal.trades', 'UPDATE'),
    'service_role sem INSERT/UPDATE'
);
select pg_temp.assert_true(
    not has_function_privilege('anon', 'fiscal.create_note(uuid,jsonb,uuid)', 'EXECUTE')
    and not has_function_privilege('service_role', 'fiscal.create_note(uuid,jsonb,uuid)', 'EXECUTE')
    and not has_function_privilege('anon',
        'fiscal.create_note_v3(uuid,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,uuid,text,jsonb)',
        'EXECUTE')
    and not has_function_privilege('service_role',
        'fiscal.create_note_v3(uuid,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,uuid,text,jsonb)',
        'EXECUTE'),
    'anon/service_role sem EXECUTE nas RPCs v2/v3'
);
select pg_temp.assert_true(
    (select count(*)
       from pg_class c
       cross join lateral aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) a
      where c.oid in ('fiscal.notes'::regclass, 'fiscal.trades'::regclass)
        and a.grantee = 0
        and a.privilege_type in ('INSERT', 'UPDATE')) = 0,
    'PUBLIC sem INSERT/UPDATE em notes/trades'
);
select pg_temp.assert_true(
    (select count(*)
       from pg_proc p
       cross join lateral aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
      where p.oid = 'fiscal.create_note(uuid,jsonb,uuid)'::regprocedure
        and a.grantee = 0
        and a.privilege_type = 'EXECUTE') = 0,
    'PUBLIC sem EXECUTE na v2'
);
select pg_temp.assert_true(
    (select coalesce(string_agg(a.privilege_type, ',' order by a.privilege_type), '')
       from pg_class c
       cross join lateral aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) a
       join pg_roles r on r.oid = a.grantee
      where c.oid = 'fiscal.notes'::regclass and r.rolname = 'authenticated') = 'SELECT',
    'ACL final de notes deve ser apenas SELECT para authenticated'
);
select pg_temp.assert_true(
    (select coalesce(string_agg(a.privilege_type, ',' order by a.privilege_type), '')
       from pg_class c
       cross join lateral aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) a
       join pg_roles r on r.oid = a.grantee
      where c.oid = 'fiscal.trades'::regclass and r.rolname = 'authenticated') = 'SELECT',
    'ACL final de trades deve ser apenas SELECT para authenticated'
);
select pg_temp.assert_true(
    not has_function_privilege('authenticated', 'fiscal.create_note(uuid,jsonb,uuid)', 'EXECUTE'),
    'ACL final: v2 sem EXECUTE'
);
select pg_temp.assert_true(
    has_function_privilege('authenticated',
        'fiscal.create_note_v3(uuid,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,uuid,text,jsonb)',
        'EXECUTE'),
    'ACL final: wrapper v3 com EXECUTE'
);
select pg_temp.assert_true(
    not has_function_privilege('authenticated',
        'fiscal.create_note_v3_impl(uuid,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,uuid,text,jsonb)',
        'EXECUTE'),
    'ACL final: impl v3 sem EXECUTE'
);

select pg_temp.assert_eq(
    (select count(*) from fiscal.notes),
    1::bigint, 'uma nota sintetica v3'
);
select pg_temp.assert_eq(
    (select count(*) from fiscal.trades),
    1::bigint, 'uma trade sintetica v3'
);
select pg_temp.assert_eq(
    (select count(*) from fiscal.taxable_trades
      where owner_id = 'd2575700-0000-4000-8000-000000000001'
        and note_id = current_setting('a25757.note_id')::uuid),
    1::bigint, 'taxable_trades permanece integra apos UPDATEs negados'
);

\echo 'A2.57.5.7: todos os testes da Migration 12 passaram'

rollback;
