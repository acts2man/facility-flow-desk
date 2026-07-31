-- ============================================================================
-- invoice-resend-sweep — pg_cron job that auto-resends unsent invoices
-- ============================================================================
-- Fires the `send-invoices` edge function every 10 minutes in BLANKET-SWEEP
-- mode (no force_real, no invoice_id/invoice_ids), so invoices that are queued,
-- stranded mid-'sending', or transiently 'failed' get re-fired without a human
-- noticing and clicking Send. See supabase/functions/send-invoices/index.ts.
--
-- SAFETY GATES (all enforced inside the edge function, not here):
--   * The function's verify_jwt stays TRUE. This job authenticates by sending
--     the SERVICE-ROLE key in the Authorization header. Do NOT set
--     verify_jwt = false for send-invoices — it does real sends and has no
--     internal role check.
--   * On top of the JWT, the blanket-sweep path requires a shared cron_token in
--     the body, matched against the INVOICE_SWEEP_CRON_TOKEN function secret. A
--     signed-in browser session alone can never trigger a mass send.
--   * While app_config.email_sandbox != 'off' the blanket sweep selects and
--     sends NOTHING and returns { ok:true, skipped:'sandbox_on' }. A sandbox
--     send would still flip the invoice to 'sent' and it would then never reach
--     the real payer. So this job ships DORMANT: it wakes up only when sandbox
--     is turned off.
--   * The sweep takes 25 invoices per run and parks any invoice that burns 5
--     delivery attempts as 'manual_delivery_required'. It never re-picks
--     'manual_delivery_required' or 'sent'.
--
-- ── PREREQUISITE: two Vault secrets (NEVER hardcode either key in SQL) ───────
-- Both are read at FIRE TIME, so rotating either one takes effect immediately
-- with no need to reschedule this job.
--
--   select vault.create_secret('<service-role key>',        'service_role_key');
--   select vault.create_secret('<INVOICE_SWEEP_CRON_TOKEN>','invoice_sweep_cron_token');
--
-- The SAME token value must also be set as the edge-function secret:
--   supabase secrets set INVOICE_SWEEP_CRON_TOKEN=<same value>
-- (If they disagree, every run returns 401 and nothing is sent — fail-closed.)
-- ============================================================================

create extension if not exists pg_cron;
create extension if not exists pg_net;

do $$
declare
  v_svc   text;
  v_token text;
begin
  select decrypted_secret into v_svc
    from vault.decrypted_secrets where name = 'service_role_key';
  select decrypted_secret into v_token
    from vault.decrypted_secrets where name = 'invoice_sweep_cron_token';

  -- Refuse to install a job that could only ever 401. Better to fail the
  -- migration loudly than to schedule a sweep that silently never sends.
  if coalesce(v_svc, '') = '' then
    raise exception
      'Vault secret "service_role_key" is missing. Run: select vault.create_secret(''<service-role key>'', ''service_role_key''); then re-run this migration.';
  end if;
  if coalesce(v_token, '') = '' then
    raise exception
      'Vault secret "invoice_sweep_cron_token" is missing. Run: select vault.create_secret(''<INVOICE_SWEEP_CRON_TOKEN>'', ''invoice_sweep_cron_token''); then re-run this migration.';
  end if;

  -- Idempotent (re)install: drop any prior job of this name before scheduling
  -- so re-running the migration never leaves two sweeps racing each other.
  if exists (select 1 from cron.job where jobname = 'invoice-resend-sweep') then
    perform cron.unschedule('invoice-resend-sweep');
  end if;

  -- Mirrors the net.http_post shape used by the issue-timesheet-links cron: URL
  -- + Bearer service-role key in the headers + a JSON body carrying the shared
  -- cron token. The vault lookups live INSIDE the scheduled command, so no key
  -- is ever written into cron.job.command.
  perform cron.schedule(
    'invoice-resend-sweep',
    '*/10 * * * *',
    $job$
    select net.http_post(
      url := 'https://ntkmjjfjlipdqxkykrtw.supabase.co/functions/v1/send-invoices',
      headers := jsonb_build_object(
        'Content-Type', 'application/json',
        'Authorization', 'Bearer ' || (
          select decrypted_secret from vault.decrypted_secrets where name = 'service_role_key'
        )
      ),
      -- Blanket sweep: NO force_real, NO invoice_id/invoice_ids. Adding either
      -- here would turn this into an unattended real-send of named invoices.
      body := jsonb_build_object(
        'cron_token', (
          select decrypted_secret from vault.decrypted_secrets where name = 'invoice_sweep_cron_token'
        )
      ),
      -- pg_net stops WAITING after this; it does not cancel the function. The
      -- 25-invoice batch is sized to finish well inside it.
      timeout_milliseconds := 120000
    );
    $job$
  );
end
$$;

-- ── Teardown (uncomment and run to stop the sweep) ───────────────────────────
-- Removing the schedule is the kill switch: the edge function itself is
-- unchanged for the UI (Send Now / resend keep working with no cron_token).
-- select cron.unschedule('invoice-resend-sweep');

-- ── Observability ────────────────────────────────────────────────────────────
-- Job + last runs:
--   select * from cron.job where jobname = 'invoice-resend-sweep';
--   select * from cron.job_run_details
--     where jobid = (select jobid from cron.job where jobname = 'invoice-resend-sweep')
--     order by start_time desc limit 20;
-- What the function actually replied (pg_net response bodies):
--   select id, status_code, content from net._http_response order by id desc limit 20;
-- What actually went out (append-only ledger written by send-invoices):
--   select * from invoice_delivery_log order by created_at desc limit 50;
