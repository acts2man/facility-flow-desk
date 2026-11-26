// Draft preparation only. The default protected-code and release checks do
// not consult this allowlist. Scope names are maintained in the trusted repo.
const DISCHARGE_BANNER = "src/components/residents/DischargedResidentBanner.jsx";
const DISCHARGE_BANNER_TEST = "src/components/residents/__tests__/DischargedResidentBanner.test.jsx";
const DISCHARGE_MIGRATION = /^supabase\/migrations\/\d{14}_[a-z0-9_]*discharge_comment[a-z0-9_]*\.sql$/;
const DISCHARGE_TEST = /^supabase\/tests\/discharge_comment\/[a-z0-9_]+\.sql$/;

export function reviewedDraftScope(branch) {
  return /^claude\/reviewed-draft\/discharge-comment\/[a-zA-Z0-9_-]+$/.test(branch ?? "")
    ? "discharge-comment"
    : null;
}

export function reviewedDraftPath(scope, path) {
  return scope === "discharge-comment" && (
    path === DISCHARGE_BANNER || path === DISCHARGE_BANNER_TEST || DISCHARGE_MIGRATION.test(path) || DISCHARGE_TEST.test(path)
  );
}

export function reviewedDraftFindings(scope, files) {
  const findings = [];
  let migrations = 0;
  for (const file of files) {
    const path = file.filename;
    if (!reviewedDraftPath(scope, path)) {
      findings.push({ path, rule: "draft-scope", why: "outside the reviewed draft's file scope" });
    } else if (DISCHARGE_MIGRATION.test(path)) {
      migrations++;
      if (file.status !== "added") {
        findings.push({ path, rule: "migration-history", why: "a draft may add a migration, but cannot change migration history" });
      }
      if (migrations > 1) {
        findings.push({ path, rule: "draft-scope", why: "a discharge-comment draft may add at most one migration" });
      }
    }
  }
  return findings;
}
