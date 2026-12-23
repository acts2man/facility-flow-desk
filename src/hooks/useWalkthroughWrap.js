import { useMemo, useState } from "react";
import { todayLA } from "@/lib/dateLA";
import { setWalkthroughFixPlan } from "@/lib/overseerPortalApi";
import {
  findings as wrapFindings, resolvePicks, buildPlan, cleanExtras, caregiverRows, printGroups, wrapCounts, defaultDue, dueOk,
} from "@/lib/walkthroughWrap";

/**
 * The end of a walkthrough (owner decisions 2026-12-18), shared by the plain walkthrough and the guided visit: who fixes each
 * finding, the caregiver list's day and her own lines, kept with the on-phone draft (persist({ wrap })).
 * restored: the draft (its `wrap` is picked up). sections / answers: the walkthrough's. walkDate: the walkthrough's date (YYYY-MM-DD),
 * which a 602 / 603A / 625 counts its 2 weeks from.
 * sendPlan(wtId) writes the plan before Submit (walkthrough_set_fix_plan); { ok, error }. printData() is the caregiver list to print.
 */
export default function useWalkthroughWrap({ restored, persist, sections, answers, walkDate }) {
  const today = todayLA();
  const [picks, setPicks] = useState(() => restored?.wrap?.picks || {});
  const [listDue, setListDue] = useState(() => (dueOk(today, restored?.wrap?.listDue) ? restored.wrap.listDue : defaultDue(today)));
  const [extras, setExtras] = useState(() => (Array.isArray(restored?.wrap?.extras) ? restored.wrap.extras : []));
  const wrapList = useMemo(() => wrapFindings(sections, answers), [sections, answers]);
  const resolved = useMemo(() => resolvePicks(wrapList, picks, listDue, walkDate || today), [wrapList, picks, listDue, walkDate, today]);
  const wrapTally = useMemo(() => wrapCounts(resolved), [resolved]);

  function savePicks(next) { setPicks(next); persist({ wrap: { picks: next, listDue, extras } }); }
  function pickFix(key, fixBy) { savePicks({ ...picks, [key]: { ...(picks[key] || {}), fix_by: fixBy, offList: fixBy === "caregiver" ? true : picks[key]?.offList } }); }
  function toggleCaregiver(key, on) { savePicks({ ...picks, [key]: { ...(picks[key] || {}), fix_by: on ? "caregiver" : "self", offList: true } }); }
  function dueFor(key, ymd) { savePicks({ ...picks, [key]: { ...(picks[key] || {}), due: ymd } }); }
  function changeListDue(ymd) { setListDue(ymd); persist({ wrap: { picks, listDue: ymd, extras } }); }
  function changeExtras(next) { setExtras(next); persist({ wrap: { picks, listDue, extras: next } }); }
  const extraLines = () => cleanExtras(extras, listDue);
  async function sendPlan(wtId) {
    const lines = extraLines();
    if (!resolved.length && !lines.length) return { ok: true };
    const r = await setWalkthroughFixPlan(wtId, buildPlan(resolved), lines);
    return r?.ok ? { ok: true } : { ok: false, error: r?.error || null };
  }
  function printData() {
    const rows = caregiverRows(resolved, extras, listDue);
    return rows.length ? { groups: printGroups(today, rows), count: rows.length } : null;
  }
  const caregiverCandidates = resolved.filter((f) => f.fixBy === "caregiver" || picks[f.key]?.offList);
  return {
    today, picks, listDue, extras, wrapList, resolved, wrapTally, caregiverCandidates,
    pickFix, toggleCaregiver, dueFor, changeListDue, changeExtras, extraLines, sendPlan, printData,
  };
}
