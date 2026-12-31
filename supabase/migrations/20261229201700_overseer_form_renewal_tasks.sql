-- Resident form renewals (LIC 602 / 603A / 625 and TB test) become ONE task per home for the Administrator Overseer.
--
-- Why: the expiry reminders are system_alert rows. sync_lic_alert_routing() (20261224000500) and sync_tb_test_alerts()
-- (20261223163000) route them to the home's overseer, but overseers have no Alert Center: /alerts is not on her route list
-- (OVERSEER_ROUTE_ALLOW_LIST in src/lib/overseerAccess.js) and the alert bell is hidden for her (PR 1699). Read on live
-- 2026-12-29: 126 open reminders were assigned to 4 overseers across 14 homes, none linked to a task, so she never saw them.
-- Standing rule: overseers get tasks, not alerts.
--
-- What this adds (the alerts themselves, their routing and the Team Lead escalation are NOT changed):
--   generate_overseer_form_renewal_tasks(p_dry_run default true, p_date default null), run every morning inside
--   refresh_compliance_alerts() in its own exception block (a failure here never stops the other reminders).
--   For each active overseer (not excluded from task assignment) and each of her duty homes (overseer__duty_homes, the same list
--   the monthly safety check uses) where she is the home's ONLY overseer (appointment_task_overseer):
--     * the list = every open lic602/603/625 expiry reminder and TB test reminder for a resident placed in that home
--       (appointment_task_home: active Assignment -> Bed -> Room -> Facility), one line per resident and form,
--       with the expiration date read from the form's own record;
--     * NO DOUBLE TASKS: a line is left out while the home has an open walkthrough task for the same form and resident
--       ("Resident file: LIC 602 (...)" with "For: <name>"), because the walkthrough already gave her that task;
--     * one open task per overseer per home ("Resident forms to renew - Home #N"). It is created when the list is not empty,
--       its description is rewritten each morning to the current list, and it closes itself (approved) when the list is empty.
--       Mark done closes it (reviewer = assignee); if forms are still on the list, a new one comes the next week, never the same week.
--   Writes task (and task_event when it closes a task) only. No alert, no email from here (task-reminder-sweep treats it like any
--   other task with an assignee). Names are in the task description only, as on the walkthrough form tasks.
--   Volume measured on live 2026-12-29 (read-only): 9 tasks in all on the first run (Diana 3, Jackee 3, Kristine 1, Lyenna 2);
--   66 of the 126 reminders are already covered by walkthrough tasks.
-- GRANTS: revoked from PUBLIC, anon and authenticated. Only the daily job (postgres) and the owner run it.
-- ROLLBACK: supabase/rollbacks/20261229201700_rollback_overseer_form_renewal_tasks.sql

create unique index if not exists uq_task_overseer_form_renewals_once
  on public.task (source_entity_id, assigned_to)
  where task_type = 'overseer_form_renewals';

create or replace function public.generate_overseer_form_renewal_tasks(
  p_dry_run boolean default true,
  p_date    date    default null
)
returns table (
  action         text,
  assignee_email text,
  home_number    text,
  items          integer,
  task_id        uuid
)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_today constant date := coalesce(p_date, (now() at time zone 'America/Los_Angeles')::date);
  v_week  constant date := v_today - ((extract(isodow from v_today)::int - 1));
  v_ac    constant text := 'Every form on the list is renewed on the resident''s Compliance tab (Renew + Upload, with the new expiration date). '
                           || 'The list updates every morning and this task closes on its own when it is empty.';
  v_done  constant text := 'Closed automatically - every form on the list is renewed or now has its own walkthrough task.';
  v_due   date;
  v_by    uuid;
  v_key   uuid;
  v_title text;
  v_desc  text;
  v_lines text;
  v_n     integer;
  v_task  uuid;
  v_open  record;
  r       record;
  h       record;
