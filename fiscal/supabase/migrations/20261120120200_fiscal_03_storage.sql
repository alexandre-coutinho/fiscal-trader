-- DayTrade-SwingTrade — Storage privado dos documentos fiscais (D-072).
-- Bucket privado; o caminho começa pelo owner_id e a política repete essa
-- checagem. URL pública não existe: o acesso é por URL assinada de curta duração.
-- Limite de 50 MB por arquivo é o máximo do plano Free do Supabase.

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
    'fiscal-documents',
    'fiscal-documents',
    false,
    52428800,
    array[
        'application/pdf',
        'image/png',
        'image/jpeg',
        'text/csv',
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'application/vnd.ms-excel'
    ]
)
on conflict (id) do update
set public = false,
    file_size_limit = excluded.file_size_limit,
    allowed_mime_types = excluded.allowed_mime_types;

create policy fiscal_documents_select_own on storage.objects
    for select to authenticated
    using (
        bucket_id = 'fiscal-documents'
        and (storage.foldername(name))[1] = (select auth.uid())::text
    );

create policy fiscal_documents_insert_own on storage.objects
    for insert to authenticated
    with check (
        bucket_id = 'fiscal-documents'
        and (storage.foldername(name))[1] = (select auth.uid())::text
    );

-- Documento é imutável: substituir exige novo objeto e nova linha em
-- fiscal.documents. Exclusão é permitida para corrigir envio errado e fica
-- registrada na auditoria da aplicação.
create policy fiscal_documents_delete_own on storage.objects
    for delete to authenticated
    using (
        bucket_id = 'fiscal-documents'
        and (storage.foldername(name))[1] = (select auth.uid())::text
    );
