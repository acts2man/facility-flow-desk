-- The automatic checks-to-cut send (send-payout-check-list, cron
-- payout-check-list-daily) reads get_period_payout_preview as service_role.
-- payout_rate_at_home() answered only payroll logins and postgres, so for the
-- scheduled run every rate, gross and net came back NULL and the 2026-12-30
-- 11:00 PT run reported "no_live_checks" while a live check was owed.
--
-- service_role already reads staff.pay_rate and staff_role_assignment.pay_rate
-- directly (it bypasses row security), so letting it through here shows a rate
-- to nobody new. A signed-in caller is never service_role. Body otherwise
-- unchanged from live (md5(prosrc) a314205a852e89c434f8d5444e3b508d before).
CREATE OR REPLACE FUNCTION public.payout_rate_at_home()
 RETURNS TABLE(staff_id uuid, facility_id uuid, pay_rate numeric, rate_source text)
 LANGUAGE sql
 STABLE
AS $function$
WITH role_rate AS (
  SELECT sra.staff_id, sra.facility_id, max(sra.pay_rate) AS pay_rate
    FROM public.staff_role_assignment sra
   WHERE sra.status = 'active'
     AND sra.staff_id IS NOT NULL
     AND sra.facility_id IS NOT NULL
   GROUP BY sra.staff_id, sra.facility_id
)
SELECT st.id AS staff_id,
       f.id  AS facility_id,
       COALESCE(rr.pay_rate, st.pay_rate) AS pay_rate,
       CASE WHEN rr.pay_rate IS NOT NULL THEN 'role_assignment'
            WHEN st.pay_rate IS NOT NULL THEN 'staff'
            END AS rate_source
  FROM public.staff st
  CROSS JOIN public.facility f
  LEFT JOIN role_rate rr ON rr.staff_id = st.id AND rr.facility_id = f.id
 -- Payroll tier only; anyone else, and a call with no signed-in user, gets
 -- zero rows. Every SQL caller (generate_disbursement_batch,
 -- get_outstanding_payouts, get_period_payout_preview) is already tier-only.
 --
 -- current_user = 'postgres' (added 2026-11-04): the owner-rights
 -- functions that need a rate (create_extra_days_payout,
 -- check_orphaned_timesheet_links, check_ach_enrollment_gaps) run as their
 -- owner, postgres, and each does its own access check first. Before this they
 -- kept their own copies of the rate rule (staff.pay_rate alone, or a direct
 -- staff_role_assignment join) because this gate shut them out. A signed-in
 -- caller of this function is never postgres, so nobody new sees a rate.
 --
 -- current_user = 'service_role' (added 2026-12-30): the scheduled
 -- checks-to-cut send reads the payout preview as service_role, which already
 -- bypasses row security on staff and staff_role_assignment.
 WHERE (SELECT public.can_run_payout()) OR current_user IN ('postgres', 'service_role');
$function$;

-- Same grants as live (CREATE OR REPLACE keeps them; restated for the guard).
revoke all on function public.payout_rate_at_home() from public, anon;
grant execute on function public.payout_rate_at_home() to authenticated, service_role;
