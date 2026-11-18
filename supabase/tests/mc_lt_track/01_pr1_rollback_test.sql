-- ─────────────────────────────────────────────────────────────────────────────
-- Proof for 20261118145747_mc_lt_track_foundation.sql. ALWAYS ROLLED BACK.
--
-- HOW TO RUN ON LIVE: paste the migration file's full text, then THIS file, into
-- ONE Supabase MCP execute_sql call (one implicit transaction). The final DO
-- block ends in RAISE EXCEPTION, so the migration, the four test leads, every
-- track row and every event are rolled back, and the report (one line per
-- check, expected beside actual) comes back as the error text. The file ends
-- the transaction only by raising, and it contains no destructive DDL (such a
-- statement would prompt for confirmation over the MCP).
--
-- Afterwards confirm nothing persisted:
--   select to_regclass('public.mc_lt_track');                        -- null
--   select count(*) from pg_proc where proname like 'mc\_lt\_%';     -- 0
--   select count(*) from public.lead where first_name = 'ZZMcLtTest';-- 0
--
-- Real seats, read from live 2026-11-18:
--   Mike Her       56359539-a9af-4918-92ba-e794e1e776f8  placement_agent
--   Jose Aranda    cef8117f-9b42-4dd4-80c3-cfc6fe3efa4b  placement_agent
--   Sophia Castro  2d118e7e-a3c5-43d1-930e-699a13c570e0  resident_services_coordinator
--   Una Waqalala   56e8c703-491b-4d22-98b5-cb982d92dd1a  home_director  (NOT allowed)
--   Nina Johnson   7c46209b-2489-4f63-a2eb-8dacb8e0f1a0  executive_director
--   Troy Johnson   41e48971-5109-4b7f-b81c-02177f6cf06a  app_manager (maps to Nina)
-- Payer aliases: MasterCare Long-Term  70391de7-21d5-4c81-b4b4-7f87b6a7b02b
--                MasterCare Recuperative 4ed10c09-bb96-4097-a3a7-c1602e15a875
-- ─────────────────────────────────────────────────────────────────────────────

create temp table zz_r(seq serial, test text, expected text, actual text) on commit drop;
create temp table zz_f(k text primary key, v text) on commit drop;
grant all on zz_r, zz_f to authenticated, anon;
grant usage on sequence zz_r_seq_seq to authenticated, anon;

-- Run one statement, record the sqlstate or the value. The inner BEGIN/EXCEPTION
-- is a subtransaction, so a refused statement does not abort the run.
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
  ('nina',   '7c46209b-2489-4f63-a2eb-8dacb8e0f1a0'),
  ('troy',   '41e48971-5109-4b7f-b81c-02177f6cf06a'),
  ('leadLT',    gen_random_uuid()::text),
  ('leadLT2',   gen_random_uuid()::text),
  ('leadRecup', gen_random_uuid()::text),
  ('leadNone',  gen_random_uuid()::text);

-- Three test leads, inserted the way the lead form leaves them: the live
-- trg_lead_intake_required trigger needs a Source and a Payer, and lead.status
-- defaults to 'new', which lead_status_check does not allow — so status is
-- explicit. Nothing here changes an existing lead.
insert into public.lead (id, first_name, last_name, date_of_birth, status, source, using_agent, payer_alias_id, payer_not_known)
values
  (pg_temp.f('leadLT')::uuid,    'ZZMcLtTest', 'LongTermOne', date '1931-03-04', 'lead', 'Self', false, pg_temp.f('mclt_alias')::uuid,  false),
  (pg_temp.f('leadLT2')::uuid,   'ZZMcLtTest', 'LongTermTwo', date '1932-04-05', 'lead', 'Self', false, pg_temp.f('mclt_alias')::uuid,  false),
  (pg_temp.f('leadRecup')::uuid, 'ZZMcLtTest', 'Recuperative', date '1933-05-06','lead', 'Self', false, pg_temp.f('recup_alias')::uuid, false),
  (pg_temp.f('leadNone')::uuid,  'ZZMcLtTest', 'NoPayer',     date '1934-06-07', 'lead', 'Self', false, null,                           true);

