-- ─────────────────────────────────────────────────────────────────────────────
-- Security Policies (Security section → "Policies").
--
-- WHO CAN SEE WHAT (two levels per document, enforced here, not on the screen):
--   visibility = 'executives'  every executive seat (primary functional role
--                              executive_director or app_manager): Troy, Nina,
--                              Mark, Javier. Generic policies.
--   visibility = 'technical'   ONLY the two logins in the allow-list table
--                              security_policy_technical_viewer (Troy and Nina,
--                              by user id). Anything about building or running
--                              the backend: code, GitHub, Supabase, Netlify, the
--                              Plaid dashboard, access reviews, system incident
--                              response. A technical document is never returned
--                              to Mark or Javier by any query.
-- A new row defaults to 'technical' (fail closed): a policy loaded by hand with
-- no visibility is hidden from Mark and Javier until an editor opens it up.
--
-- WHO CAN EDIT: the same two logins (the "editors"). Mark and Javier read the
-- executives-level documents and change nothing. Only editors see or set the
-- visibility. The allow-list is a table, not app_config (any signed-in user can
-- write app_config); it changes only by a migration.
--
-- Gate for the executive level: public.is_security_policy_exec() (same body as
-- is_legal_exec(); its own function so the audiences move independently).
-- Gate for the technical level / editing: public.is_security_policy_technical():
-- an active executive seat AND on the allow-list, by the REAL auth.uid()
-- (Troy's real id, not the mapped one).
--
-- WHERE THE LOCK IS: in the database. Both tables are RLS-on with ONE SELECT
-- policy each; there is no INSERT / UPDATE / DELETE policy or grant for any
-- client role and anon has no privilege. The only client write path is
-- security_policy_save(), which checks the editor allow-list first.
--
-- HISTORY IS NEVER LOST: every save copies the previous text (and its
-- visibility) into security_policy_version in the same transaction; that table
-- refuses UPDATE and DELETE; the FK is RESTRICT. An archived version stays at
-- the visibility it was saved with, so a document later opened up to
-- 'executives' does NOT expose its older technical versions to Mark or Javier.
--
-- WHO REALLY DID IT. Every save records three things on the document row and on
-- the version row it archives, all stamped by the database, never by the client:
--   updated_by / saved_by              public.effective_actor_uuid(auth.uid())
--                                      (Troy -> the Executive Director seat, per
--                                      the standing attribution rule)
--   updated_by_login / saved_by_login  the REAL login: raw auth.uid(), Troy stays
--                                      Troy. Trusted: it comes from the session.
--   updated_view_as / saved_view_as    the "view as" user the app reported during
--                                      the save, else NULL. A client-reported
--                                      claim (the session itself is always the
--                                      real login), checked only to be a real
--                                      user. The screen blocks editing while
--                                      "view as" is on, so this is normally NULL.
--
-- NO POLICY TEXT IS INSERTED HERE. The owner loads the policies himself. The
-- only rows inserted are the two allow-list user ids.
--
-- Beyond the first requested columns: security_policy.change_note (the note of
-- the save that produced the CURRENT version) and visibility on both tables.
-- ─────────────────────────────────────────────────────────────────────────────

-- ── 0. Access predicates ────────────────────────────────────────────────────
create or replace function public.is_security_policy_exec()
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1
    from public.user_profile up
    join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
    where up.id = auth.uid()
      and up.is_active
      and fa.assigned_role in ('executive_director', 'app_manager')
  );
$$;
comment on function public.is_security_policy_exec() is
  'Security Policies executive level: active user whose PRIMARY functional role is executive_director or app_manager (Troy, Nina, Mark, Javier).';
revoke all on function public.is_security_policy_exec() from public, anon;
grant execute on function public.is_security_policy_exec() to authenticated;

-- The technical allow-list: exactly the logins that may read technical documents
-- and edit anything. RLS on, no policy, no grant: it changes only by a migration.
create table public.security_policy_technical_viewer (
  user_id uuid primary key
);
alter table public.security_policy_technical_viewer enable row level security;
revoke all on public.security_policy_technical_viewer from public, anon, authenticated;
grant all on public.security_policy_technical_viewer to service_role;
insert into public.security_policy_technical_viewer (user_id) values
  ('41e48971-5109-4b7f-b81c-02177f6cf06a'),   -- Troy Johnson (app_manager)
  ('7c46209b-2489-4f63-a2eb-8dacb8e0f1a0');   -- Nina Johnson (executive_director)

create or replace function public.is_security_policy_technical()
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select public.is_security_policy_exec()
     and exists (select 1 from public.security_policy_technical_viewer v where v.user_id = auth.uid());
$$;
comment on function public.is_security_policy_technical() is
  'Security Policies technical level and editing: an active executive seat that is ALSO on security_policy_technical_viewer (Troy and Nina). Reads the real auth.uid().';
