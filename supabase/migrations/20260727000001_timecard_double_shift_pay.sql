-- Double-shift pay for daily-rate timecards (additive) + the pay-calc switch.
--
-- WHY: A two-staff home where the second caregiver no-shows leaves the first
-- carrying the whole home alone. Management may, case by case, approve a
-- "double shift": that worker is paid TWO days at their flat daily rate for that
-- single work_date. Never hourly. Never automatic — always an explicit manual
-- approval on the individual timecard.
--
-- HOW: today the disbursement calc counts timecard ROWS
-- (generate_disbursement_batch PASS 1: `count(*)::numeric as days`), so one
-- work_date can only ever pay one day. We add a per-timecard `pay_days` multiplier
-- (default 1.0) and switch the calc to SUM(pay_days). Because every existing row
-- is backfilled to pay_days = 1.0, SUM(pay_days) == COUNT(*) for all existing
-- data, so this is byte-identical to today for every timecard already on file.
-- A double-shift-approved row carries pay_days = 2.0 and pays exactly one extra
-- daily rate — never double the whole period.
--
-- PAY-RATE RESOLUTION IS UNCHANGED: it stays COALESCE(staff_role_assignment.pay_rate,
-- staff.pay_rate). This migration only changes how DAYS are counted, never the rate.
--
-- APPLY THIS MANUALLY: Postgres functions/columns are NOT auto-applied from the
-- repo. Run this whole file (the ALTERs + the CREATE OR REPLACE) in the Supabase
-- SQL editor before publishing the frontend. It is additive and idempotent — safe
-- to re-run. Mirrors the manual-apply convention used by
-- 20260630000000_edit_payment_amount_rpc.sql.

-- ── 1. Additive columns on timecard ─────────────────────────────────────────
-- pay_days: how many daily rates this single work_date pays. 1.0 normally, 2.0
--   when a double shift is approved. NUMERIC so the calc can SUM it directly.
ALTER TABLE public.timecard
  ADD COLUMN IF NOT EXISTS pay_days numeric NOT NULL DEFAULT 1.0;

ALTER TABLE public.timecard
  ADD COLUMN IF NOT EXISTS double_shift boolean NOT NULL DEFAULT false;

ALTER TABLE public.timecard
  ADD COLUMN IF NOT EXISTS double_shift_reason text;

ALTER TABLE public.timecard
  ADD COLUMN IF NOT EXISTS double_shift_approved_by uuid;

ALTER TABLE public.timecard
  ADD COLUMN IF NOT EXISTS double_shift_approved_at timestamptz;

-- Backfill every existing row to the neutral multiplier. ADD COLUMN ... NOT NULL
-- DEFAULT 1.0 already stamps 1.0 onto existing rows; this explicit UPDATE makes
-- the backfill intent unmistakable and is a harmless no-op on a fresh apply.
UPDATE public.timecard SET pay_days = 1.0 WHERE pay_days IS NULL;

-- ── 2. Switch the disbursement calc from COUNT(rows) to SUM(pay_days) ────────
-- Only PASS 1 (daily-rate) changes, and only its day-count expression:
--   before:  count(*)::numeric as days
--   after:   sum(coalesce(t.pay_days, 1.0)) as days
-- Everything else — the daily-type filter, the sacred COALESCE(sra.pay_rate,
-- s.pay_rate) rate resolution, PASS 2 (monthly), mark-paid, and the return shape
-- — is preserved verbatim. coalesce(pay_days, 1.0) is belt-and-suspenders: the
-- column is NOT NULL DEFAULT 1.0, so it can never actually be null, but the
-- coalesce guarantees legacy-safe behaviour even if the function is applied
-- before the columns exist on some shard.
CREATE OR REPLACE FUNCTION public.generate_disbursement_batch(p_period_start date, p_period_end date, p_llc_id text DEFAULT NULL::text, p_mark_paid boolean DEFAULT false, p_dry_run boolean DEFAULT true)
 RETURNS jsonb
 LANGUAGE plpgsql
