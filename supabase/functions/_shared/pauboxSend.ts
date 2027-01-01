/**
 * Sends one protected email through Paubox. The rules (who, which address, size) are in pauboxMail.ts; this file is the
 * network and the log. Used by crm-send-messages, submit-wrap-packet, mc-referral-send and mc-navigator-update.
 *
 * Nothing here ever falls back to another email service.
 *
 * NOT TWICE. Paubox has no retry key, so a caller that can be retried passes `sendKey`: the send is written to
 * protected_email_send BEFORE it goes out, and the same key later gets the first answer back instead of a second email.
 * `maybeSent` = Paubox never gave a clear answer: the email may be out, so it must not be retried blindly.
 */
import {
  buildPauboxMessage, decideProtection, MAX_PROTECTED_ATTACHMENT_BYTES, parseSecureMode, pauboxErrorDetail,
  type PauboxFile, PAUBOX_SEND_URL, SECURE_EMAIL_MODE_KEY, type SecureMode, toBase64,
} from "./pauboxMail.ts";

// deno-lint-ignore no-explicit-any
type Db = any;

export const NOT_CONNECTED = "The protected email service is not connected yet. Nothing was sent.";
export const NOT_CONFIRMED = "The protected email service did not confirm this email. Check with the recipient before sending it again.";
export const NOT_CHECKED = "The CRM could not check whether this email already went out. Nothing was sent. Please try again in a minute.";

export async function readSecureMode(db: Db): Promise<SecureMode | null> {
  const { data, error } = await db.from("app_config").select("value").eq("key", SECURE_EMAIL_MODE_KEY).maybeSingle();
  return error ? null : parseSecureMode(data?.value);
}

/** Why an email that must always be protected (a MasterCare packet) cannot go out now, or null when it can. */
export async function protectedBlocker(db: Db, apiKey: string, recipients: string[]): Promise<string | null> {
  if (!apiKey) return NOT_CONNECTED;
  const d = decideProtection({ mode: await readSecureMode(db), requested: true, recipients, threadProtected: false });
  return d.send === "refuse" ? d.detail : null;
}

export type FetchedFiles = { ok: true; files: PauboxFile[] } | { ok: false; tooBig: boolean; fileName: string };

/** Paubox takes the files themselves, not links. The caller has already checked that each url is our own storage. */
export async function fetchPauboxFiles(refs: { fileName: string; url: string }[]): Promise<FetchedFiles> {
  const files: PauboxFile[] = [];
  let total = 0;
  for (const { fileName, url } of refs) {
    const r = await fetch(url);
    if (!r.ok) { await r.body?.cancel(); return { ok: false, tooBig: false, fileName }; }
    if (total + Number(r.headers.get("content-length") ?? 0) > MAX_PROTECTED_ATTACHMENT_BYTES) {
      await r.body?.cancel();
      return { ok: false, tooBig: true, fileName };
    }
    const bytes = new Uint8Array(await r.arrayBuffer());
    total += bytes.length;
    if (total > MAX_PROTECTED_ATTACHMENT_BYTES) return { ok: false, tooBig: true, fileName };
    files.push({ fileName, contentType: r.headers.get("content-type") || "application/octet-stream", content: toBase64(bytes) });
  }
  return { ok: true, files };
}

export type ProtectedSend =
  | { ok: true; id: string; from: string; to: string[]; cc: string[]; bcc: string[] }
  | { ok: false; error: string; maybeSent: boolean; /** An EARLIER try on this key was never confirmed; nothing was sent now. */ earlierTry?: boolean };

export async function sendProtected(a: {
  db: Db; apiKey: string; source: string; sendKey?: string; message: Parameters<typeof buildPauboxMessage>[0];
}): Promise<ProtectedSend> {
  const no = (error: string, maybeSent = false): ProtectedSend => ({ ok: false, error, maybeSent });
  if (!a.apiKey) return no(NOT_CONNECTED);
  let msg: ReturnType<typeof buildPauboxMessage>;
  try { msg = buildPauboxMessage(a.message); } catch (e) { return no((e as Error).message); }
  const recipients = msg.to.length + msg.cc.length + msg.bcc.length;
  // "paubox:" keeps the id apart from Resend's ids in the columns that hold either.
  const done = (trackingId: string): ProtectedSend =>
    ({ ok: true, id: `paubox:${trackingId}`, from: msg.from, to: msg.to, cc: msg.cc, bcc: msg.bcc });

  if (a.sendKey) {
    let state: { state?: string; tracking_id?: string } | null = null;
    try {
      const { data, error } = await a.db.rpc("protected_email_begin", { p_send_key: a.sendKey, p_source: a.source, p_recipients: recipients });
      if (!error) state = data;
    } catch (_) { /* state stays null */ }
    if (state?.state === "sent" && state.tracking_id) return done(state.tracking_id);
    if (state?.state === "unconfirmed") return { ok: false, error: NOT_CONFIRMED, maybeSent: true, earlierTry: true };
    if (state?.state !== "new") return no(NOT_CHECKED);
  }

  // Counting and the limit warning. The email's own outcome is already decided, so a problem here is only logged.
  const finish = async (trackingId: string | null, http: number) => {
    try {
      const { error } = await a.db.rpc("protected_email_finish", {
        p_send_key: a.sendKey ?? `${a.source}:${trackingId ?? crypto.randomUUID()}`,
        p_source: a.source, p_recipients: recipients, p_tracking_id: trackingId, p_http: http,
      });
      if (error) console.log("PROTECTED_EMAIL_LOG_FAILED", error.message);
    } catch (_) { console.log("PROTECTED_EMAIL_LOG_FAILED"); }
  };

  let status: number;
  // deno-lint-ignore no-explicit-any
  let answer: any;
  try {
    const r = await fetch(PAUBOX_SEND_URL, {
      method: "POST",
      headers: { Authorization: `Bearer ${a.apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify(msg.body),
    });
    status = r.status;
    answer = await r.json().catch(() => null);
  } catch (_) {
    console.log("PAUBOX_SEND_FAILED", JSON.stringify({ status: null, codes: [] }));
    return no(NOT_CONFIRMED, true);
  }
  const accepted = status >= 200 && status < 300;
  const trackingId = answer?.sourceTrackingId;
  if (accepted && trackingId) {
    await finish(String(trackingId), status);
    return done(String(trackingId));
  }
  // Codes only: Paubox's text can quote an address.
  console.log("PAUBOX_SEND_FAILED", JSON.stringify({ status, codes: (answer?.errors ?? []).map((x: { code?: unknown }) => x?.code ?? null) }));
  // Accepted without an id, or a fault on their side: it may be out. Only a clear refusal frees the key for another try.
  if (accepted || status >= 500) return no(NOT_CONFIRMED, true);
  await finish(null, status);
  return no(pauboxErrorDetail(status));
}
