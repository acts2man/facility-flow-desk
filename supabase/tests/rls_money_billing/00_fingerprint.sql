-- FINGERPRINT of the ten money / billing tables and everything their access depends on. READ ONLY (one select; changes nothing).
--
-- WHY: the proof that "only access changed" needs a before and an after that can be compared line by line.
-- HOW TO USE (live, read-only):
--   1. Run this file once on live NOW  -> save the output ("BEFORE-MERGE" column of the PR table).
--   2. 02_live_rollback_test.sql runs it again INSIDE its rolled-back transaction, once before and once after the migration text, and
--      prints both so the difference is visible; it ends in RAISE EXCEPTION so nothing persists.
--   3. Run this file once more after the dry run -> must equal step 1 exactly (nothing leaked out of the rolled-back transaction).
--   4. After the owner merges and the deploy applies, run it a last time and compare with the "after" the dry run printed.
--
-- WHAT EACH LINE IS
--   policies:<t>   md5 of every policy (name, command, roles, USING, WITH CHECK) on the table; the count follows
--   privs:<t>      md5 of the table privileges held by anon / authenticated / PUBLIC (grantee:privilege list)
--   rls:<t>        row security on / forced
--   triggers:<t>   md5 of the trigger list (name, enabled, function, security mode)
--   data:<t>       row count and md5 over every row's text (order independent) - a change in a single value changes it
--   fn:<name>      md5 of a gate function's source (the gates this migration reuses must not change)
--   view:<name>    security_invoker option and md5 of the definition of the three views that read these tables
--   logins         the active logins as the gates see them (id, platform role, primary role, additional roles, departments, tab grants)
with t(name) as (values
  ('accounting_customer'),('accounting_payment'),('billing_audit_log'),('billing_entity'),('billing_flag'),
  ('billing_flag_group'),('collection_case'),('collection_effort'),('collections_worklist_item'),('invoice_line_item')),
tc as (select t.name, c.oid, c.relrowsecurity, c.relforcerowsecurity from t join pg_class c on c.oid = ('public.' || t.name)::regclass)
select item, value from (
  select 1 as ord, 'policies:' || name as item,
         (select count(*) || ' policies, md5 ' || coalesce(md5(string_agg(p.polname::text || '/' || p.polcmd::text || '/' || coalesce(p.polroles::text, '') || '/' ||
              coalesce(pg_get_expr(p.polqual, p.polrelid), '-') || '/' || coalesce(pg_get_expr(p.polwithcheck, p.polrelid), '-'), '|' order by p.polname)), '-')
            from pg_policy p where p.polrelid = tc.oid) as value
    from tc
  union all
  select 2, 'privs:' || name,
         (select coalesce(string_agg(g.grantee || ':' || g.privilege_type, ',' order by g.grantee, g.privilege_type), 'none')
            from information_schema.role_table_grants g
           where g.table_schema = 'public' and g.table_name = tc.name and g.grantee in ('anon', 'authenticated', 'PUBLIC'))
    from tc
  union all
  select 3, 'rls:' || name, 'enabled=' || relrowsecurity || ' forced=' || relforcerowsecurity from tc
  union all
  select 4, 'triggers:' || name,
         (select count(*) || ' triggers, md5 ' || coalesce(md5(string_agg(tg.tgname::text || '/' || tg.tgenabled::text || '/' || p.proname || '/' || p.prosecdef, '|' order by tg.tgname)), '-')
            from pg_trigger tg join pg_proc p on p.oid = tg.tgfoid where tg.tgrelid = tc.oid and not tg.tgisinternal)
    from tc
  union all
  select 5, 'data:' || name,
         (xpath('/row/n/text()', query_to_xml(format('select count(*) as n from public.%I', name), false, true, '')))[1]::text || ' rows, md5 ' ||
         (xpath('/row/h/text()', query_to_xml(format('select coalesce(md5(string_agg(md5(x::text), '''' order by md5(x::text))), ''-'') as h from public.%I x', name), false, true, '')))[1]::text
    from tc
  union all
  select 6, 'fn:' || p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')',
         'secdef=' || p.prosecdef || ' md5 ' || md5(p.prosrc) || ' len ' || length(p.prosrc)
    from pg_proc p
   where p.pronamespace = 'public'::regnamespace
     and p.proname in ('can_use_billing_money_tables', 'can_read_resident_billing_tables', 'can_write_billing_data', 'can_read_billing_data',
                       'has_finance_access', '_has_functional_role', 'normalize_role')
  union all
  select 7, 'view:' || c.relname,
         'security_invoker=' || coalesce((select option_value from pg_options_to_table(c.reloptions) where option_name = 'security_invoker'), 'off') ||
         ' md5 ' || md5(pg_get_viewdef(c.oid))
    from pg_class c
   where c.relnamespace = 'public'::regnamespace and c.relname in ('v_invoice_pending_payment', 'v_payout_summary', 'accounting_corrections_weekly')
  union all
  select 8, 'logins',
         count(*) || ' active, md5 ' || md5(string_agg(up.id::text || '/' || coalesce(up.role, '') || '/' || coalesce(fa.assigned_role, '') || '/' ||
              coalesce(fa.additional_roles::text, '[]') || '/' || coalesce(up.departments::text, '[]') || '/' || coalesce(up.tab_access::text, '[]'), '|' order by up.id))
    from public.user_profile up left join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
   where up.is_active and up.email not like 'zzmb-%'
) z order by ord, item;
