-- Migration 17: identidade semantica, multiplos lotes por periodo e origem documental.
-- A Migration 16 permanece intacta. Esta migration e aditiva e deve ser homologada
-- em banco local antes de qualquer aplicacao remota.

create extension if not exists pgcrypto with schema extensions;

-- Migration 04 ja tornou origin_year nullable. A Migration 16 apenas voltou a
-- exigir ano na RPC; aqui ajustamos a constraint original, sem repetir ALTER NULL.
alter table fiscal.credit_lots
    drop constraint if exists credit_lots_origin_year_check;

alter table fiscal.credit_lots
    add constraint credit_lots_origin_year_range
    check (origin_year is null or origin_year between 1990 and 2100);

-- A unicidade por ano inteiro impedia lotes independentes de mesma competencia.
drop index if exists fiscal.credit_lots_owner_origin_year_uidx;

alter table fiscal.credit_lots
    add column if not exists source_import_id uuid,
    add column if not exists source_item_key text,
    add column if not exists payload_fingerprint_version text,
    add column if not exists payload_fingerprint text,
    add column if not exists manual_duplicate_review boolean not null default false,
    add column if not exists semantic_duplicate_warning jsonb;

alter table fiscal.credit_lots
    add constraint credit_lots_source_import_owner_fk
        foreign key (source_import_id, owner_id)
        references fiscal.document_imports (id, owner_id),
    add constraint credit_lots_source_item_key_shape
        check (
            (source_item_key is null or
             (source_document_id is not null
              and length(btrim(source_item_key)) between 1 and 500))
            and (source_import_id is null or source_item_key is not null)
        ),
    add constraint credit_lots_fingerprint_pair
        check (
            (payload_fingerprint_version is null and payload_fingerprint is null)
            or
            (payload_fingerprint_version is not null
             and payload_fingerprint_version = 'credit-lot-create:v1'
             and payload_fingerprint ~ '^[0-9a-f]{64}$')
        ),
    add constraint credit_lots_semantic_warning_object
        check (semantic_duplicate_warning is null
               or jsonb_typeof(semantic_duplicate_warning) = 'array');

create unique index if not exists credit_lots_owner_document_item_uidx
    on fiscal.credit_lots (owner_id, source_document_id, source_item_key)
    where source_document_id is not null and source_item_key is not null;

comment on column fiscal.credit_lots.source_item_key is
    'Identidade semantica estavel do item fiscal dentro do documento; nao usar pagina, ordem ou indice de parser.';
comment on column fiscal.credit_lots.source_import_id is
    'Execucao concluida do parser que produziu o item; parser e versao permanecem na tabela document_imports.';
comment on column fiscal.credit_lots.payload_fingerprint is
    'SHA-256 calculado no servidor sobre payload canonico versionado; nao inclui o aceite de alerta manual.';
comment on column fiscal.credit_lots.manual_duplicate_review is
    'Indica que o operador reconheceu e prosseguiu apesar de alerta de possivel duplicidade manual.';
comment on column fiscal.credit_lots.semantic_duplicate_warning is
    'Candidatos de possivel duplicidade manual encontrados no momento da inclusao; nunca mescla nem exclui lotes.';

-- Guarda a primeira tentativa quando a criacao exige confirmacao manual.
-- Sem esta reserva, o mesmo client_id poderia ser repetido com outro payload
-- antes do aceite, contornando a verificacao de fingerprint.
create table if not exists fiscal.credit_lot_create_confirmations (
    owner_id uuid not null,
    client_id uuid not null,
    payload_fingerprint_version text not null
        check (payload_fingerprint_version = 'credit-lot-create:v1'),
    payload_fingerprint text not null
        check (payload_fingerprint ~ '^[0-9a-f]{64}$'),
    semantic_duplicate_warning jsonb not null
        check (jsonb_typeof(semantic_duplicate_warning) = 'array'
               and jsonb_array_length(semantic_duplicate_warning) > 0),
    created_at timestamptz not null default now(),
    primary key (owner_id, client_id)
);

alter table fiscal.credit_lot_create_confirmations enable row level security;
revoke all on table fiscal.credit_lot_create_confirmations
    from public, anon, authenticated;

comment on table fiscal.credit_lot_create_confirmations is
    'Reserva interna de fingerprint para tentativas de criacao pendentes de aceite de alerta manual.';

