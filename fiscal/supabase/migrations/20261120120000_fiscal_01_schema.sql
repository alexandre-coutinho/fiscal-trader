-- DayTrade-SwingTrade — schema base do módulo fiscal (D-072).
-- Unidade 2. Nada aqui é executado automaticamente: a migration só roda
-- quando o operador autorizar o projeto Supabase.
--
-- Convenções:
--   * dinheiro em numeric(18,2); quantidade em numeric(20,6);
--   * todo dado do operador tem owner_id e RLS (migration seguinte);
--   * histórico financeiro é append-only: correção é movimento novo;
--   * nenhuma tabela em `public`; o schema é `fiscal`.

create schema if not exists fiscal;

comment on schema fiscal is
  'Módulo fiscal DayTrade-SwingTrade. Independente do motor de sinais e do LolaControle.';

-- ---------------------------------------------------------------------------
-- Referência
-- ---------------------------------------------------------------------------

create table if not exists fiscal.asset_categories (
    code        text primary key,
    label       text not null,
    created_at  timestamptz not null default now()
);

insert into fiscal.asset_categories (code, label) values
    ('acao',          'Ações'),
    ('fii',           'Fundos imobiliários'),
    ('etf',           'ETFs'),
    ('bdr',           'BDRs'),
    ('opcao',         'Opções'),
    ('futuro_indice', 'Futuro — índices'),
    ('futuro_dolar',  'Futuro — dólar'),
    ('outro',         'Outro')
on conflict (code) do nothing;

create table if not exists fiscal.markets (
    code        text primary key,
    label       text not null,
    created_at  timestamptz not null default now()
);

insert into fiscal.markets (code, label) values
    ('a_vista',     'Mercado à vista'),
    ('fracionario', 'Mercado fracionário'),
    ('opcoes',      'Mercado de opções'),
    ('futuro',      'Mercado futuro'),
    ('termo',       'Mercado a termo')
on conflict (code) do nothing;

create table if not exists fiscal.instruments (
    id              uuid primary key default gen_random_uuid(),
    ticker          text not null,
    asset_category  text not null references fiscal.asset_categories (code),
    created_at      timestamptz not null default now(),
    constraint instruments_ticker_upper check (ticker = upper(ticker)),
    constraint instruments_ticker_unique unique (ticker)
);

comment on table fiscal.instruments is
  'Catálogo de ativos. Não guarda preço, posição nem operação. Escrita reservada ao backend.';

create table if not exists fiscal.tax_rules (
    id           uuid primary key default gen_random_uuid(),
    code         text not null,
    version      integer not null check (version > 0),
    title        text not null,
    valid_from   date not null,
    valid_to     date,
    source_name  text not null,
    source_url   text not null,
    consulted_on date not null,
    payload      jsonb not null,
    created_at   timestamptz not null default now(),
    constraint tax_rules_version_unique unique (code, version),
    constraint tax_rules_validity check (valid_to is null or valid_to >= valid_from),
    constraint tax_rules_source_https check (source_url like 'https://%'),
    constraint tax_rules_payload_object check (jsonb_typeof(payload) = 'object')
);

comment on table fiscal.tax_rules is
  'Regra tributária versionada. Sem fonte, data de consulta e vigência, a regra não entra.';

-- ---------------------------------------------------------------------------
-- Cadastro do operador
-- ---------------------------------------------------------------------------

create table if not exists fiscal.settings (
    owner_id     uuid primary key default auth.uid(),
    display_name text,
    timezone     text not null default 'America/Sao_Paulo',
    created_at   timestamptz not null default now(),
    updated_at   timestamptz not null default now()
);

create table if not exists fiscal.brokers (
    id         uuid primary key default gen_random_uuid(),
    owner_id   uuid not null default auth.uid(),
    name       text not null,
    created_at timestamptz not null default now(),
    unique (owner_id, name),
    unique (id, owner_id)
);

create table if not exists fiscal.accounts (
    id         uuid primary key default gen_random_uuid(),
    owner_id   uuid not null default auth.uid(),
    broker_id  uuid not null,
    label      text not null,
    created_at timestamptz not null default now(),
    unique (owner_id, broker_id, label),
    unique (id, owner_id),
    foreign key (broker_id, owner_id) references fiscal.brokers (id, owner_id)
);

