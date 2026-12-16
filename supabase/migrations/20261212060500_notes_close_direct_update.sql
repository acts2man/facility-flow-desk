-- Resident notes: close the direct-UPDATE back door on resident_note, care_note and note_follow_up.
--
-- WHY. After #1461 closed direct DELETE, each of the three tables still carried an UPDATE policy
-- (<table>_update_authenticated, USING true / WITH CHECK true) and authenticated held table UPDATE, so any
-- signed-in login could change any note or follow-up straight through the API: another person's body,
-- author_user_id, deleted_at, edit_history, a follow-up's assignee, status or due date. The rules in
-- note_edit / note_soft_delete / note_restore were advice, not a lock.
--
-- WHAT THIS DOES (owner decision 2026-12-12, "Option A": no behaviour change for anyone who is allowed today).
--   1. Every database function that writes these tables becomes SECURITY DEFINER with search_path = public,
--      so it keeps working once the caller can no longer UPDATE the tables itself. PUBLIC and anon lose
--      EXECUTE (they had it); authenticated keeps it.
--        note_edit, note_soft_delete, note_restore            - same rules as live (App Manager, Executive Director,
--                                                               platform admin, or the author inside the time window).
--        note_complete_follow_up, note_snooze_follow_up,
--        note_request_snooze_approval                         - had NO caller check at all. They now require the
--                                                               caller's PRIMARY functional role to be allowed to
--                                                               access the note's type (note_type_allowed, a SQL copy
--                                                               of NOTE_TYPE_MATRIX in src/lib/permissions.js).
--        note_reassign_follow_up                              - rewritten: a user OR a role, the other column NULLed,
--                                                               the 'reassigned' snooze_history entry written here.
--                                                               Same caller check as above.
--        note_set_pinned (new)                                - the pin toggle; same gate as note_edit.
--   2. Because a definer function ignores row security (FORCE RLS is off), the two restrictive overseer policies on
--      resident_note (care notes only, her own homes only) are rebuilt INSIDE every function (note_overseer_ok):
--      a login that overseer_lock_applies() flags may only touch a care note of a resident she covers.
--   3. Nothing reports success when nothing changed. Every UPDATE is followed by GET DIAGNOSTICS; a primary UPDATE
--      that touches no row returns {error:'update_failed'}, and a LATER step that touches no row raises, which rolls
--      the whole call back (so a half-completed follow-up can never be left behind).
--   4. complete / snooze refuse a follow-up that is no longer open ('follow_up_not_open'). The screen already hides
--      the buttons for those; nothing else about who may act changes (the "must be the assignee" rule is Option B and
--      is NOT part of this).
--   5. The three *_update_authenticated policies are dropped and UPDATE is revoked from authenticated (and anon /
--      PUBLIC) on the three tables. SELECT and INSERT policies, the two overseer restrictive policies, and the
--      INSERT grant are untouched. service_role keeps BYPASSRLS. INSERT-time checks are a separate decision.
--
-- Callers read the outcome from the returned jsonb ({success:true} | {error:'...'}), exactly as before; the screen now
-- also reads {error} for the pin toggle, complete, request-approval and reassign (src/lib/noteRpcResult.js).
--
-- Roles: the edit / delete / restore / pin override list compares user_profile.role (the PLATFORM role), as live does
-- today. It is deliberately NOT widened and accounting_manager is NOT re-added.
-- Matrix drift: src/lib/__tests__/notesCloseDirectUpdate.test.js fails if note_type_allowed() and NOTE_TYPE_MATRIX differ.

-- ── internal helpers (no client EXECUTE) ──────────────────────────────────────

-- SQL copy of NOTE_TYPE_MATRIX (src/lib/permissions.js). Read and write are identical; a role not listed gets nothing.
create or replace function public.note_type_allowed(p_role text, p_note_type text)
returns boolean language sql immutable set search_path = public as $function$
  select coalesce(
    case
      when public.normalize_role(p_role) in ('caregiver', 'home_overseer') then p_note_type = 'care'
      when public.normalize_role(p_role) in ('placement_agent', 'accounting_manager', 'home_admin', 'home_director', 'office_manager',
                                             'executive_director', 'app_manager', 'resident_services_coordinator', 'compliance_manager')
        then p_note_type in ('care', 'billing_general', 'billing_collections', 'administrative', 'internal')
      else false
    end, false);
$function$;

-- The caller's PRIMARY functional role (the same join overseer_lock_applies() uses), normalised. NULL when none.
create or replace function public.note_actor_role()
returns text language sql stable security definer set search_path = public as $function$
  select public.normalize_role(fa.assigned_role)
    from public.user_profile up
    join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
   where up.id = auth.uid()
   order by fa.assigned_role
   limit 1;
