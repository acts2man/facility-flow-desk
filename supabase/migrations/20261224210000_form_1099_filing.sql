-- 1099 Filing screen (/form-1099-filing): two read functions.
--
-- 1. form_1099_filing_rows(year)
--    One row per (paying company, recipient, form type) for a tax year, with
--    what the filing needs to know: the amount THAT company paid, whether it
--    meets the year's reporting floor (applied per company, because each
--    company files its own 1099s under its own EIN), W-9 / TIN / address
--    readiness, and the company's own EIN, legal name, address and phone.
--    The money comes from form_1099_report_rows(year), the one 1099 sum the
--    report, the vendor YTD, the auto-flag and the payment warning already
--    share (its by_llc split). Nothing is stored; no total is written anywhere.
--    It returns the recipient's TIN LAST 4 ONLY, never the full number.
--    Gate: has_finance_access(), the same predicate get_form_1099_report()
--    uses, so nobody reads more here than the 1099 Report already shows them.
--    From tax year 2027 on no reporting floor is set yet (the IRS adjusts it
--    for inflation): threshold and meets_threshold come back NULL, so no row
--    counts as a filing recipient and the export refuses that year.
--
-- 2. form_1099_iris_export(pin, year, company)
--    The full recipient TINs for ONE company and ONE year, for the IRIS upload
--    file. Gate: has_finance_access() AND _can_access_ssn() (the SSN reveal
--    gate) AND can_run_payout() (the payroll seats, the SQL twin of the
--    screen's PayrollAccessGuard / canViewPayRates, so the database gate is no
--    wider than the page) AND the one 6-digit PIN (_check_sensitive_doc_pin, the same check
--    reveal_ssn uses: 5 wrong tries lock it for 15 minutes). Every export
--    writes one ssn_access_log row per recipient whose number is returned
--    (action 'iris_1099_export'), and a wrong PIN writes 'pin_failed', the
--    same log reveal_ssn writes. Before the PIN is checked it also refuses a
--    company with no llc row (for example 'UNASSIGNED': those forms can never
--    be filed under it) and a year with no known floor (2027 on). Only
--    recipients that meet the floor and have a readable TIN, a TIN type and a
--    complete, well-formed address (5-digit or ZIP+4 ZIP, 2-letter state) are
--    returned; the rest come back in "skipped" with the reason, never with a
--    number.
--
-- Both are SECURITY DEFINER with search_path = public, pg_temp; PUBLIC and
-- anon are revoked, only authenticated may execute. No table, view, policy,
-- trigger or cron job is created. No existing function is changed.

create or replace function public.form_1099_filing_rows(p_tax_year int)
returns table (
  llc_id               text,
  payer_name           text,     -- llc.name (the legal name on file)
  payer_dba            text,
  payer_ein            text,
  payer_address        text,     -- llc.principal_address, one line "street, city, ST zip"
  payer_phone          text,
  payer_known          boolean,  -- false: the payments carry an llc_id with no llc row
  form_type            text,     -- 'nec' | 'misc_rent'
  vendor_id            uuid,
  staff_id             uuid,
  recipient_name       text,     -- the report's payee name
  recipient_legal_name text,     -- vendor.legal_name when set
  amount               numeric,  -- what THIS company paid THIS recipient on THIS form
  threshold            numeric,
  meets_threshold      boolean,
  has_w9               boolean,  -- W-9 box ticked or a W-9 uploaded (vendor1099.js rule)
  tax_id_type          text,
  tax_id_last4         text,
  has_tin              boolean,  -- an encrypted TIN is stored in the current format
  tin_unreadable       boolean,  -- a TIN is stored in the retired format and must be re-entered
  address_street       text,
  address_city         text,
  address_state        text,
  address_zip          text
)
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
begin
  if not public.has_finance_access() then
    raise exception 'Not authorized to read 1099 filing' using errcode = '42501';
  end if;

  return query
  with r as (
    select * from public.form_1099_report_rows(p_tax_year) x
     where x.form_type in ('nec', 'misc_rent')
  ),
  split as (
    select r.form_type, r.vendor_id, r.staff_id, r.payee_name,
           nullif(e->>'llc_id', '') as llc_id,
           coalesce((e->>'total')::numeric, 0) as amount
      from r, jsonb_array_elements(coalesce(r.by_llc, '[]'::jsonb)) e
  )
  select
    coalesce(s.llc_id, '(none)')                          as llc_id,
    l.name                                                as payer_name,
    l.dba_name                                            as payer_dba,
    l.ein                                                 as payer_ein,
    l.principal_address                                   as payer_address,
    l.phone                                               as payer_phone,
    (l.llc_id is not null)                                as payer_known,
    s.form_type,
    s.vendor_id,
    s.staff_id,
    s.payee_name                                          as recipient_name,
    nullif(btrim(v.legal_name), '')                       as recipient_legal_name,
    s.amount,
    case when p_tax_year >= 2027 then null
         else public.form_1099_threshold(p_tax_year) end  as threshold,
    case when p_tax_year >= 2027 then null
         else s.amount >= public.form_1099_threshold(p_tax_year) end as meets_threshold,
    (v.w9_on_file is true or coalesce(btrim(v.w9_url), '') <> '') as has_w9,
    v.tax_id_type,
    v.tax_id_last4,
    (coalesce(v.tax_id_encrypted, '') <> ''
       and v.tax_id_encrypted !~ '^[0-9a-f]{24}:[0-9a-f]+$') as has_tin,
    (coalesce(v.tax_id_encrypted, '') ~ '^[0-9a-f]{24}:[0-9a-f]+$') as tin_unreadable,
    nullif(btrim(v.address_street), '')                   as address_street,
    nullif(btrim(v.address_city), '')                     as address_city,
    nullif(btrim(v.address_state), '')                    as address_state,
    nullif(btrim(v.address_zip), '')                      as address_zip
  from split s
  left join public.llc    l on l.llc_id = s.llc_id
  left join public.vendor v on v.id     = s.vendor_id
  where s.amount <> 0
  order by 1, s.form_type, s.amount desc, s.payee_name;
