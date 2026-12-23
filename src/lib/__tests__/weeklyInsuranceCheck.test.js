import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  canAccess, canRecordWeeklyInsuranceCheck, WEEKLY_INSURANCE_CHECK_ROLES, WEEKLY_INSURANCE_CHECK_PATH,
} from "@/lib/permissions";
import { buildNavGroups, hideNavPath } from "@/lib/navConfig";
import {
  isWeeklyInsuranceCheckVisible, DEFAULT_VISIBLE_TO, filterWorklist, worklistCounts, worklistWeek,
  buildProofPath, proofExtension, saveBlocker, explainCheckError, LAPSED_NOTE, RECUPERATIVE_ONLY_SOURCE,
  REQUIRED_BOXES, PCP_ANSWERS, missingBoxes, residentTabHref, RESIDENT_TABS, crmCoverageText, crmPcpText, formatDob,
  PCP_FOLLOWUP_NOT_NEEDED_STATUSES, pcpFollowupNotNeeded, pcpFollowupNotNeededText, pcpAnswerHint,
} from "@/lib/weeklyInsuranceCheck";
import { imagesFromClipboard } from "@/lib/clipboardImages";

const root = process.cwd();
const MIGRATION = "supabase/migrations/20261021040047_weekly_insurance_check.sql";
const sql = fs.readFileSync(path.join(root, MIGRATION), "utf8");
const MIGRATION_3B = "supabase/migrations/20261023160843_weekly_insurance_check_checklist_pcp.sql";
const sql3b = fs.readFileSync(path.join(root, MIGRATION_3B), "utf8");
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
    expect(v(null, "rsc@x.test", "resident_services_coordinator")).toBe(false);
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
    { resident_id: "1", resident_name: "Frankie Kestrel", home_name: "#20 Abounding Peace", week_status: "done", week_start: "2026-10-19", due_date: "2026-10-23", is_overdue: false },
    { resident_id: "2", resident_name: "Parker Fairholt", home_name: "#10 Golden Residence", week_status: "not_checked", week_start: "2026-10-19", due_date: "2026-10-23", is_overdue: false, scope_source: RECUPERATIVE_ONLY_SOURCE },
    { resident_id: "3", resident_name: "Ellis Dunmore", home_name: "#10 Golden Residence", week_status: "unable_to_verify", week_start: "2026-10-19", due_date: "2026-10-23", is_overdue: false },
    { resident_id: "4", resident_name: "Wren Elmsworth", home_name: "#27 Legacy", week_status: "reopened", week_start: "2026-10-19", due_date: "2026-10-23", is_overdue: false },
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
  const ALL = Object.fromEntries(REQUIRED_BOXES.map((b) => [b.key, true]));
  const ready = { outcome: "active", hasScreenshot: true, boxes: ALL, pcpAnswer: "matches" };

  it("Verified active stays disabled until a screenshot is attached", () => {
    expect(saveBlocker({ ...ready, hasScreenshot: false })).toMatch(/screenshot/i);
    expect(saveBlocker(ready)).toBeNull();
  });
  it("Verified active stays disabled until EVERY required box is ticked", () => {
    expect(saveBlocker({ ...ready, boxes: {} })).toMatch(/Tick every box first \(5 left\)/);
    for (const b of REQUIRED_BOXES) {
      expect(saveBlocker({ ...ready, boxes: { ...ALL, [b.key]: false } })).toMatch(/1 left/);
    }
    expect(missingBoxes({ ...ALL, box_transaction_line: false })).toEqual([
      REQUIRED_BOXES.find((b) => b.key === "box_transaction_line").label,
    ]);
  });
  it("Verified active needs one PCP answer, and a note unless it matches", () => {
    expect(saveBlocker({ ...ready, pcpAnswer: null })).toMatch(/PCP answer/);
    expect(saveBlocker({ ...ready, pcpAnswer: "maybe" })).toMatch(/PCP answer/);
    for (const a of ["does_not_match", "not_verified"]) {
      expect(saveBlocker({ ...ready, pcpAnswer: a, pcpNote: "  " })).toMatch(/note/i);
      expect(saveBlocker({ ...ready, pcpAnswer: a, pcpNote: "Availity shows Dr Lee" })).toBeNull();
    }
    expect(PCP_ANSWERS.map((a) => a.label)).toEqual([
      "Matches the CRM", "Does not match", "No PCP in CRM / could not verify",
    ]);
  });
  it("Unable to verify needs a screenshot and a note (no checklist)", () => {
    expect(saveBlocker({ outcome: "unable_to_verify", hasScreenshot: true, note: "  " })).toMatch(/note/i);
    expect(saveBlocker({ outcome: "unable_to_verify", hasScreenshot: false, note: "portal down" })).toMatch(/screenshot/i);
    expect(saveBlocker({ outcome: "unable_to_verify", hasScreenshot: true, note: "portal down" })).toBeNull();
  });
  it("Lapsed needs a screenshot and a lapse start date", () => {
    expect(saveBlocker({ outcome: "lapsed", hasScreenshot: false, lapseStartDate: "2026-12-01" })).toMatch(/screenshot/i);
    expect(saveBlocker({ outcome: "lapsed", hasScreenshot: true, lapseStartDate: "" })).toMatch(/date/i);
    expect(saveBlocker({ outcome: "lapsed", hasScreenshot: true, lapseStartDate: "12/01/2026" })).toMatch(/date/i);
    expect(saveBlocker({ outcome: "lapsed", hasScreenshot: true, lapseStartDate: "2026-12-01" })).toBeNull();
    expect(LAPSED_NOTE).toMatch(/does not pause billing/);
    expect(LAPSED_NOTE).toMatch(/30 days after the notice date/);
  });
  it("there is no member ID box", () => {
    expect(REQUIRED_BOXES.map((b) => b.key).join(" ")).not.toMatch(/member/i);
  });
});

