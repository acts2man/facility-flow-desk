-- Proof of correction (POC) by email to the licensing evaluator, one email conversation per citation.
-- Owner rules 2026-12-29 (meeting notes):
--   * every proof of correction goes by EMAIL, from the CRM, with a preview first and a saved copy on the CRM record;
--   * the visit holds the evaluator's name, phone and EMAIL (lpa_email is new here);
--   * per citation the home uploads its proof: photos for maintenance, documents, and for training a signed statement
--     "I, <name>, have read Title 22 CCR <section> and understand it";
--   * standard body "Hello, please see the attached correction for this home." with the home's name, address and
--     license number;
--   * it is sent from the home's own COMPANY address (llc_sender: the company's general address) with no
--     "Sacramento Senior Care" anywhere in it; the evaluator's replies land in that company's general inbox and show on
--     the citation; the evaluator may ask for changes, so the home can send again (back and forth);
--   * sending completes the citation's correction task; a reply from the evaluator gives the task owner a task.
--
-- Who can read and write: only through the SECURITY DEFINER functions below, each gated by can_use_facility_visits(home)
-- (the licensing seats, and an Administrator Overseer for her own homes). The three new tables are RLS-on with no client
-- grant. The email itself is sent by the existing crm-send-messages edge function from the browser; this file only
-- prepares it (the thread it is saved on, the exact text) and records it once the saved copy exists.
set local lock_timeout = '3s';

-- 1. The evaluator's email on the visit ------------------------------------------------------------------------------
alter table public.facility_licensing_visit add column if not exists lpa_email text;
comment on column public.facility_licensing_visit.lpa_email is
  'Licensing evaluator''s email address (2026-12-29). Proof-of-correction emails go to it. Set by facility_visit_correction_set_inspector().';

-- 2. Tables -----------------------------------------------------------------------------------------------------------
create table if not exists public.facility_visit_correction_email (
  id             uuid primary key default gen_random_uuid(),
  -- set null, never cascade: a citation removed later must not erase the record of what was emailed to the regulator
  deficiency_id  uuid unique references public.facility_licensing_deficiency(id) on delete set null,
  visit_id       uuid references public.facility_licensing_visit(id) on delete set null,
  facility_id    uuid not null references public.facility(id),
  llc_id         text,
  citation_label text not null,
  subject        text not null,
  thread_id      uuid,          -- communication_thread.id (no foreign key: that table is busy; checked in code)
  note           text check (note is null or length(note) <= 2000),
  status         text not null default 'draft' check (status in ('draft', 'sent', 'reply_received')),
  to_email       text,
  from_email     text,
  from_name      text,
  prepared_at    timestamptz,
  prepared_by    uuid,
  sent_count     integer not null default 0,
  first_sent_at  timestamptz,
  last_sent_at   timestamptz,
  last_sent_by   uuid,
  last_resend_id text,
  last_reply_at  timestamptz,
  reply_task_id  uuid,          -- task.id (no foreign key: busy table)
  created_at     timestamptz not null default now(),
  created_by     uuid,
  updated_at     timestamptz not null default now()
);
alter table public.facility_visit_correction_email enable row level security;
revoke all on table public.facility_visit_correction_email from public, anon, authenticated;
create index if not exists facility_visit_correction_email_thread_idx on public.facility_visit_correction_email (thread_id);
create index if not exists facility_visit_correction_email_facility_idx on public.facility_visit_correction_email (facility_id);
comment on table public.facility_visit_correction_email is
  'One proof-of-correction email conversation per citation (2026-12-29). Read and written only by facility_visit_correction_* functions.';

create table if not exists public.facility_visit_correction_file (
  email_id    uuid not null references public.facility_visit_correction_email(id) on delete cascade,
  document_id uuid not null references public.facility_document(id) on delete cascade,
  kind        text not null check (kind in ('photo', 'document', 'statement')),
  added_at    timestamptz not null default now(),
  added_by    uuid,
  primary key (email_id, document_id)
);
alter table public.facility_visit_correction_file enable row level security;
revoke all on table public.facility_visit_correction_file from public, anon, authenticated;
comment on table public.facility_visit_correction_file is
  'The visit documents attached to a citation''s proof-of-correction email (2026-12-29). Removing a link never deletes the document.';

