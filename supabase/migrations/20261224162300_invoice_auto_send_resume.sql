-- ============================================================================
-- Turn automatic invoice emails back on, after cleaning up what was waiting.
-- Owner decision 2026-12-22 (thread "Check Dec 20 invoice run and email auto-send").
-- ============================================================================
-- WHY: the sweep cron `invoice-resend-sweep` (job 16) last ran 2026-10-28. It was
-- switched off after the 2026-10-28 double send (reminders left invoices in
-- 'sending' and the sweep re-sent them as invoices). That bug was fixed in
-- send-invoices v101 and the kill switch landed in 20261215175000, but nothing
-- turned the sweep back on, and nothing noticed invoices sitting in 'queued'.
-- So the 2026-12-20 private-pay invoices (106, about $188.7k) were created but
-- never emailed.
--
-- WHAT THIS FILE DOES, in order (every row write is guarded by id AND by the
-- exact state read on 2026-12-22; a row that has moved is left alone):
--   1. Voids LLC0008-INV-2026-0064 (January invoice of a resident discharged
--      2026-12-22; no payment, credit or write-off on it) and marks it not_sent.
--   2. Marks nine invoices the sweep must not email as not_sent: a voided
--      December invoice still flagged queued, and eight invoices (one December,
--      seven January) that were paid in full before they were ever sent. An
--      invoice with a $0 balance needs no bill (and would get a $0 pay link);
--      staff can still send any of them by hand with Resend.
--   3. Moves four January invoices whose "email address" is a note ("CC on file",
--      "Sends in Money Orders", "resident", "Pays for Self - Connect with Admin")
--      to manual delivery, and removes a trailing dot from one address.
--   3a. Puts five December invoices back to 'sent': they were emailed on 11/20 or
--      12/10 and were only re-queued by run_late_fees on 12/11 (fee added). They
--      are not re-sent now, so no payer gets a second copy of December.
--   4. Activates the sweep (job 16). It sends queued invoices whose send time
--      has passed, 10 every 10 minutes (SWEEP_BATCH_SIZE), and still obeys
--      app_config.invoice_auto_send_paused and email_sandbox.
--   5. Adds an hourly watchdog that raises a critical billing alert when an
--      invoice has been waiting to send for more than 3 hours AND sending is not
--      moving (the sweep job is off, the pause switch is on, or no invoice email
--      went out in the last hour although the sweep ran). It closes the alert
--      when the queue is clear.
--      This is what stops a silent stall from happening again. The first-day
--      backlog does not trip it while the sweep is draining the queue.
-- Will be emailed by the sweep after this (read 2026-12-22): about 98 open
-- January private-pay / ASC invoices, plus two MasterCare Long-Term catch-up
-- invoices (LLC0013-INV-2026-0066 Oct, -0067 Nov) approved 2026-12-15.
-- Not touched: six MasterCare Long-Term invoices deliberately parked with a
-- send date in late 2027, and one Alta invoice that already used its 5 tries.
-- ============================================================================

do $$
declare
  v_n int;
