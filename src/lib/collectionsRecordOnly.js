// "Bill for the record only" (2026-12-16 collections meeting).
// Billing continues; the case stays off the daily queue until its review date,
// then comes back for a quarterly review. The database decides
// (collections_case_stood_down / collection_case_record_only); these helpers
// only describe what it stored.

/** Where a case stands, from its own columns. */
export function recordOnlyState(collectionCase, today) {
  if (!collectionCase?.record_only_since) return { active: false };
  const review = collectionCase.record_only_review_on ? String(collectionCase.record_only_review_on).slice(0, 10) : null;
  return {
    active: true,
    since: String(collectionCase.record_only_since).slice(0, 10),
    reviewOn: review,
    reviewDue: !review || (today && review <= today),
    reason: collectionCase.record_only_reason || "",
  };
}

/** The default review date offered on screen: three months from today. */
export function defaultReviewDate(today) {
  const [y, m, d] = String(today).split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1 + 3, d));
  // Clamp to the last day of the month (Nov 30 + 3 months = Feb 28/29).
  if (dt.getUTCDate() !== d) dt.setUTCDate(0);
  return dt.toISOString().slice(0, 10); // a pure date, built in UTC on purpose
}
