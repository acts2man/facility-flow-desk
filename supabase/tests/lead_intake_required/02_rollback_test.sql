-- PART 2 of 2 — behaviour of 20261115230000_lead_intake_required.sql.
-- Runs AFTER 01_before.sql and the migration, inside the caller's transaction,
-- which must end in ROLLBACK (see 01_before.sql for the live recipe). Every row
-- this file writes is rolled back with it.
--
-- Covers: (a) a new lead needs Source + (Payer or "Not known yet"), enforced in
-- the database; (b) the ten sources (incl. new 'Care First'); (c) outside-
-- company vs no-fee fee rules; (e) payer_not_known; (f) one audit_log row per
-- changing statement, actor via effective_actor_uuid(), audit failure never
-- blocks the save; (g) legacy leads still save unchanged; and that the existing
-- leads were not touched by the migration.
\set ON_ERROR_STOP on

create temp table zz_r (seq serial, test text, result text);

create function pg_temp.ok(p_test text) returns void language plpgsql as $f$
begin insert into zz_r (test, result) values (p_test, 'PASS'); raise notice 'PASS: %', p_test; end $f$;

create function pg_temp.must(p_test text, p_cond boolean) returns void language plpgsql as $f$
begin
  if p_cond is not true then raise exception 'FAIL: %', p_test; end if;
  perform pg_temp.ok(p_test);
end $f$;

-- The statement must be refused with a check_violation carrying this hint.
create function pg_temp.refused(p_test text, p_sql text, p_hint text default null) returns void language plpgsql as $f$
declare v_hint text;
begin
  begin
    execute p_sql;
  exception when check_violation then
    get stacked diagnostics v_hint = pg_exception_hint;
    if sqlerrm like '%lead_status_check%' or v_hint = 'duplicate_person' then
      raise exception 'FAIL: % was refused for an unrelated reason: %', p_test, sqlerrm;
    end if;
    if p_hint is not null and v_hint is distinct from p_hint then
      raise exception 'FAIL: % refused with hint % (expected %)', p_test, v_hint, p_hint;
    end if;
    perform pg_temp.ok('refused: ' || p_test);
    return;
  end;
  raise exception 'FAIL: accepted but should be refused: %', p_test;
end $f$;

create function pg_temp.accepted(p_test text, p_sql text) returns void language plpgsql as $f$
begin execute p_sql; perform pg_temp.ok('accepted: ' || p_test); end $f$;

create function pg_temp.audit_rows(p_lead uuid) returns int language sql as $f$
  select count(*)::int from public.audit_log where entity_type = 'lead' and entity_id = p_lead::text
     and notes like 'Lead intake%' $f$;

-- Real rows to exercise (fixture and live alike): a legacy-source lead, another
-- legacy-source lead, a lead with no payer, a lead with no source.
do $$ begin
  perform set_config('zz.payer', (select id::text from public.payer_alias order by id limit 1), false);
  perform set_config('zz.leg',   (select id::text from public.lead where source = 'referral' order by id limit 1), false);
  perform set_config('zz.leg2',  (select id::text from public.lead where source in ('agency', 'website') order by id limit 1), false);
  perform set_config('zz.nopay', (select id::text from public.lead where payer_alias_id is null order by id limit 1), false);
  perform set_config('zz.nosrc', (select id::text from public.lead where source is null order by id limit 1), false);
  perform set_config('zz.leg_before', (select source || '/' || coalesce(assigned_agent, '') from public.lead where id = current_setting('zz.leg')::uuid), false);
  if current_setting('zz.leg') = '' or current_setting('zz.leg2') = '' or current_setting('zz.nopay') = '' or current_setting('zz.nosrc') = '' then
    raise exception 'FAIL: test setup needs a legacy-source lead, a second legacy lead, a lead without a payer and a lead without a source';
  end if;
end $$;

-- ═══ 0. Existing leads were not touched by the migration ═══════════════════
select pg_temp.must('existing leads: same row versions and contents as before the migration',
  (select count(*) from zz_before) = (select count(*) from zz_before b join public.lead l using (id)
     where l.xmin::text = b.xmin_txt and md5((to_jsonb(l) - 'payer_not_known')::text) = b.h)
  and (select count(*) from zz_before) = (select count(*) from public.lead));
select pg_temp.must('existing leads: payer_not_known is false on every one',
  not exists (select 1 from public.lead where payer_not_known));
