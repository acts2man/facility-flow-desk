-- Citation and AWOL trainings (owner rules 2026-12-29).
-- Every NEW citation (licensing / ombudsman, any reason) and every NEW AWOL / elopement hold creates one training for the
-- staff on that home's roster (scheduled at the home from 30 days before to 30 days after the trigger date, plus anyone
-- on site at the visit). The home's overseer gets a task to build and launch it: 3 business days from the trigger.
-- Launching picks the delivery (video link, documents, or in person) and the people; the people then have 7 business days
-- from the launch to finish. A person with a CRM login finishes it on their own Trainings page; a person with no login gets
-- an emailed link and signs off by typing their name. No resident name is stored in or sent with any training.
-- Only rows made after this migration exist: nothing is back-filled. Both tables are RLS-on with no client grant;
-- every read and write is a SECURITY DEFINER function.
set local lock_timeout = '3s';

create table if not exists public.training_assignment (
  id             uuid primary key default gen_random_uuid(),
  source_kind    text not null check (source_kind in ('citation', 'awol_hold')),
  source_id      uuid not null,
  facility_id    uuid not null references public.facility(id),
  topic          text not null check (length(btrim(topic)) > 0),
  trigger_date   date not null,
  launch_due     date not null,
  complete_due   date,
  status         text not null default 'needs_launch' check (status in ('needs_launch', 'launched', 'closed', 'cancelled')),
  delivery       text check (delivery in ('video', 'documents', 'in_person')),
  video_url      text check (video_url is null or video_url ~* '^https://'),
  doc_urls       text[] not null default '{}' check (array_position(doc_urls, null) is null),
  instructions   text,
  session_date   date,
  questions      jsonb,
  pass_percent   int not null default 80 check (pass_percent between 50 and 100),
  launched_at    timestamptz,
  launched_by    uuid,
  task_id        uuid,
  created_at     timestamptz not null default now(),
  unique (source_kind, source_id)
);
alter table public.training_assignment enable row level security;
revoke all on table public.training_assignment from public, anon, authenticated;

create table if not exists public.training_assignment_person (
  id             uuid primary key default gen_random_uuid(),
  assignment_id  uuid not null references public.training_assignment(id) on delete cascade,
  staff_id       uuid not null references public.staff(id) on delete cascade,
  user_id        uuid,
  token          text not null unique default replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''),
  emailed_at     timestamptz,
  task_id        uuid,
  completed_at   timestamptz,
  method         text check (method in ('crm', 'email_signoff', 'in_person')),
  signed_name    text,
  token_expires_at timestamptz,
  quiz_attempts  int not null default 0,
  last_quiz_score int,
  last_reminded_at timestamptz,
  unique (assignment_id, staff_id)
);
alter table public.training_assignment_person enable row level security;
revoke all on table public.training_assignment_person from public, anon, authenticated;

create index if not exists training_assignment_person_user_idx on public.training_assignment_person (user_id) where completed_at is null;

-- 1. Make one (internal; no client can call it) ------------------------------------------------------------------------
create or replace function public.training_assignment_make(
  p_kind text, p_source uuid, p_facility uuid, p_topic text, p_title text, p_detail text)
returns uuid
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_today date := (now() at time zone 'America/Los_Angeles')::date;
  v_due   date := public.add_work_days((now() at time zone 'America/Los_Angeles')::date, 3);
  v_who   uuid;
  v_id    uuid;
  v_task  uuid;
  v_home  text;
begin
  if p_facility is null then return null; end if;
  if exists (select 1 from public.training_assignment where source_kind = p_kind and source_id = p_source) then return null; end if;
  v_who := public.facility_visit_task_owner(p_facility, null);
  v_home := coalesce(nullif(btrim(public.facility_visit_home_label(p_facility)), ''), 'the home');
  insert into public.training_assignment (source_kind, source_id, facility_id, topic, trigger_date, launch_due)
  values (p_kind, p_source, p_facility, left(btrim(p_topic), 300), v_today, v_due)
  returning id into v_id;
  if v_who is not null then
    insert into public.task (
      title, description, task_type, source, source_entity_type, source_entity_id, facility_id,
      status, priority, due_date, assigned_to, acceptance_criteria, last_activity_at)
    values (
      left(v_home || ': ' || p_title, 200),
      concat_ws(E'\n', p_detail,
        'Everyone on the home''s roster from 30 days before to 30 days after owes this training.',
        'Open Trainings, pick how it is delivered (a video link, documents, or in person) and who takes it. You have 3 business days to launch it (due ' || to_char(v_due, 'Mon DD, YYYY') || '). They then have 7 business days to finish.'),
      'training_launch', 'manual', 'training_assignment', v_id, p_facility,
      'pending', 'high', v_due, v_who,
      'Launch the training to the team. This task closes when it is launched.', now())
    returning id into v_task;
    update public.training_assignment set task_id = v_task where id = v_id;
    insert into public.task_event (task_id, event, detail)
    values (v_task, 'created', 'Training task created from a ' || case p_kind when 'citation' then 'citation' else 'resident AWOL hold' end);
  end if;
  return v_id;
