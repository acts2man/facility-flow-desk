// Pure helpers for the resend-inbound webhook, so every rule is tested without Deno or a network.
//
//  * verifySvixSignature: HMAC-SHA256 over `${id}.${timestamp}.${body}`, compared in CONSTANT TIME against every `v1,` entry
//    of the svix-signature header, and refused when the timestamp is outside the tolerance (replay of an old capture).
//  * escapeLike / isPlainEmail: an inbound From address is attacker-controlled text. It must never be pasted into a
//    PostgREST `.or()` filter (commas / parentheses add filter terms) and must never be an ILIKE pattern (`%` and `_`
//    match other addresses).

/** Svix's own default. Resend signs with Svix; each delivery attempt is re-signed with a fresh timestamp. */
export const SVIX_TOLERANCE_SECONDS = 5 * 60;

/** Constant-time comparison of two byte arrays of ANY length (the length difference is folded into the result). */
export function timingSafeEqualBytes(a: Uint8Array, b: Uint8Array): boolean {
  let diff = a.length ^ b.length;
  const n = Math.max(a.length, b.length);
  for (let i = 0; i < n; i++) diff |= (a[i] ?? 0) ^ (b[i] ?? 0);
  return diff === 0;
}

function b64ToBytes(b64: string): Uint8Array | null {
  try {
    return Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
  } catch {
    return null;
  }
}

export type SvixResult = { ok: true } | { ok: false; reason: "missing_headers" | "bad_secret" | "stale_timestamp" | "bad_signature" };

export async function verifySvixSignature(args: {
  secret: string;
  id: string | null;
  timestamp: string | null;
  signatureHeader: string | null;
  rawBody: string;
  /** Seconds since epoch; injectable for tests. */
  nowSeconds?: number;
  toleranceSeconds?: number;
}): Promise<SvixResult> {
  const { id, timestamp, signatureHeader } = args;
  if (!id || !timestamp || !signatureHeader) return { ok: false, reason: "missing_headers" };

  // Timestamp: whole seconds, within the tolerance in BOTH directions (a far-future stamp is as suspect as an old one).
  if (!/^\d{1,12}$/.test(timestamp)) return { ok: false, reason: "stale_timestamp" };
  const now = args.nowSeconds ?? Math.floor(Date.now() / 1000);
  const tol = args.toleranceSeconds ?? SVIX_TOLERANCE_SECONDS;
  if (Math.abs(now - Number(timestamp)) > tol) return { ok: false, reason: "stale_timestamp" };

  const keyBytes = b64ToBytes(args.secret.startsWith("whsec_") ? args.secret.slice(6) : args.secret);
  if (!keyBytes || keyBytes.length === 0) return { ok: false, reason: "bad_secret" };
  const key = await crypto.subtle.importKey("raw", keyBytes, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${id}.${timestamp}.${args.rawBody}`)));

  // The header is a space-separated list of `v1,<base64>` (other versions are ignored). Compare every candidate; do not
  // stop at the first match so timing does not depend on which entry matched.
  let matched = false;
  for (const part of signatureHeader.split(" ")) {
    const comma = part.indexOf(",");
    if (comma < 0 || part.slice(0, comma) !== "v1") continue;
    const candidate = b64ToBytes(part.slice(comma + 1));
    if (candidate && timingSafeEqualBytes(candidate, mac)) matched = true;
  }
  return matched ? { ok: true } : { ok: false, reason: "bad_signature" };
}

/** Escape a value for use as an ILIKE pattern that must match literally (PostgreSQL default escape is backslash). */
export function escapeLike(s: string): string {
  return s.replace(/[\\%_]/g, (c) => "\\" + c);
}

/**
 * A conservative single-address shape. Rejects anything with filter syntax or whitespace, and `*`: PostgREST treats `*` in
 * like / ilike values as an alias for `%`, and (unlike `%` and `_`) it cannot be escaped, so an address holding one could
 * match other people's addresses. A real mailbox with `*` in it is vanishingly rare; such a sender simply opens a new thread.
 */
export function isPlainEmail(s: string): boolean {
  return s.length <= 254 && /^[A-Za-z0-9.!#$%&'+/=?^_`{|}~-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$/.test(s);
}

/**
 * A claim is only a replay while its first processing could still be running or has finished. If the worker died (timeout, kill)
 * the row stays claimed and unfinished; after this long a LATER delivery of the same svix-id (Svix retries with a fresh
 * timestamp) may take it over instead of being dropped. Shorter than Svix's 5 minute retry, longer than any one run.
 */
export const STALE_CLAIM_SECONDS = 180;

export function isStaleUnfinishedClaim(row: { completed_at?: string | null; first_seen_at?: string | null } | null | undefined, nowMs: number): boolean {
  if (!row || row.completed_at) return false;
  const t = Date.parse(String(row.first_seen_at ?? ""));
  return Number.isFinite(t) && nowMs - t >= STALE_CLAIM_SECONDS * 1000;
}

/** Replay ledger retention. Any replay older than the tolerance is already refused by the timestamp check. */
export const REPLAY_RETENTION_HOURS = 48;
