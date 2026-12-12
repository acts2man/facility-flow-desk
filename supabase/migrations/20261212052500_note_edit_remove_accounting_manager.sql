-- Resident notes: Accounting Manager may no longer edit OTHER people's notes.
--
-- Owner decision (Troy, 2026-12-12): only App Manager and Executive Director (and the platform
-- `admin` role, which on live is the same four logins) may edit someone else's note. The Accounting
-- Manager may not. #1461 (migration 20261211140500) already took her out of note_soft_delete and
-- note_restore; note_edit still listed her.
--
-- The ONLY change to note_edit is the override list on the role line:
--     before:  if v_role in ('app_manager','executive_director','admin','accounting_manager') then v_ok := true; end if;
--     after:   if v_role in ('app_manager','executive_director','admin') then v_ok := true; end if;
-- Everything else is live's body, byte for byte (read with pg_get_functiondef on 2026-12-12):
-- the author's 24-hour window, the deleted-note and empty-body refusals, the unchanged-body
-- shortcut, the edit_history append, and every return value. Still SECURITY INVOKER, as live.
--
-- Note for readers: the function compares user_profile.role (the PLATFORM role: admin / staff / user
-- on live), not the functional role, so the 'accounting_manager' entry never matched anyone in the
-- database. Removing it changes no live behaviour; it makes the function say what the owner decided
-- and keeps the screen rule (src/lib/notesAccess.js canEditNote) and the database in step.
--
-- No other function, policy, table or grant is touched. CREATE OR REPLACE keeps the existing grants.

create or replace function public.note_edit(p_note_id uuid, p_body text)
returns jsonb language plpgsql as $function$
declare n resident_note%rowtype; v_uid uuid := auth.uid(); v_role text; v_ok boolean := false;
begin
  select * into n from resident_note where id = p_note_id;
  if n.id is null then return jsonb_build_object('error','note_not_found'); end if;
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
  return jsonb_build_object('success', true);
end; $function$;

notify pgrst, 'reload schema';
