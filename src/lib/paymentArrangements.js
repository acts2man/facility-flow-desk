/**
 * paymentArrangements — the words and the shape of a `collection_payment_plan`.
 *
 * WHY THREE KINDS AND NOT ONE FORM
 * Four cases carried `collection_case.status = 'payment_plan'` and nothing acted
 * on it: they came up in the queue every morning as ordinary delinquents, and
 * the arrangement lived in the accountant's head. But the three real
 * arrangements are not variations of one thing —
 *
 *   pay_down      Grace: $25 a month against a 2023 invoice. 48 months to clear.
 *                 The test is DID THE INSTALMENT ARRIVE.
 *   split_payment Raymundo: pays each month's invoice in two instalments and
 *                 clears it in full. The test is THE BALANCE, not the amount.
 *   agreed_date   Linda: pays the full amount, on the 20th rather than the 4th.
 *                 Nothing is owed differently; only the chase date moves.
 *
 * A single form with every field would let someone record Linda as a pay-down
 * and quietly turn "pays late" into "is on a plan". So the FIRST question is
 * which kind, and each kind asks only for what it actually needs.
 *
 * WHAT THIS MODULE IS NOT
 * It does not decide whether a period was met, whether a case stands down, or
 * what a plan's balance is. `payment_plan_period_status()` and
 * `collections_case_stood_down()` do that in Postgres, and the sweep reads them.
 * Everything here is either the COPY (labels, one-sentence summaries, the
 * warnings the form has to say out loud) or a pure transform of a form into the
 * row it writes. Re-deriving the status on the client is how the worklist and
 * the sweep drifted apart the last time.
 *
 * The `agreed_date` copy is load-bearing, not decoration. Due dates and terms
 * come from the payer alias BY DESIGN, so nobody editing a resident's billing
 * screen can change what is owed. An agreed later date is recorded as an
 * ARRANGEMENT for that reason, and `billing_profile.expected_payment_day` stays
 * deprecated and unused.
 */

// ── Column vocabularies (mirrors the CHECK constraints) ─────────────────────

export const PLAN_KINDS = ["pay_down", "split_payment", "agreed_date"];
export const PLAN_FREQUENCIES = ["monthly", "twice_monthly", "weekly"];
export const PLAN_STATUSES = ["active", "completed", "broken", "cancelled"];

/**
 * The sentence every arrangement form has to say out loud, for all three kinds.
 * Suppressing the late fee is the concession being granted; an operator who
 * cannot see that on the form does not know what they are agreeing to.
 */
export const LATE_FEE_NOTE =
  "No late fee will be charged while this arrangement is being kept.";

/**
 * The `agreed_date` warning. Recording a later payment DATE must never read as
 * changing what is owed — same amount, same due date, same invoice.
 */
export const AGREED_DATE_NOTE =
  "This does not change the invoice. Same amount, same due date. It only changes when collections starts chasing.";

/** Every kind captures this. An arrangement nobody wrote down is folklore. */
export const PROVENANCE_NOTE =
  "Record who agreed it, when, and the terms in their own words.";

/**
 * The kind picker, in the order it is offered. `question` is the headline the
 * chooser shows; `blurb` is the operator's own description of the situation,
 * quoted almost verbatim from how the three real cases were described.
 */
export const PLAN_KIND_META = {
  pay_down: {
    value: "pay_down",
    question: "Catching up an old balance",
    blurb: "They owe a past balance and are paying it down over time.",
    example: "$25 a month against a 2023 invoice.",
    /** Short label for a card, badge or table cell. */
    label: "Paying down a balance",
    accent: "amber",
  },
  split_payment: {
    value: "split_payment",
    question: "Splitting each month's invoice",
    blurb: "They pay each month's invoice in instalments but clear it in full.",
    example: "Two payments a month against a $767.29 invoice.",
    label: "Splitting the invoice",
    accent: "blue",
  },
  agreed_date: {
    value: "agreed_date",
    question: "A later payment date, not a plan",
    blurb: "They pay the full amount, just later than the due date.",
    example: "Pays in full, but around the 20th rather than the 4th.",
    label: "Agreed payment date",
    accent: "slate",
  },
};

export const PLAN_STATUS_LABEL = {
  active: "Active",
  completed: "Completed",
  broken: "Broken",
  cancelled: "Cancelled",
};

