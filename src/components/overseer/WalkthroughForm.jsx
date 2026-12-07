import React, { useEffect, useMemo, useRef, useState, useCallback } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ChevronDown, ChevronRight, Loader2, CheckCircle2 } from "lucide-react";
import { todayLA } from "@/lib/dateLA";
import { useOverseerAccess } from "@/hooks/useOverseerAccess";
import { useAuth } from "@/lib/AuthContext";
import PracticeBanner from "./PracticeBanner";
import PhotoCapture from "./PhotoCapture";
import OverReasonPanel from "./OverReasonPanel";
import WalkthroughItemRow from "./WalkthroughItemRow";
import OverseerActionBar, { OVERSEER_ACTION_BAR_PAGE_PADDING } from "./OverseerActionBar";
import { useIsMobile } from "@/hooks/use-mobile";
import {
  walkthroughItemsList, walkthroughStart, stampArrival, stampDeparture, saveAnswers, submitWalkthrough, newClientKey,
  visitGet, visitSetOverReason,
} from "@/lib/overseerPortalApi";
import {
  reasonNeeded, reasonComplete, initialReason, trimReason, isOverTimeRefusal, isAlreadyCheckedOut, VISIT_CHECK_TIMEOUT_MS,
} from "@/lib/overseerOverReason";
import {
  submitGate, facilityArg, mergeAnswer, answersToArray, groupSections, sectionProgress, reviewCounts, firstBlocker,
  saveDraft, clearDraft, submitSummary, NOT_AVAILABLE,
  weekStartOf, walkthroughDraftId, findWalkthroughDraft, resumeStep,
} from "@/lib/overseerWalkthroughLogic";

const SAVE_DELAY_MS = 800;

function fmtTime(iso) {
  if (!iso) return "";
  try { return new Date(iso).toLocaleString("en-US", { timeZone: "America/Los_Angeles", dateStyle: "medium", timeStyle: "short" }); } catch { return ""; }
}
function fmtClock(ms) {
  try { return new Date(ms).toLocaleTimeString("en-US", { timeZone: "America/Los_Angeles", hour: "numeric", minute: "2-digit" }); } catch { return ""; }
}
function storage() { try { return window.localStorage; } catch { return null; } }
const NOT_SENT_YET = "Not sent yet. Your answers are on this phone and will be sent when you have signal.";

