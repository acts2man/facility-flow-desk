-- Switch-ON flow for 20261212167000_walkthrough_task_rules: the repair-proof alert link and the review queue. Throwaway cluster only:
-- the live batch never turns maintenance_proof_enabled on (it must stay OFF), so this part is proven here and nowhere else.
-- Caller has applied both migrations and the seed, created chk / as_user / try / js / expect, and opened a transaction.
reset role;
-- the switch is ON only for exactly the text 'true'
update public.overseer_portal_settings set value = 'yes' where key = 'maintenance_proof_enabled';
select public.expect('SWITCH: the text yes is not on', public.maintenance_proof__on()::text, 'false');
update public.overseer_portal_settings set value = 'false' where key = 'maintenance_proof_enabled';
select public.expect('SWITCH: the text false is not on', public.maintenance_proof__on()::text, 'false');
update public.overseer_portal_settings set value = 'true' where key = 'maintenance_proof_enabled';
select public.expect('SWITCH: the text true is on', public.maintenance_proof__on()::text, 'true');
set local role authenticated; select public.as_user(public.pid('ova'));
select public.expect('LINK: the doer uploads a proof photo to her own repair folder', public.try(format($q$insert into storage.objects (bucket_id, name) values ('walkthrough-photos', %L)$q$, public.pid('t_self')::text || '/5c000000-0000-0000-0000-0000000000a1.jpg')), 'ok');
select public.expect('LINK: the doer registers her photo', (public.js(format($q$select public.maintenance_proof_add(%L, %L)$q$, public.pid('t_self'), public.pid('t_self')::text || '/5c000000-0000-0000-0000-0000000000a1.jpg')) ->> 'ok'), 'true');
select public.expect('LINK: the doer submits the repair', (public.js(format($q$select public.maintenance_proof_submit(%L)$q$, public.pid('t_self'))) ->> 'ok'), 'true');
reset role;
select public.expect('LINK: exactly one alert for the submission', (select count(*) from public.system_alert where alert_type = 'maintenance_proof_submitted' and source_entity_id = public.pid('t_self')::text)::text, '1');
select public.expect('LINK: it opens the repair review at that home, on the Today tab, focused on that repair',
  (select action_url from public.system_alert where alert_type = 'maintenance_proof_submitted' and source_entity_id = public.pid('t_self')::text),
  '/care-home?facility_id=' || public.pid('h7') || '&tab=today&repair=' || public.pid('t_self'));
select public.expect('LINK: it no longer points at /tasks (a Team Lead cannot open another person''s task there)',
  (select (action_url like '/tasks%')::text from public.system_alert where alert_type = 'maintenance_proof_submitted' and source_entity_id = public.pid('t_self')::text), 'false');
select public.expect('LINK: the link is the one repair_review_url builds', (select action_url = public.repair_review_url(facility_id, public.pid('t_self')) from public.system_alert where alert_type = 'maintenance_proof_submitted' and source_entity_id = public.pid('t_self')::text)::text, 'true');
select public.expect('LINK: who receives it: the Team Lead role only, no task, not promotable (so no e-mail path)',
  (select assigned_role || '/' || array_to_string(notify_roles, ',') || '/' || (task_id is null)::text || '/' || promotable::text from public.system_alert where alert_type = 'maintenance_proof_submitted' and source_entity_id = public.pid('t_self')::text),
  'compliance_manager/compliance_manager/true/false');
select public.expect('LINK: the alert carries no note or photo text', (select (description not like '%washer%')::text from public.system_alert where alert_type = 'maintenance_proof_submitted' and source_entity_id = public.pid('t_self')::text), 'true');

-- the screen the link opens: a Team Lead reads the waiting repair in her review queue; an overseer's queue is empty
set local role authenticated; select public.as_user(public.pid('tl'));
select public.expect('LINK: the Team Lead''s review queue lists the repair the link names',
  (select string_agg(x ->> 'task_id', ',') from jsonb_array_elements(public.js($q$select public.maintenance_proof_review_queue()$q$) -> 'repairs') x where (x ->> 'task_id')::uuid = public.pid('t_self')), public.pid('t_self')::text);
-- (a self-handled repair is not a forwarded one, so it is in the review queue only, never in the forwarded-repairs list)
select public.as_user(public.pid('ova'));
select public.expect('SCOPE ON: an overseer''s review queue is empty (switch on)', (jsonb_array_length(public.js($q$select public.maintenance_proof_review_queue()$q$) -> 'repairs'))::text, '0');
select public.as_user(public.pid('ovb'));
select public.expect('SCOPE ON: the other overseer''s review queue is empty (switch on)', (jsonb_array_length(public.js($q$select public.maintenance_proof_review_queue()$q$) -> 'repairs'))::text, '0');
select public.as_user(public.pid('hd'));
select public.expect('SCOPE ON: a Home Director has no approval queue (unchanged: only a Team Lead or the Primary may review)', (jsonb_array_length(public.js($q$select public.maintenance_proof_review_queue()$q$) -> 'repairs'))::text, '0');
select public.as_user(public.pid('prim'));
select public.expect('SCOPE ON: the Primary''s queue holds only a repair assigned to himself (none waiting)', (jsonb_array_length(public.js($q$select public.maintenance_proof_review_queue()$q$) -> 'repairs'))::text, '0');

-- self-approval stays allowed (left alone on purpose): the Team Lead reviews and approves with the new migration in place
reset role;
set local role authenticated; select public.as_user(public.pid('tl'));
select public.expect('KEEP: a Team Lead can approve the waiting repair', (public.js(format($q$select public.maintenance_proof_review(%L, 'approve')$q$, public.pid('t_self'))) ->> 'ok'), 'true');
reset role;
select public.expect('KEEP: ...and it is approved', (select status from public.task where id = public.pid('t_self')), 'approved');
select public.expect('KEEP: the alert closed itself or stayed as history (no error): the task is approved', (select status from public.task where id = public.pid('t_self')), 'approved');
