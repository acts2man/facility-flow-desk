// Intake-checklist engine — pure, side-effect-free.
//
// Given a resident plus their billing profiles, the full PayerAlias list, and
// their insurance policies, this derives the two intake tracks:
//   - compliance (owner: Alyssa) — insurance, PCP, wrap packet, income setup
//   - billing    (owner: Desiree) — profile active, secondary, auth, rate, contact
//
// Each item is { key, label, applicable, done, statusText, linkTab }. Compute
// `applicable` first; `done` only carries meaning when `applicable` is true.
// A track's counts only ever consider applicable items.
//
// Defensive by construction: missing resident / profiles / aliases / policies
// are tolerated without throwing (everything degrades to "not applicable" or
// "not done").

import {
  getPrimaryProfile,
  getSecondaryProfile,
  isPrimaryAlias,
  isPrivatePayFull,
  isCharity,
  aliasForProfile,
} from "@/lib/payerCanonical";
import { isMCWrapPacketResident } from "@/lib/wrapPacket";

// Display name for an insurance policy row (mirrors InsuranceTab's rule:
// "Other" + custom name renders the custom name).
function policyDisplayName(policy) {
  if (!policy) return "";
  if (policy.policy_name === "Other" && policy.policy_name_custom) {
    return policy.policy_name_custom;
  }
  return policy.policy_name || "Insurance policy";
}

