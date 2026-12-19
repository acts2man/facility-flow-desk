-- Proof for 20261214171500_correct_contractor_payment_amount.sql. ALWAYS ROLLED BACK.
--
-- HOW TO RUN ON LIVE: paste the migration's full text, then THIS file, into ONE
-- execute_sql call (one implicit transaction): `bash assemble.sh` prints exactly that.
-- The DO block ends in RAISE EXCEPTION, so the four new functions and every
-- correction it makes are rolled back; the report comes back as the error text:
-- a RESULT line, then each check, then the dry-run output for every payment.
-- Afterwards confirm nothing persisted:
--   select to_regprocedure('public.correct_contractor_payment_amount(uuid,uuid[],uuid[],text,boolean)');  -- null
--   select id, days, gross, net_amount from contractor_payment
--    where id in ('2b4245c3-2d38-42cc-9d9d-4ca1a7d8d9a0','8bc652d9-b38d-4ce6-a854-6e50e1ebd421',
--                 'c4b8952b-ce53-4cd3-96d1-c8b2928e7026');   -- still 11 / 2090, 13 / 2340, 13 / 2080
--
-- It uses the three real Abounding Peace payments this feature exists for (pay period
-- 11/28-12/11, one approved unpaid 12/11 day each). The dry run is checked first and
-- must change nothing; then the REAL correction runs (inside this rolled-back
-- transaction) so the proof can show every table it touches agrees.

create or replace function pg_temp.chk(p_name text, p_ok boolean, p_detail text default '')
returns text language sql as $$
  select case when p_ok then 'PASS ' else 'FAIL ' end || p_name
         || case when coalesce(p_detail, '') = '' then '' else '  [' || left(p_detail, 260) || ']' end || E'\n'
$$;

-- A fingerprint of everything a correction may touch, for the three workers.
create or replace function pg_temp.snap() returns text language sql as $$
  select md5(
    coalesce((select string_agg(cp.id::text || ':' || cp.days::text || ':' || cp.gross::text || ':' || cp.adjustments_total::text
                  || ':' || cp.net_amount::text || ':' || coalesce(array_to_string(cp.covered_timecard_ids, ','), '') || ':' || coalesce(cp.notes, ''), '|' order by cp.id)
                from contractor_payment cp
               where cp.id in ('2b4245c3-2d38-42cc-9d9d-4ca1a7d8d9a0','8bc652d9-b38d-4ce6-a854-6e50e1ebd421','c4b8952b-ce53-4cd3-96d1-c8b2928e7026')), '')
    || coalesce((select string_agg(cr.id::text || ':' || cr.amount::text || ':' || coalesce(cr.allocations::text, ''), '|' order by cr.id)
                   from check_register cr
                  where cr.id in ('bd417dce-e689-4075-957b-71c779a296f3','17143f18-3a43-45ea-bdaa-6a1e2af05e10','d8a2fbf1-a267-4dad-9c6f-bcfedeffbb7b')), '')
    || coalesce((select string_agg(t.id::text || ':' || t.status || ':' || coalesce(t.contractor_payment_id::text, ''), '|' order by t.id)
                   from timecard t
                  where t.staff_id in ('dbd6f694-61c1-4e96-a8f7-77ead3e1da0e','9551b24d-2049-4183-9e54-69e2eede6577','9f8f9f2c-555d-410f-b692-d3b4274da0da')
                    and t.work_date between '2026-11-28' and '2026-12-14'), ''))
$$;

