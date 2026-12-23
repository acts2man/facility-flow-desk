import React, { useEffect, useState } from "react";
import { ChevronLeft, ChevronRight, CalendarDays, Clock } from "lucide-react";
import { format, parseISO, differenceInMinutes } from "date-fns";
import { Button } from "@/components/ui/button";
import PayPeriodBanner from "@/components/scheduling/PayPeriodBanner";
import { classifyPeriod } from "@/lib/payPeriodClassify";

const LA_TZ = "America/Los_Angeles";

// Render a UTC ISO instant as a Pacific wall-clock label, e.g. "Sun Jul 26, 6:59 AM".
// The raw lock_at is UTC; the deadline is meaningful only in the home's timezone.
function fmtDeadlineLA(iso) {
  if (!iso) return "—";
  const d = new Date(iso);
  if (isNaN(d.getTime())) return "—";
  const p = new Intl.DateTimeFormat("en-US", {
    timeZone: LA_TZ,
    weekday: "short", month: "short", day: "numeric",
    hour: "numeric", minute: "2-digit", hour12: true,
  }).formatToParts(d).reduce((a, x) => { a[x.type] = x.value; return a; }, {});
  return `${p.weekday} ${p.month} ${p.day}, ${p.hour}:${p.minute} ${p.dayPeriod}`;
}

// Format a YYYY-MM-DD (or full ISO) date as "Jul 11". parseISO on a bare date
// yields local midnight, which is fine for a date-only label.
function fmtDay(iso) {
  if (!iso) return "—";
  try {
    return format(parseISO(iso), "MMM d");
  } catch {
    return iso;
  }
}
function fmtDayYear(iso) {
  if (!iso) return "—";
  try {
    return format(parseISO(iso), "MMM d, yyyy");
  } catch {
    return iso;
  }
}

// Human countdown + urgency tier from the period lock time (pay_period.lock_at).
//   tier: 'past' (red) | 'soon' (<24h, amber) | 'ok' (default)
function countdown(lockISO) {
  const deadlineLabel = fmtDeadlineLA(lockISO);
  if (!lockISO) return { tier: "ok", label: "", deadlineLabel };
  const deadline = new Date(lockISO);
  if (isNaN(deadline.getTime())) return { tier: "ok", label: "", deadlineLabel: "—" };
  const now = new Date();
  const mins = differenceInMinutes(deadline, now);
  if (mins <= 0) {
    return { tier: "past", label: "closed", deadlineLabel };
  }
  const hours = mins / 60;
  const days = Math.floor(hours / 24);
  let remain;
  if (days >= 1) remain = `${days} day${days === 1 ? "" : "s"} left`;
  else if (hours >= 1) remain = `${Math.floor(hours)} hour${Math.floor(hours) === 1 ? "" : "s"} left`;
  else remain = `${mins} min left`;
  return { tier: hours < 24 ? "soon" : "ok", label: remain, deadlineLabel };
}

const TIER_STYLES = {
  ok: "bg-muted text-foreground",
  soon: "bg-amber-100 text-amber-800 border border-amber-300",
  past: "bg-red-100 text-red-800 border border-red-300",
};

/**
 * Pay period header (step 1). Pure presentation — the parent owns the anchor
 * date and re-fetches get_pay_period() when the arrows fire.
 *
 * FIX 1 — renders the CURRENT / PREVIOUS / NEXT orientation banner on top.
 * FIX 4 — when `onCurrentPeriod` / `onLastPeriod` are supplied, shows the
 *          "Current period" / "Last period" quick toggle; the active one is
 *          highlighted off the period's orientation to today.
 */
// onPrev / onNext are optional: without one, that arrow is not drawn (the overseer's view-only board has neither arrow; she switches between Current period and Last period only).
export default function PayPeriodHeader({ payPeriod, loading, onPrev, onNext, onCurrentPeriod, onLastPeriod }) {
  // Re-render every 30s so the countdown stays live without a manual refresh.
  const [, setTick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => setTick((n) => n + 1), 30000);
    return () => clearInterval(t);
  }, []);

  const c = countdown(payPeriod?.lock_at);
  const kind = classifyPeriod(payPeriod);
  const showToggle = !!(onCurrentPeriod || onLastPeriod);

  return (
    <div className="space-y-3">
      <PayPeriodBanner period={payPeriod} />
      <div className="rounded-lg border border-border bg-card p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        {showToggle && (
          <div className="flex items-center gap-1 rounded-md border border-border p-0.5">
            <Button
              variant={kind === "current" ? "default" : "ghost"}
              size="sm"
              className="h-7"
              onClick={onCurrentPeriod}
              disabled={loading || !onCurrentPeriod}
            >
              Current period
            </Button>
            <Button
              variant={kind === "previous" ? "default" : "ghost"}
              size="sm"
              className="h-7"
              onClick={onLastPeriod}
              disabled={loading || !onLastPeriod}
            >
              Last period
            </Button>
          </div>
        )}
        <div className="flex items-center gap-2">
          {onPrev && (
          <Button
              variant="outline"
              size="icon"
              className="h-8 w-8"
              onClick={onPrev}
              disabled={loading}
              aria-label="Previous pay period"
            >
              <ChevronLeft className="h-4 w-4" />
            </Button>
          )}
          <div className="flex items-center gap-2">
            <CalendarDays className="h-5 w-5 text-muted-foreground" />
            <div>
              <div className="text-lg font-semibold leading-tight">
                Pay Period:{" "}
                {payPeriod
                  ? `${fmtDay(payPeriod.period_start)} – ${fmtDayYear(payPeriod.period_end)}`
                  : loading
                    ? "Loading…"
                    : "—"}
              </div>
              <div className="text-xs text-muted-foreground">
                {payPeriod ? (
                  <>
                    Week 1: {fmtDay(payPeriod.week1_start)} –{" "}
                    {fmtDay(offsetDay(payPeriod.week1_start, 6))}
                    {"   ·   "}
                    Week 2: {fmtDay(payPeriod.week2_start)} –{" "}
                    {fmtDay(offsetDay(payPeriod.week2_start, 6))}
                  </>
                ) : (
                  " "
                )}
              </div>
            </div>
          </div>
          {onNext && (
          <Button
              variant="outline"
              size="icon"
              className="h-8 w-8"
              onClick={onNext}
              disabled={loading}
              aria-label="Next pay period"
            >
              <ChevronRight className="h-4 w-4" />
            </Button>
          )}
        </div>

        <div className={`flex items-center gap-2 rounded-md px-3 py-1.5 text-sm font-medium ${TIER_STYLES[c.tier]}`}>
          <Clock className="h-4 w-4" />
          <span>
            Pay period closes {c.deadlineLabel}{c.label ? ` — ${c.label}` : ""}
          </span>
        </div>
      </div>
      </div>
    </div>
  );
}

// Add N days to a YYYY-MM-DD string (calendar arithmetic in UTC to avoid DST
// slips), returning YYYY-MM-DD. Used to derive each week's end from its start.
function offsetDay(iso, days) {
  if (!iso) return iso;
  const [Y, M, D] = iso.split("-").map(Number);
  const dt = new Date(Date.UTC(Y, M - 1, D + days));
  const mm = `${dt.getUTCMonth() + 1}`.padStart(2, "0");
  const dd = `${dt.getUTCDate()}`.padStart(2, "0");
  return `${dt.getUTCFullYear()}-${mm}-${dd}`;
}
