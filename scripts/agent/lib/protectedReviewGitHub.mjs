import { parseGitHubUserIds, protectedReviewApproved } from "./protectedReview.mjs";

const REVIEWABLE = new Set(["hard-deny", "sensitive-dir", "name-deny", "protected-test"]);

export async function checkGitHubMaintenanceReview({ findings, base, head, env = process.env, request = fetch }) {
  if (env.GITHUB_EVENT_NAME !== "pull_request_target" || !findings.length) return false;
  if (!findings.every(({ rule }) => REVIEWABLE.has(rule))) return false;
  const reviewerIds = parseGitHubUserIds(env.CARE_HUB_PROTECTED_REVIEWER_IDS);
  const agentIds = parseGitHubUserIds(env.CARE_HUB_AGENT_USER_IDS);
  const repository = env.GITHUB_REPOSITORY;
  const number = env.CARE_HUB_PR_NUMBER;
  const token = env.CARE_HUB_REVIEW_TOKEN;
  if (!reviewerIds.length || !agentIds.length || !token) return false;
  if (!/^[\w.-]+\/[\w.-]+$/.test(repository ?? "") || !/^[1-9]\d*$/.test(number ?? "")) return false;

  const pullUrl = `https://api.github.com/repos/${repository}/pulls/${number}`;
  const get = async (url) => {
    const response = await request(url, {
      headers: { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json" },
      redirect: "error",
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) throw new Error("GitHub review data is unavailable");
    return response.json();
  };

  try {
    const reviews = [];
    for (let page = 1; page <= 10; page++) {
      const batch = await get(`${pullUrl}/reviews?per_page=100&page=${page}`);
      if (!Array.isArray(batch)) return false;
      reviews.push(...batch);
      if (batch.length < 100) {
        const pull = await get(pullUrl);
        return protectedReviewApproved({ pull, reviews, base, head, reviewerIds, agentIds });
      }
    }
  } catch {
    // A stale, unavailable or incomplete review list never authorizes a change.
  }
  return false;
}
