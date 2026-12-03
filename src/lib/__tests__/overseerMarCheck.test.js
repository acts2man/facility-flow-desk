import { describe, it, expect, afterEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  STATUS_ORDER, STATUS_LABELS, capitalizeFirst, mondayOf, mergeAnswer, answersToArray, answersFromServer, missingCodes,
  canSubmit, counts, submitSummary, parseDays, statusFromDays, DAYS_MET_AT, DAYS_ATTENTION_AT, DAYS_MAX,
} from "@/components/overseer/marcheck/marCheckLogic";
import {
  setMarCheckTransport, marCheckItemsList, marCheckStart, marCheckSave, marCheckSubmit, normalizeError,
} from "@/lib/overseerMarCheckApi";
import { createMarCheckStub, MAR_QUESTIONS } from "@/lib/__fixtures__/marcheckStubTransport";

afterEach(() => setMarCheckTransport(null));
const ROOT = process.cwd();
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");

describe("labels and rules", () => {
  it("stored answers keep their names; the screen says Yes / Needs attention / No", () => {
    expect(STATUS_ORDER).toEqual(["met", "needs_attention", "not_met"]);
    expect(STATUS_LABELS).toEqual({ met: "Yes", needs_attention: "Needs attention", not_met: "No" });
  });
  it("capitalises only the first letter of the owner's wording", () => {
    expect(capitalizeFirst("what is on-site matches the med list")).toBe("What is on-site matches the med list");
    expect(capitalizeFirst("")).toBe("");
  });
  it("finds the Monday of any date (calendar math)", () => {
    expect(mondayOf("2026-12-02")).toBe("2026-11-30");
    expect(mondayOf("2026-11-30")).toBe("2026-11-30");
    expect(mondayOf("2026-12-06")).toBe("2026-11-30"); // Sunday
    expect(mondayOf("2027-01-01")).toBe("2026-12-28"); // across a year end
  });
  it("answers: merge, save payload only for answered rows, submit waits for all five", () => {
    const items = MAR_QUESTIONS.map(([code]) => ({ code }));
    let a = {};
    a = mergeAnswer(a, "MAR1", { note: "only a note" });
    expect(answersToArray(a)).toEqual([]); // a note with no answer is not sent
    a = mergeAnswer(a, "MAR1", { status: "met" });
    expect(answersToArray(a)).toEqual([{ item_code: "MAR1", status: "met", note: "only a note" }]);
    expect(missingCodes(items, a)).toEqual(["MAR2", "MAR3", "MAR4", "MAR5"]);
    expect(canSubmit(items, a)).toBe(false);
    for (const c of ["MAR2", "MAR3", "MAR4", "MAR5"]) a = mergeAnswer(a, c, { status: c === "MAR3" ? "not_met" : "met" });
    expect(canSubmit(items, a)).toBe(true);
    expect(counts(items, a)).toEqual({ total: 5, answered: 5, flagged: 1 });
    expect(answersFromServer([{ item_code: "MAR2", status: "met", note: null }])).toEqual({ MAR2: { status: "met", note: "" } });
  });
  it("submit sentences", () => {
    expect(submitSummary({ ok: true, tasks_created: 0, already_submitted: false })).toMatch(/no tasks were added/);
    expect(submitSummary({ ok: true, tasks_created: 1, tasks: [{ due_date: "2026-12-10" }] })).toBe("Submitted. 1 task was added to your list. Due Thu, Dec 10.");
    expect(submitSummary({ ok: true, tasks_created: 3, tasks: [] })).toMatch(/3 tasks were added/);
    expect(submitSummary({ ok: true, practice: true, tasks: [{}, {}] })).toMatch(/Practice only.*Nothing was created/);
    expect(submitSummary({ ok: true, already_submitted: true })).toMatch(/already submitted/);
    expect(submitSummary({ ok: false })).toBe("");
  });
});

