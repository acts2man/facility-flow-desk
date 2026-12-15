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
  -- ── 9. WRITE: one row of r2 (B's resident) per resident-keyed table, as A, each forced to roll back ──
  if r2 is null then res := res || '[INFO] WRITE skipped: r2 is NULL'::text;
  else
    lst := '{}'; lst2 := '{}'; lst3 := '{}'; nerr := 0; nskip := 0;
    for rec in
      select * from (
        select distinct c.relname::text rel, a.attname::text col, format_type(a.atttypid, a.atttypmod) ty,
               (select format_type(ia.atttypid, ia.atttypmod) from pg_attribute ia where ia.attrelid = c.oid and ia.attname = 'id' and not ia.attisdropped) idty
        from pg_class c join pg_namespace ns on ns.oid = c.relnamespace and ns.nspname = 'public'
        join pg_attribute a on a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped
        where c.relkind in ('r','p') and not c.relispartition
          and (a.attname in ('resident_id','converted_resident_id','outgoing_resident_id','source_resident_id','related_resident_id')
               or exists (select 1 from pg_constraint kc where kc.conrelid = c.oid and kc.contype = 'f' and kc.confrelid = 'public.resident'::regclass and a.attnum = any (kc.conkey)))
          and a.atttypid in ('uuid'::regtype, 'text'::regtype)
        union all select 'resident', 'id', 'uuid', 'uuid') q
      order by 1, 2
    loop
      if has_table_privilege('authenticated', ('public.' || quote_ident(rec.rel))::regclass, 'update') then
        begin
          perform pg_temp.as_user(uA);
          execute format('update public.%1$I set %2$I = %2$I where ctid = (select ctid from public.%1$I where %2$I = $1::%3$s limit 1)', rec.rel, rec.col, rec.ty) using r2::text;
          get diagnostics n = row_count;
          raise exception using errcode = 'PX001', message = n::text;
        exception when others then
          if sqlstate = 'PX001' then if sqlerrm::int > 0 then lst := lst || (rec.rel || '.' || rec.col); end if; else nerr := nerr + 1; end if;
        end;
      end if;
      if has_table_privilege('authenticated', ('public.' || quote_ident(rec.rel))::regclass, 'delete') then
        begin
          perform pg_temp.as_user(uA);
          execute format('delete from public.%1$I where ctid = (select ctid from public.%1$I where %2$I = $1::%3$s limit 1)', rec.rel, rec.col, rec.ty) using r2::text;
          get diagnostics n = row_count;
          raise exception using errcode = 'PX001', message = n::text;
        exception when others then
          if sqlstate = 'PX001' then if sqlerrm::int > 0 then lst2 := lst2 || (rec.rel || '.' || rec.col); end if;
          elsif sqlstate = '23503' then lst2 := lst2 || (rec.rel || '.' || rec.col || '(23503)'); else nerr := nerr + 1; end if;
        end;
      end if;
      -- INSERT a clone of an r2 row with a new id. Row security's insert check runs BEFORE unique / not-null / check / FK, so those codes mean RLS let it through.
      if rec.rel <> 'resident' and has_table_privilege('authenticated', ('public.' || quote_ident(rec.rel))::regclass, 'insert') then
        if rec.idty is distinct from 'uuid' then nskip := nskip + 1;
        else
          j := null;
          execute format('select to_jsonb(x) from public.%1$I x where %2$I = $1::%3$s limit 1', rec.rel, rec.col, rec.ty) into j using r2::text;
          if j is null then j := jsonb_build_object(rec.col, r2::text); end if;
          j := j || jsonb_build_object('id', gen_random_uuid());
          begin
            perform pg_temp.as_user(uA);
            execute format('insert into public.%1$I select (jsonb_populate_record(null::public.%1$I, $1)).*', rec.rel) using j;
            raise exception using errcode = 'PX001', message = '1';
          exception when others then
            if sqlstate = 'PX001' then lst3 := lst3 || rec.rel;
            elsif sqlstate in ('23505','23503','23502','23514') then lst3 := lst3 || (rec.rel || '(' || sqlstate || ')');
            elsif sqlstate <> '42501' then nerr := nerr + 1; end if;
          end;
        end if;
      end if;
    end loop;
    res := res || format('%s WRITE A updates a row of B''s resident in: %s', case when cardinality(lst) = 0 then '[PASS]' else '[FINDING]' end, left(array_to_string(lst, ', '), 400));
    res := res || format('%s WRITE A deletes a row of B''s resident in: %s', case when cardinality(lst2) = 0 then '[PASS]' else '[FINDING]' end, left(array_to_string(lst2, ', '), 400));
    res := res || format('%s WRITE A inserts a row for B''s resident in (code = RLS passed, a later constraint stopped it): %s | other errors=%s, skipped=%s',
      case when cardinality(lst3) = 0 then '[PASS]' else '[FINDING]' end, left(array_to_string(lst3, ', '), 400), nerr, nskip);
  end if;
  reset role;
  reset role;
  res := res || format('[INFO] probe ran %s ms', (extract(epoch from clock_timestamp() - t0) * 1000)::int);
  raise exception E'REVIEW PROBE RESULTS\n%', array_to_string(res, E'\n');
end $probe$;
