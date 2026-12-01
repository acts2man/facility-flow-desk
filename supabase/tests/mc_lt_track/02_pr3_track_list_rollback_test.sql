-- ─────────────────────────────────────────────────────────────────────────────
-- Proof for 20261119015200_mc_lt_track_list.sql. ALWAYS ROLLED BACK.
--
-- HOW TO RUN ON LIVE: paste the migration file's full text, then THIS file,
-- into ONE Supabase MCP execute_sql call (one implicit transaction). The final
-- DO block ends in RAISE EXCEPTION, so the new function, the four test leads
-- and every track row created here are rolled back, and the report (one line
-- per check) comes back as the error text. The file contains no DROP and no
-- other destructive DDL, so it runs unattended over the MCP.
--
-- Afterwards confirm nothing persisted:
--   select count(*) from pg_proc where proname = 'mc_lt_track_list';   -- 0
--   select count(*) from public.lead where first_name = 'ZZMcLtPR3';   -- 0
--   select count(*) from public.mc_lt_track;                           -- unchanged
--
-- WHAT IS DELIBERATELY PROVED HERE, beyond "it returns rows":
--   • anon cannot execute it at all;
--   • a home_director — a real seat, outside the five roles — is refused 42501
--     with the same sentence mc_lt_assert_access() raises;
--   • the is_mc_lt_lead() filter is REAL, not vacuous: a track row is inserted
--     DIRECTLY (as the owner, bypassing the RPCs that would refuse it) for a
--     Recuperative lead and for a lead with no payer, and neither comes back;
--   • an oversize array is refused rather than silently truncated;
--   • the result's shape is pinned exactly, including that it carries no notes
--     text and no navigator name / phone / email;
--   • ONE call answers many leads;
--   • PR 1's three tables keep their RLS, policies and grants.
--
-- Real seats, read from live 2026-11-18 (same as the PR 1 proof):
--   Mike Her       56359539-a9af-4918-92ba-e794e1e776f8  placement_agent
--   Sophia Castro  2d118e7e-a3c5-43d1-930e-699a13c570e0  resident_services_coordinator
--   Una Waqalala   56e8c703-491b-4d22-98b5-cb982d92dd1a  home_director  (NOT allowed)
--   Nina Johnson   7c46209b-2489-4f63-a2eb-8dacb8e0f1a0  executive_director
-- Payer aliases: MasterCare Long-Term    70391de7-21d5-4c81-b4b4-7f87b6a7b02b
--                MasterCare Recuperative 4ed10c09-bb96-4097-a3a7-c1602e15a875
-- ─────────────────────────────────────────────────────────────────────────────

create temp table zz_r(seq serial, test text, expected text, actual text) on commit drop;
create temp table zz_f(k text primary key, v text) on commit drop;
grant all on zz_r, zz_f to authenticated, anon;
grant usage on sequence zz_r_seq_seq to authenticated, anon;

-- Run one statement, record the sqlstate or the value. The inner
-- BEGIN/EXCEPTION is a subtransaction, so a refused statement does not abort
-- the run.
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
  ('mclt_alias',  '70391de7-21d5-4c81-b4b4-7f87b6a7b02b'),
  ('recup_alias', '4ed10c09-bb96-4097-a3a7-c1602e15a875'),
  ('mike',   '56359539-a9af-4918-92ba-e794e1e776f8'),
  ('sophia', '2d118e7e-a3c5-43d1-930e-699a13c570e0'),
  ('hd',     '56e8c703-491b-4d22-98b5-cb982d92dd1a'),
  ('nina',   '7c46209b-2489-4f63-a2eb-8dacb8e0f1a0'),
  ('leadLT1',   gen_random_uuid()::text),   -- MC-LT, gets a track
  ('leadLT2',   gen_random_uuid()::text),   -- MC-LT, NO track
  ('leadRecup', gen_random_uuid()::text),   -- Recuperative, track forced in
  ('leadNone',  gen_random_uuid()::text);   -- no payer, track forced in

