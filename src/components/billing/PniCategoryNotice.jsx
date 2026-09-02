import React from "react";
import { Button } from "@/components/ui/button";
import { Wallet, X } from "lucide-react";
import { PNI_WARNING_MESSAGE } from "@/lib/invoiceFormGuards";

/**
 * ADVISORY notice shown above Save on the invoice forms when a charge looks
 * like a personal-needs (PNI) purchase — the 2026-08-27 "Transportation to the
 * DMV" incident, where a $150 PNI charge was invoiced and emailed to a
 * conservator with no warning.
 *
 * It is a PROMPT, never a block: "Continue as invoice" dismisses it with no
 * reason required, and Save stays enabled the whole time. Legitimate exceptions
 * exist (a contracted transportation line billed to a payer), so the operator
 * decides.
 *
 * Props:
 *   terms      — matched PNI terms, shown so the operator sees what triggered it
 *   onRecordPni — hand off to the resident's PNI tab, prefilled
 *   onDismiss   — hide the notice for the rest of this dialog session
 */
export default function PniCategoryNotice({ terms = [], onRecordPni, onDismiss }) {
  return (
    <div
      className="p-3 rounded-lg bg-amber-50 border border-amber-300 text-sm text-amber-900 space-y-2"
      role="status"
    >
      <div className="flex items-start gap-2">
        <Wallet className="w-4 h-4 mt-0.5 shrink-0 text-amber-700" aria-hidden="true" />
        <div className="space-y-1">
          <p>{PNI_WARNING_MESSAGE}</p>
          {terms.length > 0 && (
            <p className="text-xs text-amber-800">
              Matched: {terms.join(", ")}
            </p>
          )}
        </div>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          size="sm"
          onClick={onRecordPni}
          className="bg-amber-600 hover:bg-amber-700 text-white"
        >
          <Wallet className="w-3.5 h-3.5 mr-1.5" />Record as PNI purchase
        </Button>
        <Button
          type="button"
          size="sm"
          variant="outline"
          onClick={onDismiss}
          className="border-amber-300 text-amber-800 hover:bg-amber-100"
        >
          <X className="w-3.5 h-3.5 mr-1.5" />Continue as invoice
        </Button>
      </div>
    </div>
  );
}
