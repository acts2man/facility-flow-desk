-- Administrator Overseers can discharge a resident in one of their own homes (owner request, Troy, 2026-12-31).
--
-- discharge_resident() is SECURITY INVOKER: it writes resident, assignment, bed, billing_profile, accounting_invoice,
-- invoice_line_item, resident_hold_event and system_alert as the CALLER. An overseer may not write resident rows or any
-- billing table (20261227063000 + the overseer money locks), so she cannot call it directly, and she must not gain those
-- table rights. This function is the ONE door: it checks her, checks the resident, then runs the unchanged
-- discharge_resident() as the owner. She gains no other billing access.
--
-- What a discharge does (unchanged, the same as when the office does it):
--   * billing profiles set inactive with end_date = the discharge date, so recurring billing stops;
--   * program payers (billed in arrears) get a final invoice through the discharge day; private pay / prepaid
--     invoices already issued stand (no refund) and get no final invoice;
--   * assignment closed, bed vacant, open hold closed, the resident's open alerts resolved;
--   * trigger trg_discharge_billing_review opens the accounting task "Verify final billing" (one per resident).
--
-- Overseer limits (stricter than the office screen):
--   * she must be an active login whose PRIMARY role is home_overseer (overseer__is_overseer());
--   * the resident must be active, not soft-deleted, with an ACTIVE assignment at one of her CURRENT homes
--     (overseer__current_homes()) or a home she is covering today (overseer__cover_homes()); a home she was moved off
--     (the 7-day grace) does not count;
--   * discharge date: not in the future (Pacific), not before the active placement started, at most 31 days back;
--   * type from the fixed list (src/lib/dischargeTypes.js); a reason of at least 5 characters is required;
--   * bill-through is always the discharge date (no choice for her).

create or replace function public.overseer_discharge_resident(
  p_resident_id uuid, p_discharge_date date, p_discharge_type text, p_reason text)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_today  date := (now() at time zone 'America/Los_Angeles')::date;
  v_res    public.resident%rowtype;
  v_start  date;
  v_n      int;
  v_reason text := btrim(coalesce(p_reason, ''));
  v_type   text := lower(btrim(coalesce(p_discharge_type, '')));
begin
  if auth.uid() is null or not public.overseer__is_overseer()
     or not public.records_role_in(array['home_overseer']) then
    raise exception 'Only an Administrator Overseer can use this.' using errcode = '42501';
  end if;
  if p_resident_id is null then
    raise exception 'Resident is required.' using errcode = '22023';
  end if;

  select * into v_res from public.resident where id = p_resident_id for update;
  if not found or coalesce(v_res.is_soft_deleted, false) then
    raise exception 'Resident not found.' using errcode = '42501';
  end if;

  -- Her homes only.
  select count(*), min(a.start_date) into v_n, v_start
    from public.assignment a
    join public.bed b on b.id = a.bed_id
    join public.room rm on rm.id = b.room_id
   where a.resident_id = p_resident_id
     and a.status = 'active'
     and rm.facility_id in (select c from public.overseer__current_homes() c
                            union select v from public.overseer__cover_homes() v);
  if v_n = 0 then
    raise exception 'This resident is not in one of your homes.' using errcode = '42501';
  end if;

  if v_res.status is distinct from 'active' then
    raise exception 'This resident is not active, so there is nothing to discharge.' using errcode = '22023';
  end if;
  if v_type not in ('transferred','hospital','higher_level_of_care','family','deceased','other') then
    raise exception 'Pick a discharge type from the list.' using errcode = '22023';
  end if;
  if length(v_reason) < 5 then
    raise exception 'Write a short reason (at least 5 characters).' using errcode = '22023';
  end if;
  if length(v_reason) > 1000 then
    raise exception 'The reason is too long (1000 characters at most).' using errcode = '22023';
  end if;
  if p_discharge_date is null then
    raise exception 'Discharge date is required.' using errcode = '22023';
  end if;
  if p_discharge_date > v_today then
    raise exception 'The discharge date cannot be in the future.' using errcode = '22023';
  end if;
  if p_discharge_date < v_today - 31 then
    raise exception 'The discharge date is more than 31 days ago. Ask the office to enter it.' using errcode = '22023';
  end if;
  if v_start is not null and p_discharge_date < v_start then
    raise exception 'The discharge date is before this placement started (%).', to_char(v_start, 'MM/DD/YYYY')
      using errcode = '22023';
  end if;

  return public.discharge_resident(p_resident_id, p_discharge_date, v_type, p_discharge_date, v_reason);
end;
$$;

revoke all on function public.overseer_discharge_resident(uuid, date, text, text) from public, anon;
grant execute on function public.overseer_discharge_resident(uuid, date, text, text) to authenticated, service_role;

comment on function public.overseer_discharge_resident(uuid, date, text, text) is
  'Administrator Overseer discharge of a resident in her own (or covered) home. Checks her and the resident, then runs '
  'discharge_resident() as the owner; she gains no other billing access. See migration 20270103181700.';
