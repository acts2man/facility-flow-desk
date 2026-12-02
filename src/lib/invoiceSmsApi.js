/**
 * invoiceSmsApi — the ONLY place the browser asks for an invoice pay link to be
 * texted, and the only place it loads the phone numbers to offer.
 *
 * Split from src/lib/invoiceSms.js so the rules there stay importable by tests
 * without pulling in the Supabase client (the same split
 * src/lib/billingProfileOperationalApi.js uses, and for the same reason).
 *
 * Nothing here mints a pay link: the URL is passed in, already obtained from
 * the SECURITY DEFINER RPC via fetchInvoicePayLink. Nothing here writes an
 * invoice, a balance or a billing profile.
 */
import { base44 } from "@/api/base44Client";
import { crmSendFailureReason } from "@/lib/crmSendResult";
import {
  buildSmsSendPayload,
  collectSmsRecipients,
  composePayLinkSms,
  validateSmsSendRequest,
} from "@/lib/invoiceSms";

export const smsRecipientsQueryKey = (residentId) => ["invoice-sms-recipients", residentId];

/**
 * Load every phone number that could receive this invoice.
 *
 * Three small reads for one resident, run together. A failure in any one of
 * them must not hide the others, so each falls back to an empty list rather
 * than rejecting — a missing contacts table is not a reason to refuse a send to
 * a known billing contact.
 *
 * ── A MEASURED ROLE GAP, HANDLED BY THAT FALLBACK ──────────────────────────
 * PAY_LINK_ROLES (src/lib/invoicePayLink.js) includes `home_director`, but
 * `public.can_read_billing_data()` does NOT — the billing_profile SELECT policy
 * added by migration 20261123034500 excludes it, and the narrow
 * `billing_profile_operational` view it may read has no contact columns at all.
 * So a home director can legitimately mint a pay link and still read no
 * `billing_contact_phone`.
 *
 * That is not an error state: the read simply returns nothing for them and they
 * are offered the responsible party and resident contacts instead. Widening
 * either list is an access decision, not something this feature should take.
 */
export async function fetchSmsRecipients(residentId) {
  if (!residentId) return [];

  const safe = (p) => p.then((r) => r || []).catch(() => []);

  const [residents, profiles, contacts] = await Promise.all([
    safe(base44.entities.Resident.filter({ id: residentId }, null, 1)),
    safe(base44.entities.BillingProfile.filter({ resident_id: residentId }, null, 50)),
    safe(base44.entities.ResidentContact.filter({ resident_id: residentId }, null, 50)),
  ]);

  return collectSmsRecipients({
    resident: residents[0] || null,
    billingProfiles: profiles,
    residentContacts: contacts,
  });
}

/**
 * Send one text. Returns a normalized result instead of throwing, so a caller
 * never has to tell an unconfigured provider from a bad number from a provider
 * failure.
 *
 * @returns {Promise<{ ok: boolean, reason: string|null, code: string|null, messageId: string|null }>}
 */
export async function sendPayLinkSms({ invoice, resident, url, phone, allowed, eligible, eligibilityReason, threadId = null }) {
  const check = validateSmsSendRequest({ allowed, eligible, eligibilityReason, phone, url });
  if (!check.ok) return { ok: false, reason: check.reason, code: check.code, messageId: null };

  const text = composePayLinkSms({ invoice, resident, url });
  const payload = buildSmsSendPayload({ phone, text, invoice, threadId });

  let res;
  try {
    res = await base44.functions.invoke("crmSendMessage", payload);
  } catch (err) {
    return {
      ok: false,
      code: "transport",
      reason: err?.message || "The text could not be sent.",
      messageId: null,
    };
  }

  // crm-send-messages ALWAYS answers HTTP 200 and puts failures in the body, so
  // a resolved invoke is not proof of a send. crmSendFailureReason already
  // knows that, and already accepts `message_id` as positive proof, which is
  // what the SMS branch returns.
  const failure = crmSendFailureReason(res);
  if (failure) return { ok: false, code: "send_failed", reason: failure, messageId: null };

  const body = res && typeof res === "object" && "data" in res ? res.data : res;
  return { ok: true, reason: null, code: null, messageId: body?.message_id ?? null };
}
