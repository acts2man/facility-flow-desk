import { describe, it, expect } from "vitest";
import {
  candidateFollowupRules,
  resolveFollowupRule,
  describeFollowup,
  fmtFollowUpDate,
} from "@/lib/collectionsFollowup";

/**
 * The live `collections_followup_rule` rows, as of the cadence this screen
 * reports. Only the columns the client reads are kept.
 */
const RULES = [
  { outcome: "left_voicemail", contact_method: null, payer_kind: "any", days_until_next: 3, also_day_after_promise: false, closes_case: false, escalates: false, label: "Left a message", notes: "No answer in 3 days means try again, by a different route.", sort_order: 10 },
  { outcome: "no_answer", contact_method: null, payer_kind: "any", days_until_next: 3, also_day_after_promise: false, closes_case: false, escalates: false, label: "No answer", notes: null, sort_order: 20 },
  { outcome: "spoke_to_rp", contact_method: null, payer_kind: "any", days_until_next: 3, also_day_after_promise: false, closes_case: false, escalates: false, label: "Spoke to them, no commitment", notes: "Keep the pressure on.", sort_order: 30 },
  { outcome: "other", contact_method: "email", payer_kind: "family", days_until_next: 2, also_day_after_promise: false, closes_case: false, escalates: false, label: "Emailed a family contact", notes: null, sort_order: 40 },
  { outcome: "no_answer", contact_method: "email", payer_kind: "family", days_until_next: 2, also_day_after_promise: false, closes_case: false, escalates: false, label: "Emailed a family contact, no reply", notes: null, sort_order: 45 },
  { outcome: "other", contact_method: "email", payer_kind: "organization", days_until_next: 5, also_day_after_promise: false, closes_case: false, escalates: false, label: "Emailed an organisation", notes: "Conservators, counties and rep payees run their own cycles.", sort_order: 50 },
  { outcome: "other", contact_method: "mail", payer_kind: "any", days_until_next: 7, also_day_after_promise: false, closes_case: false, escalates: false, label: "Sent a written notice", notes: "The hand-delivered past-due notice.", sort_order: 60 },
  { outcome: "payment_promised", contact_method: null, payer_kind: "any", days_until_next: null, also_day_after_promise: true, closes_case: false, escalates: false, label: "Promise to pay", notes: "Surfaces the day BEFORE the promised date.", sort_order: 70 },
  { outcome: "payment_received", contact_method: null, payer_kind: "any", days_until_next: null, also_day_after_promise: false, closes_case: true, escalates: false, label: "Payment received", notes: "Closes the case.", sort_order: 80 },
  { outcome: "disputed", contact_method: null, payer_kind: "any", days_until_next: 1, also_day_after_promise: false, closes_case: false, escalates: true, label: "Disputed", notes: "Escalates immediately.", sort_order: 90 },
  { outcome: "other", contact_method: null, payer_kind: "any", days_until_next: 3, also_day_after_promise: false, closes_case: false, escalates: false, label: "Other", notes: null, sort_order: 99 },
];

describe("candidateFollowupRules", () => {
  it("keeps only the rules whose method matches, or that name no method at all", () => {
    const got = candidateFollowupRules(RULES, { outcome: "other", contactMethod: "email" });
    expect(got.map((r) => r.label)).toEqual([
      // Method-specific first, then the catch-all — the trigger's own order.
      "Emailed a family contact",
      "Emailed an organisation",
      "Other",
    ]);
  });

  it("drops a method-specific rule when the method is something else", () => {
    const got = candidateFollowupRules(RULES, { outcome: "other", contactMethod: "phone" });
    expect(got.map((r) => r.label)).toEqual(["Other"]);
  });
});

