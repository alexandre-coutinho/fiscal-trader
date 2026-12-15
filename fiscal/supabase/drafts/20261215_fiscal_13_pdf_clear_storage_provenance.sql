-- COPIA HISTORICA: Migration 13 aplicada no Supabase em 15/12/2026 (versao 20261215194402).
-- Fonte oficial: fiscal/supabase/migrations/20261215194402_fiscal_13_pdf_clear_storage_provenance.sql.
-- RASCUNHO DE MIGRATION 13 — NÃO APLICAR SEM AUTORIZAÇÃO EXPLÍCITA.
-- Fiscal Trader: Storage privado, proveniencia Clear A Vista e RPC V3 autenticada.
-- Migration 11 permanece imutavel; proposta estritamente aditiva.

-- RASCUNHO LOCAL — NÃO APLICAR NO SUPABASE.
-- Registro atomico de metadados/proveniencia depois do upload autenticado ao Storage.
-- A funcao nao recebe bytes nem credenciais privilegiadas; exige objeto ja existente
-- no bucket privado e owner autenticado. Import rows aceitas sao inseridas uma unica vez.

create or replace function fiscal.register_pdf_import_v1(
    p_document_id uuid,
    p_import_id uuid,
    p_original_filename text,
    p_storage_path text,
    p_sha256 text,
    p_byte_size bigint,
    p_mime_type text,
    p_period_start date,
    p_period_end date,
    p_parser text,
    p_parser_version text,
    p_report jsonb,
    p_rows jsonb
)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
    v_owner uuid := auth.uid();
    v_row jsonb;
    v_count integer := 0;
    v_cost_count integer := 0;
    v_irrf_count integer := 0;
    v_expected_keys text[] := array[
      'cost:clearing:taxa_liquidacao',
      'cost:clearing:taxa_registro',
      'cost:bolsa:taxa_termo_opcoes',
      'cost:bolsa:taxa_ana',
      'cost:bolsa:emolumentos',
      'cost:bolsa:taxa_transferencia_ativos',
      'cost:custos_operacionais:taxa_operacional',
      'cost:custos_operacionais:execucao',
      'cost:custos_operacionais:taxa_custodia',
      'cost:custos_operacionais:impostos',
      'cost:custos_operacionais:outros',
      'irrf:irrf_operacoes'
    ];
    v_seen text[] := '{}';