begin
  v_due := public.add_work_days(v_today, 5);

  -- Attribution only: the earliest active app_manager, found by ROLE (same lookup as the monthly safety check).
  select up.id into v_by
    from public.user_profile up
    join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
   where fa.assigned_role = 'app_manager' and coalesce(up.is_active, false)
   order by up.created_at
   limit 1;

  for r in
    select distinct on (up.id)
           up.id,
           lower(up.email) as email,
           coalesce(up.exclude_from_task_assignment, false) as excluded
      from public.user_profile up
      join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
     where coalesce(up.is_active, false)
       and public.normalize_role(fa.assigned_role) = 'home_overseer'
     order by up.id
  loop
    if r.excluded then
      continue;
    end if;

    for h in
      select d.facility_id, d.home_number, d.home_name
        from public.overseer__duty_homes(r.id) d
        join public.facility f on f.id = d.facility_id
       where f.status = 'active'
         and f.facility_type = 'main'
         and d.home_number ~ '^\d+$'
         and d.home_number <> '5'
         and public.appointment_task_overseer(d.facility_id) = r.id
       order by d.home_number::int
    loop
      with a as (
        select sa.resident_id,
               trim(coalesce(res.first_name, '') || ' ' || coalesce(res.last_name, '')) as name,
               case when sa.context_key ~ '^tb_test' then 'TB test'
                    when sa.context_key ~ '^lic603' then 'LIC 603A'
                    else 'LIC ' || substr(sa.context_key, 4, 3) end as form,
               case sa.source_entity_type
                 when 'lic602_record'  then (select x.expiration_date from public.lic602_record x where x.id = sa.source_entity_id)
                 when 'lic603_record'  then (select x.expiration_date from public.lic603_record x where x.id = sa.source_entity_id)
                 when 'lic625_record'  then (select x.expiration_date from public.lic625_record x where x.id = sa.source_entity_id)
                 when 'tb_test_record' then (select x.expiration_date from public.tb_test_record x where x.id = sa.source_entity_id)
               end as exp_date
          from public.system_alert sa
          join public.resident res on res.id = sa.resident_id
         where sa.alert_domain = 'compliance'
           and sa.resolved_at is null
           and sa.resident_id is not null
           and (sa.context_key ~ '^lic(602|603|625)_expiry_' or sa.context_key ~ '^tb_test')
           and public.appointment_task_home(sa.resident_id) = h.facility_id
      ), b as (
        select distinct on (a.resident_id, a.form) a.*
          from a
         where not exists (
                 select 1 from public.task t
                  where t.task_type = 'walkthrough_item'
                    and t.facility_id = h.facility_id
                    and t.status in ('pending', 'rework', 'submitted')
                    and t.title like 'Resident file: ' || a.form || ' %'
                    and lower(t.description) like '%for: ' || lower(a.name) || '%')
         order by a.resident_id, a.form, a.exp_date nulls last
      )
      select string_agg('- ' || b.name || ' - ' || b.form
                          || case when b.exp_date is null then ' needs renewing'
                                  when b.exp_date < v_today then ' expired ' || to_char(b.exp_date, 'Mon FMDD, YYYY')
                                  else ' expires ' || to_char(b.exp_date, 'Mon FMDD, YYYY') end,
                        chr(10) order by b.name, b.form),
             count(*)::int
        into v_lines, v_n
        from b;

      v_title := 'Resident forms to renew - Home #' || h.home_number;

      select t.id, t.status, t.description into v_open
        from public.task t
       where t.task_type = 'overseer_form_renewals'
         and t.facility_id = h.facility_id
         and t.assigned_to = r.id
         and t.status in ('pending', 'rework', 'submitted')
       order by t.created_at, t.id
       limit 1;

      if coalesce(v_n, 0) = 0 then
        if v_open.id is not null then
          if p_dry_run then
            return query select 'would close (list is empty)'::text, r.email, h.home_number, 0, v_open.id;
          else
            update public.task t
               set status = 'approved', closed_at = coalesce(t.closed_at, now()),
                   review_note = v_done, last_activity_at = now()
             where t.id = v_open.id and t.status in ('pending', 'rework', 'submitted');
            if found then
              insert into public.task_event (task_id, event, from_status, to_status, actor_id, detail)
              values (v_open.id, 'auto_closed', v_open.status, 'approved', null, v_done);
              return query select 'closed (list is empty)'::text, r.email, h.home_number, 0, v_open.id;
            end if;
          end if;
        end if;
        continue;
      end if;

      v_desc := 'These residents at Home #' || h.home_number || coalesce(' (' || nullif(h.home_name, '') || ')', '')
                || ' have a form that is expired or expires within 30 days, and no walkthrough task for it yet:' || chr(10)
                || v_lines || chr(10) || chr(10)
                || 'Open each resident''s Compliance tab and use Renew + Upload (it asks for the new expiration date). '
                || 'A 602 or TB test may need a doctor''s appointment. This list updates every morning; a renewed form drops off by itself.';

      if v_open.id is not null then
        if v_open.description is distinct from v_desc then
          if p_dry_run then
            return query select 'would update list'::text, r.email, h.home_number, v_n, v_open.id;
          else
            update public.task t set description = v_desc where t.id = v_open.id;
            return query select 'updated list'::text, r.email, h.home_number, v_n, v_open.id;
          end if;
        else
          return query select 'unchanged'::text, r.email, h.home_number, v_n, v_open.id;
        end if;
        continue;
      end if;

      v_key := md5('overseer_form_renewals:' || v_week::text || ':' || h.facility_id::text || ':' || r.id::text)::uuid;
      if exists (select 1 from public.task t
                  where t.task_type = 'overseer_form_renewals' and t.source_entity_id = v_key and t.assigned_to = r.id) then
        return query select 'skipped: closed earlier this week'::text, r.email, h.home_number, v_n, null::uuid;
        continue;
      end if;

      if p_dry_run then
        return query select 'would create'::text, r.email, h.home_number, v_n, null::uuid;
        continue;
      end if;

      insert into public.task (title, description, acceptance_criteria, due_date, priority, source, task_type,
                               assigned_to, assigned_by, reviewer_id, status, source_entity_type, source_entity_id,
                               facility_id, last_activity_at)
      values (v_title, v_desc, v_ac, v_due, 'normal', 'auto', 'overseer_form_renewals',
              r.id, v_by, r.id, 'pending', 'overseer_form_renewals', v_key, h.facility_id, now())
      on conflict do nothing
      returning id into v_task;

      if v_task is null then
        return query select 'skipped: already created'::text, r.email, h.home_number, v_n, null::uuid;
      else
        return query select 'created'::text, r.email, h.home_number, v_n, v_task;
      end if;
    end loop;
  end loop;
