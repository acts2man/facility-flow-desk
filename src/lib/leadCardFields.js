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

// ── Source ─────────────────────────────────────────────────────────────────
// THE one place the lead Source list, its order, and which sources carry an
// outside-company fee are defined. The lead card is the only place lead.source
// is edited; every other screen reads it (and never writes it).
//
// Database twins (src/lib/__tests__/leadIntakeRequired.test.js fails on drift):
//   lead_source_check          every value below, plus LEGACY_SOURCE_VALUES
//   lead_intake_required()     the no-fee / outside-company split (v_no_fee,
//                              v_outside) enforced on INSERT.
//
// Stored values are the existing ones where they exist ('Self', 'walk_in',
// 'APFM', 'Caring.com', 'other'); 'Care First' was added in 20261115230000,
// 'A Senior Connection (ASC)' and 'A Voice for Seniors' in 20261216064500
// (the newest migration that redefines lead_source_check / lead_intake_required /
// placement_payout_rule is the one the drift tests read).
export const SOURCE_OTHER = "other";
export const SOURCE_GROUP_NO_FEE = "no_fee";
export const SOURCE_GROUP_OUTSIDE = "outside_company";

// Order is the order the form shows (two groups, no fee first).
export const LEAD_SOURCE_OPTIONS = [
  { value: "MasterCare", label: "MasterCare", group: SOURCE_GROUP_NO_FEE },
  { value: "Self", label: "Self-generated", group: SOURCE_GROUP_NO_FEE },
  { value: "walk_in", label: "Call / Walk-in", group: SOURCE_GROUP_NO_FEE },
  { value: "Pearl's Placements", label: "Pearl's Placements", group: SOURCE_GROUP_OUTSIDE },
  { value: "All About Seniors", label: "All About Seniors", group: SOURCE_GROUP_OUTSIDE },
  { value: "My Heart for Seniors (Judith)", label: "My Heart for Seniors (Judith)", group: SOURCE_GROUP_OUTSIDE },
  { value: "A Senior Connection (ASC)", label: "A Senior Connection (ASC)", group: SOURCE_GROUP_OUTSIDE },
  { value: "A Voice for Seniors", label: "A Voice for Seniors", group: SOURCE_GROUP_OUTSIDE },
  { value: "APFM", label: "APFM (A Place For Mom)", group: SOURCE_GROUP_OUTSIDE },
  { value: "Caring.com", label: "Caring.com", group: SOURCE_GROUP_OUTSIDE },
  { value: "Care First", label: "Care First", group: SOURCE_GROUP_OUTSIDE },
  { value: SOURCE_OTHER, label: "Other", group: SOURCE_GROUP_OUTSIDE },
];

export const SOURCE_GROUP_LABELS = {
  [SOURCE_GROUP_NO_FEE]: "No outside fee",
  [SOURCE_GROUP_OUTSIDE]: "Outside company",
};

// Values the database still accepts on EXISTING leads but a new lead cannot
// choose. They display as "(legacy) <value>" and save back unchanged.
export const LEGACY_SOURCE_VALUES = ["referral", "website", "agency", "Caseworker", "Family"];

const CURRENT_SOURCE_VALUES = new Set(LEAD_SOURCE_OPTIONS.map((o) => o.value));
const OUTSIDE_SOURCE_VALUES = new Set(
  LEAD_SOURCE_OPTIONS.filter((o) => o.group === SOURCE_GROUP_OUTSIDE).map((o) => o.value),
);
const NO_FEE_SOURCE_VALUES = new Set(
  LEAD_SOURCE_OPTIONS.filter((o) => o.group === SOURCE_GROUP_NO_FEE).map((o) => o.value),
);

export const NO_FEE_SOURCES = [...NO_FEE_SOURCE_VALUES];
export const OUTSIDE_COMPANY_SOURCES = [...OUTSIDE_SOURCE_VALUES];

// Using an outside company ("an agent") is DERIVED from the source.
export function sourceIsOutsideCompany(value) {
  return OUTSIDE_SOURCE_VALUES.has(value);
}
export function sourceIsNoFee(value) {
  return NO_FEE_SOURCE_VALUES.has(value);
}

// A saved source that the form no longer offers (referral, agency, website,
// ...). Shown as "(legacy) <value>" and saved back unchanged.
export function isLegacySource(value) {
  return typeof value === "string" && value !== "" && !CURRENT_SOURCE_VALUES.has(value);
}

// Read-only display text for a lead's source. Used by the lead card, the
// mobile lead page and the pre-screen so they all read the same text.
export function sourceLabel(lead) {
  const s = lead?.source;
  if (!s) return null;
  if (s === SOURCE_OTHER) return lead?.source_other ? `Other: ${lead.source_other}` : "Other";
  const opt = LEAD_SOURCE_OPTIONS.find((o) => o.value === s);
  return opt ? opt.label : `(legacy) ${s}`;
}

// The fee fields a source choice implies. Picking an outside-company source
// sets using_agent and asks for a fee choice; a no-fee source clears them.
// Anything else (a legacy value) leaves the fee fields alone.
export function sourceFeePatch(sourceValue) {
  if (sourceIsOutsideCompany(sourceValue)) {
    return { using_agent: true, agent_payment_type: "", agent_payment_amount: "" };
  }
  if (sourceIsNoFee(sourceValue)) {
    return { using_agent: false, agent_payment_type: "", agent_payment_amount: "" };
  }
  return {};
}

