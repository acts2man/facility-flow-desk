import React from "react";
import { Link } from "react-router-dom";
import { sourceLabel } from "@/lib/leadCardFields";
import { leadPayerText, outsideCompanyInfo } from "@/lib/assessmentLeadFacts";

// Read-only views of lead-card facts for the assessment forms. A lead-card fact
// is edited ONLY on the lead card; these never write anything. Same box and link
// style as PreScreen's Source of Referral.

// onNavigate runs on click. Returning false cancels the navigation (the user
// chose to stay); anything else lets the link go and the form close.
export function ChangeOnLeadCardLink({ leadId, onNavigate }) {
  return (
    <Link
      to={`/leads/${leadId}`}
      onClick={(e) => { if (onNavigate && onNavigate(e) === false) e.preventDefault(); }}
      className="mt-1 inline-block text-sm text-primary underline"
    >
      Change on lead card
    </Link>
  );
}

function Box({ children }) {
  return <div className="rounded-md border border-border bg-muted/40 px-3 py-3 text-base">{children}</div>;
}

function Line({ label, children }) {
  return (
    <div className="flex justify-between gap-3 text-sm py-0.5">
      <span className="text-muted-foreground">{label}</span>
      <span className="font-medium text-foreground text-right">{children}</span>
    </div>
  );
}

const NOT_SET = <span className="text-amber-700">Not set</span>;

// Source of referral, read-only, with the link.
export function SourceReadOnly({ lead, leadId, onNavigate }) {
  return (
    <div>
      <Box>
        {sourceLabel(lead) || <span className="text-amber-700">Not set - set it on the lead card</span>}
      </Box>
      <ChangeOnLeadCardLink leadId={leadId} onNavigate={onNavigate} />
    </div>
  );
}

// Primary payer, read-only, with the link.
export function PayerReadOnly({ lead, payerAliases, leadId, onNavigate }) {
  return (
    <div>
      <Box>
        {leadPayerText(lead, payerAliases) || <span className="text-amber-700">Not set - set it on the lead card</span>}
      </Box>
      <ChangeOnLeadCardLink leadId={leadId} onNavigate={onNavigate} />
    </div>
  );
}

// The outside company and its fee (only when the lead uses one).
export function OutsideCompanyReadOnly({ lead }) {
  const info = outsideCompanyInfo(lead);
  if (!info) return null;
  return (
    <>
      <Line label="Outside company">{info.company || NOT_SET}</Line>
      <Line label="Fee">{info.fee || NOT_SET}</Line>
    </>
  );
}

// Full Assessment, Sign-off tab: advisor, source and (only if used) the outside
// company with its fee, all read from the lead.
export function PlacementReadOnly({ lead, leadId, onNavigate }) {
  return (
    <div>
      <div className="space-y-0.5">
        <Line label="Senior Advisor">{lead?.assigned_agent || "Not set"}</Line>
        <Line label="Source">{sourceLabel(lead) || NOT_SET}</Line>
        <OutsideCompanyReadOnly lead={lead} />
      </div>
      <ChangeOnLeadCardLink leadId={leadId} onNavigate={onNavigate} />
    </div>
  );
}
