-- MasterCare Long-Term track: Troy's 2026-12-15 9:38 PM decisions.
--   1. The Navigator must be entered before the Wrap approval can be recorded (may be reversed later).
--   2. "Find the Navigator" follow-up: 10 business days (about 2 weeks) after the Wrap packet is submitted,
--      and 10 business days after each logged attempt, instead of 2. Referral (2) and Navigator check-in (5)
--      are unchanged.
--   3. Marking a placement agent's follow-up task done counts as a logged follow-up, so the next follow-up
--      is scheduled. Before this, Mark done closed the task but left the clock where it was, so no new task
--      was ever made for that step (the key stayed the same) and the follow-ups stopped quietly.
-- The two functions are the live bodies (read 2026-12-16) with only these changes. Grants are kept by
-- create or replace (authenticated may call mc_lt_record_decision; mc_lt_followup_state stays internal).

create or replace function public.mc_lt_record_decision(p_lead_id uuid, p_kind text, p_dry_run boolean default false)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
declare
  v_actor uuid := public.effective_actor_uuid();
  v_t     public.mc_lt_track;
begin
  perform public.mc_lt_assert_access(p_lead_id);

  if p_kind is null or p_kind not in ('referral_accepted', 'wrap_submitted', 'wrap_approved') then
    raise exception 'Kind must be referral_accepted, wrap_submitted or wrap_approved.' using errcode = '22023';
  end if;

  select * into v_t from public.mc_lt_track where lead_id = p_lead_id for update;
  if not found then
    raise exception 'This lead has no MasterCare Long-Term track yet. Start it first.' using errcode = '22023';
  end if;

  if p_kind = 'referral_accepted' then
    if v_t.referral_accepted_at is not null then
      raise exception 'The referral was already recorded as accepted.' using errcode = '23505';
    end if;
    if v_t.referral_sent_at is null then
      raise exception 'Record the referral packet as sent before recording that it was accepted.' using errcode = '22023';
    end if;
  elsif p_kind = 'wrap_submitted' then
    if v_t.wrap_submitted_at is not null then
      raise exception 'The Wrap packet was already recorded as submitted.' using errcode = '23505';
    end if;
    if v_t.stage <> 'wrap_packet' then
      raise exception 'The Wrap packet is submitted at the Submit Wrap Packet stage. This track is at "%".',
        public.mc_lt_stage_label(v_t.stage) using errcode = '22023';
    end if;
  else
    if v_t.wrap_approved_at is not null then
      raise exception 'The Wrap packet was already recorded as approved.' using errcode = '23505';
    end if;
    if v_t.wrap_submitted_at is null then
      raise exception 'Record the Wrap packet as submitted before recording the approval.' using errcode = '22023';
    end if;
    if v_t.navigator_known_at is null then
      raise exception 'Enter the MasterCare Navigator before recording the Wrap approval.' using errcode = '22023';
    end if;
  end if;

  if coalesce(p_dry_run, false) then
    return jsonb_build_object('ok', true, 'dry_run', true, 'kind', p_kind);
  end if;

  update public.mc_lt_track
     set referral_accepted_at = case when p_kind = 'referral_accepted' then now()    else referral_accepted_at end,
         referral_accepted_by = case when p_kind = 'referral_accepted' then v_actor  else referral_accepted_by end,
         wrap_submitted_at    = case when p_kind = 'wrap_submitted'    then now()    else wrap_submitted_at end,
         wrap_submitted_by    = case when p_kind = 'wrap_submitted'    then v_actor  else wrap_submitted_by end,
         wrap_approved_at     = case when p_kind = 'wrap_approved'     then now()    else wrap_approved_at end,
         wrap_approved_by     = case when p_kind = 'wrap_approved'     then v_actor  else wrap_approved_by end
   where id = v_t.id;

  insert into public.mc_lt_track_event (track_id, event_type, notes, actor_user_id, metadata)
  values (v_t.id, p_kind, null, v_actor,
          jsonb_build_object('stage', v_t.stage, 'recorded_on', public.mc_lt_today()));

  return jsonb_build_object('ok', true, 'dry_run', false, 'kind', p_kind) || public.mc_lt_track_json(v_t.id);
end;
$function$;

create or replace function public.mc_lt_followup_state(p_today date default null::date)
returns table(track_id uuid, lead_id uuid, kind text, label text, base_date date, due_date date, followup_key uuid,
              lead_name text, initials text)
language sql
stable security definer
set search_path = public, pg_temp
as $function$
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
                                case k.kind when 'navigator_checkin' then 5
                                            when 'find_navigator'    then 10
                                            else 2 end) as due_date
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
$function$;

-- 3. Mark done on a placement agent's follow-up task (department null; the RSC "chase" copy is
--    department 'resident_services' and is not a contact with MasterCare) logs a follow-up attempt when
--    the task's follow-up is still the current one. The automatic closes made by mc_lt_followup_sync only
--    touch tasks whose follow-up is no longer current, so they never log anything here.
create or replace function public.tg_mc_lt_followup_task_done()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
declare v_track uuid;
begin
  if new.task_type is distinct from 'mc_lt_followup' or new.department is not null
     or new.status not in ('approved', 'completed') or old.status not in ('pending', 'rework', 'submitted') then
    return null;
  end if;
  select s.track_id into v_track from public.mc_lt_followup_state(null) s where s.followup_key = new.source_entity_id;
  if v_track is null then return null; end if;
  begin
    insert into public.mc_lt_track_event (track_id, event_type, notes, actor_user_id, metadata)
    values (v_track, 'followup_attempt',
            'Follow-up task marked done' || coalesce(': ' || nullif(btrim(new.review_note), ''), ' (no notes).'),
            public.effective_actor_uuid(),
            jsonb_build_object('task_id', new.id, 'attempt_on', public.mc_lt_today(), 'via', 'task_done'));
  exception when others then
    raise warning 'mc_lt follow-up task done: could not log the attempt: %', sqlerrm;
  end;
  return null;
end;
$function$;

revoke all on function public.mc_lt_record_decision(uuid, text, boolean) from public, anon;
grant execute on function public.mc_lt_record_decision(uuid, text, boolean) to authenticated, service_role;
revoke all on function public.mc_lt_followup_state(date) from public, anon, authenticated;
grant execute on function public.mc_lt_followup_state(date) to service_role;
revoke all on function public.tg_mc_lt_followup_task_done() from public, anon, authenticated;

drop trigger if exists trg_mc_lt_followup_task_done on public.task;
create trigger trg_mc_lt_followup_task_done
  after update of status on public.task
  for each row
  when (new.task_type = 'mc_lt_followup')
  execute function public.tg_mc_lt_followup_task_done();

notify pgrst, 'reload schema';