end;
$$;
revoke all on function public.training_assignment_make(text, uuid, uuid, text, text, text) from public, anon, authenticated;

-- 2. Triggers: a NEW citation, a NEW AWOL hold ---------------------------------------------------------------------------
create or replace function public.training_from_citation() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare v public.facility_licensing_visit; v_topic text;
begin
  begin
    select * into v from public.facility_licensing_visit where id = new.visit_id;
    if found then
      -- never the citation's free text (a typed note can hold a resident's name): only a regulation number, else a plain placeholder
      -- the overseer replaces with a title she confirms at launch
      v_topic := case when btrim(coalesce(new.section_cited, '')) ~ '^[0-9][0-9A-Za-z.()/ -]{0,30}$'
                      then 'Title 22 section ' || btrim(new.section_cited) else 'a licensing citation' end;
      perform public.training_assignment_make('citation', new.id, v.facility_id, v_topic,
        'Train the team on: ' || v_topic,
        case when v.visit_agency = 'ombudsman' then 'Ombudsman' else 'Licensing' end || ' visit on ' || to_char(v.visit_date, 'Mon DD, YYYY')
          || ' cited: ' || v_topic || '. Whatever the citation reason, the team is trained on it. Confirm the training title when you launch.');
    end if;
  exception when others then
    raise warning 'training_from_citation: %', sqlerrm;  -- never stop a citation from saving
  end;
  return new;
end;
$$;
revoke all on function public.training_from_citation() from public, anon, authenticated;
drop trigger if exists trg_training_from_citation on public.facility_licensing_deficiency;
create trigger trg_training_from_citation after insert on public.facility_licensing_deficiency
  for each row execute function public.training_from_citation();

create or replace function public.training_from_awol_hold() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_fac uuid;
begin
  begin
    if new.hold_reason in ('awol_elopement', 'signed_out_self') then
      -- the home she is in NOW: the latest assignment (placement_resident_home returns the first ever, which is wrong after a transfer)
      select rm.facility_id into v_fac from public.assignment a
        join public.bed b on b.id = a.bed_id join public.room rm on rm.id = b.room_id
       where a.resident_id = new.resident_id
       order by (a.end_date is null) desc, a.start_date desc nulls last, a.id limit 1;
      perform public.training_assignment_make('awol_hold', new.id, v_fac,
        'Resident AWOL / elopement: prevention and what to do',
        'Train the team on resident AWOL / elopement',
        'A resident was placed on hold for AWOL / elopement at this home. Even with no citation, the team is trained on it.');
    end if;
  exception when others then
    raise warning 'training_from_awol_hold: %', sqlerrm;
  end;
  return new;
end;
$$;
revoke all on function public.training_from_awol_hold() from public, anon, authenticated;
drop trigger if exists trg_training_from_awol_hold on public.resident_hold_event;
create trigger trg_training_from_awol_hold after insert on public.resident_hold_event
  for each row execute function public.training_from_awol_hold();

-- A removed citation cancels a training nobody has launched yet.
create or replace function public.training_cancel_on_citation_delete() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare a record;
begin
  for a in select id, task_id from public.training_assignment
            where source_kind = 'citation' and source_id = old.id and status = 'needs_launch' loop
    update public.training_assignment set status = 'cancelled' where id = a.id;
    update public.task set status = 'cancelled', closed_at = coalesce(closed_at, now()), last_activity_at = now()
     where id = a.task_id and status in ('pending', 'rework');
  end loop;
  return old;
end;
$$;
revoke all on function public.training_cancel_on_citation_delete() from public, anon, authenticated;
drop trigger if exists trg_training_cancel_on_citation_delete on public.facility_licensing_deficiency;
create trigger trg_training_cancel_on_citation_delete before delete on public.facility_licensing_deficiency
  for each row execute function public.training_cancel_on_citation_delete();

