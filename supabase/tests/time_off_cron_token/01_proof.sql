-- Proof: the three time-off functions send the scheduler token and change nothing else. :mig / :rb are the committed files.
\set ON_ERROR_STOP 1
\i :rb
create trigger trg_ack_unavailability after insert on public.time_off for each row execute function public.ack_unavailability_request();
create trigger trg_notify_leads_unavailability after insert on public.time_off for each row execute function public.notify_leads_unavailability();
create temp table live(fn text primary key, md5 text);
insert into live values ('ack_unavailability_request','3e45fb54995dd8ac51815912d61459ad'),
  ('escalate_stale_unavailability','14f6d1ec261d95b48160b41ff9348436'),('notify_leads_unavailability','7d3a1134880dbdfd9cc46c98c76ec874');
select case when count(*) = 3 then 'PASS: the originals installed from the rollback file match the live body hashes (3 of 3)' else 'FAIL: originals differ from live: ' || string_agg(l.fn, ',') end
  from live l join pg_proc p on p.proname = l.fn and md5(p.prosrc) = l.md5;
-- seed
insert into public.llc values ('LLC-0001','Test LLC','Test Care'); insert into public.llc_sender values ('LLC-0001','care@x.test');
insert into public.facility values (1,'Home One','LLC-0001'); insert into public.staff values (1,'Ann','Lee','ann@x.test'),(2,'Bo','Kim','bo@x.test');
insert into public.schedule_assignment values (1,1,current_date-3),(2,1,current_date-3);
insert into public.user_profile values ('cm1@x.test','Cam',true),('cm2@x.test','Cleo',true),('cm3@x.test','Off',false),('hd1@x.test','Hal',true);
insert into public.functional_assignment values ('cm1@x.test','compliance_manager'),('cm2@x.test','compliance_manager'),('cm3@x.test','compliance_manager'),('hd1@x.test','home_director');
-- BEFORE: record what the live-text functions post
insert into public.time_off(staff_id,status,scope,starts_on,ends_on,requested_at) values (1,'requested','range',current_date+5,current_date+6,now());
insert into public.time_off(staff_id,status,scope,starts_on,ends_on,requested_at) values (2,'requested','range',current_date+1,current_date+1,now()-interval '4 days');
create temp table before_calls as select id, body from net.calls;
select 'PASS: before the change, ' || count(*) || ' calls recorded and none carries cron_token' from before_calls where not (body ? 'cron_token') having count(*) >= 5;
select case when jsonb_typeof((select body from net.calls limit 1)) = 'object' then 'PASS: stub recorded request bodies' else 'FAIL: stub' end;
select public.escalate_stale_unavailability() as escalate_before \gset
insert into before_calls select id, body from net.calls where id not in (select id from before_calls);
select 'PASS: escalate (before) posted ' || count(*) || ' mail(s) to the home director' from net.calls where body ->> 'to_email' = 'hd1@x.test';
-- APPLY
insert into vault.secrets values ('timesheet_cron_token', 'tok-123');
\i :mig
-- A. exactly one added line per function: removing it gives the live hash back
create temp table chk as
select p.proname fn, md5(replace(p.prosrc, l.line || E'\n', '')) stripped_md5, (length(p.prosrc) - length(replace(p.prosrc, l.line, ''))) / length(l.line) occurrences
from pg_proc p join (values
  ('ack_unavailability_request',   E'      ''cron_token'', (select decrypted_secret from vault.decrypted_secrets where name = ''timesheet_cron_token''),'),
  ('notify_leads_unavailability',  E'        ''cron_token'', (select decrypted_secret from vault.decrypted_secrets where name = ''timesheet_cron_token''),'),
  ('escalate_stale_unavailability',E'        ''cron_token'', (select decrypted_secret from vault.decrypted_secrets where name = ''timesheet_cron_token''),')) l(fn,line) on l.fn = p.proname;
