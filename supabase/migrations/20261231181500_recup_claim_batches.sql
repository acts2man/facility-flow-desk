-- ─────────────────────────────────────────────────────────────────────────────
-- Anthem Recuperative Care: claim batches (837P file download). Owner request 2026-12-30 ("sure if it doesn't hurt
-- anything"), steps 1 and 2 only: gather and check the approved days, then a second person reviews the batch and it
-- is downloaded as ONE 837P file to upload by hand in Availity. Nothing is sent anywhere from the CRM.
--
-- What it does NOT touch: invoice generation, billing profiles, accounting_invoice / accounting_payment, the billing
-- schedule, Stripe, any cron job. It reads recup_track / recup_authorization / lead and writes only its own tables.
--
-- OFF by default: recup_claim_setting 'enabled' is seeded 'false' (on conflict do nothing, so a re-apply never turns
-- it on). While off, a batch cannot be created. A file is a TEST file (ISA15 = 'T') unless 'usage' is 'P', and 'P' is
-- refused while any required identifier (submitter, receiver, payer id, billing NPI / TIN / address, ...) is blank.
-- Those identifiers are NOT in this file: they come from Availity / Anthem's EDI guide and are typed in by an
-- executive on the screen.
--
-- Day rules (one claim line per date of service, 1 unit, T2033 U6, from the Dec 23 Care Central call):
--   a day is billable when it is on/after the move-in date, before the discharge date (the discharge day itself only
--   when 'bill_discharge_day' = 'true'), not after today (Pacific), inside an APPROVED authorization that has an
--   authorization number, not already on a live batch line, inside the timely-filing window (180 days), and the
--   member has a member ID, date of birth and a diagnosis code. Every other day in the period is listed with why.
--   A partial unique index makes the same member + day impossible on two live lines.
--
-- Access: public.can_use_recup_claims() = the Check Deposits seats (accounting manager, office manager, executive
-- director, app manager, primary or backup role). Settings: is_exec() only. The reviewer must be a different person
-- from the one who built the batch. Every read that returns member details writes recup_claim_access_log.
-- All tables RLS on with no client grant; every entry point is SECURITY DEFINER, PUBLIC and anon revoked.
-- ─────────────────────────────────────────────────────────────────────────────

-- ── 1. access ───────────────────────────────────────────────────────────────
create or replace function public.can_use_recup_claims()
returns boolean language sql stable security definer set search_path = public, pg_temp
as $$ select public.can_use_check_deposits(); $$;
revoke all on function public.can_use_recup_claims() from public, anon;
grant execute on function public.can_use_recup_claims() to authenticated;

create or replace function public.recup_claim_assert_seat()
returns void language plpgsql stable security definer set search_path = public, pg_temp
as $$
begin
  if auth.uid() is null or not public.can_use_recup_claims() then
    raise exception 'Only accounting, the office manager or an executive may use Anthem claim batches.'
      using errcode = '42501';
  end if;
end;
$$;
revoke all on function public.recup_claim_assert_seat() from public, anon, authenticated;


-- ── 2. settings ─────────────────────────────────────────────────────────────
create table if not exists public.recup_claim_setting (
  key         text primary key,
  value       text,
  updated_at  timestamptz not null default now(),
  updated_by  uuid references public.user_profile(id) on delete set null
);
alter table public.recup_claim_setting enable row level security;
revoke all on table public.recup_claim_setting from public, anon, authenticated;

insert into public.recup_claim_setting (key, value) values
  ('enabled', 'false'), ('usage', 'T'),
  ('procedure_code', 'T2033'), ('procedure_modifier', 'U6'), ('daily_rate', '213.37'),
  ('billing_taxonomy', '385H00000X'), ('claim_filing_code', 'MC'), ('timely_filing_days', '180'),
  ('bill_discharge_day', 'false'),
  ('submitter_name', null), ('submitter_id', null), ('receiver_name', null), ('receiver_id', null),
  ('payer_name', null), ('payer_id', null),
  ('billing_name', null), ('billing_npi', null), ('billing_tin', null),
  ('billing_address1', null), ('billing_city', null), ('billing_state', null), ('billing_zip', null),
  ('contact_name', null), ('contact_phone', null), ('place_of_service', null)
on conflict (key) do nothing;

-- The keys a production file cannot go out without. Twin: REQUIRED_SETTINGS in src/lib/recupClaims.js.
create or replace function public.recup_claim_required_keys()
returns text[] language sql immutable set search_path = public, pg_temp
as $$ select array['submitter_name','submitter_id','receiver_name','receiver_id','payer_name','payer_id',
                   'billing_name','billing_npi','billing_tin','billing_address1','billing_city','billing_state',
                   'billing_zip','contact_name','contact_phone','place_of_service','procedure_code','daily_rate',
                   'billing_taxonomy','claim_filing_code']; $$;
revoke all on function public.recup_claim_required_keys() from public, anon, authenticated;

create or replace function public.recup_claim_setting_value(p_key text)
returns text language sql stable security definer set search_path = public, pg_temp
as $$ select nullif(btrim(value), '') from public.recup_claim_setting where key = p_key; $$;
revoke all on function public.recup_claim_setting_value(text) from public, anon, authenticated;

create or replace function public.recup_claim_missing_settings()
returns text[] language sql stable security definer set search_path = public, pg_temp
as $$
  select coalesce(array_agg(k order by k), '{}')
    from unnest(public.recup_claim_required_keys()) k
   where public.recup_claim_setting_value(k) is null;
$$;
revoke all on function public.recup_claim_missing_settings() from public, anon, authenticated;

create or replace function public.recup_claim_settings()
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp
as $$
begin
  perform public.recup_claim_assert_seat();
  return jsonb_build_object(
    'settings', coalesce((select jsonb_object_agg(key, value) from public.recup_claim_setting), '{}'::jsonb),
    'missing', to_jsonb(public.recup_claim_missing_settings()),
    'can_edit', public.is_exec(),
    'today', (now() at time zone 'America/Los_Angeles')::date);
end;
$$;
revoke all on function public.recup_claim_settings() from public, anon;
grant execute on function public.recup_claim_settings() to authenticated;

create or replace function public.recup_claim_setting_save(p_key text, p_value text)
returns jsonb language plpgsql volatile security definer set search_path = public, pg_temp
as $$
declare v text := nullif(btrim(p_value), '');
begin
  perform public.recup_claim_assert_seat();
  if not public.is_exec() then
    raise exception 'Only an executive may change claim settings.' using errcode = '42501';
  end if;
  if not exists (select 1 from public.recup_claim_setting where key = p_key) then
    raise exception 'Unknown claim setting.' using errcode = '22023';
  end if;
  if v is not null and v ~ '[*~:^|]' then
    raise exception 'A claim setting cannot contain * ~ : ^ or |.' using errcode = '22023';
  end if;
  if p_key in ('enabled', 'bill_discharge_day') and coalesce(v, '') not in ('true', 'false') then
    raise exception 'Use true or false.' using errcode = '22023';
  end if;
  if p_key = 'usage' then
    if coalesce(v, '') not in ('T', 'P') then
      raise exception 'Usage is T (test) or P (production).' using errcode = '22023';
    end if;
    if v = 'P' and cardinality(public.recup_claim_missing_settings()) > 0 then
      raise exception 'Fill in every required setting before production files: %',
        array_to_string(public.recup_claim_missing_settings(), ', ') using errcode = '22023';
    end if;
  end if;
  if p_key = 'billing_npi' and v is not null and v !~ '^\d{10}$' then
    raise exception 'The NPI is 10 digits.' using errcode = '22023';
  end if;
  if p_key = 'billing_tin' and v is not null and v !~ '^\d{9}$' then
    raise exception 'The tax ID is 9 digits, no dash.' using errcode = '22023';
  end if;
  if p_key = 'billing_zip' and v is not null and v !~ '^\d{9}$' then
    raise exception 'The billing ZIP must be the 9-digit ZIP+4, no dash.' using errcode = '22023';
  end if;
  if p_key = 'billing_state' and v is not null and v !~ '^[A-Z]{2}$' then
    raise exception 'Use the 2-letter state.' using errcode = '22023';
  end if;
  if p_key = 'daily_rate' and v is not null and v !~ '^\d+(\.\d{1,2})?$' then
    raise exception 'The daily rate is a dollar amount.' using errcode = '22023';
  end if;
  if p_key = 'timely_filing_days' and coalesce(v, '') !~ '^\d{1,3}$' then
    raise exception 'Timely filing is a number of days.' using errcode = '22023';
  end if;
  if p_key = 'contact_phone' and v is not null and v !~ '^\d{10}$' then
    raise exception 'The contact phone is 10 digits.' using errcode = '22023';
  end if;
  update public.recup_claim_setting set value = v, updated_at = now(), updated_by = public.effective_actor_uuid()
   where key = p_key;
  -- A required key emptied while usage is P drops the file back to test.
  if cardinality(public.recup_claim_missing_settings()) > 0 then
    update public.recup_claim_setting set value = 'T' where key = 'usage' and value = 'P';
  end if;
  return public.recup_claim_settings();
end;
$$;
revoke all on function public.recup_claim_setting_save(text, text) from public, anon;
grant execute on function public.recup_claim_setting_save(text, text) to authenticated;


-- ── 3. member claim details (diagnosis codes) ───────────────────────────────
create table if not exists public.recup_claim_member (
  track_id         uuid primary key references public.recup_track(id) on delete cascade,
  diagnosis_codes  text[] not null default '{}',
  updated_at       timestamptz not null default now(),
  updated_by       uuid references public.user_profile(id) on delete set null,
  constraint recup_claim_member_dx_check check (cardinality(diagnosis_codes) <= 12)
);
alter table public.recup_claim_member enable row level security;
revoke all on table public.recup_claim_member from public, anon, authenticated;

create or replace function public.recup_claim_member_save(p_track_id uuid, p_codes text[])
returns jsonb language plpgsql volatile security definer set search_path = public, pg_temp
as $$
declare v_codes text[];
begin
  perform public.recup_claim_assert_seat();
  if not exists (select 1 from public.recup_track where id = p_track_id) then
    raise exception 'No Recuperative Care stay with that id.' using errcode = '22023';
  end if;
  select coalesce(array_agg(c order by o), '{}') into v_codes
    from (select upper(replace(btrim(x), '.', '')) as c, min(o) as o
            from unnest(coalesce(p_codes, '{}')) with ordinality u(x, o)
           where btrim(x) <> '' group by 1) s;
  if cardinality(v_codes) > 12 then
    raise exception 'A claim holds at most 12 diagnosis codes.' using errcode = '22023';
  end if;
  if exists (select 1 from unnest(v_codes) c where c !~ '^[A-Z][0-9][0-9A-Z]{1,5}$') then
    raise exception 'Use ICD-10 codes like Z59.01 or I10.' using errcode = '22023';
  end if;
  insert into public.recup_claim_member (track_id, diagnosis_codes, updated_by)
  values (p_track_id, v_codes, public.effective_actor_uuid())
  on conflict (track_id) do update set diagnosis_codes = excluded.diagnosis_codes, updated_at = now(),
                                       updated_by = excluded.updated_by;
  return jsonb_build_object('ok', true, 'diagnosis_codes', to_jsonb(v_codes));
end;
$$;
revoke all on function public.recup_claim_member_save(uuid, text[]) from public, anon;
grant execute on function public.recup_claim_member_save(uuid, text[]) to authenticated;


-- ── 4. batches, lines, access log ───────────────────────────────────────────
create sequence if not exists public.recup_claim_interchange_seq minvalue 1 maxvalue 999999999 no cycle;
revoke all on sequence public.recup_claim_interchange_seq from public, anon, authenticated;

create table if not exists public.recup_claim_batch (
  id                  uuid primary key default gen_random_uuid(),
  batch_no            bigint generated always as identity,
  period_from         date not null,
  period_to           date not null,
  status              text not null default 'draft',
  usage               text not null default 'T',
  line_count          integer not null default 0,
  total_amount        numeric(12,2) not null default 0,
  interchange_control integer,
  -- What the reviewer approved: members, codes and settings frozen at review. The file is built only from this.
  snapshot            jsonb,
  file_created_at     timestamptz,
  created_by          uuid references public.user_profile(id) on delete set null,
  created_by_login    uuid,
  created_at          timestamptz not null default now(),
  reviewed_by_login   uuid,
  reviewed_at         timestamptz,
  downloaded_at       timestamptz,
  downloaded_by_login uuid,
  void_reason         text,
  voided_at           timestamptz,
  voided_by_login     uuid,
  constraint recup_claim_batch_status_check check (status in ('draft', 'reviewed', 'downloaded', 'void')),
  constraint recup_claim_batch_usage_check check (usage in ('T', 'P')),
  constraint recup_claim_batch_period_check check (period_to >= period_from and period_to - period_from <= 62),
  constraint recup_claim_batch_reviewer_check check (reviewed_by_login is null or reviewed_by_login <> created_by_login),
  constraint recup_claim_batch_void_check check ((status = 'void') = (voided_at is not null))
);
alter table public.recup_claim_batch enable row level security;
revoke all on table public.recup_claim_batch from public, anon, authenticated;

create table if not exists public.recup_claim_line (
  id                uuid primary key default gen_random_uuid(),
  batch_id          uuid not null references public.recup_claim_batch(id) on delete restrict,
  track_id          uuid not null references public.recup_track(id) on delete restrict,
  authorization_id  uuid not null references public.recup_authorization(id) on delete restrict,
  auth_number       text not null,
  service_date      date not null,
  units             integer not null default 1,
  amount            numeric(10,2) not null,
  status            text not null default 'active',
  created_at        timestamptz not null default now(),
  constraint recup_claim_line_status_check check (status in ('active', 'void')),
  constraint recup_claim_line_units_check check (units = 1),
  constraint recup_claim_line_amount_check check (amount > 0)
);
-- The same member and day can never be on two live lines.
create unique index if not exists uq_recup_claim_line_day_once
  on public.recup_claim_line (track_id, service_date) where status = 'active';
create index if not exists recup_claim_line_batch_idx on public.recup_claim_line (batch_id);
alter table public.recup_claim_line enable row level security;
revoke all on table public.recup_claim_line from public, anon, authenticated;

create table if not exists public.recup_claim_access_log (
  id          bigint generated always as identity primary key,
  batch_id    uuid references public.recup_claim_batch(id) on delete restrict,
  action      text not null,
  actor_login uuid,
  actor_user  uuid,
  detail      jsonb not null default '{}'::jsonb,
  created_at  timestamptz not null default now(),
  constraint recup_claim_access_action_check check (action in ('preview', 'create', 'view', 'review', 'download', 'void'))
);
alter table public.recup_claim_access_log enable row level security;
revoke all on table public.recup_claim_access_log from public, anon, authenticated;

create or replace function public.recup_claim_access_log_block()
returns trigger language plpgsql set search_path = public, pg_temp
as $$ begin raise exception 'The claim access log is append-only.' using errcode = '42501'; end; $$;
drop trigger if exists trg_recup_claim_access_log_block on public.recup_claim_access_log;
create trigger trg_recup_claim_access_log_block before update or delete on public.recup_claim_access_log
  for each row execute function public.recup_claim_access_log_block();

create or replace function public.recup_claim_log(p_batch uuid, p_action text, p_detail jsonb default '{}'::jsonb)
returns void language sql volatile security definer set search_path = public, pg_temp
as $$
  insert into public.recup_claim_access_log (batch_id, action, actor_login, actor_user, detail)
  values (p_batch, p_action, auth.uid(), public.effective_actor_uuid(), coalesce(p_detail, '{}'::jsonb));
$$;
revoke all on function public.recup_claim_log(uuid, text, jsonb) from public, anon, authenticated;


-- ── 5. the day rule (one place) ─────────────────────────────────────────────
create or replace function public.recup_claim_days(p_from date, p_to date)
returns table (track_id uuid, lead_id uuid, service_date date, billable boolean, reason text,
               authorization_id uuid, auth_number text, existing_batch_no bigint)
language sql stable security definer set search_path = public, pg_temp
as $$
  with cfg as (
    select (now() at time zone 'America/Los_Angeles')::date as today,
           coalesce(public.recup_claim_setting_value('bill_discharge_day'), 'false') = 'true' as bill_dc,
           coalesce(public.recup_claim_setting_value('timely_filing_days'), '180')::int as tf
  ), d as (
    select t.id as track_id, t.lead_id, g::date as sd, t.discharge_date, l.date_of_birth,
           coalesce(nullif(btrim(l.medi_cal_cin), ''), nullif(btrim(l.insurance_id), '')) as member_id,
           coalesce(cardinality(m.diagnosis_codes), 0) as dx_n
      from public.recup_track t
      join public.lead l on l.id = t.lead_id
      left join public.recup_claim_member m on m.track_id = t.id
      cross join cfg
      cross join lateral generate_series(greatest(p_from, t.admission_date)::timestamp,
                                         least(p_to, cfg.today, coalesce(t.discharge_date, p_to))::timestamp, interval '1 day') g
     where t.admission_date is not null and public.is_recup_lead(t.lead_id)
  )
  select d.track_id, d.lead_id, d.sd,
         r.reason is null,
         r.reason,
         a.id, nullif(btrim(a.auth_number), ''), x.batch_no
    from d cross join cfg
    left join lateral (select a.* from public.recup_authorization a
                        where a.track_id = d.track_id and a.status = 'approved'
                          and d.sd between a.start_date and a.end_date
                        order by a.start_date desc limit 1) a on true
    left join lateral (select b.batch_no from public.recup_claim_line cl join public.recup_claim_batch b on b.id = cl.batch_id
                        where cl.track_id = d.track_id and cl.service_date = d.sd and cl.status = 'active' limit 1) x on true
    cross join lateral (select case
        when d.discharge_date is not null and d.sd = d.discharge_date and not cfg.bill_dc then 'Discharge day (not billed)'
        when x.batch_no is not null then 'Already on batch #' || x.batch_no
        when a.id is null and exists (select 1 from public.recup_authorization p where p.track_id = d.track_id
                                        and p.status = 'pending' and d.sd between p.start_date and p.end_date)
          then 'Authorization still pending'
        when a.id is null then 'No approved authorization for this day'
        when nullif(btrim(a.auth_number), '') is null then 'Authorization number missing'
        when cfg.today - d.sd > cfg.tf then 'Past the ' || cfg.tf || '-day filing limit'
        when d.member_id is null then 'Member ID (Medi-Cal CIN) missing on the lead'
        when d.date_of_birth is null then 'Date of birth missing on the lead'
        when d.dx_n = 0 then 'Diagnosis code missing'
        else null end as reason) r;
$$;
revoke all on function public.recup_claim_days(date, date) from public, anon, authenticated;


-- ── 6. preview and create ───────────────────────────────────────────────────
create or replace function public.recup_claim_check_period(p_from date, p_to date)
returns void language plpgsql immutable set search_path = public, pg_temp
as $$
begin
  if p_from is null or p_to is null or p_to < p_from then
    raise exception 'Pick a period: the end cannot be before the start.' using errcode = '22023';
  end if;
  if p_to - p_from > 62 then
    raise exception 'A batch covers at most 63 days.' using errcode = '22023';
  end if;
end;
$$;
revoke all on function public.recup_claim_check_period(date, date) from public, anon, authenticated;

create or replace function public.recup_claim_preview(p_from date, p_to date)
returns jsonb language plpgsql volatile security definer set search_path = public, pg_temp
as $$
declare v_rate numeric := coalesce(public.recup_claim_setting_value('daily_rate'), '0')::numeric;
begin
  perform public.recup_claim_assert_seat();
  perform public.recup_claim_check_period(p_from, p_to);
  perform public.recup_claim_log(null, 'preview', jsonb_build_object('from', p_from, 'to', p_to));
  return jsonb_build_object(
    'ok', true, 'from', p_from, 'to', p_to, 'daily_rate', v_rate,
    'enabled', coalesce(public.recup_claim_setting_value('enabled'), 'false') = 'true',
    'missing_settings', to_jsonb(public.recup_claim_missing_settings()),
    'members', coalesce((
      select jsonb_agg(jsonb_build_object(
               'track_id', m.track_id, 'lead_id', m.lead_id,
               'name', btrim(coalesce(l.first_name, '') || ' ' || coalesce(l.last_name, '')),
               'diagnosis_codes', coalesce(to_jsonb(cm.diagnosis_codes), '[]'::jsonb),
               'ready_days', m.ready, 'ready_amount', m.ready * v_rate,
               'blocked', m.blocked) order by l.last_name, l.first_name)
        from (select dd.track_id, dd.lead_id,
                     count(*) filter (where dd.billable) as ready,
                     coalesce(jsonb_agg(jsonb_build_object('date', dd.service_date, 'reason', dd.reason)
                                        order by dd.service_date) filter (where not dd.billable), '[]'::jsonb) as blocked
                from public.recup_claim_days(p_from, p_to) dd group by 1, 2) m
        join public.lead l on l.id = m.lead_id
        left join public.recup_claim_member cm on cm.track_id = m.track_id), '[]'::jsonb));
end;
$$;
revoke all on function public.recup_claim_preview(date, date) from public, anon;
grant execute on function public.recup_claim_preview(date, date) to authenticated;

create or replace function public.recup_claim_batch_create(p_from date, p_to date, p_dry_run boolean default true)
returns jsonb language plpgsql volatile security definer set search_path = public, pg_temp
as $$
declare
  v_rate  numeric := coalesce(public.recup_claim_setting_value('daily_rate'), '0')::numeric;
  v_n     integer;
  v_batch uuid;
  v_no    bigint;
begin
  perform public.recup_claim_assert_seat();
  perform public.recup_claim_check_period(p_from, p_to);
  if coalesce(public.recup_claim_setting_value('enabled'), 'false') <> 'true' then
    return jsonb_build_object('ok', false, 'error', 'Anthem claim batches are turned off.');
  end if;
  if v_rate <= 0 then
    return jsonb_build_object('ok', false, 'error', 'Set the daily rate first.');
  end if;
  perform pg_advisory_xact_lock(hashtext('recup_claim_batch_create'));
  select count(*) into v_n from public.recup_claim_days(p_from, p_to) where billable;
  if v_n = 0 then
    return jsonb_build_object('ok', false, 'error', 'No billable days in this period.');
  end if;
  if p_dry_run then
    return jsonb_build_object('ok', true, 'dry_run', true, 'line_count', v_n, 'total_amount', v_n * v_rate);
  end if;
  insert into public.recup_claim_batch (period_from, period_to, usage, created_by, created_by_login)
  values (p_from, p_to, coalesce(public.recup_claim_setting_value('usage'), 'T'), public.effective_actor_uuid(), auth.uid())
  returning id, batch_no into v_batch, v_no;
  insert into public.recup_claim_line (batch_id, track_id, authorization_id, auth_number, service_date, amount)
  select v_batch, d.track_id, d.authorization_id, d.auth_number, d.service_date, v_rate
    from public.recup_claim_days(p_from, p_to) d where d.billable;
  update public.recup_claim_batch b
     set line_count = s.n, total_amount = s.t
    from (select count(*) n, coalesce(sum(amount), 0) t from public.recup_claim_line where batch_id = v_batch) s
   where b.id = v_batch;
  perform public.recup_claim_log(v_batch, 'create');
  return (select jsonb_build_object('ok', true, 'batch_id', b.id, 'batch_no', b.batch_no, 'line_count', b.line_count,
                                    'total_amount', b.total_amount)
            from public.recup_claim_batch b where b.id = v_batch);
end;
$$;
revoke all on function public.recup_claim_batch_create(date, date, boolean) from public, anon;
grant execute on function public.recup_claim_batch_create(date, date, boolean) to authenticated;


-- ── 7. list, detail, review, export, void ───────────────────────────────────
create or replace function public.recup_claim_batches()
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp
as $$
begin
  perform public.recup_claim_assert_seat();
  return coalesce((select jsonb_agg(jsonb_build_object(
      'id', b.id, 'batch_no', b.batch_no, 'period_from', b.period_from, 'period_to', b.period_to,
      'status', b.status, 'usage', b.usage, 'line_count', b.line_count, 'total_amount', b.total_amount,
      'created_at', b.created_at, 'created_by_me', b.created_by_login = auth.uid(),
      'created_by_name', (select coalesce(nullif(btrim(coalesce(u.display_name, u.first_name || ' ' || u.last_name, '')), ''), u.email) from public.user_profile u where u.id = b.created_by),
      'reviewed_at', b.reviewed_at, 'downloaded_at', b.downloaded_at, 'void_reason', b.void_reason)
      order by b.batch_no desc) from public.recup_claim_batch b), '[]'::jsonb);
end;
$$;
revoke all on function public.recup_claim_batches() from public, anon;
grant execute on function public.recup_claim_batches() to authenticated;

-- Everything a file needs: header, settings and the member rows. Internal; callers log.
create or replace function public.recup_claim_batch_json(p_batch uuid)
returns jsonb language sql stable security definer set search_path = public, pg_temp
as $$
  select jsonb_build_object(
    'batch', to_jsonb(b),
    'settings', (select jsonb_object_agg(key, value) from public.recup_claim_setting),
    'missing_settings', to_jsonb(public.recup_claim_missing_settings()),
    'claims', coalesce((
      select jsonb_agg(c order by c->>'last_name', c->>'first_name', c->>'auth_number')
        from (select jsonb_build_object(
                'track_id', t.id, 'first_name', l.first_name, 'last_name', l.last_name,
                'date_of_birth', l.date_of_birth, 'gender', l.gender,
                'member_id', coalesce(nullif(btrim(l.medi_cal_cin), ''), nullif(btrim(l.insurance_id), '')),
                'diagnosis_codes', coalesce(to_jsonb(cm.diagnosis_codes), '[]'::jsonb),
                'auth_number', cl.auth_number,
                'lines', jsonb_agg(jsonb_build_object('date', cl.service_date, 'amount', cl.amount, 'units', cl.units)
                                   order by cl.service_date)) as c
                from public.recup_claim_line cl
                join public.recup_track t on t.id = cl.track_id
                join public.lead l on l.id = t.lead_id
                left join public.recup_claim_member cm on cm.track_id = t.id
               where cl.batch_id = b.id and cl.status = 'active'
               group by t.id, l.first_name, l.last_name, l.date_of_birth, l.gender, l.medi_cal_cin, l.insurance_id,
                        cm.diagnosis_codes, cl.auth_number) s), '[]'::jsonb))
  from public.recup_claim_batch b where b.id = p_batch;
$$;
revoke all on function public.recup_claim_batch_json(uuid) from public, anon, authenticated;

create or replace function public.recup_claim_batch_get(p_batch uuid)
returns jsonb language plpgsql volatile security definer set search_path = public, pg_temp
as $$
begin
  perform public.recup_claim_assert_seat();
  if not exists (select 1 from public.recup_claim_batch where id = p_batch) then
    raise exception 'No claim batch with that id.' using errcode = '22023';
  end if;
  perform public.recup_claim_log(p_batch, 'view');
  return jsonb_build_object('ok', true) || public.recup_claim_batch_json(p_batch);
end;
$$;
revoke all on function public.recup_claim_batch_get(uuid) from public, anon;
grant execute on function public.recup_claim_batch_get(uuid) to authenticated;

create or replace function public.recup_claim_batch_review(p_batch uuid)
returns jsonb language plpgsql volatile security definer set search_path = public, pg_temp
as $$
declare b public.recup_claim_batch;
begin
  perform public.recup_claim_assert_seat();
  select * into b from public.recup_claim_batch where id = p_batch for update;
  if b.id is null then raise exception 'No claim batch with that id.' using errcode = '22023'; end if;
  if b.status <> 'draft' then
    return jsonb_build_object('ok', false, 'error', 'Only a batch waiting for review can be reviewed.');
  end if;
  if b.created_by_login is not distinct from auth.uid() then
    return jsonb_build_object('ok', false, 'error', 'A different person must review the batch you built.');
  end if;
  update public.recup_claim_batch set status = 'reviewed', reviewed_by_login = auth.uid(), reviewed_at = now(),
         snapshot = public.recup_claim_batch_json(p_batch) - 'batch'
   where id = p_batch;
  perform public.recup_claim_log(p_batch, 'review');
  return jsonb_build_object('ok', true);
end;
$$;
revoke all on function public.recup_claim_batch_review(uuid) from public, anon;
grant execute on function public.recup_claim_batch_review(uuid) to authenticated;

-- Hands back what the file is built from: the snapshot taken at review, never live data. Assigns the interchange
-- control number and the file time once, so a second download of the same batch is the same file. Only a reviewed
-- (or already downloaded) batch. It does NOT mark the batch downloaded: the page does that after the file passed its
-- check (recup_claim_batch_mark_downloaded).
create or replace function public.recup_claim_batch_export(p_batch uuid)
returns jsonb language plpgsql volatile security definer set search_path = public, pg_temp
as $$
declare b public.recup_claim_batch;
begin
  perform public.recup_claim_assert_seat();
  select * into b from public.recup_claim_batch where id = p_batch for update;
  if b.id is null then raise exception 'No claim batch with that id.' using errcode = '22023'; end if;
  if b.status not in ('reviewed', 'downloaded') then
    return jsonb_build_object('ok', false, 'error', 'A second person must review the batch before it is downloaded.');
  end if;
  update public.recup_claim_batch
     set interchange_control = coalesce(interchange_control, nextval('public.recup_claim_interchange_seq')::integer),
         file_created_at = coalesce(file_created_at, now())
   where id = p_batch;
  perform public.recup_claim_log(p_batch, 'download');
  return (select jsonb_build_object('ok', true, 'batch', to_jsonb(x) - 'snapshot') || coalesce(x.snapshot, '{}'::jsonb)
            from public.recup_claim_batch x where x.id = p_batch);
end;
$$;
revoke all on function public.recup_claim_batch_export(uuid) from public, anon;
grant execute on function public.recup_claim_batch_export(uuid) to authenticated;

create or replace function public.recup_claim_batch_mark_downloaded(p_batch uuid)
returns jsonb language plpgsql volatile security definer set search_path = public, pg_temp
as $$
begin
  perform public.recup_claim_assert_seat();
  update public.recup_claim_batch
     set status = 'downloaded', downloaded_at = coalesce(downloaded_at, now()),
         downloaded_by_login = coalesce(downloaded_by_login, auth.uid())
   where id = p_batch and status in ('reviewed', 'downloaded') and interchange_control is not null;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'Download the reviewed batch first.');
  end if;
  return jsonb_build_object('ok', true);
