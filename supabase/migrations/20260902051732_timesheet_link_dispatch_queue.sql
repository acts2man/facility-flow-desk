-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
create extension if not exists pg_cron;
create extension if not exists pg_net;

create table if not exists public.timesheet_link_dispatch (
  id                     uuid primary key default gen_random_uuid(),
  schedule_assignment_id uuid not null
                           references public.schedule_assignment(id) on delete cascade,
  requested_at           timestamptz not null default now(),
  reason                 text not null,
  attempts               integer not null default 0,
  last_attempt_at        timestamptz,
  status                 text not null default 'queued',
  detail                 text,
  request_id             bigint,
  created_at             timestamptz not null default now()
);

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'timesheet_link_dispatch_reason_chk') then
    alter table public.timesheet_link_dispatch
      add constraint timesheet_link_dispatch_reason_chk
      check (reason in ('backdated_insert', 'staff_changed', 'facility_changed', 'reconciliation'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'timesheet_link_dispatch_status_chk') then
    alter table public.timesheet_link_dispatch
      add constraint timesheet_link_dispatch_status_chk
      check (status in ('queued', 'sent', 'skipped', 'failed'));
  end if;
end
$$;

create unique index if not exists uq_timesheet_link_dispatch_queued
  on public.timesheet_link_dispatch (schedule_assignment_id)
  where status = 'queued';

create index if not exists ix_timesheet_link_dispatch_queued
  on public.timesheet_link_dispatch (requested_at)
  where status = 'queued';

comment on table public.timesheet_link_dispatch is
  'Work queue for targeted timesheet-link sends. Filled by the schedule_assignment reassignment trigger and by check_missing_timesheet_links(); drained every 5 minutes by drain_timesheet_link_dispatch(), 25 rows per run.';

alter table public.timesheet_link_dispatch enable row level security;

create or replace function public.raise_link_dispatch_alert(
  p_assignment_id uuid, p_reason text, p_attempts int)
returns void
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_worker text; v_home text; v_date date; v_fac uuid; v_llc text;
begin
  select nullif(trim(coalesce(s.first_name, '') || ' ' || coalesce(s.last_name, '')), ''),
         f.display_name, sa.service_date, f.id, f.llc_id
    into v_worker, v_home, v_date, v_fac, v_llc
    from schedule_assignment sa
    left join staff s    on s.id = sa.staff_id
    left join facility f on f.id = sa.facility_id
   where sa.id = p_assignment_id;

  if v_date is null then return; end if;

  insert into system_alert (
    alert_type, alert_domain, severity, notify_roles, context_key,
    title, description, action_url, facility_id, llc_id,
    source_entity_type, source_entity_id, triggered_at, triggered_by_action,
    escalation_status)
  values (
    'link_dispatch_failed', 'workforce', 'critical',
    array['executive_director', 'office_manager', 'home_director'],
    'link_dispatch_failed:' || p_assignment_id::text,
    'Could not issue a timesheet link — ' || coalesce(v_worker, 'unassigned caregiver')
      || ', ' || to_char(v_date, 'FMMon FMDD'),
    coalesce(v_worker, 'The caregiver on this shift')
      || ' has no timesheet link for their ' || to_char(v_date, 'FMMon FMDD')
      || ' shift at ' || coalesce(v_home, 'an unknown home') || '. The link was queued ('
      || p_reason || ') and the automatic send failed ' || p_attempts
      || ' times. Send it by hand from the scheduling board ("Send link now") — '
      || 'this alert closes itself once they hold a live link.',
    '/timesheets', v_fac, v_llc,
    'schedule_assignment', p_assignment_id::text, now(),
    'drain_timesheet_link_dispatch', 'none')
  on conflict (context_key) where resolved_at is null
  do update set description = excluded.description,
                triggered_at = now(), updated_at = now();
end;
$$;

create or replace function public.drain_timesheet_link_dispatch()
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  c_url    constant text := 'https://ntkmjjfjlipdqxkykrtw.supabase.co/functions/v1/issue-timesheet-links';
  c_cap    constant int  := 25;
  v_token  text;
  r        record;
  v_code   int;
  v_content text;
  v_body   jsonb;
  v_reason text;
  v_req    bigint;
  v_resolved   int := 0;
  v_sent       int := 0;
  v_skipped    int := 0;
  v_failed     int := 0;
  v_retried    int := 0;
  v_dispatched int := 0;
  v_waiting    int := 0;
begin
  select decrypted_secret into v_token
    from vault.decrypted_secrets where name = 'timesheet_cron_token';

  if coalesce(v_token, '') = '' then
    return jsonb_build_object('ok', false,
      'error', 'vault secret "timesheet_cron_token" is missing — see the migration header');
  end if;

  update system_alert a
     set resolved_at = now(), resolved_by = 'drain_timesheet_link_dispatch',
         resolved_notes = 'The caregiver on this shift now holds a live timesheet link.',
         updated_at = now()
   where a.alert_type = 'link_dispatch_failed'
     and a.resolved_at is null
     and exists (
       select 1
         from schedule_assignment sa
         join timesheet_link tl on tl.schedule_assignment_id = sa.id
        where sa.id::text = a.source_entity_id
          and tl.staff_id = sa.staff_id
          and tl.facility_id = sa.facility_id
          and tl.status in ('issued', 'used'));
  get diagnostics v_resolved = row_count;

  for r in
    select * from timesheet_link_dispatch
     where status = 'queued' and request_id is not null
     order by requested_at
  loop
    v_code := null; v_content := null;
    select resp.status_code, resp.content into v_code, v_content
      from net._http_response resp where resp.id = r.request_id;

    if not found then
      if r.last_attempt_at > now() - interval '10 minutes' then
        v_waiting := v_waiting + 1;
        continue;
      end if;
      v_content := 'no reply from pg_net within 10 minutes';
      v_code := null;
    end if;

    v_body := null;
    if v_content is not null then
      begin
        v_body := v_content::jsonb;
      exception when others then
        v_body := null;
      end;
    end if;

    if v_code between 200 and 299 and coalesce(v_body->>'ok', 'false') = 'true' then
      if coalesce((v_body->>'sent')::int, 0) > 0 then
        update timesheet_link_dispatch
           set status = 'sent', request_id = null,
               detail = 'link issued and emailed'
         where id = r.id;
        v_sent := v_sent + 1;
      else
        v_reason := coalesce(v_body->>'reason',
                             v_body->'results'->0->>'skipped',
                             'not_sent');
        update timesheet_link_dispatch
           set status = 'skipped', request_id = null,
               detail = left(v_reason, 200)
         where id = r.id;
        v_skipped := v_skipped + 1;
      end if;
      continue;
    end if;

    if r.attempts >= 3 then
      update timesheet_link_dispatch
         set status = 'failed', request_id = null,
             detail = left(coalesce('HTTP ' || v_code::text || ' ' || coalesce(v_content, ''),
                                    v_content, 'unknown failure'), 400)
       where id = r.id;
      v_failed := v_failed + 1;
      perform public.raise_link_dispatch_alert(r.schedule_assignment_id, r.reason, r.attempts);
    else
      update timesheet_link_dispatch
         set request_id = null,
             detail = left(coalesce('HTTP ' || v_code::text || ' ' || coalesce(v_content, ''),
                                    v_content, 'unknown failure'), 400)
       where id = r.id;
      v_retried := v_retried + 1;
    end if;
  end loop;

  for r in
    select * from timesheet_link_dispatch
     where status = 'queued' and request_id is null
     order by requested_at
     limit c_cap
  loop
    select net.http_post(
      url := c_url,
      headers := '{"Content-Type":"application/json"}'::jsonb,
      body := jsonb_build_object('cron_token', v_token,
                                 'assignment_id', r.schedule_assignment_id::text),
      timeout_milliseconds := 60000
    ) into v_req;

    update timesheet_link_dispatch
       set attempts = attempts + 1, last_attempt_at = now(), request_id = v_req
     where id = r.id;
    v_dispatched := v_dispatched + 1;
  end loop;

  return jsonb_build_object(
    'ok', true, 'alerts_resolved', v_resolved, 'settled_sent', v_sent,
    'settled_skipped', v_skipped, 'settled_failed', v_failed,
    'retried', v_retried, 'still_waiting', v_waiting, 'dispatched', v_dispatched);
end;
$$;

comment on function public.drain_timesheet_link_dispatch() is
  'Drains timesheet_link_dispatch: settles the previous tick''s pg_net replies, then dispatches up to 25 targeted issue-timesheet-links calls, oldest first. Idempotent and safe to run twice.';

do $$
begin
  if exists (select 1 from cron.job where jobname = 'drain-timesheet-link-dispatch') then
    perform cron.unschedule('drain-timesheet-link-dispatch');
  end if;
  perform cron.schedule(
    'drain-timesheet-link-dispatch',
    '*/5 * * * *',
    $job$ select public.drain_timesheet_link_dispatch(); $job$
  );
end
$$;

notify pgrst, 'reload schema';
