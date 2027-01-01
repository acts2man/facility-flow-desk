/**
 * Helpers for computing display labels on internal-chat threads.
 *
 * Internal DMs store participant info as JSON in `thread.notes`:
 *   { participant_ids: [...], participant_names: [...], is_group: bool }
 *
 * `thread.subject` is set at creation time to the OTHER participant's name
 * from the creator's perspective — which means it shows the viewer's own
 * name to the recipient. Always derive the counterpart name from notes,
 * keyed by participant_ids (not name string match), so users with similar
 * or duplicate names resolve correctly.
 */

function parseNotes(thread) {
  try {
    return JSON.parse(thread?.notes || "{}");
  } catch {
    return {};
  }
}

/**
 * Returns the display name for the "other side" of an internal thread.
 * For DMs: the single other participant.
 * For groups: a comma-separated list of all participants except the viewer,
 * or the explicit group name if one was set.
 */
export function getInternalCounterpartName(thread, viewer) {
  if (!thread) return "Direct Message";
  const parsed = parseNotes(thread);
  const ids = parsed.participant_ids || [];
  const names = parsed.participant_names || [];
  const myId = viewer?.id;
  const myEmail = (viewer?.email || "").toLowerCase();

  // Group chat: prefer explicit subject if it's not just a roster, else build a list.
  if (parsed.is_group) {
    if (thread.subject && thread.subject.trim() && !thread.subject.includes(",")) {
      return thread.subject;
    }
    const others = ids
      .map((id, i) => ({ id, name: names[i] }))
      .filter(p => p.id !== myId && (p.id || "").toLowerCase() !== myEmail)
      .map(p => p.name)
      .filter(Boolean);
    if (others.length) return others.join(", ");
    return thread.subject || "Group Chat";
  }

  // 1:1 DM: find the participant_id that isn't us, then look up its name.
  const otherIdx = ids.findIndex(id =>
    id !== myId && (id || "").toLowerCase() !== myEmail
  );
  if (otherIdx >= 0 && names[otherIdx]) return names[otherIdx];

  // Fallback: any name in the list that isn't ours.
  const myName = `${viewer?.first_name || ""} ${viewer?.last_name || ""}`.trim();
  const byName = names.find(n => n && n !== myName);
  if (byName) return byName;

  return names[0] || thread.subject || "Direct Message";
}

/**
 * Resolves a sender name for an individual message.
 * Prefers `msg.from_name` (set at write time). Falls back to a thread
 * participant lookup keyed by `from_email`. Last resort: "Unknown" (never
 * the email address; owner rule 2027-01-01).
 *
 * Critically: if `msg.from_name` is missing/empty, we MUST NOT fall back
 * to `thread.subject` or any thread-level recipient field — that would
 * display the viewer's own name as the sender (the bug we're fixing).
 */
export function getMessageSenderName(msg, thread, viewer) {
  if (msg?.from_name && msg.from_name.trim()) return msg.from_name.trim();

  const senderEmail = (msg?.from_email || "").toLowerCase();
  if (!senderEmail) return "Unknown";

  // If the sender is the viewer, use viewer's display name.
  if (senderEmail === (viewer?.email || "").toLowerCase()) {
    const my = `${viewer?.first_name || ""} ${viewer?.last_name || ""}`.trim();
    if (my) return my;
  }

  // Try participant_ids/participant_names mapping.
  const parsed = parseNotes(thread);
  const ids = parsed.participant_ids || [];
  const names = parsed.participant_names || [];
  const idx = ids.findIndex(id => (id || "").toLowerCase() === senderEmail);
  if (idx >= 0 && names[idx]) return names[idx];

  return "Unknown";
}
