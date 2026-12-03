import { describe, it, expect, afterEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  STATUS_ORDER, STATUS_LABELS, capitalizeFirst, mondayOf, mergeAnswer, answersToArray, answersFromServer, missingCodes, missingRowCodes,
  hasIncompleteRow, rowComplete, daysAnswer, canSubmit, counts, submitSummary, parseDays, statusFromDays, newRow, addRow, updateRow, removeRow,
  DAYS_MET_AT, DAYS_URGENT_MAX, DAYS_MAX,
} from "@/components/overseer/marcheck/marCheckLogic";
import {
  setMarCheckTransport, marCheckItemsList, marCheckStart, marCheckSave, marCheckSubmit, marCheckHomeResidents, normalizeError,
} from "@/lib/overseerMarCheckApi";
import { createMarCheckStub, MAR_QUESTIONS, STUB_RESIDENTS } from "@/lib/__fixtures__/marcheckStubTransport";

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
  const ITEMS = MAR_QUESTIONS.map(([code]) => ({ code, answer_kind: code === "MAR5" ? "days" : "choice" }));
  it("answers: a note alone is not sent; Yes sends no rows; the days question is always answered", () => {
    let a = {};
    a = mergeAnswer(a, "MAR1", { note: "only a note" });
    expect(answersToArray(a, ITEMS)).toEqual([]);
    a = mergeAnswer(a, "MAR1", { status: "met" });
    expect(answersToArray(a, ITEMS)).toEqual([{ item_code: "MAR1", status: "met", note: "only a note" }]);
    expect(missingCodes(ITEMS, a)).toEqual(["MAR2", "MAR3", "MAR4"]); // MAR5 never counts: no rows means Yes
  });
  it("a flagged answer needs a complete row (resident + medication); a half-typed row blocks Submit and is not sent", () => {
    let a = {};
    for (const c of ["MAR1", "MAR2", "MAR4"]) a = mergeAnswer(a, c, { status: "met" });
    a = mergeAnswer(a, "MAR3", { status: "not_met", rows: [] });
    expect(missingRowCodes(ITEMS, a)).toEqual(["MAR3"]);
    expect(canSubmit(ITEMS, a)).toBe(false);
    a = addRow(a, "MAR3");
    const key = a.MAR3.rows[0].key;
    expect(hasIncompleteRow(ITEMS, a)).toBe(true);
    expect(canSubmit(ITEMS, a)).toBe(false);
    a = updateRow(a, "MAR3", key, { resident_id: "res-a" });
    expect(rowComplete(a.MAR3.rows[0])).toBe(false); // blank medication
    a = updateRow(a, "MAR3", key, { medication_name: "   " });
    expect(rowComplete(a.MAR3.rows[0])).toBe(false); // spaces only
    expect(answersToArray(a, ITEMS).find((x) => x.item_code === "MAR3").rows).toEqual([]);
    a = updateRow(a, "MAR3", key, { medication_name: " Med A ", note: " short " });
    expect(canSubmit(ITEMS, a)).toBe(true);
    expect(answersToArray(a, ITEMS).find((x) => x.item_code === "MAR3")).toEqual(
      { item_code: "MAR3", status: "not_met", note: null, rows: [{ resident_id: "res-a", medication_name: "Med A", note: "short" }] });
    expect(counts(ITEMS, a)).toEqual({ total: 5, answered: 5, flagged: 1 });
    a = removeRow(a, "MAR3", key);
    expect(missingRowCodes(ITEMS, a)).toEqual(["MAR3"]);
  });
  it("the days question: needs a number on each row, sends the number and never a status, and the LOWEST number sets the answer", () => {
    let a = {};
    a = addRow(a, "MAR5");
    a = updateRow(a, "MAR5", a.MAR5.rows[0].key, { resident_id: "res-a", medication_name: "Med A", days: "" });
    expect(rowComplete(a.MAR5.rows[0], "days")).toBe(false);
    expect(hasIncompleteRow(ITEMS, a)).toBe(true);
    a = updateRow(a, "MAR5", a.MAR5.rows[0].key, { days: "abc" });
    expect(rowComplete(a.MAR5.rows[0], "days")).toBe(false);
    a = updateRow(a, "MAR5", a.MAR5.rows[0].key, { days: "20" });
    a = addRow(a, "MAR5");
    a = updateRow(a, "MAR5", a.MAR5.rows[1].key, { resident_id: "res-b", medication_name: "Med B", days: "7" });
    expect(daysAnswer(a.MAR5.rows)).toEqual({ status: "not_met", urgent: true, lowest: 7 });
    expect(daysAnswer([])).toEqual({ status: "met", urgent: false, lowest: null });
    const sent = answersToArray(a, ITEMS).find((x) => x.item_code === "MAR5");
    expect(sent.status).toBeUndefined();
    expect(sent.rows.map((r) => r.days)).toEqual([20, 7]);
    expect(counts(ITEMS, a).flagged).toBe(1); // 20 days needs no task; 7 does
  });
  it("answers from the server keep their rows and numbers as text", () => {
    const out = answersFromServer([{ item_code: "MAR5", status: "needs_attention", note: null, rows: [
      { resident_id: "res-a", resident_name: "Alder Test", medication_name: "Med A", days: 9, note: null }] }]);
    expect(out.MAR5.rows).toHaveLength(1);
    expect(out.MAR5.rows[0]).toMatchObject({ resident_id: "res-a", resident_name: "Alder Test", medication_name: "Med A", days: "9", note: "" });
    expect(newRow().key).not.toBe(newRow().key);
  });
  it("submit sentences", () => {
    expect(submitSummary({ ok: true, tasks_created: 0, already_submitted: false })).toMatch(/no tasks were added/);
    expect(submitSummary({ ok: true, tasks_created: 1, tasks: [{ due_date: "2026-12-10" }] })).toBe("Submitted. 1 task was added to your list. Due Thu, Dec 10.");
    expect(submitSummary({ ok: true, tasks_created: 3, tasks: [] })).toMatch(/3 tasks were added/);
    expect(submitSummary({ ok: true, practice: true, tasks: [{}, {}] })).toBe("Practice only. 2 tasks would have been made. Nothing was created.");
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
      "days of supply left",
    ]);
  });
  it("sends the contract's argument names", async () => {
    const { transport, state } = createMarCheckStub();
    setMarCheckTransport(transport);
    await marCheckStart("fac", "2026-11-30", "key");
    await marCheckSave("id", [{ item_code: "MAR1", status: "met", note: null }]);
    await marCheckSubmit("id");
    await marCheckHomeResidents("fac");
    expect(state.calls.map((c) => [c.name, Object.keys(c.args).sort()])).toEqual([
      ["mar_check_start", ["p_client_key", "p_facility_id", "p_week_start"]],
      ["mar_check_save", ["p_answers", "p_mar_check_id"]],
      ["mar_check_submit", ["p_mar_check_id"]],
      ["mar_check_home_residents", ["p_facility_id"]],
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
    expect(s.missing).toEqual(["MAR1", "MAR2", "MAR3", "MAR4"]);
    expect((await marCheckSave("id", [{ item_code: "MAR1", status: "na" }])).code).toBe("status_not_allowed");
  });
  it("the picker lists the home's residents; Practice lists samples only", async () => {
    const { transport } = createMarCheckStub();
    setMarCheckTransport(transport);
    expect((await marCheckHomeResidents("fac")).residents).toEqual(STUB_RESIDENTS);
    const p = await marCheckHomeResidents(null);
    expect(p.practice).toBe(true);
    expect(JSON.stringify(p)).not.toContain("Alder");
  });
  it("the stub refuses like the database: a blank row, a stranger, a duplicate, a Yes with rows, a flagged answer with no rows", async () => {
    const { transport } = createMarCheckStub();
    setMarCheckTransport(transport);
    await marCheckStart("f", "2026-11-30", "k");
    const row = { resident_id: "res-a", medication_name: "Med A" };
    for (const bad of [{ ...row, medication_name: "" }, { ...row, medication_name: "   " }, { medication_name: "Med A" }, { ...row, resident_id: "someone-else" }]) {
      expect((await marCheckSave("id", [{ item_code: "MAR3", status: "not_met", rows: [bad] }])).code).toBe("invalid_value");
    }
    expect((await marCheckSave("id", [{ item_code: "MAR3", status: "not_met", rows: [row, { ...row, medication_name: " med a " }] }])).code).toBe("invalid_value");
    expect((await marCheckSave("id", [{ item_code: "MAR1", status: "met", rows: [row] }])).code).toBe("invalid_value");
    await marCheckSave("id", [{ item_code: "MAR1", status: "met" }, { item_code: "MAR2", status: "met" }, { item_code: "MAR3", status: "not_met", rows: [] }, { item_code: "MAR4", status: "met" }]);
    const s = await marCheckSubmit("id");
    expect(s.code).toBe("answer_missing");
    expect(s.missing_rows).toEqual(["MAR3"]);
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
    "src/lib/overseerMarCheckApi.js", "src/components/overseer/marcheck/MarCheckPage.jsx", "src/components/overseer/marcheck/RowsEditor.jsx", "src/components/overseer/marcheck/marCheckLogic.js",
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
    for (const t of ["mar_check_item", "mar_check", "mar_check_answer", "mar_check_row"]) {
      expect(migration).toMatch(new RegExp(`alter table public\\.${t} enable row level security`));
      expect(migration).toMatch(new RegExp(`revoke all on public\\.${t} from public, anon, authenticated`));
    }
    expect(migration).not.toMatch(/create policy/i);
    expect(migration).not.toMatch(/using \(true\)/i);
    for (const f of ["mar_check_items_list()", "mar_check_start(uuid, date, uuid)", "mar_check_save(uuid, jsonb)", "mar_check_submit(uuid)", "mar_check_get(uuid)", "mar_check_home_residents(uuid)"]) {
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
    const editor = read("src/components/overseer/marcheck/RowsEditor.jsx");
    for (const t of [page, api, editor]) {
      expect(t).not.toMatch(/MARTab|marPhase|permissions|overseerPortalApi|overseerAccess|OverseerToday|OverseerHomeTabs|CareHomeDetail|ReportsTab/);
      expect(t).not.toMatch(/page_open/); // components never check page_open (contract section 7)
    }
    expect(page).toMatch(/export default function MarCheckPage\(\{ facilityId = null, isPractice = false \}\)/);
    expect(page).not.toMatch(/toISOString\(\)\.(slice|split)/);
  });
});

describe("question 5: days of supply, one row per medication", () => {
  it("15 is Met, 14 and 8 are Needs attention, 7 and 6 and 0 are Not met and urgent", () => {
    expect(statusFromDays("20")).toEqual({ status: "met", urgent: false });
    expect(statusFromDays("15")).toEqual({ status: "met", urgent: false });
    expect(statusFromDays("14")).toEqual({ status: "needs_attention", urgent: false });
    expect(statusFromDays("8")).toEqual({ status: "needs_attention", urgent: false });
    expect(statusFromDays("7")).toEqual({ status: "not_met", urgent: true });
    expect(statusFromDays("6")).toEqual({ status: "not_met", urgent: true });
    expect(statusFromDays("0")).toEqual({ status: "not_met", urgent: true });
  });
  it("blank and anything that is not a whole number from 0 to 3650 is refused", () => {
    for (const bad of ["", " ", null, undefined, "abc", "12.5", "-1", "1e3", "3651", "12 days", "\u0663"]) expect(parseDays(bad)).toBeNull();
    for (const [good, n] of [["0", 0], [" 12 ", 12], ["3650", 3650], ["007", 7]]) expect(parseDays(good)).toBe(n);
    expect(statusFromDays("abc")).toBeNull();
  });
  it("the screen's limits and the database's are the same two numbers, kept in one named place on each side", () => {
    const sql = read("supabase/migrations/20261203163000_mar_check.sql");
    expect([DAYS_MET_AT, DAYS_URGENT_MAX]).toEqual([15, 7]);
    expect(sql).toContain(`language sql immutable set search_path = public as $$ select ${DAYS_MET_AT}, ${DAYS_URGENT_MAX} $$;`);
    expect(sql).toContain("when p_days >= l.met_at then 'met' when p_days > l.urgent_max then 'needs_attention' else 'not_met' end");
    expect(sql).toContain("select p_days <= l.urgent_max from public.overseer__mc_days_limits() l");
    expect(sql).toContain("between 0 and " + DAYS_MAX);
    expect(sql).toContain("'days of supply left', 'days')");
    // no other file on the screen side repeats the numbers
    for (const f of ["src/components/overseer/marcheck/MarCheckPage.jsx", "src/components/overseer/marcheck/RowsEditor.jsx"]) {
      expect(read(f)).not.toMatch(/\b(15|14|7)\b days|>=\s*15|<=\s*7|< ?7\b/);
    }
  });
  it("a MAR check task is due the day the check is done, not the Thursday", () => {
    const sql = read("supabase/migrations/20261203163000_mar_check.sql");
    expect(sql).toMatch(/v_due := public\.overseer__today\(\);/);
    expect(sql).not.toMatch(/v_due := public\.overseer__thursday/);
  });
  it("names stay out of every email path: the task title, acceptance criteria, event and alert carry none", () => {
    const sql = read("supabase/migrations/20261203163000_mar_check.sql");
    expect(sql).toContain("'MAR check: ' ||");
    const at = sql.indexOf("insert into public.system_alert");
    expect(at).toBeGreaterThan(0);
    expect(sql.slice(at, at + 1800)).not.toMatch(/resident_name|medication_name|\.note/);
  });
});
