import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { canAccess } from "@/lib/permissions";

// Lead names must show in the search bar for anyone who can open the pipeline.
describe("global search finds leads", () => {
  it("placement-side roles can open the pipeline; caregivers cannot", () => {
    for (const r of ["placement_agent", "resident_services_coordinator", "executive_director", "office_manager"]) {
      expect(canAccess(r, "user", "/pipeline", [], []), r).toBe(true);
    }
    expect(canAccess("caregiver", "user", "/pipeline", [], [])).toBe(false);
  });
  it("the hook gates leads by /pipeline, skips converted leads and links to the lead card", () => {
    const src = readFileSync("src/hooks/useGlobalSearch.js", "utf8");
    expect(src).toMatch(/wantLeads = canSearchEntity\("\/pipeline"\)/);
    expect(src).toMatch(/enabled: searchEnabled && wantLeads/);
    expect(src).toMatch(/!l\.converted_resident_id/);
    expect(src).toMatch(/path: `\/leads\/\$\{l\.id\}`/);
  });
});