do $test$
declare
  PA   constant uuid := '2b4245c3-2d38-42cc-9d9d-4ca1a7d8d9a0';  -- Shanice Downer      11 days $2,090 -> 12 days $2,280
  PB   constant uuid := '8bc652d9-b38d-4ce6-a854-6e50e1ebd421';  -- Ratu Peceli B.      13 days $2,340 -> 14 days $2,520
  PC   constant uuid := 'c4b8952b-ce53-4cd3-96d1-c8b2928e7026';  -- Eparama U. S. M.    13 days $2,080 -> 14 days $2,240
  CA   constant uuid := 'bd417dce-e689-4075-957b-71c779a296f3';
  CB   constant uuid := '17143f18-3a43-45ea-bdaa-6a1e2af05e10';
  CC   constant uuid := 'd8a2fbf1-a267-4dad-9c6f-bcfedeffbb7b';
  TA   constant uuid := '5832dc66-cd84-48a0-928e-d9aac2e2be0c';  -- Shanice 12/11
  TB   constant uuid := '45e048d1-7626-4aeb-8e4c-724fdc994075';  -- Ratu 12/11
  TC   constant uuid := 'e9eb822d-70b0-4742-af62-28d63680c145';  -- Eparama 12/11
  TA2  constant uuid := '8cffad51-6594-4478-9399-97772a77647a';  -- Shanice 12/12, pending, outside the period
  SA   constant uuid := 'dbd6f694-61c1-4e96-a8f7-77ead3e1da0e';
  NINA constant uuid := '7c46209b-2489-4f63-a2eb-8dacb8e0f1a0';  -- Executive Director seat
  v_out   text := '';
  v_dry   text := '';
  v_fail  int := 0;
  v_snap0 text; v_snap1 text; v_other0 text; v_other1 text;
  v_tot0  numeric; v_tot1 numeric; v_pay_count0 int; v_pay_count1 int; v_paid0 int; v_paid1 int;
  r jsonb; rA jsonb; rB jsonb; rC jsonb; rctx jsonb;
  rpa contractor_payment%rowtype; rpb contractor_payment%rowtype; rpc contractor_payment%rowtype;
  rca check_register%rowtype;     rcb check_register%rowtype;     rcc check_register%rowtype;
  v_err text; v_adj_bonus uuid; v_adj_ded uuid;
  v_cleared uuid; v_voided uuid;
  v_ok boolean;
