-- Full Assessment flags: "Under 60 - eligibility review needed" and "Stage 3/4 wound - prohibited condition".
-- The form already writes each as a lead_event flag row. This gives each flag one review task for the same
-- people who approve placements (placement_approval_task_recipients(): Home Director(s), else Executive Directors).
-- Writes task rows only. No email, no alert, no billing object. A failure only raises a WARNING.
-- The task closes by itself when the lead is Placed or Closed - Lost, and Mark done also closes it.
set local lock_timeout = '3s';

create unique index if not exists uq_task_lead_flag_review_once
  on public.task (source_entity_id, assigned_to, title) where task_type = 'lead_flag_review';

create or replace function public.lead_flag_review_task_trigger()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_ini text; v_what text; v_title text; v_id uuid; p record;
begin
  begin
    if new.event_type <> 'flag' then return null; end if;
    if new.detail ilike 'Under 60%' then v_what := 'under 60 (eligibility review)';
    elsif new.detail ilike 'Stage 3/4 wound%' then v_what := 'a Stage 3 or 4 wound';
    else return null; end if;
    select coalesce(nullif(upper(left(btrim(coalesce(l.first_name,'')),1) || left(btrim(coalesce(l.last_name,'')),1)),''),'lead')
      into v_ini from public.lead l where l.id = new.lead_id;
    v_title := 'Review lead flag: ' || v_what || ' (' || coalesce(v_ini,'lead') || ')';
    for p in select r.user_id as id from public.placement_approval_task_recipients() r loop
      insert into public.task (title, description, acceptance_criteria, due_date, priority, source, task_type,
                               assigned_to, reviewer_id, status, source_entity_type, source_entity_id, last_activity_at)
      values (v_title,
              'The Full Assessment shows ' || v_what || '. Open the lead and decide if the placement can go ahead. Lead: /leads/' || new.lead_id,
              'Mark done once you have looked at it. Closes by itself if the lead is Placed or Closed - Lost.',
              (now() at time zone 'America/Los_Angeles')::date + 1, 'high', 'auto', 'lead_flag_review',
              p.id, p.id, 'pending', 'lead', new.lead_id, now())
      on conflict do nothing
      returning id into v_id;
      v_id := null;
    end loop;
  exception when others then
    raise warning 'lead_flag_review_task_trigger failed: %', sqlerrm;
  end;
  return null;
end;
$fn$;

revoke all on function public.lead_flag_review_task_trigger() from public, anon, authenticated;

create or replace trigger trg_lead_event_flag_review after insert on public.lead_event
  for each row when (new.event_type = 'flag') execute function public.lead_flag_review_task_trigger();

create or replace function public.lead_flag_review_close_trigger()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
begin
  begin
    update public.task t
       set status = 'approved', closed_at = now(), reviewed_at = now(), last_activity_at = now(),
           review_note = 'Closed automatically: the lead is ' || new.status || '.'
     where t.task_type = 'lead_flag_review' and t.source_entity_id = new.id
       and t.status in ('pending', 'rework', 'submitted');
  exception when others then
    raise warning 'lead_flag_review_close_trigger failed: %', sqlerrm;
  end;
  return null;
end;
$fn$;

revoke all on function public.lead_flag_review_close_trigger() from public, anon, authenticated;

create or replace trigger trg_lead_flag_review_close after update of status on public.lead
  for each row when (new.status in ('placed', 'closed_lost') and old.status is distinct from new.status)
  execute function public.lead_flag_review_close_trigger();
