// ============================================================================
// Lyft/Uber ride advances — matching a bank charge to its payroll deduction
// ============================================================================
// THE SHAPE OF THE PROBLEM
// A care home orders a caregiver a Lyft. The ride is paid on a company card, so
// it arrives as a bank_transaction debit. The worker agreed to repay it, so it
// also arrives — separately, days or weeks later, typed in by the office — as a
// staff_payroll_adjustment deduction that comes off their next payout.
//
// Those two rows are the same money, and nothing joined them. The charge was
// coded to Transportation (240) with no worker on it, which says the home bore
// the cost; in fact the home is owed it back, which is Worker Advances
// (Repayable), code 150. This module is the matcher that proposes the join.
//
// IT PROPOSES. IT NEVER DECIDES.
// Everything here is a pure function returning candidates. No write, no React,
// no Supabase — so Expense Coding, the payroll dialog and the tests all share
// one definition of "these two rows look like the same ride", and a suggestion
// is always confirmed by an accountant before anything is saved.
//
// THE RULE, AND WHY EACH PART OF IT IS THERE
//   * amount must match to the cent. A ride is priced to the cent and the
//     office types the exact figure, so a tolerance would buy nothing and would
//     start pairing a $20.62 ride with a $20.89 one.
//   * the charge must fall in [period_start - 21 days, period_end + 10 days].
//     Asymmetric on purpose: a ride is taken BEFORE the period it is deducted
//     from (and the office sometimes files it against the following fortnight,
//     hence 21 days back), while the card settles only a few days after the
//     ride (hence a short tail). Measured against the reviewed set: the widest
//     real gap is a charge 4 days before its period opened.
//   * BOTH directions must be unique. If a deduction has two candidate charges,
//     or a charge has two candidate deductions, this returns them as a
//     pick-list and guesses nothing. That is not hypothetical: in the fortnight
//     2026-10-17..10-30 Donnovan Williams Sr has one $27.93 deduction and TWO
//     $27.93 Lyft charges (10/21 and 10/26).
//
// WHAT IS EXCLUDED, AND WHY IT MATTERS
//   * WRITTEN-OFF deductions. Three July rides were written off by owner
//     decision and never collected; they stay on Transportation and are never
//     suggested. They are detected by the WRITTEN OFF marker, NOT by the
//     "Lyft/Uber ride" description prefix — because those three rows predate
//     that prefix and use older free-text wording, so a prefix filter would
//     exclude them by luck rather than by rule.
//   * "WF Direct Pay-Payment-" PAYOUT MEMOS. Seven of them mention Lyft,
//     because the payout they describe had a ride deducted from it ("Lyft adv",
//     "Lyft Dedct", "lyft deductn", "Lyft rides"). They are payouts of
//     $439-$1,108, not ride charges. Keying the exclusion on the word "adv"
//     would catch only three of the seven.
//   * deductions already LINKED to a charge. The link is what stops one
//     deduction being collected twice against two identically-priced rides.
// ============================================================================

/** Charge must land no earlier than this many days before the period opens. */
export const RIDE_WINDOW_DAYS_BEFORE = 21;
/** ...and no later than this many days after it closes. */
export const RIDE_WINDOW_DAYS_AFTER = 10;

/** Worker Advances (Repayable) — the home is owed this money back. */
export const WORKER_ADVANCE_CODE = 150;
export const WORKER_ADVANCE_NAME = "Worker Advances (Repayable)";

/** Transportation — the home bore the cost. The fallback when no deduction exists. */
export const TRANSPORTATION_CODE = 240;
export const TRANSPORTATION_NAME = "Transportation";

/**
 * The note written on a Transportation allocation when the accountant codes a
 * ride with no deduction behind it yet. Says plainly that the absence of a
 * match is a fact about today, not a judgement that the company pays.
 */
export const NO_DEDUCTION_NOTE = "no deduction found yet";

const MS_PER_DAY = 24 * 60 * 60 * 1000;

const RIDE_VENDOR_RE = /(lyft|uber)/i;
// Every payout memo on file is a Wells Fargo "WF Direct Pay-Payment-" line.
const PAYOUT_MEMO_RE = /direct\s*pay/i;
const WRITTEN_OFF_RE = /written\s*off/i;

