-- Behaviour of 20261012014135_lead_card_groundwork.sql: the CHECKs refuse
-- every bad combination and accept the good ones; existing rows are untouched.
\set ON_ERROR_STOP on

create or replace function pg_temp.expect_refused(label text, stmt text) returns void language plpgsql as $$
begin
  begin
    execute stmt;
  exception when check_violation then
    raise notice 'ok: refused — %', label;
    return;
  end;
  raise exception 'FAIL: accepted but should be refused — %', label;
end $$;

create or replace function pg_temp.expect_ok(label text, stmt text) returns void language plpgsql as $$
begin
  execute stmt;
  raise notice 'ok: accepted — %', label;
end $$;

-- 0. Existing rows: values unchanged, new columns null / false.
do $$ begin
  if (select count(*) from public.lead) <> 3 then raise exception 'FAIL: row count changed'; end if;
  if exists (select 1 from public.lead where id = '00000000-0000-0000-0000-0000000000e1' and source <> 'referral')
     or exists (select 1 from public.lead where id = '00000000-0000-0000-0000-0000000000e2' and source <> 'agency')
  then raise exception 'FAIL: legacy source rewritten'; end if;
  if exists (select 1 from public.lead where is_transition or using_agent or target_facility_id is not null
             or transition_from is not null or agent_payment_type is not null or source_other is not null)
  then raise exception 'FAIL: existing row got a non-default value'; end if;
  raise notice 'ok: existing rows untouched, new columns default';
end $$;

-- 1. Good rows.
select pg_temp.expect_ok('every new field', $q$
  insert into public.lead (first_name, last_name, source, source_other, target_facility_id, is_transition,
    transition_from, transition_to, payer_alias_id, secondary_payer_alias_id, payer_notes,
    using_agent, agent_payment_type, agent_payment_amount)
  values ('A','B','other','Church','00000000-0000-0000-0000-0000000000f1', true, 'Kaiser', 'Private Pay',
    '00000000-0000-0000-0000-0000000000a1','00000000-0000-0000-0000-0000000000a2','note', true, 'other', 125.50) $q$);
select pg_temp.expect_ok('each new Source name', $q$
  insert into public.lead (first_name, last_name, source) values
  ('A','B','MasterCare'),('A','B','Pearl''s Placements'),('A','B','All About Seniors'),('A','B','My Heart for Seniors (Judith)') $q$);
select pg_temp.expect_ok('legacy Source still allowed', $q$
  insert into public.lead (first_name, last_name, source) values ('A','B','website') $q$);
select pg_temp.expect_ok('agent per contract, no amount', $q$
  insert into public.lead (first_name, last_name, using_agent, agent_payment_type) values ('A','B', true, 'per_contract') $q$);
select pg_temp.expect_ok('each allowed pair', $q$
  insert into public.lead (first_name, last_name, is_transition, transition_from, transition_to) values
  ('A','B',true,'Kaiser','ILS'),('A','B',true,'Kaiser','MasterCare'),('A','B',true,'Sutter','MasterCare'),('A','B',true,'Kaiser','Private Pay') $q$);

-- 2. Bad rows.
select pg_temp.expect_refused('unknown Source', $q$
  insert into public.lead (first_name, last_name, source) values ('A','B','Craigslist') $q$);
select pg_temp.expect_refused('bad transition pair (Sutter, ILS)', $q$
  insert into public.lead (first_name, last_name, is_transition, transition_from, transition_to) values ('A','B',true,'Sutter','ILS') $q$);
select pg_temp.expect_refused('transition on, To missing', $q$
  insert into public.lead (first_name, last_name, is_transition, transition_from) values ('A','B',true,'Kaiser') $q$);
select pg_temp.expect_refused('transition on, both ends missing', $q$
  insert into public.lead (first_name, last_name, is_transition) values ('A','B',true) $q$);
select pg_temp.expect_refused('transition off but From set', $q$
  insert into public.lead (first_name, last_name, is_transition, transition_from, transition_to) values ('A','B',false,'Kaiser','ILS') $q$);
select pg_temp.expect_refused('amount without type', $q$
  insert into public.lead (first_name, last_name, using_agent, agent_payment_amount) values ('A','B',true,100) $q$);
select pg_temp.expect_refused('amount with per_contract', $q$
  insert into public.lead (first_name, last_name, using_agent, agent_payment_type, agent_payment_amount) values ('A','B',true,'per_contract',100) $q$);
select pg_temp.expect_refused('agent type without using_agent', $q$
  insert into public.lead (first_name, last_name, using_agent, agent_payment_type) values ('A','B',false,'per_contract') $q$);
select pg_temp.expect_refused('agent amount without using_agent', $q$
  insert into public.lead (first_name, last_name, using_agent, agent_payment_type, agent_payment_amount) values ('A','B',false,'other',5) $q$);
select pg_temp.expect_refused('unknown agent payment type', $q$
  insert into public.lead (first_name, last_name, using_agent, agent_payment_type) values ('A','B',true,'commission') $q$);
select pg_temp.expect_refused('negative amount', $q$
  insert into public.lead (first_name, last_name, using_agent, agent_payment_type, agent_payment_amount) values ('A','B',true,'other',-1) $q$);

-- 3. FK: deleting the facility nulls target_facility_id (on delete set null).
delete from public.facility where id = '00000000-0000-0000-0000-0000000000f1';
do $$ begin
  if exists (select 1 from public.lead where target_facility_id is not null) then
    raise exception 'FAIL: target_facility_id not nulled on facility delete';
  end if;
  raise notice 'ok: facility delete sets target_facility_id null';
end $$;

-- 4. No trigger was added to lead.
do $$ begin
  if exists (select 1 from pg_trigger where tgrelid = 'public.lead'::regclass and not tgisinternal) then
    raise exception 'FAIL: a trigger exists on lead';
  end if;
  raise notice 'ok: no trigger added';
end $$;

select 'lead_card_groundwork: all checks passed' as passed;
