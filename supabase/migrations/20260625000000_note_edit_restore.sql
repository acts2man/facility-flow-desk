-- Note edit + undo/restore (PR A — backend only).
--
-- Adds two capabilities to the resident notes system:
--   (1) note_edit       — body-only edit of an existing (non-deleted) note.
--                          The author may edit their own note for 24 hours
--                          after creation (managers/admins anytime), with the
--                          prior body appended to an append-only edit_history.
--                          NOTE: delete keeps its 1-hour author window; only
--                          edit uses the wider 24-hour window.
--   (3) note_restore    — undo a soft-delete: nulls deleted_at and reopens
--                          ONLY the follow-ups that THIS delete cancelled.
--
-- To make a guarded restore possible, note_soft_delete is updated to stamp a
-- fingerprint (cancelled_reason = 'note_deleted') on the follow-ups it cancels.
-- The ONLY change to the existing note_soft_delete body is adding that stamp.
--
-- RUN THIS IN THE SUPABASE EDITOR FIRST — before publishing the frontend.
-- The note edit/restore UI will call these RPCs and will error if they are
-- not yet present in the database.

-- 1) Edit-trail columns on resident_note + cancellation marker on note_follow_up
alter table resident_note
  add column if not exists edited_at timestamptz,
  add column if not exists edited_by_user_id uuid references user_profile(id),
  add column if not exists edit_history jsonb not null default '[]'::jsonb;

alter table note_follow_up
  add column if not exists cancelled_reason text;

-- 2) Modify note_soft_delete: stamp cancelled_reason on the follow-ups it cancels
--    (ONLY change vs current body is adding cancelled_reason = 'note_deleted')
create or replace function public.note_soft_delete(p_note_id uuid)
returns jsonb language plpgsql as $function$
declare n resident_note%rowtype; v_uid uuid := auth.uid(); v_role text; v_ok boolean := false;
begin
  select * into n from resident_note where id = p_note_id;
  if n.id is null then return jsonb_build_object('error','note_not_found'); end if;
  select role into v_role from user_profile where id = v_uid;
  if n.author_user_id = v_uid and now() - n.created_at <= interval '1 hour' then v_ok := true; end if;
  if v_role in ('app_manager','executive_director','admin','accounting_manager') then v_ok := true; end if;
  if not v_ok then return jsonb_build_object('error','not_authorized'); end if;
  update resident_note set deleted_at = now(), updated_at = now() where id = p_note_id;
  update note_follow_up set status = 'cancelled', cancelled_reason = 'note_deleted', updated_at = now()
    where note_id = p_note_id and status = 'open';
  return jsonb_build_object('success', true);
end; $function$;

-- 3) note_edit: body-only edit, same RBAC as delete, append prior body to edit_history
create or replace function public.note_edit(p_note_id uuid, p_body text)
returns jsonb language plpgsql as $function$
declare n resident_note%rowtype; v_uid uuid := auth.uid(); v_role text; v_ok boolean := false;
begin
  select * into n from resident_note where id = p_note_id;
  if n.id is null then return jsonb_build_object('error','note_not_found'); end if;
  if n.deleted_at is not null then return jsonb_build_object('error','note_deleted'); end if;
  select role into v_role from user_profile where id = v_uid;
  if n.author_user_id = v_uid and now() - n.created_at <= interval '24 hours' then v_ok := true; end if;
  if v_role in ('app_manager','executive_director','admin','accounting_manager') then v_ok := true; end if;
  if not v_ok then return jsonb_build_object('error','not_authorized'); end if;
  if p_body is null or length(btrim(p_body)) = 0 then return jsonb_build_object('error','empty_body'); end if;
  if p_body = n.body then return jsonb_build_object('success', true, 'unchanged', true); end if;
  update resident_note set
    edit_history = coalesce(edit_history,'[]'::jsonb) || jsonb_build_object(
      'edited_by_user_id', v_uid, 'edited_by_role', v_role,
      'edited_at', now(), 'previous_body', n.body),
    body = p_body, edited_at = now(), edited_by_user_id = v_uid, updated_at = now()
    where id = p_note_id;
  return jsonb_build_object('success', true);
end; $function$;

-- 4) note_restore: null deleted_at; reopen ONLY follow-ups this delete cancelled.
--    RBAC: note author OR app_manager/executive_director/admin (no time window).
create or replace function public.note_restore(p_note_id uuid)
returns jsonb language plpgsql as $function$
declare n resident_note%rowtype; v_uid uuid := auth.uid(); v_role text; v_ok boolean := false;
begin
  select * into n from resident_note where id = p_note_id;
  if n.id is null then return jsonb_build_object('error','note_not_found'); end if;
  if n.deleted_at is null then return jsonb_build_object('success', true, 'already_active', true); end if;
  select role into v_role from user_profile where id = v_uid;
  if n.author_user_id = v_uid then v_ok := true; end if;
  if v_role in ('app_manager','executive_director','admin','accounting_manager') then v_ok := true; end if;
  if not v_ok then return jsonb_build_object('error','not_authorized'); end if;
  update resident_note set deleted_at = null, updated_at = now() where id = p_note_id;
  update note_follow_up set status = 'open', cancelled_reason = null, updated_at = now()
    where note_id = p_note_id and status = 'cancelled' and cancelled_reason = 'note_deleted';
  return jsonb_build_object('success', true);
end; $function$;
