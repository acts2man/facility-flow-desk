CREATE OR REPLACE FUNCTION public.note_request_snooze_approval(p_follow_up_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
AS $function$
begin
  update note_follow_up set approval_requested = true, updated_at = now()
    where id = p_follow_up_id;
  if not found then return jsonb_build_object('error','follow_up_not_found'); end if;
  return jsonb_build_object('success', true, 'requested', true);
end; $function$