end;
$$;

revoke all on function public.generate_overseer_form_renewal_tasks(boolean, date) from public, anon, authenticated;

-- refresh_compliance_alerts(): the live text (md5 of pg_get_functiondef 3165a908a0de43da2884d23ce2700a3d on 2026-12-29)
-- plus one guarded step at the end.
CREATE OR REPLACE FUNCTION public.refresh_compliance_alerts()
 RETURNS text
 LANGUAGE plpgsql
AS $function$
declare a text; b text; c text; d text; e text; f text; g text; h text; i text; j text; k text; l text;
begin
  a := public.generate_compliance_alerts();
  b := public.sync_compliance_system_alerts();
  c := public.sync_income_followup_alerts();
  d := public.sync_motivecare_prep_alerts();
  e := public.sync_revised_sba_alerts();
  f := public.sync_insurance_address_verify_alerts();
  g := public.sync_insurance_renewal_due_alerts();
  h := public.sync_ils_auth_expiry_alerts();
  begin
    i := public.sync_cpr_renewal_alerts();
  exception when others then
    i := 'cpr_renewal: FAILED ' || sqlerrm;
    begin
      perform public.cpr_renewal_job_failed_alert(sqlerrm);
    exception when others then
      i := i || ' (failure alert not written: ' || sqlerrm || ')';
    end;
  end;
  begin
    j := public.sync_tb_test_alerts();
  exception when others then
    j := 'tb_test: FAILED ' || sqlerrm;
  end;
  begin
    k := public.sync_lic_alert_routing();
  exception when others then
    k := 'lic_routing: FAILED ' || sqlerrm;
  end;
  begin
    select 'form_renewal_tasks: ' || coalesce(string_agg(s.action || ' ' || s.n, ', ' order by s.action), 'nothing to do')
      into l
      from (select x.action, count(*) as n from public.generate_overseer_form_renewal_tasks(false) x group by x.action) s;
  exception when others then
    l := 'form_renewal_tasks: FAILED ' || sqlerrm;
  end;
  return a||'  ||  '||b||'  ||  '||c||'  ||  '||d||'  ||  '||e||'  ||  '||f||'  ||  '||g||'  ||  '||h||'  ||  '||i||'  ||  '||j||'  ||  '||k||'  ||  '||l;
end; $function$;
