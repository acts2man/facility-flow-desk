// Where may an email attachment be read from? Pure rules, no Deno globals, so they
// can be tested without a deploy.
//
// send-mc-notification used to `fetch()` whatever URL the caller handed it. That
// (a) only works while the bucket is public, and (b) lets any caller make the
// function request an arbitrary address. This module turns the caller's URL into
// one of three answers:
//
//   { kind: "storage", bucket, path }  a file in THIS project's Storage, read with
//                                      the service role (works for a private bucket)
//   { kind: "legacy", url }            a public file on the retired project; a plain
//                                      GET of that fixed host is all it ever needs
//   { kind: "refused", reason }        anything else
//
// The bucket allow-list is deliberately short: the files the MasterCare move-in
// email is meant to carry.

export const LEGACY_PROJECT_HOST = "qepeuszaemuuurlpnjfl.supabase.co";

export const ATTACHMENT_BUCKETS = ["discharge-paperwork", "resident-documents"] as const;

export type AttachmentSource =
  | { kind: "storage"; bucket: string; path: string }
  | { kind: "legacy"; url: string }
  | { kind: "refused"; reason: string };

const OBJECT_MARKER = "/storage/v1/object/";

/** Split a Supabase Storage object URL into { bucket, path }, or null. */
export function parseStorageObjectUrl(raw: string): { host: string; bucket: string; path: string } | null {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return null;
  }
  const at = u.pathname.indexOf(OBJECT_MARKER);
  if (at === -1) return null;
  let rest = u.pathname.slice(at + OBJECT_MARKER.length);
  for (const prefix of ["public/", "sign/", "authenticated/"]) {
    if (rest.startsWith(prefix)) {
      rest = rest.slice(prefix.length);
      break;
    }
  }
  const slash = rest.indexOf("/");
  if (slash <= 0 || slash === rest.length - 1) return null;
  try {
    return {
      host: u.host,
      bucket: decodeURIComponent(rest.slice(0, slash)),
      path: rest.slice(slash + 1).split("/").map(decodeURIComponent).join("/"),
    };
  } catch {
    return null;
  }
}

/**
 * @param attachmentUrl what the caller sent
 * @param supabaseUrl   this project's SUPABASE_URL
 */
export function classifyAttachmentUrl(attachmentUrl: unknown, supabaseUrl: string): AttachmentSource {
  if (typeof attachmentUrl !== "string" || !attachmentUrl.trim()) {
    return { kind: "refused", reason: "no attachment url" };
  }
  const raw = attachmentUrl.trim();
  const parsed = parseStorageObjectUrl(raw);
  if (!parsed) return { kind: "refused", reason: "attachment is not a Storage file url" };

  let ownHost = "";
  try {
    ownHost = new URL(supabaseUrl).host;
  } catch {
    return { kind: "refused", reason: "server has no project url" };
  }

  if (parsed.host === ownHost) {
    if (!(ATTACHMENT_BUCKETS as readonly string[]).includes(parsed.bucket)) {
      return { kind: "refused", reason: `bucket "${parsed.bucket}" is not allowed for this email` };
    }
    if (parsed.path.split("/").includes("..")) {
      return { kind: "refused", reason: "bad attachment path" };
    }
    return { kind: "storage", bucket: parsed.bucket, path: parsed.path };
  }

  if (parsed.host === LEGACY_PROJECT_HOST && raw.startsWith(`https://${LEGACY_PROJECT_HOST}/`) && raw.includes("/object/public/")) {
    return { kind: "legacy", url: raw };
  }

  return { kind: "refused", reason: "attachment is on a host this function does not read from" };
}
