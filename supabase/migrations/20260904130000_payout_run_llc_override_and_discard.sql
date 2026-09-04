-- ============================================================================
-- Payout runs: who pays whom, what the draft quietly left out, and how to
-- throw a bad draft away.
--
-- ── §1. THE MONEY BUG ───────────────────────────────────────────────────────
-- staff.payout_llc_override says "this worker is paid by THIS company,
-- whichever home they stood in." Four people carry one today — Sera Nakalevu,
-- Timoci Nakalevu, Adi Lina Tuiloma and Joy Angel Waqalala, all overridden to
-- LLC-0004 (Golden Legacy). Sera and Timoci work at Vita Bella III.
--
-- get_period_payout_preview resolves the paying company as
--
--     coalesce(st.payout_llc_override, f.llc_id)
--
-- and so does get_outstanding_payouts. generate_disbursement_batch — which is
-- the function payout_run_open delegates the actual line-building to — did NOT.
-- It read facility.llc_id alone, in both passes, for the grouping AND for the
-- p_llc_id filter. So the Vita Bella draft run for 2026-08-22 → 2026-09-04
-- carried $4,290 of Golden Legacy's payroll on Vita Bella's books, while the
-- preview sitting one screen away showed it correctly. The run and the preview
-- disagreed about who pays whom, and the run is the one that writes.
--
-- The expression is now stated ONCE, in payout_paying_llc(staff, facility), and
-- every payout-run path that resolves a paying company from a facility calls
-- it. Two functions cannot drift apart if there is only one of them.
--
-- WHICH FUNCTIONS WERE WRONG, exactly:
--   generate_disbursement_batch     WRONG — facility.llc_id in PASS 1 and
--                                   PASS 2, for grouping and for the filter.
--                                   This is the live money bug.
--   mark_disbursement_entry_paid    WRONG — its last-resort LLC fallback
--                                   (entry → batch → facility) read
--                                   facility.llc_id bare. Only reachable when
--                                   the entry AND the batch both have no LLC,
--                                   but it is the same omission and it decides
--                                   which company's check register a payment
--                                   lands in.
--   get_payout_run_entries          WRONG — same bare fallback, twice, when it
--                                   resolves the paying company's bank
--                                   accounts. It would have offered the wrong
--                                   company's accounts on such a row.
--   payout_run_open                 CORRECT in itself — it only passes p_llc_id
--                                   through. The defect was entirely in the
--                                   builder it delegates to.
--   payout_run_mark_paid            CORRECT in itself — it resolves no LLC at
--                                   all; it delegates to
--                                   mark_disbursement_entry_paid. Its
--                                   payment-writing behaviour is NOT touched
--                                   by this migration.
--   payout_run_close                CORRECT — it works from the batch's own
--                                   llc_id and from get_period_loan_attachment,
--                                   which reads the preview and is therefore
--                                   already override-aware.
--   get_payout_runs                 CORRECT — its numbers come from the preview
--                                   and its pending-timecard CTE already wrote
--                                   coalesce(st.payout_llc_override, f.llc_id).
--
-- ── §2. THE BROKEN VITA BELLA DRAFT ─────────────────────────────────────────
-- The existing draft for that period was built under the old grouping. It is
-- discarded here rather than edited: an entry's llc_id is what the check
-- register and the 1099 ledger will read, and patching rows in place would
-- leave a run whose totals nobody can re-derive. Only DRAFT runs are touched,
-- and only ones on which nobody has been paid — see the guards in section 4.
--
-- ── §3. payout_run_discard ──────────────────────────────────────────────────
-- Building a draft had no undo. This one was deleted by hand-written SQL, which
-- is the exact class of operation this whole body of work exists to end.
--
-- ⚠️ ONE DELIBERATE DIVERGENCE, stated plainly. The brief for the discard says
-- it must touch no timecard, no adjustment, no loan and no ledger row. Three of
-- those four are absolute here and are ASSERTED, not assumed. The adjustment is
-- the exception, and not by choice: generate_disbursement_batch PASS 3 marks a
-- staff_payroll_adjustment applied = true with applied_batch_id = <batch> at
-- BUILD time, not at close. Deleting the batch and leaving those rows applied
-- would strand real money against a batch id that no longer exists — the
-- adjustment would never be payable to anyone again, silently — the FK is
-- ON DELETE SET NULL, so deleting the batch erases the only link back to it
-- while leaving applied = true.
--
-- So the discard hands back exactly the adjustments THIS batch applied, keyed
-- on applied_batch_id, BEFORE the delete removes that key, and reports the
-- count in both the dry run and the result. Nothing else about an adjustment is
-- altered. This is not a new idea: it is verbatim the rollback
-- 20260803000000_payroll_adjustments_in_payout.sql documents at its own foot
-- for exactly this case ("If a draft batch is later discarded, use the rollback
-- at the bottom of this file to hand the adjustments back — applied_batch_id
-- makes that exact"). All this does is stop it being a comment somebody has to
-- find and paste.
--
-- ── WHAT THIS MIGRATION DOES NOT TOUCH ──────────────────────────────────────
-- No billing function. record_contractor_payment and void_contractor_payment
-- are untouched — they were correct. void_disbursement_payment and
-- reissue_disbursement_payment are untouched: an approved, paid or closed run
-- unwinds through those, never through the discard. Day COUNTING is unchanged
-- everywhere: which days a run pays for is not what this migration is about.
-- ============================================================================


-- ---------------------------------------------------------------------------
-- 1. The paying-company expression, stated once
-- ---------------------------------------------------------------------------
-- Literally the expression get_period_payout_preview and get_outstanding_payouts
-- already inline. Nothing here is new logic; it is the removal of a second,
-- wrong copy of it.
--
-- Returns NULL when the facility is unknown, which every caller already handles
-- (mark_disbursement_entry_paid raises rather than inventing an 'UNASSIGNED').
-- A staff row with no override falls straight through to the home's own LLC, so
-- the 155 workers without one are resolved exactly as before.
CREATE OR REPLACE FUNCTION public.payout_paying_llc(
  p_staff_id    uuid,
  p_facility_id uuid
)
RETURNS text
LANGUAGE sql
STABLE
SET search_path TO 'public'
AS $$
  SELECT coalesce(st.payout_llc_override, f.llc_id)
    FROM facility f
    LEFT JOIN staff st ON st.id = p_staff_id
   WHERE f.id = p_facility_id;
$$;

COMMENT ON FUNCTION public.payout_paying_llc(uuid, uuid) IS
  'The company that pays this worker for work done at this home: '
  'coalesce(staff.payout_llc_override, facility.llc_id). The same expression '
  'get_period_payout_preview and get_outstanding_payouts inline. Every '
  'payout-run path that derives a paying company from a facility calls this, so '
  'the run and the preview cannot disagree about who pays whom.';

GRANT EXECUTE ON FUNCTION public.payout_paying_llc(uuid, uuid) TO authenticated, service_role;


-- ---------------------------------------------------------------------------
-- 2. generate_disbursement_batch — the builder behind payout_run_open
-- ---------------------------------------------------------------------------
-- Carried over VERBATIM from 20260803000000_payroll_adjustments_in_payout.sql
-- except for the two LLC resolutions, one per pass. Gross arithmetic, the rate
-- COALESCE, the daily-type guard, day counting, the p_mark_paid timecard flip,
-- PASS 3's adjustment matching and the return shape are byte-for-byte the same.
--
-- The p_llc_id filter now compares the OVERRIDE-AWARE company, which is the
-- whole fix: `if p_llc_id is not null and coalesce(v_llc,'') <> p_llc_id then
-- continue`. Sera Nakalevu's Vita Bella days are therefore skipped by the Vita
-- Bella run and picked up by the Golden Legacy run, exactly as the preview has
-- always shown them.
--
-- NOT CHANGED, and worth naming: PASS 2 joins staff_role_assignment directly on
-- (is_primary, status='active'). That table carries duplicate active rows for
-- ten people today, so a monthly-rate worker with duplicates would get two
-- lines. No monthly-rate worker has duplicates right now and fixing it means
-- deciding which duplicate is authoritative, which is a data question, not this
-- migration's. Flagged rather than quietly reshaped.
CREATE OR REPLACE FUNCTION public.generate_disbursement_batch(p_period_start date, p_period_end date, p_llc_id text DEFAULT NULL::text, p_mark_paid boolean DEFAULT false, p_dry_run boolean DEFAULT true)
 RETURNS jsonb
 LANGUAGE plpgsql
AS $fix$
declare
  v_batch_id uuid; rec record; arec record;
  v_rate numeric; v_type text; v_llc text; v_facname text; v_name text;
  v_gross numeric; v_factor numeric;
  v_total numeric := 0; v_count int := 0; v_entries jsonb := '[]'::jsonb;
  -- adjustment plumbing
  v_seq int := 0; v_entry_id uuid;
  v_adj_sum numeric; v_adj_ids uuid[]; v_adj_lines jsonb;
  v_adj_total numeric := 0; v_applied int := 0;
begin
  if p_period_start is null or p_period_end is null or p_period_start > p_period_end then
    return jsonb_build_object('ok',false,'error','invalid period');
  end if;

  if not p_dry_run then
    insert into disbursement_batch (period_start, period_end, llc_id, status)
    values (p_period_start, p_period_end, p_llc_id, 'draft') returning id into v_batch_id;
  end if;

  -- ── PASS 1: daily-rate, from approved timecards ───────────────────────────
  for rec in
    select t.staff_id, t.facility_id, sum(coalesce(t.pay_days, 1.0))::numeric as days
    from timecard t
    where t.status='approved' and t.is_time_off=false and coalesce(t.pay_code,'regular')='regular'
      and t.work_date between p_period_start and p_period_end
    group by t.staff_id, t.facility_id
  loop
    select coalesce(sra.pay_rate, s.pay_rate), coalesce(sra.pay_rate_type, s.pay_rate_type),
           s.first_name||' '||s.last_name
      into v_rate, v_type, v_name
    from staff s
    left join staff_role_assignment sra on sra.staff_id=s.id and sra.facility_id=rec.facility_id
    where s.id = rec.staff_id;

    if coalesce(v_type,'daily') <> 'daily' then continue; end if;

    -- THE FIX. Was: select f.llc_id ... into v_llc — the home's company,
    -- ignoring staff.payout_llc_override entirely.
    v_llc := public.payout_paying_llc(rec.staff_id, rec.facility_id);
    select f.name into v_facname from facility f where f.id = rec.facility_id;
    if p_llc_id is not null and coalesce(v_llc,'') <> p_llc_id then continue; end if;

    -- GROSS: rate x days. Untouched by any adjustment. This is the 1099 number.
    v_gross := round(coalesce(v_rate,0) * rec.days, 2);
    v_total := v_total + v_gross; v_count := v_count + 1;
    v_seq := v_seq + 1; v_entry_id := null;

    if not p_dry_run then
      insert into disbursement_entry (batch_id, staff_id, facility_id, llc_id, staff_name, pay_basis, rate, days_worked, gross_disbursement, adjustments_total, net_disbursement)
      values (v_batch_id, rec.staff_id, rec.facility_id, v_llc, v_name, 'daily', v_rate, rec.days, v_gross, 0, v_gross)
      returning id into v_entry_id;
      if p_mark_paid then
        update timecard set status='paid', disbursement_batch_id=v_batch_id
        where staff_id=rec.staff_id and facility_id=rec.facility_id and status='approved'
          and is_time_off=false and coalesce(pay_code,'regular')='regular'
          and work_date between p_period_start and p_period_end;
      end if;
    end if;
    -- net seeded to gross; PASS 3 overwrites it on the anchor row only.
    v_entries := v_entries || jsonb_build_object('seq',v_seq,'entry_id',v_entry_id,
      'staff_id',rec.staff_id,'staff',v_name,'facility',v_facname,'llc',v_llc,
      'basis','daily','rate',v_rate,'days',rec.days,'gross',v_gross,
      'adjustments',0,'adjustment_lines','[]'::jsonb,'net',v_gross);
  end loop;

  -- ── PASS 2: monthly-rate, from the primary active assignment ──────────────
  for rec in
    select s.id as staff_id, s.first_name||' '||s.last_name as name, s.pay_frequency,
           sra.facility_id, coalesce(sra.pay_rate, s.pay_rate) as rate
    from staff s
    join staff_role_assignment sra on sra.staff_id=s.id and sra.is_primary and sra.status='active'
    where s.status='active' and coalesce(sra.pay_rate_type, s.pay_rate_type) = 'monthly'
  loop
    -- THE FIX, second pass. Same omission, same correction.
    v_llc := public.payout_paying_llc(rec.staff_id, rec.facility_id);
    select f.name into v_facname from facility f where f.id = rec.facility_id;
    if p_llc_id is not null and coalesce(v_llc,'') <> p_llc_id then continue; end if;

    v_factor := case rec.pay_frequency when 'semimonthly' then 0.5 when 'biweekly' then 12.0/26.0
                  when 'one_time' then 1 else 1 end;
    v_gross := round(coalesce(rec.rate,0) * v_factor, 2);
    v_total := v_total + v_gross; v_count := v_count + 1;
    v_seq := v_seq + 1; v_entry_id := null;

    if not p_dry_run then
      insert into disbursement_entry (batch_id, staff_id, facility_id, llc_id, staff_name, pay_basis, rate, days_worked, gross_disbursement, adjustments_total, net_disbursement)
      values (v_batch_id, rec.staff_id, rec.facility_id, v_llc, rec.name, 'monthly', rec.rate, null, v_gross, 0, v_gross)
      returning id into v_entry_id;
    end if;
    v_entries := v_entries || jsonb_build_object('seq',v_seq,'entry_id',v_entry_id,
      'staff_id',rec.staff_id,'staff',rec.name,'facility',v_facname,'llc',v_llc,
      'basis','monthly','rate',rec.rate,'factor',v_factor,'gross',v_gross,
      'adjustments',0,'adjustment_lines','[]'::jsonb,'net',v_gross);
  end loop;

  -- ── PASS 3: apply outstanding adjustments ─────────────────────────────────
  -- One anchor entry per (staff_id, llc_id): highest gross, ties by emit order.
  -- Entries with a null llc are skipped — nothing can be matched against them.
  --
  -- Unchanged, but note what §1 does to it for free: the llc it matches on is
  -- now the OVERRIDE-AWARE one, so an adjustment tagged to the overriding
  -- company finally finds the row the preview said it would land on. That was
  -- flagged as a KNOWN DIVERGENCE in 20260803000000 and closes here.
  for arec in
    select distinct on (r.staff_id, r.llc)
           r.seq, r.staff_id, r.llc, r.entry_id, r.gross
      from jsonb_to_recordset(v_entries)
        as r(seq int, entry_id uuid, staff_id uuid, llc text, gross numeric)
     where r.llc is not null and r.staff_id is not null
     order by r.staff_id, r.llc, r.gross desc, r.seq
  loop
    select coalesce(sum(a.amount), 0),
           coalesce(array_agg(a.id order by a.created_at, a.id), '{}'::uuid[]),
           coalesce(jsonb_agg(jsonb_build_object(
             'id', a.id, 'type', a.adjustment_type, 'amount', a.amount,
             'description', a.description, 'period_start', a.period_start,
             'period_end', a.period_end, 'taxable_1099', a.taxable_1099
           ) order by a.created_at, a.id), '[]'::jsonb)
      into v_adj_sum, v_adj_ids, v_adj_lines
      from staff_payroll_adjustment a
     where a.applied = false
       and a.staff_id = arec.staff_id
       and a.llc_id   = arec.llc
       and a.period_start <= p_period_end;   -- roll-forward; see 20260803000000

    -- Guard on the ID LIST, never on the sum: a +50 and a -50 in the same period
    -- net to zero but must still be consumed, or they reappear forever.
    if coalesce(array_length(v_adj_ids, 1), 0) = 0 then continue; end if;

    v_adj_total := v_adj_total + v_adj_sum;

    -- Fold into the payload so a dry run reports exactly what a real run writes.
    -- v_entries is 0-indexed; seq is 1-based.
    v_entries := jsonb_set(v_entries, array[(arec.seq - 1)::text, 'adjustments'], to_jsonb(round(v_adj_sum, 2)));
    v_entries := jsonb_set(v_entries, array[(arec.seq - 1)::text, 'adjustment_lines'], v_adj_lines);
    v_entries := jsonb_set(v_entries, array[(arec.seq - 1)::text, 'net'], to_jsonb(round(arec.gross + v_adj_sum, 2)));

    if not p_dry_run then
      -- GROSS IS NOT TOUCHED HERE. Only the net and the adjustment total.
      update disbursement_entry
         set adjustments_total = round(v_adj_sum, 2),
             net_disbursement  = round(gross_disbursement + v_adj_sum, 2)
       where id = arec.entry_id;

      -- Consumed. Never taken again by any later batch. payout_run_discard
      -- hands these back — and only these — keyed on applied_batch_id.
      update staff_payroll_adjustment
         set applied = true, applied_at = now(), applied_batch_id = v_batch_id
       where id = any(v_adj_ids) and applied = false;

      v_applied := v_applied + coalesce(array_length(v_adj_ids, 1), 0);
    end if;
  end loop;

  if not p_dry_run then
    update disbursement_batch
       set total_gross       = v_total,
           total_adjustments = round(v_adj_total, 2),
           total_net         = round(v_total + v_adj_total, 2),
           entry_count       = v_count
     where id = v_batch_id;
  end if;

  return jsonb_build_object('ok',true,'dry_run',p_dry_run,'batch_id',v_batch_id,
    'period_start',p_period_start,'period_end',p_period_end,'llc_id',p_llc_id,
    'entry_count',v_count,
    'total_gross',round(v_total,2),
    'total_adjustments',round(v_adj_total,2),
    'total_net',round(v_total + v_adj_total,2),
    'adjustments_applied',v_applied,
    -- Deductions can exceed gross. Surfaced, never clamped.
    'negative_net_entries',(
      select coalesce(jsonb_agg(jsonb_build_object('staff',x.staff,'llc',x.llc,'gross',x.gross,'net',x.net)), '[]'::jsonb)
        from jsonb_to_recordset(v_entries) as x(staff text, llc text, gross numeric, net numeric)
       where x.net < 0),
    'entries',v_entries);
end; $fix$;

COMMENT ON FUNCTION public.generate_disbursement_batch(date, date, text, boolean, boolean) IS
  'Builds a payout run''s lines. The paying company for every line is '
  'payout_paying_llc(staff, facility) — coalesce(staff.payout_llc_override, '
  'facility.llc_id) — the same expression get_period_payout_preview uses, so a '
  'run and the preview it was drafted from cannot disagree about who pays whom. '
  'Day counting, gross arithmetic and adjustment matching are unchanged.';


-- ---------------------------------------------------------------------------
-- 3. The two remaining bare facility.llc_id fallbacks
-- ---------------------------------------------------------------------------
-- Both are LAST-RESORT paths — reached only when the entry and the batch both
-- carry no LLC — but both decide which company's money moves, so both get the
-- override-aware expression. Nothing else in either function changes.

-- 3a. mark_disbursement_entry_paid: the payment writer behind payout_run_mark_paid.
--     Only the v_facility_llc assignment moves. THE PAYMENT-WRITING BEHAVIOUR
--     IS NOT TOUCHED — no amount, no register field, no ledger field, no
--     timecard, no status rule.
CREATE OR REPLACE FUNCTION public.mark_disbursement_entry_paid(
  p_entry_id          uuid,
  p_payment_method    text,
  p_payment_reference text DEFAULT NULL,
  p_paid_date         date DEFAULT NULL,
  p_bank_account_id   uuid DEFAULT NULL,
  p_category_id       uuid DEFAULT NULL,
  p_memo_note         text DEFAULT NULL,
  p_payment_status    text DEFAULT 'sent'
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $function$
DECLARE
  v_entry        disbursement_entry%ROWTYPE;
  v_batch        disbursement_batch%ROWTYPE;
  v_llc          text;
  v_facility_llc text;
  v_worker       text;
  v_amount       numeric;
  v_vendor_id    uuid;
  v_bank_id      uuid;
  v_category_id  uuid;
  v_paid_date    date;
  v_reference    text;
  v_memo         text;
  v_check_id     uuid;
  v_ledger_id    uuid;
  v_alloc        jsonb;
  v_actor        text;
  v_warnings     jsonb := '[]'::jsonb;
BEGIN
  IF NOT public.can_run_payout() THEN
    RAISE EXCEPTION 'Not authorized to record payouts';
  END IF;

  IF p_payment_method IS NULL
     OR p_payment_method NOT IN ('live_check','direct_deposit','zelle','cash','other') THEN
    RAISE EXCEPTION 'Unknown payment method %', COALESCE(p_payment_method, '(null)');
  END IF;

  IF COALESCE(p_payment_status, 'sent') NOT IN ('sent','cleared','returned') THEN
    RAISE EXCEPTION 'Unknown payment status %', COALESCE(p_payment_status, '(null)');
  END IF;

  SELECT * INTO v_entry FROM disbursement_entry WHERE id = p_entry_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Disbursement entry % not found', p_entry_id;
  END IF;

  IF v_entry.payment_status = 'voided' THEN
    RAISE EXCEPTION 'This payout was voided. Reissue it instead of re-marking the voided row.';
  END IF;
  IF COALESCE(v_entry.payment_status, 'pending') <> 'pending' THEN
    RAISE EXCEPTION 'This payout is already marked %. Void or reissue it first.', v_entry.payment_status;
  END IF;

  SELECT * INTO v_batch FROM disbursement_batch WHERE id = v_entry.batch_id;

  -- LLC: the entry's own, else the batch's, else derived from the facility.
  -- THE FIX: that last derivation was `SELECT f.llc_id`, which ignored
  -- staff.payout_llc_override and would have written a payment into the wrong
  -- company's check register.
  v_facility_llc := public.payout_paying_llc(v_entry.staff_id, v_entry.facility_id);
  v_llc := COALESCE(v_entry.llc_id, v_batch.llc_id, v_facility_llc);
  IF v_llc IS NULL THEN
    RAISE EXCEPTION 'No paying LLC on this payout (entry, batch and facility are all blank) — cannot record the payment';
  END IF;

  v_amount := v_entry.net_disbursement;
  IF COALESCE(v_amount, 0) <= 0 THEN
    RAISE EXCEPTION 'Net payout is % — there is nothing to pay', COALESCE(v_amount, 0);
  END IF;

  v_worker := NULLIF(btrim(v_entry.staff_name), '');
  IF v_worker IS NULL THEN
    SELECT NULLIF(btrim(COALESCE(s.first_name,'') || ' ' || COALESCE(s.last_name,'')), '')
      INTO v_worker FROM staff s WHERE s.id = v_entry.staff_id;
  END IF;

  SELECT v.id INTO v_vendor_id
    FROM vendor v
   WHERE v.staff_id = v_entry.staff_id
   ORDER BY (COALESCE(v.is_active, v.active, true)) DESC, v.created_at
   LIMIT 1;
  IF v_vendor_id IS NULL THEN
    v_warnings := v_warnings || to_jsonb(
      'no vendor record — reconciliation will not match this one'::text);
  END IF;

  v_bank_id := COALESCE(p_bank_account_id, public.payout_default_bank_account(v_llc));
  IF p_bank_account_id IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM bank_account ba
                      WHERE ba.id = p_bank_account_id AND ba.llc_id = v_llc) THEN
    RAISE EXCEPTION 'That bank account does not belong to %', public.payout_llc_label(v_llc);
  END IF;
  IF v_bank_id IS NULL THEN
    v_warnings := v_warnings || to_jsonb(
      ('no bank account resolved for ' || public.payout_llc_label(v_llc)
       || ' — reconciliation will not match this one')::text);
  END IF;

  v_category_id := COALESCE(
    p_category_id,
    (SELECT ec.id FROM expense_category ec
      WHERE ec.code = '320' AND COALESCE(ec.active, true) LIMIT 1));

  v_paid_date := COALESCE(p_paid_date, (now() AT TIME ZONE 'America/Los_Angeles')::date);
  v_reference := NULLIF(btrim(COALESCE(p_payment_reference, '')), '');
  IF p_payment_method = 'live_check' AND v_reference IS NULL THEN
    RAISE EXCEPTION 'A live check needs its check number';
  END IF;

  v_memo := public.payout_check_memo(
    v_worker, v_batch.period_start, v_batch.period_end, v_llc, p_memo_note);

  SELECT NULLIF(btrim(COALESCE(up.first_name,'') || ' ' || COALESCE(up.last_name,'')), '')
    INTO v_actor FROM user_profile up WHERE up.id = auth.uid();

  INSERT INTO check_register
    (check_number, bank_account_id, llc_id, vendor_id, category_id, amount, check_date,
     memo, method, status, entered_by)
  VALUES
    (v_reference, v_bank_id, v_llc, v_vendor_id, v_category_id, v_amount, v_paid_date,
     v_memo, public.payout_register_method(p_payment_method), 'issued',
     COALESCE(v_actor, 'Payout run'))
  RETURNING id INTO v_check_id;

  INSERT INTO contractor_payment
    (staff_id, vendor_id, llc_id, facility_id, period_start, period_end, pay_date,
     method, reference, gross_amount, adjustments_total, loan_deduction, net_amount,
     payment_type, taxable_1099, check_register_id, notes, entered_by)
  VALUES
    (v_entry.staff_id, v_vendor_id, v_llc, v_entry.facility_id,
     v_batch.period_start, v_batch.period_end, v_paid_date,
     public.payout_ledger_method(p_payment_method), v_reference,
     v_entry.gross_disbursement, COALESCE(v_entry.adjustments_total, 0), 0, v_amount,
     'contractor_payout', true, v_check_id, p_memo_note, COALESCE(v_actor, 'Payout run'))
  RETURNING id INTO v_ledger_id;

  UPDATE disbursement_entry
     SET payment_method        = p_payment_method,
         paid_date             = v_paid_date,
         payment_reference     = v_reference,
         payment_status        = COALESCE(p_payment_status, 'sent'),
         paid_by               = auth.uid(),
         paid_at               = now(),
         payment_note          = NULLIF(btrim(COALESCE(p_memo_note, '')), ''),
         check_register_id     = v_check_id,
         contractor_payment_id = v_ledger_id
   WHERE id = v_entry.id;

  RETURN jsonb_build_object(
    'ok', true,
    'entry_id', v_entry.id,
    'worker', v_worker,
    'llc_id', v_llc,
    'llc_name', public.payout_llc_label(v_llc),
    'amount', v_amount,
    'check_register_id', v_check_id,
    'check_number', v_reference,
    'contractor_payment_id', v_ledger_id,
    'bank_account_id', v_bank_id,
    'vendor_id', v_vendor_id,
    'warnings', v_warnings);
END;
$function$;

GRANT EXECUTE ON FUNCTION public.mark_disbursement_entry_paid(uuid, text, text, date, uuid, uuid, text, text)
  TO authenticated, service_role;


-- 3b. get_payout_run_entries: same bare fallback, twice, when resolving the
--     paying company's bank accounts. Signature and column order unchanged —
--     PayoutRunDetail reads these by name.
CREATE OR REPLACE FUNCTION public.get_payout_run_entries(p_batch_id uuid)
RETURNS TABLE (
  entry_id           uuid,
  staff_id           uuid,
  staff_name         text,
  facility_name      text,
  llc_id             text,
  llc_name           text,
  pay_basis          text,
  rate               numeric,
  days_worked        numeric,
  gross_disbursement numeric,
  adjustments_total  numeric,
  net_disbursement   numeric,
  default_method     text,
  payment_method     text,
  paid_date          date,
  payment_reference  text,
  payment_status     text,
  payment_note       text,
  paid_at            timestamptz,
  paid_by_name       text,
  vendor_id          uuid,
  vendor_name        text,
  facility_id            uuid,
  voided_at              timestamptz,
  voided_reason          text,
  reissued_from_entry_id uuid,
  check_register_id      uuid,
  check_number           text,
  check_status           text,
  contractor_payment_id  uuid,
  bank_account_id        uuid,
  bank_account_label     text,
  bank_accounts          jsonb
) LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' AS $function$
BEGIN
  IF NOT public.can_run_payout() THEN
    RAISE EXCEPTION 'Not authorized to view the payout run';
  END IF;

  RETURN QUERY
  SELECT
    de.id, de.staff_id,
    COALESCE(NULLIF(btrim(de.staff_name), ''),
             NULLIF(btrim(COALESCE(s.first_name,'') || ' ' || COALESCE(s.last_name,'')), '')),
    f.name,
    de.llc_id, COALESCE(l.name, de.llc_id),
    de.pay_basis, de.rate, de.days_worked,
    de.gross_disbursement, de.adjustments_total, de.net_disbursement,
    s.payment_method,
    de.payment_method, de.paid_date, de.payment_reference,
    COALESCE(de.payment_status, 'pending'), de.payment_note, de.paid_at,
    NULLIF(btrim(COALESCE(up.first_name,'') || ' ' || COALESCE(up.last_name,'')), ''),
    v.id, COALESCE(NULLIF(btrim(v.display_name), ''), v.legal_name, v.name),
    de.facility_id,
    de.voided_at, de.voided_reason, de.reissued_from_entry_id,
    de.check_register_id, cr.check_number, cr.status,
    de.contractor_payment_id,
    ba.id, ba.account_name || COALESCE(' ••' || ba.last_four, ''),
    (SELECT COALESCE(jsonb_agg(jsonb_build_object(
              'id',    ba2.id,
              'label', ba2.account_name || COALESCE(' ••' || ba2.last_four, ''))
            ORDER BY ba2.account_name), '[]'::jsonb)
       FROM bank_account ba2
      -- THE FIX: was COALESCE(de.llc_id, db.llc_id, f.llc_id).
      WHERE ba2.llc_id = COALESCE(de.llc_id, db.llc_id,
                                  public.payout_paying_llc(de.staff_id, de.facility_id))
        AND ba2.active)
  FROM disbursement_entry de
  JOIN disbursement_batch db ON db.id = de.batch_id
  LEFT JOIN staff s         ON s.id = de.staff_id
  LEFT JOIN facility f      ON f.id = de.facility_id
  LEFT JOIN llc l           ON l.llc_id = de.llc_id
  LEFT JOIN user_profile up ON up.id = de.paid_by
  LEFT JOIN check_register cr ON cr.id = de.check_register_id
  LEFT JOIN LATERAL (
    SELECT vv.* FROM vendor vv
     WHERE vv.staff_id = de.staff_id
     ORDER BY (COALESCE(vv.is_active, vv.active, true)) DESC, vv.created_at
     LIMIT 1) v ON true
  -- THE FIX, second occurrence.
  LEFT JOIN bank_account ba
         ON ba.id = public.payout_default_bank_account(
              COALESCE(de.llc_id, db.llc_id,
                       public.payout_paying_llc(de.staff_id, de.facility_id)))
  WHERE de.batch_id = p_batch_id
  ORDER BY 3;
END;
$function$;

GRANT EXECUTE ON FUNCTION public.get_payout_run_entries(uuid) TO authenticated, service_role;


-- ---------------------------------------------------------------------------
-- 4. payout_run_discard — the undo a draft never had
-- ---------------------------------------------------------------------------
-- DRAFT ONLY. An approved, paid or closed run is unwound through
-- void_disbursement_payment / void_contractor_payment, which already handle the
-- ledger, the register, the timecards, the adjustments and the loan
-- installments. This function does none of that and must never be reachable for
-- a run where any of it applies — hence two independent guards: the batch
-- status, AND a per-entry check that nobody has been paid even if the status
-- still says draft.
--
-- p_dry_run DEFAULTS TRUE. A bare call reports what it would delete and writes
-- nothing.
--
-- WHAT IT TOUCHES: disbursement_entry, disbursement_batch, and the
-- staff_payroll_adjustment rows THIS batch marked applied (see the divergence
-- note in the file header — the build applied them, so the discard must hand
-- them back or they are lost). Nothing else.
--
-- WHAT IT PROVES IT DID NOT TOUCH: the approved-timecard count for this
-- company and period, and the loan-installment count for this period, are both
-- counted before and after and asserted identical. A mismatch RAISES, which
-- rolls the whole thing back.
CREATE OR REPLACE FUNCTION public.payout_run_discard(
  p_batch_id uuid,
  p_reason   text,
  p_dry_run  boolean DEFAULT true
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  b                record;
  v_reason         text;
  v_entries        int;
  v_total          numeric;
  v_workers        jsonb;
  v_paid_workers   text;
  v_adj_ids        uuid[];
  v_adj_returned   int := 0;
  v_tc_before      int;
  v_tc_after       int;
  v_inst_before    int;
  v_inst_after     int;
  v_tc_on_batch    int;
BEGIN
  PERFORM public.assert_payout_run_access();

  -- A discard is a decision somebody has to own. No blank reasons.
  v_reason := NULLIF(btrim(COALESCE(p_reason, '')), '');
  IF v_reason IS NULL THEN
    RAISE EXCEPTION 'Discarding a draft needs a reason';
  END IF;

  SELECT * INTO b FROM disbursement_batch WHERE id = p_batch_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Payout run not found';
  END IF;

  -- GUARD 1: status. 'exported' is the legacy status on 703 historical batches
  -- and is named explicitly so the refusal is not mysterious.
  IF b.status IS DISTINCT FROM 'draft' THEN
    IF b.status = 'exported' THEN
      RAISE EXCEPTION 'This is a legacy exported batch, not a draft payout run — it is not discarded here';
    END IF;
    RAISE EXCEPTION
      'This payout run is %, so it cannot be discarded — only a draft can. Unwind a % run through the void path on each payment instead.',
      b.status, b.status;
  END IF;

  -- GUARD 2: nobody has been paid. Independent of the status, because a status
  -- is a field and a payment is money. Names the workers, so the refusal tells
  -- the operator what to go and look at.
  SELECT string_agg(DISTINCT COALESCE(NULLIF(btrim(e.staff_name), ''), 'a worker'), ', '
                    ORDER BY COALESCE(NULLIF(btrim(e.staff_name), ''), 'a worker'))
    INTO v_paid_workers
    FROM disbursement_entry e
   WHERE e.batch_id = p_batch_id
     AND (COALESCE(e.payment_status, 'pending') <> 'pending'
          OR e.paid_at IS NOT NULL
          OR e.check_register_id IS NOT NULL
          OR e.contractor_payment_id IS NOT NULL);
  IF v_paid_workers IS NOT NULL THEN
    RAISE EXCEPTION
      'This draft already has recorded payments (%) — void those first. A draft with money against it is not discarded.',
      v_paid_workers;
  END IF;

  -- GUARD 3: no timecard has been settled to this batch. A draft never settles
  -- one (payout_run_open passes p_mark_paid = false), so a non-zero count here
  -- means this batch is not what it says it is.
  SELECT count(*) INTO v_tc_on_batch
    FROM timecard t WHERE t.disbursement_batch_id = p_batch_id;
  IF v_tc_on_batch > 0 THEN
    RAISE EXCEPTION
      'This draft has % time report day(s) settled to it — that is not a draft, and discarding it would strand them.',
      v_tc_on_batch;
  END IF;

  -- ── What is about to go ──────────────────────────────────────────────────
  SELECT count(*)::int,
         COALESCE(sum(COALESCE(e.net_disbursement, e.gross_disbursement, 0)), 0),
         COALESCE(jsonb_agg(jsonb_build_object(
           'entry_id', e.id,
           'staff_id', e.staff_id,
           'worker',   COALESCE(NULLIF(btrim(e.staff_name), ''), '(unnamed)'),
           'llc_id',   e.llc_id,
           'net',      e.net_disbursement)
           ORDER BY e.staff_name), '[]'::jsonb)
    INTO v_entries, v_total, v_workers
    FROM disbursement_entry e
   WHERE e.batch_id = p_batch_id;

  -- The adjustments THIS batch consumed, keyed on applied_batch_id so the
  -- hand-back is exact and can never reach another run's rows.
  SELECT COALESCE(array_agg(a.id), '{}'::uuid[])
    INTO v_adj_ids
    FROM staff_payroll_adjustment a
   WHERE a.applied_batch_id = p_batch_id AND a.applied;

  -- The two counts this function promises not to move.
  SELECT count(*) INTO v_tc_before
    FROM timecard t
    JOIN facility f ON f.id = t.facility_id
    JOIN staff st   ON st.id = t.staff_id
   WHERE t.work_date BETWEEN b.period_start AND b.period_end
     AND t.status = 'approved'
     AND public.payout_paying_llc(t.staff_id, t.facility_id) = b.llc_id;

  SELECT count(*) INTO v_inst_before
    FROM staff_loan_installment i
   WHERE i.period_start = b.period_start AND i.period_end = b.period_end;

  IF p_dry_run THEN
    RETURN jsonb_build_object(
      'ok', true, 'dry_run', true, 'batch_id', p_batch_id,
      'llc_id', b.llc_id, 'llc_name', public.payout_llc_label(b.llc_id),
      'period_start', b.period_start, 'period_end', b.period_end,
      'entry_count', v_entries,
      'total_net', round(v_total, 2),
      'workers', v_workers,
      'adjustments_to_hand_back', COALESCE(array_length(v_adj_ids, 1), 0),
      'timecards_touched', 0,
      'loan_installments_touched', 0,
      'reason', v_reason);
  END IF;

  -- ── The delete ───────────────────────────────────────────────────────────
  -- ORDER IS LOAD-BEARING. staff_payroll_adjustment.applied_batch_id is
  -- ON DELETE SET NULL, so deleting the batch first would erase the key and
  -- leave the adjustments applied against nothing, permanently unpayable.
  IF COALESCE(array_length(v_adj_ids, 1), 0) > 0 THEN
    UPDATE staff_payroll_adjustment
       SET applied = false, applied_at = NULL, applied_batch_id = NULL
     WHERE id = ANY(v_adj_ids);
    GET DIAGNOSTICS v_adj_returned = ROW_COUNT;
  END IF;

  DELETE FROM disbursement_entry WHERE batch_id = p_batch_id;
  DELETE FROM disbursement_batch WHERE id = p_batch_id;

  -- ── The proof ────────────────────────────────────────────────────────────
  SELECT count(*) INTO v_tc_after
    FROM timecard t
    JOIN facility f ON f.id = t.facility_id
    JOIN staff st   ON st.id = t.staff_id
   WHERE t.work_date BETWEEN b.period_start AND b.period_end
     AND t.status = 'approved'
     AND public.payout_paying_llc(t.staff_id, t.facility_id) = b.llc_id;

  SELECT count(*) INTO v_inst_after
    FROM staff_loan_installment i
   WHERE i.period_start = b.period_start AND i.period_end = b.period_end;

  IF v_tc_after <> v_tc_before THEN
    RAISE EXCEPTION
      'Discarding the draft changed the approved time report count for % (% -> %). Rolled back.',
      public.payout_llc_label(b.llc_id), v_tc_before, v_tc_after;
  END IF;
  IF v_inst_after <> v_inst_before THEN
    RAISE EXCEPTION
      'Discarding the draft changed the loan installment count for this period (% -> %). Rolled back.',
      v_inst_before, v_inst_after;
  END IF;

  -- ── The record ───────────────────────────────────────────────────────────
  -- The batch row carried approved_by/closed_by for its other state changes,
  -- and it is gone now, so the reason goes to audit_log — this repo's
  -- append-only trail, and the only place a discard can still be read from
  -- after the row it describes no longer exists.
  INSERT INTO public.audit_log (
    occurred_at, actor_id, actor_email, actor_name, source,
    event_category, action, entity_type, entity_id, field_changes, notes
  )
  SELECT now(), auth.uid(), up.email,
         NULLIF(btrim(COALESCE(up.first_name,'') || ' ' || COALESCE(up.last_name,'')), ''),
         'user', 'mutation', 'payout_run_discard', 'disbursement_batch', p_batch_id::text,
         jsonb_build_object(
           'llc_id', b.llc_id,
           'llc_name', public.payout_llc_label(b.llc_id),
           'period_start', b.period_start,
           'period_end', b.period_end,
           'status', b.status,
           'entry_count', v_entries,
           'total_net', round(v_total, 2),
           'workers', v_workers,
           'adjustments_handed_back', v_adj_returned),
         v_reason
    FROM (SELECT auth.uid() AS id) k
    LEFT JOIN user_profile up ON up.id = k.id;

  RETURN jsonb_build_object(
    'ok', true, 'dry_run', false, 'batch_id', p_batch_id,
    'llc_id', b.llc_id, 'llc_name', public.payout_llc_label(b.llc_id),
    'period_start', b.period_start, 'period_end', b.period_end,
    'entries_deleted', v_entries,
    'total_net', round(v_total, 2),
    'workers', v_workers,
    'adjustments_handed_back', v_adj_returned,
    'timecards_touched', 0,
    'loan_installments_touched', 0,
    'approved_timecards_unchanged', v_tc_before,
    'reason', v_reason);
END;
$function$;

COMMENT ON FUNCTION public.payout_run_discard(uuid, text, boolean) IS
  'Throws away a DRAFT payout run: its disbursement_entry rows and its '
  'disbursement_batch row, plus a hand-back of the staff_payroll_adjustment '
  'rows that build marked applied (generate_disbursement_batch applies them at '
  'BUILD time, so leaving them applied against a deleted batch would strand '
  'them). Touches no timecard, no loan and no ledger row, and PROVES it by '
  'asserting the approved-timecard and loan-installment counts are identical '
  'before and after. Refuses anything but ''draft'', refuses a draft with any '
  'recorded payment on it, and requires a typed reason, which is written to '
  'audit_log. An approved, paid or closed run unwinds through '
  'void_disbursement_payment / void_contractor_payment instead.';

REVOKE EXECUTE ON FUNCTION public.payout_run_discard(uuid, text, boolean) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.payout_run_discard(uuid, text, boolean) TO authenticated, service_role;




-- ---------------------------------------------------------------------------
-- 5. ONE-OFF: discard the drafts built under the broken grouping
-- ---------------------------------------------------------------------------
-- The Vita Bella draft for 2026-08-22 → 2026-09-04 carries Sera and Timoci
-- Nakalevu's $4,290 on the wrong company. It is deleted rather than edited, and
-- rebuilt from the screen once this migration is applied.
--
-- ⚠️ WHY THIS DOES NOT CALL payout_run_discard. That function is gated on
-- can_run_payout(), which reads auth.uid(). A migration has no auth.uid(), so
-- the call would refuse and the migration would fail. The guards are therefore
-- restated here inline, and they are the SAME guards — anything that would make
-- payout_run_discard refuse also excludes the row from this loop.
--
-- SCOPE, deliberately narrow and stated four times over:
--   * that one period only;
--   * status = 'draft' ONLY — an approved, paid, closed or legacy 'exported'
--     run is never in range;
--   * approved_at / approved_by / closed_at / closed_by all NULL, so a run that
--     was ever approved cannot qualify even if something later reset its status;
--   * not one entry with a payment, a paid_at, a register row or a ledger row
--     against it, and not one timecard settled to it.
--
-- Adjustments this batch consumed at build time are handed back (see the
-- divergence note in the file header) so they are payable again on the rebuilt
-- run. The approved-timecard count for the company and period is asserted
-- identical before and after; a mismatch raises and rolls the whole migration
-- back.
DO $discard$
DECLARE
  r             record;
  v_entries     int;
  v_total       numeric;
  v_workers     jsonb;
  v_adj_ids     uuid[];
  v_adj_back    int;
  v_tc_before   int;
  v_tc_after    int;
  v_n           int := 0;
BEGIN
  FOR r IN
    SELECT b.id, b.llc_id, b.period_start, b.period_end, b.status
      FROM public.disbursement_batch b
     WHERE b.period_start = DATE '2026-08-22'
       AND b.period_end   = DATE '2026-09-04'
       AND b.status = 'draft'
       AND b.approved_at IS NULL
       AND b.approved_by IS NULL
       AND b.closed_at   IS NULL
       AND b.closed_by   IS NULL
       AND NOT EXISTS (
             SELECT 1 FROM public.disbursement_entry e
              WHERE e.batch_id = b.id
                AND (COALESCE(e.payment_status, 'pending') <> 'pending'
                     OR e.paid_at IS NOT NULL
                     OR e.check_register_id IS NOT NULL
                     OR e.contractor_payment_id IS NOT NULL))
       AND NOT EXISTS (
             SELECT 1 FROM public.timecard t WHERE t.disbursement_batch_id = b.id)
  LOOP
    SELECT count(*)::int,
           COALESCE(sum(COALESCE(e.net_disbursement, e.gross_disbursement, 0)), 0),
           COALESCE(jsonb_agg(jsonb_build_object(
             'worker', COALESCE(NULLIF(btrim(e.staff_name), ''), '(unnamed)'),
             'llc_id', e.llc_id,
             'net',    e.net_disbursement) ORDER BY e.staff_name), '[]'::jsonb)
      INTO v_entries, v_total, v_workers
      FROM public.disbursement_entry e
     WHERE e.batch_id = r.id;

    -- Read BEFORE the delete: the FK is ON DELETE SET NULL and the key goes
    -- with the batch row.
    SELECT COALESCE(array_agg(a.id), '{}'::uuid[]) INTO v_adj_ids
      FROM public.staff_payroll_adjustment a
     WHERE a.applied_batch_id = r.id AND a.applied;

    SELECT count(*) INTO v_tc_before
      FROM public.timecard t
     WHERE t.work_date BETWEEN r.period_start AND r.period_end
       AND t.status = 'approved'
       AND public.payout_paying_llc(t.staff_id, t.facility_id) = r.llc_id;

    v_adj_back := 0;
    IF COALESCE(array_length(v_adj_ids, 1), 0) > 0 THEN
      UPDATE public.staff_payroll_adjustment
         SET applied = false, applied_at = NULL, applied_batch_id = NULL
       WHERE id = ANY(v_adj_ids);
      GET DIAGNOSTICS v_adj_back = ROW_COUNT;
    END IF;

    DELETE FROM public.disbursement_entry WHERE batch_id = r.id;
    DELETE FROM public.disbursement_batch WHERE id = r.id;

    SELECT count(*) INTO v_tc_after
      FROM public.timecard t
     WHERE t.work_date BETWEEN r.period_start AND r.period_end
       AND t.status = 'approved'
       AND public.payout_paying_llc(t.staff_id, t.facility_id) = r.llc_id;

    IF v_tc_after <> v_tc_before THEN
      RAISE EXCEPTION
        'Discarding draft % changed the approved time report count for % (% to %). Rolled back.',
        r.id, r.llc_id, v_tc_before, v_tc_after;
    END IF;

    INSERT INTO public.audit_log (
      occurred_at, actor_id, actor_name, source,
      event_category, action, entity_type, entity_id, field_changes, notes
    ) VALUES (
      now(), NULL, 'Migration 20260904130000', 'automation',
      'mutation', 'payout_run_discard', 'disbursement_batch', r.id::text,
      jsonb_build_object(
        'llc_id', r.llc_id,
        'period_start', r.period_start,
        'period_end', r.period_end,
        'status', r.status,
        'entry_count', v_entries,
        'total_net', round(v_total, 2),
        'workers', v_workers,
        'adjustments_handed_back', v_adj_back),
      'Rebuilt: drafted before payout_llc_override was honoured, so workers with an override sat on the wrong company''s run (migration 20260904130000).'
    );

    v_n := v_n + 1;
    RAISE NOTICE 'Discarded draft payout run % for % — % entries, % net, % adjustment(s) handed back, % approved time reports untouched',
      r.id, r.llc_id, v_entries, round(v_total, 2), v_adj_back, v_tc_before;
  END LOOP;

  IF v_n = 0 THEN
    RAISE NOTICE 'No discardable draft payout run for 2026-08-22 to 2026-09-04 — nothing to do.';
  END IF;
END
$discard$;


NOTIFY pgrst, 'reload schema';
