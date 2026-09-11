-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
CREATE OR REPLACE FUNCTION public.admin_reset_ssn_pin(p_user_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $fix$
declare
  a user_profile%rowtype;
  t user_profile%rowtype;
  v_had_pin boolean;
begin
  -- Same gate as Administrative Personnel: platform role 'admin' + active.
  if not is_exec() then
    return jsonb_build_object('error','not_authorized');
  end if;

  select * into a from user_profile where id = auth.uid();
  select * into t from user_profile where id = p_user_id;
  if t.id is null then
    return jsonb_build_object('error','user_not_found');
  end if;

  v_had_pin := t.ssn_pin_hash is not null;

  -- CLEAR the PIN rather than setting a known one. The admin never learns or
  -- chooses another user's PIN; the user sets a fresh one themselves, and
  -- set_ssn_pin skips its current-PIN check while the hash is null.
  update user_profile
     set ssn_pin_hash        = null,
         ssn_pin_attempts    = 0,
         ssn_pin_locked_until = null,
         updated_at          = now()
   where id = p_user_id;

  insert into ssn_access_log (user_id, user_email, action, success)
  values (p_user_id, t.email, 'pin_reset_by_admin', true);

  insert into audit_log (source, event_category, action, actor_id, actor_email, actor_name,
                         entity_type, entity_id, notes)
  values ('user','access','ssn_pin_reset', a.id, a.email,
          nullif(trim(coalesce(a.first_name,'') || ' ' || coalesce(a.last_name,'')),''),
          'user_profile', p_user_id::text,
          'SSN access PIN cleared for ' || t.email || '. User must set a new PIN before revealing an SSN.');

  return jsonb_build_object('success', true, 'email', t.email, 'had_pin', v_had_pin);
end;
$fix$;

REVOKE ALL ON FUNCTION public.admin_reset_ssn_pin(uuid) FROM public;
GRANT EXECUTE ON FUNCTION public.admin_reset_ssn_pin(uuid) TO authenticated;

NOTIFY pgrst, 'reload schema';
