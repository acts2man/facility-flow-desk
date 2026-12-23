-- Follow-up snoozes: a manager approves every snooze past the fourth, and someone can actually approve.
--
-- Before this, the 5th snooze needed `manager_approval_granted`, and after the 5th no snooze was ever allowed. Nothing
-- in the database or the app could set `manager_approval_granted`: "Request manager approval" only set
-- `approval_requested = true`, told nobody, and showed the person "A manager has been notified." So a follow-up
-- snoozed four times was stuck. It could only be completed, never snoozed again.
--
-- After this migration:
--   * Snoozes 1-4: unchanged (the 4th still notifies the note author through escalation_notified).
--   * Every snooze from the 5th on needs a fresh manager approval, which covers exactly ONE snooze. There is no hard
--     maximum any more: the approval step is the brake.
--   * note_request_snooze_approval: only for an OPEN follow-up at 4+ snoozes with no approval waiting or granted.
--     It records who asked (snooze_history entry 'approval_requested', by_user_id = the REAL login) and writes one
--     in-app system_alert per approver. No email, no task.
--   * note_decide_snooze_approval (new): an approver approves or declines. Approve sets manager_approval_granted;
--     decline clears the request so it can be asked again. Both are logged in snooze_history, close the approvers'
--     open alerts, and send one alert back to the person who asked.
--   * note_snooze_approvals_i_can_decide (new): the follow-ups on one resident the caller may decide, for the screen.
--
-- WHO APPROVES (routing from src/lib/snoozeLadder.js managerRoleFor, which already existed for this feature and is
-- mirrored here as note_snooze_manager_role; snoozeApproval.test.js fails if the two differ):
--   * the manager role of the assignee's role (the follow-up's assigned_to_role, or the assigned person's PRIMARY
--     functional role): e.g. Team Lead / overseer / home admin -> Home Director; everyone else -> Executive Director;
--     Executive Director -> App Manager; and
--   * always the executive tier (primary role executive_director or app_manager), as for every other approval
--     request in the CRM (approval tasks route to executive_director).
--   An approver must be an active login, may not decide a request they made themselves, and must be allowed the
--   note's type (note_follow_up_actor_ok: the note-type matrix and the overseer rule). Primary functional role only.
--
-- Security: every new or replaced function is SECURITY DEFINER, search_path = public, pg_temp, PUBLIC and anon
-- revoked; the three browser-callable ones are granted to authenticated. The helpers have no client grant. No table,
-- column, policy or grant on a table changes. The requester is read from snooze_history, which a direct insert can
-- never forge (note_follow_up_stamp_insert resets it to '[]').

-- ── helpers (no client EXECUTE) ───────────────────────────────────────────────

-- SQL twin of managerRoleFor() in src/lib/snoozeLadder.js.
create or replace function public.note_snooze_manager_role(p_role text)
returns text language sql immutable set search_path = public, pg_temp as $function$
  select case public.normalize_role(p_role)
    when 'accounting_manager' then 'executive_director'
    when 'accounting' then 'accounting_manager'
    when 'home_admin' then 'home_director'
    when 'home_overseer' then 'home_director'
    when 'compliance_manager' then 'home_director'
    when 'home_director' then 'executive_director'
    when 'office_manager' then 'executive_director'
    when 'resident_services_coordinator' then 'executive_director'
    when 'executive_director' then 'app_manager'
    when 'caregiver' then 'home_admin'
    else 'executive_director'
  end;
$function$;

-- The PRIMARY functional role of a login (same rule as note_actor_role(), for any user id).
create or replace function public.note_user_primary_role(p_user_id uuid)
returns text language sql stable security definer set search_path = public, pg_temp as $function$
  select public.normalize_role(fa.assigned_role)
    from public.user_profile up
    join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
   where up.id = p_user_id
   order by fa.assigned_role
   limit 1;
$function$;