end;
$$;
revoke all on function public.recup_claim_batch_mark_downloaded(uuid) from public, anon;
grant execute on function public.recup_claim_batch_mark_downloaded(uuid) to authenticated;

-- Void frees the days so they can go on a new batch (for a file Availity rejected, or a mistake). A batch already
-- downloaded may have reached Anthem, and billing its days again would be a duplicate claim, so only an executive may
-- void one, and only by saying Availity rejected it.
create or replace function public.recup_claim_batch_void(p_batch uuid, p_reason text)
returns jsonb language plpgsql volatile security definer set search_path = public, pg_temp
as $$
declare b public.recup_claim_batch; v_reason text := btrim(coalesce(p_reason, ''));
begin
  perform public.recup_claim_assert_seat();
  if length(v_reason) < 10 then
    return jsonb_build_object('ok', false, 'error', 'Say why the batch is voided (at least 10 characters).');
  end if;
  select * into b from public.recup_claim_batch where id = p_batch for update;
  if b.id is null then raise exception 'No claim batch with that id.' using errcode = '22023'; end if;
  if b.status = 'void' then return jsonb_build_object('ok', false, 'error', 'This batch is already void.'); end if;
  if b.status = 'downloaded' and not public.is_exec() then
    return jsonb_build_object('ok', false, 'error',
      'This file was downloaded and may already be with Anthem. Only an executive can void it, after Availity rejected it.');
  end if;
  if b.status = 'downloaded' and v_reason !~* 'reject' then
    return jsonb_build_object('ok', false, 'error',
      'Void a downloaded file only when Availity rejected it, and say so in the reason.');
  end if;
  update public.recup_claim_line set status = 'void' where batch_id = p_batch and status = 'active';
  update public.recup_claim_batch set status = 'void', void_reason = v_reason, voided_at = now(),
         voided_by_login = auth.uid() where id = p_batch;
  perform public.recup_claim_log(p_batch, 'void', jsonb_build_object('reason', v_reason));
  return jsonb_build_object('ok', true);
end;
$$;
revoke all on function public.recup_claim_batch_void(uuid, text) from public, anon;
grant execute on function public.recup_claim_batch_void(uuid, text) to authenticated;
