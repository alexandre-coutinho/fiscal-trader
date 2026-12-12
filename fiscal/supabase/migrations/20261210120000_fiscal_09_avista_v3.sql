-- DayTrade-SwingTrade - Migration 09 (A2.44): contrato de dados v1.2 e RPC v3.
-- Candidato local. NAO aplicar no Supabase real sem autorizacao explicita.
-- Requer as migrations 01-08 aplicadas.
--
-- Principios:
--   * migration aditiva; nao reescreve migrations 01-08;
--   * RPC v2 preservada; create_note_v3 e independente;
--   * trades.modality permanece como valor legado/original e pode ser nulo;
--   * trades.tax_modality e a classificacao fiscal corrente;
--   * nao ha calculo tributario nesta migration;
--   * owner_id vem exclusivamente de auth.uid();
--   * RPC SECURITY INVOKER e search_path vazio.
--
-- Este arquivo nao executa backfill de gross_value, IRRF legado, custos,
-- documentos ou posicoes. Somente inicializa note_lineage_id: a nota raiz
-- recebe o proprio id e cada substituta herda a raiz da cadeia, sem alterar
-- qualquer outro campo, updated_at ou auditoria.

-- ---------------------------------------------------------------------------
-- 0. Guarda de reexecucao
-- ---------------------------------------------------------------------------
-- A 09 nao e uma recuperacao generica. Se objetos caracteristicos ja existem,
-- uma execucao anterior pode ter sido parcial ou o ledger pode estar ausente.
-- Abortar antes de qualquer DDL; a reconciliacao e manual.
do $$
declare
    v_objects text;
begin
    v_objects := concat_ws(', ',
        case when to_regclass('fiscal.position_groups') is not null
             then 'fiscal.position_groups' end,
        case when to_regclass('fiscal.note_cost_items') is not null
             then 'fiscal.note_cost_items' end,
        case when to_regclass('fiscal.custody_transfers') is not null
             then 'fiscal.custody_transfers' end,
        case when to_regprocedure('fiscal.create_note_v3(uuid,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,uuid,text,jsonb)') is not null
             then 'fiscal.create_note_v3' end
    );
    if v_objects <> '' then
        raise exception
            'A2.50: objetos da Migration 09 ja existem (%). Nao reexecutar; reconcilie o ledger fiscal.schema_migrations, confira os checksums e trate a aplicacao como parcial/falha.',
            v_objects;
    end if;
end $$;

-- ---------------------------------------------------------------------------
-- 1. Conta e identidade
-- ---------------------------------------------------------------------------

alter table fiscal.accounts
    drop constraint if exists accounts_id_broker_owner_uq;
alter table fiscal.accounts
    add constraint accounts_id_broker_owner_uq
    unique (id, broker_id, owner_id);

alter table fiscal.notes
    add column if not exists note_lineage_id uuid;
alter table fiscal.notes
    add column if not exists account_label_snapshot text;
alter table fiscal.notes
    add column if not exists total_purchases numeric(18,2);
alter table fiscal.notes
    add column if not exists total_sales numeric(18,2);
alter table fiscal.notes
    add column if not exists source_import_id uuid;
alter table fiscal.notes
    add column if not exists irrf_section_status text not null default 'nao_verificada';
alter table fiscal.notes
    add column if not exists correction_reason text;
alter table fiscal.notes
    add column if not exists corrected_at timestamptz;

-- A2.48: backfill deterministico da linhagem.
-- A nota raiz recebe o proprio id; uma substituta herda a raiz da cadeia.
-- A validacao e o backfill rodam sob lock exclusivo e sem escrita concorrente.
lock table fiscal.notes in access exclusive mode;

create temporary table if not exists pg_temp.a248_lineage_plan (
    start_id  uuid primary key,
    owner_id  uuid not null,
    root_id   uuid,
    has_cycle boolean not null,
    path      uuid[] not null
) on commit drop;

truncate pg_temp.a248_lineage_plan;

with recursive walk as (
    select n.id as start_id,
           n.owner_id,
           n.id as current_id,
           n.supersedes_id,
           array[n.id] as path,
           false as is_cycle
      from fiscal.notes n
    union all
    select w.start_id,
           w.owner_id,
           p.id,
           p.supersedes_id,
           w.path || p.id,
           p.id = any(w.path)
      from walk w
      join fiscal.notes p
        on p.id = w.supersedes_id
       and p.owner_id = w.owner_id
     where w.supersedes_id is not null
       and not w.is_cycle
)
insert into pg_temp.a248_lineage_plan (start_id, owner_id, root_id, has_cycle, path)
select start_id,
       owner_id,
       case when is_cycle then null else current_id end,
       is_cycle,
       path
  from walk
 where is_cycle or supersedes_id is null;

do $$
declare
    v_rec record;
begin
    -- Autorreferencia explicita.
    for v_rec in
        select id, owner_id
          from fiscal.notes
         where supersedes_id = id
    loop
        raise exception 'A2.48: nota % referencia a si mesma (owner %).',
            v_rec.id, v_rec.owner_id;
    end loop;

    -- Referencia a nota inexistente ou de outro proprietario.
    for v_rec in
        select n.id, n.owner_id, n.supersedes_id
          from fiscal.notes n
         where n.supersedes_id is not null
           and not exists (
               select 1
                 from fiscal.notes p
                where p.id = n.supersedes_id
                  and p.owner_id = n.owner_id
           )
    loop
        raise exception 'A2.48: nota % referencia nota inexistente % (owner %).',
            v_rec.id, v_rec.supersedes_id, v_rec.owner_id;
    end loop;

    -- Ciclos.
    for v_rec in
        select start_id, owner_id, path
          from pg_temp.a248_lineage_plan
         where has_cycle
    loop
        raise exception 'A2.48: ciclo de linhagem na nota % (owner %): %.',
            v_rec.start_id, v_rec.owner_id, v_rec.path;
    end loop;

    -- Cadeia sem raiz (inclui referencia ausente nao detectada acima).
    for v_rec in
        select n.id, n.owner_id
          from fiscal.notes n
         where not exists (
             select 1
               from pg_temp.a248_lineage_plan p
              where p.start_id = n.id
         )
    loop
        raise exception 'A2.48: cadeia sem raiz para a nota % (owner %).',
            v_rec.id, v_rec.owner_id;
    end loop;

    -- Ramificacao ambigua: mais de uma substituta para a mesma nota.
    for v_rec in
        select owner_id, supersedes_id, count(*) as qtd
          from fiscal.notes
         where supersedes_id is not null
         group by owner_id, supersedes_id
        having count(*) > 1
    loop
        raise exception 'A2.48: ramificacao ambigua: nota % tem % substitutas (owner %).',
            v_rec.supersedes_id, v_rec.qtd, v_rec.owner_id;
    end loop;

    -- Contrato de versionamento: cada substituta incrementa a versao em 1.
    for v_rec in
        select c.id, c.version, p.id as parent_id,
               p.version as parent_version, c.owner_id
          from fiscal.notes c
          join fiscal.notes p
            on p.id = c.supersedes_id
           and p.owner_id = c.owner_id
         where c.version <> p.version + 1
    loop
        raise exception 'A2.48: versao inconsistente: nota % v% sucede % v% (owner %).',
            v_rec.id, v_rec.version, v_rec.parent_id,
            v_rec.parent_version, v_rec.owner_id;
    end loop;

    -- Linhagem preexistente precisa coincidir com a raiz calculada.
    for v_rec in
        select n.id, n.owner_id, n.note_lineage_id, p.root_id
          from fiscal.notes n
          join pg_temp.a248_lineage_plan p on p.start_id = n.id
         where n.note_lineage_id is not null
           and n.note_lineage_id is distinct from p.root_id
    loop
        raise exception 'A2.48: linhagem preexistente incompativel: nota % tem % mas a raiz e % (owner %).',
            v_rec.id, v_rec.note_lineage_id, v_rec.root_id, v_rec.owner_id;
    end loop;
end $$;

-- Os tres gatilhos abaixo sao os unicos responsaveis por bloquear o UPDATE,
-- reescrever updated_at e gerar auditoria durante o backfill. FKs, constraints
-- e os demais gatilhos permanecem ativos.
do $$
declare
    v_count integer;
    v_audit_before bigint;
    v_audit_new bigint;
begin
    -- Nao basta o nome: confere tabela, funcao, momento/tipo e estado.
    select count(*) into v_count
      from pg_trigger t
     where t.tgrelid = 'fiscal.notes'::regclass
       and not t.tgisinternal
       and t.tgenabled = 'O'
       and (
            (t.tgname = 'notes_guard_update' and t.tgtype = 19
             and t.tgfoid = 'fiscal.guard_note_update()'::regprocedure)
         or (t.tgname = 'notes_touch' and t.tgtype = 19
             and t.tgfoid = 'fiscal.touch_updated_at()'::regprocedure)
         or (t.tgname = 'notes_audit' and t.tgtype = 21
             and t.tgfoid = 'fiscal.log_change()'::regprocedure)
       );

    if v_count <> 3 then
        raise exception 'A2.50: triggers de notes ausentes, homonimos, com funcao/tipo inesperado ou desabilitados; bypass abortado.';
    end if;

    select count(*) into v_count
      from pg_trigger
     where tgrelid = 'fiscal.notes'::regclass
       and not tgisinternal
       and tgname in ('notes_guard_update', 'notes_touch', 'notes_audit');
    if v_count <> 3 then
        raise exception 'A2.50: conjunto de triggers de notes inesperado.';
    end if;

    select coalesce(max(id), 0) into v_audit_before
      from fiscal.audit_log
     where entity = 'notes';

    begin
        alter table fiscal.notes disable trigger notes_guard_update;
        alter table fiscal.notes disable trigger notes_touch;
        alter table fiscal.notes disable trigger notes_audit;

        update fiscal.notes n
           set note_lineage_id = p.root_id
          from pg_temp.a248_lineage_plan p
         where p.start_id = n.id
           and n.note_lineage_id is null;
    exception when others then
        alter table fiscal.notes enable trigger notes_guard_update;
        alter table fiscal.notes enable trigger notes_touch;
        alter table fiscal.notes enable trigger notes_audit;
        raise;
    end;

    alter table fiscal.notes enable trigger notes_guard_update;
    alter table fiscal.notes enable trigger notes_touch;
    alter table fiscal.notes enable trigger notes_audit;

    select count(*) into v_count
      from pg_trigger t
     where t.tgrelid = 'fiscal.notes'::regclass
       and not t.tgisinternal
       and t.tgenabled = 'O'
       and (
            (t.tgname = 'notes_guard_update' and t.tgtype = 19
             and t.tgfoid = 'fiscal.guard_note_update()'::regprocedure)
         or (t.tgname = 'notes_touch' and t.tgtype = 19
             and t.tgfoid = 'fiscal.touch_updated_at()'::regprocedure)
         or (t.tgname = 'notes_audit' and t.tgtype = 21
             and t.tgfoid = 'fiscal.log_change()'::regprocedure)
       );

    if v_count <> 3 then
        raise exception 'A2.50: triggers de notes nao foram restaurados com funcao/tipo originais.';
    end if;

    select count(*) into v_audit_new
      from fiscal.audit_log
     where entity = 'notes'
       and id > v_audit_before;

    if v_audit_new <> 0 then
        raise exception 'A2.48: auditoria recebeu % eventos durante o backfill.', v_audit_new;
    end if;
end $$;

-- Apos o backfill validado, a linhagem e obrigatoria e a raiz e canonica.
alter table fiscal.notes
    alter column note_lineage_id set not null;

alter table fiscal.notes
    drop constraint if exists notes_root_lineage_check;
alter table fiscal.notes
    add constraint notes_root_lineage_check
    check (supersedes_id is not null or note_lineage_id = id);

alter table fiscal.notes
    drop constraint if exists notes_source_check;
alter table fiscal.notes
    add constraint notes_source_check
    check (source in ('manual', 'pdf_import', 'importacao_assistida'));

alter table fiscal.notes
    drop constraint if exists notes_irrf_section_status_check;
alter table fiscal.notes
    add constraint notes_irrf_section_status_check
    check (irrf_section_status in ('nao_verificada', 'ausente', 'presente', 'ambiguo'));

alter table fiscal.notes
    drop constraint if exists notes_total_purchases_non_negative;
alter table fiscal.notes
    add constraint notes_total_purchases_non_negative
    check (total_purchases is null or total_purchases >= 0);
alter table fiscal.notes
    drop constraint if exists notes_total_sales_non_negative;
alter table fiscal.notes
    add constraint notes_total_sales_non_negative
    check (total_sales is null or total_sales >= 0);

-- A obrigatoriedade de conta e uma regra de INSERT, nao um CHECK aplicavel a
-- UPDATE de notas legadas. O gatilho notes_account_required_guard cuida de
-- INSERT e de tentativas de apagar a conta de nota ja identificada.
alter table fiscal.notes
    drop constraint if exists notes_account_required;

alter table fiscal.notes
    drop constraint if exists notes_account_broker_fk;
alter table fiscal.notes
    add constraint notes_account_broker_fk
    foreign key (account_id, broker_id, owner_id)
    references fiscal.accounts (id, broker_id, owner_id)
    not valid;

alter table fiscal.notes
    drop constraint if exists notes_id_account_owner_uq;
alter table fiscal.notes
    add constraint notes_id_account_owner_uq
    unique (id, account_id, owner_id);

alter table fiscal.notes
    drop constraint if exists notes_source_import_fk;
alter table fiscal.notes
    add constraint notes_source_import_fk
    foreign key (source_import_id, owner_id)
    references fiscal.document_imports (id, owner_id);

create index if not exists notes_note_lineage_idx
    on fiscal.notes (owner_id, note_lineage_id);

drop index if exists fiscal.notes_identity_uq;
create unique index notes_identity_uq
    on fiscal.notes (owner_id, broker_id, account_id, trade_date, note_number, note_sheet)
    where status = 'lancada';

-- Identidade com conta desconhecida: duas raizes/notas NULL nao podem coexistir.
-- A comparacao NULL <-> conta preenchida e feita pelo gatilho de identidade.
create unique index if not exists notes_identity_null_uq
    on fiscal.notes (owner_id, broker_id, trade_date, note_number, note_sheet)
    where status = 'lancada' and account_id is null;

-- Uma linhagem tem exatamente uma raiz por proprietario.
create unique index if not exists notes_root_lineage_uq
    on fiscal.notes (owner_id, note_lineage_id)
    where supersedes_id is null;

-- ---------------------------------------------------------------------------
-- 2. Trades: modalidade, tempo, mercado, lote, estrategia e linhagem
-- ---------------------------------------------------------------------------

alter table fiscal.trades
    drop constraint if exists trades_modality_check;
alter table fiscal.trades
    alter column modality drop not null;
alter table fiscal.trades
    drop constraint if exists trades_modality_legacy_check;
alter table fiscal.trades
    add constraint trades_modality_legacy_check
    check (modality is null or modality in ('comum', 'day_trade'));

alter table fiscal.trades
    add column if not exists tax_modality text not null default 'nao_classificado';
alter table fiscal.trades
    add column if not exists tax_modality_origin text not null default 'nao_classificado';
alter table fiscal.trades
    add column if not exists tax_modality_reviewed_by uuid;
alter table fiscal.trades
    add column if not exists tax_modality_reviewed_at timestamptz;
alter table fiscal.trades
    add column if not exists market text;
alter table fiscal.trades
    add column if not exists lot_type text;
alter table fiscal.trades
    add column if not exists operational_strategy text not null default 'nao_informada';
alter table fiscal.trades
    add column if not exists operational_strategy_origin text;
alter table fiscal.trades
    add column if not exists operational_strategy_reviewed_by uuid;
alter table fiscal.trades
    add column if not exists operational_strategy_reviewed_at timestamptz;
alter table fiscal.trades
    add column if not exists execution_time_status text not null default 'nao_informada';
alter table fiscal.trades
    add column if not exists position_group_id uuid;
alter table fiscal.trades
    add column if not exists line_lineage_id uuid;
alter table fiscal.trades
    add column if not exists supersedes_line_id uuid;

alter table fiscal.trades
    drop constraint if exists trades_tax_modality_check;
alter table fiscal.trades
    add constraint trades_tax_modality_check
    check (tax_modality in ('comum', 'day_trade', 'nao_classificado'));
alter table fiscal.trades
    drop constraint if exists trades_tax_modality_origin_check;
alter table fiscal.trades
    add constraint trades_tax_modality_origin_check
    check (tax_modality_origin in ('nao_classificado', 'extraida', 'humana', 'legado'));
alter table fiscal.trades
    drop constraint if exists trades_lot_type_check;
alter table fiscal.trades
    add constraint trades_lot_type_check
    check (lot_type is null or lot_type in ('padrao', 'fracionario'));
alter table fiscal.trades
    drop constraint if exists trades_operational_strategy_check;
alter table fiscal.trades
    add constraint trades_operational_strategy_check
    check (operational_strategy in ('swing_trade', 'outra', 'nao_informada'));
alter table fiscal.trades
    drop constraint if exists trades_execution_time_status_check;
alter table fiscal.trades
    add constraint trades_execution_time_status_check
    check (execution_time_status in ('nao_informada', 'extraida', 'confirmada'));

alter table fiscal.trades
    drop constraint if exists trades_market_fk;
alter table fiscal.trades
    add constraint trades_market_fk
    foreign key (market) references fiscal.markets (code);

alter table fiscal.trades
    drop constraint if exists trades_supersedes_line_fk;
alter table fiscal.trades
    add constraint trades_supersedes_line_fk
    foreign key (supersedes_line_id, owner_id)
    references fiscal.trades (id, owner_id);

create index if not exists trades_line_lineage_idx
    on fiscal.trades (owner_id, line_lineage_id);
create unique index if not exists trades_note_line_lineage_uq
    on fiscal.trades (note_id, line_lineage_id)
    where note_id is not null and line_lineage_id is not null;

-- Alvo de FK composta: garante que custos/IRRF apontem para trade da mesma nota.
create unique index if not exists trades_id_note_owner_uq
    on fiscal.trades (id, note_id, owner_id);

-- executed_at passa a aceitar ausencia de hora; o valor legado nao e alterado.
alter table fiscal.trades
    drop constraint if exists trades_executed_date;
alter table fiscal.trades
    alter column executed_at drop not null;
alter table fiscal.trades
    drop constraint if exists trades_executed_date_v3;
alter table fiscal.trades
    add constraint trades_executed_date_v3
    check (executed_at is null
           or (executed_at at time zone 'America/Sao_Paulo')::date = trade_date);

