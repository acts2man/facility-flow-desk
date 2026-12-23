-- MAR: upload an updated medication list, the AI reads it, the CRM compares it with the resident's MAR and proposes what to
-- ADD / CHANGE / STOP. A person approves each line; nothing changes on the MAR until they do.
--
-- WHAT IT ADDS
--   1. med_list_import: one row per uploaded list (who, which file, which resident, status). It is also the cost log.
--   2. med_list_import_line: one proposed change per row, with the line of the sheet it came from (source_text), a snapshot of
--      the MAR medication it was compared with, the AI's confidence, and the person's decision.
--   3. Private bucket medication-lists (resident id / uuid . ext).
--   4. med_list_read_start (the signed-in caller, every rule + cost limit in SQL), med_list_read_finish (service_role only, the
--      edge function read-med-list), med_list_line_decide (apply or reject ONE line), med_list_import_close (reject what is left).
--
-- WHAT IT DOES NOT DO
--   * The AI never changes the MAR. The only writer of public.medication here is med_list_line_decide('apply'), called by a person,
--     and it refuses when the MAR changed after the list was read. Nothing is ever deleted: "stop" sets status = 'discontinued'.
--   * A line the AI could not read, or could not match with confidence, is 'unclear': it can be rejected but never applied.
--   * start_date, prescribing_physician and route stay blank unless the sheet states them. No alert, task, email or log text carries
--     a resident name or a medication.
--   * public.medication, medication_log, pharmacy and every billing table are not touched by this file.
--
-- WHO CAN READ / WRITE (CLAUDE.md section 0B)
--   med_list_import / _line: RLS on. SELECT = medication_access_level() = 'edit' (executive_director, app_manager, home_director,
--     compliance_manager, resident_services_coordinator, office_manager, platform admin with no role) OR an Administrator Overseer for
--     a resident of her own homes (overseer_can_access_resident). No client INSERT / UPDATE / DELETE grant: every write is a function.
--   med_list_read_start / med_list_line_decide / med_list_import_close: 'edit' level only (an overseer can read the review list and
--     cannot approve: the overseer's MAR is view-only, phase 1). To let her approve later, change med_list_can_review() only.
--   med_list_read_finish: service_role only.
--   Bucket medication-lists: private; 'edit' level can add and read; no update / delete policy.
-- Cost limits (paid model calls): 20 per login per hour, 15 per resident per day, 200 per day for everyone.

-- ── 1. who may review ─────────────────────────────────────────────────────────────────────────────────────────────
create or replace function public.med_list_can_review() returns boolean
language sql stable security invoker set search_path = public, pg_temp as $$
  select coalesce((select public.medication_access_level()) = 'edit', false)
$$;
revoke all on function public.med_list_can_review() from public, anon;
grant execute on function public.med_list_can_review() to authenticated, service_role;

create or replace function public.med_list_can_see(p_resident uuid) returns boolean
language sql stable security invoker set search_path = public, pg_temp as $$
  select public.med_list_can_review() or coalesce(public.overseer_can_access_resident(p_resident::text), false)
$$;
revoke all on function public.med_list_can_see(uuid) from public, anon;
grant execute on function public.med_list_can_see(uuid) to authenticated, service_role;

-- ── 2. tables ─────────────────────────────────────────────────────────────────────────────────────────────────────
create table if not exists public.med_list_import (
  id             uuid primary key default gen_random_uuid(),
  resident_id    uuid not null references public.resident (id) on delete restrict,
  requested_by   uuid not null,
  requested_at   timestamptz not null default now(),
  file_path      text not null,
  file_name      text check (file_name is null or length(file_name) <= 200),
  list_scope     text not null default 'complete' check (list_scope in ('complete', 'changes_only')),
  status         text not null default 'pending' check (status in ('pending', 'ready', 'failed', 'closed')),
  failure_reason text check (failure_reason is null or length(failure_reason) <= 64),
  doc_summary    text check (doc_summary is null or length(doc_summary) <= 600),
  list_date      date,
  line_count     integer not null default 0,
  finished_at    timestamptz,
  closed_at      timestamptz,
  closed_by      uuid
);
comment on table public.med_list_import is
  'Uploaded medication lists read by AI (read-med-list). Health information: RLS on, select for MAR editors and the overseer of the home, writes only through med_list_* functions.';
create index if not exists med_list_import_resident_idx on public.med_list_import (resident_id, requested_at desc);
create index if not exists med_list_import_user_idx     on public.med_list_import (requested_by, requested_at desc);
create index if not exists med_list_import_time_idx     on public.med_list_import (requested_at desc);

create table if not exists public.med_list_import_line (
  id                    uuid primary key default gen_random_uuid(),
  import_id             uuid not null references public.med_list_import (id) on delete cascade,
  line_no               integer not null,
  action                text not null check (action in ('add', 'change', 'discontinue', 'keep', 'unclear')),
  medication_id         uuid references public.medication (id) on delete set null,
  proposed_name         text check (proposed_name is null or length(proposed_name) <= 200),
  proposed_dosage       text check (proposed_dosage is null or length(proposed_dosage) <= 200),
  proposed_frequency    text check (proposed_frequency is null or length(proposed_frequency) <= 300),
  proposed_route        text check (proposed_route is null or length(proposed_route) <= 60),
  proposed_prescriber   text check (proposed_prescriber is null or length(proposed_prescriber) <= 200),
  current_name          text,
  current_dosage        text,
  current_frequency     text,
  current_route         text,
  current_status        text,
  source_text           text check (source_text is null or length(source_text) <= 600),
  source_page           integer,
  confidence            text not null default 'low' check (confidence in ('high', 'medium', 'low')),
  note                  text check (note is null or length(note) <= 400),
  decision              text not null default 'pending' check (decision in ('pending', 'applied', 'rejected', 'no_change')),
  decided_by            uuid,
  decided_at            timestamptz,
  created_at            timestamptz not null default now(),
  unique (import_id, line_no)
);
create index if not exists med_list_import_line_import_idx on public.med_list_import_line (import_id);

alter table public.med_list_import enable row level security;
alter table public.med_list_import_line enable row level security;
revoke all on table public.med_list_import, public.med_list_import_line from public, anon, authenticated;
grant select on table public.med_list_import, public.med_list_import_line to authenticated;
grant all on table public.med_list_import, public.med_list_import_line to service_role;

drop policy if exists med_list_import_select on public.med_list_import;
create policy med_list_import_select on public.med_list_import for select to authenticated
  using (public.med_list_can_see(resident_id));
drop policy if exists med_list_import_line_select on public.med_list_import_line;
create policy med_list_import_line_select on public.med_list_import_line for select to authenticated
  using (exists (select 1 from public.med_list_import i where i.id = med_list_import_line.import_id and public.med_list_can_see(i.resident_id)));

-- ── 3. private bucket ─────────────────────────────────────────────────────────────────────────────────────────────
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('medication-lists', 'medication-lists', false, 6291456,
        array['image/png', 'image/jpeg', 'image/webp', 'application/pdf'])
on conflict (id) do update
  set public = false, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "medication_lists_select" on storage.objects;
create policy "medication_lists_select" on storage.objects for select to authenticated
  using (bucket_id = 'medication-lists' and public.med_list_can_review());
drop policy if exists "medication_lists_insert" on storage.objects;
create policy "medication_lists_insert" on storage.objects for insert to authenticated
  with check (
    bucket_id = 'medication-lists' and public.med_list_can_review()
    and name ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(png|jpg|jpeg|webp|pdf)$'
  );

-- ── 4. start a read (the signed-in caller) ────────────────────────────────────────────────────────────────────────
create or replace function public.med_list_read_start(p_resident_id uuid, p_file_path text, p_file_name text default null,
                                                      p_scope text default 'complete')
returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_uid  uuid := auth.uid();
  v_path text := nullif(btrim(p_file_path), '');
  v_scope text := coalesce(nullif(btrim(p_scope), ''), 'complete');
  n integer;
  v_id uuid;
begin
  if v_uid is null or not public.med_list_can_review() then
    raise exception 'Only the people who can edit a resident''s MAR can upload a medication list.' using errcode = '42501';
  end if;
  if v_scope not in ('complete', 'changes_only') then
    raise exception 'Say whether this is the complete current list or only changes.' using errcode = '22023';
  end if;
  if not exists (select 1 from public.resident r where r.id = p_resident_id) then
    raise exception 'Resident not found.' using errcode = '22023';
  end if;
  if v_path is null or v_path !~ ('^' || p_resident_id::text || '/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(png|jpg|jpeg|webp|pdf)$') then
    raise exception 'The file is not stored under this resident.' using errcode = '22023';
  end if;
  if not exists (select 1 from storage.objects o
                  where o.bucket_id = 'medication-lists' and o.name = v_path and (o.owner = v_uid or o.owner_id = v_uid::text)) then
    raise exception 'The file was not found. Upload it again.' using errcode = '22023';
  end if;
  if exists (select 1 from public.med_list_import where file_path = v_path) then
    raise exception 'This file was already read.' using errcode = '22023';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('med_list_read_start', 0));
  select count(*) into n from public.med_list_import where requested_by = v_uid and requested_at > now() - interval '1 hour';
  if n >= 20 then return jsonb_build_object('ok', false, 'reason', 'rate_limited'); end if;
  select count(*) into n from public.med_list_import where resident_id = p_resident_id and requested_at > now() - interval '1 day';
  if n >= 15 then return jsonb_build_object('ok', false, 'reason', 'rate_limited'); end if;
  select count(*) into n from public.med_list_import where requested_at > now() - interval '1 day';
  if n >= 200 then return jsonb_build_object('ok', false, 'reason', 'rate_limited'); end if;

  insert into public.med_list_import (resident_id, requested_by, file_path, file_name, list_scope)
  values (p_resident_id, v_uid, v_path, left(p_file_name, 200), v_scope)
  returning id into v_id;
  return jsonb_build_object('ok', true, 'import_id', v_id, 'list_scope', v_scope);
