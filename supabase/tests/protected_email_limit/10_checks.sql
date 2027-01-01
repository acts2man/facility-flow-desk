-- Who may touch it
do $$
declare r text; t text;
begin
  foreach r in array array['anon', 'authenticated', 'service_role'] loop
    foreach t in array array['protected_email_limit', 'protected_email_send'] loop
      perform t.ok(r || ' has no direct access to ' || t, not has_table_privilege(r, 'public.' || t, 'select,insert,update,delete,truncate'));
    end loop;
    perform t.ok(r || ' cannot run the alert step', not has_function_privilege(r, 'public.protected_email_limit_alerts(integer)', 'execute'));
  end loop;
  foreach r in array array['anon', 'authenticated'] loop
    perform t.ok(r || ' cannot start a send', not has_function_privilege(r, 'public.protected_email_begin(text,text,integer)', 'execute'));
    perform t.ok(r || ' cannot finish a send', not has_function_privilege(r, 'public.protected_email_finish(text,text,integer,text,integer)', 'execute'));
  end loop;
  perform t.ok('row security is on for both tables', (select bool_and(relrowsecurity) from pg_class where oid in ('public.protected_email_limit'::regclass, 'public.protected_email_send'::regclass)));
  perform t.ok('the free plan is the starting limit', (select (daily_limit, monthly_limit, warn_percent) = (100, 1000, 80) from public.protected_email_limit));
end $$;

-- One send, one key (called the way the edge functions do)
set role service_role;
create temp table s as select 1 as n, public.protected_email_begin('key-one-0001', 'mc-referral-send', 3) as r;
insert into s select 2, public.protected_email_begin('key-one-0001', 'mc-referral-send', 3);
select public.protected_email_finish('key-one-0001', 'mc-referral-send', 3, 'track-1', 200);
insert into s select 3, public.protected_email_begin('key-one-0001', 'mc-referral-send', 3);
insert into s select 4, public.protected_email_begin('key-two-0002', 'mc-referral-send', 1);
select public.protected_email_finish('key-two-0002', 'mc-referral-send', 1, null, 422);
insert into s select 5, public.protected_email_begin('key-two-0002', 'mc-referral-send', 1);
select public.protected_email_finish('key-two-0002', 'mc-referral-send', 1, null, 422);
select public.protected_email_finish('key-one-0001', 'mc-referral-send', 3, null, 422);
select public.protected_email_finish('crm-send-messages:track-3', 'crm-send-messages', 2, 'track-3', 200);
reset role;
select t.ok('a new key may be sent', (select r->>'state' from s where n = 1) = 'new');
select t.ok('the same key while the first try has no answer: unconfirmed', (select r->>'state' from s where n = 2) = 'unconfirmed');
select t.ok('the same key once sent: the first id comes back', (select r from s where n = 3) = '{"state": "sent", "tracking_id": "track-1"}');
select t.ok('a refused email frees its key', (select r->>'state' from s where n = 5) = 'new');
select t.ok('a late refusal never erases a sent email', (select status from public.protected_email_send where send_key = 'key-one-0001') = 'sent');
select t.ok('a send without a key is counted once', (select count(*) from public.protected_email_send where tracking_id = 'track-3') = 1);
select t.ok('5 people so far, no alert', (select sum(recipients) from public.protected_email_send) = 5 and not exists (select 1 from public.system_alert));

-- The advance warning at 80 of 100
select public.protected_email_finish('bulk-0001', 'crm-send-messages', 74, 'b1', 200);
select t.ok('79 of 100: still quiet', not exists (select 1 from public.system_alert));
select public.protected_email_finish('bulk-0002', 'crm-send-messages', 1, 'b2', 200);
select t.ok('80 of 100: one warning, for the day, before the limit', (select array_agg(severity || '|' || context_key) from public.system_alert)
  = array['warning|protected_email_limit:day:' || to_char(now() at time zone 'utc', 'YYYY-MM-DD') || ':near']);
