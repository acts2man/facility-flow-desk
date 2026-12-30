-- My Profile (part 1): a signed-in person sees and updates their OWN contact
-- details and mailing address, sees whether their tax info is complete (last 4
-- only), and opens their own W-9 form. Built on the W-9 link tables of
-- 20261231124500_tax_info_request_links.sql (a tax ID still goes through
-- tax_info_portal_submit, so a first-time tax ID waits for the office).
--
-- Who is "me": the login is linked to ONE active staff row. The first time, the
-- link is made only when exactly one active staff row has the login's email as
-- its contact email and no other login is linked to it; after that the stored
-- link is used, so changing the contact email does not move it. No link = the
-- page says to ask the office; nothing else is shown.
--
-- Access: every function is SECURITY DEFINER, reads the REAL auth.uid(), and
-- touches only that person's own staff row and their own payee (vendor) rows.
-- Tables: RLS on, no policy, no client grant. Every view and save is logged.

create table if not exists public.my_profile_link (
  user_id    uuid primary key,
  staff_id   uuid not null unique references public.staff(id),
  linked_at  timestamptz not null default now()
);

create table if not exists public.my_profile_event (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid not null,
  staff_id   uuid,
  action     text not null check (action in ('view','save_contact','open_w9_form','refused')),
  fields     text[] not null default '{}',
  created_at timestamptz not null default now()
);
create index if not exists ix_my_profile_event_user on public.my_profile_event (user_id, created_at desc);

alter table public.my_profile_link  enable row level security;
alter table public.my_profile_event enable row level security;
revoke all on public.my_profile_link  from public, anon, authenticated;
revoke all on public.my_profile_event from public, anon, authenticated;
revoke truncate, references, trigger on public.my_profile_link  from authenticated;
revoke truncate, references, trigger on public.my_profile_event from authenticated;

-- ── Internal: my staff id (links on first use) ──────────────────────────────
create or replace function public.my_profile__staff_id()
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_uid   uuid := auth.uid();
  v_email text;
  v_staff uuid;
  v_n     int;
begin
  if v_uid is null then
    return null;
  end if;
  if not exists (select 1 from public.user_profile where id = v_uid and is_active) then
    return null;
  end if;
  select l.staff_id into v_staff
    from public.my_profile_link l join public.staff s on s.id = l.staff_id
   where l.user_id = v_uid and s.status = 'active';
  if v_staff is not null then
    return v_staff;
  end if;
  if exists (select 1 from public.my_profile_link where user_id = v_uid) then
    return null;  -- linked to a staff row that is no longer active
  end if;
  select lower(btrim(email)) into v_email from public.user_profile where id = v_uid;
  if coalesce(v_email, '') = '' then
    return null;
  end if;
  select count(*), min(s.id::text)::uuid into v_n, v_staff
    from public.staff s
   where s.status = 'active' and lower(btrim(s.contact_email)) = v_email;
  if v_n <> 1 or exists (select 1 from public.my_profile_link where staff_id = v_staff) then
    return null;
  end if;
  insert into public.my_profile_link (user_id, staff_id) values (v_uid, v_staff)
  on conflict do nothing;
  return (select staff_id from public.my_profile_link where user_id = v_uid);
end;
$$;
revoke all on function public.my_profile__staff_id() from public, anon, authenticated;

-- My payee record: the one with a tax ID on file first, then the oldest.
create or replace function public.my_profile__vendor_id(p_staff uuid)
returns uuid
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select v.id from public.vendor v
   where v.staff_id = p_staff and coalesce(v.is_active, true)
   order by (coalesce(v.tax_id_last4, '') <> '') desc, v.created_at nulls last, v.id
   limit 1
$$;
revoke all on function public.my_profile__vendor_id(uuid) from public, anon, authenticated;

create or replace function public.my_profile__log(p_staff uuid, p_action text, p_fields text[] default '{}')
returns void
language sql
security definer
set search_path = public, pg_temp
as $$
  insert into public.my_profile_event (user_id, staff_id, action, fields)
  values (auth.uid(), p_staff, p_action, coalesce(p_fields, '{}'));
$$;
revoke all on function public.my_profile__log(uuid, text, text[]) from public, anon, authenticated;

-- ── Read my profile ─────────────────────────────────────────────────────────
-- Returns only the person's own: name, contact phone and email, mailing
-- address, tax ID type + last 4, W-9 on file, and what is still missing.
create or replace function public.my_profile_get()
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_staff   uuid := public.my_profile__staff_id();
  s         public.staff%rowtype;
  v         public.vendor%rowtype;
  v_missing text[] := '{}';
  v_pending boolean := false;