end $$;
revoke all on function public.med_list_read_start(uuid, text, text, text) from public, anon;
grant execute on function public.med_list_read_start(uuid, text, text, text) to authenticated, service_role;

-- ── 5. save the answer (edge function, service_role only) ─────────────────────────────────────────────────────────
-- p_lines is a json array of {action, medication_id, name, dosage, frequency, route, prescriber, source_text, source_page,
-- confidence, note}. The MAR side is NOT trusted from the caller: for change / discontinue / keep the medication must be an ACTIVE
-- medication of THIS resident, and the "current" snapshot is read here from public.medication. Anything that does not hold becomes
-- 'unclear' (never applicable).
create or replace function public.med_list_read_finish(p_import_id uuid, p_ok boolean, p_failure_reason text default null,
                                                       p_summary text default null, p_list_date date default null,
                                                       p_lines jsonb default '[]'::jsonb)
returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_res uuid;
  v_status text;
  l jsonb;
  i integer := 0;
  v_act text; v_mid uuid; v_med public.medication%rowtype; v_conf text; v_note text; v_dec text;
begin
  select resident_id, status into v_res, v_status from public.med_list_import where id = p_import_id for update;
  if v_res is null or v_status <> 'pending' then return jsonb_build_object('ok', false); end if;

  if not p_ok then
    update public.med_list_import set status = 'failed', finished_at = now(),
           failure_reason = left(coalesce(nullif(btrim(p_failure_reason), ''), 'failed'), 64) where id = p_import_id;
    return jsonb_build_object('ok', true);
  end if;

  for l in select * from jsonb_array_elements(case when jsonb_typeof(p_lines) = 'array' then p_lines else '[]'::jsonb end) limit 80 loop
    i := i + 1;
    v_act := coalesce(l ->> 'action', 'unclear');
    if v_act not in ('add', 'change', 'discontinue', 'keep', 'unclear') then v_act := 'unclear'; end if;
    v_conf := case when l ->> 'confidence' in ('high', 'medium', 'low') then l ->> 'confidence' else 'low' end;
    v_note := left(nullif(btrim(l ->> 'note'), ''), 400);
    v_mid := null; v_med := null;
    if v_act in ('change', 'discontinue', 'keep') then
      begin v_mid := (l ->> 'medication_id')::uuid; exception when others then v_mid := null; end;
      select * into v_med from public.medication m
       where m.id = v_mid and m.resident_id = v_res and coalesce(m.status, 'active') = 'active';
      if not found then
        v_act := 'unclear'; v_mid := null; v_med := null;
        v_note := coalesce(v_note, 'Could not match this line to one active medication on the MAR.');
      end if;
    end if;
    -- An add needs a name; a change needs something to change to. Low confidence is never applicable.
    if v_act = 'add' and nullif(btrim(l ->> 'name'), '') is null then v_act := 'unclear'; end if;
    if v_act in ('add', 'change') and v_conf = 'low' then v_act := 'unclear'; end if;
    v_dec := case when v_act = 'keep' then 'no_change' else 'pending' end;

    insert into public.med_list_import_line (import_id, line_no, action, medication_id,
      proposed_name, proposed_dosage, proposed_frequency, proposed_route, proposed_prescriber,
      current_name, current_dosage, current_frequency, current_route, current_status,
      source_text, source_page, confidence, note, decision)
    values (p_import_id, i, v_act, v_mid,
      left(nullif(btrim(l ->> 'name'), ''), 200), left(nullif(btrim(l ->> 'dosage'), ''), 200),
      left(nullif(btrim(l ->> 'frequency'), ''), 300), left(nullif(btrim(l ->> 'route'), ''), 60),
      left(nullif(btrim(l ->> 'prescriber'), ''), 200),
      v_med.medication_name, v_med.dosage, v_med.frequency, v_med.route, v_med.status,
      left(nullif(btrim(l ->> 'source_text'), ''), 600),
      case when (l ->> 'source_page') ~ '^[0-9]{1,3}$' then (l ->> 'source_page')::int end,
      v_conf, v_note, v_dec);
  end loop;

  update public.med_list_import
     set status = 'ready', finished_at = now(), line_count = i,
         doc_summary = left(nullif(btrim(p_summary), ''), 600), list_date = p_list_date
   where id = p_import_id;
  return jsonb_build_object('ok', true, 'line_count', i);
