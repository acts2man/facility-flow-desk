-- 1. Resident Care: the five resident-by-resident questions are answered once per resident (the CRM lists the home's residents by name on the
--    walkthrough, so she never types a name). The home-level Resident Care items (calendar, showers, meals ...) are left as they are.
-- 2. Start fresh: cancel the system-made walkthrough tasks that were issued to Administrator Overseers and are still open from before today.
--    Only task_type 'walkthrough_item', source 'auto', status 'pending' and due before today (Pacific); tasks a person made, tasks someone gave her,
--    appointment tasks, and any task tied to a repair plan (overseer_repair_state) are NOT touched. Each cancelled task gets a task_event and its alerts close.
-- Runs as the migration owner, so the walkthrough task guard (which only refuses signed-in callers) does not apply.

update public.walkthrough_item
   set per_resident = true
 where section = 'resident_care' and active and sort in (600, 610, 620, 630, 640);

with victims as (
  select t.id, t.status
    from public.task t
   where t.task_type = 'walkthrough_item'
     and t.source = 'auto'
     and t.status = 'pending'
     and t.due_date < (now() at time zone 'America/Los_Angeles')::date
     and t.assigned_to in (
       select up.id from public.user_profile up
         join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
        where fa.assigned_role = 'home_overseer')
     and not exists (select 1 from public.overseer_repair_state s where s.task_id = t.id or s.purchase_task_id = t.id)
), cancelled as (
  update public.task t
     set status = 'cancelled', closed_at = now(), last_activity_at = now(), snoozed_until = null,
         review_note = 'Cleared by leadership: walkthrough items from before the new walkthrough start (Dec 2026).', updated_at = now()
    from victims v
   where t.id = v.id
  returning t.id, v.status as from_status
), ev as (
  insert into public.task_event (task_id, event, from_status, to_status, actor_id, detail)
  select c.id, 'cancelled', c.from_status, 'cancelled', null, 'Cleared by leadership: walkthrough items from before the new walkthrough start (Dec 2026).'
    from cancelled c
  returning task_id
)
update public.system_alert sa
   set resolved_at = now(), resolved_by = 'walkthrough_task_clear', resolved_notes = 'The task was cleared.', updated_at = now()
 where sa.source_entity_type = 'task' and sa.resolved_at is null
   and sa.source_entity_id in (select id::text from cancelled);
