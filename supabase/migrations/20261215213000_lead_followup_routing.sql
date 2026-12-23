-- ─────────────────────────────────────────────────────────────────────────────
-- Lead follow-ups: choose who gets them (department, role or a person).
--
-- Owner rule (lead placement pipeline design): follow-up notes with due dates on a
-- lead should let staff choose a department, a role (e.g. the RSC) or a specific
-- person, on every lead, with the default staying placement.
--
-- BEFORE THIS (read on live 2026-12-15): a lead's "Check back on" date (Working
-- Update) only set lead.snooze_until. It made no task and reached nobody; 0 tasks on
-- live point at a lead. MasterCare Long-Term follow-ups (mc_lt_followup) are a
-- separate engine and are NOT changed here.
--
-- WHAT THIS ADDS
--   * lead.followup_route_kind / followup_route_value: the lead's saved choice.
--     NULL kind = the default, the placement department.
--   * public.lead_followup_targets(): the choices (departments, roles that have an
--     active holder, people) for the picker. Pipeline seats only.
--   * public.lead_followup_set(lead, due, note, kind, value, dry_run default true):
--     cancels the lead's open lead_followup tasks and, when a due date is given,
--     makes one task per recipient (task_type 'lead_followup', reviewer = assignee so
--     Mark done closes it), and saves the route on the lead. No due date = just
--     cancel. Pipeline seats only; the lead must be open (not placed / closed_lost).
--   * One copy done closes the others (trigger, same pattern as the birthday report).
--   * A lead that becomes placed or closed_lost cancels its open follow-ups.
--
-- RECIPIENTS are resolved by PRIMARY functional role at run time, never a stored
-- name list (the CRM-wide rule): department placement -> placement_agent,
-- resident_services -> resident_services_coordinator, accounting -> accounting_manager,
-- admin -> executive_director. A person must be an active login not excluded from
-- task assignment. Nobody to send to = refused with a plain sentence, never a guess.
--
-- NAMES: task descriptions carry the full name (tasks are read through can_see_task);
-- titles carry initials. No system_alert, no email from here.
-- Touches no billing table. lead.status is read, never written.
-- PROOF: supabase/tests/lead_followup_routing/01_rollback_test.sql (live, rolled back).
-- ─────────────────────────────────────────────────────────────────────────────

-- ── 1. the lead's saved choice ──────────────────────────────────────────────
alter table public.lead
  add column if not exists followup_route_kind  text,
  add column if not exists followup_route_value text;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'lead_followup_route_check') then
    alter table public.lead add constraint lead_followup_route_check check (
      (followup_route_kind is null and followup_route_value is null)
      or (followup_route_kind in ('department', 'role', 'person') and nullif(btrim(followup_route_value), '') is not null)
    );
  end if;
end $$;

create unique index if not exists uq_task_lead_followup_once
  on public.task (source_entity_id, assigned_to, due_date)
  where task_type = 'lead_followup' and status in ('pending', 'rework', 'submitted');


-- ── 2. department -> role map (one definition) ──────────────────────────────
create or replace function public.lead_followup_department_role(p_department text)
returns text
language sql
immutable
set search_path = public, pg_temp
as $$
  select case lower(btrim(coalesce(p_department, '')))
           when 'placement'         then 'placement_agent'
           when 'resident_services' then 'resident_services_coordinator'
           when 'accounting'        then 'accounting_manager'
           when 'admin'             then 'executive_director'
         end;
$$;

revoke all on function public.lead_followup_department_role(text) from public, anon;


-- ── 3. who a route reaches ──────────────────────────────────────────────────
create or replace function public.lead_followup_recipients(p_kind text, p_value text)
returns table (user_id uuid, full_name text, role text)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select distinct on (up.id) up.id,
         coalesce(nullif(btrim(btrim(coalesce(up.first_name, '')) || ' ' || btrim(coalesce(up.last_name, ''))), ''),
                  'Unnamed user'),
         public.normalize_role(fa.assigned_role)
    from public.user_profile up
    join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
   where up.is_active and not coalesce(up.exclude_from_task_assignment, false)
     and case coalesce(p_kind, 'department')
           when 'department' then public.normalize_role(fa.assigned_role)
                                  = public.lead_followup_department_role(coalesce(p_value, 'placement'))
           when 'role'       then public.normalize_role(fa.assigned_role) = public.normalize_role(p_value)
           when 'person'     then up.id::text = btrim(coalesce(p_value, ''))
           else false
         end
   order by up.id;
$$;

revoke all on function public.lead_followup_recipients(text, text) from public, anon, authenticated;


