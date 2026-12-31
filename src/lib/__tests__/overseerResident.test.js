import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { canAccess } from "@/lib/permissions";
import { canAccessNoteType } from "@/lib/permissions";
import { visibleNoteTypes, writableNoteTypes } from "@/lib/notesAccess";
import {
  isOverseerResidentViewer, OVERSEER_RESIDENT_TABS, OVERSEER_BLOCKED_TABS, overseerTabOrDefault, overseerNoteTypes,
  overseerResidentHomeId, overseerResidentAccess, filterResidentsForOverseer, overseerInsuranceRows, overseerHoldAction, overseerSsnMask, overseerSsnBlocker,
  OVERSEER_INSURANCE_FIELDS, OVERSEER_OVERVIEW_EDITABLE, OVERSEER_OVERVIEW_READONLY,
} from "@/lib/overseerResident";
import { isLimitedResidentViewer, LIMITED_RESIDENT_TABS } from "@/lib/limitedResidentView";

// comments are stripped so a comment naming a forbidden feature is not mistaken for the feature
const strip = (p) => readFileSync(p, "utf8").split("\n").filter(l => !l.trim().startsWith("//") && !l.trim().startsWith("*") && !l.trim().startsWith("/*")).join("\n");
const view = strip("src/components/residents/OverseerResidentView.jsx");
const page = readFileSync("src/pages/ResidentDetail.jsx", "utf8");
const listPage = readFileSync("src/pages/Residents.jsx", "utf8");
const faceSheet = readFileSync("src/pages/ResidentFaceSheet.jsx", "utf8");
const overview = readFileSync("src/components/residents/ResidentOverviewCard.jsx", "utf8");

describe("who", () => {
  it("only the primary functional role home_overseer", () => {
    expect(isOverseerResidentViewer("home_overseer")).toBe(true);
    for (const r of ["home_admin", "caregiver", "home_director", "app_manager", null, undefined, ""]) expect(isOverseerResidentViewer(r)).toBe(false);
  });
  it("the limited view for caregiver-type seats is unchanged and does not include her", () => {
    expect(isLimitedResidentViewer("home_overseer", "user")).toBe(false);
    expect([...LIMITED_RESIDENT_TABS].sort()).toEqual(["alerts", "assessments", "contacts", "mar", "notes", "tasks", "transportation"]);
  });
});

describe("routes (permissions.js)", () => {
  it("she can open the list, one profile and its face sheet", () => {
    expect(canAccess("home_overseer", "user", "/residents")).toBe(true);
    expect(canAccess("home_overseer", "user", "/residents/abc-123")).toBe(true);
    expect(canAccess("home_overseer", "user", "/residents/abc-123/face-sheet")).toBe(true);
  });
  it("and still not billing, finance or other resident pages", () => {
    for (const p of ["/billing-profiles", "/receipts-review", "/bank-import", "/assignments", "/residents-on-hold", "/pipeline"]) {
      expect(canAccess("home_overseer", "user", p)).toBe(false);
    }
  });
  it("other roles are unchanged (caregiver still cannot open the list or the face sheet)", () => {
    expect(canAccess("caregiver", "user", "/residents")).toBe(false);
    expect(canAccess("caregiver", "user", "/residents/abc/face-sheet")).toBe(false);
    expect(canAccess("home_admin", "user", "/residents")).toBe(false);
    expect(canAccess("caregiver", "user", "/residents/abc")).toBe(true);
  });
});

