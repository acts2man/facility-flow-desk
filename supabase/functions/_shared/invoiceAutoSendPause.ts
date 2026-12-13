// invoiceAutoSendPause — the kill switch every AUTOMATIC invoice email sender reads FIRST.
//
// app_config key 'invoice_auto_send_paused' (migration 20261213004500):
//   'false'  -> automatic senders run as before
//   'true'   -> they send nothing and say why
// It is set to 'true' by the database trigger invoice_auto_send_watch when one invoice is accepted twice by
// automation within 24 hours, or by a person. A person's explicit send is never blocked by it.
//
// FAIL CLOSED: if the value cannot be read, is missing, or is anything other than 'false', the answer is "paused".
// A missing row means the migration has not been applied yet; sending then would be sending without the
// protection this switch exists for, so the automatic senders wait for the migration.

export const AUTO_SEND_PAUSE_KEY = "invoice_auto_send_paused";

export type AutoSendPause =
  | { paused: false }
  | { paused: true; reason: "switch_on" | "switch_missing" | "switch_unreadable" | "switch_unrecognised"; detail: string };

// The log label for a blanket sweep. 'user' / 'system_cron' / 'unresolved' / 'none' keep meaning what they meant.
export const SWEEP_CALLER_SOURCE = "sweep";

export async function readAutoSendPause(supa: any): Promise<AutoSendPause> {
  try {
    const { data, error } = await supa.from("app_config").select("value").eq("key", AUTO_SEND_PAUSE_KEY).maybeSingle();
    if (error) return { paused: true, reason: "switch_unreadable", detail: String(error.message ?? error).slice(0, 200) };
    if (!data) return { paused: true, reason: "switch_missing", detail: `app_config has no '${AUTO_SEND_PAUSE_KEY}' row (migration not applied?)` };
    const v = String(data.value ?? "").trim().toLowerCase();
    if (v === "false") return { paused: false };
    if (v === "true") return { paused: true, reason: "switch_on", detail: "paused by the kill switch" };
    return { paused: true, reason: "switch_unrecognised", detail: `value '${v.slice(0, 20)}' is not 'true' or 'false'` };
  } catch (err) {
    return { paused: true, reason: "switch_unreadable", detail: String(err).slice(0, 200) };
  }
}

// What a log row's `kind` is. Matches the idempotency-key kinds in send-invoices.
export function deliveryKind(isReminder: boolean, isPastDue: boolean): "invoice" | "past_due" | "reminder" {
  if (isPastDue) return "past_due";
  return isReminder ? "reminder" : "invoice";
}
