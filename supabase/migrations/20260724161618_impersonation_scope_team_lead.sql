-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
CREATE OR REPLACE FUNCTION public.get_impersonation_context(p_target_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
AS $fix$
declare t user_profile%rowtype; v_role text; v_addl jsonb; v_fac jsonb;
begin
  if not _can_impersonate() then return jsonb_build_object('error','not_authorized'); end if;
  if p_target_id = auth.uid() then return jsonb_build_object('error','cannot_impersonate_self'); end if;
  select * into t from user_profile where id = p_target_id;
  if t.id is null then return jsonb_build_object('error','target_not_found'); end if;
  select normalize_role(assigned_role),
         coalesce((select jsonb_agg(normalize_role(x)) from jsonb_array_elements_text(coalesce(additional_roles,'[]'::jsonb)) x),'[]'::jsonb)
    into v_role, v_addl
    from functional_assignment where user_email = t.email limit 1;
  -- compliance_manager (displayed as "Team Lead") is facility-scoped like the
  -- other home-level roles; without it a Team Lead resolved to ALL facilities.
  if v_role in ('caregiver','home_admin','home_director','compliance_manager') then
    v_fac := coalesce((select jsonb_agg(facility_id) from user_facility_access where user_email = t.email),'[]'::jsonb);
  else
    v_fac := coalesce((select jsonb_agg(id) from facility),'[]'::jsonb);  -- unscoped target sees all facilities
  end if;
  return jsonb_build_object(
    'target', jsonb_build_object(
      'id', t.id, 'email', t.email, 'first_name', t.first_name, 'last_name', t.last_name,
      'full_name', nullif(trim(coalesce(t.first_name,'')||' '||coalesce(t.last_name,'')),''),
      'role', t.role, 'is_active', coalesce(t.is_active,true),
      'profile_picture_url', t.profile_photo_url,
      'tab_access', coalesce(t.tab_access,'[]'::jsonb),
      'department', t.department),
    'functional_role', v_role,
    'additional_roles', coalesce(v_addl,'[]'::jsonb),
    'allowed_facility_ids', v_fac);
end; $fix$;
