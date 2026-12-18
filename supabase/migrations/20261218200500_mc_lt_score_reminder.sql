-- MasterCare Score reminder (owner rule 2026-12-18): the MasterCare Score is filled in online from MasterCare's
-- emailed link, and must be checked off on the lead's MasterCare Long-Term card. If a REAL (not test) Wrap packet
-- send is 72 hours old and the Score is still not checked off, the lead's assigned agent gets one task.
-- Writes task rows only. No email, no alert. Closes itself when the Score is checked off or the lead is closed.

create unique index if not exists uq_task_mc_lt_score_reminder_once
  on public.task (source_entity_id, assigned_to)
  where task_type = 'mc_lt_score_reminder';

create or replace function public.mc_lt_score_reminder_sync(p_dry_run boolean default true)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  r record;
  p record;
  v_created int := 0;
  v_closed int := 0;
  v_task uuid;
  v_today date := (now() at time zone 'America/Los_Angeles')::date;
  v_matched boolean;
begin
  if not coalesce(p_dry_run, true) then
    update public.task t
       set status = 'approved', closed_at = now(), reviewed_at = now(), last_activity_at = now(),
           review_note = 'Closed automatically: the MasterCare Score is checked off or the lead is closed.'
     where t.task_type = 'mc_lt_score_reminder' and t.status in ('pending', 'rework', 'submitted')
       and exists (select 1 from public.mc_lt_track k join public.lead l on l.id = k.lead_id
                    where k.lead_id = t.source_entity_id
                      and (k.mc_score_completed_at is not null or l.status = 'closed_lost'));
    get diagnostics v_closed = row_count;
  end if;

  for r in
    select k.lead_id, l.first_name, l.last_name, l.assigned_agent,
           min(s.sent_at) as first_sent
      from public.mc_lt_track k
      join public.lead l on l.id = k.lead_id
      join public.mc_lt_send_log s on s.track_id = k.id and s.kind = 'wrap' and not s.test_mode
     where k.mc_score_completed_at is null
       and coalesce(l.status, '') <> 'closed_lost'
     group by k.lead_id, l.first_name, l.last_name, l.assigned_agent
    having min(s.sent_at) <= now() - interval '72 hours'
  loop
    v_matched := exists (
      select 1 from public.user_profile up
        join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
       where up.is_active and not coalesce(up.exclude_from_task_assignment, false)
         and public.normalize_role(fa.assigned_role) = 'placement_agent'
         and lower(btrim(coalesce(up.first_name, '') || ' ' || coalesce(up.last_name, ''))) = lower(btrim(coalesce(r.assigned_agent, ''))));

    for p in
      select distinct up.id
        from public.user_profile up
        join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
       where up.is_active and not coalesce(up.exclude_from_task_assignment, false)
         and public.normalize_role(fa.assigned_role) = 'placement_agent'
         and (not v_matched
              or lower(btrim(coalesce(up.first_name, '') || ' ' || coalesce(up.last_name, ''))) = lower(btrim(coalesce(r.assigned_agent, ''))))
    loop
      if coalesce(p_dry_run, true) then
        if not exists (select 1 from public.task t where t.task_type = 'mc_lt_score_reminder'
                        and t.source_entity_id = r.lead_id and t.assigned_to = p.id) then
          v_created := v_created + 1;
        end if;
      else
        v_task := null;
        insert into public.task (title, description, acceptance_criteria, due_date, priority, source, task_type,
                                 assigned_to, reviewer_id, status, source_entity_type, source_entity_id,
                                 department, last_activity_at)
        values ('Check off the MasterCare Score (' || left(coalesce(r.first_name, ''), 1) || '.' || left(coalesce(r.last_name, ''), 1) || '.)',
                'The Wrap packet went to MasterCare on ' || to_char(r.first_sent at time zone 'America/Los_Angeles', 'Mon DD') ||
                ' and the MasterCare Score is not checked off yet. Complete it online from MasterCare''s emailed link, then check it off on the lead''s MasterCare Long-Term card: /leads/' || r.lead_id,
                'Closes by itself once "Mark MasterCare Score completed" is recorded on the lead. Mark done also closes it.',
                v_today, 'normal', 'auto', 'mc_lt_score_reminder', p.id, p.id, 'pending',
                'mc_lt_score_reminder', r.lead_id, 'placement', now())
        on conflict do nothing
        returning id into v_task;
        if v_task is not null then v_created := v_created + 1; end if;
      end if;
    end loop;
  end loop;

  return jsonb_build_object('dry_run', coalesce(p_dry_run, true), 'would_create_or_created', v_created, 'closed', v_closed);
end $$;

revoke all on function public.mc_lt_score_reminder_sync(boolean) from public, anon, authenticated;

do $$
begin
  if to_regclass('cron.job') is null then
    raise notice 'pg_cron is not installed here - mc-lt-score-reminder-daily not scheduled';
    return;
  end if;
  if exists (select 1 from cron.job where jobname = 'mc-lt-score-reminder-daily') then
    return;
  end if;
  perform cron.schedule('mc-lt-score-reminder-daily', '10 15 * * 1-5', 'select public.mc_lt_score_reminder_sync(false);');
end $$;
