import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  isCheckReady, splitMatches, matchStatusLine, matchLink, formatDob, isDuplicateError,
  OVERRIDE_DIFFERENT, OVERRIDE_RETURNING, OVERRIDE_KINDS, composeOverrideReason, returningOverrideApplies,
} from "@/lib/duplicateCheck";
import { PIPELINE_STAGES } from "@/lib/assessmentPipeline";

const root = path.resolve(__dirname, "../../..");
const read = (f) => fs.readFileSync(path.join(root, f), "utf8");
const MIGRATION = "supabase/migrations/20261029132630_duplicate_person_check.sql";

const george = {
  kind: "resident", id: "r1", display_name: "George Marquez Ibarra", date_of_birth: "1962-05-28",
  status: "active", home_or_stage: "#12 Sunrise Care", discharge_date: null, match_score: 1, strong: true,
};

describe("duplicate person check — client helpers", () => {
  it("runs only when first name, last name and DOB are all filled", () => {
    expect(isCheckReady("George ", "Marquiz-Ibarra", "1962-05-28")).toBe(true);
    expect(isCheckReady("George", "Marquiz-Ibarra", "")).toBe(false);
    expect(isCheckReady("  ", "Ibarra", "1962-05-28")).toBe(false);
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

// ── TKT-01067: a former resident coming back ─────────────────────────────────
// The reported problem was filed as a how-to question ("How to add new lead when they was once a resident"). It is not one.
// guard_duplicate_person() refuses the insert for a returning resident unless duplicate_override_reason is set, and the form
// offered exactly one way to set it: "This is a different person". For someone who IS the same person that is a false
// statement, and it lands in the Administrative note the trigger writes. The other route, reactivating the resident record,
// is gated on resident services, so a placement agent could take neither.
describe("duplicate override - the returning-resident case (TKT-01067)", () => {
  const discharged = { ...george, id: "r2", status: "discharged", discharge_date: "2026-03-04" };
  const openLead = { kind: "lead", id: "l9", display_name: "George Ibarra", status: "new", strong: true };

  it("offers the returning acknowledgement against a resident record, and not against a lead alone", () => {
    expect(returningOverrideApplies([discharged])).toBe(true);
    expect(returningOverrideApplies([george])).toBe(true);            // an ACTIVE resident too: that is a real situation
    expect(returningOverrideApplies([openLead])).toBe(false);         // two leads for one person is just a duplicate lead
    expect(returningOverrideApplies([])).toBe(false);
    expect(returningOverrideApplies(null)).toBe(false);
  });

  it("stores a reason that says which case it was, so the note on the record is true", () => {
    expect(composeOverrideReason(OVERRIDE_RETURNING, "Daughter called, looking at #12 again"))
      .toBe("Same person returning to our care - Daughter called, looking at #12 again");
    expect(composeOverrideReason(OVERRIDE_DIFFERENT, "Different DOB on the ID"))
      .toBe("Different person - Different DOB on the ID");
  });

  it("still requires a reason, and refuses an unknown acknowledgement", () => {
    expect(composeOverrideReason(OVERRIDE_RETURNING, "   ")).toBeNull();
    expect(composeOverrideReason(OVERRIDE_RETURNING, null)).toBeNull();
    expect(composeOverrideReason(null, "a reason")).toBeNull();
    expect(composeOverrideReason("made_up_kind", "a reason")).toBeNull();
  });

  it("the two acknowledgements are distinct, and neither claims the other's meaning", () => {
    const kinds = OVERRIDE_KINDS.map((k) => k.kind);
    expect(new Set(kinds).size).toBe(kinds.length);
    expect(OVERRIDE_KINDS.map((k) => k.prefix)).toEqual(["Different person", "Same person returning to our care"]);
    const returning = OVERRIDE_KINDS.find((k) => k.kind === OVERRIDE_RETURNING);
    expect(returning.label).not.toMatch(/different/i);
  });

  it("the panel renders both acknowledgements and no longer hard-codes the single checkbox", () => {
    const src = read("src/components/duplicates/DuplicatePersonStop.jsx");
    expect(src).toContain("setOverrideKind");
    expect(src).toMatch(/choices\.map/);
    expect(src).not.toMatch(/onCheckedChange=\{\(v\) => check\.setConfirmedDifferent/);
    // the returning case must say what it does NOT do, so nobody reads it as a readmission
    expect(src).toMatch(/does not reopen their resident record/i);
  });

  it("the composed reason is what reaches the insert - the database is still the thing that enforces this", () => {
    // The guard raises check_violation with hint duplicate_person when the reason is blank, whatever the client shows.
    const sql = read(MIGRATION);
    expect(sql).toMatch(/hint\s*=\s*'duplicate_person'/);
    expect(sql).toMatch(/v_reason\s+is\s+null/);
    // and it does not inspect the WORDING of the reason, which is why a second acknowledgement needs no migration
    expect(sql).not.toMatch(/different person'/i);
    const hook = read("src/hooks/useDuplicatePersonCheck.js");
    expect(hook).toMatch(/duplicate_override_reason: composed/);
  });
});
