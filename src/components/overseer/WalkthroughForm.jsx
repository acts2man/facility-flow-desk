import React, { useEffect, useMemo, useRef, useState, useCallback } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ChevronDown, ChevronRight, Loader2, CheckCircle2 } from "lucide-react";
import { todayLA } from "@/lib/dateLA";
import { useOverseerAccess } from "@/hooks/useOverseerAccess";
import { useAuth } from "@/lib/AuthContext";
import { useWalkthroughAnswers } from "@/hooks/useWalkthroughAnswers";
import PracticeBanner from "./PracticeBanner";
import StampPanel from "./StampPanel";
import OverReasonPanel from "./OverReasonPanel";
import WalkthroughItemRow from "./WalkthroughItemRow";
import BlockerList from "./BlockerList";
import { scrollToBlocker } from "@/lib/blockerJump";
import OverseerActionBar, { OVERSEER_ACTION_BAR_PAGE_PADDING } from "./OverseerActionBar";
import { useIsMobile } from "@/hooks/use-mobile";
import {
  walkthroughItemsList, walkthroughStart, saveAnswers, submitWalkthrough, newClientKey,
  visitGet, visitSetOverReason,
} from "@/lib/overseerPortalApi";
import { emptyStamps, fillStampSides } from "@/lib/stampLogic";
import { loadStampState } from "@/lib/stampApi";
import {
  reasonNeeded, reasonComplete, initialReason, trimReason, isOverTimeRefusal, isAlreadyCheckedOut, VISIT_CHECK_TIMEOUT_MS,
} from "@/lib/overseerOverReason";
import {
  submitGate, facilityArg, groupSections, sectionProgress, reviewCounts, firstBlocker, allBlockers, visibleRows,
  saveDraft, clearDraft, submitSummary, NOT_AVAILABLE,
  weekStartOf, walkthroughDraftId, findWalkthroughDraft, resumeStep,
} from "@/lib/overseerWalkthroughLogic";

function fmtTime(iso) {
  if (!iso) return "";
  try { return new Date(iso).toLocaleString("en-US", { timeZone: "America/Los_Angeles", dateStyle: "medium", timeStyle: "short" }); } catch { return ""; }
}
function fmtClock(ms) {
  try { return new Date(ms).toLocaleTimeString("en-US", { timeZone: "America/Los_Angeles", hour: "numeric", minute: "2-digit" }); } catch { return ""; }
}
function storage() { try { return window.localStorage; } catch { return null; } }
const NOT_SENT_YET = "Not sent yet. Your answers are on this phone and will be sent when you have signal.";

/**
 * Props: facilityId (string|null), isPractice, careHome?, onDone?()
 *   guided?        false or absent = the arrival and departure steps exactly as before. true adds the skip control and the location line (StampPanel).
 *   onStateChange? ({ arrival, departure }) => void, each { at, photo, location } (the same value StampPanel takes). Fires when it changes.
 */
