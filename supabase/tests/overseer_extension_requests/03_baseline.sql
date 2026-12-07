-- BEFORE the migration: what the live code does today. Every attempt is rolled back (p_keep = false), so the seed is untouched.
-- 04_checks.sql repeats the same statements AFTER the migration and compares.
select proof.attempt('before', 'ovs1 edits her own ordinary task due date', proof.id('ovs1'), format('update public.task set due_date = due_date + 5 where id = %L', proof.id('t_a')), false);
select proof.attempt('before', 'nina edits the past-due list due date',     proof.id('nina'), format('update public.task set due_date = due_date + 5 where id = %L', proof.id('t_p')), false);
select proof.attempt('before', 'ovs1 edits her past-due list due date',     proof.id('ovs1'), format('update public.task set due_date = due_date + 5 where id = %L', proof.id('t_p')), false);
select proof.attempt('before', 'nina edits walkthrough due date',           proof.id('nina'), format('update public.task set due_date = due_date + 5 where id = %L', proof.id('t_w')), false);
select proof.attempt('before', 'ovs1 edits walkthrough due date',           proof.id('ovs1'), format('update public.task set due_date = due_date + 5 where id = %L', proof.id('t_w')), false);
select proof.attempt('before', 'nina edits mar due date',                   proof.id('nina'), format('update public.task set due_date = due_date + 5 where id = %L', proof.id('t_m')), false);
select proof.attempt('before', 'ovs1 edits mar due date',                   proof.id('ovs1'), format('update public.task set due_date = due_date + 5 where id = %L', proof.id('t_m')), false);
select proof.attempt('before', 'owner (scheduler) edits walkthrough due date', null,          format('update public.task set due_date = due_date + 5 where id = %L', proof.id('t_w')), false, 'postgres');
select proof.attempt('before', 'owner (scheduler) edits mar due date',      null,             format('update public.task set due_date = due_date + 5 where id = %L', proof.id('t_m')), false, 'postgres');
select proof.attempt('before', 'nina edits recurring due date',             proof.id('nina'), format('update public.task set due_date = due_date + 5 where id = %L', proof.id('t_r')), false);
select proof.attempt('before', 'ovs1 edits recurring due date',             proof.id('ovs1'), format('update public.task set due_date = due_date + 5 where id = %L', proof.id('t_r')), false);
select proof.attempt('before', 'ovs1 updates a task_event row',             proof.id('ovs1'), format('update public.task_event set detail = ''rewritten'' where task_id = %L', proof.id('t_a')), false);
select proof.attempt('before', 'ovs1 deletes a task_event row',             proof.id('ovs1'), format('delete from public.task_event where task_id = %L', proof.id('t_a')), false);

-- The metrics view for tasks the checks never touch, and its column list, exactly as live computes them.
insert into proof.snapshot
  select 'metrics:' || l, (select to_jsonb(v) from public.v_task_metrics v where v.task_id = proof.id(l))
    from unnest(array['t_f','t_g','t_w','t_m','t_r']) l;
insert into proof.snapshot
  select 'view_cols', to_jsonb((select array_agg(column_name::text order by ordinal_position)
                                  from information_schema.columns where table_schema = 'public' and table_name = 'v_task_metrics'));
