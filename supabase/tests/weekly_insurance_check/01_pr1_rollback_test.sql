-- Weekly Insurance Check — PR 1 rollback proof (role / screenshot / scope /
-- double-record / spot-check rules). Runs against LIVE inside a transaction
-- that ends in ROLLBACK, so nothing persists. Not part of the CI suite (it
-- uses real seats and real residents; the CI cluster has neither).
--
-- How to run (Supabase MCP execute_sql, or psql as postgres):
--   begin;
--   \i supabase/migrations/20261021032223_weekly_insurance_check.sql
--   \i supabase/tests/weekly_insurance_check/01_pr1_rollback_test.sql
--   rollback;
-- (With execute_sql, paste the migration text and this file between
-- "begin;" and "rollback;" in one call; the last SELECT is the result.)
--
-- Seats used (looked up 2026-10-21): Sophia Castro (primary RSC, recorder,
-- not a spot checker), Nina Johnson (executive_director, the listed spot
-- checker), Desiree Morales (owner of a foreign screenshot), an active
-- home_director login (refused). Residents A–D are the first four in-scope ids by
-- uuid order; OUT is an active resident with no MasterCare profile.
-- Two throwaway coverage_lapse_event rows are inserted (rolled back). T05c
-- writes app_config (rolled back) to prove the spot-check list ignores it.

create temp table zz_r(seq serial, test text, expected text, actual text) on commit drop;
create temp table zz_f(k text primary key, v text) on commit drop;
grant all on zz_r, zz_f to authenticated, anon;
grant usage on sequence zz_r_seq_seq to authenticated, anon;
create function pg_temp.t(p_test text, p_expect text, p_sql text) returns void language plpgsql as $f$
declare v text;
begin
  begin
    execute p_sql into v;
    insert into zz_r(test, expected, actual) values (p_test, p_expect, 'OK ' || coalesce(v, ''));
  exception when others then
    insert into zz_r(test, expected, actual) values (p_test, p_expect, sqlstate || ' ' || sqlerrm);
  end;
end $f$;
create function pg_temp.f(p_k text) returns text language sql as $f$ select v from zz_f where k = p_k $f$;
create function pg_temp.as_user(p_uid text) returns void language sql as $f$ select set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', 'authenticated')::text, true) $f$;
insert into zz_f values
 ('week', public.weekly_insurance_week_start((now() at time zone 'America/Los_Angeles')::date)::text),
 ('OUT', 'e644a142-14b9-4d62-ba47-42cc3a7721d3'),
 ('sophia', '2d118e7e-a3c5-43d1-930e-699a13c570e0'),
 ('nina', '7c46209b-2489-4f63-a2eb-8dacb8e0f1a0'),
 ('desiree', '115f6bc1-ba33-400d-9dc2-c4a0e1c842e0'),
 ('hd', '56e8c703-491b-4d22-98b5-cb982d92dd1a');
insert into zz_f select k, resident_id::text from (
  select resident_id, (array['A','B','C','D'])[row_number() over (order by resident_id)] k
  from public.weekly_insurance_check_scope()) s where k is not null;
insert into zz_f select 'p' || x.r || x.n, pg_temp.f('week') || '/' || pg_temp.f(x.r) || '/' || gen_random_uuid() || '.png'
  from (values ('A','1'),('A','2'),('A','3'),('A','4'),('A','Des'),('A','Missing'),('B','1'),('B','2'),('C','1'),('D','1'),('A','HD'),('A','Bad')) x(r, n);
insert into zz_f select 'pAOldWeek', (pg_temp.f('week')::date - 7)::text || '/' || pg_temp.f('A') || '/' || gen_random_uuid() || '.png';
update zz_f set v = replace(v, '.png', '.gif') where k = 'pABad';
insert into storage.objects (bucket_id, name, owner, owner_id)
select 'insurance-check-proofs', pg_temp.f(k), u::uuid, u
from (values ('pA1', pg_temp.f('sophia')), ('pA2', pg_temp.f('sophia')), ('pA3', pg_temp.f('sophia')),
             ('pADes', pg_temp.f('desiree')), ('pB1', pg_temp.f('sophia')), ('pB2', pg_temp.f('sophia')),
             ('pC1', pg_temp.f('sophia')), ('pD1', pg_temp.f('nina')), ('pAOldWeek', pg_temp.f('sophia'))) x(k, u);
