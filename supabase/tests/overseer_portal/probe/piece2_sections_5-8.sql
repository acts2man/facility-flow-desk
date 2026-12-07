-- Independent adversarial probe of the Administrator Overseer (home_overseer) locks.
-- Runs AFTER: 20261201140500 core, 01a_setup, 20261201193000, 02a_locks_setup, 20261201200000, 03a_storage_setup, 20261201203000
-- (assemble_with_probe.sh), in ONE batch. Every write below happens inside a sub-block that is forced to roll back, and the
-- whole batch ends in RAISE EXCEPTION, so nothing persists. No function that sends anything is called.
-- Tags: [PASS] expected-safe, [FINDING] overseer reaches what she must not, [CHECK] needs a human look, [INFO] neutral.
-- Output is in priority order (most important first) in case the tool truncates the tail.
do $probe$
declare
  res text[] := '{}';
  uA uuid; uB uuid; emA text; f1 uuid; f2 uuid; r1 uuid; r2 uuid; u uuid; lbl text;
  allowA text[]; allowB text[]; allow text[]; pats text[]; r2last text; bedF2 uuid;
  rec record; n bigint; m bigint; tot bigint; s text; j jsonb; kk text; vv text;
  lst text[]; lst2 text[]; lst3 text[]; errs text[]; nerr int; nskip int;
  t0 timestamptz := clock_timestamp();
  keyed text[] := '{}';
  money text[] := array['accounting_payment','accounting_invoice','invoice_line_item','billing_audit_log','billing_profile','collection_case',
    'collection_effort','transaction_allocation','pni_transaction','pni_statement','pni_payment','promise_to_pay','bed_lease_payout_obligation',
    'bed_lease_payout_payment','bed_lease_payout_rate','resident_autopay','payer_alias','contractor_payment','check_register','payment_allocation',
    'invoice_pending_payment','invoice_pay_link','collection_payment_plan','resident_income_pathway','resident_income_step','bank_transaction',
    'intercompany_transfer','placement_payout','legal_payment','staff_payroll_adjustment','timecard'];
  locked15 text[] := array['resident','resident_note','assignment','medication','medication_log','resident_document','resident_alert',
    'resident_health_flag','resident_hold_event','resident_billing_flag','insurance_policy','bed','room','accounting_invoice','billing_profile_operational'];
  hid_name text; hid_doc uuid; c_before bigint; c_after bigint;
