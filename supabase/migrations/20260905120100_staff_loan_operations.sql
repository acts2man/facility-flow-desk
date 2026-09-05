-- The operations behind the Loans screen: create, pause, resume, change the
-- installment, record an outside repayment, write off — and the reads that
-- render a loan.
--
-- ── ONE RULE RUNS THROUGH ALL OF THIS ──────────────────────────────────────
-- HISTORY IS NEVER REWRITTEN. staff_loan_installment rows are facts about
-- money that already moved. Nothing in this file updates or deletes one.
-- Changing the installment amount changes what FUTURE periods will take and
-- nothing else; pausing stops future periods; writing off forgives what is left
-- and leaves every past deduction exactly where it is.
--
-- Every write records who did it and when, in staff_loan_event.

-- ---------------------------------------------------------------------------
-- 0. Who may change a loan
-- ---------------------------------------------------------------------------
-- The same predicate the payout runs use (assert_payout_run_access). A loan
-- moves money out of a company and takes it back off a contractor's payout, so
-- it is finance, not scheduling. Defence in depth: /loans is also in
-- PAYROLL_PATHS and behind PayrollAccessGuard, and those two tiers are NOT the
-- same — somebody who can see the screen but cannot move money gets a clear
-- refusal here rather than a partial write.
CREATE OR REPLACE FUNCTION public.assert_loan_write_access()
RETURNS void
LANGUAGE plpgsql STABLE
SET search_path TO 'public'
AS $$
begin
  if not public.has_finance_access() then
    raise exception 'Not authorized to change worker loans' using errcode = '42501';
  end if;
end;
$$;

