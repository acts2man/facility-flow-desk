-- Rollback for the scorecard core migration (S3a). Removes the four tables and every function that migration created.
-- Order: functions first, then the tables that hold the data. Anything that depends on a scorecard table (the later
-- scorecard report / carry-over / email tables) must be rolled back before this file.
drop function if exists public.scorecard_items_list(text);
drop function if exists public.scorecard_start(uuid, text, date, uuid);
drop function if exists public.scorecard_save(uuid, jsonb, text);
drop function if exists public.scorecard_submit(uuid);
drop function if exists public.scorecard_get(uuid);
drop function if exists public.scorecard_list_for_home(uuid, date, integer);
drop function if exists public.scorecard_week_overview(date);
drop function if exists public.overseer__sc_scores(public.scorecard);
drop function if exists public.overseer__sc_json(public.scorecard);
drop function if exists public.overseer__sc_late(public.scorecard);
drop function if exists public.overseer__scorecard_msg(text, integer);
drop function if exists public.overseer__scorecard_item_issue(text, integer, text, text, jsonb, integer);
drop function if exists public.overseer__scorecard_refresh(uuid);
drop function if exists public.overseer__scorecard_prefill(uuid, text);
drop function if exists public.overseer__scorecard_walkthrough(uuid, uuid, date);
drop function if exists public.overseer__scorecard_after_submit(uuid);
drop function if exists public.walkthrough_latest_answer(uuid);
drop function if exists public.overseer_late_work_days(date, date);
drop function if exists public.overseer__scorecard_due(date);
drop function if exists public.overseer__rule(text);
drop table if exists public.scorecard_answer;
drop table if exists public.scorecard;
drop table if exists public.scorecard_item_source;
drop table if exists public.scorecard_item;
notify pgrst, 'reload schema';
