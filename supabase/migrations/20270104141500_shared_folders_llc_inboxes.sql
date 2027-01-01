-- Shared folders and rules for the per-company (LLC) inboxes.
--
-- The five team inboxes key their shared folders on department_key. An LLC inbox is the
-- department_key 'workforce' plus department_inbox_id (e.g. 'LLC-0002' for time reports,
-- 'LLC-0002:general' for the company's general inbox), so its folders use the scope key
-- 'workforce:<department_inbox_id>'. Nothing is added to the tables: department_key is plain text.
--
-- Who can see / change an LLC inbox's folders: exactly the people who can open that LLC
-- inbox (email_thread_visible('team','workforce',...), i.e. the workforce-inbox roles and
-- supervisors), through the same functions as before. A key for an LLC inbox that has no
-- thread is refused. Only additive: existing folders, rules and filings are untouched, and the
-- five team inboxes behave exactly as before (their scope key is still department_key).
-- Functions below are the 20270104124500 bodies with the thread match widened to the scope key.

set local lock_timeout = '3s';

create or replace function public.shared_folder_scope_of(p_dept text, p_inbox text)
returns text
language sql
immutable
set search_path = public, pg_temp
as $$
  select case when p_dept = 'workforce' and coalesce(p_inbox, '') <> '' then 'workforce:' || p_inbox else p_dept end;
$$;
revoke all on function public.shared_folder_scope_of(text, text) from public, anon;
grant execute on function public.shared_folder_scope_of(text, text) to authenticated, service_role;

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
     and public.email_thread_visible('team', split_part(p_department_key, ':', 1), null, null, null, null, public.email_my_scope())
     and (
       position(':' in p_department_key) = 0
       or (split_part(p_department_key, ':', 1) = 'workforce'
           and exists (select 1 from public.communication_thread t
                        where t.department_key = 'workforce' and t.department_inbox_id = substr(p_department_key, 11)))
     );
$$;
revoke all on function public.shared_folder_dept_ok(text) from public, anon;
grant execute on function public.shared_folder_dept_ok(text) to authenticated, service_role;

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
       where t.id = any(p_ids) and t.inbox_type = 'team' and t.department_key = split_part(fdept, ':', 1) and public.shared_folder_scope_of(t.department_key, t.department_inbox_id) = fdept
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
   where t.inbox_type = 'team' and t.department_key = split_part(d, ':', 1) and public.shared_folder_scope_of(t.department_key, t.department_inbox_id) = d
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
     where t.inbox_type = 'team' and t.department_key = split_part(d, ':', 1) and public.shared_folder_scope_of(t.department_key, t.department_inbox_id) = d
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
     where r.enabled and f.department_key = public.shared_folder_scope_of(t.department_key, t.department_inbox_id)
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
