-- A2.57.3 - testes da Migration 11 em PostgreSQL 17.12 isolado.
-- Executar depois das migrations 01-11 e do bootstrap de auth/storage.
-- Todos os dados sao sinteticos. A transacao termina em rollback.
\set ON_ERROR_STOP on
\pset pager off

begin;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000d1', true);

insert into fiscal.brokers (id, owner_id, name)
values ('d1000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-0000000000d1', 'Corretora D1');
insert into fiscal.accounts (id, owner_id, broker_id, label)
values ('d1000000-0000-0000-0000-000000000002', '00000000-0000-0000-0000-0000000000d1',
        'd1000000-0000-0000-0000-000000000001', 'Conta D1 A'),
       ('d1000000-0000-0000-0000-000000000003', '00000000-0000-0000-0000-0000000000d1',
        'd1000000-0000-0000-0000-000000000001', 'Conta D1 B');
insert into fiscal.instruments (ticker, asset_category)
values ('PETR4', 'acao'), ('VALE3', 'acao'), ('WINZ26', 'futuro_indice')
on conflict do nothing;

insert into fiscal.documents (
    id, owner_id, kind, original_filename, storage_path, sha256,
    byte_size, mime_type, status)
select ('d1000000-0000-0000-0000-0000000002' || lpad(g::text, 2, '0'))::uuid,
       '00000000-0000-0000-0000-0000000000d1', 'nota_corretagem',
       'mix' || g || '.pdf', '00000000-0000-0000-0000-0000000000d1/mix' || g || '.pdf',
       repeat('a', 62) || lpad(g::text, 2, '0'), 1000, 'application/pdf', 'validado'
  from generate_series(1, 20) g;

insert into fiscal.document_imports (
    id, owner_id, document_id, parser, parser_version, status,
    rows_read, rows_accepted, rows_rejected, finished_at)
values (
    'd1000000-0000-0000-0000-0000000000ff',
    '00000000-0000-0000-0000-0000000000d1',
    'd1000000-0000-0000-0000-000000000201',
    'avista', '1', 'concluida', 1, 1, 0, now())
on conflict do nothing;

create temp table if not exists pg_temp.nota_1000 (id uuid);

create or replace function pg_temp.assert_true(p_cond boolean, p_msg text)
returns void language plpgsql as $$
begin
    if p_cond is not true then
        raise exception 'FALHA A2.57.3: %', p_msg;
    end if;
end $$;

create or replace function pg_temp.assert_eq(p_actual anyelement, p_expected anyelement, p_msg text)
returns void language plpgsql as $$
begin
    if p_actual is distinct from p_expected then
        raise exception 'FALHA A2.57.3: % (esperado %, obtido %)',
            p_msg, p_expected, p_actual;
    end if;
end $$;

create or replace function pg_temp.expect_error(p_rotulo text, p_expected text, p_sql text)
returns void language plpgsql as $$
begin
    begin
        execute p_sql;
        raise exception 'FALHA A2.57.3: % nao falhou', p_rotulo;
    exception when others then
        if sqlstate <> p_expected then
            raise exception 'FALHA A2.57.3: % retornou %: % (esperado %)',
                p_rotulo, sqlstate, sqlerrm, p_expected;
        end if;
    end;
end $$;

create or replace function pg_temp.expect_error_msg(
    p_rotulo text, p_expected text, p_msg text, p_sql text
)
returns void language plpgsql as $$
begin
    begin
        execute p_sql;
        raise exception 'FALHA A2.57.3: % nao falhou', p_rotulo;
    exception when others then
        if sqlstate <> p_expected then
            raise exception 'FALHA A2.57.3: % retornou %: % (esperado %)',
                p_rotulo, sqlstate, sqlerrm, p_expected;
        end if;
        if sqlerrm !~* p_msg then
            raise exception 'FALHA A2.57.3: % mensagem inesperada: %',
                p_rotulo, sqlerrm;
        end if;
    end;
end $$;
-- IMMEDIATE: ele tornaria o trigger da fila imediato e revalidaria o hash a
-- cada componente, reproduzindo o O(N^2) que a A2.54 eliminou.
create or replace function pg_temp.flush_deferred()
returns void language plpgsql as $$
begin
    set constraints
        fiscal.notes_components_hash_deferred,
        fiscal.note_cost_items_hash_deferred,
        fiscal.note_cost_item_reviews_hash_deferred,
        fiscal.note_cost_allocations_hash_deferred,
        fiscal.note_irrf_groups_hash_deferred,
        fiscal.note_irrf_hash_deferred,
        fiscal.note_documents_hash_deferred,
        fiscal.position_groups_hash_deferred,
        fiscal.custody_transfers_hash_deferred
        immediate;
    set constraints fiscal_internal.v3_hash_pending_check immediate;
    set constraints all deferred;
end $$;

