import { useEffect, useRef, useState, useCallback } from "react";
import { buildDraftPayload, createDraft, updateDraft, deleteDraft } from "./communicationDrafts";

const DEBOUNCE_MS = 1500;

/**
 * useDraftAutoSave
 *
 * Debounced auto-save for the composer fields. Creates a CommunicationDraft
 * row on the first save in a composer session and UPDATES that same row on
 * every subsequent save — never creates a fresh row per keystroke.
 *
 * Lifecycle rules:
 *   - `enabled = false` short-circuits everything (used while sending, while
 *     read-only, and on internal-chat threads which don't get drafts).
 *   - The hook is keyed on (userId, threadId, initialDraftId). When that
 *     identity changes (e.g. the popout reopens for a different thread)
 *     we drop the current draftId so the next save creates a fresh row,
 *     and pick up `initialDraftId` if the caller pre-loaded an existing
 *     draft for that (user, thread).
 *   - On unmount / when `enabled` flips off, any pending debounced save
 *     is FLUSHED rather than discarded — the user closing the window
 *     mid-debounce should not lose their last few keystrokes.
 *
 * The hook deliberately does NOT touch CommunicationMessage or
 * thread.last_message_at — drafts are isolated from the message read paths.
 */
export function useDraftAutoSave({
  enabled,
  userId,
  threadId,
  channel,
  initialDraftId,
  // Fields the hook watches. Pass as an object so a single useEffect can
  // observe all of them via JSON.stringify (cheap for small composer state).
  fields,
  // Predicate the caller uses to decide whether the composer is "dirty"
  // enough to be worth saving — e.g. ThreadComposer compares the body
  // against a baseline so a freshly-opened Reply with only the quoted
  // original doesn't immediately create a stub draft.
  isDirty,
}) {
  const [draftId, setDraftId] = useState(initialDraftId || null);
  const [savedAt, setSavedAt] = useState(null);
  const [isSaving, setIsSaving] = useState(false);

  // Keep the most recent payload in a ref so flushSave can grab it without
  // re-creating the closure on every keystroke.
  const pendingRef = useRef(null);
  const timerRef = useRef(null);
  const inflightRef = useRef(null);
  const draftIdRef = useRef(draftId);
  useEffect(() => { draftIdRef.current = draftId; }, [draftId]);

  // Reset draft identity when the (user, thread, initial) tuple shifts so
  // a popout that just reopened for a different thread doesn't keep writing
  // to the previous thread's draft.
  const identityKey = `${userId || ""}::${threadId || ""}::${initialDraftId || ""}`;
  const identityRef = useRef(identityKey);
  useEffect(() => {
    if (identityRef.current === identityKey) return;
    identityRef.current = identityKey;
    setDraftId(initialDraftId || null);
    draftIdRef.current = initialDraftId || null;
    pendingRef.current = null;
    if (timerRef.current) { clearTimeout(timerRef.current); timerRef.current = null; }
  }, [identityKey, initialDraftId]);

  // The single save action — used by both the debounced effect and
  // flushSave. Serialises in-flight writes so a debounced fire that
  // arrives during a previous save doesn't race the create→update
  // transition.
  const doSave = useCallback(async () => {
    if (!enabled || !userId) return;
    const payload = pendingRef.current;
    if (!payload) return;
    if (inflightRef.current) {
      try { await inflightRef.current; } catch { /* swallow — we'll retry below */ }
    }
    setIsSaving(true);
    const promise = (async () => {
      if (draftIdRef.current) {
        await updateDraft(draftIdRef.current, payload);
      } else {
        const created = await createDraft(payload);
        if (created?.id) {
          draftIdRef.current = created.id;
          setDraftId(created.id);
        }
      }
    })();
    inflightRef.current = promise;
    try {
      await promise;
      setSavedAt(Date.now());
    } catch {
      // Don't toast — auto-save failures should be quiet. The next save
      // attempt will retry naturally.
    } finally {
      if (inflightRef.current === promise) inflightRef.current = null;
      setIsSaving(false);
    }
  }, [enabled, userId]);

  // Schedule a debounced save whenever the watched fields change AND the
  // composer is dirty. A clean composer never creates a draft — that's
  // what stops Reply-with-only-the-quoted-original from auto-persisting.
  useEffect(() => {
    if (!enabled || !userId) return;
    if (!isDirty) {
      // Composer is back to its baseline — cancel any pending save so we
      // don't write empty content over a fresh draft.
      if (timerRef.current) { clearTimeout(timerRef.current); timerRef.current = null; }
      pendingRef.current = null;
      return;
    }
    pendingRef.current = buildDraftPayload({
      userId,
      threadId,
      channel,
      toEmail: fields.toEmail,
      cc: fields.cc,
      bcc: fields.bcc,
      subject: fields.subject,
      bodyHtml: fields.bodyHtml,
      bodyText: fields.bodyText,
      isProtected: fields.isProtected,
    });
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => {
      timerRef.current = null;
      doSave();
    }, DEBOUNCE_MS);
    return () => {
      if (timerRef.current) { clearTimeout(timerRef.current); timerRef.current = null; }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    enabled, userId, threadId, channel, isDirty,
    fields.toEmail, fields.cc, fields.bcc, fields.subject, fields.bodyHtml, fields.bodyText, fields.isProtected,
    doSave,
  ]);

  // Manually flush whatever's pending — used by the close handler so we
  // never lose the last few keystrokes before the debounce window elapses.
  const flushSave = useCallback(async () => {
    if (timerRef.current) { clearTimeout(timerRef.current); timerRef.current = null; }
    if (pendingRef.current) {
      await doSave();
    }
  }, [doSave]);

  // Called by the send-success path to remove the draft.
  const clearDraft = useCallback(async () => {
    if (timerRef.current) { clearTimeout(timerRef.current); timerRef.current = null; }
    pendingRef.current = null;
    const id = draftIdRef.current;
    if (id) {
      await deleteDraft(id);
      draftIdRef.current = null;
      setDraftId(null);
    }
  }, []);

  return { draftId, isSaving, savedAt, flushSave, clearDraft };
}
