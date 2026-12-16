// Arrival and departure stamp rules (SLICE2 contract v1.5, addendum V1). Pure: no React, no network, no browser globals at import.
// Owner: Stamp chat. Troy's decisions of 2026-12-03 are quoted where a rule comes from one.

/**
 * Troy, 2026-12-03: "A skip reason needs at least 10 characters after trimming spaces. Use one constant."
 * Visit-DB (REPORTED, its changes list item 10): at least 10 after trimming whitespace, at most 500. String.trim() also removes U+00A0, which
 * the database counts as blank.
 */
export const MIN_SKIP_REASON_CHARS = 10;
export const MAX_SKIP_REASON_CHARS = 500;
export const skipReasonOk = (text) => {
  const n = String(text ?? "").trim().length;
  return n >= MIN_SKIP_REASON_CHARS && n <= MAX_SKIP_REASON_CHARS;
};

/** The note under the photo button in the guided visit, for BOTH the arrival and the departure photo (Troy, 2026-12-03). */
export const STAMP_PHOTO_NOTE = "Front door or outside only. No residents or staff in the photo.";

export const LOCATION_LINE_WITH_PHOTO = "Your location is saved with this photo.";
export const LOCATION_LINE_PHOTO_SKIPPED = "Your location is saved.";
export const LOCATION_LINE_PRACTICE = "Practice: your photo and location are not saved.";

/** @returns {string} the one line shown under the photo button. */
export function locationLine({ isPractice = false, skipping = false } = {}) {
  if (isPractice) return LOCATION_LINE_PRACTICE;
  return skipping ? LOCATION_LINE_PHOTO_SKIPPED : LOCATION_LINE_WITH_PHOTO;
}

export const KINDS = ["arrival", "departure"];
export const KIND_TEXT = {
  arrival: {
    heading: "Arrival photo", intro: "Take a photo at the front of the home when you arrive.", photoLabel: "Take arrival photo",
    record: "Record arrival", recordSkipped: "Record arrival without photo", recorded: "Arrival recorded",
  },
  departure: {
    heading: "Departure photo", intro: "Take a photo as you leave.", photoLabel: "Take departure photo",
    record: "Record departure", recordSkipped: "Record departure without photo", recorded: "Departure recorded",
  },
};

export const SKIP_LABEL = "Skip the photo";
export const SKIP_REASON_QUESTION = "Why are you skipping this photo?";
export const SKIP_FLAGGED_NOTE = "A skipped photo is flagged.";
export const TAKE_PHOTO_INSTEAD = "Take a photo instead";
export const PHOTO_SKIPPED_TEXT = "Photo skipped.";

/** The payload shape (Troy, 2026-12-03): { arrival: { at, photo: 'saved'|'skipped'|null, location: 'saved'|'location_off'|null }, departure: same }. */
export const emptySide = () => ({ at: null, photo: null, location: null });
export const emptyStamps = () => ({ arrival: emptySide(), departure: emptySide() });

/** A copy of `value` with `patch` merged into one side. Never mutates. A missing or partial value is filled in first. */
export function withSide(value, kind, patch) {
  const base = { ...emptyStamps(), ...(value || {}) };
  return { ...base, [kind]: { ...emptySide(), ...(base[kind] || {}), ...patch } };
}

export function fmtStampTime(iso) {
  if (!iso) return "";
  try { return new Date(iso).toLocaleString("en-US", { timeZone: "America/Los_Angeles", dateStyle: "medium", timeStyle: "short" }); } catch { return ""; }
}

/** What the screen says about the location once the photo (or skip) is recorded. null = say nothing. */
export function locationStatusText(side, { pending = false, storeFailed = false } = {}) {
  if (side?.location === "saved") return "Location saved.";
  if (side?.location === "location_off") return "Location off.";
  if (storeFailed) return "Your location could not be saved.";
  if (pending) return "Checking location...";
  return null;
}

// ---- Typed skip reason that survives a closed tab (phone rules, 2026-12-03) ----------------------------------------------------------
// One localStorage entry per walkthrough id AND kind. Never used in Practice and never used when the panel is not guided (the hook passes a
// null key then). Every call is wrapped: a phone in private mode, a full store or a blocked store must never break the panel.
export const SKIP_REASON_STORAGE_PREFIX = "stamp-skip-reason:";

