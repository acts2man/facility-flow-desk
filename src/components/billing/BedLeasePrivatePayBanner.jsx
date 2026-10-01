import React from "react";
import { useQuery } from "@tanstack/react-query";
import { Lock } from "lucide-react";
import { base44 } from "@/api/base44Client";
import {
  hasActiveBedLeasePrivatePay,
  BED_LEASE_PRIVATE_PAY_BANNER_TEXT,
} from "@/lib/bedLeasePrivatePay";

// Purple banner shown at the TOP of the Resident Detail account page and the
// TOP of the Billing tab whenever a resident whose placement_type = 'bed_lease'
// has an active private-pay (resident's portion) billing profile.
//
// The banner derives entirely from data — no flag to remember. Both scopes use
// this same component so they can never disagree, and BillingProfileSection's
// in-card banner uses the same shared trigger for the same reason.
export default function BedLeasePrivatePayBanner({ resident }) {
  const residentId = resident?.id;
  const isCandidate = resident?.placement_type === "bed_lease";

  const { data: profiles = [] } = useQuery({
    queryKey: ["billing-profiles", residentId],
    queryFn: () => base44.entities.BillingProfile.filter({ resident_id: residentId }),
    enabled: !!residentId && isCandidate,
  });

  if (!hasActiveBedLeasePrivatePay(resident, profiles)) return null;

  return (
    <div className="mb-4 flex items-start gap-3 p-4 rounded-lg bg-purple-50 border-2 border-purple-300 shadow-sm dark:bg-purple-950/40 dark:border-purple-800">
      <Lock className="w-5 h-5 text-purple-700 dark:text-purple-300 shrink-0 mt-0.5" />
      <p className="text-sm font-semibold text-purple-900 dark:text-purple-100">
        {BED_LEASE_PRIVATE_PAY_BANNER_TEXT}
      </p>
    </div>
  );
}