revoke all on function public.is_security_policy_technical() from public, anon;
grant execute on function public.is_security_policy_technical() to authenticated;

-- ── 1. Tables ───────────────────────────────────────────────────────────────
create table public.security_policy (
  id             uuid primary key default gen_random_uuid(),
  slug           text not null unique,
  title          text not null,
  body           text not null,
  effective_date date,
  owner_name     text,
  version        integer not null default 1,
  updated_at     timestamptz,
  updated_by     uuid,
  updated_by_login uuid,
  updated_view_as  uuid,
  change_note    text,
  visibility     text not null default 'technical',
  constraint security_policy_slug_ck    check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and char_length(slug) <= 80),
  constraint security_policy_title_ck   check (btrim(title) <> '' and char_length(title) <= 200),
  constraint security_policy_body_ck    check (btrim(body) <> '' and char_length(body) <= 200000),
  constraint security_policy_version_ck check (version >= 1),
  constraint security_policy_visibility_ck check (visibility in ('executives', 'technical'))
);

create table public.security_policy_version (
  id             uuid primary key default gen_random_uuid(),
  policy_id      uuid not null references public.security_policy (id) on delete restrict,
  version        integer not null,
  title          text not null,
  body           text not null,
  effective_date date,
  change_note    text,
  saved_at       timestamptz,
  saved_by       uuid,
  saved_by_login uuid,
  saved_view_as  uuid,
  visibility     text not null default 'technical',
  constraint security_policy_version_unique unique (policy_id, version),
  constraint security_policy_version_visibility_ck check (visibility in ('executives', 'technical'))
);
create index security_policy_version_policy_idx on public.security_policy_version (policy_id, version desc);