// ── Senior Advisor (lead.assigned_agent) ────────────────────────────────────
// The dropdown offers exactly these three, plus "Other" with a write-in.
// A value already saved that is not one of these (Mike, Miker, Sonia, ...)
// is shown as-is and is never rewritten unless the user picks something else.
// Nothing here pays anyone: payouts are a later build.
export const SENIOR_ADVISORS = ["Mike Her", "Jose Aranda", "Cortney Hunley"];
export const ADVISOR_OTHER = "__other__";

export function isListedAdvisor(name) {
  return SENIOR_ADVISORS.includes(name);
}

// ── Primary payer: "Not known yet" ──────────────────────────────────────────
// payer_not_known (boolean) records "we do not know the payer yet". The
// database CHECK lead_payer_not_known_excludes_payer_check keeps it false
// whenever a payer is chosen. Never guessed: an existing lead with neither a
// payer nor this flag shows a "Set payer" prompt.
export const PAYER_UNKNOWN = "__unknown__";

export function leadMissingSource(lead) {
  return !lead?.source;
}
export function leadMissingPayer(lead) {
  return !lead?.payer_alias_id && !lead?.payer_not_known;
}

// Payer transitions (owner ask, Dec 28 training): From and To may be ANY payer, Charity included. The choices are the
// names of the active payer aliases, plus whatever a lead already has saved (older leads hold short names like
// "MasterCare" or "Private Pay"). The only rule, shared with lead_transition_check: both ends filled in and different.
export function transitionOptions(payerAliases = [], saved = []) {
  const names = (payerAliases || [])
    .filter((a) => a && a.active === true && String(a.alias || "").trim())
    .map((a) => String(a.alias).trim());
  for (const v of saved) if (v && String(v).trim()) names.push(String(v).trim());
  return [...new Set(names)].sort((a, b) => a.localeCompare(b));
}

export function isAllowedTransition(from, to) {
  const f = String(from ?? "").trim();
  const t = String(to ?? "").trim();
  return f !== "" && t !== "" && f !== t;
}

// Fee choice shown for an outside-company source. Stored in the existing
// agent_payment_type column ('per_contract' / 'other').
export const AGENT_PAYMENT_TYPES = [
  { value: "per_contract", label: "As per agreement (we need to ask)" },
  { value: "other", label: "Specific amount" },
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
  if (lead.agent_payment_type === "per_contract") return "Yes · as per agreement (we need to ask)";
  if (lead.agent_payment_type === "other") {
    const amt = lead.agent_payment_amount;
    return amt != null && amt !== ""
      ? `Yes · specific amount · $${Number(amt).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
      : "Yes · specific amount";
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

  // Primary payer: a chosen payer and "Not known yet" are mutually exclusive
  // (the database CHECK says the same).
  out.payer_not_known = !!out.payer_not_known && !out.payer_alias_id;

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
    return "Pick two different payers for From and To, or uncheck Transition.";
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

// Problems with the REQUIRED intake fields (Source and Primary Payer). Only a
// NEW lead is held to them in the form (the database holds INSERTs to the same
// rule); an existing lead can always be saved as it is.
// Returns a message, or null.
export function leadIntakeError(form, isNew) {
  if (form.source === SOURCE_OTHER && !String(form.source_other || "").trim()) {
    return "Type the name of the source.";
  }
  if (form.using_agent && form.agent_payment_type === "other") {
    const raw = form.agent_payment_amount;
    if (raw === "" || raw == null) return "Enter the amount, or choose \"As per agreement\".";
  }
  if (!isNew) return null;
  if (!form.source) return "Choose a Source.";
  if (!CURRENT_SOURCE_VALUES.has(form.source)) return "Choose a Source from the list.";
  if (!form.payer_alias_id && !form.payer_not_known) {
    return "Choose a Primary Payer, or \"Not known yet\".";
  }
  return null;
}

export function buildLeadPayload(form) {
  return applyLeadCardRules(cleanPayload(form));
}

// UI must tolerate the migration not being live: payer_not_known is sent only
// when it is true, or when the lead we loaded already carries the column.
// (If it is true and the column does not exist yet, the save reports the
// database error instead of silently dropping the choice.)
export function withPayerNotKnownIfSupported(data, lead) {
  const out = { ...data };
  const supported = !!lead && Object.prototype.hasOwnProperty.call(lead, "payer_not_known");
  if (!out.payer_not_known && !supported) delete out.payer_not_known;
  return out;
}

// Same tolerance for mc_lt_existing_resident (added 2026-12-31): sent only when true, or when the loaded lead already
// carries the column.
export function withMcLtExistingIfSupported(data, lead) {
  const out = { ...data };
  const supported = !!lead && Object.prototype.hasOwnProperty.call(lead, "mc_lt_existing_resident");
  out.mc_lt_existing_resident = !!out.mc_lt_existing_resident;
  if (!out.mc_lt_existing_resident && !supported) delete out.mc_lt_existing_resident;
  return out;
}
