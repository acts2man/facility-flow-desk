import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  parseMedListRead, compareToMar, validListPath, mediaTypeFor, freqKey, nameTokens, proposedFrequency,
} from "../../../supabase/functions/_shared/medListRead.ts";
import { MED_LIST_REVIEW_ROLES, canReviewMedList, changedFields, sortLines, canApplyLine, listPath, fileProblem } from "@/lib/medListReview";

const ROOT = path.resolve(__dirname, "../../..");
const MIG = fs.readFileSync(path.join(ROOT, "supabase/migrations/20261224041700_med_list_import_review.sql"), "utf8");
const FN = fs.readFileSync(path.join(ROOT, "supabase/functions/read-med-list/index.ts"), "utf8");
const CONFIG = fs.readFileSync(path.join(ROOT, "supabase/config.toml"), "utf8");
const CARD = fs.readFileSync(path.join(ROOT, "src/components/care/MedListImportCard.jsx"), "utf8");

// Every name, dose and resident below is invented.
const R = "11111111-2222-4333-8444-555555555555";
const U = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
const line = (o = {}) => ({ name: "Examplol", dosage: "10 mg", frequency: "twice daily", times: ["8AM", "5PM"], route: "oral", prescriber: null,
  prn: false, discontinued_on_sheet: false, source_text: "Examplol 10 mg twice daily 8AM 5PM", page: 1, legible: true, confidence: "high", ...o });
const read = (lines, o = {}) => parseMedListRead(JSON.stringify({ is_medication_list: true, summary: "A list", list_date: "2026-12-01", overall_confidence: "high", lines, ...o }));
const med = (o = {}) => ({ id: "m1", medication_name: "Examplol", dosage: "10 mg", frequency: "Twice daily (8AM, 5PM)", route: "oral", prescribing_physician: null, status: "active", ...o });

describe("parseMedListRead", () => {
  it("reads a clean answer and drops malformed rows and fake dates", () => {
    const r = read([line(), null, 5], { list_date: "2026-02-31" });
    expect(r.lines).toHaveLength(1);
    expect(r.listDate).toBeNull();
    expect(r.lines[0].times).toEqual(["8AM", "5PM"]);
  });
  it("accepts fenced JSON and rejects garbage", () => {
    expect(parseMedListRead("```json\n{\"is_medication_list\":true,\"lines\":[]}\n```")).not.toBeNull();
    expect(parseMedListRead("not json")).toBeNull();
  });
  it("a non-list has no lines", () => {
    expect(read([line()], { is_medication_list: false }).lines).toEqual([]);
  });
  it("unknown confidence becomes low, never high", () => {
    expect(read([line({ confidence: "certain" })]).lines[0].confidence).toBe("low");
  });
});

describe("rules helpers", () => {
  it("path rule is exactly resident/uuid.ext", () => {
    expect(validListPath(R, `${R}/${U}.pdf`)).toBe(true);
    expect(validListPath(R, `${R}/${U}.exe`)).toBe(false);
    expect(validListPath(R, `${R}/../x/${U}.pdf`)).toBe(false);
    expect(validListPath(R, `${U}/${U}.pdf`)).toBe(false);
    expect(listPath(R, U, "application/pdf")).toBe(`${R}/${U}.pdf`);
    expect(listPath(R, U, "text/html")).toBeNull();
  });
  it("media types", () => {
    expect(mediaTypeFor("a.PDF")).toBe("application/pdf");
    expect(mediaTypeFor("a.gif")).toBeNull();
  });
  it("name tokens keep ER, drop strengths and forms", () => {
    expect(nameTokens("Examplol ER 10 mg tablet")).toEqual(["examplol", "er"]);
    expect(nameTokens("Examplol (Brandex) 10mg")).toEqual(["examplol"]);
  });
  it("frequency keys treat synonyms and clock formats alike", () => {
    expect(freqKey("BID", ["8:00 AM", "5 pm"])).toBe(freqKey("Twice daily (8AM, 5PM)", []));
    expect(freqKey("at bedtime", [])).not.toBe(freqKey("once daily", []));
  });
  it("saved frequency puts times in brackets like the MAR tab does", () => {
    const [l] = read([line()]).lines;
    expect(proposedFrequency(l)).toBe("twice daily (8AM, 5PM)");
    expect(proposedFrequency({ ...l, frequency: null, times: [], prn: true })).toBe("PRN");
  });
});

