import React, { useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ChevronDown, ChevronRight, Loader2, CheckCircle2 } from "lucide-react";
import { todayLA } from "@/lib/dateLA";
import { useOverseerAccess } from "@/hooks/useOverseerAccess";
import { useWalkthroughAnswers } from "@/hooks/useWalkthroughAnswers";
import PracticeBanner from "./PracticeBanner";
import StampPanel from "./StampPanel";
import WalkthroughItemRow from "./WalkthroughItemRow";
import PinnedActionBar from "./PinnedActionBar";
import {
  walkthroughItemsList, walkthroughStart, saveAnswers, submitWalkthrough, newClientKey,
} from "@/lib/overseerPortalApi";
import { emptyStamps, fillStampSides } from "@/lib/stampLogic";
import { loadStampState } from "@/lib/stampApi";
import {
  submitGate, facilityArg, groupSections, sectionProgress, reviewCounts, firstBlocker, visibleRows, submitSummary, NOT_AVAILABLE,
} from "@/lib/overseerWalkthroughLogic";

function fmtTime(iso) {
  if (!iso) return "";
  try { return new Date(iso).toLocaleString("en-US", { timeZone: "America/Los_Angeles", dateStyle: "medium", timeStyle: "short" }); } catch { return ""; }
}

/**
 * Props: facilityId (string|null), isPractice, careHome?, onDone?()
 *   guided?        false or absent = the arrival and departure steps exactly as before. true adds the skip control and the location line (StampPanel).
 *   onStateChange? ({ arrival, departure }) => void, each { at, photo, location } (the same value StampPanel takes). Fires when it changes.
 */
export default function WalkthroughForm({ facilityId = null, isPractice = false, careHome, onDone, guided = false, onStateChange }) {
  const { loading: accessLoading, access } = useOverseerAccess();
  const gate = submitGate({ isPractice, access: accessLoading ? null : access });
  const [clientKey] = useState(() => newClientKey()); // generated once, kept in state
  const [items, setItems] = useState(null);
  const [loadError, setLoadError] = useState("");
  const [date, setDate] = useState(todayLA());
  const [wt, setWt] = useState(null);
  // The answers, the on-phone draft and the save queue (the hook has no screen of its own).
  const {
    answers, saveState, rowNote, flush, change, addRow, changeName, commitRowName, commitPendingNames, changeRowAnswer, removeRowAt, discardDraft,
  } = useWalkthroughAnswers({ walkthroughId: wt?.id, clientKey, saveFn: saveAnswers, persistDraft: !isPractice }); // Practice stores nothing on the phone
  const [open, setOpen] = useState({});
  const [step, setStep] = useState("start"); // start | arrival | items | departure | review | done
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [stamps, setStamps] = useState(emptyStamps);
  const [result, setResult] = useState(null);
  const submitting = useRef(false);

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

  async function start() {
    setBusy(true); setError("");
    const r = await walkthroughStart(facilityArg(isPractice, facilityId), date, clientKey);
    setBusy(false);
    if (!r?.ok) { setError(r?.error || NOT_AVAILABLE); return; }
    setWt(r.walkthrough);
    setStep(r.walkthrough.arrival_at ? "items" : "arrival");
    // Resuming a stamped walkthrough (guided only): how each stamp was made, and where the phone was, come from the database, not from null.
    if (guided && (r.walkthrough.arrival_at || r.walkthrough.departure_at)) {
      loadStampState(r.walkthrough.id).then((s) => { if (s?.ok && s.sides) setStamps((prev) => fillStampSides(prev, s.sides)); }).catch(() => {});
    }
  }
  // Arrival and departure stamps live in StampPanel. `at` stays mirrored on `wt` because the header line and the step jumps read it from there.
  const stampValue = useMemo(() => ({
    arrival: { ...stamps.arrival, at: wt?.arrival_at ?? stamps.arrival.at },
    departure: { ...stamps.departure, at: wt?.departure_at ?? stamps.departure.at },
  }), [stamps, wt?.arrival_at, wt?.departure_at]);
  function onStampChange(kind, next) {
    setStamps((prev) => ({ ...prev, [kind]: next[kind] }));
    if (next[kind]?.at) setWt((w) => (w ? { ...w, [`${kind}_at`]: next[kind].at } : w));
  }
  const beforeDepart = async () => ((await flush(wt.id)) ? null : "Your answers could not be saved yet. Check your signal and try again.");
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
      discardDraft();
      setResult(r); setStep("done");
    } finally { setBusy(false); }
  }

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
    <div className="space-y-4 p-1 pb-4">
      {banner}
      <div className="text-sm text-muted-foreground">{homeName}{isPractice ? " (practice)" : ""}{wt?.arrival_at ? ` - arrived ${fmtTime(wt.arrival_at)}` : ""}</div>
      {error && <p role="alert" className="text-sm text-red-600">{error}</p>}

      {step === "start" && (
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
            onChange={(next) => onStampChange("arrival", next)} onError={setError} />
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
          {blocker && <p role="alert" className="text-sm text-red-600">{blocker.message} ({blocker.item.label})</p>}
          {gate.locked && <p data-testid="submit-locked" className="text-sm text-amber-700">{gate.message}</p>}
        </div>
      )}

      {step === "departure" && (
        <div className="space-y-3">
          <h3 className="font-semibold">Departure photo</h3>
          <p className="text-sm">Take a photo as you leave.</p>
          <StampPanel kind="departure" walkthroughId={wt.id} isPractice={isPractice} guided={guided} value={stampValue}
            onChange={(next) => onStampChange("departure", next)} beforeStamp={beforeDepart} onError={setError} />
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
          {gate.locked && <p data-testid="submit-locked" className="text-sm text-amber-700">{gate.message}</p>}
        </div>
      )}

      {step === "items" && (
        <PinnedActionBar label="Continue to departure">
          <Button onClick={() => { commitPendingNames(); setStep("departure"); }} disabled={!!blocker}>Continue to departure</Button>
        </PinnedActionBar>
      )}
      {step === "review" && (
        <PinnedActionBar label="Review actions">
          <Button variant="outline" onClick={() => setStep("items")} disabled={busy}>Back to items</Button>
          <Button onClick={submit} disabled={busy || !!blocker || gate.locked}>{busy ? "Sending..." : "Submit"}</Button>
        </PinnedActionBar>
      )}
    </div>
  );
}