-- The roles that may decide a snooze approval for this follow-up.
create or replace function public.note_snooze_approver_roles(p_follow_up_id uuid)
returns text[] language sql stable security definer set search_path = public, pg_temp as $function$
  select array(select distinct r from unnest(array[
           'executive_director', 'app_manager',
           public.note_snooze_manager_role(coalesce(fu.assigned_to_role, public.note_user_primary_role(fu.assigned_to_user_id)))
         ]) r where r is not null)
    from public.note_follow_up fu where fu.id = p_follow_up_id;
$function$;

-- Who asked for the approval now waiting (the newest 'approval_requested' history entry).
create or replace function public.note_snooze_requester(p_follow_up_id uuid)
returns uuid language sql stable security definer set search_path = public, pg_temp as $function$
  select (e->>'by_user_id')::uuid
    from public.note_follow_up fu,
         jsonb_array_elements(coalesce(fu.snooze_history, '[]'::jsonb)) with ordinality as h(e, i)
   where fu.id = p_follow_up_id and e->>'event_type' = 'approval_requested'
   order by i desc
   limit 1;
$function$;

-- May the CALLER decide this follow-up's snooze approval? (real auth.uid(), active, an approver role, not the
-- requester, allowed the note's type.)
create or replace function public.note_snooze_can_decide(p_follow_up_id uuid)
returns boolean language plpgsql stable security definer set search_path = public, pg_temp as $function$
declare fu public.note_follow_up%rowtype; n public.resident_note%rowtype; v_uid uuid := auth.uid();
begin
  if v_uid is null then return false; end if;
  select * into fu from public.note_follow_up where id = p_follow_up_id;
  if fu.id is null then return false; end if;
  select * into n from public.resident_note where id = fu.note_id;
  if n.id is null then return false; end if;
  if not exists (select 1 from public.user_profile up where up.id = v_uid and up.is_active is true) then return false; end if;
  if coalesce(public.note_actor_role(), '') <> all (public.note_snooze_approver_roles(fu.id)) then return false; end if;
  if public.note_snooze_requester(fu.id) is not distinct from v_uid then return false; end if;
  return public.note_follow_up_actor_ok(n.resident_id, n.note_type);
end; $function$;

-- ── note_snooze_follow_up: every snooze past the fourth needs its own approval ──
create or replace function public.note_snooze_follow_up(p_follow_up_id uuid, p_new_due_date date, p_reason_code text, p_reason_text text default null)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $function$
declare r note_follow_up%rowtype; n resident_note%rowtype; v_uid uuid := auth.uid(); v_notified boolean := false; v_prev date; v_rows int;
begin
  if v_uid is null then return jsonb_build_object('error','not_authorized'); end if;
  select * into r from note_follow_up where id = p_follow_up_id for update;
  if r.id is null then return jsonb_build_object('error','follow_up_not_found'); end if;
  select * into n from resident_note where id = r.note_id;
  if n.id is null then return jsonb_build_object('error','note_not_found'); end if;
  if not public.note_follow_up_actor_ok(n.resident_id, n.note_type) then return jsonb_build_object('error','not_authorized'); end if;
  if r.status is distinct from 'open' then return jsonb_build_object('error','follow_up_not_open'); end if;
  if r.snooze_count >= 4 and coalesce(r.manager_approval_granted,false) = false then
    return jsonb_build_object('error','manager_approval_required');
  end if;
  v_prev := r.due_date;
  if r.snooze_count = 3 then v_notified := true; end if;
  update note_follow_up set
    due_date = p_new_due_date,
    snooze_count = r.snooze_count + 1,
    escalation_notified = case when r.snooze_count = 3 then true else escalation_notified end,
    -- an approval covers exactly one snooze
    manager_approval_granted = case when r.snooze_count >= 4 then false else manager_approval_granted end,
    snooze_history = coalesce(snooze_history,'[]'::jsonb) || jsonb_build_object(
      'event_type','snoozed','previous_due_date', v_prev, 'new_due_date', p_new_due_date,
      'reason_code', p_reason_code, 'reason_text', p_reason_text, 'snoozed_at', now(), 'by_user_id', v_uid),
    updated_at = now()
    where id = p_follow_up_id and status = 'open';
  get diagnostics v_rows = row_count;
  if v_rows <> 1 then return jsonb_build_object('error','update_failed'); end if;
  return jsonb_build_object('success', true, 'notified_author', v_notified);
