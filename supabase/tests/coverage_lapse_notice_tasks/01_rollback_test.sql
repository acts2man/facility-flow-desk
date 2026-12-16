-- Rolled-back proof for 20261216051500_coverage_lapse_notice_tasks.sql.
-- Run as: the migration text, then this block, in ONE call. It always ends in
-- RAISE EXCEPTION, so nothing persists.
do $proof$
declare
  v_out     text := '';
  v_fail    int := 0;
  v_res     uuid;
  v_bp      uuid;
  v_lapse   uuid;
  v_rsc     uuid;
  v_acct    uuid;
  v_acct_user uuid;
  v_n       int;
  v_view_after  int;
  j         jsonb;
begin
  -- 0. view unchanged for today's data
  select count(*) into v_view_after from public.v_insurance_verification_targets;
  v_out := v_out || format(E'view rows now=%s\n', v_view_after);

  -- pick an active resident with an active, billing MasterCare profile and no open lapse
  select bp.resident_id, bp.id into v_res, v_bp
    from public.billing_profile bp join public.payer_alias pa on pa.id = bp.payer_alias_id
    join public.resident r on r.id = bp.resident_id
   where pa.canonical = 'mastercare_long_term' and bp.status = 'active' and bp.billing_active and bp.recurring_enabled
     and coalesce(bp.is_soft_deleted,false) = false and r.status = 'active'
     and not exists (select 1 from public.coverage_lapse_event c where c.resident_id = r.id::text and c.status = 'open')
   order by bp.id limit 1;

  -- 1. save a lapse with no notice date
  insert into public.coverage_lapse_event (resident_id, status, lapse_start_date, reason, paused_billing, created_by)
  values (v_res::text, 'open', public.coverage_lapse_today() - 40, 'eligibility_lapsed', false, 'proof')
  returning id into v_lapse;
  select rsc_task_id into v_rsc from public.coverage_lapse_event where id = v_lapse;
  select count(*) into v_n from public.task where id = v_rsc and task_type = 'coverage_lapse_followup' and status = 'pending' and priority = 'high' and due_date = public.coverage_lapse_today();
  if v_n <> 1 then v_fail := v_fail + 1; v_out := v_out || E'FAIL 1 rsc task\n'; else v_out := v_out || E'PASS 1 rsc task created, high, due today\n'; end if;
  select count(*) into v_n from public.system_alert where context_key = 'coverage_lapse_no_notice:' || v_lapse and resolved_at is null and assigned_role = 'executive_director';
  if v_n <> 1 then v_fail := v_fail + 1; v_out := v_out || E'FAIL 2 missing notice alert\n'; else v_out := v_out || E'PASS 2 missing-notice alert to executives\n'; end if;
  select count(*) into v_n from public.billing_profile where id = v_bp and billing_active and recurring_enabled;
  if v_n <> 1 then v_fail := v_fail + 1; v_out := v_out || E'FAIL 3 billing touched\n'; else v_out := v_out || E'PASS 3 billing untouched on save\n'; end if;
  select count(*) into v_n from public.task where task_type = 'coverage_lapse_pause_billing' and source_entity_id = v_lapse;
  if v_n <> 0 then v_fail := v_fail + 1; v_out := v_out || E'FAIL 4 early accounting task\n'; else v_out := v_out || E'PASS 4 no accounting task without notice\n'; end if;

  -- 2. sweep again same day: nothing new
  j := public.coverage_lapse_daily_sweep(true);
  if j @> jsonb_build_array(jsonb_build_object('action','rsc_followup_task','lapse',v_lapse)) then v_fail := v_fail + 1; v_out := v_out || E'FAIL 5 duplicate rsc\n'; else v_out := v_out || E'PASS 5 no second rsc task same day\n'; end if;

  -- 3. notice 29 days ago: alert resolves, no accounting task yet
  update public.coverage_lapse_event set notice_received_date = public.coverage_lapse_today() - 29 where id = v_lapse;
  select count(*) into v_n from public.system_alert where context_key = 'coverage_lapse_no_notice:' || v_lapse and resolved_at is null;
  if v_n <> 0 then v_fail := v_fail + 1; v_out := v_out || E'FAIL 6 alert not resolved\n'; else v_out := v_out || E'PASS 6 missing-notice alert resolved\n'; end if;
  select count(*) into v_n from public.task where task_type = 'coverage_lapse_pause_billing' and source_entity_id = v_lapse;
  if v_n <> 0 then v_fail := v_fail + 1; v_out := v_out || E'FAIL 7 day29 accounting\n'; else v_out := v_out || E'PASS 7 day 29: no accounting task\n'; end if;
  -- day 30 by date simulation (dry run)
  j := public.coverage_lapse_sync(v_lapse, public.coverage_lapse_today() + 1, true);
  if j @> jsonb_build_array(jsonb_build_object('action','accounting_pause_task','lapse',v_lapse)) then v_out := v_out || E'PASS 8 day 30 (simulated): accounting task would be raised\n'; else v_fail := v_fail + 1; v_out := v_out || E'FAIL 8 day30\n'; end if;

  -- 4. notice 30 days ago: accounting task now
  update public.coverage_lapse_event set notice_received_date = public.coverage_lapse_today() - 30 where id = v_lapse;
  select accounting_task_id into v_acct from public.coverage_lapse_event where id = v_lapse;
  select count(*) into v_n from public.task where id = v_acct and task_type = 'coverage_lapse_pause_billing' and status = 'pending' and priority = 'high';
  if v_n <> 1 then v_fail := v_fail + 1; v_out := v_out || E'FAIL 9 accounting task\n'; else v_out := v_out || E'PASS 9 accounting task raised on day 30\n'; end if;
  select count(*) into v_n from public.billing_profile where id = v_bp and billing_active and recurring_enabled;
  if v_n <> 1 then v_fail := v_fail + 1; v_out := v_out || E'FAIL 10 billing touched\n'; else v_out := v_out || E'PASS 10 billing still on at day 30 (no auto pause)\n'; end if;

  -- 5. stale escalations (simulate old activity)
  update public.task set last_activity_at = now() - interval '4 days', created_at = now() - interval '4 days' where id in (v_rsc, v_acct);
  perform public.coverage_lapse_sync(v_lapse, null, false);
  select count(*) into v_n from public.system_alert where context_key in ('coverage_lapse_rsc_stale:' || v_rsc, 'coverage_lapse_acct_stale:' || v_acct);
  if v_n <> 2 then v_fail := v_fail + 1; v_out := v_out || format(E'FAIL 11 stale alerts=%s\n', v_n); else v_out := v_out || E'PASS 11 stale alerts to executives (3-day RSC, 2-day accounting)\n'; end if;

  -- 6. pause: refused for a non-accounting seat, works for an accounting manager
  perform set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-000000000000', 'role', 'authenticated')::text, true);
  begin
    j := public.coverage_lapse_pause_billing(v_lapse, false);
    v_fail := v_fail + 1; v_out := v_out || E'FAIL 12 pause allowed for nobody\n';
  exception when insufficient_privilege then
    v_out := v_out || E'PASS 12 pause refused for a non-accounting login\n';
  end;
  select up.id into v_acct_user from public.functional_assignment fa join public.user_profile up on lower(up.email) = lower(fa.user_email)
   where public.normalize_role(fa.assigned_role) = 'accounting_manager' and coalesce(up.is_active,false) limit 1;
  perform set_config('request.jwt.claims', json_build_object('sub', v_acct_user, 'role', 'authenticated')::text, true);
  j := public.coverage_lapse_pause_billing(v_lapse, true);
  select count(*) into v_n from public.billing_profile where id = v_bp and billing_active;
  if v_n <> 1 or not (j->'profiles') ? v_bp::text then v_fail := v_fail + 1; v_out := v_out || E'FAIL 13 dry run\n'; else v_out := v_out || E'PASS 13 pause dry run names the profile, changes nothing\n'; end if;
  j := public.coverage_lapse_pause_billing(v_lapse, false);
  select count(*) into v_n from public.billing_profile where id = v_bp and not billing_active and not recurring_enabled;
  if v_n <> 1 then v_fail := v_fail + 1; v_out := v_out || E'FAIL 14 pause\n'; else v_out := v_out || E'PASS 14 pause turns the MasterCare profile off\n'; end if;
  select count(*) into v_n from public.task where id = v_acct and status = 'approved';
  if v_n <> 1 then v_fail := v_fail + 1; v_out := v_out || E'FAIL 15 acct task closed\n'; else v_out := v_out || E'PASS 15 accounting task closed by the pause\n'; end if;
  select count(*) into v_n from public.coverage_lapse_event where id = v_lapse and paused_billing and billing_paused_at is not null;
  if v_n <> 1 then v_fail := v_fail + 1; v_out := v_out || E'FAIL 16 lapse stamp\n'; else v_out := v_out || E'PASS 16 lapse stamped paused\n'; end if;
  select count(*) into v_n from public.v_insurance_verification_targets where billing_profile_id = v_bp;
  if v_n <> 1 then v_fail := v_fail + 1; v_out := v_out || E'FAIL 17 weekly list\n'; else v_out := v_out || E'PASS 17 paused resident stays on the weekly insurance list\n'; end if;
  -- 7. direct write of a system column is refused for a signed-in login
  begin
    set local role authenticated;
    update public.coverage_lapse_event set rsc_task_id = null where id = v_lapse;
    reset role;
    v_fail := v_fail + 1; v_out := v_out || E'FAIL 18 guard\n';
  exception when insufficient_privilege then
    reset role;
    v_out := v_out || E'PASS 18 signed-in login cannot write the task/pause fields\n';
  end;
  perform set_config('request.jwt.claims', '', true);

  -- 8. close the lapse: open follow-up cancelled, alerts resolved
  update public.coverage_lapse_event set status = 'closed', lapse_end_date = public.coverage_lapse_today() where id = v_lapse;
  select count(*) into v_n from public.task where task_type = 'coverage_lapse_followup' and source_entity_id = v_lapse and status in ('pending','submitted','rework');
  if v_n <> 0 then v_fail := v_fail + 1; v_out := v_out || E'FAIL 19 close\n'; else v_out := v_out || E'PASS 19 closing the lapse cancels the follow-up\n'; end if;
  select count(*) into v_n from public.system_alert where source_entity_type = 'coverage_lapse_event' and source_entity_id = v_lapse::text and resolved_at is null;
  if v_n <> 0 then v_fail := v_fail + 1; v_out := v_out || E'FAIL 20 alerts\n'; else v_out := v_out || E'PASS 20 lapse alerts resolved on close\n'; end if;

  -- 9. today's live sweep (dry run) over real data
  j := public.coverage_lapse_daily_sweep(true);
  v_out := v_out || format(E'live dry-run sweep actions (real open lapses, after test closed): %s\n', j);

  raise exception E'PROOF RESULT (rolled back) failures=%\n%', v_fail, v_out;
end;
$proof$;
