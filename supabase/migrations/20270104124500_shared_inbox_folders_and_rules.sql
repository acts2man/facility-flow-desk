-- Shared folders (with subfolders) inside a team inbox, and rules that file new mail into them.
--
-- Who can read: anyone who can open that team inbox (same rule as the threads:
--   email_thread_visible('team', department_key, ...)). Who can write: the same people,
--   only through the functions below. No client INSERT/UPDATE/DELETE grant.
-- Personal folders (communication_folder / communication_thread_folder) are untouched;
--   bulk_set_thread_folder() and delete_folder() keep their signatures and now also
--   understand a shared folder id, so the existing screens keep working.
-- Deleting a shared folder never deletes mail: its threads go back to the inbox.

set local lock_timeout = '3s';

-- ---------------------------------------------------------------------------
-- Access helper: may the signed-in login open this team inbox?
-- ---------------------------------------------------------------------------
create or replace function public.shared_folder_dept_ok(p_department_key text)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select auth.uid() is not null
     and p_department_key is not null
     and public.can_file_incident_report()
     and public.email_thread_visible('team', p_department_key, null, null, null, null, public.email_my_scope());
$$;
revoke all on function public.shared_folder_dept_ok(text) from public, anon;
grant execute on function public.shared_folder_dept_ok(text) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------
create table public.communication_shared_folder (
  id             uuid primary key default gen_random_uuid(),
  department_key text not null,
  parent_id      uuid references public.communication_shared_folder(id) on delete cascade,
  name           text not null check (char_length(btrim(name)) between 1 and 60),
  created_by     uuid,
  created_at     timestamptz not null default now()
);
create unique index communication_shared_folder_name_uniq
  on public.communication_shared_folder (department_key, coalesce(parent_id, '00000000-0000-0000-0000-000000000000'::uuid), lower(btrim(name)));
create index communication_shared_folder_parent_idx on public.communication_shared_folder (parent_id);

create table public.communication_shared_thread_folder (
  thread_id uuid primary key references public.communication_thread(id) on delete cascade,
  folder_id uuid not null references public.communication_shared_folder(id) on delete cascade,
  filed_by  uuid,
  filed_at  timestamptz not null default now(),
  source    text not null default 'manual' check (source in ('manual', 'rule'))
);
create index communication_shared_thread_folder_folder_idx on public.communication_shared_thread_folder (folder_id);

create table public.communication_folder_rule (
  id          uuid primary key default gen_random_uuid(),
  folder_id   uuid not null references public.communication_shared_folder(id) on delete cascade,
  match_field text not null check (match_field in ('from_domain', 'from_email', 'subject_contains')),
  match_value text not null check (char_length(match_value) between 1 and 120),
  enabled     boolean not null default true,
  created_by  uuid,
  created_at  timestamptz not null default now(),
  unique (folder_id, match_field, match_value)
);

alter table public.communication_shared_folder enable row level security;
alter table public.communication_shared_thread_folder enable row level security;
alter table public.communication_folder_rule enable row level security;

revoke all on public.communication_shared_folder, public.communication_shared_thread_folder, public.communication_folder_rule from public, anon;
revoke insert, update, delete, truncate, references, trigger on
  public.communication_shared_folder, public.communication_shared_thread_folder, public.communication_folder_rule from authenticated;
grant select on public.communication_shared_folder, public.communication_shared_thread_folder, public.communication_folder_rule to authenticated;
grant all on public.communication_shared_folder, public.communication_shared_thread_folder, public.communication_folder_rule to service_role;

create policy shared_folder_select on public.communication_shared_folder
  for select to authenticated using (public.shared_folder_dept_ok(department_key));
create policy shared_thread_folder_select on public.communication_shared_thread_folder
  for select to authenticated using (folder_id in (select id from public.communication_shared_folder));
create policy folder_rule_select on public.communication_folder_rule
  for select to authenticated using (folder_id in (select id from public.communication_shared_folder));

