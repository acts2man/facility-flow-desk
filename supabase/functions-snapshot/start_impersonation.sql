CREATE OR REPLACE FUNCTION public.start_impersonation(p_target_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
AS $function$
declare t user_profile%rowtype; v_email text; v_log uuid;
begin
  if not _can_impersonate() then return jsonb_build_object('error','not_authorized'); end if;
  if p_target_id = auth.uid() then return jsonb_build_object('error','cannot_impersonate_self'); end if;
  select email into v_email from user_profile where id = auth.uid();
  select * into t from user_profile where id = p_target_id;
  if t.id is null then return jsonb_build_object('error','target_not_found'); end if;
  insert into impersonation_log (actor_user_id, actor_email, target_user_id, target_email)
    values (auth.uid(), v_email, t.id, t.email) returning id into v_log;
  return jsonb_build_object('log_id', v_log,
    'target', jsonb_build_object('id', t.id, 'email', t.email,
      'first_name', t.first_name, 'last_name', t.last_name));
end; $function$
