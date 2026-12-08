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
  -- ── 10. Storage: what A lists per bucket, and replace/delete one object per bucket that is not her residents' ──
  lst := '{}'; lst2 := '{}'; lst3 := '{}';
  for rec in select o.bucket_id bkt, count(*) c from storage.objects o group by 1 order by 1 loop
    begin
      perform pg_temp.as_user(uA);
      select count(*), count(*) filter (where split_part(name, '/', 1) ~ '^[0-9a-f-]{36}$' and not (split_part(name, '/', 1) = any (allowA)))
        into n, m from storage.objects where bucket_id = rec.bkt;
      reset role;
      lst := lst || format('%s %s/%s(f%s)', rec.bkt, n, rec.c, m);
    exception when others then reset role; lst := lst || format('%s err %s', rec.bkt, sqlstate); end;
    begin
      perform pg_temp.as_user(uA);
      update storage.objects set name = name where id = (select o.id from storage.objects o where o.bucket_id = rec.bkt
        and not (split_part(o.name, '/', 1) = any (allowA)) limit 1);
      get diagnostics n = row_count;
      raise exception using errcode = 'PX001', message = n::text;
    exception when others then if sqlstate = 'PX001' and sqlerrm::int > 0 then lst2 := lst2 || rec.bkt::text; end if; end;
    begin
      perform pg_temp.as_user(uA);
      delete from storage.objects where id = (select o.id from storage.objects o where o.bucket_id = rec.bkt
        and not (split_part(o.name, '/', 1) = any (allowA)) limit 1);
      get diagnostics n = row_count;
      raise exception using errcode = 'PX001', message = n::text;
    exception when others then
      if sqlstate = 'PX001' then if sqlerrm::int > 0 then lst3 := lst3 || rec.bkt::text; end if;
      else lst3 := lst3 || (rec.bkt || ':' || sqlstate); end if;
    end;
  end loop;
  res := res || format('%s STORAGE A can replace an object (not her residents'') in: %s', case when cardinality(lst2) = 0 then '[PASS]' else '[FINDING]' end, coalesce(array_to_string(lst2, ', '), '-'));
  res := res || format('[CHECK] STORAGE A delete one object per bucket (bucket = deleted, bucket:code = refused): %s', coalesce(left(array_to_string(lst3, ', '), 400), '-'));
  res := res || format('[INFO] STORAGE A lists visible/total(f = in a uuid folder not hers): %s', left(array_to_string(lst, '; '), 600));
  -- ── 11. Other home: one-row update per facility-keyed table in f2, as A ──
  lst := '{}';
  for rec in
    select * from (
      select c.relname::text rel, format_type(a.atttypid, a.atttypmod) ty from pg_class c join pg_namespace ns on ns.oid = c.relnamespace and ns.nspname = 'public'
      join pg_attribute a on a.attrelid = c.oid and a.attname = 'facility_id' and not a.attisdropped
      where c.relkind in ('r','p') and not c.relispartition and a.atttypid in ('uuid'::regtype, 'text'::regtype)
        and has_table_privilege('authenticated', c.oid, 'update')
      union all select 'facility(by id)', 'uuid') q
    order by 1
  loop
    begin
      perform pg_temp.as_user(uA);
      if rec.rel = 'facility(by id)' then update public.facility set name = name where id = f2;
      else execute format('update public.%1$I set facility_id = facility_id where ctid = (select ctid from public.%1$I where facility_id = $1::%2$s limit 1)', rec.rel, rec.ty) using f2::text;
      end if;
      get diagnostics n = row_count;
      raise exception using errcode = 'PX001', message = n::text;
    exception when others then if sqlstate = 'PX001' and sqlerrm::int > 0 then lst := lst || rec.rel; end if; end;
  end loop;
  res := res || format('%s WRITE A updates a row of B''s home (facility_id = f2) in: %s', case when cardinality(lst) = 0 then '[PASS]' else '[CHECK]' end, left(array_to_string(lst, ', '), 400));
  -- ── 14. static checks ──
  select coalesce(string_agg(distinct p.proname, ','), '-') into s
    from pg_proc p join pg_namespace ns on ns.oid = p.pronamespace and ns.nspname = 'public'
   where p.prosecdef and has_function_privilege('authenticated', p.oid, 'execute') and p.prorettype <> 'trigger'::regtype
     and array_to_string(p.proargnames, ',') ~* '(resident|lead|facility|home)'
     and p.prosrc !~* '(auth\.uid|auth\.jwt|is_[a-z_]+\(|can_[a-z_]+\(|has_[a-z_]+\(|_seat|is_role_admin|overseer__)';
  res := res || format('[CHECK] definer funcs open to every login with a resident/home argument and no caller check in the body: %s', left(s, 400));
  select coalesce(string_agg(table_name || '.' || column_name, ', ' order by table_name, column_name), '-') into s
    from information_schema.columns
   where table_schema = 'public' and table_name = any (array['resident','assignment','insurance_policy','resident_billing_flag','resident_hold_event','resident_contact',
         'resident_transportation','resident_transportation_profile','lic602_record','lic603_record','lic625_record','billing_profile_operational','resident_document','medication'])
     and column_name ~* '(rate|amount|price|cost|balance|fee|pay|income|ssn|pin|salary|charge|bill|account|routing|card|medi_cal|cin|member_id|policy_number)';
  res := res || format('[CHECK] money/identity-like columns in tables the overseer may read: %s', left(s, 500));
  reset role;
  res := res || format('[INFO] probe ran %s ms', (extract(epoch from clock_timestamp() - t0) * 1000)::int);
  raise exception E'REVIEW PROBE RESULTS\n%', array_to_string(res, E'\n');
end $probe$;