-- Whether a policy is CURRENTLY at the executives level. SECURITY DEFINER so the
-- version table's policy can ask it without being filtered by the caller's own
-- row security. Answers only true / false.
create or replace function public.security_policy_is_exec_visible(p_policy_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (select 1 from public.security_policy p where p.id = p_policy_id and p.visibility = 'executives');
$$;
revoke all on function public.security_policy_is_exec_visible(uuid) from public, anon;
grant execute on function public.security_policy_is_exec_visible(uuid) to authenticated;

-- ── 2. Stamping (who / when are set by the database, never by the client) ──
create or replace function public.security_policy_stamp()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  -- Direct changes to the text, version or visibility are refused unless they come
  -- through security_policy_save() (which sets the flag): otherwise a write could
  -- skip the history copy. Inserts are not refused: the owner loads policies by hand.
  if tg_op = 'UPDATE'
     and coalesce(current_setting('app.security_policy_rpc', true), '') <> 'on'
     and (new.title, new.body, new.effective_date, new.version, new.change_note, new.visibility)
         is distinct from (old.title, old.body, old.effective_date, old.version, old.change_note, old.visibility) then
    raise exception 'Policy text changes only through security_policy_save()' using errcode = '42501';
  end if;
  -- Who / when describe the TEXT: an edit that leaves it alone (e.g. fixing
  -- owner_name by hand) keeps the existing stamp.
  if tg_op = 'INSERT'
     or (new.title, new.body, new.effective_date, new.version, new.change_note, new.visibility)
        is distinct from (old.title, old.body, old.effective_date, old.version, old.change_note, old.visibility) then
    new.updated_at := now();
    new.updated_by := public.effective_actor_uuid(auth.uid());
    -- The real login, never mapped. NULL for a hand load by the table owner.
    new.updated_by_login := auth.uid();
    -- Set by security_policy_save() for the duration of the save only.
    new.updated_view_as := nullif(current_setting('app.security_policy_view_as', true), '')::uuid;
  end if;
  return new;
end $$;
create trigger security_policy_stamp
  before insert or update on public.security_policy
  for each row execute function public.security_policy_stamp();

-- The history is append-only.
create or replace function public.security_policy_version_append_only()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  raise exception 'Policy version history cannot be changed or deleted' using errcode = '42501';
end $$;
create trigger security_policy_version_append_only
  before update or delete on public.security_policy_version
  for each row execute function public.security_policy_version_append_only();

-- ── 3. Row security ─────────────────────────────────────────────────────────
alter table public.security_policy         enable row level security;
alter table public.security_policy_version enable row level security;

-- Belt and braces: take every default privilege away, then give back SELECT only.
revoke all on public.security_policy         from public, anon, authenticated;
revoke all on public.security_policy_version from public, anon, authenticated;
grant select on public.security_policy         to authenticated;
grant select on public.security_policy_version to authenticated;
grant all on public.security_policy         to service_role;
grant all on public.security_policy_version to service_role;

-- An executive reads 'executives' documents; a technical viewer reads everything.
create policy security_policy_read on public.security_policy
  for select to authenticated
  using (
    public.is_security_policy_exec()
    and (visibility = 'executives' or public.is_security_policy_technical())
  );
-- A version is readable at the level it was SAVED with, and (for the executives
-- level) only while its policy is still at the executives level too.
create policy security_policy_version_read on public.security_policy_version
  for select to authenticated
  using (
    public.is_security_policy_exec()
    and (
      public.is_security_policy_technical()
      or (visibility = 'executives' and public.security_policy_is_exec_visible(policy_id))
    )
  );
-- Deliberately NO insert / update / delete policy for any client role.

-- ── 4. The one write path ───────────────────────────────────────────────────
-- Editors only (the technical allow-list). Optimistic check: p_expected_version
-- must equal the stored version, so two editors cannot silently overwrite each
-- other.
create or replace function public.security_policy_save(
  p_policy_id        uuid,
  p_title            text,
  p_body             text,
  p_effective_date   date,
  p_change_note      text,
  p_expected_version integer,
  p_visibility       text,
  p_view_as_user_id  uuid default null
) returns public.security_policy
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_old public.security_policy;
  v_new public.security_policy;
begin
  if auth.uid() is null or not public.is_security_policy_technical() then
    raise exception 'Not allowed' using errcode = '42501';
  end if;
  if p_title is null or btrim(p_title) = '' then raise exception 'A title is required' using errcode = '22023'; end if;
  if p_body  is null or btrim(p_body)  = '' then raise exception 'The policy text is required' using errcode = '22023'; end if;
  if p_change_note is null or btrim(p_change_note) = '' then
    raise exception 'Say what changed and why' using errcode = '22023';
  end if;
  if p_visibility is null or p_visibility not in ('executives', 'technical') then
    raise exception 'Choose who can see this document' using errcode = '22023';
  end if;
  if char_length(p_title) > 200 or char_length(p_body) > 200000 or char_length(p_change_note) > 2000 then
    raise exception 'Text is too long' using errcode = '22023';
  end if;
  if p_view_as_user_id is not null
     and not exists (select 1 from public.user_profile up where up.id = p_view_as_user_id) then
    raise exception 'Unknown user' using errcode = '22023';
  end if;

  select * into v_old from public.security_policy where id = p_policy_id for update;
  if not found then raise exception 'Policy not found' using errcode = 'P0002'; end if;
  if p_expected_version is distinct from v_old.version then
    raise exception 'This policy was changed by someone else. Reload and try again.' using errcode = '40001';
  end if;

  -- Keep the previous text, at the visibility it had.
  insert into public.security_policy_version
    (policy_id, version, title, body, effective_date, change_note, saved_at, saved_by,
     saved_by_login, saved_view_as, visibility)
  values
    (v_old.id, v_old.version, v_old.title, v_old.body, v_old.effective_date, v_old.change_note,
     v_old.updated_at, v_old.updated_by, v_old.updated_by_login, v_old.updated_view_as, v_old.visibility);

  perform set_config('app.security_policy_rpc', 'on', true);
  perform set_config('app.security_policy_view_as', coalesce(p_view_as_user_id::text, ''), true);
  update public.security_policy
     set title = btrim(p_title), body = p_body, effective_date = p_effective_date,
         change_note = btrim(p_change_note), visibility = p_visibility, version = v_old.version + 1
   where id = p_policy_id
   returning * into v_new;
  perform set_config('app.security_policy_rpc', 'off', true);
  perform set_config('app.security_policy_view_as', '', true);
  return v_new;
end $$;
comment on function public.security_policy_save(uuid, text, text, date, text, integer, text, uuid) is
  'Editors only (security_policy_technical_viewer). Copies the current text and its visibility to security_policy_version, then saves the new text as version + 1. Stamps updated_by through effective_actor_uuid(auth.uid()) and the real login in updated_by_login.';
revoke all on function public.security_policy_save(uuid, text, text, date, text, integer, text, uuid) from public, anon;
grant execute on function public.security_policy_save(uuid, text, text, date, text, integer, text, uuid) to authenticated;

-- ── 5. What the screen and menu ask ─────────────────────────────────────────
-- One call: may I use the page, may I edit, and how many documents can I see?
-- SECURITY INVOKER, so the count is whatever row security lets THIS caller read.
create or replace function public.security_policy_my_access()
returns jsonb
language sql
stable
security invoker
set search_path = public, pg_temp
as $$
  select jsonb_build_object(
    'executive', public.is_security_policy_exec(),
    'editor',    public.is_security_policy_technical(),
    'visible',   (select count(*) from public.security_policy)
  );
$$;
revoke all on function public.security_policy_my_access() from public, anon;
grant execute on function public.security_policy_my_access() to authenticated;
