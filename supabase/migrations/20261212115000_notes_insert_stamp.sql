-- Resident notes: close the open INSERT on resident_note and note_follow_up (the forged-author hole).
--
-- WHY. #1461 closed direct DELETE and #1467 closed direct UPDATE. INSERT was the last open door: resident_note_insert_authenticated and
-- note_follow_up_insert_authenticated are WITH CHECK (true), so any signed-in login could insert a note under someone else's author_user_id
-- and author_role, in a note type its role may not use, pre-deleted, pre-"edited", back-dated, linked to a task it does not belong to, or
-- with a ready-made thread of other people's replies; and a follow-up already "completed", with a snooze count or manager approval it never
-- earned, "set by" someone else. The browser sends the correct values today, but nothing made it send them.
--
-- WHAT THIS DOES (owner decision 2026-12-12): two BEFORE INSERT triggers. They change ONLY a DIRECT insert from a signed-in browser.
-- "Direct" is exactly the test task_stamp_created_by() uses (20261207011500):
--     current_user = 'authenticated'   -- the role PostgREST switched to for this request (a SECURITY DEFINER function runs as its owner)
--     auth.uid() is not null           -- a signed-in login (not the service role, not pg_cron, not an import)
--     the INSERT has exactly one frame -- no other function, trigger or DO block issued it (get diagnostics pg_context)
-- Anything else passes through UNCHANGED: the service role, imports and cron (no login); and every insert issued from inside a function,
-- which is how the two legitimate "someone else is the author" writers work today:
--     resident_note_sync_approval_task()    writes the REQUESTER as author, with source_task_id and a thread built from the task
--     note_duplicate_override_resident()    writes duplicate_override_by as author
-- Both are SECURITY DEFINER, so current_user is their owner, and they are also a second frame. 26 existing notes have a null author
-- (legacy QuickBooks imports); they are untouched, and the same kind of write with no login still works.
--
--   resident_note, direct insert:
--     author_user_id := auth.uid()       the REAL login (not effective_actor_uuid(): Troy's notes stay Troy's, as the browser writes them today)
--     author_role    := note_actor_role()  the caller's FUNCTIONAL role from functional_assignment (user_profile.role is the platform role)
--     REFUSED (42501) when note_type_allowed(that role, note_type) is false, or when the login has no functional role at all
--     forced: deleted_at, edited_at, edited_by_user_id, source_task_id := NULL; edit_history := '[]'; thread := '[]';
--             created_at, updated_at := now().   Kept as sent: body, pinned, attachments, llc_id, resident_id, note_type.
--   note_follow_up, direct insert:
--     assigned_by_user_id := auth.uid()
--     forced: status 'open'; completed_at, completed_by NULL; snooze_count 0; snooze_history '[]'; manager_approval_granted,
--             approval_requested, escalation_notified false.
--             ALSO forced, beyond the list the owner gave (the browser never sends them; leaving them open is the same hole):
--             deleted_at, cancelled_reason NULL; created_at, updated_at := now().
--     REFUSED (23514): note_id null or not a note the caller can see; resident_id not equal to that note's resident_id;
--             assigned_to_user_id set to a login that does not exist or is not active.
--     NOT required: assigned_to = caller (29 of 68 live follow-ups are assigned to someone else on purpose). llc_id is NOT checked
--             (460 of 557 live notes carry an llc_id that differs from resident.llc_id; the note's llc_id follows the assignment chain).
--     The note lookup runs AS THE CALLER, so the existing overseer SELECT policy applies: an overseer cannot attach a follow-up to a note she
--     cannot see (note_follow_up itself has no overseer policy).
--
-- WHY A HELPER. note_actor_role() and note_type_allowed() are internal: #1467 revoked EXECUTE from authenticated on purpose, and the trigger
-- functions must stay SECURITY INVOKER (a definer trigger would run as its owner and could never see current_user = 'authenticated').
-- note_insert_author_role(text) is the one definer bridge: it returns the CALLER'S OWN functional role, or raises. It reveals nothing else.
--
-- NOT changed: care_note (its created_by is a typed name, the table has 0 rows and one live writer; a separate decision), the INSERT
-- policies and grants (still WITH CHECK true: the triggers are the rule), the overseer restrictive policies (they run after the triggers
-- and still decide an overseer's insert), every UPDATE / DELETE rule, and every existing row.
--
-- Who can read / write: unchanged. Reads stay `true` for authenticated; writes stay direct INSERT only (no UPDATE or DELETE grant).
-- Tested with real logins as every seat, rolled back: supabase/tests/notes_insert_stamp/, pinned by src/lib/__tests__/notesInsertStamp.test.js.
-- Rollback: supabase/rollbacks/20261212115000_rollback_notes_insert_stamp.sql

-- ── the one bridge: the caller's own functional role, refusing a note type that role may not use ──────────────────────────────
create or replace function public.note_insert_author_role(p_note_type text)
returns text
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
declare v_role text := public.note_actor_role();
begin
  if v_role is null then
    raise exception 'Your login has no role in the CRM, so it cannot add notes.'
      using errcode = '42501', hint = 'note_no_role';
  end if;
  if p_note_type is not null and not public.note_type_allowed(v_role, p_note_type) then
    raise exception 'Your role (%) cannot add % notes.', v_role, p_note_type
      using errcode = '42501', hint = 'note_type_not_allowed';
  end if;
  return v_role;
end;
$function$;

-- ── resident_note: stamp a direct insert ────────────────────────────────────────────────────────────────────────────────────
-- SECURITY INVOKER on purpose: current_user must be the role that issued the INSERT.
create or replace function public.resident_note_stamp_insert() returns trigger
language plpgsql
set search_path = public, pg_temp
as $function$
declare v_ctx text;
begin
  if current_user is distinct from 'authenticated' or auth.uid() is null then
    return new;                                   -- service role, cron, import, or a function running as its owner
  end if;
  get diagnostics v_ctx = pg_context;
  if position(E'\n' in btrim(v_ctx, E'\n')) > 0 then
    return new;                                   -- issued from inside another function / trigger: its own rules apply
  end if;

  new.author_role := public.note_insert_author_role(new.note_type);   -- raises for a type this role may not use
  new.author_user_id := auth.uid();
  new.deleted_at := null;
  new.edited_at := null;
  new.edited_by_user_id := null;
  new.edit_history := '[]'::jsonb;
  new.source_task_id := null;
  new.thread := '[]'::jsonb;
  new.created_at := now();
  new.updated_at := now();
  return new;
end;
$function$;

-- ── note_follow_up: stamp and check a direct insert ─────────────────────────────────────────────────────────────────────────
create or replace function public.note_follow_up_stamp_insert() returns trigger
language plpgsql
set search_path = public, pg_temp
as $function$
declare v_ctx text; v_note_resident uuid;
begin
  if current_user is distinct from 'authenticated' or auth.uid() is null then
    return new;
  end if;
  get diagnostics v_ctx = pg_context;
  if position(E'\n' in btrim(v_ctx, E'\n')) > 0 then
    return new;
  end if;

  -- the note must exist (as this caller sees it) and the follow-up must be for the same resident
  if new.note_id is null then
    raise exception 'A follow-up must be attached to a note.' using errcode = '23514', hint = 'follow_up_note_required';
  end if;
  select n.resident_id into v_note_resident from public.resident_note n where n.id = new.note_id;
  if not found then
    raise exception 'That note could not be found, so a follow-up cannot be added to it.' using errcode = '23514', hint = 'follow_up_note_not_found';
  end if;
  if new.resident_id is distinct from v_note_resident then
    raise exception 'That follow-up is for a different resident than its note.' using errcode = '23514', hint = 'follow_up_resident_mismatch';
  end if;
  -- anyone may be given a follow-up, but only an active login
  if new.assigned_to_user_id is not null
     and not exists (select 1 from public.user_profile up where up.id = new.assigned_to_user_id and coalesce(up.is_active, true)) then
    raise exception 'That person is not an active user, so a follow-up cannot be assigned to them.' using errcode = '23514', hint = 'follow_up_assignee_inactive';
  end if;

  new.assigned_by_user_id := auth.uid();
  new.status := 'open';
  new.completed_at := null;
  new.completed_by := null;
  new.snooze_count := 0;
  new.snooze_history := '[]'::jsonb;
  new.manager_approval_granted := false;
  new.approval_requested := false;
  new.escalation_notified := false;
  new.deleted_at := null;
  new.cancelled_reason := null;
  new.created_at := now();
  new.updated_at := now();
  return new;
end;
$function$;

-- ── grants: the bridge is for signed-in logins only; the trigger functions are never called directly ───────────────────────
revoke all on function public.note_insert_author_role(text) from public, anon;
grant execute on function public.note_insert_author_role(text) to authenticated;
-- Trigger functions: nobody needs EXECUTE (it is checked only when a trigger is CREATED, never when it fires).
-- On Supabase, default privileges grant authenticated an explicit EXECUTE, so name it here.
revoke all on function public.resident_note_stamp_insert() from public, anon, authenticated;
revoke all on function public.note_follow_up_stamp_insert() from public, anon, authenticated;

-- ── the triggers ────────────────────────────────────────────────────────────────────────────────────────────────────────────
create or replace trigger trg_resident_note_stamp_insert
  before insert on public.resident_note
  for each row execute function public.resident_note_stamp_insert();

create or replace trigger trg_note_follow_up_stamp_insert
  before insert on public.note_follow_up
  for each row execute function public.note_follow_up_stamp_insert();

notify pgrst, 'reload schema';