-- ── structure: RLS on, no policy, no client grant ───────────────────────────
insert into zz_r(test, expected, actual)
select 'S01 ' || t || ': rls on / policies / client grants', 'rls=true policies=0 grants=0',
       'rls=' || c.relrowsecurity::text
       || ' policies=' || (select count(*) from pg_policies p where p.schemaname = 'public' and p.tablename = t)::text
       || ' grants=' || (select count(*) from information_schema.role_table_grants g
                          where g.table_schema = 'public' and g.table_name = t
                            and g.grantee in ('anon', 'authenticated', 'PUBLIC'))::text
from (values ('mc_lt_track'), ('mc_lt_track_event'), ('mc_lt_escalation_rule')) x(t)
join pg_class c on c.relname = x.t
join pg_namespace n on n.oid = c.relnamespace and n.nspname = 'public';

-- ── escalation seed ─────────────────────────────────────────────────────────
insert into zz_r(test, expected, actual)
select 'S02 escalation seed (tier:last_name)', '2:Johnson, 5:Castro, 5:Labella',
       string_agg(e.tier_days || ':' || up.last_name, ', ' order by e.tier_days, up.last_name)
from public.mc_lt_escalation_rule e join public.user_profile up on up.id = e.user_id;

insert into zz_r(test, expected, actual)
select 'S03 Troy is in no escalation tier', 'absent',
       case when exists (select 1 from public.mc_lt_escalation_rule where user_id = pg_temp.f('troy')::uuid)
            then 'PRESENT' else 'absent' end;

-- ── the gate, read as postgres ──────────────────────────────────────────────
insert into zz_r(test, expected, actual)
select 'S04 is_mc_lt_lead: LT / Recup / no-payer', 'true, false, false',
       public.is_mc_lt_lead(pg_temp.f('leadLT')::uuid)::text || ', '
       || public.is_mc_lt_lead(pg_temp.f('leadRecup')::uuid)::text || ', '
       || public.is_mc_lt_lead(pg_temp.f('leadNone')::uuid)::text;

insert into zz_r(test, expected, actual)
values ('S05 mc_lt_stages()', 'verify_eligibility,referral_packet,wrap_packet,approved',
        array_to_string(public.mc_lt_stages(), ',')),
       ('S06 mc_lt_today() is the Pacific date', (now() at time zone 'America/Los_Angeles')::date::text,
        public.mc_lt_today()::text);

-- ── anon has nothing ────────────────────────────────────────────────────────
set local role anon;
select pg_temp.t('A01 anon starts a track', '42501', format('select public.mc_lt_track_start(%L)::text', pg_temp.f('leadLT')));
select pg_temp.t('A02 anon reads a track', '42501', format('select public.mc_lt_track_get(%L)::text', pg_temp.f('leadLT')));
select pg_temp.t('A03 anon selects mc_lt_track', '42501', 'select count(*)::text from public.mc_lt_track');
select pg_temp.t('A04 anon selects mc_lt_track_event', '42501', 'select count(*)::text from public.mc_lt_track_event');
select pg_temp.t('A05 anon selects mc_lt_escalation_rule', '42501', 'select count(*)::text from public.mc_lt_escalation_rule');
select pg_temp.t('A06 anon calls can_use_mc_lt_track', '42501', 'select public.can_use_mc_lt_track()::text');
select pg_temp.t('A07 anon calls is_mc_lt_lead', '42501', format('select public.is_mc_lt_lead(%L)::text', pg_temp.f('leadLT')));
select pg_temp.t('A08 anon calls mc_lt_escalation_targets', '42501', 'select count(*)::text from public.mc_lt_escalation_targets()');
reset role;

