/**
 * outboundAttachments (shared Edge Function helper)
 * ─────────────────────────────────────────────────────────────────────────────
 * Turns the `attachment_urls` an outbound email was sent with into
 * `communication_attachment` rows, so a sent message's attachments are
 * listed the same way an inbound message's are.
 *
 * Twin of the helpers in src/lib/crmOutboundEmail.js (the frontend cannot
 * import from supabase/functions). Keep the two identical; the parity test in
 * src/lib/__tests__/crmOutboundEmailAttachments.test.js runs both on the same inputs.
 *
 * Plain TypeScript: no Deno globals, no remote imports.
 */

export const COMMUNICATION_ATTACHMENTS_BUCKET = "communication-attachments";

export interface OutboundAttachmentRow {
  message_id: string;
  filename: string;
  storage_path: string | null;
  size: number | null;
  content_type: string | null;
  download_status: string;
}

export interface StoredObjectInfo {
  size?: number | null;
  content_type?: string | null;
}

function safeDecode(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

/**
 * The filename Resend was given for this URL. MUST match the expression in
 * crm-send-messages/index.ts (leading "<epoch>-" upload prefix removed) so the
 * row names the file exactly as the recipient saw it.
 */
export function attachmentFilenameFromUrl(url: string): string {
  const last = String(url).split("/").pop()?.split("?")[0] || "attachment";
  return safeDecode(last.replace(/^\d+-/, ""));
}

/**
 * Bucket-relative storage path for a Supabase Storage URL, or null when the
 * URL is not one of ours (external link, malformed). Inbound rows store the
 * path WITHOUT the bucket name, so this does too.
 *   .../storage/v1/object/public/<bucket>/<path>[?query]  ->  { bucket, path }
 */
export function parseStorageUrl(url: string): { bucket: string; path: string } | null {
  const m = String(url).match(/\/storage\/v1\/object\/(?:public|sign|authenticated)\/([^/?#]+)\/([^?#]+)/);
  if (!m) return null;
  return { bucket: safeDecode(m[1]), path: safeDecode(m[2]) };
}

/**
 * One row per URL, in URL order. `objectInfo` (optional, keyed by the original
 * URL) supplies size / content type when the caller could look them up; they
 * are NULL otherwise. Rows are only ever built for URLs, never for the bucket.
 */
export function buildOutboundAttachmentRows(
  messageId: string,
  urls: unknown,
  objectInfo: Record<string, StoredObjectInfo | undefined> = {},
): OutboundAttachmentRow[] {
  if (!messageId || !Array.isArray(urls)) return [];
  const rows: OutboundAttachmentRow[] = [];
  for (const u of urls) {
    if (!u || typeof u !== "string") continue;
    const parsed = parseStorageUrl(u);
    const info = objectInfo[u] ?? {};
    rows.push({
      message_id: String(messageId),
      filename: attachmentFilenameFromUrl(u),
      storage_path: parsed ? parsed.path : null,
      size: typeof info.size === "number" ? info.size : null,
      content_type: info.content_type ?? null,
      // "downloaded" = the file is in our storage (the value inbound rows use).
      // A URL that is not one of ours has no storage_path: say so.
      download_status: parsed ? "downloaded" : "external",
    });
  }
  return rows;
}
