-- PNI statement recipient = the PRIVATE-PAY BILLING PROFILE email, and ONLY that
-- (Troy, 2026-10-16). PR 1 of the PNI statement work; PR 2 (#926) is the client
-- side and pins this SQL in src/lib/__tests__/pniRecipient.test.js.
--
-- THE RULE
--   A PNI statement recipient comes ONLY from an ACTIVE billing profile whose
--   payer alias canonical is private_pay or private_pay_full_private_pay. Never
--   from a MasterCare, charity subsidy, Kaiser, ILS, CalAIM, ASC, Alta or any
--   other payer's profile, never from payer_alias.invoice_email, and never from
--   resident.responsible_party_email.
--   Among the resident's active private-pay profiles: a valid email first, then
--   primary, then oldest, then id. The email is billing_contact_email, else
--   payer_email; blank counts as none.
--
-- Before this, get_pni_outstanding.recipient_email was the resident's
-- responsible_party_email, which is not a billing-profile field at all.
--
-- What changes:
--   * new public.pni_is_valid_email(text)          — same pattern as isValidEmail()
--   * new public.pni_recipient_profile_id(uuid)    — the one chosen profile, or NULL
--   * new public.pni_recipient_email(uuid)         — that profile's email text, or NULL
--   * new public.pni_has_private_pay_profile(uuid) — any active private-pay profile?
--   * get_pni_outstanding: recipient_email now comes from pni_recipient_email(),
--     and a new last column has_private_pay_profile. Everything else is the
--     live body unchanged. Adding an OUT column changes the return type, so the
--     function is dropped and recreated in this transaction, with the same
--     grants as 20260903131311 (authenticated + service_role, not PUBLIC/anon).
--
-- Not changed: pni_statement rows (stored recipient_email copies stay as they
-- are), get_pni_pay_link (still saves to resident.responsible_party_email), any
-- invoice delivery path. No data is written. No email is sent.

create or replace function public.pni_is_valid_email(p_email text)
returns boolean
language sql
immutable
set search_path to 'public'
as $$
  select coalesce(btrim(p_email) ~* '^[A-Z0-9._%+''-]+@[A-Z0-9.-]+\.[A-Z]{2,}$', false);
$$;

create or replace function public.pni_recipient_profile_id(p_resident_id uuid)
returns uuid
language sql
stable
set search_path to 'public'
as $$
  select bp.id
  from billing_profile bp
  join payer_alias pa on pa.id = bp.payer_alias_id
  cross join lateral (
    select coalesce(nullif(btrim(bp.billing_contact_email), ''), nullif(btrim(bp.payer_email), '')) as email
  ) e
  where bp.resident_id = p_resident_id
    and bp.status = 'active'
    and lower(pa.canonical) in ('private_pay', 'private_pay_full_private_pay')
  order by public.pni_is_valid_email(e.email) desc, (bp.is_primary is true) desc, bp.created_at, bp.id
  limit 1;
$$;

create or replace function public.pni_recipient_email(p_resident_id uuid)
returns text
language sql
stable
set search_path to 'public'
as $$
  select coalesce(nullif(btrim(bp.billing_contact_email), ''), nullif(btrim(bp.payer_email), ''))
  from billing_profile bp
  where bp.id = public.pni_recipient_profile_id(p_resident_id);
$$;

create or replace function public.pni_has_private_pay_profile(p_resident_id uuid)
returns boolean
language sql
stable
set search_path to 'public'
as $$
  select public.pni_recipient_profile_id(p_resident_id) is not null;
$$;

drop function public.get_pni_outstanding(numeric);

create function public.get_pni_outstanding(p_min_owed numeric DEFAULT 0.01)
 RETURNS TABLE(resident_id uuid, resident_name text, resident_status text, discharge_date date, llc_id text, llc_name text, facility_id uuid, facility_name text, home_number text, purchases numeric, deposits numeric, written_off numeric, non_reimbursable numeric, owed numeric, oldest_open_date date, age_days integer, aging_bucket text, last_txn_date date, last_statement_date date, last_statement_status text, open_statement_count integer, recipient_email text, needs_statement boolean, has_private_pay_profile boolean)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
with agg as (
  select t.resident_id,
    sum(case when t.txn_type = 'purchase' and coalesce(t.reimbursable, true) and t.written_off_at is null then t.amount else 0 end) as purchases,
    sum(case when t.txn_type = 'deposit' then t.amount else 0 end) as deposits,
    sum(case when t.txn_type = 'purchase' and t.written_off_at is not null then t.amount else 0 end) as written_off,
    sum(case when t.txn_type = 'purchase' and coalesce(t.reimbursable, true) = false then t.amount else 0 end) as non_reimbursable,
    min(case when t.txn_type = 'purchase' and coalesce(t.reimbursable, true) and t.written_off_at is null then t.transaction_date end) as oldest_open_date,
    max(t.transaction_date) as last_txn_date,
    max(t.created_at) as last_txn_created_at
  from pni_transaction t
  where t.voided_at is null and t.deleted_at is null
  group by t.resident_id
),
stmt as (
  select s.resident_id,
    max(s.statement_date) as last_statement_date,
    max(s.created_at) as last_statement_created_at,
    count(*) filter (where s.status = 'ready_to_send')::int as open_statement_count
  from pni_statement s
  group by s.resident_id
),
stmt_last as (
  select distinct on (s.resident_id) s.resident_id, s.status
  from pni_statement s
  order by s.resident_id, s.statement_date desc, s.created_at desc
),
loc as (
  select distinct on (a.resident_id)
    a.resident_id, f.id as facility_id, f.name as facility_name, f.home_number, f.llc_id
  from assignment a
  join bed b on b.id = a.bed_id
  join room rm on rm.id = b.room_id
  join facility f on f.id = rm.facility_id
  order by a.resident_id, (a.end_date is null) desc, a.start_date desc
),
today as (select (now() at time zone 'America/Los_Angeles')::date as d)
select
  r.id,
  btrim(r.first_name || ' ' || r.last_name),
  r.status,
  r.discharge_date,
  coalesce(loc.llc_id, rf.llc_id, r.llc_id),
  coalesce(nullif(btrim(l.dba_name), ''), l.name),
  coalesce(loc.facility_id, rf.id),
  coalesce(loc.facility_name, rf.name),
  coalesce(loc.home_number, rf.home_number),
  round(a.purchases, 2),
  round(a.deposits, 2),
  round(a.written_off, 2),
  round(a.non_reimbursable, 2),
  round(a.purchases - a.deposits, 2),
  a.oldest_open_date,
  (today.d - a.oldest_open_date)::int,
  case
    when a.oldest_open_date is null then 'n/a'
    when today.d - a.oldest_open_date <= 30 then '0-30'
    when today.d - a.oldest_open_date <= 60 then '31-60'
    when today.d - a.oldest_open_date <= 90 then '61-90'
    else '90+'
  end,
  a.last_txn_date,
  stmt.last_statement_date,
  stmt_last.status,
  coalesce(stmt.open_statement_count, 0),
  public.pni_recipient_email(r.id),
  (stmt.last_statement_date is null
    or a.last_txn_date > stmt.last_statement_date
    or a.last_txn_created_at > stmt.last_statement_created_at),
  public.pni_has_private_pay_profile(r.id)
from agg a
cross join today
join resident r on r.id = a.resident_id
left join loc on loc.resident_id = a.resident_id
left join facility rf on rf.id = r.assigned_facility_id
left join llc l on l.llc_id = coalesce(loc.llc_id, rf.llc_id, r.llc_id)
left join stmt on stmt.resident_id = a.resident_id
left join stmt_last on stmt_last.resident_id = a.resident_id
where coalesce(r.is_soft_deleted, false) = false
  and (a.purchases - a.deposits) >= p_min_owed
order by (a.purchases - a.deposits) desc;
$function$;

-- ── Grants (explicit, last) ────────────────────────────────────────────────
-- Executable ONLY by the owner (postgres), authenticated and service_role —
-- exactly the live ACL of get_pni_outstanding today:
--   {postgres=X/postgres,authenticated=X/postgres,service_role=X/postgres}
-- A new function gets EXECUTE for PUBLIC by default (and anon inherits it),
-- so PUBLIC and anon lose everything first. The four helpers get the same ACL.
revoke all on function public.get_pni_outstanding(numeric) from public, anon;
revoke all on function public.pni_is_valid_email(text) from public, anon;
revoke all on function public.pni_recipient_profile_id(uuid) from public, anon;
revoke all on function public.pni_recipient_email(uuid) from public, anon;
revoke all on function public.pni_has_private_pay_profile(uuid) from public, anon;

grant execute on function public.get_pni_outstanding(numeric) to authenticated, service_role;
grant execute on function public.pni_is_valid_email(text) to authenticated, service_role;
grant execute on function public.pni_recipient_profile_id(uuid) to authenticated, service_role;
grant execute on function public.pni_recipient_email(uuid) to authenticated, service_role;
grant execute on function public.pni_has_private_pay_profile(uuid) to authenticated, service_role;

notify pgrst, 'reload schema';
