-- DayTrade-SwingTrade — RLS, privilégios e exposição (D-072).
-- Regra: nenhuma tabela do schema fiscal é acessível por anon; todo dado do
-- operador é filtrado por auth.uid(); histórico financeiro não aceita DELETE.

-- ---------------------------------------------------------------------------
-- Privilégios de schema
-- ---------------------------------------------------------------------------

revoke all on schema fiscal from public;
revoke all on schema fiscal from anon;
revoke all on schema fiscal from authenticated;
grant usage on schema fiscal to authenticated;

-- Privilégios padrão para objetos futuros: nada para anon, nada implícito.
alter default privileges in schema fiscal revoke all on tables from public;
alter default privileges in schema fiscal revoke all on tables from anon;
alter default privileges in schema fiscal revoke all on tables from authenticated;
alter default privileges in schema fiscal revoke all on functions from public;
alter default privileges in schema fiscal revoke all on functions from anon;
alter default privileges in schema fiscal revoke all on functions from authenticated;
alter default privileges in schema fiscal revoke all on sequences from anon;
alter default privileges in schema fiscal revoke all on sequences from authenticated;

-- ---------------------------------------------------------------------------
-- RLS — referência (leitura para autenticados, escrita só por migration)
-- ---------------------------------------------------------------------------

alter table fiscal.asset_categories enable row level security;
alter table fiscal.markets enable row level security;
alter table fiscal.instruments enable row level security;
alter table fiscal.tax_rules enable row level security;
alter table fiscal.capacity_checks enable row level security;

create policy asset_categories_read on fiscal.asset_categories
    for select to authenticated using (true);
create policy markets_read on fiscal.markets
    for select to authenticated using (true);
create policy instruments_read on fiscal.instruments
    for select to authenticated using (true);
create policy tax_rules_read on fiscal.tax_rules
    for select to authenticated using (true);
create policy capacity_checks_read on fiscal.capacity_checks
    for select to authenticated using (true);

-- ---------------------------------------------------------------------------
-- RLS — dados do operador
-- ---------------------------------------------------------------------------

alter table fiscal.settings enable row level security;
alter table fiscal.brokers enable row level security;
alter table fiscal.accounts enable row level security;
alter table fiscal.documents enable row level security;
alter table fiscal.document_imports enable row level security;
alter table fiscal.import_rows enable row level security;
alter table fiscal.trades enable row level security;
alter table fiscal.corporate_actions enable row level security;
alter table fiscal.position_adjustments enable row level security;
alter table fiscal.credit_lots enable row level security;
alter table fiscal.credit_movements enable row level security;
alter table fiscal.monthly_assessments enable row level security;
alter table fiscal.darfs enable row level security;
alter table fiscal.annual_statements enable row level security;
alter table fiscal.audit_log enable row level security;

-- settings
create policy settings_select_own on fiscal.settings
    for select to authenticated using (owner_id = (select auth.uid()));
create policy settings_insert_own on fiscal.settings
    for insert to authenticated with check (owner_id = (select auth.uid()));
create policy settings_update_own on fiscal.settings
    for update to authenticated
    using (owner_id = (select auth.uid()))
    with check (owner_id = (select auth.uid()));

-- brokers
create policy brokers_select_own on fiscal.brokers
    for select to authenticated using (owner_id = (select auth.uid()));
create policy brokers_insert_own on fiscal.brokers
    for insert to authenticated with check (owner_id = (select auth.uid()));
create policy brokers_update_own on fiscal.brokers
    for update to authenticated
    using (owner_id = (select auth.uid()))
    with check (owner_id = (select auth.uid()));

-- accounts
create policy accounts_select_own on fiscal.accounts
    for select to authenticated using (owner_id = (select auth.uid()));
create policy accounts_insert_own on fiscal.accounts
    for insert to authenticated with check (owner_id = (select auth.uid()));
create policy accounts_update_own on fiscal.accounts
    for update to authenticated
    using (owner_id = (select auth.uid()))
    with check (owner_id = (select auth.uid()));

-- documents
create policy documents_select_own on fiscal.documents
    for select to authenticated using (owner_id = (select auth.uid()));
create policy documents_insert_own on fiscal.documents
    for insert to authenticated with check (owner_id = (select auth.uid()));
create policy documents_update_own on fiscal.documents
    for update to authenticated
    using (owner_id = (select auth.uid()))
    with check (owner_id = (select auth.uid()));

-- document_imports
create policy document_imports_select_own on fiscal.document_imports
    for select to authenticated using (owner_id = (select auth.uid()));
create policy document_imports_insert_own on fiscal.document_imports
    for insert to authenticated with check (owner_id = (select auth.uid()));
create policy document_imports_update_own on fiscal.document_imports
    for update to authenticated
    using (owner_id = (select auth.uid()))
    with check (owner_id = (select auth.uid()));

-- import_rows: área de revisão; pode ser descartada antes da confirmação
create policy import_rows_select_own on fiscal.import_rows
    for select to authenticated using (owner_id = (select auth.uid()));
create policy import_rows_insert_own on fiscal.import_rows
    for insert to authenticated with check (owner_id = (select auth.uid()));
create policy import_rows_update_own on fiscal.import_rows
    for update to authenticated
    using (owner_id = (select auth.uid()))
    with check (owner_id = (select auth.uid()));
