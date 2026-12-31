-- Fix for 20261229201700_overseer_form_renewal_tasks: the generator stopped with
--   ERROR 42883: operator does not exist: uuid = text
-- because system_alert.source_entity_id is TEXT and lic602/603/625/tb_test_record.id are UUID (read on live 2026-12-29).
-- refresh_compliance_alerts() runs the generator in its own exception block, so the other morning reminders were never affected,
-- but no overseer form renewal task could be made. The ONLY change below: the four expiration-date lookups compare x.id::text.
-- Everything else in the function is the 20261229201700 text, byte for byte.
-- The local proof fixture now declares system_alert.source_entity_id as text (as on live), so the proof fails without this file.
-- Rolled-back live run of this function on 2026-12-29: 9 tasks (Diana 3, Jackee 3, Lyenna 2, Kristine 1), 58 form lines, every line with its date.
-- Then one guarded first run, so the tasks are there today instead of tomorrow at 7 AM. It never fails the migration.
-- ROLLBACK: supabase/rollbacks/20261229201700_rollback_overseer_form_renewal_tasks.sql removes the whole feature.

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
                 when 'lic602_record'  then (select x.expiration_date from public.lic602_record x where x.id::text = sa.source_entity_id)
                 when 'lic603_record'  then (select x.expiration_date from public.lic603_record x where x.id::text = sa.source_entity_id)
                 when 'lic625_record'  then (select x.expiration_date from public.lic625_record x where x.id::text = sa.source_entity_id)
                 when 'tb_test_record' then (select x.expiration_date from public.tb_test_record x where x.id::text = sa.source_entity_id)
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

do $$
declare v_n integer;
begin
  select count(*) into v_n from public.generate_overseer_form_renewal_tasks(false);
  raise notice 'overseer form renewal tasks: % row(s)', v_n;
exception when others then
  raise notice 'overseer form renewal tasks first run skipped: %', sqlerrm;
end $$;
