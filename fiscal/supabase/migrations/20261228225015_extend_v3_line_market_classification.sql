CREATE OR REPLACE FUNCTION fiscal.validate_note_content_v3(data jsonb)
 RETURNS void
 LANGUAGE plpgsql
 IMMUTABLE
 SET search_path TO ''
AS $function$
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
           or (v_line ->> 'market') not in ('a_vista', 'opcoes', 'futuro') then
            raise exception 'market da linha v3 precisa ser a_vista, opcoes ou futuro.';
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
$function$;

CREATE OR REPLACE FUNCTION fiscal.create_note_v3(p_client_id uuid, p_content jsonb, p_costs jsonb DEFAULT '[]'::jsonb, p_irrf jsonb DEFAULT '[]'::jsonb, p_irrf_groups jsonb DEFAULT '[]'::jsonb, p_documents jsonb DEFAULT '[]'::jsonb, p_position_groups jsonb DEFAULT '[]'::jsonb, p_custody_transfers jsonb DEFAULT '[]'::jsonb, p_supersedes_id uuid DEFAULT NULL::uuid, p_correction_reason text DEFAULT NULL::text, p_allocations jsonb DEFAULT '[]'::jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
    v_owner        uuid := auth.uid();
    v_header       jsonb;
    v_summary      jsonb;
    v_line         jsonb;
    v_item         jsonb;
    v_doc          jsonb;
    v_irrf         jsonb;
    v_total        integer;
    v_cost_sum     bigint := 0;
    v_expected     numeric;
    v_gross        numeric;
    v_irrf_count   integer;
    v_source       text;
    v_source_import uuid;
    v_document_id  uuid;
    v_import_row_id uuid;
    v_seen_import_rows uuid[] := '{}';
    v_row_count    integer;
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
    v_source := v_header ->> 'source';
    v_source_import := nullif(v_header ->> 'source_import_id', '')::uuid;

    if v_source = 'manual' then
        if v_source_import is not null
           or jsonb_typeof(v_header -> 'source_import_id') is distinct from 'null' then
            raise exception 'source manual nao aceita source_import_id.'
                using errcode = '23514';
        end if;
    elsif v_source = 'pdf_import' then
        if v_source_import is null then
            raise exception 'source pdf_import exige source_import_id.'
                using errcode = '23514';
        end if;

        -- Exige arquivo real no Storage privado e importacao Clear concluida.
        select d.id
          into v_document_id
          from fiscal.document_imports di
          join fiscal.documents d
            on d.id = di.document_id
           and d.owner_id = di.owner_id
          join storage.objects so
            on so.bucket_id = 'fiscal-documents'
           and so.name = d.storage_path
         where di.id = v_source_import
           and di.owner_id = v_owner
           and di.status = 'concluida'
           and di.parser = 'clear_avista_v1'
           and di.parser_version = '1.0.1'
           and d.kind = 'nota_corretagem'
           and d.status in ('validado', 'conciliado')
           and d.storage_path like v_owner::text || '/%';

        if not found then
            raise exception 'Documento ou importacao Clear concluida nao existe para este operador.'
                using errcode = '23514';
        end if;
    else
        raise exception 'create_note_v3 aceita source manual ou pdf_import.'
            using errcode = '23514';
    end if;

    -- Limite total antes de qualquer INSERT. A contagem inclui as sete
    -- colecoes do hash; nao inclui linhas, reviews nem position_adjustments.
    v_total := jsonb_array_length(p_costs)
             + jsonb_array_length(p_irrf)
             + jsonb_array_length(p_irrf_groups)
             + jsonb_array_length(p_documents)
             + jsonb_array_length(p_position_groups)
             + jsonb_array_length(p_custody_transfers)
             + jsonb_array_length(p_allocations);
    if v_total > 1000 then
        raise exception 'Nota v3 tem % componentes; o limite total e 1000.', v_total
            using errcode = '23514';
    end if;

    -- Soma canonica de custos, em centavos inteiros e sem float.
    for v_item in select value from jsonb_array_elements(p_costs)
    loop
        if jsonb_typeof(v_item -> 'amount_cents') not in ('null', 'number') then
            raise exception 'amount_cents do custo v3 precisa ser inteiro ou nulo.'
                using errcode = '22023';
        end if;
        if jsonb_typeof(v_item -> 'amount_cents') = 'number' then
            if (v_item ->> 'amount_cents')::numeric
               <> trunc((v_item ->> 'amount_cents')::numeric) then
                raise exception 'amount_cents do custo v3 precisa ser inteiro.'
                    using errcode = '22023';
            end if;
            v_cost_sum := v_cost_sum + (v_item ->> 'amount_cents')::bigint;
        end if;
        v_import_row_id := nullif(v_item ->> 'import_row_id', '')::uuid;
        if v_source = 'manual' then
            if v_import_row_id is not null then
                raise exception 'Origem manual nao aceita import_row_id em custos.'
                    using errcode = '23514';
            end if;
        else
            if v_import_row_id is null then
                raise exception 'Cada taxa Clear PDF exige import_row_id.'
                    using errcode = '23514';
            end if;
            if v_import_row_id = any(v_seen_import_rows) then
                raise exception 'import_row_id repetido nos componentes da nota PDF.'
                    using errcode = '23514';
            end if;
            select count(*) into v_row_count
              from fiscal.import_rows ir
             where ir.id = v_import_row_id
               and ir.owner_id = v_owner
               and ir.import_id = v_source_import
               and ir.status = 'aceita'
               and ir.row_kind = 'custo'
               and ir.normalized ->> 'component_key' =
                    'cost:' || substring(v_item ->> 'item_key' from 11)
               and jsonb_typeof(ir.normalized -> 'amount_cents') = 'number'
               and (ir.normalized ->> 'amount_cents')::numeric =
                    (v_item ->> 'amount_cents')::numeric
               and ir.normalized ->> 'direction' is not distinct from v_item ->> 'direction';
            if v_row_count <> 1 then
                raise exception 'Linha de importacao de custo nao aceita ou fora da origem documental.'
                    using errcode = '23514';
            end if;
            v_seen_import_rows := array_append(v_seen_import_rows, v_import_row_id);
        end if;
    end loop;

    if v_source = 'pdf_import' then
        if jsonb_array_length(p_costs) <> 11
           or (select count(distinct c ->> 'item_key') from jsonb_array_elements(p_costs) c) <> 11
           or exists (
                select 1
                  from jsonb_array_elements(p_costs) c
                 where (c ->> 'item_key') <> all (array[
                    'pdf_clear:clearing:taxa_liquidacao',
                    'pdf_clear:clearing:taxa_registro',
                    'pdf_clear:bolsa:taxa_termo_opcoes',
                    'pdf_clear:bolsa:taxa_ana',
                    'pdf_clear:bolsa:emolumentos',
                    'pdf_clear:bolsa:taxa_transferencia_ativos',
                    'pdf_clear:custos_operacionais:taxa_operacional',
                    'pdf_clear:custos_operacionais:execucao',
                    'pdf_clear:custos_operacionais:taxa_custodia',
                    'pdf_clear:custos_operacionais:impostos',
                    'pdf_clear:custos_operacionais:outros'
                 ])
           ) then
            raise exception 'Colecao de custos nao corresponde ao layout Clear PDF v1.'
                using errcode = '23514';
        end if;
    end if;
    v_expected := fiscal.note_number_field(v_summary, 'total_costs') * 100;
    if v_expected <> trunc(v_expected)
       or v_cost_sum::numeric is distinct from v_expected then
        raise exception 'Soma dos custos (%) difere de total_costs x 100 (%).',
            v_cost_sum, v_expected
            using errcode = '23514';
    end if;

    if (v_header ->> 'mode') is distinct from 'acoes_a_vista' then
        raise exception 'Nota v3 aceita somente mode=acoes_a_vista.'
            using errcode = '23514';
    end if;
    if (v_header ->> 'market') is distinct from 'a_vista' then
        raise exception 'Nota v3 aceita somente market=a_vista.'
            using errcode = '23514';
    end if;
    if v_source = 'manual' then
        if v_source_import is not null
           or jsonb_typeof(v_header -> 'source_import_id') is distinct from 'null' then
            raise exception 'source manual nao aceita source_import_id.'
                using errcode = '23514';
        end if;
    elsif v_source = 'pdf_import' then
        if v_source_import is null then
            raise exception 'source pdf_import exige source_import_id.'
                using errcode = '23514';
        end if;
    else
        raise exception 'create_note_v3 aceita source manual ou pdf_import.'
            using errcode = '23514';
    end if;
    if (v_header ->> 'irrf_section_status') = 'ambiguo' then
        raise exception 'Secao IRRF ambigua nao e suportada.'
            using errcode = '23514';
    end if;

    v_gross := fiscal.note_number_field(v_summary, 'gross_value');
    if v_gross <= 0 then
        raise exception 'Nota v3 exige gross_value positivo.'
            using errcode = '23514';
    end if;
    if v_gross <> fiscal.note_number_field(v_summary, 'total_purchases')
                + fiscal.note_number_field(v_summary, 'total_sales') then
        raise exception 'gross_value v3 difere de purchases + sales.'
            using errcode = '23514';
    end if;

    for v_line in select value from jsonb_array_elements(p_content -> 'lines')
    loop
        if (v_line ->> 'market') not in ('a_vista', 'opcoes', 'futuro') then
            raise exception 'Linha v3 exige market a_vista, opcoes ou futuro.'
                using errcode = '23514';
        end if;
        if (v_line ->> 'tax_modality') not in ('comum', 'day_trade') then
            raise exception 'Linha v3 com modalidade nao classificada para gravacao remota.'
                using errcode = '23514';
        end if;
        if jsonb_typeof(v_line -> 'modality_original') <> 'null'
           and (v_line ->> 'modality_original') is distinct from
               (v_line ->> 'tax_modality') then
            raise exception 'Modalidade original v3 incoerente com a classificacao fiscal.'
                using errcode = '23514';
        end if;
        if (v_line ->> 'quantity')::numeric <= 0
           or (v_line ->> 'price')::numeric <= 0
           or (v_line ->> 'gross_value')::numeric <= 0 then
            raise exception 'Linha v3 exige quantidade, preco e bruto positivos.'
                using errcode = '23514';
        end if;
    end loop;

    v_irrf_count := jsonb_array_length(p_irrf);
    if v_source = 'pdf_import' and v_irrf_count <> 1 then
        raise exception 'PDF Clear exige exatamente uma ocorrencia IRRF, mesmo quando o valor e zero.'
            using errcode = '23514';
    end if;
    if (v_header ->> 'irrf_section_status') = 'presente' and v_irrf_count = 0 then
        raise exception 'IRRF presente exige ao menos uma ocorrencia.'
            using errcode = '23514';
    end if;
    if (v_header ->> 'irrf_section_status') in ('ausente', 'nao_verificada')
       and v_irrf_count > 0 then
        raise exception 'IRRF % nao pode ter ocorrencias.', v_header ->> 'irrf_section_status'
            using errcode = '23514';
    end if;
    for v_irrf in select value from jsonb_array_elements(p_irrf)
    loop
        if (v_irrf ->> 'net_treatment') is distinct from 'separado' then
            raise exception 'IRRF v3 aceita somente net_treatment=separado.'
                using errcode = '23514';
        end if;
        if (v_irrf ->> 'read_status') = 'ambiguo' then
            raise exception 'IRRF v3 nao aceita read_status ambiguo.'
                using errcode = '23514';
        end if;
        if (v_irrf ->> 'tax_modality') not in ('comum', 'day_trade') then
            raise exception 'IRRF v3 exige modalidade classificada.'
                using errcode = '23514';
        end if;
        v_import_row_id := nullif(v_irrf ->> 'import_row_id', '')::uuid;
        if v_source = 'manual' then
            if v_import_row_id is not null
               or nullif(v_irrf ->> 'evidence_document_id', '') is not null then
                raise exception 'Origem manual nao aceita import_row_id/evidence_document_id em IRRF.'
                    using errcode = '23514';
            end if;
        else
            if v_irrf_count <> 1 or v_import_row_id is null then
                raise exception 'PDF Clear exige uma ocorrencia IRRF ligada a import_row.'
                    using errcode = '23514';
            end if;
            if v_import_row_id = any(v_seen_import_rows) then
                raise exception 'import_row_id repetido nos componentes da nota PDF.'
                    using errcode = '23514';
            end if;
            if nullif(v_irrf ->> 'evidence_document_id', '')::uuid is distinct from v_document_id then
                raise exception 'Evidencia IRRF nao corresponde ao documento de origem.'
                    using errcode = '23514';
            end if;
            select count(*) into v_row_count
              from fiscal.import_rows ir
             where ir.id = v_import_row_id
               and ir.owner_id = v_owner
               and ir.import_id = v_source_import
               and ir.status = 'aceita'
               and ir.row_kind = 'irrf'
               and ir.normalized ->> 'component_key' = 'irrf:irrf_operacoes'
               and jsonb_typeof(ir.normalized -> 'withheld_value_cents') = 'number'
               and (ir.normalized ->> 'withheld_value_cents')::numeric =
                    (v_irrf ->> 'withheld_value_cents')::numeric
               and ir.normalized ->> 'tax_modality' = v_irrf ->> 'tax_modality'
               and ir.normalized ->> 'net_treatment' = 'separado';
            if v_row_count <> 1 then
                raise exception 'Linha de importacao IRRF nao aceita ou fora da origem documental.'
                    using errcode = '23514';
            end if;
            v_seen_import_rows := array_append(v_seen_import_rows, v_import_row_id);
        end if;
    end loop;

    if v_source = 'pdf_import' and jsonb_array_length(p_documents) <> 1 then
        raise exception 'PDF Clear exige exatamente um documento original vinculado.'
            using errcode = '23514';
    end if;

    -- Documentos manuais nao podem carregar importacao de origem.
    for v_doc in select value from jsonb_array_elements(p_documents)
    loop
        if v_source = 'manual' then
            if nullif(v_doc ->> 'import_id', '') is not null then
                raise exception 'Nota manual nao aceita documento com import_id.'
                    using errcode = '23514';
            end if;
        else
            if jsonb_array_length(p_documents) <> 1
               or (v_doc ->> 'document_id')::uuid is distinct from v_document_id
               or nullif(v_doc ->> 'import_id', '')::uuid is distinct from v_source_import
               or (p_supersedes_id is null and (v_doc ->> 'role') is distinct from 'original')
               or (p_supersedes_id is not null and (v_doc ->> 'role') is distinct from 'retificador') then
                raise exception 'Documento vinculado nao corresponde a importacao/linhagem da nota PDF.'
                    using errcode = '23514';
            end if;
        end if;
    end loop;

    -- A categoria do instrumento precisa corresponder ao mercado informado na linha.
    -- Instrumentos ausentes seguem tratados pela implementacao com P0002.
    if exists (
        select 1
          from jsonb_array_elements(p_content -> 'lines') l
          join fiscal.instruments inst
            on inst.ticker = upper(btrim(l ->> 'ticker'))
         where not (
            (l ->> 'market' = 'a_vista' and inst.asset_category in ('acao', 'fii', 'etf', 'bdr'))
            or (l ->> 'market' = 'opcoes' and inst.asset_category = 'opcao')
            or (l ->> 'market' = 'futuro' and inst.asset_category in ('futuro_dolar', 'futuro_indice'))
        )
    ) then
        raise exception 'Nota v3 referencia instrumento fora do mercado a vista.'
            using errcode = '23514';
    end if;

    return fiscal.create_note_v3_impl(
        p_client_id, p_content, p_costs, p_irrf, p_irrf_groups,
        p_documents, p_position_groups, p_custody_transfers,
        p_supersedes_id, p_correction_reason, p_allocations);
end;
$function$;

CREATE OR REPLACE FUNCTION fiscal.validate_note_insert_contract(p_note fiscal.notes)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
    v_content jsonb := p_note.content;
    v_header  jsonb;
    v_summary jsonb;
    v_line    jsonb;
    v_gross   numeric;
    v_context_import_id uuid;
    v_header_import_id uuid;
begin
    if p_note.gross_value is null or p_note.gross_value <= 0 then
        raise exception 'Nota nova exige gross_value positivo.'
            using errcode = '23514';
    end if;

    if p_note.source = 'manual' then
        if p_note.source_import_id is not null then
            raise exception 'Nota manual nao pode ter source_import_id.'
                using errcode = '23514';
        end if;

    elsif p_note.source = 'pdf_import' then
        if p_note.source_import_id is null then
            raise exception 'Nota PDF exige source_import_id.'
                using errcode = '23514';
        end if;

        if p_note.mode = 'day_trade_futuros' then
            -- Day Trade/Futuros: a RPC dedicada estabelece contexto transacional.
            v_context_import_id :=
                nullif(current_setting('fiscal.daytrade_pdf_import_id', true), '')::uuid;

            if p_note.source_import_id is distinct from v_context_import_id
               or not exists (
                    select 1
                      from fiscal.document_imports di
                      join fiscal.documents d
                        on d.id = di.document_id
                       and d.owner_id = di.owner_id
                      join storage.objects so
                        on so.bucket_id = 'fiscal-documents'
                       and so.name = d.storage_path
                     where di.id = p_note.source_import_id
                       and di.owner_id = p_note.owner_id
                       and di.parser = 'daytrade_futuros_pdf_v1'
                       and di.parser_version = '1.0.0'
                       and di.status = 'concluida'
                       and d.status = 'validado'
                       and d.kind = 'nota_corretagem'
                       and d.storage_path like p_note.owner_id::text || '/%'
                       and di.report ->> 'mode' = 'day_trade_futuros'
                       and di.report ->> 'note_number' = p_note.note_number
                       and di.report ->> 'trade_date' = p_note.trade_date::text
               ) then
                raise exception 'Importacao PDF Day Trade sem proveniencia documental valida.'
                    using errcode = '23514';
            end if;

        elsif p_note.mode = 'acoes_a_vista' then
            -- Acoes a Vista: a RPC V3 valida manifesto, documento, custos/IRRF
            -- e import_rows. Aqui reforcamos a origem da coluna e o documento
            -- Clear vinculado, sem exigir o contexto exclusivo da RPC Day Trade.
            if jsonb_typeof(v_content) is distinct from 'object'
               or v_content ->> 'schema' is distinct from 'fiscal-nota-v3' then
                raise exception 'PDF Clear A Vista exige conteudo fiscal-nota-v3.'
                    using errcode = '23514';
            end if;

            v_header := v_content -> 'header';
            v_header_import_id :=
                nullif(v_header ->> 'source_import_id', '')::uuid;

            if v_header ->> 'source' is distinct from 'pdf_import'
               or v_header_import_id is null
               or v_header_import_id is distinct from p_note.source_import_id
               or not exists (
                    select 1
                      from fiscal.document_imports di
                      join fiscal.documents d
                        on d.id = di.document_id
                       and d.owner_id = di.owner_id
                      join storage.objects so
                        on so.bucket_id = 'fiscal-documents'
                       and so.name = d.storage_path
                     where di.id = p_note.source_import_id
                       and di.owner_id = p_note.owner_id
                       and di.parser = 'clear_avista_v1'
                       and di.parser_version = '1.0.1'
                       and di.status = 'concluida'
                       and d.status in ('validado', 'conciliado')
                       and d.kind = 'nota_corretagem'
                       and d.storage_path like p_note.owner_id::text || '/%'
                       and d.period_start <= p_note.trade_date
                       and d.period_end >= p_note.trade_date
               ) then
                raise exception 'Importacao PDF Clear A Vista sem proveniencia documental valida.'
                    using errcode = '23514';
            end if;
        else
            raise exception 'PDF importado nao permitido para esta modalidade de nota.'
                using errcode = '23514';
        end if;

    else
        raise exception 'Origem da nota nao permitida neste contrato.'
            using errcode = '23514';
    end if;

    -- V1/V2 continuam com o contrato anterior depois da validacao de origem.
    if v_content is null
       or jsonb_typeof(v_content) <> 'object'
       or (v_content ->> 'schema') is distinct from 'fiscal-nota-v3' then
        return;
    end if;

    v_header := v_content -> 'header';
    v_summary := v_content -> 'summary';

    if p_note.mode <> 'acoes_a_vista' then
        raise exception 'Nota v3 aceita somente mode=acoes_a_vista.'
            using errcode = '23514';
    end if;
    if (v_header ->> 'market') is distinct from 'a_vista' then
        raise exception 'Nota v3 aceita somente market=a_vista.'
            using errcode = '23514';
    end if;
    if (v_header ->> 'source') is distinct from p_note.source then
        raise exception 'Origem v3 nao confere com a coluna source da nota.'
            using errcode = '23514';
    end if;

    v_header_import_id := nullif(v_header ->> 'source_import_id', '')::uuid;
    if p_note.source = 'manual' then
        if v_header_import_id is not null
           or jsonb_typeof(v_header -> 'source_import_id') is distinct from 'null' then
            raise exception 'source manual nao aceita source_import_id no conteudo v3.'
                using errcode = '23514';
        end if;
    elsif p_note.source = 'pdf_import' then
        if v_header_import_id is null
           or v_header_import_id is distinct from p_note.source_import_id then
            raise exception 'source_import_id v3 nao confere com a origem documental da nota.'
                using errcode = '23514';
        end if;
    end if;

    v_gross := fiscal.note_number_field(v_summary, 'gross_value');
    if v_gross <= 0 then
        raise exception 'Nota v3 exige gross_value positivo.'
            using errcode = '23514';
    end if;
    if v_gross <> fiscal.note_number_field(v_summary, 'total_purchases')
                + fiscal.note_number_field(v_summary, 'total_sales') then
        raise exception 'gross_value v3 difere de purchases + sales.'
            using errcode = '23514';
    end if;

    if (v_header ->> 'irrf_section_status') = 'ambiguo' then
        raise exception 'Secao IRRF ambigua nao e suportada.'
            using errcode = '23514';
    end if;

    for v_line in select value from jsonb_array_elements(v_content -> 'lines')
    loop
        if (v_line ->> 'market') not in ('a_vista', 'opcoes', 'futuro') then
            raise exception 'Linha v3 exige market a_vista, opcoes ou futuro.'
                using errcode = '23514';
        end if;
        if (v_line ->> 'tax_modality') not in ('comum', 'day_trade') then
            raise exception 'Linha v3 com modalidade nao classificada.'
                using errcode = '23514';
        end if;
        if jsonb_typeof(v_line -> 'modality_original') <> 'null'
           and (v_line ->> 'modality_original') is distinct from
               (v_line ->> 'tax_modality') then
            raise exception 'Modalidade original v3 incoerente com a classificacao fiscal.'
                using errcode = '23514';
        end if;
        if (v_line ->> 'quantity')::numeric <= 0
           or (v_line ->> 'price')::numeric <= 0
           or (v_line ->> 'gross_value')::numeric <= 0 then
            raise exception 'Linha v3 exige quantidade, preco e bruto positivos.'
                using errcode = '23514';
        end if;
        if round((v_line ->> 'quantity')::numeric * (v_line ->> 'price')::numeric, 2)
           is distinct from (v_line ->> 'gross_value')::numeric then
            raise exception 'gross_value da linha v3 difere de quantidade x preco.'
                using errcode = '23514';
        end if;
    end loop;

    if exists (
        select 1
          from jsonb_array_elements(v_content -> 'lines') l
          left join fiscal.instruments inst
            on inst.ticker = upper(btrim(l ->> 'ticker'))
         where inst.id is null
            or not (
            (l ->> 'market' = 'a_vista' and inst.asset_category in ('acao', 'fii', 'etf', 'bdr'))
            or (l ->> 'market' = 'opcoes' and inst.asset_category = 'opcao')
            or (l ->> 'market' = 'futuro' and inst.asset_category in ('futuro_dolar', 'futuro_indice'))
        )
    ) then
        raise exception 'Nota v3 referencia instrumento desconhecido ou fora do mercado a vista.'
            using errcode = '23514';
    end if;
end;
$function$;

CREATE OR REPLACE FUNCTION fiscal.validate_note_server_invariants(p_note_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
    v_note        fiscal.notes%rowtype;
    v_total       bigint;
    v_cost_sum    bigint;
    v_expected    numeric;
    v_irrf_count  integer;
    v_counts      jsonb;
begin
    select * into v_note
      from fiscal.notes
     where id = p_note_id;
    if not found then
        return;
    end if;
    -- Notas v1/v2 preservam o contrato antigo. A 11 protege somente a v3.
    if (v_note.content ->> 'schema') is distinct from 'fiscal-nota-v3' then
        return;
    end if;

    v_counts := fiscal.v3_note_component_counts(p_note_id);
    v_total := fiscal.v3_note_component_total(p_note_id);
    if v_total > 1000 then
        raise exception 'Nota v3 tem % componentes; o limite total e 1000 (%).',
            v_total, v_counts
            using errcode = '23514';
    end if;

    v_cost_sum := fiscal.v3_note_cost_sum_cents(p_note_id);
    v_expected := (v_note.total_costs * 100)::numeric;
    if v_expected <> trunc(v_expected)
       or v_cost_sum::numeric is distinct from v_expected then
        raise exception 'Soma de note_cost_items.amount_cents (%) difere de notes.total_costs x 100 (%).',
            v_cost_sum, v_expected
            using errcode = '23514';
    end if;

    -- A fonte canonica da A2.57.2 e uma folha por custo. Subtotal e hierarquia
    -- duplicariam a soma e ficam bloqueados na v3 remota.
    if exists (
        select 1 from fiscal.note_cost_items i
         where i.note_id = p_note_id
           and (i.item_kind = 'subtotal' or i.parent_item_id is not null)
    ) then
        raise exception 'Nota v3 nao aceita custo subtotal nem hierarquia de custos.'
            using errcode = '23514';
    end if;

    if v_note.mode <> 'acoes_a_vista' then
        raise exception 'Nota v3 com mode=% nao e suportada para gravacao remota.',
            v_note.mode using errcode = '23514';
    end if;
    if v_note.gross_value is null or v_note.gross_value <= 0 then
        raise exception 'Nota v3 exige gross_value positivo.'
            using errcode = '23514';
    end if;
    if v_note.source = 'manual' then
        if v_note.source_import_id is not null
           or (v_note.content -> 'header' ->> 'source') is distinct from 'manual'
           or jsonb_typeof(v_note.content -> 'header' -> 'source_import_id') is distinct from 'null' then
            raise exception 'Nota v3 manual exige source=manual sem source_import_id.'
                using errcode = '23514';
        end if;
    elsif v_note.source = 'pdf_import' then
        if v_note.source_import_id is null
           or (v_note.content -> 'header' ->> 'source') is distinct from 'pdf_import'
           or nullif(v_note.content -> 'header' ->> 'source_import_id', '')::uuid
                is distinct from v_note.source_import_id
           or not exists (
                select 1
                  from fiscal.note_documents nd
                  join fiscal.document_imports di
                    on di.id = nd.import_id
                   and di.document_id = nd.document_id
                   and di.owner_id = nd.owner_id
                  join fiscal.documents d
                    on d.id = di.document_id
                   and d.owner_id = di.owner_id
                  join storage.objects so
                    on so.bucket_id = 'fiscal-documents'
                   and so.name = d.storage_path
                 where nd.note_id = p_note_id
                   and nd.owner_id = v_note.owner_id
                   and nd.document_id = d.id
                   and nd.import_id = v_note.source_import_id
                   and di.id = v_note.source_import_id
                   and di.owner_id = v_note.owner_id
                   and di.parser = 'clear_avista_v1'
                   and di.parser_version = '1.0.1'
                   and di.status = 'concluida'
                   and d.status in ('validado', 'conciliado')
                   and d.kind = 'nota_corretagem'
                   and d.storage_path like v_note.owner_id::text || '/%'
                   and d.period_start <= v_note.trade_date
                   and d.period_end >= v_note.trade_date
           ) then
            raise exception 'Nota v3 PDF exige proveniencia Clear vinculada e valida.'
                using errcode = '23514';
        end if;
    else
        raise exception 'Nota v3 aceita somente source manual ou PDF Clear.'
            using errcode = '23514';
    end if;
    if (v_note.content -> 'header' ->> 'market') is distinct from 'a_vista' then
        raise exception 'Nota v3 exige market=a_vista no cabecalho.'
            using errcode = '23514';
    end if;
    if exists (
        select 1 from jsonb_array_elements(v_note.content -> 'lines') l
         where (l ->> 'market') not in ('a_vista', 'opcoes', 'futuro')
    ) then
        raise exception 'Nota v3 tem linha fora de market=a_vista.'
            using errcode = '23514';
    end if;
    if exists (
        select 1 from jsonb_array_elements(v_note.content -> 'lines') l
         where (l ->> 'tax_modality') not in ('comum', 'day_trade')
    ) then
        raise exception 'Nota v3 tem linha com modalidade nao classificada para gravacao remota.'
            using errcode = '23514';
    end if;
    if exists (
        select 1 from jsonb_array_elements(v_note.content -> 'lines') l
         where jsonb_typeof(l -> 'modality_original') <> 'null'
           and (l ->> 'modality_original') is distinct from (l ->> 'tax_modality')
    ) then
        raise exception 'Nota v3 tem modalidade original incoerente com a classificacao fiscal.'
            using errcode = '23514';
    end if;

    if v_note.irrf_section_status = 'ambiguo' then
        raise exception 'Secao IRRF ambigua nao e suportada na v3 remota.'
            using errcode = '23514';
    end if;

    select count(*) into v_irrf_count
      from fiscal.note_irrf i
     where i.note_id = p_note_id;

    if v_note.irrf_section_status = 'presente' and v_irrf_count = 0 then
        raise exception 'IRRF presente exige ao menos uma ocorrencia.'
            using errcode = '23514';
    end if;
    if v_note.irrf_section_status in ('ausente', 'nao_verificada')
       and v_irrf_count > 0 then
        raise exception 'IRRF % nao pode ter ocorrencias.', v_note.irrf_section_status
            using errcode = '23514';
    end if;
    if exists (
        select 1 from fiscal.note_irrf i
         where i.note_id = p_note_id
           and (i.net_treatment <> 'separado' or i.read_status = 'ambiguo')
    ) then
        raise exception 'IRRF v3 aceita somente net_treatment=separado e read_status nao ambiguo.'
            using errcode = '23514';
    end if;

    -- Instrumento precisa existir e corresponder ao mercado registrado na linha.
    if exists (
        select 1
          from jsonb_array_elements(v_note.content -> 'lines') l
          left join fiscal.instruments inst
            on inst.ticker = upper(btrim(l ->> 'ticker'))
         where inst.id is null
            or not (
            (l ->> 'market' = 'a_vista' and inst.asset_category in ('acao', 'fii', 'etf', 'bdr'))
            or (l ->> 'market' = 'opcoes' and inst.asset_category = 'opcao')
            or (l ->> 'market' = 'futuro' and inst.asset_category in ('futuro_dolar', 'futuro_indice'))
        )
    ) then
        raise exception 'Nota v3 referencia instrumento desconhecido ou fora do mercado a vista.'
            using errcode = '23514';
    end if;

    if v_note.supersedes_id is null
       and v_note.note_lineage_id is distinct from v_note.id then
        raise exception 'Nota raiz v3 precisa ter note_lineage_id igual ao id.'
            using errcode = '23514';
    end if;
end;
$function$;

CREATE OR REPLACE FUNCTION fiscal.guard_trade_v3_contract()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
    v_schema text;
    v_category text;
begin
    if new.note_id is null then
        return new;
    end if;
    select n.content ->> 'schema'
      into v_schema
      from fiscal.notes n
     where n.id = new.note_id
       and n.owner_id = new.owner_id;
    if v_schema is distinct from 'fiscal-nota-v3' then
        return new;
    end if;

    if new.market not in ('a_vista', 'opcoes', 'futuro') then
        raise exception 'Linha de nota v3 exige market a_vista, opcoes ou futuro.'
            using errcode = '23514';
    end if;
    if new.tax_modality not in ('comum', 'day_trade') then
        raise exception 'Linha de nota v3 exige tax_modality classificada.'
            using errcode = '23514';
    end if;

    select i.asset_category into v_category
      from fiscal.instruments i
     where i.id = new.instrument_id;
    if not (
        (new.market = 'a_vista' and v_category in ('acao', 'fii', 'etf', 'bdr'))
        or (new.market = 'opcoes' and v_category = 'opcao')
        or (new.market = 'futuro' and v_category in ('futuro_dolar', 'futuro_indice'))
    ) then
        raise exception 'Categoria do instrumento nao corresponde ao mercado da linha v3.'
            using errcode = '23514';
    end if;
    return new;
end;
$function$;