select t.ok('the warning says how many are used', (select description like 'The CRM has sent 80 of 100 protected emails today.%' from public.system_alert), (select description from public.system_alert));
select t.ok('it is addressed to the executives', (select assigned_role = 'executive_director' and notify_roles = array['executive_director', 'app_manager'] from public.system_alert));
select t.ok('a phone notice goes to the active executives only', (select array_agg(lower(up.email) order by lower(up.email)) from public.task_push_queue q join public.user_profile up on up.id = q.user_id)
  = array['exec@example.com', 'manager@example.com'], (select string_agg(body, ' / ') from public.task_push_queue));
select public.protected_email_finish('bulk-0003', 'crm-send-messages', 1, 'b3', 200);
select t.ok('more sends do not repeat it', (select count(*) from public.system_alert) = 1);
update public.system_alert set resolved_at = now();
select public.protected_email_finish('bulk-0004', 'crm-send-messages', 1, 'b4', 200);
select t.ok('a warning somebody cleared stays cleared', (select count(*) from public.system_alert where resolved_at is null) = 0);

-- Full
update public.system_alert set resolved_at = null;
select public.protected_email_finish('bulk-0005', 'crm-send-messages', 18, 'b5', 200);
select t.ok('100 of 100: a critical alert replaces the warning', (select array_agg(severity) from public.system_alert where resolved_at is null) = array['critical']);
select public.protected_email_finish('bulk-0006', 'crm-send-messages', 1, null, 429);
select t.ok('a refusal after that adds nothing', (select count(*) from public.system_alert) = 2);

-- Paubox itself says the month is used up, whatever our own count says
select public.protected_email_finish('bulk-0007', 'crm-send-messages', 1, null, 402);
select t.ok('402 raises the month alert at once', (select count(*) from public.system_alert where context_key like 'protected_email_limit:month:%:full') = 1);
select t.ok('a refused email is not counted', not exists (select 1 from public.protected_email_send where send_key in ('bulk-0006', 'bulk-0007')));

-- The month, by our own count
delete from public.system_alert; update public.protected_email_limit set daily_limit = 10000, monthly_limit = 120;
select public.protected_email_finish('bulk-0008', 'crm-send-messages', 1, 'b8', 200);
select t.ok('101 of 120 in the month: a month warning', (select array_agg(split_part(context_key, ':', 2) || split_part(context_key, ':', 4)) from public.system_alert) = array['monthnear'],
  (select string_agg(context_key, ',') from public.system_alert));

-- A new day or month closes the old alert
update public.system_alert set context_key = 'protected_email_limit:month:2020-01-01:near';
insert into public.system_alert (alert_type, context_key) values ('protected_email_limit', 'protected_email_limit:day:2020-01-01:full'), ('something_else', 'protected_email_limit:day:2020-01-01:other');
update public.protected_email_limit set monthly_limit = 1000;
select public.protected_email_finish('bulk-0009', 'crm-send-messages', 1, 'b9', 200);
select t.ok('alerts about an earlier day or month close', not exists (select 1 from public.system_alert where alert_type = 'protected_email_limit' and resolved_at is null));
select t.ok('other alerts are left alone', (select resolved_at is null from public.system_alert where alert_type = 'something_else'));

-- Yesterday's emails do not count today
update public.protected_email_send set created_at = now() - interval '40 days';
update public.protected_email_limit set daily_limit = 100;
select public.protected_email_finish('bulk-0010', 'crm-send-messages', 1, 'b10', 200);
select t.ok('old emails are not counted', not exists (select 1 from public.system_alert where alert_type = 'protected_email_limit' and resolved_at is null));

-- A fault while warning never undoes the record of an email that went out
alter table public.system_alert rename to system_alert_gone;
select public.protected_email_finish('bulk-0011', 'crm-send-messages', 99, 'b11', 200);
select t.ok('the send is kept when the alert step fails', (select status from public.protected_email_send where send_key = 'bulk-0011') = 'sent');
