-- Integracao da Migration 17 em banco PostgreSQL descartavel.
-- Pre-condicao: aplicar migrations 01-17 no banco local de teste.
-- Executar como role com permissao para criar fixtures; todo o teste sofre ROLLBACK.
\set ON_ERROR_STOP on
begin;

insert into fiscal.documents (
    id, owner_id, kind, original_filename, storage_path, sha256,
    byte_size, mime_type, status
) values
(
    '17171717-1717-4171-8171-171717171701',
    '11111111-1111-4111-8111-111111111111',
    'declaracao_irpf', 'dirpf-fixture.pdf',
    '11111111-1111-4111-8111-111111111111/m17-dirpf-fixture.pdf',
    repeat('1', 64), 100, 'application/pdf', 'validado'
),
(
    '17171717-1717-4171-8171-171717171702',
    '22222222-2222-4222-8222-222222222222',
    'declaracao_irpf', 'dirpf-outro-owner.pdf',
    '22222222-2222-4222-8222-222222222222/m17-dirpf-outro-owner.pdf',
    repeat('2', 64), 100, 'application/pdf', 'validado'
);

insert into fiscal.document_imports (
    id, owner_id, document_id, parser, parser_version, status,
    rows_read, rows_accepted, rows_rejected, finished_at
) values (
    '17171717-1717-4171-8171-171717171711',
    '11111111-1111-4111-8111-111111111111',
    '17171717-1717-4171-8171-171717171701',
    'irpf-fixture', '1.0.0', 'concluida', 2, 2, 0, now()
);

set local role authenticated;
select set_config('request.jwt.claim.sub', '11111111-1111-4111-8111-111111111111', true);

-- Dois itens semanticos distintos do mesmo documento e do mesmo ano coexistem.
do $$
declare
    v_a jsonb;
    v_b jsonb;
    v_replay jsonb;
    v_id_a uuid;
    v_id_b uuid;
    v_count integer;
    v_balance numeric(18,2);
begin
    v_a := fiscal.create_credit_lot_v2(
        '17171717-1717-4171-8171-171717171721',
        'prejuizo', 'day_trade', 'acao', 'a_vista',
        2024, null, 125000, 'declaracao_irpf',
        'DIRPF exercicio 2025 - item A', 'Saldo de prejuizo item A',
        date '2025-04-15',
        '17171717-1717-4171-8171-171717171701',
        '17171717-1717-4171-8171-171717171711',
        'dirpf|2025|day_trade|prejuizo_acumulado|item-a',
        false
    );
    v_id_a := (v_a->>'credit_id')::uuid;

    v_b := fiscal.create_credit_lot_v2(
        '17171717-1717-4171-8171-171717171722',
        'prejuizo', 'day_trade', 'acao', 'a_vista',
        2024, null, 200000, 'declaracao_irpf',
        'DIRPF exercicio 2025 - item B', 'Saldo de prejuizo item B',
        date '2025-04-15',
        '17171717-1717-4171-8171-171717171701',
        '17171717-1717-4171-8171-171717171711',
        'dirpf|2025|day_trade|prejuizo_acumulado|item-b',
        false
    );
    v_id_b := (v_b->>'credit_id')::uuid;

    if v_id_a = v_id_b then
        raise exception 'Itens distintos foram unidos indevidamente.';
    end if;
    if (select source_item_key from fiscal.credit_lots where id = v_id_a) <> 'dirpf|2025|day_trade|prejuizo_acumulado|item-a'
       or (select source_import_id from fiscal.credit_lots where id = v_id_a)
          <> '17171717-1717-4171-8171-171717171711'::uuid then
        raise exception 'source_item_key/source_import_id nao foram persistidos.';
    end if;
    if (select count(*) from fiscal.credit_lots
         where owner_id = auth.uid() and origin_year = 2024) <> 2 then
        raise exception 'Dois lotes independentes do mesmo ano nao coexistiram.';
    end if;

    v_replay := fiscal.create_credit_lot_v2(
        '17171717-1717-4171-8171-171717171721',
        'prejuizo', 'day_trade', 'acao', 'a_vista',
        2024, null, 125000, 'declaracao_irpf',
        'DIRPF exercicio 2025 - item A', 'Saldo de prejuizo item A',
        date '2025-04-15',
        '17171717-1717-4171-8171-171717171701',
        '17171717-1717-4171-8171-171717171711',
        'dirpf|2025|day_trade|prejuizo_acumulado|item-a',
        false
    );
    if not (v_replay->>'idempotent')::boolean
       or (v_replay->>'credit_id')::uuid <> v_id_a then
        raise exception 'Replay identico nao retornou o lote original.';
    end if;

    select count(*), sum(delta)
      into v_count, v_balance
      from fiscal.credit_movements
     where credit_id = v_id_a;
    if v_count <> 1 or v_balance <> 1250.00 then
        raise exception 'Replay criou movimento extra ou saldo incorreto.';
    end if;

    -- Mesmo client_id com payload divergente deve conflitar sem mutacao.
    begin
        perform fiscal.create_credit_lot_v2(
            '17171717-1717-4171-8171-171717171721',
            'prejuizo', 'day_trade', 'acao', 'a_vista',
            2024, null, 125001, 'declaracao_irpf',
            'DIRPF exercicio 2025 - item A', 'Saldo de prejuizo item A',
            date '2025-04-15',
            '17171717-1717-4171-8171-171717171701',
            '17171717-1717-4171-8171-171717171711',
            'dirpf|2025|day_trade|prejuizo_acumulado|item-a',
            false
        );
        raise exception 'Payload divergente foi aceito.';
    exception when unique_violation then
        null;
    end;
