import { describe, it, expect } from "vitest";
import { durationNeedsConfirm, weekSheets, greyedDates, marOrdered, splitFrequency, isPrn, marBlock, lic622Rows, cleanFacilityName, printWarnings, daysInMonth } from "@/lib/marPrintRules";

// Invented data only.
describe("weekSheets", () => {
  it("covers a 31-day month in five seven-day sheets starting on the 1st, shading days past the month end", () => {
    const s = weekSheets(2027, 1);
    expect(s).toHaveLength(5);
    expect(s[0].dates[0]).toMatchObject({ iso: "2027-01-01", label: "Fri", short: "Jan 1", outside: false });
    expect(s[4].dates.map((d) => d.outside)).toEqual([false, false, false, true, true, true, true]);
  });
  it("a 28-day month is exactly four sheets", () => {
    expect(weekSheets(2027, 2)).toHaveLength(4);
    expect(daysInMonth(2027, 2)).toBe(28);
  });
  it("after a change only the remaining sheets print and earlier days are shaded", () => {
    const s = weekSheets(2027, 1, { fromIso: "2027-01-10" });
    expect(s).toHaveLength(4);
    expect(s[0].dates[0].iso).toBe("2027-01-08");
    expect(s[0].dates.filter((d) => d.outside).map((d) => d.iso)).toEqual(["2027-01-08", "2027-01-09"]);
  });
});

describe("greyedDates", () => {
  const dates = weekSheets(2027, 1)[0].dates;
  it("shades weekdays a medication is not scheduled for and days before its start date", () => {
    const g = greyedDates({ days_of_week: [1, 3, 5], start_date: "2027-01-04" }, dates);
    expect([...g].sort()).toEqual(["2027-01-01", "2027-01-02", "2027-01-03", "2027-01-05", "2027-01-07"]);
  });
  it("an end date shades the days after it", () => {
    expect(greyedDates({ end_date: "2027-01-03" }, dates).has("2027-01-04")).toBe(true);
  });
  it("a PRN medication is not limited to weekdays", () => {
    expect(greyedDates({ prn: true, days_of_week: [1] }, dates).size).toBe(0);
  });
});

describe("marOrdered", () => {
  const meds = [
    { medication_name: "Zeta", status: "active", created_at: "1" },
    { medication_name: "Beta PRN", status: "active", prn: true, created_at: "2" },
    { medication_name: "Alpha", status: "active", created_at: "3" },
    { medication_name: "Gone", status: "discontinued" },
    { medication_name: "Strips", status: "active", is_supply: true },
  ];
  it("scheduled A to Z, PRN at the end, no stopped medications or supplies", () => {
    expect(marOrdered(meds).map((m) => m.medication_name)).toEqual(["Alpha", "Zeta", "Beta PRN"]);
  });
  it("list order keeps the order entered", () => {
    expect(marOrdered(meds, "list").map((m) => m.medication_name)).toEqual(["Zeta", "Alpha", "Beta PRN"]);
  });
});

describe("blocks and rows", () => {
  it("splits times typed in brackets and treats (PRN) as PRN", () => {
    expect(splitFrequency("Twice daily (8AM, 5PM)")).toEqual({ text: "Twice daily", times: ["8AM", "5PM"], prnMarker: false });
    expect(isPrn({ frequency: "As needed (PRN)" })).toBe(true);
  });
  it("a flagged medication carries the call note and is marked flagged", () => {
    const b = marBlock({ medication_name: "X", frequency: "Daily (8AM)", needs_clarification: true, clarification_note: "dose differs" });
    expect(b.flagged).toBe(true);
    expect(b.instruction).toContain("CALL PRESCRIBER / PHARMACY BEFORE GIVING: dose differs");
  });
  it("LIC 622 rows take the resident's pharmacy when the medication has none, and never print a company name", () => {
    const [r] = lic622Rows([{ medication_name: "X", dosage: "5 mg", quantity: "30", frequency: "Daily", refills: 0 }], { residentPharmacy: "Sample Pharmacy" });
    expect(r).toMatchObject({ strength: "5 mg / 30", refills: "0", pharmacy: "Sample Pharmacy" });
    expect(cleanFacilityName("#23 Sample Home")).toBe("Sample Home");
  });
  it("warns, in words, when the Admission Date is blank", () => {
    expect(printWarnings({ meds: [], admission: { date: null, reason: "no_active_assignment" } })[0]).toContain("blank because the resident has no active placement");
  });
});

describe("duration written only as text (invented data)", () => {
  const med = { medication_name: "X", frequency: "Mon, Wed, Fri (9AM)", status: "active", start_date: "2027-01-06", days_of_week: [1, 3, 5], duration_note: "21 days, refill by primary doctor" };
  const dates = weekSheets(2027, 1).flatMap((w) => w.dates);
  it("never shades days from free text: a supply that continues stays open", () => {
    const g = greyedDates(med, dates);
    expect(g.has("2027-01-27")).toBe(false);
    expect(g.has("2027-01-29")).toBe(false);
    expect(g.has("2027-01-04")).toBe(true); // before the start date
  });
  it("prints a visible confirm note and reports it for the Needs a person box", () => {
    expect(durationNeedsConfirm(med)).toBe("21 days noted, no end date: confirm with prescriber or pharmacy");
    expect(marBlock(med).instruction).toContain("21 days noted, no end date: confirm with prescriber or pharmacy");
  });
  it("only a real end date shades, and then no confirm note", () => {
    const withEnd = { ...med, end_date: "2027-01-26" };
    expect(greyedDates(withEnd, dates).has("2027-01-27")).toBe(true);
    expect(durationNeedsConfirm(withEnd)).toBeNull();
    expect(marBlock(withEnd).instruction).not.toContain("noted, no end date");
  });
  it("other wording gives no note", () => {
    expect(durationNeedsConfirm({ ...med, duration_note: "until better" })).toBeNull();
  });
});
