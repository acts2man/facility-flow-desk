-- "PROVEN WHEN" check for PR #1199. READ-ONLY: it only COUNTS rows, as each real active login, inside one call that always ends in
-- an exception (so nothing is written or kept). Run it on live AFTER the migration is merged and applied.
--
-- It prints one line per real active login (by role only): how many rows that login can see in six money tables, next to the real
-- row count. It also prints whether the money gate function still names compliance_manager.
--
-- PROVEN WHEN (all five must hold):
--   1. Both compliance_manager (Team Lead) lines show 0 for all six tables.
--   2. The accounting_manager, app_manager, executive_director and office_manager lines show the FULL count in all six tables.
--   3. Both placement_agent lines show 0 for all six tables.
--   4. "money gate still names compliance_manager: false".
--   5. "ledger has the migration: true".
-- BEFORE the migration the Team Lead lines show the full counts (that is the gap).
do $$
declare
  r record; t text; n bigint; v_total bigint; v_line text; v_out text := '';
  v_tables text[] := array['bank_transaction','bank_account','intercompany_transfer','mastercare_remittance','bed_lease_payout_rate','disbursement_entry'];
begin
  v_out := 'REAL ROW COUNTS (owner view): ';
  foreach t in array v_tables loop
    execute format('select count(*) from public.%I', t) into v_total;
    v_out := v_out || t || '=' || v_total || ' ';
  end loop;
  v_out := v_out || E'\n';
  for r in select up.id, coalesce(fa.assigned_role, 'platform_admin') as role_label
             from public.user_profile up
             left join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
            where up.is_active
            order by 2, up.id loop
    execute 'set local role authenticated';
    perform set_config('request.jwt.claims', json_build_object('sub', r.id, 'role', 'authenticated')::text, true);
    perform set_config('request.jwt.claim.sub', r.id::text, true);
    v_line := rpad(r.role_label, 22) || ': ';
    foreach t in array v_tables loop
      execute format('select count(*) from public.%I', t) into n;
      v_line := v_line || t || '=' || n || ' ';
    end loop;
    execute 'reset role';
    v_out := v_out || v_line || E'\n';
  end loop;
  v_out := v_out || format(E'money gate still names compliance_manager: %s\n',
    (select pg_get_functiondef(oid) like '%''compliance_manager''%' from pg_proc where proname = 'can_use_billing_money_tables' and pronamespace = 'public'::regnamespace));
  v_out := v_out || format(E'ledger has the migration: %s\n',
    exists (select 1 from supabase_migrations.schema_migrations where name = 'rls_ops_safe_now'));
  raise exception E'POST-MERGE CHECK (read-only, nothing kept)\n%', v_out;
end $$;
