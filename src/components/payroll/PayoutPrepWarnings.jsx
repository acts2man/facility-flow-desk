import React from "react";
import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { AlertTriangle, Layers } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  getMissingPayRates, getTimecardOverlaps, fmtDay, fmtClock,
  timecardHref, setRateHref, windowLabel,
} from "@/lib/payoutPrepWarnings";

/**
 * The payout-prep warning list: people with no resolvable pay rate, and
 * timecards that overlap at two homes. Report only — nothing here changes,
 * approves or rejects anything. Rendered only inside PayrollAccessGuard pages;
 * the two functions behind it also return nothing outside the payroll tier.
 */
export default function PayoutPrepWarnings() {
  const missingQ = useQuery({ queryKey: ["payout-prep", "missing-pay-rates"], queryFn: getMissingPayRates });
  const overlapQ = useQuery({ queryKey: ["payout-prep", "timecard-overlaps"], queryFn: getTimecardOverlaps });
  const missing = missingQ.data || [];
  const overlaps = overlapQ.data || [];
  const span = windowLabel(missing) || windowLabel(overlaps);
  const failed = missingQ.error || overlapQ.error;

  if (!failed && !missing.length && !overlaps.length) return null;

  return (
    <div className="space-y-2">
      {failed && (
        <div className="rounded-md border border-red-300 bg-red-50 p-3 text-sm text-red-800 dark:bg-red-950/30 dark:text-red-200">
          Could not load the payout-prep checks: {String((missingQ.error || overlapQ.error)?.message || failed)}
        </div>
      )}

      {missing.length > 0 && (
        <div className="rounded-md border border-red-300 bg-red-50 p-3 text-sm text-red-900 dark:border-red-900 dark:bg-red-950/30 dark:text-red-200">
          <p className="flex items-center gap-1.5 font-semibold">
            <AlertTriangle className="h-4 w-4 shrink-0" />
            {missing.length} {missing.length === 1 ? "person has" : "people have"} no pay rate
            {span ? ` (${span})` : ""} — they would be paid nothing
          </p>
          <ul className="mt-2 space-y-1">
            {missing.map((m) => (
              <li key={`${m.staff_id}-${m.facility_id}`} className="flex flex-wrap items-center gap-x-2 gap-y-1">
                <span className="font-medium">{m.message}</span>
                <span className="text-xs opacity-80">
                  {m.days} day{m.days === 1 ? "" : "s"}, {fmtDay(m.first_date)}
                  {m.last_date && m.last_date !== m.first_date ? ` – ${fmtDay(m.last_date)}` : ""}
                </span>
                <Button asChild size="sm" variant="outline" className="h-6 px-2 text-xs">
                  <Link to={setRateHref(m.staff_id)}>Set rate</Link>
                </Button>
              </li>
            ))}
          </ul>
        </div>
      )}

      {overlaps.length > 0 && (
        <div className="rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-200">
          <p className="flex items-center gap-1.5 font-semibold">
            <Layers className="h-4 w-4 shrink-0" />
            {overlaps.length} pair{overlaps.length === 1 ? "" : "s"} of timecards overlap at two homes
            {span ? ` (${span})` : ""} — check both before paying. Nothing has been changed.
          </p>
          <ul className="mt-2 space-y-2">
            {overlaps.map((o) => (
              <li key={`${o.timecard_id}-${o.other_timecard_id}`} className="space-y-0.5">
                <div className="font-medium">{o.worker}, {o.overlap_minutes} min overlap</div>
                {[
                  { id: o.timecard_id, home: o.home, status: o.status, date: o.work_date, ci: o.clock_in, co: o.clock_out },
                  { id: o.other_timecard_id, home: o.other_home, status: o.other_status, date: o.other_work_date, ci: o.other_clock_in, co: o.other_clock_out },
                ].map((c) => (
                  <div key={c.id} className="flex flex-wrap items-center gap-x-1.5 pl-3 text-xs">
                    <span>{c.home}</span>
                    <span>·</span>
                    <span className="font-medium">{c.status}</span>
                    <span>·</span>
                    <span className="tabular-nums">{fmtClock(c.ci)} to {fmtClock(c.co)}</span>
                    <Link
                      to={timecardHref({ timecardId: c.id, date: c.date, worker: o.worker })}
                      className="underline underline-offset-2"
                    >
                      Open timecard
                    </Link>
                  </div>
                ))}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