-- ── 4. the picker's choices ─────────────────────────────────────────────────
create or replace function public.lead_followup_targets()
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_people jsonb;
begin
  if not public.can_access_pipeline() then
    raise exception 'Only pipeline staff can route lead follow-ups.' using errcode = '42501';
  end if;

  select coalesce(jsonb_agg(jsonb_build_object('id', x.id, 'name', x.full_name, 'role', x.role)
                            order by x.full_name), '[]'::jsonb)
    into v_people
    from (
      select distinct on (up.id) up.id,
             coalesce(nullif(btrim(btrim(coalesce(up.first_name, '')) || ' ' || btrim(coalesce(up.last_name, ''))), ''),
                      'Unnamed user') as full_name,
             public.normalize_role(fa.assigned_role) as role
        from public.user_profile up
        join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
       where up.is_active and not coalesce(up.exclude_from_task_assignment, false)
       order by up.id
    ) x;

  return jsonb_build_object(
    'departments', (
      select jsonb_agg(jsonb_build_object('value', d.v, 'role', public.lead_followup_department_role(d.v),
                                          'holders', (select count(*) from public.lead_followup_recipients('department', d.v)))
                       order by d.o)
        from (values ('placement', 1), ('resident_services', 2), ('accounting', 3), ('admin', 4)) d(v, o)),
    'roles', (
      select coalesce(jsonb_agg(jsonb_build_object('value', r.role, 'holders', r.n) order by r.role), '[]'::jsonb)
        from (select p->>'role' as role, count(*) as n
                from jsonb_array_elements(v_people) p
               where p->>'role' is not null
               group by 1) r),
    'people', v_people);
end;
$$;

revoke all on function public.lead_followup_targets() from public, anon;
grant execute on function public.lead_followup_targets() to authenticated;


-- ── 5. set (or clear) a lead's follow-up ────────────────────────────────────
create or replace function public.lead_followup_set(
  p_lead_id     uuid,
  p_due_date    date,
  p_note        text    default null,
  p_route_kind  text    default null,
  p_route_value text    default null,
  p_dry_run     boolean default true
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_lead      record;
  v_kind      text := nullif(btrim(coalesce(p_route_kind, '')), '');
  v_value     text := nullif(btrim(coalesce(p_route_value, '')), '');
  v_today     date := (now() at time zone 'America/Los_Angeles')::date;
  v_actor     uuid := public.effective_actor_uuid(auth.uid());
  v_name      text;
  v_initials  text;
  v_note      text := nullif(btrim(coalesce(p_note, '')), '');
  v_cancelled integer := 0;
  v_created   integer := 0;
  v_people    jsonb := '[]'::jsonb;
  r           record;
  v_task      uuid;
begin
  if not public.can_access_pipeline() then
    raise exception 'Only pipeline staff can set lead follow-ups.' using errcode = '42501';
  end if;

  select l.id, l.first_name, l.last_name, l.status into v_lead from public.lead l where l.id = p_lead_id;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'This lead was not found.');
  end if;

  -- The default route is the placement department; store NULL for it.
  if v_kind is null then
    v_kind := 'department'; v_value := 'placement';
  end if;
  if v_kind not in ('department', 'role', 'person') then
    return jsonb_build_object('ok', false, 'error', 'Choose a department, a role or a person.');
  end if;
  if v_value is null then
    return jsonb_build_object('ok', false, 'error', 'Choose who should get this follow-up.');
  end if;
  if v_kind = 'department' and public.lead_followup_department_role(v_value) is null then
    return jsonb_build_object('ok', false, 'error', 'That department is not one follow-ups can go to.');
  end if;
  if v_kind = 'role' then v_value := public.normalize_role(v_value); end if;

  if p_due_date is not null then
    if v_lead.status in ('placed', 'closed_lost') then
      return jsonb_build_object('ok', false, 'error', 'This lead is placed or closed, so it needs no follow-up.');
    end if;
    if p_due_date < v_today then
      return jsonb_build_object('ok', false, 'error', 'The follow-up date cannot be in the past.');
    end if;
    select coalesce(jsonb_agg(jsonb_build_object('id', x.user_id, 'name', x.full_name) order by x.full_name), '[]'::jsonb)
      into v_people from public.lead_followup_recipients(v_kind, v_value) x;
    if jsonb_array_length(v_people) = 0 then
      return jsonb_build_object('ok', false, 'error',
        'Nobody active holds that ' || case when v_kind = 'person' then 'login' else 'role' end ||
        ' right now. Choose someone else.');
    end if;
  end if;

  v_name := btrim(coalesce(v_lead.first_name, '') || ' ' || coalesce(v_lead.last_name, ''));
  v_initials := upper(left(coalesce(v_lead.first_name, ''), 1) || left(coalesce(v_lead.last_name, ''), 1));
  if v_initials = '' then v_initials := '?'; end if;

  if coalesce(p_dry_run, true) then
    select count(*) into v_cancelled from public.task t
     where t.task_type = 'lead_followup' and t.source_entity_id = p_lead_id
       and t.status in ('pending', 'rework', 'submitted');
    return jsonb_build_object('ok', true, 'dry_run', true, 'route_kind', v_kind, 'route_value', v_value,
                              'recipients', v_people, 'would_cancel', v_cancelled,
                              'would_create', case when p_due_date is null then 0 else jsonb_array_length(v_people) end);
  end if;

  perform pg_advisory_xact_lock(hashtext('lead_followup_set:' || p_lead_id::text));

  update public.task t
     set status = 'cancelled', closed_at = now(), last_activity_at = now(),
         review_note = case when p_due_date is null
                            then 'Cancelled: the follow-up date was cleared on the lead.'
                            else 'Replaced by a newer follow-up on the lead.' end
   where t.task_type = 'lead_followup' and t.source_entity_id = p_lead_id
     and t.status in ('pending', 'rework', 'submitted');
  get diagnostics v_cancelled = row_count;

  update public.lead l
     set followup_route_kind  = case when v_kind = 'department' and v_value = 'placement' then null else v_kind end,
         followup_route_value = case when v_kind = 'department' and v_value = 'placement' then null else v_value end
   where l.id = p_lead_id;

  if p_due_date is not null then
    for r in select * from public.lead_followup_recipients(v_kind, v_value) loop
      v_task := null;
      insert into public.task (title, description, acceptance_criteria, due_date, priority, source, task_type,
                               assigned_to, assigned_by, reviewer_id, status, source_entity_type, source_entity_id,
                               department, last_activity_at)
      values ('Lead follow-up (' || v_initials || ')',
              'Follow up with ' || coalesce(nullif(v_name, ''), 'this lead') || ' on ' || to_char(p_due_date, 'Mon DD') || '.' ||
                coalesce(E'\nNote: ' || v_note, '') || E'\nOpen the lead: /leads/' || p_lead_id,
              'Follow up with the lead, log a Working Update on it, then mark this done. '
              'If others got the same follow-up, theirs closes too.',
              p_due_date, 'normal', 'auto', 'lead_followup',
              r.user_id, v_actor, r.user_id, 'pending', 'lead', p_lead_id,
              -- task.department has its own CHECK (resident_services / accounting / office)
              case when v_kind = 'department' and v_value in ('resident_services', 'accounting') then v_value end, now())
      on conflict do nothing
      returning id into v_task;
      if v_task is not null then v_created := v_created + 1; end if;
    end loop;
  end if;

  return jsonb_build_object('ok', true, 'dry_run', false, 'route_kind', v_kind, 'route_value', v_value,
                            'recipients', v_people, 'cancelled', v_cancelled, 'created', v_created);