-- 3. Who can open it: the home's visit seats (overseer for her homes, leadership) -------------------------------------------
create or replace function public.training_can_manage(p_facility uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select auth.uid() is not null and p_facility is not null and public.can_use_facility_visits(p_facility);
$$;
revoke all on function public.training_can_manage(uuid) from public, anon;
grant execute on function public.training_can_manage(uuid) to authenticated;

-- The suggested people: scheduled at the home from 30 days before to 30 days after the trigger date, plus anyone on site at
-- the visit. Home directors and team leads never appear (owner rule).
create or replace function public.training_assignment_roster(p_id uuid)
returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare a public.training_assignment;
begin
  select * into a from public.training_assignment where id = p_id;
  if not found or not public.training_can_manage(a.facility_id) then
    raise exception 'Not allowed.' using errcode = '42501';
  end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
             'staff_id', s.id,
             'name', nullif(btrim(concat_ws(' ', s.first_name, s.last_name)), ''),
             'role', s.role,
             'has_login', public.facility_visit_staff_login_any(s.id) is not null,
             'has_email', nullif(btrim(coalesce(s.contact_email, '')), '') is not null)
           order by s.last_name, s.first_name)
      from public.staff s
     where s.status = 'active'
       and lower(coalesce(s.role, '')) !~ '(director|team lead|team_lead|compliance)'
       and (exists (select 1 from public.schedule_assignment sa
                     where sa.staff_id = s.id and sa.facility_id = a.facility_id
                       and sa.service_date between a.trigger_date - 30 and a.trigger_date + 30)
            or (a.source_kind = 'citation' and exists (
                 select 1 from public.facility_licensing_deficiency d
                   join public.facility_visit_onsite_staff o on o.visit_id = d.visit_id
                  where d.id = a.source_id and o.staff_id = s.id)))), '[]'::jsonb);
end;
$$;
revoke all on function public.training_assignment_roster(uuid) from public, anon;
grant execute on function public.training_assignment_roster(uuid) to authenticated;

-- 4. The overseer's list ------------------------------------------------------------------------------------------------------
create or replace function public.training_assignment_list()
returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if auth.uid() is null then raise exception 'Not allowed.' using errcode = '42501'; end if;
  return coalesce((
    select jsonb_agg(x order by (x->>'launch_due')::date) from (
      select jsonb_build_object(
               'id', a.id, 'kind', a.source_kind, 'topic', a.topic, 'status', a.status,
               'home', public.facility_visit_home_label(a.facility_id),
               'trigger_date', a.trigger_date, 'launch_due', a.launch_due, 'complete_due', a.complete_due,
               'delivery', a.delivery, 'video_url', a.video_url, 'doc_urls', a.doc_urls, 'instructions', a.instructions,
               'session_date', a.session_date, 'question_count', coalesce(jsonb_array_length(a.questions), 0),
               'people', coalesce((select jsonb_agg(jsonb_build_object(
                          'id', p.id, 'staff_id', p.staff_id,
                          'name', nullif(btrim(concat_ws(' ', s.first_name, s.last_name)), ''),
                          'has_login', p.user_id is not null, 'emailed', p.emailed_at is not null,
                          'completed_at', p.completed_at, 'method', p.method,
                          'quiz_attempts', p.quiz_attempts, 'last_quiz_score', p.last_quiz_score) order by s.last_name)
                        from public.training_assignment_person p join public.staff s on s.id = p.staff_id
                       where p.assignment_id = a.id), '[]'::jsonb)) as x
        from public.training_assignment a
       where a.status <> 'cancelled' and public.training_can_manage(a.facility_id)
         and (a.status in ('needs_launch', 'launched') or a.launched_at > now() - interval '60 days')) q), '[]'::jsonb);
end;
$$;
revoke all on function public.training_assignment_list() from public, anon;
grant execute on function public.training_assignment_list() to authenticated;