/** Does this description name a ride vendor without being a payout memo? */
export function isRideChargeDescription(description) {
  const text = String(description || "");
  return RIDE_VENDOR_RE.test(text) && !PAYOUT_MEMO_RE.test(text);
}

/** Is this bank_transaction a ride charge (a debit, ride vendor, not a payout)? */
export function isRideChargeTransaction(tx) {
  if (!tx) return false;
  if (String(tx.direction || "").toLowerCase() !== "debit") return false;
  return isRideChargeDescription(tx.description);
}

/** Was this adjustment written off — never collected, and never to be suggested? */
export function isWrittenOffDeduction(adj) {
  return WRITTEN_OFF_RE.test(String(adj?.description || ""));
}

/**
 * Is this adjustment a ride deduction at all? Type, vendor and the write-off
 * exclusion only — being applied, or already linked, is asked separately
 * because the two call sites answer those two questions differently.
 */
export function isRideDeduction(adj) {
  if (!adj) return false;
  if (String(adj.adjustment_type || "") !== "deduction") return false;
  if (!RIDE_VENDOR_RE.test(String(adj.description || ""))) return false;
  return !isWrittenOffDeduction(adj);
}

/** Already joined to a charge, so never offered again. */
export function rideDeductionIsLinked(adj) {
  return !!adj?.ride_bank_transaction_id;
}

function cents(value) {
  return Math.round(Math.abs(Number(value) || 0) * 100);
}

function amountsMatch(a, b) {
  const ca = cents(a);
  return ca > 0 && ca === cents(b);
}

// Postgres `date` values are calendar dates with no zone. Read them as UTC
// midnight so the browser's own timezone can never shift which day a row is on.
function dayIndex(date) {
  if (!date) return NaN;
  const t = new Date(`${String(date).slice(0, 10)}T00:00:00Z`).getTime();
  return Number.isNaN(t) ? NaN : t / MS_PER_DAY;
}

/** Is `chargeDate` inside the deduction period's matching window? */
export function chargeDateInWindow(chargeDate, periodStart, periodEnd) {
  const c = dayIndex(chargeDate);
  const from = dayIndex(periodStart) - RIDE_WINDOW_DAYS_BEFORE;
  const to = dayIndex(periodEnd) + RIDE_WINDOW_DAYS_AFTER;
  if (Number.isNaN(c) || Number.isNaN(from) || Number.isNaN(to)) return false;
  return c >= from && c <= to;
}

/** How far a charge sits from the period it would repay — used only to order a pick-list. */
function distanceFromPeriod(chargeDate, periodStart, periodEnd) {
  const c = dayIndex(chargeDate);
  const s = dayIndex(periodStart);
  const e = dayIndex(periodEnd);
  if (Number.isNaN(c) || Number.isNaN(s) || Number.isNaN(e)) return Infinity;
  if (c < s) return s - c;
  if (c > e) return c - e;
  return 0;
}

function pairs(deduction, charge) {
  return (
    amountsMatch(deduction?.amount, charge?.amount) &&
    chargeDateInWindow(charge?.transaction_date, deduction?.period_start, deduction?.period_end)
  );
}

/**
 * FORWARD DIRECTION — Expense Coding has a ride charge open and asks which
 * deduction, if any, it repays.
 *
 * `applied` is required for a deduction to be LINKABLE but not for it to be
 * reported. The asymmetry is the point: confirming a suggestion writes a 150
 * allocation and consumes the link, and a deduction that has not yet been
 * applied to a payout may still be edited or dropped — so it is shown, named,
 * and NOT offered. That is why an unapplied match appears under `waiting`
 * rather than silently becoming "no deduction found".
 *
 * @param {Array} deductions  any staff_payroll_adjustment rows
 * @param {object} charge     the bank_transaction being coded
 * @returns {{linkable: Array, waiting: Array, linkedElsewhere: Array}}
 *   linkable        — confirmable now. One => prefill; more than one => pick-list.
 *   waiting         — matches that are not applied to a payout yet.
 *   linkedElsewhere — matches already joined to a different charge.
 */
