import { describe, it, expect } from "vitest";
import {
  arrangementSentence,
  agreedWithLine,
  buildArrangementRow,
  carryingPriorPeriodLine,
  describePeriodStatus,
  emptyArrangementForm,
  monthsToClearSentence,
  ordinalDay,
  planKindLabel,
  validateArrangementForm,
} from "@/lib/paymentArrangements";

describe("arrangementSentence", () => {
  it("says what Grace agreed", () => {
    expect(
      arrangementSentence({
        kind: "pay_down",
        expected_amount: 25,
        expected_day: 25,
        frequency: "monthly",
      })
    ).toBe("Paying down an old balance at $25.00 a month, expected around the 25th.");
  });

  it("never prints $0.00 for 'whatever they can'", () => {
    const s = arrangementSentence({
      kind: "pay_down",
      expected_amount: null,
      expected_day: 25,
      frequency: "monthly",
    });
    expect(s).toMatch(/whatever they can manage each month/);
    expect(s).not.toMatch(/\$0\.00/);
  });

  it("says what Raymundo agreed", () => {
    expect(
      arrangementSentence({
        kind: "split_payment",
        installments_per_period: 2,
        expect_full_by_day: 31,
        frequency: "monthly",
      })
    ).toBe("Pays each month's invoice in 2 instalments, cleared in full by the 31st.");
  });

  it("says what Linda agreed, without implying a different amount", () => {
    const s = arrangementSentence({ kind: "agreed_date", expected_day: 20, frequency: "monthly" });
    expect(s).toBe("Pays the full amount, but around the 20th rather than the due date.");
  });

  it("carries the frequency into the sentence", () => {
    expect(
      arrangementSentence({ kind: "pay_down", expected_amount: 40, expected_day: 5, frequency: "weekly" })
    ).toMatch(/\$40\.00 a week/);
    expect(
      arrangementSentence({ kind: "pay_down", expected_amount: 40, expected_day: 5, frequency: "twice_monthly" })
    ).toMatch(/\$40\.00 twice a month/);
  });
});

describe("agreedWithLine", () => {
  it("reports both, either, or nothing — never invents a name", () => {
    expect(agreedWithLine({ agreed_with: "Payee service", agreed_on: "2026-08-01" }))
      .toBe("Agreed with Payee service on Aug 1");
    expect(agreedWithLine({ agreed_with: "Resident's son" })).toBe("Agreed with Resident's son");
    expect(agreedWithLine({ agreed_on: "2026-08-01" })).toBe("Agreed Aug 1");
    expect(agreedWithLine({})).toBeNull();
  });
});

describe("describePeriodStatus", () => {
  const base = {
    ok: true,
    kind: "pay_down",
    expected_by: "2026-09-25",
    expected_amount: 25,
    received_this_period: 0,
    balance: 1198.67,
    met: false,
    overdue_in_period: false,
    carrying_prior_period: true,
  };

  it("reads a kept instalment as kept, with the figures", () => {
    const d = describePeriodStatus({ ...base, met: true, received_this_period: 25 });
    expect(d.tone).toBe("met");
    expect(d.detail).toBe("$25.00 received of $25.00 expected.");
  });

  it("reads 'not yet, not late' as waiting rather than missed", () => {
    const d = describePeriodStatus(base);
    expect(d.tone).toBe("waiting");
    expect(d.headline).toBe("Expected by Sep 25");
  });

  it("reads past the expected day with nothing received as missed", () => {
    const d = describePeriodStatus({ ...base, overdue_in_period: true });
    expect(d.tone).toBe("missed");
    expect(d.headline).toMatch(/^Missed/);
    expect(d.detail).toBe("Nothing received yet this period.");
  });

  it("tests the BALANCE, not an amount, for the balance-clearing kinds", () => {
    const d = describePeriodStatus({
      ok: true,
      kind: "split_payment",
      met: true,
      overdue_in_period: false,
      expected_amount: null,
      received_this_period: 383.29,
      balance: 0,
      expected_by: "2026-09-30",
    });
    expect(d.detail).toBe("Nothing outstanding for this period.");
  });

  it("returns nothing for a failed or missing status", () => {
    expect(describePeriodStatus(null)).toBeNull();
    expect(describePeriodStatus({ ok: false, error: "plan not found" })).toBeNull();
  });
});

describe("carryingPriorPeriodLine", () => {
  it("reports Linda's carried balance without claiming it puts her back in the queue", () => {
    const line = carryingPriorPeriodLine({
      kind: "agreed_date",
      carrying_prior_period: true,
      balance: 15200,
    });
    expect(line.text).toContain("$15,200.00");
    expect(line.forcesQueue).toBe(false);
    expect(line.note).toMatch(/does not put the case back on the queue/);
  });

  it("says a split payment carrying an old month IS back on the queue", () => {
    const line = carryingPriorPeriodLine({
      kind: "split_payment",
      carrying_prior_period: true,
      balance: 767.29,
    });
    expect(line.forcesQueue).toBe(true);
  });

  it("is absent when nothing is carried", () => {
    expect(carryingPriorPeriodLine({ kind: "pay_down", carrying_prior_period: false })).toBeNull();
    expect(carryingPriorPeriodLine(null)).toBeNull();
  });
});