-- Quiz helpers: a quiz is up to 10 questions, each {q, options (2-5 strings), answer (0-based index)}. Staff see the quiz
-- WITHOUT the answers; grading is only ever done here.
create or replace function public.training_questions_ok(q jsonb) returns boolean
language sql immutable set search_path = public, pg_temp as $$
  select q is null or (
    jsonb_typeof(q) = 'array' and jsonb_array_length(q) between 3 and 10
    and not exists (
      select 1 from jsonb_array_elements(q) e
       where jsonb_typeof(e) <> 'object'
          or length(btrim(coalesce(e->>'q', ''))) = 0 or length(e->>'q') > 300
          or coalesce(jsonb_typeof(e->'options'), '') <> 'array'
          or coalesce(jsonb_array_length(e->'options'), 0) not between 2 and 5
          or exists (select 1 from jsonb_array_elements(e->'options') o where jsonb_typeof(o) <> 'string' or length(btrim(o #>> '{}')) = 0 or length(o #>> '{}') > 200)
          or coalesce(jsonb_typeof(e->'answer'), '') <> 'number'
          or coalesce((e->>'answer') !~ '^[0-9]+$', true)
          or (e->>'answer')::int >= jsonb_array_length(e->'options')));
$$;
revoke all on function public.training_questions_ok(jsonb) from public, anon;

create or replace function public.training_questions_public(q jsonb) returns jsonb
language sql immutable set search_path = public, pg_temp as $$
  select case when q is null then null else
    (select jsonb_agg(jsonb_build_object('q', e->>'q', 'options', e->'options') order by n) from jsonb_array_elements(q) with ordinality t(e, n))
  end;
$$;
revoke all on function public.training_questions_public(jsonb) from public, anon;

-- Percent correct (0-100). A missing or short answer list counts the rest as wrong.
create or replace function public.training_grade(q jsonb, p_answers int[]) returns int
language sql immutable set search_path = public, pg_temp as $$
  select case when q is null then 100 else
    (select round(100.0 * count(*) filter (where (e->>'answer')::int = coalesce(p_answers[n::int], -1)) / count(*))::int
       from jsonb_array_elements(q) with ordinality t(e, n))
  end;
$$;
revoke all on function public.training_grade(jsonb, int[]) from public, anon;

-- 5. Launch ---------------------------------------------------------------------------------------------------------------------
create or replace function public.training_assignment_launch(
  p_id uuid, p_delivery text, p_video_url text, p_doc_urls text[], p_instructions text, p_session_date date, p_staff uuid[],
  p_questions jsonb default null, p_topic text default null)
returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  a        public.training_assignment;
  v_today  date := (now() at time zone 'America/Los_Angeles')::date;
  v_due    date;
  s        record;
  v_user   uuid;
  v_task   uuid;
  v_n      int := 0;
  v_mail   int := 0;
begin
  select * into a from public.training_assignment where id = p_id for update;
  if not found or not public.training_can_manage(a.facility_id) then
    raise exception 'Not allowed.' using errcode = '42501';
  end if;
  if a.status <> 'needs_launch' then raise exception 'This training was already launched or cancelled.' using errcode = '22023'; end if;
  if p_delivery is null or p_delivery not in ('video', 'documents', 'in_person') then
    raise exception 'Choose how it is delivered.' using errcode = '22023';
  end if;
  if p_delivery = 'video' and (p_video_url is null or p_video_url !~* '^https://') then
    raise exception 'Paste the video link (it must start with https://).' using errcode = '22023';
  end if;
  if p_delivery = 'documents' and coalesce(array_length(p_doc_urls, 1), 0) = 0 then
    raise exception 'Add at least one document link.' using errcode = '22023';
  end if;
  if p_delivery = 'in_person' and p_session_date is null then
    raise exception 'Enter the date of the in-person training.' using errcode = '22023';
  end if;
  if coalesce(array_length(p_staff, 1), 0) = 0 then raise exception 'Pick at least one person.' using errcode = '22023'; end if;
  if not public.training_questions_ok(p_questions) then
    raise exception 'The test questions are not valid: each needs a question, 2 to 5 answers and the right answer (3 to 10 questions).' using errcode = '22023';
  end if;
  if p_delivery = 'in_person' then p_questions := null; end if;
  if exists (select 1 from unnest(p_doc_urls) u where u is null or u !~* '^https://') then
    raise exception 'Document links must start with https://.' using errcode = '22023';
  end if;

  p_topic := nullif(btrim(coalesce(p_topic, a.topic)), '');
  if p_topic is null or length(p_topic) > 150 then raise exception 'Enter a training title (150 characters or fewer).' using errcode = '22023'; end if;
  -- the title and the notes go to people outside the CRM: refuse one that names a resident of this home
  if exists (
    select 1 from public.assignment x join public.bed b on b.id = x.bed_id join public.room rm on rm.id = b.room_id
      join public.resident r on r.id = x.resident_id
     where rm.facility_id = a.facility_id and x.end_date is null
       and ((length(btrim(coalesce(r.last_name, ''))) >= 3 and (p_topic || ' ' || coalesce(p_instructions, '')) ~* ('\m' || regexp_replace(btrim(r.last_name), '([^[:alnum:] ])', '\\\1', 'g') || '\M'))
         or (length(btrim(coalesce(r.first_name, ''))) >= 3 and (p_topic || ' ' || coalesce(p_instructions, '')) ~* ('\m' || regexp_replace(btrim(r.first_name), '([^[:alnum:] ])', '\\\1', 'g') || '\M')))
  ) then
    raise exception 'The title or notes seem to name a resident. Take resident names out; this goes to staff and emails.' using errcode = '22023';
  end if;

  v_due := public.add_work_days(v_today, 7);
  update public.training_assignment
     set status = 'launched', delivery = p_delivery, topic = p_topic,
         video_url = case when p_delivery = 'video' then p_video_url end,
         doc_urls = case when p_delivery = 'documents' then p_doc_urls else '{}' end,
         instructions = nullif(btrim(coalesce(p_instructions, '')), ''),
         session_date = case when p_delivery = 'in_person' then p_session_date end,
         questions = p_questions,
         complete_due = v_due, launched_at = now(), launched_by = public.effective_actor_uuid(auth.uid())
   where id = p_id;
  if a.task_id is not null then
    update public.task set status = 'approved', closed_at = coalesce(closed_at, now()), last_activity_at = now()
     where id = a.task_id and status in ('pending', 'rework');
    insert into public.task_event (task_id, event, actor_id, detail)
    values (a.task_id, 'completed', auth.uid(), 'Training launched to ' || array_length(p_staff, 1) || ' people');
  end if;

  -- only people the roster rule would suggest for this home (scheduled there in the window, or on site at the visit)
  for s in select st.id, st.first_name from public.staff st
            where st.id = any (p_staff) and st.status = 'active'
              and st.id in (select (r->>'staff_id')::uuid from jsonb_array_elements(public.training_assignment_roster(p_id)) r) loop
    v_user := public.facility_visit_staff_login_any(s.id);
    insert into public.training_assignment_person (assignment_id, staff_id, user_id, token_expires_at)
    values (p_id, s.id, v_user, ((v_due + 14)::timestamp at time zone 'America/Los_Angeles')) on conflict (assignment_id, staff_id) do nothing;
    v_n := v_n + 1;
    if v_user is not null then
      insert into public.task (
        title, description, task_type, source, source_entity_type, source_entity_id, facility_id,
        status, priority, due_date, assigned_to, acceptance_criteria, last_activity_at)
      values ('Complete your training: ' || left(a.topic, 150),
              'Open Trainings, go through it, and sign off. Due ' || to_char(v_due, 'Mon DD, YYYY') || '.',
              'training_complete', 'manual', 'training_assignment', p_id, a.facility_id,
              'pending', 'normal', v_due, v_user, 'Finish the training on your Trainings page.', now())
      returning id into v_task;
      update public.training_assignment_person set task_id = v_task where assignment_id = p_id and staff_id = s.id;
    else
      v_mail := v_mail + 1;
    end if;
  end loop;
  return jsonb_build_object('people', v_n, 'to_email', v_mail, 'complete_due', v_due);
end;
$$;
revoke all on function public.training_assignment_launch(uuid, text, text, text[], text, date, uuid[], jsonb, text) from public, anon;
grant execute on function public.training_assignment_launch(uuid, text, text, text[], text, date, uuid[], jsonb, text) to authenticated;

-- 6. Finishing -----------------------------------------------------------------------------------------------------------------
create or replace function public.training_person_finish(p_person uuid, p_method text, p_name text)
returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare p public.training_assignment_person;
begin
  select * into p from public.training_assignment_person where id = p_person for update;
  if not found or p.completed_at is not null then return; end if;
  update public.training_assignment_person
     set completed_at = now(), method = p_method, signed_name = nullif(btrim(coalesce(p_name, '')), '') where id = p_person;
  if p.task_id is not null then
    update public.task set status = 'approved', closed_at = coalesce(closed_at, now()), last_activity_at = now()
     where id = p.task_id and status in ('pending', 'rework');
  end if;
  if not exists (select 1 from public.training_assignment_person where assignment_id = p.assignment_id and completed_at is null) then
    update public.training_assignment set status = 'closed' where id = p.assignment_id and status = 'launched';
  end if;
end;
$$;
revoke all on function public.training_person_finish(uuid, text, text) from public, anon, authenticated;

-- A person with a login: their own trainings, and signing off one.
create or replace function public.training_my_list()
returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if auth.uid() is null then raise exception 'Not allowed.' using errcode = '42501'; end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
             'person_id', p.id, 'topic', a.topic, 'delivery', a.delivery, 'video_url', a.video_url,
             'doc_urls', a.doc_urls, 'instructions', a.instructions, 'session_date', a.session_date,
             'complete_due', a.complete_due, 'completed_at', p.completed_at,
             'questions', public.training_questions_public(a.questions), 'pass_percent', a.pass_percent,
             'attempts_left', greatest(0, 5 - p.quiz_attempts)) order by a.complete_due)
      from public.training_assignment_person p join public.training_assignment a on a.id = p.assignment_id
     where p.user_id = auth.uid() and a.status in ('launched', 'closed')
       and (p.completed_at is null or p.completed_at > now() - interval '60 days')), '[]'::jsonb);
