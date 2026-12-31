-- One discharge door with the same rules for everyone (owner decisions, 2026-12-31):
--   * Administrator Overseers can discharge a resident in one of their own homes;
--   * the office and overseers use ONE shared Discharge pop-up with the SAME rules: pick a reason from one list, a
--     self-discharge needs the signed move-out form first, and a note is required;
--   * the 31-day limit and "own homes only" stay for overseers only;
--   * every discharge writes the billing log (billing_audit_log) here, in the database, so an overseer's discharge
--     leaves the same record as the office's (the browser used to write it, and the table refuses an overseer).
--
-- discharge_resident() is SECURITY INVOKER: it writes resident, assignment, bed, billing_profile, accounting_invoice,
-- invoice_line_item, resident_hold_event and system_alert as the CALLER. An overseer may not write resident rows or any
-- billing table (20261227063000 + the overseer money locks), so she cannot call it directly, and she must not gain those
-- table rights. discharge_resident_with_rules() checks the caller and the resident, then runs the UNCHANGED
-- discharge_resident() as the owner. The screens call only this function now.
--
-- Who may call it:
--   * an Administrator Overseer: active login whose PRIMARY role is home_overseer (overseer__is_overseer() and
--     records_role_in(home_overseer)); the resident must be active, not soft-deleted, with an ACTIVE assignment at one
--     of her CURRENT homes (overseer__current_homes()) or a home she is covering today (overseer__cover_homes()); a home
--     she was moved off (the 7-day grace) does not count; date at most 31 days back;
--   * the office: can_change_resident_records() (the seats that may change resident records; it counts additional
--     roles), or an active platform admin. The staff page's button (canTransferOrDischargeResident()) is wider: a seat
--     it shows the button to but this function refuses gets 42501, so the screen can only fail closed. Before this the office called discharge_resident()
--     itself, so a seat outside can_write_billing_data() (a Home Director) had its billing-profile update silently
--     matched no rows; running as the owner makes that discharge complete. Nobody new can discharge.
--   * nobody else (42501). anon and PUBLIC have no EXECUTE.
--
-- Rules for everyone:
--   * reason picked from one list (DISCHARGE_REASONS in src/lib/dischargeTypes.js) and a note of 5 to 1000 characters;
--   * discharge date: required, not in the future (Pacific), not before the current placement started;
--   * bill-through is always the discharge date;
--   * 'self_discharge' needs the signed move-out form FIRST: p_move_out_document_id must be a resident_document of
--     this resident, type 'move_out_form', with a file, uploaded on or after the placement started. The pop-up
--     uploads it to the resident's Documents (same path as the Documents tab) before it calls this function;
--   * 'left_without_signing' is for a resident who left and would not sign. It is saved as discharge type
--     'self_discharge' with the note prefixed "Left without signing the move-out form.", needs a note of at least
--     20 characters. No office alert (owner decision 2026-12-31); accounting's usual "Verify final billing" task
--     still opens. A hard block would leave the resident active and still billed.
--
-- What a discharge does (unchanged):
--   * billing profiles set inactive with end_date = the discharge date, so recurring billing stops;
--   * program payers (billed in arrears) get a final invoice through the discharge day; private pay / prepaid
--     invoices already issued stand (no refund) and get no final invoice;
--   * assignment closed, bed vacant, open hold closed, the resident's open alerts resolved;
--   * trigger trg_discharge_billing_review opens the accounting task "Verify final billing" (one per resident).
--
-- Billing log rows (same shapes the browser wrote, src/lib/dischargeAudit.js): one Resident / 'discharged' row, one
-- BillingProfile / 'edited' row per profile the discharge closed, one Invoice / 'created' row per final invoice.
-- performed_by is the actor's name, performed_by_id / _email the actor (effective_actor_uuid(), the standing
-- attribution rule). The log is written in its own sub-block: a fault there raises a WARNING and never undoes the
-- discharge, like the browser version.

drop function if exists public.overseer_discharge_resident(uuid, date, text, text, uuid);