alter table fiscal.trades
    drop constraint if exists trades_note_account_fk;
alter table fiscal.trades
    add constraint trades_note_account_fk
    foreign key (note_id, account_id, owner_id)
    references fiscal.notes (id, account_id, owner_id)
    not valid;

-- ---------------------------------------------------------------------------
-- 3. Documentos, importacoes e grupos de posicao
-- ---------------------------------------------------------------------------

alter table fiscal.document_imports
    add column if not exists config_hash text;
alter table fiscal.document_imports
    add column if not exists attempt_number integer;

alter table fiscal.import_rows
    add column if not exists row_kind text;
alter table fiscal.import_rows
    add column if not exists note_id uuid;
alter table fiscal.import_rows
    add column if not exists source_page integer;
alter table fiscal.import_rows
    add column if not exists source_line integer;
alter table fiscal.import_rows
    add column if not exists source_bbox jsonb;
alter table fiscal.import_rows
    add column if not exists reviewed_by uuid;

alter table fiscal.import_rows
    drop constraint if exists import_rows_id_owner_uq;
alter table fiscal.import_rows
    add constraint import_rows_id_owner_uq
    unique (id, owner_id);

alter table fiscal.import_rows
    drop constraint if exists import_rows_trade_fk;
alter table fiscal.import_rows
    add constraint import_rows_trade_fk
    foreign key (trade_id, owner_id)
    references fiscal.trades (id, owner_id)
    not valid;
alter table fiscal.import_rows
    drop constraint if exists import_rows_note_fk;
alter table fiscal.import_rows
    add constraint import_rows_note_fk
    foreign key (note_id, owner_id)
    references fiscal.notes (id, owner_id)
    not valid;
alter table fiscal.import_rows
    drop constraint if exists import_rows_row_kind_check;
alter table fiscal.import_rows
    add constraint import_rows_row_kind_check
    check (row_kind is null
           or row_kind in ('operacao','custo','irrf','resumo','cabecalho','outro'));

alter table fiscal.document_imports
    drop constraint if exists document_imports_id_document_owner_uq;
alter table fiscal.document_imports
    add constraint document_imports_id_document_owner_uq
    unique (id, document_id, owner_id);

create table if not exists fiscal.position_groups (
    id                    uuid primary key default gen_random_uuid(),
    owner_id              uuid not null default auth.uid(),
    note_id               uuid,
    group_key             text,
    account_id            uuid not null,
    instrument_id         uuid not null references fiscal.instruments (id),
    market                text not null references fiscal.markets (code),
    lot_type              text not null check (lot_type in ('padrao', 'fracionario')),
    operational_strategy  text not null
                              check (operational_strategy in ('swing_trade', 'outra', 'nao_informada')),
    status                text not null default 'rascunho'
                              check (status in ('rascunho', 'aberto', 'encerrado', 'cancelado')),
    opened_at             timestamptz,
    closed_at             timestamptz,
    reopened_from_id      uuid,
    notes                 text,
    created_at            timestamptz not null default now(),
    updated_at            timestamptz not null default now(),
    unique (id, owner_id),
    foreign key (note_id, owner_id) references fiscal.notes (id, owner_id),
    foreign key (account_id, owner_id) references fiscal.accounts (id, owner_id),
    foreign key (reopened_from_id, owner_id) references fiscal.position_groups (id, owner_id),
    constraint position_groups_dates check (
        closed_at is null or opened_at is null or closed_at >= opened_at),
    constraint position_groups_closed check (
        status <> 'encerrado' or closed_at is not null)
);

create unique index if not exists position_groups_note_group_uq
    on fiscal.position_groups (note_id, group_key)
    where note_id is not null and group_key is not null;

alter table fiscal.trades
    drop constraint if exists trades_position_group_fk;
alter table fiscal.trades
    add constraint trades_position_group_fk
    foreign key (position_group_id, owner_id)
    references fiscal.position_groups (id, owner_id);

-- ---------------------------------------------------------------------------
-- 4. Custos
-- ---------------------------------------------------------------------------

create table if not exists fiscal.note_cost_items (
    id                                  uuid primary key default gen_random_uuid(),
    owner_id                            uuid not null default auth.uid(),
    note_id                             uuid not null,
    import_row_id                       uuid,
    item_key                            text not null,
    line_number                         integer,
    parent_item_id                      uuid,
    item_kind                           text not null
                                            check (item_kind in ('folha', 'subtotal', 'nao_classificado')),
    original_label                      text not null,
    normalized_code                     text,
    section                             text,
    amount_cents                        bigint,
    direction                           text,
    read_status                         text not null default 'ausente'
                                            check (read_status in ('ausente', 'presente_sem_valor', 'ambiguo', 'identificado')),
    financial_reconciliation_treatment  text not null default 'pendente'
                                            check (financial_reconciliation_treatment in ('incluir', 'nao_incluir', 'pendente', 'nao_aplicavel')),
    tax_cost_treatment                  text not null default 'pendente_validacao'
                                            check (tax_cost_treatment in ('adicionar_custo_aquisicao', 'deduzir_valor_venda', 'nao_elegivel', 'pendente_validacao')),
    current_review_id                   uuid,
    source_text                         text,
    reviewed_at                         timestamptz,
    created_at                          timestamptz not null default now(),
    unique (id, owner_id),
    unique (id, note_id, owner_id),
    unique (note_id, item_key),
    foreign key (note_id, owner_id) references fiscal.notes (id, owner_id),
    foreign key (import_row_id, owner_id) references fiscal.import_rows (id, owner_id),
    foreign key (parent_item_id, note_id, owner_id)
        references fiscal.note_cost_items (id, note_id, owner_id),
    constraint note_cost_items_amount check (amount_cents is null or amount_cents >= 0),
    constraint note_cost_items_direction check (direction is null or direction in ('D', 'C')),
    constraint note_cost_items_line check (line_number is null or line_number > 0),
    constraint note_cost_items_financial check (
        financial_reconciliation_treatment <> 'incluir'
        or (amount_cents is not null and read_status = 'identificado')),
    constraint note_cost_items_tax check (
        tax_cost_treatment not in ('adicionar_custo_aquisicao', 'deduzir_valor_venda')
        or amount_cents is not null)
);

create table if not exists fiscal.note_cost_item_reviews (
    id                    uuid primary key default gen_random_uuid(),
    owner_id              uuid not null default auth.uid(),
    cost_item_id          uuid not null,
    financial_treatment   text not null
                              check (financial_treatment in ('incluir', 'nao_incluir', 'pendente', 'nao_aplicavel')),
    tax_treatment         text not null
                              check (tax_treatment in ('adicionar_custo_aquisicao', 'deduzir_valor_venda', 'nao_elegivel', 'pendente_validacao')),
    financial_origin      text not null
                              check (financial_origin in ('documento', 'parser', 'humano', 'legado', 'norma')),
    tax_origin            text not null
                              check (tax_origin in ('documento', 'parser', 'humano', 'legado', 'norma')),
    financial_status      text not null
                              check (financial_status in ('pendente', 'confirmado', 'rejeitado')),
    tax_status            text not null
                              check (tax_status in ('pendente', 'confirmado', 'rejeitado')),
    justification         text not null,
    documentary_reference text,
    normative_reference   text,
    reviewed_by           uuid not null default auth.uid(),
    reviewed_at           timestamptz not null default now(),
    supersedes_review_id  uuid,
    created_at            timestamptz not null default now(),
    unique (id, owner_id),
    foreign key (cost_item_id, owner_id) references fiscal.note_cost_items (id, owner_id),
    foreign key (supersedes_review_id, owner_id) references fiscal.note_cost_item_reviews (id, owner_id)
);

alter table fiscal.note_cost_items
    drop constraint if exists note_cost_items_current_review_fk;
alter table fiscal.note_cost_items
    add constraint note_cost_items_current_review_fk
    foreign key (current_review_id, owner_id)
    references fiscal.note_cost_item_reviews (id, owner_id);

create table if not exists fiscal.note_cost_allocations (
    id                       uuid primary key default gen_random_uuid(),
    owner_id                 uuid not null default auth.uid(),
    note_id                  uuid not null,
    cost_item_id             uuid not null,
    trade_id                 uuid not null,
    allocation_purpose       text not null check (allocation_purpose in ('finance', 'fiscal')),
    amount_cents             bigint not null check (amount_cents > 0),
    method                   text not null default 'manual' check (method = 'manual'),
    justification            text not null,
    status                   text not null default 'proposta'
                                 check (status in ('proposta', 'confirmada', 'estornada')),
    allocated_by             uuid not null default auth.uid(),
    allocated_at             timestamptz not null default now(),
    reverses_allocation_id   uuid,
    created_at               timestamptz not null default now(),
    unique (id, owner_id),
    foreign key (note_id, owner_id) references fiscal.notes (id, owner_id),
    foreign key (cost_item_id, note_id, owner_id)
        references fiscal.note_cost_items (id, note_id, owner_id),
    foreign key (reverses_allocation_id, owner_id)
        references fiscal.note_cost_allocations (id, owner_id)
);

alter table fiscal.note_cost_allocations
    add constraint note_cost_allocations_trade_note_fk
    foreign key (trade_id, note_id, owner_id)
    references fiscal.trades (id, note_id, owner_id);

-- ---------------------------------------------------------------------------
-- 5. IRRF
-- ---------------------------------------------------------------------------

create table if not exists fiscal.note_irrf_groups (
    id            uuid primary key default gen_random_uuid(),
    owner_id      uuid not null default auth.uid(),
    note_id       uuid not null,
    group_key     text,
    status        text not null default 'pendente'
                      check (status in ('pendente', 'confirmado', 'rejeitado')),
    confirmed_by  uuid,
    confirmed_at  timestamptz,
    created_at    timestamptz not null default now(),
    updated_at    timestamptz not null default now(),
    unique (id, owner_id),
    unique (id, note_id, owner_id),
    foreign key (note_id, owner_id) references fiscal.notes (id, owner_id),
    constraint note_irrf_groups_confirmed check (
        status <> 'confirmado' or confirmed_at is not null)
);

create unique index if not exists note_irrf_groups_note_group_uq
    on fiscal.note_irrf_groups (note_id, group_key)
    where group_key is not null;

create table if not exists fiscal.note_irrf (
    id                         uuid primary key default gen_random_uuid(),
    owner_id                   uuid not null default auth.uid(),
    note_id                    uuid not null,
    tax_modality               text not null
                                   check (tax_modality in ('comum', 'day_trade', 'nao_classificado')),
    irrf_group_id              uuid,
    source_kind                text not null
                                   check (source_kind in ('resumo', 'detalhado', 'outro')),
    source_item_key            text,
    import_row_id              uuid,
    evidence_document_id       uuid,
    trade_id                   uuid,
    read_status                text not null
                                   check (read_status in ('presente_sem_valor', 'ambiguo', 'identificado')),
    document_value_cents       bigint,
    document_base_cents        bigint,
    calculated_value_cents     bigint,
    withheld_value_cents       bigint,
    compensable_balance_cents  bigint,
    net_treatment              text not null default 'indeterminado'
                                   check (net_treatment in ('separado', 'ja_deduzido', 'indeterminado')),
    validation_status          text not null default 'pendente'
                                   check (validation_status in ('pendente', 'confirmado', 'rejeitado')),
    confirmed_by               uuid,
    confirmed_at               timestamptz,
    created_at                 timestamptz not null default now(),
    updated_at                 timestamptz not null default now(),
    unique (id, owner_id),
    foreign key (note_id, owner_id) references fiscal.notes (id, owner_id),
    foreign key (irrf_group_id, note_id, owner_id)
        references fiscal.note_irrf_groups (id, note_id, owner_id),
    foreign key (import_row_id, owner_id) references fiscal.import_rows (id, owner_id),
    foreign key (evidence_document_id, owner_id) references fiscal.documents (id, owner_id),
    constraint note_irrf_values check (
        (document_value_cents is null or document_value_cents >= 0)
        and (document_base_cents is null or document_base_cents >= 0)
        and (calculated_value_cents is null or calculated_value_cents >= 0)
        and (withheld_value_cents is null or withheld_value_cents >= 0)
        and (compensable_balance_cents is null or compensable_balance_cents >= 0)),
    constraint note_irrf_confirmed check (
        validation_status <> 'confirmado' or confirmed_at is not null)
);

alter table fiscal.note_irrf
    add constraint note_irrf_trade_note_fk
    foreign key (trade_id, note_id, owner_id)
    references fiscal.trades (id, note_id, owner_id);

create unique index if not exists note_irrf_source_uq
    on fiscal.note_irrf (note_id, import_row_id, source_item_key)
    where source_item_key is not null;

-- ---------------------------------------------------------------------------
-- 6. Documentos da nota
-- ---------------------------------------------------------------------------

create table if not exists fiscal.note_documents (
    id           uuid primary key default gen_random_uuid(),
    owner_id     uuid not null default auth.uid(),
    note_id      uuid not null,
    document_id  uuid not null,
    role         text not null
                     check (role in ('original', 'retificador', 'complementar')),
    import_id    uuid,
    linked_at    timestamptz not null default now(),
    linked_by    uuid not null default auth.uid(),
    notes        text,
    unique (id, owner_id),
    unique (note_id, document_id, role),
    foreign key (note_id, owner_id) references fiscal.notes (id, owner_id),
    foreign key (document_id, owner_id) references fiscal.documents (id, owner_id),
    foreign key (import_id, document_id, owner_id)
        references fiscal.document_imports (id, document_id, owner_id)
);

-- ---------------------------------------------------------------------------
-- 7. Transferencia de custodia
-- ---------------------------------------------------------------------------

create table if not exists fiscal.custody_transfers (
    id                              uuid primary key default gen_random_uuid(),
    owner_id                        uuid not null default auth.uid(),
    note_id                         uuid,
    from_account_id                 uuid not null,
    to_account_id                   uuid not null,
    instrument_id                   uuid not null references fiscal.instruments (id),
    quantity                        numeric(20,6) not null check (quantity > 0),
    transferred_cost_basis_cents    bigint,
    cost_status                     text not null default 'pendente'
                                        check (cost_status in ('identificado', 'pendente', 'indeterminado')),
    transfer_fee_cost_item_id       uuid,
    effective_date                  date not null,
    document_id                     uuid,
    status                          text not null default 'rascunho'
                                        check (status in ('rascunho', 'pendente_custo', 'confirmada', 'estornada')),
    reason                           text not null,
    confirmed_by                    uuid,
    confirmed_at                    timestamptz,
    reverses_transfer_id            uuid,
    created_at                      timestamptz not null default now(),
    updated_at                      timestamptz not null default now(),
    unique (id, owner_id),
    foreign key (note_id, owner_id) references fiscal.notes (id, owner_id),
    foreign key (from_account_id, owner_id) references fiscal.accounts (id, owner_id),
    foreign key (to_account_id, owner_id) references fiscal.accounts (id, owner_id),
    foreign key (document_id, owner_id) references fiscal.documents (id, owner_id),
    foreign key (transfer_fee_cost_item_id, owner_id)
        references fiscal.note_cost_items (id, owner_id),
    foreign key (reverses_transfer_id, owner_id)
        references fiscal.custody_transfers (id, owner_id),
    constraint custody_transfers_accounts check (from_account_id <> to_account_id),
    constraint custody_transfers_cost check (
        transferred_cost_basis_cents is null or transferred_cost_basis_cents >= 0),
    constraint custody_transfers_cost_status check (
        cost_status <> 'identificado' or transferred_cost_basis_cents is not null),
    constraint custody_transfers_confirmed check (
        status <> 'confirmada' or (confirmed_at is not null and cost_status = 'identificado'))
);

create index if not exists custody_transfers_note_idx
    on fiscal.custody_transfers (note_id)
    where note_id is not null;

alter table fiscal.position_adjustments
    add column if not exists transfer_id uuid;
alter table fiscal.position_adjustments
    add column if not exists leg_role text;
alter table fiscal.position_adjustments
    add column if not exists cost_status text not null default 'identificado';
alter table fiscal.position_adjustments
    alter column cost_delta drop not null;

alter table fiscal.position_adjustments
    drop constraint if exists position_adjustments_leg_role_check;
alter table fiscal.position_adjustments
    add constraint position_adjustments_leg_role_check
    check (leg_role is null or leg_role in ('saida', 'entrada'));
alter table fiscal.position_adjustments
    drop constraint if exists position_adjustments_cost_status_check;
alter table fiscal.position_adjustments
    add constraint position_adjustments_cost_status_check
    check (cost_status in ('identificado', 'pendente', 'indeterminado'));
alter table fiscal.position_adjustments
    drop constraint if exists position_adjustments_transfer_fk;
alter table fiscal.position_adjustments
    add constraint position_adjustments_transfer_fk
    foreign key (transfer_id, owner_id)
    references fiscal.custody_transfers (id, owner_id);
alter table fiscal.position_adjustments
    drop constraint if exists position_adjustments_transfer_pair_check;
alter table fiscal.position_adjustments
    add constraint position_adjustments_transfer_pair_check
    check ((transfer_id is null) = (leg_role is null));
create unique index if not exists position_adjustments_transfer_role_uq
    on fiscal.position_adjustments (transfer_id, leg_role)
    where transfer_id is not null;

-- ---------------------------------------------------------------------------
-- 8. Funcoes de validacao e guardas
-- ---------------------------------------------------------------------------

create or replace function fiscal.validate_note_content_v3(data jsonb)
returns void
language plpgsql
immutable
set search_path = ''
as $$
declare
    v_header   jsonb;
    v_summary  jsonb;
    v_lines    jsonb;
    v_line     jsonb;
    v_keys     text[];
    v_count    integer;
    v_num      numeric;
    v_int      integer;
    v_nums     integer[] := '{}';
    v_clients  uuid[] := '{}';
    v_lineages uuid[] := '{}';
    v_exec     timestamptz;
    v_date     date;
    v_status   text;
    v_source   text;
