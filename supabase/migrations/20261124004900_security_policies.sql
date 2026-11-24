-- ─────────────────────────────────────────────────────────────────────────────
-- Security Policies (Security section → "Policies").
--
-- WHO: the executives only. Predicate public.is_security_policy_exec(): an
-- active login whose PRIMARY functional role is executive_director or
-- app_manager - the same seat rule as Cash Not Deposited (client
-- canViewCashNotDepositedReport) and, in the database, the same body as
-- public.is_legal_exec(). It is deliberately its own function (the rule the
-- Lawsuits and Permits gates already follow) so a later change to who may read
-- policies cannot move who may read lawsuits, or the reverse.
-- Troy is app_manager, so he passes by his real seat; his saves are attributed
-- through public.effective_actor_uuid(auth.uid()) (-> the Executive Director
-- seat, never Troy), per the standing attribution rule.
--
-- WHERE THE LOCK IS: in the database. Both tables are RLS-on; there is ONE
-- policy each (SELECT, executives). No policy and no grant exists for INSERT /
-- UPDATE / DELETE for any client role, and anon has no privilege at all. The
-- only client write path is security_policy_save(), which checks the seat first.
--
-- HISTORY IS NEVER LOST: every save copies the previous text into
-- security_policy_version in the same transaction; that table refuses UPDATE
-- and DELETE; the foreign key is RESTRICT so an edited policy cannot be deleted.
--
-- NO POLICY TEXT IS INSERTED HERE. The owner loads the policies himself.
--
-- One deliberate addition to the requested columns: security_policy.change_note
-- (nullable). It holds the "what changed and why" note of the save that produced
-- the CURRENT version, so each archived row can say why ITS version was written
-- (not why it was later replaced). A policy loaded by hand has NULL = "first
-- version".
-- ─────────────────────────────────────────────────────────────────────────────

-- ── 0. Access predicate ─────────────────────────────────────────────────────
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
  'Security Policies gate: active user whose PRIMARY functional role is executive_director or app_manager. Used by every security_policy* policy and by security_policy_save().';
revoke all on function public.is_security_policy_exec() from public, anon;
grant execute on function public.is_security_policy_exec() to authenticated;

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
  change_note    text,
  constraint security_policy_slug_ck    check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and char_length(slug) <= 80),
  constraint security_policy_title_ck   check (btrim(title) <> '' and char_length(title) <= 200),
  constraint security_policy_body_ck    check (btrim(body) <> '' and char_length(body) <= 200000),
  constraint security_policy_version_ck check (version >= 1)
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
  constraint security_policy_version_unique unique (policy_id, version)
);
create index security_policy_version_policy_idx on public.security_policy_version (policy_id, version desc);

-- ── 2. Stamping (who / when are set by the database, never by the client) ──
create or replace function public.security_policy_stamp()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  -- Direct changes to the text or version are refused unless they come through
  -- security_policy_save() (which sets the flag): otherwise a write could skip
  -- the history copy. Inserts are not refused: the owner loads policies by hand.
  if tg_op = 'UPDATE'
     and coalesce(current_setting('app.security_policy_rpc', true), '') <> 'on'
     and (new.title, new.body, new.effective_date, new.version, new.change_note)
         is distinct from (old.title, old.body, old.effective_date, old.version, old.change_note) then
    raise exception 'Policy text changes only through security_policy_save()' using errcode = '42501';
  end if;
  -- Who / when describe the TEXT: an edit that leaves it alone (e.g. fixing
  -- owner_name by hand) keeps the existing stamp.
  if tg_op = 'INSERT'
     or (new.title, new.body, new.effective_date, new.version, new.change_note)
        is distinct from (old.title, old.body, old.effective_date, old.version, old.change_note) then
    new.updated_at := now();
    new.updated_by := public.effective_actor_uuid(auth.uid());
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

create policy security_policy_exec_read on public.security_policy
  for select to authenticated using (public.is_security_policy_exec());
create policy security_policy_version_exec_read on public.security_policy_version
  for select to authenticated using (public.is_security_policy_exec());
-- Deliberately NO insert / update / delete policy for any client role.

-- ── 4. The one write path ───────────────────────────────────────────────────
-- Optimistic check: p_expected_version must equal the stored version, so two
-- executives editing at once cannot silently overwrite each other.
create or replace function public.security_policy_save(
  p_policy_id        uuid,
  p_title            text,
  p_body             text,
  p_effective_date   date,
  p_change_note      text,
  p_expected_version integer
) returns public.security_policy
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_old public.security_policy;
  v_new public.security_policy;
begin
  if auth.uid() is null or not public.is_security_policy_exec() then
    raise exception 'Not allowed' using errcode = '42501';
  end if;
  if p_title is null or btrim(p_title) = '' then raise exception 'A title is required' using errcode = '22023'; end if;
  if p_body  is null or btrim(p_body)  = '' then raise exception 'The policy text is required' using errcode = '22023'; end if;
  if p_change_note is null or btrim(p_change_note) = '' then
    raise exception 'Say what changed and why' using errcode = '22023';
  end if;
  if char_length(p_title) > 200 or char_length(p_body) > 200000 or char_length(p_change_note) > 2000 then
    raise exception 'Text is too long' using errcode = '22023';
  end if;

  select * into v_old from public.security_policy where id = p_policy_id for update;
  if not found then raise exception 'Policy not found' using errcode = 'P0002'; end if;
  if p_expected_version is distinct from v_old.version then
    raise exception 'This policy was changed by someone else. Reload and try again.' using errcode = '40001';
  end if;

  -- Keep the previous text.
  insert into public.security_policy_version
    (policy_id, version, title, body, effective_date, change_note, saved_at, saved_by)
  values
    (v_old.id, v_old.version, v_old.title, v_old.body, v_old.effective_date, v_old.change_note,
     v_old.updated_at, v_old.updated_by);

  perform set_config('app.security_policy_rpc', 'on', true);
  update public.security_policy
     set title = btrim(p_title), body = p_body, effective_date = p_effective_date,
         change_note = btrim(p_change_note), version = v_old.version + 1
   where id = p_policy_id
   returning * into v_new;
  perform set_config('app.security_policy_rpc', 'off', true);
  return v_new;
end $$;
comment on function public.security_policy_save(uuid, text, text, date, text, integer) is
  'Executives only. Copies the current text to security_policy_version, then saves the new text as version + 1. Stamps updated_by through effective_actor_uuid(auth.uid()).';
revoke all on function public.security_policy_save(uuid, text, text, date, text, integer) from public, anon;
grant execute on function public.security_policy_save(uuid, text, text, date, text, integer) to authenticated;