insert into public.coverage_lapse_event (id, resident_id, status, lapse_start_date, reason, created_by)
values ('00000000-0000-4000-8000-00000000000c', pg_temp.f('C'), 'open', '2026-10-01', 'test', 'rollback-test'),
       ('00000000-0000-4000-8000-00000000000b', pg_temp.f('B'), 'open', '2026-10-01', 'test', 'rollback-test');

-- ── home director (not allowed) ──
select pg_temp.as_user(pg_temp.f('hd'));
set local role authenticated;
select pg_temp.t('T01 home_director opens worklist', '42501', 'select count(*)::text from public.get_weekly_insurance_worklist()');
select pg_temp.t('T02 home_director records a check', '42501', format('select public.record_weekly_insurance_check(%L, ''active'', %L)::text', pg_temp.f('A'), pg_temp.f('pA1')));
select pg_temp.t('T03 home_director spot_check_pick_10', '42501', format('select count(*)::text from public.spot_check_pick_10(%L)', pg_temp.f('week')));
select pg_temp.t('T04 home_director uploads a screenshot', '42501 (RLS)', format('insert into storage.objects (bucket_id, name, owner, owner_id) values (''insurance-check-proofs'', %L, %L, %L) returning id::text', pg_temp.f('pAHD'), pg_temp.f('hd'), pg_temp.f('hd')));
select pg_temp.t('T05 home_director reads table directly', 'OK 0 rows', 'select count(*)::text from public.weekly_insurance_check');
select pg_temp.t('T05b home_director reads proof objects', 'OK 0 rows', 'select count(*)::text from storage.objects where bucket_id = ''insurance-check-proofs''');
-- (a) a signed-in user with no listed role puts their own email into the old
--     app_config key (app_config is writable by any signed-in user) and still
--     gets nothing: the list is not read from app_config.
select pg_temp.t('T05c home_director writes app_config spot-check key with own email', 'OK (app_config is open; key is ignored)', 'insert into public.app_config (key, value) values (''weekly_insurance_spot_check_emails'', ''unaphyllis@gmail.com'') on conflict (key) do update set value = excluded.value returning value');
select pg_temp.t('T05d after that: is_weekly_insurance_spot_checker()', 'OK false', 'select public.is_weekly_insurance_spot_checker()::text');
select pg_temp.t('T05e after that: storage SELECT of proofs', 'OK 0 rows', 'select count(*)::text from storage.objects where bucket_id = ''insurance-check-proofs''');
select pg_temp.t('T05f after that: spot_check_pick_10', '42501', format('select count(*)::text from public.spot_check_pick_10(%L)', pg_temp.f('week')));
-- (b) no app write path to the spot-checker list.
select pg_temp.t('T05g home_director INSERT self into spot checkers', '42501', format('insert into public.weekly_insurance_spot_checkers (user_id) values (%L) returning user_id::text', pg_temp.f('hd')));
select pg_temp.t('T05h home_director UPDATE spot checkers', '42501', format('update public.weekly_insurance_spot_checkers set user_id = %L returning user_id::text', pg_temp.f('hd')));
select pg_temp.t('T05i home_director DELETE spot checkers', '42501', 'delete from public.weekly_insurance_spot_checkers returning user_id::text');
select pg_temp.t('T05j home_director SELECT spot checkers', '42501', 'select count(*)::text from public.weekly_insurance_spot_checkers');
reset role;

-- ── anon ──
set local role anon;
select pg_temp.t('T06 anon records a check', '42501', format('select public.record_weekly_insurance_check(%L, ''active'', %L)::text', pg_temp.f('A'), pg_temp.f('pA1')));
select pg_temp.t('T06b anon opens worklist', '42501', 'select count(*)::text from public.get_weekly_insurance_worklist()');
reset role;

