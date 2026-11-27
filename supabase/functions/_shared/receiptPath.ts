// Which storage object analyze-receipt may read for a receipt_pending row. Pure — unit-tested in
// __tests__/receiptPath.test.ts and, through the real handler, in __tests__/analyzeReceiptPath.test.ts.
//
// WHY. analyze-receipt runs on the service role with verify_jwt off; its only identity is the
// submission_token. It used to download whatever `receipt_path` the caller named from the PRIVATE
// `billing-documents` bucket and send it to the model, so anyone holding one open token could have
// any billing document described back to them (and pay for the model call).
//
// HOW THE UPLOAD STORES A RECEIPT (src/pages/ReceiptSubmission.jsx, submitMutation):
//     receipts/<receipt_pending.id>/<Date.now()>-<index>.<ext>      in bucket billing-documents
// The row id is a server-side value, never the token and never client input. The page itself sends
// receipt_base64 (the analysis runs BEFORE the upload), so receipt_path has no caller in the app.
//
// RULE. A path is accepted only when it is exactly one file directly under the caller's OWN row folder,
// `receipts/<that row's id>/`, with a plain file name. The row's stored receipt_url / receipt_urls are
// deliberately NOT trusted: receipt_submission_submit stores whatever URL the client sends.

export const RECEIPT_BUCKET = "billing-documents";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// One file name: letters, digits, dot, dash, underscore. No slash, no percent-escape, no space.
const FILE_NAME = /^[A-Za-z0-9._-]{1,120}$/;

/** Strip a public/signed URL or a "<bucket>/" prefix down to the object key inside the bucket. */
export function normalizeObjectPath(raw: unknown): string {
  let p = String(raw ?? "").trim();
  const marker = `/${RECEIPT_BUCKET}/`;
  const idx = p.indexOf(marker);
  if (idx !== -1) p = p.slice(idx + marker.length);
  if (p.startsWith(`${RECEIPT_BUCKET}/`)) p = p.slice(RECEIPT_BUCKET.length + 1);
  p = p.split("?")[0].split("#")[0];
  return p.replace(/^\/+/, "");
}

/**
 * The object key to download, or null when the caller may not read it. Fails closed on anything odd:
 * a missing or non-uuid row id, a different folder, a nested path, `..`, an encoded slash, a backslash.
 */
export function ownReceiptObjectPath(rawPath: unknown, pendingId: unknown): string | null {
  const id = typeof pendingId === "string" ? pendingId : "";
  if (!UUID.test(id)) return null;
  const key = normalizeObjectPath(rawPath);
  const prefix = `receipts/${id.toLowerCase()}/`;
  if (!key.toLowerCase().startsWith(prefix)) return null;
  const name = key.slice(prefix.length);
  if (name === "." || name === ".." || name.includes("..")) return null;
  if (!FILE_NAME.test(name)) return null;
  return prefix + name;
}
