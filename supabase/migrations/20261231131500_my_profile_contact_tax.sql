-- My Profile (part 1): a signed-in person sees and updates their OWN contact
-- details and mailing address, sees whether their tax info is complete (last 4
-- only), and opens their own W-9 form. Built on the W-9 link tables of
-- 20261231124500_tax_info_request_links.sql (a tax ID still goes through
-- tax_info_portal_submit, so a first-time tax ID waits for the office).
--
-- Who is "me": an account administrator (can_administer_user_accounts(), the
-- seats that already manage logins) links each login to ONE payee record
-- (vendor) and, when the person has one, their staff record. Nothing is ever
-- linked by matching emails or names: a wrong match would show someone another
-- person's tax info. Matching emails are only offered as suggestions on the
-- linking screen. An administrator cannot link their OWN login (another one
-- must), and every link (new or changed) waits for a SECOND administrator to
-- approve it, so no single person can point a login at someone else's tax
-- record. No link
-- = the page says to ask the office; nothing else is shown.
--
-- Access: every function is SECURITY DEFINER and reads the REAL auth.uid().
-- The person's functions touch only their own linked staff row and payee row.
-- Tables: RLS on, no policy, no client grant. Every view, save and link change
-- is logged in my_profile_event.

create table if not exists public.my_profile_link (
  user_id    uuid primary key references public.user_profile(id),
  vendor_id  uuid not null unique references public.vendor(id),
  staff_id   uuid unique references public.staff(id),
  linked_by  uuid not null,
  linked_at  timestamptz not null default now()
);

create table if not exists public.my_profile_event (
  id             uuid primary key default gen_random_uuid(),
  user_id        uuid not null,
  target_user_id uuid,
  staff_id       uuid,
  vendor_id      uuid,
  action         text not null check (action in ('view','save_contact','open_w9_form','link_request',
                                                  'link_set','link_decline','link_clear')),
  fields         text[] not null default '{}',
  created_at     timestamptz not null default now()
);
-- A link waits here until a SECOND account administrator approves it.
create table if not exists public.my_profile_link_pending (
  user_id      uuid primary key references public.user_profile(id),
  vendor_id    uuid not null references public.vendor(id),
  staff_id     uuid references public.staff(id),
  requested_by uuid not null,
  requested_at timestamptz not null default now()
);
alter table public.my_profile_link_pending enable row level security;
revoke all on public.my_profile_link_pending from public, anon, authenticated;
revoke truncate, references, trigger on public.my_profile_link_pending from authenticated;

create index if not exists ix_my_profile_event_user on public.my_profile_event (user_id, created_at desc);

alter table public.my_profile_link  enable row level security;
alter table public.my_profile_event enable row level security;
revoke all on public.my_profile_link  from public, anon, authenticated;
revoke all on public.my_profile_event from public, anon, authenticated;
revoke truncate, references, trigger on public.my_profile_link  from authenticated;
revoke truncate, references, trigger on public.my_profile_event from authenticated;

-- ── Internal: who am I (from the office-set link only) ──────────────────────
-- Null when signed out, the login is inactive, there is no link, the payee is
-- inactive, or the linked staff record is no longer active.
create or replace function public.my_profile__me(out staff_id uuid, out vendor_id uuid)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select l.staff_id, l.vendor_id
    from public.my_profile_link l
    join public.user_profile u on u.id = l.user_id and u.is_active
    join public.vendor v on v.id = l.vendor_id and coalesce(v.is_active, true)
    left join public.staff s on s.id = l.staff_id
   where l.user_id = auth.uid()
     and (l.staff_id is null or s.status = 'active')
     and v.staff_id is not distinct from l.staff_id   -- a payee re-pointed to another staff record ends the link
$$;
revoke all on function public.my_profile__me() from public, anon, authenticated;

create or replace function public.my_profile__log(p_staff uuid, p_vendor uuid, p_action text,
  p_fields text[] default '{}', p_target uuid default null)
