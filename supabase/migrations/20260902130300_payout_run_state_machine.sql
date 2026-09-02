-- The payout run: one run per LLC per pay period, moving draft → approved →
-- paid → closed.
--
-- ── WHY THIS EXISTS ─────────────────────────────────────────────────────────
-- Marking a caregiver paid has never been an operation. Somebody opens the
-- timecard table and flips status to 'paid' by hand: 2,190 timecards say 'paid'
-- and not one of them carries a disbursement_batch_id. There is no record of
-- who marked them, when, by what method, or against which payout.
--
-- These functions make it one operation with one owner. Marking a worker paid
-- is what writes their timecards — status AND disbursement_batch_id, together,
-- in the same statement — so the manual flip stops being how this happens.
--
-- ── WHAT THIS DOES NOT DO ───────────────────────────────────────────────────
-- No bank-transaction matching. disbursement_entry.matched_bank_transaction_id
-- exists (previous migration) and stays NULL; the matcher is separate work.
-- Nothing here touches the legacy 'exported' batches, timesheet links, the
-- dispatch queue, or any billing function.

-- ---------------------------------------------------------------------------
-- 0. pay_period must be able to say 'closed'
-- ---------------------------------------------------------------------------
-- LIVE SCHEMA SAID: CHECK (status IN ('open','locked','finalized')). There is
-- no 'closed'. The value is added rather than reusing 'locked' or 'finalized'
-- because those already mean something else in this database — 25 periods
-- ending on or before 2026-07-10 are 'locked', which is the timesheet-link
-- cutoff, not a settled payout. Every existing value stays valid and no row is
-- migrated.
ALTER TABLE public.pay_period
  DROP CONSTRAINT IF EXISTS pay_period_status_chk;
ALTER TABLE public.pay_period
  ADD CONSTRAINT pay_period_status_chk
  CHECK (status IN ('open','locked','finalized','closed'));

COMMENT ON COLUMN public.pay_period.status IS
  'open | locked | finalized | closed. ''closed'' is set by payout_run_close '
  'once every payout run for the period is closed. Every consumer that gates on '
  'status treats anything other than ''open'' the same way, so ''closed'' stops '
  'timesheet-link issuance for the period exactly as ''locked'' already does.';

-- ---------------------------------------------------------------------------
-- 1. The state machine, declared once
-- ---------------------------------------------------------------------------
-- Mirrored in src/lib/payoutRunState.js, which drives which buttons the screen
-- offers. This is the enforcing copy: the UI can only ever be a convenience.
--
-- 'exported' is deliberately absent. It is the legacy status on all 703
-- historical batches and is not a state in this machine — a legacy batch can
-- neither be advanced nor closed through these functions.
CREATE OR REPLACE FUNCTION public.payout_run_next_state(p_from text)
RETURNS text
LANGUAGE sql IMMUTABLE
AS $$
  SELECT CASE p_from
           WHEN 'draft'    THEN 'approved'
           WHEN 'approved' THEN 'paid'
           WHEN 'paid'     THEN 'closed'
           ELSE NULL
         END;
$$;

COMMENT ON FUNCTION public.payout_run_next_state(text) IS
  'The only legal successor of a payout-run state. NULL for a terminal state '
  '(''closed'') and for the legacy ''exported'', which is not part of this machine.';

