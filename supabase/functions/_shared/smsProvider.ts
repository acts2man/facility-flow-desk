/**
 * smsProvider — the one place the backend decides whether an SMS can be sent,
 * and through what.
 *
 * TKT-01060 asks for invoices to be textable. The CRM has never been able to
 * send a text: `crm-send-messages` answered `{ error: "sms_not_enabled" }` and
 * returned, and no provider credential exists anywhere. Telnyx is configured
 * for IVR *voice* only.
 *
 * This module is the seam. It is written, tested and INERT: with no credential
 * configured `resolveSmsProvider()` reports `configured: false` and the caller
 * refuses with `sms_provider_not_configured` plus a sentence a person can act
 * on. Adding the credential is the whole of "connecting it" — no code change.
 *
 * ── WHY THE ADAPTER IS TELNYX-SHAPED ───────────────────────────────────────
 * Telnyx is already this organization's phone vendor (CLAUDE.md §9, IVR), and
 * it sends SMS on the same account, so connecting it needs no new contract. The
 * interface below is still provider-agnostic: `SmsProvider` is three fields and
 * a send function, so a second adapter (Twilio, Pingram) is a new object, not a
 * refactor.
 *
 * ── WHAT IT DELIBERATELY DOES NOT DO ───────────────────────────────────────
 * No retries, no queue, no scheduled sending. A text here is always a thing a
 * person just clicked, so a failure belongs on that person's screen, not in a
 * background retry they will never see. Nothing here reads or writes an
 * invoice, a balance or a billing profile.
 *
 * ── BEFORE TURNING IT ON ───────────────────────────────────────────────────
 * US business texting needs A2P 10DLC brand and campaign registration with the
 * carriers. An unregistered number gets filtered or blocked, which looks exactly
 * like a silent failure. Register first, then set the secrets, then deploy this
 * function BY HAND (`crm-send-messages` is not declared in supabase/config.toml,
 * so merging never deploys it), then flip SMS_FEATURE_ENABLED in
 * src/lib/invoiceSms.js.
 */

export const SMS_NOT_CONFIGURED = "sms_provider_not_configured";

export const SMS_NOT_CONFIGURED_DETAIL =
  "No SMS provider is configured. Set TELNYX_API_KEY and TELNYX_SMS_FROM (or TELNYX_MESSAGING_PROFILE_ID) as secrets on this function, then redeploy it.";

export type SmsSendResult =
  | { ok: true; id: string; redirected_to?: string }
  | { ok: false; error: string; detail?: unknown };

export interface SmsProvider {
  readonly name: string;
  readonly from: string;
  send(to: string, text: string): Promise<SmsSendResult>;
}

export type SmsProviderResolution =
  | { configured: true; provider: SmsProvider }
  | { configured: false; error: string; detail: string };

/** E.164 for the US. The client normalizes too; this is the backstop. */
export function toE164(raw: string | null | undefined): string | null {
  const digits = String(raw ?? "").replace(/\D/g, "");
  if (!digits) return null;
  const national = digits.length === 11 && digits.startsWith("1") ? digits.slice(1) : digits;
  if (national.length !== 10) return null;
  if (!/^[2-9]/.test(national) || !/^[2-9]/.test(national.slice(3))) return null;
  return `+1${national}`;
}

/**
 * Telnyx adapter. Never constructed unless both secrets are present.
 */
function telnyxProvider(apiKey: string, from: string, profileId: string | null): SmsProvider {
  return {
    name: "telnyx",
    from,
    async send(to: string, text: string): Promise<SmsSendResult> {
      const body: Record<string, unknown> = { from, to, text };
      if (profileId) body.messaging_profile_id = profileId;

      let r: Response;
      try {
        r = await fetch("https://api.telnyx.com/v2/messages", {
          method: "POST",
          headers: {
            Authorization: `Bearer ${apiKey}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify(body),
        });
      } catch (e) {
        return { ok: false, error: "sms_transport_failed", detail: String(e) };
      }

      const payload = await r.json().catch(() => null);
      if (!r.ok) return { ok: false, error: "sms_send_failed", detail: payload ?? r.status };

      // A provider id is the only positive proof a message left, the same rule
      // src/lib/crmSendResult.js applies to Resend.
      const id = payload?.data?.id ?? payload?.id ?? null;
      if (typeof id !== "string" || !id.trim()) {
        return { ok: false, error: "sms_send_unconfirmed", detail: payload };
      }
      return { ok: true, id };
    },
  };
}

/**
 * Read the environment and decide. Fails CLOSED: anything missing or blank is
 * "not configured", never a half-configured attempt.
 *
 * @param env normally Deno.env.get, injected so this is testable
 */
export function resolveSmsProvider(env: (k: string) => string | undefined): SmsProviderResolution {
  const apiKey = (env("TELNYX_API_KEY") ?? "").trim();
  const from = toE164(env("TELNYX_SMS_FROM") ?? "");
  const profileId = (env("TELNYX_MESSAGING_PROFILE_ID") ?? "").trim() || null;

  if (!apiKey || !from) {
    return { configured: false, error: SMS_NOT_CONFIGURED, detail: SMS_NOT_CONFIGURED_DETAIL };
  }
  return { configured: true, provider: telnyxProvider(apiKey, from, profileId) };
}

/**
 * Where a text should actually go.
 *
 * The billing sandbox exists so test invoices never reach a real payer
 * (crm-send-messages' SANDBOX_MODE). A text costs money and reaches a phone, so
 * it honours the same armed sandbox: with the sandbox on, a send is only allowed
 * to an explicit SMS redirect number. With the sandbox on and no redirect
 * configured, nothing is sent — the same shape as
 * `sandbox_on_but_no_redirect_email_configured` on the email path.
 */
export type SmsDestination =
  | { ok: true; to: string; redirected: boolean; realTo: string }
  | { ok: false; error: string; detail: string };

export function resolveSmsDestination(
  realTo: string,
  sandboxOn: boolean,
  redirect: string | null | undefined,
): SmsDestination {
  const real = toE164(realTo);
  if (!real) {
    return { ok: false, error: "sms_bad_recipient", detail: "The recipient is not a valid US mobile number." };
  }
  if (!sandboxOn) return { ok: true, to: real, redirected: false, realTo: real };

  const r = toE164(redirect ?? "");
  if (!r) {
    return {
      ok: false,
      error: "sandbox_on_but_no_redirect_phone_configured",
      detail:
        "The sandbox is armed, so texts may not reach real recipients. Set SANDBOX_REDIRECT_PHONE on this function, or disarm the sandbox.",
    };
  }
  return { ok: true, to: r, redirected: true, realTo: real };
}

/** Sandbox prefix, so a redirected text is never mistaken for a real one. */
export function sandboxPrefixSms(text: string, realTo: string): string {
  return `[SANDBOX->${realTo}] ${text}`;
}