begin
    if v_owner is null then
      raise exception 'Sessao autenticada obrigatoria.' using errcode='42501';
    end if;
    if p_document_id is null or p_import_id is null
       or p_original_filename is null or length(btrim(p_original_filename)) not between 1 and 255
       or p_storage_path is null or p_storage_path not like v_owner::text || '/' || p_document_id::text || '/%'
       or p_sha256 !~ '^[0-9a-f]{64}$'
       or p_byte_size not between 1 and 52428800
       or p_mime_type is distinct from 'application/pdf'
       or p_parser is distinct from 'clear_avista_v1'
       or p_parser_version is distinct from '1.0.1'
       or p_period_start is null or p_period_end is null
       or p_period_end < p_period_start
       or jsonb_typeof(p_report) is distinct from 'object'
       or jsonb_typeof(p_rows) is distinct from 'array'
       or jsonb_array_length(case when jsonb_typeof(p_rows) = 'array' then p_rows else '[]'::jsonb end) <> 12 then
      raise exception 'Contrato de registro PDF Clear invalido.' using errcode='22023';
    end if;
    if not exists (
      select 1 from storage.objects so
      where so.bucket_id='fiscal-documents' and so.name=p_storage_path
    ) then
      raise exception 'Objeto PDF nao encontrado no bucket privado.' using errcode='23514';
    end if;

    for v_row in select value from jsonb_array_elements(p_rows)
    loop
      v_count := v_count + 1;
      if jsonb_typeof(v_row) is distinct from 'object'
         or (select count(*) from jsonb_object_keys(v_row)) <> 7
         or not (v_row ?& array['id','row_number','row_kind','raw','normalized','source_page','source_line'])
         or (v_row ->> 'row_number')::integer <> v_count
         or (v_row ->> 'id') is null
         or (v_row ->> 'row_kind') not in ('custo','irrf')
         or jsonb_typeof(v_row -> 'raw') is distinct from 'object'
         or jsonb_typeof(v_row -> 'normalized') is distinct from 'object'
         or jsonb_typeof(v_row -> 'source_page') is distinct from 'null'
         or jsonb_typeof(v_row -> 'source_line') is distinct from 'null'
         then
        raise exception 'Linha de proveniencia invalida (%).', v_count using errcode='22023';
      end if;
      if v_row ->> 'row_kind' = 'custo' then
        v_cost_count := v_cost_count + 1;
        if v_row -> 'normalized' ->> 'component_key' not in (
          'cost:clearing:taxa_liquidacao','cost:clearing:taxa_registro',
          'cost:bolsa:taxa_termo_opcoes','cost:bolsa:taxa_ana',
          'cost:bolsa:emolumentos','cost:bolsa:taxa_transferencia_ativos',
          'cost:custos_operacionais:taxa_operacional','cost:custos_operacionais:execucao',
          'cost:custos_operacionais:taxa_custodia','cost:custos_operacionais:impostos',
          'cost:custos_operacionais:outros'
        )
        or jsonb_typeof(v_row -> 'normalized' -> 'amount_cents') is distinct from 'number'
        or (v_row -> 'normalized' ->> 'amount_cents')::numeric < 0
        or (v_row -> 'normalized' ->> 'amount_cents')::numeric <> trunc((v_row -> 'normalized' ->> 'amount_cents')::numeric)
        or v_row -> 'normalized' ->> 'direction' not in ('D','C')
             and v_row -> 'normalized' ->> 'direction' is not null then
          raise exception 'Snapshot normalizado de custo invalido.' using errcode='22023';
        end if;
        v_seen := array_append(v_seen, v_row -> 'normalized' ->> 'component_key');
      else
        v_irrf_count := v_irrf_count + 1;
        if v_row -> 'normalized' ->> 'component_key' is distinct from 'irrf:irrf_operacoes'
           or jsonb_typeof(v_row -> 'normalized' -> 'withheld_value_cents') is distinct from 'number'
           or (v_row -> 'normalized' ->> 'withheld_value_cents')::numeric < 0
           or (v_row -> 'normalized' ->> 'withheld_value_cents')::numeric <> trunc((v_row -> 'normalized' ->> 'withheld_value_cents')::numeric)
           or v_row -> 'normalized' ->> 'tax_modality' not in ('comum','day_trade')
           or v_row -> 'normalized' ->> 'net_treatment' is distinct from 'separado' then
          raise exception 'Snapshot normalizado de IRRF invalido.' using errcode='22023';
        end if;
        v_seen := array_append(v_seen, 'irrf:irrf_operacoes');
      end if;
    end loop;
    if v_count <> 12 or v_cost_count <> 11 or v_irrf_count <> 1
       or cardinality(v_seen) <> 12
       or exists (select 1 from unnest(v_expected_keys) k where not (k = any(v_seen))) then
      raise exception 'Manifesto precisa conter todas as 11 taxas e o IRRF, sem duplicatas.' using errcode='23514';
    end if;

    insert into fiscal.documents (
      id, owner_id, kind, original_filename, storage_path, sha256,
      byte_size, mime_type, period_start, period_end, status
    ) values (
      p_document_id, v_owner, 'nota_corretagem', p_original_filename,
      p_storage_path, p_sha256, p_byte_size, p_mime_type,
      p_period_start, p_period_end, 'validado'
    );

    insert into fiscal.document_imports (
      id, owner_id, document_id, parser, parser_version, status,
      rows_read, rows_accepted, rows_rejected, started_at, finished_at, report
    ) values (
      p_import_id, v_owner, p_document_id, p_parser, p_parser_version,
      'concluida', 12, 12, 0, now(), now(), p_report
    );

    insert into fiscal.import_rows (
      id, owner_id, import_id, row_number, raw, normalized, status,
      reviewed_at, row_kind, source_page, source_line, reviewed_by
    )
    select
      (x ->> 'id')::uuid, v_owner, p_import_id, (x ->> 'row_number')::integer,
      x -> 'raw', x -> 'normalized', 'aceita', now(),
      x ->> 'row_kind', (x ->> 'source_page')::integer,
      nullif(x ->> 'source_line','')::integer, v_owner
    from jsonb_array_elements(p_rows) x;

    return jsonb_build_object(
      'document_id', p_document_id,
      'import_id', p_import_id,
      'rows_read', 12,
      'rows_accepted', 12,
      'rows_rejected', 0,
      'status', 'concluida'
    );
end;
$$;

revoke all on function fiscal.register_pdf_import_v1(
  uuid,uuid,text,text,text,bigint,text,date,date,text,text,jsonb,jsonb
) from public, anon;
grant execute on function fiscal.register_pdf_import_v1(
  uuid,uuid,text,text,text,bigint,text,date,date,text,text,jsonb,jsonb
) to authenticated;


-- RASCUNHO LOCAL — NÃO APLICAR NO SUPABASE.
-- Para import_rows aceitas: normalized.component_key, amount_cents/direction (custos),
-- withheld_value_cents/tax_modality/net_treatment (IRRF) devem refletir exatamente
-- o componente vinculado. A RPC compara esse snapshot ao payload antes de gravar.
-- Proposta para habilitar origem PDF somente para Clear ações à vista v1.
-- Não altera tabelas, policies, grants ou a implementação privada V3.
-- Requer documento real no bucket privado, documents validado, document_imports concluída e import_rows aceitas.
-- A criação da nota permanece exclusivamente pela RPC autenticada existente.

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
security definer
set search_path = ''
as $$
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
        if (v_line ->> 'market') is distinct from 'a_vista' then
            raise exception 'Linha v3 fora de market=a_vista.'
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

    -- Instrumentos existentes precisam ser de mercado a vista. Ausente sera
    -- tratado pela implementacao com P0002 (instrumento nao cadastrado).
    if exists (
        select 1
          from jsonb_array_elements(p_content -> 'lines') l
          join fiscal.instruments inst
            on inst.ticker = upper(btrim(l ->> 'ticker'))
         where inst.asset_category not in ('acao', 'fii', 'etf', 'bdr')
    ) then
        raise exception 'Nota v3 referencia instrumento fora do mercado a vista.'
            using errcode = '23514';
    end if;

    return fiscal.create_note_v3_impl(
        p_client_id, p_content, p_costs, p_irrf, p_irrf_groups,
        p_documents, p_position_groups, p_custody_transfers,
        p_supersedes_id, p_correction_reason, p_allocations);
end;
$$;
