CREATE OR REPLACE FUNCTION public.note_reassign_follow_up(p_follow_up_id uuid, p_new_assignee_user_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
AS $function$
begin
  update note_follow_up set
    assigned_to_user_id = p_new_assignee_user_id,
    snooze_history = coalesce(snooze_history,'[]'::jsonb) || jsonb_build_object(
      'event_type','reassigned','new_assignee_user_id', p_new_assignee_user_id, 'snoozed_at', now()),
    updated_at = now()
    where id = p_follow_up_id;
  if not found then return jsonb_build_object('error','follow_up_not_found'); end if;
  return jsonb_build_object('success', true);
end; $function$
