// ============================================================================
// Expense Coding — the Lyft/Uber ride-advance panel
// ============================================================================
// Shown when the row being coded is a ride charge. It proposes, in words, what
// the charge IS: either a repayable advance to a named worker (because a
// matching payroll deduction exists), or a transportation cost the company
// bore (because no deduction does). Nothing is ever saved from here — every
// path sets up the allocation form and waits for Save, exactly like the
// check-register and payee-match banners above it.
//
// WHY BOTH COMPANIES ARE PRINTED AND NEITHER IS CHECKED (owner decision,
// 2026-11-23). The card that paid for the ride and the company that runs the
// worker's payroll are usually DIFFERENT companies — 14 of the 15 reviewed
// charges sit on the Villa Natomas card while the deductions span eight
// companies. So the LLCs are shown side by side for the accountant to see, and
// are deliberately NOT part of the match: requiring them to agree would have
// rejected 15 of the 16 real matches. No intercompany transfer is created and
// no money moves; the card's company books the charge, as it does today.
//
// WHY THE WORKER'S NAME CARRIES A WARNING (owner decision, 2026-11-23). Two
// active workers are Donovan Williams Jr and Donnovan Williams Sr — different
// people, and Jr has an unmatched ride deduction of his own. A panel that
// prints only a name invites confirming the wrong Williams by reflex, so when a
// suggested worker's name is within one edit of another active worker's the
// panel says so and shows the worker id.
// ============================================================================

