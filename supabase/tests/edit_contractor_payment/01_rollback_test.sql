-- Proof for 20261125001000_edit_contractor_payment.sql. ALWAYS ROLLED BACK.
--
-- HOW TO RUN ON LIVE: paste the migration's full text, then THIS file, into ONE
-- execute_sql call (one implicit transaction). The DO block ends in
-- RAISE EXCEPTION, so the two new functions and every edit it makes are rolled
-- back; the report comes back as the error text: RESULT line, then each check.
-- Afterwards confirm nothing persisted:
--   select to_regprocedure('public.edit_contractor_payment(uuid,text,text,date,uuid,text,boolean)');  -- null
--   select method, reference from contractor_payment
--    where id in ('624a2d15-d330-41de-8a07-5c6b3fd9c2c0','e94d81bf-b386-4d62-a7a0-14642594fc9b');    -- still ach / WF-111626-S, WF-111626-LL
--
-- It runs the REAL fix on the two real rows it exists for (Tevita Wainiqolo,
-- 10/31-11/13: $320 Sacramento Senior Living, $640 Loving Legacy), as the
-- Executive Director seat, and then proves what did NOT move: amount, vendor,
-- status, the days the payments settled, the 1099 total. Nothing here is a
-- fixture; everything is undone by the final RAISE.

create or replace function pg_temp.chk(p_name text, p_ok boolean, p_detail text default '')
returns text language sql as $$
  select case when p_ok then 'PASS ' else 'FAIL ' end || p_name
         || case when coalesce(p_detail, '') = '' then '' else '  [' || left(p_detail, 220) || ']' end || E'\n'
$$;

do $test$
declare
  A    constant uuid := '624a2d15-d330-41de-8a07-5c6b3fd9c2c0';  -- $320  LLC-0010 Sacramento Senior Living  WF-111626-S
  B    constant uuid := 'e94d81bf-b386-4d62-a7a0-14642594fc9b';  -- $640  LLC-0009 Loving Legacy             WF-111626-LL
  C    constant uuid := 'c0ec9b31-2d20-4e1e-9de5-4e15787befdf';  -- $320  LLC-0010, the 11/03 payout (same bank as A)
  E    constant uuid := 'c42b9a3a-68a8-4a55-b408-a7359a9e7e4b';  -- $480  LLC-0009, the ACH the enrolment was inferred from
  NINA constant uuid := '7c46209b-2489-4f63-a2eb-8dacb8e0f1a0';  -- Executive Director seat
  v_vendor constant uuid := '393aaf72-1809-47ad-82b6-f10c084b681d';
  v_out text := '';
  v_fail int := 0;
  r jsonb; r2 jsonb;
  pa contractor_payment%rowtype; pb contractor_payment%rowtype;
  ca check_register%rowtype;     cb check_register%rowtype;
  v_tc_before text; v_tc_after text;
  v_tot_before numeric; v_tot_after numeric;
  v_other_before text; v_other_after text;
  v_enroll_notes text; v_enroll_status text;
  v_bank_other uuid; v_bf uuid; v_void uuid;
  v_err text;
  procedure_ok boolean;

