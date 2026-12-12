import { useCallback, useEffect, useRef } from "react";
import { clearDraft, loadDraft, saveDraft } from "@/lib/formDraft";
import { useAuth } from "@/lib/AuthContext";

/**
 * Saves `value` to an on-phone draft shortly after it stops changing, while `enabled` (the dialog is open).
 * Returns { restore, clear }: restore() gives back the saved draft (or null); clear() deletes it (call on a
 * successful save and when the person chooses Discard).
 * Only a value that differs from `initial` is stored, so opening and closing an untouched dialog leaves nothing behind.
 */
export default function useFormDraft(key, value, { enabled = true, initial = null, delay = 400, isDirty } = {}) {
  const latest = useRef({ key, value });
  latest.current = { key, value };
  const dirtyFn = useRef(isDirty);
  dirtyFn.current = isDirty;

  useEffect(() => {
    if (!enabled || !key) return undefined;
    const dirty = dirtyFn.current ? dirtyFn.current(value, initial) : true;
    const t = setTimeout(() => {
      // Typed back to the starting text: nothing worth keeping, so an older draft must not come back.
      if (dirty) saveDraft(key, value);
      else clearDraft(key);
    }, delay);
    return () => clearTimeout(t);
  }, [enabled, key, JSON.stringify(value), delay]);

  const restore = useCallback(() => (key ? loadDraft(key) : null), [key]);
  const clear = useCallback(() => {
    if (latest.current.key) clearDraft(latest.current.key);
  }, []);
  return { restore, clear };
}

/** The signed-in login's id for a draft key. Returns "" (never throws) where there is no auth provider. */
export function useDraftUserId() {
  try {
    const a = useAuth();
    return a?.actualUser?.id || a?.user?.id || a?.actualUser?.email || a?.user?.email || "";
  } catch {
    return "";
  }
}
