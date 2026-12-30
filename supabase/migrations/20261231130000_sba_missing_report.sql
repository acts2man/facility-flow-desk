-- SBA report: active residents with no document typed "sba", plus billing-profile "worth checking" flags.
-- READ ONLY. Writes nothing, changes no billing profile, retypes no document.
-- Access (this function is the gate; the screen role list mirrors it): primary or backup role
-- resident_services_coordinator, accounting_manager, executive_director, app_manager, office_manager.
-- Not every seat that can read resident documents: the report also shows profile rates, which are billing data.
-- The CRM does not store an SBA's rate, dates or home as fields (only the file), so the profile flags compare what the
-- CRM does hold: last invoice vs current home / LLC / profile rate, profile last touched before the newest SBA upload,
-- MasterCare profile with no authorization dates. They are "worth checking", never "wrong".
create or replace function public.can_view_sba_report()
returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select public.records_role_in(array['resident_services_coordinator','accounting_manager','executive_director','app_manager','office_manager' /* sba_report_roles */]);
$$;
revoke all on function public.can_view_sba_report() from public, anon;
grant execute on function public.can_view_sba_report() to authenticated, service_role;

create or replace function public.sba_missing_report()
returns table (
  resident_id uuid, resident_name text, home_number text, home_name text, llc_name text, payer text,
  tier text,
  sba_count int, last_sba_date date,
  file_verdict text,
  other_files text,
  may_be_out_of_date boolean, out_of_date_reason text,
  profile_flags text
)
language plpgsql stable security definer set search_path = public, pg_temp as $$
#variable_conflict use_column
begin
  if not public.can_view_sba_report() then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  return query
  with cur as (
    select distinct on (a.resident_id) a.resident_id, a.start_date, f.id fid, f.name fname, f.home_number::text hn, f.llc_id, l.name lname
      from public.assignment a
      join public.bed b on b.id = a.bed_id join public.room rm on rm.id = b.room_id
      join public.facility f on f.id = rm.facility_id left join public.llc l on l.llc_id = f.llc_id
     where a.status = 'active' and a.end_date is null
     order by a.resident_id, a.start_date desc),
  pay as (
    select bp.resident_id,
           string_agg(distinct pa.alias, ', ') aliases,
           bool_or(pa.canonical = 'mastercare_long_term') is_mc,
           bool_or(pa.authorization_required) auth_req
      from public.billing_profile bp join public.payer_alias pa on pa.id = bp.payer_alias_id
     where bp.status = 'active' and not coalesce(bp.is_soft_deleted, false)
     group by 1),
  mcp as (
    select distinct on (bp.resident_id) bp.id, bp.resident_id, bp.rate_amount, bp.authorization_start_date, bp.updated_at
      from public.billing_profile bp join public.payer_alias pa on pa.id = bp.payer_alias_id
     where pa.canonical = 'mastercare_long_term' and bp.status = 'active' and not coalesce(bp.is_soft_deleted, false)
     order by bp.resident_id, bp.start_date desc nulls last),
  inv as (
    select distinct on (i.billing_profile_id) i.billing_profile_id, i.facility_id, i.llc_id, i.total, i.period_start, i.period_end
      from public.accounting_invoice i
     where not coalesce(i.is_soft_deleted, false) and i.voided_at is null and i.status <> 'void' and i.total > 0
       and i.period_start <= (now() at time zone 'America/Los_Angeles')::date
     order by i.billing_profile_id, i.period_start desc),
  docs as (
    select d.resident_id,
           count(*) filter (where d.document_type = 'sba')::int n_sba,
           max(coalesce(d.uploaded_at, d.created_at)) filter (where d.document_type = 'sba') last_sba,
           string_agg(d.document_name || ' [' || d.document_type || ']', '; ' order by d.document_name)
             filter (where d.document_type <> 'sba'
                       and (d.document_name ilike '%sba%' or d.document_name ilike '%loa%' or d.document_name ilike '%authoriz%')) other_files,
           bool_or(true) filter (where d.document_type <> 'sba' and d.document_name ilike '%sba%'
                       and d.document_name not ilike '%end of sba%' and d.document_name not ilike 'notice%') looks_sba
      from public.resident_document d group by 1)
  select r.id,
         btrim(regexp_replace(r.first_name || ' ' || r.last_name, '\s+', ' ', 'g')),
         c.hn, c.fname, c.lname, p.aliases,
         case when p.is_mc then 'mc_long_term' when p.auth_req then 'other_authorization' else 'not_expected' end,
         coalesce(d.n_sba, 0), (d.last_sba at time zone 'America/Los_Angeles')::date,
         case when coalesce(d.n_sba, 0) > 0 then null
              when coalesce(d.looks_sba, false) then 'mislabeled_sba'
              when d.other_files is not null then 'loa_or_other_only'
              else 'none' end,
         d.other_files,
         (coalesce(d.n_sba, 0) > 0 and c.start_date is not null and (d.last_sba at time zone 'America/Los_Angeles')::date < c.start_date),
         case when coalesce(d.n_sba, 0) > 0 and c.start_date is not null and (d.last_sba at time zone 'America/Los_Angeles')::date < c.start_date
              then 'Newest SBA ' || (d.last_sba at time zone 'America/Los_Angeles')::date || ' is older than the current home start ' || c.start_date end,
         nullif(concat_ws('; ',
           case when coalesce(d.n_sba, 0) > 0 and m.id is not null and m.authorization_start_date is null then 'MasterCare profile has no authorization dates' end,
           case when coalesce(d.n_sba, 0) > 0 and i.facility_id is not null and i.facility_id <> c.fid then 'Last invoice is for a different home than the current home' end,
           case when coalesce(d.n_sba, 0) > 0 and i.llc_id is not null and i.llc_id is distinct from c.llc_id then 'Last invoice LLC differs from current home LLC' end,
           case when coalesce(d.n_sba, 0) > 0 and i.total is not null and m.rate_amount is not null and abs(i.total - m.rate_amount) > 0.5
                 and i.period_start = date_trunc('month', i.period_start)::date
                 and (i.period_end is null or i.period_end >= (date_trunc('month', i.period_start) + interval '1 month - 1 day')::date)
                then 'Last full-month invoice ' || i.total || ' differs from profile rate ' || m.rate_amount end,
           case when coalesce(d.n_sba, 0) > 0 and m.id is not null and m.updated_at < d.last_sba then 'Profile not updated since the newest SBA was uploaded' end
         ), '')
    from public.resident r
    left join cur c on c.resident_id = r.id
    left join pay p on p.resident_id = r.id
    left join docs d on d.resident_id = r.id
    left join mcp m on m.resident_id = r.id
    left join inv i on i.billing_profile_id = m.id
   where r.status = 'active' and not coalesce(r.is_soft_deleted, false)
   order by 2;
end;
$$;
revoke all on function public.sba_missing_report() from public, anon;
grant execute on function public.sba_missing_report() to authenticated, service_role;