returns void
language sql
security definer
set search_path = public, pg_temp
as $$
  insert into public.my_profile_event (user_id, target_user_id, staff_id, vendor_id, action, fields)
  values (auth.uid(), p_target, p_staff, p_vendor, p_action, coalesce(p_fields, '{}'));
$$;
revoke all on function public.my_profile__log(uuid, uuid, text, text[], uuid) from public, anon, authenticated;

-- ── Read my profile ─────────────────────────────────────────────────────────
-- Returns only the person's own: name, contact phone and email, mailing
-- address, tax ID type + last 4, W-9 on file, and what is still missing.
create or replace function public.my_profile_get(p_log_view boolean default true)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  m         record;
  s         public.staff%rowtype;
  v         public.vendor%rowtype;
  v_phone   text;
  v_email   text;
  v_missing text[] := '{}';
  v_pending boolean := false;
begin
  if auth.uid() is null then
    raise exception 'Not signed in' using errcode = '42501';
  end if;
  select * into m from public.my_profile__me();
  if m.vendor_id is null then
    return jsonb_build_object('linked', false);
  end if;
  select * into v from public.vendor where id = m.vendor_id;
  if m.staff_id is not null then
    select * into s from public.staff where id = m.staff_id;
    v_phone := s.contact_phone;
    v_email := s.contact_email;
  else
    v_phone := v.contact_phone;
    v_email := v.contact_email;
  end if;
  v_pending := exists (
    select 1 from public.tax_info_submission t
     where t.vendor_id = v.id and t.outcome = 'needs_review' and t.reviewed_at is null);

  if coalesce(btrim(v_phone), '') = '' then v_missing := array_append(v_missing, 'phone'); end if;
  if coalesce(btrim(v_email), '') = '' then v_missing := array_append(v_missing, 'email'); end if;
  if coalesce(btrim(v.address_street), '') = '' or coalesce(btrim(v.address_city), '') = ''
     or coalesce(btrim(v.address_state), '') = '' or coalesce(btrim(v.address_zip), '') = '' then
    v_missing := array_append(v_missing, 'address');
  end if;
  if not v_pending then
    if coalesce(v.tax_id_last4, '') = '' then v_missing := array_append(v_missing, 'tax_id'); end if;
    if coalesce(btrim(v.legal_name), '') = '' then v_missing := array_append(v_missing, 'legal_name'); end if;
    if not coalesce(v.w9_on_file, false) then v_missing := array_append(v_missing, 'w9'); end if;
  end if;

  if p_log_view then
    perform public.my_profile__log(m.staff_id, m.vendor_id, 'view');  -- the reminder's background check is not a view
  end if;
  return jsonb_build_object(
    'linked', true,
    'name', coalesce(nullif(btrim(concat_ws(' ', s.first_name, s.last_name)), ''), v.display_name, v.name),
    'phone', v_phone, 'email', v_email,
    'has_payee', true,
    'address', jsonb_build_object(
      'street', v.address_street, 'city', v.address_city, 'state', v.address_state, 'zip', v.address_zip),
    'tax', jsonb_build_object(
      'type', nullif(v.tax_id_type, ''), 'last4', nullif(v.tax_id_last4, ''),
      'legal_name_on_file', coalesce(btrim(v.legal_name), '') <> '',
      'w9_on_file', coalesce(v.w9_on_file, false), 'waiting_for_office', v_pending),
    'missing', to_jsonb(v_missing));
end;
$$;
revoke all on function public.my_profile_get(boolean) from public, anon;
grant execute on function public.my_profile_get(boolean) to authenticated;

-- ── Save my contact details and mailing address ─────────────────────────────
-- Null = leave as is. Phone: 10 US digits. Email must not be another active
-- staff member's. Phone and email go on the linked staff record (when there is
-- one) and the linked payee record; the address goes on the linked payee record
-- (it is the 1099 mailing address).
create or replace function public.my_profile_save_contact(
  p_phone text default null, p_email text default null,
  p_street text default null, p_city text default null, p_state text default null, p_zip text default null)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  m        record;
  v_phone  text;
  v_email  text;
  v_zip    text;
  v_state  text;
  v_fields text[] := '{}';
  v_addr   boolean := coalesce(p_street, p_city, p_state, p_zip) is not null;
