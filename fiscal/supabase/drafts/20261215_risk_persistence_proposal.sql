-- RASCUNHO NAO EXECUTAVEL — Fiscal Trader / Persistencia do Risco
-- Proposta preliminar de Migration 13. Nao mover para migrations/ nem aplicar
-- sem revisao do contrato, testes locais, checksum aprovado e autorizacao.
-- Escopo: estrutura isolada do modulo Risco, vinculada a fiscal.accounts.
-- Escritas ficam intencionalmente bloqueadas: somente SELECT para authenticated.

begin;

create table fiscal.risk_settings (
    account_id          uuid primary key,
    owner_id            uuid not null default auth.uid(),
    risk_limit_percent  numeric(6,3) not null default 5.000,
    cash_balance        numeric(18,2) not null default 0.00,
    schema_version      smallint not null default 1,
    created_at          timestamptz not null default now(),
    updated_at          timestamptz not null default now(),
    constraint risk_settings_percent_range check (risk_limit_percent between 0 and 100),
    constraint risk_settings_schema_version check (schema_version = 1),
    constraint risk_settings_account_owner_uq unique (account_id, owner_id),
    constraint risk_settings_account_owner_fk foreign key (account_id, owner_id)
        references fiscal.accounts (id, owner_id)
);

create table fiscal.risk_positions (
    id                  uuid primary key default gen_random_uuid(),
    owner_id            uuid not null default auth.uid(),
    account_id          uuid not null,
    local_position_id   text not null,
    instrument_id       uuid not null references fiscal.instruments (id),
    quantity            numeric(20,6) not null,
    average_price       numeric(18,6) not null,
    market_price        numeric(18,6),
    quote_at            timestamptz,
    stop_price          numeric(18,6),
    total_costs         numeric(18,2) not null default 0.00,
    created_at          timestamptz not null default now(),
    updated_at          timestamptz not null default now(),
    constraint risk_positions_quantity_positive check (quantity > 0 and quantity = trunc(quantity)),
    constraint risk_positions_average_price_positive check (average_price > 0),
    constraint risk_positions_market_price_positive check (market_price is null or market_price > 0),
    constraint risk_positions_stop_positive check (stop_price is null or stop_price > 0),
    constraint risk_positions_costs_nonnegative check (total_costs >= 0),
    constraint risk_positions_local_id_nonblank
        check (btrim(local_position_id) <> '' and length(local_position_id) <= 128),
    constraint risk_positions_account_owner_fk foreign key (account_id, owner_id)
        references fiscal.accounts (id, owner_id),
    constraint risk_positions_local_id_uq unique (owner_id, account_id, local_position_id),
    constraint risk_positions_id_owner_uq unique (id, owner_id)
);

create table fiscal.risk_movements (
    id                  uuid primary key default gen_random_uuid(),
    owner_id            uuid not null default auth.uid(),
    account_id          uuid not null,
    local_movement_id   text not null,
    kind                text not null,
    instrument_id       uuid references fiscal.instruments (id),
    quantity            numeric(20,6) not null default 0,
    unit_price          numeric(18,6) not null default 0,
    gross_value         numeric(18,2) not null,
    costs               numeric(18,2) not null default 0.00,
    occurred_at         timestamptz not null,
    created_at          timestamptz not null default now(),
    constraint risk_movements_kind
        check (kind in ('compra', 'venda', 'deposito', 'retirada', 'saldo_inicial')),
    constraint risk_movements_quantity_nonnegative check (quantity >= 0 and quantity = trunc(quantity)),
    constraint risk_movements_price_nonnegative check (unit_price >= 0),
    constraint risk_movements_values_nonnegative check (gross_value >= 0 and costs >= 0),
    constraint risk_movements_local_id_nonblank
        check (btrim(local_movement_id) <> '' and length(local_movement_id) <= 128),
    constraint risk_movements_asset_shape check (
        (kind in ('compra', 'venda') and instrument_id is not null and quantity > 0 and unit_price > 0)
        or
        (kind in ('deposito', 'retirada', 'saldo_inicial') and instrument_id is null
            and quantity = 0 and unit_price = 0 and costs = 0)
    ),
    constraint risk_movements_cash_value_positive
        check (kind not in ('deposito', 'retirada', 'saldo_inicial') or gross_value > 0),
    constraint risk_movements_account_owner_fk foreign key (account_id, owner_id)
        references fiscal.accounts (id, owner_id),
    constraint risk_movements_local_id_uq unique (owner_id, account_id, local_movement_id),
    constraint risk_movements_id_owner_uq unique (id, owner_id)
);

create index risk_positions_owner_account_idx on fiscal.risk_positions (owner_id, account_id);
create index risk_movements_owner_account_time_idx
    on fiscal.risk_movements (owner_id, account_id, occurred_at, id);

alter table fiscal.risk_settings enable row level security;
alter table fiscal.risk_positions enable row level security;
alter table fiscal.risk_movements enable row level security;

create policy risk_settings_select_own on fiscal.risk_settings
    for select to authenticated using (owner_id = (select auth.uid()));
create policy risk_positions_select_own on fiscal.risk_positions
    for select to authenticated using (owner_id = (select auth.uid()));
create policy risk_movements_select_own on fiscal.risk_movements
    for select to authenticated using (owner_id = (select auth.uid()));

revoke all on fiscal.risk_settings, fiscal.risk_positions, fiscal.risk_movements
    from public, anon, authenticated;
grant select on fiscal.risk_settings, fiscal.risk_positions, fiscal.risk_movements
    to authenticated;

comment on table fiscal.risk_settings is
    'Snapshot de configuracao e saldo de caixa do modulo Risco; escrita futura somente por RPC transacional.';
comment on table fiscal.risk_positions is
    'Posicoes abertas Swing Trade usadas pelo modulo Risco; nao representa operacoes fiscais nem Day Trade.';
comment on table fiscal.risk_movements is
    'Historico append-only de eventos do modulo Risco; nao e fonte do resultado fiscal Day Trade.';

commit;