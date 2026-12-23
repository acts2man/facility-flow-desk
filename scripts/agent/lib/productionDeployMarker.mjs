// Shared by the Netlify build and the independent release gate.
export const PRODUCTION_COMMIT_PATH = "/release-commit.json";

export function netlifyProductionCommit(env) {
  const commit = env.COMMIT_REF;
  if (env.NETLIFY !== "true" || env.CONTEXT !== "production") return null;
  return /^[0-9a-f]{40}$/.test(commit ?? "") ? commit : null;
}

export function productionCommitPlugin(env) {
  const commit = netlifyProductionCommit(env);
  if (!commit) return null;
  return {
    name: "production-release-commit",
    apply: "build",
    generateBundle() {
      this.emitFile({
        type: "asset",
        fileName: PRODUCTION_COMMIT_PATH.slice(1),
        // node: the Node.js version this production build ran on (evidence for the yearly
        // end-of-life review; see docs/security/PLAID_ATTESTATION.md).
        source: JSON.stringify({ commit, node: process.version }),
      });
    },
  };
}

export async function productionServesCommit({ fetchImpl, siteUrl, commit }) {
  if (!fetchImpl || !siteUrl || !/^[0-9a-f]{40}$/.test(commit ?? "")) return false;
  const url = new URL(PRODUCTION_COMMIT_PATH, siteUrl);
  url.searchParams.set("expected", commit);
  try {
    const response = await fetchImpl(url.href, {
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.timeout(5000),
    });
    if (response.status !== 200 || !/^application\/json(?:\s*;|$)/i.test(response.headers.get("content-type") ?? "")) return false;
    const marker = await response.json();
    return marker?.commit === commit;
  } catch {
    return false;
  }
}