begin
  if auth.uid() is null then
    raise exception 'Not signed in' using errcode = '42501';
  end if;
  select * into m from public.my_profile__me();
  if m.vendor_id is null then
    return jsonb_build_object('ok', false, 'error', 'not_linked');
  end if;

  if p_phone is not null then
    v_phone := regexp_replace(p_phone, '\D', '', 'g');
    if length(v_phone) = 11 and left(v_phone, 1) = '1' then v_phone := substr(v_phone, 2); end if;
    if v_phone !~ '^[2-9][0-9]{9}$' then
      return jsonb_build_object('ok', false, 'error', 'phone_invalid');
    end if;
    v_phone := '(' || substr(v_phone, 1, 3) || ') ' || substr(v_phone, 4, 3) || '-' || substr(v_phone, 7);
  end if;
  if p_email is not null then
    v_email := lower(btrim(p_email));
    if v_email !~ '^[^@\s]+@[^@\s]+\.[a-z]{2,}$' or length(v_email) > 200 then
      return jsonb_build_object('ok', false, 'error', 'email_invalid');
    end if;
    -- Staff emails are used elsewhere to find a person's login (citation tasks, calendar, timesheet
    -- links), so an address that belongs to anyone else in the CRM is refused: another login, another
    -- active staff record, or another payee record. One message for all, so it reveals nothing.
    if exists (select 1 from public.staff o where o.id is distinct from m.staff_id and o.status = 'active'
                and lower(btrim(o.contact_email)) = v_email)
       or exists (select 1 from public.user_profile o where o.id <> auth.uid()
                and lower(btrim(o.email)) = v_email)
       or exists (select 1 from public.vendor o where o.id <> m.vendor_id and coalesce(o.is_active, true)
                and lower(btrim(o.contact_email)) = v_email) then
      return jsonb_build_object('ok', false, 'error', 'email_in_use');
    end if;
  end if;
  if v_addr then
    if length(btrim(coalesce(p_street, ''))) not between 3 and 200
       or length(btrim(coalesce(p_city, ''))) not between 2 and 100 then
      return jsonb_build_object('ok', false, 'error', 'address_incomplete');
    end if;
    v_state := upper(btrim(coalesce(p_state, '')));
    if v_state !~ '^[A-Z]{2}$' then
      return jsonb_build_object('ok', false, 'error', 'state_invalid');
    end if;
    v_zip := regexp_replace(coalesce(p_zip, ''), '\D', '', 'g');
    if v_zip ~ '^[0-9]{9}$' then v_zip := left(v_zip, 5) || '-' || right(v_zip, 4);
    elsif v_zip !~ '^[0-9]{5}$' then
      return jsonb_build_object('ok', false, 'error', 'zip_invalid');
    end if;
  end if;

  if v_phone is not null then
    update public.staff set contact_phone = v_phone where id = m.staff_id;
    update public.vendor set contact_phone = v_phone where id = m.vendor_id;
    v_fields := array_append(v_fields, 'phone');
  end if;
  if v_email is not null then
    update public.staff set contact_email = v_email where id = m.staff_id;
    update public.vendor set contact_email = v_email where id = m.vendor_id;
    v_fields := array_append(v_fields, 'email');
  end if;
  if v_addr then
    update public.vendor
       set address_street = btrim(p_street), address_city = btrim(p_city),
           address_state = v_state, address_zip = v_zip
     where id = m.vendor_id;
    v_fields := array_append(v_fields, 'address');
    -- Tell accounting (in-app only; no address or tax detail in the alert). One open alert per payee.
    insert into public.system_alert (alert_type, alert_domain, severity, assigned_role, notify_roles,
      context_key, title, description, action_url, source_entity_type, source_entity_id,
      triggered_at, triggered_by_action, promotable)
    values ('my_profile_address_changed', 'accounting', 'info', 'accounting_manager', array['accounting_manager'],
      'my_profile_address:' || m.vendor_id,
      'A payee changed their own 1099 mailing address',
      coalesce((select coalesce(display_name, name) from public.vendor where id = m.vendor_id), 'A payee')
        || ' changed their mailing address on My Profile. Check it on 1099 Filing before their 1099 is sent.',
      '/form-1099-filing', 'vendor', m.vendor_id::text, now(), 'my_profile_save_contact', false)
    on conflict (context_key) where resolved_at is null
    do update set triggered_at = now(), updated_at = now();
  end if;
  perform public.my_profile__log(m.staff_id, m.vendor_id, 'save_contact', v_fields);
  return jsonb_build_object('ok', true, 'saved', to_jsonb(v_fields));