create or replace function pg_temp.content(
    p_number text,
    p_gross numeric default 100.00,
    p_costs numeric default 0.00,
    p_mode text default 'acoes_a_vista',
    p_market text default 'a_vista',
    p_tax text default 'comum',
    p_source text default 'manual',
    p_import uuid default null,
    p_irrf_status text default 'ausente',
    p_ticker text default 'PETR4'
) returns jsonb language sql volatile as $$
    select jsonb_build_object(
        'schema', 'fiscal-nota-v3',
        'header', jsonb_build_object(
            'account_id', 'd1000000-0000-0000-0000-000000000002',
            'account_label', 'D1 A',
            'broker_id', 'd1000000-0000-0000-0000-000000000001',
            'irrf_section_status', p_irrf_status,
            'market', p_market,
            'mode', p_mode,
            'note_lineage_id', null,
            'note_number', p_number,
            'note_sheet', 1,
            'source', p_source,
            'source_import_id', p_import,
            'trade_date', '2026-12-10'),
        'summary', jsonb_build_object(
            'gross_value', p_gross,
            'total_conference', null,
            'total_costs', p_costs,
            'total_net', p_gross - p_costs,
            'total_purchases', 0.00,
            'total_sales', p_gross),
        'lines', jsonb_build_array(jsonb_build_object(
            'client_line_id', gen_random_uuid()::text,
            'direction', 'C',
            'executed_at', null,
            'execution_time_status', 'nao_informada',
            'gross_value', p_gross,
            'line_lineage_id', gen_random_uuid()::text,
            'line_number', 1,
            'lot_type', null,
            'market', p_market,
            'modality_original',
                case p_tax when 'comum' then 'comum'
                           when 'day_trade' then 'day_trade'
                           else null end,
            'operational_strategy', 'swing_trade',
            'position_group_key', null,
            'price', p_gross,
            'quantity', 1,
            'side', 'venda',
            'supersedes_line_id', null,
            'tax_modality', p_tax,
            'ticker', p_ticker)));
$$;

create or replace function pg_temp.costs_sum(p_count integer) returns jsonb
language sql immutable as $$
    select coalesce(jsonb_agg(jsonb_build_object(
        'item_key', 'c' || g,
        'item_kind', 'folha',
        'original_label', 'Taxa ' || g,
        'read_status', 'identificado',
        'financial_reconciliation_treatment', 'incluir',
        'tax_cost_treatment', 'pendente_validacao',
        'amount_cents', 1)), '[]'::jsonb)
      from generate_series(1, p_count) g;
$$;

-- ---------------------------------------------------------------------------
-- 1. Caminho feliz, replay e centavos exatos
-- ---------------------------------------------------------------------------
do $$
declare
    v_client uuid := 'd1000000-0000-0000-0000-0000000000a1';
    v_content jsonb := pg_temp.content('A257-OK', 100.00, 0.02);
    v_r jsonb;
    v_r2 jsonb;
begin
    v_r := fiscal.create_note_v3(
        v_client, v_content, pg_temp.costs_sum(2));
    perform pg_temp.assert_true(v_r->>'status' = 'created', 'created');
    perform pg_temp.assert_eq((select count(*) from fiscal.notes where client_id = v_client), 1::bigint,
        'uma nota criada');

    v_r2 := fiscal.create_note_v3(
        v_client, v_content, pg_temp.costs_sum(2));
    perform pg_temp.assert_true(v_r2->>'status' = 'replayed', 'replay idempotente');
    perform pg_temp.assert_true((v_r2->>'replayed')::boolean, 'flag replayed');
    perform pg_temp.assert_eq((select count(*) from fiscal.notes where client_id = v_client), 1::bigint,
        'replay nao duplica');
end $$;

-- custo com um centavo a menos e custo duplicado
do $$
declare
    v_content jsonb := pg_temp.content('A257-COST', 100.00, 0.02);
begin
    perform pg_temp.expect_error('custo um centavo a menos', '23514',
        format('select fiscal.create_note_v3(%L, %L::jsonb, %L::jsonb)',
               gen_random_uuid(), v_content::text, pg_temp.costs_sum(1)::text));
    perform pg_temp.expect_error('item_key duplicado', '22023',
        format('select fiscal.create_note_v3(%L, %L::jsonb, %L::jsonb)',
               gen_random_uuid(), v_content::text,
               ('[{"item_key":"x","item_kind":"folha","original_label":"A","read_status":"identificado","financial_reconciliation_treatment":"incluir","tax_cost_treatment":"pendente_validacao","amount_cents":1},{"item_key":"x","item_kind":"folha","original_label":"B","read_status":"identificado","financial_reconciliation_treatment":"incluir","tax_cost_treatment":"pendente_validacao","amount_cents":1}]')::jsonb::text));
end $$;

-- subtotal/hierarquia: rejeitado no estado persistido (commit adiado)
do $$
declare
    v_content jsonb := pg_temp.content('A257-SUBTOTAL', 100.00, 0.01);
begin
    begin
        perform fiscal.create_note_v3(
            gen_random_uuid(), v_content,
            '[{"item_key":"s","item_kind":"subtotal","original_label":"Subtotal","read_status":"identificado","financial_reconciliation_treatment":"nao_incluir","tax_cost_treatment":"pendente_validacao","amount_cents":1}]'::jsonb);
        perform pg_temp.flush_deferred();
        raise exception 'FALHA A2.57.3: subtotal nao falhou';
    exception when others then
        if sqlstate not in ('23514', 'P0001', '23503', '23505') then
            raise exception 'FALHA A2.57.3: subtotal retornou %', sqlstate;
        end if;
    end;
end $$;

