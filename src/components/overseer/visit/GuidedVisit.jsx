import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { ChevronDown, ChevronRight, Loader2, CheckCircle2, Lightbulb, Timer } from "lucide-react";
import { useOverseerAccess } from "@/hooks/useOverseerAccess";
import { todayLA } from "@/lib/dateLA";
import PracticeBanner from "../PracticeBanner";
import PhotoCapture from "../PhotoCapture";
import WalkthroughItemRow from "../WalkthroughItemRow";
import {
  walkthroughItemsList, walkthroughStart, stampArrival, stampDeparture, saveAnswers, submitWalkthrough, newClientKey,
} from "@/lib/overseerPortalApi";
import {
  submitGate, facilityArg, mergeAnswer, answersToArray, groupSections, sectionProgress, reviewCounts, firstBlocker,
  submitSummary, NOT_AVAILABLE,
} from "@/lib/overseerWalkthroughLogic";
import {
  STEPS, STEP_COUNT, CLOSE_STEP_TASKS_ON_NEXT, OVERRUN_GRACE_MINUTES, PRACTICE_HOME_COUNT, parseVisit, reasonNeeded, reasonBlocker, allowedMinutes, stepGuides,
  elapsedMinutes, toMs, formatClock, visitState, stepState, reasonRequired, OVERRUN_REASONS, nextStepClosesTask, nextStepIndex, hintFor, minutesLabel,
  sessionKey, saveSession, loadSession, clockOffsetMs, serverNowMs, clearSession,
} from "@/lib/visitLogic";
import {
  visitGet, visitStepsGet, visitStepMark, visitSetOverReason, visitCloseStepTask, visitCloseWalkthroughTask,
} from "@/lib/visitApi";

