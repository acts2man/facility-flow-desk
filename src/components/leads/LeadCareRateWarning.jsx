// Placement-side warning: a lead whose assessment shows bedridden, hospice or wounds needs a higher rate.
// The database (lead_care_rate__raise) alerts the Home Director and executives once per lead.
// This banner only warns; it never changes a rate, a billing profile or an invoice.
import React from "react";
import { AlertTriangle } from "lucide-react";
import { leadCareRateReasons } from "@/lib/careOrders";

const CLOSED = new Set(["placed", "closed_lost"]);

export default function LeadCareRateWarning({ lead, preAssessment, inPersonAssessment }) {
  if (!lead || CLOSED.has(lead.status)) return null;
  const reasons = leadCareRateReasons(preAssessment, inPersonAssessment);
  if (reasons.length === 0) return null;
  return (
    <div className="mb-4 flex items-start gap-3 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900" role="alert">
      <AlertTriangle className="mt-0.5 h-5 w-5 flex-shrink-0 text-amber-600" />
      <div>
        <p className="font-semibold">The rate needs to go up: the assessment shows {reasons.join(", ").toLowerCase()}.</p>
        <p className="mt-0.5 text-xs">
          These residents need extra staffing (bedridden residents are turned every 2 hours). The Home Director and executives have been
          notified to make sure the right rate is charged. Nothing is changed on billing automatically.
        </p>
      </div>
    </div>
  );
}