export const PLAN_STATUS_BADGE = {
  active: "bg-blue-50 text-blue-700 border-blue-200",
  completed: "bg-emerald-50 text-emerald-700 border-emerald-200",
  broken: "bg-red-50 text-red-700 border-red-200",
  cancelled: "bg-slate-50 text-slate-600 border-slate-200",
};

/** Human label for a kind. Unknown values come back verbatim, never blank. */
export function planKindLabel(kind) {
  return PLAN_KIND_META[kind]?.label || String(kind || "—");
}

export function planStatusLabel(status) {
  return PLAN_STATUS_LABEL[status] || String(status || "—");
}

export function planStatusBadgeClass(status) {
  return PLAN_STATUS_BADGE[status] || "bg-slate-50 text-slate-600 border-slate-200";
}

// ── Small formatters ────────────────────────────────────────────────────────

/** `$1,234.00`. Null and undefined read as zero, never as "NaN". */
export function planMoney(n) {
  return `$${(Number(n) || 0).toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/**
 * "Sep 25" from a plain 'YYYY-MM-DD'.
 *
 * Parsed by hand rather than through `new Date()`: `expected_by`, `starts_on`
 * and `agreed_on` are DATE values, and `new Date("2026-09-25")` is UTC
 * midnight, which renders as Sep 24 in Pacific. The same off-by-one CLAUDE.md's
 * timezone rule exists to stop. Anything unparseable is echoed back rather than
 * swallowed.
 */
export function shortDate(value) {
  const s = String(value || "").slice(0, 10);
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!m) return s || null;
  const month = MONTHS[Number(m[2]) - 1];
  if (!month) return s;
  return `${month} ${Number(m[3])}`;
}

/** "1st", "2nd", "3rd", "21st" … for a day-of-month. Null for a bad day. */
export function ordinalDay(day) {
  const n = Number(day);
  if (!Number.isInteger(n) || n < 1 || n > 31) return null;
  const rem100 = n % 100;
  if (rem100 >= 11 && rem100 <= 13) return `${n}th`;
  switch (n % 10) {
    case 1: return `${n}st`;
    case 2: return `${n}nd`;
    case 3: return `${n}rd`;
    default: return `${n}th`;
  }
}

/** "a month" / "twice a month" / "a week" — the tail of "$25 <cadence>". */
export function frequencyPhrase(frequency) {
  if (frequency === "twice_monthly") return "twice a month";
  if (frequency === "weekly") return "a week";
  return "a month";
}

/** "each month" / "twice a month" / "each week" — the standalone form. */
export function frequencyPeriodPhrase(frequency) {
  if (frequency === "twice_monthly") return "twice a month";
  if (frequency === "weekly") return "each week";
  return "each month";
}

// ── The arrangement, in one sentence ────────────────────────────────────────

/**
 * One sentence describing what was agreed, from the plan row alone.
 *
 * Deliberately says nothing about whether it is being kept — that is the
 * period status, and mixing the two produces a card that reads as a verdict on
 * an agreement rather than a record of it.
 *
 * A NULL `expected_amount` on a pay-down is "whatever they can", which is a
 * real arrangement and must not print as "$0.00 a month".
 */
export function arrangementSentence(plan) {
  if (!plan) return "";
  const day = ordinalDay(plan.expected_day);
  const fullByDay = ordinalDay(plan.expect_full_by_day);

  if (plan.kind === "pay_down") {
    const amountPart =
      plan.expected_amount == null
        ? `Paying down an old balance — whatever they can manage ${frequencyPeriodPhrase(plan.frequency)}`
        : `Paying down an old balance at ${planMoney(plan.expected_amount)} ${frequencyPhrase(plan.frequency)}`;
    return day ? `${amountPart}, expected around the ${day}.` : `${amountPart}.`;
  }

  if (plan.kind === "split_payment") {
    const n = Number(plan.installments_per_period);
    const instalments =
      Number.isInteger(n) && n > 0
        ? `${n} instalment${n === 1 ? "" : "s"}`
        : "instalments";
    const head = `Pays each month's invoice in ${instalments}`;
    return fullByDay ? `${head}, cleared in full by the ${fullByDay}.` : `${head}, cleared in full within the month.`;
  }

  if (plan.kind === "agreed_date") {
    return day
      ? `Pays the full amount, but around the ${day} rather than the due date.`
      : "Pays the full amount, later than the due date.";
  }

  return planKindLabel(plan.kind);
}

/**
 * Who agreed it and when, as one line — or null when nobody wrote it down.
 * "Unknown" is not printed: a missing name is a gap the card should show as a
 * gap, not paper over with a word.
 */