comment on table fiscal.accounts is
  'Conta por corretora. Guarda rótulo, não o número completo da conta.';

-- ---------------------------------------------------------------------------
-- Documentos e importação
-- ---------------------------------------------------------------------------

create table if not exists fiscal.documents (
    id                uuid primary key default gen_random_uuid(),
    owner_id          uuid not null default auth.uid(),
    kind              text not null check (kind in (
                          'nota_corretagem', 'extrato_b3', 'relatorio_corretora',
                          'planilha', 'declaracao_irpf', 'darf', 'comprovante', 'outro')),
    original_filename text not null,
    storage_path      text not null,
    sha256            text not null check (sha256 ~ '^[0-9a-f]{64}$'),
    byte_size         bigint not null check (byte_size between 1 and 52428800),
    mime_type         text not null,
    period_start      date,
    period_end        date,
    status            text not null default 'recebido'
                          check (status in ('recebido', 'validado', 'conciliado', 'rejeitado')),
    notes             text,
    created_at        timestamptz not null default now(),
    updated_at        timestamptz not null default now(),
    unique (owner_id, sha256),
    unique (storage_path),
    unique (id, owner_id),
    constraint documents_period_order check (
        period_end is null or period_start is null or period_end >= period_start),
    constraint documents_storage_owner check (storage_path like owner_id::text || '/%')
);

comment on table fiscal.documents is
  'Documento fiscal no Storage privado. sha256 único por operador impede duplicidade.';

create table if not exists fiscal.document_imports (
    id             uuid primary key default gen_random_uuid(),
    owner_id       uuid not null default auth.uid(),
    document_id    uuid not null,
    parser         text not null,
    parser_version text not null,
    status         text not null default 'em_andamento'
                       check (status in ('em_andamento', 'concluida', 'falha', 'cancelada')),
    rows_read      integer not null default 0 check (rows_read >= 0),
    rows_accepted  integer not null default 0 check (rows_accepted >= 0),
    rows_rejected  integer not null default 0 check (rows_rejected >= 0),
    started_at     timestamptz not null default now(),
    finished_at    timestamptz,
    report         jsonb,
    unique (id, owner_id),
    foreign key (document_id, owner_id) references fiscal.documents (id, owner_id),
    constraint document_imports_finished check (
        status = 'em_andamento' or finished_at is not null),
    constraint document_imports_counts check (rows_accepted + rows_rejected <= rows_read)
);

create table if not exists fiscal.import_rows (
    id            uuid primary key default gen_random_uuid(),
    owner_id      uuid not null default auth.uid(),
    import_id     uuid not null,
    row_number    integer not null check (row_number > 0),
    raw           jsonb not null,
    normalized    jsonb,
    status        text not null default 'pendente'
                      check (status in ('pendente', 'aceita', 'rejeitada', 'duplicada')),
    issue         text,
    trade_id      uuid,
    reviewed_at   timestamptz,
    unique (import_id, row_number),
    foreign key (import_id, owner_id) references fiscal.document_imports (id, owner_id)
);

comment on table fiscal.import_rows is
  'Área de revisão manual. Nenhuma linha vira operação sem confirmação explícita.';

-- ---------------------------------------------------------------------------
-- Operações, eventos corporativos e ajustes
-- ---------------------------------------------------------------------------

create table if not exists fiscal.trades (
    id             uuid primary key default gen_random_uuid(),
    owner_id       uuid not null default auth.uid(),
    account_id     uuid not null,
    instrument_id  uuid not null references fiscal.instruments (id),
    trade_date     date not null,
    executed_at    timestamptz not null,
    side           text not null check (side in ('compra', 'venda')),
    quantity       numeric(20,6) not null check (quantity > 0),
    price          numeric(18,6) not null check (price > 0),
    gross_value    numeric(18,2) not null check (gross_value >= 0),
    fees           numeric(18,2) not null default 0 check (fees >= 0),
    irrf           numeric(18,2) not null default 0 check (irrf >= 0),
    modality       text not null check (modality in ('comum', 'day_trade')),
    execution_ref  text,
    document_id    uuid,
    notes          text,
    created_at     timestamptz not null default now(),
    updated_at     timestamptz not null default now(),
    unique (id, owner_id),
    foreign key (account_id, owner_id) references fiscal.accounts (id, owner_id),
    foreign key (document_id, owner_id) references fiscal.documents (id, owner_id),
    constraint trades_executed_date check (
        (executed_at at time zone 'America/Sao_Paulo')::date = trade_date)
);