-- ---------------------------------------------------------------------------
-- 2. Limite total 1000/1001
-- ---------------------------------------------------------------------------
do $$
declare
    v_content jsonb := pg_temp.content('A257-1000', 100.00, 10.00);
    v_r jsonb;
begin
    v_r := fiscal.create_note_v3(
        gen_random_uuid(), v_content, pg_temp.costs_sum(1000));
    perform pg_temp.assert_eq(
        fiscal.v3_note_component_total((v_r->>'id')::uuid), 1000::bigint,
        '1000 componentes permitidos');
    insert into pg_temp.nota_1000 values ((v_r->>'id')::uuid)
    on conflict do nothing;
end $$;

do $$
declare
    v_content jsonb := pg_temp.content('A257-1001', 100.00, 10.01);
begin
    perform pg_temp.expect_error('1001 componentes', '23514',
        format('select fiscal.create_note_v3(%L, %L::jsonb, %L::jsonb)',
               gen_random_uuid(), v_content::text, pg_temp.costs_sum(1001)::text));
end $$;

-- 1000 mistos entre as sete colecoes
do $$
declare
    v_content jsonb;
    v_costs jsonb;
    v_irrf jsonb;
    v_groups jsonb;
    v_docs jsonb;
    v_positions jsonb;
    v_transfers jsonb;
    v_allocations jsonb;
    v_r jsonb;
begin
    select jsonb_agg(jsonb_build_object(
        'item_key','c'||g,'item_kind','folha','original_label','Taxa '||g,
        'read_status','identificado','financial_reconciliation_treatment','incluir',
        'tax_cost_treatment','pendente_validacao','amount_cents',1))
      into v_costs from generate_series(1,700) g;
    select jsonb_agg(jsonb_build_object(
        'source_kind','resumo','source_item_key','i'||g,'tax_modality','comum',
        'read_status','presente_sem_valor','net_treatment','separado'))
      into v_irrf from generate_series(1,100) g;
    select jsonb_agg(jsonb_build_object('group_key','g'||g,'status','pendente'))
      into v_groups from generate_series(1,20) g;
    select jsonb_agg(jsonb_build_object(
        'document_id',('d1000000-0000-0000-0000-0000000002'||lpad(g::text,2,'0'))::uuid,
        'role','original','import_id',null,'notes',null))
      into v_docs from generate_series(1,20) g;
    select jsonb_agg(jsonb_build_object(
        'group_key','p'||g,'ticker','VALE3','lot_type','padrao',
        'operational_strategy','swing_trade','status','rascunho','notes',null))
      into v_positions from generate_series(1,50) g;
    select jsonb_agg(jsonb_build_object(
        'from_account_id','d1000000-0000-0000-0000-000000000002',
        'to_account_id','d1000000-0000-0000-0000-000000000003',
        'ticker','VALE3','quantity',1,'transferred_cost_basis_cents',null,
        'cost_status','pendente','transfer_fee_item_key',null,
        'effective_date','2026-12-10','document_id',null,
        'status','rascunho','reason','transferencia sintetica '||g))
      into v_transfers from generate_series(1,50) g;
    select jsonb_agg(jsonb_build_object(
        'cost_item_key','c'||g,'trade_line_number',1,
        'allocation_purpose','finance','amount_cents',1,
        'justification','rateio sintetico '||g,'status','proposta'))
      into v_allocations from generate_series(1,60) g;

    v_content := pg_temp.content('A257-MIX-1000', 100.00, 7.00, 'acoes_a_vista',
                                 'a_vista', 'comum', 'manual', null, 'presente', 'VALE3');
    v_r := fiscal.create_note_v3(
        gen_random_uuid(), v_content, v_costs, v_irrf, v_groups,
        v_docs, v_positions, v_transfers, null, null, v_allocations);
    perform pg_temp.assert_eq(
        fiscal.v3_note_component_total((v_r->>'id')::uuid), 1000::bigint,
        '1000 mistos permitidos');
    perform pg_temp.assert_eq(
        (select count(*) from fiscal.note_cost_items where note_id=(v_r->>'id')::uuid),
        700::bigint, '700 custos');
    perform pg_temp.assert_eq(
        (select count(*) from fiscal.custody_transfers where note_id=(v_r->>'id')::uuid),
        50::bigint, '50 transferencias');
end $$;

-- 1001 mistos: 701 custos + 100 IRRF + 20 grupos + 20 docs + 50 pos + 50 transf + 60 rateios
do $$
declare
    v_content jsonb;
    v_costs jsonb;
    v_irrf jsonb;
    v_groups jsonb;
    v_docs jsonb;
    v_positions jsonb;
    v_transfers jsonb;
    v_allocations jsonb;
