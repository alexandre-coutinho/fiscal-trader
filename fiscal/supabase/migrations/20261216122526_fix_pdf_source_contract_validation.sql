-- Migration 17: separa a validacao de proveniencia PDF Clear V3 da proveniencia Day Trade V2.
-- Corrige o conflito introduzido pela Migration 15 sem alterar migrations anteriores.
-- Nao aplica backfill nem modifica notas/documentos existentes.

create or replace function fiscal.validate_note_insert_contract(p_note fiscal.notes)
returns void
language plpgsql
security definer
set search_path = ''
as $function$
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
        if (v_line ->> 'market') is distinct from 'a_vista' then
            raise exception 'Linha v3 fora de market=a_vista.'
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
            or inst.asset_category not in ('acao', 'fii', 'etf', 'bdr')
    ) then
        raise exception 'Nota v3 referencia instrumento desconhecido ou fora do mercado a vista.'
            using errcode = '23514';
    end if;
end;
$function$;

comment on function fiscal.validate_note_insert_contract(fiscal.notes) is
    'Valida source manual, PDF Day Trade/Futuros via contexto dedicado e PDF Clear A Vista via document_imports Clear + source_import_id V3; mantem as demais invariantes v3.';