create or replace function fiscal.guard_credit_lot_update()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
    if new.id is distinct from old.id
       or new.owner_id is distinct from old.owner_id
       or new.client_id is distinct from old.client_id
       or new.kind is distinct from old.kind
       or new.modality is distinct from old.modality
       or new.asset_category is distinct from old.asset_category
       or new.market is distinct from old.market
       or new.origin_year is distinct from old.origin_year
       or new.origin_month is distinct from old.origin_month
       or new.original_amount is distinct from old.original_amount
       or new.source_kind is distinct from old.source_kind
       or new.source_reference is distinct from old.source_reference
       or new.source_document_id is distinct from old.source_document_id
       or new.source_import_id is distinct from old.source_import_id
       or new.source_item_key is distinct from old.source_item_key
       or new.creation_reason is distinct from old.creation_reason
       or new.payload_fingerprint_version is distinct from old.payload_fingerprint_version
       or new.payload_fingerprint is distinct from old.payload_fingerprint
       or new.manual_duplicate_review is distinct from old.manual_duplicate_review
       or new.semantic_duplicate_warning is distinct from old.semantic_duplicate_warning
       or new.created_at is distinct from old.created_at then
        raise exception 'Campos de identidade, origem e fingerprint do credito sao imutaveis.'
            using errcode = '23000';
    end if;

    if old.status = 'rejeitado' and new.status <> 'rejeitado' then
        raise exception 'Credito rejeitado nao pode voltar a outra situacao.';
    end if;

    if old.status = 'homologado' and new.status = 'pendente_conciliacao' then
        raise exception 'Homologacao nao pode ser desfeita por edicao; registre um novo credito.';
    end if;

    if new.status = 'homologado'
       and (new.requires_analysis
            or new.evidence_reference is null
            or btrim(new.evidence_reference) = '') then
        raise exception 'Homologacao exige analise concluida e evidencia.';
    end if;

    if new.status = 'homologado'
       and new.source_kind = 'relato_operador'
       and lower(btrim(new.evidence_reference)) = lower(btrim(new.source_reference)) then
        raise exception 'O relato de origem nao e evidencia suficiente para homologar.';
    end if;

    if new.status = 'rejeitado' and new.requires_analysis then
        raise exception 'Credito rejeitado precisa ter analise concluida.';
    end if;

    return new;
end;
$$;