describe("compareToMar", () => {
  const cmp = (lines, mar, scope = "complete") => compareToMar(read(lines), mar, scope);
  it("same drug, same dose and schedule = keep (no change)", () => {
    const r = cmp([line()], [med()]);
    expect(r).toHaveLength(1);
    expect(r[0].action).toBe("keep");
  });
  it("different dose = change, only the dose is proposed", () => {
    const [c] = cmp([line({ dosage: "20 mg" })], [med()]);
    expect(c.action).toBe("change");
    expect(c.medication_id).toBe("m1");
    expect(c.dosage).toBe("20 mg");
    expect(c.frequency).toBeNull();
    expect(c.prescriber).toBeNull();
  });
  it("different times = change on frequency", () => {
    const [c] = cmp([line({ times: ["9AM", "6PM"] })], [med()]);
    expect(c.action).toBe("change");
    expect(c.frequency).toBe("twice daily (9AM, 6PM)");
  });
  it("on the sheet but not on the MAR = add with no start date or prescriber invented", () => {
    const [a] = cmp([line({ name: "Otherex" })], []);
    expect(a.action).toBe("add");
    expect(a.prescriber).toBeNull();
    expect(a).not.toHaveProperty("start_date");
  });
  it("active on the MAR but missing from a COMPLETE list = proposed stop; a partial list proposes none", () => {
    const stop = cmp([line({ name: "Otherex" })], [med()]).find((x) => x.action === "discontinue");
    expect(stop.medication_id).toBe("m1");
    expect(cmp([line({ name: "Otherex" })], [med()], "changes_only").some((x) => x.action === "discontinue")).toBe(false);
  });
  it("an unreadable row stops 'not on the list' from becoming a stop", () => {
    const r = cmp([line({ name: "Otherex" }), line({ name: null, legible: false, confidence: "low" })], [med()]);
    expect(r.some((x) => x.action === "discontinue")).toBe(false);
    expect(r.filter((x) => x.action === "unclear").length).toBe(2);
  });
  it("a row marked stopped on the sheet stops the matching medication", () => {
    const [d] = cmp([line({ discontinued_on_sheet: true })], [med()]);
    expect(d.action).toBe("discontinue");
  });
  it("two look-alike MAR medications = unclear, never a guess", () => {
    const r = cmp([line()], [med({ id: "a", medication_name: "Examplol XR" }), med({ id: "b", medication_name: "Examplol SR" })]);
    expect(r[0].action).toBe("unclear");
  });
  it("only one close name = a match but flagged for a name check", () => {
    const [c] = cmp([line({ dosage: "20 mg" })], [med({ medication_name: "Examplol ER" })]);
    expect(c.action).toBe("change");
    expect(c.note).toMatch(/not spelled exactly/);
  });
  it("a discontinued MAR medication is not matched or proposed to stop", () => {
    const r = cmp([line()], [med({ status: "discontinued" })]);
    expect(r[0].action).toBe("add");
  });
  it("a sheet that gives no dose does not propose a dose change", () => {
    expect(cmp([line({ dosage: null })], [med()])[0].action).toBe("keep");
  });
});

describe("screen rules", () => {
  it("the review roles are exactly the database's 'edit' list", () => {
    const m = /array\[([^\]]*)\]\)\) then 'edit'/.exec(fs.readFileSync(path.join(ROOT, "supabase/migrations/20261212124800_medication_rbac_policies.sql"), "utf8"));
    expect(m[1].replace(/['\s]/g, "").split(",").sort()).toEqual([...MED_LIST_REVIEW_ROLES].sort());
    expect(canReviewMedList("caregiver", "user")).toBe(false);
    expect(canReviewMedList("home_overseer", "user")).toBe(false);
    expect(canReviewMedList("placement_agent", "user")).toBe(false);
    expect(canReviewMedList(null, "admin")).toBe(true);
    expect(canReviewMedList("home_admin", "user")).toBe(false);
  });
  it("unclear lines can never be applied", () => {
    expect(canApplyLine({ decision: "pending", action: "unclear" })).toBe(false);
    expect(canApplyLine({ decision: "pending", action: "change" })).toBe(true);
    expect(canApplyLine({ decision: "applied", action: "change" })).toBe(false);
  });
  it("changes show was/now and sort changes first", () => {
    expect(changedFields({ current_dosage: "10 mg", proposed_dosage: "20 mg" })).toEqual([{ label: "Dose", was: "10 mg", now: "20 mg" }]);
    expect(sortLines([{ action: "keep", line_no: 1 }, { action: "change", line_no: 2 }])[0].action).toBe("change");
  });
  it("file checks", () => {
    expect(fileProblem({ type: "text/plain", size: 1 })).toBeTruthy();
    expect(fileProblem({ type: "image/png", size: 99999999 })).toBeNull(); // images are shrunk first
    expect(fileProblem({ type: "application/pdf", size: 99999999 })).toBeTruthy();
  });
  it("the card makes no write of its own and never offers Apply for a line the database would refuse", () => {
    expect(CARD).not.toMatch(/Medication\.(create|update|delete)/);
    expect(CARD).toMatch(/canApplyLine\(line\)/);
  });
});

describe("migration + function pins", () => {
  it("the AI function never writes medication and is declared with the login check on", () => {
    expect(FN).not.toMatch(/from\("medication"\)\s*\.(insert|update|delete|upsert)/);
    expect(FN).toMatch(/med_list_read_start/);
    expect(CONFIG).toMatch(/\[functions\.read-med-list\]\s*\nverify_jwt = true/);
  });
  it("only med_list_line_decide writes public.medication, the finish function is service_role only, nothing is deleted", () => {
    expect((MIG.match(/insert into public\.medication\b|update public\.medication\b/g) || []).length).toBe(3);
    expect(MIG).toMatch(/revoke all on function public\.med_list_read_finish[^;]*from public, anon, authenticated;\s*\ngrant execute on function public\.med_list_read_finish[^;]*to service_role;/);
    expect(MIG).not.toMatch(/delete from public\.medication/);
    expect(MIG).toMatch(/revoke all on table public\.med_list_import, public\.med_list_import_line from public, anon, authenticated;/);
    expect(MIG).toMatch(/bucket_id = 'medication-lists' and public\.med_list_can_review\(\)/);
  });
  it("every definer function sets search_path with pg_temp last and revokes anon", () => {
    const defs = MIG.match(/create or replace function public\.\w+[^$]*security definer set search_path = public, pg_temp/g) || [];
    expect(defs.length).toBe(4);
    for (const f of ["med_list_read_start", "med_list_read_finish", "med_list_line_decide", "med_list_import_close"]) {
      expect(MIG).toMatch(new RegExp(`revoke all on function public\\.${f}\\([^)]*\\) from public, anon`));
    }
  });
});
