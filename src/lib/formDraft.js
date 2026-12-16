// On-phone drafts for forms that live in a dialog. Typed text is saved as the person types (debounced by the hook)
// and comes back when the dialog is opened again. A draft is keyed by the signed-in login plus the record it belongs to,
// so one person's draft is never shown to another login on a shared tablet. Nothing here talks to the server.

export const DRAFT_PREFIX = "ffd:draft:";
export const DRAFT_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

export function draftKey(parts) {
  return DRAFT_PREFIX + parts.map((p) => String(p ?? "")).join(":");
}

function store() {
  try {
    return typeof window !== "undefined" ? window.localStorage : null;
  } catch {
    return null;
  }
}

/** Read a draft. Returns null when there is none, it is older than 7 days, or it cannot be read. */
export function loadDraft(key, now = Date.now()) {
  const s = store();
  if (!s) return null;
  try {
    const raw = s.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || !("value" in parsed)) return null;
    if (typeof parsed.savedAt !== "number" || now - parsed.savedAt > DRAFT_MAX_AGE_MS) {
      s.removeItem(key);
      return null;
    }
    return parsed.value;
  } catch {
    return null;
  }
}

export function saveDraft(key, value, now = Date.now()) {
  const s = store();
  if (!s) return false;
  try {
    s.setItem(key, JSON.stringify({ savedAt: now, value }));
    return true;
  } catch {
    return false;
  }
}

export function clearDraft(key) {
  const s = store();
  if (!s) return;
  try {
    s.removeItem(key);
  } catch {
    /* nothing to do */
  }
}

/** True when any field differs from its starting value (blank and missing count the same). */
export function isDirty(current, initial) {
  const keys = new Set([...Object.keys(current || {}), ...Object.keys(initial || {})]);
  for (const k of keys) {
    const a = current?.[k] ?? "";
    const b = initial?.[k] ?? "";
    if (a !== b) return true;
  }
  return false;
}