end; $function$;

-- ── note_request_snooze_approval: record who asked and alert the approvers ──
create or replace function public.note_request_snooze_approval(p_follow_up_id uuid)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $function$
declare fu note_follow_up%rowtype; n resident_note%rowtype; v_uid uuid := auth.uid(); v_rows int;
        v_roles text[]; v_count int := 0; r record;
begin
  if v_uid is null then return jsonb_build_object('error','not_authorized'); end if;
  select * into fu from note_follow_up where id = p_follow_up_id for update;
  if fu.id is null then return jsonb_build_object('error','follow_up_not_found'); end if;
  select * into n from resident_note where id = fu.note_id;
  if n.id is null then return jsonb_build_object('error','note_not_found'); end if;
  if not public.note_follow_up_actor_ok(n.resident_id, n.note_type) then return jsonb_build_object('error','not_authorized'); end if;
  if fu.status is distinct from 'open' then return jsonb_build_object('error','follow_up_not_open'); end if;
  if fu.snooze_count < 4 then return jsonb_build_object('error','approval_not_needed'); end if;
  if coalesce(fu.manager_approval_granted,false) then return jsonb_build_object('error','approval_already_granted'); end if;
  if coalesce(fu.approval_requested,false) then return jsonb_build_object('error','approval_already_requested'); end if;

  update note_follow_up set
    approval_requested = true,
    snooze_history = coalesce(snooze_history,'[]'::jsonb) || jsonb_build_object(
      'event_type','approval_requested','snoozed_at', now(), 'by_user_id', v_uid),
    updated_at = now()
    where id = p_follow_up_id and status = 'open';
  get diagnostics v_rows = row_count;
  if v_rows <> 1 then return jsonb_build_object('error','update_failed'); end if;

  v_roles := public.note_snooze_approver_roles(fu.id);
  for r in
    select distinct up.id
      from public.user_profile up
     where up.is_active is true
       and coalesce(up.exclude_from_task_assignment, false) = false
       and up.id <> v_uid
       and public.note_user_primary_role(up.id) = any (v_roles)
       and public.note_type_allowed(public.note_user_primary_role(up.id), n.note_type)
  loop
    insert into public.system_alert
      (alert_type, alert_domain, severity, assigned_to_user_id, title, description, action_url,
       context_key, source_entity_type, source_entity_id, triggered_by_action, escalation_status)
    values
      ('note_snooze_approval_requested', 'notes', 'warning', r.id::text,
       'Snooze approval requested',
       'A follow-up has been snoozed ' || fu.snooze_count || ' times. Approve or decline one more snooze on the resident''s Notes tab.',
       '/residents/' || n.resident_id::text || '?tab=notes&note=' || n.id::text,
       'note_snooze_approval_' || fu.id::text || '_' || r.id::text,
       'note_follow_up', fu.id::text, 'notes_module', 'none')
    on conflict (context_key) where resolved_at is null do nothing;
    get diagnostics v_rows = row_count;
    v_count := v_count + v_rows;
  end loop;

  return jsonb_build_object('success', true, 'requested', true, 'notified', v_count);
end; $function$;

-- ── note_decide_snooze_approval (new) ────────────────────────────────────────
create or replace function public.note_decide_snooze_approval(p_follow_up_id uuid, p_approve boolean, p_note text default null)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $function$
declare fu note_follow_up%rowtype; n resident_note%rowtype; v_uid uuid := auth.uid(); v_rows int; v_requester uuid;
        v_note text := nullif(btrim(coalesce(p_note, '')), '');