end;
$$;
revoke all on function public.my_profile_save_contact(text, text, text, text, text, text) from public, anon;
grant execute on function public.my_profile_save_contact(text, text, text, text, text, text) to authenticated;

-- ── Open my own W-9 form ────────────────────────────────────────────────────
-- Makes a one-time W-9 link (good for 1 day) for the person's own linked payee
-- record, with the same form and rules as an office link, and returns its path
-- ONCE. Any unused open link for that payee is replaced (one open link per
-- payee), because the person filling in their own form is who it was for.
create or replace function public.my_profile_open_w9_form()
returns jsonb
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  m        record;
  v_token  text;
begin
  if auth.uid() is null then
    raise exception 'Not signed in' using errcode = '42501';
  end if;
  select * into m from public.my_profile__me();
  if m.vendor_id is null then
    return jsonb_build_object('ok', false, 'error', 'not_linked');
  end if;
  if exists (select 1 from public.tax_info_submission t
              where t.vendor_id = m.vendor_id and t.outcome = 'needs_review' and t.reviewed_at is null) then
    return jsonb_build_object('ok', false, 'error', 'waiting_for_office');
  end if;

  update public.tax_info_request
     set revoked_at = now(), revoked_by = auth.uid(), revoke_reason = 'replaced: the person opened the form from My Profile'
   where vendor_id = m.vendor_id and submitted_at is null and revoked_at is null;

  v_token := encode(extensions.gen_random_bytes(24), 'hex');
  begin
    insert into public.tax_info_request (vendor_id, staff_id, token_hash, created_by, expires_at)
    values (m.vendor_id, m.staff_id, encode(extensions.digest(v_token, 'sha256'), 'hex'), auth.uid(),
            now() + interval '1 day');
  exception when unique_violation then
    return jsonb_build_object('ok', false, 'error', 'try_again');  -- a second click at the same moment
  end;
  perform public.my_profile__log(m.staff_id, m.vendor_id, 'open_w9_form');
  perform public.tax_info__log_office('tax_info_link_created', m.vendor_id, m.staff_id);
  return jsonb_build_object('ok', true, 'path', '/tax-info/' || v_token);
end;
$$;
revoke all on function public.my_profile_open_w9_form() from public, anon;
grant execute on function public.my_profile_open_w9_form() to authenticated;

