import React from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { AlertTriangle, HandCoins, History, Quote, ShieldCheck } from "lucide-react";
import {
  LATE_FEE_NOTE,
  agreedWithLine,
  arrangementSentence,
  carryingPriorPeriodLine,
  describePeriodStatus,
  monthsToClearSentence,
  periodToneBadgeClass,
  planKindLabel,
  planMoney,
  planStatusBadgeClass,
  planStatusLabel,
} from "@/lib/paymentArrangements";

/**
 * ArrangementCard — one payment arrangement, as it stands today.
 *
 * EVERY VERDICT ON THIS CARD IS THE DATABASE'S.
 * `payment_plan_period_status()` decides met / overdue / carried / months to
 * clear, and it is the same function `build_collections_worklist()` runs to
 * decide whether the case appears on the queue. The card says what that
 * function said; it does not re-derive any of it. Otherwise the card and the
 * queue could disagree about the same person on the same morning — which is
 * exactly how the old client-side worklist drifted from the sweep.
 *
 * FOUR THINGS, IN THIS ORDER
 *   1. What was agreed, in one sentence, plus who agreed it and their words.
 *   2. This period: kept, or expected by a date, with what has landed so far.
 *   3. The balance, and for a pay-down how many months it will take. Grace is
 *      48 months at $25. That is not a reason to chase her — it is a number
 *      leadership should be able to see.
 *   4. Anything CARRIED from an earlier period, shown for every kind. Linda
 *      carries $15,200 even though it does not put her back in the queue before
 *      the 20th, and the one screen that knows must not decline to mention it.
 */

function ToneDot({ tone }) {
  const cls =
    tone === "met" ? "bg-emerald-500" : tone === "missed" ? "bg-red-500" : "bg-amber-500";
  return <span className={`inline-block w-2 h-2 rounded-full shrink-0 ${cls}`} aria-hidden="true" />;
}

export default function ArrangementCard({
  plan,
  status,
  isLoading = false,
  onRecord,
  onCancel,
  canRecord = true,
  className = "",
}) {
  if (isLoading) {
    return (
      <Card className={className}>
        <CardContent className="p-3 text-xs text-muted-foreground">Loading arrangement…</CardContent>
      </Card>
    );
  }

  // No arrangement on file. The empty state is an OFFER, not a blank: the whole
  // problem was that the arrangement lived in somebody's head.
  if (!plan) {
    return (
      <Card className={className}>
        <CardContent className="p-3 flex items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="text-sm font-medium flex items-center gap-1.5">
              <HandCoins className="w-4 h-4 text-muted-foreground" aria-hidden="true" />
              No payment arrangement on file
            </p>
            <p className="text-xs text-muted-foreground mt-0.5">
              If something has been agreed — a monthly amount against an old balance, instalments
              inside the month, or simply a later pay date — record it so the queue stops chasing
              and the next person can see what was promised.
            </p>
          </div>
          {onRecord && (
            <Button size="sm" variant="outline" className="shrink-0" onClick={onRecord} disabled={!canRecord}>
              Record arrangement
            </Button>
          )}
        </CardContent>
      </Card>
    );
  }

  const period = describePeriodStatus(status);
  const carried = carryingPriorPeriodLine(status);
  const months = monthsToClearSentence(status?.months_to_clear);
  const agreed = agreedWithLine(plan);
  const balance = status ? Number(status.balance) || 0 : null;
  const misses = Number(status?.consecutive_misses ?? plan.consecutive_misses) || 0;

  return (
    <Card className={className}>
      <CardContent className="p-3 space-y-2.5">
        {/* What was agreed */}
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex items-center gap-1.5 flex-wrap">
              <HandCoins className="w-4 h-4 text-muted-foreground shrink-0" aria-hidden="true" />
              <span className="text-sm font-semibold">Payment arrangement</span>
              <Badge variant="outline" className="text-[10px]">{planKindLabel(plan.kind)}</Badge>
              <Badge variant="outline" className={`text-[10px] ${planStatusBadgeClass(plan.status)}`}>
                {planStatusLabel(plan.status)}
              </Badge>
            </div>
            <p className="text-sm mt-1">{arrangementSentence(plan)}</p>
            {agreed && <p className="text-xs text-muted-foreground mt-0.5">{agreed}</p>}
          </div>
          {onCancel && plan.status === "active" && (
            <Button
              size="sm"
              variant="ghost"
              className="h-7 text-xs text-red-600 hover:text-red-700 shrink-0"
              onClick={onCancel}
            >
              Cancel
            </Button>
          )}
        </div>

        {/* Their own words. Quoted, never paraphrased. */}
        {plan.terms_note && (
          <p className="flex items-start gap-1.5 text-xs text-foreground bg-muted/40 rounded px-2.5 py-2">
            <Quote className="w-3 h-3 shrink-0 mt-0.5 text-muted-foreground" aria-hidden="true" />
            <span className="whitespace-pre-wrap">{plan.terms_note}</span>
          </p>
        )}

        {/* This period, straight off the RPC */}
        {period && (
          <div className="flex items-center gap-2 flex-wrap">
            <Badge variant="outline" className={`text-[10px] gap-1.5 ${periodToneBadgeClass(period.tone)}`}>
              <ToneDot tone={period.tone} />
              {period.headline}
            </Badge>
            {period.detail && <span className="text-xs text-muted-foreground">{period.detail}</span>}
          </div>
        )}

        {/* Balance + how long it takes */}
        <div className="flex items-center gap-x-4 gap-y-1 flex-wrap text-xs">
          {balance !== null && (
            <span>
              Balance <strong className="text-foreground">{planMoney(balance)}</strong>
            </span>
          )}
          {months && (
            <span className="font-medium text-amber-800 bg-amber-50 border border-amber-200 rounded px-2 py-0.5">
              {months}
            </span>
          )}
          {misses > 0 && (
            <span className="text-red-700">
              {misses} consecutive miss{misses === 1 ? "" : "es"}
            </span>
          )}
        </div>

        {/* Carried from an earlier period — shown for EVERY kind. */}
        {carried && (
          <p
            className={`flex items-start gap-1.5 text-xs rounded px-2.5 py-2 border ${
              carried.forcesQueue
                ? "text-red-800 bg-red-50 border-red-200"
                : "text-amber-900 bg-amber-50 border-amber-200"
            }`}
          >
            {carried.forcesQueue ? (
              <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" aria-hidden="true" />
            ) : (
              <History className="w-3.5 h-3.5 shrink-0 mt-0.5" aria-hidden="true" />
            )}
            <span>
              {carried.text} <span className="opacity-80">{carried.note}</span>
            </span>
          </p>
        )}

        {plan.status === "active" && (
          <p className="flex items-start gap-1.5 text-[11px] text-emerald-800">
            <ShieldCheck className="w-3 h-3 shrink-0 mt-0.5" aria-hidden="true" />
            {LATE_FEE_NOTE}
          </p>
        )}
      </CardContent>
    </Card>
  );
}
