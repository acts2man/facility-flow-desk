// Contract-shaped stand-in for the MAR check RPCs (TESTS ONLY). It answers in exactly the shapes the migration gives:
// {ok:true,...}, {ok:false, code, error}, and a Postgres-style { error:{ code:'42501' } } for a permission failure.
// It repeats the database's rules (roster, the 11 checks, days limits, same-day tasks) so a screen test sees the same answers.
export const MAR_QUESTIONS = [
  ["MAR1", "What is on site matches the medication list"],
  ["MAR2", "The quantity left matches the dosage that should remain"],
  ["MAR3", "Nothing is expired"],
  ["MAR4", "Old prescriptions are disposed of"],
  ["MAR5", "Days of supply left"],
  ["MAR6", "MAR is signed and live"],
  ["MAR7", "PRN log is filled out completely"],
  ["MAR8", "Refrigerated meds are locked properly"],
  ["MAR9", "Medication list is updated, including OTC"],
  ["MAR10", "Equipment orders are on file (bed, wheelchair, walker, etc.)"],
  ["MAR11", "Centrally stored record (LIC 622) is filled out correctly, with start dates"],
];
export const STUB_RESIDENTS = [{ id: "res-a", name: "Alder Test" }, { id: "res-b", name: "Birch Test" }];
export const STUB_PRACTICE_RESIDENTS = [{ id: "pra-1", name: "Sample Resident One" }, { id: "pra-2", name: "Sample Resident Two" }, { id: "pra-3", name: "Sample Resident Three" }];
// the same two numbers as the database's days limits (a test pins them against the migration)
const MET_AT = 15, URGENT_MAX = 7, NOTICE_MAX = 21;
const NA_ON_HOLD = ["MAR6", "MAR7"];
const FLAGGED = ["needs_attention", "not_met"];

/**
 * opts.allowed     false -> every call fails with 42501
 * opts.refuse      { start|save|submit: {code, error} } -> that call answers {ok:false,...}
 * opts.startStatus 'draft' | 'submitted'
 * opts.dueDate     due date the stub puts on tasks it "creates"
 * opts.residents   the roster of a real home [{id,name}]
 * opts.left        ids of residents the first start reports as having left
 * opts.hold        ids of residents on hospital hold (checks 6 and 7 not applicable; unanswered = Yes)
 */
