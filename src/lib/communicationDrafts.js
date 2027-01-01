/**
 * Thin helpers around the CommunicationDraft entity.
 *
 * The entity was added in Base44's metadata store directly — no schema
 * file in this repo. Field list (per the brief):
 *   user_id       (string, required) — who owns the draft (use actualUser.id)
 *   thread_id     (string, optional) — set for in-thread replies; empty for
 *                                       standalone Compose drafts
 *   to_email, cc, bcc, subject, body_html, body_text, channel
 *   updated_at    (string ISO) — set on every write so the list sorts cleanly
 *
 * Drafts are stored ONLY in this entity. They never become CommunicationMessage
 * rows and never bump thread.last_message_at, so they can't leak into thread
 * lists, message reading panes, or inbox sort order.
 */

import { base44 } from "@/api/base44Client";

/**
 * Find the open reply draft for (user, thread). One draft per pair —
 * collisions shouldn't happen if create-once-then-update discipline is
 * followed, but in case of a stale duplicate we return the most recently
 * updated one and let the caller proceed.
 */
export async function findThreadDraft(userId, threadId) {
  if (!userId || !threadId) return null;
  try {
    const rows = await base44.entities.CommunicationDraft.filter(
      { user_id: userId, thread_id: threadId },
      "-updated_at",
      5
    );
    return Array.isArray(rows) && rows.length > 0 ? rows[0] : null;
  } catch {
    return null;
  }
}

/**
 * List every draft owned by `userId`, newest first. The Drafts folder/list
 * pulls from here.
 */
export async function listUserDrafts(userId) {
  if (!userId) return [];
  try {
    const rows = await base44.entities.CommunicationDraft.filter(
      { user_id: userId },
      "-updated_at",
      200
    );
    return Array.isArray(rows) ? rows : [];
  } catch {
    return [];
  }
}

/**
 * Build the entity payload from composer fields. `updated_at` is stamped
 * here so callers don't need to remember to set it on every write.
 */
export function buildDraftPayload({
  userId, threadId, channel,
  toEmail, cc, bcc, subject, bodyHtml, bodyText, isProtected,
}) {
  return {
    user_id: userId,
    // Empty string serialises cleanly into Base44; leaving thread_id null
    // is the standalone-Compose convention.
    thread_id: threadId || "",
    channel: channel || "email",
    to_email: toEmail || "",
    cc: cc || "",
    bcc: bcc || "",
    subject: subject || "",
    body_html: bodyHtml || "",
    body_text: bodyText || "",
    // Left out while protected email is off (src/lib/secureEmail.js).
    ...(isProtected === undefined ? {} : { is_protected: !!isProtected }),
    updated_at: new Date().toISOString(),
  };
}

export async function createDraft(payload) {
  return await base44.entities.CommunicationDraft.create(payload);
}

export async function updateDraft(id, payload) {
  return await base44.entities.CommunicationDraft.update(id, payload);
}

export async function deleteDraft(id) {
  if (!id) return;
  try {
    await base44.entities.CommunicationDraft.delete(id);
  } catch {
    // A delete failure shouldn't block sending or closing — the orphan
    // draft will show in the Drafts list and the user can trash it there.
  }
}