end;
$$;

-- A mesma identidade documental nao pode ser materializada duas vezes com outro client_id.
do $$
declare v_rejected boolean := false;
begin
    begin
        perform fiscal.create_credit_lot_v2(
            '17171717-1717-4171-8171-171717171729',
            'prejuizo', 'day_trade', 'acao', 'a_vista',
            2024, null, 125000, 'declaracao_irpf',
            'DIRPF exercicio 2025 - item A', 'Saldo de prejuizo item A',
            date '2025-04-15',
            '17171717-1717-4171-8171-171717171701',
            '17171717-1717-4171-8171-171717171711',
            'dirpf|2025|day_trade|prejuizo_acumulado|item-a', false
        );
    exception when unique_violation then
        v_rejected := true;
    end;
    if not v_rejected then
        raise exception 'source_item_key duplicada foi aceita.';
    end if;
end;
$$;
-- Ano desconhecido e persistido como NULL; mes sem ano nao e permitido.
do $$
declare
    v_result jsonb;
    v_id uuid;
    v_rejected boolean := false;
begin
    v_result := fiscal.create_credit_lot_v2(
        '17171717-1717-4171-8171-171717171731',
        'prejuizo', 'day_trade', 'acao', 'a_vista',
        null, null, 77700, 'relato_operador',
        'Prejuizo anterior sem ano', 'Ano ainda nao comprovado',
        date '2026-12-20'
    );
    v_id := (v_result->>'credit_id')::uuid;
    if (select origin_year from fiscal.credit_lots where id = v_id) is not null
       or (select origin_month from fiscal.credit_lots where id = v_id) is not null
       or not (select requires_analysis from fiscal.credit_lots where id = v_id) then
        raise exception 'Ano desconhecido nao ficou pendente com periodo nulo.';
    end if;

    begin
        perform fiscal.create_credit_lot_v2(
            '17171717-1717-4171-8171-171717171732',
            'prejuizo', 'day_trade', 'acao', 'a_vista',
            null, 5, 77700, 'relato_operador',
            'Periodo impossivel', 'Mes sem ano',
            date '2026-12-20'
        );
    exception when invalid_parameter_value then
        v_rejected := true;
    end;
    if not v_rejected then
        raise exception 'Mes sem ano foi aceito.';
    end if;
end;
$$;

-- Possivel duplicidade manual: alerta nao grava; aceite explicito grava e registra revisao.
do $$
declare
    v_first jsonb;
    v_warning jsonb;
begin
    v_first := fiscal.create_credit_lot_v2(
        '17171717-1717-4171-8171-171717171741',
        'prejuizo', 'comum', 'acao', 'a_vista',
        2023, null, 88800, 'relato_operador',
        'Registro manual original', 'Conferencia manual',
        date '2026-12-20'
    );
    v_warning := fiscal.create_credit_lot_v2(
        '17171717-1717-4171-8171-171717171742',
        'prejuizo', 'comum', 'acao', 'a_vista',
        2023, null, 88800, 'relato_operador',
        'Registro manual possivelmente repetido', 'Conferencia manual',
        date '2026-12-20'
    );
    if not (v_warning->>'confirmation_required')::boolean
       or jsonb_array_length(v_warning->'semantic_duplicate_warning') = 0
       or v_warning ? 'credit_id' then
        raise exception 'Alerta manual nao foi devolvido sem inclusao.';
    end if;
    if exists (
        select 1 from fiscal.credit_lots
         where owner_id = auth.uid()
           and client_id = '17171717-1717-4171-8171-171717171742'
    ) then
        raise exception 'Alerta manual criou lote antes do aceite.';
    end if;
end;
$$;

