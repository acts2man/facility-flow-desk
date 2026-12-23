-- Overseer calendar: test mode (owner decision 2026-12-22, "I wanna test it first").
-- overseer_rule 'page_open.calendar' goes from "false" to "test". With "test" the screen opens the calendar for an Administrator Overseer
-- ONLY when her login is marked exclude_from_task_assignment (today one login, the test login); every other overseer still sees nothing.
-- Leadership is unchanged (they always see it). The database functions never read this switch; only the screen does (calendarOpenFor).
-- Data only, no DDL. It changes the row only while it still says "false", so it never undoes a later "true".
update public.overseer_rule
   set value = '"test"'::jsonb, updated_at = now()
 where key = 'page_open.calendar'
   and value = '"false"'::jsonb;
