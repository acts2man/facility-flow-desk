-- Guided visit switch: THE LIVE WRITE. DO NOT RUN until Troy says "commit" (after 01_switch_dry_run.sql was run and read, and a second agent passed
-- the guided visit). It is deliberately outside supabase/migrations, so merging the pull request never runs it.
--
-- It changes exactly ONE row: public.overseer_rule where key = 'page_open.visit_guide', value "false" -> "true" (a JSON string, the shape the
-- other page switches use). Nothing else is written.
--   * Overseers who open a walkthrough AFTER this get the guided visit; a walkthrough already open keeps the screen it opened with.
--   * A visit whose arrival is stamped AFTER this is timed (enforce = true): over-time reason, pause and stop work, and the accountability
--     report's visit section starts tracking. A visit that arrived BEFORE this stays untimed and is finished on the plain checklist.
-- To switch it off again, run the same statement with '"false"'::jsonb. Open visits that were timed keep their stored settings.
update public.overseer_rule set value = '"true"'::jsonb, updated_at = now() where key = 'page_open.visit_guide';
