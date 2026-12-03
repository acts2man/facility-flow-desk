// Contract-shaped stand-in for the five MAR check RPCs (TESTS ONLY). It answers in exactly the shapes the contract and the
// migration give: {ok:true,...}, {ok:false, code, error}, and a Postgres-style { error:{ code:'42501' } } for a permission failure.
// It holds no medication or resident data: the only text it knows is the five questions.
export const MAR_QUESTIONS = [
  ["MAR1", "what is on-site matches the med list"],
  ["MAR2", "quantity left matches the dosage that should remain"],
  ["MAR3", "nothing is expired"],
  ["MAR4", "old prescriptions are disposed of"],
  ["MAR5", "Fewest days of supply left on any medication in this home"],
];

/**
 * opts.allowed        false -> every call fails with 42501
 * opts.refuse         { start|save|submit: {code, error} } -> that call answers {ok:false,...}
 * opts.existing       answers [{item_code,status,note}] already saved on the check the first start returns
 * opts.startStatus    'draft' | 'submitted'
 * opts.dueDate        due date the stub puts on tasks it "creates"
 */
export function createMarCheckStub(opts = {}) {
  const state = { calls: [], saved: {}, checks: {}, submitCount: 0, tasksCreated: 0 };
  const allowed = opts.allowed !== false;
  const items = MAR_QUESTIONS.map(([code, question_text], i) => ({ code, sort: i + 1, question_text, answer_kind: code === "MAR5" ? "days" : "choice" }));
  const due = opts.dueDate || "2026-12-07"; // tasks are due the day the check is done
  // the database's rule for the number question (the stub repeats it so a screen test sees the same answers)
  const parseDays = (a) => {
    const t = String(a.days ?? "").trim();
    return /^[0-9]{1,4}$/.test(t) && Number(t) <= 3650 ? Number(t) : null;
  };
  const fromDays = (n) => (n >= 15 ? "met" : n >= 7 ? "needs_attention" : "not_met");
  for (const a of opts.existing || []) state.saved[a.item_code] = { status: a.status, note: a.note ?? null, days: a.days ?? null };

  const err42501 = { data: null, error: { code: "42501", message: "You do not have access to this." } };
  const answersList = () => Object.entries(state.saved).map(([item_code, a]) =>
    ({ item_code, status: a.status, days: a.days ?? null, urgent: a.days != null && a.days < 7, note: a.note, task_id: null }));

  async function transport(name, args = {}) {
    state.calls.push({ name, args });
    if (!allowed) return err42501;
    if (name === "mar_check_items_list") return { data: { ok: true, items }, error: null };
    if (name === "mar_check_start") {
      if (opts.refuse?.start) return { data: { ok: false, ...opts.refuse.start }, error: null };
      const wk = String(args.p_week_start || "");
      const [y, m, d] = wk.split("-").map(Number);
      if (new Date(Date.UTC(y, m - 1, d)).getUTCDay() !== 1) {
        return { data: { ok: false, code: "wrong_week", error: "The week must start on a Monday." }, error: null };
      }
      const id = "11111111-1111-4111-8111-111111111111";
      state.checks[id] = { id, status: opts.startStatus || "draft", week_start: wk, facility_id: args.p_facility_id || null };
      return { data: { ok: true, mar_check: { id, status: state.checks[id].status, facility_id: args.p_facility_id || null,
        is_practice: !args.p_facility_id, week_start: wk, due_date: due, submitted_at: null }, answers: answersList() }, error: null };
    }
    if (name === "mar_check_save") {
      if (opts.refuse?.save) return { data: { ok: false, ...opts.refuse.save }, error: null };
      for (const a of args.p_answers || []) {
        if (a.item_code === "MAR5") {
          if (parseDays(a) === null) return { data: { ok: false, code: "invalid_value", error: "Enter a whole number of days, 0 or more." }, error: null };
        } else if (!["met", "needs_attention", "not_met"].includes(a.status)) {
          return { data: { ok: false, code: "status_not_allowed", error: "Pick Yes, Needs attention or No." }, error: null };
        }
      }
      for (const a of args.p_answers || []) {
        if (a.item_code === "MAR5") state.saved.MAR5 = { status: fromDays(parseDays(a)), days: parseDays(a), note: a.note ?? null };
        else state.saved[a.item_code] = { status: a.status, note: a.note ?? null, days: null };
      }
      return { data: { ok: true, saved: (args.p_answers || []).length }, error: null };
    }
    if (name === "mar_check_submit") {
      state.submitCount += 1;
      if (opts.refuse?.submit) return { data: { ok: false, ...opts.refuse.submit }, error: null };
      const missing = MAR_QUESTIONS.map(([c]) => c).filter((c) => !state.saved[c]);
      if (missing.length) {
        return { data: { ok: false, code: "answer_missing", missing, error: "Answer all five questions before you submit." }, error: null };
      }
      const flagged = MAR_QUESTIONS.filter(([c]) => ["needs_attention", "not_met"].includes(state.saved[c].status));
      const practice = Object.values(state.checks).some((c) => !c.facility_id);
      if (practice) {
        return { data: { ok: true, already_submitted: false, tasks_created: 0, practice: true,
          tasks: flagged.map(([c, q]) => ({ item_code: c, question_text: q })) }, error: null };
      }
      state.tasksCreated += flagged.length;
      const urgent = state.saved.MAR5 && state.saved.MAR5.days != null && state.saved.MAR5.days < 7;
      return { data: { ok: true, already_submitted: false, tasks_created: flagged.length, urgent_alerts: urgent ? 1 : 0,
        tasks: flagged.map(([, q]) => ({ task_id: "t", question_text: q, due_date: due })) }, error: null };
    }
    if (name === "mar_check_get") return { data: { ok: true, mar_check: {}, answers: answersList() }, error: null };
    return { data: null, error: { code: "42883", message: "function does not exist" } };
  }
  return { transport, state, items };
}
