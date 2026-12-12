-- A2.57.5.7 - rollback da Migration 12 somente no clone isolado.
-- Restaura as quatro permissoes revogadas e remove o registro local do ledger.
-- Nao executar no Supabase de producao.
begin;

grant execute on function fiscal.create_note(uuid, jsonb, uuid)
    to authenticated;

grant insert on table fiscal.notes, fiscal.trades
    to authenticated;

grant update on table fiscal.trades
    to authenticated;

grant update (irrf_section_status) on table fiscal.notes
    to authenticated;

delete from fiscal.schema_migrations
where version = '20261212200000';

commit;
