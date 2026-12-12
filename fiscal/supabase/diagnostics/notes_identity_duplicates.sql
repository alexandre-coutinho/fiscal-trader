-- Diagnostico read-only de duplicidades que impediriam notes_identity_uq.
-- Executar em copia descartavel ANTES de aplicar a Migration 09.
-- Nao deduplica, nao altera contas e nao grava nada.

select
    owner_id,
    broker_id,
    account_id,
    trade_date,
    note_number,
    note_sheet,
    count(*)::bigint as note_count,
    array_agg(id order by created_at) as note_ids,
    array_agg(client_id order by created_at) as client_ids
from fiscal.notes
where status = 'lancada'
  and account_id is not null
group by owner_id, broker_id, account_id, trade_date, note_number, note_sheet
having count(*) > 1
order by owner_id, broker_id, account_id, trade_date, note_number, note_sheet;
