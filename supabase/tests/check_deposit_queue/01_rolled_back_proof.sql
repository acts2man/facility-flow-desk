-- Rolled-back proof for 20261215163300_check_deposit_queue.sql.
-- Run as ONE batch: the migration text first (assemble.sh), then this block. It always ends in RAISE EXCEPTION, so
-- nothing persists: no payment, no deposit item, no task, no storage object, no function.
do $$
declare
  desiree uuid := '115f6bc1-ba33-400d-9dc2-c4a0e1c842e0';  -- accounting_manager
  esther  uuid := '4e2c7f9b-da59-41a4-80e8-711fcaf3c0de';  -- office_manager
  outsider uuid;
  v_res uuid;
  g uuid := gen_random_uuid();
  p1 uuid := gen_random_uuid(); p2 uuid := gen_random_uuid(); p3 uuid := gen_random_uuid();
  d public.check_deposit%rowtype;
  t public.task%rowtype;
  v_path text;
  v_j jsonb;
  pass int := 0; fail int := 0; log text := '';
  procedure_ok boolean;
begin
  select ap.resident_id into v_res from public.accounting_payment ap
   where ap.llc_id = 'LLC-0007' and ap.resident_id is not null order by ap.created_at desc limit 1;
  select up.id into outsider from public.user_profile up
    join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
   where up.is_active and fa.assigned_role in ('caregiver', 'placement_agent', 'home_overseer') limit 1;

  -- 1. Desiree posts one check (two rows, one check group) ---------------------------------------------------------
  perform set_config('request.jwt.claims', json_build_object('sub', desiree, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  insert into public.accounting_payment (id, llc_id, resident_id, amount, payment_date, method, reference_number, status, check_group_id, notes)
  values (p1, 'LLC-0007', v_res, 100.00, (now() at time zone 'America/Los_Angeles')::date, 'check', '987654', 'completed', g, 'PROOF'),
         (p2, 'LLC-0007', v_res, 50.25, (now() at time zone 'America/Los_Angeles')::date, 'check', '987654', 'completed', g, 'PROOF');
  perform set_config('role', 'postgres', true);

  select * into d from public.check_deposit where check_key = 'group:' || g;
  if d.id is not null and (select count(*) from public.check_deposit_payment where deposit_id = d.id) = 2
  then pass := pass + 1; else fail := fail + 1; log := log || ' FAIL one item for two rows;'; end if;
  if public.check_deposit_expected_amount(d.id) = 150.25 then pass := pass + 1; else fail := fail + 1; log := log || ' FAIL expected amount ' || public.check_deposit_expected_amount(d.id) || ';'; end if;
  if '3746' = any (public.check_deposit_expected_last4(d.id)) then pass := pass + 1; else fail := fail + 1; log := log || ' FAIL expected last4;'; end if;
  select * into t from public.task where id = d.task_id;
  if t.assigned_to = esther and t.status = 'pending' and t.task_type = 'check_deposit' then pass := pass + 1; else fail := fail + 1; log := log || ' FAIL task for Esther;'; end if;
  if d.posted_by = desiree then pass := pass + 1; else fail := fail + 1; log := log || ' FAIL posted_by;'; end if;

  -- 2. Esther cannot Mark done before the receipt -------------------------------------------------------------------
  perform set_config('request.jwt.claims', json_build_object('sub', esther, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  begin
    update public.task set status = 'approved' where id = t.id;
    fail := fail + 1; log := log || ' FAIL mark done allowed;';
  exception when insufficient_privilege then pass := pass + 1;
  end;
  -- 3. direct table read refused
  begin
    perform 1 from public.check_deposit limit 1;
    fail := fail + 1; log := log || ' FAIL direct read;';
  exception when insufficient_privilege then pass := pass + 1;
  end;
  perform set_config('role', 'postgres', true);

  -- 4. an outsider gets nothing
  if outsider is not null then
    perform set_config('request.jwt.claims', json_build_object('sub', outsider, 'role', 'authenticated')::text, true);
    perform set_config('role', 'authenticated', true);
    begin
      perform public.check_deposit_list(null);
      fail := fail + 1; log := log || ' FAIL outsider list;';
    exception when insufficient_privilege then pass := pass + 1;
    end;
    perform set_config('role', 'postgres', true);
  end if;

  -- 5. Esther records a receipt to the WRONG account (Vita Bella ...3856)
  v_path := d.id::text || '/' || gen_random_uuid()::text || '.jpg';
  insert into storage.objects (bucket_id, name, owner, owner_id) values ('check-deposit-receipts', v_path, esther, esther::text);
  perform set_config('request.jwt.claims', json_build_object('sub', esther, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  v_j := public.check_deposit_record(d.id, v_path, '3856', 150.25, '515070387497', null, null);
  if (v_j ->> 'account_match')::boolean = false and (v_j ->> 'amount_match')::boolean then pass := pass + 1; else fail := fail + 1; log := log || ' FAIL wrong-account flag ' || v_j::text || ';'; end if;
  begin
    perform public.check_deposit_audit(array[d.id], 'approve', null);
    fail := fail + 1; log := log || ' FAIL self audit;';
  exception when insufficient_privilege then pass := pass + 1;
  end;
  perform set_config('role', 'postgres', true);
  select * into t from public.task where id = t.id;
  if t.status = 'approved' then pass := pass + 1; else fail := fail + 1; log := log || ' FAIL task not closed;'; end if;

  -- 6. Desiree: approving a flagged deposit needs a note; she marks a problem
  perform set_config('request.jwt.claims', json_build_object('sub', desiree, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  begin
    perform public.check_deposit_audit(array[d.id], 'approve', null);
    fail := fail + 1; log := log || ' FAIL flagged approve without note;';
  exception when invalid_parameter_value then pass := pass + 1;
  end;
  perform public.check_deposit_audit(array[d.id], 'problem', 'Went to Vita Bella, transfer back');
  v_j := public.check_deposit_list(d.id);
  if v_j -> 'items' -> 0 ->> 'status' = 'problem' and jsonb_array_length(v_j -> 'items' -> 0 -> 'payments') = 2 then pass := pass + 1; else fail := fail + 1; log := log || ' FAIL list/problem;'; end if;
  perform set_config('role', 'postgres', true);

  -- 7. Esther re-records the right account; Desiree approves
  v_path := d.id::text || '/' || gen_random_uuid()::text || '.jpg';
  insert into storage.objects (bucket_id, name, owner, owner_id) values ('check-deposit-receipts', v_path, esther, esther::text);
  perform set_config('request.jwt.claims', json_build_object('sub', esther, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  v_j := public.check_deposit_record(d.id, v_path, '3746', 150.25, null, null, 'redone');
  if (v_j ->> 'account_match')::boolean and (v_j ->> 'amount_match')::boolean then pass := pass + 1; else fail := fail + 1; log := log || ' FAIL rerecord match;'; end if;
  perform set_config('request.jwt.claims', json_build_object('sub', desiree, 'role', 'authenticated')::text, true);
  perform public.check_deposit_audit(array[d.id], 'approve', null);
  perform set_config('role', 'postgres', true);
  if (select status from public.check_deposit where id = d.id) = 'approved' then pass := pass + 1; else fail := fail + 1; log := log || ' FAIL approve;'; end if;
  if (select count(*) from public.check_deposit_event where deposit_id = d.id) = 5 then pass := pass + 1; else fail := fail + 1; log := log || ' FAIL history count ' || (select count(*) from public.check_deposit_event where deposit_id = d.id) || ';'; end if;

  -- 8. a non-check-number single check, then voided before deposit -> removed, task cancelled
  perform set_config('request.jwt.claims', json_build_object('sub', desiree, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  insert into public.accounting_payment (id, llc_id, resident_id, amount, payment_date, method, reference_number, status, notes)
  values (p3, 'LLC-0007', v_res, 75, (now() at time zone 'America/Los_Angeles')::date, 'check', 'MO-12', 'completed', 'PROOF');
  update public.accounting_payment set is_soft_deleted = true, soft_deleted_at = now(), soft_deleted_reason = 'proof' where id = p3;
  perform set_config('role', 'postgres', true);
  select * into d from public.check_deposit where check_key = 'payment:' || p3;
  if d.status = 'removed' and (select status from public.task where id = d.task_id) = 'cancelled' then pass := pass + 1; else fail := fail + 1; log := log || ' FAIL voided drop ' || coalesce(d.status, 'none') || ';'; end if;

  -- 9. ACH is never queued
  perform set_config('request.jwt.claims', json_build_object('sub', desiree, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  insert into public.accounting_payment (llc_id, resident_id, amount, payment_date, method, reference_number, status, notes)
  values ('LLC-0007', v_res, 75, (now() at time zone 'America/Los_Angeles')::date, 'ach', '555555', 'completed', 'PROOF');
  perform set_config('role', 'postgres', true);
  if not exists (select 1 from public.check_deposit where check_key like 'ref:LLC-0007|555555|%') then pass := pass + 1; else fail := fail + 1; log := log || ' FAIL ach queued;'; end if;

  raise exception 'CHECK_DEPOSIT_PROOF pass=% fail=% outsider=% %', pass, fail, (outsider is not null), log;
end;
$$;
