-- Counts select for the live routing test (03b_live_route_test.sql). Run it BEFORE and AFTER the DO block; the two rows must be identical.
-- Read-only: one SELECT. The first eight columns are the ones Troy asked for; the "residue" columns are probes for things only the
-- test would create (its notes all start with ZZRT-), so a difference in a plain count can be told apart from unrelated live activity.
select
  (select count(*) from public.task)                          as task,
  (select count(*) from public.task_event)                    as task_event,
  (select count(*) from public.system_alert)                  as system_alert,
  (select count(*) from public.walkthrough)                   as walkthrough,
  (select count(*) from public.walkthrough_answer)            as walkthrough_answer,
  (select count(*) from public.overseer_repair_state)         as overseer_repair_state,
  (select count(*) from public.auth_lock_request)             as auth_lock_request,
  (select is_active from public.user_profile where id::text like '00e331ef%' order by id limit 1) as pio_is_active,
  (select count(*) from public.overseer_urgent_outbox)        as overseer_urgent_outbox,
  (select count(*) from public.auth_lock_request where user_id::text like '00e331ef%') as auth_lock_request_pio,
  (select count(*) from public.walkthrough_answer where note like 'ZZRT-%')            as residue_answers,
  (select count(*) from public.task where description like '%ZZRT-%')                  as residue_tasks,
  (select count(*) from public.walkthrough w where w.overseer_id = '9951dc70-566d-4dca-af54-24f110540de3') as her_walkthroughs,
  (select coalesce(md5(string_agg(md5(to_jsonb(w)::text), ',' order by w.id)), '-')
     from public.walkthrough w where w.overseer_id = '9951dc70-566d-4dca-af54-24f110540de3')                as her_walkthroughs_md5,
  (select coalesce(md5(string_agg(md5(to_jsonb(a)::text), ',' order by a.id)), '-')
     from public.walkthrough_answer a join public.walkthrough w on w.id = a.walkthrough_id
    where w.overseer_id = '9951dc70-566d-4dca-af54-24f110540de3')                                           as her_answers_md5;