-- ── Office: link logins to payee / staff records ────────────────────────────
-- Account administrators only (can_administer_user_accounts(), the seats that
-- already manage logins). Returns every active login with its current link and
-- a SUGGESTION (never applied by itself): the one active staff record whose
-- contact email is exactly the login email and its one active payee record, or
-- else the one active payee record whose contact email is exactly the login
-- email. Also returns the active payee records to pick from (names only).
create or replace function public.my_profile_link_admin_list()
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
begin
  if auth.uid() is null or not public.can_administer_user_accounts() then
    raise exception 'Only an account administrator can link logins' using errcode = '42501';
  end if;
  return jsonb_build_object(
    'logins', coalesce((
      select jsonb_agg(jsonb_build_object(
        'user_id', u.id, 'email', u.email,
        'name', nullif(btrim(concat_ws(' ', u.first_name, u.last_name)), ''),
        'is_me', u.id = auth.uid(),
        'link', (select jsonb_build_object('vendor_id', l.vendor_id, 'vendor_name', coalesce(v.display_name, v.name),
                        'staff_id', l.staff_id, 'staff_name', nullif(btrim(concat_ws(' ', s.first_name, s.last_name)), ''),
                        'linked_at', l.linked_at)
                   from public.my_profile_link l join public.vendor v on v.id = l.vendor_id
                   left join public.staff s on s.id = l.staff_id
                  where l.user_id = u.id),
        'pending', (select jsonb_build_object('vendor_id', p.vendor_id, 'vendor_name', coalesce(v.display_name, v.name),
                        'staff_name', nullif(btrim(concat_ws(' ', s.first_name, s.last_name)), ''),
                        'requested_at', p.requested_at, 'requested_by_me', p.requested_by = auth.uid(),
                        'requested_by', (select nullif(btrim(concat_ws(' ', r.first_name, r.last_name)), '')
                                           from public.user_profile r where r.id = p.requested_by))
                   from public.my_profile_link_pending p join public.vendor v on v.id = p.vendor_id
                   left join public.staff s on s.id = p.staff_id
                  where p.user_id = u.id),
        'suggestion', public.my_profile__suggest(u.id))
        order by lower(coalesce(u.last_name, u.email)), lower(u.first_name))
      from public.user_profile u where u.is_active), '[]'::jsonb),
    'payees', coalesce((
      select jsonb_agg(jsonb_build_object(
        'vendor_id', v.id, 'name', coalesce(v.display_name, v.name),
        'staff_id', v.staff_id, 'staff_name', nullif(btrim(concat_ws(' ', s.first_name, s.last_name)), ''),
        'linked_user_id', (select l.user_id from public.my_profile_link l where l.vendor_id = v.id))
        order by lower(coalesce(v.display_name, v.name)))
      from public.vendor v left join public.staff s on s.id = v.staff_id
     where coalesce(v.is_active, true)), '[]'::jsonb));
end;
$$;
revoke all on function public.my_profile_link_admin_list() from public, anon;
grant execute on function public.my_profile_link_admin_list() to authenticated;

