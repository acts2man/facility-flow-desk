-- LIVE PROOF, PART 3 of 3 (runs AFTER the migration text, same transaction). Ends in RAISE EXCEPTION: everything rolls back. NOT RUN YET.
-- Dates used are fixed work days (Mon 2026-12-07, Tue 12-08, Wed 12-09) passed as p_today, so the result does not depend on the
-- day it is run. Expected counts come from an ORACLE restated from the base tables here, not from the engine's own helpers.

create temp table zz_r (n serial, ok boolean, msg text);
create or replace function pg_temp.chk(p_msg text, p_cond boolean) returns void language sql as
$$ insert into zz_r (ok, msg) values (coalesce(p_cond, false), p_msg) $$;
create or replace function pg_temp.info(p_msg text) returns void language sql as
$$ insert into zz_r (ok, msg) values (null, p_msg) $$;

-- how many (overseer, home) pairs the engine should consider for a duty in a week and not yet submitted - from base tables only
create or replace function pg_temp.oracle(p_duty text, p_week date) returns bigint language sql stable as $$
  select count(*) from (
    select distinct up.id as uid, f.id as fid
      from public.user_profile up
      join public.functional_assignment fa on lower(fa.user_email) = lower(up.email) and public.normalize_role(fa.assigned_role) = 'home_overseer'
      join public.user_facility_access u on u.user_id = up.id or lower(coalesce(u.user_email, '')) = lower(up.email)
      join public.facility f on f.id = u.facility_id and f.facility_type = 'main' and f.status = 'active'
     where coalesce(up.is_active, false) and not coalesce(up.exclude_from_task_assignment, false)
       and md5(lower(btrim(coalesce(up.email, '')))) <> '445ec7f70855f15de1b5cd70e889e21e'
       and nullif(btrim(f.home_number), '') is not null and btrim(f.home_number) <> '5' and f.name !~* 'practice'
       and not case p_duty
                 when 'walkthrough' then exists (select 1 from public.walkthrough w where w.facility_id = f.id and w.week_start = p_week and w.status = 'submitted' and not coalesce(w.is_practice, false))
                 when 'mar_check'   then exists (select 1 from public.mar_check m where m.facility_id = f.id and m.week_start = p_week and m.status = 'submitted' and not coalesce(m.is_practice, false))
                 else (select count(distinct s.kind) from public.scorecard s where s.facility_id = f.id and s.week_start = p_week and s.status = 'submitted'
                          and not coalesce(s.is_practice, false) and s.kind in ('resident','facility','staff')) = 3 end
  ) x
$$;

do $chk$
declare
  r record; n bigint; n2 bigint; nal bigint; v_rows bigint; ora_w bigint; ora_m bigint; bad bigint; role1 text; role2 text;
  pass int; fail int; rep text := '';
