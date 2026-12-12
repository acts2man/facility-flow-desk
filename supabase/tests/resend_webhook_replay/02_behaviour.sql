-- Behaviour of public.resend_webhook_seen with real roles. Prints PASS / FAIL lines.
create or replace function pg_temp.expect_denied(p_role text, p_sql text, p_label text) returns void language plpgsql as $$
begin
  execute format('set local role %I', p_role);
  begin
    execute p_sql;
    reset role; raise notice 'FAIL: % was allowed', p_label; return;
  exception when insufficient_privilege then reset role; raise notice 'PASS: % denied', p_label; return;
  end;
end $$;

do $$
declare n int; rls boolean; pol int;
begin
  select relrowsecurity into rls from pg_class where oid = 'public.resend_webhook_seen'::regclass;
  raise notice '%: row security is on', case when rls then 'PASS' else 'FAIL' end;
  select count(*) into pol from pg_policies where schemaname='public' and tablename='resend_webhook_seen';
  raise notice '%: no policy exists (service_role bypasses; nobody else is let in)', case when pol=0 then 'PASS' else 'FAIL' end;

  -- no privilege for anon / authenticated / PUBLIC, on any of the table privileges
  select count(*) into n from information_schema.role_table_grants
   where table_schema='public' and table_name='resend_webhook_seen' and grantee in ('anon','authenticated','PUBLIC');
  raise notice '%: anon / authenticated / PUBLIC hold no privilege (% grants)', case when n=0 then 'PASS' else 'FAIL' end, n;

  perform pg_temp.expect_denied('anon', 'select * from public.resend_webhook_seen', 'anon select');
  perform pg_temp.expect_denied('anon', $q$insert into public.resend_webhook_seen(svix_id) values ('x')$q$, 'anon insert');
  perform pg_temp.expect_denied('authenticated', 'select * from public.resend_webhook_seen', 'authenticated select');
  perform pg_temp.expect_denied('authenticated', $q$insert into public.resend_webhook_seen(svix_id) values ('x')$q$, 'authenticated insert');
  perform pg_temp.expect_denied('authenticated', 'delete from public.resend_webhook_seen', 'authenticated delete');
  perform pg_temp.expect_denied('authenticated', 'truncate public.resend_webhook_seen', 'authenticated truncate');
  perform pg_temp.expect_denied('service_role', 'truncate public.resend_webhook_seen', 'service_role truncate (not needed, not granted)');

  -- service_role: claim, duplicate claim, release, prune query
  set local role service_role;
  insert into public.resend_webhook_seen(svix_id, event_type) values ('msg_1','email.bounced');
  begin
    insert into public.resend_webhook_seen(svix_id, event_type) values ('msg_1','email.bounced');
    raise notice 'FAIL: duplicate svix_id was accepted';
  exception when unique_violation then raise notice 'PASS: a second claim of the same svix_id is a unique violation (23505)'; end;
  delete from public.resend_webhook_seen where svix_id = 'msg_1';
  select count(*) into n from public.resend_webhook_seen where svix_id='msg_1';
  raise notice '%: a released claim can be claimed again', case when n=0 then 'PASS' else 'FAIL' end;
  insert into public.resend_webhook_seen(svix_id, first_seen_at) values ('old', now() - interval '3 days'), ('new', now());
  delete from public.resend_webhook_seen where first_seen_at < now() - interval '48 hours';
  select count(*) into n from public.resend_webhook_seen;
  raise notice '%: pruning removes only rows older than 48 hours (% left)', case when n=1 then 'PASS' else 'FAIL' end, n;
  -- finish and take-over (the stale-claim path): one conditional UPDATE, only one of two racers can win
  insert into public.resend_webhook_seen(svix_id, first_seen_at) values ('stale', now() - interval '10 minutes');
  update public.resend_webhook_seen set first_seen_at = now() where svix_id = 'stale' and completed_at is null
     and first_seen_at < now() - interval '3 minutes';
  get diagnostics n = row_count;
  raise notice '%: an unfinished old claim can be taken over', case when n=1 then 'PASS' else 'FAIL' end;
  update public.resend_webhook_seen set first_seen_at = now() where svix_id = 'stale' and completed_at is null
     and first_seen_at < now() - interval '3 minutes';
  get diagnostics n = row_count;
  raise notice '%: a second racer cannot take it over again', case when n=0 then 'PASS' else 'FAIL' end;
  update public.resend_webhook_seen set completed_at = now() where svix_id = 'stale';
  select count(*) into n from public.resend_webhook_seen where svix_id='stale' and completed_at is not null;
  raise notice '%: finishing stamps completed_at', case when n=1 then 'PASS' else 'FAIL' end;
  reset role;
end $$;
