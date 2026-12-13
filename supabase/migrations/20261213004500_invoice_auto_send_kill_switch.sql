-- Invoice auto-send kill switch (BUILD 2).
--
-- WHY. An invoice must never reach a payer twice by an AUTOMATIC send. The edge functions already carry several
-- guards (claim, NOT_PREVIOUSLY_DELIVERED, reminder restore, one reminder per invoice per day), but nothing STOPS the
-- automatic senders if one of them is wrong. This adds a switch that every automatic sender reads first, and a trigger
-- that flips it by itself when the delivery log shows the same invoice accepted twice by automation within 24 hours.
--
-- WHAT THIS DOES (additive; no table is dropped, no existing row is changed):
--   1. app_config key 'invoice_auto_send_paused', seeded 'false' (on conflict do nothing: re-applying never changes it).
--      The blanket sweep in send-invoices and send-collections-reminders read it FIRST and send nothing while it is
--      'true' (or unreadable / missing: they fail closed). A person's explicit send is NOT blocked by it.
--      To resume: set the value back to 'false' and resolve the alert. app_config writes need can_write_app_config().
--   2. invoice_delivery_log.kind (nullable): 'invoice' | 'past_due' | 'reminder'. The edge functions write it; a row
--      from an older function has kind NULL and counts as one group ('unknown').
--   3. Trigger invoice_auto_send_watch (AFTER INSERT on invoice_delivery_log). For a NEW row that is an accepted real
--      send (resend_id present, no error, not sandbox) made by automation (caller_source in sweep / system_cron /
--      unresolved / none, never 'user'): if the same invoice already has another such row of the same kind in the
--      previous 24 hours, set the switch to 'true' and raise ONE open billing alert (context_key
--      'invoice_auto_send_paused'). SECURITY INVOKER (the edge functions write the log as service_role); it takes an
--      advisory lock per invoice so two simultaneous inserts cannot both miss each other; and it NEVER fails the log
--      insert (any error inside it becomes a WARNING), because a lost log row is worse than a late pause.
--
-- NOT CHANGED: any invoice, any cron job (16 and 33 stay as they are), any edge function (they are deployed by hand
-- and only after Leadership says go), email_sandbox, RLS or grants of any existing table.
--
-- VERSION: re-check max(version) in supabase_migrations.schema_migrations right before the merge (CLAUDE.md 0A rule 3).
-- Written against ledger max 20261212191000. If the invoice overlap guard migration (20261213002000) is still
-- unmerged, merge that one first or re-stamp this one.

-- 1. The switch ---------------------------------------------------------------------------------------------------
insert into public.app_config (key, value)
values ('invoice_auto_send_paused', 'false')
on conflict (key) do nothing;

-- 2. Which kind of send a log row is --------------------------------------------------------------------------------
alter table public.invoice_delivery_log add column if not exists kind text;
do $kind$
begin
  if not exists (select 1 from pg_constraint where conname = 'invoice_delivery_log_kind_check'
                  and conrelid = 'public.invoice_delivery_log'::regclass) then
    alter table public.invoice_delivery_log add constraint invoice_delivery_log_kind_check
      check (kind is null or kind in ('invoice', 'past_due', 'reminder'));
  end if;
end $kind$;
comment on column public.invoice_delivery_log.kind is
  'invoice | past_due | reminder. NULL = written by a function older than the kill switch. Used by invoice_auto_send_watch.';

-- 3. The watcher ----------------------------------------------------------------------------------------------------
create or replace function public.invoice_auto_send_watch()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
declare
  v_auto constant text[] := array['sweep', 'system_cron', 'unresolved', 'none'];
  v_count int;
  v_first_id uuid;
  v_key constant text := 'invoice_auto_send_paused';
begin
  begin
    -- Only an accepted, real, automatic send can trip the switch.
    if new.invoice_id is null or new.resend_id is null or new.error is not null
       or coalesce(new.sandbox, false) or new.caller_source is null or not (new.caller_source = any (v_auto)) then
      return new;
    end if;

    -- One writer at a time per invoice, so two simultaneous inserts see each other.
    perform pg_advisory_xact_lock(hashtextextended('invoice_auto_send_watch:' || new.invoice_id::text, 0));

    select count(*) into v_count
      from public.invoice_delivery_log l
     where l.invoice_id = new.invoice_id
       and coalesce(l.kind, 'unknown') = coalesce(new.kind, 'unknown')
       and l.resend_id is not null and l.error is null and not coalesce(l.sandbox, false)
       and l.caller_source = any (v_auto)
       and l.sent_at > new.sent_at - interval '24 hours'
       and l.sent_at <= new.sent_at;

    if v_count >= 2 then
      select l.id into v_first_id
        from public.invoice_delivery_log l
       where l.invoice_id = new.invoice_id and l.id <> new.id
         and coalesce(l.kind, 'unknown') = coalesce(new.kind, 'unknown')
         and l.resend_id is not null and l.error is null and not coalesce(l.sandbox, false)
         and l.caller_source = any (v_auto)
         and l.sent_at > new.sent_at - interval '24 hours' and l.sent_at <= new.sent_at
       order by l.sent_at desc limit 1;

      update public.app_config set value = 'true', updated_at = now() where key = v_key;
      if not found then
        insert into public.app_config (key, value) values (v_key, 'true') on conflict (key) do update set value = 'true', updated_at = now();
      end if;

      insert into public.system_alert (alert_type, alert_domain, severity, notify_roles, triggered_by_action, context_key,
                                       title, description, action_url, source_entity_type, source_entity_id, promotable)
      values ('invoice_auto_send_paused', 'billing', 'critical', array['accounting_manager'], 'invoice_auto_send_watch', v_key,
              'Automatic invoice emails are PAUSED: one invoice was emailed twice',
              format('Invoice %s was accepted by the email service twice by an automatic sender within 24 hours (%s emails, kind %s, log rows %s and %s). '
                     'The switch app_config.invoice_auto_send_paused was set to true, so the sweep and the collections reminders send nothing until a person sets it back to false and resolves this alert. '
                     'Explicit sends by a person are not affected. Check the delivery log for this invoice before resuming.',
                     coalesce(new.invoice_number, new.invoice_id::text), v_count, coalesce(new.kind, 'unknown'),
                     coalesce(v_first_id::text, '?'), new.id::text),
              '/billing-activity', 'accounting_invoice', new.invoice_id::text, false)
      on conflict (context_key) where resolved_at is null do nothing;
    end if;
  exception when others then
    raise warning 'invoice_auto_send_watch failed for log row % (the log row is kept): %', new.id, sqlerrm;
  end;
  return new;
end $$;

create or replace trigger trg_invoice_auto_send_watch
  after insert on public.invoice_delivery_log
  for each row execute function public.invoice_auto_send_watch();

revoke all on function public.invoice_auto_send_watch() from public, anon;

notify pgrst, 'reload schema';
