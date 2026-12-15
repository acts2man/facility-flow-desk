-- ─────────────────────────────────────────────────────────────────────────────
-- MasterCare Long-Term lead track, PR 4: follow-up tasks and escalation.
--
-- Owner rules (2026-11-15, 2026-11-18, recorded in 20261118145747):
--   * After the referral is sent, follow up 2 business days later until MasterCare
--     says it was accepted.
--   * After the Wrap packet is submitted, follow up 2 business days later to learn the
--     assigned Navigator, and keep following up on that cadence until it is known.
--   * Once the Navigator is known, check in weekly (5 business days) until the Wrap is
--     approved.
--   * The work copy goes to EVERY active login whose PRIMARY role is placement_agent
--     (resolved at run time, never a name list). A separate "chase" copy goes to every
--     active resident_services_coordinator, whose job is to hold placement to it.
--   * Overdue by 2 business days escalates to the tier-2 people in mc_lt_escalation_rule
--     (Nina), by 5 business days to the tier-5 people (Javier, Mark). Troy is in no tier.
--
-- HOW IT WORKS
--   public.mc_lt_followup_state(p_today) works out, per open track, the ONE follow-up it
--   needs now (the latest-stage rule wins), its base moment (the step's own time or the
--   newest logged attempt, whichever is later) and its due date (base + N work days,
--   add_work_days). The key is md5(track, kind, due) as a uuid, so a logged attempt
--   (which moves the base) gives a NEW key.
--   public.mc_lt_followup_sync(p_dry_run default true, p_today):
--     - creates a task per recipient once the due date is today or past
--       (task_type 'mc_lt_followup', reviewer = assignee so Mark done closes it,
--       unique per key + assignee, so a task closed by hand is never recreated);
--     - closes (approved, with a note) every open mc_lt_followup task whose key is no
--       longer current: the attempt was logged, the step was recorded, or the lead left;
--     - raises one system_alert per escalation person (assigned_to_user_id, in-app only,
--       promotable false, never an email) at due + 2 / due + 5 work days, keyed so it is
--       never raised twice for the same key, and resolves its own alerts once the key
--       is no longer current.
--   Triggers on mc_lt_track and mc_lt_track_event run the sync after any track write, so
--   logging an attempt closes the open tasks at once. A sync failure there only WARNS.
--   A weekday cron job runs it each morning.
--
-- Leads that are closed_lost or on_hold_recheck get no follow-up. A placed lead whose
-- Wrap is not approved still does (MasterCare has not wrapped the resident yet).
--
-- NAMES: task descriptions carry the full name (tasks are read through can_see_task);
-- task titles and alerts (system_alert is readable by every signed-in login) carry
-- initials only.
--
-- Touches no billing table. lead.status is read, never written.
-- PROOF: supabase/tests/mc_lt_track/03_pr4_followup_rollback_test.sql (live, rolled back).
-- ─────────────────────────────────────────────────────────────────────────────


-- ── 1. what each open track needs now ───────────────────────────────────────
create or replace function public.mc_lt_followup_state(p_today date default null)
returns table (
  track_id   uuid,
  lead_id    uuid,
  kind       text,
  label      text,
  base_date  date,
  due_date   date,
  followup_key uuid,
  lead_name  text,
  initials   text
)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  with t as (
    select tr.*,
           btrim(coalesce(l.first_name, '') || ' ' || coalesce(l.last_name, '')) as lead_name,
           upper(left(btrim(coalesce(l.first_name, '')), 1)) || '.' ||
           upper(left(btrim(coalesce(l.last_name, '')), 1)) || '.' as initials,
           (select max(e.created_at) from public.mc_lt_track_event e
             where e.track_id = tr.id and e.event_type = 'followup_attempt') as last_attempt_at
      from public.mc_lt_track tr
      join public.lead l on l.id = tr.lead_id
     where coalesce(l.status, '') not in ('closed_lost', 'on_hold_recheck')
       and public.is_mc_lt_lead(tr.lead_id)
       and tr.wrap_approved_at is null
  ),
  k as (
    select t.*,
           case
             when t.navigator_known_at is not null then 'navigator_checkin'
             when t.wrap_submitted_at  is not null then 'find_navigator'
             when t.referral_sent_at   is not null and t.referral_accepted_at is null then 'referral_accepted'
           end as kind,
           case
             when t.navigator_known_at is not null then greatest(t.navigator_known_at, t.last_attempt_at)
             when t.wrap_submitted_at  is not null then greatest(t.wrap_submitted_at, t.last_attempt_at)
             when t.referral_sent_at   is not null then greatest(t.referral_sent_at, t.last_attempt_at)
           end as base_at
      from t
  ),
  d as (
    select k.*,
           (k.base_at at time zone 'America/Los_Angeles')::date as base_date,
           public.add_work_days((k.base_at at time zone 'America/Los_Angeles')::date,
                                case k.kind when 'navigator_checkin' then 5 else 2 end) as due_date
      from k
     where k.kind is not null
  )
  select d.id, d.lead_id, d.kind,
         case d.kind
           when 'referral_accepted' then 'Ask MasterCare whether the referral was accepted'
           when 'find_navigator'    then 'Find out who the assigned MasterCare Navigator is'
           when 'navigator_checkin' then 'Weekly check-in with the Navigator until the Wrap is approved'
         end,
         d.base_date, d.due_date,
         md5(d.id::text || ':' || d.kind || ':' || d.due_date::text)::uuid,
         d.lead_name, d.initials
    from d;
