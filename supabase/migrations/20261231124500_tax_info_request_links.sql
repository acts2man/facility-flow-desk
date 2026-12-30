-- ============================================================================
-- Tax info links: a person who is paid on a 1099 fills in their own W-9 from a
-- one-time link, with no CRM login.
--
-- WHY. On 2026-12-30, 101 payees needed a 2026 1099-NEC and most had no tax ID,
-- no W-9 and no complete address on file; only 4 of them have a CRM login. The
-- office could only collect paper W-9s and type them in. This lets the office
-- make a private link for one payee; the payee opens it, types the same
-- information a paper Form W-9 asks for, and signs it under penalties of
-- perjury. What they enter lands in the exact vendor columns the 1099 Filing
-- screen reads (form_1099_filing_rows): legal_name, tax_id_encrypted /
-- tax_id_type / tax_id_last4, address_street / city / state / zip, w9_on_file,
-- w9_received_at. A staff member's tax_id_type / last 4 are copied to staff,
-- exactly as save_staff_tax_id() does.
--
-- ELECTRONIC W-9. The IRS lets a requester accept Form W-9 through an
-- electronic system (Instructions for the Requester of Form W-9, Rev. March
-- 2024, "Electronic Submission of Forms W-9") when the system logs access,
-- reasonably confirms the submitter is the person named, asks for the same
-- information as the paper form, ends with an electronic signature made under
-- penalties of perjury in the paper form's words, and can produce a hard copy.
-- The certification text the person signs is stored with every submission
-- (cert_version + cert_text), and so are the typed signature, the time, the IP
-- address and the browser. An uploaded signed W-9 is optional.
--
-- SAFETY RULES (built in, not on screen only):
--   * The link is the only identity. Only its SHA-256 is stored; the token
--     itself is returned ONCE to the office person who made it.
--   * Opening the link shows NOTHING about the person: no name, no stored tax
--     ID, no address. Phones and emails on file can be old or shared.
--   * To submit, the person must type their last name, which must match the
--     name the CRM holds. Five wrong tries and the link is closed.
--   * A submission whose tax ID or legal name disagrees with one already on
--     file is NOT applied. It waits for the office (tax_info_review_*), which
--     needs the SSN seat and the one 6-digit PIN to apply it.
--   * Every save is written to ssn_access_log.
--   * One open link per payee; links expire after 30 days and work once.
--   * Nothing here sends a text or an email. Sending and daily reminders are a
--     separate, owner-approved change.
--
-- ACCESS.
--   * tax_info_request, tax_info_submission: RLS on, no policy, no grant to
--     anon or authenticated. Every read and write is a function below.
--   * Office functions (list, make / cancel a link, review list): an active
--     login with has_finance_access() (the 1099 Filing page's own database
--     gate). Applying a held submission additionally needs _can_access_ssn()
--     and the PIN, like save_staff_tax_id().
--   * Portal functions (tax_info_portal_*): service_role only. They are called
--     by the edge function tax-info-portal, which hashes the token first.
--   * Bucket tax-info-w9: private, no storage policy (only the service role
--     reaches it), PDF / JPEG / PNG / HEIC / WebP, 10 MB.
-- ============================================================================

-- ── Tables ──────────────────────────────────────────────────────────────────
create table if not exists public.tax_info_request (
  id               uuid primary key default gen_random_uuid(),
  vendor_id        uuid not null references public.vendor(id),
  staff_id         uuid references public.staff(id),
  token_hash       text not null unique check (token_hash ~ '^[0-9a-f]{64}$'),
  created_by       uuid,
  created_at       timestamptz not null default now(),
  expires_at       timestamptz not null default (now() + interval '30 days'),
  opened_at        timestamptz,
  failed_attempts  integer not null default 0,
  submitted_at     timestamptz,
  revoked_at       timestamptz,
  revoked_by       uuid,
  revoke_reason    text
);

-- One open link per payee.
create unique index if not exists uq_tax_info_request_open_per_vendor
  on public.tax_info_request (vendor_id)
  where submitted_at is null and revoked_at is null;

