-- Capture the submitting IP on caregiver-link time-off requests, mirroring
-- timecard.submit_ip (which the caregiver timesheet submission already records).
-- Additive + nullable: existing rows and every other write path are unaffected.
-- No new table (per scope) — this only extends public.time_off.
alter table public.time_off
  add column if not exists submit_ip text;

comment on column public.time_off.submit_ip is
  'Client IP captured when a request is submitted via the caregiver timesheet link (requested_via=''caregiver_link''). Null for CRM/scheduler-authored rows.';
