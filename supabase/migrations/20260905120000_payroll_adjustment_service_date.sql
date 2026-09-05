-- ============================================================================
-- An adjustment gets a DATE, and the office gets a three-period write window.
--
-- ── WHAT WAS MISSING ────────────────────────────────────────────────────────
-- staff_payroll_adjustment carries llc_id, amount, adjustment_type, days_count,
-- period_start, period_end, applied and applied_batch_id — and no date. An
-- adjustment is PERIOD-level only, so a Lyft deduction, a bonus or an extra day
-- cannot say WHICH day it was for, and a Contractor Payment Statement cannot
-- show it in line with the days worked. "Lyft/Uber ride — $26.96" against a
-- fortnight is not a record anybody can check.
--
-- ── service_date IS NULLABLE, DELIBERATELY ──────────────────────────────────
-- 30 rows exist today and none of them has a date. Backfilling one — the period
-- start, the created_at, the midpoint — would be inventing a fact about money
-- that has already been paid. NULL means "nobody recorded which day", which is
-- true, and every reader treats it exactly as it treats today's rows.
--
-- ── THE CHECK IS SAFE TO ADD VALIDATED ──────────────────────────────────────
-- `service_date IS NULL OR service_date BETWEEN period_start AND period_end`.
-- Every existing row has service_date NULL, so not one of them can violate it
-- and the table does not need NOT VALID. The UI enforces the same rule before
-- the write so the user sees a sentence rather than a constraint name.
--
-- ── THE WRITE WINDOW ────────────────────────────────────────────────────────
-- Payout lands the FRIDAY AFTER a pay period ends, so on any given day the
-- office legitimately needs to write to three periods:
--
--   last    — payout not yet run  → joins that payout normally
--           — payout already run  → supplemental (see the migration that
--                                   follows this one)
--   current — normal
--   next    — pre-staging a known bonus or deduction
--
-- get_adjustment_period_window() names those three and nothing else. "Current"
-- is NOT redefined here: it is current_open_pay_period(), the same definition
-- the timesheet-link trigger and check_missing_timesheet_links() already share.
-- Last and next are the neighbouring pay_period rows, READ rather than
-- computed — adding 14 days to a date would invent a window that the batch may
-- never run for, which is the same mistake getAdjustmentPeriods() already
-- refuses to make on the client.
--
-- Anything OLDER than last is still writable, but only through the client's
-- explicit "older period" path, which demands a reason. There is no server-side
-- period gate: an adjustment is money owed, and a settled period is exactly
-- when a late Lyft receipt turns up.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- 1. The column
-- ---------------------------------------------------------------------------
ALTER TABLE public.staff_payroll_adjustment
  ADD COLUMN IF NOT EXISTS service_date date;

COMMENT ON COLUMN public.staff_payroll_adjustment.service_date IS
  'The day this adjustment is FOR — the day of the Lyft ride, the shift the '
  'bonus recognises, the extra day being paid. NULL means nobody recorded one, '
  'which is the case for every row written before this column existed; a null '
  'date behaves exactly as it always did. When present it must fall inside '
  'period_start..period_end.';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.staff_payroll_adjustment'::regclass
       AND conname  = 'staff_payroll_adjustment_service_date_in_period'
  ) THEN
    ALTER TABLE public.staff_payroll_adjustment
      ADD CONSTRAINT staff_payroll_adjustment_service_date_in_period
      CHECK (service_date IS NULL
             OR (service_date >= period_start AND service_date <= period_end));
  END IF;
END $$;

-- Indexed ALONGSIDE staff_id, because every read of a dated adjustment is
-- "this worker, around this time" — the statement, the payout line, the
-- duplicate check. service_date alone would never be the leading column.
CREATE INDEX IF NOT EXISTS idx_spa_staff_service_date
  ON public.staff_payroll_adjustment (staff_id, service_date);

