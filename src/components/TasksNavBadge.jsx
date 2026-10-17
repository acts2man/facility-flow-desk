import { listAll } from "@/lib/paginatedFetch";
import React from "react";
import { useQuery } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import { useAuth } from "@/lib/AuthContext";
import { Badge } from "@/components/ui/badge";
import { coveredUserIds } from "@/lib/coverage";
import { isSnoozed } from "@/lib/taskSnooze";
import { canViewLawsuits } from "@/lib/permissions";
import { inSharedLegalQueue } from "@/lib/legalTasks";
import { canViewPermitsProjects } from "@/lib/permissions";
import { inSharedPermitQueue } from "@/lib/sharedExecTasks";
import { canViewLicensing } from "@/lib/permissions";
import { inSharedLicensingQueue } from "@/lib/licensingTasks";

/**
 * TasksNavBadge
 * Sidebar badge for the Tasks nav item. Counts the DISTINCT tasks that need the
 * logged-in user to act:
 *   - assigned_to === me AND status IN ('pending','rework')  (their queue)
 *   - reviewer_id  === me AND status === 'submitted'         (their review inbox)
 * A task is counted ONCE — the two clauses are mutually exclusive on `status`,
 * and the OR filter can never match a single row twice.
 *
 * Hidden entirely at zero (returns null — never renders a "0"), matching
 * AlertBadge / DeliveryQueueBadge.
 *
 * Coverage: while a user_coverage window names you as someone's backup, THEIR
 * open tasks and pending reviews are in your queue on the Tasks page — so they
 * count here too, or the badge would understate what is waiting on you. The
 * coverage read reuses the ["user-coverage"] key + queryFn the Tasks page uses.
 *
 * Freshness: this reuses the EXACT ["tasks"] query key + queryFn the Tasks page
 * uses (src/pages/Tasks.jsx), so it rides the same react-query cache and the
 * same invalidations the page already fires on create / submit / approve /
 * send-back / post-update — the count updates with no page reload.
 */
export default function TasksNavBadge() {
  const { user, functionalRole } = useAuth();
  const uid = user?.id;
  // Lawsuit review tasks are shared by every canViewLawsuits seat (no assignee),
  // so they count for each of those seats — and for no one else.
  const canSeeLawsuits = canViewLawsuits(functionalRole);
  // Permit review tasks: the same shape, under the Permits & Projects rule.
  const canSeePermits = canViewPermitsProjects(functionalRole);
  // Licensing review tasks: the same shape, under the Licensing rule.
  const canSeeLicensing = canViewLicensing(functionalRole);

  const { data: tasks = [] } = useQuery({
    queryKey: ["tasks"],
    queryFn: async () => {
      const rows = await listAll("Task", "-created_at");
      return Array.isArray(rows) ? rows : [];
    },
    staleTime: 5000,
  });

  const { data: coverageRows = [] } = useQuery({
    queryKey: ["user-coverage"],
    queryFn: async () => {
      try {
        const rows = await base44.entities.UserCoverage.list("-starts_on", 500);
        return Array.isArray(rows) ? rows : [];
      } catch {
        return [];
      }
    },
    staleTime: 30000,
  });

  // Same widening the Tasks page applies to My Queue / Review Inbox.
  const covered = React.useMemo(() => coveredUserIds(coverageRows, uid), [coverageRows, uid]);

  // A snoozed task is not waiting on anyone today — it is deliberately out of
  // the queue until its date — so it must not keep the badge lit. Same
  // predicate the Tasks page filters its lists with (src/lib/taskSnooze.js).
  const count = uid
    ? tasks.filter(
        (t) =>
          !isSnoozed(t) &&
          (((t.assigned_to === uid || covered.has(t.assigned_to)) &&
            ["pending", "rework"].includes(t.status)) ||
            ((t.reviewer_id === uid || covered.has(t.reviewer_id)) && t.status === "submitted") ||
            inSharedLicensingQueue(t, canSeeLicensing) ||
            inSharedPermitQueue(t, canSeePermits) ||
            inSharedLegalQueue(t, canSeeLawsuits)),
      ).length
    : 0;

  if (!count) return null;

  // Same size / placement / color rules as AlertBadge's default (info) state.
  return (
    <Badge className="text-xs border-0 ml-auto bg-blue-100 text-blue-700">
      {count}
    </Badge>
  );
}
