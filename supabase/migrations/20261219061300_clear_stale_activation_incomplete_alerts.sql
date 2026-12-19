-- Close "Activation incomplete" alerts whose resident was activated afterwards.
--
-- The alert is raised when someone presses "Exit to Pipeline" in the
-- Activation Wizard. Finishing the wizard later never closed it, so it stayed
-- open on residents whose activation is complete (two on 2026-12-19). The
-- wizard now closes it on a successful activation; this clears the backlog.
--
-- Rule (only rows that meet ALL of these are closed):
--   * alert_type = 'activation_incomplete', still open, not linked to a task;
--   * the resident has an active, billing-active, setup-complete billing
--     profile (not soft-deleted) created AFTER the alert was raised, i.e. the
--     wizard was finished after the exit.
-- A resident with no billing profile (still genuinely incomplete) is left open.
-- Writes system_alert only. No billing, resident or task row is touched.

do $$
declare
  v_n int;
begin
  update public.system_alert a
     set resolved_at = now(),
         resolved_by = 'System',
         updated_at  = now()
   where a.alert_type = 'activation_incomplete'
     and a.resolved_at is null
     and a.task_id is null
     and exists (
       select 1
         from public.billing_profile bp
        where bp.resident_id = a.resident_id
          and bp.status = 'active'
          and bp.billing_active is true
          and bp.billing_setup_complete is true
          and coalesce(bp.is_soft_deleted, false) = false
          and bp.created_at > a.triggered_at
     );
  get diagnostics v_n = row_count;
  raise notice 'activation_incomplete alerts closed: %', v_n;
  if v_n > 2 then
    raise exception 'expected at most 2 stale activation_incomplete alerts, found %', v_n;
  end if;
end $$;
