CREATE OR REPLACE FUNCTION public.note_soft_delete(p_note_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
AS $function$
declare n resident_note%rowtype; v_uid uuid := auth.uid(); v_role text; v_ok boolean := false;
begin
  select * into n from resident_note where id = p_note_id;
  if n.id is null then return jsonb_build_object('error','note_not_found'); end if;
  select role into v_role from user_profile where id = v_uid;
  if n.author_user_id = v_uid and now() - n.created_at <= interval '1 hour' then v_ok := true; end if;
  if v_role in ('app_manager','executive_director','admin') then v_ok := true; end if;
  if not v_ok then return jsonb_build_object('error','not_authorized'); end if;
  update resident_note set deleted_at = now(), updated_at = now() where id = p_note_id;
  update note_follow_up set status = 'cancelled', updated_at = now()
    where note_id = p_note_id and status = 'open';
  return jsonb_build_object('success', true);
end; $function$