create or replace function fiscal.create_credit_lot_v2(
    p_client_id uuid,
    p_kind text,
    p_modality text,
    p_asset_category text,
    p_market text,
    p_origin_year integer,
    p_origin_month integer,
    p_original_amount_cents bigint,
    p_source_kind text,
    p_source_reference text,
    p_reason text,
    p_occurred_on date,
    p_source_document_id uuid default null,
    p_source_import_id uuid default null,
    p_source_item_key text default null,
    p_acknowledge_manual_duplicate boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_owner uuid := auth.uid();
    v_lot fiscal.credit_lots%rowtype;
    v_amount numeric(18,2);
    v_source_reference text;
    v_reason text;
    v_item_key text;
    v_payload jsonb;
    v_fingerprint text;
    v_existing_warning jsonb;
    v_confirmation fiscal.credit_lot_create_confirmations%rowtype;
    v_doc_kind text;
    v_import_document_id uuid;
    v_import_status text;
    v_trim_chars text := ' '
        || pg_catalog.chr(9) || pg_catalog.chr(10) || pg_catalog.chr(11)
        || pg_catalog.chr(12) || pg_catalog.chr(13)
        || pg_catalog.chr(160) || pg_catalog.chr(5760)
        || pg_catalog.chr(8192) || pg_catalog.chr(8193) || pg_catalog.chr(8194)
        || pg_catalog.chr(8195) || pg_catalog.chr(8196) || pg_catalog.chr(8197)
        || pg_catalog.chr(8198) || pg_catalog.chr(8199) || pg_catalog.chr(8200)
        || pg_catalog.chr(8201) || pg_catalog.chr(8202)
        || pg_catalog.chr(8232) || pg_catalog.chr(8233) || pg_catalog.chr(8239)
        || pg_catalog.chr(8287) || pg_catalog.chr(12288) || pg_catalog.chr(65279);
begin
    if v_owner is null then
        raise exception 'Sessao autenticada obrigatoria.'
            using errcode = '42501';
    end if;

    v_source_reference := pg_catalog.btrim(coalesce(p_source_reference, ''), v_trim_chars);
    v_reason := pg_catalog.btrim(coalesce(p_reason, ''), v_trim_chars);
    v_item_key := nullif(pg_catalog.btrim(coalesce(p_source_item_key, ''), v_trim_chars), '');

    if p_client_id is null
       or p_kind is null or p_kind not in ('prejuizo', 'irrf')
       or p_modality is null or p_modality not in ('comum', 'day_trade')
       or p_asset_category is null
       or p_market is null
       or p_original_amount_cents is null
       or p_original_amount_cents <= 0
       or p_original_amount_cents > 999999999999999999
       or p_source_kind is null
       or p_source_kind not in ('declaracao_irpf', 'darf', 'extrato', 'relato_operador')
       or p_source_reference is null
       or length(v_source_reference) not between 1 and 1000
       or p_reason is null
       or length(v_reason) not between 1 and 1000
       or p_occurred_on is null
       or not isfinite(p_occurred_on)
       or (p_origin_year is not null and p_origin_year not between 1990 and 2100)
       or (p_origin_month is not null and
           (p_origin_month not between 1 and 12 or p_origin_year is null))
       or (p_source_kind <> 'relato_operador' and p_source_document_id is null)
       or (p_source_import_id is not null and
           (p_source_document_id is null or v_item_key is null))
       or (p_source_import_id is null and v_item_key is not null and
           p_source_document_id is null) then
        raise exception 'Contrato de criacao de credito invalido.'
            using errcode = '22023';
    end if;

    if not exists (select 1 from fiscal.asset_categories c where c.code = p_asset_category)
       or not exists (select 1 from fiscal.markets m where m.code = p_market) then
        raise exception 'Categoria de ativo ou mercado nao cadastrados.'
            using errcode = '23503';
    end if;

    v_amount := (p_original_amount_cents::numeric / 100)::numeric(18,2);

    if p_source_document_id is not null then
        select d.kind
          into v_doc_kind
          from fiscal.documents d
         where d.id = p_source_document_id
           and d.owner_id = v_owner
           and d.status <> 'rejeitado';

        if not found then
            raise exception 'Documento de origem inexistente, rejeitado ou de outro proprietario.'
                using errcode = '23503';
        end if;

        if (p_source_kind = 'declaracao_irpf' and v_doc_kind <> 'declaracao_irpf')
           or (p_source_kind = 'darf' and v_doc_kind <> 'darf')
           or (p_source_kind = 'extrato'
               and v_doc_kind not in ('extrato_b3', 'relatorio_corretora', 'planilha')) then
            raise exception 'Tipo do documento nao corresponde a origem declarada.'
                using errcode = '22023';
        end if;
    end if;

    if p_source_import_id is not null then
        select i.document_id, i.status
          into v_import_document_id, v_import_status
          from fiscal.document_imports i
         where i.id = p_source_import_id
           and i.owner_id = v_owner;

        if not found
           or v_import_document_id is distinct from p_source_document_id
           or v_import_status <> 'concluida' then
            raise exception 'Importacao deve pertencer ao documento e estar concluida.'
                using errcode = '23503';
        end if;
    end if;

    if v_item_key is not null and length(v_item_key) > 500 then
        raise exception 'source_item_key excede 500 caracteres.'
            using errcode = '22023';
    end if;

    -- JSONB serializa chaves em ordem deterministica. Valores monetarios sao centavos
    -- inteiros; datas sao ISO YYYY-MM-DD; aceite do alerta nao faz parte do fingerprint.
    v_payload := jsonb_build_object(
        'version', 'credit-lot-create:v1',
        'client_id', p_client_id::text,
        'kind', p_kind,
        'modality', p_modality,
        'asset_category', p_asset_category,
        'market', p_market,
        'origin_year', p_origin_year,
        'origin_month', p_origin_month,
        'original_amount_cents', p_original_amount_cents,
        'source_kind', p_source_kind,
        'source_reference', v_source_reference,
        'reason', v_reason,
        'occurred_on', pg_catalog.to_char(p_occurred_on, 'YYYY-MM-DD'),
        'source_document_id', p_source_document_id,
        'source_import_id', p_source_import_id,
        'source_item_key', v_item_key
    );
    v_fingerprint := pg_catalog.encode(
        extensions.digest(pg_catalog.convert_to(v_payload::text, 'UTF8'), 'sha256'),
        'hex'
    );

    -- Ordem global de locks: client_id primeiro; identidade do item depois.
    perform pg_catalog.pg_advisory_xact_lock(
        pg_catalog.hashtextextended(v_owner::text || ':client:' || p_client_id::text, 0)
    );

    if p_source_document_id is not null and v_item_key is not null then
        perform pg_catalog.pg_advisory_xact_lock(
            pg_catalog.hashtextextended(
                v_owner::text || ':source-item:' || p_source_document_id::text || ':' || v_item_key,
                0
            )
        );
    end if;

    select *
      into v_lot
      from fiscal.credit_lots
     where owner_id = v_owner
       and client_id = p_client_id
     for update;

    if found then
        if v_lot.payload_fingerprint_version is distinct from 'credit-lot-create:v1'
           or v_lot.payload_fingerprint is distinct from v_fingerprint then
            raise exception 'client_id ja utilizado com payload divergente.'
                using errcode = '23505';
        end if;

        if not exists (
            select 1 from fiscal.credit_movements m
             where m.owner_id = v_owner
               and m.credit_id = v_lot.id
               and m.kind = 'inclusao'
               and m.delta = v_amount
               and m.occurred_on = p_occurred_on
        ) then
            raise exception 'Lote existente nao possui inclusao inicial esperada.'
                using errcode = '23514';
        end if;

        return jsonb_build_object(
            'credit_id', v_lot.id,
            'owner_id', v_owner,
            'client_id', p_client_id,
            'idempotent', true,
            'confirmation_required', false,
            'semantic_duplicate_warning', v_lot.semantic_duplicate_warning
        );
    end if;

    if p_source_document_id is not null and v_item_key is not null
       and exists (
           select 1
             from fiscal.credit_lots l
            where l.owner_id = v_owner
              and l.source_document_id = p_source_document_id
              and l.source_item_key = v_item_key
       ) then
        raise exception 'Item semantico deste documento ja foi materializado em outro lote.'
            using errcode = '23505';
    end if;

    -- Se uma tentativa anterior aguardava confirmacao, o client_id fica
    -- vinculado ao fingerprint original. Payload divergente nunca pode assumir
    -- a reserva; o aceite apenas confirma o payload ja apresentado.
    select *
      into v_confirmation
      from fiscal.credit_lot_create_confirmations c
     where c.owner_id = v_owner
       and c.client_id = p_client_id
     for update;

    if found then
        if v_confirmation.payload_fingerprint_version
                is distinct from 'credit-lot-create:v1'
           or v_confirmation.payload_fingerprint is distinct from v_fingerprint then
            raise exception 'client_id aguardando confirmacao foi repetido com payload divergente.'
                using errcode = '23505';
        end if;

        v_existing_warning := v_confirmation.semantic_duplicate_warning;

        if not coalesce(p_acknowledge_manual_duplicate, false) then
            return jsonb_build_object(
                'client_id', p_client_id,
                'idempotent', false,
                'confirmation_required', true,
                'semantic_duplicate_warning', v_existing_warning
            );
        end if;

        delete from fiscal.credit_lot_create_confirmations
         where owner_id = v_owner
           and client_id = p_client_id;
    else
        v_existing_warning := null;

        -- Alerta manual nao bloqueante: a primeira chamada reserva client_id
        -- + fingerprint e devolve candidatos sem criar lote nem movimento.
        if p_source_kind = 'relato_operador' and p_source_document_id is null then
            select coalesce(
                jsonb_agg(
                    jsonb_build_object(
                        'credit_id', candidates.id,
                        'source_reference', candidates.source_reference,
                        'created_at', candidates.created_at
                    )
                    order by candidates.created_at desc
                ),
                '[]'::jsonb
            )
              into v_existing_warning
              from (
                  select l.id, l.source_reference, l.created_at
                    from fiscal.credit_lots l
                   where l.owner_id = v_owner
                     and l.kind = p_kind
                     and l.modality = p_modality
                     and l.asset_category = p_asset_category
                     and l.market = p_market
                     and l.origin_year is not distinct from p_origin_year
                     and l.origin_month is not distinct from p_origin_month
                     and l.original_amount = v_amount
                     and l.source_kind = 'relato_operador'
                     and l.source_document_id is null
                   order by l.created_at desc
                   limit 5
              ) candidates;

            if jsonb_array_length(v_existing_warning) > 0
               and not coalesce(p_acknowledge_manual_duplicate, false) then
                insert into fiscal.credit_lot_create_confirmations (
                    owner_id, client_id, payload_fingerprint_version,
                    payload_fingerprint, semantic_duplicate_warning
                ) values (
                    v_owner, p_client_id, 'credit-lot-create:v1',
                    v_fingerprint, v_existing_warning
                );

                return jsonb_build_object(
                    'client_id', p_client_id,
                    'idempotent', false,
                    'confirmation_required', true,
                    'semantic_duplicate_warning', v_existing_warning
                );
            end if;
        end if;
    end if;

    insert into fiscal.credit_lots (
        owner_id, client_id, kind, modality, asset_category, market,
        origin_year, origin_month, original_amount, source_kind,
        source_reference, source_document_id, source_import_id, source_item_key,
        creation_reason, payload_fingerprint_version, payload_fingerprint,
        manual_duplicate_review, semantic_duplicate_warning,
        status, requires_analysis, evidence_reference
    ) values (
        v_owner, p_client_id, p_kind, p_modality, p_asset_category, p_market,
        p_origin_year, p_origin_month, v_amount, p_source_kind,
        v_source_reference, p_source_document_id, p_source_import_id, v_item_key,
        v_reason, 'credit-lot-create:v1', v_fingerprint,
        coalesce(p_acknowledge_manual_duplicate, false)
            and coalesce(jsonb_array_length(v_existing_warning), 0) > 0,
        nullif(v_existing_warning, '[]'::jsonb),
        'pendente_conciliacao', true, null
    )
    returning * into v_lot;

    insert into fiscal.credit_movements (
        owner_id, credit_id, kind, delta, occurred_on, reason, created_by
    ) values (
        v_owner, v_lot.id, 'inclusao', v_amount, p_occurred_on,
        'Inclusao inicial do lote, cadastrada pelo operador.', v_owner
    );

    return jsonb_build_object(
        'credit_id', v_lot.id,
        'owner_id', v_owner,
        'client_id', p_client_id,
        'idempotent', false,
        'confirmation_required', false,
        'semantic_duplicate_warning', v_lot.semantic_duplicate_warning
    );
end;
$$;

revoke all on function fiscal.create_credit_lot_v2(
    uuid, text, text, text, text, integer, integer, bigint,
    text, text, text, date, uuid, uuid, text, boolean
) from public, anon;

grant execute on function fiscal.create_credit_lot_v2(
    uuid, text, text, text, text, integer, integer, bigint,
    text, text, text, date, uuid, uuid, text, boolean
) to authenticated;

-- Desativa a RPC antiga: ela aplica a regra anual e aceita ajuste negativo
-- declarado pelo operador. O bloqueio e intencional ate a ponte do cliente migrar.
create or replace function fiscal.create_credit_lot_v1(
    p_client_id uuid,
    p_kind text,
    p_modality text,
    p_asset_category text,
    p_market text,
    p_origin_year integer,
    p_origin_month integer,
    p_original_amount numeric,
    p_initial_compensated numeric,
    p_source_kind text,
    p_source_reference text,
    p_reason text,
    p_occurred_on date
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
begin
    if auth.uid() is null then
        raise exception 'Sessao autenticada obrigatoria.'
            using errcode = '42501';
    end if;

    raise exception 'RPC v1 desativada: atualize o cliente para create_credit_lot_v2.'
        using errcode = '0A000';
end;
$$;

revoke all on function fiscal.create_credit_lot_v1(
    uuid, text, text, text, text, integer, integer, numeric, numeric,
    text, text, text, date
) from public, anon, authenticated;

comment on function fiscal.create_credit_lot_v2(
    uuid, text, text, text, text, integer, integer, bigint,
    text, text, text, date, uuid, uuid, text, boolean
) is
    'Cria lote pendente e inclusao inicial atomicamente; fingerprint SHA-256 canonico, origem documental e item semantico; sem compensacao alegada.';