import React from "react";
import { AlertTriangle, Car, Link2, UserCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { llcShortName } from "@/lib/llcLabel";
import {
  NO_DEDUCTION_NOTE,
  TRANSPORTATION_CODE,
  WORKER_ADVANCE_CODE,
  WORKER_ADVANCE_NAME,
  describeRideCharge,
  workerLabel,
  workerNameAmbiguity,
} from "@/lib/rideAdvanceMatch";

function money(value) {
  return `$${Math.abs(Number(value) || 0).toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

/** "Villa Natomas card · Vita Bella payroll" — the two companies, named. */
function LlcPair({ chargeLlcId, deductionLlcId, llcByCode }) {
  const card = chargeLlcId ? llcShortName(chargeLlcId, llcByCode) : "unknown company";
  const payroll = deductionLlcId ? llcShortName(deductionLlcId, llcByCode) : "unknown company";
  const same = chargeLlcId && deductionLlcId && chargeLlcId === deductionLlcId;
  return (
    <p className="text-xs mt-1 opacity-90">
      <span className="font-medium">{card}</span> paid for the ride
      {same ? (
        <> and runs this payroll.</>
      ) : (
        <>
          ; <span className="font-medium">{payroll}</span> takes the deduction. Different companies —
          the card&apos;s company keeps the charge and no transfer between them is created.
        </>
      )}
    </p>
  );
}

/**
 * The warning that stops the wrong near-identical name being confirmed.
 *
 * Rendered as its own block BELOW the line, never inside the sentence: spliced
 * into the middle of "Donnovan Williams Sr — $12.72 deducted on ..." it broke
 * the sentence in half and the amount read as part of the warning.
 */
function NameWarning({ staffList, staffId }) {
  const { ambiguous, others } = workerNameAmbiguity(staffList, staffId);
  if (!ambiguous) return null;
  return (
    <p className="mt-1 text-xs rounded px-2 py-1 bg-amber-100 text-amber-900 border border-amber-300">
      <AlertTriangle className="w-3 h-3 inline mr-1 -mt-0.5" />
      Another active worker has almost the same name
      {others.length === 1 ? ` (${workerLabel(others[0])})` : ""}. Check this is the right person —
      worker id <code className="font-mono">{staffId}</code>.
    </p>
  );
}

function DeductionLine({ deduction, staffList, llcByCode, chargeLlcId }) {
  const member = (staffList || []).find((s) => s.id === deduction.staff_id);
  return (
    <div>
      <p>
        <span className="font-semibold">{workerLabel(member)}</span> — {money(deduction.amount)}{" "}
        deducted on the {deduction.period_start} to {deduction.period_end} pay period
      </p>
      <LlcPair chargeLlcId={chargeLlcId} deductionLlcId={deduction.llc_id} llcByCode={llcByCode} />
      <NameWarning staffList={staffList} staffId={deduction.staff_id} />
    </div>
  );
}

/**
 * @param {object} props
 * @param {object} props.suggestion  buildRideSuggestion() output
 * @param {object} props.charge      the bank_transaction being coded
 * @param {Array}  props.staffList   staff rows (for names + the ambiguity check)
 * @param {object} props.llcByCode   llc rows keyed by llc_id
 * @param {(deduction: object) => void} props.onAcceptAdvance
 *        code as a worker advance (150) to that deduction's worker, and remember the link
 * @param {() => void} props.onChooseAdvanceNoDeduction
 *        code as a worker advance (150) with no deduction behind it — worker picked by hand
 * @param {() => void} props.onChooseCompanyPays
 *        code as Transportation (240) with the "no deduction found yet" note
 * @param {() => void} props.onDismiss
 */
export default function RideAdvanceSuggestion({
  suggestion,
  charge,
  staffList = [],
  llcByCode = {},
  onAcceptAdvance,
  onChooseAdvanceNoDeduction,
  onChooseCompanyPays,
  onDismiss,
}) {
  if (!suggestion || suggestion.kind === "not_a_ride") return null;
  const { kind, deduction, candidates, waiting } = suggestion;

  // Already recorded. Read-only: the deduction is spoken for, and the only way
  // to move it is to void this coding.
  if (kind === "linked") {
    return (
      <div className="flex items-start gap-2 p-3 rounded-md bg-emerald-50 text-emerald-900 border border-emerald-200 text-sm">
        <UserCheck className="w-4 h-4 mt-0.5 shrink-0" />
        <div className="flex-1 min-w-0">
          <p className="font-medium">This ride is already linked to a payroll deduction.</p>
          <DeductionLine
            deduction={deduction}
            staffList={staffList}
            llcByCode={llcByCode}
            chargeLlcId={charge?.llc_id}
          />
          <p className="text-xs mt-1">
            It will not be offered against any other charge, so the worker cannot be charged for this
            ride twice.
          </p>
        </div>
      </div>
    );
  }

  // Exactly one candidate, and that candidate fits no other charge. The only
  // case that pre-fills.
  if (kind === "one") {
    return (
      <div className="flex items-start gap-2 p-3 rounded-md bg-sky-50 text-sky-900 border border-sky-200 text-sm">
        <Car className="w-4 h-4 mt-0.5 shrink-0" />
        <div className="flex-1 min-w-0">
          <p className="font-medium">
            This looks like a worker advance, not a transportation cost.
          </p>
          <DeductionLine
            deduction={deduction}
            staffList={staffList}
            llcByCode={llcByCode}
            chargeLlcId={charge?.llc_id}
          />
          <p className="text-xs mt-1">
            Confirming codes it to {WORKER_ADVANCE_CODE} {WORKER_ADVANCE_NAME} against that worker and
            records the link. Nothing is saved until you click Save.
          </p>
        </div>
        <Button size="sm" className="h-7 text-xs shrink-0" onClick={() => onAcceptAdvance(deduction)}>
          Use this
        </Button>
        <Button
          size="sm"
          variant="ghost"
          className="h-7 text-xs text-sky-800 hover:text-sky-950 shrink-0"
          onClick={onDismiss}
        >
          Not a match
        </Button>
      </div>
    );
  }

  // One candidate that ALSO fits another charge, or several candidates. Both are
  // pick-lists and neither pre-fills anything.
  if (kind === "contested" || kind === "many") {
    return (
      <div className="p-3 rounded-md bg-amber-50 border border-amber-300 text-sm space-y-2">
        <p className="font-medium text-amber-900 flex items-center gap-1.5">
          <Link2 className="w-4 h-4 shrink-0" />
          {kind === "many"
            ? `${candidates.length} ride deductions match ${money(charge?.amount)} in this date range — pick the right one:`
            : "One ride deduction matches this amount, but it also matches another ride charge — pick deliberately:"}
        </p>
        <div className="space-y-1">
          {candidates.map(({ deduction: cand, alsoFits }) => (
            <div
              key={cand.id}
              className="rounded-md border border-amber-200 bg-background px-3 py-2 text-xs space-y-1"
            >
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <DeductionLine
                    deduction={cand}
                    staffList={staffList}
                    llcByCode={llcByCode}
                    chargeLlcId={charge?.llc_id}
                  />
                </div>
                <Button
                  size="sm"
                  className="h-7 text-xs shrink-0"
                  onClick={() => onAcceptAdvance(cand)}
                >
                  Use this
                </Button>
              </div>
              {alsoFits.length > 0 && (
                <p className="text-amber-800">
                  Also matches {alsoFits.length === 1 ? "this charge" : "these charges"}:{" "}
                  {alsoFits.map(describeRideCharge).join("; ")}. Linking it here means it will not be
                  offered against {alsoFits.length === 1 ? "that one" : "those"}.
                </p>
              )}
            </div>
          ))}
          <button
            type="button"
            onClick={onChooseCompanyPays}
            className="text-xs text-amber-900 underline hover:text-amber-950"
          >
            None of these — the company paid for this ride
          </button>
        </div>
      </div>
    );
  }

  // No deduction. The accountant decides which it is; the default is the
  // long-standing behaviour (Transportation), carrying a note that says WHY.
  return (
    <div className="p-3 rounded-md bg-slate-50 border border-slate-300 text-sm space-y-2">
      <p className="font-medium text-slate-900 flex items-center gap-1.5">
        <Car className="w-4 h-4 shrink-0" />
        No matching ride deduction found yet.
      </p>
      <p className="text-xs text-slate-700">
        Defaulting to {TRANSPORTATION_CODE} Transportation with the note &ldquo;{NO_DEDUCTION_NOTE}
        &rdquo;. If this ride is being repaid, code it as an advance instead and name the worker.
      </p>
      {waiting?.length > 0 && (
        <p className="text-xs rounded px-2 py-1 bg-amber-100 text-amber-900 border border-amber-300">
          <AlertTriangle className="w-3 h-3 inline mr-1 -mt-0.5" />
          {waiting.length === 1 ? "A deduction matches" : `${waiting.length} deductions match`} this
          amount and date range but {waiting.length === 1 ? "has" : "have"} not been applied to a
          payout yet, so {waiting.length === 1 ? "it is" : "they are"} not offered:{" "}
          {waiting
            .map((w) => `${money(w.amount)} (${w.period_start} to ${w.period_end})`)
            .join("; ")}
          . Code it as Transportation for now, or wait until the payout is applied.
        </p>
      )}
      <div className="flex items-center gap-2 flex-wrap">
        <Button size="sm" variant="outline" className="h-7 text-xs" onClick={onChooseAdvanceNoDeduction}>
          Advance to a worker
        </Button>
        <Button size="sm" variant="outline" className="h-7 text-xs" onClick={onChooseCompanyPays}>
          Company pays
        </Button>
        <Badge variant="outline" className="text-[10px]">
          nothing is saved until you click Save
        </Badge>
      </div>
    </div>
  );
}
