-- Fix: get_impersonation_context resolved ALL facilities for compliance_manager.
--
-- The function scopes the impersonated target's allowed_facility_ids only for
-- ('caregiver','home_admin','home_director); every other role fell into the
-- `else` branch and got jsonb_agg(id) over the ENTIRE facility table. A
-- compliance_manager ("Team Lead") is a facility-scoped seat, so impersonating
-- one exposed every facility in the company instead of their own.
--
-- The ONLY change here is adding 'compliance_manager' to the scoped IN (...)
-- list. Nothing else in the function is touched. When the target has no
-- user_facility_access rows, the scoped branch coalesces to '[]' (no facilities),
-- which is the correct, least-privilege result.
--
-- APPLY THIS MANUALLY: Postgres functions are NOT auto-applied from the repo.
-- Run this CREATE OR REPLACE in the Supabase SQL editor, then verify with:
--   select pg_get_functiondef('public.get_impersonation_context(uuid)'::regprocedure);
-- Idempotent — safe to re-run.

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
end; $fix$