-- ── a signed-in user WITHOUT one of the five roles (home_director) ──────────
select pg_temp.as_user(pg_temp.f('hd'));
set local role authenticated;
select pg_temp.t('R01 home_director can_use_mc_lt_track()', 'OK false', 'select public.can_use_mc_lt_track()::text');
select pg_temp.t('R02 home_director starts a track', '42501', format('select public.mc_lt_track_start(%L)::text', pg_temp.f('leadLT')));
select pg_temp.t('R03 home_director reads a track', '42501', format('select public.mc_lt_track_get(%L)::text', pg_temp.f('leadLT')));
select pg_temp.t('R04 home_director logs an attempt', '42501', format('select public.mc_lt_log_attempt(%L, ''called'')::text', pg_temp.f('leadLT')));
select pg_temp.t('R05 home_director records a decision', '42501', format('select public.mc_lt_record_decision(%L, ''referral_accepted'')::text', pg_temp.f('leadLT')));
select pg_temp.t('R06 home_director records the navigator', '42501', format('select public.mc_lt_record_navigator(%L, ''X'')::text', pg_temp.f('leadLT')));
select pg_temp.t('R07 home_director advances a stage', '42501', format('select public.mc_lt_track_advance(%L, ''referral_packet'')::text', pg_temp.f('leadLT')));
select pg_temp.t('R08 home_director reads escalation targets', '42501', 'select count(*)::text from public.mc_lt_escalation_targets()');
select pg_temp.t('R09 home_director selects mc_lt_track', '42501', 'select count(*)::text from public.mc_lt_track');
select pg_temp.t('R10 home_director inserts into mc_lt_track', '42501', format('insert into public.mc_lt_track (lead_id) values (%L) returning id::text', pg_temp.f('leadLT')));
reset role;

-- ── Mike Her (placement_agent): the happy path and every rule ──────────────
select pg_temp.as_user(pg_temp.f('mike'));
set local role authenticated;
select pg_temp.t('P00 placement_agent can_use_mc_lt_track()', 'OK true', 'select public.can_use_mc_lt_track()::text');

-- refuses a lead that is not MasterCare Long-Term
select pg_temp.t('P01 start on a RECUPERATIVE lead', '22023 not on MasterCare Long-Term', format('select public.mc_lt_track_start(%L)::text', pg_temp.f('leadRecup')));
select pg_temp.t('P02 start on a lead with no payer', '22023 not on MasterCare Long-Term', format('select public.mc_lt_track_start(%L)::text', pg_temp.f('leadNone')));
select pg_temp.t('P03 start on a lead id that does not exist', '22023 Lead not found', 'select public.mc_lt_track_start(''00000000-0000-4000-8000-0000000000ff'')::text');

-- dry run writes nothing
select pg_temp.t('P04 start DRY RUN on the LT lead', 'OK true', format('select (public.mc_lt_track_start(%L, true) ->> ''would_create'') ', pg_temp.f('leadLT')));
select pg_temp.t('P05 after the dry run: still no track', 'OK false', format('select (public.mc_lt_track_get(%L) ->> ''exists'')', pg_temp.f('leadLT')));

-- start, and start again (idempotent)
select pg_temp.t('P06 start on the LT lead', 'OK true', format('select (public.mc_lt_track_start(%L) ->> ''created'')', pg_temp.f('leadLT')));
select pg_temp.t('P07 it started at the first stage', 'OK verify_eligibility', format('select (public.mc_lt_track_get(%L) -> ''track'' ->> ''stage'')', pg_temp.f('leadLT')));
select pg_temp.t('P08 start again (idempotent, same row)', 'OK false, same id=true',
  format('select (public.mc_lt_track_start(%L) ->> ''created'') || '', same id='' || ((public.mc_lt_track_start(%L) -> ''track'' ->> ''id'') = (public.mc_lt_track_get(%L) -> ''track'' ->> ''id''))::text',
         pg_temp.f('leadLT'), pg_temp.f('leadLT'), pg_temp.f('leadLT')));

-- the navigator is captured at the wrap_packet stage, not before
select pg_temp.t('P09 navigator at verify_eligibility', '22023 recorded at the Submit Wrap Packet stage', format('select public.mc_lt_record_navigator(%L, ''Pat Navigator'')::text', pg_temp.f('leadLT')));

