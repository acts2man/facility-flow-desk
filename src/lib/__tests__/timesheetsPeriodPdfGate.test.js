// /timesheets: the pay-period PDF (it prints rates and totals) is offered only
// to canViewPayRates; daily PDFs stay for everyone on the page. The edge
// function refuses 'period' outside can_run_payout() on its own
// (supabase/functions/_shared/__tests__/timesheetPdfAccess.test.ts); this
// keeps the buttons from showing a door that answers 403.
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { canViewPayRates } from "@/lib/permissions";

const src = fs.readFileSync(path.join(process.cwd(), "src/pages/Timesheets.jsx"), "utf8");

describe("canViewPayRates seats", () => {
  it("payroll tier only", () => {
    for (const r of ["app_manager", "executive_director", "office_manager"]) expect(canViewPayRates(r)).toBe(true);
    for (const r of ["compliance_manager", "home_director", "home_admin", "accounting_manager", "resident_services_coordinator", "caregiver", null, undefined])
      expect(canViewPayRates(r)).toBe(false);
  });
});

describe("Timesheets.jsx period PDF gate", () => {
  it("derives the gate from canViewPayRates(functionalRole)", () => {
    expect(src).toMatch(/import \{[^}]*\bcanViewPayRates\b[^}]*\} from '@\/lib\/permissions'/);
    expect(src).toContain("const canPeriodPdf = canViewPayRates(functionalRole);");
  });

  it("hides the bulk 'Download PDFs' button and never mounts the modal without it", () => {
    expect(src).toMatch(/\{canPeriodPdf && \(\s*<Button[^>]*onClick=\{\(\) => setShowBulk\(true\)\}/);
    expect(src).toContain("{showBulk && canPeriodPdf && <BulkDownloadModal");
    // Exactly one place mounts the modal and one opens it.
    expect(src.match(/<BulkDownloadModal/g)).toHaveLength(1);
    expect(src.match(/setShowBulk\(true\)/g)).toHaveLength(1);
  });

  it("per-row period button renders only when a handler is passed, and it is passed only to the gate", () => {
    expect(src).toContain("onDownloadPeriod={canPeriodPdf ? downloadPeriod : null}");
    expect(src).toContain("{onDownloadPeriod && r.staffId && r.llcId && (() => {");
    // Every place handing the period handler down goes through the gate.
    const passes = src.match(/onDownloadPeriod=\{[^}]*\}/g) || [];
    expect(passes.length).toBeGreaterThan(0);
    for (const p of passes) expect(p).toContain("canPeriodPdf");
    // And the handler itself refuses without it.
    expect(src).toMatch(/const downloadPeriod = async \(row\) => \{\s*if \(!canPeriodPdf \|\|/);
  });

  it("daily PDFs are untouched: no gate on downloadDaily or its buttons", () => {
    expect(src).toMatch(/const downloadDaily = async \(row\) => \{\s*const id = row\?\.tc\?\.id;/);
    const daily = src.match(/onDownloadDaily=\{[^}]*\}/g) || [];
    expect(daily.length).toBeGreaterThanOrEqual(3);
    for (const p of daily) expect(p).toBe("onDownloadDaily={downloadDaily}");
  });
});
