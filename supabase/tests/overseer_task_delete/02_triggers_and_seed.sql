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

-- Seed helper: one task row, inserted as the owner role (the checks themselves run as signed-in logins).
create function proof.mk(p_label text, p_type text, p_by text, p_to text, p_status text default 'pending',
                         p_source text default 'manual', p_sse_type text default null, p_set jsonb default '{}'::jsonb)
returns uuid language plpgsql as $$
declare v_id uuid;
begin
  insert into public.task (task_type, title, due_date, assigned_to, assigned_by, status, source, source_entity_type,
                           submitted_at, first_submitted_at, reviewed_at, closed_at, rework_count, acknowledged_at, snoozed_until)
  values (p_type, 'Test task ' || p_label, (now() at time zone 'America/Los_Angeles')::date + 3,
          (select id from proof.ids where label = p_to), (select id from proof.ids where label = p_by),
          p_status, p_source, p_sse_type,
          (p_set->>'submitted_at')::timestamptz, (p_set->>'first_submitted_at')::timestamptz, (p_set->>'reviewed_at')::timestamptz,
          (p_set->>'closed_at')::timestamptz, coalesce((p_set->>'rework_count')::int, 0), (p_set->>'acknowledged_at')::timestamptz,
          (p_set->>'snoozed_until')::date)
  returning id into v_id;
  insert into proof.ids values (p_label, v_id);
  return v_id;
end $$;

create function proof.cmt(p_label text, p_task text, p_author text) returns void language plpgsql as $$
begin
  insert into public.task_comment (task_id, author_id, body)
  values (proof.id(p_task), (select id from proof.ids where label = p_author), 'comment ' || p_label);
  insert into proof.ids values ('c:' || p_label, (select id from public.task_comment where task_id = proof.id(p_task) order by created_at desc, id limit 1));
end $$;

do $$
declare
  v_nina uuid := '7c46209b-2489-4f63-a2eb-8dacb8e0f1a0';
  v_troy uuid := '41e48971-5109-4b7f-b81c-02177f6cf06a';
  v_now timestamptz := now();
  t text;
