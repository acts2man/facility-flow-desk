-- ─────────────────────────────────────────────────────────────────────────────
-- Proof for 20261202062000_mc_lt_referral_hardening.sql. ALWAYS ROLLED BACK.
--
-- HOW TO RUN ON LIVE: paste the migration file's full text, then THIS file, into ONE Supabase MCP execute_sql call (one
-- implicit transaction). The final DO block ends in RAISE EXCEPTION, so the migration, the test leads and every lock row
-- are rolled back and the report comes back as the error text. THE MIGRATION IS NOT APPLIED BY THIS. (The earlier
-- migration, 20261201012000, is already live and is NOT repeated here.)
--
-- Afterwards confirm nothing persisted:
--   select to_regclass('public.mc_lt_send_lock');                                  -- null
--   select count(*) from pg_constraint where conname = 'lead_document_mc_referral_own_folder_check';  -- 0
--   select count(*) from public.lead where first_name = 'ZZMcLtHard';              -- 0
--
-- NOTHING IS EMAILED. What this proves is the database half: the attachment rule and the one-send-at-a-time lock.
-- The handler (own-folder check, lock order, Idempotency-Key, retries) is proved in
-- supabase/functions/_shared/__tests__/mcReferralSend.handler.test.ts.
--
-- Seats (live, same as supabase/tests/mc_lt_referral_send/01):
--   Mike Her 56359539-a9af-4918-92ba-e794e1e776f8 placement_agent | Jose Aranda cef8117f-9b42-4dd4-80c3-cfc6fe3efa4b placement_agent
--   Una Waqalala 56e8c703-491b-4d22-98b5-cb982d92dd1a home_director (NOT allowed)
--   Sophia Castro 2d118e7e-a3c5-43d1-930e-699a13c570e0 resident_services_coordinator, INACTIVE on 2026-12-01 (refused)
-- ─────────────────────────────────────────────────────────────────────────────

create temp table zz_r(seq serial, test text, expected text, actual text) on commit drop;
create temp table zz_f(k text primary key, v text) on commit drop;
grant all on zz_r, zz_f to authenticated, anon, service_role;
grant usage on sequence zz_r_seq_seq to authenticated, anon, service_role;

create function pg_temp.t(p_test text, p_expect text, p_sql text) returns void language plpgsql as $f$
declare v text;
begin
  begin
    execute p_sql into v;
    insert into zz_r(test, expected, actual) values (p_test, p_expect, 'OK ' || coalesce(left(v, 140), ''));
  exception when others then
    insert into zz_r(test, expected, actual) values (p_test, p_expect, sqlstate || ' ' || left(sqlerrm, 80));
  end;
end $f$;

create function pg_temp.f(p_k text) returns text language sql as $f$ select v from zz_f where k = p_k $f$;
create function pg_temp.as_user(p_uid text) returns void language sql as $f$
  select set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', 'authenticated')::text, true)
$f$;

insert into zz_f(k, v) values
  ('mclt_alias', '70391de7-21d5-4c81-b4b4-7f87b6a7b02b'),
  ('recup_alias', '4ed10c09-bb96-4097-a3a7-c1602e15a875'),
  ('mike',   '56359539-a9af-4918-92ba-e794e1e776f8'),
  ('jose',   'cef8117f-9b42-4dd4-80c3-cfc6fe3efa4b'),
  ('sophia', '2d118e7e-a3c5-43d1-930e-699a13c570e0'),
  ('hd',     '56e8c703-491b-4d22-98b5-cb982d92dd1a'),
  ('leadA',  gen_random_uuid()::text),
  ('leadB',  gen_random_uuid()::text),
  ('leadR',  gen_random_uuid()::text),
  ('grp1',   gen_random_uuid()::text),
  ('grp2',   gen_random_uuid()::text),
  ('grp3',   gen_random_uuid()::text);

insert into public.lead (id, first_name, last_name, date_of_birth, status, source, using_agent, payer_alias_id, payer_not_known)
values
  (pg_temp.f('leadA')::uuid, 'ZZMcLtHard', 'LeadA', date '1931-03-04', 'lead', 'Self', false, pg_temp.f('mclt_alias')::uuid,  false),
  (pg_temp.f('leadB')::uuid, 'ZZMcLtHard', 'LeadB', date '1932-04-05', 'lead', 'Self', false, pg_temp.f('mclt_alias')::uuid,  false),
  (pg_temp.f('leadR')::uuid, 'ZZMcLtHard', 'Recup', date '1933-05-06', 'lead', 'Self', false, pg_temp.f('recup_alias')::uuid, false);

