-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
create table if not exists billing_org (
  id          uuid primary key default gen_random_uuid(),
  domain      text not null unique,
  name        text not null,
  org_type    text not null,
  notes       text,
  group_together boolean not null default true,
  created_at  timestamptz not null default now(),
  constraint billing_org_type_check check (org_type in
    ('conservator','public_guardian','rep_payee','placement_agency','payer','other'))
);

comment on table billing_org is
  'Known billing ORGANIZATIONS keyed by email domain. Only domains listed here
   are grouped as one organisation in collections. Consumer domains (gmail,
   yahoo, ...) are deliberately absent: those addresses belong to unrelated
   families and must never be merged into a shared thread.';
comment on column billing_org.group_together is
  'False = list the org name but keep each address its own group.';

alter table billing_org enable row level security;

create policy billing_org_read on billing_org for select to authenticated
  using (has_finance_access() or _has_functional_role(
         array['executive_director','app_manager','accounting_manager',
               'resident_services_coordinator']));

create policy billing_org_write on billing_org for all to authenticated
  using      (_has_functional_role(array['executive_director','app_manager','accounting_manager']))
  with check (_has_functional_role(array['executive_director','app_manager','accounting_manager']));

insert into billing_org (domain, name, org_type, notes) values
  ('cepsonline.org',        'CEPS',                       'conservator',
   'Cases assigned alphabetically across several case managers; one organisation.'),
  ('saccounty.gov',         'Sacramento County',          'public_guardian', null),
  ('edcgov.us',             'El Dorado County',           'public_guardian', null),
  ('webpayee.com',          'WebPayee',                   'rep_payee', null),
  ('aseniorconnection.com', 'A Senior Connection',        'placement_agency', null),
  ('mastercareplan.com',    'MasterCare',                 'payer', null),
  ('ilshealth.com',         'ILS',                        'payer', null)
on conflict (domain) do nothing;
