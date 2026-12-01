-- ─────────────────────────────────────────────────────────────────────────────
-- Proof for 20261201012000_mc_lt_referral_send.sql. ALWAYS ROLLED BACK.
--
-- HOW TO RUN ON LIVE: paste the migration file's full text, then THIS file, into
-- ONE Supabase MCP execute_sql call (one implicit transaction). The final DO
-- block ends in RAISE EXCEPTION, so the migration, the test leads, the tracks,
-- the log rows and the documents are all rolled back, and the report (one line
-- per check) comes back as the error text. THE MIGRATION IS NOT APPLIED BY THIS.
--
-- Afterwards confirm nothing persisted:
--   select to_regclass('public.mc_lt_send_log');                            -- null
--   select count(*) from pg_proc where proname like 'mc\_lt\_%referral%';   -- 0
--   select count(*) from public.lead where first_name = 'ZZMcLtRef';        -- 0
--
-- NOTHING IS EMAILED: the SQL cannot send mail, and the edge function is not
-- involved. What this proves is the database half of "Proven when": who may
-- write the log, who may read it, the stamp rules, the refusals.
--
-- Seats (live, read 2026-11-18, same as supabase/tests/mc_lt_track):
--   Mike Her       56359539-a9af-4918-92ba-e794e1e776f8  placement_agent
--   Jose Aranda    cef8117f-9b42-4dd4-80c3-cfc6fe3efa4b  placement_agent
--   Sophia Castro  2d118e7e-a3c5-43d1-930e-699a13c570e0  resident_services_coordinator, INACTIVE on 2026-12-01
--                  (the only RSC login on live: so she is used to prove an inactive login is refused, and Nina stands in
--                  for the "second person who resends" and the reader; the RSC role itself is the same list as Nina's)
--   Una Waqalala   56e8c703-491b-4d22-98b5-cb982d92dd1a  home_director  (NOT allowed)
--   Nina Johnson   7c46209b-2489-4f63-a2eb-8dacb8e0f1a0  executive_director
--   Troy Johnson   41e48971-5109-4b7f-b81c-02177f6cf06a  app_manager (maps to Nina)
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
  ('nina',   '7c46209b-2489-4f63-a2eb-8dacb8e0f1a0'),
  ('troy',   '41e48971-5109-4b7f-b81c-02177f6cf06a'),
  ('leadLT',    gen_random_uuid()::text),   -- at Submit Referral Packet, has a referral document
  ('leadEarly', gen_random_uuid()::text),   -- still at Verify Eligibility
  ('leadRecup', gen_random_uuid()::text),   -- MasterCare Recuperative: not on the track
  ('leadMulti', gen_random_uuid()::text),   -- a send that needs 3 emails
  ('docMulti',  gen_random_uuid()::text),
  ('grp3',      gen_random_uuid()::text),
  ('grpA',      gen_random_uuid()::text),
  ('docLT',     gen_random_uuid()::text),
  ('docEarly',  gen_random_uuid()::text),
  ('docWrongType', gen_random_uuid()::text);

insert into public.lead (id, first_name, last_name, date_of_birth, status, source, using_agent, payer_alias_id, payer_not_known)
values
  (pg_temp.f('leadLT')::uuid,    'ZZMcLtRef', 'LongTermOne',  date '1931-03-04', 'lead', 'Self', false, pg_temp.f('mclt_alias')::uuid,  false),
  (pg_temp.f('leadEarly')::uuid, 'ZZMcLtRef', 'LongTermTwo',  date '1932-04-05', 'lead', 'Self', false, pg_temp.f('mclt_alias')::uuid,  false),
  (pg_temp.f('leadRecup')::uuid, 'ZZMcLtRef', 'Recuperative', date '1933-05-06', 'lead', 'Self', false, pg_temp.f('recup_alias')::uuid, false),
  (pg_temp.f('leadMulti')::uuid, 'ZZMcLtRef', 'MultiPart',    date '1935-07-08', 'lead', 'Self', false, pg_temp.f('mclt_alias')::uuid,  false);

insert into public.lead_document (id, lead_id, document_type, document_name, file_url, uploaded_at)
values
  (pg_temp.f('docLT')::uuid,        pg_temp.f('leadLT')::uuid,    'mc_referral', 'referral.pdf', 'https://example.invalid/referral.pdf', now()),
  (pg_temp.f('docEarly')::uuid,     pg_temp.f('leadEarly')::uuid, 'mc_referral', 'referral.pdf', 'https://example.invalid/referral2.pdf', now()),
  (pg_temp.f('docWrongType')::uuid, pg_temp.f('leadLT')::uuid,    'h_and_p',     'hp.pdf',       'https://example.invalid/hp.pdf', now()),
  (pg_temp.f('docMulti')::uuid,     pg_temp.f('leadMulti')::uuid, 'mc_referral', 'referral.pdf', 'https://example.invalid/referral3.pdf', now());

-- one wrapper over the 19-argument writer so each check reads as one line. A call with no group id is its own
-- one-email send (a fresh group each time); the multi-part checks pass a group id and a part number.
create function pg_temp.sendp(p_actor text, p_lead text, p_doc text, p_test boolean, p_resend boolean, p_dry boolean,
                              p_group text, p_part int, p_parts int,
                              p_to text default 'notification@mastercareplan.com', p_body text default 'Hello')
returns jsonb language sql as $f$
  select public.mc_lt_record_referral_send(
    p_lead::uuid, nullif(p_actor, '')::uuid, p_to,
    case when p_test then '{}'::text[] else array['senioradvisors@inbox.sacseniorcarecrm.com','residentservices@inbox.sacseniorcarecrm.com'] end,
    'senioradvisors@inbox.sacseniorcarecrm.com', 'MC REFERRAL PACKET - ZZMCLTREF LONGTERMONE', p_body, 'a note',
    array[p_doc::uuid], array['referral.pdf'], 're_proof', p_test, p_resend,
    'notification@mastercareplan.com', array['senioradvisors@inbox.sacseniorcarecrm.com','residentservices@inbox.sacseniorcarecrm.com'],
    p_group::uuid, p_part, p_parts, p_dry)
$f$;
create function pg_temp.send(p_actor text, p_lead text, p_doc text, p_test boolean, p_resend boolean, p_dry boolean,
                             p_to text default 'notification@mastercareplan.com', p_body text default 'Hello')
returns jsonb language sql as $f$
  select pg_temp.sendp(p_actor, p_lead, p_doc, p_test, p_resend, p_dry, gen_random_uuid()::text, 1, 1, p_to, p_body)
$f$;

-- ── set up two tracks the way a user does (as the placement agent) ──────────
select pg_temp.as_user(pg_temp.f('mike'));
set local role authenticated;
select pg_temp.t('P01 start track: LT lead', 'OK true', format('select (public.mc_lt_track_start(%L)->>''ok'')', pg_temp.f('leadLT')));
select pg_temp.t('P02 start track: early lead', 'OK true', format('select (public.mc_lt_track_start(%L)->>''ok'')', pg_temp.f('leadEarly')));
select pg_temp.t('P02b start track: multi-part lead', 'OK true', format('select (public.mc_lt_track_start(%L)->>''ok'')', pg_temp.f('leadMulti')));
select pg_temp.t('P03b advance multi-part lead to Submit Referral Packet', 'OK true', format('select (public.mc_lt_track_advance(%L, ''referral_packet'')->>''ok'')', pg_temp.f('leadMulti')));
select pg_temp.t('P03 advance LT to Submit Referral Packet', 'OK true', format('select (public.mc_lt_track_advance(%L, ''referral_packet'')->>''ok'')', pg_temp.f('leadLT')));
reset role;

-- ── structure ───────────────────────────────────────────────────────────────
insert into zz_r(test, expected, actual)
select 'S01 mc_lt_send_log: rls on / policies / client grants', 'rls=true policies=0 grants=0',
       'rls=' || c.relrowsecurity::text
       || ' policies=' || (select count(*) from pg_policies p where p.schemaname = 'public' and p.tablename = 'mc_lt_send_log')::text
       || ' grants=' || (select count(*) from information_schema.role_table_grants g
                          where g.table_schema = 'public' and g.table_name = 'mc_lt_send_log'
                            and g.grantee in ('anon', 'authenticated', 'PUBLIC'))::text
from pg_class c join pg_namespace n on n.oid = c.relnamespace and n.nspname = 'public' where c.relname = 'mc_lt_send_log';

insert into zz_r(test, expected, actual)
select 'S02 writer EXECUTE: anon / authenticated / service_role', 'anon=false authenticated=false service_role=true',
       'anon=' || has_function_privilege('anon', f, 'execute')::text
       || ' authenticated=' || has_function_privilege('authenticated', f, 'execute')::text
       || ' service_role=' || has_function_privilege('service_role', f, 'execute')::text
from (select p.oid::regprocedure as f from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where n.nspname = 'public' and p.proname = 'mc_lt_record_referral_send') x;

insert into zz_r(test, expected, actual)
select 'S03 reader EXECUTE: anon / authenticated', 'anon=false authenticated=true',
       'anon=' || has_function_privilege('anon', 'public.mc_lt_send_log_list(uuid)', 'execute')::text
       || ' authenticated=' || has_function_privilege('authenticated', 'public.mc_lt_send_log_list(uuid)', 'execute')::text;

insert into zz_r(test, expected, actual)
select 'S04 helper mc_lt_actor_can_use EXECUTE: authenticated', 'false',
       has_function_privilege('authenticated', 'public.mc_lt_actor_can_use(uuid)', 'execute')::text;

insert into zz_r(test, expected, actual)
select 'S05 event type check allows referral_sent and keeps the old ones', 'true',
       (pg_get_constraintdef(oid) like '%referral_sent%' and pg_get_constraintdef(oid) like '%wrap_approved%'
        and pg_get_constraintdef(oid) like '%stage_change%')::text
from pg_constraint where conname = 'mc_lt_track_event_type_check';

-- ── anon has nothing ────────────────────────────────────────────────────────
set local role anon;
select pg_temp.t('A01 anon calls the writer', '42501', format('select pg_temp.send(%L, %L, %L, false, false, true)::text', pg_temp.f('mike'), pg_temp.f('leadLT'), pg_temp.f('docLT')));
select pg_temp.t('A02 anon calls the reader', '42501', format('select public.mc_lt_send_log_list(%L)::text', pg_temp.f('leadLT')));
select pg_temp.t('A03 anon selects the log', '42501', 'select count(*)::text from public.mc_lt_send_log');
reset role;

-- ── a placement agent (allowed on the track) CANNOT call the writer ─────────
select pg_temp.as_user(pg_temp.f('mike'));
set local role authenticated;
select pg_temp.t('B01 placement_agent calls the writer directly (dry run)', '42501', format('select pg_temp.send(%L, %L, %L, false, false, true)::text', pg_temp.f('mike'), pg_temp.f('leadLT'), pg_temp.f('docLT')));
select pg_temp.t('B02 placement_agent calls the writer directly (real)', '42501', format('select pg_temp.send(%L, %L, %L, false, false, false)::text', pg_temp.f('mike'), pg_temp.f('leadLT'), pg_temp.f('docLT')));
select pg_temp.t('B03 placement_agent selects the log table', '42501', 'select count(*)::text from public.mc_lt_send_log');
select pg_temp.t('B04 placement_agent calls the helper', '42501', format('select public.mc_lt_actor_can_use(%L)::text', pg_temp.f('mike')));
select pg_temp.t('B05 placement_agent reads the (empty) log through the reader', 'OK 0', format('select jsonb_array_length(public.mc_lt_send_log_list(%L)->''sends'')::text', pg_temp.f('leadLT')));
reset role;

-- ── the service role: what the edge function does ───────────────────────────
set local role service_role;
select pg_temp.t('W01 dry run for a placement agent', 'OK true', format('select (pg_temp.send(%L, %L, %L, false, false, true)->>''dry_run'')', pg_temp.f('mike'), pg_temp.f('leadLT'), pg_temp.f('docLT')));
select pg_temp.t('W02 dry run for Jose (the other placement agent)', 'OK true', format('select (pg_temp.send(%L, %L, %L, false, false, true)->>''ok'')', pg_temp.f('jose'), pg_temp.f('leadLT'), pg_temp.f('docLT')));
reset role;

insert into zz_r(test, expected, actual)
select 'W03 the dry runs wrote nothing', 'log=0 stamp=null events=0',
       'log=' || (select count(*) from public.mc_lt_send_log where lead_id = pg_temp.f('leadLT')::uuid)::text
       || ' stamp=' || coalesce((select referral_sent_at::text from public.mc_lt_track where lead_id = pg_temp.f('leadLT')::uuid), 'null')
       || ' events=' || (select count(*) from public.mc_lt_track_event e join public.mc_lt_track t on t.id = e.track_id
                          where t.lead_id = pg_temp.f('leadLT')::uuid and e.event_type = 'referral_sent')::text;

set local role service_role;
-- the OWNER's test send: Troy is mapped to the Executive Director seat (Nina)
select pg_temp.t('W04 owner TEST send stamps the track', 'OK true', format('select (pg_temp.send(%L, %L, %L, true, false, false)->>''stamped'')', pg_temp.f('troy'), pg_temp.f('leadLT'), pg_temp.f('docLT')));
reset role;
insert into zz_r(test, expected, actual)
select 'W05 test send: log row, stamp, who (Troy -> Nina), event', 'log=1 test=true stamp_by_nina=true event=1',
       'log=' || (select count(*) from public.mc_lt_send_log where lead_id = pg_temp.f('leadLT')::uuid)::text
       || ' test=' || (select bool_and(test_mode) from public.mc_lt_send_log where lead_id = pg_temp.f('leadLT')::uuid)::text
       || ' stamp_by_nina=' || (select (referral_sent_by = pg_temp.f('nina')::uuid and referral_sent_at is not null)
                                  from public.mc_lt_track where lead_id = pg_temp.f('leadLT')::uuid)::text
       || ' event=' || (select count(*) from public.mc_lt_track_event e join public.mc_lt_track t on t.id = e.track_id
                         where t.lead_id = pg_temp.f('leadLT')::uuid and e.event_type = 'referral_sent')::text;

-- a test send is not "already sent": the first REAL send needs no Resend and takes over the stamp
set local role service_role;
select pg_temp.t('W06 first REAL send (placement agent), no Resend needed', 'OK false', format('select (pg_temp.send(%L, %L, %L, false, false, false)->>''is_resend'')', pg_temp.f('mike'), pg_temp.f('leadLT'), pg_temp.f('docLT')));
reset role;
insert into zz_r(test, expected, actual)
select 'W07 the real send replaced the TEST stamp: who is Mike now', 'true',
       (select (referral_sent_by = pg_temp.f('mike')::uuid)::text from public.mc_lt_track where lead_id = pg_temp.f('leadLT')::uuid);

set local role service_role;
select pg_temp.t('W08 a second real send without Resend is refused', '23505', format('select pg_temp.send(%L, %L, %L, false, false, false)::text', pg_temp.f('mike'), pg_temp.f('leadLT'), pg_temp.f('docLT')));
select pg_temp.t('W09 with Resend (by a second executive) it is logged as a resend', 'OK true', format('select (pg_temp.send(%L, %L, %L, false, true, false)->>''is_resend'')', pg_temp.f('nina'), pg_temp.f('leadLT'), pg_temp.f('docLT')));
select pg_temp.t('W10 a later TEST send is allowed', 'OK false', format('select (pg_temp.send(%L, %L, %L, true, false, false)->>''stamped'')', pg_temp.f('troy'), pg_temp.f('leadLT'), pg_temp.f('docLT')));
reset role;
insert into zz_r(test, expected, actual)
select 'W11 the stamp stayed Mike; 4 log rows (2 test, 2 real, 1 resend)', 'by_mike=true rows=4 real=2 resend=1',
       'by_mike=' || (select (referral_sent_by = pg_temp.f('mike')::uuid)::text from public.mc_lt_track where lead_id = pg_temp.f('leadLT')::uuid)
       || ' rows=' || (select count(*) from public.mc_lt_send_log where lead_id = pg_temp.f('leadLT')::uuid)::text
       || ' real=' || (select count(*) from public.mc_lt_send_log where lead_id = pg_temp.f('leadLT')::uuid and not test_mode)::text
       || ' resend=' || (select count(*) from public.mc_lt_send_log where lead_id = pg_temp.f('leadLT')::uuid and is_resend)::text;

-- ── refusals ────────────────────────────────────────────────────────────────
set local role service_role;
select pg_temp.t('X01 home_director (not a track role) as the actor', '42501', format('select pg_temp.send(%L, %L, %L, false, true, true)::text', pg_temp.f('hd'), pg_temp.f('leadLT'), pg_temp.f('docLT')));
select pg_temp.t('X02 no actor at all', '42501', format('select pg_temp.send(%L, %L, %L, false, true, true)::text', '', pg_temp.f('leadLT'), pg_temp.f('docLT')));
select pg_temp.t('X03 a lead that is not MasterCare Long-Term', '22023', format('select pg_temp.send(%L, %L, %L, false, true, true)::text', pg_temp.f('mike'), pg_temp.f('leadRecup'), pg_temp.f('docLT')));
select pg_temp.t('X04 a track still at Verify Eligibility', '22023', format('select pg_temp.send(%L, %L, %L, false, true, true)::text', pg_temp.f('mike'), pg_temp.f('leadEarly'), pg_temp.f('docEarly')));
select pg_temp.t('X05 another lead''s document', '22023', format('select pg_temp.send(%L, %L, %L, false, true, true)::text', pg_temp.f('mike'), pg_temp.f('leadLT'), pg_temp.f('docEarly')));
select pg_temp.t('X06 a document that is not an mc_referral', '22023', format('select pg_temp.send(%L, %L, %L, false, true, true)::text', pg_temp.f('mike'), pg_temp.f('leadLT'), pg_temp.f('docWrongType')));
select pg_temp.t('X07 an empty body', '22023', format('select pg_temp.send(%L, %L, %L, false, true, true, %L, %L)::text', pg_temp.f('mike'), pg_temp.f('leadLT'), pg_temp.f('docLT'), 'x@y.com', '  '));
select pg_temp.t('X08 an empty recipient', '22023', format('select pg_temp.send(%L, %L, %L, false, true, true, %L)::text', pg_temp.f('mike'), pg_temp.f('leadLT'), pg_temp.f('docLT'), ' '));
select pg_temp.t('X10 an INACTIVE login (Sophia, the RSC) as the actor', '42501', format('select pg_temp.send(%L, %L, %L, false, true, true)::text', pg_temp.f('sophia'), pg_temp.f('leadLT'), pg_temp.f('docLT')));
select pg_temp.t('X09 an unknown lead', '22023', format('select pg_temp.send(%L, %L, %L, false, true, true)::text', pg_temp.f('mike'), gen_random_uuid()::text, pg_temp.f('docLT')));
reset role;

-- ── a send that needs 3 emails: stamp only after ALL parts ──────────────────
set local role service_role;
select pg_temp.t('M01 part 1 of 3 (real): logged, not stamped', 'OK false', format('select (pg_temp.sendp(%L, %L, %L, false, false, false, %L, 1, 3)->>''stamped'')', pg_temp.f('mike'), pg_temp.f('leadMulti'), pg_temp.f('docMulti'), pg_temp.f('grp3')));
select pg_temp.t('M02 part 3 before part 2 is refused', '22023', format('select pg_temp.sendp(%L, %L, %L, false, false, true, %L, 3, 3)::text', pg_temp.f('mike'), pg_temp.f('leadMulti'), pg_temp.f('docMulti'), pg_temp.f('grp3')));
select pg_temp.t('M03 part 1 again is refused (already recorded)', '22023', format('select pg_temp.sendp(%L, %L, %L, false, false, true, %L, 1, 3)::text', pg_temp.f('mike'), pg_temp.f('leadMulti'), pg_temp.f('docMulti'), pg_temp.f('grp3')));
select pg_temp.t('M04 part 2 claiming "of 2" disagrees with the group', '22023', format('select pg_temp.sendp(%L, %L, %L, false, false, true, %L, 2, 2)::text', pg_temp.f('mike'), pg_temp.f('leadMulti'), pg_temp.f('docMulti'), pg_temp.f('grp3')));
select pg_temp.t('M05 a TEST part cannot join a real group', '22023', format('select pg_temp.sendp(%L, %L, %L, true, false, true, %L, 2, 3)::text', pg_temp.f('troy'), pg_temp.f('leadMulti'), pg_temp.f('docMulti'), pg_temp.f('grp3')));
select pg_temp.t('M06 part 2 of 3: logged, not stamped', 'OK false', format('select (pg_temp.sendp(%L, %L, %L, false, false, false, %L, 2, 3)->>''stamped'')', pg_temp.f('mike'), pg_temp.f('leadMulti'), pg_temp.f('docMulti'), pg_temp.f('grp3')));
reset role;
insert into zz_r(test, expected, actual)
select 'M07 after 2 of 3 parts: 2 rows logged, track NOT stamped, 2 events', 'rows=2 stamp=null events=2',
       'rows=' || (select count(*) from public.mc_lt_send_log where lead_id = pg_temp.f('leadMulti')::uuid)::text
       || ' stamp=' || coalesce((select referral_sent_at::text from public.mc_lt_track where lead_id = pg_temp.f('leadMulti')::uuid), 'null')
       || ' events=' || (select count(*) from public.mc_lt_track_event e join public.mc_lt_track t on t.id = e.track_id
                          where t.lead_id = pg_temp.f('leadMulti')::uuid and e.event_type = 'referral_sent')::text;
set local role service_role;
-- an unfinished send is not "already sent": a different one-email send may start without Resend (then is abandoned below)
select pg_temp.t('M08 an unfinished group does not count as already sent', 'OK false', format('select (pg_temp.sendp(%L, %L, %L, false, false, true, %L, 1, 2)->>''is_resend'')', pg_temp.f('mike'), pg_temp.f('leadMulti'), pg_temp.f('docMulti'), pg_temp.f('grpA')));
select pg_temp.t('M09 part 3 of 3 (the last): stamps', 'OK true', format('select (pg_temp.sendp(%L, %L, %L, false, false, false, %L, 3, 3)->>''stamped'')', pg_temp.f('jose'), pg_temp.f('leadMulti'), pg_temp.f('docMulti'), pg_temp.f('grp3')));
reset role;
insert into zz_r(test, expected, actual)
select 'M10 all 3 parts logged, stamped by the LAST part''s sender (Jose), 3 events', 'rows=3 stamp_by_jose=true events=3',
       'rows=' || (select count(*) from public.mc_lt_send_log where lead_id = pg_temp.f('leadMulti')::uuid)::text
       || ' stamp_by_jose=' || (select (referral_sent_by = pg_temp.f('jose')::uuid and referral_sent_at is not null)
                                  from public.mc_lt_track where lead_id = pg_temp.f('leadMulti')::uuid)::text
       || ' events=' || (select count(*) from public.mc_lt_track_event e join public.mc_lt_track t on t.id = e.track_id
                          where t.lead_id = pg_temp.f('leadMulti')::uuid and e.event_type = 'referral_sent')::text;
set local role service_role;
select pg_temp.t('M11 once all parts are in, a new real send needs Resend', '23505', format('select pg_temp.sendp(%L, %L, %L, false, false, true, gen_random_uuid()::text, 1, 1)::text', pg_temp.f('mike'), pg_temp.f('leadMulti'), pg_temp.f('docMulti')));
reset role;

-- ── the reader (what the card calls) ────────────────────────────────────────
select pg_temp.as_user(pg_temp.f('nina'));
set local role authenticated;
select pg_temp.t('R01 an executive reads the log: 4 rows', 'OK 4', format('select jsonb_array_length(public.mc_lt_send_log_list(%L)->''sends'')::text', pg_temp.f('leadLT')));
select pg_temp.t('R02 the newest row is first, and carries the body and the document name', 'OK true', format('select (((public.mc_lt_send_log_list(%L)->''sends'')->0->>''body_text'') is not null and ((public.mc_lt_send_log_list(%L)->''sends'')->0->''document_names''->>0) = ''referral.pdf'')::text', pg_temp.f('leadLT'), pg_temp.f('leadLT')));
select pg_temp.t('R02b the log rows carry send_group, part_no and part_count', 'OK true', format('select ((public.mc_lt_send_log_list(%L)->''sends'')->0->>''part_count'' = ''3'' and (public.mc_lt_send_log_list(%L)->''sends'')->0->>''send_group'' is not null)::text', pg_temp.f('leadMulti'), pg_temp.f('leadMulti')));
select pg_temp.t('R03 reading a Recuperative lead''s log', '22023', format('select public.mc_lt_send_log_list(%L)::text', pg_temp.f('leadRecup')));
reset role;

select pg_temp.as_user(pg_temp.f('hd'));
set local role authenticated;
select pg_temp.t('R04 home_director reads the log', '42501', format('select public.mc_lt_send_log_list(%L)::text', pg_temp.f('leadLT')));
reset role;

-- ── nothing else moved ──────────────────────────────────────────────────────
insert into zz_r(test, expected, actual)
select 'Z01 lead status and track stage untouched', 'lead,referral_packet',
       (select string_agg(distinct status, ',') from public.lead where id = pg_temp.f('leadLT')::uuid) || ','
       || (select stage from public.mc_lt_track where lead_id = pg_temp.f('leadLT')::uuid);

insert into zz_r(test, expected, actual)
select 'Z02 no task / alert / payout / payment row written this transaction', 'none',
       coalesce(string_agg(relname || '=' || (n_tup_ins + n_tup_upd + n_tup_del)::text, ', ' order by relname), 'none')
from pg_stat_xact_user_tables
where relname in ('task', 'system_alert', 'placement_payout', 'placement_payout_line',
                  'note_follow_up', 'check_register', 'contractor_payment', 'accounting_invoice',
                  'communication_thread', 'communication_message')
  and (n_tup_ins + n_tup_upd + n_tup_del) > 0;

-- ── report, then ALWAYS roll back ───────────────────────────────────────────
-- The verdict is mechanical: an expectation that starts with a 5-digit sqlstate
-- passes only when the error carries exactly that sqlstate; every other
-- expectation is the value itself and must match EXACTLY.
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
  raise exception E'\n===== MC-LT REFERRAL SEND PROOF (always rolled back) — % PASS, % FAIL =====\n%\n===== end of report =====',
    v_pass, v_fail, v;
end $$;
