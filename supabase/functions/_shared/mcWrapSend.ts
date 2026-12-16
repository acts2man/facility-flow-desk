// What the MasterCare Long-Term WRAP packet email is, built from the lead's own uploads. Pure.
//
// The same edge function (mc-referral-send) sends both packets; `packet: "wrap"` picks this file's rules. Everything
// about who may send it, where it goes (To / CC / Reply-To), the size limit, the per-lead lock, the send log and the
// Idempotency-Key is shared with the referral (_shared/mcReferralSend.ts, _shared/emailBatching.ts).
//
// THE DOCUMENT TYPES are kept in three places that must agree:
//   - public.mc_lt_wrap_doc_types()  (migration 20261215210000_mc_lt_wrap_packet_send.sql)
//   - LEAD_WRAP_DOC_TYPES below
//   - LEAD_WRAP_DOCS in src/lib/leadWrapPacket.js
// src/lib/__tests__/leadWrapPacket.test.jsx fails if they differ.

/** Every lead document type that may travel in the Wrap packet email. */
export const LEAD_WRAP_DOC_TYPES: readonly string[] = [
  "lic_602",
  "rate_justification",
  "poi_charity_letter",
  "discharge_paperwork",
  "medications_list",
  "wrap_packet_other",
];

/** The three a Wrap packet cannot go without (owner decision 2026-11-30). The database refuses the final email without them. */
export const LEAD_WRAP_REQUIRED: readonly string[] = ["lic_602", "rate_justification", "poi_charity_letter"];

/** Types where every uploaded file goes (bank statements, several letters, extra papers). For the rest, the newest wins. */
export const LEAD_WRAP_MULTI: readonly string[] = ["poi_charity_letter", "wrap_packet_other"];

export const WRAP_LABELS: Record<string, string> = {
  lic_602: "LIC 602A Physician's Report",
  rate_justification: "Rate Justification letter",
  poi_charity_letter: "Proof of income or charity letter",
  discharge_paperwork: "Discharge paperwork",
  medications_list: "Medications list",
  wrap_packet_other: "Other",
};

export const WRAP_NOT_OWN_DOCUMENT_MESSAGE =
  "One of the Wrap packet documents is not stored under this lead, so it cannot be sent. Upload it again on this lead's card.";

const stamp = (d: Record<string, unknown>) => String(d.uploaded_at ?? d.created_at ?? "");

/**
 * The documents of this lead that the Wrap packet email carries, in a fixed order (required first, then optional):
 * the newest file of each single-file type, and every file of a multi-file type (oldest first). Rows with no file_url
 * are ignored.
 */
export function pickWrapDocs<T extends Record<string, unknown>>(docs: T[] | null | undefined): T[] {
  const usable = (docs ?? []).filter((d) => d && d.file_url && LEAD_WRAP_DOC_TYPES.includes(String(d.document_type)));
  const out: T[] = [];
  for (const type of LEAD_WRAP_DOC_TYPES) {
    const ofType = usable.filter((d) => d.document_type === type).sort((a, b) => stamp(a).localeCompare(stamp(b)));
    if (ofType.length === 0) continue;
    if (LEAD_WRAP_MULTI.includes(type)) out.push(...ofType);
    else out.push(ofType[ofType.length - 1]);
  }
  return out;
}

/** Required types not yet uploaded, as their labels (empty = ready). */
export function missingRequired(selected: Record<string, unknown>[]): string[] {
  const have = new Set(selected.map((d) => String(d.document_type)));
  return LEAD_WRAP_REQUIRED.filter((t) => !have.has(t)).map((t) => WRAP_LABELS[t]);
}

/** The Wrap packet goes out only at the Submit Wrap Packet stage. */
export const wrapStageAllowsSend = (stage: unknown): boolean => String(stage ?? "") === "wrap_packet";

/** Same set of documents, order ignored, letter case ignored. */
export function sameDocumentSet(a: unknown, b: string[]): boolean {
  if (!Array.isArray(a)) return false;
  const norm = (xs: unknown[]) => xs.map((x) => String(x).toLowerCase()).sort();
  return JSON.stringify(norm(a)) === JSON.stringify(norm(b));
}
