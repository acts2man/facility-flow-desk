-- Rollback for 20261216091000_overseer_upcoming_duties.sql. Run by hand only, after the screen that calls it is removed.
-- Removes the issue key from the two rhythm rules and the three functions. Nothing else was changed by the migration.
begin;
update public.overseer_rule set value = value - 'issue_work_days_before', updated_at = now()
 where key in ('rhythm.walkthrough', 'rhythm.scorecard') and value ? 'issue_work_days_before';
drop function if exists public.overseer_upcoming_duties(date);
drop function if exists public.overseer__duty_issue_date(date, integer);
drop function if exists public.overseer__duty_issue_days(text);
commit;
