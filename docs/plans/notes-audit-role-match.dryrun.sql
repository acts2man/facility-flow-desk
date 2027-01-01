-- DRY RUN for notes-audit-role-match.draft.sql. Everything below runs in ONE
-- transaction that ends in ROLLBACK: nothing is kept. Run on live 2026-11-01.
-- Actors (live ids): AM = the one accounting_manager login (platform role 'user');
-- HD = a home_director login (no override). Note = a 3-day-old billing_general
-- note not written by AM, with 1 open follow-up.
begin;
select set_config('dry.note', '89712a29-8aba-45f0-af16-2a8355045733', true);
select set_config('dry.am',   '115f6bc1-ba33-400d-9dc2-c4a0e1c842e0', true);
select set_config('dry.hd',   '56e8c703-491b-4d22-98b5-cb982d92dd1a', true);
select set_config('dry.t0', now()::text, true);

-- A. TODAY's live function, as AM.
set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', current_setting('dry.am'), 'role','authenticated')::text, true);
select set_config('dry.a_today_am_delete', public.note_soft_delete(current_setting('dry.note')::uuid)::text, true);
reset role;

-- B. Apply the draft (inside the same transaction).
-- DRAFT — PLAN ONLY. NOT A MIGRATION. Do not move this file into
-- supabase/migrations/ until the owner approves (see
-- docs/plans/NOTES_AUDIT_AND_ROLE_MATCH_PLAN.md). When approved, it becomes a new
-- migration named from a current UTC timestamp later than the live ledger max
-- (20261031153915 on 2026-11-01), per CLAUDE.md §0A.
--
-- What it does:
--   1. Records who deleted and who restored a note, and when:
--      - columns resident_note.deleted_by_user_id / restored_at / restored_by_user_id
--        (latest delete and restore, for display), and
--      - one public.audit_log row per delete and per restore (full history;
--        audit_log is read-only to users, so the rows can't be forged from the
--        browser).
--   2. Makes the server's delete / edit / restore checks use the same role the
--      screen uses (src/lib/AuthContext.jsx → actualFunctionalRole):
--        primary functional role = functional_assignment.assigned_role, or
--        'app_manager' for a platform admin with no assignment row.
--      Override roles (owner-confirmed 2026-11-01, unchanged):
--        app_manager, executive_director, admin, accounting_manager.
--      The author windows are unchanged (delete 1 h, edit 24 h, restore any time).
--   The three functions become SECURITY DEFINER so they can write audit_log
--   (no INSERT policy for users). Their own checks are then the only gate,
--   exactly as today in effect. Return shapes are unchanged (no DROP needed).
--
-- Not in this draft (separate decisions): closing the open authenticated_all
-- policy on resident_note / note_follow_up (fix C), and the task-to-note sync
-- (report only).

-- ── 1. Who/when columns ─────────────────────────────────────────────────────
alter table public.resident_note
  add column if not exists deleted_by_user_id  uuid references public.user_profile(id),
  add column if not exists restored_at         timestamptz,
  add column if not exists restored_by_user_id uuid references public.user_profile(id);

comment on column public.resident_note.deleted_by_user_id is
  'Who last soft-deleted the note (NULL = deleted by the system, e.g. the approval-task sync, or before 2026-11). Full history: audit_log entity_type resident_note.';
comment on column public.resident_note.restored_by_user_id is
  'Who last restored the note. Full history: audit_log entity_type resident_note.';

-- ── 2. Role check matching the screen ───────────────────────────────────────
create or replace function public.note_override_role()
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1
    from public.user_profile up
    left join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
    where up.id = auth.uid()
      and up.is_active
      and coalesce(
            fa.assigned_role,
            case when up.role = 'admin' or up.is_admin then 'app_manager' end
          ) in ('app_manager', 'executive_director', 'admin', 'accounting_manager')
  );
$$;
comment on function public.note_override_role() is
  'Resident notes: may the caller delete / edit / restore any note at any time? Same rule as src/lib/notesAccess.js (primary functional role, admin with no assignment = app_manager).';
revoke all on function public.note_override_role() from public, anon;
grant execute on function public.note_override_role() to authenticated;

-- One audit_log row for a note delete/restore. Internal helper, not callable.
create or replace function public.note_audit_write(
  p_note public.resident_note, p_action text, p_source text, p_notes text)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_uid   uuid := auth.uid();
  v_email text;
  v_name  text;
