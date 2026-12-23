// State and rules of one stamp (arrival OR departure) in the walkthrough. Owner: Stamp chat (SLICE2 contract v1.5, addendum V1).
// StampPanel.jsx only draws what this returns. Everything that talks to the server goes through src/lib/stampApi.js.
//
// PROPOSED interface (Troy, 2026-12-03; the PR description repeats it for the Visit-UI chat):
//   useStampPanel({ kind, walkthroughId, isPractice, guided, value, onChange, beforeStamp?, onError?, geolocation? })
//     kind            'arrival' | 'departure'
//     value           { arrival: { at, photo: 'saved'|'skipped'|null, location: 'saved'|'location_off'|null }, departure: same }
//                     (controlled; the parent owns it). `at` is the SERVER time, except in Practice where a skip has no server call (see below).
//     onChange(next)  the WHOLE value with only this kind's side changed. It can fire twice for one record: once when the stamp is accepted
//                     and again when the location answer arrives. A parent that must not let a late answer overwrite the other side takes only
//                     next[kind].
//     guided          false or absent = today's behaviour exactly: no skip, no location request, today's wording.
//     beforeStamp     optional async () => string|null. A string is an error that stops the stamp (the form uses it to save answers before
//                     the departure stamp, as it did before). ADDED by the Stamp chat: not in Troy's prop list.
//     onError         optional (message) => void. When given, errors go there and the panel draws none (the form keeps its single error line
//                     at the top, as before). ADDED by the Stamp chat.
//     initialPaths    optional string[]: the photo path(s) already uploaded but not yet recorded (read once, when the panel mounts).
//     blockRecord     optional boolean. true = Record is disabled (the form uses it on departure while the over-time reason is incomplete or
//                     the visit check has not answered). Added when #1421's over-time reason was merged in. Absent = no effect.
//     blockReason     optional string: the plain sentence shown under Record while blockRecord is true (guided only).
//     onPathsChange   optional (paths) => void, called whenever the photo list changes. Both were added when #1388 was rebased onto main, so the
//                     form can keep the photo in its per-person/home/week phone draft (main's overseerWalkthroughDrafts test pins that).
//                     A caller that passes neither gets exactly the old behaviour.
//
// TYPED SKIP REASON (phone rules, Troy 2026-12-03): while a guided, non-Practice panel has a skip reason typed, it is kept in localStorage under
// one key per walkthrough id and kind, restored (with the skip box open) when the page is opened again, and removed once the skip is saved,
// when "Take a photo instead" is pressed, when a photo is taken, or when the side is already stamped. Practice and unguided store nothing.
//
// PRACTICE (Troy, 2026-12-03, second answer): the normal stamp (with a photo) and the real skip functions are called. In Practice the skip
// functions stamp the walkthrough's own times, store no skip, reason or location, and answer practice true. Only the LOCATION call is skipped:
// the phone is still asked, nothing is saved.
import { useCallback, useEffect, useRef, useState } from "react";
import { stampApi } from "@/lib/stampApi";
import { recordDisabledReason } from "@/lib/checkoutReasons";
import {
  emptySide, emptyStamps, withSide, skipReasonOk, readLocation, locationLine, STAMP_PHOTO_NOTE, locationStatusText, fmtStampTime,
  skipReasonStorageKey, readStoredSkipReason, writeStoredSkipReason, clearStoredSkipReason,
} from "@/lib/stampLogic";

const NOT_AVAILABLE = "Not available yet.";

