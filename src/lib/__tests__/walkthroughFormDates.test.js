// LIC 602 / 603A / 625 on the walkthrough (owner rules 2026-12-18): CRM dates shown on the row, expired forms pre-marked "Out of date",
// and a 2-week starting due date (the Thursday 2 weeks after a Monday walkthrough). The last block pins the date rule to walkthrough_submit.
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  latestExpiry, datesByName, crmDateText, crmLineFor, expiredPatches, isExpired, twoWeekThursday, startingDue, LONG_DUE_CODES, DATED_FORM_CODES,
} from "@/lib/walkthroughFormDates";

const F602 = { code: "F01-602" };
describe("CRM dates", () => {
  it("the newest record per resident wins (by created_at)", () => {
    expect(latestExpiry([
      { resident_id: "a", expiration_date: "2025-01-01", created_at: "2025-01-01T00:00:00Z" },
      { resident_id: "a", expiration_date: "2027-03-01", created_at: "2026-03-01T00:00:00Z" },
      { resident_id: "b", expiration_date: null, created_at: "2026-01-01T00:00:00Z" },
    ])).toEqual({ a: "2027-03-01", b: null });
  });
  it("dates are keyed by name; a name two residents share is left out", () => {
    const d = datesByName([{ id: "a", name: "Raymond" }, { id: "b", name: "Candy" }, { id: "c", name: "Candy" }], { lic602_record: { a: "2026-01-01" } });
    expect(d["F01-602"]).toEqual({ Raymond: "2026-01-01" });
    expect(Object.keys(d)).toEqual(DATED_FORM_CODES);
  });
  it("the row line: expired, good, or no date; a form that expires today is still good today", () => {
    expect(isExpired("2026-12-18", "2026-12-18")).toBe(false);
    expect(crmDateText("2026-12-17", "2026-12-18")).toBe("Expired in the CRM on Dec 17, 2026.");
    expect(crmDateText("2027-02-01", "2026-12-18")).toBe("In the CRM: expires Feb 1, 2027.");
    expect(crmDateText(null, "2026-12-18")).toBe("No expiration date in the CRM.");
    expect(crmLineFor({ code: "F01-604A" }, "Raymond", { "F01-604A": { Raymond: "2026-01-01" } }, "2026-12-18")).toBeNull();
    expect(crmLineFor(F602, "Nobody", { "F01-602": {} }, "2026-12-18")).toBeNull();
  });
  it("only expired forms start marked Out of date, with no note", () => {
    expect(expiredPatches(F602, { "F01-602": { Raymond: "2026-01-01", Candy: "2027-01-01", Joe: null } }, "2026-12-18"))
      .toEqual({ Raymond: { status: "not_met", form_issue: "out_of_date" } });
  });
});

describe("the 2-week due date", () => {
  it("covers 602, 603A and 625 only", () => {
    expect(LONG_DUE_CODES).toEqual(["F01-602", "F01-603A", "F01-625"]);
    expect(startingDue("F01-604A", "2026-12-21")).toBeNull();
    expect(startingDue("F01-602", null)).toBeNull();
  });
  it("a Monday walkthrough gives the Thursday 2 weeks later; any other day the first Thursday at least 14 days out", () => {
    expect(twoWeekThursday("2026-12-21")).toBe("2027-01-07"); // Mon -> Thu 2 weeks later
    expect(twoWeekThursday("2026-12-24")).toBe("2027-01-07"); // Thu -> exactly 14 days
    expect(twoWeekThursday("2026-12-25")).toBe("2027-01-14"); // Fri -> next Thursday after 14 days
    for (const c of LONG_DUE_CODES) expect(startingDue(c, "2026-12-21")).toBe("2027-01-07");
  });
  it("the database uses the same rule for the same three codes", () => {
    const sql = fs.readFileSync(path.join(process.cwd(), "supabase/migrations/20261218163500_walkthrough_lic_forms_renew.sql"), "utf8");
    expect(sql).toContain("r.code in ('F01-602', 'F01-603A', 'F01-625') and r.fix_due is null");
    expect(sql).toContain("(w.walkthrough_date + 14) + ((4 - extract(dow from (w.walkthrough_date + 14))::int + 7) % 7)");
    expect(sql).not.toMatch(/walkthrough__leadership_owner\(\)\s*;/);
  });
});
