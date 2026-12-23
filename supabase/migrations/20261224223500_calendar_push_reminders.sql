-- Calendar reminders as phone notifications (owner decision Dec 23 2026: "Let's try it #2").
--   A notification at the top of the phone (or computer) screen, the same kind any app sends, that arrives even when the
--   CRM is closed. It uses the standard Web Push system that phones and browsers already have: the person turns it on once
--   on each phone ("Turn on phone notifications" on the calendar), the phone hands the CRM an address to send to, and the
--   CRM sends to that address.
--   Who gets one: every person ON a calendar activity (their own, one Leadership put on their calendar, or one they
--   accepted). A request they have not answered, a declined request and a cancelled activity get nothing.
--   When: the morning of the activity (7:00 AM Pacific) and one hour before it starts.
--   What it says: the kind of activity, the time and the place. Never the title, the notes or a resident's name, because a
--   notification shows on a locked phone screen.
-- The sender is the edge function calendar-push (declared in supabase/config.toml), run every 5 minutes by pg_cron.
-- The Web Push signing key is made by that function on its first run and kept in Vault; it is never in this repository.
-- Tables keep row security on with no client grant; every read and write is one of the SECURITY DEFINER functions below.

-- ── 1. tables ─────────────────────────────────────────────────────────────────────────────────────────────────────────
-- one row per phone or browser that turned notifications on
create table if not exists public.push_subscription (
  id             uuid primary key default gen_random_uuid(),
  user_id        uuid not null references public.user_profile(id) on delete cascade,
  endpoint       text not null unique check (endpoint like 'https://%' and length(endpoint) <= 2000),
  p256dh         text not null check (length(p256dh) between 20 and 200),
  auth           text not null check (length(auth) between 8 and 100),
  user_agent     text check (user_agent is null or length(user_agent) <= 400),
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  last_sent_at   timestamptz,
  fail_count     integer not null default 0,
  disabled_at    timestamptz            -- the phone said it no longer takes this address, or it failed 5 times in a row
);
create index if not exists push_subscription_user_idx on public.push_subscription (user_id) where disabled_at is null;
alter table public.push_subscription enable row level security;
revoke all on public.push_subscription from public, anon, authenticated;
grant all on public.push_subscription to service_role;
comment on table public.push_subscription is
  'Phones / browsers that turned on calendar notifications (20261224223500). Written only by push_subscribe / push_unsubscribe and calendar_push_record.';

-- one row per reminder sent, so a reminder goes out once; a moved activity (new start) gets new reminders
create table if not exists public.calendar_push_sent (
  entry_id    uuid not null references public.calendar_entry(id) on delete cascade,
  user_id     uuid not null references public.user_profile(id) on delete cascade,
  kind        text not null check (kind in ('morning', 'hour')),
  starts_at   timestamptz not null,
  sent_at     timestamptz not null default now(),
  devices     integer not null default 0,
  delivered   integer not null default 0,
  primary key (entry_id, user_id, kind, starts_at)
);
alter table public.calendar_push_sent enable row level security;
revoke all on public.calendar_push_sent from public, anon, authenticated;
grant all on public.calendar_push_sent to service_role;
comment on table public.calendar_push_sent is
  'Calendar reminders already sent (20261224223500). Written only by calendar_push_claim / calendar_push_record.';

-- ── 2. the signing key (Vault) ────────────────────────────────────────────────────────────────────────────────────────
-- service role only: the edge function reads the key pair, or stores the one it made on its first run
create or replace function public.push_vapid_get() returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  select case when pub is null or priv is null then null else jsonb_build_object('public', pub, 'private', priv) end
    from (select (select decrypted_secret from vault.decrypted_secrets where name = 'web_push_vapid_public')  as pub,
                 (select decrypted_secret from vault.decrypted_secrets where name = 'web_push_vapid_private') as priv) k
$$;
revoke all on function public.push_vapid_get() from public, anon, authenticated;
grant execute on function public.push_vapid_get() to service_role;

