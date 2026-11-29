import React, { useState } from "react";
import { base44 } from "@/api/base44Client";
import { useQuery } from "@tanstack/react-query";
import { BadgeDollarSign, ChevronDown, ChevronUp, ExternalLink } from "lucide-react";
import { formatDateTimePT } from "@/lib/timezone";
import StorageLink from "@/components/ui/StorageLink";
import {
  activeRateExceptionProfiles,
  formatApprovalDate,
  formatRateMoney,
  formatRateWithSuffix,
  rateExceptionReasonLabel,
} from "@/lib/rateException";

// Informational violet/indigo banner surfaced in the resident profile's flag
// stack whenever an ACTIVE billing profile carries an approved rate exception.
// Deliberately NOT amber/red: a custom rate is approved business reality, not a
// problem to fix — the violet treatment keeps it distinct from the care-home /
// compliance warning flags it sits beside.
//
// One row per flagged profile (a resident can have MC Long-Term + PP Resident's
// Portion both flagged). Renders nothing at all when nothing is flagged.
//
// THE ONLY TRIGGER IS rate_exception === true (see src/lib/rateException.js) —
// never the reason, the notes, or a rate-vs-default comparison.

// Resolve a user_profile uuid → display name. Mirrors the lookup used by the
// Do-Not-Rehire banner; falls back gracefully so the row still renders if the
// lookup fails or the column is null.
function useFlaggedByName(userId) {
  const { data } = useQuery({
    queryKey: ["user-profile-name", userId],
    queryFn: () => base44.entities.User.filter({ id: userId }).then(r => r[0] || null),
    enabled: !!userId,
    staleTime: 5 * 60 * 1000,
  });
  if (!userId || !data) return null;
  const name = `${data.first_name || ""} ${data.last_name || ""}`.trim();
  return name || data.full_name || data.display_name || data.email || null;
}

function CustomRateRow({ profile }) {
  const [expanded, setExpanded] = useState(false);
  const flaggedBy = useFlaggedByName(profile.rate_exception_set_by);

  const rate = formatRateWithSuffix(profile.rate_amount, profile.rate_type);
  const standard = formatRateWithSuffix(profile.rate_exception_standard_rate, profile.rate_type);
  const approvedOn = formatApprovalDate(profile.rate_exception_approved_at);
  const reason = rateExceptionReasonLabel(profile.rate_exception_reason);
  // rate_exception_set_at is a column-backed timestamptz; PostgREST serializes
  // it with a numeric offset (…-07:00), not a trailing "Z". formatDateTimePT
  // parses the ISO string as-is and renders it in America/Los_Angeles — no
  // "append Z if missing" guard, which would mis-shift an offset timestamp.
  const flaggedAt = profile.rate_exception_set_at ? formatDateTimePT(profile.rate_exception_set_at) : null;
  const detailId = `custom-rate-detail-${profile.id}`;

  return (
    <div className="border-l-4 border-violet-500 bg-violet-50 px-3 py-2 dark:bg-violet-500/10">
      <div className="flex items-start gap-2">
        <BadgeDollarSign className="mt-0.5 h-4 w-4 shrink-0 text-violet-600 dark:text-violet-300" />
        <div className="min-w-0 flex-1">
          {/* Single logical line that wraps instead of scrolling at 380px. */}
          <p className="flex flex-wrap items-baseline gap-x-1.5 gap-y-0.5 text-xs text-violet-900 dark:text-violet-200">
            <span className="font-bold uppercase tracking-wide">Custom Rate</span>
            <span className="font-semibold">· {profile.payer_name || "Unknown payer"}</span>
            {rate && <span className="font-mono font-semibold">— {rate}</span>}
            {standard && <span className="text-violet-800 dark:text-violet-300">(standard {standard})</span>}
            {profile.rate_exception_authorized_by && (
              <span>· Approved by {profile.rate_exception_authorized_by}</span>
            )}
            {approvedOn && <span>· {approvedOn}</span>}
          </p>
        </div>
        <button
          type="button"
          onClick={() => setExpanded(v => !v)}
          aria-expanded={expanded}
          aria-controls={detailId}
          aria-label={expanded ? "Hide custom rate details" : "Show custom rate details"}
          className="shrink-0 rounded p-0.5 text-violet-700 hover:bg-violet-100 dark:text-violet-300 dark:hover:bg-violet-500/20"
        >
          {expanded ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
        </button>
      </div>

      {expanded && (
        <div id={detailId} className="mt-2 space-y-1 pl-6 text-xs text-violet-900 dark:text-violet-200">
          {reason && (
            <p><span className="font-semibold">Reason:</span> {reason}</p>
          )}
          {profile.rate_exception_notes && (
            <p className="break-words"><span className="font-semibold">Notes:</span> {profile.rate_exception_notes}</p>
          )}
          {profile.rate_exception_document_url && (
            <p>
              <StorageLink
                value={profile.rate_exception_document_url}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 font-medium underline hover:opacity-80"
              >
                <ExternalLink className="h-3 w-3" />Approval document
              </StorageLink>
            </p>
          )}
          {(flaggedBy || flaggedAt) && (
            <p className="text-violet-700 dark:text-violet-300">
              Flagged{flaggedBy ? ` by ${flaggedBy}` : ""}{flaggedAt ? ` on ${flaggedAt}` : ""}
            </p>
          )}
        </div>
      )}
    </div>
  );
}

export default function CustomRateBanner({ residentId, className = "" }) {
  // Same queryKey the resident page / billing tab already use, so this serves
  // from the React Query cache instead of issuing a second fetch.
  const { data: profiles = [] } = useQuery({
    queryKey: ["billing-profiles", residentId],
    queryFn: () => base44.entities.BillingProfile.filter({ resident_id: residentId }),
    enabled: !!residentId,
    staleTime: 30000,
  });

  const flagged = activeRateExceptionProfiles(profiles);
  if (flagged.length === 0) return null;

  return (
    <div className={`mb-4 space-y-1.5 overflow-hidden rounded-md ${className}`}>
      {flagged.map(profile => <CustomRateRow key={profile.id} profile={profile} />)}
    </div>
  );
}

// Compact violet chip for billing-profile list rows. Exported here (rather than
// duplicated per list) so every surface labels a flagged profile identically.
export function CustomRateChip({ profile, className = "" }) {
  if (profile?.rate_exception !== true) return null;
  const standard = formatRateMoney(profile.rate_exception_standard_rate);
  return (
    <span
      title={standard ? `Approved exception — standard rate ${standard}` : "Approved exception to the standard rate"}
      className={`inline-flex items-center gap-1 rounded-full border border-violet-300 bg-violet-50 px-2 py-0.5 text-xs font-medium text-violet-800 dark:border-violet-800 dark:bg-violet-500/10 dark:text-violet-200 ${className}`}
    >
      <BadgeDollarSign className="h-3 w-3" />Custom rate
    </span>
  );
}