describe("tabs", () => {
  it("exactly the thirteen, in order", () => {
    expect(OVERSEER_RESIDENT_TABS).toEqual([
      "notes", "mar", "assessments", "compliance", "documents", "contacts", "alerts", "tasks", "insurance", "transportation", "incidents", "holds", "history",
    ]);
  });
  it.each([...OVERSEER_BLOCKED_TABS, "nope", "", undefined, null])("?tab=%s falls back to notes (deep link is impossible)", (t) => {
    expect(overseerTabOrDefault(t)).toBe("notes");
  });
  it.each(OVERSEER_RESIDENT_TABS)("?tab=%s is honoured", (t) => { expect(overseerTabOrDefault(t)).toBe(t); });
  it("the view mounts no billing / income / communications tab and no staff-only dialog or header", () => {
    for (const bad of ["ResidentBillingTab", "IncomeTab", "ResidentCommunicationsTab", "BillingProfile", "Invoice", "TransferDialog",
      "ReactivateResidentDialog", "ResidentEditDialog", "ResidentStickyHeader", "components/residents/InsuranceTab", "components/compliance/ComplianceTab", "ResidentDocumentsTab"]) {
      expect(view.includes(bad)).toBe(false);
    }
  });
  it("renders no Transfer, Mark Vacating or status editing control (Place on Hold / Update Hold / Mark Returned are allowed, below)", () => {
    for (const bad of ["Transfer", "Vacating", "Reactivate", "Trash2", "Change Photo", "status:"]) {
      expect(view.includes(bad)).toBe(false);
    }
  });
  it("Discharge shows only through the shared pop-up, in its overseer mode (owner decisions 2026-12-31)", () => {
    expect(view).toContain("@/components/residents/DischargeDialog");
    expect(view).toMatch(/<DischargeDialog isOverseer /);
    expect(view).toMatch(/canDischarge && \(/);
    expect(view).not.toContain("discharge_resident");
  });
  it("the only edit (Pencil) control and the only 'update' mode are the shared Update Hold button (Troy 2026-12-03)", () => {
    expect((view.match(/<Pencil /g) || []).length).toBe(1);
    expect(view).toMatch(/<Pencil [^>]*\/>Update Hold/);
    expect((view.match(/"update"/g) || []).length).toBe(1);
    expect(view).toMatch(/setHoldDialogMode\("update"\)/);
  });
  it("the Face Sheet button shows", () => { expect(view).toContain("Face Sheet"); expect(view).toContain("/face-sheet"); });
  it("placeholder tabs come from Builder C's components", () => {
    for (const c of ["OverseerComplianceTab", "OverseerDocumentsTab", "OverseerContactsTab"]) {
      expect(view).toContain(`@/components/overseer/resident/${c}`);
    }
    // PR A (Troy 2026-12-03): the PCP & Transportation tab is the staff tab, not a second copy.
    expect(view).toContain("@/components/residents/TransportationTab");
    expect(view).not.toContain("OverseerTransportTab");
  });
  it("assessments, alerts and tasks are wrapped read-only", () => {
    expect(view).toContain("<ReadOnly><AssessmentsTab");
    expect(view).toContain("<ReadOnly><ResidentAlertsTab");
    expect(view).toContain("<ReadOnly><ResidentTasksTab");
    expect(view).toContain("<fieldset disabled");
    expect(view).toContain("[&_button]:hidden");
  });
});

describe("notes: care only", () => {
  it("the permission matrix gives her care and nothing else (read and write)", () => {
    expect(visibleNoteTypes("home_overseer")).toEqual(["care"]);
    expect(writableNoteTypes("home_overseer")).toEqual(["care"]);
    expect(canAccessNoteType("home_overseer", "billing")).toBe(false);
  });
  it("overseerNoteTypes keeps only care", () => {
    expect(overseerNoteTypes(["care", "billing", "admin", "clinical"])).toEqual(["care"]);
  });
  it("the view writes only a care note, once", () => {
    expect(view).toContain("OVERSEER_NOTE_TYPE");
    expect(view.match(/note_type/g).length).toBe(1);
  });
});

describe("own homes, active residents only", () => {
  const bedMap = { b1: { room_id: "r1" }, b2: { room_id: "r2" } };
  const roomMap = { r1: { facility_id: "H1" }, r2: { facility_id: "H2" } };
  const act = (bed) => [{ status: "active", bed_id: bed }];
  const ok = (o) => overseerResidentAccess({
    resident: { status: "active" }, assignments: act("b1"), bedMap, roomMap, allowedFacilityIds: ["H1"], ...o,
  });
  it("home is the ACTIVE assignment's home only", () => {
    expect(overseerResidentHomeId(act("b1"), bedMap, roomMap)).toBe("H1");
    expect(overseerResidentHomeId([{ status: "ended", bed_id: "b1", start_date: "2026-01-01" }], bedMap, roomMap)).toBe(null);
    expect(overseerResidentHomeId([], bedMap, roomMap)).toBe(null);
  });
  it("active in her home: allowed", () => { expect(ok({}).ok).toBe(true); });
  it("active in another home: refused", () => { expect(ok({ assignments: act("b2") })).toEqual({ ok: false, reason: "other_home" }); });
  it("no homes at all: refused", () => { expect(ok({ allowedFacilityIds: [] }).ok).toBe(false); expect(ok({ allowedFacilityIds: null }).ok).toBe(false); });
  it("only an ended assignment in her home: refused (not active there)", () => {
    expect(ok({ assignments: [{ status: "ended", bed_id: "b1" }] })).toEqual({ ok: false, reason: "no_home" });
  });
  it("a discharged resident is refused even at her home", () => {
    expect(ok({ resident: { status: "discharged" } })).toEqual({ ok: false, reason: "former_resident" });
  });
  it("the view uses the shared facility-access source and the denied text", () => {
    expect(view).toContain("useFacilityAccess");
    expect(view).toContain("OVERSEER_DENIED_TEXT");
  });
});

describe("residents list scoped to her homes", () => {
  const rs = [
    { id: "a", status: "active" }, { id: "b", status: "active" }, { id: "c", status: "discharged" }, { id: "d", status: "active" },
  ];
  const home = { a: "H1", b: "H2", c: "H1", d: null };
  it("keeps only current residents active in her homes", () => {
    expect(filterResidentsForOverseer(rs, (id) => home[id], ["H1"]).map(r => r.id)).toEqual(["a"]);
    expect(filterResidentsForOverseer(rs, (id) => home[id], ["H1", "H2"]).map(r => r.id)).toEqual(["a", "b"]);
  });
  it("no homes means an empty list, never everyone", () => {
    expect(filterResidentsForOverseer(rs, (id) => home[id], [])).toEqual([]);
    expect(filterResidentsForOverseer(rs, (id) => home[id], null)).toEqual([]);
  });
  it("the Residents page applies the filter and hides add / edit / delete / reactivate for her", () => {
    expect(listPage).toContain("filterResidentsForOverseer(");
    expect(listPage).toContain("useFacilityAccess");
    expect(listPage).toContain("{!isOverseer && <Button onClick={openNew}");
    expect(listPage).toContain("{!isOverseer && <TableCell>");
  });
});

describe("insurance: view only, SSN last four only (TKT-01083)", () => {
  const row = {
    id: "p1", policy_name: "Plan A", insurance_start_date: "2026-01-01", insurance_expiration_date: "2026-12-31", is_primary: true,
    status: "active", policy_number: "N1", case_number: "C1", mailing_address: "1 Main St",
    ssn_encrypted: "SECRET", ssn_last4: "1234", notes: "private", resident_id: "r",
  };
  it("returns the whitelisted columns plus last four and has_ssn, never the stored number", () => {
    const [out] = overseerInsuranceRows([row]);
    expect(Object.keys(out).sort()).toEqual(["id", ...OVERSEER_INSURANCE_FIELDS, "ssn_last4", "has_ssn"].sort());
    expect(out.ssn_last4).toBe("1234");
    expect(out.has_ssn).toBe(true);
    expect(JSON.stringify(out)).not.toMatch(/SECRET|private|encrypted/);
    expect(overseerSsnMask(out)).toBe("●●●-●●-1234");
  });
  it("no number saved: offers Add; a stored number with no last four is never offered Add", () => {
    const [none] = overseerInsuranceRows([{ ...row, ssn_encrypted: null, ssn_last4: null }]);
    expect(none.has_ssn).toBe(false);
    expect(overseerSsnMask(none)).toBeNull();
    const [hidden] = overseerInsuranceRows([{ ...row, ssn_last4: null }]);
    expect(hidden.has_ssn).toBe(true);
    expect(overseerSsnMask(hidden)).toBe("Saved (last four not on file)");
  });
  it("Save needs exactly 9 digits", () => {
    expect(overseerSsnBlocker("")).toMatch(/9-digit/);
    expect(overseerSsnBlocker("12345")).toMatch(/5 typed/);
    expect(overseerSsnBlocker("123-45-6789")).toBeNull();
  });
  it("the view has no reveal, no full-number field and no direct insurance write", () => {
    expect(view).not.toMatch(/SSNField|reveal|ssn_encrypted|revealSSN|editSSN/i);
    expect(view).not.toMatch(/InsurancePolicy\.(create|update|delete)/);
    expect(view).toContain("overseerInsuranceRows");
    expect(view).toContain("overseerAddResidentSsn");
  });
  it("the add function: overseer only, her homes, only when none saved, last four back, anon revoked", () => {
    const sql = readFileSync("supabase/migrations/20270103060500_overseer_add_resident_ssn.sql", "utf8");
    expect(sql).toMatch(/overseer__is_overseer\(\)/);
    expect(sql).toMatch(/overseer_can_access_resident\(v_resident::text\)/);
    expect(sql).toMatch(/'already_set'/);
    expect(sql).toMatch(/jsonb_build_object\('success', true, 'last4', right\(v_clean, 4\)\)/);
    expect(sql).toMatch(/revoke all on function public\.overseer_add_resident_ssn\(uuid, text\) from anon/);
    expect(sql).not.toMatch(/return[^;]*v_clean\b(?!, 4)/);
  });
});

describe("assignment history shows no rate", () => {
  it("uses the existing history table, whose columns are facility, room, bed, dates, status", () => {
    const t = readFileSync("src/components/residents/AssignmentHistory.jsx", "utf8");
    expect(t).not.toMatch(/rate_|amount|monthly|rent/i);
    expect(view).toContain("<AssignmentHistory");
    expect(view).not.toContain("StayHistorySection");
  });
});

describe("overview card in overseer mode", () => {
  it("declares what she may and may not edit", () => {
    expect(OVERSEER_OVERVIEW_EDITABLE).toEqual(["responsible_party", "care_navigator", "case_worker", "health_flags"]);
    expect(OVERSEER_OVERVIEW_READONLY).toEqual(["medi_cal_cin", "billing_flags"]);
  });
  it("the view passes overseer mode and no billing profile (so no payer or dollar)", () => {
    expect(view).toContain("overseer\n");
    expect(view).not.toContain("activeBillingProfile");
  });
  it("the card hides the CIN edit controls and refuses a CIN save in overseer mode", () => {
    expect(overview).toContain("if (overseer) return;");
    expect(overview).toContain("{!overseer && (\n                  <button onClick={() => { setCINValue");
    expect(overview).toContain("{!resident.medi_cal_cin && !overseer && (");
  });
  it("the card keeps DOB, billing flags read-only, and the three editable sections", () => {
    expect(overview).toContain('label="Date of Birth"');
    expect(overview).toContain('<BillingFlagsSection residentId={resident.id} variant="compact"');
    for (const c of ["HealthFlagsSection", "MasterCareNavigatorCard", "CaseWorkerCard"]) expect(overview).toContain(`<${c} `);
    expect(overview).toContain("setEditRPOpen(true)");
  });
});

describe("wiring", () => {
  it("ResidentDetail chooses the overseer view before the limited view, and keeps the limited line", () => {
    expect(page).toContain("if (isOverseerResidentViewer(functionalRole)) return <OverseerResidentView />;");
    expect(page.indexOf("isOverseerResidentViewer(functionalRole)")).toBeLessThan(page.indexOf("isLimitedResidentViewer(functionalRole, user?.role"));
    expect(page).toContain("isLimitedResidentViewer(functionalRole, user?.role, additionalRoles, tabAccess)");
  });
  it("the face sheet checks her home and neither renders nor audits when denied", () => {
    expect(faceSheet).toContain("isOverseerResidentViewer(functionalRole)");
    expect(faceSheet).toContain("if (overseerPending || overseerDenied) return;");
    expect(faceSheet).toContain("OVERSEER_DENIED_TEXT");
  });
});

// Holds (Troy, 2026-12-03): one source of truth. The overseer page reuses the staff page's HoldEventDialog and buttons.
describe("overseer holds reuse the staff hold dialog", () => {
  const ok = { ok: true };
  const active = { id: "h1", status: "active" };
  it("Place on Hold for a current resident in her home with no active hold", () => {
    expect(overseerHoldAction({ functionalRole: "home_overseer", access: ok, resident: { status: "active" }, activeHoldEvent: null })).toBe("place");
  });
  it("Mark Returned when a hold is active", () => {
    expect(overseerHoldAction({ functionalRole: "home_overseer", access: ok, resident: { status: "active" }, activeHoldEvent: active })).toBe("return");
  });
  it("nothing for a resident outside her homes, an unplaced resident, or a former resident", () => {
    for (const reason of ["other_home", "no_home", "former_resident"]) {
      expect(overseerHoldAction({ functionalRole: "home_overseer", access: { ok: false, reason }, resident: { status: "active" }, activeHoldEvent: active })).toBe(null);
    }
    expect(overseerHoldAction({ functionalRole: "home_overseer", access: ok, resident: { status: "discharged" }, activeHoldEvent: null })).toBe(null);
  });
  it.each(["executive_director", "home_director", "caregiver", "accounting_manager", null, undefined])("nothing for role %s (only the overseer page uses this rule)", (r) => {
    expect(overseerHoldAction({ functionalRole: r, access: ok, resident: { status: "active" }, activeHoldEvent: null })).toBe(null);
  });
  it("the view mounts the SAME HoldEventDialog as ResidentDetail, never a second hold form", () => {
    expect(view).toContain('import HoldEventDialog from "@/components/billing/HoldEventDialog.jsx"');
    expect(page).toContain('import HoldEventDialog from "@/components/billing/HoldEventDialog.jsx"');
    expect(view).not.toMatch(/ResidentHoldEvent\.(create|update)/);
    expect(view).toContain('queryKey: ["hold-events", id]');
    expect(page).toContain('queryKey: ["hold-events", id]');
    expect(view).toContain("billingProfiles={overseerPayerProfiles}"); // payer facts via the two read-only functions (2026-12-04)
  });
  it("the discharge override stays out of her reach: home_overseer is not in the dialog's canOverride list", () => {
    const dialog = readFileSync("src/components/billing/HoldEventDialog.jsx", "utf8");
    const line = dialog.split("\n").find((l) => l.includes("const canOverride ="));
    expect(line).toBeTruthy();
    expect(line).not.toContain("home_overseer");
  });
});
