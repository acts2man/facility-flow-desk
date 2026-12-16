// Contract-shaped stub transport for the leadership report. TESTS ONLY.
// The two base responses are the recorded ones from supabase/tests/scorecard/samples/ (byte-identical copies in
// report.*.sample.json). Variants below change VALUES only (flag, lateness, null computed score, extra homes), never the shape.
import overview from "./report.week_overview.sample.json";
import getSubmitted from "./report.get_submitted.sample.json";
import getDraft from "./report.get_draft.sample.json";
import refused from "./report.refused_42501.sample.json";

export { overview as recordedOverview, getSubmitted as recordedGetSubmitted, getDraft as recordedGetDraft, refused as recordedRefusal };

const clone = (x) => JSON.parse(JSON.stringify(x));
const sixCard = overview.homes[0].kinds.resident; // recorded card

const card = (id, over = {}) => ({ ...clone(sixCard), id, ...over });
const scores = (over) => ({ ...clone(sixCard.scores), ...over });

export const IDS = {
  six: sixCard.id,
  flagged: "11111111-1111-4111-8111-111111111111",
  late: "22222222-2222-4222-8222-222222222222",
  noWalk: "33333333-3333-4333-8333-333333333333",
  draft: "44444444-4444-4444-8444-444444444444",
};

/** Home Six as recorded, a home with all three kinds (flagged / late / no walkthrough), a draft-only home, and Home Seven (no cards). */
export function variantOverview() {
  const base = clone(overview);
  base.homes.splice(1, 0, {
    facility_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", home_number: "12", name: "Test Home Twelve",
    kinds: {
      resident: card(IDS.flagged, { scores: scores({ gap: 3.4, gap_flag: true, computed: 8.1, overseer: 4.7 }) }),
      facility: card(IDS.late, { late_work_days: 2, due_date: "2027-09-10" }),
      staff: card(IDS.noWalk, { scores: scores({ computed: null, gap: null, gap_flag: false, overseer: 6.5 }) }),
    },
  }, {
    facility_id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", home_number: "14", name: "Test Home Fourteen",
    kinds: { staff: card(IDS.draft, { status: "draft", submitted_at: null, scores: scores({ computed: null, overseer: null, gap: null, counted_items: null }) }) },
  });
  return base;
}

/** scorecard_get answer for an id: the recorded submitted one, with the id swapped and (for `long`) a full-length reason. */
export function variantGet(id, { long = false } = {}) {
  const out = clone(getSubmitted);
  out.scorecard.id = id;
  if (long) {
    out.answers[1].reason = "The Monday walkthrough showed this item as needing attention, but when I looked again on Thursday the whole thing had been fixed and re-checked with the staff member who owns it. " +
      "I rated it higher for that reason. Both views are noted here on purpose.";
    out.scorecard.notes = "Line one of the notes.\nLine two of the notes.";
  }
  return out;
}

/**
 * makeStubTransport({ overview, gets, fail }) -> async (name, args) => { data, error }, with `.calls`.
 * gets: { [scorecardId]: scorecard_get response }. fail: "refused" | "missing" | "throw" | "malformed" fails every call.
 */
export function makeStubTransport({ overview: ov = overview, gets = {}, fail = null } = {}) {
  const calls = [];
  const fn = async (name, args) => {
    calls.push({ name, args });
    if (fail === "refused") return { data: null, error: { code: refused.err, message: refused.msg } };
    if (fail === "missing") return { data: null, error: { code: "PGRST202", message: "Could not find the function" } };
    if (fail === "throw") throw new Error("network down");
    if (fail === "malformed") return { data: null, error: null };
    if (name === "scorecard_week_overview") {
      // Real function: a non-Monday week_start is a state refusal, not a raise (same sentence as samples/start_wrong_week.json).
      if (new Date(`${args.p_week_start}T00:00:00Z`).getUTCDay() !== 1) {
        return { data: { ok: false, code: "wrong_week", error: "A scorecard week starts on a Monday." }, error: null };
      }
      return { data: ov, error: null };
    }
    if (name === "scorecard_get") {
      const r = gets[args.p_scorecard_id];
      // Real scorecard_get raises 42501 for a missing OR unreadable scorecard (migration: "if not found or not (...) then raise ... 42501").
      return r ? { data: r, error: null } : { data: null, error: { code: refused.err, message: refused.msg } };
    }
    return { data: null, error: { code: "PGRST202", message: "Could not find the function" } };
  };
  fn.calls = calls;
  return fn;
}
