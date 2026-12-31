-- Licensing visits: repeats match the EXACT violation, and the repeat window lives in one rule row (overseer meeting
-- 2026-12-29, Home Director's rule). No answer, task, money or billing row is touched; nothing is deleted.
--
--   1. One code section covers several violations (87411: working with no fingerprint clearance, fingerprinted but not
--      associated to the home, fingerprinted but not cleared, TB test). A repeat is the same violation, not the same code.
--      New column facility_licensing_deficiency.violation ("Exact violation", short text, written in on the visit form).
--      facility_visit_save stores it and stamps repeat_of_deficiency_id only when both citations carry the same violation
--      (case and spacing ignored). 0 citations were saved on live when this was written (read 2026-12-31), so nothing to backfill.
--   2. The repeat window (6 months, the Home Director's recollection, not checked against the official code) is the
--      overseer_rule row 'citation_repeat_window_months'; change the row, not code. citation_repeat_window_months() reads it
--      (whole months 1-36, else 6). The task text in facility_visit_sync_tasks says the same number.
--   Civil penalty amounts were never typed into the CRM: they come from each notice and are entered per penalty.
--
--   facility_visit_save and facility_visit_sync_tasks are the live bodies (md5(prosrc) 215120c5ed51366a4a196be2a18af58f and
--   03ca4eb5e6090c5d33f84e9c82486dc3, read 2026-12-31) with only the lines named above changed.

set local lock_timeout = '3s';

alter table public.facility_licensing_deficiency add column if not exists violation text;
alter table public.facility_licensing_deficiency drop constraint if exists facility_licensing_deficiency_violation_len;
alter table public.facility_licensing_deficiency
  add constraint facility_licensing_deficiency_violation_len check (violation is null or char_length(violation) <= 300);
comment on column public.facility_licensing_deficiency.violation is
  'The exact violation (for example "TB test missing"), written in on the visit form. Repeats match on it, not on the code section (2026-12-29).';

insert into public.overseer_rule (key, value, note)
values ('citation_repeat_window_months', '6'::jsonb,
        'Licensing citations: how many months back the same exact violation at the same home counts as a repeat (immediate civil penalty). Home Director''s recollection 2026-12-29; check against the official code.')
on conflict (key) do nothing;

create or replace function public.citation_repeat_window_months() returns integer
language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce(
    (select case when jsonb_typeof(r.value) = 'number' and (r.value #>> '{}') ~ '^[0-9]+$'
                      and (r.value #>> '{}')::int between 1 and 36 then (r.value #>> '{}')::int
                 when jsonb_typeof(r.value) = 'string' and (r.value #>> '{}') ~ '^[0-9]+$'
                      and (r.value #>> '{}')::int between 1 and 36 then (r.value #>> '{}')::int end
       from public.overseer_rule r where r.key = 'citation_repeat_window_months'),
    6);
$$;
revoke all on function public.citation_repeat_window_months() from public, anon;
grant execute on function public.citation_repeat_window_months() to authenticated, service_role;

create or replace function public.facility_visit_save(
  p_facility  uuid,
  p_visit_id  uuid,
  p_visit     jsonb,
  p_citations jsonb default '[]'::jsonb,
  p_remove    uuid[] default '{}'
) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_uid     uuid := auth.uid();
  v_visit   public.facility_licensing_visit;
  v_id      uuid;
  v_date    date;
  v_agency  text;
  v_cited   boolean;
  v_locked  boolean;
  c         jsonb;
  v_cid     uuid;
  v_old     public.facility_licensing_deficiency;
  v_resp    uuid;
  v_rstaff  uuid;
  v_rname   text;
  v_dtype   text;
  v_due     date;
  v_title   text;
  v_count   int := 0;
  v_alerts  int;
  v_ttask   public.task;
  v_pen     jsonb;
  v_pimp    boolean;
  v_pamt    numeric;
  v_pdue    date;
  v_prow    public.facility_visit_civil_penalty;
  v_ptxt    text;
  v_pid     uuid;
  v_repeats int := 0;
begin
  if v_uid is null or not public.can_use_facility_visits(p_facility) then
    raise exception 'You do not have access to this home''s visits.' using errcode = '42501';
  end if;
  v_locked := (select public.overseer_lock_applies());

  v_agency := coalesce(nullif(btrim(p_visit ->> 'visit_agency'), ''), 'licensing');
  if v_agency not in ('licensing', 'ombudsman') then
    raise exception 'Choose licensing or ombudsman.' using errcode = '22023';
  end if;
  begin
    v_date := nullif(btrim(p_visit ->> 'visit_date'), '')::date;
  exception when others then
    raise exception 'The visit date is not a valid date.' using errcode = '22023';
  end;
  if v_date is null then raise exception 'Enter the visit date.' using errcode = '22023'; end if;
  if not (p_visit ? 'cited') or jsonb_typeof(p_visit -> 'cited') <> 'boolean' then
    raise exception 'Say whether the home was cited.' using errcode = '22023';
  end if;
  v_cited := (p_visit ->> 'cited')::boolean;
  if jsonb_typeof(coalesce(p_citations, '[]'::jsonb)) <> 'array' then
    raise exception 'Citations must be a list.' using errcode = '22023';
  end if;
  if v_cited and jsonb_array_length(coalesce(p_citations, '[]'::jsonb)) = 0 and p_visit_id is null then
    raise exception 'Add at least one citation, or mark the visit as not cited.' using errcode = '22023';
  end if;
  if not v_cited and jsonb_array_length(coalesce(p_citations, '[]'::jsonb)) > 0 then
    raise exception 'A visit marked not cited cannot have citations.' using errcode = '22023';
  end if;

  if p_visit_id is null then
    insert into public.facility_licensing_visit
      (facility_id, visit_date, visit_type, visit_agency, cited, outcome, notes, lpa_name, internal_status)
    values
      (p_facility, v_date,
       coalesce(nullif(btrim(p_visit ->> 'visit_type'), ''), 'other'),
       v_agency, v_cited,
       case when v_cited then 'deficiencies_cited' else 'no_deficiencies' end,
       nullif(btrim(p_visit ->> 'notes'), ''), nullif(btrim(p_visit ->> 'lpa_name'), ''),
       case when v_cited then 'open' else 'closed' end)
    returning id into v_id;
  else
    select * into v_visit from public.facility_licensing_visit where id = p_visit_id and facility_id = p_facility;
    if not found then raise exception 'That visit was not found at this home.' using errcode = 'P0002'; end if;
    v_id := v_visit.id;
    update public.facility_licensing_visit
       set visit_date = v_date,
           visit_agency = v_agency,
           visit_type = coalesce(nullif(btrim(p_visit ->> 'visit_type'), ''), visit_type),
           cited = v_cited,
           outcome = case when outcome is null or outcome in ('deficiencies_cited', 'no_deficiencies')
                          then case when v_cited then 'deficiencies_cited' else 'no_deficiencies' end
                          else outcome end,
           notes = nullif(btrim(p_visit ->> 'notes'), ''),
           lpa_name = nullif(btrim(p_visit ->> 'lpa_name'), ''),
           updated_at = now()
     where id = v_id;
  end if;

  -- Removing a citation is for the licensing seats; an overseer adds and edits.
  if coalesce(array_length(p_remove, 1), 0) > 0 then
    if v_locked or not public.is_facility_licensing_access() then
      raise exception 'Only a Team Lead, Home Director or executive can remove a citation.' using errcode = '42501';
    end if;
    update public.task set status = 'cancelled', closed_at = coalesce(closed_at, now()), last_activity_at = now()
     where status in ('pending', 'rework')
       and id in (select task_id from public.facility_licensing_deficiency where visit_id = v_id and id = any (p_remove) and task_id is not null);
    delete from public.facility_licensing_deficiency where visit_id = v_id and id = any (p_remove);
  end if;

  for c in select * from jsonb_array_elements(coalesce(p_citations, '[]'::jsonb)) loop
    v_title := nullif(btrim(c ->> 'regulation_title'), '');
    if v_title is null then raise exception 'Choose what the home was cited for.' using errcode = '22023'; end if;
    begin
      v_due := nullif(btrim(c ->> 'poc_due_date'), '')::date;
    exception when others then
      raise exception 'A correction due date is not a valid date.' using errcode = '22023';
    end;
    v_dtype := coalesce(nullif(btrim(c ->> 'deficiency_type'), ''), 'other');
    if v_dtype not in ('type_a', 'type_b', 'technical', 'other') then
      raise exception 'Choose Type A, Type B or Technical violation.' using errcode = '22023';
    end if;
    v_resp := nullif(btrim(c ->> 'responsible_user_id'), '')::uuid;
    v_rstaff := nullif(btrim(c ->> 'responsible_staff_id'), '')::uuid;
    v_rname := null;
    if v_resp is not null then
      v_rstaff := null;
    elsif v_rstaff is not null then
      -- An administrator or overseer picked by staff record. Their login is used when they have one (even one set not
      -- to take tasks: the record names them, and the task goes to whoever can take it).
      v_resp := public.facility_visit_staff_login_any(v_rstaff);
      if v_resp is not null then
        v_rstaff := null;
      else
        select nullif(btrim(concat_ws(' ', s.first_name, s.last_name)), '') into v_rname from public.staff s where s.id = v_rstaff;
      end if;
    end if;
    if c ->> 'status' is not null and (c ->> 'status') not in ('open', 'poc_submitted', 'cleared', 'appealed', 'overturned') then
      raise exception 'Unknown citation status.' using errcode = '22023';
    end if;

    v_cid := nullif(btrim(c ->> 'id'), '')::uuid;
    if v_cid is not null then
      select * into v_old from public.facility_licensing_deficiency where id = v_cid and visit_id = v_id;
      if not found then raise exception 'A citation does not belong to this visit.' using errcode = 'P0002'; end if;
      if v_resp is distinct from v_old.responsible_user_id or v_rstaff is distinct from v_old.responsible_staff_id then
        perform public.facility_visit_check_responsible(v_resp, v_rstaff, p_facility);
      end if;
      -- An overseer cannot move the due date of, or hand off, a task assigned to her (she asks for more time instead).
      if v_locked and v_old.task_id is not null then
        select * into v_ttask from public.task where id = v_old.task_id;
        if v_ttask.assigned_to = v_uid and v_ttask.status in ('pending', 'rework')
           and (v_old.poc_due_date is distinct from v_due or v_old.responsible_user_id is distinct from v_resp) then
          raise exception 'You cannot change the due date or the person on your own task. Use "Ask for more time" on the task.' using errcode = '42501';
        end if;
      end if;
      update public.facility_licensing_deficiency
         set deficiency_type = v_dtype,
             section_cited = nullif(btrim(c ->> 'section_cited'), ''),
             regulation_title = v_title,
             violation = nullif(btrim(c ->> 'violation'), ''),
             deficiency_text = nullif(btrim(c ->> 'deficiency_text'), ''),
             poc_text = nullif(btrim(c ->> 'poc_text'), ''),
             poc_due_date = v_due,
             responsible_user_id = v_resp,
             responsible_staff_id = v_rstaff,
             responsible_name = case when v_rstaff is not null then v_rname
                                     -- A name typed before 2026-12-29 is kept while it is left as it is; no new typed names.
                                     when v_resp is null and nullif(btrim(c ->> 'responsible_name'), '') = v_old.responsible_name
                                       then v_old.responsible_name
                                     else null end,
             status = coalesce(nullif(c ->> 'status', ''), status),
             date_cleared = case when coalesce(nullif(c ->> 'status', ''), status) = 'cleared'
                                 then coalesce(date_cleared, (now() at time zone 'America/Los_Angeles')::date) else date_cleared end,
             updated_at = now()
       where id = v_cid;
    else
      perform public.facility_visit_check_responsible(v_resp, v_rstaff, p_facility);
      insert into public.facility_licensing_deficiency
        (visit_id, deficiency_type, section_cited, regulation_title, violation, deficiency_text, poc_text, poc_due_date,
         responsible_user_id, responsible_staff_id, responsible_name, status)
      values
        (v_id, v_dtype, nullif(btrim(c ->> 'section_cited'), ''), v_title, nullif(btrim(c ->> 'violation'), ''),
         nullif(btrim(c ->> 'deficiency_text'), ''),
         nullif(btrim(c ->> 'poc_text'), ''), v_due, v_resp, v_rstaff, v_rname,
         coalesce(nullif(c ->> 'status', ''), 'open'));
    end if;
    v_count := v_count + 1;
  end loop;

  -- Repeat violations (owner rule 2026-12-29, Home Director 2026-12-29): the same EXACT violation at this home on an
  -- earlier visit inside the repeat window (citation_repeat_window_months(), 6 unless the rule row says otherwise). The code
  -- section and the "cited for" reason do not decide it: TB test then TB test is a repeat, TB test then a missing personnel
  -- record is not, even under the same section. A citation with no violation written in is never a repeat.
  update public.facility_licensing_deficiency d
     set repeat_of_deficiency_id = (
           select d2.id from public.facility_licensing_deficiency d2
             join public.facility_licensing_visit v2 on v2.id = d2.visit_id
            where v2.facility_id = p_facility and d2.visit_id <> v_id
              and d.violation is not null and d2.violation is not null
              and lower(regexp_replace(btrim(d2.violation), '\s+', ' ', 'g')) = lower(regexp_replace(btrim(d.violation), '\s+', ' ', 'g'))
              and v2.visit_date <= v_date
              and v2.visit_date >= (v_date - make_interval(months => public.citation_repeat_window_months()))::date
            order by v2.visit_date desc, d2.created_at desc limit 1)
   where d.visit_id = v_id;
  select count(*) into v_repeats from public.facility_licensing_deficiency where visit_id = v_id and repeat_of_deficiency_id is not null;

  -- A visit carrying a live civil penalty stays a licensing visit (the penalty list reads it).
  if v_agency <> 'licensing' and exists (select 1 from public.facility_visit_civil_penalty cp
                                          where cp.visit_id = v_id and cp.status <> 'cancelled') then
    raise exception 'This visit has a civil penalty, so it stays a licensing visit. Take the penalty off first.' using errcode = '22023';
  end if;

  -- Civil penalty (owner request 2026-12-29). Left alone when the form does not send it.
  if p_visit ? 'civil_penalty' and jsonb_typeof(p_visit -> 'civil_penalty') = 'object' then
    v_pen := p_visit -> 'civil_penalty';
    if jsonb_typeof(v_pen -> 'imposed') is distinct from 'boolean' then
      raise exception 'Say whether a civil penalty was imposed.' using errcode = '22023';
    end if;
    v_pimp := (v_pen ->> 'imposed')::boolean;
    select * into v_prow from public.facility_visit_civil_penalty where visit_id = v_id for update;
    if v_pimp then
      if v_agency <> 'licensing' then
        raise exception 'Only a licensing visit can carry a civil penalty.' using errcode = '22023';
      end if;
      -- Read exactly as entered: digits with at most 2 decimals (no rounding, no exponent, no commas).
      v_ptxt := btrim(coalesce(v_pen ->> 'amount', ''));
      if v_ptxt !~ '^[0-9]{1,6}(\.[0-9]{1,2})?$' then
        raise exception 'Enter the civil penalty amount in dollars and cents, under $1,000,000 (for example 500 or 1250.00).' using errcode = '22023';
      end if;
      v_pamt := v_ptxt::numeric(12,2);
      if v_pamt <= 0 then
        raise exception 'Enter the civil penalty amount.' using errcode = '22023';
      end if;
      begin
        v_pdue := nullif(btrim(v_pen ->> 'due_date'), '')::date;
      exception when others then
        raise exception 'The civil penalty due date is not a valid date.' using errcode = '22023';
      end;
      if v_pdue is null then raise exception 'Enter the civil penalty due date.' using errcode = '22023'; end if;
      if v_prow.id is null then
        begin
          insert into public.facility_visit_civil_penalty (visit_id, facility_id, amount, due_date, notes, created_by)
          values (v_id, p_facility, v_pamt, v_pdue, nullif(btrim(v_pen ->> 'notes'), ''), public.effective_actor_uuid(v_uid))
          returning id into v_pid;
        exception when unique_violation then
          raise exception 'Someone else saved a civil penalty on this visit at the same moment. Reload the visit and try again.' using errcode = '40001';
        end;
      else
        v_pid := v_prow.id;
        if v_prow.status = 'paid' then
          if v_prow.amount is distinct from v_pamt or v_prow.due_date is distinct from v_pdue then
            raise exception 'This civil penalty is already marked paid. Ask accounting to change it.' using errcode = '22023';
          end if;
        elsif v_prow.status = 'ready_to_pay'
              and (v_prow.amount is distinct from v_pamt or v_prow.due_date is distinct from v_pdue)
              and not public.can_pay_civil_penalties() then
          -- Accounting is handling it: only a penalty seat may change the money (and the pay task follows, see sync).
          raise exception 'Accounting is paying this civil penalty. Ask accounting to change the amount or due date.' using errcode = '42501';
        elsif v_prow.status = 'cancelled' and v_prow.invoice_received_at is not null
              and not public.can_pay_civil_penalties() then
          -- Putting back a penalty whose invoice already came in sends it straight to accounting: same rule as changing it.
          raise exception 'This civil penalty already went to accounting once. Ask accounting to put it back.' using errcode = '42501';
        else
          update public.facility_visit_civil_penalty
             set amount = v_pamt, due_date = v_pdue, notes = nullif(btrim(v_pen ->> 'notes'), ''),
                 status = case when status = 'cancelled'
                               then case when invoice_received_at is not null then 'ready_to_pay' else 'awaiting_invoice' end
                               else status end,
                 cancelled_at = null, cancelled_by = null, updated_at = now()
           where id = v_pid;
        end if;
      end if;
      perform public.facility_visit_penalty_sync(v_pid);
    elsif v_prow.id is not null and v_prow.status <> 'cancelled' then
      if v_prow.status = 'paid' then
        raise exception 'This civil penalty is already marked paid, so it cannot be taken off.' using errcode = '22023';
      end if;
      if v_prow.status = 'ready_to_pay' and not public.can_pay_civil_penalties() then
        raise exception 'Accounting is paying this civil penalty. Ask accounting before taking it off.' using errcode = '42501';
      end if;
      if v_locked or not public.is_facility_licensing_access() then
        raise exception 'Only a Team Lead, Home Director or executive can take a civil penalty off a visit.' using errcode = '42501';
      end if;
      update public.facility_visit_civil_penalty
         set status = 'cancelled', cancelled_at = now(), cancelled_by = public.effective_actor_uuid(v_uid), updated_at = now()
       where id = v_prow.id;
      perform public.facility_visit_penalty_sync(v_prow.id);
    end if;
    update public.facility_licensing_visit set civil_penalty_imposed = v_pimp where id = v_id;
  end if;

  perform public.facility_visit_sync_tasks(v_id);
  v_alerts := public.facility_visit_notify_leadership(v_id);

  return jsonb_build_object('ok', true, 'visit_id', v_id, 'citations_saved', v_count, 'leadership_alerts', v_alerts,
                            'repeat_citations', v_repeats, 'civil_penalty_id', v_pid);
end;
$$;

create or replace function public.facility_visit_sync_tasks(p_visit uuid)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v        public.facility_licensing_visit;
  d        record;
  v_home   text;
  v_actor  uuid := public.effective_actor_uuid(auth.uid());
  v_want   boolean;
  v_due    date;
  v_ts     text;
  v_tstat  text;
  v_tdue   date;
  v_new    uuid;
  v_title  text;
  v_desc   text;
  v_who    uuid;
  v_rname  text;
  v_rep    record;
  v_todo   text;
  v_hlabel text;
begin
  select * into v from public.facility_licensing_visit where id = p_visit;
  if not found then return; end if;
  select coalesce(nullif(regexp_replace(coalesce(f.name, ''), '^#\d+\s*', ''), ''), 'the home') into v_home
    from public.facility f where f.id = v.facility_id;
  v_hlabel := nullif(btrim(public.facility_visit_home_label(v.facility_id)), '');

  for d in select * from public.facility_licensing_deficiency where visit_id = p_visit order by created_at loop
    -- The task goes to the responsible person when they take CRM tasks; otherwise (an administrator with no login, a
    -- login set to "don't assign tasks", or nobody named) to the home's overseer, else the Home Director (2026-12-29).
    v_who := public.facility_visit_task_owner(v.facility_id, d.responsible_user_id);
    v_rname := case when d.responsible_user_id is not null then public.facility_visit_user_name(d.responsible_user_id)
                    else d.responsible_name end;
    select d2.id, v2.visit_date into v_rep
      from public.facility_licensing_deficiency d2
      join public.facility_licensing_visit v2 on v2.id = d2.visit_id
     where d2.id = d.repeat_of_deficiency_id;
    v_want := coalesce(v.cited, false)
              and v_who is not null
              and d.poc_due_date is not null
              and d.status not in ('cleared', 'overturned');
    -- Type A citations are due the next business day, so their task is due ON the correction date; others the day before
    -- (owner rule 2026-12-29).
    v_due := case when d.deficiency_type = 'type_a' then d.poc_due_date else d.poc_due_date - 1 end;
    v_tstat := null; v_tdue := null;
    if d.task_id is not null then
      select status, due_date into v_tstat, v_tdue from public.task where id = d.task_id;
    end if;

    -- Owner rule 2026-12-29: the task's header says what needs to be done (the first sentence of the plan of
    -- correction, else "Fix <what was cited>"); opening it says what happened and the whole plan.
    v_todo := nullif(btrim(split_part(regexp_replace(coalesce(d.poc_text, ''), '\s+', ' ', 'g'), '. ', 1)), '');
    if v_todo is not null and right(v_todo, 1) not in ('.', '!', '?') then v_todo := v_todo || '.'; end if;
    v_title := coalesce(v_hlabel, v_home) || ': '
               || case when d.repeat_of_deficiency_id is not null then 'Repeat citation - ' else '' end
               || coalesce(v_todo, 'Fix ' || coalesce(nullif(btrim(d.regulation_title), ''), 'the citation') || '.');
    if length(v_title) > 200 then v_title := left(v_title, 197) || '...'; end if;
    v_desc := concat_ws(E'\n',
      'WHAT HAPPENED',
      case when v.visit_agency = 'ombudsman' then 'Ombudsman visit on ' else 'Licensing visit on ' end
        || to_char(v.visit_date, 'Mon DD, YYYY') || ' at ' || coalesce(v_hlabel, v_home) || '.',
      case d.deficiency_type when 'type_a' then 'Type A citation' when 'type_b' then 'Type B citation'
                             when 'technical' then 'Technical violation' else 'Citation' end
        || case when nullif(btrim(coalesce(d.section_cited, '')), '') is not null then ', section ' || btrim(d.section_cited) else '' end
        || ': ' || coalesce(nullif(btrim(d.regulation_title), ''), 'not named') || '.',
      case when nullif(btrim(coalesce(d.violation, '')), '') is not null then 'Violation: ' || btrim(d.violation) || '.' end,
      case when nullif(btrim(coalesce(d.deficiency_text, '')), '') is not null then 'What the evaluator wrote: ' || btrim(d.deficiency_text) end,
      case when v_rep.id is not null
           then 'Repeat violation: the same violation was cited at this home on ' || to_char(v_rep.visit_date, 'Mon DD, YYYY')
                || '. A repeat within ' || public.citation_repeat_window_months() || ' months brings an immediate civil penalty.' end,
      '',
      'WHAT TO DO',
      coalesce(nullif(btrim(coalesce(d.poc_text, '')), ''), 'No plan of correction was written on the visit. Read the citation and agree the fix with the evaluator.'),
      'Correction due ' || to_char(d.poc_due_date, 'Mon DD, YYYY') || '. '
        || case when d.deficiency_type = 'type_a' then 'This task is due the same day (Type A).'
                else 'This task is due the day before, so there is time to send the proof.' end,
      case when d.responsible_user_id is null and d.responsible_staff_id is null
             then 'Nobody was named responsible, so this task is yours to follow up.'
           when v_who is distinct from d.responsible_user_id
             then 'Responsible: ' || coalesce(v_rname, 'the person named') || '. They do not take CRM tasks, so this task is yours to follow up.'
           else 'Responsible: ' || coalesce(v_rname, 'you') || '.' end,
      'Keep the proof (photos, signed forms, training statements) with the visit on the home''s Licensing & Ombudsman Visits tab, then mark this task done.');

    if v_want then
      if v_tstat in ('pending', 'rework') then
        if v_tdue is distinct from v_due
           or (select assigned_to from public.task where id = d.task_id) is distinct from v_who then
          update public.task
             set due_date = v_due, assigned_to = v_who, assigned_by = coalesce(assigned_by, v_actor),
                 title = v_title, description = v_desc,
                 reminder_stage = null, last_reminder_at = null, escalated_at = null, last_activity_at = now()
           where id = d.task_id;
          insert into public.task_event (task_id, event, actor_id, detail)
          values (d.task_id, 'edited', auth.uid(), 'The citation was updated: due ' || to_char(v_due, 'Mon DD, YYYY'));
        else
          update public.task set title = v_title, description = v_desc where id = d.task_id
            and (title is distinct from v_title or description is distinct from v_desc);
        end if;
      elsif v_tstat is null or (v_tstat in ('approved', 'cancelled') and v_tdue is distinct from v_due) then
        insert into public.task (
          title, description, task_type, source, source_entity_type, source_entity_id, facility_id,
          status, priority, due_date, assigned_to, assigned_by, acceptance_criteria, last_activity_at
        ) values (
          v_title, v_desc, 'facility_visit_correction', 'manual', 'facility_licensing_deficiency', d.id, v.facility_id,
          'pending', 'high', v_due, v_who, v_actor,
          'Carry out the plan of action for this citation and mark the task done when the correction is complete. It closes by itself if the citation is cleared.',
          now()
        ) returning id into v_new;
        update public.facility_licensing_deficiency set task_id = v_new where id = d.id;
        insert into public.task_event (task_id, event, actor_id, detail)
        values (v_new, 'created', auth.uid(), 'Task created from a licensing / ombudsman visit citation, due ' || to_char(v_due, 'Mon DD, YYYY'));
      end if;
    elsif v_tstat in ('pending', 'rework') then
      update public.task
         set status = 'cancelled', closed_at = coalesce(closed_at, now()), snoozed_until = null, last_activity_at = now()
       where id = d.task_id;
      insert into public.task_event (task_id, event, from_status, to_status, actor_id, detail)
      values (d.task_id, 'cancelled', v_tstat, 'cancelled', auth.uid(),
              case when d.status in ('cleared', 'overturned') then 'The citation was cleared'
                   when v_who is null then 'Nobody to give the task to'
                   when d.poc_due_date is null then 'No correction due date'
                   else 'The visit is no longer marked cited' end);
    end if;
  end loop;
end;
$$;

revoke all on function public.facility_visit_save(uuid, uuid, jsonb, jsonb, uuid[]) from public, anon;
revoke all on function public.facility_visit_sync_tasks(uuid) from public, anon;
