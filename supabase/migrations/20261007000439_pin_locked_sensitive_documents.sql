-- PIN-locked sensitive resident documents (first type: ach_cc_form,
-- "ACH / Credit Card Form").
--
-- What this adds, and nothing else:
--   * a PRIVATE storage bucket, resident-sensitive-documents. It is not in the
--     app_buckets_all storage policy and gets no policy of its own, so anon and
--     authenticated can't read, list or write it. Only the service role (the
--     sensitive-doc-access edge function) touches it.
--   * sensitive_doc_pin: one 6-digit PIN per user, bcrypt-hashed. Separate
--     from the SSN PIN on purpose. No grants to anon/authenticated.
--   * resident_document_secure_file: the storage path and original file name
--     for a locked document. resident_document is readable by every signed-in
--     user, so those two values can't live there. No grants to anon/authenticated.
--   * sensitive_doc_access_log: audit rows (unlock, view, failed PIN, lockout,
--     upload, delete, PIN set/reset). Read-only for the unlock roles; nobody
--     but the definer functions and the service role can write.
--   * functions: role check, PIN status, set PIN, verify PIN, exec PIN reset.
--   * a guard trigger on resident_document that only acts on PIN-locked types:
--     such a row can never carry a file_url, and only the service role may
--     create, change or delete one. Every other document type passes through
--     untouched.
--
-- Existing documents, the resident-documents bucket, the SSN PIN, and
-- ssn_access_log are not modified.

-- ── Bucket ──────────────────────────────────────────────────────────────────
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('resident-sensitive-documents', 'resident-sensitive-documents', false, 10485760,
        array['application/pdf', 'image/png', 'image/jpeg'])
on conflict (id) do update set public = false;

-- ── Tables ──────────────────────────────────────────────────────────────────
create table if not exists public.sensitive_doc_pin (
  user_id         uuid primary key,
  pin_hash        text not null,
  failed_attempts int  not null default 0,
  locked_until    timestamptz,
  updated_at      timestamptz not null default now()
);

create table if not exists public.resident_document_secure_file (
  document_id        uuid primary key references public.resident_document(id) on delete cascade,
  storage_path       text not null unique,
  original_file_name text,
  content_type       text,
  size_bytes         bigint,
  uploaded_by        uuid,
  created_at         timestamptz not null default now()
);

create table if not exists public.sensitive_doc_access_log (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid,
  user_email  text,
  action      text not null check (action in
                ('pin_set','pin_reset','unlock','view','pin_failed','locked','upload','delete')),
  purpose     text,
  resident_id uuid,
  document_id uuid,
  success     boolean not null,
  created_at  timestamptz not null default now()
);
create index if not exists sensitive_doc_access_log_resident_idx
  on public.sensitive_doc_access_log (resident_id, created_at desc);

alter table public.sensitive_doc_pin             enable row level security;
alter table public.resident_document_secure_file enable row level security;
alter table public.sensitive_doc_access_log      enable row level security;

-- Supabase's default privileges grant ALL on new public tables to anon and
-- authenticated. Take that back.
revoke all on public.sensitive_doc_pin             from anon, authenticated;
revoke all on public.resident_document_secure_file from anon, authenticated;
revoke all on public.sensitive_doc_access_log      from anon, authenticated;
grant select on public.sensitive_doc_access_log to authenticated;

-- ── Role check: THE ONE PLACE to change who can unlock ──────────────────────
-- Same list as _can_access_ssn() today (decided 2026-10-07). To add or remove
-- a role, edit the array below in a new migration. The UI asks the server
-- (sensitive_doc_pin_status().can_access); no role list lives in the frontend.
create or replace function public._can_access_sensitive_docs()
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1 from user_profile up
    left join functional_assignment fa on fa.user_email = up.email
    where up.id = auth.uid()
      and (up.role = 'admin'
           or normalize_role(fa.assigned_role) = any (array[
                'executive_director',
                'office_manager',
                'accounting_manager',
                'resident_services_coordinator',
                'app_manager',
                'it_department']))
  );
$$;

drop policy if exists sensitive_doc_access_log_read on public.sensitive_doc_access_log;
create policy sensitive_doc_access_log_read on public.sensitive_doc_access_log
  for select to authenticated using (public._can_access_sensitive_docs());

