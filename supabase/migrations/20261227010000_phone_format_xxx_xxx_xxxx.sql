-- Every stored US phone number reads xxx-xxx-xxxx, and new entries save that way too (owner request 2026-12-24).
--
-- What it does
--   1. public.normalize_us_phone(text): 10 digits, or 1 + 10 digits, becomes 916-555-1234. Anything else is
--      returned UNCHANGED: extensions (x, ext, #), words, two numbers in one box, foreign or short numbers.
--   2. Rewrites the existing values once. Every changed value is first saved in public.phone_format_backup
--      (table, column, row id, old, new), so it can be undone with the rollback file.
--   3. A BEFORE INSERT/UPDATE trigger on each table normalizes the phone columns on every save from then on.
-- Every table's own triggers stay ON during the rewrite (no guard, audit or updated_at trigger is paused). Read from
-- live 2026-12-25: the only trigger that could change another column is the billing_profile private-pay guard, and
-- only for a private-pay profile of a bed-lease resident; no such profile holds a phone, and the local proof shows
-- only the phone column moves. If a guard ever rejects one table's rewrite, that table is skipped (notice) and the
-- rest still run. Left out on purpose: resident_transportation (paid-ride guards) and mc_lt_track (statement trigger),
-- plus bed_lease_facility (retired).
-- Nothing reads these columns by exact format: texting (resident.sms_phone) is empty on live, tel: links strip
-- punctuation, the search bar compares digits only.

create or replace function public.normalize_us_phone(p text)
returns text
language sql
immutable
set search_path = public, pg_temp
as $$
  select case
    when p is null then null
    when p ~* '[a-z#*/@]' then p
    when length(regexp_replace(p, '\D', '', 'g')) = 10
      then regexp_replace(regexp_replace(p, '\D', '', 'g'), '^(\d{3})(\d{3})(\d{4})$', '\1-\2-\3')
    when length(regexp_replace(p, '\D', '', 'g')) = 11 and regexp_replace(p, '\D', '', 'g') like '1%'
      then regexp_replace(regexp_replace(p, '\D', '', 'g'), '^1(\d{3})(\d{3})(\d{4})$', '\1-\2-\3')
    else p
  end
$$;

create table if not exists public.phone_format_backup (
  id bigserial primary key,
  table_name text not null,
  column_name text not null,
  row_id text not null,
  old_value text,
  new_value text,
  changed_at timestamptz not null default now()
);
alter table public.phone_format_backup enable row level security;
revoke all on public.phone_format_backup from anon, authenticated, public;
-- No policy and no grant: only the database owner (and a migration) can read or write it.

create or replace function public.normalize_phone_columns()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
declare
  j jsonb := to_jsonb(new);
  a text;
begin
  foreach a in array tg_argv loop
    if j ? a and jsonb_typeof(j -> a) = 'string' then
      j := jsonb_set(j, array[a], to_jsonb(public.normalize_us_phone(j ->> a)));
    end if;
  end loop;
  new := jsonb_populate_record(new, j);
  return new;
end
$$;

do $$
declare
  spec text[][] := array[
    ['resident','responsible_party_phone'],['resident','sms_phone'],['resident','current_pcp_phone'],
    ['resident','dentist_phone'],['resident','pharmacy_other_phone'],['resident','pharmacy_other_fax'],
    ['resident_contact','phone'],['billing_profile','billing_contact_phone'],['billing_contact','phone'],['staff','contact_phone'],
    ['facility','phone'],['llc','phone'],['vendor','contact_phone'],['communication_contact','phone'],
    ['cardholder_contact','phone'],['pharmacy','phone'],['pharmacy','fax'],
    ['pre_assessment','rp_phone_primary'],['pre_assessment','rp_phone_secondary'],
    ['pre_assessment','referral_contact_phone'],['pre_assessment','attending_physician_phone'],
    ['accounting_customer','contact_phone'],['admin_personnel','contact_phone'],
    ['business_associate_agreement','contact_phone'],['facility_insurance_policy','agent_phone'],
    ['facility_lease','landlord_phone'],['facility_licensing_visit','lpa_phone'],
    ['facility_licensing_visit','supervisor_phone'],['facility_maintenance','technician_phone'],
    ['facility_service_contract','contact_phone'],['facility_utility_account','contact_phone'],
    ['maintenance_vendor','contact_phone'],    ['outside_placement_partner','contact_phone'],['outside_placement_partner','phone'],
    ['partner_facility','contact_phone'],
    ['in_person_assessment','case_manager_phone'],['in_person_assessment','cell_phone_number'],
    ['in_person_assessment','dialysis_clinic_phone'],['in_person_assessment','dialysis_transport_phone'],
    ['in_person_assessment','home_health_hospice_phone'],['in_person_assessment','incontinent_supplies_phone'],
    ['in_person_assessment','outside_placement_agent_phone'],['in_person_assessment','oxygen_company_phone'],
    ['in_person_assessment','payee_phone'],['in_person_assessment','physician_phone'],
    ['in_person_assessment','psychiatrist_phone'],['in_person_assessment','substance_clinic_phone'],
    ['in_person_assessment','wound_provider_phone']
  ];
  t text;
  tables text[];
  cols text[];
  i int;
  n bigint;
begin
  select array_agg(distinct spec[g][1]) into tables
  from generate_series(1, array_length(spec, 1)) g
  where exists (select 1 from information_schema.columns c
                where c.table_schema = 'public' and c.table_name = spec[g][1] and c.column_name = 'id')
    and exists (select 1 from information_schema.tables tt
                where tt.table_schema = 'public' and tt.table_name = spec[g][1] and tt.table_type = 'BASE TABLE');

  foreach t in array tables loop
    cols := array[]::text[];
    for i in 1 .. array_length(spec, 1) loop
      if spec[i][1] = t and exists (select 1 from information_schema.columns c
           where c.table_schema = 'public' and c.table_name = t and c.column_name = spec[i][2]
             and c.data_type in ('text', 'character varying')) then
        cols := cols || spec[i][2];
      end if;
    end loop;
    continue when coalesce(array_length(cols, 1), 0) = 0;

    -- Save the old value of every number that will change, then rewrite it, all triggers on. One table's
    -- failure undoes only that table (its backup rows too) and the rest continue.
    begin
      for i in 1 .. array_length(cols, 1) loop
        execute format(
          'insert into public.phone_format_backup (table_name, column_name, row_id, old_value, new_value) '
          'select %L, %L, id::text, %I, public.normalize_us_phone(%I) from public.%I '
          'where %I is not null and public.normalize_us_phone(%I) is distinct from %I',
          t, cols[i], cols[i], cols[i], t, cols[i], cols[i], cols[i]);
        execute format(
          'update public.%I set %I = public.normalize_us_phone(%I) '
          'where %I is not null and public.normalize_us_phone(%I) is distinct from %I',
          t, cols[i], cols[i], cols[i], cols[i], cols[i]);
      end loop;
    exception when others then
      raise notice 'phone format: % skipped (%)', t, sqlerrm;
    end;

    execute format('drop trigger if exists trg_normalize_phone on public.%I', t);
    execute format(
      'create trigger trg_normalize_phone before insert or update on public.%I '
      'for each row execute function public.normalize_phone_columns(%s)',
      t, (select string_agg(quote_literal(c), ',') from unnest(cols) c));
  end loop;
end
$$;
