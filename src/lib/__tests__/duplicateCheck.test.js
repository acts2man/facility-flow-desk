import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  isCheckReady, splitMatches, matchStatusLine, matchLink, formatDob, isDuplicateError,
} from "@/lib/duplicateCheck";
import { PIPELINE_STAGES } from "@/lib/assessmentPipeline";

const root = path.resolve(__dirname, "../../..");
const read = (f) => fs.readFileSync(path.join(root, f), "utf8");
const MIGRATION = "supabase/migrations/20261029132630_duplicate_person_check.sql";

const george = {
  kind: "resident", id: "r1", display_name: "George Cortez Chavez", date_of_birth: "1962-05-28",
  status: "active", home_or_stage: "#12 Sunrise Care", discharge_date: null, match_score: 1, strong: true,
};

describe("duplicate person check — client helpers", () => {
  it("runs only when first name, last name and DOB are all filled", () => {
    expect(isCheckReady("George ", "Cortiz-Chavez", "1962-05-28")).toBe(true);
    expect(isCheckReady("George", "Cortiz-Chavez", "")).toBe(false);
    expect(isCheckReady("  ", "Chavez", "1962-05-28")).toBe(false);
  });

  it("splits strong (blocking) from weak (warning) matches and can drop one lead", () => {
    const weak = { kind: "lead", id: "l1", strong: false };
    const own = { kind: "lead", id: "l2", strong: true };
    expect(splitMatches([george, weak])).toEqual({ strong: [george], weak: [weak] });
    expect(splitMatches([george, own], { ignoreLeadId: "l2" }).strong).toEqual([george]);
    expect(splitMatches(null)).toEqual({ strong: [], weak: [] });
  });

  it("describes each match the way the panel shows it", () => {
    expect(matchStatusLine(george)).toBe("Active resident at #12 Sunrise Care");
    expect(matchStatusLine({ kind: "resident", status: "discharged", discharge_date: "2026-08-15", home_or_stage: "#7 Oak House" }))
      .toBe("Discharged Aug 15, 2026 from #7 Oak House");
    expect(matchStatusLine({ kind: "lead", status: "full_assessment", home_or_stage: "Full Assessment" }))
      .toBe("Open lead — Full Assessment");
    expect(matchStatusLine({ kind: "resident", status: "deceased", home_or_stage: null }))
      .toBe("Deceased resident — no home on file");
    expect(matchLink(george)).toBe("/residents/r1");
    expect(matchLink({ kind: "lead", id: "l1" })).toBe("/leads/l1");
    expect(formatDob(null)).toBe("DOB not recorded");
  });

  it("recognizes the database refusal", () => {
    expect(isDuplicateError({ hint: "duplicate_person" })).toBe(true);
    expect(isDuplicateError({ message: "Possible duplicate person: George ..." })).toBe(true);
    expect(isDuplicateError({ message: "duplicate key value violates unique constraint" })).toBe(false);
  });
});

describe("duplicate person check — drift guards", () => {
  const sql = read(MIGRATION);

  it("the SQL stage labels match the pipeline's open-lead stage labels", () => {
    for (const s of PIPELINE_STAGES.filter((x) => !["placed", "closed_lost"].includes(x.key))) {
      expect(sql).toContain(`when '${s.key}'`);
      expect(sql).toContain(`then '${s.label}'`);
    }
  });

  it("the refusal hint the client looks for is the one the trigger raises", () => {
    expect(sql).toMatch(/hint\s*=\s*'duplicate_person'/);
    expect(sql).toContain("app.suppress_duplicate_check");
  });

  it("all four create paths use the shared check, and the old exact-match check is gone", () => {
    for (const f of [
      "src/components/leads/LeadFormDialog.jsx",
      "src/components/leads/ConvertToResidentDialog.jsx",
      "src/components/residents/ResidentEditDialog.jsx",
      "src/pages/Residents.jsx",
    ]) {
      const src = read(f);
      expect(src, f).toContain("useDuplicatePersonCheck(");
      expect(src, f).toContain("<DuplicatePersonStop check={dup} />");
      expect(src, f).toContain("<DuplicateReactivateHost check={dup} />");
      expect(src, f).toContain("dup.overrideFields()");
    }
    expect(read("src/pages/Residents.jsx")).not.toContain("A resident with the same name and date of birth already exists.");
    expect(read("src/components/leads/ConvertToResidentDialog.jsx")).toContain("source_lead_id: lead.id");
  });
});
