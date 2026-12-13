// What a composer sends to crm-send-messages for an email attachment: a STORAGE REFERENCE ({ bucket, path, name }),
// never a link. The server checks that the signed-in sender may read each file, signs it itself (service role, 10 minutes)
// and hands only that link to Resend. A browser-made link, a public link or any link at all is no longer part of the request.
//
// The one bucket an email attachment may come from is the one the composers upload to. A value that is not one of our own
// files in that bucket stops the send here with a sentence the person can act on; the server repeats the same rule.
import { resolveStorageRef } from "@/lib/storageUrls";

export const EMAIL_ATTACHMENT_BUCKET = "communication-attachments";

/**
 * @param {Array<{ url?: string|null, name?: string }|null|undefined>} items composer attachments ({ name, url, uploading })
 * @returns {Array<{ bucket: string, path: string, name: string }>}
 * @throws {Error} when a finished attachment is not one of our own communication attachments
 */
export function toAttachmentRefs(items) {
  const out = [];
  for (const item of Array.isArray(items) ? items : []) {
    if (!item || !item.url) continue; // an upload still in flight has no link yet and was never sent before either
    const ref = resolveStorageRef(item.url, EMAIL_ATTACHMENT_BUCKET);
    if (!ref || ref.bucket !== EMAIL_ATTACHMENT_BUCKET || !ref.path) {
      throw new Error(
        `"${item.name || "An attachment"}" cannot be sent because it is not stored in the CRM. Remove it, attach the file again, then send.`,
      );
    }
    out.push({ bucket: ref.bucket, path: ref.path, name: item.name || ref.path.split("/").pop() });
  }
  return out;
}