begin
  perform set_config('request.jwt.claims', json_build_object('sub', NINA, 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', NINA::text, true);

  v_out := v_out || pg_temp.chk('Executive Director seat passes can_run_payout()', public.can_run_payout());

  -- ── BEFORE: what must not move ──────────────────────────────────────────────
  select md5(coalesce(string_agg(t.id::text || ':' || t.status, ',' order by t.id), '')) into v_tc_before
    from timecard t where t.id = any (select unnest(covered_timecard_ids) from contractor_payment where id in (A, B));
  select coalesce(sum(net_amount), 0) into v_tot_before from contractor_payment
   where vendor_id = v_vendor and taxable_1099 and status <> 'voided' and extract(year from pay_date) = 2026;
  select md5(coalesce(string_agg(id::text || net_amount::text || coalesce(reference,'') || method || pay_date::text, ',' order by id), ''))
    into v_other_before from contractor_payment where id not in (A, B, C, E);
  v_out := v_out || pg_temp.chk('before: A is the $320 ACH WF-111626-S', (select net_amount = 320 and method = 'ach' and reference = 'WF-111626-S' from contractor_payment where id = A));
  v_out := v_out || pg_temp.chk('before: B is the $640 ACH WF-111626-LL', (select net_amount = 640 and method = 'ach' and reference = 'WF-111626-LL' from contractor_payment where id = B));

  -- ── context read ────────────────────────────────────────────────────────────
  r := public.get_contractor_payment_edit_context(A);
  v_out := v_out || pg_temp.chk('context: A is editable', (r->>'ok')::boolean and (r->>'editable')::boolean, r::text);

  -- ── dry run writes nothing ──────────────────────────────────────────────────
  r := public.edit_contractor_payment(A, 'check', '1410', date '2026-11-24', null, 'ZZ test: paid by check', true);
  v_out := v_out || pg_temp.chk('dry run: ok and flagged dry_run', (r->>'ok')::boolean and (r->>'dry_run')::boolean, r::text);
  select * into pa from contractor_payment where id = A;
  select * into ca from check_register where id = pa.check_register_id;
  v_out := v_out || pg_temp.chk('dry run: payment unchanged', pa.method = 'ach' and pa.reference = 'WF-111626-S' and pa.pay_date = date '2026-11-16');
  v_out := v_out || pg_temp.chk('dry run: check register unchanged', ca.check_number = 'WF-111626-S' and ca.method = 'ach' and ca.check_date = date '2026-11-16');

  -- ── the real fix, on both rows ──────────────────────────────────────────────
  r  := public.edit_contractor_payment(A, 'check', '1410', date '2026-11-24', null, 'ZZ test: paid by live check 1410, no ACH went out', false);
  r2 := public.edit_contractor_payment(B, 'check', '1221', date '2026-11-24', null, 'ZZ test: paid by live check 1221, no ACH went out', false);
  v_out := v_out || pg_temp.chk('edit A ok', (r->>'ok')::boolean and not (r->>'dry_run')::boolean, r::text);
  v_out := v_out || pg_temp.chk('edit B ok', (r2->>'ok')::boolean and not (r2->>'dry_run')::boolean, r2::text);

  select * into pa from contractor_payment where id = A;  select * into ca from check_register where id = pa.check_register_id;
  select * into pb from contractor_payment where id = B;  select * into cb from check_register where id = pb.check_register_id;

  v_out := v_out || pg_temp.chk('A payment: check 1410 on 11/24/2026', pa.method = 'check' and pa.reference = '1410' and pa.pay_date = date '2026-11-24');
  v_out := v_out || pg_temp.chk('B payment: check 1221 on 11/24/2026', pb.method = 'check' and pb.reference = '1221' and pb.pay_date = date '2026-11-24');
  v_out := v_out || pg_temp.chk('A register: number 1410, live_check, outstanding, $320, 11/24',
                                ca.check_number = '1410' and ca.method = 'live_check' and ca.status = 'outstanding' and ca.amount = 320 and ca.check_date = date '2026-11-24');
  v_out := v_out || pg_temp.chk('B register: number 1221, live_check, outstanding, $640, 11/24',
                                cb.check_number = '1221' and cb.method = 'live_check' and cb.status = 'outstanding' and cb.amount = 640 and cb.check_date = date '2026-11-24');
  v_out := v_out || pg_temp.chk('A/B amounts, status, vendor, company, source untouched',
                                pa.net_amount = 320 and pb.net_amount = 640 and pa.status = 'recorded' and pb.status = 'recorded'
                                and pa.vendor_id = v_vendor and pb.vendor_id = v_vendor and pa.llc_id = 'LLC-0010' and pb.llc_id = 'LLC-0009'
                                and pa.source = 'payments_ui' and pa.taxable_1099 and pb.taxable_1099);
  v_out := v_out || pg_temp.chk('A/B register vendor, company, bank, memo untouched',
                                ca.vendor_id = v_vendor and cb.vendor_id = v_vendor and ca.llc_id = 'LLC-0010' and cb.llc_id = 'LLC-0009'
                                and ca.bank_account_id = pa.bank_account_id and cb.bank_account_id = pb.bank_account_id
                                and ca.memo like '%caregiver payout 10/31/2026%');
  v_out := v_out || pg_temp.chk('notes: stamped with date, actor, old to new, reason',
                                pa.notes like '%EDITED 11/24/2026 by %ACH WF-111626-S -> Check 1410%Reason: ZZ test%', pa.notes);
  v_out := v_out || pg_temp.chk('notes: the owner''s name is never written', pa.notes not ilike '%troy%' and pb.notes not ilike '%troy%', pa.notes);

  select md5(coalesce(string_agg(t.id::text || ':' || t.status, ',' order by t.id), '')) into v_tc_after
    from timecard t where t.id = any (select unnest(covered_timecard_ids) from contractor_payment where id in (A, B));
  select coalesce(sum(net_amount), 0) into v_tot_after from contractor_payment
   where vendor_id = v_vendor and taxable_1099 and status <> 'voided' and extract(year from pay_date) = 2026;
  select md5(coalesce(string_agg(id::text || net_amount::text || coalesce(reference,'') || method || pay_date::text, ',' order by id), ''))
    into v_other_after from contractor_payment where id not in (A, B, C, E);
  v_out := v_out || pg_temp.chk('the days A and B settled are still paid, untouched', v_tc_before = v_tc_after);
  v_out := v_out || pg_temp.chk('2026 1099 total for the vendor did not move', v_tot_before = v_tot_after, v_tot_before::text || ' -> ' || v_tot_after::text);
  v_out := v_out || pg_temp.chk('no OTHER payment changed anywhere', v_other_before = v_other_after);

  -- ── refusals ────────────────────────────────────────────────────────────────
  r := public.edit_contractor_payment(A, 'check', '1411', date '2026-11-24', null, '   ', true);
  v_out := v_out || pg_temp.chk('refuses a blank reason', not (r->>'ok')::boolean, r::text);

  r := public.edit_contractor_payment(A, 'check', '', date '2026-11-24', null, 'ZZ', true);
  v_out := v_out || pg_temp.chk('refuses a check with no number', not (r->>'ok')::boolean, r::text);

  r := public.edit_contractor_payment(A, 'check', '1410', date '2026-11-24', null, 'ZZ again', true);
  v_out := v_out || pg_temp.chk('refuses "nothing to change"', not (r->>'ok')::boolean and (r->>'error') like 'Nothing to change%', r::text);

  r := public.edit_contractor_payment(C, 'check', '1410', date '2026-11-24', null, 'ZZ dup', true);
  v_out := v_out || pg_temp.chk('refuses a check number already live on that bank account', not (r->>'ok')::boolean and (r->>'error') like '%already recorded%', r::text);

  select id into v_bank_other from bank_account where llc_id = 'LLC-0009' and active limit 1;
  r := public.edit_contractor_payment(C, 'check', '5555', date '2026-11-24', v_bank_other, 'ZZ wrong bank', true);
  v_out := v_out || pg_temp.chk('refuses another company''s bank account', not (r->>'ok')::boolean and (r->>'error') like '%does not belong%', r::text);

  r := public.edit_contractor_payment(C, 'check', '5556', date '2027-01-02', null, 'ZZ year', true);
  v_out := v_out || pg_temp.chk('refuses a date in another calendar year (1099 year)', not (r->>'ok')::boolean and (r->>'error') like '%different year%', r::text);
  r := public.edit_contractor_payment(C, 'wire', '5555', date '2026-11-24', null, 'ZZ', true);
  v_out := v_out || pg_temp.chk('refuses an unknown method', not (r->>'ok')::boolean, r::text);

  select id into v_bf from contractor_payment where source = 'disbursement_backfill' and status = 'recorded' limit 1;
  r := public.edit_contractor_payment(v_bf, 'check', '9999', date '2026-11-24', null, 'ZZ', true);
  v_out := v_out || pg_temp.chk('refuses a bank-backfill row', not (r->>'ok')::boolean and (r->>'error') like '%bank records%', r::text);

  select id into v_void from contractor_payment where source = 'payments_ui' and status = 'voided' limit 1;
  r := public.edit_contractor_payment(v_void, 'check', '9999', date '2026-11-24', null, 'ZZ', true);
  v_out := v_out || pg_temp.chk('refuses a voided payment', not (r->>'ok')::boolean and (r->>'error') like '%voided%', r::text);

  r := public.get_contractor_payment_edit_context(v_bf);
  v_out := v_out || pg_temp.chk('context says a backfill row is not editable, with the reason',
                                (r->>'ok')::boolean and not (r->>'editable')::boolean and (r->>'blocked_reason') is not null, r::text);

  -- A cleared register row cannot be edited (the money moved under the old method).
  update check_register set status = 'cleared' where id = ca.id;
  r := public.edit_contractor_payment(A, 'check', '1412', date '2026-11-24', null, 'ZZ cleared', true);
  v_out := v_out || pg_temp.chk('refuses a payment whose check has cleared', not (r->>'ok')::boolean and (r->>'error') like '%cleared%', r::text);
  update check_register set status = 'outstanding' where id = ca.id;

  -- ── enrolment note: the ACH payment E is what the enrolment was inferred from ─
  r := public.edit_contractor_payment(E, 'check', '9990001', date '2026-10-23', null, 'ZZ enrolment', true);
  select enr.notes, enr.status into v_enroll_notes, v_enroll_status from staff_llc_ach_enrollment enr
   where position('[ach-inferred payment=' || E::text || ' ' in coalesce(enr.notes,'')) > 0 limit 1;
  v_out := v_out || pg_temp.chk('enrolment marker exists for E (info)', true, coalesce(v_enroll_status,'none') || ' / ' || left(r::text, 160));
  v_out := v_out || pg_temp.chk('dry run writes NO enrolment note', coalesce(v_enroll_notes,'') not like '%REVIEW%', v_enroll_notes);
  r := public.edit_contractor_payment(E, 'check', '9990001', date '2026-10-23', null, 'ZZ enrolment', false);
  select enr.notes, enr.status into v_enroll_notes, v_enroll_status from staff_llc_ach_enrollment enr
   where position('[ach-inferred payment=' || E::text || ' ' in coalesce(enr.notes,'')) > 0 limit 1;
  v_out := v_out || pg_temp.chk('real run adds a review note, status unchanged', v_enroll_notes like '%REVIEW %changed from ACH to Check 9990001%', coalesce(v_enroll_status,'') || ' | ' || coalesce(v_enroll_notes,''));

  -- ── who may call it ─────────────────────────────────────────────────────────
  v_out := v_out || pg_temp.chk('anon cannot execute edit_contractor_payment',
                                not has_function_privilege('anon', 'public.edit_contractor_payment(uuid,text,text,date,uuid,text,boolean)', 'execute'));
  v_out := v_out || pg_temp.chk('anon cannot execute the context read',
                                not has_function_privilege('anon', 'public.get_contractor_payment_edit_context(uuid)', 'execute'));
  v_out := v_out || pg_temp.chk('signed-in users can execute both',
                                has_function_privilege('authenticated', 'public.edit_contractor_payment(uuid,text,text,date,uuid,text,boolean)', 'execute')
                                and has_function_privilege('authenticated', 'public.get_contractor_payment_edit_context(uuid)', 'execute'));
  v_out := v_out || pg_temp.chk('the internal block helper is not callable by signed-in users',
                                not has_function_privilege('authenticated', 'public.contractor_payment_edit_block(uuid)', 'execute'));

  perform set_config('request.jwt.claims', json_build_object('sub', gen_random_uuid(), 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', gen_random_uuid()::text, true);
  begin
    perform public.edit_contractor_payment(C, 'check', '5555', date '2026-11-24', null, 'ZZ unauthorized', true);
    v_out := v_out || pg_temp.chk('a seat without payout access is refused (edit)', false, 'no exception raised');
  exception when others then
    v_err := sqlerrm;
    v_out := v_out || pg_temp.chk('a seat without payout access is refused (edit)', v_err like 'Not authorized%', v_err);
  end;
  begin
    perform public.get_contractor_payment_edit_context(C);
    v_out := v_out || pg_temp.chk('a seat without payout access is refused (context)', false, 'no exception raised');
  exception when others then
    v_err := sqlerrm;
    v_out := v_out || pg_temp.chk('a seat without payout access is refused (context)', v_err like 'Not authorized%', v_err);
  end;

  v_fail := (length(v_out) - length(replace(v_out, 'FAIL ', ''))) / 5;
  raise exception E'RESULT: % failed check(s)\n%', v_fail, v_out;
end
$test$;