// Humanize a snake/lower status token, e.g. "in_progress" -> "In progress".
function humanizeStatus(value) {
  if (!value || typeof value !== "string") return "";
  const spaced = value.replace(/_/g, " ").trim();
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

const PCP_STATUS_LABELS = {
  cheema: "Dr. Cheema (in-house PCP)",
  existing: "Existing PCP retained",
  override: "PCP override",
};

// Roll an item array into { items, doneCount, applicableCount } where counts
// consider only applicable items.
function buildTrack(items) {
  const applicable = items.filter((i) => i.applicable);
  return {
    items,
    doneCount: applicable.filter((i) => i.done).length,
    applicableCount: applicable.length,
  };
}

export function computeIntakeChecklist({ resident, profiles, aliases, insurancePolicies } = {}) {
  const res = resident || {};
  const safeProfiles = Array.isArray(profiles) ? profiles : [];
  const safeAliases = Array.isArray(aliases) ? aliases : [];
  const safePolicies = Array.isArray(insurancePolicies) ? insurancePolicies : [];
  const todayStr = new Date().toISOString().split("T")[0];

  const primaryProfile = getPrimaryProfile(safeProfiles, safeAliases);
  const primaryAlias = aliasForProfile(primaryProfile, safeAliases);
  const secondaryProfile = getSecondaryProfile(safeProfiles, safeAliases);
  const secondaryAlias = aliasForProfile(secondaryProfile, safeAliases);

  // ── Structural flags ──────────────────────────────────────────────────
  const activePrimaryCount = safeProfiles.filter(
    (p) => p && p.status === "active" && isPrimaryAlias(aliasForProfile(p, safeAliases)),
  ).length;
  const structuralFlags = {
    missingRequiredSecondary:
      !!primaryAlias?.requires_secondary_profile && !secondaryProfile,
    multiplePrimaries: activePrimaryCount > 1,
  };

  // ── COMPLIANCE track (owner: Alyssa) ────────────────────────────────────
  // insurance — not applicable for full private pay (they self-pay, no payer card)
  const insuranceApplicable = !isPrivatePayFull(primaryAlias);
  const insuranceDone = safePolicies.length > 0;
  let insuranceStatus;
  if (safePolicies.length === 0) {
    insuranceStatus = "No policy on file";
  } else {
    const top = policyDisplayName(safePolicies[0]);
    insuranceStatus =
      safePolicies.length > 1 ? `${top} (+${safePolicies.length - 1} more)` : top;
  }

  // pcp — always applicable; "done" once a real PCP disposition is set
  const pcpDone = ["cheema", "existing", "override"].includes(res.pcp_status);
  let pcpStatus = PCP_STATUS_LABELS[res.pcp_status] || humanizeStatus(res.pcp_status) || "Not set";
  if (res.pcp_status === "override" && res.pcp_override_reason) {
    pcpStatus = `${pcpStatus} — ${res.pcp_override_reason}`;
  }

  // wrap_packet — MasterCare (Recup or Long-Term) only. `done` mirrors the
  // Billing tab's suppressSubmit (src/components/billing/WrapPacketSection.jsx
  // ~498-507), reading the SAME fields so the two surfaces cannot diverge:
  // submitted, resolved (no record on file), or imported-already-wrapped.
  const wrapApplicable = isMCWrapPacketResident(primaryAlias);
  const wrapSubmitted = res.wrap_packet_submitted === true;
  const wrapResolved = !!res.wrap_packet_resolved_at;
  const wrapAliasCanonical = (primaryAlias?.canonical || "").toLowerCase();
  const wrapImportedAlreadyWrapped =
    primaryProfile?.activation_mode === "existing_resident_import" &&
    (wrapAliasCanonical === "mastercare_recuperative" ||
      wrapAliasCanonical === "mastercare_long_term");
  const wrapDone = wrapSubmitted || wrapResolved || wrapImportedAlreadyWrapped;
  const wrapStatus = wrapSubmitted
    ? "Submitted"
    : wrapResolved
      ? "No record on file"
      : wrapImportedAlreadyWrapped
        ? "Imported (already wrapped)"
        : "Not submitted";

  // income — only when the secondary payer is Charity (income verification drives subsidy).
  // "done" once the packet is at least submitted/approved/established, EXCEPT a
  // submitted packet whose follow-up date has passed (fuOverdue) flips back to
  // not-done so it resurfaces for action. Date-only comparison (ignore time/tz).
  const incomeApplicable = !!secondaryProfile && isCharity(secondaryAlias);
  const incomeStatusVal = res.income_setup_status;
  const incomeFu = res.income_followup_date ? String(res.income_followup_date).slice(0, 10) : null;
  const incomeFuPassed = !!incomeFu && incomeFu < todayStr;
  const incomeFuOverdue = incomeStatusVal === "submitted_to_payee" && incomeFuPassed;
  const incomeDone =
    (incomeStatusVal === "submitted_to_payee" ||
      incomeStatusVal === "approved" ||
      incomeStatusVal === "established") &&
    !incomeFuOverdue;
  let incomeStatus;
  if (incomeStatusVal === "established") incomeStatus = "Established";
  else if (incomeStatusVal === "approved") incomeStatus = "Approved";
  else if (incomeFuOverdue) incomeStatus = `Follow-up overdue · ${incomeFu}`;
  else if (incomeStatusVal === "submitted_to_payee")
    incomeStatus = incomeFu ? `Submitted to payee · F/U ${incomeFu}` : "Submitted to payee";
  else if (incomeStatusVal === "packet_in_progress") incomeStatus = "Packet in progress";
  else if (incomeStatusVal === "declined_temp") incomeStatus = "Declined (temporary)";
  else incomeStatus = "Not started";

  const compliance = buildTrack([
    {
      key: "insurance",
      label: "Insurance verified",
      applicable: insuranceApplicable,
      done: insuranceDone,
      statusText: insuranceStatus,
      linkTab: "insurance",
    },
    {
      key: "pcp",
      label: "Primary care physician",
      applicable: true,
      done: pcpDone,
      statusText: pcpStatus,
      linkTab: "overview",
    },
    {
      key: "wrap_packet",
      label: "Wrap packet submitted",
      applicable: wrapApplicable,
      done: wrapDone,
      statusText: wrapStatus,
      linkTab: "compliance",
    },
    {
      key: "income",
      label: "Income verification",
      applicable: incomeApplicable,
      done: incomeDone,
      statusText: incomeStatus,
      linkTab: null,
    },
  ]);

  // ── BILLING track (owner: Desiree) — computed now, rendered in a later PR ─
  const billingProfileDone = safeProfiles.some(
    (p) => p && p.status === "active" && p.billing_active && p.recurring_enabled,
  );

  const authApplicable = !!primaryProfile?.authorization_required;
  const authDone =
    !!primaryProfile?.authorization_start_date &&
    (!primaryProfile?.authorization_exp_date ||
      primaryProfile.authorization_exp_date >= todayStr);

  const rateDone =
    !!primaryProfile &&
    primaryProfile.rate_amount != null &&
    !!primaryProfile.rate_type;

  const billingContactDone = safeProfiles.some(
    (p) => p && (p.billing_contact_id || p.billing_contact_name),
  );

  const billing = buildTrack([
    {
      key: "billing_profile_active",
      label: "Billing profile active",
      applicable: true,
      done: billingProfileDone,
      statusText: billingProfileDone ? "Active & recurring" : "Not active",
      linkTab: "billing",
    },
    {
      key: "secondary_profile",
      label: "Secondary profile",
      applicable: !!primaryAlias?.requires_secondary_profile,
      done: !!secondaryProfile,
      statusText: secondaryProfile
        ? secondaryAlias?.alias || "Configured"
        : "Required — not set up",
      linkTab: "billing",
    },
    {
      key: "authorization",
      label: "Authorization",
      applicable: authApplicable,
      done: authDone,
      statusText: authDone
        ? primaryProfile?.authorization_exp_date
          ? `Valid through ${primaryProfile.authorization_exp_date}`
          : "Active (no expiration)"
        : "Missing or expired",
      linkTab: "billing",
    },
    {
      key: "rate_config",
      label: "Rate & billing config",
      applicable: true,
      done: rateDone,
      statusText: rateDone
        ? `${primaryProfile.rate_amount} (${primaryProfile.rate_type})`
        : "Not configured",
      linkTab: "billing",
    },
    {
      key: "billing_contact",
      label: "Billing contact",
      applicable: true,
      done: billingContactDone,
      statusText: billingContactDone ? "On file" : "Not set",
      linkTab: "billing",
    },
  ]);

  return {
    primaryProfile,
    primaryAlias,
    secondaryProfile,
    structuralFlags,
    compliance,
    billing,
  };
}
