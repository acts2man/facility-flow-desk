// Contract-shaped stand-in for the MAR check RPCs (TESTS ONLY). It answers in exactly the shapes the migration gives:
// {ok:true,...}, {ok:false, code, error}, and a Postgres-style { error:{ code:'42501' } } for a permission failure.
// It repeats the database's rules (rows, days limits, same-day tasks) so a screen test sees the same answers.
export const MAR_QUESTIONS = [
  ["MAR1", "what is on-site matches the med list"],
  ["MAR2", "quantity left matches the dosage that should remain"],
  ["MAR3", "nothing is expired"],
  ["MAR4", "old prescriptions are disposed of"],
  ["MAR5", "days of supply left"],
];
export const STUB_RESIDENTS = [{ id: "res-a", name: "Alder Test" }, { id: "res-b", name: "Birch Test" }];
export const STUB_PRACTICE_RESIDENTS = [{ id: "pra-1", name: "Sample Resident One" }, { id: "pra-2", name: "Sample Resident Two" }];
// the same two numbers as the database's days limits (a test pins them against the migration)
const MET_AT = 15, URGENT_MAX = 7;

/**
 * opts.allowed        false -> every call fails with 42501
 * opts.refuse         { start|save|submit|residents: {code, error} } -> that call answers {ok:false,...}
 * opts.existing       answers [{item_code,status,note,rows}] already saved on the check the first start returns
 * opts.startStatus    'draft' | 'submitted'
 * opts.dueDate        due date the stub puts on tasks it "creates"
 * opts.residents      the picker's list for a real home
 */