begin
    select jsonb_agg(jsonb_build_object(
        'item_key','c'||g,'item_kind','folha','original_label','Taxa '||g,
        'read_status','identificado','financial_reconciliation_treatment','incluir',
        'tax_cost_treatment','pendente_validacao','amount_cents',1))
      into v_costs from generate_series(1,701) g;
    select jsonb_agg(jsonb_build_object(
        'source_kind','resumo','source_item_key','i'||g,'tax_modality','comum',
        'read_status','presente_sem_valor','net_treatment','separado'))
      into v_irrf from generate_series(1,100) g;
    select jsonb_agg(jsonb_build_object('group_key','g'||g,'status','pendente'))
      into v_groups from generate_series(1,20) g;
    select jsonb_agg(jsonb_build_object(
        'document_id',('d1000000-0000-0000-0000-0000000002'||lpad(g::text,2,'0'))::uuid,
        'role','original','import_id',null,'notes',null))
      into v_docs from generate_series(1,20) g;
    select jsonb_agg(jsonb_build_object(
        'group_key','p'||g,'ticker','VALE3','lot_type','padrao',
        'operational_strategy','swing_trade','status','rascunho','notes',null))
      into v_positions from generate_series(1,50) g;
    select jsonb_agg(jsonb_build_object(
        'from_account_id','d1000000-0000-0000-0000-000000000002',
        'to_account_id','d1000000-0000-0000-0000-000000000003',
        'ticker','VALE3','quantity',1,'transferred_cost_basis_cents',null,
        'cost_status','pendente','transfer_fee_item_key',null,
        'effective_date','2026-12-10','document_id',null,
        'status','rascunho','reason','transferencia sintetica '||g))
      into v_transfers from generate_series(1,50) g;
    select jsonb_agg(jsonb_build_object(
        'cost_item_key','c'||g,'trade_line_number',1,
        'allocation_purpose','finance','amount_cents',1,
        'justification','rateio sintetico '||g,'status','proposta'))
      into v_allocations from generate_series(1,60) g;

    v_content := pg_temp.content('A257-MIX-1001', 100.00, 7.01, 'acoes_a_vista',
                                 'a_vista', 'comum', 'manual', null, 'presente', 'VALE3');
    perform pg_temp.expect_error('1001 mistos', '23514',
        format('select fiscal.create_note_v3(%L, %L::jsonb, %L::jsonb, %L::jsonb, %L::jsonb, %L::jsonb, %L::jsonb, %L::jsonb, null, null, %L::jsonb)',
               gen_random_uuid(), v_content::text, v_costs::text, v_irrf::text,
               v_groups::text, v_docs::text, v_positions::text, v_transfers::text,
               v_allocations::text));
end $$;

-- Valida e limpa a fila adiada das notas grandes uma unica vez. Sem isso,
-- cada SET CONSTRAINTS dos testes de DML direto revalidaria todas elas.
select pg_temp.flush_deferred();

-- 1001 via DML direto na nota de 1000: o estado persistido deve bloquear.
do $$
declare
    v_note uuid;
begin
    select id into v_note from pg_temp.nota_1000 limit 1;
    perform pg_temp.assert_true(v_note is not null, 'nota de 1000 disponivel');
    begin
        insert into fiscal.note_cost_items (
            owner_id, note_id, item_key, item_kind, original_label,
            read_status, financial_reconciliation_treatment,
            tax_cost_treatment, amount_cents)
        values (
            (select owner_id from fiscal.notes where id = v_note), v_note,
            'a2574-1001', 'folha', 'Extra 1001', 'identificado', 'incluir',
            'pendente_validacao', 1);
        perform pg_temp.flush_deferred();
        raise exception 'FALHA A2.57.3: 1001 via DML direto nao falhou';
    exception when others then
        if sqlstate <> '23514' or
           sqlerrm not like 'Nota v3 tem 1001 componentes; o limite total e 1000%' then
            raise exception 'FALHA A2.57.3: 1001 DML retornou %: %',
                sqlstate, sqlerrm;
        end if;
    end;
    perform pg_temp.assert_eq(
        (select count(*) from fiscal.note_cost_items where note_id = v_note),
        1000::bigint, 'nota de 1000 permaneceu com 1000 custos');
end $$;

-- IRRF direto com tratamento nao suportado: trigger de tratamento deve falhar.
do $$
declare
    v_note uuid;
begin
    select id into v_note from pg_temp.nota_1000 limit 1;
    begin
        insert into fiscal.note_irrf (
            owner_id, note_id, tax_modality, source_kind, read_status, net_treatment)
        values (
            (select owner_id from fiscal.notes where id = v_note), v_note,
            'comum', 'resumo', 'presente_sem_valor', 'indeterminado');
        raise exception 'FALHA A2.57.3: IRRF indeterminado direto nao falhou';
    exception when others then
        if sqlstate <> '23514' or
           sqlerrm <> 'IRRF v3 aceita somente net_treatment=separado.' then
            raise exception 'FALHA A2.57.3: IRRF direto retornou %: %',
                sqlstate, sqlerrm;
        end if;
    end;
end $$;

-- ---------------------------------------------------------------------------
-- 3. Mercado, modalidade e origem
-- ---------------------------------------------------------------------------
do $$
declare
    v_cases jsonb := jsonb_build_array(
        jsonb_build_object('rotulo','mode futuros','content',pg_temp.content('A257-FUT',100,0,'day_trade_futuros')),
        jsonb_build_object('rotulo','market futuro','content',pg_temp.content('A257-MKT',100,0,'acoes_a_vista','futuro')),
        jsonb_build_object('rotulo','ticker futuro','content',pg_temp.content('A257-TICK',100,0,'acoes_a_vista','a_vista','comum','manual',null,'ausente','WINZ26')),
        jsonb_build_object('rotulo','gross zero','content',pg_temp.content('A257-ZERO',0)),
        jsonb_build_object('rotulo','tax nao classificado','content',pg_temp.content('A257-TAX',100,0,'acoes_a_vista','a_vista','nao_classificado'))
    );
    v_item jsonb;
