-- Administrator Overseer: she may delete a task only if SHE created it (and only while the rule below holds).
--
-- OWNER RULE (Troy, 2026-12-07, amended): an Administrator Overseer may delete a task ONLY in these two cases:
--   (1) she created it AND it is assigned to her (assigned_by = her, assigned_to = her), at any time and in any status;
--   (2) she created it for SOMEONE ELSE (assigned_by = her, assigned_to = another person) but ONLY while it is untouched: status
--       pending; submitted_at, first_submitted_at, reviewed_at and closed_at all empty; rework_count 0; and no comment by anyone other
--       than her. (Acknowledging, reassigning and snoozing do NOT count as touching it: owner decision.)
--   She may NOT delete system-generated tasks or tasks assigned by anyone else. Everyone else (executives, home director, assigners,
--   coverage) keeps EXACTLY today's delete behaviour.
--
-- WHY A STAMP: "who created it" and "was it system-made" are NOT reliably recorded today (read on live 2026-12-07): task.assigned_by equals
-- assigned_to on all 17 approval_request and all 39 timecard_reject tasks (system-looking, self-assigned), and task.source defaults to
-- 'manual' for any writer that does not set it. So the rule is an ALLOWLIST plus a creation stamp written by the database:
--   - task.created_by_user_id (uuid, NULL = not created by a signed-in login's direct insert) is set by a BEFORE INSERT trigger from the
--     caller's DATABASE identity: current_user = 'authenticated', a signed-in uid, assigned_by = that uid, AND the insert is a direct
--     statement (not issued from inside any function or trigger). The client cannot supply it: the trigger overwrites whatever is sent.
--     Stored as the creator's uid (not a flag) so a task cannot be re-pointed at someone else by editing assigned_by.
--     NOT stamped (so never deletable by an overseer): SECURITY DEFINER functions (current_user is the owner), the service role and edge
--     functions (no uid / role service_role), pg_cron (postgres), and SECURITY INVOKER functions run by a login (they have an outer
--     frame; the live one is confirm_possible_correction).
--   - Immutable: any UPDATE that changes it is refused (42501) unless current_user is postgres / service_role / supabase_admin.
--   - Rows that exist today get NO stamp, so an overseer cannot delete any task created before this migration.
-- The allowlist (task_type null or 'task', source 'manual', no source_entity_type / source_entity_id) is a second, independent layer: a
-- direct client insert can still be a system-looking task (approval_request, timecard_reject, unavailability_decision are all written by
-- the browser as the signed-in user), and this keeps those undeletable even though they are stamped.
--
-- WHAT CHANGES FOR WHOM: only the ELSE branch of task_delete. For a login that overseer_lock_applies() flags (ANY home_overseer row, the
-- existing fail-closed lock; no second role check is written here) the ELSE branch is public.overseer_can_delete_task(id); for everyone
-- else it is exactly can_see_task(...) as before. The legal_case / permit_item / licensing_item branches are untouched.
-- task_comment: one RESTRICTIVE delete policy, so an overseer cannot delete comments under a task she may not delete (everyone else
-- unaffected). task_event is NOT touched here: PR #1422 (20261207002800, still a draft when this was written) makes task_event
-- append-only for signed-in users; this file does not duplicate it. Until #1422 lands an overseer can still delete task_event rows.
-- Deleting a task still cascades its comments and events (FK ON DELETE CASCADE runs below row security).
--
-- THE INSERT POLICY IS NOT CHANGED (reported, not loosened): task_insert checks only the legal / permit / licensing type guards; it does
-- NOT require assigned_by = the caller. This migration does not rely on it: a row whose assigned_by is not the caller gets no stamp.
--
-- Money, payers, billing: untouched (no billing table, function or policy is referenced).
-- ORDER: stamped after 20261207002800 (#1422) and after the live ledger max (20261204018000 when written); re-read the ledger before merge.
-- ROLLBACK: supabase/rollbacks/20261207011500_rollback_overseer_task_delete_rule.sql (drops the stamp column: stamps are lost).
-- PROOF: bash scripts/verify-overseer-task-delete-sql.sh (throwaway cluster).

alter table public.task add column if not exists created_by_user_id uuid;
comment on column public.task.created_by_user_id is
  'Set once by trg_task_stamp_created_by: the signed-in login that inserted the row DIRECTLY (not through a function, trigger, edge function or the service role) with assigned_by = themselves. NULL otherwise, and for every row that existed before 20261207011500. Immutable for signed-in logins. Read only by overseer_can_delete_task().';

-- ── the stamp: BEFORE INSERT, from the caller's database identity ───────────────────────────────────────────────────────────
-- SECURITY INVOKER on purpose: current_user must be the role that issued the INSERT.
create or replace function public.task_stamp_created_by() returns trigger
language plpgsql set search_path = public, pg_temp as $$
declare v_ctx text;
begin
  new.created_by_user_id := null;                       -- whatever the client sent is discarded
  if current_user = 'authenticated'
     and auth.uid() is not null
     and new.assigned_by is not distinct from auth.uid() then
    -- A direct INSERT has exactly one frame (this trigger). A function or trigger that inserts a task adds an outer frame.
    get diagnostics v_ctx = pg_context;
    if position(E'\n' in btrim(v_ctx, E'\n')) = 0 then
      new.created_by_user_id := auth.uid();
    end if;
  end if;
  return new;
end $$;

-- ── the stamp is immutable for signed-in logins ─────────────────────────────────────────────────────────────────────────────
create or replace function public.task_created_by_immutable() returns trigger
language plpgsql set search_path = public, pg_temp as $$
begin
  if new.created_by_user_id is distinct from old.created_by_user_id
     and current_user not in ('postgres', 'service_role', 'supabase_admin') then
    raise exception 'task.created_by_user_id is set once, by the database, when the task is created'
      using errcode = '42501';
  end if;
  return new;
end $$;

revoke all on function public.task_stamp_created_by() from public, anon;
revoke all on function public.task_created_by_immutable() from public, anon;

drop trigger if exists trg_task_stamp_created_by on public.task;
create trigger trg_task_stamp_created_by before insert on public.task
  for each row execute function public.task_stamp_created_by();

drop trigger if exists trg_task_created_by_immutable on public.task;
create trigger trg_task_created_by_immutable before update of created_by_user_id on public.task
  for each row when (old.created_by_user_id is distinct from new.created_by_user_id)
  execute function public.task_created_by_immutable();

-- ── the rule: one place ─────────────────────────────────────────────────────────────────────────────────────────────────────
-- SECURITY DEFINER so it can read task_comment authors whatever the caller's comment policy says. It reads the REAL auth.uid()
-- (never effective_actor_uuid(): that mapping is for "who did it", not "may they").
create or replace function public.overseer_can_delete_task(p_task_id uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce((
    select t.created_by_user_id = auth.uid()
       and t.assigned_by = auth.uid()
       -- allowlist: a plain, hand-made task. Everything system-made (and every typed task) is out.
       and (t.task_type is null or t.task_type = 'task')
       and t.source = 'manual'
       and t.source_entity_type is null
       and t.source_entity_id is null
       and (
            -- (1) created by her, assigned to her: any time, any status
            t.assigned_to = auth.uid()
            -- (2) created by her for someone else: only while untouched
            or ( t.assigned_to is not null
                 and t.status = 'pending'
                 and t.submitted_at is null
                 and t.first_submitted_at is null
                 and t.reviewed_at is null
                 and t.closed_at is null
                 and coalesce(t.rework_count, 0) = 0
                 and not exists (select 1 from public.task_comment c
                                  where c.task_id = t.id and c.author_id is distinct from auth.uid()) )
           )
      from public.task t
     where t.id = p_task_id), false)
$$;

revoke all on function public.overseer_can_delete_task(uuid) from public, anon;
grant execute on function public.overseer_can_delete_task(uuid) to authenticated, service_role;

-- ── the policies ───────────────────────────────────────────────────────────────────────────────────────────────────────────
-- task_delete: ONLY the ELSE branch changes; the three special branches are copied from the live policy (read 2026-12-07).
alter policy task_delete on public.task
  using (
    case when task_type = 'legal_case' then public.is_legal_exec()
         when task_type = 'permit_item' then public.is_exec_projects_access()
         when task_type = 'licensing_item' then public.is_licensing_access()
         else case when (select public.overseer_lock_applies())
                   then public.overseer_can_delete_task(id)
                   else public.can_see_task(assigned_to, assigned_by, reviewer_id, requested_approver_id, escalated_to)
              end
    end
  );

-- task_comment: an overseer may delete a comment only under a task she may delete. Restrictive = ANDed with the existing permissive policy.
drop policy if exists task_comment_overseer_delete_lock on public.task_comment;
create policy task_comment_overseer_delete_lock on public.task_comment as restrictive for delete to authenticated
  using (not (select public.overseer_lock_applies()) or public.overseer_can_delete_task(task_id));

-- ── the delete rule must not be editable by the person it limits ─────────────────────────────────────────────────────────────
-- task_update is USING can_see_task(...) / WITH CHECK (true), and the assigner is a party, so an overseer can UPDATE any column of a task
-- she created. Without the guards below she could (A) re-point assigned_to at herself on a submitted / approved task, (B) null the
-- submit / review / close stamps or lower rework_count on a touched task, (C) re-label a stamped system-looking task as a plain one, or
-- (D) rewrite another person's comment to be hers, and then delete it. The task_update POLICY is deliberately not touched; these triggers
-- only refuse those edits when the caller is an overseer-locked login working on a row SHE created. Everyone else is unaffected, and
-- database-side writers (postgres / service_role / SECURITY DEFINER functions, whose current_user is not 'authenticated') are skipped.
-- A login that is both an overseer and an executive is held to the same limits on her own stamped rows (the fail-closed trade-off).
create or replace function public.task_overseer_delete_state_guard() returns trigger
language plpgsql set search_path = public, pg_temp as $$
begin
  if current_user in ('postgres', 'service_role', 'supabase_admin') or auth.uid() is null then return new; end if;
  if old.created_by_user_id is distinct from auth.uid() then return new; end if;      -- only rows SHE created
  if not (select public.overseer_lock_applies()) then return new; end if;
  if (new.assigned_to = auth.uid() and old.assigned_to is distinct from auth.uid())
     or new.task_type is distinct from old.task_type
     or new.source is distinct from old.source
     or new.source_entity_type is distinct from old.source_entity_type
     or new.source_entity_id is distinct from old.source_entity_id
     or (old.submitted_at is not null and new.submitted_at is null)
     or (old.first_submitted_at is not null and new.first_submitted_at is null)
     or (old.reviewed_at is not null and new.reviewed_at is null)
     or (old.closed_at is not null and new.closed_at is null)
     or coalesce(new.rework_count, 0) < coalesce(old.rework_count, 0)
  then
    raise exception 'That change would alter what an overseer may delete on this task' using errcode = '42501';
  end if;
  return new;
end $$;
revoke all on function public.task_overseer_delete_state_guard() from public, anon;
drop trigger if exists trg_task_overseer_delete_state_guard on public.task;
create trigger trg_task_overseer_delete_state_guard before update on public.task
  for each row execute function public.task_overseer_delete_state_guard();

create or replace function public.task_comment_overseer_author_guard() returns trigger
language plpgsql set search_path = public, pg_temp as $$
begin
  if current_user in ('postgres', 'service_role', 'supabase_admin') or auth.uid() is null then return new; end if;
  if not (select public.overseer_lock_applies()) then return new; end if;
  if new.author_id is distinct from old.author_id or new.task_id is distinct from old.task_id then
    raise exception 'An overseer cannot change who wrote a comment or which task it is on' using errcode = '42501';
  end if;
  return new;
end $$;
revoke all on function public.task_comment_overseer_author_guard() from public, anon;
drop trigger if exists trg_task_comment_overseer_author_guard on public.task_comment;
create trigger trg_task_comment_overseer_author_guard before update on public.task_comment
  for each row execute function public.task_comment_overseer_author_guard();

notify pgrst, 'reload schema';
