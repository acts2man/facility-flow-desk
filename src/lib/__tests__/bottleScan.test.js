import { describe, it, expect } from "vitest";
import { bottleAsMed, bottleCheck, buildScanPatch, matchCandidates, newMedChecks, newMedFromBottle, proposedSupply, rxConflict, scanFailureText, SCAN_SAVE_KEYS } from "@/lib/bottleScan";
import { parseBottleRead, validResidentId } from "../../../supabase/functions/_shared/bottleLabelRead";

const read = {
  isLabel: true, drugName: "Metformin 500 mg", strength: "500 mg", directions: "Take 1 tablet by mouth twice daily", quantity: 60, refills: 2,
  rxNumber: "1234567", pharmacy: "Example Pharmacy", prescriber: null, dateFilled: "2027-01-02", discardAfter: "2028-01-02", daysSupply: 30,
  legible: true, confidence: "high",
};
const meds = [
  { id: "a", medication_name: "Metformin", dosage: "500 mg", frequency: "twice daily (8AM, 5PM)", status: "active" },
  { id: "b", medication_name: "Lisinopril", dosage: "10 mg", frequency: "daily", status: "active" },
  { id: "c", medication_name: "Metformin", dosage: "500 mg", frequency: "twice daily", status: "discontinued" },
  { id: "d", medication_name: "Metformin", dosage: "500 mg", frequency: "twice daily", status: "active", is_supply: true },
];

describe("bottle scan rules", () => {
  it("matches only active, non-supply lines by drug name", () => {
    expect(matchCandidates(read, meds).map((m) => m.id)).toEqual(["a"]);
    expect(matchCandidates({ drugName: null }, meds)).toEqual([]);
  });
  it("reads the label as a comparable medication and flags a different order", () => {
    expect(bottleAsMed(read).frequency).toMatch(/twice daily/);
    expect(bottleCheck(read, meds[0]).differences).toEqual([]);
    const once = { ...read, directions: "Take 1 tablet by mouth once daily" };
    expect(bottleCheck(once, meds[0]).differences.map((d) => d.field)).toContain("frequency");
    const two250 = { ...read, strength: "250 mg", directions: "Take 2 tablets by mouth twice daily" };
    expect(bottleCheck(two250, meds[0]).same).toBe(false);
  });
  it("offers only printed supply values and flags an Rx number that differs", () => {
    const o = proposedSupply({ ...read, refills: 0, daysSupply: null, pharmacy: null }, meds[0]);
    expect(o.map((x) => x.key)).toEqual(["prescription_number", "refills", "quantity", "date_filled", "expiration_date"]);
    expect(rxConflict(read, { prescription_number: "999" })).toBe(true);
    expect(rxConflict(read, { prescription_number: "1234567" })).toBe(false);
  });
  it("saves only ticked supply values and never the order", () => {
    const offers = proposedSupply(read, meds[0]);
    const patch = buildScanPatch([...offers, { key: "dosage", value: "9 mg" }, { key: "frequency", value: "x" }], { prescription_number: true, refills: true, dosage: true, frequency: true }, "2027-01-03");
    expect(patch).toEqual({ prescription_number: "1234567", refills: 2, bottle_start_date: "2027-01-03" });
    expect(Object.keys(patch).every((k) => SCAN_SAVE_KEYS.includes(k))).toBe(true);
    expect(buildScanPatch(offers, {}, "")).toEqual({});
    expect(buildScanPatch(offers, {}, "not a date")).toEqual({});
  });
  it("fills a new medication as printed and blanks what was not read", () => {
    expect(newMedFromBottle(read)).toMatchObject({ medication_name: "Metformin 500 mg", dosage: "500 mg", frequency: "Take 1 tablet by mouth twice daily", route: "", start_date: "", refills: "2", prescribing_physician: "" });
    expect(Object.values(newMedFromBottle(null)).every((v) => v === "")).toBe(true);
  });
  it("flags what a person must settle before adding it", () => {
    const form = newMedFromBottle(read);
    expect(newMedChecks(read, form, [meds[1]])).toEqual([]);
    expect(newMedChecks(read, form, meds).join(" ")).toMatch(/already on this MAR/);
    expect(newMedChecks(read, { ...form, dosage: "250 mg" }, []).join(" ")).toMatch(/no longer matches the label.*strength/);
    expect(newMedChecks({ ...read, directions: null }, form, []).join(" ")).toMatch(/left blank: directions/);
  });
  it("gives plain failure sentences", () => {
    expect(scanFailureText("rate_limited")).toMatch(/Too many/);
    expect(scanFailureText("zzz")).toMatch(/could not be read/);
  });
});

describe("parseBottleRead (the edge function's parser)", () => {
  const good = JSON.stringify({ is_bottle_label: true, drug_name: " Metformin ", strength: "500 mg", directions: "Take 1 tablet twice daily", quantity: 60,
    refills_remaining: 0, rx_number: "AB-1234", pharmacy: "X", prescriber: null, date_filled: "2027-01-02", discard_after: "2027-02-30", days_supply: 0,
    legible: true, confidence: "high" });
  it("cleans values and turns bad ones into null, never a guess", () => {
    const r = parseBottleRead("```json\n" + good + "\n```");
    expect(r.drugName).toBe("Metformin");
    expect(r.refills).toBe(0);
    expect(r.discardAfter).toBeNull(); // Feb 30 is not a date
    expect(r.daysSupply).toBeNull(); // 0 is not a supply
    expect(r.dateFilled).toBe("2027-01-02");
  });
  it("rejects a phone-number-looking Rx and non-labels and junk", () => {
    expect(parseBottleRead(JSON.stringify({ is_bottle_label: true, rx_number: "(916) 555 1212" })).rxNumber).toBeNull();
    expect(parseBottleRead(JSON.stringify({ is_bottle_label: false, drug_name: "x" })).isLabel).toBe(false);
    expect(parseBottleRead("nope")).toBeNull();
  });
  it("never keeps a value the reader was unsure of", () => {
    const raw = JSON.parse(good);
    const r = parseBottleRead(JSON.stringify({ ...raw, unclear: ["strength", "bogus"], legible: false, confidence: "low" }));
    expect(r).toMatchObject({ drugName: "Metformin", strength: null, directions: "Take 1 tablet twice daily", unclear: ["strength"] });
    // Unsure, but it does not say of what: the whole order is blank rather than a guess.
    for (const c of [{ legible: false }, { confidence: "medium" }, { confidence: "low" }]) {
      expect(parseBottleRead(JSON.stringify({ ...raw, ...c }))).toMatchObject({ drugName: null, strength: null, directions: null });
    }
    expect(r && parseBottleRead(good).unclear).toEqual([]);
  });
  it("accepts only a uuid resident id", () => {
    expect(validResidentId("11111111-1111-1111-1111-111111111111")).toBe(true);
    expect(validResidentId("1; drop")).toBe(false);
  });
});