end;
$$;
revoke all on function public.training_my_list() from public, anon;
grant execute on function public.training_my_list() to authenticated;

-- The one place a person finishes: grades the test (when the overseer made one), counts attempts, then signs. Five wrong
-- attempts lock the person until the overseer resets them. Returns {ok, passed, score, attempts_left}.
create or replace function public.training_submit(p_person uuid, p_method text, p_name text, p_answers int[])
returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  p public.training_assignment_person;
  a public.training_assignment;
  v_score int;
begin
  if nullif(btrim(coalesce(p_name, '')), '') is null then raise exception 'Type your name to sign off.' using errcode = '22023'; end if;
  select * into p from public.training_assignment_person where id = p_person for update;
  if not found then return jsonb_build_object('ok', false, 'code', 'not_found'); end if;
  select * into a from public.training_assignment where id = p.assignment_id;
  if a.status <> 'launched' then return jsonb_build_object('ok', false, 'code', 'closed'); end if;
  if p.completed_at is not null then return jsonb_build_object('ok', false, 'code', 'already'); end if;
  if a.questions is not null then
    if p.quiz_attempts >= 5 then return jsonb_build_object('ok', false, 'code', 'locked', 'attempts_left', 0); end if;
    v_score := public.training_grade(a.questions, p_answers);
    update public.training_assignment_person set quiz_attempts = quiz_attempts + 1, last_quiz_score = v_score where id = p_person;
    if v_score < a.pass_percent then
      return jsonb_build_object('ok', false, 'code', 'failed', 'passed', false,
                                'attempts_left', greatest(0, 4 - p.quiz_attempts));
    end if;
  end if;
  perform public.training_person_finish(p_person, p_method, p_name);
  return jsonb_build_object('ok', true, 'passed', true, 'score', v_score);