AS $function$
declare
  v_batch_id uuid; rec record;
  v_rate numeric; v_type text; v_llc text; v_facname text; v_name text;
  v_gross numeric; v_factor numeric;
  v_total numeric := 0; v_count int := 0; v_entries jsonb := '[]'::jsonb;
begin
  if p_period_start is null or p_period_end is null or p_period_start > p_period_end then
    return jsonb_build_object('ok',false,'error','invalid period');
  end if;

  if not p_dry_run then
    insert into disbursement_batch (period_start, period_end, llc_id, status)
    values (p_period_start, p_period_end, p_llc_id, 'draft') returning id into v_batch_id;
  end if;

  -- PASS 1: daily-rate from approved timecards
  -- days = SUM(pay_days) so an approved double shift (pay_days=2.0) pays two
  -- daily rates for its single work_date. Backfilled rows are 1.0, so this equals
  -- the historical count(*) for all pre-existing data.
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

    select f.llc_id, f.name into v_llc, v_facname from facility f where f.id = rec.facility_id;
    if p_llc_id is not null and coalesce(v_llc,'') <> p_llc_id then continue; end if;

    v_gross := round(coalesce(v_rate,0) * rec.days, 2);
    v_total := v_total + v_gross; v_count := v_count + 1;

    if not p_dry_run then
      insert into disbursement_entry (batch_id, staff_id, facility_id, llc_id, staff_name, pay_basis, rate, days_worked, gross_disbursement)
      values (v_batch_id, rec.staff_id, rec.facility_id, v_llc, v_name, 'daily', v_rate, rec.days, v_gross);
      if p_mark_paid then
        update timecard set status='paid', disbursement_batch_id=v_batch_id
        where staff_id=rec.staff_id and facility_id=rec.facility_id and status='approved'
          and is_time_off=false and coalesce(pay_code,'regular')='regular'
          and work_date between p_period_start and p_period_end;
      end if;
    end if;
    v_entries := v_entries || jsonb_build_object('staff',v_name,'facility',v_facname,'llc',v_llc,
      'basis','daily','rate',v_rate,'days',rec.days,'gross',v_gross);
  end loop;

  -- PASS 2: monthly-rate from primary active assignment
  for rec in
    select s.id as staff_id, s.first_name||' '||s.last_name as name, s.pay_frequency,
           sra.facility_id, coalesce(sra.pay_rate, s.pay_rate) as rate
    from staff s
    join staff_role_assignment sra on sra.staff_id=s.id and sra.is_primary and sra.status='active'
    where s.status='active' and coalesce(sra.pay_rate_type, s.pay_rate_type) = 'monthly'
  loop
    select f.llc_id, f.name into v_llc, v_facname from facility f where f.id = rec.facility_id;
    if p_llc_id is not null and coalesce(v_llc,'') <> p_llc_id then continue; end if;

    v_factor := case rec.pay_frequency when 'semimonthly' then 0.5 when 'biweekly' then 12.0/26.0
                  when 'one_time' then 1 else 1 end;
    v_gross := round(coalesce(rec.rate,0) * v_factor, 2);
    v_total := v_total + v_gross; v_count := v_count + 1;

    if not p_dry_run then
      insert into disbursement_entry (batch_id, staff_id, facility_id, llc_id, staff_name, pay_basis, rate, days_worked, gross_disbursement)
      values (v_batch_id, rec.staff_id, rec.facility_id, v_llc, rec.name, 'monthly', rec.rate, null, v_gross);
    end if;
    v_entries := v_entries || jsonb_build_object('staff',rec.name,'facility',v_facname,'llc',v_llc,
      'basis','monthly','rate',rec.rate,'factor',v_factor,'gross',v_gross);
  end loop;

  if not p_dry_run then
    update disbursement_batch set total_gross=v_total, entry_count=v_count where id=v_batch_id;
  end if;

  return jsonb_build_object('ok',true,'dry_run',p_dry_run,'batch_id',v_batch_id,
    'period_start',p_period_start,'period_end',p_period_end,'llc_id',p_llc_id,
    'entry_count',v_count,'total_gross',round(v_total,2),'entries',v_entries);
end; $function$;