begin
  if v_uid is not null then
    select up.email, coalesce(nullif(btrim(up.display_name), ''), up.email)
      into v_email, v_name
      from public.user_profile up where up.id = v_uid;
  end if;
  insert into public.audit_log (
    occurred_at, actor_id, actor_email, actor_name, source,
    event_category, action, entity_type, entity_id, resident_id,
    field_changes, notes)
  values (
    now(), v_uid, v_email, coalesce(v_name, case when v_uid is null then 'System' end),
    p_source, 'mutation', p_action, 'resident_note', p_note.id::text,
    p_note.resident_id::text,
    jsonb_build_object('deleted_at', jsonb_build_object(
      'old', p_note.deleted_at,
      'new', case when p_action = 'delete' then now() end)),
    p_notes);
end;
$$;
revoke all on function public.note_audit_write(public.resident_note, text, text, text)
  from public, anon, authenticated;

-- ── 3. The three note functions ─────────────────────────────────────────────
create or replace function public.note_soft_delete(p_note_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
declare n public.resident_note%rowtype; v_uid uuid := auth.uid(); v_ok boolean := false;
begin
  select * into n from public.resident_note where id = p_note_id;
  if n.id is null then return jsonb_build_object('error','note_not_found'); end if;
  if v_uid is not null and n.author_user_id = v_uid
     and now() - n.created_at <= interval '1 hour' then v_ok := true; end if;
  if public.note_override_role() then v_ok := true; end if;
  if not v_ok then return jsonb_build_object('error','not_authorized'); end if;
  if n.deleted_at is not null then return jsonb_build_object('success', true, 'already_deleted', true); end if;
  update public.resident_note
     set deleted_at = now(), deleted_by_user_id = v_uid, updated_at = now()
   where id = p_note_id;
  update public.note_follow_up
     set status = 'cancelled', cancelled_reason = 'note_deleted', updated_at = now()
   where note_id = p_note_id and status = 'open';
  perform public.note_audit_write(n, 'delete', 'user', null);
  return jsonb_build_object('success', true);
end; $function$;

create or replace function public.note_edit(p_note_id uuid, p_body text)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
declare n public.resident_note%rowtype; v_uid uuid := auth.uid(); v_role text; v_ok boolean := false;
begin
  select * into n from public.resident_note where id = p_note_id;
  if n.id is null then return jsonb_build_object('error','note_not_found'); end if;
  if n.deleted_at is not null then return jsonb_build_object('error','note_deleted'); end if;
  -- edited_by_role in edit_history: the caller's functional role, as on screen.
  select coalesce(fa.assigned_role, case when up.role = 'admin' or up.is_admin then 'app_manager' end, up.role)
    into v_role
    from public.user_profile up
    left join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
   where up.id = v_uid
   limit 1;
  if v_uid is not null and n.author_user_id = v_uid
     and now() - n.created_at <= interval '24 hours' then v_ok := true; end if;
  if public.note_override_role() then v_ok := true; end if;
  if not v_ok then return jsonb_build_object('error','not_authorized'); end if;
  if p_body is null or length(btrim(p_body)) = 0 then return jsonb_build_object('error','empty_body'); end if;
  if p_body = n.body then return jsonb_build_object('success', true, 'unchanged', true); end if;
  update public.resident_note set
    edit_history = coalesce(edit_history,'[]'::jsonb) || jsonb_build_object(
      'edited_by_user_id', v_uid, 'edited_by_role', v_role,
      'edited_at', now(), 'previous_body', n.body),
    body = p_body, edited_at = now(), edited_by_user_id = v_uid, updated_at = now()
    where id = p_note_id;
  return jsonb_build_object('success', true);
end; $function$;

create or replace function public.note_restore(p_note_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
declare n public.resident_note%rowtype; v_uid uuid := auth.uid(); v_ok boolean := false;
begin
  select * into n from public.resident_note where id = p_note_id;
  if n.id is null then return jsonb_build_object('error','note_not_found'); end if;
  if n.deleted_at is null then return jsonb_build_object('success', true, 'already_active', true); end if;
  if v_uid is not null and n.author_user_id = v_uid then v_ok := true; end if;
  if public.note_override_role() then v_ok := true; end if;
  if not v_ok then return jsonb_build_object('error','not_authorized'); end if;
  update public.resident_note
     set deleted_at = null, restored_at = now(), restored_by_user_id = v_uid, updated_at = now()
   where id = p_note_id;
  update public.note_follow_up
     set status = 'open', cancelled_reason = null, updated_at = now()
   where note_id = p_note_id and status = 'cancelled' and cancelled_reason = 'note_deleted';
  perform public.note_audit_write(n, 'restore', 'user', null);
  return jsonb_build_object('success', true);
end; $function$;

revoke all on function public.note_soft_delete(uuid)    from public, anon;
revoke all on function public.note_edit(uuid, text)     from public, anon;
revoke all on function public.note_restore(uuid)        from public, anon;
grant execute on function public.note_soft_delete(uuid) to authenticated;
grant execute on function public.note_edit(uuid, text)  to authenticated;
grant execute on function public.note_restore(uuid)     to authenticated;

-- C. After the draft, as AM: delete, then restore, then a no-op edit.
set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', current_setting('dry.am'), 'role','authenticated')::text, true);
select set_config('dry.c_am_delete', public.note_soft_delete(current_setting('dry.note')::uuid)::text, true);
reset role;
select set_config('dry.c_after_delete', (select json_build_object(
  'deleted', n.deleted_at is not null, 'deleted_by_is_am', n.deleted_by_user_id::text = current_setting('dry.am'),
  'open_followups', (select count(*) from note_follow_up f where f.note_id = n.id and f.status = 'open'),
  'cancelled_note_deleted', (select count(*) from note_follow_up f where f.note_id = n.id and f.cancelled_reason = 'note_deleted'))
  from resident_note n where n.id = current_setting('dry.note')::uuid)::text, true);

-- D. As HD (no override, not the author): restore of the deleted note must be refused.
set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', current_setting('dry.hd'), 'role','authenticated')::text, true);
select set_config('dry.d_hd_restore', public.note_restore(current_setting('dry.note')::uuid)::text, true);
reset role;

-- E. As AM: restore, then edit with the same body (gate passes → 'unchanged').
set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', current_setting('dry.am'), 'role','authenticated')::text, true);
select set_config('dry.e_am_restore', public.note_restore(current_setting('dry.note')::uuid)::text, true);
select set_config('dry.e_am_edit_same', public.note_edit(current_setting('dry.note')::uuid,
  (select body from resident_note where id = current_setting('dry.note')::uuid))::text, true);
reset role;
set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', current_setting('dry.hd'), 'role','authenticated')::text, true);
select set_config('dry.e_hd_delete', public.note_soft_delete(current_setting('dry.note')::uuid)::text, true);
select set_config('dry.e_hd_edit', public.note_edit(current_setting('dry.note')::uuid, 'dry run')::text, true);
select set_config('dry.e_hd_override', coalesce(public.note_override_role()::text, 'null'), true);
reset role;

-- F. Report, then throw it all away.
select json_build_object(
  'A_today_AM_delete',          current_setting('dry.a_today_am_delete')::json,
  'C_draft_AM_delete',          current_setting('dry.c_am_delete')::json,
  'C_state_after_delete',       current_setting('dry.c_after_delete')::json,
  'D_draft_HD_restore',         current_setting('dry.d_hd_restore')::json,
  'E_draft_AM_restore',         current_setting('dry.e_am_restore')::json,
  'E_draft_AM_edit_same_body',  current_setting('dry.e_am_edit_same')::json,
  'E_draft_HD_delete',          current_setting('dry.e_hd_delete')::json,
  'E_draft_HD_edit',            current_setting('dry.e_hd_edit')::json,
  'E_HD_override_role',         current_setting('dry.e_hd_override'),
  'F_state_after_restore', (select json_build_object(
      'deleted', n.deleted_at is not null,
      'deleted_by_is_am', n.deleted_by_user_id::text = current_setting('dry.am'),
      'restored_by_is_am', n.restored_by_user_id::text = current_setting('dry.am'),
      'restored_at_set', n.restored_at is not null,
      'open_followups', (select count(*) from note_follow_up f where f.note_id = n.id and f.status = 'open'))
    from resident_note n where n.id = current_setting('dry.note')::uuid),
  'F_audit_rows', (select json_agg(json_build_object('action', a.action, 'source', a.source,
      'actor_is_am', a.actor_id::text = current_setting('dry.am'), 'actor_name_set', a.actor_name is not null,
      'resident_id_set', a.resident_id is not null, 'field_changes', a.field_changes) order by a.occurred_at, a.action)
    from audit_log a where a.entity_type = 'resident_note' and a.entity_id = current_setting('dry.note')
      and a.occurred_at >= current_setting('dry.t0')::timestamptz),
  'F_function_security_definer', (select json_object_agg(proname, prosecdef) from pg_proc
      where pronamespace = 'public'::regnamespace and proname in ('note_soft_delete','note_edit','note_restore','note_override_role'))
) as dry_run_result;
rollback;
