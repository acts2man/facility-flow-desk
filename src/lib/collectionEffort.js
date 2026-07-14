// Shared success-check for the log_collection_effort RPC commit path.
//
// The Postgres function log_collection_effort takes `p_dry_run boolean DEFAULT
// true`. A dry-run VALIDATES but INSERTS NOTHING, returning
//   { ok:true, dry_run:true, would_log:{...} }
// with no effort_id. Commit call sites must therefore send dry_run:false — and
// then confirm the row was actually written before reporting success, so a stray
// dry-run (or an error payload) surfaces as a clear failure instead of a silent
// no-op ("Effort creation failed" with nothing logged).
//
// Accepts either the raw jsonb the RPC returns or the { data } envelope from
// base44.functions.invoke. Returns { effortId, effort } on a confirmed commit;
// throws with a surfaced message otherwise.
export function resolveLoggedEffort(resp) {
  const data = resp?.data ?? resp ?? {};

  // Surface an explicit server-side error message when present.
  if (data.error) throw new Error(data.error);

  // A dry-run reached the commit path — nothing was inserted. Fail loudly rather
  // than pretending the save worked.
  if (data.dry_run === true) {
    throw new Error(
      "Save ran as a dry-run preview — no collection effort was recorded. Please retry.",
    );
  }

  const effortId = data.effort_id ?? data.effort?.id ?? null;
  if (data.ok !== true || data.dry_run !== false || !effortId) {
    throw new Error("Effort creation failed");
  }

  return { effortId, effort: data.effort ?? { id: effortId } };
}