begin
    for v_item in select value from jsonb_array_elements(v_cases)
    loop
        perform pg_temp.expect_error(v_item->>'rotulo', '23514',
            format('select fiscal.create_note_v3(%L, %L::jsonb)', gen_random_uuid(), (v_item->'content')::text));
    end loop;
end $$;

-- gross diferente de purchases + sales
do $$
declare
    v_content jsonb := pg_temp.content('A257-GROSS', 100.00);
    v_bad jsonb;
begin
    v_bad := jsonb_set(v_content, '{summary,total_sales}', '99.00'::jsonb);
    perform pg_temp.expect_error('gross != purchases+sales', '23514',
        format('select fiscal.create_note_v3(%L, %L::jsonb)', gen_random_uuid(), v_bad::text));
end $$;

-- origem de importacao na RPC
do $$
declare
    v_content jsonb := pg_temp.content('A257-IMPORT', 100.00, 0.00, 'acoes_a_vista',
                                       'a_vista', 'comum', 'pdf_import',
                                       'd1000000-0000-0000-0000-0000000000ff'::uuid);
begin
    perform pg_temp.expect_error('origem de importacao', '23514',
        format('select fiscal.create_note_v3(%L, %L::jsonb)', gen_random_uuid(), v_content::text));
end $$;

-- ---------------------------------------------------------------------------
-- 4. IRRF
-- ---------------------------------------------------------------------------
do $$
declare
    v_content jsonb := pg_temp.content('A257-IRRF-OK', 100.00, 0.00, 'acoes_a_vista',
                                       'a_vista', 'comum', 'manual', null, 'presente');
    v_r jsonb;
begin
    v_r := fiscal.create_note_v3(
        gen_random_uuid(), v_content, '[]'::jsonb,
        '[{"source_kind":"resumo","source_item_key":"i1","tax_modality":"comum","read_status":"identificado","document_value_cents":20,"net_treatment":"separado"}]'::jsonb);
    perform pg_temp.assert_eq(
        (select count(*) from fiscal.note_irrf where note_id=(v_r->>'id')::uuid),
        1::bigint, 'IRRF separado permitido');
end $$;

do $$
declare
    v_content jsonb := pg_temp.content('A257-IRRF-BAD', 100.00, 0.00, 'acoes_a_vista',
                                       'a_vista', 'comum', 'manual', null, 'presente');
    v_tratamento text;
begin
    foreach v_tratamento in array array['ja_deduzido', 'indeterminado']
    loop
        perform pg_temp.expect_error('IRRF '||v_tratamento, '23514',
            format('select fiscal.create_note_v3(%L, %L::jsonb, %L::jsonb, %L::jsonb)',
                   gen_random_uuid(), v_content::text, '[]'::jsonb,
                   format('[{"source_kind":"resumo","source_item_key":"i1","tax_modality":"comum","read_status":"identificado","document_value_cents":20,"net_treatment":"%s"}]', v_tratamento)));
    end loop;
end $$;

-- ---------------------------------------------------------------------------
-- 5. DML direto nao contorna as invariantes
-- ---------------------------------------------------------------------------
do $$
declare
    v_client uuid := 'd1000000-0000-0000-0000-0000000000a2';
    v_note uuid;
    v_cost uuid;
    v_soma_antes bigint;
begin
    select id into v_note from fiscal.notes where client_id = v_client;
    if v_note is null then
        perform fiscal.create_note_v3(
            v_client, pg_temp.content('A257-DIRECT', 100.00, 0.02), pg_temp.costs_sum(2));
        select id into v_note from fiscal.notes where client_id = v_client;
    end if;
    select id into v_cost from fiscal.note_cost_items where note_id = v_note order by item_key limit 1;
    v_soma_antes := fiscal.v3_note_cost_sum_cents(v_note);

    -- INSERT extra: soma de custos diverge no commit
    begin
        insert into fiscal.note_cost_items (
            owner_id, note_id, item_key, item_kind, original_label,
            read_status, financial_reconciliation_treatment,
            tax_cost_treatment, amount_cents)
        values ('00000000-0000-0000-0000-0000000000d1', v_note, 'extra',
                'folha', 'Extra', 'identificado', 'incluir',
                'pendente_validacao', 1);
        perform pg_temp.flush_deferred();
        raise exception 'FALHA A2.57.3: insert extra nao falhou';
    exception when others then
        if sqlstate not in ('23514', 'P0001', '23503', '23505') then
            raise exception 'FALHA A2.57.3: insert extra retornou %', sqlstate;
        end if;
    end;
    perform pg_temp.assert_eq(fiscal.v3_note_cost_sum_cents(v_note), v_soma_antes,
        'rollback do insert extra');

    -- DELETE de componente: soma/count/hash divergem
    begin
        delete from fiscal.note_cost_items where id = v_cost;
        perform pg_temp.flush_deferred();
        raise exception 'FALHA A2.57.3: delete de custo nao falhou';
    exception when others then
        if sqlstate not in ('23514', 'P0001', '23503', '23505') then
            raise exception 'FALHA A2.57.3: delete de custo retornou %', sqlstate;
        end if;
    end;
    perform pg_temp.assert_true(exists (select 1 from fiscal.note_cost_items where id = v_cost),
        'custo preservado apos delete bloqueado');

    -- Movimentacao de componente entre notas
    begin
        update fiscal.note_cost_items set note_id = (
            select id from fiscal.notes where id <> v_note limit 1)
         where id = v_cost and note_id = v_note;
        perform pg_temp.flush_deferred();
        raise exception 'FALHA A2.57.3: mover componente nao falhou';
    exception when others then
        if sqlstate not in ('23514', 'P0001', '23503', '23505') then
            raise exception 'FALHA A2.57.3: mover componente retornou %', sqlstate;
        end if;
    end;
    perform pg_temp.assert_true(exists (
        select 1 from fiscal.note_cost_items where id = v_cost and note_id = v_note),
        'componente permaneceu na nota original');