const SAVE_DELAY_MS = 800;
const STATE_CLASS = {
  ok: "border-slate-300 bg-white text-slate-900",
  over: "border-amber-500 bg-amber-50 text-amber-900",
  overrun: "border-red-500 bg-red-50 text-red-900",
};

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
  const [visitLoad, setVisitLoad] = useState("idle"); // idle | loading | ok | failed
  const [stepNote, setStepNote] = useState("");
  const [answers, setAnswers] = useState({});
  const [open, setOpen] = useState({});
  const [stepIndex, setStepIndex] = useState(saved.current?.stepIndex ?? 0);
  const [stepStarts, setStepStarts] = useState(saved.current?.stepStarts || []); // ms at which each step was entered
  const [arrivalMs, setArrivalMs] = useState(null);
  const [departureMs, setDepartureMs] = useState(null);
  // Server minus device clock, measured when the arrival is saved (and kept for a reload on this phone). 0 = trust the device clock.
  const offsetRef = useRef(isPractice ? 0 : Number(saved.current?.offsetMs) || 0);
  const [now, setNow] = useState(() => serverNowMs(Date.now(), offsetRef.current));
  const [tipOpen, setTipOpen] = useState(false);
  const [arrivalPhoto, setArrivalPhoto] = useState([]);
  const [departurePhoto, setDeparturePhoto] = useState([]);
  const [reason, setReason] = useState({ value: "", text: "" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [saveState, setSaveState] = useState("");
  const [result, setResult] = useState(null);
  const timer = useRef(null);
  const dirty = useRef({});
  const submitting = useRef(false);
  const reasonSavedKey = useRef(null);
  const startedSteps = useRef(new Set());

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

  // Real visit: allowed minutes, home count and grace come from the server's stored visit, never from a calculation here.
  // Practice has no walkthrough and so no stored visit: it alone uses a fixed demo home count.
  const allowed = useMemo(() => (isPractice ? allowedMinutes(PRACTICE_HOME_COUNT) : visit ? visit.allowed : null), [isPractice, visit]);
  const grace = isPractice ? OVERRUN_GRACE_MINUTES : visit ? visit.grace : OVERRUN_GRACE_MINUTES;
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
    saveSession(storage(), skey, { clientKey, stepIndex, stepStarts, offsetMs: offsetRef.current, ...next });
  }, [isPractice, skey, clientKey, stepIndex, stepStarts]);

  // ---- answers (autosave, real visits only) ----------------------------------------------------------------------------
  const flush = useCallback(async (id) => {
    if (isPractice) return true;
    const patch = answersToArray(dirty.current);
    if (!id || !patch.length) return true;
    setSaveState("Saving...");
    const r = await saveAnswers(id, patch);
    if (r?.ok) { dirty.current = {}; setSaveState("Saved"); return true; }
    setSaveState("Not saved yet. Check your signal and tap again."); // nothing is kept on this phone: the next change or Next step / Record departure tries again
    return false;
  }, [isPractice]);

  function change(itemId, patch) {
    setAnswers((prev) => mergeAnswer(prev, itemId, patch));
    if (isPractice) return;
    dirty.current = mergeAnswer(dirty.current, itemId, patch);
    if (timer.current) clearTimeout(timer.current);
    const id = wt?.id;
    timer.current = setTimeout(() => flush(id), SAVE_DELAY_MS);
  }
  useEffect(() => () => timer.current && clearTimeout(timer.current), []);

  // ---- entering the visit --------------------------------------------------------------------------------------------
  function enterVisit(arrMs, startsFromSaved) {
    setArrivalMs(arrMs);
    setStepStarts(startsFromSaved?.length ? startsFromSaved : [arrMs]);
    setNow(serverNowMs(Date.now(), offsetRef.current));
    setPhase("visit");
  }

  // Reads the visit (visit_get): allowed minutes, home count, grace, the server's live "over" and server_now. Until it has loaded the screen says
  // "Loading" and demands no reason. A failed refresh keeps the last good answer. server_now also corrects the displayed clock.
  async function loadVisit(walkthroughId) {
    if (isPractice || !walkthroughId) return null;
    if (!visitRef.current) setVisitLoad("loading");
    const sentMs = Date.now();
    const r = await visitGet({ walkthroughId });
    const receivedMs = Date.now();
    const v = r?.ok && !r.practice ? parseVisit(r.visit) : null;
    if (!v) { if (!visitRef.current) setVisitLoad("failed"); return null; }
    if (v.serverNowMs != null) {
      offsetRef.current = clockOffsetMs({ serverMs: v.serverNowMs, sentMs, receivedMs });
      setNow(serverNowMs(Date.now(), offsetRef.current));
    }
    visitRef.current = v; setVisit(v); setVisitLoad("ok");
    return v;
  }

  async function start() {
    setBusy(true); setError("");
    if (isPractice) { setBusy(false); setPhase("arrival"); return; }
    const r = await walkthroughStart(facilityArg(false, facilityId), todayLA(), clientKey);
    setBusy(false);
    if (!r?.ok) { setError(r?.error || NOT_AVAILABLE); return; }
    setWt(r.walkthrough);
    persist({});
    if (r.walkthrough.arrival_at) {
      loadVisit(r.walkthrough.id);
      // Reload or second device: the clock is the server's arrival time, never a restart.
      const dep = toMs(r.walkthrough.departure_at);
      setDepartureMs(dep);
      enterVisit(toMs(r.walkthrough.arrival_at), saved.current?.stepStarts);
      if (dep != null) { setStepIndex(STEP_COUNT - 1); setPhase("checkout"); }
      else if (saved.current?.stepIndex != null) setStepIndex(Math.min(saved.current.stepIndex, STEP_COUNT - 1));
    } else {
      setPhase("arrival");
    }
  }

  // A saved, unfinished real visit resumes by itself once the lists have loaded.
  const resumed = useRef(false);
  useEffect(() => {
    if (phase === "start" && !isPractice && saved.current && !resumed.current) { resumed.current = true; start(); }
  }, [phase]);

  async function arrive() {
    setBusy(true); setError("");
    if (isPractice) { setBusy(false); enterVisit(Date.now()); return; }
    const sentMs = Date.now();
    const r = await stampArrival(wt.id, arrivalPhoto[0]);
    const receivedMs = Date.now();
    setBusy(false);
    if (!r?.ok) { setError(r?.error || NOT_AVAILABLE); return; }
    const ms = toMs(r.arrival_at);
    // The displayed clock reads server time: a wrong phone clock must not start the visit at minus or plus minutes.
    offsetRef.current = clockOffsetMs({ serverMs: ms, sentMs, receivedMs });
    setWt((w) => ({ ...w, arrival_at: r.arrival_at }));
    persist({ stepStarts: [ms] });
    enterVisit(ms);
    loadVisit(wt.id);
  }

  // ---- Next step -----------------------------------------------------------------------------------------------------
  // For Monday "Next step" only saves the step time: it never closes a task and never blocks (CLOSE_STEP_TASKS_ON_NEXT is false). One attempt, no
  // retry and no queue: if there is no signal the step still advances and a small note says the time was not saved.
  async function nextStep() {
    if (busy) return;
    setBusy(true); setError(""); setStepNote("");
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
      .then((r) => { if (!r?.ok) setStepNote(note); })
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
  // Real visit: (1) save the answers, (2) read the visit again: the SERVER says whether the visit is over and a reason is needed, (3) if so, save the
  // reason BEFORE the departure is stamped, (4) stamp. If the database still refuses the stamp, its message is shown unchanged.
  async function depart() {
    if (busy) return;
    setBusy(true); setError("");
    try {
      if (isPractice) { setDepartureMs(Date.now()); return; }
      if (!(await flush(wt.id))) { setError("Your answers could not be saved yet. Check your signal and try again."); return; }
      const v = await loadVisit(wt.id);
      if (!v) { setError("Could not check your time. Check your signal and tap again."); return; }
      if (reasonNeeded(v)) {
        const msg = reasonBlocker(true, reason);
        if (msg) { setError(msg); return; }
        const text = reason.text.trim();
        const key = `${reason.value}|${text}`;
        if (reasonSavedKey.current !== key) {
          const rr = await visitSetOverReason({ walkthroughId: wt.id, reasonCode: reason.value, reasonText: text || null });
          if (!rr?.ok) { setError(rr?.error || NOT_AVAILABLE); return; }
          reasonSavedKey.current = key;
        }
      }
      const r = await stampDeparture(wt.id, departurePhoto[0]);
      if (!r?.ok) { setError(r?.error || NOT_AVAILABLE); loadVisit(wt.id); return; }
      setWt((w) => ({ ...w, departure_at: r.departure_at }));
      setDepartureMs(toMs(r.departure_at));
    } finally { setBusy(false); }
  }

  // Real visit: the server's answer. Practice has no stored visit, so it alone calculates it here.
  const needReason = departureMs == null && (isPractice ? reasonRequired(elapsed, allowed, grace) : reasonNeeded(visit));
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
        {onDone && <Button onClick={onDone}>Back to Today</Button>}
      </div>
    );
  }

  const clockFace = (phase === "visit" || phase === "checkout") && arrivalMs != null && (
    <div data-testid="visit-clock" data-state={vState} className={`rounded-lg border-2 p-3 flex items-center justify-between ${STATE_CLASS[vState]}`}>
      <div className="flex items-center gap-2"><Timer className="h-5 w-5" /><span className="text-2xl font-bold tabular-nums" data-testid="clock-face">{formatClock(elapsed)}</span></div>
      <div className="text-right text-xs">
        {allowed != null ? <div data-testid="allowed">Allowed: {minutesLabel(allowed)}</div>
          : !isPractice && visitLoad !== "failed" ? <div data-testid="allowed">Loading allowed time...</div>
          : !isPractice ? <div data-testid="allowed">Allowed time not available. <button type="button" className="underline" onClick={() => loadVisit(wt?.id)}>Try again</button></div>
          : <div data-testid="allowed">No allowed time shown (home count not available)</div>}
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
          {isPractice && allowed != null && <p className="text-sm font-medium" data-testid="allowed">Your allowed time for this visit: {minutesLabel(allowed)}.</p>}
          {isPractice && <p className="text-xs text-amber-700">Practice shows the clock and stores nothing.</p>}
          <Button onClick={start} disabled={busy}>{busy ? "Starting..." : "Start visit"}</Button>
        </div>
      )}

      {phase === "arrival" && (
        <div className="space-y-3">
          <h3 className="font-semibold">Arrival photo</h3>
          {isPractice ? (
            <>
              <p className="text-sm">In a real visit you take a photo at the front of the home. Your clock starts when it is recorded.</p>
              <Button onClick={arrive} disabled={busy}>Start practice clock (no photo is stored)</Button>
            </>
          ) : (
            <>
              <p className="text-sm">Take a photo at the front of the home when you arrive. Your clock starts when it is recorded.</p>
              <PhotoCapture walkthroughId={wt?.id} paths={arrivalPhoto} onChange={setArrivalPhoto} multiple={false} label="Take arrival photo" />
              <Button onClick={arrive} disabled={busy || !arrivalPhoto.length}>{busy ? "Saving..." : "Record arrival"}</Button>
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
                <button type="button" className="flex items-center text-sm underline" onClick={() => setTipOpen(true)}>
                  <Lightbulb className="h-4 w-4 mr-1" /> Show tip
                </button>
              )}
            </div>
            <p className="text-xs" data-testid="step-time">
              {guides ? `Guide: ${guides[stepIndex]} min. ` : ""}On this step: {formatClock(stepElapsed)}
              {sState === "over" ? " (over the guide; keep going if you need to)" : ""}
            </p>
            {tipOpen && hintFor(stepRows, stepIndex) && (
              <div role="dialog" aria-label="Tip" data-testid="hint" className="rounded-md border border-yellow-300 bg-yellow-50 p-3 text-sm text-yellow-900 space-y-2">
                <p>{hintFor(stepRows, stepIndex)}</p>
                <Button type="button" variant="outline" size="sm" onClick={() => setTipOpen(false)}>Got it</Button>
              </div>
            )}
          </div>

          {stepIndex === 1 && (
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
                        {s.items.map((it) => (
                          <WalkthroughItemRow key={it.id} item={it} answer={answers[it.id]} walkthroughId={wt?.id} onChange={(patch) => change(it.id, patch)} />
                        ))}
                      </div>
                    )}
                  </div>
                );
              })}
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
          <Button onClick={nextStep} disabled={busy} className="w-full h-12">
            {busy ? "Saving..." : stepIndex === STEP_COUNT - 1 ? "Next step: check-out" : "Next step"}
          </Button>
        </div>
      )}

      {phase === "checkout" && (
        <div className="space-y-3" data-testid="checkout">
          <h3 className="font-semibold">Check-out</h3>
          <h4 className="text-sm font-medium">Departure photo</h4>
          {departureMs != null ? (
            <p className="text-sm text-green-700">Departure recorded. Visit time: {formatClock(elapsed)}{allowed != null ? ` of ${minutesLabel(allowed)} allowed` : ""}.</p>
          ) : isPractice ? (
            <Button onClick={depart} disabled={busy || !!departBlocker}>Stop practice clock (no photo is stored)</Button>
          ) : (
            <>
              <p className="text-sm">Take a photo as you leave. Your clock stops when it is recorded.</p>
              <PhotoCapture walkthroughId={wt?.id} paths={departurePhoto} onChange={setDeparturePhoto} multiple={false} label="Take departure photo" />
              <Button onClick={depart} disabled={busy || !departurePhoto.length || !!departBlocker}>{busy ? "Saving..." : "Record departure"}</Button>
            </>
          )}

          {needReason && (
            <div className="rounded-lg border-2 border-red-300 bg-red-50 p-3 space-y-2" data-testid="reason-picker">
              <p className="text-sm font-semibold text-red-900">This visit went over your allowed time. Why?</p>
              <div className="grid gap-2">
                {OVERRUN_REASONS.map((r) => (
                  <label key={r.value} className="flex items-center gap-2 text-sm">
                    <input type="radio" name="overrun-reason" value={r.value} checked={reason.value === r.value}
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
          {!isPractice && !visit && departureMs == null && <p data-testid="visit-loading" className="text-sm text-muted-foreground">Loading allowed time... <button type="button" className="underline" onClick={() => loadVisit(wt?.id)}>Try again</button></p>}
          <Button onClick={finish} disabled={busy || departureMs == null || !!blocker || gate.locked} className="w-full h-12">
            {busy ? "Sending..." : "Finish visit"}
          </Button>
        </div>
      )}
    </div>
  );
}
