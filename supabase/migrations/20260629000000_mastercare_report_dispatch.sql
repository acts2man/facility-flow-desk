-- MasterCare Outstanding Report — weekly send accountability ledger.
--
-- One row per weekly MasterCare Outstanding Report send cycle. A row starts life
-- as status='ready' (the weekly snapshot is prepared and awaiting a human to send
-- it), and flips to status='sent' once the report is emailed to MasterCare via the
-- send-mastercare-report edge function. The report page reads the latest row to
-- drive a banner: "ready to send" (actionable) or "Sent by <name> · <when>"
-- (accountability — RSC/execs can see who completed it and when).
--
-- RUN THIS IN THE SUPABASE EDITOR FIRST — before publishing the frontend. The
-- /MastercareOutstandingReport banner + the send flow's dispatch lookup will
-- error if this table doesn't exist yet.
--
-- No RLS is declared here, matching the existing intercompany_transfer table:
-- authenticated app users read it directly through the anon client, and the
-- send-mastercare-report edge function writes the 'sent' stamp with the service
-- role (which bypasses RLS regardless). Idempotent: safe to re-run.
--
-- The snapshot columns (total_owing … collected_this_week) hold the figures as of
-- the moment the row was prepared, so the banner can show context without re-running
-- the three report RPCs. They are display-only and never drive billing.

create table if not exists public.mastercare_report_dispatch (
  id                  uuid primary key default gen_random_uuid(),
  week_of             date,                       -- Monday (or chosen anchor) of the report week
  status              text default 'ready',       -- ready | sent
  report_date         date,                       -- date the snapshot was taken
  -- Snapshot figures (display-only; mirror the report page KPIs at prep time).
  total_owing         numeric,
  total_past_due      numeric,
  ytd_billed          numeric,
  ytd_collected       numeric,
  ytd_net             numeric,
  collected_this_week numeric,
  -- Send attribution (filled by send-mastercare-report on a real, non-test send).
  recipient_email     text,
  sent_at             timestamptz,
  sent_by_email       text,
  sent_by_name        text,
  is_test_send        boolean default false,
  created_at          timestamptz default now()
);

-- The banner reads "latest row" and "latest ready row"; index the columns it sorts/filters on.
create index if not exists mastercare_report_dispatch_week_of_idx
  on public.mastercare_report_dispatch (week_of desc);
create index if not exists mastercare_report_dispatch_status_idx
  on public.mastercare_report_dispatch (status);
create index if not exists mastercare_report_dispatch_created_at_idx
  on public.mastercare_report_dispatch (created_at desc);
