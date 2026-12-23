-- Behaviour checks for 20261220060000 (lead link + legacy partners). Prints PASS / FAIL lines.
\set ON_ERROR_STOP 1
-- current_date in Pacific time, like the functions (otherwise the checks fail between 4 PM and midnight PT).
set timezone = 'America/Los_Angeles';
create or replace function pg_temp.ok(c boolean, label text) returns void language plpgsql as $$
begin raise notice '% %', case when c then 'PASS' else 'FAIL' end, label; end $$;
create or replace function pg_temp.as_user(u text) returns void language plpgsql as $$
begin perform set_config('request.jwt.claim.sub', u, false); end $$;
create or replace function pg_temp.errcode_of(sql text) returns text language plpgsql as $$
begin execute sql; return 'none'; exception when others then return sqlstate; end $$;
grant execute on all functions in schema pg_temp to authenticated;
\set acct '00000000-0000-0000-0000-00000000000a'
\set place '00000000-0000-0000-0000-00000000000b'
\set care '00000000-0000-0000-0000-00000000000c'
\set lead1 '10000000-0000-0000-0000-000000000001'
\set lead2 '10000000-0000-0000-0000-000000000002'
\set lead3 '10000000-0000-0000-0000-000000000003'

set role authenticated;
select pg_temp.as_user(:'place');
select public.outside_placement_partner_save('{"name":"Old Friend Care Home"}'::jsonb) as lp \gset

-- legacy switch
select pg_temp.ok(pg_temp.errcode_of(format($$select public.outside_placement_partner_set_legacy('%s', true, 'old arrangement')$$, :'lp')) = '42501', 'placement agent cannot mark legacy');
select pg_temp.ok(pg_temp.errcode_of(format($$select public.outside_placement_create('{"partner_id":"%s","resident_name":"Ann Test","move_in_date":"%s","monthly_rate":"6000","fee_plan":"pay_in_full"}'::jsonb, true)$$, :'lp', current_date)) = '22023', 'no contract and not legacy: refused');
select pg_temp.as_user(:'care');
select pg_temp.ok(pg_temp.errcode_of(format($$select public.outside_placement_partner_set_legacy('%s', true, 'old arrangement')$$, :'lp')) = '42501', 'caregiver cannot mark legacy');
select pg_temp.as_user(:'acct');
select pg_temp.ok(pg_temp.errcode_of(format($$select public.outside_placement_partner_set_legacy('%s', true, ' ok ')$$, :'lp')) = '22023', 'legacy needs a reason');
select public.outside_placement_partner_set_legacy(:'lp', true, 'Old arrangement, terms unknown');
reset role;
select pg_temp.ok((select legacy_agreement and legacy_note = 'Old arrangement, terms unknown' and legacy_set_by = :'acct'::uuid from public.outside_placement_partner where id = :'lp'), 'legacy stored with reason and who');
select pg_temp.ok((select count(*) = 1 from public.outside_placement_event where partner_id = :'lp' and action = 'legacy_on'), 'legacy_on logged');
set role authenticated;

-- lead path (placement agent places a lead at the legacy partner)
select pg_temp.as_user(:'place');
select pg_temp.ok(pg_temp.errcode_of(format($$select public.outside_placement_create('{"partner_id":"%s","resident_name":"Rex Converted","move_in_date":"%s","monthly_rate":"6000","fee_plan":"pay_in_full","lead_id":"%s"}'::jsonb, true)$$, :'lp', current_date, :'lead2')) = '22023', 'converted lead refused');
select pg_temp.ok(pg_temp.errcode_of(format($$select public.outside_placement_create('{"partner_id":"%s","resident_name":"Lou Lost","move_in_date":"%s","monthly_rate":"6000","fee_plan":"pay_in_full","lead_id":"%s"}'::jsonb, true)$$, :'lp', current_date, :'lead3')) = '22023', 'closed-lost lead refused');
select pg_temp.ok(pg_temp.errcode_of(format($$select public.outside_placement_create('{"partner_id":"%s","resident_name":"Nobody","move_in_date":"%s","monthly_rate":"6000","fee_plan":"pay_in_full","lead_id":"%s"}'::jsonb, true)$$, :'lp', current_date, '19999999-0000-0000-0000-000000000000')) = '22023', 'unknown lead refused');

select (public.outside_placement_for_lead(:'lead1')) as fl \gset
select pg_temp.ok((:'fl'::jsonb -> 'lead' ->> 'name') = 'Mary Lead' and (:'fl'::jsonb -> 'placement') = 'null'::jsonb, 'for_lead returns prefill and no placement');

select public.outside_placement_create(jsonb_build_object('partner_id', :'lp', 'resident_name', 'Mary Lead',
  'move_in_date', current_date - 2, 'monthly_rate', 6000, 'fee_plan', 'pay_in_full', 'lead_id', :'lead1'), true) as dry \gset
reset role;
select pg_temp.ok((select status from public.lead where id = :'lead1') = 'decision' and (select count(*) from public.lead_event) = 0, 'dry run leaves the lead alone');
select pg_temp.ok((:'dry'::jsonb ->> 'lead_agent') = 'Jose Aranda', 'dry run shows the lead agent');
set role authenticated;
select public.outside_placement_create(jsonb_build_object('partner_id', :'lp', 'resident_name', 'Mary Lead',
  'move_in_date', current_date - 2, 'monthly_rate', 6000, 'fee_plan', 'pay_in_full', 'lead_id', :'lead1'), false) as real \gset