-- ── structure ───────────────────────────────────────────────────────────────
insert into zz_r(test, expected, actual)
select 'S01 mc_lt_send_lock: rls on / policies / client grants', 'rls=true policies=0 grants=0',
       'rls=' || c.relrowsecurity::text
       || ' policies=' || (select count(*) from pg_policies p where p.schemaname = 'public' and p.tablename = 'mc_lt_send_lock')::text
       || ' grants=' || (select count(*) from information_schema.role_table_grants g
                          where g.table_schema = 'public' and g.table_name = 'mc_lt_send_lock'
                            and g.grantee in ('anon', 'authenticated', 'PUBLIC'))::text
from pg_class c join pg_namespace n on n.oid = c.relnamespace and n.nspname = 'public' where c.relname = 'mc_lt_send_lock';

insert into zz_r(test, expected, actual)
select 'S02 ' || p.proname || ' EXECUTE: anon / authenticated / service_role', 'anon=false authenticated=false service_role=true',
       'anon=' || has_function_privilege('anon', p.oid, 'execute')::text
       || ' authenticated=' || has_function_privilege('authenticated', p.oid, 'execute')::text
       || ' service_role=' || has_function_privilege('service_role', p.oid, 'execute')::text
from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public' and p.proname in ('mc_lt_send_lock_acquire', 'mc_lt_send_lock_release');

insert into zz_r(test, expected, actual)
select 'S03 the own-folder CHECK exists on lead_document and is validated', 'true',
       (convalidated and pg_get_constraintdef(oid) like '%mc_referral%')::text
from pg_constraint where conname = 'lead_document_mc_referral_own_folder_check' and conrelid = 'public.lead_document'::regclass;

-- ── 1. the attachment must sit under the lead's OWN folder (database rule) ───
-- as the table owner first (the constraint applies to everyone)
select pg_temp.t('C01 own folder, mc_referral: stored', 'OK 1',
  format($q$insert into public.lead_document (lead_id, document_type, document_name, file_url, uploaded_at)
            values (%L, 'mc_referral', 'r.pdf', %L, now()) returning 1$q$,
         pg_temp.f('leadA'), 'https://x.supabase.co/storage/v1/object/public/resident-documents/' || pg_temp.f('leadA') || '/1764000000000-r.pdf'));
select pg_temp.t('C02 the lead id in capitals is still its folder', 'OK 1',
  format($q$insert into public.lead_document (lead_id, document_type, document_name, file_url, uploaded_at)
            values (%L, 'mc_referral', 'r.pdf', %L, now()) returning 1$q$,
         pg_temp.f('leadA'), 'https://x.supabase.co/storage/v1/object/public/resident-documents/' || upper(pg_temp.f('leadA')) || '/1764000000001-r.pdf'));
select pg_temp.t('C03 ANOTHER lead''s folder: refused', '23514',
  format($q$insert into public.lead_document (lead_id, document_type, document_name, file_url, uploaded_at)
            values (%L, 'mc_referral', 'r.pdf', %L, now())$q$,
         pg_temp.f('leadA'), 'https://x.supabase.co/storage/v1/object/public/resident-documents/' || pg_temp.f('leadB') || '/1764000000000-r.pdf'));
select pg_temp.t('C04 the right folder in ANOTHER bucket: refused', '23514',
  format($q$insert into public.lead_document (lead_id, document_type, document_name, file_url, uploaded_at)
            values (%L, 'mc_referral', 'r.pdf', %L, now())$q$,
         pg_temp.f('leadA'), 'https://x.supabase.co/storage/v1/object/public/discharge-paperwork/' || pg_temp.f('leadA') || '/1764000000000-r.pdf'));
select pg_temp.t('C05 a sub-folder under the lead: refused', '23514',
  format($q$insert into public.lead_document (lead_id, document_type, document_name, file_url, uploaded_at)
            values (%L, 'mc_referral', 'r.pdf', %L, now())$q$,
         pg_temp.f('leadA'), 'https://x.supabase.co/storage/v1/object/public/resident-documents/' || pg_temp.f('leadA') || '/x/r.pdf'));
select pg_temp.t('C06 ../ out of the lead''s folder: refused', '23514',
  format($q$insert into public.lead_document (lead_id, document_type, document_name, file_url, uploaded_at)
            values (%L, 'mc_referral', 'r.pdf', %L, now())$q$,
         pg_temp.f('leadA'), 'https://x.supabase.co/storage/v1/object/public/resident-documents/' || pg_temp.f('leadA') || '/../' || pg_temp.f('leadB') || '/r.pdf'));
