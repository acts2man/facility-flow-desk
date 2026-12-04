import { describe, it, expect, afterEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  STATUS_ORDER, STATUS_LABELS, capitalizeFirst, mondayOf, residentsFromServer, residentsToArray, setStatus, toggleTick, addMed, updateMed, removeMed,
  missingResidents, missingIssues, hasIncompleteMed, medComplete, canSubmit, counts, resultStatus, problemCount, submitSummary, parseDays, statusFromDays,
  DAYS_MET_AT, DAYS_URGENT_MAX, DAYS_MAX, NOTICE_MAX, addNotice, updateNotice, removeNotice, noticeComplete, noticeProblem, unansweredNames,
} from "@/components/overseer/marcheck/marCheckLogic";
import {
  setMarCheckTransport, marCheckItemsList, marCheckStart, marCheckSave, marCheckSubmit, marCheckHomeResidents, normalizeError,
} from "@/lib/overseerMarCheckApi";
import { createMarCheckStub, MAR_QUESTIONS, STUB_RESIDENTS } from "@/lib/__fixtures__/marcheckStubTransport";

afterEach(() => setMarCheckTransport(null));
const ROOT = process.cwd();
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");
const roster = () => residentsFromServer(STUB_RESIDENTS.map((r) => ({ resident_id: r.id, resident_name: r.name, status: null, note: null, left: false, issues: [] })));
const A = "res-a", B = "res-b";