-- Four test leads, inserted the way the lead form leaves them: the live
-- trg_lead_intake_required trigger needs a Source and a Payer, and lead.status
-- defaults to 'new', which lead_status_check does not allow — so status is
-- explicit. Nothing here changes an existing lead.
insert into public.lead (id, first_name, last_name, date_of_birth, status, source, using_agent, payer_alias_id, payer_not_known)
values
  (pg_temp.f('leadLT1')::uuid,   'ZZMcLtPR3', 'ListOne',      date '1931-03-04', 'lead', 'Self', false, pg_temp.f('mclt_alias')::uuid,  false),
  (pg_temp.f('leadLT2')::uuid,   'ZZMcLtPR3', 'ListNoTrack',  date '1932-04-05', 'lead', 'Self', false, pg_temp.f('mclt_alias')::uuid,  false),
  (pg_temp.f('leadRecup')::uuid, 'ZZMcLtPR3', 'Recuperative', date '1933-05-06', 'lead', 'Self', false, pg_temp.f('recup_alias')::uuid, false),
  (pg_temp.f('leadNone')::uuid,  'ZZMcLtPR3', 'NoPayer',      date '1934-06-07', 'lead', 'Self', false, null,                           true);


-- ── A. the function's shape and its grants ──────────────────────────────────
insert into zz_r(test, expected, actual)
select 'A01 security definer / stable / search_path set', 'definer=true volat=s path=1',
       'definer=' || p.prosecdef::text
       || ' volat=' || p.provolatile::text
       || ' path=' || (select count(*) from unnest(coalesce(p.proconfig, '{}')) c where c like 'search_path=%')::text
from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public' and p.proname = 'mc_lt_track_list';

insert into zz_r(test, expected, actual)
select 'A02 execute: authenticated yes, anon no, public no', 'auth=t anon=f public=f',
       'auth=' || left(has_function_privilege('authenticated', p.oid, 'execute')::text, 1)
       || ' anon=' || left(has_function_privilege('anon', p.oid, 'execute')::text, 1)
       || ' public=' || left(has_function_privilege('public', p.oid, 'execute')::text, 1)
from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public' and p.proname = 'mc_lt_track_list';

-- The result shape, pinned exactly. Reported as a boolean because the full
-- signature is far longer than one report line.
insert into zz_r(test, expected, actual)
select 'A03 result columns are exactly the nine agreed', 'OK true',
       'OK ' || (regexp_replace(pg_get_function_result(p.oid), '\s+', ' ', 'g') =
         'TABLE(lead_id uuid, stage text, stage_label text, navigator_known_at timestamp with time zone, '
         || 'wrap_submitted_at timestamp with time zone, wrap_approved_at timestamp with time zone, '
         || 'referral_sent_at timestamp with time zone, last_attempt_at timestamp with time zone, '
         || 'stage_entered_at timestamp with time zone)')::text
from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public' and p.proname = 'mc_lt_track_list';

-- Said separately and plainly, because it is the privacy promise of the PR:
-- the board gets a stage, never the payer's staff contact or anyone's notes.
insert into zz_r(test, expected, actual)
select 'A04 no notes / navigator contact in the result', 'none',
       coalesce(nullif(array_to_string(array_remove(array[
         case when sig like '%notes%'            then 'notes'            end,
         case when sig like '%navigator_name%'   then 'navigator_name'   end,
         case when sig like '%navigator_phone%'  then 'navigator_phone'  end,
         case when sig like '%navigator_email%'  then 'navigator_email'  end
       ], null), ','), ''), 'none')