-- stage moves: forward, one at a time
select pg_temp.t('P10 advance SKIPPING a stage (-> wrap_packet)', '22023 One stage at a time', format('select public.mc_lt_track_advance(%L, ''wrap_packet'')::text', pg_temp.f('leadLT')));
select pg_temp.t('P11 advance to the stage it is already on', '22023 only moves forward', format('select public.mc_lt_track_advance(%L, ''verify_eligibility'')::text', pg_temp.f('leadLT')));
select pg_temp.t('P12 advance to an unknown stage', '22023 Unknown stage', format('select public.mc_lt_track_advance(%L, ''not_a_stage'')::text', pg_temp.f('leadLT')));
select pg_temp.t('P13 advance DRY RUN', 'OK true stage still verify_eligibility', format('select (public.mc_lt_track_advance(%L, ''referral_packet'', true) ->> ''dry_run'') || '' stage still '' || (public.mc_lt_track_get(%L) -> ''track'' ->> ''stage'')', pg_temp.f('leadLT'), pg_temp.f('leadLT')));
select pg_temp.t('P14 advance -> referral_packet', 'OK referral_packet', format('select (public.mc_lt_track_advance(%L, ''referral_packet'') -> ''track'' ->> ''stage'')', pg_temp.f('leadLT')));
select pg_temp.t('P15 leaving verify_eligibility stamped eligibility_checked_by = Mike', 'OK true',
  format('select ((public.mc_lt_track_get(%L) -> ''track'' ->> ''eligibility_checked_by'') = %L)::text', pg_temp.f('leadLT'), pg_temp.f('mike')));
select pg_temp.t('P16 advance BACKWARDS (-> verify_eligibility)', '22023 only moves forward', format('select public.mc_lt_track_advance(%L, ''verify_eligibility'')::text', pg_temp.f('leadLT')));

-- referral accepted needs the packet to have been sent
select pg_temp.t('P17 referral_accepted before the packet was sent', '22023 record the referral packet as sent', format('select public.mc_lt_record_decision(%L, ''referral_accepted'')::text', pg_temp.f('leadLT')));
select pg_temp.t('P18 advance -> wrap_packet', 'OK wrap_packet', format('select (public.mc_lt_track_advance(%L, ''wrap_packet'') -> ''track'' ->> ''stage'')', pg_temp.f('leadLT')));
select pg_temp.t('P19 leaving referral_packet stamped referral_sent_by = Mike', 'OK true',
  format('select ((public.mc_lt_track_get(%L) -> ''track'' ->> ''referral_sent_by'') = %L)::text', pg_temp.f('leadLT'), pg_temp.f('mike')));
select pg_temp.t('P20 placement records referral_accepted', 'OK true', format('select (public.mc_lt_record_decision(%L, ''referral_accepted'') ->> ''ok'')', pg_temp.f('leadLT')));
select pg_temp.t('P21 referral_accepted twice', '23505 already recorded', format('select public.mc_lt_record_decision(%L, ''referral_accepted'')::text', pg_temp.f('leadLT')));

-- the navigator
select pg_temp.t('P22 navigator with no name', '22023 name is required', format('select public.mc_lt_record_navigator(%L, ''   '')::text', pg_temp.f('leadLT')));
select pg_temp.t('P23 navigator with a bad email', '22023 not look like an email', format('select public.mc_lt_record_navigator(%L, ''Pat'', ''916-555-1234'', ''pat-at-example'')::text', pg_temp.f('leadLT')));
select pg_temp.t('P24 navigator recorded', 'OK true', format('select (public.mc_lt_record_navigator(%L, ''Pat Navigator'', ''916-555-1234'', ''pat@mastercareplan.com'') ->> ''first_time'')', pg_temp.f('leadLT')));
select pg_temp.t('P25 navigator again: known_at not moved', 'OK false',
  format('select (public.mc_lt_record_navigator(%L, ''Pat Navigator II'') ->> ''first_time'')', pg_temp.f('leadLT')));

-- approval cannot precede submission; the Approved stage cannot precede approval
select pg_temp.t('P26 wrap_approved before wrap_submitted', '22023 record the Wrap packet as submitted first', format('select public.mc_lt_record_decision(%L, ''wrap_approved'')::text', pg_temp.f('leadLT')));
select pg_temp.t('P27 advance -> approved before the approval', '22023 record the approval first', format('select public.mc_lt_track_advance(%L, ''approved'')::text', pg_temp.f('leadLT')));
select pg_temp.t('P28 decision kind ''maybe''', '22023 Kind must be', format('select public.mc_lt_record_decision(%L, ''maybe'')::text', pg_temp.f('leadLT')));
select pg_temp.t('P29 placement records wrap_submitted', 'OK true', format('select (public.mc_lt_record_decision(%L, ''wrap_submitted'') ->> ''ok'')', pg_temp.f('leadLT')));