-- stores a key pair only when none is stored yet (two first runs at once keep the first); returns the stored pair
create or replace function public.push_vapid_init(p_public text, p_private text) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_id uuid;
begin
  if coalesce(length(p_public), 0) < 20 or coalesce(length(p_private), 0) < 20 then
    raise exception 'push_vapid_init: key missing' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtext('web_push_vapid'));
  if public.push_vapid_get() is null then
    -- (half a pair, from a run that stopped between the two writes, is overwritten so both halves always match)
    select id into v_id from vault.secrets where name = 'web_push_vapid_public';
    if v_id is null then
      perform vault.create_secret(p_public, 'web_push_vapid_public', 'Calendar phone notifications: public key (calendar-push)');
    else
      perform vault.update_secret(v_id, p_public);
    end if;
    v_id := null;
    select id into v_id from vault.secrets where name = 'web_push_vapid_private';
    if v_id is null then
      perform vault.create_secret(p_private, 'web_push_vapid_private', 'Calendar phone notifications: signing key (calendar-push)');
    else
      perform vault.update_secret(v_id, p_private);
    end if;
  end if;
  return public.push_vapid_get();
end
$$;
revoke all on function public.push_vapid_init(text, text) from public, anon, authenticated;
grant execute on function public.push_vapid_init(text, text) to service_role;

