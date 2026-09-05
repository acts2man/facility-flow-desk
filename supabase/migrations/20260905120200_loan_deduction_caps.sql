-- The payout side of loans: never take more than is owed, never start before
-- the agreed pay period, and record which run took the installment.
--
-- ── WHAT WAS ALREADY RIGHT, AND IS NOT CHANGED HERE ────────────────────────
-- Verified against the live database on 2026-09-05, not assumed:
--
--   * get_period_payout_preview ALREADY attaches a loan installment to the
--     LENDING company's row and falls back to the most-days row only when the
--     loan has no llc_id or the worker has no row at that company this period,
--     flagging the fallback as llc_unassigned. Landed 2026-09-02 alongside the
--     same fix for adjustments. Legacy Senior Care's advance is no longer
--     repaid out of Vita Bella.
--   * get_period_loan_attachment ALREADY re-derives that same attachment per
--     loan, so the close cannot drift from the preview.
--   * payout_run_close ALREADY records the period's installment, scoped to the
--     run's own LLC, guarded by the same NOT EXISTS the preview uses, so a
--     second close cannot take the same installment twice.
--   * A PAUSED loan is ALREADY skipped: both functions filter status = 'active'.
--
-- None of that is rebuilt. This migration makes three narrow corrections.
--
-- ── 1. NEVER TAKE MORE THAN IS OWED ────────────────────────────────────────
-- Both functions offered `l.installment_amount` flat. On the last period of a
-- loan whose balance is smaller than one installment — which is now reachable
-- the moment somebody records an outside cash repayment — that deducts MORE
-- from the contractor's pay than they still owe. payout_run_close hid the
-- consequence rather than preventing it: `greatest(balance - amount, 0)`
-- clamped the stored balance at zero while the worker's payout had already been
-- reduced by the full amount. The cap is `least(installment_amount,
-- balance_remaining)`, applied at the source in both functions, and the
-- `balance_remaining > 0` guard stops a fully repaid loan being offered at all.
--
-- ── 2. HONOUR THE FIRST PAY PERIOD ─────────────────────────────────────────
-- Loans carry first_period_start from 20260905120000. Until now the start of
-- deductions lived only as English in `notes` ("first deduction on the 09/11/26
-- pay date"), so the preview would happily take an installment a period early
-- from a worker who had been told otherwise. A NULL first_period_start keeps
-- today's behaviour exactly.
--
-- ── 3. LINK THE INSTALLMENT TO ITS RUN ─────────────────────────────────────
-- payout_run_close now writes staff_loan_installment.batch_id, so the repayment
-- schedule can link a deducted row to the payout it came out of instead of
-- parsing it out of a note.
--
-- ⚠️ NOTHING ELSE MOVES. Day counting, the rn = 1 fallback, open_days /
-- open_dates, the adjustment rules and llc_unassigned are carried over verbatim
-- from the live definition (20260904120100). The return signature — every
-- column name, type and position — is identical; the payroll screens read it
-- positionally in places.
--
-- ⚠️ CREATE OR REPLACE cannot change a return type, and the signature is
-- unchanged, so the preview is replaced in place. get_period_loan_attachment's
-- signature is unchanged too.

CREATE OR REPLACE FUNCTION public.get_period_payout_preview(
  p_start date DEFAULT NULL::date,
  p_end   date DEFAULT NULL::date
)
RETURNS TABLE(
  out_staff_id uuid, worker text, aka text, paying_llc text, worked_at text,
  days bigint, rate numeric, gross numeric, loan_deduction numeric,
  adjustments numeric, net_payout numeric, payment_method text,
  rate_missing boolean, day_source text, llc_unassigned boolean,
  open_days integer, open_dates date[]
)
LANGUAGE plpgsql
STABLE
SET search_path TO 'public'
AS $function$
declare s date; e date; v_today date := (now() at time zone 'America/Los_Angeles')::date;
begin
  if p_start is null then select period_start, period_end into s,e from get_pay_period(); else s:=p_start; e:=p_end; end if;
  return query
  with tc as (
    select t.staff_id as sid, t.facility_id as fid, t.work_date as wd from timecard t
    where t.work_date between s and e
      and coalesce(t.is_time_off,false)=false
      and t.status = 'approved'
      and coalesce(t.pay_code,'regular') = 'regular'
  ),
  sched as (
    select sa.staff_id as sid, sa.facility_id as fid, sa.service_date as wd
    from schedule_assignment sa
    where sa.service_date between s and e
      and not exists (select 1 from timecard t2
                      where t2.staff_id = sa.staff_id and t2.work_date = sa.service_date)
  ),
  alldays as (
    select sid, fid, wd, 'timecard'::text src from tc
    union all select sid, fid, wd, 'schedule'::text src from sched
  ),
  base as (
    select st.id as sid, st.first_name||' '||st.last_name as w, array_to_string(st.aka_names, ', ') ak,
           coalesce(st.payout_llc_override, f.llc_id) as pl, f.name as loc, a.wd, a.src,
           st.pay_rate as r, st.payment_method as pm
    from alldays a
    join staff st on st.id = a.sid
    join facility f on f.id = a.fid
  ),
  agg as (
    select b.sid, b.w, b.ak, b.pl, b.pm, b.r,
           string_agg(distinct b.loc, ', ') loc,
           count(*) d,
           case when count(*) filter (where b.src='timecard') = count(*) then 'timecard'
                when count(*) filter (where b.src='schedule') = count(*) then 'schedule'
                else 'mixed' end as src
    from base b group by b.sid, b.w, b.ak, b.pl, b.pm, b.r
  ),
  ranked as (select a.*, row_number() over (partition by a.sid order by a.d desc, a.pl) rn from agg a),
  primary_row as (select r.sid, r.pl from ranked r where r.rn = 1),

  -- ── LOAN INSTALLMENTS ─────────────────────────────────────────────────────
  -- CHANGED, and only here: the amount is capped at what is still owed, a loan
  -- with nothing left owing is not offered, and a loan that has not reached its
  -- agreed first pay period is not offered. The already-taken guard and the
  -- status = 'active' filter (which is what makes pausing work) are unchanged.
  ln_src as (
    select l.id lid, l.staff_id lsid, l.llc_id lllc,
           least(l.installment_amount, l.balance_remaining) amt
    from staff_loan l
    where l.status = 'active'
      and l.balance_remaining > 0
      and (l.first_period_start is null or l.first_period_start <= s)
      and not exists (select 1 from staff_loan_installment i
                      where i.loan_id = l.id and i.period_start = s and i.period_end = e)
  ),
  ln_att as (
    select x.lsid,
           coalesce(m.pl, p.pl) as pl,
           x.amt,
           (x.lllc is null or m.pl is null) as unassigned
    from ln_src x
    left join ranked      m on m.sid = x.lsid and m.pl = x.lllc
    left join primary_row p on p.sid = x.lsid
  ),
  ln as (
    select a.lsid, a.pl, sum(a.amt) amt, bool_or(a.unassigned) unassigned
    from ln_att a where a.pl is not null group by a.lsid, a.pl
  ),
  adj_src as (
    select a2.staff_id asid, a2.llc_id allc, sum(a2.amount) amt
    from staff_payroll_adjustment a2
    where a2.period_start = s and a2.period_end = e and not a2.applied
    group by a2.staff_id, a2.llc_id
  ),
  adj_att as (
    select x.asid,
           coalesce(m.pl, p.pl) as pl,
           x.amt,
           (x.allc is null or m.pl is null) as unassigned
    from adj_src x
    left join ranked      m on m.sid = x.asid and m.pl = x.allc
    left join primary_row p on p.sid = x.asid
  ),
  adj as (
    select a.asid, a.pl, sum(a.amt) amt, bool_or(a.unassigned) unassigned
    from adj_att a where a.pl is not null group by a.asid, a.pl
  ),
  open_src as (
    select sa.staff_id osid,
           coalesce(st2.payout_llc_override, f2.llc_id) as opl,
           sa.facility_id ofid,
           sa.service_date od
    from schedule_assignment sa
    join facility f2 on f2.id = sa.facility_id
    join staff st2 on st2.id = sa.staff_id
    where sa.service_date between s and e
      and sa.service_date < v_today
      and sa.staff_id is not null
      and sa.status <> 'cancelled'
      and not exists (
        select 1 from timecard t3
         where t3.staff_id = sa.staff_id
           and t3.facility_id = sa.facility_id
           and t3.work_date = sa.service_date
           and t3.status in ('approved','paid'))
  ),
  open_agg as (
    select x.osid, x.opl,
           count(distinct (x.ofid, x.od))::int as n,
           array_agg(distinct x.od order by x.od) as dates
    from open_src x
    group by x.osid, x.opl
  )
  select r.sid, r.w, nullif(r.ak,''), r.pl, r.loc, r.d, r.r, (r.d*r.r)::numeric,
         coalesce(ln.amt, 0),
         coalesce(adj.amt, 0),
         (r.d*r.r) - coalesce(ln.amt, 0) + coalesce(adj.amt, 0),
         r.pm, (r.r is null), r.src,
         (coalesce(ln.unassigned, false) or coalesce(adj.unassigned, false)),
         coalesce(og.n, 0),
         og.dates
  from ranked r
  left join ln  on ln.lsid  = r.sid and ln.pl  = r.pl
  left join adj on adj.asid = r.sid and adj.pl = r.pl
  left join open_agg og on og.osid = r.sid and og.opl = r.pl
  order by r.w, r.pl;
end $function$;

COMMENT ON FUNCTION public.get_period_payout_preview(date, date) IS
  'Per-worker payout preview for a pay period, one row per (worker, paying LLC). '
  'Adjustments and loan installments attach to the row for THEIR OWN llc_id; '
  'money with no llc_id — or whose llc_id has no row this period — falls back to '
  'the LLC that gave the worker the most days and sets llc_unassigned. A loan '
  'installment is capped at the balance still owed, is not offered before the '
  'loan''s first_period_start, and is not offered at all while the loan is '
  'paused, written off or fully repaid.';

-- The close reads this, so the same three corrections have to hold here or the
-- installment recorded on close would not match what the preview charged.
CREATE OR REPLACE FUNCTION public.get_period_loan_attachment(p_start date, p_end date)
RETURNS TABLE (
  loan_id          uuid,
  staff_id         uuid,
  attached_llc_id  text,
  amount           numeric,
  llc_unassigned   boolean
)
LANGUAGE sql
STABLE
SET search_path TO 'public'
AS $$
  with pv as (
    select v.out_staff_id sid, v.paying_llc pl, v.days d
    from get_period_payout_preview(p_start, p_end) v
  ),
  primary_row as (
    select distinct on (x.sid) x.sid, x.pl from pv x order by x.sid, x.d desc, x.pl
  ),
  src as (
    select l.id, l.staff_id, l.llc_id,
           least(l.installment_amount, l.balance_remaining) as installment_amount
    from staff_loan l
    where l.status = 'active'
      and l.balance_remaining > 0
      and (l.first_period_start is null or l.first_period_start <= p_start)
      and not exists (select 1 from staff_loan_installment i
                      where i.loan_id = l.id and i.period_start = p_start and i.period_end = p_end)
  )
  select x.id, x.staff_id, coalesce(m.pl, p.pl), x.installment_amount,
         (x.llc_id is null or m.pl is null)
  from src x
  left join pv          m on m.sid = x.staff_id and m.pl = x.llc_id
  left join primary_row p on p.sid = x.staff_id
  where coalesce(m.pl, p.pl) is not null;
$$;

COMMENT ON FUNCTION public.get_period_loan_attachment(date, date) IS
  'Per-loan view of what get_period_payout_preview.loan_deduction aggregates: '
  'which LLC each active loan''s installment is charged to for this period, the '
  'capped amount, and whether it got there by fallback. Read by the payout-run '
  'close so the installment it records matches what the preview charged.';

-- ---------------------------------------------------------------------------
-- payout_run_close — record which run took the installment
-- ---------------------------------------------------------------------------
-- Carried over verbatim from the live definition apart from two things: the
-- insert now sets staff_loan_installment.batch_id, and the balance update no
-- longer needs greatest(..., 0) because get_period_loan_attachment can no
-- longer hand back more than is owed. The NOT EXISTS guard, the LLC scoping and
-- the adjustment backstop are unchanged.
CREATE OR REPLACE FUNCTION public.payout_run_close(p_batch_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path TO 'public'
AS $function$
declare b record; rec record; v_adjustments int := 0; v_installments int := 0;
        v_period_closed boolean := false; v_runs_left int; v_periods_updated int;
begin
  perform public.assert_payout_run_access();
  select * into b from disbursement_batch where id = p_batch_id;
  if not found then raise exception 'Payout run not found'; end if;
  if public.payout_run_next_state(b.status) is distinct from 'closed' then
    raise exception 'This payout run is %, so it cannot be closed — a run is closed once it is paid', b.status; end if;

  update disbursement_batch set status = 'closed', closed_by = auth.uid(), closed_at = now() where id = p_batch_id;

  update staff_payroll_adjustment a set applied = true, applied_at = now(), applied_batch_id = p_batch_id
   where a.applied = false and a.llc_id = b.llc_id and a.period_start <= b.period_end
     and exists (select 1 from disbursement_entry e where e.batch_id = p_batch_id and e.staff_id = a.staff_id);
  GET DIAGNOSTICS v_adjustments = ROW_COUNT;

  for rec in select la.loan_id, la.staff_id, la.amount
             from public.get_period_loan_attachment(b.period_start, b.period_end) la
             where la.attached_llc_id = b.llc_id
               and exists (select 1 from disbursement_entry e where e.batch_id = p_batch_id and e.staff_id = la.staff_id)
  loop
    insert into staff_loan_installment (loan_id, staff_id, period_start, period_end, amount, batch_id, notes)
    select rec.loan_id, rec.staff_id, b.period_start, b.period_end, rec.amount, p_batch_id,
           'Recorded on close of the ' || b.llc_id || ' payout run'
     where not exists (select 1 from staff_loan_installment i
                       where i.loan_id = rec.loan_id and i.period_start = b.period_start and i.period_end = b.period_end);
    if FOUND then
      v_installments := v_installments + 1;
      update staff_loan l set installments_paid = l.installments_paid + 1,
        balance_remaining = l.balance_remaining - rec.amount,
        status = case when l.balance_remaining - rec.amount <= 0 then 'paid' else l.status end,
        updated_at = now() where l.id = rec.loan_id;
    end if;
  end loop;

  select count(*) into v_runs_left from disbursement_batch x
   where x.period_start = b.period_start and x.period_end = b.period_end
     and x.status in ('draft','approved','paid');
  if v_runs_left = 0 then
    update pay_period p set status = 'closed'
     where p.period_start = b.period_start and p.period_end = b.period_end and p.status <> 'closed';
    GET DIAGNOSTICS v_periods_updated = ROW_COUNT; v_period_closed := v_periods_updated > 0;
  end if;

  return jsonb_build_object('ok', true, 'batch_id', p_batch_id, 'status', 'closed',
    'adjustments_applied', v_adjustments, 'loan_installments_recorded', v_installments,
    'pay_period_closed', v_period_closed);
end; $function$;

-- ---------------------------------------------------------------------------
-- void_contractor_payment — a restored balance must be collectable again
-- ---------------------------------------------------------------------------
-- ⚠️ A REAL DEFECT, found while tracing what happens to a loan when a payment
-- is unwound. The void reverses the installment correctly — it deletes the
-- staff_loan_installment row, adds the amount back to balance_remaining and
-- decrements installments_paid — and then tries to reopen the loan with:
--
--     status = CASE WHEN status = 'paid_off' THEN 'active' ELSE status END
--
-- Nothing in this database ever writes 'paid_off'. The value written when a
-- loan is cleared is 'paid' — by payout_run_close ("status = case when
-- l.balance_remaining - rec.amount <= 0 then 'paid'") and by
-- record_contractor_payment. So the branch never fires: the balance comes back
-- but the loan stays 'paid', and get_period_payout_preview only ever offers a
-- loan whose status is 'active'. Voiding the payment that cleared a loan
-- therefore restores the debt and quietly stops collecting it, for good.
--
-- The status CHECK added in 20260905120000 makes 'paid_off' unwritable as well
-- as unwritten, so this is corrected to the value that is actually used, and
-- widened slightly: the loan reopens whenever the restored balance is above
-- zero and the loan was not deliberately written off. A written-off loan stays
-- written off — forgiving a debt is a decision, and a void of an unrelated
-- payment does not reverse it. The void still adds the reversed installment back
-- to that loan's balance, because a void must undo what the payment did and
-- swallowing the amount would be worse; the loan then reads as written off WITH
-- a balance, which the reconciliation on the loan screen states plainly rather
-- than hiding.
--
-- Everything else in this function is carried over verbatim from the live
-- definition: the check-register void, the ledger row, the timecard revert, the
-- adjustment un-apply, the dry-run rollback and the returned jsonb.
CREATE OR REPLACE FUNCTION public.void_contractor_payment(
  p_payment_id uuid, p_reason text, p_dry_run boolean DEFAULT true)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_pay          contractor_payment%ROWTYPE;
  v_reason       text;
  v_tc_reverted  int := 0;
  v_adj_unapplied int := 0;
  v_inst_amount  numeric;
  v_inst_removed boolean := false;
  v_result       jsonb;
BEGIN
  IF NOT public.can_run_payout() THEN
    RAISE EXCEPTION 'Not authorized to void contractor payments';
  END IF;

  v_reason := NULLIF(btrim(COALESCE(p_reason, '')), '');
  IF v_reason IS NULL THEN
    RETURN jsonb_build_object('ok', false,
      'error', 'A void needs a typed reason — it is the only record of why the money moved back.');
  END IF;

  SELECT * INTO v_pay FROM contractor_payment WHERE id = p_payment_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'That payment no longer exists.');
  END IF;
  IF v_pay.status = 'voided' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'That payment is already voided.');
  END IF;

  BEGIN
  IF v_pay.check_register_id IS NOT NULL THEN
    UPDATE check_register
       SET status        = 'void',
           voided_at     = now(),
           voided_reason = v_reason
     WHERE id = v_pay.check_register_id
       AND status <> 'void';
  END IF;

  UPDATE contractor_payment
     SET status = 'voided',
         notes  = btrim(COALESCE(notes, '') || ' — VOIDED: ' || v_reason)
   WHERE id = p_payment_id
     AND status <> 'voided';

  IF v_pay.covered_timecard_ids IS NOT NULL THEN
    UPDATE timecard SET status = 'approved'
     WHERE id = ANY(v_pay.covered_timecard_ids) AND status = 'paid';
    GET DIAGNOSTICS v_tc_reverted = ROW_COUNT;
  END IF;

  IF v_pay.applied_adjustment_ids IS NOT NULL THEN
    UPDATE staff_payroll_adjustment
       SET applied = false, applied_at = NULL
     WHERE id = ANY(v_pay.applied_adjustment_ids) AND applied;
    GET DIAGNOSTICS v_adj_unapplied = ROW_COUNT;
  END IF;

  IF v_pay.loan_installment_id IS NOT NULL THEN
    DELETE FROM staff_loan_installment
     WHERE id = v_pay.loan_installment_id
     RETURNING amount INTO v_inst_amount;
    IF v_inst_amount IS NOT NULL THEN
      v_inst_removed := true;
      UPDATE staff_loan
         SET balance_remaining = balance_remaining + v_inst_amount,
             installments_paid = GREATEST(installments_paid - 1, 0),
             -- THE FIX. Was: WHEN status = 'paid_off', a value nothing writes.
             status = CASE WHEN status = 'paid' AND balance_remaining + v_inst_amount > 0
                           THEN 'active' ELSE status END,
             updated_at = now()
       WHERE id = v_pay.loan_id;
    END IF;
  END IF;

    v_result := jsonb_build_object(
      'ok', true,
      'dry_run', p_dry_run,
      'action', CASE WHEN p_dry_run THEN 'would void' ELSE 'voided' END,
      'payment_id', p_payment_id,
      'check_register_id', v_pay.check_register_id,
      'reason', v_reason,
      'net_reversed', v_pay.net_amount,
      'timecards_reverted', v_tc_reverted,
      'adjustments_unapplied', v_adj_unapplied,
      'loan_installment_reversed', v_inst_removed,
      'loan_amount_restored', COALESCE(v_inst_amount, 0));

    IF p_dry_run THEN
      RAISE EXCEPTION USING errcode = 'PAYUI', message = 'dry_run_rollback';
    END IF;
  EXCEPTION
    WHEN sqlstate 'PAYUI' THEN
      NULL;
  END;

  RETURN v_result;
END;
$function$;

NOTIFY pgrst, 'reload schema';