describe("labels and rules", () => {
  it("stored answers keep their names; the screen says Yes / Needs attention / No", () => {
    expect(STATUS_ORDER).toEqual(["met", "needs_attention", "not_met"]);
    expect(STATUS_LABELS).toEqual({ met: "Yes", needs_attention: "Needs attention", not_met: "No" });
  });
  it("capitalises only the first letter", () => {
    expect(capitalizeFirst("what is on-site")).toBe("What is on-site");
    expect(capitalizeFirst("")).toBe("");
  });
  it("finds the Monday of any date (calendar math)", () => {
    expect(mondayOf("2026-12-02")).toBe("2026-11-30");
    expect(mondayOf("2026-12-06")).toBe("2026-11-30");
    expect(mondayOf("2026-12-07")).toBe("2026-12-07");
  });
  it("residents: Yes clears every problem; Needs attention keeps ticks; ticking toggles", () => {
    let r = setStatus(roster(), A, "needs_attention");
    r = toggleTick(r, A, "MAR3"); r = toggleTick(r, A, "MAR4");
    expect(problemCount(r[0])).toBe(2);
    r = toggleTick(r, A, "MAR4");
    expect(problemCount(r[0])).toBe(1);
    r = setStatus(r, A, "met");
    expect(problemCount(r[0])).toBe(0);
    expect(r[0].meds).toEqual([]);
  });
  it("a flagged resident with no problem blocks Submit (no blank task); a Yes needs none", () => {
    let r = setStatus(setStatus(roster(), A, "met"), B, "not_met");
    expect(missingIssues(r)).toEqual([B]);
    expect(canSubmit(r)).toBe(false);
    r = toggleTick(r, B, "MAR6");
    expect(canSubmit(r)).toBe(true);
  });
  it("an unanswered resident blocks Submit; a resident who left does not", () => {
    const r = setStatus(roster(), A, "met");
    expect(missingResidents(r)).toEqual([B]);
    expect(canSubmit(r)).toBe(false);
    const left = r.map((x) => (x.resident_id === B ? { ...x, left: true } : x));
    expect(missingResidents(left)).toEqual([]);
    expect(canSubmit(left)).toBe(true);
    expect(canSubmit([])).toBe(true); // an empty home has nothing to check
  });
  it("medication rows: a name and a number of 14 or fewer; 15 or more, blank or text is not complete and blocks Submit", () => {
    let r = setStatus(setStatus(roster(), A, "needs_attention"), B, "met");
    r = addMed(r, A);
    const key = r[0].meds[0].key;
    expect(medComplete(r[0].meds[0])).toBe(false);
    expect(canSubmit(r)).toBe(false);
    for (const [days, ok] of [["", false], ["abc", false], ["12.5", false], ["15", false], ["20", false], ["14", true], ["8", true], ["7", true], ["0", true]]) {
      r = updateMed(r, A, key, { medication_name: "Med", days });
      expect([days, medComplete(r[0].meds[0])]).toEqual([days, ok]);
      expect([days, hasIncompleteMed(r)]).toEqual([days, !ok]);
    }
    r = removeMed(r, A, key);
    expect(r[0].meds).toEqual([]);
  });
  it("the resident's answer is the worst result: 7 or fewer days forces No, 8 to 14 keeps what was tapped", () => {
    let r = setStatus(roster(), A, "needs_attention");
    r = addMed(r, A); r = updateMed(r, A, r[0].meds[0].key, { medication_name: "Med", days: "9" });
    expect(resultStatus(r[0])).toBe("needs_attention");
    r = updateMed(r, A, r[0].meds[0].key, { days: "7" });
    expect(resultStatus(r[0])).toBe("not_met");
    r = updateMed(r, A, r[0].meds[0].key, { days: "6" });
    expect(resultStatus(r[0])).toBe("not_met");
  });
  it("several low-supply medications for one resident are each one problem (one task each)", () => {
    let r = setStatus(roster(), A, "needs_attention");
    r = addMed(addMed(r, A), A);
    r = updateMed(r, A, r[0].meds[0].key, { medication_name: "Med One", days: "10" });
    r = updateMed(r, A, r[0].meds[1].key, { medication_name: "Med Two", days: "12" });
    r = toggleTick(r, A, "MAR3");
    expect(problemCount(r[0])).toBe(3);
    expect(counts(r)).toEqual({ orders: 0, total: 2, answered: 1, tasks: 3 });
  });
  it("what a save sends: a Yes sends no issues key; a flagged resident sends ticks and complete medications; unanswered residents are not sent", () => {
    let r = setStatus(roster(), A, "needs_attention");
    r = toggleTick(r, A, "MAR2"); r = addMed(addMed(r, A), A);
    r = updateMed(r, A, r[0].meds[0].key, { medication_name: " Med One ", days: "10", note: "short" });
    expect(residentsToArray(r)).toEqual([{ resident_id: A, status: "needs_attention", note: null,
      issues: [{ item_code: "MAR2" }, { item_code: "MAR5", medication_name: "Med One", days: 10, note: "short" }], notices: [] }]);
    r = setStatus(r, B, "met");
    const out = residentsToArray(r);
    expect(out[1]).toEqual({ resident_id: B, status: "met", note: null, notices: [] });
    expect("issues" in out[1]).toBe(false);
  });
  it("the server's roster becomes ticks and medication rows", () => {
    const r = residentsFromServer([{ resident_id: A, resident_name: "Alder Test", status: "not_met", note: "n", left: false,
      issues: [{ item_code: "MAR3" }, { item_code: "MAR5", medication_name: "Med", days: 4, note: "x" }] }]);
    expect(r[0].ticks).toEqual({ MAR3: true });
    expect(r[0].meds[0]).toMatchObject({ medication_name: "Med", days: "4", note: "x" });
    expect(r[0].resident_name).toBe("Alder Test");
  });
  it("submit sentences", () => {
    expect(submitSummary({ ok: true, practice: true, tasks: [{}, {}] })).toBe("Practice only. 2 tasks would have been made. Nothing was created.");
    expect(submitSummary({ ok: true, practice: true })).toBe("Practice only. Nothing was created.");
    expect(submitSummary({ ok: true, already_submitted: true })).toBe("This MAR check was already submitted.");
    expect(submitSummary({ ok: true, tasks_created: 0 })).toBe("Submitted. Nothing needs fixing, so no problem tasks were added.");
    expect(submitSummary({ ok: true, tasks_created: 0, order_tasks_created: 1, order_tasks: [{ due_date: "2026-12-10" }] })).toBe("Submitted. Nothing needs fixing, so no problem tasks were added. 1 order task is due Thu, Dec 10.");
    expect(submitSummary({ ok: true, tasks_created: 2, urgent_alerts: 1, tasks: [{ due_date: "2026-12-08" }] })).toBe("Submitted. 2 tasks were added to your list. Due Tue, Dec 8. Leadership was alerted about the low supply.");
    expect(submitSummary({ ok: false })).toBe("");
  });
});

