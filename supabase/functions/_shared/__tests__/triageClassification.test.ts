// TKT-01061 regression + classification rules, asserted without a deploy.
import { describe, it, expect } from "vitest";
import {
  CRM_MODULES, CLASSIFICATIONS, identifyModule, rankModules, normalizeTriage, touchesProtectedModule, shouldAskBeforeInvestigating,
} from "../triageClassification.ts";

const TKT_01061 = {
  category: "billing_invoicing",
  subject: "Right now we are only able to select the cash not deposited box for invoice payments not  for PNI fyi",
  description: "Right now we are only able to select the cash not deposited box for invoice payments not  for PNI fyi",
  page_context: { role: "executive_director", referrerPath: null },
};

describe("TKT-01061 regression (PNI cash-not-deposited)", () => {
  it("is Billing & Invoicing, never the Dashboard", () => {
    const { primary } = identifyModule(TKT_01061);
    expect(primary?.module.id).toBe("billing_invoicing");
    expect(rankModules(TKT_01061).find((m) => m.module.id === "dashboard")).toBeUndefined();
  });
  it("is a protected review, so it can never be auto-implemented", () => {
    expect(touchesProtectedModule(TKT_01061)).toBe(true);
    expect(CRM_MODULES.find((m) => m.id === "billing_invoicing")!.area).toBeNull();
  });
  it("starts the investigation at the PNI dialog and the cash-not-deposited helpers", () => {
    const files = identifyModule(TKT_01061).primary!.module.files;
    expect(files).toContain("src/components/billing/PniTransactionDialog.jsx");
    expect(files).toContain("src/lib/cashNotDeposited.js");
  });
  it("the model's guess of 'bug' on a vague report still carries the protected flag and the module we derived", () => {
    const t = normalizeTriage({ classification: "missing_feature", engineering_summary: "x" }, TKT_01061);
    expect(t.module_id).toBe("billing_invoicing");
    expect(t.protected_review).toBe(true);
    expect(t.resolution).toBe("code_change");
  });
});

describe("classification", () => {
  it("unknown model classification becomes needs_clarification with a question", () => {
    const t = normalizeTriage({ classification: "banana" }, TKT_01061);
    expect(t.classification).toBe("needs_clarification");
    expect(t.resolution).toBe("ask_reporter");
    expect(t.clarifying_questions.length).toBeGreaterThan(0);
  });
  it("every classification maps to a resolution; only bug/missing_feature lead to code", () => {
    for (const c of CLASSIFICATIONS) {
      const r = normalizeTriage({ classification: c, clarifying_questions: ["q"] }, TKT_01061).resolution;
      expect(r === "code_change").toBe(c === "bug" || c === "missing_feature");
    }
  });
  it("a dashboard ticket stays on the dashboard and is not protected", () => {
    const t = { category: "dashboard", subject: "The alert tile on the dashboard is blank", description: "", page_context: { referrerPath: "/dashboard" } };
    expect(identifyModule(t).primary?.module.id).toBe("dashboard");
    expect(touchesProtectedModule(t)).toBe(false);
  });
  it("a ticket with no recognisable vocabulary asks before spending money", () => {
    const t = { category: "other", subject: "it is broken", description: "please fix", page_context: null };
    const tri = normalizeTriage({ classification: "bug" }, t);
    expect(shouldAskBeforeInvestigating(t, tri)).toBe(true);
    expect(tri.clarifying_questions.length).toBeGreaterThan(0);
  });
  it("control characters in model text are stripped", () => {
    expect(normalizeTriage({ engineering_summary: "a\u0000b" }, TKT_01061).engineering_summary).toBe("ab");
  });
});

import { deterministicDiagnosis as __det } from "../triageClassification.ts";
describe("deterministicDiagnosis (no model)", () => {
  it("routes TKT-01061 wording to the protected billing module and asks nothing", () => {
    const r = __det({ category: "billing_invoicing", subject: "cash not deposited box missing for PNI", description: "Only invoice payments have it." });
    expect(r.engineering.module_id).toBe("billing_invoicing");
    expect(r.engineering.protected_review).toBe(true);
    expect(r.needsClarification).toBe(false);
    expect(r.diagnosis.model).toBe("none (deterministic)");
    expect(r.engineering.clarifying_questions).toEqual([]);
  });
  it("asks one question and makes no root-cause claim when no module is identifiable", () => {
    const r = __det({ subject: "it is broken", description: "" });
    expect(r.needsClarification).toBe(true);
    expect(r.engineering.clarifying_questions.length).toBe(1);
    expect(String(r.diagnosis.root_cause)).toMatch(/does not identify/);
  });
});

describe("TKT-01069 transportation module routing", () => {
  const original = {
    category: "other",
    subject: "Transporation drop down updates",
    description: "ADD MODIVCARE as an option for OTHER because they do transportation for lots of things, not just medical",
    page_context: { referrerPath: null },
  };
  const expanded = {
    ...original,
    description: 'Update the transportation scheduling form so Modivcare is available for appointments categorized as "Other," not just medical appointments. Currently, choosing "Other" automatically selects private transportation. Investigate the existing behavior and make the smallest safe change that supports Modivcare for nonmedical trips. Preserve existing medical transportation and private-driver workflows. Add regression tests. Do not modify resident records, billing, database schemas, or protected files.',
  };
  it("classifies the original help ticket as transportation without inferring billing", () => {
    const id = identifyModule(original);
    expect(id.primary?.module.id).toBe("transportation");
    expect(id.primary?.module.files).toContain("src/components/residents/TransportationTab.jsx");
    expect(touchesProtectedModule(original)).toBe(false);
  });
  it("does not let a negative instruction about billing hijack the transportation request", () => {
    const id = identifyModule(expanded);
    expect(id.primary?.module.id).toBe("transportation");
    expect(touchesProtectedModule(expanded)).toBe(false);
  });
  it("still protects actual billing tickets with an explicit billing category", () => {
    expect(touchesProtectedModule({
      category: "billing_invoicing",
      subject: "Invoice transportation charge incorrect",
      description: "Correct the billing amount for the ride",
    })).toBe(true);
  });
});

describe("financial report routing", () => {
  it("treats a report filter as routine while still flagging changes to the automatic invoice schedule", () => {
    const ticket = { category: "billing_invoicing", subject: "Financial Reports search filter", description: "Filter the displayed insurance results." };
    expect(__det(ticket).engineering.protected_review).toBe(false);
    expect(__det({ ...ticket, description: "Change the recurring invoice schedule." }).engineering.protected_review).toBe(true);
  });
});
