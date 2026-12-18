-- Testes funcionais da Migration 16.
-- Pré-condição: executar fiscal_migration_16_fixture.sql e a migration proposta
-- em um banco PostgreSQL descartável, na mesma sessão/banco.
\set ON_ERROR_STOP on

-- A migration preserva os dados legados e define creation_reason vazio para eles.
do $$
begin
    if not exists (
        select 1 from fiscal.credit_lots
        where origin_year=2025 and client_id is null and creation_reason=''
    ) then
        raise exception 'Compatibilidade de lote legado falhou.';
    end if;
end;
$$;

-- A RPC exige identidade autenticada; owner sempre vem de auth.uid().
do $$
declare v_rejected boolean := false;
begin
    perform set_config('request.jwt.claim.sub','',false);
    begin
        perform fiscal.create_credit_lot_v1(
            'abababab-abab-4bab-8bab-abababababab',
            'prejuizo','day_trade','acao','a_vista',
            2026,null,10.00,0.00,'relato_operador',
            'Referência','Motivo',date '2026-03-02'
        );
    exception when insufficient_privilege then
        v_rejected := true;
    end;
    if not v_rejected then raise exception 'RPC aceitou sessão sem usuário.'; end if;
    perform set_config('request.jwt.claim.sub','11111111-1111-4111-8111-111111111111',false);
end;
$$;

-- A RPC cria lote e movimentos iniciais atomicamente; replay não duplica.
do $$
declare
    v_result jsonb;
    v_credit uuid;
    v_movements integer;
    v_balance numeric(18,2);
begin
    perform set_config('request.jwt.claim.sub','11111111-1111-4111-8111-111111111111',false);

    v_result := fiscal.create_credit_lot_v1(
        'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
        'prejuizo','day_trade','acao','a_vista',
        2026,null,100.00,30.00,'relato_operador',
        E' \tReferência legada \r\n',
        E'\tJustificativa inicial \n',
        date '2026-03-02'
    );
    if (v_result->>'idempotent')::boolean then
        raise exception 'A primeira inclusão foi marcada como replay.';
    end if;
    v_credit := (v_result->>'credit_id')::uuid;

    select count(*) into v_movements
    from fiscal.credit_movements where credit_id=v_credit;
    select sum(delta) into v_balance
    from fiscal.credit_movements where credit_id=v_credit;
    if v_movements <> 2 or v_balance <> 70.00 then
        raise exception 'Criação inicial/compensação incorreta: movimentos %, saldo %.',
            v_movements,v_balance;
    end if;

    if (select source_reference from fiscal.credit_lots where id=v_credit)
        <> 'Referência legada' then
        raise exception 'Whitespace da referência não foi normalizado.';
    end if;
    if (select creation_reason from fiscal.credit_lots where id=v_credit)
        <> 'Justificativa inicial' then
        raise exception 'Whitespace da justificativa não foi normalizado.';
    end if;

    -- Um ajuste comum posterior não pode confundir a chave da compensação original.
    insert into fiscal.credit_movements(
        owner_id,credit_id,kind,delta,occurred_on,reason,created_by
    ) values (
        auth.uid(),v_credit,'ajuste',-5.00,date '2026-04-01',
        'Ajuste posterior',auth.uid()
    );

    v_result := fiscal.create_credit_lot_v1(
        'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
        'prejuizo','day_trade','acao','a_vista',
        2026,null,100.00,30.00,'relato_operador',
        E'   Referência legada ',E'Justificativa inicial  ',date '2026-03-02'
    );
    if not (v_result->>'idempotent')::boolean
       or (v_result->>'credit_id')::uuid <> v_credit then
        raise exception 'Replay idempotente não retornou o lote original.';
    end if;

    select count(*) into v_movements
    from fiscal.credit_movements where credit_id=v_credit;
    select sum(delta) into v_balance
    from fiscal.credit_movements where credit_id=v_credit;
    if v_movements <> 3 or v_balance <> 65.00 then
        raise exception 'Replay duplicou movimentos ou alterou saldo: %, %.',
            v_movements,v_balance;
    end if;
end;
$$;

-- Reuso de client_id com payload diferente e criação de outro lote no mesmo ano
-- são recusados, inclusive quando o segundo pedido traz uma chave diferente.
do $$
declare
    v_rejected boolean;
begin
    perform set_config('request.jwt.claim.sub','11111111-1111-4111-8111-111111111111',false);
    v_rejected := false;
    begin
        perform fiscal.create_credit_lot_v1(
            'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
            'prejuizo','day_trade','acao','a_vista',
            2026,null,101.00,30.00,'relato_operador',
            'Referência legada','Justificativa inicial',date '2026-03-02'
        );
    exception when unique_violation then
        v_rejected := true;
    end;
    if not v_rejected then raise exception 'Replay com conteúdo divergente foi aceito.'; end if;

    v_rejected := false;
    begin
        perform fiscal.create_credit_lot_v1(
            'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
            'prejuizo','day_trade','acao','a_vista',
            2026,null,200.00,0.00,'relato_operador',
            'Outra referência','Outra justificativa',date '2026-03-02'
        );
    exception when unique_violation then
        v_rejected := true;
    end;
    if not v_rejected then raise exception 'Dois lotes do mesmo owner/ano foram aceitos.'; end if;
