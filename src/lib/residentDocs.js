// Shared ResidentDocument persistence.
//
// The Activation Wizard holds uploaded files in its draft (real Storage URLs,
// but no ResidentDocument rows yet) until activation. Two paths now persist
// those rows: handleActivate (all wizard docs) and the Summary-step "Send Wrap
// Packet" button (the wrap-packet docs, so submit-wrap-packet can enumerate
// them). To keep them from creating duplicates of each other — in whichever
// order the operator triggers them — both go through this idempotent helper.
//
// Idempotency key: (document_type, file_url). This is precise enough to dedupe
// the exact same upload while PRESERVING the existing behavior where two
// different draft keys map to one type with distinct files (e.g. proof_income
// and updated_poi both -> poi_charity_letter): different file_url -> separate
// rows, unchanged.

import { base44 } from "@/api/base44Client";

// Persist the given documents for a resident, skipping any (document_type,
// file_url) pair that already exists. Returns the rows actually created.
//
// docs: Array<{ document_type, document_name, file_url, uploaded_at?, uploaded_by? }>
// Entries without a file_url are ignored.
export async function persistResidentDocsIdempotent(residentId, docs) {
  if (!residentId || !Array.isArray(docs) || docs.length === 0) return [];

  const existing = await base44.entities.ResidentDocument.filter({ resident_id: residentId });
  const seen = new Set((existing || []).map((d) => `${d.document_type}|${d.file_url}`));

  const toCreate = [];
  for (const d of docs) {
    if (!d?.file_url || !d?.document_type) continue;
    const key = `${d.document_type}|${d.file_url}`;
    if (seen.has(key)) continue;
    seen.add(key); // guard against duplicates within this same batch
    toCreate.push(d);
  }

  if (toCreate.length === 0) return [];

  return Promise.all(
    toCreate.map((d) =>
      base44.entities.ResidentDocument.create({
        resident_id: residentId,
        document_type: d.document_type,
        document_name: d.document_name,
        file_url: d.file_url,
        uploaded_at: d.uploaded_at || new Date().toISOString(),
        // Only set uploaded_by when provided — the wizard's activation save
        // historically omitted it (column default applies).
        ...(d.uploaded_by ? { uploaded_by: d.uploaded_by } : {}),
      }),
    ),
  );
}

export default persistResidentDocsIdempotent;