select pg_temp.must('migration wrote no audit_log row for any lead',
  (select count(*) from public.audit_log where entity_type = 'lead') = (select n from zz_audit_before));
select pg_temp.must('lead_source_check still allows every legacy value',
  (select pg_get_constraintdef(oid) from pg_constraint where conname = 'lead_source_check' and conrelid = 'public.lead'::regclass)
    ~ 'referral.*website.*agency.*Caseworker.*Family');

-- ═══ (a) Required Source and Payer on a NEW lead ═══════════════════════════
select pg_temp.refused('no Source at all',
  $q$ insert into public.lead (status, first_name, last_name, payer_not_known) values ('lead', 'Zz','NoSource', true) $q$, 'lead_source_required');
select pg_temp.refused('blank Source',
  $q$ insert into public.lead (status, first_name, last_name, source, payer_not_known) values ('lead', 'Zz','Blank', '  ', true) $q$, 'lead_source_required');
select pg_temp.refused('Source but neither a payer nor "Not known yet"',
  $q$ insert into public.lead (status, first_name, last_name, source) values ('lead', 'Zz','NoPayer', 'MasterCare') $q$, 'lead_payer_required');
select pg_temp.refused('legacy Source on a new lead (referral)',
  $q$ insert into public.lead (status, first_name, last_name, source, payer_not_known) values ('lead', 'Zz','Legacy', 'referral', true) $q$, 'lead_source_not_allowed');
select pg_temp.refused('legacy Source on a new lead (Family)',
  $q$ insert into public.lead (status, first_name, last_name, source, payer_not_known) values ('lead', 'Zz','Legacy', 'Family', true) $q$, 'lead_source_not_allowed');
select pg_temp.refused('unknown Source',
  $q$ insert into public.lead (status, first_name, last_name, source, payer_not_known) values ('lead', 'Zz','Unknown', 'Craigslist', true) $q$);
select pg_temp.accepted('Source + chosen payer',
  format($q$ insert into public.lead (status, first_name, last_name, source, payer_alias_id) values ('lead', 'Zz','PayerOk', 'MasterCare', %L) $q$, current_setting('zz.payer')));
select pg_temp.accepted('Source + "Not known yet"',
  $q$ insert into public.lead (status, first_name, last_name, source, payer_not_known) values ('lead', 'Zz','UnknownOk', 'MasterCare', true) $q$);

-- ═══ (e) payer_not_known ══════════════════════════════════════════════════
select pg_temp.refused('"Not known yet" together with a chosen payer',
  format($q$ insert into public.lead (status, first_name, last_name, source, payer_alias_id, payer_not_known) values ('lead', 'Zz','Both', 'MasterCare', %L, true) $q$, current_setting('zz.payer')));
select pg_temp.refused('setting "Not known yet" on a lead that has a payer',
  format($q$ update public.lead set payer_not_known = true where first_name = 'Zz' and last_name = 'PayerOk' and payer_alias_id = %L $q$, current_setting('zz.payer')));
select pg_temp.accepted('setting "Not known yet" on an existing lead with no payer',
  format($q$ update public.lead set payer_not_known = true where id = %L $q$, current_setting('zz.nopay')));

-- ═══ (b) The ten sources and (c) the fee rules ════════════════════════════
-- No outside fee: using_agent false, no fee fields.
select pg_temp.accepted('no-fee source ' || s,
  format($q$ insert into public.lead (status, first_name, last_name, source, payer_not_known) values ('lead', 'Zz', %L, %L, true) $q$, 'NF ' || s, s))
from unnest(array['MasterCare','Self','walk_in']) s;
-- Outside company: using_agent true.
select pg_temp.accepted('outside-company source ' || s,
  format($q$ insert into public.lead (status, first_name, last_name, source, source_other, payer_not_known, using_agent)
            values ('lead', 'Zz', %L, %L, %L, true, true) $q$, 'OC ' || s, s, case when s = 'other' then 'Church' end))
from unnest(array['Pearl''s Placements','All About Seniors','My Heart for Seniors (Judith)','APFM','Caring.com','Care First','other']) s;
select pg_temp.refused('outside-company source without using_agent',
  $q$ insert into public.lead (status, first_name, last_name, source, payer_not_known) values ('lead', 'Zz','OC off', 'Pearl''s Placements', true) $q$, 'lead_outside_requires_agent');
