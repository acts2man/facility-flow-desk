// Placement Payouts (Phase A): display helpers for the /placement-payouts page.
//
// The RULES live in the database (migration 20261118042615_placement_payouts_phase_a.sql:
// placement_payout_rule(), the triggers, the snapshot). Nothing here decides an
// amount. These helpers only label and total what the overview RPC returns.
// placementPayouts.test.js pins the lists below against the migration and
// against src/lib/leadCardFields.js so they cannot drift apart.
//
// Phase A records NO payment. "Paid" on an outside-company or placement-fee row
// is a manual marker ("paid outside the CRM, no payment record"); Mike Her and
// Jose Aranda lines have no paid state until Phase B.
import { sourceLabel } from "@/lib/leadCardFields";

export const PLACEMENT_PAYEES = ["Mike Her", "Jose Aranda"];
export const PLACEMENT_CUTOFF = "2026-11-01";
export const PLACEMENT_HOLD_DAYS = 8;
export const PLACEMENT_TOTAL_NO_OUTSIDE_FEE = 500;
export const PLACEMENT_TOTAL_OUTSIDE_FEE = 300;
export const LLC_PLACEMENT_PAYEE = "LLC-0014";

export const PAID_OUTSIDE_NOTE = "paid outside the CRM, no payment record";
export const COMPANY_TERMS_PROMPT =
  "Ask the company how much we owe and when; please send the invoice.";

// ── Outside-company queue ───────────────────────────────────────────────────
export const COMPANY_STATES = [
  { value: "needs_terms", label: "Needs terms" },
  { value: "requested", label: "Requested" },
  { value: "invoice_received", label: "Invoice received" },
  { value: "ready_to_pay", label: "Ready to pay" },
  { value: "paid", label: "Paid" },
];
export const companyStateLabel = (v) => COMPANY_STATES.find((s) => s.value === v)?.label || v || "";
export function nextCompanyState(v) {
  const i = COMPANY_STATES.findIndex((s) => s.value === v);
  return i >= 0 && i < COMPANY_STATES.length - 1 ? COMPANY_STATES[i + 1].value : null;
}
export function previousCompanyState(v) {
  const i = COMPANY_STATES.findIndex((s) => s.value === v);
  return i > 0 ? COMPANY_STATES[i - 1].value : null;
}
// Moving to these needs an amount (the database refuses otherwise).
export const COMPANY_STATES_NEEDING_AMOUNT = ["ready_to_pay", "paid"];

// "As per agreement" (or no fee type on the lead) shows the ask-the-company prompt.
export function needsTermsPrompt(item) {
  return item?.state === "needs_terms" && item?.lead_fee_type !== "other";
}

// ── Placement-fee queue ─────────────────────────────────────────────────────
export const FEE_STATES = {
  waiting_for_rate: "Waiting for rate",
  owed: "Owed",
  paid: "Paid",
  needs_terms: "Needs terms",
  needs_review: "Needs review",
};
export const feeStateLabel = (v) => FEE_STATES[v] || v || "";

// Dialog kinds whose note is REQUIRED (the database refuses a blank one too).
export const NOTE_REQUIRED_KINDS = ["reprice"];
export const noteRequired = (kind) => NOTE_REQUIRED_KINDS.includes(kind);
export const noteBlocksSubmit = (kind, note) => noteRequired(kind) && !String(note ?? "").trim();

// Why a fee is waiting / needs review (placement_fee_item.state_reason).
export const FEE_STATE_REASONS = {
  no_active_profile: "Waiting for an active billing profile.",
  profile_setup_incomplete: "Waiting: a counted billing profile is not set up yet (billing setup not complete).",
  non_monthly: "Needs review: a counted billing profile is not a monthly rate. No amount is guessed.",
  zero_total: "Needs review: the combined monthly rate is $0. No amount is guessed.",
  duplicate_payer_type: "Needs review: two counted billing profiles share the same payer type. No amount is guessed.",
};
export const feeReasonText = (f) => FEE_STATE_REASONS[f?.state_reason] || null;

// Shown when the lead names a specific amount AND saved company terms name a different one.
export function termsConflictText(item) {
  if (!item?.terms_conflict) return null;
  const usd = (n) => `$${Number(n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  return `Lead says ${usd(item.lead_fee_amount)}, saved terms say ${usd(item.terms_amount)}`;
}

// ── Payout records ──────────────────────────────────────────────────────────
export const FLAG_REASONS = {
  left_before_day_8: "Left before the ready date",
  left_date_missing: "Left, but no discharge date is entered",
  move_in_before_cutoff: "Move-in date changed to before Nov 1",
  move_in_removed: "Move-in date was removed",
};
export const flagReasonLabel = (v) => FLAG_REASONS[v] || v || "";

export function ruleLabel(p) {
  if (p?.amount_rule === "no_outside_fee") return "No outside company";
  if (p?.amount_rule === "outside_fee") return `Outside company: ${p.outside_company || "unnamed"}`;
  return "Needs review";
}

// Read-only source text for a record's SNAPSHOT (same wording as the lead card).
export function snapshotSourceLabel(p) {
  return sourceLabel({ source: p?.source, source_other: p?.source_other }) || null;
}

// Why a Needs review record is waiting (shown with the "Recheck from lead card" button).
export function needsReviewReason(p) {
  const src = p?.source;
  if (!src) return p?.using_agent ? "Source is blank (and an outside agent is marked)" : "Source is blank";
  const label = snapshotSourceLabel(p);
  if (p?.using_agent) return `${label} conflicts with the outside agent mark`;
  return `${label} is not one of the decided sources`;
}

const money = (n) => Number(n || 0);

/**
 * Totals for the top half. Held / Ready come from `phase` (derived live by the
 * database from move-in + 8 days); Needs review has no amount; Paid is always
 * zero in Phase A (Phase B records the real payment).
 */
export function summarizePayouts(payouts = []) {
  const out = {
    held: { count: 0, total: 0, byPayee: {} },
    ready: { count: 0, total: 0, byPayee: {} },
    paid: { count: 0, total: 0, byPayee: {} },
    needsReview: { count: 0 },
    cancelReview: { count: 0, total: 0 },
  };
  for (const p of payouts) {
    if (p.status === "cancelled") continue;
    if (p.status === "cancel_review") {
      out.cancelReview.count += 1;
      out.cancelReview.total += money(p.total_amount);
      continue;
    }
    if (p.status === "needs_review") { out.needsReview.count += 1; continue; }
    const bucket = p.phase === "ready" ? out.ready : out.held;
    bucket.count += 1;
    for (const l of p.lines || []) {
      bucket.total += money(l.amount);
      bucket.byPayee[l.payee] = (bucket.byPayee[l.payee] || 0) + money(l.amount);
    }
  }
  return out;
}

/** The record lists the page shows, in order. */
export function groupPayouts(payouts = []) {
  const by = (status) => payouts.filter((p) => p.status === status);
  const open = payouts.filter((p) => p.status === "active");
  return {
    held: open.filter((p) => p.phase === "held"),
    ready: open.filter((p) => p.phase === "ready"),
    needsReview: by("needs_review"),
    cancelReview: by("cancel_review"),
  };
}

export function daysLabel(n) {
  const d = Number(n);
  if (!Number.isFinite(d)) return "";
  if (d <= 0) return "today";
  return d === 1 ? "1 day" : `${d} days`;
}

export function agingLabel(n) {
  const d = Number(n);
  if (!Number.isFinite(d) || d <= 0) return "today";
  return d === 1 ? "1 day in this state" : `${d} days in this state`;
}
