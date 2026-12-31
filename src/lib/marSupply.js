// Supply countdown and "needs a person" prompts for a resident's bottles (PURE; shown on the MAR tab, nothing stored, no email).
// The countdown starts on the bottle's start date and runs for days_supply (the whole bottle, e.g. 90 days). A reorder
// prompt shows REORDER_LEAD_DAYS before run-out. That lead time was not settled in the meeting: it is a default, easy to change here.
export const REORDER_LEAD_DAYS = 14;
export const START_DATE_PROMPT_AFTER_DAYS = 3;

const DAY = 86400000;
function toUtc(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso || ""));
  return m ? Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : null;
}
function addDaysIso(iso, n) {
  const t = toUtc(iso);
  if (t === null) return null;
  return new Date(t + n * DAY).toISOString().slice(0, 10);
}
export function daysBetween(fromIso, toIso) {
  const a = toUtc(fromIso), b = toUtc(toIso);
  return a === null || b === null ? null : Math.round((b - a) / DAY);
}

/**
 * One bottle's state on `todayIso` (Pacific date from todayLA()). Returns
 * {state: 'no_start'|'ask_start'|'no_supply'|'ok'|'reorder'|'out', runOut, reorderOn, daysLeft, zeroRefills}.
 * 'no_start' = start date missing, bottle entered less than 3 days ago (nothing to say yet); 'ask_start' = 3 or more days.
 */
export function supplyStatus(med, todayIso, leadDays = REORDER_LEAD_DAYS) {
  const m = med || {};
  const start = typeof m.bottle_start_date === "string" ? m.bottle_start_date.slice(0, 10) : "";
  if (!start) {
    const entered = typeof m.created_at === "string" ? m.created_at.slice(0, 10) : "";
    const age = entered ? daysBetween(entered, todayIso) : null;
    return { state: age !== null && age >= START_DATE_PROMPT_AFTER_DAYS ? "ask_start" : "no_start", runOut: null, reorderOn: null, daysLeft: null, zeroRefills: false };
  }
  const supply = Number(m.days_supply);
  if (!Number.isInteger(supply) || supply < 1) return { state: "no_supply", runOut: null, reorderOn: null, daysLeft: null, zeroRefills: false };
  const runOut = addDaysIso(start, supply);
  const reorderOn = addDaysIso(runOut, -leadDays);
  const daysLeft = daysBetween(todayIso, runOut);
  const state = daysLeft <= 0 ? "out" : todayIso >= reorderOn ? "reorder" : "ok";
  return { state, runOut, reorderOn, daysLeft, zeroRefills: m.refills === 0 };
}

/** Plain prompts for the MAR tab, most urgent first. PRN, supplies and stopped medications are left out of start-date prompts only when not active. */
export function supplyAlerts(meds, todayIso) {
  const out = [];
  for (const m of meds || []) {
    if (m.is_supply === true) continue;
    const s = supplyStatus(m, todayIso);
    const name = m.medication_name || "Medication";
    if (s.state === "ask_start") out.push({ id: m.id, kind: "ask_start", rank: 2, text: `${name}: what date did you start this bottle?` });
    else if (s.state === "out") out.push({ id: m.id, kind: "out", rank: 0, text: `${name}: supply ran out ${s.runOut}.${s.zeroRefills ? " No refills left: call the doctor for a new prescription." : " Confirm the refill was requested."}` });
    else if (s.state === "reorder") out.push({ id: m.id, kind: "reorder", rank: 1, text: `${name}: about ${s.daysLeft} day${s.daysLeft === 1 ? "" : "s"} left (runs out ${s.runOut}).${s.zeroRefills ? " No refills left: call the doctor for a new prescription." : " Time to request a refill."}` });
  }
  return out.sort((a, b) => a.rank - b.rank);
}
