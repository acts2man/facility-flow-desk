import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  canAccess, canRecordWeeklyInsuranceCheck, WEEKLY_INSURANCE_CHECK_ROLES, WEEKLY_INSURANCE_CHECK_PATH,
} from "@/lib/permissions";
import { buildNavGroups, hideNavPath } from "@/lib/navConfig";
import {
  isWeeklyInsuranceCheckVisible, DEFAULT_VISIBLE_TO, filterWorklist, worklistCounts, worklistWeek,
  buildProofPath, proofExtension, saveBlocker, explainCheckError, LAPSED_MESSAGE, RECUPERATIVE_ONLY_SOURCE,
} from "@/lib/weeklyInsuranceCheck";
import { imagesFromClipboard } from "@/lib/clipboardImages";

const root = process.cwd();
const MIGRATION = "supabase/migrations/20261021040047_weekly_insurance_check.sql";
const sql = fs.readFileSync(path.join(root, MIGRATION), "utf8");
const read = (p) => fs.readFileSync(path.join(root, p), "utf8");

const UUID = "11111111-2222-4333-8444-555555555555";
const RES = "027fb739-2ee6-45e5-80b9-c69c65991b16";

describe("role gate matches the database", () => {
  it("client role list equals can_record_weekly_insurance_check()'s array", () => {
    const fn = sql.slice(sql.indexOf("function public.can_record_weekly_insurance_check"));
    const arr = fn.slice(fn.indexOf("any (array["), fn.indexOf("])"));
    const sqlRoles = [...arr.matchAll(/'([a-z_]+)'/g)].map((m) => m[1]).sort();
    expect(sqlRoles).toEqual([...WEEKLY_INSURANCE_CHECK_ROLES].sort());
  });

  it("route: the five roles only, by primary role", () => {
    for (const r of WEEKLY_INSURANCE_CHECK_ROLES) {
      expect(canAccess(r, "user", WEEKLY_INSURANCE_CHECK_PATH)).toBe(true);
    }
    for (const r of ["home_director", "compliance_manager", "placement_agent", "caregiver", "it_department", undefined]) {
      expect(canAccess(r, "user", WEEKLY_INSURANCE_CHECK_PATH)).toBe(false);
    }
    // additional roles and platform admin don't widen it
    expect(canAccess("placement_agent", "admin", WEEKLY_INSURANCE_CHECK_PATH, ["resident_services_coordinator"])).toBe(false);
    expect(canAccess("home_director", "user", "/Weekly-Insurance-Check/")).toBe(false);
  });
});

describe("sidebar entry", () => {
  const compliance = (groups) => groups.find((g) => g.label === "Compliance")?.items.map((i) => i.label) || [];

  it("sits directly under Compliance Queue for an allowed role", () => {
    const labels = compliance(buildNavGroups("resident_services_coordinator", "user", [], []));
    const i = labels.indexOf("Compliance Queue");
    expect(i).toBeGreaterThanOrEqual(0);
    expect(labels[i + 1]).toBe("Weekly Insurance Check");
  });

  it("never shows for a refused role, even with a Compliance tab grant", () => {
    for (const r of ["home_director", "compliance_manager", "placement_agent"]) {
      const all = buildNavGroups(r, "user", [], ["Compliance"]).flatMap((g) => g.items);
      expect(all.some((it) => it.path === WEEKLY_INSURANCE_CHECK_PATH)).toBe(false);
    }
  });

  it("hideNavPath removes it (launch switch off) and keeps the rest of the group", () => {
    const groups = hideNavPath(buildNavGroups("executive_director", "admin", [], []), WEEKLY_INSURANCE_CHECK_PATH);
    expect(groups.flatMap((g) => g.items).some((it) => it.path === WEEKLY_INSURANCE_CHECK_PATH)).toBe(false);
    expect(compliance(groups)).toContain("Compliance Queue");
  });
});

describe("launch switch (app_config weekly_insurance_check_visible_to)", () => {
  const v = (configValue, email, functionalRole = "app_manager") =>
    isWeeklyInsuranceCheckVisible({ configValue, email, functionalRole });

  it("missing key → default list: Troy and Nina only", () => {
    expect(DEFAULT_VISIBLE_TO).toBe("troy@reputationguardians.net,ninaj1984@gmail.com");
    expect(v(null, "troy@reputationguardians.net")).toBe(true);
    expect(v(undefined, "NinaJ1984@gmail.com", "executive_director")).toBe(true);
    expect(v(null, "sophi.3c09@gmail.com", "resident_services_coordinator")).toBe(false);
  });

  it("a listed value is trimmed and case-insensitive", () => {
    expect(v(" a@x.com , B@Y.com ", "b@y.com", "office_manager")).toBe(true);
    expect(v("a@x.com", "c@x.com")).toBe(false);
    expect(v("", "troy@reputationguardians.net")).toBe(false);
    expect(v("a@x.com", "")).toBe(false);
  });

  it('"all" opens it to every allowed role, never to other roles', () => {
    expect(v("all", "anyone@x.com", "accounting_manager")).toBe(true);
    expect(v(" ALL ", "anyone@x.com", "resident_services_coordinator")).toBe(true);
    expect(v("all", "anyone@x.com", "home_director")).toBe(false);
    expect(v("troy@reputationguardians.net", "troy@reputationguardians.net", "home_director")).toBe(false);
  });
});