$function$;

-- The overseer rule, rebuilt from the two restrictive policies on resident_note: a login flagged by
-- overseer_lock_applies() may only touch a care note of a resident she covers. Everyone else: true.
create or replace function public.note_overseer_ok(p_resident_id uuid, p_note_type text)
returns boolean language sql stable security definer set search_path = public as $function$
  select (not (select public.overseer_lock_applies()))
      or (p_note_type = 'care' and public.overseer_can_access_resident(p_resident_id::text));
$function$;

-- May the caller act on a follow-up of a note of this type for this resident? (Option A.)
create or replace function public.note_follow_up_actor_ok(p_resident_id uuid, p_note_type text)
returns boolean language sql stable security definer set search_path = public as $function$
  select auth.uid() is not null
     and public.note_type_allowed(public.note_actor_role(), p_note_type)
     and public.note_overseer_ok(p_resident_id, p_note_type);
$function$;

revoke all on function public.note_type_allowed(text, text) from public, anon, authenticated;
revoke all on function public.note_actor_role() from public, anon, authenticated;
revoke all on function public.note_overseer_ok(uuid, text) from public, anon, authenticated;
revoke all on function public.note_follow_up_actor_ok(uuid, text) from public, anon, authenticated;

-- ── note_edit ─────────────────────────────────────────────────────────────────
-- Live's body (as of 20261212052500) plus: definer, a signed-in check, the overseer rule, a row lock, a row-count check.
create or replace function public.note_edit(p_note_id uuid, p_body text)
returns jsonb language plpgsql security definer set search_path = public as $function$
declare n resident_note%rowtype; v_uid uuid := auth.uid(); v_role text; v_ok boolean := false; v_rows int;
begin
  if v_uid is null then return jsonb_build_object('error','not_authorized'); end if;
  select * into n from resident_note where id = p_note_id for update;
  if n.id is null then return jsonb_build_object('error','note_not_found'); end if;
  if not public.note_overseer_ok(n.resident_id, n.note_type) then return jsonb_build_object('error','not_authorized'); end if;
  if n.deleted_at is not null then return jsonb_build_object('error','note_deleted'); end if;
  select role into v_role from user_profile where id = v_uid;
  if n.author_user_id = v_uid and now() - n.created_at <= interval '24 hours' then v_ok := true; end if;
  if v_role in ('app_manager','executive_director','admin') then v_ok := true; end if;
  if not v_ok then return jsonb_build_object('error','not_authorized'); end if;
  if p_body is null or length(btrim(p_body)) = 0 then return jsonb_build_object('error','empty_body'); end if;
  if p_body = n.body then return jsonb_build_object('success', true, 'unchanged', true); end if;
  update resident_note set
    edit_history = coalesce(edit_history,'[]'::jsonb) || jsonb_build_object(
      'edited_by_user_id', v_uid, 'edited_by_role', v_role,
      'edited_at', now(), 'previous_body', n.body),
    body = p_body, edited_at = now(), edited_by_user_id = v_uid, updated_at = now()
    where id = p_note_id;
  get diagnostics v_rows = row_count;
  if v_rows <> 1 then return jsonb_build_object('error','update_failed'); end if;
  return jsonb_build_object('success', true);
end; $function$;

-- ── note_set_pinned (new) ─────────────────────────────────────────────────────
-- The pin toggle used to be a direct UPDATE of resident_note.pinned, gated on the screen by canEditNote. Same gate here:
-- the author inside 24 hours, or app_manager / executive_director / admin; never a deleted note.
create or replace function public.note_set_pinned(p_note_id uuid, p_pinned boolean)
returns jsonb language plpgsql security definer set search_path = public as $function$
declare n resident_note%rowtype; v_uid uuid := auth.uid(); v_role text; v_ok boolean := false; v_rows int;
begin
  if v_uid is null then return jsonb_build_object('error','not_authorized'); end if;
  if p_pinned is null then return jsonb_build_object('error','invalid_value'); end if;
  select * into n from resident_note where id = p_note_id for update;
  if n.id is null then return jsonb_build_object('error','note_not_found'); end if;
  if not public.note_overseer_ok(n.resident_id, n.note_type) then return jsonb_build_object('error','not_authorized'); end if;
  if n.deleted_at is not null then return jsonb_build_object('error','note_deleted'); end if;
  select role into v_role from user_profile where id = v_uid;
  if n.author_user_id = v_uid and now() - n.created_at <= interval '24 hours' then v_ok := true; end if;
  if v_role in ('app_manager','executive_director','admin') then v_ok := true; end if;
  if not v_ok then return jsonb_build_object('error','not_authorized'); end if;
  if coalesce(n.pinned, false) = p_pinned then return jsonb_build_object('success', true, 'unchanged', true, 'pinned', p_pinned); end if;
  update resident_note set pinned = p_pinned, updated_at = now() where id = p_note_id;
  get diagnostics v_rows = row_count;
  if v_rows <> 1 then return jsonb_build_object('error','update_failed'); end if;
  return jsonb_build_object('success', true, 'pinned', p_pinned);
