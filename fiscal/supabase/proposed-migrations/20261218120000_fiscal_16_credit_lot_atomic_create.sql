-- Migration 16: criação idempotente e atômica de lotes de crédito.
-- Não aplicada automaticamente. A chamada cria o lote pendente e sua inclusão
-- inicial na mesma transação; compensação histórica declarada vira ajuste negativo
-- identificado, sem inventar operações mensais.
--
-- A RPC é SECURITY DEFINER porque a coluna de marcador de idempotência é
-- deliberadamente removida do INSERT direto disponível ao papel authenticated.
-- O owner é sempre derivado de auth.uid(); não há parâmetro de owner.

-- Verifica a unicidade histórica ANTES de qualquer DDL: se a regra já estiver
-- violada, a migration para sem deixar colunas parcialmente adicionadas.
do $$
begin
    if exists (
        select 1
        from fiscal.credit_lots
        group by owner_id, origin_year
        having count(*) > 1
    ) then
        raise exception 'Migration 16 bloqueada: existem múltiplos lotes para o mesmo proprietário e ano.'
            using errcode = '23505';
    end if;
end;
$$;

-- A regra operacional é um lote por proprietário e ano, independentemente
-- da categoria/modalidade. O índice é a proteção definitiva contra concorrência
-- e contra qualquer futuro caminho de escrita além desta RPC.
create unique index if not exists credit_lots_owner_origin_year_uidx
    on fiscal.credit_lots (owner_id, origin_year);

alter table fiscal.credit_lots
    add column if not exists client_id uuid;

-- Justificativa imutável da requisição original, inclusive quando não há
-- compensação inicial e, portanto, nenhum movimento de ajuste a registrá-la.
alter table fiscal.credit_lots
    add column if not exists creation_reason text not null default '';

create unique index if not exists credit_lots_owner_client_id_uidx
    on fiscal.credit_lots (owner_id, client_id)
    where client_id is not null;

-- Associa o ajuste de compensação inicial à mesma requisição de criação,
-- sem inserir identificadores técnicos no texto de justificativa do movimento.
alter table fiscal.credit_movements
    add column if not exists initial_compensation_client_id uuid;

create unique index if not exists credit_movements_owner_initial_compensation_uidx
    on fiscal.credit_movements (owner_id, initial_compensation_client_id)
    where initial_compensation_client_id is not null;

comment on column fiscal.credit_movements.initial_compensation_client_id is
    'Chave idempotente da compensação declarada junto à criação do lote; nula nos demais movimentos.';

-- O identificador da compensação inicial só pode ser usado pelo ajuste
-- inicial do mesmo lote. Movimentos normais não podem ocupar outra chave.
create or replace function fiscal.guard_credit_movement()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_lot      fiscal.credit_lots%rowtype;
    v_saldo    numeric(18,2);
    v_original fiscal.credit_movements%rowtype;
