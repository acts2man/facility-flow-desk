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
--   * reason picked from a fixed list (OVERSEER_DISCHARGE_REASONS in src/lib/overseerResident.js) and a note of at
--     least 5 characters;
--   * bill-through is always the discharge date (no choice for her).
--
-- Self-discharge (owner request 2026-12-31, from an overseer's idea):
--   * 'self_discharge' needs the signed move-out form FIRST: p_move_out_document_id must be a resident_document of
--     this resident, type 'move_out_form', with a file, uploaded on or after the placement started. The dialog
--     uploads it to the resident's Documents (same path as the Documents tab) before it calls this function.
--   * 'left_without_signing' is for a resident who left and would not sign. It is saved as discharge type
--     'self_discharge' with the note prefixed "Left without signing the move-out form.", needs a note of at least
--     20 characters. No office alert (owner decision 2026-12-31); accounting's usual "Verify final billing" task
--     still opens. A hard block would leave the resident active and still billed.

create or replace function public.overseer_discharge_resident(
  p_resident_id uuid, p_discharge_date date, p_discharge_type text, p_reason text,
  p_move_out_document_id uuid default null)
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
  v_doc    public.resident_document%rowtype;
  v_result jsonb;
  v_signed boolean := false;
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
  if v_type not in ('transferred','hospital','higher_level_of_care','family','deceased','other',
                    'self_discharge','left_without_signing') then
    raise exception 'Pick a discharge reason from the list.' using errcode = '22023';
  end if;
  if length(v_reason) < 5 then
    raise exception 'Write a short note (at least 5 characters).' using errcode = '22023';
  end if;
  if v_type = 'left_without_signing' and length(v_reason) < 20 then
    raise exception 'Write what happened when they left without signing (at least 20 characters).' using errcode = '22023';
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

  if v_type = 'self_discharge' then
    if p_move_out_document_id is null then
      raise exception 'Upload the signed self-discharge (move-out) form first.' using errcode = '22023';
    end if;
    select * into v_doc from public.resident_document where id = p_move_out_document_id;
    if not found or v_doc.resident_id is distinct from p_resident_id
       or v_doc.document_type is distinct from 'move_out_form'
       or nullif(btrim(coalesce(v_doc.file_url, '')), '') is null then
      raise exception 'The signed move-out form was not found on this resident''s documents.' using errcode = '22023';
    end if;
    if v_start is not null
       and (coalesce(v_doc.created_at, v_doc.uploaded_at) at time zone 'America/Los_Angeles')::date < v_start then
      raise exception 'That move-out form is from an earlier stay. Upload the one signed for this move-out.'
        using errcode = '22023';
    end if;
    v_signed := true;
  elsif v_type = 'left_without_signing' then
    v_type   := 'self_discharge';
    v_reason := 'Left without signing the move-out form. ' || v_reason;
  end if;

  v_result := public.discharge_resident(p_resident_id, p_discharge_date, v_type, p_discharge_date, v_reason);

  return v_result || jsonb_build_object('move_out_document_id',
                                        case when v_signed then p_move_out_document_id end,
                                        'left_without_signing', not v_signed and v_type = 'self_discharge');
end;
$$;

revoke all on function public.overseer_discharge_resident(uuid, date, text, text, uuid) from public, anon;
grant execute on function public.overseer_discharge_resident(uuid, date, text, text, uuid) to authenticated, service_role;

comment on function public.overseer_discharge_resident(uuid, date, text, text, uuid) is
  'Administrator Overseer discharge of a resident in her own (or covered) home. Checks her and the resident, then runs '
  'discharge_resident() as the owner; she gains no other billing access. See migration 20270103181700.';
