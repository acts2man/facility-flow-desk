-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
alter table payer_alias
  add constraint payer_alias_collections_track_check
  check (collections_track is null or collections_track in
    ('private_pay','program_fast','program_slow','mastercare','excluded'));

alter table collections_cadence
  add constraint collections_cadence_track_check check (track in
    ('private_pay','program_fast','program_slow','mastercare','excluded'));

alter table collections_cadence
  add column if not exists pre_due_days_manual int[],
  add column if not exists pre_due_auto_send boolean not null default false;

comment on column collections_cadence.pre_due_days is
  'Pre-due days for EMAILED invoices. With pre_due_auto_send=true these send automatically and never reach the worklist.';
comment on column collections_cadence.pre_due_days_manual is
  'Pre-due days for HAND-DELIVERED invoices (delivery_status=manual_delivered). These always surface as human tasks.';
comment on column collections_cadence.pre_due_auto_send is
  'True = emailed pre-due reminders send automatically; the accountant is not involved until day 1 past due.';

update collections_cadence
set pre_due_days        = '{7,3,1}',
    pre_due_days_manual = '{7,3,1}',
    pre_due_auto_send   = true
where track = 'private_pay';
