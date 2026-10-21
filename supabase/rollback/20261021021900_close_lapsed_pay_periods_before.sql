-- ROLLBACK REFERENCE - NOT A MIGRATION. Nothing runs this file automatically.
--
-- The live definition of close_lapsed_pay_periods() that migration
-- 20261021021900_hold_pay_period_lock_while_timesheets_outstanding.sql replaces,
-- read from production (ntkmjjfjlipdqxkykrtw) with pg_get_functiondef() on
-- 2026-10-21 ~00:15 UTC. md5(pg_get_functiondef) = b711562f8075dcb238b30e3fa25328bc.
-- It was created outside any migration; this is the first committed copy.
--
-- Live ACL before:
--   {=X/postgres,postgres=X/postgres,anon=X/postgres,authenticated=X/postgres,service_role=X/postgres}
--
-- HOW TO ROLL BACK (only by a new migration merged to main, CLAUDE.md §0A): copy the
-- block below into a new migration. The new helper functions and the two app_config
-- rows can stay; nothing else calls them. Do not restore the anon/authenticated
-- grants: no client calls this function and anon could lock pay periods.

CREATE OR REPLACE FUNCTION public.close_lapsed_pay_periods()
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE v_closed integer;
BEGIN
  -- Flips a pay period to 'locked' once its lock_at has passed.
  -- Nothing did this before, so every period back to 2026-07-11 still read 'open'
  -- weeks after its lock. 24 functions read that column; any of them asking
  -- "is this period open?" was being told yes about periods closed two months ago.
  -- A period whose lock is extended by hand simply stays open until the new time.
  UPDATE pay_period SET status='locked'
   WHERE status='open' AND lock_at < now();
  GET DIAGNOSTICS v_closed = ROW_COUNT;
  RETURN v_closed;
END; $function$;
