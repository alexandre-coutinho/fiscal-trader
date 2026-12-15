-- Migration 15: proveniencia documental para notas Day Trade/Futuros importadas de PDF.
-- Mantem o contrato V2 fiscal-nota-v2; a origem fica nas colunas server-side
-- notes.source/source_import_id e no vinculo note_documents, sem ampliar o JSON V2.

create or replace function fiscal.register_daytrade_pdf_import_v1(
    p_document_id uuid,
    p_import_id uuid,
    p_original_filename text,
    p_storage_path text,
    p_sha256 text,
    p_byte_size bigint,
    p_mime_type text,
    p_period_start date,
    p_period_end date,
    p_report jsonb
)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $function$
declare
    v_owner uuid := auth.uid();
    v_existing_document fiscal.documents%rowtype;
    v_existing_import fiscal.document_imports%rowtype;
begin
    if v_owner is null then
        raise exception 'Sessao autenticada obrigatoria.' using errcode = '42501';
    end if;
    if p_document_id is null or p_import_id is null
       or p_original_filename is null
       or length(btrim(p_original_filename)) not between 1 and 255
       or p_storage_path is null
       or p_storage_path not like v_owner::text || '/' || p_document_id::text || '/%'
       or p_sha256 is null or p_sha256 !~ '^[0-9a-f]{64}$'
       or p_byte_size not between 1 and 52428800
       or p_mime_type is distinct from 'application/pdf'
       or p_period_start is null or p_period_end is distinct from p_period_start
       or jsonb_typeof(p_report) is distinct from 'object'
       or p_report ->> 'mode' is distinct from 'day_trade_futuros'
       or p_report ->> 'trade_date' is distinct from p_period_start::text
       or p_report ->> 'user_reviewed' is distinct from 'true'
       or coalesce(p_report ->> 'note_number', '') !~ '^[A-Za-z0-9./-]{1,32}$' then
        raise exception 'Contrato de proveniencia PDF Day Trade invalido.' using errcode = '22023';
    end if;

    if not exists (
        select 1
          from storage.objects so
         where so.bucket_id = 'fiscal-documents'
           and so.name = p_storage_path
           and coalesce(so.metadata ->> 'mimetype', 'application/pdf') = 'application/pdf'
    ) then
        raise exception 'Objeto PDF nao encontrado no bucket privado ou MIME invalido.' using errcode = '23514';
    end if;

    select * into v_existing_document
      from fiscal.documents d
     where d.owner_id = v_owner
       and d.sha256 = p_sha256;

    if found then
        select * into v_existing_import
          from fiscal.document_imports di
         where di.document_id = v_existing_document.id
           and di.owner_id = v_owner
           and di.parser = 'daytrade_futuros_pdf_v1'
           and di.parser_version = '1.0.0'
           and di.status = 'concluida'
           and di.report ->> 'mode' = 'day_trade_futuros'
           and di.report ->> 'note_number' = p_report ->> 'note_number'
           and di.report ->> 'trade_date' = p_report ->> 'trade_date';
        if not found then
            raise exception 'Este PDF ja esta registrado com outra origem ou outra nota.' using errcode = '23505';
        end if;
        return jsonb_build_object(
            'status', 'replayed',
            'document_id', v_existing_document.id,
            'import_id', v_existing_import.id,
            'storage_path', v_existing_document.storage_path,
            'sha256', v_existing_document.sha256
        );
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
        p_import_id, v_owner, p_document_id, 'daytrade_futuros_pdf_v1', '1.0.0',
        'concluida', 0, 0, 0, now(), now(), p_report
    );

    return jsonb_build_object(
        'status', 'created',
        'document_id', p_document_id,
        'import_id', p_import_id,
        'storage_path', p_storage_path,
        'sha256', p_sha256
    );
end;
$function$;

