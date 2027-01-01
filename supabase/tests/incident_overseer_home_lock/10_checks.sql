\set ON_ERROR_STOP off
create temp table res (label text, ok boolean);
create function pg_temp.as_user(u text, r text) returns void language plpgsql as $$ begin perform set_config('request.jwt.claim.sub', u, false); execute format('set role %I', r); end $$;
create function pg_temp.seen(u text, r text) returns text language plpgsql as $$ declare s text; begin
  perform pg_temp.as_user(u, r); select coalesce(string_agg(description, '|' order by description), '') into s from public.incident_report; reset role; return s; end $$;
create function pg_temp.try(u text, r text, stmt text) returns text language plpgsql as $$ declare n int; begin
  perform pg_temp.as_user(u, r); execute stmt; get diagnostics n = row_count; reset role; return 'rows=' || n;
  exception when others then reset role; return 'error ' || sqlstate; end $$;
\set o1 '''00000000-0000-0000-0000-000000000001'''
\set o2 '''00000000-0000-0000-0000-000000000002'''
create function pg_temp.chk(label text, got text, want text) returns text language sql as $$ select case when got = want then 'PASS ' || label else 'FAIL ' || label || ' (got ' || got || ', wanted ' || want || ')' end $$;
select pg_temp.chk('overseer 1 reads own home A and covered home B (past resident included), not home C, not no-home / unknown', pg_temp.seen(:o1,'authenticated'), 'home A|home B past resident');
select pg_temp.chk('overseer 2 reads only home C', pg_temp.seen(:o2,'authenticated'), 'home C');
select pg_temp.chk('executive reads everything', pg_temp.seen('00000000-0000-0000-0000-000000000003','authenticated'), 'home A|home B past resident|home C|no home|unknown care_home id');
select pg_temp.chk('office manager reads everything', pg_temp.seen('00000000-0000-0000-0000-000000000004','authenticated'), 'home A|home B past resident|home C|no home|unknown care_home id');
select pg_temp.chk('home director reads everything', pg_temp.seen('00000000-0000-0000-0000-000000000005','authenticated'), 'home A|home B past resident|home C|no home|unknown care_home id');
select pg_temp.chk('caregiver (no read right today) reads nothing', pg_temp.seen('00000000-0000-0000-0000-000000000006','authenticated'), '');
select pg_temp.chk('service_role reads everything', pg_temp.seen('', 'service_role'), 'home A|home B past resident|home C|no home|unknown care_home id');
select pg_temp.chk('overseer 1 files a report at covered home B', pg_temp.try(:o1,'authenticated',$$insert into public.incident_report (care_home_id, description) values ('b0000000-0000-0000-0000-00000000000b','new B')$$), 'rows=1');
select pg_temp.chk('overseer 1 cannot file at home C (another home)', pg_temp.try(:o1,'authenticated',$$insert into public.incident_report (care_home_id, description) values ('c0000000-0000-0000-0000-00000000000c','bad C')$$), 'error 42501');
select pg_temp.chk('overseer 1 cannot file with no home', pg_temp.try(:o1,'authenticated',$$insert into public.incident_report (description) values ('bad none')$$), 'error 42501');
select pg_temp.chk('overseer 1 updates a report at her home', pg_temp.try(:o1,'authenticated',$$update public.incident_report set incident_type='fall' where description='home A'$$), 'rows=1');
select pg_temp.chk('overseer 1 update of another home matches nothing', pg_temp.try(:o1,'authenticated',$$update public.incident_report set incident_type='x' where description='home C'$$), 'rows=0');
select pg_temp.chk('overseer 1 cannot move her report to another home', pg_temp.try(:o1,'authenticated',$$update public.incident_report set care_home_id='c0000000-0000-0000-0000-00000000000c' where description='home A'$$), 'error 42501');
select pg_temp.chk('overseer 1 delete of another home matches nothing', pg_temp.try(:o1,'authenticated',$$delete from public.incident_report where description='home C'$$), 'rows=0');
select pg_temp.chk('office manager files at any home, and with no home (unchanged)', pg_temp.try('00000000-0000-0000-0000-000000000004','authenticated',$$insert into public.incident_report (description) values ('office none')$$), 'rows=1');
select pg_temp.chk('executive updates any home (unchanged)', pg_temp.try('00000000-0000-0000-0000-000000000003','authenticated',$$update public.incident_report set incident_type='y' where description='home C'$$), 'rows=1');
select pg_temp.chk('anon has no execute on the helper', (select has_function_privilege('anon','public.overseer_incident_home_ok(text)','execute')::text), 'false');
select pg_temp.chk('helper is security definer with pg_temp last', (select (prosecdef and proconfig::text like '%pg_temp%')::text from pg_proc where proname='overseer_incident_home_ok'), 'true');