begin
  create temp table _p (label text, id uuid, role text, extra jsonb) on commit drop;
  insert into _p values
    ('troy',  v_troy,            'app_manager',        '[]'),
    ('nina',  v_nina,            'executive_director', '["operations"]'),
    ('exec2', gen_random_uuid(), 'executive_director', '[]'),
    ('tl1',   gen_random_uuid(), 'compliance_manager', '[]'),
    ('hd1',   gen_random_uuid(), 'home_director',      '[]'),
    ('ovs1',  gen_random_uuid(), 'home_overseer',      '[]'),
    ('ovs2',  gen_random_uuid(), 'home_overseer',      '[]'),
    ('cg',    gen_random_uuid(), 'caregiver',          '[]'),
    ('cov',   gen_random_uuid(), 'caregiver',          '[]'),
    ('other', gen_random_uuid(), 'caregiver',          '[]');
  insert into public.user_profile (id, email, first_name, last_name, role, is_active)
    select id, label || '@example.com', initcap(label), 'Test', 'user', true from _p;
  insert into public.functional_assignment (user_email, assigned_role, additional_roles)
    select label || '@example.com', role, extra from _p;
  insert into proof.ids select label, id from _p;
  -- "cov" covers the caregiver while she is away (can_see_task's coverage arm)
  insert into public.user_coverage (covering_user_id, covered_user_id, starts_on, ends_on)
    values (proof.id('cov'), proof.id('cg'), current_date - 1, current_date + 30);

  perform set_config('app.recurring_task_rpc', 'on', true);   -- the recurring guard refuses a hand insert otherwise

  -- Group M: one task per type, assigned_by = tl1 (an ordinary assigner), assigned_to = cg. Non-overseer baseline matrix.
  foreach t in array array['task','approval_request','error_found','walkthrough_item','mar_check_item','past_due_timesheets','recurring_task',
                           'legal_case','permit_item','licensing_item','discharge_billing_review'] loop
    perform proof.mk('m_' || t, t, 'tl1', 'cg');
  end loop;
  perform proof.mk('m_null',            null,   'tl1', 'cg');
  perform proof.mk('m_task_submitted',  'task', 'tl1', 'cg', 'submitted', 'manual', null, jsonb_build_object('submitted_at', v_now, 'first_submitted_at', v_now));
  perform proof.mk('m_task_approved',   'task', 'tl1', 'cg', 'approved',  'manual', null, jsonb_build_object('submitted_at', v_now, 'first_submitted_at', v_now, 'reviewed_at', v_now, 'closed_at', v_now));
  perform proof.mk('m_timecard_reject', null,   'cg',  'cg', 'pending', 'timecard_reject');
  perform proof.mk('m_unavail',         null,   'cg',  'cg', 'pending', 'unavailability_decision');
  perform proof.mk('m_self_cg',         'task', 'cg',  'cg');
  perform proof.mk('m_self_exec',       'task', 'nina','nina');
  perform proof.cmt('m_task', 'm_task', 'cg');
  insert into public.task_event (task_id, event, detail) values (proof.id('m_task'), 'created', 'seed history row');

  -- Group O: tasks tied to the overseer ovs1 (and ovs2). Stamps are applied by the checks AFTER the migration.
  -- case (1): she created it for herself
  perform proof.mk('o_self_pending',   'task', 'ovs1', 'ovs1');
  perform proof.mk('o_self_approved',  'task', 'ovs1', 'ovs1', 'approved', 'manual', null, jsonb_build_object('submitted_at', v_now, 'first_submitted_at', v_now, 'reviewed_at', v_now, 'closed_at', v_now));
  perform proof.mk('o_self_submitted', 'task', 'ovs1', 'ovs1', 'submitted', 'manual', null, jsonb_build_object('submitted_at', v_now, 'first_submitted_at', v_now));
  perform proof.mk('o_self_rework',    'task', 'ovs1', 'ovs1', 'rework', 'manual', null, jsonb_build_object('submitted_at', v_now, 'first_submitted_at', v_now, 'reviewed_at', v_now, 'rework_count', 2));
  perform proof.mk('o_self_commented', 'task', 'ovs1', 'ovs1');
  perform proof.cmt('o_self_commented', 'o_self_commented', 'nina');
  perform proof.mk('o_self_null_type', null,   'ovs1', 'ovs1');
  insert into public.task_event (task_id, event, detail) values (proof.id('o_self_pending'), 'created', 'seed history row');
  -- case (2): she created it for someone else, UNTOUCHED
  perform proof.mk('o_oth_untouched',  'task', 'ovs1', 'cg');
  perform proof.mk('o_oth_own_cmt',    'task', 'ovs1', 'cg');
  perform proof.cmt('o_oth_own_cmt', 'o_oth_own_cmt', 'ovs1');
  perform proof.mk('o_oth_acked',      'task', 'ovs1', 'cg', 'pending', 'manual', null, jsonb_build_object('acknowledged_at', v_now));
  perform proof.mk('o_oth_snoozed',    'task', 'ovs1', 'cg', 'pending', 'manual', null, jsonb_build_object('snoozed_until', current_date + 2));
  perform proof.mk('o_oth_reassigned', 'task', 'ovs1', 'cg');
  insert into public.task_event (task_id, event, detail) values (proof.id('o_oth_reassigned'), 'reassigned', 'seed reassign event');
  perform proof.mk('o_oth_to_ovs2',    'task', 'ovs1', 'ovs2');
  perform proof.mk('o_oth_null_type',  null,   'ovs1', 'cg');
  -- case (2): she created it for someone else, TOUCHED -> refused
  perform proof.mk('o_oth_cg_cmt',     'task', 'ovs1', 'cg');
  perform proof.cmt('o_oth_cg_cmt', 'o_oth_cg_cmt', 'cg');
  insert into public.task_event (task_id, event, detail) values (proof.id('o_oth_cg_cmt'), 'created', 'seed history row');
  perform proof.mk('o_oth_null_author','task', 'ovs1', 'cg');
  insert into public.task_comment (task_id, author_id, body) values (proof.id('o_oth_null_author'), null, 'comment with no author');
  perform proof.mk('o_oth_submitted',  'task', 'ovs1', 'cg', 'submitted', 'manual', null, jsonb_build_object('submitted_at', v_now, 'first_submitted_at', v_now));
  perform proof.mk('o_oth_sent_back',  'task', 'ovs1', 'cg', 'pending', 'manual', null, jsonb_build_object('first_submitted_at', v_now));
  perform proof.mk('o_oth_reviewed',   'task', 'ovs1', 'cg', 'pending', 'manual', null, jsonb_build_object('reviewed_at', v_now));
  perform proof.mk('o_oth_closed_at',  'task', 'ovs1', 'cg', 'pending', 'manual', null, jsonb_build_object('closed_at', v_now));
  perform proof.mk('o_oth_rework',     'task', 'ovs1', 'cg', 'rework', 'manual', null, jsonb_build_object('submitted_at', v_now, 'first_submitted_at', v_now, 'reviewed_at', v_now, 'rework_count', 1));
  perform proof.mk('o_oth_rework_cnt', 'task', 'ovs1', 'cg', 'pending', 'manual', null, jsonb_build_object('rework_count', 1));
  perform proof.mk('o_oth_approved',   'task', 'ovs1', 'cg', 'approved', 'manual', null, jsonb_build_object('submitted_at', v_now, 'first_submitted_at', v_now, 'reviewed_at', v_now, 'closed_at', v_now));
  perform proof.mk('o_oth_cancelled',  'task', 'ovs1', 'cg', 'cancelled');
  -- somebody else's task, and the legacy (pre-migration) rows
  perform proof.mk('o_by_nina',        'task', 'nina', 'ovs1');
  perform proof.mk('o_by_nina_unstamped','task','nina','ovs1');
  perform proof.mk('o_hijack',         'task', 'ovs2', 'ovs1');
  perform proof.mk('o_legacy_self',    'task', 'ovs1', 'ovs1');
  perform proof.mk('o_legacy_other',   'task', 'ovs1', 'cg');
  perform proof.mk('o_ovs2_self',      'task', 'ovs2', 'ovs2');
  -- system-made types (assigned_by = assigned_to = ovs1, the worst case) and non-manual sources
  foreach t in array array['approval_request','error_found','walkthrough_item','mar_check_item','past_due_timesheets','recurring_task',
                           'discharge_billing_review','legal_case','permit_item','licensing_item'] loop
    perform proof.mk('o_sys_' || t, t, 'ovs1', 'ovs1');
  end loop;
  perform proof.mk('o_src_timecard',   null,   'ovs1', 'ovs1', 'pending', 'timecard_reject');
  perform proof.mk('o_src_unavail',    null,   'ovs1', 'ovs1', 'pending', 'unavailability_decision');
  perform proof.mk('o_src_auto',       'task', 'ovs1', 'ovs1', 'pending', 'auto');
  perform proof.mk('o_src_entity',     'task', 'ovs1', 'ovs1', 'pending', 'manual', 'error_found_report');
  perform proof.mk('o_src_entity_id',  'task', 'ovs1', 'ovs1');
  update public.task set source_entity_id = gen_random_uuid() where id = proof.id('o_src_entity_id');
  perform proof.mk('o_null_assignee',  'task', 'ovs1', null);

  perform set_config('app.recurring_task_rpc', 'off', true);
end $$;
