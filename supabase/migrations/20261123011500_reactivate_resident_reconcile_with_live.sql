-- Reconcile `reactivate_resident` with the function that is actually running in production, and close the
-- unauthenticated EXECUTE grants that came with its original migration.
--
-- THE DRIFT, measured on live (project ntkmjjfjlipdqxkykrtw) on 2026-11-23:
--   live:  ONE function, 10 arguments  (… p_dry_run, p_override_do_not_readmit, p_override_reason)
--   repo:  ONE function,  8 arguments  (committed in 20260723182227_reactivate_resident_rpcs.sql)
--
-- The committed version is not an older formatting of the same thing. It is materially different, and WORSE:
--
--   1. It accepts `p_bed_id` and then IGNORES IT. It never checks the bed exists, never checks the bed is in the
--      chosen home, never checks the bed is free, never writes `assignment`, never sets `bed.status = 'occupied'`,
--      never releases the old bed, and never sets `resident.assigned_bed_id` / `assigned_room_id`. Since placement is
--      derived from Assignment -> Bed -> Room -> Facility (architecture rule 1), a reactivation through the committed
--      version produces a resident who is active and billed but UNPLACED - absent from the census and the bed board.
--   2. It has NO do-not-readmit check at all. Live refuses a flagged resident unless an override is passed with a
--      reason, and records the clearing. The committed version would reactivate a flagged person silently.
--
-- WHY THAT IS URGENT RATHER THAN UNTIDY:
--   * Re-applying the committed file to live would ADD the 8-argument function beside the 10-argument one. A call with
--     eight positional arguments then matches both, and PostgreSQL raises "function … is not unique". That is exactly
--     what `convert_lead_to_returning_resident` does (TKT-01067, 20261122054617), so the returning-resident route
--     would stop working - and the ambiguity was reproduced on a throwaway cluster while proving that migration.
--   * A replay from empty (which is how Supabase branching builds a preview branch - see CLAUDE.md section 0A) creates
--     ONLY the 8-argument version, so every environment built from the repository has the two defects above.
--
-- THE CORRECTION, in the smallest form that fixes both directions:
--   * drop the 8-argument overload if it is present (it is not on live, so this is a no-op there; on a replay it is
--     the whole point), then
--   * create the 10-argument function with the body READ FROM LIVE, plus ONE fix (below) and nothing else. The proof
--     substitutes that fix back out and asserts the result is md5 7f6dd152ec91a9d4ea7571e688a1ebd3 / 7878 bytes, the
--     body measured on live - so "live plus exactly one stated change" is checked rather than asserted.
--
-- THE ONE FIX - a crash in live, found by running the real function with no bed:
--   `v_bed` is a RECORD, filled in only when `p_bed_id is not null`. The resident UPDATE that follows then reads
--   `coalesce(v_bed.room_id, assigned_room_id)` UNCONDITIONALLY. PL/pgSQL passes variables to that statement as
--   parameters, so with no bed it evaluates an unassigned record and raises
--       ERROR:  record "v_bed" is not assigned yet
--   The whole `else` branch below it - the one that warns "No bed selected. Resident will show as UNPLACED" - is
--   therefore unreachable: reactivating without a bed cannot succeed on live today. It is reachable from the CRM,
--   because `convert_lead_to_returning_resident` (TKT-01067) defaults `p_bed_id` to NULL, so a returning-resident
--   conversion with no bed chosen fails with that internal error instead of placing them unplaced as designed.
--   The fix is the smallest possible: a scalar `v_room_id uuid`, set inside the bed branch, used in the UPDATE. With a
--   bed, every write is identical to today's; with no bed, the intended warning path now runs. Nothing else is touched.
--
-- SECURITY, found while doing this. Three functions created by that same 2026-07-23 migration still carry
-- PostgreSQL's default `GRANT EXECUTE TO PUBLIC`, which `anon` inherits:
--   * reactivate_resident        - SECURITY DEFINER. Its first statement checks auth.uid(), so an anonymous caller is
--                                  refused; nothing leaked. The grant is still wrong and is removed.
--   * suggest_billing_rate       - SECURITY DEFINER with NO authorization check of any kind. An unauthenticated caller
--                                  who has a resident id and a payer alias id gets that resident's monthly rate and an
--                                  invoice number back, bypassing RLS entirely. This one is a real disclosure.
--   * find_possible_duplicate_residents - SECURITY INVOKER, so it runs as the caller; `resident`'s only policy is
--                                  scoped to the `authenticated` role, so anon reads nothing today. Removed anyway.
-- Only the grants change. No body is rewritten and no new authorization check is added to `suggest_billing_rate`,
-- because that would change what signed-in users can do and is the owner's call (recorded as a follow-up).
--
-- NOT CHANGED: the duplicate-person guard, find_possible_duplicate_people, the client gates, and
-- convert_lead_to_returning_resident's safety properties (strong match + discharged + open lead, no INSERT into
-- resident, no do-not-readmit override). Its call is made immune to a future overload - see the end of this file.