-- ── Sophia (RSC, recorder, not a spot checker) ──
select pg_temp.as_user(pg_temp.f('sophia'));
set local role authenticated;
select pg_temp.t('T07 RSC uploads screenshot at valid path', 'OK', format('insert into storage.objects (bucket_id, name, owner, owner_id) values (''insurance-check-proofs'', %L, %L, %L) returning ''inserted''', pg_temp.f('pA4'), pg_temp.f('sophia'), pg_temp.f('sophia')));
select pg_temp.t('T08 RSC uploads at bad path (.gif)', '42501 (RLS)', format('insert into storage.objects (bucket_id, name, owner, owner_id) values (''insurance-check-proofs'', %L, %L, %L) returning ''inserted''', pg_temp.f('pABad'), pg_temp.f('sophia'), pg_temp.f('sophia')));
select pg_temp.t('T09 RSC spot_check_pick_10 (not listed)', '42501', format('select count(*)::text from public.spot_check_pick_10(%L)', pg_temp.f('week')));
select pg_temp.t('T09b RSC INSERT self into spot checkers', '42501', format('insert into public.weekly_insurance_spot_checkers (user_id) values (%L) returning user_id::text', pg_temp.f('sophia')));
select pg_temp.t('T09c RSC UPDATE spot checkers', '42501', format('update public.weekly_insurance_spot_checkers set user_id = %L returning user_id::text', pg_temp.f('sophia')));
select pg_temp.t('T09d RSC DELETE spot checkers', '42501', 'delete from public.weekly_insurance_spot_checkers returning user_id::text');
select pg_temp.t('T10 outcome ''foo''', '22023', format('select public.record_weekly_insurance_check(%L, ''foo'', %L)::text', pg_temp.f('A'), pg_temp.f('pA1')));
select pg_temp.t('T11 missing screenshot (NULL)', '22023 screenshot required', format('select public.record_weekly_insurance_check(%L, ''active'', NULL)::text', pg_temp.f('A')));
select pg_temp.t('T11b missing screenshot (blank)', '22023 screenshot required', format('select public.record_weekly_insurance_check(%L, ''active'', ''  '')::text', pg_temp.f('A')));
select pg_temp.t('T12 path not in storage', '22023 not found', format('select public.record_weekly_insurance_check(%L, ''active'', %L)::text', pg_temp.f('A'), pg_temp.f('pAMissing')));
select pg_temp.t('T13 file uploaded by someone else', '22023 not found', format('select public.record_weekly_insurance_check(%L, ''active'', %L)::text', pg_temp.f('A'), pg_temp.f('pADes')));
select pg_temp.t('T14 path for last week', '22023 path', format('select public.record_weekly_insurance_check(%L, ''active'', %L)::text', pg_temp.f('A'), pg_temp.f('pAOldWeek')));
select pg_temp.t('T15 path of another resident', '22023 path', format('select public.record_weekly_insurance_check(%L, ''active'', %L)::text', pg_temp.f('A'), pg_temp.f('pB1')));
select pg_temp.t('T16 out-of-scope resident', '22023 not on list', format('select public.record_weekly_insurance_check(%L, ''active'', %L)::text', pg_temp.f('OUT'), pg_temp.f('pA1')));
select pg_temp.t('T17 unable_to_verify without note', '22023 note', format('select public.record_weekly_insurance_check(%L, ''unable_to_verify'', %L, ''  '')::text', pg_temp.f('B'), pg_temp.f('pB1')));
select pg_temp.t('T18 lapsed without lapse event', '22023', format('select public.record_weekly_insurance_check(%L, ''lapsed'', %L)::text', pg_temp.f('C'), pg_temp.f('pC1')));
select pg_temp.t('T19 lapsed with another resident''s lapse', '22023', format('select public.record_weekly_insurance_check(%L, ''lapsed'', %L, null, %L)::text', pg_temp.f('C'), pg_temp.f('pC1'), '00000000-0000-4000-8000-00000000000b'));
select pg_temp.t('T20 active with a lapse event', '22023', format('select public.record_weekly_insurance_check(%L, ''active'', %L, null, %L)::text', pg_temp.f('A'), pg_temp.f('pA1'), '00000000-0000-4000-8000-00000000000c'));
select pg_temp.t('T21 RSC records A active (valid)', 'OK <id>', format('select public.record_weekly_insurance_check(%L, ''active'', %L)::text', pg_temp.f('A'), pg_temp.f('pA1')));
select pg_temp.t('T22 A again same week, new file', '23505 already checked', format('select public.record_weekly_insurance_check(%L, ''active'', %L)::text', pg_temp.f('A'), pg_temp.f('pA2')));
select pg_temp.t('T23 A unable_to_verify after done', '23505 already checked', format('select public.record_weekly_insurance_check(%L, ''unable_to_verify'', %L, ''portal down'')::text', pg_temp.f('A'), pg_temp.f('pA2')));
select pg_temp.t('T24 B unable_to_verify with note', 'OK <id>', format('select public.record_weekly_insurance_check(%L, ''unable_to_verify'', %L, ''Portal down'')::text', pg_temp.f('B'), pg_temp.f('pB1')));
select pg_temp.t('T25 B unable_to_verify again (allowed, stays on list)', 'OK <id>', format('select public.record_weekly_insurance_check(%L, ''unable_to_verify'', %L, ''Still down'')::text', pg_temp.f('B'), pg_temp.f('pB2')));
select pg_temp.t('T26 B reuses a used screenshot', '23505 / 22023', format('select public.record_weekly_insurance_check(%L, ''active'', %L)::text', pg_temp.f('B'), pg_temp.f('pB1')));
select pg_temp.t('T27 C lapsed with C''s lapse event', 'OK <id>', format('select public.record_weekly_insurance_check(%L, ''lapsed'', %L, null, %L)::text', pg_temp.f('C'), pg_temp.f('pC1'), '00000000-0000-4000-8000-00000000000c'));
select pg_temp.t('T28 direct INSERT into table', '42501', format('insert into public.weekly_insurance_check (resident_id, week_start, checked_by, outcome, screenshot_path) values (%L, %L, %L, ''active'', ''x'') returning id::text', pg_temp.f('D'), pg_temp.f('week'), pg_temp.f('sophia')));
select pg_temp.t('T29 direct UPDATE of review_status', '42501', 'update public.weekly_insurance_check set review_status = ''ok'' returning id::text');
select pg_temp.t('T30 RSC mark_spot_check', '42501', format('select public.mark_spot_check(id, ''ok'')::text from public.weekly_insurance_check where resident_id = %L', pg_temp.f('A')));
select pg_temp.t('T31 worklist status A / B / C', 'done / unable_to_verify / done', format('select string_agg(week_status, '' / '' order by k) from public.get_weekly_insurance_worklist() w join zz_f f on f.v = w.resident_id::text and f.k in (''A'',''B'',''C'')'));
reset role;

