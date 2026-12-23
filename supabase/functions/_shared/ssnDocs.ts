// Cheema packets and Social Security Card scans (the documents that carry an SSN).
//
// Their files stay where they were uploaded, in the `resident-documents` bucket, and are locked
// there by migration 20261216003000 (restrictive storage policy + public.resident_locked_object).
// sensitive-doc-access opens them after the server-side PIN check, with a short signed link.
//
// SYNCED with SENSITIVE_DOC_TYPES (src/lib/sensitiveDocTypes.js) and public.ssn_document_types().

export const SSN_DOC_TYPES: ReadonlySet<string> = new Set(["cheema_packet", "social_security_card"]);
export const SSN_DOC_BUCKET = "resident-documents";

const OBJECT_RE = /\/storage\/v1\/object\/(?:public\/|sign\/|authenticated\/)?resident-documents\/(.+)$/;

/**
 * The object name inside `resident-documents` for a stored file link, or null.
 * Only a link on `projectUrl`'s own host counts, so a row that still points at another project's
 * storage is refused rather than signed against the wrong object. Query strings are dropped and the
 * name is percent-decoded; a name with an empty segment or `..` is refused.
 */
export function ssnDocObjectName(fileUrl: unknown, projectUrl: string): string | null {
  if (typeof fileUrl !== "string" || fileUrl === "") return null;
  // URL parsing would quietly resolve dot segments; refuse them before it can.
  if (/\/\.{1,2}(\/|$|\?)|%2e/i.test(fileUrl)) return null;
  let u: URL;
  let p: URL;
  try {
    u = new URL(fileUrl);
    p = new URL(projectUrl);
  } catch {
    return null;
  }
  if (u.host !== p.host) return null;
  const m = OBJECT_RE.exec(u.pathname);
  if (!m) return null;
  let name: string;
  try {
    name = decodeURIComponent(m[1]);
  } catch {
    return null;
  }
  const parts = name.split("/");
  if (parts.some((s) => s === "" || s === "." || s === "..")) return null;
  return name;
}
