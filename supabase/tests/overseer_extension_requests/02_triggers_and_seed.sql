-- Live triggers on task (read 2026-12-07) that the migration must coexist with, then the people and tasks the checks use.
-- The three guard FUNCTIONS are the real committed ones (loaded by the runner before this file).
create trigger trg_task_mar_check_item_guard before insert or delete or update on public.task
  for each row execute function public.task_mar_check_item_guard();
create trigger trg_task_walkthrough_item_guard before insert or delete or update on public.task
  for each row execute function public.task_walkthrough_item_guard();
create trigger trg_task_recurring_task_guard_ins before insert on public.task for each row
  when (new.task_type = 'recurring_task') execute function public.task_recurring_task_guard();
create trigger trg_task_recurring_task_guard_upd before update on public.task for each row
  when (old.task_type = 'recurring_task' or new.task_type = 'recurring_task') execute function public.task_recurring_task_guard();
create trigger trg_task_recurring_task_guard_del before delete on public.task for each row
  when (old.task_type = 'recurring_task') execute function public.task_recurring_task_guard();

do $$
declare
  v_today date := (now() at time zone 'America/Los_Angeles')::date;
  v_f1 uuid := gen_random_uuid();
  v_nina uuid := '7c46209b-2489-4f63-a2eb-8dacb8e0f1a0';
  v_troy uuid := '41e48971-5109-4b7f-b81c-02177f6cf06a';

begin
  -- people: label, id, name, primary role, extra roles, home, active, excluded
  create temp table _p (label text, id uuid, fname text, role text, extra jsonb, home text, active boolean, excl boolean) on commit drop;
  insert into _p values
    ('troy',   v_troy,            'Troy',   'app_manager',        '[]',               '', true,  false),
    ('nina',   v_nina,            'Nina',   'executive_director', '["operations"]',   '', true,  false),
    ('exec2',  gen_random_uuid(), 'ExecTwo','executive_director', '[]',               '', true,  false),
    ('tl1',    gen_random_uuid(), 'LeadOne','compliance_manager', '[]',               '', true,  false),
    ('tl2',    gen_random_uuid(), 'LeadExcl','compliance_manager','[]',               '', true,  true),
    ('tl3',    gen_random_uuid(), 'LeadHome','compliance_manager','[]',   v_f1::text,     true,  false),
    ('tl_off', gen_random_uuid(), 'LeadOff','compliance_manager', '[]',               '', false, false),
    ('hd1',    gen_random_uuid(), 'Director','home_director',     '[]',               '', true,  false),
    ('ovs1',   gen_random_uuid(), 'OverseerOne','home_overseer',  '[]',               '', true,  false),
    ('ovs2',   gen_random_uuid(), 'OverseerTwo','home_overseer',  '[]',               '', true,  false),
    ('cg',     gen_random_uuid(), 'Caregiver','caregiver',        '[]',               '', true,  false),
    ('cg2',    gen_random_uuid(), 'CaregiverTwo','caregiver',     '[]',               '', true,  false);

  insert into public.facility (id, name) values (v_f1, 'Test Home One');
  insert into proof.ids values ('f1', v_f1);
  insert into public.user_profile (id, email, first_name, last_name, role, is_active, exclude_from_task_assignment)
    select id, label || '@example.com', fname, 'Test', 'user', active, excl from _p;
  insert into public.functional_assignment (user_email, assigned_role, additional_roles, care_home_id)
    select label || '@example.com', role, extra, home from _p;
  insert into proof.ids select label, id from _p;

  perform set_config('app.recurring_task_rpc', 'on', true);   -- the recurring guard refuses a hand insert otherwise
  create temp table _t (label text, ttype text, assignee text, status text, due date, fac uuid) on commit drop;
  insert into _t values
    ('t_a',    'task',               'ovs1', 'pending',   v_today + 3, null),
    ('t_b',    'task',               'ovs1', 'pending',   v_today + 3, null),
    ('t_c',    'task',               'ovs1', 'pending',   v_today + 3, null),
    ('t_d',    'task',               'ovs1', 'pending',   v_today + 3, null),
    ('t_e',    'task',               'ovs1', 'pending',   v_today - 5, null),
    ('t_ex',   'task',               'ovs1', 'pending',   v_today + 6, null),
    ('t_f',    'task',               'ovs1', 'submitted', v_today + 3, null),
    ('t_g',    'task',               'ovs2', 'pending',   v_today + 3, null),
    ('t_h',    'task',               'cg',   'pending',   v_today + 3, null),
    ('t_null', null,                 'ovs1', 'pending',   v_today + 3, null),
    ('t_x',    'task',               'ovs1', 'pending',   v_today + 5, v_f1),
    ('t_w',    'walkthrough_item',   'ovs1', 'pending',   v_today + 1, null),
    ('t_m',    'mar_check_item',     'ovs1', 'pending',   v_today + 1, null),
    ('t_p',    'past_due_timesheets','ovs1', 'pending',   v_today + 1, null),
    ('t_r',    'recurring_task',     'ovs1', 'pending',   v_today + 1, null),
    ('t_del',  'task',               'ovs1', 'pending',   v_today + 3, null);
  with ins as (
    insert into public.task (task_type, title, due_date, assigned_to, assigned_by, status, facility_id)
    select t.ttype, 'Test task ' || t.label, t.due, (select id from proof.ids where label = t.assignee),
           v_nina, t.status, t.fac
      from _t t
    returning id, title)
  insert into proof.ids select substr(title, length('Test task ') + 1), id from ins;
  perform set_config('app.recurring_task_rpc', 'off', true);

  -- t_a carries the reminder state an approval must clear; t_del carries one history row.
  update public.task set reminder_stage = 'due_soon', last_reminder_at = now() - interval '1 day' where id = proof.id('t_a');
  insert into public.task_event (task_id, event, detail) values (proof.id('t_del'), 'created', 'seed history row');
  insert into public.task_event (task_id, event, detail) values (proof.id('t_a'), 'created', 'seed history row');
end $$;