end; $function$;

-- ── note_soft_delete ──────────────────────────────────────────────────────────
create or replace function public.note_soft_delete(p_note_id uuid)
returns jsonb language plpgsql security definer set search_path = public as $function$
declare n resident_note%rowtype; v_uid uuid := auth.uid(); v_role text; v_ok boolean := false; v_rows int;
begin
  if v_uid is null then return jsonb_build_object('error','not_authorized'); end if;
  select * into n from resident_note where id = p_note_id for update;
  if n.id is null then return jsonb_build_object('error','note_not_found'); end if;
  if not public.note_overseer_ok(n.resident_id, n.note_type) then return jsonb_build_object('error','not_authorized'); end if;
  select role into v_role from user_profile where id = v_uid;
  if n.author_user_id = v_uid and now() - n.created_at <= interval '1 hour' then v_ok := true; end if;
  if v_role in ('app_manager','executive_director','admin') then v_ok := true; end if;
  if not v_ok then return jsonb_build_object('error','not_authorized'); end if;
  update resident_note set deleted_at = now(), updated_at = now() where id = p_note_id;
  get diagnostics v_rows = row_count;
  if v_rows <> 1 then return jsonb_build_object('error','update_failed'); end if;
  -- cancelling the open follow-ups may legitimately touch zero rows (none were open)
  update note_follow_up set status = 'cancelled', cancelled_reason = 'note_deleted', updated_at = now()
    where note_id = p_note_id and status = 'open';
  return jsonb_build_object('success', true);
end; $function$;

-- ── note_restore ──────────────────────────────────────────────────────────────
create or replace function public.note_restore(p_note_id uuid)
returns jsonb language plpgsql security definer set search_path = public as $function$
declare n resident_note%rowtype; v_uid uuid := auth.uid(); v_role text; v_ok boolean := false; v_rows int;
begin
  if v_uid is null then return jsonb_build_object('error','not_authorized'); end if;
  select * into n from resident_note where id = p_note_id for update;
  if n.id is null then return jsonb_build_object('error','note_not_found'); end if;
  if not public.note_overseer_ok(n.resident_id, n.note_type) then return jsonb_build_object('error','not_authorized'); end if;
  if n.deleted_at is null then return jsonb_build_object('success', true, 'already_active', true); end if;
  select role into v_role from user_profile where id = v_uid;
  if n.author_user_id = v_uid then v_ok := true; end if;
  if v_role in ('app_manager','executive_director','admin') then v_ok := true; end if;
  if not v_ok then return jsonb_build_object('error','not_authorized'); end if;
  update resident_note set deleted_at = null, updated_at = now() where id = p_note_id;
  get diagnostics v_rows = row_count;
  if v_rows <> 1 then return jsonb_build_object('error','update_failed'); end if;
  -- reopening the follow-ups this delete cancelled may legitimately touch zero rows
  update note_follow_up set status = 'open', cancelled_reason = null, updated_at = now()
    where note_id = p_note_id and status = 'cancelled' and cancelled_reason = 'note_deleted';
  return jsonb_build_object('success', true);
end; $function$;

