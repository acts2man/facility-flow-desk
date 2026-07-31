import React from "react";
import { useQuery } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import { useAuth } from "@/lib/AuthContext";
import { Badge } from "@/components/ui/badge";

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
 * Freshness: this reuses the EXACT ["tasks"] query key + queryFn the Tasks page
 * uses (src/pages/Tasks.jsx), so it rides the same react-query cache and the
 * same invalidations the page already fires on create / submit / approve /
 * send-back / post-update — the count updates with no page reload.
 */
export default function TasksNavBadge() {
  const { user } = useAuth();
  const uid = user?.id;

  const { data: tasks = [] } = useQuery({
    queryKey: ["tasks"],
    queryFn: async () => {
      const rows = await base44.entities.Task.list("-created_at", 2000);
      return Array.isArray(rows) ? rows : [];
    },
    staleTime: 5000,
  });

  const count = uid
    ? tasks.filter(
        (t) =>
          (t.assigned_to === uid && ["pending", "rework"].includes(t.status)) ||
          (t.reviewer_id === uid && t.status === "submitted"),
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