begin
  -- 1. Void the January invoice of the discharged resident.
  update public.accounting_invoice
     set status = 'void',
         balance = 0,
         delivery_status = 'not_sent',
         void_reason = 'Resident discharged 2026-12-22, before this billing period.',
         voided_by_email = 'system',
         voided_at = now()
   where id = '251089fe-d85f-4138-8b25-e18f1b3f5d29'
     and number = 'LLC0008-INV-2026-0064'
     and status = 'open'
     and delivery_status = 'queued'
     and coalesce(amount_paid, 0) = 0
     and coalesce(credits_applied, 0) = 0
     and coalesce(write_offs_applied, 0) = 0
     and not exists (select 1 from public.accounting_payment p where p.invoice_id = '251089fe-d85f-4138-8b25-e18f1b3f5d29');
  get diagnostics v_n = row_count;
  if v_n = 1 then
    insert into public.billing_audit_log (resident_id, entity_type, entity_id, action, performed_by, performed_at, notes)
    values ('3c28991c-3716-4ff3-825d-19bbe3749d92', 'Invoice', '251089fe-d85f-4138-8b25-e18f1b3f5d29', 'voided',
            'System', now(), 'Invoice #LLC0008-INV-2026-0064 voided: resident discharged 2026-12-22, before the January period. Never emailed.');
  else
    raise notice 'step 1 skipped: LLC0008-INV-2026-0064 is no longer in the expected state';
  end if;

  -- 2. Never email these two.
  update public.accounting_invoice set delivery_status = 'not_sent'
   where id = 'c9aa27be-7aad-40e6-9b27-24376c7e7c34' and number = 'LLC0003-INV-2026-0190'
     and status = 'void' and delivery_status = 'queued';
  update public.accounting_invoice set delivery_status = 'not_sent'
   where status = 'paid' and coalesce(balance, 0) = 0 and delivery_status = 'queued' and delivered_at is null
     and (id, number) in (
       ('7e286c1a-2401-400a-bb99-e796ecca3df4'::uuid, 'LLC0011-INV-2026-0064'),
       ('154f00aa-4509-46b6-a6d5-f9e48b1cfe7b'::uuid, 'LLC0001-INV-2026-0272'),
       ('d33dceda-f6d1-46bb-af46-8d40b38a3ab7'::uuid, 'LLC0001-INV-2026-0275'),
       ('f5829f19-c465-4162-b608-3e470e72dbfe'::uuid, 'LLC0001-INV-2026-0283'),
       ('d2ca9f0d-e499-4279-9065-e972fa492182'::uuid, 'LLC0004-INV-2026-0139'),
       ('e161a269-3829-4519-bb77-f29d0b6f0ded'::uuid, 'LLC0010-INV-2026-0157'),
       ('7184c2b7-7cea-4370-8ced-fd1c6ab609ea'::uuid, 'LLC0012-INV-2026-0275'),
       ('ef9bb781-d489-4e46-b995-d8327c462a67'::uuid, 'LLC0012-INV-2026-0276'));
  get diagnostics v_n = row_count;
  raise notice 'step 2: % paid invoice(s) marked not_sent', v_n;

  -- 3. Already emailed once; re-queued only by the 12/11 late fee. Back to 'sent'.
  update public.accounting_invoice set delivery_status = 'sent'
   where delivery_status = 'queued'
     and delivered_at is not null
     and scheduled_send_at = '2026-12-11 07:30:00.071497-08'
     and (id, number) in (
       ('4f3b4358-daa4-4f54-8d21-407724e8caa6'::uuid, 'LLC0003-INV-2026-0195'),
       ('f8352f77-88c9-4704-93be-f884ce74ea1b'::uuid, 'LLC0003-INV-2026-0192'),
       ('05d56535-32d9-4932-bc8f-f7a0f145f2ca'::uuid, 'LLC0005-INV-2026-0082'),
       ('58e44236-265d-499a-a1c0-c84bbe53e636'::uuid, 'LLC0003-INV-2026-0194'),
       ('33a5c9aa-aaa8-443c-a8a4-830bb055bf02'::uuid, 'LLC0001-INV-2026-0240'));
  get diagnostics v_n = row_count;
  raise notice 'step 3: % invoice(s) put back to sent', v_n;
  -- Their past-due notice is not sent now; clear the flag so a later status change can never re-send it.
  update public.accounting_invoice set pending_past_due_notice = false
   where pending_past_due_notice is true and delivery_status = 'sent'
     and id in ('4f3b4358-daa4-4f54-8d21-407724e8caa6', 'f8352f77-88c9-4704-93be-f884ce74ea1b',
                '05d56535-32d9-4932-bc8f-f7a0f145f2ca', '58e44236-265d-499a-a1c0-c84bbe53e636',
                '33a5c9aa-aaa8-443c-a8a4-830bb055bf02');

  -- 3b. Four January invoices whose "email" is a note, not an address: hand delivery.
  update public.accounting_invoice set delivery_status = 'manual_delivery_required'
   where delivery_status = 'queued' and delivered_at is null
     and (id, number, delivery_email) in (
       ('a98045b0-d0b8-49f6-8530-03f4d1146fb9'::uuid, 'LLC0002-INV-2026-0065', 'CC on file'),
       ('4b33bae7-84a5-4ecd-977e-9118cc0f82ff'::uuid, 'LLC0002-INV-2026-0067', 'Sends in Money Orders'),
       ('a91b90ef-9824-405d-acd7-af934d566c9c'::uuid, 'LLC0007-INV-2026-0143', 'resident'),
       ('75511eb2-d892-45c2-87c9-eff9e95a5404'::uuid, 'LLC0010-INV-2026-0161', 'Pays for Self - Connect with Admin'));
  get diagnostics v_n = row_count;
  raise notice 'step 3b: % invoice(s) moved to manual delivery', v_n;
  -- 3c. Trailing dot on one address; the billing profile holds the clean one.
  update public.accounting_invoice set delivery_email = 'jenniferkrista43@gmail.com'
   where id = '1b872acc-6d7b-4bf9-b911-9ad1154ea96e' and number = 'LLC0012-INV-2026-0278'
     and delivery_status = 'queued' and delivery_email = 'jenniferkrista43@gmail.com.';
