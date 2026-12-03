import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { ChevronDown, ChevronRight, Loader2, CheckCircle2, Lightbulb, Timer } from "lucide-react";
import { useOverseerAccess } from "@/hooks/useOverseerAccess";
import { todayLA } from "@/lib/dateLA";
import PracticeBanner from "../PracticeBanner";
import StampPanel from "../StampPanel";
import WalkthroughItemRow from "../WalkthroughItemRow";
import { useWalkthroughAnswers } from "@/hooks/useWalkthroughAnswers";
import { emptyStamps, fillStampSides, readLocation } from "@/lib/stampLogic";
import PinnedActionBar from "@/components/overseer/PinnedActionBar";
import { loadStampState } from "@/lib/stampApi";
import {
  walkthroughItemsList, walkthroughStart, saveAnswers, submitWalkthrough, newClientKey,
} from "@/lib/overseerPortalApi";
import {
  submitGate, facilityArg, groupSections, sectionProgress, reviewCounts, firstBlocker, visibleRows,
  submitSummary, NOT_AVAILABLE,
} from "@/lib/overseerWalkthroughLogic";
import {
  STEPS, STEP_COUNT, WALKTHROUGH_STEP, CLOSE_STEP_TASKS_ON_NEXT, parseVisit, parsePractice, resumeStepIndex, isLaterPacificDay, reasonNeeded, reasonBlocker, stepGuides,
  elapsedMinutes, toMs, formatClock, visitState, stepState, reasonRequired, OVERRUN_REASONS, nextStepClosesTask, nextStepIndex, hintFor, minutesLabel,
  sessionKey, saveSession, loadSession, clockOffsetMs, serverNowMs, clearSession,
} from "@/lib/visitLogic";
import {
  visitGet, visitStepsGet, visitStepMark, visitSetOverReason, visitCloseStepTask, visitCloseWalkthroughTask,
} from "@/lib/visitApi";

const STATE_CLASS = {
  ok: "border-slate-300 bg-white text-slate-900",
  over: "border-amber-500 bg-amber-50 text-amber-900",
  overrun: "border-red-500 bg-red-50 text-red-900",
};

// Shown once when visit_get answers no_visit after a real arrival (a walkthrough stamped before the visit table existed): she is never stranded.
export const NO_VISIT_MESSAGE = "Timing is not available for this visit. You can still finish it.";
const TRY_AGAIN_BTN = "inline-flex items-center min-h-11 px-2 underline"; // a tap target of at least 44px
const REASON_VALUES = OVERRUN_REASONS.map((r) => r.value);
// What the session store may hold for the over-time reason: a picker value and its text, nothing else.
function savedReason(r) {
  if (!r || typeof r !== "object") return { value: "", text: "" };
  return { value: REASON_VALUES.includes(r.value) ? r.value : "", text: typeof r.text === "string" ? r.text.slice(0, 500) : "" };
}

function storage() { try { return window.localStorage; } catch { return null; } }

/**
 * The guided visit: one clock from the arrival photo to the departure photo, five steps she moves through herself.
 * Props: facilityId (string|null), isPractice, careHome?, onDone?()
 * Practice shows the clock and stores nothing: no walkthrough, photo, task or session is written (readers only).
 */
