// Background reconciliation for the AI Developer queue. The webhook is the primary path (GitHub -> github-engineering-webhook); this is the safety net
// that makes the thread follow GitHub even if a delivery was dropped or arrived early, WITHOUT the administrator pressing Refresh.
// It only calls the existing read-only "refresh" action (same reducer, same authorisation, de-duplicated by GitHub comment id).

/** Link statuses in which GitHub may still send news the CRM has not seen. Waiting-on-the-administrator statuses are not polled. */
export const SYNC_STATUSES = ["sent", "accepted", "investigating", "in_progress", "pr_ready"];
export const SYNC_INTERVAL_MS = 60_000;
export const SYNC_MAX_THREADS = 5;

/** Overview rows worth reconciling now (newest first, capped so a long queue cannot flood GitHub). */
export function threadsToSync(rows) {
  const out = [];
  for (const r of Array.isArray(rows) ? rows : []) {
    if (r?.link && SYNC_STATUSES.includes(r.link.status) && r.link.issue_number) out.push(r.id);
    if (out.length >= SYNC_MAX_THREADS) break;
  }
  return out;
}

/** One pass: refresh each thread in turn (never in parallel), tolerate failures, report whether anything was attempted. */
export async function syncOnce(rows, refreshThread, { visible = () => true } = {}) {
  if (!visible()) return { attempted: 0, failed: 0 };
  let attempted = 0, failed = 0;
  for (const id of threadsToSync(rows)) {
    attempted++;
    try { await refreshThread(id); } catch { failed++; }
  }
  return { attempted, failed };
}