-- ---------------------------------------------------------------------------
-- Rule matching (pure)
-- ---------------------------------------------------------------------------
create or replace function public.shared_rule_matches(p_field text, p_value text, p_from text, p_subject text)
returns boolean
language sql
immutable
set search_path = public, pg_temp
as $$
  select case p_field
    when 'from_domain' then
      coalesce(split_part(lower(substring(coalesce(p_from, '') from '([^<>[:space:]"]+@[^<>[:space:]"]+)')), '@', 2), '') <> ''
      and (split_part(lower(substring(p_from from '([^<>[:space:]"]+@[^<>[:space:]"]+)')), '@', 2) = p_value
        or split_part(lower(substring(p_from from '([^<>[:space:]"]+@[^<>[:space:]"]+)')), '@', 2) like '%.' || p_value)
    when 'from_email' then
      lower(substring(coalesce(p_from, '') from '([^<>[:space:]"]+@[^<>[:space:]"]+)')) = p_value
    when 'subject_contains' then
      position(p_value in lower(coalesce(p_subject, ''))) > 0
    else false
  end;
$$;

create or replace function public.shared_rule_normalize(p_field text, p_value text)
returns text
language plpgsql
immutable
set search_path = public, pg_temp
as $$
declare v text := lower(btrim(coalesce(p_value, '')));
begin
  if p_field = 'from_domain' then
    v := regexp_replace(v, '^@+', '');
    if v !~ '^[a-z0-9][a-z0-9.-]*\.[a-z]{2,}$' then raise exception 'Enter a domain like mastercareplan.com' using errcode = '22023'; end if;
  elsif p_field = 'from_email' then
    if v !~ '^[^@[:space:]<>]+@[^@[:space:]<>]+\.[a-z]{2,}$' then raise exception 'Enter a full email address' using errcode = '22023'; end if;
  elsif p_field = 'subject_contains' then
    if char_length(v) < 2 then raise exception 'Enter at least 2 characters' using errcode = '22023'; end if;
  else
    raise exception 'Unknown rule type' using errcode = '22023';
  end if;
  return v;
end; $$;

-- ---------------------------------------------------------------------------
-- Folders
-- ---------------------------------------------------------------------------
create or replace function public.shared_folder_create(p_department_key text, p_name text, p_parent_id uuid default null)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare n text := btrim(coalesce(p_name, '')); fid uuid; depth int := 0; cur uuid := p_parent_id;
begin
  if not public.shared_folder_dept_ok(p_department_key) then
    raise exception 'You do not have access to this inbox' using errcode = '42501';
  end if;
  if char_length(n) < 1 or char_length(n) > 60 then raise exception 'Folder name must be 1 to 60 characters' using errcode = '22023'; end if;
  if p_parent_id is not null then
    if not exists (select 1 from public.communication_shared_folder where id = p_parent_id and department_key = p_department_key) then
      raise exception 'Parent folder not found in this inbox' using errcode = '22023';
    end if;
    while cur is not null and depth < 10 loop
      depth := depth + 1;
      select parent_id into cur from public.communication_shared_folder where id = cur;
    end loop;
    if depth >= 3 then raise exception 'Folders can be nested up to 3 levels' using errcode = '22023'; end if;
  end if;
  insert into public.communication_shared_folder (department_key, parent_id, name, created_by)
  values (p_department_key, p_parent_id, n, auth.uid())
  on conflict (department_key, coalesce(parent_id, '00000000-0000-0000-0000-000000000000'::uuid), lower(btrim(name)))
  do update set name = public.communication_shared_folder.name
  returning id into fid;
  return fid;
end; $$;

