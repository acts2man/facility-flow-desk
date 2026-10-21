// Lead-card groundwork (lead pipeline revamp, build 1).
//
// Single source for the lead-card option lists and the save-payload rules.
// The database enforces the same lists in
// supabase/migrations/20261012014135_lead_card_groundwork.sql
// (lead_source_check, lead_transition_check, lead_agent_payment_*_check);
// src/lib/__tests__/leadCardFields.test.js fails if the two drift.
//
// NOTHING here calculates, sends or pays. The agent payment fields
// (using_agent, agent_payment_type, agent_payment_amount) are INTENTIONAL
// GROUNDWORK: they only record how an outside agent is to be paid. Troy plans
// to connect them to agent payouts in a later build, once the agent contracts
// Esther is collecting are in.

// Source options the lead form offers. "Other" stores the existing 'other'
// value and the typed name in source_other.
export const SOURCE_OTHER = "other";
export const LEAD_SOURCE_OPTIONS = [
  { value: "MasterCare", label: "MasterCare" },
  { value: "Pearl's Placements", label: "Pearl's Placements" },
  { value: "All About Seniors", label: "All About Seniors" },
  { value: "My Heart for Seniors (Judith)", label: "My Heart for Seniors (Judith)" },
  { value: SOURCE_OTHER, label: "Other" },
];

const CURRENT_SOURCE_VALUES = new Set(LEAD_SOURCE_OPTIONS.map((o) => o.value));

// A saved source that the form no longer offers (referral, agency, website,
// walk_in, ...). Shown as "(legacy) <value>" and saved back unchanged.
export function isLegacySource(value) {
  return typeof value === "string" && value !== "" && !CURRENT_SOURCE_VALUES.has(value);
}

// Read-only display text for a lead's source.
export function sourceLabel(lead) {
  const s = lead?.source;
  if (!s) return null;
  if (s === SOURCE_OTHER) return lead?.source_other ? `Other: ${lead.source_other}` : "Other";
  const opt = LEAD_SOURCE_OPTIONS.find((o) => o.value === s);
  return opt ? opt.label : s.replace(/_/g, " ");
}

// Allowed payer transitions, as [from, to]. Exactly these strings.
export const TRANSITION_PAIRS = [
  ["Kaiser", "ILS"],
  ["Kaiser", "MasterCare"],
  ["Sutter", "MasterCare"],
  ["Kaiser", "Private Pay"],
];

export const TRANSITION_FROM_OPTIONS = [...new Set(TRANSITION_PAIRS.map(([from]) => from))];

export function transitionToOptions(from) {
  return TRANSITION_PAIRS.filter(([f]) => f === from).map(([, to]) => to);
}

export function isAllowedTransition(from, to) {
  return TRANSITION_PAIRS.some(([f, t]) => f === from && t === to);
}

export const AGENT_PAYMENT_TYPES = [
  { value: "per_contract", label: "Paid per contract" },
  { value: "other", label: "Other" },
];

// Read-only display text for a lead's transition, or null when not one.
export function transitionLabel(lead) {
  if (!lead?.is_transition) return null;
  return `${lead.transition_from || "?"} → ${lead.transition_to || "?"}`;
}

// Read-only display text for agent use. Display only: nothing is paid or
// calculated from these fields in this build.
export function agentUseLabel(lead) {
  if (!lead?.using_agent) return "No";
  if (lead.agent_payment_type === "per_contract") return "Yes · paid per contract";
  if (lead.agent_payment_type === "other") {
    const amt = lead.agent_payment_amount;
    return amt != null && amt !== ""
      ? `Yes · other · $${Number(amt).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
      : "Yes · other";
  }
  return "Yes";
}

export const AGENT_PAYOUT_HELPER =
  "Recorded for later payout tracking. Nothing is paid or calculated from this yet.";

// UI label for a facility, with the "#NN " prefix exactly once. PDFs strip the
// prefix; this is UI only.
//
// facility.name is stored WITH the prefix ("#23 Vita Bella Elderly Care III")
// and home_number holds the bare number ("23"), so prepending "#home_number"
// to the raw name printed "#23 #23 ...". Strip any leading "#NN " from the
// name first, then add the prefix once from home_number.
export function facilityLabel(f) {
  if (!f) return "";
  const name = String(f.name || "").replace(/^#\d+\s*/, "").trim();
  const num = f.home_number == null ? "" : String(f.home_number).replace(/^#/, "").trim();
  if (!num) return String(f.name || "").trim();
  return `#${num} ${name}`.trim();
}

// Empty form strings must NOT be sent to the lead table: columns like
// date_of_birth (date) and screening_result (CHECK: null | 'pass' |
// 'restricted_flagged' | 'prohibited_hold') reject '' and Postgres fails the
// whole insert. Send null instead (valid for every nullable column, and the
// way to clear a field on edit).
export function cleanPayload(obj) {
  const out = {};
  for (const [k, v] of Object.entries(obj)) {
    out[k] = typeof v === "string" && v.trim() === "" ? null : v;
  }
  return out;
}

// Apply the lead-card rules so a save never trips a database CHECK and never
// leaves stale dependent values behind:
//   - source other than 'other'  -> source_other null
//   - transition off             -> from/to null; on with a pair not allowed -> to null
//   - agent off                  -> payment type and amount null
//   - payment type not 'other'   -> amount null
//   - amount text                -> number (or null)
// Runs on an already-cleaned payload.
export function applyLeadCardRules(data) {
  const out = { ...data };
  if (out.source !== SOURCE_OTHER) out.source_other = null;

  out.is_transition = !!out.is_transition;
  if (!out.is_transition) {
    out.transition_from = null;
    out.transition_to = null;
  } else if (!isAllowedTransition(out.transition_from, out.transition_to)) {
    out.transition_to = null;
  }

  out.using_agent = !!out.using_agent;
  if (!out.using_agent) {
    out.agent_payment_type = null;
    out.agent_payment_amount = null;
  }
  if (out.agent_payment_type !== "other") {
    out.agent_payment_amount = null;
  } else if (out.agent_payment_amount != null) {
    const n = Number(out.agent_payment_amount);
    out.agent_payment_amount = Number.isFinite(n) ? n : null;
  }
  return out;
}

// Form-level problems that would make the database refuse the save. Returns a
// message to show, or null when the lead-card fields are saveable.
export function leadCardError(form) {
  if (form.is_transition && !isAllowedTransition(form.transition_from, form.transition_to)) {
    return "Pick both From and To for the transition, or uncheck Transition.";
  }
  if (form.using_agent && form.agent_payment_type === "other") {
    const raw = form.agent_payment_amount;
    if (raw !== "" && raw != null) {
      const n = Number(raw);
      if (!Number.isFinite(n) || n < 0) return "Agent amount must be a number of 0 or more.";
    }
  }
  return null;
}

export function buildLeadPayload(form) {
  return applyLeadCardRules(cleanPayload(form));
}