comment on table fiscal.trades is
  'Execução efetivamente realizada. Preço de sinal não é preço de execução.';

create unique index if not exists trades_execution_ref_uq
    on fiscal.trades (owner_id, account_id, execution_ref)
    where execution_ref is not null;

create index if not exists trades_owner_date_idx
    on fiscal.trades (owner_id, trade_date);

create table if not exists fiscal.corporate_actions (
    id               uuid primary key default gen_random_uuid(),
    owner_id         uuid not null default auth.uid(),
    instrument_id    uuid not null references fiscal.instruments (id),
    kind             text not null check (kind in (
                         'split', 'grupamento', 'bonificacao', 'dividendo', 'jcp', 'outro')),
    ex_date          date not null,
    factor           numeric(18,6) not null default 1 check (factor > 0),
    amount_per_share numeric(18,6) not null default 0 check (amount_per_share >= 0),
    document_id      uuid,
    notes            text,
    created_at       timestamptz not null default now(),
    unique (id, owner_id),
    foreign key (document_id, owner_id) references fiscal.documents (id, owner_id)
);

create table if not exists fiscal.position_adjustments (
    id             uuid primary key default gen_random_uuid(),
    owner_id       uuid not null default auth.uid(),
    account_id     uuid not null,
    instrument_id  uuid not null references fiscal.instruments (id),
    kind           text not null check (kind in (
                       'transferencia_entrada', 'transferencia_saida',
                       'ajuste_quantidade', 'ajuste_custo')),
    quantity_delta numeric(20,6) not null default 0,
    cost_delta     numeric(18,2) not null default 0,
    effective_date date not null,
    reason         text not null,
    document_id    uuid,
    created_at     timestamptz not null default now(),
    unique (id, owner_id),
    foreign key (account_id, owner_id) references fiscal.accounts (id, owner_id),
    foreign key (document_id, owner_id) references fiscal.documents (id, owner_id),
    constraint position_adjustments_movement check (
        quantity_delta <> 0 or cost_delta <> 0)
);

-- ---------------------------------------------------------------------------
-- Créditos históricos (prejuízo e IRRF) — núcleo da Unidade 3
-- ---------------------------------------------------------------------------

create table if not exists fiscal.credit_lots (
    id                 uuid primary key default gen_random_uuid(),
    owner_id           uuid not null default auth.uid(),
    kind               text not null check (kind in ('prejuizo', 'irrf')),
    modality           text not null check (modality in ('comum', 'day_trade')),
    asset_category     text not null references fiscal.asset_categories (code),
    market             text not null references fiscal.markets (code),
    origin_year        integer not null check (origin_year between 1990 and 2100),
    origin_month       integer check (origin_month between 1 and 12),
    original_amount    numeric(18,2) not null check (original_amount > 0),
    source_kind        text not null check (source_kind in (
                           'declaracao_irpf', 'darf', 'extrato', 'relato_operador')),
    source_reference   text not null,
    source_document_id uuid,
    status             text not null default 'pendente_conciliacao'
                           check (status in ('pendente_conciliacao', 'homologado', 'rejeitado')),
    requires_analysis  boolean not null default true,
    divergence         text,
    notes              text,
    created_at         timestamptz not null default now(),
    updated_at         timestamptz not null default now(),
    unique (id, owner_id),
    foreign key (source_document_id, owner_id)
        references fiscal.documents (id, owner_id)
);

comment on table fiscal.credit_lots is
  'Crédito fiscal com origem e evidência. Nasce pendente de conciliação; nunca homologado por padrão.';

