/**
 * Pure logic for the CareNote -> ResidentNote migration. Extracted so it can be
 * unit-tested. The Deno backend (migrateCareNotesToResidentNotes) inline-copies
 * this logic per the no-cross-import rule; keep them in sync.
 */

export const COMM_PREFIX = "[migrated from legacy communication] ";

/**
 * Map a legacy CareNote.note_type to the new ResidentNote model.
 *   care          -> care
 *   communication -> internal (body prefixed)
 *   internal      -> internal
 *   (other)       -> internal (defensive)
 * @param {string} legacyType
 * @returns {{note_type:string, prefix:string}}
 */
export function mapCareNoteType(legacyType) {
  if (legacyType === "care") return { note_type: "care", prefix: "" };
  if (legacyType === "communication") return { note_type: "internal", prefix: COMM_PREFIX };
  if (legacyType === "internal") return { note_type: "internal", prefix: "" };
  return { note_type: "internal", prefix: "" };
}

/**
 * Given all CareNotes and the already-created ResidentNotes, return the CareNotes
 * that still need migrating (idempotency via source_care_note_id).
 * @param {Array<{id:string}>} careNotes
 * @param {Array<{source_care_note_id?:string}>} existingResidentNotes
 * @returns {Array} subset of careNotes not yet migrated
 */
export function selectUnmigrated(careNotes, existingResidentNotes) {
  const migrated = new Set(
    (existingResidentNotes || []).map(n => n.source_care_note_id).filter(Boolean)
  );
  return (careNotes || []).filter(cn => !migrated.has(cn.id));
}

/**
 * Build the ResidentNote payload for a CareNote (timestamps/llc/author resolved
 * by the caller and merged in). Body carries any type-prefix.
 * @param {{id:string, resident_id:string, note_text?:string, note_type?:string}} careNote
 * @returns {object} partial ResidentNote payload
 */
export function buildResidentNotePayload(careNote) {
  const { note_type, prefix } = mapCareNoteType(careNote.note_type);
  return {
    resident_id: careNote.resident_id,
    note_type,
    body: `${prefix}${careNote.note_text || ""}`,
    pinned: false,
    attachments: [],
    thread: [],
    source_care_note_id: careNote.id,
  };
}
