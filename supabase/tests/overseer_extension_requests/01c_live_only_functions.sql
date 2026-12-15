-- Two functions the task policies call that exist in NO committed migration (read from live 2026-12-07 with pg_get_functiondef; the proof's
-- check (9) compares md5(prosrc) with the live value, so a transcription slip fails the proof). Nothing here is changed by the migration.
CREATE OR REPLACE FUNCTION public.is_exec_or_home_director()
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT EXISTS (SELECT 1 FROM user_profile up
                 WHERE up.id = auth.uid() AND up.is_active AND (up.role = 'admin' OR up.is_admin))
      OR EXISTS (SELECT 1 FROM user_profile up
                 JOIN functional_assignment fa ON lower(fa.user_email) = lower(up.email)
                 WHERE up.id = auth.uid() AND up.is_active
                   AND (fa.assigned_role IN ('executive_director','app_manager','home_director')
                        OR coalesce(fa.additional_roles,'[]'::jsonb) ?| array['executive_director','app_manager','home_director']));
$function$;

CREATE OR REPLACE FUNCTION public.can_see_task(p_assigned_to uuid, p_assigned_by uuid, p_reviewer uuid, p_approver uuid, p_escalated uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT auth.uid() IS NOT NULL AND (
       coalesce(auth.uid() IN (p_assigned_to, p_assigned_by, p_reviewer, p_approver, p_escalated), false)
    OR public.is_exec_or_home_director()
    OR EXISTS (SELECT 1 FROM user_coverage c
               WHERE c.covering_user_id = auth.uid()
                 AND c.covered_user_id IN (p_assigned_to, p_reviewer, p_approver)
                 AND current_date >= c.starts_on
                 AND (c.ends_on IS NULL OR current_date <= c.ends_on)));
$function$;
