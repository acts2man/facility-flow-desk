// What submit-wrap-packet may email to, and what it may fetch. Pure - unit-tested in __tests__/wrapPacketGuards.test.ts.
//
// RECIPIENT. The request body carries `recipient_override`, free text typed by whoever is calling. Before this the
// function mailed a resident's documents (7-day signed links, Medi-Cal CIN, date of birth) to ANY address in it. Now an
// override is accepted only when it EXACTLY equals (ASCII-case-insensitive, trimmed - nothing else) one of:
//   - the wrap_packet_submission_email on the MasterCare Long-Term payer alias (the address the form pre-fills), or
//   - the signed-in caller's own login email (how the owner tests: every past override on live was her own login).
// No domain wildcards, no lists, no display names, no Unicode look-alikes. What is MAILED is the stored address, not the
// typed spelling. To send somewhere new, change the alias in Payer Aliases.
//
// URLS. resident_document.file_url is data any signed-in login can write. The function turns it into a bucket + path and
// has the service role sign it; the signed link is then HEAD-fetched here and fetched again by Resend. Before this a
// value that did not parse as a Storage URL was used AS-IS (a fetch to any host, and mail that links to it), and a value
// that did parse was signed in ANY bucket of this project, whatever host it named. Now both must hold:
//   - the URL is https on THIS project's own host (SUPABASE_URL), and
//   - its bucket is one of the two buckets wrap-packet documents live in (live 2026-11-29: 524 of 524 own-host rows).
// 216 rows still name the retired project qepeuszaemuuurlpnjfl. None of them exists in this project's storage (0 of 216),
// so signing already failed for them ("Could not prepare a document"); refusing them first gives the same answer.

/** Buckets wrap-packet documents are stored in (every own-host wrap-packet row on live is in one of these). */
export const WRAP_PACKET_BUCKETS: readonly string[] = ["resident-documents", "discharge-paperwork"];

// ASCII-only case folding. toLowerCase() also folds some non-ASCII characters onto ASCII letters (the Kelvin sign U+212A
// becomes "k"), which would let a look-alike address "equal" an allowed one.
const asciiLower = (s: string): string => s.replace(/[A-Z]/g, (c) => c.toLowerCase());

// One plain address: no spaces, commas, semicolons, angle brackets, quotes or parentheses.
const PLAIN_ADDRESS = /^[^\s@,;<>"()\[\]\\]+@[^\s@,;<>"()\[\]\\]+$/;

/**
 * The address that may actually be mailed for a typed override, or null. The result is the CANONICAL stored address (the
 * alias address as stored on the payer alias, or the caller's own login email as stored on the login, both trimmed),
 * never the typed spelling: what the caller typed only selects which allowed address is meant.
 *
 * @param recipient       what the caller typed
 * @param aliasEmail      wrap_packet_submission_email of the MasterCare Long-Term alias ("" when none)
 * @param callerEmail     the signed-in caller's own login email
 */
export function approvedRecipient(recipient: unknown, aliasEmail: unknown, callerEmail: unknown): string | null {
  const typed = asciiLower(String(recipient ?? "").trim());
  if (!typed || !PLAIN_ADDRESS.test(typed)) return null;
  for (const candidate of [aliasEmail, callerEmail]) {
    const canonical = String(candidate ?? "").trim();
    if (canonical && asciiLower(canonical) === typed) return canonical;
  }
  return null;
}

export function isRecipientAllowed(recipient: unknown, aliasEmail: unknown, callerEmail: unknown): boolean {
  return approvedRecipient(recipient, aliasEmail, callerEmail) !== null;
}

/** The host of this project (SUPABASE_URL), or "" when it cannot be read (then nothing matches). */
export function ownStorageHost(supabaseUrl: string | null | undefined): string {
  try { return new URL(String(supabaseUrl ?? "")).host; } catch { return ""; }
}

/**
 * Bucket + path of a Storage object URL on THIS project, or null for anything else. Handles the public/, sign/ and
 * authenticated/ URL shapes (the same three the previous parser did) and decodes the path the same way.
 */
export function parseOwnStorageObject(fileUrl: unknown, ownHost: string): { bucket: string; path: string } | null {
  if (!ownHost || typeof fileUrl !== "string") return null;
  let u: URL;
  try { u = new URL(fileUrl); } catch { return null; }
  if (u.protocol !== "https:" || u.host !== ownHost) return null;
  const marker = "/storage/v1/object/";
  if (!u.pathname.startsWith(marker)) return null;
  let rest = u.pathname.slice(marker.length);
  for (const prefix of ["public/", "sign/", "authenticated/"]) {
    if (rest.startsWith(prefix)) {
      rest = rest.slice(prefix.length);
      break;
    }
  }
  const slash = rest.indexOf("/");
  if (slash <= 0) return null;
  try {
    const bucket = decodeURIComponent(rest.slice(0, slash));
    const path = rest.slice(slash + 1).split("/").map(decodeURIComponent).join("/");
    if (!WRAP_PACKET_BUCKETS.includes(bucket)) return null;
    if (!path) return null;
    return { bucket, path };
  } catch { return null; }
}

/** True for a signed Storage link on THIS project: the only kind of URL the function may fetch or hand to Resend. */
export function isOwnSignedUrl(url: unknown, ownHost: string): boolean {
  if (!ownHost || typeof url !== "string") return false;
  try {
    const u = new URL(url);
    return u.protocol === "https:" && u.host === ownHost && u.pathname.startsWith("/storage/v1/object/sign/");
  } catch { return false; }
}