end;
$$;

-- O índice único é uma defesa final, mesmo fora do fluxo RPC.
do $$
declare v_rejected boolean := false;
begin
    perform set_config('request.jwt.claim.sub','11111111-1111-4111-8111-111111111111',false);
    begin
        insert into fiscal.credit_lots (
            owner_id,kind,modality,asset_category,market,origin_year,
            original_amount,source_kind,source_reference
        ) values (
            auth.uid(),'prejuizo','day_trade','acao','a_vista',2026,
            200.00,'relato_operador','Tentativa por caminho alternativo'
        );
    exception when unique_violation then
        v_rejected := true;
    end;
    if not v_rejected then raise exception 'Índice único não bloqueou lote duplicado.'; end if;
end;
$$;

-- Outro proprietário pode ter o mesmo ano.
do $$
declare v_result jsonb;
begin
    perform set_config('request.jwt.claim.sub','22222222-2222-4222-8222-222222222222',false);
    v_result := fiscal.create_credit_lot_v1(
        'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
        'prejuizo','day_trade','acao','a_vista',
        2026,null,50.00,0.00,'relato_operador',
        'Origem do segundo proprietário','Sem compensação inicial',date '2026-03-02'
    );
    if (v_result->>'idempotent')::boolean then
        raise exception 'Outro proprietário não criou seu próprio lote.';
    end if;
end;
$$;

-- Datas infinitas e textos compostos só por tab/newline são recusados.
do $$
declare v_rejected boolean;
begin
    perform set_config('request.jwt.claim.sub','11111111-1111-4111-8111-111111111111',false);
    v_rejected := false;
    begin
        perform fiscal.create_credit_lot_v1(
            'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
            'prejuizo','day_trade','acao','a_vista',
            2027,null,50.00,0.00,'relato_operador',
            'Referência válida','Motivo válido','infinity'::date
        );
    exception when sqlstate '22023' then v_rejected := true;
    end;
    if not v_rejected then raise exception 'Data infinity foi aceita.'; end if;

    v_rejected := false;
    begin
        perform fiscal.create_credit_lot_v1(
            'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
            'prejuizo','day_trade','acao','a_vista',
            2027,null,50.00,0.00,'relato_operador',
            E' \t\r\n ','Motivo válido',date '2026-03-02'
        );
    exception when sqlstate '22023' then v_rejected := true;
    end;
    if not v_rejected then raise exception 'Referência só com whitespace foi aceita.'; end if;

    v_rejected := false;
    begin
        perform fiscal.create_credit_lot_v1(
            'ffffffff-ffff-4fff-8fff-ffffffffffff',
            'prejuizo','day_trade','acao','a_vista',
            2027,null,50.00,0.00,'relato_operador',
            'Referência válida',E'\t\r\n ',date '2026-03-02'
        );
    exception when sqlstate '22023' then v_rejected := true;
    end;
    if not v_rejected then raise exception 'Justificativa só com whitespace foi aceita.'; end if;

    -- Unicode WhiteSpace também precisa corresponder a String.trim() do frontend.
    v_rejected := false;
    begin
        perform fiscal.create_credit_lot_v1(
            'abababab-abab-4bab-8bab-abababababab',
            'prejuizo','day_trade','acao','a_vista',
            2027,null,50.00,0.00,'relato_operador',
            pg_catalog.chr(160) || pg_catalog.chr(65279),
            'Motivo válido',date '2026-03-02'
        );
    exception when sqlstate '22023' then v_rejected := true;
    end;
    if not v_rejected then raise exception 'Referência só com NBSP/BOM foi aceita.'; end if;

    v_rejected := false;
    begin
        perform fiscal.create_credit_lot_v1(
            'cdcdcdcd-cdcd-4dcd-8dcd-cdcdcdcdcdcd',
            'prejuizo','day_trade','acao','a_vista',
            2027,null,50.00,0.00,'relato_operador',
            'Referência válida',
            pg_catalog.chr(160) || pg_catalog.chr(65279),
            date '2026-03-02'
        );
    exception when sqlstate '22023' then v_rejected := true;
    end;
    if not v_rejected then raise exception 'Justificativa só com NBSP/BOM foi aceita.'; end if;
end;
$$;

-- Falha ao inserir a compensação deve reverter lote e inclusão inicial.
create or replace function fiscal.test_fail_initial_adjustment()
returns trigger language plpgsql
as $$
begin
    if current_setting('test.fail_adjustment',true) = 'on' and new.kind='ajuste' then
        raise exception 'Falha de teste na compensação.';
    end if;
    return new;
end;
$$;
create trigger aaa_test_fail_initial_adjustment
before insert on fiscal.credit_movements
for each row execute function fiscal.test_fail_initial_adjustment();