GRANT EXECUTE ON FUNCTION public.assert_loan_write_access() TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 1. CREATE
-- ---------------------------------------------------------------------------
-- The lending company is REQUIRED here, unlike the column, which stays nullable
-- for the four loans that predate it. That asymmetry is the point: existing
-- rows are not guessed at, and no new row is allowed to repeat the mistake.
CREATE OR REPLACE FUNCTION public.staff_loan_create(
  p_staff_id           uuid,
  p_llc_id             text,
  p_principal          numeric,
  p_installment_amount numeric,
  p_total_installments int,
  p_advanced_on        date    DEFAULT NULL,
  p_advance_method     text    DEFAULT NULL,
  p_advance_reference  text    DEFAULT NULL,
  p_first_period_start date    DEFAULT NULL,
  p_first_period_end   date    DEFAULT NULL,
  p_description        text    DEFAULT NULL,
  p_notes              text    DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO 'public'
AS $$
declare v_id uuid; v_llc_name text; v_worker text;
begin
  perform public.assert_loan_write_access();

  select btrim(coalesce(s.first_name,'') || ' ' || coalesce(s.last_name,''))
    into v_worker from staff s where s.id = p_staff_id;
  if v_worker is null then
    return jsonb_build_object('ok', false, 'error', 'That worker no longer exists.');
  end if;

  if p_llc_id is null or btrim(p_llc_id) = '' then
    return jsonb_build_object('ok', false, 'error',
      'Say which company advanced the money. The repayment comes back to it.');
  end if;
  select l.name into v_llc_name from llc l where l.llc_id = p_llc_id;
  if v_llc_name is null then
    return jsonb_build_object('ok', false, 'error', 'That lending company was not found.');
  end if;

  if coalesce(p_principal, 0) <= 0 then
    return jsonb_build_object('ok', false, 'error', 'The amount advanced must be more than zero.');
  end if;
  if coalesce(p_installment_amount, 0) <= 0 then
    return jsonb_build_object('ok', false, 'error', 'The installment amount must be more than zero.');
  end if;
  if coalesce(p_total_installments, 0) < 1 then
    return jsonb_build_object('ok', false, 'error', 'A loan needs at least one installment.');
  end if;
  -- An installment bigger than the whole advance is always a typo, and it would
  -- take more off the next payout than the worker ever borrowed.
  if p_installment_amount > p_principal then
    return jsonb_build_object('ok', false, 'error',
      'The installment is larger than the amount advanced.');
  end if;
  if (p_first_period_start is null) <> (p_first_period_end is null) then
    return jsonb_build_object('ok', false, 'error',
      'A first pay period needs both a start and an end date.');
  end if;
  if p_first_period_start is not null and not exists (
        select 1 from pay_period pp
         where pp.period_start = p_first_period_start and pp.period_end = p_first_period_end) then
    return jsonb_build_object('ok', false, 'error',
      'That is not a pay period on the calendar.');
  end if;
  if p_advance_method is not null
     and p_advance_method not in ('check','ach','zelle','cash','other') then
    return jsonb_build_object('ok', false, 'error', 'That is not a payment method this system records.');
  end if;

  insert into staff_loan (
    staff_id, llc_id, description, original_principal, installment_amount,
    total_installments, installments_paid, balance_remaining, status, notes,
    advanced_on, advance_method, advance_reference,
    first_period_start, first_period_end, created_by)
  values (
    p_staff_id, p_llc_id, nullif(btrim(coalesce(p_description,'')), ''),
    p_principal, p_installment_amount, p_total_installments, 0, p_principal,
    'active', nullif(btrim(coalesce(p_notes,'')), ''),
    p_advanced_on, p_advance_method, nullif(btrim(coalesce(p_advance_reference,'')), ''),
    p_first_period_start, p_first_period_end, auth.uid())
  returning id into v_id;

  insert into staff_loan_event (loan_id, event_type, actor_id, amount, to_value, details)
  values (v_id, 'created', auth.uid(), p_principal, 'active',
          jsonb_build_object('llc_id', p_llc_id, 'llc_name', v_llc_name,
                             'installment_amount', p_installment_amount,
                             'total_installments', p_total_installments,
                             'advanced_on', p_advanced_on,
                             'advance_method', p_advance_method,
                             'first_period_start', p_first_period_start));

  return jsonb_build_object('ok', true, 'loan_id', v_id, 'worker', v_worker,
                            'llc_name', v_llc_name, 'balance_remaining', p_principal);
end;
$$;

-- ---------------------------------------------------------------------------
-- 2. PAUSE / RESUME
-- ---------------------------------------------------------------------------
-- Pausing is what stops the next payout run taking an installment: the preview
-- and get_period_loan_attachment both filter on status = 'active'. It changes
-- no balance and no history.
CREATE OR REPLACE FUNCTION public.staff_loan_pause(p_loan_id uuid, p_reason text)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO 'public'
AS $$
declare v staff_loan%ROWTYPE;
begin
  perform public.assert_loan_write_access();
  select * into v from staff_loan where id = p_loan_id for update;
  if not found then return jsonb_build_object('ok', false, 'error', 'That loan no longer exists.'); end if;
  if v.status <> 'active' then
    return jsonb_build_object('ok', false, 'error',
      format('That loan is %s, so there is nothing to pause.', v.status));
  end if;
  if nullif(btrim(coalesce(p_reason,'')), '') is null then
    return jsonb_build_object('ok', false, 'error', 'Say why the loan is being paused.');
  end if;

  update staff_loan
     set status = 'paused', paused_at = now(), paused_by = auth.uid(),
         pause_reason = btrim(p_reason), updated_at = now()
   where id = p_loan_id;

  insert into staff_loan_event (loan_id, event_type, actor_id, from_value, to_value, reason)
  values (p_loan_id, 'paused', auth.uid(), 'active', 'paused', btrim(p_reason));

  return jsonb_build_object('ok', true, 'loan_id', p_loan_id, 'status', 'paused');
end;
$$;

CREATE OR REPLACE FUNCTION public.staff_loan_resume(p_loan_id uuid, p_note text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO 'public'
AS $$
declare v staff_loan%ROWTYPE;
begin
  perform public.assert_loan_write_access();
  select * into v from staff_loan where id = p_loan_id for update;
  if not found then return jsonb_build_object('ok', false, 'error', 'That loan no longer exists.'); end if;
  if v.status <> 'paused' then
    return jsonb_build_object('ok', false, 'error',
      format('That loan is %s, not paused.', v.status));
  end if;
  -- Resuming a loan with nothing left to collect would put it back in front of
  -- the payout engine for an installment that is not owed.
  if v.balance_remaining <= 0 then
    return jsonb_build_object('ok', false, 'error',
      'Nothing is left owing on that loan, so resuming deductions would take money that is not owed.');
  end if;

  update staff_loan
     set status = 'active', paused_at = null, paused_by = null, pause_reason = null,
         updated_at = now()
   where id = p_loan_id;

  insert into staff_loan_event (loan_id, event_type, actor_id, from_value, to_value, reason)
  values (p_loan_id, 'resumed', auth.uid(), 'paused', 'active',
          nullif(btrim(coalesce(p_note,'')), ''));

  return jsonb_build_object('ok', true, 'loan_id', p_loan_id, 'status', 'active');
end;
$$;

-- ---------------------------------------------------------------------------
-- 3. CHANGE THE INSTALLMENT — FUTURE PERIODS ONLY
-- ---------------------------------------------------------------------------
-- This updates ONE column and writes ONE event. It does not touch
-- staff_loan_installment, installments_paid or balance_remaining, and there is
-- no code path here that could: a past deduction is a fact about money that
-- already came off somebody's pay. The previous figure survives in the event's
-- from_value, which is the only place it exists after this runs.
CREATE OR REPLACE FUNCTION public.staff_loan_set_installment(
  p_loan_id uuid, p_new_amount numeric, p_reason text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO 'public'
AS $$
declare v staff_loan%ROWTYPE;
begin
  perform public.assert_loan_write_access();
  select * into v from staff_loan where id = p_loan_id for update;
  if not found then return jsonb_build_object('ok', false, 'error', 'That loan no longer exists.'); end if;
  if v.status not in ('active','paused') then
    return jsonb_build_object('ok', false, 'error',
      format('That loan is %s — there are no future deductions to change.', v.status));
  end if;
  if coalesce(p_new_amount, 0) <= 0 then
    return jsonb_build_object('ok', false, 'error', 'The installment amount must be more than zero.');
  end if;
  if p_new_amount > v.balance_remaining then
    return jsonb_build_object('ok', false, 'error',
      format('That installment ($%s) is more than the balance ($%s).',
             to_char(p_new_amount, 'FM999999990.00'),
             to_char(v.balance_remaining, 'FM999999990.00')));
  end if;
  if p_new_amount = v.installment_amount then
    return jsonb_build_object('ok', false, 'error', 'That is already the installment amount.');
  end if;

  update staff_loan
     set installment_amount = p_new_amount, updated_at = now()
   where id = p_loan_id;

  insert into staff_loan_event (loan_id, event_type, actor_id, amount, from_value, to_value, reason, details)
  values (p_loan_id, 'installment_changed', auth.uid(), p_new_amount,
          to_char(v.installment_amount, 'FM999999990.00'),
          to_char(p_new_amount, 'FM999999990.00'),
          nullif(btrim(coalesce(p_reason,'')), ''),
          jsonb_build_object('applies_from', 'the next pay period not already deducted',
                             'installments_already_taken',
                             (select count(*) from staff_loan_installment i where i.loan_id = p_loan_id)));

  return jsonb_build_object('ok', true, 'loan_id', p_loan_id,
                            'installment_amount', p_new_amount,
                            'previous_installment_amount', v.installment_amount);
end;
$$;

-- ---------------------------------------------------------------------------
-- 4. RECORD AN OUTSIDE CASH PAYMENT
-- ---------------------------------------------------------------------------
-- Money the worker handed back directly — it never touched a payout, so it is
-- NOT an installment and does not move installments_paid. It reduces the
-- balance, which is what the payout engine reads, so the next deduction is
-- capped against the smaller figure (see 20260905120200).
CREATE OR REPLACE FUNCTION public.staff_loan_record_cash_payment(
  p_loan_id   uuid,
  p_amount    numeric,
  p_paid_on   date,
  p_method    text DEFAULT 'cash',
  p_reference text DEFAULT NULL,
  p_note      text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO 'public'
AS $$
declare v staff_loan%ROWTYPE; v_new_balance numeric; v_status text; v_payment_id uuid;
begin
  perform public.assert_loan_write_access();
  select * into v from staff_loan where id = p_loan_id for update;
  if not found then return jsonb_build_object('ok', false, 'error', 'That loan no longer exists.'); end if;
  if v.status = 'written_off' then
    return jsonb_build_object('ok', false, 'error',
      'That loan was written off. Recording a repayment against it would contradict the write-off.');
  end if;
  if coalesce(p_amount, 0) <= 0 then
    return jsonb_build_object('ok', false, 'error', 'The payment must be more than zero.');
  end if;
  if p_amount > v.balance_remaining then
    return jsonb_build_object('ok', false, 'error',
      format('That payment ($%s) is more than the balance ($%s).',
             to_char(p_amount, 'FM999999990.00'),
             to_char(v.balance_remaining, 'FM999999990.00')));
  end if;
  if p_paid_on is null then
    return jsonb_build_object('ok', false, 'error', 'Say what date the money came in.');
  end if;
  if p_paid_on > (now() at time zone 'America/Los_Angeles')::date then
    return jsonb_build_object('ok', false, 'error', 'That date is in the future.');
  end if;
  if p_method is not null and p_method not in ('check','ach','zelle','cash','other') then
    return jsonb_build_object('ok', false, 'error', 'That is not a payment method this system records.');
  end if;

  v_new_balance := v.balance_remaining - p_amount;
  v_status := case when v_new_balance = 0 then 'paid' else v.status end;

  insert into staff_loan_payment (loan_id, amount, kind, counts_toward_balance,
                                  paid_on, method, reference, deducted_via, note, recorded_by)
  values (p_loan_id, p_amount, 'outside_cash', true, p_paid_on,
          coalesce(p_method, 'cash'), nullif(btrim(coalesce(p_reference,'')), ''),
          'Paid directly by the worker', nullif(btrim(coalesce(p_note,'')), ''), auth.uid())
  returning id into v_payment_id;

  update staff_loan
     set balance_remaining = v_new_balance, status = v_status, updated_at = now()
   where id = p_loan_id;

  insert into staff_loan_event (loan_id, event_type, actor_id, amount, from_value, to_value, reason, details)
  values (p_loan_id, 'cash_payment_recorded', auth.uid(), p_amount,
          to_char(v.balance_remaining, 'FM999999990.00'),
          to_char(v_new_balance, 'FM999999990.00'),
          nullif(btrim(coalesce(p_note,'')), ''),
          jsonb_build_object('payment_id', v_payment_id, 'paid_on', p_paid_on,
                             'method', coalesce(p_method,'cash'), 'reference', p_reference));

  return jsonb_build_object('ok', true, 'loan_id', p_loan_id, 'payment_id', v_payment_id,
                            'balance_remaining', v_new_balance, 'status', v_status);
end;
$$;

-- ---------------------------------------------------------------------------
-- 5. WRITE OFF
-- ---------------------------------------------------------------------------
-- Forgives what is still owed. The forgiven figure is kept in
-- written_off_amount rather than left in balance_remaining, so no screen and no
-- payout run treats it as collectable, and the amount forgiven is still legible
-- afterwards. Past deductions are untouched.
CREATE OR REPLACE FUNCTION public.staff_loan_write_off(p_loan_id uuid, p_reason text)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO 'public'
AS $$
declare v staff_loan%ROWTYPE;
begin
  perform public.assert_loan_write_access();
  select * into v from staff_loan where id = p_loan_id for update;
  if not found then return jsonb_build_object('ok', false, 'error', 'That loan no longer exists.'); end if;
  if v.status = 'written_off' then
    return jsonb_build_object('ok', false, 'error', 'That loan has already been written off.');
  end if;
  if v.balance_remaining <= 0 then
    return jsonb_build_object('ok', false, 'error',
      'Nothing is owed on that loan, so there is nothing to write off.');
  end if;
  if nullif(btrim(coalesce(p_reason,'')), '') is null then
    return jsonb_build_object('ok', false, 'error', 'A write-off needs a reason.');
  end if;

  update staff_loan
     set status = 'written_off',
         written_off_amount = v.balance_remaining,
         balance_remaining = 0,
         written_off_at = now(), written_off_by = auth.uid(),
         write_off_reason = btrim(p_reason),
         updated_at = now()
   where id = p_loan_id;

  insert into staff_loan_event (loan_id, event_type, actor_id, amount, from_value, to_value, reason)
  values (p_loan_id, 'written_off', auth.uid(), v.balance_remaining, v.status, 'written_off', btrim(p_reason));

  return jsonb_build_object('ok', true, 'loan_id', p_loan_id, 'status', 'written_off',
                            'written_off_amount', v.balance_remaining);
end;
$$;

-- ---------------------------------------------------------------------------
-- 6. READS
-- ---------------------------------------------------------------------------
-- Every read resolves the company BY NAME. No screen in this feature renders a
-- bare LLC-00NN.
--
-- Each read also returns the RECONCILIATION, computed rather than assumed:
--   installment_rows / installments_sum   what the installment ledger says
--   cash_payments_sum                     outside repayments that count
--   expected_balance                      principal - repaid - written off
--   balance_matches / counter_matches     whether the stored figures agree
--
-- Pene Rokovada's loan is why. Its counter and its installment ledger happen to
-- agree today (both zero), but nothing in the schema makes them agree, they were
-- kept in step by hand, and the screen says so on the row rather than picking a
-- winner. All arithmetic is numeric — no floats anywhere near a balance.

CREATE OR REPLACE FUNCTION public.get_staff_loans_detail(p_staff_id uuid)
RETURNS TABLE (
  id uuid, staff_id uuid, worker text, description text,
  llc_id text, llc_name text,
  original_principal numeric, installment_amount numeric,
  total_installments int, installments_paid int, balance_remaining numeric,
  status text, notes text,
  advanced_on date, advance_method text, advance_reference text,
  first_period_start date, first_period_end date,
  paused_at timestamptz, pause_reason text,
  written_off_at timestamptz, write_off_reason text, written_off_amount numeric,
  created_at timestamptz,
  installment_rows int, installments_sum numeric, cash_payments_sum numeric,
  legacy_payments_sum numeric,
  expected_balance numeric, balance_matches boolean, counter_matches boolean,
  next_period_start date, next_period_end date, next_pay_date date,
  next_deduction numeric
)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path TO 'public'
AS $$
  select l.id, l.staff_id,
         btrim(coalesce(s.first_name,'') || ' ' || coalesce(s.last_name,'')),
         l.description, l.llc_id, coalesce(c.name, l.llc_id),
         l.original_principal, l.installment_amount, l.total_installments,
         l.installments_paid, l.balance_remaining, l.status, l.notes,
         l.advanced_on, l.advance_method, l.advance_reference,
         l.first_period_start, l.first_period_end,
         l.paused_at, l.pause_reason,
         l.written_off_at, l.write_off_reason, l.written_off_amount,
         l.created_at,
         agg.n, agg.taken, agg.cash, agg.legacy,
         l.original_principal - agg.taken - agg.cash - coalesce(l.written_off_amount, 0),
         (l.original_principal - agg.taken - agg.cash - coalesce(l.written_off_amount, 0))
           = l.balance_remaining,
         l.installments_paid = agg.n,
         nxt.period_start, nxt.period_end, nxt.pay_date,
         case when nxt.period_start is null then null
              else least(l.installment_amount, l.balance_remaining) end
  from staff_loan l
  join staff s on s.id = l.staff_id
  left join llc c on c.llc_id = l.llc_id
  cross join lateral (
    select
      (select count(*)::int from staff_loan_installment i where i.loan_id = l.id) as n,
      (select coalesce(sum(i.amount), 0) from staff_loan_installment i where i.loan_id = l.id) as taken,
      (select coalesce(sum(p.amount), 0) from staff_loan_payment p
        where p.loan_id = l.id and p.counts_toward_balance) as cash,
      (select coalesce(sum(p.amount), 0) from staff_loan_payment p
        where p.loan_id = l.id and not p.counts_toward_balance) as legacy
  ) agg
  left join lateral (
    select pp.period_start, pp.period_end, pp.pay_date
    from pay_period pp
    where l.status = 'active' and l.balance_remaining > 0
      and pp.period_end >= (now() at time zone 'America/Los_Angeles')::date
      and pp.period_start >= coalesce(l.first_period_start, pp.period_start)
      and not exists (select 1 from staff_loan_installment i
                       where i.loan_id = l.id
                         and i.period_start = pp.period_start
                         and i.period_end = pp.period_end)
    order by pp.period_start
    limit 1
  ) nxt on true
  where l.staff_id = p_staff_id
  order by (l.status = 'active') desc, l.created_at desc;
$$;

COMMENT ON FUNCTION public.get_staff_loans_detail(uuid) IS
  'One worker''s loans with the lending company by name, the lifecycle fields and '
  'the reconciliation between the stored balance/counter and the installment '
  'ledger. SECURITY DEFINER for the same reason get_staff_payment_history is: the '
  'staff profile is payroll-gated in the app but the reader may not hold finance '
  'access, and this exposes exactly one worker''s rows.';

-- Every loan, every company — the Payroll list.
CREATE OR REPLACE FUNCTION public.get_loans_overview(
  p_llc_id text DEFAULT NULL, p_status text DEFAULT NULL)
RETURNS TABLE (
  id uuid, staff_id uuid, worker text, staff_status text,
  llc_id text, llc_name text, description text,
  original_principal numeric, installment_amount numeric,
  total_installments int, installments_paid int, balance_remaining numeric,
  status text, advanced_on date, created_at timestamptz,
  installment_rows int, installments_sum numeric, cash_payments_sum numeric,
  expected_balance numeric, balance_matches boolean, counter_matches boolean,
  next_period_start date, next_period_end date, next_pay_date date,
  next_deduction numeric
)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path TO 'public'
AS $$
  select l.id, l.staff_id,
         btrim(coalesce(s.first_name,'') || ' ' || coalesce(s.last_name,'')),
         s.status,
         l.llc_id, coalesce(c.name, l.llc_id), l.description,
         l.original_principal, l.installment_amount, l.total_installments,
         l.installments_paid, l.balance_remaining, l.status, l.advanced_on, l.created_at,
         agg.n, agg.taken, agg.cash,
         l.original_principal - agg.taken - agg.cash - coalesce(l.written_off_amount, 0),
         (l.original_principal - agg.taken - agg.cash - coalesce(l.written_off_amount, 0))
           = l.balance_remaining,
         l.installments_paid = agg.n,
         nxt.period_start, nxt.period_end, nxt.pay_date,
         case when nxt.period_start is null then null
              else least(l.installment_amount, l.balance_remaining) end
  from staff_loan l
  join staff s on s.id = l.staff_id
  left join llc c on c.llc_id = l.llc_id
  cross join lateral (
    select
      (select count(*)::int from staff_loan_installment i where i.loan_id = l.id) as n,
      (select coalesce(sum(i.amount), 0) from staff_loan_installment i where i.loan_id = l.id) as taken,
      (select coalesce(sum(p.amount), 0) from staff_loan_payment p
        where p.loan_id = l.id and p.counts_toward_balance) as cash
  ) agg
  left join lateral (
    select pp.period_start, pp.period_end, pp.pay_date
    from pay_period pp
    where l.status = 'active' and l.balance_remaining > 0
      and pp.period_end >= (now() at time zone 'America/Los_Angeles')::date
      and pp.period_start >= coalesce(l.first_period_start, pp.period_start)
      and not exists (select 1 from staff_loan_installment i
                       where i.loan_id = l.id
                         and i.period_start = pp.period_start
                         and i.period_end = pp.period_end)
    order by pp.period_start
    limit 1
  ) nxt on true
  -- A NULL llc_id is NEVER silently dropped by the company filter. It is the
  -- loan whose repayment lands on whichever company gave the worker the most
  -- days, which is exactly the row an operator filtering by company needs to
  -- see; it is flagged on screen rather than hidden.
  where (p_llc_id is null or l.llc_id = p_llc_id or l.llc_id is null)
    and (p_status is null or l.status = p_status)
  order by (l.status = 'active') desc, l.balance_remaining desc, 3;
$$;

COMMENT ON FUNCTION public.get_loans_overview(text, text) IS
  'Every worker loan across every company, for the Payroll loans list. Companies '
  'come back BY NAME. A loan with no lending company set is returned by the '
  'company filter as well, never dropped — it is the one an operator most needs '
  'to find.';

-- The repayment schedule for ONE loan: what was taken, what is still to come,
-- and a running balance that only ever moves on money that actually counts.
CREATE OR REPLACE FUNCTION public.get_loan_schedule(p_loan_id uuid)
RETURNS TABLE (
  seq int, row_kind text, event_date date,
  period_start date, period_end date, pay_date date,
  scheduled numeric, deducted numeric, counted boolean,
  balance_after numeric,
  batch_id uuid, batch_llc_id text, batch_llc_name text, batch_status text,
  ref_id uuid, note text
)
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path TO 'public'
AS $$
declare
  l staff_loan%ROWTYPE;
  v_running numeric;
  v_remaining numeric;
  v_seq int := 0;
  v_take numeric;
  r record;
  v_guard int := 0;
begin
  select * into l from staff_loan where id = p_loan_id;
  if not found then return; end if;

  -- Row 0: the advance. The running balance starts at the full principal, so
  -- every later row can be read as "and then this happened".
  v_seq := v_seq + 1;
  v_running := l.original_principal;
  seq := v_seq; row_kind := 'advance';
  event_date := coalesce(l.advanced_on, l.created_at::date);
  period_start := null; period_end := null; pay_date := null;
  scheduled := null; deducted := null; counted := true;
  balance_after := v_running;
  batch_id := null; batch_llc_id := null; batch_llc_name := null; batch_status := null;
  ref_id := l.id;
  note := case when l.advanced_on is null
               then 'Advanced before this screen existed — the exact date was never recorded.'
               else null end;
  return next;

  -- Everything that has already happened, in the order it happened. Legacy
  -- staff_loan_payment rows appear but do NOT move the balance (counted =
  -- false); see 20260905120000 for why counting them would double-count.
  for r in
    select 'installment'::text as kind,
           i.taken_on as ev, i.period_start as ps, i.period_end as pe,
           i.amount as amt, true as cnt, i.id as rid, i.notes as nt,
           i.batch_id as bid
      from staff_loan_installment i where i.loan_id = p_loan_id
    union all
    select case when p.counts_toward_balance then 'cash_payment' else 'legacy_deduction' end,
           coalesce(p.paid_on, p.pay_period_end, p.created_at::date), null::date, null::date,
           p.amount, p.counts_toward_balance, p.id,
           btrim(concat_ws(' · ', p.deducted_via, p.reference, p.note)), null::uuid
      from staff_loan_payment p where p.loan_id = p_loan_id
    union all
    -- The write-off, if there is one. A SELECT with no FROM and a WHERE that
    -- reads the loan record already in hand: one row when the loan was written
    -- off, no rows otherwise.
    select 'write_off', l.written_off_at::date, null::date, null::date,
           l.written_off_amount, true, l.id, l.write_off_reason, null::uuid
     where l.written_off_at is not null
    order by 2, 1
  loop
    v_seq := v_seq + 1;
    if r.cnt then v_running := v_running - r.amt; end if;
    seq := v_seq; row_kind := r.kind; event_date := r.ev;
    period_start := r.ps; period_end := r.pe;
    select pp.pay_date into pay_date from pay_period pp
      where pp.period_start = r.ps and pp.period_end = r.pe;
    scheduled := null; deducted := r.amt; counted := r.cnt;
    balance_after := v_running;
    batch_id := r.bid; ref_id := r.rid; note := nullif(r.nt, '');
    if r.bid is not null then
      select b.llc_id, coalesce(c.name, b.llc_id), b.status
        into batch_llc_id, batch_llc_name, batch_status
        from disbursement_batch b left join llc c on c.llc_id = b.llc_id
       where b.id = r.bid;
    else
      batch_llc_id := null; batch_llc_name := null; batch_status := null;
    end if;
    return next;
  end loop;

  -- What is still to come. Projected from staff_loan.balance_remaining — NOT
  -- from the running total above — because balance_remaining is the column
  -- get_period_payout_preview actually reads when it decides what to deduct.
  -- Where the two disagree, the schedule shows the engine's view and the
  -- reconciliation on the loan header says the two disagree.
  v_remaining := l.balance_remaining;
  if l.status in ('active','paused') and v_remaining > 0 then
    for r in
      select pp.period_start ps, pp.period_end pe, pp.pay_date pd
        from pay_period pp
       where pp.period_end >= (now() at time zone 'America/Los_Angeles')::date
         and pp.period_start >= coalesce(l.first_period_start, pp.period_start)
         and not exists (select 1 from staff_loan_installment i
                          where i.loan_id = p_loan_id
                            and i.period_start = pp.period_start
                            and i.period_end = pp.period_end)
       order by pp.period_start
    loop
      exit when v_remaining <= 0;
      v_guard := v_guard + 1;
      exit when v_guard > 60;   -- a plan longer than two years is a data problem

      -- The last installment is whatever is LEFT, never the full installment
      -- amount. Taking the full amount off a smaller balance would collect more
      -- than the worker borrowed.
      v_take := least(l.installment_amount, v_remaining);
      v_remaining := v_remaining - v_take;
      v_seq := v_seq + 1;
      seq := v_seq; row_kind := 'scheduled';
      event_date := r.pd; period_start := r.ps; period_end := r.pe; pay_date := r.pd;
      scheduled := v_take; deducted := null; counted := false;
      balance_after := v_remaining;
      batch_id := null; batch_llc_id := null; batch_llc_name := null; batch_status := null;
      ref_id := null;
      note := case when l.status = 'paused'
                   then 'Paused — this period will NOT be deducted until the loan is resumed.'
                   else null end;
      return next;
    end loop;
  end if;
end;
$$;

COMMENT ON FUNCTION public.get_loan_schedule(uuid) IS
  'One row per event on a loan, oldest first: the advance, every installment '
  'actually deducted (with the payout run it came from, where that is known), '
  'outside repayments, a write-off, then the projected future pay periods. '
  'balance_after is a running balance that only moves on rows where counted is '
  'true. Future rows are projected from staff_loan.balance_remaining because '
  'that is the column the payout engine reads.';

CREATE OR REPLACE FUNCTION public.get_loan_events(p_loan_id uuid)
RETURNS TABLE (
  id uuid, event_type text, occurred_at timestamptz, actor_name text,
  amount numeric, from_value text, to_value text, reason text, details jsonb)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path TO 'public'
AS $$
  select e.id, e.event_type, e.occurred_at,
         nullif(btrim(coalesce(up.first_name,'') || ' ' || coalesce(up.last_name,'')), ''),
         e.amount, e.from_value, e.to_value, e.reason, e.details
  from staff_loan_event e
  left join user_profile up on up.id = e.actor_id
  where e.loan_id = p_loan_id
  order by e.occurred_at desc, e.id;
$$;

GRANT EXECUTE ON FUNCTION public.staff_loan_create(uuid, text, numeric, numeric, int, date, text, text, date, date, text, text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.staff_loan_pause(uuid, text)                      TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.staff_loan_resume(uuid, text)                     TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.staff_loan_set_installment(uuid, numeric, text)   TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.staff_loan_record_cash_payment(uuid, numeric, date, text, text, text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.staff_loan_write_off(uuid, text)                  TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_staff_loans_detail(uuid)                      TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_loans_overview(text, text)                    TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_loan_schedule(uuid)                           TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_loan_events(uuid)                             TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';