end
$$;

-- 5. Watchdog (defined before the sweep is switched on).
create or replace function public.invoice_send_watchdog()
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_stuck   int;
  v_oldest  timestamptz;
  v_sweep   boolean;
  v_paused  text;
  v_recent  int;
  v_runs    int;
  v_key     constant text := 'invoice_send_stalled';
begin
  select count(*), min(scheduled_send_at)
    into v_stuck, v_oldest
    from public.accounting_invoice
   where delivery_status = 'queued'
     and scheduled_send_at < now() - interval '3 hours'
     and status <> 'void'
     and coalesce(is_soft_deleted, false) = false;

  select coalesce(bool_or(active), false) into v_sweep from cron.job where jobname = 'invoice-resend-sweep';
  select value into v_paused from public.app_config where key = 'invoice_auto_send_paused';
  select count(*) into v_recent from public.invoice_delivery_log
   where sent_at > now() - interval '1 hour' and error is null and resend_id is not null;
  select count(*) into v_runs from cron.job_run_details d join cron.job j on j.jobid = d.jobid
   where j.jobname = 'invoice-resend-sweep' and d.start_time > now() - interval '1 hour';

  -- Stalled = invoices waiting 3h+ AND sending is not moving: the sweep is off, the pause is on,
  -- or the sweep ran at least twice this hour and still nothing went out. Right after the sweep is switched on (fewer than two runs,
  -- backlog draining) this stays quiet.
  if v_stuck > 0 and (not v_sweep
                      or coalesce(v_paused, 'true') <> 'false'
                      or (v_recent = 0 and v_runs >= 2)) then
    insert into public.system_alert (alert_type, alert_domain, severity, notify_roles, triggered_by_action, context_key,
                                     title, description, action_url, promotable)
    values ('invoice_send_stalled', 'billing', 'critical', array['accounting_manager', 'executive_director'],
            'invoice_send_watchdog', v_key,
            'Invoices are not being emailed',
            format('%s invoice(s) have been waiting to email for more than 3 hours (oldest due to send %s Pacific). '
                   'Automatic sending job on: %s. Pause switch (invoice_auto_send_paused): %s. '
                   'Check the delivery queue and the send-invoices function before the payers notice.',
                   v_stuck, to_char(v_oldest at time zone 'America/Los_Angeles', 'Mon DD HH12:MI AM'),
                   case when v_sweep then 'yes' else 'NO' end, coalesce(v_paused, 'missing')),
            '/billing-activity', false)
    on conflict (context_key) where resolved_at is null do nothing;
  elsif v_stuck = 0 then
    update public.system_alert set resolved_at = now()
     where context_key = v_key and resolved_at is null;
  end if;
  return v_stuck;
end $$;

revoke all on function public.invoice_send_watchdog() from public, anon, authenticated;

do $$
begin
  if exists (select 1 from cron.job where jobname = 'invoice-send-watchdog') then
    perform cron.unschedule('invoice-send-watchdog');
  end if;
  perform cron.schedule('invoice-send-watchdog', '37 * * * *', 'select public.invoice_send_watchdog();');

  -- 4. Switch the sweep back on.
  if not exists (select 1 from cron.job where jobname = 'invoice-resend-sweep') then
    raise exception 'invoice-resend-sweep cron job not found; nothing was switched on';
  end if;
  perform cron.alter_job((select jobid from cron.job where jobname = 'invoice-resend-sweep'), active := true);
end
$$;
