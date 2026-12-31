// @vitest-environment node
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import { buildMarPdf, buildLic622Pdf } from "@/lib/marPdf";

// Invented data only. Writes sample PDFs when MAR_SAMPLE_DIR is set; otherwise only checks they build.
const meds = [
  { id: "1", medication_name: "Examplestatin", dosage: "20 mg tablet", frequency: "Once daily (8AM)", route: "oral", status: "active", start_date: "2026-11-01", created_at: "1", prescribing_physician: "Dr. Sample", prescription_number: "RX-0001", refills: 3, pharmacy: "Sample Pharmacy", date_filled: "2026-12-20", expiration_date: "2027-12-20", quantity: "30", administration_times: [], prn: false },
  { id: "2", medication_name: "Testolol", dosage: "half tablet (6.25 mg)", frequency: "Twice daily (8AM, 5PM)", route: "oral", status: "active", start_date: "2026-11-01", created_at: "2", days_of_week: null, needs_clarification: true, clarification_note: "tablet count differs between lines" },
  { id: "3", medication_name: "Samplemet", dosage: "500 mg", frequency: "Mon, Wed, Fri (9AM)", status: "active", start_date: "2027-01-06", days_of_week: [1, 3, 5], duration_note: "21 days, refill by primary doctor", created_at: "3" },
  { id: "4", medication_name: "Insulin example", dosage: "per scale", frequency: "Before meals (7AM, 12PM, 5PM)", status: "active", sliding_scale_meals: "150-200: 2 units; 201-250: 4 units", sliding_scale_bedtime: "200-250: 2 units", created_at: "4" },
  { id: "5", medication_name: "Painrelief PRN", dosage: "325 mg", frequency: "Every 6 hours as needed (PRN)", status: "active", prn: true, prn_indication: "headache", created_at: "5" },
  { id: "6", medication_name: "Teststrips", dosage: "", frequency: "", status: "active", is_supply: true },
];

describe("MAR print rendering (invented data)", () => {
  it("builds a seven-day MAR for a 31-day month (5 sheets, front + back)", () => {
    const doc = buildMarPdf({ residentName: "Sample Resident", allergies: "None known", month: 1, year: 2027, meds });
    expect(doc.getNumberOfPages()).toBeGreaterThanOrEqual(10);
    if (process.env.MAR_SAMPLE_DIR) fs.writeFileSync(`${process.env.MAR_SAMPLE_DIR}/mar.pdf`, Buffer.from(doc.output("arraybuffer")));
  });
  it("prints only the remaining sheets after a change", () => {
    const all = buildMarPdf({ residentName: "S", month: 1, year: 2027, meds }).getNumberOfPages();
    const part = buildMarPdf({ residentName: "S", month: 1, year: 2027, meds, fromIso: "2027-01-20" }).getNumberOfPages();
    expect(part).toBeLessThan(all);
  });
  it("builds the LIC 622", () => {
    const doc = buildLic622Pdf({ facilityName: "Sample Home", facilityNumber: "000000000", administrator: "A. Sample", residentName: "Resident, Sample", admissionDate: "", physician: "Dr. Sample", meds, residentPharmacy: "Sample Pharmacy" });
    expect(doc.getNumberOfPages()).toBeGreaterThanOrEqual(4);
    if (process.env.MAR_SAMPLE_DIR) fs.writeFileSync(`${process.env.MAR_SAMPLE_DIR}/lic622.pdf`, Buffer.from(doc.output("arraybuffer")));
  });
});
