-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
alter table collections_cadence
  add column if not exists pre_due_auto_send_from date;

comment on column collections_cadence.pre_due_auto_send_from is
  'Auto-send activates on this date. Before it, emailed pre-due reminders surface as a manual batch button. Null = never auto-send. Change this date to move or pause activation - no code push.';

update collections_cadence
set pre_due_auto_send_from = date '2026-09-27'
where track = 'private_pay';