describe("checklist matches the database", () => {
  const fn = sql3b.slice(sql3b.indexOf("create or replace function public.record_weekly_insurance_check("));
  const params = [...fn.slice(0, fn.indexOf("returns uuid")).matchAll(/p_(box_[a-z_]+)\s+boolean/g)].map((m) => m[1]);

  it("every REQUIRED_BOXES key is a record_weekly_insurance_check() argument and a table column", () => {
    expect(params.sort()).toEqual(REQUIRED_BOXES.map((b) => b.key).sort());
    for (const b of REQUIRED_BOXES) expect(sql3b).toMatch(new RegExp(`add column if not exists ${b.key}\\s+boolean`));
  });

  it("PCP answers equal the CHECK constraint values", () => {
    const check = sql3b.slice(sql3b.indexOf("weekly_insurance_check_pcp_answer_check\n"));
    const vals = [...check.slice(0, check.indexOf("),")).matchAll(/'([a-z_]+)'/g)].map((m) => m[1]);
    expect(vals.sort()).toEqual(PCP_ANSWERS.map((a) => a.value).sort());
  });

  it("the worklist returns date of birth and Medi-Cal number, and keeps its role check", () => {
    const wl = sql3b.slice(sql3b.indexOf("create or replace function public.get_weekly_insurance_worklist"));
    expect(wl).toMatch(/date_of_birth\s+date/);
    expect(wl).toMatch(/medi_cal_cin\s+text/);
    expect(wl.slice(0, wl.indexOf("return query"))).toMatch(/if not public\.can_record_weekly_insurance_check\(\) then/);
  });

  it("the chase cron is registered inactive and task-reminder-sweep is not touched", () => {
    expect(sql3b).toMatch(/cron\.schedule\('pcp-followup-chase-daily'/);
    expect(sql3b).toMatch(/cron\.alter_job\(v_jobid, active := false\)/);
    // Code only: the header comment names what this file leaves alone.
    const code = sql3b.split("\n").filter((l) => !l.trim().startsWith("--")).join("\n");
    expect(code).not.toMatch(/task-reminder-sweep|task_reminder_sweep/);
    expect(code).not.toMatch(/update public\.coverage_lapse_event|insert into public\.coverage_lapse_event|insurance-verification-daily/);
  });

  it("chase recipients route by role (compliance_manager + care_home_id), never by name or email", () => {
    const fn2 = sql3b.slice(sql3b.indexOf("function public.pcp_chase_recipients"), sql3b.indexOf("function public.weekly_insurance_resident_home"));
    expect(fn2).toMatch(/normalize_role\(fa\.assigned_role\) = 'compliance_manager'/);
    expect(fn2).toMatch(/care_home_id/);
    expect(fn2).not.toMatch(/@|user_email\)? = '/);
  });
});

describe("opening the resident in a new tab", () => {
  it("links to the Insurance and PCP & Transportation tabs by ?tab=", () => {
    expect(residentTabHref(RES, "insurance")).toBe(`/residents/${RES}?tab=insurance`);
    expect(residentTabHref(RES, "pcp")).toBe(`/residents/${RES}?tab=transportation`);
    expect(residentTabHref(null, "pcp")).toBeNull();
    expect(residentTabHref(RES, "billing")).toBeNull();
  });
  it("ResidentDetail has those tab values and reads ?tab on load", () => {
    const rd = read("src/pages/ResidentDetail.jsx");
    for (const v of Object.values(RESIDENT_TABS)) expect(rd).toMatch(new RegExp(`TabsTrigger value="${v}"`));
    expect(rd).toMatch(/searchParams\.get\("tab"\)/);
  });
  it("both links open a new browser tab", () => {
    const row = read("src/components/insurancecheck/CheckRow.jsx");
    expect(row).toMatch(/target="_blank" rel="noopener noreferrer"/);
    expect(row).toMatch(/tab="insurance"/);
    expect(row).toMatch(/tab="pcp"/);
  });
});

describe("what the CRM says", () => {
  it("coverage dates: 9999-12-31 reads as no end date", () => {
    expect(crmCoverageText({ anthem_start_date: "2026-01-01", anthem_end_date: "9999-12-31" })).toBe("01/01/2026 – no end date");
    expect(crmCoverageText({ anthem_start_date: "2026-01-01", anthem_end_date: "2026-12-31" })).toBe("01/01/2026 – 12/31/2026");
    expect(crmCoverageText({})).toBe("No Anthem dates in the CRM");
  });
  it("PCP and DOB", () => {
    expect(crmPcpText({ crm_pcp_name: "Cheema PCP" })).toBe("Cheema PCP");
    expect(crmPcpText({ crm_pcp_status: "override" })).toMatch(/bypass/);
    expect(crmPcpText({ crm_pcp_status: "unknown" })).toBe("No PCP in the CRM");
    expect(formatDob("1950-03-07")).toBe("03/07/1950");
    expect(formatDob(null)).toBe("Not on file");
  });
  it("search also finds a Medi-Cal number", () => {
    expect(filterWorklist([{ resident_id: "1", medi_cal_cin: "91234567A" }, { resident_id: "2" }], { search: "91234567a" })
      .map((r) => r.resident_id)).toEqual(["1"]);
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

  const messages3b = [...sql3b.matchAll(/raise exception '((?:[^']|'')+)'/g)].map((m) => m[1].replace(/''/g, "'"));
  it("found PR 3b's messages", () => {
    expect(messages3b.length).toBeGreaterThanOrEqual(10);
  });
  it.each(messages3b.filter((m) => !NOT_REACHABLE.test(m)))(
    "PR 3b: %s",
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

  it("Lapsed never opens the lapse dialog and never touches billing from this page", () => {
    for (const src of [page, row, api]) {
      expect(src).not.toMatch(/CoverageLapseDialog|BillingProfile|billing_profile/);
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

describe("no PCP follow-up for Medicare / Bypass (migration 20261028235638)", () => {
  const SKIP = "supabase/migrations/20261028235638_pcp_followup_not_needed.sql";
  const skipSql = read(SKIP);
  const fn = skipSql.slice(skipSql.indexOf("create or replace function public.pcp_followup_not_needed("));

  it("the client list equals pcp_followup_not_needed()'s list", () => {
    const list = fn.slice(0, fn.indexOf("$$;")).match(/pcp_status in \(([^)]*)\)/)[1];
    const vals = [...list.matchAll(/'([a-z_]+)'/g)].map((m) => m[1]);
    expect(vals.sort()).toEqual([...PCP_FOLLOWUP_NOT_NEEDED_STATUSES].sort());
    expect(PCP_FOLLOWUP_NOT_NEEDED_STATUSES.sort()).toEqual(["medicare_no_pcp", "override"]);
  });

  it("the new function has no grants and the migration removes no function", () => {
    expect(skipSql).toMatch(/revoke all on function public\.pcp_followup_not_needed\(uuid\) from public, anon, authenticated;/);
    expect(skipSql).not.toMatch(/grant execute on function public\.pcp_followup_not_needed/);
    expect(skipSql).not.toMatch(/\bdrop\b/i);
  });

  it("only Medicare and Bypass rows are skipped", () => {
    expect(pcpFollowupNotNeeded({ crm_pcp_status: "medicare_no_pcp" })).toBe(true);
    expect(pcpFollowupNotNeeded({ crm_pcp_status: "override" })).toBe(true);
    for (const s of ["existing", "cheema", "unknown", null, undefined]) expect(pcpFollowupNotNeeded({ crm_pcp_status: s })).toBe(false);
  });

  it("the row line names the reason", () => {
    expect(pcpFollowupNotNeededText({ crm_pcp_status: "medicare_no_pcp" })).toBe("No PCP follow-up for this resident (Medicare - No PCP required).");
    expect(pcpFollowupNotNeededText({ crm_pcp_status: "override" })).toBe("No PCP follow-up for this resident (Bypass on file).");
    expect(pcpFollowupNotNeededText({ crm_pcp_status: "unknown" })).toBeNull();
  });

  it("the not-verified hint says no task for skipped rows; other hints are unchanged", () => {
    const nv = PCP_ANSWERS.find((a) => a.value === "not_verified");
    const dnm = PCP_ANSWERS.find((a) => a.value === "does_not_match");
    expect(pcpAnswerHint(nv, { crm_pcp_status: "medicare_no_pcp" })).toBe("The check still counts. No follow-up task is created for this resident.");
    expect(pcpAnswerHint(nv, { crm_pcp_status: "unknown" })).toBe(nv.hint);
    expect(pcpAnswerHint(dnm, { crm_pcp_status: "override" })).toBe(dnm.hint);
    expect(pcpAnswerHint(undefined, { crm_pcp_status: "override" })).toBeNull();
  });
});
