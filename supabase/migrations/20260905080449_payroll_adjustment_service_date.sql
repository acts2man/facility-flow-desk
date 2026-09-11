-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
ALTER TABLE public.staff_payroll_adjustment
  ADD COLUMN IF NOT EXISTS service_date date;

COMMENT ON COLUMN public.staff_payroll_adjustment.service_date IS
  'The day this adjustment is FOR - the day of the Lyft ride, the shift the bonus recognises, the extra day being paid. NULL means nobody recorded one, which is the case for every row written before this column existed; a null date behaves exactly as it always did. When present it must fall inside period_start..period_end.';

DO $chk$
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
END $chk$;

CREATE INDEX IF NOT EXISTS idx_spa_staff_service_date
  ON public.staff_payroll_adjustment (staff_id, service_date);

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
AS $win$
  WITH cur AS (
    SELECT c.period_start, c.period_end, c.lock_at FROM current_open_pay_period() c
  ),
  win AS (
    SELECT 'current'::text AS slot, cur.period_start, cur.period_end, cur.lock_at, 2 AS ord
      FROM cur
    UNION ALL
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
$win$;

COMMENT ON FUNCTION public.get_adjustment_period_window() IS
  'The three pay periods a payroll adjustment may be written to without a reason: last, current and next. "Current" is current_open_pay_period() - the single shared definition - and last/next are the neighbouring pay_period rows READ from the table, never computed by adding days. runs_started counts payout runs already built for that period; it warns, it never blocks.';

GRANT EXECUTE ON FUNCTION public.get_adjustment_period_window() TO authenticated, service_role;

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
  'Records an Extra Days Payout in DAYS: the server resolves the rate and does the multiplication so no pay rate ever reaches a browser that may not see one. p_service_date is optional and names the day being paid for; it must fall inside the pay period and is refused in words if it does not.';

REVOKE EXECUTE ON FUNCTION public.create_extra_days_payout(uuid, text, numeric, text, date, date, text, date)
  FROM public, anon;
GRANT EXECUTE ON FUNCTION public.create_extra_days_payout(uuid, text, numeric, text, date, date, text, date)
  TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';