-- ── Nina (executive director, the listed spot checker) ──
select pg_temp.as_user(pg_temp.f('nina'));
set local role authenticated;
select pg_temp.t('T32 Nina records D active', 'OK <id>', format('select public.record_weekly_insurance_check(%L, ''active'', %L)::text', pg_temp.f('D'), pg_temp.f('pD1')));
select pg_temp.t('T33 Nina pick_10: completed, unreviewed, not her own', 'OK 2 rows (A, C); D excluded; B excluded', format('select count(*)::text || '' rows: '' || string_agg(f.k, '','' order by f.k) from public.spot_check_pick_10(%L) p join zz_f f on f.v = p.resident_id::text', pg_temp.f('week')));
select pg_temp.t('T34 Nina reviews her own check (D)', '42501', format('select public.mark_spot_check(id, ''ok'')::text from public.weekly_insurance_check where resident_id = %L', pg_temp.f('D')));
select pg_temp.t('T35 Nina marks an unable_to_verify (B)', '22023', format('select public.mark_spot_check(id, ''ok'')::text from public.weekly_insurance_check where resident_id = %L order by checked_at limit 1', pg_temp.f('B')));
select pg_temp.t('T36 Nina marks result ''maybe''', '22023', format('select public.mark_spot_check(id, ''maybe'')::text from public.weekly_insurance_check where resident_id = %L', pg_temp.f('A')));
select pg_temp.t('T36b Nina marks A wrong with no note', '22023', format('select public.mark_spot_check(id, ''wrong'')::text from public.weekly_insurance_check where resident_id = %L', pg_temp.f('A')));
select pg_temp.t('T36c Nina marks A wrong with blank note', '22023', format('select public.mark_spot_check(id, ''wrong'', ''   '')::text from public.weekly_insurance_check where resident_id = %L', pg_temp.f('A')));
select pg_temp.t('T37 Nina marks A wrong', 'OK', format('select coalesce(public.mark_spot_check(id, ''wrong'', ''Screenshot shows another member'')::text, ''void'') from public.weekly_insurance_check where resident_id = %L', pg_temp.f('A')));
select pg_temp.t('T38 Nina marks A again', '23505 already reviewed', format('select public.mark_spot_check(id, ''ok'')::text from public.weekly_insurance_check where resident_id = %L', pg_temp.f('A')));
select pg_temp.t('T39 A stamped reviewed_by Nina', 'OK wrong / nina', format('select review_status || '' / '' || (reviewed_by::text = %L)::text || '' / checked_by sophia='' || (checked_by::text = %L)::text from public.weekly_insurance_check where resident_id = %L', pg_temp.f('nina'), pg_temp.f('sophia'), pg_temp.f('A')));
select pg_temp.t('T40 worklist A after wrong', 'reopened', format('select week_status from public.get_weekly_insurance_worklist() where resident_id = %L', pg_temp.f('A')));
reset role;