select pg_temp.refused('Care First without using_agent',
  $q$ insert into public.lead (status, first_name, last_name, source, payer_not_known) values ('lead', 'Zz','CF off', 'Care First', true) $q$, 'lead_outside_requires_agent');
select pg_temp.refused('no-fee source with using_agent',
  $q$ insert into public.lead (status, first_name, last_name, source, payer_not_known, using_agent) values ('lead', 'Zz','NF on', 'MasterCare', true, true) $q$, 'lead_no_fee_source');
select pg_temp.refused('no-fee source carrying a fee type',
  $q$ insert into public.lead (status, first_name, last_name, source, payer_not_known, using_agent, agent_payment_type) values ('lead', 'Zz','NF fee', 'Self', true, true, 'per_contract') $q$, 'lead_no_fee_source');
select pg_temp.accepted('outside company, "As per agreement" (per_contract)',
  $q$ insert into public.lead (status, first_name, last_name, source, payer_not_known, using_agent, agent_payment_type) values ('lead', 'Zz','Fee A', 'Pearl''s Placements', true, true, 'per_contract') $q$);
select pg_temp.accepted('outside company, "Specific amount" with an amount (other)',
  $q$ insert into public.lead (status, first_name, last_name, source, payer_not_known, using_agent, agent_payment_type, agent_payment_amount) values ('lead', 'Zz','Fee B', 'APFM', true, true, 'other', 250.50) $q$);
select pg_temp.refused('amount with "As per agreement"',
  $q$ insert into public.lead (status, first_name, last_name, source, payer_not_known, using_agent, agent_payment_type, agent_payment_amount) values ('lead', 'Zz','Fee C', 'APFM', true, true, 'per_contract', 100) $q$);

-- ═══ (f) Audit: ONE row per changing statement ═════════════════════════════
do $$
declare
  v_id uuid; v_before int; v_actor uuid;
  v_row record; v_ch jsonb;
begin
  -- A real, non-remapped login (fixture: Pat; live: the first such profile).
  select id into v_actor from public.user_profile
   where email is not null and public.effective_actor_uuid(id) = id order by id limit 1;
  perform set_config('request.jwt.claim.sub', v_actor::text, true);

  -- INSERT writes one row.
  insert into public.lead (status, first_name, last_name, source, payer_not_known, using_agent)
    values ('lead', 'Zz','Audited','Pearl''s Placements', true, true) returning id into v_id;
  perform pg_temp.must('audit: a new lead writes exactly one row', pg_temp.audit_rows(v_id) = 1);

  -- Source only -> one row, old/new recorded.
  update public.lead set source = 'APFM' where id = v_id;
  perform pg_temp.must('audit: a source change writes one more row', pg_temp.audit_rows(v_id) = 2);
  select field_changes into v_ch from public.audit_log
   where entity_type = 'lead' and entity_id = v_id::text
     and field_changes -> 'source' ->> 'old' = 'Pearl''s Placements';
  perform pg_temp.must('audit: field_changes holds old and new source',
    v_ch -> 'source' ->> 'old' = 'Pearl''s Placements' and v_ch -> 'source' ->> 'new' = 'APFM'
    and (select count(*) from jsonb_object_keys(v_ch)) = 1);

  -- Payer + fee choice + advisor in ONE statement -> ONE row with three fields.
  v_before := pg_temp.audit_rows(v_id);
  update public.lead set payer_not_known = false, payer_alias_id = current_setting('zz.payer')::uuid,
         agent_payment_type = 'per_contract', assigned_agent = 'Mike Her' where id = v_id;
  perform pg_temp.must('audit: payer + fee + advisor in one save write ONE row', pg_temp.audit_rows(v_id) = v_before + 1);
  select field_changes into v_ch from public.audit_log
   where entity_type = 'lead' and entity_id = v_id::text
     and field_changes -> 'assigned_agent' ->> 'new' = 'Mike Her';
  perform pg_temp.must('audit: that row lists all four changed fields',
    v_ch ? 'payer_alias_id' and v_ch ? 'payer_not_known' and v_ch ? 'agent_payment_type' and v_ch ? 'assigned_agent'
    and (select count(*) from jsonb_object_keys(v_ch)) = 4);

  -- Advisor only.
  v_before := pg_temp.audit_rows(v_id);
  update public.lead set assigned_agent = 'Jose Aranda' where id = v_id;
  perform pg_temp.must('audit: an advisor change writes one row', pg_temp.audit_rows(v_id) = v_before + 1);

  -- Nothing tracked changed -> no row (unrelated column, and same value re-saved).
  v_before := pg_temp.audit_rows(v_id);
  update public.lead set notes = 'x' where id = v_id;
  update public.lead set source = 'APFM', assigned_agent = 'Jose Aranda' where id = v_id;
  perform pg_temp.must('audit: unrelated column and unchanged values write no row', pg_temp.audit_rows(v_id) = v_before);

  -- Attribution goes through effective_actor_uuid().
  select * into v_row from public.audit_log where entity_type = 'lead' and entity_id = v_id::text
     and field_changes -> 'source' ->> 'old' is null and field_changes ? 'source';
  perform pg_temp.must('audit: actor is effective_actor_uuid() of the signed-in user',
    v_row.actor_id = public.effective_actor_uuid(v_actor) and v_row.source = 'user' and v_row.actor_email is not null);
  perform pg_temp.must('audit: row is a lead mutation with the lead id as entity_id',
    v_row.entity_type = 'lead' and v_row.entity_id = v_id::text and v_row.event_category = 'mutation');