select pg_temp.t('C07 a file named .. : refused', '23514',
  format($q$insert into public.lead_document (lead_id, document_type, document_name, file_url, uploaded_at)
            values (%L, 'mc_referral', 'r.pdf', %L, now())$q$,
         pg_temp.f('leadA'), 'https://x.supabase.co/storage/v1/object/public/resident-documents/' || pg_temp.f('leadA') || '/..'));
select pg_temp.t('C08 an encoded slash in the name: refused', '23514',
  format($q$insert into public.lead_document (lead_id, document_type, document_name, file_url, uploaded_at)
            values (%L, 'mc_referral', 'r.pdf', %L, now())$q$,
         pg_temp.f('leadA'), 'https://x.supabase.co/storage/v1/object/public/resident-documents/' || pg_temp.f('leadA') || '/x%2Fr.pdf'));
select pg_temp.t('C09 no file url: refused', '23514',
  format($q$insert into public.lead_document (lead_id, document_type, document_name, file_url, uploaded_at)
            values (%L, 'mc_referral', 'r.pdf', null, now())$q$, pg_temp.f('leadA')));
select pg_temp.t('C10 not a URL at all: refused', '23514',
  format($q$insert into public.lead_document (lead_id, document_type, document_name, file_url, uploaded_at)
            values (%L, 'mc_referral', 'r.pdf', 'resident-documents/%s/r.pdf', now())$q$, pg_temp.f('leadA'), pg_temp.f('leadA')));
select pg_temp.t('C11 every OTHER document type may point anywhere (the rule is for mc_referral only)', 'OK 1',
  format($q$insert into public.lead_document (lead_id, document_type, document_name, file_url, uploaded_at)
            values (%L, 'h_and_p', 'hp.pdf', %L, now()) returning 1$q$,
         pg_temp.f('leadA'), 'https://x.supabase.co/storage/v1/object/public/resident-documents/' || pg_temp.f('leadB') || '/hp.pdf'));
select pg_temp.t('C12 changing a stored mc_referral row to another lead''s file: refused', '23514',
  format($q$update public.lead_document set file_url = %L where lead_id = %L and document_type = 'mc_referral'$q$,
         'https://x.supabase.co/storage/v1/object/public/resident-documents/' || pg_temp.f('leadB') || '/stolen.pdf', pg_temp.f('leadA')));
select pg_temp.t('C13 turning an ordinary document INTO an mc_referral pointing at another lead: refused', '23514',
  format($q$update public.lead_document set document_type = 'mc_referral' where lead_id = %L and document_type = 'h_and_p'$q$, pg_temp.f('leadA')));

-- the attack itself: a placement agent (pipeline access) tries to attach another lead's file
select pg_temp.as_user(pg_temp.f('mike'));
set local role authenticated;
select pg_temp.t('C14 a placement agent attaches ANOTHER lead''s file: refused by the database', '23514',
  format($q$insert into public.lead_document (lead_id, document_type, document_name, file_url, uploaded_at)
            values (%L, 'mc_referral', 'r.pdf', %L, now())$q$,
         pg_temp.f('leadA'), 'https://x.supabase.co/storage/v1/object/public/resident-documents/' || pg_temp.f('leadB') || '/chart.pdf'));
select pg_temp.t('C15 ...and attaching this lead''s own file still works for them', 'OK 1',
  format($q$insert into public.lead_document (lead_id, document_type, document_name, file_url, uploaded_at)
            values (%L, 'mc_referral', 'r2.pdf', %L, now()) returning 1$q$,
         pg_temp.f('leadA'), 'https://x.supabase.co/storage/v1/object/public/resident-documents/' || pg_temp.f('leadA') || '/1764000000002-r2.pdf'));
reset role;

-- ── 2. one send at a time per lead (the lock) ───────────────────────────────
set local role service_role;
select pg_temp.t('L01 the first send takes the lock', 'OK true',
  format('select (public.mc_lt_send_lock_acquire(%L, %L, %L)->>''acquired'')', pg_temp.f('leadA'), pg_temp.f('mike'), pg_temp.f('grp1')));
select pg_temp.t('L02 a SECOND send on the same lead (another person, another send id) does not get it', 'OK false',
  format('select (public.mc_lt_send_lock_acquire(%L, %L, %L)->>''acquired'')', pg_temp.f('leadA'), pg_temp.f('jose'), pg_temp.f('grp2')));
select pg_temp.t('L03 a double click (the SAME send id again) does not get it either', 'OK false',
  format('select (public.mc_lt_send_lock_acquire(%L, %L, %L)->>''acquired'')', pg_temp.f('leadA'), pg_temp.f('mike'), pg_temp.f('grp1')));