-- ── Sophia re-checks A after the wrong ──
select pg_temp.as_user(pg_temp.f('sophia'));
set local role authenticated;
select pg_temp.t('T41 RSC re-records A after wrong (file she uploaded in T07)', 'OK <id>', format('select public.record_weekly_insurance_check(%L, ''active'', %L)::text', pg_temp.f('A'), pg_temp.f('pA4')));
select pg_temp.t('T42 worklist A after re-check', 'done', format('select week_status from public.get_weekly_insurance_worklist() where resident_id = %L', pg_temp.f('A')));
select pg_temp.t('T43 worklist totals', '158 rows; done 3 (A,C,D); unable 1 (B); not_checked 154', 'select count(*) || '' rows; done '' || count(*) filter (where week_status=''done'') || ''; unable '' || count(*) filter (where week_status=''unable_to_verify'') || ''; reopened '' || count(*) filter (where week_status=''reopened'') || ''; not_checked '' || count(*) filter (where week_status=''not_checked'') from public.get_weekly_insurance_worklist()');
select pg_temp.t('T44 checked_by stamped server-side', 'all rows checked_by = recorder', 'select string_agg(outcome || '':'' || review_status || '':'' || case checked_by::text when ''2d118e7e-a3c5-43d1-930e-699a13c570e0'' then ''sophia'' when ''7c46209b-2489-4f63-a2eb-8dacb8e0f1a0'' then ''nina'' else ''OTHER'' end, '', '' order by checked_at) from public.weekly_insurance_check');
reset role;

select seq, test, expected, actual from zz_r
union all select 900, 'residents used: A/B/C/D', null, (select string_agg(f.k || '=' || btrim(r.first_name || ' ' || r.last_name), ', ' order by f.k) from zz_f f join public.resident r on r.id::text = f.v where f.k in ('A','B','C','D'))
union all select 901, 'week_start (Pacific)', null, pg_temp.f('week')
union all select 902, 'spot checkers (table, as postgres)', null, (select string_agg(up.email, ', ') from public.weekly_insurance_spot_checkers s join public.user_profile up on up.id = s.user_id)
order by seq;
