import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  CITATION_REASONS, CITATION_REASON_GROUPS, OTHER_REASON, resolveReason, reasonChoiceFor, dayBefore, citationState,
  visitSummary, canUseFacilityVisits, canAttachVisitDocuments, canRemoveCitation, citationPayload, emptyCitation,
  citationToForm,
} from "@/lib/facilityVisits";
import { OVERSEER_EXISTING_TAB_IDS, OVERSEER_HIDDEN_TAB_IDS } from "@/lib/overseerAccess";
import { parseRepairReviewParams } from "@/lib/repairReviewLink";

const MIG = fs.readFileSync(path.resolve(__dirname, "../../../supabase/migrations/20261222093100_facility_visits_tab.sql"), "utf8");

describe("Title 22 starter list", () => {
  it("has unique titles and well-formed section numbers", () => {
    const titles = CITATION_REASONS.map(r => r.title);
    expect(new Set(titles).size).toBe(titles.length);
    for (const r of CITATION_REASONS) expect(r.section === "" || /^87\d{3}$/.test(r.section)).toBe(true);
    expect(CITATION_REASON_GROUPS.length).toBeGreaterThan(3);
  });
  it("resolves a listed reason and an Other write-in", () => {
    expect(resolveReason("Fire clearance", "", "")).toEqual({ title: "Fire clearance", section: "87202" });
    expect(resolveReason("Fire clearance", "", " 87202(a) ").section).toBe("87202(a)");
    expect(resolveReason(OTHER_REASON, "  Broken gate  ", "")).toEqual({ title: "Broken gate", section: "" });
    expect(resolveReason(OTHER_REASON, "  ", "")).toBeNull();
    expect(resolveReason("", "", "")).toBeNull();
    expect(resolveReason("not in list", "", "")).toBeNull();
  });
  it("maps a saved title back to a choice", () => {
    expect(reasonChoiceFor("Fire clearance")).toBe("Fire clearance");
    expect(reasonChoiceFor("Something typed")).toBe(OTHER_REASON);
    expect(citationToForm({ id: "x", regulation_title: "Something typed" }).other).toBe("Something typed");
  });
});

describe("dates", () => {
  it("is the day before, across month and year ends and leap days", () => {
    expect(dayBefore("2027-01-15")).toBe("2027-01-14");
    expect(dayBefore("2027-01-01")).toBe("2026-12-31");
    expect(dayBefore("2028-03-01")).toBe("2028-02-29");
    expect(dayBefore("bad")).toBeNull();
  });
  it("classifies citations", () => {
    expect(citationState({ status: "open", poc_due_date: "2026-12-01" }, "2026-12-22")).toBe("overdue");
    expect(citationState({ status: "open", poc_due_date: "2026-12-29" }, "2026-12-22")).toBe("due_soon");
    expect(citationState({ status: "open", poc_due_date: "2027-02-01" }, "2026-12-22")).toBe("open");
    expect(citationState({ status: "cleared", poc_due_date: "2026-12-01" }, "2026-12-22")).toBe("closed");
    expect(visitSummary([{ deficiencies: [{ status: "open", poc_due_date: "2026-12-01" }, { status: "cleared" }] }], "2026-12-22"))
      .toEqual({ open: 1, overdue: 1, dueSoon: 0 });
  });
});

describe("who sees it", () => {
  it("licensing seats and the overseer see it; everyone else does not", () => {
    for (const r of ["executive_director", "app_manager", "home_director", "compliance_manager", "office_manager", "home_overseer"]) expect(canUseFacilityVisits(r)).toBe(true);
    for (const r of ["caregiver", "accounting_manager", "placement_agent", "resident_services_coordinator", "it_department", "", null]) expect(canUseFacilityVisits(r)).toBe(false);
  });
  it("overseer cannot attach documents or remove citations", () => {
    expect(canAttachVisitDocuments("home_overseer")).toBe(false);
    expect(canRemoveCitation("home_overseer")).toBe(false);
    expect(canAttachVisitDocuments("compliance_manager")).toBe(true);
  });
  it("is on the overseer allow-list and not on the hidden list; deep link opens it", () => {
    expect(OVERSEER_EXISTING_TAB_IDS).toContain("visits");
    expect(OVERSEER_HIDDEN_TAB_IDS).not.toContain("visits");
    expect(parseRepairReviewParams("?facility_id=x&tab=visits").tabId).toBe("visits");
  });
  it("the role list matches the database function's helper", () => {
    expect(MIG).toMatch(/is_facility_licensing_access\(\) or public\.overseer_home_facility_ok\(p_facility\)/);
  });
});

describe("payload", () => {
  it("requires a reason and sends the person and date", () => {
    expect(citationPayload(emptyCitation()).error).toBeTruthy();
    const p = citationPayload({ ...emptyCitation(), violation: "No clearance", choice: "Fire clearance", deficiency_type: "type_b", responsible: "u:u1", poc_due_date: "2027-01-15" });
    expect(p.value).toMatchObject({ regulation_title: "Fire clearance", section_cited: "87202", deficiency_type: "type_b", responsible_user_id: "u1", responsible_staff_id: "", responsible_name: "" });
    const s = citationPayload({ ...emptyCitation(), violation: "No clearance", choice: "Fire clearance", deficiency_type: "type_a", responsible: "s:st1" });
    expect(s.value).toMatchObject({ responsible_user_id: "", responsible_staff_id: "st1", responsible_name: "" });
    // A name typed before the list was narrowed is kept as it was.
    const t = citationPayload({ ...emptyCitation(), violation: "x", choice: OTHER_REASON, other: "x", deficiency_type: "type_a", responsible: "__typed__", responsible_name: "Pat" });
    expect(t.value).toMatchObject({ responsible_user_id: "", responsible_staff_id: "", responsible_name: "Pat" });
  });
});

describe("migration safety text", () => {
  it("revokes public/anon on every definer function and is secure by default", () => {
    for (const fn of ["can_use_facility_visits", "facility_visit_assignable_user", "facility_visit_responsible_candidates", "facility_visit_sync_tasks", "facility_visit_notify_leadership", "facility_visit_save"]) {
      expect(MIG).toMatch(new RegExp(`revoke all on function public\\.${fn}\\([^)]*\\) from public, anon`));
    }
    expect((MIG.match(/security definer/g) || []).length).toBe(6);
    expect((MIG.match(/set search_path = public, pg_temp/g) || []).length).toBe(6);
  });
  it("never writes a person's name, sends no email, and never deletes a visit or task", () => {
    expect(MIG).not.toMatch(/troy/i);
    expect(MIG).not.toMatch(/delete from public\.(task|facility_licensing_visit)\b/);
    expect(MIG).not.toMatch(/drop (table|column)/i);
  });
  it("uses a Pacific date for date_cleared", () => {
    expect(MIG).toMatch(/America\/Los_Angeles/);
    expect(MIG).not.toMatch(/current_date/);
  });
});
