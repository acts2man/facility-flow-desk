-- ONE-STEP UNDO for supabase/migrations/20261128010000_rls_close_money_billing_tables.sql.
-- NOT in supabase/migrations on purpose, so a merge can never apply it. Run by hand only, in one transaction, and only on the
-- owner's say-so. It puts every table back exactly as the live fingerprint read on 2026-11-28 showed it (supabase/tests/rls_money_billing/
-- 00_fingerprint.sql): one `authenticated_all` policy (FOR ALL, true / true) on eight tables, `billing_audit_log_authenticated_all` on
-- billing_audit_log, cwi_read untouched and cwi_write with WITH CHECK (true), and the three table privileges the migration took away
-- (UPDATE on billing_audit_log; REFERENCES and TRIGGER on collections_worklist_item). No row is touched. Nothing here is a good idea
-- to leave in place: it re-opens ten billing tables to every signed-in login.

begin;

-- the eight tables that carried `authenticated_all`
do $undo$
declare t text; p record;
begin
  foreach t in array array['accounting_customer', 'accounting_payment', 'billing_entity', 'billing_flag', 'billing_flag_group',
                           'collection_case', 'collection_effort', 'invoice_line_item'] loop
    for p in select polname from pg_policy where polrelid = ('public.' || t)::regclass loop
      execute format('drop policy %I on public.%I', p.polname, t);
    end loop;
    execute format('create policy authenticated_all on public.%I for all to authenticated using (true) with check (true)', t);
  end loop;
end $undo$;

-- billing_audit_log: its own policy name, and the UPDATE privilege back
drop policy if exists billing_audit_log_select_authenticated on public.billing_audit_log;
drop policy if exists billing_audit_log_insert_billing_writer on public.billing_audit_log;
drop policy if exists billing_audit_log_delete_finance_seat on public.billing_audit_log;
create policy billing_audit_log_authenticated_all on public.billing_audit_log for all to authenticated using (true) with check (true);
grant update on public.billing_audit_log to authenticated;

-- collections_worklist_item: cwi_read was never touched; cwi_write gets its WITH CHECK (true) back
drop policy if exists cwi_write on public.collections_worklist_item;
create policy cwi_write on public.collections_worklist_item for update to authenticated
  using (public.has_finance_access() or public._has_functional_role(array['executive_director'::text, 'app_manager'::text, 'accounting_manager'::text]))
  with check (true);
grant references, trigger on public.collections_worklist_item to authenticated;

do $check$
declare t text;
begin
  foreach t in array array['accounting_customer', 'accounting_payment', 'billing_entity', 'billing_flag', 'billing_flag_group',
                           'collection_case', 'collection_effort', 'invoice_line_item'] loop
    if (select count(*) from pg_policy where polrelid = ('public.' || t)::regclass) <> 1
       or not exists (select 1 from pg_policy where polrelid = ('public.' || t)::regclass and polname = 'authenticated_all') then
      raise exception 'rollback self-check: % is not back to its single authenticated_all policy', t;
    end if;
  end loop;
  if not exists (select 1 from pg_policy where polrelid = 'public.billing_audit_log'::regclass and polname = 'billing_audit_log_authenticated_all')
     or (select count(*) from pg_policy where polrelid = 'public.billing_audit_log'::regclass) <> 1 then
    raise exception 'rollback self-check: billing_audit_log is not back to billing_audit_log_authenticated_all';
  end if;
  if (select count(*) from pg_policy where polrelid = 'public.collections_worklist_item'::regclass) <> 2 then
    raise exception 'rollback self-check: collections_worklist_item should have cwi_read and cwi_write';
  end if;
  if not has_table_privilege('authenticated', 'public.billing_audit_log', 'update')
     or not has_table_privilege('authenticated', 'public.collections_worklist_item', 'references')
     or not has_table_privilege('authenticated', 'public.collections_worklist_item', 'trigger') then
    raise exception 'rollback self-check: a privilege was not given back';
  end if;
end $check$;

commit;
