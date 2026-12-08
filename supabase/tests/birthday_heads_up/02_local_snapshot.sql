-- "The existing generator is untouched": its output and the objects it is made of, as digests.
-- Run with  -v label=before  and again with  -v label=after. The real run happens inside a nested block that is
-- rolled back, so the table state is the same before and after.
\set ON_ERROR_STOP on
create schema if not exists snap;
create table if not exists snap.digest (label text, item text, val text, primary key (label, item));
delete from snap.digest where label = :'label';
select set_config('snap.label', :'label', false);

insert into snap.digest (label, item, val)
select :'label', 'dry_run_rows',
       md5(coalesce(string_agg(format('%s|%s|%s|%s|%s', action, assignee_email, title, due_date, report_week_start),
                               E'\n' order by assignee_email, action), ''))
  from public.generate_birthday_report_tasks(true, date '2026-12-07');

do $$
declare
  v_payload text;
begin
  begin
    perform 1 from public.generate_birthday_report_tasks(false, date '2026-12-07');
    v_payload :=
      (select md5(coalesce(string_agg(format('%s|%s|%s|%s|%s|%s|%s|%s|%s|%s|%s|%s|%s|%s',
          t.title, t.description, t.acceptance_criteria, t.due_date, t.priority, t.source, t.task_type,
          (select email from public.user_profile where id = t.assigned_to),
          (select email from public.user_profile where id = t.assigned_by),
          (select email from public.user_profile where id = t.reviewer_id),
          t.status, t.source_entity_type, t.source_entity_id, t.completed_flag), E'\n' order by t.assigned_to), ''))
         from public.task t where t.task_type = 'birthday_report')
      || '|' ||
      (select md5(coalesce(string_agg(format('%s|%s|%s|%s|%s|%s|%s|%s|%s', a.alert_type, a.alert_domain, a.severity,
          a.assigned_to_user_id, a.title, a.description, regexp_replace(a.action_url, '[0-9a-f-]{36}', 'ID'),
          a.context_key, a.triggered_by_action), E'\n' order by a.assigned_to_user_id), ''))
         from public.system_alert a)
      || '|' || (select count(*) from public.task)::text || '|' || (select count(*) from public.system_alert)::text;
    raise exception 'SNAP|%', v_payload;
  exception when others then
    if sqlerrm like 'SNAP|%' then
      v_payload := substr(sqlerrm, 6);
    else
      raise;
    end if;
  end;
  insert into snap.digest (label, item, val) values (current_setting('snap.label'), 'real_run', v_payload);
end $$;

insert into snap.digest (label, item, val)
select :'label', 'objects', md5(concat_ws('|',
         (select string_agg(md5(pg_get_functiondef(p.oid)), ',' order by p.proname)
            from pg_proc p join pg_namespace n on n.oid = p.pronamespace
           where n.nspname = 'public'
             and p.proname in ('generate_birthday_report_tasks', 'weekly_birthday_rows', 'get_weekly_birthdays',
                               'birthday_in_week', 'can_view_birthday_report', 'task_close_birthday_report_siblings')),
         (select pg_get_triggerdef(oid) from pg_trigger where tgname = 'trg_task_close_birthday_report_siblings'),
         (select indexdef from pg_indexes where indexname = 'uq_task_birthday_report_once'),
         (select string_agg(key || '=' || coalesce(value, ''), ';' order by key) from public.app_config
           where key like 'birthday_report%'),
         (select jobname || ' ' || schedule || ' ' || command || ' ' || active::text
            from cron.job where jobname = 'birthday-report-tasks-daily')));