create or replace function public.shared_folder_rename(p_folder_id uuid, p_name text)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare n text := btrim(coalesce(p_name, '')); d text;
begin
  select department_key into d from public.communication_shared_folder where id = p_folder_id;
  if d is null or not public.shared_folder_dept_ok(d) then raise exception 'Folder not found' using errcode = '42501'; end if;
  if char_length(n) < 1 or char_length(n) > 60 then raise exception 'Folder name must be 1 to 60 characters' using errcode = '22023'; end if;
  update public.communication_shared_folder set name = n where id = p_folder_id;
exception when unique_violation then
  raise exception 'A folder with that name already exists here' using errcode = '23505';
end; $$;

-- Mail is never deleted: filings disappear with the folder, so its threads are back in the inbox.
create or replace function public.shared_folder_delete(p_folder_id uuid)
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare d text; n integer;
begin
  select department_key into d from public.communication_shared_folder where id = p_folder_id;
  if d is null or not public.shared_folder_dept_ok(d) then raise exception 'Folder not found' using errcode = '42501'; end if;
  select count(*) into n from public.communication_shared_thread_folder s
   where s.folder_id in (with recursive t as (select id from public.communication_shared_folder where id = p_folder_id
                         union all select c.id from public.communication_shared_folder c join t on c.parent_id = t.id) select id from t);
  delete from public.communication_shared_folder where id = p_folder_id;
  return n;
end; $$;

-- Same signature as before. Personal folders behave exactly as they did; a shared folder id files
-- the threads for everyone who uses that inbox; null puts the threads back in the inbox (both kinds).
create or replace function public.bulk_set_thread_folder(p_ids uuid[], p_folder_id uuid)
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare n integer := 0; m integer; uid uuid := auth.uid(); fdept text;
begin
  if p_folder_id is null then
    delete from communication_thread_folder where user_id = uid and thread_id = any(p_ids);
    get diagnostics n = row_count;
    delete from public.communication_shared_thread_folder s
      using public.communication_shared_folder f
     where s.folder_id = f.id and s.thread_id = any(p_ids) and public.shared_folder_dept_ok(f.department_key);
    get diagnostics m = row_count;
    return n + m;
  end if;

  select department_key into fdept from public.communication_shared_folder where id = p_folder_id;
  if fdept is not null then
    if not public.shared_folder_dept_ok(fdept) then return 0; end if;
    with ok as (
      select t.id from public.communication_thread t
       where t.id = any(p_ids) and t.inbox_type = 'team' and t.department_key = fdept
         and public.email_thread_visible(t.inbox_type, t.department_key, t.source_channel, t.assigned_to, t.notes, t.created_by, public.email_my_scope())
    ), ins as (
      insert into public.communication_shared_thread_folder (thread_id, folder_id, filed_by, source)
      select id, p_folder_id, uid, 'manual' from ok
      on conflict (thread_id) do update set folder_id = excluded.folder_id, filed_by = excluded.filed_by, filed_at = now(), source = 'manual'
      returning thread_id
    ), del as (
      delete from communication_thread_folder where user_id = uid and thread_id in (select thread_id from ins) returning 1
    )
    select count(*) into n from ins;
    return n;
  end if;

  if not exists (select 1 from communication_folder where id = p_folder_id and created_by = uid) then
    return 0;
  end if;
  insert into communication_thread_folder (thread_id, user_id, folder_id)
  select t, uid, p_folder_id from unnest(p_ids) as t
  on conflict (thread_id, user_id) do update set folder_id = excluded.folder_id, created_at = now();
  get diagnostics n = row_count;
  return n;
end; $$;

create or replace function public.delete_folder(p_folder_id uuid)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if exists (select 1 from public.communication_shared_folder where id = p_folder_id) then
    perform public.shared_folder_delete(p_folder_id);
    return;
  end if;
  delete from communication_thread_folder where folder_id = p_folder_id and user_id = auth.uid();
  delete from communication_folder where id = p_folder_id and created_by = auth.uid();
end; $$;

