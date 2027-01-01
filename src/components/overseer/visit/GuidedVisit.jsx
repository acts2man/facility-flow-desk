import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { PurchaseHomeContext } from "../PurchaseApprovalButton";
import { Button } from "@/components/ui/button";
import { Loader2, CheckCircle2, Timer, PauseCircle, ListChecks } from "lucide-react";
import { todayLA } from "@/lib/dateLA";
import { useOverseerAccess } from "@/hooks/useOverseerAccess";
import { useAuth } from "@/lib/AuthContext";
import { useIsMobile } from "@/hooks/use-mobile";
import { useWalkthroughAnswers } from "@/hooks/useWalkthroughAnswers";
import PracticeBanner from "../PracticeBanner";
import StampPanel from "../StampPanel";
import OverReasonPanel from "../OverReasonPanel";
import WalkthroughForm from "../WalkthroughForm";
import BlockerList from "../BlockerList";
import RoomsNotCheckedNote from "../RoomsNotCheckedNote";
import { scrollToBlocker } from "@/lib/blockerJump";
import { orderSections, setupCount, roomsNotChecked } from "@/lib/walkthroughSections";
import useSeedResidentRows from "@/hooks/useSeedResidentRows";
import useSeedSetupRows from "@/hooks/useSeedSetupRows";
import useHomeWalkthroughItems from "@/hooks/useHomeWalkthroughItems";
import useWalkthroughWrap from "@/hooks/useWalkthroughWrap";
import SectionMap from "../walkthroughMap/SectionMap";
import SectionView from "../walkthroughMap/SectionView";
import { C as MAP_COLORS, MapStyles } from "../walkthroughMap/MapTheme";
import WrapSummary from "../walkthroughWrap/WrapSummary";
import CaregiverList from "../walkthroughWrap/CaregiverList";
import CaregiverPrint from "../walkthroughWrap/CaregiverPrint";
import { fmtWalkDate } from "@/lib/walkthroughWrap";
import { mapRows, continueTarget, residentNames } from "@/lib/walkthroughResidents";
import OverseerActionBar, { OVERSEER_ACTION_BAR_PAGE_PADDING } from "../OverseerActionBar";
import VisitPlanDialog from "./VisitPlanDialog";
import { StartInterruptionPanel, InterruptedScreen } from "./InterruptionPanels";
import { walkthroughItemsList, walkthroughStart, saveAnswers, submitWalkthrough, newClientKey, getWalkthrough, overseerToday } from "@/lib/overseerPortalApi";
import { emptyStamps, fillStampSides } from "@/lib/stampLogic";
import { loadStampState } from "@/lib/stampApi";
import { draftIsStale, lastHandoffMs } from "@/lib/overseerPairApi";
import {
  NO_ANSWERS_MESSAGE, SAVE_BEFORE_STAMP_MS, SAVE_TIMEOUT_MESSAGE, SAVE_FAILED_MESSAGE, SAVE_RETRY_OK_MESSAGE,
  answeredCount, finishDisabledReason, raceTimeout,
} from "@/lib/checkoutReasons";
import {
  OVER_REASON_CODES, reasonComplete, trimReason, isOverTimeRefusal, isAlreadyCheckedOut, VISIT_CHECK_TIMEOUT_MS,
} from "@/lib/overseerOverReason";
import {
  submitGate, facilityArg, groupSections, reviewCounts, firstBlocker, allBlockers, saveDraft, clearDraft, submitSummary,
  weekStartOf, walkthroughDraftId, findWalkthroughDraft,
} from "@/lib/overseerWalkthroughLogic";
import {
  PAUSE_CAP_MS, parseVisit, parsePractice, isLaterPacificDay, reasonNeeded, allowedMinutes,
  activeMinutes, practiceActiveMinutes, toMs, formatClock, visitState, reasonRequired, minutesLabel,
  clockOffsetMs, serverNowMs,
} from "@/lib/visitLogic";
import {
  visitGet, visitSetOverReason, visitInterrupt, visitResume, NOT_AVAILABLE,
} from "@/lib/visitApi";

const STATE_CLASS = {
  ok: "border-slate-300 bg-white text-slate-900",
  over: "border-amber-500 bg-amber-50 text-amber-900",
  overrun: "border-red-500 bg-red-50 text-red-900",
};
const NO_VISIT_MESSAGE = "This visit has no timing. Check out when you are done.";
const TRY_AGAIN_BTN = "inline-flex items-center min-h-11 px-2 underline"; // a tap target of at least 44px
const NOT_SENT_YET = "Not sent yet. Your answers are on this phone and will be sent when you have signal.";

function storage() { try { return window.localStorage; } catch { return null; } }
function fmtTime(iso) {
  if (!iso) return "";
  try { return new Date(iso).toLocaleString("en-US", { timeZone: "America/Los_Angeles", dateStyle: "medium", timeStyle: "short" }); } catch { return ""; }
}
function fmtClock(ms) {
  try { return new Date(ms).toLocaleTimeString("en-US", { timeZone: "America/Los_Angeles", hour: "numeric", minute: "2-digit" }); } catch { return ""; }
}
// What the draft may hold for the over-time reason: a picker code and its text, nothing else.
function savedReason(r) {
  if (!r || typeof r !== "object") return { code: "", text: "" };
  return { code: OVER_REASON_CODES.includes(r.code) ? r.code : "", text: typeof r.text === "string" ? r.text.slice(0, 500) : "" };
}
function reasonFromVisit(v) {
  const code = v && OVER_REASON_CODES.includes(v.reasonCode) ? v.reasonCode : "";
  return { code, text: code ? String(v.reasonText ?? "") : "" };
}

/**
 * The guided visit: one clock from the arrival photo to the departure photo. A visit plan pop-up before the clock starts shows the five parts
 * of a good visit and their guide minutes; then she goes straight to the walkthrough map and on to check-out, with no "Next step" screens
 * (owner decision 2026-12-18). No step time is stored any more (visit_step_mark is no longer called).
 * Props: facilityId (string|null), isPractice, careHome?, onDone?()  (the same as WalkthroughForm; WalkthroughEntry picks which one opens)
 *
 * It reads and writes the SAME on-phone draft as WalkthroughForm (one per person + home + week), so a visit can be handed over to the plain
 * checklist at any time without losing an answer or a photo. It is handed over when the arrival was stamped while the guide switch was off
 * (the visit's own `enforce` is false) or no visit row exists: that visit is not timed and the plain form is the one that can finish it.
 * Practice runs the same screens with the real stamp panel and the real walkthrough, and stores no pause, stop or reason: pause and stop
 * are simulated on the screen.
 */
