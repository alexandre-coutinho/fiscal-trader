-- Ocorrências de IRRF identificadas são validadas e confirmadas atomicamente
-- pelo envio da nota v3. Leituras sem valor permanecem pendentes.
CREATE OR REPLACE FUNCTION fiscal.create_note_v3_impl(p_client_id uuid, p_content jsonb, p_costs jsonb DEFAULT '[]'::jsonb, p_irrf jsonb DEFAULT '[]'::jsonb, p_irrf_groups jsonb DEFAULT '[]'::jsonb, p_documents jsonb DEFAULT '[]'::jsonb, p_position_groups jsonb DEFAULT '[]'::jsonb, p_custody_transfers jsonb DEFAULT '[]'::jsonb, p_supersedes_id uuid DEFAULT NULL::uuid, p_correction_reason text DEFAULT NULL::text, p_allocations jsonb DEFAULT '[]'::jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
    v_item_id     uuid;
    v_trade_id    uuid;
    v_irrf_group  uuid;
    v_doc_id      uuid;
    v_import_id   uuid;
    v_fee_item    uuid;
    v_transfer_id uuid;
    v_cost        record;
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
    v_payload_hash text;
    v_persisted_hash text;
    v_components_present boolean;
begin
    if v_owner is null then
        raise exception 'Contexto autenticado obrigatorio para criar nota v3.'
            using errcode = '42501';
    end if;

    -- A RPC precisa inserir nota e componentes antes de validar o hash.
    set constraints all deferred;
    if p_client_id is null then
        raise exception 'client_id e obrigatorio.' using errcode = '22023';
    end if;
    if p_content is null or jsonb_typeof(p_content) <> 'object' then
        raise exception 'content v3 e obrigatorio.' using errcode = '22023';
    end if;
    if (p_content ->> 'schema') is distinct from 'fiscal-nota-v3' then
        raise exception 'create_note_v3 exige schema fiscal-nota-v3.'
            using errcode = '22023';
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
    v_components_present := (
        jsonb_array_length(p_costs) + jsonb_array_length(p_irrf)
        + jsonb_array_length(p_irrf_groups) + jsonb_array_length(p_documents)
        + jsonb_array_length(p_position_groups)
        + jsonb_array_length(p_custody_transfers)
        + jsonb_array_length(p_allocations) > 0);
    v_payload_hash := fiscal.v3_components_hash(
        p_costs, p_irrf, p_irrf_groups, p_documents,
        p_position_groups, p_custody_transfers, p_allocations);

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
    -- Idempotencia por client_id antes de qualquer validacao de criacao nova.
    select * into v_existing
    from fiscal.notes
    where owner_id = v_owner and client_id = p_client_id;
    if found then
        if v_existing.content_sha256 is distinct from v_hash
           and fiscal.note_content_hash(v_existing.content) is distinct from v_hash then
            raise exception 'Conflito: client_id ja existe com conteudo diferente.'
                using errcode = 'P0001';
        end if;
        perform fiscal.v3_replay_check(
            v_existing, v_payload_hash, p_supersedes_id, v_components_present);
        return jsonb_build_object(
            'status', 'replayed',
            'replayed', true,
            'id', v_existing.id,
            'client_id', v_existing.client_id,
            'version', v_existing.version,
            'note_status', v_existing.status,
            'supersedes_id', v_existing.supersedes_id,
            'content_sha256', v_existing.content_sha256,
            'components_sha256', v_existing.components_sha256,
            'components_payload_sha256', v_existing.components_payload_sha256,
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
        perform fiscal.v3_replay_check(
            v_existing, v_payload_hash, p_supersedes_id, v_components_present);
        return jsonb_build_object(
            'status', 'replayed',
            'replayed', true,
            'id', v_existing.id,
            'client_id', v_existing.client_id,
            'version', v_existing.version,
            'note_status', v_existing.status,
            'supersedes_id', v_existing.supersedes_id,
            'content_sha256', v_existing.content_sha256,
            'components_sha256', v_existing.components_sha256,
            'components_payload_sha256', v_existing.components_payload_sha256,
            'line_ids', (select jsonb_agg(jsonb_build_object(
                'line_number', t.line_number,
                'client_line_id', t.client_line_id,
                'trade_id', t.id) order by t.line_number)
                from fiscal.trades t where t.note_id = v_existing.id)
        );
    end if;

    -- Somente criacao nova paga o custo da validacao completa.
    perform fiscal.v3_validate_collections(
        p_costs, p_irrf, p_irrf_groups, p_documents,
        p_position_groups, p_custody_transfers, p_allocations);
    perform fiscal.validate_note_content_v3_hardened(p_content);

    if p_supersedes_id is null and v_lineage_in is not null then
        raise exception 'Nota raiz nao pode informar note_lineage_id; use null para herdar o proprio id.'
            using errcode = '22023';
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
        v_lineage := null; -- a coluna/trigger canonicos usam o id gerado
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
        content, content_sha256, components_sha256, components_payload_sha256,
        correction_reason, corrected_at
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
        0, 0, v_irrf_status, p_content, v_hash, v_payload_hash, v_payload_hash,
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
            compensable_balance_cents, net_treatment,
            validation_status, confirmed_by, confirmed_at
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
            v_irrf ->> 'net_treatment',
            case when v_irrf ->> 'read_status' = 'identificado'
                 then 'confirmado' else 'pendente' end,
            case when v_irrf ->> 'read_status' = 'identificado'
                 then v_owner else null end,
            case when v_irrf ->> 'read_status' = 'identificado'
                 then now() else null end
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

    -- Fecha o hash sobre o estado persistido, nao sobre o payload bruto.
    v_persisted_hash := fiscal.v3_components_hash_persisted(v_note.id);
    perform set_config('fiscal.v3_building', 'on', true);
    update fiscal.notes
       set components_sha256 = v_persisted_hash
     where id = v_note.id and owner_id = v_owner;
    perform set_config('fiscal.v3_building', '', true);
    v_note.components_sha256 := v_persisted_hash;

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
        'components_sha256', v_note.components_sha256,
        'components_payload_sha256', v_note.components_payload_sha256,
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

exception
    when unique_violation then
        -- Corrida de reenvio: somente o mesmo payload/origem vira replay.
        select * into v_existing
        from fiscal.notes
        where owner_id = v_owner and client_id = p_client_id;

        if found then
            if v_existing.content_sha256 is distinct from v_hash
               and fiscal.note_content_hash(v_existing.content) is distinct from v_hash then
                raise exception 'Conflito concorrente: client_id com conteudo diferente.'
                    using errcode = 'P0001';
            end if;
            perform fiscal.v3_replay_check(
                v_existing, v_payload_hash, p_supersedes_id, v_components_present);
            return jsonb_build_object(
                'status', 'replayed',
                'replayed', true,
                'id', v_existing.id,
                'client_id', v_existing.client_id,
                'version', v_existing.version,
                'note_status', v_existing.status,
                'supersedes_id', v_existing.supersedes_id,
                'content_sha256', v_existing.content_sha256,
                'components_sha256', v_existing.components_sha256,
                'components_payload_sha256', v_existing.components_payload_sha256,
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
            perform fiscal.v3_replay_check(
                v_existing, v_payload_hash, p_supersedes_id, v_components_present);
            return jsonb_build_object(
                'status', 'replayed',
                'replayed', true,
                'id', v_existing.id,
                'client_id', v_existing.client_id,
                'version', v_existing.version,
                'note_status', v_existing.status,
                'supersedes_id', v_existing.supersedes_id,
                'content_sha256', v_existing.content_sha256,
                'components_sha256', v_existing.components_sha256,
                'components_payload_sha256', v_existing.components_payload_sha256,
                'line_ids', (select jsonb_agg(jsonb_build_object(
                    'line_number', t.line_number,
                    'client_line_id', t.client_line_id,
                    'trade_id', t.id) order by t.line_number)
                    from fiscal.trades t where t.note_id = v_existing.id)
            );
        end if;

        raise;
end;
$function$