export default function GuidedVisit({ facilityId = null, isPractice = false, careHome, onDone }) {
  const { loading: accessLoading, access } = useOverseerAccess();
  const gate = submitGate({ isPractice, access: accessLoading ? null : access });
  const skey = sessionKey(facilityId, isPractice);

  const saved = useRef(isPractice ? null : loadSession(storage(), skey));
  const [clientKey] = useState(() => saved.current?.clientKey || newClientKey());

  const [phase, setPhase] = useState("loading"); // loading | start | arrival | visit | checkout | done
  const [loadError, setLoadError] = useState("");
  const [items, setItems] = useState(null);
  const [stepRows, setStepRows] = useState([]); // visit_steps_get: tip texts
  const [wt, setWt] = useState(null);
  const [visit, setVisit] = useState(null); // visit_get's visit (parseVisit), or null until it has loaded. Kept when a later refresh fails.
  const visitRef = useRef(null);
  const [visitLoad, setVisitLoad] = useState("idle"); // idle | loading | ok | failed | no_visit
  const lastLoad = useRef("idle"); // how the LATEST visit_get ended: ok | failed | no_visit (beforeDepart reads this right after its own read)
  const [stepNote, setStepNote] = useState("");
  const [open, setOpen] = useState({});
  const [stepIndex, setStepIndex] = useState(saved.current?.stepIndex ?? 0);
  const [stepStarts, setStepStarts] = useState(saved.current?.stepStarts || []); // ms at which each step was entered
  const [arrivalMs, setArrivalMs] = useState(null);
  const [departureMs, setDepartureMs] = useState(null);
  // Server minus device clock, measured when the arrival is saved (and kept for a reload on this phone). 0 = trust the device clock.
  const offsetRef = useRef(isPractice ? 0 : Number(saved.current?.offsetMs) || 0);
  const [now, setNow] = useState(() => serverNowMs(Date.now(), offsetRef.current));
  const [tipOpen, setTipOpen] = useState(false);
  const [stamps, setStamps] = useState(emptyStamps); // StampPanel's value: { arrival: { at, photo, location }, departure: same }
  const [reason, setReason] = useState(() => (isPractice ? { value: "", text: "" } : savedReason(saved.current?.reason))); // kept in the session store (never in Practice)
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState(null);
  const submitting = useRef(false);
  const reasonSavedKey = useRef(null);
  const startedSteps = useRef(new Set());

  // The answers, their on-phone draft and their save queue live in useWalkthroughAnswers (Rows chat). This screen only supplies the save call:
  // Practice saves nothing to the server, a real visit saves through saveAnswers. persistDraft is false in Practice: the hook then never reads,
  // writes or deletes the on-phone draft, so Practice leaves nothing on the phone.
  const saveFn = useCallback((id, patch) => (isPractice ? Promise.resolve({ ok: true }) : saveAnswers(id, patch)), [isPractice]);
  const {
    answers, saveState, rowNote, flush, change, addRow, changeName, commitRowName, commitPendingNames, changeRowAnswer, removeRowAt, discardDraft,
  } = useWalkthroughAnswers({ walkthroughId: wt?.id, clientKey, saveFn, persistDraft: !isPractice });
  const reasonRef = useRef(reason);
  reasonRef.current = reason;

  // ---- load: items and the five steps' tip texts (readers only, safe in practice) ----------------------------------------------------------
  useEffect(() => {
    let live = true;
    (async () => {
      const [it, st] = await Promise.all([walkthroughItemsList(), visitStepsGet()]);
      if (!live) return;
      if (st?.ok) setStepRows(st.steps || []);
      if (it?.ok) {
        // Practice stores no photo, so a "photo required" item must not trap the practice visit.
        setItems((it.items || []).map((i) => (isPractice && i.photo_requirement === "required" ? { ...i, photo_requirement: "optional" } : i)));
        setPhase("start");
      } else {
        setItems([]); setLoadError(it?.error || NOT_AVAILABLE);
      }
    })();
    return () => { live = false; };
  }, [isPractice]);

  // Allowed minutes, home count and grace come from the server's visit_get, never from a calculation here: a real visit's stored visit, and for Practice
  // the real counts visit_get returns on the Practice walkthrough. Until it has loaded there is no allowed time (the screen says "Loading").
  const allowed = visit ? visit.allowed : null;
  const grace = visit ? visit.grace : 0;
  const guides = useMemo(() => stepGuides(allowed), [allowed]);
  const sections = useMemo(() => groupSections(items), [items]);
  const counts = useMemo(() => reviewCounts(items, answers), [items, answers]);
  const blocker = useMemo(() => firstBlocker(items, answers), [items, answers]);

  // ---- the clock -----------------------------------------------------------------------------------------------------
  const running = (phase === "visit" || phase === "checkout") && arrivalMs != null && departureMs == null;
  useEffect(() => {
    if (!running) return undefined;
    const t = setInterval(() => setNow(serverNowMs(Date.now(), offsetRef.current)), 1000);
    return () => clearInterval(t);
  }, [running]);
  const elapsed = elapsedMinutes({ arrivalMs, departureMs, nowMs: now });
  const vState = visitState(elapsed, allowed, grace);
  const stepElapsed = stepStarts[stepIndex] != null ? Math.max(0, ((departureMs ?? now) - stepStarts[stepIndex]) / 60000) : 0;
  const sState = stepState(stepElapsed, guides ? guides[stepIndex] : NaN);

  const persist = useCallback((next) => {
    if (isPractice) return;
    saveSession(storage(), skey, { clientKey, stepIndex, stepStarts, offsetMs: offsetRef.current, reason: reasonRef.current, ...next });
  }, [isPractice, skey, clientKey, stepIndex, stepStarts]);

  // The over-time reason (choice and typed text) is kept in the session store as she types, so a closed tab at check-out keeps it. Never in Practice.
  useEffect(() => {
    if (isPractice || !wt?.id || (phase !== "visit" && phase !== "checkout")) return;
    persist({});
  }, [reason, phase, wt?.id, isPractice, persist]);

  // ---- entering the visit --------------------------------------------------------------------------------------------
  function enterVisit(arrMs, startsFromSaved, nextPhase = "visit") {
    setArrivalMs(arrMs);
    setStepStarts(startsFromSaved?.length ? startsFromSaved : [arrMs]);
    setNow(serverNowMs(Date.now(), offsetRef.current));
    setPhase(nextPhase);
  }

  // Reads the visit (visit_get): allowed minutes, home count, grace, the server's live "over" and server_now. Until it has loaded the screen says
  // "Loading" and demands no reason. A failed refresh keeps the last good answer. server_now also corrects the displayed clock.
  async function loadVisit(walkthroughId) {
    if (!walkthroughId) return null;
    if (!visitRef.current) setVisitLoad("loading");
    const sentMs = Date.now();
    const r = await visitGet({ walkthroughId });
    const receivedMs = Date.now();
    // Practice answers { practice:true, home_count, allowed_minutes, grace_minutes, enforce, server_now } and nothing else; a real walkthrough answers { visit }.
    const v = !r?.ok ? null : isPractice ? parsePractice(r) : r.practice ? null : parseVisit(r.visit);
    if (!v) {
      // no_visit (and only that code) is "there is no timing for this walkthrough"; a network failure, 42501 or anything else is "failed".
      const noVisit = !isPractice && r?.ok === false && r.code === "no_visit";
      lastLoad.current = noVisit ? "no_visit" : "failed";
      if (!visitRef.current) setVisitLoad(noVisit ? "no_visit" : "failed");
      return null;
    }
    lastLoad.current = "ok";
    if (!isPractice && v.serverNowMs != null) {
      offsetRef.current = clockOffsetMs({ serverMs: v.serverNowMs, sentMs, receivedMs });
      setNow(serverNowMs(Date.now(), offsetRef.current));
    }
    visitRef.current = v; setVisit(v); setVisitLoad("ok");
    return v;
  }

  // Real visit: starts (or finds) the walkthrough. If its arrival is already stamped (reload, or another phone) the server decides where she is:
  //   - departure already stamped -> check-out;
  //   - a visit left open from an earlier day (no_checkout) -> straight to check-out with the notice. No step is shown, so no step_mark call is sent;
  //   - otherwise the FIRST step with no recorded end (visit_get steps); all five ended -> check-out.
  // If visit_get cannot be read, this phone's saved step is used (and step 1 when there is none).
  // Practice starts a real Practice walkthrough (no facility), like WalkthroughForm does, and reads the real counts from visit_get; it stores no step,
  // reason or location.
  async function start() {
    setBusy(true); setError("");
    const r = await walkthroughStart(facilityArg(isPractice, facilityId), todayLA(), clientKey);
    if (!r?.ok) { setBusy(false); setError(r?.error || NOT_AVAILABLE); return; }
    const w = r.walkthrough;
    setWt(w);
    if (isPractice) { await loadVisit(w.id); setBusy(false); setPhase("arrival"); return; }
    persist({});
    if (!w.arrival_at) { setBusy(false); setPhase("arrival"); return; }
    // Resuming a stamped walkthrough: how each stamp was made (photo or skipped) and where the phone was come from the database through StampPanel's
    // own resume call, loadStampState(walkthroughId). It only fills photo and location that are still null, so it never overwrites a stamp made since.
    loadStampState(w.id).then((st) => { if (st?.ok && st.sides) setStamps((prev) => fillStampSides(prev, st.sides)); }).catch(() => {});
    // Reload or second device: the clock is the server's arrival time, never a restart.
    const arrMs = toMs(w.arrival_at);
    const dep = toMs(w.departure_at);
    setDepartureMs(dep);
    if (dep != null) {
      loadVisit(w.id);
      setBusy(false);
      setStepIndex(STEP_COUNT - 1);
      enterVisit(arrMs, saved.current?.stepStarts, "checkout");
      return;
    }
    const v = await loadVisit(w.id);
    setBusy(false);
    const lateDay = v ? v.noCheckout : isLaterPacificDay(arrMs, Date.now());
    const idx = v ? resumeStepIndex(v.steps) : null;
    if (lateDay || idx === STEP_COUNT) {
      setStepIndex(STEP_COUNT - 1);
      enterVisit(arrMs, v ? stepStartsFrom(v.steps, arrMs, STEP_COUNT - 1) : saved.current?.stepStarts, "checkout");
      return;
    }
    if (v) {
      for (const row of v.steps) if (row.startedMs != null) startedSteps.current.add(row.stepNo); // their start is already on the server
      setStepIndex(idx);
      enterVisit(arrMs, stepStartsFrom(v.steps, arrMs, idx));
      return;
    }
    if (saved.current?.stepIndex != null) setStepIndex(Math.min(saved.current.stepIndex, STEP_COUNT - 1));
    enterVisit(arrMs, saved.current?.stepStarts);
  }

  // The time each step was entered, from the server's step rows (server clock, the same clock the screen shows). A step with no start yet starts now.
  function stepStartsFrom(steps, arrMs, upTo) {
    const out = [];
    for (let i = 0; i <= upTo; i++) {
      const row = steps.find((x) => x.stepNo === i + 1);
      out[i] = row?.startedMs ?? (i === 0 ? arrMs : null);
    }
    if (out[upTo] == null) out[upTo] = serverNowMs(Date.now(), offsetRef.current);
    return out;
  }

  // A saved, unfinished real visit resumes by itself once the lists have loaded.
  const resumed = useRef(false);
  useEffect(() => {
    if (phase === "start" && !isPractice && saved.current && !resumed.current) { resumed.current = true; start(); }
  }, [phase]);

  // Practice has no photo: its clock starts and stops on a local button and nothing is stored.
  // Practice asks the phone where it is, once per button press, so she meets the real permission question. The answer is thrown away: it is never
  // awaited (the clock moves first), never stored, never sent. readLocation never rejects and gives up by itself if the phone never answers.
  function askPhoneLocationAndForget() {
    try {
      const geo = typeof navigator !== "undefined" ? navigator.geolocation : null;
      readLocation(geo).catch(() => {});
    } catch { /* location is never allowed to hold up the clock */ }
  }
  function arrivePractice() { enterVisit(Date.now()); askPhoneLocationAndForget(); }

  // StampPanel owns the arrival and departure photo (with skip and location). It reports each side through onChange; this screen reacts to the
  // moment `at` appears. `at` is the SERVER's stamp time. The panel can call onChange twice for one record (stamp, then the location answer).
  const arrivedRef = useRef(false);
  const stampValue = useMemo(() => ({
    arrival: { ...stamps.arrival, at: wt?.arrival_at ?? stamps.arrival.at },
    departure: { ...stamps.departure, at: wt?.departure_at ?? stamps.departure.at },
  }), [stamps, wt?.arrival_at, wt?.departure_at]);
  function onStampChange(kind, next) {
    const side = next?.[kind];
    if (!side) return;
    setStamps((prev) => ({ ...prev, [kind]: side }));
    if (!side.at) return;
    setWt((w) => (w ? { ...w, [`${kind}_at`]: side.at } : w));
    if (kind === "arrival" && !arrivedRef.current) {
      arrivedRef.current = true;
      const ms = toMs(side.at);
      const t = Date.now();
      // Provisional: the stamp has just been answered, so the server's arrival time is about "now". visit_get's server_now (below) then corrects it.
      offsetRef.current = clockOffsetMs({ serverMs: ms, sentMs: t, receivedMs: t });
      persist({ stepStarts: [ms] });
      enterVisit(ms);
      loadVisit(wt?.id);
    }
    if (kind === "departure") setDepartureMs((cur) => cur ?? toMs(side.at));
  }

  // ---- Next step -----------------------------------------------------------------------------------------------------
  // For Monday "Next step" only saves the step time: it never closes a task and never blocks (CLOSE_STEP_TASKS_ON_NEXT is false). One attempt, no
  // retry and no queue: if there is no signal the step still advances and a small note says the time was not saved.
  async function nextStep() {
    if (busy) return;
    setBusy(true); setError(""); setStepNote("");
    if (stepIndex === WALKTHROUGH_STEP) commitPendingNames(); // a name still being typed is settled when she leaves the walkthrough step
    try {
      if (CLOSE_STEP_TASKS_ON_NEXT && !isPractice && nextStepClosesTask(stepIndex)) {
        // Dormant until the step tasks exist (contract V3, after 12/7): closes that step's task, except the walkthrough step.
        const v = visitRef.current || (await loadVisit(wt.id));
        if (!v) throw new Error(NOT_AVAILABLE);
        const r = await visitCloseStepTask({ visitId: v.visitId, step: stepIndex + 1 });
        if (!r?.ok) throw new Error(r?.error || NOT_AVAILABLE);
      }
      const to = nextStepIndex(stepIndex);
      const t = serverNowMs(Date.now(), offsetRef.current);
      markStep("end", stepIndex + 1); // the next step's "start" is sent by the effect below once the step has changed
      if (to == null) { setPhase("checkout"); persist({ stepIndex }); }
      else {
        const starts = [...stepStarts]; starts[to] = t;
        setStepIndex(to); setStepStarts(starts); persist({ stepIndex: to, stepStarts: starts });
      }
    } catch (e) {
      setError(`${e.message || NOT_AVAILABLE} The step was not closed. Try again.`);
    } finally { setBusy(false); }
  }

  // Fire and forget: never awaited by Next step, so it can never hold her on a step. A failure only sets a small note (it is cleared by the next tap).
  function markStep(action, stepNo) {
    if (isPractice || !wt?.id) return Promise.resolve();
    const note = "Step time not saved (no signal). The visit total is not affected.";
    return visitStepMark({ walkthroughId: wt.id, stepNo, action, clientTimeMs: Date.now() })
      .then((r) => { if (!r?.ok && r?.code !== "no_visit") setStepNote(note); }) // no_visit: there is no visit to time, and the screen already says so
      .catch(() => setStepNote(note));
  }
  // Each step's start is saved once, when she is on it (also after a reload; the database keeps the first stamp).
  useEffect(() => {
    if (isPractice || phase !== "visit" || !wt?.id) return;
    const n = stepIndex + 1;
    if (startedSteps.current.has(n)) return;
    startedSteps.current.add(n);
    markStep("start", n);
  }, [phase, stepIndex, wt?.id, isPractice]);

  // The tip opens by itself at the start of each step (when the step has a text); "Show tip" opens it again.
  useEffect(() => {
    if (phase === "visit" && hintFor(stepRows, stepIndex)) setTipOpen(true);
  }, [phase, stepIndex, stepRows]);

  // On the check-out screen the visit is read again (the server's live "over" and server_now), then every 30 seconds until the departure is recorded.
  useEffect(() => {
    if (isPractice || phase !== "checkout" || departureMs != null || !wt?.id) return undefined;
    loadVisit(wt.id);
    const t = setInterval(() => loadVisit(wt.id), 30000);
    return () => clearInterval(t);
  }, [phase, departureMs, wt?.id, isPractice]);

  // ---- check-out -----------------------------------------------------------------------------------------------------
  // The departure photo is StampPanel's. It calls this just before it stamps (a string stops the stamp and is shown):
  // (1) save the answers, (2) read the visit again: the SERVER says whether the visit is over and a reason is needed, (3) if so, save the reason
  // BEFORE the departure is stamped. If the database still refuses the stamp, the panel shows its message unchanged (onDepartError).
  async function beforeDepart() {
    if (!(await flush(wt.id))) return "Your answers could not be saved yet. Check your signal and try again.";
    const v = await loadVisit(wt.id);
    // ONLY for the no_visit code the visit cannot be read and she may still check out untimed (the server allows it: no visit row, nothing to check).
    // A network failure, 42501 or any other answer keeps blocking with the message below.
    if (!v) return lastLoad.current === "no_visit" ? null : "Could not check your time. Check your signal and tap again.";
    if (reasonNeeded(v)) {
      const rs = reasonRef.current;
      const msg = reasonBlocker(true, rs);
      if (msg) return msg;
      const text = rs.text.trim();
      const key = `${rs.value}|${text}`;
      if (reasonSavedKey.current !== key) {
        const rr = await visitSetOverReason({ walkthroughId: wt.id, reasonCode: rs.value, reasonText: text || null });
        if (!rr?.ok) return rr?.error || NOT_AVAILABLE;
        reasonSavedKey.current = key;
      }
    }
    return null;
  }
  function onDepartError(message) {
    setError(message);
    if (message && wt?.id) loadVisit(wt.id); // the server may now say a reason is needed: show the picker
  }
  function departPractice() { setDepartureMs(Date.now()); askPhoneLocationAndForget(); }

  // Real visit: the server's answer. Practice has no stored visit, so it alone calculates it here.
  // Practice's visit_get has no "over", so Practice alone works it out here (still only when the guide switch is on).
  const needReason = departureMs == null && (isPractice ? !!visit?.enforce && reasonRequired(elapsed, allowed, grace) : reasonNeeded(visit));
  const departBlocker = reasonBlocker(needReason, reason);
  const lateNotice = !isPractice && !!visit?.noCheckout && departureMs == null;

  async function finish() {
    if (submitting.current || gate.locked || blocker || departureMs == null) return;
    submitting.current = true;
    setBusy(true); setError("");
    try {
      if (isPractice) { setResult({ ok: true, practice: true, tasks_created: 0, urgent_alerts: 0 }); setPhase("done"); return; }
      if (!(await flush(wt.id))) { setError("Your answers could not be saved yet. Check your signal and try again."); return; }
      const r = await submitWalkthrough(wt.id);
      if (!r?.ok) { setError(r?.error || NOT_AVAILABLE); return; }
      // Dormant (contract V3, after 12/7): the walkthrough step's task closes only now, because the walkthrough is submitted.
      if (CLOSE_STEP_TASKS_ON_NEXT && visitRef.current) {
        const c = await visitCloseWalkthroughTask({ visitId: visitRef.current.visitId });
        if (!c?.ok) setError(`The walkthrough was sent, but its task could not be closed: ${c?.error || NOT_AVAILABLE}`);
      }
      discardDraft();
      clearSession(storage(), skey);
      setResult(r); setPhase("done");
    } catch (e) {
      setError(e.message || NOT_AVAILABLE);
    } finally { submitting.current = false; setBusy(false); }
  }

  // ---- render --------------------------------------------------------------------------------------------------------
  const banner = isPractice ? <PracticeBanner /> : null;
  const homeName = careHome?.name ? `${careHome.home_number ? `#${careHome.home_number} ` : ""}${careHome.name}` : isPractice ? "Practice Home" : "This home";

  if (phase === "loading" && !loadError) return <div className="p-4 text-sm text-muted-foreground flex items-center gap-2"><Loader2 className="h-4 w-4 animate-spin" /> Loading...</div>;
  if (loadError) return <div className="p-4 space-y-2">{banner}<p className="text-sm text-muted-foreground">{loadError}</p></div>;

  if (phase === "done") {
    return (
      <div className="space-y-3 p-4">
        {banner}
        <div className="flex items-center gap-2 text-green-700 font-semibold"><CheckCircle2 className="h-5 w-5" /> Visit finished</div>
        <p className="text-sm">Visit time: {formatClock(elapsed)}{allowed != null ? ` of ${minutesLabel(allowed)} allowed` : ""}.</p>
        <p className="text-sm">{submitSummary(result)}</p>
        {isPractice && <p className="text-sm text-amber-700">This was practice. Nothing was stored or sent to anyone.</p>}
        {onDone && <Button onClick={onDone} className="min-h-11">Back to Today</Button>}
      </div>
    );
  }

  const clockFace = (phase === "visit" || phase === "checkout") && arrivalMs != null && (
    <div data-testid="visit-clock" data-state={vState} className={`rounded-lg border-2 p-3 flex items-center justify-between ${STATE_CLASS[vState]}`}>
      <div className="flex items-center gap-2"><Timer className="h-5 w-5" /><span className="text-2xl font-bold tabular-nums" data-testid="clock-face">{formatClock(elapsed)}</span></div>
      <div className="text-right text-xs">
        {allowed != null ? <div data-testid="allowed">Allowed: {minutesLabel(allowed)}</div>
          : visitLoad === "no_visit" ? <div data-testid="no-visit-notice">{NO_VISIT_MESSAGE}</div>
          : visitLoad !== "failed" ? <div data-testid="allowed">Loading allowed time...</div>
          : <div data-testid="allowed">Allowed time not available. <button type="button" className={TRY_AGAIN_BTN} onClick={() => loadVisit(wt?.id)}>Try again</button></div>}
        {vState === "over" && <div className="font-semibold">Over your allowed time</div>}
        {vState === "overrun" && <div className="font-semibold">Over by more than {minutesLabel(grace)}. You may be asked for a reason at check-out.</div>}
        {departureMs != null && <div>Clock stopped at your departure photo</div>}
      </div>
    </div>
  );

  return (
    <div className="space-y-4 p-1">
      {banner}
      <div className="text-sm text-muted-foreground">{homeName}{isPractice ? " (practice)" : ""}</div>
      {clockFace}
      {lateNotice && (
        <p data-testid="late-checkout-notice" className="rounded-md border border-amber-400 bg-amber-50 p-3 text-sm text-amber-900">
          This visit was not checked out on the day it started. Check out now. The minutes for this visit will be marked not reliable, and you do not need to give a reason.
        </p>
      )}
      {error && <p role="alert" className="text-sm text-red-600">{error}</p>}

      {phase === "start" && (
        <div className="space-y-3">
          <p className="text-sm">One clock runs for the whole visit: from your arrival photo to your departure photo. Travel is not counted.</p>
          {isPractice && <p className="text-xs text-amber-700">Practice shows the clock and stores nothing.</p>}
          <Button onClick={start} disabled={busy} className="h-12 px-5 text-base">{busy ? "Starting..." : "Start visit"}</Button>
        </div>
      )}

      {phase === "arrival" && (
        <div className="space-y-3">
          <h3 className="font-semibold">Arrival photo</h3>
          {isPractice ? (
            <>
              <p className="text-sm">In a real visit you take a photo at the front of the home. Your clock starts when it is recorded.</p>
              {allowed != null
                ? <p className="text-sm font-medium" data-testid="practice-allowed">Your allowed time for this visit: {minutesLabel(allowed)}.</p>
                : <p className="text-sm text-muted-foreground" data-testid="practice-allowed">Allowed time not available. <button type="button" className={TRY_AGAIN_BTN} onClick={() => loadVisit(wt?.id)}>Try again</button></p>}
              <Button onClick={arrivePractice} disabled={busy} className="h-12 px-5 text-base">Start practice clock (no photo is stored)</Button>
            </>
          ) : (
            <>
              <p className="text-sm">Take a photo at the front of the home when you arrive. Your clock starts when it is recorded.</p>
              <StampPanel kind="arrival" walkthroughId={wt?.id} isPractice={false} guided value={stampValue}
                onChange={(next) => onStampChange("arrival", next)} onError={setError} />
            </>
          )}
        </div>
      )}

      {phase === "visit" && (
        <div className="space-y-3">
          <ol className="flex flex-wrap gap-1 text-xs" aria-label="Visit steps">
            {STEPS.map((s, i) => (
              <li key={s.key} data-testid={`step-pill-${i + 1}`} aria-current={i === stepIndex ? "step" : undefined}
                className={`rounded-full border px-2 py-1 ${i === stepIndex ? "bg-slate-900 text-white" : i < stepIndex ? "bg-green-100 text-green-900" : "bg-muted"}`}>
                {i + 1}. {s.label}{guides ? ` (${guides[i]} min)` : ""}
              </li>
            ))}
          </ol>

          <div data-testid="step-card" data-state={sState} className={`rounded-lg border-2 p-3 space-y-2 ${sState === "over" ? STATE_CLASS.over : "border-slate-200"}`}>
            <div className="flex items-center justify-between">
              <h3 className="font-semibold" data-testid="step-title">Step {stepIndex + 1} of {STEP_COUNT}: {STEPS[stepIndex].label}</h3>
              {!tipOpen && hintFor(stepRows, stepIndex) && (
                <button type="button" className="flex items-center min-h-[44px] px-1 text-sm underline" onClick={() => setTipOpen(true)}>
                  <Lightbulb className="h-4 w-4 mr-1" /> Show tip
                </button>
              )}
            </div>
            <p className="text-xs" data-testid="step-time">
              {guides ? `Guide: ${guides[stepIndex]} min. ` : ""}On this step: {formatClock(stepElapsed)}
              {sState === "over" ? " (over the guide; keep going if you need to)" : ""}
            </p>
            {tipOpen && hintFor(stepRows, stepIndex) && (
              <div role="note" aria-label="Tip" data-testid="hint" className="rounded-md border border-yellow-300 bg-yellow-50 p-3 text-sm text-yellow-900 space-y-2">
                <p>{hintFor(stepRows, stepIndex)}</p>
                <Button type="button" variant="outline" size="sm" className="min-h-[44px]" onClick={() => setTipOpen(false)}>Got it</Button>
              </div>
            )}
          </div>

          {stepIndex === WALKTHROUGH_STEP && (
            <div className="space-y-3" data-testid="walkthrough-items">
              {sections.map((s) => {
                const p = sectionProgress(s.items, answers);
                const isOpen = open[s.section] !== false;
                return (
                  <div key={s.section} className="rounded-lg border">
                    <button type="button" className="w-full flex items-center justify-between p-3 text-left font-semibold" onClick={() => setOpen((o) => ({ ...o, [s.section]: !isOpen }))}>
                      <span className="flex items-center gap-1">{isOpen ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}{s.label}</span>
                      <span className="text-xs font-normal text-muted-foreground">{p.done} of {p.total}</span>
                    </button>
                    {isOpen && (
                      <div className="p-3 pt-0 space-y-3">
                        {s.items.map((it) => it.per_resident ? (
                          <WalkthroughItemRow
                            key={it.id}
                            item={it}
                            rows={visibleRows(answers, it.id)}
                            walkthroughId={wt?.id}
                            onChangeRow={changeRowAnswer}
                            onChangeName={changeName}
                            onCommitName={commitRowName}
                            onAddRow={() => addRow(it.id)}
                            onRemoveRow={removeRowAt}
                          />
                        ) : (
                          <WalkthroughItemRow key={it.id} item={it} answer={answers[it.id]} walkthroughId={wt?.id} onChange={(patch) => change(it.id, patch)} />
                        ))}
                      </div>
                    )}
                  </div>
                );
              })}
              {rowNote && <p role="status" className="text-xs text-amber-700">{rowNote}</p>}
              <p className="text-xs text-muted-foreground">{saveState}</p>
              {blocker && <p role="alert" className="text-sm text-red-600">{blocker.message} ({blocker.item.label})</p>}
              <p className="text-xs text-muted-foreground">The walkthrough is sent at check-out, after the departure photo.</p>
            </div>
          )}

          {stepIndex === STEP_COUNT - 1 && (
            <ul className="text-sm space-y-1" data-testid="review-counts">
              <li>Met: {counts.met}</li><li>Needs attention: {counts.needs_attention}</li><li>Not met: {counts.not_met}</li>
              <li>N/A: {counts.na}</li><li>Not answered: {counts.unanswered}</li><li>Marked unsafe right now: {counts.urgent}</li>
            </ul>
          )}

          {stepNote && <p data-testid="step-note" className="text-xs text-amber-700">{stepNote}</p>}
        </div>
      )}

      {phase === "checkout" && (
        <div className="space-y-3" data-testid="checkout">
          <h3 className="font-semibold">Check-out</h3>
          <h4 className="text-sm font-medium">Departure photo</h4>
          {departureMs != null && (
            <p className="text-sm text-green-700">Departure recorded. Visit time: {formatClock(elapsed)}{allowed != null ? ` of ${minutesLabel(allowed)} allowed` : ""}.</p>
          )}
          {isPractice ? (
            departureMs == null && <Button onClick={departPractice} disabled={busy || !!departBlocker} className="h-12 px-5 text-base">Stop practice clock (no photo is stored)</Button>
          ) : (
            <>
              {departureMs == null && <p className="text-sm">Take a photo as you leave. Your clock stops when it is recorded.</p>}
              <StampPanel kind="departure" walkthroughId={wt?.id} isPractice={false} guided value={stampValue}
                onChange={(next) => onStampChange("departure", next)} beforeStamp={beforeDepart} onError={onDepartError} />
            </>
          )}

          {needReason && (
            <div className="rounded-lg border-2 border-red-300 bg-red-50 p-3 space-y-2" data-testid="reason-picker">
              <p className="text-sm font-semibold text-red-900">This visit went over your allowed time. Why?</p>
              <div className="grid gap-2">
                {OVERRUN_REASONS.map((r) => (
                  <label key={r.value} data-testid={`reason-row-${r.value}`} className="flex items-center gap-3 min-h-11 rounded-md border border-red-200 bg-white px-3 py-2 text-sm">
                    <input type="radio" name="overrun-reason" value={r.value} checked={reason.value === r.value} className="h-5 w-5 shrink-0"
                      onChange={() => setReason((x) => ({ ...x, value: r.value }))} />
                    {r.label}
                  </label>
                ))}
              </div>
              <Textarea rows={2} value={reason.text} aria-label="Reason details" maxLength={500}
                placeholder={reason.value === "other" ? "Tell us what happened (required)" : "Details (optional)"}
                onChange={(e) => setReason((x) => ({ ...x, text: e.target.value }))} />
            </div>
          )}

          {blocker && <p role="alert" className="text-sm text-red-600">{blocker.message} ({blocker.item.label})</p>}
          {departBlocker && <p data-testid="depart-blocker" className="text-sm text-red-700">{departBlocker}</p>}
          {gate.locked && <p data-testid="submit-locked" className="text-sm text-amber-700">{gate.message}</p>}
          {!isPractice && !visit && departureMs == null && visitLoad !== "no_visit" && <p data-testid="visit-loading" className="text-sm text-muted-foreground">Loading allowed time... <button type="button" className={TRY_AGAIN_BTN} onClick={() => loadVisit(wt?.id)}>Try again</button></p>}
        </div>
      )}

      {/* The main action is pinned above the phone's tab bar (safe-area inset included) and is the LAST thing in the page, so the spacer it renders
          keeps the content above it reachable. From md up it is plain flow. */}
      {phase === "visit" && (
        <PinnedActionBar label="Visit actions">
          <Button onClick={nextStep} disabled={busy} className="h-12 flex-1">
            {busy ? "Saving..." : stepIndex === STEP_COUNT - 1 ? "Next step: check-out" : "Next step"}
          </Button>
        </PinnedActionBar>
      )}
      {phase === "checkout" && (
        <PinnedActionBar label="Check-out actions">
          <Button onClick={finish} disabled={busy || departureMs == null || !!blocker || gate.locked} className="h-12 flex-1">
            {busy ? "Sending..." : "Finish visit"}
          </Button>
        </PinnedActionBar>
      )}
    </div>
  );
}
