-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
-- Integrity guard: one worked timecard per staff + home + day (blocks exact same-home
-- same-day double entry; still allows the same person at DIFFERENT homes on the same day).
CREATE UNIQUE INDEX IF NOT EXISTS uq_timecard_staff_facility_day
  ON public.timecard(staff_id, facility_id, work_date)
  WHERE is_time_off = false;

-- Load approved day-based timecards from a signed paper sheet.
-- Idempotent (skips days already present). dry_run=true reports without writing.
CREATE OR REPLACE FUNCTION public.record_paper_timecards(
  p_staff_id     uuid,
  p_facility_id  uuid,
  p_work_dates   date[],
  p_approved_by  text    DEFAULT 'paper_sheet',
  p_dry_run      boolean DEFAULT true
) RETURNS jsonb
LANGUAGE plpgsql
AS $fn$
declare
  d date; v_ins int := 0; v_skip int := 0;
  v_inserted date[] := '{}'; v_skipped date[] := '{}';
  v_exists boolean;
begin
  if p_staff_id is null or p_facility_id is null or array_length(p_work_dates,1) is null then
    return jsonb_build_object('ok', false, 'error', 'staff_id, facility_id and at least one work_date are required');
  end if;

  foreach d in array p_work_dates loop
    select exists(
      select 1 from timecard
      where staff_id=p_staff_id and facility_id=p_facility_id and work_date=d and is_time_off=false
    ) into v_exists;

    if v_exists then
      v_skip := v_skip + 1; v_skipped := v_skipped || d;
    else
      v_ins := v_ins + 1; v_inserted := v_inserted || d;
      if not p_dry_run then
        insert into timecard (staff_id, facility_id, work_date, status, is_time_off,
                              pay_code, approved_by, approved_at, clock_source)
        values (p_staff_id, p_facility_id, d, 'approved', false,
                'regular', p_approved_by, now(), 'paper');
      end if;
    end if;
  end loop;

  return jsonb_build_object(
    'ok', true, 'dry_run', p_dry_run,
    'staff_id', p_staff_id, 'facility_id', p_facility_id,
    'to_insert', v_ins, 'inserted_dates', to_jsonb(v_inserted),
    'skipped_existing', v_skip, 'skipped_dates', to_jsonb(v_skipped)
  );
end; $fn$;
