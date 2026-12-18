-- Migration 16: criação idempotente e atômica de lotes de crédito.
-- Não aplicada automaticamente. A chamada cria o lote pendente e sua inclusão
-- inicial na mesma transação; compensação histórica declarada vira ajuste negativo
-- identificado, sem inventar operações mensais.

alter table fiscal.credit_lots
    add column if not exists client_id uuid;

create unique index if not exists credit_lots_owner_client_id_uidx
    on fiscal.credit_lots (owner_id, client_id)
    where client_id is not null;

-- A chave de idempotência não pode ser alterada depois de criada.
create or replace function fiscal.guard_credit_lot_update()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
    if new.client_id is distinct from old.client_id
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
       or new.created_at is distinct from old.created_at then
        raise exception 'Campos de origem do crédito e client_id são imutáveis.';
    end if;

    if old.status = 'rejeitado' and new.status <> 'rejeitado' then
        raise exception 'Crédito rejeitado não pode voltar a outra situação.';
    end if;

    if old.status = 'homologado' and new.status = 'pendente_conciliacao' then
        raise exception 'Homologação não pode ser desfeita por edição; registre um novo crédito.';
    end if;

    if new.status = 'homologado'
       and (new.requires_analysis
            or new.evidence_reference is null
            or btrim(new.evidence_reference) = '') then
        raise exception 'Homologação exige análise concluída e evidência.';
    end if;

    if new.status = 'homologado'
       and new.source_kind = 'relato_operador'
       and lower(btrim(new.evidence_reference)) = lower(btrim(new.source_reference)) then
        raise exception 'O relato de origem não é evidência suficiente para homologar.';
    end if;

    if new.status = 'rejeitado' and new.requires_analysis then
        raise exception 'Crédito rejeitado precisa ter análise concluída.';
    end if;

    return new;
end;
$$;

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
security invoker
set search_path = ''
as $$
declare
    v_owner uuid := auth.uid();
    v_lot fiscal.credit_lots%rowtype;
    v_idempotent boolean := false;
    v_inclusion_count integer := 0;
    v_adjustment_count integer := 0;
    v_movement_count integer := 0;
begin
    if v_owner is null then
        raise exception 'Sessão autenticada obrigatória.'
            using errcode = '42501';
    end if;

    if p_client_id is null
       or p_kind is null or p_kind not in ('prejuizo', 'irrf')
       or p_modality is null or p_modality not in ('comum', 'day_trade')
       or p_asset_category is null
       or p_market is null
       or p_original_amount is null or p_original_amount <= 0
       or p_original_amount <> round(p_original_amount, 2)
       or p_initial_compensated is null
       or p_initial_compensated < 0
       or p_initial_compensated <> round(p_initial_compensated, 2)
       or p_initial_compensated > p_original_amount
       or p_source_kind is null
       or p_source_kind not in ('declaracao_irpf', 'darf', 'extrato', 'relato_operador')
       or p_source_reference is null
       or length(btrim(p_source_reference)) not between 1 and 1000
       or p_reason is null
       or length(btrim(p_reason)) not between 1 and 1000
       or p_occurred_on is null
       or p_origin_year is null or p_origin_year not between 1990 and 2100
       or (p_origin_month is not null and p_origin_month not between 1 and 12) then
        raise exception 'Contrato de criação de crédito inválido.'
            using errcode = '22023';
    end if;

    if not exists (select 1 from fiscal.asset_categories c where c.code = p_asset_category)
       or not exists (select 1 from fiscal.markets m where m.code = p_market) then
        raise exception 'Categoria de ativo ou mercado não cadastrados.'
            using errcode = '23503';
    end if;

    -- Replay só é aceito quando a chave e todos os dados de origem coincidem.
    select *
      into v_lot
      from fiscal.credit_lots
     where owner_id = v_owner
       and client_id = p_client_id
     for update;

    if found then
        if v_lot.kind is distinct from p_kind
           or v_lot.modality is distinct from p_modality
           or v_lot.asset_category is distinct from p_asset_category
           or v_lot.market is distinct from p_market
           or v_lot.origin_year is distinct from p_origin_year
           or v_lot.origin_month is distinct from p_origin_month
           or v_lot.original_amount is distinct from p_original_amount
           or v_lot.source_kind is distinct from p_source_kind
           or v_lot.source_reference is distinct from p_source_reference then
            raise exception 'client_id já utilizado com conteúdo divergente.'
                using errcode = '23505';
        end if;

        select count(*)
          into v_inclusion_count
          from fiscal.credit_movements m
         where m.owner_id = v_owner
           and m.credit_id = v_lot.id
           and m.kind = 'inclusao'
           and m.delta = p_original_amount
           and m.occurred_on = p_occurred_on;

        if p_initial_compensated > 0 then
            select count(*)
              into v_adjustment_count
              from fiscal.credit_movements m
             where m.owner_id = v_owner
               and m.credit_id = v_lot.id
               and m.kind = 'ajuste'
               and m.delta = -p_initial_compensated
               and m.occurred_on = p_occurred_on
               and m.reason = p_reason;
        end if;

        select count(*)
          into v_movement_count
          from fiscal.credit_movements m
         where m.owner_id = v_owner
           and m.credit_id = v_lot.id;

        if v_inclusion_count <> 1
           or v_movement_count <> (1 + case when p_initial_compensated > 0 then 1 else 0 end)
           or (p_initial_compensated > 0 and v_adjustment_count <> 1) then
            raise exception 'client_id existente não possui os movimentos iniciais esperados.'
                using errcode = '23514';
        end if;
        v_idempotent := true;
    else
        insert into fiscal.credit_lots (
            owner_id, client_id, kind, modality, asset_category, market,
            origin_year, origin_month, original_amount, source_kind,
            source_reference, status, requires_analysis, evidence_reference
        ) values (
            v_owner, p_client_id, p_kind, p_modality, p_asset_category, p_market,
            p_origin_year, p_origin_month, p_original_amount, p_source_kind,
            btrim(p_source_reference), 'pendente_conciliacao', true, null
        )
        returning * into v_lot;

        insert into fiscal.credit_movements (
            owner_id, credit_id, kind, delta, occurred_on, reason, created_by
        ) values (
            v_owner, v_lot.id, 'inclusao', p_original_amount, p_occurred_on,
            'Inclusão inicial do lote, cadastrada pelo operador.', v_owner
        );

        if p_initial_compensated > 0 then
            insert into fiscal.credit_movements (
                owner_id, credit_id, kind, delta, occurred_on, reason, created_by
            ) values (
                v_owner, v_lot.id, 'ajuste', -p_initial_compensated, p_occurred_on,
                btrim(p_reason), v_owner
            );
        end if;
    end if;

    return jsonb_build_object(
        'credit_id', v_lot.id,
        'owner_id', v_owner,
        'client_id', p_client_id,
        'idempotent', v_idempotent
    );
end;
$$;

revoke all on function fiscal.create_credit_lot_v1(
    uuid, text, text, text, text, integer, integer, numeric, numeric,
    text, text, text, date
) from public, anon;

grant execute on function fiscal.create_credit_lot_v1(
    uuid, text, text, text, text, integer, integer, numeric, numeric,
    text, text, text, date
) to authenticated;

comment on function fiscal.create_credit_lot_v1(
    uuid, text, text, text, text, integer, integer, numeric, numeric,
    text, text, text, date
) is
    'Cria lote pendente, inclusão original e ajuste histórico inicial em uma transação; replay idempotente por owner/client_id.';