create table if not exists fiscal.credit_movements (
    id                   uuid primary key default gen_random_uuid(),
    owner_id             uuid not null default auth.uid(),
    credit_id            uuid not null,
    kind                 text not null check (kind in ('inclusao', 'ajuste', 'utilizacao', 'estorno')),
    delta                numeric(18,2) not null check (delta <> 0),
    occurred_on          date not null,
    competence_month     date,
    reason               text not null,
    document_id          uuid,
    reverses_movement_id uuid,
    created_by           uuid default auth.uid(),
    created_at           timestamptz not null default now(),
    unique (id, owner_id),
    foreign key (credit_id, owner_id) references fiscal.credit_lots (id, owner_id),
    foreign key (document_id, owner_id) references fiscal.documents (id, owner_id),
    foreign key (reverses_movement_id, owner_id)
        references fiscal.credit_movements (id, owner_id),
    constraint credit_movements_competence check (
        competence_month is null or date_trunc('month', competence_month)::date = competence_month),
    constraint credit_movements_sign check (
        (kind = 'utilizacao' and delta < 0)
        or (kind in ('inclusao', 'estorno') and delta > 0)
        or kind = 'ajuste'),
    constraint credit_movements_reversal check (
        kind <> 'estorno' or reverses_movement_id is not null)
);

comment on table fiscal.credit_movements is
  'Movimento append-only. O saldo do crédito é a soma dos deltas, nunca um campo editável.';

create index if not exists credit_movements_credit_idx
    on fiscal.credit_movements (owner_id, credit_id, occurred_on);

create table if not exists fiscal.monthly_assessments (
    id                   uuid primary key default gen_random_uuid(),
    owner_id             uuid not null default auth.uid(),
    competence_month     date not null,
    modality             text not null check (modality in ('comum', 'day_trade')),
    asset_category       text not null references fiscal.asset_categories (code),
    market               text references fiscal.markets (code),
    gross_sales          numeric(18,2) not null default 0 check (gross_sales >= 0),
    result               numeric(18,2) not null default 0,
    deductible_expenses  numeric(18,2) not null default 0 check (deductible_expenses >= 0),
    prior_loss_used      numeric(18,2) not null default 0 check (prior_loss_used >= 0),
    irrf_used            numeric(18,2) not null default 0 check (irrf_used >= 0),
    taxable_base         numeric(18,2) not null default 0 check (taxable_base >= 0),
    rate                 numeric(6,4) check (rate >= 0 and rate <= 1),
    tax_due              numeric(18,2) not null default 0 check (tax_due >= 0),
    tax_paid             numeric(18,2) not null default 0 check (tax_paid >= 0),
    carried_loss         numeric(18,2) not null default 0 check (carried_loss >= 0),
    carried_irrf         numeric(18,2) not null default 0 check (carried_irrf >= 0),
    status               text not null default 'rascunho'
                             check (status in ('rascunho', 'calculada', 'conferida', 'homologada')),
    rule_set             text not null,
    inputs_hash          text not null,
    computed_at          timestamptz,
    approved_at          timestamptz,
    approved_by          uuid,
    created_at           timestamptz not null default now(),
    updated_at           timestamptz not null default now(),
    unique (id, owner_id),
    constraint monthly_assessments_month check (
        date_trunc('month', competence_month)::date = competence_month),
    constraint monthly_assessments_homologated check (
        status <> 'homologada' or (computed_at is not null and approved_at is not null))
);

create unique index if not exists monthly_assessments_key_uq
    on fiscal.monthly_assessments
       (owner_id, competence_month, modality, asset_category, coalesce(market, ''));

create table if not exists fiscal.darfs (
    id                   uuid primary key default gen_random_uuid(),
    owner_id             uuid not null default auth.uid(),
    competence_month     date not null,
    revenue_code         text not null,
    principal            numeric(18,2) not null check (principal > 0),
    fine                 numeric(18,2) not null default 0 check (fine >= 0),
    interest             numeric(18,2) not null default 0 check (interest >= 0),
    total                numeric(18,2) generated always as (principal + fine + interest) stored,
    due_date             date not null,
    status               text not null default 'pendente'
                             check (status in ('pendente', 'pago', 'cancelado')),
    paid_on              date,
    payment_document_id  uuid,
    generated_document_id uuid,
    created_at           timestamptz not null default now(),
    updated_at           timestamptz not null default now(),
    unique (id, owner_id),
    foreign key (payment_document_id, owner_id)
        references fiscal.documents (id, owner_id),
    foreign key (generated_document_id, owner_id)
        references fiscal.documents (id, owner_id),
    constraint darfs_month check (date_trunc('month', competence_month)::date = competence_month),
    constraint darfs_paid_evidence check (
        status <> 'pago' or (paid_on is not null and payment_document_id is not null)),
    constraint darfs_paid_after_competence check (
        paid_on is null or paid_on >= competence_month)
);