describe("the 15 to 21 day notice", () => {
  const withNotice = (days, med = "Med N", order_now = false) => {
    let r = setStatus(roster(), A, "met");
    r = addNotice(r, A);
    return updateNotice(r, A, r[0].notices[0].key, { medication_name: med, days, order_now });
  };
  it("15 to 21 is a complete notice; 14 is a problem, 22 and more show nothing, blank and text are refused", () => {
    for (const [d, ok] of [["15", true], ["18", true], ["21", true], ["14", false], ["22", false], ["100", false], ["", false], ["abc", false], ["16.5", false]]) {
      expect([d, noticeComplete({ medication_name: "M", days: d })]).toEqual([d, ok]);
    }
    expect(noticeProblem({ days: "22" })).toContain("22 or more days needs nothing");
    expect(noticeProblem({ days: "9" })).toContain("is a problem, not a notice");
    expect(noticeProblem({ days: "abc" })).toBe("Enter a whole number of days, 0 or more.");
    expect(noticeProblem({ days: "" })).toBe("");
    expect(NOTICE_MAX).toBe(21);
  });
  it("a notice is not a problem: it adds no task, no problem count, and a Yes resident keeps it", () => {
    const r = withNotice("19", "Med N", true);
    expect(problemCount(r[0])).toBe(0);
    expect(counts(r)).toEqual({ orders: 1, total: 2, answered: 1, tasks: 0 });
    expect(resultStatus(r[0])).toBe("met");
  });
  it("a save sends the complete notices with the answer (an empty list clears them); a half-typed notice blocks Submit and is not sent", () => {
    let r = withNotice("19", " Med N ", true);
    expect(residentsToArray(r)[0].notices).toEqual([{ medication_name: "Med N", days: 19, order_now: true }]);
    r = updateNotice(r, A, r[0].notices[0].key, { days: "30" });
    expect(residentsToArray(r)[0].notices).toEqual([]);
    r = setStatus(r, B, "met");
    expect(canSubmit(r)).toBe(false);
    r = removeNotice(r, A, r[0].notices[0].key);
    expect(canSubmit(r)).toBe(true);
  });
  it("the server's notices come back as rows", () => {
    const r = residentsFromServer([{ resident_id: A, resident_name: "Alder Test", status: "met", note: null, left: false, issues: [],
      notices: [{ id: "n1", medication_name: "Med N", days: 20, order_now: true, task_id: null }] }]);
    expect(r[0].notices[0]).toMatchObject({ medication_name: "Med N", days: "20", order_now: true });
  });
  it("the stub makes one order task per ordered notice, due Thursday, and no issue task", async () => {
    const { transport } = createMarCheckStub({ thursday: "2026-12-10" }); setMarCheckTransport(transport);
    const s = await marCheckStart("home-1", "2026-12-07", "k");
    await marCheckSave(s.mar_check.id, [
      { resident_id: A, status: "met", notices: [{ medication_name: "M1", days: 21, order_now: true }, { medication_name: "M2", days: 15 }] },
      { resident_id: B, status: "met" }]);
    expect((await marCheckSave(s.mar_check.id, [{ resident_id: B, status: "met", notices: [{ medication_name: "M", days: 22 }] }])).error).toBe("A notice is for 15 to 21 days of supply.");
    const r = await marCheckSubmit(s.mar_check.id);
    expect(r).toMatchObject({ ok: true, tasks_created: 0, order_tasks_created: 1 });
    expect(r.order_tasks[0].due_date).toBe("2026-12-10");
  });
  it("the screen's 21 and the database's are the same number", () => {
    expect(read("supabase/migrations/20261203181000_mar_check.sql")).toContain(`language sql immutable set search_path = public as $$ select ${NOTICE_MAX} $$;`);
  });
});