-- Every write below refuses outright unless the caller can move money. This is
-- the same predicate the check register and the contractor payment ledger use.
-- It is DEFENCE IN DEPTH, not the only gate: the screen is already behind
-- PayrollAccessGuard and PAYROLL_PATHS. Note the two tiers are not identical —
-- has_finance_access() is admin OR the accounting department OR a live finance
-- grant, while the Payroll pages are the pay-rate tier (app_manager,
-- executive_director, office_manager). Somebody who can see the screen but
-- cannot move money gets a clear refusal instead of a partial write.
CREATE OR REPLACE FUNCTION public.assert_payout_run_access()
RETURNS void
LANGUAGE plpgsql STABLE
SET search_path TO 'public'
AS $$
begin
  if not public.has_finance_access() then
    raise exception 'Not authorized to change payout runs'
      using errcode = '42501';
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- 2. OPEN — build (or re-open) the draft run for one LLC and one pay period
-- ---------------------------------------------------------------------------
-- Delegates the actual line-building to generate_disbursement_batch, which
-- already knows how to count days, resolve rates, attach adjustments per
-- (staff, llc) and create adjustment-only lines. p_mark_paid is FALSE, always:
-- marking timecards paid is payout_run_mark_paid's job and nothing else's.
CREATE OR REPLACE FUNCTION public.payout_run_open(
  p_period_start date,
  p_period_end   date,
  p_llc_id       text
)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path TO 'public'
AS $$
declare v_existing record; v_result jsonb;
begin
  perform public.assert_payout_run_access();

  if p_period_start is null or p_period_end is null or p_period_end <= p_period_start then
    raise exception 'A payout run needs a valid pay period';
  end if;
  -- One run per LLC per period. A run with no LLC would pay several companies
  -- out of one approval, which is the whole problem this work exists to end.
  if p_llc_id is null or btrim(p_llc_id) = '' then
    raise exception 'A payout run must name the paying LLC';
  end if;

  select b.id, b.status into v_existing
  from disbursement_batch b
  where b.period_start = p_period_start
    and b.period_end   = p_period_end
    and b.llc_id       = p_llc_id
  order by b.created_at desc
  limit 1;

  if found then
    -- Re-opening an in-flight run is a no-op that returns it, so the screen can
    -- call this freely.
    if v_existing.status in ('draft','approved','paid') then
      return jsonb_build_object('ok', true, 'batch_id', v_existing.id,
                                'status', v_existing.status, 'created', false);
    end if;
    if v_existing.status = 'closed' then
      raise exception 'This payout run is already closed';
    end if;
    -- 'exported': a pre-2026-07-21 batch already covers this LLC and period.
    -- Building a second one would pay it twice.
    raise exception
      'A legacy exported batch already covers this LLC and pay period; it is not a payout run and is not reopened here';
  end if;

  v_result := public.generate_disbursement_batch(
    p_period_start, p_period_end, p_llc_id,
    false,  -- p_mark_paid: never here. See payout_run_mark_paid.
    false   -- p_dry_run
  );

  if coalesce((v_result->>'ok')::boolean, false) is not true then
    raise exception 'Could not build the payout run: %', coalesce(v_result->>'error', 'unknown error');
  end if;

  return v_result || jsonb_build_object('status', 'draft', 'created', true);
end;
$$;