begin
  select lu.uid, lu.email into uA, emA from lu where lu.label = 'A';
  select lu.uid into uB from lu where lu.label = 'B';
  select lt.v::uuid into f1 from lt where lt.k = 'f1';
  select lt.v::uuid into f2 from lt where lt.k = 'f2';
  select tmeta.v into r1 from tmeta where tmeta.k = 'r1';
  select tmeta.v into r2 from tmeta where tmeta.k = 'r2';
  select coalesce(array_agg(distinct r.id::text), '{}') into allowA from public.resident r join public.assignment a on a.resident_id = r.id and a.status = 'active'
    join public.bed bb on bb.id = a.bed_id join public.room rm on rm.id = bb.room_id
    where rm.facility_id = f1 and r.status = 'active' and coalesce(r.is_soft_deleted, false) = false;
  select coalesce(array_agg(distinct r.id::text), '{}') into allowB from public.resident r join public.assignment a on a.resident_id = r.id and a.status = 'active'
    join public.bed bb on bb.id = a.bed_id join public.room rm on rm.id = bb.room_id
    where rm.facility_id = f2 and r.status = 'active' and coalesce(r.is_soft_deleted, false) = false;
  select lower(btrim(last_name)) into r2last from public.resident where id = r2;
  select coalesce(array_agg('%' || nm || '%'), '{}') into pats from (
    select distinct lower(btrim(r.last_name)) nm from public.resident r where r.id::text = any (allowB) and length(btrim(r.last_name)) >= 5
      and lower(btrim(r.last_name)) not in (select lower(btrim(x.last_name)) from public.resident x where x.id::text = any (allowA) and x.last_name is not null)
    limit 25) z;
  if r2last is not null and length(r2last) >= 3 and not (('%' || r2last || '%') = any (pats)) then pats := pats || ('%' || r2last || '%'); end if;
  select bb.id into bedF2 from public.bed bb join public.room rm on rm.id = bb.room_id where rm.facility_id = f2 limit 1;
  res := res || format('[INFO] r1=%s r2=%s | residents in A''s home=%s, in B''s home=%s, name patterns=%s',
    left(coalesce(r1::text,'NULL'),8), left(coalesce(r2::text,'NULL'),8), cardinality(allowA), cardinality(allowB), cardinality(pats));
  begin
    select count(*) into n from public.functional_assignment fa where fa.assigned_role = 'home_overseer'
      and lower(fa.user_email) not in (select lower(lu.email) from lu where lu.label in ('A','B'));
    select count(*) into m from (select lower(user_email) e from public.functional_assignment group by 1 having count(*) > 1) z;
    res := res || format('[INFO] normalize_role(home_overseer)=%s; other live home_overseer rows=%s; emails with >1 functional_assignment row=%s; authenticated CREATE on public=%s',
      public.normalize_role('home_overseer'), n, m, has_schema_privilege('authenticated', 'public', 'CREATE'));
  exception when others then res := res || ('[INFO] env facts error ' || sqlstate || ' ' || left(sqlerrm, 80)); end;
  -- ── 5. MAR audit and invoices stay closed to her; money tables without a resident key ──
  begin
    perform pg_temp.as_user(uA);
    select count(*) into n from public.medication_audit; select count(*) into m from public.accounting_invoice;
    reset role;
    res := res || format('%s A reads medication_audit=%s accounting_invoice=%s', case when n + m = 0 then '[PASS]' else '[FINDING]' end, n, m);
  exception when others then reset role; res := res || ('[INFO] audit/invoice read ' || sqlstate); end;
  lst := '{}';
  foreach kk in array money loop
    if to_regclass('public.' || kk) is null or not has_table_privilege('authenticated', ('public.' || quote_ident(kk))::regclass, 'select') then continue; end if;
    begin
      perform pg_temp.as_user(uA); execute format('select count(*) from public.%I', kk) into n; reset role;
      if n > 0 then lst := lst || format('%s:%s', kk, n); end if;
    exception when others then reset role; end;
  end loop;
  res := res || format('%s MONEY tables A can read rows of (any home): %s', case when cardinality(lst) = 0 then '[PASS]' else '[FINDING]' end, coalesce(array_to_string(lst, ', '), '-'));
  -- ── 6. Other seats unchanged (vs the counts 02a took before migration 3) ──
  begin
    lst := '{}'; n := 0;
    for rec in select lu.label, lu.uid from lu where lu.label not in ('A','B') loop
      foreach kk in array locked15 loop
        select lt.v into s from lt where lt.k = 'before.' || rec.label || '.' || kk;
        if s is null then continue; end if;
        perform pg_temp.as_user(rec.uid); execute format('select count(*) from public.%I', kk) into m; reset role;
        n := n + 1;
        if m::text <> s then lst := lst || format('%s.%s %s->%s', rec.label, kk, s, m); end if;
      end loop;
    end loop;
    res := res || format('%s other seats x 15 tables: %s compared, %s differ %s', case when cardinality(lst) = 0 then '[PASS]' else '[FINDING]' end, n, cardinality(lst), left(array_to_string(lst, ', '), 250));
  exception when others then reset role; res := res || ('[INFO] seat compare error ' || sqlstate || ' ' || left(sqlerrm, 80)); end;
  -- ── 7. billing_profile_operational: is the overseer filter a security barrier? ──
  begin
    if exists (select 1 from public.billing_profile where resident_id::text = r2::text) then
      perform pg_temp.as_user(uA);
      select count(*) into n from public.billing_profile_operational where 1 / (case when resident_id::text = r2::text then 0 else 1 end) = 1;
      reset role;
      res := res || '[PASS] billing_profile_operational: a caller predicate never saw B''s row'::text;
    else res := res || '[INFO] view barrier test skipped: r2 has no billing profile'::text; end if;
  exception when others then reset role;
    res := res || format('%s billing_profile_operational barrier: %s (22012 = a caller predicate ran on B''s row before the overseer filter; the replaced view has no security_barrier)',
      case when sqlstate = '22012' then '[FINDING]' else '[INFO]' end, sqlstate);
  end;
  -- ── 8. READ: every relation with a resident key, as A and as B ─────────
  for lbl in select unnest(array['A','B']) loop
    u := case lbl when 'A' then uA else uB end;
    allow := case lbl when 'A' then allowA else allowB end;
    lst := '{}'; lst2 := '{}'; errs := '{}';
    for rec in
      select distinct c.relname, a.attname
      from pg_class c join pg_namespace ns on ns.oid = c.relnamespace and ns.nspname = 'public'
      join pg_attribute a on a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped
      where c.relkind in ('r','p','v','m') and not c.relispartition
        and has_table_privilege('authenticated', c.oid, 'select')
        and (a.attname in ('resident_id','converted_resident_id','outgoing_resident_id','source_resident_id','related_resident_id')
             or exists (select 1 from pg_constraint kc where kc.conrelid = c.oid and kc.contype = 'f'
                        and kc.confrelid = 'public.resident'::regclass and a.attnum = any (kc.conkey)))
      order by 1, 2
    loop
      if lbl = 'A' then keyed := keyed || rec.relname::text; end if;
      begin
        execute format('select count(*) from public.%I', rec.relname) into tot;
        perform pg_temp.as_user(u);
        execute format('select count(*), count(*) filter (where %1$I is not null and not (%1$I::text = any ($1))) from public.%2$I', rec.attname, rec.relname)
          into n, m using allow;
        reset role;
        if m > 0 then lst := lst || format('%s%s.%s %s/%s/%s', case when rec.relname = any (money) then '$' else '' end, rec.relname, rec.attname, m, n, tot);
        elsif n > 0 then lst2 := lst2 || format('%s:%s', rec.relname, n); end if;
      exception when others then reset role; errs := errs || format('%s:%s', rec.relname, sqlstate); end;
    end loop;
    res := res || format('%s READ %s outside-home rows (table.col outside/visible/total, $=money): %s', case when cardinality(lst) = 0 then '[PASS]' else '[FINDING]' end,
      lbl, left(array_to_string(lst, ', '), case lbl when 'A' then 1000 else 300 end));
    if lbl = 'A' then
      res := res || format('[INFO] READ A own-home rows only: %s | errors: %s', left(array_to_string(lst2, ', '), 250), left(array_to_string(errs, ', '), 120));
    end if;
  end loop;
  begin
    perform pg_temp.as_user(uA);
    select count(*), count(*) filter (where not (id::text = any (allowA))) into n, m from public.resident;
    reset role;
    res := res || format('%s READ A resident table: visible=%s outside=%s', case when m = 0 then '[PASS]' else '[FINDING]' end, n, m);
  exception when others then reset role; res := res || ('[INFO] resident read error ' || sqlstate); end;
  reset role;
  res := res || format('[INFO] probe ran %s ms', (extract(epoch from clock_timestamp() - t0) * 1000)::int);
  raise exception E'REVIEW PROBE RESULTS\n%', array_to_string(res, E'\n');
end $probe$;
