// Who may spend Anthropic money reading a receipt, and which file they may point it at. Pure: unit-tested without Deno.
//
// analyze-receipt runs with verify_jwt OFF and a service-role client. Before this module it checked only that SOME
// submission token matched an open receipt_pending row, then downloaded WHATEVER object the caller named from the private
// billing-documents bucket and returned what Claude read off it (merchant, totals, a one-line summary). So a token holder
// could read any billing document, and nothing limited how many paid model calls they made.
//
// 1. The CALLER must be a signed-in, active CRM login. (The page itself already needs one: receipt_submission_get refuses
//    a signed-out caller, and /submit-receipt lives inside the signed-in app.)
// 2. receipt_path must be one of THIS pending row's own uploads: exactly `receipts/<receipt_pending.id>/<one file name>`,
//    which is the path ReceiptSubmission.jsx uploads to. Anything else is refused before any download.
// 3. Every analysis claims budget through public.receipt_analysis_claim (per login, per receipt request, and global).
import { extractBearer, looksLikeUserSessionJwt } from "./triageAccess.ts";

export const RECEIPT_FOLDER = "receipts";

/** Limits. A cardholder swapping a photo a few times is normal; a loop is not. */
export const ANALYSIS_LIMITS = { perUserPerHour: 30, perPendingPerDay: 10, globalPerDay: 300 } as const;

/**
 * Returns the object path (inside the bucket) when it is exactly one file directly under this request's own folder,
 * else null. `normalizedPath` is the output of the function's normalizeObjectPath (a full public URL and a leading bucket
 * name are already stripped).
 */
export function boundReceiptPath(normalizedPath: string, pendingId: string): string | null {
  if (typeof normalizedPath !== "string" || typeof pendingId !== "string" || !pendingId) return null;
  let p = normalizedPath;
  try { p = decodeURIComponent(p); } catch { return null; }          // public URLs are percent-encoded
  // One decode only. Anything still carrying `%` (double encoding such as %252e%252e), `?` or `#` (which a decoded %3F / %23
  // would smuggle in as a query or fragment) is refused rather than decoded again.
  if (/[\u0000-\u001f\\%?#]/.test(p) || p.includes("..") || p.includes("//")) return null;
  const parts = p.split("/");
  if (parts.length !== 3) return null;
  const [folder, id, file] = parts;
  if (folder !== RECEIPT_FOLDER) return null;
  if (id.toLowerCase() !== pendingId.toLowerCase()) return null;
  if (!file || file === "." || file.startsWith(".") || file.length > 200) return null;
  return p;
}

export type CallerCheck = { ok: true; userId: string } | { ok: false };

/**
 * @param authHeader the Authorization header
 * @param getUser    asks the auth server who the token belongs to (null = unknown / expired / forged); may throw
 * @param isActive   whether that login's user_profile is active; may throw
 */
export async function authorizeAnalysisCaller(args: {
  authHeader: string | null | undefined;
  getUser: (token: string) => Promise<{ id: string } | null>;
  isActive: (userId: string) => Promise<boolean>;
}): Promise<CallerCheck> {
  const token = extractBearer(args.authHeader);
  if (!token || !looksLikeUserSessionJwt(token)) return { ok: false };
  try {
    const user = await args.getUser(token);
    if (!user?.id) return { ok: false };
    if ((await args.isActive(user.id)) !== true) return { ok: false };
    return { ok: true, userId: user.id };
  } catch {
    return { ok: false };
  }
}

export type ClaimOutcome = { allowed: true } | { allowed: false; reason: "rate_limited" | "unavailable" };

/** Interprets the receipt_analysis_claim answer. Anything unrecognised is NOT an allowance (fails closed). */
export function interpretClaim(res: { data: unknown; error: unknown }): ClaimOutcome {
  if (res.error) return { allowed: false, reason: "unavailable" };
  const d = res.data as { ok?: unknown; reason?: unknown } | null;
  if (d && d.ok === true) return { allowed: true };
  if (d && d.ok === false) return { allowed: false, reason: "rate_limited" };
  return { allowed: false, reason: "unavailable" };
}
