/**
 * MasterCare Long-Term Wrap packet on the LEAD - the pure rules the lead card uses.
 *
 * These are the lead-side uploads for someone who has not moved in yet (owner decisions 2026-11-30). They are
 * lead_document rows, carried onto the resident at conversion like every other lead document. The email is built and
 * sent by the edge function mc-referral-send (packet "wrap"); nothing here decides what is emailed.
 *
 * The type list must match public.mc_lt_wrap_doc_types() (migration 20261215210000_mc_lt_wrap_packet_send.sql) and
 * LEAD_WRAP_DOC_TYPES in supabase/functions/_shared/mcWrapSend.ts. src/lib/__tests__/leadWrapPacket.test.jsx fails if
 * they drift.
 *
 * Not the resident-side src/lib/wrapPacket.js: that list includes the MC Scorecard as an upload, which on a lead is a
 * check-off instead (it is completed online and cannot be emailed).
 */

export const LEAD_WRAP_DOCS = Object.freeze([
  { type: "lic_602", label: "LIC 602A Physician's Report", required: true, multi: false },
  { type: "rate_justification", label: "Rate Justification letter", required: true, multi: false },
  {
    type: "poi_charity_letter", label: "Proof of income or charity letter", required: true, multi: true,
    hint: "Last 3 months of bank statements, or a current SSI / pension / retirement benefit letter. Add as many files as needed.",
  },
  { type: "discharge_paperwork", label: "Discharge paperwork", required: false, multi: false },
  { type: "medications_list", label: "Medications list", required: false, multi: false },
  { type: "wrap_packet_other", label: "Other", required: false, multi: true },
]);

export const LEAD_WRAP_DOC_TYPES = LEAD_WRAP_DOCS.map((d) => d.type);
export const LEAD_WRAP_REQUIRED = LEAD_WRAP_DOCS.filter((d) => d.required).map((d) => d.type);

const stamp = (d) => String(d?.uploaded_at ?? d?.created_at ?? "");

/** The lead's uploads of one type, newest first (rows without a file are ignored). */
export function wrapDocsOfType(documents, type) {
  return (Array.isArray(documents) ? documents : [])
    .filter((d) => d && d.document_type === type && d.file_url)
    .sort((a, b) => stamp(b).localeCompare(stamp(a)));
}

/**
 * For each slot: the files that WILL be sent (newest only for a single-file type, all for a multi-file type) and the
 * older versions kept as history. Mirrors pickWrapDocs in the edge function.
 */
export function wrapSlots(documents) {
  return LEAD_WRAP_DOCS.map((slot) => {
    const all = wrapDocsOfType(documents, slot.type);
    const sent = slot.multi ? all : all.slice(0, 1);
    const earlier = slot.multi ? [] : all.slice(1);
    return { ...slot, sent, earlier };
  });
}

/** Labels of the required documents not uploaded yet (empty = ready to send). */
export function missingWrapDocs(documents) {
  return wrapSlots(documents).filter((s) => s.required && s.sent.length === 0).map((s) => s.label);
}

/** The Wrap block shows from Submit Wrap Packet onward (read-only once Approved). */
export function wrapBlockVisible(track) {
  return track?.stage === "wrap_packet" || track?.stage === "approved";
}

/** Uploads, the send and the score check-off are offered only AT Submit Wrap Packet. */
export function isWrapStep(track) {
  return track?.stage === "wrap_packet";
}

/** "2026-12-14T18:30" for a <input type="datetime-local"> showing the current Pacific time. */
export function pacificLocalInputNow(now = new Date()) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      timeZone: "America/Los_Angeles", year: "numeric", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit", hourCycle: "h23",
    }).formatToParts(now).map((p) => [p.type, p.value]),
  );
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}`;
}

/**
 * A datetime-local value typed as PACIFIC time -> an ISO instant. Tries the two possible offsets (PST -8, PDT -7) and
 * keeps the one that reads back as the same Pacific wall time. Returns null for an empty or unreadable value.
 */
export function pacificLocalToIso(value) {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(String(value || ""));
  if (!m) return null;
  for (const offset of [-8, -7]) {
    const t = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4] - offset, +m[5]));
    if (pacificLocalInputNow(t) === value) return t.toISOString();
  }
  return null;
}

/** Lead document type for the approved SBA (not part of the emailed packet; see wrapApprovalChecklist). */
export const APPROVED_SBA_DOC_TYPE = "approved_sba";

/**
 * What is left between "packet ready" and "Approved + SBA on file", in the order it must happen.
 * Each row: { key, label, done, hint } where hint says what to do when it is not done.
 */
export function wrapApprovalChecklist(track, documents) {
  const sba = wrapDocsOfType(documents, APPROVED_SBA_DOC_TYPE);
  return [
    { key: "submitted", label: "Wrap packet submitted to MasterCare", done: !!track?.wrap_submitted_at,
      hint: "Send the packet below, or press 'Wrap packet submitted' if it went out another way." },
    { key: "navigator", label: "MasterCare Navigator entered", done: !!track?.navigator_known_at,
      hint: "Enter the Navigator name above. 'Wrap approved' stays grey until you do." },
    { key: "approved", label: "Wrap approved by MasterCare", done: !!track?.wrap_approved_at,
      hint: "When MasterCare approves, press 'Wrap approved' below." },
    { key: "stage", label: "Track moved to Approved", done: track?.stage === "approved",
      hint: "Press 'Move to Approved' once the approval is recorded." },
    { key: "sba", label: "Approved SBA uploaded", done: sba.length > 0,
      hint: "Upload the approved SBA here once MasterCare has approved the wrap. The lead can't move to Placed until it is here." },
  ];
}
