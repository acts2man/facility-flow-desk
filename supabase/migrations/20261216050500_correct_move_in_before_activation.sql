-- Correct a resident's move-in date from the Activate Resident wizard.
--
-- Why: the wizard reads Move-In Date only from the active assignment's
-- start_date ("From assignment record") and shows it read-only. The resident
-- profile Edit saves resident.move_in_date only and never touches the
-- assignment, so a correction made there never reached the wizard and the two
-- dates drifted apart (Nov 2026: one resident ended up with 11/19 on the
-- resident record and 11/20 on the assignment, and was billed from 11/20).
--
-- What: one function that moves BOTH dates together, in one transaction, and
-- only while that is safe:
--   * the resident has exactly ONE assignment and it is active (a transferred
--     or readmitted resident legitimately has an older resident.move_in_date
--     than their current assignment, so they are refused);
--   * activation has not happened yet: no billing profile (soft-deleted ones
--     included) and no invoice for the resident. This never changes a billing
--     profile, an invoice or anything already billed; it only changes the date
--     the wizard will use when the person then presses Activate;
--   * the new date is within a year back / 90 days ahead (Pacific) and does
--     not overlap an earlier assignment on the same bed (assignment_status_check
--     allows only active / reserved / hold / completed, so there is no
--     cancelled row to skip). A later
--     assignment on the bed already overlaps this open-ended one, so it is not
--     re-checked here.
-- Gate: public.can_write_billing_data(), the same seats that can create the
-- billing profile the wizard is about to write. Dry run by default.
-- Writes: assignment.start_date, resident.move_in_date (the resident audit
-- trigger records that), and one audit_log row for the assignment.