-- the attempt log
select pg_temp.t('P30 log an attempt with no note', '22023 Say what the attempt was', format('select public.mc_lt_log_attempt(%L, ''  '')::text', pg_temp.f('leadLT')));
select pg_temp.t('P31 log an attempt DRY RUN', 'OK true', format('select (public.mc_lt_log_attempt(%L, ''Called, left a voicemail'', true) ->> ''dry_run'')', pg_temp.f('leadLT')));
select pg_temp.t('P32 log an attempt', 'OK true', format('select (public.mc_lt_log_attempt(%L, ''Called, left a voicemail'') ->> ''ok'')', pg_temp.f('leadLT')));
select pg_temp.t('P33 log a second attempt', 'OK true', format('select (public.mc_lt_log_attempt(%L, ''Emailed the navigator'') ->> ''ok'')', pg_temp.f('leadLT')));

-- the table itself stays out of reach even for an allowed role
select pg_temp.t('P34 direct SELECT of mc_lt_track', '42501', 'select count(*)::text from public.mc_lt_track');
select pg_temp.t('P35 direct UPDATE of the stage', '42501', format('update public.mc_lt_track set stage = ''approved'' where lead_id = %L returning id::text', pg_temp.f('leadLT')));
select pg_temp.t('P36 direct INSERT of an event', '42501', 'insert into public.mc_lt_track_event (track_id, event_type) values (gen_random_uuid(), ''note'') returning id::text');
select pg_temp.t('P37 direct DELETE of a track', '42501', format('delete from public.mc_lt_track where lead_id = %L returning id::text', pg_temp.f('leadLT')));
select pg_temp.t('P38 direct INSERT into the escalation list', '42501', format('insert into public.mc_lt_escalation_rule (tier_days, user_id) values (2, %L) returning user_id::text', pg_temp.f('mike')));
select pg_temp.t('P39 direct DELETE from the escalation list', '42501', 'delete from public.mc_lt_escalation_rule returning user_id::text');
select pg_temp.t('P40 escalation targets through the accessor', 'OK 3', 'select count(*)::text from public.mc_lt_escalation_targets()');
select pg_temp.t('P41 escalation targets, tier 2', 'OK 1', 'select count(*)::text from public.mc_lt_escalation_targets(2)');
reset role;

-- ── Sophia Castro (RSC): either role may record the decisions ──────────────
select pg_temp.as_user(pg_temp.f('sophia'));
set local role authenticated;
select pg_temp.t('C01 RSC can_use_mc_lt_track()', 'OK true', 'select public.can_use_mc_lt_track()::text');
select pg_temp.t('C02 RSC records wrap_approved (placement submitted it)', 'OK true', format('select (public.mc_lt_record_decision(%L, ''wrap_approved'') ->> ''ok'')', pg_temp.f('leadLT')));
select pg_temp.t('C03 wrap_approved_by = Sophia, wrap_submitted_by = Mike', 'OK true/true',
  format('select ((public.mc_lt_track_get(%L) -> ''track'' ->> ''wrap_approved_by'') = %L)::text || ''/'' || ((public.mc_lt_track_get(%L) -> ''track'' ->> ''wrap_submitted_by'') = %L)::text',
         pg_temp.f('leadLT'), pg_temp.f('sophia'), pg_temp.f('leadLT'), pg_temp.f('mike')));
select pg_temp.t('C04 wrap_approved twice', '23505 already recorded', format('select public.mc_lt_record_decision(%L, ''wrap_approved'')::text', pg_temp.f('leadLT')));
select pg_temp.t('C05 RSC advances -> approved', 'OK approved', format('select (public.mc_lt_track_advance(%L, ''approved'') -> ''track'' ->> ''stage'')', pg_temp.f('leadLT')));
select pg_temp.t('C06 advance past the end', '22023 only moves forward', format('select public.mc_lt_track_advance(%L, ''approved'')::text', pg_temp.f('leadLT')));
select pg_temp.t('C07 every action logged', 'OK 11',
  format('select jsonb_array_length(public.mc_lt_track_get(%L) -> ''events'')::text', pg_temp.f('leadLT')));
