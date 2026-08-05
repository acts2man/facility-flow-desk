import React from "react";
import { useQuery } from "@tanstack/react-query";
import { Badge } from "@/components/ui/badge";
import { useAuth } from "@/lib/AuthContext";
import { canAccessAchSetup } from "@/lib/permissions";
import { fetchAchGaps } from "@/lib/achEnrollmentData";

/**
 * AchSetupNavBadge
 * Sidebar badge for the "ACH Setup Needed" nav item — the count of open gaps
 * (people not yet approved as an ACH payee at a company they're scheduled to
 * work for), across every company.
 *
 * Gated on the platform role even though the nav item itself already is: the
 * `enabled` flag is what stops a non-exec from ever firing the query, and the
 * badge should not be the one component that leaks a count of pay-exposure rows
 * if it is ever rendered somewhere the nav filter doesn't reach.
 *
 * Hidden entirely at zero (returns null — never renders "0"), matching
 * AlertBadge / AttendanceAlertsBadge / TasksNavBadge.
 *
 * Shares the ["ach-gaps"] react-query key with the page, so marking someone
 * approved there (which invalidates that key) drops this count with no reload.
 */
export default function AchSetupNavBadge() {
  const { user } = useAuth();
  const isExec = canAccessAchSetup(user?.role);

  const { data: gaps = [] } = useQuery({
    queryKey: ["ach-gaps"],
    queryFn: fetchAchGaps,
    enabled: isExec,
    staleTime: 60 * 1000,
  });

  if (!isExec || !gaps.length) return null;

  return (
    <Badge className="text-xs border-0 ml-auto bg-red-100 text-red-700">
      {gaps.length}
    </Badge>
  );
}