-- A reserva e interna: verificar como postgres, nunca conceder SELECT a authenticated.
reset role;
do $$
begin
    if not exists (
        select 1 from fiscal.credit_lot_create_confirmations
         where owner_id = '11111111-1111-4111-8111-111111111111'::uuid
           and client_id = '17171717-1717-4171-8171-171717171742'
           and payload_fingerprint_version = 'credit-lot-create:v1'
    ) then
        raise exception 'Tentativa aguardando aceite nao reservou fingerprint.';
    end if;
end;
$$;
set local role authenticated;

do $$
declare
    v_confirmed jsonb;
    v_id uuid;
    v_review boolean;
    v_movement_count integer;
    v_rejected boolean := false;
begin
    begin
        perform fiscal.create_credit_lot_v2(
            '17171717-1717-4171-8171-171717171742',
            'prejuizo', 'comum', 'acao', 'a_vista',
            2023, null, 88801, 'relato_operador',
            'Registro manual possivelmente repetido', 'Conferencia manual',
            date '2026-12-20'
        );
    exception when unique_violation then
        v_rejected := true;
    end;
    if not v_rejected then
        raise exception 'Payload divergente assumiu client_id reservado.';
    end if;
    select count(*) into v_movement_count
      from fiscal.credit_movements m
      join fiscal.credit_lots l on l.id = m.credit_id
     where l.owner_id = auth.uid()
       and l.client_id = '17171717-1717-4171-8171-171717171741';
    if v_movement_count <> 1 then
        raise exception 'Alerta manual alterou o primeiro lote.';
    end if;
    v_confirmed := fiscal.create_credit_lot_v2(
        '17171717-1717-4171-8171-171717171742',
        'prejuizo', 'comum', 'acao', 'a_vista',
        2023, null, 88800, 'relato_operador',
        'Registro manual possivelmente repetido', 'Conferencia manual',
        date '2026-12-20',
        null, null, null, true
    );
    v_id := (v_confirmed->>'credit_id')::uuid;
    select manual_duplicate_review into v_review
      from fiscal.credit_lots where id = v_id;
    if not v_review
       or jsonb_array_length((select semantic_duplicate_warning
                               from fiscal.credit_lots where id = v_id)) = 0 then
        raise exception 'Aceite do alerta nao foi persistido para revisao.';
    end if;
end;
$$;

reset role;
do $$
begin
    if exists (
        select 1 from fiscal.credit_lot_create_confirmations
         where owner_id = '11111111-1111-4111-8111-111111111111'::uuid
           and client_id = '17171717-1717-4171-8171-171717171742'
    ) then
        raise exception 'Reserva de confirmacao nao foi consumida apos inclusao.';
    end if;
end;
$$;
set local role authenticated;

-- Documento de outro proprietario nao pode ser usado, mesmo com UUID conhecido.
do $$
declare
    v_rejected boolean := false;
begin
    begin
        perform fiscal.create_credit_lot_v2(
            '17171717-1717-4171-8171-171717171751',
            'prejuizo', 'day_trade', 'acao', 'a_vista',
            2024, null, 50000, 'declaracao_irpf',
            'Documento de outro owner', 'Teste de isolamento',
            date '2025-04-15',
            '17171717-1717-4171-8171-171717171702',
            null, null, false
        );
    exception when foreign_key_violation then
        v_rejected := true;
    end;
    if not v_rejected then
        raise exception 'Documento de outro proprietario foi aceito.';
    end if;
end;
$$;

-- A API antiga fica indisponivel; a nova RPC so e executavel por authenticated.
do $$
begin
    if has_function_privilege(
        'authenticated',
        'fiscal.create_credit_lot_v1(uuid,text,text,text,text,integer,integer,numeric,numeric,text,text,text,date)',
        'EXECUTE'
    ) then
        raise exception 'RPC v1 continua executavel por authenticated.';
    end if;
    if not has_function_privilege(
        'authenticated',
        'fiscal.create_credit_lot_v2(uuid,text,text,text,text,integer,integer,bigint,text,text,text,date,uuid,uuid,text,boolean)',
        'EXECUTE'
    ) then
        raise exception 'authenticated nao recebeu EXECUTE na RPC v2.';
    end if;
    if has_function_privilege(
        'anon',
        'fiscal.create_credit_lot_v2(uuid,text,text,text,text,integer,integer,bigint,text,text,text,date,uuid,uuid,text,boolean)',
        'EXECUTE'
    ) then
        raise exception 'anon recebeu EXECUTE na RPC v2.';
    end if;
    if has_table_privilege(
        'authenticated', 'fiscal.credit_lot_create_confirmations', 'SELECT'
    ) or has_table_privilege(
        'anon', 'fiscal.credit_lot_create_confirmations', 'SELECT'
    ) then
        raise exception 'Tabela interna de confirmacoes ficou acessivel pela API.';
    end if;
end;
$$;

rollback;