describe("polish", () => {
  it("names who is still to answer; a resident on hospital hold is not listed", () => {
    const r = roster().map((x) => (x.resident_id === B ? { ...x, on_hold: true } : x));
    expect(unansweredNames(r)).toEqual(["Alder Test"]);
    expect(unansweredNames(setStatus(r, A, "met"))).toEqual([]);
  });
  it("an unanswered held resident with a notice is sent as Yes so the notice is not lost; without one she is not sent", () => {
    let r = roster().map((x) => (x.resident_id === B ? { ...x, on_hold: true, na_codes: ["MAR6", "MAR7"] } : x));
    expect(residentsToArray(r)).toEqual([]);
    r = addNotice(r, B); r = updateNotice(r, B, r[1].notices[0].key, { medication_name: "M", days: "16" });
    expect(residentsToArray(r)).toEqual([{ resident_id: B, status: "met", note: null, notices: [{ medication_name: "M", days: 16, order_now: false }] }]);
  });
  it("a held resident cannot tick checks 6 or 7", () => {
    let r = roster().map((x) => (x.resident_id === B ? { ...x, on_hold: true, na_codes: ["MAR6", "MAR7"] } : x));
    r = setStatus(r, B, "needs_attention");
    r = toggleTick(toggleTick(r, B, "MAR6"), B, "MAR3");
    expect(r[1].ticks).toEqual({ MAR3: true });
  });
});