$$;

revoke all on function public.mc_lt_followup_state(date) from public, anon, authenticated;


-- ── 2. one task per key per person ──────────────────────────────────────────
create unique index if not exists uq_task_mc_lt_followup_once
  on public.task (source_entity_id, assigned_to)
  where task_type = 'mc_lt_followup';


-- ── 3. the sync ─────────────────────────────────────────────────────────────
create or replace function public.mc_lt_followup_sync(
  p_dry_run boolean default true,
  p_today   date    default null
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_today    date := coalesce(p_today, (now() at time zone 'America/Los_Angeles')::date);
  v_keys     uuid[];
  r          record;
  p          record;
  v_task     uuid;
  v_created  integer := 0;
  v_closed   integer := 0;
  v_raised   integer := 0;
  v_resolved integer := 0;
  v_due_now  integer := 0;
  v_agents   integer := 0;
  v_items    jsonb := '[]'::jsonb;
  v_title    text;
  v_desc     text;
  v_ac       text;
  v_tier     integer;
begin
  perform pg_advisory_xact_lock(hashtext('mc_lt_followup_sync'));

  select coalesce(array_agg(s.followup_key), '{}') into v_keys
    from public.mc_lt_followup_state(v_today) s;

  select count(distinct up.id) into v_agents
    from public.user_profile up
    join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
   where up.is_active and not coalesce(up.exclude_from_task_assignment, false)
     and public.normalize_role(fa.assigned_role) = 'placement_agent';

  -- 3a. close tasks whose follow-up is no longer current
  if coalesce(p_dry_run, true) then
    select count(*) into v_closed from public.task t
     where t.task_type = 'mc_lt_followup' and t.status in ('pending', 'rework', 'submitted')
       and not (t.source_entity_id = any (v_keys));
  else
    update public.task t
       set status = 'approved', closed_at = now(), reviewed_at = now(), last_activity_at = now(),
           review_note = 'Closed automatically on ' || to_char(v_today, 'Mon DD') ||
                         ': the follow-up was logged, the step was recorded, or the lead no longer needs it.'
     where t.task_type = 'mc_lt_followup' and t.status in ('pending', 'rework', 'submitted')
       and not (t.source_entity_id = any (v_keys));
    get diagnostics v_closed = row_count;
  end if;

  -- 3b. resolve this feature's alerts whose follow-up is no longer current
  if coalesce(p_dry_run, true) then
    select count(*) into v_resolved from public.system_alert a
     where a.alert_type = 'mc_lt_followup_overdue' and a.resolved_at is null
       and not (split_part(a.context_key, ':', 2) = any (select k::text from unnest(v_keys) k));
  else
    update public.system_alert a
       set resolved_at = now(), resolved_by = 'system', updated_at = now(),
           resolved_notes = 'The follow-up was logged or the step was recorded.'
     where a.alert_type = 'mc_lt_followup_overdue' and a.resolved_at is null
       and not (split_part(a.context_key, ':', 2) = any (select k::text from unnest(v_keys) k));
    get diagnostics v_resolved = row_count;
  end if;

  -- 3c. tasks and escalations for follow-ups that are due
  for r in select * from public.mc_lt_followup_state(v_today) s where s.due_date <= v_today loop
    v_due_now := v_due_now + 1;
    v_items := v_items || jsonb_build_object('lead_id', r.lead_id, 'kind', r.kind, 'due_date', r.due_date);

    for p in
      select distinct up.id, public.normalize_role(fa.assigned_role) as role
        from public.user_profile up
        join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
       where up.is_active and not coalesce(up.exclude_from_task_assignment, false)
         and public.normalize_role(fa.assigned_role) in ('placement_agent', 'resident_services_coordinator')
    loop
      if p.role = 'placement_agent' then
        v_title := 'MasterCare follow-up (' || r.initials || '): ' || r.label;
        v_desc  := r.label || ' for ' || r.lead_name || '. Open the lead: /leads/' || r.lead_id ||
                   E'\nThen log what happened with "Log follow-up" on the MasterCare Long-Term card.';
      else
        v_title := 'Chase placement (' || r.initials || '): ' || r.label;
        v_desc  := 'Placement owes this MasterCare follow-up for ' || r.lead_name || ' (due ' ||
                   to_char(r.due_date, 'Mon DD') || '): ' || lower(left(r.label, 1)) || substr(r.label, 2) ||
                   '. Make sure it happens. Lead: /leads/' || r.lead_id;
      end if;
      v_ac := 'Closes by itself once a follow-up is logged on the lead''s MasterCare Long-Term card, or the step '
              'is recorded (referral accepted, Navigator entered, Wrap approved). Mark done also closes it.';

      if coalesce(p_dry_run, true) then
        if not exists (select 1 from public.task t where t.task_type = 'mc_lt_followup'
                        and t.source_entity_id = r.followup_key and t.assigned_to = p.id) then
          v_created := v_created + 1;
        end if;
      else
        v_task := null;
        insert into public.task (title, description, acceptance_criteria, due_date, priority, source, task_type,
                                 assigned_to, reviewer_id, status, source_entity_type, source_entity_id,
                                 department, last_activity_at)
        values (v_title, v_desc, v_ac, r.due_date, 'normal', 'auto', 'mc_lt_followup',
                p.id, p.id, 'pending', 'mc_lt_followup', r.followup_key,
                case when p.role = 'resident_services_coordinator' then 'resident_services' end, now())
        on conflict do nothing
        returning id into v_task;
        if v_task is not null then v_created := v_created + 1; end if;
      end if;
    end loop;

    foreach v_tier in array array[2, 5] loop
      if v_today >= public.add_work_days(r.due_date, v_tier) then
        for p in
          select e.user_id from public.mc_lt_escalation_rule e
            join public.user_profile up on up.id = e.user_id
           where e.tier_days = v_tier and up.is_active
        loop
          if not exists (select 1 from public.system_alert a
                          where a.context_key = 'mc_lt_followup:' || r.followup_key || ':' || v_tier || ':' || p.user_id) then
            v_raised := v_raised + 1;
            if not coalesce(p_dry_run, true) then
              insert into public.system_alert (alert_type, alert_domain, severity, assigned_to_user_id,
                                               triggered_at, triggered_by_action, context_key, title, description,
                                               action_url, source_entity_type, source_entity_id, promotable)
              values ('mc_lt_followup_overdue', 'placement', case when v_tier = 5 then 'high' else 'warning' end,
                      p.user_id::text, now(), 'mc_lt_followup_sync',
                      'mc_lt_followup:' || r.followup_key || ':' || v_tier || ':' || p.user_id,
                      'MasterCare follow-up overdue ' || v_tier || '+ business days (' || r.initials || ')',
                      r.label || '. It was due ' || to_char(r.due_date, 'Mon DD') ||
                      ' and no follow-up has been logged on the lead since.',
                      '/leads/' || r.lead_id, 'lead', r.lead_id::text, false);
            end if;
          end if;
        end loop;
      end if;
    end loop;
  end loop;

  return jsonb_build_object('ok', true, 'dry_run', coalesce(p_dry_run, true), 'today', v_today,
                            'due_now', v_due_now, 'tasks_created', v_created, 'tasks_closed', v_closed,
                            'alerts_raised', v_raised, 'alerts_resolved', v_resolved,
                            'placement_agents', v_agents, 'items', v_items);
end;
$$;

revoke all on function public.mc_lt_followup_sync(boolean, date) from public, anon, authenticated;


-- ── 4. run it after any track write (closes tasks the moment an attempt is logged) ─
create or replace function public.mc_lt_followup_sync_trigger()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  begin
    perform public.mc_lt_followup_sync(false, null);
  exception when others then
    raise warning 'mc_lt_followup_sync failed: %', sqlerrm;
  end;
  return null;
end;
$$;

revoke all on function public.mc_lt_followup_sync_trigger() from public, anon, authenticated;

create or replace trigger trg_mc_lt_track_followup_sync
  after insert or update on public.mc_lt_track
  for each statement execute function public.mc_lt_followup_sync_trigger();

create or replace trigger trg_mc_lt_track_event_followup_sync
  after insert on public.mc_lt_track_event
  for each statement execute function public.mc_lt_followup_sync_trigger();


-- ── 5. the weekday job ──────────────────────────────────────────────────────
-- 15:05 UTC = 07:05 PST / 08:05 PDT, Monday-Friday. Created only when missing, so a re-run
-- never changes a job someone has since edited.
do $$
begin
  if to_regclass('cron.job') is null then
    raise notice 'pg_cron is not installed here - mc-lt-followup-daily not scheduled';
    return;
  end if;
  if exists (select 1 from cron.job where jobname = 'mc-lt-followup-daily') then
    return;
  end if;
  perform cron.schedule('mc-lt-followup-daily', '5 15 * * 1-5',
                        'select public.mc_lt_followup_sync(false);');
end $$;
