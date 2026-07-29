import React from "react";
import { AlertTriangle, CalendarCheck } from "lucide-react";
import { format, parseISO } from "date-fns";
import { classifyPeriod, periodKindMeta } from "@/lib/payPeriodClassify";

// "Jul 11 – Jul 24, 2026" for a period's date span. parseISO on a bare date is
// local midnight, which is fine for a date-only label.
function fmtRange(startISO, endISO) {
  const fmt = (iso, pattern) => {
    if (!iso) return "—";
    try { return format(parseISO(iso), pattern); } catch { return iso; }
  };
  return `${fmt(startISO, "MMM d")} – ${fmt(endISO, "MMM d, yyyy")}`;
}

/**
 * CURRENT / PREVIOUS / NEXT pay-period banner (FIX 1). Prominent, colour-coded,
 * and — for a NEXT (in-progress) period — carries a warning treatment plus the
 * explicit "not ready to pay" copy so payouts are never approved against the
 * wrong window. Pure presentation; the parent owns which period is shown.
 *
 * @param {{period_start?: string, period_end?: string}} period
 * @param {string} [todayISO] test override, forwarded to classifyPeriod
 * @param {string} [className]
 */
export default function PayPeriodBanner({ period, todayISO, className = "" }) {
  const kind = classifyPeriod(period, todayISO);
  const meta = periodKindMeta(kind);
  if (!meta) return null;

  const Icon = meta.warning ? AlertTriangle : CalendarCheck;
  return (
    <div
      role={meta.warning ? "alert" : undefined}
      className={`flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border-2 px-4 py-2.5 ${meta.banner} ${className}`}
    >
      <Icon className="h-5 w-5 shrink-0" aria-hidden="true" />
      <span className="text-sm font-bold uppercase tracking-wide">{meta.label}</span>
      <span className="text-xs font-medium opacity-80">
        {fmtRange(period.period_start, period.period_end)}
      </span>
      <span className="text-xs font-semibold">
        {meta.warning ? "This period is still in progress - not ready to pay." : meta.sublabel}
      </span>
    </div>
  );
}
