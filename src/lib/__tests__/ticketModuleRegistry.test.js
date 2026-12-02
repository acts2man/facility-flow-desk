// The module registry's `protectedReview` flag must agree with the harness's own path policy, and its files must exist.
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import { CRM_MODULES } from "../../../supabase/functions/_shared/triageClassification.ts";
import { evaluatePatch, protectedReason } from "../../../infra/agent/lib/policy.mjs";
import { AREA_SCOPES } from "../../../scripts/agent/lib/crmTask.mjs";

const concrete = (f) => !f.includes("*") && !f.includes(" ");
const transportationReadOnlyHint = "src/lib/transportRides.js";
describe("CRM module registry", () => {
  it("every listed file/dir exists", () => {
    for (const m of CRM_MODULES) for (const f of m.files.filter(concrete)) expect(fs.existsSync(f), `${m.id}: ${f}`).toBe(true);
  });
  it("a module with a protected file outside the transportation investigation hint requires review", () => {
    for (const m of CRM_MODULES) {
      const anyProtected = m.files.filter(concrete).some((f) => {
        if (m.id === "transportation" && f === transportationReadOnlyHint) return false;
        return protectedReason(f) !== null;
      });
      if (anyProtected) expect(m.protectedReview, m.id).toBe(true);
      if (m.protectedReview) expect(m.area, m.id).toBeNull();
    }
  });
  it("keeps the shared ride helper in the module, and editable under the ordinary rules", () => {
    const module = CRM_MODULES.find((entry) => entry.id === "transportation");
    expect(module.files).toContain(transportationReadOnlyHint);
    expect(module.protectedReview).toBe(false);
    // Owner decision 2026-12-01: only resident billing stops an assignment.
    // Ride pricing feeds transport PAYOUTS, not a resident's invoice, so this
    // helper is no longer protected.
    expect(protectedReason(transportationReadOnlyHint)).toBeNull();
    const result = evaluatePatch({
      files: [{ filename: transportationReadOnlyHint, status: "modified" }],
      task: { allowed_paths: [transportationReadOnlyHint] },
    });
    // Still not ok - but now because a patch must carry a new test, which is
    // the ordinary rule for any file, not because the path is protected.
    expect(result.ok).toBe(false);
    expect(result.violations.map((v) => v.rule)).toContain("no-new-test");
    expect(result.violations.map((v) => v.rule)).not.toContain("hard-deny");
  });
  it("every module area is a real AI Developer area", () => {
    for (const m of CRM_MODULES) if (m.area) expect(Object.keys(AREA_SCOPES)).toContain(m.area);
  });
  it("billing module's PNI files are protected by the harness", () => {
    expect(protectedReason("src/components/billing/PniTransactionDialog.jsx")).not.toBeNull();
  });
});