describe("worklist helpers", () => {
  const rows = [
    { resident_id: "1", resident_name: "Ann Webb", home_name: "#20 Abounding Peace", week_status: "done", week_start: "2026-10-19", due_date: "2026-10-23", is_overdue: false },
    { resident_id: "2", resident_name: "Craig Devine", home_name: "#10 Golden Residence", week_status: "not_checked", week_start: "2026-10-19", due_date: "2026-10-23", is_overdue: false, scope_source: RECUPERATIVE_ONLY_SOURCE },
    { resident_id: "3", resident_name: "Robert Single", home_name: "#10 Golden Residence", week_status: "unable_to_verify", week_start: "2026-10-19", due_date: "2026-10-23", is_overdue: false },
    { resident_id: "4", resident_name: "Mark Feister", home_name: "#27 Legacy", week_status: "reopened", week_start: "2026-10-19", due_date: "2026-10-23", is_overdue: false },
  ];

  it("counts", () => {
    expect(worklistCounts(rows)).toEqual({ total: 4, done: 1, open: 3, unable: 1, reopened: 1 });
    expect(worklistCounts(null)).toEqual({ total: 0, done: 0, open: 0, unable: 0, reopened: 0 });
  });

  it("filters by status and searches name or home", () => {
    expect(filterWorklist(rows, { status: "done" }).map((r) => r.resident_id)).toEqual(["1"]);
    expect(filterWorklist(rows, { status: "reopened" }).map((r) => r.resident_id)).toEqual(["4"]);
    expect(filterWorklist(rows, { search: "golden" }).map((r) => r.resident_id)).toEqual(["2", "3"]);
    expect(filterWorklist(rows, { status: "not_checked", search: "golden" }).map((r) => r.resident_id)).toEqual(["2"]);
    expect(filterWorklist(rows, { search: "#27" }).map((r) => r.resident_id)).toEqual(["4"]);
  });

  it("the week comes from the server rows", () => {
    expect(worklistWeek(rows)).toEqual({ weekStart: "2026-10-19", dueDate: "2026-10-23", overdue: false });
    expect(worklistWeek([])).toBeNull();
  });
});

describe("screenshot path", () => {
  it("matches the bucket policy and record_weekly_insurance_check()'s pattern", () => {
    const p = buildProofPath({ weekStart: "2026-10-19", residentId: RES, uuid: UUID, mimeType: "image/png" });
    expect(p).toBe(`2026-10-19/${RES}/${UUID}.png`);
    // the storage insert policy's regex, copied from the migration
    const m = sql.match(/name ~ '([^']+)'/);
    expect(m).toBeTruthy();
    expect(new RegExp(m[1]).test(p)).toBe(true);
    expect(buildProofPath({ weekStart: "2026-10-19", residentId: RES, uuid: UUID, mimeType: "image/jpeg" })).toMatch(/\.jpg$/);
    expect(buildProofPath({ weekStart: "2026-10-19", residentId: RES, uuid: UUID, mimeType: "image/webp" })).toMatch(/\.webp$/);
  });

  it("refuses other types and missing parts", () => {
    expect(proofExtension("image/gif")).toBeNull();
    expect(buildProofPath({ weekStart: "2026-10-19", residentId: RES, uuid: UUID, mimeType: "image/gif" })).toBeNull();
    expect(buildProofPath({ weekStart: null, residentId: RES, uuid: UUID, mimeType: "image/png" })).toBeNull();
  });
});

describe("Save button rules", () => {
  it("Verified active stays disabled until a screenshot is attached", () => {
    expect(saveBlocker({ outcome: "active", hasScreenshot: false })).toMatch(/screenshot/i);
    expect(saveBlocker({ outcome: "active", hasScreenshot: true })).toBeNull();
  });
  it("Unable to verify needs a screenshot and a note", () => {
    expect(saveBlocker({ outcome: "unable_to_verify", hasScreenshot: true, note: "  " })).toMatch(/note/i);
    expect(saveBlocker({ outcome: "unable_to_verify", hasScreenshot: false, note: "portal down" })).toMatch(/screenshot/i);
    expect(saveBlocker({ outcome: "unable_to_verify", hasScreenshot: true, note: "portal down" })).toBeNull();
  });
  it("Lapsed never saves from this page", () => {
    expect(saveBlocker({ outcome: "lapsed", hasScreenshot: true, note: "x" })).toBe("lapsed");
    expect(LAPSED_MESSAGE).toMatch(/Insurance tab/);
    expect(LAPSED_MESSAGE).toMatch(/Mark Coverage Lapsed/);
  });
});