export function createMarCheckStub(opts = {}) {
  const state = { calls: [], saved: {}, checks: {}, submitCount: 0, tasksCreated: 0 };
  const allowed = opts.allowed !== false;
  const items = MAR_QUESTIONS.map(([code, question_text], i) => ({ code, sort: i + 1, question_text, answer_kind: code === "MAR5" ? "days" : "choice" }));
  const due = opts.dueDate || "2026-12-07"; // tasks are due the day the check is done
  const residents = opts.residents || STUB_RESIDENTS;
  const parseDays = (v) => {
    const t = String(v ?? "").trim();
    return /^[0-9]{1,4}$/.test(t) && Number(t) <= 3650 ? Number(t) : null;
  };
  const statusOf = (n) => (n >= MET_AT ? "met" : n > URGENT_MAX ? "needs_attention" : "not_met");
  for (const a of opts.existing || []) state.saved[a.item_code] = { status: a.status, note: a.note ?? null, rows: a.rows || [] };

  const err42501 = { data: null, error: { code: "42501", message: "You do not have access to this." } };
  const fail = (code, error, extra = {}) => ({ data: { ok: false, code, error, ...extra }, error: null });
  const isPractice = () => Object.values(state.checks).some((c) => !c.facility_id);
  const people = () => (isPractice() ? STUB_PRACTICE_RESIDENTS : residents);
  const answersList = () => Object.entries(state.saved).map(([item_code, a]) => ({
    item_code, status: a.status, note: a.note ?? null, urgent: a.status === "not_met" && item_code === "MAR5", rows: a.rows || [] }));

  function validateRows(code, rows) {
    if (!Array.isArray(rows) || rows.length > 50) return "Rows must be a list of at most 50.";
    const seen = new Set();
    for (const r of rows) {
      const med = String(r?.medication_name ?? "").trim();
      if (!med || med.length > 100) return "Type the medication (1 to 100 characters) on every row.";
      if (!people().some((p) => p.id === r.resident_id)) return "Choose a resident who lives in this home on every row.";
      if (String(r.note ?? "").length > 300) return "A row note can be at most 300 characters.";
      if (code === "MAR5" && parseDays(r.days) === null) return "Enter a whole number of days, 0 or more.";
      const k = `${r.resident_id}|${med.toLowerCase()}`;
      if (seen.has(k)) return "The same resident and medication is listed twice.";
      seen.add(k);
    }
    return null;
  }
  const toRows = (code, rows) => rows.map((r) => {
    const n = code === "MAR5" ? parseDays(r.days) : null;
    return { resident_id: r.resident_id, resident_name: people().find((p) => p.id === r.resident_id)?.name || "", medication_name: String(r.medication_name).trim(),
      days: n, note: r.note ?? null, status: code === "MAR5" ? statusOf(n) : null, urgent: code === "MAR5" && n <= URGENT_MAX };
  });

  async function transport(name, args = {}) {
    state.calls.push({ name, args });
    if (!allowed) return err42501;
    if (name === "mar_check_items_list") return { data: { ok: true, items }, error: null };
    if (name === "mar_check_home_residents") {
      if (opts.refuse?.residents) return fail(opts.refuse.residents.code, opts.refuse.residents.error);
      return { data: { ok: true, practice: !args.p_facility_id, residents: args.p_facility_id ? residents : STUB_PRACTICE_RESIDENTS }, error: null };
    }
    if (name === "mar_check_start") {
      if (opts.refuse?.start) return { data: { ok: false, ...opts.refuse.start }, error: null };
      const wk = String(args.p_week_start || "");
      const [y, m, d] = wk.split("-").map(Number);
      if (new Date(Date.UTC(y, m - 1, d)).getUTCDay() !== 1) return fail("wrong_week", "The week must start on a Monday.");
      const id = "11111111-1111-4111-8111-111111111111";
      state.checks[id] = { id, status: opts.startStatus || "draft", week_start: wk, facility_id: args.p_facility_id || null };
      return { data: { ok: true, mar_check: { id, status: state.checks[id].status, facility_id: args.p_facility_id || null,
        is_practice: !args.p_facility_id, week_start: wk, due_date: due, submitted_at: null }, answers: answersList() }, error: null };
    }
    if (name === "mar_check_save") {
      if (opts.refuse?.save) return { data: { ok: false, ...opts.refuse.save }, error: null };
      for (const a of args.p_answers || []) {
        if (a.item_code === "MAR5") {
          if (!("rows" in a)) return fail("invalid_value", "Send the list of medications for question 5.");
        } else if (!["met", "needs_attention", "not_met"].includes(a.status)) {
          return fail("status_not_allowed", "Pick Yes, Needs attention or No.");
        } else if (a.status === "met" && Array.isArray(a.rows) && a.rows.length) {
          return fail("invalid_value", "A Yes answer has no rows.");
        }
        if ("rows" in a) { const bad = validateRows(a.item_code, a.rows); if (bad) return fail("invalid_value", bad); }
      }
      for (const a of args.p_answers || []) {
        if (a.item_code === "MAR5") {
          const rows = toRows("MAR5", a.rows);
          const min = rows.length ? Math.min(...rows.map((r) => r.days)) : null;
          state.saved.MAR5 = { status: min === null ? "met" : statusOf(min), note: a.note ?? null, rows };
        } else {
          const prev = state.saved[a.item_code];
          const rows = a.status === "met" ? [] : ("rows" in a ? toRows(a.item_code, a.rows) : (prev?.rows || []));
          state.saved[a.item_code] = { status: a.status, note: a.note ?? null, rows };
        }
      }
      return { data: { ok: true, saved: (args.p_answers || []).length }, error: null };
    }
    if (name === "mar_check_submit") {
      state.submitCount += 1;
      if (opts.refuse?.submit) return { data: { ok: false, ...opts.refuse.submit }, error: null };
      const choice = MAR_QUESTIONS.map(([c]) => c).filter((c) => c !== "MAR5");
      const missing = choice.filter((c) => !state.saved[c]);
      if (missing.length) return fail("answer_missing", "Answer all four Yes / Needs attention / No questions before you submit.", { missing });
      const missingRows = choice.filter((c) => ["needs_attention", "not_met"].includes(state.saved[c].status) && !(state.saved[c].rows || []).length);
      if (missingRows.length) return fail("answer_missing", "Add at least one resident and medication for each Needs attention or No answer.", { missing_rows: missingRows });
      if (!state.saved.MAR5) state.saved.MAR5 = { status: "met", note: null, rows: [] };
      const tasks = [];
      for (const [code, q] of MAR_QUESTIONS) {
        const a = state.saved[code];
        if (code === "MAR5") for (const r of a.rows) { if (r.days < MET_AT) tasks.push({ item_code: code, question_text: q, urgent: r.days <= URGENT_MAX, due_date: due }); }
        else if (["needs_attention", "not_met"].includes(a.status)) for (const r of a.rows) tasks.push({ item_code: code, question_text: q, urgent: false, due_date: due });
      }
      const urgentRows = tasks.filter((t) => t.urgent).length;
      if (isPractice()) return { data: { ok: true, already_submitted: false, tasks_created: 0, practice: true, urgent_alerts: 0, urgent_rows: urgentRows, tasks }, error: null };
      state.tasksCreated += tasks.length;
      return { data: { ok: true, already_submitted: false, tasks_created: tasks.length, urgent_alerts: urgentRows ? 1 : 0, urgent_rows: urgentRows, tasks }, error: null };
    }
    if (name === "mar_check_get") return { data: { ok: true, mar_check: {}, answers: answersList() }, error: null };
    return { data: null, error: { code: "42883", message: "function does not exist" } };
  }
  return { transport, state, items };
}
