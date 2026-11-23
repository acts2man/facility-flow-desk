// ============================================================================
// Expense Coding — "rides already deducted, but still coded as an expense"
// ============================================================================
// The reverse direction, on the screen where it can actually be acted on.
//
// A ride deduction can be entered OR applied to a payout long after the card
// charge was imported and coded. By then the charge is sitting on 240
// Transportation with no worker on it, which says the home bore the cost — when
// in fact the worker is repaying it. Nothing in the system noticed, which is
// how 15 of these accumulated to $377.12 before anybody joined them up.
//
// This is the standing worklist for that: ride deductions with no linked charge
// whose matching charge exists and is NOT yet coded as a worker advance. It is
// read-only — each row links to the charge in the coding queue, where the full
// panel asks for confirmation and the Save button does the work. Renders
// nothing at all when the list is empty, which is the intended steady state.
// ============================================================================

import React, { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Car, ChevronDown, ChevronRight, ExternalLink } from "lucide-react";
import {
  WORKER_ADVANCE_CODE,
  findRideChargesForDeduction,
  rideChargeLink,
  rideChargeLinkLabel,
  workerLabel,
  workerNameAmbiguity,
} from "@/lib/rideAdvanceMatch";
import {
  fetchRideChargeCodings,
  fetchRideChargePool,
  fetchRideDeductions,
} from "@/lib/rideAdvanceMatchApi";

function money(value) {
  return `$${Math.abs(Number(value) || 0).toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

/**
 * @param {object} props
 * @param {Array} props.staffList  staff rows, for names and the near-identical-name warning
 */
export default function RideAdvanceRecodeQueue({ staffList = [] }) {
  const [open, setOpen] = useState(false);

  const { data } = useQuery({
    queryKey: ["ride-advance-recode-queue"],
    queryFn: async () => {
      const deductions = await fetchRideDeductions();
      const unlinked = deductions.filter((d) => !d.ride_bank_transaction_id);
      if (unlinked.length === 0) return { rows: [] };
      const pool = await fetchRideChargePool(unlinked);
      const codings = await fetchRideChargeCodings(pool.map((c) => c.id));

      // A charge already claimed by another deduction is not on offer here.
      const claimed = new Set(
        deductions.map((d) => d.ride_bank_transaction_id).filter(Boolean)
      );

      const rows = [];
      for (const deduction of unlinked) {
        const matches = findRideChargesForDeduction(pool, deduction, (c) => codings[c.id]).filter(
          (m) => !claimed.has(m.charge.id) && !m.alreadyAdvance
        );
        if (matches.length > 0) rows.push({ deduction, matches });
      }
      return { rows };
    },
    staleTime: 60_000,
  });

  const rows = useMemo(() => data?.rows || [], [data]);
  if (rows.length === 0) return null;

  const total = rows.reduce((sum, r) => sum + Math.abs(Number(r.deduction.amount) || 0), 0);

  return (
    <div className="rounded-md border border-sky-200 bg-sky-50 px-3 py-2 mb-4">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="flex w-full items-center gap-1.5 text-sm font-medium text-sky-900"
      >
        {open ? <ChevronDown className="w-4 h-4" /> : <ChevronRight className="w-4 h-4" />}
        <Car className="w-4 h-4" />
        {rows.length} ride{rows.length === 1 ? "" : "s"} deducted from a worker but still coded as an
        expense
        <span className="ml-auto tabular-nums">{money(total)}</span>
      </button>

      {open && (
        <>
          <p className="mt-1.5 text-xs text-sky-800">
            The worker is repaying these rides, so the charge belongs on {WORKER_ADVANCE_CODE} Worker
            Advances (Repayable) against them — not on the home&apos;s Transportation. Open each
            charge to confirm; nothing is changed from here.
          </p>
          <ul className="mt-2 space-y-1.5">
            {rows.map(({ deduction, matches }) => {
              const member = staffList.find((s) => s.id === deduction.staff_id);
              const { ambiguous, others } = workerNameAmbiguity(staffList, deduction.staff_id);
              return (
                <li key={deduction.id} className="text-xs">
                  <span className="font-medium">{workerLabel(member)}</span>{" "}
                  <span className="tabular-nums">{money(deduction.amount)}</span>{" "}
                  <span className="opacity-80">
                    · deducted on {deduction.period_start} to {deduction.period_end}
                    {deduction.applied === true ? "" : " · not applied to a payout yet"}
                  </span>
                  {ambiguous && (
                    <span className="ml-1 rounded px-1 py-0.5 bg-amber-100 text-amber-900 border border-amber-300">
                      name almost matches {others.map(workerLabel).join(", ")} — id{" "}
                      <code className="font-mono">{deduction.staff_id}</code>
                    </span>
                  )}
                  <ul className="ml-4 mt-0.5 space-y-0.5">
                    {matches.map(({ charge, currentCode }) => (
                      <li key={charge.id} className="flex items-center gap-2">
                        <span className="truncate opacity-90">
                          charge {charge.transaction_date} · {money(charge.amount)}
                          {currentCode === null ? " · not coded yet" : ` · now on ${currentCode}`}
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
                    <p className="ml-4 text-[11px] text-amber-800">
                      More than one charge matches — Expense Coding will ask which, not guess.
                    </p>
                  )}
                </li>
              );
            })}
          </ul>
        </>
      )}
    </div>
  );
}