create or replace function public.correct_move_in_before_activation(
  p_resident_id uuid,
  p_new_date    date,
  p_reason      text default null,
  p_dry_run     boolean default true
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_uid         uuid := auth.uid();
  v_headers     jsonb := nullif(current_setting('request.headers', true), '')::jsonb;
  v_claims      jsonb := nullif(current_setting('request.jwt.claims', true), '')::jsonb;
  v_today       date := (now() at time zone 'America/Los_Angeles')::date;
  v_reason      text := nullif(btrim(coalesce(p_reason, '')), '');
  v_res         public.resident%rowtype;
  v_asg         public.assignment%rowtype;
  v_asg_count   int;
  v_conflict    record;
  v_actor_id    uuid;
  v_actor_email text;
  v_actor_name  text;
begin
  if v_uid is null or not public.can_write_billing_data() then
    raise exception 'You do not have access to correct a move-in date.'
      using errcode = '42501';
  end if;

  if p_resident_id is null or p_new_date is null then
    return jsonb_build_object('ok', false, 'error', 'Pick a move-in date.');
  end if;
  if v_reason is not null and length(v_reason) > 500 then
    return jsonb_build_object('ok', false, 'error', 'Keep the reason under 500 characters.');
  end if;

  select * into v_res from public.resident
   where id = p_resident_id and coalesce(is_soft_deleted, false) = false
   for update;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'Resident not found.');
  end if;

  select count(*) into v_asg_count from public.assignment where resident_id = p_resident_id;
  if v_asg_count <> 1 then
    return jsonb_build_object('ok', false, 'error',
      'This resident has ' || v_asg_count || ' bed assignments (transfer or readmission). '
      || 'The move-in date can only be corrected here for a resident with one assignment. Ask the office to fix it.');
  end if;

  select * into v_asg from public.assignment where resident_id = p_resident_id for update;
  if v_asg.status <> 'active' then
    return jsonb_build_object('ok', false, 'error', 'This resident''s bed assignment is not active.');
  end if;

  if exists (select 1 from public.billing_profile where resident_id = p_resident_id)
     or exists (select 1 from public.accounting_invoice where resident_id = p_resident_id) then
    return jsonb_build_object('ok', false, 'error',
      'Billing is already set up for this resident, so the move-in date cannot be changed here. '
      || 'Changing it now would not change invoices already made. Ask accounting to correct it.');
  end if;

  if p_new_date < v_today - 365 or p_new_date > v_today + 90 then
    return jsonb_build_object('ok', false, 'error',
      'The move-in date must be within the last year or the next 90 days.');
  end if;

  if p_new_date = v_asg.start_date and p_new_date is not distinct from v_res.move_in_date then
    return jsonb_build_object('ok', false, 'error', 'The move-in date is already ' || to_char(p_new_date, 'Mon DD, YYYY') || '.');
  end if;

  -- Another resident still in this bed on the new date (a same-day hand-off,
  -- other.end_date = new date, is allowed).
  select a.id, a.start_date, a.end_date,
         btrim(coalesce(r.first_name, '') || ' ' || coalesce(r.last_name, '')) as name
    into v_conflict
    from public.assignment a
    left join public.resident r on r.id = a.resident_id
   where a.bed_id = v_asg.bed_id
     and a.id <> v_asg.id
     and a.start_date < v_asg.start_date
     and coalesce(a.end_date, 'infinity'::date) > p_new_date
   limit 1;
  if found then
    return jsonb_build_object('ok', false, 'error',
      'That bed is still assigned to someone else on ' || to_char(p_new_date, 'Mon DD, YYYY')
      || coalesce(' (until ' || to_char(v_conflict.end_date, 'Mon DD, YYYY') || ')', ' (no end date)')
      || '. Fix the earlier assignment first.');
  end if;

  if coalesce(p_dry_run, true) then
    return jsonb_build_object(
      'ok', true, 'dry_run', true,
      'assignment_id', v_asg.id,
      'old_assignment_start', v_asg.start_date,
      'old_resident_move_in', v_res.move_in_date,
      'new_date', p_new_date);
  end if;

  update public.assignment set start_date = p_new_date where id = v_asg.id;
  update public.resident set move_in_date = p_new_date where id = p_resident_id;

  v_actor_id := public.effective_actor_uuid(v_uid);
  select up.email,
         coalesce(
           nullif(btrim(coalesce(up.first_name, '') || ' ' || coalesce(up.last_name, '')), ''),
           nullif(btrim(up.display_name), ''),
           'Unknown User (' || left(up.id::text, 8) || ')')
    into v_actor_email, v_actor_name
    from public.user_profile up where up.id = v_actor_id;
  v_actor_email := coalesce(v_actor_email, v_claims ->> 'email');
  v_actor_name  := coalesce(v_actor_name, v_claims ->> 'email', 'Unknown User');

  insert into public.audit_log (
    occurred_at, actor_id, actor_email, actor_name, source,
    event_category, action, entity_type, entity_id, resident_id,
    field_changes, ip_address, user_agent, notes
  ) values (
    now(), v_actor_id, v_actor_email, v_actor_name, 'user',
    'mutation', 'update', 'assignment', v_asg.id::text, p_resident_id::text,
    jsonb_build_object(
      'start_date', jsonb_build_object('old', v_asg.start_date, 'new', p_new_date),
      'resident.move_in_date', jsonb_build_object('old', v_res.move_in_date, 'new', p_new_date)),
    nullif(btrim(split_part(coalesce(v_headers ->> 'x-forwarded-for', ''), ',', 1)), ''),
    v_headers ->> 'user-agent',
    'Move-in date corrected in the Activate Resident wizard before billing setup'
      || coalesce('. Reason: ' || v_reason, '')
  );

  return jsonb_build_object(
    'ok', true, 'dry_run', false,
    'assignment_id', v_asg.id,
    'old_assignment_start', v_asg.start_date,
    'old_resident_move_in', v_res.move_in_date,
    'new_date', p_new_date);
end;
$$;

revoke all on function public.correct_move_in_before_activation(uuid, date, text, boolean) from public;
revoke all on function public.correct_move_in_before_activation(uuid, date, text, boolean) from anon;
grant execute on function public.correct_move_in_before_activation(uuid, date, text, boolean) to authenticated, service_role;

comment on function public.correct_move_in_before_activation(uuid, date, text, boolean) is
  'Activate Resident wizard: move assignment.start_date and resident.move_in_date together, only for a resident with one active assignment and no billing profile or invoice yet. Gate can_write_billing_data(). Dry run by default.';