describe("api against the contract-shaped stub", () => {
  it("lists the eleven checks exactly as the owner worded them; only check 5 is a number", async () => {
    const { transport } = createMarCheckStub(); setMarCheckTransport(transport);
    const r = await marCheckItemsList();
    expect(r.items.map((i) => i.question_text)).toEqual(MAR_QUESTIONS.map(([, q]) => q));
    expect(r.items).toHaveLength(11);
    expect(r.items.filter((i) => i.answer_kind === "days").map((i) => i.code)).toEqual(["MAR5"]);
    expect(r.items[1].question_text).toContain("dosage");
  });
  it("sends the contract's argument names; Practice sends a null home", async () => {
    const { transport, state } = createMarCheckStub(); setMarCheckTransport(transport);
    const s = await marCheckStart("home-1", "2026-12-07", "key-1");
    expect(state.calls[0]).toEqual({ name: "mar_check_start", args: { p_facility_id: "home-1", p_week_start: "2026-12-07", p_client_key: "key-1" } });
    expect(s.residents).toHaveLength(2);
    await marCheckSave(s.mar_check.id, [{ resident_id: A, status: "met" }]);
    expect(state.calls[1].args).toEqual({ p_mar_check_id: s.mar_check.id, p_answers: [{ resident_id: A, status: "met" }] });
    await marCheckSubmit(s.mar_check.id);
    expect(state.calls[2]).toEqual({ name: "mar_check_submit", args: { p_mar_check_id: s.mar_check.id } });
    await marCheckStart(null, "2026-12-07", "key-2");
    expect(state.calls[3].args.p_facility_id).toBeNull();
    await marCheckHomeResidents(null);
    expect(state.calls[4]).toEqual({ name: "mar_check_home_residents", args: { p_facility_id: null } });
  });
  it("permission failure, a missing function, a thrown error and an empty answer become plain sentences", async () => {
    setMarCheckTransport(createMarCheckStub({ allowed: false }).transport);
    expect(await marCheckItemsList()).toEqual({ ok: false, error: "You do not have access to this." });
    setMarCheckTransport(async () => ({ data: null, error: { code: "42883", message: "function does not exist" } }));
    expect(await marCheckItemsList()).toEqual({ ok: false, error: "Not available yet." });
    setMarCheckTransport(async () => { throw new Error("boom"); });
    expect((await marCheckItemsList()).ok).toBe(false);
    setMarCheckTransport(async () => ({ data: null, error: null }));
    expect(await marCheckItemsList()).toEqual({ ok: false, error: "Not available yet." });
    expect(normalizeError(null).error).toBe("Not available yet.");
  });
  it("the stub refuses like the database: unanswered residents, a flagged resident with no problem, bad payloads", async () => {
    const { transport } = createMarCheckStub(); setMarCheckTransport(transport);
    const s = await marCheckStart("home-1", "2026-12-07", "k");
    let r = await marCheckSubmit(s.mar_check.id);
    expect(r).toMatchObject({ ok: false, code: "answer_missing", missing_residents: [A, B], error: "Answer every resident before you submit." });
    await marCheckSave(s.mar_check.id, [{ resident_id: A, status: "met" }, { resident_id: B, status: "needs_attention", issues: [] }]);
    r = await marCheckSubmit(s.mar_check.id);
    expect(r).toMatchObject({ ok: false, code: "answer_missing", missing_issues: [B] });
    const bad = (a) => marCheckSave(s.mar_check.id, [a]);
    expect((await bad({ resident_id: "stranger", status: "met" })).error).toBe("That resident is not in this home.");
    expect((await bad({ resident_id: A, status: "na" })).code).toBe("status_not_allowed");
    expect((await bad({ resident_id: A, status: "met", issues: [{ item_code: "MAR3" }] })).error).toBe("A Yes answer has no problems.");
    expect((await bad({ resident_id: A, status: "needs_attention", issues: [{ item_code: "MAR5", medication_name: "M", days: "" }] })).error).toBe("Enter a whole number of days, 0 or more.");
    expect((await bad({ resident_id: A, status: "needs_attention", issues: [{ item_code: "MAR5", medication_name: "M", days: 15 }] })).error).toBe("15 or more days of supply is fine and is not a problem.");
    expect((await bad({ resident_id: A, status: "needs_attention", issues: [{ item_code: "MAR3" }, { item_code: "MAR3" }] })).error).toBe("The same problem is listed twice for one resident.");
  });
  it("the stub makes one task per problem, due the day of the check; 7 or fewer is urgent and forces No", async () => {
    const { transport } = createMarCheckStub({ dueDate: "2026-12-08" }); setMarCheckTransport(transport);
    const s = await marCheckStart("home-1", "2026-12-07", "k");
    await marCheckSave(s.mar_check.id, [
      { resident_id: A, status: "needs_attention", issues: [{ item_code: "MAR3" }, { item_code: "MAR5", medication_name: "M1", days: 10 }, { item_code: "MAR5", medication_name: "M2", days: 7 }] },
      { resident_id: B, status: "met" }]);
    const g = await (await import("@/lib/overseerMarCheckApi")).marCheckGet(s.mar_check.id);
    expect(g.residents[0].status).toBe("not_met");
    const r = await marCheckSubmit(s.mar_check.id);
    expect(r).toMatchObject({ ok: true, tasks_created: 3, urgent_alerts: 1, urgent_issues: 1 });
    expect(r.tasks.every((t) => t.due_date === "2026-12-08")).toBe(true);
  });
});