-- ── PIN check (internal) ────────────────────────────────────────────────────
-- 5 wrong PINs in a row -> locked 15 minutes. While locked, every attempt is
-- refused without checking the PIN, even the right one. The row is locked
-- FOR UPDATE so parallel guesses can't race past the counter.
create or replace function public._check_sensitive_doc_pin(
  p_pin text, p_purpose text, p_resident_id uuid, p_document_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  c_max_attempts constant int      := 5;
  c_lock         constant interval := interval '15 minutes';
  v_uid   uuid := auth.uid();
  v_email text;
  r       sensitive_doc_pin%rowtype;
  v_attempts int;
begin
  select email into v_email from user_profile where id = v_uid;
  select * into r from sensitive_doc_pin where user_id = v_uid for update;
  if not found then
    return jsonb_build_object('error', 'PIN_NOT_SET');
  end if;

  if r.locked_until is not null and r.locked_until > now() then
    insert into sensitive_doc_access_log (user_id, user_email, action, purpose, resident_id, document_id, success)
    values (v_uid, v_email, 'locked', p_purpose, p_resident_id, p_document_id, false);
    return jsonb_build_object('error', 'LOCKED', 'locked_until', r.locked_until);
  end if;

  if p_pin ~ '^\d{6}$' and extensions.crypt(p_pin, r.pin_hash) = r.pin_hash then
    update sensitive_doc_pin set failed_attempts = 0, locked_until = null where user_id = v_uid;
    insert into sensitive_doc_access_log (user_id, user_email, action, purpose, resident_id, document_id, success)
    values (v_uid, v_email, 'unlock', p_purpose, p_resident_id, p_document_id, true);
    return jsonb_build_object('success', true);
  end if;

  update sensitive_doc_pin set failed_attempts = failed_attempts + 1, locked_until = null
   where user_id = v_uid returning failed_attempts into v_attempts;
  insert into sensitive_doc_access_log (user_id, user_email, action, purpose, resident_id, document_id, success)
  values (v_uid, v_email, 'pin_failed', p_purpose, p_resident_id, p_document_id, false);

  if v_attempts >= c_max_attempts then
    update sensitive_doc_pin set failed_attempts = 0, locked_until = now() + c_lock
     where user_id = v_uid returning locked_until into r.locked_until;
    insert into sensitive_doc_access_log (user_id, user_email, action, purpose, resident_id, document_id, success)
    values (v_uid, v_email, 'locked', p_purpose, p_resident_id, p_document_id, false);
    return jsonb_build_object('error', 'LOCKED', 'locked_until', r.locked_until);
  end if;

  return jsonb_build_object('error', 'INVALID_PIN', 'attempts_remaining', c_max_attempts - v_attempts);
end;
$$;

-- ── Public RPCs ─────────────────────────────────────────────────────────────
create or replace function public.sensitive_doc_pin_status()
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare r sensitive_doc_pin%rowtype;
begin
  select * into r from sensitive_doc_pin where user_id = auth.uid();
  return jsonb_build_object(
    'can_access',   _can_access_sensitive_docs(),
    'has_pin',      r.user_id is not null,
    'locked',       (r.locked_until is not null and r.locked_until > now()),
    'locked_until', r.locked_until);
end;
$$;

-- Verifies the PIN for one action. Callable directly, but a "success" here
-- unlocks nothing by itself: only the edge function turns it into a signed
-- link, an upload or a delete.
create or replace function public.verify_sensitive_doc_pin(
  p_pin text, p_purpose text, p_resident_id uuid default null, p_document_id uuid default null)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if not _can_access_sensitive_docs() then
    return jsonb_build_object('error', 'not_authorized');
  end if;
  if p_purpose is null or p_purpose not in ('view', 'upload', 'delete') then
    return jsonb_build_object('error', 'invalid_purpose');
  end if;
  return _check_sensitive_doc_pin(p_pin, p_purpose, p_resident_id, p_document_id);
end;
$$;

-- Set or change your own PIN. Changing needs the current PIN, and a wrong
-- current PIN counts toward the same 5-try lockout (otherwise this would be
-- an unlimited guessing oracle).
create or replace function public.set_sensitive_doc_pin(
  p_current_pin text default null, p_new_pin text default null)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_uid   uuid := auth.uid();
  v_email text;
  v_check jsonb;
begin
  if not _can_access_sensitive_docs() then
    return jsonb_build_object('error', 'not_authorized');
  end if;
  if p_new_pin is null or p_new_pin !~ '^\d{6}$' then
    return jsonb_build_object('error', 'PIN must be exactly 6 digits');
  end if;

  if exists (select 1 from sensitive_doc_pin where user_id = v_uid) then
    v_check := _check_sensitive_doc_pin(p_current_pin, 'pin_change', null, null);
    if v_check ? 'error' then
      return v_check;
    end if;
  end if;

  insert into sensitive_doc_pin (user_id, pin_hash, failed_attempts, locked_until, updated_at)
  values (v_uid, extensions.crypt(p_new_pin, extensions.gen_salt('bf', 10)), 0, null, now())
  on conflict (user_id) do update
    set pin_hash = excluded.pin_hash, failed_attempts = 0, locked_until = null, updated_at = now();

  select email into v_email from user_profile where id = v_uid;
  insert into sensitive_doc_access_log (user_id, user_email, action, success)
  values (v_uid, v_email, 'pin_set', true);
  return jsonb_build_object('success', true);
end;
$$;

-- Exec-only: CLEARS another user's PIN and lockout (never sets one), same
-- shape as admin_reset_ssn_pin.
create or replace function public.admin_reset_sensitive_doc_pin(p_user_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  a user_profile%rowtype;
  t user_profile%rowtype;
  v_had_pin boolean;
begin
  if not is_exec() then
    return jsonb_build_object('error', 'not_authorized');
  end if;
  select * into a from user_profile where id = auth.uid();
  select * into t from user_profile where id = p_user_id;
  if t.id is null then
    return jsonb_build_object('error', 'user_not_found');
  end if;

  delete from sensitive_doc_pin where user_id = p_user_id returning true into v_had_pin;

  insert into sensitive_doc_access_log (user_id, user_email, action, success)
  values (p_user_id, t.email, 'pin_reset', true);
  insert into audit_log (source, event_category, action, actor_id, actor_email, actor_name,
                         entity_type, entity_id, notes)
  values ('user', 'access', 'sensitive_doc_pin_reset', a.id, a.email,
          nullif(trim(coalesce(a.first_name, '') || ' ' || coalesce(a.last_name, '')), ''),
          'user_profile', p_user_id::text,
          'Sensitive document PIN cleared for ' || t.email || '. User must set a new PIN before opening a locked document.');

  return jsonb_build_object('success', true, 'email', t.email, 'had_pin', coalesce(v_had_pin, false));
end;
$$;

revoke all on function public._can_access_sensitive_docs()                       from public, anon, authenticated;
revoke all on function public._check_sensitive_doc_pin(text, text, uuid, uuid)   from public, anon, authenticated;
revoke all on function public.sensitive_doc_pin_status()                         from public, anon;
revoke all on function public.verify_sensitive_doc_pin(text, text, uuid, uuid)   from public, anon;
revoke all on function public.set_sensitive_doc_pin(text, text)                  from public, anon;
revoke all on function public.admin_reset_sensitive_doc_pin(uuid)                from public, anon;
grant execute on function public._can_access_sensitive_docs()                     to authenticated;  -- used by the log's RLS policy
grant execute on function public.sensitive_doc_pin_status()                       to authenticated;
grant execute on function public.verify_sensitive_doc_pin(text, text, uuid, uuid) to authenticated;
grant execute on function public.set_sensitive_doc_pin(text, text)                to authenticated;
grant execute on function public.admin_reset_sensitive_doc_pin(uuid)              to authenticated;

-- ── Guard on resident_document (PIN-locked types only) ──────────────────────
-- Keep the type list in sync with src/lib/pinLockedDocTypes.js and
-- supabase/functions/sensitive-doc-access/index.ts.
create or replace function public._guard_pin_locked_resident_document()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
declare
  c_locked_types constant text[] := array['ach_cc_form'];
  v_old boolean := tg_op in ('UPDATE', 'DELETE') and old.document_type = any (c_locked_types);
  v_new boolean := tg_op in ('INSERT', 'UPDATE') and new.document_type = any (c_locked_types);
begin
  if not (v_old or v_new) then
    return case when tg_op = 'DELETE' then old else new end;   -- every other type: untouched
  end if;
  -- Runs as the caller (not SECURITY DEFINER), so current_user is the API role.
  if current_user in ('anon', 'authenticated') then
    raise exception 'PIN-locked documents can only be added, changed or removed through the PIN flow'
      using errcode = '42501';
  end if;
  if v_new and coalesce(new.file_url, '') <> '' then
    raise exception 'PIN-locked documents may not carry a file_url (they live in the private bucket)'
      using errcode = '23514';
  end if;
  return case when tg_op = 'DELETE' then old else new end;
end;
$$;

drop trigger if exists guard_pin_locked_resident_document on public.resident_document;
create trigger guard_pin_locked_resident_document
  before insert or update or delete on public.resident_document
  for each row execute function public._guard_pin_locked_resident_document();

notify pgrst, 'reload schema';