-- ── note_complete_follow_up ───────────────────────────────────────────────────
create or replace function public.note_complete_follow_up(p_follow_up_id uuid, p_completion_reply text default null)
returns jsonb language plpgsql security definer set search_path = public as $function$
declare fu note_follow_up%rowtype; n resident_note%rowtype; v_uid uuid := auth.uid(); v_role text; v_rows int;
begin
  if v_uid is null then return jsonb_build_object('error','not_authorized'); end if;
  select * into fu from note_follow_up where id = p_follow_up_id for update;
  if fu.id is null then return jsonb_build_object('error','follow_up_not_found'); end if;
  select * into n from resident_note where id = fu.note_id for update;
  if n.id is null then return jsonb_build_object('error','note_not_found'); end if;
  if not public.note_follow_up_actor_ok(n.resident_id, n.note_type) then return jsonb_build_object('error','not_authorized'); end if;
  if fu.status is distinct from 'open' then return jsonb_build_object('error','follow_up_not_open'); end if;
  select role into v_role from user_profile where id = v_uid;
  update note_follow_up
    set status = 'completed', completed_at = now(), completed_by = v_uid, updated_at = now()
    where id = p_follow_up_id and status = 'open';
  get diagnostics v_rows = row_count;
  if v_rows <> 1 then return jsonb_build_object('error','update_failed'); end if;
  update resident_note
    set thread = coalesce(thread,'[]'::jsonb) || jsonb_build_object(
          'author_user_id', v_uid, 'author_role', v_role,
          'created_at', now(), 'kind', 'completion', 'body', coalesce(p_completion_reply,'')),
        updated_at = now()
    where id = n.id;
  get diagnostics v_rows = row_count;
  -- the follow-up is already marked completed in this transaction: raising undoes it, so it is never left half done
  if v_rows <> 1 then raise exception 'update_failed'; end if;
  return jsonb_build_object('success', true);
end; $function$;

-- ── note_snooze_follow_up ─────────────────────────────────────────────────────
create or replace function public.note_snooze_follow_up(p_follow_up_id uuid, p_new_due_date date, p_reason_code text, p_reason_text text default null)
returns jsonb language plpgsql security definer set search_path = public as $function$
declare r note_follow_up%rowtype; n resident_note%rowtype; v_uid uuid := auth.uid(); v_notified boolean := false; v_prev date; v_rows int;
begin
  if v_uid is null then return jsonb_build_object('error','not_authorized'); end if;
  select * into r from note_follow_up where id = p_follow_up_id for update;
  if r.id is null then return jsonb_build_object('error','follow_up_not_found'); end if;
  select * into n from resident_note where id = r.note_id;
  if n.id is null then return jsonb_build_object('error','note_not_found'); end if;
  if not public.note_follow_up_actor_ok(n.resident_id, n.note_type) then return jsonb_build_object('error','not_authorized'); end if;
  if r.status is distinct from 'open' then return jsonb_build_object('error','follow_up_not_open'); end if;
  if r.snooze_count >= 5 then return jsonb_build_object('error','max_snoozes'); end if;
  if r.snooze_count = 4 and coalesce(r.manager_approval_granted,false) = false then
    return jsonb_build_object('error','manager_approval_required');
  end if;
  v_prev := r.due_date;
  if r.snooze_count = 3 then v_notified := true; end if;
  update note_follow_up set
    due_date = p_new_due_date,
    snooze_count = r.snooze_count + 1,
    escalation_notified = case when r.snooze_count = 3 then true else escalation_notified end,
    manager_approval_granted = case when r.snooze_count = 4 then false else manager_approval_granted end,
    snooze_history = coalesce(snooze_history,'[]'::jsonb) || jsonb_build_object(
      'event_type','snoozed','previous_due_date', v_prev, 'new_due_date', p_new_due_date,
      'reason_code', p_reason_code, 'reason_text', p_reason_text, 'snoozed_at', now()),
    updated_at = now()
    where id = p_follow_up_id and status = 'open';
  get diagnostics v_rows = row_count;
  if v_rows <> 1 then return jsonb_build_object('error','update_failed'); end if;
  return jsonb_build_object('success', true, 'notified_author', v_notified);
end; $function$;

-- ── note_request_snooze_approval ──────────────────────────────────────────────
create or replace function public.note_request_snooze_approval(p_follow_up_id uuid)
returns jsonb language plpgsql security definer set search_path = public as $function$
declare fu note_follow_up%rowtype; n resident_note%rowtype; v_uid uuid := auth.uid(); v_rows int;
begin
  if v_uid is null then return jsonb_build_object('error','not_authorized'); end if;
  select * into fu from note_follow_up where id = p_follow_up_id for update;
  if fu.id is null then return jsonb_build_object('error','follow_up_not_found'); end if;
  select * into n from resident_note where id = fu.note_id;
  if n.id is null then return jsonb_build_object('error','note_not_found'); end if;
  if not public.note_follow_up_actor_ok(n.resident_id, n.note_type) then return jsonb_build_object('error','not_authorized'); end if;
  update note_follow_up set approval_requested = true, updated_at = now() where id = p_follow_up_id;
  get diagnostics v_rows = row_count;
  if v_rows <> 1 then return jsonb_build_object('error','update_failed'); end if;
  return jsonb_build_object('success', true, 'requested', true);
end; $function$;

