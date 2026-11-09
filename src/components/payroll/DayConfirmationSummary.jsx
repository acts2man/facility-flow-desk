import React from "react";
import { Link } from "react-router-dom";
import { AlertTriangle, CheckCircle2, Clock, CalendarX } from "lucide-react";
import {
  dayConfirmationTotals, payoutBlockReason, hasDayConfirmationIssues, groupUnapproved,
} from "@/lib/payoutDayConfirmation";
import { timecardHref } from "@/lib/payoutPrepWarnings";

// A calendar date, formatted from the string Postgres sent. NEVER parsed into a
// Date: `new Date('2026-08-24')` is UTC midnight, which renders as the 23rd in
// Pacific time — and these dates are the whole point of the list.
const fmtDate = (iso) => {
  if (!iso) return "—";
  const [y, m, d] = String(iso).split("-");
  return m && d ? `${Number(m)}/${Number(d)}/${y}` : String(iso);
};

function Count({ icon: Icon, tone, n, label }) {
  return (
    <span className={`flex items-center gap-1.5 ${tone}`}>
      <Icon className="h-4 w-4" />
      <span className="font-semibold tabular-nums">{n}</span>
      <span>{label}</span>
    </span>
  );
}

/**
 * One line per day nobody has confirmed. The worker, the home BY NAME and the
 * date, because "3 days open" sends the reader hunting and this does not.
 */
function DayList({ items, tone, title }) {
  if (!items.length) return null;
  return (
    <div className={`rounded-md border p-2 text-xs ${tone}`}>
      <p className="font-semibold">{title}</p>
      <ul className="mt-1 space-y-0.5">
        {items.map((it, i) => (
          <li key={`${it.staffId}-${it.date}-${it.home}-${i}`} className="flex flex-wrap gap-x-1.5">
            <span className="font-medium">{it.worker}</span>
            <span>·</span>
            <span>{it.home || "home not named"}</span>
            <span>·</span>
            <span className="tabular-nums">{fmtDate(it.date)}</span>
            {it.reason && <><span>·</span><span className="font-medium">{it.reason}</span></>}
            {it.status === "rejected" && (
              <><span>·</span><span>Rejection note: {it.rejectionNote ? `"${it.rejectionNote}"` : "none given"}</span></>
            )}
            {it.kind === "unapproved" && <><span>·</span><span className="tabular-nums font-medium">$0.00</span></>}
            {it.timecardId && (
              <Link
                to={timecardHref({ timecardId: it.timecardId, date: it.date, worker: it.worker })}
                className="underline underline-offset-2"
              >
                Open timecard
              </Link>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

/**
 * The day-confirmation header for the payout preview and the payout run: total
 * days, how many are signed and approved, how many are unconfirmed, and how
 * many are waiting on an approval — then the offending days themselves.
 *
 * Both screens render this same component so they cannot report the same period
 * differently. `rows` are get_period_payout_preview rows exactly as returned;
 * every number comes off them and none is recomputed here.
 *
 * With the flag OFF this is information: unconfirmed days are still being paid,
 * and the strip says so rather than implying otherwise. With it ON they pay
 * nothing, and `blockReason` is what the run button refuses with.
 */
export default function DayConfirmationSummary({ rows = [], showDetail = true }) {
  const totals = dayConfirmationTotals(rows);
  const blocked = payoutBlockReason(totals);
  const issues = hasDayConfirmationIssues(totals);

  return (
    <div className="space-y-2">
      <div
        className={`flex flex-wrap items-center gap-x-5 gap-y-1 rounded-lg border p-3 text-sm ${
          blocked
            ? "border-red-400 bg-red-50 text-red-900 dark:bg-red-950/40 dark:text-red-200"
            : issues
              ? "border-amber-400 bg-amber-50 text-amber-900 dark:bg-amber-950/40 dark:text-amber-200"
              : "border-border bg-muted/40"
        }`}
      >
        <Count icon={CheckCircle2} tone="" n={totals.totalDays} label="total days" />
        <Count
          icon={CheckCircle2}
          tone="text-green-700 dark:text-green-400"
          n={totals.approvedDays}
          label="signed and approved"
        />
        <Count
          icon={CalendarX}
          tone={totals.unconfirmedDays > 0 ? "text-red-700 dark:text-red-400" : "text-muted-foreground"}
          n={totals.unconfirmedDays}
          label="unconfirmed"
        />
        <Count
          icon={Clock}
          tone={totals.unapprovedDays > 0 ? "text-amber-700 dark:text-amber-400" : "text-muted-foreground"}
          n={totals.unapprovedDays}
          label="not approved"
        />
        {/* Which rule produced these amounts. Without it the same screen means
            two different things a flag-flip apart. */}
        {totals.unconfirmedDays > 0 && (
          <span className="text-xs font-medium">
            {totals.requireApproved
              ? "Unconfirmed days pay nothing."
              : "Unconfirmed days are still being paid off the schedule board."}
          </span>
        )}
      </div>

      {blocked && (
        <div className="flex items-start gap-2 rounded-md border border-red-400 bg-red-50 p-3 text-sm text-red-900 dark:bg-red-950/40 dark:text-red-200">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          <span>{blocked}</span>
        </div>
      )}

      {showDetail && (
        <>
          <DayList
            items={totals.unconfirmed}
            tone="border-red-300 bg-red-50 text-red-900 dark:border-red-900 dark:bg-red-950/30 dark:text-red-200"
            title={`${totals.unconfirmedDays} scheduled day${totals.unconfirmedDays === 1 ? "" : "s"} with no time report at all`}
          />
          {/* Filed time reports that are not approved, in three groups — each
              pays $0.00, for a different reason, with a different next step. */}
          {totals.unapproved.length > 0 && (
            <div className="space-y-1.5 rounded-md border border-amber-300 bg-amber-50 p-2 text-amber-900 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-200">
              <p className="text-xs font-semibold">
                {totals.unapprovedDays} time report{totals.unapprovedDays === 1 ? "" : "s"} filed but not approved — {totals.unapprovedDays === 1 ? "it pays" : "they pay"} $0.00
              </p>
              {groupUnapproved(totals.unapproved).map((g) => (
                <DayList
                  key={g.key}
                  items={g.items}
                  tone="border-amber-200 bg-white/60 dark:border-amber-900 dark:bg-amber-950/20"
                  title={`${g.title} (${g.items.length})`}
                />
              ))}
            </div>
          )}
        </>
      )}
    </div>
  );
}
