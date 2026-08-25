import React from "react";
import { StickyNote } from "lucide-react";
import { payoutNoteText } from "@/lib/bedLeasePayoutNote";

/**
 * Highlighted, read-only callout for a bed-lease home's `notes` field.
 *
 * These notes carry the home's payout instructions — who the payment is made
 * out to, which bank account it goes to ("pay to Home Care El Shamah LLC") — so
 * they render up top on the home detail page and inside Record Payout, where
 * staff see them BEFORE sending money. Renders nothing when the home has no
 * note. Never editable here: the field is maintained on the home record.
 */
export default function PayoutNoteCallout({ note, label = "Payout notes", className = "" }) {
  const text = payoutNoteText(note);
  if (!text) return null;

  return (
    <div
      className={`rounded-lg border border-amber-300 bg-amber-50 text-amber-900 px-4 py-3 ${className}`}
    >
      <div className="flex items-start gap-2.5">
        <StickyNote className="w-4 h-4 mt-0.5 shrink-0 text-amber-600" />
        <div className="min-w-0">
          <p className="text-[11px] font-bold uppercase tracking-wide text-amber-800">{label}</p>
          <p className="text-sm whitespace-pre-wrap break-words mt-1">{text}</p>
        </div>
      </div>
    </div>
  );
}