-- ── note_reassign_follow_up (rewritten: a user OR a role) ─────────────────────
-- The old (uuid, uuid) version was user-only and was never called by the screen, which wrote the table directly.
drop function if exists public.note_reassign_follow_up(uuid, uuid);

create or replace function public.note_reassign_follow_up(
  p_follow_up_id uuid, p_new_assignee_user_id uuid default null, p_new_assignee_role text default null)
returns jsonb language plpgsql security definer set search_path = public as $function$
declare fu note_follow_up%rowtype; n resident_note%rowtype; v_uid uuid := auth.uid(); v_role text; v_rows int;
begin
  if v_uid is null then return jsonb_build_object('error','not_authorized'); end if;
  select * into fu from note_follow_up where id = p_follow_up_id for update;
  if fu.id is null then return jsonb_build_object('error','follow_up_not_found'); end if;
  select * into n from resident_note where id = fu.note_id;
  if n.id is null then return jsonb_build_object('error','note_not_found'); end if;
  if not public.note_follow_up_actor_ok(n.resident_id, n.note_type) then return jsonb_build_object('error','not_authorized'); end if;

  -- exactly one of user / role (the table CHECK note_follow_up_single_assignee forbids both)
  v_role := nullif(btrim(public.normalize_role(p_new_assignee_role)), '');
  if (p_new_assignee_user_id is null) = (v_role is null) then return jsonb_build_object('error','invalid_assignee'); end if;
  if p_new_assignee_user_id is not null and not exists (
       select 1 from user_profile up where up.id = p_new_assignee_user_id and coalesce(up.is_active, true)) then
    return jsonb_build_object('error','assignee_not_found');
  end if;
  -- a role must be one somebody actually holds (the picker lists exactly those)
  if v_role is not null and not exists (
       select 1 from functional_assignment fa
        where public.normalize_role(fa.assigned_role) = v_role
           or exists (select 1 from jsonb_array_elements_text(coalesce(fa.additional_roles,'[]'::jsonb)) ar
                       where public.normalize_role(ar) = v_role)) then
    return jsonb_build_object('error','assignee_not_found');
  end if;

  update note_follow_up set
    assigned_to_user_id = p_new_assignee_user_id,
    assigned_to_role = v_role,
    snooze_history = coalesce(snooze_history,'[]'::jsonb) || jsonb_build_object(
      'event_type','reassigned',
      'new_assignee_user_id', p_new_assignee_user_id,
      'new_assignee_role', v_role,
      'snoozed_at', now(),
      'by_user_id', v_uid),
    updated_at = now()
    where id = p_follow_up_id;
  get diagnostics v_rows = row_count;
  if v_rows <> 1 then return jsonb_build_object('error','update_failed'); end if;
  return jsonb_build_object('success', true);
end; $function$;

-- ── grants: authenticated only (CREATE OR REPLACE kept the old ACL, which listed PUBLIC and anon) ──
revoke all on function public.note_edit(uuid, text) from public, anon;
revoke all on function public.note_set_pinned(uuid, boolean) from public, anon;
revoke all on function public.note_soft_delete(uuid) from public, anon;
revoke all on function public.note_restore(uuid) from public, anon;
revoke all on function public.note_complete_follow_up(uuid, text) from public, anon;
revoke all on function public.note_snooze_follow_up(uuid, date, text, text) from public, anon;
revoke all on function public.note_request_snooze_approval(uuid) from public, anon;
revoke all on function public.note_reassign_follow_up(uuid, uuid, text) from public, anon;
grant execute on function public.note_edit(uuid, text) to authenticated;
grant execute on function public.note_set_pinned(uuid, boolean) to authenticated;
grant execute on function public.note_soft_delete(uuid) to authenticated;
grant execute on function public.note_restore(uuid) to authenticated;
grant execute on function public.note_complete_follow_up(uuid, text) to authenticated;
grant execute on function public.note_snooze_follow_up(uuid, date, text, text) to authenticated;
grant execute on function public.note_request_snooze_approval(uuid) to authenticated;
grant execute on function public.note_reassign_follow_up(uuid, uuid, text) to authenticated;

-- ── the lock: no direct UPDATE of any of the three tables ─────────────────────
drop policy if exists resident_note_update_authenticated on public.resident_note;
drop policy if exists care_note_update_authenticated on public.care_note;
drop policy if exists note_follow_up_update_authenticated on public.note_follow_up;
revoke update on public.resident_note from public, anon, authenticated;
revoke update on public.care_note from public, anon, authenticated;
revoke update on public.note_follow_up from public, anon, authenticated;

notify pgrst, 'reload schema';
