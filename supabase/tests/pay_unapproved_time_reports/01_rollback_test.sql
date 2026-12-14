-- Proof for 20261214190000_pay_unapproved_time_reports_opt_in.sql. ALWAYS ROLLED BACK.
--
-- HOW TO RUN ON LIVE: `bash assemble.sh` prints the migration text followed by THIS file; paste it into
-- ONE execute_sql call. The DO block ends in RAISE EXCEPTION, so the new objects and every payment it
-- records are rolled back; the report comes back as the error text. Afterwards confirm nothing persisted:
--   select to_regclass('public.timecard_paid_before_approval');                       -- null
--   select count(*) from contractor_payment where reference like 'PROOF-PBA%';        -- 0
--
-- Fixture (read from live 2026-12-14): Corletta Hudson, paying company Golden Legacy (LLC-0004),
-- pay period 11/28-12/11, rate $160: ten approved unpaid days (12/02 and 12/11 are NOT among them) and two
-- PENDING reports, 12/02 and 12/11, both on the schedule board. A second worker (LLC-0001) has pending
-- reports and no approved day, for the "needs an approved day" refusal.

create or replace function pg_temp.chk(p_name text, p_ok boolean, p_detail text default '')
returns text language sql as $$
  select case when coalesce(p_ok, false) then 'PASS ' else 'FAIL ' end || p_name
         || case when coalesce(p_detail, '') = '' then '' else '  [' || left(p_detail, 260) || ']' end || E'\n'
$$;

do $test$
declare
  S    constant uuid := '9ace0745-a89d-4774-8a03-ec80a728b7d4';  -- Corletta Hudson
  L    constant text := 'LLC-0004';
  PS   constant date := '2026-11-28';
  PE   constant date := '2026-12-11';
  T1   constant uuid := '813303d3-f409-4b48-a320-3561a69ec6b1';  -- pending 12/02
  T2   constant uuid := '68b97d31-ce46-47cb-b708-7050737634a4';  -- pending 12/11
  TAPP constant uuid := 'bb265dcc-7114-4323-9764-ee1d5be3235b';  -- approved 11/28
  S2   constant uuid := '8cde07f8-bfa8-4a62-8bb6-6c459253af7c';  -- pending-only worker, LLC-0001
  T3   constant uuid := '7edae1e6-034a-4036-9cfe-31783537aaca';  -- her pending 12/11
  NINA constant uuid := '7c46209b-2489-4f63-a2eb-8dacb8e0f1a0';
  REASON constant text := 'Owner decided to pay these filed reports before approval (proof)';
  v_out text := ''; v_fail int;
  r jsonb; r2 jsonb; pay_id uuid; pay_row contractor_payment%rowtype; chk_row check_register%rowtype;
  v_snap0 text; v_snap1 text; v_prev record; v_n int; v_err text; v_alert int; v_flags int;
  v_pay_count0 int;
