-- Clear the Team Lead / Home Director late alerts for the Dec 7 walkthrough repair tasks (owner decision 2026-12-18).
--
-- Live read 2026-12-19: 18 open alerts (walkthrough_task_late_day1 / _day2) from walkthrough_task_escalation_sweep,
-- one pair per home for the 9 walkthrough_item tasks due 2026-12-10 at homes 9, 12, 14, 16, 17, 19, 21, 22, 31.
-- Only the ALERTS are resolved. The 9 repair tasks stay open with their overseers (not touched here).
-- The sweep checks whether a key exists (open or resolved) before creating one, and its start week
-- (walkthrough_late_start_week = 2026-12-21) is after these tasks' week, so they are not raised again.
-- Idempotent: a re-run matches nothing.

do $$
declare v_n int;
begin
  update public.system_alert
     set resolved_at    = now(),
         resolved_by    = 'System',
         resolved_notes = 'Cleared by Leadership before go-live (Dec 21). The repair task itself is still open.',
         updated_at     = now()
   where resolved_at is null
     and alert_type in ('walkthrough_task_late_day1', 'walkthrough_task_late_day2')
     and triggered_by_action = 'walkthrough_task_escalation_sweep'
     and context_key like 'walkthrough_escalation:overdue:day_:2026-12-10:%';
  get diagnostics v_n = row_count;
  if v_n > 30 then
    raise exception 'Refusing: matched % alerts, more than expected (18)', v_n;
  end if;
  raise notice 'cleared % walkthrough late alerts', v_n;
end $$;