end $$;

-- INSERT direto de nota v3 com futuros e INSERT direto de v1 com importacao
do $$
declare
    v_content jsonb := pg_temp.content('A257-DIRECT-FUT', 100.00, 0.00,
                                       'day_trade_futuros');
    v_v1 jsonb;
begin
    perform pg_temp.expect_error_msg('insert direto v3 futuros', '23514',
        'mode=acoes_a_vista',
        format('insert into fiscal.notes (owner_id, client_id, note_lineage_id, broker_id, account_id, account_label_snapshot, mode, note_number, note_sheet, trade_date, source, source_import_id, status, version, gross_value, total_purchases, total_sales, total_costs, total_net, total_conference, irrf, irrf_day_trade, irrf_section_status, content, content_sha256, components_sha256, components_payload_sha256) values (%L,%L,%L,%L,%L,%L,%L,%L,1,%L,%L,%L,%L,1,%L,%L,%L,%L,%L,null,0,0,%L,%L::jsonb,%L,%L,%L)',
            '00000000-0000-0000-0000-0000000000d1', gen_random_uuid(), null,
            'd1000000-0000-0000-0000-000000000001',
            'd1000000-0000-0000-0000-000000000002', 'D1 A',
            'day_trade_futuros', 'A257-DIRECT-FUT', '2026-12-10',
            'manual', null, 'lancada', 100.00, 0.00, 100.00, 0.00, 100.00,
            'ausente', v_content::text, repeat('a',64), repeat('b',64), repeat('c',64)));

    perform pg_temp.expect_error_msg('insert direto v3 ticker desconhecido', '23514',
        'instrumento desconhecido',
        format('insert into fiscal.notes (owner_id, client_id, note_lineage_id, broker_id, account_id, account_label_snapshot, mode, note_number, note_sheet, trade_date, source, source_import_id, status, version, gross_value, total_purchases, total_sales, total_costs, total_net, total_conference, irrf, irrf_day_trade, irrf_section_status, content, content_sha256, components_sha256, components_payload_sha256) values (%L,%L,%L,%L,%L,%L,%L,%L,1,%L,%L,%L,%L,1,%L,%L,%L,%L,%L,null,0,0,%L,%L::jsonb,%L,%L,%L)',
            '00000000-0000-0000-0000-0000000000d1', gen_random_uuid(), null,
            'd1000000-0000-0000-0000-000000000001',
            'd1000000-0000-0000-0000-000000000002', 'D1 A',
            'acoes_a_vista', 'A257-DIRECT-UNK', '2026-12-10',
            'manual', null, 'lancada', 100.00, 0.00, 100.00, 0.00, 100.00,
            'ausente', pg_temp.content('A257-DIRECT-UNK', 100.00, 0.00,
                'acoes_a_vista', 'a_vista', 'comum', 'manual', null, 'ausente', 'XXXX3')::text,
            repeat('a',64), repeat('b',64), repeat('c',64)));

    v_v1 := jsonb_build_object(
        'schema','fiscal-nota-v1',
        'header', jsonb_build_object(
            'account_id','d1000000-0000-0000-0000-000000000002',
            'broker_id','d1000000-0000-0000-0000-000000000001',
            'mode','day_trade_futuros','note_number','A257-DIRECT-V1',
            'note_sheet',1,'trade_date','2026-12-10'),
        'summary', jsonb_build_object(
            'gross_value',100.00,'irrf',0.00,'irrf_day_trade',0.00,
            'total_conference',null,'total_costs',0.00,'total_net',100.00),
        'lines', jsonb_build_array(jsonb_build_object(
            'direction','C','fees',0.00,'gross_value',100.00,'irrf',0.00,
            'line_number',1,'modality','day_trade','price',100.00,
            'quantity',1,'side','venda','ticker','WINZ26')));
    perform pg_temp.expect_error_msg('insert direto v1 importacao', '23514',
        'source=manual',
        format('insert into fiscal.notes (owner_id, client_id, note_lineage_id, broker_id, account_id, mode, note_number, note_sheet, trade_date, source, source_import_id, status, version, gross_value, total_costs, total_net, irrf, irrf_day_trade, content, content_sha256) values (%L,%L,%L,%L,%L,%L,%L,1,%L,%L,%L,%L,1,%L,%L,%L,0,0,%L::jsonb,%L)',
            '00000000-0000-0000-0000-0000000000d1', gen_random_uuid(), null,
            'd1000000-0000-0000-0000-000000000001',
            'd1000000-0000-0000-0000-000000000002',
            'day_trade_futuros', 'A257-DIRECT-V1', '2026-12-10',
            'pdf_import', 'd1000000-0000-0000-0000-0000000000ff', 'lancada', 100.00, 0.00, 100.00,
            v_v1::text, repeat('a',64)));