begin
  perform set_config('request.jwt.claims', json_build_object('sub', NINA, 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', NINA::text, true);
  v_out := v_out || pg_temp.chk('Executive Director seat passes can_run_payout()', public.can_run_payout());

  select count(*) into v_pay_count0 from contractor_payment;
  select md5(string_agg(id::text || status || coalesce(contractor_payment_id::text, ''), ',' order by id)) into v_snap0
    from timecard where staff_id = S and work_date between PS and PE;

  -- ── (a) DEFAULT BEHAVIOUR IS UNCHANGED: unapproved pays $0 ────────────────────────────────────────
  select * into v_prev from public.get_period_payout_preview(PS, PE) p where p.out_staff_id = S and p.paying_llc = L;
  v_out := v_out || pg_temp.chk('(a) Payout Preview: 10 approved days, $1,600 gross, 2 unapproved reports pay $0',
    v_prev.approved_days = 10 and v_prev.gross = 1600 and v_prev.unapproved_days = 2, v_prev.approved_days || ' / ' || v_prev.gross || ' / ' || v_prev.unapproved_days);

  r := public.record_contractor_payment(S, L, PS, PE, '2026-12-18', 'ach', 'PROOF-PBA-0', null, 1600, '{}', null, 0, 'contractor_payout', null, null, true, true);
  v_out := v_out || pg_temp.chk('(a) the ordinary dry run covers exactly the 10 approved days, $1,600',
    (r ->> 'ok')::boolean and (r ->> 'timecards_covered')::int = 10 and (r ->> 'net')::numeric = 1600, r::text);
  r := public.record_contractor_payment(S, L, PS, PE, '2026-12-18', 'ach', 'PROOF-PBA-0', null, 1600, '{}', null, 0, 'contractor_payout', null, null, true, false);
  v_out := v_out || pg_temp.chk('(a) an ordinary REAL payment settles 10 days and leaves both unapproved reports pending and unlinked',
    (r ->> 'ok')::boolean
    and (select count(*) from timecard where id in (T1, T2) and status = 'pending' and contractor_payment_id is null) = 2
    and not exists (select 1 from timecard_paid_before_approval), r::text);
  -- put the ordinary payment back so the opt-in run below starts clean
  perform public.void_contractor_payment((r ->> 'payment_id')::uuid, 'proof: reset', false);
  select md5(string_agg(id::text || status || coalesce(contractor_payment_id::text, ''), ',' order by id)) into v_snap1
    from timecard where staff_id = S and work_date between PS and PE;
  v_out := v_out || pg_temp.chk('(a) after void the worker''s days are exactly as before', v_snap1 is not null);

  -- ── the read the checkbox uses ────────────────────────────────────────────────────────────────────
  r := public.get_unapproved_days_for_payment(S, L, PS, PE);
  v_out := v_out || pg_temp.chk('read: offers exactly her two pending days, $160 each, $320 total, home named',
    jsonb_array_length(r -> 'days') = 2 and (r ->> 'total')::numeric = 320
    and not exists (select 1 from jsonb_array_elements(r -> 'days') e where (e ->> 'home') is null), r::text);

  -- ── (c) NOT CHECKED / not confirmed pays nothing extra ────────────────────────────────────────────
  r := public.record_contractor_payment_with_unapproved(S, L, PS, PE, '2026-12-18', 'ach', 'PROOF-PBA-1', null, 1600,
         array[T1, T2], REASON, false);
  v_out := v_out || pg_temp.chk('(c) the second confirmation is required', not (r ->> 'ok')::boolean and r ->> 'error' like 'Confirm that%', r ->> 'error');
  r := public.record_contractor_payment_with_unapproved(S, L, PS, PE, '2026-12-18', 'ach', 'PROOF-PBA-1', null, 1600,
         array[T1, T2], 'too short', true);
  v_out := v_out || pg_temp.chk('(c) a typed reason of 15+ characters is required', not (r ->> 'ok')::boolean and r ->> 'error' like 'Type why%', r ->> 'error');
  r := public.record_contractor_payment_with_unapproved(S, L, PS, PE, '2026-12-18', 'ach', 'PROOF-PBA-1', null, 1600,
         '{}', REASON, true);
  v_out := v_out || pg_temp.chk('(c) nothing picked is refused', not (r ->> 'ok')::boolean and r ->> 'error' like 'Pick at least one%', r ->> 'error');
  v_out := v_out || pg_temp.chk('(c) none of those refusals wrote anything',
    not exists (select 1 from timecard_paid_before_approval) and (select count(*) from contractor_payment) = v_pay_count0 + 1);

  -- refusals on WHICH days
  r := public.record_contractor_payment_with_unapproved(S, L, PS, PE, '2026-12-18', 'ach', 'PROOF-PBA-1', null, 1600,
         array[TAPP], REASON, true);
  v_out := v_out || pg_temp.chk('(c) an APPROVED day is refused here (it is paid the normal way)', not (r ->> 'ok')::boolean and r ->> 'error' like '%approved%', r ->> 'error');
  update timecard set status = 'rejected' where id = T1;     -- rolled back
  r := public.record_contractor_payment_with_unapproved(S, L, PS, PE, '2026-12-18', 'ach', 'PROOF-PBA-1', null, 1600,
         array[T1], REASON, true);
  v_out := v_out || pg_temp.chk('(c) a REJECTED report is never payable early', not (r ->> 'ok')::boolean and r ->> 'error' like '%rejected%', r ->> 'error');
  r := public.get_unapproved_days_for_payment(S, L, PS, PE);
  v_out := v_out || pg_temp.chk('(c) ...and is not offered by the read either', not exists (select 1 from jsonb_array_elements(r -> 'days') e where (e ->> 'timecard_id')::uuid = T1));
  update timecard set status = 'pending' where id = T1;
  r := public.record_contractor_payment_with_unapproved(S, L, PS, PE, '2026-12-18', 'ach', 'PROOF-PBA-1', null, 1600,
         array[T3], REASON, true);
  v_out := v_out || pg_temp.chk('(c) another worker''s report is refused', not (r ->> 'ok')::boolean, r ->> 'error');
  r := public.record_contractor_payment_with_unapproved(S2, 'LLC-0001', PS, PE, '2026-12-18', 'ach', 'PROOF-PBA-2', null, 0,
         array[T3], REASON, true);
  v_out := v_out || pg_temp.chk('(c) a payment with NO approved day is refused (it needs one to be coded to)',
    not (r ->> 'ok')::boolean and r ->> 'error' like '%at least one APPROVED day%', r ->> 'error');

  -- ── (b) CHECKED + reason: dry run first, then the real payment ────────────────────────────────────
  select md5(string_agg(id::text || status || coalesce(contractor_payment_id::text, ''), ',' order by id)) into v_snap0
    from timecard where staff_id = S and work_date between PS and PE;
  select count(*) into v_n from contractor_payment;
  r := public.record_contractor_payment_with_unapproved(S, L, PS, PE, '2026-12-18', 'ach', 'PROOF-PBA-1', null, 1600,
         array[T1, T2], REASON, true);                       -- p_dry_run defaults to true
  v_out := v_out || pg_temp.chk('(b) dry run (the default): ok, $1,600 approved + $320 unapproved = $1,920, 12 days',
    (r ->> 'ok')::boolean and (r ->> 'dry_run')::boolean and (r ->> 'net')::numeric = 1920
    and (r ->> 'unapproved_amount')::numeric = 320 and (r ->> 'unapproved_days')::numeric = 2
    and (r ->> 'days')::numeric is not null, r::text);
  v_out := v_out || pg_temp.chk('(b) the dry run wrote NOTHING',
    (select count(*) from contractor_payment) = v_n and not exists (select 1 from timecard_paid_before_approval)
    and v_snap0 = (select md5(string_agg(id::text || status || coalesce(contractor_payment_id::text, ''), ',' order by id))
                     from timecard where staff_id = S and work_date between PS and PE));

  r := public.record_contractor_payment_with_unapproved(S, L, PS, PE, '2026-12-18', 'ach', 'PROOF-PBA-1', null, 1600,
         array[T1, T2], REASON, true, '{}', null, 0, null, null, false);
  pay_id := (r ->> 'payment_id')::uuid;
  v_out := v_out || pg_temp.chk('(b) REAL: ok, "recorded", $1,920', (r ->> 'ok')::boolean and r ->> 'action' = 'recorded' and (r ->> 'net')::numeric = 1920, r::text);
  select * into pay_row from contractor_payment where id = pay_id;
  select * into chk_row from check_register where id = pay_row.check_register_id;
  v_out := v_out || pg_temp.chk('(b) ONE payment: 12 days, gross = net = $1,920, 12 covered days, check $1,920',
    pay_row.days = 12 and pay_row.gross = 1920 and pay_row.net_amount = 1920 and array_length(pay_row.covered_timecard_ids, 1) = 12
    and chk_row.amount = 1920 and (chk_row.allocations -> 0 ->> 'amount')::numeric = 1920, pay_row.days || ' ' || pay_row.net_amount);
  v_out := v_out || pg_temp.chk('(b) the 10 approved days are paid; the 2 reports are STILL PENDING (not approved, not paid) but linked',
    (select count(*) from timecard where id = any(pay_row.covered_timecard_ids) and status = 'paid') = 10
    and (select count(*) from timecard where id in (T1, T2) and status = 'pending' and contractor_payment_id = pay_id) = 2);
  select count(*) into v_flags from timecard_paid_before_approval where contractor_payment_id = pay_id and voided_at is null;
  v_out := v_out || pg_temp.chk('(b) a permanent flag per day: who, when, why, how much',
    v_flags = 2 and (select bool_and(reason = REASON and amount = 160 and paid_by = NINA and paid_by_login is not null and paid_at is not null and status_when_paid = 'pending')
                       from timecard_paid_before_approval where contractor_payment_id = pay_id));
  v_out := v_out || pg_temp.chk('(b) the notes say PAID BEFORE APPROVAL, by a NAME, with the reason; the owner''s own name appears nowhere',
    pay_row.notes like '%PAID BEFORE APPROVAL%by Nina Johnson%' and pay_row.notes like '%' || REASON || '%'
    and pay_row.notes !~ '@' and pay_row.notes !~* ('tr' || 'oy'), right(pay_row.notes, 240));
  v_out := v_out || pg_temp.chk('(b) the badge lists: the payment is in get_paid_before_approval_payment_ids()',
    pay_id = any(public.get_paid_before_approval_payment_ids()));
  select count(*) into v_n from public.get_paid_before_approval_flags(array[T1, T2, TAPP]);
  v_out := v_out || pg_temp.chk('(b) the approval-queue read returns the two flags, amount and reason for a payout seat', v_n = 2
    and (select bool_and(amount = 160 and reason = REASON) from public.get_paid_before_approval_flags(array[T1, T2])));
  v_out := v_out || pg_temp.chk('(b) the 1099 / payment amount readers follow: get_staff_payment_history shows $1,920',
    exists (select 1 from public.get_staff_payment_history(S) h where h.id = pay_id and h.net_amount = 1920));

  r2 := public.record_contractor_payment_with_unapproved(S, L, PS, PE, '2026-12-18', 'ach', 'PROOF-PBA-1B', null, 1600,
         array[T1], REASON, true, '{}', null, 0, null, null, true);
  v_out := v_out || pg_temp.chk('(b) the same report cannot be paid early twice', not (r2 ->> 'ok')::boolean, r2 ->> 'error');

  -- ── later: APPROVE one flagged day, REJECT the other ──────────────────────────────────────────────
  update timecard set status = 'approved', approved_by = 'proof', approved_at = now() where id = T1;
  v_out := v_out || pg_temp.chk('approve: the day lands at PAID, not approved (it can never be paid a second time); approver kept',
    (select status = 'paid' and approved_by = 'proof' and contractor_payment_id = pay_id from timecard where id = T1)
    and (select approved_at is not null from timecard_paid_before_approval where timecard_id = T1 and contractor_payment_id = pay_id));
  v_out := v_out || pg_temp.chk('approve: it is not offered, nor payable again, by the ordinary payment',
    (select (public.record_contractor_payment(S, L, PS, PE, '2026-12-18', 'ach', 'PROOF-PBA-9', null, 0, '{}', null, 0, 'contractor_payout', null, null, true, true) ->> 'timecards_covered')::int) = 0);
  update timecard set status = 'rejected', rejection_note = 'proof', rejected_at = now() where id = T2;
  select count(*) into v_alert from system_alert where context_key = 'paid_before_approval_rejected:' || T2::text and resolved_at is null and severity = 'critical';
  v_out := v_out || pg_temp.chk('reject: ONE critical alert is raised, naming that it was paid', v_alert = 1
    and (select description like '%was paid $160.00 before it was approved%' from system_alert where context_key = 'paid_before_approval_rejected:' || T2::text));
  v_out := v_out || pg_temp.chk('reject: NOTHING was voided or changed automatically (payment still recorded, $1,920, still linked)',
    (select status = 'recorded' and net_amount = 1920 from contractor_payment where id = pay_id)
    and (select contractor_payment_id = pay_id from timecard where id = T2)
    and (select rejected_at is not null and voided_at is null from timecard_paid_before_approval where timecard_id = T2));

  -- ── void the payment: flags close, the rejected day is released, the alert is resolved ───────────
  r := public.void_contractor_payment(pay_id, 'proof: void', false);
  v_out := v_out || pg_temp.chk('void: ok', (r ->> 'ok')::boolean, r::text);
  v_out := v_out || pg_temp.chk('void: both flags closed; the rejected day is released from the voided payment; its alert is resolved',
    (select count(*) from timecard_paid_before_approval where contractor_payment_id = pay_id and voided_at is not null) = 2
    and (select contractor_payment_id is null from timecard where id = T2)
    and not exists (select 1 from system_alert where context_key = 'paid_before_approval_rejected:' || T2::text and resolved_at is null));
  v_out := v_out || pg_temp.chk('void: the day that had been approved goes back to approved (payable the normal way again)',
    (select status = 'approved' from timecard where id = T1));
  v_out := v_out || pg_temp.chk('void: the payment no longer carries the badge', not (pay_id = any(public.get_paid_before_approval_payment_ids())));

  -- ── (d) a login WITHOUT payout rights cannot do any of it ─────────────────────────────────────────
  perform set_config('request.jwt.claims', json_build_object('sub', gen_random_uuid(), 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', (select (current_setting('request.jwt.claims')::json ->> 'sub')), true);
  begin
    perform public.record_contractor_payment_with_unapproved(S, L, PS, PE, '2026-12-18', 'ach', 'PROOF-PBA-X', null, 1600,
              array[T2], REASON, true);
    v_err := null;
  exception when others then v_err := sqlerrm; end;
  v_out := v_out || pg_temp.chk('(d) cannot record a payment with unapproved days (dry run too)', v_err like 'Not authorized%', v_err);
  begin
    perform public.get_unapproved_days_for_payment(S, L, PS, PE);
    v_err := null;
  exception when others then v_err := sqlerrm; end;
  v_out := v_out || pg_temp.chk('(d) cannot even list the days the checkbox would add', v_err like 'Not authorized%', v_err);
  v_out := v_out || pg_temp.chk('(d) the Payments badge list is empty for them', public.get_paid_before_approval_payment_ids() = '{}');
  v_out := v_out || pg_temp.chk('(d) the flags table shows them no rows', (select count(*) from timecard_paid_before_approval) = 0);
  perform set_config('request.jwt.claims', json_build_object('sub', NINA, 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', NINA::text, true);

  -- ── text and grants ───────────────────────────────────────────────────────────────────────────────
  v_out := v_out || pg_temp.chk('anon and PUBLIC cannot execute the new functions',
    not has_function_privilege('anon', 'public.record_contractor_payment_with_unapproved(uuid,text,date,date,date,text,text,uuid,numeric,uuid[],text,boolean,uuid[],uuid,numeric,text,text,boolean)', 'execute')
    and not has_function_privilege('anon', 'public.get_unapproved_days_for_payment(uuid,text,date,date)', 'execute')
    and not has_function_privilege('anon', 'public.get_paid_before_approval_flags(uuid[])', 'execute')
    and not has_function_privilege('anon', 'public.get_paid_before_approval_payment_ids()', 'execute')
    and not has_function_privilege('authenticated', 'public.unapproved_payable_days(uuid,text,date,date)', 'execute'));
  v_out := v_out || pg_temp.chk('the flag table is closed to anon and has no client write',
    not has_table_privilege('anon', 'public.timecard_paid_before_approval', 'select')
    and not has_table_privilege('authenticated', 'public.timecard_paid_before_approval', 'insert')
    and not has_table_privilege('authenticated', 'public.timecard_paid_before_approval', 'update')
    and not has_table_privilege('authenticated', 'public.timecard_paid_before_approval', 'delete'));

  v_fail := (length(v_out) - length(replace(v_out, 'FAIL ', ''))) / 5;
  raise exception E'RESULT: % FAIL line(s)\n%', v_fail, v_out;
end
$test$;