end;
$$;

revoke all on function public.lead_followup_set(uuid, date, text, text, text, boolean) from public, anon;
grant execute on function public.lead_followup_set(uuid, date, text, text, text, boolean) to authenticated;


-- ── 6. one copy done closes the others ──────────────────────────────────────
create or replace function public.task_close_lead_followup_siblings()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_closer uuid := coalesce(auth.uid(), new.assigned_to);
  v_name   text;
  v_now    timestamptz := now();
  v_note   text;
  v_sib    record;
begin
  if new.source_entity_id is null then return null; end if;

  select nullif(btrim(btrim(coalesce(up.first_name, '')) || ' ' || btrim(coalesce(up.last_name, ''))), '')
    into v_name from public.user_profile up where up.id = v_closer;
  v_note := 'Closed automatically - followed up by ' || coalesce(v_name, 'another assignee') || ' on ' ||
            to_char(v_now at time zone 'America/Los_Angeles', 'Mon FMDD, FMHH12:MI AM') || ' PT';

  for v_sib in
    select t.id, t.status from public.task t
     where t.task_type = 'lead_followup' and t.source_entity_id = new.source_entity_id
       and t.due_date is not distinct from new.due_date
       and t.id <> new.id and t.status in ('pending', 'rework', 'submitted')
     for update
  loop
    update public.task t
       set status = 'approved', reviewed_at = coalesce(t.reviewed_at, v_now),
           closed_at = coalesce(t.closed_at, v_now), last_activity_at = v_now, review_note = v_note
     where t.id = v_sib.id and t.status in ('pending', 'rework', 'submitted');
    if not found then continue; end if;
    insert into public.task_event (task_id, event, from_status, to_status, actor_id, detail)
    values (v_sib.id, 'approved', v_sib.status, 'approved', v_closer, v_note);
  end loop;
  return null;
end;
$$;

revoke all on function public.task_close_lead_followup_siblings() from public, anon, authenticated;

create or replace trigger trg_task_close_lead_followup_siblings
  after update of status on public.task
  for each row
  when (new.task_type = 'lead_followup' and new.status = 'approved' and old.status is distinct from 'approved')
  execute function public.task_close_lead_followup_siblings();


-- ── 7. a placed or closed lead needs no follow-up ───────────────────────────
create or replace function public.lead_cancel_followups_on_close()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  begin
    update public.task t
       set status = 'cancelled', closed_at = now(), last_activity_at = now(),
           review_note = 'Cancelled: the lead was ' ||
                         case when new.status = 'placed' then 'placed.' else 'closed.' end
     where t.task_type = 'lead_followup' and t.source_entity_id = new.id
       and t.status in ('pending', 'rework', 'submitted');
  exception when others then
    raise warning 'lead_cancel_followups_on_close failed: %', sqlerrm;
  end;
  return null;
end;
$$;

revoke all on function public.lead_cancel_followups_on_close() from public, anon, authenticated;

create or replace trigger trg_lead_cancel_followups_on_close
  after update of status on public.lead
  for each row
  when (new.status in ('placed', 'closed_lost') and old.status is distinct from new.status)
  execute function public.lead_cancel_followups_on_close();
