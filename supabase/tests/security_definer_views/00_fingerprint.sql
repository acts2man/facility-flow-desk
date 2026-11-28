-- READ-ONLY live fingerprint of the ten "run with the creator's rights" views.
-- One SELECT, no DDL, no DML. Run it on live BEFORE the migration and again AFTER the dry run
-- (the dry run rolls back, so the two outputs must be identical), and again after the real deploy
-- (which must match the "AFTER (in-transaction)" block the rollback test prints).
--
-- Columns: view | reloptions | acl_md5 (md5 of the sorted ACL entries) | def_md5 (md5 of the view text)
--          | ncols | authenticated privileges | anon privileges | service_role privileges
-- Row counts are NOT part of the fingerprint (they move as data changes); the rollback test reports them.
with v(name) as (values
  ('accounting_corrections_weekly'),('billing_profile_operational'),('legacy_import_drift_check'),
  ('staff_directory'),('staff_editor'),('staff_payroll_adjustment_floor'),
  ('staff_role_assignment_directory'),('staff_role_assignment_editor'),
  ('v_active_resident_holds'),('v_delivery_queue'))
select v.name as view_name,
       coalesce(array_to_string(c.reloptions, ','), '(none)') as reloptions,
       md5(coalesce((select string_agg(x, ',' order by x) from unnest(c.relacl::text[]) x), '')) as acl_md5,
       md5(pg_get_viewdef(c.oid, true)) as def_md5,
       (select count(*) from pg_attribute a where a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped) as ncols,
       (select coalesce(string_agg(p, ',' order by p), '-') from unnest(array['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER','MAINTAIN']) p
         where has_table_privilege('authenticated', c.oid, p)) as authenticated_privs,
       (select coalesce(string_agg(p, ',' order by p), '-') from unnest(array['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER','MAINTAIN']) p
         where has_table_privilege('anon', c.oid, p)) as anon_privs,
       (select coalesce(string_agg(p, ',' order by p), '-') from unnest(array['SELECT','INSERT','UPDATE','DELETE']) p
         where has_table_privilege('service_role', c.oid, p)) as service_role_privs
  from v
  join pg_class c on c.relname = v.name and c.relnamespace = 'public'::regnamespace
union all
select 'fn:can_view_resident_holds()',
       coalesce((select 'exists secdef=' || p.prosecdef::text from pg_proc p where p.proname = 'can_view_resident_holds' and p.pronamespace = 'public'::regnamespace), '(absent)'),
       null, null, null, null, null, null
order by 1;