revoke all on function fiscal.register_daytrade_pdf_import_v1(
    uuid,uuid,text,text,text,bigint,text,date,date,jsonb
) from public, anon;
grant execute on function fiscal.register_daytrade_pdf_import_v1(
    uuid,uuid,text,text,text,bigint,text,date,date,jsonb
) to authenticated;

create or replace function fiscal.apply_daytrade_pdf_note_source()
returns trigger
language plpgsql
set search_path = ''
as $function$
declare
    v_import_id uuid;
begin
    v_import_id := nullif(current_setting('fiscal.daytrade_pdf_import_id', true), '')::uuid;
    if v_import_id is not null then
        if new.mode is distinct from 'day_trade_futuros' then
            raise exception 'Proveniencia PDF deste fluxo aceita somente Day Trade/Futuros.'
                using errcode = '23514';
        end if;
        new.source := 'pdf_import';
        new.source_import_id := v_import_id;
    end if;
    return new;
end;
$function$;

drop trigger if exists notes_00_daytrade_pdf_source on fiscal.notes;
create trigger notes_00_daytrade_pdf_source
before insert on fiscal.notes
for each row execute function fiscal.apply_daytrade_pdf_note_source();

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
        v_context_import_id := nullif(current_setting('fiscal.daytrade_pdf_import_id', true), '')::uuid;
        if p_note.mode is distinct from 'day_trade_futuros'
           or p_note.source_import_id is null
           or p_note.source_import_id is distinct from v_context_import_id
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
           ) then
            raise exception 'Importacao PDF Day Trade sem proveniencia documental valida.'
                using errcode = '23514';
        end if;
    else
        raise exception 'Origem da nota nao permitida neste contrato.'
            using errcode = '23514';
    end if;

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
    if (v_header ->> 'source') is distinct from 'manual'
       or jsonb_typeof(v_header -> 'source_import_id') <> 'null' then
        raise exception 'Nota v3 aceita somente source=manual sem importacao.'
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