-- ---------------------------------------------------------------------------
-- 2. get_adjustment_period_window — last, current, next. Once.
-- ---------------------------------------------------------------------------
-- Returns at most three rows, slot = 'last' | 'current' | 'next', in that
-- order. No rows at all when there is no open pay period containing today —
-- which is a real condition the office has to fix, not something to paper over
-- by guessing a period.
--
-- runs_started counts the payout runs already built for that period across ALL
-- companies. It is what tells the form to say "this period's payout has already
-- gone out" before somebody dates an adjustment into it and wonders where the
-- money went. It is a count, never a block.
CREATE OR REPLACE FUNCTION public.get_adjustment_period_window()
RETURNS TABLE (
  slot         text,
  period_start date,
  period_end   date,
  lock_at      timestamptz,
  runs_started int
)
LANGUAGE sql
STABLE
SET search_path TO 'public'
AS $$
  WITH cur AS (
    -- THE one definition of "current". Not restated here.
    SELECT c.period_start, c.period_end, c.lock_at FROM current_open_pay_period() c
  ),
  win AS (
    SELECT 'current'::text AS slot, cur.period_start, cur.period_end, cur.lock_at, 2 AS ord
      FROM cur
    UNION ALL
    -- READ, not computed. The anchor lives in pay_cycle_setting and a period
    -- that does not exist is a period no batch will ever run for.
    SELECT 'last', p.period_start, p.period_end, p.lock_at, 1
      FROM cur
      JOIN LATERAL (
        SELECT pp.* FROM pay_period pp
         WHERE pp.period_end < cur.period_start
         ORDER BY pp.period_end DESC LIMIT 1) p ON true
    UNION ALL
    SELECT 'next', p.period_start, p.period_end, p.lock_at, 3
      FROM cur
      JOIN LATERAL (
        SELECT pp.* FROM pay_period pp
         WHERE pp.period_start > cur.period_end
         ORDER BY pp.period_start LIMIT 1) p ON true
  )
  SELECT w.slot, w.period_start, w.period_end, w.lock_at,
         (SELECT count(*)::int FROM disbursement_batch b
           WHERE b.period_start = w.period_start
             AND b.period_end   = w.period_end
             AND coalesce(b.status, '') IN ('draft','approved','paid','closed'))
    FROM win w
   ORDER BY w.ord;
$$;

COMMENT ON FUNCTION public.get_adjustment_period_window() IS
  'The three pay periods a payroll adjustment may be written to without a '
  'reason: last, current and next. "Current" is current_open_pay_period() — the '
  'single shared definition — and last/next are the neighbouring pay_period '
  'rows READ from the table, never computed by adding days. runs_started counts '
  'payout runs already built for that period; it warns, it never blocks. No '
  'rows when there is no open pay period containing today.';

GRANT EXECUTE ON FUNCTION public.get_adjustment_period_window() TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 3. create_extra_days_payout — the day path learns the date
-- ---------------------------------------------------------------------------
-- An Extra Days Payout is the case that needed a date most: "2 days" against a
-- fortnight names nothing, and the whole point of the row is to say which days
-- somebody is being paid for that they did not work.
--
-- p_service_date is APPENDED and defaults to NULL, so every existing caller
-- keeps working unchanged. It is validated against the period here as well as
-- in the browser — the CHECK would refuse it anyway, but a constraint violation
-- surfaces as an exception and this function's contract is a readable
-- {ok:false, error} the dialog can render next to the field.
--
-- ⚠️ A changed argument list makes an OVERLOAD, not a replacement. The old
-- seven-argument signature is DROPPED explicitly first. Dropping takes the ACL
-- with it, so the grant is re-issued below. Nothing else about this function
-- moves: the rate resolution, the 14-day ceiling, the required note, the
-- already-batched message and the returned shape are carried over verbatim.
DROP FUNCTION IF EXISTS public.create_extra_days_payout(uuid, text, numeric, text, date, date, text);