-- Counted and sorted, so the assertion does not depend on the order two events
-- written in the same millisecond happen to come back in.
select pg_temp.t('C08 one event per action, by type',
  'OK followup_attempt x2, navigator_captured x2, referral_accepted x1, stage_change x4, wrap_approved x1, wrap_submitted x1',
  format('select string_agg(t || '' x'' || n, '', '' order by t) from (select e ->> ''event_type'' t, count(*) n from jsonb_array_elements(public.mc_lt_track_get(%L) -> ''events'') e group by 1) s', pg_temp.f('leadLT')));
reset role;

-- ── Troy (app_manager): allowed, and his writes are attributed to Nina ─────
select pg_temp.as_user(pg_temp.f('troy'));
set local role authenticated;
select pg_temp.t('E01 app_manager starts the second LT track', 'OK true', format('select (public.mc_lt_track_start(%L) ->> ''created'')', pg_temp.f('leadLT2')));
select pg_temp.t('E02 created_by is the Executive Director seat, not Troy', 'OK nina=true troy=false',
  format('select ''nina='' || ((public.mc_lt_track_get(%L) -> ''track'' ->> ''created_by'') = %L)::text || '' troy='' || ((public.mc_lt_track_get(%L) -> ''track'' ->> ''created_by'') = %L)::text',
         pg_temp.f('leadLT2'), pg_temp.f('nina'), pg_temp.f('leadLT2'), pg_temp.f('troy')));
reset role;

-- ── nothing on the lead side moved ──────────────────────────────────────────
insert into zz_r(test, expected, actual)
select 'Z01 the test leads'' status is untouched (4 rows)', 'lead',
       string_agg(distinct status, ',') from public.lead where first_name = 'ZZMcLtTest';

insert into zz_r(test, expected, actual)
select 'Z02 no task / alert / payout row written this transaction', 'none',
       coalesce(string_agg(relname || '=' || (n_tup_ins + n_tup_upd + n_tup_del)::text, ', ' order by relname), 'none')
from pg_stat_xact_user_tables
where relname in ('task', 'system_alert', 'placement_payout', 'placement_payout_line',
                  'note_follow_up', 'check_register', 'contractor_payment', 'accounting_invoice')
  and (n_tup_ins + n_tup_upd + n_tup_del) > 0;

-- ── report, then ALWAYS roll back ───────────────────────────────────────────
-- Each line is CAPPED so the whole report survives the Supabase MCP's response
-- limit (the Placement Payouts proof had to learn the same lesson). The full
-- expectation for every check is the `expected` argument above; the line prints
-- a verdict plus the first 46 characters of what the database actually said,
-- which is enough to see which rule fired.
--
-- The verdict is mechanical, so a wrong refusal cannot read as a pass:
--   • an expectation that starts with a 5-digit sqlstate (42501 / 22023 / 23505)
--     passes only when the error carries exactly that sqlstate — the free text
--     after it is a note for the reader, never the test;
--   • every other expectation is the value itself and must match EXACTLY.
create function pg_temp.verdict(p_expected text, p_actual text) returns text language sql immutable as $f$
  select case
    when p_expected ~ '^[0-9]{5}' then
      case when left(p_actual, 5) = left(p_expected, 5) then 'PASS' else 'FAIL' end
    else case when btrim(coalesce(p_actual, '')) = btrim(coalesce(p_expected, '')) then 'PASS' else 'FAIL' end
  end;
$f$;

do $$
declare v text; v_pass int; v_fail int; v_read int;  -- v_read kept at 0; every line now has a verdict
begin
  select count(*) filter (where pg_temp.verdict(expected, actual) = 'PASS'),
         count(*) filter (where pg_temp.verdict(expected, actual) = 'FAIL'),
         0
    into v_pass, v_fail, v_read from zz_r;
  select string_agg(
           lpad(seq::text, 3, ' ') || ' ' || pg_temp.verdict(expected, actual) || ' '
           || rpad(left(test, 52), 52) || ' | ' || left(coalesce(actual, '(null)'), 46),
           E'\n' order by seq)
    into v from zz_r;
  raise exception E'\n===== MC-LT TRACK PR1 PROOF (always rolled back) — % PASS, % FAIL =====\n%\n===== end of report =====',
    v_pass, v_fail, v;
end $$;