create policy import_rows_delete_own on fiscal.import_rows
    for delete to authenticated using (owner_id = (select auth.uid()));

-- trades
create policy trades_select_own on fiscal.trades
    for select to authenticated using (owner_id = (select auth.uid()));
create policy trades_insert_own on fiscal.trades
    for insert to authenticated with check (owner_id = (select auth.uid()));
create policy trades_update_own on fiscal.trades
    for update to authenticated
    using (owner_id = (select auth.uid()))
    with check (owner_id = (select auth.uid()));

-- corporate_actions
create policy corporate_actions_select_own on fiscal.corporate_actions
    for select to authenticated using (owner_id = (select auth.uid()));
create policy corporate_actions_insert_own on fiscal.corporate_actions
    for insert to authenticated with check (owner_id = (select auth.uid()));
create policy corporate_actions_update_own on fiscal.corporate_actions
    for update to authenticated
    using (owner_id = (select auth.uid()))
    with check (owner_id = (select auth.uid()));

-- position_adjustments
create policy position_adjustments_select_own on fiscal.position_adjustments
    for select to authenticated using (owner_id = (select auth.uid()));
create policy position_adjustments_insert_own on fiscal.position_adjustments
    for insert to authenticated with check (owner_id = (select auth.uid()));
create policy position_adjustments_update_own on fiscal.position_adjustments
    for update to authenticated
    using (owner_id = (select auth.uid()))
    with check (owner_id = (select auth.uid()));

-- credit_lots
create policy credit_lots_select_own on fiscal.credit_lots
    for select to authenticated using (owner_id = (select auth.uid()));
create policy credit_lots_insert_own on fiscal.credit_lots
    for insert to authenticated with check (owner_id = (select auth.uid()));
create policy credit_lots_update_own on fiscal.credit_lots
    for update to authenticated
    using (owner_id = (select auth.uid()))
    with check (owner_id = (select auth.uid()));

-- credit_movements: append-only, sem update nem delete
create policy credit_movements_select_own on fiscal.credit_movements
    for select to authenticated using (owner_id = (select auth.uid()));
create policy credit_movements_insert_own on fiscal.credit_movements
    for insert to authenticated with check (owner_id = (select auth.uid()));

-- monthly_assessments
create policy monthly_assessments_select_own on fiscal.monthly_assessments
    for select to authenticated using (owner_id = (select auth.uid()));
create policy monthly_assessments_insert_own on fiscal.monthly_assessments
    for insert to authenticated with check (owner_id = (select auth.uid()));
create policy monthly_assessments_update_own on fiscal.monthly_assessments
    for update to authenticated
    using (owner_id = (select auth.uid()))
    with check (owner_id = (select auth.uid()));

-- darfs
create policy darfs_select_own on fiscal.darfs
    for select to authenticated using (owner_id = (select auth.uid()));
create policy darfs_insert_own on fiscal.darfs
    for insert to authenticated with check (owner_id = (select auth.uid()));
create policy darfs_update_own on fiscal.darfs
    for update to authenticated
    using (owner_id = (select auth.uid()))
    with check (owner_id = (select auth.uid()));

-- annual_statements
create policy annual_statements_select_own on fiscal.annual_statements
    for select to authenticated using (owner_id = (select auth.uid()));
create policy annual_statements_insert_own on fiscal.annual_statements
    for insert to authenticated with check (owner_id = (select auth.uid()));
create policy annual_statements_update_own on fiscal.annual_statements
    for update to authenticated
    using (owner_id = (select auth.uid()))
    with check (owner_id = (select auth.uid()));

-- audit_log: somente leitura do próprio histórico; escrita pela trigger
create policy audit_log_select_own on fiscal.audit_log
    for select to authenticated using (owner_id = (select auth.uid()));

-- ---------------------------------------------------------------------------
-- Privilégios de tabela
-- ---------------------------------------------------------------------------

grant select on fiscal.asset_categories, fiscal.markets, fiscal.instruments,
    fiscal.tax_rules, fiscal.capacity_checks to authenticated;

grant select, insert, update on
    fiscal.settings, fiscal.brokers, fiscal.accounts, fiscal.documents,
    fiscal.document_imports, fiscal.trades, fiscal.corporate_actions,
    fiscal.position_adjustments, fiscal.credit_lots, fiscal.monthly_assessments,
    fiscal.darfs, fiscal.annual_statements
    to authenticated;

grant select, insert on fiscal.credit_movements to authenticated;

grant select, insert, update, delete on fiscal.import_rows to authenticated;

grant select on fiscal.audit_log to authenticated;

grant select on fiscal.credit_balances to authenticated;

-- Funções internas não são chamáveis pelo cliente.
revoke all on function fiscal.reject_mutation() from public;
revoke all on function fiscal.log_change() from public;
revoke all on function fiscal.touch_updated_at() from public;
revoke all on function fiscal.reject_mutation() from anon;
revoke all on function fiscal.log_change() from anon;
revoke all on function fiscal.touch_updated_at() from anon;
revoke all on function fiscal.reject_mutation() from authenticated;
revoke all on function fiscal.log_change() from authenticated;
revoke all on function fiscal.touch_updated_at() from authenticated;

-- anon não recebe nada, nem por engano de default privilege.
revoke all on all tables in schema fiscal from anon;
revoke all on all sequences in schema fiscal from anon;
