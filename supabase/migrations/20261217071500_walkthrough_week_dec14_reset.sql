-- Walkthrough reset (owner decision 2026-12-17): the walkthroughs for the week of Dec 14 are discarded and the new section format starts
-- fresh on Monday Dec 21. Scope is EXACTLY the ten walkthroughs listed below (read from live 2026-12-17: homes 4, 9, 12, 13, 16, 17, 18, 19, 21, 22),
-- nothing else: not an earlier week, not a scorecard, not a MAR check.
--   - the ten walkthroughs (their answers, visits, visit steps and interruptions go with them by cascade)
--   - the repair/urgent rows that point at those answers
--   - the walkthrough_item tasks those answers created (only tasks no answer outside these ten points at)
--   - the open walkthrough late alerts for that week are marked resolved (they are about a visit that no longer exists)
--   - overseer_rule walkthrough_late_start_week moves to 2026-12-21 so no late alert can be raised for the discarded week
-- It deletes nothing else and writes nothing to money, billing or payroll tables. Re-running finds nothing and does nothing.
do $$
declare
  v_ids uuid[] := array[
    'ece556d3-6a77-4016-800c-228e08082fa4','19389da8-efef-4c00-b06d-b010c1802a4e','bfd780ab-64a1-491a-bba3-af1168854aee',
    'cd185dfd-d26b-4e23-bc3f-94cf6c897f5e','889f38a2-ce6b-4402-8d25-fd73a564f529','deceeb48-0448-44e1-8afa-eb05125c65ca',
    '91c7d133-f1a9-4186-bde8-e535f442e744','cc0a2773-b853-4a2c-a774-11ffe5fe689e','838ff695-8aec-42a3-be60-1949df455597',
    '1f20e06a-65b2-42eb-8a8b-42fc4dfdcf70']::uuid[];
  v_wk uuid[]; v_answers uuid[]; v_tasks uuid[];
  n_out int; n_rep int; n_tasks int; n_alerts int; n_wt int;
begin
  -- only walkthroughs that still match the description: real homes, week of 2026-12-14
  select coalesce(array_agg(id), '{}') into v_wk from public.walkthrough
   where id = any (v_ids) and week_start = date '2026-12-14' and coalesce(is_practice, false) = false;
  if cardinality(v_wk) = 0 then
    update public.overseer_rule set value = to_jsonb('2026-12-21'::text) where key = 'walkthrough_late_start_week' and value is distinct from to_jsonb('2026-12-21'::text);
    return;
  end if;

  select coalesce(array_agg(id), '{}') into v_answers from public.walkthrough_answer where walkthrough_id = any (v_wk);
  select coalesce(array_agg(distinct a.task_id), '{}') into v_tasks
    from public.walkthrough_answer a join public.task t on t.id = a.task_id
   where a.walkthrough_id = any (v_wk) and a.task_id is not null and t.task_type = 'walkthrough_item'
     and not exists (select 1 from public.walkthrough_answer o where o.task_id = a.task_id and o.walkthrough_id <> all (v_wk));

  delete from public.overseer_urgent_outbox where answer_id = any (v_answers); get diagnostics n_out = row_count;
  delete from public.overseer_repair_state where answer_id = any (v_answers); get diagnostics n_rep = row_count;
  -- answers first (they point at the tasks), then the tasks, then the walkthroughs
  delete from public.walkthrough_answer where walkthrough_id = any (v_wk);
  delete from public.task where id = any (v_tasks) and task_type = 'walkthrough_item'; get diagnostics n_tasks = row_count;
  delete from public.walkthrough where id = any (v_wk); get diagnostics n_wt = row_count;

  update public.system_alert set resolved_at = now(), resolved_by = 'System',
         resolved_notes = 'Walkthrough for the week of Dec 14 was discarded; the new format starts Dec 21.'
   where resolved_at is null and context_key like 'overseer_duty:%'
     and split_part(context_key, ':', 3) = 'walkthrough' and split_part(context_key, ':', 4) = '2026-12-14';
  get diagnostics n_alerts = row_count;

  update public.overseer_rule set value = to_jsonb('2026-12-21'::text) where key = 'walkthrough_late_start_week';
  raise notice 'walkthrough reset: % walkthroughs, % answers, % tasks, % urgent rows, % repair rows, % alerts resolved',
    n_wt, cardinality(v_answers), n_tasks, n_out, n_rep, n_alerts;
end $$;
