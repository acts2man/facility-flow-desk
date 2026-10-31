-- Recurring Tasks — proof, run on live inside BEGIN … ROLLBACK.
--
-- How to run (Supabase MCP execute_sql, or psql):
--   begin;
--   <paste supabase/migrations/20261031194112_recurring_tasks.sql>
--   <paste this file from "-- ── A." to the end>
--   rollback;
-- The last statement before ROLLBACK is the single JSON result.
-- Nothing here commits. auth.uid() is simulated with request.jwt.claims.

-- ── A. Dry run: every task the job would create, next 10 work days ─────────
create temp table _a as
select row_number() over (order by p.occurrence_date, p.template_title, p.recipient_name) as n,
       p.action, p.template_title as template, p.recipient_name as recipient,
       p.recipient_reason as why, p.occurrence_date as created_on, p.due_date
  from public.preview_recurring_tasks('2026-11-02', 10, true) p;

-- ── B. Holiday window: Nov 16 2026 → 40 work days (covers Thanksgiving,
--       Christmas, New Year). Rows per creation date + forbidden-date checks.
create temp table _b as
select p.* from public.preview_recurring_tasks('2026-11-16', 40, true) p;

-- ── C. Who receives each role template today, and why ─────────────────────
create temp table _c as
select t.title, t.recipient_role, r.full_name, r.reason
  from public.recurring_task_template t
  cross join lateral public.recurring_task_recipients(t.id) r
 where t.recipient_kind = 'role';

-- ── D. Behaviour (live generation inside this transaction only) ───────────
create temp table _d (step text, result text);

update public.recurring_task_template set is_paused = false;

insert into _d
select 'D1 first live run 2026-11-02', g.action || ' x' || count(*)
  from public.generate_recurring_tasks(false, '2026-11-02') g group by g.action;

insert into _d
select 'D2 second run same day (must be all skipped)', g.action || ' x' || count(*)
  from public.generate_recurring_tasks(false, '2026-11-02') g group by g.action;

insert into _d
select 'D3 tasks in table for 2026-11-02 run', count(*)::text
  from public.task x
  join public.recurring_task_occurrence o on o.id = x.source_entity_id
 where x.task_type = 'recurring_task' and o.occurrence_date = '2026-11-02';

insert into _d
select 'D4 duplicates (template+due+assignee)', count(*)::text
  from (select x.source_entity_id, x.assigned_to from public.task x
         where x.task_type = 'recurring_task'
         group by 1, 2 having count(*) > 1) z;

insert into _d
select 'D5 alerts created', count(*)::text
  from public.system_alert a join public.task x on x.id = a.task_id
 where x.task_type = 'recurring_task' and a.alert_type = 'task_assigned';

-- Sophia marks her SBA copy done (no reviewer → approved). Siblings must close.
select set_config('request.jwt.claims',
  json_build_object('sub', (select id from public.user_profile where lower(email) = 'sophi.3c09@gmail.com'),
                    'role', 'authenticated')::text, true);

update public.task x
   set status = 'approved', reviewed_at = now(), closed_at = now()
 where x.task_type = 'recurring_task'
   and x.title = 'Send SBAs to the homes and follow up on unsigned ones'
   and x.due_date = '2026-11-02'
   and x.assigned_to = (select id from public.user_profile where lower(email) = 'sophi.3c09@gmail.com');

insert into _d
select 'D6 SBA copies after Sophia done: ' || coalesce(nullif(btrim(up.first_name || ' ' || up.last_name), ''), '?'),
       x.status || ' | ' || coalesce(x.review_note, '(no note)')
  from public.task x join public.user_profile up on up.id = x.assigned_to
 where x.task_type = 'recurring_task'
   and x.title = 'Send SBAs to the homes and follow up on unsigned ones'
   and x.due_date = '2026-11-02';

insert into _d
select 'D7 open alerts left on SBA copies', count(*)::text
  from public.system_alert a join public.task x on x.id = a.task_id
 where x.task_type = 'recurring_task'
   and x.title = 'Send SBAs to the homes and follow up on unsigned ones'
   and x.due_date = '2026-11-02' and a.resolved_at is null;

-- Reassign today's open task. Today's occurrence is built by hand (today may
-- be a weekend, when the generator creates nothing).
select set_config('request.jwt.claims',
  json_build_object('sub', (select id from public.user_profile where lower(email) = 'troy@reputationguardians.net'),
                    'role', 'authenticated')::text, true);

do $$
declare
  v_today date := (now() at time zone 'America/Los_Angeles')::date;
  t public.recurring_task_template;
  v_occ uuid;
  r record;
