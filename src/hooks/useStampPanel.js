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
//
// PRACTICE (Troy, 2026-12-03): the phone is still asked for location, but no store call is made and nothing is saved. A skip stores nothing:
// the panel marks it locally and uses the PHONE's clock for `at` (display only). INFERRED consequence, reported in the PR: a Practice
// walkthrough whose arrival was skipped has no arrival_at on the server, and walkthrough_submit tests that arrival_at exists.
import { useCallback, useEffect, useRef, useState } from "react";
import { stampApi } from "@/lib/stampApi";
import {
  emptySide, emptyStamps, withSide, skipReasonOk, readLocation, locationLine, STAMP_PHOTO_NOTE, locationStatusText, fmtStampTime,
} from "@/lib/stampLogic";

const NOT_AVAILABLE = "Not available yet.";

export default function useStampPanel({
  kind, walkthroughId, isPractice = false, guided = false, value, onChange, beforeStamp, onError, geolocation,
}) {
  const [paths, setPathsState] = useState([]);
  const [skipping, setSkipping] = useState(false);
  const [reason, setReason] = useState("");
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
  const canRecord = !busy && !recorded && (skipMode ? reasonOk : paths.length > 0);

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
    if (next.length) setSkipping(false); // taking a photo cancels a skip
  }, []);
  const startSkip = useCallback(() => { if (guided && !paths.length) setSkipping(true); }, [guided, paths.length]);
  const cancelSkip = useCallback(() => { setSkipping(false); setReason(""); }, []);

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
        res = isPractice ? { ok: true, at: new Date().toISOString() } : await stampApi.skipStamp(kind, walkthroughId, reason.trim());
      } else {
        res = await stampApi.stampWithPhoto(kind, walkthroughId, paths[0]);
      }
      if (!res?.ok) { fail(res?.error || NOT_AVAILABLE); return; }
      commit({ at: res.at ?? null, photo: skipMode ? "skipped" : "saved", location: null });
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
    busy, error, canRecord, record,
    noteText: guided ? STAMP_PHOTO_NOTE : undefined,
    locationLine: guided ? locationLine({ isPractice, skipping: skipMode || side.photo === "skipped" }) : null,
    locationStatus: guided && !isPractice && recorded ? locationStatusText(side, { pending: locPending, storeFailed: locStoreFailed }) : null,
  };
}