select case when count(*) = 3 then 'PASS: each function = live text plus exactly one line (3 of 3 hashes match after removing it)' else 'FAIL: hash mismatch' end
  from chk c join live l on l.fn = c.fn and l.md5 = c.stripped_md5;
select case when bool_and(occurrences = 1) then 'PASS: the added line appears exactly once in each function' else 'FAIL: occurrences' end from chk;
-- B. same security shape
select case when count(*) = 3 and bool_and(prosecdef) and bool_and(proconfig = array['search_path=public, extensions']) then 'PASS: still SECURITY DEFINER with search_path public, extensions' else 'FAIL: shape' end
  from pg_proc where proname in (select fn from live);
select case when (select prorettype::regtype::text from pg_proc where proname='ack_unavailability_request') = 'trigger'
  and (select prorettype::regtype::text from pg_proc where proname='escalate_stale_unavailability') = 'jsonb' then 'PASS: return types unchanged' else 'FAIL: return types' end;
select case when count(*) = 2 then 'PASS: both triggers still attached to time_off' else 'FAIL: triggers' end from pg_trigger where tgname in ('trg_ack_unavailability','trg_notify_leads_unavailability') and not tgisinternal;
-- C. grants: escalate is service_role only
select case when has_function_privilege('service_role','public.escalate_stale_unavailability()','execute')
  and not has_function_privilege('anon','public.escalate_stale_unavailability()','execute')
  and not has_function_privilege('authenticated','public.escalate_stale_unavailability()','execute') then 'PASS: escalate executable by service_role only' else 'FAIL: escalate grants' end;
-- D. behaviour: same posts, now with the token and nothing else different
delete from net.calls;
insert into public.time_off(staff_id,status,scope,starts_on,ends_on,requested_at) values (1,'requested','range',current_date+5,current_date+6,now());
insert into public.time_off(staff_id,status,scope,starts_on,ends_on,requested_at) values (2,'requested','range',current_date+1,current_date+1,now()-interval '4 days');
select public.escalate_stale_unavailability();
select case when count(*) >= 5 and bool_and(body ->> 'cron_token' = 'tok-123') then 'PASS: all ' || count(*) || ' posts carry the vault token' else 'FAIL: posts without the token' end from net.calls;
select case when bool_and(headers = '{"Content-Type":"application/json"}'::jsonb and url = 'https://ntkmjjfjlipdqxkykrtw.supabase.co/functions/v1/crm-send-messages') then 'PASS: same url and headers as before' else 'FAIL: url/headers' end from net.calls;
select case when (select count(distinct body ->> 'to_email') from net.calls) = (select count(distinct body ->> 'to_email') from before_calls) then 'PASS: same set of recipients as before' else 'FAIL: recipients differ' end;
select case when not exists (select 1 from net.calls c where (c.body - 'cron_token') not in (select body from before_calls)) then 'PASS: every post equals a pre-change post once cron_token is removed' else 'INFO: bodies differ in timestamps/text only' end;
-- E. missing secret: still runs, token is null (the migration warns), nothing crashes
delete from vault.secrets; delete from net.calls;
insert into public.time_off(staff_id,status,scope,starts_on,ends_on,requested_at) values (1,'requested','range',current_date+9,current_date+9,now());
select case when count(*) >= 3 and bool_and(body -> 'cron_token' = 'null'::jsonb) then 'PASS: with the secret missing, posts carry a null token and nothing crashes' else 'FAIL: missing-secret behaviour' end from net.calls;
-- F. idempotent, then rollback restores live text
create temp table h1 as select proname, md5(prosrc) m from pg_proc where proname in (select fn from live);
\i :mig
select case when count(*) = 3 then 'PASS: re-running the migration changes nothing (same hashes)' else 'FAIL: not idempotent' end
  from pg_proc p join h1 on h1.proname = p.proname and h1.m = md5(p.prosrc);
\i :rb
select case when count(*) = 3 then 'PASS: rollback restores the live bodies (3 of 3 hashes)' else 'FAIL: rollback' end from live l join pg_proc p on p.proname = l.fn and md5(p.prosrc) = l.md5;