begin
  -- person template: Esther → Troy
  select * into t from public.recurring_task_template where title = 'Run and send time reports to the homes';
  v_occ := md5('recurring_task:' || t.id::text || ':' || v_today::text)::uuid;
  insert into public.recurring_task_occurrence (id, template_id, occurrence_date, due_date)
  values (v_occ, t.id, v_today, v_today);
  perform public.recurring_task_insert_copy(t, v_occ, v_today, t.recipient_user_id, 'test', false);
  update public.recurring_task_template
     set recipient_user_id = (select id from public.user_profile where lower(email) = 'troy@reputationguardians.net')
   where id = t.id;
  for r in select * from public.recurring_task_reassign_today(t.id) loop
    insert into _d values ('D8 reassign person template', r.action || ' → ' || coalesce(r.recipient_name, '-'));
  end loop;

  -- role template: RSC with backups (4 copies) → backups OFF
  select * into t from public.recurring_task_template where title = 'Send SBAs to the homes and follow up on unsigned ones';
  v_occ := md5('recurring_task:' || t.id::text || ':' || v_today::text)::uuid;
  insert into public.recurring_task_occurrence (id, template_id, occurrence_date, due_date)
  values (v_occ, t.id, v_today, v_today);
  for r in select * from public.recurring_task_recipients(t.id) loop
    perform public.recurring_task_insert_copy(t, v_occ, v_today, r.user_id, 'test', false);
  end loop;
  update public.recurring_task_template set include_backups = false where id = t.id;
  for r in select * from public.recurring_task_reassign_today(t.id) loop
    insert into _d values ('D9 reassign role template, backups off', r.action || ' → ' || coalesce(r.recipient_name, '-'));
  end loop;
end $$;

-- A non-manager is refused.
select set_config('request.jwt.claims',
  json_build_object('sub', (select id from public.user_profile where lower(email) = 'sophi.3c09@gmail.com'),
                    'role', 'authenticated')::text, true);
do $$
begin
  perform public.recurring_task_reassign_today((select id from public.recurring_task_template limit 1));
  insert into _d values ('D10 non-manager reassign', 'NOT refused (FAIL)');
exception when insufficient_privilege then
  insert into _d values ('D10 non-manager reassign', 'refused 42501 (expected)');
end $$;

insert into _d
select 'D12 tasks whose acceptance_criteria starts with "Done when" (must be 0)', count(*)::text
  from public.task x
 where x.task_type = 'recurring_task' and x.acceptance_criteria ilike 'done when%';

insert into _d
select 'D11 cron job', jobname || ' schedule=' || schedule || ' active=' || active
  from cron.job where jobname = 'recurring-tasks-daily';

-- ── Result ────────────────────────────────────────────────────────────────
select json_build_object(
  'A_rows', (select json_agg(_a order by n) from _a),
  'A_counts_per_template', (select json_object_agg(template, c) from (select template, count(*) c from _a group by 1) z),
  'A_total', (select count(*) from _a),
  'A_bad_dates', (select count(*) from _a
                   where extract(isodow from created_on) > 5 or extract(isodow from due_date) > 5
                      or created_on in ('2026-11-26','2026-11-27','2026-12-25','2027-01-01')
                      or due_date   in ('2026-11-26','2026-11-27','2026-12-25','2027-01-01')),
  'A_duplicates', (select count(*) from (select template, recipient, due_date from _a group by 1,2,3 having count(*) > 1) z),
  'B_rows_per_created_date', (select json_object_agg(d, c order by d) from (
                               select occurrence_date::text || ' ' || to_char(occurrence_date, 'Dy') d, count(*) c
                                 from _b group by occurrence_date) z),
  'B_bad_dates', (select count(*) from _b
                   where extract(isodow from occurrence_date) > 5 or extract(isodow from due_date) > 5
                      or occurrence_date in ('2026-11-26','2026-11-27','2026-12-25','2027-01-01')
                      or due_date        in ('2026-11-26','2026-11-27','2026-12-25','2027-01-01')),
  'B_weekly_monthly', (select json_agg(json_build_object('t', template_title, 'created', occurrence_date, 'due', due_date)
                                       order by occurrence_date, template_title)
                         from (select distinct template_title, occurrence_date, due_date from _b
                                where template_title in ('Order office and kitchen replenishments',
                                                         'Monthly deep clean', 'Weekly insurance check')) z),
  'C_recipients', (select json_agg(_c order by title, reason, full_name) from _c),
  'D_behaviour', (select json_agg(_d) from _d)
);