create or replace function public.my_profile__suggest(p_user uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_email text;
  v_staff uuid;
  v_vendor uuid;
  v_n int;
  v_name text;
  v_why text := 'same email';
begin
  select lower(btrim(email)), lower(regexp_replace(btrim(concat_ws(' ', first_name, last_name)), '\s+', ' ', 'g'))
    into v_email, v_name from public.user_profile where id = p_user;
  if exists (select 1 from public.my_profile_link where user_id = p_user) then
    return null;
  end if;
  -- Payee records mostly carry no email, so an exact full-name match to ONE
  -- active payee is also offered (never applied: an administrator still picks it
  -- and a second one approves).
  if coalesce(v_email, '') = '' or (
       not exists (select 1 from public.staff s where s.status = 'active' and lower(btrim(s.contact_email)) = v_email)
       and not exists (select 1 from public.vendor v where coalesce(v.is_active, true) and lower(btrim(v.contact_email)) = v_email)) then
    if coalesce(v_name, '') = '' or position(' ' in v_name) = 0 then return null; end if;
    select count(*), min(v.id::text)::uuid into v_n, v_vendor
      from public.vendor v
     where coalesce(v.is_active, true)
       and v_name in (lower(regexp_replace(btrim(v.name), '\s+', ' ', 'g')),
                      lower(regexp_replace(btrim(coalesce(v.display_name, '')), '\s+', ' ', 'g')));
    if v_n <> 1 then return null; end if;
    select v.staff_id into v_staff from public.vendor v where v.id = v_vendor;
    if exists (select 1 from public.my_profile_link where vendor_id = v_vendor or staff_id = v_staff) then
      return null;
    end if;
    return jsonb_build_object('vendor_id', v_vendor, 'staff_id', v_staff,
      'vendor_name', (select coalesce(display_name, name) from public.vendor where id = v_vendor),
      'staff_name', (select nullif(btrim(concat_ws(' ', first_name, last_name)), '') from public.staff where id = v_staff),
      'why', 'same name');
  end if;
  select count(*), min(s.id::text)::uuid into v_n, v_staff
    from public.staff s where s.status = 'active' and lower(btrim(s.contact_email)) = v_email;
  if v_n = 1 then
    select count(*), min(v.id::text)::uuid into v_n, v_vendor
      from public.vendor v where v.staff_id = v_staff and coalesce(v.is_active, true);
    if v_n <> 1 then return null; end if;
  elsif v_n = 0 then
    v_staff := null;
    select count(*), min(v.id::text)::uuid into v_n, v_vendor
      from public.vendor v where coalesce(v.is_active, true) and lower(btrim(v.contact_email)) = v_email;
    if v_n <> 1 then return null; end if;
    select v.staff_id into v_staff from public.vendor v where v.id = v_vendor;
  else
    return null;
  end if;
  if exists (select 1 from public.my_profile_link where vendor_id = v_vendor or staff_id = v_staff) then
    return null;
  end if;
  return jsonb_build_object('vendor_id', v_vendor, 'staff_id', v_staff,
    'vendor_name', (select coalesce(display_name, name) from public.vendor where id = v_vendor),
    'staff_name', (select nullif(btrim(concat_ws(' ', first_name, last_name)), '') from public.staff where id = v_staff),
    'why', 'same email');
end;
$$;
revoke all on function public.my_profile__suggest(uuid) from public, anon, authenticated;

-- Ask for a login's link (new or changed). It is NOT applied here: it waits in
-- my_profile_link_pending until a different administrator approves it with
-- my_profile_link_approve. The payee must be active and not linked to
-- another login. The staff record is always the payee's own (vendor.staff_id);
-- no other staff record can be paired with it.
create or replace function public.my_profile_link_set(p_user_id uuid, p_vendor_id uuid, p_staff_id uuid default null)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_staff uuid;
  v_vstaff uuid;
begin
  if auth.uid() is null or not public.can_administer_user_accounts() then
    raise exception 'Only an account administrator can link logins' using errcode = '42501';
  end if;
  if p_user_id = auth.uid() then
    return jsonb_build_object('ok', false, 'error', 'own_login');
  end if;
  if not exists (select 1 from public.user_profile where id = p_user_id and is_active) then
    return jsonb_build_object('ok', false, 'error', 'login_inactive');
  end if;
  select v.staff_id into v_vstaff from public.vendor v where v.id = p_vendor_id and coalesce(v.is_active, true);
  if not found then
    return jsonb_build_object('ok', false, 'error', 'payee_not_found');
  end if;
  -- The staff record is always the payee's own; a payee with none is linked with none.
  if p_staff_id is not null and p_staff_id is distinct from v_vstaff then
    return jsonb_build_object('ok', false, 'error', 'staff_mismatch');
  end if;
  v_staff := v_vstaff;
  if v_staff is not null and not exists (select 1 from public.staff where id = v_staff and status = 'active') then
    return jsonb_build_object('ok', false, 'error', 'staff_inactive');
  end if;
  if exists (select 1 from public.my_profile_link l where l.user_id <> p_user_id
              and (l.vendor_id = p_vendor_id or l.staff_id = v_staff)) then
    return jsonb_build_object('ok', false, 'error', 'already_linked');
  end if;
  if exists (select 1 from public.my_profile_link l where l.user_id = p_user_id and l.vendor_id = p_vendor_id) then
    return jsonb_build_object('ok', false, 'error', 'already_linked');
  end if;
  insert into public.my_profile_link_pending (user_id, vendor_id, staff_id, requested_by, requested_at)
  values (p_user_id, p_vendor_id, v_staff, auth.uid(), now())
  on conflict (user_id) do update
     set vendor_id = excluded.vendor_id, staff_id = excluded.staff_id,
         requested_by = excluded.requested_by, requested_at = excluded.requested_at;
  perform public.my_profile__log(v_staff, p_vendor_id, 'link_request', '{}', p_user_id);
  return jsonb_build_object('ok', true, 'pending', true);
end;
$$;
revoke all on function public.my_profile_link_set(uuid, uuid, uuid) from public, anon;
grant execute on function public.my_profile_link_set(uuid, uuid, uuid) to authenticated;

-- Approve (or decline) a waiting link. The approver must be a different
-- administrator from the one who asked, and not the login being linked. All
-- the checks are run again at approval.
create or replace function public.my_profile_link_approve(p_user_id uuid, p_approve boolean default true)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  p public.my_profile_link_pending%rowtype;
begin
  if auth.uid() is null or not public.can_administer_user_accounts() then
    raise exception 'Only an account administrator can link logins' using errcode = '42501';
  end if;
  select * into p from public.my_profile_link_pending where user_id = p_user_id for update;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'nothing_pending');
  end if;
  if p_user_id = auth.uid() then
    return jsonb_build_object('ok', false, 'error', 'own_login');
  end if;
  if not p_approve then
    delete from public.my_profile_link_pending where user_id = p_user_id;
    perform public.my_profile__log(p.staff_id, p.vendor_id, 'link_decline', '{}', p_user_id);
    return jsonb_build_object('ok', true, 'declined', true);
  end if;
  if p.requested_by = auth.uid() then
    return jsonb_build_object('ok', false, 'error', 'needs_second_admin');
  end if;
  if not exists (select 1 from public.user_profile where id = p_user_id and is_active) then
    return jsonb_build_object('ok', false, 'error', 'login_inactive');
  end if;
  if not exists (select 1 from public.vendor v where v.id = p.vendor_id and coalesce(v.is_active, true)
                  and v.staff_id is not distinct from p.staff_id) then
    return jsonb_build_object('ok', false, 'error', 'payee_not_found');
  end if;
  if p.staff_id is not null and not exists (select 1 from public.staff where id = p.staff_id and status = 'active') then
    return jsonb_build_object('ok', false, 'error', 'staff_inactive');
  end if;
  begin
    insert into public.my_profile_link (user_id, vendor_id, staff_id, linked_by, linked_at)
    values (p_user_id, p.vendor_id, p.staff_id, auth.uid(), now())
    on conflict (user_id) do update
       set vendor_id = excluded.vendor_id, staff_id = excluded.staff_id,
           linked_by = excluded.linked_by, linked_at = excluded.linked_at;
  exception when unique_violation then
    return jsonb_build_object('ok', false, 'error', 'already_linked');
  end;
  delete from public.my_profile_link_pending where user_id = p_user_id;
  perform public.my_profile__log(p.staff_id, p.vendor_id, 'link_set', '{}', p_user_id);
  return jsonb_build_object('ok', true);
end;
$$;
revoke all on function public.my_profile_link_approve(uuid, boolean) from public, anon;
grant execute on function public.my_profile_link_approve(uuid, boolean) to authenticated;

create or replace function public.my_profile_link_clear(p_user_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  l public.my_profile_link%rowtype;
begin
  if auth.uid() is null or not public.can_administer_user_accounts() then
    raise exception 'Only an account administrator can link logins' using errcode = '42501';
  end if;
  delete from public.my_profile_link_pending where user_id = p_user_id;
  delete from public.my_profile_link where user_id = p_user_id returning * into l;
  if l.user_id is not null then
    perform public.my_profile__log(l.staff_id, l.vendor_id, 'link_clear', '{}', p_user_id);
  end if;
  return jsonb_build_object('ok', true, 'cleared', l.user_id is not null);
end;
$$;
revoke all on function public.my_profile_link_clear(uuid) from public, anon;
grant execute on function public.my_profile_link_clear(uuid) to authenticated;