describe("the files stay inside the lines the contract draws", () => {
  const migration = read("supabase/migrations/20261203181000_mar_check.sql");
  // Files that must carry no 14-digit stamp anywhere in their text. The two runner scripts name the migration FILE (a stamp in a
  // file name is the only place a stamp may appear), and this test file names the paths it reads, so those three are checked by an exact allow-list.
  const mustBeClean = [
    "supabase/migrations/20261203181000_mar_check.sql",
    "supabase/rollbacks/20261203181000_rollback_mar_check.sql",
    "supabase/tests/mar_check/00_local_fixture.sql", "supabase/tests/mar_check/01a_before.sql", "supabase/tests/mar_check/01b_proof.sql",
    "src/lib/overseerMarCheckApi.js", "src/components/overseer/marcheck/MarCheckPage.jsx", "src/components/overseer/marcheck/ResidentList.jsx", "src/components/overseer/marcheck/marCheckLogic.js",
    "src/lib/__fixtures__/marcheckStubTransport.js", "src/lib/__tests__/overseerMarCheck.screen.dom.test.jsx",
  ];
  it("no 14-digit stamp inside any owned file's text (a stamp lives in a file name only)", () => {
    for (const f of mustBeClean) expect([f, read(f).match(/\b\d{14}\b/g)]).toEqual([f, null]);
    for (const f of ["supabase/tests/mar_check/assemble.sh", "supabase/tests/mar_check/run_local.sh"]) {
      const stamps = new Set(read(f).match(/\b\d{14}\b/g) || []);
      // the migration to apply, and the Slice 1 migration the runner extracts helpers from: nothing else
      for (const s of stamps) expect(["20261203181000", "20261203040000"]).toContain(s);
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
    for (const t of ["mar_check_item", "mar_check", "mar_check_resident", "mar_check_issue"]) {
      expect(migration).toMatch(new RegExp(`alter table public\\.${t} enable row level security`));
      expect(migration).toMatch(new RegExp(`revoke all on public\\.${t} from public, anon, authenticated`));
    }
    expect(migration).not.toMatch(/create policy/i);
    expect(migration).not.toMatch(/using \(true\)/i);
    for (const f of ["mar_check_items_list()", "mar_check_start(uuid, date, uuid)", "mar_check_save(uuid, jsonb)", "mar_check_submit(uuid)", "mar_check_get(uuid)", "mar_check_home_residents(uuid)"]) {
      expect(migration).toContain(`revoke all on function public.${f} from public, anon;`);
    }
  });
  it("the task guard is a new function, and the eleven check texts are seeded word for word", () => {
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
    const editor = read("src/components/overseer/marcheck/ResidentList.jsx");
    for (const t of [page, api, editor]) {
      expect(t).not.toMatch(/MARTab|marPhase|permissions|overseerPortalApi|overseerAccess|OverseerToday|OverseerHomeTabs|CareHomeDetail|ReportsTab/);
      expect(t).not.toMatch(/page_open/); // components never check page_open (contract section 7)
    }
    expect(page).toMatch(/export default function MarCheckPage\(\{ facilityId = null, isPractice = false \}\)/);
    expect(page).not.toMatch(/toISOString\(\)\.(slice|split)/);
  });
});

describe("check 5: days of supply, one row per medication", () => {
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
    const sql = read("supabase/migrations/20261203181000_mar_check.sql");
    expect([DAYS_MET_AT, DAYS_URGENT_MAX]).toEqual([15, 7]);
    expect(sql).toContain(`language sql immutable set search_path = public as $$ select ${DAYS_MET_AT}, ${DAYS_URGENT_MAX} $$;`);
    expect(sql).toContain("when p_days >= l.met_at then 'met' when p_days > l.urgent_max then 'needs_attention' else 'not_met' end");
    expect(sql).toContain("select p_days <= l.urgent_max from public.overseer__mc_days_limits() l");
    expect(sql).toContain("between 0 and " + DAYS_MAX);
    expect(sql).toContain("('MAR5', 5, 'Days of supply left', 'days')");
    // no other file on the screen side repeats the numbers
    for (const f of ["src/components/overseer/marcheck/MarCheckPage.jsx", "src/components/overseer/marcheck/ResidentList.jsx"]) {
      expect(read(f)).not.toMatch(/\b(15|14|7)\b days|>=\s*15|<=\s*7|< ?7\b/);
    }
  });
  it("a MAR check task is due the day the check is done, not the Thursday", () => {
    const sql = read("supabase/migrations/20261203181000_mar_check.sql");
    expect(sql).toMatch(/v_due := public\.overseer__today\(\);/);
    expect(sql).not.toMatch(/v_due := public\.overseer__thursday/);
  });
  it("names stay out of every email path: the task title, acceptance criteria, event and alert carry none", () => {
    const sql = read("supabase/migrations/20261203181000_mar_check.sql");
    expect(sql).toContain("'MAR check: ' ||");
    const at = sql.indexOf("insert into public.system_alert");
    expect(at).toBeGreaterThan(0);
    expect(sql.slice(at, sql.indexOf("on conflict (context_key)", at))).not.toMatch(/resident_name|medication_name|\.note/);
    expect(sql).not.toMatch(/overseer_urgent_outbox/); // the MAR check writes no outbox row and sends no email
  });
});