end $$;

-- INSERT direto de trade v3 com mercado/taxa invalidos
do $$
declare
    v_content jsonb := pg_temp.content('A257-TRADE-BAD', 100.00, 0.00);
    v_note uuid;
    v_line uuid;
    v_lineage uuid;
begin
    begin
        insert into fiscal.notes (
            owner_id, client_id, note_lineage_id, broker_id, account_id,
            account_label_snapshot, mode, note_number, note_sheet, trade_date,
            source, source_import_id, status, version, gross_value, total_purchases,
            total_sales, total_costs, total_net, total_conference, irrf,
            irrf_day_trade, irrf_section_status, content, content_sha256,
            components_sha256, components_payload_sha256)
        values (
            '00000000-0000-0000-0000-0000000000d1', gen_random_uuid(), null,
            'd1000000-0000-0000-0000-000000000001',
            'd1000000-0000-0000-0000-000000000002', 'D1 A', 'acoes_a_vista',
            'A257-TRADE-BAD', 1, '2026-12-10', 'manual', null, 'lancada', 1,
            100.00, 0.00, 100.00, 0.00, 100.00, null, 0, 0, 'ausente',
            v_content,
            fiscal.note_content_hash(v_content),
            fiscal.v3_components_hash('[]','[]','[]','[]','[]','[]','[]'),
            fiscal.v3_components_hash('[]','[]','[]','[]','[]','[]','[]'))
        returning id into v_note;
        select (value->>'client_line_id')::uuid into v_line
          from jsonb_array_elements(v_content->'lines');
        select (value->>'line_lineage_id')::uuid into v_lineage
          from jsonb_array_elements(v_content->'lines');
        perform pg_temp.expect_error_msg('trade v3 com market futuro', '22023',
            'Classificacao/mercado/tempo',
            format('insert into fiscal.trades (owner_id, account_id, instrument_id, trade_date, executed_at, side, quantity, price, gross_value, fees, irrf, modality, tax_modality, market, execution_ref, note_id, line_number, direction, client_line_id, line_lineage_id) values (%L,%L,(select id from fiscal.instruments where ticker=''PETR4''),%L,null,''venda'',1,100,100,0,0,null,''comum'',''futuro'',%L,%L,1,''C'',%L,%L)',
                '00000000-0000-0000-0000-0000000000d1',
                'd1000000-0000-0000-0000-000000000002', '2026-12-10',
                gen_random_uuid()::text, v_note, v_line, v_lineage));
        perform pg_temp.expect_error_msg('trade v3 com tax nao classificado', '22023',
            'Classificacao/mercado/tempo',
            format('insert into fiscal.trades (owner_id, account_id, instrument_id, trade_date, executed_at, side, quantity, price, gross_value, fees, irrf, modality, tax_modality, market, execution_ref, note_id, line_number, direction, client_line_id, line_lineage_id) values (%L,%L,(select id from fiscal.instruments where ticker=''PETR4''),%L,null,''venda'',1,100,100,0,0,null,''nao_classificado'',''a_vista'',%L,%L,1,''C'',%L,%L)',
                '00000000-0000-0000-0000-0000000000d1',
                'd1000000-0000-0000-0000-000000000002', '2026-12-10',
                gen_random_uuid()::text, v_note, v_line, v_lineage));
        raise exception 'A257_ROLLBACK' using errcode = 'P0001';
    exception when sqlstate 'P0001' then
        if sqlerrm <> 'A257_ROLLBACK' then
            raise;
        end if;
    end;
end $$;

-- GUC fiscal.v3_building nao permite UPDATE de campos financeiros
do $$
declare
    v_note uuid;
begin
    select id into v_note from fiscal.notes where client_id = 'd1000000-0000-0000-0000-0000000000a1';
    perform set_config('fiscal.v3_building', 'on', true);
    begin
        update fiscal.notes set total_costs = total_costs + 1 where id = v_note;
        raise exception 'FALHA A2.57.3: GUC permitiu alterar total_costs';
    exception when others then
        if sqlstate not in ('P0001', '23514') then
            raise exception 'FALHA A2.57.3: GUC retornou %', sqlstate;
        end if;
    end;
    perform set_config('fiscal.v3_building', '', true);
end $$;

