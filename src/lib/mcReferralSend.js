/**
 * MasterCare Long-Term referral email - the pure rules the lead card uses.
 *
 * The email itself is built and sent by the edge function supabase/functions/mc-referral-send; the recipient, CC,
 * subject and body shown in the preview are what that function returns, never rebuilt here. What lives here is only
 * what the card needs to decide for itself: which uploaded row is the current referral, whether the track is far enough
 * along to send, and how to describe the log.
 *
 * PURE - no React, no data layer. src/lib/__tests__/mcReferralSend.test.js reads the edge function and the migration
 * and fails if the lists below drift from them.
 */

/** lead_document.document_type of the MasterCare referral document. Twin of REFERRAL_DOC_TYPE in the edge function. */
export const REFERRAL_DOC_TYPE = "mc_referral";

/** Shown on the card at the Submit Referral Packet step. Word for word as the owner wrote it. */
export const REFERRAL_ADL_NOTE =
  "Resident must require assistance with at least two ADLs to meet Anthem's criteria and move forward with the referral.";

/**
 * The owner's user_profile.id. Only decides whether the card OFFERS the test-send switch; the edge function checks the
 * real caller itself and refuses everyone else. Twin of OWNER_USER_ID in supabase/functions/_shared/mcReferralSend.ts.
 */
export const REFERRAL_OWNER_USER_ID = "41e48971-5109-4b7f-b81c-02177f6cf06a";

export const MAX_NOTE_CHARS = 2000;

const STAGE_ORDER = Object.freeze(["verify_eligibility", "referral_packet", "wrap_packet", "approved"]);

/** True once the track has reached Submit Referral Packet (the database refuses a send before that). */
export function stageAllowsReferralSend(track) {
  const i = STAGE_ORDER.indexOf(track?.stage);
  return i >= STAGE_ORDER.indexOf("referral_packet");
}

/** True only AT Submit Referral Packet: the stage where the note, the upload and the Send button are shown. */
export function isReferralStep(track) {
  return track?.stage === "referral_packet";
}

/** Every uploaded referral document of the lead, newest first. Older rows are kept as history. */
export function referralDocs(documents) {
  const stamp = (d) => String(d?.uploaded_at ?? d?.created_at ?? "");
  return (Array.isArray(documents) ? documents : [])
    .filter((d) => d && d.document_type === REFERRAL_DOC_TYPE && d.file_url)
    .sort((a, b) => stamp(b).localeCompare(stamp(a)));
}

/** The one current referral document (the newest), or null. */
export function currentReferralDoc(documents) {
  return referralDocs(documents)[0] || null;
}

/** Earlier versions that were replaced (kept, never deleted from this card). */
export function earlierReferralDocs(documents) {
  return referralDocs(documents).slice(1);
}

/**
 * The stable id of ONE send. The dialog makes a new one each time it opens and reuses it for every press inside that
 * opening, so a retry of the same send (a timeout, a second click) is recognised by the server and cannot email twice,
 * while a deliberate Resend (the dialog opened again) is a new send. The server uses it as the send group and as part of
 * the Resend Idempotency-Key.
 */
export function newSendId() {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") return crypto.randomUUID();
  // very old browsers: a random v4-shaped id (the server only needs it to be a UUID)
  return "xxxxxxxx-xxxx-4xxx-8xxx-xxxxxxxxxxxx".replace(/x/g, () => Math.floor(Math.random() * 16).toString(16));
}

/**
 * The preview's "already marked as sent" warning, or null. It appears when the track says "referral sent" but the send log
 * holds no real send (an older manual advance). WARN ONLY: it never disables the button. Test-send stamps never warn
 * (the server already leaves them out).
 */
export function markedSentWarning(preview) {
  const at = preview?.referral_marked_sent?.at;
  if (!at) return null;
  if (preview?.packet === "wrap") {
    return "This lead is already marked as \"Wrap packet submitted\", although no send from the CRM is on file. Make sure MasterCare has not already received the Wrap packet before you send it again.";
  }
  return "This lead is already marked as \"referral sent\", although no send from the CRM is on file. Make sure MasterCare has not already received the referral before you send it again.";
}

/** The offer of "send a test to me" - every signed-in seat that may send (owner decision 2026-12-18). The server is the authority. */
export function canOfferReferralTestMode(userId) {
  return !!userId;
}

/**
 * The log's rows (one per EMAIL) folded into sends (one per press of the button), newest first. A send that needed
 * several emails has one row per email, sharing send_group; it is `complete` once every email is logged. A send that
 * stopped part-way is not complete, and the track is not marked sent for it.
 */
export function groupSends(sends) {
  const byGroup = new Map();
  for (const r of Array.isArray(sends) ? sends : []) {
    if (!r) continue;
    const key = r.send_group || r.id;
    if (!byGroup.has(key)) byGroup.set(key, []);
    byGroup.get(key).push(r);
  }
  const groups = [...byGroup.entries()].map(([send_group, rows]) => {
    const parts = [...rows].sort((a, b) => (a.part_no || 1) - (b.part_no || 1));
    const first = parts[0];
    const part_count = first.part_count || 1;
    return {
      send_group, parts, part_count, kind: first.kind || "referral",
      complete: parts.length >= part_count,
      test_mode: first.test_mode === true,
      is_resend: first.is_resend === true,
      sent_by: first.sent_by,
      sent_at: parts.map((p) => String(p.sent_at)).sort().pop(),
    };
  });
  return groups.sort((a, b) => String(b.sent_at).localeCompare(String(a.sent_at)));
}

