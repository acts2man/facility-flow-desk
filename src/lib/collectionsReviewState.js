/**
 * Collections Review screen state kept for this browser tab (sessionStorage),
 * so Back from a resident page returns to the same filters and the same
 * resident card. A new tab starts fresh (MasterCare OFF).
 */
export const REVIEW_STATE_KEY = "collectionsReview.state.v1";
export const REVIEW_RETURN_KEY = "collectionsReview.returnTo";

export function readReviewState() {
  try { return JSON.parse(sessionStorage.getItem(REVIEW_STATE_KEY) || "{}") || {}; } catch { return {}; }
}

export function writeReviewState(patch) {
  try { sessionStorage.setItem(REVIEW_STATE_KEY, JSON.stringify({ ...readReviewState(), ...patch })); } catch { /* private mode */ }
}

export function rememberReviewResident(id) {
  try { if (id) sessionStorage.setItem(REVIEW_RETURN_KEY, id); } catch { /* ignore */ }
}

/** The resident to scroll back to, read once and forgotten. */
export function takeReviewResident() {
  try {
    const id = sessionStorage.getItem(REVIEW_RETURN_KEY);
    sessionStorage.removeItem(REVIEW_RETURN_KEY);
    return id;
  } catch { return null; }
}