export function findRideDeductionsForCharge(deductions, charge) {
  const empty = { linkable: [], waiting: [], linkedElsewhere: [] };
  if (!isRideChargeTransaction(charge)) return empty;

  const out = { linkable: [], waiting: [], linkedElsewhere: [] };
  for (const adj of deductions || []) {
    if (!isRideDeduction(adj) || !pairs(adj, charge)) continue;
    if (rideDeductionIsLinked(adj)) {
      // Already linked to THIS charge is not a candidate and not a conflict —
      // it is the charge's own saved answer, reported by linkedRideDeduction().
      if (adj.ride_bank_transaction_id !== charge.id) out.linkedElsewhere.push(adj);
    } else if (adj.applied === true) {
      out.linkable.push(adj);
    } else {
      out.waiting.push(adj);
    }
  }
  const order = (a, b) =>
    distanceFromPeriod(charge.transaction_date, a.period_start, a.period_end) -
    distanceFromPeriod(charge.transaction_date, b.period_start, b.period_end);
  out.linkable.sort(order);
  out.waiting.sort(order);
  return out;
}

/** The deduction already linked to this charge, if any. */
export function linkedRideDeduction(deductions, charge) {
  if (!charge?.id) return null;
  return (deductions || []).find((a) => a.ride_bank_transaction_id === charge.id) || null;
}

/**
 * REVERSE DIRECTION — a ride deduction has just been entered or applied, and we
 * ask whether its charge is already on file.
 *
 * Deliberately does NOT require the deduction to be applied: this direction
 * writes nothing at all, it points the accountant at a charge to re-code, so
 * showing it the moment the deduction exists is the whole value.
 *
 * `codedCategoryCodeOf` lets the caller say what each charge is currently coded
 * to, so the panel can distinguish "still in the coding queue" from "already
 * coded to Transportation, needs re-coding to 150".
 *
 * @returns {Array<{charge: object, currentCode: number|null, alreadyAdvance: boolean}>}
 */
export function findRideChargesForDeduction(charges, deduction, codedCategoryCodeOf = () => null) {
  if (!isRideDeduction(deduction) || rideDeductionIsLinked(deduction)) return [];
  return (charges || [])
    .filter((c) => isRideChargeTransaction(c) && pairs(deduction, c))
    .map((charge) => {
      const raw = codedCategoryCodeOf(charge);
      const currentCode = raw === null || raw === undefined || raw === "" ? null : Number(raw);
      return { charge, currentCode, alreadyAdvance: currentCode === WORKER_ADVANCE_CODE };
    })
    .sort(
      (a, b) =>
        distanceFromPeriod(a.charge.transaction_date, deduction.period_start, deduction.period_end) -
        distanceFromPeriod(b.charge.transaction_date, deduction.period_start, deduction.period_end)
    );
}

// ── Worker identity ────────────────────────────────────────────────────────
// Two active workers on file are Donovan Williams Jr and Donnovan Williams Sr —
// different people, one letter and one suffix apart, and Jr has an unmatched
// ride deduction of his own. A suggestion that prints only a name invites
// confirming the wrong Williams by reflex, so the panel warns and shows the id.

const SUFFIX_RE = /\b(jr|sr|ii|iii|iv|v)\b\.?/gi;