export default function GuidedVisit({ facilityId = null, isPractice = false, careHome, onDone }) {
  const { loading: accessLoading, access } = useOverseerAccess();
  const gate = submitGate({ isPractice, access: accessLoading ? null : access });
  const auth = useAuth();
  const isMobile = useIsMobile();
  // The REAL login, so "view as" never files a draft under someone else (same as WalkthroughForm).
  const userId = auth?.actualUser?.id || auth?.user?.id || null;
  const [found] = useState(() => findWalkthroughDraft(storage(), { userId, facilityId, isPractice, todayYmd: todayLA() }));
  const restored = found?.draft || null;
  const [clientKey, setClientKey] = useState(() => restored?.clientKey || newClientKey());
  const [hasSaved, setHasSaved] = useState(() => !!restored?.wtId);
  const date = restored?.date || todayLA();

  const [phase, setPhase] = useState("loading"); // loading | start | arrival | visit | checkout | handoff | done
  const [loadError, setLoadError] = useState("");
  const [rawItems, setRawItems] = useState(null); // walkthrough_items_list; the home's own list is `items` below
  const [wt, setWt] = useState(null);
  const [visit, setVisit] = useState(null); // visit_get's visit (parseVisit / parsePractice). Kept when a later refresh fails.
  const visitRef = useRef(null);
  const [visitLoad, setVisitLoad] = useState("idle"); // idle | loading | ok | failed | no_visit
  const lastLoad = useRef("idle");
  const [visitChecked, setVisitChecked] = useState(false); // the first visit read has answered (or timed out): Record departure may be tapped
  // The walkthrough step uses the same layout as the plain walkthrough (owner decision 2026-12-18): the numbered section map, one
  // section on screen at a time (current = its key; null = the map).
  const [current, setCurrent] = useState(null);
  // After the departure: the Summary (who fixes each finding) and the caregiver list, then Finish visit. wrapDone = she went through them.
  const [wrapStep, setWrapStep] = useState(null); // null | "summary" | "carelist"
  const [wrapDone, setWrapDone] = useState(false);
  const [printData, setPrintData] = useState(null);
  const [arrivalMs, setArrivalMs] = useState(null);
  const [departureMs, setDepartureMs] = useState(null);
  const offsetRef = useRef(0); // server minus device clock; 0 = trust the device clock
  const [now, setNow] = useState(() => Date.now());
  const [planOpen, setPlanOpen] = useState(false); // "start" = the opening plan before the clock; "visit" = the reminder during the visit
  const [stamps, setStamps] = useState(emptyStamps);
  const [overReason, setOverReason] = useState(() => savedReason(restored?.overReason));
  const [reasonForced, setReasonForced] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState(null);
  const [savedLocallyAt, setSavedLocallyAt] = useState(null);
  // Pause / stop
  const [showInterrupt, setShowInterrupt] = useState(false);
  const [interruptBusy, setInterruptBusy] = useState(false);
  const [interruptError, setInterruptError] = useState("");
  const [sim, setSim] = useState({ pausedMs: 0, stoppedMs: 0, open: null, stopUsed: false }); // Practice only: nothing here is stored anywhere
  const submitting = useRef(false);
  const draftIdRef = useRef(found?.id || null);
  const draftRef = useRef(restored || null);
  const wtIdRef = useRef(null);
  const resumed = useRef(false); // the visit has been opened once (by itself or by a tap): never open it twice
  const [serverDraft, setServerDraft] = useState(false); // started on the server this week, with no copy on this phone
  const arrivedRef = useRef(false);

  /** Write the draft to this phone (only once a walkthrough has been started, so the key is known). Same record WalkthroughForm reads. */
  const persist = useCallback((patch) => {
    if (!draftIdRef.current) return;
    const next = { ...(draftRef.current || {}), ...patch, v: 1, savedAt: Date.now() };
    draftRef.current = next;
    saveDraft(storage(), draftIdRef.current, next);
    setSavedLocallyAt(next.savedAt);
  }, []);

  // This home's items (bedrooms from its rooms, Home Setup rows). A restored draft's answers are enough to know about a second
  // living room: one that is answered now was drawn already.
  const home = useHomeWalkthroughItems({ rawItems, facilityId, isPractice, answers: restored?.answers });
  const items = home.items;
  const {
    answers, saveState, rowNote, flush, change, addRow, changeName, commitRowName, commitPendingNames, changeRowAnswer, removeRowAt, seedRows, markSectionMet, clearSectionMet, reset: resetAnswers,
    residentAnswer, residentAll, residentFillRest, residentClear, fillItemsMet, loadServerAnswers,
  } = useWalkthroughAnswers({
    walkthroughId: wt?.id, clientKey, saveFn: saveAnswers, knownItemIds: home.knownItems ? home.knownItems.map((i) => i.id) : undefined,
    initialAnswers: restored?.answers || {}, draftWalkthroughId: restored?.wtId || null, onPersist: (a) => persist({ answers: a }),
    texts: { saving: "Saving...", saved: "Sent", failed: NOT_SENT_YET },
  });

  // ---- load: the checklist items --------------------------------------------------------------------------------------------------------
  useEffect(() => {
    let live = true;
    (async () => {
      const it = await walkthroughItemsList();
      if (!live) return;
      if (it?.ok) { setRawItems(it.items || []); setPhase("start"); } else { setRawItems([]); setLoadError(it?.error || NOT_AVAILABLE); }
    })();
    return () => { live = false; };
  }, []);

  const allowed = visit ? visit.allowed : null;
  const grace = visit ? visit.grace : 0;
  // Before the visit is read (the opening plan), her allowed time comes from her number of homes by the same rule as the server.
  const planAllowed = allowed ?? (access?.homes ? allowedMinutes(access.homes.length) : null);
  const formDates = useSeedResidentRows({ items, answers, seedRows, facilityId, isPractice, walkthroughId: wt?.id, enabled: !!items && !!wt });
  useSeedSetupRows({ items, answers, seedRows, setup: home.setup, enabled: !!items && !!wt });
  const sections = useMemo(() => orderSections(groupSections(items)), [items]);
  const wrap = useWalkthroughWrap({ restored, persist, sections, answers, walkDate: date });
  const counts = useMemo(() => reviewCounts(items, answers), [items, answers]);
  const blocker = useMemo(() => firstBlocker(items, answers), [items, answers]);
  const blockers = useMemo(() => allBlockers(items, answers), [items, answers]);
  const roomsUnchecked = useMemo(() => roomsNotChecked(home.knownItems, answers, home.setup), [home.knownItems, answers, home.setup]);
  const noAnswers = answeredCount(counts) === 0;
  const mapApi = {
    change, addRow, changeName, commitRowName, changeRowAnswer, removeRowAt, seedRows, markSectionMet, clearSectionMet,
    residentAnswer, residentAll, residentFillRest, residentClear, fillItemsMet,
  };
  const rowsForMap = useMemo(() => mapRows(sections, answers), [sections, answers]);
  const residentCount = useMemo(() => {
    const rc = sections.find((x) => x.section === "resident_check") || sections.find((x) => x.items.some((it) => it.per_resident));
    return rc ? residentNames(rc.items, answers).length : 0;
  }, [sections, answers]);
  const bedrooms = home.bedrooms;
  const setupText = [
    Number.isFinite(bedrooms) ? `${bedrooms} ${bedrooms === 1 ? "bedroom" : "bedrooms"}` : null,
    sections.some((x) => x.section === "living_room") ? `${home.livingRoom2 ? 2 : 1} living ${home.livingRoom2 ? "rooms" : "room"}` : null,
    setupCount(home.setup?.bathrooms) ? `${setupCount(home.setup.bathrooms)} ${setupCount(home.setup.bathrooms) === 1 ? "bathroom" : "bathrooms"}` : null,
    setupCount(home.setup?.staff_rooms) ? `${setupCount(home.setup.staff_rooms)} caregiver ${setupCount(home.setup.staff_rooms) === 1 ? "room" : "rooms"}` : null,
    residentCount ? `${residentCount} ${residentCount === 1 ? "resident" : "residents"}` : null,
  ].filter(Boolean).join(" · ");
  const [saveStuck, setSaveStuck] = useState(false); // the save before the departure stamp timed out or failed: "Try again" is shown
  const [saveNote, setSaveNote] = useState("");
  // Tapping a line in the list takes her to that item. From check-out the items are not on screen, so she goes back to the
  // walkthrough map; its Finish takes her to check-out again.
  const [jumpTo, setJumpTo] = useState(null);
  const jumpToBlocker = (b) => {
    setCurrent(b.item.section);
    setWrapStep(null);
    if (phase === "checkout") { setPhase("visit"); persist({ atCheckout: false }); }
    setJumpTo(b);
  };
  // "Back to items" from check-out: the same way back as a blocker line, with no item to scroll to. Before the departure it is the plain way back;
  // after it, it is LATE ENTRY (answers added once the clock has stopped; the arrival and departure stay exactly as recorded, and the database marks the
  // answers as entered after check-out). Neither calls a clock function.
  const backToItems = () => {
    if (phase !== "checkout") return;
    setError(""); setSaveStuck(false); setSaveNote("");
    setCurrent(null); setWrapStep(null);
    setPhase("visit"); persist({ atCheckout: false });
  };
  useEffect(() => {
    if (!jumpTo) return;
    if (phase === "visit") scrollToBlocker(null, jumpTo);
    setJumpTo(null);
  }, [jumpTo, phase]);

  // ---- the clock ----------------------------------------------------------------------------------------------------------------------------
  const interruption = isPractice ? sim.open : (visit?.interruption || null);
  const interrupted = !!interruption;
  const running = (phase === "visit" || phase === "checkout") && arrivalMs != null && departureMs == null;
  useEffect(() => {
    if (!running) return undefined;
    const t = setInterval(() => setNow(serverNowMs(Date.now(), offsetRef.current)), 1000);
    return () => clearInterval(t);
  }, [running]);
  // ACTIVE time: pauses (up to 60 minutes in all) and stops are taken out. A real visit extends the database's last answer; Practice works it out here.
  const active = isPractice
    ? practiceActiveMinutes({ arrivalMs, departureMs, nowMs: now, pausedMs: sim.pausedMs, stoppedMs: sim.stoppedMs, open: sim.open })
    : activeMinutes(visit, now);
  const vState = visitState(active, allowed, grace);

  // The over-time reason is kept in the draft as she types, so a closed tab at check-out keeps it.
  useEffect(() => {
    if (!wt?.id || (phase !== "visit" && phase !== "checkout")) return;
    persist({ overReason });
  }, [overReason, phase, wt?.id, persist]);

  // ---- reading the visit ----------------------------------------------------------------------------------------------------------------------
  // allowed minutes, home count, grace, the server's live "over", the open pause or stop and server_now all come from visit_get, never from a
  // calculation here. Until it has answered the screen says "Loading" and demands no reason. A failed refresh keeps the last good answer.
  async function loadVisit(walkthroughId) {
    if (!walkthroughId) return null;
    if (!visitRef.current) setVisitLoad("loading");
    const sentMs = Date.now();
    const r = await visitGet({ walkthroughId });
    const receivedMs = Date.now();
    const v = !r?.ok ? null : isPractice ? parsePractice(r) : r.practice ? null : parseVisit(r.visit);
    if (!v) {
      const noVisit = !isPractice && r?.ok === false && r.code === "no_visit";
      lastLoad.current = noVisit ? "no_visit" : "failed";
      if (!visitRef.current) setVisitLoad(noVisit ? "no_visit" : "failed");
      setVisitChecked(true);
      return null;
    }
    lastLoad.current = "ok";
    if (!isPractice && v.serverNowMs != null) {
      offsetRef.current = clockOffsetMs({ serverMs: v.serverNowMs, sentMs, receivedMs });
      setNow(serverNowMs(Date.now(), offsetRef.current));
    }
    visitRef.current = v; setVisit(v); setVisitLoad("ok"); setVisitChecked(true);
    return v;
  }

  function enterVisit(arrMs, nextPhase = "visit") {
    setArrivalMs(arrMs);
    setNow(serverNowMs(Date.now(), offsetRef.current));
    setPhase(nextPhase);
  }

  // ---- starting / resuming ------------------------------------------------------------------------------------------------------------------
  async function start() {
    resumed.current = true;
    setBusy(true); setError("");
    const r = await walkthroughStart(facilityArg(isPractice, facilityId), date, clientKey);
    if (!r?.ok) {
      setBusy(false);
      setError(hasSaved ? `${r?.error || NOT_AVAILABLE} Your answers are still saved on this phone.` : (r?.error || NOT_AVAILABLE));
      return;
    }
    const w = r.walkthrough;
    if (w.status === "submitted") {
      if (draftIdRef.current) clearDraft(storage(), draftIdRef.current);
      setBusy(false); setResult({ ok: true, already_submitted: true }); setPhase("done");
      return;
    }
    const forgetDraft = () => {
      if (draftIdRef.current) clearDraft(storage(), draftIdRef.current);
      draftIdRef.current = null; draftRef.current = null;
      resetAnswers(); setStamps(emptyStamps()); setSavedLocallyAt(null);
      setOverReason({ code: "", text: "" }); setReasonForced(false); setVisitChecked(false);
    };
    if (w.status === "cancelled") {
      forgetDraft();
      setClientKey(newClientKey()); setHasSaved(false);
      setBusy(false);
      setError("That walkthrough was cancelled. Press Start to begin a new one.");
      setPhase("start");
      return;
    }
    // The server returned a DIFFERENT walkthrough from the one this draft was saved under: the draft's answers are not this walkthrough's.
    if (restored?.wtId && restored.wtId !== w.id) forgetDraft();
    // A training partner finished part of this one after this phone last saved: the phone's older answers must not go back over theirs.
    else if (restored?.answers && !isPractice && draftIsStale(restored.savedAt, await lastHandoffMs(w.id))) forgetDraft();
    if (!draftIdRef.current) {
      draftIdRef.current = walkthroughDraftId({ userId, facilityId, isPractice, weekStart: weekStartOf(date) });
    }
    wtIdRef.current = w.id;
    persist({ date, clientKey, wtId: w.id, facilityId: isPractice ? null : facilityId, isPractice: !!isPractice });
    setWt(w);
    if (restored?.answers) flush(w.id); // answers from this phone may never have reached the server (the save is an upsert)
    // The answers already saved on the server come back too, under this phone's. Without this, a walkthrough started on another phone (or
    // before the browser was cleared) opened with nothing answered and looked like it had started over (Home #28, 2026-12-22).
    if (w.arrival_at) {
      const g = await Promise.resolve().then(() => getWalkthrough(w.id)).catch(() => null);
      if (g?.ok && Array.isArray(g.answers)) loadServerAnswers(g.answers);
    }

    if (!w.arrival_at) {
      if (isPractice) await loadVisit(w.id); // Practice shows the allowed time before the arrival photo
      setBusy(false); setPhase("arrival");
      return;
    }
    // Resuming a stamped walkthrough: how each stamp was made, and where the phone was, come from the database.
    loadStampState(w.id).then((st) => { if (st?.ok && st.sides) setStamps((prev) => fillStampSides(prev, st.sides)); }).catch(() => {});
    const arrMs = toMs(w.arrival_at);
    const dep = toMs(w.departure_at);
    setDepartureMs(dep);
    const v = await loadVisit(w.id);
    setBusy(false);
    // A visit that began while the guide switch was off (enforce false), or has no visit row, is not timed: the plain checklist finishes it.
    if (!isPractice && (lastLoad.current === "no_visit" || (v && !v.enforce))) { setPhase("handoff"); return; }
    // Departure recorded, a visit left open past its day, or she was on check-out when the phone closed: check-out. Otherwise the map.
    const lateDay = v ? v.noCheckout : isLaterPacificDay(arrMs, Date.now());
    enterVisit(arrMs, dep != null || lateDay || draftRef.current?.atCheckout ? "checkout" : "visit");
  }

  // A saved, unfinished visit resumes by itself once the lists have loaded. "Saved" = on this phone, or started on the server this week
  // (another phone, a cleared browser): the Today list already says "Finish it", so the visit must not open as a new one with the plan.
  useEffect(() => {
    if (phase !== "start" || resumed.current) return undefined;
    if (restored?.wtId) { resumed.current = true; start(); return undefined; }
    if (isPractice || !facilityId) return undefined;
    let live = true;
    Promise.resolve().then(() => overseerToday(facilityId)).then((r) => {
      if (!live || resumed.current || !r?.ok) return;
      const h = (r.homes || []).find((x) => x?.facility_id === facilityId);
      if (h?.walkthrough?.status !== "draft") return;
      resumed.current = true; setServerDraft(true); setHasSaved(true); start();
    }).catch(() => {});
    return () => { live = false; };
  }, [phase]);

  // Signal back: send whatever is still waiting.
  useEffect(() => {
    const onOnline = () => { if (wtIdRef.current) flush(wtIdRef.current); };
    window.addEventListener("online", onOnline);
    return () => window.removeEventListener("online", onOnline);
  }, [flush]);

  // ---- the arrival and departure stamps (StampPanel owns the photo, the skip and the location) -----------------------------------------------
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
      // Provisional: the stamp has just been answered, so the server's arrival time is about "now". visit_get's server_now then corrects it.
      offsetRef.current = clockOffsetMs({ serverMs: ms, sentMs: t, receivedMs: t });
      enterVisit(ms);
      loadVisit(wtIdRef.current || wt?.id).then((v) => {
        // Switched off between the tap on Start and the photo: this visit is untimed, so the plain checklist takes it from here.
        if (!isPractice && (lastLoad.current === "no_visit" || (v && !v.enforce))) setPhase("handoff");
      });
    }
    if (kind === "departure") {
      setDepartureMs((cur) => cur ?? toMs(side.at));
      if (wt?.id) loadVisit(wt.id); // the closed visit's fixed time replaces the running one
    }
  }

  // ---- to check-out ------------------------------------------------------------------------------------------------------------------------
  /** Finish on the section map: settle names, go to the first thing that would stop Submit, else on to check-out. */
  function finishItems() {
    if (busy || interrupted) return;
    commitPendingNames();
    if (blocker) { jumpToBlocker(blocker); return; }
    setCurrent(null); setError("");
    setPhase("checkout"); persist({ atCheckout: true });
  }

  // On the check-out screen the visit is read again (the server's live "over", server_now, an open pause), then every 30 seconds until departure.
  useEffect(() => {
    if (isPractice || phase !== "checkout" || departureMs != null || !wt?.id) return undefined;
    loadVisit(wt.id);
    const t = setInterval(() => loadVisit(wt.id), 30000);
    return () => clearInterval(t);
  }, [phase, departureMs, wt?.id, isPractice]);
  // A visit_get that never answers (bad signal) must not trap her: after a while Record departure is released and the database's refusal covers the rest.
  useEffect(() => {
    if (phase !== "checkout" || departureMs != null || isPractice || visitChecked) return undefined;
    const t = setTimeout(() => setVisitChecked(true), VISIT_CHECK_TIMEOUT_MS);
    return () => clearTimeout(t);
  }, [phase, departureMs, isPractice, visitChecked]);

  // ---- check-out ------------------------------------------------------------------------------------------------------------------------------
  // Real visit: the server's answer. Practice has no stored visit, so it alone works "over" out here (still only when the guide switch is on).
  const needReason = departureMs == null && !interrupted
    && (reasonForced || (isPractice ? !!visit?.enforce && reasonRequired(active, allowed, grace) : reasonNeeded(visit)));
  const needReasonRef = useRef(needReason);
  needReasonRef.current = needReason;
  // One plain line for why Record departure is blocked by the screen (before the photo is even looked at); "" = not blocked.
  const departureBlockReason = departureMs != null ? ""
    : noAnswers ? NO_ANSWERS_MESSAGE
    : (needReason && !reasonComplete(overReason)) ? "Choose a reason and explain it before you record your departure."
    : (!isPractice && !visitChecked) ? "Checking your visit time..."
    : "";
  const finishReason = finishDisabledReason({ busy, departureRecorded: departureMs != null, noAnswers, blocker, gateLocked: gate.locked });
  const lateNotice = !isPractice && !!visit?.noCheckout && departureMs == null;

  // Runs inside StampPanel just before the departure is stamped (a string stops the stamp and is shown): save the answers, read the visit again,
  // and when it is over its time store the reason BEFORE the stamp (the database refuses a check-out that is over with no reason).
  async function beforeDepart() {
    if (noAnswers) return NO_ANSWERS_MESSAGE;
    const saved = await raceTimeout(flush(wt.id), SAVE_BEFORE_STAMP_MS);
    if (saved.timedOut) { setSaveStuck(true); return SAVE_TIMEOUT_MESSAGE; }
    if (!saved.value) { setSaveStuck(true); return SAVE_FAILED_MESSAGE; }
    setSaveStuck(false); setSaveNote("");
    const v = await loadVisit(wt.id);
    if (v?.interruption) return "Your visit is paused or stopped. Resume it first.";
    const need = v ? (isPractice ? !!v.enforce && reasonRequired(active, v.allowed, v.grace) : reasonNeeded(v)) || reasonForced : needReasonRef.current;
    if (need) {
      if (!reasonComplete(overReason)) return "Choose a reason and explain it before you record your departure.";
      const s = await visitSetOverReason({ walkthroughId: wt.id, reasonCode: overReason.code, reasonText: trimReason(overReason.text) });
      // already_checked_out = an earlier tap stamped the departure but its reply never arrived: go on to the (idempotent) stamp.
      if (!s?.ok && !isAlreadyCheckedOut(s)) return s?.error || NOT_AVAILABLE;
    }
    return null;
  }
  // "Try again" after a save that did not finish: save the waiting answers again (the departure is NOT stamped here).
  async function retrySave() {
    if (!wt?.id || busy) return;
    setBusy(true); setError(""); setSaveNote("");
    try {
      const saved = await raceTimeout(flush(wt.id), SAVE_BEFORE_STAMP_MS);
      if (saved.timedOut) { setError(SAVE_TIMEOUT_MESSAGE); return; }
      if (!saved.value) { setError(SAVE_FAILED_MESSAGE); return; }
      setSaveStuck(false); setSaveNote(SAVE_RETRY_OK_MESSAGE);
    } finally { setBusy(false); }
  }
  async function onDepartError(message) {
    setError(message || "");
    if (isOverTimeRefusal(message) && wt?.id) {
      setReasonForced(true);
      const v = await loadVisit(wt.id);
      setOverReason((cur) => (cur.code ? cur : reasonFromVisit(v)));
    }
  }
  // When the server first says the visit is over, pick up a reason stored by an earlier attempt that did not finish.
  useEffect(() => {
    if (needReason && visit && !overReason.code) setOverReason(reasonFromVisit(visit));
  }, [needReason, visit]);

  // Finish visit: when something needs fixing she first goes through the Summary and the caregiver list (owner decision 2026-12-18),
  // then Finish sends who fixes what (walkthrough_set_fix_plan) and submits. The caregiver list is shown to print on the done screen.
  const needsWrap = wrap.wrapList.length > 0 && !wrapDone;
  const finishLabel = needsWrap ? "Next: Summary" : "Finish visit";
  async function finish() {
    if (submitting.current || gate.locked || blocker || departureMs == null || noAnswers) return;
    if (needsWrap) { commitPendingNames(); setError(""); setWrapStep("summary"); return; }
    submitting.current = true;
    setBusy(true); setError("");
    try {
      if (!(await flush(wt.id))) { setError("Your answers could not be saved yet. Check your signal and try again."); return; }
      const plan = await wrap.sendPlan(wt.id);
      if (!plan.ok) { setError(plan.error || NOT_AVAILABLE); return; }
      const r = await submitWalkthrough(wt.id);
      if (!r?.ok) { setError(r?.error || NOT_AVAILABLE); return; }
      if (draftIdRef.current) clearDraft(storage(), draftIdRef.current);
      setPrintData(wrap.printData());
      setResult(r); setPhase("done");
    } catch (e) {
      setError(e.message || NOT_AVAILABLE);
    } finally { submitting.current = false; setBusy(false); }
  }

  // ---- pause and stop -------------------------------------------------------------------------------------------------------------------------
  function openInterrupt() { setInterruptError(""); setShowInterrupt(true); }
  async function submitInterrupt({ kind, reason, evidence }) {
    if (interruptBusy) return;
    setInterruptBusy(true); setInterruptError("");
    try {
      if (isPractice) {
        // Simulated on the screen only: nothing is sent or stored.
        setSim((s) => ({ ...s, open: { kind, startedMs: serverNowMs(Date.now(), offsetRef.current) }, stopUsed: s.stopUsed || kind === "stop" }));
        setShowInterrupt(false);
        return;
      }
      // The database refuses to save answers while a pause or stop is open, so send the waiting ones first.
      if (!(await flush(wt.id))) { setInterruptError("Your answers could not be saved yet. Check your signal and try again."); return; }
      persist({ answers, overReason });
      const r = await visitInterrupt({
        walkthroughId: wt.id, kind, reasonCode: reason.code, reasonText: reason.text, photoPath: evidence.photoPath, skipReason: evidence.skipReason,
      });
      if (!r?.ok) { setInterruptError(r?.error || NOT_AVAILABLE); return; }
      await loadVisit(wt.id);
      setShowInterrupt(false);
    } finally { setInterruptBusy(false); }
  }
  async function resumeVisit({ photoPath, skipReason }) {
    if (interruptBusy) return;
    setInterruptBusy(true); setInterruptError("");
    try {
      if (isPractice) {
        const t = serverNowMs(Date.now(), offsetRef.current);
        setSim((s) => {
          if (!s.open) return s;
          const spent = Math.max(0, t - s.open.startedMs);
          return { ...s, open: null, pausedMs: s.pausedMs + (s.open.kind === "pause" ? spent : 0), stoppedMs: s.stoppedMs + (s.open.kind === "stop" ? spent : 0) };
        });
        return;
      }
      const r = await visitResume({ walkthroughId: wt.id, photoPath, skipReason });
      if (!r?.ok) { setInterruptError(r?.error || NOT_AVAILABLE); return; }
      await loadVisit(wt.id);
    } finally { setInterruptBusy(false); }
  }
  // Pause or stop is offered only on a timed, still-running visit; a stop is offered only once per walkthrough (the panel hides it when used).
  const canInterrupt = (isPractice || !!visit?.enforce) && !!wt && (phase === "visit" || phase === "checkout") && departureMs == null && !interrupted && !visit?.closed;
  const stopUsed = isPractice ? sim.stopUsed : !!visit?.stopUsed;
  const pauseLeftMs = isPractice ? Math.max(0, PAUSE_CAP_MS - sim.pausedMs) : (visit?.pauseLeftMs ?? PAUSE_CAP_MS);

  // ---- phone bar ------------------------------------------------------------------------------------------------------------------------------
  function saveDraftNow() {
    persist({ answers, overReason });
    if (wt?.id) flush(wt.id);
  }
  // The walkthrough map has its own bottom bar, and the Summary / caregiver list have theirs: the phone bar is for check-out only.
  const showBar = isMobile && !!wt && phase === "checkout" && !interrupted && !showInterrupt && !wrapStep;
  const barLabel = busy ? "Sending..." : finishLabel;
  const barDisabled = busy || departureMs == null || noAnswers || !!blocker || gate.locked;

  // ---- render ---------------------------------------------------------------------------------------------------------------------------------
  const banner = isPractice ? <PracticeBanner /> : null;
  const homeName = careHome?.name ? `${careHome.home_number ? `#${careHome.home_number} ` : ""}${careHome.name}` : isPractice ? "Practice Home" : "This home";
  // "Ask to buy" on a problem answer needs the home number; the Practice Home gets none, so the button never shows there.
  const purchaseHome = !isPractice && careHome?.home_number != null ? String(careHome.home_number) : null;

  if (phase === "handoff") {
    // The plain checklist reads the SAME draft (answers, photos, request key), so nothing she entered is lost.
    return <WalkthroughForm facilityId={facilityId} isPractice={isPractice} careHome={careHome} onDone={onDone} />;
  }
  if (phase === "loading" && !loadError) return <div className="p-4 text-sm text-muted-foreground flex items-center gap-2"><Loader2 className="h-4 w-4 animate-spin" /> Loading...</div>;
  if (loadError) return <div className="p-4 space-y-2">{banner}<p className="text-sm text-muted-foreground">{loadError}</p></div>;

  if (phase === "done") {
    return (
      <div className="space-y-3 p-4">
        {banner}
        <div className="flex items-center gap-2 text-green-700 font-semibold"><CheckCircle2 className="h-5 w-5" /> Visit finished</div>
        <p className="text-sm">Visit time: {formatClock(active)}{allowed != null ? ` of ${minutesLabel(allowed)} allowed` : ""}.</p>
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

  const clockFace = (phase === "visit" || phase === "checkout") && arrivalMs != null && (
    <div data-testid="visit-clock" data-state={vState} className={`rounded-lg border-2 p-3 flex items-center justify-between ${STATE_CLASS[vState]}`}>
      <div className="flex items-center gap-2"><Timer className="h-5 w-5" /><span className="text-2xl font-bold tabular-nums" data-testid="clock-face">{formatClock(active)}</span></div>
      <div className="text-right text-xs">
        {allowed != null ? <div data-testid="allowed">Allowed: {minutesLabel(allowed)}</div>
          : visitLoad === "no_visit" ? <div data-testid="no-visit-notice">{NO_VISIT_MESSAGE}</div>
          : visitLoad !== "failed" ? <div data-testid="allowed">Loading allowed time...</div>
          : <div data-testid="allowed">Allowed time not available. <button type="button" className={TRY_AGAIN_BTN} onClick={() => loadVisit(wt?.id)}>Try again</button></div>}
        {vState === "over" && <div className="font-semibold">Over your allowed time</div>}
        {vState === "overrun" && <div className="font-semibold">Over by more than {minutesLabel(grace)}. You will be asked for a reason at check-out.</div>}
        {interrupted && <div className="font-semibold" data-testid="clock-interrupted">{interruption.kind === "stop" ? "Clock stopped" : "Clock paused"}</div>}
        {departureMs != null && <div>Clock stopped at your departure photo</div>}
      </div>
    </div>
  );

  return (
    <PurchaseHomeContext.Provider value={purchaseHome}>
    <div className={`space-y-4 p-1${showBar ? ` ${OVERSEER_ACTION_BAR_PAGE_PADDING}` : ""}`}>
      {banner}
      <div className="text-sm text-muted-foreground">{homeName}{isPractice ? " (practice)" : ""}{wt?.arrival_at ? ` - arrived ${fmtTime(wt.arrival_at)}` : ""}</div>
      {clockFace}
      {lateNotice && (
        <p data-testid="late-checkout-notice" className="rounded-md border border-amber-400 bg-amber-50 p-3 text-sm text-amber-900">
          This visit was not checked out on the day it started. Check out now. The minutes for this visit will be marked not reliable, and you do not need to give a reason.
        </p>
      )}
      {error && <p role="alert" className="text-sm text-red-600">{error}</p>}
      {savedLocallyAt && phase !== "start" && <p data-testid="saved-on-phone" className="text-xs text-green-700">Saved on this phone {fmtClock(savedLocallyAt)}</p>}

      {phase === "start" && (
        <div className="space-y-3">
          {hasSaved
            ? <p className="text-sm">{busy ? "Opening your saved visit..." : serverDraft ? "You already started this week's walkthrough. Your answers are saved." : "You have a visit saved on this phone."}</p>
            : <p className="text-sm">One clock runs for the whole visit: from your arrival photo to your departure photo. Travel is not counted.</p>}
          {isPractice && <p className="text-xs text-amber-700">Practice stores nothing.</p>}
          <Button onClick={hasSaved ? start : () => setPlanOpen("start")} disabled={busy} className="h-12 px-5 text-base" data-testid="start-visit">
            {busy ? "Starting..." : hasSaved ? "Continue saved visit" : "Start visit"}
          </Button>
        </div>
      )}

      {phase === "arrival" && (
        <div className="space-y-3">
          <h3 className="font-semibold">Arrival photo</h3>
          <p className="text-sm">Take a photo at the front of the home when you arrive. Your clock starts when it is recorded.</p>
          {isPractice && allowed != null && <p className="text-sm font-medium" data-testid="practice-allowed">Your allowed time for this visit: {minutesLabel(allowed)}.</p>}
          <StampPanel kind="arrival" walkthroughId={wt?.id} isPractice={isPractice} guided value={stampValue}
            onChange={(next) => onStampChange("arrival", next)} onError={setError}
            initialPaths={draftRef.current?.arrivalPhoto} onPathsChange={(p) => persist({ arrivalPhoto: p })} />
        </div>
      )}

      {interrupted && (phase === "visit" || phase === "checkout") && (
        <InterruptedScreen kind={interruption.kind} walkthroughId={wt?.id} pauseLeftMs={pauseLeftMs} practice={isPractice}
          busy={interruptBusy} error={interruptError} onResume={resumeVisit} />
      )}

      {!interrupted && showInterrupt && (
        <StartInterruptionPanel walkthroughId={wt?.id} stopUsed={stopUsed} pauseLeftMs={pauseLeftMs} practice={isPractice}
          busy={interruptBusy} error={interruptError} onSubmit={submitInterrupt} onCancel={() => setShowInterrupt(false)} />
      )}

      {canInterrupt && !showInterrupt && (
        <Button type="button" variant="outline" className="min-h-11" data-testid="pause-or-stop" onClick={openInterrupt}>
          <PauseCircle className="h-4 w-4 mr-1" /> Pause or stop
        </Button>
      )}

      {(phase === "visit" || phase === "checkout") && !interrupted && !showInterrupt && (
        <button type="button" className="inline-flex items-center min-h-11 px-1 text-sm underline" data-testid="show-plan" onClick={() => setPlanOpen("visit")}>
          <ListChecks className="h-4 w-4 mr-1" /> Visit plan
        </button>
      )}

      {phase === "visit" && !interrupted && !showInterrupt && (
        <div className="space-y-3">
          {items && (
            <div className="rounded-2xl p-2 space-y-3" style={{ background: MAP_COLORS.page }} data-testid="walkthrough-items">
              <MapStyles />
              {(() => {
                const idx = current ? sections.findIndex((x) => x.section === current) : -1;
                if (idx < 0) {
                  return (
                    <SectionMap rows={rowsForMap} homeName={homeName} setupText={setupText} onOpen={setCurrent}
                      continueRow={continueTarget(rowsForMap)} onFinish={finishItems} finishDisabled={busy} mobile={isMobile}>
                      {!home.livingRoom2 && rawItems.some((i) => i.section === "living_room_2") && (
                        <Button type="button" variant="outline" className="w-full h-12 text-base rounded-2xl" onClick={() => home.setLivingRoom2(true)}>+ Add a second living room</Button>
                      )}
                      {rowNote && <p role="status" className="text-xs text-amber-700">{rowNote}</p>}
                      <p className="text-xs text-muted-foreground">{saveState}</p>
                      <BlockerList blockers={blockers} onJump={jumpToBlocker} />
                      <p className="text-xs text-muted-foreground">The walkthrough is sent at check-out, after the departure photo.</p>
                    </SectionMap>
                  );
                }
                const sec = sections[idx];
                const nx = rowsForMap[idx + 1] || null;
                return (
                  <>
                    <SectionView key={sec.section} section={sec} number={idx + 1} answers={answers} walkthroughId={wt?.id} api={mapApi}
                      formDates={formDates} next={nx}
                      onBack={() => { commitPendingNames(); setCurrent(null); }}
                      onNext={() => { commitPendingNames(); setCurrent(nx ? nx.section : null); }}
                      mobile={isMobile} />
                    {rowNote && <p role="status" className="text-xs text-amber-700">{rowNote}</p>}
                    <p className="text-xs text-muted-foreground">{saveState}</p>
                  </>
                );
              })()}
            </div>
          )}
        </div>
      )}

      {phase === "checkout" && !interrupted && !showInterrupt && wrapStep === "summary" && (
        <div className="rounded-2xl p-2" style={{ background: MAP_COLORS.page }}>
          <MapStyles />
          <WrapSummary resolved={wrap.resolved} counts={wrap.wrapTally} homeName={homeName} onPick={wrap.pickFix}
            onNext={() => setWrapStep("carelist")} onBack={() => setWrapStep(null)} mobile={isMobile} />
        </div>
      )}

      {phase === "checkout" && !interrupted && !showInterrupt && wrapStep === "carelist" && (
        <div className="rounded-2xl p-2" style={{ background: MAP_COLORS.page }}>
          <MapStyles />
          <CaregiverList candidates={wrap.caregiverCandidates} todayYmd={wrap.today} listDue={wrap.listDue} onListDue={wrap.changeListDue}
            onToggle={wrap.toggleCaregiver} onDue={wrap.dueFor} extras={wrap.extras} onExtras={wrap.changeExtras}
            otherCounts={{ self: wrap.wrapTally.self, leadership: wrap.wrapTally.leadership }}
            onNext={() => { setWrapDone(true); setWrapStep(null); }} onBack={() => setWrapStep("summary")} mobile={isMobile} />
        </div>
      )}

      {phase === "checkout" && !interrupted && !showInterrupt && !wrapStep && (
        <div className="space-y-3" data-testid="checkout">
          <h3 className="font-semibold">Check-out</h3>
          <ul className="text-sm space-y-1" data-testid="review-counts">
            <li>Met: {counts.met}</li><li>Needs attention: {counts.needs_attention}</li><li>Not met: {counts.not_met}</li>
            <li>N/A: {counts.na}</li><li>Not answered: {counts.unanswered}</li><li>Marked unsafe right now: {counts.urgent}</li>
          </ul>
          <Button type="button" variant="outline" className="min-h-11" data-testid="back-to-items" onClick={backToItems} disabled={busy}>
            {departureMs == null ? "Back to items" : "Add or change answers"}
          </Button>
          {departureMs != null && noAnswers && (
            <p data-testid="late-entry-note" className="text-sm">
              No answers were saved before check-out. You can answer the items now. Your arrival and departure times stay as recorded, and the answers are marked as entered after check-out.
            </p>
          )}
          <h4 className="text-sm font-medium">Departure photo</h4>
          {departureMs != null && (
            <p className="text-sm text-green-700">Departure recorded. Visit time: {formatClock(active)}{allowed != null ? ` of ${minutesLabel(allowed)} allowed` : ""}.</p>
          )}
          {departureMs == null && <p className="text-sm">Take a photo as you leave. Your clock stops when it is recorded.</p>}
          <StampPanel kind="departure" walkthroughId={wt?.id} isPractice={isPractice} guided value={stampValue}
            onChange={(next) => onStampChange("departure", next)} beforeStamp={beforeDepart} onError={onDepartError}
            blockRecord={departureBlockReason !== ""} blockReason={departureBlockReason}
            beforeRecord={departureMs == null && needReason ? <OverReasonPanel value={overReason} onChange={setOverReason} disabled={busy} /> : null}
            initialPaths={draftRef.current?.departurePhoto} onPathsChange={(p) => persist({ departurePhoto: p })} />
          {departureMs == null && !isPractice && !visitChecked && <p data-testid="visit-checking" className="text-xs text-muted-foreground">Checking your visit time...</p>}
          {saveStuck && (
            <div className="flex items-center gap-2" data-testid="save-stuck">
              <Button type="button" className="min-h-11" data-testid="save-try-again" onClick={retrySave} disabled={busy}>Try again</Button>
              <span className="text-xs text-muted-foreground">Your answers are kept on this phone.</span>
            </div>
          )}
          {saveNote && <p data-testid="save-note" role="status" className="text-sm text-green-700">{saveNote}</p>}
          <BlockerList blockers={blockers} onJump={jumpToBlocker} />
          <RoomsNotCheckedNote rooms={roomsUnchecked} />
          {gate.locked && <p data-testid="submit-locked" className="text-sm text-amber-700">{gate.message}</p>}
          {wrapDone && wrap.wrapList.length > 0 && (
            <div className="space-y-2">
              <p data-testid="review-wrap-line" className="text-sm">
                Caregiver list: {wrap.wrapTally.caregiver + wrap.extraLines().length} · You fix: {wrap.wrapTally.self} · Maintenance: {wrap.wrapTally.leadership}
              </p>
              <Button type="button" variant="outline" className="min-h-11" onClick={() => setWrapStep("carelist")} disabled={busy}>Back to caregiver list</Button>
            </div>
          )}
          <Button onClick={finish} disabled={busy || departureMs == null || noAnswers || !!blocker || gate.locked} className="max-md:hidden h-12 px-5 text-base" data-testid="finish-visit">
            {busy ? "Sending..." : finishLabel}
          </Button>
          {finishReason && <p data-testid="finish-disabled-reason" className="text-sm text-muted-foreground">{finishReason}</p>}
        </div>
      )}

      <VisitPlanDialog open={planOpen === "start" ? phase === "start" : planOpen === "visit" && !interrupted && !showInterrupt}
        onClose={() => setPlanOpen(false)} onStart={planOpen === "start" ? () => { setPlanOpen(false); start(); } : undefined}
        allowed={planAllowed} homeName={homeName} busy={busy} />

      {showBar && (
        <OverseerActionBar
          onSaveDraft={saveDraftNow}
          onSubmit={finish}
          saveDisabled={busy}
          submitDisabled={barDisabled}
          submitLabel={barLabel}
        />
      )}
    </div>
    </PurchaseHomeContext.Provider>
  );
}