-- ---------------------------------------------------------------------------
-- Rules
-- ---------------------------------------------------------------------------
-- How many threads already in this inbox (not filed, not trash/junk) would this rule catch?
create or replace function public.shared_rule_preview(p_folder_id uuid, p_field text, p_value text)
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare d text; v text; n integer;
begin
  select department_key into d from public.communication_shared_folder where id = p_folder_id;
  if d is null or not public.shared_folder_dept_ok(d) then raise exception 'Folder not found' using errcode = '42501'; end if;
  v := public.shared_rule_normalize(p_field, p_value);
  select count(*) into n from public.communication_thread t
   where t.inbox_type = 'team' and t.department_key = d
     and not coalesce(t.is_deleted, false) and not coalesce(t.is_junk, false)
     and not exists (select 1 from public.communication_shared_thread_folder s where s.thread_id = t.id)
     and (
       case when p_field = 'subject_contains'
         then public.shared_rule_matches(p_field, v, null, t.subject)
         else exists (select 1 from public.communication_message m
                       where m.thread_id = t.id::text and m.direction = 'inbound'
                         and public.shared_rule_matches(p_field, v, m.from_email, null))
       end);
  return n;
end; $$;

create or replace function public.shared_rule_apply(p_rule_id uuid)
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare r public.communication_folder_rule; d text; n integer;
begin
  select * into r from public.communication_folder_rule where id = p_rule_id;
  if r.id is null then raise exception 'Rule not found' using errcode = '42501'; end if;
  select department_key into d from public.communication_shared_folder where id = r.folder_id;
  if d is null or not public.shared_folder_dept_ok(d) then raise exception 'Rule not found' using errcode = '42501'; end if;
  with ins as (
    insert into public.communication_shared_thread_folder (thread_id, folder_id, filed_by, source)
    select t.id, r.folder_id, auth.uid(), 'rule' from public.communication_thread t
     where t.inbox_type = 'team' and t.department_key = d
       and not coalesce(t.is_deleted, false) and not coalesce(t.is_junk, false)
       and (
         case when r.match_field = 'subject_contains'
           then public.shared_rule_matches(r.match_field, r.match_value, null, t.subject)
           else exists (select 1 from public.communication_message m
                         where m.thread_id = t.id::text and m.direction = 'inbound'
                           and public.shared_rule_matches(r.match_field, r.match_value, m.from_email, null))
         end)
    on conflict (thread_id) do nothing
    returning 1)
  select count(*) into n from ins;
  return n;
end; $$;

create or replace function public.shared_rule_create(p_folder_id uuid, p_field text, p_value text, p_apply_existing boolean default false)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare d text; v text; rid uuid; moved integer := 0;
begin
  select department_key into d from public.communication_shared_folder where id = p_folder_id;
  if d is null or not public.shared_folder_dept_ok(d) then raise exception 'Folder not found' using errcode = '42501'; end if;
  v := public.shared_rule_normalize(p_field, p_value);
  insert into public.communication_folder_rule (folder_id, match_field, match_value, created_by)
  values (p_folder_id, p_field, v, auth.uid())
  on conflict (folder_id, match_field, match_value) do update set enabled = true
  returning id into rid;
  if coalesce(p_apply_existing, false) then moved := public.shared_rule_apply(rid); end if;
  return jsonb_build_object('rule_id', rid, 'moved', moved);
end; $$;

create or replace function public.shared_rule_set_enabled(p_rule_id uuid, p_enabled boolean)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare d text;
begin
  select f.department_key into d from public.communication_folder_rule r join public.communication_shared_folder f on f.id = r.folder_id where r.id = p_rule_id;
  if d is null or not public.shared_folder_dept_ok(d) then raise exception 'Rule not found' using errcode = '42501'; end if;
  update public.communication_folder_rule set enabled = coalesce(p_enabled, false) where id = p_rule_id;
end; $$;

