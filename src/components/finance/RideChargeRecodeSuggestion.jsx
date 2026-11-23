// ============================================================================
// The reverse direction: a ride deduction exists, is its charge already on file?
// ============================================================================
// Expense Coding's panel answers "this charge — whose deduction is it?". This
// one answers the other half: an office user has just entered (or applied) a
// Lyft/Uber deduction, and the card charge it repays is very often already
// imported and already coded to Transportation (240). Left alone, the home
// keeps a transportation expense it is actually being repaid for.
//
// IT IS READ-ONLY, DELIBERATELY. It writes nothing, it changes no payroll row,
// and it cannot re-code anything itself — it names the charge and links to the
// row in Expense Coding, where an accountant confirms the re-code with the full
// panel, the worker field and the Save button. That is the reason it may be
// shown for a deduction that has not been applied to a payout yet: nothing here
// can be wrong about money, it can only point somewhere.
//
// WHY IT IS A SEPARATE COMPONENT and not a change to the payroll dialog's save
// path: the dialog's write path is money-affecting payroll code with its own
// hard-won rules about direction and periods. This adds a panel beside it and
// touches none of that.
// ============================================================================

import React from "react";
import { useQuery } from "@tanstack/react-query";
import { Car, ExternalLink } from "lucide-react";
import {
  TRANSPORTATION_CODE,
  WORKER_ADVANCE_CODE,
  findRideChargesForDeduction,
  isRideDeduction,
  rideChargeLink,
  rideChargeLinkLabel,
  rideDeductionIsLinked,
} from "@/lib/rideAdvanceMatch";
import { fetchRideChargesForDeduction } from "@/lib/rideAdvanceMatchApi";

function money(value) {
  return `$${Math.abs(Number(value) || 0).toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

function stateWords(currentCode) {
  if (currentCode === WORKER_ADVANCE_CODE) {
    return "already coded as a worker advance — nothing to do";
  }
  if (currentCode === TRANSPORTATION_CODE) {
    return `coded to ${TRANSPORTATION_CODE} Transportation — suggest re-coding to ${WORKER_ADVANCE_CODE}`;
  }
  if (currentCode === null || currentCode === undefined) {
    return `not coded yet — code it to ${WORKER_ADVANCE_CODE} when it reaches the queue`;
  }
  return `coded to ${currentCode} — check whether it should be ${WORKER_ADVANCE_CODE}`;
}

/**
 * @param {object} props
 * @param {object} props.deduction  the staff_payroll_adjustment row just entered or applied
 */
export default function RideChargeRecodeSuggestion({ deduction }) {
  const eligible = isRideDeduction(deduction) && !rideDeductionIsLinked(deduction);

  const { data } = useQuery({
    queryKey: ["ride-charge-for-deduction", deduction?.id],
    queryFn: () => fetchRideChargesForDeduction(deduction),
    enabled: eligible && !!deduction?.id,
    staleTime: 60_000,
  });

  if (!eligible || !data) return null;

  const matches = findRideChargesForDeduction(data.pool, deduction, (c) => data.codings?.[c.id]);
  if (matches.length === 0) return null;

  return (
    <div className="mt-3 p-3 rounded-md bg-sky-50 border border-sky-200 text-sm">
      <p className="font-medium text-sky-900 flex items-center gap-1.5">
        <Car className="w-4 h-4 shrink-0" />
        {matches.length === 1
          ? "A matching Lyft/Uber charge is already on file."
          : `${matches.length} matching Lyft/Uber charges are already on file.`}
      </p>
      <p className="text-xs text-sky-800 mt-1">
        {money(deduction.amount)} is being deducted, so the card charge is a repayable advance to this
        worker, not the home&apos;s transportation cost. Open it in Expense Coding to confirm the
        change of category — nothing is changed from here.
      </p>
      <ul className="mt-2 space-y-1">
        {matches.map(({ charge, currentCode }) => (
          <li key={charge.id} className="text-xs flex items-center justify-between gap-2">
            <span className="truncate">
              {charge.transaction_date} · {money(charge.amount)}
              {charge.card_last_four ? ` · card ${charge.card_last_four}` : ""} —{" "}
              <span className="opacity-90">{stateWords(currentCode)}</span>
            </span>
            <a
              href={rideChargeLink(charge, currentCode)}
              target="_blank"
              rel="noreferrer"
              className="shrink-0 inline-flex items-center gap-1 text-sky-800 underline hover:text-sky-950"
            >
              {rideChargeLinkLabel(currentCode)} <ExternalLink className="w-3 h-3" />
            </a>
          </li>
        ))}
      </ul>
      {matches.length > 1 && (
        <p className="text-[11px] text-sky-800 mt-2">
          More than one charge matches this amount and date range, so which one this deduction repays
          is a judgement — Expense Coding will ask rather than guess.
        </p>
      )}
    </div>
  );
}
