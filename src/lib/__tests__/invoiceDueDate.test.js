import { describe, it, expect } from "vitest";
import { differenceInDays, format } from "date-fns";
import { calculateDueDate } from "@/lib/invoiceDueDate";

const ymd = (d) => format(d, "yyyy-MM-dd");

// A payer alias that DOES carry a grace period, to prove grace never leaks onto a
// present due_date. 5 is the value actually configured on the live aliases.
const ALIAS_WITH_GRACE = { grace_period_days: 5, payment_terms_days: 30 };

describe("calculateDueDate — present due_date", () => {
  it("returns the stored due_date unchanged, with NO grace added", () => {
    const inv = { date: "2026-07-20", due_date: "2026-08-18" };
    expect(ymd(calculateDueDate(inv, ALIAS_WITH_GRACE))).toBe("2026-08-18");
  });

  it("ignores grace_period_days entirely when due_date is present", () => {
    const inv = { date: "2026-07-20", due_date: "2026-08-18" };
    const withGrace = calculateDueDate(inv, { grace_period_days: 30 });
    const withoutAlias = calculateDueDate(inv, null);
    expect(ymd(withGrace)).toBe("2026-08-18");
    expect(ymd(withoutAlias)).toBe("2026-08-18");
    expect(withGrace.getTime()).toBe(withoutAlias.getTime());
  });

  it("ignores payment terms when due_date is present (never date + terms)", () => {
    // net_45 alias, but due_date says otherwise — due_date wins.
    const inv = { date: "2026-07-20", due_date: "2026-08-18" };
    const alias = { canonical: "MasterCare Recuperative", grace_period_days: 5 };
    expect(ymd(calculateDueDate(inv, alias))).toBe("2026-08-18");
  });

  it("treats an invoice 1 day past due_date as 1 day overdue, not 6", () => {
    const inv = { date: "2026-07-20", due_date: "2026-08-18" };
    const asOf = new Date(2026, 7, 19); // 2026-08-19, one day past
    const days = differenceInDays(asOf, calculateDueDate(inv, ALIAS_WITH_GRACE));
    expect(days).toBe(1);
  });

  it("is overdue on every one of days 1-5 past due_date (grace does not suppress)", () => {
    const inv = { date: "2026-07-20", due_date: "2026-08-18" };
    const dueDate = calculateDueDate(inv, ALIAS_WITH_GRACE);
    for (let d = 1; d <= 5; d++) {
      const asOf = new Date(2026, 7, 18 + d);
      expect(differenceInDays(asOf, dueDate)).toBe(d);
    }
  });

  it("is not overdue on the due date itself", () => {
    const inv = { date: "2026-07-20", due_date: "2026-08-18" };
    const asOf = new Date(2026, 7, 18);
    expect(differenceInDays(asOf, calculateDueDate(inv, ALIAS_WITH_GRACE))).toBe(0);
  });
});

describe("calculateDueDate — null due_date fallback (unchanged: date + terms + grace)", () => {
  it("uses default terms 30 + default grace 5 when no alias is given", () => {
    const inv = { date: "2026-07-20" };
    // 2026-07-20 + 35 = 2026-08-24
    expect(ymd(calculateDueDate(inv, null))).toBe("2026-08-24");
  });

  it("uses MasterCare Recuperative terms 45 + grace 5", () => {
    const inv = { date: "2026-07-20" };
    const alias = { canonical: "MasterCare Recuperative", grace_period_days: 5 };
    // 2026-07-20 + 50 = 2026-09-08
    expect(ymd(calculateDueDate(inv, alias))).toBe("2026-09-08");
  });

  it("uses Private Pay terms 30 + grace 5", () => {
    const inv = { date: "2026-07-20" };
    const alias = { canonical: "Private Pay (Full)", grace_period_days: 5 };
    expect(ymd(calculateDueDate(inv, alias))).toBe("2026-08-24");
  });

  it("falls back to payment_terms_days for a non-MasterCare, non-Private alias", () => {
    const inv = { date: "2026-07-20" };
    const alias = { canonical: "Some Other Payer", payment_terms_days: 60, grace_period_days: 5 };
    // 2026-07-20 + 65 = 2026-09-23
    expect(ymd(calculateDueDate(inv, alias))).toBe("2026-09-23");
  });

  it("honors a custom grace_period_days in the fallback path", () => {
    const inv = { date: "2026-07-20" };
    const alias = { payment_terms_days: 30, grace_period_days: 10 };
    // 2026-07-20 + 40 = 2026-08-29
    expect(ymd(calculateDueDate(inv, alias))).toBe("2026-08-29");
  });

  it("returns null when neither due_date nor date is present", () => {
    expect(calculateDueDate({}, ALIAS_WITH_GRACE)).toBeNull();
    expect(calculateDueDate({ date: null, due_date: null }, null)).toBeNull();
  });
});

describe("calculateDueDate — badge / report agreement", () => {
  // The resident-page aging badge (InvoiceList.getAgingBadge) computes
  // differenceInDays(now, parseISO(due_date)). The Overdue Invoices report and
  // useFinanceAlerts compute differenceInDays(now, calculateDueDate(inv, alias)).
  // For an invoice with a stored due_date these must be the same number.
  it("badge and report produce identical day counts for days 1-5 past due", () => {
    const inv = { date: "2026-07-20", due_date: "2026-08-18" };
    for (let d = 1; d <= 5; d++) {
      const asOf = new Date(2026, 7, 18 + d);
      const badgeDays = differenceInDays(asOf, new Date(2026, 7, 18)); // parseISO(due_date)
      const reportDays = differenceInDays(asOf, calculateDueDate(inv, ALIAS_WITH_GRACE));
      expect(badgeDays).toBe(d);
      expect(reportDays).toBe(badgeDays);
    }
  });
});