end;
$$;
revoke all on function public.training_submit(uuid, text, text, int[]) from public, anon, authenticated;

create or replace function public.training_my_complete(p_person uuid, p_name text, p_answers int[] default null)
returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if not exists (select 1 from public.training_assignment_person where id = p_person and user_id = auth.uid()) then
    raise exception 'Not allowed.' using errcode = '42501';
  end if;
  return public.training_submit(p_person, 'crm', p_name, p_answers);
end;
$$;
revoke all on function public.training_my_complete(uuid, text, int[]) from public, anon;
grant execute on function public.training_my_complete(uuid, text, int[]) to authenticated;

-- The overseer gives a person a fresh start: a new link (the old one stops working), more time, five new test attempts, and
-- the email goes out again. Never touches someone who already finished.
create or replace function public.training_person_reset(p_person uuid)
returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_fac uuid; v_due date;
begin
  select a.facility_id, a.complete_due into v_fac, v_due from public.training_assignment_person p
    join public.training_assignment a on a.id = p.assignment_id
   where p.id = p_person and a.status = 'launched' and p.completed_at is null;
  if v_fac is null or not public.training_can_manage(v_fac) then raise exception 'Not allowed.' using errcode = '42501'; end if;
  update public.training_assignment_person
     set token = replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''),
         token_expires_at = ((greatest(v_due, (now() at time zone 'America/Los_Angeles')::date) + 14)::timestamp at time zone 'America/Los_Angeles'),
         quiz_attempts = 0, emailed_at = null, last_reminded_at = null
   where id = p_person;