reset role;
select pg_temp.ok((select lead_id = :'lead1'::uuid and lead_agent_snapshot = 'Jose Aranda' from public.outside_placement where id = (:'real'::jsonb ->> 'id')::uuid), 'placement linked to lead with agent snapshot');
select pg_temp.ok((select status = 'placed' and stage_entered_at is not null from public.lead where id = :'lead1'), 'lead moved to placed');
select pg_temp.ok((select count(*) = 1 from public.lead_event where lead_id = :'lead1' and event_type = 'stage_change' and from_stage = 'decision' and to_stage = 'placed' and actor_role = 'placement_agent' and detail like '%Old Friend Care Home%'), 'one lead event written');
select pg_temp.ok((select count(*) = 1 from public.outside_placement_bill where placement_id = (:'real'::jsonb ->> 'id')::uuid), 'bills created for legacy partner');
select pg_temp.ok((select (detail ->> 'legacy_partner')::boolean from public.outside_placement_event where placement_id = (:'real'::jsonb ->> 'id')::uuid and action = 'created'), 'created event notes legacy partner');
set role authenticated;
select pg_temp.as_user(:'place');
select pg_temp.ok(pg_temp.errcode_of(format($$select public.outside_placement_create('{"partner_id":"%s","resident_name":"Mary Lead Two","move_in_date":"%s","monthly_rate":"6000","fee_plan":"pay_in_full","lead_id":"%s"}'::jsonb, true)$$, :'lp', current_date, :'lead1')) = '23505', 'second outside placement for the same lead refused');
select (public.outside_placement_for_lead(:'lead1')) as fl2 \gset
select pg_temp.ok((:'fl2'::jsonb -> 'placement' ->> 'partner_name') = 'Old Friend Care Home', 'for_lead shows the linked placement');
select pg_temp.as_user(:'care');
select pg_temp.ok(pg_temp.errcode_of(format($$select public.outside_placement_for_lead('%s')$$, :'lead1')) = '42501', 'caregiver refused for_lead');

-- turning legacy off stops new placements again
select pg_temp.as_user(:'acct');
select public.outside_placement_partner_set_legacy(:'lp', false, null);
select pg_temp.ok(pg_temp.errcode_of(format($$select public.outside_placement_create('{"partner_id":"%s","resident_name":"Ann Test","move_in_date":"%s","monthly_rate":"6000","fee_plan":"pay_in_full"}'::jsonb, true)$$, :'lp', current_date)) = '22023', 'legacy off: refused again');

-- cancelling frees the lead for a new outside placement
select public.outside_placement_cancel((:'real'::jsonb ->> 'id')::uuid, 'Placed by mistake, test');
select public.outside_placement_partner_set_legacy(:'lp', true, 'Old arrangement again');
select pg_temp.ok(pg_temp.errcode_of(format($$select public.outside_placement_create('{"partner_id":"%s","resident_name":"Mary Lead","move_in_date":"%s","monthly_rate":"6000","fee_plan":"pay_in_full","lead_id":"%s"}'::jsonb, true)$$, :'lp', current_date - 2, :'lead1')) = 'none', 'after cancel the lead can be placed again');

-- the payout "placed with no resident" rule: the condition added to placement_payout_overview_at
set role authenticated;
select pg_temp.as_user(:'place');
select public.outside_placement_create(jsonb_build_object('partner_id', :'lp', 'resident_name', 'Mary Lead',
  'move_in_date', current_date - 2, 'monthly_rate', 6000, 'fee_plan', 'pay_in_full', 'lead_id', :'lead1'), false) as again \gset
reset role;
select pg_temp.ok((select array_agg(l.id order by l.id) from public.lead l
                    where l.status = 'placed'
                      and not exists (select 1 from public.outside_placement op where op.lead_id = l.id and op.status <> 'cancelled')
                      and not exists (select 1 from public.resident r where (r.id = l.converted_resident_id or r.source_lead_id = l.id)
                                        and not coalesce(r.is_soft_deleted, false) and r.move_in_date is not null))
                  = array['10000000-0000-0000-0000-000000000004'::uuid], 'gap list keeps the in-house lead, drops the outside-placed one');
select pg_temp.ok((select (length(prosrc) - length(replace(prosrc, 'outside_placement op where op.lead_id', ''))) / length('outside_placement op where op.lead_id') from pg_proc where proname = 'placement_payout_overview_at') = 2, 'overview_at condition appears exactly twice');

-- conversion of an outside-placed lead is refused in the database, by both routes
select pg_temp.ok(pg_temp.errcode_of(format($$insert into public.resident (source_lead_id, move_in_date) values ('%s', current_date)$$, :'lead1')) = '23514', 'resident from an outside-placed lead refused');
select pg_temp.ok(pg_temp.errcode_of(format($$update public.lead set converted_resident_id = gen_random_uuid() where id = '%s'$$, :'lead1')) = '23514', 'lead.converted_resident_id on an outside-placed lead refused');
select pg_temp.ok(pg_temp.errcode_of($$insert into public.resident (source_lead_id, move_in_date) values ('10000000-0000-0000-0000-000000000004', current_date)$$) = 'none', 'an in-house placed lead still converts');
select pg_temp.ok((select count(*) from public.lead_event where lead_id = :'lead1') = 1, 'no second stage event when the lead was already placed');

-- ids reader
set role authenticated;
select pg_temp.as_user(:'place');
select pg_temp.ok((select array_agg(lead_id) from public.outside_placement_lead_ids()) = array[:'lead1'::uuid], 'ids reader lists the outside-placed lead');
select pg_temp.as_user(:'care');
select pg_temp.ok(pg_temp.errcode_of('select * from public.outside_placement_lead_ids()') = '42501', 'caregiver refused the ids reader');
reset role;

-- deleting the lead keeps the placement and its bills, unlinked
delete from public.lead where id = :'lead1';
select pg_temp.ok((select count(*) from public.outside_placement where id = (:'again'::jsonb ->> 'id')::uuid and lead_id is null) = 1, 'lead delete leaves the placement, unlinked');
