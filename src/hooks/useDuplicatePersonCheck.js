// State for the duplicate person check shown by <DuplicatePersonStop>.
// Runs the shared search (debounced) once first name, last name and DOB are
// filled, and again on Save via checkNow(). A strong match blocks Save until
// the user confirms "This is a different person" and gives a reason; the
// reason then rides on the insert as duplicate_override_reason, and the
// database trigger records the matches, who/when and the Administrative note.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  DUPLICATE_DEBOUNCE_MS, findPossibleDuplicates, isCheckReady, splitMatches,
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
  const [confirmedDifferent, setConfirmedDifferent] = useState(false);
  const [reason, setReason] = useState("");
  // Kept apart from the check state: it must outlive the form closing.
  const [reactivateId, setReactivateId] = useState(null);
  const seq = useRef(0);
  const strongKeyRef = useRef("");
  const overrideRef = useRef({ confirmed: false, reason: "" });
  overrideRef.current = { confirmed: confirmedDifferent, reason };

  const apply = useCallback((next) => {
    const nextKey = keyOf(next.strong);
    // A different set of strong matches needs a fresh confirmation.
    if (nextKey !== strongKeyRef.current) {
      strongKeyRef.current = nextKey;
      setConfirmedDifferent(false);
      overrideRef.current = { ...overrideRef.current, confirmed: false };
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
    setConfirmedDifferent(false);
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

  const isBlocked = (strong, { confirmed, reason: r }) => strong.length > 0 && !(confirmed && r.trim());

  /** Re-run now (Save). Resolves { blocked } — true means do not save. */
  const checkNow = useCallback(async () => {
    if (!String(firstName || "").trim() || !String(lastName || "").trim()) return { blocked: false };
    const res = (await run()) || EMPTY;
    return { blocked: isBlocked(res.strong, overrideRef.current) };
  }, [firstName, lastName, run]);

  /** Extra insert fields: the reason, only when a strong match was overridden. */
  const overrideFields = useCallback(() => {
    const { confirmed, reason: r } = overrideRef.current;
    return matches.strong.length > 0 && confirmed && r.trim()
      ? { duplicate_override_reason: r.trim() }
      : {};
  }, [matches]);

  const requestReactivate = useCallback((residentId) => {
    setReactivateId(residentId);
    onCloseForm?.();
  }, [onCloseForm]);

  return useMemo(() => ({
    strong: matches.strong,
    weak: matches.weak,
    loading,
    saveBlocked: isBlocked(matches.strong, { confirmed: confirmedDifferent, reason }),
    confirmedDifferent, setConfirmedDifferent,
    reason, setReason,
    checkNow, overrideFields, reset,
    reactivateId, requestReactivate, clearReactivate: () => setReactivateId(null),
  }), [matches, loading, confirmedDifferent, reason, checkNow, overrideFields, reset, reactivateId, requestReactivate]);
}
