-- Verificação estrutural de RLS do módulo fiscal (pgTAP).
-- Executar com: npx supabase --workdir fiscal test db
-- Requer banco local com as migrations aplicadas.

begin;

select plan(5);

select ok(
    (
        select bool_and(c.relrowsecurity)
        from pg_class c
        join pg_namespace n on n.oid = c.relnamespace
        where n.nspname = 'fiscal' and c.relkind = 'r'
    ),
    'toda tabela do schema fiscal tem RLS habilitada'
);

select is(
    (
        select count(*)::bigint
        from (
            select t.tablename
            from pg_tables t
            left join pg_policies p
                   on p.schemaname = t.schemaname and p.tablename = t.tablename
            where t.schemaname = 'fiscal'
            group by t.tablename
            having count(p.policyname) = 0
        ) sem_politica
    ),
    0::bigint,
    'nenhuma tabela sem politica'
);

select is(
    (
        select count(*)::bigint
        from pg_policies
        where schemaname = 'fiscal' and 'anon' = any (roles)
    ),
    0::bigint,
    'nenhuma politica para anon'
);

select is(
    (
        select count(*)::bigint
        from information_schema.role_table_grants
        where table_schema = 'fiscal'
          and grantee = 'anon'
    ),
    0::bigint,
    'anon sem privilegio em tabela fiscal'
);

select ok(
    (
        select not public
        from storage.buckets
        where id = 'fiscal-documents'
    ),
    'bucket fiscal-documents e privado'
);

select * from finish();
rollback;
