\pset pager off
\echo == tabelas e RLS ==
select c.relname, c.relrowsecurity as rls
from pg_class c join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'fiscal' and c.relkind = 'r'
order by 1;

\echo == politicas de notes ==
select policyname, cmd, roles::text, qual, with_check
from pg_policies where schemaname='fiscal' and tablename='notes' order by 1;

\echo == grants de notes ==
select grantee, string_agg(privilege_type, ',' order by privilege_type) as privilegios
from information_schema.role_table_grants
where table_schema='fiscal' and table_name='notes'
group by grantee order by 1;

\echo == constraints de notes ==
select conname, pg_get_constraintdef(oid) as definicao
from pg_constraint where conrelid='fiscal.notes'::regclass order by conname;

\echo == indices novos ==
select indexname, indexdef from pg_indexes
where schemaname='fiscal'
  and indexname in ('notes_identity_uq','notes_owner_updated_idx','notes_owner_date_idx',
                    'trades_note_line_uq','trades_note_idx')
order by 1;

\echo == triggers novos ==
select tgname, tgenabled, pg_get_triggerdef(oid) as definicao
from pg_trigger
where tgrelid in ('fiscal.notes'::regclass, 'fiscal.trades'::regclass)
  and not tgisinternal
  and tgname like '%note%'
order by 1;

\echo == funcoes novas e security definer ==
select proname, prosecdef as security_definer, proconfig
from pg_proc p join pg_namespace n on n.oid=p.pronamespace
where n.nspname='fiscal'
  and proname in ('sha256_text','note_has_forbidden_key','note_number_field',
                  'guard_note_insert','guard_note_update','guard_trade_note_link',
                  'check_note_lines','guard_trade_note_insert')
order by 1;

\echo == colunas novas em trades e instruments ==
select table_name, column_name, data_type, is_nullable
from information_schema.columns
where table_schema='fiscal'
  and ((table_name='trades' and column_name in ('note_id','line_number','direction'))
    or (table_name='instruments' and column_name='expiry_date'))
order by table_name, column_name;

\echo == tax_rules ==
select count(*) as linhas_tax_rules from fiscal.tax_rules;

\echo == contagens ==
select
  (select count(*) from fiscal.notes) as notes,
  (select count(*) from fiscal.notes where status='lancada') as notas_vigentes,
  (select count(*) from fiscal.trades where note_id is not null) as linhas_de_nota,
  (select count(*) from fiscal.audit_log where entity='notes') as auditoria_notas;

\echo == auditoria: chaves gravadas ==
select action, changed,
       coalesce((select string_agg(k, ',') from jsonb_object_keys(coalesce(before,'{}')) k), '-') as chaves_before,
       coalesce((select string_agg(k, ',') from jsonb_object_keys(coalesce(after,'{}')) k), '-') as chaves_after
from fiscal.audit_log where entity='notes' order by id;