describe("resolveFollowupRule", () => {
  // payer_kind is server-side (collections_payer_kind), so family (2 days) and
  // organisation (5 days) both fit an emailed 'other'. The date that actually
  // came back is the evidence that says which fired.
  it("settles family vs organisation on the gap the database actually wrote", () => {
    expect(
      resolveFollowupRule(RULES, { outcome: "other", contactMethod: "email", observedDays: 5 })
        .label
    ).toBe("Emailed an organisation");
    expect(
      resolveFollowupRule(RULES, { outcome: "other", contactMethod: "email", observedDays: 2 })
        .label
    ).toBe("Emailed a family contact");
  });

  it("falls back to the DB's specificity order when the gap matches nothing", () => {
    // The 3-attempts-no-contact override in the trigger sets +7 regardless of
    // the rule; the label is still the rule that ran.
    expect(
      resolveFollowupRule(RULES, { outcome: "left_voicemail", contactMethod: "phone", observedDays: 7 })
        .label
    ).toBe("Left a message");
  });

  it("stands in the catch-all for an outcome no rule covers, like the trigger does", () => {
    expect(resolveFollowupRule(RULES, { outcome: "refused", contactMethod: "phone" }).label).toBe(
      "Other"
    );
  });

  it("returns null rather than guessing when no rules are readable", () => {
    expect(resolveFollowupRule([], { outcome: "left_voicemail" })).toBeNull();
  });
});

describe("describeFollowup", () => {
  it("says the date, the real gap and the rule that produced it", () => {
    const d = describeFollowup({
      nextDate: "2026-09-05",
      contactDate: "2026-09-02",
      rules: RULES,
      outcome: "left_voicemail",
      contactMethod: "phone",
    });
    expect(d.headline).toBe("Next follow-up: Sep 5 (3 days — left a message)");
    expect(d.detail).toBe("No answer in 3 days means try again, by a different route.");
  });

  it("measures the gap from the two dates, never from the rule", () => {
    // The trigger's 3-attempts override pushed this to +7. The sentence has to
    // agree with the date beside it, so it says 7.
    const d = describeFollowup({
      nextDate: "2026-09-09",
      contactDate: "2026-09-02",
      rules: RULES,
      outcome: "left_voicemail",
      contactMethod: "phone",
    });
    expect(d.headline).toBe("Next follow-up: Sep 9 (7 days — left a message)");
  });

  it("reads a promise as the day BEFORE the promised date", () => {
    const d = describeFollowup({
      nextDate: "2026-09-14",
      contactDate: "2026-09-02",
      rules: RULES,
      outcome: "payment_promised",
      contactMethod: "phone",
    });
    expect(d.headline).toBe("Next follow-up: Sep 14 (12 days — promise to pay)");
  });

  it("says the case is closed when a payment closed it, and offers no date", () => {
    const d = describeFollowup({
      nextDate: null,
      contactDate: "2026-09-02",
      rules: RULES,
      outcome: "payment_received",
      contactMethod: "other",
      caseClosed: true,
    });
    expect(d.headline).toBe("Case closed — payment received.");
    expect(d.date).toBeNull();
  });

  it("says so plainly when the rules left no date at all", () => {
    const d = describeFollowup({
      nextDate: null,
      contactDate: "2026-09-02",
      rules: RULES,
      outcome: "payment_promised",
      contactMethod: "phone",
    });
    expect(d.headline).toBe("No follow-up date set — promise to pay.");
  });

  // A reader without finance access gets [] from collections_followup_rule.
  // The DATE is still the database's; only the rule's name is missing.
  it("still reports the date when the rule table is unreadable", () => {
    const d = describeFollowup({
      nextDate: "2026-09-05",
      contactDate: "2026-09-02",
      rules: [],
      outcome: "left_voicemail",
      contactMethod: "phone",
    });
    expect(d.headline).toBe("Next follow-up: Sep 5 (3 days)");
    expect(d.rule).toBeNull();
  });

  it("reads a same-day follow-up as today, not '0 days'", () => {
    const d = describeFollowup({
      nextDate: "2026-09-02",
      contactDate: "2026-09-02",
      rules: [],
      outcome: "disputed",
      contactMethod: "phone",
    });
    expect(d.headline).toBe("Next follow-up: Sep 2 (today)");
  });

  it("singularises one day", () => {
    const d = describeFollowup({
      nextDate: "2026-09-03",
      contactDate: "2026-09-02",
      rules: RULES,
      outcome: "disputed",
      contactMethod: "phone",
    });
    expect(d.headline).toBe("Next follow-up: Sep 3 (1 day — disputed)");
  });
});

describe("fmtFollowUpDate", () => {
  it("formats the way an operator says a date out loud", () => {
    expect(fmtFollowUpDate("2026-09-05")).toBe("Sep 5");
    expect(fmtFollowUpDate("2026-09-05T00:00:00Z")).toBe("Sep 5");
  });

  it("returns null for nothing", () => {
    expect(fmtFollowUpDate(null)).toBeNull();
    expect(fmtFollowUpDate("")).toBeNull();
  });
});