do $$
declare v_failed boolean := false;
begin
    perform set_config('request.jwt.claim.sub','11111111-1111-4111-8111-111111111111',false);
    perform set_config('test.fail_adjustment','on',false);
    begin
        perform fiscal.create_credit_lot_v1(
            '12121212-1212-4121-8121-121212121212',
            'prejuizo','day_trade','acao','a_vista',
            2027,null,80.00,20.00,'relato_operador',
            'Rollback','Teste de atomicidade',date '2026-03-02'
        );
    exception when raise_exception then
        v_failed := true;
    end;
    perform set_config('test.fail_adjustment','off',false);
    if not v_failed then raise exception 'Falha forçada de compensação não foi observada.'; end if;
    if exists (
        select 1 from fiscal.credit_lots
        where owner_id=auth.uid() and origin_year=2027
    ) or exists (
        select 1 from fiscal.credit_movements m
        join fiscal.credit_lots l on l.id=m.credit_id
        where l.owner_id=auth.uid() and l.origin_year=2027
    ) then
        raise exception 'Rollback deixou lote ou movimento parcial.';
    end if;
end;
$$;

drop trigger aaa_test_fail_initial_adjustment on fiscal.credit_movements;
drop function fiscal.test_fail_initial_adjustment();

-- O INSERT direto foi removido; SELECT/UPDATE e RPC continuam disponíveis.
do $$
declare
    v_function oid;
begin
    select p.oid into v_function
    from pg_proc p join pg_namespace n on n.oid=p.pronamespace
    where n.nspname='fiscal' and p.proname='create_credit_lot_v1';

    if has_table_privilege('authenticated','fiscal.credit_lots','INSERT')
       or has_any_column_privilege('authenticated','fiscal.credit_lots','INSERT')
       or has_table_privilege('authenticated','fiscal.credit_movements','INSERT')
       or has_any_column_privilege('authenticated','fiscal.credit_movements','INSERT') then
        raise exception 'authenticated ainda possui INSERT direto.';
    end if;
    if not has_table_privilege('authenticated','fiscal.credit_lots','SELECT')
       or not has_table_privilege('authenticated','fiscal.credit_lots','UPDATE')
       or not has_table_privilege('authenticated','fiscal.credit_movements','SELECT') then
        raise exception 'Permissões de leitura/atualização esperadas foram removidas.';
    end if;
    if not has_function_privilege('authenticated',v_function,'EXECUTE')
       or has_function_privilege('anon',v_function,'EXECUTE') then
        raise exception 'Privilégios da RPC incorretos.';
    end if;
    if not (select prosecdef from pg_proc where oid=v_function) then
        raise exception 'RPC deixou de ser SECURITY DEFINER.';
    end if;
end;
$$;

-- Homologação continua atualizável pelo proprietário com evidência distinta.
select set_config('request.jwt.claim.sub','11111111-1111-4111-8111-111111111111',false);
set role authenticated;
update fiscal.credit_lots
set status='homologado',
    requires_analysis=false,
    evidence_reference='Extrato independente conferido'
where client_id='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
reset role;

do $$
begin
    if not exists (
        select 1 from fiscal.credit_lots
        where client_id='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
          and status='homologado' and requires_analysis=false
          and evidence_reference='Extrato independente conferido'
    ) then
        raise exception 'Atualização/homologação legítima foi bloqueada.';
    end if;
end;
$$;

-- Justificativa de criação permanece imutável após a inclusão inicial.
do $$
declare v_rejected boolean := false;
begin
    begin
        update fiscal.credit_lots
        set creation_reason='tentativa de adulterar origem'
        where client_id='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    exception when raise_exception then
        v_rejected := true;
    end;
    if not v_rejected then raise exception 'creation_reason foi alterada depois da criação.'; end if;

    v_rejected := false;
    begin
        update fiscal.credit_lots
        set owner_id='22222222-2222-4222-8222-222222222222'
        where client_id='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    exception when raise_exception then
        v_rejected := true;
    end;
    if not v_rejected then raise exception 'owner_id foi alterado depois da criação.'; end if;
end;
$$;

-- Marcador interno só pode ser usado pelo ajuste inicial do mesmo lote.
do $$
declare v_rejected boolean := false;
begin
    begin
        insert into fiscal.credit_movements(
            owner_id,credit_id,kind,delta,occurred_on,reason,created_by,
            initial_compensation_client_id
        )
        select owner_id,id,'ajuste',-1.00,date '2026-04-02',
               'Marcador indevido',owner_id,
               'abababab-abab-4bab-8bab-abababababab'
        from fiscal.credit_lots
        where client_id='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    exception when raise_exception then
        v_rejected := true;
    end;
    if not v_rejected then raise exception 'Marcador de compensação foi usado em lote diferente.'; end if;
end;
$$;

-- Ledger de movimentos permanece append-only.
do $$
declare v_rejected boolean := false;
begin
    begin
        update fiscal.credit_movements
        set reason='tentativa de alteração'
        where initial_compensation_client_id='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    exception when integrity_constraint_violation then
        v_rejected := true;
    end;
    if not v_rejected then raise exception 'Movimento append-only foi alterado.'; end if;
end;
$$;

select 'Migration 16 integration tests: PASS' as result;