create table if not exists public.facility_visit_correction_statement (
  id             uuid primary key default gen_random_uuid(),
  email_id       uuid not null references public.facility_visit_correction_email(id) on delete cascade,
  document_id    uuid references public.facility_document(id) on delete set null,
  person_name    text not null check (length(btrim(person_name)) between 2 and 120),
  staff_id       uuid references public.staff(id) on delete set null,
  statement_text text not null,
  signed_on      date not null,
  created_at     timestamptz not null default now(),
  created_by     uuid
);
alter table public.facility_visit_correction_statement enable row level security;
revoke all on table public.facility_visit_correction_statement from public, anon, authenticated;
comment on table public.facility_visit_correction_statement is
  'Signed training statements ("I, <name>, have read Title 22 CCR <section> and understand it") on a proof-of-correction email (2026-12-29).';

-- 3. Small helpers (internal: no client can run them) -----------------------------------------------------------------
create or replace function public.facility_visit_correction_has_ssc(p text) returns boolean
language sql immutable set search_path = public, pg_temp as $$
  -- "Sacramento Senior Care" in any spacing / punctuation, and its short forms. "Sacramento Senior Living" is a
  -- different company and is allowed.
  select coalesce(p, '') ~* '(sacramento|sac)[^a-z0-9]*senior[^a-z0-9]*care';
$$;
revoke all on function public.facility_visit_correction_has_ssc(text) from public, anon, authenticated;