begin
    select *
    into v_lot
    from fiscal.credit_lots
    where id = new.credit_id
      and owner_id = new.owner_id
    for update;

    if not found then
        raise exception 'Crédito do movimento não existe.';
    end if;

    if new.initial_compensation_client_id is not null
       and (new.kind <> 'ajuste'
            or v_lot.client_id is distinct from new.initial_compensation_client_id) then
        raise exception 'Chave de compensação inicial inválida para este lote.';
    end if;

    if new.kind = 'inclusao' then
        if exists (
            select 1 from fiscal.credit_movements where credit_id = new.credit_id
        ) then
            raise exception 'Crédito já tem inclusão inicial.';
        end if;
        if new.delta <> v_lot.original_amount then
            raise exception 'Inclusão precisa igualar o valor original do crédito.';
        end if;
    elsif not exists (
        select 1
        from fiscal.credit_movements
        where credit_id = new.credit_id and kind = 'inclusao'
    ) then
        raise exception 'O primeiro movimento do crédito precisa ser a inclusão.';
    end if;

    select coalesce(sum(delta), 0)::numeric(18,2)
    into v_saldo
    from fiscal.credit_movements
    where credit_id = new.credit_id;

    if new.kind = 'utilizacao' then
        if v_lot.status <> 'homologado' or v_lot.requires_analysis then
            raise exception 'Utilização exige crédito homologado e analisado.';
        end if;
        if abs(new.delta) > v_saldo then
            raise exception 'Utilização maior que o saldo disponível.';
        end if;
    end if;

    if new.kind = 'estorno' then
        if new.reverses_movement_id is null then
            raise exception 'Estorno precisa indicar o movimento estornado.';
        end if;
        select *
        into v_original
        from fiscal.credit_movements
        where id = new.reverses_movement_id
          and owner_id = new.owner_id;

        if not found then
            raise exception 'Movimento estornado não existe.';
        end if;
        if v_original.kind <> 'utilizacao' or v_original.credit_id <> new.credit_id then
            raise exception 'Estorno precisa referenciar utilização do mesmo crédito.';
        end if;
        if new.delta <> abs(v_original.delta) then
            raise exception 'Estorno precisa devolver o valor da utilização.';
        end if;
        if exists (
            select 1 from fiscal.credit_movements
            where reverses_movement_id = new.reverses_movement_id
        ) then
            raise exception 'Movimento já estornado.';
        end if;
    end if;

    if v_saldo + new.delta < 0 then
        raise exception 'Saldo do crédito não pode ficar negativo.';
    end if;

    return new;
end;
$$;

