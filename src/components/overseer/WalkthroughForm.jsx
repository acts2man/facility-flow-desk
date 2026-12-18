import { supabase } from "@/lib/supabaseClient";
import React, { useEffect, useMemo, useRef, useState, useCallback } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ChevronDown, ChevronRight, Loader2, CheckCircle2 } from "lucide-react";
import { todayLA } from "@/lib/dateLA";
import { base44 } from "@/api/base44Client";
import { bedroomCount, itemsForHome, barState, orderSections, BAR_CLASS, setupCount } from "@/lib/walkthroughSections";
import { useOverseerAccess } from "@/hooks/useOverseerAccess";
import { useAuth } from "@/lib/AuthContext";
import { useWalkthroughAnswers } from "@/hooks/useWalkthroughAnswers";
import PracticeBanner from "./PracticeBanner";
import StampPanel from "./StampPanel";
import OverReasonPanel from "./OverReasonPanel";
import WalkthroughItemRow from "./WalkthroughItemRow";
import BlockerList from "./BlockerList";
import { scrollToBlocker } from "@/lib/blockerJump";
import useSeedResidentRows from "@/hooks/useSeedResidentRows";
import useSeedSetupRows from "@/hooks/useSeedSetupRows";
import OverseerActionBar, { OVERSEER_ACTION_BAR_PAGE_PADDING } from "./OverseerActionBar";
import SectionMap from "./walkthroughMap/SectionMap";
import SectionView from "./walkthroughMap/SectionView";
import { C as MAP_COLORS, MapStyles } from "./walkthroughMap/MapTheme";
import { mapRows, continueTarget, residentNames } from "@/lib/walkthroughResidents";
import { useIsMobile } from "@/hooks/use-mobile";
import WrapSummary from "./walkthroughWrap/WrapSummary";
import CaregiverList from "./walkthroughWrap/CaregiverList";
import CaregiverPrint from "./walkthroughWrap/CaregiverPrint";
import {
  findings as wrapFindings, resolvePicks, buildPlan, cleanExtras, caregiverRows, printGroups, wrapCounts, defaultDue, dueOk, fmtWalkDate,
} from "@/lib/walkthroughWrap";
import {
  walkthroughItemsList, walkthroughStart, saveAnswers, submitWalkthrough, setWalkthroughFixPlan, newClientKey,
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
 *   sectionsStartOpen? false/absent = the Option B layout (owner decision 2026-12-18): the numbered section map, one section at a
 *                  time, resident sections grouped by person. true = the older layout, every section bar listed and open (kept for the
 *                  tests written against it, and as a one-prop way back).
 *   guided?        false or absent = the arrival and departure steps exactly as before. true adds the skip control and the location line (StampPanel).
 *   onStateChange? ({ arrival, departure }) => void, each { at, photo, location } (the same value StampPanel takes). Fires when it changes.
 */
export default function WalkthroughForm({ facilityId = null, isPractice = false, careHome, onDone, guided = false, onStateChange, sectionsStartOpen = false }) {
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
  const [rawItems, setRawItems] = useState(null);
  // Bedroom bars follow the home's own room list (same rooms as the Vacancy Tracker). undefined = still reading it.
  const [bedrooms, setBedrooms] = useState(isPractice || !facilityId ? null : undefined);
  const [livingRoom2, setLivingRoom2] = useState(false);
  // The home's saved Home Setup (bathrooms, living rooms, caregiver rooms). undefined = still reading; null = none to read.
  const [setup, setSetup] = useState(isPractice || !facilityId ? null : undefined);
  // Items this home can have at all (Living Room 2 included): what the answer hook may keep from a restored draft.
  const knownItems = useMemo(
    () => (rawItems && bedrooms !== undefined ? itemsForHome(rawItems, { bedrooms, livingRoom2: true }) : null),
    [rawItems, bedrooms],
  );
  const [loadError, setLoadError] = useState("");
  const [date, setDate] = useState(() => restored?.date || todayLA());
  const [wt, setWt] = useState(null);
  const [hasSaved, setHasSaved] = useState(() => !!restored?.wtId);
  const [open, setOpen] = useState({});
  const mapMode = !sectionsStartOpen;
  // Option B: which section is on screen (null = the map).
  const [current, setCurrent] = useState(null);
  useEffect(() => { if (mapMode && typeof window !== "undefined" && typeof window.scrollTo === "function") { try { window.scrollTo(0, 0); } catch { /* jsdom */ } } }, [current, mapMode]);
  const [step, setStep] = useState("start"); // start | arrival | items | departure | summary | carelist | review | done
  // The wrap-up (owner decisions 2026-12-18): who fixes each finding, the caregiver list's day, its own lines. Kept with the draft.
  const today = todayLA();
  const [picks, setPicks] = useState(() => restored?.wrap?.picks || {});
  const [listDue, setListDue] = useState(() => (dueOk(today, restored?.wrap?.listDue) ? restored.wrap.listDue : defaultDue(today)));
  const [extras, setExtras] = useState(() => (Array.isArray(restored?.wrap?.extras) ? restored.wrap.extras : []));
  const [printData, setPrintData] = useState(null);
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
    answers, saveState, rowNote, flush, change, addRow, changeName, commitRowName, commitPendingNames, changeRowAnswer, removeRowAt, seedRows, markSectionMet, reset: resetAnswers,
    residentAnswer, residentAll, residentFillRest, residentClear, fillItemsMet,
  } = useWalkthroughAnswers({
    walkthroughId: wt?.id, clientKey, saveFn: saveAnswers, knownItemIds: knownItems ? knownItems.map((i) => i.id) : undefined,
    initialAnswers: restored?.answers || {}, draftWalkthroughId: restored?.wtId || null, onPersist: (a) => persist({ answers: a }),
    texts: { saving: "Saving...", saved: "Sent", failed: NOT_SENT_YET },
  });

  useEffect(() => {
    let live = true;
    (async () => {
      const r = await walkthroughItemsList();
      if (!live) return;
      if (r?.ok) setRawItems(r.items || []); else { setRawItems([]); setLoadError(r?.error || NOT_AVAILABLE); }
    })();
    return () => { live = false; };
  }, []);

  useEffect(() => {
    if (isPractice || !facilityId) return undefined;
    let live = true;
    (async () => {
      try {
        const rooms = await base44.entities.Room.filter({ facility_id: facilityId });
        if (live) setBedrooms(bedroomCount(rooms));
      } catch { if (live) setBedrooms(null); } // unreadable: the default count, never a blank walkthrough
    })();
    return () => { live = false; };
  }, [facilityId, isPractice]);

  // Home Setup drives the walkthrough (owner decision 2026-12-18): two or more living rooms draw the second one from the start,
  // and the bathroom / caregiver-room counts give the hot-water and caregiver-room rows. Unreadable = the defaults.
  useEffect(() => {
    if (isPractice || !facilityId) return undefined;
    let live = true;
    // A read that never answers must not hold the room rows forever: after 8 seconds use the defaults (one row each).
    const giveUp = setTimeout(() => { if (live) setSetup((cur) => (cur === undefined ? null : cur)); }, 8000);
    (async () => {
      try {
        const { data, error } = await supabase.rpc("home_setup_read", { p_facility_id: facilityId });
        if (!live) return;
        setSetup(!error && data && typeof data === "object" ? data : null);
        if (!error && setupCount(data?.living_rooms) >= 2) setLivingRoom2(true);
      } catch { if (live) setSetup(null); }
    })();
    return () => { live = false; clearTimeout(giveUp); };
  }, [facilityId, isPractice]);

  // A second living room is drawn once she adds it, or when it already has an answer (a restored draft).
  useEffect(() => {
    if (livingRoom2 || !rawItems) return;
    if (rawItems.some((i) => i.section === "living_room_2" && answers[i.id]?.status)) setLivingRoom2(true);
  }, [rawItems, answers, livingRoom2]);
  const items = useMemo(
    // The list never waits for Home Setup; only the room rows do (useSeedSetupRows).
    () => (rawItems && bedrooms !== undefined
      ? itemsForHome(rawItems, { bedrooms, livingRoom2, caregiverRooms: setupCount(setup?.staff_rooms) })
      : null),
    [rawItems, bedrooms, livingRoom2, setup],
  );
  useSeedResidentRows({ items, answers, seedRows, facilityId, isPractice, walkthroughId: wt?.id, enabled: !!items && !!wt });
  useSeedSetupRows({ items, answers, seedRows, setup, enabled: !!items && !!wt });
  const sections = useMemo(() => orderSections(groupSections(items)), [items]);
  const counts = useMemo(() => reviewCounts(items, answers), [items, answers]);
  const blocker = useMemo(() => firstBlocker(items, answers), [items, answers]);
  const blockers = useMemo(() => allBlockers(items, answers), [items, answers]);
  const wrapList = useMemo(() => wrapFindings(sections, answers), [sections, answers]);
  const resolved = useMemo(() => resolvePicks(wrapList, picks, listDue), [wrapList, picks, listDue]);
  const wrapTally = useMemo(() => wrapCounts(resolved), [resolved]);
  // Tapping a line in the list: open that section, go to the items step if she is on the review step, then scroll once it is drawn.
  const [jumpTo, setJumpTo] = useState(null);
  const jumpToBlocker = (b) => {
    setOpen((o) => ({ ...o, [b.item.section]: true }));
    if (mapMode) setCurrent(b.item.section);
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
      const lines = cleanExtras(extras, listDue);
      if (resolved.length || lines.length) {
        const plan = await setWalkthroughFixPlan(wt.id, buildPlan(resolved), lines);
        if (!plan?.ok) { setError(plan?.error || NOT_AVAILABLE); submitting.current = false; return; }
      }
      const r = await submitWalkthrough(wt.id);
      if (!r?.ok) { setError(r?.error || NOT_AVAILABLE); submitting.current = false; return; }
      if (draftIdRef.current) clearDraft(storage(), draftIdRef.current);
      const rows = caregiverRows(resolved, extras, listDue);
      setPrintData(rows.length ? { groups: printGroups(today, rows), count: rows.length } : null);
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
    setStep(wt.departure_at ? afterDeparture() : "departure");
  }
  /** After the departure photo: the Summary when something needs fixing, otherwise straight to Review. */
  function afterDeparture() { return wrapList.length ? "summary" : "review"; }
  function savePicks(next) { setPicks(next); persist({ wrap: { picks: next, listDue, extras } }); }
  function pickFix(key, fixBy) { savePicks({ ...picks, [key]: { ...(picks[key] || {}), fix_by: fixBy, offList: fixBy === "caregiver" ? true : picks[key]?.offList } }); }
  function toggleCaregiver(key, on) { savePicks({ ...picks, [key]: { ...(picks[key] || {}), fix_by: on ? "caregiver" : "self", offList: true } }); }
  function dueFor(key, ymd) { savePicks({ ...picks, [key]: { ...(picks[key] || {}), due: ymd } }); }
  function changeListDue(ymd) { setListDue(ymd); persist({ wrap: { picks, listDue: ymd, extras } }); }
  function changeExtras(next) { setExtras(next); persist({ wrap: { picks, listDue, extras: next } }); }
  // In the Option B layout the items step has its own bottom bar (All sections / Next, Continue / Finish).
  const showBar = isMobile && !!wt && ((step === "items" && !mapMode) || step === "departure" || step === "review");
  const padBottom = showBar || (isMobile && !!wt && step === "items" && mapMode) || (isMobile && (step === "summary" || step === "carelist"));
  const mapApi = {
    change, addRow, changeName, commitRowName, changeRowAnswer, removeRowAt, seedRows, markSectionMet,
    residentAnswer, residentAll, residentFillRest, residentClear, fillItemsMet,
  };
  const rowsForMap = useMemo(() => mapRows(sections, answers), [sections, answers]);
  const residentCount = useMemo(() => {
    const rc = sections.find((s) => s.section === "resident_check") || sections.find((s) => s.items.some((it) => it.per_resident));
    return rc ? residentNames(rc.items, answers).length : 0;
  }, [sections, answers]);
  const setupText = [
    Number.isFinite(bedrooms) ? `${bedrooms} ${bedrooms === 1 ? "bedroom" : "bedrooms"}` : null,
    sections.some((s) => s.section === "living_room") ? `${livingRoom2 ? 2 : 1} living ${livingRoom2 ? "rooms" : "room"}` : null,
    setupCount(setup?.bathrooms) ? `${setupCount(setup.bathrooms)} ${setupCount(setup.bathrooms) === 1 ? "bathroom" : "bathrooms"}` : null,
    setupCount(setup?.staff_rooms) ? `${setupCount(setup.staff_rooms)} caregiver ${setupCount(setup.staff_rooms) === 1 ? "room" : "rooms"}` : null,
    residentCount ? `${residentCount} ${residentCount === 1 ? "resident" : "residents"}` : null,
  ].filter(Boolean).join(" · ");
  /** Finish on the map: go to the departure step, or to the first thing that is stopping Submit. */
  function finishItems() {
    commitPendingNames();
    if (blocker) { jumpToBlocker(blocker); return; }
    setCurrent(null);
    setStep("departure");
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
        {printData && (
          <div className="space-y-2">
            <p className="text-sm">{printData.count} {printData.count === 1 ? "item is" : "items are"} on the caregiver list. Print it and hand it to the caregivers.</p>
            <Button data-testid="wt-print" onClick={() => { try { window.print(); } catch { /* no printer */ } }} className="h-12 text-base">Print caregiver list</Button>
            <div className="rounded-xl border bg-white p-2 overflow-x-auto">
              <CaregiverPrint homeLabel={homeName} walkDateText={fmtWalkDate(date)} groups={printData.groups} />
            </div>
          </div>
        )}
        {onDone && <Button onClick={onDone} className="h-12 text-base">Back to Today</Button>}
      </div>
    );
  }

  return (
    <div className={`space-y-4 p-1${padBottom ? ` ${OVERSEER_ACTION_BAR_PAGE_PADDING}` : ""}`}>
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

      {step === "items" && mapMode && (
        <div className="rounded-2xl p-2 space-y-3" style={{ background: MAP_COLORS.page }} data-testid="wt-map-layout">
          <MapStyles />
          {(() => {
            const idx = current ? sections.findIndex((s) => s.section === current) : -1;
            if (idx < 0) {
              return (
                <SectionMap
                  rows={rowsForMap}
                  homeName={homeName}
                  setupText={setupText}
                  onOpen={setCurrent}
                  continueRow={continueTarget(rowsForMap)}
                  onFinish={finishItems}
                  mobile={isMobile}
                >
                  {!livingRoom2 && rawItems.some((i) => i.section === "living_room_2") && (
                    <Button type="button" variant="outline" className="w-full h-12 text-base rounded-2xl" onClick={() => setLivingRoom2(true)}>+ Add a second living room</Button>
                  )}
                  {rowNote && <p role="status" className="text-xs text-amber-700">{rowNote}</p>}
                  <p className="text-xs text-muted-foreground">{saveState}</p>
                  <BlockerList blockers={blockers} onJump={jumpToBlocker} />
                  {gate.locked && <p data-testid="submit-locked" className="text-sm text-amber-700">{gate.message}</p>}
                </SectionMap>
              );
            }
            const s = sections[idx];
            const nx = rowsForMap[idx + 1] || null;
            return (
              <>
                <SectionView
                  key={s.section}
                  section={s}
                  number={idx + 1}
                  answers={answers}
                  walkthroughId={wt.id}
                  api={mapApi}
                  next={nx}
                  onBack={() => { commitPendingNames(); setCurrent(null); }}
                  onNext={() => { commitPendingNames(); setCurrent(nx ? nx.section : null); }}
                  mobile={isMobile}
                />
                {rowNote && <p role="status" className="text-xs text-amber-700">{rowNote}</p>}
                <p className="text-xs text-muted-foreground">{saveState}</p>
              </>
            );
          })()}
        </div>
      )}

      {step === "items" && !mapMode && (
        <div className="space-y-3">
          <p className="text-xs text-muted-foreground">Tap a bar to open it. Do the sections in any order. A bar turns green when every item in it is answered.</p>
          {sections.map((s) => {
            const p = sectionProgress(s.items, answers);
            const isOpen = open[s.section] ?? sectionsStartOpen;
            const problems = s.items.filter((it) => !it.per_resident && ["needs_attention", "not_met"].includes(answers[it.id]?.status)).length;
            const state = barState(p, problems);
            const bar = BAR_CLASS[state];
            return (
              <div key={s.section} data-section={s.section} data-bar={state} className="space-y-2">
                <button type="button" aria-expanded={isOpen}
                  className={`w-full min-h-[3.25rem] flex items-center justify-between gap-2 rounded-2xl border-2 px-4 py-3 text-left text-base font-semibold ${bar}`}
                  onClick={() => setOpen((o) => ({ ...o, [s.section]: !isOpen }))}>
                  <span className="flex items-center gap-2">{state === "open" || state === "partial" ? (isOpen ? <ChevronDown className="h-5 w-5" /> : <ChevronRight className="h-5 w-5" />) : <CheckCircle2 className="h-5 w-5" />}{s.label}</span>
                  <span className="text-xs font-normal opacity-90">{problems > 0 ? `${problems} need attention · ` : ""}{p.done} of {p.total}</span>
                </button>
                {isOpen && (
                  <div className="rounded-2xl border p-3 space-y-3">
                    <Button type="button" variant="outline" className="w-full min-h-11" data-testid="section-all-met" onClick={() => markSectionMet(s.items)}>All met</Button>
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
          {!livingRoom2 && rawItems.some((i) => i.section === "living_room_2") && (
            <Button type="button" variant="outline" className="w-full h-12 text-base rounded-2xl" onClick={() => setLivingRoom2(true)}>+ Add a second living room</Button>
          )}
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
          {wt.departure_at && <Button onClick={() => setStep(afterDeparture())} className="h-12 text-base">{wrapList.length ? "Summary" : "Review"}</Button>}
          <Button variant="ghost" onClick={() => setStep("items")} className="h-12 text-base">Back to items</Button>
        </div>
      )}

      {step === "summary" && (
        <div className="rounded-2xl p-2" style={{ background: MAP_COLORS.page }}>
          <MapStyles />
          <WrapSummary resolved={resolved} counts={wrapTally} homeName={homeName} onPick={pickFix}
            onNext={() => setStep("carelist")} onBack={() => setStep("departure")} mobile={isMobile} />
        </div>
      )}

      {step === "carelist" && (
        <div className="rounded-2xl p-2" style={{ background: MAP_COLORS.page }}>
          <MapStyles />
          <CaregiverList
            candidates={resolved.filter((f) => f.fixBy === "caregiver" || picks[f.key]?.offList)}
            todayYmd={today} listDue={listDue} onListDue={changeListDue}
            onToggle={toggleCaregiver} onDue={dueFor}
            extras={extras} onExtras={changeExtras}
            otherCounts={{ self: wrapTally.self, leadership: wrapTally.leadership }}
            onNext={() => setStep("review")} onBack={() => setStep("summary")} mobile={isMobile} />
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
          {wrapList.length > 0 && (
            <p data-testid="review-wrap-line" className="text-sm">
              Caregiver list: {wrapTally.caregiver + cleanExtras(extras, listDue).length} · You fix: {wrapTally.self} · Leadership: {wrapTally.leadership}
            </p>
          )}
          {counts.unanswered > 0 && <p className="text-sm text-amber-700">Some items are not answered. You can still submit.</p>}
          <BlockerList blockers={blockers} onJump={jumpToBlocker} />
          <div className="flex gap-2">
            {wrapList.length > 0
              ? <Button variant="outline" onClick={() => setStep("carelist")} disabled={busy} className="h-12 text-base">Back to caregiver list</Button>
              : <Button variant="outline" onClick={() => setStep("items")} disabled={busy} className="h-12 text-base">Back to items</Button>}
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