create or replace function public.discharge_resident_with_rules(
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
  v_ovs    boolean;
  v_before jsonb;
  v_actor  uuid;
  v_name   text;
  v_email  text;
  v_prof   jsonb;
  v_inv    jsonb;
  v_bits   text[];
  v_created int;
begin
  if auth.uid() is null then
    raise exception 'Sign in first.' using errcode = '42501';
  end if;
  v_ovs := public.overseer__is_overseer() and public.records_role_in(array['home_overseer']);
  if not v_ovs and not (public.can_change_resident_records()
      or exists (select 1 from public.user_profile up where up.id = auth.uid() and up.is_active and up.role = 'admin')) then
    raise exception 'Discharging a resident is not available for your role.' using errcode = '42501';
  end if;
  if p_resident_id is null then
    raise exception 'Resident is required.' using errcode = '22023';
  end if;

  select * into v_res from public.resident where id = p_resident_id for update;
  if not found or coalesce(v_res.is_soft_deleted, false) then
    raise exception 'Resident not found.' using errcode = '42501';
  end if;

  if v_ovs then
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
  else
    select max(a.start_date) into v_start
      from public.assignment a where a.resident_id = p_resident_id and a.status = 'active';
    if v_res.status in ('discharged', 'deceased', 'voluntary_left', 'evicted', 'archived') then
      raise exception 'This resident is already discharged.' using errcode = '22023';
    end if;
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
  if v_ovs and p_discharge_date < v_today - 31 then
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

  -- The profiles this discharge is about to close, for the billing log (afterwards they all read inactive).
  select coalesce(jsonb_agg(jsonb_build_object('id', bp.id, 'payer_name', bp.payer_name, 'status', bp.status,
           'billing_active', bp.billing_active, 'end_date', bp.end_date, 'payer_alias_id', bp.payer_alias_id)
           order by bp.id), '[]'::jsonb)
    into v_before
    from public.billing_profile bp
   where bp.resident_id = p_resident_id and bp.status = 'active';

  v_result := public.discharge_resident(p_resident_id, p_discharge_date, v_type, p_discharge_date, v_reason);

  -- Billing log. Its own sub-block: a fault here is a WARNING and never undoes the discharge.
  begin
    v_actor := public.effective_actor_uuid(auth.uid());
    select coalesce(nullif(btrim(concat_ws(' ', up.first_name, up.last_name)), ''), nullif(btrim(up.display_name), ''),
                    up.email), up.email
      into v_name, v_email
      from public.user_profile up where up.id = v_actor;

    select count(*) into v_created
      from jsonb_array_elements(coalesce(v_result->'invoices', '[]'::jsonb)) e
     where coalesce((e->'result'->>'created')::boolean, false);

    v_bits := array['Resident discharged ' || to_char(p_discharge_date, 'YYYY-MM-DD'), 'type: ' || v_type,
                    'reason: ' || left(regexp_replace(v_reason, '\s+', ' ', 'g'), 300)];
    if v_res.status is not null and v_result->>'status_set' is not null then
      v_bits := v_bits || ('status ' || v_res.status || ' → ' || (v_result->>'status_set'));
    end if;
    v_bits := v_bits || (coalesce(v_result->>'profiles_deactivated', jsonb_array_length(v_before)::text)
                         || ' billing profile(s) deactivated');
    v_bits := v_bits || (case when v_created > 0 then v_created || ' final invoice(s) generated'
                              else 'no final invoice generated' end);
    if jsonb_array_length(coalesce(v_result->'skipped', '[]'::jsonb)) > 0 then
      v_bits := v_bits || ('not billed — ' || (
        select string_agg(coalesce(s->>'payer', 'payer') || ': ' || coalesce(s->>'reason', 'skipped'), '; ')
          from jsonb_array_elements(v_result->'skipped') s));
    end if;

    insert into public.billing_audit_log
      (resident_id, entity_type, entity_id, action, performed_by, performed_at, notes, field_changes,
       performed_by_email, performed_by_id)
    values
      (p_resident_id::text, 'Resident', p_resident_id::text, 'discharged', coalesce(v_name, 'System'), now(),
       array_to_string(v_bits, ' — ') || '.',
       jsonb_build_object(
         'status', jsonb_build_object('old', v_res.status, 'new', v_result->>'status_set'),
         'discharge_date', jsonb_build_object('old', null, 'new', to_char(p_discharge_date, 'YYYY-MM-DD')),
         'discharge_type', jsonb_build_object('old', null, 'new', v_type),
         'discharge_reason', jsonb_build_object('old', null, 'new', v_reason),
         'via', case when v_ovs then 'overseer' else 'office' end)::text,
       v_email, v_actor);

    for v_prof in select * from jsonb_array_elements(v_before) loop
      insert into public.billing_audit_log
        (resident_id, entity_type, entity_id, action, performed_by, performed_at, notes, field_changes,
         performed_by_email, performed_by_id)
      values
        (p_resident_id::text, 'BillingProfile', v_prof->>'id', 'edited', coalesce(v_name, 'System'), now(),
         'Billing profile deactivated by discharge — payer: ' || coalesce(nullif(v_prof->>'payer_name', ''), 'Unnamed payer')
           || '. End date set to ' || to_char(p_discharge_date, 'YYYY-MM-DD') || '; status active → inactive; billing stopped.',
         jsonb_build_object(
           'status', jsonb_build_object('old', v_prof->>'status', 'new', 'inactive'),
           'billing_active', jsonb_build_object('old', v_prof->'billing_active', 'new', false),
           'end_date', jsonb_build_object('old', v_prof->>'end_date', 'new', to_char(p_discharge_date, 'YYYY-MM-DD')),
           'payer_alias_id', v_prof->>'payer_alias_id')::text,
         v_email, v_actor);
    end loop;

    for v_inv in select e from jsonb_array_elements(coalesce(v_result->'invoices', '[]'::jsonb)) e
                  where coalesce((e->'result'->>'created')::boolean, false) loop
      insert into public.billing_audit_log
        (resident_id, entity_type, entity_id, action, performed_by, performed_at, notes, field_changes,
         performed_by_email, performed_by_id)
      values
        (p_resident_id::text, 'Invoice',
         (select ai.id::text from public.accounting_invoice ai
           where ai.number = v_inv->'result'->>'invoice_number'
             and ai.resident_id = p_resident_id
             and (v_inv->'result'->>'llc_id' is null or ai.llc_id::text = v_inv->'result'->>'llc_id')
           order by ai.created_at desc nulls last limit 1),
         'created', coalesce(v_name, 'System'), now(),
         'Final discharge invoice ' || coalesce(v_inv->'result'->>'invoice_number', '(number unavailable)') || ' created for '
           || coalesce(v_inv->'result'->>'payer_name', v_inv->>'payer', 'payer') || ' — '
           || coalesce(to_char((v_inv->'result'->>'amount')::numeric, 'FM$999,999,990.00'), '—')
           || ' for service period ' || coalesce((v_inv->'result'->>'period_start') || ' → ' || (v_inv->'result'->>'period_end'), '—')
           || coalesce(' (' || (v_inv->'result'->>'days') || ' day(s))', '') || '.',
         jsonb_build_object(
           'invoice_number', v_inv->'result'->>'invoice_number',
           'amount', v_inv->'result'->'amount',
           'period_start', v_inv->'result'->>'period_start',
           'period_end', v_inv->'result'->>'period_end',
           'days', v_inv->'result'->'days',
           'payer_name', coalesce(v_inv->'result'->>'payer_name', v_inv->>'payer'),
           'source', 'discharge_final_invoice')::text,
         v_email, v_actor);
    end loop;
  exception when others then
    raise warning 'discharge billing log not written for resident %: %', p_resident_id, sqlerrm;
  end;

  return v_result || jsonb_build_object('move_out_document_id',
                                        case when v_signed then p_move_out_document_id end,
                                        'left_without_signing', not v_signed and v_type = 'self_discharge');
end;
$$;

revoke all on function public.discharge_resident_with_rules(uuid, date, text, text, uuid) from public, anon;
grant execute on function public.discharge_resident_with_rules(uuid, date, text, text, uuid) to authenticated, service_role;

-- The wrapper is now the only door. discharge_resident() still carried EXECUTE for PUBLIC / anon /
-- authenticated, so a signed-in login could call it directly and get a partial discharge as itself.
-- Nothing in the app calls it any more; the wrapper runs as its owner and the service role keeps it.
revoke execute on function public.discharge_resident(uuid, date, text, date, text) from public, anon, authenticated;
grant execute on function public.discharge_resident(uuid, date, text, date, text) to service_role;

comment on function public.discharge_resident_with_rules(uuid, date, text, text, uuid) is
  'The one discharge door for the office and Administrator Overseers: same reason list, signed form for a '
  'self-discharge, required note; overseers limited to their own homes and 31 days back. Runs the unchanged '
  'discharge_resident() as the owner and writes the billing log. See migration 20270103194100.';
