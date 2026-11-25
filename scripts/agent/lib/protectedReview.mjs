/** Verify a manual maintenance approval using GitHub's current review records. */
export function protectedReviewApproved({ pull, reviews, base, head, reviewerIds, agentIds }) {
  if (pull?.state !== "open" || pull.draft !== false || pull.head?.sha !== head) return false;
  if (pull.base?.ref !== "main" || pull.base.sha !== base || !Number.isSafeInteger(pull.base.repo?.id)) return false;
  if (pull.head.repo?.id !== pull.base.repo.id) return false;
  if (typeof pull.head.ref !== "string" || pull.head.ref.startsWith("claude/")) return false;
  if (/care-hub-ref\s*:/i.test(pull.body ?? "")) return false;
  if (!Number.isSafeInteger(pull.user?.id) || !Array.isArray(reviews)) return false;
  if (![base, head].every((sha) => typeof sha === "string" && /^[a-f0-9]{40}$/.test(sha))) return false;
  if (!reviewerIds.length || !agentIds.length) return false;

  // GitHub returns reviews in chronological order. A comment does not retract
  // a decision. A new decision or dismissal supersedes the earlier one.
  const decisions = new Map();
  for (const review of reviews) {
    const reviewer = review.user?.id;
    if (review.user?.type !== "User" || !reviewerIds.includes(reviewer)) continue;
    if (reviewer === pull.user.id || agentIds.includes(reviewer)) continue;
    if (["APPROVED", "CHANGES_REQUESTED", "DISMISSED"].includes(review.state)) decisions.set(reviewer, review);
  }
  if ([...decisions.values()].some(({ state }) => state === "CHANGES_REQUESTED")) return false;
  return [...decisions.values()].some(({ state, commit_id, body }) =>
    state === "APPROVED" && commit_id === head
    && String(body ?? "").split(/\r?\n/).includes(`care-hub-reviewed-base: ${base}`));
}

export function parseGitHubUserIds(value) {
  if (typeof value !== "string" || !/^\d+(?:,\d+)*$/.test(value)) return [];
  const ids = value.split(",").map(Number);
  return ids.every((id) => Number.isSafeInteger(id) && id > 0) ? ids : [];
}