create table if not exists public.tax_info_submission (
  id                     uuid primary key default gen_random_uuid(),
  request_id             uuid not null references public.tax_info_request(id),
  vendor_id              uuid not null references public.vendor(id),
  staff_id               uuid references public.staff(id),
  legal_name             text not null check (length(btrim(legal_name)) between 2 and 200),
  business_name          text check (business_name is null or length(business_name) <= 200),
  tax_classification     text not null check (tax_classification in
                           ('individual','c_corp','s_corp','partnership','trust_estate','llc_c','llc_s','llc_p','other')),
  classification_other   text check (classification_other is null or length(classification_other) <= 100),
  exempt_payee_code      text check (exempt_payee_code is null or exempt_payee_code ~ '^[0-9]{1,2}$'),
  tax_id_type            text not null check (tax_id_type in ('ssn','itin','ein')),
  tax_id_encrypted       text not null,
  tax_id_last4           text not null check (tax_id_last4 ~ '^[0-9]{4}$'),
  address_street         text not null,
  address_city           text not null,
  address_state          text not null check (address_state ~ '^[A-Z]{2}$'),
  address_zip            text not null check (address_zip ~ '^[0-9]{5}(-[0-9]{4})?$'),
  backup_withholding     boolean not null default false,
  cert_version           text not null,
  cert_text              text not null,
  signature_name         text not null check (length(btrim(signature_name)) between 2 and 200),
  signed_at              timestamptz not null default now(),
  submit_ip              text,
  user_agent             text,
  w9_storage_path        text,
  w9_file_name           text,
  w9_content_type        text,
  w9_size_bytes          bigint,
  outcome                text not null check (outcome in ('applied','needs_review')),
  review_reason          text,
  reviewed_by            uuid,
  reviewed_at            timestamptz,
  review_decision        text check (review_decision is null or review_decision in ('applied','rejected')),
  review_note            text,
  -- What the vendor held when this was submitted: a held submission is applied
  -- only if the vendor still holds exactly this (tax_info_review_decide).
  onfile_last4           text,
  onfile_legal_name      text,
  created_at             timestamptz not null default now()
);

create index if not exists ix_tax_info_submission_vendor on public.tax_info_submission (vendor_id, created_at desc);

alter table public.tax_info_request    enable row level security;
alter table public.tax_info_submission enable row level security;
revoke all on public.tax_info_request    from public, anon, authenticated;
revoke all on public.tax_info_submission from public, anon, authenticated;
revoke truncate, references, trigger on public.tax_info_request    from authenticated;
revoke truncate, references, trigger on public.tax_info_submission from authenticated;

-- ── Bucket (private; no storage policy, so only the service role reaches it) ─
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('tax-info-w9', 'tax-info-w9', false, 10485760,
        array['application/pdf','image/jpeg','image/png','image/heic','image/heif','image/webp'])
on conflict (id) do update
  set public = false,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

-- ── Helpers ─────────────────────────────────────────────────────────────────

-- Letters only, lower case, common accents folded. Used to compare names.
create or replace function public.tax_info__name_key(p text)
returns text
language sql
immutable
set search_path = public, pg_temp
as $$
  select regexp_replace(
           translate(lower(coalesce(p, '')),
                     'áàâäãåéèêëíìîïóòôöõúùûüñçý',
                     'aaaaaaeeeeiiiiooooouuuuncy'),
           '[^a-z]', '', 'g');
$$;
revoke all on function public.tax_info__name_key(text) from public, anon;

-- The office gate: an active login on the 1099 Filing page's database gate.
create or replace function public.can_send_tax_info_requests()
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select coalesce(
    (select up.is_active from public.user_profile up where up.id = auth.uid()), false)
    and public.has_finance_access();
$$;
revoke all on function public.can_send_tax_info_requests() from public, anon;
grant execute on function public.can_send_tax_info_requests() to authenticated, service_role;