-- ---------------------------------------------------------------------------
-- 3. APPROVE — lock the amounts
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.payout_run_approve(p_batch_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path TO 'public'
AS $$
declare v_status text;
begin
  perform public.assert_payout_run_access();

  select b.status into v_status from disbursement_batch b where b.id = p_batch_id;
  if not found then raise exception 'Payout run not found'; end if;

  -- The machine refuses to skip a state, and says which one it is on. The legal
  -- successor is read from payout_run_next_state so this cannot drift from the
  -- declaration above (or from the UI copy in src/lib/payoutRunState.js).
  if public.payout_run_next_state(v_status) is distinct from 'approved' then
    raise exception 'This payout run is %, so it cannot be approved — a run is approved from draft', v_status;
  end if;

  update disbursement_batch
     set status = 'approved', approved_by = auth.uid(), approved_at = now()
   where id = p_batch_id;

  return jsonb_build_object('ok', true, 'batch_id', p_batch_id, 'status', 'approved');
end;
$$;

-- ---------------------------------------------------------------------------
-- 4. MARK PAID — the one place a timecard becomes 'paid'
-- ---------------------------------------------------------------------------
-- Takes the entries the operator ticked, so the direct-deposit group can go in
-- one action and each live check can be entered on its own with its own number.
--
-- For every entry it touches, the SAME statement writes timecard.status AND
-- timecard.disbursement_batch_id. That pairing is the entire point: a paid day
-- that cannot name its payment is what produced 2,190 orphans.
CREATE OR REPLACE FUNCTION public.payout_run_mark_paid(
  p_batch_id       uuid,
  p_entry_ids      uuid[],
  p_method         text,
  p_paid_date      date,
  p_reference      text DEFAULT NULL,
  p_payment_status text DEFAULT 'sent',
  p_note           text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path TO 'public'
AS $$
declare
  b record; rec record;
  v_entries int := 0; v_timecards int := 0; v_n int;
  v_remaining int;
begin
  perform public.assert_payout_run_access();

  select * into b from disbursement_batch where id = p_batch_id;
  if not found then raise exception 'Payout run not found'; end if;

  -- Amounts must be locked before money moves. Draft cannot be paid; closed is
  -- settled and cannot be reopened here. A run already at 'paid' still accepts
  -- payments, because a run is paid one worker (or one group) at a time and the
  -- last one to be entered is what tips it over.
  if public.payout_run_next_state(b.status) is distinct from 'paid' and b.status <> 'paid' then
    raise exception 'This payout run is %, so payments cannot be recorded against it — approve it first', b.status;
  end if;

  if p_entry_ids is null or array_length(p_entry_ids, 1) is null then
    raise exception 'No workers were selected to mark paid';
  end if;
  if p_method is null then
    raise exception 'A payment method is required';
  end if;
  if p_paid_date is null then
    raise exception 'A paid date is required';
  end if;

  -- Refuse the whole call if any entry belongs to another run, rather than
  -- silently paying a subset.
  select count(*) into v_n
  from disbursement_entry e
  where e.id = any(p_entry_ids) and e.batch_id = p_batch_id;
  if v_n <> array_length(p_entry_ids, 1) then
    raise exception 'Some selected entries do not belong to this payout run';
  end if;

  for rec in
    select e.id, e.staff_id, e.facility_id
    from disbursement_entry e
    where e.id = any(p_entry_ids) and e.batch_id = p_batch_id
  loop
    update disbursement_entry
       set payment_method    = p_method,
           paid_date         = p_paid_date,
           payment_reference = nullif(btrim(coalesce(p_reference, '')), ''),
           payment_status    = coalesce(p_payment_status, 'sent'),
           paid_by           = auth.uid(),
           paid_at           = now(),
           payment_note      = nullif(btrim(coalesce(p_note, '')), '')
     where id = rec.id;
    v_entries := v_entries + 1;

    -- An adjustment-only line has no facility and no days behind it, so there
    -- are no timecards to settle — the payment is still recorded above.
    if rec.facility_id is not null then
      update timecard t
         set status = 'paid', disbursement_batch_id = p_batch_id
       where t.staff_id  = rec.staff_id
         and t.facility_id = rec.facility_id
         and t.work_date between b.period_start and b.period_end
         and t.status = 'approved'
         and coalesce(t.is_time_off, false) = false
         and coalesce(t.pay_code, 'regular') = 'regular';
      GET DIAGNOSTICS v_n = ROW_COUNT;
      v_timecards := v_timecards + v_n;
    end if;
  end loop;

  -- The run reaches 'paid' when no entry is still waiting on a payment. An
  -- entry counts as actioned once its payment_status is anything but 'pending'
  -- — 'voided' included, since a voided payment is a decision, not a backlog.
  select count(*) into v_remaining
  from disbursement_entry e
  where e.batch_id = p_batch_id
    and coalesce(e.payment_status, 'pending') = 'pending';

  if v_remaining = 0 and b.status <> 'paid' then
    update disbursement_batch set status = 'paid' where id = p_batch_id;
  end if;

  return jsonb_build_object(
    'ok', true,
    'batch_id', p_batch_id,
    'entries_paid', v_entries,
    'timecards_settled', v_timecards,
    'entries_awaiting_payment', v_remaining,
    'status', case when v_remaining = 0 then 'paid' else b.status end);
end;
$$;

-- ---------------------------------------------------------------------------
-- 5. CLOSE — settle the period
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.payout_run_close(p_batch_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path TO 'public'
AS $$
declare
  b record; rec record;
  v_adjustments int := 0; v_installments int := 0;
  v_period_closed boolean := false; v_runs_left int; v_periods_updated int;
begin
  perform public.assert_payout_run_access();

  select * into b from disbursement_batch where id = p_batch_id;
  if not found then raise exception 'Payout run not found'; end if;

  if public.payout_run_next_state(b.status) is distinct from 'closed' then
    raise exception 'This payout run is %, so it cannot be closed — a run is closed once it is paid', b.status;
  end if;

  update disbursement_batch
     set status = 'closed', closed_by = auth.uid(), closed_at = now()
   where id = p_batch_id;

  -- ── Adjustments ──────────────────────────────────────────────────────────
  -- generate_disbursement_batch already flips `applied` when it builds the run,
  -- so this is a BACKSTOP and is normally a no-op. `applied = false` is what
  -- makes it exactly-once: an adjustment already applied by the build (or by an
  -- earlier close) is not touched, and its applied_batch_id is not rewritten.
  -- Scoped to this run's own LLC and its own workers so a close can never claim
  -- another company's adjustment.
  update staff_payroll_adjustment a
     set applied = true, applied_at = now(), applied_batch_id = p_batch_id
   where a.applied = false
     and a.llc_id = b.llc_id
     and a.period_start <= b.period_end
     and exists (select 1 from disbursement_entry e
                  where e.batch_id = p_batch_id and e.staff_id = a.staff_id);
  GET DIAGNOSTICS v_adjustments = ROW_COUNT;

  -- ── Loan installments ────────────────────────────────────────────────────
  -- Recorded against the LLC the preview actually charged, via
  -- get_period_loan_attachment. The NOT EXISTS guard is the same one the
  -- preview uses to decide whether to offer the installment at all, so a second
  -- close (or a top-up run) cannot take the same installment twice.
  for rec in
    select la.loan_id, la.staff_id, la.amount
    from public.get_period_loan_attachment(b.period_start, b.period_end) la
    where la.attached_llc_id = b.llc_id
      and exists (select 1 from disbursement_entry e
                   where e.batch_id = p_batch_id and e.staff_id = la.staff_id)
  loop
    insert into staff_loan_installment (loan_id, staff_id, period_start, period_end, amount, notes)
    select rec.loan_id, rec.staff_id, b.period_start, b.period_end, rec.amount,
           'Recorded on close of the ' || b.llc_id || ' payout run'
     where not exists (
       select 1 from staff_loan_installment i
        where i.loan_id = rec.loan_id
          and i.period_start = b.period_start
          and i.period_end   = b.period_end);

    if FOUND then
      v_installments := v_installments + 1;
      update staff_loan l
         set installments_paid = l.installments_paid + 1,
             balance_remaining = greatest(l.balance_remaining - rec.amount, 0),
             status = case when l.balance_remaining - rec.amount <= 0 then 'paid' else l.status end,
             updated_at = now()
       where l.id = rec.loan_id;
    end if;
  end loop;

  -- ── The pay period ───────────────────────────────────────────────────────
  -- Closed only when NO run for this period is still in flight. Closing the
  -- period off the back of one company's run would settle every other company's
  -- period out from under it. Legacy 'exported' batches are not runs and do not
  -- hold the period open.
  select count(*) into v_runs_left
  from disbursement_batch x
  where x.period_start = b.period_start
    and x.period_end   = b.period_end
    and x.status in ('draft','approved','paid');

  if v_runs_left = 0 then
    update pay_period p
       set status = 'closed'
     where p.period_start = b.period_start
       and p.period_end   = b.period_end
       and p.status <> 'closed';
    GET DIAGNOSTICS v_periods_updated = ROW_COUNT;
    v_period_closed := v_periods_updated > 0;
  end if;

  return jsonb_build_object(
    'ok', true,
    'batch_id', p_batch_id,
    'status', 'closed',
    'adjustments_applied', v_adjustments,
    'loan_installments_recorded', v_installments,
    'pay_period_closed', v_period_closed);
end;
$$;

-- ---------------------------------------------------------------------------
-- 6. Reads for the screen
-- ---------------------------------------------------------------------------
-- Every LLC that has payout activity in this period, with its run (if any) and
-- how far along it is. LLCs are returned BY NAME as well as by code — no
-- user-facing string in this feature shows a bare LLC-00NN.
CREATE OR REPLACE FUNCTION public.get_payout_runs(p_period_start date, p_period_end date)
RETURNS TABLE (
  llc_id            text,
  llc_name          text,
  batch_id          uuid,
  status            text,
  entry_count       int,
  total_gross       numeric,
  total_adjustments numeric,
  total_net         numeric,
  entries_paid      bigint,
  entries_total     bigint,
  approved_at       timestamptz,
  approved_by_name  text,
  closed_at         timestamptz,
  closed_by_name    text,
  preview_workers   bigint,
  preview_net       numeric,
  unconfirmed_days  numeric,
  unapproved_reports bigint,
  llc_unassigned_rows bigint
)
LANGUAGE sql STABLE
SET search_path TO 'public'
AS $$
  with pv as (
    select v.paying_llc, v.days, v.net_payout, v.day_source, v.llc_unassigned
    from get_period_payout_preview(p_period_start, p_period_end) v
  ),
  pv_agg as (
    select pv.paying_llc llc,
           count(*) workers,
           sum(coalesce(pv.net_payout, 0)) net,
           -- Days behind which there is no approved timecard. Surfaced as a
           -- count only: it does NOT change the payout math and does NOT block.
           sum(case when pv.day_source = 'timecard' then 0 else coalesce(pv.days, 0) end) unconfirmed,
           count(*) filter (where pv.llc_unassigned) unassigned
    from pv group by pv.paying_llc
  ),
  -- Time reports the caregiver submitted that nobody has approved yet. The
  -- preview only counts APPROVED timecards as confirmed days, so these are
  -- work that is sitting in the approval queue while the payout is being
  -- drafted. Reported as a count; it does not block and does not change a
  -- single amount.
  pending_tc as (
    select coalesce(st.payout_llc_override, f.llc_id) llc, count(*) n
    from timecard t
    join facility f on f.id = t.facility_id
    join staff st on st.id = t.staff_id
    where t.work_date between p_period_start and p_period_end
      and t.status = 'pending'
      and coalesce(t.is_time_off, false) = false
    group by 1
  ),
  runs as (
    select b.* from disbursement_batch b
    where b.period_start = p_period_start and b.period_end = p_period_end
      and b.status in ('draft','approved','paid','closed')
  ),
  paid_counts as (
    select e.batch_id,
           count(*) filter (where coalesce(e.payment_status,'pending') <> 'pending') paid_n,
           count(*) total_n
    from disbursement_entry e
    join runs r on r.id = e.batch_id
    group by e.batch_id
  )
  select coalesce(pv_agg.llc, runs.llc_id),
         coalesce(l.name, coalesce(pv_agg.llc, runs.llc_id)),
         runs.id, runs.status, runs.entry_count,
         runs.total_gross, runs.total_adjustments, runs.total_net,
         coalesce(pc.paid_n, 0), coalesce(pc.total_n, 0),
         runs.approved_at,
         nullif(btrim(coalesce(ua.first_name,'') || ' ' || coalesce(ua.last_name,'')), ''),
         runs.closed_at,
         nullif(btrim(coalesce(uc.first_name,'') || ' ' || coalesce(uc.last_name,'')), ''),
         coalesce(pv_agg.workers, 0), coalesce(pv_agg.net, 0),
         coalesce(pv_agg.unconfirmed, 0), coalesce(ptc.n, 0), coalesce(pv_agg.unassigned, 0)
  from pv_agg
  full outer join runs on runs.llc_id = pv_agg.llc
  left join llc l on l.llc_id = coalesce(pv_agg.llc, runs.llc_id)
  left join pending_tc ptc on ptc.llc = coalesce(pv_agg.llc, runs.llc_id)
  left join paid_counts pc on pc.batch_id = runs.id
  left join user_profile ua on ua.id = runs.approved_by
  left join user_profile uc on uc.id = runs.closed_by
  where coalesce(pv_agg.llc, runs.llc_id) is not null
  order by 2;
$$;

-- One row per worker on a run: what they earned and how they were paid. The
-- vendor link is READ here and nowhere written — all 80 active caregivers
-- already have a vendor row, and the 53 unlinked 1099 vendors are former
-- workers whose matching is its own piece of work.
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
  vendor_name        text
)
LANGUAGE sql STABLE
SET search_path TO 'public'
AS $$
  select e.id, e.staff_id,
         coalesce(e.staff_name, btrim(coalesce(s.first_name,'') || ' ' || coalesce(s.last_name,''))),
         f.name, e.llc_id, coalesce(l.name, e.llc_id),
         e.pay_basis, e.rate, e.days_worked,
         e.gross_disbursement, e.adjustments_total, e.net_disbursement,
         s.payment_method,
         e.payment_method, e.paid_date, e.payment_reference,
         coalesce(e.payment_status, 'pending'), e.payment_note, e.paid_at,
         nullif(btrim(coalesce(up.first_name,'') || ' ' || coalesce(up.last_name,'')), ''),
         v.id, v.name
  from disbursement_entry e
  left join staff s        on s.id = e.staff_id
  left join facility f     on f.id = e.facility_id
  left join llc l          on l.llc_id = e.llc_id
  left join user_profile up on up.id = e.paid_by
  left join vendor v       on v.staff_id = e.staff_id
  where e.batch_id = p_batch_id
  order by 3;
$$;

-- PART 4: the worker's own payout history, newest first. Read-only, one staff
-- member, LLC by name. SECURITY DEFINER for the same reason
-- get_staff_payment_history is: the staff profile is payroll-gated in the app
-- but the reader may not hold finance access, and this exposes exactly one
-- person's rows and no other payee's.
CREATE OR REPLACE FUNCTION public.get_staff_payout_entries(p_staff_id uuid)
RETURNS TABLE (
  entry_id           uuid,
  batch_id           uuid,
  batch_status       text,
  period_start       date,
  period_end         date,
  llc_id             text,
  llc_name           text,
  facility_name      text,
  days_worked        numeric,
  rate               numeric,
  gross_disbursement numeric,
  adjustments_total  numeric,
  net_disbursement   numeric,
  payment_method     text,
  paid_date          date,
  payment_reference  text,
  payment_status     text,
  vendor_id          uuid,
  vendor_name        text
)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path TO 'public'
AS $$
  select e.id, b.id, b.status, b.period_start, b.period_end,
         e.llc_id, coalesce(l.name, e.llc_id), f.name,
         e.days_worked, e.rate, e.gross_disbursement, e.adjustments_total, e.net_disbursement,
         e.payment_method, e.paid_date, e.payment_reference,
         coalesce(e.payment_status, 'pending'),
         v.id, v.name
  from disbursement_entry e
  join disbursement_batch b on b.id = e.batch_id
  left join llc l      on l.llc_id = e.llc_id
  left join facility f on f.id = e.facility_id
  left join vendor v   on v.staff_id = e.staff_id
  where e.staff_id = p_staff_id
  order by b.period_end desc, b.period_start desc, e.created_at desc;
$$;

GRANT EXECUTE ON FUNCTION public.payout_run_next_state(text)                       TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.payout_run_open(date, date, text)                 TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.payout_run_approve(uuid)                          TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.payout_run_mark_paid(uuid, uuid[], text, date, text, text, text)
                                                                                   TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.payout_run_close(uuid)                            TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_payout_runs(date, date)                       TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_payout_run_entries(uuid)                      TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_staff_payout_entries(uuid)                    TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';
