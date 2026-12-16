-- BEFORE the migration (and again AFTER the rollback): what the delete policies do. Every attempt is rolled back (p_keep = false), so the
-- seed is untouched. Run with  psql -v phase=before  (or -v phase=rollback). 04_checks.sql repeats the statements AFTER the migration.
-- Users: seven non-overseers (executives, assigner, home director, assignee, coverage backup, an uninvolved login) and both overseers.
-- Rows: every Group M / Group O task. Deleting a task, a task's comment, and a task's history rows are recorded separately.
select count(*) as task_delete_attempts from (
  select proof.attempt(:'phase', 'del:' || u.l || ':' || t.label, proof.id(u.l),
                       format('delete from public.task where id = %L', t.id), false)
    from (values ('troy'),('nina'),('exec2'),('tl1'),('hd1'),('cg'),('cov'),('other'),('ovs1'),('ovs2')) u(l)
    cross join (select label, id from proof.ids where label ~ '^[mo]_') t) s;

select count(*) as comment_delete_attempts from (
  select proof.attempt(:'phase', 'delc:' || u.l || ':' || t.label, proof.id(u.l),
                       format('delete from public.task_comment where id = %L', t.id), false)
    from (values ('troy'),('nina'),('exec2'),('tl1'),('hd1'),('cg'),('cov'),('other'),('ovs1'),('ovs2')) u(l)
    cross join (select label, id from proof.ids where label like 'c:%') t) s;

select count(*) as event_delete_attempts from (
  select proof.attempt(:'phase', 'dele:' || u.l || ':' || t.label, proof.id(u.l),
                       format('delete from public.task_event where task_id = %L', t.id), false)
    from (values ('troy'),('nina'),('exec2'),('tl1'),('hd1'),('cg'),('cov'),('other'),('ovs1'),('ovs2')) u(l)
    cross join (select label, id from proof.ids where label in ('m_task','o_self_pending','o_oth_reassigned','o_oth_cg_cmt')) t) s;