describe("api against the contract-shaped stub", () => {
  it("lists the five questions exactly as the owner worded them", async () => {
    const { transport } = createMarCheckStub();
    setMarCheckTransport(transport);
    const r = await marCheckItemsList();
    expect(r.ok).toBe(true);
    expect(r.items.map((i) => i.question_text)).toEqual([
      "what is on-site matches the med list",
      "quantity left matches the dosage that should remain",
      "nothing is expired",
      "old prescriptions are disposed of",
      "Fewest days of supply left on any medication in this home",
    ]);
  });
  it("sends the contract's argument names", async () => {
    const { transport, state } = createMarCheckStub();
    setMarCheckTransport(transport);
    await marCheckStart("fac", "2026-11-30", "key");
    await marCheckSave("id", [{ item_code: "MAR1", status: "met", note: null }]);
    await marCheckSubmit("id");
    expect(state.calls.map((c) => [c.name, Object.keys(c.args).sort()])).toEqual([
      ["mar_check_start", ["p_client_key", "p_facility_id", "p_week_start"]],
      ["mar_check_save", ["p_answers", "p_mar_check_id"]],
      ["mar_check_submit", ["p_mar_check_id"]],
    ]);
  });
  it("Practice sends a null home", async () => {
    const { transport, state } = createMarCheckStub();
    setMarCheckTransport(transport);
    await marCheckStart(null, "2026-11-30", "k");
    expect(state.calls[0].args.p_facility_id).toBeNull();
  });
  it("permission failure becomes a plain sentence", async () => {
    const { transport } = createMarCheckStub({ allowed: false });
    setMarCheckTransport(transport);
    expect(await marCheckItemsList()).toEqual({ ok: false, error: "You do not have access to this." });
  });
  it("a missing function, a thrown error and an empty answer all become 'Not available yet.'", async () => {
    expect(normalizeError({ code: "PGRST202", message: "x" }).error).toBe("Not available yet.");
    setMarCheckTransport(async () => { throw new Error("boom"); });
    expect((await marCheckItemsList()).ok).toBe(false);
    setMarCheckTransport(async () => ({ data: null, error: null }));
    expect(await marCheckItemsList()).toEqual({ ok: false, error: "Not available yet." });
  });
  it("the stub refuses like the database: answer_missing, wrong_week, status_not_allowed", async () => {
    const { transport } = createMarCheckStub();
    setMarCheckTransport(transport);
    expect((await marCheckStart("f", "2026-12-01", "k")).code).toBe("wrong_week");
    await marCheckStart("f", "2026-11-30", "k");
    const s = await marCheckSubmit("id");
    expect(s.code).toBe("answer_missing");
    expect(s.missing).toHaveLength(5);
    expect((await marCheckSave("id", [{ item_code: "MAR1", status: "na" }])).code).toBe("status_not_allowed");
  });
});