begin
  -- A. what the migration created
  perform pg_temp.chk('A1 all 9 engine functions exist', (select count(*) from pg_proc p join pg_namespace s on s.oid = p.pronamespace
        where s.nspname = 'public' and (p.proname like 'overseer\_\_duty\_%' or p.proname = 'overseer_duty_engine')) = 9);
  perform pg_temp.chk('A2 the switch row exists and is OFF', (select value from public.overseer_rule where key = 'duty_alerts_enabled') = 'false'::jsonb and not public.overseer__duty_enabled());
  perform pg_temp.chk('A3 the job exists, is INACTIVE, ticks hourly and reads late_alert_hour',
        (select count(*) = 1 and bool_and(not active) and bool_and(schedule = '0 * * * *') and bool_and(command like '%late_alert_hour%') from cron.job where jobname = 'overseer-duty-engine-daily'));
  perform pg_temp.chk('A4 exactly one cron job was added', (select count(*) from cron.job) = (select cron_jobs from zz_misc_before) + 1);
  perform pg_temp.chk('A5 no role anon / authenticated / service_role / PUBLIC can execute any of the 9 functions',
        not exists (select 1 from pg_proc p join pg_namespace s on s.oid = p.pronamespace
                     where s.nspname = 'public' and (p.proname like 'overseer\_\_duty\_%' or p.proname = 'overseer_duty_engine')
                       and (has_function_privilege('anon', p.oid, 'EXECUTE') or has_function_privilege('authenticated', p.oid, 'EXECUTE')
                            or has_function_privilege('service_role', p.oid, 'EXECUTE')
                            or exists (select 1 from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a where a.grantee = 0 and a.privilege_type = 'EXECUTE'))));
  perform pg_temp.chk('A6 promote_alerts_to_tasks default allow-list names none of the engine alert types',
        (select position('overseer_duty' in pg_get_function_arguments(p.oid)) = 0 from pg_proc p join pg_namespace s on s.oid = p.pronamespace where s.nspname = 'public' and p.proname = 'promote_alerts_to_tasks'));

  -- B. switch OFF: a real run writes nothing
  select count(*) into n from public.overseer_duty_engine(false, date '2026-12-07');
  perform pg_temp.chk('B1 a real run while OFF returns one row', n = 1);
  perform pg_temp.chk('B2 ... and wrote no alert', (select count(*) from public.system_alert) = (select alerts from zz_misc_before));

  -- C. dry run, switch still OFF
  ora_w := pg_temp.oracle('walkthrough', date '2026-12-07');
  select count(*) into n from public.overseer_duty_engine(true, date '2026-12-07') where o_action = 'would create' and o_duty = 'walkthrough' and o_level = 'reminder';
  perform pg_temp.chk('C1 dry run Mon 12-07: walkthrough reminders = the oracle (' || ora_w || ')', n = ora_w and ora_w > 0);
  select count(*) into n from public.overseer_duty_engine(true, date '2026-12-06') where o_action like 'not a work day%';
  perform pg_temp.chk('C2 dry run Sun 12-06 is "not a work day"', n = 1);
  perform pg_temp.chk('C3 the dry run wrote nothing', (select count(*) from public.system_alert) = (select alerts from zz_misc_before));

  -- D. turn the switch on (inside this transaction only) and run for real: Mon 12-07
  update public.overseer_rule set value = 'true'::jsonb where key = 'duty_alerts_enabled';
  select count(*) into n from public.overseer_duty_engine(false, date '2026-12-07') where o_action = 'created';
  perform pg_temp.chk('D1 real run Mon 12-07 created exactly the oracle number of walkthrough reminders (' || ora_w || ')', n = ora_w);
  select count(*) into nal from public.system_alert where alert_domain = 'overseer_duty';
  perform pg_temp.chk('D2 and exactly that many engine alerts exist', nal = ora_w);
  perform pg_temp.chk('D3 every one: type reminder, promotable FALSE, no task, not notified, open, addressed to a person, has a home',
        (select coalesce(bool_and(alert_type = 'overseer_duty_reminder' and promotable = false and task_id is null and notified_at is null and resolved_at is null
                         and assigned_to_user_id is not null and assigned_role is null and notify_roles is null and facility_id is not null), false)
           from public.system_alert where alert_domain = 'overseer_duty'));
  perform pg_temp.chk('D4 keys are unique and shaped overseer_duty:reminder:walkthrough:2026-12-07:<home>:<overseer>',
        (select count(distinct context_key) = count(*) and bool_and(context_key ~ '^overseer_duty:reminder:walkthrough:2026-12-07:[0-9a-f-]{36}:[0-9a-f-]{36}$') from public.system_alert where alert_domain = 'overseer_duty'));
  perform pg_temp.chk('D5 titles and text carry names, home and date only (no reason, answer or note)',
        (select coalesce(bool_and(title ~ '^Walkthrough due today - Home #\d+$' and description ~ '^Your walkthrough for home #\d+ \(.+\) is due today, Monday, Dec 7\. It has not been submitted yet\.$'
                         and title || ' ' || description !~* '(reason|answer|because|note:)'), false) from public.system_alert where alert_domain = 'overseer_duty'));
  select count(*) into n from public.overseer_duty_engine(false, date '2026-12-07') where o_action = 'created';
  perform pg_temp.chk('D6 replay of Mon 12-07 created nothing', n = 0 and (select count(*) from public.system_alert where alert_domain = 'overseer_duty') = nal);

  -- E. Tue 12-08: day 1 to the day1 role
  role1 := public.overseer__duty_rule('late_alert') ->> 'day1_role';
  role2 := public.overseer__duty_rule('late_alert') ->> 'day2_role';
  select count(*) into n from public.overseer_duty_engine(false, date '2026-12-08') where o_action = 'created' and o_level = 'day1' and o_duty = 'walkthrough';
  perform pg_temp.chk('E1 real run Tue 12-08 created day-1 walkthrough alerts = the oracle (' || ora_w || ')', n = ora_w);
  perform pg_temp.chk('E2 day-1 alerts are addressed to the role in late_alert.day1_role, not to a person, severity warning, not promotable',
        (select coalesce(bool_and(assigned_role = role1 and notify_roles = array[role1] and assigned_to_user_id is null and severity = 'warning' and promotable = false and task_id is null), false)
           from public.system_alert where alert_type = 'overseer_duty_late_day1'));

  -- F. Wed 12-09: day 2, and the MAR reminders
  ora_m := pg_temp.oracle('mar_check', date '2026-12-07');
  create temp table zz_f as select * from public.overseer_duty_engine(false, date '2026-12-09');   -- ONE real run, counted from its own output
  select count(*) into n from zz_f where o_action = 'created' and o_level = 'day2' and o_duty = 'walkthrough';
  select count(*) into n2 from zz_f where o_action = 'created' and o_level = 'reminder' and o_duty = 'mar_check';
  perform pg_temp.chk('F1 Wed 12-09 day-2 walkthrough = the oracle (' || ora_w || ')', n = ora_w);
  perform pg_temp.chk('F2 Wed 12-09 MAR-check reminders = the oracle (' || ora_m || ')', n2 = ora_m);
  perform pg_temp.chk('F3 day-2 alerts are addressed to the role in late_alert.day2_role',
        (select coalesce(bool_and(assigned_role = role2 and notify_roles = array[role2] and assigned_to_user_id is null and promotable = false and task_id is null), false)
           from public.system_alert where alert_type = 'overseer_duty_late_day2'));
  perform pg_temp.chk('F4 no engine alert was ever promotable, task-linked or notified',
        not exists (select 1 from public.system_alert where alert_domain = 'overseer_duty' and (promotable or task_id is not null or notified_at is not null)));

  -- G. exclusions
  perform pg_temp.chk('G1 no alert for the test login',
        not exists (select 1 from public.system_alert a join public.user_profile up on up.id::text = a.assigned_to_user_id
                     where a.alert_domain = 'overseer_duty' and md5(lower(btrim(coalesce(up.email, '')))) = '445ec7f70855f15de1b5cd70e889e21e'));
  perform pg_temp.chk('G2 no alert for home 5 or a practice home',
        not exists (select 1 from public.system_alert a join public.facility f on f.id = a.facility_id
                     where a.alert_domain = 'overseer_duty' and (btrim(f.home_number) = '5' or f.name ~* 'practice')));
  perform pg_temp.chk('G3 no alert for an inactive or excluded overseer',
        not exists (select 1 from public.system_alert a join public.user_profile up on up.id::text = a.assigned_to_user_id
                     where a.alert_domain = 'overseer_duty' and (not coalesce(up.is_active, false) or coalesce(up.exclude_from_task_assignment, false))));

  -- H. nothing that existed before changed
  select count(*) into bad from zz_alert_before b left join public.system_alert a on a.id = b.id where a.id is null or hashtextextended(a::text, 0) <> b.h;
  perform pg_temp.chk('H1 every system_alert row that existed before is still there, unchanged', bad = 0);

  -- I. money tables and everything else: counts and digests identical to "before"
  perform pg_temp.dg('after');
  for r in select b.tbl, b.n as bn, a.n as an, b.h as bh, a.h as ah
             from zz_snap b join zz_snap a on a.tbl = b.tbl and a.phase = 'after' where b.phase = 'before' order by b.tbl loop
    perform pg_temp.chk('I ' || r.tbl || ': count ' || r.bn || ' -> ' || r.an || ', digest ' || (case when r.bh = r.ah then 'same' else 'CHANGED' end), r.bn = r.an and r.bh = r.ah);
  end loop;
  perform pg_temp.chk('I-all 12 money tables were compared', (select count(*) from zz_snap where phase = 'after' and tbl in
        ('accounting_invoice','accounting_payment','billing_profile','payer_alias','invoice_line_item','collection_case','collection_effort',
         'intercompany_transfer','check_register','contractor_payment','billing_audit_log','payment_allocation')) = 12);

  perform pg_temp.info('engine alerts created in this batch (all rolled back): ' || (select count(*) from public.system_alert where alert_domain = 'overseer_duty'));

  select count(*) filter (where ok), count(*) filter (where ok is false) into pass, fail from zz_r;
  for r in select * from zz_r order by n loop
    rep := rep || E'\n' || case when r.ok is null then 'INFO ' when r.ok then 'PASS ' else 'FAIL ' end || r.msg;
  end loop;
  raise exception E'RESULT: % PASS, % FAIL%\n(everything above was rolled back by this exception)', pass, fail, rep;
end
$chk$;
