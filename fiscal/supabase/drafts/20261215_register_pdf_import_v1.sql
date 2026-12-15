-- COPIA HISTORICA: Migration 13 aplicada no Supabase em 15/12/2026 (versao 20261215194402).
-- Fonte oficial: fiscal/supabase/migrations/20261215194402_fiscal_13_pdf_clear_storage_provenance.sql.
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
