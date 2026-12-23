-- Overseer calendar: on for every Administrator Overseer (owner 2026-12-22 after testing: "I think this is okay to launch. I'm gonna
-- go ahead and have the overseers test it"). overseer_rule 'page_open.calendar' goes from "test" (test login only) to "true".
-- Data only, no DDL. It changes the row only while it is still "test" or "false", so it never overrides a later different value.
update public.overseer_rule
   set value = '"true"'::jsonb, updated_at = now()
 where key = 'page_open.calendar'
   and value in ('"test"'::jsonb, '"false"'::jsonb);