export default function useStampPanel({
  kind, walkthroughId, isPractice = false, guided = false, value, onChange, beforeStamp, onError, geolocation, initialPaths, onPathsChange, blockRecord = false, blockReason = "",
}) {
  const [paths, setPathsState] = useState(() => (Array.isArray(initialPaths) ? initialPaths : []));
  const onPathsChangeRef = useRef(onPathsChange);
  onPathsChangeRef.current = onPathsChange;
  const [skipping, setSkipping] = useState(false);
  const [reason, setReasonState] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [locPending, setLocPending] = useState(false);
  const [locStoreFailed, setLocStoreFailed] = useState(false);

  // `latest` is what this hook last committed or last saw from the parent, so the second commit (the location answer) builds on the first
  // even if React has not re-rendered in between.
  const latest = useRef(value ?? emptyStamps());
  const seen = useRef(value);
  if (value !== seen.current) { seen.current = value; latest.current = value ?? emptyStamps(); }
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const busyRef = useRef(false);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);

  const side = { ...emptySide(), ...((value && value[kind]) || {}) };
  const recorded = !!side.at;
  const skipMode = guided && skipping;
  const reasonOk = skipReasonOk(reason);
  const storageKey = skipReasonStorageKey({ walkthroughId, kind, isPractice, guided });

  const setReason = useCallback((text) => {
    setReasonState(text);
    writeStoredSkipReason(storageKey, text);
  }, [storageKey]);

  // Reopening the page: bring back what was typed, with the skip box open. A side that is already stamped has nothing to restore.
  useEffect(() => {
    if (!storageKey) return;
    if (recorded) { clearStoredSkipReason(storageKey); return; }
    const saved = readStoredSkipReason(storageKey);
    if (saved) { setReasonState((cur) => cur || saved); setSkipping(true); }
  }, [storageKey, recorded]);
  const canRecord = !busy && !recorded && !blockRecord && (skipMode ? reasonOk : paths.length > 0);

  // Guided only: one plain line saying why Record is grey (unguided keeps today's markup exactly).
  const disabledReason = guided
    ? recordDisabledReason({ kind, recorded, busy, skipMode, hasPhoto: paths.length > 0, skipReasonOk: reasonOk, blockRecord, blockReason })
    : "";

  const commit = useCallback((patch) => {
    const next = withSide(latest.current, kind, patch);
    latest.current = next;
    if (onChangeRef.current) onChangeRef.current(next);
  }, [kind]);

  const fail = useCallback((message) => {
    if (onError) onError(message); else if (mounted.current) setError(message);
  }, [onError]);

  const setPaths = useCallback((next) => {
    setPathsState(next);
    if (onPathsChangeRef.current) onPathsChangeRef.current(next);
    if (next.length) { setSkipping(false); clearStoredSkipReason(storageKey); } // taking a photo cancels a skip
  }, [storageKey]);
  const startSkip = useCallback(() => { if (guided && !paths.length) setSkipping(true); }, [guided, paths.length]);
  const cancelSkip = useCallback(() => { setSkipping(false); setReasonState(""); clearStoredSkipReason(storageKey); }, [storageKey]);

  async function settleLocation(asked) {
    const loc = await asked;
    if (isPractice) return; // Practice: the phone was asked, nothing is saved
    try {
      if (loc.ok) {
        const r = await stampApi.saveLocation(kind, walkthroughId, { status: "saved", ...loc.coords });
        if (r?.ok) commit({ location: "saved" }); else if (mounted.current) setLocStoreFailed(true);
      } else {
        try { await stampApi.saveLocation(kind, walkthroughId, { status: "location_off" }); } catch { /* the phone's answer is what the screen reports */ }
        commit({ location: "location_off" });
      }
    } catch {
      if (mounted.current) setLocStoreFailed(true);
    }
  }

  async function record() {
    if (busyRef.current || recorded) return;
    if (skipMode ? !reasonOk : !paths.length) return;
    busyRef.current = true;
    setBusy(true); setError(""); setLocStoreFailed(false);
    if (onError) onError("");
    try {
      if (beforeStamp) {
        const problem = await beforeStamp();
        if (problem) { fail(problem); return; }
      }
      // Ask the phone now (this is when its permission question appears). It is NEVER awaited before the stamp and never blocks.
      const asked = guided ? readLocation(geolocation !== undefined ? geolocation : (typeof navigator !== "undefined" ? navigator.geolocation : null)) : null;

      let res;
      if (skipMode) {
        res = await stampApi.skipStamp(kind, walkthroughId, reason.trim());
      } else {
        res = await stampApi.stampWithPhoto(kind, walkthroughId, paths[0]);
      }
      if (!res?.ok) { fail(res?.error || NOT_AVAILABLE); return; }
      commit({ at: res.at ?? null, photo: skipMode ? "skipped" : "saved", location: null });
      if (skipMode) clearStoredSkipReason(storageKey); // saved: the typed reason is no longer needed on this phone
      if (asked) {
        if (!isPractice && mounted.current) setLocPending(true);
        settleLocation(asked).finally(() => { if (mounted.current) setLocPending(false); });
      }
    } catch (e) {
      fail(e?.message || "Something went wrong. Please try again.");
    } finally {
      busyRef.current = false;
      if (mounted.current) setBusy(false);
    }
  }

  return {
    kind, guided, isPractice, side, recorded, recordedAt: fmtStampTime(side.at),
    paths, setPaths, skipping: skipMode, startSkip, cancelSkip, reason, setReason, reasonOk,
    busy, error, canRecord, record, disabledReason,
    noteText: guided ? STAMP_PHOTO_NOTE : undefined,
    locationLine: guided ? locationLine({ isPractice, skipping: skipMode || side.photo === "skipped" }) : null,
    locationStatus: guided && !isPractice && recorded ? locationStatusText(side, { pending: locPending, storeFailed: locStoreFailed }) : null,
  };
}
