// Which threads count as "Sent" in the Communications inbox.
//
// A thread is Sent when it holds at least one communication_message with
// direction = 'outbound' (a message we sent from any mailbox). The list is
// always narrowed to the threads already visible in the current view, so this
// never widens inbox access (filterThreadsByAccess has already run upstream).
//
// Before 2026-10-31 the Sent tab kept only threads whose `assigned_to` was the
// viewer. Team/department threads have assigned_to = NULL by design, so every
// department thread we sent on (e.g. Billing → mimi@cyberfrost.com) was hidden.
//
// Only thread_id is read (no bodies), in chunks of thread ids, paginated past
// the 1,000-row PostgREST cap. Aggregates (count()) are off on this project.

import { base44 } from "@/api/base44Client";
import { paginate } from "@/lib/paginatedFetch";

const CHUNK = 100;

/** Pure: keep threads whose id is in sentIds. */
export function filterSentThreads(threads, sentIds) {
  if (!sentIds) return [];
  return (threads || []).filter(t => sentIds.has(String(t.id)));
}

/**
 * @param {string[]} threadIds  ids of the threads visible in the current view
 * @returns {Promise<Set<string>>} the subset that has an outbound message
 */
export async function fetchSentThreadIds(threadIds) {
  const entity = base44.entities?.CommunicationMessage;
  const ids = Array.from(new Set((threadIds || []).filter(Boolean).map(String)));
  const sent = new Set();
  if (!entity || ids.length === 0) return sent;
  const chunks = [];
  for (let i = 0; i < ids.length; i += CHUNK) chunks.push(ids.slice(i, i + CHUNK));
  const results = await Promise.all(chunks.map(chunk =>
    paginate(entity, "filterColumns", [
      "thread_id",
      { direction: "outbound", thread_id: { $in: chunk } },
      "",
    ])
  ));
  for (const { rows } of results) for (const r of rows) if (r?.thread_id) sent.add(String(r.thread_id));
  return sent;
}
