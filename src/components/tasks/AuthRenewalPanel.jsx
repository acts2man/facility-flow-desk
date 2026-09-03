import React from "react";
import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import { CalendarClock, ExternalLink } from "lucide-react";
import { Button } from "@/components/ui/button";
import { todayLA } from "@/lib/dateLA";
import { formatSnoozeDate } from "@/lib/taskSnooze";
import { billingAuthorizationHref, isAuthRenewalTask } from "@/lib/authRenewalTasks";

/**
 * The "renew this authorization" panel on an auth_renewal task's detail.
 *
 * It answers the two questions the task raises and nothing else: WHEN does the
 * current authorization end, and WHERE do I type the new dates. The button
 * lands on the resident's billing tab with the authorization editor already
 * open (?focus=authorization).
 *
 * ⚠️ There is deliberately no "mark done" here. The nightly sync closes the
 * task once the profile carries an end date in the future, so the task can
 * never say "handled" over a profile nobody updated. See
 * src/lib/authRenewalTasks.js.
 */
export default function AuthRenewalPanel({ task }) {
  const profileId = task?.source_entity_id || null;

  // Best-effort: the panel's value is the shortcut, so a profile that cannot be
  // read (deleted, or no RLS grant) degrades to the link rather than an error.
  const { data: profile } = useQuery({
    queryKey: ["billing-profile", profileId],
    enabled: !!profileId,
    staleTime: 30000,
    queryFn: async () => {
      try {
        const rows = await base44.entities.BillingProfile.filter({ id: profileId });
        return (Array.isArray(rows) ? rows[0] : rows) || null;
      } catch {
        return null;
      }
    },
  });

  if (!isAuthRenewalTask(task)) return null;

  const residentId = task.resident_id || profile?.resident_id || null;
  const href = billingAuthorizationHref(residentId);
  const endDate = profile?.authorization_exp_date || null;
  const lapsed = !!endDate && endDate < todayLA();

  return (
    <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2.5 space-y-2">
      <p className="text-xs font-semibold text-amber-900 uppercase tracking-wide flex items-center gap-1.5">
        <CalendarClock className="w-3.5 h-3.5" /> Authorization renewal
      </p>
      <p className="text-sm text-amber-900">
        {endDate ? (
          <>
            {lapsed ? "This authorization ended on " : "This authorization ends on "}
            <strong>{formatSnoozeDate(endDate)}</strong>
            {profile?.payer_name ? <> for {profile.payer_name}</> : null}.
          </>
        ) : (
          <>
            No authorization end date is on file
            {profile?.payer_name ? <> for {profile.payer_name}</> : null}.
          </>
        )}
      </p>
      {profile?.loa_reference_number && (
        <p className="text-xs text-amber-800">
          Current authorization #{" "}
          <span className="font-mono font-semibold">{profile.loa_reference_number}</span>
        </p>
      )}
      {href ? (
        <Button asChild size="sm" className="gap-1.5">
          <Link to={href}>
            <ExternalLink className="w-3.5 h-3.5" /> Enter new authorization dates
          </Link>
        </Button>
      ) : (
        <p className="text-xs text-amber-800">
          This task is not linked to a resident, so the billing profile cannot be opened from
          here.
        </p>
      )}
      <p className="text-xs text-amber-800">
        Save the new dates on the billing profile. The nightly sync closes this task once the
        authorization ends in the future — there is nothing to tick off here.
      </p>
    </div>
  );
}