begin
  if v_uid is null then return jsonb_build_object('error','not_authorized'); end if;
  if p_approve is null then return jsonb_build_object('error','invalid_decision'); end if;
  if v_note is not null and length(v_note) > 500 then return jsonb_build_object('error','note_too_long'); end if;
  select * into fu from note_follow_up where id = p_follow_up_id for update;
  if fu.id is null then return jsonb_build_object('error','follow_up_not_found'); end if;
  select * into n from resident_note where id = fu.note_id;
  if n.id is null then return jsonb_build_object('error','note_not_found'); end if;
  if not public.note_snooze_can_decide(fu.id) then return jsonb_build_object('error','not_authorized'); end if;
  if fu.status is distinct from 'open' then return jsonb_build_object('error','follow_up_not_open'); end if;
  if not coalesce(fu.approval_requested,false) then return jsonb_build_object('error','no_request_waiting'); end if;
  v_requester := public.note_snooze_requester(fu.id);

  update note_follow_up set
    approval_requested = false,
    manager_approval_granted = p_approve,
    snooze_history = coalesce(snooze_history,'[]'::jsonb) || jsonb_build_object(
      'event_type', case when p_approve then 'approval_granted' else 'approval_declined' end,
      'snoozed_at', now(), 'by_user_id', public.effective_actor_uuid(v_uid), 'reason_text', v_note),
    updated_at = now()
    where id = p_follow_up_id and status = 'open' and approval_requested is true;
  get diagnostics v_rows = row_count;
  if v_rows <> 1 then return jsonb_build_object('error','update_failed'); end if;

  -- close every approver's open alert for this request
  update public.system_alert set resolved_at = now(), updated_at = now()
   where alert_type = 'note_snooze_approval_requested'
     and source_entity_type = 'note_follow_up' and source_entity_id = fu.id::text
     and resolved_at is null;

  -- tell the person who asked
  if v_requester is not null and v_requester <> v_uid then
    insert into public.system_alert
      (alert_type, alert_domain, severity, assigned_to_user_id, title, description, action_url,
       context_key, source_entity_type, source_entity_id, triggered_by_action, escalation_status)
    values
      ('note_snooze_approval_decided', 'notes', 'info', v_requester::text,
       case when p_approve then 'Snooze approved' else 'Snooze declined' end,
       case when p_approve then 'A manager approved one more snooze on your follow-up.'
            else 'A manager declined another snooze on your follow-up. Complete it, or ask again with more detail.' end,
       '/residents/' || n.resident_id::text || '?tab=notes&note=' || n.id::text,
       'note_snooze_decided_' || fu.id::text || '_' || extract(epoch from now())::bigint::text,
       'note_follow_up', fu.id::text, 'notes_module', 'none')
    on conflict (context_key) where resolved_at is null do nothing;
  end if;

  return jsonb_build_object('success', true, 'approved', p_approve);
end; $function$;

-- ── note_snooze_approvals_i_can_decide (new): for the Notes tab ──────────────
create or replace function public.note_snooze_approvals_i_can_decide(p_resident_id uuid)
returns setof uuid language sql stable security definer set search_path = public, pg_temp as $function$
  select fu.id from public.note_follow_up fu
   where fu.resident_id = p_resident_id
     and fu.status = 'open' and fu.approval_requested is true and fu.deleted_at is null
     and public.note_snooze_can_decide(fu.id);
$function$;

-- ── grants ────────────────────────────────────────────────────────────────────
revoke all on function public.note_snooze_manager_role(text) from public, anon, authenticated;
revoke all on function public.note_user_primary_role(uuid) from public, anon, authenticated;
revoke all on function public.note_snooze_approver_roles(uuid) from public, anon, authenticated;
revoke all on function public.note_snooze_requester(uuid) from public, anon, authenticated;
revoke all on function public.note_snooze_can_decide(uuid) from public, anon, authenticated;
revoke all on function public.note_snooze_follow_up(uuid, date, text, text) from public, anon;
revoke all on function public.note_request_snooze_approval(uuid) from public, anon;
revoke all on function public.note_decide_snooze_approval(uuid, boolean, text) from public, anon;
revoke all on function public.note_snooze_approvals_i_can_decide(uuid) from public, anon;
grant execute on function public.note_snooze_follow_up(uuid, date, text, text) to authenticated;
grant execute on function public.note_request_snooze_approval(uuid) to authenticated;
grant execute on function public.note_decide_snooze_approval(uuid, boolean, text) to authenticated;
grant execute on function public.note_snooze_approvals_i_can_decide(uuid) to authenticated;