export function agreedWithLine(plan) {
  if (!plan) return null;
  const who = String(plan.agreed_with || "").trim();
  const when = shortDate(plan.agreed_on);
  if (who && when) return `Agreed with ${who} on ${when}`;
  if (who) return `Agreed with ${who}`;
  if (when) return `Agreed ${when}`;
  return null;
}

/**
 * "48 months to clear at this rate." — the pay-down figure leadership needs.
 *
 * Grace is 48 months at $25. That is NOT a reason to chase her; it is a number
 * that should be visible rather than discovered. Returns null where the RPC
 * gave none (any kind but pay_down, no instalment amount, or nothing owed).
 */
export function monthsToClearSentence(months) {
  const n = Number(months);
  if (!Number.isFinite(n) || n <= 0) return null;
  return `${n} month${n === 1 ? "" : "s"} to clear at this rate`;
}

// ── Period status, as words ─────────────────────────────────────────────────

/**
 * Turn `payment_plan_period_status()` into a headline and a detail line.
 *
 * The RPC is the authority on `met`, `overdue_in_period` and
 * `carrying_prior_period`; this only chooses words for them. Three tones:
 *
 *   met      — this period is satisfied. For a pay-down that means the
 *              instalment landed; for the other two it means the BALANCE is
 *              clear, which is the whole test.
 *   waiting  — not satisfied, but the expected day has not arrived. Linda on
 *              the 6th is waiting, not late, and must not read as late.
 *   missed   — not satisfied and past the expected day. This is the state that
 *              puts the case back on the queue as `plan_missed`.
 *
 * @param {object|null} status jsonb from payment_plan_period_status()
 * @returns {{tone:'met'|'waiting'|'missed', headline:string, detail:string|null}|null}
 */
export function describePeriodStatus(status) {
  if (!status || status.ok === false) return null;

  const met = status.met === true;
  const overdue = status.overdue_in_period === true;
  const received = Number(status.received_this_period) || 0;
  const expected = status.expected_amount == null ? null : Number(status.expected_amount);
  const expectedBy = shortDate(status.expected_by);
  const balanceClearing = status.kind === "split_payment" || status.kind === "agreed_date";

  if (met) {
    return {
      tone: "met",
      headline: "Kept this month",
      detail: balanceClearing
        ? "Nothing outstanding for this period."
        : expected == null
          ? `${planMoney(received)} received.`
          : `${planMoney(received)} received of ${planMoney(expected)} expected.`,
    };
  }

  const receivedLine =
    received > 0
      ? `${planMoney(received)} received so far.`
      : "Nothing received yet this period.";

  if (overdue) {
    return {
      tone: "missed",
      headline: expectedBy ? `Missed — was expected by ${expectedBy}` : "Missed this period",
      detail: receivedLine,
    };
  }

  return {
    tone: "waiting",
    headline: expectedBy ? `Expected by ${expectedBy}` : "Expected this period",
    detail: receivedLine,
  };
}

/** Badge classes for a `describePeriodStatus` tone. */
export function periodToneBadgeClass(tone) {
  if (tone === "met") return "bg-emerald-50 text-emerald-700 border-emerald-200";
  if (tone === "missed") return "bg-red-50 text-red-700 border-red-200";
  return "bg-amber-50 text-amber-700 border-amber-200";
}

/**
 * The carried-balance line, shown for EVERY kind.
 *
 * Linda carries $15,200 of old balance even though it does not put her back in
 * the queue before the 20th — the RPC reports `carrying_prior_period` for all
 * three kinds and only forces a split-payment case back onto the list. Hiding
 * it on the other two would mean the one screen that knows about the arrears
 * declines to mention them.
 */
export function carryingPriorPeriodLine(status) {
  if (!status || status.carrying_prior_period !== true) return null;
  const balance = Number(status.balance) || 0;
  const forces = status.kind === "split_payment";
  return {
    amount: balance,
    text: `Carrying ${planMoney(balance)} from an earlier period that never cleared.`,
    // Whether the carry alone puts the case back on the queue. For an agreed
    // date it deliberately does not: somebody who pays on the 20th will not pay
    // on the 5th because they also owe an older month.
    forcesQueue: forces,
    note: forces
      ? "An earlier month never cleared, so this case is back on the queue."
      : "This does not put the case back on the queue before the agreed day.",
  };
}

// ── Form → row ──────────────────────────────────────────────────────────────