-- 1. The stale overload ---------------------------------------------------------------------------------------------
-- `create or replace` cannot replace a function with a different argument list: it creates a second one. So the 8-arg
-- version has to be dropped by name. `if exists` keeps this idempotent and keeps it a no-op on live.
drop function if exists public.reactivate_resident(uuid, date, uuid, jsonb, time without time zone, uuid, text, boolean);

-- 2. The function as production actually runs it ---------------------------------------------------------------------
create or replace function public.reactivate_resident(
  p_resident_id uuid,
  p_move_in_date date,
  p_facility_id uuid,
  p_profiles jsonb default '[]'::jsonb,
  p_move_in_time time without time zone default null,
  p_bed_id uuid default null,
  p_notes text default null,
  p_dry_run boolean default true,
  p_override_do_not_readmit boolean default false,
  p_override_reason text default null
) returns jsonb language plpgsql security definer set search_path to 'public' as $fn$
declare
  v_res record; v_llc text; v_fac_name text; v_stay_no int;
  v_prof jsonb; v_pid uuid; v_created int := 0; v_reactivated int := 0;
  v_bed record; v_old_bed uuid; v_room_id uuid;
  v_actions jsonb := '[]'::jsonb; v_result jsonb; v_bed_json jsonb := 'null'::jsonb;