-- ---------------------------------------------------------------------------
-- 6. Privilégios e RLS
-- ---------------------------------------------------------------------------
do $$
begin
    perform pg_temp.assert_true(
        has_function_privilege('authenticated',
            'fiscal.create_note_v3(uuid,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,uuid,text,jsonb)',
            'EXECUTE'), 'authenticated executa o wrapper');
    perform pg_temp.assert_true(
        not has_function_privilege('authenticated',
            'fiscal.create_note_v3_impl(uuid,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,uuid,text,jsonb)',
            'EXECUTE'), 'authenticated nao executa a implementacao');
    perform pg_temp.assert_true(
        not has_table_privilege('authenticated', 'fiscal.note_cost_items', 'INSERT'),
        'authenticated sem INSERT direto em custos');
    perform pg_temp.assert_true(
        not has_table_privilege('authenticated', 'fiscal.note_irrf', 'INSERT'),
        'authenticated sem INSERT direto em IRRF');
    perform pg_temp.assert_true(
        not has_table_privilege('anon', 'fiscal.notes', 'SELECT'),
        'anon sem SELECT em notes');
end $$;

-- owner D2 para provar RLS
do $$
begin
    perform set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000d2', true);
    insert into fiscal.brokers (id, owner_id, name)
    values ('d2000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-0000000000d2', 'Corretora D2');
    insert into fiscal.accounts (id, owner_id, broker_id, label)
    values ('d2000000-0000-0000-0000-000000000002', '00000000-0000-0000-0000-0000000000d2',
            'd2000000-0000-0000-0000-000000000001', 'Conta D2');
end $$;

do $$
declare
    v_content jsonb;
begin
    v_content := jsonb_build_object(
        'schema','fiscal-nota-v3',
        'header', jsonb_build_object(
            'account_id','d2000000-0000-0000-0000-000000000002',
            'account_label','D2','broker_id','d2000000-0000-0000-0000-000000000001',
            'irrf_section_status','ausente','market','a_vista','mode','acoes_a_vista',
            'note_lineage_id',null,'note_number','A257-D2','note_sheet',1,
            'source','manual','source_import_id',null,'trade_date','2026-12-10'),
        'summary', jsonb_build_object(
            'gross_value',100.00,'total_conference',null,'total_costs',0.00,
            'total_net',100.00,'total_purchases',0.00,'total_sales',100.00),
        'lines', jsonb_build_array(jsonb_build_object(
            'client_line_id',gen_random_uuid()::text,'direction','C','executed_at',null,
            'execution_time_status','nao_informada','gross_value',100.00,
            'line_lineage_id',gen_random_uuid()::text,'line_number',1,'lot_type',null,
            'market','a_vista','modality_original','comum','operational_strategy','swing_trade',
            'position_group_key',null,'price',100.00,'quantity',1,'side','venda',
            'supersedes_line_id',null,'tax_modality','comum','ticker','PETR4')));
    perform fiscal.create_note_v3(gen_random_uuid(), v_content);
end $$;

select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000d1', true);
set local role authenticated;
select 1 / (case when count(*) > 0 then 1 else 0 end) as rls_owner_d1
  from fiscal.notes;
select 1 / (case when count(*) = 0 then 1 else 0 end) as rls_sem_nota_d2
  from fiscal.notes
 where owner_id = '00000000-0000-0000-0000-0000000000d2';

-- Cliente autenticado nao atualiza hash de componentes nem com GUC ligado.
select set_config('fiscal.v3_building', 'on', true);
do $$
begin
    begin
        update fiscal.notes
           set components_sha256 = repeat('f', 64)
         where client_id = 'd1000000-0000-0000-0000-0000000000a1';
        raise exception 'FALHA A2.57.3: cliente atualizou hash de componentes';
    exception when insufficient_privilege then
        raise notice 'OK: cliente sem UPDATE em components_sha256';
    end;
end $$;
select set_config('fiscal.v3_building', '', true);
reset role;

-- ---------------------------------------------------------------------------
-- 7. Compatibilidade v2 (futuros explicitos permanecem legados)
-- ---------------------------------------------------------------------------
do $$
declare
    v_v1 jsonb := jsonb_build_object(
        'schema','fiscal-nota-v1',
        'header', jsonb_build_object(
            'account_id','d1000000-0000-0000-0000-000000000002',
            'broker_id','d1000000-0000-0000-0000-000000000001',
            'mode','day_trade_futuros','note_number','A257-V2-FUT',
            'note_sheet',1,'trade_date','2026-12-10'),
        'summary', jsonb_build_object(
            'gross_value',100.00,'irrf',0.00,'irrf_day_trade',0.00,
            'total_conference',null,'total_costs',0.00,'total_net',100.00),
        'lines', jsonb_build_array(jsonb_build_object(
            'direction','C','fees',0.00,'gross_value',100.00,'irrf',0.00,
            'line_number',1,'modality','day_trade','price',100.00,
            'quantity',1,'side','venda','ticker','WINZ26')));
    v_r jsonb;
begin
    v_r := fiscal.create_note(
        gen_random_uuid(), v_v1);
    perform pg_temp.assert_true(v_r->>'status' = 'created', 'v2 cria futuros');
    perform pg_temp.assert_eq(
        (select n.mode from fiscal.notes n where n.client_id = (v_r->>'client_id')::uuid),
        'day_trade_futuros'::text, 'v2 preserva mode futuros');
    perform pg_temp.assert_eq(
        (select t.modality from fiscal.trades t where t.note_id = (v_r->>'id')::uuid),
        'day_trade'::text, 'v2 preserva modalidade day_trade');
end $$;

\echo 'A2.57.3: todos os testes da Migration 11 passaram'
rollback;