end;
$$;

comment on function public.form_1099_filing_rows(int) is
  '1099 Filing screen: one row per (paying company, recipient, form) for a tax year, amount per company from form_1099_report_rows, readiness flags, TIN last 4 only. Gate has_finance_access().';

revoke all on function public.form_1099_filing_rows(int) from public, anon;
grant execute on function public.form_1099_filing_rows(int) to authenticated;


create or replace function public.form_1099_iris_export(
  p_pin      text,
  p_tax_year int,
  p_llc_id   text
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_uid     uuid := auth.uid();
  v_email   text;
  v_check   jsonb;
  v_key     text;
  v_tin     text;
  v_rows    jsonb := '[]'::jsonb;
  v_skipped jsonb := '[]'::jsonb;
  r         record;
begin
  if not (public.has_finance_access() and public._can_access_ssn() and public.can_run_payout()) then
    return jsonb_build_object('error', 'not_authorized');
  end if;
  if p_llc_id is null or btrim(p_llc_id) = '' or p_tax_year is null then
    return jsonb_build_object('error', 'company_and_year_required');
  end if;
  -- No floor is set from 2027 on (inflation-adjusted, not published here yet).
  if p_tax_year >= 2027 then
    return jsonb_build_object('error', 'threshold_not_set');
  end if;
  -- A company with no llc row (e.g. 'UNASSIGNED') cannot file: refuse before
  -- the PIN, so no number is decrypted or logged for it.
  if not exists (select 1 from public.llc l where l.llc_id = p_llc_id) then
    return jsonb_build_object('error', 'company_unknown');
  end if;

  select email into v_email from public.user_profile where id = v_uid;
  v_check := public._check_sensitive_doc_pin(p_pin, 'iris_1099_export', null, null);
  if v_check ? 'error' then
    if coalesce((v_check->>'attempt_failed')::boolean, false) then
      insert into public.ssn_access_log (user_id, user_email, action, success)
      values (v_uid, v_email, 'pin_failed', false);
    end if;
    return v_check - 'attempt_failed';
  end if;

  select decrypted_secret into v_key from vault.decrypted_secrets where name = 'ssn_enc_key';
  if v_key is null then
    return jsonb_build_object('error', 'key_unavailable');
  end if;

  for r in
    select f.*, v.tax_id_encrypted
      from public.form_1099_filing_rows(p_tax_year) f
      left join public.vendor v on v.id = f.vendor_id
     where f.llc_id = p_llc_id
       and f.meets_threshold
  loop
    if r.vendor_id is null then
      v_skipped := v_skipped || jsonb_build_object('vendor_id', null, 'form_type', r.form_type, 'reason', 'no_vendor');
      continue;
    end if;
    if not r.has_tin then
      v_skipped := v_skipped || jsonb_build_object('vendor_id', r.vendor_id, 'form_type', r.form_type,
                                                   'reason', case when r.tin_unreadable then 'tin_reenter' else 'tin_missing' end);
      continue;
    end if;
    if coalesce(btrim(r.tax_id_type), '') = '' then
      v_skipped := v_skipped || jsonb_build_object('vendor_id', r.vendor_id, 'form_type', r.form_type, 'reason', 'tin_type_missing');
      continue;
    end if;
    if r.address_street is null or r.address_city is null or r.address_state is null or r.address_zip is null then
      v_skipped := v_skipped || jsonb_build_object('vendor_id', r.vendor_id, 'form_type', r.form_type, 'reason', 'address_missing');
      continue;
    end if;
    if r.address_zip !~ '^[0-9]{5}(-?[0-9]{4})?$' or r.address_state !~ '^[A-Za-z]{2}$' then
      v_skipped := v_skipped || jsonb_build_object('vendor_id', r.vendor_id, 'form_type', r.form_type, 'reason', 'address_invalid');
      continue;
    end if;

    begin
      v_tin := extensions.pgp_sym_decrypt(decode(r.tax_id_encrypted, 'base64'), v_key);
    exception when others then
      v_tin := null;
    end;
    v_tin := regexp_replace(coalesce(v_tin, ''), '\D', '', 'g');
    if v_tin !~ '^\d{9}$' then
      v_skipped := v_skipped || jsonb_build_object('vendor_id', r.vendor_id, 'form_type', r.form_type, 'reason', 'tin_unreadable');
      continue;
    end if;

    insert into public.ssn_access_log (user_id, user_email, action, staff_id, vendor_id, success)
    values (v_uid, v_email, 'iris_1099_export', r.staff_id, r.vendor_id, true);

    v_rows := v_rows || jsonb_build_object(
      'vendor_id', r.vendor_id, 'form_type', r.form_type,
      'tin', v_tin, 'tin_type', r.tax_id_type);
  end loop;

  return jsonb_build_object('rows', v_rows, 'skipped', v_skipped,
                            'llc_id', p_llc_id, 'tax_year', p_tax_year);
end;
$$;

comment on function public.form_1099_iris_export(text, int, text) is
  'IRIS upload file: full recipient TINs for ONE company and year. has_finance_access() AND _can_access_ssn() AND can_run_payout() AND the 6-digit PIN; refuses an unknown company and a year from 2027 on before the PIN; one ssn_access_log row (iris_1099_export) per number returned.';

revoke all on function public.form_1099_iris_export(text, int, text) from public, anon;
grant execute on function public.form_1099_iris_export(text, int, text) to authenticated;

notify pgrst, 'reload schema';
