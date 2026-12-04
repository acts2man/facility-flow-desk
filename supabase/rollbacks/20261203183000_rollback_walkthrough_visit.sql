-- Rollback for the guided-visit migration (contract v1.5 section 10). Run only before any later file reads these objects.
-- It deletes every stored visit, step time and skip reason; the walkthrough rows themselves are untouched.
--
-- ORDER MATTERS (run it as ONE transaction; scripts/verify-walkthrough-visit-sql.sh does, and compares the catalog afterwards):
--   1. triggers, then the seven screen functions, then every internal function that is NOT used by a table CHECK. That includes
--      walkthrough_visit__json, whose argument is the row type of public.walkthrough_visit: a table cannot be dropped while a function
--      still takes its row type, so that function must go BEFORE the tables.
--   2. the three tables.
--   3. walkthrough_visit__trim, __blank and __pacific_date LAST: the tables' CHECK constraints call __trim and __blank, so they can only
--      be dropped after the tables are gone.
drop trigger if exists trg_walkthrough_visit_frozen on public.walkthrough_visit;
drop trigger if exists trg_walkthrough_visit_arrival on public.walkthrough;
drop trigger if exists trg_walkthrough_visit_departure on public.walkthrough;

drop function if exists public.visit_get(uuid);
drop function if exists public.visit_steps_get();
drop function if exists public.visit_step_mark(uuid, integer, text, timestamptz, boolean);
drop function if exists public.visit_skip_arrival(uuid, text);
drop function if exists public.visit_skip_departure(uuid, text);
drop function if exists public.visit_set_location(uuid, text, text, numeric, numeric, numeric);
drop function if exists public.visit_set_over_reason(uuid, text, text);

drop function if exists public.walkthrough_visit__json(public.walkthrough_visit);
drop function if exists public.walkthrough_visit__on_arrival();
drop function if exists public.walkthrough_visit__on_departure();
drop function if exists public.walkthrough_visit__frozen();
drop function if exists public.walkthrough_visit__create(public.walkthrough, boolean, text);
drop function if exists public.walkthrough_visit__owned(uuid, boolean);
drop function if exists public.walkthrough_visit__enforce();
drop function if exists public.walkthrough_visit__grace();

drop table if exists public.walkthrough_visit_step;
drop table if exists public.walkthrough_visit;
drop table if exists public.overseer_visit_step;

drop function if exists public.walkthrough_visit__pacific_date(timestamptz);
drop function if exists public.walkthrough_visit__trim(text);
drop function if exists public.walkthrough_visit__blank(text);

notify pgrst, 'reload schema';