comment on table fiscal.darfs is
  'DARF gerado não é DARF pago: o estado pago exige data e comprovante.';

create table if not exists fiscal.annual_statements (
    id            uuid primary key default gen_random_uuid(),
    owner_id      uuid not null default auth.uid(),
    calendar_year integer not null check (calendar_year between 1990 and 2100),
    payload       jsonb not null,
    status        text not null default 'rascunho'
                      check (status in ('rascunho', 'conferido', 'homologado')),
    document_id   uuid,
    generated_at  timestamptz not null default now(),
    unique (owner_id, calendar_year),
    unique (id, owner_id),
    foreign key (document_id, owner_id) references fiscal.documents (id, owner_id)
);

-- ---------------------------------------------------------------------------
-- Auditoria e capacidade
-- ---------------------------------------------------------------------------

create table if not exists fiscal.audit_log (
    id        bigint generated always as identity primary key,
    owner_id  uuid,
    actor     uuid,
    action    text not null check (action in ('insert', 'update', 'delete')),
    entity    text not null,
    entity_id uuid,
    before    jsonb,
    after     jsonb,
    at        timestamptz not null default now()
);

comment on table fiscal.audit_log is
  'Trilha imutável. Escrita somente pela trigger fiscal.log_change; cliente não insere.';

create index if not exists audit_log_owner_at_idx
    on fiscal.audit_log (owner_id, at desc);

create table if not exists fiscal.capacity_checks (
    id                        bigint generated always as identity primary key,
    checked_at                timestamptz not null default now(),
    database_bytes            bigint not null check (database_bytes >= 0),
    storage_bytes             bigint not null check (storage_bytes >= 0),
    egress_bytes              bigint not null check (egress_bytes >= 0),
    cached_egress_bytes       bigint not null default 0 check (cached_egress_bytes >= 0),
    database_limit_bytes      bigint not null check (database_limit_bytes > 0),
    storage_limit_bytes       bigint not null check (storage_limit_bytes > 0),
    egress_limit_bytes        bigint not null check (egress_limit_bytes > 0),
    cached_egress_limit_bytes bigint not null check (cached_egress_limit_bytes > 0),
    level                     text not null check (level in ('normal', 'atencao', 'critico', 'limite')),
    notes                     text
);

-- ---------------------------------------------------------------------------
-- Saldo derivado e gatilhos
-- ---------------------------------------------------------------------------

create or replace view fiscal.credit_balances
with (security_invoker = true)
as
select
    l.id                as credit_id,
    l.owner_id,
    l.kind,
    l.modality,
    l.asset_category,
    l.market,
    l.origin_year,
    l.origin_month,
    l.original_amount,
    coalesce(sum(m.delta), 0)::numeric(18,2) as balance,
    count(m.id)         as movement_count,
    exists (
        select 1
        from fiscal.credit_movements i
        where i.credit_id = l.id
          and i.owner_id = l.owner_id
          and i.kind = 'inclusao'
          and i.delta = l.original_amount
    )                   as has_original_entry,
    l.status,
    l.requires_analysis,
    l.divergence
from fiscal.credit_lots l
left join fiscal.credit_movements m
       on m.credit_id = l.id
      and m.owner_id = l.owner_id
group by l.id, l.owner_id, l.kind, l.modality, l.asset_category, l.market,
         l.origin_year, l.origin_month, l.original_amount, l.status,
         l.requires_analysis, l.divergence;

comment on view fiscal.credit_balances is
  'Saldo calculado da soma dos movimentos. has_original_entry confere a inclusão inicial.';

create or replace function fiscal.reject_mutation()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
    raise exception 'Tabela %.% é append-only; use um novo movimento.',
        tg_table_schema, tg_table_name
        using errcode = 'integrity_constraint_violation';
