-- Part A (before the migration): helpers + the baseline run for the four other task types.
-- Whole file is ONE batch that always ends in RAISE EXCEPTION (see 02_assemble.sh).
create or replace function pg_temp.as_user(u uuid) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claims', json_build_object('sub', u, 'role', 'authenticated')::text, true);
  set local role authenticated;
end $$;
create temp table sigs (phase text, task_type text, sig text, primary key (phase, task_type));
create temp table trgs (phase text, tgname text, def_md5 text);
create temp table ctx (k text primary key, v text);
create temp table extra (i serial, line text);
-- One scenario: two sibling copies of task type t (same source_entity_id), each with an open alert, and a TRAP: an open
-- walkthrough_urgent alert whose walkthrough_answer points at the copy that is about to be closed. If the new trigger ever
-- fired for this task type it would resolve the trap. Then close one copy and describe everything that happened.
create or replace function pg_temp.scen(t text, w uuid, item uuid, pio uuid, sib uuid) returns text language plpgsql as $$
declare src uuid := gen_random_uuid(); c uuid; s uuid; ans uuid; sig text; sn text;
begin
  if t = 'recurring_task' then perform set_config('app.recurring_task_rpc', 'on', true); end if;
  insert into public.task (task_type, title, acceptance_criteria, due_date, assigned_to, status, source_entity_type, source_entity_id)
    values (t, 'zz proof copy A', 'zz', current_date, pio, 'pending', 'zz_proof', src) returning id into c;
  insert into public.task (task_type, title, acceptance_criteria, due_date, assigned_to, status, source_entity_type, source_entity_id)
    values (t, 'zz proof copy B', 'zz', current_date, sib, 'pending', 'zz_proof', src) returning id into s;
  insert into public.system_alert (alert_type, alert_domain, severity, triggered_at, context_key, title, source_entity_type, source_entity_id, task_id)
    values ('zz_proof', 'walkthrough', 'info', now(), 'zz_c:' || c, 'zz completer alert', 'task', c::text, c),
           ('zz_proof', 'walkthrough', 'info', now(), 'zz_s:' || s, 'zz sibling alert', 'task', s::text, s);
  insert into public.walkthrough_answer (walkthrough_id, item_id, status, resident_label, task_id)
    values (w, item, 'not_met', 'zz ' || t || ' ' || clock_timestamp()::text, c) returning id into ans;
  insert into public.system_alert (alert_type, alert_domain, severity, triggered_at, context_key, title, source_entity_type, source_entity_id)
    values ('walkthrough_urgent', 'walkthrough', 'critical', now(), 'zz_trap:' || ans, 'zz TRAP alert', 'walkthrough_answer', ans::text);
  update public.task set status = 'approved', reviewed_at = now(), closed_at = now(), last_activity_at = now() where id = c;
  select regexp_replace(coalesce(review_note, '-'), ' on [A-Z][a-z]{2} [0-9]+, [0-9]+:[0-9]+ [AP]M PT', ' on <time>') into sn from public.task where id = s;
  sig := 'closed=' || (select status from public.task where id = c)
      || ' | sibling=' || (select status from public.task where id = s)
      || ' | sibling_note=' || sn
      || ' | sibling_events=' || (select count(*) from public.task_event where task_id = s)
      || ' | sibling_alert=' || coalesce((select coalesce(resolved_by, 'OPEN') from public.system_alert where context_key = 'zz_s:' || s), 'MISSING')
      || ' | completer_alert=' || coalesce((select coalesce(resolved_by, 'OPEN') from public.system_alert where context_key = 'zz_c:' || c), 'MISSING')
      || ' | TRAP_alert=' || coalesce((select case when resolved_at is null then 'OPEN' else 'RESOLVED by ' || coalesce(resolved_by, '?') end from public.system_alert where context_key = 'zz_trap:' || ans), 'MISSING');
  return sig;
exception when others then
  return 'ERROR ' || sqlerrm;
end $$;
do $a$
declare r jsonb; w uuid; t text; i_item uuid; d date;
begin
  select id into i_item from public.walkthrough_item where code = 'P22';
  d := public.overseer__today() - 14;
  perform pg_temp.as_user('bfbe687a-fc4e-4089-a85c-ed788e33f0f2');
  r := public.walkthrough_start('221e0f84-ad9f-4ed7-8a70-827f6d5a5ebc', d, gen_random_uuid());
  w := (r->'walkthrough'->>'id')::uuid;
  reset role;
  insert into ctx values ('w', w::text), ('item', i_item::text);
  insert into trgs select 'before', t.tgname, md5(pg_get_triggerdef(t.oid)) from pg_trigger t where t.tgrelid = 'public.task'::regclass and not t.tgisinternal;
  foreach t in array array['birthday_report', 'cash_envelope_pickup', 'pcp_chase_home', 'recurring_task'] loop
    insert into sigs values ('before', t, pg_temp.scen(t, w, i_item, '00e331ef-95d2-4d7a-bed9-96900b569ccf', '06e47972-6378-461c-8706-4d1204a95267'));
  end loop;
end $a$;
