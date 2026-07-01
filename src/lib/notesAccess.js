/**
 * Notes access helpers — thin, pure wrappers over the RBAC matrix in permissions.js.
 *
 * Used by the composer (type chips), the feed (rendered items / filter row), and
 * the assignee dropdown. Centralising these keeps all three surfaces consistent.
 */
import { NOTE_TYPES, canAccessNoteType } from "@/lib/permissions";

/**
 * Note types the given role may READ (and therefore see in the feed/filter).
 * @param {string} role functional role
 * @returns {string[]}
 */
export function visibleNoteTypes(role) {
  return NOTE_TYPES.filter((t) => canAccessNoteType(role, t, "read"));
}

/**
 * Note types the given role may WRITE (composer chips).
 * @param {string} role functional role
 * @returns {string[]}
 */
export function writableNoteTypes(role) {
  return NOTE_TYPES.filter((t) => canAccessNoteType(role, t, "write"));
}

/**
 * Whether the role has any notes access at all (used to hide the tab).
 * @param {string} role functional role
 * @returns {boolean}
 */
export function hasAnyNoteAccess(role) {
  return visibleNoteTypes(role).length > 0;
}

/**
 * Filter a list of users to those with READ access to a given note_type.
 * The assignee dropdown for a follow-up must only list users who can read the
 * note's type. Each user object must expose a functional role via `functional_role`,
 * `assigned_role`, or `role`.
 *
 * @param {Array<object>} users candidate users (with a resolvable role field)
 * @param {string} noteType the note's type
 * @returns {Array<object>} filtered users
 */
export function usersWithReadAccess(users, noteType) {
  if (!Array.isArray(users)) return [];
  return users.filter((u) => {
    const role = u?.functional_role ?? u?.assigned_role ?? u?.role ?? null;
    return canAccessNoteType(role, noteType, "read");
  });
}

const ONE_HOUR_MS = 60 * 60 * 1000;

/**
 * Whether `role`/`userId` may soft-delete `note` at time `now`.
 * Mirrors the server-side rule in base44/functions/softDeleteNote/entry.ts —
 * if this changes, update that inline copy too.
 *   - Author may delete own note within 1 hour of creation.
 *   - After 1 hour, only app_manager and executive_director.
 *
 * @param {string} role functional role
 * @param {object} note ResidentNote (needs author_user_id, created_date)
 * @param {string} userId acting user id
 * @param {number} [nowMs] current epoch ms (defaults to Date.now())
 * @returns {boolean}
 */
export function canSoftDeleteNote(role, note, userId, nowMs = Date.now()) {
  if (!note) return false;
  const isAuthor = !!note.author_user_id && note.author_user_id === userId;
  const createdMs = note.created_date ? new Date(note.created_date).getTime() : 0;
  const withinWindow = createdMs > 0 && nowMs - createdMs <= ONE_HOUR_MS;
  if (isAuthor && withinWindow) return true;
  if (role === "app_manager" || role === "executive_director" || role === "admin" || role === "accounting_manager") return true;
  return false;
}

/**
 * Whether `role`/`userId` may restore (undo the soft-delete of) `note`.
 * Mirrors the server-side rule in the note_restore RPC — if this changes, update
 * that function too. Unlike delete/edit there is NO time window:
 *   - The note's author may restore their own note at any time.
 *   - So may app_manager / executive_director / admin / accounting_manager.
 * This is only the UI gate for showing the control; the RPC re-checks regardless.
 *
 * @param {string} role functional role
 * @param {object} note ResidentNote (needs author_user_id)
 * @param {string} userId acting user id
 * @returns {boolean}
 */
export function canRestoreNote(role, note, userId) {
  if (!note) return false;
  const isAuthor = !!note.author_user_id && note.author_user_id === userId;
  if (isAuthor) return true;
  if (role === "app_manager" || role === "executive_director" || role === "admin" || role === "accounting_manager") return true;
  return false;
}

const TWENTY_FOUR_HOURS_MS = 24 * 60 * 60 * 1000;

/**
 * Whether `role`/`userId` may edit `note`'s body at time `now`.
 * Mirrors the server-side rule in the note_edit RPC — if this changes, update
 * that function too. Note the EDIT window is wider than the DELETE window:
 *   - Author may edit own note within 24 hours of creation.
 *   - Beyond that, only app_manager / executive_director / admin.
 *   - A soft-deleted note can never be edited.
 * This is only the UI gate for showing the control; the RPC re-checks regardless.
 *
 * @param {string} role functional role
 * @param {object} note ResidentNote (needs author_user_id, created_date, deleted_at)
 * @param {string} userId acting user id
 * @param {number} [nowMs] current epoch ms (defaults to Date.now())
 * @returns {boolean}
 */
export function canEditNote(role, note, userId, nowMs = Date.now()) {
  if (!note || note.deleted_at) return false;
  const isAuthor = !!note.author_user_id && note.author_user_id === userId;
  const createdMs = note.created_date ? new Date(note.created_date).getTime() : 0;
  const withinWindow = createdMs > 0 && nowMs - createdMs <= TWENTY_FOUR_HOURS_MS;
  if (isAuthor && withinWindow) return true;
  if (role === "app_manager" || role === "executive_director" || role === "admin" || role === "accounting_manager") return true;
  return false;
}