-- The last name as the CRM holds it, as name keys. A typed last name matches
-- when its key equals one of these.
--   staff payee:  the staff last name, whole and each part ("Garcia-Lopez" ->
--                 garcialopez, garcia, lopez); parts under 2 letters dropped.
--   vendor only:  each of legal / display / plain name, whole, and its LAST
--                 word that is not a company word (LLC, Inc, Trust, ...).
--                 A first name, or "LLC", never matches.
create or replace function public.tax_info__name_keys(p_vendor_id uuid, p_staff_id uuid)
returns text[]
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  with stop(w) as (
    select unnest(array['llc','inc','co','corp','corporation','company','the','of','and','dba','ltd',
                        'pc','pllc','lp','llp','trust','family','estate','jr','sr','ii','iii','iv'])
  ), staff_src as (
    select s.last_name as n from public.staff s where s.id = p_staff_id
  ), staff_keys as (
    select public.tax_info__name_key(n) as k from staff_src
    union
    select public.tax_info__name_key(w) from staff_src, regexp_split_to_table(coalesce(n, ''), '[\s,\-]+') w
  ), vendor_src as (
    select x.n from public.vendor v, lateral (values (v.legal_name), (v.display_name), (v.name)) x(n)
     where v.id = p_vendor_id and p_staff_id is null and nullif(btrim(x.n), '') is not null
  ), vendor_keys as (
    select public.tax_info__name_key(n) as k from vendor_src
    union
    select (select public.tax_info__name_key(w)
              from regexp_split_to_table(vendor_src.n, '[\s,\-\.]+') with ordinality t(w, i)
             where public.tax_info__name_key(w) <> ''
               and public.tax_info__name_key(w) not in (select w from stop)
             order by i desc limit 1)
      from vendor_src
  )
  select coalesce(array_agg(distinct k) filter (where length(k) >= 2), '{}')
    from (select k from staff_keys union select k from vendor_keys) a;
$$;
revoke all on function public.tax_info__name_keys(uuid, uuid) from public, anon, authenticated;

-- Writes one submission to the vendor (and staff). Internal: no client grant.
create or replace function public.tax_info__apply(p_submission_id uuid, p_actor uuid, p_actor_email text, p_ip text)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  s public.tax_info_submission%rowtype;
begin
  select * into s from public.tax_info_submission where id = p_submission_id for update;
  if not found then
    raise exception 'submission not found';
  end if;

  update public.vendor v
     set legal_name       = btrim(s.legal_name),
         dba_name         = coalesce(nullif(btrim(v.dba_name), ''), nullif(btrim(s.business_name), '')),
         tax_id_encrypted = s.tax_id_encrypted,
         tax_id_last4     = s.tax_id_last4,
         tax_id_type      = s.tax_id_type,
         address_street   = btrim(s.address_street),
         address_city     = btrim(s.address_city),
         address_state    = s.address_state,
         address_zip      = s.address_zip,
         w9_on_file       = true,
         w9_received_at   = (s.signed_at at time zone 'America/Los_Angeles')::date
   where v.id = s.vendor_id;

  if s.staff_id is not null then
    update public.staff
       set tax_id_last4 = s.tax_id_last4,
           tax_id_type  = s.tax_id_type
     where id = s.staff_id;
  end if;

  insert into public.ssn_access_log (user_id, user_email, action, staff_id, vendor_id, success, ip_address)
  values (p_actor, coalesce(p_actor_email, 'tax info link'),
          'tax_info_link_applied', s.staff_id, s.vendor_id, true, p_ip);
end;
$$;
revoke all on function public.tax_info__apply(uuid, uuid, text, text) from public, anon, authenticated;

-- One ssn_access_log row for an office action on a link (who = the real login).
create or replace function public.tax_info__log_office(p_action text, p_vendor_id uuid, p_staff_id uuid)
returns void
language sql
security definer
set search_path = public, pg_temp
as $$
  insert into public.ssn_access_log (user_id, user_email, action, staff_id, vendor_id, success)
  select auth.uid(), (select email from public.user_profile where id = auth.uid()),
         p_action, p_staff_id, p_vendor_id, true;
$$;
revoke all on function public.tax_info__log_office(text, uuid, uuid) from public, anon, authenticated;