begin
  if not exists (
    select 1 from user_profile
     where id = auth.uid() and is_active = true
       and (is_admin = true or role in ('admin','app_manager') or department in ('admin','resident_services'))
  ) then
    raise exception 'Not authorized: reactivation requires an admin or resident services role.';
  end if;

  select * into v_res from resident where id = p_resident_id and is_soft_deleted = false;
  if not found then raise exception 'Resident not found.'; end if;
  if p_move_in_date is null then raise exception 'Move-in date is required.'; end if;

  if coalesce(v_res.do_not_readmit, false) = true and p_override_do_not_readmit is not true then
    raise exception 'DO NOT READMIT: % % is flagged and cannot be reactivated. Clear the flag or supply an override with a reason.',
      coalesce(v_res.first_name,''), coalesce(v_res.last_name,'') using errcode = 'check_violation';
  end if;

  select llc_id, name into v_llc, v_fac_name from facility where id = p_facility_id;
  if v_llc is null then raise exception 'Facility not found.'; end if;

  if p_bed_id is not null then
    select b.id, b.bed_label, b.status, b.room_id, rm.room_number, rm.facility_id
      into v_bed from bed b join room rm on rm.id = b.room_id where b.id = p_bed_id;
    if not found then raise exception 'Bed not found.'; end if;
    if v_bed.facility_id <> p_facility_id then
      raise exception 'Bed %-% is not in the selected home.', v_bed.room_number, v_bed.bed_label;
    end if;
    if exists (select 1 from assignment a
                where a.bed_id = p_bed_id and a.status = 'active' and a.resident_id <> p_resident_id) then
      raise exception 'Bed %-% is already occupied.', v_bed.room_number, v_bed.bed_label;
    end if;
    v_bed_json := jsonb_build_object('bed_id', v_bed.id, 'room', v_bed.room_number, 'bed', v_bed.bed_label);
    v_room_id := v_bed.room_id;
  end if;

  select coalesce(max(stay_number),0) + 1 into v_stay_no from resident_stay where resident_id = p_resident_id;

  begin
    update resident_stay
       set is_current = false,
           discharge_date = coalesce(discharge_date, v_res.discharge_date),
           notes = coalesce(notes,'') || ' | closed by reactivation ' || p_move_in_date
     where resident_id = p_resident_id and is_current;

    insert into resident_stay (resident_id, stay_number, move_in_date, move_in_time, facility_id,
                               llc_id, placement_type, is_current, created_by, notes)
    values (p_resident_id, v_stay_no, p_move_in_date, p_move_in_time, p_facility_id,
            v_llc, v_res.placement_type, true, auth.uid(), p_notes);

    v_old_bed := v_res.assigned_bed_id;

    update resident
       set status = 'active', move_in_date = p_move_in_date, discharge_date = null,
           assigned_facility_id = p_facility_id, llc_id = v_llc,
           assigned_bed_id  = coalesce(p_bed_id, assigned_bed_id),
           assigned_room_id = coalesce(v_room_id, assigned_room_id)
     where id = p_resident_id;

    if p_bed_id is not null then
      update assignment
         set status = 'completed',
             end_date = coalesce(end_date, greatest(start_date, p_move_in_date - 1))
       where resident_id = p_resident_id and status = 'active';

      insert into assignment (resident_id, bed_id, start_date, status)
      values (p_resident_id, p_bed_id, p_move_in_date, 'active');

      update bed set status = 'occupied' where id = p_bed_id;
      if v_old_bed is not null and v_old_bed <> p_bed_id then
        update bed set status = 'vacant'
         where id = v_old_bed
           and not exists (select 1 from assignment a2 where a2.bed_id = v_old_bed and a2.status = 'active');
      end if;
      v_actions := v_actions || jsonb_build_object('action','assigned_bed','bed', v_bed_json);
    else
      v_actions := v_actions || jsonb_build_object('action','no_bed_assigned',
        'warning','No bed selected. Resident will show as UNPLACED and will not appear on the census or bed board.');
    end if;

    if coalesce(v_res.do_not_readmit,false) = true and p_override_do_not_readmit is true then
      update resident set do_not_readmit = false,
             do_not_readmit_reason = coalesce(do_not_readmit_reason,'') ||
               ' | cleared on reactivation ' || p_move_in_date || ': ' || coalesce(p_override_reason,'no reason given')
       where id = p_resident_id;
      v_actions := v_actions || jsonb_build_object('action','do_not_readmit_overridden','reason', p_override_reason);
    end if;

    for v_prof in select * from jsonb_array_elements(coalesce(p_profiles,'[]'::jsonb)) loop
      if (v_prof->>'billing_profile_id') is not null then
        v_pid := (v_prof->>'billing_profile_id')::uuid;
        update billing_profile
           set status='active', billing_active=true, recurring_enabled=coalesce((v_prof->>'recurring_enabled')::boolean, true),
               recurring_frequency=coalesce(v_prof->>'recurring_frequency', recurring_frequency, 'monthly'),
               rate_amount=coalesce((v_prof->>'rate_amount')::numeric, rate_amount),
               rate_type=coalesce(v_prof->>'rate_type', rate_type),
               start_date=p_move_in_date, end_date=null,
               next_invoice_date=coalesce((v_prof->>'next_invoice_date')::date, next_invoice_date),
               is_primary=coalesce((v_prof->>'is_primary')::boolean, is_primary),
               billing_setup_complete=true, hold_services=false
         where id = v_pid and resident_id = p_resident_id;
        v_reactivated := v_reactivated + 1;
        v_actions := v_actions || jsonb_build_object('action','reactivated_profile','billing_profile_id',v_pid);
      else
        insert into billing_profile (resident_id, payer_alias_id, payer_name, rate_type, rate_amount,
                                     status, billing_active, recurring_enabled, recurring_frequency,
                                     start_date, next_invoice_date, is_primary, billing_setup_complete)
        values (p_resident_id, (v_prof->>'payer_alias_id')::uuid, v_prof->>'payer_name',
                coalesce(v_prof->>'rate_type','monthly'), (v_prof->>'rate_amount')::numeric,
                'active', true, coalesce((v_prof->>'recurring_enabled')::boolean, true),
                coalesce(v_prof->>'recurring_frequency','monthly'),
                p_move_in_date, (v_prof->>'next_invoice_date')::date,
                coalesce((v_prof->>'is_primary')::boolean, false), true)
        returning id into v_pid;
        v_created := v_created + 1;
        v_actions := v_actions || jsonb_build_object('action','created_profile','billing_profile_id',v_pid,
                                                    'warning','New profile creation may trigger catch-up invoicing.');
      end if;
    end loop;

    v_result := jsonb_build_object(
      'ok', true, 'dry_run', p_dry_run,
      'resident', jsonb_build_object('id', p_resident_id,
        'name', coalesce(v_res.first_name,'') || ' ' || coalesce(v_res.last_name,''),
        'previous_status', v_res.status, 'new_status','active',
        'previous_move_in', v_res.move_in_date, 'new_move_in', p_move_in_date,
        'previous_discharge', v_res.discharge_date,
        'facility', v_fac_name, 'llc_id', v_llc),
      'stay_number', v_stay_no, 'bed', v_bed_json,
      'profiles_reactivated', v_reactivated, 'profiles_created', v_created,
      'actions', v_actions);

    if p_dry_run then raise exception 'DRYRUN:%', v_result::text; end if;
  exception when others then
    if SQLERRM like 'DRYRUN:%' then return substring(SQLERRM from 8)::jsonb; else raise; end if;
  end;

  return v_result;