end;
$$;
revoke all on function public.training_person_reset(uuid) from public, anon;
grant execute on function public.training_person_reset(uuid) to authenticated;

-- An in-person training the overseer marks for people (the paper sign-in sheet stays with the visit).
create or replace function public.training_mark_in_person(p_person uuid)
returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_fac uuid;
begin
  select a.facility_id into v_fac from public.training_assignment_person p
    join public.training_assignment a on a.id = p.assignment_id
   where p.id = p_person and a.delivery = 'in_person' and a.status = 'launched';
  if v_fac is null or not public.training_can_manage(v_fac) then raise exception 'Not allowed.' using errcode = '42501'; end if;
  perform public.training_person_finish(p_person, 'in_person', null);
end;
$$;
revoke all on function public.training_mark_in_person(uuid) from public, anon;
grant execute on function public.training_mark_in_person(uuid) to authenticated;

-- 7. Email side (service role only: the two edge functions) ------------------------------------------------------------------
-- Who still needs the email: launched, no login, has an address, not emailed yet. The caller is checked by the function that
-- sends (it asks training_can_manage with the user's own token first).
create or replace function public.training_email_pending(p_id uuid)
returns table (person_id uuid, token text, first_name text, email text, topic text, complete_due date, llc_id text)
language sql stable security definer set search_path = public, pg_temp as $$
  select p.id, p.token, s.first_name, s.contact_email, a.topic, a.complete_due, f.llc_id::text
    from public.training_assignment_person p
    join public.training_assignment a on a.id = p.assignment_id
    join public.staff s on s.id = p.staff_id
    join public.facility f on f.id = a.facility_id
   where a.id = p_id and a.status = 'launched' and p.user_id is null and p.completed_at is null
     and p.emailed_at is null and (p.token_expires_at is null or p.token_expires_at > now())
     and nullif(btrim(coalesce(s.contact_email, '')), '') is not null;
$$;
revoke all on function public.training_email_pending(uuid) from public, anon, authenticated;
grant execute on function public.training_email_pending(uuid) to service_role;

create or replace function public.training_email_claim(p_person uuid) returns boolean
language plpgsql security definer set search_path = public, pg_temp as $$
declare v int;
begin
  update public.training_assignment_person set emailed_at = now() where id = p_person and emailed_at is null;
  get diagnostics v = row_count;
  return v = 1;
end;
$$;
revoke all on function public.training_email_claim(uuid) from public, anon, authenticated;
grant execute on function public.training_email_claim(uuid) to service_role;

create or replace function public.training_email_unclaim(p_person uuid) returns void
language sql security definer set search_path = public, pg_temp as $$
  update public.training_assignment_person set emailed_at = null where id = p_person;
$$;
revoke all on function public.training_email_unclaim(uuid) from public, anon, authenticated;
grant execute on function public.training_email_unclaim(uuid) to service_role;

-- Public page side. The link is ONE person's ONE training: it shows the first name, the topic and the way to do it, nothing else
-- (no last name, home, resident, citation or other person). A finished or expired link shows only that it is finished or
-- invalid. Each token is 64 hex characters from two random UUIDs.
create or replace function public.training_by_token(p_token text) returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  select case when p.completed_at is not null then
           jsonb_build_object('first_name', s.first_name, 'topic', a.topic, 'completed_at', p.completed_at)
         else
           jsonb_build_object('first_name', s.first_name, 'topic', a.topic, 'delivery', a.delivery, 'video_url', a.video_url,
             'doc_urls', a.doc_urls, 'instructions', a.instructions, 'session_date', a.session_date,
             'complete_due', a.complete_due, 'completed_at', null,
             'questions', public.training_questions_public(a.questions), 'pass_percent', a.pass_percent,
             'attempts_left', greatest(0, 5 - p.quiz_attempts))
         end
    from public.training_assignment_person p
    join public.training_assignment a on a.id = p.assignment_id
    join public.staff s on s.id = p.staff_id
   where p.token = p_token and p.user_id is null and a.status in ('launched', 'closed')
     and (p.completed_at is not null or p.token_expires_at is null or p.token_expires_at > now());
$$;
revoke all on function public.training_by_token(text) from public, anon, authenticated;
grant execute on function public.training_by_token(text) to service_role;

create or replace function public.training_signoff_by_token(p_token text, p_name text, p_answers int[] default null)
returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_id uuid; v_exp timestamptz;
begin
  select p.id, p.token_expires_at into v_id, v_exp from public.training_assignment_person p
    join public.training_assignment a on a.id = p.assignment_id
   where p.token = p_token and p.user_id is null and a.status = 'launched';
  if v_id is null or (v_exp is not null and v_exp <= now()) then return jsonb_build_object('ok', false, 'code', 'invalid'); end if;
  return public.training_submit(v_id, 'email_signoff', p_name, p_answers);
end;
$$;
revoke all on function public.training_signoff_by_token(text, text, int[]) from public, anon, authenticated;
grant execute on function public.training_signoff_by_token(text, text, int[]) to service_role;

-- 8. Reminders for people without a login (the login people and the overseer get task reminders from their tasks) ---------------
-- Emailed, still not signed, due within 2 days or late, link still valid, not reminded in the last 2 days.
create or replace function public.training_reminders_pending()
returns table (person_id uuid, token text, first_name text, email text, topic text, complete_due date, llc_id text, overdue boolean)
language sql stable security definer set search_path = public, pg_temp as $$
  select p.id, p.token, s.first_name, s.contact_email, a.topic, a.complete_due, f.llc_id::text,
         a.complete_due < (now() at time zone 'America/Los_Angeles')::date
    from public.training_assignment_person p
    join public.training_assignment a on a.id = p.assignment_id
    join public.staff s on s.id = p.staff_id
    join public.facility f on f.id = a.facility_id
   where a.status = 'launched' and p.user_id is null and p.completed_at is null and p.emailed_at is not null
     and a.complete_due <= (now() at time zone 'America/Los_Angeles')::date + 2
     and (p.token_expires_at is null or p.token_expires_at > now())
     and (p.last_reminded_at is null or p.last_reminded_at < now() - interval '2 days')
     and nullif(btrim(coalesce(s.contact_email, '')), '') is not null;
$$;
revoke all on function public.training_reminders_pending() from public, anon, authenticated;
grant execute on function public.training_reminders_pending() to service_role;

create or replace function public.training_reminder_claim(p_person uuid) returns boolean
language plpgsql security definer set search_path = public, pg_temp as $$
declare v int;
begin
  update public.training_assignment_person set last_reminded_at = now() where id = p_person and (last_reminded_at is null or last_reminded_at < now() - interval '2 days');
  get diagnostics v = row_count;
  return v = 1;
end;
$$;
revoke all on function public.training_reminder_claim(uuid) from public, anon, authenticated;
grant execute on function public.training_reminder_claim(uuid) to service_role;

create or replace function public.training_reminder_unclaim(p_person uuid) returns void
language sql security definer set search_path = public, pg_temp as $$
  update public.training_assignment_person set last_reminded_at = null where id = p_person;
$$;
revoke all on function public.training_reminder_unclaim(uuid) from public, anon, authenticated;
grant execute on function public.training_reminder_unclaim(uuid) to service_role;

do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    if exists (select 1 from cron.job where jobname = 'training-reminders-daily') then
      perform cron.unschedule('training-reminders-daily');
    end if;
    perform cron.schedule('training-reminders-daily', '11 16 * * 1-5', $cmd$
  select net.http_post(
    url := 'https://ntkmjjfjlipdqxkykrtw.supabase.co/functions/v1/training-notify',
    headers := jsonb_build_object('Content-Type','application/json','Authorization','Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name='service_role_key')),
    body := jsonb_build_object('action', 'remind',
                               'cron_token', (select decrypted_secret from vault.decrypted_secrets where name='timesheet_cron_token')),
    timeout_milliseconds := 120000);
$cmd$);
  end if;
end
$$;

-- 9. A training task closes only through the training functions (not by the normal Mark done) ---------------------------------
create or replace function public.training_task_guard() returns trigger
language plpgsql set search_path = public, pg_temp as $$
begin
  if current_user = 'authenticated' and new.task_type in ('training_complete', 'training_launch')
     and new.status is distinct from old.status then
    raise exception 'Finish this from the Trainings page.' using errcode = '42501';
  end if;
  return new;
end;
$$;
drop trigger if exists trg_training_task_guard on public.task;
create trigger trg_training_task_guard before update on public.task
  for each row when (old.task_type in ('training_complete', 'training_launch')) execute function public.training_task_guard();