describe("monthsToClearSentence", () => {
  it("states Grace's 48 months plainly", () => {
    expect(monthsToClearSentence(48)).toBe("48 months to clear at this rate");
  });
  it("is silent where the RPC gave no figure", () => {
    expect(monthsToClearSentence(null)).toBeNull();
    expect(monthsToClearSentence(0)).toBeNull();
  });
});

describe("validateArrangementForm", () => {
  const form = (over) => ({ ...emptyArrangementForm("pay_down", "2026-09-01"), ...over });

  it("requires an amount or an explicit 'whatever they can'", () => {
    expect(validateArrangementForm(form({ expectedDay: "25" }))).toHaveProperty("expectedAmount");
    expect(
      validateArrangementForm(form({ amountMode: "whatever", expectedDay: "25" }))
    ).toEqual({});
    expect(
      validateArrangementForm(form({ expectedAmount: "25", expectedDay: "25" }))
    ).toEqual({});
  });

  it("rejects a day outside 1–31", () => {
    expect(validateArrangementForm(form({ expectedAmount: "25", expectedDay: "0" })))
      .toHaveProperty("expectedDay");
    expect(validateArrangementForm(form({ expectedAmount: "25", expectedDay: "32" })))
      .toHaveProperty("expectedDay");
  });

  it("asks a split payment only for its instalments and clear-by day", () => {
    const split = { ...emptyArrangementForm("split_payment", "2026-01-01"), expectFullByDay: "31" };
    expect(validateArrangementForm(split)).toEqual({});
  });

  it("insists an agreed date is written down — who, and in whose words", () => {
    const agreed = { ...emptyArrangementForm("agreed_date", "2026-09-01"), expectedDay: "20" };
    const errors = validateArrangementForm(agreed);
    expect(errors).toHaveProperty("agreedWith");
    expect(errors).toHaveProperty("termsNote");
    expect(
      validateArrangementForm({ ...agreed, agreedWith: "Resident's son", termsNote: "Pays around the 20th." })
    ).toEqual({});
  });

  it("refuses a form with no kind", () => {
    expect(validateArrangementForm({ kind: "" })).toHaveProperty("kind");
  });
});

describe("buildArrangementRow", () => {
  it("writes only the pay-down fields, nulling the rest", () => {
    const row = buildArrangementRow(
      {
        ...emptyArrangementForm("pay_down", "2026-08-01"),
        expectedAmount: "25",
        expectedDay: "25",
        agreedWith: "Payee service",
        agreedOn: "2026-08-01",
        termsNote: "$25 per month against invoice 1138084-GN.",
      },
      { caseId: "case-1", residentId: "res-1", createdBy: "troy@example.com" }
    );
    expect(row).toMatchObject({
      kind: "pay_down",
      expected_amount: 25,
      expected_day: 25,
      expect_full_by_day: null,
      installments_per_period: null,
      frequency: "monthly",
      starts_on: "2026-08-01",
      status: "active",
      collection_case_id: "case-1",
      resident_id: "res-1",
      created_by: "troy@example.com",
    });
  });

  it("writes NULL for 'whatever they can', never zero", () => {
    const row = buildArrangementRow(
      { ...emptyArrangementForm("pay_down", "2026-08-01"), amountMode: "whatever", expectedDay: "25" },
      { caseId: "c", residentId: "r" }
    );
    expect(row.expected_amount).toBeNull();
  });

  it("never names an amount on a split payment — the test is the balance", () => {
    const row = buildArrangementRow(
      {
        ...emptyArrangementForm("split_payment", "2026-01-01"),
        expectedAmount: "384",
        expectFullByDay: "31",
        installmentsPerPeriod: "2",
      },
      { caseId: "c", residentId: "r" }
    );
    expect(row.expected_amount).toBeNull();
    expect(row.expected_day).toBeNull();
    expect(row.expect_full_by_day).toBe(31);
    expect(row.installments_per_period).toBe(2);
  });

  it("never names an amount on an agreed date either", () => {
    const row = buildArrangementRow(
      {
        ...emptyArrangementForm("agreed_date", "2026-09-01"),
        expectedAmount: "1200",
        expectedDay: "20",
        agreedWith: "Resident's son",
        termsNote: "Pays around the 20th.",
      },
      { caseId: "c", residentId: "r" }
    );
    expect(row.expected_amount).toBeNull();
    expect(row.expected_day).toBe(20);
    expect(row.terms_note).toBe("Pays around the 20th.");
  });

  it("rounds an instalment to cents", () => {
    const row = buildArrangementRow(
      { ...emptyArrangementForm("pay_down", "2026-08-01"), expectedAmount: "25.005", expectedDay: "1" },
      { caseId: "c", residentId: "r" }
    );
    expect(row.expected_amount).toBe(25.01);
  });
});

describe("labels", () => {
  it("never renders a kind as a blank", () => {
    expect(planKindLabel("pay_down")).toBe("Paying down a balance");
    expect(planKindLabel("something_new")).toBe("something_new");
  });

  it("formats ordinals", () => {
    expect(ordinalDay(4)).toBe("4th");
    expect(ordinalDay(22)).toBe("22nd");
    expect(ordinalDay(99)).toBeNull();
  });
});
