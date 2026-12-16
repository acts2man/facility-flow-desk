-- Rolled-back proof for 20261215175000_invoice_auto_send_kill_switch.sql.
-- ONE call = one transaction: snapshot -> migration text (inserted at the marker) -> tests -> unconditional RAISE.
-- Nothing persists. apply_migration is never used.
create temp table _before as
  select (select count(*) from invoice_delivery_log) logs, (select count(*) from system_alert) alerts,
         (select value from app_config where key = 'email_sandbox') sandbox,
         (select count(*) from app_config where key = 'invoice_auto_send_paused') switch_rows;

-- @@MIGRATION@@

do $proof$
declare
  inv uuid; invn text; o text := E'\n'; pass int := 0; fail int := 0; ok boolean;
  v_val text; v_alerts int; v_logs int; b record; v_sev text; v_txt text; v_err text; v_roll boolean;
begin
  select id, number into inv, invn from accounting_invoice order by id limit 1;
  select * into b from _before;
  o := o || format('before: switch rows=%s, delivery log rows=%s, alerts=%s, email_sandbox=%s', b.switch_rows, b.logs, b.alerts, b.sandbox) || E'\n';
  o := o || format('seed after migration: invoice_auto_send_paused=%s', (select value from app_config where key = 'invoice_auto_send_paused')) || E'\n';
  ok := (select value from app_config where key = 'invoice_auto_send_paused') = 'false';
  if ok then pass := pass + 1; else fail := fail + 1; end if; o := o || '  ' || case when ok then 'PASS' else 'FAIL' end || ' switch is seeded false' || E'\n';

  -- T1: a single accepted automatic send does nothing
  begin
    insert into invoice_delivery_log (invoice_id, invoice_number, resend_id, sandbox, forced_real, caller_source, kind, sent_at) values (inv, invn, 're_t1a', false, false, 'sweep', 'invoice', now());
    select value into v_val from app_config where key = 'invoice_auto_send_paused';
    select count(*) into v_alerts from system_alert where alert_type = 'invoice_auto_send_paused' and resolved_at is null;
    ok := v_val = 'false' and v_alerts = 0;
    if ok then pass := pass + 1; else fail := fail + 1; end if;
    o := o || format('  %s  T1 one accepted sweep send: switch=%s alerts=%s (expected false, 0)', case when ok then 'PASS' else 'FAIL' end, v_val, v_alerts) || E'\n';
    raise exception 'SUB_ROLLBACK';
  exception when others then if sqlerrm <> 'SUB_ROLLBACK' then o := o || '  ERROR T1: ' || sqlerrm || E'\n'; fail := fail + 1; end if; end;

  -- T2: the same invoice accepted twice by automation within 24h -> paused + ONE alert; a third send does not add a second alert
  begin
    insert into invoice_delivery_log (invoice_id, invoice_number, resend_id, sandbox, forced_real, caller_source, kind, sent_at) values (inv, invn, 're_t2a', false, false, 'sweep', 'invoice', now() - interval '1 hour');
    select value into v_val from app_config where key = 'invoice_auto_send_paused';
    o := o || format('  after the 1st send: switch=%s', v_val) || E'\n';
    insert into invoice_delivery_log (invoice_id, invoice_number, resend_id, sandbox, forced_real, caller_source, kind, sent_at) values (inv, invn, 're_t2b', false, false, 'system_cron', 'invoice', now());
    select value into v_val from app_config where key = 'invoice_auto_send_paused';
    select count(*), max(severity), max(description) into v_alerts, v_sev, v_txt from system_alert where alert_type = 'invoice_auto_send_paused' and resolved_at is null;
    o := o || format('  after the 2nd send (sweep then system_cron, 1 hour apart): switch=%s, open alerts=%s, severity=%s', v_val, v_alerts, v_sev) || E'\n          text: ' || coalesce(v_txt, '(none)') || E'\n';
    ok := v_val = 'true' and v_alerts = 1;
    if ok then pass := pass + 1; else fail := fail + 1; end if; o := o || '  ' || case when ok then 'PASS' else 'FAIL' end || ' T2 two accepted automatic sends within 24h pause the switch and raise ONE alert' || E'\n';
    insert into invoice_delivery_log (invoice_id, invoice_number, resend_id, sandbox, forced_real, caller_source, kind, sent_at) values (inv, invn, 're_t2c', false, false, 'sweep', 'invoice', now());
    select count(*) into v_alerts from system_alert where alert_type = 'invoice_auto_send_paused' and resolved_at is null;
    ok := v_alerts = 1;
    if ok then pass := pass + 1; else fail := fail + 1; end if; o := o || format('  %s  T2b a third send does not raise a second alert (open alerts=%s)', case when ok then 'PASS' else 'FAIL' end, v_alerts) || E'\n';
    -- re-applying the seed never turns the switch back off
    insert into app_config (key, value) values ('invoice_auto_send_paused', 'false') on conflict (key) do nothing;
    select value into v_val from app_config where key = 'invoice_auto_send_paused';
    ok := v_val = 'true';
    if ok then pass := pass + 1; else fail := fail + 1; end if; o := o || format('  %s  T2c re-running the seed leaves the switch paused (value=%s)', case when ok then 'PASS' else 'FAIL' end, v_val) || E'\n';
    raise exception 'SUB_ROLLBACK';
  exception when others then if sqlerrm <> 'SUB_ROLLBACK' then o := o || '  ERROR T2: ' || sqlerrm || E'\n'; fail := fail + 1; end if; end;

  -- T3..T7: things that must NOT pause
  begin
    insert into invoice_delivery_log (invoice_id, invoice_number, resend_id, sandbox, caller_source, kind, sent_at) values
      (inv, invn, 're_t3a', false, 'user', 'invoice', now() - interval '1 hour'), (inv, invn, 're_t3b', false, 'user', 'invoice', now());
    select value into v_val from app_config where key = 'invoice_auto_send_paused';
    ok := v_val = 'false'; if ok then pass := pass + 1; else fail := fail + 1; end if;
    o := o || format('  %s  T3 two sends by a PERSON (caller_source user): switch=%s (expected false)', case when ok then 'PASS' else 'FAIL' end, v_val) || E'\n';
    raise exception 'SUB_ROLLBACK';
  exception when others then if sqlerrm <> 'SUB_ROLLBACK' then o := o || '  ERROR T3: ' || sqlerrm || E'\n'; fail := fail + 1; end if; end;
  begin
    insert into invoice_delivery_log (invoice_id, invoice_number, resend_id, sandbox, caller_source, kind, sent_at) values
      (inv, invn, 're_t4a', false, 'sweep', 'invoice', now() - interval '1 hour'), (inv, invn, 're_t4b', false, 'system_cron', 'reminder', now());
    select value into v_val from app_config where key = 'invoice_auto_send_paused';
    ok := v_val = 'false'; if ok then pass := pass + 1; else fail := fail + 1; end if;
    o := o || format('  %s  T4 an invoice send then a reminder (different kinds): switch=%s (expected false)', case when ok then 'PASS' else 'FAIL' end, v_val) || E'\n';
    raise exception 'SUB_ROLLBACK';
  exception when others then if sqlerrm <> 'SUB_ROLLBACK' then o := o || '  ERROR T4: ' || sqlerrm || E'\n'; fail := fail + 1; end if; end;
  begin
    insert into invoice_delivery_log (invoice_id, invoice_number, resend_id, sandbox, caller_source, kind, sent_at) values
      (inv, invn, 're_t5a', true, 'sweep', 'invoice', now() - interval '1 hour'), (inv, invn, 're_t5b', true, 'sweep', 'invoice', now());
    insert into invoice_delivery_log (invoice_id, invoice_number, resend_id, sandbox, caller_source, kind, error, sent_at) values
      (inv, invn, null, false, 'sweep', 'invoice', 'Too many requests', now() - interval '2 hours'), (inv, invn, null, false, 'sweep', 'invoice', 'outcome unknown: x', now());
    select value into v_val from app_config where key = 'invoice_auto_send_paused';
    ok := v_val = 'false'; if ok then pass := pass + 1; else fail := fail + 1; end if;
    o := o || format('  %s  T5 two SANDBOX sends, two FAILED / unknown sends: switch=%s (expected false)', case when ok then 'PASS' else 'FAIL' end, v_val) || E'\n';
    raise exception 'SUB_ROLLBACK';
  exception when others then if sqlerrm <> 'SUB_ROLLBACK' then o := o || '  ERROR T5: ' || sqlerrm || E'\n'; fail := fail + 1; end if; end;
  begin
    insert into invoice_delivery_log (invoice_id, invoice_number, resend_id, sandbox, caller_source, kind, sent_at) values
      (inv, invn, 're_t6a', false, 'sweep', 'invoice', now() - interval '25 hours'), (inv, invn, 're_t6b', false, 'sweep', 'invoice', now());
    select value into v_val from app_config where key = 'invoice_auto_send_paused';
    ok := v_val = 'false'; if ok then pass := pass + 1; else fail := fail + 1; end if;
    o := o || format('  %s  T6 two automatic sends 25 hours apart: switch=%s (expected false)', case when ok then 'PASS' else 'FAIL' end, v_val) || E'\n';
    raise exception 'SUB_ROLLBACK';
  exception when others then if sqlerrm <> 'SUB_ROLLBACK' then o := o || '  ERROR T6: ' || sqlerrm || E'\n'; fail := fail + 1; end if; end;

  -- T7: two DIFFERENT invoices are not a repeat
  begin
    insert into invoice_delivery_log (invoice_id, invoice_number, resend_id, sandbox, caller_source, kind, sent_at) values
      (inv, invn, 're_t7a', false, 'sweep', 'invoice', now() - interval '1 hour'),
      ((select id from accounting_invoice where id <> inv order by id limit 1), 'other', 're_t7b', false, 'sweep', 'invoice', now());
    select value into v_val from app_config where key = 'invoice_auto_send_paused';
    ok := v_val = 'false'; if ok then pass := pass + 1; else fail := fail + 1; end if;
    o := o || format('  %s  T7 two different invoices: switch=%s (expected false)', case when ok then 'PASS' else 'FAIL' end, v_val) || E'\n';
    raise exception 'SUB_ROLLBACK';
  exception when others then if sqlerrm <> 'SUB_ROLLBACK' then o := o || '  ERROR T7: ' || sqlerrm || E'\n'; fail := fail + 1; end if; end;

  -- T8: rows from an older function (kind NULL) still count as one group
  begin
    insert into invoice_delivery_log (invoice_id, invoice_number, resend_id, sandbox, caller_source, kind, sent_at) values
      (inv, invn, 're_t8a', false, 'unresolved', null, now() - interval '1 hour'), (inv, invn, 're_t8b', false, 'unresolved', null, now());
    select value into v_val from app_config where key = 'invoice_auto_send_paused';
    ok := v_val = 'true'; if ok then pass := pass + 1; else fail := fail + 1; end if;
    o := o || format('  %s  T8 two automatic sends with kind NULL (an older function): switch=%s (expected true)', case when ok then 'PASS' else 'FAIL' end, v_val) || E'\n';
    raise exception 'SUB_ROLLBACK';
  exception when others then if sqlerrm <> 'SUB_ROLLBACK' then o := o || '  ERROR T8: ' || sqlerrm || E'\n'; fail := fail + 1; end if; end;

  -- T9: the watcher can never fail a log insert, and a failure inside it changes nothing else
  begin
    execute 'create function pg_temp.boom() returns trigger language plpgsql as $b$ begin raise exception ''boom''; end $b$';
    execute 'create trigger z_boom before insert on public.system_alert for each row when (new.alert_type = ''invoice_auto_send_paused'') execute function pg_temp.boom()';
    insert into invoice_delivery_log (invoice_id, invoice_number, resend_id, sandbox, caller_source, kind, sent_at) values (inv, invn, 're_t9a', false, 'sweep', 'invoice', now() - interval '1 hour');
    insert into invoice_delivery_log (invoice_id, invoice_number, resend_id, sandbox, caller_source, kind, sent_at) values (inv, invn, 're_t9b', false, 'sweep', 'invoice', now());
    select value into v_val from app_config where key = 'invoice_auto_send_paused';
    select count(*) into v_logs from invoice_delivery_log where resend_id in ('re_t9a', 're_t9b');
    ok := v_logs = 2 and v_val = 'false';
    if ok then pass := pass + 1; else fail := fail + 1; end if;
    o := o || format('  %s  T9 the alert insert is made to fail: both log rows are still written (%s of 2) and the switch was not half-set (value=%s)', case when ok then 'PASS' else 'FAIL' end, v_logs, v_val) || E'\n';
    raise exception 'SUB_ROLLBACK';
  exception when others then if sqlerrm <> 'SUB_ROLLBACK' then o := o || '  ERROR T9: ' || sqlerrm || E'\n'; fail := fail + 1; end if; end;

  -- T10: the kind column refuses a made-up value
  begin
    insert into invoice_delivery_log (invoice_id, invoice_number, resend_id, kind) values (inv, invn, 're_t10', 'bogus');
    fail := fail + 1; o := o || '  FAIL  T10 kind = bogus was accepted' || E'\n';
  exception when check_violation then pass := pass + 1; o := o || '  PASS  T10 kind = bogus is refused by the check constraint' || E'\n';
            when others then fail := fail + 1; o := o || '  ERROR T10: ' || sqlerrm || E'\n'; end;

  -- T11: no cron job, no invoice, no billing row was touched
  select count(*) into v_logs from invoice_delivery_log;
  select count(*) into v_alerts from system_alert;
  ok := v_logs = b.logs and v_alerts = b.alerts and (select string_agg(jobid::text || ':' || active::text, ',' order by jobid) from cron.job where jobid in (16, 33)) = '16:false,33:false';
  if ok then pass := pass + 1; else fail := fail + 1; end if;
  o := o || format('  %s  T11 after the sub-blocks rolled back: delivery log rows %s (before %s), alerts %s (before %s), cron 16/33 still inactive', case when ok then 'PASS' else 'FAIL' end, v_logs, b.logs, v_alerts, b.alerts) || E'\n';

  o := o || format(E'\nSUMMARY: %s PASS, %s FAIL', pass, fail);
  raise exception 'PROOF-ROLLBACK %', o;
end
$proof$;
