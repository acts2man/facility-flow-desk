// Which threads count as "Sent" in the Communications inbox.
//
// A thread is Sent when it holds at least one communication_message with
// direction = 'outbound' (a message we sent from any mailbox).
//
// The inbox loads only the newest 500 threads (supervisor) or 300 per inbox
// (everyone else). Filtering only those hid older sent threads: Billing had 12
// sent threads ranked #60..#2251 overall, and a supervisor saw 1, a Billing
// login 4. So while Sent is open the page asks the database for EVERY sent
// thread in the viewer's scopes via public.communication_sent_threads()
// (migration 20261101151550). Access never widens:
//   - buildSentScopes() mirrors the page's existing thread queries one for
//     one (same filters, only the outbound condition added, no row cap);
//   - the function is SECURITY INVOKER;
//   - the page still runs every row through filterThreadsByAccess() and the
//     current view / folder / trash filters.
// Thread rows only; message bodies are never read.
//
// Until that migration is live the RPC does not exist; fetchSentThreads()
// then falls back to the old behaviour (outbound thread_ids among the threads
// already loaded), so the frontend can ship before the migration.
//
// Automatic system emails are left out of Sent (owner decision 2026-11-01).
// They are recognised by communication_thread.inbox_type, which only system
// code writes (task: send-alert-task-emails, task-reminder-sweep,
// taskAlertEmails.js; unavailability: unavailabilityNotify.js; timecard:
// timecardReject.js; attendance: attendanceAlertEmails.js). No compose path
// creates these values. They still show under All for the viewers who could
// see them before. filterSentThreads() is the one place this applies, so it
// covers both the RPC rows and the pre-migration fallback. Workforce (LLC
// timesheet) threads deliberately stay in Sent: people also write real emails
// from LLC inboxes and those threads carry the same inbox_type/department_key,
// so there is no reliable marker there.

import { base44 } from "@/api/base44Client";
import { supabase } from "@/lib/supabaseClient";
import { paginate } from "@/lib/paginatedFetch";

const CHUNK = 100;
const PAGE = 1000;
export const SENT_THREADS_RPC = "communication_sent_threads";
const WORKFORCE = "workforce";

export const SYSTEM_INBOX_TYPES = Object.freeze(["task", "unavailability", "timecard", "attendance"]);

/** Pure: true for an automatic system-email thread (never shown in Sent). */
export function isSystemThread(thread) {
  return SYSTEM_INBOX_TYPES.includes(thread?.inbox_type);
}

/** Pure: keep non-system threads whose id is in sentIds. */
export function filterSentThreads(threads, sentIds) {
  if (!sentIds) return [];
  return (threads || []).filter(t => !isSystemThread(t) && sentIds.has(String(t.id)));
}

/**
 * Pure: the RPC calls for this viewer. Each entry matches one of the thread
 * queries in src/pages/Communications.jsx:
 *   supervisor → filter({})                                  → {}
 *   personal   → { inbox_type: "personal", assigned_to: id||email }
 *   team       → one filter per department (merged)          → one call, all depts
 *   workforce  → { inbox_type: "team", department_key: "workforce" } (same enable rule)
 *   internal   → { source_channel: "internal" } (participant filter applied after)
 */
export function buildSentScopes({ isSupervisor, user, userDepartments = [], includeWorkforce = false }) {
  if (!user) return [];
  if (isSupervisor) return [{ key: "all", params: {} }];
  const scopes = [];
  const me = user.id || user.email;
  if (me) scopes.push({ key: "personal", params: { p_inbox_type: "personal", p_assigned_to: [me] } });
  if (userDepartments.length > 0) {
    scopes.push({ key: "team", params: { p_inbox_type: "team", p_department_keys: [...userDepartments] } });
  }
  if (includeWorkforce) {
    scopes.push({ key: "workforce", params: { p_inbox_type: "team", p_department_keys: [WORKFORCE] } });
  }
  scopes.push({ key: "internal", params: { p_source_channel: "internal" } });
  return scopes;
}

function isMissingFunction(error) {
  if (!error) return false;
  return error.code === "PGRST202" || error.code === "42883" || error.status === 404;
}

async function fetchScope(params) {
  const rows = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await supabase.rpc(SENT_THREADS_RPC, params).range(from, from + PAGE - 1);
    if (error) throw error;
    const batch = data || [];
    rows.push(...batch);
    if (batch.length < PAGE) return rows;
  }
}

/**
 * @param {Array<{key,params}>} scopes   from buildSentScopes()
 * @param {() => string[]} getLoadedIds  ids already loaded (fallback only)
 * @returns {Promise<{ byScope: Record<string, object[]>, ids: Set<string>, fallback: boolean }>}
 */
export async function fetchSentThreads(scopes, getLoadedIds = () => []) {
  try {
    const results = await Promise.all(scopes.map(s => fetchScope(s.params)));
    const byScope = {};
    const ids = new Set();
    scopes.forEach((s, i) => {
      byScope[s.key] = results[i];
      for (const t of results[i]) if (t?.id) ids.add(String(t.id));
    });
    return { byScope, ids, fallback: false };
  } catch (error) {
    if (!isMissingFunction(error)) throw error;
    const ids = await fetchSentThreadIds(getLoadedIds());
    return { byScope: {}, ids, fallback: true };
  }
}

/**
 * Fallback (pre-migration): outbound thread_ids among `threadIds`. Only
 * thread_id is read, in chunks of ids, paginated past the 1,000-row cap.
 * @param {string[]} threadIds
 * @returns {Promise<Set<string>>}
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

/** Pure: union of thread lists by id; the first list's row wins. */
export function mergeThreadsById(...lists) {
  const seen = new Set();
  const out = [];
  for (const list of lists) {
    for (const t of list || []) {
      const id = String(t?.id);
      if (!t?.id || seen.has(id)) continue;
      seen.add(id);
      out.push(t);
    }
  }
  return out;
}
