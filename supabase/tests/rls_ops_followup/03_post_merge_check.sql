-- "PROVEN WHEN" check for the follow-up PR (invoice_sequence closed to nobody; billing_contact reads = finance + compose seats, writes =
-- finance gate). Run on live AFTER the migration is merged and applied.
--
-- It prints one line per real active login (by role only). It COUNTS rows as each login and TRIES (then undoes, in a sub-transaction)
-- one change to a billing contact; it also claims two invoice numbers as the real accounting manager and then undoes them. The whole call
-- ALWAYS ends in an exception, so nothing is written or kept. The owner's real counts are printed first for comparison.
--
-- PROVEN WHEN (all must hold):
--   1. Every real seat shows invoice_sequence rows visible = 0 (of 14), including the four finance seats.
--   2. The four finance seats (accounting_manager, app_manager, executive_director, office_manager) show billing_contact rows visible = all
--      (the owner sees 12) AND "can change a contact: true".
--   3. Both compliance_manager and both placement_agent lines show billing_contact rows visible = all (they can compose email) AND
--      "can change a contact: false".
--   4. "INVOICE NUMBERS as the real accounting manager" shows two numbers in order, a draft invoice for the app-facing function,
--      and "counters moved by 3".
--   5. "ledger has the migration: true".
do $$
declare
  r record; v_out text := ''; v_bc bigint; v_is bigint; n bigint; n_bc bigint; n_is bigint; v_chg text;
  v_acct uuid; v_llc text; v_fac uuid; v_cust uuid; v_before bigint; v_mid bigint; v_n1 text; v_n2 text; v_app jsonb; v_draft int;
begin
  select count(*) into v_bc from public.billing_contact;
  select count(*), coalesce(sum(last_seq), 0) into v_is, v_before from public.invoice_sequence;
  v_out := format(E'REAL ROW COUNTS (owner view): billing_contact=%s invoice_sequence=%s rows (sum of counters %s)\n', v_bc, v_is, v_before);
  for r in select up.id, coalesce(fa.assigned_role, 'platform_admin') as role_label
             from public.user_profile up
             left join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
            where up.is_active
            order by 2, up.id loop
    execute 'set local role authenticated';
    perform set_config('request.jwt.claims', json_build_object('sub', r.id, 'role', 'authenticated')::text, true);
    perform set_config('request.jwt.claim.sub', r.id::text, true);
    select count(*) into n_bc from public.billing_contact;
    begin
      select count(*) into n_is from public.invoice_sequence;
    exception when insufficient_privilege then n_is := 0;
    end;
    -- try ONE change to ONE contact inside a sub-transaction that is always undone
    v_chg := 'false';
    begin
      update public.billing_contact set notes = notes where ctid = (select ctid from public.billing_contact limit 1);
      get diagnostics n = row_count;
      if n >= 1 then v_chg := 'true'; end if;
      raise exception 'UNDO';
    exception when others then
      if sqlerrm <> 'UNDO' then v_chg := 'false (' || sqlstate || ')'; end if;
    end;
    execute 'reset role';
    v_out := v_out || format(E'%s: billing_contact rows visible=%s of %s | invoice_sequence rows visible=%s of %s | can change a contact: %s\n',
      rpad(r.role_label, 22), n_bc, v_bc, n_is, v_is, v_chg);
  end loop;
  -- invoice numbers as the real accounting manager (everything undone by the closing exception)
  select up.id into v_acct from public.user_profile up join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
   where up.is_active and fa.assigned_role = 'accounting_manager' order by up.id limit 1;
  select f.llc_id, f.id into v_llc, v_fac from public.facility f join public.llc l on l.llc_id = f.llc_id where f.llc_id is not null order by f.id limit 1;
  select id into v_cust from public.accounting_customer order by id limit 1;
  perform set_config('request.jwt.claims', json_build_object('sub', v_acct, 'role', 'authenticated', 'email', 'post-merge-check@example.invalid')::text, true);
  perform set_config('request.jwt.claim.sub', v_acct::text, true);
  execute 'set local role authenticated';
  v_n1 := public.claim_invoice_number(v_llc, extract(year from now())::int);
  v_n2 := public.claim_invoice_number(v_llc, extract(year from now())::int);
  v_app := public.claim_invoice_number(v_fac, v_cust, (now() at time zone 'America/Los_Angeles')::date);
  execute 'reset role';
  select coalesce(sum(last_seq), 0) into v_mid from public.invoice_sequence;
  select count(*) into v_draft from public.accounting_invoice where number = v_app->>'invoice_number' and status = 'draft';
  v_out := v_out || format(E'INVOICE NUMBERS as the real accounting manager: %s then %s; the app function gave %s (draft invoice exists: %s); counters moved by %s (expected 3)\n',
    v_n1, v_n2, v_app->>'invoice_number', v_draft = 1, v_mid - v_before);
  v_out := v_out || format(E'policies: invoice_sequence=%s (expected 0), billing_contact=%s (expected 4)\n',
    (select count(*) from pg_policy where polrelid = 'public.invoice_sequence'::regclass), (select count(*) from pg_policy where polrelid = 'public.billing_contact'::regclass));
  v_out := v_out || format(E'ledger has the migration: %s\n', exists (select 1 from supabase_migrations.schema_migrations where name = 'rls_ops_followup_invoice_sequence_billing_contact'));
  raise exception E'POST-MERGE CHECK (everything is undone)\n%', v_out;
end $$;