/** The log rows of one packet ("referral" or "wrap"). A row with no kind is an older referral row. */
export function sendsOfKind(sends, kind) {
  return (Array.isArray(sends) ? sends : []).filter((r) => r && (r.kind || "referral") === kind);
}

/** Sends that really went to MasterCare (test sends excluded), newest first - including unfinished ones. */
export function realSends(sends) {
  return groupSends(sends).filter((g) => !g.test_mode);
}

/** The latest COMPLETE real send, or null. Drives the "already sent" confirm (an unfinished send does not count). */
export function lastRealSend(sends) {
  return realSends(sends).find((g) => g.complete) || null;
}

/** One short heading for a send (a group from groupSends). */
export function sendHeading(group) {
  if (group?.test_mode) return group.part_count > 1 ? "TEST send (not sent to MasterCare), several emails" : "TEST send (not sent to MasterCare)";
  if (group && !group.complete) return `Send stopped after email ${group.parts.length} of ${group.part_count} - NOT marked as sent`;
  const what = group?.kind === "wrap" ? "Wrap packet" : "Referral";
  return group?.is_resend ? `${what} sent again` : `${what} sent`;
}

// ── size ─────────────────────────────────────────────────────────────────────

/** 18874368 -> "18.0 MB"; small values in KB. Twin of formatBytes in supabase/functions/_shared/emailBatching.ts. */
export function formatBytes(n) {
  if (n == null || !Number.isFinite(n)) return "size unknown";
  return n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`;
}

/**
 * The meter under the preview: how full the (first) email is, in words and as a 0-100 bar. The limit is the SERVER'S
 * (preview.limit_bytes, 18 MB of raw attachment per email); nothing here decides it.
 */
export function sizeMeter(totalBytes, limitBytes, partCount) {
  const total = Number(totalBytes) || 0;
  const limit = Number(limitBytes) || 0;
  const split = partCount > 1;
  const pct = limit > 0 ? Math.min(100, Math.round((total / limit) * 100)) : 0;
  const text = split
    ? `${formatBytes(total)} in total, over the ${formatBytes(limit)} limit for one email - split across ${partCount} emails`
    : `${formatBytes(total)} of ${formatBytes(limit)} per email`;
  return { pct, split, text };
}

/** "This will send as 3 emails." - only said for more than one. Twin of splitNotice in emailBatching.ts. */
export function splitNotice(partCount) {
  return partCount > 1 ? `This will send as ${partCount} emails.` : null;
}

/** The button label for the dialog. */
export function sendButtonLabel({ testMode, alreadySent, pending }) {
  if (pending) return "Sending...";
  if (testMode) return "Send TEST to me only";
  return alreadySent ? "Resend to MasterCare" : "Send to MasterCare";
}

/**
 * Whether the dialog's send button may be pressed, and why not. `preview` is the server's answer.
 *  - a real send needs the server to say live sending is on;
 *  - a real send after an earlier real send needs the explicit Resend tick.
 */
export function sendBlocker({ preview, testMode, resendConfirmed, pending, word = "referral" }) {
  if (pending) return "Sending...";
  if (!preview) return "Loading the preview...";
  if (!testMode && !preview.live_enabled) {
    return "Live sending to MasterCare is not switched on yet. The owner approves the first real send.";
  }
  if (!testMode && preview.already_sent && !resendConfirmed) {
    return `This ${word} was already sent. Tick the box to confirm you want to send it again.`;
  }
  return null;
}

// ── Saved referral-form answers (2026-12-28) ────────────────────────────────
// The filled PDF is flattened, so the answers cannot be read back from it. "Generate & Save" from a lead also
// stores the answers on the new mc_referral row (lead_document.key_findings.mc_referral_form), and the next
// open of the form starts from the newest saved answers instead of the assessments. Each save is still a new
// row (older versions are kept, the newest is current).
export const REFERRAL_ANSWERS_KEY = "mc_referral_form";

/** The jsonb to store with a generated referral: only plain text and yes/no answers. */
export function referralAnswersRecord(values, savedAt = new Date().toISOString()) {
  const out = {};
  for (const [k, v] of Object.entries(values || {})) {
    if (typeof v === "boolean") out[k] = v;
    else if (typeof v === "string" && v.length <= 5000) out[k] = v;
  }
  return { [REFERRAL_ANSWERS_KEY]: { version: 1, saved_at: savedAt, values: out } };
}

/** Saved answers on one referral document row, or null (an uploaded file has none). */
export function savedReferralAnswers(doc) {
  const rec = doc?.key_findings?.[REFERRAL_ANSWERS_KEY];
  if (!rec || typeof rec.values !== "object" || rec.values === null) return null;
  return { values: rec.values, saved_at: rec.saved_at || doc.uploaded_at || null };
}

/** True when the lead's CURRENT referral was made by the form, so the button reads "Edit". */
export function canEditReferralForm(documents) {
  return !!savedReferralAnswers(currentReferralDoc(documents));
}