/** The storage key, or null when nothing may be stored (no walkthrough yet, Practice, or not guided). */
export function skipReasonStorageKey({ walkthroughId, kind, isPractice, guided }) {
  if (!guided || isPractice || !walkthroughId || (kind !== "arrival" && kind !== "departure")) return null;
  return `${SKIP_REASON_STORAGE_PREFIX}${walkthroughId}:${kind}`;
}
function store() {
  try { return typeof window !== "undefined" ? window.localStorage || null : null; } catch { return null; }
}
export function readStoredSkipReason(key) {
  if (!key) return "";
  try {
    const v = store()?.getItem(key);
    return typeof v === "string" ? v.slice(0, MAX_SKIP_REASON_CHARS) : "";
  } catch { return ""; }
}
/** A blank text removes the entry instead of saving blanks. */
export function writeStoredSkipReason(key, text) {
  if (!key) return;
  try {
    const t = String(text ?? "");
    if (!t.trim()) store()?.removeItem(key);
    else store()?.setItem(key, t.slice(0, MAX_SKIP_REASON_CHARS));
  } catch { /* storage unavailable: the typed text still works for this visit */ }
}
export function clearStoredSkipReason(key) {
  if (!key) return;
  try { store()?.removeItem(key); } catch { /* nothing to do */ }
}

export const LOCATION_TIMEOUT_MS = 8000;

/**
 * Asks the phone where it is. NEVER rejects and never waits longer than timeoutMs (a phone that never answers must not hold anything up).
 * @param {{getCurrentPosition?: Function}|null|undefined} geo   navigator.geolocation (injectable for tests)
 * @returns {Promise<{ok:true, coords:{lat:number,lng:number,accuracy_m:number|null}}|{ok:false}>}
 */
export function readLocation(geo, { timeoutMs = LOCATION_TIMEOUT_MS } = {}) {
  return new Promise((resolve) => {
    let settled = false;
    const done = (v) => { if (!settled) { settled = true; clearTimeout(timer); resolve(v); } };
    const timer = setTimeout(() => done({ ok: false }), timeoutMs + 500); // backstop: some phones never call either callback
    try {
      if (!geo || typeof geo.getCurrentPosition !== "function") { done({ ok: false }); return; }
      geo.getCurrentPosition(
        (pos) => {
          const c = pos?.coords;
          if (c && Number.isFinite(c.latitude) && Number.isFinite(c.longitude)) {
            done({ ok: true, coords: { lat: c.latitude, lng: c.longitude, accuracy_m: Number.isFinite(c.accuracy) ? c.accuracy : null } });
          } else done({ ok: false });
        },
        () => done({ ok: false }),
        { enableHighAccuracy: false, timeout: timeoutMs, maximumAge: 60000 },
      );
    } catch { done({ ok: false }); }
  });
}

/**
 * visit_get -> how each stamp was made (Visit-DB's block): { arrival: { photo, location }, departure: { photo, location } }, or null when there is
 * no visit row to read (Practice answers practice:true; a walkthrough stamped before the visit table existed answers no_visit).
 * A stamped side that was not skipped is 'saved': visit_get does not return the photo path, so that is INFERRED from "not skipped".
 */
export function stampSidesFromVisit(r) {
  const v = r && r.ok && !r.practice ? r.visit : null;
  if (!v) return null;
  const loc = (l) => (l?.result === "saved" ? "saved" : l?.result === "location_off" ? "location_off" : null);
  const photo = (at, skipped) => (at ? (skipped ? "skipped" : "saved") : null);
  return {
    arrival: { photo: photo(v.arrival_at, v.arrival_skipped), location: loc(v.arrival_location) },
    departure: { photo: photo(v.departure_at, v.departure_skipped), location: loc(v.departure_location) },
  };
}

/** Fills only the photo and location that are still null, so a late answer never overwrites something recorded in the meantime. */
export function fillStampSides(value, sides) {
  let next = { ...emptyStamps(), ...(value || {}) };
  for (const kind of KINDS) {
    const cur = { ...emptySide(), ...(next[kind] || {}) };
    const add = sides?.[kind] || {};
    next = { ...next, [kind]: { ...cur, photo: cur.photo ?? add.photo ?? null, location: cur.location ?? add.location ?? null } };
  }
  return next;
}