create or replace function public.shared_rule_delete(p_rule_id uuid)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare d text;
begin
  select f.department_key into d from public.communication_folder_rule r join public.communication_shared_folder f on f.id = r.folder_id where r.id = p_rule_id;
  if d is null or not public.shared_folder_dept_ok(d) then raise exception 'Rule not found' using errcode = '42501'; end if;
  delete from public.communication_folder_rule where id = p_rule_id;
end; $$;

revoke all on function public.shared_folder_create(text,text,uuid) from public, anon;
grant execute on function public.shared_folder_create(text,text,uuid) to authenticated, service_role;
revoke all on function public.shared_folder_rename(uuid,text) from public, anon;
grant execute on function public.shared_folder_rename(uuid,text) to authenticated, service_role;
revoke all on function public.shared_folder_delete(uuid) from public, anon;
grant execute on function public.shared_folder_delete(uuid) to authenticated, service_role;
revoke all on function public.shared_rule_preview(uuid,text,text) from public, anon;
grant execute on function public.shared_rule_preview(uuid,text,text) to authenticated, service_role;
revoke all on function public.shared_rule_apply(uuid) from public, anon;
grant execute on function public.shared_rule_apply(uuid) to authenticated, service_role;
revoke all on function public.shared_rule_create(uuid,text,text,boolean) from public, anon;
grant execute on function public.shared_rule_create(uuid,text,text,boolean) to authenticated, service_role;
revoke all on function public.shared_rule_set_enabled(uuid,boolean) from public, anon;
grant execute on function public.shared_rule_set_enabled(uuid,boolean) to authenticated, service_role;
revoke all on function public.shared_rule_delete(uuid) from public, anon;
grant execute on function public.shared_rule_delete(uuid) to authenticated, service_role;
revoke all on function public.bulk_set_thread_folder(uuid[],uuid) from public, anon;
grant execute on function public.bulk_set_thread_folder(uuid[],uuid) to authenticated, service_role;
revoke all on function public.delete_folder(uuid) from public, anon;
grant execute on function public.delete_folder(uuid) to authenticated, service_role;
revoke all on function public.shared_rule_matches(text,text,text,text) from public, anon;
grant execute on function public.shared_rule_matches(text,text,text,text) to authenticated, service_role;
revoke all on function public.shared_rule_normalize(text,text) from public, anon;
grant execute on function public.shared_rule_normalize(text,text) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- New mail: a brand-new conversation in a team inbox goes into the first matching folder.
-- Only the FIRST message of a thread, so moving a thread out by hand sticks. A fault here only warns.
-- ---------------------------------------------------------------------------
create or replace function public.communication_message_apply_folder_rules()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare t public.communication_thread; fid uuid;
begin
  begin
    if new.direction is distinct from 'inbound' or new.thread_id !~ '^[0-9a-fA-F-]{36}$' then return new; end if;
    if (select count(*) from public.communication_message where thread_id = new.thread_id) <> 1 then return new; end if;
    select * into t from public.communication_thread where id = new.thread_id::uuid;
    if t.id is null or t.inbox_type is distinct from 'team' or t.department_key is null then return new; end if;
    select r.folder_id into fid
      from public.communication_folder_rule r
      join public.communication_shared_folder f on f.id = r.folder_id
     where r.enabled and f.department_key = t.department_key
       and public.shared_rule_matches(r.match_field, r.match_value, new.from_email, coalesce(new.subject, t.subject))
     order by r.created_at, r.id limit 1;
    if fid is not null then
      insert into public.communication_shared_thread_folder (thread_id, folder_id, source)
      values (t.id, fid, 'rule') on conflict (thread_id) do nothing;
    end if;
  exception when others then
    raise warning 'communication_message_apply_folder_rules: %', sqlerrm;
  end;
  return new;
end; $$;
revoke all on function public.communication_message_apply_folder_rules() from public, anon;

create trigger trg_communication_message_apply_folder_rules
  after insert on public.communication_message
  for each row execute function public.communication_message_apply_folder_rules();
