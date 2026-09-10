-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
CREATE OR REPLACE FUNCTION public.is_exec_or_home_director()
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $f$
  SELECT EXISTS (SELECT 1 FROM user_profile up
                 WHERE up.id = auth.uid() AND up.is_active AND (up.role = 'admin' OR up.is_admin))
      OR EXISTS (SELECT 1 FROM user_profile up
                 JOIN functional_assignment fa ON lower(fa.user_email) = lower(up.email)
                 WHERE up.id = auth.uid() AND up.is_active
                   AND (fa.assigned_role IN ('executive_director','app_manager','home_director')
                        OR coalesce(fa.additional_roles,'[]'::jsonb) ?| array['executive_director','app_manager','home_director']));
$f$;

CREATE OR REPLACE FUNCTION public.can_see_task(p_assigned_to uuid, p_assigned_by uuid, p_reviewer uuid, p_approver uuid, p_escalated uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $f$
  SELECT auth.uid() IS NOT NULL AND (
       coalesce(auth.uid() IN (p_assigned_to, p_assigned_by, p_reviewer, p_approver, p_escalated), false)
    OR public.is_exec_or_home_director()
    OR EXISTS (SELECT 1 FROM user_coverage c
               WHERE c.covering_user_id = auth.uid()
                 AND c.covered_user_id IN (p_assigned_to, p_reviewer, p_approver)
                 AND current_date >= c.starts_on
                 AND (c.ends_on IS NULL OR current_date <= c.ends_on)));
$f$;

DROP POLICY IF EXISTS task_authenticated_all ON public.task;
CREATE POLICY task_select ON public.task FOR SELECT TO authenticated USING (public.can_see_task(assigned_to, assigned_by, reviewer_id, requested_approver_id, escalated_to));
CREATE POLICY task_insert ON public.task FOR INSERT TO authenticated WITH CHECK (true);
CREATE POLICY task_update ON public.task FOR UPDATE TO authenticated USING (public.can_see_task(assigned_to, assigned_by, reviewer_id, requested_approver_id, escalated_to)) WITH CHECK (true);
CREATE POLICY task_delete ON public.task FOR DELETE TO authenticated USING (public.can_see_task(assigned_to, assigned_by, reviewer_id, requested_approver_id, escalated_to));

DROP POLICY IF EXISTS task_comment_authenticated_all ON public.task_comment;
CREATE POLICY task_comment_select ON public.task_comment FOR SELECT TO authenticated USING (EXISTS (SELECT 1 FROM public.task t WHERE t.id = task_comment.task_id));
CREATE POLICY task_comment_insert ON public.task_comment FOR INSERT TO authenticated WITH CHECK (true);
CREATE POLICY task_comment_update ON public.task_comment FOR UPDATE TO authenticated USING (EXISTS (SELECT 1 FROM public.task t WHERE t.id = task_comment.task_id)) WITH CHECK (true);
CREATE POLICY task_comment_delete ON public.task_comment FOR DELETE TO authenticated USING (EXISTS (SELECT 1 FROM public.task t WHERE t.id = task_comment.task_id));

DROP POLICY IF EXISTS task_event_authenticated_all ON public.task_event;
CREATE POLICY task_event_select ON public.task_event FOR SELECT TO authenticated USING (EXISTS (SELECT 1 FROM public.task t WHERE t.id = task_event.task_id));
CREATE POLICY task_event_insert ON public.task_event FOR INSERT TO authenticated WITH CHECK (true);
CREATE POLICY task_event_update ON public.task_event FOR UPDATE TO authenticated USING (EXISTS (SELECT 1 FROM public.task t WHERE t.id = task_event.task_id)) WITH CHECK (true);
CREATE POLICY task_event_delete ON public.task_event FOR DELETE TO authenticated USING (EXISTS (SELECT 1 FROM public.task t WHERE t.id = task_event.task_id));

NOTIFY pgrst, 'reload schema';