end $$;
revoke all on function public.med_list_read_finish(uuid, boolean, text, text, date, jsonb) from public, anon, authenticated;
grant execute on function public.med_list_read_finish(uuid, boolean, text, text, date, jsonb) to service_role;

-- ── 6. decide ONE line (a person) ─────────────────────────────────────────────────────────────────────────────────
create or replace function public.med_list_line_decide(p_line_id uuid, p_decision text)
returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_uid uuid := auth.uid();
  ln public.med_list_import_line%rowtype;
  imp public.med_list_import%rowtype;
  m public.medication%rowtype;
  v_left integer;
begin
  if v_uid is null or not public.med_list_can_review() then
    raise exception 'Only the people who can edit a resident''s MAR can approve a medication change.' using errcode = '42501';
  end if;
  if p_decision not in ('apply', 'reject') then
    raise exception 'Decision must be apply or reject.' using errcode = '22023';
  end if;
  select * into ln from public.med_list_import_line where id = p_line_id for update;
  if not found then raise exception 'Line not found.' using errcode = '22023'; end if;
  select * into imp from public.med_list_import where id = ln.import_id for update;
  if ln.decision <> 'pending' then
    return jsonb_build_object('ok', false, 'error', 'This line was already decided.');
  end if;

  if p_decision = 'reject' then
    update public.med_list_import_line set decision = 'rejected', decided_by = v_uid, decided_at = now() where id = ln.id;
  else
    if ln.action in ('unclear', 'keep') then
      return jsonb_build_object('ok', false, 'error', 'This line is not clear enough to apply. Reject it, or change the MAR by hand.');
    end if;
    if ln.action = 'add' then
      if exists (select 1 from public.medication x
                  where x.resident_id = imp.resident_id and coalesce(x.status, 'active') = 'active'
                    and lower(regexp_replace(coalesce(x.medication_name, ''), '[^A-Za-z0-9]', '', 'g'))
                      = lower(regexp_replace(coalesce(ln.proposed_name, ''), '[^A-Za-z0-9]', '', 'g'))) then
        return jsonb_build_object('ok', false, 'error', 'This medication is already active on the MAR. Read the list again.');
      end if;
      insert into public.medication (resident_id, medication_name, dosage, frequency, route, prescribing_physician, start_date, status)
      values (imp.resident_id, ln.proposed_name, ln.proposed_dosage, ln.proposed_frequency, ln.proposed_route, ln.proposed_prescriber, null, 'active');
    else
      select * into m from public.medication where id = ln.medication_id and resident_id = imp.resident_id for update;
      if not found
         or m.medication_name is distinct from ln.current_name or m.dosage is distinct from ln.current_dosage
         or m.frequency is distinct from ln.current_frequency or m.route is distinct from ln.current_route
         or m.status is distinct from ln.current_status then
        return jsonb_build_object('ok', false, 'error', 'The MAR changed after this list was read. Upload the list again.');
      end if;
      if ln.action = 'change' then
        update public.medication set
          dosage = coalesce(ln.proposed_dosage, dosage), frequency = coalesce(ln.proposed_frequency, frequency),
          route = coalesce(ln.proposed_route, route), prescribing_physician = coalesce(ln.proposed_prescriber, prescribing_physician),
          updated_at = now()
         where id = m.id;
      else  -- discontinue: never a delete
        update public.medication set status = 'discontinued', updated_at = now() where id = m.id;
      end if;
    end if;
    update public.med_list_import_line set decision = 'applied', decided_by = v_uid, decided_at = now() where id = ln.id;
  end if;

  select count(*) into v_left from public.med_list_import_line where import_id = ln.import_id and decision = 'pending';
  if v_left = 0 then
    update public.med_list_import set status = 'closed', closed_at = now(), closed_by = v_uid where id = ln.import_id and status = 'ready';
  end if;
  return jsonb_build_object('ok', true, 'decision', case when p_decision = 'apply' then 'applied' else 'rejected' end, 'pending_left', v_left);
end $$;
revoke all on function public.med_list_line_decide(uuid, text) from public, anon;
grant execute on function public.med_list_line_decide(uuid, text) to authenticated, service_role;

-- ── 7. close a list: reject every line still waiting ──────────────────────────────────────────────────────────────
create or replace function public.med_list_import_close(p_import_id uuid)
returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_uid uuid := auth.uid(); n integer;
begin
  if v_uid is null or not public.med_list_can_review() then
    raise exception 'Only the people who can edit a resident''s MAR can close a medication list.' using errcode = '42501';
  end if;
  update public.med_list_import_line set decision = 'rejected', decided_by = v_uid, decided_at = now()
   where import_id = p_import_id and decision = 'pending';
  get diagnostics n = row_count;
  update public.med_list_import set status = 'closed', closed_at = now(), closed_by = v_uid
   where id = p_import_id and status in ('ready', 'failed');
  return jsonb_build_object('ok', true, 'rejected', n);
end $$;
revoke all on function public.med_list_import_close(uuid) from public, anon;
grant execute on function public.med_list_import_close(uuid) to authenticated, service_role;

notify pgrst, 'reload schema';