-- A chave de idempotência não pode ser alterada depois de criada.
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
       or new.creation_reason is distinct from old.creation_reason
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
security definer
set search_path = ''
as $$
declare
    v_owner uuid := auth.uid();
    v_lot fiscal.credit_lots%rowtype;
    v_idempotent boolean := false;
    v_inclusion_count integer := 0;
    v_adjustment_count integer := 0;
    v_adjustment_delta numeric(18,2);
    v_adjustment_date date;
    v_adjustment_reason text;
    v_source_reference text;
    v_reason text;
    -- Mesmo conjunto de whitespace reconhecido por String.trim(), inclusive
    -- NBSP, separadores Unicode e BOM, para manter o contrato JS/SQL alinhado.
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
    -- Normaliza whitespace nas bordas antes de validar, armazenar e comparar replay.
    v_source_reference := pg_catalog.btrim(coalesce(p_source_reference, ''), v_trim_chars);
    v_reason := pg_catalog.btrim(coalesce(p_reason, ''), v_trim_chars);

    if v_owner is null then
        raise exception 'Sessão autenticada obrigatória.'
            using errcode = '42501';
    end if;

    if p_client_id is null
       or p_kind is null or p_kind not in ('prejuizo', 'irrf')
       or p_modality is null or p_modality not in ('comum', 'day_trade')
       or p_asset_category is null
       or p_market is null
       or p_original_amount is null
       or p_original_amount::text in ('NaN', 'Infinity', '-Infinity')
       or p_original_amount <= 0
       or p_original_amount > 9999999999999999.99
       or p_original_amount <> round(p_original_amount, 2)
       or p_initial_compensated is null
       or p_initial_compensated::text in ('NaN', 'Infinity', '-Infinity')
       or p_initial_compensated < 0
       or p_initial_compensated <> round(p_initial_compensated, 2)
       or p_initial_compensated > p_original_amount
       or p_source_kind is distinct from 'relato_operador'
       or p_source_reference is null
       or length(v_source_reference) not between 1 and 1000
       or p_reason is null
       or length(v_reason) not between 1 and 1000
       or p_occurred_on is null
       or not isfinite(p_occurred_on)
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

    -- Primeiro serializa a regra de negócio: um lote por owner/ano.
    -- O índice único abaixo é a proteção definitiva mesmo contra outros caminhos.
    perform pg_catalog.pg_advisory_xact_lock(
        pg_catalog.hashtextextended(v_owner::text || ':year:' || p_origin_year::text, 0)
    );

    -- Depois serializa replay da mesma requisição. A ordem é sempre ano -> client_id.
    perform pg_catalog.pg_advisory_xact_lock(
        pg_catalog.hashtextextended(v_owner::text || ':client:' || p_client_id::text, 0)
    );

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
           or v_lot.source_reference is distinct from v_source_reference
           or v_lot.creation_reason is distinct from v_reason then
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

        select count(*), min(m.delta), min(m.occurred_on), min(m.reason)
          into v_adjustment_count, v_adjustment_delta, v_adjustment_date, v_adjustment_reason
          from fiscal.credit_movements m
         where m.owner_id = v_owner
           and m.credit_id = v_lot.id
           and m.kind = 'ajuste'
           and m.initial_compensation_client_id = p_client_id;

        -- O marcador vinculado ao client_id identifica exclusivamente o ajuste
        -- inicial. Ajustes posteriores com mesmo valor/data não alteram o replay.
        if v_inclusion_count <> 1
           or (p_initial_compensated = 0 and v_adjustment_count <> 0)
           or (p_initial_compensated > 0 and (
               v_adjustment_count <> 1
               or v_adjustment_delta is distinct from -p_initial_compensated
               or v_adjustment_date is distinct from p_occurred_on
               or v_adjustment_reason is distinct from v_reason
           )) then
            raise exception 'client_id existente não possui os movimentos iniciais esperados.'
                using errcode = '23514';
        end if;
        v_idempotent := true;
    else
        -- Recusa chave de idempotência nova quando o ano já pertence a outro lote.
        if exists (
            select 1
            from fiscal.credit_lots
            where owner_id = v_owner
              and origin_year = p_origin_year
        ) then
            raise exception 'Já existe um lote para este proprietário e ano de origem.'
                using errcode = '23505';
        end if;

        insert into fiscal.credit_lots (
            owner_id, client_id, kind, modality, asset_category, market,
            origin_year, origin_month, original_amount, source_kind,
            source_reference, creation_reason, status, requires_analysis, evidence_reference
        ) values (
            v_owner, p_client_id, p_kind, p_modality, p_asset_category, p_market,
            p_origin_year, p_origin_month, p_original_amount, p_source_kind,
            v_source_reference, v_reason, 'pendente_conciliacao', true, null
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
                owner_id, credit_id, kind, delta, occurred_on, reason, created_by,
                initial_compensation_client_id
            ) values (
                v_owner, v_lot.id, 'ajuste', -p_initial_compensated, p_occurred_on,
                v_reason, v_owner, p_client_id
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

-- A criação de lotes e todos os movimentos passam exclusivamente por RPCs
-- validadas. Removemos também as políticas legadas de INSERT: elas não concedem
-- privilégio por si só, mas poderiam reabrir a escrita por owner se INSERT fosse
-- concedido futuramente por engano. A política de UPDATE dos lotes é preservada.
drop policy if exists credit_lots_insert_own on fiscal.credit_lots;
drop policy if exists credit_movements_insert_own on fiscal.credit_movements;

-- A RPC específica de inclusão acima pode gravar os movimentos iniciais como
-- SECURITY DEFINER; utilização/estorno terão RPC própria quando homologados.
-- Não há INSERT direto para authenticated enquanto esses fluxos não existem.
revoke insert on table fiscal.credit_lots from public, anon, authenticated;
revoke insert on table fiscal.credit_movements from public, anon, authenticated;

comment on function fiscal.create_credit_lot_v1(
    uuid, text, text, text, text, integer, integer, numeric, numeric,
    text, text, text, date
) is
    'Cria lote pendente e movimentos iniciais atomicamente; replay por owner/client_id e unicidade de negócio por owner/ano.';
