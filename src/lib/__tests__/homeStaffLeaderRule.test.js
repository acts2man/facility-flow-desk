import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { applyHomeStaffLeaderRule, SHOW_AS_LABELS } from "@/lib/homeStaffLeaderRule";
import { buildRosterHtml } from "@/lib/homeScheduledStaff";

const root = path.resolve(__dirname, "../../..");
const read = (p) => fs.readFileSync(path.join(root, p), "utf8");
const migration = read("supabase/migrations/20261230101500_home_staff_leader_rule.sql");

const una = { id: "u", role: "care_home_director", first_name: "Una" };
const lead = { id: "l", role: "team_lead" };
const cg = { id: "c", role: "caregiver" };

describe("home staff leader rule (owner rule 2026-12-29)", () => {
  it("hides a leader the database says is not shown, keeps everyone else", () => {
    const leaders = new Map([["l", { shown: false, show_as: null }]]);
    expect(applyHomeStaffLeaderRule([lead, cg], leaders).map((x) => x.id)).toEqual(["c"]);
  });

  it("shows a leader with an exception as that role", () => {
    const leaders = new Map([["u", { shown: true, show_as: "licensee" }]]);
    const [row] = applyHomeStaffLeaderRule([una], leaders);
    expect(row.home_list_role).toBe("licensee");
    expect(row.home_list_label).toBe("Licensee");
    expect(SHOW_AS_LABELS.administrator_on_record).toBe("Administrator on record");
  });

  it("without the database answer, hides leader titles only", () => {
    expect(applyHomeStaffLeaderRule([una, lead, cg], null).map((x) => x.id)).toEqual(["c"]);
  });

  it("uses custom id and title readers for the scheduled list", () => {
    const people = [{ staff_id: "u", role: "care_home_director" }, { staff_id: "c", role: "caregiver" }];
    const out = applyHomeStaffLeaderRule(people, new Map(), { idOf: (p) => p.staff_id, titleOf: (p) => p.role });
    expect(out).toHaveLength(2);
  });

  it("the LIC 500 print uses the shown-as label", () => {
    const html = buildRosterHtml({
      homeName: "Home", licenseNumber: "1", preparedBy: "", todayISO: "2026-12-29",
      window: { start: "2026-12-01", end: "2026-12-29" },
      people: [{ staff_id: "u", name: "Una W", role: "care_home_director", home_list_label: "Licensee", shifts: 1, days: "Mon", hours: "", firstShift: "2026-12-01", lastShift: "2026-12-01" }],
    });
    expect(html).toContain("Licensee");
    expect(html).not.toContain("Care Home Director");
  });

  it("the client fallback titles match the database leader titles", () => {
    for (const t of ["care_home_director", "home_director", "team_lead", "compliance_manager", "care_home_admin", "manager"]) {
      expect(migration).toContain(`'${t}'`);
      expect(applyHomeStaffLeaderRule([{ id: "x", role: t }], null)).toEqual([]);
    }
  });

  it("the migration keeps the three exceptions and locks anon out", () => {
    expect(migration).toMatch(/'licensee'/);
    expect(migration).toMatch(/'administrator_on_record'/);
    expect(migration).toMatch(/'caregiver'/);
    expect(migration).toMatch(/is_on_record/);
    expect(migration).toMatch(/revoke all on function public\.staff_shown_on_home_list\(uuid, uuid\) from public, anon/);
    expect(migration).toMatch(/search_path = public, pg_temp/);
  });

  it("both home staff lists use the rule", () => {
    expect(read("src/components/carehome/StaffTab.jsx")).toContain("applyHomeStaffLeaderRule");
    expect(read("src/components/carehome/ScheduledStaffCard.jsx")).toContain("applyHomeStaffLeaderRule");
  });
});