begin
  if auth.uid() is null then
    raise exception 'Not signed in' using errcode = '42501';
  end if;
  if v_staff is null then
    return jsonb_build_object('linked', false);
  end if;
  select * into s from public.staff where id = v_staff;
  select * into v from public.vendor where id = public.my_profile__vendor_id(v_staff);
  v_pending := v.id is not null and exists (
    select 1 from public.tax_info_submission t
     where t.vendor_id = v.id and t.outcome = 'needs_review' and t.reviewed_at is null);

  if coalesce(btrim(s.contact_phone), '') = '' then v_missing := array_append(v_missing, 'phone'); end if;
  if coalesce(btrim(s.contact_email), '') = '' then v_missing := array_append(v_missing, 'email'); end if;
  if v.id is not null then
    if coalesce(btrim(v.address_street), '') = '' or coalesce(btrim(v.address_city), '') = ''
       or coalesce(btrim(v.address_state), '') = '' or coalesce(btrim(v.address_zip), '') = '' then
      v_missing := array_append(v_missing, 'address');
    end if;
    if not v_pending then
      if coalesce(v.tax_id_last4, '') = '' then v_missing := array_append(v_missing, 'tax_id'); end if;
      if coalesce(btrim(v.legal_name), '') = '' then v_missing := array_append(v_missing, 'legal_name'); end if;
      if not coalesce(v.w9_on_file, false) then v_missing := array_append(v_missing, 'w9'); end if;
    end if;
  end if;

  perform public.my_profile__log(v_staff, 'view');
  return jsonb_build_object(
    'linked', true,
    'first_name', s.first_name, 'last_name', s.last_name,
    'phone', s.contact_phone, 'email', s.contact_email,
    'has_payee', v.id is not null,
    'address', case when v.id is null then null else jsonb_build_object(
      'street', v.address_street, 'city', v.address_city, 'state', v.address_state, 'zip', v.address_zip) end,
    'tax', case when v.id is null then null else jsonb_build_object(
      'type', nullif(v.tax_id_type, ''), 'last4', nullif(v.tax_id_last4, ''),
      'legal_name_on_file', coalesce(btrim(v.legal_name), '') <> '',
      'w9_on_file', coalesce(v.w9_on_file, false), 'waiting_for_office', v_pending) end,
    'missing', to_jsonb(v_missing));
end;
$$;
revoke all on function public.my_profile_get() from public, anon;
grant execute on function public.my_profile_get() to authenticated;

-- ── Save my contact details and mailing address ─────────────────────────────
-- Null = leave as is. Phone: 10 US digits. Email must not be another active
-- staff member's. The address goes on the person's own payee rows (it is the
-- 1099 mailing address).
create or replace function public.my_profile_save_contact(
  p_phone text default null, p_email text default null,
  p_street text default null, p_city text default null, p_state text default null, p_zip text default null)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_staff  uuid := public.my_profile__staff_id();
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
  if v_staff is null then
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
    if exists (select 1 from public.staff o where o.id <> v_staff and o.status = 'active'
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
    if public.my_profile__vendor_id(v_staff) is null then
      return jsonb_build_object('ok', false, 'error', 'no_payee_record');
    end if;
  end if;

  if v_phone is not null then
    update public.staff set contact_phone = v_phone where id = v_staff;
    v_fields := array_append(v_fields, 'phone');
  end if;
  if v_email is not null then
    update public.staff set contact_email = v_email where id = v_staff;
    v_fields := array_append(v_fields, 'email');
  end if;
  if v_addr then
    update public.vendor
       set address_street = btrim(p_street), address_city = btrim(p_city),
           address_state = v_state, address_zip = v_zip
     where staff_id = v_staff and coalesce(is_active, true);
    v_fields := array_append(v_fields, 'address');
  end if;
  perform public.my_profile__log(v_staff, 'save_contact', v_fields);
  return jsonb_build_object('ok', true, 'saved', to_jsonb(v_fields));
end;
$$;
revoke all on function public.my_profile_save_contact(text, text, text, text, text, text) from public, anon;
grant execute on function public.my_profile_save_contact(text, text, text, text, text, text) to authenticated;

-- ── Open my own W-9 form ────────────────────────────────────────────────────
-- Makes a one-time W-9 link (good for 1 day) for the person's own payee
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
  v_staff  uuid := public.my_profile__staff_id();
  v_vendor uuid;
  v_token  text;
begin
  if auth.uid() is null then
    raise exception 'Not signed in' using errcode = '42501';
  end if;
  if v_staff is null then
    return jsonb_build_object('ok', false, 'error', 'not_linked');
  end if;
  v_vendor := public.my_profile__vendor_id(v_staff);
  if v_vendor is null then
    return jsonb_build_object('ok', false, 'error', 'no_payee_record');
  end if;
  if exists (select 1 from public.tax_info_submission t
              where t.vendor_id = v_vendor and t.outcome = 'needs_review' and t.reviewed_at is null) then
    return jsonb_build_object('ok', false, 'error', 'waiting_for_office');
  end if;

  update public.tax_info_request
     set revoked_at = now(), revoked_by = auth.uid(), revoke_reason = 'replaced: the person opened the form from My Profile'
   where vendor_id = v_vendor and submitted_at is null and revoked_at is null;

  v_token := encode(extensions.gen_random_bytes(24), 'hex');
  insert into public.tax_info_request (vendor_id, staff_id, token_hash, created_by, expires_at)
  values (v_vendor, v_staff, encode(extensions.digest(v_token, 'sha256'), 'hex'), auth.uid(),
          now() + interval '1 day');
  perform public.my_profile__log(v_staff, 'open_w9_form');
  perform public.tax_info__log_office('tax_info_link_created', v_vendor, v_staff);
  return jsonb_build_object('ok', true, 'path', '/tax-info/' || v_token);
end;
$$;
revoke all on function public.my_profile_open_w9_form() from public, anon;
grant execute on function public.my_profile_open_w9_form() to authenticated;
