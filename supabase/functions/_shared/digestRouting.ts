/**
 * Where the Accounting Exceptions digest goes. Pure: no environment, no database.
 *
 * Before: the production recipient and the two sandbox inboxes were personal addresses written into the function, and the request
 * body could set `force_real: true` to switch the sandbox off for one call (so anyone allowed to call the function, or anyone
 * holding the scheduler token, could send a real email to the production recipient while the sandbox was armed).
 *
 * Now:
 *  - the production recipient is the function secret ACCOUNTING_EXCEPTIONS_DIGEST_TO;
 *  - while the sandbox is armed (app_config.email_sandbox is anything but 'off', default armed) the digest goes ONLY to the
 *    function secret SANDBOX_REDIRECT_EMAIL, the same secret crm-send-messages and send-mastercare-report already use;
 *  - nothing in a request can change either decision;
 *  - a missing or invalid address FAILS CLOSED: no send, and never a fall-back to the other address.
 * Each secret is one address or a comma-separated list of up to MAX_ADDRESSES.
 */
export const MAX_ADDRESSES = 5;
const EMAIL = /^[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/;

export type Routing =
  | { ok: true; sandbox: boolean; to: string[] }
  | { ok: false; sandbox: boolean; error: "recipient_not_configured" | "sandbox_redirect_not_configured" };

/** The addresses in a secret, or null when the secret is unset, blank or holds anything that is not a plain address. */
export function parseAddressList(raw: string | undefined | null): string[] | null {
  if (typeof raw !== "string" || raw.trim() === "") return null;
  const parts = raw.split(",").map((s) => s.trim());
  if (parts.length > MAX_ADDRESSES || parts.some((p) => !EMAIL.test(p))) return null;
  return [...new Set(parts.map((p) => p.toLowerCase()))];
}

/** `email_sandbox` is armed unless the value is exactly 'off' (a missing row is armed). */
export const sandboxArmed = (configValue: unknown): boolean => (configValue ?? "on") !== "off";

export function resolveDigestRouting(i: {
  sandboxConfigValue: unknown;
  digestTo: string | undefined | null;
  sandboxRedirect: string | undefined | null;
}): Routing {
  const sandbox = sandboxArmed(i.sandboxConfigValue);
  if (sandbox) {
    const to = parseAddressList(i.sandboxRedirect);
    return to ? { ok: true, sandbox, to } : { ok: false, sandbox, error: "sandbox_redirect_not_configured" };
  }
  const to = parseAddressList(i.digestTo);
  return to ? { ok: true, sandbox, to } : { ok: false, sandbox, error: "recipient_not_configured" };
}

/** a***@example.com : enough for an operator to see which address, not enough to harvest it from a response or a log. */
export const maskAddress = (a: string): string => a.replace(/^(.).*(@.*)$/, "$1***$2");
