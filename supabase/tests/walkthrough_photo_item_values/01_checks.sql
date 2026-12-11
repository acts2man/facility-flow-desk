-- Checks for 20261211143000_walkthrough_photo_item_values. Run as ONE batch right after the real seed migration, the P21
-- hot water migration, the required_if_problem migration and this migration's own text. Always rolled back by the caller.
-- :phase is 'before' (the seed only) or 'after' (the item-values migration applied).
begin;
set client_min_messages = warning;
select set_config('ivproof.phase', :'phase', false);

do $p$
declare
  res text[] := '{}';
  ok boolean; n bigint; s text;
  phase text := current_setting('ivproof.phase');
begin
  if phase = 'before' then
    select count(*) = 64 into ok from public.walkthrough_item;
    res := res || (case when ok then 'PASS' else 'FAIL' end || '|before: 64 items, as live has (' || (select count(*) from public.walkthrough_item)::text || ')');
    select count(*) = 0 into ok from public.walkthrough_item where photo_requirement <> 'optional';
    res := res || (case when ok then 'PASS' else 'FAIL' end || '|before: every item is optional, as live has');
  else
    -- exactly seven rows differ from the starting state, and they are the seven Troy named
    select count(*) into n from public.walkthrough_item where photo_requirement <> 'optional';
    ok := n = 7;
    res := res || (case when ok then 'PASS' else 'FAIL' end || '|exactly 7 rows changed (found ' || n::text || ')');

    select string_agg(code, ',' order by code) into s from public.walkthrough_item where photo_requirement = 'required';
    ok := s = 'P21,P22,P39';
    res := res || (case when ok then 'PASS' else 'FAIL' end || '|required = P21,P22,P39 (found ' || coalesce(s, '(none)') || ')');

    select string_agg(code, ',' order by code) into s from public.walkthrough_item where photo_requirement = 'required_if_problem';
    ok := s = 'P18,P33,P34,P40';
    res := res || (case when ok then 'PASS' else 'FAIL' end || '|required_if_problem = P18,P33,P34,P40 (found ' || coalesce(s, '(none)') || ')');

    select string_agg(code || '=' || photo_requirement, ',' order by code) into s from public.walkthrough_item where code in ('P14', 'P19');
    ok := s = 'P14=optional,P19=optional';
    res := res || (case when ok then 'PASS' else 'FAIL' end || '|P14 (home phone) and P19 (door chimes) stay optional (found ' || s || ')');

    select count(*) into n from public.walkthrough_item where photo_requirement = 'optional';
    ok := n = 57;
    res := res || (case when ok then 'PASS' else 'FAIL' end || '|the other 57 items are untouched and still optional (found ' || n::text || ')');

    select count(*) = 64 into ok from public.walkthrough_item;
    res := res || (case when ok then 'PASS' else 'FAIL' end || '|still 64 items: none added, none removed');

    -- nothing but photo_requirement moved on the seven
    select count(*) into n from public.walkthrough_item
     where code in ('P18', 'P21', 'P22', 'P33', 'P34', 'P39', 'P40') and active;
    ok := n = 7;
    res := res || (case when ok then 'PASS' else 'FAIL' end || '|all seven are still active');
    select string_agg(code, ',' order by code) into s from public.walkthrough_item where force_urgent;
    ok := s = 'P21,R06,R07';
    res := res || (case when ok then 'PASS' else 'FAIL' end || '|force_urgent is still exactly P21,R06,R07 (found ' || coalesce(s, '(none)') || ')');
    select string_agg(code, ',' order by code) into s from public.walkthrough_item where per_resident;
    ok := s = 'F01,F02,R01,R02,R03,R04,R06';
    res := res || (case when ok then 'PASS' else 'FAIL' end || '|per_resident is still exactly F01,F02,R01,R02,R03,R04,R06');
    select count(*) = 21 into ok from public.walkthrough_item where ask_urgent;
    res := res || (case when ok then 'PASS' else 'FAIL' end || '|ask_urgent is still on exactly 21');
    select count(*) = 0 into ok from public.walkthrough_item where bucket is null;
    res := res || (case when ok then 'PASS' else 'FAIL' end || '|every item still has a bucket');
    select then_text = 'Photo of the thermometer display. Above 120 or below 105: urgent. 105 to 120: Met.' into ok
      from public.walkthrough_item where code = 'P21';
    res := res || (case when ok then 'PASS' else 'FAIL' end || '|P21 keeps the hot-water hint from its own migration');
  end if;

  create temp table iv_out (line text) on commit drop;
  insert into iv_out select x from unnest(res) x;
  insert into iv_out select 'SUMMARY(' || phase || '): ' || (select count(*) from unnest(res) y where y like 'PASS|%')::text
    || ' pass, ' || (select count(*) from unnest(res) y where y like 'FAIL|%')::text || ' fail';
end $p$;
select line from iv_out;
rollback;