-- ── Office: who still needs tax info ────────────────────────────────────────
-- One row per payee on the year's 1099 Filing list who meets the threshold,
-- with what is missing and the state of their link. Last 4 only, never a TIN.
create or replace function public.tax_info_missing_list(p_tax_year integer default 2026)
returns table (
  vendor_id uuid, staff_id uuid, payee_name text, form_types text, amount numeric,
  has_tin boolean, has_w9 boolean, has_address boolean, has_legal_name boolean,
  has_phone boolean, has_email boolean, has_login boolean, complete boolean,
  link_id uuid, link_created_at timestamptz, link_expires_at timestamptz,
  link_opened_at timestamptz, last_submitted_at timestamptz, pending_review boolean
)
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
begin
  if not public.can_send_tax_info_requests() then
    raise exception 'Not authorized' using errcode = '42501';
  end if;

  return query
  with f as (
    select coalesce(r.vendor_id, (select v2.id from public.vendor v2 where v2.staff_id = r.staff_id
                                    order by v2.created_at limit 1)) as vid,
           r.staff_id as sid, r.recipient_name, r.form_type, r.amount,
           r.has_tin, r.has_w9, r.recipient_legal_name,
           (r.address_street is not null and r.address_city is not null
            and coalesce(r.address_state, '') ~ '^[A-Za-z]{2}$'
            and coalesce(r.address_zip, '') ~ '^[0-9]{5}(-?[0-9]{4})?$') as addr_ok
      from public.form_1099_filing_rows(p_tax_year) r
     where r.meets_threshold
  ), g as (
    select f.vid,
           (array_agg(f.sid) filter (where f.sid is not null))[1] as sid,
           (array_agg(f.recipient_name order by f.amount desc))[1] as nm,
           string_agg(distinct f.form_type, ', ') as forms,
           max(f.amount) as amt,
           bool_and(f.has_tin) as tin, bool_and(f.has_w9) as w9,
           bool_and(f.addr_ok) as addr, bool_and(f.recipient_legal_name is not null) as legal
      from f where f.vid is not null
     group by f.vid
  )
  select g.vid, coalesce(g.sid, v.staff_id), g.nm, g.forms, g.amt,
         g.tin, g.w9, g.addr, g.legal,
         nullif(btrim(coalesce(s.contact_phone, v.contact_phone)), '') is not null,
         nullif(btrim(coalesce(s.contact_email, v.contact_email)), '') is not null,
         exists (select 1 from public.user_profile up
                  where up.is_active
                    and lower(btrim(up.email)) = lower(btrim(coalesce(s.contact_email, v.contact_email)))),
         (g.tin and g.w9 and g.addr and g.legal),
         q.id, q.created_at, q.expires_at, q.opened_at,
         (select max(ts.created_at) from public.tax_info_submission ts where ts.vendor_id = g.vid),
         exists (select 1 from public.tax_info_submission ts
                  where ts.vendor_id = g.vid and ts.outcome = 'needs_review' and ts.reviewed_at is null)
    from g
    join public.vendor v on v.id = g.vid
    left join public.staff s on s.id = coalesce(g.sid, v.staff_id)
    left join lateral (
      select tr.* from public.tax_info_request tr
       where tr.vendor_id = g.vid and tr.submitted_at is null and tr.revoked_at is null
         and tr.expires_at > now()
       order by tr.created_at desc limit 1
    ) q on true
   order by (g.tin and g.w9 and g.addr and g.legal), g.amt desc;
end;
$$;
revoke all on function public.tax_info_missing_list(integer) from public, anon;
grant execute on function public.tax_info_missing_list(integer) to authenticated;

-- ── Office: make a link (returns the token ONCE) ───────────────────────────
create or replace function public.tax_info_request_create(p_vendor_id uuid, p_dry_run boolean default true)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_vendor public.vendor%rowtype;
  v_token  text;
  v_id     uuid;
  v_exp    timestamptz;
begin
  if not public.can_send_tax_info_requests() then
    raise exception 'Not authorized' using errcode = '42501';
  end if;
  select * into v_vendor from public.vendor where id = p_vendor_id;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'vendor_not_found');
  end if;
  if p_dry_run then
    return jsonb_build_object('ok', true, 'dry_run', true,
      'replaces_open_link', exists (select 1 from public.tax_info_request
                                     where vendor_id = p_vendor_id and submitted_at is null and revoked_at is null));
  end if;

  update public.tax_info_request
     set revoked_at = now(), revoked_by = auth.uid(), revoke_reason = 'replaced by a new link'
   where vendor_id = p_vendor_id and submitted_at is null and revoked_at is null;

  v_token := encode(extensions.gen_random_bytes(24), 'hex');
  insert into public.tax_info_request (vendor_id, staff_id, token_hash, created_by)
  values (p_vendor_id, v_vendor.staff_id,
          encode(extensions.digest(v_token, 'sha256'), 'hex'),
          public.effective_actor_uuid(auth.uid()))
  returning id, expires_at into v_id, v_exp;
  perform public.tax_info__log_office('tax_info_link_created', p_vendor_id, v_vendor.staff_id);

  return jsonb_build_object('ok', true, 'request_id', v_id, 'token', v_token,
                            'path', '/tax-info/' || v_token, 'expires_at', v_exp);
