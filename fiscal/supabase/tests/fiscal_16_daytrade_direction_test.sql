-- Migration 16: verificacao read-only das regras de side/direction.
-- Executar em clone PostgreSQL com a Migration 16 aplicada.
\set ON_ERROR_STOP on
\pset pager off

begin;

create or replace function pg_temp.assert_true(p_cond boolean, p_msg text)
returns void language plpgsql as $$
begin
    if p_cond is not true then
        raise exception 'ASSERT TRUE falhou: %', p_msg;
    end if;
end $$;

do $$
declare
    v_check text;
    v_function text;
    v_trigger boolean;
    v_trigger_def text;
begin
    select pg_get_constraintdef(c.oid)
      into v_check
      from pg_constraint c
     where c.conrelid = 'fiscal.trades'::regclass
       and c.conname = 'trades_direction_side';

    perform pg_temp.assert_true(
        v_check is not null
        and position('note_id IS NOT NULL' in upper(v_check)) > 0,
        'constraint permite D/C independente somente em linha vinculada a nota'
    );

    select pg_get_functiondef(
        'fiscal.guard_trade_direction_note_mode()'::regprocedure
    ) into v_function;

    perform pg_temp.assert_true(
        position('acoes_a_vista' in lower(v_function)) > 0
        and position('new.direction' in lower(v_function)) > 0,
        'trigger preserva a regra de Acoes a Vista'
    );

    select pg_get_triggerdef(t.oid)
      into v_trigger_def
      from pg_trigger t
     where t.tgrelid = 'fiscal.trades'::regclass
       and t.tgname = 'trades_direction_note_mode_guard'
       and not t.tgisinternal;

    v_trigger := v_trigger_def is not null
        and position('UPDATE OF SIDE, DIRECTION, NOTE_ID, OWNER_ID' in upper(v_trigger_def)) > 0;

    perform pg_temp.assert_true(v_trigger, 'trigger protege INSERT e UPDATE dos campos de direcao/vinculo');
end;
$$;

-- Exercita a mesma expressao do CHECK com linhas sinteticas:
-- side e D/C independentes em nota; regra antiga para linha avulsa.
create temporary table direction_rule (
    side text not null,
    direction text,
    note_id uuid,
    constraint direction_rule_check check (
        direction is null
        or note_id is not null
        or (side = 'compra' and direction = 'D')
        or (side = 'venda' and direction = 'C')
    )
);

insert into direction_rule values
    ('compra', 'C', gen_random_uuid()),
    ('venda', 'D', gen_random_uuid()),
    ('compra', 'D', null),
    ('venda', 'C', null);

do $$
declare
    v_rejected boolean := false;
begin
    begin
        insert into direction_rule values ('compra', 'C', null);
    exception when check_violation then
        v_rejected := true;
    end;
    perform pg_temp.assert_true(v_rejected, 'linha avulsa compra/C e rejeitada');
end;
$$;

rollback;
