-- Edit a note's text AND its open follow-up's due date and assignee in one call.
--
-- Today the pencil on a resident note only edits the text (note_edit). This
-- adds note_edit_with_follow_up, which saves the text, the follow-up due date
-- and the follow-up assignee together, in one transaction.
--
--   * Edit gate: IDENTICAL to note_edit — the note's author within 24 hours of
--     creating it, or user_profile.role app_manager / executive_director /
--     admin / accounting_manager at any time. Nothing is widened.
--   * SECURITY INVOKER, like note_edit, so the caller's own table access
--     applies. The authenticated_all policies on resident_note and
--     note_follow_up are NOT changed.
--   * Only an OPEN, non-deleted follow-up that belongs to this note can be
--     edited. Due date must not be blank. The assignee is exactly one person
--     OR one role, never both and never neither (matches
--     note_follow_up_single_assignee, plus "not unassigned").
--   * The text change is recorded like note_edit (edit_history). A due-date or
--     assignee change appends ONE snooze_history entry with event_type
--     'edited' carrying the previous and new due date and assignee. It does
--     NOT touch snooze_count, so the snooze ladder is unaffected.
--   * No task, alert, email or audit_log write. Follow-ups are their own
--     record and notes are not audit-logged today (owner decision 2026-10-17).
--   * EXECUTE: authenticated only (revoked from PUBLIC and anon).
--
-- Returns jsonb: { success:true } | { success:true, unchanged:true } |
-- { error: note_not_found | note_deleted | not_authorized | empty_body |
--          follow_up_not_found | follow_up_not_open | empty_due_date |
--          invalid_assignee }.

create or replace function public.note_edit_with_follow_up(
  p_note_id uuid,
  p_body text,
  p_follow_up_id uuid,
  p_due_date date,
  p_assigned_to_user_id uuid,
  p_assigned_to_role text
)
returns jsonb
language plpgsql
set search_path = public
as $function$
declare
  n resident_note%rowtype;
  f note_follow_up%rowtype;
  v_uid uuid := auth.uid();
  v_role text;
  v_ok boolean := false;
  v_new_role text := nullif(btrim(coalesce(p_assigned_to_role, '')), '');
  v_body_changed boolean;
  v_fu_changed boolean;
begin
  select * into n from resident_note where id = p_note_id;
  if n.id is null then return jsonb_build_object('error','note_not_found'); end if;
  if n.deleted_at is not null then return jsonb_build_object('error','note_deleted'); end if;

  -- Same gate as note_edit.
  select role into v_role from user_profile where id = v_uid;
  if n.author_user_id = v_uid and now() - n.created_at <= interval '24 hours' then v_ok := true; end if;
  if v_role in ('app_manager','executive_director','admin','accounting_manager') then v_ok := true; end if;
  if not v_ok then return jsonb_build_object('error','not_authorized'); end if;

  if p_body is null or length(btrim(p_body)) = 0 then return jsonb_build_object('error','empty_body'); end if;

  select * into f from note_follow_up
    where id = p_follow_up_id and note_id = p_note_id
    for update;
  if f.id is null then return jsonb_build_object('error','follow_up_not_found'); end if;
  if f.status is distinct from 'open' or f.deleted_at is not null then
    return jsonb_build_object('error','follow_up_not_open');
  end if;
  if p_due_date is null then return jsonb_build_object('error','empty_due_date'); end if;
  if (p_assigned_to_user_id is null) = (v_new_role is null) then
    return jsonb_build_object('error','invalid_assignee');
  end if;

  v_body_changed := p_body is distinct from n.body;
  v_fu_changed := p_due_date is distinct from f.due_date
    or p_assigned_to_user_id is distinct from f.assigned_to_user_id
    or v_new_role is distinct from f.assigned_to_role;

  if not v_body_changed and not v_fu_changed then
    return jsonb_build_object('success', true, 'unchanged', true);
  end if;

  if v_body_changed then
    update resident_note set
      edit_history = coalesce(edit_history,'[]'::jsonb) || jsonb_build_object(
        'edited_by_user_id', v_uid, 'edited_by_role', v_role,
        'edited_at', now(), 'previous_body', n.body),
      body = p_body, edited_at = now(), edited_by_user_id = v_uid, updated_at = now()
      where id = p_note_id;
  end if;

  if v_fu_changed then
    update note_follow_up set
      due_date = p_due_date,
      assigned_to_user_id = p_assigned_to_user_id,
      assigned_to_role = v_new_role,
      snooze_history = coalesce(snooze_history,'[]'::jsonb) || jsonb_build_object(
        'event_type', 'edited',
        'previous_due_date', f.due_date,
        'new_due_date', p_due_date,
        'previous_assignee_user_id', f.assigned_to_user_id,
        'previous_assignee_role', f.assigned_to_role,
        'new_assignee_user_id', p_assigned_to_user_id,
        'new_assignee_role', v_new_role,
        'snoozed_at', now(),
        'by_user_id', v_uid),
      updated_at = now()
      where id = f.id;
  end if;

  return jsonb_build_object('success', true);
end;
$function$;

revoke all on function public.note_edit_with_follow_up(uuid, text, uuid, date, uuid, text) from public, anon;
grant execute on function public.note_edit_with_follow_up(uuid, text, uuid, date, uuid, text) to authenticated;

notify pgrst, 'reload schema';