end $fn$;

comment on function public.reactivate_resident(uuid, date, uuid, jsonb, time without time zone, uuid, text, boolean, boolean, text) is
  'Reactivates a discharged resident: closes the current stay, opens the next one, places them in the given bed (assignment + bed status + the denormalised copies), reactivates or creates billing profiles, and refuses a do-not-readmit resident unless an override is passed with a reason. p_dry_run defaults to true and returns the preview with every write rolled back. Committed in 20261123011500 from the body running on live; the 8-argument version this replaces ignored p_bed_id entirely and had no do-not-readmit check.';

-- 3. Only signed-in callers ------------------------------------------------------------------------------------------
-- PostgreSQL grants EXECUTE to PUBLIC on a new function, and `anon` inherits that. These three have carried it since
-- 2026-07-23. Signed-in access is unchanged; a service_role grant is added where it already applied through PUBLIC.
do $grants$
declare r record;
begin
  for r in
    select p.oid::regprocedure::text as sig
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public'
       and p.proname in ('reactivate_resident', 'suggest_billing_rate', 'find_possible_duplicate_residents')
  loop
    execute format('revoke all on function %s from public', r.sig);
    execute format('revoke all on function %s from anon', r.sig);
    execute format('grant execute on function %s to authenticated', r.sig);
    execute format('grant execute on function %s to service_role', r.sig);
  end loop;
end $grants$;

-- 4. The returning-resident conversion cannot bind to the wrong overload ---------------------------------------------
-- The function from 20261122054617, VERBATIM apart from two added arguments on its reactivate_resident call. Nothing
-- else about it moves: the same signature, the same gate, the same strong-match and discharged tests, the same refusal
-- messages and error codes, the same lead_event row ('stage_change', with from_stage / to_stage), the same dry-run
-- payload the client reads, and the same grants and comment. A diff against that file shows only the call.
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
    p_dry_run => p_dry_run,
    -- Added by 20261123011500. Two reasons, both about the overload this migration removes: NAMED arguments cannot be
    -- satisfied by an 8-argument version, so if one is ever re-introduced this call resolves instead of failing as
    -- ambiguous; and passing the override explicitly as false states in the code what the comment above says - this
    -- route never clears a do-not-readmit flag.
    p_override_do_not_readmit => false,
    p_override_reason => null);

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
