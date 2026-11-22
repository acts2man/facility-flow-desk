-- TKT-01067: converting a returning resident's lead reactivates the existing record instead of creating a second one.
--
-- THE DEFECT. An employee raising a lead for a former resident could not finish the job safely:
--   * `guard_duplicate_person` refuses the lead INSERT unless `duplicate_override_reason` is set (that part works, and the
--     employee is told to give a reason).
--   * Converting that lead then meets the guard a SECOND time, because ConvertToResidentDialog calls `Resident.create` with
--     `source_lead_id`, and the guard exempts only that lead - the discharged resident is still a strong match. With an
--     override the insert SUCCEEDS and the CRM now holds TWO resident rows for one person. Nothing downstream catches it:
--     `resident` RLS is open, `resident_match_key` has no unique index, and `trg_flag_duplicate_resident` only flags.
--   * The correct route - reactivation - lives behind a different gate and `reactivate_resident()` takes no lead argument,
--     so taking it left the new lead unconverted and the employee with two half-finished records.
--   A duplicate resident row corrupts placement and billing, both of which derive from Assignment and from the
--   denormalised copies `sync_resident_from_assignment` keeps in step.
--
-- THE FIX, and why it is small. `lead.converted_resident_id` ALREADY exists, and ConvertToResidentDialog already REUSES the
-- resident it names instead of creating one - it only creates when that column is null. So nothing new is needed to convert
-- onto an existing record; what was missing was any way to point a NEW lead at a PRE-EXISTING discharged resident, and a
-- single atomic step that does the linking and the reactivation together. That is this function. No INSERT into `resident`
-- happens on this path at all, so `guard_duplicate_person` is never reached and the employee is never asked for a second
-- override.
--
-- WHAT THIS DELIBERATELY DOES NOT DO
--   * It does not touch `guard_duplicate_person`, `find_possible_duplicate_people`, `reactivate_resident`,
--     `convert_to_resident` or `sync_resident_from_assignment`. Reactivation keeps ONE implementation: this function calls
--     `reactivate_resident`, it does not re-implement stays, assignments, beds or billing profiles.
--   * It does not add a unique index on `resident_match_key`. Zero duplicate keys exist today (measured on live,
--     2026-11-22), but the duplicate guard deliberately ALLOWS an explained override for two genuinely different people who
--     share a name and date of birth; a hard constraint would make that documented escape hatch impossible. The protection
--     here is that this path never inserts a resident, not that inserting one became impossible.
--   * It passes `reactivate_resident` only the EIGHT arguments that exist in both its committed migration
--     (20260723182227) and live. Live has grown two more - `p_override_do_not_readmit` / `p_override_reason` - with no
--     committed file, so a 10-argument call could not be reviewed from the repository and would not replay. The override
--     is not wanted here anyway; see the do-not-readmit refusal below.
--   * It WIDENS NOBODY'S ACCESS. The gate is exactly the one `reactivate_resident` already enforces, so every caller could
--     already reactivate this resident directly; all this adds is doing it in one step with the lead. Whether a seat that
--     may convert but may NOT reactivate should be able to take this route is an owner decision, and the conservative
--     answer - no - is what is implemented.

-- Marks the leads that reached their resident by reactivation rather than by creating one. Nullable and additive: every
-- existing row stays as it is, and an ordinary conversion never sets it.
alter table public.lead
  add column if not exists reactivated_existing_resident_at timestamptz;

comment on column public.lead.reactivated_existing_resident_at is
  'Set by convert_lead_to_returning_resident(): this lead was converted by REACTIVATING an existing resident record, not by creating one. NULL on an ordinary conversion.';

