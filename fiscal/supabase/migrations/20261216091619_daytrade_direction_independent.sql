-- Migration 16: side (compra/venda) e direction (D/C) independentes
-- somente para linhas vinculadas a notas Day Trade/Futuros.
--
-- O CHECK global da Migration 06 assumia compra=D e venda=C. Essa
-- correspondencia nao e valida para as notas Clear de futuros: side e
-- direction sao campos independentes da linha original.
--
-- Para linhas avulsas (note_id NULL), preserva-se a regra historica.
-- Para notas Acoes a Vista, a regra continua protegida pelo trigger abaixo.
-- Para Day Trade/Futuros, direction preserva D/C sem inferencia a partir de side.

alter table fiscal.trades
    drop constraint if exists trades_direction_side;

alter table fiscal.trades
    add constraint trades_direction_side
    check (
        direction is null
        or note_id is not null
        or (side = 'compra' and direction = 'D')
        or (side = 'venda' and direction = 'C')
    );

create or replace function fiscal.guard_trade_direction_note_mode()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
declare
    v_mode text;
begin
    if new.note_id is null then
        return new;
    end if;

    if auth.uid() is null
       or new.owner_id is distinct from auth.uid() then
        raise exception 'Linha so pode ser validada no contexto do proprio operador.'
            using errcode = '42501';
    end if;

    select n.mode
      into v_mode
      from fiscal.notes n
     where n.id = new.note_id
       and n.owner_id = auth.uid();

    if not found then
        raise exception 'Nota da linha nao existe para este operador.'
            using errcode = '42501';
    end if;

    -- Acoes a Vista conserva a semantica historica; somente a modalidade
    -- Day Trade/Futuros permite side e D/C independentes.
    if v_mode = 'acoes_a_vista'
       and not (
           (new.side = 'compra' and new.direction = 'D')
           or (new.side = 'venda' and new.direction = 'C')
       ) then
        raise exception 'Linha Acoes a Vista exige compra/D ou venda/C.'
            using errcode = '23514';
    end if;

    return new;
end;
$$;

revoke all on function fiscal.guard_trade_direction_note_mode() from public;
revoke all on function fiscal.guard_trade_direction_note_mode() from anon;
revoke all on function fiscal.guard_trade_direction_note_mode() from authenticated;

drop trigger if exists trades_direction_note_mode_guard on fiscal.trades;
create trigger trades_direction_note_mode_guard
    before insert or update of side, direction, note_id, owner_id on fiscal.trades
    for each row execute function fiscal.guard_trade_direction_note_mode();

comment on constraint trades_direction_side on fiscal.trades is
    'Linhas avulsas preservam compra/D e venda/C; linhas vinculadas a notas sao validadas conforme a modalidade da nota.';
comment on function fiscal.guard_trade_direction_note_mode() is
    'Preserva compra/D e venda/C em Acoes a Vista; permite side e D/C independentes somente em notas Day Trade/Futuros.';
