import React from "react";
import { useQuery } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import { Banknote } from "lucide-react";

// Statuses that mean the resident is no longer actively placed. Mirrors
// DISCHARGE_STATUSES in ResidentEditDialog / DischargedResidentBanner.
const DISCHARGE_STATUSES = new Set(["discharged", "deceased", "voluntary_left", "evicted"]);

// Persistent, self-clearing flag: a resident who has been discharged but still
// carries an active bed-lease payout rate (status='active', no effective_end)
// hasn't had their payouts stopped. This is exactly the "Skip" state from the
// discharge-time prompt — surfaced here so it isn't forgotten. It is DERIVED
// from live data (no stored flag), so it disappears on its own the moment the
// payouts are actually stopped.
export default function BedLeasePayoutActiveBadge({ resident }) {
  const isDischarged = !!resident && DISCHARGE_STATUSES.has(resident.status);

  const { data: activeRate } = useQuery({
    queryKey: ["bed-lease-active-rate", resident?.id],
    queryFn: async () => {
      const rates = await base44.entities.BedLeasePayoutRate.filter({
        resident_id: resident.id,
        status: "active",
      });
      return (rates || []).find(r => !r.effective_end) || null;
    },
    enabled: isDischarged && !!resident?.id,
  });

  if (!isDischarged || !activeRate) return null;

  return (
    <span
      className="inline-flex items-center gap-1.5 rounded-full border border-amber-300 bg-amber-50 px-2.5 py-1 text-xs font-medium text-amber-800"
      title="This resident was discharged but their bed-lease payouts were never stopped."
    >
      <Banknote className="w-3.5 h-3.5" />
      Bed-lease payouts still active
    </span>
  );
}