end;
$$;

create or replace function fiscal.log_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_before jsonb;
    v_after  jsonb;
    v_owner  uuid;
    v_id     uuid;
begin
    if tg_op = 'DELETE' then
        v_before := to_jsonb(old);
        v_after  := null;
    elsif tg_op = 'UPDATE' then
        v_before := to_jsonb(old);
        v_after  := to_jsonb(new);
    else
        v_before := null;
        v_after  := to_jsonb(new);
    end if;

    v_owner := coalesce((v_after ->> 'owner_id')::uuid, (v_before ->> 'owner_id')::uuid);
    v_id    := coalesce((v_after ->> 'id')::uuid, (v_before ->> 'id')::uuid);

    insert into fiscal.audit_log (owner_id, actor, action, entity, entity_id, before, after)
    values (v_owner, auth.uid(), lower(tg_op), tg_table_name, v_id, v_before, v_after);

    return coalesce(new, old);
end;
$$;

create or replace function fiscal.touch_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
    new.updated_at := now();
    return new;
end;
$$;

drop trigger if exists credit_movements_append_only on fiscal.credit_movements;
create trigger credit_movements_append_only
    before update or delete on fiscal.credit_movements
    for each row execute function fiscal.reject_mutation();

drop trigger if exists audit_log_append_only on fiscal.audit_log;
create trigger audit_log_append_only
    before update or delete on fiscal.audit_log
    for each row execute function fiscal.reject_mutation();

drop trigger if exists settings_touch on fiscal.settings;
create trigger settings_touch
    before update on fiscal.settings
    for each row execute function fiscal.touch_updated_at();

drop trigger if exists brokers_audit on fiscal.brokers;
create trigger brokers_audit
    after insert or update or delete on fiscal.brokers
    for each row execute function fiscal.log_change();

drop trigger if exists accounts_audit on fiscal.accounts;
create trigger accounts_audit
    after insert or update or delete on fiscal.accounts
    for each row execute function fiscal.log_change();

drop trigger if exists documents_audit on fiscal.documents;
create trigger documents_audit
    after insert or update or delete on fiscal.documents
    for each row execute function fiscal.log_change();

drop trigger if exists document_imports_audit on fiscal.document_imports;
create trigger document_imports_audit
    after insert or update or delete on fiscal.document_imports
    for each row execute function fiscal.log_change();

drop trigger if exists trades_audit on fiscal.trades;
create trigger trades_audit
    after insert or update or delete on fiscal.trades
    for each row execute function fiscal.log_change();

drop trigger if exists trades_touch on fiscal.trades;
create trigger trades_touch
    before update on fiscal.trades
    for each row execute function fiscal.touch_updated_at();

drop trigger if exists corporate_actions_audit on fiscal.corporate_actions;
create trigger corporate_actions_audit
    after insert or update or delete on fiscal.corporate_actions
    for each row execute function fiscal.log_change();

drop trigger if exists position_adjustments_audit on fiscal.position_adjustments;
create trigger position_adjustments_audit
    after insert or update or delete on fiscal.position_adjustments
    for each row execute function fiscal.log_change();

drop trigger if exists credit_lots_audit on fiscal.credit_lots;
create trigger credit_lots_audit
    after insert or update or delete on fiscal.credit_lots
    for each row execute function fiscal.log_change();

drop trigger if exists credit_movements_audit on fiscal.credit_movements;
create trigger credit_movements_audit
    after insert or update or delete on fiscal.credit_movements
    for each row execute function fiscal.log_change();

drop trigger if exists monthly_assessments_audit on fiscal.monthly_assessments;
create trigger monthly_assessments_audit
    after insert or update or delete on fiscal.monthly_assessments
    for each row execute function fiscal.log_change();

drop trigger if exists darfs_audit on fiscal.darfs;
create trigger darfs_audit
    after insert or update or delete on fiscal.darfs
    for each row execute function fiscal.log_change();

drop trigger if exists annual_statements_audit on fiscal.annual_statements;
create trigger annual_statements_audit
    after insert or update or delete on fiscal.annual_statements
    for each row execute function fiscal.log_change();
