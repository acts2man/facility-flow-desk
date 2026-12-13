// Email attachments for crm-send-messages, decided on the SERVER.
//
// Before: the browser signed (or did not sign) a link and the function handed whatever link it was given straight to Resend,
// which fetches it with no login. Any URL, any host, was accepted, and a link that failed to sign silently fell back to the
// stored public-shaped link, which stops working the moment the bucket is private.
//
// Now the request names FILES, not links: { bucket, path, name }. For each file the function
//   1. accepts only our own Storage buckets from an allow-list (a URL on another host or in another bucket is refused),
//   2. checks that the signed-in sender may READ that file, by asking Storage AS THE SENDER (the storage read rule decides),
//   3. signs it itself with the service role for 10 minutes,
// and hands Resend only that link. If any file fails any step the WHOLE request fails before Resend is called and nothing
// is sent. There is no fallback to the link the caller supplied.
//
// Only a signed-in user may attach files: a service key or scheduler token has no "sender" whose access can be checked, and
// none of those callers attaches storage files today.
//
// Pure on purpose (Storage is passed in) so every case is tested without a network. No token, link or path is ever put in a
// message: errors name the file by its display name only.

export const ATTACHMENT_BUCKETS: ReadonlySet<string> = new Set(["communication-attachments"]);
export const MAX_ATTACHMENTS = 20;
export const SIGNED_URL_SECONDS = 600; // 10 minutes: Resend fetches at send time
const MAX_PATH_LENGTH = 512;
const OBJECT_MARKER = "/storage/v1/object/";

export interface AttachmentRef { bucket: string; path: string; filename: string }
export type ParseResult = { ok: true; ref: AttachmentRef } | { ok: false; label: string; reason: "not_our_storage" | "bucket_not_allowed" | "bad_path" };

function cleanName(name: unknown, path: string): string {
  const raw = typeof name === "string" && name.trim() ? name : path.split("/").pop() || "attachment";
  const stripped = raw.replace(/^\d+-/, "").replace(/[\u0000-\u001f\u007f\\/]/g, "_").trim();
  return (stripped || "attachment").slice(0, 150);
}

// Splits a Storage object URL of THIS project into bucket and path. Anything else (another host, another project, http, a
// non-Storage URL, a malformed escape) is null. The query string (a signed link's token) is dropped and never used.
function parseOwnStorageUrl(url: string, supabaseUrl: string): { bucket: string; path: string } | null {
  let u: URL, base: URL;
  try { u = new URL(url); base = new URL(supabaseUrl); } catch { return null; }
  if (u.protocol !== "https:" || u.host !== base.host) return null;
  const at = u.pathname.indexOf(OBJECT_MARKER);
  if (at !== 0) return null;
  let rest = u.pathname.slice(OBJECT_MARKER.length);
  for (const prefix of ["public/", "sign/", "authenticated/"]) {
    if (rest.startsWith(prefix)) { rest = rest.slice(prefix.length); break; }
  }
  const slash = rest.indexOf("/");
  if (slash <= 0 || slash === rest.length - 1) return null;
  try {
    return { bucket: decodeURIComponent(rest.slice(0, slash)), path: rest.slice(slash + 1).split("/").map(decodeURIComponent).join("/") };
  } catch { return null; }
}