end $$;

-- Mapped seat: the id that effective_actor_uuid() remaps is attributed through it.
do $$
declare v_id uuid; v_seat uuid; v_actor uuid;
begin
  select u.id into v_seat from public.user_profile u
   where public.effective_actor_uuid(u.id) is distinct from u.id limit 1;
  if v_seat is null then
    perform pg_temp.ok('audit: (no remapped seat in this database to exercise)');
    return;
  end if;
  perform set_config('request.jwt.claim.sub', v_seat::text, true);
  insert into public.lead (status, first_name, last_name, source, payer_not_known) values ('lead', 'Zz','Seat','MasterCare', true) returning id into v_id;
  select actor_id into v_actor from public.audit_log where entity_type = 'lead' and entity_id = v_id::text limit 1;
  perform pg_temp.must('audit: a remapped seat is recorded as its effective actor', v_actor = public.effective_actor_uuid(v_seat) and v_actor <> v_seat);
end $$;

-- Fail-safe: when the audit insert itself fails, the save still goes through.
alter table public.audit_log add constraint zz_block_lead_audit check (entity_type is distinct from 'lead') not valid;
do $$
declare v_id uuid; v_rows int;
begin
  insert into public.lead (status, first_name, last_name, source, payer_not_known) values ('lead', 'Zz','FailSafe','MasterCare', true) returning id into v_id;
  perform pg_temp.must('fail-safe: INSERT succeeds although the audit write fails', exists (select 1 from public.lead where id = v_id));
  update public.lead set source = 'Self' where id = v_id;
  perform pg_temp.must('fail-safe: UPDATE succeeds although the audit write fails', (select source from public.lead where id = v_id) = 'Self');
  perform pg_temp.must('fail-safe: no audit row was written', pg_temp.audit_rows(v_id) = 0);
end $$;
alter table public.audit_log drop constraint zz_block_lead_audit;

-- ═══ (g) Legacy leads still save unchanged ═════════════════════════════════
select pg_temp.accepted('legacy lead: unrelated edit',
  format($q$ update public.lead set notes = 'edited' where id = %L $q$, current_setting('zz.leg')));
select pg_temp.accepted('legacy lead: source re-saved as the same legacy value',
  format($q$ update public.lead set source = 'referral' where id = %L $q$, current_setting('zz.leg')));
select pg_temp.must('legacy lead: source and advisor value untouched',
  (select source || '/' || coalesce(assigned_agent, '') from public.lead where id = current_setting('zz.leg')::uuid) = current_setting('zz.leg_before'));
select pg_temp.accepted('legacy lead: can be moved to a new source later',
  format($q$ update public.lead set source = 'Care First', using_agent = true where id = %L $q$, current_setting('zz.leg2')));
select pg_temp.accepted('lead with no source: edit without being forced to set one',
  format($q$ update public.lead set notes = 'edited' where id = %L $q$, current_setting('zz.nosrc')));

-- ═══ Result ═══════════════════════════════════════════════════════════════
select seq, test, result from zz_r order by seq;
