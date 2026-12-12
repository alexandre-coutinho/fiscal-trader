-- Fiscal Trader - Migration 12: revoga escritas legadas de clientes.
-- Nao altera funcoes, triggers, policies, schemas ou tabelas.
-- Reverte exclusivamente as permissoes abaixo; nenhum GRANT compensatorio.

revoke execute on function fiscal.create_note(uuid, jsonb, uuid)
    from authenticated;

revoke insert on table fiscal.notes, fiscal.trades
    from authenticated;

revoke update on table fiscal.trades
    from authenticated;

revoke update (irrf_section_status) on table fiscal.notes
    from authenticated;
