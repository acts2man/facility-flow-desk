// State for the duplicate person check shown by <DuplicatePersonStop>.
// Runs the shared search (debounced) once first name, last name and DOB are
// filled, and again on Save via checkNow(). A strong match blocks Save until
// the user picks one of the two acknowledgements (a different person, or the
// same person returning to our care - see OVERRIDE_KINDS) and gives a reason;
// the composed reason then rides on the insert as duplicate_override_reason,
// and the database trigger records the matches, who/when and the
// Administrative note.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  DUPLICATE_DEBOUNCE_MS, OVERRIDE_DIFFERENT, composeOverrideReason,
  findPossibleDuplicates, isCheckReady, splitMatches,
} from "@/lib/duplicateCheck";

const EMPTY = { strong: [], weak: [] };
const keyOf = (list) => list.map((m) => `${m.kind}:${m.id}`).sort().join(",");

export function useDuplicatePersonCheck({
  firstName, lastName, dob,
  excludeKind = null, excludeId = null, ignoreLeadId = null,
  enabled = true, onCloseForm = null,
}) {
  const [matches, setMatches] = useState(EMPTY);
  const [loading, setLoading] = useState(false);
  const [overrideKind, setOverrideKind] = useState(null);
  const [reason, setReason] = useState("");
  // Kept apart from the check state: it must outlive the form closing.
  const [reactivateId, setReactivateId] = useState(null);
  const seq = useRef(0);
  const strongKeyRef = useRef("");
  const overrideRef = useRef({ kind: null, reason: "" });
  overrideRef.current = { kind: overrideKind, reason };

  const apply = useCallback((next) => {
    const nextKey = keyOf(next.strong);
    // A different set of strong matches needs a fresh confirmation.
    if (nextKey !== strongKeyRef.current) {
      strongKeyRef.current = nextKey;
      setOverrideKind(null);
      overrideRef.current = { ...overrideRef.current, kind: null };
    }
    setMatches(next);
    return next;
  }, []);

  const run = useCallback(async () => {
    const id = ++seq.current;
    setLoading(true);
    try {
      const rows = await findPossibleDuplicates({ firstName, lastName, dob, excludeKind, excludeId });
      if (id !== seq.current) return null; // a newer check is in flight
      return apply(splitMatches(rows, { ignoreLeadId }));
    } catch (err) {
      // Never block a save on a failed lookup: the database trigger still
      // enforces the rule (and the function may not be deployed yet).
      console.warn("[duplicateCheck] lookup failed:", err);
      if (id !== seq.current) return null;
      return apply(EMPTY);
    } finally {
      if (id === seq.current) setLoading(false);
    }
  }, [firstName, lastName, dob, excludeKind, excludeId, ignoreLeadId, apply]);

  const reset = useCallback(() => {
    seq.current++;
    strongKeyRef.current = "";
    setMatches(EMPTY);
    setLoading(false);
    setOverrideKind(null);
    setReason("");
  }, []);

  // Live check, debounced, once all three fields are filled.
  useEffect(() => {
    if (!enabled) { reset(); return undefined; }
    if (!isCheckReady(firstName, lastName, dob)) {
      seq.current++;
      apply(EMPTY);
      setLoading(false);
      return undefined;
    }
    const t = setTimeout(() => { run(); }, DUPLICATE_DEBOUNCE_MS);
    return () => clearTimeout(t);
  }, [enabled, firstName, lastName, dob, run, reset, apply]);

  const isBlocked = (strong, { kind, reason: r }) => strong.length > 0 && !composeOverrideReason(kind, r);

  /** Re-run now (Save). Resolves { blocked } — true means do not save. */
  const checkNow = useCallback(async () => {
    if (!String(firstName || "").trim() || !String(lastName || "").trim()) return { blocked: false };
    const res = (await run()) || EMPTY;
    return { blocked: isBlocked(res.strong, overrideRef.current) };
  }, [firstName, lastName, run]);

  /** Extra insert fields: the composed reason, only when a strong match was overridden. */
  const overrideFields = useCallback(() => {
    const { kind, reason: r } = overrideRef.current;
    const composed = composeOverrideReason(kind, r);
    return matches.strong.length > 0 && composed ? { duplicate_override_reason: composed } : {};
  }, [matches]);

  const requestReactivate = useCallback((residentId) => {
    setReactivateId(residentId);
    onCloseForm?.();
  }, [onCloseForm]);

  return useMemo(() => ({
    strong: matches.strong,
    weak: matches.weak,
    loading,
    saveBlocked: isBlocked(matches.strong, { kind: overrideKind, reason }),
    overrideKind, setOverrideKind,
    // Kept for callers written against the single-checkbox version: ticking it means "a different person".
    confirmedDifferent: overrideKind !== null,
    setConfirmedDifferent: (v) => setOverrideKind(v ? OVERRIDE_DIFFERENT : null),
    reason, setReason,
    checkNow, overrideFields, reset,
    reactivateId, requestReactivate, clearReactivate: () => setReactivateId(null),
  }), [matches, loading, overrideKind, reason, checkNow, overrideFields, reset, reactivateId, requestReactivate]);
}
