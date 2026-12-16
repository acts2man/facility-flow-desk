// Placement Payouts: display helpers for the /placement-payouts page.
//
// The RULES live in the database (20261118042615_placement_payouts_phase_a.sql:
// placement_payout_rule(), the triggers, the snapshot; 20261118054306_placement_payouts_phase_b.sql:
// record_placement_payout() and the paid-lock). Nothing here decides an amount
// or whether a row is payable: the overview RPC returns each row's payment
// state and, when it can't be paid, the reason (`blocker`). These helpers only
// label and total what the RPCs return. placementPayouts.test.js pins the
// lists below against the migrations and against src/lib/leadCardFields.js.
//
// Phase B: a Mike Her / Jose Aranda line and an outside-company row are paid one
// at a time with record_placement_payout (check_register, plus contractor_payment
// for Jose and companies; Mike is an owner draw with no contractor_payment).
// "Paid" on a placement-fee row is still a manual marker ("paid outside the
// CRM, no payment record").
import { sourceLabel, NO_FEE_SOURCES, OUTSIDE_COMPANY_SOURCES } from "@/lib/leadCardFields";

// Everyone a placement line can be paid to. Through 2026-12-31 every placement is a
// 50/50 pair for SPLIT_PAYEES; from 2027-01-01 (by move-in date) the whole amount
// goes to the one internal agent named on the lead (lead.assigned_agent), and a
// blank or other advisor is Needs review (Troy, 2026-12-15;
// 20261216075000_placement_payout_individual_payee_2027.sql).
export const PLACEMENT_PAYEES = ["Mike Her", "Jose Aranda", "Cortney Hunley"];
export const SPLIT_PAYEES = ["Mike Her", "Jose Aranda"];
export const PLACEMENT_INDIVIDUAL_START = "2027-01-01";
/** True when a record's move-in falls in the individual-payee era. */
export const isIndividualEra = (moveIn) => !!moveIn && String(moveIn).slice(0, 10) >= PLACEMENT_INDIVIDUAL_START;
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
  // The source alone gives a valid amount rule (same as placement_payout_rule()), so a
  // 2027 record in Needs review is waiting on its Senior Advisor.
  const sourceOk = (NO_FEE_SOURCES.includes(p?.source) && !p?.using_agent) || OUTSIDE_COMPANY_SOURCES.includes(p?.source);
  if (sourceOk && isIndividualEra(p?.move_in_date)) {
    const agent = String(p?.assigned_agent || "").trim();
    if (!PLACEMENT_PAYEES.some((n) => n.toLowerCase() === agent.toLowerCase())) {
      return agent
        ? `Senior Advisor "${agent}" is not Mike Her, Jose Aranda or Cortney Hunley (from 2027 the advisor is paid)`
        : "Senior Advisor is blank (from 2027 the full amount goes to the advisor who ran the lead)";
    }
  }
  const src = p?.source;
  if (!src) return p?.using_agent ? "Source is blank (and an outside agent is marked)" : "Source is blank";
  const label = snapshotSourceLabel(p);
  if (p?.using_agent) return `${label} conflicts with the outside agent mark`;
  return `${label} is not one of the decided sources`;
}

const money = (n) => Number(n || 0);

// ── Phase B: payments ───────────────────────────────────────────────────────
// Payment methods record_placement_payout accepts, and who may use which.
export const PAY_METHODS = [
  { value: "ach", label: "ACH" },
  { value: "check", label: "Check" },
  { value: "zelle", label: "Zelle" },
];
export const payMethodLabel = (v) => PAY_METHODS.find((m) => m.value === v)?.label || v || "";
// Jose Aranda and Cortney Hunley (1099 contractor lines) are paid by ACH only; Mike's draw and companies take any.
export function payMethodsFor(target) {
  return target?.kind === "line" && target?.mechanism === "contractor"
    ? PAY_METHODS.filter((m) => m.value === "ach")
    : PAY_METHODS;
}
export const methodNeedsReference = (method) => method === "check";

/**
 * Who pays. Mike / Jose lines: always the placement company (LLC-0014). Outside
 * company rows: the company that OWNS THE HOME the resident moved into
 * (target.home.llc_id, derived in the database from Assignment -> Bed -> Room ->
 * Facility, never Resident.llc_id). No home found -> "" and the user must choose.
 * Every company stays selectable; a different choice only warns.
 */
export function suggestedPayerLlc(target, payLlc = "LLC-0014") {
  if (!target) return "";
  if (target.kind === "line") return payLlc;
  return target.home?.llc_id || "";
}

/** A bank account is pre-selected only when the company has exactly ONE active account; otherwise the user must choose. */
export function defaultBankId(banksOfCompany) {
  return Array.isArray(banksOfCompany) && banksOfCompany.length === 1 ? banksOfCompany[0].id : "";
}