end;
$$;
revoke all on function public.tax_info_request_create(uuid, boolean) from public, anon;
grant execute on function public.tax_info_request_create(uuid, boolean) to authenticated;

create or replace function public.tax_info_request_revoke(p_request_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_vendor_id uuid;
  v_staff_id  uuid;
begin
  if not public.can_send_tax_info_requests() then
    raise exception 'Not authorized' using errcode = '42501';
  end if;
  update public.tax_info_request
     set revoked_at = now(), revoked_by = public.effective_actor_uuid(auth.uid()), revoke_reason = 'cancelled by the office'
   where id = p_request_id and submitted_at is null and revoked_at is null
  returning vendor_id, staff_id into v_vendor_id, v_staff_id;
  if v_vendor_id is null then
    return jsonb_build_object('ok', false);
  end if;
  perform public.tax_info__log_office('tax_info_link_revoked', v_vendor_id, v_staff_id);
  return jsonb_build_object('ok', true);
end;
$$;
revoke all on function public.tax_info_request_revoke(uuid) from public, anon;
grant execute on function public.tax_info_request_revoke(uuid) to authenticated;

-- ── Portal (service_role only; the edge function hashes the token) ─────────
-- State only. Never returns anything about the person (not even whether they
-- are staff) before the last name is confirmed.
create or replace function public.tax_info_portal_open(p_token_hash text)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  r public.tax_info_request%rowtype;
begin
  select * into r from public.tax_info_request where token_hash = p_token_hash for update;
  if not found then return jsonb_build_object('state', 'not_found'); end if;
  if r.submitted_at is not null then return jsonb_build_object('state', 'used'); end if;
  if r.revoked_at is not null then return jsonb_build_object('state', 'closed'); end if;
  if r.expires_at <= now() then return jsonb_build_object('state', 'expired'); end if;
  if r.opened_at is null then
    update public.tax_info_request set opened_at = now() where id = r.id;
  end if;
  return jsonb_build_object('state', 'open');
end;
$$;
revoke all on function public.tax_info_portal_open(text) from public, anon, authenticated;
grant execute on function public.tax_info_portal_open(text) to service_role;

-- Checks the last name only (step 1 on the page). Counts wrong tries.
create or replace function public.tax_info_portal_check_name(p_token_hash text, p_last_name text)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  r public.tax_info_request%rowtype;
  v_key text := public.tax_info__name_key(p_last_name);
begin
  select * into r from public.tax_info_request where token_hash = p_token_hash for update;
  if not found or r.submitted_at is not null or r.revoked_at is not null or r.expires_at <= now() then
    return jsonb_build_object('ok', false, 'error', 'link_not_open');
  end if;
  if length(v_key) >= 2 and v_key = any (public.tax_info__name_keys(r.vendor_id, r.staff_id)) then
    return jsonb_build_object('ok', true, 'is_business', r.staff_id is null);
  end if;
  if r.failed_attempts + 1 >= 5 then
    insert into public.ssn_access_log (user_id, user_email, action, staff_id, vendor_id, success)
    values (null, 'tax info link', 'tax_info_link_closed', r.staff_id, r.vendor_id, false);
  end if;
  update public.tax_info_request
     set failed_attempts = failed_attempts + 1,
         revoked_at  = case when failed_attempts + 1 >= 5 then now() end,
         revoke_reason = case when failed_attempts + 1 >= 5 then 'too many wrong last names' end
   where id = r.id;
  return jsonb_build_object('ok', false,
    'error', case when r.failed_attempts + 1 >= 5 then 'link_closed' else 'name_mismatch' end,
    'tries_left', greatest(0, 4 - r.failed_attempts));
end;
$$;
revoke all on function public.tax_info_portal_check_name(text, text) from public, anon, authenticated;
grant execute on function public.tax_info_portal_check_name(text, text) to service_role;

-- The submission. Validates, encrypts, stores, then applies it or holds it.
create or replace function public.tax_info_portal_submit(p jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  r        public.tax_info_request%rowtype;
  v        public.vendor%rowtype;
  v_key    text;
  v_tin    text := regexp_replace(coalesce(p->>'tin', ''), '\D', '', 'g');
  v_type   text := p->>'tin_type';
  v_state  text := upper(btrim(coalesce(p->>'state', '')));
  v_zip    text := btrim(coalesce(p->>'zip', ''));
  v_legal  text := btrim(coalesce(p->>'legal_name', ''));
  v_old    text;
  v_reason text;
  v_sub    uuid;
  v_name_ok jsonb;
  v_keys    text[];
  v_staff_last4 text;
begin
  v_name_ok := public.tax_info_portal_check_name(p->>'token_hash', p->>'last_name');
  if not coalesce((v_name_ok->>'ok')::boolean, false) then
    return v_name_ok;
  end if;
  select * into r from public.tax_info_request where token_hash = p->>'token_hash' for update;
  select * into v from public.vendor where id = r.vendor_id for update;

  -- Same checks as save_staff_tax_id, plus the obvious fakes.
  if v_type is null or v_type not in ('ssn','itin','ein') then
    return jsonb_build_object('ok', false, 'error', 'tin_type_required');
  end if;
  if v_tin !~ '^\d{9}$' or v_tin ~ '^(\d)\1{8}$' or v_tin in ('123456789','987654321') then
    return jsonb_build_object('ok', false, 'error', 'tin_invalid');
  end if;
  if v_type = 'ssn' and (left(v_tin,3) in ('000','666') or left(v_tin,1) = '9'
                         or substr(v_tin,4,2) = '00' or right(v_tin,4) = '0000') then
    return jsonb_build_object('ok', false, 'error', 'ssn_invalid');
  end if;
  if v_type = 'itin' and left(v_tin,1) <> '9' then
    return jsonb_build_object('ok', false, 'error', 'itin_invalid');
  end if;
  if length(v_legal) < 2 then
    return jsonb_build_object('ok', false, 'error', 'legal_name_required');
  end if;
  if length(btrim(coalesce(p->>'street',''))) < 3 or length(btrim(coalesce(p->>'city',''))) < 2
     or v_state !~ '^[A-Z]{2}$' then
    return jsonb_build_object('ok', false, 'error', 'address_required');
  end if;
  v_zip := regexp_replace(v_zip, '^(\d{5})(\d{4})$', '\1-\2');
  if v_zip !~ '^[0-9]{5}(-[0-9]{4})?$' then
    return jsonb_build_object('ok', false, 'error', 'zip_invalid');
  end if;
  if coalesce((p->>'certified')::boolean, false) is not true
     or length(btrim(coalesce(p->>'signature_name',''))) < 2
     or coalesce(p->>'cert_version','') = '' or coalesce(p->>'cert_text','') = '' then
    return jsonb_build_object('ok', false, 'error', 'signature_required');
  end if;
  if public.tax_info__name_key(p->>'signature_name') <> public.tax_info__name_key(v_legal) then
    return jsonb_build_object('ok', false, 'error', 'signature_must_match_name');
  end if;

  select decrypted_secret into v_key from vault.decrypted_secrets where name = 'ssn_enc_key';
  if v_key is null then
    raise exception 'ssn_enc_key missing';
  end if;

  -- Conflict with what is on file -> the office decides.
  if coalesce(v.tax_id_encrypted, '') <> '' then
    begin
      v_old := regexp_replace(coalesce(extensions.pgp_sym_decrypt(decode(v.tax_id_encrypted, 'base64'), v_key), ''), '\D', '', 'g');
    exception when others then
      v_old := null;
    end;
    if v_old is null or v_old !~ '^\d{9}$' then
      v_reason := 'a tax ID is already on file and could not be read to compare';
    elsif v_old <> v_tin then
      v_reason := 'the tax ID does not match the one on file (ends ' || right(v_old, 4) || ')';
    end if;
  end if;
  if v_reason is null and nullif(btrim(v.legal_name), '') is not null
     and public.tax_info__name_key(v.legal_name) <> public.tax_info__name_key(v_legal) then
    v_reason := 'the legal name does not match the one on file';
  end if;
  -- A tax ID recorded anywhere else for this person must agree too.
  if v_reason is null and coalesce(v.tax_id, '') <> ''
     and regexp_replace(v.tax_id, '\D', '', 'g') <> v_tin then
    v_reason := 'the tax ID does not match an older tax ID on this payee';
  end if;
  if v_reason is null and r.staff_id is not null then
    select s.tax_id_last4 into v_staff_last4 from public.staff s where s.id = r.staff_id for update;
    if coalesce(v_staff_last4, '') <> '' and v_staff_last4 <> right(v_tin, 4) then
      v_reason := 'the tax ID does not match the one on the staff record (ends ' || v_staff_last4 || ')';
    elsif exists (select 1 from public.vendor o
                   where o.staff_id = r.staff_id and o.id <> v.id
                     and coalesce(o.tax_id_last4, '') <> '' and o.tax_id_last4 <> right(v_tin, 4)) then
      v_reason := 'the tax ID does not match one on another payee record for this person';
    end if;
  end if;
  -- The legal name must carry the last name the person confirmed with, or
  -- someone holding the link could file a different identity.
  if v_reason is null then
    v_keys := public.tax_info__name_keys(r.vendor_id, r.staff_id);
    if not exists (select 1 from unnest(v_keys) k
                    where length(k) >= 2 and position(k in public.tax_info__name_key(v_legal)) > 0) then
      v_reason := 'the legal name does not include the name the CRM has for this payee';
    end if;
  end if;
  -- A first tax ID (nothing on file to compare with) is never used unchecked:
  -- whoever holds a forwarded link could otherwise file any number. The office
  -- confirms it with the person, then applies it with the PIN.
  if v_reason is null and coalesce(v.tax_id_encrypted, '') = '' and coalesce(v.tax_id, '') = ''
     and coalesce(v_staff_last4, '') = '' then
    v_reason := 'first tax ID for this payee: confirm it with the person before applying';
  end if;

  insert into public.tax_info_submission (
    request_id, vendor_id, staff_id, legal_name, business_name, tax_classification, classification_other,
    exempt_payee_code, tax_id_type, tax_id_encrypted, tax_id_last4,
    address_street, address_city, address_state, address_zip, backup_withholding,
    cert_version, cert_text, signature_name, submit_ip, user_agent,
    w9_storage_path, w9_file_name, w9_content_type, w9_size_bytes,
    outcome, review_reason, onfile_last4, onfile_legal_name)
  values (
    r.id, r.vendor_id, r.staff_id, v_legal, nullif(btrim(p->>'business_name'), ''),
    coalesce(p->>'classification', 'individual'), nullif(btrim(p->>'classification_other'), ''),
    nullif(btrim(p->>'exempt_payee_code'), ''), v_type,
    encode(extensions.pgp_sym_encrypt(v_tin, v_key), 'base64'), right(v_tin, 4),
    btrim(p->>'street'), btrim(p->>'city'), v_state, v_zip,
    coalesce((p->>'backup_withholding')::boolean, false),
    p->>'cert_version', p->>'cert_text', btrim(p->>'signature_name'),
    left(p->>'ip', 100), left(p->>'user_agent', 500),
    nullif(p->>'w9_storage_path', ''), left(nullif(p->>'w9_file_name', ''), 200),
    nullif(p->>'w9_content_type', ''), nullif(p->>'w9_size_bytes', '')::bigint,
    case when v_reason is null then 'applied' else 'needs_review' end, v_reason,
    nullif(v.tax_id_last4, ''), nullif(btrim(v.legal_name), ''))
  returning id into v_sub;

  update public.tax_info_request set submitted_at = now() where id = r.id;

  if v_reason is null then
    perform public.tax_info__apply(v_sub, null, null, left(p->>'ip', 100));
  else
    insert into public.ssn_access_log (user_id, user_email, action, staff_id, vendor_id, success, ip_address)
    values (null, 'tax info link', 'tax_info_link_held', r.staff_id, r.vendor_id, true, left(p->>'ip', 100));
  end if;

  return jsonb_build_object('ok', true, 'outcome', case when v_reason is null then 'applied' else 'needs_review' end,
                            'staff_id', r.staff_id, 'submission_id', v_sub);
end;
$$;
revoke all on function public.tax_info_portal_submit(jsonb) from public, anon, authenticated;
grant execute on function public.tax_info_portal_submit(jsonb) to service_role;

-- ── Office: held submissions ────────────────────────────────────────────────
create or replace function public.tax_info_review_list()
returns table (submission_id uuid, vendor_id uuid, staff_id uuid, payee_name text,
               legal_name text, tax_id_type text, new_last4 text, on_file_last4 text,
               review_reason text, has_upload boolean, created_at timestamptz,
               link_made_by text)
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
begin
  if not public.can_send_tax_info_requests() then
    raise exception 'Not authorized' using errcode = '42501';
  end if;
  return query
  select ts.id, ts.vendor_id, ts.staff_id,
         coalesce(nullif(btrim(s.first_name || ' ' || s.last_name), ''), v.display_name, v.name),
         ts.legal_name, ts.tax_id_type, ts.tax_id_last4, v.tax_id_last4,
         ts.review_reason, ts.w9_storage_path is not null, ts.created_at,
         (select up.email from public.user_profile up where up.id = tr.created_by)
    from public.tax_info_submission ts
    join public.tax_info_request tr on tr.id = ts.request_id
    join public.vendor v on v.id = ts.vendor_id
    left join public.staff s on s.id = ts.staff_id
   where ts.outcome = 'needs_review' and ts.reviewed_at is null
   order by ts.created_at;
end;
$$;
revoke all on function public.tax_info_review_list() from public, anon;
grant execute on function public.tax_info_review_list() to authenticated;

create or replace function public.tax_info_review_decide(
  p_submission_id uuid, p_apply boolean, p_pin text, p_note text default null)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  s       public.tax_info_submission%rowtype;
  v_check jsonb;
  v_email text;
  v_actor uuid := public.effective_actor_uuid(auth.uid());
begin
  if not (public.can_send_tax_info_requests() and public._can_access_ssn()) then
    raise exception 'Not authorized' using errcode = '42501';
  end if;
  v_check := public._check_sensitive_doc_pin(p_pin, 'tax_info_review', null, null);
  if v_check ? 'error' then
    return v_check - 'attempt_failed';
  end if;
  select * into s from public.tax_info_submission where id = p_submission_id for update;
  if not found or s.outcome <> 'needs_review' or s.reviewed_at is not null then
    return jsonb_build_object('ok', false, 'error', 'not_waiting');
  end if;
  if not p_apply and length(btrim(coalesce(p_note, ''))) < 3 then
    return jsonb_build_object('ok', false, 'error', 'note_required');
  end if;
  -- Apply only over what was on file when the person sent it: if the office or
  -- another submission changed the vendor since, look again.
  if p_apply and exists (
       select 1 from public.vendor v where v.id = s.vendor_id
          and (nullif(v.tax_id_last4, '') is distinct from s.onfile_last4
               or nullif(btrim(v.legal_name), '') is distinct from s.onfile_legal_name)
          for update) then
    return jsonb_build_object('ok', false, 'error', 'changed_since');
  end if;
  select email into v_email from public.user_profile where id = auth.uid();

  update public.tax_info_submission
     set reviewed_by = v_actor, reviewed_at = now(),
         review_decision = case when p_apply then 'applied' else 'rejected' end,
         review_note = nullif(btrim(p_note), '')
   where id = s.id;

  if p_apply then
    perform public.tax_info__apply(s.id, auth.uid(), v_email, null);
  else
    insert into public.ssn_access_log (user_id, user_email, action, staff_id, vendor_id, success)
    values (auth.uid(), v_email, 'tax_info_link_rejected', s.staff_id, s.vendor_id, true);
  end if;
  return jsonb_build_object('ok', true, 'decision', case when p_apply then 'applied' else 'rejected' end);
end;
$$;
revoke all on function public.tax_info_review_decide(uuid, boolean, text, text) from public, anon;
grant execute on function public.tax_info_review_decide(uuid, boolean, text, text) to authenticated;

comment on table public.tax_info_request is
  'One-time W-9 links for 1099 payees (no login). Only the token hash is stored. RLS on, no client grant; use the tax_info_* functions.';
comment on table public.tax_info_submission is
  'Electronic W-9 submissions from tax info links: typed W-9 fields, encrypted TIN, the signed certification text. Applied to vendor unless it conflicts with what is on file.';