select pg_temp.t('L04 a DIFFERENT lead is not blocked by it', 'OK true',
  format('select (public.mc_lt_send_lock_acquire(%L, %L, %L)->>''acquired'')', pg_temp.f('leadB'), pg_temp.f('jose'), pg_temp.f('grp2')));
select pg_temp.t('L05 a release by a send that does not hold the lock changes nothing', 'OK false',
  format('select (public.mc_lt_send_lock_release(%L, %L)->>''released'')', pg_temp.f('leadA'), pg_temp.f('grp2')));
select pg_temp.t('L06 ...so the lock is still held', 'OK false',
  format('select (public.mc_lt_send_lock_acquire(%L, %L, %L)->>''acquired'')', pg_temp.f('leadA'), pg_temp.f('jose'), pg_temp.f('grp3')));
select pg_temp.t('L07 the holder releases it', 'OK true',
  format('select (public.mc_lt_send_lock_release(%L, %L)->>''released'')', pg_temp.f('leadA'), pg_temp.f('grp1')));
select pg_temp.t('L08 now the next send gets it', 'OK true',
  format('select (public.mc_lt_send_lock_acquire(%L, %L, %L)->>''acquired'')', pg_temp.f('leadA'), pg_temp.f('jose'), pg_temp.f('grp3')));
reset role;

-- a lock a crashed run left behind: not taken over while live, taken over once expired
update public.mc_lt_send_lock set expires_at = now() + interval '5 minutes' where lead_id = pg_temp.f('leadA')::uuid;
set local role service_role;
select pg_temp.t('L09 a lock that has NOT expired is not taken over', 'OK false',
  format('select (public.mc_lt_send_lock_acquire(%L, %L, %L)->>''acquired'')', pg_temp.f('leadA'), pg_temp.f('mike'), pg_temp.f('grp1')));
reset role;
update public.mc_lt_send_lock set expires_at = now() - interval '1 second' where lead_id = pg_temp.f('leadA')::uuid;
set local role service_role;
select pg_temp.t('L10 an EXPIRED lock is taken over', 'OK true',
  format('select (public.mc_lt_send_lock_acquire(%L, %L, %L)->>''acquired'')', pg_temp.f('leadA'), pg_temp.f('mike'), pg_temp.f('grp1')));
reset role;
insert into zz_r(test, expected, actual)
select 'L11 after the takeover the row names the NEW send, and there is still exactly one row per lead', 'group=grp1 rows=1',
       'group=' || (case when send_group = pg_temp.f('grp1')::uuid then 'grp1' else 'other' end)
       || ' rows=' || (select count(*) from public.mc_lt_send_lock where lead_id = pg_temp.f('leadA')::uuid)::text
from public.mc_lt_send_lock where lead_id = pg_temp.f('leadA')::uuid;

-- the time to live is bounded (acquire in one statement, read the row in the next: one statement cannot see its own insert)
delete from public.mc_lt_send_lock;
set local role service_role;
select pg_temp.t('L12x warm', 'OK true', format('select (public.mc_lt_send_lock_acquire(%L, %L, %L)->>''acquired'')', pg_temp.f('leadA'), pg_temp.f('mike'), pg_temp.f('grp1')));
reset role;
insert into zz_r(test, expected, actual)
select 'L12 the default is 10 minutes', '600', (extract(epoch from (expires_at - started_at)))::int::text
from public.mc_lt_send_lock where lead_id = pg_temp.f('leadA')::uuid;
delete from public.mc_lt_send_lock;
set local role service_role;
select pg_temp.t('L13x warm', 'OK true', format('select (public.mc_lt_send_lock_acquire(%L, %L, %L, false, 1)->>''acquired'')', pg_temp.f('leadA'), pg_temp.f('mike'), pg_temp.f('grp1')));
reset role;
insert into zz_r(test, expected, actual)
select 'L13 a silly 1-second ttl is raised to 30 seconds', '30', (extract(epoch from (expires_at - started_at)))::int::text
from public.mc_lt_send_lock where lead_id = pg_temp.f('leadA')::uuid;
delete from public.mc_lt_send_lock;
set local role service_role;
select pg_temp.t('L14x warm', 'OK true', format('select (public.mc_lt_send_lock_acquire(%L, %L, %L, false, 999999)->>''acquired'')', pg_temp.f('leadA'), pg_temp.f('mike'), pg_temp.f('grp1')));
reset role;
insert into zz_r(test, expected, actual)
select 'L14 a huge ttl is capped at 30 minutes', '1800', (extract(epoch from (expires_at - started_at)))::int::text
from public.mc_lt_send_lock where lead_id = pg_temp.f('leadA')::uuid;
delete from public.mc_lt_send_lock;

