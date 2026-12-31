import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { applyReportRead, reportNotesSummary, reasonForSection, emptyCitation, OTHER_REASON, citationPayload } from "@/lib/facilityVisits";
import {
  parseVisitReportRead, validReportPath, mediaTypeFor, READ_INSTRUCTIONS,
} from "../../../supabase/functions/_shared/visitReportRead.ts";

const ROOT = path.resolve(__dirname, "../../..");
const MIG = fs.readFileSync(path.join(ROOT, "supabase/migrations/20261230111500_facility_visit_report_scan.sql"), "utf8");
const FN = fs.readFileSync(path.join(ROOT, "supabase/functions/read-visit-report/index.ts"), "utf8");
const CONFIG = fs.readFileSync(path.join(ROOT, "supabase/config.toml"), "utf8");
const F = "11111111-2222-4333-8444-555555555555";

describe("parseVisitReportRead", () => {
  it("reads a clean answer and keeps only real values", () => {
    const r = parseVisitReportRead("```json\n" + JSON.stringify({
      is_visit_report: true, visit_date: "2026-12-10", agency: "licensing", inspector_name: "  J. Doe ", cited: false,
      confidence: "high",
      citations: [
        { type: "type_a", section: "87303(a)", title: "Maintenance", what_it_said: "Hot water  too hot", plan_of_correction: null, correction_due_date: "2026-12-11" },
        { type: "B", section: null, title: null, what_it_said: null },
        { type: "type_b", section: "87465", title: "Meds", what_it_said: "x", correction_due_date: "2026-02-30" },
      ],
    }) + "\n```");
    expect(r.isReport).toBe(true);
    expect(r.visitDate).toBe("2026-12-10");
    expect(r.inspector).toBe("J. Doe");
    expect(r.cited).toBe(true); // citations listed wins over a stray false
    expect(r.citations).toHaveLength(2);
    expect(r.citations[0]).toEqual({ type: "type_a", section: "87303(a)", title: "Maintenance", whatItSaid: "Hot water too hot", plan: null, dueDate: "2026-12-11" });
    expect(r.citations[1].dueDate).toBeNull(); // Feb 30 is not a date
  });
  it("not a report, junk and bad values", () => {
    expect(parseVisitReportRead('{"is_visit_report":false,"visit_date":"2026-01-01"}')).toMatchObject({ isReport: false, visitDate: null, citations: [] });
    expect(parseVisitReportRead("nope")).toBeNull();
    expect(parseVisitReportRead("[1,2]")).toBeNull();
    const r = parseVisitReportRead('{"is_visit_report":true,"agency":"fbi","confidence":"great","citations":"x"}');
    expect(r).toMatchObject({ agency: null, confidence: "low", citations: [], cited: null });
  });
  it("tells the model not to copy names", () => {
    expect(READ_INSTRUCTIONS).toMatch(/never copy a resident's name/);
    expect(READ_INSTRUCTIONS).toMatch(/Staff names only in met_with/);
  });
  it("reads a complaint report: kind, number, times, met with, allegations, result, phone", () => {
    const r = parseVisitReportRead(JSON.stringify({
      is_visit_report: true, visit_date: "2026-01-15", agency: "licensing", inspector_name: "Pat Evaluator",
      inspector_phone: "(555) 010-0000", cited: false, visit_kind: "complaint", complaint_number: "00-XX-0000000001",
      time_began: "03:30 PM", time_completed: "05:55 PM", met_with: "Jane Doe, Overseer",
      allegations: [{ text: "Example allegation text", finding: "needs_further_investigation" },
        { text: "", finding: "substantiated" }, { text: "Other", finding: "maybe" }],
      overall_finding: "Needs Further Investigation", confidence: "high", citations: [],
    }));
    expect(r).toMatchObject({ cited: false, visitKind: "complaint", complaintNumber: "00-XX-0000000001", timeBegan: "03:30 PM",
      metWith: "Jane Doe, Overseer", inspectorPhone: "(555) 010-0000", overallFinding: "Needs Further Investigation" });
    expect(r.allegations).toEqual([
      { text: "Example allegation text", finding: "needs_further_investigation" },
      { text: "Other", finding: null },
    ]);
    expect(parseVisitReportRead('{"is_visit_report":true,"visit_kind":"raid","allegations":"x"}')).toMatchObject({ visitKind: null, allegations: [] });
  });
});

describe("paths", () => {
  it("only a file directly in the home's visit folder, image or PDF", () => {
    expect(validReportPath(F, `${F}/licensing_visit/abc-report.pdf`)).toBe(true);
    expect(validReportPath(F, `${F}/licensing_visit/abc.JPG`)).toBe(true);
    expect(validReportPath(F, `${F}/licensing_visit/x/abc.pdf`)).toBe(false);
    expect(validReportPath(F, `${F}/lease/abc.pdf`)).toBe(false);
    expect(validReportPath(F, `${F}/licensing_visit/abc.docx`)).toBe(false);
    expect(validReportPath(F, `${F}/licensing_visit/..pdf`)).toBe(false);
    expect(validReportPath("x", "x/licensing_visit/a.pdf")).toBe(false);
    expect(mediaTypeFor("a.pdf", "")).toBe("application/pdf");
    expect(mediaTypeFor("a.gif", "image/gif")).toBeNull();
  });
});

describe("applyReportRead", () => {
  const read = {
    isReport: true, visitDate: "2026-12-10", agency: "ombudsman", inspector: "Pat", cited: true, confidence: "high",
    citations: [
      { type: "type_a", section: "87202(b)", title: "Fire", whatItSaid: "No clearance", plan: "Get it", dueDate: "2026-12-11" },
      { type: null, section: "1569.9", title: "Something new", whatItSaid: "Text", plan: null, dueDate: null },
    ],
  };
  it("fills a new form and replaces the empty box Cited opened", () => {
    const form = { visit_date: "", visit_agency: "licensing", cited: "yes", notes: "", lpa_name: "" };
    const out = applyReportRead(form, [emptyCitation()], read);
    expect(out.form).toMatchObject({ visit_date: "2026-12-10", visit_agency: "ombudsman", cited: "yes", lpa_name: "Pat" });
    expect(out.added).toBe(2);
    expect(out.cites).toHaveLength(2);
    expect(out.cites[0]).toMatchObject({ choice: "Fire clearance", section_cited: "87202(b)", deficiency_type: "type_a", poc_due_date: "2026-12-11", responsible: "" });
    expect(out.cites[1]).toMatchObject({ choice: OTHER_REASON, other: "Something new", deficiency_type: "" });
    // The second still needs a type before Save.
    expect(citationPayload(out.cites[1]).error).toMatch(/Type A, Type B or Technical violation/);
    expect(out.cites[0].violation).toBe(""); // the person writes the exact violation
    expect(citationPayload(out.cites[0]).error).toMatch(/exact violation/);
    expect(citationPayload({ ...out.cites[0], violation: "No clearance" }).value).toMatchObject({ regulation_title: "Fire clearance", section_cited: "87202(b)" });
  });
  it("never overwrites what a person typed", () => {
    const form = { visit_date: "2026-12-09", visit_agency: "licensing", cited: "no", notes: "", lpa_name: "Me" };
    const typed = { ...emptyCitation(), choice: "Fire clearance", deficiency_text: "mine" };
    const out = applyReportRead(form, [typed], read);
    expect(out.form).toMatchObject({ visit_date: "2026-12-09", visit_agency: "licensing", cited: "no", lpa_name: "Me" });
    expect(out.cites[0]).toBe(typed);
    expect(out.cites).toHaveLength(3);
  });
  it("a complaint report fills blank Notes with a summary, never over typed notes", () => {
    const complaint = {
      isReport: true, visitDate: "2026-01-15", agency: "licensing", inspector: "Pat Evaluator", cited: false, confidence: "high",
      citations: [], visitKind: "complaint", complaintNumber: "00-XX-1", timeBegan: "03:30 PM", timeCompleted: "05:55 PM",
      metWith: "Jane Doe, Overseer", inspectorPhone: "(555) 010-0000", overallFinding: "Needs Further Investigation",
      allegations: [{ text: "Special diet foods not provided", finding: "needs_further_investigation" }],
    };
    const form = { visit_date: "", visit_agency: "licensing", cited: "", notes: "", lpa_name: "" };
    const out = applyReportRead(form, [], complaint);
    expect(out.form.cited).toBe("no");
    expect(out.form.notes).toBe([
      "Complaint investigation, complaint #00-XX-1", "Time: 03:30 PM to 05:55 PM", "Met with: Jane Doe, Overseer",
      "Allegation 1: Special diet foods not provided (Needs further investigation)", "Result: Needs Further Investigation",
      "Evaluator phone: (555) 010-0000",
    ].join("\n"));
    expect(applyReportRead({ ...form, notes: "mine" }, [], complaint).form.notes).toBe("mine");
    expect(reportNotesSummary(read)).toBe("");
  });
  it("section lookup", () => {
    expect(reasonForSection("87465(a)(1)")?.title).toBe("Incidental medical care");
    expect(reasonForSection("none")).toBeNull();
  });
});

describe("safety text", () => {
  it("the table is service-role only and the start re-checks the caller", () => {
    expect(MIG).toMatch(/enable row level security/);
    expect(MIG).toMatch(/revoke all on table public\.facility_visit_report_read from public, anon, authenticated/);
    expect(MIG).toMatch(/not public\.can_use_facility_visits\(p_facility\)/);
    expect(MIG).toMatch(/o\.owner = v_uid or o\.owner_id = v_uid::text/);
    expect(MIG).toMatch(/revoke all on function public\.facility_visit_report_read_finish\(uuid, boolean, text\) from public, anon, authenticated/);
    expect(MIG).not.toMatch(/insert into public\.facility_licensing_(visit|deficiency)/);
    expect(MIG).not.toMatch(/\bread_text\b|\bsummary\b/);
  });
  it("the function starts as the caller before any model call, and is declared with verify_jwt", () => {
    expect(FN.indexOf("facility_visit_report_read_start")).toBeLessThan(FN.indexOf("api.anthropic.com"));
    expect(FN).not.toMatch(/from\("facility_licensing/);
    expect(CONFIG).toMatch(/\[functions\.read-visit-report\]\nverify_jwt = true/);
  });
});
