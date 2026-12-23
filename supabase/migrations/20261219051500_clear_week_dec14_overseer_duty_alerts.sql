-- Clear the overseer duty alerts for the week of 2026-12-14 (owner request 2026-12-18).
--
-- That week's walkthrough, MAR check and scorecard schedule was wiped before go-live; the first live
-- week is 2026-12-21. The duty engine still raised reminders and late alerts for it.
--
-- 1. Resolve every OPEN overseer_duty alert whose week (4th part of the context_key) is 2026-12-14
--    (live read 2026-12-19: 49 rows = 12 MAR reminders, 12 MAR day-1, 12 MAR day-2, 13 scorecard reminders).
--    The engine never recreates a key that exists (open or resolved), so they stay cleared.
-- 2. Resolve the one open walkthrough_urgent alert whose walkthrough answer no longer exists
--    (Home #12 hot water, raised 2026-12-14; the answer row was removed with that week's walkthroughs).
-- 3. Move overseer_rule late_flags_start_week from 2026-12-14 to 2026-12-21, so the engine does not
--    raise scorecard late alerts for the wiped week on Mon/Tue 2026-12-21/22. 2026-12-21 matches
--    walkthrough_late_start_week. Weeks from 2026-12-21 on are unchanged.
--
-- Left alone on purpose: alerts about real work (walkthrough repair tasks from the 2026-12-07 walkthroughs,
-- and MAR checks that were actually submitted with a low-supply medication). No task, billing or other row is touched.
-- Idempotent: a re-run matches nothing.

do $$
declare
  v_duty int;
  v_urgent int;
begin
  update public.system_alert
     set resolved_at    = now(),
         resolved_by    = 'System',
         resolved_notes = 'Cleared: the week of Dec 14 was reset before go-live (no walkthrough, MAR check or scorecard was due).',
         updated_at     = now()
   where resolved_at is null
     and alert_domain = 'overseer_duty'
     and context_key like 'overseer_duty:%'
     and split_part(context_key, ':', 4) = '2026-12-14';
  get diagnostics v_duty = row_count;

  update public.system_alert a
     set resolved_at    = now(),
         resolved_by    = 'System',
         resolved_notes = 'Cleared: the walkthrough this came from was removed when the week of Dec 14 was reset.',
         updated_at     = now()
   where a.resolved_at is null
     and a.alert_type = 'walkthrough_urgent'
     and a.source_entity_type = 'walkthrough_answer'
     and a.created_at >= timestamptz '2026-12-14 00:00:00-08'
     and a.created_at <  timestamptz '2026-12-21 00:00:00-08'
     and not exists (select 1 from public.walkthrough_answer w where w.id::text = a.source_entity_id);
  get diagnostics v_urgent = row_count;

  if v_duty > 80 or v_urgent > 5 then
    raise exception 'Refusing: matched % duty alerts and % urgent alerts, more than expected (49 / 1)', v_duty, v_urgent;
  end if;

  update public.overseer_rule
     set value = to_jsonb('2026-12-21'::text)
   where key = 'late_flags_start_week'
     and value = to_jsonb('2026-12-14'::text);

  raise notice 'cleared % overseer_duty alerts and % walkthrough_urgent alerts', v_duty, v_urgent;
end $$;