-- ── 3. the phone sign-up (signed-in users) ────────────────────────────────────────────────────────────────────────────
-- who may turn it on: anyone who can open the calendar (an active calendar seat)
create or replace function public.push__can_use(p_uid uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select p_uid is not null
     and exists (select 1 from public.user_profile up where up.id = p_uid and coalesce(up.is_active, false))
     and public.calendar__is_seat(p_uid)
$$;
revoke all on function public.push__can_use(uuid) from public, anon, authenticated;

-- the key the phone needs to sign up, and how many of the caller's phones are on
create or replace function public.push_status() returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  v_me uuid := auth.uid();
  v_k  jsonb;
begin
  if not public.push__can_use(v_me) then
    raise exception 'Calendar notifications are not available for your role.' using errcode = '42501';
  end if;
  v_k := public.push_vapid_get();
  return jsonb_build_object(
    'ok', true,
    'public_key', v_k->>'public',
    'devices', (select count(*) from public.push_subscription where user_id = v_me and disabled_at is null));
end
$$;
revoke all on function public.push_status() from public, anon;
grant execute on function public.push_status() to authenticated;

create or replace function public.push_subscribe(p_endpoint text, p_p256dh text, p_auth text, p_user_agent text default null)
returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_me uuid := auth.uid();
begin
  if not public.push__can_use(v_me) then
    raise exception 'Calendar notifications are not available for your role.' using errcode = '42501';
  end if;
  if p_endpoint is null or p_endpoint not like 'https://%' or length(p_endpoint) > 2000
     or coalesce(length(p_p256dh), 0) not between 20 and 200 or coalesce(length(p_auth), 0) not between 8 and 100 then
    return jsonb_build_object('ok', false, 'code', 'invalid', 'error', 'This phone did not give a usable notification address.');
  end if;
  if (select count(*) from public.push_subscription where user_id = v_me and disabled_at is null and endpoint <> p_endpoint) >= 10 then
    return jsonb_build_object('ok', false, 'code', 'too_many', 'error', 'Notifications are on for 10 phones or browsers already. Turn one off first.');
  end if;
  -- the same phone signing up again (or a shared phone now used by someone else) moves to the caller
  insert into public.push_subscription (user_id, endpoint, p256dh, auth, user_agent)
  values (v_me, p_endpoint, p_p256dh, p_auth, left(p_user_agent, 400))
  on conflict (endpoint) do update
     set user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth, user_agent = excluded.user_agent,
         updated_at = now(), fail_count = 0, disabled_at = null;
  return jsonb_build_object('ok', true,
    'devices', (select count(*) from public.push_subscription where user_id = v_me and disabled_at is null));
end
$$;
revoke all on function public.push_subscribe(text, text, text, text) from public, anon;
grant execute on function public.push_subscribe(text, text, text, text) to authenticated;

-- turns this phone off (only the caller's own)
create or replace function public.push_unsubscribe(p_endpoint text) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_me uuid := auth.uid();
begin
  if v_me is null then
    raise exception 'Not signed in.' using errcode = '42501';
  end if;
  delete from public.push_subscription where endpoint = p_endpoint and user_id = v_me;
  return jsonb_build_object('ok', true,
    'devices', (select count(*) from public.push_subscription where user_id = v_me and disabled_at is null));
end
$$;
revoke all on function public.push_unsubscribe(text) from public, anon;
grant execute on function public.push_unsubscribe(text) to authenticated;

-- ── 4. what to send (service role only) ───────────────────────────────────────────────────────────────────────────────
create or replace function public.calendar__push_kind_label(p_kind text) returns text
language sql immutable set search_path = public, pg_temp as $$
  select case p_kind
    when 'caregiver_training' then 'Caregiver training'  when 'resident_visit' then 'Resident visit'
    when 'doctor_appointment' then 'Doctor''s appointment' when 'doctor_call' then 'Doctor call'
    when 'meeting' then 'Meeting' when 'purchasing' then 'Purchasing' when 'admin_work' then 'Admin work'
    else 'Activity' end
$$;
revoke all on function public.calendar__push_kind_label(text) from public, anon, authenticated;

-- Reminders due now. 'morning': the activity's day from 7:00 AM Pacific, when it starts after 8:00 AM, more than an hour
-- from now, and the person was on it before 7:00 that morning (someone who just added it knows). 'hour': from one hour
-- before the start until the start, when the person was on it more than an hour before the start. Only people whose
-- response is 'accepted', on an activity that is not cancelled, who are still active calendar seats with at least one
-- phone on. Not sent before: calendar_push_sent (a moved activity gets new reminders).
create or replace function public.calendar_push_due(p_now timestamptz default now(), p_limit integer default 200)
returns table (entry_id uuid, user_id uuid, kind text, starts_at timestamptz, title text, body text, url text, devices jsonb)
language sql stable security definer set search_path = public, pg_temp as $$
  with cand as (
    select e.*, cp.user_id as uid, cp.added_at, cp.responded_at,
           (e.starts_at at time zone 'America/Los_Angeles') as local_start,
           (p_now at time zone 'America/Los_Angeles') as local_now
      from public.calendar_entry e
      join public.calendar_entry_person cp on cp.entry_id = e.id and cp.response = 'accepted'
     where e.cancelled_at is null
       and e.starts_at > p_now and e.starts_at <= p_now + interval '18 hours'
  ), due as (
    select c.*, 'morning'::text as rkind from cand c
     where c.local_start::date = c.local_now::date
       and c.local_now::time >= time '07:00' and c.local_start::time >= time '08:00'
       and c.starts_at > p_now + interval '1 hour'
       and greatest(c.added_at, coalesce(c.responded_at, c.added_at)) < (c.local_start::date + time '07:00') at time zone 'America/Los_Angeles'
    union all
    select c.*, 'hour'::text from cand c
     where c.starts_at <= p_now + interval '1 hour'
       and greatest(c.added_at, coalesce(c.responded_at, c.added_at)) < c.starts_at - interval '1 hour'
  )
  select d.id, d.uid, d.rkind, d.starts_at,
         public.calendar__push_kind_label(d.kind)
           || case when d.rkind = 'hour' then ' in 1 hour' else ' today' end,
         'Starts at ' || ltrim(to_char(d.local_start, 'HH12:MI AM'), '0')
           || coalesce(' · ' || nullif(btrim(coalesce(d.location_name,
                (select regexp_replace(f.name, '^#\d+\s*', '') from public.facility f where f.id = coalesce(d.location_facility_id, d.facility_id)))), ''), ''),
         '/my-calendar?date=' || to_char(d.local_start::date, 'YYYY-MM-DD'),
         (select jsonb_agg(jsonb_build_object('id', s.id, 'endpoint', s.endpoint, 'p256dh', s.p256dh, 'auth', s.auth))
            from public.push_subscription s where s.user_id = d.uid and s.disabled_at is null)
    from due d
   where public.push__can_use(d.uid)
     and exists (select 1 from public.push_subscription s where s.user_id = d.uid and s.disabled_at is null)
     and not exists (select 1 from public.calendar_push_sent ps
                      where ps.entry_id = d.id and ps.user_id = d.uid and ps.kind = d.rkind and ps.starts_at = d.starts_at)
   order by d.starts_at
   limit greatest(1, least(coalesce(p_limit, 200), 500))
$$;
revoke all on function public.calendar_push_due(timestamptz, integer) from public, anon, authenticated;
grant execute on function public.calendar_push_due(timestamptz, integer) to service_role;

-- claims one reminder before it is sent (true = this run sends it; false = another run already did)
create or replace function public.calendar_push_claim(p_entry uuid, p_user uuid, p_kind text, p_starts_at timestamptz)
returns boolean
language plpgsql security definer set search_path = public, pg_temp as $$
declare n integer;
begin
  insert into public.calendar_push_sent (entry_id, user_id, kind, starts_at)
  values (p_entry, p_user, p_kind, p_starts_at) on conflict do nothing;
  get diagnostics n = row_count;
  return n = 1;
end
$$;
revoke all on function public.calendar_push_claim(uuid, uuid, text, timestamptz) from public, anon, authenticated;
grant execute on function public.calendar_push_claim(uuid, uuid, text, timestamptz) to service_role;

-- records how each phone answered: [{id, status}] (2xx = delivered; 404 / 410 = that address is gone; other = a failure)
create or replace function public.calendar_push_record(p_entry uuid, p_user uuid, p_kind text, p_starts_at timestamptz, p_results jsonb)
returns void
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if p_entry is not null then
    update public.calendar_push_sent
       set devices = coalesce(jsonb_array_length(p_results), 0),
           delivered = (select count(*) from jsonb_array_elements(coalesce(p_results, '[]')) r where (r->>'status')::int between 200 and 299)
     where entry_id = p_entry and user_id = p_user and kind = p_kind and starts_at = p_starts_at;
  end if;
  update public.push_subscription s
     set last_sent_at = case when r.st between 200 and 299 then now() else s.last_sent_at end,
         fail_count   = case when r.st between 200 and 299 then 0 else s.fail_count + 1 end,
         disabled_at  = case when r.st in (404, 410) or (r.st not between 200 and 299 and s.fail_count + 1 >= 5) then now()
                             else s.disabled_at end,
         updated_at   = now()
    from (select (x->>'id')::uuid as id, coalesce((x->>'status')::int, 0) as st
            from jsonb_array_elements(coalesce(p_results, '[]')) x) r
   where s.id = r.id;
end
$$;
revoke all on function public.calendar_push_record(uuid, uuid, text, timestamptz, jsonb) from public, anon, authenticated;
grant execute on function public.calendar_push_record(uuid, uuid, text, timestamptz, jsonb) to service_role;

-- the caller's own phones, for "Send a test notification" (the edge function asks with the caller's id)
create or replace function public.push_devices_of(p_user uuid) returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', s.id, 'endpoint', s.endpoint, 'p256dh', s.p256dh, 'auth', s.auth)), '[]'::jsonb)
    from public.push_subscription s where s.user_id = p_user and s.disabled_at is null and public.push__can_use(p_user)
$$;
revoke all on function public.push_devices_of(uuid) from public, anon, authenticated;
grant execute on function public.push_devices_of(uuid) to service_role;

-- ── 5. every 5 minutes ────────────────────────────────────────────────────────────────────────────────────────────────
-- The token is read from Vault at run time and never written here. The Authorization header only gets the request past
-- the gateway's verify_jwt; calendar-push accepts the scheduled run only on body.cron_token = its CRON_TOKEN.
do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    if exists (select 1 from cron.job where jobname = 'calendar-push-reminders') then
      perform cron.unschedule('calendar-push-reminders');
    end if;
    perform cron.schedule('calendar-push-reminders', '*/5 * * * *', $cmd$
  select net.http_post(
    url := 'https://ntkmjjfjlipdqxkykrtw.supabase.co/functions/v1/calendar-push',
    headers := jsonb_build_object('Content-Type','application/json','Authorization','Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name='service_role_key')),
    body := jsonb_build_object('action', 'send_due',
                               'cron_token', (select decrypted_secret from vault.decrypted_secrets where name='timesheet_cron_token')),
    timeout_milliseconds := 60000);
$cmd$);
  end if;
end
$$;

notify pgrst, 'reload schema';