begin
    if data is null or jsonb_typeof(data) <> 'object' then
        raise exception 'Conteudo da nota v3 precisa ser objeto JSON.';
    end if;
    if octet_length(data::text) > 1048576 then
        raise exception 'Conteudo da nota v3 excede 1 MiB.';
    end if;

    select array_agg(k order by k), count(*)
    into v_keys, v_count
    from jsonb_object_keys(data) as k;
    if v_count <> 4
       or v_keys is distinct from array['header','lines','schema','summary']::text[] then
        raise exception 'Conteudo v3 tem chave desconhecida ou ausente.';
    end if;
    if jsonb_typeof(data -> 'schema') <> 'string'
       or (data ->> 'schema') <> 'fiscal-nota-v3' then
        raise exception 'Schema do conteudo precisa ser fiscal-nota-v3.';
    end if;

    v_header := data -> 'header';
    if jsonb_typeof(v_header) <> 'object' then
        raise exception 'header v3 precisa ser objeto.';
    end if;
    select array_agg(k order by k), count(*)
    into v_keys, v_count
    from jsonb_object_keys(v_header) as k;
    if v_count <> 12
       or v_keys is distinct from array[
            'account_id','account_label','broker_id','irrf_section_status',
            'market','mode','note_lineage_id','note_number','note_sheet',
            'source','source_import_id','trade_date']::text[] then
        raise exception 'header v3 tem chave desconhecida ou ausente.';
    end if;

    if jsonb_typeof(v_header -> 'trade_date') <> 'string'
       or (v_header ->> 'trade_date') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then
        raise exception 'trade_date v3 invalida.';
    end if;
    begin
        v_date := (v_header ->> 'trade_date')::date;
    exception when others then
        raise exception 'trade_date v3 invalida.';
    end;

    if jsonb_typeof(v_header -> 'account_id') <> 'string'
       or (v_header ->> 'account_id') !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
        raise exception 'account_id v3 precisa ser UUID minusculo.';
    end if;
    if jsonb_typeof(v_header -> 'broker_id') <> 'string'
       or (v_header ->> 'broker_id') !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
        raise exception 'broker_id v3 precisa ser UUID minusculo.';
    end if;
    if jsonb_typeof(v_header -> 'account_label') <> 'null'
       and (jsonb_typeof(v_header -> 'account_label') <> 'string'
            or length(v_header ->> 'account_label') > 200) then
        raise exception 'account_label v3 invalido.';
    end if;
    if jsonb_typeof(v_header -> 'note_lineage_id') <> 'null'
       and (jsonb_typeof(v_header -> 'note_lineage_id') <> 'string'
            or (v_header ->> 'note_lineage_id') !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$') then
        raise exception 'note_lineage_id v3 invalido.';
    end if;
    if jsonb_typeof(v_header -> 'source_import_id') <> 'null'
       and (jsonb_typeof(v_header -> 'source_import_id') <> 'string'
            or (v_header ->> 'source_import_id') !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$') then
        raise exception 'source_import_id v3 invalido.';
    end if;

    if jsonb_typeof(v_header -> 'note_number') <> 'string'
       or (v_header ->> 'note_number') !~ '^[A-Za-z0-9./-]{1,32}$' then
        raise exception 'note_number v3 invalido.';
    end if;
    if (v_header ->> 'note_number') ~ '^[0-9]{3}\.[0-9]{3}\.[0-9]{3}-[0-9]{2}$'
       or (v_header ->> 'note_number') ~ '^[0-9]{2}\.[0-9]{3}\.[0-9]{3}/[0-9]{4}-[0-9]{2}$'
       or (v_header ->> 'note_number') ~ '^[0-9]{11}$'
       or (v_header ->> 'note_number') ~ '^[0-9]{14}$' then
        raise exception 'note_number v3 nao pode ter formato de CPF/CNPJ.';
    end if;
    if jsonb_typeof(v_header -> 'note_sheet') <> 'number'
       or (v_header ->> 'note_sheet') !~ '^[0-9]{1,4}$' then
        raise exception 'note_sheet v3 invalido.';
    end if;
    v_int := (v_header ->> 'note_sheet')::integer;
    if v_int < 1 or v_int > 9999 then
        raise exception 'note_sheet v3 fora do limite.';
    end if;
    if jsonb_typeof(v_header -> 'mode') <> 'string'
       or (v_header ->> 'mode') not in ('day_trade_futuros', 'acoes_a_vista') then
        raise exception 'mode v3 invalido.';
    end if;
    if jsonb_typeof(v_header -> 'market') <> 'string'
       or (v_header ->> 'market') <> 'a_vista' then
        raise exception 'market v3 precisa ser a_vista.';
    end if;
    v_status := v_header ->> 'irrf_section_status';
    if v_status not in ('nao_verificada', 'ausente', 'presente', 'ambiguo') then
        raise exception 'irrf_section_status v3 invalido.';
    end if;
    v_source := v_header ->> 'source';
    if v_source not in ('manual', 'pdf_import', 'importacao_assistida') then
        raise exception 'source v3 invalido.';
    end if;
    if v_source = 'manual' and jsonb_typeof(v_header -> 'source_import_id') <> 'null' then
        raise exception 'source manual nao pode ter source_import_id.';
    end if;
    if v_source <> 'manual' and jsonb_typeof(v_header -> 'source_import_id') = 'null' then
        raise exception 'source de importacao exige source_import_id.';
    end if;

    v_summary := data -> 'summary';
    if jsonb_typeof(v_summary) <> 'object' then
        raise exception 'summary v3 precisa ser objeto.';
    end if;
    select array_agg(k order by k), count(*)
    into v_keys, v_count
    from jsonb_object_keys(v_summary) as k;
    if v_count <> 6
       or v_keys is distinct from array[
            'gross_value','total_conference','total_costs',
            'total_net','total_purchases','total_sales']::text[] then
        raise exception 'summary v3 tem chave desconhecida ou ausente.';
    end if;

    v_num := fiscal.note_number_field(v_summary, 'total_purchases');
    if v_num < 0 then raise exception 'total_purchases v3 nao pode ser negativo.'; end if;
    v_num := fiscal.note_number_field(v_summary, 'total_sales');
    if v_num < 0 then raise exception 'total_sales v3 nao pode ser negativo.'; end if;
    v_num := fiscal.note_number_field(v_summary, 'gross_value');
    if v_num < 0 then raise exception 'gross_value v3 nao pode ser negativo.'; end if;
    if v_num <> fiscal.note_number_field(v_summary, 'total_purchases')
                + fiscal.note_number_field(v_summary, 'total_sales') then
        raise exception 'gross_value v3 difere de purchases + sales.';
    end if;
    v_num := fiscal.note_number_field(v_summary, 'total_costs');
    if v_num < 0 then raise exception 'total_costs v3 nao pode ser negativo.'; end if;
    perform fiscal.note_number_field(v_summary, 'total_net');
    if jsonb_typeof(v_summary -> 'total_conference') <> 'null' then
        perform fiscal.note_number_field(v_summary, 'total_conference');
    end if;

    v_lines := data -> 'lines';
    if jsonb_typeof(v_lines) <> 'array' then
        raise exception 'lines v3 precisa ser array.';
    end if;
    if jsonb_array_length(v_lines) < 1 or jsonb_array_length(v_lines) > 2000 then
        raise exception 'lines v3 precisa ter 1 a 2000 itens.';
    end if;

    for v_line in select value from jsonb_array_elements(v_lines)
    loop
        if jsonb_typeof(v_line) <> 'object' then
            raise exception 'Cada linha v3 precisa ser objeto plano.';
        end if;
        select array_agg(k order by k), count(*)
        into v_keys, v_count
        from jsonb_object_keys(v_line) as k;
        if v_count <> 18
           or v_keys is distinct from array[
                'client_line_id','direction','executed_at','execution_time_status',
                'gross_value','line_lineage_id','line_number','lot_type',
                'market','modality_original','operational_strategy',
                'position_group_key','price','quantity','side',
                'supersedes_line_id','tax_modality','ticker']::text[] then
            raise exception 'Linha v3 tem chave desconhecida ou ausente.';
        end if;

        if jsonb_typeof(v_line -> 'client_line_id') <> 'string'
           or (v_line ->> 'client_line_id') !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
            raise exception 'client_line_id v3 invalido.';
        end if;
        if (v_line ->> 'client_line_id')::uuid = any(v_clients) then
            raise exception 'client_line_id v3 repetido.';
        end if;
        v_clients := array_append(v_clients, (v_line ->> 'client_line_id')::uuid);

        if jsonb_typeof(v_line -> 'line_lineage_id') <> 'string'
           or (v_line ->> 'line_lineage_id') !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
            raise exception 'line_lineage_id v3 invalido.';
        end if;
        if (v_line ->> 'line_lineage_id')::uuid = any(v_lineages) then
            raise exception 'line_lineage_id v3 repetido na nota.';
        end if;
        v_lineages := array_append(v_lineages, (v_line ->> 'line_lineage_id')::uuid);

        if jsonb_typeof(v_line -> 'supersedes_line_id') <> 'null'
           and (jsonb_typeof(v_line -> 'supersedes_line_id') <> 'string'
                or (v_line ->> 'supersedes_line_id') !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$') then
            raise exception 'supersedes_line_id v3 invalido.';
        end if;

        if jsonb_typeof(v_line -> 'line_number') <> 'number'
           or (v_line ->> 'line_number') !~ '^[0-9]{1,7}$' then
            raise exception 'line_number v3 invalido.';
        end if;
        v_int := (v_line ->> 'line_number')::integer;
        if v_int < 1 or v_int > 1000000 then
            raise exception 'line_number v3 fora do limite.';
        end if;
        if v_int = any(v_nums) then
            raise exception 'line_number v3 repetido.';
        end if;
        v_nums := array_append(v_nums, v_int);

        if jsonb_typeof(v_line -> 'ticker') <> 'string'
           or (v_line ->> 'ticker') !~ '^[A-Z0-9][A-Z0-9 .-]{0,19}$'
           or (v_line ->> 'ticker') !~ '[A-Z]' then
            raise exception 'ticker v3 invalido.';
        end if;
        if jsonb_typeof(v_line -> 'side') <> 'string'
           or (v_line ->> 'side') not in ('compra', 'venda') then
            raise exception 'side v3 invalido.';
        end if;
        if jsonb_typeof(v_line -> 'direction') <> 'string'
           or (v_line ->> 'direction') not in ('D', 'C') then
            raise exception 'direction v3 invalido.';
        end if;
        if (v_line ->> 'side') = 'compra' and (v_line ->> 'direction') <> 'D' then
            raise exception 'compra v3 exige direction D.';
        end if;
        if (v_line ->> 'side') = 'venda' and (v_line ->> 'direction') <> 'C' then
            raise exception 'venda v3 exige direction C.';
        end if;
        if jsonb_typeof(v_line -> 'market') <> 'string'
           or (v_line ->> 'market') <> 'a_vista' then
            raise exception 'market da linha v3 precisa ser a_vista.';
        end if;
        if jsonb_typeof(v_line -> 'lot_type') <> 'null'
           and (jsonb_typeof(v_line -> 'lot_type') <> 'string'
                or (v_line ->> 'lot_type') not in ('padrao', 'fracionario')) then
            raise exception 'lot_type v3 invalido.';
        end if;
        if jsonb_typeof(v_line -> 'modality_original') <> 'null'
           and (jsonb_typeof(v_line -> 'modality_original') <> 'string'
                or (v_line ->> 'modality_original') not in ('comum', 'day_trade')) then
            raise exception 'modality_original v3 invalido.';
        end if;
        if jsonb_typeof(v_line -> 'tax_modality') <> 'string'
           or (v_line ->> 'tax_modality') not in ('comum', 'day_trade', 'nao_classificado') then
            raise exception 'tax_modality v3 invalido.';
        end if;
        if jsonb_typeof(v_line -> 'operational_strategy') <> 'string'
           or (v_line ->> 'operational_strategy') not in ('swing_trade', 'outra', 'nao_informada') then
            raise exception 'operational_strategy v3 invalido.';
        end if;
        if jsonb_typeof(v_line -> 'execution_time_status') <> 'string'
           or (v_line ->> 'execution_time_status') not in ('nao_informada', 'extraida', 'confirmada') then
            raise exception 'execution_time_status v3 invalido.';
        end if;
        if jsonb_typeof(v_line -> 'position_group_key') <> 'null'
           and (jsonb_typeof(v_line -> 'position_group_key') <> 'string'
                or (v_line ->> 'position_group_key') !~ '^[A-Za-z0-9_-]{1,64}$') then
            raise exception 'position_group_key v3 invalido.';
        end if;

        v_num := fiscal.note_number_field(v_line, 'quantity');
        if v_num <= 0 or v_num > 1000000000 then
            raise exception 'quantity v3 fora do limite.';
        end if;
        v_num := fiscal.note_number_field(v_line, 'price');
        if v_num <= 0 then raise exception 'price v3 precisa ser positivo.'; end if;
        v_num := fiscal.note_number_field(v_line, 'gross_value');
        if v_num < 0 then raise exception 'gross_value da linha v3 nao pode ser negativo.'; end if;

        if (v_line ->> 'execution_time_status') = 'nao_informada' then
            if jsonb_typeof(v_line -> 'executed_at') <> 'null' then
                raise exception 'executed_at v3 deve ser nulo quando nao informado.';
            end if;
        else
            if jsonb_typeof(v_line -> 'executed_at') <> 'string' then
                raise exception 'executed_at v3 obrigatorio para hora extraida/confirmada.';
            end if;
            begin
                v_exec := (v_line ->> 'executed_at')::timestamptz;
            exception when others then
                raise exception 'executed_at v3 invalido.';
            end;
            if (v_exec at time zone 'America/Sao_Paulo')::date <> v_date then
                raise exception 'executed_at v3 diverge da trade_date.';
            end if;
        end if;
    end loop;
end;
$$;

comment on function fiscal.validate_note_content_v3(jsonb) is
  'Allowlist fechada do conteudo fiscal-nota-v3; nao calcula tributo.';

-- Validacao matematica minima ja na 09, para que INSERT direto v3 nao fique
-- menos protegido que a RPC durante a janela 09 -> 10.
create or replace function fiscal.validate_note_content_v3_math(data jsonb)
returns void
language plpgsql
immutable
set search_path = ''
as $$
declare
    v_summary jsonb;
    v_line jsonb;
    v_qty numeric;
    v_price numeric;
    v_gross numeric;
    v_signed numeric := 0;
    v_sum_purchases numeric := 0;
    v_sum_sales numeric := 0;
    v_sum_gross numeric := 0;
    v_conf numeric;
begin
    if data is null or (data ->> 'schema') <> 'fiscal-nota-v3' then
        return;
    end if;
    v_summary := data -> 'summary';

    if fiscal.note_number_field(v_summary, 'gross_value') <> round(fiscal.note_number_field(v_summary, 'gross_value'), 2)
       or fiscal.note_number_field(v_summary, 'total_purchases') <> round(fiscal.note_number_field(v_summary, 'total_purchases'), 2)
       or fiscal.note_number_field(v_summary, 'total_sales') <> round(fiscal.note_number_field(v_summary, 'total_sales'), 2)
       or fiscal.note_number_field(v_summary, 'total_costs') <> round(fiscal.note_number_field(v_summary, 'total_costs'), 2)
       or fiscal.note_number_field(v_summary, 'total_net') <> round(fiscal.note_number_field(v_summary, 'total_net'), 2)
       or (jsonb_typeof(v_summary -> 'total_conference') <> 'null'
           and fiscal.note_number_field(v_summary, 'total_conference') <> round(fiscal.note_number_field(v_summary, 'total_conference'), 2)) then
        raise exception 'Valor monetario v3 com mais de duas casas decimais.';
    end if;

    for v_line in select value from jsonb_array_elements(data -> 'lines')
    loop
        v_qty := fiscal.note_number_field(v_line, 'quantity');
        v_price := fiscal.note_number_field(v_line, 'price');
        v_gross := fiscal.note_number_field(v_line, 'gross_value');
        if v_gross <> round(v_gross, 2) then
            raise exception 'gross_value da linha v3 com mais de duas casas.';
        end if;
        if round(v_qty * v_price, 2) <> v_gross then
            raise exception 'gross_value da linha v3 difere de quantidade x preco.';
        end if;
        if (v_line ->> 'side') = 'compra' then
            v_sum_purchases := v_sum_purchases + v_gross;
            v_signed := v_signed - v_gross;
        else
            v_sum_sales := v_sum_sales + v_gross;
            v_signed := v_signed + v_gross;
        end if;
        v_sum_gross := v_sum_gross + v_gross;
    end loop;

    if v_sum_purchases <> fiscal.note_number_field(v_summary, 'total_purchases')
       or v_sum_sales <> fiscal.note_number_field(v_summary, 'total_sales')
       or v_sum_gross <> fiscal.note_number_field(v_summary, 'gross_value') then
        raise exception 'Somas das linhas v3 divergem dos totais de compras/vendas/bruto.';
    end if;
    if v_signed <> fiscal.note_number_field(v_summary, 'total_net')
                    + fiscal.note_number_field(v_summary, 'total_costs') then
        raise exception 'Soma assinada das linhas v3 divergem de total_net + total_costs.';
    end if;
    if jsonb_typeof(v_summary -> 'total_conference') <> 'null' then
        v_conf := fiscal.note_number_field(v_summary, 'total_conference');
        if v_conf <> round(v_conf, 2) then
            raise exception 'total_conference v3 com mais de duas casas.';
        end if;
    end if;
end;
$$;

comment on function fiscal.validate_note_content_v3_math(jsonb) is
  'Validacao matematica minima v3 usada tambem durante a janela 09 -> 10.';

-- Guarda de nota: v1/v2 preservados; v3 com account obrigatoria, totais e linhagem.
create or replace function fiscal.guard_note_insert()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_content  jsonb := new.content;
    v_header   jsonb;
    v_summary  jsonb;
    v_anterior fiscal.notes%rowtype;
    v_prev_fiscal jsonb;
    v_nova_fiscal jsonb;
    v_lineage  uuid;
    v_header_lineage uuid;
begin
    if auth.uid() is null then
        raise exception 'Contexto autenticado obrigatorio para lancar nota.'
            using errcode = '42501';
    end if;
    if new.owner_id is distinct from auth.uid() then
        raise exception 'Nota so pode ser lancada pelo proprio dono.'
            using errcode = '42501';
    end if;

    if (v_content ->> 'schema') = 'fiscal-nota-v3' then
        perform fiscal.validate_note_content_v3(v_content);
        perform fiscal.validate_note_content_v3_math(v_content);
        v_header  := v_content -> 'header';
        v_summary := v_content -> 'summary';
        v_header_lineage := nullif(v_header ->> 'note_lineage_id', '')::uuid;

        if new.account_id is null then
            raise exception 'Conta e obrigatoria para nota com operacoes.'
                using errcode = '22023';
        end if;
        if (v_header ->> 'trade_date') is distinct from new.trade_date::text
           or (v_header ->> 'note_number') is distinct from new.note_number
           or (v_header ->> 'note_sheet')::integer <> new.note_sheet
           or (v_header ->> 'mode') is distinct from new.mode
           or (v_header ->> 'broker_id') is distinct from new.broker_id::text
           or (v_header ->> 'account_id') is distinct from new.account_id::text
           or (v_header ->> 'source') is distinct from new.source
           or (v_header ->> 'irrf_section_status') is distinct from new.irrf_section_status then
            raise exception 'Cabecalho v3 nao confere com as colunas da nota.';
        end if;
        if jsonb_typeof(v_header -> 'source_import_id') = 'null' then
            if new.source_import_id is not null then
                raise exception 'source_import_id v3 ausente no conteudo.';
            end if;
        elsif (v_header ->> 'source_import_id')::uuid is distinct from new.source_import_id then
            raise exception 'source_import_id v3 nao confere com a coluna.';
        end if;
        if jsonb_typeof(v_header -> 'account_label') = 'null' then
            if new.account_label_snapshot is not null then
                raise exception 'account_label v3 ausente no conteudo.';
            end if;
        elsif (v_header ->> 'account_label') is distinct from new.account_label_snapshot then
            raise exception 'account_label v3 nao confere com a coluna.';
        end if;

        if fiscal.note_number_field(v_summary, 'gross_value') is distinct from new.gross_value
           or fiscal.note_number_field(v_summary, 'total_purchases') is distinct from new.total_purchases
           or fiscal.note_number_field(v_summary, 'total_sales') is distinct from new.total_sales
           or fiscal.note_number_field(v_summary, 'total_costs') is distinct from new.total_costs
           or fiscal.note_number_field(v_summary, 'total_net') is distinct from new.total_net then
            raise exception 'Resumo v3 nao confere com as colunas da nota.';
        end if;
        if jsonb_typeof(v_summary -> 'total_conference') = 'null' then
            if new.total_conference is not null then
                raise exception 'total_conference v3 ausente no conteudo.';
            end if;
        elsif fiscal.note_number_field(v_summary, 'total_conference')
                  is distinct from new.total_conference then
            raise exception 'total_conference v3 nao confere com a coluna.';
        end if;

        if new.trade_date > (now() at time zone 'America/Sao_Paulo')::date then
            raise exception 'Data do pregao nao pode ser futura.';
        end if;
        if new.status <> 'lancada' then
            raise exception 'Nota nova precisa nascer lancada.';
        end if;

        new.irrf := 0;
        new.irrf_day_trade := 0;
        new.content_sha256 := fiscal.note_content_hash(v_content);

        if new.supersedes_id is null then
            if new.version <> 1 then
                raise exception 'Primeira versao da nota precisa ter version 1.';
            end if;
            v_lineage := new.id;
            if v_header_lineage is not null and v_header_lineage is distinct from v_lineage then
                raise exception 'note_lineage_id do cabecalho diverge da raiz canonica.';
            end if;
            if new.note_lineage_id is not null and new.note_lineage_id is distinct from v_lineage then
                raise exception 'note_lineage_id da coluna diverge da raiz canonica.';
            end if;
            new.note_lineage_id := v_lineage;
        else
            select * into v_anterior
            from fiscal.notes
            where id = new.supersedes_id and owner_id = auth.uid()
            for update;
            if not found then
                raise exception 'Nota substituida nao existe para este operador.'
                    using errcode = '42501';
            end if;
            if v_anterior.status <> 'lancada' then
                raise exception 'So a versao vigente pode ser substituida.';
            end if;
            if v_anterior.broker_id <> new.broker_id
               or v_anterior.trade_date <> new.trade_date
               or v_anterior.note_number <> new.note_number
               or v_anterior.note_sheet <> new.note_sheet
               or v_anterior.mode <> new.mode
               or v_anterior.account_id is distinct from new.account_id then
                raise exception 'A correcao precisa manter a identidade da nota.';
            end if;
            v_lineage := coalesce(v_anterior.note_lineage_id, v_anterior.id);
            if v_header_lineage is not null and v_header_lineage is distinct from v_lineage then
                raise exception 'note_lineage_id do cabecalho diverge da raiz da cadeia.';
            end if;
            if new.note_lineage_id is not null and new.note_lineage_id is distinct from v_lineage then
                raise exception 'A correcao precisa preservar note_lineage_id.';
            end if;
            new.note_lineage_id := v_lineage;
            if new.version <> v_anterior.version + 1 then
                raise exception 'A correcao precisa incrementar a versao em 1.';
            end if;
            if new.content_sha256 = v_anterior.content_sha256 then
                raise exception 'A correcao nao alterou o conteudo da nota.';
            end if;
            if new.correction_reason is null or btrim(new.correction_reason) = '' then
                raise exception 'Correcao exige correction_reason.';
            end if;
            update fiscal.notes set status = 'substituida'
            where id = v_anterior.id and owner_id = auth.uid();
        end if;

        new.created_at := now();
        new.updated_at := now();
        new.corrected_at := case when new.supersedes_id is null then new.corrected_at else coalesce(new.corrected_at, now()) end;
        return new;
    end if;

    -- v1/v2: comportamento da Migration 08 preservado.
    perform fiscal.validate_note_content(v_content);
    v_header  := v_content -> 'header';
    v_summary := v_content -> 'summary';

    if (v_header ->> 'trade_date') is distinct from new.trade_date::text
       or (v_header ->> 'note_number') is distinct from new.note_number
       or (v_header ->> 'note_sheet')::integer <> new.note_sheet
       or (v_header ->> 'mode') is distinct from new.mode
       or (v_header ->> 'broker_id') is distinct from new.broker_id::text then
        raise exception 'Cabecalho da nota nao confere com as colunas.';
    end if;
    if new.account_id is null then
        if jsonb_typeof(v_header -> 'account_id') <> 'null' then
            raise exception 'account_id existe sem conta na nota.';
        end if;
    elsif (v_header ->> 'account_id') is distinct from new.account_id::text then
        raise exception 'account_id nao confere com a coluna.';
    end if;

    -- v1/v2 tambem precisam respeitar a proveniencia declarada na coluna.
    if new.source = 'manual' then
        if new.source_import_id is not null then
            raise exception 'Nota manual nao pode ter source_import_id.';
        end if;
    else
        if new.source_import_id is null then
            raise exception 'Nota importada exige source_import_id.';
        end if;
        if not exists (
            select 1 from fiscal.document_imports di
             where di.id = new.source_import_id
               and di.owner_id = new.owner_id
        ) then
            raise exception 'source_import_id nao existe para este proprietario.';
        end if;
    end if;

    if fiscal.note_number_field(v_summary, 'gross_value') is distinct from new.gross_value
       or fiscal.note_number_field(v_summary, 'total_costs') is distinct from new.total_costs
       or fiscal.note_number_field(v_summary, 'total_net') is distinct from new.total_net
       or fiscal.note_number_field(v_summary, 'irrf') is distinct from new.irrf
       or fiscal.note_number_field(v_summary, 'irrf_day_trade') is distinct from new.irrf_day_trade then
        raise exception 'Resumo do conteudo nao confere com as colunas.';
    end if;
    if jsonb_typeof(v_summary -> 'total_conference') = 'null' then
        if new.total_conference is not null then
            raise exception 'total_conference da coluna nao existe no conteudo.';
        end if;
    elsif fiscal.note_number_field(v_summary, 'total_conference')
              is distinct from new.total_conference then
        raise exception 'total_conference do conteudo nao confere com a coluna.';
    end if;

    if new.trade_date > (now() at time zone 'America/Sao_Paulo')::date then
        raise exception 'Data do pregao nao pode ser futura.';
    end if;
    if new.status <> 'lancada' then
        raise exception 'Nota nova precisa nascer lancada.';
    end if;

    if (v_content ->> 'schema') = 'fiscal-nota-v1' then
        new.content_sha256 := fiscal.sha256_text(v_content::text);
    else
        new.content_sha256 := fiscal.note_content_hash(v_content);
    end if;

    if new.supersedes_id is null then
        if new.version <> 1 then
            raise exception 'Primeira versao da nota precisa ter version 1.';
        end if;
        if new.note_lineage_id is not null and new.note_lineage_id is distinct from new.id then
            raise exception 'note_lineage_id de nota raiz deve ser o proprio id.';
        end if;
        new.note_lineage_id := new.id;
    else
        select * into v_anterior
        from fiscal.notes
        where id = new.supersedes_id and owner_id = auth.uid()
        for update;
        if not found then
            raise exception 'Nota substituida nao existe para este operador.'
                using errcode = '42501';
        end if;
        if v_anterior.status <> 'lancada' then
            raise exception 'So a versao vigente pode ser substituida.';
        end if;
        if v_anterior.broker_id <> new.broker_id
           or v_anterior.trade_date <> new.trade_date
           or v_anterior.note_number <> new.note_number
           or v_anterior.note_sheet <> new.note_sheet
           or v_anterior.mode <> new.mode
           or v_anterior.account_id is distinct from new.account_id then
            raise exception 'A correcao precisa manter a identidade da nota.';
        end if;
        v_lineage := coalesce(v_anterior.note_lineage_id, v_anterior.id);
        if new.note_lineage_id is not null and new.note_lineage_id is distinct from v_lineage then
            raise exception 'A correcao precisa preservar note_lineage_id.';
        end if;
        new.note_lineage_id := v_lineage;
        if new.version <> v_anterior.version + 1 then
            raise exception 'A correcao precisa incrementar a versao em 1.';
        end if;
        v_prev_fiscal := fiscal.note_fiscal_identity(v_anterior.content);
        v_nova_fiscal := fiscal.note_fiscal_identity(v_content);
        if v_prev_fiscal = v_nova_fiscal then
            raise exception 'Correcao sem alteracao fiscal efetiva (P2.3).'
                using errcode = '22023';
        end if;
        if new.content_sha256 = v_anterior.content_sha256 then
            raise exception 'A correcao nao alterou o conteudo da nota.';
        end if;
        update fiscal.notes set status = 'substituida'
        where id = v_anterior.id and owner_id = auth.uid();
    end if;

    new.created_at := now();
    new.updated_at := now();
    return new;
end;
$$;

-- Guarda de linha: v1/v2 preservados; v3 valida tax_modality e tempo.
create or replace function fiscal.guard_trade_note_insert()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
declare
    v_nota    fiscal.notes%rowtype;
    v_linha   jsonb;
    v_matches integer;
    v_ticker  text;
    v_exec    timestamptz;
begin
    if new.supersedes_line_id is not null and new.note_id is null then
        raise exception 'supersedes_line_id exige nota de correcao.'
            using errcode = '22023';
    end if;
    if new.note_id is null then
        return new;
    end if;
    if auth.uid() is null then
        raise exception 'Contexto autenticado obrigatorio para lancar linha de nota.'
            using errcode = '42501';
    end if;
    if new.owner_id is distinct from auth.uid() then
        raise exception 'Linha so pode ser lancada pelo proprio dono.'
            using errcode = '42501';
    end if;

    select * into v_nota
    from fiscal.notes
    where id = new.note_id and owner_id = auth.uid();

    if not found then
        raise exception 'Nota da linha nao existe para este operador.'
            using errcode = '42501';
    end if;
    if v_nota.status <> 'lancada' then
        raise exception 'Linha so pode entrar em nota vigente.';
    end if;

    if new.supersedes_line_id is not null then
        if v_nota.supersedes_id is null then
            raise exception 'supersedes_line_id exige nota de correcao.'
                using errcode = '22023';
        end if;
        if not exists (
            select 1
              from fiscal.trades st
             where st.id = new.supersedes_line_id
               and st.owner_id = auth.uid()
               and st.note_id = v_nota.supersedes_id
               and st.line_lineage_id is not distinct from new.line_lineage_id
        ) then
            raise exception 'supersedes_line_id nao pertence a nota anterior ou a mesma linhagem.'
                using errcode = '22023';
        end if;
    end if;

    select value, (count(*) over ())::integer
    into v_linha, v_matches
    from jsonb_array_elements(v_nota.content -> 'lines')
    where (value ->> 'line_number')::integer = new.line_number
    limit 1;

    if v_linha is null or v_matches is distinct from 1 then
        raise exception 'line_number % nao corresponde a exatamente uma linha.', new.line_number
            using errcode = '22023';
    end if;

    if (v_nota.content ->> 'schema') = 'fiscal-nota-v3' then
        if new.client_line_id is null or new.line_lineage_id is null then
            raise exception 'client_line_id e line_lineage_id sao obrigatorios na linha v3.'
                using errcode = '22023';
        end if;
        if (v_linha ->> 'client_line_id')::uuid is distinct from new.client_line_id then
            raise exception 'client_line_id v3 nao confere com o conteudo.'
                using errcode = '22023';
        end if;
        if (v_linha ->> 'line_lineage_id')::uuid is distinct from new.line_lineage_id then
            raise exception 'line_lineage_id v3 nao confere com o conteudo.'
                using errcode = '22023';
        end if;
        if jsonb_typeof(v_linha -> 'supersedes_line_id') = 'null' then
            if new.supersedes_line_id is not null then
                raise exception 'supersedes_line_id v3 ausente no conteudo.'
                    using errcode = '22023';
            end if;
        elsif (v_linha ->> 'supersedes_line_id')::uuid is distinct from new.supersedes_line_id then
            raise exception 'supersedes_line_id v3 nao confere com a coluna.'
                using errcode = '22023';
        end if;
        if (v_linha ->> 'tax_modality') is distinct from new.tax_modality
           or (v_linha ->> 'market') is distinct from new.market
           or (v_linha ->> 'lot_type') is distinct from new.lot_type
           or (v_linha ->> 'operational_strategy') is distinct from new.operational_strategy
           or (v_linha ->> 'execution_time_status') is distinct from new.execution_time_status then
            raise exception 'Classificacao/mercado/tempo v3 nao confere com a coluna.'
                using errcode = '22023';
        end if;
        if jsonb_typeof(v_linha -> 'modality_original') = 'null' then
            if new.modality is not null then
                raise exception 'modality_original v3 ausente no conteudo.'
                    using errcode = '22023';
            end if;
        elsif (v_linha ->> 'modality_original') is distinct from new.modality then
            raise exception 'modality_original v3 nao confere com a coluna.'
                using errcode = '22023';
        end if;
        if (v_linha ->> 'side') is distinct from new.side
           or (v_linha ->> 'direction') is distinct from new.direction
           or (v_linha ->> 'quantity')::numeric is distinct from new.quantity
           or (v_linha ->> 'price')::numeric is distinct from new.price
           or (v_linha ->> 'gross_value')::numeric is distinct from new.gross_value
           or new.trade_date is distinct from v_nota.trade_date then
            raise exception 'Linha v3 nao confere com o conteudo.';
        end if;
        if jsonb_typeof(v_linha -> 'executed_at') = 'null' then
            if new.executed_at is not null then
                raise exception 'executed_at v3 ausente no conteudo.'
                    using errcode = '22023';
            end if;
        else
            v_exec := (v_linha ->> 'executed_at')::timestamptz;
            if v_exec is distinct from new.executed_at then
                raise exception 'executed_at v3 nao confere com a coluna.'
                    using errcode = '22023';
            end if;
        end if;

        select upper(ticker) into v_ticker
        from fiscal.instruments where id = new.instrument_id;
        if v_ticker is distinct from upper(btrim(v_linha ->> 'ticker')) then
            raise exception 'Ticker v3 nao confere com o instrumento.';
        end if;
        if v_nota.account_id is null
           or new.account_id is distinct from v_nota.account_id then
            raise exception 'Conta da linha v3 nao confere com a nota.';
        end if;
        return new;
    end if;

    -- v1/v2: comportamento da Migration 08 preservado.
    if (v_nota.content ->> 'schema') = 'fiscal-nota-v2' then
        if v_linha -> 'client_line_id' is null
           or jsonb_typeof(v_linha -> 'client_line_id') <> 'string' then
            raise exception 'Linha % da nota v2 nao tem client_line_id.' , new.line_number
                using errcode = '22023';
        end if;
        if new.client_line_id is null then
            raise exception 'client_line_id e obrigatorio para linha de nota v2.'
                using errcode = '22023';
        end if;
        if (v_linha ->> 'client_line_id')::uuid is distinct from new.client_line_id then
            raise exception 'client_line_id da linha % nao confere.', new.line_number
                using errcode = '22023';
        end if;
    end if;

    if (v_linha ->> 'side') is distinct from new.side
       or (v_linha ->> 'direction') is distinct from new.direction
       or (v_linha ->> 'modality') is distinct from new.modality
       or (v_linha ->> 'quantity')::numeric is distinct from new.quantity
       or (v_linha ->> 'price')::numeric is distinct from new.price
       or (v_linha ->> 'gross_value')::numeric is distinct from new.gross_value
       or coalesce((v_linha ->> 'fees')::numeric, 0) is distinct from new.fees
       or coalesce((v_linha ->> 'irrf')::numeric, 0) is distinct from new.irrf
       or new.trade_date is distinct from v_nota.trade_date then
        raise exception 'Linha de trades nao confere com o conteudo da nota.';
    end if;

    select upper(ticker) into v_ticker
    from fiscal.instruments where id = new.instrument_id;
    if v_ticker is distinct from upper(btrim(v_linha ->> 'ticker')) then
        raise exception 'Ticker da linha nao confere com o instrumento.';
    end if;
    if v_nota.account_id is not null
       and new.account_id is distinct from v_nota.account_id then
        raise exception 'Conta da linha nao confere com a conta da nota.';
    end if;
    return new;
end;
$$;

-- Conta obrigatoria em nota nova, sem congelar UPDATE de nota legada com
-- account_id NULL. A remocao da conta de nota ja identificada continua vedada.
create or replace function fiscal.guard_note_account()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
    if tg_op = 'INSERT' then
        if new.account_id is null then
            raise exception 'Conta e obrigatoria para persistir nota com operacoes.'
                using errcode = '22023';
        end if;
    elsif old.account_id is not null and new.account_id is null then
        raise exception 'Conta de nota identificada nao pode ser apagada.'
            using errcode = '22023';
    end if;
    return new;
end;
$$;

drop trigger if exists notes_account_required_guard on fiscal.notes;
create trigger notes_account_required_guard
    before insert or update of account_id on fiscal.notes
    for each row execute function fiscal.guard_note_account();

-- Revisao posterior do estado da secao IRRF. A nota continua imutavel;
-- somente irrf_section_status pode ser alterado por esta via.
create or replace function fiscal.guard_note_update()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
    if auth.uid() is null then
        raise exception 'Contexto autenticado obrigatorio para alterar nota.'
            using errcode = '42501';
    end if;
    if old.owner_id is distinct from auth.uid()
       or new.owner_id is distinct from auth.uid() then
        raise exception 'Alteracao restrita ao dono da nota.'
            using errcode = '42501';
    end if;

    -- A2.52: a RPC v3 definer fecha o hash persistido depois de inserir os
    -- componentes. O GUC e transaction-local e nao concede UPDATE a clientes.
    if current_setting('fiscal.v3_building', true) = 'on' then
        if (to_jsonb(new) - 'components_sha256'
                         - 'components_payload_sha256'
                         - 'updated_at')
           is distinct from
           (to_jsonb(old) - 'components_sha256'
                          - 'components_payload_sha256'
                          - 'updated_at') then
            raise exception 'Atualizacao interna v3 fora do escopo permitido.';
        end if;
        return new;
    end if;

    if (to_jsonb(new) - 'status' - 'updated_at' - 'irrf_section_status')
       is distinct from
       (to_jsonb(old) - 'status' - 'updated_at' - 'irrf_section_status') then
        raise exception 'Nota lancada e imutavel; corrija com uma nova versao.';
    end if;

    if new.status is distinct from old.status then
        if not (old.status = 'lancada' and new.status = 'substituida') then
            raise exception 'Transicao de situacao da nota nao permitida.';
        end if;
    end if;

    return new;
end;
$$;

-- A2.52: na janela 09->10 a RPC v3 esta revogada. Bloqueia INSERT direto de
-- nota v3 por quem nao tem EXECUTE na RPC; depois da 10 a checagem permite a
-- RPC e a validacao adiada da 10 assume a integridade dos componentes.
create or replace function fiscal.guard_v3_window_only()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
    if (new.content ->> 'schema') = 'fiscal-nota-v3'
       and not pg_catalog.has_function_privilege(
           current_user,
           'fiscal.create_note_v3(uuid,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,uuid,text,jsonb)',
           'EXECUTE') then
        raise exception 'RPC v3 indisponivel antes da Migration 10; INSERT direto bloqueado.'
            using errcode = '42501';
    end if;
    return new;
end;
$$;

drop trigger if exists notes_v3_window_guard on fiscal.notes;
create trigger notes_v3_window_guard
    before insert on fiscal.notes
    for each row execute function fiscal.guard_v3_window_only();

-- Linhagem: nota v3 sem note_lineage_id herda o proprio id.
create or replace function fiscal.set_note_lineage()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
    new.note_lineage_id := coalesce(new.note_lineage_id, new.id);
    return new;
end;
$$;

drop trigger if exists notes_lineage_default on fiscal.notes;
create trigger notes_lineage_default
    before insert on fiscal.notes
    for each row execute function fiscal.set_note_lineage();

-- Identidade com conta desconhecida: NULL funciona como curinga conservador.
-- Duas notas ativas com a mesma identidade so sao aceitas quando ambas as
-- contas sao explicitas e diferentes (regra do indice notes_identity_uq).
create or replace function fiscal.guard_note_identity()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
    if new.status = 'lancada' and exists (
        select 1
          from fiscal.notes n
         where n.id is distinct from new.id
           and n.status = 'lancada'
           and n.owner_id = new.owner_id
           and n.broker_id = new.broker_id
           and n.trade_date = new.trade_date
           and n.note_number = new.note_number
           and n.note_sheet = new.note_sheet
           and (n.account_id is null
                or new.account_id is null
                or n.account_id = new.account_id)
    ) then
        raise exception 'Identidade de nota ambigua: owner, corretora, data, numero e folha coincidem.'
            using errcode = '23505';
    end if;
    return new;
end;
$$;

drop trigger if exists notes_identity_guard on fiscal.notes;
create trigger notes_identity_guard
    before insert or update of owner_id, broker_id, account_id, trade_date,
        note_number, note_sheet, status on fiscal.notes
    for each row execute function fiscal.guard_note_identity();

-- UPDATE de trade: identidade, linhagem e autoria de revisao sao protegidas.
-- Campos operacionais nao listados continuam atualizaveis.
create or replace function fiscal.guard_trade_note_link()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
    if auth.uid() is null then
        raise exception 'Contexto autenticado obrigatorio para alterar linha de nota.'
            using errcode = '42501';
    end if;
    if old.owner_id is distinct from auth.uid()
       or new.owner_id is distinct from auth.uid() then
        raise exception 'Alteracao restrita ao dono da linha.'
            using errcode = '42501';
    end if;

    if old.note_id is null and new.note_id is not null then
        raise exception 'Vinculo de linha so e aceito na carga da nota.';
    end if;

    if new.line_lineage_id is distinct from old.line_lineage_id
       or new.supersedes_line_id is distinct from old.supersedes_line_id then
        raise exception 'Linhagem/supersessao da linha e imutavel; corrija com nova versao.';
    end if;

    if old.note_id is not null then
        if new.note_id is distinct from old.note_id
           or new.line_number is distinct from old.line_number
           or new.instrument_id is distinct from old.instrument_id
           or new.account_id is distinct from old.account_id
           or new.executed_at is distinct from old.executed_at
           or new.side is distinct from old.side
           or new.direction is distinct from old.direction
           or new.quantity is distinct from old.quantity
           or new.price is distinct from old.price
           or new.gross_value is distinct from old.gross_value
           or new.fees is distinct from old.fees
           or new.irrf is distinct from old.irrf
           or new.modality is distinct from old.modality
           or new.market is distinct from old.market
           or new.lot_type is distinct from old.lot_type
           or new.execution_time_status is distinct from old.execution_time_status
           or new.client_line_id is distinct from old.client_line_id
           or new.execution_ref is distinct from old.execution_ref
           or new.trade_date is distinct from old.trade_date then
            raise exception 'Linha de nota e imutavel; corrija com uma nova versao da nota.';
        end if;
    end if;

    if new.tax_modality is distinct from old.tax_modality then
        if new.tax_modality_origin is distinct from 'humana' then
            raise exception 'Mudanca de tax_modality exige origem humana.'
                using errcode = '22023';
        end if;
        if new.tax_modality_reviewed_by is not null
           and new.tax_modality_reviewed_by is distinct from auth.uid() then
            raise exception 'Autoria da revisao fiscal deve ser o usuario autenticado.'
                using errcode = '42501';
        end if;
        new.tax_modality_reviewed_by := auth.uid();
        new.tax_modality_reviewed_at := now();
    elsif new.tax_modality_origin is distinct from old.tax_modality_origin
       or new.tax_modality_reviewed_by is distinct from old.tax_modality_reviewed_by
       or new.tax_modality_reviewed_at is distinct from old.tax_modality_reviewed_at then
        raise exception 'Origem/revisao fiscal so muda junto com tax_modality.'
            using errcode = '22023';
    end if;

    if new.operational_strategy is distinct from old.operational_strategy then
        if new.operational_strategy_origin is distinct from 'humana' then
            raise exception 'Mudanca de operational_strategy exige origem humana.'
                using errcode = '22023';
        end if;
        if new.operational_strategy_reviewed_by is not null
           and new.operational_strategy_reviewed_by is distinct from auth.uid() then
            raise exception 'Autoria da revisao operacional deve ser o usuario autenticado.'
                using errcode = '42501';
        end if;
        new.operational_strategy_reviewed_by := auth.uid();
        new.operational_strategy_reviewed_at := now();
    elsif new.operational_strategy_origin is distinct from old.operational_strategy_origin
       or new.operational_strategy_reviewed_by is distinct from old.operational_strategy_reviewed_by
       or new.operational_strategy_reviewed_at is distinct from old.operational_strategy_reviewed_at then
        raise exception 'Origem/revisao operacional so muda junto com operational_strategy.'
            using errcode = '22023';
    end if;

    return new;
end;
$$;

-- Autoria: o ator autenticado nao pode declarar revisao/confirmacao de terceiro.
create or replace function fiscal.guard_authorship()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
declare
    v_actor uuid := auth.uid();
    v_new jsonb := to_jsonb(new);
    v_old jsonb;
    v_field text;
    v_new_author uuid;
    v_old_author uuid;
begin
    if v_actor is null then
        if (v_new ->> 'confirmed_by') is not null
           or (v_new ->> 'reviewed_by') is not null
           or (v_new ->> 'tax_modality_reviewed_by') is not null
           or (v_new ->> 'operational_strategy_reviewed_by') is not null
           or (v_new ->> 'allocated_by') is not null
           or (v_new ->> 'linked_by') is not null then
            raise exception 'Autoria exige contexto autenticado.'
                using errcode = '42501';
        end if;
        return new;
    end if;

    if tg_op = 'UPDATE' then
        v_old := to_jsonb(old);
    end if;

    foreach v_field in array array[
        'confirmed_by','reviewed_by','tax_modality_reviewed_by',
        'operational_strategy_reviewed_by','allocated_by','linked_by'
    ] loop
        if v_new ? v_field then
            v_new_author := nullif(v_new ->> v_field, '')::uuid;
            if v_new_author is not null and v_new_author is distinct from v_actor then
                raise exception 'Autoria de % deve ser o usuario autenticado.', v_field
                    using errcode = '42501';
            end if;
            if tg_op = 'UPDATE' then
                v_old_author := nullif(v_old ->> v_field, '')::uuid;
                if v_old_author is not null and v_new_author is distinct from v_old_author then
                    raise exception 'Autoria existente de % nao pode ser alterada/removida.', v_field
                        using errcode = '22023';
                end if;
                if v_old_author is null and v_new_author is null
                   and v_field in ('confirmed_by','tax_modality_reviewed_by',
                                   'operational_strategy_reviewed_by') then
                    -- permitido: ainda sem autoria
                    null;
                end if;
            end if;
        end if;
    end loop;

    if tg_table_name = 'note_irrf_groups'
       and (v_new ->> 'status') = 'confirmado' then
        if (v_new ->> 'confirmed_by') is null
           or (v_new ->> 'confirmed_at') is null then
            raise exception 'Grupo IRRF confirmado exige autoria e data.'
                using errcode = '22023';
        end if;
    elsif tg_table_name = 'note_irrf'
       and (v_new ->> 'validation_status') = 'confirmado' then
        if (v_new ->> 'confirmed_by') is null
           or (v_new ->> 'confirmed_at') is null then
            raise exception 'IRRF confirmado exige autoria e data.'
                using errcode = '22023';
        end if;
    elsif tg_table_name = 'custody_transfers'
       and (v_new ->> 'status') = 'confirmada' then
        if (v_new ->> 'confirmed_by') is null
           or (v_new ->> 'confirmed_at') is null then
            raise exception 'Transferencia confirmada exige autoria e data.'
                using errcode = '22023';
        end if;
    end if;
    return new;
end;
$$;

drop trigger if exists trades_z_authorship_guard on fiscal.trades;
create trigger trades_z_authorship_guard
    before insert or update on fiscal.trades
    for each row execute function fiscal.guard_authorship();
drop trigger if exists note_cost_item_reviews_authorship_guard on fiscal.note_cost_item_reviews;
create trigger note_cost_item_reviews_authorship_guard
    before insert or update on fiscal.note_cost_item_reviews
    for each row execute function fiscal.guard_authorship();
drop trigger if exists note_cost_allocations_authorship_guard on fiscal.note_cost_allocations;
create trigger note_cost_allocations_authorship_guard
    before insert or update on fiscal.note_cost_allocations
    for each row execute function fiscal.guard_authorship();
drop trigger if exists note_irrf_groups_authorship_guard on fiscal.note_irrf_groups;
create trigger note_irrf_groups_authorship_guard
    before insert or update on fiscal.note_irrf_groups
    for each row execute function fiscal.guard_authorship();
drop trigger if exists note_irrf_authorship_guard on fiscal.note_irrf;
create trigger note_irrf_authorship_guard
    before insert or update on fiscal.note_irrf
    for each row execute function fiscal.guard_authorship();
drop trigger if exists custody_transfers_authorship_guard on fiscal.custody_transfers;
create trigger custody_transfers_authorship_guard
    before insert or update on fiscal.custody_transfers
    for each row execute function fiscal.guard_authorship();
drop trigger if exists note_documents_authorship_guard on fiscal.note_documents;
create trigger note_documents_authorship_guard
    before insert or update on fiscal.note_documents
    for each row execute function fiscal.guard_authorship();

-- Grupo: a operacao precisa ser compativel com o grupo.
create or replace function fiscal.guard_trade_position_group()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
declare
    v_group fiscal.position_groups%rowtype;
begin
    if new.position_group_id is null then
        return new;
    end if;
    select * into v_group
    from fiscal.position_groups
    where id = new.position_group_id and owner_id = auth.uid();
    if not found then
        raise exception 'Grupo de posicao nao existe para este operador.'
            using errcode = '42501';
    end if;
    if v_group.status not in ('rascunho', 'aberto') then
        raise exception 'Grupo encerrado/cancelado nao recebe operacoes.';
    end if;
    if v_group.account_id is distinct from new.account_id
       or v_group.instrument_id is distinct from new.instrument_id
       or v_group.market is distinct from new.market
       or v_group.lot_type is distinct from new.lot_type
       or v_group.operational_strategy is distinct from new.operational_strategy then
        raise exception 'Operacao incompativel com conta/instrumento/mercado/lote/estrategia do grupo.';
    end if;
    return new;
end;
$$;

drop trigger if exists trades_position_group_guard on fiscal.trades;
create trigger trades_position_group_guard
    before insert or update of position_group_id, account_id, instrument_id,
        market, lot_type, operational_strategy on fiscal.trades
    for each row execute function fiscal.guard_trade_position_group();

create or replace function fiscal.guard_position_group_update()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
    if exists (
        select 1 from fiscal.trades t
        where t.position_group_id = old.id and t.owner_id = old.owner_id
    ) then
        if new.account_id is distinct from old.account_id
           or new.instrument_id is distinct from old.instrument_id
           or new.market is distinct from old.market
           or new.lot_type is distinct from old.lot_type
           or new.operational_strategy is distinct from old.operational_strategy then
            raise exception 'Grupo com operacoes nao pode mudar identidade/estrategia sem revisao.';
        end if;
    end if;
    return new;
end;
$$;

drop trigger if exists position_groups_guard_update on fiscal.position_groups;
create trigger position_groups_guard_update
    before update on fiscal.position_groups
    for each row execute function fiscal.guard_position_group_update();

-- IRRF: secao e ocorrencias precisam ser coerentes no commit.
create or replace function fiscal.check_irrf_section_for_note(p_note uuid)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
declare
    v_status  text;
    v_count   integer;
    v_amb     integer;
begin
    select irrf_section_status into v_status
    from fiscal.notes where id = p_note;
    if not found then
        return;
    end if;

    select count(*), count(*) filter (where read_status = 'ambiguo')
    into v_count, v_amb
    from fiscal.note_irrf where note_id = p_note;

    if v_status in ('nao_verificada', 'ausente') and v_count > 0 then
        raise exception 'IRRF: secao % nao pode ter ocorrencias.', v_status;
    end if;
    if v_status in ('presente', 'ambiguo') and v_count = 0 then
        raise exception 'IRRF: secao % exige ao menos uma ocorrencia.', v_status;
    end if;
    if v_status = 'ambiguo' and v_amb = 0 then
        raise exception 'IRRF: secao ambigua exige ocorrencia ambigua.';
    end if;
end;
$$;

create or replace function fiscal.check_irrf_section()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
    if tg_table_name = 'notes' then
        perform fiscal.check_irrf_section_for_note(new.id);
        return null;
    end if;

    if tg_op in ('UPDATE', 'DELETE') then
        perform fiscal.check_irrf_section_for_note(old.note_id);
    end if;
    if tg_op = 'INSERT'
       or (tg_op = 'UPDATE' and new.note_id is distinct from old.note_id) then
        perform fiscal.check_irrf_section_for_note(new.note_id);
    end if;
    return null;
end;
$$;

drop trigger if exists notes_irrf_section_check on fiscal.notes;
create constraint trigger notes_irrf_section_check
    after insert or update on fiscal.notes
    deferrable initially deferred
    for each row execute function fiscal.check_irrf_section();

-- Origem por importacao exige um vinculo documental coerente no commit.
create or replace function fiscal.check_note_source_import()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
    if new.source_import_id is null then
        return null;
    end if;
    if not exists (
        select 1
        from fiscal.note_documents nd
        join fiscal.document_imports di
          on di.id = nd.import_id
         and di.document_id = nd.document_id
         and di.owner_id = nd.owner_id
        where nd.note_id = new.id
          and nd.owner_id = new.owner_id
          and nd.import_id = new.source_import_id
    ) then
        raise exception 'Nota com source_import_id exige note_documents com a mesma importacao.';
    end if;
    return null;
end;
$$;

drop trigger if exists notes_source_import_check on fiscal.notes;
create constraint trigger notes_source_import_check
    after insert or update on fiscal.notes
    deferrable initially deferred
    for each row execute function fiscal.check_note_source_import();

drop trigger if exists note_irrf_section_check on fiscal.note_irrf;
create constraint trigger note_irrf_section_check
    after insert or update or delete on fiscal.note_irrf
    deferrable initially deferred
    for each row execute function fiscal.check_irrf_section();

-- Transferencia: duas pernas pareadas, soma zero, tarifa fora das pernas.
create or replace function fiscal.check_transfer_legs_for_transfer(p_transfer uuid)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
declare
    v_count    integer;
    v_qty      numeric;
    v_cost     numeric;
    v_cost_null integer;
    v_head     fiscal.custody_transfers%rowtype;
begin
    if p_transfer is null then
        return;
    end if;
    select * into v_head from fiscal.custody_transfers where id = p_transfer;
    if not found then
        return;
    end if;

    select count(*), coalesce(sum(quantity_delta), 0),
           coalesce(sum(cost_delta), 0),
           count(*) filter (where cost_delta is null)
    into v_count, v_qty, v_cost, v_cost_null
    from fiscal.position_adjustments
    where transfer_id = p_transfer;

    if v_count <> 2 then
        raise exception 'Transferencia % precisa de exatamente duas pernas.', p_transfer;
    end if;
    if v_qty <> 0 then
        raise exception 'Transferencia %: soma de quantidade deve ser zero.', p_transfer;
    end if;
    if not exists (
        select 1 from fiscal.position_adjustments pa
        where pa.transfer_id = p_transfer
          and pa.leg_role = 'saida'
          and pa.account_id = v_head.from_account_id
          and pa.instrument_id = v_head.instrument_id
          and pa.quantity_delta = -v_head.quantity
    ) or not exists (
        select 1 from fiscal.position_adjustments pa
        where pa.transfer_id = p_transfer
          and pa.leg_role = 'entrada'
          and pa.account_id = v_head.to_account_id
          and pa.instrument_id = v_head.instrument_id
          and pa.quantity_delta = v_head.quantity
    ) then
        raise exception 'Transferencia %: pernas nao correspondem a origem/destino/instrumento/quantidade.', p_transfer;
    end if;
    if v_cost_null > 0 then
        if v_cost_null <> 2 then
            raise exception 'Transferencia %: custo das pernas deve ser todo nulo ou todo identificado.', p_transfer;
        end if;
        if v_head.cost_status = 'identificado' then
            raise exception 'Transferencia %: custo identificado exige pernas com custo.', p_transfer;
        end if;
    elsif v_cost <> 0 then
        raise exception 'Transferencia %: soma de custo deve ser zero.', p_transfer;
    end if;
end;
$$;

create or replace function fiscal.check_transfer_legs()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
    if tg_table_name = 'custody_transfers' then
        perform fiscal.check_transfer_legs_for_transfer(new.id);
        return null;
    end if;

    if tg_op in ('UPDATE', 'DELETE') then
        perform fiscal.check_transfer_legs_for_transfer(old.transfer_id);
    end if;
    if tg_op = 'INSERT'
       or (tg_op = 'UPDATE' and new.transfer_id is distinct from old.transfer_id) then
        perform fiscal.check_transfer_legs_for_transfer(new.transfer_id);
    end if;
    return null;
end;
$$;

drop trigger if exists custody_transfer_legs_check on fiscal.custody_transfers;
create constraint trigger custody_transfer_legs_check
    after insert or update on fiscal.custody_transfers
    deferrable initially deferred
    for each row execute function fiscal.check_transfer_legs();

drop trigger if exists position_adjustments_transfer_check on fiscal.position_adjustments;
create constraint trigger position_adjustments_transfer_check
    after insert or update or delete on fiscal.position_adjustments
    deferrable initially deferred
    for each row execute function fiscal.check_transfer_legs();

-- Rateio: soma por finalidade nao pode exceder o valor elegivel; se houver
-- alocacao confirmada, a soma das alocacoes deve fechar exatamente o elegivel.
create or replace function fiscal.check_cost_allocations_for_item(p_item uuid)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
declare
    v_item       fiscal.note_cost_items%rowtype;
    v_review     fiscal.note_cost_item_reviews%rowtype;
    v_purpose    text;
    v_sum        bigint;
    v_confirmed  integer;
    v_eligible   bigint;
begin
    select * into v_item from fiscal.note_cost_items where id = p_item;
    if not found then
        return;
    end if;

    foreach v_purpose in array array['finance', 'fiscal'] loop
        v_eligible := 0;
        if v_item.item_kind = 'folha' and v_item.amount_cents is not null then
            if v_purpose = 'finance'
               and v_item.financial_reconciliation_treatment = 'incluir' then
                v_eligible := v_item.amount_cents;
            elsif v_purpose = 'fiscal'
               and v_item.tax_cost_treatment in ('adicionar_custo_aquisicao', 'deduzir_valor_venda') then
                select * into v_review
                from fiscal.note_cost_item_reviews
                where id = v_item.current_review_id;
                if found and v_review.tax_status = 'confirmado' then
                    v_eligible := v_item.amount_cents;
                end if;
            end if;
        end if;

        select coalesce(sum(amount_cents) filter (
                   where status in ('proposta', 'confirmada')), 0),
               count(*) filter (where status = 'confirmada')
        into v_sum, v_confirmed
        from fiscal.note_cost_allocations
        where cost_item_id = v_item.id
          and allocation_purpose = v_purpose;

        if v_sum > v_eligible then
            raise exception 'Rateio % excede o valor elegivel do item %.', v_purpose, v_item.item_key;
        end if;
        if v_confirmed > 0 and v_sum <> v_eligible then
            raise exception 'Rateio % confirmado precisa fechar exatamente o valor elegivel do item %.',
                v_purpose, v_item.item_key;
        end if;
    end loop;
end;
$$;

create or replace function fiscal.check_cost_allocations()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
    if tg_op in ('UPDATE', 'DELETE') then
        perform fiscal.check_cost_allocations_for_item(old.cost_item_id);
    end if;
    if tg_op = 'INSERT'
       or (tg_op = 'UPDATE' and new.cost_item_id is distinct from old.cost_item_id) then
        perform fiscal.check_cost_allocations_for_item(new.cost_item_id);
    end if;
    return null;
end;
$$;

create or replace function fiscal.check_cost_item_allocations()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
    perform fiscal.check_cost_allocations_for_item(new.id);
    return null;
end;
$$;

create or replace function fiscal.check_cost_review_allocations()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
    if tg_op in ('UPDATE', 'DELETE') then
        perform fiscal.check_cost_allocations_for_item(old.cost_item_id);
    end if;
    if tg_op = 'INSERT'
       or (tg_op = 'UPDATE' and new.cost_item_id is distinct from old.cost_item_id) then
        perform fiscal.check_cost_allocations_for_item(new.cost_item_id);
    end if;
    return null;
end;
$$;

drop trigger if exists note_cost_allocations_check on fiscal.note_cost_allocations;
create constraint trigger note_cost_allocations_check
    after insert or update or delete on fiscal.note_cost_allocations
    deferrable initially deferred
    for each row execute function fiscal.check_cost_allocations();

drop trigger if exists note_cost_items_allocations_check on fiscal.note_cost_items;
create constraint trigger note_cost_items_allocations_check
    after insert or update on fiscal.note_cost_items
    deferrable initially deferred
    for each row execute function fiscal.check_cost_item_allocations();

drop trigger if exists note_cost_item_reviews_allocations_check on fiscal.note_cost_item_reviews;
create constraint trigger note_cost_item_reviews_allocations_check
    after insert or update or delete on fiscal.note_cost_item_reviews
    deferrable initially deferred
    for each row execute function fiscal.check_cost_review_allocations();

-- ---------------------------------------------------------------------------
-- 9. RLS das tabelas novas
-- ---------------------------------------------------------------------------

alter table fiscal.position_groups enable row level security;
alter table fiscal.note_cost_items enable row level security;
alter table fiscal.note_cost_item_reviews enable row level security;
alter table fiscal.note_cost_allocations enable row level security;
alter table fiscal.note_irrf_groups enable row level security;
alter table fiscal.note_irrf enable row level security;
alter table fiscal.note_documents enable row level security;
alter table fiscal.custody_transfers enable row level security;

create policy position_groups_select_own on fiscal.position_groups
    for select to authenticated using (owner_id = (select auth.uid()));
create policy position_groups_insert_own on fiscal.position_groups
    for insert to authenticated with check (owner_id = (select auth.uid()));
create policy position_groups_update_own on fiscal.position_groups
    for update to authenticated
    using (owner_id = (select auth.uid()))
    with check (owner_id = (select auth.uid()));

create policy note_cost_items_select_own on fiscal.note_cost_items
    for select to authenticated using (owner_id = (select auth.uid()));
create policy note_cost_items_insert_own on fiscal.note_cost_items
    for insert to authenticated with check (owner_id = (select auth.uid()));
create policy note_cost_items_update_own on fiscal.note_cost_items
    for update to authenticated
    using (owner_id = (select auth.uid()))
    with check (owner_id = (select auth.uid()));

create policy note_cost_item_reviews_select_own on fiscal.note_cost_item_reviews
    for select to authenticated using (owner_id = (select auth.uid()));
create policy note_cost_item_reviews_insert_own on fiscal.note_cost_item_reviews
    for insert to authenticated with check (owner_id = (select auth.uid()));

create policy note_cost_allocations_select_own on fiscal.note_cost_allocations
    for select to authenticated using (owner_id = (select auth.uid()));
create policy note_cost_allocations_insert_own on fiscal.note_cost_allocations
    for insert to authenticated with check (owner_id = (select auth.uid()));
create policy note_cost_allocations_update_own on fiscal.note_cost_allocations
    for update to authenticated
    using (owner_id = (select auth.uid()))
    with check (owner_id = (select auth.uid()));

create policy note_irrf_groups_select_own on fiscal.note_irrf_groups
    for select to authenticated using (owner_id = (select auth.uid()));
create policy note_irrf_groups_insert_own on fiscal.note_irrf_groups
    for insert to authenticated with check (owner_id = (select auth.uid()));
create policy note_irrf_groups_update_own on fiscal.note_irrf_groups
    for update to authenticated
    using (owner_id = (select auth.uid()))
    with check (owner_id = (select auth.uid()));

create policy note_irrf_select_own on fiscal.note_irrf
    for select to authenticated using (owner_id = (select auth.uid()));
create policy note_irrf_insert_own on fiscal.note_irrf
    for insert to authenticated with check (owner_id = (select auth.uid()));
create policy note_irrf_update_own on fiscal.note_irrf
    for update to authenticated
    using (owner_id = (select auth.uid()))
    with check (owner_id = (select auth.uid()));

create policy note_documents_select_own on fiscal.note_documents
    for select to authenticated using (owner_id = (select auth.uid()));
create policy note_documents_insert_own on fiscal.note_documents
    for insert to authenticated with check (owner_id = (select auth.uid()));

create policy custody_transfers_select_own on fiscal.custody_transfers
    for select to authenticated using (owner_id = (select auth.uid()));
create policy custody_transfers_insert_own on fiscal.custody_transfers
    for insert to authenticated with check (owner_id = (select auth.uid()));
create policy custody_transfers_update_own on fiscal.custody_transfers
    for update to authenticated
    using (owner_id = (select auth.uid()))
    with check (owner_id = (select auth.uid()));

create policy notes_update_irrf_section on fiscal.notes
    for update to authenticated
    using (owner_id = (select auth.uid()))
    with check (owner_id = (select auth.uid()));
grant update (irrf_section_status) on fiscal.notes to authenticated;

grant select, insert, update on
    fiscal.position_groups,
    fiscal.note_cost_items,
    fiscal.note_cost_allocations,
    fiscal.note_irrf_groups,
    fiscal.note_irrf,
    fiscal.custody_transfers
    to authenticated;
grant select, insert on fiscal.note_cost_item_reviews to authenticated;
grant select, insert on fiscal.note_documents to authenticated;

-- A2.52: componentes v3 so sao gravados pela RPC create_note_v3, que a partir
-- da 10 e SECURITY DEFINER e valida o hash adiado. Escrita direta de cliente
-- fica sem privilegio de INSERT/UPDATE/DELETE.
revoke insert, update, delete on
    fiscal.position_groups,
    fiscal.note_cost_items,
    fiscal.note_cost_item_reviews,
    fiscal.note_cost_allocations,
    fiscal.note_irrf_groups,
    fiscal.note_irrf,
    fiscal.note_documents,
    fiscal.custody_transfers
    from authenticated;

revoke all on fiscal.position_groups from anon;
revoke all on fiscal.position_groups from public;
revoke all on fiscal.note_cost_items from anon;
revoke all on fiscal.note_cost_items from public;
revoke all on fiscal.note_cost_item_reviews from anon;
revoke all on fiscal.note_cost_item_reviews from public;
revoke all on fiscal.note_cost_allocations from anon;
revoke all on fiscal.note_cost_allocations from public;
revoke all on fiscal.note_irrf_groups from anon;
revoke all on fiscal.note_irrf_groups from public;
revoke all on fiscal.note_irrf from anon;
revoke all on fiscal.note_irrf from public;
revoke all on fiscal.note_documents from anon;
revoke all on fiscal.note_documents from public;
revoke all on fiscal.custody_transfers from anon;
revoke all on fiscal.custody_transfers from public;

-- Conjunto elegivel para calculo fiscal. Nao calcula tributo; exclui a
-- classificacao pendente, notas nao lancadas e qualquer nota que possua
-- sucessora, mesmo que status legado ainda diga 'lancada'.
create or replace view fiscal.taxable_trades
with (security_invoker = true)
as
select t.id, t.owner_id, t.note_id, t.tax_modality
from fiscal.trades t
left join fiscal.notes n
  on n.id = t.note_id and n.owner_id = t.owner_id
where t.tax_modality in ('comum', 'day_trade')
  and (
      t.note_id is null
      or (
          n.status = 'lancada'
          and not exists (
              select 1
                from fiscal.notes s
               where s.supersedes_id = n.id
                 and s.owner_id = n.owner_id
          )
      )
  );

grant select on fiscal.taxable_trades to authenticated;
revoke all on fiscal.taxable_trades from anon;
revoke all on fiscal.taxable_trades from public;

-- Auditoria e updated_at.
drop trigger if exists position_groups_audit on fiscal.position_groups;
create trigger position_groups_audit
    after insert or update or delete on fiscal.position_groups
    for each row execute function fiscal.log_change();
drop trigger if exists position_groups_touch on fiscal.position_groups;
create trigger position_groups_touch
    before update on fiscal.position_groups
    for each row execute function fiscal.touch_updated_at();

create or replace function fiscal.guard_note_cost_item_update()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
    if (to_jsonb(new) - 'current_review_id'
                     - 'financial_reconciliation_treatment'
                     - 'tax_cost_treatment'
                     - 'reviewed_at')
       is distinct from
       (to_jsonb(old) - 'current_review_id'
                      - 'financial_reconciliation_treatment'
                      - 'tax_cost_treatment'
                      - 'reviewed_at') then
        raise exception 'Item de custo original e imutavel; use revisao/alocacao.';
    end if;
    return new;
end;
$$;

drop trigger if exists note_cost_items_guard_update on fiscal.note_cost_items;
create trigger note_cost_items_guard_update
    before update on fiscal.note_cost_items
    for each row execute function fiscal.guard_note_cost_item_update();

-- A2.52: resolve a hierarquia de custos antes de qualquer INSERT.
-- Gera IDs estaveis para a chamada, valida chaves/parentes/ciclos e devolve as
-- linhas em ordem topologica. O chamador insere parent_item_id diretamente.
create or replace function fiscal.v3_cost_plan(p_costs jsonb)
returns table (
    ordinal        integer,
    item_key       text,
    parent_key     text,
    item_id        uuid,
    parent_item_id uuid,
    item           jsonb
)
language plpgsql
volatile
set search_path = ''
as $$
declare
    v_item        jsonb;
    v_key         text;
    v_parent      text;
    v_keys        text[] := '{}';
    v_pending     text[];
    v_done        text[] := '{}';
    v_next        text[];
    v_order       text[] := '{}';
    v_progress    boolean;
    v_id_map      jsonb := '{}'::jsonb;
    v_parent_map  jsonb := '{}'::jsonb;
    v_item_map    jsonb := '{}'::jsonb;
begin
    if jsonb_typeof(p_costs) <> 'array' then
        raise exception 'p_costs precisa ser array.' using errcode = '22023';
    end if;

    for v_item in select value from jsonb_array_elements(p_costs)
    loop
        if jsonb_typeof(v_item) <> 'object'
           or not (v_item ? 'item_key') or not (v_item ? 'item_kind')
           or not (v_item ? 'original_label') or not (v_item ? 'read_status')
           or not (v_item ? 'financial_reconciliation_treatment')
           or not (v_item ? 'tax_cost_treatment') then
            raise exception 'Item de custo v3 invalido.' using errcode = '22023';
        end if;
        v_key := v_item ->> 'item_key';
        if v_key = any(v_keys) then
            raise exception 'item_key repetido.' using errcode = '22023';
        end if;
        v_keys := array_append(v_keys, v_key);
        v_id_map := v_id_map || jsonb_build_object(v_key, gen_random_uuid()::text);
        v_item_map := v_item_map || jsonb_build_object(v_key, v_item);
    end loop;

    for v_item in select value from jsonb_array_elements(p_costs)
    loop
        v_key := v_item ->> 'item_key';
        if jsonb_typeof(v_item -> 'parent_key') = 'null' then
            v_parent := null;
        else
            v_parent := nullif(v_item ->> 'parent_key', '');
        end if;
        if v_parent is not null then
            if v_parent = v_key then
                raise exception 'parent_key nao pode apontar para o proprio item: %.', v_key
                    using errcode = '22023';
            end if;
            if not (v_id_map ? v_parent) then
                raise exception 'parent_key inexistente: %.', v_parent
                    using errcode = '22023';
            end if;
        end if;
        v_parent_map := v_parent_map || jsonb_build_object(v_key, coalesce(v_parent, ''));
    end loop;

    v_pending := v_keys;
    while coalesce(array_length(v_pending, 1), 0) > 0
    loop
        v_next := '{}';
        v_progress := false;
        foreach v_key in array v_pending
        loop
            v_parent := nullif(v_parent_map ->> v_key, '');
            if v_parent is null or v_parent = any(v_done) then
                v_done := array_append(v_done, v_key);
                v_order := array_append(v_order, v_key);
                v_progress := true;
            else
                v_next := array_append(v_next, v_key);
            end if;
        end loop;
        if not v_progress then
            raise exception 'Ciclo na hierarquia de custos v3.' using errcode = '22023';
        end if;
        v_pending := v_next;
    end loop;

    return query
    select u.ord::integer,
           u.key,
           nullif(v_parent_map ->> u.key, ''),
           (v_id_map ->> u.key)::uuid,
           case when nullif(v_parent_map ->> u.key, '') is null then null
                else (v_id_map ->> (v_parent_map ->> u.key))::uuid end,
           v_item_map -> u.key
      from unnest(v_order) with ordinality as u(key, ord)
     order by u.ord;
end;
$$;

drop trigger if exists note_cost_items_audit on fiscal.note_cost_items;
create trigger note_cost_items_audit
    after insert or update or delete on fiscal.note_cost_items
    for each row execute function fiscal.log_change();
drop trigger if exists note_cost_item_reviews_audit on fiscal.note_cost_item_reviews;
create trigger note_cost_item_reviews_audit
    after insert on fiscal.note_cost_item_reviews
    for each row execute function fiscal.log_change();
drop trigger if exists note_cost_allocations_audit on fiscal.note_cost_allocations;
create trigger note_cost_allocations_audit
    after insert or update or delete on fiscal.note_cost_allocations
    for each row execute function fiscal.log_change();
drop trigger if exists note_irrf_groups_audit on fiscal.note_irrf_groups;
create trigger note_irrf_groups_audit
    after insert or update or delete on fiscal.note_irrf_groups
    for each row execute function fiscal.log_change();
drop trigger if exists note_irrf_groups_touch on fiscal.note_irrf_groups;
create trigger note_irrf_groups_touch
    before update on fiscal.note_irrf_groups
    for each row execute function fiscal.touch_updated_at();
drop trigger if exists note_irrf_audit on fiscal.note_irrf;
create trigger note_irrf_audit
    after insert or update or delete on fiscal.note_irrf
    for each row execute function fiscal.log_change();
drop trigger if exists note_irrf_touch on fiscal.note_irrf;
create trigger note_irrf_touch
    before update on fiscal.note_irrf
    for each row execute function fiscal.touch_updated_at();
drop trigger if exists note_documents_audit on fiscal.note_documents;
create trigger note_documents_audit
    after insert or delete on fiscal.note_documents
    for each row execute function fiscal.log_change();
drop trigger if exists custody_transfers_audit on fiscal.custody_transfers;
create trigger custody_transfers_audit
    after insert or update or delete on fiscal.custody_transfers
    for each row execute function fiscal.log_change();
drop trigger if exists custody_transfers_touch on fiscal.custody_transfers;
create trigger custody_transfers_touch
    before update on fiscal.custody_transfers
    for each row execute function fiscal.touch_updated_at();

-- ---------------------------------------------------------------------------
-- 10. RPC v3
-- ---------------------------------------------------------------------------

create or replace function fiscal.create_note_v3(
    p_client_id uuid,
    p_content jsonb,
    p_costs jsonb default '[]'::jsonb,
    p_irrf jsonb default '[]'::jsonb,
    p_irrf_groups jsonb default '[]'::jsonb,
    p_documents jsonb default '[]'::jsonb,
    p_position_groups jsonb default '[]'::jsonb,
    p_custody_transfers jsonb default '[]'::jsonb,
    p_supersedes_id uuid default null,
    p_correction_reason text default null,
    p_allocations jsonb default '[]'::jsonb
)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
    v_owner       uuid := auth.uid();
    v_header      jsonb;
    v_summary     jsonb;
    v_line        jsonb;
    v_item        jsonb;
    v_group       jsonb;
    v_irrf        jsonb;
    v_doc         jsonb;
    v_transfer    jsonb;
    v_alloc       jsonb;
    v_alloc_id    uuid;
    v_note        fiscal.notes%rowtype;
    v_existing    fiscal.notes%rowtype;
    v_prev        fiscal.notes%rowtype;
    v_broker      uuid;
    v_account     uuid;
    v_trade_date  date;
    v_version     integer;
    v_hash        text;
    v_instrument  uuid;
    v_ticker      text;
    v_line_number integer;
    v_client_line uuid;
    v_lineage     uuid;
    v_sup_line    uuid;
    v_group_id    uuid;
    v_group_map   jsonb := '{}'::jsonb;
    v_item_map    jsonb := '{}'::jsonb;
    v_irrf_map    jsonb := '{}'::jsonb;
    v_cost        record;
    v_item_id     uuid;
    v_trade_id    uuid;
    v_irrf_group  uuid;
    v_doc_id      uuid;
    v_import_id   uuid;
    v_fee_item    uuid;
    v_transfer_id uuid;
    v_status      text;
    v_source      text;
    v_source_import uuid;
    v_lineage_in  uuid;
    v_irrf_status text;
    v_exec_status text;
    v_exec_at     timestamptz;
    v_amount      bigint;
    v_cost_status text;
    v_cost_basis  bigint;
    v_qty         numeric;
    v_group_keys  text[] := '{}';
    v_item_keys   text[] := '{}';
    v_transfer_ids uuid[] := '{}';
begin
    if v_owner is null then
        raise exception 'Contexto autenticado obrigatorio para criar nota v3.'
            using errcode = '42501';
    end if;
    if p_client_id is null then
        raise exception 'client_id e obrigatorio.' using errcode = '22023';
    end if;
    if p_content is null or jsonb_typeof(p_content) <> 'object' then
        raise exception 'content v3 e obrigatorio.' using errcode = '22023';
    end if;
    if jsonb_typeof(p_costs) <> 'array'
       or jsonb_typeof(p_irrf) <> 'array'
       or jsonb_typeof(p_irrf_groups) <> 'array'
       or jsonb_typeof(p_documents) <> 'array'
       or jsonb_typeof(p_position_groups) <> 'array'
       or jsonb_typeof(p_custody_transfers) <> 'array'
       or jsonb_typeof(p_allocations) <> 'array' then
        raise exception 'Colecoes v3 precisam ser arrays.' using errcode = '22023';
    end if;

    perform fiscal.validate_note_content_v3(p_content);
    v_header  := p_content -> 'header';
    v_summary := p_content -> 'summary';
    v_broker  := (v_header ->> 'broker_id')::uuid;
    v_account := (v_header ->> 'account_id')::uuid;
    v_trade_date := (v_header ->> 'trade_date')::date;
    v_source := v_header ->> 'source';
    v_source_import := nullif(v_header ->> 'source_import_id', '')::uuid;
    v_lineage_in := nullif(v_header ->> 'note_lineage_id', '')::uuid;
    v_irrf_status := v_header ->> 'irrf_section_status';
    v_hash := fiscal.note_content_hash(p_content);

    if v_account is null then
        raise exception 'Conta e obrigatoria para gravar a nota.'
            using errcode = '22023';
    end if;
    if v_source = 'manual' and v_source_import is not null then
        raise exception 'source manual nao pode ter source_import_id.'
            using errcode = '22023';
    end if;
    if v_source <> 'manual' and v_source_import is null then
        raise exception 'source de importacao exige source_import_id.'
            using errcode = '22023';
    end if;

    -- Idempotencia por client_id.
    select * into v_existing
    from fiscal.notes
    where owner_id = v_owner and client_id = p_client_id;
    if found then
        if v_existing.content_sha256 is distinct from v_hash
           and fiscal.note_content_hash(v_existing.content) is distinct from v_hash then
            raise exception 'Conflito: client_id ja existe com conteudo diferente.'
                using errcode = 'P0001';
        end if;
        if v_existing.supersedes_id is distinct from p_supersedes_id then
            raise exception 'Conflito: client_id ja existe com outra origem.'
                using errcode = 'P0001';
        end if;
        return jsonb_build_object(
            'status', 'replayed',
            'replayed', true,
            'id', v_existing.id,
            'client_id', v_existing.client_id,
            'version', v_existing.version,
            'note_status', v_existing.status,
            'supersedes_id', v_existing.supersedes_id,
            'content_sha256', v_existing.content_sha256,
            'line_ids', (select jsonb_agg(jsonb_build_object(
                'line_number', t.line_number,
                'client_line_id', t.client_line_id,
                'trade_id', t.id) order by t.line_number)
                from fiscal.trades t where t.note_id = v_existing.id)
        );
    end if;

    select * into v_existing
    from fiscal.notes
    where owner_id = v_owner and content_sha256 = v_hash;
    if found then
        if v_existing.supersedes_id is distinct from p_supersedes_id then
            raise exception 'Conflito: conteudo ja existe em outra origem.'
                using errcode = 'P0001';
        end if;
        return jsonb_build_object(
            'status', 'replayed',
            'replayed', true,
            'id', v_existing.id,
            'client_id', v_existing.client_id,
            'version', v_existing.version,
            'note_status', v_existing.status,
            'supersedes_id', v_existing.supersedes_id,
            'content_sha256', v_existing.content_sha256,
            'line_ids', (select jsonb_agg(jsonb_build_object(
                'line_number', t.line_number,
                'client_line_id', t.client_line_id,
                'trade_id', t.id) order by t.line_number)
                from fiscal.trades t where t.note_id = v_existing.id)
        );
    end if;

    if not exists (
        select 1 from fiscal.brokers b
        where b.id = v_broker and b.owner_id = v_owner
    ) then
        raise exception 'Corretora nao existe para este operador.'
            using errcode = '22023';
    end if;
    if not exists (
        select 1 from fiscal.accounts a
        where a.id = v_account and a.owner_id = v_owner
          and a.broker_id = v_broker
    ) then
        raise exception 'Conta nao existe para esta corretora/operador.'
            using errcode = '22023';
    end if;
    if v_source_import is not null and not exists (
        select 1 from fiscal.document_imports di
        where di.id = v_source_import and di.owner_id = v_owner
    ) then
        raise exception 'Importacao de origem nao existe para este operador.'
            using errcode = '22023';
    end if;

    if p_supersedes_id is null then
        v_version := 1;
        if v_lineage_in is not null then
            raise exception 'Nota raiz nao pode informar note_lineage_id; use null para herdar o proprio id.'
                using errcode = '22023';
        end if;
        v_lineage := null;
    else
        select * into v_prev
        from fiscal.notes
        where id = p_supersedes_id and owner_id = v_owner;
        if not found then
            raise exception 'Nota a substituir nao existe para este operador.'
                using errcode = '42501';
        end if;
        if v_prev.status <> 'lancada' then
            raise exception 'So a versao vigente pode ser substituida.'
                using errcode = '22023';
        end if;
        if v_prev.broker_id <> v_broker
           or v_prev.account_id is distinct from v_account
           or v_prev.trade_date <> v_trade_date
           or v_prev.note_number <> (v_header ->> 'note_number')
           or v_prev.note_sheet <> (v_header ->> 'note_sheet')::integer
           or v_prev.mode <> (v_header ->> 'mode') then
            raise exception 'A correcao precisa manter a identidade da nota.'
                using errcode = '22023';
        end if;
        if v_lineage_in is not null
           and v_lineage_in is distinct from coalesce(v_prev.note_lineage_id, v_prev.id) then
            raise exception 'note_lineage_id nao confere com a versao anterior.'
                using errcode = '22023';
        end if;
        v_lineage := coalesce(v_prev.note_lineage_id, v_prev.id);
        if fiscal.note_content_hash(v_prev.content) = v_hash then
            raise exception 'A correcao nao alterou o conteudo da nota.'
                using errcode = '22023';
        end if;
        if p_correction_reason is null or btrim(p_correction_reason) = '' then
            raise exception 'Correcao exige correction_reason.'
                using errcode = '22023';
        end if;
        v_version := v_prev.version + 1;
    end if;

    insert into fiscal.notes (
        owner_id, client_id, note_lineage_id, broker_id, account_id,
        account_label_snapshot, mode, note_number, note_sheet, trade_date,
        source, source_import_id, status, version, supersedes_id,
        gross_value, total_purchases, total_sales, total_costs, total_net,
        total_conference, irrf, irrf_day_trade, irrf_section_status,
        content, content_sha256, correction_reason, corrected_at
    ) values (
        v_owner, p_client_id, v_lineage, v_broker, v_account,
        nullif(v_header ->> 'account_label', ''), v_header ->> 'mode',
        v_header ->> 'note_number', (v_header ->> 'note_sheet')::integer,
        v_trade_date, v_source, v_source_import, 'lancada', v_version,
        p_supersedes_id,
        (v_summary ->> 'gross_value')::numeric,
        (v_summary ->> 'total_purchases')::numeric,
        (v_summary ->> 'total_sales')::numeric,
        (v_summary ->> 'total_costs')::numeric,
        (v_summary ->> 'total_net')::numeric,
        case when jsonb_typeof(v_summary -> 'total_conference') = 'null'
             then null else (v_summary ->> 'total_conference')::numeric end,
        0, 0, v_irrf_status, p_content, v_hash,
        p_correction_reason,
        case when p_supersedes_id is null then null else now() end
    )
    returning * into v_note;

    -- Grupos de posicao antes das linhas.
    for v_group in select value from jsonb_array_elements(p_position_groups)
    loop
        if jsonb_typeof(v_group) <> 'object'
           or not (v_group ? 'group_key') or not (v_group ? 'ticker')
           or not (v_group ? 'lot_type') or not (v_group ? 'operational_strategy') then
            raise exception 'Grupo v3 invalido.' using errcode = '22023';
        end if;
        if v_group ->> 'group_key' = any(v_group_keys) then
            raise exception 'group_key repetido.' using errcode = '22023';
        end if;
        v_group_keys := array_append(v_group_keys, v_group ->> 'group_key');
        select id into v_instrument from fiscal.instruments
        where ticker = upper(btrim(v_group ->> 'ticker'));
        if not found then
            raise exception 'Instrumento do grupo nao cadastrado.' using errcode = 'P0002';
        end if;
        insert into fiscal.position_groups (
            owner_id, note_id, group_key, account_id, instrument_id, market,
            lot_type, operational_strategy, status, notes
        ) values (
            v_owner, v_note.id, v_group ->> 'group_key', v_account, v_instrument,
            'a_vista', v_group ->> 'lot_type', v_group ->> 'operational_strategy',
            coalesce(v_group ->> 'status', 'rascunho'),
            nullif(v_group ->> 'notes', '')
        ) returning id into v_group_id;
        v_group_map := v_group_map || jsonb_build_object(v_group ->> 'group_key', v_group_id::text);
    end loop;

    -- Linhas.
    for v_line in select value from jsonb_array_elements(p_content -> 'lines')
    loop
        v_line_number := (v_line ->> 'line_number')::integer;
        v_client_line := (v_line ->> 'client_line_id')::uuid;
        v_lineage := (v_line ->> 'line_lineage_id')::uuid;
        v_sup_line := nullif(v_line ->> 'supersedes_line_id', '')::uuid;
        v_ticker := upper(btrim(v_line ->> 'ticker'));
        v_exec_status := v_line ->> 'execution_time_status';
        if jsonb_typeof(v_line -> 'executed_at') = 'null' then
            v_exec_at := null;
        else
            v_exec_at := (v_line ->> 'executed_at')::timestamptz;
        end if;

        select id into v_instrument from fiscal.instruments where ticker = v_ticker;
        if not found then
            raise exception 'Instrumento % nao cadastrado.', v_ticker using errcode = 'P0002';
        end if;

        if jsonb_typeof(v_line -> 'position_group_key') = 'null' then
            v_group_id := null;
        else
            v_group_id := nullif(v_group_map ->> (v_line ->> 'position_group_key'), '')::uuid;
            if v_group_id is null then
                raise exception 'position_group_key nao corresponde a grupo criado nesta chamada.'
                    using errcode = '22023';
            end if;
        end if;

        if v_sup_line is not null then
            if p_supersedes_id is null then
                raise exception 'supersedes_line_id exige supersedes_id.'
                    using errcode = '22023';
            end if;
            if not exists (
                select 1 from fiscal.trades t
                where t.id = v_sup_line
                  and t.owner_id = v_owner
                  and t.note_id = p_supersedes_id
                  and t.line_lineage_id = v_lineage
            ) then
                raise exception 'supersedes_line_id nao pertence a nota anterior ou a mesma linhagem.'
                    using errcode = '22023';
            end if;
        end if;

        insert into fiscal.trades (
            owner_id, account_id, instrument_id, trade_date, executed_at,
            side, quantity, price, gross_value, fees, irrf, modality,
            tax_modality, tax_modality_origin, tax_modality_reviewed_by,
            market, lot_type, operational_strategy, operational_strategy_origin,
            operational_strategy_reviewed_by, execution_time_status,
            position_group_id, execution_ref, note_id, line_number, direction,
            client_line_id, line_lineage_id, supersedes_line_id
        ) values (
            v_owner, v_account, v_instrument, v_trade_date, v_exec_at,
            v_line ->> 'side', (v_line ->> 'quantity')::numeric,
            (v_line ->> 'price')::numeric, (v_line ->> 'gross_value')::numeric,
            0, 0, nullif(v_line ->> 'modality_original', ''),
            v_line ->> 'tax_modality',
            case when v_line ->> 'tax_modality' = 'nao_classificado'
                 then 'nao_classificado'
                 when v_source = 'manual' then 'humana' else 'extraida' end,
            case when v_line ->> 'tax_modality' = 'nao_classificado'
                 then null else v_owner end,
            v_line ->> 'market', nullif(v_line ->> 'lot_type', ''),
            v_line ->> 'operational_strategy', 'humana', v_owner,
            v_exec_status, v_group_id,
            p_client_id::text || ':' || v_line_number::text,
            v_note.id, v_line_number, v_line ->> 'direction',
            v_client_line, v_lineage, v_sup_line
        ) returning id into v_trade_id;

        if v_sup_line is not null and p_supersedes_id is null then
            raise exception 'supersedes_line_id exige supersedes_id.'
                using errcode = '22023';
        end if;
    end loop;

    update fiscal.position_groups g
       set status = 'aberto', opened_at = coalesce(g.opened_at, now())
     where g.owner_id = v_owner
       and g.status = 'rascunho'
       and exists (
           select 1 from fiscal.trades t
           where t.position_group_id = g.id and t.note_id = v_note.id
       );

    -- Custos: IDs, parentesco e ordem topologica resolvidos antes do INSERT.
    for v_cost in select * from fiscal.v3_cost_plan(p_costs) order by ordinal
    loop
        v_amount := nullif(v_cost.item ->> 'amount_cents', '')::bigint;
        insert into fiscal.note_cost_items (
            id, owner_id, note_id, import_row_id, item_key, line_number,
            parent_item_id, item_kind, original_label, normalized_code, section,
            amount_cents, direction, read_status,
            financial_reconciliation_treatment, tax_cost_treatment,
            source_text
        ) values (
            v_cost.item_id, v_owner, v_note.id,
            nullif(v_cost.item ->> 'import_row_id', '')::uuid,
            v_cost.item_key,
            nullif(v_cost.item ->> 'line_number', '')::integer,
            v_cost.parent_item_id,
            v_cost.item ->> 'item_kind', v_cost.item ->> 'original_label',
            nullif(v_cost.item ->> 'normalized_code', ''),
            nullif(v_cost.item ->> 'section', ''),
            v_amount, nullif(v_cost.item ->> 'direction', ''),
            v_cost.item ->> 'read_status',
            v_cost.item ->> 'financial_reconciliation_treatment',
            v_cost.item ->> 'tax_cost_treatment',
            nullif(v_cost.item ->> 'source_text', '')
        );
        v_item_map := v_item_map || jsonb_build_object(v_cost.item_key, v_cost.item_id::text);

        insert into fiscal.note_cost_item_reviews (
            owner_id, cost_item_id, financial_treatment, tax_treatment,
            financial_origin, tax_origin, financial_status, tax_status,
            justification, documentary_reference, normative_reference,
            reviewed_by, reviewed_at
        ) values (
            v_owner, v_cost.item_id,
            v_cost.item ->> 'financial_reconciliation_treatment',
            v_cost.item ->> 'tax_cost_treatment',
            'humano', 'humano', 'pendente', 'pendente',
            coalesce(nullif(v_cost.item ->> 'justification', ''), 'Classificacao inicial v3.'),
            nullif(v_cost.item ->> 'documentary_reference', ''),
            nullif(v_cost.item ->> 'normative_reference', ''),
            v_owner, now()
        ) returning id into v_irrf_group;
        update fiscal.note_cost_items
           set current_review_id = v_irrf_group
         where id = v_cost.item_id and owner_id = v_owner;
    end loop;

    -- Rateios manuais.
    for v_alloc in select value from jsonb_array_elements(p_allocations)
    loop
        if jsonb_typeof(v_alloc) <> 'object'
           or not (v_alloc ? 'cost_item_key')
           or not (v_alloc ? 'trade_line_number')
           or not (v_alloc ? 'allocation_purpose')
           or not (v_alloc ? 'amount_cents')
           or not (v_alloc ? 'justification') then
            raise exception 'Rateio v3 invalido.' using errcode = '22023';
        end if;
        v_item_id := nullif(v_item_map ->> (v_alloc ->> 'cost_item_key'), '')::uuid;
        if v_item_id is null then
            raise exception 'cost_item_key do rateio nao existe nesta chamada.'
                using errcode = '22023';
        end if;
        select id into v_trade_id
        from fiscal.trades
        where note_id = v_note.id
          and line_number = (v_alloc ->> 'trade_line_number')::integer;
        if not found then
            raise exception 'trade_line_number do rateio nao existe na nota.'
                using errcode = '22023';
        end if;
        insert into fiscal.note_cost_allocations (
            owner_id, note_id, cost_item_id, trade_id, allocation_purpose,
            amount_cents, method, justification, status
        ) values (
            v_owner, v_note.id, v_item_id, v_trade_id,
            v_alloc ->> 'allocation_purpose',
            (v_alloc ->> 'amount_cents')::bigint,
            'manual', v_alloc ->> 'justification',
            coalesce(v_alloc ->> 'status', 'proposta')
        ) returning id into v_alloc_id;
    end loop;

    -- Agrupamentos de IRRF.
    for v_irrf in select value from jsonb_array_elements(p_irrf_groups)
    loop
        if jsonb_typeof(v_irrf) <> 'object'
           or not (v_irrf ? 'group_key') then
            raise exception 'Grupo de IRRF v3 invalido.' using errcode = '22023';
        end if;
        insert into fiscal.note_irrf_groups (
            owner_id, note_id, group_key, status, confirmed_by, confirmed_at
        ) values (
            v_owner, v_note.id, v_irrf ->> 'group_key',
            coalesce(v_irrf ->> 'status', 'pendente'),
            case when (v_irrf ->> 'status') = 'confirmado' then v_owner else null end,
            case when (v_irrf ->> 'status') = 'confirmado' then now() else null end
        ) returning id into v_irrf_group;
        v_irrf_map := v_irrf_map || jsonb_build_object(v_irrf ->> 'group_key', v_irrf_group::text);
    end loop;

    -- Ocorrencias de IRRF.
    for v_irrf in select value from jsonb_array_elements(p_irrf)
    loop
        if jsonb_typeof(v_irrf) <> 'object'
           or not (v_irrf ? 'source_kind') or not (v_irrf ? 'read_status')
           or not (v_irrf ? 'tax_modality') or not (v_irrf ? 'net_treatment') then
            raise exception 'Ocorrencia de IRRF v3 invalida.' using errcode = '22023';
        end if;
        if jsonb_typeof(v_irrf -> 'group_key') <> 'null' then
            v_irrf_group := nullif(v_irrf_map ->> (v_irrf ->> 'group_key'), '')::uuid;
            if v_irrf_group is null then
                raise exception 'group_key de IRRF nao criado nesta chamada.'
                    using errcode = '22023';
            end if;
        else
            v_irrf_group := null;
        end if;
        if not (v_irrf ? 'trade_line_number')
           or jsonb_typeof(v_irrf -> 'trade_line_number') = 'null' then
            v_trade_id := null;
        else
            select id into v_trade_id from fiscal.trades
            where note_id = v_note.id
              and line_number = (v_irrf ->> 'trade_line_number')::integer;
            if not found then
                raise exception 'trade_line_number de IRRF nao existe na nota.'
                    using errcode = '22023';
            end if;
        end if;
        insert into fiscal.note_irrf (
            owner_id, note_id, tax_modality, irrf_group_id, source_kind,
            source_item_key, import_row_id, evidence_document_id, trade_id,
            read_status, document_value_cents, document_base_cents,
            calculated_value_cents, withheld_value_cents,
            compensable_balance_cents, net_treatment
        ) values (
            v_owner, v_note.id, v_irrf ->> 'tax_modality', v_irrf_group,
            v_irrf ->> 'source_kind', nullif(v_irrf ->> 'source_item_key', ''),
            nullif(v_irrf ->> 'import_row_id', '')::uuid,
            nullif(v_irrf ->> 'evidence_document_id', '')::uuid,
            v_trade_id, v_irrf ->> 'read_status',
            nullif(v_irrf ->> 'document_value_cents', '')::bigint,
            nullif(v_irrf ->> 'document_base_cents', '')::bigint,
            nullif(v_irrf ->> 'calculated_value_cents', '')::bigint,
            nullif(v_irrf ->> 'withheld_value_cents', '')::bigint,
            nullif(v_irrf ->> 'compensable_balance_cents', '')::bigint,
            v_irrf ->> 'net_treatment'
        );
    end loop;

    -- Documentos da nota.
    for v_doc in select value from jsonb_array_elements(p_documents)
    loop
        if jsonb_typeof(v_doc) <> 'object'
           or not (v_doc ? 'document_id') or not (v_doc ? 'role') then
            raise exception 'Documento de nota v3 invalido.' using errcode = '22023';
        end if;
        v_doc_id := (v_doc ->> 'document_id')::uuid;
        v_import_id := nullif(v_doc ->> 'import_id', '')::uuid;
        if not exists (
            select 1 from fiscal.documents d
            where d.id = v_doc_id and d.owner_id = v_owner
        ) then
            raise exception 'Documento nao existe para este operador.'
                using errcode = '22023';
        end if;
        insert into fiscal.note_documents (
            owner_id, note_id, document_id, role, import_id, notes
        ) values (
            v_owner, v_note.id, v_doc_id, v_doc ->> 'role', v_import_id,
            nullif(v_doc ->> 'notes', '')
        );
    end loop;

    -- Origem por importacao: garante ao menos um vinculo com o documento.
    if v_source_import is not null then
        select document_id into v_doc_id
        from fiscal.document_imports
        where id = v_source_import and owner_id = v_owner;
        if not exists (
            select 1 from fiscal.note_documents nd
            where nd.note_id = v_note.id
              and nd.document_id = v_doc_id
              and nd.import_id = v_source_import
        ) then
            insert into fiscal.note_documents (
                owner_id, note_id, document_id, role, import_id
            ) values (
                v_owner, v_note.id, v_doc_id,
                case when p_supersedes_id is null then 'original' else 'retificador' end,
                v_source_import
            );
        end if;
    end if;

    -- Transferencias de custodia.
    for v_transfer in select value from jsonb_array_elements(p_custody_transfers)
    loop
        if jsonb_typeof(v_transfer) <> 'object'
           or not (v_transfer ? 'from_account_id') or not (v_transfer ? 'to_account_id')
           or not (v_transfer ? 'ticker') or not (v_transfer ? 'quantity')
           or not (v_transfer ? 'effective_date') or not (v_transfer ? 'reason') then
            raise exception 'Transferencia v3 invalida.' using errcode = '22023';
        end if;
        select id into v_instrument from fiscal.instruments
        where ticker = upper(btrim(v_transfer ->> 'ticker'));
        if not found then
            raise exception 'Instrumento da transferencia nao cadastrado.'
                using errcode = 'P0002';
        end if;
        if not exists (select 1 from fiscal.accounts a
            where a.id = (v_transfer ->> 'from_account_id')::uuid
              and a.owner_id = v_owner)
           or not exists (select 1 from fiscal.accounts a
            where a.id = (v_transfer ->> 'to_account_id')::uuid
              and a.owner_id = v_owner) then
            raise exception 'Conta da transferencia nao existe para este operador.'
                using errcode = '22023';
        end if;
        v_cost_status := coalesce(v_transfer ->> 'cost_status', 'pendente');
        v_cost_basis := nullif(v_transfer ->> 'transferred_cost_basis_cents', '')::bigint;
        if not (v_transfer ? 'transfer_fee_item_key')
           or jsonb_typeof(v_transfer -> 'transfer_fee_item_key') = 'null' then
            v_fee_item := null;
        else
            v_fee_item := nullif(v_item_map ->> (v_transfer ->> 'transfer_fee_item_key'), '')::uuid;
            if v_fee_item is null then
                raise exception 'transfer_fee_item_key nao existe nos custos desta chamada.'
                    using errcode = '22023';
            end if;
        end if;
        if v_cost_status = 'identificado' and v_cost_basis is null then
            raise exception 'Custo transportado identificado exige valor.'
                using errcode = '22023';
        end if;
        insert into fiscal.custody_transfers (
            owner_id, note_id, from_account_id, to_account_id, instrument_id,
            quantity, transferred_cost_basis_cents, cost_status,
            transfer_fee_cost_item_id, effective_date, document_id,
            status, reason, confirmed_by, confirmed_at
        ) values (
            v_owner, v_note.id,
            (v_transfer ->> 'from_account_id')::uuid,
            (v_transfer ->> 'to_account_id')::uuid,
            v_instrument,
            (v_transfer ->> 'quantity')::numeric,
            v_cost_basis, v_cost_status, v_fee_item,
            (v_transfer ->> 'effective_date')::date,
            nullif(v_transfer ->> 'document_id', '')::uuid,
            coalesce(v_transfer ->> 'status', 'rascunho'),
            v_transfer ->> 'reason',
            case when coalesce(v_transfer ->> 'status', 'rascunho') = 'confirmada'
                 then v_owner else null end,
            case when coalesce(v_transfer ->> 'status', 'rascunho') = 'confirmada'
                 then now() else null end
        ) returning id into v_transfer_id;
        v_transfer_ids := array_append(v_transfer_ids, v_transfer_id);

        insert into fiscal.position_adjustments (
            owner_id, account_id, instrument_id, kind, quantity_delta,
            cost_delta, cost_status, effective_date, reason, document_id,
            transfer_id, leg_role
        ) values
        (
            v_owner, (v_transfer ->> 'from_account_id')::uuid, v_instrument,
            'transferencia_saida', -((v_transfer ->> 'quantity')::numeric),
            case when v_cost_status = 'identificado' then -v_cost_basis else null end,
            v_cost_status, (v_transfer ->> 'effective_date')::date,
            v_transfer ->> 'reason', nullif(v_transfer ->> 'document_id', '')::uuid,
            v_transfer_id, 'saida'
        ),
        (
            v_owner, (v_transfer ->> 'to_account_id')::uuid, v_instrument,
            'transferencia_entrada', (v_transfer ->> 'quantity')::numeric,
            case when v_cost_status = 'identificado' then v_cost_basis else null end,
            v_cost_status, (v_transfer ->> 'effective_date')::date,
            v_transfer ->> 'reason', nullif(v_transfer ->> 'document_id', '')::uuid,
            v_transfer_id, 'entrada'
        );
    end loop;

    return jsonb_build_object(
        'status', 'created',
        'replayed', false,
        'id', v_note.id,
        'client_id', v_note.client_id,
        'note_lineage_id', v_note.note_lineage_id,
        'version', v_note.version,
        'note_status', v_note.status,
        'supersedes_id', v_note.supersedes_id,
        'content_sha256', v_note.content_sha256,
        'line_ids', (select jsonb_agg(jsonb_build_object(
            'line_number', t.line_number,
            'client_line_id', t.client_line_id,
            'trade_id', t.id) order by t.line_number)
            from fiscal.trades t where t.note_id = v_note.id),
        'cost_item_ids', (select jsonb_agg(jsonb_build_object(
            'item_key', i.item_key, 'id', i.id) order by i.item_key)
            from fiscal.note_cost_items i where i.note_id = v_note.id),
        'irrf_ids', (select jsonb_agg(jsonb_build_object('id', i.id))
            from fiscal.note_irrf i where i.note_id = v_note.id),
        'position_group_ids', (select jsonb_agg(jsonb_build_object('id', g.id))
            from fiscal.position_groups g
            where g.id in (select t.position_group_id from fiscal.trades t
                           where t.note_id = v_note.id and t.position_group_id is not null)),
        'transfer_ids', (select jsonb_agg(jsonb_build_object('id', t.id))
            from unnest(v_transfer_ids) as t(id)),
        'allocation_ids', (select jsonb_agg(jsonb_build_object('id', a.id))
            from fiscal.note_cost_allocations a
            where a.note_id = v_note.id)
    );
end;
$$;

comment on function fiscal.create_note_v3(uuid, jsonb, jsonb, jsonb, jsonb, jsonb, jsonb, jsonb, uuid, text, jsonb) is
  'Cria nota v3 + linhas + custos + rateios + IRRF + documentos + grupos + transferencias atomicamente; SECURITY INVOKER.';

-- ---------------------------------------------------------------------------
-- 11. Privilegios das funcoes
-- ---------------------------------------------------------------------------

revoke all on function fiscal.validate_note_content_v3(jsonb) from public;
revoke all on function fiscal.validate_note_content_v3(jsonb) from anon;
revoke all on function fiscal.validate_note_content_v3(jsonb) from authenticated;
grant execute on function fiscal.validate_note_content_v3(jsonb) to authenticated;
revoke all on function fiscal.validate_note_content_v3_math(jsonb) from public;
revoke all on function fiscal.validate_note_content_v3_math(jsonb) from anon;
revoke all on function fiscal.validate_note_content_v3_math(jsonb) from authenticated;

revoke all on function fiscal.guard_note_insert() from public;
revoke all on function fiscal.guard_note_insert() from anon;
revoke all on function fiscal.guard_note_insert() from authenticated;
revoke all on function fiscal.guard_trade_note_insert() from public;
revoke all on function fiscal.guard_trade_note_insert() from anon;
revoke all on function fiscal.guard_trade_note_insert() from authenticated;
revoke all on function fiscal.guard_note_account() from public;
revoke all on function fiscal.guard_note_account() from anon;
revoke all on function fiscal.guard_note_account() from authenticated;
revoke all on function fiscal.set_note_lineage() from public;
revoke all on function fiscal.set_note_lineage() from anon;
revoke all on function fiscal.set_note_lineage() from authenticated;
revoke all on function fiscal.guard_trade_position_group() from public;
revoke all on function fiscal.guard_trade_position_group() from anon;
revoke all on function fiscal.guard_trade_position_group() from authenticated;
revoke all on function fiscal.check_irrf_section() from public;
revoke all on function fiscal.check_irrf_section() from anon;
revoke all on function fiscal.check_irrf_section() from authenticated;
revoke all on function fiscal.check_transfer_legs() from public;
revoke all on function fiscal.check_transfer_legs() from anon;
revoke all on function fiscal.check_transfer_legs() from authenticated;
revoke all on function fiscal.check_cost_allocations() from public;
revoke all on function fiscal.check_cost_allocations() from anon;
revoke all on function fiscal.check_cost_allocations() from authenticated;
revoke all on function fiscal.check_note_source_import() from public;
revoke all on function fiscal.check_note_source_import() from anon;
revoke all on function fiscal.check_note_source_import() from authenticated;
revoke all on function fiscal.guard_note_cost_item_update() from public;
revoke all on function fiscal.guard_note_cost_item_update() from anon;
revoke all on function fiscal.guard_note_cost_item_update() from authenticated;
revoke all on function fiscal.v3_cost_plan(jsonb) from public;
revoke all on function fiscal.v3_cost_plan(jsonb) from anon;
revoke all on function fiscal.v3_cost_plan(jsonb) from authenticated;
revoke all on function fiscal.guard_v3_window_only() from public;
revoke all on function fiscal.guard_v3_window_only() from anon;
revoke all on function fiscal.guard_v3_window_only() from authenticated;
revoke all on function fiscal.guard_position_group_update() from public;
revoke all on function fiscal.guard_position_group_update() from anon;
revoke all on function fiscal.guard_position_group_update() from authenticated;

revoke all on function fiscal.guard_note_identity() from public;
revoke all on function fiscal.guard_note_identity() from anon;
revoke all on function fiscal.guard_note_identity() from authenticated;
revoke all on function fiscal.guard_trade_note_link() from public;
revoke all on function fiscal.guard_trade_note_link() from anon;
revoke all on function fiscal.guard_trade_note_link() from authenticated;
revoke all on function fiscal.guard_authorship() from public;
revoke all on function fiscal.guard_authorship() from anon;
revoke all on function fiscal.guard_authorship() from authenticated;
revoke all on function fiscal.check_irrf_section_for_note(uuid) from public;
revoke all on function fiscal.check_irrf_section_for_note(uuid) from anon;
grant execute on function fiscal.check_irrf_section_for_note(uuid) to authenticated;
revoke all on function fiscal.check_transfer_legs_for_transfer(uuid) from public;
revoke all on function fiscal.check_transfer_legs_for_transfer(uuid) from anon;
grant execute on function fiscal.check_transfer_legs_for_transfer(uuid) to authenticated;
revoke all on function fiscal.check_cost_allocations_for_item(uuid) from public;
revoke all on function fiscal.check_cost_allocations_for_item(uuid) from anon;
grant execute on function fiscal.check_cost_allocations_for_item(uuid) to authenticated;
revoke all on function fiscal.check_cost_item_allocations() from public;
revoke all on function fiscal.check_cost_item_allocations() from anon;
revoke all on function fiscal.check_cost_item_allocations() from authenticated;
revoke all on function fiscal.check_cost_review_allocations() from public;
revoke all on function fiscal.check_cost_review_allocations() from anon;
revoke all on function fiscal.check_cost_review_allocations() from authenticated;

revoke all on function fiscal.create_note_v3(uuid, jsonb, jsonb, jsonb, jsonb, jsonb, jsonb, jsonb, uuid, text, jsonb) from public;
revoke all on function fiscal.create_note_v3(uuid, jsonb, jsonb, jsonb, jsonb, jsonb, jsonb, jsonb, uuid, text, jsonb) from anon;
-- A RPC v3 fica indisponivel ate a Migration 10 instalar o hash de componentes,
-- as constraints finais e o corpo endurecido.
revoke all on function fiscal.create_note_v3(uuid, jsonb, jsonb, jsonb, jsonb, jsonb, jsonb, jsonb, uuid, text, jsonb) from authenticated;

-- A RPC v3 e invoker e chama funcoes puras da 06/08.
grant execute on function fiscal.note_content_hash(jsonb) to authenticated;
grant execute on function fiscal.note_number_field(jsonb, text) to authenticated;
grant execute on function fiscal.validate_note_content(jsonb) to authenticated;
