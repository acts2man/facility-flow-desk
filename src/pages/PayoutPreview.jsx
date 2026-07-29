import React, { useState } from "react";
import { useQuery, keepPreviousData } from "@tanstack/react-query";
import PayrollAccessGuard from "@/components/PayrollAccessGuard";
import PageHeader from "@/components/PageHeader";
import PayPeriodHeader from "@/components/scheduling/PayPeriodHeader";
import PayoutPreviewPanel from "@/components/scheduling/PayoutPreviewPanel";
import { Button } from "@/components/ui/button";
import { getPayPeriod, getSchedulingBootstrap } from "@/lib/schedulingData";
import { todayLA } from "@/lib/dateLA";

// Add N days to a YYYY-MM-DD string in UTC (DST-safe), returning YYYY-MM-DD.
function shiftISO(iso, days) {
  const [Y, M, D] = iso.split("-").map(Number);
  const dt = new Date(Date.UTC(Y, M - 1, D + days));
  const mm = `${dt.getUTCMonth() + 1}`.padStart(2, "0");
  const dd = `${dt.getUTCDate()}`.padStart(2, "0");
  return `${dt.getUTCFullYear()}-${mm}-${dd}`;
}

/**
 * Payout Preview — the per-worker payout table for a pay period, moved off the
 * Scheduling tab into its own role-locked page under the Payroll section.
 *
 * Access is doubly gated: PayrollAccessGuard blocks the render for anyone
 * outside the pay-rate tier (canViewPayRates), and the /payout-preview route
 * itself is in PAYROLL_PATHS. Only authorized viewers ever call
 * get_period_payout_preview() — schedulers/Team Leads never reach this page.
 */
export default function PayoutPreview() {
  return (
    <PayrollAccessGuard>
      <PayoutPreviewContent />
    </PayrollAccessGuard>
  );
}

function PayoutPreviewContent() {
  // Anchor date inside the displayed period. null → current period (today).
  const [anchor, setAnchor] = useState(null);

  const periodQ = useQuery({
    queryKey: ["payout-payperiod", anchor],
    queryFn: () => getPayPeriod(anchor),
    placeholderData: keepPreviousData,
  });
  const period = periodQ.data;

  // Friendly LLC labels for the payout grouping (llc_sender.display_name wins —
  // never a raw llc_id / legal entity name). Reuses the scheduling bootstrap.
  const bootstrapQ = useQuery({
    queryKey: ["sched-bootstrap"],
    queryFn: getSchedulingBootstrap,
    staleTime: 5 * 60 * 1000,
  });
  const llcLabelFor = bootstrapQ.data?.llcLabelFor || ((x) => x);

  const goPrev = () => {
    if (period?.period_start) setAnchor(shiftISO(period.period_start, -1));
  };
  const goNext = () => {
    if (period?.period_end) setAnchor(shiftISO(period.period_end, 1));
  };
  // Current / Last pay-period quick toggles. "Current" = get_pay_period() with no
  // args (anchor=null). "Last" = a date 14 days before today, which always lands
  // in the immediately previous 14-day period.
  const goCurrentPeriod = () => setAnchor(null);
  const goLastPeriod = () => setAnchor(shiftISO(todayLA(), -14));

  return (
    <div className="p-4 md:p-6 space-y-4">
      <PageHeader
        title="Payout Preview"
        description="Per-worker payout for the pay period, grouped by paying LLC."
      />

      <div className="inline-flex items-center gap-1.5">
        <Button variant="outline" size="sm" onClick={goCurrentPeriod}>Current period</Button>
        <Button variant="outline" size="sm" onClick={goLastPeriod}>Last period</Button>
      </div>

      <PayPeriodHeader
        payPeriod={period}
        loading={periodQ.isFetching}
        onPrev={goPrev}
        onNext={goNext}
      />

      {periodQ.error && (
        <div className="rounded-md border border-red-300 bg-red-50 p-3 text-sm text-red-800">
          Failed to load the pay period: {periodQ.error.message || String(periodQ.error)}
        </div>
      )}

      <PayoutPreviewPanel period={period} llcLabelFor={llcLabelFor} />
    </div>
  );
}