create or replace function public.convert_lead_to_returning_resident(
  p_lead_id uuid,
  p_resident_id uuid,
  p_move_in_date date,
  p_facility_id uuid,
  p_bed_id uuid default null,
  p_profiles jsonb default '[]'::jsonb,
  p_move_in_time time without time zone default null,
  p_notes text default null,
  p_dry_run boolean default true
) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_lead record; v_res record; v_match record; v_reactivation jsonb; v_actor uuid;
begin
  -- 1. Authorization: the SAME predicate reactivate_resident enforces, checked here so a refusal costs nothing and reads
  -- clearly. reactivate_resident checks it again itself (it is SECURITY DEFINER and reads the real auth.uid(), which is
  -- preserved across this call), so this is defence in depth rather than the only gate.
  if not exists (
    select 1 from public.user_profile
     where id = auth.uid() and is_active = true
       and (is_admin = true or role in ('admin', 'app_manager') or department in ('admin', 'resident_services'))
  ) then
    raise exception 'Not authorized: reactivating a returning resident requires an admin or resident services role.'
      using errcode = '42501';
  end if;

  select * into v_lead from public.lead where id = p_lead_id;
  if not found then raise exception 'Lead not found.' using errcode = 'no_data_found'; end if;

  -- 2. The lead must still be open work. Converting one twice, or converting a lost lead, is a mistake, not a shortcut.
  if v_lead.converted_resident_id is not null then
    raise exception 'This lead is already linked to a resident record. Open that resident instead.' using errcode = 'check_violation';
  end if;
  if v_lead.status = 'closed_lost' then
    raise exception 'This lead is closed - lost. Reopen it before converting.' using errcode = 'check_violation';
  end if;

  select * into v_res from public.resident where id = p_resident_id and is_soft_deleted = false;
  if not found then raise exception 'Resident not found.' using errcode = 'no_data_found'; end if;

  -- 3. Only a DISCHARGED record is a returning resident. An active one means the person is already placed, and silently
  -- re-pointing a lead at them would hide a real data problem rather than fix one.
  if v_res.status <> 'discharged' then
    raise exception 'This route is only for a returning resident: % % is currently %, not discharged.',
      coalesce(v_res.first_name, ''), coalesce(v_res.last_name, ''), coalesce(v_res.status, 'unknown')
      using errcode = 'check_violation';
  end if;

  -- 4. THE SAFETY PROPERTY: the resident must actually be this lead's person. The test is the EXISTING duplicate matcher,
  -- so the definition of "the same person" lives in one place and cannot drift from the guard that raised the question.
  -- Without this, the function would be a way to attach any lead to any resident.
  select * into v_match
    from public.find_possible_duplicate_people(v_lead.first_name, v_lead.last_name, v_lead.date_of_birth, 'lead', v_lead.id) m
   where m.kind = 'resident' and m.id = p_resident_id and m.strong
   limit 1;
  if not found then
    raise exception 'That resident is not a confident match for this lead (name and date of birth must match). Check the record, or convert this lead as a new resident.'
      using errcode = 'check_violation';
  end if;

  -- 5. DO NOT READMIT is deliberately NOT overridable here. `reactivate_resident` accepts an override, but the only thing
  -- keeping that out of resident services' hands is the CLIENT predicate canOverrideDoNotReadmit (admin / app_manager
  -- only) - the RPC itself accepts it from anyone passing its coarser gate. If this function took an override argument it
  -- would become a SECOND, WIDER route to clearing a do-not-readmit flag, which is a privilege escalation dressed up as a
  -- convenience. A flagged person is sent to the Resident Reactivation wizard, where the admin-only override lives.
  if coalesce(v_res.do_not_readmit, false) then
    raise exception 'DO NOT READMIT: % % is flagged. An administrator must handle this in the Resident Reactivation wizard; it cannot be overridden from the pipeline.',
      coalesce(v_res.first_name, ''), coalesce(v_res.last_name, '') using errcode = 'check_violation';
  end if;

  -- 6. Reactivate through the ONE implementation that knows how. It closes the current stay and opens a numbered new one,
  -- sets the resident active, completes the old assignment, creates the new one, moves the bed, reactivates or creates the
  -- billing profiles, and honours do-not-readmit. Its dry run returns the preview without writing anything.
  v_reactivation := public.reactivate_resident(
    p_resident_id => p_resident_id,
    p_move_in_date => p_move_in_date,
    p_facility_id => p_facility_id,
    p_profiles => coalesce(p_profiles, '[]'::jsonb),
    p_move_in_time => p_move_in_time,
    p_bed_id => p_bed_id,
    p_notes => p_notes,
    p_dry_run => p_dry_run);

  if p_dry_run then
    return jsonb_build_object(
      'ok', true, 'dry_run', true,
      'lead', jsonb_build_object('id', v_lead.id, 'name', coalesce(v_lead.first_name, '') || ' ' || coalesce(v_lead.last_name, ''),
                                 'status', v_lead.status, 'will_link_to_resident', p_resident_id, 'will_close_as', 'placed'),
      'match', jsonb_build_object('score', v_match.match_score, 'reasons', v_match.match_reasons,
                                  'previous_discharge_date', v_match.discharge_date),
      'creates_resident', false,
      'reactivation', v_reactivation);
  end if;

  -- 7. Link the lead to the record it belongs to and close it as placed - the same two writes an ordinary conversion makes,
  -- so the pipeline, the board and every reader behave identically afterwards.
  v_actor := public.effective_actor_uuid();
  update public.lead
     set converted_resident_id = p_resident_id,
         status = 'placed',
         reactivated_existing_resident_at = now(),
         stage_entered_at = now(),
         last_activity_at = now(),
         snooze_until = null
   where id = p_lead_id;

  -- One pipeline event, in the shape the board and the lead timeline already read. `actor_user_id` is text here, and the
  -- actor is the mapped one (CLAUDE.md: effective_actor_uuid for "who", the real auth.uid() for "may they" - which is
  -- what the gate above and reactivate_resident both use).
  -- NOTE: public.record_audit_event() is a TRIGGER function and takes no arguments, so it is NOT called here; the audit
  -- trail for this change is this lead_event row plus whatever triggers already watch `lead`.
  insert into public.lead_event (lead_id, event_type, from_stage, to_stage, detail, severity, actor_user_id)
  values (p_lead_id, 'stage_change', v_lead.status, 'placed',
          'Converted as a RETURNING resident: linked to the existing record and reactivated it (stay ' ||
            coalesce(v_reactivation->>'stay_number', '?') || '). No second resident row was created.',
          'info', v_actor::text);

  return jsonb_build_object(
    'ok', true, 'dry_run', false,
    'lead', jsonb_build_object('id', p_lead_id, 'status', 'placed', 'converted_resident_id', p_resident_id),
    'creates_resident', false,
    'reactivation', v_reactivation);
end $$;

revoke all on function public.convert_lead_to_returning_resident(uuid, uuid, date, uuid, uuid, jsonb, time without time zone, text, boolean) from public, anon;
grant execute on function public.convert_lead_to_returning_resident(uuid, uuid, date, uuid, uuid, jsonb, time without time zone, text, boolean) to authenticated, service_role;

comment on function public.convert_lead_to_returning_resident(uuid, uuid, date, uuid, uuid, jsonb, time without time zone, text, boolean) is
  'TKT-01067. Converts a lead raised for a FORMER resident by linking it to that existing record and reactivating it, instead of inserting a second resident row. Refuses unless the caller may reactivate, the lead is open and unconverted, the resident is discharged, and find_possible_duplicate_people rates the two a STRONG match. Reactivation itself is delegated to reactivate_resident(). p_dry_run defaults to true.';