export function createMarCheckStub(opts = {}) {
  const state = { calls: [], saved: {}, checks: {}, submitCount: 0, tasksCreated: 0 };
  const allowed = opts.allowed !== false;
  const items = MAR_QUESTIONS.map(([code, question_text], i) => ({ code, sort: i + 1, question_text, answer_kind: code === "MAR5" ? "days" : "choice" }));
  const due = opts.dueDate || "2026-12-07";
  const roster = opts.residents || STUB_RESIDENTS;
  const parseDays = (v) => { const t = String(v ?? "").trim(); return /^[0-9]{1,4}$/.test(t) && Number(t) <= 3650 ? Number(t) : null; };
  const err42501 = { data: null, error: { code: "42501", message: "You do not have access to this." } };
  const fail = (code, error, extra = {}) => ({ data: { ok: false, code, error, ...extra }, error: null });
  const isPractice = () => Object.values(state.checks).some((c) => !c.facility_id);
  const people = () => (isPractice() ? STUB_PRACTICE_RESIDENTS : roster);
  const residentsJson = () => people().map((p) => {
    const s = state.saved[p.id];
    return { resident_id: p.id, resident_name: p.name, status: s?.status ?? null, note: s?.note ?? null, left: (opts.left || []).includes(p.id), issues: s?.issues || [], notices: s?.notices || [],
      on_hold: (opts.hold || []).includes(p.id), na_codes: (opts.hold || []).includes(p.id) ? NA_ON_HOLD : [] };
  });

  async function transport(name, args = {}) {
    state.calls.push({ name, args });
    if (!allowed) return err42501;
    if (name === "mar_check_items_list") return { data: { ok: true, items }, error: null };
    if (name === "mar_check_home_residents") return { data: { ok: true, practice: !args.p_facility_id, residents: args.p_facility_id ? roster : STUB_PRACTICE_RESIDENTS }, error: null };
    if (name === "mar_check_start") {
      if (opts.refuse?.start) return { data: { ok: false, ...opts.refuse.start }, error: null };
      const wk = String(args.p_week_start || "");
      const [y, m, d] = wk.split("-").map(Number);
      if (new Date(Date.UTC(y, m - 1, d)).getUTCDay() !== 1) return fail("wrong_week", "The week must start on a Monday.");
      const id = "11111111-1111-4111-8111-111111111111";
      state.checks[id] = { id, status: opts.startStatus || "draft", week_start: wk, facility_id: args.p_facility_id || null };
      return { data: { ok: true, mar_check: { id, status: state.checks[id].status, facility_id: args.p_facility_id || null,
        is_practice: !args.p_facility_id, week_start: wk, due_date: due, submitted_at: null }, residents: residentsJson() }, error: null };
    }
    if (name === "mar_check_save") {
      if (opts.refuse?.save) return { data: { ok: false, ...opts.refuse.save }, error: null };
      const next = {};
      for (const a of args.p_answers || []) {
        if (!people().some((p) => p.id === a.resident_id) || (opts.left || []).includes(a.resident_id)) return fail("invalid_value", "That resident is not in this home.");
        if (!["met", ...FLAGGED].includes(a.status)) return fail("status_not_allowed", "Pick Yes, Needs attention or No.");
        const issues = a.issues || [];
        if (a.status === "met" && issues.length) return fail("invalid_value", "A Yes answer has no problems.");
        const seen = new Set(); const out = [];
        for (const i of issues) {
          if (!items.some((x) => x.code === i.item_code)) return fail("unknown_item", "Unknown check.");
          if (NA_ON_HOLD.includes(i.item_code) && (opts.hold || []).includes(a.resident_id)) return fail("not_applicable", "That check does not apply while the resident is on hospital hold.");
          const days = i.item_code === "MAR5";
          const med = String(i.medication_name ?? "").trim();
          if (!days && med) return fail("invalid_value", "Only the days of supply check names a medication.");
          if (days && (!med || med.length > 100)) return fail("invalid_value", "Type the medication (1 to 100 characters).");
          const n = days ? parseDays(i.days) : null;
          if (days && n === null) return fail("invalid_value", "Enter a whole number of days, 0 or more.");
          if (days && n >= MET_AT) return fail("invalid_value", "15 or more days of supply is fine and is not a problem.");
          const k = `${i.item_code}|${med.toLowerCase()}`;
          if (seen.has(k)) return fail("invalid_value", "The same problem is listed twice for one resident.");
          seen.add(k);
          out.push({ id: `iss-${out.length}`, item_code: i.item_code, medication_name: days ? med : null, days: n, note: i.note ?? null,
            status: days ? (n > URGENT_MAX ? "needs_attention" : "not_met") : a.status, urgent: days && n <= URGENT_MAX, task_id: null });
        }
        const forced = out.some((x) => x.urgent) && a.status !== "met" ? "not_met" : a.status;
        const notices = [];
        if ("notices" in a) {
          const seenN = new Set();
          for (const n of a.notices || []) {
            const d = parseDays(n.days); const med = String(n.medication_name ?? "").trim();
            if (!med) return fail("invalid_value", "Type the medication (1 to 100 characters).");
            if (d === null) return fail("invalid_value", "Enter a whole number of days, 0 or more.");
            if (d < MET_AT || d > NOTICE_MAX) return fail("invalid_value", `A notice is for ${MET_AT} to ${NOTICE_MAX} days of supply.`);
            if (seenN.has(med.toLowerCase())) return fail("invalid_value", "The same medication is listed twice for one resident.");
            seenN.add(med.toLowerCase());
            notices.push({ id: `n-${notices.length}`, medication_name: med, days: d, order_now: !!n.order_now, task_id: null });
          }
        }
        next[a.resident_id] = { status: forced, note: a.note ?? null, issues: a.status === "met" ? [] : ("issues" in a ? out : state.saved[a.resident_id]?.issues || []),
          notices: "notices" in a ? notices : (state.saved[a.resident_id]?.notices || []) };
      }
      Object.assign(state.saved, next);
      return { data: { ok: true, saved: (args.p_answers || []).length }, error: null };
    }
    if (name === "mar_check_submit") {
      state.submitCount += 1;
      if (opts.refuse?.submit) return { data: { ok: false, ...opts.refuse.submit }, error: null };
      const live = people().filter((p) => !(opts.left || []).includes(p.id));
      for (const p of live) if ((opts.hold || []).includes(p.id) && !state.saved[p.id]?.status) state.saved[p.id] = { status: "met", note: null, issues: [] };
      const missing = live.filter((p) => !state.saved[p.id]?.status).map((p) => p.id);
      if (missing.length) return fail("answer_missing", "Answer every resident before you submit.", { missing_residents: missing });
      const noIssue = live.filter((p) => FLAGGED.includes(state.saved[p.id].status) && !state.saved[p.id].issues.length).map((p) => p.id);
      if (noIssue.length) return fail("answer_missing", "Tick at least one problem for each resident marked Needs attention or No.", { missing_issues: noIssue });
      const tasks = [];
      for (const p of live) for (const i of state.saved[p.id].issues) {
        tasks.push({ task_id: `t-${tasks.length}`, item_code: i.item_code, question_text: MAR_QUESTIONS.find(([c]) => c === i.item_code)[1], resident_id: p.id, due_date: due, urgent: i.urgent });
      }
      const urgent = tasks.filter((t) => t.urgent).length;
      const orderTasks = [];
      for (const p of live) for (const n of state.saved[p.id].notices || []) if (n.order_now) orderTasks.push({ task_id: `o-${orderTasks.length}`, resident_id: p.id, due_date: opts.thursday || "2026-12-10" });
      if (isPractice()) return { data: { ok: true, already_submitted: false, tasks_created: 0, practice: true, urgent_alerts: 0, urgent_issues: urgent, tasks, order_tasks_created: 0, order_tasks: [] }, error: null };
      state.tasksCreated += tasks.length; state.orderTasksCreated = (state.orderTasksCreated || 0) + orderTasks.length;
      return { data: { ok: true, already_submitted: false, tasks_created: tasks.length, urgent_alerts: urgent ? 1 : 0, urgent_issues: urgent, tasks, order_tasks_created: orderTasks.length, order_tasks: orderTasks }, error: null };
    }
    if (name === "mar_check_get") return { data: { ok: true, mar_check: {}, residents: residentsJson() }, error: null };
    return { data: null, error: { code: "42883", message: "function does not exist" } };
  }
  return { transport, state, items };
}
