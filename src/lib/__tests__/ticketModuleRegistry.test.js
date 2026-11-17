// The module registry's `protectedReview` flag must agree with the harness's own path policy, and its files must exist.
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import { CRM_MODULES } from "../../../supabase/functions/_shared/triageClassification.ts";
import { protectedReason } from "../../../infra/agent/lib/policy.mjs";
import { AREA_SCOPES } from "../../../scripts/agent/lib/crmTask.mjs";

const concrete = (f) => !f.includes("*") && !f.includes(" ");
describe("CRM module registry", () => {
  it("every listed file/dir exists", () => {
    for (const m of CRM_MODULES) for (const f of m.files.filter(concrete)) expect(fs.existsSync(f), `${m.id}: ${f}`).toBe(true);
  });
  it("a module with any protected file is flagged protectedReview, and has no AI Developer area", () => {
    for (const m of CRM_MODULES) {
      const anyProtected = m.files.filter(concrete).some((f) => protectedReason(f));
      if (anyProtected) expect(m.protectedReview, m.id).toBe(true);
      if (m.protectedReview) expect(m.area, m.id).toBeNull();
    }
  });
  it("every module area is a real AI Developer area", () => {
    for (const m of CRM_MODULES) if (m.area) expect(Object.keys(AREA_SCOPES)).toContain(m.area);
  });
  it("billing module's PNI files are protected by the harness", () => {
    expect(protectedReason("src/components/billing/PniTransactionDialog.jsx")).not.toBeNull();
  });
});
