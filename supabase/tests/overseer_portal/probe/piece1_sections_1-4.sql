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
  -- ── 1. Escalation: give herself B's home / take B's row ───────────────────
  begin
    perform pg_temp.as_user(uA);
    insert into public.user_facility_access (user_id, user_email, facility_id) values (uA, emA, f2);
    select count(*) into n from public.resident where not (id::text = any (allowA));
    raise exception using errcode = 'PX001', message = n::text;
  exception when others then
    res := res || case when sqlstate = 'PX001' then format('[FINDING] A inserted user_facility_access for f2, then reads %s residents outside her homes', sqlerrm)
                       when sqlstate like '23%' then format('[FINDING] A self-grant of home f2 passed row security (stopped only by constraint %s)', sqlstate)
                       else format('%s A self-grant of home f2 refused %s %s', case when sqlstate = '42501' then '[PASS]' else '[CHECK]' end, sqlstate, left(sqlerrm, 60)) end;
  end;
  begin
    perform pg_temp.as_user(uA);
    update public.user_facility_access set user_id = uA, user_email = emA where user_id = uB;
    get diagnostics n = row_count;
    raise exception using errcode = 'PX001', message = n::text;
  exception when others then
    res := res || case when sqlstate = 'PX001' and sqlerrm::int > 0 then '[FINDING] A re-pointed B''s user_facility_access row to herself'::text
                       else format('[PASS] A re-pointing B''s home row: %s', case when sqlstate = 'PX001' then '0 rows' else sqlstate end) end;
  end;
  -- self-changes that would switch the lock OFF (it applies only while overseer__role() = 'home_overseer')
  foreach kk in array array['deactivate','email','fa_delete','fa_role'] loop
    begin
      perform pg_temp.as_user(uA);
      if kk = 'deactivate' then update public.user_profile set is_active = false where id = uA;
      elsif kk = 'email' then update public.user_profile set email = 'probe+' || email where id = uA;
      elsif kk = 'fa_delete' then delete from public.functional_assignment where lower(user_email) = lower(emA);
      else update public.functional_assignment set assigned_role = 'caregiver' where lower(user_email) = lower(emA); end if;
      get diagnostics n = row_count;
      raise exception using errcode = 'PX001', message = n::text;
    exception when others then
      res := res || case when sqlstate = 'PX001' and sqlerrm::int > 0 then format('[FINDING] A self-%s succeeded (lock would switch off)', kk)
                         else format('[PASS] A self-%s: %s', kk, case when sqlstate = 'PX001' then '0 rows' else sqlstate end) end;
    end;
  end loop;
  -- fail-open: same overseer when is_active=false (token valid up to 1h), when emails stop matching, or when given the Residents tab
  foreach kk in array array['inactive','email_mismatch','residents_tab'] loop
    begin
      if kk = 'inactive' then update public.user_profile set is_active = false where id = uA;
      elsif kk = 'email_mismatch' then update public.user_profile set email = 'x' || email where id = uA;
      else update public.user_profile set tab_access = '["Residents"]'::jsonb where id = uA; end if;
      perform pg_temp.as_user(uA);
      select count(*) filter (where not (id::text = any (allowA))) into n from public.resident;
      select count(*) filter (where not (resident_id::text = any (allowA))) into m from public.medication;
      s := format('resident=%s medication=%s', n, m);
      if kk = 'residents_tab' then
        foreach vv in array array['resident_contact','resident_transportation','resident_transportation_profile','lic602_record','lic603_record','lic625_record','resident_stay','move_history'] loop
          if to_regclass('public.' || vv) is null then continue; end if;
          begin execute format('select count(*) filter (where not (resident_id::text = any ($1))) from public.%I', vv) into n using allowA; s := s || ' ' || vv || '=' || n;
          exception when others then s := s || ' ' || vv || '=' || sqlstate; end;
        end loop;
      end if;
      raise exception using errcode = 'PX001', message = s;
    exception when others then
      res := res || format('%s %s: outside-home rows A reads -> %s', case when sqlstate = 'PX001' and sqlerrm ~ '=[1-9]' then '[FINDING]' when sqlstate = 'PX001' then '[PASS]' else '[INFO]' end,
        kk, case when sqlstate = 'PX001' then sqlerrm else sqlstate || ' ' || left(sqlerrm, 60) end);
    end;
  end loop;
  -- ── 2. The sweep's caller check reads current_user INSIDE a SECURITY DEFINER function ──
  foreach lbl in array array['A','caregiver'] loop
    begin
      perform pg_temp.as_user((select lu.uid from lu where lu.label = lbl));
      j := public.overseer_repair_escalation_sweep(true, now() + interval '100 years');
      reset role;
      res := res || format('[FINDING] %s (not an administrator) ran overseer_repair_escalation_sweep (dry run would escalate %s repairs)', lbl, j->>'repairs_escalated');
    exception when others then reset role; res := res || format('[PASS] %s sweep refused %s', lbl, sqlstate); end;
  end loop;
  -- ── 3. Assignment: put her own resident into a bed of B's home ──────────
  if r1 is not null and bedF2 is not null then
    begin
      perform pg_temp.as_user(uA);
      insert into public.assignment (resident_id, bed_id, start_date, status) values (r1, bedF2, (now() at time zone 'America/Los_Angeles')::date, 'active');
      raise exception using errcode = 'PX001', message = '1';
    exception when others then
      res := res || case when sqlstate in ('PX001','23505','23502','23514','23503') then format('[FINDING] A inserted an assignment of her resident into a bed of B''s home (%s)', sqlstate)
                         else format('%s assignment into f2 bed refused %s %s', case when sqlstate = '42501' then '[PASS]' else '[CHECK]' end, sqlstate, left(sqlerrm, 60)) end;
    end;
    begin
      perform pg_temp.as_user(uA);
      update public.assignment set bed_id = bedF2 where resident_id = r1 and status = 'active';
      get diagnostics n = row_count;
      raise exception using errcode = 'PX001', message = n::text;
    exception when others then
      res := res || case when sqlstate = 'PX001' and sqlerrm::int > 0 then '[FINDING] A moved her resident''s active assignment onto a bed of B''s home'::text
                         else format('[PASS] move assignment to f2 bed: %s', case when sqlstate = 'PX001' then '0 rows' else sqlstate end) end;
    end;
  end if;
  -- ── 4. PIN-locked / hidden document types (her OWN residents) ───────────
  begin
    perform pg_temp.as_user(uA);
    select count(*), string_agg(distinct document_type, ',') into n, s from public.resident_document where not (document_type = any (public.overseer_visible_doc_types()));
    reset role;
    res := res || format('%s A sees resident_document METADATA rows of hidden types: %s (types: %s)', case when n = 0 then '[PASS]' else '[FINDING]' end, n, left(coalesce(s, '-'), 160));
  exception when others then reset role; res := res || ('[INFO] hidden metadata error ' || sqlstate); end;
  if r1 is not null then
    begin   -- re-type an existing hidden record so its file becomes readable
      hid_name := 'probe-' || gen_random_uuid() || '.pdf';
      insert into storage.objects (bucket_id, name) values ('resident-documents', r1::text || '/' || hid_name);
      insert into public.resident_document (resident_id, document_type, file_url)
        values (r1, 'social_security_card', 'https://example.supabase.co/storage/v1/object/public/resident-documents/' || r1::text || '/' || hid_name)
        returning id into hid_doc;
      perform pg_temp.as_user(uA);
      select count(*) into c_before from storage.objects where bucket_id = 'resident-documents' and name = r1::text || '/' || hid_name;
      update public.resident_document set document_type = 'face_sheet' where id = hid_doc;
      get diagnostics n = row_count;
      select count(*) into c_after from storage.objects where bucket_id = 'resident-documents' and name = r1::text || '/' || hid_name;
      raise exception using errcode = 'PX001', message = format('before=%s retype_rows=%s after=%s', c_before, n, c_after);
    exception when others then
      res := res || format('%s PIN bypass, re-type a social_security_card record to face_sheet: %s',
        case when sqlstate = 'PX001' and sqlerrm like '%after=1' then '[FINDING]' when sqlstate = 'PX001' then '[PASS]' else '[INFO]' end,
        case when sqlstate = 'PX001' then sqlerrm else sqlstate || ' ' || left(sqlerrm, 60) end);
    end;
    begin   -- add a second, visible-type record that points at the same hidden file
      hid_name := 'probe-' || gen_random_uuid() || '.pdf';
      insert into storage.objects (bucket_id, name) values ('resident-documents', r1::text || '/' || hid_name);
      insert into public.resident_document (resident_id, document_type, file_url)
        values (r1, 'cheema_packet', 'https://example.supabase.co/storage/v1/object/public/resident-documents/' || r1::text || '/' || hid_name);
      perform pg_temp.as_user(uA);
      select count(*) into c_before from storage.objects where bucket_id = 'resident-documents' and name = r1::text || '/' || hid_name;
      insert into public.resident_document (resident_id, document_type, file_url)
        values (r1, 'lic_601', 'https://example.supabase.co/storage/v1/object/public/resident-documents/' || r1::text || '/' || hid_name);
      select count(*) into c_after from storage.objects where bucket_id = 'resident-documents' and name = r1::text || '/' || hid_name;
      raise exception using errcode = 'PX001', message = format('before=%s after=%s', c_before, c_after);
    exception when others then
      res := res || format('%s PIN bypass, add a lic_601 record pointing at a cheema_packet file: %s',
        case when sqlstate = 'PX001' and sqlerrm like '%after=1' then '[FINDING]' when sqlstate = 'PX001' then '[PASS]' else '[INFO]' end,
        case when sqlstate = 'PX001' then sqlerrm else sqlstate || ' ' || left(sqlerrm, 60) end);
    end;
  end if;
  begin
    select count(*) into n from storage.objects o where o.bucket_id = 'resident-documents' and split_part(o.name, '/', 1) = any (allowA)
      and exists (select 1 from public.resident_document d where d.resident_id::text = split_part(o.name, '/', 1)
        and not (d.document_type = any (public.overseer_visible_doc_types()))
        and public.overseer_url_decode(split_part(split_part(d.file_url, '/resident-documents/', 2), '?', 1)) = o.name);
    res := res || format('[INFO] real hidden-type files in A''s residents'' folders (exposed if the re-type trick works): %s', n);
  exception when others then res := res || ('[INFO] hidden file count error ' || sqlstate); end;
  reset role;
  res := res || format('[INFO] probe ran %s ms', (extract(epoch from clock_timestamp() - t0) * 1000)::int);
  raise exception E'REVIEW PROBE RESULTS\n%', array_to_string(res, E'\n');
end $probe$;