export default function WalkthroughForm({ facilityId = null, isPractice = false, careHome, onDone, guided = false, onStateChange }) {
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
  const [hasSaved, setHasSaved] = useState(() => !!restored?.wtId);
  const [open, setOpen] = useState({});
  const [step, setStep] = useState("start"); // start | arrival | items | departure | review | done
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [stamps, setStamps] = useState(emptyStamps);
  const [result, setResult] = useState(null);
  // Over-time reason (departure step). visitInfo = visit_get's last answer; reasonForced = the database refused a check-out as over time.
  const [visitInfo, setVisitInfo] = useState(null);
  const [overReason, setOverReason] = useState({ code: "", text: "" });
  const [reasonForced, setReasonForced] = useState(false);
  // false until the first visit_get has answered (or timed out), so Record departure cannot be tapped before the panel decision is known.
  const [visitChecked, setVisitChecked] = useState(false);
  const [savedLocallyAt, setSavedLocallyAt] = useState(null);
  const submitting = useRef(false);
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

  // The answers and the save queue (the hook has no screen of its own). The draft stays THIS form's record (one per person + home + week, with
  // the request key, the walkthrough id and the stamp photos in it), so the hook is given the restored answers and a callback instead of its own key.
  const {
    answers, saveState, rowNote, flush, change, addRow, changeName, commitRowName, commitPendingNames, changeRowAnswer, removeRowAt, reset: resetAnswers,
  } = useWalkthroughAnswers({
    walkthroughId: wt?.id, clientKey, saveFn: saveAnswers, knownItemIds: items ? items.map((i) => i.id) : undefined,
    initialAnswers: restored?.answers || {}, draftWalkthroughId: restored?.wtId || null, onPersist: (a) => persist({ answers: a }),
    texts: { saving: "Saving...", saved: "Sent", failed: NOT_SENT_YET },
  });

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
  const blockers = useMemo(() => allBlockers(items, answers), [items, answers]);
  // Tapping a line in the list: open that section, go to the items step if she is on the review step, then scroll once it is drawn.
  const [jumpTo, setJumpTo] = useState(null);
  const jumpToBlocker = (b) => {
    setOpen((o) => ({ ...o, [b.item.section]: true }));
    if (step !== "items") setStep("items");
    setJumpTo(b);
  };
  useEffect(() => {
    if (!jumpTo) return;
    if (step === "items") scrollToBlocker(null, jumpTo);
    setJumpTo(null);
  }, [jumpTo, step]);


  // Signal back: send whatever is still waiting.
  useEffect(() => {
    const onOnline = () => { if (wtIdRef.current) flush(wtIdRef.current); }; // flush does nothing when nothing is waiting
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
    // Forget the saved draft completely (storage, answers, stamps, over-time reason). Used when the draft cannot belong to this walkthrough.
    const forgetDraft = () => {
      if (draftIdRef.current) clearDraft(storage(), draftIdRef.current);
      draftIdRef.current = null; draftRef.current = null;
      resetAnswers(); setStamps(emptyStamps()); setSavedLocallyAt(null);
      setVisitInfo(null); setOverReason({ code: "", text: "" }); setReasonForced(false); setVisitChecked(false);
    };
    if (w.status === "cancelled") {
      forgetDraft();
      setClientKey(newClientKey()); setHasSaved(false);
      setError("That walkthrough was cancelled. Press Start to begin a new one.");
      return;
    }
    // The server returned a DIFFERENT walkthrough from the one this draft was saved under (and it was not cancelled): the draft's answers are
    // not this walkthrough's. Clear it rather than relabel it with the new id, or its old answer would be sent when the screen is reopened.
    if (restored?.wtId && restored.wtId !== w.id) forgetDraft();
    if (!draftIdRef.current) {
      draftIdRef.current = walkthroughDraftId({ userId, facilityId, isPractice, weekStart: weekStartOf(date) });
    }
    wtIdRef.current = w.id;
    persist({ date, clientKey, wtId: w.id, facilityId: isPractice ? null : facilityId, isPractice: !!isPractice });
    setWt(w);
    setStep(resumeStep(w));
    // Answers that came back from this phone may never have reached the server: the hook queued them all as unsent when the screen opened,
    // so send them now (the save is an upsert). flush does nothing when nothing is waiting.
    if (restored?.answers) flush(w.id);
    // Resuming a stamped walkthrough (guided only): how each stamp was made, and where the phone was, come from the database, not from null.
    if (guided && (w.arrival_at || w.departure_at)) {
      loadStampState(w.id).then((st) => { if (st?.ok && st.sides) setStamps((prev) => fillStampSides(prev, st.sides)); }).catch(() => {});
    }
  }

  // Reopening a walkthrough that was already started: pick it up again with the same request key.
  const resumed = useRef(false);
  useEffect(() => {
    if (resumed.current || !restored?.wtId) return;
    resumed.current = true;
    start();
  }, []);
  // Arrival and departure stamps live in StampPanel. `at` stays mirrored on `wt` because the header line and the step jumps read it from there.
  const stampValue = useMemo(() => ({
    arrival: { ...stamps.arrival, at: wt?.arrival_at ?? stamps.arrival.at },
    departure: { ...stamps.departure, at: wt?.departure_at ?? stamps.departure.at },
  }), [stamps, wt?.arrival_at, wt?.departure_at]);
  function onStampChange(kind, next) {
    setStamps((prev) => ({ ...prev, [kind]: next[kind] }));
    if (next[kind]?.at) setWt((w) => (w ? { ...w, [`${kind}_at`]: next[kind].at } : w));
  }
  // Over-time reason: if the visit is over its time the reason is stored on the visit BEFORE the departure is stamped (the database refuses
  // a check-out that is over with no reason). Runs inside StampPanel's beforeStamp, after the answers are saved.
  const beforeDepart = async () => {
    if (!(await flush(wt.id))) return "Your answers could not be saved yet. Check your signal and try again.";
    if (needsReason) {
      const s = await visitSetOverReason(wt.id, overReason.code, trimReason(overReason.text));
      // already_checked_out = an earlier tap stamped the departure but its reply never arrived: go on to the (idempotent) stamp.
      // Every other answer stops here.
      if (!s?.ok && !isAlreadyCheckedOut(s)) return s?.error || NOT_AVAILABLE;
    }
    return null;
  };
  // A stamp error. If it is the database's over-time refusal, read the visit again and show the panel.
  async function onStampError(message) {
    setError(message || "");
    if (isOverTimeRefusal(message)) {
      setReasonForced(true);
      const again = await visitGet(wt.id);
      setVisitInfo(again);
      setOverReason((cur) => (cur.code ? cur : initialReason(again)));
    }
  }
  const onStateChangeRef = useRef(onStateChange);
  onStateChangeRef.current = onStateChange;
  useEffect(() => { if (onStateChangeRef.current) onStateChangeRef.current(stampValue); }, [stampValue]);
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
    persist({ answers });
    if (wt?.id) flush(wt.id);
  }
  /** Phone bar: Submit sends from Review; before that it takes the person to the next step Submit needs. */
  function submitFromBar() {
    if (!wt) return;
    if (step === "review") { submit(); return; }
    commitPendingNames(); // settle names still being typed on the person rows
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
        {onDone && <Button onClick={onDone} className="h-12 text-base">Back to Today</Button>}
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
          <Button onClick={start} disabled={busy} className="h-12 text-base">{busy ? "Opening..." : "Continue saved walkthrough"}</Button>
        </div>
      )}

      {step === "start" && !hasSaved && (
        <div className="space-y-3">
          <label className="text-sm font-medium block">Walkthrough date</label>
          <Input type="date" value={date} onChange={(e) => setDate(e.target.value)} className="max-w-[12rem]" />
          <p className="text-xs text-muted-foreground">Today is {todayLA()}. Times are recorded by the system, not by your phone.</p>
          <Button onClick={start} disabled={busy || !date} className="h-12 text-base">{busy ? "Starting..." : "Start"}</Button>
        </div>
      )}

      {step === "arrival" && (
        <div className="space-y-3">
          <h3 className="font-semibold">Arrival photo</h3>
          <p className="text-sm">Take a photo at the front of the home when you arrive.</p>
          <StampPanel kind="arrival" walkthroughId={wt.id} isPractice={isPractice} guided={guided} value={stampValue}
            onChange={(next) => onStampChange("arrival", next)} onError={setError}
            initialPaths={draftRef.current?.arrivalPhoto} onPathsChange={(p) => persist({ arrivalPhoto: p })} />
          {wt.arrival_at && <Button onClick={() => setStep("items")} className="h-12 text-base">Continue</Button>}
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
                    {s.items.map((it) => it.per_resident ? (
                      <WalkthroughItemRow
                        key={it.id}
                        item={it}
                        rows={visibleRows(answers, it.id)}
                        walkthroughId={wt.id}
                        onChangeRow={changeRowAnswer}
                        onChangeName={changeName}
                        onCommitName={commitRowName}
                        onAddRow={() => addRow(it.id)}
                        onRemoveRow={removeRowAt}
                      />
                    ) : (
                      <WalkthroughItemRow key={it.id} item={it} answer={answers[it.id]} walkthroughId={wt.id} onChange={(patch) => change(it.id, patch)} />
                    ))}
                  </div>
                )}
              </div>
            );
          })}
          {rowNote && <p role="status" className="text-xs text-amber-700">{rowNote}</p>}
          <p className="text-xs text-muted-foreground">{saveState}</p>
          <BlockerList blockers={blockers} onJump={jumpToBlocker} />
          {gate.locked && <p data-testid="submit-locked" className="text-sm text-amber-700">{gate.message}</p>}
          <Button onClick={() => { commitPendingNames(); setStep("departure"); }} disabled={!!blocker}>Continue to departure</Button>
        </div>
      )}

      {step === "departure" && (
        <div className="space-y-3">
          <h3 className="font-semibold">Departure photo</h3>
          <p className="text-sm">Take a photo as you leave.</p>
          <StampPanel kind="departure" walkthroughId={wt.id} isPractice={isPractice} guided={guided} value={stampValue}
            onChange={(next) => onStampChange("departure", next)} beforeStamp={beforeDepart} onError={onStampError}
            blockRecord={!wt.departure_at && (needsReason ? !reasonComplete(overReason) : false) || (!isPractice && !wt.departure_at && !visitChecked)}
            beforeRecord={!wt.departure_at && needsReason ? <OverReasonPanel value={overReason} onChange={setOverReason} disabled={busy} /> : null}
            initialPaths={draftRef.current?.departurePhoto} onPathsChange={(p) => persist({ departurePhoto: p })} />
          {!wt.departure_at && !isPractice && !visitChecked && <p data-testid="visit-checking" className="text-xs text-muted-foreground">Checking your visit time...</p>}
          {wt.departure_at && <Button onClick={() => setStep("review")} className="h-12 text-base">Review</Button>}
          <Button variant="ghost" onClick={() => setStep("items")} className="h-12 text-base">Back to items</Button>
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
          <BlockerList blockers={blockers} onJump={jumpToBlocker} />
          <div className="flex gap-2">
            <Button variant="outline" onClick={() => setStep("items")} disabled={busy} className="h-12 text-base">Back to items</Button>
            <Button className="max-md:hidden h-12 text-base" onClick={submit} disabled={busy || !!blocker || gate.locked}>{busy ? "Sending..." : "Submit"}</Button>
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