-- who may take it
set local role service_role;
select pg_temp.t('L15 home_director as the actor', '42501', format('select public.mc_lt_send_lock_acquire(%L, %L, %L)::text', pg_temp.f('leadA'), pg_temp.f('hd'), pg_temp.f('grp1')));
select pg_temp.t('L16 an INACTIVE login (Sophia) as the actor', '42501', format('select public.mc_lt_send_lock_acquire(%L, %L, %L)::text', pg_temp.f('leadA'), pg_temp.f('sophia'), pg_temp.f('grp1')));
select pg_temp.t('L17 no actor at all', '42501', format('select public.mc_lt_send_lock_acquire(%L, null, %L)::text', pg_temp.f('leadA'), pg_temp.f('grp1')));
select pg_temp.t('L18 a lead that is not MasterCare Long-Term', '22023', format('select public.mc_lt_send_lock_acquire(%L, %L, %L)::text', pg_temp.f('leadR'), pg_temp.f('mike'), pg_temp.f('grp1')));
select pg_temp.t('L19 an unknown lead', '22023', format('select public.mc_lt_send_lock_acquire(%L, %L, %L)::text', gen_random_uuid()::text, pg_temp.f('mike'), pg_temp.f('grp1')));
reset role;

-- signed-in users and anon cannot touch the lock at all
select pg_temp.as_user(pg_temp.f('mike'));
set local role authenticated;
select pg_temp.t('A01 a placement agent cannot take the lock', '42501', format('select public.mc_lt_send_lock_acquire(%L, %L, %L)::text', pg_temp.f('leadA'), pg_temp.f('mike'), pg_temp.f('grp1')));
select pg_temp.t('A02 ...or release it', '42501', format('select public.mc_lt_send_lock_release(%L, %L)::text', pg_temp.f('leadA'), pg_temp.f('grp1')));
select pg_temp.t('A03 ...or read the lock table', '42501', 'select count(*)::text from public.mc_lt_send_lock');
select pg_temp.t('A04 ...or write the lock table', '42501', format('insert into public.mc_lt_send_lock (lead_id, send_group, expires_at) values (%L, %L, now())', pg_temp.f('leadA'), pg_temp.f('grp1')));
reset role;
set local role anon;
select pg_temp.t('A05 anon cannot take the lock', '42501', format('select public.mc_lt_send_lock_acquire(%L, %L, %L)::text', pg_temp.f('leadA'), pg_temp.f('mike'), pg_temp.f('grp1')));
select pg_temp.t('A06 anon cannot read the lock table', '42501', 'select count(*)::text from public.mc_lt_send_lock');
reset role;

-- ── nothing else moved ──────────────────────────────────────────────────────
insert into zz_r(test, expected, actual)
select 'Z01 no send-log row, track or event was written', 'none',
       coalesce(string_agg(relname || '=' || (n_tup_ins + n_tup_upd + n_tup_del)::text, ', ' order by relname), 'none')
from pg_stat_xact_user_tables
where relname in ('mc_lt_send_log', 'mc_lt_track', 'mc_lt_track_event', 'task', 'system_alert', 'communication_thread', 'communication_message')
  and (n_tup_ins + n_tup_upd + n_tup_del) > 0;

-- ── report, then ALWAYS roll back ───────────────────────────────────────────
create function pg_temp.verdict(p_expected text, p_actual text) returns text language sql immutable as $f$
  select case
    when p_expected ~ '^[0-9]{5}' then
      case when left(p_actual, 5) = left(p_expected, 5) then 'PASS' else 'FAIL' end
    else case when btrim(coalesce(p_actual, '')) = btrim(coalesce(p_expected, '')) then 'PASS' else 'FAIL' end
  end;
$f$;

do $$
declare v text; v_pass int; v_fail int;
begin
  select count(*) filter (where pg_temp.verdict(expected, actual) = 'PASS'),
         count(*) filter (where pg_temp.verdict(expected, actual) = 'FAIL')
    into v_pass, v_fail from zz_r;
  select string_agg(
           lpad(seq::text, 3, ' ') || ' ' || pg_temp.verdict(expected, actual) || ' '
           || rpad(left(test, 52), 52) || ' | ' || left(coalesce(actual, '(null)'), 46),
           E'\n' order by seq)
    into v from zz_r;
  raise exception E'\n===== MC-LT REFERRAL HARDENING PROOF (always rolled back) — % PASS, % FAIL =====\n%\n===== end of report =====',
    v_pass, v_fail, v;
end $$;