/** The warning shown BEFORE a preview when a company row is paid from a company other than the home's. */
export function payerMismatch(target, llc) {
  if (target?.kind !== "company_item" || !target.home?.llc_id || !llc || llc === target.home.llc_id) return null;
  return {
    homeLabel: target.home.label || target.home.name,
    homeLlc: target.home.llc_id,
    homeLlcName: target.home.llc_name || target.home.llc_id,
  };
}

/** One-line description of a company row's home for the page. */
export function homeLine(home) {
  if (!home?.llc_id) return "No home found for this resident";
  return `${home.label || home.name} · ${home.llc_name || home.llc_id} (${home.llc_id})`;
}

export const PAYEE_MECHANISMS = { "Jose Aranda": "contractor", "Mike Her": "owner_draw", "Cortney Hunley": "contractor" };
export const mechanismLabel = (m) => (m === "owner_draw" ? "Owner draw (not a 1099 payment)" : "1099 contractor payment");
export const CHECK_REGISTER_PATH = "/check-register";

export const paymentKey = (payoutId, payee) => `${payoutId}:${payee}`;

/** Index the overview's `payments` block for the page. */
export function indexPayments(payments) {
  const lineByKey = {};
  for (const l of payments?.lines || []) lineByKey[paymentKey(l.payout_id, l.payee)] = l;
  const itemById = {};
  for (const i of payments?.company_items || []) itemById[i.item_id] = i;
  return {
    lineByKey, itemById,
    payoutHasPayment: new Set(payments?.payout_has_payment || []),
    payLlc: payments?.pay_llc || "LLC-0014",
  };
}

/** Live (linked) payments: how many and how much. Computed from the rows, never stored. */
export function paidSummary(payments) {
  const out = { count: 0, total: 0, byPayee: {} };
  for (const l of payments?.lines || []) {
    if (!l.check_register_id) continue;
    out.count += 1; out.total += money(l.amount);
    out.byPayee[l.payee] = (out.byPayee[l.payee] || 0) + money(l.amount);
  }
  for (const i of payments?.company_items || []) {
    if (!i.check_register_id) continue;
    out.count += 1; out.total += money(i.amount);
    out.byPayee[i.company_name] = (out.byPayee[i.company_name] || 0) + money(i.amount);
  }
  return out;
}

/** "ACH #ABC · Nov 18 · ...2327" for a paid row. */
export function paymentSummaryText(payment, fmtDay = (d) => d) {
  if (!payment) return "";
  const bits = [payMethodLabel(payment.method) + (payment.check_number ? ` #${payment.check_number}` : ""), fmtDay(payment.pay_date)];
  if (payment.bank_last_four) bits.push(`...${payment.bank_last_four}`);
  return bits.filter(Boolean).join(" · ");
}

/**
 * Totals for the top half. Held / Ready come from `phase` (derived live by the
 * database from move-in + 8 days); Needs review has no amount. With the
 * overview's `payments` block, a line that has a recorded payment moves out of
 * Held / Ready into Paid (counted per payment, summed from the rows).
 */
export function summarizePayouts(payouts = [], payments = null) {
  const out = {
    held: { count: 0, total: 0, byPayee: {} },
    ready: { count: 0, total: 0, byPayee: {} },
    paid: { count: 0, total: 0, byPayee: {} },
    needsReview: { count: 0 },
    cancelReview: { count: 0, total: 0 },
  };
  const idx = payments ? indexPayments(payments) : null;
  for (const p of payouts) {
    if (p.status === "cancelled") continue;
    if (p.status === "cancel_review") {
      out.cancelReview.count += 1;
      out.cancelReview.total += money(p.total_amount);
      continue;
    }
    if (p.status === "needs_review") { out.needsReview.count += 1; continue; }
    const bucket = p.phase === "ready" ? out.ready : out.held;
    let unpaid = 0;
    for (const l of p.lines || []) {
      const paid = idx?.lineByKey[paymentKey(p.id, l.payee)]?.check_register_id;
      const b = paid ? out.paid : bucket;
      if (paid) out.paid.count += 1; else unpaid += 1;
      b.total += money(l.amount);
      b.byPayee[l.payee] = (b.byPayee[l.payee] || 0) + money(l.amount);
    }
    if (unpaid > 0 || !(p.lines || []).length) bucket.count += 1;
  }
  if (idx) {
    // Outside-company payments are separate rows; they add to Paid too.
    for (const i of payments.company_items || []) {
      if (!i.check_register_id) continue;
      out.paid.count += 1; out.paid.total += money(i.amount);
      out.paid.byPayee[i.company_name] = (out.paid.byPayee[i.company_name] || 0) + money(i.amount);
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
