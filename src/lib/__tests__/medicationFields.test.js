import { describe, it, expect } from "vitest";
import { MED_EXTRA_DEFAULTS, medFieldsFromRow, medFieldsErrors, buildMedFieldsPayload, omitMedExtras, formatDays } from "@/lib/medicationFields";

// Invented data only.
describe("medication form fields", () => {
  it("a row with none of the new values loads as the empty defaults", () => {
    expect(medFieldsFromRow({ medication_name: "X" })).toMatchObject({ prn: false, is_supply: false, needs_clarification: false });
  });
  it("every-day is saved as NULL and one weekday set as the list", () => {
    expect(buildMedFieldsPayload({ ...MED_EXTRA_DEFAULTS, days_of_week: [1, 2, 3, 4, 5, 6, 7] }, { days_of_week: [1, 3] }).days_of_week).toBeNull();
    expect(buildMedFieldsPayload({ ...MED_EXTRA_DEFAULTS, days_of_week: [1, 3, 5] }).days_of_week).toEqual([1, 3, 5]);
    expect(formatDays([1, 3, 5])).toBe("Mon, Wed, Fri");
  });
  it("un-flagging a medication clears the call note", () => {
    const p = buildMedFieldsPayload({ ...MED_EXTRA_DEFAULTS, needs_clarification: false, clarification_note: "old" }, { needs_clarification: true, clarification_note: "old" });
    expect(p.clarification_note).toBeNull();
    expect(p.needs_clarification).toBe(false);
  });
  it("a deploy-order guard: untouched new fields are not sent for a row that never held them", () => {
    expect(Object.keys(buildMedFieldsPayload({ ...MED_EXTRA_DEFAULTS }, { id: "1" }))).toEqual([]);
  });
  it("the old save path can drop every new key", () => {
    const out = omitMedExtras({ medication_name: "X", refills: 2, prn: true, dosage: "5 mg" });
    expect(out).toEqual({ medication_name: "X", dosage: "5 mg" });
  });
  it("refuses a negative refill count", () => {
    expect(Object.keys(medFieldsErrors({ ...MED_EXTRA_DEFAULTS, refills: "-1" })).length).toBeGreaterThan(0);
  });
});