function safePath(path: string): boolean {
  if (!path || path.length > MAX_PATH_LENGTH) return false;
  if (path.startsWith("/") || path.includes("//") || /[?#\u0000-\u001f\u007f\\]/.test(path)) return false;
  return !path.split("/").some((seg) => seg === "." || seg === "..");
}

/** One entry of `attachments` ({bucket,path,name}) or one legacy `attachment_urls` string. */
export function parseAttachment(input: unknown, supabaseUrl: string): ParseResult {
  let bucket = "", path = "", label = "attachment", nameHint: unknown = null;
  if (typeof input === "string") {
    const parsed = parseOwnStorageUrl(input.trim(), supabaseUrl);
    if (!parsed) return { ok: false, label, reason: "not_our_storage" };
    ({ bucket, path } = parsed);
  } else if (input && typeof input === "object") {
    const o = input as Record<string, unknown>;
    nameHint = o.name;
    if (typeof o.bucket !== "string" || typeof o.path !== "string") return { ok: false, label, reason: "bad_path" };
    bucket = o.bucket;
    path = o.path;
  } else {
    return { ok: false, label, reason: "bad_path" };
  }
  label = cleanName(nameHint, path || "attachment");
  if (!safePath(path)) return { ok: false, label, reason: "bad_path" };
  if (!ATTACHMENT_BUCKETS.has(bucket)) return { ok: false, label, reason: "bucket_not_allowed" };
  return { ok: true, ref: { bucket, path, filename: label } };
}

export interface AttachmentDeps {
  supabaseUrl: string;
  /** How the caller authenticated; only "signed_in_user" may attach files. */
  via: string | null;
  /** May THIS sender read the file? Asks Storage as the sender, so the storage read rule decides. Must not throw (a throw counts as "no"). */
  canRead: (bucket: string, path: string) => Promise<boolean>;
  /** Service-role signed link, or null. */
  sign: (bucket: string, path: string, seconds: number) => Promise<string | null>;
}

export type AttachmentOutcome =
  | { ok: true; items: Array<{ path: string; filename: string }> }
  | { ok: false; error: "attachment_unavailable" | "attachment_invalid" | "attachment_not_allowed"; message: string; files: string[] };

const NOTHING_SENT = "Nothing was emailed.";

export async function prepareAttachments(rawRefs: unknown, rawUrls: unknown, deps: AttachmentDeps): Promise<AttachmentOutcome> {
  const inputs: unknown[] = [
    ...(Array.isArray(rawRefs) ? rawRefs.filter((x) => x != null && x !== "") : []),
    ...(Array.isArray(rawUrls) ? rawUrls.filter((x) => x != null && x !== "") : []),
  ];
  if (!inputs.length) return { ok: true, items: [] };

  if (deps.via !== "signed_in_user") {
    return { ok: false, error: "attachment_not_allowed", files: [], message: `Attachments can only be sent by a signed-in person. ${NOTHING_SENT}` };
  }
  if (inputs.length > MAX_ATTACHMENTS) {
    return { ok: false, error: "attachment_invalid", files: [], message: `Too many attachments (the limit is ${MAX_ATTACHMENTS}). ${NOTHING_SENT} Remove some and send again.` };
  }

  const parsed = inputs.map((i) => parseAttachment(i, deps.supabaseUrl));
  const bad = parsed.filter((p): p is Extract<ParseResult, { ok: false }> => !p.ok);
  if (bad.length) {
    const names = bad.map((b) => b.label);
    return {
      ok: false, error: "attachment_invalid", files: names,
      message: `These attachments are not files stored in the CRM: ${names.join(", ")}. ${NOTHING_SENT} Remove them, attach the files again, then send.`,
    };
  }

  const refs = (parsed as Array<Extract<ParseResult, { ok: true }>>).map((p) => p.ref);
  const results = await Promise.all(refs.map(async (r) => {
    try {
      if (!(await deps.canRead(r.bucket, r.path))) return null; // not allowed, or not there: the same plain answer, nothing leaks
      const url = await deps.sign(r.bucket, r.path, SIGNED_URL_SECONDS);
      return url ? { path: url, filename: r.filename } : null;
    } catch {
      return null;
    }
  }));
  const failed = refs.filter((_, i) => results[i] === null).map((r) => r.filename);
  if (failed.length) {
    return {
      ok: false, error: "attachment_unavailable", files: failed,
      message: `These attachments could not be sent: ${failed.join(", ")}. The file is missing or you do not have access to it. ${NOTHING_SENT} Remove them or attach them again, then send.`,
    };
  }
  return { ok: true, items: results as Array<{ path: string; filename: string }> };
}
