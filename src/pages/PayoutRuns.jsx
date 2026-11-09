import React, { useState } from "react";
import { useSearchParams } from "react-router-dom";
import { useQuery, keepPreviousData } from "@tanstack/react-query";
import PayrollAccessGuard from "@/components/PayrollAccessGuard";
import PageHeader from "@/components/PageHeader";
import PayPeriodHeader from "@/components/scheduling/PayPeriodHeader";
import PayoutRunList from "@/components/payroll/PayoutRunList";
import PayoutRunDetail from "@/components/payroll/PayoutRunDetail";
import PayoutPrepWarnings from "@/components/payroll/PayoutPrepWarnings";
import SendPayoutCheckListDialog from "@/components/payroll/SendPayoutCheckListDialog";
import { getPayPeriod, getSchedulingBootstrap } from "@/lib/schedulingData";
import { getPayoutScheduleFlags } from "@/lib/payoutCheckList";
import { todayLA } from "@/lib/dateLA";
import { Button } from "@/components/ui/button";
import { FileSpreadsheet, CalendarClock, AlertTriangle } from "lucide-react";

// Add N days to a YYYY-MM-DD string in UTC (DST-safe), returning YYYY-MM-DD.
// Same helper the Payout Preview page uses to walk periods.
function shiftISO(iso, days) {
  const [Y, M, D] = iso.split("-").map(Number);
  const dt = new Date(Date.UTC(Y, M - 1, D + days));
  const mm = `${dt.getUTCMonth() + 1}`.padStart(2, "0");
  const dd = `${dt.getUTCDate()}`.padStart(2, "0");
  return `${dt.getUTCFullYear()}-${mm}-${dd}`;
}

/**
 * Payout Runs — one run per LLC per pay period, moving through four states.
 *
 *   DRAFT     built from get_period_payout_preview: every worker, days, rate,
 *             gross, adjustments, net, and where the days came from.
 *   APPROVED  the amounts are locked; approved_by / approved_at recorded.
 *   PAID      each worker gets a method, a date paid, a reference and a status.
 *             Marking a worker paid is what settles their timecards — it writes
 *             timecard.status AND timecard.disbursement_batch_id together.
 *   CLOSED    the period is settled: adjustments marked applied, this period's
 *             loan installments recorded against the LLC that was charged, and
 *             the pay period closed once no run for it is still in flight.
 *
 * Access is doubly gated, exactly like Payout Preview: PayrollAccessGuard
 * blocks the render for anyone outside the pay-rate tier, and /payout-runs is
 * in PAYROLL_PATHS. Every write additionally goes through a payout_run_* RPC
 * that refuses anyone without finance access.
 */
export default function PayoutRuns() {
  return (
    <PayrollAccessGuard>
      <PayoutRunsContent />
    </PayrollAccessGuard>
  );
}

function PayoutRunsContent() {
  // Deep link from a contractor's payment statement: ?period=<period_start>
  // &llc=<llc_id> opens that company's run for that period directly. Read once
  // as the initial state so navigating on afterwards is not fought by the URL.
  const [searchParams] = useSearchParams();
  const [anchor, setAnchor] = useState(() => searchParams.get("period") || null);
  // The LLC whose run is open in the detail pane. null → the run list.
  const [selectedLlc, setSelectedLlc] = useState(() => searchParams.get("llc") || null);

  const periodQ = useQuery({
    queryKey: ["payout-runs-payperiod", anchor],
    queryFn: () => getPayPeriod(anchor),
    placeholderData: keepPreviousData,
  });
  const period = periodQ.data;

  // Friendly LLC labels (llc_sender.display_name wins over the legal name).
  // The RPCs already return llc_name, but this keeps the label identical to the
  // one the rest of the Payroll section shows for the same company.
  const bootstrapQ = useQuery({
    queryKey: ["sched-bootstrap"],
    queryFn: getSchedulingBootstrap,
    staleTime: 5 * 60 * 1000,
  });
  const llcLabelFor = bootstrapQ.data?.llcLabelFor || ((x) => x);

  const goPeriod = (nextAnchor) => {
    setSelectedLlc(null); // a run belongs to one period; never carry it across
    setAnchor(nextAnchor);
  };
  const goPrev = () => { if (period?.period_start) goPeriod(shiftISO(period.period_start, -1)); };
  const goNext = () => { if (period?.period_end) goPeriod(shiftISO(period.period_end, 1)); };
  const goCurrent = () => goPeriod(null);
  const goLast = () => goPeriod(shiftISO(todayLA(), -14));

  // Payout-date flags for THIS period: a federal-banking-holiday collision (flag,
  // never move) and whether the loaded schedule is running out.
  const [sendOpen, setSendOpen] = useState(false);
  const flagsQ = useQuery({
    queryKey: ["payout-schedule-flags", period?.period_start],
    queryFn: () => getPayoutScheduleFlags(period?.period_start),
    enabled: !!period?.period_start,
    staleTime: 5 * 60 * 1000,
  });
  const flags = flagsQ.data || {};

  return (
    <div className="p-4 md:p-6 space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <PageHeader
          title="Payout Runs"
          description="One payout run per company per pay period: draft the amounts, approve them, record how each contractor was paid, then close the period."
        />
        <Button variant="outline" onClick={() => setSendOpen(true)} disabled={!period?.period_start}>
          <FileSpreadsheet className="h-4 w-4" />
          Send checks-to-cut list
        </Button>
      </div>

      {/* Before payout day: no pay rate, and timecards overlapping at two homes. */}
      <PayoutPrepWarnings />

      <PayPeriodHeader
        payPeriod={period}
        loading={periodQ.isFetching}
        onPrev={goPrev}
        onNext={goNext}
        onCurrentPeriod={goCurrent}
        onLastPeriod={goLast}
      />

      {flags.holiday && (
        <div className="flex items-start gap-2 rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
          <CalendarClock className="h-4 w-4 mt-0.5 shrink-0" />
          <span>
            Payout date <b>{flags.payDate}</b> is a US federal banking holiday ({flags.holiday}). Live checks
            can’t be cashed and ACH won’t settle on this date — the owner should decide whether to move it. It is
            not moved automatically, and the checks-to-cut list carries the same warning.
          </span>
        </div>
      )}

      {flags.scheduleRunningOut && (
        <div className="flex items-start gap-2 rounded-md border border-orange-300 bg-orange-50 p-3 text-sm text-orange-900">
          <AlertTriangle className="h-4 w-4 mt-0.5 shrink-0" />
          <span>
            The loaded pay schedule ends <b>{flags.lastPayDate}</b>. Load more pay periods so the checks-to-cut
            automation doesn’t silently stop.
          </span>
        </div>
      )}

      <SendPayoutCheckListDialog
        open={sendOpen}
        onOpenChange={setSendOpen}
        period={period}
        payDate={flags.payDate}
        holiday={flags.holiday}
      />

      {periodQ.error && (
        <div className="rounded-md border border-red-300 bg-red-50 p-3 text-sm text-red-800">
          Failed to load the pay period: {periodQ.error.message || String(periodQ.error)}
        </div>
      )}

      {selectedLlc ? (
        <PayoutRunDetail
          period={period}
          llcId={selectedLlc}
          llcLabelFor={llcLabelFor}
          onBack={() => setSelectedLlc(null)}
        />
      ) : (
        <PayoutRunList
          period={period}
          llcLabelFor={llcLabelFor}
          onOpen={(llcId) => setSelectedLlc(llcId)}
        />
      )}
    </div>
  );
}