from (select pg_get_function_result(p.oid) as sig
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public' and p.proname = 'mc_lt_track_list') s;

insert into zz_r(test, expected, actual)
select 'A05 takes no p_dry_run (it writes nothing)', 'args=1 p_lead_ids',
       'args=' || p.pronargs::text || ' ' || array_to_string(p.proargnames[1:1], ',')
from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public' and p.proname = 'mc_lt_track_list';


-- ── B. set up the data the list will be asked about ─────────────────────────
-- leadLT1 gets a real track through the PR 1 RPC, as Mike (placement_agent),
-- plus one logged follow-up attempt so last_attempt_at has something to find.
select pg_temp.as_user(pg_temp.f('mike'));
set local role authenticated;
select pg_temp.t('B01 Mike starts leadLT1''s track', 'OK true',
  format('select (public.mc_lt_track_start(%L) ->> ''created'')', pg_temp.f('leadLT1')));
select pg_temp.t('B02 Mike logs one follow-up attempt', 'OK true',
  format('select (public.mc_lt_log_attempt(%L, ''ZZ left a voicemail'') ->> ''ok'')', pg_temp.f('leadLT1')));
reset role;

-- The two leads that must NEVER come back get a track row FORCED IN as the
-- table owner. The RPCs would refuse this (mc_lt_assert_access raises 22023 for
-- a lead that is not MasterCare Long-Term), which is exactly why it is done by
-- hand: without these rows the "Recuperative is not returned" check would pass
-- simply because no such row can exist, and would prove nothing about the
-- filter inside mc_lt_track_list.
insert into public.mc_lt_track (lead_id, stage, stage_entered_at)
values (pg_temp.f('leadRecup')::uuid, 'referral_packet', now()),
       (pg_temp.f('leadNone')::uuid,  'wrap_packet',     now());

insert into zz_r(test, expected, actual)
select 'B03 forced rows really are in mc_lt_track', '2',
       count(*)::text from public.mc_lt_track
where lead_id in (pg_temp.f('leadRecup')::uuid, pg_temp.f('leadNone')::uuid);


-- ── C. anon ─────────────────────────────────────────────────────────────────
select pg_temp.as_user(pg_temp.f('mike'));   -- a valid jwt, but the role is anon
set local role anon;
select pg_temp.t('C01 anon cannot execute it at all', '42501 permission denied',
  format('select count(*)::text from public.mc_lt_track_list(array[%L]::uuid[])', pg_temp.f('leadLT1')));
reset role;


-- ── D. a seat outside the five roles ────────────────────────────────────────
select pg_temp.as_user(pg_temp.f('hd'));
set local role authenticated;
select pg_temp.t('D01 home_director is refused', '42501 role refusal',
  format('select count(*)::text from public.mc_lt_track_list(array[%L]::uuid[])', pg_temp.f('leadLT1')));
reset role;

-- The refusal must be the SAME sentence mc_lt_assert_access() raises, not a
-- second wording the person has to learn. pg_temp.t() only keeps the sqlstate,
-- so the text is compared in the two function bodies directly.
insert into zz_r(test, expected, actual)
select 'D02 refusal sentence copied from mc_lt_assert_access', 'OK true',
       'OK ' || (
         (select prosrc like '%Only placement, Resident Services, the office manager or an executive may use the MasterCare Long-Term track.%'
            from pg_proc where proname = 'mc_lt_track_list' and pronamespace = 'public'::regnamespace)
         and
         (select prosrc like '%Only placement, Resident Services, the office manager or an executive may use the MasterCare Long-Term track.%'
            from pg_proc where proname = 'mc_lt_assert_access' and pronamespace = 'public'::regnamespace)
       )::text;


-- ── E. the allowed seats, and what comes back ───────────────────────────────
select pg_temp.as_user(pg_temp.f('sophia'));
set local role authenticated;

select pg_temp.t('E01 RSC gets leadLT1, with its stage label', 'OK verify_eligibility|Verify Eligibility',
  format('select string_agg(stage || ''|'' || stage_label, '','') from public.mc_lt_track_list(array[%L]::uuid[])',
         pg_temp.f('leadLT1')));

select pg_temp.t('E02 ONE call answers all four leads, returning only the tracked MC-LT one', 'OK 1 ListOne',
  format($q$select count(*)::text || ' ' || coalesce(string_agg(l.last_name, ','), '')
             from public.mc_lt_track_list(array[%L,%L,%L,%L]::uuid[]) r
             join public.lead l on l.id = r.lead_id$q$,
         pg_temp.f('leadLT1'), pg_temp.f('leadLT2'), pg_temp.f('leadRecup'), pg_temp.f('leadNone')));

select pg_temp.t('E03 the MC-LT lead with NO track is absent', 'OK 0',
  format('select count(*)::text from public.mc_lt_track_list(array[%L]::uuid[])', pg_temp.f('leadLT2')));

select pg_temp.t('E04 Recuperative is absent even with a track row', 'OK 0',
  format('select count(*)::text from public.mc_lt_track_list(array[%L]::uuid[])', pg_temp.f('leadRecup')));

select pg_temp.t('E05 a lead with no payer is absent even with a track row', 'OK 0',
  format('select count(*)::text from public.mc_lt_track_list(array[%L]::uuid[])', pg_temp.f('leadNone')));

select pg_temp.t('E06 last_attempt_at carries the logged attempt', 'OK true',
  format('select (last_attempt_at is not null)::text from public.mc_lt_track_list(array[%L]::uuid[])',
         pg_temp.f('leadLT1')));

select pg_temp.t('E07 the unset stamps come back null, not fabricated', 'OK n|n|n|notnull',
  format($q$select case when wrap_submitted_at is null then 'n' end || '|'
             || case when wrap_approved_at is null then 'n' end || '|'
             || case when referral_sent_at is null then 'n' end || '|'
             || case when stage_entered_at is not null then 'notnull' end
             from public.mc_lt_track_list(array[%L]::uuid[])$q$, pg_temp.f('leadLT1')));

select pg_temp.t('E08 an empty array is allowed and returns nothing', 'OK 0',
  'select count(*)::text from public.mc_lt_track_list(array[]::uuid[])');

select pg_temp.t('E09 a null array is refused', '22023 No leads given',
  'select count(*)::text from public.mc_lt_track_list(null::uuid[])');

select pg_temp.t('E10 500 ids is accepted', 'OK 1',
  format($q$select count(*)::text from public.mc_lt_track_list(
             (array[%L]::uuid[] || (select array_agg(gen_random_uuid()) from generate_series(1, 499))))$q$,
         pg_temp.f('leadLT1')));

select pg_temp.t('E11 501 ids is refused, not truncated', '22023 Too many leads',
  format($q$select count(*)::text from public.mc_lt_track_list(
             (array[%L]::uuid[] || (select array_agg(gen_random_uuid()) from generate_series(1, 500))))$q$,
         pg_temp.f('leadLT1')));

select pg_temp.t('E12 an unknown lead id is simply absent', 'OK 0',
  'select count(*)::text from public.mc_lt_track_list(array[gen_random_uuid()]::uuid[])');
reset role;

-- An executive seat sees the same thing — the gate is a role list, not a person.
select pg_temp.as_user(pg_temp.f('nina'));
set local role authenticated;
select pg_temp.t('E13 the executive seat gets the same row', 'OK 1',
  format('select count(*)::text from public.mc_lt_track_list(array[%L]::uuid[])', pg_temp.f('leadLT1')));
reset role;


-- ── F. PR 1 is untouched ────────────────────────────────────────────────────
insert into zz_r(test, expected, actual)
select 'F01 ' || t || ': rls on / policies / client grants', 'rls=true policies=0 grants=0',
       'rls=' || c.relrowsecurity::text
       || ' policies=' || (select count(*) from pg_policies p where p.schemaname = 'public' and p.tablename = t)::text
       || ' grants=' || (select count(*) from information_schema.role_table_grants g
                          where g.table_schema = 'public' and g.table_name = t
                            and g.grantee in ('anon', 'authenticated', 'public'))::text
from (values ('mc_lt_track'), ('mc_lt_track_event'), ('mc_lt_escalation_rule')) v(t)
join pg_class c on c.oid = ('public.' || v.t)::regclass;

insert into zz_r(test, expected, actual)
select 'F02 PR 1''s six entry points still exist', '6',
       count(*)::text from pg_proc
where pronamespace = 'public'::regnamespace
  and proname in ('mc_lt_track_get', 'mc_lt_track_start', 'mc_lt_track_advance',
                  'mc_lt_record_navigator', 'mc_lt_log_attempt', 'mc_lt_record_decision');

insert into zz_r(test, expected, actual)
select 'F03 the stage list is still the one in mc_lt_stages()', 'OK',
       'OK' from (select 1) x
where (select array_to_string(public.mc_lt_stages(), ',')) =
      'verify_eligibility,referral_packet,wrap_packet,approved';

insert into zz_r(test, expected, actual)
select 'F04 the four test leads'' status never moved', 'lead',
       string_agg(distinct status, ',') from public.lead where first_name = 'ZZMcLtPR3';

insert into zz_r(test, expected, actual)
select 'F05 nothing outside mc_lt_* was written this transaction', 'none',
       coalesce(string_agg(relname || '=' || (n_tup_ins + n_tup_upd + n_tup_del)::text, ', ' order by relname), 'none')
from pg_stat_xact_user_tables
where relname in ('task', 'system_alert', 'placement_payout', 'placement_payout_line',
                  'note_follow_up', 'check_register', 'contractor_payment', 'accounting_invoice',
                  'payer_alias', 'lead_event')
  and (n_tup_ins + n_tup_upd + n_tup_del) > 0;


-- ── report, then ALWAYS roll back ───────────────────────────────────────────
-- Each line is CAPPED so the whole report survives the Supabase MCP's response
-- limit. The verdict is mechanical, so a wrong refusal cannot read as a pass:
--   • an expectation starting with a 5-digit sqlstate passes only when the
--     error carries exactly that sqlstate — the free text after it is a note
--     for the reader, never the test;
--   • every other expectation is the value itself and must match EXACTLY.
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
           || rpad(left(test, 54), 54) || ' | ' || left(coalesce(actual, '(null)'), 40),
           E'\n' order by seq)
    into v from zz_r;
  raise exception E'\n===== MC-LT TRACK PR3 PROOF (always rolled back) — % PASS, % FAIL =====\n%\n===== end of report =====',
    v_pass, v_fail, v;
end $$;