/** Props: facilityId (string|null), isPractice, careHome?, onDone?() */
export default function WalkthroughForm({ facilityId = null, isPractice = false, careHome, onDone }) {
  const { loading: accessLoading, access } = useOverseerAccess();
  const gate = submitGate({ isPractice, access: accessLoading ? null : access });
  const auth = useAuth();
  const isMobile = useIsMobile();
  // The REAL login, so "view as" never files a draft under someone else.
  const userId = auth?.actualUser?.id || auth?.user?.id || null;
  // One draft per person + home + week (that week's Monday). Looked up ONCE, when the screen opens.
  const [found] = useState(() => findWalkthroughDraft(storage(), { userId, facilityId, isPractice, todayYmd: todayLA() }));
  const restored = found?.draft || null;
  // The request key travels with the draft: re-sending it makes walkthrough_start return the SAME server row.
  const [clientKey, setClientKey] = useState(() => restored?.clientKey || newClientKey());
  const [items, setItems] = useState(null);
  const [loadError, setLoadError] = useState("");
  const [date, setDate] = useState(() => restored?.date || todayLA());
  const [wt, setWt] = useState(null);
  const [answers, setAnswers] = useState(() => restored?.answers || {});
  const [hasSaved, setHasSaved] = useState(() => !!restored?.wtId);
  const [open, setOpen] = useState({});
  const [step, setStep] = useState("start"); // start | arrival | items | departure | review | done
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [arrivalPhoto, setArrivalPhoto] = useState(() => restored?.arrivalPhoto || []);
  const [departurePhoto, setDeparturePhoto] = useState(() => restored?.departurePhoto || []);
  const [result, setResult] = useState(null);
  const [saveState, setSaveState] = useState("");
  // Over-time reason (departure step). visitInfo = visit_get's last answer; reasonForced = the database refused a check-out as over time.
  const [visitInfo, setVisitInfo] = useState(null);
  const [overReason, setOverReason] = useState({ code: "", text: "" });
  const [reasonForced, setReasonForced] = useState(false);
  // false until the first visit_get has answered (or timed out), so Record departure cannot be tapped before the panel decision is known.
  const [visitChecked, setVisitChecked] = useState(false);
  const [savedLocallyAt, setSavedLocallyAt] = useState(null);
  const timer = useRef(null);
  const dirty = useRef({});
  const submitting = useRef(false);
  const answersRef = useRef(restored?.answers || {});
  const draftIdRef = useRef(found?.id || null);
  const draftRef = useRef(restored || null);
  const wtIdRef = useRef(null);

  /** Write the draft to this phone (only once a walkthrough has been started, so the key is known). */
  const persist = useCallback((patch) => {
    if (!draftIdRef.current) return;
    const next = { ...(draftRef.current || {}), ...patch, v: 1, savedAt: Date.now() };
    draftRef.current = next;
    saveDraft(storage(), draftIdRef.current, next);
    setSavedLocallyAt(next.savedAt);
  }, []);

  useEffect(() => {
    let live = true;
    (async () => {
      const r = await walkthroughItemsList();
      if (!live) return;
      if (r?.ok) setItems(r.items || []); else { setItems([]); setLoadError(r?.error || NOT_AVAILABLE); }
    })();
    return () => { live = false; };
  }, []);

  const sections = useMemo(() => groupSections(items), [items]);
  const counts = useMemo(() => reviewCounts(items, answers), [items, answers]);
  const blocker = useMemo(() => firstBlocker(items, answers), [items, answers]);

  const flush = useCallback(async (id) => {
    const patch = answersToArray(dirty.current);
    if (!id || !patch.length) return true;
    setSaveState("Saving...");
    const r = await saveAnswers(id, patch);
    if (r?.ok) { dirty.current = {}; setSaveState("Sent"); return true; }
    setSaveState(NOT_SENT_YET);
    return false;
  }, []);

  function change(itemId, patch) {
    const next = mergeAnswer(answersRef.current, itemId, patch);
    answersRef.current = next;
    setAnswers(next);
    persist({ answers: next });
    dirty.current = mergeAnswer(dirty.current, itemId, patch);
    if (timer.current) clearTimeout(timer.current);
    const id = wt?.id;
    timer.current = setTimeout(() => flush(id), SAVE_DELAY_MS);
  }
  useEffect(() => () => timer.current && clearTimeout(timer.current), []);

  // Signal back: send whatever is still waiting.
  useEffect(() => {
    const onOnline = () => { if (wtIdRef.current && Object.keys(dirty.current).length) flush(wtIdRef.current); };
    window.addEventListener("online", onOnline);
    return () => window.removeEventListener("online", onOnline);
  }, [flush]);

  // Departure step: ask the database whether this visit is over its time (never on a practice walkthrough).
  useEffect(() => {
    if (step !== "departure" || !wt?.id || wt.departure_at || isPractice) return undefined;
    let live = true;
    // A visit_get that never answers (bad signal) must not trap her: after a while the button is released and the database's refusal covers the rest.
    const giveUp = setTimeout(() => { if (live) setVisitChecked(true); }, VISIT_CHECK_TIMEOUT_MS);
    (async () => {
      const r = await visitGet(wt.id);
      if (!live) return;
      setVisitInfo(r);
      setVisitChecked(true);
      if (reasonNeeded(r, { isPractice })) setOverReason((cur) => (cur.code ? cur : initialReason(r)));
    })();
    return () => { live = false; clearTimeout(giveUp); };
  }, [step, wt?.id, wt?.departure_at, isPractice]);
  const needsReason = !isPractice && !wt?.departure_at && (reasonForced || reasonNeeded(visitInfo, { isPractice }));

  function setArrival(p) { setArrivalPhoto(p); persist({ arrivalPhoto: p }); }
  function setDeparture(p) { setDeparturePhoto(p); persist({ departurePhoto: p }); }

  async function start() {
    setBusy(true); setError("");
    const r = await walkthroughStart(facilityArg(isPractice, facilityId), date, clientKey);
    setBusy(false);
    if (!r?.ok) {
      setError(hasSaved ? `${r?.error || NOT_AVAILABLE} Your answers are still saved on this phone.` : (r?.error || NOT_AVAILABLE));
      return;
    }
    const w = r.walkthrough;
    if (w.status === "submitted") {
      // Already sent (maybe from another tab or phone): nothing left to keep here.
      if (draftIdRef.current) clearDraft(storage(), draftIdRef.current);
      setResult({ ok: true, already_submitted: true }); setStep("done");
      return;
    }
    if (w.status === "cancelled") {
      if (draftIdRef.current) clearDraft(storage(), draftIdRef.current);
      draftIdRef.current = null; draftRef.current = null;
      answersRef.current = {}; setAnswers({}); setArrivalPhoto([]); setDeparturePhoto([]); setSavedLocallyAt(null);
      setClientKey(newClientKey()); setHasSaved(false);
      setError("That walkthrough was cancelled. Press Start to begin a new one.");
      return;
    }
    if (!draftIdRef.current) {
      draftIdRef.current = walkthroughDraftId({ userId, facilityId, isPractice, weekStart: weekStartOf(date) });
    }
    wtIdRef.current = w.id;
    persist({ date, clientKey, wtId: w.id, facilityId: isPractice ? null : facilityId, isPractice: !!isPractice });
    setWt(w);
    setStep(resumeStep(w));
    // Answers that came back from this phone may never have reached the server: send them all again (the save is an upsert).
    const restoredAnswers = answersToArray(answersRef.current);
    if (restoredAnswers.length) {
      dirty.current = { ...answersRef.current };
      flush(w.id);
    }
  }

  // Reopening a walkthrough that was already started: pick it up again with the same request key.
  const resumed = useRef(false);
  useEffect(() => {
    if (resumed.current || !restored?.wtId) return;
    resumed.current = true;
    start();
  }, []);
  async function arrive() {
    setBusy(true); setError("");
    const r = await stampArrival(wt.id, arrivalPhoto[0]);
    setBusy(false);
    if (!r?.ok) { setError(r?.error || NOT_AVAILABLE); return; }
    setWt((w) => ({ ...w, arrival_at: r.arrival_at }));
    persist({ arrivalPhoto });
  }
  async function depart() {
    setBusy(true); setError("");
    if (!(await flush(wt.id)) ) { setBusy(false); setError("Your answers could not be saved yet. Check your signal and try again."); return; }
    if (needsReason) {
      const s = await visitSetOverReason(wt.id, overReason.code, trimReason(overReason.text));
      // already_checked_out = an earlier tap stamped the departure but its reply never arrived: go on to the (idempotent) stamp.
      // Every other answer stops here.
      if (!s?.ok && !isAlreadyCheckedOut(s)) { setBusy(false); setError(s?.error || NOT_AVAILABLE); return; }
    }
    const r = await stampDeparture(wt.id, departurePhoto[0]);
    if (!r?.ok) {
      const message = r?.error || NOT_AVAILABLE;
      if (isOverTimeRefusal(message)) {
        // The database says this check-out is over time and has no reason: read it again and show the panel.
        setReasonForced(true);
        const again = await visitGet(wt.id);
        setVisitInfo(again);
        setOverReason((cur) => (cur.code ? cur : initialReason(again)));
      }
      setBusy(false); setError(message);
      return;
    }
    setBusy(false);
    setWt((w) => ({ ...w, departure_at: r.departure_at }));
    persist({ departurePhoto });
  }
  async function submit() {
    if (submitting.current || gate.locked) return;
    submitting.current = true;
    setBusy(true); setError("");
    try {
      if (!(await flush(wt.id))) { setError("Your answers could not be saved yet. Check your signal and try again."); submitting.current = false; return; }
      const r = await submitWalkthrough(wt.id);
      if (!r?.ok) { setError(r?.error || NOT_AVAILABLE); submitting.current = false; return; }
      if (draftIdRef.current) clearDraft(storage(), draftIdRef.current);
      setResult(r); setStep("done");
    } finally { setBusy(false); }
  }

  /** Phone bar: keep the draft on this phone now and send any waiting answers. */
  function saveDraftNow() {
    persist({ answers: answersRef.current });
    if (wt?.id) flush(wt.id);
  }
  /** Phone bar: Submit sends from Review; before that it takes the person to the next step Submit needs. */
  function submitFromBar() {
    if (!wt) return;
    if (step === "review") { submit(); return; }
    setStep(wt.departure_at ? "review" : "departure");
  }
  const showBar = isMobile && !!wt && (step === "items" || step === "departure" || step === "review");

  const banner = isPractice ? <PracticeBanner /> : null;
  const homeName = careHome?.name ? `${careHome.home_number ? `#${careHome.home_number} ` : ""}${careHome.name}` : isPractice ? "Practice Home" : "This home";

  if (items === null) return <div className="p-4 text-sm text-muted-foreground flex items-center gap-2"><Loader2 className="h-4 w-4 animate-spin" /> Loading...</div>;
  if (loadError) return <div className="p-4 space-y-2">{banner}<p className="text-sm text-muted-foreground">{loadError}</p></div>;

  if (step === "done") {
    return (
      <div className="space-y-3 p-4">
        {banner}
        <div className="flex items-center gap-2 text-green-700 font-semibold"><CheckCircle2 className="h-5 w-5" /> Walkthrough submitted</div>
        <p className="text-sm">{submitSummary(result)}</p>
        {isPractice && <p className="text-sm text-amber-700">This was practice. Nothing was sent to anyone.</p>}
        {onDone && <Button onClick={onDone}>Back to Today</Button>}
      </div>
    );
  }

  return (
    <div className={`space-y-4 p-1${showBar ? ` ${OVERSEER_ACTION_BAR_PAGE_PADDING}` : ""}`}>
      {banner}
      <div className="text-sm text-muted-foreground">{homeName}{isPractice ? " (practice)" : ""}{wt?.arrival_at ? ` - arrived ${fmtTime(wt.arrival_at)}` : ""}</div>
      {error && <p role="alert" className="text-sm text-red-600">{error}</p>}
      {savedLocallyAt && step !== "start" && (
        <p data-testid="saved-on-phone" className="text-xs text-green-700">Saved on this phone {fmtClock(savedLocallyAt)}</p>
      )}

      {step === "start" && hasSaved && (
        <div className="space-y-3">
          <p className="text-sm">{busy ? "Opening your saved walkthrough..." : "You have a walkthrough saved on this phone."}</p>
          <Button onClick={start} disabled={busy}>{busy ? "Opening..." : "Continue saved walkthrough"}</Button>
        </div>
      )}

      {step === "start" && !hasSaved && (
        <div className="space-y-3">
          <label className="text-sm font-medium block">Walkthrough date</label>
          <Input type="date" value={date} onChange={(e) => setDate(e.target.value)} className="max-w-[12rem]" />
          <p className="text-xs text-muted-foreground">Today is {todayLA()}. Times are recorded by the system, not by your phone.</p>
          <Button onClick={start} disabled={busy || !date}>{busy ? "Starting..." : "Start"}</Button>
        </div>
      )}

      {step === "arrival" && (
        <div className="space-y-3">
          <h3 className="font-semibold">Arrival photo</h3>
          <p className="text-sm">Take a photo at the front of the home when you arrive.</p>
          <PhotoCapture walkthroughId={wt.id} paths={arrivalPhoto} onChange={setArrival} multiple={false} label="Take arrival photo" disabled={!!wt.arrival_at} />
          {wt.arrival_at ? (
            <>
              <p className="text-sm text-green-700">Arrival recorded: {fmtTime(wt.arrival_at)}</p>
              <Button onClick={() => setStep("items")}>Continue</Button>
            </>
          ) : (
            <Button onClick={arrive} disabled={busy || !arrivalPhoto.length}>{busy ? "Saving..." : "Record arrival"}</Button>
          )}
        </div>
      )}

      {step === "items" && (
        <div className="space-y-3">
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
                      <WalkthroughItemRow key={it.id} item={it} answer={answers[it.id]} walkthroughId={wt.id} onChange={(patch) => change(it.id, patch)} />
                    ))}
                  </div>
                )}
              </div>
            );
          })}
          <p className="text-xs text-muted-foreground">{saveState}</p>
          {blocker && <p role="alert" className="text-sm text-red-600">{blocker.message} ({blocker.item.label})</p>}
          {gate.locked && <p data-testid="submit-locked" className="text-sm text-amber-700">{gate.message}</p>}
          <Button onClick={() => setStep("departure")} disabled={!!blocker}>Continue to departure</Button>
        </div>
      )}

      {step === "departure" && (
        <div className="space-y-3">
          <h3 className="font-semibold">Departure photo</h3>
          <p className="text-sm">Take a photo as you leave.</p>
          <PhotoCapture walkthroughId={wt.id} paths={departurePhoto} onChange={setDeparture} multiple={false} label="Take departure photo" disabled={!!wt.departure_at} />
          {wt.departure_at ? (
            <>
              <p className="text-sm text-green-700">Departure recorded: {fmtTime(wt.departure_at)}</p>
              <Button onClick={() => setStep("review")}>Review</Button>
            </>
          ) : (
            <>
              {needsReason && <OverReasonPanel value={overReason} onChange={setOverReason} disabled={busy} />}
              <Button onClick={depart} disabled={busy || !departurePhoto.length || (!isPractice && !visitChecked) || (needsReason && !reasonComplete(overReason))}>{busy ? "Saving..." : "Record departure"}</Button>
              {!isPractice && !visitChecked && <p data-testid="visit-checking" className="text-xs text-muted-foreground">Checking your visit time...</p>}
            </>
          )}
          <Button variant="ghost" onClick={() => setStep("items")}>Back to items</Button>
        </div>
      )}

      {step === "review" && (
        <div className="space-y-3">
          <h3 className="font-semibold">Review</h3>
          <ul className="text-sm space-y-1">
            <li>Met: {counts.met}</li>
            <li>Needs attention: {counts.needs_attention}</li>
            <li>Not met: {counts.not_met}</li>
            <li>N/A: {counts.na}</li>
            <li>Not answered: {counts.unanswered}</li>
            <li>Marked unsafe right now: {counts.urgent}</li>
          </ul>
          {counts.unanswered > 0 && <p className="text-sm text-amber-700">Some items are not answered. You can still submit.</p>}
          <div className="flex gap-2">
            <Button variant="outline" onClick={() => setStep("items")} disabled={busy}>Back to items</Button>
            <Button className="max-md:hidden" onClick={submit} disabled={busy || !!blocker || gate.locked}>{busy ? "Sending..." : "Submit"}</Button>
          </div>
          {gate.locked && <p data-testid="submit-locked" className="text-sm text-amber-700">{gate.message}</p>}
        </div>
      )}

      {showBar && (
        <OverseerActionBar
          onSaveDraft={saveDraftNow}
          onSubmit={submitFromBar}
          saveDisabled={busy}
          submitDisabled={busy || !!blocker || (step === "review" && gate.locked)}
          submitLabel={busy && step === "review" ? "Sending..." : "Submit"}
        />
      )}
    </div>
  );
}