describe("the files stay inside the lines the contract draws", () => {
  const migration = read("supabase/migrations/20261203163000_mar_check.sql");
  // Files that must carry no 14-digit stamp anywhere in their text. The two runner scripts name the migration FILE (a stamp in a
  // file name is the only place a stamp may appear), and this test file names the paths it reads, so those three are checked by an exact allow-list.
  const mustBeClean = [
    "supabase/migrations/20261203163000_mar_check.sql",
    "supabase/rollbacks/20261203163000_rollback_mar_check.sql",
    "supabase/tests/mar_check/00_local_fixture.sql", "supabase/tests/mar_check/01a_before.sql", "supabase/tests/mar_check/01b_proof.sql",
    "src/lib/overseerMarCheckApi.js", "src/components/overseer/marcheck/MarCheckPage.jsx", "src/components/overseer/marcheck/marCheckLogic.js",
    "src/lib/__fixtures__/marcheckStubTransport.js", "src/lib/__tests__/overseerMarCheck.screen.dom.test.jsx",
  ];
  it("no 14-digit stamp inside any owned file's text (a stamp lives in a file name only)", () => {
    for (const f of mustBeClean) expect([f, read(f).match(/\b\d{14}\b/g)]).toEqual([f, null]);
    for (const f of ["supabase/tests/mar_check/assemble.sh", "supabase/tests/mar_check/run_local.sh"]) {
      const stamps = new Set(read(f).match(/\b\d{14}\b/g) || []);
      // the migration to apply, and the Slice 1 migration the runner extracts helpers from: nothing else
      for (const s of stamps) expect(["20261203163000", "20261203040000"]).toContain(s);
    }
  });
  it("the migration never touches a medication table, MARTab or marPhase", () => {
    expect(migration).not.toMatch(/public\.medication/i);
    expect(migration).not.toMatch(/marPhase|MARTab/);
  });
  it("it does not edit or replace any Slice 1 function, trigger or table", () => {
    expect(migration).not.toMatch(/function public\.task_walkthrough_item_guard/);
    expect(migration).not.toMatch(/trg_task_walkthrough_item_guard/);
    expect(migration).not.toMatch(/alter table public\.(walkthrough|task)\b/i);
    expect(migration).not.toMatch(/create or replace function public\.(walkthrough_|overseer_today|overseer_portal_|maintenance_)/);
  });
  it("every new table is locked and every new function revokes anon and PUBLIC", () => {
    for (const t of ["mar_check_item", "mar_check", "mar_check_answer"]) {
      expect(migration).toMatch(new RegExp(`alter table public\\.${t} enable row level security`));
      expect(migration).toMatch(new RegExp(`revoke all on public\\.${t} from public, anon, authenticated`));
    }
    expect(migration).not.toMatch(/create policy/i);
    expect(migration).not.toMatch(/using \(true\)/i);
    for (const f of ["mar_check_items_list()", "mar_check_start(uuid, date, uuid)", "mar_check_save(uuid, jsonb)", "mar_check_submit(uuid)", "mar_check_get(uuid)"]) {
      expect(migration).toContain(`revoke all on function public.${f} from public, anon;`);
    }
  });
  it("the task guard is a new function, and the five question texts are seeded word for word", () => {
    expect(migration).toMatch(/create or replace function public\.task_mar_check_item_guard/);
    expect(migration).toMatch(/create trigger trg_task_mar_check_item_guard/);
    for (const [, q] of MAR_QUESTIONS) expect(migration).toContain(`'${q}'`);
  });
  it("rule names match the contract", () => {
    expect(migration).toContain("'rhythm.mar_check'");
    expect(migration).toContain("window_start_weekday");
    expect(migration).toContain("'mar_check_first_week'");
    for (const code of ["wrong_week", "window_closed", "answer_missing", "status_not_allowed", "unknown_item", "already_submitted", "cancelled", "invalid_value"]) {
      expect(migration).toContain(`'${code}'`);
    }
  });
  it("the screen and API never import the shared files or the medication screens,", () => {
    const page = read("src/components/overseer/marcheck/MarCheckPage.jsx");
    const api = read("src/lib/overseerMarCheckApi.js");
    for (const t of [page, api]) {
      expect(t).not.toMatch(/MARTab|marPhase|permissions|overseerPortalApi|overseerAccess|OverseerToday|OverseerHomeTabs|CareHomeDetail|ReportsTab/);
      expect(t).not.toMatch(/page_open/); // components never check page_open (contract section 7)
    }
    expect(page).toMatch(/export default function MarCheckPage\(\{ facilityId = null, isPractice = false \}\)/);
    expect(page).not.toMatch(/toISOString\(\)\.(slice|split)/);
  });
});

describe("question 5: the number of days", () => {
  it("15 is Yes, 14 and 7 are Needs attention, 6 and 0 are No and urgent", () => {
    expect(statusFromDays("15")).toEqual({ status: "met", urgent: false });
    expect(statusFromDays("100")).toEqual({ status: "met", urgent: false });
    expect(statusFromDays("14")).toEqual({ status: "needs_attention", urgent: false });
    expect(statusFromDays("7")).toEqual({ status: "needs_attention", urgent: false });
    expect(statusFromDays("6")).toEqual({ status: "not_met", urgent: true });
    expect(statusFromDays("0")).toEqual({ status: "not_met", urgent: true });
  });
  it("blank and anything that is not a whole number from 0 to 3650 is refused", () => {
    for (const bad of ["", " ", null, undefined, "abc", "12.5", "-1", "1e3", "3651", "12 days", "٣"]) expect(parseDays(bad)).toBeNull();
    for (const [good, n] of [["0", 0], [" 12 ", 12], ["3650", 3650], ["007", 7]]) expect(parseDays(good)).toBe(n);
    expect(statusFromDays("abc")).toBeNull();
  });
  it("the screen's thresholds and the migration's say the same thing", () => {
    const sql = read("supabase/migrations/20261203163000_mar_check.sql");
    expect(sql).toContain(`when p_days >= ${DAYS_MET_AT} then 'met' when p_days >= ${DAYS_ATTENTION_AT} then 'needs_attention' else 'not_met' end`);
    expect(sql).toContain("between 0 and " + DAYS_MAX);
    expect(sql).toContain("v_days < 7");
    expect(sql).toContain("'Fewest days of supply left on any medication in this home', 'days')");
  });
  it("a MAR check task is due the day the check is done, not the Thursday", () => {
    const sql = read("supabase/migrations/20261203163000_mar_check.sql");
    expect(sql).toMatch(/v_due := public\.overseer__today\(\);/);
    expect(sql).not.toMatch(/v_due := public\.overseer__thursday/);
  });
});