create or replace function fiscal.create_daytrade_note_pdf(
    p_client_id uuid,
    p_content jsonb,
    p_supersedes_id uuid,
    p_source_import_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
    v_owner uuid := auth.uid();
    v_broker_id uuid;
    v_account_id uuid;
    v_result jsonb;
    v_note_id uuid;
    v_saved_source text;
    v_saved_import_id uuid;
    v_document_id uuid;
begin
    if v_owner is null then
        raise exception 'Sessao autenticada obrigatoria.' using errcode = '42501';
    end if;
    if p_client_id is null or p_source_import_id is null then
        raise exception 'client_id e source_import_id sao obrigatorios.' using errcode = '22023';
    end if;
    if p_supersedes_id is not null then
        raise exception 'O RPC Day Trade PDF ainda nao aceita substituicao de notas.'
            using errcode = '22023';
    end if;
    if p_content is null
       or jsonb_typeof(p_content) is distinct from 'object'
       or p_content ->> 'schema' is distinct from 'fiscal-nota-v2'
       or jsonb_typeof(p_content -> 'header') is distinct from 'object'
       or p_content -> 'header' ->> 'mode' is distinct from 'day_trade_futuros' then
        raise exception 'RPC aceita somente fiscal-nota-v2 / day_trade_futuros.'
            using errcode = '22023';
    end if;

    perform fiscal.validate_note_content(p_content);
    v_broker_id := (p_content -> 'header' ->> 'broker_id')::uuid;
    v_account_id := (p_content -> 'header' ->> 'account_id')::uuid;

    if not exists (
        select 1
          from fiscal.accounts a
          join fiscal.brokers b
            on b.id = a.broker_id
           and b.owner_id = v_owner
         where a.id = v_account_id
           and a.broker_id = v_broker_id
           and a.owner_id = v_owner
    ) then
        raise exception 'Conta/corretora nao pertence ao usuario autenticado.'
            using errcode = '42501';
    end if;

    if exists (
        select 1
          from jsonb_array_elements(p_content -> 'lines') as linha(value)
          left join fiscal.instruments instrumento
            on upper(btrim(instrumento.ticker)) = upper(btrim(linha.value ->> 'ticker'))
         where instrumento.id is null
            or instrumento.asset_category not in ('futuro_dolar', 'futuro_indice')
    ) then
        raise exception 'Nota Day Trade/Futuros contem instrumento ausente ou fora do catalogo de futuros.'
            using errcode = '23514';
    end if;

    select di.document_id into v_document_id
      from fiscal.document_imports di
      join fiscal.documents d
        on d.id = di.document_id
       and d.owner_id = di.owner_id
      join storage.objects so
        on so.bucket_id = 'fiscal-documents'
       and so.name = d.storage_path
     where di.id = p_source_import_id
       and di.owner_id = v_owner
       and di.parser = 'daytrade_futuros_pdf_v1'
       and di.parser_version = '1.0.0'
       and di.status = 'concluida'
       and d.status = 'validado'
       and d.kind = 'nota_corretagem'
       and d.storage_path like v_owner::text || '/%'
       and di.report ->> 'mode' = 'day_trade_futuros'
       and di.report ->> 'note_number' = p_content -> 'header' ->> 'note_number'
       and di.report ->> 'trade_date' = p_content -> 'header' ->> 'trade_date';

    if v_document_id is null then
        raise exception 'PDF registrado nao corresponde a esta nota Day Trade/Futuros.'
            using errcode = '23514';
    end if;

    perform set_config('fiscal.daytrade_pdf_import_id', p_source_import_id::text, true);
    v_result := fiscal.create_note(p_client_id, p_content, null);
    perform set_config('fiscal.daytrade_pdf_import_id', '', true);

    v_note_id := nullif(v_result ->> 'id', '')::uuid;
    if v_note_id is null then
        raise exception 'RPC de nota nao retornou ID remoto.' using errcode = 'P0001';
    end if;

    select n.source, n.source_import_id
      into v_saved_source, v_saved_import_id
      from fiscal.notes n
     where n.id = v_note_id
       and n.owner_id = v_owner;

    if v_saved_source is distinct from 'pdf_import'
       or v_saved_import_id is distinct from p_source_import_id then
        raise exception 'Nota ja existente possui outra origem documental; nenhuma origem foi sobrescrita.'
            using errcode = 'P0001';
    end if;

    if exists (
        select 1 from fiscal.note_documents nd
         where nd.note_id = v_note_id
           and nd.document_id = v_document_id
           and nd.role = 'original'
           and nd.import_id is distinct from p_source_import_id
    ) then
        raise exception 'Vinculo documental existente diverge da importacao PDF.'
            using errcode = '23514';
    end if;

    insert into fiscal.note_documents (
        owner_id, note_id, document_id, role, import_id, notes
    )
    select v_owner, v_note_id, v_document_id, 'original', p_source_import_id,
           'PDF original da nota Day Trade/Futuros, revisado antes do envio.'
     where not exists (
        select 1 from fiscal.note_documents nd
         where nd.note_id = v_note_id
           and nd.document_id = v_document_id
           and nd.role = 'original'
    );

    return v_result || jsonb_build_object(
        'source', 'pdf_import',
        'source_import_id', p_source_import_id,
        'document_id', v_document_id
    );
end;
$function$;

revoke all on function fiscal.create_daytrade_note_pdf(uuid,jsonb,uuid,uuid)
    from public, anon, authenticated;
grant execute on function fiscal.create_daytrade_note_pdf(uuid,jsonb,uuid,uuid)
    to authenticated;

comment on function fiscal.create_daytrade_note_pdf(uuid,jsonb,uuid,uuid) is
    'RPC autenticada para PDF importado Day Trade/Futuros: exige importacao concluida, PDF privado, origem pdf_import e note_documents; mantem contrato JSON V2 e validacao de futuros.';