begin
  perform set_config('request.jwt.claims', json_build_object('sub', NINA, 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', NINA::text, true);

  v_out := v_out || pg_temp.chk('Executive Director seat passes can_run_payout()', public.can_run_payout());

  -- ── BEFORE ─────────────────────────────────────────────────────────────────
  select * into rpa from contractor_payment where id = PA;
  select * into rpb from contractor_payment where id = PB;
  select * into rpc from contractor_payment where id = PC;
  v_out := v_out || pg_temp.chk('before: Shanice is 11 days $2,090', rpa.days = 11 and rpa.net_amount = 2090 and rpa.gross = 2090);
  v_out := v_out || pg_temp.chk('before: Ratu is 13 days $2,340',    rpb.days = 13 and rpb.net_amount = 2340 and rpb.gross = 2340);
  v_out := v_out || pg_temp.chk('before: Eparama is 13 days $2,080', rpc.days = 13 and rpc.net_amount = 2080 and rpc.gross = 2080);
  v_snap0 := pg_temp.snap();
  select md5(coalesce(string_agg(id::text || net_amount::text || coalesce(reference,'') || method || pay_date::text || status, ',' order by id), ''))
    into v_other0 from contractor_payment where id not in (PA, PB, PC);
  select count(*) into v_pay_count0 from contractor_payment;
  select count(*) into v_paid0 from timecard where status = 'paid';
  select coalesce(sum(net_amount), 0) into v_tot0 from contractor_payment
   where staff_id in (rpa.staff_id, rpb.staff_id, rpc.staff_id) and taxable_1099 and status <> 'voided' and extract(year from pay_date) = 2026;

  -- ── The read: what could be added ──────────────────────────────────────────
  rctx := public.get_contractor_payment_correction_context(PA);
  v_out := v_out || pg_temp.chk('context: Shanice is correctable', (rctx ->> 'correctable')::boolean, rctx ->> 'blocked_reason');
  v_out := v_out || pg_temp.chk('context: exactly her one 12/11 day is offered, $190, nothing else',
    jsonb_array_length(rctx -> 'timecards') = 1
    and (rctx -> 'timecards' -> 0 ->> 'id')::uuid = TA
    and (rctx -> 'timecards' -> 0 ->> 'amount')::numeric = 190
    and (rctx -> 'timecards' -> 0 ->> 'work_date') = '2026-12-11', (rctx -> 'timecards')::text);
  v_out := v_out || pg_temp.chk('context: the 12/12 report (not approved, outside the period) is NOT offered',
    not exists (select 1 from jsonb_array_elements(rctx -> 'timecards') e where (e ->> 'id')::uuid = TA2));
  v_out := v_out || pg_temp.chk('context names the company, not a code', (rctx ->> 'llc_name') is not null and (rctx ->> 'llc_name') !~ '^LLC-', rctx ->> 'llc_name');

  -- ── DRY RUN, each of the three (default is a dry run) ──────────────────────
  rA := public.correct_contractor_payment_amount(PA, array[TA], null, 'Time report approved after the payment was recorded; bank ACH includes 12/11');
  rB := public.correct_contractor_payment_amount(PB, array[TB], null, 'Time report approved after the payment was recorded; bank ACH includes 12/11');
  rC := public.correct_contractor_payment_amount(PC, array[TC], null, 'Time report approved after the payment was recorded; bank ACH includes 12/11');
  v_dry := E'DRY RUN A: ' || rA::text || E'\nDRY RUN B: ' || rB::text || E'\nDRY RUN C: ' || rC::text || E'\n';

  v_out := v_out || pg_temp.chk('dry run A: ok + dry_run + "would correct"', (rA ->> 'ok')::boolean and (rA ->> 'dry_run')::boolean and rA ->> 'action' = 'would correct', rA ->> 'error');
  v_out := v_out || pg_temp.chk('dry run A: Shanice $2,090 -> $2,280, 11 -> 12 days',
    (rA -> 'before' ->> 'net_amount')::numeric = 2090 and (rA -> 'after' ->> 'net_amount')::numeric = 2280
    and (rA -> 'before' ->> 'days')::numeric = 11 and (rA -> 'after' ->> 'days')::numeric = 12, rA ->> 'summary');
  v_out := v_out || pg_temp.chk('dry run B: Ratu $2,340 -> $2,520, 13 -> 14 days',
    (rB -> 'before' ->> 'net_amount')::numeric = 2340 and (rB -> 'after' ->> 'net_amount')::numeric = 2520
    and (rB -> 'before' ->> 'days')::numeric = 13 and (rB -> 'after' ->> 'days')::numeric = 14, rB ->> 'summary');
  v_out := v_out || pg_temp.chk('dry run C: Eparama $2,080 -> $2,240, 13 -> 14 days',
    (rC -> 'before' ->> 'net_amount')::numeric = 2080 and (rC -> 'after' ->> 'net_amount')::numeric = 2240
    and (rC -> 'before' ->> 'days')::numeric = 13 and (rC -> 'after' ->> 'days')::numeric = 14, rC ->> 'summary');
  v_out := v_out || pg_temp.chk('dry runs: one 12/11 day linked each, no adjustments',
    jsonb_array_length(rA -> 'added_timecards') = 1 and (rA -> 'added_timecards' -> 0 ->> 'id')::uuid = TA
    and jsonb_array_length(rB -> 'added_timecards') = 1 and (rB -> 'added_timecards' -> 0 ->> 'id')::uuid = TB
    and jsonb_array_length(rC -> 'added_timecards') = 1 and (rC -> 'added_timecards' -> 0 ->> 'id')::uuid = TC
    and (rA ->> 'added_adjustments')::numeric = 0 and (rB ->> 'added_adjustments')::numeric = 0 and (rC ->> 'added_adjustments')::numeric = 0);
  v_out := v_out || pg_temp.chk('dry runs: summary reads in plain words', rA ->> 'summary' = 'Shanice Downer: 11 days $2,090.00 -> 12 days $2,280.00, adds 12/11', rA ->> 'summary');
  v_out := v_out || pg_temp.chk('dry runs: company named, not coded', (rA ->> 'llc_name') !~ '^LLC-', rA ->> 'llc_name');
  v_out := v_out || pg_temp.chk('dry runs wrote NOTHING (payments, checks, timecards unchanged)', pg_temp.snap() = v_snap0);

  -- ── REAL correction, all three (undone by the final RAISE) ─────────────────
  r := public.correct_contractor_payment_amount(PA, array[TA], null, 'Time report approved after the payment was recorded; bank ACH includes 12/11', false);
  v_out := v_out || pg_temp.chk('real A: ok, "corrected"', (r ->> 'ok')::boolean and r ->> 'action' = 'corrected', r ->> 'error');
  r := public.correct_contractor_payment_amount(PB, array[TB], null, 'Time report approved after the payment was recorded; bank ACH includes 12/11', false);
  v_out := v_out || pg_temp.chk('real B: ok, "corrected"', (r ->> 'ok')::boolean and r ->> 'action' = 'corrected', r ->> 'error');
  r := public.correct_contractor_payment_amount(PC, array[TC], null, 'Time report approved after the payment was recorded; bank ACH includes 12/11', false);
  v_out := v_out || pg_temp.chk('real C: ok, "corrected"', (r ->> 'ok')::boolean and r ->> 'action' = 'corrected', r ->> 'error');

  select * into rpa from contractor_payment where id = PA;
  select * into rpb from contractor_payment where id = PB;
  select * into rpc from contractor_payment where id = PC;
  select * into rca from check_register where id = CA;
  select * into rcb from check_register where id = CB;
  select * into rcc from check_register where id = CC;

  v_out := v_out || pg_temp.chk('after: Shanice 12 days, gross = net = $2,280, rate $190', rpa.days = 12 and rpa.gross = 2280 and rpa.net_amount = 2280 and rpa.rate = 190, rpa.days || ' ' || rpa.net_amount);
  v_out := v_out || pg_temp.chk('after: Ratu 14 days, gross = net = $2,520, rate $180',    rpb.days = 14 and rpb.gross = 2520 and rpb.net_amount = 2520 and rpb.rate = 180, rpb.days || ' ' || rpb.net_amount);
  v_out := v_out || pg_temp.chk('after: Eparama 14 days, gross = net = $2,240, rate $160', rpc.days = 14 and rpc.gross = 2240 and rpc.net_amount = 2240 and rpc.rate = 160, rpc.days || ' ' || rpc.net_amount);
  v_out := v_out || pg_temp.chk('after: each check amount and its coding line follow the payment',
    rca.amount = 2280 and (rca.allocations -> 0 ->> 'amount')::numeric = 2280 and jsonb_array_length(rca.allocations) = 1
    and rcb.amount = 2520 and (rcb.allocations -> 0 ->> 'amount')::numeric = 2520
    and rcc.amount = 2240 and (rcc.allocations -> 0 ->> 'amount')::numeric = 2240);
  v_out := v_out || pg_temp.chk('after: coding line facility and category untouched',
    (rca.allocations -> 0 ->> 'facility_id') = 'edb9aad7-684d-4a6a-bbda-0fe854d9a463'
    and (rca.allocations -> 0 ->> 'expense_category_id') = '5913f091-1612-4dd0-ba88-05e26c54a7da');
  v_out := v_out || pg_temp.chk('after: covered days 12 / 14 / 14 and each added day is in the list',
    array_length(rpa.covered_timecard_ids, 1) = 12 and TA = any(rpa.covered_timecard_ids)
    and array_length(rpb.covered_timecard_ids, 1) = 14 and TB = any(rpb.covered_timecard_ids)
    and array_length(rpc.covered_timecard_ids, 1) = 14 and TC = any(rpc.covered_timecard_ids));
  v_out := v_out || pg_temp.chk('after: each added day is PAID and linked to its own payment',
    (select count(*) from timecard where id = TA and status = 'paid' and contractor_payment_id = PA) = 1
    and (select count(*) from timecard where id = TB and status = 'paid' and contractor_payment_id = PB) = 1
    and (select count(*) from timecard where id = TC and status = 'paid' and contractor_payment_id = PC) = 1);
  v_out := v_out || pg_temp.chk('after: every day on each payment is paid and linked to it',
    not exists (select 1 from timecard t where t.id = any(rpa.covered_timecard_ids || rpb.covered_timecard_ids || rpc.covered_timecard_ids)
                  and (t.status <> 'paid' or t.contractor_payment_id is null)));
  v_out := v_out || pg_temp.chk('after: still ONE payment each, no new rows', (select count(*) from contractor_payment) = v_pay_count0);
  select count(*) into v_paid1 from timecard where status = 'paid';
  v_out := v_out || pg_temp.chk('after: exactly 3 more days are paid, nothing else flipped', v_paid1 = v_paid0 + 3, v_paid0 || ' -> ' || v_paid1);
  select md5(coalesce(string_agg(id::text || net_amount::text || coalesce(reference,'') || method || pay_date::text || status, ',' order by id), ''))
    into v_other1 from contractor_payment where id not in (PA, PB, PC);
  v_out := v_out || pg_temp.chk('after: every OTHER payment unchanged', v_other0 = v_other1);
  v_out := v_out || pg_temp.chk('after: method, reference, pay date, bank, company, worker, period, status untouched',
    rpa.method = 'ach' and rpa.reference = 'WF-121826-AP' and rpa.pay_date = '2026-12-18' and rpa.status = 'recorded'
    and rpa.llc_id = 'LLC-0001' and rpa.period_start = '2026-11-28' and rpa.period_end = '2026-12-11'
    and rpc.reference = 'WF-121426-AP' and rpc.pay_date = '2026-12-14' and rca.status = 'outstanding' and rca.check_number = 'WF-121826-AP');
  select coalesce(sum(net_amount), 0) into v_tot1 from contractor_payment
   where staff_id in (rpa.staff_id, rpb.staff_id, rpc.staff_id) and taxable_1099 and status <> 'voided' and extract(year from pay_date) = 2026;
  v_out := v_out || pg_temp.chk('after: the three workers'' 2026 1099 total rises by exactly $190 + $180 + $160 = $530', v_tot1 - v_tot0 = 530, (v_tot1 - v_tot0)::text);
  v_out := v_out || pg_temp.chk('after: notes carry the date, the actor, old -> new and the reason',
    rpa.notes like '%CORRECTED%' and rpa.notes like '%11 days $2,090.00 -> 12 days $2,280.00, adds 12/11%'
    and rpa.notes like '%Reason: Time report approved after the payment was recorded%', right(rpa.notes, 220));
  v_out := v_out || pg_temp.chk('after: the actor is a NAME (Executive Director seat), not an email address',
    rpa.notes like '% by Nina Johnson: %' and rpa.notes !~ '@', right(rpa.notes, 220));
  v_out := v_out || pg_temp.chk('after: the owner''s own name is nowhere in the notes (Executive Director seat is shown instead)', rpa.notes !~* ('tr' || 'oy') and rpb.notes !~* ('tr' || 'oy') and rpc.notes !~* ('tr' || 'oy'));
  v_out := v_out || pg_temp.chk('after: not listed as unbacked paid days',
    not exists (select 1 from v_unbacked_paid_timecard v where v.timecard_id in (TA, TB, TC)) );

  -- A repeat is refused (the day is already paid) and changes nothing.
  v_snap1 := pg_temp.snap();
  r := public.correct_contractor_payment_amount(PA, array[TA], null, 'again', false);
  v_out := v_out || pg_temp.chk('repeat with the same day is refused ("already paid")', not (r ->> 'ok')::boolean and r ->> 'error' like '%already paid%', r ->> 'error');
  v_out := v_out || pg_temp.chk('...and changed nothing', pg_temp.snap() = v_snap1);

  -- ── REFUSALS ───────────────────────────────────────────────────────────────
  -- (state is reset by the final rollback; each refusal is also checked to change nothing)
  v_snap1 := pg_temp.snap();
  r := public.correct_contractor_payment_amount(PB, array[TB], null, '   ', true);
  v_out := v_out || pg_temp.chk('refused: no typed reason', not (r ->> 'ok')::boolean and r ->> 'error' like '%typed reason%', r ->> 'error');
  r := public.correct_contractor_payment_amount(PB, '{}', '{}', 'nothing picked', true);
  v_out := v_out || pg_temp.chk('refused: nothing picked', not (r ->> 'ok')::boolean and r ->> 'error' like 'Pick at least one%', r ->> 'error');
  r := public.correct_contractor_payment_amount(PB, array[TA], null, 'another worker''s day', true);
  v_out := v_out || pg_temp.chk('refused: a different worker''s day', not (r ->> 'ok')::boolean, r ->> 'error');
  r := public.correct_contractor_payment_amount(PA, array[TA2], null, 'a day that is not approved and outside the period', true);
  v_out := v_out || pg_temp.chk('refused: the 12/12 report (not approved)', not (r ->> 'ok')::boolean and r ->> 'error' like '%not approved%', r ->> 'error');
  r := public.correct_contractor_payment_amount(PA, array[gen_random_uuid()], null, 'a day that does not exist', true);
  v_out := v_out || pg_temp.chk('refused: a day that does not exist', not (r ->> 'ok')::boolean and r ->> 'error' like '%no longer exists%', r ->> 'error');
  v_out := v_out || pg_temp.chk('refusals changed nothing', pg_temp.snap() = v_snap1);

  -- Cleared check, bank-matched check, cleared payment, voided payment, disbursement entry.
  -- A fresh dry run first, on a payment that has a day to add: put the day back to approved/unlinked for the test.
  update contractor_payment set covered_timecard_ids = array_remove(covered_timecard_ids, TB) where id = PB;
  update timecard set status = 'approved', contractor_payment_id = null where id = TB;   -- (rolled back)
  update check_register set status = 'cleared' where id = CB;
  r := public.correct_contractor_payment_amount(PB, array[TB], null, 'check already cleared', true);
  v_out := v_out || pg_temp.chk('refused: a CLEARED check', not (r ->> 'ok')::boolean and r ->> 'error' like '%cleared the bank%', r ->> 'error');
  rctx := public.get_contractor_payment_correction_context(PB);
  v_out := v_out || pg_temp.chk('context agrees: not correctable, and says why', not (rctx ->> 'correctable')::boolean and (rctx ->> 'blocked_reason') is not null, rctx ->> 'blocked_reason');
  update check_register set status = 'outstanding', matched_at = now() where id = CB;
  r := public.correct_contractor_payment_amount(PB, array[TB], null, 'check matched to a bank line', true);
  v_out := v_out || pg_temp.chk('refused: a bank-MATCHED check', not (r ->> 'ok')::boolean and r ->> 'error' like '%matched to a bank line%', r ->> 'error');
  update check_register set matched_at = null where id = CB;
  update contractor_payment set status = 'cleared' where id = PB;
  r := public.correct_contractor_payment_amount(PB, array[TB], null, 'payment already cleared', true);
  v_out := v_out || pg_temp.chk('refused: a CLEARED payment', not (r ->> 'ok')::boolean and r ->> 'error' like '%cleared the bank%', r ->> 'error');
  update contractor_payment set status = 'recorded' where id = PB;
  update contractor_payment set source = 'disbursement_backfill' where id = PB;
  r := public.correct_contractor_payment_amount(PB, array[TB], null, 'bank backfill', true);
  v_out := v_out || pg_temp.chk('refused: a bank backfill', not (r ->> 'ok')::boolean, r ->> 'error');
  update contractor_payment set source = 'payments_ui', payment_type = 'bonus' where id = PB;
  r := public.correct_contractor_payment_amount(PB, array[TB], null, 'not a regular payout', true);
  v_out := v_out || pg_temp.chk('refused: not a regular caregiver payout', not (r ->> 'ok')::boolean and r ->> 'error' like '%regular caregiver payout%', r ->> 'error');
  update contractor_payment set payment_type = 'contractor_payout' where id = PB;
  select id into v_voided from contractor_payment where status = 'voided' limit 1;
  if v_voided is not null then
    r := public.correct_contractor_payment_amount(v_voided, array[TB], null, 'voided', true);
    v_out := v_out || pg_temp.chk('refused: a VOIDED payment', not (r ->> 'ok')::boolean and r ->> 'error' like '%voided%', r ->> 'error');
  end if;
  select cp.id into v_cleared from contractor_payment cp where cp.status = 'cleared' and cp.id <> PB limit 1;
  if v_cleared is not null then
    r := public.correct_contractor_payment_amount(v_cleared, array[TB], null, 'real cleared payment on live', true);
    v_out := v_out || pg_temp.chk('refused: a real CLEARED payment already on live', not (r ->> 'ok')::boolean, r ->> 'error');
  else
    v_out := v_out || 'NOTE no payment is cleared on live today; the cleared refusals above were simulated inside the rollback' || E'\n';
  end if;

  -- With every simulation undone, B can be corrected again (dry run), proving the refusals above were the cause.
  update check_register set status = 'outstanding' where id = CB;
  r := public.correct_contractor_payment_amount(PB, array[TB], null, 'back to normal', true);
  v_out := v_out || pg_temp.chk('control: with the simulated states undone, B is correctable again', (r ->> 'ok')::boolean, r ->> 'error');

  -- Adjustments: a deduction alone never lowers; a bonus raises.
  begin
    insert into staff_payroll_adjustment (staff_id, period_start, period_end, adjustment_type, amount, description, llc_id, applied, taxable_1099)
    values (SA, '2026-11-28', '2026-12-11', 'deduction', 40, 'proof: deduction', 'LLC-0001', false, false) returning id into v_adj_ded;
    insert into staff_payroll_adjustment (staff_id, period_start, period_end, adjustment_type, amount, description, llc_id, applied, taxable_1099)
    values (SA, '2026-11-28', '2026-12-11', 'addition', 25, 'proof: addition', 'LLC-0001', false, true) returning id into v_adj_bonus;
  exception when others then
    v_out := v_out || 'NOTE could not create adjustment fixtures: ' || sqlerrm || E'\n';
    v_adj_ded := null; v_adj_bonus := null;
  end;
  if v_adj_ded is not null then
    -- The context lists them for the paying company.
    rctx := public.get_contractor_payment_correction_context(PA);
    v_out := v_out || pg_temp.chk('context lists both unapplied adjustments for this company',
      (select count(*) from jsonb_array_elements(rctx -> 'adjustments') e where (e ->> 'id')::uuid in (v_adj_ded, v_adj_bonus)) = 2, (rctx -> 'adjustments')::text);
    -- Shanice's 12/11 day is already paid in the real run above; the deduction alone must be refused.
    r := public.correct_contractor_payment_amount(PA, '{}', array[v_adj_ded], 'deduction only', true);
    v_out := v_out || pg_temp.chk('refused: a deduction on its own would LOWER the payment', not (r ->> 'ok')::boolean and r ->> 'error' like '%would not raise%', r ->> 'error');
    r := public.correct_contractor_payment_amount(PA, '{}', array[v_adj_bonus], 'addition only', false);
    v_out := v_out || pg_temp.chk('an addition raises it: $2,280 -> $2,305, adjustment applied, check follows',
      (r ->> 'ok')::boolean and (r -> 'after' ->> 'net_amount')::numeric = 2305
      and (select amount from check_register where id = CA) = 2305
      and (select applied from staff_payroll_adjustment where id = v_adj_bonus)
      and (select not applied from staff_payroll_adjustment where id = v_adj_ded)
      and (select adjustments_total from contractor_payment where id = PA) = 25
      and exists (select 1 from contractor_payment where id = PA and v_adj_bonus = any(applied_adjustment_ids)), r ->> 'error');
  end if;

  -- ── Not a payout seat ──────────────────────────────────────────────────────
  perform set_config('request.jwt.claims', json_build_object('sub', gen_random_uuid(), 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', (select (current_setting('request.jwt.claims')::json ->> 'sub')), true);
  begin
    perform public.correct_contractor_payment_amount(PC, array[TC], null, 'not allowed', true);
    v_err := null;
  exception when others then v_err := sqlerrm; end;
  v_out := v_out || pg_temp.chk('a login with no payout role is refused (dry run too)', v_err like 'Not authorized%', v_err);
  begin
    perform public.get_contractor_payment_correction_context(PC);
    v_err := null;
  exception when others then v_err := sqlerrm; end;
  v_out := v_out || pg_temp.chk('...and cannot read the correction context either', v_err like 'Not authorized%', v_err);
  begin
    perform public.payout_default_pay_date('2026-11-28', '2026-12-11');
    v_err := null;
  exception when others then v_err := sqlerrm; end;
  v_out := v_out || pg_temp.chk('...nor the payout date', v_err like 'Not authorized%', v_err);
  perform set_config('request.jwt.claims', json_build_object('sub', NINA, 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', NINA::text, true);

  -- ── Pay date default ───────────────────────────────────────────────────────
  r := public.payout_default_pay_date('2026-11-28', '2026-12-11');
  v_out := v_out || pg_temp.chk('pay date: 11/28-12/11 -> Friday 12/18, not moved', (r ->> 'found')::boolean and r ->> 'pay_date' = '2026-12-18' and not (r ->> 'moved_back')::boolean, r::text);
  r := public.payout_default_pay_date('2030-01-01', '2030-01-02');
  v_out := v_out || pg_temp.chk('pay date: a period with no pay_period row -> found false', not (r ->> 'found')::boolean, r::text);
  begin
    insert into pay_period (period_start, period_end, pay_date, lock_at, status) values ('2098-06-01', '2098-06-14', '2098-06-20', '2098-06-16 06:59:00-07', 'open');  -- a Friday? checked below
    insert into pay_period (period_start, period_end, pay_date, lock_at, status) values ('2098-07-01', '2098-07-14', '2098-07-19', '2098-07-16 06:59:00-07', 'open');
    insert into pay_period (period_start, period_end, pay_date, lock_at, status) values ('2027-06-21', '2027-07-04', '2027-07-05', '2027-07-06 06:59:00-07', 'open');
    r := public.payout_default_pay_date('2027-06-21', '2027-07-04');
    v_out := v_out || pg_temp.chk('pay date: Mon 2027-07-05 is the observed Independence Day holiday -> steps back across the weekend to Fri 2027-07-02',
      r ->> 'pay_date' = '2027-07-02' and (r ->> 'moved_back')::boolean, r::text);
    r := public.payout_default_pay_date('2098-06-01', '2098-06-14');
    v_out := v_out || pg_temp.chk('pay date: ' || to_char('2098-06-20'::date, 'Dy') || ' 2098-06-20 -> ' || (r ->> 'pay_date') || ' (weekend rolls back, weekday stays)',
      case when extract(isodow from '2098-06-20'::date) >= 6 then extract(isodow from (r ->> 'pay_date')::date) < 6 and (r ->> 'pay_date')::date < '2098-06-20'
           else r ->> 'pay_date' = '2098-06-20' end, r::text);
    r := public.payout_default_pay_date('2098-07-01', '2098-07-14');
    v_out := v_out || pg_temp.chk('pay date: ' || to_char('2098-07-19'::date, 'Dy') || ' 2098-07-19 -> ' || (r ->> 'pay_date') || ' (weekend rolls back, weekday stays)',
      case when extract(isodow from '2098-07-19'::date) >= 6 then extract(isodow from (r ->> 'pay_date')::date) < 6 and (r ->> 'pay_date')::date < '2098-07-19'
           else r ->> 'pay_date' = '2098-07-19' end, r::text);
  exception when others then
    v_out := v_out || pg_temp.chk('pay date fixtures ran', false, sqlerrm);
  end;

  -- ── Hardening checks on the text ───────────────────────────────────────────
  v_out := v_out || pg_temp.chk('correct_contractor_payment_amount takes no amount argument and defaults to a dry run',
    pg_get_function_arguments('public.correct_contractor_payment_amount(uuid,uuid[],uuid[],text,boolean)'::regprocedure) !~* 'amount|gross|net'
    and pg_get_function_arguments('public.correct_contractor_payment_amount(uuid,uuid[],uuid[],text,boolean)'::regprocedure) ~ 'p_dry_run boolean DEFAULT true');
  v_out := v_out || pg_temp.chk('anon and PUBLIC cannot execute any of the four',
    not has_function_privilege('anon', 'public.correct_contractor_payment_amount(uuid,uuid[],uuid[],text,boolean)', 'execute')
    and not has_function_privilege('anon', 'public.get_contractor_payment_correction_context(uuid)', 'execute')
    and not has_function_privilege('anon', 'public.payout_default_pay_date(date,date)', 'execute')
    and not has_function_privilege('anon', 'public.contractor_payment_correct_block(uuid)', 'execute')
    and not has_function_privilege('authenticated', 'public.contractor_payment_correct_block(uuid)', 'execute'));

  v_fail := length(v_out) - length(replace(v_out, 'FAIL ', ''));
  v_fail := v_fail / 5;
  raise exception E'RESULT: % FAIL line(s)\n%\n%', v_fail, v_out, v_dry;
end
$test$;