create or replace function public.facility_visit_correction_esc(p text) returns text
language sql immutable set search_path = public, pg_temp as $$
  select replace(replace(replace(replace(replace(coalesce(p, ''), '&', '&amp;'), '<', '&lt;'), '>', '&gt;'), '"', '&quot;'), '''', '&#39;');
$$;
revoke all on function public.facility_visit_correction_esc(text) from public, anon, authenticated;

-- The section as typed ("87411(a)", "Title 22 CCR §87411(a)") reduced to the bare section.
create or replace function public.facility_visit_correction_section(p text) returns text
language sql immutable set search_path = public, pg_temp as $$
  select nullif(btrim(regexp_replace(coalesce(p, ''), '^\s*(title\s*22\s*)?(ccr\s*)?(section\s*)?(§\s*)?', '', 'i')), '');
$$;
revoke all on function public.facility_visit_correction_section(text) from public, anon, authenticated;

-- The company the home belongs to sends it: its general address (first general_local_parts entry at the domain of its
-- verified sending address) and its display name. Keep the choice of sender in this one function.
create or replace function public.facility_visit_correction_sender(p_facility uuid)
returns table (llc_id text, sender_email text, sender_name text)
language sql stable security definer set search_path = public, pg_temp as $$
  select s.llc_id,
         lower(btrim(s.general_local_parts[1])) || '@' || lower(btrim(split_part(s.from_address, '@', 2))),
         nullif(btrim(s.display_name), '')
    from public.facility f
    join public.llc_sender s on s.llc_id = f.llc_id
   where f.id = p_facility
     and s.is_active and s.domain_verified
     and coalesce(cardinality(s.general_local_parts), 0) >= 1
     and nullif(btrim(s.general_local_parts[1]), '') is not null
     and position('@' in coalesce(s.from_address, '')) > 1
     and s.from_address !~* 'pending'
   order by s.updated_at desc nulls last
   limit 1;
$$;
revoke all on function public.facility_visit_correction_sender(uuid) from public, anon, authenticated;

-- Everything the email is made of, worked out in one place so the preview is exactly what is sent.
create or replace function public.facility_visit_correction_build(p_deficiency uuid) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  d        public.facility_licensing_deficiency;
  v        public.facility_licensing_visit;
  f        record;
  s        record;
  e        public.facility_visit_correction_email;
  v_home   text;
  v_sect   text;
  v_type   text;
  v_label  text;
  v_subj   text;
  v_files  jsonb;
  v_names  text;
  v_nfiles integer;
  v_lines  text[];
  v_text   text;
  v_html   text;
  v_block  text[] := '{}';
  v_ssc    text[] := '{}';
  v_to     text;
begin
  select * into d from public.facility_licensing_deficiency where id = p_deficiency;
  if not found then return null; end if;
  select * into v from public.facility_licensing_visit where id = d.visit_id;
  select fa.id, fa.name, fa.address, fa.care_home_license_number, fa.llc_id into f from public.facility fa where fa.id = v.facility_id;
  select * into s from public.facility_visit_correction_sender(v.facility_id);
  select * into e from public.facility_visit_correction_email where deficiency_id = p_deficiency;

  v_home := coalesce(nullif(btrim(regexp_replace(coalesce(f.name, ''), '^#\d+\s*', '')), ''), 'the home');
  v_sect := public.facility_visit_correction_section(d.section_cited);
  v_type := case d.deficiency_type when 'type_a' then 'Type A' when 'type_b' then 'Type B'
                                   when 'technical' then 'Technical violation' else 'Citation' end;
  v_label := v_type || case when v_sect is not null then ', section ' || v_sect else '' end
             || case when nullif(btrim(coalesce(d.regulation_title, '')), '') is not null then ' - ' || btrim(d.regulation_title) else '' end;
  -- The subject is fixed the first time the email row is made, so the evaluator's replies keep threading even if the
  -- citation is edited later. The short reference keeps two citations of one visit apart.
  v_subj := coalesce(e.subject,
    left('Proof of correction - ' || v_home
         || case when nullif(btrim(coalesce(f.care_home_license_number, '')), '') is not null
                 then ' - License ' || btrim(f.care_home_license_number) else '' end
         || ' - ' || coalesce(v_sect, nullif(btrim(coalesce(d.regulation_title, '')), ''), v_type)
         || ' (visit ' || to_char(v.visit_date, 'MM/DD/YYYY') || ', ref ' || upper(left(replace(d.id::text, '-', ''), 6)) || ')', 240));
  v_to := nullif(lower(btrim(coalesce(v.lpa_email, ''))), '');

  select coalesce(jsonb_agg(jsonb_build_object(
           'document_id', fd.id, 'file_name', fd.file_name, 'storage_path', fd.storage_path, 'mime_type', fd.mime_type,
           'kind', cf.kind, 'added_at', cf.added_at) order by cf.added_at, fd.file_name), '[]'::jsonb),
         string_agg(fd.file_name, ', ' order by cf.added_at, fd.file_name), count(fd.id)
    into v_files, v_names, v_nfiles
    from public.facility_visit_correction_file cf
    join public.facility_document fd on fd.id = cf.document_id
   where e.id is not null and cf.email_id = e.id;

  v_lines := array[
    'Hello,', '',
    'Please see the attached correction for this home.', '',
    'Home: ' || v_home,
    'Address: ' || coalesce(nullif(btrim(coalesce(f.address, '')), ''), 'not on file'),
    'License number: ' || coalesce(nullif(btrim(coalesce(f.care_home_license_number, '')), ''), 'not on file'),
    '',
    'Citation: ' || v_label,
    'Visit date: ' || to_char(v.visit_date, 'FMMonth FMDD, YYYY')
      || case when d.poc_due_date is not null then E'\nCorrection due: ' || to_char(d.poc_due_date, 'FMMonth FMDD, YYYY') else '' end];
  if nullif(btrim(coalesce(e.note, '')), '') is not null then
    v_lines := v_lines || array['', btrim(e.note)];
  end if;
  v_lines := v_lines || array['',
    'Attached (' || coalesce(v_nfiles, 0) || '): ' || coalesce(v_names, 'nothing yet'), '',
    'Thank you,', coalesce(s.sender_name, '')];
  v_text := array_to_string(v_lines, E'\n');
  v_html := '<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.5;color:#111">'
            || replace(public.facility_visit_correction_esc(v_text), E'\n', '<br>') || '</div>';

  if s.sender_email is null then v_block := array_append(v_block, ('This home''s company has no email address set up to send from.')::text); end if;
  if v_to is null then v_block := array_append(v_block, ('Add the evaluator''s email address first.')::text);
  elsif v_to !~* '^[^@\s<>,;"]+@[^@\s<>,;"]+\.[a-z]{2,}$' then v_block := array_append(v_block, ('The evaluator''s email address does not look right.')::text); end if;
  if coalesce(v_nfiles, 0) = 0 then v_block := array_append(v_block, ('Add at least one photo, document or signed statement as proof.')::text); end if;
  if coalesce(v_nfiles, 0) > 15 then v_block := array_append(v_block, ('Attach 15 files or fewer to one email.')::text); end if;
  if nullif(btrim(coalesce(f.address, '')), '') is null then v_block := array_append(v_block, ('The home has no address on file.')::text); end if;
  if nullif(btrim(coalesce(f.care_home_license_number, '')), '') is null then v_block := array_append(v_block, ('The home has no license number on file.')::text); end if;
  if d.status in ('cleared', 'overturned') then v_block := array_append(v_block, ('This citation is closed (' || d.status || ').')::text); end if;
  if public.facility_visit_correction_has_ssc(v_subj) then v_ssc := array_append(v_ssc, ('the subject')::text); end if;
  if public.facility_visit_correction_has_ssc(v_text) then v_ssc := array_append(v_ssc, ('the message')::text); end if;
  if public.facility_visit_correction_has_ssc(s.sender_name) or public.facility_visit_correction_has_ssc(s.sender_email) then v_ssc := array_append(v_ssc, ('the sender')::text); end if;
  if public.facility_visit_correction_has_ssc(v_names)
     or exists (select 1 from public.facility_visit_correction_file cf join public.facility_document fd on fd.id = cf.document_id
                 where e.id is not null and cf.email_id = e.id and public.facility_visit_correction_has_ssc(fd.storage_path)) then
    v_ssc := array_append(v_ssc, ('a file name')::text);
  end if;
  if cardinality(v_ssc) > 0 then
    v_block := array_append(v_block, (('The email would say Sacramento Senior Care in ' || array_to_string(v_ssc, ', ') || '. Take it out before sending.'))::text);
  end if;

  return jsonb_build_object(
    'deficiency_id', d.id, 'visit_id', v.id, 'facility_id', v.facility_id,
    'email_id', e.id, 'status', coalesce(e.status, 'draft'), 'note', e.note,
    'citation_label', v_label, 'section', v_sect, 'citation_status', d.status,
    'home_name', v_home, 'home_address', nullif(btrim(coalesce(f.address, '')), ''),
    'license_number', nullif(btrim(coalesce(f.care_home_license_number, '')), ''),
    'inspector_name', nullif(btrim(coalesce(v.lpa_name, '')), ''), 'inspector_phone', nullif(btrim(coalesce(v.lpa_phone, '')), ''),
    'to_email', v_to, 'llc_id', s.llc_id, 'from_email', s.sender_email, 'from_name', s.sender_name, 'reply_to', s.sender_email,
    'subject', v_subj, 'body_text', v_text, 'body_html', v_html, 'files', v_files,
    'statement_template', case when v_sect is not null then 'I, {name}, have read Title 22 CCR ' || v_sect || ' and understand it.' end,
    'statements', coalesce((select jsonb_agg(jsonb_build_object('id', st.id, 'person_name', st.person_name, 'signed_on', st.signed_on,
                     'statement_text', st.statement_text, 'document_id', st.document_id) order by st.created_at)
                     from public.facility_visit_correction_statement st where e.id is not null and st.email_id = e.id), '[]'::jsonb),
    'thread_id', e.thread_id, 'sent_count', coalesce(e.sent_count, 0), 'first_sent_at', e.first_sent_at,
    'last_sent_at', e.last_sent_at, 'last_reply_at', e.last_reply_at,
    'blockers', to_jsonb(v_block));
end;
$$;
revoke all on function public.facility_visit_correction_build(uuid) from public, anon, authenticated;

-- The citation's email row, made on first use. Returns its id. Caller must already have passed the gate.
create or replace function public.facility_visit_correction_row(p_deficiency uuid) returns uuid
language plpgsql security definer set search_path = public, pg_temp as $$
declare b jsonb; v_id uuid;
begin
  select id into v_id from public.facility_visit_correction_email where deficiency_id = p_deficiency;
  if v_id is not null then return v_id; end if;
  b := public.facility_visit_correction_build(p_deficiency);
  if b is null then raise exception 'That citation was not found.' using errcode = '22023'; end if;
  insert into public.facility_visit_correction_email (deficiency_id, visit_id, facility_id, llc_id, citation_label, subject, created_by)
  values (p_deficiency, (b ->> 'visit_id')::uuid, (b ->> 'facility_id')::uuid, b ->> 'llc_id', b ->> 'citation_label',
          b ->> 'subject', public.effective_actor_uuid(auth.uid()))
  on conflict (deficiency_id) do nothing
  returning id into v_id;
  if v_id is null then
    select id into v_id from public.facility_visit_correction_email where deficiency_id = p_deficiency;
  end if;
  return v_id;
end;
$$;
revoke all on function public.facility_visit_correction_row(uuid) from public, anon, authenticated;

-- Gate: the citation's home, or 42501.
create or replace function public.facility_visit_correction_gate(p_deficiency uuid) returns uuid
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_fac uuid;
begin
  select v.facility_id into v_fac
    from public.facility_licensing_deficiency d join public.facility_licensing_visit v on v.id = d.visit_id
   where d.id = p_deficiency;
  if auth.uid() is null or v_fac is null or not public.can_use_facility_visits(v_fac) then
    raise exception 'You cannot use this citation.' using errcode = '42501';
  end if;
  return v_fac;
end;
$$;
revoke all on function public.facility_visit_correction_gate(uuid) from public, anon, authenticated;

-- 4. What the screen calls -------------------------------------------------------------------------------------------

-- The preview, the files, the statements and the whole conversation with the evaluator.
create or replace function public.facility_visit_correction_get(p_deficiency uuid) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare b jsonb; v_thread uuid;
begin
  perform public.facility_visit_correction_gate(p_deficiency);
  b := public.facility_visit_correction_build(p_deficiency);
  v_thread := nullif(b ->> 'thread_id', '')::uuid;
  return b || jsonb_build_object('messages', coalesce((
    select jsonb_agg(jsonb_build_object(
             'id', m.id, 'direction', m.direction, 'from_email', m.from_email, 'from_name', m.from_name,
             'to_email', m.to_email, 'subject', m.subject, 'created_at', m.created_at,
             'body_text', left(coalesce(nullif(btrim(m.body_text), ''),
                                        btrim(regexp_replace(regexp_replace(coalesce(m.body_html, ''), '<[^>]+>', ' ', 'g'), '\s+', ' ', 'g'))), 20000),
             'attachments', coalesce((select jsonb_agg(a.filename order by a.created_at)
                                        from public.communication_attachment a where a.message_id = m.id::text), '[]'::jsonb))
           order by m.created_at)
      from public.communication_message m
     where v_thread is not null and m.thread_id = v_thread::text), '[]'::jsonb));
end;
$$;
revoke all on function public.facility_visit_correction_get(uuid) from public, anon;
grant execute on function public.facility_visit_correction_get(uuid) to authenticated;

-- The evaluator's email (and name) on the visit.
create or replace function public.facility_visit_correction_set_inspector(p_visit uuid, p_email text, p_name text default null)
returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_fac uuid; v_email text := nullif(lower(btrim(coalesce(p_email, ''))), '');
begin
  select facility_id into v_fac from public.facility_licensing_visit where id = p_visit;
  if auth.uid() is null or v_fac is null or not public.can_use_facility_visits(v_fac) then
    raise exception 'You cannot change this visit.' using errcode = '42501';
  end if;
  if v_email is not null and (v_email !~* '^[^@\s<>,;"]+@[^@\s<>,;"]+\.[a-z]{2,}$' or length(v_email) > 200) then
    raise exception 'That email address does not look right.' using errcode = '22023';
  end if;
  update public.facility_licensing_visit
     set lpa_email = v_email,
         lpa_name = coalesce(nullif(btrim(coalesce(p_name, '')), ''), lpa_name)
   where id = p_visit;
end;
$$;
revoke all on function public.facility_visit_correction_set_inspector(uuid, text, text) from public, anon;
grant execute on function public.facility_visit_correction_set_inspector(uuid, text, text) to authenticated;

-- An optional line added to the message.
create or replace function public.facility_visit_correction_set_note(p_deficiency uuid, p_note text) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_id uuid; v_note text := nullif(btrim(coalesce(p_note, '')), '');
begin
  perform public.facility_visit_correction_gate(p_deficiency);
  if length(v_note) > 2000 then raise exception 'Keep the note under 2,000 characters.' using errcode = '22023'; end if;
  if public.facility_visit_correction_has_ssc(v_note) then
    raise exception 'The note says Sacramento Senior Care. Take it out.' using errcode = '22023';
  end if;
  v_id := public.facility_visit_correction_row(p_deficiency);
  update public.facility_visit_correction_email set note = v_note, updated_at = now() where id = v_id;
end;
$$;
revoke all on function public.facility_visit_correction_set_note(uuid, text) from public, anon;
grant execute on function public.facility_visit_correction_set_note(uuid, text) to authenticated;

-- A visit document (already uploaded with facility_visit_attach_document) attached to the citation's email.
create or replace function public.facility_visit_correction_add_file(p_deficiency uuid, p_document uuid, p_kind text default 'document')
returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_fac uuid; v_visit uuid; v_id uuid; fd public.facility_document;
begin
  v_fac := public.facility_visit_correction_gate(p_deficiency);
  if p_kind not in ('photo', 'document') then
    raise exception 'Use photo or document. Signed statements are added with their own button.' using errcode = '22023';
  end if;
  select visit_id into v_visit from public.facility_licensing_deficiency where id = p_deficiency;
  select * into fd from public.facility_document where id = p_document;
  if fd.id is null or fd.facility_id is distinct from v_fac or fd.entity_type is distinct from 'licensing_visit'
     or fd.entity_id is distinct from v_visit then
    raise exception 'That file is not one of this visit''s documents.' using errcode = '22023';
  end if;
  if public.facility_visit_correction_has_ssc(fd.file_name) or public.facility_visit_correction_has_ssc(fd.storage_path) then
    raise exception 'That file''s name says Sacramento Senior Care. Rename it and upload it again.' using errcode = '22023';
  end if;
  v_id := public.facility_visit_correction_row(p_deficiency);
  insert into public.facility_visit_correction_file (email_id, document_id, kind, added_by)
  values (v_id, p_document, p_kind, public.effective_actor_uuid(auth.uid()))
  on conflict (email_id, document_id) do nothing;
  update public.facility_visit_correction_email set updated_at = now() where id = v_id;
end;
$$;
revoke all on function public.facility_visit_correction_add_file(uuid, uuid, text) from public, anon;
grant execute on function public.facility_visit_correction_add_file(uuid, uuid, text) to authenticated;

-- Take a file off the email. The document stays on the visit.
create or replace function public.facility_visit_correction_remove_file(p_deficiency uuid, p_document uuid) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_id uuid;
begin
  perform public.facility_visit_correction_gate(p_deficiency);
  select id into v_id from public.facility_visit_correction_email where deficiency_id = p_deficiency;
  if v_id is null then return; end if;
  delete from public.facility_visit_correction_file where email_id = v_id and document_id = p_document;
  delete from public.facility_visit_correction_statement where email_id = v_id and document_id = p_document;
  update public.facility_visit_correction_email set updated_at = now() where id = v_id;
end;
$$;
revoke all on function public.facility_visit_correction_remove_file(uuid, uuid) from public, anon;
grant execute on function public.facility_visit_correction_remove_file(uuid, uuid) to authenticated;

-- A signed training statement. The browser makes the PDF from statement_template, uploads it as a visit document, then
-- calls this; the sentence stored here is the database's own, built from the citation's section.
create or replace function public.facility_visit_correction_add_statement(
  p_deficiency uuid, p_person_name text, p_document uuid, p_signed_on date, p_staff_id uuid default null)
returns uuid
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_fac uuid; v_visit uuid; v_sect text; v_id uuid; v_sid uuid; fd public.facility_document;
  v_name text := nullif(btrim(regexp_replace(coalesce(p_person_name, ''), '\s+', ' ', 'g')), '');
  v_today date := (now() at time zone 'America/Los_Angeles')::date;
begin
  v_fac := public.facility_visit_correction_gate(p_deficiency);
  select d.visit_id, public.facility_visit_correction_section(d.section_cited) into v_visit, v_sect
    from public.facility_licensing_deficiency d where d.id = p_deficiency;
  if v_sect is null then
    raise exception 'Add the section cited to the citation first, so the statement can name it.' using errcode = '22023';
  end if;
  if v_name is null or length(v_name) < 2 or length(v_name) > 120 then
    raise exception 'Type the full name of the person signing.' using errcode = '22023';
  end if;
  if p_signed_on is null or p_signed_on > v_today then
    raise exception 'The signed date cannot be in the future.' using errcode = '22023';
  end if;
  select * into fd from public.facility_document where id = p_document;
  if fd.id is null or fd.facility_id is distinct from v_fac or fd.entity_type is distinct from 'licensing_visit'
     or fd.entity_id is distinct from v_visit then
    raise exception 'Upload the signed statement to this visit first.' using errcode = '22023';
  end if;
  if public.facility_visit_correction_has_ssc(fd.file_name) or public.facility_visit_correction_has_ssc(v_name) then
    raise exception 'The statement would say Sacramento Senior Care. Take it out.' using errcode = '22023';
  end if;
  if p_staff_id is not null and not exists (select 1 from public.staff where id = p_staff_id) then
    raise exception 'That staff member was not found.' using errcode = '22023';
  end if;
  v_id := public.facility_visit_correction_row(p_deficiency);
  insert into public.facility_visit_correction_statement (email_id, document_id, person_name, staff_id, statement_text, signed_on, created_by)
  values (v_id, p_document, v_name, p_staff_id,
          'I, ' || v_name || ', have read Title 22 CCR ' || v_sect || ' and understand it.', p_signed_on,
          public.effective_actor_uuid(auth.uid()))
  returning id into v_sid;
  insert into public.facility_visit_correction_file (email_id, document_id, kind, added_by)
  values (v_id, p_document, 'statement', public.effective_actor_uuid(auth.uid()))
  on conflict (email_id, document_id) do update set kind = 'statement';
  update public.facility_visit_correction_email set updated_at = now() where id = v_id;
  return v_sid;
end;
$$;
revoke all on function public.facility_visit_correction_add_statement(uuid, text, uuid, date, uuid) from public, anon;
grant execute on function public.facility_visit_correction_add_statement(uuid, text, uuid, date, uuid) to authenticated;

-- Get ready to send: refuses while anything blocks, makes (or re-points) the email conversation in the company's general
-- inbox so the evaluator's replies thread onto it, and returns exactly what crm-send-messages must send.
create or replace function public.facility_visit_correction_prepare(p_deficiency uuid) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_id uuid; e public.facility_visit_correction_email; b jsonb; v_thread uuid; v_norm text; v_to text;
  t_id uuid; t_from text; t_del boolean := false;
begin
  perform public.facility_visit_correction_gate(p_deficiency);
  v_id := public.facility_visit_correction_row(p_deficiency);
  select * into e from public.facility_visit_correction_email where id = v_id for update;
  b := public.facility_visit_correction_build(p_deficiency);
  if jsonb_array_length(b -> 'blockers') > 0 then
    raise exception '%', b -> 'blockers' ->> 0 using errcode = '22023';
  end if;
  v_to := b ->> 'to_email';
  v_norm := lower(btrim(regexp_replace(e.subject, '^(\s*(re|fwd|fw)\s*:\s*)+', '', 'i')));
  if e.thread_id is not null then
    select id, from_email, coalesce(is_deleted, false) into t_id, t_from, t_del from public.communication_thread where id = e.thread_id;
  end if;
  if t_id is null or t_del then
    insert into public.communication_thread (
      inbox_type, department_key, department_inbox_id, source_channel, subject, normalized_subject, status,
      facility_id, from_email, contact_email, to_email, last_message_at, last_message_preview, message_count)
    values ('team', 'workforce', (b ->> 'llc_id') || ':general', 'email', e.subject, v_norm, 'open',
            (b ->> 'facility_id'), v_to, v_to, b ->> 'from_email', now(), left(e.subject, 140), 0)
    returning id into v_thread;
  else
    v_thread := e.thread_id;
    -- Replies are matched on the evaluator's address: follow a changed address.
    if t_from is distinct from v_to then
      update public.communication_thread set from_email = v_to, contact_email = v_to where id = v_thread;
    end if;
  end if;
  update public.facility_visit_correction_email
     set thread_id = v_thread, prepared_at = clock_timestamp(), prepared_by = public.effective_actor_uuid(auth.uid()),
         to_email = v_to, from_email = b ->> 'from_email', from_name = b ->> 'from_name', llc_id = b ->> 'llc_id',
         citation_label = b ->> 'citation_label', updated_at = now()
   where id = v_id;
  return jsonb_build_object(
    'email_id', v_id, 'thread_id', v_thread, 'to_email', v_to,
    'from_email', b ->> 'from_email', 'from_name', b ->> 'from_name', 'reply_to', b ->> 'reply_to',
    'subject', e.subject, 'body_text', b ->> 'body_text', 'body_html', b ->> 'body_html',
    'files', (select coalesce(jsonb_agg(jsonb_build_object('storage_path', x ->> 'storage_path', 'file_name', x ->> 'file_name')), '[]'::jsonb)
                from jsonb_array_elements(b -> 'files') x));
end;
$$;
revoke all on function public.facility_visit_correction_prepare(uuid) from public, anon;
grant execute on function public.facility_visit_correction_prepare(uuid) to authenticated;

-- After crm-send-messages answers with the provider id: checks the saved copy is on the conversation, then records the
-- send, marks the citation's proof submitted and completes its correction task (and any open "evaluator replied" task).
create or replace function public.facility_visit_correction_record_sent(p_deficiency uuid, p_resend_id text) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  e public.facility_visit_correction_email; d public.facility_licensing_deficiency; m record; v_stat text;
  v_actor uuid := public.effective_actor_uuid(auth.uid());
  v_today date := (now() at time zone 'America/Los_Angeles')::date;
  v_rid text := nullif(btrim(coalesce(p_resend_id, '')), '');
begin
  perform public.facility_visit_correction_gate(p_deficiency);
  select * into e from public.facility_visit_correction_email where deficiency_id = p_deficiency for update;
  if e.id is null or e.prepared_at is null or e.thread_id is null then
    raise exception 'This email was not prepared in the CRM.' using errcode = '22023';
  end if;
  if v_rid is null then raise exception 'The send did not return an id.' using errcode = '22023'; end if;
  if e.last_resend_id = v_rid then
    return jsonb_build_object('ok', true, 'already_recorded', true, 'sent_count', e.sent_count);
  end if;
  select id, created_at into m from public.communication_message
   where thread_id = e.thread_id::text and direction = 'outbound' and resend_email_id = v_rid
     and created_at >= e.prepared_at - interval '1 minute'
   order by created_at desc limit 1;
  if m.id is null then
    raise exception 'The email''s saved copy was not found on the conversation yet. Try again in a moment.' using errcode = 'P0002';
  end if;

  update public.facility_visit_correction_email
     set status = 'sent', sent_count = sent_count + 1, first_sent_at = coalesce(first_sent_at, now()),
         last_sent_at = now(), last_sent_by = v_actor, last_resend_id = v_rid, updated_at = now()
   where id = e.id;
  update public.facility_licensing_deficiency
     set status = case when status = 'open' then 'poc_submitted' else status end,
         date_poc_submitted = coalesce(date_poc_submitted, v_today)
   where id = p_deficiency
  returning * into d;

  if d.task_id is not null then
    select status into v_stat from public.task where id = d.task_id;
    if v_stat in ('pending', 'rework') then
      update public.task set status = 'approved', closed_at = coalesce(closed_at, now()), snoozed_until = null, last_activity_at = now()
       where id = d.task_id;
      insert into public.task_event (task_id, event, from_status, to_status, actor_id, detail)
      values (d.task_id, 'approved', v_stat, 'approved', auth.uid(), 'Proof of correction emailed to the evaluator');
    end if;
  end if;
  if e.reply_task_id is not null then
    v_stat := null;
    select status into v_stat from public.task where id = e.reply_task_id;
    if v_stat in ('pending', 'rework') then
      update public.task set status = 'approved', closed_at = coalesce(closed_at, now()), snoozed_until = null, last_activity_at = now()
       where id = e.reply_task_id;
      insert into public.task_event (task_id, event, from_status, to_status, actor_id, detail)
      values (e.reply_task_id, 'approved', v_stat, 'approved', auth.uid(), 'Answered: a new proof-of-correction email was sent');
    end if;
  end if;
  return jsonb_build_object('ok', true, 'sent_count', e.sent_count + 1);
end;
$$;
revoke all on function public.facility_visit_correction_record_sent(uuid, text) from public, anon;
grant execute on function public.facility_visit_correction_record_sent(uuid, text) to authenticated;

-- An evaluator's reply on a proof-of-correction conversation: marks it and gives the citation's task owner one open task
-- (a second reply refreshes the same task). The task never holds the reply's text. Called by the trigger on
-- communication_message (next migration); never raises out to the inbound email.
create or replace function public.facility_visit_correction_reply_task(p_thread text, p_at timestamptz default now())
returns uuid
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  e public.facility_visit_correction_email; v_resp uuid; v_owner uuid; v_stat text; v_new uuid; v_label text; v_due date;
  v_today date := (now() at time zone 'America/Los_Angeles')::date;
begin
  if p_thread is null or p_thread !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then return null; end if;
  select * into e from public.facility_visit_correction_email where thread_id = p_thread::uuid order by created_at limit 1 for update;
  if e.id is null then return null; end if;
  update public.facility_visit_correction_email
     set status = 'reply_received', last_reply_at = greatest(coalesce(last_reply_at, p_at), p_at), updated_at = now()
   where id = e.id;
  select responsible_user_id into v_resp from public.facility_licensing_deficiency where id = e.deficiency_id;
  v_owner := public.facility_visit_task_owner(e.facility_id, v_resp);
  if v_owner is null then return null; end if;
  v_label := coalesce(nullif(btrim(public.facility_visit_home_label(e.facility_id)), ''), 'The home');
  if e.reply_task_id is not null then select status into v_stat from public.task where id = e.reply_task_id; end if;
  if v_stat in ('pending', 'rework') then
    update public.task set last_activity_at = now(), reminder_stage = null, last_reminder_at = null where id = e.reply_task_id;
    insert into public.task_event (task_id, event, actor_id, detail)
    values (e.reply_task_id, 'edited', null, 'The evaluator wrote again on ' || to_char(p_at at time zone 'America/Los_Angeles', 'Mon DD, YYYY'));
    return e.reply_task_id;
  end if;
  v_due := public.add_work_days(v_today, 1);
  insert into public.task (
    title, description, task_type, source, source_entity_type, source_entity_id, facility_id,
    status, priority, due_date, assigned_to, acceptance_criteria, last_activity_at)
  values (
    left(v_label || ': The evaluator replied about a proof of correction', 200),
    concat_ws(E'\n',
      'The licensing evaluator answered the proof-of-correction email for this citation:',
      e.citation_label || '.',
      '',
      'Open the home''s Licensing & Ombudsman Visits tab, open the visit, and read the reply under the citation.',
      'If the evaluator asks for changes, add the new proof there and send the email again. Sending again closes this task.'),
    'facility_visit_correction_reply', 'auto', 'facility_visit_correction_email', e.id, e.facility_id,
    'pending', 'high', v_due, v_owner,
    'Read the evaluator''s reply and answer it (usually by sending the corrected proof again). Mark done if no answer is needed.',
    now())
  returning id into v_new;
  insert into public.task_event (task_id, event, actor_id, detail)
  values (v_new, 'created', null, 'The evaluator replied to a proof-of-correction email');
  update public.facility_visit_correction_email set reply_task_id = v_new where id = e.id;
  return v_new;
end;
$$;
revoke all on function public.facility_visit_correction_reply_task(text, timestamptz) from public, anon, authenticated;