/** Name reduced to its comparable stem: lowercase, no punctuation, no generational suffix. */
export function workerNameKey(staffMember) {
  const full =
    staffMember?.full_name ||
    `${staffMember?.first_name || ""} ${staffMember?.last_name || ""}`;
  return String(full)
    .toLowerCase()
    .replace(SUFFIX_RE, " ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/** Levenshtein distance, capped — we only ever care whether it is 0 or 1. */
function editDistanceWithin(a, b, max) {
  if (Math.abs(a.length - b.length) > max) return false;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i += 1) {
    const row = [i];
    let best = i;
    for (let j = 1; j <= b.length; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      row[j] = Math.min(prev[j] + 1, row[j - 1] + 1, prev[j - 1] + cost);
      if (row[j] < best) best = row[j];
    }
    if (best > max) return false;
    prev = row;
  }
  return prev[b.length] <= max;
}

/**
 * Is this worker's name within one edit of another ACTIVE worker's, once
 * generational suffixes are set aside? Suffixes are stripped BEFORE comparing,
 * so "Donovan Williams Jr" vs "Donnovan Williams Sr" compares as
 * "donovan williams" vs "donnovan williams" — one edit apart, flagged. Keeping
 * the suffix would have made them two edits apart and let the pair through,
 * which is precisely the pair that needs catching.
 *
 * @returns {{ambiguous: boolean, others: Array}} others = the names it collides with
 */
export function workerNameAmbiguity(staffList, staffId) {
  const self = (staffList || []).find((s) => s.id === staffId);
  if (!self) return { ambiguous: false, others: [] };
  const key = workerNameKey(self);
  if (!key) return { ambiguous: false, others: [] };
  const others = (staffList || []).filter(
    (s) =>
      s.id !== staffId &&
      s.status === "active" &&
      editDistanceWithin(key, workerNameKey(s), 1)
  );
  return { ambiguous: others.length > 0, others };
}

/** Display name for a worker, without inventing one. */
export function workerLabel(staffMember) {
  if (!staffMember) return "Unknown worker";
  return (
    staffMember.full_name ||
    `${staffMember.first_name || ""} ${staffMember.last_name || ""}`.trim() ||
    "Unknown worker"
  );
}

// ── Category lookup ────────────────────────────────────────────────────────
// expense_category.code is TEXT in the database ("150"), so compare numerically
// rather than by string identity.

/** The expense_category row for a numeric code, or null. */
export function categoryByCode(categories, code) {
  return (categories || []).find((c) => Number(c.code) === Number(code)) || null;
}

/** Its id, or "" — the empty value every allocation field in Expense Coding uses. */
export function categoryIdByCode(categories, code) {
  return categoryByCode(categories, code)?.id || "";
}

/** Numeric code of the category an allocation is coded to, or null. */
export function allocationCategoryCode(categories, allocation) {
  const cat = (categories || []).find((c) => c.id === allocation?.expense_category_id);
  return cat ? Number(cat.code) : null;
}

// ── Descriptions for the panel ─────────────────────────────────────────────

function money(value) {
  return `$${Math.abs(Number(value) || 0).toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

/** One line for a ride deduction in a pick-list. */
export function describeRideDeduction(adj, staffMember) {
  const period =
    adj?.period_start && adj?.period_end ? `${adj.period_start} to ${adj.period_end}` : "unknown period";
  return `${workerLabel(staffMember)} · ${money(adj?.amount)} · pay period ${period}`;
}

/** One line for a ride charge in a pick-list. */
export function describeRideCharge(tx) {
  return `${tx?.transaction_date || "unknown date"} · ${money(tx?.amount)}${
    tx?.card_last_four ? ` · card ${tx.card_last_four}` : ""
  }`;
}

// ── The decision the panel renders ─────────────────────────────────────────
/**
 * Everything Expense Coding needs to know about one ride charge, in one object.
 *
 * WHY THIS IS NOT JUST "the candidates for this charge". Uniqueness has to hold
 * in BOTH directions before a suggestion may be pre-filled. Consider the real
 * case: Donnovan Williams Sr has ONE $27.93 deduction and TWO $27.93 charges
 * (10/21 and 10/26). Open the 10/21 charge and it has exactly one candidate
 * deduction — pre-filling there would quietly award the deduction to 10/21, and
 * the 10/26 charge would then report "no deduction found", which is a guess
 * dressed up as a finding. So a lone candidate that ALSO fits another charge is
 * returned as `contested`: still offered, never pre-filled, and named alongside
 * the other charges it could belong to so the accountant picks deliberately.
 *
 * @param {{charge: object, deductions: Array, charges: Array}} input
 *   `charges` is the ride-charge pool used ONLY to count the reverse direction.
 * @returns {{
 *   kind: 'not_a_ride'|'linked'|'one'|'contested'|'many'|'none',
 *   deduction: object|null,
 *   candidates: Array<{deduction: object, alsoFits: Array}>,
 *   waiting: Array, linkedElsewhere: Array
 * }}
 */
export function buildRideSuggestion({ charge, deductions, charges }) {
  const base = { kind: "not_a_ride", deduction: null, candidates: [], waiting: [], linkedElsewhere: [] };
  if (!isRideChargeTransaction(charge)) return base;

  const already = linkedRideDeduction(deductions, charge);
  if (already) return { ...base, kind: "linked", deduction: already };

  const { linkable, waiting, linkedElsewhere } = findRideDeductionsForCharge(deductions, charge);

  // For each candidate, which OTHER ride charges would also pair with it.
  const candidates = linkable.map((deduction) => ({
    deduction,
    alsoFits: (charges || []).filter(
      (c) => c.id !== charge.id && isRideChargeTransaction(c) && pairs(deduction, c)
    ),
  }));

  if (candidates.length === 0) return { ...base, kind: "none", waiting, linkedElsewhere };
  if (candidates.length > 1) return { ...base, kind: "many", candidates, waiting, linkedElsewhere };

  const only = candidates[0];
  return {
    ...base,
    kind: only.alsoFits.length > 0 ? "contested" : "one",
    deduction: only.deduction,
    candidates,
    waiting,
    linkedElsewhere,
  };
}

/**
 * Where to send someone to act on a ride charge.
 *
 * Deliberately asymmetric, because only one of the two screens can be deep
 * linked today:
 *   * ALREADY CODED -> /coded-transactions?month=&highlight=, the existing
 *     convention (CodedTransactions.jsx seeds the month filter from the URL and
 *     scrolls to `tx-<id>`). The charge is not in the coding queue at all, so
 *     this is also the only screen that can show it.
 *   * NOT CODED YET -> /expense-coding, the queue itself, with no row anchor.
 *     Expense Coding's rows carry no element id and the view is filtered by LLC
 *     and paginated, so a ?highlight= there would be a promise the page cannot
 *     keep. The panel names the date, amount and card instead, and the
 *     ride-advance suggestion greets them when they open the row.
 *
 * Month is sliced from the date string rather than built through a Date, per
 * the Pacific-date rule — no UTC conversion is involved at any point.
 */
export function rideChargeLink(charge, currentCode) {
  const coded = currentCode !== null && currentCode !== undefined;
  if (!coded) return "/expense-coding";
  const month = String(charge?.transaction_date || "").slice(0, 7);
  const params = new URLSearchParams();
  if (/^\d{4}-\d{2}$/.test(month)) params.set("month", month);
  params.set("highlight", String(charge?.id || ""));
  return `/coded-transactions?${params.toString()}`;
}

/** Words for the button, so it does not say "Open" when it cannot open the row. */
export function rideChargeLinkLabel(currentCode) {
  return currentCode === null || currentCode === undefined ? "Go to coding queue" : "Open";
}

// ── The three allocation shapes this feature produces ──────────────────────
// Pure, so what "confirming a suggestion" actually DOES to the coding form is
// pinned by tests rather than living only inside a click handler.

/**
 * Confirming a ride advance: category 150 and the worker the deduction names.
 * `resident_id` is cleared because an allocation may name a worker or a
 * resident, never both (the save path refuses rows that do).
 */
export function advanceAllocation(allocation, { categoryId, staffId }) {
  return { ...allocation, expense_category_id: categoryId, staff_id: staffId, resident_id: null };
}

/**
 * "Advance to a worker" with no deduction on file: the category only. The worker
 * is chosen in the allocation row's own Staff / Contractor field, so there is
 * exactly one place in the form where a worker is picked.
 */
export function advanceAllocationNoWorker(allocation, { categoryId }) {
  return { ...allocation, expense_category_id: categoryId, resident_id: null };
}

/**
 * "Company pays": Transportation, no worker, and a note recording that no
 * deduction was found — so a reader later can tell "we checked and there was
 * none" from "nobody looked". Appends rather than overwriting anything the
 * accountant already typed, and never writes the note twice.
 */
export function transportationAllocation(allocation, { categoryId }) {
  const existing = String(allocation?.notes || "").trim();
  const notes = !existing
    ? NO_DEDUCTION_NOTE
    : existing.includes(NO_DEDUCTION_NOTE)
      ? existing
      : `${existing} — ${NO_DEDUCTION_NOTE}`;
  return { ...allocation, expense_category_id: categoryId, staff_id: null, notes };
}

/**
 * May the confirmed link still be written when Save runs?
 *
 * A confirmation describes ONE coding: this worker, as an advance. If the
 * accountant then changes the worker, changes the category, or splits the
 * charge across several rows, the link no longer describes what is being saved
 * — so it is dropped rather than recorded against coding it does not match.
 */
export function rideLinkIsStillValid({ deduction, allocations, categories }) {
  if (!deduction) return false;
  if (!Array.isArray(allocations) || allocations.length !== 1) return false;
  const [alloc] = allocations;
  if (alloc.staff_id !== deduction.staff_id) return false;
  return allocationCategoryCode(categories, alloc) === WORKER_ADVANCE_CODE;
}
