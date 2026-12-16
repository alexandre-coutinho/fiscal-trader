-- Migration 18: alinha a verificacao persistida das invariantes V3 a origem Clear PDF.
-- A Migration 17 liberou o validador de INSERT, mas o validador de invariantes
-- executado na verificacao dos componentes ainda exigia exclusivamente origem manual.
-- Preserva as demais invariantes e exige o vinculo note_documents + import/documento/Storage.
create or replace function fiscal.validate_note_server_invariants(p_note_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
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
         where (l ->> 'market') is distinct from 'a_vista'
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

    -- Instrumento remoto precisa existir e ser de mercado a vista (acao/FII/ETF/BDR).
    if exists (
        select 1
          from jsonb_array_elements(v_note.content -> 'lines') l
          left join fiscal.instruments inst
            on inst.ticker = upper(btrim(l ->> 'ticker'))
         where inst.id is null
            or inst.asset_category not in ('acao', 'fii', 'etf', 'bdr')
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
$$;
comment on function fiscal.validate_note_server_invariants(uuid) is
  'Migration 18: invariantes persistidas V3 para origem manual ou PDF Clear A Vista; mantem limites, custos, mercado, modalidade, IRRF, instrumento e linhagem.';