/** Blank form state for a kind. Every field the three kinds can ask for. */
export function emptyArrangementForm(kind, today = "") {
  return {
    kind,
    // pay_down
    amountMode: "fixed", // 'fixed' | 'whatever' — 'whatever' writes NULL
    expectedAmount: "",
    expectedDay: "",
    // split_payment
    installmentsPerPeriod: "2",
    expectFullByDay: "",
    // shared
    frequency: "monthly",
    startsOn: today,
    agreedWith: "",
    agreedOn: today,
    termsNote: "",
  };
}

function dayValue(raw) {
  const n = Number(raw);
  return Number.isInteger(n) && n >= 1 && n <= 31 ? n : null;
}

/**
 * Validate a form for its kind. Returns `{}` when it is good to save.
 *
 * Only what the kind actually needs is required, which is the point of asking
 * the kind first. `expected_amount` is never required: "whatever they can send"
 * is a real pay-down, and on the other two kinds the amount is the invoice's,
 * not the arrangement's.
 */
export function validateArrangementForm(form) {
  const errors = {};
  if (!form || !PLAN_KINDS.includes(form.kind)) {
    return { kind: "Choose what kind of arrangement this is." };
  }
  if (!PLAN_FREQUENCIES.includes(form.frequency)) {
    errors.frequency = "Choose how often they pay.";
  }
  if (!String(form.startsOn || "").trim()) {
    errors.startsOn = "Say when the arrangement starts.";
  }

  if (form.kind === "pay_down") {
    if (form.amountMode === "fixed") {
      const amt = Number(form.expectedAmount);
      if (!Number.isFinite(amt) || amt <= 0) {
        errors.expectedAmount = "Enter the amount per period, or choose “whatever they can”.";
      }
    }
    if (dayValue(form.expectedDay) === null) {
      errors.expectedDay = "Enter the day of the month it is expected (1–31).";
    }
  }

  if (form.kind === "split_payment") {
    const n = Number(form.installmentsPerPeriod);
    if (!Number.isInteger(n) || n < 2 || n > 31) {
      errors.installmentsPerPeriod = "Enter how many instalments the month is split into (2–31).";
    }
    if (dayValue(form.expectFullByDay) === null) {
      errors.expectFullByDay = "Enter the day the balance must be cleared by (1–31).";
    }
  }

  if (form.kind === "agreed_date") {
    if (dayValue(form.expectedDay) === null) {
      errors.expectedDay = "Enter the day of the month they pay (1–31).";
    }
    if (!String(form.agreedWith || "").trim()) {
      errors.agreedWith = "Record who agreed this.";
    }
    if (!String(form.termsNote || "").trim()) {
      errors.termsNote = "Record the terms in their own words.";
    }
  }

  return errors;
}

/**
 * Build the `collection_payment_plan` row a form writes.
 *
 * Every field a kind does NOT use is written as explicit NULL rather than left
 * off, so re-recording an arrangement on a case cannot leave a stale
 * `expected_amount` behind to be read as an instalment that was never agreed.
 *
 * `status`, `consecutive_misses` and the billing flag are all the database's:
 * the flag is applied and removed by a trigger, so nothing here writes it.
 */
export function buildArrangementRow(form, { caseId, residentId, createdBy = null } = {}) {
  const kind = form.kind;
  const isPayDown = kind === "pay_down";
  const isSplit = kind === "split_payment";

  const expectedAmount =
    isPayDown && form.amountMode === "fixed" && Number(form.expectedAmount) > 0
      ? Math.round(Number(form.expectedAmount) * 100) / 100
      : null;

  return {
    kind,
    collection_case_id: caseId,
    resident_id: residentId || null,
    // Only a pay-down carries an instalment figure. For the other two the test
    // is the balance, so naming an amount here would invent a commitment.
    expected_amount: expectedAmount,
    expected_day: isSplit ? null : dayValue(form.expectedDay),
    expect_full_by_day: isSplit ? dayValue(form.expectFullByDay) : null,
    installments_per_period: isSplit ? Number(form.installmentsPerPeriod) : null,
    frequency: form.frequency,
    starts_on: String(form.startsOn || "").trim() || null,
    ends_on: null,
    status: "active",
    agreed_with: String(form.agreedWith || "").trim() || null,
    agreed_on: String(form.agreedOn || "").trim() || null,
    terms_note: String(form.termsNote || "").trim() || null,
    created_by: createdBy || null,
  };
}
