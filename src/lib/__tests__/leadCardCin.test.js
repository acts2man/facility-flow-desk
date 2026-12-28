import { describe, it, expect } from "vitest";
import fs from "fs";

// Owner, 2026-12-28: the Medi-Cal CIN (the XDJ number) the pre-assessment saves on the lead
// shows on the lead card, so staff don't open the pre-assessment to read it.
describe("lead card shows the pre-assessment's CIN", () => {
  const src = fs.readFileSync("src/pages/LeadDetail.jsx", "utf8");
  it("renders lead.medi_cal_cin and lead.insurance_id in Personal Information", () => {
    expect(src).toMatch(/label="Medi-Cal CIN \(XDJ #\)" value=\{lead\.medi_cal_cin\}/);
    expect(src).toMatch(/label="Insurance ID" value=\{lead\.insurance_id\}/);
  });
  it("the pre-assessment still writes those lead columns", () => {
    const pre = fs.readFileSync("src/components/assessment/PreScreen.jsx", "utf8");
    expect(pre).toMatch(/medi_cal_cin: orNull\(identity\.medi_cal_cin\)/);
    expect(pre).toMatch(/insurance_id: orNull\(identity\.insurance_id\)/);
  });
});
