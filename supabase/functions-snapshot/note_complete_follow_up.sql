CREATE OR REPLACE FUNCTION public.note_complete_follow_up(p_follow_up_id uuid, p_completion_reply text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
AS $function$
declare v_note_id uuid; v_uid uuid := auth.uid(); v_role text;
begin
  select role into v_role from user_profile where id = v_uid;
  update note_follow_up
    set status = 'completed', completed_at = now(), completed_by = v_uid, updated_at = now()
    where id = p_follow_up_id
    returning note_id into v_note_id;
  if v_note_id is null then return jsonb_build_object('error','follow_up_not_found'); end if;
  update resident_note
    set thread = coalesce(thread,'[]'::jsonb) || jsonb_build_object(
          'author_user_id', v_uid, 'author_role', v_role,
          'created_at', now(), 'kind', 'completion', 'body', coalesce(p_completion_reply,'')),
        updated_at = now()
    where id = v_note_id;
  return jsonb_build_object('success', true);
end; $function$