describe("plain-language errors cover every refusal the database can raise", () => {
  const messages = [...sql.matchAll(/raise exception '((?:[^']|'')+)'/g)].map((m) => m[1].replace(/''/g, "'"));

  it("found the migration's messages", () => {
    expect(messages.length).toBeGreaterThanOrEqual(15);
  });

  // Excluded: messages this page cannot trigger. The week and outcome values
  // come from fixed UI choices, and the three lapse-link refusals need a
  // lapse_event_id, which this page never sends (Lapsed is not recorded here
  // until the lapse rules land). Wire them when Lapsed is connected.
  const NOT_REACHABLE = /week_start must be a Monday|Check not found|Outcome must be|Result must be|coverage lapse|Lapsed needs/;
  it.each(messages.filter((m) => !NOT_REACHABLE.test(m)))(
    "%s",
    (m) => {
      expect(explainCheckError({ message: m.replace(/%/g, "x") })).not.toMatch(/^Something went wrong/);
    },
  );

  it("the four the request names", () => {
    expect(explainCheckError({ message: "This resident has already been checked this week.", code: "23505" })).toMatch(/already checked/);
    expect(explainCheckError({ message: "That screenshot is already attached to another check.", code: "23505" })).toMatch(/already used/);
    expect(explainCheckError({ message: "This resident is not on the Weekly Insurance Check list.", code: "22023" })).toMatch(/no longer on this week/);
    expect(explainCheckError({ message: "Only Resident Services, executives, the office manager or accounting may record a weekly insurance check.", code: "42501" })).toMatch(/permission/);
  });

  it("storage refusals", () => {
    expect(explainCheckError({ message: "new row violates row-level security policy", statusCode: "403" })).toMatch(/permission/);
    expect(explainCheckError({ message: "The object exceeded the maximum allowed size", statusCode: "413" })).toMatch(/too big/);
    expect(explainCheckError({ message: "mime type image/gif is not supported" })).toMatch(/PNG, JPEG or WebP/);
  });

  it("unknown errors still say something", () => {
    expect(explainCheckError({ message: "boom" })).toBe("Something went wrong: boom");
    expect(explainCheckError(null)).toBe("Something went wrong. Try again.");
  });
});

describe("pasted screenshots", () => {
  const item = (kind, type, blob) => ({ kind, type, getAsFile: () => blob });

  it("only image items become files, named screenshot-<ts>.png", () => {
    const png = new Blob(["x"], { type: "image/png" });
    const files = imagesFromClipboard({ items: [item("string", "text/plain", null), item("file", "image/png", png)] }, 42);
    expect(files).toHaveLength(1);
    expect(files[0].name).toBe("screenshot-42.png");
    expect(files[0].type).toBe("image/png");
  });

  it("no clipboard / no images → empty", () => {
    expect(imagesFromClipboard(null)).toEqual([]);
    expect(imagesFromClipboard({ items: [item("file", "application/pdf", new Blob(["x"]))] })).toEqual([]);
  });
});

describe("guard rails in the source", () => {
  const page = read("src/pages/WeeklyInsuranceCheck.jsx");
  const row = read("src/components/insurancecheck/CheckRow.jsx");
  const api = read("src/lib/weeklyInsuranceCheckApi.js");

  it("Lapsed never opens the lapse dialog or writes a lapse from this page", () => {
    for (const src of [page, row, api]) {
      expect(src).not.toMatch(/CoverageLapseDialog|CoverageLapseEvent|coverage_lapse_event|billing_profile/);
    }
  });

  it("checks are written only through the database functions, never a direct table write", () => {
    expect(api).not.toMatch(/\.(insert|update|upsert|delete)\(/);
    expect(api).toMatch(/rpc\("record_weekly_insurance_check"/);
    expect(api).toMatch(/rpc\("mark_spot_check"/);
  });

  it("screenshots are shown only through signed URLs (no public URL)", () => {
    expect(api).toMatch(/createSignedUrl/);
    expect(api + page + row).not.toMatch(/getPublicUrl/);
  });

  it("the intake queue files are untouched by this feature", () => {
    for (const f of ["src/pages/IntakeQueue.jsx", "src/hooks/useIntakeQueue.js", "src/lib/computeIntakeChecklist.js"]) {
      if (fs.existsSync(path.join(root, f))) expect(read(f)).not.toMatch(/weekly.?insurance/i);
    }
  });

  it("the role list stays primary-role only (no additional_roles in the gate)", () => {
    expect(canRecordWeeklyInsuranceCheck("resident_services_coordinator")).toBe(true);
    expect(canRecordWeeklyInsuranceCheck("compliance_manager")).toBe(false);
  });
});