CREATE FUNCTION public.create_extra_days_payout(
  p_staff_id     uuid,
  p_llc_id       text,
  p_days         numeric,
  p_note         text,
  p_period_start date,
  p_period_end   date,
  p_created_by   text DEFAULT NULL::text,
  p_service_date date DEFAULT NULL::date
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
declare
  v_rate numeric; v_fac uuid; v_name text; v_amount numeric;
  v_adj_id uuid; v_batch_exists boolean; v_next_end date;
begin
  if p_days is null or p_days <= 0 then
    return jsonb_build_object('ok', false, 'error', 'Days must be greater than zero.');
  end if;
  if p_days > 14 then
    return jsonb_build_object('ok', false, 'error', 'More than 14 days is not a payout - check with the office.');
  end if;
  if coalesce(btrim(p_note), '') = '' then
    return jsonb_build_object('ok', false, 'error', 'A note explaining the payout is required.');
  end if;
  if p_llc_id is null then
    return jsonb_build_object('ok', false, 'error', 'An LLC is required.');
  end if;

  -- NEW. A date outside the period it is filed against is refused in words
  -- rather than by the CHECK constraint, so the form can point at the field.
  if p_service_date is not null
     and (p_service_date < p_period_start or p_service_date > p_period_end) then
    return jsonb_build_object('ok', false, 'error',
      'That day (' || to_char(p_service_date, 'MM/DD/YYYY') || ') is outside the pay period '
      || to_char(p_period_start, 'MM/DD') || ' - ' || to_char(p_period_end, 'MM/DD/YYYY')
      || '. Pick a day inside the period, or change the period.');
  end if;

  select s.first_name || ' ' || s.last_name into v_name from staff s where s.id = p_staff_id;
  if v_name is null then
    return jsonb_build_object('ok', false, 'error', 'Caregiver not found.');
  end if;

  -- Resolve the rate the SAME WAY generate_disbursement_batch does: per-facility rate
  -- at the home they most recently worked in this LLC, else the staff default. A
  -- different rule here would make the payout disagree with the rest of the batch.
  select coalesce(sra.pay_rate, s.pay_rate), f.id into v_rate, v_fac
    from staff s
    join schedule_assignment sa on sa.staff_id = s.id
    join facility f on f.id = sa.facility_id and f.llc_id = p_llc_id
    left join staff_role_assignment sra
           on sra.staff_id = s.id and sra.facility_id = f.id and sra.status = 'active'
   where s.id = p_staff_id order by sa.service_date desc limit 1;

  if v_rate is null then
    select coalesce(sra.pay_rate, s.pay_rate), sra.facility_id into v_rate, v_fac
      from staff s
      left join staff_role_assignment sra on sra.staff_id = s.id and sra.status = 'active'
      left join facility f on f.id = sra.facility_id and f.llc_id = p_llc_id
     where s.id = p_staff_id and f.id is not null limit 1;
  end if;

  if coalesce(v_rate, 0) <= 0 then
    return jsonb_build_object('ok', false, 'error',
      'No pay rate on file for ' || v_name || ' at this LLC. The office needs to set it first.');
  end if;

  v_amount := round(v_rate * p_days, 2);

  insert into staff_payroll_adjustment
    (staff_id, llc_id, adjustment_type, amount, days_count, description,
     period_start, period_end, applied, approved_by, service_date)
  values
    (p_staff_id, p_llc_id, 'addition', v_amount, p_days,
     'Extra Days Payout - ' || fmt_days(p_days) || ' day'
       || case when p_days = 1 then '' else 's' end || '. ' || btrim(p_note),
     p_period_start, p_period_end, false, p_created_by, p_service_date)
  returning id into v_adj_id;

  select exists (select 1 from disbursement_batch b
     where b.llc_id = p_llc_id and b.period_start = p_period_start
       and b.period_end = p_period_end and coalesce(b.status,'') <> 'void')
    into v_batch_exists;

  select min(pp.period_end) into v_next_end
    from pay_period pp where pp.period_start > p_period_end;

  return jsonb_build_object(
    'ok', true, 'adjustment_id', v_adj_id, 'staff', v_name,
    'days', p_days, 'llc_id', p_llc_id, 'already_batched', v_batch_exists,
    'service_date', p_service_date,
    'lands_on_period_end', case when v_batch_exists then v_next_end else p_period_end end,
    'message', case when v_batch_exists
      then 'This LLC has already been paid for that period. The payout will land on the period ending '
           || to_char(v_next_end,'Mon FMDD') || '. Tell ' || split_part(v_name,' ',1)
           || ', or run an off-cycle payment.'
      else 'This will pay on the period ending ' || to_char(p_period_end,'Mon FMDD') || '.' end);
end; $function$;

COMMENT ON FUNCTION public.create_extra_days_payout(uuid, text, numeric, text, date, date, text, date) IS
  'Records an Extra Days Payout in DAYS: the server resolves the rate and does '
  'the multiplication so no pay rate ever reaches a browser that may not see '
  'one. p_service_date is optional and names the day being paid for; it must '
  'fall inside the pay period and is refused in words if it does not.';

-- The DROP above took the ACL with it, and a freshly CREATEd public-schema
-- function is granted to PUBLIC — which in a Supabase project means `anon`, the
-- role behind the publishable key in every browser bundle. This function is
-- SECURITY DEFINER and INSERTS MONEY, so the default is revoked explicitly and
-- only the two roles that legitimately call it are granted, following
-- 20260903160100_money_writing_rpcs_not_anon.sql.
--
-- The live grant today does include anon. That is not preserved: it is the same
-- Postgres default that migration closed for record_portal_payment and
-- cascade_payment_to_oldest, and nothing calls this function with the anon key
-- — the dialog that records an Extra Days Payout is behind a signed-in session.
REVOKE EXECUTE ON FUNCTION public.create_extra_days_payout(uuid, text, numeric, text, date, date, text, date)
  FROM public, anon;
GRANT EXECUTE ON FUNCTION public.create_extra_days_payout(uuid, text, numeric, text, date, date, text, date)
  TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';
